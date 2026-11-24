import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

export function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function relativeFile(project, file) {
  return path.relative(project, file).replaceAll("\\", "/");
}

export function fileEvidence(project, file) {
  const absolute = path.resolve(project, file);
  if (!fs.existsSync(absolute)) return null;
  return { file: relativeFile(project, absolute), sha256: hashFile(absolute) };
}

export function evidenceMatches(project, recorded, file) {
  const current = fileEvidence(project, file);
  return Boolean(current && recorded?.file === current.file && recorded?.sha256 === current.sha256);
}

export function clipFileOf(project, shotId) {
  for (const ext of ["mp4", "mov", "webm", "mkv"]) {
    const relative = `06_video/clips/${shotId}.${ext}`;
    if (fs.existsSync(path.resolve(project, relative))) return relative;
  }
  return null;
}

export function clipEvidenceOf(project, shotId) {
  const file = clipFileOf(project, shotId);
  return file ? fileEvidence(project, file) : null;
}

export function evidenceRel(value) {
  return value?.file || value || null;
}
