import crypto from "node:crypto";

/**
 * 审核报告是“问题清单”，不是生成指令。
 * 任何报告、修复方案、人工批准都不能直接把 generation_authorized 变成 true。
 */

export const SEVERITIES = Object.freeze(["critical", "high", "medium", "low"]);
export const ISSUE_TYPES = Object.freeze([
  "character",
  "scene",
  "action",
  "prompt",
  "camera",
  "start_frame",
  "end_frame",
  "model",
  "audio",
  "technical",
  "continuity",
]);

const REPAIR_ROUTE = Object.freeze({
  character: { repair_type: "reference", action: "核对人物参考图、角色描述与绑定节点" },
  scene: { repair_type: "continuity", action: "核对前后镜头场景状态与空间关系" },
  action: { repair_type: "prompt", action: "修订动作阶段与动作方向描述" },
  prompt: { repair_type: "prompt", action: "修订冲突或缺失的提示词约束" },
  camera: { repair_type: "prompt", action: "修订运镜方向、速度与起止构图" },
  start_frame: { repair_type: "frame", action: "重做或更换本镜首帧" },
  end_frame: { repair_type: "frame", action: "重做或更换本镜尾帧" },
  model: { repair_type: "model", action: "评估更换模型或线路；先对比同提示词结果" },
  audio: { repair_type: "audio", action: "检查音轨偏移、音色与口型模式" },
  technical: { repair_type: "technical", action: "检查编码、帧率、分辨率与文件完整性" },
  continuity: { repair_type: "continuity", action: "修正与相邻镜头的动作/视线/道具衔接" },
});

function clampConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0.5;
  return Math.min(1, Math.max(0, number));
}

function stringList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  return value ? [String(value)] : [];
}

export function normalizeIssue(raw, index = 0) {
  const type = ISSUE_TYPES.includes(raw?.type) ? raw.type : "prompt";
  const severity = SEVERITIES.includes(raw?.severity) ? raw.severity : "medium";
  const confidence = clampConfidence(raw?.confidence);
  return {
    issue_id: String(raw?.issue_id || `ISS-${String(index + 1).padStart(3, "0")}`),
    shot_id: String(raw?.shot_id || ""),
    type,
    severity,
    confidence,
    description: String(raw?.description || raw?.message || "").trim(),
    evidence: stringList(raw?.evidence),
    root_cause: String(raw?.root_cause || "").trim(),
    affected_shots: stringList(raw?.affected_shots),
    repair_suggestion: String(raw?.repair_suggestion || "").trim(),
    status: "pending_review",
  };
}

export function reviewReportProblems(report) {
  const problems = [];
  if (!report?.shot_id) problems.push("审核报告缺少 shot_id");
  if (report?.generation_authorized !== false) problems.push("审核报告不得授权生成");
  if (!Array.isArray(report?.issues)) problems.push("审核报告 issues 必须是数组");
  for (const issue of report?.issues || []) {
    if (!issue.description) problems.push(`${issue.issue_id}：缺少问题描述`);
    if (!issue.evidence?.length) problems.push(`${issue.issue_id}：缺少证据引用`);
    if (!issue.root_cause) problems.push(`${issue.issue_id}：缺少根因判断`);
  }
  return problems;
}

export function createReviewReport({
  shotId,
  issues = [],
  reviewer = "codex",
  video = null,
  videoSha256 = null,
  promptSha256 = null,
}) {
  const normalized = issues.map((issue, index) => ({
    ...normalizeIssue(issue, index),
    shot_id: String(issue?.shot_id || shotId || ""),
  }));
  const report = {
    version: 1,
    report_id: crypto.randomUUID(),
    generated_at: new Date().toISOString(),
    shot_id: String(shotId || ""),
    reviewer: String(reviewer || "codex"),
    video,
    video_sha256: videoSha256,
    prompt_sha256: promptSha256,
    generation_authorized: false,
    execution_authorized: false,
    issues: normalized,
    summary: {
      total: normalized.length,
      critical: normalized.filter((item) => item.severity === "critical").length,
      high: normalized.filter((item) => item.severity === "high").length,
      blocking: normalized.filter((item) => ["critical", "high"].includes(item.severity)).length,
    },
  };
  const problems = reviewReportProblems(report);
  if (problems.length) {
    const error = new Error(`审核报告不完整：${problems.join("；")}`);
    error.code = 2;
    throw error;
  }
  return report;
}

export function repairPlanForIssue(issue) {
  const route = REPAIR_ROUTE[issue.type] || REPAIR_ROUTE.prompt;
  const confidence = clampConfidence(issue.confidence);
  return {
    repair_type: route.repair_type,
    action: issue.repair_suggestion || route.action,
    minimal_scope: issue.affected_shots?.length
      ? `当前镜头及相邻镜头：${issue.affected_shots.join("、")}`
      : "只修当前镜头",
    requires_generation: ["reference", "frame", "model"].includes(route.repair_type),
    confidence,
    manual_review: confidence < 0.65,
    reason: confidence < 0.65
      ? "置信度低于 0.65，降级为人工检查，不自动进入修复队列"
      : "按最小修复范围处理",
  };
}

export function buildRepairQueue(reports = []) {
  const items = [];
  const seen = new Set();
  for (const report of reports) {
    for (const issue of report.issues || []) {
      const plan = repairPlanForIssue(issue);
      const key = `${report.shot_id}|${issue.type}|${issue.root_cause}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        repair_id: crypto.randomUUID(),
        report_id: report.report_id,
        shot_id: report.shot_id,
        issue_ids: [issue.issue_id],
        issue_type: issue.type,
        severity: issue.severity,
        confidence: issue.confidence,
        root_cause: issue.root_cause,
        evidence: issue.evidence,
        affected_shots: issue.affected_shots,
        ...plan,
        status: plan.manual_review ? "manual_review" : "pending_approval",
        plan_version: 1,
        plan_history: [{ version: 1, at: new Date().toISOString(), by: report.reviewer || "codex", plan: plan.action }],
        approved_by: null,
        approved_at: null,
        rejected_by: null,
        rejected_at: null,
        reject_reason: null,
        execution_authorized: false,
        generation_authorized: false,
      });
    }
  }
  return {
    version: 1,
    generated_at: new Date().toISOString(),
    policy: {
      plan_approval_is_not_generation_approval: true,
      unknown_task_blocks_retry: true,
      prefer_smallest_fix: true,
    },
    items,
  };
}

export function repairQueueProblems(queue) {
  const problems = [];
  for (const item of queue?.items || []) {
    if (item.execution_authorized || item.generation_authorized) {
      problems.push(`${item.repair_id}：修复队列不得携带执行/生成授权`);
    }
    if (item.status === "approved" && (!item.approved_by || !item.approved_at)) {
      problems.push(`${item.repair_id}：approved 缺少审批人或时间`);
    }
  }
  return problems;
}
