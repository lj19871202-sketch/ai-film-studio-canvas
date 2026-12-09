#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertInside,
  ensureDir,
  findFfmpeg,
  findFfprobe,
  parseArgs,
  probe,
  probeDuration,
  run,
} from "./lib/ffmpeg.mjs";
import { loadTimeline } from "./lib/timeline.mjs";
import { isRouteB, sampleGateProblems } from "./lib/route-b-sample.mjs";
import { writeAutoProfile } from "./lib/auto-profile.mjs";
import { missingRouteAClips, productionGateProblems } from "./lib/production-gate.mjs";
import { postGenerationGateProblems } from "./lib/post-generation-review.mjs";
import { qualityGateProblems } from "./lib/quality-gate.mjs";
import { qualityGateProblems as integratedQualityGateProblems } from "./lib/quality-control-center.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/render_film.mjs --project <项目目录> [选项]

按 06_edit/timeline.json 用 ffmpeg 渲染成片，生成字幕、报告与最终 mp4。

  --timeline <路径>  时间线，默认 06_edit/timeline.json
  --output <路径>    成片路径，默认 07_delivery/film.mp4
  --srt <路径>       外挂字幕，默认 07_delivery/subtitles.srt
  --ass <路径>       生成 ASS 字幕的路径
  --report <路径>    渲染报告，默认 06_edit/render-report.json
  --preset <档位>    x264 预设，默认 medium
  --crf <0-51>       画质，默认 18
  --dry-run          只校验时间线与素材，不实际编码
  --no-cache         忽略分段缓存，全部重转

正式主片与按集正片会执行创作、渠道封印、画布新鲜度和导演闸门；
衍生剪辑与项目外预览不重复执行这些入口校验。

分段缓存按“源文件 + 尺寸/修改时间 + 裁切区间 + 滤镜参数”取摘要，
只重转改动过的镜头；缓存放在 06_edit/_render_cache。`);
  process.exit(0);
}
for (const flag of ["timeline", "output", "srt", "ass", "report", "preset", "crf"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
const autoProfile = writeAutoProfile(project);
if (autoProfile) {
  console.log(`片型自动识别：${autoProfile.label}（依据：${autoProfile.basis.join("；")}）`);
}
const timelineFile = path.resolve(project, args.timeline || "06_edit/timeline.json");

// 样张闸门只拦“整片正式渲染”；样张自己的子时间线在
// 06_edit/b-sample.timeline.json，不受这道闸门影响。
const timelineRel = path.relative(project, timelineFile).replaceAll("\\", "/");
const isSampleTimeline = /^06_edit\/b-sample(?:-[A-Za-z0-9]+)?\.timeline\.json$/.test(timelineRel);
// 只拦主片与按集正片；衍生剪辑（06_edit/derivatives/）和临时预览
// 不重复走样张闸门，它们用的是已经通过的主片素材。
const isFeatureTimeline =
  timelineRel === "06_edit/timeline.json" ||
  /^06_edit\/timeline-E[A-Za-z0-9]+\.json$/.test(timelineRel);
if (isFeatureTimeline) {
  const gate = productionGateProblems(project, { context: "正式渲染" });
  if (String(gate.config.channels?.route || "").toUpperCase() === "A") {
    const missingClips = missingRouteAClips(project, gate.shots);
    if (missingClips.length) {
      gate.problems.push(
        `路线 A 缺 ${missingClips.length} 个视频片段：${missingClips.map((shot) => shot.shot_id || "(未命名)").join("、")}；不能用运镜补位。`,
      );
    }
  }
  for (const item of gate.warnings) console.warn(`提示：${item}`);
  // 修复生成的新 take 必须先完成局部复审和人工验收，且验收绑定当前视频哈希。
  gate.problems.push(...postGenerationGateProblems(project));
  // 所有镜头的语义复审闸门由 project.json 的 quality_engine.gate 控制。
  gate.problems.push(...qualityGateProblems(project, gate.shots));
  gate.problems.push(...integratedQualityGateProblems(project, "render"));
  if (gate.problems.length) {
    console.error(`正式生产闸门未通过，不能渲染：\n${gate.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
}
if (isRouteB(project) && !isSampleTimeline && isFeatureTimeline) {
  const timelineForGate = fs.existsSync(timelineFile)
    ? JSON.parse(fs.readFileSync(timelineFile, "utf8").replace(/^\uFEFF/, ""))
    : null;
  const problems = timelineForGate
    ? sampleGateProblems(project, timelineForGate, timelineRel)
    : [];
  if (problems.length) {
    console.error("路线 B 样张闸门未通过，不能渲染整片：");
    for (const problem of problems) console.error(`- ${problem}`);
    console.error(
      '\n  先出样张：node scripts/sample_route_b.mjs --project "<项目>"\n' +
        '  看片后记录：--mark "S001=pass,S004=pass"',
    );
    process.exit(2);
  }
}

// --crf/--preset 直接进 ffmpeg；非法值会让编码器在渲染末尾才失败，
// 前面的分段全部白转。入口先校验。
const crf = Number(args.crf ?? 18);
if (!Number.isInteger(crf) || crf < 0 || crf > 51) {
  console.error(`--crf 必须是 0–51 的整数，收到 "${args.crf}"。`);
  process.exit(1);
}
const PRESETS = [
  "ultrafast", "superfast", "veryfast", "faster", "fast", "medium",
  "slow", "slower", "veryslow", "placebo",
];
const preset = String(args.preset || "medium");
if (!PRESETS.includes(preset)) {
  console.error(`--preset 只能是 ${PRESETS.join(" / ")}，收到 "${preset}"。`);
  process.exit(1);
}

if (!fs.existsSync(timelineFile)) {
  console.error(`找不到时间线：${timelineFile}`);
  console.error("先运行：node scripts/new_project.mjs --dir <项目目录> --title <片名>");
  process.exit(1);
}

const plan = loadTimeline(timelineFile, project);
if (plan.problems.length) {
  console.error("时间线校验失败：");
  for (const problem of plan.problems) console.error(`- ${problem}`);
  process.exit(1);
}

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const output = path.resolve(project, args.output || plan.raw.output || "07_delivery/film.mp4");
const deliveryDir = path.dirname(output);
ensureDir(deliveryDir);

const workDir = path.join(project, "06_edit", "_render");
assertInside(project, workDir);
fs.rmSync(workDir, { recursive: true, force: true });
ensureDir(workDir);
const cacheDir = path.join(project, "06_edit", "_render_cache");
assertInside(project, cacheDir);
if (!args["no-cache"]) ensureDir(cacheDir);

const W = plan.width;
const H = plan.height;
const FPS = plan.fps;
const total = plan.total;
const dryRun = Boolean(args["dry-run"]);
// 分段编码参数变了就必须换缓存命名空间，否则会命中旧编码产物。
const SEGMENT_CACHE_VERSION = 1;

function filterPath(file) {
  return path.relative(project, file).replaceAll("\\", "/");
}

function imageFilter(shot, motion) {
  if (motion === "static" || shot.fit === "contain") {
    const fit =
      shot.fit === "contain"
        ? `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`
        : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
    return `${fit},setsar=1,trim=duration=${shot.duration},setpts=PTS-STARTPTS`;
  }

  const frames = Math.max(1, Math.round(shot.duration * FPS) - 1);
  const bigW = Math.round(W * 1.25);
  const bigH = Math.round(H * 1.25);
  let zoompan = "";
  if (motion === "zoom-in") {
    zoompan = `zoompan=z='1+0.10*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}`;
  } else if (motion === "zoom-out") {
    zoompan = `zoompan=z='1.10-0.10*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}`;
  } else if (motion === "pan-left") {
    zoompan = `zoompan=z='1.08':x='(iw-iw/zoom)*(1-on/${frames})':y='(ih-ih/zoom)/2':d=1:s=${W}x${H}:fps=${FPS}`;
  } else if (motion === "pan-right") {
    zoompan = `zoompan=z='1.08':x='(iw-iw/zoom)*(on/${frames})':y='(ih-ih/zoom)/2':d=1:s=${W}x${H}:fps=${FPS}`;
  } else {
    throw new Error(`未知 motion：${motion}`);
  }
  return `scale=${bigW}:${bigH}:force_original_aspect_ratio=increase,crop=${bigW}:${bigH},${zoompan},setsar=1,trim=duration=${shot.duration},setpts=PTS-STARTPTS`;
}

function videoFilter(shot) {
  const fit =
    shot.fit === "contain"
      ? `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`
      : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  return `${fit},fps=${FPS},setsar=1,tpad=stop_mode=clone:stop_duration=${shot.duration},trim=duration=${shot.duration},setpts=PTS-STARTPTS`;
}

function buildSegment(shot, index) {
  const isImage = shot.source.kind === "image";
  const input = isImage
    ? ["-loop", "1", "-framerate", String(FPS), "-t", String(shot.duration), "-i", shot.source.path]
    : [
        ...(shot.sourceIn > 0 ? ["-ss", String(shot.sourceIn)] : []),
        "-i",
        shot.source.path,
      ];
  const motion = shot.motion || "static";
  const baseFilter = isImage ? imageFilter(shot, motion) : videoFilter(shot);
  const fadeIn = shot.fadeIn > 0 ? shot.fadeIn : shot.transition === "fade" ? 0.18 : 0;
  const fadeOut = shot.fadeOut > 0 ? shot.fadeOut : shot.transition === "fade" ? 0.18 : 0;
  const fadeParts = [];
  if (fadeIn > 0) fadeParts.push(`fade=t=in:st=0:d=${fadeIn}`);
  if (fadeOut > 0) {
    fadeParts.push(`fade=t=out:st=${Math.max(0, shot.duration - fadeOut)}:d=${fadeOut}`);
  }
  const fade = fadeParts.length ? `,${fadeParts.join(",")}` : "";
  const vf = `${baseFilter}${fade}`;
  // 缓存键必须覆盖所有会改变这一段画面的输入；只用路径会把“素材换了
  // 但文件名没变”当成命中，直接复用旧画面。
  const stat = fs.statSync(shot.source.path);
  const cacheKey = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        v: SEGMENT_CACHE_VERSION,
        source: shot.source.path.replaceAll("\\", "/"),
        size: stat.size,
        mtime_ms: Math.round(stat.mtimeMs),
        kind: shot.source.kind,
        source_in: Number(shot.sourceIn || 0),
        duration: Number(shot.duration || 0),
        motion: shot.motion || "static",
        fit: shot.fit || "cover",
        fade_in: fadeIn,
        fade_out: fadeOut,
        fps: FPS,
        width: W,
        height: H,
        filter: vf,
      }),
    )
    .digest("hex")
    .slice(0, 16);
  const cached = args["no-cache"]
    ? null
    : path.join(cacheDir, `seg_${cacheKey}.mp4`);
  if (cached && fs.existsSync(cached)) {
    console.log(`缓存命中 ${index + 1}/${plan.shots.length}：${path.basename(cached)}`);
    return cached;
  }
  const segment = path.join(workDir, `seg_${String(index + 1).padStart(4, "0")}.mp4`);
  const command = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    ...input,
    "-vf",
    vf,
    "-t",
    String(shot.duration),
    "-an",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(FPS),
    "-video_track_timescale",
    "90000",
    segment,
  ];
  if (dryRun) {
    console.log(`[dry-run] ${ffmpeg} ${command.join(" ")}`);
  } else {
    if (cached) ensureDir(cacheDir);
    run(ffmpeg, command);
    if (cached) fs.copyFileSync(segment, cached);
  }
  return segment;
}

const segments = plan.shots.map(buildSegment);
const listFile = path.join(workDir, "concat.txt");
fs.writeFileSync(
  listFile,
  segments
    .map((file) => `file '${file.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`)
    .join("\n"),
  "utf8",
);

const concatFile = path.join(workDir, "picture.mp4");
if (!dryRun) {
  const copyResult = run(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      concatFile,
    ],
    { allowFail: true },
  );
  if (copyResult.status !== 0) {
    run(ffmpeg, [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-r",
      String(FPS),
      concatFile,
    ]);
  }
}

function assTime(seconds) {
  // 与 srtTime 同理：先取整到厘秒再拆分，避免 1.9996s 被压成 1.99 而不是 2.00。
  const totalCs = Math.round(Math.max(0, seconds) * 100);
  const cs = totalCs % 100;
  const totalSeconds = Math.floor(totalCs / 100);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function srtTime(seconds) {
  // 先取整到毫秒再拆分。直接 round 小数部分会在 1.9996s 这类值上
  // 产出 ",1000" 的非法时间码。
  const totalMs = Math.round(Math.max(0, seconds) * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function cleanSubtitle(text) {
  return String(text)
    .replace(/\r?\n/g, " ")
    .replaceAll("\\", "＼")
    .replaceAll("{", "｛")
    .replaceAll("}", "｝")
    .replace(/\s+/g, " ")
    .trim();
}

function wrapTwoLines(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const middle = Math.floor(text.length / 2);
  const punctuations = "，。！？；：、,.!?;: ";
  let split = -1;
  for (let offset = 0; offset < Math.floor(maxChars / 2); offset += 1) {
    for (const position of [middle - offset, middle + offset]) {
      if (position > 0 && position < text.length && punctuations.includes(text[position - 1])) {
        split = position;
        break;
      }
    }
    if (split > 0) break;
  }
  if (split <= 0) split = Math.min(maxChars, middle);
  // 破折号“——”是一个整体，不能拆成行尾“—”和行首“—”。
  if (split > 0 && split < text.length && text[split - 1] === "—" && text[split] === "—") {
    split += 1;
  }
  return [text.slice(0, split).trim(), text.slice(split).trim()].filter(Boolean);
}

function splitCue(cue, maxChars) {
  const text = cleanSubtitle(cue.text);
  const limit = maxChars * 2;
  if (text.length <= limit) return [{ ...cue, text }];
  const chunks = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + limit);
    if (end < text.length) {
      const window = text.slice(cursor, end);
      const match = [...window.matchAll(/[，。！？；：、,.!?;:]/g)].pop();
      if (match && match.index > limit * 0.45) end = cursor + match.index + 1;
    }
    chunks.push(text.slice(cursor, end).trim());
    cursor = end;
  }
  const span = Math.max(0.1, cue.end - cue.start);
  const visible = chunks.filter(Boolean);
  const weights = visible.map((chunk) => Math.max(1, chunk.length));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let start = cue.start;
  // 每条至少占一个极小的时间片，但绝不能把 start 推到 cue.end 之后。
  // 之前用 Math.max(0.6, ...) 会在长文本 + 短镜头时产出 end < start 的
  // 非法 SRT（播放器会整条丢弃或错位）。文本过密应由下面的警告提示，
  // 不能让字幕时间码倒流。
  return visible.map((chunk, index) => {
    const isLast = index === visible.length - 1;
    const share = (weights[index] / totalWeight) * span;
    const itemStart = Math.min(cue.end - 0.01, start);
    const itemEnd = isLast
      ? cue.end
      : Math.min(cue.end, Number((itemStart + share).toFixed(3)));
    start = itemEnd;
    return {
      ...cue,
      start: Number(itemStart.toFixed(3)),
      end: Number(Math.max(itemStart + 0.01, itemEnd).toFixed(3)),
      text: chunk,
    };
  });
}

const subtitleSource = plan.raw.subtitle || {};
const maxChars = Math.max(8, Math.min(24, Number(subtitleSource.max_chars || 16)));

function collectCues() {
  const cues = [];
  let shotStart = 0;
  for (const shot of plan.shots) {
    if (Array.isArray(shot.subtitles)) {
      for (const cue of shot.subtitles) {
        if (!cue?.text) continue;
        const start = shotStart + Number(cue.start ?? 0);
        const end = shotStart + Number(cue.end ?? Math.min(shot.duration, Number(cue.start ?? 0) + 2.5));
        if (end > start) cues.push({ start, end, text: cue.text });
      }
    }
    shotStart += shot.duration;
  }
  for (const line of plan.raw.dialogue || []) {
    if (!line?.text || !line.source) continue;
    const start = Number(line.at ?? 0);
    let end = Number(line.end ?? 0);
    if (!end) {
      const audioPath = path.resolve(plan.base, line.source);
      if (fs.existsSync(audioPath)) end = start + Math.max(0.8, probeDuration(audioPath, ffprobe) - 0.05);
    }
    if (!end) end = start + 2.5;
    if (end > start) cues.push({ start, end, text: line.text });
  }
  for (const cue of plan.raw.subtitles || []) {
    if (!cue?.text) continue;
    const start = Number(cue.start ?? 0);
    const end = Number(cue.end ?? start + 2.5);
    if (end > start) cues.push({ start, end, text: cue.text });
  }
  return cues
    .flatMap((cue) => splitCue(cue, maxChars))
    .sort((a, b) => a.start - b.start);
}

const cues = collectCues();
const denseCues = cues
  .map((cue) => {
    const seconds = Math.max(0.01, cue.end - cue.start);
    const chars = String(cue.text || "").replace(/\s/g, "").length;
    return { start: cue.start, cps: chars / seconds };
  })
  .filter((item) => item.cps > 8);
if (denseCues.length) {
  const worst = denseCues.reduce((best, item) => (item.cps > best.cps ? item : best));
  console.warn(
    `字幕过密：${denseCues.length} 条超过 8 字/秒，最严重 ${worst.cps.toFixed(1)} 字/秒` +
      `（${worst.start.toFixed(2)}s 起）。删减旁白或加长镜头，否则观众读不完。`,
  );
}
const subtitleFile = path.resolve(project, args.ass || "06_edit/subtitles.ass");
const srtFile = path.resolve(project, args.srt || "07_delivery/subtitles.srt");
ensureDir(path.dirname(srtFile));

const fontSize = Math.round(H * Number(subtitleSource.size_ratio || 0.045));
const marginV = Math.round(H * Number(subtitleSource.margin_v_ratio || 0.16));
const outline = Math.max(2, Math.round(H * 0.0028));
const shadow = Math.max(1, Math.round(H * 0.0014));
const fontName = subtitleSource.font || "Microsoft YaHei";

const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00141414,&H80000000,0,0,0,0,100,100,0,0,1,${outline},${shadow},2,64,64,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

const assBody = cues
  .map((cue) => {
    const lines = wrapTwoLines(cue.text, maxChars).join("\\N");
    return `Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Default,,0,0,0,,${lines}`;
  })
  .join("\n");

const srtBody = cues
  .map((cue, index) => {
    const lines = wrapTwoLines(cue.text, maxChars).join("\n");
    return `${index + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${lines}\n`;
  })
  .join("\n");

fs.writeFileSync(subtitleFile, assHeader + assBody + "\n", "utf8");
fs.writeFileSync(srtFile, `\uFEFF${srtBody}`, "utf8");

const burnSubtitles = Boolean(subtitleSource.burn ?? true) && cues.length > 0;
const filterParts = [];
filterParts.push(
  burnSubtitles
    ? `[0:v]subtitles=filename='${filterPath(subtitleFile)}'[v]`
    : `[0:v]null[v]`,
);

function audioInputs() {
  const inputs = [];
  const specs = [];
  let shotStart = 0;
  for (const shot of plan.shots) {
    // audio_mode=mute 表示只保留字幕、不播放这条配音；时间线仍保留 audio
    // 字段供审计，但不能在这里把它混进音轨。
    if (shot.audio && shot.audioMode !== "mute") {
      specs.push({
        kind: "voice",
        file: shot.audio,
        at: shotStart + Number(shot.audio_at || 0),
        gain: Number(shot.audio_gain_db || 0),
      });
    }
    shotStart += shot.duration;
  }
  for (const line of plan.raw.dialogue || []) {
    // build_timeline 把“多句台词 + audio_mode=mute”写成 dialogue.mute；
    // 这类条目只上字幕，不能混进音轨。
    if (line?.mute) continue;
    if (!line?.source) continue;
    const file = path.resolve(plan.base, line.source);
    if (!fs.existsSync(file)) continue;
    specs.push({
      kind: "voice",
      file,
      at: Number(line.at ?? 0),
      gain: Number(line.gain_db || 0),
    });
  }
  for (const item of plan.raw.sfx || []) {
    if (!item?.source) continue;
    const file = path.resolve(plan.base, item.source);
    if (!fs.existsSync(file)) continue;
    specs.push({
      kind: "sfx",
      file,
      at: Number(item.at ?? 0),
      gain: Number(item.gain_db || 0),
    });
  }
  const music = plan.raw.music?.source ? path.resolve(plan.base, plan.raw.music.source) : null;
  if (music && fs.existsSync(music)) {
    specs.push({
      kind: "music",
      file: music,
      at: Number(plan.raw.music.at ?? 0),
      gain: Number(plan.raw.music.gain_db ?? -18),
      duck: Boolean(plan.raw.music.duck ?? true),
      fadeIn: Number(plan.raw.music.fade_in ?? 0.8),
      fadeOut: Number(plan.raw.music.fade_out ?? 1.5),
    });
  }
  return specs;
}

const specs = audioInputs();
if (specs.length === 0) {
  console.warn("警告：时间线没有对白、音效或音乐，成片将是纯静音；发布前请确认这是有意为之。");
}
const voiceLabels = [];
const sfxLabels = [];
let musicLabel = null;
let inputIndex = 1;

for (const spec of specs) {
  const delay = Math.max(0, Math.round(spec.at * 1000));
  if (spec.kind === "music") {
    const fadeOutStart = Math.max(0, total - spec.fadeOut);
    filterParts.push(
      `[${inputIndex}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${spec.gain}dB,atrim=0:${total},afade=t=in:st=0:d=${spec.fadeIn},afade=t=out:st=${fadeOutStart}:d=${spec.fadeOut}[music]`,
    );
    musicLabel = "[music]";
  } else {
    const label = `a${inputIndex}`;
    filterParts.push(
      `[${inputIndex}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${spec.gain}dB,adelay=${delay}|${delay}[${label}]`,
    );
    if (spec.kind === "voice") voiceLabels.push(`[${label}]`);
    else sfxLabels.push(`[${label}]`);
  }
  inputIndex += 1;
}

function mixLabels(labels, outputLabel) {
  if (labels.length === 0) return null;
  if (labels.length === 1) {
    filterParts.push(`${labels[0]}anull[${outputLabel}]`);
    return `[${outputLabel}]`;
  }
  filterParts.push(
    `${labels.join("")}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0[${outputLabel}]`,
  );
  return `[${outputLabel}]`;
}

const voiceBus = mixLabels(voiceLabels, "voicebus");
const sfxBus = mixLabels(sfxLabels, "sfxbus");
let musicBus = musicLabel;

if (musicBus && voiceBus && (plan.raw.music?.duck ?? true)) {
  filterParts.push(`${voiceBus}asplit=2[voiceA][voiceB]`);
  filterParts.push(
    `${musicBus}[voiceA]sidechaincompress=threshold=0.04:ratio=6:attack=20:release=320[musicduck]`,
  );
  musicBus = "[musicduck]";
  voiceBus = "[voiceB]";
}

const finalLabels = [voiceBus, musicBus, sfxBus].filter(Boolean);
if (finalLabels.length === 0) {
  filterParts.push(
    `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${total},asetpts=PTS-STARTPTS[aout]`,
  );
} else {
  if (finalLabels.length === 1) {
    filterParts.push(`${finalLabels[0]}anull[mixed]`);
  } else {
    filterParts.push(
      `${finalLabels.join("")}amix=inputs=${finalLabels.length}:duration=longest:dropout_transition=0:normalize=0[mixed]`,
    );
  }
  filterParts.push(
    `[mixed]atrim=0:${total},asetpts=PTS-STARTPTS,loudnorm=I=-16:TP=-1.5:LRA=11[aout]`,
  );
}

const filterFile = path.join(workDir, "filter.txt");
fs.writeFileSync(filterFile, filterParts.join(";\n"), "utf8");

const inputs = ["-i", concatFile];
for (const spec of specs) {
  if (spec.kind === "music") inputs.push("-stream_loop", "-1", "-i", spec.file);
  else inputs.push("-i", spec.file);
}

const command = [
  "-y",
  "-hide_banner",
  "-loglevel",
  "error",
  ...inputs,
  "-filter_complex_script",
  filterFile,
  "-map",
  "[v]",
  "-map",
  "[aout]",
  "-c:v",
  "libx264",
  "-preset",
  preset,
  "-crf",
  String(crf),
  "-pix_fmt",
  "yuv420p",
  "-profile:v",
  "high",
  "-level",
  "4.1",
  "-c:a",
  "aac",
  "-b:a",
  "192k",
  "-ar",
  "48000",
  "-movflags",
  "+faststart",
  "-t",
  String(total),
  "-metadata",
  `title=${plan.raw.title || path.basename(project)}`,
  output,
];

if (dryRun) {
  console.log(`[dry-run] ${ffmpeg} ${command.join(" ")}`);
  console.log(`[dry-run] filter: ${filterFile}`);
  process.exit(0);
}

run(ffmpeg, command, { cwd: project });

const info = probe(output, ffprobe);
const video = info.streams.find((stream) => stream.codec_type === "video");
const audio = info.streams.find((stream) => stream.codec_type === "audio");
const report = {
  output,
  duration: Number(info.format.duration || 0),
  planned_duration: total,
  width: video?.width,
  height: video?.height,
  fps: video?.avg_frame_rate,
  video_codec: video?.codec_name,
  audio_codec: audio?.codec_name,
  subtitle_cues: cues.length,
  shots: plan.shots.length,
  generated_at: new Date().toISOString(),
};
const reportFile = path.resolve(project, args.report || "06_edit/render-report.json");
ensureDir(path.dirname(reportFile));
fs.writeFileSync(
  reportFile,
  JSON.stringify(report, null, 2),
  "utf8",
);

console.log(`成片：${output}`);
console.log(
  `时长 ${report.duration.toFixed(2)}s / 计划 ${total.toFixed(2)}s，${report.width}x${report.height}，${report.fps}，字幕 ${cues.length} 条`,
);
if (Math.abs(report.duration - total) > 0.5) {
  console.warn("警告：成片时长与计划相差超过 0.5 秒，请检查素材或时间线。");
}
