#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { recordRepairOutcome } from "./lib/issue-tracker.mjs";
import { verifiedRepair } from "./lib/batch-acceptance.mjs";
import { read, write } from "./lib/quality-media.mjs";
import { acquireProjectLock, releaseProjectLock } from "./lib/job.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || [args.project, args.issue, args.repair, args.by, args.outcome].some(v => !v || v === true)) {
  console.log(`用法：node scripts/repair_outcome.mjs --project <项目> --issue <问题ID> --repair <修复ID> --by <记录人> --outcome <结果> [--take <ID>] [--note <说明>]
结果：staged | applied | improved | unresolved | regression | verified_resolved
verified_resolved 自动核对统一验收索引中的最新复审和人工结论。`);
  process.exit(args.help ? 0 : 1);
}
const project = path.resolve(args.project);
const ledgerFile = "07_delivery/reviews/issue-ledger.json";
const queueFile = "07_delivery/reviews/repair-queue.json";
let lock;
try {
  lock = acquireProjectLock(project, { stage: "repair-outcome" });
  const ledger = read(project, ledgerFile);
  const queue = read(project, queueFile);
  const issue = ledger?.issues.find(i => i.issue_id === args.issue);
  const item = queue?.items.find(i => i.repair_id === args.repair);
  if (!issue || !item || item.shot_id !== issue.shot_id || !item.issue_ids.includes(args.issue)) throw new Error("修复项与账本问题不匹配");
  const verification = args.outcome === "verified_resolved" ? verifiedRepair(project, issue.shot_id) : null;
  const result = recordRepairOutcome(ledger, { issueId: args.issue, repairId: args.repair, actor: args.by,
    outcome: args.outcome, takeId: args.take || null, note: args.note || "", verification });
  write(project, ledgerFile, ledger);
  if (verification || ["regression", "unresolved"].includes(args.outcome)) {
    item.status = verification ? "completed" : "manual_review";
    write(project, queueFile, queue);
  }
  console.log(JSON.stringify({ issue_id: issue.issue_id, status: issue.status, outcome: result.event.outcome, ledger: ledgerFile }, null, 2));
} catch (error) { console.error(`记录修复结果失败：${error.message}`); process.exitCode = 1; }
finally { if (lock) releaseProjectLock(project, lock.token); }
