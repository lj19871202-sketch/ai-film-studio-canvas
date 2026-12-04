/**
 * 提示词语言策略。
 *
 * 中文分镜字段不能靠脚本“翻译”成英文；`en` / `bilingual` 模式要求分镜
 * 显式提供 `prompt_i18n.en` 英文描述块，脚本只负责按模型结构装配与验真。
 * `auto` 不改变老项目：没有英文块时沿用规范声明的语言，有英文块时升级为
 * 双语对照。
 */

export const PROMPT_LANGUAGE_MODES = new Set([
  "auto",
  "mixed",
  "zh",
  "en",
  "bilingual",
]);

export const PROMPT_PAIR_MARKERS = {
  en: "===== EN =====",
  zh: "===== ZH =====",
};

const H3_RENDERERS = new Set(["minimax-h3-fl2va", "minimax-h3-ref2va"]);

function text(value) {
  return String(value ?? "").trim();
}

export function promptLanguagePolicy(config = {}) {
  const raw = String(
    config?.channels?.prompt_language || config?.prompt_language || "auto",
  )
    .trim()
    .toLowerCase();
  return PROMPT_LANGUAGE_MODES.has(raw) ? raw : "auto";
}

/** 分镜可选的英文描述块；只认 `prompt_i18n.en`，不从其他字段猜译文。 */
export function promptI18nOf(shot = {}) {
  const value = shot?.prompt_i18n?.en;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter(([, item]) =>
    Array.isArray(item) ? item.some((line) => text(line)) : text(item),
  );
  return entries.length ? value : null;
}

/**
 * 解析本镜实际使用的语言模式。
 *
 * - `auto`：没有英文块时保持规范声明语言；有英文块时输出 EN/ZH 对照。
 * - `en` / `bilingual`：强制要求英文块，由分镜闸门校验。
 */
export function resolvePromptLanguage({ policy = "auto", profile = null, shot = {} } = {}) {
  const declared = String(profile?.language || "mixed").toLowerCase();
  const i18n = promptI18nOf(shot);
  let mode;
  if (policy === "auto") {
    mode = i18n ? "bilingual" : declared === "zh" ? "zh" : "mixed";
  } else {
    mode = policy;
  }
  const primary = declared === "zh" ? "zh" : "en";
  const submit =
    mode === "bilingual" ? primary : mode === "mixed" ? "mixed" : mode;
  const reference =
    mode === "bilingual" ? (primary === "en" ? "zh" : "en") : null;
  return {
    policy,
    declared,
    mode,
    submit,
    reference,
    i18n,
    requires_i18n: mode === "en" || mode === "bilingual",
  };
}

/**
 * 需要哪些英文键，由渲染器决定。
 *
 * H3 用结构化字段，脚本负责字段顺序与语法；Seedance 与通用模板的骨架本身
 * 是中文，改用整段 `prompt` 覆盖，避免把中文脚手架塞进英文版。
 */
export function requiredPromptI18nKeys({ profile = null, shot = {} } = {}) {
  const renderer = String(profile?.renderer || "");
  if (H3_RENDERERS.has(renderer)) {
    const keys = ["style", "start_state", "action", "end_state"];
    if (Array.isArray(shot.characters) && shot.characters.length) keys.push("subject");
    if (text(shot.scene_id)) keys.push("scene");
    if (Array.isArray(shot.props) && shot.props.length) keys.push("props");
    if (Array.isArray(shot.must_hit) && shot.must_hit.length) keys.push("must_hit");
    return keys;
  }
  return ["prompt"];
}

export function promptI18nProblems({ profile = null, shot = {} } = {}) {
  const i18n = promptI18nOf(shot);
  if (!i18n) {
    return [
      `缺少 prompt_i18n.en；当前提示词语言要求英文，不能靠脚本翻译中文分镜。`,
    ];
  }
  const missing = requiredPromptI18nKeys({ profile, shot }).filter((key) => {
    const value = i18n[key];
    return Array.isArray(value)
      ? !value.some((item) => text(item))
      : !text(value);
  });
  if (
    String(profile?.renderer || "") === "minimax-h3-ref2va" &&
    Array.isArray(shot.references)
  ) {
    const descriptors = i18n.subjects || i18n.subject_descriptors || {};
    const missingSubjects = shot.references
      .filter(
        (item) =>
          item &&
          typeof item === "object" &&
          ["character", "location", "prop"].includes(item.kind) &&
          text(item.id),
      )
      .map((item) => text(item.id))
      .filter((id) => !text(descriptors[id]));
    if (missingSubjects.length) {
      missing.push(`subjects.${[...new Set(missingSubjects)].join("/subjects.")}`);
    }
  }
  if (!missing.length) return [];
  if (missing.length === 1 && missing[0] === "prompt") {
    return [
      `prompt_i18n.en.prompt 为空；${profile?.renderer || "通用模板"} 需要整段英文提示词作为对照版。`,
    ];
  }
  return [
    `prompt_i18n.en 缺少：${missing.join("、")}；英文版必须覆盖本镜实际使用的字段。`,
  ];
}

export function bilingualPrompt(en = "", zh = "") {
  return [
    PROMPT_PAIR_MARKERS.en,
    text(en),
    "",
    PROMPT_PAIR_MARKERS.zh,
    text(zh),
  ].join("\n");
}

/** 拆分双语提示词；不是对照格式时返回 null。 */
export function splitBilingualPrompt(prompt = "") {
  const source = String(prompt ?? "");
  const enAt = source.indexOf(PROMPT_PAIR_MARKERS.en);
  const zhAt = source.indexOf(PROMPT_PAIR_MARKERS.zh);
  if (enAt === -1 || zhAt === -1 || zhAt < enAt) return null;
  return {
    en: source.slice(enAt + PROMPT_PAIR_MARKERS.en.length, zhAt).trim(),
    zh: source.slice(zhAt + PROMPT_PAIR_MARKERS.zh.length).trim(),
  };
}

/**
 * 节点只提交一种语言；中文对照只留在台账，不能整段塞进画布节点。
 */
export function submittedPromptOf(prompt = "", submit = "mixed") {
  const pair = splitBilingualPrompt(prompt);
  if (!pair) return String(prompt ?? "");
  return submit === "zh" ? pair.zh : pair.en;
}

export function referencePromptOf(prompt = "", submit = "mixed") {
  const pair = splitBilingualPrompt(prompt);
  if (!pair) return null;
  return submit === "zh" ? pair.en : pair.zh;
}

export function promptLanguageRecord(state, { chars = null, referenceChars = null } = {}) {
  return {
    policy: state.policy,
    declared: state.declared,
    mode: state.mode,
    submit: state.submit,
    reference: state.reference,
    source: state.i18n ? "prompt_i18n.en" : "storyboard-fields",
    ...(chars === null ? {} : { chars }),
    ...(referenceChars === null ? {} : { reference_chars: referenceChars }),
  };
}
