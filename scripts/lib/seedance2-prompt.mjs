import { directingPromptLines } from "./directing-fields.mjs";
import { continuousShotPromptLine, mustHitPromptLine } from "./shot-contract.mjs";
import { bilingualPrompt } from "./prompt-language.mjs";

const MEDIA_LABEL = {
  image: "@图片",
  video: "@视频",
  audio: "@音频",
};

export const SEEDANCE_PROMPT_SOFT_LIMIT = 1900;
export const SEEDANCE_DURATION_RANGE = { min: 4, max: 15 };

function text(value) {
  return String(value ?? "").trim();
}

function labelOf(entry, manifest) {
  const same = (manifest.entries || []).filter((item) => item.media === entry.media);
  return `${MEDIA_LABEL[entry.media] || entry.media}${same.indexOf(entry) + 1}`;
}

function safeName(value, fallback = "角色") {
  const name = text(value || fallback)
    .replace(/[<>]/g, "")
    .replace(/\s+/g, "");
  return name || "角色";
}

function isInternalId(value) {
  return /^[A-Za-z]{1,6}[-_]?\d{1,4}$/.test(text(value));
}

/** subjectText 每段以角色名开头，例如“林深，短发，深灰外套”。 */
function characterNamesFrom(subjectText) {
  return text(subjectText)
    .split(/[。；\n]/)
    .map((part) => text(part).split(/[，,：:]/)[0])
    .filter((name) => name && !isInternalId(name));
}

/**
 * 锚定句只写“是谁”，不加长尾解释。
 * 造型里的固定特征单独成一条硬约束，避免锚定句膨胀到几百字。
 */
function splitDescriptor(value, name) {
  const fixed = [];
  const look = [];
  for (const part of text(value)
    .split(/[；;]/)
    .map((item) => text(item))
    .filter(Boolean)) {
    if (/^固定特征[:：]/.test(part)) {
      fixed.push(part.replace(/^固定特征[:：]/, "").trim());
    } else {
      look.push(part);
    }
  }
  const brief = look
    .join("；")
    .replace(/[，,]/g, "、")
    .replace(/、{2,}/g, "、")
    .replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[，,、\\s]*`), "")
    .slice(0, 48)
    .replace(/[，,、]$/, "");
  return { brief, fixed: fixed.filter(Boolean) };
}

function uniqueLines(lines) {
  return [...new Set(lines.map((item) => text(item)).filter(Boolean))];
}

const PHONE_PROP = /(手机|电话|平板|屏幕|电脑|显示器)/;
const PAPER_PROP = /(照片|相片|证件|身份证|护照|信纸|纸条|信封|工牌|门卡|银行卡|车票|机票)/;
const SMALL_PROP = /(手机|电话|平板|屏幕|电脑|显示器|照片|相片|证件|身份证|护照|信纸|纸条|信封|工牌|门卡|银行卡|车票|机票|戒指|硬币)/;
const STYLE_LOCK = /CG|UE5|Unreal|MetaHuman|动捕|动作捕捉|3A|游戏过场|实时渲染|三渲二|赛璐璐|cel\s*shad|水墨|定格|黏土|像素|2D\s*动画|3D\s*动画|动画电影|禁止真人|非真人/i;

/** 风格继承和风格锁定不是一回事：后者只在 CG/UE5/动捕等硬风格要求时单独成段。 */
function splitStyleText(value) {
  const positive = [];
  const negative = [];
  for (const part of text(value)
    .split(/\n|；/)
    .map((item) => text(item))
    .filter(Boolean)) {
    const matched = part.match(/^避免[:：]\s*(.+)$/);
    if (matched) negative.push(matched[1]);
    else positive.push(part);
  }
  return {
    positive: positive.join("；"),
    negative: negative.join("；"),
  };
}

/** Seedance 容易把小道具的信息面自动转向镜头，必须单独锁朝向。 */
function propOrientationRule(propText) {
  const source = text(propText);
  if (!SMALL_PROP.test(source)) return "";
  if (PHONE_PROP.test(source)) {
    return "小道具朝向锁：手机/屏幕类道具必须写清正反面；不需要看屏幕时，屏幕朝向角色手心、桌面或身体，背面朝镜头；需要看屏幕时，只允许指定 UI 和指定文字，禁止正反面同时是屏幕、随机 UI 和随机文字。";
  }
  if (PAPER_PROP.test(source)) {
    return "小道具朝向锁：有信息面的道具必须写清信息面朝向；不需要阅读时信息面朝向角色或桌面，不主动转向镜头；需要阅读时只允许指定文字，禁止随机文字和错误内容。";
  }
  return "小道具朝向锁：戒指、硬币等有正反面的关键道具必须写清朝向和可见面，禁止正反面特征同时出现。";
}

/**
 * Seedance 的参考上传不是“Picture 1..N”槽位表：
 * - 图片统一写 @图片N，单组最多 9 张；
 * - 人物先用固定句式锚定成 <角色名>，后续镜头只复用角色名；
 * - @视频N 必须明确是“延长源”还是“运动结构参考”；
 * - 每个 @音频N 必须说明口型、音色或延续用途。
 * 渲染结果直接提交画布，不能再套通用 reference-slots 外壳。
 */
function buildSeedance2ZhPrompt({
  shot = {},
  manifest,
  subjectText = "",
  sceneText = "",
  propText = "",
  dialogue = "",
  startState = "",
  action = "",
  midState = "",
  cameraMove = "",
  endState = "",
  directing = null,
  mustHit = [],
  actionBeats = null,
  styleText = "",
  styleNote = "",
  styleNegative = "",
  hints = [],
  printedText = "",
  textStrategyPrompt = "",
  lipSync = null,
  soundDesign = "",
} = {}) {
  const entries = manifest.entries || [];
  const images = entries.filter((entry) => entry.media === "image");
  const videos = entries.filter((entry) => entry.media === "video");
  const audios = entries.filter((entry) => entry.media === "audio");
  if (images.length > 9) {
    throw Object.assign(
      new Error(
        `Seedance 单组图片参考 ${images.length} 张，超过 9 张上限；先筛选、合并、转文字约束或拆到下一组，不能静默截断。`,
      ),
      { code: 2 },
    );
  }
  const anchors = [];
  const continuity = [];
  const extensionLines = [];
  const subjectNames = new Map();
  const lockedNames = [];
  const fallbackNames = characterNamesFrom(subjectText);

  if (subjectText) anchors.push(`角色锚定：${subjectText}`);
  for (const entry of images) {
    const label = labelOf(entry, manifest);
    const purpose = text(entry.purpose);
    if (entry.kind === "frame" && shot.link?.mode === "image-relay") {
      anchors.push(`${label} 是上一镜可用段末帧。延续人物姿态、视线、持物手、运动方向与光线，从该动作阶段继续，不重演已完成动作。`);
      continue;
    }
    if (entry.kind === "frame") {
      anchors.push(
        `${label} 是本镜第 0 秒首帧：只锁定构图、人物站位、道具位置、光线方向和空间内外侧；后续动作和段末状态按镜头轨继续，不把首帧当整段。`,
      );
      continue;
    }
    if (entry.kind === "end-frame") {
      anchors.push(`${label} 是本镜结束帧：只锁定落幅构图、姿态和道具状态。`);
      continue;
    }
    if (entry.kind === "character" || purpose === "identity") {
      const declared = text(entry.name);
      const name = safeName(
        declared && !isInternalId(declared)
          ? declared
          : fallbackNames[lockedNames.length] ||
              `角色${String.fromCharCode(65 + lockedNames.length)}`,
      );
      if (!subjectNames.has(name)) {
        subjectNames.set(name, label);
        lockedNames.push(name);
        const { brief, fixed } = splitDescriptor(entry.descriptor, name);
        anchors.push(`将 ${label} 中的${brief || "人物"}定义为 <${name}>。`);
        anchors.push(`${label} 只提供 <${name}> 的身份、外观和服装，不继承该图姿势、构图和背景；后续镜头只写 <${name}>。`);
        if (fixed.length) {
          anchors.push(`${label} 中的 <${name}> 固定特征：${fixed.join("、")}。`);
        }
      } else {
        anchors.push(
          `${label} 只补 <${name}> 的另一视角身份细节，不复制该图姿势、构图和背景。`,
        );
      }
      continue;
    }
    if (entry.kind === "location" || purpose === "space") {
      anchors.push(
        `场景锚定：${label} 只参考空间布局、家具位置、光源方向和时代质感，不继承其中的构图、人物和分镜。`,
      );
      continue;
    }
    if (entry.kind === "map" || entry.kind === "blocking" || purpose === "blocking") {
      anchors.push(
        `${label} 只作调度图参考：只锁人物点位、移动路线、摄影机安全区、轴线和内外侧关系；不参考人物外观、画风、光影或剧情动作。`,
      );
      continue;
    }
    if (
      entry.kind === "scene-angle" ||
      entry.kind === "angle" ||
      purpose === "angle"
    ) {
      anchors.push(
        `${label} 只作场景角度参考：只锁当前拍摄方向、空间透视、门窗和家具相对位置、固定光源方向；不继承人物、人群、剧情动作或第 0 秒构图。`,
      );
      continue;
    }
    if (entry.kind === "prop" || purpose === "state") {
      anchors.push(
        `${label} 是同一件关键道具的外观参考，只补外形、材质、颜色和表面状态，禁止在画面中新增第二个同款道具。`,
      );
      continue;
    }
    if (purpose === "style") {
      anchors.push(`${label} 只参考色彩、材质、光线质感和风格，不复制其中人物、场景和构图。`);
      continue;
    }
    anchors.push(`${label} 作为补充参考：只取它明确承担的用途，不继承构图和无关内容。`);
  }

  for (const entry of videos) {
    const label = labelOf(entry, manifest);
    if (entry.purpose === "continuation") {
      const seconds = Number(shot.gen_duration || shot.duration || 0);
      extensionLines.push(
        `使用 ${label} 作为上一段成片视频，只从上一段末尾继续自然延长 ${
          Number.isFinite(seconds) && seconds > 0 ? `${seconds} 秒` : "本段时长"
        }，接入本段动作；不重置 ${
          lockedNames.length
            ? `${lockedNames.map((name) => `<${name}>`).join("、")} 的`
            : "人物的"
        }身份、服装、发型、场景空间、光线方向、镜头方向和道具状态。`,
      );
    } else {
      continuity.push(
        `参考 ${label} 的运镜、动作节奏和镜头方向；不把 ${label} 当延长源，不复制其中人物身份和场景内容。`,
      );
    }
  }
  for (const entry of audios) {
    const label = labelOf(entry, manifest);
    if (entry.purpose === "lipsync") {
      continuity.push(
        `${label} 只做口型驱动：说话者嘴部开合、换气和句末闭合严格跟随该音频，不把音频里的台词当作本镜台词。`,
      );
    } else if (entry.purpose === "continuation") {
      continuity.push(
        `${label} 只承接参考末尾的语速、气息和情绪，不从新起句，不复制其中台词。`,
      );
    } else {
      continuity.push(
        `${label} 只借说话人的音色、音高和语气质感，不复制其中台词内容。`,
      );
    }
  }

  if (propText) anchors.push(`道具锚定：${propText}`);
  const style = splitStyleText([styleText, styleNote].filter(Boolean).join("；"));
  const styleLocked = STYLE_LOCK.test(style.positive);
  const styleNegativeText = [style.negative, styleNegative].filter(Boolean).join("；");

  const shotParts = [
    text(shot.function_label || shot.function || "本镜叙事推进"),
    [shot.shot_size, cameraMove || shot.camera_move]
      .filter(Boolean)
      .join("，") || "按分镜机位与镜头运动",
    [
      startState ? `起始：${startState}` : "",
      action ? `动作：${action}` : "",
      midState ? `中段：${midState}` : "",
      dialogue ? `台词：${dialogue}` : "",
    ]
      .filter(Boolean)
      .join("；"),
    [
      directing?.lighting ? `光线：${directing.lighting}` : "",
      endState ? `转接：${endState}` : "",
    ]
      .filter(Boolean)
      .join("；"),
  ];

  const soundLines = [
    soundDesign ? `环境声：${soundDesign}` : "",
    audios.some((entry) => entry.purpose === "lipsync")
      ? "本镜不生成台词文字；口型只跟随 @音频 参考。"
      : lipSync?.prompt || "",
    "默认不生成 BGM，只保留环境声、动作声、呼吸声和必要的对白原声。",
  ];

  const hardLocks = [
    ...directingPromptLines(directing),
    mustHitPromptLine({ must_hit: mustHit }),
    ...hints,
    styleNegativeText ? `避免：${styleNegativeText}` : "",
    "同一角色、场景和道具在本段内只使用一个素材编号，不得换号或混用。",
    "不新增未列出的角色、路人、人形剪影和多余肢体。",
    printedText
      ? `画面中只允许保留参考道具上已印好的“${printedText}”，不得改写、漂移或新增其他文字。`
      : "不生成字幕、水印、UI、数字和屏幕文字。",
    textStrategyPrompt,
    propOrientationRule(propText),
    images.some((entry) => entry.kind === "prop" || entry.purpose === "state") &&
    images.some(
      (entry) => entry.kind === "frame" || entry.kind === "scene-angle",
    )
      ? "道具单实例锁：道具图只修正场景或首帧里已经存在的那一件道具外观，不新增第二个实例；拿起后原位置为空，放下后手中为空。"
      : "",
    continuousShotPromptLine({ action_beats: actionBeats }),
  ];

  const sceneAnchor = [
    sceneText || "按分镜环境生成，不继承参考图构图。",
    directing?.lighting
      ? `真实光源：${directing.lighting}。`
      : "",
    propText ? `关键道具位置：${propText}。` : "",
    style.positive && !styleLocked ? `项目风格：${style.positive}。` : "",
  ]
    .filter(Boolean)
    .join("");

  return [
    ...(extensionLines.length ? [extensionLines.join("\n"), ""] : []),
    "特别注意：",
    "参考图只提取各自用途；首帧、身份、场景和道具参考不得互相串用，严格按镜头轨重新构图。",
    "",
    "素材锚定：",
    ...(uniqueLines(anchors).length
      ? uniqueLines(anchors)
      : ["无额外上传素材，按分镜中的角色、场景和道具事实生成。"]),
    ...(continuity.length
      ? ["", "参考/连续性声明：", ...uniqueLines(continuity)]
      : []),
    ...(styleLocked ? ["", "风格锁定：", style.positive] : []),
    "",
    "场景锚定：",
    sceneAnchor,
    "",
    "镜头轨：",
    `1｜${shotParts.join("｜")}`,
    "",
    "声音轨：",
    ...uniqueLines(soundLines),
    "",
    "硬锁：",
    ...uniqueLines(hardLocks),
    "",
    "段末状态：",
    endState ||
      "动作完成后的稳定姿态；人物位置、视线、道具朝向、光线方向和镜头方向保持可继承。",
  ]
    .filter((item) => item !== null && item !== undefined && item !== "")
    .join("\n");
}

function seedanceFl2vaFrames(input = {}) {
  const manifest = input.manifest || { entries: [] };
  const entries = manifest.entries || [];
  const images = entries.filter((entry) => entry.media === "image");
  const videos = entries.filter((entry) => entry.media === "video");
  const audios = entries.filter((entry) => entry.media === "audio");
  if (videos.length || audios.length) {
    throw Object.assign(
      new Error(
        "Seedance FL2VA 只接受首帧和尾帧两张图片，不使用 @视频/@音频 参考；需要视频延续或多模态参考时改用 Ref2VA。",
      ),
      { code: 2 },
    );
  }
  if (images.length > 2) {
    throw Object.assign(
      new Error(
        `Seedance FL2VA 收到 ${images.length} 张图片，超过首帧+尾帧 2 张；不能把角色、场景或道具图混进首尾帧路线。`,
      ),
      { code: 2 },
    );
  }
  const frameEntry = images.find((entry) => entry.kind === "frame") || null;
  const endEntry = images.find((entry) => entry.kind === "end-frame") || null;
  if (images.length && !frameEntry && !endEntry) {
    throw Object.assign(
      new Error(
        "Seedance FL2VA 的图片必须声明 kind=frame 或 kind=end-frame，不能把普通参考图当首尾帧。",
      ),
      { code: 2 },
    );
  }
  if (
    images.length === 2 &&
    (!frameEntry || !endEntry || frameEntry === endEntry)
  ) {
    throw Object.assign(
      new Error(
        "Seedance FL2VA 必须同时提供首帧（kind=frame）和尾帧（kind=end-frame），不能只给两张同类型图片。",
      ),
      { code: 2 },
    );
  }
  const hasStart = Boolean(input.startFrame || frameEntry);
  const hasEnd = Boolean(input.endFrame || endEntry);
  if (!hasStart) {
    throw Object.assign(
      new Error(
        "Seedance FL2VA 缺少首帧；没有首帧不能生成首尾帧视频。先补首帧验收或改用 Ref2VA。",
      ),
      { code: 2 },
    );
  }
  return {
    hasStart,
    hasEnd,
    startLabel: frameEntry ? labelOf(frameEntry, manifest) : "@图片1",
    endLabel: hasEnd
      ? endEntry
        ? labelOf(endEntry, manifest)
        : "@图片2"
      : null,
  };
}

function buildSeedance2Fl2vaZhPrompt({
  shot = {},
  manifest = { entries: [] },
  subjectText = "",
  sceneText = "",
  propText = "",
  dialogue = "",
  startFrame = null,
  endFrame = null,
  startState = "",
  action = "",
  midState = "",
  cameraMove = "",
  endState = "",
  directing = null,
  mustHit = [],
  actionBeats = null,
  styleText = "",
  styleNote = "",
  styleNegative = "",
  hints = [],
  printedText = "",
  textStrategyPrompt = "",
  lipSync = null,
  soundDesign = "",
} = {}) {
  const frames = seedanceFl2vaFrames({
    manifest,
    startFrame,
    endFrame,
  });
  const style = splitStyleText([styleText, styleNote].filter(Boolean).join("；"));
  const styleLocked = STYLE_LOCK.test(style.positive);
  const styleNegativeText = [style.negative, styleNegative].filter(Boolean).join("；");

  const alignment = [
    `${frames.startLabel} 是本镜第 0 秒首帧：只锁定构图、人物站位、道具位置、光线方向和空间内外侧；不把首帧当整段。`,
    frames.hasEnd
      ? `${frames.endLabel} 是本镜最后一帧：只锁定落幅构图、姿态、道具状态和光线收束；动作必须自然到达，不能提前定格。`
      : "",
    frames.hasEnd
      ? `全段必须从 ${frames.startLabel} 的第 0 秒状态出发，沿镜头轨连续推进，并在结尾准确落到 ${frames.endLabel}；不得互换首尾帧、跳帧或从尾帧倒放。`
      : `本镜只有首帧 ${frames.startLabel}；从第 0 秒状态出发，按镜头轨连续推进，段末按“段末状态”收束。`,
  ];

  const anchors = [
    subjectText ? `角色锚定：${subjectText}` : "",
    propText ? `道具锚定：${propText}` : "",
  ];

  const shotParts = [
    text(shot.function_label || shot.function || "本镜叙事推进"),
    [shot.shot_size, cameraMove || shot.camera_move]
      .filter(Boolean)
      .join("，") || "按分镜机位与镜头运动",
    [
      startState
        ? `起始：${startState}`
        : `起始：${frames.startLabel} 的第 0 秒状态`,
      action ? `动作：${action}` : "",
      midState ? `中段：${midState}` : "",
      dialogue ? `台词：${dialogue}` : "",
    ]
      .filter(Boolean)
      .join("；"),
    [
      directing?.lighting ? `光线：${directing.lighting}` : "",
      endState
        ? `转接：${endState}`
        : frames.hasEnd
          ? `转接：准确落到 ${frames.endLabel}`
          : "",
    ]
      .filter(Boolean)
      .join("；"),
  ];

  const soundLines = [
    soundDesign ? `环境声：${soundDesign}` : "",
    lipSync?.prompt || "",
    "默认不生成 BGM，只保留环境声、动作声、呼吸声和必要的对白原声。",
  ];

  const hardLocks = [
    ...directingPromptLines(directing),
    mustHitPromptLine({ must_hit: mustHit }),
    ...hints,
    styleNegativeText ? `避免：${styleNegativeText}` : "",
    "首尾帧方向锁：不得互换首帧与尾帧，不得从尾帧倒放，不得让动作提前到达尾帧。",
    "同一角色、场景和道具在本段内只使用一套外观，不得换人、换景、换道具或新增同款实例。",
    "不新增未列出的角色、路人、人形剪影和多余肢体。",
    printedText
      ? `画面中只允许保留参考道具上已印好的“${printedText}”，不得改写、漂移或新增其他文字。`
      : "不生成字幕、水印、UI、数字和屏幕文字。",
    textStrategyPrompt,
    propOrientationRule(propText),
    continuousShotPromptLine({ action_beats: actionBeats }),
  ];

  const sceneAnchor = [
    sceneText || "按分镜环境生成，不继承参考图构图。",
    directing?.lighting ? `真实光源：${directing.lighting}。` : "",
    propText ? `关键道具位置：${propText}。` : "",
    style.positive && !styleLocked ? `项目风格：${style.positive}。` : "",
  ]
    .filter(Boolean)
    .join("");

  return [
    "首尾帧对齐：",
    ...uniqueLines(alignment),
    "",
    "素材锚定：",
    ...(uniqueLines(anchors).length
      ? uniqueLines(anchors)
      : ["无额外上传素材，按分镜事实生成。"]),
    "",
    ...(styleLocked ? ["风格锁定：", style.positive, ""] : []),
    "场景锚定：",
    sceneAnchor,
    "",
    "镜头轨：",
    `1｜${shotParts.join("｜")}`,
    "",
    "声音轨：",
    ...uniqueLines(soundLines),
    "",
    "硬锁：",
    ...uniqueLines(hardLocks),
    "",
    "段末状态：",
    endState ||
      (frames.hasEnd
        ? `准确落到 ${frames.endLabel} 的落幅；人物位置、视线、道具朝向、光线方向和镜头方向保持可继承。`
        : "动作完成后的稳定姿态；人物位置、视线、道具朝向、光线方向和镜头方向保持可继承。"),
  ]
    .filter((item) => item !== null && item !== undefined && item !== "")
    .join("\n");
}

/**
 * Seedance FL2VA 专用骨架：首帧+尾帧强约束，不与 Ref2VA 的
 * @图片/@视频/@音频 多模态参考共用同一套提示词。
 */
export function buildSeedance2Fl2vaPrompt(input = {}) {
  const language = input.language || "mixed";
  const zh = buildSeedance2Fl2vaZhPrompt(input);
  if (language === "zh" || language === "mixed") return zh;
  const english = text(input.shot?.prompt_i18n?.en?.prompt);
  if (!english) {
    throw Object.assign(
      new Error(
        "Seedance FL2VA 英文版需要 shot.prompt_i18n.en.prompt；脚本不翻译中文脚手架。",
      ),
      { code: 2 },
    );
  }
  if (language === "en") return english;
  if (language === "bilingual") return bilingualPrompt(english, zh);
  return zh;
}

/**
 * Seedance 的中文骨架是模型原生写法，不套 H3 字段名。
 * 英文版要求分镜提供 `prompt_i18n.en.prompt` 整段提示词；中文版仍由脚本装配，
 * 双语模式下节点只提交中文版，英文版留作对照与复核。
 */
export function buildSeedance2Prompt(input = {}) {
  const language = input.language || "mixed";
  if (language === "en") {
    const english = text(input.shot?.prompt_i18n?.en?.prompt);
    if (!english) {
      throw Object.assign(
        new Error(
          "Seedance 英文版需要 shot.prompt_i18n.en.prompt；脚本不翻译中文脚手架。",
        ),
        { code: 2 },
      );
    }
    return english;
  }
  const zh = buildSeedance2ZhPrompt(input);
  if (language === "bilingual") {
    const english = text(input.shot?.prompt_i18n?.en?.prompt);
    if (!english) {
      throw Object.assign(
        new Error(
          "Seedance 双语版需要 shot.prompt_i18n.en.prompt；脚本不翻译中文脚手架。",
        ),
        { code: 2 },
      );
    }
    return bilingualPrompt(english, zh);
  }
  return zh;
}
