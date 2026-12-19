#!/usr/bin/env node
import fs from "node:fs";
import { episodeScope } from "./lib/episode-scope.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import path from "node:path";
import { findFfmpeg, parseArgs } from "./lib/ffmpeg.mjs";
import {
  createReviewPacket,
  imageFilesUnder,
  REVIEW_LIMITS,
} from "./lib/visual-review.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/make_review_sheets.mjs --project <项目目录> [选项]

把首帧、资产或 QC 采样帧压成联系表，避免把大量原图送入 Codex 上下文。
只读源图、只写审查目录，不调用生成模型。

  --plan <相对路径>      读取 QC 采样计划，默认 07_delivery/review/review-plan.json
  --input <文件或目录>   直接审查图片；给了 --input 时忽略 --plan
  --out <相对路径>       输出目录；默认 07_delivery/review/ai
  --max-per-sheet <N>    每张联系表最多几格，默认 9（1–16）
  --max-sheets-per-batch <N> 每批最多几张联系表，默认 4
  --max-batch-bytes <N>  每批联系表总字节上限，默认 ${REVIEW_LIMITS.max_bytes_per_turn}
  --cell-width <像素>    单格宽，默认 360
  --cell-height <像素>   单格高，默认 240

默认硬预算：每轮最多 ${REVIEW_LIMITS.max_images_per_turn} 张图 /
${(REVIEW_LIMITS.max_bytes_per_turn / 1024 / 1024).toFixed(0)} MB；失败镜头才看高清原图。`);
  process.exit(0);
}
if (!args.project || args.project === true) {
  console.error("缺少 --project。用 --help 看用法。");
  process.exit(1);
}
for (const flag of [
  "plan",
  "input",
  "out",
  "max-per-sheet",
  "max-sheets-per-batch",
  "max-batch-bytes",
  "cell-width",
  "cell-height",
]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}

function positiveInteger(value, fallback, name) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    console.error(`--${name} 必须是正整数。`);
    process.exit(1);
  }
  return number;
}

const project = path.resolve(String(args.project));
const planFile = path.resolve(project, args.plan || "07_delivery/review/review-plan.json");
const outDir = path.resolve(project, args.out || "07_delivery/review/ai");
const maxPerSheet = positiveInteger(args["max-per-sheet"], 9, "max-per-sheet");
const maxSheetsPerBatch = positiveInteger(
  args["max-sheets-per-batch"],
  4,
  "max-sheets-per-batch",
);
const maxBytesPerBatch = positiveInteger(
  args["max-batch-bytes"],
  REVIEW_LIMITS.max_bytes_per_turn,
  "max-batch-bytes",
);
const cellWidth = positiveInteger(args["cell-width"], 360, "cell-width");
const cellHeight = positiveInteger(args["cell-height"], 240, "cell-height");

let items = [];
if (args.input) {
  const scope = episodeScope(project, args.episode);
  const files = scope ? scope.shots.map(shot => findFrameFile(project, shot.shot_id)?.absolute).filter(Boolean)
    : imageFilesUnder(path.resolve(project, String(args.input)));
  items = files.map((file) => ({
    file,
    label: path.basename(file),
    shot_id: path.basename(file).replace(/\.[^.]+$/, ""),
  }));
} else {
  if (!fs.existsSync(planFile)) {
    console.error(`找不到 QC 采样计划：${planFile}；请用 --input 指定图片目录。`);
    process.exit(1);
  }
  const plan = JSON.parse(fs.readFileSync(planFile, "utf8").replace(/^\uFEFF/, ""));
  items = (plan.shots || []).map((shot) => ({
    file: shot.strip,
    label: shot.shot_id,
    shot_id: shot.shot_id,
  }));
  if (!items.length) {
    items = (plan.edges || []).map((edge) => ({
      file: edge.file,
      label: edge.label,
      shot_id: edge.kind,
    }));
  }
}

if (!items.length) {
  console.error("没有可审查的图片。");
  process.exit(1);
}

const ffmpeg = findFfmpeg();
const packet = createReviewPacket({
  ffmpeg,
  project,
  items,
  outDir,
  title: path.basename(project),
  maxPerSheet,
  maxSheetsPerBatch,
  maxBytesPerBatch,
  cellWidth,
  cellHeight,
});

console.log(`轻量审查包：${path.join(outDir, "index.md")}`);
console.log(
  `源图 ${packet.source_images} 张 → 联系表 ${packet.totals.sheets} 张 / ` +
    `${packet.totals.batches} 批次 / ${(packet.totals.sheet_bytes / 1024 / 1024).toFixed(2)} MB`,
);
