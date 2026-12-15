#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  findFfmpeg,
  findFfprobe,
  parseArgs,
  probe,
  run,
} from "./lib/ffmpeg.mjs";
import { createReviewPacket } from "./lib/visual-review.mjs";
import { outputSpecOf } from "./lib/output-spec.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/qc_video.mjs --project <项目目录> [选项]

技术质检：黑屏、冻结帧、音轨、时长、字幕对位，可导出切点边界帧。
只读成片，不改素材。

  --file <路径>        成片，默认 07_delivery/film.mp4
  --timeline <路径>    时间线，默认 06_edit/timeline.json
  --out <目录>         报告目录，默认 07_delivery
  --cuts               导出 cuts/ 切点边界帧与 contact-sheet
  --no-review          跳过整个 review 采样合同（默认生成 review/ 与 review/ai/ 联系表）
  --extra <秒,...>     额外抽帧，必须同时给 --reason，写入 review/extra/
  --reason <说明>      额外抽帧的理由，写进 review-plan.json
  --strict-scope       根目录有 _*.png 或 06_video/check 残留时判失败
  --interval <秒>      联系表采样间隔
  --cut-pad <秒>       切点前后取样范围
  --cut-width <像素>   切点帧缩放宽度
  --allow-silent       整片无台词时放行静音（必须确有无声设计）`);
  process.exit(0);
}
for (const flag of ["file", "out", "timeline", "interval", "cut-pad", "cut-width", "extra", "reason"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
const file = path.resolve(project, args.file || "07_delivery/film.mp4");
const outDir = path.resolve(project, args.out || "07_delivery");
const timelineFile = path.resolve(project, args.timeline || "06_edit/timeline.json");
const wantCuts = Boolean(args.cuts);
const wantReview = !args["no-review"];
const strictScope = Boolean(args["strict-scope"]);

if (!fs.existsSync(file)) {
  console.error(`找不到成片：${file}`);
  process.exit(1);
}

if (!wantReview && args.extra !== undefined) {
  console.error("--no-review 与 --extra 不能同时使用：额外抽帧属于 review 采样合同。");
  process.exit(1);
}

const extraTimes = [];
if (args.extra !== undefined) {
  for (const raw of String(args.extra).split(",")) {
    const text = raw.trim();
    if (!text) continue;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0) {
      console.error(`--extra 里的 "${text}" 不是有效秒数。`);
      process.exit(1);
    }
    const rounded = Number(value.toFixed(3));
    if (!extraTimes.includes(rounded)) extraTimes.push(rounded);
  }
  if (extraTimes.length && (!args.reason || !String(args.reason).trim())) {
    console.error("--extra 必须同时给 --reason，说明为什么要额外抽帧。");
    process.exit(1);
  }
}

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
ensureDir(outDir);

const info = probe(file, ffprobe);
const video = info.streams.find((stream) => stream.codec_type === "video");
const audio = info.streams.find((stream) => stream.codec_type === "audio");
const duration = Number(info.format?.duration || 0);

for (const time of extraTimes) {
  if (time > Math.max(0, duration - 0.02)) {
    console.error(`--extra ${time}s 超出成片时长 ${duration.toFixed(2)}s。`);
    process.exit(1);
  }
}

function readTimeline() {
  if (!fs.existsSync(timelineFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(timelineFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

const timelineData = readTimeline();
const projectConfig = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8").replace(/^\uFEFF/, "")); }
  catch { return {}; }
})();

function parseBlack(output) {
  return [...output.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)].map(
    (match) => ({
      start: Number(match[1]),
      end: Number(match[2]),
      duration: Number(match[3]),
    }),
  );
}

function parseFreeze(output) {
  const result = [];
  let current = null;
  for (const line of output.split(/\r?\n/)) {
    const start = line.match(/freeze_start:\s*([\d.]+)/);
    const duration = line.match(/freeze_duration:\s*([\d.]+)/);
    const end = line.match(/freeze_end:\s*([\d.]+)/);
    if (start) current = { start: Number(start[1]), end: null, duration: null };
    if (current && end) current.end = Number(end[1]);
    if (current && duration) current.duration = Number(duration[1]);
    // freezedetect emits start/duration/end in that order; flush as soon as all are known.
    if (current && current.duration !== null) {
      if (current.end === null) current.end = current.start + current.duration;
      result.push(current);
      current = null;
    }
  }
  return result;
}

const blackResult = run(
  ffmpeg,
  ["-hide_banner", "-i", file, "-vf", "blackdetect=d=0.3:pix_th=0.10", "-an", "-f", "null", "-"],
  { allowFail: true },
);
const blackFrames = parseBlack(`${blackResult.stderr}\n${blackResult.stdout}`);

const freezeResult = run(
  ffmpeg,
  ["-hide_banner", "-i", file, "-vf", "freezedetect=n=0.003:d=1.5", "-an", "-f", "null", "-"],
  { allowFail: true },
);
const freezes = parseFreeze(`${freezeResult.stderr}\n${freezeResult.stdout}`);

// 路线 B 本来就是“静态首帧 + 运镜”。静态图镜头在成片里必然被 freezedetect
// 判成冻结；若把它当失败，零成本保底路线永远过不了 QC。只豁免“时间线里
// 明确是图片且 motion=static”的镜头，视频片段冻结、或图片有运镜时仍照常报警。
function staticImageWindows() {
  if (!timelineData) return [];
  const windows = [];
  let cursor = 0;
  for (const shot of timelineData.shots || []) {
    const shotDuration = Number(shot.duration || 0);
    const isStaticImage =
      /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(String(shot.source || "")) &&
      String(shot.motion || "static") === "static";
    if (isStaticImage) windows.push({ start: cursor, end: cursor + shotDuration, shot_id: shot.shot_id });
    cursor += shotDuration;
  }
  return windows;
}

const expectedStatic = staticImageWindows();
const unexpectedFreezes = freezes.filter(
  (freeze) =>
    !expectedStatic.some(
      (window) =>
        freeze.start >= window.start - 0.05 && freeze.end <= window.end + 0.05,
    ),
);
const expectedFreezes = freezes.filter((freeze) => !unexpectedFreezes.includes(freeze));

const loudnessResult = run(
  ffmpeg,
  ["-hide_banner", "-i", file, "-af", "ebur128=peak=true", "-vn", "-f", "null", "-"],
  { allowFail: true },
);
const loudnessText = `${loudnessResult.stderr}\n${loudnessResult.stdout}`;
const loudnessMatches = [...loudnessText.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/gi)];
const peakMatches = [...loudnessText.matchAll(/(?:Peak|True peak):\s*(-?\d+(?:\.\d+)?)\s*dBFS/gi)];
const loudness = loudnessMatches.length ? Number(loudnessMatches.at(-1)[1]) : null;
const truePeak = peakMatches.length ? Number(peakMatches.at(-1)[1]) : null;
const allowSilent = Boolean(args["allow-silent"]);
const isSilent = loudness !== null && loudness <= -60;

const rawInterval = args.interval === undefined
  ? duration > 120
    ? 8
    : duration > 45
      ? 4
      : 2
  : Number(args.interval);
if (!Number.isFinite(rawInterval) || rawInterval <= 0) {
  // 之前 NaN 会生成 fps=1/NaN 的滤镜字符串，ffmpeg 直接失败，联系表静默缺失，
  // 最后报成“联系表需处理”，掩盖了真正的参数错误。
  console.error(`--interval 必须是大于 0 的秒数，收到 "${args.interval}"。`);
  process.exit(1);
}
const interval = Math.max(1, rawInterval);
const contactSheet = path.join(outDir, "contact-sheet.jpg");
const frameCount = Math.max(1, Math.min(20, Math.ceil(duration / interval)));
const columns = Math.min(5, frameCount);
const rows = Math.ceil(frameCount / columns);
run(
  ffmpeg,
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    file,
    "-vf",
    `fps=1/${interval},scale=270:-1,tile=${columns}x${rows}`,
    "-frames:v",
    "1",
    contactSheet,
  ],
  { allowFail: true },
);

// 默认走 review 采样合同（每镜起/中/落），全片三帧只留给 --no-review，
// 避免同一支片子生成两套职责重叠的抽帧。
const sampleTimes = wantReview
  ? []
  : [...new Set([
      Math.min(2, Math.max(0.5, duration * 0.1)),
      duration * 0.5,
      Math.max(0.5, duration * 0.9),
    ].map((value) => Number(value.toFixed(2))))];
const sampleFrames = [];
for (const time of sampleTimes) {
  const target = path.join(outDir, `frame-at-${time}s.jpg`);
  const result = run(
    ffmpeg,
    ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(time), "-i", file, "-frames:v", "1", target],
    { allowFail: true },
  );
  if (result.status === 0 && fs.existsSync(target)) sampleFrames.push(target);
}

// 切点边界帧：取切点前最后几帧与切点后最初几帧并排，专门看动作、视线、
// 道具和光是否接得上。自动质检无法判断语义，这一步只是把人眼要看的部位裁出来。
function parseFps(value) {
  const [numerator, denominator] = String(value || "").split("/").map(Number);
  const fps = denominator ? numerator / denominator : numerator;
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

const cuts = [];
const cutErrors = [];
if (wantCuts) {
  if (!timelineData) {
    cutErrors.push(`找不到时间线：${timelineFile}`);
  } else {
    const plan = Array.isArray(timelineData.shots) ? timelineData.shots : [];
    const fps = parseFps(video?.avg_frame_rate);
    const rawPad = Number(args["cut-pad"] ?? 2 / fps);
    const rawWidth = Number(args["cut-width"] ?? 540);
    if (!Number.isFinite(rawPad) || rawPad <= 0) {
      console.error(`--cut-pad 必须是大于 0 的秒数，收到 "${args["cut-pad"]}"。`);
      process.exit(1);
    }
    if (!Number.isFinite(rawWidth) || rawWidth < 240) {
      console.error(`--cut-width 必须是 ≥240 的像素数，收到 "${args["cut-width"]}"。`);
      process.exit(1);
    }
    const pad = Math.max(0.02, rawPad);
    const cutWidth = Math.max(240, rawWidth);
    const cutsDir = path.join(outDir, "cuts");
    ensureDir(cutsDir);
    for (const name of fs.readdirSync(cutsDir)) {
      if (/^cut-\d+_.+\.jpg$/.test(name)) fs.rmSync(path.join(cutsDir, name), { force: true });
    }
    let cursor = 0;
    for (let index = 0; index < plan.length - 1; index += 1) {
      const before = plan[index];
      const after = plan[index + 1];
      const boundary = cursor + Number(before.duration || 0);
      cursor = boundary;
      const tA = Math.max(0, boundary - pad);
      const tB = Math.min(Math.max(0, duration - 0.02), boundary + pad);
      const label = `${String(index + 1).padStart(2, "0")}_${before.shot_id || "?"}-${after.shot_id || "?"}`;
      const target = path.join(cutsDir, `cut-${label}.jpg`);
      const result = run(
        ffmpeg,
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-ss",
          String(tA.toFixed(3)),
          "-i",
          file,
          "-ss",
          String(tB.toFixed(3)),
          "-i",
          file,
          "-filter_complex",
          `[0:v]scale=${cutWidth}:-2[a];[1:v]scale=${cutWidth}:-2[b];[a][b]hstack=inputs=2`,
          "-frames:v",
          "1",
          "-q:v",
          "3",
          target,
        ],
        { allowFail: true },
      );
      if (result.status === 0 && fs.existsSync(target)) {
        cuts.push({
          index: index + 1,
          from: before.shot_id || null,
          to: after.shot_id || null,
          at: Number(boundary.toFixed(3)),
          transition: after.transition || "cut",
          file: target,
        });
      } else {
        cutErrors.push(
          `${before.shot_id || index} → ${after.shot_id || index + 1}：${(result.stderr || "").trim().slice(-200) || "抽帧失败"}`,
        );
      }
    }
  }
}

// 采样合同：固定为每镜起/中/落三帧、每个切点、成片首尾。agent 不再随意
// 抽帧；确实要看别处时必须用 --extra 并给出理由，写进 review-plan.json。
const reviewDir = path.join(outDir, "review");
const reviewShotsDir = path.join(reviewDir, "shots");
const reviewExtraDir = path.join(reviewDir, "extra");
const reviewPlanFile = path.join(reviewDir, "review-plan.json");
const reviewIndexFile = path.join(reviewDir, "index.md");

function projectRel(target) {
  const relative = path.relative(project, target);
  return (relative && !relative.startsWith("..") ? relative : target).split(path.sep).join("/");
}

function reviewRel(target) {
  return path.relative(reviewDir, target).split(path.sep).join("/");
}

function cleanJpgs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (/\.jpe?g$/i.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  }
}

function grabFrame(time, target, width = 480) {
  const safeTime = Math.max(0, Math.min(Math.max(0, duration - 0.02), Number(time)));
  const result = run(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      String(safeTime.toFixed(3)),
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      `scale=${width}:-2`,
      "-q:v",
      "3",
      target,
    ],
    { allowFail: true },
  );
  return {
    ok: result.status === 0 && fs.existsSync(target),
    time: Number(safeTime.toFixed(3)),
    error: result.status === 0 ? null : (result.stderr || "抽帧失败").trim().slice(-200),
  };
}

const reviewPlan = {
  version: 1,
  file,
  duration,
  contract: {
    shot_frames: ["start", "mid", "end"],
    cut_points: "每个切点取前一镜落帧与后一镜起帧；--cuts 另出并排图",
    film_edges: ["head", "tail"],
    extra_requires_reason: true,
  },
  shots: [],
  cuts: [],
  edges: [],
  extras: [],
  missing: [],
  generated_at: new Date().toISOString(),
};

const reviewMissing = [];
if (wantReview) {
  ensureDir(reviewDir);
  ensureDir(reviewShotsDir);
  cleanJpgs(reviewShotsDir);
  // 上一轮额外抽帧不能留在目录里冒充本轮证据，每次重跑都清空。
  cleanJpgs(reviewExtraDir);
  const videoEnd = Math.min(duration, Number(video?.duration) || duration);
  const tailTime = Math.max(0, videoEnd - Math.max(0.05, 1.5 / parseFps(video?.avg_frame_rate)));

  for (const edge of [
    { kind: "head", label: "成片首帧", time: 0, name: "film_head.jpg" },
    { kind: "tail", label: "成片尾帧", time: tailTime, name: "film_tail.jpg" },
  ]) {
    const target = path.join(reviewDir, edge.name);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    const result = grabFrame(edge.time, target, 540);
    reviewPlan.edges.push({
      kind: edge.kind,
      label: edge.label,
      time: result.time,
      file: projectRel(target),
      ok: result.ok,
      ...(result.error ? { error: result.error } : {}),
    });
    if (!result.ok) reviewMissing.push(`${edge.label} @${result.time}s`);
  }

  const shots = Array.isArray(timelineData?.shots) ? timelineData.shots : [];
  let cursor = 0;
  for (let index = 0; index < shots.length; index += 1) {
    const shot = shots[index];
    const shotDuration = Math.max(0, Number(shot.duration || 0));
    const start = cursor;
    const end = cursor + shotDuration;
    cursor = end;
    const id = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`).replace(/[^\w.-]+/g, "_");
    // 起/落各让 0.15s（长镜头）或 10%（短镜头），避开切点本身的过渡帧。
    const offset = Math.min(0.15, shotDuration * 0.1);
    const points = [
      { kind: "start", label: "起", local: offset },
      { kind: "mid", label: "中", local: shotDuration / 2 },
      { kind: "end", label: "落", local: Math.max(0, Math.min(shotDuration - 0.02, shotDuration - offset)) },
    ];
    const samples = [];
    const files = [];
    for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      const point = points[pointIndex];
      const target = path.join(
        reviewShotsDir,
        `${id}_${String(pointIndex + 1).padStart(2, "0")}_${point.kind}.jpg`,
      );
      const result = grabFrame(start + point.local, target);
      samples.push({
        kind: point.kind,
        label: point.label,
        time: result.time,
        file: projectRel(target),
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
      });
      if (result.ok) files.push(target);
      else reviewMissing.push(`${id} ${point.label} @${result.time}s`);
    }
    let strip = null;
    if (files.length === 3) {
      const stripFile = path.join(reviewShotsDir, `${id}_strip.jpg`);
      const result = run(
        ffmpeg,
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          files[0],
          "-i",
          files[1],
          "-i",
          files[2],
          "-filter_complex",
          "[0:v][1:v][2:v]hstack=inputs=3",
          "-frames:v",
          "1",
          "-q:v",
          "3",
          stripFile,
        ],
        { allowFail: true },
      );
      if (result.status === 0 && fs.existsSync(stripFile)) strip = projectRel(stripFile);
      else reviewMissing.push(`${id} 采样条`);
    }
    reviewPlan.shots.push({
      shot_id: shot.shot_id || id,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number(shotDuration.toFixed(3)),
      samples,
      strip,
    });
  }

  // 切点不依赖 --cuts：落帧/起帧本来就属于采样合同，--cuts 只是额外并排图。
  for (let index = 0; index < reviewPlan.shots.length - 1; index += 1) {
    const before = reviewPlan.shots[index];
    const after = reviewPlan.shots[index + 1];
    reviewPlan.cuts.push({
      index: index + 1,
      from: before.shot_id,
      to: after.shot_id,
      at: Number(before.end.toFixed(3)),
      transition: shots[index + 1]?.transition || "cut",
      before: before.samples.find((sample) => sample.kind === "end")?.file || null,
      after: after.samples.find((sample) => sample.kind === "start")?.file || null,
      pair: cuts.find((cut) => cut.index === index + 1)?.file
        ? projectRel(cuts.find((cut) => cut.index === index + 1).file)
        : null,
    });
  }

  if (extraTimes.length) {
    ensureDir(reviewExtraDir);
    for (const time of extraTimes) {
      const target = path.join(reviewExtraDir, `extra-${time.toFixed(2)}s.jpg`);
      const result = grabFrame(time, target);
      reviewPlan.extras.push({
        time: result.time,
        reason: String(args.reason).trim(),
        file: projectRel(target),
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
      });
      if (!result.ok) reviewMissing.push(`额外 ${result.time}s`);
    }
  }
}

reviewPlan.missing = [...new Set(reviewMissing)];
let reviewPacket = null;
let reviewPacketError = null;
if (wantReview) {
  fs.writeFileSync(reviewPlanFile, JSON.stringify(reviewPlan, null, 2), "utf8");

  const link = (filePath) => `[${path.basename(filePath)}](${reviewRel(path.resolve(project, filePath))})`;
  const lines = [
    "# 采样复核索引",
    "",
    "> Codex 默认只打开 [ai/index.md](ai/index.md) 里的联系表；本页原图仅供失败镜头高清复核。",
    "",
    `- 成片：${path.basename(file)}`,
    `- 时长：${duration.toFixed(2)} 秒`,
    "- 合同：每镜起/中/落 3 帧；每个切点由前一镜落帧与后一镜起帧覆盖；成片首尾各 1 帧。",
    "- 额外抽帧必须带理由，记录在 `review-plan.json`。",
    "",
    "## 成片首尾",
    "",
    ...reviewPlan.edges.map(
      (edge) => `- ${edge.label} ${edge.time.toFixed(2)}s：${edge.ok ? link(edge.file) : "未生成"}`,
    ),
    "",
    "## 每镜三帧",
    "",
    "| 镜头 | 区间 | 起 | 中 | 落 | 采样条 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...reviewPlan.shots.map((shot) => {
      const cell = (kind) => {
        const sample = shot.samples.find((item) => item.kind === kind);
        return sample?.ok ? link(sample.file) : "缺失";
      };
      return `| ${shot.shot_id} | ${shot.start.toFixed(2)}–${shot.end.toFixed(2)}s | ${cell("start")} | ${cell("mid")} | ${cell("end")} | ${shot.strip ? link(shot.strip) : "缺失"} |`;
    }),
    "",
    "## 切点",
    "",
    ...(reviewPlan.cuts.length
      ? [
          "| # | 前一镜 | 后一镜 | 切点 | 前一镜落帧 | 后一镜起帧 | 并排图 |",
          "| --- | --- | --- | --- | --- | --- | --- |",
          ...reviewPlan.cuts.map(
            (cut) =>
              `| ${cut.index} | ${cut.from} | ${cut.to} | ${cut.at.toFixed(2)}s | ${cut.before ? link(cut.before) : "-"} | ${cut.after ? link(cut.after) : "-"} | ${cut.pair ? link(cut.pair) : "-（未加 --cuts）"} |`,
          ),
        ]
      : ["无切点。"]),
    "",
    "## 额外抽帧",
    "",
    ...(reviewPlan.extras.length
      ? reviewPlan.extras.map(
          (extra) => `- ${extra.time.toFixed(2)}s：${extra.reason}（${extra.ok ? link(extra.file) : "未生成"}）`,
        )
      : ["无。"]),
    "",
    "## 复核顺序",
    "",
    "1. 先看每镜采样条：起/中/落是否同一人物、服装、道具、光线。",
    "2. 再看切点：左落帧与右起帧的动作、视线、道具能否接上。",
    "3. 最后看首尾：开头是否抓住人，结尾是否形成落点。",
    "4. 任何额外疑点都加 `--extra <秒> --reason <理由>` 重跑，不接受无理由抽帧。",
    "",
    ...(reviewPlan.missing.length
      ? ["## 缺失", "", ...reviewPlan.missing.map((item) => `- ${item}`), ""]
      : []),
  ];
  fs.writeFileSync(reviewIndexFile, lines.join("\n"), "utf8");

  const reviewItems = reviewPlan.shots
    .map((shot) => ({
      file: shot.strip || shot.samples.find((sample) => sample.ok)?.file,
      shot_id: shot.shot_id,
      label: shot.shot_id,
    }))
    .filter((item) => item.file);
  if (!reviewItems.length) {
    for (const edge of reviewPlan.edges) {
      if (edge.ok) reviewItems.push({ file: edge.file, shot_id: edge.kind, label: edge.label });
    }
  }
  try {
    reviewPacket = createReviewPacket({
      ffmpeg,
      project,
      items: reviewItems,
      outDir: path.join(reviewDir, "ai"),
      title: `${path.basename(file)} 成片采样`,
    });
    reviewPlan.ai_review = {
      index: reviewRel(path.join(reviewDir, "ai", "index.md")),
      packet: reviewRel(path.join(reviewDir, "ai", "review-packet.json")),
      source_images: reviewPacket.source_images,
      sheets: reviewPacket.totals.sheets,
      batches: reviewPacket.totals.batches,
    };
  } catch (error) {
    reviewPacketError = error.message;
  }
  fs.writeFileSync(reviewPlanFile, JSON.stringify(reviewPlan, null, 2), "utf8");
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
}

const silenceResult = audio
  ? run(ffmpeg, ["-hide_banner", "-i", file, "-af", "silencedetect=n=-45dB:d=2.5", "-f", "null", "-"], { allowFail: true })
  : { stdout: "", stderr: "" };
const silenceIntervals = [];
const silenceText = `${silenceResult.stderr}\n${silenceResult.stdout}`;
for (const match of silenceText.matchAll(/silence_start:\s*([\d.]+)[\s\S]*?silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)) {
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end - start > 0.5 && start > 0.1 && end < duration - 0.1) silenceIntervals.push({ start, end, duration: Number(match[3]) });
}

check("视频流", Boolean(video), video ? `${video.codec_name} ${video.width}x${video.height}` : "没有视频流");
check("时长", duration > 0.5, `${duration.toFixed(2)} 秒`);
check("音频流", Boolean(audio), audio ? `${audio.codec_name} ${audio.sample_rate}Hz ${audio.channels}ch` : "没有音频流");
check(
  "静音区间",
  true,
  silenceIntervals.length
    ? `检测到需人工听辨的区间：${silenceIntervals.map((item) => `${item.start.toFixed(1)}–${item.end.toFixed(1)}s`).join("、")}`
    : "未检测到 2.5 秒以上中途静音；自动检测不代替人工听验",
);
const expectedSpec = outputSpecOf(projectConfig, timelineData);
const expectedDimensions = expectedSpec.resolution
  ? expectedSpec
  : timelineData?.width && timelineData?.height
    ? { width: Number(timelineData.width), height: Number(timelineData.height) }
    : null;
check(
  "分辨率",
  Boolean(video?.width && video?.height && expectedDimensions && video.width === expectedDimensions.width && video.height === expectedDimensions.height),
  expectedDimensions ? `实际 ${video?.width || "?"}x${video?.height || "?"} / 要求 ${expectedDimensions.width}x${expectedDimensions.height}（${expectedSpec.aspect || "画幅未确认"} / ${expectedSpec.resolution || "旧项目"}）` : "未找到项目规格",
);
check("黑帧", blackFrames.every((item) => item.duration < 1.2), blackFrames.length ? JSON.stringify(blackFrames) : "未检测到");
check(
  "冻结",
  unexpectedFreezes.every((item) => item.duration < 3.0),
  unexpectedFreezes.length
    ? `${unexpectedFreezes.length} 段非预期冻结，最长 ${Math.max(...unexpectedFreezes.map((item) => item.duration)).toFixed(2)}s`
    : expectedFreezes.length
      ? `未发现异常；${expectedFreezes.length} 段来自静态图镜头的预期静止`
      : "未检测到",
);
check(
  "响度",
  loudness === null ? false : isSilent ? allowSilent : loudness >= -24 && loudness <= -10,
  loudness === null
    ? "未读取到"
    : isSilent
      ? allowSilent
        ? `${loudness.toFixed(1)} LUFS（整片静音，已用 --allow-silent 放行）`
        : `${loudness.toFixed(1)} LUFS（整片静音；确属有意请加 --allow-silent）`
      : `${loudness.toFixed(1)} LUFS（建议 -16 左右）`,
);
check(
  "真峰值",
  truePeak === null ? isSilent && allowSilent : truePeak <= -0.5,
  truePeak === null
    ? isSilent && allowSilent
      ? "整片静音，无峰值"
      : "未读取到"
    : truePeak <= -0.5 && truePeak > -1.5
      ? `${truePeak.toFixed(1)} dBFS（通过上限 -0.5；建议 ≤ -1.5）`
      : `${truePeak.toFixed(1)} dBFS（上限 -0.5，建议 ≤ -1.5）`,
);
check("联系表", fs.existsSync(contactSheet), contactSheet);
if (wantReview) {
  check("抽帧", true, "由下方采样合同覆盖");
} else {
  check("抽帧", sampleFrames.length > 0, sampleFrames.map((item) => path.basename(item)).join(" / ") || "未生成");
}
if (wantCuts) {
  const expected = Math.max(0, (timelineData?.shots || []).length - 1);
  check(
    "切点边界帧",
    cutErrors.length === 0 && cuts.length === expected,
    cutErrors.length
      ? cutErrors.join("；")
      : `${cuts.length}/${expected} 个切点，目录 ${path.join(outDir, "cuts")}`,
  );
}

if (!wantReview) {
  check("采样合同", true, "已用 --no-review 跳过");
} else if (!timelineData || !Array.isArray(timelineData.shots) || timelineData.shots.length === 0) {
  check(
    "采样合同",
    reviewPlan.edges.every((edge) => edge.ok) && reviewPlan.missing.length === 0,
    `无时间线镜头：只生成成片首尾，${path.join(reviewDir, "index.md")}`,
  );
} else {
  const expectedFrames = timelineData.shots.length * 3;
  const actualFrames = reviewPlan.shots.reduce(
    (sum, shot) => sum + shot.samples.filter((sample) => sample.ok).length,
    0,
  );
  check(
    "采样合同",
    reviewPlan.missing.length === 0 && actualFrames === expectedFrames,
    reviewPlan.missing.length
      ? `缺 ${reviewPlan.missing.length} 项：${reviewPlan.missing.slice(0, 6).join("；")}`
      : `${reviewPlan.shots.length} 镜 × 3 帧 + 首尾 2 帧，共 ${actualFrames + reviewPlan.edges.filter((edge) => edge.ok).length} 帧，索引 ${reviewIndexFile}`,
  );
}
if (wantReview) {
  check(
    "轻量审查包",
    Boolean(reviewPacket),
    reviewPacket
      ? `${reviewPacket.source_images} 张原图 → ${reviewPacket.totals.sheets} 张联系表 / ${reviewPacket.totals.batches} 批，索引 ${path.join(reviewDir, "ai", "index.md")}`
      : reviewPacketError || "未生成",
  );
}

check(
  "额外采样",
  extraTimes.length === 0 || reviewPlan.extras.every((extra) => extra.ok && extra.reason),
  extraTimes.length
    ? `${reviewPlan.extras.length} 帧，均带理由：${reviewPlan.extras.map((extra) => extra.reason).join("；")}`
    : "未额外抽帧",
);

function listFiles(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listFiles(full));
    else result.push(full);
  }
  return result;
}

const rootStrayPngs = fs
  .readdirSync(project)
  .filter((name) => {
    const full = path.join(project, name);
    return /^_.*\.png$/i.test(name) && fs.statSync(full).isFile();
  });
const checkDir = path.join(project, "06_video", "check");
const checkLeftovers = listFiles(checkDir);
const scopeProblems = [
  ...(rootStrayPngs.length ? [`项目根目录 ${rootStrayPngs.length} 个 _*.png`] : []),
  ...(checkLeftovers.length ? [`${path.relative(project, checkDir).split(path.sep).join("/")} ${checkLeftovers.length} 个残留`] : []),
];
check(
  "产物散落",
  !strictScope || scopeProblems.length === 0,
  scopeProblems.length
    ? `${scopeProblems.join("；")}${strictScope ? "" : "（仅警告；加 --strict-scope 可判失败）"}`
    : "未发现",
);

const failed = checks.filter((item) => !item.ok);
const report = {
  file,
  duration,
  width: video?.width,
  height: video?.height,
  fps: video?.avg_frame_rate,
  video_codec: video?.codec_name,
  audio_codec: audio?.codec_name,
  loudness,
  true_peak: truePeak,
  silence_intervals: silenceIntervals,
  black_frames: blackFrames,
  freezes,
  unexpected_freezes: unexpectedFreezes,
  expected_static_freezes: expectedFreezes,
  ...(wantCuts ? { cuts, cut_errors: cutErrors } : {}),
  ...(wantReview ? { review: reviewPlan, review_plan: reviewPlanFile, review_index: reviewIndexFile } : {}),
  checks,
  contact_sheet: contactSheet,
  sample_frames: sampleFrames,
  generated_at: new Date().toISOString(),
};

fs.writeFileSync(path.join(outDir, "qc-report.json"), JSON.stringify(report, null, 2), "utf8");

const lines = [
  "# 成片技术质检报告",
  "",
  `- 文件：${path.basename(file)}`,
  `- 时长：${duration.toFixed(2)} 秒`,
  `- 画面：${video ? `${video.width}x${video.height} / ${video.avg_frame_rate} / ${video.codec_name}` : "无视频流"}`,
  `- 声音：${audio ? `${audio.codec_name} / ${audio.sample_rate}Hz / ${audio.channels}ch` : "无音频流"}`,
  `- 响度：${loudness === null ? "未读取到" : `${loudness.toFixed(1)} LUFS`}`,
  `- 真峰值：${truePeak === null ? "未读取到" : `${truePeak.toFixed(1)} dBFS`}`,
  `- 联系表：${contactSheet}`,
  `- 抽帧：${wantReview ? "见采样合同" : sampleFrames.map((item) => path.basename(item)).join(" / ") || "未生成"}`,
  ...(wantReview ? [`- 采样索引：${reviewIndexFile}`] : []),
  ...(reviewPacket ? [`- 轻量审查包：${path.join(reviewDir, "ai", "index.md")}`] : []),
  "",
  "## 自动检查",
  "",
  "| 检查 | 结果 | 说明 |",
  "| --- | --- | --- |",
  ...checks.map((item) => `| ${item.name} | ${item.ok ? "通过" : "需处理"} | ${item.detail} |`),
  "",
  "## 黑帧",
  "",
  blackFrames.length
    ? blackFrames.map((item) => `- ${item.start.toFixed(2)}s - ${item.end.toFixed(2)}s（${item.duration.toFixed(2)}s）`).join("\n")
    : "未检测到持续 0.3 秒以上的黑帧。",
  "",
  "## 冻结",
  "",
  freezes.length
    ? [
        ...unexpectedFreezes.map(
          (item) => `- 非预期：${item.start.toFixed(2)}s - ${item.end.toFixed(2)}s（${item.duration.toFixed(2)}s）`,
        ),
        ...expectedFreezes.map(
          (item) => `- 预期静止（静态图镜头）：${item.start.toFixed(2)}s - ${item.end.toFixed(2)}s（${item.duration.toFixed(2)}s）`,
        ),
      ].join("\n")
    : "未检测到持续 1.5 秒以上的冻结。",
  "",
  ...(wantCuts
    ? [
        "## 切点边界帧",
        "",
        "每张为「切点前最后几帧 | 切点后最初几帧」并排；逐张检查动作、视线、道具、光是否接得上。",
        "",
        cuts.length
          ? [
              "| # | 前一镜 | 后一镜 | 切点 | 转场 | 文件 |",
              "| --- | --- | --- | --- | --- | --- |",
              ...cuts.map(
                (item) =>
                  `| ${item.index} | ${item.from || "-"} | ${item.to || "-"} | ${item.at.toFixed(2)}s | ${item.transition} | ${path.basename(item.file)} |`,
              ),
            ].join("\n")
          : "未生成。",
        ...(cutErrors.length ? ["", ...cutErrors.map((item) => `- 失败：${item}`)] : []),
        "",
      ]
    : []),
  ...(wantReview
    ? [
        "## 采样合同",
        "",
        "每镜起/中/落三帧，每个切点由前一镜落帧与后一镜起帧覆盖，成片首尾各一帧；Codex 默认入口是 `review/ai/index.md`，原图清单在 `review/index.md`。",
        "",
        `- 镜头：${reviewPlan.shots.length}`,
        `- 切点：${reviewPlan.cuts.length}`,
        `- 额外抽帧：${reviewPlan.extras.length}`,
        `- 缺失：${reviewPlan.missing.length ? reviewPlan.missing.join("；") : "无"}`,
        "",
        ...(reviewPlan.extras.length
          ? ["额外抽帧理由：", "", ...reviewPlan.extras.map((extra) => `- ${extra.time.toFixed(2)}s：${extra.reason}`), ""]
          : []),
      ]
    : []),
  "## 人工必检",
  "",
  "先按 `review/ai/index.md` 的批次看联系表，只对失败镜头打开高清原图；再完整播放一次听声音。",
  "",
  "- [ ] 前 3 秒是否看懂人物、冲突或承诺",
  "- [ ] 每个切点是否接得上（动作、视线、道具、光线）",
  "- [ ] 对白是否清楚，音乐是否盖住人声",
  "- [ ] 字幕是否错字、挡脸、断句错误",
  "- [ ] 最后一镜是否形成落点或追更动力",
  "",
];

fs.writeFileSync(path.join(outDir, "qc-report.md"), lines.join("\n"), "utf8");

console.log(`QC：${failed.length ? `${failed.length} 项需处理` : "自动检查通过"} → ${path.join(outDir, "qc-report.md")}`);
for (const item of checks) {
  console.log(`- ${item.ok ? "✓" : "✗"} ${item.name}：${item.detail}`);
}
if (failed.length) process.exitCode = 1;
