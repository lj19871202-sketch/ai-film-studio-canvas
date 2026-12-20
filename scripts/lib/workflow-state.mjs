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
import { frameSamples } from "./frame-sampling.mjs";
import { findFrameFile } from "./timeline.mjs";
import { sampleGateProblems } from "./route-b-sample.mjs";
import { deliveryPlanOf } from "./delivery-plan.mjs";
import { rightsGateProblems } from "./rights-gate.mjs";
import { canvasSelectionProblems } from "./canvas-registry.mjs";
import { readMediaReviews } from "./media-review.mjs";
import { archiveAssetVersion } from "./asset-manifest.mjs";
import { taskRouter } from "./task-plan.mjs";
import { activeJobConflict, isProcessAlive, listJobs } from "./job.mjs";
import { generationProblems } from "./generation-journal.mjs";
import { audioReadiness, voiceAcceptanceProblems } from "./audio-readiness.mjs";
import { episodeScope, seriesScopes } from "./episode-scope.mjs";
import { normalizeMustHit } from "./shot-contract.mjs";
import { audioSourceProblems, mixInputs } from "./audio-sources.mjs";
import { qualityGateProblems } from "./quality-gate.mjs";
import { audioQcProblems } from "./audio-qc.mjs";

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
  ["publish", "发布包与衍生交付", true],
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
  if (!fs.existsSync(absolute)) return null;
  if (fs.statSync(absolute).isFile()) return digest(fs.readFileSync(absolute));
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const item = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(item);
      else if (entry.isFile()) files.push(item);
    }
  };
  walk(absolute);
  return digest(files.sort().map((item) => [path.relative(absolute, item).replaceAll("\\", "/"), digest(fs.readFileSync(item))]));
};
const normalizedDecisionConfig = (value) => {
  const config = structuredClone(value || {});
  delete config.updated_at;
  delete config.auto_profile?.detected_at;
  delete config.budget?.used;
  delete config.budget?.note;
  delete config.channels?.checked_at;
  delete config.channels?.connection_error;
  delete config.channels?.workspace;
  delete config.channels?.canvas;
  delete config.channels?.plan_file;
  delete config.channels?.route_selection?.decided_at;
  delete config.channels?.model_selection?.decided_at;
  delete config.production_profile?.generatedAt;
  delete config.directing_gates?.enabled_at;
  return config;
};
const decisionConfigOf = (project) => normalizedDecisionConfig(configOf(project));
const decisionHash = (project) => digest(decisionConfigOf(project));
const decisionSnapshotOf = (project) => {
  const config = structuredClone(configOf(project));
  delete config.budget?.used;
  delete config.budget?.note;
  return config;
};

// 人工阶段的审批只应绑定本阶段真正决定的字段。整份 project.json 会被后续阶段
// 持续回写（规格、渠道、生产线），按整份摘要钉住会让审批后的创作输入改动也不失效。
const DECISION_FIELDS = {
  intake: [
    "title",
    "format",
    "source",
    "platform",
    "platform_profile",
    "language",
    "episodes",
    "episodes_source",
    "target_duration",
    "duration_scope",
    "series",
    "mode",
    "brief_status",
    "input_mode",
    "field_sources",
    "audience",
    "genre",
    "emotional_promise",
    "protagonist",
    "reference_status",
    "reference_images",
    "budget",
    "content_boundaries",
    "rights",
  ],
  spec: ["aspect", "resolution", "width", "height", "fps", "output_spec_status"],
  channels: ["channel_status", "channels", "prompt_spec_policy", "model_source", "segment_link_mode", "production_profile"],
  style: [
    "visual_style",
    "dialogue_style",
    "subtitle",
    "text_strategy",
    "character_board",
    "character_board_note",
    "storyboard_rules",
    "directing_gates",
  ],
};

function briefFields(config) {
  return Object.fromEntries(Object.entries(config.field_sources || {}).filter(([key]) => !["ratio", "resolution"].includes(key)));
}

function briefStatus(config) {
  const fields = Object.values(briefFields(config));
  const pendingSpec = [config.field_sources?.ratio, config.field_sources?.resolution].includes("pending");
  return config.brief_status === "pending" && pendingSpec && fields.length && !fields.includes("pending") && config.episodes_source !== "pending"
    ? "confirmed" : config.brief_status;
}

function decisionScopeOf(id, config) {
  const fields = DECISION_FIELDS[id];
  if (!fields) return digest(config);
  const picked = {};
  for (const key of fields) if (Object.hasOwn(config, key)) picked[key] = config[key];
  if (id === "intake") {
    picked.field_sources = briefFields(config);
    picked.brief_status = ["assumed", "confirmed"].includes(briefStatus(config)) ? "complete" : config.brief_status;
  }
  if (id === "spec") {
    const sources = config.field_sources || {};
    picked.field_sources = Object.fromEntries(["ratio", "resolution"].filter((key) => Object.hasOwn(sources, key)).map((key) => [key, sources[key]]));
  }
  return digest(picked);
}

// 旧审批没有 decision_snapshot 时无法判断改动是否属于本阶段，保留原有整份钉住，
// 避免升级技能后把仍在进行的项目一次性判为失效；新审批都有快照，按字段作用域比较。
function decisionScopeUnchanged(id, project, priorApproval) {
  const snapshot = priorApproval?.decision_snapshot;
  if (!snapshot || typeof snapshot !== "object") return true;
  return decisionScopeOf(id, normalizedDecisionConfig(configOf(project))) === decisionScopeOf(id, normalizedDecisionConfig(snapshot));
}
const clipFile = (project, shotId) => ["mp4", "mov", "webm", "mkv"].map((ext) => `06_video/clips/${shotId}.${ext}`).find((relative) => fs.existsSync(file(project, relative))) || null;
const footageFile = (project, shot) => {
  const declared = shot?.source || shot?.frame || shot?.video;
  if (typeof declared === "string" && declared.trim()) {
    const resolved = path.resolve(project, declared);
    if (fs.existsSync(resolved)) return path.relative(project, resolved).replaceAll("\\", "/");
  }
  return clipFile(project, shot?.shot_id);
};
const assetEvidence = (project) => {
  const manifest = readJson(file(project, "05_assets/asset-manifest.json"), {});
  const evidence = [];
  for (const [kind, items] of Object.entries(manifest)) {
    if (typeof items === "string") evidence.push({ id: kind, file: items, sha256: hashFile(project, items) });
    if (!Array.isArray(items)) continue;
    for (const item of items) for (const [slot, value] of Object.entries(item || {})) {
      if (typeof value !== "string" || !/^05_assets\//.test(value)) continue;
      evidence.push({ id: `${kind}:${item.id || item.name || "unknown"}:${slot}`, file: value, sha256: hashFile(project, value) });
    }
  }
  return evidence;
};
function assetEvidenceMatches(current, recorded) {
  const saved = new Map(
    (Array.isArray(recorded) ? recorded : [])
      .map((item) => [`${item?.id || ""}\u0000${item?.file || ""}`, item?.sha256 || null]),
  );
  return current.length === saved.size && current.every((item) =>
    saved.get(`${item.id}\u0000${item.file}`) === item.sha256
  );
}
export function deliveryUnits(project, scope = null) {
  if (scope) return [episodeUnit(scope.id)];
  const config = configOf(project);
  const plan = deliveryPlanOf({ config, shots: shotsOf(project) });
  if (plan.error) return [];
  if (!plan.per_episode) return [{ id: "main", film: "07_delivery/film.mp4", timeline: "06_edit/timeline.json", qc: "07_delivery/qc-report.json", acceptance: "07_delivery/content-acceptance.json", audio_qc: "07_delivery/audio-qc.json", kit: "07_delivery/publish-kit.md" }];
  const episodes = [...new Set(shotsOf(project).map((shot) => Number(shot.episode_id ?? 1)))].sort((a, b) => a - b);
  return episodes.map(episode => episodeUnit(`E${String(episode).padStart(2, "0")}`));
}
function episodeUnit(id) {
  return { id, film: `07_delivery/${id}.mp4`, timeline: `06_edit/timeline-${id}.json`, qc: `07_delivery/episodes/${id}/qc-report.json`, acceptance: `07_delivery/episodes/${id}/content-acceptance.json`, audio_qc: `07_delivery/episodes/${id}/audio-qc.json`, kit: `07_delivery/episodes/${id}/publish-kit.md` };
}
const frameLocations = (project, scope) => Object.fromEntries((scope?.shots || shotsOf(project)).map((shot, index) => {
  const id = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  if (scope?.relays.has(id)) return [id, { relay: scope.relays.get(id) }];
  const frame = findFrameFile(project, id);
  return [id, frame ? { file: frame.relative } : null];
}));
const frameEvidence = (project, scope) => Object.fromEntries(
  Object.entries(frameLocations(project, scope)).map(([id, value]) => [
    id,
    value?.file ? { ...value, sha256: hashFile(project, value.file) } : value,
  ]),
);
const frameEvidenceDigest = (project, evidence) => digest({
  board: hashFile(project, "04_storyboard/storyboard.json"),
  tasks: hashFile(project, "05_assets/frame-tasks.json"),
  shots: evidence,
});

function frameTaskProblems(project, evidence) {
  const problems = [];
  const frameTasks = new Map(
    (readJson(file(project, "05_assets/frame-tasks.json"), { tasks: [] }).tasks || [])
      .filter((task) => task?.shot_id)
      .map((task) => [String(task.shot_id), task]),
  );
  for (const [shot, current] of Object.entries(evidence)) {
    if (!current || current.relay) continue;
    const task = frameTasks.get(shot);
    if (!task) {
      problems.push(`${shot}：缺少首帧任务记录，不能用旧图代替本阶段完成。`);
      continue;
    }
    if (task.frame_ready !== true) {
      problems.push(`${shot}：首帧任务未就绪，不能进入人工验收。`);
      continue;
    }
    const taskFrame = String(task.frame_file || "").replaceAll("\\", "/");
    if (!taskFrame || taskFrame !== current.file) {
      problems.push(`${shot}：首帧任务记录的文件与当前首帧不一致。`);
    }
  }
  return problems;
}

export function stageInputs(project, id) {
  const config = configOf(project);
  const base = {
    intake: ["00_producer/project.json", "00_producer/adaptation-choice.json"],
    spec: ["00_producer/project.json"],
    channels: ["00_producer/project.json", "00_producer/channel-plan.json"],
    style: ["00_producer/project.json", "03_direction/visual-bible.json", "03_direction/style-choice.json"],
    script: ["00_producer/project.json", "01_story/structure.json", "01_story/structure-check.json", "02_script/script.json", "02_script/dialogue-fidelity.json"],
    storyboard: ["00_producer/project.json", "02_script/script.json", "03_direction/visual-bible.json", "03_direction/style-choice.json", "04_storyboard/storyboard.json", "04_storyboard/shot-prompt-plan.json", "04_storyboard/continuity-plan.json", "04_storyboard/storyboard-refinement.json", "04_storyboard/storyboard-refinement.applied.json"],
    canvas: ["00_producer/canvas-selection.json", "01_story", "02_script/script.json", "03_direction", "04_storyboard/storyboard.json", "04_storyboard/.canvas-sync.json"],
    assets: ["04_storyboard/storyboard.json", "05_assets/asset-manifest.json", "05_assets/asset-tasks.json", "08_records/reference-audit.json"],
    frames: ["04_storyboard/storyboard.json", "04_storyboard/must-hit.json"],
    videos: ["00_producer/project.json", "04_storyboard/storyboard.json", "06_video/video-tasks.json", "06_video/clips", "06_edit/b-route-sample.json"],
    render: ["00_producer/project.json", "04_storyboard/storyboard.json", "06_video", "05_audio", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json"],
    review: ["04_storyboard/storyboard.json", "05_audio", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json", "07_delivery/content-acceptance.json"],
    publish: ["00_producer/project.json", "05_audio", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json", "07_delivery/content-acceptance.json", "07_delivery/publish-kit.md"],
  }[id] || [];
  if (id === "frames") return [...base, ...Object.values(frameLocations(project)).filter(Boolean).map((item) => item.file)];
  if (id === "assets") return [...base, ...(config.channels?.route === "C" ? [] : ["05_assets/master", "05_assets/assets"])];
  if (id === "videos" && config.channels?.route === "C") {
    return [...base, ...shotsOf(project).map((shot) => footageFile(project, shot)).filter(Boolean)];
  }
  if (["render", "review", "publish"].includes(id)) return [...base, ...deliveryUnits(project).flatMap((unit) => [unit.film, unit.timeline, unit.qc, ...(id === "review" ? [unit.audio_qc] : []), ...(["review", "publish"].includes(id) ? [unit.acceptance] : []), ...(id === "publish" ? [unit.audio_qc, unit.kit, path.posix.join(path.posix.dirname(unit.kit), "cover.jpg")] : [])])];
  return base;
}

const REVIEW_ACCEPTANCE = /(^|\/)(content-acceptance|audio-qc)\.json$/;

export function stageFingerprint(project, id, { pendingReviewAcceptance = false } = {}) {
  // 内容验收文件在 review 待验收期间是输出，不能作为输入；通过后必须重新成为
  // 输入证据，否则七项验收被篡改后阶段仍会保持 passed。
  const approvalFile = { assets: "00_producer/asset-approval.json", frames: "04_storyboard/frame-approval.json" }[id] || null;
  const inputs = stageInputs(project, id).filter((relative) =>
    relative !== approvalFile &&
    relative !== "00_producer/channel-plan.json" &&
    !(pendingReviewAcceptance && id === "review" && REVIEW_ACCEPTANCE.test(relative)),
  );
  return digest(inputs.map((relative) => [relative, relative === "00_producer/project.json" ? decisionHash(project) : hashFile(project, relative)]));
}

function compatibleInputFingerprint(project, id, previous, state, { pendingReviewAcceptance = false, subjects } = {}) {
  const subject = stageFingerprint(project, id, { pendingReviewAcceptance });
  if (!pendingReviewAcceptance) subjects?.set(id, subject);
  const upstream = dependencyFingerprint(project, id, state, subjects);
  const current = digest([subject, upstream]);
  if (previous?.input_sha256 === current) return current;
  const priorApproval = previous?.approval;
  const priorFingerprint = ["intake", "spec", "channels", "style"].includes(id) && priorApproval?.note
    ? digest(stageInputs(project, id).filter((relative) => relative !== "00_producer/channel-plan.json").map((relative) => [relative, relative === "00_producer/project.json"
      ? decisionScopeUnchanged(id, project, priorApproval) ? priorApproval.decision_sha256 || decisionHash(project) : decisionHash(project)
      : hashFile(project, relative)]))
    : null;
  const previousIndex = ids.indexOf(id) - 1;
  const previousStage = previousIndex >= 0 ? state.stages[ids[previousIndex]] : null;
  const previousApproval = previousStage?.approval;
  const previousId = ids[previousIndex];
  const dependency = previousStage?.status === "passed" && previousApproval?.subject_sha256 && ["intake", "spec", "channels", "style"].includes(previousId)
    ? digest([previousApproval.subject_sha256, previousStage.finished_at || null, previousApproval.confirmed_at || null])
    : upstream;
  return digest([priorFingerprint || subject, dependency]);
}

function dependencyFingerprint(project, id, state = null, subjects = null) {
  if (id === "render" && state?.episodes) return digest(Object.entries(state.episodes).map(([episode, stages]) =>
    [episode, stages.videos?.input_sha256, stages.videos?.finished_at]));
  const index = ids.indexOf(id);
  const previous = index > 0 ? ids[index - 1] : null;
  const passed = previous ? state?.stages?.[previous] : null;
  const dependencies = previous ? [subjects?.get(previous) || stageFingerprint(project, previous), passed?.finished_at || null, passed?.approval?.confirmed_at || null] : [];
  return digest(dependencies);
}

export function stageProblems(project, id, { approval = false, approving = false, scope = null, pendingMarks = false } = {}) {
  const config = configOf(project);
  const board = boardOf(project);
  const shots = scope?.shots || shotsOf(project);
  const route = String(config.channels?.route || "").toUpperCase();
  if (["videos", "render", "review", "publish"].includes(id)) {
    const plan = deliveryPlanOf({ config, shots, episode: scope?.id });
    if (plan.error) return [plan.error];
  }
  if (id === "intake") {
    const problems = [];
    if (!["confirmed", "assumed"].includes(briefStatus(config))) problems.push("创作九项、时长/集数尚未确认。");
    if (!config.field_sources || Object.values(briefFields(config)).includes("pending") || config.episodes_source === "pending") problems.push("立项字段仍有 pending，不能当作已选择。");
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
      ...rightsGateProblems(project),
    ];
  }
  if (id === "canvas") {
    const selection = canvasSelectionProblems(project);
    if (selection.length) return selection;
    try {
      const state = canvasBoardState(project);
      if (!state.manifest) return ["尚无本次画布发布记录。"];
      if (state.localChanged || state.dirty.length || state.missing.length || state.uncovered.length) return ["画布与当前分镜不一致，必须重新发布或回写。"];
      return [];
    } catch (error) { return [error.message]; }
  }
  if (id === "assets") {
    const rights = rightsGateProblems(project);
    if (route === "C") {
      const reviewProblems = [];
      if (approving || approval) {
        const reviews = readMediaReviews(project, { prefix: "05_assets" });
        if (!reviews.items.length) {
          reviewProblems.push("缺少资产看图登记：先用 review_media.mjs 登记本次实拍素材或素材联系表审查。");
        }
        reviewProblems.push(...reviews.problems);
      }
      if (!approval) return [...rights, ...reviewProblems];
      const record = readJson(file(project, "00_producer/asset-approval.json"));
      const problems = record?.subject_sha256 === stageFingerprint(project, id) && String(record.note || "").trim() && record.confirmed_at ? [] : ["缺少用户实拍素材来源与授权的人工确认。"];
      return [...rights, ...reviewProblems, ...problems];
    }
    const assetTasks = readJson(file(project, "05_assets/asset-tasks.json"));
    if (!assetTasks) return ["缺少本阶段资产任务执行记录。"];
    if (!readJson(file(project, "05_assets/asset-manifest.json"))) return ["缺少资产清单，不能以免检方式通过资产验收。"];
    const currentAssets = assetEvidence(project);
    if (currentAssets.some((item) => !item.sha256)) return ["资产清单引用的文件缺失，不能通过资产验收。"];
    const problems = referenceProblems(project, shots);
    const unresolvedTasks = (Array.isArray(assetTasks.tasks) ? assetTasks.tasks : [])
      .filter((task) => !["exists", "generated", "skipped"].includes(task?.status));
    if (unresolvedTasks.length) {
      problems.push(
        `资产任务未完成：${unresolvedTasks
          .map((task) => `${task.id || task.asset_type || "unknown"}(${task.status || "无状态"})`)
          .join("、")}。`,
      );
    }
    if (approving || approval) {
      const reviews = readMediaReviews(project, { prefix: "05_assets" });
      if (!reviews.items.length) {
        problems.push("缺少资产看图登记：先用 make_review_sheets.mjs / make_review_thumbs.mjs 生成联系表或缩略图，再用 review_media.mjs 登记本次审查。");
      }
      problems.push(...reviews.problems);
    }
    if (approval) {
      const record = readJson(file(project, "00_producer/asset-approval.json"));
      const recordedAssetsMatch = !Array.isArray(record?.assets) || assetEvidenceMatches(currentAssets, record.assets);
      if (record?.subject_sha256 !== stageFingerprint(project, id) || !recordedAssetsMatch || !String(record.note || "").trim() || !record.confirmed_at) {
        problems.push("缺少绑定当前资产、带说明的人工通过记录。");
      }
    }
    return [...rights, ...problems];
  }
  if (id === "frames") {
    if (route === "C") return [];
    const evidence = frameEvidence(project, scope);
    const problems = Object.entries(evidence).filter(([, value]) => !value).map(([shot]) => `${shot}：缺少首帧。`);
    problems.push(...frameTaskProblems(project, evidence));
    const mustHit = readJson(file(project, "04_storyboard/must-hit.json"));
    const rows = new Map((mustHit?.shots || []).map((row) => [String(row.shot_id), row]));
    const sampling = scope && shots.some(shot => rows.get(shot.shot_id)?.sample);
    const plan = sampling ? frameSamples(project, scope, episodeTables(project).frames, rows) : null;
    const requirements = new Map(shots.map(shot => [shot.shot_id, normalizeMustHit(shot)]));
    for (const [shot, current] of Object.entries(evidence)) {
      const row = rows.get(shot);
      if (current?.relay) {
        if (row?.status !== "relay" || digest(row.relay || {}) !== digest(current.relay)) problems.push(shot + "：缺少当前接力计划。");
        continue;
      }
      const sample = plan?.get(shot);
      if (sampling && JSON.stringify(sample) !== JSON.stringify(row?.sample)) problems.push(shot + "：抽检分组或参考图已变更。");
      if (!row || row.visual_file !== current?.file || row.visual_sha256 !== current?.sha256) problems.push(`${shot}：缺少绑定当前首帧的验收记录。`);
      else if (scope && pendingMarks && !approving && !approval && (row.status === "pending" || (row.status === "sampled" && sample && sample.anchor !== shot))) continue;
      else if (["pending", "fail"].includes(row.status)) problems.push(`${shot}：首帧验收状态为 ${row.status}。`);
      else if (sampling && row.status === "sampled" && sample && sample.anchor !== shot && rows.get(sample.anchor)?.status === "pass" && !requirements.get(shot).length) continue;
      else if (sampling && row.status !== "pass") problems.push(shot + "：本镜或对应样本尚未通过。");
      else if (scope && (JSON.stringify(requirements.get(shot)) !== JSON.stringify(row.must_hit || []) ||
          (row.status !== "pass" && !(row.status === "no-checklist" && !requirements.get(shot).length)))) problems.push(`${shot}：逐镜清单发生变化或未通过。`);
    }
    if (approval) {
      const record = readJson(file(project, approvalPath(scope)));
      const expected = scope ? episodeFrameDigest(project, scope, evidence) : frameEvidenceDigest(project, evidence);
      if (record?.subject_sha256 !== expected || !String(record.note || "").trim() || !record.confirmed_at) problems.push("缺少覆盖当前分镜全部首帧、带说明的人工通过记录。");
    }
    return problems;
  }
  if (id === "videos") {
    if (route === "C") return [...voiceAcceptanceProblems(project), ...shots.filter((shot) => !footageFile(project, shot)).map((shot) => `${shot.shot_id}：缺少用户实拍片段。`)];
    const journalProblems = generationProblems(project, { stage: "video", shotIds: scope?.ids });
    const audioProblems = voiceAcceptanceProblems(project, scope);
    if (route === "B") {
      return [...journalProblems, ...audioProblems, ...deliveryUnits(project, scope).flatMap((unit) => {
        const timeline = readJson(file(project, unit.timeline));
        return timeline ? sampleGateProblems(project, timeline, unit.timeline).map((problem) => `${unit.id}：${problem}`) : [`${unit.id}：路线 B 缺少时间线与样张验收，不能进入正式渲染。`];
      })];
    }
    const tasks = readJson(file(project, "06_video/video-tasks.json"))?.tasks || [];
    const rows = new Map(tasks.map((task) => [String(task.shot_id), task]));
    const routeTask = taskRouter(project, config);
    return [...journalProblems, ...audioProblems, ...shots.flatMap((shot) => {
      const task = rows.get(String(shot.shot_id));
      const output = task?.output_file || `06_video/clips/${shot.shot_id}.mp4`;
      if (!task) return [`${shot.shot_id}：未进入本阶段视频任务台账。`];
      if (task.execution) {
        try {
          if (digest(task.execution) !== digest(routeTask("video", task.video_route, task))) return [`${shot.shot_id}：生成渠道已变化。`];
        } catch (error) { return [error.message]; }
      }
      const relay = scope?.relays.get(shot.shot_id);
      if (relay && (task.tail_frame_from !== relay.from || task.tail_frame_file !== relay.file || !task.upstream_sha256 ||
          task.image_reference_files?.length !== 1 || task.image_reference_files[0] !== relay.file || task.reference_video_from ||
          !task.tail_frame_sha256 || hashFile(project, relay.file) !== task.tail_frame_sha256)) {
        return [shot.shot_id + "：接力未绑定上一镜实际片段和唯一尾帧，或尾帧已变化。"];
      }
      if (scope && task.source_frame_sha256) {
        const frame = findFrameFile(project, shot.shot_id);
        if (!frame || task.source_frame_sha256 !== hashFile(project, frame.relative)) return [`${shot.shot_id}：首帧已变化，视频需要重新核对。`];
      }
      if (task.status !== "success" || task.clip_stale || !fs.existsSync(file(project, output))) return [`${shot.shot_id}：视频任务未成功或输入已过期。`];
      if (task.clip_sha256 && hashFile(project, output) !== task.clip_sha256) return [`${shot.shot_id}：视频片段内容与任务台账不一致。`];
      const source = task.tail_frame_from || task.reference_video_from;
      if (source && task.upstream_sha256) {
        const upstream = rows.get(String(source));
        if (!upstream || (upstream.clip_sha256 || hashFile(project, upstream.output_file || `06_video/clips/${source}.mp4`)) !== task.upstream_sha256) {
          return [`${shot.shot_id}：接力引用的 ${source} 已换片或缺失，请先复核下游片段。`];
        }
      }
      return [];
    })];
  }
  if (id === "render") {
    return [...qualityGateProblems(project, id, scope ? episodeUnit(scope.id).timeline : null, scope), ...voiceAcceptanceProblems(project, scope), ...audioSourceProblems(project, scope), ...deliveryUnits(project, scope).flatMap((unit) => {
      const problems = [unit.timeline, unit.film, unit.qc].filter((relative) => !fs.existsSync(file(project, relative))).map((relative) => `${unit.id}：缺少本次渲染产物 ${relative}。`);
      const qc = readJson(file(project, unit.qc), {});
      if (!Array.isArray(qc.checks) || (scope && !qc.checks.length) || qc.checks.some((check) => check.ok !== true)) problems.push(`${unit.id}：技术 QC 未通过或没有逐项检查记录。`);
      return problems;
    })];
  }
  if (id === "review") return deliveryUnits(project, scope).flatMap((unit) => [
    ...contentAcceptanceProblems(project, unit).map((problem) => `${unit.id}：${problem}`),
    ...audioQcProblems(project, unit).map((problem) => `${unit.id}：${problem}`),
  ]);
  if (id === "publish") {
    const audioProblems = audioSourceProblems(project, scope);
    return [...qualityGateProblems(project, id, scope ? episodeUnit(scope.id).timeline : null, scope), ...audioProblems, ...deliveryUnits(project, scope).flatMap((unit) => {
      const problems = [];
      if (!fs.existsSync(file(project, unit.kit))) {
        problems.push(`${unit.id}：缺少本阶段发布记录 ${unit.kit}。`);
        return problems;
      }
      const cover = path.join(path.dirname(unit.kit), "cover.jpg");
      if (!fs.existsSync(file(project, cover))) {
        problems.push(
          `${unit.id}：缺少发布封面 ${cover.replaceAll("\\", "/")}；发布前必须确认封面取帧，不能用“未生成”直接交付。`,
        );
      }
      // 旧发布包不能替代当前内容验收：发布包、成片、时间线或 QC 任一变化，
      // 都必须重新完整看片确认后才能进入人工发布确认。
      return [...problems, ...contentAcceptanceProblems(project, unit).map((problem) => `${unit.id}：${problem}`)];
    })];
  }
  return [`未知阶段 ${id}。`];
}

const approvalPath = scope => scope ? `04_storyboard/frame-approval/${scope.id}.json` : "04_storyboard/frame-approval.json";

function episodeTables(project) {
  const table = (relative, key) => new Map((readJson(file(project, relative))?.[key] || []).map(row => [row.shot_id, row]));
  return { frames: table("05_assets/frame-tasks.json", "tasks"), checks: table("04_storyboard/must-hit.json", "shots"),
    references: table("08_records/reference-audit.json", "shots"), videos: table("06_video/video-tasks.json", "tasks") };
}

function episodeInputs(project, scope, tables) {
  const paths = new Set();
  for (const id of scope.ids) {
    for (const ref of [...(tables.frames.get(id)?.references || []), ...(tables.references.get(id)?.resolved_signature || [])]) {
      if (ref.file) paths.add(ref.file);
    }
  }
  return {
    episode: scope.id,
    decisions: decisionHash(project),
    shared: ["00_producer/canvas-selection.json", "03_direction/visual-bible.json", "03_direction/style-choice.json"].map(relative => hashFile(project, relative)),
    assets: [...paths].sort().map(relative => ({ file: relative, sha256: hashFile(project, relative) })),
    bindings: [...scope.ids].map(id => tables.references.get(id)?.resolved_signature || []),
  };
}

function episodeFrameDigest(project, scope, evidence, tables = episodeTables(project), pendingMarks = false) {
  return digest({ episode: scope.id, shots: scope.shots, evidence,
    tasks: [...scope.ids].map(id => tables.frames.get(id)),
    checks: [...scope.ids].map(id => {
      const row = tables.checks.get(id);
      return row && [id, row.must_hit, row.visual_file, row.visual_sha256, pendingMarks ? null : row.status,
        ...(row.relay ? [row.relay] : []), ...(!pendingMarks && row.sample ? [row.sample] : [])];
    }),
  });
}

export function frameApproval(project, note, scope = null) {
  if (!String(note || "").trim()) throw Object.assign(new Error("首帧人工验收必须填写 --note。"), { code: 2 });
  const evidence = frameEvidence(project, scope);
  const samples = scope ? [...episodeTables(project).checks.values()].filter(row => scope.ids.has(row.shot_id) && row.sample)
    .map(row => ({ shot_id: row.shot_id, status: row.status, ...row.sample })) : [];
  const subject = scope ? episodeFrameDigest(project, scope, evidence) : frameEvidenceDigest(project, evidence);
  const record = { version: 1, stage: "frames", result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: subject, shots: evidence };
  if (samples.length) record.samples = samples;
  return record;
}

function assetApproval(project, note) {
  if (!String(note || "").trim()) throw Object.assign(new Error("资产人工验收必须填写 --note。"), { code: 2 });
  const reviews = readMediaReviews(project, { prefix: "05_assets" });
  const assets = assetEvidence(project);
  const asset_version = archiveAssetVersion(project, assets);
  return { version: 1, stage: "assets", result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: stageFingerprint(project, "assets"), assets, asset_version, reviews: { sessions: reviews.sessions, items: reviews.items } };
}

const productionStages = new Set(["frames", "videos"]);
const scopedStages = new Set([...productionStages, "render", "review", "publish"]);

function inspectDelivery(project, scope, saved, stages, pendingReview) {
  const unit = episodeUnit(scope.id);
  const directory = path.posix.dirname(unit.kit);
  const inputs = {
    render: [unit.timeline, unit.film, unit.qc, directory + "/subtitles.srt", directory + "/subtitles.ass", "06_edit/render-report-" + scope.id + ".json"],
    review: pendingReview || saved?.review?.status === "awaiting_approval" ? [] : [unit.acceptance, unit.audio_qc, directory + "/seams"],
    publish: [unit.kit, directory + "/cover.jpg"],
  };
  let previous = "videos";
  for (const [id, files] of Object.entries(inputs)) {
    const upstream = stages[previous];
    const blocker = upstream.status !== "passed" ? previous : null;
    const fingerprint = blocker ? null : digest([upstream.input_sha256, upstream.finished_at,
      files.map(relative => hashFile(project, relative)), ...(id === "render" ? mixInputs(project, scope) : [])]);
    const stage = scopedStatus(saved?.[id], fingerprint, blocker);
    if (stage.status === "passed") {
      const problems = id === "render" ? audioSourceProblems(project, scope) : [];
      if (id !== "render" && (!stage.approval?.note || !stage.approval.confirmed_at || stage.approval.subject_sha256 !== fingerprint)) problems.push("缺少本集人工审批依据。");
      if (problems.length) { stage.status = "stale"; stage.reason = problems.join("\n"); }
    }
    stages[id] = stage;
    previous = id;
  }
  return stages;
}

function scopedStatus(previous, fingerprint, blocker) {
  const stage = { status: "pending", ...previous, current_input_sha256: fingerprint };
  if (blocker) return { ...stage, status: "blocked", reason: `前置阶段 ${blocker} 未通过。` };
  const expected = stage.status === "passed" ? stage.input_sha256 : stage.observed_input_sha256;
  if (["passed", "awaiting_approval", "awaiting_ui"].includes(stage.status) && (!stage.finished_at || expected !== fingerprint)) {
    return { ...stage, status: "stale", reason: "本集输入或验收对象已变更。" };
  }
  return stage;
}

function inspectEpisode(project, scope, saved, assets, blocker, tables, pendingMarks) {
  const frameSubject = episodeFrameDigest(project, scope, frameEvidence(project, scope), tables, pendingMarks || saved?.frames?.status === "awaiting_approval");
  const inputs = saved?.frames?.production_inputs;
  const fingerprint = inputs ? digest([episodeInputs(project, scope, tables), frameSubject]) : digest([assets.current_input_sha256, assets.finished_at, frameSubject]);
  const frames = scopedStatus(saved?.frames, fingerprint, blocker);
  if (frames.status === "passed") {
    const signed = readJson(file(project, approvalPath(scope)));
    const samples = signed?.samples && frameSamples(project, scope, tables.frames, tables.checks);
    if (!signed?.note || !signed.confirmed_at || signed.subject_sha256 !== frameSubject || frames.approval?.record_sha256 !== digest(signed) ||
        signed.samples?.some(row => samples.get(row.shot_id)?.key !== row.key)) {
      frames.status = "stale";
      frames.reason = "分集首帧审批与当前证据不一致。";
    }
  }
  if (frames.status !== "passed") return { frames, videos: scopedStatus(saved?.videos, null, "frames") };
  const tasks = [...scope.ids].map(id => tables.videos.get(id)).filter(Boolean);
  const clips = tasks.map(task => hashFile(project, task.output_file || `06_video/clips/${task.shot_id}.mp4`));
  const audio = audioReadiness(project, scope);
  const videos = scopedStatus(saved?.videos, digest([frames.input_sha256, frames.finished_at, tasks, clips, audio.fingerprint]));
  if (videos.status === "passed") {
    const problems = [...voiceAcceptanceProblems(project, scope), ...qualityGateProblems(project, "videos", null, scope)];
    for (const [id, relay] of scope.relays) {
      if (tables.videos.get(id)?.tail_frame_sha256 !== hashFile(project, relay.file)) problems.push(id + "：接力尾帧已变化。");
    }
    if (problems.length) { videos.status = "stale"; videos.reason = problems.join("\n"); }
  }
  return { frames, videos };
}

export class WorkflowState {
  constructor(project, stateFile = null, { readOnly = false, episode = null } = {}) {
    this.project = path.resolve(project);
    this.scope = episodeScope(this.project, episode);
    this.stateFile = stateFile || file(this.project, "00_producer/canvas-workflow.json");
    const old = readJson(this.stateFile, null);
    this.state = old?.version === WORKFLOW_VERSION && old.stages ? old : { version: WORKFLOW_VERSION, stages: {}, events: [] };
    this.state.events ||= [];
    this.interrupted = [];
    const activeJob = readOnly ? null : activeJobConflict(this.project);
    const liveStages = readOnly
      ? new Set(listJobs(this.project, { limit: 100 })
        .filter((job) => ["queued", "running"].includes(job.status) && isProcessAlive(job.pid))
        .map((job) => job.stage))
      : null;
    const stages = this.scope ? this.state.episodes?.[this.scope.id] || {} : this.state.stages;
    for (const [id, stage] of Object.entries(stages)) {
      if (stage.status !== "running") continue;
      if (readOnly) {
        if (!liveStages.has(id)) this.interrupted.push(id);
        continue;
      }
      // 后台批次仍在运行时，状态文件里的 running 属于存活进程，不能由旁路命令改判失败。
      if (activeJob?.stage === id) continue;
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

  get episodeDelivery() {
    return Boolean(this.scope || Object.values(this.state.episodes || {}).some(stages => stages.render));
  }

  inspect({ pendingMarks = false, pendingReview = false } = {}) {
    const byEpisode = this.episodeDelivery ? scopedStages : productionStages;
    let blockedBy = null;
    const subjects = new Map();
    const stages = {};
    const episodes = {};
    for (const definition of WORKFLOW_STAGES) {
      if ((this.scope || this.state.episodes) && byEpisode.has(definition.id)) {
        if (definition.id === "frames") {
          const units = this.scope ? [episodeScope(this.project, this.scope.id)] : seriesScopes(this.project).values();
          const tables = episodeTables(this.project);
          for (const scope of units) {
            const saved = this.state.episodes?.[scope.id];
            const unit = inspectEpisode(this.project, scope, saved, stages.assets, blockedBy, tables, pendingMarks);
            episodes[scope.id] = byEpisode === scopedStages ? inspectDelivery(this.project, scope, saved, unit, pendingReview) : unit;
          }
          if (!this.scope) {
            const count = Number(configOf(this.project).episodes);
            for (let index = 1; index <= count; index++) {
              const key = `E${String(index).padStart(2, "0")}`;
              episodes[key] ||= Object.fromEntries([...byEpisode].map(stage => [stage, { status: "blocked", reason: `${key} 尚未编写分镜。` }]));
            }
          }
        }
        const id = definition.id;
        const entries = Object.entries(episodes);
        const pending = entries.filter(([, unit]) => unit[id].status !== "passed").map(([key]) => key);
        const status = blockedBy ? "blocked" : pending.length ? "pending" : "passed";
        const view = this.scope ? episodes[this.scope.id][id] : { status, total: entries.length,
          completed: entries.length - pending.length, pending, reason: pending.length ? `待完成 ${pending.join("、")}，请使用 --episode。` : null };
        stages[id] = { ...definition, ...view };
        if (view.status !== "passed") blockedBy ||= id;
        continue;
      }
      const previous = this.state.stages[definition.id];
      const fingerprint = compatibleInputFingerprint(this.project, definition.id, previous, this.state, {
        subjects,
        // 分集内容验收文件由 review_content --init 生成、再由人逐项标记；
        // 待验收期间它是本阶段的输出，不能反过来把本阶段判成输入过期。
        pendingReviewAcceptance: definition.id === "review" && ["awaiting_approval", "awaiting_ui"].includes(previous?.status),
      });
      let status = previous?.status || "pending";
      let reason = null;
      if (status === "running" && this.interrupted.includes(definition.id)) { status = "failed"; reason = "上次执行中断，未完成本阶段；请重跑。"; }
      else if (blockedBy) { status = "blocked"; reason = `前置阶段 ${blockedBy} 未通过。`; }
      else if (status === "passed" && previous.input_sha256 !== fingerprint) { status = "stale"; reason = "本阶段输入或已验收对象发生变化。"; }
      else if (definition.id === "assets" && status === "passed" && Array.isArray(previous.approval?.assets) && !assetEvidenceMatches(assetEvidence(this.project), previous.approval.assets)) {
        status = "stale";
        reason = "资产图片内容在验收后发生变化，须重新看图并审批。";
      }
      else if (definition.id === "frames" && status === "passed") {
        // frame-tasks.json 不再进入历史输入指纹，避免升级技能后把运行中的项目误判过期；
        // 但已通过的首帧仍需在每次检查时复核任务台账，防止旧图或未就绪任务冒充完成。
        const frameProblems = frameTaskProblems(this.project, frameLocations(this.project));
        if (frameProblems.length) {
          status = "stale";
          reason = frameProblems.join("\n");
        }
      }
      else if (["awaiting_approval", "awaiting_ui"].includes(status) && previous.observed_input_sha256 && previous.observed_input_sha256 !== fingerprint) { status = "stale"; reason = "执行完成后、人工确认或界面提交前输入或验收对象发生变化，须重跑本阶段。"; }
      else if (status === "passed" && (!previous.finished_at || (definition.manual && !previous.approval?.note))) { status = "stale"; reason = "缺少本阶段执行完成或独立人工通过留痕。"; }
      else if (["running", "failed", "awaiting_approval", "awaiting_ui", "stale"].includes(status)) reason = previous.error || previous.reason || "本阶段尚未通过。";
      if (definition.id === "videos" && status === "passed" && configOf(this.project).channels?.route === "A") {
        const problems = qualityGateProblems(this.project);
        if (problems.length) { status = "stale"; reason = problems.join("\n"); }
      }
      if (["stale", "failed", "running", "awaiting_approval", "awaiting_ui", "pending"].includes(status)) blockedBy = definition.id;
      stages[definition.id] = { ...definition, ...previous, status, reason, current_input_sha256: fingerprint };
    }
    const next = WORKFLOW_STAGES.find(stage => stages[stage.id].status !== "passed")?.id || null;
    return { version: WORKFLOW_VERSION, stages, next, ...(this.scope || this.state.episodes ? { episodes } : {}) };
  }

  assertReady(id) {
    if (this.scope && !scopedStages.has(id)) throw Object.assign(new Error("--episode 仅用于 frames 至 publish。"), { code: 2 });
    if (!this.scope && this.state.episodes && (this.episodeDelivery ? scopedStages : productionStages).has(id)) throw Object.assign(new Error(`${id} 已按集管理，请指定 --episode。`), { code: 2 });
    if (!ids.includes(id)) throw Object.assign(new Error(`未知阶段 ${id}；可选 ${ids.join(", ")}`), { code: 1 });
    const current = this.inspect().stages[id];
    if (current.status === "blocked") throw Object.assign(new Error(`${id} 不能执行：${current.reason}`), { code: 2 });
    return current;
  }

  event(stage, type, detail = {}) {
    this.state.events.push({ stage, type, at: new Date().toISOString(), ...(this.scope ? { episode: this.scope.id } : {}), ...detail });
    this.state.events = this.state.events.slice(-500);
  }

  get executionStages() {
    return this.scope ? this.state.episodes?.[this.scope.id] || {} : this.state.stages;
  }

  start(id) {
    const current = this.assertReady(id);
    const previousError = current.status === "failed" ? current.error : null;
    if (this.scope) {
      this.state.episodes ||= {};
      this.state.episodes[this.scope.id] ||= {};
      for (const stage of (this.episodeDelivery && !productionStages.has(id) ? scopedStages : productionStages)) delete this.state.stages[stage];
    }
    this.executionStages[id] = { status: "running", input_sha256: current.current_input_sha256, started_input_sha256: current.current_input_sha256, started_at: new Date().toISOString(), ...(previousError ? { previous_error: previousError } : {}) };
    if (this.scope && id === "frames") this.executionStages[id].production_inputs = episodeInputs(this.project, this.scope, episodeTables(this.project));
    this.event(id, "started");
    this.save();
    return true;
  }

  finish(id, result, details = {}) {
    const current = this.executionStages[id];
    if (current?.status !== "running") throw new Error(`${id} 没有本阶段执行记录，不能登记结果。`);
    if (this.scope && id === "frames" && result === "awaiting_approval") current.production_inputs = episodeInputs(this.project, this.scope, episodeTables(this.project));
    const status = result === "pending" && id === "videos" ? "pending" : result === "passed" ? "passed"
      : result === "awaiting_approval" ? "awaiting_approval"
        : result === "awaiting_ui" ? "awaiting_ui"
          : "failed";
    const observedInputSha256 = this.scope ? this.inspect({ pendingMarks: id === "frames" && status === "awaiting_approval", pendingReview: id === "review" && status === "awaiting_approval" }).stages[id].current_input_sha256 : compatibleInputFingerprint(this.project, id, current, this.state, {
      pendingReviewAcceptance: id === "review" && ["awaiting_approval", "awaiting_ui"].includes(status),
    });
    const inputSha256 = status === "passed" ? observedInputSha256 : current.input_sha256;
    this.executionStages[id] = { ...current, status, input_sha256: inputSha256, observed_input_sha256: observedInputSha256, finished_at: new Date().toISOString(), ...details };
    this.event(id, status, details);
    this.save();
  }

  approve(id, note) {
    const current = this.assertReady(id);
    const definition = WORKFLOW_STAGES.find((stage) => stage.id === id);
    if (!definition.manual) throw Object.assign(new Error(`${id} 不是人工确认阶段。`), { code: 2 });
    if (!String(note || "").trim()) throw Object.assign(new Error(`${definition.label}必须填写 --note，记录人工依据。`), { code: 2 });
    if (current.status !== "awaiting_approval") throw Object.assign(new Error(`${id} 尚未执行并生成本阶段待确认记录，不能直接登记通过。`), { code: 2 });
    const problems = stageProblems(this.project, id, { approving: true, scope: this.scope });
    if (problems.length) throw Object.assign(new Error(problems.join("\n")), { code: 2 });
    const approval = id === "assets" ? assetApproval(this.project, note) : id === "frames" ? frameApproval(this.project, note, this.scope) : null;
    if (approval) {
      const relative = id === "assets" ? "00_producer/asset-approval.json" : approvalPath(this.scope);
      fs.mkdirSync(path.dirname(file(this.project, relative)), { recursive: true });
      fs.writeFileSync(file(this.project, relative), `${JSON.stringify(approval, null, 2)}\n`);
    }
    this.executionStages[id].status = "running";
    const evidence = this.scope && approval ? { note: approval.note, source: approval.source, confirmed_at: approval.confirmed_at, subject_sha256: approval.subject_sha256, record_sha256: digest(approval) } : { result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: this.scope ? this.inspect().stages[id].current_input_sha256 : stageFingerprint(this.project, id), ...(WORKFLOW_STAGES.find((stage) => stage.id === id && ["intake", "spec", "channels", "style"].includes(id)) ? { decision_sha256: decisionHash(this.project), decision_snapshot: decisionSnapshotOf(this.project) } : {}) };
    this.finish(id, "passed", { approval: evidence });
    return evidence;
  }
}
