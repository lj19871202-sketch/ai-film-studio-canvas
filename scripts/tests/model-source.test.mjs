import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-model-source-"));
const codexHome = path.join(root, "codex-home");
const project = path.join(root, "project");
fs.mkdirSync(codexHome, { recursive: true });
fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(project, "00_producer/project.json"), JSON.stringify({ title: "测试" }));

const tools = ["list_models", "prepare_creation", "get_task_status"];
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
      result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-model", version: "1" } },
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
  if (message.method === "tools/call") {
    const name = message.params.name;
    const args = message.params.arguments || {};
    const data = name === "list_models"
      ? { models: [{ capability: "image", model: "image-1", name: "Image" }] }
      : name === "prepare_creation"
        ? { path: "/drafts/1", mode: args.mode }
        : { id: args.id, status: "pending" };
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: JSON.stringify(data) }] },
    }));
    return;
  }
  response.writeHead(400).end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
fs.writeFileSync(
  path.join(codexHome, "config.toml"),
  `[mcp_servers.mock-model]
url = "http://127.0.0.1:${port}/mcp"
http_headers = { "Authorization" = "Bearer model-token" }
`,
);

function run(extra) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(scripts, "model_source.mjs"), "--project", project, ...extra], {
      cwd: scripts,
      windowsHide: true,
      env: { ...process.env, CODEX_HOME: codexHome },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

try {
  const set = await run(["--set-server", "mock-model"]);
  assert.equal(set.status, 0, set.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"));
  assert.equal(config.model_source.server, "mock-model");
  assert.equal(config.model_source.url, undefined);
  assert.equal(JSON.stringify(config).includes("model-token"), false);

  const listed = await run(["--list", "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).models[0].model, "image-1");

  const prepared = await run(["--prepare", "--mode", "image", "--prompt", "测试提示词"]);
  assert.equal(prepared.status, 0, prepared.stderr);
  const drafts = JSON.parse(fs.readFileSync(path.join(project, "00_producer/model-drafts.json"), "utf8"));
  assert.equal(drafts[0].server, "mock-model");
  assert.equal(drafts[0].prompt, "测试提示词");

  const status = await run(["--status", "task-1", "--json"]);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).status, "pending");
  console.log("model-source：set-server、模型清单、草稿准备与任务状态均通过");
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
