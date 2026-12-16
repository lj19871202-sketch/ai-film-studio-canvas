import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { findFrameFile } from "./timeline.mjs";
import { normalizeMustHit } from "./shot-contract.mjs";
import { resolveFrameReferences } from "./frame-references.mjs";

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function reviewedVisualOf(project, shotId, frameOnly = false) {
  for (const ext of frameOnly ? [] : ["mp4", "mov", "webm", "mkv"]) {
    const relative = `06_video/clips/${shotId}.${ext}`;
    const file = path.resolve(project, relative);
    if (fs.existsSync(file)) return { file: relative, sha256: hashFile(file) };
  }
  const frame = findFrameFile(project, shotId);
  return frame ? { file: frame.relative, sha256: hashFile(frame.absolute) } : { file: null, sha256: null };
}

export function mustHitProblems(project, shots) {
  const frameOnly = readJson(path.join(project, "00_producer/project.json"))?.channels?.route === "A";
  const report = readJson(path.join(project, "04_storyboard/must-hit.json"));
  const problems = [];
  const rows = new Map((report?.shots || []).map((row) => [String(row.shot_id), row]));
  for (const shot of shots) {
    const items = normalizeMustHit(shot);
    if (!items.length) continue;
    const id = String(shot.shot_id || "");
    const row = rows.get(id);
    if (!row) {
      problems.push(`${id}：MUST-HIT 尚未生成验收记录；先看首帧/片段并运行 audit_must_hit.mjs。`);
      continue;
    }
    if (JSON.stringify(row.must_hit || []) !== JSON.stringify(items)) {
      problems.push(`${id}：MUST-HIT 已改过，旧验收失效；重新运行 audit_must_hit.mjs。`);
      continue;
    }
    const current = reviewedVisualOf(project, id, frameOnly);
    if (!current.file || row.visual_file !== current.file || row.visual_sha256 !== current.sha256) {
      problems.push(`${id}：首帧或片段在 MUST-HIT 验收后发生变化，必须重新验收。`);
      continue;
    }
    if (row.status !== "pass") problems.push(`${id}：MUST-HIT 状态为 ${row.status || "pending"}，不能进入正式生产。`);
  }
  return problems;
}

export function referenceProblems(project, shots) {
  if (String(readJson(path.join(project, "00_producer/project.json"))?.channels?.route || "").toUpperCase() === "C") return [];
  if (!shots.some((shot) => (shot.characters || []).length || (shot.props || []).length || shot.scene_id || Array.isArray(shot.references))) return [];
  if (!readJson(path.join(project, "05_assets/asset-manifest.json"))) return [];
  const report = readJson(path.join(project, "08_records/reference-audit.json"));
  if (!report) return ["缺少当前参考审计：运行 audit_references.mjs，确认角色、服装、道具与场景绑定。"];
  const rows = new Map((report.shots || []).map((row) => [String(row.shot_id), row]));
  return shots.flatMap((shot) => {
    const id = String(shot.shot_id || "");
    const row = rows.get(id);
    if (!row) return [`${id}：参考审计未覆盖当前镜头。`];
    if (row.shot_hash !== hashShotReferences(shot)) return [`${id}：参考绑定在审计后发生变化，重新运行 audit_references.mjs。`];
    if (JSON.stringify(row.resolved_signature || []) !== JSON.stringify(referenceSignature(project, shot))) return [`${id}：实际参考文件在审计后发生变化，重新运行 audit_references.mjs。`];
    return (row.issues || []).map((issue) => `${id}：${issue}`);
  });
}

export function referenceSignature(project, shot) {
  const bible = readJson(path.join(project, "03_direction/visual-bible.json")) || {};
  const manifest = readJson(path.join(project, "05_assets/asset-manifest.json")) || {};
  return resolveFrameReferences({ project, shot, bible, assetManifest: manifest }).references
    .map((item) => ({ id: item.id, kind: item.kind, file: item.rel, sha256: hashFile(path.resolve(project, item.rel)) }));
}

export function hashShotReferences(shot) {
  return JSON.stringify({
    characters: shot.characters || [],
    props: shot.props || [],
    scene_id: shot.scene_id || null,
    references: shot.references ?? null,
  });
}
