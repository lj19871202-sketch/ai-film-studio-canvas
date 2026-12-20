import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { discoverMediaBinaries } from "../lib/ffmpeg.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  approveUiVideoRetry,
  beginUiGeneration,
  buildUiPlan,
  markUiTask,
  planDigest,
  readUiPlan,
  reconcileUiGeneration,
  uiApprovalFile,
  uiApprovalProblems,
} from "../lib/ui-generation.mjs";
import { beginGeneration, updateGeneration } from "../lib/generation-journal.mjs";
import { WorkflowState, WORKFLOW_STAGES } from "../lib/workflow-state.mjs";
import { digest } from "../lib/canvas-runtime.mjs";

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
          { id: "n4", label: "S002 · 视频", type: "video" },
          { id: "n3", label: "资产 · P01 · prop", type: "image" },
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
  assert.equal(approval.task_count, plan.tasks.length, "授权范围应明确覆盖当前整批计划");
  assert.deepEqual(approval.task_ids, plan.tasks.map((task) => task.id));
  const approvedAt = approval.approved_at;
  const reusedApproval = beginUiGeneration({ project, stage: "assets", budgetNote: "恢复续跑", fromUser: true });
  assert.equal(reusedApproval.approved_at, approvedAt, "同一计划重复 begin 应复用原授权，不重置授权时间");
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
    budget: { paid_allowed: true, video_concurrency: 3 },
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
      reference_video_from: "S000",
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
  assert.equal(videoPlan.video_concurrency, 3);
  assert.deepEqual(videoPlan.tasks[0].depends_on, ["S000"]);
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
  const changedConcurrencyPlan = structuredClone(videoPlan);
  changedConcurrencyPlan.video_concurrency = 1;
  assert.notEqual(planDigest(changedConcurrencyPlan), videoPlan.plan_sha256);

  videoLedger.tasks[0].prompt_reference = undefined;
  fs.writeFileSync(
    path.join(sourceProject, "06_video/video-tasks.json"),
    JSON.stringify(videoLedger, null, 2),
  );
  await assert.rejects(
    () => buildUiPlan({ project: sourceProject, stage: "videos", skillDir }),
    /缺少 prompt_reference/,
  );

  const regenVideoLedger = {
    version: 1,
    tasks: [{
      shot_id: "S001",
      status: "configured",
      prompt: "regenerated video prompt",
      duration: 5,
      gen_duration: 7,
      provider: "yuyanAi",
      model_id: "minimax-h3-yy",
      generation_resolution: "768P",
      master_resolution: "1080P",
      aspect: "1920x1080",
      planned_fingerprint: { digest: "planned-video-digest" },
      clip_stale: true,
      clip_stale_reason: "分镜内容已变化",
      output_file: "06_video/clips/S001.mp4",
    }],
  };
  fs.writeFileSync(
    path.join(sourceProject, "06_video/video-tasks.json"),
    JSON.stringify(regenVideoLedger, null, 2),
  );
  const regenVideoPlan = await buildUiPlan({ project: sourceProject, stage: "videos", skillDir });
  assert.equal(regenVideoPlan.tasks[0].model_id, "minimax-h3-yy");
  assert.equal(regenVideoPlan.tasks[0].generation_resolution, "768P");
  assert.equal(regenVideoPlan.tasks[0].duration, 5);
  beginUiGeneration({ project: sourceProject, stage: "videos", budgetNote: "视频回填测试", fromUser: true });
  markUiTask({
    project: sourceProject,
    id: regenVideoPlan.tasks[0].id,
    status: "submitting",
    evidence: "08_records/ui-generation/evidence/source-submit.png",
  });
  markUiTask({
    project: sourceProject,
    id: regenVideoPlan.tasks[0].id,
    status: "submitted",
    note: "已在生成源网页端提交视频",
    evidence: "08_records/ui-generation/evidence/source-submit.png",
  });
  fs.writeFileSync(
    path.join(intake, `${regenVideoPlan.tasks[0].source_stem}.mp4`),
    "source-video-bytes",
  );
  const videoReconciled = await reconcileUiGeneration({
    project: sourceProject,
    stage: "videos",
    skillDir,
  });
  assert.equal(videoReconciled.ready, 1);
  const reconciledLedger = JSON.parse(
    fs.readFileSync(path.join(sourceProject, "06_video/video-tasks.json"), "utf8"),
  );
  const reconciledVideo = reconciledLedger.tasks[0];
  assert.equal(reconciledVideo.status, "success");
  assert.equal(reconciledVideo.clip_stale, undefined, "界面回填成功后必须清除旧片段的过期标记");
  assert.equal(reconciledVideo.clip_fingerprint.digest, "planned-video-digest", "界面回填必须绑定本次计划指纹");

  const mediaTools = discoverMediaBinaries();
  for (const video of [true, false]) {
    const relayProject = path.join(root, video ? "video-relay" : "image-relay");
    const config = JSON.parse(fs.readFileSync(path.join(sourceProject, "00_producer/project.json")));
    fs.mkdirSync(path.join(relayProject, "00_producer"), { recursive: true });
    fs.mkdirSync(path.join(relayProject, "06_video"));
    fs.writeFileSync(path.join(relayProject, "00_producer/project.json"), JSON.stringify(config));
    fs.writeFileSync(path.join(relayProject, "evidence.png"), "fixture");
    const reference = video ? "05_assets/tail-clips/S001_tail.mp4" : "05_assets/frames/S001_tail.png";
    const tasks = [
      { shot_id: "S001", status: "configured", duration: 1, prompt: "first" },
      { shot_id: "S002", status: "configured", duration: 1, prompt: "next", pending_tail: { seconds: video ? 1 : null },
        reference_manifest: { entries: [{ media: video ? "video" : "image", file: reference }] },
        ...(video ? { reference_video_from: "S001" } : { tail_frame_from: "S001" }) },
    ];
    fs.writeFileSync(path.join(relayProject, "06_video/video-tasks.json"), JSON.stringify({ tasks }));
    const options = { project: relayProject, stage: "videos", skillDir };
    const initial = await buildUiPlan(options);
    beginUiGeneration({ ...options, budgetNote: "接力测试", fromUser: true });
    const mark = (id, status) => markUiTask({ project: relayProject, id, status, evidence: "evidence.png" });
    for (const status of ["submitting", "submitted", "succeeded"]) assert.throws(() => mark("S002", status), /尚未成功回填/);
    if (!mediaTools.ffmpeg || !mediaTools.ffprobe) continue;
    mark("S001", "submitting");
    mark("S001", "submitted");
    const sourceDir = path.join(relayProject, "08_records/generation-source/intake");
    fs.mkdirSync(sourceDir, { recursive: true });
    const generated = spawnSync(mediaTools.ffmpeg, ["-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30", "-t", "1", "-c:v", "libx264", path.join(sourceDir, `${initial.tasks[0].source_stem}.mp4`)], { windowsHide: true, encoding: "utf8" });
    assert.equal(generated.status, 0, generated.stderr);
    const result = await reconcileUiGeneration(options);
    assert.equal(result.ready, 1);
    assert.ok(fs.statSync(path.join(relayProject, reference)).size > 0);
    assert.deepEqual(uiApprovalProblems(relayProject, await buildUiPlan(options)), []);
    assert.equal(mark("S002", "submitting").attempt_no, 1);
    fs.writeFileSync(path.join(relayProject, "06_video/clips/S001.mp4"), "changed");
    assert.throws(() => mark("S002", "submitted"), /不一致/);
  }

  const refreshProject = path.join(root, "refresh-project");
  fs.mkdirSync(path.join(refreshProject, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(refreshProject, "05_assets"), { recursive: true });
  fs.writeFileSync(path.join(refreshProject, "00_producer/project.json"), JSON.stringify({
    title: "计划刷新测试",
    budget: { paid_allowed: true },
    canvas: {
      provider: "ui-canvas",
      workspace: "canvas",
      board: "board",
      generation_submit: "computer-use",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
    },
  }, null, 2));
  const refreshLedgerFile = path.join(refreshProject, "05_assets/asset-tasks.json");
  fs.writeFileSync(refreshLedgerFile, JSON.stringify({
    version: 1,
    tasks: [{
      id: "C01",
      asset_type: "master",
      subject_type: "character",
      status: "dry-run",
      output: "05_assets/characters/C01_master_v01.png",
    }],
  }, null, 2));
  const refreshEvidence = path.join(refreshProject, "08_records/ui-generation/evidence/submit.png");
  fs.mkdirSync(path.dirname(refreshEvidence), { recursive: true });
  fs.writeFileSync(refreshEvidence, "png");

  const refreshPlan = await buildUiPlan({ project: refreshProject, stage: "assets", skillDir });
  assert.equal(refreshPlan.tasks.length, 1);
  beginUiGeneration({ project: refreshProject, stage: "assets", budgetNote: "刷新测试额度", fromUser: true });
  markUiTask({
    project: refreshProject,
    id: "C01",
    status: "submitted",
    evidence: "08_records/ui-generation/evidence/submit.png",
  });
  const stablePlan = await buildUiPlan({ project: refreshProject, stage: "assets", skillDir });
  assert.equal(stablePlan.tasks.length, 1);
  assert.equal(stablePlan.tasks[0].status, "submitted");
  assert.ok(
    fs.existsSync(uiApprovalFile(refreshProject)),
    "计划语义未变化时重新规划不得清除本轮授权",
  );
  assert.deepEqual(
    uiApprovalProblems(refreshProject, stablePlan),
    [],
    "界面提交断线后可沿用同一计划授权续做",
  );

  const refreshLedger = JSON.parse(fs.readFileSync(refreshLedgerFile, "utf8"));
  refreshLedger.tasks.push({
    id: "P01",
    asset_type: "prop",
    subject_type: "prop",
    status: "dry-run",
    output: "05_assets/props/P01_master_v01.png",
  });
  fs.writeFileSync(refreshLedgerFile, JSON.stringify(refreshLedger, null, 2));
  await assert.rejects(
    () => buildUiPlan({ project: refreshProject, stage: "assets", skillDir }),
    /尚未对账，禁止覆盖/,
  );
  assert.equal(readUiPlan(refreshProject).tasks[0].status, "submitted");
  assert.deepEqual(uiApprovalProblems(refreshProject, readUiPlan(refreshProject)), []);
  const refreshOutput = path.join(refreshProject, "canvas/assets/n1/out.png");
  fs.mkdirSync(path.dirname(refreshOutput), { recursive: true });
  fs.writeFileSync(refreshOutput, "reconciled-image");
  assert.equal((await reconcileUiGeneration({ project: refreshProject, stage: "assets", skillDir })).pending, 0);
  const expandedPlan = await buildUiPlan({ project: refreshProject, stage: "assets", skillDir });
  assert.deepEqual(expandedPlan.tasks.map(task => task.task_id), ["P01"], "对账后只规划新增资产");
  assert.equal(
    fs.existsSync(uiApprovalFile(refreshProject)),
    false,
    "新增节点改变计划语义后必须让旧授权失效",
  );

  const refreshVideoLedger = path.join(refreshProject, "06_video/video-tasks.json");
  fs.mkdirSync(path.dirname(refreshVideoLedger), { recursive: true });
  fs.mkdirSync(path.join(refreshProject, "06_video/clips"), { recursive: true });
  fs.writeFileSync(path.join(refreshProject, "06_video/clips/S001.mp4"), "video");
  fs.writeFileSync(refreshVideoLedger, JSON.stringify({
    version: 1,
    tasks: [{
      shot_id: "S001",
      status: "success",
      clip_stale: true,
      prompt: "submission prompt",
      output_file: "06_video/clips/S001.mp4",
    }],
  }, null, 2));
  const staleVideoPlan = await buildUiPlan({ project: refreshProject, stage: "videos", skillDir });
  assert.equal(staleVideoPlan.tasks.length, 1, "已过期视频必须重新进入界面提交计划");

  fs.writeFileSync(refreshVideoLedger, JSON.stringify({
    version: 1,
    tasks: [{
      shot_id: "S001",
      status: "success",
      clip_stale: false,
      prompt: "submission prompt",
      output_file: "06_video/clips/S001.mp4",
    }],
  }, null, 2));
  const currentVideoPlan = await buildUiPlan({ project: refreshProject, stage: "videos", skillDir });
  assert.equal(currentVideoPlan.tasks.length, 0, "已落盘且未过期的视频不应重复提交");

  const retryProject = path.join(root, "retry-project");
  const series = path.join(root, "series");
  const save = (file, data) => {
    const target = path.join(series, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof data === "string" ? data : JSON.stringify(data));
  };
  const options = JSON.parse(fs.readFileSync(path.join(sourceProject, "00_producer/project.json")));
  save("00_producer/project.json", { ...options, episodes: 2, channels: { route: "A" } });
  const shots = [{ shot_id: "S001", episode_id: 1 }, { shot_id: "S002", episode_id: 2 }];
  save("04_storyboard/storyboard.json", { shots });
  save("06_video/video-tasks.json", { tasks: shots.map(shot => ({ ...shot, status: "configured", prompt: shot.shot_id })) });
  const frames = shots.map(({ shot_id }) => ({ shot_id, frame_ready: true, frame_file: `05_assets/frames/${shot_id}.png` }));
  save("05_assets/frame-tasks.json", { tasks: frames });
  save("04_storyboard/must-hit.json", { shots: frames.map(frame => ({ ...frame, status: "no-checklist", visual_file: frame.frame_file, visual_sha256: digest(frame.shot_id) })) });
  for (const frame of frames) save(frame.frame_file, frame.shot_id);
  save("evidence.png", "test");
  const shared = new WorkflowState(series);
  for (const stage of WORKFLOW_STAGES.slice(0, 8)) {
    shared.start(stage.id);
    shared.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
  }
  for (const [index, episode] of ["E01", "E02"].entries()) {
    const workflow = new WorkflowState(series, null, { episode });
    workflow.start("frames");
    workflow.finish("frames", "awaiting_approval");
    workflow.approve("frames", "测试");
    workflow.start("videos");
    const plan = await buildUiPlan({ project: series, stage: "videos", episode, skillDir });
    assert.deepEqual(plan.tasks.map(task => task.shot_id), [shots[index].shot_id]);
    workflow.finish("videos", "awaiting_ui");
    beginUiGeneration({ project: series, episode, fromUser: true, budgetNote: "测试" });
    if (!index) markUiTask({ project: series, episode, id: "S001", status: "submitting", evidence: "evidence.png" });
  }
  assert.equal(readUiPlan(series, "E01").tasks[0].status, "submitting");
  assert.equal(readUiPlan(series, "E02").tasks[0].status, "pending_ui_submit");
  assert.throws(() => markUiTask({ project: series, episode: "E02", id: "S001", status: "submitting", evidence: "evidence.png" }), /找不到任务/);
  save("05_assets/frames/S002.png", "changed");
  assert.throws(() => markUiTask({ project: series, episode: "E02", id: "S002", status: "submitting", evidence: "evidence.png" }), /前置阶段/);
  assert.deepEqual(uiApprovalProblems(series, readUiPlan(series, "E01")), []);
  fs.mkdirSync(path.join(retryProject, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(retryProject, "00_producer/project.json"), JSON.stringify({
    title: "视频重试预算测试",
    budget: { paid_allowed: true, max_generation_attempts: 2 },
    canvas: {
      provider: "ui-canvas",
      workspace: "canvas",
      board: "board",
      generation_submit: "computer-use",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
    },
  }, null, 2));
  const retryEvidence = path.join(retryProject, "08_records/ui-generation/evidence/submit.png");
  fs.mkdirSync(path.dirname(retryEvidence), { recursive: true });
  fs.writeFileSync(retryEvidence, "png");
  const retryTask = {
    id: "video:S001",
    shot_id: "S001",
    kind: "video",
    label: "S001 · 视频",
    node_id: "n2",
    expected_output: "06_video/clips/S001.mp4",
    prompt: "retry prompt",
    provider: "external",
    model_id: "video-model",
    status: "pending_ui_submit",
    events: [],
  };
  const unknownTask = {
    ...retryTask,
    id: "video:S002",
    shot_id: "S002",
    status: "pending_ui_submit",
    events: [],
  };
  const retryPlan = {
    version: 1,
    stage: "videos",
    canvas: { provider: "ui-canvas", workspace: "canvas", board: "board", ui_target: "web" },
    generation_submit: "computer-use",
    created_at: new Date().toISOString(),
    tasks: [retryTask, unknownTask],
  };
  retryPlan.plan_sha256 = planDigest(retryPlan);
  fs.writeFileSync(path.join(retryProject, "00_producer/ui-generation-plan.json"), JSON.stringify(retryPlan, null, 2));
  beginUiGeneration({ project: retryProject, stage: "videos", budgetNote: "视频返工测试", fromUser: true });
  const mcpAttempt = beginGeneration(retryProject, {
    shotId: "S001",
    nodeId: "toonflow-video-node",
    prompt: "MCP channel attempt",
    maxAttempts: 2,
  });
  updateGeneration(retryProject, mcpAttempt.journal_id, { status: "failed", error: "MCP generation failed" });

  assert.throws(
    () => markUiTask({ project: retryProject, id: retryTask.id, status: "submitted", evidence: "08_records/ui-generation/evidence/submit.png" }),
    /尚未预留生成次数/,
    "网页视频必须先预留次数，不能直接记 submitted",
  );
  const firstReserve = markUiTask({ project: retryProject, id: retryTask.id, status: "submitting", note: "第 1 次提交", evidence: "08_records/ui-generation/evidence/submit.png" });
  assert.equal(firstReserve.attempt_no, 2, "MCP 生成已消费同一逐镜预算");
  const firstSubmit = markUiTask({
    project: retryProject,
    id: retryTask.id,
    status: "submitted",
    evidence: "08_records/ui-generation/evidence/submit.png",
  });
  assert.equal(firstSubmit.attempt_no, 2);
  assert.throws(
    () => markUiTask({ project: retryProject, id: retryTask.id, status: "submitting", evidence: "08_records/ui-generation/evidence/submit.png" }),
    /不能重复预留/,
  );
  markUiTask({ project: retryProject, id: retryTask.id, status: "failed", note: "质量不达标" });
  assert.throws(
    () => markUiTask({ project: retryProject, id: retryTask.id, status: "submitting", evidence: "08_records/ui-generation/evidence/submit.png" }),
    (error) => error.code === 4 && /retry_budget_exhausted/.test(error.message),
    "超过 max_generation_attempts 后必须停止自动生成",
  );
  approveUiVideoRetry({ project: retryProject, shotId: "S001", by: "producer", note: "已定位根因" });
  const approvedReserve = markUiTask({ project: retryProject, id: retryTask.id, status: "submitting", evidence: "08_records/ui-generation/evidence/submit.png" });
  assert.equal(approvedReserve.attempt_no, 3, "人工批准一次只放行一次");
  markUiTask({
    project: retryProject,
    id: retryTask.id,
    status: "submitted",
    evidence: "08_records/ui-generation/evidence/submit.png",
  });
  markUiTask({ project: retryProject, id: retryTask.id, status: "failed", note: "额外生成仍未通过" });
  assert.throws(
    () => markUiTask({ project: retryProject, id: retryTask.id, status: "submitting", evidence: "08_records/ui-generation/evidence/submit.png" }),
    (error) => error.code === 4 && /retry_budget_exhausted/.test(error.message),
    "一次人工批准用尽后，不得自动获得下一次额外额度",
  );

  markUiTask({ project: retryProject, id: unknownTask.id, status: "submitting", evidence: "08_records/ui-generation/evidence/submit.png" });
  markUiTask({
    project: retryProject,
    id: unknownTask.id,
    status: "submitted",
    evidence: "08_records/ui-generation/evidence/submit.png",
  });
  markUiTask({ project: retryProject, id: unknownTask.id, status: "unknown", note: "网页断线", evidence: "08_records/ui-generation/evidence/submit.png" });
  assert.throws(
    () => markUiTask({ project: retryProject, id: unknownTask.id, status: "submitting", evidence: "08_records/ui-generation/evidence/submit.png" }),
    /对账|未对账/,
    "unknown 必须阻断重提",
  );

  console.log("ui-generation：计划、授权、证据、回填与资产清单均通过");
} finally {
  server.close();
  if (previousProviders === undefined) delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  else process.env.AI_FILM_CANVAS_PROVIDERS_FILE = previousProviders;
  fs.rmSync(root, { recursive: true, force: true });
}
