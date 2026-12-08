#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { stageApprovedRepair } from "./lib/repair-executor.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/repair_execute.mjs --project <项目目录> --stage <repair_id> --by <执行人> [--replacement-prompt <新提示词>]

只为已人工批准的修复方案建立隔离暂存包。
提示词只写入候选文件，不覆盖原始分镜或提示词；不修改视频/素材/画布；
不调用 Toonflow，不授权或提交生成。

输出：07_delivery/reviews/staged-repairs/<stage_id>/repair-stage.json`);
  process.exit(args.help ? 0 : 1);
}
if (!args.stage || args.stage === true) {
  console.error("缺少 --stage <repair_id>。");
  process.exit(1);
}

const project = path.resolve(String(args.project));
const queueFile = path.join(project, "07_delivery/reviews/repair-queue.json");
if (!fs.existsSync(queueFile)) {
  console.error("修复队列不存在；先运行 repair_queue.mjs --build。");
  process.exit(2);
}

try {
  const queue = JSON.parse(fs.readFileSync(queueFile, "utf8").replace(/^\uFEFF/, ""));
  const result = stageApprovedRepair({
    project,
    queue,
    repairId: String(args.stage),
    actor: String(args.by || ""),
    replacementPrompt: args["replacement-prompt"] ? String(args["replacement-prompt"]) : null,
  });
  console.log(JSON.stringify({
    stage_id: result.payload.stage_id,
    file: path.relative(project, result.file).replaceAll("\\", "/"),
    operation: result.payload.operation,
    source_modified: false,
    generation_authorized: false,
    generation_submitted: false,
  }, null, 2));
} catch (error) {
  console.error(`修复暂存失败：${error.message}`);
  process.exit(2);
}
