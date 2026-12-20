#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CanvasRuntime, readJson } from "./lib/canvas-runtime.mjs";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { episodeScope, scopedShotIds } from "./lib/episode-scope.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { WORKFLOW_STAGES, WorkflowState, stageProblems, deliveryUnits } from "./lib/workflow-state.mjs";
import { batchEnabled, stateFile } from "./lib/batch-acceptance.mjs";
import { qualityGateProblems } from "./lib/quality-gate.mjs";
import { runScreening } from "./lib/quality-runner.mjs";
import { voiceAcceptanceProblems } from "./lib/audio-readiness.mjs";
import { audioSourceProblems } from "./lib/audio-sources.mjs";
import { canvasCredentialProblems, canvasSelectionProblems } from "./lib/canvas-registry.mjs";
import { canvasConfigOf } from "./lib/canvas-provider.mjs";
import { dispatchWave, taskRouter, videoPlan } from "./lib/task-plan.mjs";
import { probeCanvasContract } from "./lib/canvas-mcp.mjs";
import { writeHandoff } from "./lib/handoff.mjs";
import {
  readUiPlan,
  reconcileUiGeneration,
  uiApprovalProblems,
  unreconciledUiTasks,
} from "./lib/ui-generation.mjs";
import {
  acquireProjectLock,
  createJob,
  guardActiveJob,
  isProcessAlive,
  jobLog,
  latestJob,
  loadJob,
  newBatchId,
  readSummary,
  releaseProjectLock,
  scanUnfinished,
  updateJob,
  writeSummary,
} from "./lib/job.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：
  node scripts/canvas_workflow.mjs --project <项目> --check
  node scripts/canvas_workflow.mjs --project <项目> --progress
  node scripts/canvas_workflow.mjs --project <项目> --plan-tasks [--episode E01] [--shots S001,S002]
  node scripts/canvas_workflow.mjs --project <项目> [--stage <阶段>]
  node scripts/canvas_workflow.mjs --project <项目> --approve <阶段> --note "<人工依据>"
  node scripts/canvas_workflow.mjs --project <系列> --episode E01 --stage frames --concurrency 2 --detach
  路线 A 的 --check、--stage frames|videos|render|review|publish 和 --approve frames|review|publish 支持 --episode E01。
  node scripts/canvas_workflow.mjs --project <项目> --stage <阶段> --detach [--allow-paid]
  node scripts/canvas_workflow.mjs --project <项目> --stage <阶段> --foreground
  node scripts/canvas_workflow.mjs --project <项目> --job-status [批次ID]
  node scripts/canvas_workflow.mjs --project <项目> --job-resume [批次ID]
  node scripts/canvas_workflow.mjs --project <项目> --prepare
  node scripts/canvas_workflow.mjs --project <项目> --deliver

13 阶段：${WORKFLOW_STAGES.map((stage) => `${String(stage.order).padStart(2, "0")}-${stage.id}`).join(" → ")}
未传 --stage 时只执行第一个尚未通过的阶段；前序未通过时拒绝越级。
人工阶段执行后停在 awaiting_approval，确认后才开放下游。
--detach 一次只启动一个阶段并在后台执行，立即返回批次 ID。
canvas/assets/frames/videos/render/review/publish 在 Codex 对话中必须用 --detach；
前台等待超过 SSE 空闲阈值会断开，只有真实终端排障才加 --foreground。
--job-status 只读批次摘要；--job-resume 先查未完成任务，再决定是否重提。
generation_submit=computer-use 时，assets/frames/videos 只配置并停在 awaiting_ui；
按 ui_generation.mjs 完成付费授权、界面提交与回填后再重跑本阶段。
--prepare 依次执行画布至首帧，--deliver 依次执行渲染至发布，不绕过依赖。`);
  process.exit(args.project ? 0 : 1);
}

const project = path.resolve(String(args.project));
function reject(message) {
  console.error(message);
  process.exit(2);
}
if (Object.keys(args).some(key => key.startsWith("episode="))) reject("请使用 --episode E01。");
if (args["allow-paid"] && (!["assets", "frames", "videos"].includes(args.stage) || args.prepare || args.deliver || args["job-resume"])) reject("付费必须指定单个生成阶段；恢复与阶段别名不能扩大授权。");
if (args["allow-paid"] && (typeof args["budget-note"] !== "string" || !args["budget-note"].trim())) reject("请用 --budget-note 明确记录本批额度与范围。");
if (args["max-assets"] != null && !/^[1-9]\d*$/.test(String(args["max-assets"]))) reject("--max-assets 必须为正整数。");
if (args["video-concurrency"] != null && (args.stage !== "videos" || !/^[1-8]$/.test(String(args["video-concurrency"])))) reject("视频并发请使用 --stage videos --video-concurrency 1–8。");
if (args.progress) {
  const saved = readJson(path.join(project, "00_producer/canvas-workflow.json"), {});
  const config = readJson(path.join(project, "00_producer/project.json"), {});
  const summary = stages => Object.fromEntries(Object.entries(stages || {}).map(([id, stage]) => [id, stage.status]));
  console.log(JSON.stringify({ verified: false, warning: "仅显示上次记录，执行前使用 --check 复核。", planned_episodes: config.episodes,
    shared: summary(saved.stages), episodes: Object.fromEntries(Object.entries(saved.episodes || {}).map(([key, stages]) => [key, summary(stages)])) }, null, 2));
  process.exit(0);
}
let scope;
try {
  scope = episodeScope(project, args.episode);
  if (scope && !args.check && !args["plan-tasks"] && !["frames", "videos", "render", "review", "publish"].includes(args.stage || args.approve)) reject("分集生产请指定 frames 至 publish 的单个阶段。");
  if (scope && ["render", "review", "publish"].includes(args.stage || args.approve) && (args.shots || args["max-shots"])) reject("分集交付必须覆盖本集全部镜头。");
  if (scope && (args.prepare || args.deliver || args["job-resume"])) reject("分集执行一次一个阶段，恢复批次自动沿用原集号。");
  if (scope && (args["plan-tasks"] || ["frames", "videos"].includes(args.stage || args.approve))) args.shots = scopedShotIds(scope, args.shots).join(",");
} catch (error) { reject(error.message); }
if (args["plan-tasks"]) {
  try {
    const tasks = videoPlan(project, { shots: args.shots });
    console.log(JSON.stringify({ episode: scope?.id, generation_authorized: false, tasks }, null, 2));
    process.exit(0);
  } catch (error) { reject(error.message); }
}
const episodeArgs = scope ? ["--episode", scope.id] : [];
const scopeFlag = scope ? ` --episode ${scope.id}` : "";
const producerDir = scope ? `00_producer/episodes/${scope.id}` : "00_producer";
const frameConfigPath = `${producerDir}/frame-config.json`;
const uiPlanPath = `${producerDir}/ui-generation-plan.json`;
const videoArgs = [...episodeArgs, ...(args.shots ? ["--shots", String(args.shots)] : []),
  ...(args["max-shots"] ? ["--max-shots", String(args["max-shots"])] : [])];
const submissionArgs = args["video-concurrency"] ? ["--video-concurrency", String(args["video-concurrency"])] : [];
let uiArgs = args.stage === "assets" ? (args["max-assets"] ? ["--max-shots", String(args["max-assets"])] : []) : videoArgs;
const concurrency = Number(args.concurrency ?? 1);
if (args.concurrency != null && (args.stage !== "frames" || args.concurrency === true || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8)) reject("首帧并发请使用 --stage frames --concurrency 1–8。");
if (args["max-shots"] != null && !/^[1-9]\d*$/.test(String(args["max-shots"]))) reject("--max-shots 必须为正整数。");
const tasksFile = path.join(project, "05_assets/asset-tasks.json");
const CANVAS_STAGES = new Set(["canvas", "assets", "frames", "videos", "render", "review", "publish"]);

function assertCanvasSelection(stage) {
  if (!CANVAS_STAGES.has(stage)) return;
  const problems = [...canvasSelectionProblems(project), ...canvasCredentialProblems(project)];
  if (problems.length) {
    console.error(`画布启动闸门未通过：\n${problems.join("\n")}`);
    process.exit(2);
  }
}

async function assertCanvasContract(stage) {
  if (!["canvas", "assets", "frames", "videos"].includes(stage)) return;
  const canvasConfig = canvasConfigOf(project);
  if (canvasConfig.provider === "toonflow") return;
  const contract = await probeCanvasContract(canvasConfig);
  if (contract.role === "full") return;
  throw Object.assign(
    new Error(
      `当前画布 ${canvasConfig.label || canvasConfig.provider} 不是完整画布（角色：${contract.role}）。` +
        "有限 MCP 不能承载全链路；请改用 Toonflow/完整画布，或用 canvas_registry.mjs --add-source " +
        "把它登记为 Computer Use 生成源，再由主画布串联。",
    ),
    { code: 2 },
  );
}

function printJobStatus(projectPath, reference) {
  scanUnfinished(projectPath);
  const job = reference === true
    ? latestJob(projectPath)
    : loadJob(projectPath, String(reference));
  if (!job) {
    console.error(`找不到批次 ${reference === true ? "记录" : reference}。`);
    process.exit(1);
  }
  const summary = readSummary(projectPath, job.batch_id) || {};
  if (args.json) {
    console.log(JSON.stringify({ job, summary }, null, 2));
    return;
  }
  const elapsed = job.started_at ? Math.max(0, Math.round((Date.now() - Date.parse(job.started_at)) / 60000)) : 0;
  const counts = summary.total ? summary : job;
  const anomalies = (summary.anomalies || job.anomalies || []).slice(0, 8);
  console.log(`批次：${job.batch_id}（${job.stage}）`);
  console.log(`状态：${job.status}${job.started_at ? `，已运行 ${elapsed} 分钟` : ""}`);
  if (job.stage === "videos" && summary.report_path === stateFile) {
    console.log(`片段已就绪 ${counts.total} 镜，待人工 ${counts.pending} 镜，阻断 ${counts.rejected} 镜。`);
  } else console.log(`进度：${counts.generated ?? counts.done ?? 0}/${counts.total ?? job.total ?? 0} 完成，失败 ${counts.failed ?? 0}，超时 ${counts.timeout ?? 0}，跳过 ${counts.skipped ?? 0}`);
  console.log(`异常：${anomalies.length ? anomalies.map((item) => `${item.id}(${item.kind})`).join(", ") : "无"}`);
  console.log(`摘要：${job.summary_path || "-"}`);
  if (summary.next) console.log(`下一步：${summary.next}`);
}

if (args["job-status"] !== undefined && args["job-status"] !== false) {
  printJobStatus(project, args["job-status"]);
  process.exit(0);
}

function totalForStage(stage) {
  if (stage !== "assets") return 0;
  const tasks = readJson(tasksFile, {}).tasks;
  return Array.isArray(tasks) ? tasks.length : 0;
}

function launchJob(id, stage, { resume = false } = {}) {
  const source = loadJob(project, id) || {};
  const logFile = jobLog(project, id);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, "a");
  const childArgs = ["--project", project, "--stage", stage, "--run-job", id];
  if (!resume && source.args?.["allow-paid"]) childArgs.push("--allow-paid", "--budget-note", source.args["budget-note"]);
  if (resume || source.args?.resume) childArgs.push("--resume");
  for (const key of ["allow-silent", "resume-assets", "force-frames"]) if (source.args?.[key]) childArgs.push(`--${key}`);
  for (const key of ["episode", "shots", "max-shots", "max-assets", "concurrency", "video-concurrency", "timeout", "image-model"]) {
    const value = source.args?.[key];
    if (value != null) childArgs.push(`--${key}`, String(value));
  }
  const child = spawn(process.execPath, [process.argv[1], ...childArgs], {
    cwd: project,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, AI_FILM_JOB_ID: id },
  });
  child.unref();
  fs.closeSync(fd);
  updateJob(project, id, {
    status: "running",
    pid: child.pid,
    started_at: new Date().toISOString(),
    phase: resume && ["videos:review", "videos:media"].includes(source.phase) ? source.phase : "starting",
  });
  return child.pid;
}

if (args.detach) {
  if (args.approve || args.check || args.prepare || args.deliver) {
    console.error("--detach 一次只执行一个阶段；请改用 --stage <阶段>，不要与 --prepare/--deliver/--approve/--check 同用。");
    process.exit(1);
  }
  const probe = new WorkflowState(project, null, { readOnly: true, episode: scope?.id });
  const stage = args.stage ? String(args.stage) : probe.inspect().next;
  if (!stage || !WORKFLOW_STAGES.some((item) => item.id === stage)) {
    console.error(`未知阶段 ${stage || "(空)"}。`);
    process.exit(1);
  }
  if (args["allow-paid"]) {
    const config = readJson(path.join(project, "00_producer/project.json"), {});
    if (config.budget?.paid_allowed !== true) {
      console.error("当前项目未授权付费；请先通过 new_project.mjs --brief 确认 budget。");
      process.exit(2);
    }
  }
  try { probe.assertReady(stage); } catch (error) { reject(error.message); }
  assertCanvasSelection(stage);
  guardActiveJob(project);
  const batchId = newBatchId(stage);
  const total = totalForStage(stage);
  const job = createJob(project, { stage, batchId, total, args: { ...args, detach: undefined } });
  launchJob(batchId, stage);
  console.log(`后台批次已启动：${batchId}`);
  console.log(`阶段：${stage}；总数：${total}`);
  console.log(`查看状态：node scripts/canvas_workflow.mjs --project "${project}" --job-status ${batchId}`);
  console.log(`日志：${job.log_path}`);
  process.exit(0);
}

if (args["job-resume"]) {
  const reference = args["job-resume"];
  const job = reference === true
    ? latestJob(project)
    : loadJob(project, String(reference));
  if (!job) {
    console.error(`找不到可恢复的批次 ${reference === true ? "" : reference}。`);
    process.exit(1);
  }
  if (!["queued", "running", "interrupted", "failed", "timeout"].includes(job.status)) {
    console.error(`批次 ${job.batch_id} 当前是 ${job.status}，不在可恢复状态。`);
    process.exit(2);
  }
  if (isProcessAlive(job.pid)) {
    console.error(`批次 ${job.batch_id} 的后台进程仍在运行；先查 --job-status，不要重复提交。`);
    process.exit(2);
  }
  if (["passed", "awaiting_approval"].includes(job.status)) {
    console.error(`批次 ${job.batch_id} 已到 ${job.status}，无需恢复；请直接处理验收或下一阶段。`);
    process.exit(2);
  }
  if (!["assets", "frames", "videos"].includes(job.stage)) {
    console.error(
      `--job-resume 只支持 assets / frames / videos；${job.stage} 请重跑 --stage。`,
    );
    process.exit(2);
  }
  assertCanvasSelection(job.stage);
  if (job.args?.["allow-paid"] && !["videos:media", "videos:review"].includes(job.phase)) reject("原批次涉及付费，先对账并核实剩余额度；仅用新授权执行未完成任务，不重复消费原额度。");
  launchJob(job.batch_id, job.stage, { resume: true });
  console.log(`批次 ${job.batch_id} 已恢复。`);
  if (job.stage !== "assets") {
    console.log(
      "恢复会重新核对节点与台账，已落盘且未过期的镜头会跳过，不重复提交；" +
        "未完成或状态未知的请求须先对账，审核恢复不重复提交生成。",
    );
  }
  console.log(`查看状态：node scripts/canvas_workflow.mjs --project "${project}" --job-status ${job.batch_id}`);
  process.exit(0);
}

const activeJob = args["run-job"] ? loadJob(project, String(args["run-job"])) : null;
if (activeJob && activeJob.batch_id !== process.env.AI_FILM_JOB_ID) guardActiveJob(project, activeJob.stage);
const LONG_STAGES = new Set(["canvas", "assets", "frames", "videos", "render", "review", "publish"]);
if (args["run-job"] && !activeJob) {
  console.error(`找不到批次 ${args["run-job"]}。`);
  process.exit(1);
}
if (activeJob && args.stage && String(args.stage) !== activeJob.stage) {
  console.error(`批次 ${activeJob.batch_id} 属于 ${activeJob.stage}，与 --stage ${args.stage} 不一致。`);
  process.exit(1);
}
if (activeJob && (activeJob.args?.episode !== scope?.id || (scope && activeJob.args.shots !== args.shots))) reject("后台任务集号或镜号与原批次不一致。");

if (args.check) {
  const workflow = new WorkflowState(project, null, { readOnly: true, episode: scope?.id });
  console.log(JSON.stringify({ project, canvas_selection_problems: canvasSelectionProblems(project), canvas_credential_problems: canvasCredentialProblems(project), ...workflow.inspect() }, null, 2));
  process.exit(0);
}

// 同一项目同一时刻只允许一个执行入口。--detach / --job-resume 的父进程
// 只负责启动子进程，由子进程拿锁；前台、--approve 和 --run-job 都在这里拿。
let projectLockToken = null;
try {
  const lock = acquireProjectLock(project, {
    stage: activeJob?.stage || args.stage || args.approve || "workflow",
    batchId: activeJob?.batch_id || null,
  });
  projectLockToken = lock.token;
  process.on("exit", () => {
    try { releaseProjectLock(project, projectLockToken); } catch { /* 退出阶段不再抛错 */ }
  });
} catch (error) {
  console.error(error.message);
  process.exit(error.code || 2);
}

const workflow = new WorkflowState(project, null, { episode: scope?.id });
if (args.approve) {
  try {
    const id = String(args.approve);
    workflow.approve(id, args.note);
    console.log(`${id} 人工确认已留痕。`);
    process.exit(0);
  } catch (error) { console.error(error.message); process.exit(error.code || 1); }
}
const workflowView = workflow.inspect();
const resumeReview = (!activeJob || activeJob.stage === "videos") && workflowView.next === "videos" && batchEnabled(project) && !stageProblems(project, "videos", { scope }).length;
const deliverStages = [...(resumeReview ? ["videos"] : []), "render", "review", "publish"];
const deliverStart = deliverStages.findIndex((id) => workflowView.stages[id].status !== "passed");
const planned = activeJob ? [activeJob.stage]
  : args.stage ? [String(args.stage)]
    : args.prepare ? ["canvas", "assets", "frames", ...(args["generate-video"] ? ["videos"] : [])]
      : args.deliver ? deliverStages.slice(deliverStart < 0 ? deliverStages.length : deliverStart)
        : [workflowView.next].filter(Boolean);
function selectedStages() {
  return planned;
}
for (const id of selectedStages()) if (!workflowView.stages[id]) { console.error(`未知阶段 ${id}`); process.exit(1); }
const firstStage = selectedStages()[0];
if (firstStage) {
  if (!scope && workflow.state.episodes && (["frames", "videos"].includes(firstStage) || workflow.episodeDelivery && ["render", "review", "publish"].includes(firstStage))) reject("当前系列已按集生产，请指定 --episode E01 等集号。");
  const stage = workflowView.stages[firstStage];
  if (stage.status === "blocked") { console.error(`${firstStage} 不能执行：${stage.reason}`); process.exit(2); }
  if (args.deliver && !resumeReview && ["awaiting_approval", "awaiting_ui"].includes(stage.status)) {
    console.error(`${firstStage} 当前状态为 ${stage.status}；先完成该阶段确认或界面提交，再重跑 --deliver。`);
    process.exit(2);
  }
}
if (!activeJob && !args.detach && !args.foreground && !args.prepare && !args.deliver) {
  const longStage = selectedStages().find((id) => LONG_STAGES.has(id));
  if (longStage) {
    console.error(
      `阶段 ${longStage} 可能长时间占用 Toonflow 渲染进程，前台等待会触发 ` +
        `"stream disconnected before completion: idle timeout waiting for SSE"。\n` +
        `请改用 --detach，并用 --job-status <批次ID> 轮询；只有真实终端排障才加 --foreground。`,
    );
    process.exit(2);
  }
}
const canvasStage = selectedStages().find((id) => CANVAS_STAGES.has(id));
if (canvasStage) assertCanvasSelection(canvasStage);
const localOnly = selectedStages().every((id) => ["intake", "spec", "channels", "style", "script", "storyboard"].includes(id) || (id === "videos" && resumeReview));
const runtime = localOnly ? null : new CanvasRuntime({ project, skillDir });
if (runtime) {
  await runtime.share();
  const descriptor = path.join(project, "00_producer/.canvas-runtime-descriptor.json");
  fs.mkdirSync(path.dirname(descriptor), { recursive: true });
  fs.writeFileSync(descriptor, JSON.stringify({ project, skillDir }));
  process.env.AI_FILM_CANVAS_RUNTIME = descriptor;
  process.env.AI_FILM_CANVAS_SHARED = "1";
  runtime.on("stage", (event) => console.log(`[画布链路] ${event.stage || event.script}：${event.status}`));
  runtime.on("log", (text) => process.stdout.write(text));
}

const configFile = "00_producer/project.json";
const config = readJson(path.join(project, configFile), {});
const routeTask = taskRouter(project, config);
const paidArgs = args["allow-paid"] ? ["--allow-paid", "--budget-note", args["budget-note"]] : [];
if (paidArgs.length && config.budget?.paid_allowed !== true) {
  console.error("当前项目未授权付费；请先通过 new_project.mjs --brief 确认 budget。");
  process.exit(2);
}

let jobTimer = null;
let currentPhase = activeJob?.phase || null;
if (activeJob) process.env.AI_FILM_JOB_ID = activeJob.batch_id;
else if (paidArgs.length) process.env.AI_FILM_PAID_BATCH = newBatchId(args.stage);

function jobPhase(phase, extra = {}) {
  currentPhase = phase;
  if (!activeJob) return;
  try { updateJob(project, activeJob.batch_id, { phase, ...extra }); } catch {}
}

function startHeartbeat() {
  if (!activeJob || jobTimer) return;
  updateJob(project, activeJob.batch_id, {
    status: "running",
    pid: process.pid,
    started_at: activeJob.started_at || new Date().toISOString(),
    phase: currentPhase || "starting",
  });
  jobTimer = setInterval(() => {
    try { updateJob(project, activeJob.batch_id, { phase: currentPhase || "running" }); } catch {}
  }, 30000);
  jobTimer.unref?.();
}

function assetCounts() {
  const tasks = readJson(tasksFile, {}).tasks;
  if (!Array.isArray(tasks)) return null;
  const count = (status) => tasks.filter((task) => task.status === status).length;
  const anomalies = tasks
    .filter((task) => ["failed", "timeout"].includes(task.status))
    .slice(0, 20)
    .map((task) => ({ id: task.id, kind: task.status, message: task.error || "" }));
  return {
    total: tasks.length,
    generated: count("generated") + count("exists"),
    skipped: count("skipped"),
    failed: count("failed"),
    timeout: count("timeout"),
    pending: count("pending") + count("generating") + count("dry-run"),
    anomalies,
  };
}

function frameCounts() {
  const allTasks = readJson(path.join(project, "05_assets/frame-tasks.json"), {}).tasks;
  const tasks = scope ? allTasks?.filter(task => scope.ids.has(task.shot_id) && !scope.relays.has(task.shot_id)) : allTasks;
  if (!Array.isArray(tasks) || tasks.length === 0) return null;
  const ready = tasks.filter((task) => task.frame_ready === true);
  const failed = tasks.filter((task) => task.status === "frame-missing");
  const blocked = tasks.filter((task) => task.status === "blocked");
  return {
    total: scope?.ids.size || tasks.length,
    generated: ready.length,
    skipped: scope?.relays.size || 0,
    failed: failed.length,
    timeout: 0,
    pending: (scope?.ids.size || tasks.length) - (scope?.relays.size || 0) - ready.length - failed.length,
    anomalies: [...failed, ...blocked].slice(0, 20).map((task) => ({
      id: task.shot_id,
      kind: task.status === "blocked" ? "blocked" : "frame-missing",
      message: task.error || task.reason || "首帧未生成",
    })),
  };
}

function buildSummary(stageId, stageState, error) {
  const counts = stageId === "assets" ? assetCounts() : null;
  const frames = stageId === "frames" ? frameCounts() : null;
  const frameConfig = stageId === "frames" && stageState?.configuration_pending
    ? readJson(path.join(project, frameConfigPath), {})
    : null;
  const status = frameConfig ? "configured" : error ? "failed" : stageState?.next_wave ? "pending"
    : stageState?.status === "passed" ? "passed"
      : stageState?.status === "awaiting_approval" ? "awaiting_approval"
        : stageState?.status === "awaiting_ui" ? "awaiting_ui"
        : "failed";
  const anomalies = counts?.anomalies || frames?.anomalies || [];
  if (error) anomalies.unshift({ id: "stage", kind: "error", message: error.message });
  if (!frameConfig && !error && stageState?.status === "failed" && (stageState.error || stageState.reason)) {
    anomalies.unshift({ id: "stage", kind: "failed", message: stageState.error || stageState.reason });
  }
  const next = status === "passed"
    ? `下一阶段：${workflow.inspect().next || "完成"}`
    : stageState?.next_wave ? stageState.reason
    : stageState?.configuration_pending
      ? `首帧配置已完成；取得明确付费授权后重跑：node scripts/canvas_workflow.mjs --project <项目> --stage ${stageId} --detach --allow-paid --budget-note "<首帧批次与额度>"`
    : stageId === "videos" && stageState?.quality && (status === "failed" || stageState.quality.rejected || !stageState.quality.pending)
      ? `先处理审核错误、退回项或未结修复，再用 --stage videos --detach 继续。不要重提生成。${stageState.reason || ""}`
    : stageId === "videos" && stageState?.quality
      ? `查看 ${stateFile}；按集录入 review_batch.mjs --human-file <审核文件>，再用 --stage videos --detach 继续。不要重提生成。`
    : status === "awaiting_approval"
      ? `人工确认：node scripts/canvas_workflow.mjs --project <项目> --approve ${stageId} --note "<依据>"`
      : status === "awaiting_ui"
        ? `Computer Use：核对 ${uiPlanPath}；取得用户授权后运行 ui_generation.mjs --begin --stage ${stageId} --allow-paid --from-user --budget-note "<额度>"，按计划点击并逐项 --mark --evidence；完成后运行 ui_generation.mjs --reconcile --stage ${stageId}，再重跑本阶段。`
      : activeJob?.args?.["allow-paid"] ? "先核对生成台账及剩余额度；不得重放付费批次。"
      : stageId === "assets"
        ? `继续：node scripts/canvas_workflow.mjs --project <项目> --job-resume ${activeJob?.batch_id || "<批次ID>"}`
        : `重跑：node scripts/canvas_workflow.mjs --project <项目> --stage ${stageId}`;
  return {
    stage: stageId,
    status,
    total: stageState?.quality?.total ?? counts?.total ?? frames?.total ?? frameConfig?.total ?? 0,
    generated: stageState?.quality?.total ?? counts?.generated ?? frames?.generated ?? frameConfig?.ready ?? 0,
    rejected: stageState?.quality?.rejected ?? 0,
    skipped: counts?.skipped ?? frames?.skipped ?? 0,
    failed: counts?.failed ?? frames?.failed ?? 0,
    timeout: counts?.timeout ?? frames?.timeout ?? 0,
    pending: stageState?.quality?.pending ?? counts?.pending ?? frames?.pending ?? frameConfig?.pending?.length ?? 0,
    anomalies,
    next: scope ? `本集操作均带${scopeFlag}。${next}` : next,
    report_path: stageState?.quality ? stateFile : stageId === "assets" ? "05_assets/asset-tasks.json" : stageState?.configuration_pending ? frameConfigPath : null,
  };
}

async function finalizeJob(error = null) {
  if (!activeJob) return;
  const state = workflow.inspect();
  const stageState = state.stages[activeJob.stage];
  try {
    const summary = buildSummary(activeJob.stage, stageState, error);
    writeSummary(project, activeJob.batch_id, summary);
    updateJob(project, activeJob.batch_id, {
      status: summary.status,
      total: summary.total,
      done: summary.generated + summary.skipped,
      failed: summary.failed,
      timeout: summary.timeout,
      anomalies: summary.anomalies,
      next: summary.next,
      ...(error ? { error: error.message } : {}),
    });
    writeHandoff(project, {
      stage: activeJob.stage,
      status: summary.status,
      summary,
      batchId: activeJob.batch_id,
      error,
    });
  } catch (writeError) {
    console.error(`批次摘要写入失败：${writeError.message}`);
  } finally {
    if (jobTimer) clearInterval(jobTimer);
  }
}

async function publishRuntimeNode() {
  const target = await runtime.openCanvas();
  const types = (await runtime.client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, target)).availableNodeTypes || [];
  const type = types.find((item) => item.label === "文本" || item.type.endsWith("textNode"))?.type;
  if (!type) throw new Error("当前画布缺少文本节点");
  const id = await runtime.ensureNode(type, "HUB · 全链路运行状态", { x: -2400, y: -400 }, target);
  const current = workflow.inspect();
  const summary = {
    version: 2,
    canvas: target.canvasId,
    project: path.basename(project),
    ...(scope ? { episode: scope.id } : {}),
    stages: Object.fromEntries(Object.entries(current.stages).map(([key, value]) => [key, value.status])),
    next: current.next,
    mediaTransport: "workspace-file-references",
    updatedAt: new Date().toISOString(),
  };
  await runtime.nodeTool(id, "node:setText", { text: JSON.stringify(summary, null, 2) }, target);
}

async function refreshUiPlan(stage) {
  jobPhase(`${stage}:ui-plan`);
  await runtime.run("ui_generation.mjs", ["--project", project, "--plan", "--stage", stage, ...uiArgs]);
  const plan = readUiPlan(project, scope?.id);
  const problems = plan?.tasks?.length ? uiApprovalProblems(project, plan) : [];
  if (problems.length) {
    workflow.finish(stage, "awaiting_ui", {
      evidence: uiPlanPath,
      reason: `界面计划已变化，需要重新授权：${problems.join("；")}`,
    });
    return null;
  }
  return plan;
}

async function configureUiStage(stage) {
  if (stage === "assets") {
    jobPhase("assets:ui-configure");
    const assetArgs = [
      "--concurrency", "3", "--dry-run", "--keep-nodes",
      ...(args["max-assets"] ? ["--max-assets", String(args["max-assets"])] : []),
      ...(args.timeout ? ["--timeout", String(args.timeout)] : []),
      ...(args["image-model"] ? ["--image-model", String(args["image-model"])] : []),
    ];
    await runtime.run("gen_assets.mjs", ["--project", project, "--type", "master", ...assetArgs]);
    await runtime.run("gen_assets.mjs", ["--project", project, "--type", "character,prop,sceneGrid", ...assetArgs]);
    return;
  }
  if (stage === "frames") {
    jobPhase("frames:ui-configure");
    await runtime.run("toonflow_bridge.mjs", [
      "--project", project,
      "--frames-only",
      "--keep-frame-nodes",
      ...episodeArgs,
      ...(args.shots ? ["--shots", String(args.shots)] : []),
      ...(args["max-shots"] ? ["--max-shots", String(args["max-shots"])] : []),
      ...(args["force-frames"] ? ["--force-frames"] : []),
    ]);
    return;
  }
  if (stage === "videos") {
    jobPhase("videos:ui-configure");
    await runtime.run("toonflow_bridge.mjs", ["--project", project, "--handle", "1", ...uiArgs]);
  }
}

async function refreshOrReconfigureUiPlan(stage) {
  try {
    return await refreshUiPlan(stage);
  } catch (error) {
    if (scope || unreconciledUiTasks(readUiPlan(project, scope?.id)).length) throw error;
    console.warn(`界面计划刷新失败，将按当前台账重建节点：${error.message}`);
    await configureUiStage(stage);
    return refreshUiPlan(stage);
  }
}

function readyForLocalFrameReview() {
  if (!scope || args["force-frames"] || args["allow-paid"]) return false;
  if (readUiPlan(project, scope.id)?.tasks.some(task => task.status !== "reconciled")) return false;
  const tasks = readJson(path.join(project, "05_assets/frame-tasks.json"))?.tasks || [];
  const byId = new Map(tasks.map(task => [task.shot_id, task]));
  return scope.shots.every(shot => {
    if (scope.relays.has(shot.shot_id)) return true;
    const task = byId.get(shot.shot_id);
    return task?.frame_ready === true && task.frame_file && task.frame_file === findFrameFile(project, shot.shot_id)?.relative;
  });
}

async function reviewFrames() {
  jobPhase("frames:sheets");
  if (scope) await runtime.run("make_review_sheets.mjs", ["--project", project, "--input", "05_assets/frames", "--out", `05_assets/review/ai/${scope.id}`, ...episodeArgs]);
  else await runtime.run("make_review_sheets.mjs", ["--project", project, "--input", "05_assets/frames", "--out", "05_assets/review/ai"]);
  jobPhase("frames:audit");
  await runtime.run("audit_must_hit.mjs", ["--project", project, ...episodeArgs]);
}

async function execute(id) {
  const previous = workflow.inspect().stages[id];
  let uiGenerationMode = ["assets", "frames"].includes(id) && routeTask("image").submit === "computer-use";
  const existingVideoPlan = id === "videos" && readUiPlan(project, scope?.id);
  const resumeUi = existingVideoPlan?.stage === "videos" && existingVideoPlan.tasks.some(task => task.status !== "reconciled");
  if (resumeUi) uiGenerationMode = true;
  if (scope) {
    const legacy = readUiPlan(project);
    if (legacy?.tasks.some(task => !["reconciled", "failed"].includes(task.status))) throw Object.assign(new Error("全剧界面计划尚未完成，先对账后再切换分集生产。"), { code: 2 });
    const plan = readUiPlan(project, scope.id);
    if (plan?.tasks.some(task => !["reconciled", "failed"].includes(task.status)) && (plan.stage !== id || !uiGenerationMode)) {
      throw Object.assign(new Error(`${scope.id} 仍有待回填的 ${plan.stage} 计划，先完成对账。`), { code: 2 });
    }
  }
  workflow.start(id);
  try {
    if (id === "videos" && config.channels?.route !== "C") {
      const problems = voiceAcceptanceProblems(project, scope);
      if (problems.length) throw Object.assign(new Error(`付费视频前声音闸门未通过：\n${problems.join("\n")}`), { code: 2 });
    }
    if (id === "render") {
      const batch = qualityGateProblems(project, id, null, scope);
      if (batch.length) throw Object.assign(new Error(batch.join("\n")), { code: 2 });
      const problems = [...voiceAcceptanceProblems(project, scope), ...audioSourceProblems(project, scope)];
      if (problems.length) throw Object.assign(new Error(`渲染前声音闸门未通过：\n${problems.join("\n")}`), { code: 2 });
    }
    const reviewOnly = id === "videos" && batchEnabled(project) && !stageProblems(project, id, { scope }).length;
    if (id === "frames" && readyForLocalFrameReview()) {
      await reviewFrames();
      const problems = stageProblems(project, id, { scope, pendingMarks: true });
      workflow.finish(id, problems.length ? "failed" : "awaiting_approval", {
        evidence: `05_assets/review/ai/${scope.id}/index.md`, ...(problems.length ? { error: problems.join("\n") } : {}),
      });
      return;
    }
    if (id === "videos" && !reviewOnly && (args.deliver || resumeReview || ["videos:review", "videos:media"].includes(activeJob?.phase))) throw Object.assign(new Error("视频输入变化，恢复审核不能提交生成，请先核对 videos"), { code: 2 });
    if (!reviewOnly) await assertCanvasContract(id);
    if (["intake", "spec", "channels", "style", "script", "storyboard"].includes(id)) {
      jobPhase(`${id}:check`);
      const problems = stageProblems(project, id);
      const manual = WORKFLOW_STAGES.find((stage) => stage.id === id).manual;
      workflow.finish(id, problems.length ? "failed" : manual ? "awaiting_approval" : "passed", { evidence: "当前领域确认与质量闸门", ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "canvas") {
      jobPhase("canvas:prune");
      try {
        await runtime.run("cleanup_canvas.mjs", [
          "--project", project,
          "--policy", "safe",
          "--apply",
          "--failed",
          "--include-board",
          "--json",
          "--report-file", "08_records/canvas-cleanup-auto.json",
          ...(activeJob ? ["--ignore-job", activeJob.batch_id] : []),
        ]);
      } catch (error) {
        console.warn(`画布安全清理失败（不阻断发布，稍后可手动重跑）：${error.message}`);
      }
      jobPhase("canvas:sync");
      await runtime.openCanvas();
      await runtime.run("sync_canvas.mjs", [
        "--project", project, "--push",
        ...(args.timeout ? ["--timeout", String(args.timeout)] : []),
      ]);
      const problems = stageProblems(project, id);
      workflow.finish(id, problems.length ? "failed" : "passed", {
        evidence: "04_storyboard/.canvas-sync.json",
        ...(problems.length ? { error: problems.join("\n") } : {}),
      });
      if (!problems.length) {
        try {
          await publishRuntimeNode();
        } catch (error) {
          console.warn(`运行时状态节点发布失败（不影响画布同步）：${error.message}`);
        }
      }
      return;
    }
    if (id === "assets") {
      if (["A", "B"].includes(config.channels?.route)) {
        if (uiGenerationMode) {
          const existingPlan = readUiPlan(project);
          if (existingPlan?.stage === "assets") {
            const refreshed = await refreshOrReconfigureUiPlan("assets");
            if (!refreshed) return;
            jobPhase("assets:ui-reconcile");
            const reconciled = await reconcileUiGeneration({ project, stage: "assets", skillDir });
            if (reconciled.pending > 0 || reconciled.failed > 0) {
              workflow.finish(id, "awaiting_ui", {
                evidence: uiPlanPath,
                reason: `Computer Use 提交未完成：待完成 ${reconciled.pending}，失败 ${reconciled.failed}。按计划提交后重新回填。`,
                ui: reconciled,
              });
              return;
            }
          } else {
            await configureUiStage("assets");
            jobPhase("assets:ui-plan");
            await runtime.run("ui_generation.mjs", ["--project", project, "--plan", "--stage", "assets", ...uiArgs]);
            const plan = readUiPlan(project);
            if (!plan?.tasks?.length) {
              console.log("资产已齐全，无需 Computer Use 提交。");
            } else {
            workflow.finish(id, "awaiting_ui", {
              evidence: uiPlanPath,
              reason: `已配置 ${plan?.tasks?.length || 0} 个资产节点，等待 Computer Use 在画布界面提交生成。`,
            });
            return;
            }
          }
          jobPhase("assets:board");
          await runtime.run("asset_board.mjs", ["--project", project, "--push"]);
          jobPhase("assets:audit");
          await runtime.run("audit_references.mjs", ["--project", project]);
        }
        if (!uiGenerationMode) {
        const tasks = readJson(tasksFile, {});
        const unfinished = (tasks.tasks || []).filter((task) => !["exists", "generated", "skipped"].includes(task.status)).map((task) => ({ id: task.id, type: task.asset_type, status: task.status, output: task.output || task.file || null }));
        const recovery = args["resume-assets"] && unfinished.length && unfinished.every((task) => task.type !== "master");
        if (args["resume-assets"] && unfinished.length && !recovery) throw Object.assign(new Error("--resume-assets 只能恢复补充资产板生成失败的阶段；请先执行 assets 并保留失败原因。"), { code: 2 });
        if (!recovery && !args["resume-assets"]) {
          jobPhase("assets:master");
          const assetArgs = [
            "--concurrency", "3",
            ...(args.resume ? ["--resume"] : []),
            ...(args["max-assets"] ? ["--max-assets", String(args["max-assets"])] : []),
            ...(args.timeout ? ["--timeout", String(args.timeout)] : []),
            ...(args["image-model"] ? ["--image-model", String(args["image-model"])] : []),
          ];
          await runtime.run("gen_assets.mjs", ["--project", project, "--type", "master", ...assetArgs, ...paidArgs]);
          jobPhase("assets:sheets");
          await runtime.run("gen_assets.mjs", ["--project", project, "--type", "character,prop,sceneGrid", ...assetArgs, ...paidArgs]);
        }
        jobPhase("assets:board");
        await runtime.run("asset_board.mjs", ["--project", project, "--push"]);
        jobPhase("assets:audit");
        await runtime.run("audit_references.mjs", ["--project", project]);
        if (recovery) {
          const record = { version: 1, recovered_at: new Date().toISOString(), previous_started_at: previous.started_at, previous_error: previous.error, unfinished, note: "只恢复流程，不重试付费任务；补充板未完成，资产仍须人工看图验收。" };
          fs.writeFileSync(path.join(project, "00_producer/asset-recovery.json"), `${JSON.stringify(record, null, 2)}\n`);
        }
        }
      }
      jobPhase("assets:inventory");
      try {
        await runtime.run("cleanup_canvas.mjs", [
          "--project", project,
          "--settled", "--orphan-references", "--json",
          "--report-file", "08_records/canvas-inventory-assets.json",
        ]);
        jobPhase("assets:stale-work");
        await runtime.run("cleanup_canvas.mjs", [
          "--project", project,
          "--only-stale-work", "--stale-work", "--apply", "--json",
          "--report-file", "08_records/canvas-cleanup-assets.json",
          ...(activeJob ? ["--ignore-job", activeJob.batch_id] : []),
        ]);
      } catch (error) {
        console.warn(`资产旧工位清理失败（不改变生成与验收结论，可稍后手动重跑）：${error.message}`);
      }
      const problems = stageProblems(project, id);
      workflow.finish(id, problems.length ? "failed" : "awaiting_approval", { evidence: "资产任务与参考审计", ...(args["resume-assets"] ? { recovery: "00_producer/asset-recovery.json" } : {}), ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "frames") {
      if (["A", "B"].includes(config.channels?.route)) {
        if (uiGenerationMode) {
          const existingPlan = readUiPlan(project, scope?.id);
          if (existingPlan?.stage === "frames" && (!scope || existingPlan.tasks.some(task => task.status !== "reconciled"))) {
            const refreshed = await refreshOrReconfigureUiPlan("frames");
            if (!refreshed) return;
            jobPhase("frames:ui-reconcile");
            const reconciled = await reconcileUiGeneration({ project, stage: "frames", skillDir, episode: scope?.id });
            if (reconciled.pending > 0 || reconciled.failed > 0) {
              workflow.finish(id, "awaiting_ui", {
                evidence: uiPlanPath,
                reason: `Computer Use 首帧提交未完成：待完成 ${reconciled.pending}，失败 ${reconciled.failed}。`,
                ui: reconciled,
              });
              return;
            }
          } else {
            await configureUiStage("frames");
            jobPhase("frames:ui-plan");
            await runtime.run("ui_generation.mjs", ["--project", project, "--plan", "--stage", "frames", ...uiArgs]);
            const plan = readUiPlan(project, scope?.id);
            if (!plan?.tasks?.length) {
              console.log("首帧已齐全，无需 Computer Use 提交。");
            } else {
            workflow.finish(id, "awaiting_ui", {
              evidence: uiPlanPath,
              reason: `已配置 ${plan?.tasks?.length || 0} 个首帧节点，等待 Computer Use 在画布界面提交生成。`,
            });
            return;
            }
          }
        }
        if (!uiGenerationMode) {
        jobPhase("frames:generate");
        await runtime.run("toonflow_bridge.mjs", [
          "--project", project,
          "--frames-only",
          ...episodeArgs, "--concurrency", String(concurrency),
          ...(args.shots ? ["--shots", String(args.shots)] : []),
          ...(args["max-shots"] ? ["--max-shots", String(args["max-shots"])] : []),
          ...(args["force-frames"] ? ["--force-frames"] : []),
          ...paidArgs,
        ]);
        const allFrames = readJson(path.join(project, "05_assets/frame-tasks.json"), {}).tasks || [];
        const byId = new Map(allFrames.map(task => [task.shot_id, task]));
        const frameTasks = scope ? scope.shots.filter(shot => !scope.relays.has(shot.shot_id)).map(shot => byId.get(shot.shot_id) || { shot_id: shot.shot_id }) : allFrames;
        const pendingFrames = frameTasks.filter((task) => !task.frame_ready).map((task) => task.shot_id);
        if (pendingFrames.length) {
          const record = {
            version: 1,
            configured_at: new Date().toISOString(),
            paid: Boolean(args["allow-paid"]),
            total: frameTasks.length,
            configured: frameTasks.filter((task) => task.frame_configured).length,
            ready: frameTasks.length - pendingFrames.length,
            pending: pendingFrames,
            note: "首帧节点与参考已配置；缺图镜头须明确付费授权后生成，不能进入联系表或人工验收。",
          };
          fs.mkdirSync(path.join(project, producerDir), { recursive: true });
          fs.writeFileSync(path.join(project, frameConfigPath), `${JSON.stringify(record, null, 2)}\n`);
          jobPhase("frames:configuration-ready", { total: record.total, pending: pendingFrames.length });
          workflow.finish(id, "failed", { evidence: frameConfigPath, configuration_pending: true, error: `首帧配置完成，待生成 ${pendingFrames.length} 张；尚未生成联系表，不能验收。` });
          return;
        }
        }
        await reviewFrames();
      }
      jobPhase("frames:inventory");
      try {
        await runtime.run("cleanup_canvas.mjs", [
          "--project", project,
          "--settled", "--orphan-references", "--json",
          "--report-file", "08_records/canvas-inventory-frames.json",
        ]);
        jobPhase("frames:stale-work");
        await runtime.run("cleanup_canvas.mjs", [
          "--project", project,
          "--only-stale-work", "--stale-work", "--apply", "--json",
          "--report-file", "08_records/canvas-cleanup-frames.json",
          ...(activeJob ? ["--ignore-job", activeJob.batch_id] : []),
        ]);
      } catch (error) {
        console.warn(`首帧旧工位清理失败（不改变生成与验收结论，可稍后手动重跑）：${error.message}`);
      }
      const problems = stageProblems(project, id, { scope, pendingMarks: Boolean(scope) });
      workflow.finish(id, problems.length ? "failed" : "awaiting_approval", {
        evidence: scope ? `04_storyboard/frame-approval/${scope.id}.json` : "04_storyboard/must-hit.json 与联系表；等待 frame-approval.json",
        ...(problems.length ? { error: problems.join("\n") } : {}),
      });
      return;
    }
    if (id === "review") {
      jobPhase("review:init");
      for (const unit of deliveryUnits(project, scope)) {
        try { await runtime.run("review_content.mjs", ["--project", project, "--film", unit.film, "--timeline", unit.timeline, "--qc", unit.qc, "--init"]); }
        catch (error) { if (error.code !== 2) throw error; }
        try { await runtime.run("review_audio.mjs", ["--project", project, "--film", unit.film, "--timeline", unit.timeline, "--qc", unit.qc]); }
        catch (error) { if (error.code !== 2) throw error; }
      }
      workflow.finish(id, "awaiting_approval", { evidence: deliveryUnits(project, scope).map((unit) => `${unit.id}：${unit.acceptance} + ${unit.audio_qc}`) });
      return;
    }
    if (id === "videos") {
      if (config.channels?.route === "A") {
        if (!reviewOnly) {
          if (resumeUi) {
            const ids = existingVideoPlan.tasks.map(task => task.shot_id);
            if (args.shots && ids.some(shot => !args.shots.split(",").includes(shot))) throw new Error("请先按原镜号范围对账界面计划。");
            uiArgs = [...episodeArgs, "--shots", ids.join(","), "--video-concurrency", String(existingVideoPlan.video_concurrency || 2)];
          } else {
            jobPhase("videos:tasks");
            await runtime.run("prepare_video_tasks.mjs", ["--project", project, "--handle", "1", ...episodeArgs]);
            const contracts = videoPlan(project, { shots: args.shots, config });
            const wave = dispatchWave(contracts, { paid: Boolean(paidArgs.length), maxShots: args["max-shots"] });
            uiGenerationMode = wave.submit === "computer-use";
            uiArgs = [...episodeArgs, "--shots", wave.shots.join(","), ...submissionArgs,
              ...(args["max-shots"] ? ["--max-shots", String(args["max-shots"])] : [])];
            console.log(`本轮 ${wave.source_id} / ${wave.submit}：${wave.shots.join("、")}`);
          }
        }
        if (!reviewOnly && uiGenerationMode) {
          if (resumeUi) {
            const refreshed = await refreshOrReconfigureUiPlan("videos");
            if (!refreshed) return;
            jobPhase("videos:ui-reconcile");
            const reconciled = await reconcileUiGeneration({ project, stage: "videos", skillDir, episode: scope?.id });
            if (reconciled.pending > 0 || reconciled.failed > 0) {
              workflow.finish(id, "awaiting_ui", {
                evidence: uiPlanPath,
                reason: `Computer Use 视频提交未完成：待完成 ${reconciled.pending}，失败 ${reconciled.failed}。`,
                ui: reconciled,
              });
              return;
            }
          } else {
            await configureUiStage("videos");
            jobPhase("videos:ui-plan");
            await runtime.run("ui_generation.mjs", ["--project", project, "--plan", "--stage", "videos", ...uiArgs]);
            const plan = readUiPlan(project, scope?.id);
            if (!plan?.tasks?.length) {
              console.log("视频片段已齐全，无需 Computer Use 提交。");
            } else {
            workflow.finish(id, "awaiting_ui", {
              evidence: uiPlanPath,
              reason: `已配置 ${plan?.tasks?.length || 0} 个视频节点，等待 Computer Use 在画布界面提交生成。`,
            });
            return;
            }
          }
        }
        if (!reviewOnly && !uiGenerationMode) {
          if (!args["allow-paid"]) throw Object.assign(new Error("视频生成须单独授权：重跑本阶段并传 --allow-paid --budget-note。"), { code: 2 });
          jobPhase("videos:generate");
          await runtime.run("toonflow_bridge.mjs", ["--project", project, "--handle", "1", ...uiArgs, ...paidArgs]);
        }
      } else if (config.channels?.route === "B") {
        if (stageProblems(project, id).length) await runtime.run("auto_film.mjs", ["--project", project, "--b-sample", "--no-derivatives"]);
      } else if (config.channels?.route !== "C") {
        throw Object.assign(new Error(`未知视频制作路线：${config.channels?.route || "未设置"}`), { code: 2 });
      }
      const problems = stageProblems(project, id, { scope });
      if (problems.length && config.channels?.route === "A" && !reviewOnly) {
        const remaining = videoPlan(project, { shots: scope ? [...scope.ids].join(",") : null, config });
        const ready = remaining.filter(item => item.state === "ready");
        if (ready.length && !remaining.some(item => ["repair", "reconcile"].includes(item.state))) {
          const next = dispatchWave(remaining);
          workflow.finish(id, "pending", { next_wave: next, reason: `本轮结束，下一组 ${next.source_id} / ${next.submit} 共 ${next.shots.length} 镜；用 --plan-tasks 核对范围后继续 videos，未自动授权。` });
          return;
        }
      }
      if (!problems.length && config.channels?.route === "A") {
        jobPhase("videos:media");
        const result = await runScreening(project, { episode: scope?.id, progress: (phase, data) => jobPhase(`videos:${phase}`, data) });
        const quality = { total: result.total, pending: result.episodes.reduce((n, ep) => n + ep.pending.length, 0),
          rejected: result.episodes.reduce((n, ep) => n + ep.rejected.length, 0), reused: result.reused };
        const blockers = result.errors.length ? result.errors : qualityGateProblems(project, "videos", null, scope);
        const status = result.errors.length ? "failed" : blockers.length ? "awaiting_approval" : "passed";
        workflow.finish(id, status, { quality, evidence: stateFile, reason: blockers.join("\n"), ...(result.errors.length ? { error: blockers.join("\n") } : {}) });
        return;
      }
      const evidence = config.channels?.route === "C" ? "06_video/clips/（逐镜实拍素材）" : "06_video/video-tasks.json";
      workflow.finish(id, problems.length ? "failed" : "passed", { evidence, ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "render") {
      jobPhase("render:film");
      await runtime.run("auto_film.mjs", ["--project", project, ...episodeArgs, "--no-derivatives", ...(args["allow-silent"] ? ["--allow-silent"] : [])]);
      const problems = stageProblems(project, id, { scope });
      workflow.finish(id, problems.length ? "failed" : "passed", { evidence: "当前 timeline、film 与 qc", ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "publish") {
      jobPhase("publish:kit");
      // 发布阶段只生成发布包与画布交付节点，不重跑剪辑/QC。重跑会重置内容验收，
      // 还会让旧发布包在验收失效时继续通过。
      for (const unit of deliveryUnits(project, scope)) {
        const out = path.posix.dirname(unit.kit);
        const report = ["main", "master"].includes(unit.id) ? "06_edit/render-report.json" : `06_edit/render-report-${unit.id}.json`;
        await runtime.run("build_publish_kit.mjs", [
          "--project", project, ...episodeArgs,
          "--film", unit.film,
          "--timeline", unit.timeline,
          "--qc", unit.qc,
          "--report", report,
          "--srt", `${out}/subtitles.srt`,
          "--out", out,
        ]);
      }
      await runtime.run("canvas_hub.mjs", ["--project", project, "--sync-delivery", ...episodeArgs]);
      runtime.state.deliveryNodes = readJson(runtime.stateFile)?.deliveryNodes || [];
      const problems = stageProblems(project, id, { scope });
      // 发布包是最后一道人工闸门：标题候选、封面取帧与平台清单必须有人看过，
      // 不能因为文件已生成就自动通过。
      workflow.finish(id, problems.length ? "failed" : "awaiting_approval", {
        evidence: deliveryUnits(project, scope).map(unit => unit.kit + "、cover.jpg 与单画布交付节点；等待人工确认"),
        ...(problems.length ? { error: problems.join("\n") } : {}),
      });
      try {
        await publishRuntimeNode();
      } catch (error) {
        console.warn(`运行时状态节点发布失败（不影响发布包生成）：${error.message}`);
      }
    }
  } catch (error) {
    if (workflow.executionStages[id]?.status === "running") workflow.finish(id, "failed", { error: error.message });
    throw error;
  }
}

try {
  startHeartbeat();
  for (const id of selectedStages()) {
    await execute(id);
    const after = workflow.inspect().stages[id];
    if (!activeJob) {
      writeHandoff(project, {
        stage: id,
        status: after.status,
        summary: buildSummary(id, after, null),
      });
    }
    if (after.status !== "passed") {
      console.error(`${id} 尚未通过：${after.reason || after.error || "请完成当前人工验收。"}`);
      process.exitCode = 2;
      break;
    }
  }
  if (!process.exitCode) {
    if (args.json) console.log(JSON.stringify(workflow.inspect(), null, 2));
    else {
      const current = workflow.inspect();
      const passed = Object.values(current.stages).filter((stage) => stage.status === "passed").length;
      console.log(`工作流：${passed}/13 阶段通过；下一阶段：${current.next || "完成"}`);
    }
  }
  await finalizeJob();
} catch (error) {
  console.error(error.message);
  process.exitCode = error.code || 1;
  await finalizeJob(error);
  if (!activeJob && firstStage) {
    writeHandoff(project, {
      stage: firstStage,
      status: "failed",
      summary: buildSummary(firstStage, workflow.inspect().stages[firstStage], error),
      error,
    });
  }
} finally {
  if (jobTimer) clearInterval(jobTimer);
  await runtime?.close();
  await runtime?.client.close?.();
}
