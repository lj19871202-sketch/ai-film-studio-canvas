#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  findFfmpeg,
  findFfprobe,
  parseArgs,
  probeDuration,
  run,
} from "./lib/ffmpeg.mjs";
import { createReviewReport } from "./lib/review-report.mjs";
import {
  postReviewDir,
  postReviewFile,
  readPostGenerationReview,
  sha256File,
  writePostGenerationLedger,
} from "./lib/post-generation-review.mjs";
import { buildReviewContext } from "./lib/review-context.mjs";
import { runCodexReview, writeReviewReport } from "./lib/codex-review-runner.mjs";
import { recordQualityReview } from "./lib/review-quality-integration.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/post_generation_review.mjs --project <项目> [选项]

修复生成后的局部复审：只抽当前镜头的 20%/50%/80% 帧，绑定视频 SHA-256。
Codex 审核结论通过 --issues 写入；人工验收通过 --accept 留痕。

  --shot S001           镜头 ID
  --video <路径>        视频，默认 06_video/clips/<shot>.mp4
  --baseline <路径>     可选旧版视频，额外抽一张中间帧对比
  --prompt-file <路径>  本次实际生成提示词，用于绑定提示词哈希
  --issues <JSON>       结构化问题数组或 {issues:[...]}；写报告后停在待人工验收
  --no-codex            不自动调用 Codex，只抽帧并等待外部写入 --issues
  --model <模型>        自动复审时传给 codex exec -m
  --timeout <秒>        Codex 复审超时，默认 600
  --accept              人工验收通过，必须给 --by 和 --note
  --reject              人工验收拒绝，必须给 --by 和 --note
  --by <验收人>
  --note <依据>
  --json

注意：本脚本不调用生成接口，不产生费用；报告本身永远 generation_authorized=false。`);
  process.exit(args.help ? 0 : 1);
}
if (!args.shot || args.shot === true) {
  console.error("缺少 --shot。");
  process.exit(1);
}

const project = path.resolve(String(args.project));
const shotId = String(args.shot);
const videoRel = String(args.video || `06_video/clips/${shotId}.mp4`);
const video = path.resolve(project, videoRel);
const outDir = postReviewDir(project, shotId);
const file = postReviewFile(project, shotId);

function fail(message) {
  console.error(message);
  process.exit(2);
}

if (args.accept || args.reject) {
  const record = readPostGenerationReview(project, shotId);
  if (!record) fail(`没有 ${shotId} 的复审记录；先抽帧并写入审核问题。`);
  if (!args.by || args.by === true) fail("人工验收必须用 --by 记录验收人。");
  if (!args.note || args.note === true) fail("人工验收必须用 --note 写明依据。");
  if (!fs.existsSync(video)) fail(`找不到视频：${video}`);
  if (record.video_sha256 && record.video_sha256 !== sha256File(video)) {
    fail("视频在复审后已变化，原复审与验收失效；请重新抽帧审核。");
  }
  if (args.accept) {
    if (!record.report) fail("缺少结构化审核报告；先用 --issues 写入 Codex 审核结论。");
    if (Number(record.report?.summary?.blocking || 0) > 0) {
      fail("审核报告仍有 critical/high 问题，不能人工验收通过。");
    }
    record.accepted = true;
    record.accepted_by = String(args.by);
    record.accepted_at = new Date().toISOString();
    record.accept_note = String(args.note);
    record.status = "accepted";
  } else {
    record.accepted = false;
    record.rejected_by = String(args.by);
    record.rejected_at = new Date().toISOString();
    record.reject_note = String(args.note);
    record.status = "rejected";
  }
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  writePostGenerationLedger(project, shotId, {
    status: record.status,
    accepted: record.accepted,
    accepted_by: record.accepted_by,
    accepted_at: record.accepted_at,
    video: record.video,
    video_sha256: record.video_sha256,
    report: record.report ? `07_delivery/reviews/reports/${shotId}.json` : null,
  });
  console.log(args.json ? JSON.stringify(record, null, 2) : `${shotId}: ${record.status}`);
  process.exit(0);
}

if (!fs.existsSync(video)) fail(`找不到视频：${video}`);
const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const duration = probeDuration(video, ffprobe);
if (!Number.isFinite(duration) || duration <= 0) fail(`无法读取视频时长：${video}`);

ensureDir(path.join(outDir, "frames"));
const frames = [];
for (const percent of [20, 50, 80]) {
  const at = Number(((duration * percent) / 100).toFixed(3));
  const target = path.join(outDir, "frames", `${String(percent).padStart(2, "0")}.jpg`);
  fs.rmSync(target, { force: true });
  run(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-ss", String(at), "-i", video, "-frames:v", "1", "-q:v", "2", target,
  ]);
  if (!fs.existsSync(target) || fs.statSync(target).size === 0) fail(`抽帧失败：${percent}%`);
  frames.push({
    percent,
    at,
    file: path.relative(project, target).replaceAll("\\", "/"),
    sha256: sha256File(target),
  });
}

let baseline = null;
if (args.baseline && args.baseline !== true) {
  const baselineVideo = path.resolve(project, String(args.baseline));
  if (!fs.existsSync(baselineVideo)) fail(`找不到旧版视频：${baselineVideo}`);
  const baselineDuration = probeDuration(baselineVideo, ffprobe);
  const at = Number((baselineDuration * 0.5).toFixed(3));
  const target = path.join(outDir, "frames", "baseline-50.jpg");
  run(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-ss", String(at), "-i", baselineVideo, "-frames:v", "1", "-q:v", "2", target,
  ]);
  baseline = {
    file: path.relative(project, target).replaceAll("\\", "/"),
    sha256: sha256File(target),
    video_sha256: sha256File(baselineVideo),
  };
}

const promptSha = args["prompt-file"] && args["prompt-file"] !== true
  ? sha256File(path.resolve(project, String(args["prompt-file"])))
  : null;
const previous = readPostGenerationReview(project, shotId);
let report = previous?.report || null;
let codex = null;
let reviewError = null;
if (args.issues && args.issues !== true) {
  const issuesFile = path.resolve(project, String(args.issues));
  const raw = JSON.parse(fs.readFileSync(issuesFile, "utf8").replace(/^\uFEFF/, ""));
  report = createReviewReport({
    shotId,
    issues: Array.isArray(raw) ? raw : raw.issues || [],
    reviewer: raw.reviewer || "codex",
    video: videoRel,
    videoSha256: sha256File(video),
    promptSha256: promptSha,
  });
  const reportFile = path.join(project, "07_delivery/reviews/reports", `${shotId}.json`);
  ensureDir(path.dirname(reportFile));
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
} else if (!args["no-codex"]) {
  const timeoutSeconds = args.timeout && args.timeout !== true ? Number(args.timeout) : 600;
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) fail("--timeout 必须是正数秒。");
  try {
    const context = buildReviewContext(project, shotId, {
      includeNeighbors: true,
      extractFrames: false,
      maxEvidence: 4,
    });
    context.evidence = frames
      .map((frame) => ({
        kind: "post_generation_frame",
        percent: frame.percent,
        file: frame.file,
        sha256: frame.sha256,
      }))
      .concat(baseline ? [{
        kind: "baseline_frame",
        file: baseline.file,
        sha256: baseline.sha256,
      }] : [])
      .slice(0, context.constraints.max_evidence);
    context.video = {
      relative: videoRel,
      sha256: sha256File(video),
      exists: true,
      task: context.video?.task || null,
    };
    context.prompt = {
      ...context.prompt,
      sha256: promptSha || context.prompt.sha256,
    };
    context.review_mode = "post_generation_take_review";
    context.post_generation = {
      shot_id: shotId,
      video: videoRel,
      video_sha256: context.video.sha256,
      frames,
      baseline,
    };
    const reviewed = await runCodexReview({
      project,
      context,
      model: args.model && args.model !== true ? String(args.model) : null,
      timeoutMs: timeoutSeconds * 1000,
    });
    report = reviewed.report;
    codex = {
      output: path.relative(project, reviewed.outputFile).replaceAll("\\", "/"),
      duration_ms: reviewed.run.duration_ms,
    };
    writeReviewReport(project, report);
  } catch (error) {
    reviewError = error.message;
  }
}

const record = {
  version: 1,
  shot_id: shotId,
  generated_at: new Date().toISOString(),
  video: videoRel,
  video_sha256: sha256File(video),
  prompt_sha256: promptSha,
  duration,
  frames,
  baseline,
  report,
  codex,
  review_error: reviewError,
  status: report ? "awaiting_human" : "pending_review",
  accepted: false,
  accepted_by: null,
  accepted_at: null,
  accept_note: null,
};
if (report) {
  recordQualityReview({
    project,
    reportFile: path.join(project, "07_delivery/reviews/reports", `${shotId}.json`),
    report,
    metadata: { shot_id: shotId, video_sha256: record.video_sha256, reviewer: "codex-cli", stage: "post_generation" },
  });
}
fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
writePostGenerationLedger(project, shotId, {
  status: record.status,
  video: record.video,
  video_sha256: record.video_sha256,
  report: report ? `07_delivery/reviews/reports/${shotId}.json` : null,
  review_error: reviewError,
});
if (args.json) {
  console.log(JSON.stringify(record, null, 2));
} else {
  console.log(`${shotId}: 已抽帧，状态 ${record.status}；文件 ${path.relative(project, file)}`);
  if (reviewError) console.error(`自动复审失败：${reviewError}`);
  else if (report) console.log(`复审报告：07_delivery/reviews/reports/${shotId}.json（${report.issues.length} 个问题）`);
}
if (reviewError) process.exit(2);
