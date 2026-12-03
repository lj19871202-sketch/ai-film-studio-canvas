import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { canvasConfigOf } from "../lib/canvas-provider.mjs";
import { classifyCanvasTools, probeCanvasContract } from "../lib/canvas-mcp.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-contract-"));
const previousProviders = process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");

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
const draftTools = ["list_models", "prepare_creation", "get_task_status", "list_canvases"];

function startServer(tools) {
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
        result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } },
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
    response.writeHead(400).end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function projectWith(server, port) {
  const project = path.join(root, server);
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "00_producer/project.json"),
    JSON.stringify({
      canvas: {
        provider: server,
        workspace: "canvas",
        board: "board",
        mcp: { transport: "http", url: `http://127.0.0.1:${port}/mcp` },
      },
    }),
  );
  return project;
}

const fullServer = await startServer(fullTools);
const draftServer = await startServer(draftTools);
try {
  const fullProject = projectWith("full-canvas", fullServer.address().port);
  const full = await probeCanvasContract(canvasConfigOf(fullProject));
  assert.equal(full.role, "full");

  const draftProject = projectWith("draft-canvas", draftServer.address().port);
  const draft = await probeCanvasContract(canvasConfigOf(draftProject));
  assert.equal(draft.role, "draft");
  assert.ok(draft.missing.includes("getCanvas"));

  assert.equal(classifyCanvasTools(fullTools.map((name) => ({ name }))).role, "full");
  assert.equal(classifyCanvasTools(draftTools.map((name) => ({ name }))).role, "draft");
  assert.equal(
    classifyCanvasTools([{ name: "list_models" }]).role,
    "catalog",
  );
  const nodeTools = ["node:setText", "node:getConfig", "node:setConfig", "node:setPrompt"];
  const toolMode = { nodeToolMode: "tool" };
  assert.equal(
    classifyCanvasTools([...fullTools, ...nodeTools, "node:generateImage", "node:generateVideo"].map((name) => ({ name })), toolMode).generation,
    "mcp",
  );
  assert.equal(
    classifyCanvasTools([...fullTools, ...nodeTools].map((name) => ({ name })), toolMode).generation,
    "ui",
  );
  assert.equal(
    classifyCanvasTools(fullTools.map((name) => ({ name })), { generationSubmit: "computer-use" }).generation,
    "ui",
  );
  console.log("canvas-contract：完整画布、草稿模型源与能力分类均通过");
} finally {
  fullServer.close();
  draftServer.close();
  if (previousProviders === undefined) delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  else process.env.AI_FILM_CANVAS_PROVIDERS_FILE = previousProviders;
  fs.rmSync(root, { recursive: true, force: true });
}
