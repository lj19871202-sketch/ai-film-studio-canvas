import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  canvasConfigOf,
  generationSourceOf,
  usesComputerUseGeneration,
} from "./canvas-provider.mjs";
import { CanvasRuntime } from "./canvas-runtime.mjs";
import { syncAssetManifest } from "./asset-manifest.mjs";
import { cropSceneGrid } from "./scene-grid.mjs";
import { videoUpstreamIds } from "./video-concurrency.mjs";
import { hashFile } from "./evidence.mjs";
import { episodeScope, scopedShotIds } from "./episode-scope.mjs";
import { WorkflowState } from "./workflow-state.mjs";
import { taskRouter } from "./task-plan.mjs";
import { voiceAcceptanceProblems } from "./audio-readiness.mjs";
import { findFfprobe, probeDuration } from "./ffmpeg.mjs";
import { extractTailClip, extractTailFrame, tailClipPath, tailFramePath, usableTailTime } from "./tail-frame.mjs";
import { GRID_PRESETS } from "./style-library.mjs";
import { listAllCanvasNodes } from "./canvas-nodes.mjs";
import {
  approveExtraRetry,
  beginGeneration,
  maxAttemptsOf,
  readGenerationJournal,
  retryState,
  updateGeneration,
} from "./generation-journal.mjs";

export const UI_TASK_STATUSES = ["pending_ui_submit", "submitting", "submitted", "succeeded", "failed", "unknown", "reconciled"];
export const UI_STAGES = ["assets", "frames", "videos"];
export const GENERATION_SOURCE_INTAKE = "08_records/generation-source/intake";

const digest = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function promptLanguageOf(task) {
  const value = task?.prompt_language;
  if (typeof value === "string" && value.trim()) return { mode: value.trim() };
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const mode = String(value.mode || "").trim();
  const submit = String(value.submit || "").trim();
  const reference = String(value.reference || "").trim();
  if (!mode && !submit && !reference) return null;
  return {
    ...(mode ? { mode } : {}),
    ...(submit ? { submit } : {}),
    ...(reference ? { reference } : {}),
  };
}

function promptPairOf(task, label) {
  const prompt = String(task.prompt || "").trim();
  const promptReference = String(task.prompt_reference || "").trim();
  const promptLanguage = promptLanguageOf(task);
  if (promptLanguage?.mode === "bilingual" && !promptReference) {
    throw new Error(
      `${label}：台账标记为双语，但缺少 prompt_reference。` +
        "重新运行 prepare_video_tasks.mjs，检查分镜 prompt_i18n.en 和 channels.prompt_language；不能只提交单语版。",
    );
  }
  return {
    prompt,
    promptReference,
    promptLanguage,
    promptSha256: prompt ? digest(prompt) : null,
    promptReferenceSha256: promptReference ? digest(promptReference) : null,
  };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

function planDirectory(project, episode) {
  if (!episode) return path.join(project, "00_producer");
  if (!/^E\d{2,3}$/.test(episode)) throw new Error("界面计划集号无效。");
  return path.join(project, "00_producer/episodes", episode);
}

export function uiPlanFile(project, episode) {
  return path.join(planDirectory(project, episode), "ui-generation-plan.json");
}

export function uiApprovalFile(project, episode) {
  return path.join(planDirectory(project, episode), "ui-generation-approval.json");
}

export function uiEvidenceDir(project) {
  return path.join(project, "08_records/ui-generation/evidence");
}

function invalidateUiApproval(project, episode) {
  fs.rmSync(uiApprovalFile(project, episode), { force: true });
}

export function readUiPlan(project, episode) {
  const plan = readJson(uiPlanFile(project, episode), null);
  if (plan && (plan.episode || null) !== (episode || null)) throw new Error("界面计划与请求集号不一致。");
  return plan;
}

export function unreconciledUiTasks(plan) {
  return (plan?.tasks || []).filter(task => ["submitting", "submitted", "unknown", "succeeded"].includes(task.status));
}

function assertUiScope(project, plan) {
  const routeTask = taskRouter(project);
  for (const item of plan.tasks) {
    const execution = routeTask(item.kind, item.video_route, item);
    if (execution.submit !== "computer-use" || execution.source_id !== (plan.generation_source?.id || "canvas")) throw new Error("界面任务生成源已变化，须重新规划。");
  }
  if (!plan.episode && !fs.existsSync(path.join(project, "00_producer/canvas-workflow.json"))) return;
  const workflow = new WorkflowState(project, null, { readOnly: true, episode: plan.episode });
  const current = workflow.assertReady(plan.stage);
  const saved = workflow.executionStages[plan.stage];
  if (saved?.status !== "awaiting_ui" || !["awaiting_ui", "stale"].includes(current.status)) throw new Error("本集未处于等待界面提交状态，请重新核对计划。");
  if (current.status === "stale" && !plan.tasks.some(task => task.status === "reconciled")) throw new Error("本集计划输入已变化，须先重新核对。");
  if (workflow.scope && plan.tasks.some(task => !workflow.scope.ids.has(task.shot_id))) throw new Error("界面计划存在跨集任务。");
  if (plan.stage === "videos") {
    const problems = voiceAcceptanceProblems(project, workflow.scope);
    if (problems.length) throw new Error(problems.join("\n"));
  }
}

export function planDigest(plan) {
  return digest({
    version: plan.version,
    stage: plan.stage,
    ...(plan.episode ? { episode: plan.episode } : {}),
    video_concurrency: plan.video_concurrency || null,
    canvas: plan.canvas,
    generation_source: plan.generation_source
      ? {
          id: plan.generation_source.id,
          provider: plan.generation_source.provider,
          web_url: plan.generation_source.web_url,
          ui_target: plan.generation_source.ui_target || "web",
          app: plan.generation_source.app || null,
          submit: plan.generation_source.submit,
          intake_dir: plan.generation_source.intake_dir,
        }
      : null,
    tasks: (plan.tasks || []).map((task) => ({
      id: task.id,
      kind: task.kind,
      ...(task.video_route ? { video_route: task.video_route } : {}),
      label: task.label,
      node_id: task.node_id,
      expected_output: task.expected_output,
      source_stem: task.source_stem || null,
      prompt_sha256: task.prompt_sha256 || null,
      prompt_reference_sha256: task.prompt_reference_sha256 || null,
      prompt_language: task.prompt_language || null,
      provider: task.provider || null,
      model_id: task.model_id || null,
      duration: task.duration ?? null,
      gen_duration: task.gen_duration ?? null,
      generation_resolution: task.generation_resolution || null,
      master_resolution: task.master_resolution || null,
      aspect: task.aspect || null,
      reference_manifest: task.reference_manifest || null,
      reference_video_from: task.reference_video_from || null,
      depends_on: task.depends_on || [],
      ...(task.pending_tail ? { pending_tail: task.pending_tail } : {}),
      audio_reference_files: task.audio_reference_files || [],
    })),
  });
}

function planChanged(previous, plan) {
  return (
    !previous ||
    previous.stage !== plan.stage ||
    planDigest(previous) !== planDigest(plan)
  );
}

export function uiPlanProblems(plan) {
  if (!plan || !Array.isArray(plan.tasks)) return ["缺少界面生成计划；先运行 ui_generation.mjs --plan。"];
  const problems = [];
  const pending = plan.tasks.filter((task) => !["succeeded", "reconciled"].includes(task.status));
  if (pending.length) problems.push(`还有 ${pending.length} 个节点未完成界面提交/回填：${pending.map((task) => task.label || task.id).join("、")}`);
  const missing = plan.tasks.filter((task) => task.node_id && !task.label);
  if (missing.length) problems.push(`计划中有 ${missing.length} 个节点缺少标签，无法在界面定位。`);
  const bilingual = plan.tasks.filter(
    (task) =>
      task.prompt_language?.mode === "bilingual" &&
      !task.prompt_reference_sha256,
  );
  if (bilingual.length) {
    problems.push(
      `计划中有 ${bilingual.length} 个双语任务缺少对照版提示词：` +
        bilingual.map((task) => task.label || task.id).join("、") +
        "。先重新生成计划，不能只按单语提交。",
    );
  }
  return problems;
}

export function uiApprovalProblems(project, plan) {
  const approval = readJson(uiApprovalFile(project, plan.episode), null);
  if (!approval) {
    return ["缺少本轮界面付费授权：先运行 ui_generation.mjs --begin --allow-paid --from-user --budget-note \"<额度说明>\"。"];
  }
  const problems = [];
  if (approval.approved !== true || approval.source !== "user-confirmed") {
    problems.push("界面授权记录不是用户确认来源。");
  }
  if (!String(approval.budget_note || "").trim()) problems.push("界面授权记录缺少预算说明。");
  if (approval.plan_sha256 !== planDigest(plan)) {
    problems.push("界面授权与当前计划不一致（计划已变化），必须重新确认。");
  }
  return problems;
}

function ledgerOf(project, stage) {
  if (stage === "assets") return { file: path.join(project, "05_assets/asset-tasks.json"), key: "tasks" };
  if (stage === "frames") return { file: path.join(project, "05_assets/frame-tasks.json"), key: "tasks" };
  if (stage === "videos") return { file: path.join(project, "06_video/video-tasks.json"), key: "tasks" };
  return null;
}

function readLedger(project, stage) {
  const info = ledgerOf(project, stage);
  const data = readJson(info.file, null);
  return { ...info, data, tasks: Array.isArray(data?.tasks) ? data.tasks : Array.isArray(data) ? data : [] };
}

function writeLedger(project, stage, ledger, tasks) {
  const payload = Array.isArray(ledger.data) ? tasks : { ...(ledger.data || {}), [ledger.key]: tasks };
  writeJson(ledger.file, payload);
}

function labelOf(stage, task) {
  if (stage === "assets") return `资产 · ${task.id} · ${task.asset_type}`;
  if (stage === "frames") return `${task.shot_id} · 首帧生成`;
  if (stage === "videos") return `${task.shot_id} · 视频`;
  return null;
}

function expectedOutputOf(stage, task) {
  if (stage === "assets") return task.output || task.file || null;
  if (stage === "frames") return task.frame_file || `05_assets/frames/${task.shot_id}.png`;
  if (stage === "videos") return task.output_file || `06_video/clips/${task.shot_id}.mp4`;
  return null;
}

function sourceStemOf(value) {
  return String(value || "task")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "task";
}

function sourceMediaFor(project, entry) {
  const dir = path.join(project, GENERATION_SOURCE_INTAKE);
  if (!fs.existsSync(dir)) return null;
  const stem = sourceStemOf(entry.source_stem || entry.id);
  const pattern =
    entry.kind === "video"
      ? /\.(mp4|mov|webm|mkv)$/i
      : /\.(png|jpe?g|webp|bmp)$/i;
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => path.join(dir, item.name))
    .filter((file) => {
      const name = path.basename(file);
      return name.startsWith(`${stem}.`) && pattern.test(name);
    })
    .map((file) => {
      const stat = fs.statSync(file);
      return { file, mtimeMs: stat.mtimeMs, size: stat.size };
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  return files[0] ? { ...files[0], status: "succeeded", source: "generation-source" } : null;
}

function mimeOf(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webm") return "video/webm";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".mkv") return "video/x-matroska";
  return "video/mp4";
}

async function injectSourceMedia(runtime, target, workspace, entry, file) {
  const ext = path.extname(file);
  const mirrorRel = `05_assets/generation-source/${sourceStemOf(entry.source_stem || entry.id)}${ext}`;
  const mirrorAbs = path.join(workspace, mirrorRel);
  fs.mkdirSync(path.dirname(mirrorAbs), { recursive: true });
  fs.copyFileSync(file, mirrorAbs);
  await runtime.nodeTool(
    entry.node_id,
    entry.kind === "video" ? "node:setVideo" : "node:setImage",
    {
      path: mirrorRel.replaceAll("\\", "/"),
      mimeType: mimeOf(file),
    },
    target,
  );
  return mirrorRel.replaceAll("\\", "/");
}

function mediaExists(project, relative) {
  if (!relative) return false;
  const absolute = path.isAbsolute(relative) ? relative : path.resolve(project, relative);
  return fs.existsSync(absolute) && fs.statSync(absolute).isFile();
}

function pendingOf(project, stage, task) {
  const output = expectedOutputOf(stage, task);
  if (stage === "assets") {
    if (!["exists", "generated", "skipped"].includes(task.status)) return true;
    return task.status !== "skipped" && Boolean(output) && !mediaExists(project, output);
  }
  if (stage === "frames") {
    return task.frame_ready !== true || !mediaExists(project, output);
  }
  if (stage === "videos") {
    const done =
      ["success", "exists"].includes(task.status) &&
      task.clip_stale !== true &&
      mediaExists(project, output);
    return !done;
  }
  return false;
}

function unmetVideoDependencies(project, plan, task) {
  if (plan.stage !== "videos" || !Array.isArray(task.depends_on) || !task.depends_on.length) return [];
  const ledger = readLedger(project, "videos");
  const current = ledger.tasks.find((item) => item.shot_id === task.shot_id);
  const problems = [];
  for (const shotId of task.depends_on) {
    const upstream = ledger.tasks.find((item) => item.shot_id === shotId);
    if (!upstream) {
      problems.push(`依赖 ${shotId} 不在视频台账，不能提交 ${task.shot_id || task.id}。`);
      continue;
    }
    const output = expectedOutputOf("videos", upstream);
    if (upstream.clip_stale === true || upstream.status !== "success" || !mediaExists(project, output)) {
      problems.push(`依赖 ${shotId} 尚未成功回填，不能提交 ${task.shot_id || task.id}。`);
      continue;
    }
    const entry = (plan.tasks || []).find((item) => item.shot_id === shotId);
    if (entry && entry.status !== "reconciled") {
      problems.push(`依赖 ${shotId} 尚未回填完成（${entry.status}），不能提交 ${task.shot_id || task.id}。`);
      continue;
    }
    const sha = hashFile(path.resolve(project, output));
    if (upstream.clip_sha256 && upstream.clip_sha256 !== sha) {
      problems.push(`依赖 ${shotId} 的片段与回填记录不一致。`);
      continue;
    }
    const reference = current?.reference_video_file || current?.tail_frame_file;
    if (current?.upstream_sha256 !== sha || !reference || !mediaExists(project, reference) ||
        (current.tail_frame_sha256 && hashFile(path.resolve(project, reference)) !== current.tail_frame_sha256) ||
        !task.reference_manifest?.entries?.some((item) => item.file === reference)) {
      problems.push(`${task.shot_id} 的接力素材尚未绑定当前 ${shotId}，先回填，再按 --shots ${task.shot_id} 重新配置并刷新计划。`);
    }
  }
  return problems;
}

function bindPendingTail(project, task, tasks) {
  if (!task.pending_tail || task.upstream_sha256 || task.status !== "configured") return;
  const source = task.reference_video_from || task.tail_frame_from;
  const upstream = tasks.find((item) => item.shot_id === source);
  if (upstream?.status !== "success" || upstream.clip_stale) return;
  const clip = path.resolve(project, expectedOutputOf("videos", upstream));
  const sha = hashFile(clip);
  if (upstream.clip_sha256 !== sha) throw new Error(`${source} 的片段与回填记录不一致。`);
  const time = usableTailTime({ clipDuration: probeDuration(clip, findFfprobe()), shotDuration: upstream.duration, handleIn: upstream.handle_in });
  const video = Boolean(task.reference_video_from);
  const out = video ? tailClipPath(project, source) : tailFramePath(project, source);
  const file = path.relative(project, out).replaceAll("\\", "/");
  if (!task.reference_manifest?.entries?.some((item) => item.file === file)) throw new Error(`${task.shot_id} 接力槽位与计划不符。`);
  if (video) {
    extractTailClip({ clip, out, endTime: time, seconds: task.pending_tail.seconds });
    task.reference_video_file = file;
    task.reference_video_files = [file];
    task.reference_video_time = time;
  } else {
    extractTailFrame({ clip, out, time });
    task.tail_frame_file = file;
    task.tail_frame_sha256 = hashFile(out);
    if (task.video_route === "ref2va") task.image_reference_files = [file];
    task.frame_ready = true;
    task.frame_file = file;
    task.tail_frame_time = time;
    task.start_frame_source = "previous-tail";
  }
  task.upstream_sha256 = sha;
  task.tail_status = video ? "ref2va-ready" : "ready";
}

function canvasNodeOptions(runtime) {
  const canvas = canvasConfigOf(runtime.project);
  return {
    workspace: path.resolve(runtime.project, canvas.workspace || "toonflow"),
    canvasName: canvas.board || "ai-film-studio-canvas",
  };
}

async function allCanvasNodes(runtime, target) {
  return listAllCanvasNodes(runtime.client, target, canvasNodeOptions(runtime));
}

async function nodesByLabel(runtime, target) {
  const nodes = await allCanvasNodes(runtime, target);
  return {
    byLabel: new Map(nodes.map((node) => [node.label, node])),
    byId: new Map(nodes.map((node) => [node.id, node])),
  };
}

export async function buildUiPlan({ project, stage, skillDir, episode, shots, maxShots, concurrency }) {
  if (!UI_STAGES.includes(stage)) throw new Error(`--plan 的 --stage 只能是 ${UI_STAGES.join(" / ")}。`);
  const scope = episodeScope(project, episode);
  if (scope && stage === "assets") throw new Error("共享资产使用整剧计划。");
  const selected = scope ? new Set(scopedShotIds(scope, shots)) : shots && stage !== "assets" ? new Set(String(shots).split(",").map(id => id.trim())) : null;
  if (scope && stage === "frames") for (const id of scope.relays.keys()) selected.delete(id);
  if (maxShots != null && !/^[1-9]\d*$/.test(String(maxShots))) throw new Error("--max-shots 必须为正整数。");
  const canvas = canvasConfigOf(project);
  const source = generationSourceOf(project);
  const ledger = readLedger(project, stage);
  const routeTask = taskRouter(project);
  const eligible = ledger.tasks.filter(task => (!selected || selected.has(task.shot_id)) && pendingOf(project, stage, task));
  const routes = eligible.map(task => routeTask(stage === "videos" ? "video" : "image", task.video_route, task));
  if (routes.some(item => item.submit !== "computer-use" || item.source_id !== routes[0].source_id)) throw new Error("界面计划必须仅包含同一界面生成源的任务，用 --shots 限定。");
  if (routes[0]?.source_id === "canvas") source.enabled = false;
  if (!usesComputerUseGeneration(project)) {
    throw new Error(
      `当前画布 generation_submit=${canvas.generationSubmit}，不需要界面提交。` +
        "只有画布 MCP 不能提交生成，或配置了网页端生成源时才运行本命令。",
    );
  }
  if (canvas.uiTarget === "app" && !canvas.app?.id) {
    throw new Error(
      `画布 ${canvas.provider} 标记为独立应用目标，但缺少 app.id；界面工具无法定位窗口。` +
        "先在 project.json 的 canvas 补 app.id，或重新用 --app-id 登记画布。",
    );
  }
  if (source.enabled && source.uiTarget === "app" && !source.app?.id) {
    throw new Error(
      `生成源 ${source.label || source.id} 缺少应用目标；界面工具无法定位窗口。` +
        "先在 project.json 的 generation_source 补 app.id，或重新用 --app-id 登记。",
    );
  }
  if (source.enabled && source.uiTarget !== "app" && !source.webUrl) {
    throw new Error(
      `生成源 ${source.label || source.id} 缺少 web_url；界面工具无法打开模型网页端。` +
        "先在 project.json 的 generation_source 补 web_url，或改用 ui_target=app。",
    );
  }
  const sourceInfo = source.enabled
    ? {
        id: source.id,
        provider: source.provider,
        label: source.label,
        ui_target: source.uiTarget,
        ...(source.uiTarget === "app"
          ? { app: source.app }
          : { web_url: source.webUrl }),
        submit: "computer-use",
        intake_dir: GENERATION_SOURCE_INTAKE,
        ...(Object.keys(source.modelProbeUrls || {}).length
          ? { model_probe_urls: source.modelProbeUrls }
          : {}),
      }
    : null;
  if (!ledger.data) throw new Error(`找不到 ${stage} 台账：${path.relative(project, ledger.file)}。先运行对应的配置步骤。`);
  const previous = readUiPlan(project, episode);
  if (scope && previous?.tasks.some(task => !["reconciled", "failed"].includes(task.status) &&
      (previous.stage !== stage || !selected.has(task.shot_id)))) throw new Error("本集尚有未完成任务，先回填原计划。");
  const projectConfig = readJson(path.join(project, "00_producer/project.json"), {});
  const videoConcurrency = stage === "videos"
    ? Number(concurrency ?? projectConfig.budget?.video_concurrency ?? 2)
    : null;
  if (stage === "videos" && (!Number.isInteger(videoConcurrency) || videoConcurrency < 1 || videoConcurrency > 8)) {
    throw new Error("budget.video_concurrency 必须是 1–8 的整数。");
  }
  const activeBatch = stage === "videos" && previous?.stage === stage && previous.tasks?.some((item) => item.status !== "reconciled");
  const resume = scope && previous?.stage === stage && previous.tasks.some(task => task.status !== "reconciled");
  const pending = resume ? previous.tasks.map(item => {
    const task = ledger.tasks.find(row => row.shot_id === item.shot_id);
    if (!task || !selected.has(task.shot_id)) throw new Error(`${item.id} 不在当前任务清单，先完成原计划对账。`);
    return task;
  }) : ledger.tasks.filter((task) => (!selected || selected.has(task.shot_id)) && (pendingOf(project, stage, task) ||
    (activeBatch && previous.tasks.some((item) => item.shot_id === task.shot_id && item.status === "reconciled")))).slice(0, maxShots == null ? undefined : Number(maxShots));
  function savePlan(plan) {
    if (scope) plan.episode = scope.id;
    const changed = planChanged(previous, plan);
    const unsettled = unreconciledUiTasks(previous);
    if (unsettled.some(item => changed || !plan.tasks.some(task => task.id === item.id && task.status === item.status))) {
      throw new Error("仍有界面提交尚未对账，禁止覆盖原计划或授权；请先按原计划回填。");
    }
    plan.plan_sha256 = planDigest(plan);
    if (changed) invalidateUiApproval(project, episode);
    writeJson(uiPlanFile(project, episode), plan);
    return plan;
  }
  if (!pending.length) {
    const plan = {
      version: 1,
      stage,
      canvas: {
        provider: canvas.provider,
        workspace: canvas.workspace,
        board: canvas.board,
        ui_target: canvas.uiTarget || "web",
        ...(canvas.uiTarget === "app" && canvas.app ? { app: canvas.app } : {}),
      },
      generation_source: sourceInfo,
      generation_submit: "computer-use",
      video_concurrency: stage === "videos" ? videoConcurrency : null,
      created_at: new Date().toISOString(),
      tasks: [],
    };
    return savePlan(plan);
  }
  const runtime = new CanvasRuntime({ project, skillDir });
  try {
    const target = await runtime.openCanvas();
    const { byLabel, byId } = await nodesByLabel(runtime, target);
    const tasks = pending.map((task) => {
      const label = labelOf(stage, task);
      const found = byLabel.get(label) || (task.node_id ? byId.get(task.node_id) : null);
      if (!found?.id) {
        throw new Error(
          `${label}：画布上找不到对应节点。先用配置步骤创建节点并保留（assets 加 --keep-nodes，frames 加 --keep-frame-nodes），再生成计划。`,
        );
      }
      if (task.node_id && found.id !== task.node_id) {
        throw new Error(
          `${label}：台账节点 ${task.node_id} 与画布当前节点 ${found.id} 不一致。先重新配置节点，不能按旧节点提交。`,
        );
      }
      const id = stage === "assets" ? `asset:${task.asset_type}:${task.id}` : stage === "frames" ? `frame:${task.shot_id}` : `video:${task.shot_id}`;
      const expected = expectedOutputOf(stage, task);
      if (!expected) throw new Error(`${label}：台账缺少输出路径，无法生成界面提交计划。`);
      // 视频台账里的 prompt 是最终适配后的提示词；资产/首帧的台账只存基础提示词，
      // 画布节点还可能拼接参考说明，不能拿它当界面核对依据。
      const pair = promptPairOf(task, label);
      const prior = previous?.stage === stage
        ? (previous.tasks || []).find(
            (item) =>
              item.id === id &&
              item.node_id === found.id &&
              item.expected_output === expected &&
              (item.prompt_sha256 || null) === pair.promptSha256 &&
              (item.prompt_reference_sha256 || null) === pair.promptReferenceSha256 &&
              (item.provider || null) === (task.provider || null) &&
              (item.model_id || null) === (task.model_id || null) &&
              (item.duration ?? null) === (task.duration ?? null) &&
              (item.generation_resolution || null) ===
                (task.generation_resolution || null) &&
              (item.aspect || null) === (task.aspect || null),
          )
        : null;
      return {
        id,
        ...(sourceInfo ? { source_stem: sourceStemOf(id) } : {}),
        task_id: task.id || null,
        shot_id: task.shot_id || null,
        kind: stage === "assets" ? "image" : stage === "frames" ? "image" : "video",
        ...(stage === "videos" && task.video_route ? { video_route: task.video_route } : {}),
        label,
        node_id: found.id,
        expected_output: expected,
        ...(pair.prompt
          ? {
              prompt: pair.prompt,
              prompt_sha256: pair.promptSha256,
              prompt_role: "submit",
            }
          : {}),
        ...(pair.promptReference
          ? {
              prompt_reference: pair.promptReference,
              prompt_reference_sha256: pair.promptReferenceSha256,
              prompt_reference_role: "review",
            }
          : {}),
        ...(pair.promptLanguage ? { prompt_language: pair.promptLanguage } : {}),
        provider: task.provider || null,
        model_id: task.model_id || null,
        duration: task.duration ?? null,
        gen_duration: task.gen_duration ?? null,
        generation_resolution: task.generation_resolution || null,
        master_resolution: task.master_resolution || null,
        aspect: task.aspect || null,
        reference_manifest: task.reference_manifest || null,
        reference_video_from: task.reference_video_from || null,
        depends_on: stage === "videos" ? videoUpstreamIds(task) : [],
        ...(task.pending_tail ? { pending_tail: task.pending_tail } : {}),
        ...(prior?.generation_journal_id ? { generation_journal_id: prior.generation_journal_id, attempt_no: prior.attempt_no } : {}),
        audio_reference_files: task.audio_reference_files || [],
        status: prior?.status === "reconciled" && pendingOf(project, stage, task) ? "pending_ui_submit" : prior?.status || "pending_ui_submit",
        events: prior?.events || [],
      };
    });
    const plan = {
      version: 1,
      stage,
      canvas: {
        provider: canvas.provider,
        workspace: canvas.workspace,
        board: canvas.board,
        ui_target: canvas.uiTarget || "web",
        ...(canvas.uiTarget === "app" && canvas.app ? { app: canvas.app } : {}),
      },
      generation_source: sourceInfo,
      generation_submit: "computer-use",
      video_concurrency: stage === "videos" ? videoConcurrency : null,
      created_at: new Date().toISOString(),
      tasks,
    };
    return savePlan(plan);
  } finally {
    await runtime.close();
  }
}

export function beginUiGeneration({ project, stage, budgetNote, fromUser = false, episode }) {
  const plan = readUiPlan(project, episode);
  if (!plan) throw new Error("还没有界面生成计划；先运行 ui_generation.mjs --plan。");
  assertUiScope(project, plan);
  if (stage && plan.stage !== stage) throw new Error(`当前计划属于 ${plan.stage}，与 --stage ${stage} 不一致。`);
  if (!fromUser) throw new Error("界面提交属于付费动作，必须由用户确认后加 --from-user。");
  const note = typeof budgetNote === "string" ? budgetNote.trim() : "";
  if (!note) throw new Error("--begin 需要 --budget-note，记录本轮界面提交的额度与范围。");
  const config = readJson(path.join(project, "00_producer/project.json"), {});
  if (config.budget?.paid_allowed !== true) {
    throw new Error("当前项目未授权付费；先在立项 brief 中确认 budget.paid_allowed，再重新提交计划。");
  }
  const existing = readJson(uiApprovalFile(project, episode), null);
  if (existing && uiApprovalProblems(project, plan).length === 0) {
    if (String(existing.budget_note || "") !== note) {
      const updated = { ...existing, budget_note: note, note_updated_at: new Date().toISOString() };
      writeJson(uiApprovalFile(project, episode), updated);
      return updated;
    }
    return existing;
  }
  const approval = {
    version: 1,
    stage: plan.stage,
    plan_sha256: planDigest(plan),
    task_count: plan.tasks.length,
    task_ids: plan.tasks.map((task) => task.id),
    approved: true,
    source: "user-confirmed",
    budget_note: note,
    approved_at: new Date().toISOString(),
  };
  writeJson(uiApprovalFile(project, episode), approval);
  return approval;
}

export function markUiTask({ project, id, status, note = "", evidence = "", episode }) {
  if (!UI_TASK_STATUSES.includes(status) || ["pending_ui_submit", "reconciled"].includes(status)) {
    throw new Error(`--status 只能是 submitting / submitted / succeeded / failed / unknown。`);
  }
  if (status !== "failed" && !String(evidence || "").trim()) {
    throw new Error(`--status ${status} 必须提供 --evidence <项目内截图>，证明本轮界面操作。`);
  }
  const plan = readUiPlan(project, episode);
  if (!plan) throw new Error("还没有界面生成计划；先运行 ui_generation.mjs --plan。");
  if (status === "submitting" || (plan.stage === "frames" && status === "submitted")) assertUiScope(project, plan);
  const task = (plan.tasks || []).find((item) => item.id === id || item.task_id === id || item.shot_id === id);
  if (!task) throw new Error(`计划中找不到任务 "${id}"。`);
  if (!["failed", "unknown"].includes(status)) {
    const problems = uiApprovalProblems(project, plan);
    if (problems.length) throw new Error(problems.join("\n"));
  }
  let evidenceRel = "";
  if (evidence) {
    const absolute = path.resolve(project, evidence);
    const projectRoot = fs.realpathSync(project);
    if (!absolute.startsWith(`${path.resolve(project)}${path.sep}`)) {
      throw new Error("--evidence 必须是项目目录内的相对路径。");
    }
    if (!fs.existsSync(absolute)) throw new Error(`证据文件不存在：${evidence}`);
    if (!fs.realpathSync(absolute).startsWith(`${projectRoot}${path.sep}`)) {
      throw new Error("--evidence 的真实路径必须位于项目目录内。");
    }
    evidenceRel = path.relative(project, absolute).replaceAll("\\", "/");
  }
  const isVideo = plan.stage === "videos";
  if (isVideo && ["submitting", "submitted", "succeeded"].includes(status)) {
    const blockers = unmetVideoDependencies(project, plan, task);
    if (blockers.length) throw new Error(blockers.join("\n"));
  }
  if (isVideo && status === "submitting") {
    if (!["pending_ui_submit", "failed", "unknown"].includes(task.status)) {
      throw new Error(`${task.id} 当前状态为 ${task.status}，不能重复预留提交。`);
    }
    const running = plan.tasks.filter((item) => item.id !== task.id && ["submitting", "submitted", "unknown"].includes(item.status));
    if (running.length >= (plan.video_concurrency || 2)) throw new Error("已达到本批视频并发上限，请先对账或回填。");
    const config = readJson(path.join(project, "00_producer/project.json"), {});
    const shotId = task.shot_id || task.task_id;
    const existing = readGenerationJournal(project).entries.find(
      (item) => item.shot_id === shotId && item.stage === "video" &&
        item.channel === "computer-use" && item.status === "submitting",
    );
    const entry = existing || beginGeneration(project, {
      shotId,
      stage: "video",
      nodeId: task.node_id,
      provider: task.provider || null,
      modelId: task.model_id || null,
      mode: "computer-use",
      channel: "computer-use",
      prompt: task.prompt || "",
      request: {
        prompt_sha256: task.prompt_sha256 || null,
        model: `${task.provider || "?"}/${task.model_id || "?"}`,
        expected_output: task.expected_output,
      },
      maxAttempts: maxAttemptsOf(config),
    });
    task.generation_journal_id = entry.journal_id;
    task.attempt_no = entry.attempt_no;
  } else if (isVideo && status === "submitted") {
    if (!task.generation_journal_id) {
      throw new Error(`${task.id} 尚未预留生成次数；点击生成前先执行 --mark <任务ID> --status submitting。`);
    }
    if (!["submitting", "pending_ui_submit"].includes(task.status)) {
      throw new Error(`${task.id} 当前状态为 ${task.status}，不能重复记为 submitted。`);
    }
    updateGeneration(project, task.generation_journal_id, {
      status: "accepted",
      submitted_at: new Date().toISOString(),
      note: "界面已确认提交",
    });
  } else if (isVideo && ["succeeded", "failed", "unknown"].includes(status) && task.generation_journal_id) {
    updateGeneration(project, task.generation_journal_id, {
      status: status === "unknown" ? "unknown" : status,
      ...(status === "succeeded" ? { output_file: task.expected_output } : {}),
      ...(status === "failed" ? { error: String(note || "界面生成失败") } : {}),
      note: status === "unknown" ? "界面提交结果不确定，需人工核实后再继续" : `界面结果：${status}`,
    });
  }
  task.status = status;
  task.events = Array.isArray(task.events) ? task.events : [];
  task.events.push({
    status,
    at: new Date().toISOString(),
    actor: "computer-use",
    ...(note ? { note: String(note).trim() } : {}),
    ...(evidenceRel ? { evidence: evidenceRel } : {}),
  });
  plan.updated_at = new Date().toISOString();
  plan.plan_sha256 = planDigest(plan);
  writeJson(uiPlanFile(project, episode), plan);
  return task;
}

export function approveUiVideoRetry({ project, shotId, by, note = "" }) {
  const config = readJson(path.join(project, "00_producer/project.json"), {});
  return approveExtraRetry(project, {
    shotId,
    stage: "video",
    by,
    note,
    maxAttempts: maxAttemptsOf(config),
  });
}

export function uiVideoRetryStatus(project, shotId) {
  const config = readJson(path.join(project, "00_producer/project.json"), {});
  return retryState(project, { shotId, stage: "video", maxAttempts: maxAttemptsOf(config) });
}

function collectPaths(value, output = []) {
  if (typeof value === "string") {
    if (/^[^:]+\.(png|jpe?g|webp|mp4|mov|webm|mkv)$/i.test(value)) output.push(value);
    return output;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, output);
    return output;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectPaths(item, output);
  }
  return output;
}

function existingMedia(workspace, candidates) {
  const root = path.resolve(workspace);
  for (const candidate of candidates) {
    const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(workspace, candidate);
    if (!absolute.startsWith(`${root}${path.sep}`)) continue;
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) {
      return { file: absolute, mtimeMs: fs.statSync(absolute).mtimeMs };
    }
  }
  return null;
}

async function mediaFor(runtime, target, workspace, entry) {
  const nodeId = entry.node_id;
  const kind = entry.kind === "video" ? "video" : "image";
  const status = await runtime.client
    .call("nodeTools", { nodeId, name: "node:getGenerationStatus", args: {} }, target)
    .catch(() => null);
  if (status?.status === "succeeded") {
    const candidates = collectPaths(status.outputs || {});
    const found = existingMedia(workspace, candidates);
    if (found) return { ...found, status: "succeeded" };
  }
  if (status?.status === "failed") return { file: null, status: "failed", error: status.error || "界面任务失败" };
  const node = (await allCanvasNodes(runtime, target)).find((item) => item.id === nodeId);
  if (node?.outputs) {
    const found = existingMedia(workspace, collectPaths(node.outputs));
    if (found) return { ...found, status: "succeeded" };
  }
  const dir = path.join(workspace, "assets", nodeId);
  if (fs.existsSync(dir)) {
    const ext = kind === "video" ? /\.(mp4|mov|webm|mkv)$/i : /\.(png|jpe?g|webp)$/i;
    const file = fs.readdirSync(dir).filter((name) => ext.test(name)).sort().at(-1);
    if (file) {
      const absolute = path.join(dir, file);
      return { file: absolute, mtimeMs: fs.statSync(absolute).mtimeMs, status: "succeeded" };
    }
  }
  return { file: null, status: status?.status || "pending" };
}

export async function reconcileUiGeneration({ project, stage, skillDir, episode }) {
  const plan = readUiPlan(project, episode);
  if (!plan) throw new Error("还没有界面生成计划；先运行 ui_generation.mjs --plan。");
  if (stage && plan.stage !== stage) throw new Error(`当前计划属于 ${plan.stage}，与 --stage ${stage} 不一致。`);
  const needsWork = (plan.tasks || []).some((task) => task.status !== "reconciled");
  const approval = readJson(uiApprovalFile(project, episode), {});
  const approvalProblems = needsWork ? uiApprovalProblems(project, plan) : [];
  if (approvalProblems.length) throw new Error(approvalProblems.join("\n"));
  const approvalAt = Date.parse(approval.approved_at || "");
  if (needsWork && !Number.isFinite(approvalAt)) throw new Error("界面授权记录缺少有效 approved_at，重新执行 --begin。");
  const earliestMediaAt = approvalAt - 2000;
  const ledger = readLedger(project, plan.stage);
  const runtime = new CanvasRuntime({ project, skillDir });
  const canvas = canvasConfigOf(project);
  const workspace = path.resolve(project, canvas.workspace);
  let ready = 0;
  const newlyReconciled = new Set();
  let failed = 0;
  let pending = 0;
  try {
    const target = await runtime.openCanvas();
    for (const entry of plan.tasks || []) {
      if (entry.status === "reconciled") { ready += 1; continue; }
      if (entry.status === "failed") { failed += 1; continue; }
      const submitted = (entry.events || []).some((event) => ["submitted", "succeeded"].includes(event.status));
      if (!submitted) {
        entry.reconcile_note = plan.stage === "videos"
          ? "缺少界面提交留痕；视频先运行 --mark submitting 预留预算，再提交并记录 submitted。"
          : "缺少界面提交留痕；先运行 --mark submitted 并保存截图。";
        pending += 1;
        continue;
      }
      const expected = path.resolve(project, entry.expected_output);
      if (plan.stage === "videos") {
        const blockers = unmetVideoDependencies(project, plan, entry);
        if (blockers.length) throw new Error(blockers.join("\n"));
      }
      if (!expected.startsWith(`${path.resolve(project)}${path.sep}`)) {
        entry.status = "failed";
        entry.error = "计划输出路径越出项目目录";
        failed += 1;
        continue;
      }
      const media =
        (plan.generation_source ? sourceMediaFor(project, entry) : null) ||
        (await mediaFor(runtime, target, workspace, entry));
      if (media.status === "failed") {
        entry.status = "failed";
        entry.error = media.error;
        failed += 1;
        continue;
      }
      if (!media.file) { pending += 1; continue; }
      if (Number(media.mtimeMs) < earliestMediaAt) {
        entry.reconcile_note = "找到的媒体早于本轮授权，不能作为本次界面生成结果；重新提交本节点。";
        pending += 1;
        continue;
      }
      fs.mkdirSync(path.dirname(expected), { recursive: true });
      fs.copyFileSync(media.file, expected);
      if (plan.generation_source) {
        try {
          entry.source_workspace_file = await injectSourceMedia(
            runtime,
            target,
            workspace,
            entry,
            expected,
          );
        } catch (error) {
          entry.status = "failed";
          entry.error = `生成源结果回灌 Toonflow 节点失败：${error.message}`;
          failed += 1;
          continue;
        }
      }
      entry.status = "reconciled";
      newlyReconciled.add(entry.id);
      if (entry.generation_journal_id) {
        const existing = readGenerationJournal(project).entries.find(
          (item) => item.journal_id === entry.generation_journal_id,
        );
        if (existing) {
          updateGeneration(project, entry.generation_journal_id, {
            status: "succeeded",
            output_file: entry.expected_output,
            note: "界面回填完成",
          });
        }
      }
      delete entry.reconcile_note;
      entry.file = entry.expected_output;
      ready += 1;
    }
  } finally {
    await runtime.close();
  }
  const tasks = ledger.tasks.map((task) => {
    const entry = (plan.tasks || []).find(
      (item) => (item.task_id && item.task_id === task.id) || (item.shot_id && item.shot_id === task.shot_id),
    );
    if (!entry || !newlyReconciled.has(entry.id)) return task;
    const now = new Date().toISOString();
    if (plan.stage === "assets") {
      const next = { ...task, status: "generated", file: entry.expected_output, generated_at: now, last_checked_at: now };
      if (next.asset_type === "sceneGrid" && Array.isArray(next.masters) && next.masters.length) {
        const preset = GRID_PRESETS[next.grid] || GRID_PRESETS["2x2"];
        try {
          next.cropped_cells = cropSceneGrid({
            project,
            gridFile: path.resolve(project, entry.expected_output),
            locations: next.masters,
            cols: preset.cols,
            rows: preset.rows,
          });
        } catch (error) {
          next.crop_error = error.message;
        }
      }
      return next;
    }
    if (plan.stage === "frames") {
      return {
        ...task,
        status: "frame-configured",
        frame_ready: true,
        frame_configured: true,
        frame_file: entry.expected_output,
        generated_at: now,
      };
    }
    const next = {
      ...task,
      status: "success",
      output_file: entry.expected_output,
      clip_sha256: hashFile(path.resolve(project, entry.expected_output)),
      generated_at: now,
      usable_in: task.usable_in ?? 0,
      usable_out: task.usable_out ?? Number(task.duration || 0),
    };
    // 界面提交没有走 toonflow_bridge 的成功分支；这里补记本次计划指纹，
    // 并清掉旧片段的过期标记，否则下一次 prepare 会一直把它判回过期。
    if (task.planned_fingerprint) next.clip_fingerprint = task.planned_fingerprint;
    delete next.clip_stale;
    delete next.clip_stale_reason;
    delete next.error;
    return next;
  });
  if (plan.stage === "videos" && plan.generation_source) {
    const scope = episodeScope(project, episode);
    for (const task of tasks) if (!scope || scope.ids.has(task.shot_id)) bindPendingTail(project, task, tasks);
  }
  writeLedger(project, plan.stage, ledger, tasks);
  if (plan.stage === "assets") syncAssetManifest({ project, tasks, quiet: true });
  plan.updated_at = new Date().toISOString();
  plan.plan_sha256 = planDigest(plan);
  writeJson(uiPlanFile(project, episode), plan);
  if (plan.tasks?.length && pending === 0 && failed === 0) invalidateUiApproval(project, episode);
  return { stage: plan.stage, total: (plan.tasks || []).length, ready, pending, failed };
}
