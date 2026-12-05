import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  beginUiGeneration,
  buildUiPlan,
  markUiTask,
  planDigest,
  readUiPlan,
  reconcileUiGeneration,
  uiApprovalFile,
} from "../lib/ui-generation.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const skillDir = path.resolve(here, "..", "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-ui-generation-"));
const previousProviders = process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");
const toolCalls = [];

const fullTools = [
  "getCanvas",
  "addCanvas",
  "switchCanvas",
  "findCanvasNodes",
  "addNode",
  "deleteNodes",
  "moveNodes",
  "connectNodes",
  "deleteEdges",
  "nodeTools",
];

const server = http.createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const message = JSON.parse(body);
  if (message.method === "notifications/initialized") {
    response.writeHead(202).end();
    return;
  }
  response.setHeader("content-type", "application/json");
  if (message.method === "initialize") {
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ui-mock", version: "1" } },
    }));
    return;
  }
  if (message.method === "tools/list") {
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: { tools: fullTools.map((name) => ({ name, inputSchema: { type: "object" } })) },
    }));
    return;
  }
  if (message.method === "tools/call") {
    const name = message.params.name;
    const args = message.params.arguments || {};
    toolCalls.push({ name, args });
    let result;
    if (name === "getCanvas") result = { canvases: [{ id: "c1", name: "board" }], availableNodeTypes: [] };
    else if (name === "addCanvas") result = { canvasId: "c1" };
    else if (name === "findCanvasNodes") {
      result = {
        nodes: [
          { id: "n1", label: "资产 · C01 · master", type: "image" },
          { id: "n2", label: "S001 · 视频", type: "video" },
        ],
        hasMore: false,
      };
    } else if (name === "nodeTools" && args.name === "node:getGenerationStatus") {
      result = { status: "succeeded", outputs: { image: { value: { url: "assets/n1/out.png" } } } };
    } else result = { ok: true };
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: JSON.stringify(result) }] },
    }));
    return;
  }
  response.writeHead(400).end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

try {
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(project, "05_assets"), { recursive: true });
  fs.mkdirSync(path.join(project, "canvas/assets/n1"), { recursive: true });
  fs.writeFileSync(path.join(project, "canvas/assets/n1/out.png"), "image-bytes");
  fs.writeFileSync(path.join(project, "00_producer/project.json"), JSON.stringify({
    title: "界面提交测试",
    budget: { paid_allowed: true },
    canvas: {
      provider: "ui-canvas",
      workspace: "canvas",
      board: "board",
      generation_submit: "computer-use",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
    },
  }, null, 2));
  fs.writeFileSync(path.join(project, "05_assets/asset-tasks.json"), JSON.stringify({
    version: 1,
    tasks: [{
      id: "C01",
      name: "主角",
      asset_type: "master",
      subject_type: "character",
      status: "dry-run",
      output: "05_assets/characters/C01_master_v01.png",
    }],
  }, null, 2));

  const plan = await buildUiPlan({ project, stage: "assets", skillDir });
  assert.equal(plan.tasks.length, 1);
  assert.equal(plan.tasks[0].node_id, "n1");
  assert.equal(plan.tasks[0].status, "pending_ui_submit");
  assert.equal(readUiPlan(project).plan_sha256, plan.plan_sha256);

  assert.throws(
    () => beginUiGeneration({ project, stage: "assets", budgetNote: "测试额度", fromUser: false }),
    /--from-user/,
  );
  await assert.rejects(
    () => reconcileUiGeneration({ project, stage: "assets", skillDir }),
    /授权/,
  );
  const approval = beginUiGeneration({ project, stage: "assets", budgetNote: "测试额度", fromUser: true });
  assert.equal(approval.approved, true);
  assert.ok(fs.existsSync(uiApprovalFile(project)));

  const evidence = path.join(project, "08_records/ui-generation/evidence/submit.png");
  fs.mkdirSync(path.dirname(evidence), { recursive: true });
  fs.writeFileSync(evidence, "png");
  const expected = path.join(project, "05_assets/characters/C01_master_v01.png");
  fs.mkdirSync(path.dirname(expected), { recursive: true });
  fs.writeFileSync(expected, "old-file");
  const source = path.join(project, "canvas/assets/n1/out.png");
  fs.utimesSync(source, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

  const fileOnly = await reconcileUiGeneration({ project, stage: "assets", skillDir });
  assert.equal(fileOnly.ready, 0, "已有输出文件不能代替界面提交");
  assert.equal(fileOnly.pending, 1);
  assert.equal(fs.readFileSync(expected, "utf8"), "old-file");
  assert.throws(
    () => markUiTask({ project, id: "C01", status: "submitted" }),
    /--evidence/,
  );
  const marked = markUiTask({
    project,
    id: "C01",
    status: "submitted",
    note: "已点击生成",
    evidence: "08_records/ui-generation/evidence/submit.png",
  });
  assert.equal(marked.status, "submitted");
  assert.equal(marked.events.at(-1).evidence, "08_records/ui-generation/evidence/submit.png");
  assert.throws(
    () => markUiTask({ project, id: "C01", status: "submitted", evidence: "../outside.png" }),
    /项目目录内/,
  );

  const stale = await reconcileUiGeneration({ project, stage: "assets", skillDir });
  assert.equal(stale.pending, 1, "早于本轮授权的媒体不能回填");
  assert.equal(fs.readFileSync(expected, "utf8"), "old-file");

  fs.writeFileSync(source, "image-bytes-new");
  const result = await reconcileUiGeneration({ project, stage: "assets", skillDir });
  assert.equal(result.ready, 1);
  assert.equal(result.pending, 0);
  assert.equal(fs.existsSync(path.join(project, "05_assets/characters/C01_master_v01.png")), true);
  assert.equal(fs.readFileSync(expected, "utf8"), "image-bytes-new");
  assert.equal(fs.existsSync(uiApprovalFile(project)), false, "本轮完成后授权应失效");
  const replay = await reconcileUiGeneration({ project, stage: "assets", skillDir });
  assert.equal(replay.ready, 1, "已完成计划可在无授权时只读核对");
  assert.equal(replay.pending, 0);
  const ledger = JSON.parse(fs.readFileSync(path.join(project, "05_assets/asset-tasks.json"), "utf8"));
  assert.equal(ledger.tasks[0].status, "generated");
  const manifest = JSON.parse(fs.readFileSync(path.join(project, "05_assets/asset-manifest.json"), "utf8"));
  assert.equal(manifest.characters[0].master, "05_assets/characters/C01_master_v01.png");

  const sourceProject = path.join(root, "source-project");
  fs.mkdirSync(path.join(sourceProject, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(sourceProject, "05_assets"), { recursive: true });
  fs.writeFileSync(path.join(sourceProject, "00_producer/project.json"), JSON.stringify({
    title: "生成源回灌测试",
    budget: { paid_allowed: true },
    canvas: {
      provider: "ui-canvas",
      workspace: "canvas",
      board: "board",
      generation_submit: "mcp",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
    },
    generation_source: {
      id: "external-source",
      label: "外部生成源",
      provider: "external",
      web_url: "https://source.example.com",
      submit: "computer-use",
    },
  }, null, 2));
  fs.writeFileSync(path.join(sourceProject, "05_assets/asset-tasks.json"), JSON.stringify({
    version: 1,
    tasks: [{
      id: "C01",
      name: "主角",
      asset_type: "master",
      subject_type: "character",
      status: "dry-run",
      output: "05_assets/characters/C01_master_v01.png",
    }],
  }, null, 2));

  const sourcePlan = await buildUiPlan({ project: sourceProject, stage: "assets", skillDir });
  assert.equal(sourcePlan.generation_source.id, "external-source");
  assert.equal(sourcePlan.tasks.length, 1);
  assert.ok(sourcePlan.tasks[0].source_stem);

  const appSourceProject = path.join(root, "app-source-project");
  fs.mkdirSync(path.join(appSourceProject, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(appSourceProject, "05_assets"), { recursive: true });
  fs.writeFileSync(path.join(appSourceProject, "00_producer/project.json"), JSON.stringify({
    title: "应用生成源计划测试",
    budget: { paid_allowed: true },
    canvas: {
      provider: "ui-canvas",
      workspace: "canvas",
      board: "board",
      generation_submit: "mcp",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
    },
    generation_source: {
      id: "app-source",
      label: "独立应用生成源",
      provider: "app-external",
      ui_target: "app",
      app: { id: "F:\\Apps\\Canvas.exe", window_title: "Canvas", launch: true },
      submit: "computer-use",
    },
  }, null, 2));
  fs.writeFileSync(path.join(appSourceProject, "05_assets/asset-tasks.json"), JSON.stringify({
    version: 1,
    tasks: [{
      id: "C01",
      name: "主角",
      asset_type: "master",
      subject_type: "character",
      status: "dry-run",
      output: "05_assets/characters/C01_master_v01.png",
    }],
  }, null, 2));
  const appSourcePlan = await buildUiPlan({
    project: appSourceProject,
    stage: "assets",
    skillDir,
  });
  assert.equal(appSourcePlan.generation_source.ui_target, "app");
  assert.equal(appSourcePlan.generation_source.app.id, "F:\\Apps\\Canvas.exe");
  assert.equal(appSourcePlan.generation_source.web_url, undefined);
  assert.ok(appSourcePlan.tasks[0].source_stem);

  const appCanvasProject = path.join(root, "app-canvas-project");
  fs.mkdirSync(path.join(appCanvasProject, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(appCanvasProject, "05_assets"), { recursive: true });
  fs.writeFileSync(path.join(appCanvasProject, "00_producer/project.json"), JSON.stringify({
    title: "独立应用画布计划测试",
    budget: { paid_allowed: true },
    canvas: {
      provider: "ui-canvas",
      workspace: "canvas",
      board: "board",
      ui_target: "app",
      app: { id: "C:\\Apps\\Editor.exe", window_title: "Editor" },
      generation_submit: "computer-use",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
    },
  }, null, 2));
  fs.writeFileSync(path.join(appCanvasProject, "05_assets/asset-tasks.json"), JSON.stringify({
    version: 1,
    tasks: [{
      id: "C01",
      name: "主角",
      asset_type: "master",
      subject_type: "character",
      status: "dry-run",
      output: "05_assets/characters/C01_master_v01.png",
    }],
  }, null, 2));
  const appCanvasPlan = await buildUiPlan({
    project: appCanvasProject,
    stage: "assets",
    skillDir,
  });
  assert.equal(appCanvasPlan.canvas.ui_target, "app");
  assert.equal(appCanvasPlan.canvas.app.id, "C:\\Apps\\Editor.exe");
  assert.equal(appCanvasPlan.generation_source, null);

  beginUiGeneration({
    project: sourceProject,
    stage: "assets",
    budgetNote: "生成源测试",
    fromUser: true,
  });
  const sourceEvidence = path.join(
    sourceProject,
    "08_records/ui-generation/evidence/source-submit.png",
  );
  fs.mkdirSync(path.dirname(sourceEvidence), { recursive: true });
  fs.writeFileSync(sourceEvidence, "png");
  markUiTask({
    project: sourceProject,
    id: "C01",
    status: "submitted",
    note: "已在生成源网页端提交",
    evidence: "08_records/ui-generation/evidence/source-submit.png",
  });
  const intake = path.join(
    sourceProject,
    "08_records/generation-source/intake",
  );
  fs.mkdirSync(intake, { recursive: true });
  fs.writeFileSync(
    path.join(intake, `${sourcePlan.tasks[0].source_stem}.png`),
    "source-image-bytes",
  );
  const sourceResult = await reconcileUiGeneration({
    project: sourceProject,
    stage: "assets",
    skillDir,
  });
  assert.equal(sourceResult.ready, 1);
  assert.equal(
    fs.readFileSync(
      path.join(sourceProject, "05_assets/characters/C01_master_v01.png"),
      "utf8",
    ),
    "source-image-bytes",
  );
  const finalSourcePlan = readUiPlan(sourceProject);
  assert.equal(finalSourcePlan.tasks[0].status, "reconciled");
  assert.ok(finalSourcePlan.tasks[0].source_workspace_file);
  assert.equal(
    toolCalls.some(
      (call) =>
        call.name === "nodeTools" &&
        call.args.name === "node:setImage" &&
        call.args.args?.path === finalSourcePlan.tasks[0].source_workspace_file,
    ),
    true,
    "生成源结果必须回灌到主画布节点",
  );

  fs.mkdirSync(path.join(sourceProject, "06_video"), { recursive: true });
  const videoLedger = {
    version: 1,
    tasks: [{
      shot_id: "S001",
      status: "configured",
      prompt: "English submission prompt",
      prompt_reference: "中文对照提示词",
      prompt_language: {
        policy: "bilingual",
        mode: "bilingual",
        submit: "en",
        reference: "zh",
      },
      output_file: null,
    }],
  };
  fs.writeFileSync(
    path.join(sourceProject, "06_video/video-tasks.json"),
    JSON.stringify(videoLedger, null, 2),
  );
  const videoPlan = await buildUiPlan({
    project: sourceProject,
    stage: "videos",
    skillDir,
  });
  assert.equal(videoPlan.tasks[0].prompt, "English submission prompt");
  assert.equal(videoPlan.tasks[0].prompt_reference, "中文对照提示词");
  assert.equal(videoPlan.tasks[0].prompt_language.mode, "bilingual");
  assert.ok(videoPlan.tasks[0].prompt_reference_sha256);
  const changedVideoPlan = structuredClone(videoPlan);
  changedVideoPlan.tasks[0].prompt_reference_sha256 = "changed";
  assert.notEqual(
    planDigest(changedVideoPlan),
    videoPlan.plan_sha256,
    "双语对照变化必须使界面提交计划失效",
  );

  videoLedger.tasks[0].prompt_reference = undefined;
  fs.writeFileSync(
    path.join(sourceProject, "06_video/video-tasks.json"),
    JSON.stringify(videoLedger, null, 2),
  );
  await assert.rejects(
    () => buildUiPlan({ project: sourceProject, stage: "videos", skillDir }),
    /缺少 prompt_reference/,
  );
  console.log("ui-generation：计划、授权、证据、回填与资产清单均通过");
} finally {
  server.close();
  if (previousProviders === undefined) delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  else process.env.AI_FILM_CANVAS_PROVIDERS_FILE = previousProviders;
  fs.rmSync(root, { recursive: true, force: true });
}
