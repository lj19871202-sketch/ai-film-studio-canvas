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
import { deliveryPlanOf } from "./delivery-plan.mjs";
import { rightsGateProblems } from "./rights-gate.mjs";
import { canvasSelectionProblems } from "./canvas-registry.mjs";
import { readMediaReviews } from "./media-review.mjs";
import { activeJobConflict, isProcessAlive, listJobs } from "./job.mjs";
import { generationProblems } from "./generation-journal.mjs";
import { voiceAcceptanceProblems } from "./audio-readiness.mjs";
import { audioSourceProblems } from "./audio-sources.mjs";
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
    "aspect",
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

function decisionScopeOf(id, config) {
  const fields = DECISION_FIELDS[id];
  if (!fields) return digest(config);
  const picked = {};
  for (const key of fields) if (Object.hasOwn(config, key)) picked[key] = config[key];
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
export function deliveryUnits(project) {
  const config = configOf(project);
  const plan = deliveryPlanOf({ config, shots: shotsOf(project) });
  if (plan.error) return [];
  if (!plan.per_episode) return [{ id: "main", film: "07_delivery/film.mp4", timeline: "06_edit/timeline.json", qc: "07_delivery/qc-report.json", acceptance: "07_delivery/content-acceptance.json", audio_qc: "07_delivery/audio-qc.json", kit: "07_delivery/publish-kit.md" }];
  const episodes = [...new Set(shotsOf(project).map((shot) => Number(shot.episode_id ?? 1)))].sort((a, b) => a - b);
  return episodes.map((episode) => {
    const id = `E${String(episode).padStart(2, "0")}`;
    return { id, film: `07_delivery/${id}.mp4`, timeline: `06_edit/timeline-${id}.json`, qc: `07_delivery/episodes/${id}/qc-report.json`, acceptance: `07_delivery/episodes/${id}/content-acceptance.json`, audio_qc: `07_delivery/episodes/${id}/audio-qc.json`, kit: `07_delivery/episodes/${id}/publish-kit.md` };
  });
}
const frameLocations = (project) => Object.fromEntries(shotsOf(project).map((shot, index) => {
  const id = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  const frame = findFrameFile(project, id);
  return [id, frame ? { file: frame.relative } : null];
}));
const frameEvidence = (project) => Object.fromEntries(
  Object.entries(frameLocations(project)).map(([id, value]) => [
    id,
    value ? { ...value, sha256: hashFile(project, value.file) } : null,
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
    if (!current) continue;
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
  if (id === "frames") return [...base, ...Object.values(frameEvidence(project)).filter(Boolean).map((item) => item.file)];
  if (id === "assets") return [...base, ...(config.channels?.route === "C" ? [] : ["05_assets/master", "05_assets/assets"])];
  if (id === "videos" && config.channels?.route === "C") {
    return [...base, ...shotsOf(project).map((shot) => footageFile(project, shot)).filter(Boolean)];
  }
  if (["render", "review", "publish"].includes(id)) return [...base, ...deliveryUnits(project).flatMap((unit) => [unit.film, unit.timeline, unit.qc, ...(id === "review" ? [unit.audio_qc] : []), ...(["review", "publish"].includes(id) ? [unit.acceptance] : []), ...(id === "publish" ? [unit.audio_qc, unit.kit] : [])])];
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

function compatibleInputFingerprint(project, id, previous, state, { pendingReviewAcceptance = false } = {}) {
  const current = digest([stageFingerprint(project, id, { pendingReviewAcceptance }), dependencyFingerprint(project, id, state)]);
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
    : dependencyFingerprint(project, id, state);
  return digest([priorFingerprint || stageFingerprint(project, id, { pendingReviewAcceptance }), dependency]);
}

function dependencyFingerprint(project, id, state = null) {
  const index = ids.indexOf(id);
  const previous = index > 0 ? ids[index - 1] : null;
  const passed = previous ? state?.stages?.[previous] : null;
  const dependencies = previous ? [stageFingerprint(project, previous), passed?.finished_at || null, passed?.approval?.confirmed_at || null] : [];
  return digest(dependencies);
}

export function stageProblems(project, id, { approval = false, approving = false } = {}) {
  const config = configOf(project);
  const board = boardOf(project);
  const shots = shotsOf(project);
  const route = String(config.channels?.route || "").toUpperCase();
  if (["videos", "render", "review", "publish"].includes(id) && deliveryPlanOf({ config, shots }).error) return [deliveryPlanOf({ config, shots }).error];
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
    const evidence = frameEvidence(project);
    const problems = Object.entries(evidence).filter(([, value]) => !value).map(([shot]) => `${shot}：缺少首帧。`);
    problems.push(...frameTaskProblems(project, evidence));
    const mustHit = readJson(file(project, "04_storyboard/must-hit.json"));
    const rows = new Map((mustHit?.shots || []).map((row) => [String(row.shot_id), row]));
    for (const [shot, current] of Object.entries(evidence)) {
      const row = rows.get(shot);
      if (!row || row.visual_file !== current?.file || row.visual_sha256 !== current?.sha256) problems.push(`${shot}：缺少绑定当前首帧的验收记录。`);
      else if (["pending", "fail"].includes(row.status)) problems.push(`${shot}：首帧验收状态为 ${row.status}。`);
    }
    if (approval) {
      const record = readJson(file(project, "04_storyboard/frame-approval.json"));
      if (record?.subject_sha256 !== frameEvidenceDigest(project, evidence) || !String(record.note || "").trim() || !record.confirmed_at) problems.push("缺少覆盖当前分镜全部首帧、带说明的人工通过记录。");
    }
    return problems;
  }
  if (id === "videos") {
    if (route === "C") return [...voiceAcceptanceProblems(project), ...shots.filter((shot) => !footageFile(project, shot)).map((shot) => `${shot.shot_id}：缺少用户实拍片段。`)];
    const journalProblems = generationProblems(project, { stage: "video" });
    const audioProblems = voiceAcceptanceProblems(project);
    if (route === "B") {
      return [...journalProblems, ...audioProblems, ...deliveryUnits(project).flatMap((unit) => {
        const timeline = readJson(file(project, unit.timeline));
        return timeline ? sampleGateProblems(project, timeline, unit.timeline).map((problem) => `${unit.id}：${problem}`) : [`${unit.id}：路线 B 缺少时间线与样张验收，不能进入正式渲染。`];
      })];
    }
    const tasks = readJson(file(project, "06_video/video-tasks.json"))?.tasks || [];
    const rows = new Map(tasks.map((task) => [String(task.shot_id), task]));
    return [...journalProblems, ...audioProblems, ...shots.flatMap((shot) => {
      const task = rows.get(String(shot.shot_id));
      const output = task?.output_file || `06_video/clips/${shot.shot_id}.mp4`;
      if (!task) return [`${shot.shot_id}：未进入本阶段视频任务台账。`];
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
    return [...qualityGateProblems(project), ...voiceAcceptanceProblems(project), ...audioSourceProblems(project), ...deliveryUnits(project).flatMap((unit) => {
      const problems = [unit.timeline, unit.film, unit.qc].filter((relative) => !fs.existsSync(file(project, relative))).map((relative) => `${unit.id}：缺少本次渲染产物 ${relative}。`);
      const qc = readJson(file(project, unit.qc), {});
      if (!Array.isArray(qc.checks) || qc.checks.some((check) => check.ok !== true)) problems.push(`${unit.id}：技术 QC 未通过或没有逐项检查记录。`);
      return problems;
    })];
  }
  if (id === "review") return deliveryUnits(project).flatMap((unit) => [
    ...contentAcceptanceProblems(project, unit).map((problem) => `${unit.id}：${problem}`),
    ...audioQcProblems(project, unit).map((problem) => `${unit.id}：${problem}`),
  ]);
  if (id === "publish") {
    const audioProblems = audioSourceProblems(project);
    return [...qualityGateProblems(project), ...audioProblems, ...deliveryUnits(project).flatMap((unit) => {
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

export function frameApproval(project, note) {
  if (!String(note || "").trim()) throw Object.assign(new Error("首帧人工验收必须填写 --note。"), { code: 2 });
  const evidence = frameEvidence(project);
  const record = { version: 1, stage: "frames", result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: frameEvidenceDigest(project, evidence), shots: evidence };
  return record;
}

function assetApproval(project, note) {
  if (!String(note || "").trim()) throw Object.assign(new Error("资产人工验收必须填写 --note。"), { code: 2 });
  const reviews = readMediaReviews(project, { prefix: "05_assets" });
  return { version: 1, stage: "assets", result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: stageFingerprint(project, "assets"), assets: assetEvidence(project), reviews: { sessions: reviews.sessions, items: reviews.items } };
}

export class WorkflowState {
  constructor(project, stateFile = null, { readOnly = false } = {}) {
    this.project = path.resolve(project);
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
    for (const [id, stage] of Object.entries(this.state.stages)) {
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

  inspect() {
    let blockedBy = null;
    const stages = {};
    for (const definition of WORKFLOW_STAGES) {
      const previous = this.state.stages[definition.id];
      const fingerprint = compatibleInputFingerprint(this.project, definition.id, previous, this.state, {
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
    const previousError = current.status === "failed" ? current.error : null;
    this.state.stages[id] = { status: "running", input_sha256: current.current_input_sha256, started_input_sha256: current.current_input_sha256, started_at: new Date().toISOString(), ...(previousError ? { previous_error: previousError } : {}) };
    this.event(id, "started");
    this.save();
    return true;
  }

  finish(id, result, details = {}) {
    const current = this.state.stages[id];
    if (current?.status !== "running") throw new Error(`${id} 没有本阶段执行记录，不能登记结果。`);
    const status = result === "passed" ? "passed"
      : result === "awaiting_approval" ? "awaiting_approval"
        : result === "awaiting_ui" ? "awaiting_ui"
          : "failed";
    const observedInputSha256 = compatibleInputFingerprint(this.project, id, current, this.state, {
      pendingReviewAcceptance: id === "review" && ["awaiting_approval", "awaiting_ui"].includes(status),
    });
    const inputSha256 = status === "passed" ? observedInputSha256 : current.input_sha256;
    this.state.stages[id] = { ...current, status, input_sha256: inputSha256, observed_input_sha256: observedInputSha256, finished_at: new Date().toISOString(), ...details };
    this.event(id, status, details);
    this.save();
  }

  approve(id, note) {
    const current = this.assertReady(id);
    const definition = WORKFLOW_STAGES.find((stage) => stage.id === id);
    if (!definition.manual) throw Object.assign(new Error(`${id} 不是人工确认阶段。`), { code: 2 });
    if (!String(note || "").trim()) throw Object.assign(new Error(`${definition.label}必须填写 --note，记录人工依据。`), { code: 2 });
    if (current.status !== "awaiting_approval") throw Object.assign(new Error(`${id} 尚未执行并生成本阶段待确认记录，不能直接登记通过。`), { code: 2 });
    const problems = stageProblems(this.project, id, { approving: true });
    if (problems.length) throw Object.assign(new Error(problems.join("\n")), { code: 2 });
    const approval = id === "assets" ? assetApproval(this.project, note) : id === "frames" ? frameApproval(this.project, note) : null;
    if (approval) {
      const relative = id === "assets" ? "00_producer/asset-approval.json" : "04_storyboard/frame-approval.json";
      fs.mkdirSync(path.dirname(file(this.project, relative)), { recursive: true });
      fs.writeFileSync(file(this.project, relative), `${JSON.stringify(approval, null, 2)}\n`);
    }
    this.state.stages[id].status = "running";
    const evidence = { result: "pass", note: String(note).trim(), source: "human-review", confirmed_at: new Date().toISOString(), subject_sha256: stageFingerprint(this.project, id), ...(WORKFLOW_STAGES.find((stage) => stage.id === id && ["intake", "spec", "channels", "style"].includes(id)) ? { decision_sha256: decisionHash(this.project), decision_snapshot: decisionSnapshotOf(this.project) } : {}) };
    this.finish(id, "passed", { approval: evidence });
    return evidence;
  }
}
