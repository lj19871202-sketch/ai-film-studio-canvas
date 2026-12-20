#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  confirmProbes,
  createProbePlan,
  probeLinksOf,
  recordProbe,
} from "../lib/cu-model-probe.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-cu-probe-plan-"));
const previousProviders = process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");

const tools = [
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

const nodes = new Map();
let nextNode = 1;

const imageModel = {
  providerId: "mock-provider",
  modelId: "image-1",
  type: "image",
  label: "Mock Image",
  mode: ["multiReference"],
  imageSizes: ["1024x1536"],
  imageRatios: ["9:16"],
};
const videoModel = {
  providerId: "mock-provider",
  modelId: "video-1",
  type: "video",
  label: "Mock Video",
  mode: ["singleImage", "text"],
  durationResolutionMap: [{ duration: [5], resolution: ["720P"] }],
};
const wanModel = {
  providerId: "toonflow",
  modelId: "wan-3.0",
  type: "video",
  label: "Wan 3.0",
  mode: ["singleImage", "imageReference:9"],
  durationResolutionMap: [{ duration: [5], resolution: ["720P"] }],
};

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
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "cu-probe-mock", version: "1" },
      },
    }));
    return;
  }
  if (message.method === "tools/list") {
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: { tools: tools.map((name) => ({ name, inputSchema: { type: "object" } })) },
    }));
    return;
  }
  if (message.method !== "tools/call") {
    response.writeHead(400).end();
    return;
  }
  const name = message.params.name;
  const args = message.params.arguments || {};
  let result = { ok: true };
  if (name === "getCanvas") {
    result = {
      canvases: [{ id: "c1", name: "board" }],
      availableNodeTypes: [
        { type: "image-generator", label: "图片生成" },
        { type: "video-generator", label: "视频生成" },
      ],
    };
  } else if (name === "addCanvas") {
    result = { canvasId: "c1" };
  } else if (name === "switchCanvas") {
    result = { ok: true };
  } else if (name === "findCanvasNodes") {
    result = { nodes: [...nodes.values()], hasMore: false };
  } else if (name === "addNode") {
    const id = `n${nextNode++}`;
    nodes.set(id, { id, label: args.label, type: args.type });
    result = { node: { id } };
  } else if (name === "deleteNodes") {
    for (const id of args.nodeIds || []) nodes.delete(id);
    result = { ok: true };
  } else if (name === "nodeTools" && args.name === "node:getConfig") {
    const node = nodes.get(args.nodeId);
    result = {
      models: String(node?.type).includes("image")
        ? [imageModel]
        : [videoModel, wanModel],
    };
  } else if (name === "getSettings") {
    result = {
      toonflowAccount: true,
      mediaProviderConfigs: { "mock-provider": { apiKey: "configured" } },
    };
  }
  response.end(JSON.stringify({
    jsonrpc: "2.0",
    id: message.id,
    result: { content: [{ type: "text", text: JSON.stringify(result) }] },
  }));
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

function write(relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 30000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

function jsonOf(result) {
  const index = result.stdout.indexOf("{");
  assert.ok(index >= 0, result.stdout || result.stderr);
  return JSON.parse(result.stdout.slice(index));
}

try {
  const project = path.join(root, "project");
  write("project/00_producer/project.json", {
    title: "网页模型并入渠道测试",
    brief_status: "confirmed",
    episodes: 1,
    aspect: "9:16",
    resolution: "720P",
    output_spec_status: "confirmed",
    field_sources: { ratio: "user", resolution: "user" },
    canvas: {
      provider: "cu-mock",
      workspace: "canvas",
      board: "board",
      web_url: "https://canvas.example.com/board",
      model_probe_urls: {
        video: "https://canvas.example.com/board?panel=models&media=video",
      },
      generation_submit: "computer-use",
      mcp: { url: `http://127.0.0.1:${port}/mcp` },
    },
  });
  write(
    "project/08_records/cu-model-probe/evidence/video-models.png",
    "video-model-list",
  );

  const env = {
    ...process.env,
    AI_FILM_CANVAS_PROVIDERS_FILE: path.join(root, "providers.json"),
  };
  const planned = await run(
    [
      path.join(scripts, "cu_model_probe.mjs"),
      "--project",
      project,
      "--plan",
      "--media",
      "video",
    ],
    env,
  );
  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stdout, /画布网页端：https:\/\/canvas\.example\.com\/board/);
  assert.match(
    planned.stdout,
    /视频模型选择页：https:\/\/canvas\.example\.com\/board\?panel=models&media=video/,
  );
  assert.match(
    planned.stdout,
    /是否还有网页端或独立应用里的可用模型/,
    "模型盘点必须先询问是否还有外部网页/应用模型",
  );
  const status = await run(
    [path.join(scripts, "cu_model_probe.mjs"), "--project", project],
    env,
  );
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /https:\/\/canvas\.example\.com\/board/);

  createProbePlan({ project, media: "video" });
  const entry = recordProbe({
    project,
    media: "video",
    label: "网页独有视频模型",
    providerId: "web-provider",
    modelId: "web-video-1",
    modes: ["singleImage", "text", "imageReference:9"],
    limits: { image: 9, video: 0, audio: 0 },
    durationResolution: '[{"duration":[5,10],"resolution":["720P"]}]',
    evidence: "08_records/cu-model-probe/evidence/video-models.png",
  });
  confirmProbes({
    project,
    media: "video",
    id: entry.id,
    fromUser: true,
    note: "用户确认网页显示名对应 web-provider/web-video-1，走 FL2VA，时长 5/10 秒",
  });

  const preflight = await run(
    [path.join(scripts, "plan_channels.mjs"), "--project", project, "--json"],
    env,
  );
  assert.equal(preflight.status, 0, preflight.stderr);
  const plan = jsonOf(preflight);
  const probeModel = plan.video.models.find(
    (item) => item.spec === "web-provider/web-video-1",
  );
  assert.ok(probeModel, "已确认的网页模型应并入视频模型清单");
  assert.equal(probeModel.source, "cu-probe");
  assert.equal(probeModel.selectable, true);
  assert.equal(probeModel.frame_capability.tail_frame, true);
  assert.equal(probeModel.frame_capability.ref2va, true);
  assert.equal(plan.cu_probe.confirmed, 1);
  assert.equal(plan.cu_probe.applied.some((item) => item.action === "add"), true);
  const wanModelPlan = plan.video.models.find(
    (item) => item.spec === "toonflow/wan-3.0",
  );
  assert.ok(wanModelPlan, "内置 Wan 模型必须出现在渠道清单");
  assert.equal(
    wanModelPlan.prompt_spec.ref2va.covered,
    false,
    "Wan 已登记线路但没有专用 renderer，不能算 covered",
  );
  assert.equal(wanModelPlan.prompt_spec.ref2va.generic, true);
  assert.equal(wanModelPlan.prompt_spec.ref2va.needs_acceptance, true);
  assert.match(
    fs.readFileSync(path.join(project, "00_producer/channel-plan.md"), "utf8"),
    /是否还有网页端或独立应用里的可用模型/,
    "渠道清单必须把外部模型盘点写成确认前的必问项",
  );

  const selected = await run(
    [
      path.join(scripts, "plan_channels.mjs"),
      "--project",
      project,
      "--route",
      "A",
      "--from-user",
      "--image-model",
      "mock-provider/image-1",
      "--video-model",
      "web-provider/web-video-1",
      "--json",
    ],
    env,
  );
  assert.equal(selected.status, 0, selected.stderr);
  const config = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  // 网页模型没有专属提示词规范：先停在 partial，用户接受能力推导后才能确认。
  assert.equal(config.channel_status, "partial");
  assert.equal(config.channels.video_model, "web-provider/web-video-1");
  assert.ok(
    config.channels.prompt_spec_gaps.some(
      (item) => item.spec === "web-provider/web-video-1",
    ),
    "未覆盖规范必须写入 prompt_spec_gaps",
  );

  const accepted = await run(
    [
      path.join(scripts, "plan_channels.mjs"),
      "--project",
      project,
      "--route",
      "A",
      "--from-user",
      "--image-model",
      "mock-provider/image-1",
      "--video-model",
      "web-provider/web-video-1",
      "--accept-provisional-specs",
      "用户接受该网页模型先用能力推导模板",
      "--json",
    ],
    env,
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  const acceptedConfig = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  assert.equal(acceptedConfig.channel_status, "confirmed");
  assert.equal(acceptedConfig.channels.model_routes.image.submit, "computer-use", "界面画布发现内置模型不等于能通过 MCP 提交");
  assert.equal(acceptedConfig.channels.prompt_spec_ack.source, "user");

  const mcpConfig = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  mcpConfig.canvas.generation_submit = "mcp";
  fs.writeFileSync(
    path.join(project, "00_producer/project.json"),
    JSON.stringify(mcpConfig, null, 2),
  );
  const blocked = await run(
    [path.join(scripts, "plan_channels.mjs"), "--project", project, "--json"],
    env,
  );
  assert.equal(blocked.status, 2);
  const blockedPlan = jsonOf(blocked);
  assert.equal(
    blockedPlan.video.models.some((item) => item.spec === "web-provider/web-video-1"),
    false,
  );
  assert.match(
    blockedPlan.blockers.join("\n"),
    /generation_submit=mcp/,
  );

  mcpConfig.generation_source = {
    id: "external-source",
    label: "外部生成源",
    provider: "external",
    web_url: "https://source.example.com",
    submit: "computer-use",
  };
  fs.writeFileSync(
    path.join(project, "00_producer/project.json"),
    JSON.stringify(mcpConfig, null, 2),
  );
  confirmProbes({
    project,
    media: "video",
    id: entry.id,
    fromUser: true,
    note: "用户确认生成源网页端模型与参考上限",
  });
  const sourcePlanResult = await run(
    [path.join(scripts, "plan_channels.mjs"), "--project", project, "--json"],
    env,
  );
  assert.equal(sourcePlanResult.status, 2, "从画布切换到外部生成源不能沿用原渠道确认");
  const sourcePlan = jsonOf(sourcePlanResult);
  assert.ok(sourcePlan.blockers.length);
  const sourceModel = sourcePlan.video.models.find(
    (item) => item.spec === "web-provider/web-video-1",
  );
  assert.ok(sourceModel, "生成源模型应和内置模型一起进入渠道清单");
  assert.equal(sourceModel.generation_submit, "computer-use");
  assert.equal(sourceModel.generation_source.id, "external-source");
  assert.equal(
    sourcePlan.cu_probe.generation_source.web_url,
    "https://source.example.com",
  );
  const sourceSelected = await run(
    [
      path.join(scripts, "plan_channels.mjs"),
      "--project",
      project,
      "--route",
      "A",
      "--from-user",
      "--image-model",
      "mock-provider/image-1",
      "--video-model",
      "web-provider/web-video-1",
      "--json",
    ],
    env,
  );
  assert.equal(sourceSelected.status, 0, sourceSelected.stderr);
  const sourceConfig = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  assert.equal(sourceConfig.channels.video_model, "web-provider/web-video-1");
  assert.equal(sourceConfig.channels.model_routes.video.submit, "computer-use");
  assert.equal(
    sourceConfig.channels.model_routes.video.generation_source.id,
    "external-source",
  );

  const duplicate = recordProbe({ project, media: "video", label: "同名外部模型", providerId: "mock-provider", modelId: "video-1",
    modes: ["singleImage", "text"], durationResolution: '[{"duration":[5],"resolution":["720P"]}]',
    evidence: "08_records/cu-model-probe/evidence/video-models.png" });
  confirmProbes({ project, media: "video", id: duplicate.id, fromUser: true, note: "同名不同生成源" });
  const duplicateArgs = [path.join(scripts, "plan_channels.mjs"), "--project", project, "--route", "A", "--from-user",
    "--image-model", "mock-provider/image-1", "--video-model", "mock-provider/video-1", "--accept-provisional-specs", "测试能力声明", "--json"];
  const ambiguous = await run(duplicateArgs, env);
  assert.equal(ambiguous.status, 2);
  assert.match(ambiguous.stderr, /--video-source/);
  for (const source of ["external-source", "canvas"]) {
    const selected = await run([...duplicateArgs, "--video-source", source], env);
    assert.equal(selected.status, 0, selected.stderr);
    const models = jsonOf(selected).video.models.filter(item => item.spec === "mock-provider/video-1");
    assert.equal(models.length, 2);
    assert.equal(models[0].source_id, source);
    const saved = JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json")));
    assert.equal(saved.channels.model_routes.video.submit, source === "canvas" ? "mcp" : "computer-use");
  }

  const appProbeProject = path.join(root, "app-probe-project");
  write("app-probe-project/00_producer/project.json", {
    title: "应用生成源模型探测",
    canvas: {
      provider: "cu-mock",
      workspace: "canvas",
      board: "board",
      generation_submit: "mcp",
      mcp: { url: `http://127.0.0.1:${port}/mcp` },
    },
    generation_source: {
      id: "app-source",
      label: "独立应用生成源",
      provider: "app-external",
      ui_target: "app",
      app: { id: "F:\\Apps\\Canvas.exe", window_title: "Canvas" },
      submit: "computer-use",
    },
  });
  const appLinks = probeLinksOf(appProbeProject, "video");
  assert.equal(appLinks.ui_target, "app");
  assert.equal(appLinks.generation_source.app.id, "F:\\Apps\\Canvas.exe");
  assert.equal(appLinks.generation_source.web_url, null);
  assert.equal(
    appLinks.problems.some((item) => item.includes("缺少 web_url")),
    false,
    "应用生成源不应被要求提供 web_url",
  );

  const wanSelected = await run(
    [
      path.join(scripts, "plan_channels.mjs"),
      "--project",
      project,
      "--route",
      "A",
      "--from-user",
      "--image-model",
      "mock-provider/image-1",
      "--video-model",
      "toonflow/wan-3.0",
      "--json",
    ],
    env,
  );
  assert.equal(wanSelected.status, 0, wanSelected.stderr);
  const wanConfig = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  assert.equal(wanConfig.channel_status, "partial");
  assert.ok(
    wanConfig.channels.prompt_spec_gaps.some(
      (item) =>
        item.spec === "toonflow/wan-3.0" &&
        item.route === "fl2va" &&
        item.code === "prompt-spec-renderer-missing",
    ),
    "Wan 缺 renderer 必须进入接受闸门",
  );

  const wanAccepted = await run(
    [
      path.join(scripts, "plan_channels.mjs"),
      "--project",
      project,
      "--route",
      "A",
      "--from-user",
      "--image-model",
      "mock-provider/image-1",
      "--video-model",
      "toonflow/wan-3.0",
      "--accept-provisional-specs",
      "用户接受 Wan 该线路先用通用模板",
      "--json",
    ],
    env,
  );
  assert.equal(wanAccepted.status, 0, wanAccepted.stderr);
  const wanAcceptedConfig = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  assert.equal(wanAcceptedConfig.channel_status, "confirmed");

  console.log("cu-model-probe-plan.test.mjs: ok");
} finally {
  await new Promise((resolve) => server.close(resolve));
  if (previousProviders === undefined) delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  else process.env.AI_FILM_CANVAS_PROVIDERS_FILE = previousProviders;
  fs.rmSync(root, { recursive: true, force: true });
}
