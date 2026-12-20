#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { assertNoCanvasSplit, canvasBindingOf, ensureCanvasBinding, resolveCanvasName, resolveWorkspacePath } from "./lib/canvas-binding.mjs";
import { listAllCanvasNodes } from "./lib/canvas-nodes.mjs";
import { sharedReferenceSha } from "./lib/canvas-cleanup.mjs";
import { planReferenceDedupe, referenceDedupeKey } from "./lib/reference-dedupe.mjs";
import { isProcessAlive, listJobs } from "./lib/job.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：node scripts/dedupe_canvas_references.mjs --project <项目> [选项]

按共享参考标签与文件 SHA 分组，只保留一个节点；其他重复节点的出边
先改接到保留节点，再删除重复节点。

默认只预览，不连线、不删除。
  --apply             执行改线与删除
  --ignore-job <ID>   仅允许忽略环境变量 AI_FILM_JOB_ID 对应的当前批次
  --json              输出结构化结果
  --report-file <路径> 项目内报告路径`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const apply = Boolean(args.apply);
const ignoreJob = String(args["ignore-job"] || "").trim();
if (ignoreJob && ignoreJob !== String(process.env.AI_FILM_JOB_ID || "").trim()) {
  console.error("--ignore-job 只能忽略当前进程环境变量 AI_FILM_JOB_ID 对应的批次。");
  process.exit(2);
}
const activeJobs = listJobs(project, { limit: 100 }).filter(
  (job) =>
    ["queued", "running"].includes(job.status) &&
    isProcessAlive(job.pid) &&
    job.batch_id !== ignoreJob,
);
if (apply && activeJobs.length) {
  console.error(`不能去重：以下批次仍在运行：${activeJobs.map((job) => job.batch_id).join(", ")}`);
  process.exit(2);
}

const binding = canvasBindingOf(project);
const workspace = path.resolve(String(args.workspace || resolveWorkspacePath(project, binding.workspace)));
const canvasName = resolveCanvasName({ project, cliCanvas: args.canvas, workspace });
assertNoCanvasSplit({ canvas: canvasName, workspace, archived: binding.archived });
const client = createCanvasClient({ project });
const target = await client.ensureProject(workspace);
const canvases = (await client.call("getCanvas", { include: ["canvases"], limit: 100 }, target)).canvases || [];
const canvasId = canvases.find((item) => item.name === canvasName)?.id;
if (!canvasId) {
  console.error(`找不到画布 ${canvasName}。`);
  process.exit(1);
}
await client.call("switchCanvas", { canvasId }, target);
const canvasTarget = { connectionId: target.connectionId, directory: workspace, canvasId };
if (apply) ensureCanvasBinding({ project, canvas: canvasName, workspace });

const nodes = await listAllCanvasNodes(client, canvasTarget, { workspace, canvasName });
const shared = nodes.filter((node) => sharedReferenceSha(node));
const counts = new Map();
for (const node of shared) {
  const key = referenceDedupeKey(node);
  counts.set(key, (counts.get(key) || 0) + 1);
}
const edgesByNode = new Map();
for (const node of shared.filter((node) => counts.get(referenceDedupeKey(node)) > 1)) {
  const result = await client.call(
    "getCanvasEdges",
    { nodeIds: [node.id], direction: "outgoing", limit: 200 },
    canvasTarget,
  );
  if (!Array.isArray(result?.edges) || result.hasMore) {
    throw new Error(`无法完整读取共享参考 ${node.label} 的出边，不能安全去重；请先人工核对。`);
  }
  edgesByNode.set(node.id, result.edges);
}

const plan = planReferenceDedupe(nodes, edgesByNode);
const report = {
  version: 1,
  project,
  canvas: canvasName,
  mode: apply ? "apply" : "preview",
  generated_at: new Date().toISOString(),
  active_jobs: activeJobs.map((job) => job.batch_id),
  shared_nodes: shared.length,
  duplicate_groups: plan.groups.length,
  duplicates: plan.duplicates.length,
  rewires: plan.connections.length,
  groups: plan.groups,
  skipped: plan.skipped,
};
const reportFile = args["report-file"]
  ? path.resolve(project, String(args["report-file"]))
  : path.join(project, "08_records/canvas-reference-dedupe.json");
if (!reportFile.startsWith(`${project}${path.sep}`)) {
  console.error("--report-file 必须位于项目目录内。");
  process.exit(2);
}
if (apply) {
  if (plan.connections.length) {
    await client.call("connectNodes", { connections: plan.connections }, canvasTarget);
  }
  for (let index = 0; index < plan.duplicates.length; index += 64) {
    await client.call(
      "deleteNodes",
      { nodeIds: plan.duplicates.slice(index, index + 64).map((node) => node.id) },
      canvasTarget,
    );
  }
  report.deleted = plan.duplicates.map((node) => node.id);
}
ensureDir(path.dirname(reportFile));
fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
if (args.json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`${apply ? "已执行" : "去重预览（未修改）"}：${canvasName}`);
  console.log(`共享参考 ${shared.length} 个；重复组 ${plan.groups.length}；待删重复节点 ${plan.duplicates.length}；待改线 ${plan.connections.length}`);
  for (const row of plan.groups) {
    console.log(`- ${row.label}：保留 ${row.keeper}，删除 ${row.duplicates.length} 个重复节点`);
  }
  for (const row of plan.skipped) console.log(`- 跳过 ${row.label}：${row.reason}`);
  if (!plan.groups.length && !plan.skipped.length) console.log("没有重复共享参考。");
  if (!apply) console.log("确认后加 --apply 执行改线与删除。");
  else console.log(`报告：${path.relative(project, reportFile)}`);
}
