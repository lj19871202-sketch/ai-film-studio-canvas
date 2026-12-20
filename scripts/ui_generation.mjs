#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { episodeScope, lockEpisodeCommand } from "./lib/episode-scope.mjs";
import {
  GENERATION_SOURCE_INTAKE,
  approveUiVideoRetry,
  beginUiGeneration,
  buildUiPlan,
  markUiTask,
  readUiPlan,
  reconcileUiGeneration,
  uiApprovalProblems,
  uiPlanProblems,
  uiVideoRetryStatus,
} from "./lib/ui-generation.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/ui_generation.mjs --project <项目> <命令>

适用于画布 MCP 只能建节点/配提示词、不能在 MCP 内提交生成的画布，也适用于外部生成源。
网页优先由 Codex 内置浏览器提交；第三方独立应用或网页不兼容时由 Computer Use 提交。脚本只负责计划、授权留痕和结果回填。

  --plan --stage assets|frames|videos   扫描已配置节点，生成界面提交计划
  --begin --stage <阶段> --allow-paid --from-user --budget-note "<说明>"
                                        登记本轮界面提交的用户付费授权
  --mark <任务ID> --status submitting|submitted|succeeded|failed|unknown --evidence <截图> [--note <说明>]
                                        记录界面提交/结果证据
  --approve-retry <镜头ID> --by <批准人> --note <根因与修改方案>
                                        视频达到生成上限后，人工批准一次额外生成
  --reconcile [--stage <阶段>]          从画布节点回填已完成的媒体并更新台账
  --status                              只读查看计划进度
  --episode E01                         分集生产所有操作须带同一集号

计划文件：00_producer/ui-generation-plan.json
授权文件：00_producer/ui-generation-approval.json
双语任务的 submit 版与 review 版分别写入 prompt / prompt_reference；
界面工具只提交 prompt，prompt_reference 用于人工核对，不能只带单语版。
视频任务点击前必须先 --mark <任务ID> --status submitting 预留一次生成次数；
默认每镜最多 3 次（budget.max_generation_attempts），MCP、网页生成源和第三方应用生成源共用该上限。
第 3 次明确失败后停止该镜自动生成；人工核对原因后，--approve-retry 才放行一次额外生成。
没有授权时 --mark submitted/succeeded 会被拒绝；submitted/succeeded 必须带项目内截图，失败记录可以先写。`);
  process.exit(0);
}

const project = path.resolve(String(args.project || ""));
if (!args.project) {
  console.error("必须指定 --project <项目目录>");
  process.exit(1);
}

function printStatus(plan, project) {
  if (!plan) {
    console.log("还没有界面生成计划。");
    return;
  }
  const count = (status) => (plan.tasks || []).filter((task) => task.status === status).length;
  console.log(`计划阶段：${plan.stage}  画布：${plan.canvas?.provider}/${plan.canvas?.board}`);
  const needsWork = (plan.tasks || []).some((task) => !["succeeded", "reconciled"].includes(task.status));
  const approvalProblems = needsWork ? uiApprovalProblems(project, plan) : [];
  const approvalText = !needsWork
    ? "任务已完成，不需要"
    : approvalProblems.length
      ? `无效/缺失（${approvalProblems.join("；")}）`
      : `仍有效（整批覆盖 ${plan.tasks.length} 个任务；批内提交不需逐项重新确认）`;
  console.log(`本轮授权：${approvalText}`);
  if (plan.generation_source) {
    console.log(
      `生成源：${plan.generation_source.label}（${plan.generation_source.provider}）` +
        ` 提交=computer-use ${targetText(plan.generation_source)}`,
    );
  }
  console.log(`总数 ${(plan.tasks || []).length}；待提交 ${count("pending_ui_submit")}；已提交 ${count("submitted")}；成功 ${count("succeeded")}；失败 ${count("failed")}；已回填 ${count("reconciled")}`);
  for (const task of plan.tasks || []) {
    const pair =
      task.prompt_language?.mode === "bilingual"
        ? `；双语=${task.prompt_reference_sha256 ? "提交版+对照版" : "缺对照版"}`
        : "";
    console.log(
      `- ${task.id} [${task.status}] ${task.label} → ${task.expected_output}${pair}` +
        (task.model_id
          ? `；模型 ${task.provider || "?"}/${task.model_id}` +
            (task.aspect ? `；${task.aspect}` : "") +
            (task.generation_resolution
              ? `；生成 ${task.generation_resolution}`
              : "") +
            (Number.isFinite(task.duration) ? `；${task.duration}s` : "")
          : ""),
    );
    if (plan.stage === "videos" && (task.shot_id || task.task_id)) {
      const retry = uiVideoRetryStatus(project, task.shot_id || task.task_id);
      const state = retry.approval
        ? "；已获人工额外重试授权（仅一次）"
        : retry.exhausted
          ? "；已达上限，等待人工决定"
          : `；剩余 ${retry.remaining}/${retry.max_attempts}`;
      console.log(`  生成次数 ${retry.consumed}/${retry.max_attempts}${state}`);
    }
  }
}

function targetText(target) {
  if (!target) return "目标=未配置";
  if (target.ui_target === "app" || target.app?.id) {
    const app = target.app || {};
    return (
      `应用=${app.id || "未配置"}` +
      (app.window_title ? `（窗口 ${app.window_title}）` : "") +
      (app.launch ? " 未开时启动" : "")
    );
  }
  return `网页端=${target.web_url || "未配置"}`;
}

try {
  const scope = episodeScope(project, args.episode);
  if ((args.begin || (args.mark && ["submitting", "submitted"].includes(args.status))) && !fs.existsSync(path.join(project, "00_producer/canvas-workflow.json"))) throw new Error("缺少工作流台账，先通过 canvas_workflow 进入对应界面阶段。");
  const episode = scope?.id;
  if (args.plan || args.begin || args.mark || args.reconcile || args["approve-retry"]) lockEpisodeCommand(project, "ui-generation");
  if (scope && args["approve-retry"] && !scope.ids.has(args["approve-retry"])) throw new Error("重试镜号不属于本集。");
  if (args.plan) {
    const stage = String(args.stage || "").trim();
    if (!stage) throw new Error("--plan 需要 --stage assets|frames|videos");
    const plan = await buildUiPlan({ project, stage, skillDir, episode, shots: args.shots, maxShots: args["max-shots"], concurrency: args["video-concurrency"] });
    if (args.json) console.log(JSON.stringify(plan, null, 2));
    else {
      console.log(`已生成界面生成计划：${plan.tasks.length} 个节点。`);
      if (plan.generation_source) {
        console.log(`生成源${targetText(plan.generation_source)}`);
        console.log(`生成结果保存目录：${GENERATION_SOURCE_INTAKE}/`);
        console.log(
          "把生成源界面的结果导出为 <source_stem>.png/jpg/webp 或 .mp4/.mov/webm；--reconcile 会自动复制并回灌 Toonflow 节点。",
        );
      }
      console.log("下一步：核对节点后取得用户付费授权，再运行 --begin --allow-paid --from-user --budget-note \"<额度>\"。");
      for (const task of plan.tasks) {
        const pair =
          task.prompt_language?.mode === "bilingual"
            ? `；双语对照 ${task.prompt_reference_sha256 ? "已齐" : "缺失"}`
            : "";
        console.log(
          `- ${task.id} ${task.label} (${task.node_id}) → ${task.expected_output}` +
            (task.source_stem ? `；生成源文件 ${GENERATION_SOURCE_INTAKE}/${task.source_stem}.*` : "") +
            pair +
            (task.model_id
              ? `；模型 ${task.provider || "?"}/${task.model_id}` +
                (task.generation_resolution ? `；生成 ${task.generation_resolution}` : "") +
                (Number.isFinite(task.duration) ? `；${task.duration}s` : "")
              : ""),
        );
      }
    }
  } else if (args.begin) {
    if (!args["allow-paid"]) throw new Error("--begin 需要 --allow-paid，表示用户已授权本轮界面提交计费。");
    const approval = beginUiGeneration({
      episode,
      project,
      stage: args.stage ? String(args.stage) : "",
      budgetNote: args["budget-note"],
      fromUser: Boolean(args["from-user"]),
    });
    console.log(args.json ? JSON.stringify(approval, null, 2) : `已登记界面提交授权：${approval.budget_note}`);
  } else if (args.mark) {
    const status = String(args.status || "").trim();
    const task = markUiTask({
      episode,
      project,
      id: String(args.mark),
      status,
      note: args.note ? String(args.note) : "",
      evidence: args.evidence ? String(args.evidence) : "",
    });
    console.log(args.json ? JSON.stringify(task, null, 2) : `已记录 ${task.id} → ${task.status}`);
  } else if (args["approve-retry"]) {
    const approval = approveUiVideoRetry({
      project,
      shotId: String(args["approve-retry"]),
      by: args.by ? String(args.by) : "",
      note: args.note ? String(args.note) : "",
    });
    console.log(
      args.json
        ? JSON.stringify(approval, null, 2)
        : `已批准 ${approval.shot_id} 额外生成一次；批准人 ${approval.approved_by}。`,
    );
  } else if (args.reconcile) {
    const result = await reconcileUiGeneration({
      episode,
      project,
      stage: args.stage ? String(args.stage) : "",
      skillDir,
    });
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`回填完成：就绪 ${result.ready}/${result.total}，待完成 ${result.pending}，失败 ${result.failed}。`);
    if (result.pending > 0 || result.failed > 0) process.exitCode = 3;
  } else {
    const plan = readUiPlan(project, episode);
    if (args.json) console.log(JSON.stringify({ plan, problems: uiPlanProblems(plan) }, null, 2));
    else printStatus(plan, project);
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
