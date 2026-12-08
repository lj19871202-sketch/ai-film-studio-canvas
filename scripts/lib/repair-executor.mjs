import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 已批准修复的隔离暂存器。
 *
 * 只写 07_delivery/reviews/staged-repairs/<stage_id>/repair-stage.json：
 * - 提示词修复只生成候选文本，不覆盖原始分镜或提示词；
 * - 不修改视频、素材或画布；
 * - 不授权生成，也不提交生成。
 */

const clean = (value, max = 3000) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("暂存路径必须位于项目目录内");
  }
  return candidate;
}

export function findRepairItem(queue, repairId) {
  const id = clean(repairId, 160);
  if (!id) throw new Error("必须提供 repair_id");
  const item = (queue?.items || []).find(
    (entry) => entry.repair_id === id || (entry.issue_ids || []).includes(id),
  );
  if (!item) throw new Error(`找不到修复项：${id}`);
  return item;
}

export function stageApprovedRepair({
  project,
  queue,
  repairId,
  actor,
  replacementPrompt = null,
}) {
  const root = path.resolve(project);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error("项目目录无效");
  }
  const item = findRepairItem(queue, repairId);
  if (item.status !== "approved" || !item.approved_by || !item.approved_at) {
    throw new Error("修复方案尚未完成有效人工审批");
  }
  const by = clean(actor, 120);
  if (!by) throw new Error("必须提供执行人 --by");

  const operation = clean(item.repair_type, 40);
  const isPromptPatch = operation === "prompt";
  const prompt = clean(replacementPrompt, 12000);
  if (isPromptPatch && !prompt) {
    throw new Error("提示词修复必须提供 --replacement-prompt；原提示词不会被覆盖");
  }
  if (!isPromptPatch && replacementPrompt) {
    throw new Error("当前修复类型不接受提示词替换内容");
  }

  const stageId = `ST-${crypto.randomUUID()}`;
  const stageDir = inside(root, path.resolve(root, "07_delivery/reviews/staged-repairs", stageId));
  fs.mkdirSync(stageDir, { recursive: true });
  const payload = {
    schema_version: 1,
    stage_id: stageId,
    repair_id: item.repair_id,
    issue_ids: item.issue_ids || [],
    shot_id: item.shot_id || null,
    operation,
    scope: item.minimal_scope || (item.shot_id ? `只修当前镜头：${item.shot_id}` : "只修当前问题"),
    affected_shots: item.affected_shots || [],
    staged_by: by,
    staged_at: new Date().toISOString(),
    source_approval: {
      approved_by: item.approved_by,
      approved_at: item.approved_at,
      plan_version: item.plan_version || 1,
    },
    plan: clean(item.action, 3000),
    candidate: isPromptPatch
      ? { kind: "prompt", content: prompt, sha256: sha256(prompt) }
      : null,
    execution: {
      staged: true,
      applied_to_source: false,
      generation_authorized: false,
      generation_submitted: false,
    },
    next_step: isPromptPatch
      ? "人工复核候选提示词；确认后由独立流程更新分镜版本或发起生成授权"
      : "按修复方案执行人工或专用工具操作；本阶段不修改原始资产",
  };
  const file = inside(root, path.resolve(stageDir, "repair-stage.json"));
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return { file, payload };
}
