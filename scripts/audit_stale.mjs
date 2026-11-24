#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { resolveFrameReferences } from "./lib/frame-references.mjs";

/**
 * 造型版本传播：资产换了，依赖它的首帧和片段必须知道。
 *
 * 用内容 hash 判断，不靠文件名里的 v01/v02。首次运行只建基线；
 * 之后每次运行对比：资产变了但首帧没重做 → frame-stale，
 * 首帧变了但片段没重做 → clip-stale。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/audit_stale.mjs --project <项目目录> [选项]

  --board <相对路径>   分镜文件，默认 04_storyboard/storyboard.json
  --baseline <相对路径> 版本基线，默认 08_records/asset-versions.json
  --json               终端只输出 JSON

只读素材、写基线与报告，不调用模型、不产生费用。
退出码：0 = 无过期；2 = 有首帧或片段需要重做；1 = 输入缺失。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const boardFile = path.resolve(project, args.board || "04_storyboard/storyboard.json");
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}
const baselineFile = path.resolve(
  project,
  args.baseline || "08_records/asset-versions.json",
);

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const RECHECK_BYTES = 512 * 1024 * 1024;

function hashOf(file) {
  const absolute = path.resolve(project, file);
  if (!fs.existsSync(absolute)) return null;
  const size = fs.statSync(absolute).size;
  if (size > RECHECK_BYTES) return `size:${size}:mtime:${fs.statSync(absolute).mtimeMs}`;
  return crypto.createHash("sha256").update(fs.readFileSync(absolute)).digest("hex");
}

const board = readJson(boardFile, null);
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头。");
  process.exit(1);
}
const bible = readJson(path.join(project, "03_direction/visual-bible.json"), {});
const manifest = readJson(path.join(project, "05_assets/asset-manifest.json"), {
  characters: [],
  locations: [],
  props: [],
});
const previous = readJson(baselineFile, null);
const previousAssets = previous?.assets || {};
const previousShots = previous?.shots || {};
const firstRun = !previous;

const assets = {};
const changedAssets = [];

function rememberAsset(file) {
  if (!file || assets[file]) return;
  const sha = hashOf(file);
  if (!sha) {
    assets[file] = { missing: true };
    return;
  }
  assets[file] = { sha256: sha, seen_at: new Date().toISOString() };
  const old = previousAssets[file];
  if (old && old.sha256 && old.sha256 !== sha) {
    changedAssets.push({ file, reason: "content-changed" });
  }
}

for (const group of ["characters", "locations", "props"]) {
  for (const item of manifest[group] || []) {
    for (const key of ["master", "image", "sheet", "portrait"]) {
      if (item?.[key]) rememberAsset(item[key]);
    }
  }
}

const rows = shots.map((shot, index) => {
  const shotId = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  const resolved = resolveFrameReferences({
    project,
    shot,
    assetManifest: manifest,
    bible,
    maxRefs: 8,
  });
  const refs = resolved.references.map((item) => item.rel);
  for (const ref of refs) rememberAsset(ref);

  const frame = fs.existsSync(path.resolve(project, `05_assets/frames/${shotId}.png`))
    ? `05_assets/frames/${shotId}.png`
    : null;
  const clip = fs.existsSync(path.resolve(project, `06_video/clips/${shotId}.mp4`))
    ? `06_video/clips/${shotId}.mp4`
    : null;
  const frameSha = frame ? hashOf(frame) : null;
  const clipSha = clip ? hashOf(clip) : null;
  const before = previousShots[shotId] || null;

  const refReasons = [];
  if (!firstRun && before) {
    const beforeRefs = before.refs || [];
    const added = refs.filter((ref) => !beforeRefs.includes(ref));
    const removed = beforeRefs.filter((ref) => !refs.includes(ref));
    if (added.length) {
      refReasons.push(`新增参考 ${added.map((ref) => path.basename(ref)).join("、")}`);
    }
    if (removed.length) {
      refReasons.push(`参考解绑 ${removed.map((ref) => path.basename(ref)).join("、")}`);
    }
  }

  const refChanged = !firstRun && refs.some((ref) => {
    const now = assets[ref]?.sha256;
    const old = previousAssets[ref]?.sha256;
    return old && now && old !== now;
  });
  if (refChanged) refReasons.push("参考资产内容已变化");

  const frameChanged = Boolean(frameSha && before?.frame_sha && frameSha !== before.frame_sha);
  const frameNewerThanClip = Boolean(
    frame &&
      clip &&
      fs.statSync(path.resolve(project, frame)).mtimeMs >
        fs.statSync(path.resolve(project, clip)).mtimeMs,
  );
  const frameStale = Boolean(frame && refReasons.length > 0 && !frameChanged);
  const clipStale = Boolean(clip && (frameStale || frameNewerThanClip));
  const reasons = [...refReasons];
  if (clipStale && frameNewerThanClip) reasons.push("首帧比片段新，片段未重做");

  return {
    shot_id: shotId,
    refs,
    frame,
    clip,
    frame_sha: frameSha,
    clip_sha: clipSha,
    frame_stale: frameStale,
    clip_stale: clipStale,
    reasons,
  };
});

const summary = {
  shots: rows.length,
  changed_assets: changedAssets.length,
  stale_frames: rows.filter((row) => row.frame_stale).length,
  stale_clips: rows.filter((row) => row.clip_stale).length,
  first_run: firstRun,
};
const payload = {
  generated_at: new Date().toISOString(),
  project,
  summary,
  changed_assets: changedAssets,
  shots: rows,
};
const baseline = {
  generated_at: payload.generated_at,
  project,
  assets,
  shots: Object.fromEntries(
    rows.map((row) => [
      row.shot_id,
      { refs: row.refs, frame: row.frame, frame_sha: row.frame_sha, clip: row.clip, clip_sha: row.clip_sha },
    ]),
  ),
};

ensureDir(path.dirname(baselineFile));
fs.writeFileSync(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
const reportFile = path.resolve(project, "08_records/stale-report.json");
ensureDir(path.dirname(reportFile));
fs.writeFileSync(reportFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
const mdFile = reportFile.replace(/\.json$/i, ".md");
fs.writeFileSync(
  mdFile,
  `# 造型版本传播审计

- 生成时间：${payload.generated_at}
- 项目：\`${project}\`
- 镜头：${summary.shots}；资产变化：${summary.changed_assets}；首帧过期：${summary.stale_frames}；片段过期：${summary.stale_clips}
${firstRun ? "- 本次为首次运行，已建立基线；下次资产变化才会报过期\n" : ""}
| 镜头 | 参考 | 首帧 | 片段 | 原因 |
|---|---|---|---|---|
${rows
  .map(
    (row) =>
      `| ${row.shot_id} | ${row.refs.length} | ${row.frame_stale ? "过期" : row.frame ? "有效" : "缺"} | ${row.clip_stale ? "过期" : row.clip ? "有效" : "缺"} | ${row.reasons.join("；") || "-"} |`,
  )
  .join("\n")}
`,
  "utf8",
);

if (args.json) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(`版本基线：${baselineFile}`);
  console.log(`审计报告：${reportFile}`);
  console.log(`可读报告：${mdFile}`);
  console.log(
    `镜头 ${summary.shots}；资产变化 ${summary.changed_assets}；首帧过期 ${summary.stale_frames}；片段过期 ${summary.stale_clips}${firstRun ? "（首次运行，已建基线）" : ""}`,
  );
  for (const row of rows) {
    if (!row.frame_stale && !row.clip_stale) continue;
    console.log(
      `- ${row.shot_id}：${row.frame_stale ? "首帧过期" : ""}${row.frame_stale && row.clip_stale ? "，" : ""}${row.clip_stale ? "片段过期" : ""}（${row.reasons.join("；")}）`,
    );
  }
}

process.exit(summary.stale_frames > 0 || summary.stale_clips > 0 ? 2 : 0);
