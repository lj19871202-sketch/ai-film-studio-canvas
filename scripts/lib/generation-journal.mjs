import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 生成任务台账。
 *
 * 目的只有一个：宁可停在 unknown 等对账，也不能因为本地超时/崩溃
 * 把供应商已经接单的任务再提交一次。所有状态判断都以本文件为准，
 * 不能用“输出文件不存在”推断“任务没发生”。
 */

export const GENERATION_JOURNAL_REL = "00_producer/generation-journal.json";
export const DEFAULT_MAX_ATTEMPTS = 3;

export const JOURNAL_STATES = Object.freeze([
  "submitting",
  "submitted",
  "accepted",
  "running",
  "succeeded",
  "recovered",
  "failed",
  "cancelled",
  "unknown",
  "reconciling",
  "recovery_pending",
  "confirmed_absent",
]);

// 这些状态表示“远端可能仍有任务”，必须对账后才能再提交。
const BLOCKING_STATES = new Set([
  "submitting",
  "submitted",
  "accepted",
  "running",
  "unknown",
  "reconciling",
  "recovery_pending",
]);

// 已明确产生过一次生成尝试的状态，用于消耗重试预算。
// unknown / submitting 不消耗预算：它们还没有被远端确认。
const CONSUMING_STATES = new Set([
  "submitted",
  "accepted",
  "running",
  "succeeded",
  "recovered",
  "failed",
  "cancelled",
  "recovery_pending",
]);

const TERMINAL_STATES = new Set(["succeeded", "recovered", "failed", "cancelled", "confirmed_absent"]);

export function generationJournalFile(project) {
  return path.join(path.resolve(project), GENERATION_JOURNAL_REL);
}

export function readGenerationJournal(project) {
  try {
    const raw = JSON.parse(
      fs.readFileSync(generationJournalFile(project), "utf8").replace(/^\uFEFF/, ""),
    );
    if (!Array.isArray(raw?.entries)) throw new Error("缺少 entries");
    return {
      version: 1,
      updated_at: raw.updated_at || null,
      entries: Array.isArray(raw.entries) ? raw.entries : [],
      retry_approvals: Array.isArray(raw.retry_approvals) ? raw.retry_approvals : [],
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw Object.assign(new Error("生成台账不可读，先恢复并对账，禁止按空台账提交。"), { code: 2 });
    return { version: 1, updated_at: null, entries: [], retry_approvals: [] };
  }
}

export function writeGenerationJournal(project, journal) {
  const file = generationJournalFile(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = {
    version: 1,
    updated_at: new Date().toISOString(),
    entries: journal.entries || [],
    retry_approvals: journal.retry_approvals || [],
  };
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  try {
    fs.renameSync(temp, file);
  } catch {
    fs.rmSync(file, { force: true });
    fs.renameSync(temp, file);
  }
  return next;
}

export function sha256Text(value) {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex");
}

export function entriesFor(project, { shotId = null, stage = null } = {}) {
  return readGenerationJournal(project).entries.filter((entry) => {
    if (shotId && entry.shot_id !== shotId) return false;
    if (stage && entry.stage !== stage) return false;
    return true;
  });
}

function outputExists(project, entry) {
  if (!entry.output_file) return false;
  return fs.existsSync(path.resolve(project, entry.output_file));
}

export function isBlockingEntry(project, entry) {
  if (!entry) return false;
  if (BLOCKING_STATES.has(entry.status)) return true;
  // 远端已成功但本地还没落盘，同样不能重提。
  if (["succeeded", "recovered"].includes(entry.status) && !outputExists(project, entry)) return true;
  return false;
}

export function blockingEntry(project, { shotId, stage = "video" }) {
  const entries = entriesFor(project, { shotId, stage });
  return entries.slice().reverse().find((entry) => isBlockingEntry(project, entry)) || null;
}

export function consumedAttempts(project, { shotId, stage = "video" }) {
  return entriesFor(project, { shotId, stage })
    .filter((entry) => CONSUMING_STATES.has(entry.status))
    .length;
}

export function maxAttemptsOf(config = {}) {
  const value = Number(config?.budget?.max_generation_attempts ?? config?.max_generation_attempts);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_ATTEMPTS;
}

export function retryState(project, { shotId, stage = "video", maxAttempts = DEFAULT_MAX_ATTEMPTS }) {
  const consumed = consumedAttempts(project, { shotId, stage });
  const journal = readGenerationJournal(project);
  const approval = journal.retry_approvals
    .slice()
    .reverse()
    .find((item) => item.shot_id === shotId && item.stage === stage && !item.consumed_at) || null;
  return {
    consumed,
    max_attempts: maxAttempts,
    remaining: Math.max(0, maxAttempts - consumed),
    exhausted: consumed >= maxAttempts,
    approval,
  };
}

export function approveExtraRetry(project, { shotId, stage = "video", by, note = "", maxAttempts = null }) {
  if (!shotId) throw new Error("--approve-retry 必须指定镜头 ID");
  if (!by) throw new Error("--approve-retry 必须用 --by 记录批准人");
  if (!String(note || "").trim()) throw new Error("--approve-retry 必须记录人工审核的根因与修改方案 --note");
  let projectConfig = {};
  try {
    projectConfig = JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8").replace(/^\uFEFF/, ""));
  } catch {}
  const retry = retryState(project, { shotId, stage, maxAttempts: maxAttempts || maxAttemptsOf(projectConfig) });
  if (!retry.exhausted) throw new Error(`${shotId} 尚未达到生成上限，无需额外重试批准。`);
  if (retry.approval) throw new Error(`${shotId} 已有尚未消费的一次性人工批准，不能重复批准。`);
  const journal = readGenerationJournal(project);
  const approval = {
    approval_id: crypto.randomUUID(),
    shot_id: shotId,
    stage,
    approved_by: by,
    approved_at: new Date().toISOString(),
    note: String(note).trim(),
    consumed_at: null,
  };
  journal.retry_approvals.push(approval);
  writeGenerationJournal(project, journal);
  return approval;
}

export function beginGeneration(project, {
  shotId,
  stage = "video",
  nodeId = null,
  provider = null,
  modelId = null,
  mode = null,
  channel = "mcp",
  prompt = "",
  request = null,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  repairAuthorizationId = null,
}) {
  if (!shotId) throw new Error("生成台账缺少 shot_id");
  const active = blockingEntry(project, { shotId, stage });
  if (active) {
    const error = new Error(
      `${shotId} 存在未对账的生成任务（${active.status}，journal ${active.journal_id}，` +
        `节点 ${active.node_id || "未知"}）。先运行 node scripts/reconcile_generations.mjs ` +
        `--project "<项目>" 对账，确认原任务失败或不存在后才能重提。`,
    );
    error.code = 3;
    throw error;
  }

  const retry = retryState(project, { shotId, stage, maxAttempts });
  if (retry.exhausted && !retry.approval) {
    const approvalCommand = channel === "computer-use"
      ? `node scripts/ui_generation.mjs --project "<项目>" --approve-retry ${shotId} --by <批准人> --note "<根因与改动>"`
      : `node scripts/toonflow_bridge.mjs --project "<项目>" --shots ${shotId} --allow-paid --approve-retry ${shotId} --approve-retry-by <批准人> --approve-retry-note "<根因与改动>"`;
    const error = new Error(
      `${shotId} 已达到生成上限 ${maxAttempts} 次（retry_budget_exhausted）。` +
        `已停止自动生成，转人工核对失败原因与修改方案；确需额外生成时由人执行 ${approvalCommand}。`,
    );
    error.code = 4;
    throw error;
  }

  const journal = readGenerationJournal(project);
  const promptSha = sha256Text(prompt);
  const requestFingerprint = sha256Text(
    typeof request === "string" ? request : JSON.stringify(request || { prompt_sha256: promptSha }),
  );
  const entry = {
    journal_id: crypto.randomUUID(),
    shot_id: shotId,
    stage,
    node_id: nodeId,
    provider,
    model_id: modelId,
    mode,
    channel,
    status: "submitting",
    attempt_no: retry.consumed + 1,
    prompt_sha256: promptSha,
    request_fingerprint: requestFingerprint,
    idempotency_key: sha256Text(`${shotId}|${stage}|${nodeId || ""}|${promptSha}|${retry.consumed + 1}`),
    provider_task_id: null,
    output_file: null,
    output_sha256: null,
    error: null,
    reason_code: null,
    created_at: new Date().toISOString(),
    submitted_at: null,
    accepted_at: null,
    finished_at: null,
    updated_at: new Date().toISOString(),
    retry_approval_id: retry.approval?.approval_id || null,
    repair_authorization_id: repairAuthorizationId || null,
    history: [{ at: new Date().toISOString(), status: "submitting", note: "本地已记录提交意图" }],
  };
  if (retry.approval) {
    const stored = journal.retry_approvals.find(
      (item) => item.approval_id === retry.approval.approval_id,
    );
    if (stored) stored.consumed_at = new Date().toISOString();
  }
  journal.entries.push(entry);
  writeGenerationJournal(project, journal);
  return entry;
}

export function updateGeneration(project, journalId, patch = {}) {
  const journal = readGenerationJournal(project);
  const entry = journal.entries.find((item) => item.journal_id === journalId);
  if (!entry) throw new Error(`找不到生成台账 ${journalId}`);
  const before = entry.status;
  Object.assign(entry, patch, { updated_at: new Date().toISOString() });
  if (patch.status && patch.status !== before) {
    entry.history = [
      ...(entry.history || []),
      { at: new Date().toISOString(), status: patch.status, note: String(patch.note || "") },
    ].slice(-40);
    delete entry.note;
  }
  if (TERMINAL_STATES.has(entry.status) && !entry.finished_at) {
    entry.finished_at = new Date().toISOString();
  }
  writeGenerationJournal(project, journal);
  return entry;
}

export function markSubmissionAccepted(project, journalId, { providerTaskId = null, status = "accepted", note = "" } = {}) {
  return updateGeneration(project, journalId, {
    status,
    provider_task_id: providerTaskId,
    submitted_at: new Date().toISOString(),
    accepted_at: status === "accepted" ? new Date().toISOString() : null,
    note,
  });
}

export function markSubmissionUnknown(project, journalId, error) {
  return updateGeneration(project, journalId, {
    status: "unknown",
    error: String(error?.message || error || "提交结果未知"),
    reason_code: error?.code === "TIMEOUT" ? "submit_timeout" : "submit_error",
    note: "提交未得到明确回执；禁止自动重提，先对账",
  });
}

export function remoteStateOf(status) {
  const state = String(status?.task?.state || status?.status || "").toLowerCase();
  const taskId = status?.task?.taskId || status?.task?.id || status?.task_id || null;
  if (["succeeded", "success", "completed", "done"].includes(state)) return { state: "succeeded", taskId };
  if (["failed", "error"].includes(state)) return { state: "failed", taskId };
  if (["cancelled", "canceled", "interrupted", "aborted"].includes(state)) return { state: "cancelled", taskId };
  if (["running", "processing", "generating", "in_progress"].includes(state)) return { state: "running", taskId };
  if (["queued", "pending", "accepted", "submitted"].includes(state)) return { state: "accepted", taskId };
  return { state: "unknown", taskId };
}

export function applyRemoteState(project, entry, remote) {
  const mapped = remoteStateOf(remote);
  const patch = {
    provider_task_id: mapped.taskId || entry.provider_task_id || null,
    note: "对账更新",
  };
  if (mapped.state === "succeeded") {
    patch.status = "succeeded";
    patch.output_file = remote.outputFile || entry.output_file || null;
    patch.output_sha256 = remote.outputSha256 || entry.output_sha256 || null;
    if (!patch.output_file) {
      patch.status = "recovery_pending";
      patch.reason_code = "remote_succeeded_output_missing";
    }
  } else if (mapped.state === "failed") {
    patch.status = "failed";
    patch.error = remote.error || entry.error || "远端任务失败";
  } else if (mapped.state === "cancelled") {
    patch.status = "cancelled";
  } else if (mapped.state === "running") {
    patch.status = "running";
  } else if (mapped.state === "accepted") {
    patch.status = "accepted";
  } else {
    patch.status = "unknown";
    patch.reason_code = "reconcile_unconfirmed";
    patch.error = remote.error || "远端状态无法确认";
  }
  return updateGeneration(project, entry.journal_id, patch);
}

export function generationProblems(project, { stage = "video", shotIds } = {}) {
  const journal = readGenerationJournal(project);
  return journal.entries
    .filter((entry) => entry.stage === stage && (!shotIds || !entry.shot_id || shotIds.has(entry.shot_id)) && isBlockingEntry(project, entry))
    .map((entry) =>
      `${entry.shot_id}：生成任务 ${entry.status}（journal ${entry.journal_id}），` +
      `先对账，禁止重提。`,
    );
}
