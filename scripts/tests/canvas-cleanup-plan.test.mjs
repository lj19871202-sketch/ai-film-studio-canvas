import assert from "node:assert/strict";
import { findStaleAssetBoardNodes, findFailedWorkNodes, findOrphanReferenceNodes, canvasNodeInventory, reclaimTemporaryWorkNode, sharedReferenceLabel, findSharedReferenceNode, isSafeCleanupCategory, staleWorkLedgerAvailable } from "../lib/canvas-cleanup.mjs";
import { planReferenceDedupe } from "../lib/reference-dedupe.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

// 旧工位只按“当前台账里有没有”判定，不能用“文件是否存在”代替。
const staleWork = findFailedWorkNodes([
  { id: "kept-asset", label: "资产 · C01 · character" },
  { id: "old-asset", label: "资产 · C99 · character" },
  { id: "kept-frame", label: "S001 · 首帧生成" },
  { id: "old-frame", label: "S999 · 首帧生成" },
  { id: "old-video", label: "S999 · 视频" },
], [{ id: "C01", asset_type: "character", status: "exists", output: "C01.png" }], {
  frameTasks: [{ shot_id: "S001", frame_ready: true, frame_file: "S001.png" }],
  exists: () => true,
  allMissing: true,
});
assert.deepEqual(staleWork.map((node) => [node.id, node.category]), [
  ["kept-asset", "settled-work"],
  ["old-asset", "stale-work"],
  ["kept-frame", "settled-work"],
  ["old-frame", "stale-work"],
  ["old-video", "failed-work"],
]);
// 默认全量清理不允许仅凭“台账没写”推断旧工位，必须由调用方显式声明。
assert.deepEqual(
  findFailedWorkNodes(
    [{ id: "one-off", label: "资产 · C99 · character" }],
    [{ id: "C01", asset_type: "character", status: "exists", output: "C01.png" }],
    { exists: () => true },
  ).map((node) => node.category),
  ["retained-work"],
  "局部台账不能让其他类型工位变成 stale-work",
);
assert.equal(isSafeCleanupCategory("stale-work"), true);
// 显式撤下的标签只有在当前任务确实不再引用时才能算旧工位。
assert.deepEqual(
  findFailedWorkNodes(
    [
      { id: "retired", label: "资产 · C99 · character" },
      { id: "readded", label: "资产 · C01 · character" },
    ],
    [{ id: "C01", asset_type: "character", status: "failed" }],
    { removedLabels: ["资产 · C99 · character", "资产 · C01 · character"] },
  ).map((node) => [node.id, node.category]),
  [["retired", "stale-work"], ["readded", "failed-work"]],
  "已重新加入台账的工位不能被撤下记录误删",
);
// 资产旧工位只认资产台账，首帧旧工位只认首帧台账。
assert.equal(staleWorkLedgerAvailable({ label: "资产 · C99 · character" }, { hasAssetLedger: true }), true);
assert.equal(staleWorkLedgerAvailable({ label: "资产 · C99 · character" }, { hasFrameLedger: true }), false);
assert.equal(staleWorkLedgerAvailable({ label: "S999 · 首帧生成" }, { hasFrameLedger: true }), true);
assert.equal(staleWorkLedgerAvailable({ label: "S999 · 首帧生成" }, { hasAssetLedger: true }), false);
const dedupe = planReferenceDedupe(
  [
    { id: "keeper", label: "共享参考 · C01 · aaaaaaaaaaaa" },
    { id: "duplicate", label: "共享参考 · C01 · aaaaaaaaaaaa" },
    { id: "single", label: "共享参考 · P01 · bbbbbbbbbbbb" },
  ],
  new Map([
    ["keeper", [
      { source: "keeper", sourceHandle: "image", target: "frame-1", targetHandle: "in" },
      { source: "keeper", sourceHandle: "image", target: "frame-2", targetHandle: "in" },
    ]],
    ["duplicate", [
      { source: "duplicate", sourceHandle: "image", target: "frame-3", targetHandle: "in" },
    ]],
  ]),
);
assert.equal(dedupe.groups.length, 1);
assert.equal(dedupe.groups[0].keeper, "keeper");
assert.deepEqual(dedupe.duplicates.map((node) => node.id), ["duplicate"]);
assert.deepEqual(dedupe.connections.map((edge) => edge.target), ["frame-3"]);
console.log("canvas-cleanup-plan.test.mjs: ok");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-cleanup-shared-"));
try {
  fs.writeFileSync(path.join(root, "master.png"), "v1");
  const first = sharedReferenceLabel(root, "C01", "master.png");
  fs.writeFileSync(path.join(root, "master.png"), "v2");
  const second = sharedReferenceLabel(root, "C01", "master.png");
  assert.notEqual(first.label, second.label, "同一资产不同文件 SHA 必须生成不同共享节点");
  const sameFileOtherOwner = sharedReferenceLabel(root, "S001", "master.png", "frame");
  assert.equal(
    second.label,
    sameFileOtherOwner.label,
    "同一文件换资产/镜头用途仍须复用同一个共享参考节点",
  );
  assert.equal(
    findSharedReferenceNode(
      [{ id: "legacy", label: `共享参考 · location:L01 · ${second.sha256.slice(0, 12)}` }],
      second.sha256,
    )?.id,
    "legacy",
    "旧标签只要 SHA 相同也必须被复用，不能再新建",
  );

  const nodes = [
    { id: "used", label: first.label },
    { id: "orphan", label: second.label },
    { id: "legacy", label: "资产 · C01 · character · 参考 1 · C01" },
    { id: "manual", label: "导演手记" },
    { id: "work", label: "S001 · 首帧生成" },
    { id: "asset-work", label: "资产 · C01 · character" },
  ];
  const assetTasks = [{ id: "C01", asset_type: "character", status: "generated", output: "C01.png", references: [{ node_id: "used" }] }];
  assert.deepEqual(findOrphanReferenceNodes(nodes, { assetTasks }).map((node) => node.id), ["orphan", "legacy"]);
  const settled = findFailedWorkNodes(nodes, assetTasks, { exists: () => true });
  assert.deepEqual(settled.filter((node) => node.category === "settled-work").map((node) => node.id), ["asset-work"]);
  assert.deepEqual(settled.filter((node) => node.category === "failed-work").map((node) => node.id), ["work"]);
  assert.deepEqual(settled.filter((node) => node.category === "retained-work").map((node) => node.id), ["legacy"]);
  assert.deepEqual(findFailedWorkNodes(nodes, [], { frameTasks: [{ shot_id: "S001", frame_ready: true, frame_file: "S001.png" }], exists: () => true }).filter((node) => node.category === "settled-work").map((node) => node.id), ["work"]);
  const inventory = canvasNodeInventory(nodes);
  assert.equal(inventory.total, 6);
  assert.equal(inventory.counts["shared-reference"], 2);
  assert.equal(inventory.counts["manual-or-unclassified"], 1);

  const activeCalls = [];
  const active = await reclaimTemporaryWorkNode({
    client: { call: async (method, args) => { activeCalls.push(args.name); return { status: "running" }; } },
    canvasTarget: {}, nodeId: "work", label: "S001 · 首帧生成",
  });
  assert.deepEqual(active, { deleted: false, reason: "active" });
  assert.deepEqual(activeCalls, ["node:getGenerationStatus"]);

  const unknown = await reclaimTemporaryWorkNode({
    client: { call: async () => { throw new Error("状态不可读"); } },
    canvasTarget: {}, nodeId: "work", label: "S001 · 首帧生成",
  });
  assert.deepEqual(unknown, { deleted: false, reason: "unknown" });

  const deleteCalls = [];
  const reclaimResult = await reclaimTemporaryWorkNode({
    client: { call: async (method, args) => { deleteCalls.push({ method, args }); return method === "deleteNodes" ? {} : { status: "failed" }; } },
    canvasTarget: {}, nodeId: "work", label: "S001 · 首帧生成",
  });
  assert.equal(reclaimResult.deleted, true);
  assert.equal(deleteCalls.at(-1).method, "deleteNodes");
  assert.deepEqual(deleteCalls.at(-1).args.nodeIds, ["work"]);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
