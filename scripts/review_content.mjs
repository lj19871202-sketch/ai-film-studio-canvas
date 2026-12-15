#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import {
  CONTENT_REVIEW_ITEMS,
  contentAcceptanceContext,
  contentAcceptanceFileOf,
  contentAcceptanceProblems,
} from "./lib/content-acceptance.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/review_content.mjs --project <项目目录> [选项]

完整看片后记录内容验收。七项必须分别确认，不支持一键全过；未全过退出码 2。

  --film <路径>       成片，默认 07_delivery/film.mp4
  --timeline <路径>   时间线，默认 06_edit/timeline.json
  --qc <路径>         技术质检，默认 07_delivery/qc-report.json
  --board <路径>      分镜，默认 04_storyboard/storyboard.json
  --mark <标记>       例如 "cold_goal=pass,cold_obstacle=fail"
  --note <文字>       本次标记的看片依据或失败位置
  --init              只创建待验收记录；没有 --mark 时默认就是此行为

项目：${CONTENT_REVIEW_ITEMS.map(([id, label]) => `${id}（${label}）`).join("、")}`);
  process.exit(0);
}
if (!args.project || args.project === true) {
  console.error("缺少 --project。用 --help 看用法。");
  process.exit(1);
}
for (const flag of ["film", "timeline", "qc", "board", "mark", "note"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(String(args.project));
const options = {
  film: args.film || "07_delivery/film.mp4",
  timeline: args.timeline || "06_edit/timeline.json",
  qc: args.qc || "07_delivery/qc-report.json",
  board: args.board || "04_storyboard/storyboard.json",
};
const context = contentAcceptanceContext(project, options);
if (context.missing.length) {
  console.error(`内容验收缺少输入：\n${context.missing.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const file = contentAcceptanceFileOf(project, options.qc);
let previous = null;
if (fs.existsSync(file)) {
  try {
    previous = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    previous = null;
  }
}
const sameVersion = previous && Object.entries(context.hashes).every(([key, hash]) => previous[key] === hash);
const checks = Object.fromEntries(CONTENT_REVIEW_ITEMS.map(([id, label]) => [id, {
  label,
  status: sameVersion && previous.checks?.[id]?.status === "pass" ? "pass" : "pending",
  note: sameVersion ? previous.checks?.[id]?.note || "" : "",
  ...(sameVersion && previous.checks?.[id]?.status === "pass" && previous.checks[id].checked_at
    ? { checked_at: previous.checks[id].checked_at } : {}),
}]));
if (typeof args.mark === "string") {
  const known = new Set(CONTENT_REVIEW_ITEMS.map(([id]) => id));
  for (const pair of args.mark.split(",")) {
    const [id, status] = pair.split("=").map((item) => item.trim());
    if (!known.has(id) || !["pass", "fail", "pending"].includes(status)) {
      console.error(`无效标记 "${pair}"；项目名或状态不正确。`);
      process.exit(1);
    }
    checks[id].status = status;
    checks[id].note = typeof args.note === "string" ? args.note : "";
    checks[id].checked_at = new Date().toISOString();
  }
}
const record = {
  version: 1,
  reviewed_at: new Date().toISOString(),
  ...context.hashes,
  film: path.relative(project, context.files.film).replaceAll("\\", "/"),
  timeline: path.relative(project, context.files.timeline).replaceAll("\\", "/"),
  qc: path.relative(project, context.files.qc).replaceAll("\\", "/"),
  board: path.relative(project, context.files.board).replaceAll("\\", "/"),
  checks,
};
ensureDir(path.dirname(file));
fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
for (const [id, label] of CONTENT_REVIEW_ITEMS) {
  console.log(`${checks[id].status === "pass" ? "✓" : checks[id].status === "fail" ? "✗" : "·"} ${id}：${label} [${checks[id].status}]`);
}
const problems = contentAcceptanceProblems(project, options);
console.log(`内容验收：${file}`);
if (problems.length) {
  console.error(`内容验收未通过，不能生成发布包或衍生交付：\n${problems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
console.log("七项内容验收全部通过，且绑定当前成片、时间线、QC 与分镜。");
