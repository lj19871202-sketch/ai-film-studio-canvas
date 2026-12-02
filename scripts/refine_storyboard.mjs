#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { channelContractOf, storyboardDigestOf } from "./lib/channel-gate.mjs";
import { refineStoryboard } from "./lib/storyboard-refinement.mjs";

const args = parseArgs(process.argv.slice(2));
const usage = `用法：node scripts/refine_storyboard.mjs --project <项目> [选项]

从模型审计生成候选分镜，或在人工确认后应用。默认只读，不写原分镜。
不调用模型、不生成媒体、不自动通过审计或封印。

  --proposal <路径>   候选稿，默认 04_storyboard/storyboard-refinement.json
  --regenerate        原分镜已人工修改时，明确放弃未应用的旧候选稿
  --apply             应用候选稿到原分镜；要求已解决硬冲突
  --confirm-reviewed <说明> 应用时必需：人工核对候选修改的结论
  --force             候选稿已应用过时，允许重新应用当前原分镜的新候选`;
if (args.help) { console.log(usage); process.exit(0); }
if (!args.project) { console.error(usage); process.exit(1); }
const project = path.resolve(String(args.project));
const scripts = path.dirname(fileURLToPath(import.meta.url));
const boardFile = path.join(project, "04_storyboard/storyboard.json");
const auditFile = path.join(project, "04_storyboard/shot-prompt-plan.json");
const proposalFile = path.resolve(project, String(args.proposal || "04_storyboard/storyboard-refinement.json"));
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const fail = (message) => { console.error(message); process.exit(2); };
const run = (script, extra = []) => {
  const result = spawnSync(process.execPath, [path.join(scripts, script), "--project", project, ...extra], { encoding: "utf8", windowsHide: true });
  process.stdout.write(result.stdout || "");
  process.stderr.write(result.stderr || "");
  return result.status;
};

if (!args.apply) {
  for (const file of [boardFile, auditFile]) if (!fs.existsSync(file)) fail(`缺少 ${file}；先写分镜并运行 plan_shot_prompts.mjs。`);
  const board = read(boardFile);
  const audit = read(auditFile);
  const digest = storyboardDigestOf(board);
  if (audit.storyboard_digest !== digest) fail("审计报告已过期：原分镜在审计后发生变化，先重新审计。");
  if (audit.channel_contract_digest !== channelContractOf(read(path.join(project, "00_producer/project.json")), project).digest) fail("模型或风格已改变：先按当前渠道重新审计。");
  if (fs.existsSync(proposalFile)) {
    const previous = read(proposalFile);
    if (previous.review?.status === "pending" && previous.source_storyboard_digest !== digest && !args.regenerate) fail("原分镜已改变，旧候选稿尚未审阅；先查看旧候选稿，再用 --regenerate 明确重新生成。");
    if (previous.review?.status === "applied" && previous.proposal_storyboard_digest === digest && !args.regenerate) fail("该候选稿已应用并归档；如需新优化，先修改原分镜，再用 --regenerate 生成新候选稿。");
  }
  const proposal = {
    generated_at: new Date().toISOString(),
    ...refineStoryboard(board, audit),
    review: { status: "pending", note: null, reviewed_at: null },
  };
  ensureDir(path.dirname(proposalFile));
  fs.writeFileSync(proposalFile, `${JSON.stringify(proposal, null, 2)}\n`);
  console.log(`候选稿：${proposalFile}`);
  console.log(`修改 ${proposal.changes.length} 处；待人工决策 ${proposal.unresolved.length} 项；原分镜未修改。`);
  process.exit(proposal.status === "needs_decision" ? 2 : 0);
}

if (!args["confirm-reviewed"] || args["confirm-reviewed"] === true) fail("应用候选稿必须显式 --confirm-reviewed \"<人工核对结论>\"。");
if (!fs.existsSync(proposalFile) || !fs.existsSync(boardFile)) fail("找不到原分镜或候选稿，请先生成候选稿。");
const board = read(boardFile);
const proposal = read(proposalFile);
if (proposal.source_storyboard_digest !== storyboardDigestOf(board)) fail("原分镜已改变，旧候选稿不能覆盖；重新生成候选稿并审阅。");
if (proposal.audit_storyboard_digest !== proposal.source_storyboard_digest) fail("候选稿来源摘要不一致。");
if (proposal.channel_contract_digest !== channelContractOf(read(path.join(project, "00_producer/project.json")), project).digest) fail("模型合同已改变，旧候选稿不能使用。");
if (proposal.proposal_storyboard_digest !== storyboardDigestOf(proposal.board)) fail("候选稿内容被修改：重新生成并审阅，不允许只改结果绕过留痕。");
if (proposal.unresolved?.some((item) => item.severity === "error")) fail(`仍有 ${proposal.unresolved.filter((item) => item.severity === "error").length} 项硬冲突；先修原分镜并重新审计，不能用候选稿抹掉错误。`);
if (proposal.review?.status === "applied" && !args.force) fail("该候选稿已应用；需要重新应用时显式加 --force。");
const candidate = JSON.parse(JSON.stringify(proposal.board));
const validationDir = path.join(project, "04_storyboard/.refinement-validation");
ensureDir(validationDir);
const validationBoard = path.join(validationDir, "storyboard.json");
fs.writeFileSync(validationBoard, `${JSON.stringify(candidate, null, 2)}\n`);
const originalBoardText = fs.readFileSync(boardFile, "utf8");
try {
  if (run("plan_shot_prompts.mjs", ["--board", path.relative(project, validationBoard), "--out", path.relative(project, path.join(validationDir, "shot-prompt-plan.json")), "--draft"]) !== 0) fail("候选稿仍未通过模型审计；未修改原分镜。");
  if (run("plan_continuity.mjs", ["--storyboard", path.relative(project, validationBoard), "--out", path.relative(project, path.join(validationDir, "continuity-plan.json"))]) !== 0) fail("候选稿未通过连续性审计；未修改原分镜。");
} finally {
  fs.rmSync(validationDir, { recursive: true, force: true });
}
if (fs.readFileSync(boardFile, "utf8") !== originalBoardText) fail("校验期间原分镜被另一进程修改；本次未应用，请重新生成候选稿。");

const proposalId = crypto.createHash("sha256").update(JSON.stringify(proposal)).digest("hex").slice(0, 16);
const backupFile = path.join(project, "04_storyboard/refinement-backups", `storyboard-${proposalId}.json`);
ensureDir(path.dirname(backupFile));
fs.writeFileSync(backupFile, originalBoardText);
fs.writeFileSync(boardFile, `${JSON.stringify(candidate, null, 2)}\n`);
proposal.review = { status: "applied", note: String(args["confirm-reviewed"]), reviewed_at: new Date().toISOString(), backup: path.relative(project, backupFile).replaceAll("\\", "/") };
fs.writeFileSync(proposalFile, `${JSON.stringify(proposal, null, 2)}\n`);
fs.writeFileSync(path.join(project, "04_storyboard/storyboard-refinement.applied.json"), `${JSON.stringify(proposal, null, 2)}\n`);
console.log(`已应用 ${proposal.changes.length} 处候选修改；原分镜备份：${backupFile}`);
console.log("正在对实际分镜重新审计与封印。");
if (run("plan_shot_prompts.mjs") !== 0 || run("plan_continuity.mjs") !== 0) {
  console.error(`实际分镜复审未通过；可从备份恢复：${backupFile}`);
  process.exit(2);
}
