#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  runCodexReview,
  writeReviewReport,
} from "./lib/codex-review-runner.mjs";
import {
  buildReviewContext,
  contextFileOf,
  readReviewContext,
  writeReviewContext,
} from "./lib/review-context.mjs";
import {
  findQualityReviewCache,
  recordQualityReview,
  reviewCacheKeyForContext,
} from "./lib/review-quality-integration.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true || (!args.context && !args.shot)) {
  console.log(`用法：node scripts/review_with_codex.mjs --project <项目> (--context <JSON> | --shot S001) [选项]

调用 Codex 做单镜头语义审核。只读沙箱，只输出结构化 ReviewReport。
报告永远 generation_authorized=false；本脚本不生成、不修文件、不产生费用。

  --context <路径>     审核上下文 JSON；相对路径按项目解析
  --shot S001          没有现成上下文时，按镜头构建最小上下文
  --out <路径>         报告输出；默认 07_delivery/reviews/latest-review-report.json
  --timeout <秒>       Codex 超时，默认 600
  --model <模型>       可选，传给 codex exec -m
  --no-cache           忽略审核缓存，强制调用 Codex
  --json               输出完整报告 JSON

同时写入 07_delivery/reviews/reports/<shot>.json。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

try {
  let context;
  if (args.context && args.context !== true) {
    const file = path.resolve(project, String(args.context));
    if (!fs.existsSync(file)) throw new Error(`找不到审核上下文：${file}`);
    context = readJson(file);
  } else {
    const shotId = String(args.shot);
    context = readReviewContext(project, shotId);
    if (!context) {
      context = buildReviewContext(project, shotId);
      writeReviewContext(project, context);
    }
  }
  if (!context?.shot_id) throw new Error("审核上下文缺少 shot_id。");
  const timeoutSeconds = args.timeout && args.timeout !== true
    ? Number(args.timeout)
    : 600;
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new Error("--timeout 必须是正数秒。");
  }
  const model = args.model && args.model !== true ? String(args.model) : null;
  const codexBin = process.env.CODEX_BIN || "codex";
  const cacheKey = reviewCacheKeyForContext(context, { codexBin, model });
  const cached = args["no-cache"] ? null : findQualityReviewCache(project, cacheKey);
  const { report, run, outputFile } = cached || await runCodexReview({
    project,
    context,
    codexBin,
    timeoutMs: timeoutSeconds * 1000,
    outFile: null,
    model,
  });
  const reportFile = args.out && args.out !== true
    ? path.resolve(project, String(args.out))
    : path.join(project, "07_delivery/reviews/latest-review-report.json");
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const shotReport = writeReviewReport(project, report);
  const quality = recordQualityReview({
    project,
    reportFile: shotReport,
    report,
    cacheKey,
    metadata: { shot_id: context.shot_id, video_sha256: report.video_sha256 || null, reviewer: "codex-cli" },
  });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `${context.shot_id}: 审核完成，${report.issues.length} 个问题` +
        `（critical ${report.summary.critical} / high ${report.summary.high} / ` +
        `medium ${report.issues.filter((item) => item.severity === "medium").length} / ` +
        `low ${report.issues.filter((item) => item.severity === "low").length}）`,
    );
    console.log(`报告：${path.relative(project, reportFile).replaceAll("\\", "/")}`);
    console.log(`缓存：${cached ? "命中" : "已更新"}；问题账本：${quality.ledger}${quality.duplicate ? "（重复报告未重复计数）" : ""}`);
    console.log(`分镜报告：${path.relative(project, shotReport).replaceAll("\\", "/")}`);
    console.log(cached
      ? "Codex 输出：使用已验证缓存，未启动 Codex。"
      : `Codex 输出：${path.relative(project, outputFile).replaceAll("\\", "/")}（${run.duration_ms}ms）`);
    console.log("审核完成不等于验收通过；需要人工确认后才能进入修复队列。");
  }
} catch (error) {
  console.error(error.message);
  if (error.details?.rawText) {
    console.error("Codex 原始输出（截断）：");
    console.error(error.details.rawText);
  } else if (error.details?.stderr) {
    console.error(String(error.details.stderr).slice(-4000));
  }
  process.exit(error.code === "TIMEOUT" ? 3 : 2);
}
