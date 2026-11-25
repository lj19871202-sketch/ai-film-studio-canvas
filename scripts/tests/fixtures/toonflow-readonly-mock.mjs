import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const workspace = path.resolve(process.argv[2]);
const logFile = process.argv[3];
const calls = [];
let nodeSequence = 0;
const createdNodes = [];
const deletedNodes = [];
let logDirty = false;
const canvasId = "canvas-readonly";

function flushLog() {
  if (!logDirty) return;
  fs.writeFileSync(logFile, JSON.stringify({ calls, createdNodes, deletedNodes }));
  logDirty = false;
}
setInterval(flushLog, 20).unref();

const models = (type) => [{
  type,
  providerId: "mock",
  modelId: `${type}-model`,
  label: `Mock ${type}`,
  mode: type === "image" ? ["text", "multiReference:9"] : ["imageReference:9"],
  imageSizes: type === "image" ? ["2K"] : [],
  imageRatios: type === "image" ? ["9:16"] : [],
  durationResolutionMap: type === "video" ? [{ duration: [4, 8], resolution: ["720p"] }] : [],
  supportsPrice: false,
}];

const server = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    const payload = body ? JSON.parse(body) : {};
    if (payload.method === "notifications/initialized") {
      response.writeHead(204).end();
      return;
    }
    let result = {};
    if (payload.method === "initialize") {
      response.setHeader("Mcp-Session-Id", "readonly-session");
      result = { protocolVersion: "2024-11-05", capabilities: {} };
    } else if (payload.method === "tools/call") {
      const name = payload.params.name;
      const args = payload.params.arguments?.args || {};
      calls.push(name);
      logDirty = true;
      if (name === "getAppState") {
        result = { connections: [{ id: "mock-connection", state: { directory: workspace, canvasId } }] };
      } else if (name === "getCanvas") {
        result = {
          canvases: [{ id: canvasId, name: "ai-film-studio-canvas" }],
          availableNodeTypes: [
            { type: "mock/image", label: "图片生成" },
            { type: "mock/video", label: "视频生成" },
            { type: "mock/picture", label: "图片" },
          ],
        };
      } else if (name === "findCanvasNodes") {
        result = { nodes: [] };
      } else if (name === "addNode") {
        const id = `probe-${++nodeSequence}`;
        createdNodes.push(id);
        result = { node: { id } };
      } else if (name === "nodeTools") {
        result = { models: models(String(args.nodeId).endsWith("1") ? "image" : "video") };
      } else if (name === "getSettings") {
        result = { mediaProviderConfigs: { mock: { apiKey: "not-a-real-key" } } };
      } else if (name === "deleteNodes") {
        deletedNodes.push(...args.nodeIds);
        logDirty = true;
        result = { deleted: args.nodeIds.length };
      } else {
        result = { error: `未模拟的 MCP 工具：${name}` };
      }
    }
    if (payload.method === "tools/call") {
      const name = payload.params.name;
      const args = payload.params.arguments?.args || {};
      fs.writeFileSync(logFile, JSON.stringify({ calls, createdNodes, deletedNodes, last: { name, args } }));
      result = { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    response.setHeader("Content-Type", "text/event-stream");
    response.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: payload.id, result })}\n\n`);
  });
});

server.listen(0, "127.0.0.1", () => {
  console.log(String(server.address().port));
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
