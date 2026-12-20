import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SHOT_NODE =
  /^(S\d{3,}) · (?:首帧生成|首帧|视频|视频输出|结束帧|尾帧（来自 S\d{3,}）|参考 \d+(?: · .+)?|视频参考 \d+（来自 S\d{3,}）|音频参考 \d+)$/;
export const ASSET_WORK_NODE = /^资产 · (.+) · (master|character|prop|sceneGrid|poster)$/;
export const ASSET_REFERENCE_NODE = /^资产 · .+ · 参考 \d+ · /;
export const FRAME_WORK_NODE = /^S\d{3,} · 首帧生成$/;
export const VIDEO_WORK_NODE = /^S\d{3,} · 视频$/;
const SHARED_MEDIA_REFERENCE_NODE = /^共享参考 · (视频|音频) · .+ · ([a-f0-9]{64})$/;
export const SHARED_REFERENCE_NODE = /^(?:共享参考 · .+ · [a-f0-9]{12}|共享参考 · (?:视频|音频) · .+ · [a-f0-9]{64})$/;
export const nodeLabel = (node) => String(node?.label || node?.data?.label || "").trim();

/**
 * 安全自动清理只收“可证明不再被当前流程使用”的节点。
 * 已落盘工位（settled-work）和共享参考可能仍是后续视频的图源，
 * 不能自动删，只能由人工确认后显式清理。
 * stale-work 只覆盖“当前台账已完全没有这个资产/镜头”的工位；
 * 同一工位只要仍在台账中，就按 settled/retained 保留。
 */
export const SAFE_CLEANUP_CATEGORIES = new Set([
  "probe",
  "retired",
  "retired-shot",
  "retired-creation",
  "stale-board",
  "stale-work",
  "failed-work",
]);
export const isSafeCleanupCategory = (category) =>
  SAFE_CLEANUP_CATEGORIES.has(String(category || ""));

export function sharedReferenceLabel(project, id, relativeFile, kind = "") {
  return sharedReferenceLabelFromAbsolute(path.resolve(project, relativeFile), relativeFile);
}

export function sharedReferenceLabelFromAbsolute(file, displayName = "") {
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  return { label: `共享参考 · ${referenceStem(file, displayName) || "image"} · ${sha256.slice(0, 12)}`, sha256 };
}

function referenceStem(file, displayName = "") {
  const name = String(displayName || file);
  return path.basename(name, path.extname(name))
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .slice(0, 48);
}

export function sharedMediaReferenceLabel(file, kind, sha256) {
  const media = kind === "video" ? "视频" : "音频";
  return `共享参考 · ${media} · ${referenceStem(file) || media} · ${sha256}`;
}

export function sharedReferenceKind(node) {
  const match = nodeLabel(node).match(SHARED_MEDIA_REFERENCE_NODE);
  return match?.[1] === "视频" ? "video" : match ? "audio" : "image";
}

export function sharedReferenceSha(node) {
  const label = nodeLabel(node);
  return label.match(SHARED_MEDIA_REFERENCE_NODE)?.[2] || label.match(/^共享参考 · .+ · ([a-f0-9]{12})$/)?.[1] || null;
}

export function findSharedReferenceNode(nodes, sha256, kind = "image") {
  const hash = kind === "image" ? String(sha256 || "").slice(0, 12) : sha256;
  if (!hash) return null;
  return (nodes || []).find((node) => sharedReferenceSha(node) === hash && sharedReferenceKind(node) === kind) || null;
}

export function canvasNodeInventory(nodes) {
  const counts = {};
  for (const node of nodes || []) {
    const label = nodeLabel(node);
    let category = "manual-or-unclassified";
    if (label === "预检 · 图片模型" || label === "预检 · 视频模型") category = "probe";
    else if (/^(?:HUB|BOARD|SCRIPT|STORY) · /.test(label)) category = "creation";
    else if (label.startsWith("资产看板 · ")) category = "asset-board";
    else if (SHARED_REFERENCE_NODE.test(label)) category = "shared-reference";
    else if (ASSET_REFERENCE_NODE.test(label)) category = "legacy-reference";
    else if (ASSET_WORK_NODE.test(label) || FRAME_WORK_NODE.test(label)) category = "temporary-work";
    else if (VIDEO_WORK_NODE.test(label)) category = "video-work";
    else if (/^S\d{3,} · /.test(label)) category = "shot-result-or-reference";
    counts[category] = (counts[category] || 0) + 1;
  }
  return { total: (nodes || []).length, counts };
}

export function referenceUseCounts(assetTasks = [], frameTasks = [], videoTasks = []) {
  const counts = new Map();
  for (const task of [...assetTasks, ...frameTasks, ...videoTasks]) {
    const references = [
      ...(task?.references || []),
      ...(task?.image_reference_nodes || []),
      ...(task?.reference_video_nodes || []),
      ...(task?.audio_reference_nodes || []),
      ...(task?.reference_manifest?.entries || []),
      { node_id: task?.reference_video_node_id },
      { node_id: task?.audio_reference_node_id },
    ];
    for (const id of new Set(references.map((reference) => reference?.node_id).filter(Boolean))) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return counts;
}

export function findOrphanReferenceNodes(nodes, { assetTasks = [], frameTasks = [], videoTasks = null } = {}) {
  const used = referenceUseCounts(assetTasks, frameTasks, videoTasks || []);
  return (nodes || []).flatMap((node) => {
    const label = nodeLabel(node);
    if (!node?.id || used.has(node.id)) return [];
    if (SHARED_REFERENCE_NODE.test(label)) {
      if (sharedReferenceKind(node) !== "image" && !videoTasks) return [];
      return [{ ...node, label, category: "orphan-reference", reason: "共享参考在资产、首帧、视频台账中均无引用" }];
    }
    if (ASSET_REFERENCE_NODE.test(label)) {
      return [{ ...node, label, category: "orphan-reference", reason: "旧版资产临时参考已不被任务台账引用" }];
    }
    return [];
  });
}

export async function reclaimTemporaryWorkNode({ client, canvasTarget, nodeId, label, keep = false }) {
  if (keep) return { deleted: false, reason: "kept" };
  try {
    const status = await client
      .call("nodeTools", { nodeId, name: "node:getGenerationStatus", args: {} }, canvasTarget)
      .catch(() => null);
    if (!status) return { deleted: false, reason: "unknown" };
    const state = status?.status || status?.task?.state;
    if (["running", "generating", "pending", "queued"].includes(state)) {
      return { deleted: false, reason: "active" };
    }
    if (!["failed", "succeeded", "interrupted", "cancelled", "canceled", "idle"].includes(state)) {
      return { deleted: false, reason: "unknown" };
    }
    await client.call("deleteNodes", { nodeIds: [nodeId] }, canvasTarget);
    return { deleted: true, node_id: nodeId, label };
  } catch (error) {
    return { deleted: false, reason: "error", error: error.message };
  }
}

export function findRetiredCanvasNodes(
  nodes,
  { shots = [], manifest = null, extraIds = [] } = {},
) {
  const activeShotIds = new Set(
    shots.map((shot) => String(shot?.shot_id || "")).filter(Boolean),
  );
  const keep = new Set((manifest?.nodes || []).map((node) => node.node_id));
  const extra = new Set(extraIds.filter(Boolean));

  return (nodes || []).flatMap((node) => {
    const label = String(node?.label || node?.data?.label || "").trim();
    if (!node?.id) return [];
    if (extra.has(node.id)) {
      return [{ ...node, label, reason: "用户明确指定" }];
    }
    if (label === "预检 · 图片模型" || label === "预检 · 视频模型") {
      return [{ ...node, label, reason: "遗留的渠道预检探针" }];
    }
    if (/^(?:BOARD|SCRIPT|STORY) · /.test(label) && !keep.has(node.id)) {
      return [{ ...node, label, reason: "已不在同步清单的创作节点" }];
    }
    // 空分镜不得触发批量回收：它更可能是文件损坏或误读，而不是用户撤掉全片。
    // 只认桥接脚本写出的完整固定标签，资产看板和用户手工节点不在此列。
    if (activeShotIds.size === 0 || label.startsWith("资产看板 · ")) return [];
    const match = label.match(SHOT_NODE);
    if (!match || activeShotIds.has(match[1])) return [];
    return [{ ...node, label, shot_id: match[1], reason: "镜头已撤出当前分镜" }];
  });
}

function assetSlots(manifest, group, slots) {
  return (manifest?.[group] || []).flatMap((item) => slots.flatMap((slot) => item[slot] ? [{ id: item.id, slot, file: item[slot] }] : []));
}

export function assetBoardLabels(manifest, exists = () => true) {
  return new Set([
    ...assetSlots(manifest, "characters", ["master", "sheet"]),
    ...assetSlots(manifest, "locations", ["master", "image", "grid"]),
    ...assetSlots(manifest, "props", ["master", "sheet"]),
  ].filter((entry) => exists(entry.file)).map((entry) => `资产看板 · ${entry.id} · ${entry.slot}`));
}

export function findStaleAssetBoardNodes(nodes, manifest, exists = () => true) {
  const keep = assetBoardLabels(manifest, exists);
  return (nodes || []).flatMap((node) => {
    const label = nodeLabel(node);
    return node?.id && label.startsWith("资产看板 · ") && !keep.has(label)
      ? [{ ...node, label, category: "stale-board", reason: "资产已撤下清单或源文件缺失" }]
      : [];
  });
}

export function findFailedWorkNodes(nodes, tasks = [], { frameTasks = [], exists = () => true, removedLabels = [], allMissing = false } = {}) {
  const activeLabels = new Set([
    ...tasks.map((task) => `资产 · ${task.id} · ${task.asset_type}`),
    ...frameTasks.map((task) => `${task.shot_id} · 首帧生成`),
  ]);
  const removed = new Set(removedLabels);
  const failedAssets = new Set(tasks.filter((task) => ["failed", "timeout", "skipped"].includes(task.status)).map((task) => `资产 · ${task.id} · ${task.asset_type}`));
  const settledAssets = new Set(
    tasks
      .filter((task) => ["generated", "exists", "skipped"].includes(task.status) && (task.status === "skipped" || exists(task.output || task.file)))
      .map((task) => `资产 · ${task.id} · ${task.asset_type}`),
  );
  const settledFrames = new Set(
    frameTasks
      .filter((task) => task.frame_ready === true && exists(task.frame_file))
      .map((task) => `${task.shot_id} · 首帧生成`),
  );
  return (nodes || []).flatMap((node) => {
    const label = nodeLabel(node);
    if (!node?.id) return [];
    if (settledAssets.has(label) || settledFrames.has(label)) return [{ ...node, label, category: "settled-work", reason: "产物已落盘并登记的临时生成工位" }];
    if (failedAssets.has(label)) return [{ ...node, label, category: "failed-work", reason: "资产任务失败、超时或补充板已跳过" }];
    // 旧工位必须同时满足“整份台账里没有”和“调用方声明本次可按整份台账对账”。
    // 默认全量清理仍只认显式撤下的标签，避免一份不完整台账误删其他类型工位。
    if (allMissing && ASSET_WORK_NODE.test(label) && !activeLabels.has(label)) {
      return [{ ...node, label, category: "stale-work", reason: "当前资产台账已撤下该工位" }];
    }
    if (removed.has(label) && ASSET_WORK_NODE.test(label) && !activeLabels.has(label)) {
      return [{ ...node, label, category: "stale-work", reason: "本轮明确撤下的旧生成工位" }];
    }
    if (allMissing && FRAME_WORK_NODE.test(label) && !activeLabels.has(label)) {
      return [{ ...node, label, category: "stale-work", reason: "当前首帧台账已撤下该工位" }];
    }
    // 首帧/视频工位默认按“保留工位”处理；分镜撤下时由 findRetiredCanvasNodes
    // 按完整分镜 ID 回收，不能因为只传了 assetTasks 就整批误判成旧工位。
    if (FRAME_WORK_NODE.test(label) || VIDEO_WORK_NODE.test(label)) return [{ ...node, label, category: "failed-work", reason: "保留的首帧/视频工位；执行前须确认未在生成" }];
    if (ASSET_WORK_NODE.test(label) || ASSET_REFERENCE_NODE.test(label)) return [{ ...node, label, category: "retained-work", reason: "保留的资产生成工位或参考节点" }];
    return [];
  });
}

export function staleWorkLedgerAvailable(node, { hasAssetLedger = false, hasFrameLedger = false } = {}) {
  const label = nodeLabel(node);
  if (FRAME_WORK_NODE.test(label)) return Boolean(hasFrameLedger);
  if (ASSET_WORK_NODE.test(label)) return Boolean(hasAssetLedger);
  return false;
}
