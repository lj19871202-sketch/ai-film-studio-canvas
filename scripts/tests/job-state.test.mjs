import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createJob,
  guardActiveJob,
  listJobs,
  loadJob,
  readSummary,
  scanUnfinished,
  summaryFile,
  updateJob,
  writeSummary,
} from "../lib/job.mjs";

test("job lifecycle keeps a compact summary and recovers dead workers", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-job-"));
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  try {
    const created = createJob(project, { stage: "assets", batchId: "ASSETS-TEST", total: 5 });
    assert.equal(created.status, "queued");
    assert.equal(loadJob(project, "ASSETS-TEST").total, 5);

    updateJob(project, "ASSETS-TEST", { status: "running", pid: process.pid, done: 2 });
    assert.equal(loadJob(project, "ASSETS-TEST").status, "running");

    writeSummary(project, "ASSETS-TEST", {
      stage: "assets",
      status: "awaiting_approval",
      total: 5,
      generated: 3,
      failed: 1,
      timeout: 1,
      anomalies: [{ id: "P02", kind: "failed", message: "x".repeat(5000) }],
      next: "approve assets",
    });
    const summary = readSummary(project, "ASSETS-TEST");
    assert.equal(summary.generated, 3);
    assert.equal(summary.anomalies.length, 1);
    assert.ok(summary.anomalies[0].message.length <= 240);
    assert.ok(fs.statSync(summaryFile(project, "ASSETS-TEST")).size <= 2048);
    assert.equal(listJobs(project).length, 1);

    updateJob(project, "ASSETS-TEST", { status: "running", pid: process.pid });
    assert.equal(loadJob(project, "ASSETS-TEST").finished_at, null);

    createJob(project, { stage: "assets", batchId: "ASSETS-DEAD", total: 1 });
    updateJob(project, "ASSETS-DEAD", { status: "running", pid: 999999 });
    const recovered = scanUnfinished(project);
    assert.equal(recovered.find((job) => job.batch_id === "ASSETS-DEAD").status, "interrupted");

    const otherProject = path.join(root, "other-project");
    fs.mkdirSync(otherProject, { recursive: true });
    createJob(otherProject, { stage: "canvas", batchId: "CANVAS-LIVE" });
    updateJob(otherProject, "CANVAS-LIVE", { status: "running", pid: process.pid });
    assert.throws(() => guardActiveJob(otherProject), /CANVAS-LIVE/);
    assert.throws(() => guardActiveJob(otherProject, "canvas"), /CANVAS-LIVE/);
    assert.doesNotThrow(() => guardActiveJob(otherProject, "assets"));
    updateJob(otherProject, "CANVAS-LIVE", { status: "passed" });
    assert.doesNotThrow(() => guardActiveJob(otherProject));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
