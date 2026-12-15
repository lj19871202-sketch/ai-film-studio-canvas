import { mustHitPromptLine } from "./shot-contract.mjs";
import { bilingualPrompt } from "./prompt-language.mjs";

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
  [/(变焦)/, "Zoom In"],
  [/(推近|推进|推镜|推)/, "Push In"],
  [/(拉远|拉出|拉开)/, "Pull Out"],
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

const FIELD_NAMES = {
  en: {
    integrated: "integrated_multimodal_description",
    soundscape: "overall_soundscape",
    music: "non_diegetic_music",
    subjects: "subject_definitions",
    summary: "summary",
    retention: "retention_analysis",
    detail: "detailed_description",
  },
  zh: {
    integrated: "多模态整合描述",
    soundscape: "整体声景",
    music: "非剧情音乐",
    subjects: "主体定义",
    summary: "概要",
    retention: "保留分析",
    detail: "详细描述",
  },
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
  return [...new Set(CAMERA_TERMS.filter(([pattern]) => pattern.test(source)).map(([, term]) => term))];
}

function cameraModifiers(source) {
  const value = text(source);
  const en = [];
  const zh = [];
  if (/(大幅|大范围|猛烈|剧烈)/.test(value)) {
    en.push("with large amplitude");
    zh.push("大幅");
  } else if (/(小幅|轻微|微动|缓慢)/.test(value)) {
    en.push("with small amplitude");
    zh.push("小幅");
  }
  if (/(快速|加快|急推|急拉|快)/.test(value)) {
    en.push("at fast speed");
    zh.push("快速");
  } else if (/(缓慢|慢|缓)/.test(value)) {
    en.push("at slow speed");
    zh.push("慢速");
  }
  return { en, zh };
}

function cameraSentence(move, language, { annotate = false } = {}) {
  const source = text(move);
  if (!source) return "";
  const ascii = !/[\u0080-\uffff]/.test(source);
  if (ascii) {
    return language === "zh"
      ? `镜头运动：${source}。`
      : `The camera movement is ${source}.`;
  }
  const terms = cameraTerms(source);
  // “固定机位 + 推近”描述的是底座稳定、镜头前移；同时写 Static Shot
  // 会让 H3 收到互相抵消的两个指令。
  const primary = terms.length > 1 ? terms.filter((term) => term !== "Static Shot") : terms;
  const chosen = primary.length ? primary : terms;
  if (!chosen.length) {
    return language === "zh"
      ? `镜头运动：${source}。`
      : `The camera movement is ${source}.`;
  }
  const modifiers = cameraModifiers(source);
  if (annotate && language === "en") {
    return `The camera uses ${chosen.join(" + ")}（${source}）.`;
  }
  if (language === "zh") {
    const suffix = modifiers.zh.length ? `，${modifiers.zh.join("、")}` : "";
    return `镜头使用 ${chosen.join(" + ")}${suffix}（${source}）。`;
  }
  const suffix = modifiers.en.length ? ` ${modifiers.en.join(" ")}` : "";
  return `The camera uses ${chosen.join(" + ")}${suffix}.`;
}

function dialectTag(value) {
  return LANGUAGE_TAG.test(text(value)) ? "Chinese" : "English";
}

function dialogueLines(spokenLines = [], { language = "en", shot = {} } = {}) {
  const ids = new Map();
  return spokenLines
    .filter((line) => text(line?.text))
    .map((line) => {
      const name = text(line.character) || "旁白";
      if (!ids.has(name)) ids.set(name, ids.size + 1);
      const id = ids.get(name);
      const identity = text(line.speaker_identity || line.voice_description);
      const who = identity ? `${identity} ${name} (S${id})` : `${name} (S${id})`;
      const lineText = `<d>[${dialectTag(line.text)}] ${text(line.text)}</d>`;
      const offscreen = OFFSCREEN.test(text(line.audio_mode)) || line.offscreen === true;
      let sentence;
      if (language === "zh") {
        sentence = offscreen
          ? `${who} 以画外音说道：${lineText}，画内角色嘴唇保持完全闭合。`
          : `${who} 说道：${lineText}`;
      } else {
        sentence = offscreen
          ? `${who} says in an off-screen voiceover: ${lineText} while the on-screen characters' lips remain completely closed.`
          : `${who} says: ${lineText}`;
      }
      if (line.scenetrans === true || line.crosses_cut === true) {
        sentence +=
          language === "zh"
            ? " 台词跨切镜连续 <scenetrans>。"
            : " The dialogue continues seamlessly across the cut <scenetrans>.";
      }
      if (line.cutoff === true || shot.dialogue_cutoff === true) {
        sentence +=
          language === "zh"
            ? " 台词在视频结尾被截断 <cutoff>。"
            : " The speech is cut off by the end of the video <cutoff>.";
      }
      return sentence;
    });
}

function textRule(printedText, textStrategyPrompt, language) {
  if (textStrategyPrompt) return textStrategyPrompt;
  if (language === "zh") {
    return printedText
      ? `画面中只允许保留道具上已印好的“${printedText}”；逐字保留，不新增其他文字。`
      : "画面中不得出现字幕、标题、logo、水印、数字或 UI 文字。";
  }
  return printedText
    ? `The only on-screen text allowed is the pre-printed "${printedText}"; keep it exactly as-is and add no other text.`
    : "No subtitles, captions, logos, watermarks, numbers, or UI text anywhere in the frame.";
}

function hardRules({
  mustHit,
  hints,
  styleNegative,
  textStrategyPrompt,
  printedText,
  actionBeats,
  language,
  rulesLanguage,
}) {
  if (language === "zh") {
    return [
      mustHitPromptLine({ must_hit: mustHit }, { language: rulesLanguage || "zh" }),
      ...(hints || []),
      styleNegative ? `避免：${styleNegative}。` : "",
      textRule(printedText, textStrategyPrompt, "zh"),
      Number(actionBeats) > 1
        ? `只做一个连续镜头，按顺序完成 ${Math.floor(Number(actionBeats))} 个可观察节拍；不切镜，不新增人物。`
        : "只做一个连续镜头；不切镜、不变焦、不新增人物。",
    ].filter(Boolean);
  }
  return [
    mustHitPromptLine({ must_hit: mustHit }, { language: rulesLanguage || "en" }),
    ...(hints || []),
    styleNegative ? `Avoid: ${styleNegative}.` : "",
    textRule(printedText, textStrategyPrompt, "en"),
    Number(actionBeats) > 1
      ? `Keep one continuous shot with ${Math.floor(Number(actionBeats))} observable beats; do not cut or add new characters.`
      : "Keep one continuous shot; do not cut, zoom, or add new characters.",
  ].filter(Boolean);
}

function withPeriod(value) {
  const source = text(value);
  return source && !/[.。!?！？]$/.test(source) ? `${source}.` : source;
}

function sentenceStart(value) {
  const source = text(value);
  return source ? `${source[0].toUpperCase()}${source.slice(1)}` : source;
}

/** 英文正文只从 prompt_i18n.en 读取；缺字段时保留原值，由分镜闸门提前阻断。 */
function englishContent(input) {
  const en = input.shot?.prompt_i18n?.en || {};
  const pick = (key, fallback) => text(en[key]) || fallback;
  const directing = input.directing || null;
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
    directing: directing
      ? {
          ...directing,
          focus: pick("focus", directing.focus),
          framing: pick("framing", directing.framing),
          lighting: pick("lighting", directing.lighting),
          performance: pick("performance", directing.performance),
          sound: pick("sound", directing.sound),
        }
      : directing,
    soundDesign: pick("sound", input.soundDesign),
    mustHit:
      Array.isArray(en.must_hit) && en.must_hit.length ? en.must_hit : input.mustHit,
    printedText: pick("printed_text", input.printedText),
    hints:
      Array.isArray(en.hints) && en.hints.length ? en.hints : input.hintsEn || input.hints,
    textStrategyPrompt: input.textStrategyPromptEn || input.textStrategyPrompt,
  };
}

function englishDescriptor(entry, en, fallback) {
  const map = en?.subject_descriptors || en?.subjects || {};
  const picked =
    map[entry.name] || map[entry.source] || map[entry.slot] || map[entry.id];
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
  const fields = FIELD_NAMES[language];
  const c = contentLanguage === "en" ? englishContent(input) : input;
  const end = seconds(
    input.duration || input.shot?.gen_duration || input.shot?.duration,
  );
  const alignment = fl2vaAlignment({
    startFrame: input.startFrame,
    endFrame: input.endFrame,
    end,
  });
  const directing = c.directing || null;
  const body = [
    withPeriod(sentenceStart(c.styleText)) ||
      (language === "zh" ? "实拍，电影感。" : "Live-action, cinematic."),
    c.subjectText
      ? language === "zh"
        ? `主体：${text(c.subjectText)}。`
        : `The subject: ${text(c.subjectText)}.`
      : "",
    c.sceneText
      ? language === "zh"
        ? `环境：${text(c.sceneText)}。`
        : `The environment: ${text(c.sceneText)}.`
      : "",
    c.propText
      ? language === "zh"
        ? `关键道具：${text(c.propText)}。`
        : `Key props: ${text(c.propText)}.`
      : "",
    c.startState
      ? language === "zh"
        ? `起始：${text(c.startState)}。`
        : `At the start: ${text(c.startState)}.`
      : "",
    c.action
      ? language === "zh"
        ? `连续动作：${text(c.action)}。`
        : `The continuous action: ${text(c.action)}.`
      : "",
    c.midState
      ? language === "zh"
        ? `中段：${text(c.midState)}。`
        : `Midway: ${text(c.midState)}.`
      : "",
    cameraSentence(c.cameraMove, language, {
      annotate: language === "zh" || contentLanguage === "raw",
    }),
    directing?.focus
      ? language === "zh"
        ? `焦点：${text(directing.focus)}。`
        : `Focus: ${text(directing.focus)}.`
      : "",
    directing?.framing
      ? language === "zh"
        ? `构图：${text(directing.framing)}。`
        : `Framing: ${text(directing.framing)}.`
      : "",
    directing?.lighting
      ? language === "zh"
        ? `光线：${text(directing.lighting)}。`
        : `Lighting: ${text(directing.lighting)}.`
      : "",
    directing?.performance
      ? language === "zh"
        ? `表演：${text(directing.performance)}。`
        : `Performance: ${text(directing.performance)}.`
      : "",
    c.endState
      ? language === "zh"
        ? `结束：${text(c.endState)}。`
        : `At the end: ${text(c.endState)}.`
      : "",
    input.endFrame
      ? language === "zh"
        ? "最终帧必须落在 <Picture 2>。"
        : "The final frame must land on <Picture 2>."
      : "",
    ...dialogueLines(input.spokenLines, { language, shot: input.shot || {} }),
    ...hardRules({
      mustHit: c.mustHit,
      hints: c.hints,
      styleNegative: c.styleNegative,
      textStrategyPrompt: c.textStrategyPrompt,
      printedText: c.printedText,
      actionBeats: input.actionBeats,
      language,
      rulesLanguage: contentLanguage === "en" ? "en" : "zh",
    }),
  ].filter(Boolean);

  return [
    alignment,
    alignment ? "" : null,
    `${fields.integrated}: [Shot 1] ${body.join(" ")}`,
    "",
    `${fields.soundscape}: ${
      text(c.soundDesign) ||
      (language === "zh"
        ? "自然环境声与物理动作声贯穿本镜。"
        : "Natural ambience and physical action sounds continue throughout the shot.")
    }`,
    `${fields.music}: N/A`,
  ]
    .filter((item) => item !== null && item !== undefined)
    .join("\n");
}

function renderRef2va(input, language, contentLanguage) {
  const fields = FIELD_NAMES[language];
  const c = contentLanguage === "en" ? englishContent(input) : input;
  const en = input.shot?.prompt_i18n?.en || {};
  const zh = language === "zh";
  const entries = input.manifest.entries || [];
  const images = entries.filter((entry) => entry.media === "image");
  const videos = entries.filter((entry) => entry.media === "video");
  const audios = entries.filter((entry) => entry.media === "audio");
  const definitions = [];
  const retention = [];
  const subjectNames = [];
  const characterSubjects = new Map();
  let subjects = 0;
  let characters = 0;

  for (const entry of images) {
    const picture = pictureLabel(entries, entry);
    if (entry.kind === "frame" && input.shot?.link?.mode === "image-relay") {
      definitions.push(zh ? `${picture} 是上一镜可用段末帧，用于承接动作。` : `${picture} is the last usable frame of the previous shot, used as a visual reference.`);
      retention.push(zh
        ? `${picture}：fully_preserved - 延续姿态、视线、持物手和运动方向，不重演已完成动作。`
        : `${picture}: fully_preserved - Keep pose, gaze, the hand holding each prop and motion direction. Continue without replaying the previous action.`);
      continue;
    }
    if (entry.kind === "frame") {
      definitions.push(
        zh
          ? `${picture} 是 [Shot 1] 的首帧，展示${text(c.startState) || "计划的开场构图"}。`
          : `${picture} is the first frame of [Shot 1], showing ${text(c.startState) || "the planned opening composition"}.`,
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
          ? `${picture} 是 [Shot 1] 的尾帧，展示${text(c.endState) || "计划的结束构图"}。`
          : `${picture} is the final frame of [Shot 1], showing ${text(c.endState) || "the planned ending composition"}.`,
      );
      retention.push(
        zh
          ? `${picture}（[Shot 1] 尾帧）：fully_preserved - 结束构图与道具状态被保留。`
          : `${picture} ([Shot 1] final frame): fully_preserved - the ending composition and prop state are kept.`,
      );
      continue;
    }
    subjects += 1;
    const subject = `<Subject ${subjects}>`;
    const descriptor = text(entry.descriptor);
    if (entry.kind === "character") {
      const name = characterName(entry, characters);
      characters += 1;
      characterSubjects.set(name, subject);
      subjectNames.push(`${subject} (${name})`);
      const fallback = descriptor || text(c.subjectText) || `the identity named ${name}`;
      const described = contentLanguage === "en"
        ? englishDescriptor(entry, en, fallback)
        : fallback;
      definitions.push(
        zh
          ? `${subject} 是 ${picture} 中的人物，具有${described}。`
          : `${subject} is the character shown in ${picture}, with ${described}.`,
      );
    } else if (entry.kind === "location") {
      subjectNames.push(subject);
      const fallback = descriptor || text(c.sceneText) || "the planned space";
      const described = contentLanguage === "en"
        ? englishDescriptor(entry, en, fallback)
        : fallback;
      definitions.push(
        zh
          ? `${subject} 是 ${picture} 中的环境，包含${described}。`
          : `${subject} is the environment shown in ${picture}, featuring ${described}.`,
      );
    } else if (entry.kind === "prop") {
      subjectNames.push(subject);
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
      subjectNames.push(subject);
      definitions.push(
        zh
          ? `${subject} 是从 ${picture} 提取的视觉风格参考。`
          : `${subject} is the visual style reference taken from ${picture}.`,
      );
    }
    const marker = text(entry.purpose) === "style" ? "weak_reference" : "fully_preserved";
    const meaning =
      entry.kind === "character"
        ? zh
          ? "身份、发型、体型与服装被保留"
          : "identity, hair, body shape, and wardrobe are kept"
        : entry.kind === "location"
          ? zh
            ? "空间布局、家具位置与光向被保留"
            : "space layout, furniture positions, and light direction are kept"
          : entry.kind === "prop"
            ? zh
              ? "形状、材质、颜色与当前状态被保留"
              : "shape, material, color, and current state are kept"
            : zh
              ? "声明的风格特征被保留"
              : "the declared style features are kept";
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
    const speaker = input.spokenLines?.[0]?.character
      ? characterSubjects.get(text(input.spokenLines[0].character))
      : null;
    if (entry.purpose === "lipsync") {
      definitions.push(
        speaker
          ? zh
            ? `${label} 是 ${speaker} (S1) 的口型参考。`
            : `${label} is the lip-sync reference for ${speaker} (S1).`
          : zh
            ? `${label} 是画内说话人的口型参考。`
            : `${label} is the lip-sync reference for the on-screen speaker.`,
      );
      retention.push(
        zh
          ? `${label}: reference - 嘴部动作跟随参考音频；不复制其中台词。`
          : `${label}: reference - mouth movement follows the reference audio; its words are not copied.`,
      );
    } else if (entry.purpose === "continuation") {
      definitions.push(
        zh
          ? `${label} 是音频连续性参考。`
          : `${label} is the audio-continuity reference.`,
      );
      retention.push(
        zh
          ? `${label}: reference - 只延续结尾语速、气息与情绪。`
          : `${label}: reference - only the ending pace, breath, and emotion are continued.`,
      );
    } else {
      definitions.push(
        zh
          ? `${label} 是画内说话人的音色参考。`
          : `${label} is the voice-timbre reference for the on-screen speaker.`,
      );
      retention.push(
        zh
          ? `${label}: reference - 只借用音色、音高与表达。`
          : `${label}: reference - only timbre, pitch, and delivery are borrowed.`,
      );
    }
  }

  const taskTypes = [];
  if (videos.some((entry) => entry.purpose === "continuation")) taskTypes.push("video continuation");
  if (input.shot?.link?.mode !== "image-relay" && images.some((entry) => entry.kind === "frame" || entry.kind === "end-frame")) taskTypes.push("keyframe completion");
  if (images.some((entry) => !["frame", "end-frame"].includes(entry.kind))) taskTypes.push("reference generation");
  if (audios.length) taskTypes.push("audio reference");
  if (!taskTypes.length) taskTypes.push("reference generation");

  const summary = [
    `[${taskTypes.join(" + ")}]`,
    zh
      ? `目标视频展示${text(c.subjectText) || "主体"}在${text(c.sceneText) || "计划环境"}中；${text(c.action) || "按计划执行动作"}。`
      : `The target video shows ${text(c.subjectText) || "the main subject"} in ${text(c.sceneText) || "the planned environment"}; ${text(c.action) || "the planned action"}.`,
    subjectNames.length
      ? zh
        ? `参考单元：${subjectNames.join("、")}。`
        : `Reference units: ${subjectNames.join(", ")}.`
      : "",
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
    .join(zh ? "" : " ");

  const detail = [
    withPeriod(sentenceStart(c.styleText)) ||
      (zh ? "实拍，电影感。" : "Live-action, cinematic."),
    subjectNames.length
      ? zh
        ? `本镜包含 ${subjectNames.join("、")}。`
        : `The shot features ${subjectNames.join(", ")}.`
      : "",
    c.startState
      ? zh
        ? `起始为${text(c.startState)}。`
        : `It begins with ${text(c.startState)}.`
      : "",
    c.action
      ? zh
        ? `可见动作：${text(c.action)}。`
        : `The visible action: ${text(c.action)}.`
      : "",
    c.midState
      ? zh
        ? `中段：${text(c.midState)}。`
        : `Midway: ${text(c.midState)}.`
      : "",
    cameraSentence(c.cameraMove, language, {
      annotate: language === "zh" || contentLanguage === "raw",
    }),
    c.directing?.focus
      ? zh
        ? `焦点：${text(c.directing.focus)}。`
        : `Focus: ${text(c.directing.focus)}.`
      : "",
    c.directing?.framing
      ? zh
        ? `构图：${text(c.directing.framing)}。`
        : `Framing: ${text(c.directing.framing)}.`
      : "",
    c.directing?.lighting
      ? zh
        ? `光线：${text(c.directing.lighting)}。`
        : `Lighting: ${text(c.directing.lighting)}.`
      : "",
    c.directing?.performance
      ? zh
        ? `表演：${text(c.directing.performance)}。`
        : `Performance: ${text(c.directing.performance)}.`
      : "",
    c.endState
      ? zh
        ? `结束为${text(c.endState)}。`
        : `It ends with ${text(c.endState)}.`
      : "",
    images.some((entry) => entry.kind === "frame")
      ? zh
        ? "开场与首帧参考一致。"
        : "The opening matches the first-frame reference."
      : "",
    images.some((entry) => entry.kind === "end-frame")
      ? zh
        ? "最终帧落在尾帧参考上。"
        : "The final frame lands on the ending-frame reference."
      : "",
    ...dialogueLines(input.spokenLines, { language, shot: input.shot || {} }),
    ...hardRules({
      mustHit: c.mustHit,
      hints: c.hints,
      styleNegative: c.styleNegative,
      textStrategyPrompt: c.textStrategyPrompt,
      printedText: c.printedText,
      actionBeats: input.actionBeats,
      language,
      rulesLanguage: contentLanguage === "en" ? "en" : "zh",
    }),
  ].filter(Boolean);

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
    `[Shot 1] ${detail.join(" ")}`,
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
  const en = build(input, "en", contentLanguage);
  if (language === "en") return en;
  const zh = build(input, "zh", "raw");
  if (language === "zh") return zh;
  if (language === "bilingual") return bilingualPrompt(en, zh);
  return en;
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
