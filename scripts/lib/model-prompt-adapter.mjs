import crypto from "node:crypto";
import {
  audioReferenceLimit,
  imageReferenceLimit,
  videoReferenceLimit,
} from "./video-modes.mjs";
import { REFERENCE_USES } from "./frame-references.mjs";
import { AUDIO_REFERENCE_USES } from "./audio-reference.mjs";

export const PROMPT_ADAPTER_VERSION = "model-aware-v1";

const specOf = (model) =>
  model?.spec || [model?.providerId, model?.modelId].filter(Boolean).join("/") || "unknown";
const modeModelOf = (model) => model?.mode ? model : { ...model, mode: model?.modes || [] };

export function modelDeclarationForTasks(model) {
  return model ? {
    spec: model.spec,
    mode: model.modes || model.mode || [],
    ...(model.prompt_profile || model.promptProfile ? { prompt_profile: model.prompt_profile || model.promptProfile } : {}),
  } : null;
}

/**
 * 提示词模板由真实输入能力决定。模型定义额外声明 prompt_profile 时才采用
 * 具名覆盖；没有声明时不凭模型名称猜测语言、长度或私有提示词格式。
 */
export function modelPromptProfile(model, { route = null, media = "video" } = {}) {
  const declared = model?.prompt_profile || model?.promptProfile || null;
  const inferredRoute = route || (media === "image" ? "frame" : "ref2va");
  const style = declared?.style || (inferredRoute === "ref2va" ? "reference-slots" : inferredRoute === "fl2va" ? "shot-timeline" : "frame-composition");
  const modes = (Array.isArray(model?.modes) ? model.modes : Array.isArray(model?.mode) ? model.mode : []).flat();
  const capabilities = modeModelOf(model);
  const unspecifiedImage = media === "image" && !model
    ? null
    : media === "image" && (modes.includes("multiReference") || modes.includes("singleImage"))
      ? null
      : imageReferenceLimit(capabilities);
  return {
    id: declared?.id || `${style}-v1`,
    version: PROMPT_ADAPTER_VERSION,
    style,
    model: specOf(model),
    basis: declared ? "model-declared" : "declared-capabilities",
    reference_labels: declared?.reference_labels || (inferredRoute === "fl2va" ? { image: "参考图" } : media === "image" ? { image: "参考图" } : { image: "Picture", video: "Video", audio: "Audio" }),
    limits: media === "image"
      ? { image: unspecifiedImage, video: 0, audio: 0 }
      : { image: imageReferenceLimit(capabilities), video: videoReferenceLimit(capabilities), audio: audioReferenceLimit(capabilities) },
  };
}

export function promptAdapterContractOf({ image = null, video = null } = {}) {
  const videoProfiles = video?.fl2va || video?.ref2va
    ? {
        fl2va: video.fl2va ? modelPromptProfile(video.fl2va, { route: "fl2va" }).id : null,
        ref2va: video.ref2va ? modelPromptProfile(video.ref2va, { route: "ref2va" }).id : null,
      }
    : video ? modelPromptProfile(video).id : null;
  const payload = {
    version: PROMPT_ADAPTER_VERSION,
    image: image ? modelPromptProfile(image, { media: "image" }).id : null,
    video: videoProfiles,
  };
  return { ...payload, digest: crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16) };
}

function referencePurpose(reference) {
  const explicit = String(reference.use || "").trim();
  if (explicit) return explicit;
  return {
    character: "identity",
    prop: "state",
    location: "space",
    frame: "composition",
    "end-frame": "composition",
  }[reference.kind] || null;
}

function purposeRequirements(reference, purpose) {
  if (REFERENCE_USES[purpose]) return { retain: [REFERENCE_USES[purpose].scope], ignore: REFERENCE_USES[purpose].avoid.split("、") };
  const instruction = String(reference.instruction || "").trim();
  return instruction ? { retain: [instruction], ignore: [] } : null;
}

/** 每个实际接入的素材都生成唯一槽位；提示词、连线、台账共用这份清单。 */
export function buildReferenceManifest({ images = [], videos = [], audios = [], labels = {} } = {}) {
  const entries = [];
  const problems = [];
  const add = (media, reference, index) => {
    const purpose = media === "audio"
      ? String(reference.use || "").trim() || "timbre"
      : media === "video"
        ? String(reference.use || "").trim() || "motion_structure"
        : referencePurpose(reference);
    const file = reference.rel || reference.file || null;
    const slot = `${labels[media] || { image: "Picture", video: "Video", audio: "Audio" }[media]} ${index + 1}`;
    const source = reference.fromShotId ? `shot:${reference.fromShotId}` : reference.id ? `${reference.kind || media}:${reference.id}` : file;
    if (!file) problems.push(`${slot}：缺少素材路径。`);
    if (!purpose) problems.push(`${slot}（${source || "未命名素材"}）：没有明确参考用途。`);
    const knownPurpose = media === "audio" ? AUDIO_REFERENCE_USES[purpose] : media === "image" ? REFERENCE_USES[purpose] : ["motion_structure", "continuation"].includes(purpose);
    if (purpose && !knownPurpose) problems.push(`${slot}：未知参考用途 ${purpose}。`);
    const requirements = media === "audio"
      ? { retain: [AUDIO_REFERENCE_USES[purpose] || ""], ignore: ["未声明的声音内容"] }
      : media === "video"
        ? { retain: [purpose === "continuation" ? "实际出点的动作阶段、姿态和运动方向" : "运动节奏、镜头能量与运动方向"], ignore: ["未声明的人物身份和场景内容"] }
        : purposeRequirements(reference, purpose);
    if (!requirements?.retain?.some(Boolean)) problems.push(`${slot}：缺少该素材必须保留的内容。`);
    entries.push({
      slot,
      media,
      source,
      file,
      purpose,
      retain: requirements?.retain?.filter(Boolean) || [],
      ignore: requirements?.ignore || [],
      required: reference.required !== false,
      node_id: reference.node_id || null,
    });
  };
  images.forEach((reference, index) => add("image", reference, index));
  videos.forEach((reference, index) => add("video", reference, index));
  audios.forEach((reference, index) => add("audio", reference, index));
  return { version: 1, entries, problems };
}

export function referenceManifestForModel(model, manifest, { media = "video" } = {}) {
  const limits = modelPromptProfile(model, { media }).limits;
  const problems = [...manifest.problems];
  for (const type of ["image", "video", "audio"]) {
    if (limits[type] === null || limits[type] === undefined) continue;
    const limit = Math.max(0, Number(limits[type]) || 0);
    const required = manifest.entries.filter((entry) => entry.media === type && entry.required);
    if (required.length > limit) problems.push(`${type} 必需参考 ${required.length} 个，超过模型声明上限 ${limit}；不能静默截断。`);
  }
  return problems;
}

/** 分镜阶段只校验声明，不读素材；实际素材由生成前清单再次验真。 */
export function storyboardReferenceProblems(shot = {}, { route = null, model = null } = {}) {
  const problems = [];
  const intents = [];
  const declaredReferences = new Set((shot.references || []).filter((item) => typeof item !== "string").map((item) => `${item.kind || "unknown"}:${item.id || ""}`));
  for (const id of shot.characters || []) {
    if (model && !declaredReferences.has(`character:${id}`) && !declaredReferences.has(`unknown:${id}`)) problems.push(`character:${id} 没有显式 use；每个角色素材必须明确参考职责。`);
  }
  for (const id of shot.props || []) {
    if (model && !declaredReferences.has(`prop:${id}`) && !declaredReferences.has(`unknown:${id}`)) problems.push(`prop:${id} 没有显式 use；每个道具素材必须明确参考职责。`);
  }
  if (model && shot.scene_id && !declaredReferences.has(`location:${shot.scene_id}`) && !declaredReferences.has(`unknown:${shot.scene_id}`)) problems.push(`location:${shot.scene_id} 没有显式 use；每个场景素材必须明确参考职责。`);
  if (route === "fl2va" && shot.audio_reference) {
    problems.push("FL2VA 镜头不支持 audio_reference；改 video_route=ref2va 或删除音频参考。");
  }
  for (const raw of shot.references || []) {
    if (typeof raw === "string") continue;
    const use = String(raw?.use || "").trim();
    if (use && !REFERENCE_USES[use]) problems.push(`${raw.kind || "unknown"}:${raw.id || "未命名"} 的图片参考用途 ${use} 无效。`);
    if (use) intents.push({ media: "image", id: raw.id || null, purpose: use });
  }
  if (route === "ref2va") {
    const audios = shot.audio_reference ? (Array.isArray(shot.audio_reference) ? shot.audio_reference : [shot.audio_reference]) : [];
    if (!model) {
      for (const raw of shot.references || []) {
        if (typeof raw === "string" || raw?.use) continue;
        problems.push(`${raw.kind || "unknown"}:${raw.id || "未命名"} 没有显式 use；缺少模型能力声明时不能替它决定参考职责。`);
      }
    }
    const limit = Math.max(0, Number(audioReferenceLimit(modeModelOf(model))) || 0);
    if (audios.length > limit) problems.push(`音频参考声明 ${audios.length} 段，模型上限 ${limit}；不能静默丢弃后面的素材。`);
    for (const [index, raw] of audios.entries()) {
      const use = String((typeof raw === "string" ? null : raw?.use) || "timbre");
      if (!AUDIO_REFERENCE_USES[use]) problems.push(`Audio ${index + 1} 的参考用途 ${use} 无效。`);
      intents.push({ media: "audio", id: raw?.line_id || raw?.file || raw?.path || null, purpose: use });
    }
  }
  return { problems, intents };
}

export function adaptFramePrompt({ profile, contentLines = [], manifest, referenceLabels = null }) {
  if (manifest.problems.length) throw Object.assign(new Error(manifest.problems.join("\n")), { code: 2 });
  return [
    "任务：生成一张静止单帧，不是视频分镜，也不复制参考图排版。",
    ...contentLines,
    "逐图参考职责：只提取本图指定信息，禁止把其他图的职责混进来。",
    ...slotReferenceLines(manifest, referenceLabels || profile.reference_labels),
  ].join("\n");
}

function slotReferenceLines(manifest, labels = {}) {
  return manifest.entries.map((entry) =>
    `${labels[entry.media] ? `${labels[entry.media]} ${manifest.entries.filter((item) => item.media === entry.media).indexOf(entry) + 1}` : entry.slot} = ${entry.source || entry.file}；用途=${entry.purpose}；保留=${entry.retain.join("；")}；忽略=${entry.ignore.join("、") || "未声明内容"}；素材=${entry.file}。`,
  );
}

/** 强首尾帧与多模态参考不是同一套提示词；两者都只描述真实输入。 */
export function adaptShotPrompt({ profile, shot = {}, manifest, contentLines = [], referenceLabels = null } = {}) {
  if (manifest.problems.length) throw Object.assign(new Error(manifest.problems.join("\n")), { code: 2 });
  if (profile.style === "reference-slots") {
    return [
      `任务：${shot.ratio || "9:16"} 单镜参考生成。`,
      "参考定义：每个槽位只承担所列职责，不因上传顺序自动成为首帧。",
      ...slotReferenceLines(manifest, referenceLabels || profile.reference_labels),
      "镜头时间线：",
      `起始：${shot.start_state || "按计划首帧"}`,
      `动作：${shot.action || "轻微呼吸与自然微动"}`,
      `结束：${shot.end_state || "稳定落幅"}`,
      ...contentLines,
    ].join("\n");
  }
  if (profile.style === "shot-timeline") {
    return [
      `任务：${shot.ratio || "9:16"} 首尾帧约束的单镜生成。`,
      ...slotReferenceLines(manifest, referenceLabels || profile.reference_labels),
      `起始画面：${shot.start_state || "见起始帧"}`,
      `连续动作：${shot.action || "轻微呼吸与自然微动"}`,
      `结束画面：${shot.end_state || "动作完成后的稳定姿态"}`,
      ...contentLines,
    ].join("\n");
  }
  throw Object.assign(new Error(`未配置的模型提示词模板：${profile.style}`), { code: 2 });
}
