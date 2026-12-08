#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import {
  assertNoCanvasSplit,
  canvasBindingOf,
  resolveCanvasName,
  resolveWorkspacePath,
} from "./lib/canvas-binding.mjs";
import { assertInside, ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import {
  applyRemoteState,
  isBlockingEntry,
  readGenerationJournal,
  remoteStateOf,
} from "./lib/generation-journal.mjs";
import { archiveTake } from "./lib/takes.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/reconcile_generations.mjs --project <项目目录> [选项]

只查询远端任务状态并更新 00_producer/generation-journal.json。
不调用生成接口，不取消任务，不自动重试，不产生费用。

  --json               输出结构化结果
  --recover            远端已成功但本地缺视频时，尝试从画布输出/资产目录找回
  --all                连已终态任务一起查询（默认只查未对账任务）
  --canvas <名称>      画布名；默认读项目绑定
  --workspace <目录>   画布工作区；默认读项目绑定

退出码：0 = 全部已确认；2 = 仍有 unknown / recovery_pending；1 = 输入错误。`);
  process.exit(args.help ? 0 : 1);
}
if (args.recover === true) {
  console.error("--recover 是开关，不需要值。");
  process.exit(1);
}

const project = path.resolve(String(args.project));
const readJson = (file, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
};

const journal = readGenerationJournal(project);
const entries = journal.entries.filter((entry) =>
  args.all ? true : isBlockingEntry(project, entry),
);
if (!entries.length) {
  console.log("没有需要核对的对账任务。");
  process.exit(0);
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
  console.error(`找不到画布 ${canvasName}，未执行对账。`);
  process.exit(1);
}
await client.call("switchCanvas", { canvasId }, target);
const canvasTarget = { connectionId: target.connectionId, directory: workspace, canvasId };

function outputPathOf(status, nodeId) {
  const url = status?.outputs?.video?.value?.url || status?.outputs?.video?.url || null;
  if (url) {
    const candidate = path.resolve(workspace, url);
    try {
      assertInside(workspace, candidate);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // URL 或越界路径不作为本地文件恢复来源。
    }
  }
  const dir = path.join(workspace, "assets", String(nodeId || ""));
  if (!fs.existsSync(dir)) return null;
  const file = fs.readdirSync(dir)
    .filter((name) => name.endsWith(".mp4"))
    .map((name) => path.join(dir, name))
    .sort()
    .at(-1);
  return file && fs.existsSync(file) ? file : null;
}

function recoverVideo(entry, sourceAbs) {
  if (entry.stage !== "video") return null;
  const take = archiveTake({
    project,
    shotId: entry.shot_id,
    sourceAbs,
    meta: {
      provider: entry.provider,
      model_id: entry.model_id,
      mode: entry.mode,
      attempt: entry.attempt_no,
      recovered_from: "reconcile",
      journal_id: entry.journal_id,
    },
  });
  const outputRel = `06_video/clips/${entry.shot_id}.mp4`;
  const outputAbs = path.resolve(project, outputRel);
  ensureDir(path.dirname(outputAbs));
  fs.copyFileSync(sourceAbs, outputAbs);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(outputAbs)).digest("hex");

  const tasksFile = path.join(project, "06_video/video-tasks.json");
  const ledger = readJson(tasksFile, null);
  if (ledger?.tasks) {
    const task = ledger.tasks.find((item) => item.shot_id === entry.shot_id);
    if (task) {
      task.status = "success";
      task.output_file = outputRel;
      task.clip_sha256 = sha256;
      task.takes = [...(task.takes || []), take];
      task.selected_take = take.take_id;
      task.task_id = entry.provider_task_id || task.task_id || null;
      delete task.error;
      fs.writeFileSync(tasksFile, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
    }
  }
  return { output_file: outputRel, output_sha256: sha256, take };
}

const results = [];
for (const entry of entries) {
  if (!entry.node_id) {
    results.push({ shot_id: entry.shot_id, journal_id: entry.journal_id, status: "unknown", error: "台账没有 node_id" });
    continue;
  }
  const status = await client
    .call("nodeTools", { nodeId: entry.node_id, name: "node:getGenerationStatus", args: {} }, canvasTarget)
    .catch((error) => ({ status: "unknown", error: error.message }));
  const mapped = remoteStateOf(status);
  const patch = { provider_task_id: mapped.taskId || entry.provider_task_id || null };
  if (mapped.state === "succeeded" && args.recover) {
    const sourceAbs = outputPathOf(status, entry.node_id);
    if (sourceAbs) {
      const recovered = recoverVideo(entry, sourceAbs);
      Object.assign(patch, recovered || {});
    }
  }
  const updated = applyRemoteState(project, entry, {
    ...status,
    ...patch,
    ...(patch.output_file ? { outputFile: patch.output_file, outputSha256: patch.output_sha256 } : {}),
  });
  results.push({
    shot_id: updated.shot_id,
    journal_id: updated.journal_id,
    node_id: updated.node_id,
    remote: mapped.state,
    status: updated.status,
    provider_task_id: updated.provider_task_id,
    output_file: updated.output_file,
  });
}

const report = {
  version: 1,
  checked_at: new Date().toISOString(),
  project,
  recovered: Boolean(args.recover),
  results,
  pending: results.filter((item) => ["unknown", "recovery_pending", "submitting", "accepted", "running"].includes(item.status)).length,
};
const reportFile = path.join(project, "08_records/generation-reconcile.json");
ensureDir(path.dirname(reportFile));
fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
if (args.json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`已对账 ${results.length} 条；待确认 ${report.pending} 条。`);
  for (const item of results) {
    console.log(`- ${item.shot_id}: ${item.remote} → ${item.status}${item.output_file ? ` → ${item.output_file}` : ""}`);
  }
  console.log(`报告：${path.relative(project, reportFile).replaceAll("\\", "/")}`);
}
process.exit(report.pending ? 2 : 0);
