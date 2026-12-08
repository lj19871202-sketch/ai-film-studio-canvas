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

/**
 * Decide whether a video node can safely accept a new generation request.
 * A missing/failed status query is NOT proof that no remote task exists.
 * Unknown states fail closed to avoid duplicate paid submissions.
 */
export function generationSubmissionDecision(snapshot, { queryFailed = false } = {}) {
  if (queryFailed || snapshot == null) {
    return { action: "reconcile", reason: "generation status could not be confirmed" };
  }

  const taskState = String(snapshot.task?.state || "").toLowerCase();
  const status = String(snapshot.status || "").toLowerCase();
  const state = taskState || status;

  if (!state && !snapshot.task) {
    return { action: "submit", reason: "node has no recorded generation task" };
  }
  if (["idle", "none", "not_started", "not-started"].includes(state)) {
    return { action: "submit", reason: "node is explicitly idle" };
  }
  if (["interrupted", "failed", "error", "cancelled", "canceled"].includes(state)) {
    return { action: "submit", reason: `previous task is terminal: ${state}`, cancelFirst: state === "interrupted" };
  }
  if (["succeeded", "success", "completed", "complete"].includes(state)) {
    return { action: "reconcile", reason: "previous task may have completed; recover its output before submitting" };
  }
  if (["queued", "pending", "submitted", "accepted", "running", "processing", "generating"].includes(state)) {
    return { action: "wait", reason: `previous task is still active: ${state}` };
  }
  return { action: "reconcile", reason: `unrecognized generation state: ${state || "missing"}` };
}
