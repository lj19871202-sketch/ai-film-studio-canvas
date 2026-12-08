import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isProcessAlive } from "./job.mjs";

/**
 * 修复方案批准 ≠ 付费生成批准。
 * 这里只管理“第二次生成”的独立授权；真正提交仍由 toonflow_bridge 执行。
 */

export const AUTHORIZATION_REL = "07_delivery/reviews/generation-authorizations.json";
export const AUTHORIZATION_LOCK_REL = "07_delivery/reviews/generation-authorizations.lock";
const ACTIVE_STATES = new Set(["requested", "approved", "consumed"]);

export function authorizationFile(project) {
  return path.join(path.resolve(project), AUTHORIZATION_REL);
}

export function authorizationLockFile(project) {
  return path.join(path.resolve(project), AUTHORIZATION_LOCK_REL);
}

export function readAuthorizations(project) {
  try {
    const raw = JSON.parse(fs.readFileSync(authorizationFile(project), "utf8").replace(/^\uFEFF/, ""));
    return { version: 1, updated_at: raw.updated_at || null, items: Array.isArray(raw.items) ? raw.items : [] };
  } catch {
    return { version: 1, updated_at: null, items: [] };
  }
}

export function writeAuthorizations(project, ledger) {
  const file = authorizationFile(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = {
    version: 1,
    updated_at: new Date().toISOString(),
    items: ledger.items || [],
  };
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
  return next;
}

export function promptSha256(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

export function requestGenerationAuthorization(project, {
  repairId = null,
  shotId,
  prompt,
  promptSha256: providedSha = null,
  by,
  reason,
  provider = "toonflow",
  nodeId = null,
}) {
  if (!shotId) throw new Error("生成授权必须指定且只能指定一个镜头");
  if (!by) throw new Error("生成授权申请必须用 --by 记录申请人");
  const sha = providedSha || promptSha256(prompt);
  if (!sha) throw new Error("生成授权必须绑定提示词 SHA-256");
  const ledger = readAuthorizations(project);
  const active = ledger.items.find(
    (item) => item.shot_id === shotId && ACTIVE_STATES.has(item.status),
  );
  if (active) {
    throw Object.assign(
      new Error(`${shotId} 已有未消费的生成授权 ${active.authorization_id}（${active.status}）。`),
      { code: 2 },
    );
  }
  const item = {
    authorization_id: crypto.randomUUID(),
    repair_id: repairId,
    shot_id: shotId,
    provider,
    node_id: nodeId,
    prompt_sha256: sha,
    requested_by: String(by),
    requested_at: new Date().toISOString(),
    reason: String(reason || ""),
    status: "requested",
    approved_by: null,
    approved_at: null,
    consumed_by: null,
    consumed_at: null,
    provider_task_id: null,
    acknowledged_at: null,
    rejected_by: null,
    rejected_at: null,
    reject_reason: null,
  };
  ledger.items.push(item);
  writeAuthorizations(project, ledger);
  return item;
}

export function approveGenerationAuthorization(project, { authorizationId, by }) {
  if (!by) throw new Error("生成授权审批必须用 --by 记录审批人");
  const ledger = readAuthorizations(project);
  const item = ledger.items.find((entry) => entry.authorization_id === authorizationId);
  if (!item) throw new Error(`找不到生成授权 ${authorizationId}`);
  if (item.status !== "requested") {
    throw Object.assign(new Error(`生成授权 ${authorizationId} 当前是 ${item.status}，不能审批。`), { code: 2 });
  }
  if (String(by) === item.requested_by) {
    throw Object.assign(new Error("生成授权必须由不同的人审批：申请人不能批准自己的申请。"), { code: 2 });
  }
  item.status = "approved";
  item.approved_by = String(by);
  item.approved_at = new Date().toISOString();
  writeAuthorizations(project, ledger);
  return item;
}

export function rejectGenerationAuthorization(project, { authorizationId, by, reason = "" }) {
  const ledger = readAuthorizations(project);
  const item = ledger.items.find((entry) => entry.authorization_id === authorizationId);
  if (!item) throw new Error(`找不到生成授权 ${authorizationId}`);
  item.status = "rejected";
  item.rejected_by = String(by || "");
  item.rejected_at = new Date().toISOString();
  item.reject_reason = String(reason);
  writeAuthorizations(project, ledger);
  return item;
}

export function preflightGenerationAuthorization(project, {
  authorizationId,
  shotId,
  prompt = null,
  promptSha256: providedSha = null,
}) {
  const ledger = readAuthorizations(project);
  const item = ledger.items.find((entry) => entry.authorization_id === authorizationId);
  if (!item) throw Object.assign(new Error(`找不到生成授权 ${authorizationId}`), { code: 2 });
  if (item.status !== "approved") {
    throw Object.assign(new Error(`生成授权 ${authorizationId} 当前是 ${item.status}，不能提交。`), { code: 2 });
  }
  if (shotId && item.shot_id !== shotId) {
    throw Object.assign(new Error(`生成授权属于 ${item.shot_id}，不能用于 ${shotId}。`), { code: 2 });
  }
  const sha = providedSha || (prompt !== null ? promptSha256(prompt) : null);
  if (sha && sha !== item.prompt_sha256) {
    throw Object.assign(
      new Error("候选提示词在审批后发生变化，原生成授权已失效；请重新申请并审批。"),
      { code: 2 },
    );
  }
  return item;
}

export function consumeGenerationAuthorization(project, {
  authorizationId,
  by,
  provider = "toonflow",
  nodeId = null,
}) {
  if (!by) throw new Error("消费生成授权必须用 --by 记录执行人");
  const lockFile = authorizationLockFile(project);
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fd = fs.openSync(lockFile, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), "utf8");
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let existing = null;
      try { existing = JSON.parse(fs.readFileSync(lockFile, "utf8")); } catch { existing = null; }
      if (existing && isProcessAlive(existing.pid)) {
        throw Object.assign(new Error("生成授权正在被另一个进程消费；稍后重试。"), { code: 2 });
      }
      fs.rmSync(lockFile, { force: true });
    }
  }
  if (fd === null) throw Object.assign(new Error("无法获取生成授权锁。"), { code: 2 });
  try {
    const ledger = readAuthorizations(project);
    const item = ledger.items.find((entry) => entry.authorization_id === authorizationId);
    if (!item) throw Object.assign(new Error(`找不到生成授权 ${authorizationId}`), { code: 2 });
    if (item.status !== "approved") {
      throw Object.assign(
        new Error(`生成授权 ${authorizationId} 当前是 ${item.status}，不能再次消费。`),
        { code: 2 },
      );
    }
    item.status = "consumed";
    item.consumed_by = String(by);
    item.consumed_at = new Date().toISOString();
    item.provider = provider || item.provider;
    item.node_id = nodeId || item.node_id;
    writeAuthorizations(project, ledger);
    return item;
  } finally {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(lockFile, { force: true });
  }
}

export function acknowledgeGenerationAuthorization(project, { authorizationId, providerTaskId }) {
  const ledger = readAuthorizations(project);
  const item = ledger.items.find((entry) => entry.authorization_id === authorizationId);
  if (!item) throw new Error(`找不到生成授权 ${authorizationId}`);
  if (!["consumed", "acknowledged"].includes(item.status)) {
    throw Object.assign(new Error(`生成授权 ${authorizationId} 尚未消费，不能回填任务 ID。`), { code: 2 });
  }
  item.status = "acknowledged";
  item.provider_task_id = providerTaskId || item.provider_task_id;
  item.acknowledged_at = new Date().toISOString();
  writeAuthorizations(project, ledger);
  return item;
}

export function authorizationProblems(project, { shotId = null } = {}) {
  const ledger = readAuthorizations(project);
  return ledger.items
    .filter((item) => (!shotId || item.shot_id === shotId) && ACTIVE_STATES.has(item.status))
    .map((item) => `${item.shot_id}：生成授权 ${item.authorization_id} 仍为 ${item.status}，未完成消费/回填。`);
}
