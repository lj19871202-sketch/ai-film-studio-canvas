#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CanvasRuntime, readJson } from "./lib/canvas-runtime.mjs";
import { parseArgs } from "./lib/ffmpeg.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：
  node scripts/canvas_workflow.mjs --project <项目> --check
  node scripts/canvas_workflow.mjs --project <项目> --prepare [--allow-paid]
  node scripts/canvas_workflow.mjs --project <项目> --deliver

复用原技能的创作、渠道、风格、分镜与验收闸门。所有 Toonflow 阶段共享一个
MCP 会话，画布节点清单和模型配置只读一次；媒体只传工作区路径。
--allow-paid 只转发给已经确认预算的资产生成步骤，不会自动配音/生成视频。
用户明确授权视频生成时，另加 --generate-video --budget-note "<说明>"。`);
  process.exit(args.project ? 0 : 1);
}

const project = path.resolve(String(args.project));
const runtime = new CanvasRuntime({ project, skillDir });
await runtime.share();
const descriptor = path.join(project, "00_producer/.canvas-runtime-descriptor.json");
fs.mkdirSync(path.dirname(descriptor), { recursive: true });
fs.writeFileSync(descriptor, JSON.stringify({ project, skillDir }));
process.env.AI_FILM_CANVAS_RUNTIME = descriptor;
process.env.AI_FILM_CANVAS_SHARED = "1";
runtime.on("stage", (event) => console.log(`[画布链路] ${event.stage || event.script}：${event.status}`));
runtime.on("log", (text) => process.stdout.write(text));

const configFile = "00_producer/project.json";
const boardFile = "04_storyboard/storyboard.json";
const scriptFile = "02_script/script.json";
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
  const summary = {
    version: 1,
    canvas: target.canvasId,
    project: path.basename(project),
    stages: Object.fromEntries(Object.entries(runtime.state.stages).map(([key, value]) => [key, value.status])),
    artifacts: ["01_story", "02_script", "03_direction", "04_storyboard", "05_assets", "05_audio", "06_video", "06_edit", "07_delivery"]
      .filter((folder) => fs.existsSync(path.join(project, folder))),
    mediaTransport: "workspace-file-references",
    updatedAt: new Date().toISOString(),
  };
  await runtime.nodeTool(id, "node:setText", { text: JSON.stringify(summary, null, 2) }, target);
}

async function prepare() {
  await runtime.openCanvas();
  await runtime.stage("publish", {
    inputs: ["01_story", boardFile, scriptFile],
    outputs: ["04_storyboard/.canvas-sync.json"],
    run: () => runtime.run("sync_canvas.mjs", ["--project", project, "--push"]),
  });
  if (["A", "B"].includes(config.channels?.route)) {
    await runtime.run("gen_assets.mjs", ["--project", project, "--type", "master", ...paidArgs]);
    await runtime.run("gen_assets.mjs", ["--project", project, "--type", "character,prop,sceneGrid", ...paidArgs]);
    await runtime.run("asset_board.mjs", ["--project", project, "--push"]);
    await runtime.run("audit_references.mjs", ["--project", project]);
    await runtime.run("toonflow_bridge.mjs", ["--project", project, "--frames-only", ...paidArgs]);
    await runtime.run("make_review_sheets.mjs", ["--input", path.join(project, "05_assets/frames"), "--out", path.join(project, "05_assets/review/ai")]);
  }
  if (args["generate-video"]) {
    if (!args["allow-paid"]) throw new Error("--generate-video 必须同时显式传 --allow-paid。");
    await runtime.run("prepare_video_tasks.mjs", ["--project", project, "--handle", "1"]);
    await runtime.run("toonflow_bridge.mjs", ["--project", project, "--handle", "1", ...paidArgs]);
  }
  await publishRuntimeNode();
}

async function deliver() {
  const extra = [];
  if (args["allow-silent"]) extra.push("--allow-silent");
  await runtime.stage("deliver", {
    inputs: [configFile, boardFile, scriptFile],
    outputs: [],
    force: true,
    run: () => runtime.run("auto_film.mjs", ["--project", project, ...extra]),
  });
  await runtime.run("canvas_hub.mjs", ["--project", project, "--sync-delivery"]);
  await publishRuntimeNode();
  console.log("主片已渲染，需完成内容验收后再生成发布包与衍生版本。");
}

try {
  if (args.check) {
    console.log(JSON.stringify({ project, canvas: runtime.state.canvas || null, stages: runtime.state.stages }, null, 2));
  } else if (args.prepare) await prepare();
  else if (args.deliver) await deliver();
  else {
    await runtime.openCanvas();
    await publishRuntimeNode();
    console.log("单画布与共享会话已就绪；请先完成创作与渠道确认，再运行 --prepare。");
  }
} catch (error) {
  console.error(error.message);
  process.exit(error.code || 1);
} finally {
  await runtime.close();
}
