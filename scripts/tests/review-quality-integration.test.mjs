import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findQualityReviewCache,
  recordQualityReview,
  reviewCacheKeyForContext,
} from "../lib/review-quality-integration.mjs";

test("review cache and issue ledger use current report schema idempotently", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "review-quality-integration-"));
  try {
    const context = {
      shot_id: "S001",
      screening: { input_sha256: "d".repeat(64) },
      video: { relative: "06_video/clips/S001.mp4", sha256: "a".repeat(64) },
      prompt: { text: "向右走", sha256: "b".repeat(64) },
      created_at: "volatile",
    };
    const report = {
      report_id: "R-1",
      shot_id: "S001",
      video_sha256: context.video.sha256,
      generation_authorized: false,
      summary: { blocking: 1 },
      issues: [{ shot_id: "S001", type: "action", severity: "high", description: "动作方向错误", root_cause: "提示词冲突", evidence: ["07_delivery/review/S001_50.jpg"] }],
    };
    const reportFile = path.join(project, "07_delivery/quality/shots/S001/test/R-1.json");
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    fs.writeFileSync(reportFile, `${JSON.stringify(report)}\n`);
    const cacheKey = reviewCacheKeyForContext(context, { codexBin: "codex-test", model: "test-model" });
    const first = recordQualityReview({ project, reportFile, report, cacheKey });
    const second = recordQualityReview({ project, reportFile, report, cacheKey });
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(findQualityReviewCache(project, cacheKey).report.report_id, "R-1");
    const ledger = JSON.parse(fs.readFileSync(path.join(project, first.ledger), "utf8"));
    assert.equal(ledger.issues.length, 1);
    assert.equal(ledger.issues[0].occurrences, 1);
    assert.notEqual(reviewCacheKeyForContext({ ...context, video: { ...context.video, sha256: "c".repeat(64) } }, { codexBin: "codex-test", model: "test-model" }), cacheKey);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});
