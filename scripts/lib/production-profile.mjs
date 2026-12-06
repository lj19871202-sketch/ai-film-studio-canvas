/**
 * 把渠道预检的模型能力翻译成分镜可执行的制作约束。
 *
 * 这份 profile 只记录真实声明过的能力：模型没声明时长档位就写 null，
 * 没声明原生音频也写 null；下游必须把 null 当“未知”而不是“支持”。
 */
import { normalizeResolution } from "./output-spec.mjs";

/**
 * 档位声明可能是 768P 这类非标准写法；匹配时必须先按标准档归类，
 * 但优先保留模型真正声明过的字符串。
 */
function resolutionMatches(value, wanted, wantedTier) {
  const text = String(value || "").trim();
  if (!text) return false;
  if (wanted && text.toLowerCase() === wanted.toLowerCase()) return true;
  return Boolean(wantedTier && normalizeResolution(text) === wantedTier);
}

/**
 * 同一条 duration_resolution 里的分辨率档位共享一份时长表；不同条目之间
 * 可能是 720P 只到 10s、1080P 到 15s。只取全局最大会把上限算高，
 * 分镜就会写出实际档位给不了的时长。指定分辨率时按那一条算，
 * 不指定时才退回所有条目的最大值。
 */
export function maxShotSeconds(model, resolution = null) {
  const entries = model?.duration_resolution || [];
  const wanted = String(resolution || "").trim().toLowerCase();
  const wantedTier = normalizeResolution(resolution);
  // 精确档优先：模型同时声明 720P 和 768P 且时长表不同时，
  // 用户选 720P 就只看 720P 那条，不能把 768P 的更长时间也算进来。
  const exact = wanted
    ? entries.filter((entry) =>
        (entry.resolution || []).some(
          (value) => String(value).trim().toLowerCase() === wanted,
        ),
      )
    : [];
  const tier = wanted && !exact.length
    ? entries.filter((entry) =>
        (entry.resolution || []).some(
          (value) => Boolean(wantedTier && normalizeResolution(value) === wantedTier),
        ),
      )
    : [];
  const matched = exact.length ? exact : tier;
  // 模型没声明这个分辨率时退回全局最大值；调用方会用
  // resolution_declared=false 提示“预检档位与实际请求不一致”。
  const scoped = matched.length ? matched : entries;
  let max = null;
  for (const entry of scoped) {
    for (const value of entry.duration || []) {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds > 0) {
        max = max === null ? seconds : Math.max(max, seconds);
      }
    }
  }
  return max;
}

/** 模型是否声明了指定分辨率档位。 */
export function hasResolution(model, resolution) {
  const wanted = String(resolution || "").trim().toLowerCase();
  if (!wanted) return false;
  const wantedTier = normalizeResolution(resolution);
  return (model?.duration_resolution || []).some((entry) =>
    (entry.resolution || []).some((value) =>
      resolutionMatches(value, wanted, wantedTier),
    ),
  );
}

/** 模型声明的分辨率档位，按声明顺序去重。 */
export function resolutionsOf(model) {
  const seen = new Set();
  const list = [];
  for (const entry of model?.duration_resolution || []) {
    for (const value of entry.resolution || []) {
      const text = String(value || "").trim();
      const key = text.toLowerCase();
      if (!text || seen.has(key)) continue;
      seen.add(key);
      list.push(text);
    }
  }
  return list;
}

function resolutionHeight(value) {
  const match = String(value || "").match(/(\d{3,4})\s*[pP]?/);
  return match ? Number(match[1]) : null;
}

/**
 * 没指定档位时，挑最接近 720P 的一档（优先 ≥720 的最低档，其次最高档）。
 * 指定了就必须是模型声明过的档位，不再静默回落到别的档位。
 */
export function resolveResolution(model, requested = null) {
  const available = resolutionsOf(model);
  const wanted = String(requested || "").trim();
  if (wanted) {
    const hit = available.find(
      (item) => item.toLowerCase() === wanted.toLowerCase(),
    );
    if (hit) return { resolution: hit, declared: true, available };
    const wantedTier = normalizeResolution(wanted);
    const tierHit = wantedTier
      ? available.find((item) => normalizeResolution(item) === wantedTier)
      : null;
    return { resolution: tierHit || null, declared: Boolean(tierHit), available };
  }
  if (!available.length) return { resolution: null, declared: false, available };
  const withHeight = available
    .map((item) => ({ item, height: resolutionHeight(item) }))
    .filter((entry) => Number.isFinite(entry.height));
  if (!withHeight.length) return { resolution: available[0], declared: true, available };
  const atLeast = withHeight
    .filter((entry) => entry.height >= 720)
    .sort((a, b) => a.height - b.height);
  if (atLeast.length) {
    return { resolution: atLeast[0].item, declared: true, available };
  }
  const highest = withHeight.sort((a, b) => b.height - a.height)[0];
  return { resolution: highest.item, declared: true, available };
}

export function modeLimit(modes, name) {
  const pattern = new RegExp(`^${name}:(\\d+)$`, "i");
  const found = (modes || [])
    .map(String)
    .map((mode) => mode.match(pattern))
    .find(Boolean);
  return found ? Number(found[1]) : null;
}

export function hasMode(modes, name) {
  return (modes || []).some(
    (mode) => String(mode).toLowerCase() === name.toLowerCase(),
  );
}

export function audioCapabilityOf(model) {
  const modes = model?.modes || [];
  const declared = model?.audio_capability || null;
  return {
    audio_reference:
      hasMode(modes, "audioReference") ||
      modeLimit(modes, "audioReference") !== null,
    audio_reference_limit: modeLimit(modes, "audioReference"),
    native_audio:
      hasMode(modes, "audio") || hasMode(modes, "nativeAudio") ? true : null,
    // audioReference 只说明“能接音频”，不等于模型会按音频驱动唇形。
    // 预检里显式验证过才写 true；没声明就是 null（未知），下游不得当成支持。
    lip_sync: declared?.lip_sync === true ? true : declared?.lip_sync === false ? false : null,
  };
}

export function imageCapabilityOf(model) {
  const modes = model?.modes || [];
  return {
    multi_reference:
      hasMode(modes, "multiReference") ||
      modeLimit(modes, "multiReference") !== null,
    max_reference_images: modeLimit(modes, "multiReference"),
  };
}

export function videoProfileOf(model, resolution = null) {
  if (!model) return null;
  const modes = model.modes || [];
  return {
    spec: model.spec,
    ...(model.prompt_profile || model.promptProfile ? { prompt_profile: model.prompt_profile || model.promptProfile } : {}),
    max_shot_seconds: maxShotSeconds(model, resolution),
    modes,
    dual_frame:
      model.frame_capability?.dual_frame ??
      ["startEndRequired", "startFrameOptional", "endFrameOptional"].some(
        (name) => hasMode(modes, name),
      ),
    image_reference_limit: modeLimit(modes, "imageReference"),
    video_reference_limit: modeLimit(modes, "videoReference"),
    ...audioCapabilityOf(model),
  };
}

const BEAT_SECONDS = 5;
const MAX_ESTIMATED_BEATS = 6;
const STRONG_FRAME_MODES = [
  "endFrameOptional",
  "singleImage",
  "startEndRequired",
];

/**
 * 按单镜最长秒数估算一次请求能承载的动作节拍数。
 *
 * 这是规划用的保守上限（每 5 秒一个节拍，封顶 6），不是模型保证。
 * 分镜里显式写 shot.action_beats 时以显式值为准。
 */
export function estimateBeats(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(
    MAX_ESTIMATED_BEATS,
    Math.max(1, Math.ceil(seconds / BEAT_SECONDS)),
  );
}

/** FL2VA 能钉首帧的槽位；混合参考模型不提供强首帧，返回 null。 */
export function strongFrameModeOf(videoProfile) {
  const modes = videoProfile?.modes || [];
  return STRONG_FRAME_MODES.find((mode) => hasMode(modes, mode)) || null;
}

function motionOf(videoProfile, { referenceVideoMaxSeconds = null } = {}) {
  if (!videoProfile) return null;
  const beats = estimateBeats(videoProfile.max_shot_seconds);
  return {
    max_beats: beats,
    max_beats_estimated: beats !== null,
    camera_max_energy: null,
    camera_types: null,
    // 模型支持原生音频只是能力；本片是否使用由镜头级 native_dialogue 显式决定。
    // 这里两个字段必须分开，否则下游会把“支持”读成“全片默认使用”。
    native_audio_available: videoProfile.native_audio === true,
    native_dialogue: false,
    reference_video_max_seconds: referenceVideoMaxSeconds,
    strong_first_frame: strongFrameModeOf(videoProfile),
  };
}

export function buildProductionProfile({
  route,
  segmentLink,
  image,
  video,
  videoFl2va,
  videoRef2va,
  resolution = "720p",
  videoGenerationResolution = null,
  generatedAt,
  referenceVideoMaxSeconds = 3,
}) {
  const generationResolution = videoGenerationResolution || resolution;
  const profile = {
    generated_at: generatedAt,
    route: String(route || "").trim().toUpperCase() || null,
    segment_link_mode: segmentLink,
    resolution: resolution || null,
    video_generation_resolution: generationResolution || null,
    image: image
      ? { spec: image.spec, ...(image.prompt_profile || image.promptProfile ? { prompt_profile: image.prompt_profile || image.promptProfile } : {}), ...imageCapabilityOf(image) }
      : null,
    video: null,
    max_shot_seconds: null,
    max_shot_seconds_fl2va: null,
    max_shot_seconds_ref2va: null,
    motion_budget: null,
    notes: [],
  };
  if (route !== "A") {
    profile.notes.push(
      route === "B"
        ? "路线 B 没有视频模型；镜头时长只受 storyboard_rules 控制，分镜不能声明尾帧接力或动作无缝连续。"
        : "路线 C 使用实拍素材；镜头时长按素材与剪辑决定。",
    );
    if (route === "B") {
      profile.motion_budget = {
        basis: "no-video-model",
        estimated: false,
        static_only: true,
        max_beats: 0,
        max_beats_fl2va: null,
        max_beats_ref2va: null,
        camera_max_energy: null,
        camera_types: null,
        native_dialogue: false,
        reference_video_max_seconds: null,
        strong_first_frame: null,
        note: "路线 B 只有一张首帧可运镜：分镜按静态构图 + 分层景深写，动作节拍上限为 0。",
      };
    }
    return profile;
  }

  const fl2vaModel =
    segmentLink === "ref2va" ? null : videoFl2va || video || null;
  const ref2vaModel =
    segmentLink === "mixed"
      ? videoRef2va || null
      : segmentLink === "ref2va"
        ? videoRef2va || video || null
        : null;
  if (segmentLink === "mixed") {
    const fl2va = videoProfileOf(fl2vaModel, generationResolution);
    const ref2va = videoProfileOf(ref2vaModel, generationResolution);
    profile.video = { fl2va, ref2va };
    profile.max_shot_seconds_fl2va = fl2va?.max_shot_seconds ?? null;
    profile.max_shot_seconds_ref2va = ref2va?.max_shot_seconds ?? null;
  } else if (segmentLink === "ref2va") {
    const ref2va = videoProfileOf(ref2vaModel, generationResolution);
    profile.video = ref2va;
    profile.max_shot_seconds_ref2va = ref2va?.max_shot_seconds ?? null;
  } else {
    const fl2va = videoProfileOf(fl2vaModel, generationResolution);
    profile.video = fl2va;
    profile.max_shot_seconds_fl2va = fl2va?.max_shot_seconds ?? null;
  }

  const limits = [
    profile.max_shot_seconds_fl2va,
    profile.max_shot_seconds_ref2va,
  ].filter((value) => Number.isFinite(value) && value > 0);
  profile.max_shot_seconds = limits.length ? Math.min(...limits) : null;

  // 混排时 profile.video 是 {fl2va, ref2va}；单路线时直接就是那个模型的 profile。
  const fl2vaMotion =
    segmentLink === "ref2va"
      ? null
      : motionOf(segmentLink === "mixed" ? profile.video?.fl2va : profile.video);
  const ref2vaProfile =
    segmentLink === "mixed"
      ? profile.video?.ref2va
      : segmentLink === "ref2va"
        ? profile.video
        : null;
  // 只有模型真的声明了 videoReference 才记录“尾段参考时长”；
  // 仅参考图模型必须写 null，免得下游去截尾段。
  const ref2vaHasVideoRef =
    (modeLimit(ref2vaProfile?.modes || [], "videoReference") ?? 0) > 0;
  const ref2vaMotion = motionOf(ref2vaProfile, {
    referenceVideoMaxSeconds: ref2vaHasVideoRef ? referenceVideoMaxSeconds : null,
  });
  if (segmentLink === "ref2va") {
    profile.motion_budget = {
      ...ref2vaMotion,
      basis: "duration_estimate",
      estimated: true,
      note: "节拍数按 ceil(单镜最长秒数/5) 估算、封顶 6，是规划上限，不是模型保证；分镜写 shot.action_beats 时以显式值为准。",
      fl2va: null,
      ref2va: ref2vaMotion,
      max_beats_fl2va: null,
      max_beats_ref2va: ref2vaMotion?.max_beats ?? null,
    };
  } else if (segmentLink === "mixed") {
    const nativeAudioAvailable =
      fl2vaMotion?.native_audio_available === true ||
      ref2vaMotion?.native_audio_available === true;
    profile.motion_budget = {
      basis: "duration_estimate",
      estimated: true,
      note: "节拍数按 ceil(单镜最长秒数/5) 估算、封顶 6，是规划上限，不是模型保证；混排按每镜 video_route 取对应路线的 max_beats。原生音频需镜头显式 native_dialogue=true。",
      fl2va: fl2vaMotion,
      ref2va: ref2vaMotion,
      // 混排没有统一的节拍上限，逐镜读 max_beats_fl2va / max_beats_ref2va。
      max_beats: null,
      max_beats_fl2va: fl2vaMotion?.max_beats ?? null,
      max_beats_ref2va: ref2vaMotion?.max_beats ?? null,
      camera_max_energy: null,
      camera_types: null,
      native_audio_available: nativeAudioAvailable,
      native_dialogue: false,
      reference_video_max_seconds: ref2vaMotion?.reference_video_max_seconds ?? null,
      strong_first_frame: fl2vaMotion?.strong_first_frame ?? null,
    };
  } else {
    profile.motion_budget = {
      ...fl2vaMotion,
      basis: "duration_estimate",
      estimated: true,
      note: "节拍数按 ceil(单镜最长秒数/5) 估算、封顶 6，是规划上限，不是模型保证；分镜写 shot.action_beats 时以显式值为准。",
      fl2va: fl2vaMotion,
      ref2va: null,
      max_beats_fl2va: fl2vaMotion?.max_beats ?? null,
      max_beats_ref2va: null,
    };
  }

  if (
    segmentLink === "mixed" &&
    profile.max_shot_seconds_fl2va !== profile.max_shot_seconds_ref2va
  ) {
    profile.notes.push(
      "混排逐镜按 video_route 取对应上限；两个模型时长档位不一致，分镜不能按较短的那个统一写。",
    );
  }
  if (profile.max_shot_seconds === null) {
    profile.notes.push(
      "所选视频模型没有声明时长档位；分镜仍要按真实接口确认单次最长秒数。",
    );
  }
  const videoModels = [
    ["FL2VA", fl2vaModel],
    ["Ref2VA", ref2vaModel],
  ];
  for (const [label, model] of videoModels) {
    if (!model || !generationResolution) continue;
    if (hasResolution(model, generationResolution)) continue;
    profile.notes.push(
      `${label} 模型 ${model.spec} 未声明 ${generationResolution} 档位，时长上限按全部档位计算；生成时实际分辨率可能回落到其他档位，需先确认。`,
    );
  }
  if (resolution && generationResolution && resolution !== generationResolution) {
    profile.notes.push(
      `母版输出保持 ${resolution}；视频生成使用 ${generationResolution}，渲染阶段按母版规格统一。`,
    );
  }
  const audioProfile =
    segmentLink === "mixed"
      ? profile.video?.fl2va || profile.video?.ref2va
      : profile.video;
  if (audioProfile && audioProfile.native_audio === null) {
    profile.notes.push(
      "Toonflow 模型未声明原生音频输出；对白默认按后期配音处理，不把原生对白写进生成承诺。",
    );
  }
  if (ref2vaMotion && ref2vaMotion.reference_video_max_seconds != null) {
    profile.notes.push(
      `Ref2VA 尾段参考视频默认截取 ${referenceVideoMaxSeconds}s（toonflow_bridge --ref2va-tail-seconds 的默认值）；分镜里的连续动作要在这段窗口内可读。`,
    );
  } else if (ref2vaMotion) {
    profile.notes.push(
      "Ref2VA 模型仅声明参考图、不支持参考视频；各镜用本镜计划首帧重新锚定，不截上一镜尾段。",
    );
  }
  return profile;
}
