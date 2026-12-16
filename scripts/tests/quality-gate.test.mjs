import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { qualityGateProblems } from "../lib/quality-gate.mjs";
import { classify, write } from "../lib/quality-media.mjs";
import { buildShotDependencyGraph, affectedShotsFor } from "../lib/shot-dependency-graph.mjs";

test("旧开关不再影响路线 A，路线 B/C 沿用各自检查，未关闭问题始终阻断", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-gate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const route of ["A", "B", "C"]) {
    for (const gate of ["off", "required", "repaired", undefined]) {
      write(root, "00_producer/project.json", { channels: { route }, quality_engine: { gate } });
      assert.equal(qualityGateProblems(root).length > 0, route === "A");
    }
  }
  write(root, "07_delivery/reviews/issue-ledger.json", { schema_version: 1, issues: [{ status: "open", severities: ["high"] }] });
  assert.match(qualityGateProblems(root).join(), /未关闭的 High 质量问题/);
});

test("跨集同角色不引入生成依赖，显式上下游需要复审", () => {
  const shots = [1,1,2,2,2].map((episode_id, i) => ({ episode_id, shot_id: `S${i}`, characters: ["hero"], action: "走路", scene_id: "park", shot_size: "远景" }));
  assert.equal(classify(shots, 3, {}, new Set(), false).high.length, 1);
  assert.equal(classify(shots, 3, {}, new Set(["character:hero"]), false).high.length, 0);
  assert.ok(classify(shots, 3, {}, new Set(["character:hero"]), true).high.length);
  const graph = buildShotDependencyGraph(shots, [{ shot_id: "S4", reference_video_from: "S0" }]);
  assert.deepEqual(affectedShotsFor(graph, "S0"), ["S1", "S4"]);
  assert.deepEqual(affectedShotsFor(graph, "S1"), ["S0"]);
});
