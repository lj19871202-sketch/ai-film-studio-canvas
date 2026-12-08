#!/usr/bin/env node
import path from "node:path";
import { findFfmpeg, findFfprobe, parseArgs } from "./lib/ffmpeg.mjs";
import {
  buildReviewContext,
  contextFileOf,
  writeReviewContext,
} from "./lib/review-context.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true || (!args.shot && !args.shots)) {
  console.log(`用法：node scripts/review_context.mjs --project <项目> --shot S001 [选项]

为单个或多个镜头构建最小审核上下文，只写路径和 SHA-256，不调用模型、不生成。

  --shot S001             单个镜头
  --shots S001,S002       多个镜头（逗号分隔）
  --no-frames             不自动抽取起/中/落三帧
  --no-neighbors          不包含前后镜头
  --json                  输出 JSON

输出：07_delivery/reviews/contexts/<shot>.json
上下文永远 generation_authorized=false，不能触发生成。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const shots = String(args.shots || args.shot)
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
if (!shots.length) {
  console.error("没有有效的镜头 ID。");
  process.exit(1);
}

let ffmpeg = null;
let ffprobe = null;
if (!args["no-frames"]) {
  try {
    ffmpeg = findFfmpeg();
    ffprobe = findFfprobe(ffmpeg);
  } catch (error) {
    console.warn(`未启用自动抽帧：${error.message}`);
  }
}

const results = [];
let failed = 0;
for (const shotId of shots) {
  try {
    const context = buildReviewContext(project, shotId, {
      includeNeighbors: !args["no-neighbors"],
      extractFrames: Boolean(ffmpeg && ffprobe),
      ffmpeg,
      ffprobe,
    });
    const file = writeReviewContext(project, context);
    results.push({
      shot_id: shotId,
      file: path.relative(project, file).replaceAll("\\", "/"),
      references: context.references.length,
      evidence: context.evidence.length,
      warnings: context.warnings,
    });
  } catch (error) {
    failed += 1;
    results.push({ shot_id: shotId, error: error.message });
  }
}

if (args.json) {
  console.log(JSON.stringify({ version: 1, project, results }, null, 2));
} else {
  for (const item of results) {
    if (item.error) {
      console.log(`- ${item.shot_id}: 失败 ${item.error}`);
    } else {
      console.log(
        `- ${item.shot_id}: ${item.file}（参考 ${item.references}，证据 ${item.evidence}` +
          `${item.warnings.length ? `，警告 ${item.warnings.join("；")}` : ""}）`,
      );
    }
  }
  console.log(`上下文文件：${path.relative(project, path.join(project, "07_delivery/reviews/contexts")).replaceAll("\\", "/")}`);
  console.log(`审核上下文只读，不授权生成；下一步用 review_with_codex.mjs 或 review_batch.mjs --run。`);
}

process.exit(failed ? 2 : 0);
