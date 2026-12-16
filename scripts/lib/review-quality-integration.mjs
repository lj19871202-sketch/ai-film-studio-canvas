import fs from "node:fs";
import path from "node:path";
import { createIssueLedger, ingestReviewIssues } from "./issue-tracker.mjs";
import { findCachedReview, reviewCacheKey, storeCachedReview } from "./review-cache.mjs";

export function reviewCacheKeyForContext(context, reviewer) {
  return reviewCacheKey({ protocol: "review-report-v3", reviewer, input: context.screening.input_sha256, video: context.video.sha256,
    evidence: context.evidence, previous: context.previous_review });
}

export function findQualityReviewCache(project, key) {
  return findCachedReview({ project, key });
}

export function recordQualityReview({ project, reportFile, report, cacheKey, metadata = {} }) {
  const root = path.resolve(project);
  const ledgerFile = path.join(root, "07_delivery/reviews/issue-ledger.json");
  let ledger;
  if (fs.existsSync(ledgerFile)) {
    ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8").replace(/^\uFEFF/, ""));
  } else {
    ledger = createIssueLedger({ projectId: path.basename(root) });
  }
  const ingestion = ingestReviewIssues(ledger, report);
  if (cacheKey) {
    storeCachedReview({
      project: root,
      key: cacheKey,
      reportPath: path.relative(root, reportFile).split(path.sep).join("/"),
      report,
      metadata,
    });
  }
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
  const temp = `${ledgerFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  fs.renameSync(temp, ledgerFile);
  return { ledger: "07_delivery/reviews/issue-ledger.json", duplicate: Boolean(ingestion.ingest_result?.duplicate) };
}
