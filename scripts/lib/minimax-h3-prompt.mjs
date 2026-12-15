import { normalizeMustHit } from "./shot-contract.mjs";
import { bilingualPrompt } from "./prompt-language.mjs";
import { voiceDurationOf } from "./lip-sync.mjs";

/**
 * MiniMax H3 两套官方结构：
 * - FL2VA：首行帧对齐指令 + integrated_multimodal_description /
 *   overall_soundscape / non_diegetic_music；
 * - Ref2VA：subject_definitions / summary / retention_analysis /
 *   detailed_description / overall_soundscape / non_diegetic_music。
 *
 * 英文正文来自分镜的 `prompt_i18n.en`，脚本不做机器翻译；中文版由中文字段
 * 直接装配。语法标签、参考标签、关系标记、任务前缀与运镜词始终保留英文。
 */

const CAMERA_TERMS = [
  [/(环绕)/, "Truck Left combined with Pan Right"],
  [/(弧形|弧线|弧轨)/, "Arc Shot"],
  [/(主观镜头|主观|第一人称|POV)/i, "POV"],
  [/(顺时针旋转|顺时针翻滚|顺时针滚转)/, "Roll Clockwise"],
  [/(逆时针旋转|逆时针翻滚|逆时针滚转)/, "Roll Counterclockwise"],
  [/(固定机位|固定镜头|静止|固定)/, "Static Shot"],
  [/(变焦拉远|拉变焦|zoom\s*out)/i, "Zoom Out"],
  [/(变焦推近|推变焦|zoom\s*in)/i, "Zoom In"],
  [/(?<!变焦)(推近|推进|推镜|急推)/, "Push In"],
  [/(?<!变焦)(拉远|拉出|拉开|急拉)/, "Pull Out"],
  [/(左移)/, "Truck Left"],
  [/(右移)/, "Truck Right"],
  [/(左摇)/, "Pan Left"],
  [/(右摇)/, "Pan Right"],
  [/(上摇|仰摇)/, "Tilt Up"],
  [/(下摇|俯摇)/, "Tilt Down"],
  [/(上升|升起)/, "Pedestal Up"],
  [/(下降|降下|下沉)/, "Pedestal Down"],
  [/(跟拍|跟随)/, "Tracking Shot"],
  [/(剧烈抖动|剧烈晃动|强晃|强抖)/, "Shake Strongly"],
  [/(手持|晃动|抖动)/, "Shake Slightly"],
];

const LANGUAGE_TAG = /[\u4e00-\u9fff]/;
const OFFSCREEN = /^(OS|VO|旁白|画外|画外音)$/i;

const fields = {
  integrated: "integrated_multimodal_description",
  soundscape: "overall_soundscape",
  music: "non_diegetic_music",
  subjects: "subject_definitions",
  summary: "summary",
  retention: "retention_analysis",
  detail: "detailed_description",
};

function text(value) {
  return String(value ?? "").trim();
}

function isInternalId(value) {
  return /^[A-Za-z]{1,6}[-_]?\d{1,4}$/.test(text(value));
}

function characterName(entry, index) {
  const declared = text(entry.name);
  if (declared && !isInternalId(declared)) return declared;
  return `角色${String.fromCharCode(65 + index)}`;
}

function pictureLabel(entries, entry) {
  return `<Picture ${entries.filter((item) => item.media === "image").indexOf(entry) + 1}>`;
}

function mediaLabel(entries, entry) {
  const index = entries.filter((item) => item.media === entry.media).indexOf(entry) + 1;
  return `<${{ image: "Picture", video: "Video", audio: "Audio" }[entry.media]} ${index}>`;
}

function seconds(value) {
  return Math.max(0, Number(value) || 0).toFixed(2);
}

function cameraTerms(move) {
  const source = text(move);
  if (!source) return [];
  const terms = CAMERA_TERMS.filter(([pattern]) => pattern.test(source)).map(([, term]) => term);
  return terms.length > 1 ? terms.filter((term) => term !== "Static Shot") : terms;
}

function cameraSentence(move, zh) {
  const source = text(move);
  if (!source) return "";
  if (LANGUAGE_TAG.test(source)) {
    const terms = cameraTerms(source);
    // 保留原句中的跟拍对象、起落点及多个动作的先后关系。
    if (zh || terms.length !== 1 || !/^(固定机位，)?(小幅|大幅)?(缓慢|快速)?(推近|推进|拉远|变焦推近|变焦拉远)$/.test(source)) {
      return sentence(terms.length ? `${source}（${terms.join(" + ")}）` : source, true);
    }
  }
  const simple = /^(?:locked-off camera, )?(?:(?:slow|fast|quick|slight|small|large|amplitude) )*(push in|pull out|zoom in|zoom out)$/i.exec(source);
  const term = LANGUAGE_TAG.test(source) ? cameraTerms(source)[0] : simple?.[1];
  const verb = { "push in": "pushes in", "pull out": "pulls out", "zoom in": "zooms in", "zoom out": "zooms out" }[term?.toLowerCase()];
  if (!verb) return sentence(source, zh);
  const amplitude = /small|slight|小幅/i.test(source) ? " with small amplitude" : /large|大幅/i.test(source) ? " with large amplitude" : "";
  const speed = /slow|缓慢/i.test(source) ? " at slow speed" : /fast|quick|快速/i.test(source) ? " at fast speed" : "";
  return `The camera ${verb}${amplitude}${speed}.`;
}

function dialectTag(value) {
  return LANGUAGE_TAG.test(text(value)) ? "Chinese" : "English";
}

function sentence(value, zh) {
  const s = text(value);
  if (!s) return "";
  const body = zh ? s : s[0].toUpperCase() + s.slice(1);
  return /[.。!?！？]$/.test(body) ? body : body + (zh ? "。" : ".");
}

function speakerKey(line) {
  return text(line.speaker_id || line.character) || "旁白";
}

function speakerName(line, c, zh, subjects) {
  const key = speakerKey(line);
  const alias = !zh && c.shot?.prompt_i18n?.en?.names?.[key];
  return subjects.get(key) || subjects.get(line.character) || alias || line.character || key;
}

function speakersOf(input) {
  const speakers = new Map();
  for (const line of [...(input.scriptLines?.values() || []), ...(input.spokenLines || [])]) {
    if (!text(line.text)) continue;
    const key = speakerKey(line);
    const speaker = speakers.get(key) || { id: `S${speakers.size + 1}` };
    speaker.identity ||= text(line.speaker_identity);
    speaker.voice ||= text(line.voice_description);
    speakers.set(key, speaker);
  }
  return speakers;
}

function clock(value) {
  return `00:${value.toFixed(3).padStart(6, "0")}`;
}

function offscreenLine(line, c, subjects) {
  const owner = c.lipSync?.mouth_owner || c.shot?.visible_mouth_owner;
  const key = speakerKey(line);
  const subject = subjects.get(key) || subjects.get(line.character);
  return c.lipSync?.lip_mode === "closed" || line.offscreen === true || OFFSCREEN.test(text(line.audio_mode)) ||
    /^(offscreen|phone|pa|vo|os)$/i.test(text(line.source_type)) ||
    (c.shot?.mouth_mode !== "chorus" && owner && ![key, line.character].includes(owner) && (!subject || subjects.get(owner) !== subject));
}

function dialogueLines(c, zh, subjects) {
  const shot = c.shot || {};
  const lines = (c.spokenLines || []).filter((line) => text(line.text));
  if (shot.audio_mode === "mute" || !lines.length) {
    if (!lines.length && !c.shot?.characters?.length && !c.subjectText) return [zh ? "整镜无对白。" : "The shot is dialogue-free."];
    return [zh ? "画内人物双唇自然闭合，整镜无对白。" : "The shot is dialogue-free, with lips naturally closed."];
  }
  const mode = c.lipSync?.lip_mode;
  const chorus = shot.mouth_mode === "chorus";
  const limit = Number(shot.duration || c.duration || 15) + Number(c.handleIn || 0);
  let at = Number(shot.voice_at || 0) + Number(c.handleIn || 0);
  const spoken = lines.map((line, index) => {
    const key = speakerKey(line);
    const speaker = c.speakers.get(key);
    const name = speakerName(line, c, zh, subjects);
    const voice = (!zh && shot.prompt_i18n?.en?.voices?.[key]) ||
      [speaker.identity, speaker.voice].filter(Boolean).join(zh ? "，" : ", ");
    const who = `${name} (${speaker.id})${voice ? zh ? `，${voice}，` : `, with ${voice},` : ""}`;
    const duration = voiceDurationOf(line.line_id, c.voiceManifest);
    const end = duration && Number.isFinite(at) ? at + duration : null;
    const timing = end && end <= limit + 0.001
      ? zh ? `${clock(at)} 至 ${clock(end)}，` : `From ${clock(at)} to ${clock(end)}, `
      : "";
    // 与 build_timeline 的逐句间隔一致；缺少真实时长时不推测后续句子的时间。
    at = end === null ? NaN : end + 0.15;
    const words = `<d>[${dialectTag(line.text)}] ${text(line.text)}</d>`;
    let action;
    if (offscreenLine(line, c, subjects)) {
      action = zh ? `以画外音说道：${words}，此时画内人物双唇闭合。`
        : ` says in an off-screen voiceover: ${words} while the on-screen characters' lips remain completely closed.`;
    } else if (mode === "sync" || mode === "audio-driven") {
      action = zh ? `按后期配音节奏做口型：${words}，句末闭唇。`
        : ` mouths the following line for dubbing: ${words} and closes the lips at the pause.`;
    } else {
      action = zh ? `说道：${words}` : ` says: ${words}`;
    }
    if (line.scenetrans || line.crosses_cut) {
      action += zh ? "台词跨切镜延续 <scenetrans>。" : " Speech continues seamlessly across the cut <scenetrans>.";
    }
    if (line.cutoff || (shot.dialogue_cutoff && index === lines.length - 1)) {
      action += zh ? "片尾截断 <cutoff>。" : " Speech ends at the cut <cutoff>.";
    }
    return `${timing}${who}${action}`;
  });
  if (lines.length > 1 && !chorus) {
    spoken.push(zh ? "仅按上述顺序逐句说一次，前一句结束再接下一句。" : "Deliver only these lines, once each in order, without overlap.");
  }
  if (chorus) spoken.push(zh ? "众人齐声，起止口型同步。" : "The chorus starts and finishes each line in unison.");
  return spoken;
}

function textRule(c, zh) {
  const mode = c.textStrategy || c.shot?.text_strategy || "post";
  const allowed = text(mode === "none" ? "" : mode === "in_image" ? c.shot?.in_image_text : c.printedText || c.shot?.printed_text);
  if (!allowed) {
    return zh ? "画面全程保持无字，所有表面干净，构图中没有字幕或图文叠层。"
      : "The frame stays entirely text-free, with clean surfaces and no captions or overlays.";
  }
  return zh ? `画面唯一可见文字为${mode === "post" ? "道具原有印字" : ""}"${allowed}"，逐字清晰、位置稳定。`
    : `The only visible text is ${mode === "post" ? "the original prop lettering " : ""}"${allowed}", reproduced exactly and held steady.`;
}

function styleOf(c, zh) {
  const style = text(c.styleText).split(/(?:\r?\n|；)避免：/)[0].replace(/\r?\n/g, zh ? "，" : ", ");
  return sentence(style, zh) || (zh ? "电影感实拍。" : "Live-action, cinematic.");
}

function shotBody(c, zh, subjects = new Map()) {
  const d = c.directing || {};
  const entries = c.manifest?.entries || [];
  const frame = entries.find((entry) => entry.kind === "frame");
  const last = entries.find((entry) => entry.kind === "end-frame");
  const relay = frame && c.shot?.link?.mode === "image-relay";
  const opening = c.startFrame ? "<Picture 1>" : frame && pictureLabel(entries, frame);
  const ending = c.endFrame ? `<Picture ${c.startFrame ? 2 : 1}>` : last && pictureLabel(entries, last);
  const hints = (c.hints || []).filter((hint) => !/^(Transition:|转场：|Camera energy|运镜动感)/i.test(hint)
    && !(d.performance && /^(Performance intensity|表演强度)/.test(hint)))
    .map((hint) => hint.replace(/^Performance intensity \d+\/10: /, "The performance is ").replace(/^表演强度 \d+\/10：/, "表演"));
  // 风格库附带的通用文字禁令会覆盖道具印字白名单。画面文字统一交给 textRule。
  const negative = text(c.styleNegative || text(c.styleText).split(/(?:\r?\n|；)避免：/)[1])
    .split(/[、,，]/).map(text).filter((item) => !/^(杂乱文字|水印|字幕|logos?|watermarks?|subtitles?)$/i.test(item))
    .join(zh ? "、" : ", ");
  const names = [...subjects.keys()].filter((name) => name.length > 1).sort((a, b) => b.length - a.length);
  const link = (value) => {
    let result = text(value);
    for (const name of names) {
      const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(`(?<![a-zA-Z0-9_])${pattern}(?![a-zA-Z0-9_])`, "g"), subjects.get(name));
    }
    return result;
  };
  const visible = normalizeMustHit({ must_hit: c.mustHit }).map(link).join(zh ? "、" : ", ");
  const locationDefined = entries.some((entry) => entry.kind === "location" && entry.purpose === "space");
  const allCastDefined = c.shot?.characters?.length && c.shot.characters.every((id) => subjects.has(id));
  const parts = [
    opening && (relay
      ? zh ? `承接 ${opening} 中未完的动作，保持视线与运动方向。` : `Continue the movement from ${opening} with matching gaze and direction.`
      : zh ? `开场沿用 ${opening} 的姿态和构图。` : `The shot opens in the pose and framing of ${opening}.`),
    ...[d.framing, locationDefined ? null : c.sceneText, d.lighting, allCastDefined ? null : c.subjectText, c.propText, c.startState].map((part) => sentence(link(part), zh)),
    cameraSentence(c.cameraMove, zh),
    ...[c.action, d.focus, c.midState, d.performance].map((part) => sentence(link(part), zh)),
    ...dialogueLines(c, zh, subjects),
    sentence(link(c.endState), zh),
    ending && (zh ? `姿态与构图逐步落到 ${ending}。` : `Pose and framing settle into ${ending}.`),
    ...hints,
    negative && sentence(zh ? `避免${negative}` : `Avoid ${negative}`, zh),
    visible && sentence(zh ? `画面中清晰可见${visible}` : `The frame clearly shows the following: ${visible}`, zh),
    textRule(c, zh),
  ];
  if (Number(c.actionBeats) > 1) {
    parts.push(zh
      ? `一个连续镜头内完成 ${Math.floor(Number(c.actionBeats))} 个可观察节拍，动作连贯不断。`
      : `Within this single continuous shot, complete ${Math.floor(Number(c.actionBeats))} observable beats in a seamless flow.`);
  } else {
    parts.push(zh ? "全程一镜到底，保持原有出镜人物。" : "Keep one continuous take with the established cast.");
  }
  return parts.filter(Boolean);
}

/** 英文正文只从 prompt_i18n.en 读取；缺字段时保留原值，由分镜闸门提前阻断。 */
function englishContent(input) {
  const en = input.shot?.prompt_i18n?.en || {};
  const pick = (key, fallback) => text(en[key]) || fallback;
  return {
    ...input,
    styleText: pick("style", input.styleText),
    styleNegative: pick("style_negative", pick("avoid", input.styleNegative)),
    subjectText: pick("subject", input.subjectText),
    sceneText: pick("scene", input.sceneText),
    propText: pick("props", input.propText),
    startState: pick("start_state", input.startState),
    action: pick("action", input.action),
    midState: pick("mid_state", input.midState),
    cameraMove: pick("camera_move", pick("camera", input.cameraMove)),
    endState: pick("end_state", input.endState),
    directing: {
      focus: pick("focus", input.directing?.focus),
      framing: pick("framing", input.directing?.framing),
      lighting: pick("lighting", input.directing?.lighting),
      performance: pick("performance", input.directing?.performance),
    },
    soundDesign: pick("sound", input.soundDesign),
    mustHit:
      Array.isArray(en.must_hit) && en.must_hit.length ? en.must_hit : input.mustHit,
    hints:
      Array.isArray(en.hints) && en.hints.length ? en.hints : input.hintsEn || input.hints,
  };
}

function assetId(entry) {
  return text(entry.id || entry.source?.split(":")[1]);
}

function englishDescriptor(entry, en, fallback) {
  const map = en?.subject_descriptors || en?.subjects || {};
  const picked =
    map[assetId(entry)] || map[entry.name] || map[entry.source] || map[entry.slot];
  return text(picked) || fallback;
}

function fl2vaAlignment({ startFrame, endFrame, end }) {
  if (startFrame && endFrame) {
    return `How the reference pictures align with the target video — Picture 1 (from [Shot 1]) aligns with the 0.00-second mark of the target video; Picture 2 (from [Shot 1]) aligns with the ${end}-second mark of the target video.`;
  }
  if (startFrame) {
    return "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.";
  }
  if (endFrame) {
    return `How the reference pictures align with the target video — <Picture 1> (from [Shot 1]) aligns with the ${end}-second mark of the target video.`;
  }
  return "";
}

function renderFl2va(input, language, contentLanguage) {
  const c = contentLanguage === "en" ? englishContent(input) : input;
  const zh = language === "zh";
  const end = seconds(input.duration || input.shot?.gen_duration || input.shot?.duration);
  const alignment = fl2vaAlignment({ startFrame: input.startFrame, endFrame: input.endFrame, end });
  return [
    alignment || null,
    alignment ? "" : null,
    `${fields.integrated}: [Shot 1] ${[styleOf(c, zh), ...shotBody(c, zh)].join(zh ? "" : " ")}`,
    "",
    `${fields.soundscape}: ${text(c.soundDesign) || (zh ? "自然环境声与物理动作声贯穿本镜。" : "Natural ambience and physical action sounds continue throughout the shot.")}`,
    `${fields.music}: N/A`,
  ].filter((item) => item !== null).join("\n");
}

function renderRef2va(input, language, contentLanguage) {
  const c = contentLanguage === "en" ? englishContent(input) : input;
  const en = input.shot?.prompt_i18n?.en || {};
  const zh = language === "zh";
  const entries = input.manifest?.entries || [];
  const images = entries.filter((entry) => entry.media === "image");
  const videos = entries.filter((entry) => entry.media === "video");
  const audios = entries.filter((entry) => entry.media === "audio");
  const definitions = [];
  const retention = [];
  const characterSubjects = new Map();
  const speakers = c.speakers;
  let subjects = 0;
  let characters = 0;

  for (const entry of images) {
    const picture = pictureLabel(entries, entry);
    if (entry.kind === "frame" && input.shot?.link?.mode === "image-relay") {
      definitions.push(zh ? `${picture} 是上一镜可用段末帧，用于承接动作。` : `${picture} is the last usable frame of the previous shot, used as a visual reference.`);
      retention.push(zh
        ? `${picture}：partially_preserved - 延续姿态、视线、持物手和运动方向，按新动作推进，不重演已完成动作。`
        : `${picture}: partially_preserved - Keep pose, gaze, the hand holding each prop and motion direction. Advance with the new action without replaying the previous one.`);
      continue;
    }
    if (entry.kind === "frame") {
      definitions.push(
        zh
          ? `${picture} 是 [Shot 1] 的首帧，确定开场构图与主体姿态。`
          : `${picture} establishes the framing and pose in the first frame of [Shot 1].`,
      );
      retention.push(
        zh
          ? `${picture}（[Shot 1] 首帧）：fully_preserved - 开场构图与主体状态被保留。`
          : `${picture} ([Shot 1] first frame): fully_preserved - the opening composition and subject state are kept.`,
      );
      continue;
    }
    if (entry.kind === "end-frame") {
      definitions.push(
        zh
          ? `${picture} 是 [Shot 1] 的尾帧，确定落幅与最终姿态。`
          : `${picture} establishes the framing and pose in the final frame of [Shot 1].`,
      );
      retention.push(
        zh
          ? `${picture}（[Shot 1] 尾帧）：fully_preserved - 结束构图与道具状态被保留。`
          : `${picture} ([Shot 1] final frame): fully_preserved - the ending composition and prop state are kept.`,
      );
      continue;
    }
    if (entry.purpose === "composition") {
      definitions.push(zh ? `${picture} 仅提供 [Shot 1] 的构图。` : `${picture} guides the framing of [Shot 1].`);
      retention.push(zh ? `${picture}: weak_reference - 只借景别、画面重心与前后景关系。` : `${picture}: weak_reference - borrow only shot scale, visual balance and depth.`);
      continue;
    }
    subjects += 1;
    const subject = `<Subject ${subjects}>`;
    const descriptor = text(entry.descriptor);
    if (["angle", "blocking"].includes(entry.purpose)) {
      const use = entry.purpose === "blocking"
        ? zh ? "人物站位、路线与轴线" : "blocking, movement paths and axis"
        : zh ? "视角、空间透视与固定光向" : "viewpoint, perspective and fixed lighting direction";
      definitions.push(zh ? `${subject} 取自 ${picture} 的${use}。` : `${subject} defines the ${use} from ${picture}.`);
      retention.push(`${subject}: partially_preserved - ${use}${zh ? "。" : "."}`);
      continue;
    }
    if (entry.kind === "character" && entry.purpose !== "style") {
      const name = characterName(entry, characters);
      characters += 1;
      characterSubjects.set(name, subject);
      const id = assetId(entry);
      if (id) characterSubjects.set(id, subject);
      const alias = contentLanguage === "en" && text(en.names?.[id]);
      if (alias) characterSubjects.set(alias, subject);
      const line = input.shot?.audio_mode !== "mute" && input.spokenLines?.find((item) =>
        [item.character, item.speaker_id].some((v) => v && characterSubjects.get(v) === subject));
      const sid = line && speakers.get(speakerKey(line))?.id;
      const person = `${alias || name}${sid ? ` (${sid})` : ""}`;
      const fallback = descriptor || (images.filter((item) => item.kind === "character").length === 1 && text(c.subjectText)) || name;
      const described = contentLanguage === "en"
        ? englishDescriptor(entry, en, fallback)
        : fallback;
      definitions.push(
        zh
          ? `${subject} 是 ${picture} 中的${person}，${described}。`
          : `${subject} is ${person} from ${picture}, with ${described}.`,
      );
    } else if (entry.kind === "location" && entry.purpose !== "style") {
      const fallback = descriptor || text(c.sceneText) || "the planned space";
      const described = contentLanguage === "en"
        ? englishDescriptor(entry, en, fallback)
        : fallback;
      definitions.push(
        zh
          ? `${subject} 是 ${picture} 中的环境，包含${described}。`
          : `${subject} is the environment shown in ${picture}, featuring ${described}.`,
      );
    } else if (entry.kind === "prop" && entry.purpose !== "style") {
      const fallback = descriptor || text(c.propText) || "a consistent shape, material, and color";
      const described = contentLanguage === "en"
        ? englishDescriptor(entry, en, fallback)
        : fallback;
      definitions.push(
        zh
          ? `${subject} 是 ${picture} 中的关键道具，${described}。`
          : `${subject} is the key prop shown in ${picture}, ${described}.`,
      );
    } else {
      definitions.push(
        zh
          ? `${subject} 是从 ${picture} 提取的视觉风格参考。`
          : `${subject} is the visual style reference taken from ${picture}.`,
      );
    }
    const marker = entry.purpose === "style" ? "weak_reference" : "fully_preserved";
    const meaning = {
      identity: zh ? "只保留面部、发型、体型与服装" : "keep only facial identity, hair, build and wardrobe",
      space: zh ? "保留空间布局、陈设与光向" : "retain the layout, furniture positions and light direction",
      state: zh ? "保留形状、材质、颜色与当前状态" : "keep shape, material, color and current state",
      style: zh ? "只借鉴色彩、材质与光线质感" : "borrow only palette, textures and lighting",
    }[entry.purpose] || (zh ? "保留指定特征" : "retain the specified features");

    retention.push(
      zh
        ? `${subject}（出现在 [Shot 1]）：${marker} - ${meaning}。`
        : `${subject} (appears in [Shot 1]): ${marker} - ${meaning}.`,
    );
  }

  for (const entry of videos) {
    const label = mediaLabel(entries, entry);
    if (entry.purpose === "continuation") {
      definitions.push(
        zh
          ? `${label} 是目标视频续写的源视频。`
          : `${label} is the source video that the target video continues from.`,
      );
      retention.push(
        zh
          ? `${label}（续写源）：partially_preserved - 动作从源视频结尾继续，身份、服装与空间被保留。`
          : `${label} (continuation source): partially_preserved - the action continues from the source ending while identity, wardrobe, and space are kept.`,
      );
    } else {
      definitions.push(
        zh
          ? `${label} 是运镜、节奏与镜头结构参考。`
          : `${label} is the camera-motion, pacing, and shot-structure reference.`,
      );
      retention.push(
        zh
          ? `${label}（运镜与节奏结构）：weak_reference - 只借用运动节奏与镜头方向。`
          : `${label} (camera and pacing structure): weak_reference - only motion rhythm and camera direction are borrowed.`,
      );
    }
  }

  for (const entry of audios) {
    const label = mediaLabel(entries, entry);
    const lines = input.shot?.audio_mode === "mute" ? [] : (input.spokenLines || []).filter((line) => text(line.text));
    const sourceLine = input.scriptLines?.get(entry.line_id) || lines.find((line) => entry.line_id && line.line_id === entry.line_id);
    const target = entry.speaker_id || (sourceLine && speakerKey(sourceLine));
    const targetSubject = characterSubjects.get(target);
    const bound = target ? lines.find((line) => [speakerKey(line), line.character].some((name) =>
      name === target || (targetSubject && characterSubjects.get(name) === targetSubject)))
      : new Set(lines.map(speakerKey)).size === 1 ? lines[0] : null;
    if (!bound && lines.length) throw Object.assign(new Error(`${label} 无法唯一绑定本镜说话人，请在 audio_reference 指定目标 speaker_id。`), { code: 2 });
    const key = bound && speakerKey(bound);
    const speaker = bound && speakerName(bound, c, zh, characterSubjects);
    const who = speaker ? `${speaker} (${speakers.get(key).id})` : null;

    if (entry.purpose === "lipsync" && bound && !c.lipSync?.lipsync_downgraded && !offscreenLine(bound, c, characterSubjects)) {
      definitions.push(zh ? `${label} 是 ${who} 的口型参考。` : `${label} is the lip-sync reference for ${who}.`);
      retention.push(
        zh
          ? `${label}: reference - 嘴部动作跟随参考音频；不复制其中台词。`
          : `${label}: reference - mouth movement follows the reference audio; its words are not copied.`,
      );
    } else if (entry.purpose === "continuation") {
      definitions.push(
        who
          ? zh ? `${label} 是 ${who} 的音频连续性参考。` : `${label} is the audio-continuity reference for ${who}.`
          : zh ? `${label} 是音频连续性参考。` : `${label} is the audio-continuity reference.`,
      );
      retention.push(
        zh
          ? `${label}: reference - 只延续结尾语速、气息与情绪。`
          : `${label}: reference - only the ending pace, breath, and emotion are continued.`,
      );
    } else {
      definitions.push(
        who
          ? zh ? `${label} 是 ${who} 的音色参考。` : `${label} is the voice-timbre reference for ${who}.`
          : zh ? `${label} 是说话人的音色参考。` : `${label} is the voice-timbre reference for the speaker.`,
      );
      retention.push(
        zh
          ? `${label}: reference - 只借用音色、音高与表达，台词以本镜原文为准。`
          : `${label}: reference - borrow only timbre, pitch and delivery, never the source words.`,
      );
    }
  }

  const taskTypes = [];
  if (videos.some((entry) => entry.purpose === "continuation")) taskTypes.push("video continuation");
  const relay = input.shot?.link?.mode === "image-relay";
  if (images.some((entry) => entry.kind === "end-frame" || (!relay && entry.kind === "frame"))) taskTypes.push("keyframe completion");
  if (relay || images.some((entry) => !["frame", "end-frame"].includes(entry.kind)) || videos.some((entry) => entry.purpose !== "continuation")) taskTypes.push("reference generation");
  if (audios.length) taskTypes.push("audio reference");
  if (!taskTypes.length) taskTypes.push("reference generation");

  const summary = [
    `[${taskTypes.join(" + ")}]`,
    sentence(c.action || c.startState || c.subjectText, zh),
    videos.some((entry) => entry.purpose === "continuation")
      ? zh
        ? "新动作从参考视频结尾继续。"
        : "The new action continues from the ending of the reference video."
      : videos.length
        ? zh
          ? "镜头节奏跟随参考视频，但不复制其中主体与场景。"
          : "Camera rhythm follows the reference video without copying its subject or scene."
        : "",
  ]
    .filter(Boolean)
    .join(" ");

  const detail = shotBody(c, zh, characterSubjects);

  return [
    `${fields.subjects}:`,
    definitions.length
      ? definitions.join("\n")
      : zh
        ? "没有外部参考单元；按镜头描述生成。"
        : "No external reference units; generate from the shot description.",
    "",
    `${fields.summary}:`,
    summary,
    "",
    `${fields.retention}:`,
    retention.length
      ? retention.join("\n")
      : zh
        ? "没有需要分析的参考保留关系。"
        : "No reference retention to analyse.",
    "",
    `${fields.detail}:`,
    styleOf(c, zh),
    `[Shot 1] ${detail.join(zh ? "" : " ")}`,
    "",
    `${fields.soundscape}: ${
      text(c.soundDesign) ||
      (zh
        ? "自然环境声与物理动作声贯穿本镜。"
        : "Natural ambience and physical action sounds continue throughout the shot.")
    }`,
    `${fields.music}: N/A`,
  ].join("\n");
}

function renderWithLanguage(build, input, language, contentLanguage) {
  input = { ...input, speakers: speakersOf(input) };
  if (language === "zh") return build(input, "zh", "raw");
  const en = build(input, "en", contentLanguage);
  return language === "bilingual" ? bilingualPrompt(en, build(input, "zh", "raw")) : en;
}

export function buildMinimaxH3Fl2vaPrompt(input = {}) {
  const language = input.language || "mixed";
  return renderWithLanguage(
    renderFl2va,
    input,
    language,
    language === "en" || language === "bilingual" ? "en" : "raw",
  );
}

export function buildMinimaxH3Ref2vaPrompt(input = {}) {
  const language = input.language || "mixed";
  return renderWithLanguage(
    renderRef2va,
    input,
    language,
    language === "en" || language === "bilingual" ? "en" : "raw",
  );
}
