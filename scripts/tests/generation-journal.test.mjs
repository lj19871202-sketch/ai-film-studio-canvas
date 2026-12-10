import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyRemoteState,
  approveExtraRetry,
  beginGeneration,
  blockingEntry,
  markSubmissionUnknown,
  readGenerationJournal,
  retryState,
  updateGeneration,
} from "../lib/generation-journal.mjs";
import {
  acquireProjectLock,
  releaseProjectLock,
  projectLockFile,
} from "../lib/job.mjs";

function tempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-journal-"));
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  return project;
}

test("unknown submission blocks resubmit until reconciled", () => {
  const project = tempProject();
  const entry = beginGeneration(project, {
    shotId: "S001",
    nodeId: "node-1",
    prompt: "shot one",
    maxAttempts: 3,
  });
  assert.equal(entry.status, "submitting");
  assert.ok(entry.idempotency_key);

  markSubmissionUnknown(project, entry.journal_id, new Error("timeout"));
  assert.equal(readGenerationJournal(project).entries[0].status, "unknown");
  assert.equal(blockingEntry(project, { shotId: "S001" }).status, "unknown");
  assert.throws(
    () => beginGeneration(project, { shotId: "S001", nodeId: "node-1", prompt: "shot one" }),
    (error) => error.code === 3 && /对账/.test(error.message),
  );

  const reconciled = applyRemoteState(project, readGenerationJournal(project).entries[0], {
    status: "failed",
    error: "provider rejected",
  });
  assert.equal(reconciled.status, "failed");
  assert.equal(blockingEntry(project, { shotId: "S001" }), null);
  assert.equal(retryState(project, { shotId: "S001" }).consumed, 1);
});

test("remote success without output stays recovery_pending", () => {
  const project = tempProject();
  const entry = beginGeneration(project, {
    shotId: "S002",
    nodeId: "node-2",
    prompt: "shot two",
  });
  const updated = applyRemoteState(project, entry, { status: "succeeded" });
  assert.equal(updated.status, "recovery_pending");
  assert.equal(blockingEntry(project, { shotId: "S002" }).status, "recovery_pending");
});

test("retry budget is per shot and unknown does not consume it", () => {
  const project = tempProject();
  const first = beginGeneration(project, {
    shotId: "S003",
    nodeId: "node-3",
    prompt: "take one",
    maxAttempts: 2,
  });
  markSubmissionUnknown(project, first.journal_id, new Error("timeout"));
  assert.equal(retryState(project, { shotId: "S003", maxAttempts: 2 }).consumed, 0);

  applyRemoteState(project, readGenerationJournal(project).entries[0], { status: "failed" });
  const second = beginGeneration(project, {
    shotId: "S003",
    nodeId: "node-3",
    prompt: "take two",
    maxAttempts: 2,
  });
  updateGeneration(project, second.journal_id, { status: "failed" });
  assert.equal(retryState(project, { shotId: "S003", maxAttempts: 2 }).exhausted, true);
  assert.throws(
    () => beginGeneration(project, { shotId: "S003", nodeId: "node-3", prompt: "take three", maxAttempts: 2 }),
    (error) => error.code === 4 && /retry_budget_exhausted/.test(error.message),
  );

  approveExtraRetry(project, { shotId: "S003", by: "producer", note: "confirmed by human", maxAttempts: 2 });
  const third = beginGeneration(project, {
    shotId: "S003",
    nodeId: "node-3",
    prompt: "take three",
    maxAttempts: 2,
  });
  assert.equal(third.attempt_no, 3);
  assert.ok(third.retry_approval_id);
});

test("project lock is atomic and recovers dead owners", () => {
  const project = tempProject();
  const first = acquireProjectLock(project, { stage: "videos", batchId: "VIDEOS-1" });
  assert.ok(fs.existsSync(projectLockFile(project)));
  assert.throws(
    () => acquireProjectLock(project, { stage: "videos", batchId: "VIDEOS-2" }),
    (error) => error.code === 2 && /活动锁/.test(error.message),
  );
  assert.equal(releaseProjectLock(project, first.token), true);
  assert.equal(fs.existsSync(projectLockFile(project)), false);

  fs.mkdirSync(path.dirname(projectLockFile(project)), { recursive: true });
  fs.writeFileSync(
    projectLockFile(project),
    JSON.stringify({ version: 1, token: "dead", pid: 999999, stage: "videos" }),
    "utf8",
  );
  const recovered = acquireProjectLock(project, { stage: "videos" });
  assert.notEqual(recovered.token, "dead");
  releaseProjectLock(project, recovered.token);
});
