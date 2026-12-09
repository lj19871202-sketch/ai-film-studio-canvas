import test from "node:test";
import assert from "node:assert/strict";
import { buildShotDependencyGraph, affectedShotsFor } from "../lib/shot-dependency-graph.mjs";

test("依赖图识别顺序连续性与共享角色/场景", () => {
  const graph = buildShotDependencyGraph([
    { shot_id: "S1", character: "主角", scene: "客厅" },
    { shot_id: "S2", character: "主角", scene: "客厅" },
    { shot_id: "S3", character: "配角", scene: "街道" },
  ]);
  assert.ok(graph.edges.some((edge) => edge.from === "S1" && edge.to === "S2" && edge.type === "sequence_continuity"));
  assert.ok(graph.edges.some((edge) => edge.from === "S1" && edge.to === "S2" && edge.type === "characters_continuity"));
  assert.deepEqual(affectedShotsFor(graph, "S1"), ["S2"]);
});

test("未知镜头不会产生虚构影响范围", () => {
  const graph = buildShotDependencyGraph([{ shot_id: "S1" }]);
  assert.deepEqual(affectedShotsFor(graph, "S404"), []);
});
