/**
 * 分镜的导演字段（shot.directing）。
 *
 * 分镜表原本只回答“这一镜发生什么”，导演字段回答“观众先看什么、光怎么来、
 * 演员怎么演、声音怎么铺”。六个字段全部可选，但一旦写了就必须进视频提示词，
 * 否则等于没写。
 */

export const SHOT_ROLES = {
  establish: "建立空间、人物或关系",
  escalate: "升级冲突或压力",
  turn: "转折，改变信息或关系",
  payoff: "兑现前面埋下的点",
  reaction: "反应，给情绪一个落点",
  insert: "细节插入，交代证据或动作",
  transition: "过渡，交代时间或空间变化",
};

/** 单字段字数上限：写长了会挤占动作描述，模型反而抓不到重点。 */
export const DIRECTING_LIMITS = {
  focus: 30,
  framing: 40,
  lighting: 40,
  performance: 60,
  non_speaker_mouth_state: 60,
  listener_reaction: 60,
  sound: 40,
};

const CLOSE_UPS = new Set(["特写", "大特写", "close-up", "closeup", "extreme close-up"]);

function text(value) {
  return String(value ?? "").trim();
}

/** 宽容归一化：非法值丢弃而不是抛错，保证生成链路不被旧分镜卡死。 */
export function normalizeDirecting(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const key of Object.keys(DIRECTING_LIMITS)) {
    const value = text(raw[key]);
    if (value) out[key] = value;
  }
  const role = text(raw.shot_role);
  if (role && SHOT_ROLES[role]) out.shot_role = role;
  return Object.keys(out).length ? out : null;
}

/**
 * 严格校验，供 plan_shot_prompts 在付费前拦截。
 * 返回 { errors, warnings }，两者都是可直接展示的中文句子。
 */
export function validateDirecting(shot = {}) {
  const errors = [];
  const warnings = [];
  const id = shot.shot_id || "(未命名镜头)";
  const rawValue = shot.directing;
  const raw = rawValue ?? {};
  if (rawValue === undefined || rawValue === null) {
    warnings.push(`${id}：没有 directing，导演层只有全片规则兜底`);
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    errors.push(`${id}：directing 必须是对象，不能是字符串或数组`);
    return { errors, warnings };
  }
  const role = text(raw.shot_role);
  if (role && !SHOT_ROLES[role]) {
    errors.push(
      `${id}：directing.shot_role "${role}" 无效，只能是 ${Object.keys(SHOT_ROLES).join(" / ")}`,
    );
  }
  for (const [key, limit] of Object.entries(DIRECTING_LIMITS)) {
    const value = text(raw[key]);
    if (value.length > limit) {
      warnings.push(
        `${id}：directing.${key} 有 ${value.length} 字，超过 ${limit} 字；压成一句，避免稀释动作描述`,
      );
    }
  }
  const size = text(shot.shot_size);
  if (CLOSE_UPS.has(size) && !text(raw.focus)) {
    warnings.push(
      `${id}：${size}没有写 directing.focus；特写不给视觉重心，模型会自己找一个`,
    );
  }
  const hasDialogue =
    (Array.isArray(shot.dialogue_ids) && shot.dialogue_ids.length > 0) ||
    (Array.isArray(shot.dialogue_id) && shot.dialogue_id.length > 0) ||
    Boolean(text(shot.line_id || shot.dialogue_id));
  if (hasDialogue && !text(raw.performance)) {
    errors.push(
      `${id}：有台词但没有 directing.performance；补眼神落点、手部动作或停顿，否则只剩念词`,
    );
  }
  if (hasDialogue && Array.isArray(shot.characters) && shot.characters.length > 1 && !text(raw.non_speaker_mouth_state)) {
    errors.push(`${id}：多人镜头有台词但缺少 directing.non_speaker_mouth_state；明确非说话者闭嘴或只作无声反应。`);
  }
  if (role === "establish" && Number(shot.duration) < 2) {
    warnings.push(
      `${id}：shot_role=establish 只有 ${shot.duration}s，空间还没建立就切走了`,
    );
  }
  const focus = text(raw.focus);
  if (focus && (focus.split(/[、,，/]/).filter(Boolean).length > 2 || focus.includes("和"))) {
    warnings.push(
      `${id}：directing.focus 有多个重心；一个镜头只让观众先看一个东西`,
    );
  }
  return { errors, warnings };
}

/** 转成视频提示词行；空字段不留行，避免每镜提示词长得一模一样。 */
export function directingPromptLines(directing) {
  const d = normalizeDirecting(directing);
  if (!d) return [];
  return [
    d.shot_role ? `镜头功能：${SHOT_ROLES[d.shot_role]}` : "",
    d.focus ? `视觉重心：${d.focus}` : "",
    d.framing ? `构图：${d.framing}` : "",
    d.lighting ? `光线：${d.lighting}` : "",
    d.performance ? `表演：${d.performance}` : "",
    d.non_speaker_mouth_state ? `非说话者口型：${d.non_speaker_mouth_state}` : "",
    d.listener_reaction ? `听者反应：${d.listener_reaction}` : "",
    d.sound ? `声音：${d.sound}` : "",
  ].filter(Boolean);
}

/** 首帧静图只保留决定画面的四项；镜头功能和声音对静帧无意义。 */
export function directingFrameLines(directing) {
  const d = normalizeDirecting(directing);
  if (!d) return [];
  return [
    d.focus ? `视觉重心：${d.focus}` : "",
    d.framing ? `构图：${d.framing}` : "",
    d.lighting ? `光线：${d.lighting}` : "",
    d.performance ? `表演：${d.performance}` : "",
    d.non_speaker_mouth_state ? `非说话者口型：${d.non_speaker_mouth_state}` : "",
    d.listener_reaction ? `听者反应：${d.listener_reaction}` : "",
  ].filter(Boolean);
}

/** 报告用：这一镜写了几个导演字段。 */
export function directingCoverage(shot = {}) {
  const d = normalizeDirecting(shot.directing);
  if (!d) return 0;
  return Object.keys(d).length;
}
