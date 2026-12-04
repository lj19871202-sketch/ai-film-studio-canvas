/**
 * 画面文字策略：决定“字由模型画”还是“字由后期贴”。
 *
 * 中文短剧里最常见的事故不是字丑，而是同一块字被模型擦掉、重写、
 * 或和后期贴字重叠成双影。开拍前必须定死，生成提示词和后期职责
 * 才能一致。老项目没有这个字段时按 `post` 处理：默认不让模型写字，
 * 与现有提示词的“不要字幕/屏幕文字”一致。
 */
export const TEXT_STRATEGIES = ["none", "post", "in_image"];

export function normalizeTextStrategy(value, fallback = "post") {
  const raw = String(value ?? "").trim().toLowerCase().replace(/-/g, "_");
  const aliases = {
    no_text: "none",
    off: "none",
    post_production: "post",
    overlay: "post",
    in_image: "in_image",
    printed: "in_image",
    model: "in_image",
  };
  const resolved = aliases[raw] || raw;
  return TEXT_STRATEGIES.includes(resolved) ? resolved : fallback;
}

export function textStrategyOf(config = {}, board = {}) {
  return normalizeTextStrategy(
    board?.text_strategy ?? config?.text_strategy,
    "post",
  );
}

/**
 * 拼进首帧/视频提示词的一条硬约束。
 *
 * `none`：画面完全无字，连道具印刷内容也不要求。
 * `post`：只保留 `printed_text`（道具本体印刷内容），其余字幕、标题、
 *         数字、UI 全部后期；这是默认值。
 * `in_image`：允许模型写画面字，但只写 `shot.in_image_text` 明确列出的，
 *          不能让模型自由发挥。
 */
export function textStrategyPromptLine(
  strategy,
  { printedText = "", planned = "", language = "zh" } = {},
) {
  const printed = String(printedText || "").trim();
  const plannedText = String(planned || "").trim();
  const mode = normalizeTextStrategy(strategy);
  if (language === "en") {
    if (mode === "none") {
      return "On-screen text: no words, numbers, subtitles, watermarks, logos, UI labels, or data readouts anywhere; printed prop text is also handled in post, so do not add it.";
    }
    if (mode === "in_image") {
      return plannedText
        ? `On-screen text: only "${plannedText}" is allowed, reproduced exactly with complete letterforms and a stable position; do not add, rewrite, omit, or replace any other text, and do not generate subtitles, watermarks, or logos.`
        : "On-screen text: do not add any text proactively; only scene text explicitly listed in the storyboard may appear, and everything else is added in post.";
    }
    return printed
      ? `On-screen text: apart from the pre-printed "${printed}" on the prop itself, no subtitles, titles, numbers, watermarks, logos, UI labels, or data readouts may appear; keep that printed content exactly as-is, sharp, and stable, with no rewrite, omission, or additional text.`
      : "On-screen text: no subtitles, titles, numbers, watermarks, logos, UI labels, or data readouts; all text is added in post.";
  }
  if (mode === "none") {
    return "画面文字：本片不出现任何文字、数字、字幕、水印、logo、UI 标签或数据读数；道具上的印刷内容也由后期处理，不要自行补字。";
  }
  if (mode === "in_image") {
    return plannedText
      ? `画面文字：只允许出现「${plannedText}」，逐字准确、字形完整、位置稳定；不得新增、改写、省略或替换其他文字，也不要生成字幕、水印、logo。`
      : "画面文字：模型不主动添加任何文字；只有分镜明确列出的画面字才允许出现，其余全部后期。";
  }
  return printed
    ? `画面文字：除道具本体已印好的“${printed}”外，不得出现任何字幕、标题、数字、水印、logo、UI 标签或数据读数；该印刷内容必须逐字保留、字形清晰、位置稳定，不改写、不省略、不新增其他文字。`
    : "画面文字：不得出现任何字幕、标题、数字、水印、logo、UI 标签或数据读数；所有文字都在后期叠加。";
}
