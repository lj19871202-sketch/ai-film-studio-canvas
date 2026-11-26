#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CanvasRuntime, readJson } from "./lib/canvas-runtime.mjs";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { WORKFLOW_STAGES, WorkflowState, stageProblems, deliveryUnits } from "./lib/workflow-state.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：
  node scripts/canvas_workflow.mjs --project <项目> --check
  node scripts/canvas_workflow.mjs --project <项目> [--stage <阶段>]
  node scripts/canvas_workflow.mjs --project <项目> --approve <阶段> --note "<人工依据>"
  node scripts/canvas_workflow.mjs --project <项目> --prepare [--allow-paid]
  node scripts/canvas_workflow.mjs --project <项目> --deliver

13 阶段：${WORKFLOW_STAGES.map((stage) => `${String(stage.order).padStart(2, "0")}-${stage.id}`).join(" → ")}
未传 --stage 时只执行第一个尚未通过的阶段；前序未通过时拒绝越级。
人工阶段执行后停在 awaiting_approval，确认后才开放下游。
--approve frames 额外保存覆盖当前全部首帧的独立审批记录。
--prepare 依次执行画布至首帧，--deliver 依次执行渲染至发布，不绕过依赖。`);
  process.exit(args.project ? 0 : 1);
}

const project = path.resolve(String(args.project));
const workflow = new WorkflowState(project, null, { readOnly: Boolean(args.check) });
const planned = args.stage ? [String(args.stage)]
  : args.prepare ? ["canvas", "assets", "frames", ...(args["generate-video"] ? ["videos"] : [])]
    : args.deliver ? ["render", "review", "publish"]
      : [workflow.inspect().next].filter(Boolean);
if (args.check) {
  console.log(JSON.stringify({ project, ...workflow.inspect() }, null, 2));
  process.exit(0);
}
if (args.approve) {
  try {
    const id = String(args.approve);
    workflow.approve(id, args.note);
    console.log(`${id} 人工确认已留痕。`);
    process.exit(0);
  } catch (error) { console.error(error.message); process.exit(error.code || 1); }
}
function selectedStages() {
  return planned;
}
for (const id of selectedStages()) if (!workflow.inspect().stages[id]) { console.error(`未知阶段 ${id}`); process.exit(1); }
const firstStage = selectedStages()[0];
if (firstStage) {
  const stage = workflow.inspect().stages[firstStage];
  if (stage.status === "blocked") { console.error(`${firstStage} 不能执行：${stage.reason}`); process.exit(2); }
}
const localOnly = selectedStages().every((id) => ["intake", "spec", "channels", "style", "script", "storyboard"].includes(id));
const runtime = localOnly ? null : new CanvasRuntime({ project, skillDir });
if (runtime) {
  await runtime.share();
  const descriptor = path.join(project, "00_producer/.canvas-runtime-descriptor.json");
  fs.mkdirSync(path.dirname(descriptor), { recursive: true });
  fs.writeFileSync(descriptor, JSON.stringify({ project, skillDir }));
  process.env.AI_FILM_CANVAS_RUNTIME = descriptor;
  process.env.AI_FILM_CANVAS_SHARED = "1";
  runtime.on("stage", (event) => console.log(`[画布链路] ${event.stage || event.script}：${event.status}`));
  runtime.on("log", (text) => process.stdout.write(text));
}

const configFile = "00_producer/project.json";
const config = readJson(path.join(project, configFile), {});
const paidArgs = args["allow-paid"] ? ["--allow-paid", "--budget-note", String(args["budget-note"] || "用户已确认本批生成")] : [];
if (paidArgs.length && config.budget?.paid_allowed !== true) {
  console.error("当前项目未授权付费；请先通过 new_project.mjs --brief 确认 budget。");
  process.exit(2);
}

async function publishRuntimeNode() {
  const target = await runtime.openCanvas();
  const types = (await runtime.client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, target)).availableNodeTypes || [];
  const type = types.find((item) => item.label === "文本" || item.type.endsWith("textNode"))?.type;
  if (!type) throw new Error("当前画布缺少文本节点");
  const id = await runtime.ensureNode(type, "HUB · 全链路运行状态", { x: -2400, y: -400 }, target);
  const current = workflow.inspect();
  const summary = {
    version: 2,
    canvas: target.canvasId,
    project: path.basename(project),
    stages: Object.fromEntries(Object.entries(current.stages).map(([key, value]) => [key, value.status])),
    next: current.next,
    mediaTransport: "workspace-file-references",
    updatedAt: new Date().toISOString(),
  };
  await runtime.nodeTool(id, "node:setText", { text: JSON.stringify(summary, null, 2) }, target);
}

async function execute(id) {
  const previous = workflow.inspect().stages[id];
  workflow.start(id);
  try {
    if (["intake", "spec", "channels", "style", "script", "storyboard"].includes(id)) {
      const problems = stageProblems(project, id);
      const manual = WORKFLOW_STAGES.find((stage) => stage.id === id).manual;
      workflow.finish(id, problems.length ? "failed" : manual ? "awaiting_approval" : "passed", { evidence: "当前领域确认与质量闸门", ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "canvas") {
      await runtime.openCanvas();
      await runtime.run("sync_canvas.mjs", ["--project", project, "--push"]);
      workflow.finish(id, "passed", { evidence: "04_storyboard/.canvas-sync.json" });
      await publishRuntimeNode();
      return;
    }
    if (id === "assets") {
      if (["A", "B"].includes(config.channels?.route)) {
        const tasks = readJson(path.join(project, "05_assets/asset-tasks.json"), {});
        const unfinished = (tasks.tasks || []).filter((task) => !["exists", "generated", "skipped"].includes(task.status)).map((task) => ({ id: task.id, type: task.asset_type, status: task.status, output: task.output || task.file || null }));
        const recovery = args["resume-assets"] && unfinished.length && unfinished.every((task) => task.type !== "master");
        if (args["resume-assets"] && !recovery) throw Object.assign(new Error("--resume-assets 只能恢复补充资产板生成失败的阶段；请先执行 assets 并保留失败原因。"), { code: 2 });
        if (!recovery) {
          await runtime.run("gen_assets.mjs", ["--project", project, "--type", "master", ...paidArgs]);
          await runtime.run("gen_assets.mjs", ["--project", project, "--type", "character,prop,sceneGrid", ...paidArgs]);
        }
        await runtime.run("asset_board.mjs", ["--project", project, "--push"]);
        await runtime.run("audit_references.mjs", ["--project", project]);
        if (recovery) {
          const record = { version: 1, recovered_at: new Date().toISOString(), previous_started_at: previous.started_at, previous_error: previous.error, unfinished, note: "只恢复流程，不重试付费任务；补充板未完成，资产仍须人工看图验收。" };
          fs.writeFileSync(path.join(project, "00_producer/asset-recovery.json"), `${JSON.stringify(record, null, 2)}\n`);
        }
      }
      const problems = stageProblems(project, id);
      workflow.finish(id, problems.length ? "failed" : "awaiting_approval", { evidence: "资产任务与参考审计", ...(args["resume-assets"] ? { recovery: "00_producer/asset-recovery.json" } : {}), ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "frames") {
      if (["A", "B"].includes(config.channels?.route)) {
        await runtime.run("toonflow_bridge.mjs", ["--project", project, "--frames-only", ...paidArgs]);
        await runtime.run("make_review_sheets.mjs", ["--input", path.join(project, "05_assets/frames"), "--out", path.join(project, "05_assets/review/ai")]);
        await runtime.run("audit_must_hit.mjs", ["--project", project]);
      }
      workflow.finish(id, "awaiting_approval", { evidence: "04_storyboard/must-hit.json 与联系表；等待 frame-approval.json" });
      return;
    }
    if (id === "review") {
      for (const unit of deliveryUnits(project)) {
        try { await runtime.run("review_content.mjs", ["--project", project, "--film", unit.film, "--timeline", unit.timeline, "--qc", unit.qc, "--init"]); }
        catch (error) { if (error.code !== 2) throw error; }
      }
      workflow.finish(id, "awaiting_approval", { evidence: deliveryUnits(project).map((unit) => `${unit.id}：${unit.acceptance}`) });
      return;
    }
    if (id === "videos") {
      if (config.channels?.route === "A") {
        if (!args["allow-paid"]) throw Object.assign(new Error("视频生成须单独授权：重跑本阶段并传 --allow-paid --budget-note。"), { code: 2 });
        await runtime.run("prepare_video_tasks.mjs", ["--project", project, "--handle", "1"]);
        await runtime.run("toonflow_bridge.mjs", ["--project", project, "--handle", "1", ...paidArgs]);
      } else if (config.channels?.route === "B") {
        if (stageProblems(project, id).length) await runtime.run("auto_film.mjs", ["--project", project, "--b-sample", "--no-derivatives"]);
      } else await runtime.run("prepare_video_tasks.mjs", ["--project", project, "--handle", "1"]);
      const problems = stageProblems(project, id);
      workflow.finish(id, problems.length ? "failed" : "passed", { evidence: "06_video/video-tasks.json", ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "render") {
      await runtime.run("auto_film.mjs", ["--project", project, "--no-derivatives", ...(args["allow-silent"] ? ["--allow-silent"] : [])]);
      const problems = stageProblems(project, id);
      workflow.finish(id, problems.length ? "failed" : "passed", { evidence: "当前 timeline、film 与 qc", ...(problems.length ? { error: problems.join("\n") } : {}) });
      return;
    }
    if (id === "publish") {
      await runtime.run("auto_film.mjs", ["--project", project, ...(args["allow-silent"] ? ["--allow-silent"] : [])]);
      await runtime.run("canvas_hub.mjs", ["--project", project, "--sync-delivery"]);
      const problems = stageProblems(project, id);
      workflow.finish(id, problems.length ? "failed" : "passed", { evidence: "07_delivery/publish-kit.md 与单画布交付节点", ...(problems.length ? { error: problems.join("\n") } : {}) });
      await publishRuntimeNode();
    }
  } catch (error) {
    if (workflow.state.stages[id]?.status === "running") workflow.finish(id, "failed", { error: error.message });
    throw error;
  }
}

try {
  for (const id of selectedStages()) {
    await execute(id);
    const after = workflow.inspect().stages[id];
    if (after.status !== "passed") {
      console.error(`${id} 尚未通过：${after.reason || after.error || "请完成当前人工验收。"}`);
      process.exitCode = 2;
      break;
    }
  }
  if (!process.exitCode) console.log(JSON.stringify(workflow.inspect(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = error.code || 1;
} finally { await runtime?.close(); }
