import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeHandoff } from "../lib/handoff.mjs";

test("handoff stays under 2 KB and keeps the next action", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-handoff-"));
  try {
    const normal = writeHandoff(root, {
      stage: "assets",
      status: "awaiting_approval",
      batchId: "ASSETS-TEST",
      summary: { total: 5, generated: 4, skipped: 1, failed: 0, timeout: 0, pending: 0, next: "approve assets" },
    });
    assert.equal(path.basename(normal), "handoff-assets.md");
    assert.match(fs.readFileSync(normal, "utf8"), /状态：awaiting_approval/);
    assert.ok(fs.statSync(normal).size <= 2048);

    const compact = writeHandoff(root, {
      stage: "assets",
      status: "failed",
      batchId: "ASSETS-LONG",
      summary: {
        total: 31,
        generated: 18,
        failed: 13,
        anomalies: Array.from({ length: 20 }, (_, index) => ({
          id: `P${index}`,
          kind: "failed",
          message: "异常".repeat(300),
        })),
        next: "继续".repeat(300),
      },
    });
    const text = fs.readFileSync(compact, "utf8");
    assert.ok(fs.statSync(compact).size <= 2048);
    assert.match(text, /# 交接：assets/);
    assert.match(text, /见 00_producer\/jobs 摘要/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
