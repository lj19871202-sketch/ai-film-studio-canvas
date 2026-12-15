import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WorkflowState, WORKFLOW_STAGES } from "./workflow-state.mjs";
import { affectedShotsFor } from "./shot-dependency-graph.mjs";
import { reviewCacheStats } from "./review-cache.mjs";
import { qualityGateProblems as productionQualityGateProblems } from "./quality-gate.mjs";

const readJson = (file, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
};
const exists = (root, relative) => fs.existsSync(path.join(root, relative));
const issueIsOpen = (issue) => !["resolved", "closed", "wont_fix", "accepted", "rejected"].includes(String(issue.status || "open").toLowerCase());

function postLedgerProblems(project) {
  const ledger = readJson(path.join(project, "07_delivery/reviews/post-generation-gate.json"));
  const problems = [];
  for (const entry of Object.values(ledger?.shots || {})) {
    const shotId = entry.shot_id || "镜头";
    if (entry.status !== "accepted") {
      problems.push(`${shotId}：生成后审核/人工验收状态为 ${entry.status || "unknown"}`);
      continue;
    }
    if (!entry.video || !entry.video_sha256) {
      problems.push(`${shotId}：验收记录缺少视频路径或 SHA-256，不能证明验收对象。`);
      continue;
    }
    const video = path.resolve(project, entry.video);
    const relative = path.relative(project, video);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !fs.existsSync(video) || !fs.statSync(video).isFile()) {
      problems.push(`${shotId}：验收视频路径无效或文件不存在。`);
      continue;
    }
    const digest = crypto.createHash("sha256").update(fs.readFileSync(video)).digest("hex");
    if (digest !== entry.video_sha256) problems.push(`${shotId}：人工验收后视频内容发生变化，旧审核已失效。`);
  }
  return problems;
}

export function buildLocalReviewPlan({ project, shotIds = [], maxDepth = 1 } = {}) {
  const root = path.resolve(project);
  const graph = readJson(path.join(root, "07_delivery/reviews/shot-dependency-graph.json"));
  if (!graph) return { status: "unknown", reason: "缺少镜头依赖图；无法安全缩小复审范围。", shot_ids: [...new Set(shotIds)], source: null };
  const expanded = new Set(shotIds);
  const reasons = [];
  for (const shotId of shotIds) {
    const affected = affectedShotsFor(graph, shotId, { maxDepth });
    for (const id of affected) { expanded.add(id); reasons.push({ shot_id: id, caused_by: shotId, depth: maxDepth }); }
  }
  return { status: "planned", shot_ids: [...expanded], reasons, source: "07_delivery/reviews/shot-dependency-graph.json", max_depth: maxDepth };
}

export function buildProjectQualityState(project) {
  const root = path.resolve(project);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`项目目录不存在：${root}`);
  const workflow = new WorkflowState(root, null, { readOnly: true }).inspect();
  const ledger = readJson(path.join(root, "07_delivery/reviews/issue-ledger.json"));
  const queue = readJson(path.join(root, "07_delivery/reviews/repair-queue.json"));
  const post = readJson(path.join(root, "07_delivery/reviews/post-generation-gate.json"));
  const graph = readJson(path.join(root, "07_delivery/reviews/shot-dependency-graph.json"));
  let reviewCache = { file: "07_delivery/reviews/review-cache.json", entries: 0, oldest: null, newest: null };
  try { reviewCache = reviewCacheStats(root); } catch { reviewCache = { file: "07_delivery/reviews/review-cache.json", status: "invalid", entries: null }; }
  const issues = Array.isArray(ledger?.issues) ? ledger.issues : [];
  const qualityEngineActive = Boolean(ledger || queue);
  const openIssues = issues.filter(issueIsOpen);
  const blockingIssues = openIssues.filter((issue) => (issue.severities || [issue.severity]).some((severity) => ["critical", "high"].includes(String(severity).toLowerCase())) || ["critical", "high"].includes(String(issue.severity).toLowerCase()) || issue.status === "blocked_for_human_review");
  const repairs = Array.isArray(queue?.items) ? queue.items : [];
  const pendingRepairs = repairs.filter((item) => !["completed", "rejected", "cancelled"].includes(String(item.status || "pending_approval")));
  const postShots = post?.shots && typeof post.shots === "object" ? Object.values(post.shots) : [];
  const postPending = postShots.filter((entry) => entry.status !== "accepted");
  const stageRows = WORKFLOW_STAGES.map((stage) => {
    const current = workflow.stages[stage.id];
    return { id: stage.id, label: stage.label, status: current?.status || "unknown", reason: current?.reason || null };
  });
  const renderPrerequisites = ["intake", "spec", "channels", "style", "script", "storyboard", "canvas", "assets", "frames", "videos"];
  const unfinishedStages = stageRows.filter((stage) => renderPrerequisites.includes(stage.id) && stage.status !== "passed");
  const renderBlockers = [
    ...unfinishedStages.map((stage) => `工作流阶段 ${stage.id} 状态为 ${stage.status}`),
    ...(qualityEngineActive && !ledger ? ["质量引擎已启用，但问题账本缺失；无法证明审核问题已清零。"] : []),
    ...blockingIssues.map((issue) => `${issue.shot_id || "项目"}：存在 ${[...(issue.severities || []), issue.severity].some((s) => String(s).toLowerCase() === "critical") ? "Critical" : "High"} 问题（${issue.category || "unknown"}）`),
    ...pendingRepairs.map((item) => `修复项 ${item.repair_id || item.issue_id} 尚未完成（${item.status || "pending"}）`),
    ...postPending.map((entry) => `${entry.shot_id || "镜头"}：生成后审核/人工验收状态为 ${entry.status || "unknown"}`),
  ];
  const publishBlockers = [...new Set([...renderBlockers, ...postLedgerProblems(root)])];
  if (stageRows.find((stage) => stage.id === "render")?.status !== "passed") publishBlockers.push("Render 阶段尚未通过");
  if (stageRows.find((stage) => stage.id === "review")?.status !== "passed") publishBlockers.push("Review 阶段尚未通过人工验收");
  const costFileCandidates = ["07_delivery/cost-report.json", "07_delivery/reviews/cost-summary.json", "00_producer/cost-ledger.json"];
  const costFile = costFileCandidates.find((file) => exists(root, file));
  const costData = costFile ? readJson(path.join(root, costFile)) : null;
  const state = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    project: { path: root, id: readJson(path.join(root, "00_producer/project.json"), {})?.project_id || path.basename(root) },
    workflow: { stages: stageRows, total: stageRows.length, passed: stageRows.filter((stage) => stage.status === "passed").length, pending_or_blocked: stageRows.filter((stage) => stage.status !== "passed").length },
    quality: { quality_engine_active: qualityEngineActive, issue_ledger_available: Boolean(ledger), total_issues: issues.length, open_issues: openIssues.length, blocking_issues: blockingIssues.length, repair_queue_available: Boolean(queue), total_repairs: repairs.length, pending_repairs: pendingRepairs.length, post_generation_ledger_available: Boolean(post), post_generation_shots: postShots.length, post_generation_pending: postPending.length, dependency_graph_available: Boolean(graph), review_cache: reviewCache },
    cost: costData ? { status: "available", source: costFile, data: costData } : { status: "unknown", amount: null, reason: "未发现可识别的项目成本台账；不推算、不填零。" },
    gates: { render: { ready: renderBlockers.length === 0, blockers: renderBlockers }, publish: { ready: publishBlockers.length === 0, blockers: publishBlockers } },
    safety: { read_only: true, auto_repair: false, generation_authorized: false, paid_generation_triggered: false },
  };
  state.state_sha256 = crypto.createHash("sha256").update(JSON.stringify(state)).digest("hex");
  return state;
}

export function writeProjectQualityState(project, state = buildProjectQualityState(project)) {
  const root = path.resolve(project);
  const relative = "07_delivery/quality-control/project-quality-state.json";
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(temp, target);
  return relative;
}

export function renderQualityMarkdown(state) {
  const lines = [
    `# 项目质检报告 · ${state.project.id}`, "",
    state.cost.status === "available" ? `成本台账见 ${state.cost.source}` : "成本：未知",
    "", "| 工作流阶段 | 状态 |", "| --- | --- |",
  ];
  for (const stage of state.workflow.stages) lines.push(`| ${stage.id} · ${stage.label} | ${stage.status} |`);
  for (const [name, gate] of [["Render", state.gates.render], ["Publish", state.gates.publish]]) {
    lines.push("", `## ${name} Gate：${gate.ready ? "READY" : "BLOCKED"}`, "");
    if (!gate.blockers.length) lines.push("- 当前检查未发现阻断项");
    else for (const blocker of gate.blockers) lines.push(`- ${blocker}`);
  }
  lines.push("", "> 本报告为只读诊断结果；不会自动修复、提交生成或授予付费生成权限。", "");
  return lines.join("\n");
}

/** Narrow execution gate: only explicit unresolved high-risk quality work blocks production. */
export function qualityGateProblems(project, target = "render") {
  const root = path.resolve(project);
  const ledger = readJson(path.join(root, "07_delivery/reviews/issue-ledger.json"));
  const queue = readJson(path.join(root, "07_delivery/reviews/repair-queue.json"));
  if (!ledger && !queue) return [];
  const problems = [];
  for (const issue of Array.isArray(ledger?.issues) ? ledger.issues : []) {
    if (!issueIsOpen(issue)) continue;
    const severities = [...(issue.severities || []), issue.severity].map((value) => String(value || "").toLowerCase());
    if (severities.some((value) => ["critical", "high"].includes(value)) || issue.status === "blocked_for_human_review") {
      problems.push(`${issue.shot_id || "项目"}：未关闭的 ${severities.includes("critical") ? "Critical" : "High"} 质量问题（${issue.category || "unknown"}），需先处理并复审。`);
    }
  }
  for (const repair of Array.isArray(queue?.items) ? queue.items : []) {
    if (!["completed", "rejected", "cancelled"].includes(String(repair.status || "pending_approval"))) {
      problems.push(`修复项 ${repair.repair_id || repair.issue_id || "unknown"} 状态为 ${repair.status || "pending_approval"}，尚未完成闭环。`);
    }
  }
  problems.push(...productionQualityGateProblems(root));
  if (target === "publish") {
    problems.push(...postLedgerProblems(root));
  }
  return [...new Set(problems)];
}
