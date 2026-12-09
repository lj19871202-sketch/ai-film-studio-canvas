import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findCachedReview, reviewCacheKey, storeCachedReview } from "../lib/review-cache.mjs";

test("通用审核缓存命中要求输入一致、报告未篡改且未过期", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "review-cache-engine-"));
  try {
    fs.mkdirSync(path.join(project, "07_delivery/reviews"), { recursive: true });
    const reportPath = "07_delivery/reviews/S001.json";
    const report = { review_id: "REV-CACHE", issues: [], decision: "human_review_required" };
    fs.writeFileSync(path.join(project, reportPath), JSON.stringify(report));
    const key = reviewCacheKey({ shot: "S001", clip_sha256: "a".repeat(64), prompt: "same" });
    storeCachedReview({ project, key, reportPath, report });
    assert.equal(findCachedReview({ project, key })?.report.review_id, "REV-CACHE");
    assert.equal(findCachedReview({ project, key: reviewCacheKey({ shot: "S001", clip_sha256: "b".repeat(64), prompt: "same" }) }), null);
    fs.appendFileSync(path.join(project, reportPath), " ");
    assert.equal(findCachedReview({ project, key }), null);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});
