/**
 * 口型合同：把“这一镜谁说话、谁动嘴、嘴怎么动”收成一处判定。
 *
 * 视频模型不负责最终台词：台词在阶段 6 由 TTS/配音生成。但画面不是
 * 静音插图——嘴部必须给后期音轨留出可信的开合窗口，否则再准的配音
 * 也像后贴的旁白。所以提示词不能一律写“不要口型”，而要按路线分模式：
 *
 * - `audio-driven`：有音频参考且用途为 lipsync，嘴跟随这段音频；
 * - `native`：模型声明原生音频输出，由模型直接出声；
 * - `sync`：后期配音，但画面允许可见开口，用说话的节奏演；
 * - `closed`：本镜不出现可见开口（画外音、电话、背影、静音镜头）。
 */

import { dialogueRuleOf } from "./storyboard-rules.mjs";

export const LIP_MODES = {
  SYNC: "sync",
  CLOSED: "closed",
  NATIVE: "native",
  AUDIO_DRIVEN: "audio-driven",
};

/** 画面外声源：不要求画面里有人对口型。 */
const OFFSCREEN_SOURCES = new Set(["offscreen", "pa", "phone", "vo", "os"]);

function text(value) {
  return String(value ?? "").trim();
}

export function dialogueIdsOf(shot = {}) {
  if (Array.isArray(shot.dialogue_ids)) return shot.dialogue_ids.filter(Boolean);
  if (Array.isArray(shot.dialogue_id)) return shot.dialogue_id.filter(Boolean);
  if (shot.line_id) return [shot.line_id];
  if (shot.dialogue_id) return [shot.dialogue_id];
  return [];
}

/**
 * 模型是否真的声明了原生音频输出。
 *
 * 不同层拿到的对象形状不一样：Toonflow 模型定义用 `mode`，
 * production_profile/channel-plan 用 `modes`，有的预检结果直接给
 * `native_audio`。三种都认，避免同一能力在不同脚本里判定相反。
 */
export function nativeAudioOf(model = null) {
  if (!model || typeof model !== "object") return null;
  if (model.nativeAudio === true || model.native_audio === true) return true;
  const modes = [
    ...(Array.isArray(model.mode) ? model.mode.flat() : []),
    ...(Array.isArray(model.modes) ? model.modes.flat() : []),
  ].map(String);
  return modes.some((mode) => /^(audio|nativeAudio)$/i.test(mode)) ? true : null;
}

/**
 * 模型是否真的按音频驱动唇形。
 *
 * `audioReference` 只代表“能接音频参考”，很多模型只借音色/语气，
 * 不会按音素开合。预检显式声明 `lip_sync` 才认；没声明就是未知，
 * 不能把 `use: "lipsync"` 当成都做得到。
 */
export function lipSyncCapabilityOf(model = null) {
  if (!model || typeof model !== "object") return null;
  if (model.lip_sync === true || model.lipSync === true) return true;
  if (model.lip_sync === false || model.lipSync === false) return false;
  const declared = model.audio_capability;
  if (declared?.lip_sync === true) return true;
  if (declared?.lip_sync === false) return false;
  return null;
}

/**
 * 唯一动嘴主体。
 *
 * 分镜能显式写 `visible_mouth_owner` 最好；没写时从台词说话人推。
 * 一镜多人轮流说话但没写 owner，不能默认“都动嘴”——宁可判歧义，
 * 也不能让模型自由决定谁开口。
 */
export function resolveMouthOwner(shot = {}, spokenLines = []) {
  const declared = text(shot.visible_mouth_owner);
  if (declared) return { owner: declared, source: "declared", ambiguous: false };
  const speakers = [
    ...new Set(
      spokenLines
        .filter((line) => text(line?.source_type).toLowerCase() !== "offscreen")
        .map((line) => text(line?.speaker_id || line?.character))
        .filter(Boolean),
    ),
  ];
  if (speakers.length === 1) {
    return { owner: speakers[0], source: "script", ambiguous: false };
  }
  if (speakers.length > 1) {
    return { owner: null, source: "script", ambiguous: true, speakers };
  }
  return { owner: null, source: "none", ambiguous: false, speakers };
}

/**
 * 台词是否真的需要画面开口。
 * 只要有一句是画面内可见对白，就不能把整镜写成闭嘴。
 */
export function hasVisibleSpeech(spokenLines = []) {
  return spokenLines.some((line) => {
    const source = text(line?.source_type).toLowerCase();
    return !OFFSCREEN_SOURCES.has(source);
  });
}

/** 真实配音时长（秒）；没有配音清单时返回 null，由调用方退回估算。 */
export function voiceDurationOf(lineId, voiceManifest = null) {
  const entries = Array.isArray(voiceManifest)
    ? voiceManifest
    : Array.isArray(voiceManifest?.lines)
      ? voiceManifest.lines
      : [];
  const entry = entries.find((item) => String(item?.line_id) === String(lineId));
  const duration = Number(entry?.duration);
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

/**
 * 语音窗口：优先真实音频，缺失时用台词密度估算，并标明来源。
 * `hold` 是句间换气/停顿，不能算进嘴型开合，但必须落在镜头里。
 */
export function speechWindowOf({ spokenLines = [], voiceManifest = null, rules = null } = {}) {
  const dialogue = dialogueRuleOf(rules || {});
  let seconds = 0;
  let estimated = false;
  for (const line of spokenLines) {
    const real = voiceDurationOf(line?.line_id, voiceManifest);
    if (real !== null) {
      seconds += real;
      continue;
    }
    estimated = true;
    const chars = text(line?.text).replace(/\s/g, "").length;
    seconds += chars / dialogue.cps + dialogue.breath;
  }
  return {
    seconds: Number(seconds.toFixed(2)),
    source: estimated ? "estimated" : "voice-manifest",
  };
}

/**
 * 决定这一镜的口型模式与提示词。
 *
 * 优先级：静音 → 音频驱动 → 显式原生音频 → 可见对白 → 闭口。
 * 画外音/电话/广播即使有台词也归 closed：画面里的人不必对嘴，
 * 但必须把声音绑定到可见声源或明确声明画外。
 *
 * 注意：模型“支持原生音频”只是能力，不等于本片要用它。只要成片仍走
 * 后期配音，就必须按 sync 写口型；否则模型按自己编的语音动嘴，最终
 * 换上 TTS 后口型仍然对不上。原生音频必须由镜头显式 `native_dialogue: true`
 * 选用，且成片音轨要保留该片段原声。
 */
export function resolveLipSync({
  shot = {},
  spokenLines = [],
  voiceManifest = null,
  nativeAudio = null,
  audioReferences = [],
  lipSyncCapability = null,
  rules = null,
} = {}) {
  const lines = spokenLines.filter(Boolean);
  const hasDialogue = lines.length > 0;
  const visibleSpeech = hasVisibleSpeech(lines);
  const requestedLipsync = (audioReferences || []).find(
    (item) => item?.use === "lipsync",
  );
  // 只有预检显式验证过唇形驱动，才允许 lipsync；未知一律降级为 timbre，
  // 仍然接音频，但提示词不能承诺“严格跟随音频开合”，否则成片必然对不上。
  const lipsyncSupported = lipSyncCapability === true;
  const lipsync = requestedLipsync && lipsyncSupported ? requestedLipsync : null;
  const downgraded = Boolean(requestedLipsync && !lipsync);
  const owner = resolveMouthOwner(shot, lines);
  const window = speechWindowOf({ spokenLines: lines, voiceManifest, rules });
  const mouthState = text(shot.non_speaker_mouth_state);
  const audioMode = text(shot.audio_mode).toLowerCase();
  const nativeRequested = shot.native_dialogue === true;
  const needsLipsync = Boolean(requestedLipsync) && !lipsyncSupported;

  let mode = LIP_MODES.CLOSED;
  if (!hasDialogue || audioMode === "mute") {
    mode = LIP_MODES.CLOSED;
  } else if (lipsync) {
    mode = LIP_MODES.AUDIO_DRIVEN;
  } else if (nativeAudio === true && nativeRequested) {
    mode = LIP_MODES.NATIVE;
  } else if (visibleSpeech) {
    mode = LIP_MODES.SYNC;
  } else {
    mode = LIP_MODES.CLOSED;
  }

  return {
    lip_mode: mode,
    mode,
    native_available: nativeAudio === true,
    native_requested: nativeRequested,
    mouth_owner: owner.owner,
    owner_source: owner.source,
    ambiguous: owner.ambiguous,
    speakers: owner.speakers || [],
    visible_speech: visibleSpeech,
    speech_window: window,
    non_speaker_state: mouthState || null,
    audio_reference: (lipsync || requestedLipsync)?.file || null,
    audio_reference_use: lipsync ? "lipsync" : downgraded ? "timbre" : null,
    lipsync_supported: lipSyncCapability,
    lipsync_downgraded: downgraded,
    lipsync_unverified: needsLipsync,
    prompt: promptLineFor({
      mode,
      owner: owner.owner,
      mouthState,
      window,
      hasDialogue,
      visibleSpeech,
    }),
  };
}

function ownerText(owner) {
  return owner ? `由「${owner}」` : "";
}

/** 一条可直接拼进任意提示词的口型硬约束。 */
export function promptLineFor({
  mode,
  owner = null,
  mouthState = "",
  window = null,
  hasDialogue = false,
  visibleSpeech = true,
}) {
  const others = mouthState
    ? `其余角色：${mouthState}。`
    : "其余角色全程闭嘴，不做同步口型。";
  switch (mode) {
    case LIP_MODES.AUDIO_DRIVEN:
      return `口型：${ownerText(owner) || "可见说话者"}的嘴部开合严格跟随 Audio 参考的语音节奏，句间换气与句末闭合；${others}`;
    case LIP_MODES.NATIVE:
      return `口型：${ownerText(owner) || "可见说话者"}按台词自然开口，嘴形与语速一致，句间闭合；只生成这一人的语音，不叠加无关人声。${others}`;
    case LIP_MODES.SYNC:
      return `口型：${ownerText(owner) || "可见说话者"}允许自然开口说话，嘴部开合与后期配音的语速和停顿一致，句中不长时间大张嘴，句末闭合；不生成任何台词文字或字幕。${others}${
        window ? `本镜语音约 ${window.seconds}s（${window.source === "voice-manifest" ? "按已生成配音" : "估算"}），嘴型窗口必须落在镜头内。` : ""
      }`;
    default:
      if (!hasDialogue) return "口型：本镜无对白，所有角色全程闭嘴。";
      if (!visibleSpeech) {
        return `口型：本镜台词来自画外/电话/广播，画面中所有角色全程闭嘴，不得出现对口型的嘴部动作；声音来源在后期的声轨与字幕中交代。${others}`;
      }
      return `口型：本镜不出现可见开口；${others}`;
  }
}

/** 首帧提示词专用：静帧不能提前“说话”，但也不能给一张注定接不上配音的闭嘴脸。 */
export function framePromptLineFor(lip = {}) {
  if (lip.mode === LIP_MODES.SYNC || lip.mode === LIP_MODES.NATIVE) {
    return `口型起点：${
      lip.mouth_owner ? `「${lip.mouth_owner}」` : "说话者"
    }嘴部处于将要开口的起始口型，嘴唇自然闭合或微启，不露齿大笑、不出现说话中途的夸张口型。`;
  }
  if (lip.mode === LIP_MODES.AUDIO_DRIVEN) {
    return "口型起点：说话者嘴部处于自然闭合的起始状态，具体开合由后续音频驱动，静帧不要提前张嘴。";
  }
  return "口型：本帧所有人物嘴唇闭合，不做说话口型。";
}

/**
 * 付费前口型审计。
 *
 * 只拦“生成出来一定没法配”的硬冲突：
 * - 多句台词来自不同可见说话人，却没写唯一的 visible_mouth_owner；
 * - 写了 owner，但 owner 不在本镜 characters 里；
 * - 画外音/电话却要求画面里的人物对口型。
 * 其余（没写 non_speaker_mouth_state、没标 speaker_id）只给建议。
 */
export function validateLipSync(shot = {}, { spokenLines = [] } = {}) {
  const errors = [];
  const warnings = [];
  const id = shot.shot_id || "(未命名镜头)";
  const lines = spokenLines.filter(Boolean);
  if (shot.native_dialogue === true && String(shot.audio_mode || "").toLowerCase() === "mute") {
    errors.push(
      `${id}：native_dialogue=true 表示要用模型原声，但 audio_mode=mute 会把声音丢掉；二者只能留一个。`,
    );
  }
  if (!lines.length) return { errors, warnings };
  if (String(shot.audio_mode || "").toLowerCase() === "mute") {
    warnings.push(
      `${id}：有台词但 audio_mode=mute，只会留字幕不播声音；确认这是有意无声设计。`,
    );
    return { errors, warnings };
  }

  const visible = lines.filter(
    (line) => !OFFSCREEN_SOURCES.has(text(line?.source_type).toLowerCase()),
  );
  const declaredOwner = text(shot.visible_mouth_owner);
  const characters = (shot.characters || []).map(String);
  if (declaredOwner && characters.length && !characters.includes(declaredOwner)) {
    errors.push(
      `${id}：visible_mouth_owner "${declaredOwner}" 不在本镜 characters（${characters.join("、")}）；错人开口是 P0。`,
    );
  }
  const owner = resolveMouthOwner(shot, lines);
  const visibleSpeakers = [
    ...new Set(
      visible
        .map((line) => text(line?.speaker_id || line?.character))
        .filter(Boolean),
    ),
  ];
  const chorus = text(shot.mouth_mode).toLowerCase() === "chorus";
  if (declaredOwner && visibleSpeakers.length > 1 && !chorus) {
    errors.push(
      `${id}：这一镜有 ${visibleSpeakers.length} 个可见说话人（${visibleSpeakers.join(
        "、",
      )}），却用 visible_mouth_owner 指定了「${declaredOwner}」；拆镜，或显式写 mouth_mode="chorus" 表示多人同声。`,
    );
  }
  if (visible.length > 0 && owner.ambiguous) {
    if (!chorus) {
      errors.push(
        `${id}：这一镜有 ${visible.length} 句不同角色的可见对白，却没有唯一的 visible_mouth_owner；同一镜只能一人动嘴，拆镜、写明谁开口，或显式写 mouth_mode="chorus"。`,
      );
    }
  }
  if (
    visible.length > 0 &&
    !owner.owner &&
    !owner.ambiguous &&
    characters.length === 1
  ) {
    // 单人对白能从 script.character 推就推；推不出来说明台词表缺字段。
    errors.push(
      `${id}：可见对白找不到说话人；在 script.json 补 speaker_id/character，或分镜写 visible_mouth_owner。`,
    );
  }
  const hasOffscreen = lines.some((line) =>
    OFFSCREEN_SOURCES.has(text(line?.source_type).toLowerCase()),
  );
  if (hasOffscreen && declaredOwner) {
    errors.push(
      `${id}：台词标为画外/电话/广播，却又指定了 visible_mouth_owner "${declaredOwner}" 对口型；改成画外音反应镜，或把 source_type 改成 visible。`,
    );
  }
  if (
    visible.length > 0 &&
    characters.length > 1 &&
    !text(shot.non_speaker_mouth_state)
  ) {
    warnings.push(
      `${id}：没写 non_speaker_mouth_state；多人同框时补“其他角色闭嘴/侧脸/背对”，否则模型容易让所有人一起动嘴。`,
    );
  }
  const missingSpeaker = lines.filter(
    (line) =>
      !text(line?.speaker_id) &&
      !text(line?.character) &&
      !declaredOwner,
  );
  if (missingSpeaker.length) {
    warnings.push(
      `${id}：${missingSpeaker.map((line) => line.line_id || "台词").join("、")} 没有 speaker_id/character；补上说话人，配音与口型才能对齐。`,
    );
  }
  return { errors, warnings };
}
