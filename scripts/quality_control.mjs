#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { buildProjectQualityState, renderQualityMarkdown, writeProjectQualityState, buildLocalReviewPlan } from "./lib/quality-control-center.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/quality_control.mjs --project <项目目录> [选项]\n\n  --refresh       刷新并写入项目质量状态 JSON\n  --report        同时生成 Markdown 质量报告\n  --json          只输出 JSON 到终端\n  --plan-shots <ID,ID>  根据依赖图输出局部复审范围\n  --depth <数字>  依赖扩展深度，默认 1\n\n默认只读；不会自动修复、触发 Toonflow 生成或授权付费任务。`);
  process.exit(0);
}
const project = path.resolve(args.project || ".");
const state = buildProjectQualityState(project);
if (args["plan-shots"]) {
  const ids = String(args["plan-shots"]).split(",").map((value) => value.trim()).filter(Boolean);
  const depth = Math.max(0, Math.min(3, Number(args.depth ?? 1)));
  console.log(JSON.stringify(buildLocalReviewPlan({ project, shotIds: ids, maxDepth: Number.isFinite(depth) ? depth : 1 }), null, 2));
  process.exit(0);
}
if (args.refresh) {
  console.log(`已写入：${writeProjectQualityState(project, state)}`);
}
if (args.report) {
  const report = "07_delivery/quality-control/quality-report.md";
  const target = path.join(project, report);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, renderQualityMarkdown(state));
  console.log(`已写入：${report}`);
}
if (args.json) console.log(JSON.stringify(state, null, 2));
else if (!args.refresh && !args.report) console.log(renderQualityMarkdown(state));
