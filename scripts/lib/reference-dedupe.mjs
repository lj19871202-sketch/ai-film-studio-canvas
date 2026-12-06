import { sharedReferenceSha } from "./canvas-cleanup.mjs";

const edgeKey = (source, edge) =>
  `${source}|${edge.sourceHandle || "image"}|${edge.target}|${edge.targetHandle || "in"}`;

/**
 * 同一 SHA 的共享参考只保留一个节点。优先保留已有连线最多者，
 * 并把其他重复节点的出边改接到保留节点，避免删除后断开生成节点。
 */
export function planReferenceDedupe(nodes, edgesByNode = new Map()) {
  const groups = new Map();
  for (const node of nodes || []) {
    const sha = sharedReferenceSha(node);
    if (!sha) continue;
    const key = `${String(node.label || "").trim()}|${sha}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  }

  const rows = [];
  const connections = [];
  const duplicates = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const scored = group
      .map((node) => ({ node, edges: edgesByNode.get(node.id) || [] }))
      .sort((left, right) =>
        right.edges.length - left.edges.length ||
        String(left.node.id).localeCompare(String(right.node.id)),
      );
    const keeper = scored[0];
    const seen = new Set(keeper.edges.map((edge) => edgeKey(keeper.node.id, edge)));
    const groupConnections = [];
    for (const duplicate of scored.slice(1)) {
      const rewired = [];
      for (const edge of duplicate.edges) {
        const connection = {
          source: keeper.node.id,
          sourceHandle: edge.sourceHandle || "image",
          target: edge.target,
          targetHandle: edge.targetHandle || "in",
        };
        const key = edgeKey(connection.source, connection);
        if (seen.has(key)) continue;
        seen.add(key);
        groupConnections.push(connection);
        rewired.push(connection);
      }
      duplicates.push({ id: duplicate.node.id, label: duplicate.node.label });
    }
    connections.push(...groupConnections);
    rows.push({
      label: keeper.node.label,
      sha256_12: sharedReferenceSha(keeper.node),
      keeper: keeper.node.id,
      keep_edges: keeper.edges.length,
      duplicates: scored.slice(1).map((item) => ({
        id: item.node.id,
        outgoing: item.edges.length,
      })),
      rewired: groupConnections,
    });
  }
  return { groups: rows, connections, duplicates };
}
