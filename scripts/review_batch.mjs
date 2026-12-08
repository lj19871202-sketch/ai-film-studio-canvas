#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { buildReviewBatch } from "./lib/review-batch.mjs";
import { readReviewContext } from "./lib/review-context.mjs";
import { runCodexReview, writeReviewReport } from "./lib/codex-review-runner.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/review_batch.mjs --project <项目目录> [选项]

批量扫描已完成镜头，逐镜生成受限审核上下文。默认只构建 packet，不调用模型。

  --max-shots <数量>     最多处理镜头数，默认 50
  --include-incomplete   连未完成镜头也建 packet（默认跳过）
  --run                  逐镜调用只读 Codex，生成 ReviewReport
  --codex-bin <命令>     Codex CLI，默认 codex
  --model <模型>         可选，传给 codex exec -m
  --timeout <秒>         单镜头超时，默认 600
  --json                 输出 JSON 摘要

只读发现分镜、视频任务和参考素材。不生成、不重试、不修复、不发布。
输出：07_delivery/reviews/review-batch.json + contexts/<shot>.json`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const timeoutSeconds = args.timeout && args.timeout !== true ? Number(args.timeout) : 600;
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
  console.error("--timeout 必须是正数秒。");
  process.exit(1);
}

try {
  const result = buildReviewBatch(project, {
    maxShots: Number(args["max-shots"] || 50),
    includeIncomplete: Boolean(args["include-incomplete"]),
  });
  const reports = [];
  if (args.run) {
    for (const item of result.manifest.items) {
      try {
        const context = readReviewContext(project, item.shot_id);
        if (!context) throw new Error("审核上下文丢失");
        const { report } = await runCodexReview({
          project,
          context,
          codexBin: args["codex-bin"] && args["codex-bin"] !== true ? String(args["codex-bin"]) : "codex",
          model: args.model && args.model !== true ? String(args.model) : null,
          timeoutMs: timeoutSeconds * 1000,
        });
        const file = writeReviewReport(project, report);
        reports.push({
          shot_id: item.shot_id,
          report: path.relative(project, file).replaceAll("\\", "/"),
          issues: report.issues.length,
          blocking: report.summary.blocking,
        });
      } catch (error) {
        reports.push({ shot_id: item.shot_id, error: error.message });
      }
    }
  }
  const failed = reports.filter((item) => item.error);
  const summary = {
    batch: result.output,
    discovered: result.manifest.total_discovered,
    selected: result.manifest.selected_count,
    skipped_incomplete: result.manifest.skipped_incomplete,
    continuity_pairs: result.manifest.continuity_pairs.length,
    run: Boolean(args.run),
    reports,
    generation_authorized: false,
    auto_repair: false,
  };
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `批量审核：发现 ${summary.discovered} 镜，选中 ${summary.selected} 镜，` +
        `跳过未完成 ${summary.skipped_incomplete.length} 镜，连续性接缝 ${summary.continuity_pairs} 对。`,
    );
    console.log(`清单：${summary.batch}`);
    for (const item of reports) {
      console.log(
        item.error
          ? `- ${item.shot_id}: 失败 ${item.error}`
          : `- ${item.shot_id}: ${item.issues} 个问题（阻断 ${item.blocking}）→ ${item.report}`,
      );
    }
    console.log("审核结果不是验收通过；critical/high 问题必须进入修复队列并人工批准。");
  }
  process.exit(failed.length ? 2 : 0);
} catch (error) {
  console.error(`批量审核失败：${error.message}`);
  process.exit(2);
}
