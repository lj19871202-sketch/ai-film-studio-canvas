import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stageApprovedRepair } from "../lib/repair-executor.mjs";

function tempProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-repair-execute-"));
}

function queueWith(overrides = {}) {
  return {
    items: [{
      repair_id: "R001",
      issue_ids: ["I001"],
      shot_id: "S001",
      repair_type: "prompt",
      action: "把动作改成右手推门",
      minimal_scope: "只修当前镜头",
      affected_shots: ["S001"],
      status: "approved",
      approved_by: "reviewer",
      approved_at: new Date().toISOString(),
      plan_version: 2,
      ...overrides,
    }],
  };
}

test("approved prompt repair is staged without touching the source", () => {
  const project = tempProject();
  const result = stageApprovedRepair({
    project,
    queue: queueWith(),
    repairId: "R001",
    actor: "operator",
    replacementPrompt: "新的动作提示词",
  });
  assert.ok(fs.existsSync(result.file));
  assert.equal(result.payload.operation, "prompt");
  assert.equal(result.payload.execution.applied_to_source, false);
  assert.equal(result.payload.execution.generation_authorized, false);
  assert.equal(
    result.payload.candidate.sha256,
    crypto.createHash("sha256").update("新的动作提示词").digest("hex"),
  );
  assert.equal(fs.existsSync(path.join(project, "06_video/prompts/S001.txt")), false);
});

test("repair staging rejects unapproved plans and wrong payload types", () => {
  const project = tempProject();
  assert.throws(
    () => stageApprovedRepair({
      project,
      queue: queueWith({ status: "pending_approval" }),
      repairId: "R001",
      actor: "operator",
      replacementPrompt: "x",
    }),
    /尚未完成有效人工审批/,
  );
  assert.throws(
    () => stageApprovedRepair({
      project,
      queue: queueWith(),
      repairId: "R001",
      actor: "operator",
    }),
    /必须提供 --replacement-prompt/,
  );
  assert.throws(
    () => stageApprovedRepair({
      project,
      queue: queueWith({ repair_type: "frame" }),
      repairId: "R001",
      actor: "operator",
      replacementPrompt: "x",
    }),
    /不接受提示词替换内容/,
  );
});
