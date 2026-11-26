const SHOT_NODE =
  /^(S\d{3,}) · (?:首帧生成|首帧|视频|视频输出|结束帧|尾帧（来自 S\d{3,}）|参考 \d+(?: · .+)?|视频参考 \d+（来自 S\d{3,}）|音频参考 \d+)$/;
export const ASSET_WORK_NODE = /^资产 · (.+) · (master|character|prop|sceneGrid|poster)$/;
export const ASSET_REFERENCE_NODE = /^资产 · .+ · 参考 \d+ · /;
export const FRAME_WORK_NODE = /^S\d{3,} · 首帧生成$/;
export const VIDEO_WORK_NODE = /^S\d{3,} · 视频$/;
export const nodeLabel = (node) => String(node?.label || node?.data?.label || "").trim();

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

export function findFailedWorkNodes(nodes, tasks = []) {
  const failedAssets = new Set(tasks.filter((task) => ["failed", "timeout", "skipped"].includes(task.status)).map((task) => `资产 · ${task.id} · ${task.asset_type}`));
  return (nodes || []).flatMap((node) => {
    const label = nodeLabel(node);
    if (!node?.id) return [];
    if (failedAssets.has(label)) return [{ ...node, label, category: "failed-work", reason: "资产任务失败、超时或补充板已跳过" }];
    if (FRAME_WORK_NODE.test(label) || VIDEO_WORK_NODE.test(label)) return [{ ...node, label, category: "failed-work", reason: "保留的首帧/视频工位；执行前须确认未在生成" }];
    if (ASSET_WORK_NODE.test(label) || ASSET_REFERENCE_NODE.test(label)) return [{ ...node, label, category: "retained-work", reason: "保留的资产生成工位或参考节点" }];
    return [];
  });
}
