import fs from "node:fs";
import path from "node:path";
import { digest, readJson } from "./canvas-runtime.mjs";

export const AUDIO_REVIEW_ITEMS = [
  ["voice_clarity", "对白清楚，无缺字、串角色或糊音"],
  ["music_duck", "对白出现时音乐自动下压，不盖人声"],
  ["silence_balance", "没有突兀静音、爆音或环境声全程缺失"],
  ["native_dialogue", "原生对白字词、顺序、说话人与画面一致"],
  ["mix_loudness", "终混响度与峰值符合交付规范"],
];

export function audioQcFileOf(project, qc) {
  return path.join(path.dirname(path.resolve(project, qc)), "audio-qc.json");
}

export function audioQcContext(project, { film, timeline, qc }) {
  const result = { files: {}, hashes: {}, missing: [] };
  for (const [key, relative] of Object.entries({ film, timeline, qc })) {
    const absolute = path.resolve(project, relative);
    result.files[key] = absolute;
    if (!fs.existsSync(absolute)) result.missing.push(`${key}: ${path.relative(project, absolute)}`);
    else result.hashes[`${key}_sha256`] = digest(fs.readFileSync(absolute));
  }
  return result;
}

export function audioQcProblems(project, options) {
  const context = audioQcContext(project, options);
  const file = audioQcFileOf(project, options.qc);
  const problems = context.missing.map((item) => `声音质检输入不存在：${item}`);
  const record = readJson(file, null);
  if (!record) return [...problems, `缺少声音专项质检记录：${path.relative(project, file)}；试听后用 review_audio.mjs 逐项确认。`];
  for (const [key, hash] of Object.entries(context.hashes)) {
    if (record[key] !== hash) problems.push(`声音质检已过期：${key.replace(/_sha256$/, "")} 发生变化，必须重新试听。`);
  }
  for (const [id, label] of AUDIO_REVIEW_ITEMS) {
    if (!["pass", "na"].includes(record.checks?.[id]?.status)) problems.push(`${label}：${record.checks?.[id]?.status || "pending"}`);
    else if (!String(record.checks[id].note || "").trim() || !record.checks[id].checked_at) problems.push(`${label}：缺少本次试听说明或确认时间。`);
  }
  return problems;
}
