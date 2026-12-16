import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const JOB_VERSION = 1;
const SUMMARY_MAX_BYTES = 2048;
const ANOMALY_LIMIT = 20;

export function jobsDir(project) {
  return path.join(path.resolve(project), "00_producer/jobs");
}

export function newBatchId(stage) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  // 秒级时间戳不足以区分同一秒启动的两个批次；加随机后缀，避免台账互相覆盖。
  return `${String(stage || "job").toUpperCase()}-${stamp}-${crypto.randomBytes(3).toString("hex")}`;
}

export function projectLockFile(project) {
  return path.join(path.resolve(project), "00_producer/locks/workflow.lock");
}

export function readProjectLock(project) {
  return readJson(projectLockFile(project));
}

function writeLock(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, "wx");
  try {
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 同一项目只允许一个生成/渲染流程。wx 创建是原子操作；
 * 旧锁只在 PID 已退出时回收，活进程的锁绝不抢占。
 */
export function acquireProjectLock(project, {
  stage = null,
  batchId = null,
  pid = process.pid,
  token = null,
} = {}) {
  const file = projectLockFile(project);
  const payload = {
    version: 1,
    token: token || crypto.randomUUID(),
    pid,
    stage,
    batch_id: batchId,
    created_at: new Date().toISOString(),
    heartbeat_at: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeLock(file, payload);
      return payload;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = readJson(file);
      if (existing && isProcessAlive(existing.pid)) {
        const conflict = new Error(
          `项目已有活动锁：${existing.stage || "未知阶段"} / PID ${existing.pid}` +
            `${existing.batch_id ? ` / 批次 ${existing.batch_id}` : ""}。` +
            `先查看 --job-status；锁文件 ${path.relative(project, file).replaceAll("\\", "/")}。`,
        );
        conflict.code = 2;
        throw conflict;
      }
      // PID 已退出或锁内容损坏：安全回收后重试一次。
      fs.rmSync(file, { force: true });
    }
  }
  throw Object.assign(new Error("无法获取项目锁，请检查 00_producer/locks/workflow.lock。"), { code: 2 });
}

export function assertProjectLock(project, token) {
  const existing = readProjectLock(project);
  if (!existing || !token || existing.token !== token) {
    throw Object.assign(
      new Error("项目锁已失效或被其他流程替换；为避免并发生成，本次执行已停止。"),
      { code: 2 },
    );
  }
  return existing;
}

export function touchProjectLock(project, token) {
  const existing = readProjectLock(project);
  if (!existing || existing.token !== token) return null;
  const next = { ...existing, heartbeat_at: new Date().toISOString() };
  fs.writeFileSync(projectLockFile(project), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

export function releaseProjectLock(project, token) {
  const existing = readProjectLock(project);
  if (!existing || (token && existing.token !== token)) return false;
  fs.rmSync(projectLockFile(project), { force: true });
  return true;
}

export function jobFile(project, id) {
  return path.join(jobsDir(project), `${id}.json`);
}

export function jobLog(project, id) {
  return path.join(jobsDir(project), `${id}.log`);
}

export function summaryFile(project, id) {
  return path.join(jobsDir(project), `${id}.summary.json`);
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  try {
    fs.renameSync(temp, file);
  } catch {
    fs.rmSync(file, { force: true });
    fs.renameSync(temp, file);
  }
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

export function createJob(project, { stage, batchId = null, total = 0, args = {}, maxRuntimeMs = 30 * 60 * 1000 } = {}) {
  const id = batchId || newBatchId(stage);
  const now = new Date().toISOString();
  const job = {
    version: JOB_VERSION,
    batch_id: id,
    stage,
    project: path.resolve(project),
    status: "queued",
    pid: null,
    created_at: now,
    started_at: null,
    heartbeat_at: null,
    finished_at: null,
    total,
    done: 0,
    failed: 0,
    timeout: 0,
    skipped: 0,
    phase: null,
    anomalies: [],
    args,
    log_path: path.relative(project, jobLog(project, id)).replaceAll("\\", "/"),
    summary_path: path.relative(project, summaryFile(project, id)).replaceAll("\\", "/"),
    max_runtime_ms: maxRuntimeMs,
  };
  writeJson(jobFile(project, id), job);
  return job;
}

export function loadJob(project, id) {
  if (!id) return null;
  return readJson(jobFile(project, id));
}

export function updateJob(project, id, patch = {}) {
  const current = loadJob(project, id);
  if (!current) throw new Error(`找不到批次 ${id}`);
  const next = {
    ...current,
    ...patch,
    anomalies: patch.anomalies ? patch.anomalies.slice(0, ANOMALY_LIMIT) : current.anomalies,
    heartbeat_at: new Date().toISOString(),
  };
  if (["queued", "running"].includes(next.status)) {
    next.finished_at = null;
    delete next.error;
  }
  if (["passed", "failed", "timeout", "interrupted", "awaiting_approval", "awaiting_ui", "configured"].includes(next.status) && !patch.heartbeat_at) {
    next.finished_at ||= new Date().toISOString();
  }
  writeJson(jobFile(project, id), next);
  return next;
}

export function listJobs(project, { limit = 20 } = {}) {
  const dir = jobsDir(project);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith(".json") && !name.endsWith(".summary.json"))
    .map((name) => readJson(path.join(dir, name)))
    .filter(Boolean)
    .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
    .slice(0, limit);
}

export function latestJob(project, stage = null, { unfinished = false } = {}) {
  return listJobs(project, { limit: 100 }).find((job) => {
    if (stage && job.stage !== stage) return false;
    if (unfinished && !["queued", "running"].includes(job.status)) return false;
    return true;
  }) || null;
}

export function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

export function activeJobConflict(project, { stage = null } = {}) {
  const active = scanUnfinished(project).find((job) =>
    ["queued", "running"].includes(job.status) && isProcessAlive(job.pid) && (!stage || job.stage === stage)
  );
  return active || null;
}

export function guardActiveJob(project, stage) {
  const conflict = activeJobConflict(project, { stage });
  if (!conflict) return;
  throw Object.assign(new Error(`已有活动批次 ${conflict.batch_id}（${conflict.stage}，PID ${conflict.pid}）。先用 --job-status ${conflict.batch_id} 查看，避免并行占用同一画布。`), { code: 2 });
}

export function scanUnfinished(project, { markInterrupted = true } = {}) {
  const unfinished = listJobs(project, { limit: 100 }).filter((job) => ["queued", "running"].includes(job.status));
  if (!markInterrupted) return unfinished;
  return unfinished.map((job) => {
    if (isProcessAlive(job.pid)) return job;
    return updateJob(project, job.batch_id, {
      status: "interrupted",
      error: "后台进程已退出，阶段未完成；请用 --job-resume 继续。",
    });
  });
}

function compactAnomalies(anomalies = []) {
  return anomalies.slice(0, ANOMALY_LIMIT).map((item) => ({
    id: String(item.id || "unknown"),
    kind: String(item.kind || "failed"),
    message: String(item.message || "").replace(/\s+/g, " ").slice(0, 240),
  }));
}

export function writeSummary(project, id, summary = {}) {
  const current = loadJob(project, id) || {};
  const payload = {
    batch_id: id,
    stage: summary.stage || current.stage,
    status: summary.status || current.status,
    total: Number(summary.total ?? current.total ?? 0),
    generated: Number(summary.generated ?? 0),
    skipped: Number(summary.skipped ?? current.skipped ?? 0),
    failed: Number(summary.failed ?? current.failed ?? 0),
    timeout: Number(summary.timeout ?? current.timeout ?? 0),
    pending: Number(summary.pending ?? 0),
    rejected: Number(summary.rejected ?? 0),
    anomalies: compactAnomalies(summary.anomalies || current.anomalies),
    next: summary.next || null,
    report_path: summary.report_path || null,
    updated_at: new Date().toISOString(),
  };
  let text = `${JSON.stringify(payload, null, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > SUMMARY_MAX_BYTES) {
    payload.anomalies = payload.anomalies.slice(0, 5);
    payload.anomalies.forEach((item) => { item.message = item.message.slice(0, 120); });
    text = `${JSON.stringify(payload, null, 2)}\n`;
  }
  fs.mkdirSync(path.dirname(summaryFile(project, id)), { recursive: true });
  fs.writeFileSync(summaryFile(project, id), text, "utf8");
  if (current.batch_id) updateJob(project, id, { summary_path: path.relative(project, summaryFile(project, id)).replaceAll("\\", "/") });
  return payload;
}

export function readSummary(project, id) {
  return readJson(summaryFile(project, id));
}

export function relativeJobPath(project, id) {
  return path.relative(project, jobFile(project, id)).replaceAll("\\", "/");
}
