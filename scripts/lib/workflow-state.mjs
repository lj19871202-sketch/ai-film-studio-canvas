import fs from "node:fs";
import path from "node:path";
import { digest, readJson } from "./canvas-runtime.mjs";
import { creationGateProblems } from "./creation-gates.mjs";
import { channelGate, storyboardContractProblems } from "./channel-gate.mjs";
import { outputSpecProblems } from "./output-spec.mjs";
import { styleGateProblems } from "./style-gate.mjs";
import { adaptationGateProblems } from "./adaptation-gate.mjs";
import { directingGateProblems } from "./directing-gates.mjs";
import { canvasBoardState } from "./canvas-board.mjs";
import { referenceProblems } from "./shot-quality.mjs";
import { contentAcceptanceProblems } from "./content-acceptance.mjs";
import { findFrameFile } from "./timeline.mjs";
import { sampleGateProblems } from "./route-b-sample.mjs";

export const WORKFLOW_VERSION = 1;
export const WORKFLOW_STAGES = [
  ["intake", "立项与改编选择", true],
  ["spec", "画幅与分辨率选择", true],
  ["channels", "制作路线与模型选择", true],
  ["style", "导演风格选择", true],
  ["script", "剧本与结构检查", false],
  ["storyboard", "分镜与连续性检查", false],
  ["canvas", "创作发布到单画布", false],
  ["assets", "资产配置与人工验收", true],
  ["frames", "首帧配置与人工验收", true],
  ["videos", "逐镜视频任务", false],
  ["render", "主片渲染与技术质检", false],
  ["review", "七项内容人工验收", true],
  ["publish", "发布包与衍生交付", false],
].map(([id, label, manual], index) => ({ id, label, manual, order: index + 1 }));

const ids = WORKFLOW_STAGES.map((stage) => stage.id);
const file = (project, relative) => path.join(project, relative);
const configOf = (project) => readJson(file(project, "00_producer/project.json"), {});
const boardOf = (project) => readJson(file(project, "04_storyboard/storyboard.json"), {});
const shotsOf = (project) => {
  const board = boardOf(project);
  return (Array.isArray(board) ? board : board.shots) || [];
};
const hashFile = (project, relative) => {
  const absolute = file(project, relative);
  return fs.existsSync(absolute) && fs.statSync(absolute).isFile()
    ? digest(fs.readFileSync(absolute))
    : null;
};
const frameEvidence = (project) => Object.fromEntries(shotsOf(project).map((shot, index) => {
  const id = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  const frame = findFrameFile(project, id);
  return [id, frame ? { file: frame.relative, sha256: hashFile(project, frame.relative) } : null];
}));

export function stageInputs(project, id) {
  const config = configOf(project);
  const base = {
    intake: ["00_producer/project.json", "00_producer/adaptation-choice.json"],
    spec: ["00_producer/project.json"],
    channels: ["00_producer/project.json", "00_producer/channel-plan.json"],
    style: ["00_producer/project.json", "03_direction/visual-bible.json", "03_direction/style-choice.json"],
    script: ["00_producer/project.json", "01_story/structure.json", "01_story/structure-check.json", "02_script/script.json", "02_script/dialogue-fidelity.json"],
    storyboard: ["00_producer/project.json", "02_script/script.json", "03_direction/visual-bible.json", "03_direction/style-choice.json", "04_storyboard/storyboard.json", "04_storyboard/shot-prompt-plan.json", "04_storyboard/continuity-plan.json"],
    canvas: ["01_story", "02_script/script.json", "03_direction", "04_storyboard/storyboard.json", "04_storyboard/.canvas-sync.json"],
    assets: ["04_storyboard/storyboard.json", "05_assets/asset-manifest.json", "05_assets/asset-tasks.json", "08_records/reference-audit.json"],
    frames: ["04_storyboard/storyboard.json", "04_storyboard/must-hit.json"],
    videos: ["00_producer/project.json", "04_storyboard/storyboard.json", "06_video/video-tasks.json", "06_edit/timeline.json", "06_edit/b-route-sample.json"],
    render: ["00_producer/project.json", "04_storyboard/storyboard.json", "06_video", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json"],
    review: ["04_storyboard/storyboard.json", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json", "07_delivery/content-acceptance.json"],
    publish: ["00_producer/project.json", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json", "07_delivery/content-acceptance.json", "07_delivery/publish-kit.md"],
  }[id] || [];
  if (id === "frames") return [...base, ...Object.values(frameEvidence(project)).filter(Boolean).map((item) => item.file)];
  if (id === "assets") return [...base, ...(config.channels?.route === "C" ? [] : ["05_assets/master", "05_assets/assets"])];
  return base;
}

export function stageFingerprint(project, id) {
  const approvalFile = { assets: "00_producer/asset-approval.json", frames: "04_storyboard/frame-approval.json", review: "07_delivery/content-acceptance.json" }[id];
  return digest(stageInputs(project, id).filter((relative) => relative !== approvalFile).map((relative) => [relative, hashFile(project, relative)]));
}

function dependencyFingerprint(project, id, state = null) {
  const index = ids.indexOf(id);
  const previous = index > 0 ? ids[index - 1] : null;
  const passed = previous ? state?.stages?.[previous] : null;
  const dependencies = previous ? [stageFingerprint(project, previous), passed?.finished_at || null, passed?.approval?.confirmed_at || null] : [];
  return digest(dependencies);
}

export function stageProblems(project, id, { approval = false } = {}) {
  const config = configOf(project);
  const board = boardOf(project);
  const shots = shotsOf(project);
  const route = String(config.channels?.route || "").toUpperCase();
  if (id === "intake") {
    const problems = [];
    if (!["confirmed", "assumed"].includes(config.brief_status)) problems.push("创作九项、时长/集数尚未确认。");
    if (!config.field_sources || Object.values(config.field_sources).some((source) => source === "pending") || config.episodes_source === "pending") problems.push("立项字段仍有 pending，不能当作已选择。");
    return [...problems, ...adaptationGateProblems(project, config)];
  }
  if (id === "spec") {
    const problems = outputSpecProblems(config);
    if (config.output_spec_status !== "confirmed") problems.push("规格状态不是 confirmed；比例与分辨率必须分两次选择。");
    for (const key of ["ratio", "resolution"]) if (!["user", "assumed", "legacy"].includes(config.field_sources?.[key])) problems.push(`${key} 缺少人工选择来源。`);
    return problems;
  }
  if (id === "channels") {
    const gate = channelGate(project);
    return gate.confirmed ? gate.missing : ["路线或模型尚未由用户确认。", ...gate.missing];
  }
  if (id === "style") return styleGateProblems(project);
  if (id === "script") {
    const problems = creationGateProblems(project, config).problems.filter((problem) => !problem.includes("分镜"));
    if (!fs.existsSync(file(project, "02_script/script.json"))) problems.push("缺少当前剧本 script.json。");
    return problems;
  }
  if (id === "storyboard") {
    if (!shots.length) return ["当前分镜没有镜头。"];
    return [
      ...creationGateProblems(project, config).problems,
      ...storyboardContractProblems(board, config, project),
      ...directingGateProblems(project, shots).problems,
    ];
  }
  if (id === "canvas") {
    try {
      const state = canvasBoardState(project);
      if (!state.manifest) return ["尚无本次画布发布记录。"];
      if (state.localChanged || state.dirty.length || state.missing.length || state.uncovered.length) return ["画布与当前分镜不一致，必须重新发布或回写。"];
      return [];
    } catch (error) { return [error.message]; }
  }
  if (id === "assets") {
    if (route === "C") return [];
    if (!readJson(file(project, "05_assets/asset-tasks.json"))) return ["缺少本阶段资产任务执行记录。"];
    const problems = referenceProblems(project, shots);
    if (approval) {
      const record = readJson(file(project, "00_producer/asset-approval.json"));
      if (record?.subject_sha256 !== stageFingerprint(project, id) || !String(record.note || "").trim() || !record.confirmed_at) problems.push("缺少绑定当前资产、带说明的人工通过记录。");
    }
    return problems;
  }
  if (id === "frames") {
    if (route === "C") return [];
    const evidence = frameEvidence(project);
    const problems = Object.entries(evidence).filter(([, value]) => !value).map(([shot]) => `${shot}：缺少首帧。`);
    const mustHit = readJson(file(project, "04_storyboard/must-hit.json"));
    const rows = new Map((mustHit?.shots || []).map((row) => [String(row.shot_id), row]));
    for (const [shot, current] of Object.entries(evidence)) {
      const row = rows.get(shot);
      if (!row || row.visual_file !== current?.file || row.visual_sha256 !== current?.sha256) problems.push(`${shot}：缺少绑定当前首帧的验收记录。`);
      else if (["pending", "fail"].includes(row.status)) problems.push(`${shot}：首帧验收状态为 ${row.status}。`);
    }
    if (approval) {
      const record = readJson(file(project, "04_storyboard/frame-approval.json"));
      if (record?.subject_sha256 !== digest(evidence) || !String(record.note || "").trim() || !record.confirmed_at) problems.push("缺少覆盖当前全部首帧、带说明的人工通过记录。");
    }
    return problems;
  }
  if (id === "videos") {
    if (route === "C") return shots.filter((shot) => !fs.existsSync(file(project, `06_video/clips/${shot.shot_id}.mp4`))).map((shot) => `${shot.shot_id}：缺少用户实拍片段。`);
    if (route === "B") {
      const timeline = readJson(file(project, "06_edit/timeline.json"));
      return timeline ? sampleGateProblems(project, timeline) : ["路线 B 缺少时间线与样张验收，不能进入正式渲染。"];
    }
    const tasks = readJson(file(project, "06_video/video-tasks.json"))?.tasks || [];
    const rows = new Map(tasks.map((task) => [String(task.shot_id), task]));
    return shots.flatMap((shot) => {
      const task = rows.get(String(shot.shot_id));
      const output = task?.output_file || `06_video/clips/${shot.shot_id}.mp4`;
      if (!task) return [`${shot.shot_id}：未进入本阶段视频任务台账。`];
      if (task.status !== "success" || task.clip_stale || !fs.existsSync(file(project, output))) return [`${shot.shot_id}：视频任务未成功或输入已过期。`];
      return [];
    });
  }
  if (id === "render") {
    const problems = ["06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json"].filter((relative) => !fs.existsSync(file(project, relative))).map((relative) => `缺少本次渲染产物 ${relative}。`);
    const qc = readJson(file(project, "07_delivery/qc-report.json"), {});
    if (qc.passed === false || qc.status === "failed") problems.push("技术 QC 未通过。");
    return problems;
  }
  if (id === "review") return contentAcceptanceProblems(project, {
    film: "07_delivery/film.mp4", timeline: "06_edit/timeline.json", qc: "07_delivery/qc-report.json",
  });
  if (id === "publish") return ["07_delivery/publish-kit.md"].filter((relative) => !fs.existsSync(file(project, relative))).map((relative) => `缺少本阶段发布记录 ${relative}。`);
  return [`未知阶段 ${id}。`];
}

export function recordFrameApproval(project, note) {
  const problems = stageProblems(project, "frames").filter((problem) => !problem.includes("覆盖当前全部首帧"));
  if (problems.length) throw Object.assign(new Error(problems.join("\n")), { code: 2 });
  if (!String(note || "").trim()) throw Object.assign(new Error("首帧人工验收必须填写 --note。"), { code: 2 });
  const record = { version: 1, stage: "frames", result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: digest(frameEvidence(project)), shots: frameEvidence(project) };
  fs.writeFileSync(file(project, "04_storyboard/frame-approval.json"), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

function recordAssetApproval(project, note) {
  const problems = stageProblems(project, "assets");
  if (problems.length) throw Object.assign(new Error(problems.join("\n")), { code: 2 });
  if (!String(note || "").trim()) throw Object.assign(new Error("资产人工验收必须填写 --note。"), { code: 2 });
  const record = { version: 1, stage: "assets", result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: stageFingerprint(project, "assets") };
  fs.writeFileSync(file(project, "00_producer/asset-approval.json"), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export class WorkflowState {
  constructor(project, stateFile = null, { readOnly = false } = {}) {
    this.project = path.resolve(project);
    this.stateFile = stateFile || file(this.project, "00_producer/canvas-workflow.json");
    const old = readJson(this.stateFile, null);
    this.state = old?.version === WORKFLOW_VERSION && old.stages ? old : { version: WORKFLOW_VERSION, stages: {}, events: [] };
    this.state.events ||= [];
    for (const [id, stage] of Object.entries(this.state.stages)) {
      if (readOnly || stage.status !== "running") continue;
      stage.status = "failed";
      stage.error = "上次执行中断，未完成本阶段；请重跑。";
      this.event(id, "interrupted", { error: stage.error });
      this.save();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const temp = `${this.stateFile}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`);
    fs.renameSync(temp, this.stateFile);
  }

  inspect() {
    let blockedBy = null;
    const stages = {};
    for (const definition of WORKFLOW_STAGES) {
      const previous = this.state.stages[definition.id];
      const fingerprint = digest([stageFingerprint(this.project, definition.id), dependencyFingerprint(this.project, definition.id, this.state)]);
      let status = previous?.status || "pending";
      let reason = null;
      if (blockedBy) { status = "blocked"; reason = `前置阶段 ${blockedBy} 未通过。`; }
      else if (status === "passed" && previous.input_sha256 !== fingerprint) { status = "stale"; reason = "本阶段输入或已验收对象发生变化。"; }
      else if (status === "passed" && (!previous.finished_at || (definition.manual && !previous.approval?.note))) { status = "stale"; reason = "缺少本阶段执行完成或独立人工通过留痕。"; }
      else if (["running", "failed", "awaiting_approval", "stale"].includes(status)) reason = previous.error || previous.reason || "本阶段尚未通过。";
      if (["stale", "failed", "awaiting_approval", "pending"].includes(status)) blockedBy = definition.id;
      stages[definition.id] = { ...definition, ...previous, status, reason, current_input_sha256: fingerprint };
    }
    return { version: WORKFLOW_VERSION, stages, next: WORKFLOW_STAGES.find((stage) => stages[stage.id].status !== "passed")?.id || null };
  }

  assertReady(id) {
    if (!ids.includes(id)) throw Object.assign(new Error(`未知阶段 ${id}；可选 ${ids.join(", ")}`), { code: 1 });
    const current = this.inspect().stages[id];
    if (current.status === "blocked") throw Object.assign(new Error(`${id} 不能执行：${current.reason}`), { code: 2 });
    return current;
  }

  event(stage, type, detail = {}) {
    this.state.events.push({ stage, type, at: new Date().toISOString(), ...detail });
    this.state.events = this.state.events.slice(-500);
  }

  start(id) {
    const current = this.assertReady(id);
    this.state.stages[id] = { status: "running", input_sha256: current.current_input_sha256, started_at: new Date().toISOString() };
    this.event(id, "started");
    this.save();
    return true;
  }

  finish(id, result, details = {}) {
    const current = this.state.stages[id];
    if (current?.status !== "running") throw new Error(`${id} 没有本阶段执行记录，不能登记结果。`);
    const status = result === "passed" ? "passed" : result === "awaiting_approval" ? "awaiting_approval" : "failed";
    this.state.stages[id] = { ...current, status, finished_at: new Date().toISOString(), ...details };
    this.event(id, status, details);
    this.save();
  }

  approve(id, note) {
    const current = this.assertReady(id);
    const definition = WORKFLOW_STAGES.find((stage) => stage.id === id);
    if (!definition.manual) throw Object.assign(new Error(`${id} 不是人工确认阶段。`), { code: 2 });
    if (!String(note || "").trim()) throw Object.assign(new Error(`${definition.label}必须填写 --note，记录人工依据。`), { code: 2 });
    if (current.status !== "awaiting_approval") throw Object.assign(new Error(`${id} 尚未执行并生成本阶段待确认记录，不能直接登记通过。`), { code: 2 });
    if (id === "assets") recordAssetApproval(this.project, note);
    const problems = stageProblems(this.project, id, { approval: true });
    if (problems.length) throw Object.assign(new Error(problems.join("\n")), { code: 2 });
    this.state.stages[id].status = "running";
    const evidence = { result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: stageFingerprint(this.project, id) };
    this.finish(id, "passed", { approval: evidence });
    return evidence;
  }
}
