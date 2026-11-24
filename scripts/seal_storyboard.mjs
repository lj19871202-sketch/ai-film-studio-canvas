#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  channelContractOf,
  channelGate,
  sealStoryboard,
  storyboardContractProblems,
  storyboardDigestOf,
} from "./lib/channel-gate.mjs";
import { styleGateProblems } from "./lib/style-gate.mjs";
import { scriptDigestOf } from "./lib/creation-gates.mjs";

/**
 * 分镜封印：把“这份分镜是按哪条路线、哪个模型写的”写进 storyboard.json。
 *
 * 目的是让换模型后旧分镜失效，而不是继续被当成定稿推进到首帧和视频。
 * 只改分镜文件里的 channel_contract 字段，不动任何镜头内容。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/seal_storyboard.mjs --project <项目目录> [选项]

渠道确认后、分镜定稿时运行：把路线、分段衔接方式、图片/视频模型
与单镜上限写成 storyboard.json 的 channel_contract。

  --board <相对路径>   分镜文件，默认 04_storyboard/storyboard.json
  --check              只检查封印是否与当前渠道一致，不写文件
  --force              覆盖已有封印（改变路线或模型后必须显式加）
  --confirm-reviewed <说明>  分镜写在渠道确认之前时，写明按新模型复审了什么
  --audit <相对路径>   审计报告，默认 04_storyboard/shot-prompt-plan.json
  --draft              允许给未确认渠道的分镜盖草稿章（下游仍会拒绝）

退出码：0 = 已对齐；2 = 未确认渠道、未通过审计或封印冲突；1 = 输入缺失。`);
  process.exit(0);
}
const project = path.resolve(String(args.project || ""));
if (!args.project || !fs.existsSync(project)) {
  console.error("缺少 --project，或项目目录不存在。用 --help 看用法。");
  process.exit(1);
}
const boardFile = path.resolve(
  project,
  args.board || "04_storyboard/storyboard.json",
);
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const gate = channelGate(project);
if (!gate.confirmed && !args.draft) {
  console.error(
    `输出渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：不能给分镜盖章。\n` +
      `  node scripts/plan_channels.mjs --project "${project}"`,
  );
  process.exit(2);
}
if (!args.draft) {
  const styleProblems = styleGateProblems(project);
  if (styleProblems.length) {
    console.error(styleProblems.map((item) => `- ${item}`).join("\n"));
    process.exit(2);
  }
}

const board = readJson(boardFile, {});
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头，无需封印。");
  process.exit(1);
}

const config = readJson(path.join(project, "00_producer/project.json"), {});
const contract = {
  ...channelContractOf(config, project),
  status: args.draft ? "draft" : "sealed",
  sealed_at: new Date().toISOString(),
};

/**
 * 没有通过审计的分镜不能盖章。
 *
 * 否则手写一份 storyboard.json 再直接跑本脚本，就能拿到“已按模型复核”的章，
 * 把闸门变成纯形式。审计报告必须同渠道、同分镜内容才算数。
 */
if (!args.check && !args.draft) {
  const auditFile = path.resolve(
    project,
    args.audit || "04_storyboard/shot-prompt-plan.json",
  );
  if (!fs.existsSync(auditFile)) {
    console.error(
      `找不到分镜审计报告：${auditFile}\n` +
        "先跑 node scripts/plan_shot_prompts.mjs --project \"<项目>\"，审计通过后再盖章。",
    );
    process.exit(2);
  }
  const audit = readJson(auditFile, null);
  const auditedShots = Array.isArray(audit?.shots) ? audit.shots.length : 0;
  const hardIssues = Number(audit?.summary?.shots_with_hard_issues ?? -1);
  if (auditedShots !== shots.length || hardIssues !== 0) {
    console.error(
      `分镜审计报告不通过：报告 ${auditedShots} 镜 / 硬问题 ${hardIssues}，当前分镜 ${shots.length} 镜。\n` +
        "重跑 node scripts/plan_shot_prompts.mjs 直到退出码 0。",
    );
    process.exit(2);
  }
  if (audit.channel_contract_digest !== contract.digest) {
    console.error(
      `分镜审计是按另一套渠道做的（报告 ${audit.channel_contract_digest || "无"}，当前 ${contract.digest}）。\n` +
        "换模型后必须重跑 node scripts/plan_shot_prompts.mjs。",
    );
    process.exit(2);
  }
  const auditShotsDigest = audit.storyboard_digest;
  if (!auditShotsDigest || auditShotsDigest !== storyboardDigestOf(board)) {
    console.error(
      "分镜审计缺少当前分镜摘要，或审计后又被改过。重跑 node scripts/plan_shot_prompts.mjs 再盖章。",
    );
    process.exit(2);
  }
  const script = readJson(path.join(project, "02_script/script.json"), null);
  if (!audit.script_digest || audit.script_digest !== scriptDigestOf(script)) {
    console.error("分镜审计缺少当前剧本摘要，或剧本已变化。重跑 node scripts/plan_shot_prompts.mjs 再盖章。");
    process.exit(2);
  }
}

/**
 * 分镜比渠道确认还早，说明它是在“模型未知”时写的。
 * 允许补盖，但必须留下复审说明：按新模型看过时长、动作密度和接力方式。
 */
const checkedAt = Date.parse(config.channels?.checked_at || "");
const boardTime = fs.statSync(boardFile).mtimeMs;
if (Number.isFinite(checkedAt) && boardTime + 1000 < checkedAt && !args.draft) {
  if (!args["confirm-reviewed"]) {
    console.error(
      `分镜文件比渠道确认更早（分镜 ${new Date(boardTime).toISOString()}，渠道 ${config.channels.checked_at}）。\n` +
        "它很可能是在模型未知时写的，不能直接补章。按当前模型逐镜复审时长、动作密度、参考绑定和接力方式后，加：\n" +
        '  --confirm-reviewed "<复审说明>"',
    );
    process.exit(2);
  }
  contract.reviewed_note = String(args["confirm-reviewed"]);
}

if (args.check) {
  const problems = storyboardContractProblems(board, config, project);
  if (problems.length) {
    console.error(problems.map((item) => `- ${item}`).join("\n"));
    process.exit(2);
  }
  console.log(
    `分镜封印一致：路线 ${contract.route}｜衔接 ${contract.segment_link_mode}｜摘要 ${contract.digest}`,
  );
  process.exit(0);
}

if (board.channel_contract && !args.force && board.channel_contract.digest !== contract.digest) {
  console.error(
    "分镜已有不同渠道的封印。换路线/模型后要先按新模型复审分镜，再显式加 --force 重盖：\n" +
      `  旧：${board.channel_contract.route} / ${board.channel_contract.digest}\n` +
      `  新：${contract.route} / ${contract.digest}`,
  );
  process.exit(2);
}

if (Array.isArray(board)) {
  console.error("分镜是数组格式，无法写入 channel_contract；请改成 { shots: [...] } 结构。");
  process.exit(1);
}
const sealed = sealStoryboard(project, boardFile, board, {
  reviewedNote: args["confirm-reviewed"] === true ? null : args["confirm-reviewed"] || null,
});
if (!sealed) {
  console.error("封印失败：读不到 project.json。");
  process.exit(1);
}
console.log(
  `已封印：路线 ${sealed.route}｜衔接 ${sealed.segment_link_mode}｜图片 ${sealed.image_model || "-"}｜视频 ${
    sealed.video_model_fl2va || sealed.video_model_ref2va || sealed.video_model || "-"
  }｜摘要 ${sealed.digest}`,
);
