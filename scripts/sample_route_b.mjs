#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import {
  SAMPLE_MAX_SHOTS,
  SAMPLE_MIN_SHOTS,
  isRouteB,
  pickSampleShots,
  readJsonFile,
  sampleDirOf,
  sampleFileOf,
  sampleFingerprint,
  sampleSuffixOf,
} from "./lib/route-b-sample.mjs";

/**
 * 路线 B 样张：从整片时间线挑 2–3 个代表镜头，渲染成可看的样张片，
 * 人工确认后才放行整片。零成本，只用本地 ffmpeg。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/sample_route_b.mjs --project <项目目录> [选项]

路线 B 样张闸门：先出 2–3 个代表镜头，人工确认后再渲染整片。
样张从整片时间线生成子时间线，不调用模型、不产生费用。

  --timeline <路径>      整片时间线，默认 06_edit/timeline.json
  --shots <S001,S004>    指定样张镜头；默认按对白/运镜/长镜自动挑 2–3 个
  --out <相对路径>       样张视频，默认 07_delivery/b-sample[-E01]/b-sample.mp4
  --dry-run              只生成子时间线与清单，不渲染
  --mark <S001=pass,...> 记录人工结论：pass / fail / pending
  --note <文字>          给本次标记附一句说明
  --strict               生成后提示还需人工验收；有 fail 时退出码 2

流程：build_timeline → sample_route_b → 看样张 → --mark → render_film 整片。`);
  process.exit(0);
}
for (const flag of ["timeline", "shots", "out", "mark", "note"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
if (!isRouteB(project)) {
  console.error("当前项目不是路线 B（channels.route 不是 B），不需要样张闸门。");
  process.exit(1);
}
const timelineFile = path.resolve(project, args.timeline || "06_edit/timeline.json");
if (!fs.existsSync(timelineFile)) {
  console.error(`找不到时间线：${timelineFile}\n先跑 build_timeline.mjs。`);
  process.exit(1);
}
const timelineRel = path.relative(project, timelineFile).replaceAll("\\", "/");
const suffix = sampleSuffixOf(timelineRel);
const timeline = readJsonFile(timelineFile);
const shots = Array.isArray(timeline?.shots) ? timeline.shots : [];
if (!shots.length) {
  console.error("时间线没有镜头，无法做样张。");
  process.exit(1);
}

const sampleFile = sampleFileOf(project, timelineRel);
const sampleDir = sampleDirOf(project, timelineRel);
const planFile = path.join(project, `06_edit/b-sample${suffix}.timeline.json`);
const subtitleFile = path.join(sampleDir, "b-sample.srt");
const defaultOut = path
  .relative(project, path.join(sampleDir, "b-sample.mp4"))
  .replaceAll("\\", "/");
const outputRel = String(args.out || defaultOut).replaceAll("\\", "/");
const outputFile = path.resolve(project, outputRel);

const previous = readJsonFile(sampleFile) || null;
const note = typeof args.note === "string" ? args.note.trim() : "";

// ---- 记录人工结论 -------------------------------------------------------
if (args.mark) {
  if (!previous || !Array.isArray(previous.shots) || !previous.shots.length) {
    console.error("还没有样张记录：先跑 node scripts/sample_route_b.mjs --project <项目> 出样张。");
    process.exit(1);
  }
  if (previous.timeline !== timelineRel) {
    console.error(
      `样张记录对应的是 ${previous.timeline}，当前时间线是 ${timelineRel}：先重新出样张再打标。`,
    );
    process.exit(1);
  }
  const currentIds = previous.shots.map((shot) => String(shot.shot_id));
  if (previous.fingerprint !== sampleFingerprint(timeline, currentIds)) {
    console.error("样张之后时间线被改过，旧结论已失效：先重新跑 --b-sample 出样张并看片。");
    process.exit(1);
  }
  const marks = new Map();
  for (const pair of String(args.mark).split(",")) {
    const [id, status] = pair.split("=").map((item) => item.trim());
    if (!id || !status) continue;
    if (!["pass", "fail", "pending"].includes(status)) {
      console.error(`--mark ${id}: 状态 "${status}" 无效，只能是 pass / fail / pending`);
      process.exit(1);
    }
    if (!currentIds.includes(id)) {
      console.error(`--mark ${id}: 该镜头不在样张里，样张镜头是 ${currentIds.join("、")}`);
      process.exit(1);
    }
    marks.set(id, status);
  }
  const marked = previous.shots.map((shot) => {
    if (!marks.has(shot.shot_id)) return shot;
    return {
      ...shot,
      status: marks.get(shot.shot_id),
      checked_at: new Date().toISOString(),
      note,
    };
  });
  const summary = {
    total: marked.length,
    pass: marked.filter((shot) => shot.status === "pass").length,
    fail: marked.filter((shot) => shot.status === "fail").length,
    pending: marked.filter((shot) => shot.status === "pending").length,
  };
  const payload = {
    ...previous,
    summary,
    shots: marked,
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(sampleFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  writeReport(sampleFile, payload);
  console.log(`样张结论：${sampleFile}`);
  console.log(`通过 ${summary.pass}；失败 ${summary.fail}；待验收 ${summary.pending}`);
  if (summary.fail) {
    console.error("有样张镜头失败：先改分镜/运镜/字幕，再重新出样张；不要带失败项渲染整片。");
    process.exit(2);
  }
  if (summary.pending) {
    console.error("还有样张镜头未验收：看片后用 --mark 记录 pass。");
    process.exit(2);
  }
  process.exit(0);
}

// ---- 选镜与子时间线 -----------------------------------------------------
let selected = null;
if (args.shots) {
  const wanted = String(args.shots)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (wanted.length < SAMPLE_MIN_SHOTS || wanted.length > SAMPLE_MAX_SHOTS) {
    console.error(
      `--shots 必须给 ${SAMPLE_MIN_SHOTS}–${SAMPLE_MAX_SHOTS} 个镜头，收到 ${wanted.length} 个。`,
    );
    process.exit(1);
  }
  const known = new Map(shots.map((shot, index) => [String(shot.shot_id || ""), index]));
  const missing = wanted.filter((id) => !known.has(id));
  if (missing.length) {
    console.error(`--shots 里有不存在的镜头：${missing.join("、")}`);
    process.exit(1);
  }
  selected = wanted
    .map((id) => ({
      shot_id: id,
      index: known.get(id),
      reasons: ["人工指定"],
    }))
    .sort((a, b) => a.index - b.index);
} else {
  selected = pickSampleShots(shots, { limit: SAMPLE_MAX_SHOTS });
  if (selected.length < SAMPLE_MIN_SHOTS) {
    console.error(
      `时间线只有 ${selected.length} 个可用镜头，样张至少需要 ${SAMPLE_MIN_SHOTS} 个。`,
    );
    process.exit(1);
  }
}

const starts = [];
let cursor = 0;
for (const shot of shots) {
  starts.push(cursor);
  cursor += Number(shot.duration || 0);
}
const ranges = selected.map((item) => {
  const shot = shots[item.index];
  const start = starts[item.index];
  return { item, shot, start, end: start + Number(shot.duration || 0) };
});

// 子时间线只保留样张镜头；全局对白/音效/字幕按原绝对时间裁进对应区间。
const sampleShots = [];
const sampleDialogue = [];
const sampleSfx = [];
const sampleSubtitles = [];
let newCursor = 0;
for (const range of ranges) {
  const { shot, start: from, end: to } = range;
  const offset = newCursor - from;
  sampleShots.push({ ...shot });
  for (const item of timeline.dialogue || []) {
    const at = Number(item.at || 0);
    if (at >= from && at < to) {
      sampleDialogue.push({ ...item, at: Number((at + offset).toFixed(3)) });
    }
  }
  for (const item of timeline.sfx || []) {
    const at = Number(item.at || 0);
    if (at >= from && at < to) {
      sampleSfx.push({ ...item, at: Number((at + offset).toFixed(3)) });
    }
  }
  for (const cue of timeline.subtitles || []) {
    const cueStart = Number(cue.start || 0);
    const cueEnd = Number(cue.end || 0);
    if (cueEnd <= from || cueStart >= to) continue;
    const localStart = Math.max(0, cueStart - from);
    const localEnd = Math.min(Number(shot.duration || 0), cueEnd - from);
    if (localEnd <= localStart) continue;
    sampleSubtitles.push({
      ...cue,
      start: Number((localStart + newCursor).toFixed(3)),
      end: Number((localEnd + newCursor).toFixed(3)),
    });
  }
  newCursor += Number(shot.duration || 0);
}

const sampleTimeline = {
  title: `${timeline.title || "样张"} · B 路线样张`,
  width: timeline.width,
  height: timeline.height,
  fps: timeline.fps,
  output: outputRel,
  subtitle: timeline.subtitle,
  dialogue: sampleDialogue,
  sfx: sampleSfx,
  subtitles: sampleSubtitles,
  shots: sampleShots,
};
ensureDir(path.dirname(planFile));
fs.writeFileSync(planFile, `${JSON.stringify(sampleTimeline, null, 2)}\n`, "utf8");

const ids = selected.map((item) => String(item.shot_id));
const fingerprint = sampleFingerprint(timeline, ids);
const payload = {
  version: 1,
  timeline: timelineRel,
  sample_timeline: path.relative(project, planFile).replaceAll("\\", "/"),
  output: outputRel,
  subtitle: path.relative(project, subtitleFile).replaceAll("\\", "/"),
  fingerprint,
  summary: { total: ids.length, pass: 0, fail: 0, pending: ids.length },
  shots: selected.map((item) => ({
    shot_id: item.shot_id,
    at: Number(ranges.find((range) => range.item.shot_id === item.shot_id)?.start.toFixed(3) || 0),
    reasons: item.reasons,
    status: "pending",
    checked_at: null,
    note: "",
  })),
  generated_at: new Date().toISOString(),
};
ensureDir(sampleDir);
fs.writeFileSync(sampleFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
writeReport(sampleFile, payload);

console.log(`样张镜头：${ids.join("、")}`);
console.log(`子时间线：${planFile}`);
console.log(`样张清单：${sampleFile}`);

if (args["dry-run"]) {
  console.log("--dry-run：已生成子时间线与清单，未渲染样张视频。");
  process.exit(0);
}

const renderer = path.join(here, "render_film.mjs");
const result = spawnSync(
  process.execPath,
  [
    renderer,
    "--project",
    project,
    "--timeline",
    path.relative(project, planFile).replaceAll("\\", "/"),
    "--output",
    outputRel,
    "--srt",
    path.relative(project, subtitleFile).replaceAll("\\", "/"),
    "--report",
    "06_edit/b-sample.render.json",
  ],
  { stdio: "inherit", windowsHide: true },
);
if (result.status !== 0) {
  console.error("样张渲染失败。");
  process.exit(result.status || 1);
}

console.log(`样张视频：${outputFile}`);
console.log("下一步：打开样张看运镜、字幕、配音是否成立，再用 --mark 记录结论。");
if (args.strict) {
  console.log("--strict：样张已生成但尚未验收；看片后用 --mark 记录。");
}

function writeReport(file, data) {
  const MARK = { pass: "通过", fail: "失败", pending: "待验收" };
  const md = `# 路线 B 样张验收

- 时间线：\`${data.timeline}\`
- 样张视频：\`${data.output}\`
- 样张镜头：${data.shots.length} 个
- 指纹：\`${data.fingerprint}\`

| 镜头 | 原片位置 | 入选理由 | 状态 |
| --- | --- | --- | --- |
${data.shots
  .map(
    (shot) =>
      `| ${shot.shot_id} | ${Number(shot.at || 0).toFixed(2)}s | ${shot.reasons.join("；")} | ${MARK[shot.status] || shot.status} |`,
  )
  .join("\n")}

## 必看项

- [ ] 运镜幅度是否合适：静态图不能被推拉成“呼吸感过强”的幻灯片
- [ ] 字幕是否挡脸、挡道具、断句错误
- [ ] 配音与画面是否对得上，口型镜头是否明显穿帮
- [ ] 首帧是否撑得住这个时长，有没有明显重复构图
- [ ] 相邻样张镜头之间画风、人物、光线是否统一

看完后记录：

\`\`\`powershell
node scripts/sample_route_b.mjs --project "<项目>" --mark "S001=pass,S004=pass"
\`\`\`

失败项先改分镜/运镜/字幕，重新出样张；不要带失败项渲染整片。
`;
  fs.writeFileSync(file.replace(/\.json$/i, ".md"), md, "utf8");
}
