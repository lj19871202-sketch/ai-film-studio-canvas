import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { qualityGateMode, qualityGateProblems } from "../lib/quality-gate.mjs";
import { qualityGateProblems as integratedQualityGateProblems } from "../lib/quality-control-center.mjs";

function tempProject(mode = "required") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-quality-gate-"));
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(root, "04_storyboard"), { recursive: true });
  fs.mkdirSync(path.join(root, "06_video/clips"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify({ quality_engine: { gate: mode } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "04_storyboard/storyboard.json"),
    JSON.stringify({ shots: [{ shot_id: "S001", action: "推门" }] }),
    "utf8",
  );
  fs.writeFileSync(path.join(root, "06_video/clips/S001.mp4"), Buffer.from("video-one"));
  fs.writeFileSync(
    path.join(root, "06_video/video-tasks.json"),
    JSON.stringify({ tasks: [{ shot_id: "S001", output_file: "06_video/clips/S001.mp4" }] }),
    "utf8",
  );
  return root;
}

test("quality gate modes are explicit and required blocks missing reports", () => {
  const root = tempProject("required");
  assert.equal(qualityGateMode(root), "required");
  assert.match(qualityGateProblems(root).join("\n"), /缺少质量复审报告/);

  const clip = path.join(root, "06_video/clips/S001.mp4");
  const hash = crypto.createHash("sha256").update(fs.readFileSync(clip)).digest("hex");
  fs.mkdirSync(path.join(root, "07_delivery/reviews/reports"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "07_delivery/reviews/reports/S001.json"),
    JSON.stringify({
      generation_authorized: false,
      video_sha256: hash,
      issues: [],
      summary: { blocking: 0 },
    }),
    "utf8",
  );
  assert.deepEqual(qualityGateProblems(root), []);

  fs.writeFileSync(clip, Buffer.from("video-two"));
  assert.match(qualityGateProblems(root).join("\n"), /复审后发生变化/);
});

test("repaired mode only gates repair-generated takes", () => {
  const root = tempProject("repaired");
  assert.equal(qualityGateMode(root), "repaired");
  assert.deepEqual(qualityGateProblems(root), []);

  fs.writeFileSync(
    path.join(root, "06_video/video-tasks.json"),
    JSON.stringify({
      tasks: [{
        shot_id: "S001",
        output_file: "06_video/clips/S001.mp4",
        repair_authorization_id: "AUTH-1",
      }],
    }),
    "utf8",
  );
  assert.match(qualityGateProblems(root).join("\n"), /缺少质量复审报告/);
});

test("quality gate can be disabled", () => {
  const root = tempProject("off");
  assert.equal(qualityGateMode(root), "off");
  assert.deepEqual(qualityGateProblems(root), []);
});

test("unresolved high-severity issue ledger entry blocks render regardless of take origin", () => {
  const root = tempProject("repaired");
  fs.mkdirSync(path.join(root, "07_delivery/reviews"), { recursive: true });
  fs.writeFileSync(path.join(root, "07_delivery/reviews/issue-ledger.json"), JSON.stringify({
    schema_version: 1,
    issues: [{ shot_id: "S001", category: "action", status: "open", severities: ["high"] }],
  }));
  assert.match(integratedQualityGateProblems(root, "render").join("\n"), /未关闭的 High 质量问题/);
});
