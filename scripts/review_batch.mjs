#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { acquireProjectLock, releaseProjectLock } from "./lib/job.mjs";
import { batchEnabled, loadIndex, migrateQuality, recordHuman } from "./lib/batch-acceptance.mjs";
import { planReview, read } from "./lib/quality-media.mjs";
import { runScreening } from "./lib/quality-runner.mjs";
import { qualityGateProblems } from "./lib/quality-gate.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/review_batch.mjs --project <项目> [选项]
  默认只读查看当前各集验收状态，不启动生成或审核。
  --run [--episode E01] [--shot S001] [--no-cache] [--concurrency 2] [--model 模型] [--codex-bin 命令] [--timeout 秒]
  --migrate              一次性核对旧版人审凭证，不修改原始记录
  --human-file <项目内路径>  仅登记本集真实人工决定，不能用于批准生成
  --json                 输出 JSON。待审、阻断、错误退出 2。`);
  process.exit(args.help ? 0 : 1);
}
const root = path.resolve(args.project);
let lock;
try {
  if (!batchEnabled(root)) throw new Error("该项目未选用路线 A");
  if (args["max-shots"]) throw new Error("验收须覆盖本集全部镜头，不支持截断");
  const actions = [args.run, args.migrate, args["human-file"]].filter(Boolean);
  if (actions.length > 1) throw new Error("录入、迁移和审核必须分开执行");
  if (actions.length) lock = acquireProjectLock(root, { stage: "batch-acceptance" });
  let result;
  if (args["human-file"]) result = recordHuman(root, read(root, args["human-file"]));
  else if (args.run) result = await runScreening(root, { episode: args.episode, shot: args.shot, noCache: Boolean(args["no-cache"]),
    concurrency: Number(args.concurrency ?? 2), model: args.model, codexBin: args["codex-bin"], timeoutMs: Number(args.timeout ?? 600) * 1000 });
  else if (args.migrate) result = (loadIndex(root) || migrateQuality(root, planReview(root))).migration;
  else {
    const problems = qualityGateProblems(root);
    result = { ready: !problems.length, problems, episodes: loadIndex(root)?.episodes || {} };
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.ready === false) process.exitCode = 2;
} catch (error) { console.error(`统一审核失败：${error.message}`); process.exitCode = 2; }
finally { if (lock) releaseProjectLock(root, lock.token); }
