#!/usr/bin/env node
import assert from "node:assert/strict";
import { findRetiredCanvasNodes, isSafeCleanupCategory } from "../lib/canvas-cleanup.mjs";

const nodes = [
  { id: "old-frame", label: "S001 · 首帧" },
  { id: "old-frame-gen", label: "S001 · 首帧生成" },
  { id: "old-video", label: "S001 · 视频" },
  { id: "old-video-output", label: "S001 · 视频输出" },
  { id: "old-ref", label: "S001 · 参考 1 · C01" },
  { id: "old-video-ref", label: "S001 · 视频参考 1（来自 S000）" },
  { id: "old-audio-ref", label: "S001 · 音频参考 1" },
  { id: "old-tail", label: "S001 · 尾帧（来自 S000）" },
  { id: "old-end", label: "S001 · 结束帧" },
  { id: "current-frame", label: "S002 · 首帧" },
  { id: "current-video", label: "S002 · 视频" },
  { id: "current-video-ref", label: "S002 · 视频参考 1（来自 S001）" },
  { id: "manual-similar", label: "S001 · 首帧的人工批注" },
  { id: "manual", label: "导演手记" },
  { id: "asset-board", label: "资产看板 · C01 · master" },
  { id: "old-board", label: "BOARD · E01 · 分镜" },
  { id: "current-board", label: "BOARD · E02 · 分镜" },
  { id: "image-probe", label: "预检 · 图片模型" },
];
const manifest = { nodes: [{ node_id: "current-board" }] };
const shots = [{ shot_id: "S002" }];
const retired = findRetiredCanvasNodes(nodes, { shots, manifest });

assert.deepEqual(
  retired.map((node) => node.id),
  [
    "old-frame", "old-frame-gen", "old-video", "old-video-output", "old-ref",
    "old-video-ref", "old-audio-ref", "old-tail", "old-end", "old-board", "image-probe",
  ],
);
assert.equal(retired.find((node) => node.id === "old-frame").reason, "镜头已撤出当前分镜");
assert.equal(retired.find((node) => node.id === "old-frame").shot_id, "S001");

// 空分镜时只清旧的创作/预检节点，绝不能把整片生成节点视作已撤镜。
assert.deepEqual(
  findRetiredCanvasNodes(nodes, { shots: [], manifest }).map((node) => node.id),
  ["old-board", "image-probe"],
);

// data.label 是 Toonflow 另一种标签位置；显式 ID 仍按原行为处理。
assert.deepEqual(
  findRetiredCanvasNodes([
    { id: "manual", label: "导演手记" },
    { id: "legacy", data: { label: "S009 · 视频" } },
  ], {
    shots, manifest, extraIds: ["manual"],
  }).map((node) => node.id),
  ["manual", "legacy"],
);

// 安全自动清理只能删可证明无用的节点；已落盘工位与共享参考必须留给人工。
for (const category of ["retired", "retired-shot", "retired-creation", "stale-board", "failed-work", "probe"]) {
  assert.equal(isSafeCleanupCategory(category), true, `${category} 应允许安全清理`);
}
for (const category of ["settled-work", "orphan-reference", "review-required", "retained-work", "video-work"]) {
  assert.equal(isSafeCleanupCategory(category), false, `${category} 不能自动删除`);
}

console.log("canvas-cleanup.test.mjs: ok");
