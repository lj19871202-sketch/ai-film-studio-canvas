/**
 * 逐镜 MUST-HIT：这一镜观众必须看见的 1–3 个事实。
 *
 * 段级的 MUST-HIT 写在 segment-plan.md，解决“整段缺一个关键事实”；
 * 逐镜这一层解决“镜头生成完，观众其实没看清”。两条都要能逐项核对。
 */

const MAX_ITEMS = 3;
const MAX_CHARS = 24;
const VAGUE = /氛围|情绪|感觉|高级|电影感|张力|气质|质感好|有故事|意味深长/;

function text(value) {
  return String(value ?? "").trim();
}

export function normalizeMustHit(shot = {}) {
  const raw = shot.must_hit;
  if (!Array.isArray(raw)) return [];
  return raw.map(text).filter(Boolean);
}

/** 进提示词的硬约束；空清单不输出，避免每镜都带一句无效的“必须看见”。 */
export function mustHitPromptLine(shot = {}, { language = "zh" } = {}) {
  const items = normalizeMustHit(shot);
  if (items.length === 0) return "";
  if (language === "en") {
    return `MUST be visible: ${items.slice(0, MAX_ITEMS).join("; ")}. Missing any one counts as a failure; do not replace it with voiceover, captions, or implication.`;
  }
  return `必须看见：${items.slice(0, MAX_ITEMS).join("；")}。缺一项即视为失败，不要用画外音、字幕或暗示代替。`;
}

/** 长镜头允许按分镜写多拍；未显式声明时保持单拍约束。 */
export function continuousShotPromptLine(shot = {}, { language = "zh" } = {}) {
  if (language === "en") {
    return Number(shot.action_beats) > 1
      ? `One continuous shot only, no cuts; complete ${Math.floor(Number(shot.action_beats))} observable beats in the order of the main action, with no zoom and no new characters.`
      : "One continuous action only, no cuts, no zoom, no new characters.";
  }
  return Number(shot.action_beats) > 1
    ? `只做一个连续镜头，不切镜；按主要动作的时间顺序完成 ${Math.floor(Number(shot.action_beats))} 个可观察节拍，不变焦，不新增人物。`
    : "只做一个连续动作，不切镜，不变焦，不新增人物。";
}

export function validateMustHit(shot = {}) {
  const errors = [];
  const warnings = [];
  const id = shot.shot_id || "(未命名镜头)";
  const raw = shot.must_hit;
  if (raw === undefined || raw === null) {
    return { errors, warnings };
  }
  if (!Array.isArray(raw)) {
    errors.push(`${id}：must_hit 必须是数组，每条一个可核对的事实`);
    return { errors, warnings };
  }
  const items = raw.map(text).filter(Boolean);
  if (items.length === 0) {
    warnings.push(`${id}：must_hit 是空数组；要么删掉字段，要么写这一镜必须看见的事实`);
    return { errors, warnings };
  }
  if (items.length > MAX_ITEMS) {
    warnings.push(
      `${id}：must_hit 有 ${items.length} 条，逐镜最多 ${MAX_ITEMS} 条；多了等于没有优先级`,
    );
  }
  for (const item of items) {
    if (item.length > MAX_CHARS) {
      warnings.push(`${id}：must_hit「${item}」超过 ${MAX_CHARS} 字，压成一句可核对的事实`);
    }
    if (VAGUE.test(item)) {
      warnings.push(
        `${id}：must_hit「${item}」是抽象感受，验收时无法判断对错；改成画面里看得见的东西`,
      );
    }
  }
  return { errors, warnings };
}

export const MUST_HIT_LIMITS = { max_items: MAX_ITEMS, max_chars: MAX_CHARS };
