import { directingPromptLines } from "./directing-fields.mjs";
import { continuousShotPromptLine, mustHitPromptLine } from "./shot-contract.mjs";

export const REF2VA_TASK_TYPES = [
  "reference generation",
  "keyframe completion",
  "video editing",
  "video continuation",
  "audio reuse",
  "audio reference",
];

function line(label, value) {
  const text = String(value || "").trim();
  return text ? `${label}${text}` : "";
}

/**
 * Ref2VA 精简六段式。
 *
 * 参考实现强调三件事：参考图不自动等于首帧；Video 必须说明用途；
 * 任务类型先决定写 reference generation 还是 video continuation。
 * 这里保留这三点，但不强制把提示词撑到 6000–7000 字符。
 */
export function buildRef2VAPrompt({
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
  hasFrame = false,
  hasEndFrame = false,
  referenceImages = null,
  referenceVideo = null,
  referenceAudio = null,
  referenceVideos = null,
  referenceAudios = null,
  lipSync = null,
  styleText = "",
  styleNote = "",
  styleNegative = "",
  hints = [],
  ratio = "9:16",
  taskType = "reference generation",
  printedText = "",
  textStrategyPrompt = "",
  actionBeats = null,
}) {
  const imagesProvided = Array.isArray(referenceImages);
  const images = imagesProvided ? referenceImages.filter(Boolean) : [];
  const videos = Array.isArray(referenceVideos)
    ? referenceVideos.filter(Boolean)
    : referenceVideo
      ? [referenceVideo]
      : [];
  const audios = Array.isArray(referenceAudios)
    ? referenceAudios.filter(Boolean)
    : referenceAudio
      ? [referenceAudio]
      : [];
  const videoUse = videos[0]?.use || "";
  const audioUse = audios[0]?.use || "";
  const soundDesign = String(directing?.sound || "").trim();
  const resolvedTask = videoUse === "continuation" ? "video continuation" : taskType;
  const safeTask = REF2VA_TASK_TYPES.includes(resolvedTask)
    ? resolvedTask
    : "reference generation";
  const videoUseText =
    videoUse === "continuation"
      ? "动作直接延续：从 Video 1 的实际出点继续，不重新起幅。"
      : "运动结构参考：只借动作节奏、镜头能量与运动方向，不复制其中人物身份和场景内容。";
  // 图片参考必须逐张说明职责：接满 9 张却只在提示词里写 Picture 1/2，
  // 模型会把后面几张当成无关素材，或者把参考板排版直接抄进画面。
  const imageLines = images.length
    ? images.map((picture, index) => {
        const use =
          picture?.use === "composition"
            ? "构图"
            : picture?.use === "identity"
              ? "身份"
              : picture?.use === "space"
                ? "空间"
                : picture?.use === "state"
                  ? "道具状态"
                  : picture?.use === "style"
                    ? "风格"
                    : picture?.kind === "frame"
                      ? "构图"
                      : picture?.kind === "end-frame"
                        ? "落幅"
                        : "参考";
        const name = picture?.name || picture?.label || picture?.id || "参考图";
        const note = picture?.instruction ? `；${picture.instruction}` : "";
        return `Picture ${index + 1} = ${name}；用途 = ${use}${note}`;
      })
    : [];
  const frameProvided = imagesProvided
    ? images.some((picture) => picture?.kind === "frame")
    : hasFrame;
  const endFrameProvided = imagesProvided
    ? images.some((picture) => picture?.kind === "end-frame")
    : hasFrame && hasEndFrame;
  const pictureRoles = [];
  if (imagesProvided) {
    for (const picture of images) {
      if (picture?.kind === "frame") pictureRoles.push("首帧");
      if (picture?.kind === "end-frame") pictureRoles.push("结束帧");
    }
  } else {
    if (frameProvided) pictureRoles.push("首帧");
    if (endFrameProvided) pictureRoles.push("结束帧");
  }
  const referenceLines = [
    line("Subject 1 = ", subjectText),
    line("Scene 1 = ", sceneText),
    line("Prop 1 = ", propText),
    ...(imagesProvided
      ? imageLines
      : [
          hasFrame
            ? "Picture 1 = 计划首帧，用作构图与画面锚点；它不是身份图，也不自动等同于 FL2VA 的强首帧。"
            : "",
          hasFrame && hasEndFrame
            ? "Picture 2 = 计划结束帧，用作落幅锚点。"
            : "",
        ]),
    ...videos.map((video, index) => {
      const use =
        video?.use === "continuation" ? "continuation" : "motion_structure";
      const useText =
        use === "continuation"
          ? "动作直接延续：从该参考的实际出点继续，不重新起幅。"
          : "运动结构参考：只借动作节奏、镜头能量与运动方向，不复制其中人物身份和场景内容。";
      return `Video ${index + 1} = ${
        video?.fromShotId ? `镜头 ${video.fromShotId} 的尾段参考` : "参考视频"
      }；用途 = ${use}（${useText}）`;
    }),
    videos.length === 0 ? "Video 1 = 无。" : "",
    ...audios.map((audio, index) => {
      const use =
        audio?.use === "lipsync"
          ? "lip sync reference"
          : audio?.use === "continuation"
            ? "voice continuation"
            : "timbre reference";
      const useText =
        use === "lip sync reference"
          ? "口型驱动：嘴部开合与停顿严格跟随该音频，只作口型依据，不把其中台词当作本镜台词。"
          : use === "voice continuation"
          ? "承接参考音频末尾的语速、气息与情绪，不从新起句。"
          : "只借说话人的音色、音高与语气质感，不复制台词内容。";
      return `Audio ${index + 1} = ${audio?.file || "参考音频"}；用途 = ${use}（${useText}）`;
    }),
  ].filter(Boolean);

  return [
    "subject_definitions",
    ...referenceLines,
    "",
    "summary",
    `[${safeTask}] ${ratio} 单镜。${action || "一个连续动作"}；从${
      startState || "计划首帧状态"
    }开始，到${endState || "稳定落幅"}结束。`,
    "",
    "retention_analysis",
    "必须保留：人物身份、服装版本、场景结构、光向、道具持有状态、视线方向与屏幕方向。",
    ...videos.map((video, index) =>
      video?.use === "continuation"
        ? `必须从 Video ${index + 1} 的实际出点继续，不重新起幅，不把尾段参考当成另一条独立素材。`
        : `Video ${index + 1} 只参考运动节奏、镜头能量与动作方式，不复制其中人物身份和场景内容。`,
    ),
    [
      pictureRoles.includes("首帧")
        ? "计划首帧是构图与画面锚点；普通身份图不因为上传顺序就变成首帧。景别、机位、人物在画面中的大小与位置必须与计划首帧一致，只允许分镜写明的镜头运动。"
        : "",
      pictureRoles.includes("结束帧") ? "计划结束帧用作落幅锚点。" : "",
    ]
      .filter(Boolean)
      .join(" "),
    "",
    "detailed_description",
    line("起始状态：", startState || (frameProvided ? "见 Picture 1" : "未提供")),
    line("主要动作：", action || "轻微呼吸与自然微动"),
    line("中段状态：", midState),
    line("镜头运动：", cameraMove || "固定"),
    line("结束状态：", endState || "动作完成后的稳定姿态"),
    ...directingPromptLines(directing),
    mustHitPromptLine({ must_hit: mustHit }),
    ...videos.map((video, index) =>
      video?.use === "continuation"
        ? `参考视频用法（Video ${index + 1}）：延续该参考的动作阶段、姿态与运动方向，不从动作起点重做。`
        : `参考视频用法（Video ${index + 1}）：只借运动结构与节奏，不继承其具体人物、服装和场景。`,
    ),
    ...audios.map((audio, index) => {
      if (audio?.use === "lipsync") {
        return `Audio ${index + 1} 用法：口型驱动。嘴部的张开、闭合与停顿必须严格跟随这段音频的真实语音节奏；有声音时嘴张开、换气与句末时闭合，不要出现与音频无关的张嘴或持续闭嘴。`;
      }
      return audio?.use === "continuation"
        ? `Audio ${index + 1} 用法：只承接参考音频末尾的语速、气息和情绪，不从新起句，不复制其中台词内容。`
        : `Audio ${index + 1} 用法：只借音色、音高与语气质感，不复制其中台词内容，不照搬其内容或语言。`;
    }),
    lipSync?.prompt || "",
    ...hints,
    line("画面风格：", styleText),
    line("风格补充：", styleNote),
    line("避免：", styleNegative),
    "",
    "overall_soundscape",
    soundDesign ? `本镜声音设计：${soundDesign}` : "",
    ...audios.map((audio, index) =>
      audio?.use === "lipsync"
        ? `Audio ${index + 1} 只作口型驱动：本镜不生成任何语音，嘴部动作必须与这段参考音频同步。`
        : `Audio ${index + 1} 只作声音参考：音色与气质须与参考一致，但本镜台词、语气和内容按本镜台本执行。`,
    ),
    lipSync?.mode === "audio-driven" || audios.some((audio) => audio?.use === "lipsync")
      ? "本镜不生成语音，也不生成任何台词文字；只让嘴部严格跟随音频参考的语音节奏开合，说话时张嘴、句间换气与句末闭合，其余面部保持原有表情。"
      : lipSync?.mode === "sync"
        ? "台词在后期配音，本镜不生成语音，也不生成任何台词文字；但画面必须给说话者留出可信的自然口型，嘴部开合服务后期配音的节奏，不要抿嘴念白或全程闭嘴。"
        : lipSync?.mode === "native"
          ? "本镜由模型直接生成这一位说话者的台词语音；只保留对白、动作声与环境声，不叠加无关人声或配乐。"
          : dialogue
            ? "台词来自画外/电话/广播或本镜不出现可见开口；本镜不生成语音，也不生成任何台词文字，所有人物保持闭嘴。"
        : "不生成语音；只保留本镜真实发生的环境声、动作声和呼吸声。",
    "不要加入无来源音效，不要用随机音乐遮盖台词窗口。",
    "",
    "non_diegetic_music",
    "无。视频生成阶段不叠加配乐；配乐在后期统一处理。",
    "",
    continuousShotPromptLine({ action_beats: actionBeats }),
    textStrategyPrompt ||
      (printedText
        ? `画面内不得出现任何数字、文字、字幕、水印、logo、UI 标签或数据读数，唯一例外是首帧里已经印好的“${printedText}”——必须原样保留，字形清晰、不变形、不漂移、不改写，也不新增或替换任何其他文字；其余数字与标题仍在后期叠加。`
        : "画面内不得出现任何数字、文字、字幕、水印、logo、UI 标签或数据读数，所有数字与标题都在后期叠加。"),
  ]
    .filter((item) => item !== null && item !== undefined && item !== "")
    .join("\n");
}
