import fs from "node:fs";
import path from "node:path";
import { digest, readJson } from "./canvas-runtime.mjs";
import { canvasConfigOf, generationSourceOf } from "./canvas-provider.mjs";
import { isBlockingEntry, readGenerationJournal } from "./generation-journal.mjs";
import { videoUpstreamIds } from "./video-concurrency.mjs";

function stop(message) {
  throw Object.assign(new Error(message), { code: 2 });
}

export function taskRouter(project, config = readJson(path.join(project, "00_producer/project.json"), {})) {
  const canvas = canvasConfigOf(project);
  const source = generationSourceOf(project);
  const channels = config.channels || {};
  const routes = channels.model_routes || {};
  return (media, route, task = {}) => {
    const mixed = media === "video" && (routes.video_fl2va || routes.video_ref2va);
    const slot = mixed ? `video_${route}` : media;
    const choice = routes[slot];
    if (mixed && !choice) stop(`${task.shot_id || "镜头"} 缺少已确认的混排线路 ${slot}。`);
    const spec = (mixed ? channels[slot.replace("video_", "video_model_")] : channels[`${media}_model`]) || choice?.spec;
    if (choice?.spec && spec && choice.spec !== spec) stop(`${slot} 模型与渠道确认记录不一致。`);
    if (choice && task.provider && task.model_id && spec && spec !== `${task.provider}/${task.model_id}`) stop(`${task.shot_id} 模型与已确认线路不符。`);
    const binding = choice?.generation_source;
    const external = choice ? Boolean(binding) : source.enabled;
    if (binding && (!source.enabled || (binding.id || binding) !== source.id ||
        binding.ui_target && binding.ui_target !== source.uiTarget || binding.web_url && binding.web_url !== source.webUrl ||
        binding.app?.id && binding.app.id !== source.app?.id)) stop(`${slot} 生成源发生变化，请重新确认渠道。`);
    const submit = external || canvas.generationSubmit === "computer-use" ? "computer-use" : choice?.submit || canvas.generationSubmit;
    if (!["mcp", "computer-use"].includes(submit)) stop(`${slot} 提交方式未知。`);
    const target = submit === "mcp" ? null : external ? source.uiTarget : canvas.uiTarget;
    return { slot, spec: spec || null, source_id: external ? source.id : "canvas", submit, target,
      driver: !target ? "mcp" : target === "app" ? "computer-use" : "codex-browser" };
  };
}

export function videoPlan(project, { shots, tasks, config } = {}) {
  config ||= readJson(path.join(project, "00_producer/project.json"), {});
  tasks ||= readJson(path.join(project, "06_video/video-tasks.json"))?.tasks || [];
  const selected = shots ? new Set(String(shots).split(",").map(id => id.trim())) : null;
  const byId = new Map(tasks.map(task => [task.shot_id, task]));
  if (!tasks.length || byId.size !== tasks.length || byId.has(undefined)) stop("缺少视频任务或镜号重复，请先准备视频任务。");
  if (selected) for (const id of selected) if (!byId.has(id)) stop(`镜号 ${id} 不在视频任务台账中。`);
  const router = taskRouter(project, config);
  const needed = selected && new Set([...selected].flatMap(id => [id, ...videoUpstreamIds(byId.get(id))]));
  const blocked = new Set(readGenerationJournal(project).entries.filter(entry => entry.stage === "video" && isBlockingEntry(project, entry)).map(entry => entry.shot_id));
  const ready = new Set();
  const contracts = [];
  const seen = new Set();
  for (const task of tasks) {
    const id = task.shot_id;
    if (needed && !needed.has(id)) continue;
    const output = task.output_file || `06_video/clips/${id}.mp4`;
    const present = fs.existsSync(path.resolve(project, output));
    const done = !blocked.has(id) && task.status === "success" && !task.clip_stale && present &&
      (!task.clip_sha256 || digest(fs.readFileSync(path.resolve(project, output))) === task.clip_sha256);
    if (done) ready.add(id);
    if (selected && !selected.has(id)) { seen.add(id); continue; }
    const dependencies = videoUpstreamIds(task);
    if ([task.tail_frame_from, task.reference_video_from, task.tail_frame_from_declared].includes(id) || dependencies.some(parent => !seen.has(parent))) stop(`${id} 存在缺失、向后或循环生成依赖。`);
    seen.add(id);
    const execution = router("video", task.video_route, task);
    if (task.execution && digest(task.execution) !== digest(execution)) stop(`${id} 已确认生成源与任务合同不一致，先重新准备任务。`);
    const state = blocked.has(id) ? "reconcile" : done ? "complete" : present || task.clip_stale ? "repair" :
      dependencies.some(parent => !ready.has(parent)) ? "waiting" : "ready";
    contracts.push({ shot_id: id, route: task.video_route, execution, depends_on: dependencies, state,
      adapter: task.prompt_adapter, language: task.prompt_language?.mode, aspect: config.aspect,
      resolution: task.generation_resolution, duration: task.gen_duration ?? task.duration,
      prompt_sha256: task.prompt ? digest(task.prompt) : null, references_sha256: digest(task.reference_manifest || {}) });
  }
  return contracts;
}

export function dispatchWave(contracts, { paid = false, maxShots } = {}) {
  const pending = contracts.filter(item => item.state !== "complete");
  const blocked = pending.filter(item => ["repair", "reconcile"].includes(item.state));
  if (blocked.length) stop(`请先对账或处理返工：${blocked.map(item => `${item.shot_id}:${item.state}`).join("、")}`);
  const ready = pending.filter(item => item.state === "ready");
  const first = ready.find(item => item.execution.submit === (paid ? "mcp" : "computer-use")) || ready[0];
  if (!first) stop(pending.length ? "没有可提交镜头，先完成上游依赖。" : "没有待生成的镜头，请核对输入与验收记录。");
  const { submit, source_id } = first.execution;
  const group = new Set();
  for (const item of pending) {
    if (item.execution.submit !== submit || item.execution.source_id !== source_id) continue;
    if (item.state === "ready" || item.depends_on.every(id => group.has(id))) group.add(item.shot_id);
    if (maxShots && group.size >= Number(maxShots)) break;
  }
  return { submit, source_id, shots: [...group] };
}
