#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { recordRepairOutcome } from "./lib/issue-tracker.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(args.project || ".");
const ledgerRel = "07_delivery/reviews/issue-ledger.json";
const ledgerFile = path.resolve(project, ledgerRel);
try {
  if (args.help || !args.project || !args.issue || !args.repair || !args.by || !args.outcome) {
    console.log(`用法：node scripts/repair_outcome.mjs --project <项目> --issue <ISSUE_ID> --repair <REPAIR_ID> --by <记录人> --outcome <结果> [--take <TAKE_ID>] [--note <说明>] [--verification-report <生成后复审报告>]\n结果：staged | applied | improved | unresolved | regression | verified_resolved\nverified_resolved 必须提供已人工验收且视频哈希匹配的生成后复审报告。`);
    process.exit(args.help ? 0 : 1);
  }
  const rel = path.relative(project, ledgerFile);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("问题账本路径无效");
  if (!fs.existsSync(ledgerFile)) throw new Error(`问题账本不存在：${ledgerRel}`);
  const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8").replace(/^\uFEFF/, ""));
  let verification = null;
  if (args.outcome === "verified_resolved") {
    if (!args["verification-report"]) throw new Error("verified_resolved 必须指定 --verification-report");
    const reportPath = path.resolve(project, String(args["verification-report"]));
    const reportRel = path.relative(project, reportPath);
    if (!reportRel || reportRel.startsWith("..") || path.isAbsolute(reportRel) || !fs.existsSync(reportPath)) throw new Error("生成后复审报告必须存在于项目目录内");
    const reportBytes = fs.readFileSync(reportPath);
    const record = JSON.parse(reportBytes.toString("utf8").replace(/^\uFEFF/, ""));
    const body = record?.report || record;
    const videoRel = record?.video || body?.post_generation?.video;
    if (!videoRel) throw new Error("复审记录缺少视频路径");
    const videoPath = path.resolve(project, videoRel);
    const videoRelative = path.relative(project, videoPath);
    if (!videoRelative || videoRelative.startsWith("..") || path.isAbsolute(videoRelative) || !fs.existsSync(videoPath)) throw new Error("复审视频路径无效或不存在");
    const videoSha256 = crypto.createHash("sha256").update(fs.readFileSync(videoPath)).digest("hex");
    const reportSha256 = crypto.createHash("sha256").update(reportBytes).digest("hex");
    const expectedVideoSha = record?.video_sha256 || body?.post_generation?.video_sha256;
    if (videoSha256 !== expectedVideoSha) throw new Error("复审视频哈希已变化，报告失效");
    const accepted = record?.accepted === true;
    verification = {
      report: {
        ...body,
        review_id: body?.review_id || body?.report_id,
        post_generation: body?.post_generation || { shot_id: record?.shot_id, video_sha256: expectedVideoSha },
        human_acceptance: body?.human_acceptance || {
          status: accepted ? "accepted" : "pending",
          accepted_by: record?.accepted_by || null,
          accepted_at: record?.accepted_at || null,
        },
      },
      reportSha256,
      videoSha256,
    };
  }
  const result = recordRepairOutcome(ledger, { issueId: args.issue, repairId: args.repair, actor: args.by,
    outcome: args.outcome, takeId: args.take || null, note: args.note || "", verification });
  const temp = `${ledgerFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(ledger, null, 2)}\n`);
  fs.renameSync(temp, ledgerFile);
  console.log(JSON.stringify({ issue_id: result.issue.issue_id, status: result.issue.status, outcome: result.event.outcome, ledger: ledgerRel }, null, 2));
} catch (error) { console.error(`记录修复结果失败：${error.message}`); process.exitCode = 1; }
