import { mustHitPromptLine } from "./shot-contract.mjs";

/**
 * MiniMax H3 两套官方结构：
 * - FL2VA：首行帧对齐指令 + integrated_multimodal_description /
 *   overall_soundscape / non_diegetic_music；
 * - Ref2VA：subject_definitions / summary / retention_analysis /
 *   detailed_description / overall_soundscape / non_diegetic_music。
 * 字段名、参考标签、任务类型与关系标记保持英文；描述正文沿用分镜语言
 * （H3 支持多语言输入），不在脚本里做不可靠的机器翻译。
 */

const CAMERA_TERMS = [
  [/(环绕)/, "Truck Left combined with Pan Right"],
  [/(固定机位|固定镜头|静止|固定)/, "Static Shot"],
  [/(推近|推进|推镜|推)/, "Push In"],
  [/(拉远|拉出|拉开)/, "Pull Out"],
  [/(左移)/, "Truck Left"],
  [/(右移)/, "Truck Right"],
  [/(左摇)/, "Pan Left"],
  [/(右摇)/, "Pan Right"],
  [/(上摇|仰摇)/, "Tilt Up"],
  [/(下摇|俯摇)/, "Tilt Down"],
  [/(升降|升起)/, "Pedestal Up"],
  [/(跟拍|跟随)/, "Tracking Shot"],
  [/(手持|晃动|抖动)/, "Shake Slightly"],
  [/(变焦)/, "Zoom In"],
];

const LANGUAGE_TAG = /[\u4e00-\u9fff]/;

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

function cameraSentence(move) {
  const source = text(move);
  if (!source) return "";
  const terms = [...new Set(CAMERA_TERMS.filter(([pattern]) => pattern.test(source)).map(([, term]) => term))];
  // “固定机位 + 推近”描述的是底座稳定、镜头前移；同时写 Static Shot
  // 会让 H3 收到互相抵消的两个指令。
  const primary = terms.length > 1 ? terms.filter((term) => term !== "Static Shot") : terms;
  const chosen = primary.length ? primary : terms;
  return terms.length
    ? `The camera uses ${chosen.join(" + ")}（${source}）.`
    : `The camera movement is ${source}.`;
}

function dialogueLines(spokenLines = []) {
  const ids = new Map();
  return spokenLines
    .filter((line) => text(line?.text))
    .map((line) => {
      const name = text(line.character) || "旁白";
      if (!ids.has(name)) ids.set(name, ids.size + 1);
      const tag = LANGUAGE_TAG.test(text(line.text)) ? "Chinese" : "English";
      return `${name} (S${ids.get(name)}) says: <d>[${tag}] ${text(line.text)}</d>`;
    });
}

function textRule(printedText, textStrategyPrompt) {
  if (textStrategyPrompt) return textStrategyPrompt;
  return printedText
    ? `The only on-screen text allowed is the pre-printed "${printedText}"; keep it exactly as-is and add no other text.`
    : "No subtitles, captions, logos, watermarks, numbers, or UI text anywhere in the frame.";
}

function hardRules({ mustHit, hints, styleNegative, textStrategyPrompt, printedText, actionBeats }) {
  return [
    mustHitPromptLine({ must_hit: mustHit }),
    ...(hints || []),
    styleNegative ? `Avoid: ${styleNegative}.` : "",
    textRule(printedText, textStrategyPrompt),
    Number(actionBeats) > 1
      ? `Keep one continuous shot with ${Math.floor(Number(actionBeats))} observable beats; do not cut or add new characters.`
      : "Keep one continuous shot; do not cut, zoom, or add new characters.",
  ].filter(Boolean);
}

function withPeriod(value) {
  const source = text(value);
  return source && !/[.。!?！？]$/.test(source) ? `${source}.` : source;
}

export function buildMinimaxH3Fl2vaPrompt({
  shot = {},
  startFrame = null,
  endFrame = null,
  duration = 0,
  styleText = "",
  sceneText = "",
  subjectText = "",
  propText = "",
  startState = "",
  action = "",
  midState = "",
  cameraMove = "",
  endState = "",
  directing = null,
  mustHit = [],
  actionBeats = null,
  soundDesign = "",
  spokenLines = [],
  printedText = "",
  textStrategyPrompt = "",
  hints = [],
  styleNegative = "",
} = {}) {
  const end = seconds(duration || shot.gen_duration || shot.duration);
  const alignment = startFrame && endFrame
    ? `How the reference pictures align with the target video — <Picture 1> (from [Shot 1]) aligns with the 0.00-second mark of the target video; <Picture 2> (from [Shot 1]) aligns with the ${end}-second mark of the target video.`
    : startFrame
      ? "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced."
      : endFrame
        ? `How the reference pictures align with the target video — <Picture 1> (from [Shot 1]) aligns with the ${end}-second mark of the target video.`
        : "";

  const body = [
    withPeriod(styleText) || "Live-action, cinematic.",
    subjectText ? `The subject: ${text(subjectText)}.` : "",
    sceneText ? `The environment: ${text(sceneText)}.` : "",
    propText ? `Key props: ${text(propText)}.` : "",
    startState ? `At the start: ${text(startState)}.` : "",
    action ? `The continuous action: ${text(action)}.` : "",
    midState ? `Midway: ${text(midState)}.` : "",
    cameraSentence(cameraMove),
    directing?.focus ? `Focus: ${text(directing.focus)}.` : "",
    directing?.framing ? `Framing: ${text(directing.framing)}.` : "",
    directing?.lighting ? `Lighting: ${text(directing.lighting)}.` : "",
    directing?.performance ? `Performance: ${text(directing.performance)}.` : "",
    endState ? `At the end: ${text(endState)}.` : "",
    endFrame ? "The final frame must land on <Picture 2>." : "",
    ...dialogueLines(spokenLines),
    ...hardRules({ mustHit, hints, styleNegative, textStrategyPrompt, printedText, actionBeats }),
  ].filter(Boolean);

  return [
    alignment,
    alignment ? "" : null,
    `integrated_multimodal_description: [Shot 1] ${body.join(" ")}`,
    "",
    `overall_soundscape: ${
      text(soundDesign) ||
      "Natural ambience and physical action sounds continue throughout the shot."
    }`,
    "non_diegetic_music: N/A",
  ]
    .filter((item) => item !== null && item !== undefined)
    .join("\n");
}

export function buildMinimaxH3Ref2vaPrompt({
  shot = {},
  manifest,
  subjectText = "",
  sceneText = "",
  propText = "",
  startState = "",
  action = "",
  midState = "",
  cameraMove = "",
  endState = "",
  directing = null,
  mustHit = [],
  actionBeats = null,
  styleText = "",
  styleNegative = "",
  hints = [],
  soundDesign = "",
  spokenLines = [],
  printedText = "",
  textStrategyPrompt = "",
} = {}) {
  const entries = manifest.entries || [];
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
    if (entry.kind === "frame") {
      definitions.push(`${picture} is the first frame of [Shot 1], showing ${text(startState) || "the planned opening composition"}.`);
      retention.push(`${picture} ([Shot 1] first frame): fully_preserved - the opening composition and subject state are kept.`);
      continue;
    }
    if (entry.kind === "end-frame") {
      definitions.push(`${picture} is the final frame of [Shot 1], showing ${text(endState) || "the planned ending composition"}.`);
      retention.push(`${picture} ([Shot 1] final frame): fully_preserved - the ending composition and prop state are kept.`);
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
      definitions.push(`${subject} is the character shown in ${picture}, with ${descriptor || text(subjectText) || `the identity named ${name}`}.`);
    } else if (entry.kind === "location") {
      subjectNames.push(subject);
      definitions.push(`${subject} is the environment shown in ${picture}, featuring ${descriptor || text(sceneText) || "the planned space"}.`);
    } else if (entry.kind === "prop") {
      subjectNames.push(subject);
      definitions.push(`${subject} is the key prop shown in ${picture}, ${descriptor || text(propText) || "with a consistent shape, material, and color"}.`);
    } else {
      subjectNames.push(subject);
      definitions.push(`${subject} is the visual style reference taken from ${picture}.`);
    }
    retention.push(
      `${subject} (appears in [Shot 1]): ${
        text(entry.purpose) === "style" ? "weak_reference" : "fully_preserved"
      } - ${
        entry.kind === "character"
          ? "identity, hair, body shape, and wardrobe are kept"
          : entry.kind === "location"
            ? "space layout, furniture positions, and light direction are kept"
            : entry.kind === "prop"
              ? "shape, material, color, and current state are kept"
              : "the declared style features are kept"
      }.`,
    );
  }

  for (const entry of videos) {
    const label = mediaLabel(entries, entry);
    if (entry.purpose === "continuation") {
      definitions.push(`${label} is the source video that the target video continues from.`);
      retention.push(`${label} (continuation source): partially_preserved - the action continues from the source ending while identity, wardrobe, and space are kept.`);
    } else {
      definitions.push(`${label} is the camera-motion, pacing, and shot-structure reference.`);
      retention.push(`${label} (camera and pacing structure): weak_reference - only motion rhythm and camera direction are borrowed.`);
    }
  }

  for (const entry of audios) {
    const label = mediaLabel(entries, entry);
    const speaker = spokenLines[0]?.character ? characterSubjects.get(text(spokenLines[0].character)) : null;
    if (entry.purpose === "lipsync") {
      definitions.push(
        speaker
          ? `${label} is the lip-sync reference for ${speaker} (S1).`
          : `${label} is the lip-sync reference for the on-screen speaker.`,
      );
      retention.push(`${label}: reference - mouth movement follows the reference audio; its words are not copied.`);
    } else if (entry.purpose === "continuation") {
      definitions.push(`${label} is the audio-continuity reference.`);
      retention.push(`${label}: reference - only the ending pace, breath, and emotion are continued.`);
    } else {
      definitions.push(`${label} is the voice-timbre reference for the on-screen speaker.`);
      retention.push(`${label}: reference - only timbre, pitch, and delivery are borrowed.`);
    }
  }

  const taskTypes = [];
  if (videos.some((entry) => entry.purpose === "continuation")) taskTypes.push("video continuation");
  if (images.some((entry) => entry.kind === "frame" || entry.kind === "end-frame")) taskTypes.push("keyframe completion");
  if (images.some((entry) => !["frame", "end-frame"].includes(entry.kind))) taskTypes.push("reference generation");
  if (audios.length) taskTypes.push("audio reference");
  if (!taskTypes.length) taskTypes.push("reference generation");

  const summary = [
    `[${taskTypes.join(" + ")}]`,
    `The target video shows ${text(subjectText) || "the main subject"} in ${text(sceneText) || "the planned environment"}; ${text(action) || "the planned action"}.`,
    subjectNames.length ? `Reference units: ${subjectNames.join(", ")}.` : "",
    videos.some((entry) => entry.purpose === "continuation")
      ? "The new action continues from the ending of the reference video."
      : videos.length
        ? "Camera rhythm follows the reference video without copying its subject or scene."
        : "",
  ].filter(Boolean).join(" ");

  const detail = [
    withPeriod(styleText) || "Live-action, cinematic.",
    subjectNames.length ? `The shot features ${subjectNames.join(", ")}.` : "",
    startState ? `It begins with ${text(startState)}.` : "",
    action ? `The visible action: ${text(action)}.` : "",
    midState ? `Midway: ${text(midState)}.` : "",
    cameraSentence(cameraMove),
    directing?.focus ? `Focus: ${text(directing.focus)}.` : "",
    directing?.framing ? `Framing: ${text(directing.framing)}.` : "",
    directing?.lighting ? `Lighting: ${text(directing.lighting)}.` : "",
    directing?.performance ? `Performance: ${text(directing.performance)}.` : "",
    endState ? `It ends with ${text(endState)}.` : "",
    images.some((entry) => entry.kind === "frame") ? "The opening matches the first-frame reference." : "",
    images.some((entry) => entry.kind === "end-frame") ? "The final frame lands on the ending-frame reference." : "",
    ...dialogueLines(spokenLines),
    ...hardRules({ mustHit, hints, styleNegative, textStrategyPrompt, printedText, actionBeats }),
  ].filter(Boolean);

  return [
    "subject_definitions:",
    definitions.length ? definitions.join("\n") : "No external reference units; generate from the shot description.",
    "",
    "summary:",
    summary,
    "",
    "retention_analysis:",
    retention.length ? retention.join("\n") : "No reference retention to analyse.",
    "",
    "detailed_description:",
    `[Shot 1] ${detail.join(" ")}`,
    "",
    `overall_soundscape: ${
      text(soundDesign) || "Natural ambience and physical action sounds continue throughout the shot."
    }`,
    "non_diegetic_music: N/A",
  ].join("\n");
}
