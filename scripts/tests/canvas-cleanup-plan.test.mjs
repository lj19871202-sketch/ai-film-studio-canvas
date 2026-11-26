import assert from "node:assert/strict";
import { findStaleAssetBoardNodes, findFailedWorkNodes } from "../lib/canvas-cleanup.mjs";

const manifest = {
  characters: [{ id: "C01", master: "05_assets/characters/C01.png", sheet: "05_assets/characters/C01-sheet.png" }],
  locations: [{ id: "L01", grid: "05_assets/locations/L01-grid.png" }],
  props: [{ id: "P01", master: "05_assets/props/P01.png" }],
};
const nodes = [
  { id: "keep", label: "资产看板 · C01 · master" },
  { id: "removed", label: "资产看板 · C02 · master" },
  { id: "missing", label: "资产看板 · C01 · sheet" },
  { id: "manual", label: "导演手记" },
];
assert.deepEqual(findStaleAssetBoardNodes(nodes, manifest, (file) => !file.includes("sheet")).map((node) => node.id), ["removed", "missing"]);

const work = findFailedWorkNodes([
  { id: "failed", label: "资产 · C04 · character" },
  { id: "reference", label: "资产 · C04 · character · 参考 1 · C04" },
  { id: "frame", label: "S001 · 首帧生成" },
  { id: "video", label: "S001 · 视频" },
  { id: "current", label: "S001 · 首帧" },
  { id: "manual", label: "S001 · 首帧的人工批注" },
], [{ id: "C04", asset_type: "character", status: "failed" }]);
assert.deepEqual(work.map((node) => [node.id, node.category]), [
  ["failed", "failed-work"], ["reference", "retained-work"], ["frame", "failed-work"], ["video", "failed-work"],
]);
console.log("canvas-cleanup-plan.test.mjs: ok");
