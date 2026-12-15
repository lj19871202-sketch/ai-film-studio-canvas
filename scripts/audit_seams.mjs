#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  findFfmpeg,
  findFfprobe,
  parseArgs,
  probe,
  probeDuration,
  run,
} from "./lib/ffmpeg.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { usableTailTime } from "./lib/tail-frame.mjs";
import {
  resolveShotVideoRoute,
} from "./lib/video-modes.mjs";
import { seamLink } from "./lib/seam-quality.mjs";
import { ref2vaLimits } from "./lib/model-prompt-adapter.mjs";
import { fileEvidence, readJson as readEvidenceJson, clipEvidenceOf } from "./lib/evidence.mjs";

/**
 * 零费用接缝审计：对每个声明 tail-frame 的镜头，比较
 * 上一镜可用段末帧与下一镜实际起始帧的 SSIM。
 *
 * 它只证明“画面接得上”，不证明动作方向和表演成立；
 * 结论仍要配合 qc_video --cuts 的人工看片。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/audit_seams.mjs --project <项目目录> [选项]

只读比较尾帧接力镜头的接缝，不生成视频、不扣费。

  --storyboard <路径>   默认 04_storyboard/storyboard.json
  --timeline <路径>     默认 06_edit/timeline.json
  --min-ssim <0-1>      判定失败的阈值，默认 0.75
  --warn-ssim <0-1>     提示复核的阈值，默认 0.85
  --out <目录>          默认 07_delivery/seams
  --mark <标记>         人工接缝结论，如 "S001->S002=pass,S002->S003=fail"
  --note <文字>         本次人工看切点的具体依据

退出码：0 无需审计或自动项完成，2 存在接缝失败；人工复核由交付闸门读取。`);
  process.exit(0);
}
for (const flag of ["project", "storyboard", "timeline", "min-ssim", "warn-ssim", "out"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(String(args.project || ""));
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/audit_seams.mjs --project <项目目录> [选项]

只读比较尾帧接力镜头的接缝，不生成视频、不扣费。

  --storyboard <路径>   默认 04_storyboard/storyboard.json
  --timeline <路径>     默认 06_edit/timeline.json
  --min-ssim <0-1>      判定失败的阈值，默认 0.75
  --warn-ssim <0-1>     提示复核的阈值，默认 0.85
  --out <目录>          默认 07_delivery/seams
  --mark <标记>         人工接缝结论，如 "S001->S002=pass,S002->S003=fail"
  --note <文字>         本次人工看切点的具体依据

退出码：0 全部通过或仅提示，2 存在接缝失败。`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const boardFile = path.resolve(project, String(args.storyboard || "04_storyboard/storyboard.json"));
const timelineFile = path.resolve(project, String(args.timeline || "06_edit/timeline.json"));
const outDir = path.resolve(project, String(args.out || "07_delivery/seams"));
const minSsim = Number(args["min-ssim"] ?? 0.75);
const warnSsim = Number(args["warn-ssim"] ?? 0.85);
if (!(minSsim > 0 && minSsim <= 1) || !(warnSsim > 0 && warnSsim <= 1) || warnSsim < minSsim) {
  console.error("阈值无效：需要 0 < min-ssim ≤ warn-ssim ≤ 1。");
  process.exit(1);
}
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜：${boardFile}`);
  process.exit(1);
}

const board = readJson(boardFile, {});
const allShots = (Array.isArray(board) ? board : board.shots) || [];
const episodeMatch = path.relative(project, timelineFile).replaceAll("\\", "/").match(/^06_edit\/timeline-(E[A-Za-z0-9]+)\.json$/);
const shots = episodeMatch
  ? allShots.filter((shot) => Number(shot.episode_id ?? 1) === Number(episodeMatch[1].slice(1)))
  : allShots;
const projectConfig = readJson(path.join(project, "00_producer/project.json"), {});
const linkLimits = ref2vaLimits(projectConfig, readJson(path.join(project, projectConfig.plan_file || "00_producer/channel-plan.json")));
const tasks = readJson(path.join(project, "06_video/video-tasks.json"), { tasks: [] });
const taskMap = new Map((tasks.tasks || []).map((task) => [task.shot_id, task]));
const timeline = readJson(timelineFile, { shots: [] });
const timelineMap = new Map(
  (timeline.shots || []).filter((shot) => shot?.shot_id).map((shot) => [shot.shot_id, shot]),
);

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
ensureDir(outDir);

function clipOf(shotId) {
  for (const ext of ["mp4", "mov", "webm", "mkv"]) {
    const rel = `06_video/clips/${shotId}.${ext}`;
    if (fs.existsSync(path.resolve(project, rel))) {
      return { relative: rel, absolute: path.resolve(project, rel) };
    }
  }
  return null;
}

function imageOf(shotId) {
  const timelineShot = timelineMap.get(shotId);
  if (timelineShot?.source && /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(timelineShot.source)) {
    const absolute = path.resolve(project, timelineShot.source);
    if (fs.existsSync(absolute)) {
      return { relative: timelineShot.source.replaceAll("\\", "/"), absolute };
    }
  }
  return findFrameFile(project, shotId);
}

function handleOf(shotId, fallback) {
  const timelineShot = timelineMap.get(shotId);
  if (timelineShot?.source_in !== undefined && timelineShot?.source_in !== null) {
    const timelineHandle = Number(timelineShot.source_in);
    if (Number.isFinite(timelineHandle) && timelineHandle >= 0) return timelineHandle;
  }
  const taskHandle = Number(taskMap.get(shotId)?.handle_in || 0);
  const value = taskHandle || Number(fallback || 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function durationOf(shotId, fallback) {
  const timelineDuration = Number(timelineMap.get(shotId)?.duration || 0);
  if (Number.isFinite(timelineDuration) && timelineDuration > 0) return timelineDuration;
  return Number(fallback || 0);
}

function grabImage(source, time, outFile) {
  if (fs.existsSync(outFile)) fs.rmSync(outFile);
  const result = run(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      Number(time).toFixed(3),
      "-i",
      source,
      "-frames:v",
      "1",
      "-y",
      outFile,
    ],
    { allowFail: true },
  );
  return result.status === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 0;
}

function dimensions(file) {
  const info = probe(file, ffprobe);
  const stream = info.streams.find((item) => item.codec_type === "video");
  return { width: Number(stream?.width || 0), height: Number(stream?.height || 0) };
}

function ssimOf(a, b) {
  const sizeA = dimensions(a);
  const sizeB = dimensions(b);
  if (!sizeA.width || !sizeB.width) throw new Error("读取不到图片尺寸");
  const sameSize = sizeA.width === sizeB.width && sizeA.height === sizeB.height;
  const filter = sameSize
    ? "[0:v][1:v]ssim"
    : `[1:v]scale=${sizeA.width}:${sizeA.height}[b];[0:v][b]ssim`;
  const result = run(
    ffmpeg,
    ["-hide_banner", "-i", a, "-i", b, "-lavfi", filter, "-f", "null", "-"],
    { allowFail: true },
  );
  const text = `${result.stderr || ""}\n${result.stdout || ""}`;
  const match = text.match(/All:([\d.]+)/);
  if (!match) throw new Error(`SSIM 解析失败：${text.trim().slice(-300)}`);
  return Number(match[1]);
}

const results = [];
const segmentLinkMode = projectConfig.segment_link_mode || "parallel";
for (const [index, shot] of shots.entries()) {
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  const videoRoute = routeInfo.route;
  const previousShot = index > 0 && String(shot.episode_id ?? 1) === String(shots[index - 1].episode_id ?? 1) ? shots[index - 1] : null;
  if (!videoRoute) {
    results.push({
      shot_id: shot.shot_id || null,
      status: "skipped",
      reason: `video_route "${shot.video_route}" 无效`,
    });
    continue;
  }
  if (routeInfo.conflict) {
    results.push({
      shot_id: shot.shot_id || null,
      status: "skipped",
      reason: "video_route 与非混排项目策略冲突",
    });
    continue;
  }
  const task = taskMap.get(shot.shot_id);
  const outputUsage = seamLink(shot, videoRoute, previousShot, linkLimits, task);
  if (videoRoute === "ref2va") {
    const previousId = previousShot?.shot_id;
    if (!shot.shot_id || !previousId) continue;
    if (!outputUsage.status) {
      results.push({
        shot_id: shot.shot_id,
        from: previousId,
        status: "skipped",
        reason: outputUsage.error || `Ref2VA 重新锚定（${outputUsage.reason}）；本镜不接上一镜参考视频`,
      });
      continue;
    }
    results.push({
      shot_id: shot.shot_id,
      from: previousId,
      status: outputUsage.status,
      reference_video_file: task?.reference_video_file || null,
      reference_video_use: task?.reference_video_use || null,
      images: outputUsage.images || [],
      previous_end: previousShot.end_state || null,
      current_start: shot.start_state || null,
      reason: outputUsage.imageRelay
        ? "Ref2VA 单图接力：上一镜实际尾帧已作为唯一图片参考，人工复核连续性"
        : outputUsage.imageOnly
          ? "Ref2VA 仅图片参考：模型没有视频参考能力，人工复核画面连续性"
          : `Ref2VA 已接入 ${outputUsage.videoUse}；人工复核动作阶段和方向`,
    });
    continue;
  }
  if (shot.link?.anchor !== "tail-frame" || !outputUsage.use) continue;
  const shotId = shot.shot_id;
  const previousId = shot.link?.from || shots[index - 1]?.shot_id;
  if (!shotId || !previousId) continue;

  const previousClip = clipOf(previousId);
  if (!previousClip) {
    results.push({
      shot_id: shotId,
      from: previousId,
      status: "skipped",
      reason: "上一镜没有视频片段，无法抽尾帧",
    });
    continue;
  }

  const clipDuration = probeDuration(previousClip.absolute, ffprobe);
  const previousShotEntry = shots.find((item) => item.shot_id === previousId);
  const tailTime = usableTailTime({
    clipDuration,
    shotDuration: durationOf(previousId, previousShotEntry?.duration),
    handleIn: handleOf(previousId, 0),
  });
  const tailFile = path.join(outDir, `${shotId}-from-${previousId}-tail.png`);
  if (!grabImage(previousClip.absolute, tailTime, tailFile)) {
    results.push({
      shot_id: shotId,
      from: previousId,
      status: "skipped",
      reason: "上一镜尾帧抽取失败",
    });
    continue;
  }

  const nextClip = clipOf(shotId);
  const nextImage = nextClip ? null : imageOf(shotId);
  let nextFile = null;
  let nextSource = null;
  if (nextClip) {
    const nextTime = handleOf(shotId, Number(shot.link?.handle_in || 0)) + 0.02;
    nextFile = path.join(outDir, `${shotId}-head.png`);
    if (grabImage(nextClip.absolute, nextTime, nextFile)) {
      nextSource = nextClip.relative;
    }
  } else if (nextImage) {
    nextFile = path.join(outDir, `${shotId}-planned-head.png`);
    fs.copyFileSync(nextImage.absolute, nextFile);
    nextSource = nextImage.relative;
  }

  if (!nextFile) {
    results.push({
      shot_id: shotId,
      from: previousId,
      status: "skipped",
      reason: "下一镜既没有视频片段，也没有首帧/时间线图片",
      tail_frame: path.relative(project, tailFile).replaceAll("\\", "/"),
    });
    continue;
  }

  const ssim = ssimOf(tailFile, nextFile);
  const status = ssim < minSsim ? "fail" : ssim < warnSsim ? "review" : "pass";
  results.push({
    shot_id: shotId,
    from: previousId,
    status,
    ssim: Number(ssim.toFixed(4)),
    tail_time: Number(tailTime.toFixed(3)),
    compared_against: nextClip ? "clip-head" : "planned-frame",
    next_source: nextSource,
    tail_frame: path.relative(project, tailFile).replaceAll("\\", "/"),
    head_frame: path.relative(project, nextFile).replaceAll("\\", "/"),
  });
}

const previousReport = readEvidenceJson(path.join(outDir, "seam-report.json"), {});
const previousResults = new Map((previousReport.results || []).map((row) => [`${row.from}->${row.shot_id}`, row]));
const marks = new Map();
if (typeof args.mark === "string") {
  for (const pair of args.mark.split(",")) {
    const [key, status] = pair.split("=").map((item) => item.trim());
    if (!key.includes("->") || !["pass", "fail", "pending"].includes(status)) {
      console.error(`无效接缝标记 "${pair}"；格式为 前镜->后镜=pass|fail|pending。`);
      process.exit(1);
    }
    marks.set(key, status);
  }
}
for (const row of results) {
  const key = `${row.from}->${row.shot_id}`;
  row.route = resolveShotVideoRoute(
    shots.find((shot) => shot.shot_id === row.shot_id) || {},
    segmentLinkMode,
  ).route;
  row.clips = {
    from: clipEvidenceOf(project, row.from),
    to: clipEvidenceOf(project, row.shot_id),
  };
  const rowTask = taskMap.get(row.shot_id);
  if (rowTask?.upstream_sha256) row.upstream_sha256 = rowTask.upstream_sha256;
  const previous = previousResults.get(key);
  const sameEvidence = previous &&
    previous.status === row.status && previous.upstream_sha256 === row.upstream_sha256 &&
    previous.reference_video_file === row.reference_video_file && previous.reference_video_use === row.reference_video_use &&
    JSON.stringify(previous.images) === JSON.stringify(row.images) &&
    JSON.stringify(previous.clips) === JSON.stringify(row.clips) &&
    previousReport.board?.sha256 === fileEvidence(project, boardFile)?.sha256 &&
    previousReport.timeline?.sha256 === fileEvidence(project, timelineFile)?.sha256;
  row.review_status = sameEvidence ? previous.review_status || "pending" : "pending";
  row.review_note = sameEvidence ? previous.review_note || "" : "";
  if (sameEvidence && previous.reviewed_at) row.reviewed_at = previous.reviewed_at;
  if (marks.has(key)) {
    row.review_status = marks.get(key);
    row.review_note = typeof args.note === "string" ? args.note : "";
    row.reviewed_at = new Date().toISOString();
  }
}

const summary = {
  project: path.basename(project),
  segment_link_mode: segmentLinkMode,
  generated_at: new Date().toISOString(),
  thresholds: { fail_below: minSsim, review_below: warnSsim },
  checked: results.filter((item) => item.ssim !== undefined).length,
  pass: results.filter((item) => item.status === "pass").length,
  review: results.filter((item) => item.status === "review").length,
  fail: results.filter((item) => item.status === "fail").length,
  reference: results.filter((item) => ["reference", "image-only", "image-relay"].includes(item.status)).length,
  video_routes: {
    fl2va: shots.filter(
      (shot) => resolveShotVideoRoute(shot, segmentLinkMode).route === "fl2va",
    ).length,
    ref2va: shots.filter(
      (shot) => resolveShotVideoRoute(shot, segmentLinkMode).route === "ref2va",
    ).length,
  },
  skipped: results.filter((item) => item.status === "skipped").length,
  results,
  board: fileEvidence(project, boardFile),
  timeline: fileEvidence(project, timelineFile),
};

const reportFile = path.join(outDir, "seam-report.json");
fs.writeFileSync(reportFile, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

console.log(
  `接缝审计：${summary.checked} 个可比对，通过 ${summary.pass} / 复核 ${summary.review} / 失败 ${summary.fail} / Ref2VA 参考 ${summary.reference} / 跳过 ${summary.skipped}`,
);
for (const item of results) {
  const score = item.ssim === undefined ? "" : ` SSIM ${item.ssim}`;
  console.log(`  ${item.shot_id} ← ${item.from}：${item.status}${score}${item.reason ? `（${item.reason}）` : ""}`);
}
console.log(`报告：${reportFile}`);
if (summary.fail > 0) {
  console.log("失败项表示接缝两侧画面差异过大；先看 head/tail 对照图，再决定改首帧、重生成或改剪辑点。");
  process.exitCode = 2;
}
