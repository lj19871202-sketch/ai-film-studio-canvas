#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { checkReport, loadIndex } from "./lib/batch-acceptance.mjs";
import { planReview } from "./lib/quality-media.mjs";
import {
  buildRepairQueue,
  repairQueueProblems,
} from "./lib/review-report.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/repair_queue.mjs --project <项目目录> [选项]

把结构化审核报告变成“最小修复方案队列”。批准只批准方案，不授权生成。

  --build [--episode E01]  仅从统一验收索引的当前有效报告重建队列
  --list                查看队列
  --show <repair_id>    查看单个问题的证据、根因、原方案与审批状态
  --approve <repair_id> 人工批准方案，必须同时给 --by
  --reject <repair_id>  拒绝方案，必须同时给 --by
  --edit <repair_id>    修改方案，必须同时给 --by 和 --plan
  --by <审批人>         审批人
  --plan <文字>         修改后的修复方案
  --reason <文字>       拒绝原因
  --json                输出 JSON

队列文件：07_delivery/reviews/repair-queue.json
批准后 execution_authorized / generation_authorized 仍为 false。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const file = path.join(project, "07_delivery/reviews/repair-queue.json");

function readJson(target, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(target, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function writeJson(target, value) {
  ensureDir(path.dirname(target));
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, target);
}

function loadReports() {
  if (args.report) throw new Error("不再接受外部报告，请先执行统一审核");
  const state = loadIndex(project);
  if (!state) return [];
  return planReview(project, args.episode ? new Set([args.episode]) : null).rows.map(input => {
    const ep = state.episodes[input.episode];
    const row = ep?.rows.find(r => r.shot_id === input.shot_id);
    if (!row || ep.screening_pending) throw new Error(`${input.episode} 尚未完成初筛`);
    return checkReport(project, input, row);
  });
}

function mergeExisting(next, previous) {
  const key = item => JSON.stringify([item.shot_id, item.issue_type, item.root_cause]);
  const byKey = new Map((previous?.items || []).map(item => [key(item), item]));
  for (const item of next.items) {
    const old = byKey.get(key(item));
    byKey.delete(key(item));
    // 同一问题新报告须重新审批，同一报告重建则保留原修复 ID 和审批。
    if (old && old.report_id === item.report_id) Object.assign(item, old);
  }
  for (const old of byKey.values()) {
    if (!["completed", "cancelled", "rejected"].includes(old.status)) next.items.push(old);
  }
  return next;
}

let queue = readJson(file, { version: 1, generated_at: null, items: [] });

if (args.build) {
  let reports;
  try { reports = loadReports(); }
  catch (error) { console.error(`修复队列未更新：${error.message}`); process.exit(2); }
  if (!reports.length) {
    console.error("没有可用的审核报告，请先完成 videos 统一审核。");
    process.exit(2);
  }
  queue = mergeExisting(buildRepairQueue(reports), queue);
  writeJson(file, queue);
}

if (args.show) {
  const id = String(args.show);
  const item = (queue.items || []).find(
    (entry) => entry.repair_id === id || (entry.issue_ids || []).includes(id),
  );
  if (!item) {
    console.error(`找不到修复任务 ${id}。`);
    process.exit(2);
  }
  console.log(JSON.stringify({
    ...item,
    execution_authorized: false,
    generation_authorized: false,
  }, null, 2));
  process.exit(0);
}

const target = args.approve || args.reject || args.edit;
if (target) {
  if (!args.by || args.by === true) {
    console.error("人工审批必须用 --by 记录审批人。");
    process.exit(1);
  }
  const item = (queue.items || []).find((entry) => entry.repair_id === String(target));
  if (!item) {
    console.error(`找不到修复任务 ${target}。`);
    process.exit(2);
  }
  if (args.approve) {
    item.status = "approved";
    item.approved_by = String(args.by);
    item.approved_at = new Date().toISOString();
  } else if (args.reject) {
    item.status = "rejected";
    item.rejected_by = String(args.by);
    item.rejected_at = new Date().toISOString();
    item.reject_reason = String(args.reason || "");
  } else {
    if (!args.plan || args.plan === true) {
      console.error("--edit 必须同时给 --plan。");
      process.exit(1);
    }
    item.action = String(args.plan);
    item.plan_version = Number(item.plan_version || 1) + 1;
    item.plan_history = [
      ...(item.plan_history || []),
      { version: item.plan_version, at: new Date().toISOString(), by: String(args.by), plan: item.action },
    ];
    item.status = "pending_approval";
    item.approved_by = null;
    item.approved_at = null;
  }
  item.execution_authorized = false;
  item.generation_authorized = false;
  writeJson(file, queue);
}

const problems = repairQueueProblems(queue);
if (problems.length) {
  console.error(`修复队列校验失败：\n${problems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}

if (args.json) {
  console.log(JSON.stringify(queue, null, 2));
} else {
  const items = queue.items || [];
  console.log(`修复队列：${items.length} 项`);
  for (const item of items) {
    console.log(
      `- ${item.repair_id} ${item.shot_id} [${item.status}] ${item.issue_type} ` +
        `(${item.severity}/${item.confidence}) → ${item.action}`,
    );
  }
}
