import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildRepairQueue,
  createReviewReport,
} from "../lib/review-report.mjs";
import {
  acknowledgeGenerationAuthorization,
  approveGenerationAuthorization,
  consumeGenerationAuthorization,
  preflightGenerationAuthorization,
  requestGenerationAuthorization,
} from "../lib/generation-authorization.mjs";
import {
  postGenerationGateProblems,
  postReviewFile,
  sha256File,
} from "../lib/post-generation-review.mjs";

function tempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-review-"));
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  return project;
}

test("review report requires evidence and root cause", () => {
  assert.throws(
    () => createReviewReport({ shotId: "S001", issues: [{ type: "action", severity: "high" }] }),
    /缺少问题描述/,
  );
  const report = createReviewReport({
    shotId: "S001",
    issues: [{
      type: "action",
      severity: "high",
      confidence: 0.86,
      description: "手部动作方向反了",
      evidence: ["frames/50.jpg"],
      root_cause: "动作提示词没有写左右手",
    }],
  });
  assert.equal(report.generation_authorized, false);
  assert.equal(report.summary.blocking, 1);
});

test("repair queue prefers smallest fix and downgrades low confidence", () => {
  const queue = buildRepairQueue([
    {
      shot_id: "S001",
      issues: [
        { type: "action", severity: "high", confidence: 0.9, description: "动作错", evidence: ["e1"], root_cause: "prompt" },
        { type: "character", severity: "medium", confidence: 0.4, description: "人物不稳", evidence: ["e2"], root_cause: "reference" },
      ],
    },
  ]);
  assert.equal(queue.items.length, 2);
  const action = queue.items.find((item) => item.issue_type === "action");
  assert.equal(action.repair_type, "prompt");
  assert.equal(action.requires_generation, false);
  const character = queue.items.find((item) => item.issue_type === "character");
  assert.equal(character.status, "manual_review");
  assert.equal(character.manual_review, true);
});

test("generation authorization needs a different approver and is one-time", () => {
  const project = tempProject();
  const prompt = "S001 修复后的完整提示词";
  const item = requestGenerationAuthorization(project, {
    shotId: "S001",
    prompt,
    by: "producer",
    reason: "动作错误，已修改提示词",
  });
  assert.throws(
    () => approveGenerationAuthorization(project, { authorizationId: item.authorization_id, by: "producer" }),
    /申请人不能批准自己的申请/,
  );
  const approved = approveGenerationAuthorization(project, {
    authorizationId: item.authorization_id,
    by: "reviewer",
  });
  assert.equal(approved.status, "approved");
  assert.throws(
    () => preflightGenerationAuthorization(project, {
      authorizationId: item.authorization_id,
      shotId: "S001",
      prompt: "审批后被改过的提示词",
    }),
    /原生成授权已失效/,
  );
  preflightGenerationAuthorization(project, {
    authorizationId: item.authorization_id,
    shotId: "S001",
    prompt,
  });
  const consumed = consumeGenerationAuthorization(project, {
    authorizationId: item.authorization_id,
    by: "operator",
  });
  assert.equal(consumed.status, "consumed");
  assert.throws(
    () => consumeGenerationAuthorization(project, { authorizationId: item.authorization_id, by: "operator" }),
    /不能再次消费/,
  );
  const acked = acknowledgeGenerationAuthorization(project, {
    authorizationId: item.authorization_id,
    providerTaskId: "task-123",
  });
  assert.equal(acked.status, "acknowledged");
});

test("render gate requires accepted post-review bound to the current video hash", () => {
  const project = tempProject();
  const clip = path.join(project, "06_video/clips/S001.mp4");
  fs.mkdirSync(path.dirname(clip), { recursive: true });
  fs.writeFileSync(clip, Buffer.from("fake-video-bytes"));
  fs.mkdirSync(path.join(project, "06_video"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "06_video/video-tasks.json"),
    JSON.stringify({
      tasks: [{
        shot_id: "S001",
        status: "success",
        output_file: "06_video/clips/S001.mp4",
        repair_authorization_id: "AUTH-1",
      }],
    }),
    "utf8",
  );

  assert.match(postGenerationGateProblems(project).join("\n"), /缺少局部复审/);

  const reviewPath = postReviewFile(project, "S001");
  fs.mkdirSync(path.dirname(reviewPath), { recursive: true });
  fs.writeFileSync(reviewPath, JSON.stringify({
    video_sha256: "wrong",
    accepted: true,
    accepted_by: "reviewer",
    accepted_at: new Date().toISOString(),
    report: { summary: { blocking: 0 } },
  }), "utf8");
  assert.match(postGenerationGateProblems(project).join("\n"), /发生变化/);

  fs.writeFileSync(reviewPath, JSON.stringify({
    video_sha256: sha256File(clip),
    accepted: true,
    accepted_by: "reviewer",
    accepted_at: new Date().toISOString(),
    report: { summary: { blocking: 0 } },
  }), "utf8");
  assert.deepEqual(postGenerationGateProblems(project), []);

  fs.writeFileSync(reviewPath, JSON.stringify({
    video_sha256: sha256File(clip),
    accepted: true,
    accepted_by: "reviewer",
    accepted_at: new Date().toISOString(),
    report: { summary: { blocking: 1 } },
  }), "utf8");
  assert.match(postGenerationGateProblems(project).join("\n"), /critical\/high/);
});
