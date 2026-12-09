import test from "node:test";
import assert from "node:assert/strict";
import { createIssueLedger, ingestReviewIssues, getIssueHistory, assessRootCause, generationBlockersForShot } from "../lib/issue-tracker.mjs";

const issue = (take_id) => ({ issue_id: `I-${take_id}`, shot_id: "S001", category: "character_identity", summary: "人物外观与角色设定不一致", root_cause: "人物参考约束不足", confidence: 0.9, severity: "high", take_id, evidence: [{ file: `takes/${take_id}.mp4`, sha256: take_id }] });
test("跨 Take 追踪相同镜头和问题类别", () => {
  const ledger = createIssueLedger({ projectId: "demo" });
  ingestReviewIssues(ledger, { issues: [issue("take-1")] });
  ingestReviewIssues(ledger, { issues: [issue("take-2")] });
  const history = getIssueHistory(ledger, issue("take-3"));
  assert.equal(history.occurrences, 2);
  assert.deepEqual(history.take_ids, ["take-1", "take-2"]);
  assert.equal(history.escalation, "compare_takes");
});
test("根因置信度必须结合证据数量和明确根因", () => {
  assert.equal(assessRootCause({ confidence: 0.9, root_cause: "明确", evidence: [{ file: "a" }] }).sufficient, true);
  assert.equal(assessRootCause({ confidence: 0.9, root_cause: "", evidence: [] }).sufficient, false);
});
test("升级到人工深度诊断的问题会阻止同镜头付费重试，不影响其他镜头", () => {
  const ledger = createIssueLedger();
  ledger.issues.push(
    { issue_id: "ISS-1", shot_id: "S001", status: "blocked_for_human_review", escalation: "codex_deep_diagnosis" },
    { issue_id: "ISS-2", shot_id: "S002", status: "open", escalation: "codex_deep_diagnosis" },
    { issue_id: "ISS-3", shot_id: "S003", status: "resolved", escalation: "codex_deep_diagnosis" },
  );
  assert.equal(generationBlockersForShot(ledger, "S001").length, 1);
  assert.equal(generationBlockersForShot(ledger, "S002").length, 1);
  assert.deepEqual(generationBlockersForShot(ledger, "S003"), []);
});
test("同一审核报告重复导入不重复累计", () => {
  const ledger = createIssueLedger();
  const report = { review_id: "REV-ONCE", issues: [issue("take-1")] };
  ingestReviewIssues(ledger, report);
  const duplicate = ingestReviewIssues(ledger, report);
  assert.equal(duplicate.ingest_result.duplicate, true);
  assert.equal(getIssueHistory(ledger, issue("take-1")).occurrences, 1);
});

test("当前 ReviewReport 的 report_id、type、description 和字符串证据可进入账本", () => {
  const ledger = createIssueLedger();
  const report = {
    report_id: "R-CURRENT",
    video: "06_video/clips/S001.mp4",
    issues: [{ shot_id: "S001", type: "action", severity: "high", description: "动作方向错误", root_cause: "提示词方向冲突", confidence: 0.9, evidence: ["07_delivery/review/S001_50.jpg"] }],
  };
  ingestReviewIssues(ledger, report);
  ingestReviewIssues(ledger, report);
  assert.equal(ledger.issues.length, 1);
  assert.equal(ledger.issues[0].category, "action");
  assert.equal(ledger.issues[0].summary, "动作方向错误");
  assert.equal(ledger.issues[0].evidence_refs[0].file, "07_delivery/review/S001_50.jpg");
  assert.equal(ledger.issues[0].occurrences, 1);
});

test("根因相同但审核摘要措辞不同仍归并为同一问题", async () => {
  const { issueFingerprint } = await import("../lib/issue-tracker.mjs");
  const a = { shot_id: "S001", category: "character_identity", summary: "人物脸部不一致", root_cause: "人物参考约束不足" };
  const b = { shot_id: "S001", category: "character_identity", summary: "角色外观偏离", root_cause: "人物参考约束不足" };
  assert.equal(issueFingerprint(a), issueFingerprint(b));
});

test("只有经过证据确认的修复才能关闭问题，回归会重新打开", async () => {
  const { recordRepairOutcome } = await import("../lib/issue-tracker.mjs");
  const ledger = createIssueLedger();
  ingestReviewIssues(ledger, { review_id: "R-OUTCOME", issues: [issue("take-1")] });
  const tracked = ledger.issues[0];
  recordRepairOutcome(ledger, { issueId: tracked.issue_id, repairId: "RP-1", actor: "operator", outcome: "applied" });
  assert.equal(tracked.status, "open");
  assert.throws(() => recordRepairOutcome(ledger, { issueId: tracked.issue_id, repairId: "RP-1", actor: "operator", outcome: "verified_resolved", takeId: "take-2", note: "复审确认问题消失" }), /必须提供完整的生成后复审报告/);
  const verification = { report: { review_id: "POST-2", post_generation: { shot_id: "S001", video: "takes/take-2.mp4", video_sha256: "a".repeat(64) }, human_acceptance: { status: "accepted", accepted_by: "reviewer", accepted_at: new Date().toISOString() }, issues: [] }, reportSha256: "b".repeat(64), videoSha256: "a".repeat(64) };
  recordRepairOutcome(ledger, { issueId: tracked.issue_id, repairId: "RP-1", actor: "operator", outcome: "verified_resolved", takeId: "take-2", note: "复审确认问题消失", evidence: [{ file: "take-2.mp4", sha256: "abc" }], verification });
  assert.equal(tracked.status, "resolved");
  recordRepairOutcome(ledger, { issueId: tracked.issue_id, repairId: "RP-2", actor: "operator", outcome: "regression" });
  assert.equal(tracked.status, "open");
});
