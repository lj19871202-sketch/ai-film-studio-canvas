#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MEDIA_LIMITS, registerMediaReview } from "../lib/media-review.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-media-review-"));
try {
  fs.writeFileSync(path.join(root, "one.jpg"), "one");
  fs.writeFileSync(path.join(root, "two.jpg"), "two");
  fs.writeFileSync(path.join(root, "three.jpg"), "three");
  const base = { project: root, session: "acceptance-1", note: "首帧验收" };
  assert.equal(registerMediaReview({ ...base, task: "S001", file: "one.jpg" }).remaining, 1);
  assert.throws(
    () => registerMediaReview({ ...base, task: "S001", file: "one.jpg" }),
    /禁止重复/,
  );
  assert.equal(registerMediaReview({ ...base, task: "S002", file: "two.jpg" }).remaining, 0);
  assert.throws(
    () => registerMediaReview({ ...base, task: "S003", file: "three.jpg" }),
    /最多查看 2 张/,
  );
  assert.equal(
    registerMediaReview({ project: root, session: "acceptance-2", task: "S003", file: "three.jpg", note: "新会话" }).viewed,
    1,
  );
  const oversized = path.join(root, "oversized.jpg");
  fs.writeFileSync(oversized, Buffer.alloc(MEDIA_LIMITS.maxBytes + 1));
  assert.throws(
    () => registerMediaReview({ project: root, session: "acceptance-3", task: "S004", file: oversized, note: "超限" }),
    /单张图片超过 2 MB/,
  );
  console.log("media-review.test：全部通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
