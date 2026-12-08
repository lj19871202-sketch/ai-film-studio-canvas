import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildReviewBatch, discoverReviewShots } from "../lib/review-batch.mjs";

function tempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-review-batch-"));
  fs.mkdirSync(path.join(root, "04_storyboard"), { recursive: true });
  fs.mkdirSync(path.join(root, "06_video/clips"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "04_storyboard/storyboard.json"),
    JSON.stringify({
      shots: [
        { shot_id: "S001", action: "推门", camera: "中景" },
        { shot_id: "S002", action: "走进房间", camera: "跟拍" },
        { shot_id: "S003", action: "坐下", camera: "近景" },
      ],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "06_video/video-tasks.json"),
    JSON.stringify({
      tasks: [{
        shot_id: "S001",
        status: "success",
        output_file: "06_video/clips/S001.mp4",
      }],
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(root, "06_video/clips/S001.mp4"), Buffer.from("fake-video"));
  return root;
}

test("review batch discovers completed shots and builds bounded contexts", () => {
  const root = tempProject();
  const discovered = discoverReviewShots(root);
  assert.equal(discovered.length, 3);
  assert.equal(discovered[0].completed, true);
  assert.equal(discovered[1].completed, false);

  const result = buildReviewBatch(root);
  assert.equal(result.manifest.total_discovered, 3);
  assert.equal(result.manifest.selected_count, 1);
  assert.deepEqual(result.manifest.skipped_incomplete, ["S002", "S003"]);
  assert.equal(result.manifest.items[0].shot_id, "S001");
  assert.ok(fs.existsSync(path.join(root, result.manifest.items[0].context)));
  const context = JSON.parse(
    fs.readFileSync(path.join(root, result.manifest.items[0].context), "utf8"),
  );
  assert.equal(context.constraints.generation_authorized, false);
  assert.equal(context.constraints.no_base64, true);
  assert.ok(context.neighbors.some((item) => item.relation === "next"));
});

test("review batch can include incomplete shots and records continuity pairs", () => {
  const root = tempProject();
  const result = buildReviewBatch(root, { includeIncomplete: true });
  assert.equal(result.manifest.selected_count, 3);
  assert.equal(result.manifest.continuity_pairs.length, 2);
  assert.deepEqual(result.manifest.continuity_pairs[0], { from: "S001", to: "S002" });
});
