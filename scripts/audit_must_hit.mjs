#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { normalizeMustHit } from "./lib/shot-contract.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { reviewedVisualOf } from "./lib/shot-quality.mjs";
import { frameSamples } from "./lib/frame-sampling.mjs";
import { episodeScope, lockEpisodeCommand, scopedShotIds } from "./lib/episode-scope.mjs";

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
  --episode E01     仅复核本集并合并其他集已有记录
  --sample          本集低风险同参考空镜每四镜抽一镜，其他镜逐镜登记
  --check-history   只读核对旧视频绑定与首帧审批，不写入结论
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
const scope = episodeScope(project, args.episode);
if (args.sample && !scope) throw new Error("--sample 需要 --episode E01 等集号。");
if (scope && !args["check-history"]) lockEpisodeCommand(project, "frames");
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
const allShots = (Array.isArray(board) ? board : board?.shots) || [];
const shots = scope?.shots || allShots;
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
if (scope && marks.size) scopedShotIds(scope, [...marks.keys()].join(","));
const signed = readJson(path.join(project, "04_storyboard/frame-approval.json"), null);
const history = [];

const rows = shots.map((shot, index) => {
  const shotId = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  const items = normalizeMustHit(shot);
  const relay = scope?.relays.get(shotId);
  if (relay) {
    if (marks.has(shotId)) throw new Error(shotId + " 使用上镜尾帧，待视频阶段验证，不可标为独立首帧通过。");
    return { shot_id: shotId, must_hit: [], status: "relay", relay, frame_ready: false, visual_file: null, visual_sha256: null };
  }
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
  const changed = old && (old.visual_file !== visual.file || old.visual_sha256 !== visual.sha256);
  const legacyVideo = frameOnly && /\.(mp4|mov|webm|mkv)$/i.test(old?.visual_file || "");
  if (changed) {
    const prior = signed?.shots?.[shotId];
    history.push({ shot_id: shotId, previous: old.visual_file, current: visual.file,
      kind: legacyVideo ? "video-binding" : "changed-frame",
      prior_frame_match: Boolean(frameReady && signed?.result === "pass" && signed.confirmed_at && signed.note && prior?.file === visual.file && prior.sha256 === visual.sha256) });
  }
  let status = old?.status || "pending";
  // 清单改过就必须重新验收，不能沿用上一次的 pass。
  if (old && JSON.stringify(old.must_hit || []) !== JSON.stringify(items)) {
    status = "pending";
  }
  if (changed) {
    status = "pending";
  }
  if (items.length > 0 && !visualReady) status = "pending";
  if (items.length === 0 && !(scope && ["pass", "fail"].includes(status))) status = "no-checklist";
  if (marks.has(shotId)) {
    const requested = marks.get(shotId);
    status = requested === "pass" && !visualReady ? "pending" : requested;
  }
  const note = marks.has(shotId) && typeof args.note === "string" ? args.note : changed ? "" : old?.note || "";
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
    checked_at: marks.has(shotId) ? new Date().toISOString() : changed ? null : old?.checked_at || null,
    ...(legacyVideo ? { prior_video_review: { file: old.visual_file, sha256: old.visual_sha256, status: old.status, note: old.note, checked_at: old.checked_at } }
      : old?.prior_video_review ? { prior_video_review: old.prior_video_review } : {}),
    note,
  };
});

if (args["check-history"]) {
  console.log(JSON.stringify({ total: rows.length, mismatched: history.length, prior_frame_matches: history.filter(row => row.prior_frame_match).length, history }, null, 2));
  process.exit(0);
}
if (scope && (args.sample || rows.some(row => previousById.get(row.shot_id)?.sample))) {
  const checks = new Map(rows.map(row => [row.shot_id, { ...row, sample: previousById.get(row.shot_id)?.sample }]));
  const plan = frameSamples(project, scope, frameTasks, checks);
  for (const row of rows) {
    if (row.relay) continue;
    const sample = plan.get(row.shot_id);
    if (sample) row.sample = sample;
    if (!row.frame_ready || !row.visual_sha256) row.status = "pending";
    else if (!["pass", "fail"].includes(row.status)) {
      row.status = sample && sample.anchor !== row.shot_id ? "sampled" : "pending";
    }
  }
}
function summarize(rows) {
  return {
    total: rows.length,
    pass: rows.filter((row) => row.status === "pass").length,
    fail: rows.filter((row) => row.status === "fail").length,
    pending: rows.filter((row) => row.status === "pending").length,
    skip: rows.filter((row) => row.status === "skip").length,
    sampled: rows.filter(row => row.status === "sampled").length,
    relay: rows.filter(row => row.status === "relay").length,
    no_checklist: rows.filter((row) => row.status === "no-checklist").length,
  };
}
const summary = summarize(rows);
const merged = new Map(previousById);
for (const row of rows) merged.set(row.shot_id, row);
const allRows = scope ? allShots.map(shot => merged.get(shot.shot_id)).filter(Boolean) : rows;
const payload = {
  generated_at: new Date().toISOString(),
  project,
  board: path.relative(project, boardFile).replaceAll("\\", "/"),
  summary: summarize(allRows),
  shots: allRows,
};
ensureDir(path.dirname(outFile));
const temp = `${outFile}.${process.pid}.tmp`;
fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
fs.renameSync(temp, outFile);

const MARK = { relay: "待视频接力", sampled: "由样本覆盖", pass: "通过", fail: "失败", pending: "待验收", skip: "跳过", "no-checklist": "无清单" };
const md = `# MUST-HIT 逐镜验收

- 生成时间：${payload.generated_at}
- 项目：\`${project}\`
- 镜头：${summary.total} 个；通过 ${summary.pass}；失败 ${summary.fail}；待验收 ${summary.pending}；无清单 ${summary.no_checklist}；抽检覆盖 ${summary.sampled}；接力 ${summary.relay}

| 镜头 | 状态 | 清单 | 首帧 | 片段 |
|---|---|---|---|---|
${rows
  .map(
    (row) =>
      `| ${row.shot_id} | ${MARK[row.status]} ${row.sample?.anchor || row.relay?.from || ""} | ${row.must_hit.length} | ${row.frame_ready ? "有" : "缺"} | ${row.clip ? "有" : "缺"} |`,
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
const mdFile = outFile.replace(/\.json$/i, scope ? `-${scope.id}.md` : ".md");
fs.writeFileSync(mdFile, md, "utf8");

if (args.json) {
  console.log(JSON.stringify({ ...payload, summary, shots: rows }, null, 2));
} else {
  console.log(`验收清单：${outFile}`);
  console.log(`可读报告：${mdFile}`);
  console.log(
    `镜头 ${summary.total} 个；通过 ${summary.pass}；失败 ${summary.fail}；待验收 ${summary.pending}；无清单 ${summary.no_checklist}；抽检覆盖 ${summary.sampled}；接力 ${summary.relay}`,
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
