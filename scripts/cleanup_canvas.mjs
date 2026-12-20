#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { assertNoCanvasSplit, canvasBindingOf, ensureCanvasBinding, resolveCanvasName, resolveWorkspacePath } from "./lib/canvas-binding.mjs";
import { findRetiredCanvasNodes, findStaleAssetBoardNodes, findFailedWorkNodes, findOrphanReferenceNodes, canvasNodeInventory, isSafeCleanupCategory, sharedReferenceKind, staleWorkLedgerAvailable } from "./lib/canvas-cleanup.mjs";
import { isProcessAlive, listJobs } from "./lib/job.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：node scripts/cleanup_canvas.mjs --project <项目> [选项]

默认只预览，不删除节点、不修改任务台账、不调用生成模型。
  --apply             执行删除；必须没有仍在运行的生成批次
  --failed            同时回收失败/超时及保留的生成工位（先查实时状态）
  --settled           同时回收已落盘、已登记的临时资产/首帧工位
  --stale-work        回收当前资产/首帧台账已不存在的旧生成工位（只删旧工位）
  --only-stale-work   只处理旧生成工位，不附带撤镜和旧创作节点
  --orphan-references 回收任务台账无引用且没有画布连线的共享/旧版临时参考节点
  --include-board     同时回收已不在资产清单中的看板节点
  --policy safe       只删可证明无用的节点（撤镜、旧创作、预检、失效看板、失败工位）；
                      旧工位需显式 --stale-work；已落盘工位与共享参考仍需人工确认
  --ignore-job <ID>   仅允许忽略环境变量 AI_FILM_JOB_ID 对应的当前批次
  --delete-node <IDs> 明确指定额外节点，逗号分隔
  --json              输出结构化预览/清理结果

只删技能可识别的画布节点，不删本地图片、视频、任务或审批记录。
默认包含撤镜生成节点、旧创作节点和预检探针；手工节点不匹配则保留。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const apply = Boolean(args.apply);
const policy = String(args.policy || "").trim().toLowerCase();
if (policy && policy !== "safe") {
  console.error(`未知清理策略 ${policy}；目前只支持 safe，或不传策略按原行为预览/清理。`);
  process.exit(2);
}
const ignoreJob = String(args["ignore-job"] || "").trim();
if (ignoreJob && ignoreJob !== String(process.env.AI_FILM_JOB_ID || "").trim()) {
  console.error("--ignore-job 只能忽略当前进程环境变量 AI_FILM_JOB_ID 对应的批次。");
  process.exit(2);
}
const readJson = (file, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { return fallback; }
};
const board = readJson(path.join(project, "04_storyboard/storyboard.json"), {});
const shots = (Array.isArray(board) ? board : board.shots) || [];
const manifest = readJson(path.join(project, "04_storyboard/.canvas-sync.json"));
const assetManifest = readJson(path.join(project, "05_assets/asset-manifest.json"), {});
const tasks = readJson(path.join(project, "05_assets/asset-tasks.json"), {}).tasks || [];
const frameTasks = readJson(path.join(project, "05_assets/frame-tasks.json"), {}).tasks || [];
const videoLedger = readJson(path.join(project, "06_video/video-tasks.json"));
const videoTasks = Array.isArray(videoLedger?.tasks) ? videoLedger.tasks : null;
const retiredWork = readJson(path.join(project, "05_assets/asset-retired-work.json"), {});
const removedWorkLabels = Array.isArray(retiredWork.labels) ? retiredWork.labels : [];
const hasAssetLedger = fs.existsSync(path.join(project, "05_assets/asset-tasks.json"));
const hasFrameLedger = fs.existsSync(path.join(project, "05_assets/frame-tasks.json"));
const hasTaskLedger = hasAssetLedger || hasFrameLedger;
const activeJobs = listJobs(project, { limit: 100 }).filter(
  (job) =>
    ["queued", "running"].includes(job.status) &&
    isProcessAlive(job.pid) &&
    job.batch_id !== ignoreJob,
);
if (apply && activeJobs.length) {
  console.error(`不能清理：以下批次仍在运行：${activeJobs.map((job) => job.batch_id).join(", ")}`);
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
  console.error(`找不到画布 ${canvasName}，未执行清理。`);
  process.exit(1);
}
await client.call("switchCanvas", { canvasId }, target);
const canvasTarget = { connectionId: target.connectionId, directory: workspace, canvasId };
if (apply) ensureCanvasBinding({ project, canvas: canvasName, workspace });
const nodes = [];
let cursor;
for (let page = 0; page < 50; page += 1) {
  const result = await client.call("findCanvasNodes", { limit: 100, ...(cursor ? { cursor } : {}) }, canvasTarget);
  nodes.push(...(result.nodes || []));
  if (!result.hasMore || !result.nextCursor) break;
  cursor = result.nextCursor;
}
const disk = readJson(path.join(workspace, `${canvasName}.json`), { nodes: [] });
const labels = new Map((disk.nodes || []).map((node) => [node.id, String(node.label || node.data?.label || "").trim()]));
for (const node of nodes) node.label = String(node.label || labels.get(node.id) || "").trim();
if (nodes.some((node) => !node.label)) {
  console.error("部分节点没有可核对的标签，停止清理；请先在 Toonflow 保存画布后重试。");
  process.exit(2);
}

const candidates = new Map();
const add = (items) => {
  for (const node of items) candidates.set(node.id, { ...candidates.get(node.id), ...node });
};
const includeStaleWork = Boolean(args["stale-work"] || args["only-stale-work"]);
if (!args["only-stale-work"]) {
  add(findRetiredCanvasNodes(nodes, {
    shots,
    manifest,
    extraIds: String(args["delete-node"] || "").split(",").map((item) => item.trim()).filter(Boolean),
  }));
}
if (args["only-stale-work"] && args["delete-node"]) {
  add(findRetiredCanvasNodes(nodes, {
    shots: [],
    manifest,
    extraIds: String(args["delete-node"] || "").split(",").map((item) => item.trim()).filter(Boolean),
  }));
}
if (args["include-board"]) add(findStaleAssetBoardNodes(nodes, assetManifest, (file) => fs.existsSync(path.resolve(project, file))));
const needsLiveStatus = args.failed || args.settled || includeStaleWork || args["orphan-references"];
if (needsLiveStatus) {
  const work = args.failed || args.settled || includeStaleWork ? findFailedWorkNodes(nodes, tasks, {
    frameTasks,
    exists: (file) => Boolean(file) && fs.existsSync(path.resolve(project, file)),
    removedLabels: removedWorkLabels,
    // --only-stale-work 明确表示“本阶段整份台账是权威来源”，可以直接对账；
    // 默认全量清理仍只认显式撤下的标签，避免中途一份局部台账误删其他类型工位。
    allMissing: Boolean(args["only-stale-work"]),
  }).filter((node) => {
    if (args.failed) return true;
    if (node.category === "settled-work") return Boolean(args.settled);
    return node.category === "stale-work" && includeStaleWork &&
      staleWorkLedgerAvailable(node, { hasAssetLedger, hasFrameLedger });
  }) : [];
  for (const node of work) {
    const status = await client.call("nodeTools", { nodeId: node.id, name: "node:getGenerationStatus", args: {} }, canvasTarget).catch(() => null);
    const state = status?.status || status?.task?.state;
    if (!status || ["running", "generating", "pending", "queued"].includes(state)) continue;
    // 旧工位的默认回收只处理“可证明没有产物”的节点。节点里已有成功输出时，
    // 即使台账已撤下也可能被人工拿去复用，必须留给 review-required。
    if (node.category === "stale-work" && ["succeeded", "success"].includes(state)) {
      node.category = "review-required";
      node.reason = "旧工位已有成功输出，须先核对是否仍需保留，不自动删除";
    }
    if (state === "succeeded") {
      node.category = "review-required";
      node.reason = "节点已有成功输出，须先核对是否已落盘，不自动删除";
    }
    if (!["failed", "interrupted", "cancelled", "canceled", "idle"].includes(state) && node.category !== "review-required") continue;
    add([node]);
  }
  if (args["orphan-references"]) {
    if (!hasTaskLedger && !videoTasks) throw new Error("缺少资产、首帧与视频任务台账，不能判定共享参考为零引用。");
    for (const node of findOrphanReferenceNodes(nodes, { assetTasks: tasks, frameTasks, videoTasks })) {
      if (!hasTaskLedger && sharedReferenceKind(node) === "image") continue;
      const outgoing = await client.call("getCanvasEdges", { nodeIds: [node.id], direction: "outgoing", limit: 1 }, canvasTarget).catch(() => null);
      if (!Array.isArray(outgoing?.edges) || outgoing.edges.length || outgoing.hasMore) continue;
      const incoming = await client.call("getCanvasEdges", { nodeIds: [node.id], direction: "incoming", limit: 1 }, canvasTarget).catch(() => null);
      if (!Array.isArray(incoming?.edges) || incoming.edges.length || incoming.hasMore) continue;
      const status = await client.call("nodeTools", { nodeId: node.id, name: "node:getGenerationStatus", args: {} }, canvasTarget).catch(() => null);
      if (["running", "generating", "pending", "queued"].includes(status?.status || status?.task?.state)) continue;
      add([node]);
    }
  }
}
const categoryOf = (node) => node.category || (node.reason === "镜头已撤出当前分镜" ? "retired-shot" : node.reason === "已不在同步清单的创作节点" ? "retired-creation" : "retired");
const allRows = [...candidates.values()].sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
const rows = policy === "safe" ? allRows.filter((node) => isSafeCleanupCategory(categoryOf(node))) : allRows;
const report = {
  version: 1,
  project,
  canvas: canvasName,
  mode: apply ? "apply" : "preview",
  ...(policy ? { policy } : {}),
  generated_at: new Date().toISOString(),
  active_jobs: activeJobs.map((job) => job.batch_id),
  inventory: canvasNodeInventory(nodes),
  counts: Object.fromEntries([...new Set(rows.map(categoryOf))].map((category) => [category, rows.filter((node) => categoryOf(node) === category).length])),
  nodes: rows.map((node) => ({ id: node.id, label: node.label, category: categoryOf(node), reason: node.reason })),
};
const reportFile = path.join(project, "08_records/canvas-cleanup.json");
if (args["report-file"]) {
  const requested = path.resolve(project, String(args["report-file"]));
  if (!requested.startsWith(`${project}${path.sep}`)) {
    console.error("--report-file 必须位于项目目录内。");
    process.exit(2);
  }
}
const outputReportFile = args["report-file"] ? path.resolve(project, String(args["report-file"])) : reportFile;
if (apply) {
  const removable = rows.filter((node) => node.category !== "review-required");
  for (let index = 0; index < removable.length; index += 64) {
    await client.call("deleteNodes", { nodeIds: removable.slice(index, index + 64).map((node) => node.id) }, canvasTarget);
  }
  report.deleted = removable.map((node) => node.id);
}
ensureDir(path.dirname(outputReportFile));
fs.writeFileSync(outputReportFile, `${JSON.stringify(report, null, 2)}\n`);
if (args.json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`${apply ? "已执行清理" : "清理预览（未删除）"}：${canvasName}`);
  console.log(`分类统计：${JSON.stringify(report.inventory.counts)}`);
  for (const node of rows) console.log(`- ${node.label} (${node.id})：${node.reason}`);
  if (!rows.length) console.log("没有匹配的清理候选。");
  if (policy === "safe" && allRows.length !== rows.length) {
    console.log(
      `安全策略跳过 ${allRows.length - rows.length} 个需人工确认的节点（已落盘工位、共享参考等）。`,
    );
  }
  if (apply) console.log(`已删除 ${report.deleted.length} 个节点；记录：${path.relative(project, outputReportFile)}`);
  else console.log("确认后加 --apply 执行；旧工位加 --stale-work，已落盘工位加 --settled，零引用参考加 --orphan-references，失败/超时工位加 --failed，失效看板加 --include-board。");
}
