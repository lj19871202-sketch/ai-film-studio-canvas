/**
 * 生成节点会把模型绑定在节点实例里。只调用 node:setConfig 时，部分画布会
 * 保留旧的运行态或旧的任务状态，表现为“换了模型但生成仍走旧节点/一直失败”。
 * 这里统一判断绑定是否变化，需要时删除并按原标签、位置重建。
 */

export function nodeConfigOf(result) {
  if (!result || typeof result !== "object") return {};
  const config = result.config;
  return config && typeof config === "object" ? config : result;
}

export function modelBindingMismatch(bound = {}, model = {}) {
  if (!model || model.external_source) return null;
  const providerId = String(bound?.providerId ?? "").trim();
  const modelId = String(bound?.modelId ?? "").trim();
  if (!providerId && !modelId) return null;
  if (providerId && providerId !== String(model.providerId ?? "").trim()) {
    return { field: "providerId", bound: providerId, wanted: model.providerId };
  }
  if (modelId && modelId !== String(model.modelId ?? "").trim()) {
    return { field: "modelId", bound: modelId, wanted: model.modelId };
  }
  return null;
}

export async function ensureNodeBoundToModel({
  client,
  canvasTarget,
  nodeId,
  label,
  type,
  position,
  model,
  config = null,
  byLabel = null,
  onRebuild = null,
} = {}) {
  if (!model || model.external_source) return nodeId;
  const current =
    config ??
    (await client
      .call("nodeTools", { nodeId, name: "node:getConfig", args: {} }, canvasTarget)
      .catch(() => null));
  const bound = nodeConfigOf(current);
  const mismatch = modelBindingMismatch(bound, model);
  if (!mismatch) return nodeId;

  await client.call("deleteNodes", { nodeIds: [nodeId] }, canvasTarget);
  const created = await client.call("addNode", { type, position, label }, canvasTarget);
  const next = created?.node?.id;
  if (!next) throw new Error(`模型已变化，但重建节点失败：${label}`);
  if (byLabel) byLabel.set(label, { id: next, label, type, created: true });
  if (onRebuild) {
    onRebuild({
      label,
      previousNodeId: nodeId,
      nodeId: next,
      mismatch,
      previous: bound,
      current: { providerId: model.providerId, modelId: model.modelId },
    });
  }
  return next;
}
