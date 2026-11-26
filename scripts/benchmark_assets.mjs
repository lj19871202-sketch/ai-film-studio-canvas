#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/ffmpeg.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help || !project) {
  console.log(`用法：node scripts/benchmark_assets.mjs --project <项目> [选项]

  --count <N>          本次生成几张，默认 5
  --concurrency <N>    并发等待数，默认 3
  --budget-note <说明> 必填；本轮付费生成的显式授权
  --allow-paid         必填；确认本次会产生费用
  --timeout <秒>       单张等待上限，默认 300

只跑当前待生成任务，不覆盖已存在的图。结果写入 08_records/benchmark-assets.json。`);
  process.exit(project ? 0 : 1);
}
if (!args["allow-paid"]) {
  console.error("基准会真实调用图片模型并计费；确认后加 --allow-paid。");
  process.exit(2);
}
if (!String(args["budget-note"] || "").trim()) {
  console.error("缺少 --budget-note；请写明本轮生成数量与授权来源。");
  process.exit(2);
}

const count = Math.max(1, Number(args.count || 5));
const concurrency = Math.max(1, Math.min(8, Number(args.concurrency || 3)));
const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(skillDir, "scripts/gen_assets.mjs");
const cli = [
  "--project", project,
  "--max-assets", String(count),
  "--concurrency", String(concurrency),
  "--timeout", String(Number(args.timeout || 300)),
  "--benchmark",
  "--quiet",
  "--allow-paid",
  "--budget-note", String(args["budget-note"]),
  ...(args["image-model"] ? ["--image-model", String(args["image-model"])] : []),
];
const result = spawnSync(process.execPath, [script, ...cli], {
  cwd: project,
  encoding: "utf8",
  windowsHide: true,
  maxBuffer: 10 * 1024 * 1024,
});
const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
if (output) console.log(output.slice(-2000));

const report = path.join(project, "08_records/benchmark-assets.json");
if (!fs.existsSync(report)) {
  console.error("没有生成基准报告；检查上面的失败原因。");
  process.exit(result.status || 1);
}
const data = JSON.parse(fs.readFileSync(report, "utf8").replace(/^\uFEFF/, ""));
console.log(`基准报告：${path.relative(project, report)}`);
console.log(`样本 ${data.count} 张；成功 ${data.summary.ok}，失败 ${data.summary.failed}，超时 ${data.summary.timeout}`);
if (data.tasks?.length) {
  const average = Math.round(data.tasks.reduce((sum, item) => sum + Number(item.total_ms || 0), 0) / data.tasks.length);
  console.log(`平均单张 ${average} ms（提交 + 等待 + 落盘）`);
}
process.exit(result.status || 0);
