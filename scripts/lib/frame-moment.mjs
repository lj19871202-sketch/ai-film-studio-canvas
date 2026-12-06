import { normalizeMustHit } from "./shot-contract.mjs";

/**
 * MUST-HIT 是首帧必须核验的视觉事实。若它对应结束态或中段态，
 * 首帧就应生成该关键帧，而不是继续沿用互相冲突的起始态。
 */
export function frameMomentOf(shot = {}) {
  const start = String(shot.start_state || shot.action || "人物处于动作开始前的稳定状态").trim();
  const hits = normalizeMustHit(shot);
  if (!hits.length) return { kind: "start", text: start };
  const candidates = [
    ["end", String(shot.end_state || "").trim()],
    ["mid", String(shot.mid_state || "").trim()],
    ["action", String(shot.action || "").trim()],
  ];
  for (const [kind, text] of candidates) {
    if (text && hits.some((hit) => text.includes(hit) || hit.includes(text))) {
      return { kind, text };
    }
  }
  return { kind: "start", text: start };
}

export function frameMomentPrompt(shot = {}) {
  const moment = frameMomentOf(shot);
  const lines = [`画面内容：${moment.text}`];
  if (moment.kind !== "start") {
    const staging = String(shot.start_state || "").trim();
    const action = String(shot.action || "").trim();
    if (staging && staging !== moment.text) {
      lines.push(`本镜起始画面（只用于锁定人物位置、场景结构与道具关系）：${staging}`);
    }
    if (action && action !== moment.text) {
      lines.push(`动作过程：${action}`);
    }
    lines.push(
      "本图是镜头关键帧：直接呈现上述完成瞬间；人物、服装、地点与道具关系必须承接起始画面，只让动作推进到完成点，不要退回起拍前或改到无关场景。",
    );
    if (/睡颜|熟睡|睡着|安睡|沉睡/.test(moment.text)) {
      lines.push("熟睡状态：双眼完全闭合、面部肌肉放松，不得睁眼、看镜头或保持清醒表情。");
    }
  }
  if (/画面全白|全白画面|白场/.test(moment.text)) {
    lines.push("满屏纯白：不保留人物、房间、道具、边缘渐变或残影；这是剪辑转场帧。");
  }
  return { moment, prompt: lines.join("\n") };
}

/**
 * 战甲镜头常见漂移：角色参考里的脸会压过战甲参考，模型把闭盔画成露脸。
 * 只在“头盔已经戴好”的瞬间追加闭盔约束；戴盔过程（合拢/组装/摘盔）不适用。
 */
export function helmetLockLine(shot = {}) {
  const text = [
    shot.action,
    shot.start_state,
    shot.mid_state,
    shot.end_state,
    Array.isArray(shot.must_hit) ? shot.must_hit.join(" ") : shot.must_hit,
    shot.directing?.framing,
    shot.directing?.performance,
  ]
    .filter(Boolean)
    .join(" ");
  if (!/头盔/.test(text)) return "";
  if (/合拢|扣合|组装|飞来|打开|摘下|卸下|裂开/.test(text)) return "";
  return "头盔必须完整佩戴并闭合面罩，覆盖整个头部，不得露出头发、脸或皮肤；头盔横向光带按参考图发光。";
}
