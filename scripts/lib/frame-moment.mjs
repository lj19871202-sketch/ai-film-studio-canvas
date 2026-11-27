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
  const lines = [
    `画面内容：${moment.text}`,
    moment.kind === "start"
      ? ""
      : "本图是镜头关键帧：直接呈现上述完成瞬间，不要退回起拍前的悬空或未着装状态。",
  ].filter(Boolean);
  if (/画面全白|全白画面|白场/.test(moment.text)) {
    lines.push("满屏纯白：不保留人物、房间、道具、边缘渐变或残影；这是剪辑转场帧。");
  }
  return { moment, prompt: lines.join("\n") };
}
