#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { buildReviewBatch } from "./lib/review-batch.mjs";
import { readReviewContext } from "./lib/review-context.mjs";
import { runCodexReview, writeReviewReport } from "./lib/codex-review-runner.mjs";
import { buildShotDependencyGraph, affectedShotsFor } from "./lib/shot-dependency-graph.mjs";
import { readStoryboard } from "./lib/review-context.mjs";
import {
  findQualityReviewCache,
  recordQualityReview,
  reviewCacheKeyForContext,
} from "./lib/review-quality-integration.mjs";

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
  --no-cache             忽略审核缓存，强制调用 Codex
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
  const { shots } = readStoryboard(project);
  const dependencyGraph = buildShotDependencyGraph(shots);
  const graphFile = path.join(project, "07_delivery/reviews/shot-dependency-graph.json");
  fs.mkdirSync(path.dirname(graphFile), { recursive: true });
  fs.writeFileSync(graphFile, `${JSON.stringify(dependencyGraph, null, 2)}\n`, "utf8");
  const reports = [];
  if (args.run) {
    for (const item of result.manifest.items) {
      try {
        const context = readReviewContext(project, item.shot_id);
        if (!context) throw new Error("审核上下文丢失");
        const codexBin = args["codex-bin"] && args["codex-bin"] !== true ? String(args["codex-bin"]) : "codex";
        const model = args.model && args.model !== true ? String(args.model) : null;
        const cacheKey = reviewCacheKeyForContext(context, { codexBin, model });
        const cached = args["no-cache"] ? null : findQualityReviewCache(project, cacheKey);
        const reviewed = cached || await runCodexReview({
          project,
          context,
          codexBin,
          model,
          timeoutMs: timeoutSeconds * 1000,
        });
        const report = {
          ...reviewed.report,
          issues: reviewed.report.issues.map((issue) => ({
            ...issue,
            affected_shots: [...new Set([
              ...(issue.affected_shots || []),
              ...affectedShotsFor(dependencyGraph, issue.shot_id || item.shot_id),
            ])],
          })),
        };
        const file = writeReviewReport(project, report);
        const quality = recordQualityReview({
          project,
          reportFile: file,
          report,
          cacheKey,
          metadata: { shot_id: item.shot_id, video_sha256: report.video_sha256 || null, reviewer: "codex-cli" },
        });
        reports.push({
          shot_id: item.shot_id,
          report: path.relative(project, file).replaceAll("\\", "/"),
          issues: report.issues.length,
          blocking: report.summary.blocking,
          cached: Boolean(cached),
          duplicate_report: quality.duplicate,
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
    dependency_graph: "07_delivery/reviews/shot-dependency-graph.json",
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
