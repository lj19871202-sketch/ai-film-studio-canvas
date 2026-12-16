#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { normalizeMustHit } from "./lib/shot-contract.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { reviewedVisualOf } from "./lib/shot-quality.mjs";

/**
 * MUST-HIT 逐镜验收。
 *
 * 只读分镜与素材，生成可核对的清单；agent 看完首帧/片段后用 --mark 记录结论。
 * 不调用模型、不产生费用、不改分镜。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/audit_must_hit.mjs --project <项目目录> [选项]

把每镜的 must_hit 变成逐项验收清单，记录通过/失败。

  --board <相对路径>   分镜文件，默认 04_storyboard/storyboard.json
  --out <相对路径>     报告文件，默认 04_storyboard/must-hit.json
  --mark "S001=pass,S002=fail"   记录验收结论
  --note <文字>        给本次标记附一句说明
  --strict             有 pending 或 fail 时退出码 2
  --json               终端只输出 JSON

状态：pending / pass / fail / skip / no-checklist
缺 must_hit 的镜头记为 no-checklist，不阻断；--strict 只拦 pending 与 fail。
路线 A 只绑定当前首帧，视频由 videos 统一复审。换素材后自动回到 pending。`);
  process.exit(0);
}
if (!args.project || args.project === true) {
  console.error("缺少 --project。用 --help 看用法。");
  process.exit(1);
}

const project = path.resolve(String(args.project));
const configFile = path.join(project, "00_producer/project.json");
const frameOnly = fs.existsSync(configFile) && JSON.parse(fs.readFileSync(configFile, "utf8").replace(/^\uFEFF/, ""))?.channels?.route === "A";
const boardFile = path.resolve(project, args.board || "04_storyboard/storyboard.json");
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}
const outFile = path.resolve(project, args.out || "04_storyboard/must-hit.json");

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const board = readJson(boardFile, null);
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头。");
  process.exit(1);
}
const previous = readJson(outFile, { shots: [] });
const previousById = new Map(
  (previous.shots || []).map((item) => [String(item.shot_id), item]),
);
const frameTasks = new Map(
  (readJson(path.join(project, "05_assets/frame-tasks.json"), { tasks: [] }).tasks || [])
    .filter((task) => task?.shot_id)
    .map((task) => [String(task.shot_id), task]),
);

const marks = new Map();
if (typeof args.mark === "string") {
  for (const pair of args.mark.split(",")) {
    const [id, status] = pair.split("=").map((item) => item.trim());
    if (!id || !status) continue;
    if (!["pending", "pass", "fail", "skip"].includes(status)) {
      console.error(`--mark ${id}: 状态 "${status}" 无效，只能是 pending / pass / fail / skip`);
      process.exit(1);
    }
    marks.set(id, status);
  }
}

const rows = shots.map((shot, index) => {
  const shotId = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  const items = normalizeMustHit(shot);
  const frame = findFrameFile(project, shotId)?.relative || null;
  const clipRel = `06_video/clips/${shotId}.mp4`;
  const clip = fs.existsSync(path.resolve(project, clipRel)) ? clipRel : null;
  const frameTask = frameTasks.get(shotId);
  // 文件还在不代表当前提示词/参考版本已生成成功。--force-frames 未付费
  // 或生成失败时会保留旧图作历史证据，此时 frame-tasks 才是就绪依据。
  const frameReady = Boolean(frame) && (frameTask ? frameTask.frame_ready === true : false);
  const visualReady = (!frameOnly && Boolean(clip)) || frameReady;
  const old = previousById.get(shotId);
  const visual = reviewedVisualOf(project, shotId, frameOnly);
  let status = old?.status || "pending";
  // 清单改过就必须重新验收，不能沿用上一次的 pass。
  if (old && JSON.stringify(old.must_hit || []) !== JSON.stringify(items)) {
    status = "pending";
  }
  if (old && (old.visual_file !== visual.file || old.visual_sha256 !== visual.sha256)) {
    status = "pending";
  }
  if (items.length > 0 && !visualReady) status = "pending";
  if (items.length === 0) status = "no-checklist";
  if (marks.has(shotId)) {
    const requested = marks.get(shotId);
    status = requested === "pass" && !visualReady ? "pending" : requested;
  }
  const note = marks.has(shotId) && typeof args.note === "string" ? args.note : old?.note || "";
  return {
    shot_id: shotId,
    must_hit: items,
    frame: frameReady ? frame : null,
    frame_ready: frameReady,
    stale_frame: frame && !frameReady ? frame : null,
    clip,
    visual_file: visual.file,
    visual_sha256: visual.sha256,
    status,
    checked_at: marks.has(shotId) ? new Date().toISOString() : old?.checked_at || null,
    note,
  };
});

const summary = {
  total: rows.length,
  pass: rows.filter((row) => row.status === "pass").length,
  fail: rows.filter((row) => row.status === "fail").length,
  pending: rows.filter((row) => row.status === "pending").length,
  skip: rows.filter((row) => row.status === "skip").length,
  no_checklist: rows.filter((row) => row.status === "no-checklist").length,
};
const payload = {
  generated_at: new Date().toISOString(),
  project,
  board: path.relative(project, boardFile).replaceAll("\\", "/"),
  summary,
  shots: rows,
};
ensureDir(path.dirname(outFile));
fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

const MARK = { pass: "通过", fail: "失败", pending: "待验收", skip: "跳过", "no-checklist": "无清单" };
const md = `# MUST-HIT 逐镜验收

- 生成时间：${payload.generated_at}
- 项目：\`${project}\`
- 镜头：${summary.total} 个；通过 ${summary.pass}；失败 ${summary.fail}；待验收 ${summary.pending}；无清单 ${summary.no_checklist}

| 镜头 | 状态 | 清单 | 首帧 | 片段 |
|---|---|---|---|---|
${rows
  .map(
    (row) =>
      `| ${row.shot_id} | ${MARK[row.status]} | ${row.must_hit.length} | ${row.frame_ready ? "有" : "缺"} | ${row.clip ? "有" : "缺"} |`,
  )
  .join("\n")}

${rows
  .filter((row) => row.must_hit.length > 0)
  .map(
    (row) => `## ${row.shot_id} · ${MARK[row.status]}

${row.must_hit.map((item) => `- [${row.status === "pass" ? "x" : " "}] ${item}`).join("\n")}

- 首帧：${row.frame || "未生成"}
- 旧图（未计入当前版本）：${row.stale_frame || "无"}
- 片段：${row.clip || "未生成"}
${row.note ? `- 备注：${row.note}` : ""}`,
  )
  .join("\n\n")}

* 验收记录用 \`--mark "S001=pass,S002=fail"\` 写回；agent 必须先看首帧或片段，再打标。
`;
const mdFile = outFile.replace(/\.json$/i, ".md");
fs.writeFileSync(mdFile, md, "utf8");

if (args.json) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(`验收清单：${outFile}`);
  console.log(`可读报告：${mdFile}`);
  console.log(
    `镜头 ${summary.total} 个；通过 ${summary.pass}；失败 ${summary.fail}；待验收 ${summary.pending}；无清单 ${summary.no_checklist}`,
  );
  for (const row of rows) {
    const mark = row.status === "pass" ? "✓" : row.status === "fail" ? "✗" : "·";
    console.log(`${mark} ${row.shot_id}（${MARK[row.status]}）：${row.must_hit.join("；") || "无清单"}`);
  }
}

if (args.strict && (summary.pending > 0 || summary.fail > 0)) {
  console.error(
    `--strict：还有 ${summary.pending} 镜待验收、${summary.fail} 镜失败，先看完再交付。`,
  );
  process.exit(2);
}
process.exit(0);
