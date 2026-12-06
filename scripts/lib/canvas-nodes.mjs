import fs from "node:fs";
import path from "node:path";

function canvasFileOf({ workspace, canvasName, canvasId }) {
  const name = String(canvasName || canvasId || "").trim();
  if (!name || !workspace) return null;
  return path.resolve(workspace, name.endsWith(".json") ? name : `${name}.json`);
}

export function labelsFromCanvasFile(file) {
  if (!file || !fs.existsSync(file)) return new Map();
  try {
    const canvas = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    const labels = new Map();
    for (const node of canvas.nodes || []) {
      const label = String(node?.data?.label || node?.label || "").trim();
      if (node?.id && label) labels.set(node.id, label);
    }
    return labels;
  } catch {
    return new Map();
  }
}

/**
 * 一次读全画布节点。findCanvasNodes 是分页接口；生成脚本若只看第一页，
 * 会在大画布上把已存在的参考节点误判成不存在，反复新建同一张图。
 */
export async function listAllCanvasNodes(client, target, options = {}) {
  const nodes = [];
  const seenCursors = new Set();
  let cursor;
  for (let page = 0; page < 100; page += 1) {
    const result = await client.call(
      "findCanvasNodes",
      { limit: 100, ...(cursor ? { cursor } : {}) },
      target,
    );
    nodes.push(...(result?.nodes || []));
    if (!result?.hasMore) {
      cursor = null;
      break;
    }
    if (!result.nextCursor || seenCursors.has(result.nextCursor)) {
      throw new Error("findCanvasNodes 分页游标缺失或重复，已停止读取，避免漏节点后重复创建。");
    }
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  if (cursor) {
    throw new Error("findCanvasNodes 超过 100 页仍未结束，已停止读取，避免生成脚本在残缺节点表上重复建节点。");
  }
  const labels = labelsFromCanvasFile(canvasFileOf(options));
  return nodes.map((node) => ({
    ...node,
    label: String(node?.label || labels.get(node?.id) || "").trim(),
  }));
}
