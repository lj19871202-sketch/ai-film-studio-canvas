import crypto from "node:crypto";
import {
  audioReferenceLimit,
  imageReferenceLimit,
  videoReferenceLimit,
} from "./video-modes.mjs";
import { REFERENCE_USES } from "./frame-references.mjs";
import { AUDIO_REFERENCE_USES } from "./audio-reference.mjs";
import { buildMinimaxH3Fl2vaPrompt, buildMinimaxH3Ref2vaPrompt } from "./minimax-h3-prompt.mjs";
import {
  buildSeedance2Fl2vaPrompt,
  buildSeedance2Prompt,
} from "./seedance2-prompt.mjs";
import {
  bilingualPrompt,
  splitBilingualPrompt,
  submittedPromptOf,
} from "./prompt-language.mjs";
import {
  promptSpecDigest,
  readPromptSpecRegistry,
  resolvePromptSpec,
} from "./model-prompt-specs.mjs";
import { promptContractProblems } from "./prompt-contract.mjs";

export const PROMPT_ADAPTER_VERSION = "model-aware-v3";

const specOf = (model) =>
  model?.spec || [model?.providerId, model?.modelId].filter(Boolean).join("/") || "unknown";
const modeModelOf = (model) => model?.mode ? model : { ...model, mode: model?.modes || model?.mode_groups || [] };

function mergeDeclaredLimit(capability, specification) {
  const values = [capability, specification]
    .filter((value) => value !== null && value !== undefined)
    .map((value) => Math.max(0, Number(value) || 0));
  if (values.length === 0) return null;
  return Math.min(...values);
}

export function modelDeclarationForTasks(model) {
  return model ? {
    spec: model.spec,
    mode: model.modes || model.mode || model.mode_groups || [],
    reference_limits: model.reference_limits,
    ...(model.prompt_profile || model.promptProfile ? { prompt_profile: model.prompt_profile || model.promptProfile } : {}),
  } : null;
}

export function ref2vaDeclaration(config, plan, spec = null) {
  const profile = config.production_profile || plan?.production_profile;
  const selected = spec || config.channels?.video_model_ref2va || config.channels?.video_model ||
    plan?.video?.selected_ref2va || plan?.video?.selected;
  const fallback = profile?.video?.ref2va || profile?.video;
  return plan?.video?.models?.find((item) => item.spec === selected) ||
    (fallback && (!selected || fallback.spec === selected) ? fallback : null);
}

export function ref2vaLimits(config, plan, spec = null) {
  const model = ref2vaDeclaration(config, plan, spec);
  return model ? modelPromptProfile(modelDeclarationForTasks(model), { route: "ref2va" }).limits : null;
}

/**
 * 提示词模板解析顺序：模型自身 prompt_profile > 规范目录精确
 * provider/modelId > 能力推导。没有来源时不凭模型名称猜测语言、
 * 长度或私有提示词格式。
 */
export function modelPromptProfile(
  model,
  { route = null, media = "video", registry = null } = {},
) {
  const inferredRoute = route || (media === "image" ? "frame" : "ref2va");
  const registryResult = registry ? null : readPromptSpecRegistry();
  const resolved = resolvePromptSpec(model, {
    route: inferredRoute,
    media,
    registry: registry || registryResult?.registry,
  });
  const observed = resolved.entry;
  // 只有精确命中当前路线或模型自己声明时才采用该模板；路线/媒体不匹配
  // 时退回能力推导，但保留 observed 状态，让闸门继续提示或阻断。
  const entry =
    resolved.source === "registry" ||
    resolved.source === "model-declared" ||
    resolved.source === "family-inferred"
      ? observed
      : null;
  const style = entry?.style || (inferredRoute === "ref2va" ? "reference-slots" : inferredRoute === "fl2va" ? "shot-timeline" : "frame-composition");
  const modes = (Array.isArray(model?.modes) ? model.modes : Array.isArray(model?.mode) ? model.mode : []).flat();
  const capabilities = modeModelOf(model);
  const unspecifiedImage = media === "image" && !model
    ? null
    : media === "image" && (modes.includes("multiReference") || modes.includes("singleImage"))
      ? null
      : imageReferenceLimit(capabilities);
  const id = entry?.id || `${style}-v1`;
  const digest = entry ? resolved.digest || promptSpecDigest(entry) : null;
  const specLimits = entry?.reference_limits || {};
  const capabilityLimits = media === "image"
    ? { image: unspecifiedImage, video: 0, audio: 0 }
    : {
        image: imageReferenceLimit(capabilities),
        video: videoReferenceLimit(capabilities),
        audio: audioReferenceLimit(capabilities),
      };
  return {
    id,
    token: digest ? `${id}@${digest}` : id,
    version: PROMPT_ADAPTER_VERSION,
    style,
    model: specOf(model),
    basis: observed?.basis || "capability-derived",
    spec_key: resolved.key,
    spec_source: resolved.source,
    spec_status: observed?.status || "missing",
    spec_digest: digest,
    registry_version: resolved.registryVersion ?? null,
    supported_routes: observed?.routes || [],
    route_supported:
      resolved.source === "registry" ||
      resolved.source === "model-declared" ||
      resolved.source === "family-inferred",
    language: entry?.language || "mixed",
    max_chars: entry?.max_chars ?? null,
    section_order: entry?.section_order || [],
    renderer: entry?.renderer || null,
    total_reference_limit: entry?.total_reference_limit ?? null,
    negative_mode: entry?.negative_mode || "inline",
    instructions: entry?.instructions || [],
    reference_labels: entry?.reference_labels || (inferredRoute === "fl2va" ? { image: "参考图" } : media === "image" ? { image: "参考图" } : { image: "Picture", video: "Video", audio: "Audio" }),
    limits: {
      image: mergeDeclaredLimit(mergeDeclaredLimit(capabilityLimits.image, inferredRoute === "ref2va" ? model?.reference_limits?.image : null), specLimits.image),
      video: mergeDeclaredLimit(mergeDeclaredLimit(capabilityLimits.video, model?.reference_limits?.video), specLimits.video),
      audio: mergeDeclaredLimit(capabilityLimits.audio, specLimits.audio),
    },
  };
}

export function promptAdapterContractOf({ image = null, video = null } = {}) {
  const profileContract = (profile) =>
    profile
      ? {
          id: profile.id,
          digest: profile.spec_digest || null,
          status: profile.spec_status || null,
          source: profile.spec_source || null,
        }
      : null;
  const imageProfile = image ? modelPromptProfile(image, { media: "image" }) : null;
  const fl2vaProfile = video?.fl2va ? modelPromptProfile(video.fl2va, { route: "fl2va" }) : null;
  const ref2vaProfile = video?.ref2va ? modelPromptProfile(video.ref2va, { route: "ref2va" }) : null;
  const singleVideoProfile =
    video && !video.fl2va && !video.ref2va ? modelPromptProfile(video) : null;
  const videoProfiles =
    fl2vaProfile || ref2vaProfile
      ? {
          fl2va: profileContract(fl2vaProfile),
          ref2va: profileContract(ref2vaProfile),
        }
      : profileContract(singleVideoProfile);
  const registryVersion =
    [imageProfile, fl2vaProfile, ref2vaProfile, singleVideoProfile]
      .filter(Boolean)
      .map((profile) => profile.registry_version)
      .find((value) => value !== null && value !== undefined) ?? null;
  const payload = {
    version: PROMPT_ADAPTER_VERSION,
    registry_version: registryVersion,
    image: profileContract(imageProfile),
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
    map: "blocking",
    blocking: "blocking",
    "scene-angle": "angle",
    angle: "angle",
    style: "style",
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
      kind: reference.kind || null,
      source,
      file,
      name: reference.name || reference.label || reference.id || null,
      ...(media === "audio" && reference.line_id ? { line_id: reference.line_id } : {}),
      ...(media === "audio" && reference.speaker_id ? { speaker_id: reference.speaker_id } : {}),
      ...(reference.descriptor || reference.anchors
        ? { descriptor: String(reference.descriptor || reference.anchors) }
        : {}),
      purpose,
      retain: requirements?.retain?.filter(Boolean) || [],
      ignore: requirements?.ignore || [],
      ...(reference.duration_seconds !== undefined
        ? { duration_seconds: reference.duration_seconds }
        : {}),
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
  const profile = modelPromptProfile(model, { media });
  const limits = profile.limits;
  const problems = [...manifest.problems];
  for (const type of ["image", "video", "audio"]) {
    if (limits[type] === null || limits[type] === undefined) continue;
    const limit = Math.max(0, Number(limits[type]) || 0);
    const actual = manifest.entries.filter((entry) => entry.media === type);
    if (actual.length > limit) {
      problems.push(
        `${type} 实际参考 ${actual.length} 个，超过模型声明上限 ${limit}；不能静默截断。`,
      );
    }
  }
  if (
    Number.isInteger(profile.total_reference_limit) &&
    profile.total_reference_limit > 0 &&
    manifest.entries.length > profile.total_reference_limit
  ) {
    problems.push(
      `混合参考实际 ${manifest.entries.length} 个，超过模型规范上限 ${profile.total_reference_limit}；不能静默截断。`,
    );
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
  return finalizePrompt([
    "任务：生成一张静止单帧，不是视频分镜，也不复制参考图排版。",
    ...promptSpecLines(profile),
    ...contentLines,
    "逐图参考职责：只提取本图指定信息，禁止把其他图的职责混进来。",
    ...slotReferenceLines(manifest, referenceLabels || profile.reference_labels),
  ].join("\n"), profile);
}

function slotReferenceLines(manifest, labels = {}) {
  return manifest.entries.map((entry) =>
    `${labels[entry.media] ? `${labels[entry.media]} ${manifest.entries.filter((item) => item.media === entry.media).indexOf(entry) + 1}` : entry.slot} = ${entry.source || entry.file}；用途=${entry.purpose}；保留=${entry.retain.join("；")}；忽略=${entry.ignore.join("、") || "未声明内容"}；素材=${entry.file}。`,
  );
}

/** 强首尾帧与多模态参考不是同一套提示词；两者都只描述真实输入。 */
export function buildDedicatedPrompt(profile, input = {}) {
  if (profile?.renderer === "seedance2") return buildSeedance2Prompt(input);
  if (profile?.renderer === "seedance2-fl2va") return buildSeedance2Fl2vaPrompt(input);
  if (profile?.renderer === "minimax-h3-fl2va") return buildMinimaxH3Fl2vaPrompt(input);
  if (profile?.renderer === "minimax-h3-ref2va") return buildMinimaxH3Ref2vaPrompt(input);
  return null;
}

export function adaptShotPrompt({
  profile,
  shot = {},
  manifest,
  contentLines = [],
  referenceLabels = null,
  renderedPrompt = null,
  language = "mixed",
  submit = null,
} = {}) {
  if (manifest.problems.length) throw Object.assign(new Error(manifest.problems.join("\n")), { code: 2 });
  if (renderedPrompt) {
    return finalizePrompt(renderedPrompt, profile, {
      submit: submit || (language === "bilingual" ? "en" : language),
    });
  }
  if (profile.renderer === "seedance2") {
    throw Object.assign(
      new Error(
        `提示词规范 ${profile.id} 需要 Seedance 专用渲染器；通用参考槽模板会丢失 @图片/@视频/@音频 与角色锚定。`,
      ),
      { code: 2 },
    );
  }
  if (profile.renderer === "seedance2-fl2va") {
    throw Object.assign(
      new Error(
        `提示词规范 ${profile.id} 需要 Seedance FL2VA 专用渲染器；通用首尾帧模板会丢失首尾帧对齐和方向锁。`,
      ),
      { code: 2 },
    );
  }
  if (profile.renderer) {
    throw Object.assign(
      new Error(
        `提示词规范 ${profile.id} 需要专用渲染器 "${profile.renderer}"；通用参考槽模板会丢失该模型的字段、参考标签和素材职责。`,
      ),
      { code: 2 },
    );
  }
  const englishOverride = String(shot?.prompt_i18n?.en?.prompt || "").trim();
  if (language === "en") {
    if (!englishOverride) {
      throw Object.assign(
        new Error(
          `提示词规范 ${profile.id} 要求英文版：补 shot.prompt_i18n.en.prompt，脚本不翻译中文模板。`,
        ),
        { code: 2 },
      );
    }
    return finalizePrompt(englishOverride, profile);
  }
  let prompt;
  if (profile.style === "reference-slots") {
    prompt = [
      `任务：${shot.ratio || "9:16"} 单镜参考生成。`,
      ...promptSpecLines(profile),
      "参考定义：每个槽位只承担所列职责，不因上传顺序自动成为首帧。",
      ...slotReferenceLines(manifest, referenceLabels || profile.reference_labels),
      ...(shot.link?.mode === "image-relay" ? ["唯一图片为上一镜可用段末帧。延续姿态、视线、持物手和运动方向，从该动作阶段继续，不重演已完成动作。"] : []),
      "镜头时间线：",
      `起始：${shot.start_state || "按计划首帧"}`,
      `动作：${shot.action || "轻微呼吸与自然微动"}`,
      `结束：${shot.end_state || "稳定落幅"}`,
      ...contentLines,
    ].join("\n");
  } else if (profile.style === "shot-timeline") {
    prompt = [
      `任务：${shot.ratio || "9:16"} 首尾帧约束的单镜生成。`,
      ...promptSpecLines(profile),
      ...slotReferenceLines(manifest, referenceLabels || profile.reference_labels),
      `起始画面：${shot.start_state || "见起始帧"}`,
      `连续动作：${shot.action || "轻微呼吸与自然微动"}`,
      `结束画面：${shot.end_state || "动作完成后的稳定姿态"}`,
      ...contentLines,
    ].join("\n");
  } else {
    throw Object.assign(new Error(`未配置的模型提示词模板：${profile.style}`), { code: 2 });
  }
  if (language === "bilingual") {
    if (!englishOverride) {
      throw Object.assign(
        new Error(
          `提示词规范 ${profile.id} 要求双语对照：补 shot.prompt_i18n.en.prompt，脚本不翻译中文模板。`,
        ),
        { code: 2 },
      );
    }
    const submitLanguage =
      submit ||
      (String(profile.language || "zh").toLowerCase() === "zh" ? "zh" : "en");
    return finalizePrompt(bilingualPrompt(englishOverride, prompt), profile, {
      submit: submitLanguage,
    });
  }
  return finalizePrompt(prompt, profile);
}

function promptSpecLines(profile) {
  const lines = [];
  if (profile?.instructions?.length) {
    lines.push(`模型提示词规范（${profile.id}）：`);
    for (const instruction of profile.instructions) lines.push(`- ${instruction}`);
  }
  if (profile?.language === "en") {
    lines.push("提示词语言：英文；提交前把正文转写为自然英文，专有名词保留原名。");
  } else if (profile?.language === "zh") {
    lines.push("提示词语言：中文。");
  }
  return lines;
}

function finalizePrompt(prompt, profile, { submit = null } = {}) {
  if (profile?.spec_status === "deprecated") {
    throw Object.assign(
      new Error(`提示词规范 ${profile.id} 已标记 deprecated，不能继续生成；换模型或更新规范目录。`),
      { code: 2 },
    );
  }
  if (profile?.negative_mode === "separate") {
    throw Object.assign(
      new Error(
        `提示词规范 ${profile.id} 要求单独的 negative prompt 字段；当前画布节点只有一个 prompt，不能静默合并。`,
      ),
      { code: 2 },
    );
  }
  const pair = splitBilingualPrompt(prompt);
  const judged = submit
    ? submittedPromptOf(prompt, submit)
    : pair
      ? pair.en
      : prompt;
  const contractLanguage = submit && submit !== "mixed"
    ? submit
    : pair
      ? "en"
      : profile?.language || "en";
  const contractProblems = promptContractProblems(profile, judged, {
    language: contractLanguage,
  });
  if (contractProblems.length) {
    throw Object.assign(
      new Error(`提示词不符合 ${profile.id} 的线路合同：\n${contractProblems.map((item) => `- ${item}`).join("\n")}`),
      { code: 2 },
    );
  }
  const length = [...judged].length;
  if (Number.isInteger(profile?.max_chars) && profile.max_chars > 0 && length > profile.max_chars) {
    throw Object.assign(
      new Error(
        `提示词 ${length} 字，超过模型规范 ${profile.id} 的 max_chars=${profile.max_chars}；` +
          "先压缩分镜描述或拆分镜头，不能静默截断。",
      ),
      { code: 2 },
    );
  }
  return prompt;
}
