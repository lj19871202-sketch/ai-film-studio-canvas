import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildProjectQualityState, buildLocalReviewPlan, qualityGateProblems, renderQualityMarkdown } from "../lib/quality-control-center.mjs";
import { buildShotDependencyGraph } from "../lib/shot-dependency-graph.mjs";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quality-center-"));
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(root, "00_producer/project.json"), JSON.stringify({ project_id: "fixture" }));
  return root;
}

test("missing review and cost data remains unknown, never treated as pass or zero", () => {
  const root = fixture();
  try {
    const state = buildProjectQualityState(root);
    assert.equal(state.quality.issue_ledger_available, false);
    assert.equal(state.cost.status, "unknown");
    assert.equal(state.cost.amount, null);
    assert.equal(state.safety.read_only, true);
    assert.match(renderQualityMarkdown(state), /成本：未知/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("unresolved high and critical issues block render; resolved issues do not", () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, "07_delivery/reviews"), { recursive: true });
    fs.writeFileSync(path.join(root, "07_delivery/reviews/issue-ledger.json"), JSON.stringify({ schema_version: 1, issues: [
      { shot_id: "S001", severity: "high", severities: ["high"], category: "action_mismatch", status: "open" },
      { shot_id: "S002", severity: "critical", severities: ["critical"], category: "visual_artifact", status: "resolved" },
    ] }));
    const problems = qualityGateProblems(root, "render");
    assert.equal(problems.length, 1);
    assert.match(problems[0], /S001/);
    assert.equal(buildProjectQualityState(root).quality.blocking_issues, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("local review plan expands only dependency neighbors", () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, "07_delivery/reviews"), { recursive: true });
    const graph = buildShotDependencyGraph([
      { shot_id: "S001", characters: ["hero"], scene: "room" },
      { shot_id: "S002", characters: ["hero"], scene: "room" },
      { shot_id: "S003", characters: ["villain"], scene: "street" },
    ]);
    fs.writeFileSync(path.join(root, "07_delivery/reviews/shot-dependency-graph.json"), JSON.stringify(graph));
    const plan = buildLocalReviewPlan({ project: root, shotIds: ["S001"] });
    assert.equal(plan.status, "planned");
    assert.deepEqual(plan.shot_ids.sort(), ["S001", "S002"]);
    assert.equal(plan.shot_ids.includes("S003"), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("统一入口忽略旧验收文件，尚未关闭的修复任务仍阻断发布", () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, "07_delivery/reviews"), { recursive: true });
    fs.writeFileSync(path.join(root, "07_delivery/reviews/repair-queue.json"), JSON.stringify({ items: [{ repair_id: "RP-1", status: "approved" }] }));
    fs.writeFileSync(path.join(root, "07_delivery/reviews/post-generation-gate.json"), JSON.stringify({ shots: { S001: { shot_id: "S001", status: "pending_human" } } }));
    const problems = qualityGateProblems(root, "publish");
    assert.equal(problems.length, 1);
    assert.ok(problems.some((item) => item.includes("RP-1")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("manual-review repair items remain blocking until closed", () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, "07_delivery/reviews"), { recursive: true });
    fs.writeFileSync(path.join(root, "07_delivery/reviews/repair-queue.json"), JSON.stringify({ items: [{ repair_id: "RP-LOW-CONFIDENCE", status: "manual_review" }] }));
    assert.match(qualityGateProblems(root, "render").join("\n"), /RP-LOW-CONFIDENCE.*尚未完成闭环/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("ordinary issue tracking does not require a repair-only post-generation ledger", () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, "07_delivery/reviews"), { recursive: true });
    fs.writeFileSync(path.join(root, "07_delivery/reviews/issue-ledger.json"), JSON.stringify({ schema_version: 1, issues: [] }));
    const problems = qualityGateProblems(root, "publish");
    assert.equal(problems.some((item) => /台账缺失/.test(item)), false);
    const state = buildProjectQualityState(root);
    assert.equal(state.quality.quality_engine_active, true);
    assert.deepEqual(state.quality.episodes, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("legacy projects without the quality engine keep the existing publish behavior", () => {
  const root = fixture();
  try {
    assert.deepEqual(qualityGateProblems(root, "publish"), []);
    assert.deepEqual(qualityGateProblems(root, "render"), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
