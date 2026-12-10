#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import {
  AUDIO_REVIEW_ITEMS,
  audioQcContext,
  audioQcFileOf,
  audioQcProblems,
} from "./lib/audio-qc.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：node scripts/review_audio.mjs --project <项目>
  node scripts/review_audio.mjs --project <项目> --mark "voice_clarity=pass" --note "<试听依据>"

完整试听成片后逐项记录声音验收；没有人工试听不得写通过。`);
  process.exit(args.project ? 0 : 1);
}
const project = path.resolve(String(args.project));
const options = {
  film: args.film || "07_delivery/film.mp4",
  timeline: args.timeline || "06_edit/timeline.json",
  qc: args.qc || "07_delivery/qc-report.json",
};
const context = audioQcContext(project, options);
if (context.missing.length) {
  console.error(`声音质检缺少输入：\n${context.missing.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const file = audioQcFileOf(project, options.qc);
const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : null;
const sameVersion = previous && Object.entries(context.hashes).every(([key, hash]) => previous[key] === hash);
const checks = Object.fromEntries(AUDIO_REVIEW_ITEMS.map(([id, label]) => {
  const prior = sameVersion ? previous.checks?.[id] : null;
  const keepDecision = ["pass", "na"].includes(prior?.status);
  return [id, {
    label,
    status: keepDecision ? prior.status : "pending",
    note: prior?.note || "",
    ...(keepDecision && prior.checked_at ? { checked_at: prior.checked_at } : {}),
  }];
}));
if (typeof args.mark === "string") {
  const known = new Set(AUDIO_REVIEW_ITEMS.map(([id]) => id));
  for (const pair of args.mark.split(",")) {
    const [id, status] = pair.split("=").map((item) => item.trim());
    if (!known.has(id) || !["pass", "fail", "pending", "na"].includes(status)) {
      console.error(`无效标记 "${pair}"。`);
      process.exit(1);
    }
    checks[id] = { ...checks[id], status, note: String(args.note || "").trim(), checked_at: new Date().toISOString() };
  }
}
const record = {
  version: 1,
  reviewed_at: new Date().toISOString(),
  ...context.hashes,
  film: path.relative(project, context.files.film).replaceAll("\\", "/"),
  timeline: path.relative(project, context.files.timeline).replaceAll("\\", "/"),
  qc: path.relative(project, context.files.qc).replaceAll("\\", "/"),
  checks,
};
ensureDir(path.dirname(file));
fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
for (const [id, label] of AUDIO_REVIEW_ITEMS) console.log(`${checks[id].status === "pass" ? "✓" : checks[id].status === "na" ? "-" : "·"} ${id}：${label} [${checks[id].status}]`);
const problems = audioQcProblems(project, options);
if (problems.length) {
  console.error(`声音验收未通过：\n${problems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
console.log("声音专项验收已通过，并绑定当前成片、时间线与技术 QC。");
