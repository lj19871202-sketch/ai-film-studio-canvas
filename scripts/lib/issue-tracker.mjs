import crypto from "node:crypto";

const text = (v, max = 500) => typeof v === "string" ? v.trim().slice(0, max) : "";

export function issueFingerprint(issue) {
  const shot = text(issue?.shot_id, 100);
  const category = text(issue?.category || issue?.type, 100).toLowerCase() || "unknown";
  const anchor = text(issue?.issue_key || issue?.root_cause || issue?.summary || issue?.description, 300)
    .toLowerCase().replace(/[，。；;、,.!?！？：:“”"'（）()\[\]{}]/g, " ").replace(/\s+/g, " ").trim();
  return crypto.createHash("sha256").update(`${shot}\0${category}\0${anchor}`).digest("hex");
}

export function createIssueLedger({ projectId = null } = {}) {
  return { schema_version: 1, ledger_id: `IL-${crypto.randomUUID()}`, project_id: projectId, updated_at: new Date().toISOString(), processed_reviews: [], issues: [] };
}

export function ingestReviewIssues(ledger, report) {
  if (!ledger || ledger.schema_version !== 1 || !Array.isArray(ledger.issues)) throw new Error("问题账本无效");
  if (!report || !Array.isArray(report.issues)) throw new Error("审核报告无效");
  const reviewId = text(report.review_id || report.report_id, 160);
  ledger.processed_reviews ||= [];
  if (reviewId && ledger.processed_reviews.includes(reviewId)) return { ...ledger, ingest_result: { duplicate: true, review_id: reviewId, added: 0 } };
  const now = new Date().toISOString();
  let added = 0;
  for (const issue of report.issues) {
    const fingerprint = issueFingerprint(issue);
    let tracked = ledger.issues.find((entry) => entry.fingerprint === fingerprint);
    if (!tracked) {
      tracked = { issue_id: text(issue.issue_id, 120) || `ISS-${fingerprint.slice(0, 12)}`, fingerprint, shot_id: text(issue.shot_id, 100) || null, category: text(issue.category || issue.type, 100) || "unknown", summary: text(issue.summary || issue.description, 500), first_seen_at: now, last_seen_at: now, occurrences: 0, take_ids: [], severities: [], root_causes: [], evidence_refs: [], status: "open", escalation: "normal" };
      ledger.issues.push(tracked);
    }
    const takeId = text(issue.take_id || report.take_id || report.video_sha256, 160);
    const newTake = !takeId || !tracked.take_ids.includes(takeId);
    if (newTake) {
      tracked.occurrences += 1;
      added += 1;
    }
    tracked.last_seen_at = now;
    if (takeId && !tracked.take_ids.includes(takeId)) tracked.take_ids.push(takeId);
    if (issue.severity && !tracked.severities.includes(issue.severity)) tracked.severities.push(issue.severity);
    const root = text(issue.root_cause, 1000);
    if (root && !tracked.root_causes.includes(root)) tracked.root_causes.push(root);
    for (const evidence of Array.isArray(issue.evidence) ? issue.evidence : []) {
      const ref = typeof evidence === "string"
        ? { file: text(evidence, 500) || null, sha256: null, timestamp: null }
        : { file: text(evidence.file, 500) || null, sha256: text(evidence.sha256, 128) || null, timestamp: evidence.timestamp ?? null };
      if (!tracked.evidence_refs.some((item) => item.file === ref.file && item.sha256 === ref.sha256 && item.timestamp === ref.timestamp)) tracked.evidence_refs.push(ref);
    }
    tracked.escalation = tracked.occurrences >= 3 ? "codex_deep_diagnosis" : tracked.occurrences >= 2 ? "compare_takes" : "normal";
    if (tracked.occurrences >= 3) tracked.status = "blocked_for_human_review";
  }
  if (reviewId) ledger.processed_reviews.push(reviewId);
  ledger.updated_at = now;
  ledger.ingest_result = { duplicate: false, review_id: reviewId || null, added };
  return ledger;
}

export function getIssueHistory(ledger, issue) {
  const fingerprint = issueFingerprint(issue);
  const found = ledger?.issues?.find((entry) => entry.fingerprint === fingerprint);
  if (!found) return { occurrences: 0, take_ids: [], escalation: "normal", status: "open", recurring: false };
  return { ...found, recurring: found.occurrences >= 2 };
}

export function assessRootCause(issue) {
  const confidence = Number.isFinite(issue?.confidence) ? Math.max(0, Math.min(1, issue.confidence)) : 0;
  const evidenceCount = Array.isArray(issue?.evidence) ? issue.evidence.length : 0;
  const hasCause = Boolean(text(issue?.root_cause));
  const score = Math.round((confidence * 0.65 + Math.min(evidenceCount, 3) / 3 * 0.2 + (hasCause ? 0.15 : 0)) * 100) / 100;
  return { score, sufficient: score >= 0.65 && evidenceCount > 0 && hasCause, evidence_count: evidenceCount };
}

export function generationBlockersForShot(ledger, shotId) {
  return (Array.isArray(ledger?.issues) ? ledger.issues : [])
    .filter((issue) => issue.shot_id === shotId &&
      !["resolved", "closed", "wont_fix", "accepted", "rejected"].includes(String(issue.status || "open").toLowerCase()) &&
      (issue.status === "blocked_for_human_review" || issue.escalation === "codex_deep_diagnosis"))
    .map((issue) => `${shotId}：问题 ${issue.issue_id || issue.category || "unknown"} 已升级至人工深度诊断，完成诊断和修复方案前不能申请付费二次生成。`);
}


/** Record repair outcome without silently resolving an issue.
 * Only verified_resolved closes the issue; all other outcomes preserve an open status.
 */
export function recordRepairOutcome(ledger, { issueId, fingerprint, repairId, actor, outcome, takeId = null, note = "", evidence = [], verification = null } = {}) {
  if (!ledger || ledger.schema_version !== 1 || !Array.isArray(ledger.issues)) throw new Error("问题账本无效");
  const issue = ledger.issues.find((entry) => (issueId && entry.issue_id === issueId) || (fingerprint && entry.fingerprint === fingerprint));
  if (!issue) throw new Error("找不到对应问题，不能记录修复结果");
  const allowed = new Set(["staged", "applied", "improved", "unresolved", "regression", "verified_resolved"]);
  if (!allowed.has(outcome)) throw new Error("无效的修复结果类型");
  if (!text(actor, 120) || !text(repairId, 120)) throw new Error("必须提供修复项 ID 和记录人");
  if (outcome === "verified_resolved") {
    const report = verification?.report;
    const post = report?.post_generation;
    const accepted = report?.human_acceptance;
    if (!report?.review_id || !post?.video_sha256 || !/^[a-f0-9]{64}$/i.test(String(post.video_sha256)) ||
        post.shot_id !== issue.shot_id || verification.videoSha256 !== post.video_sha256 ||
        !verification.reportSha256 || !/^[a-f0-9]{64}$/i.test(String(verification.reportSha256)) ||
        accepted?.status !== "accepted" || !accepted.accepted_by || !accepted.accepted_at) {
      throw new Error("verified_resolved 必须提供完整的生成后复审报告、匹配的视频 SHA-256 和人工验收记录");
    }
    const sameIssueRemains = (report.issues || []).some((item) => item?.shot_id === issue.shot_id && (item?.category || item?.type) === issue.category);
    if (sameIssueRemains) throw new Error("复审报告仍包含同镜头同类别问题，不能关闭问题");
  }
  issue.repair_history ||= [];
  const event = {
    repair_id: text(repairId, 120), actor: text(actor, 120), outcome,
    take_id: text(takeId, 160) || null, note: text(note, 1000),
    evidence: (Array.isArray(evidence) ? evidence : []).slice(0, 8).map((item) => ({
      file: text(item?.file, 500) || null, sha256: text(item?.sha256, 128) || null,
    })),
    verification: outcome === "verified_resolved" ? { review_id: verification.report.review_id, report_sha256: verification.reportSha256, video_sha256: verification.videoSha256, accepted_by: verification.report.human_acceptance.accepted_by } : null,
    at: new Date().toISOString(),
  };
  issue.repair_history.push(event);
  issue.last_repair_outcome = outcome;
  if (outcome === "verified_resolved") {
    issue.status = "resolved";
    issue.resolved_at = event.at;
    issue.resolution = { repair_id: event.repair_id, actor: event.actor, take_id: event.take_id, note: event.note, evidence: event.evidence };
  } else if (issue.status === "resolved") {
    // A later regression reopens the issue; no other outcome changes resolved state.
    if (outcome === "regression" || outcome === "unresolved") issue.status = "open";
  }
  ledger.updated_at = event.at;
  return { issue, event };
}
