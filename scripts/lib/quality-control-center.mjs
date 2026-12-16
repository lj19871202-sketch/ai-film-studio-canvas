import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WorkflowState, WORKFLOW_STAGES } from "./workflow-state.mjs";
import { affectedShotsFor } from "./shot-dependency-graph.mjs";
import { reviewCacheStats } from "./review-cache.mjs";
import { qualityGateProblems, issueIsOpen } from "./quality-gate.mjs";
import { batchEnabled, loadIndex } from "./batch-acceptance.mjs";
export { qualityGateProblems };

const readJson = (file, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
};
const exists = (root, relative) => fs.existsSync(path.join(root, relative));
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
  const acceptance = loadIndex(root);
  const episodes = Object.values(acceptance?.episodes || {}).map(e => ({ episode: e.episode, mode: e.mode, ready: e.ready, pending: e.pending, rejected: e.rejected, stats: e.stats, frozen: Boolean(e.breaker) }));
  const graph = readJson(path.join(root, "07_delivery/reviews/shot-dependency-graph.json"));
  let reviewCache = { file: "07_delivery/reviews/review-cache.json", entries: 0, oldest: null, newest: null };
  try { reviewCache = reviewCacheStats(root); } catch { reviewCache = { file: "07_delivery/reviews/review-cache.json", status: "invalid", entries: null }; }
  const issues = Array.isArray(ledger?.issues) ? ledger.issues : [];
  const qualityEngineActive = Boolean(ledger || queue || batchEnabled(root));
  const openIssues = issues.filter(issueIsOpen);
  const blockingIssues = openIssues.filter((issue) => (issue.severities || [issue.severity]).some((severity) => ["critical", "high"].includes(String(severity).toLowerCase())) || ["critical", "high"].includes(String(issue.severity).toLowerCase()) || issue.status === "blocked_for_human_review");
  const repairs = Array.isArray(queue?.items) ? queue.items : [];
  const pendingRepairs = repairs.filter((item) => !["completed", "rejected", "cancelled"].includes(String(item.status || "pending_approval")));
  const stageRows = WORKFLOW_STAGES.map((stage) => {
    const current = workflow.stages[stage.id];
    return { id: stage.id, label: stage.label, status: current?.status || "unknown", reason: current?.reason || null };
  });
  const renderPrerequisites = ["intake", "spec", "channels", "style", "script", "storyboard", "canvas", "assets", "frames", "videos"];
  const unfinishedStages = stageRows.filter((stage) => renderPrerequisites.includes(stage.id) && stage.status !== "passed");
  const renderBlockers = [
    ...qualityGateProblems(root),
    ...unfinishedStages.map((stage) => `工作流阶段 ${stage.id} 状态为 ${stage.status}`),
  ];
  const publishBlockers = [...renderBlockers];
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
    quality: { quality_engine_active: qualityEngineActive, issue_ledger_available: Boolean(ledger), total_issues: issues.length, open_issues: openIssues.length, blocking_issues: blockingIssues.length, repair_queue_available: Boolean(queue), total_repairs: repairs.length, pending_repairs: pendingRepairs.length, episodes, dependency_graph_available: Boolean(graph), review_cache: reviewCache },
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
  for (const ep of state.quality.episodes) lines.push(`- ${ep.episode} · ${ep.mode || "未完成"} · ${ep.frozen ? "熔断" : ep.ready ? "通过" : "待审"} · 待审 ${ep.pending?.length ?? "未知"} · 阻断 ${ep.rejected?.length ?? "未知"}`);
  for (const [name, gate] of [["Render", state.gates.render], ["Publish", state.gates.publish]]) {
    lines.push("", `## ${name} Gate：${gate.ready ? "READY" : "BLOCKED"}`, "");
    if (!gate.blockers.length) lines.push("- 当前检查未发现阻断项");
    else for (const blocker of gate.blockers) lines.push(`- ${blocker}`);
  }
  lines.push("", "> 本报告为只读诊断结果；不会自动修复、提交生成或授予付费生成权限。", "");
  return lines.join("\n");
}
