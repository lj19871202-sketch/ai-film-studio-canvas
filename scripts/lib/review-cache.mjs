import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const REVIEW_CACHE_VERSION = "codex-review-cache-v2";
const CACHE_FILE = "07_delivery/reviews/review-cache.json";
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
};
function inside(root, rel) {
  const absolute = path.resolve(root, rel);
  const relative = path.relative(path.resolve(root), absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return { absolute, relative: relative.split(path.sep).join("/") };
}
function readCache(project) {
  const file = path.join(project, CACHE_FILE);
  if (!fs.existsSync(file)) return { schema_version: 1, entries: {} };
  const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (value.schema_version !== 1 || !value.entries || typeof value.entries !== "object") throw new Error("审核缓存索引格式无效");
  return value;
}
function writeCache(project, cache) {
  const file = path.join(project, CACHE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  cache.updated_at = new Date().toISOString();
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}


export function codexReviewerFingerprint({ command = "codex", env = process.env, home = os.homedir() } = {}) {
  const configCandidates = [
    env.CODEX_HOME ? path.join(env.CODEX_HOME, "config.toml") : null,
    path.join(home, ".codex", "config.toml"),
    path.join(home, ".config", "codex", "config.toml"),
  ].filter(Boolean);
  const configFile = configCandidates.find((file) => fs.existsSync(file) && fs.statSync(file).isFile()) || null;
  const configSha256 = configFile ? digest(fs.readFileSync(configFile)) : null;
  return { engine: "codex-cli", command, model: env.CODEX_MODEL || null, profile: env.CODEX_REVIEW_PROFILE || null, config_sha256: configSha256 };
}

export function reviewCacheKey(input = {}) {
  return digest(stable({ version: REVIEW_CACHE_VERSION, ...input }));
}

/** Reuse only a fresh, intact report for exactly the same media, prompt, packet and reviewer configuration. */
export function findCachedReview({ project, key, ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  if (!project || !/^[a-f0-9]{64}$/.test(String(key || ""))) return null;
  const cache = readCache(path.resolve(project));
  const entry = cache.entries[key];
  if (!entry || !Number.isFinite(Date.parse(entry.cached_at))) return null;
  if (now - Date.parse(entry.cached_at) > ttlMs) return null;
  const reportRef = inside(project, entry.report);
  if (!reportRef || !fs.existsSync(reportRef.absolute) || !fs.statSync(reportRef.absolute).isFile()) return null;
  const bytes = fs.readFileSync(reportRef.absolute);
  if (digest(bytes) !== entry.report_sha256) return null;
  let report;
  try { report = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, "")); } catch { return null; }
  if (!(report?.review_id || report?.report_id) || !Array.isArray(report.issues)) return null;
  return { report, report_path: reportRef.relative, cache_key: key, cached_at: entry.cached_at };
}

export function storeCachedReview({ project, key, reportPath, report, metadata = {} } = {}) {
  if (!project || !/^[a-f0-9]{64}$/.test(String(key || ""))) throw new Error("审核缓存需要有效项目目录和 SHA-256 key");
  const ref = inside(project, reportPath);
  if (!ref || !fs.existsSync(ref.absolute) || !fs.statSync(ref.absolute).isFile()) throw new Error("缓存报告必须是项目目录内已存在的文件");
  const bytes = fs.readFileSync(ref.absolute);
  const parsed = report || JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  if (!(parsed?.review_id || parsed?.report_id) || !Array.isArray(parsed.issues)) throw new Error("不能缓存无效审核报告");
  const cache = readCache(path.resolve(project));
  cache.entries[key] = {
    report: ref.relative,
    report_sha256: digest(bytes),
    review_id: parsed.review_id || parsed.report_id,
    cached_at: new Date().toISOString(),
    metadata: { ...metadata },
  };
  // Bound index growth; preserve newest 500 entries.
  const rows = Object.entries(cache.entries).sort((a, b) => Date.parse(b[1]?.cached_at || 0) - Date.parse(a[1]?.cached_at || 0)).slice(0, 500);
  cache.entries = Object.fromEntries(rows);
  writeCache(path.resolve(project), cache);
  return cache.entries[key];
}

export function reviewCacheStats(project) {
  const cache = readCache(path.resolve(project));
  const entries = Object.values(cache.entries);
  return { file: CACHE_FILE, entries: entries.length, oldest: entries.map((entry) => entry.cached_at).filter(Boolean).sort()[0] || null, newest: entries.map((entry) => entry.cached_at).filter(Boolean).sort().at(-1) || null };
}
