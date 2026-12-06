import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canvasConfigOf, usesComputerUseGeneration } from "../lib/canvas-provider.mjs";
import { createCanvasClient, GenericMcpCanvas } from "../lib/canvas-mcp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-provider-"));
const calls = [];
const server = http.createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const message = JSON.parse(body);
  if (message.method === "notifications/initialized") {
    response.writeHead(202).end();
    return;
  }
  if (message.method === "initialize") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "canvas-mock", version: "1.0.0" },
      },
    }));
    return;
  }
  if (message.method === "tools/call") {
    calls.push({ name: message.params.name, args: message.params.arguments });
    const name = message.params.name;
    const result = name === "canvas.list"
      ? { canvases: [{ id: "board-1", name: "ai-film-studio-canvas" }] }
      : name === "canvas.nodes"
      ? { nodes: [{ id: "n1", label: "STORY", type: "text" }], hasMore: false }
      : { ok: true, tool: name, args: message.params.arguments };
    response.setHeader("content-type", "application/json");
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
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(root, "00_producer/project.json"), JSON.stringify({
    canvas: {
      provider: "mock-canvas",
      workspace: "canvas",
      board: "ai-film-studio-canvas",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
      tools: {
        getCanvas: "canvas.list",
        findCanvasNodes: "canvas.nodes",
        addNode: "canvas.add",
        nodeTools: "canvas.node",
      },
    },
  }, null, 2));

  const config = canvasConfigOf(root);
  assert.equal(config.provider, "mock-canvas");
  assert.equal(config.board, "ai-film-studio-canvas");
  assert.equal(config.generationSubmit, "mcp");
  fs.writeFileSync(path.join(root, "00_producer/project.json"), JSON.stringify({
    canvas: {
      provider: "mock-canvas",
      workspace: "canvas",
      board: "ai-film-studio-canvas",
      generation_submit: "mcp",
      mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
      tools: {
        getCanvas: "canvas.list",
        findCanvasNodes: "canvas.nodes",
        addNode: "canvas.add",
        nodeTools: "canvas.node",
      },
    },
    channels: {
      model_routes: {
        image: { spec: "local/image", submit: "mcp" },
        video: { spec: "web/video", submit: "computer-use" },
      },
    },
    generation_source: {
      id: "web-video",
      provider: "external",
      web_url: "https://example.com",
      submit: "computer-use",
    },
  }, null, 2));
  assert.equal(
    usesComputerUseGeneration(root, "image"),
    false,
    "图片渠道显式 mcp 时，外部视频网页源不能把首帧切到 Computer Use",
  );
  assert.equal(
    usesComputerUseGeneration(root, "video"),
    true,
    "视频渠道显式 computer-use 时应继续使用界面提交",
  );
  const client = createCanvasClient({ project: root });
  assert.ok(client instanceof GenericMcpCanvas);
  const target = await client.ensureProject(path.join(root, "canvas"));
  const canvases = await client.call("getCanvas", { include: ["canvases"], limit: 100 }, target);
  assert.equal(canvases.canvases[0].name, "ai-film-studio-canvas");
  await client.call("addNode", { type: "text", position: { x: 0, y: 0 }, label: "STORY" }, target);
  await client.call("nodeTools", { nodeId: "n1", name: "node:setText", args: { text: "你好" } }, target);
  assert.deepEqual(calls.map((item) => item.name), ["canvas.list", "canvas.add", "canvas.node"]);
  assert.equal(calls[1].args.canvasId, undefined);
  assert.equal(calls[2].args.name, "node:setText");
  assert.equal(calls[2].args.args.text, "你好");

  const stdioProject = path.join(root, "stdio-project");
  fs.mkdirSync(path.join(stdioProject, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(stdioProject, "00_producer/project.json"), JSON.stringify({
    canvas: {
      provider: "stdio-canvas",
      workspace: "canvas",
      board: "ai-film-studio-canvas",
      mcp: {
        transport: "stdio",
        allowCommand: true,
        command: process.execPath,
        args: [path.join(here, "fixtures/mcp-stdio-canvas.mjs")],
      },
      tools: {
        getCanvas: "canvas.list",
        findCanvasNodes: "canvas.nodes",
        addNode: "canvas.add",
        nodeTools: "canvas.node",
      },
    },
  }, null, 2));
  const stdioClient = createCanvasClient({ project: stdioProject });
  const stdioTarget = await stdioClient.ensureProject(path.join(stdioProject, "canvas"));
  const stdioCanvases = await stdioClient.call("getCanvas", { include: ["canvases"] }, stdioTarget);
  assert.equal(stdioCanvases.canvases[0].id, "board-1");
  await stdioClient.close();

  const blockedProject = path.join(root, "stdio-blocked");
  fs.mkdirSync(path.join(blockedProject, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(blockedProject, "00_producer/project.json"), JSON.stringify({
    canvas: {
      provider: "stdio-canvas",
      workspace: "canvas",
      board: "ai-film-studio-canvas",
      mcp: {
        transport: "stdio",
        command: process.execPath,
        args: [path.join(here, "fixtures/mcp-stdio-canvas.mjs")],
      },
    },
  }, null, 2));
  assert.throws(
    () => createCanvasClient({ project: blockedProject }),
    /未显式授权|allowCommand/,
    "未显式授权的 stdio 命令必须被拒绝",
  );

  await client.close();
  console.log("canvas-provider：HTTP/stdio MCP 适配、工具映射、stdio 授权与参数直传均通过");
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
