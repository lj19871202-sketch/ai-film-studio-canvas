import { batchEnabled, batchProblems } from "./batch-acceptance.mjs";
import { read } from "./quality-media.mjs";

export const issueIsOpen = issue => !["resolved", "closed", "wont_fix", "accepted", "rejected"].includes(String(issue.status || "open").toLowerCase());
export function qualityGateProblems(root, target = "render", timeline = null, episode = null) {
  const problems = batchProblems(root, timeline, episode);
  const ledger = read(root, "07_delivery/reviews/issue-ledger.json");
  const queue = read(root, "07_delivery/reviews/repair-queue.json");
  if ((batchEnabled(root) || ledger) && !Array.isArray(ledger?.issues)) problems.push("质量引擎问题账本缺失或损坏，无法证明问题已清零");
  if (queue && !Array.isArray(queue.items)) problems.push("修复队列损坏");
  const scope = episode?.ids || (timeline && /timeline-E\d+\.json$/i.test(timeline) ? new Set((read(root, timeline)?.shots || []).map(s => s.shot_id)) : null);
  for (const issue of Array.isArray(ledger?.issues) ? ledger.issues : []) {
    if (!issueIsOpen(issue) || (scope && issue.shot_id && !scope.has(issue.shot_id))) continue;
    const severities = [...(issue.severities || []), issue.severity].map(value => String(value).toLowerCase());
    if (severities.some(v => ["critical", "high"].includes(v)) || issue.status === "blocked_for_human_review") {
      problems.push(`${issue.shot_id || "项目"}：未关闭的 ${severities.includes("critical") ? "Critical" : "High"} 质量问题（${issue.category || "unknown"}），需先处理并复审。`);
    }
  }
  for (const repair of Array.isArray(queue?.items) ? queue.items : []) {
    if (scope && repair.shot_id && !scope.has(repair.shot_id)) continue;
    if (!["completed", "rejected", "cancelled"].includes(repair.status)) problems.push(`修复项 ${repair.repair_id || repair.issue_id} 状态为 ${repair.status}，尚未完成闭环。`);
  }
  return problems;
}
