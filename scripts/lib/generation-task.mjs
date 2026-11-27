/**
 * Toonflow 的生成节点会保留上一次的 mediaTask。
 * 如果上次任务停在 interrupted，直接 generateImage 会复用旧任务状态，
 * 表现为提示词已改却一直返回同一条错误。重发前必须先 cancelGeneration。
 */
export async function cancelInterruptedTask(client, canvasTarget, nodeId, label = "") {
  const before = await client
    .call("nodeTools", { nodeId, name: "node:getGenerationStatus", args: {} }, canvasTarget)
    .catch(() => null);
  if (before?.task?.state !== "interrupted") return false;
  if (label) console.warn(`${label}: 上次任务状态 interrupted，先放弃旧任务再重生成。`);
  await client.call(
    "nodeTools",
    { nodeId, name: "node:cancelGeneration", args: {} },
    canvasTarget,
  );
  return true;
}
