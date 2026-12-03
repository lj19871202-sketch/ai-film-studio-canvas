import fs from "node:fs";
import path from "node:path";
import { codexMcpServerConfig, readCodexMcpServer } from "./codex-mcp-config.mjs";
import { readProjectJson } from "./canvas-provider.mjs";
import { GenericMcpCanvas } from "./canvas-mcp.mjs";

export function modelSourceOf(project, override = "") {
  const config = readProjectJson(project) || {};
  const source = config.model_source || {};
  return {
    server: String(override || source.server || "").trim(),
    mode: String(source.mode || "draft").trim(),
    allowCommand: source.allowCommand === true,
  };
}

function clientForServer(serverName, allowCommand = false) {
  const server = readCodexMcpServer(serverName);
  if (!server) {
    throw new Error(`Codex 配置中找不到 MCP 服务 "${serverName}"。`);
  }
  const mcp = codexMcpServerConfig(server);
  if (mcp.command && !allowCommand && String(process.env.AI_FILM_CANVAS_ALLOW_STDIO || "") !== "1") {
    throw new Error(
      `模型源 "${serverName}" 使用 stdio 启动命令。确认来源可信后，在 project.json 的 model_source 中加 "allowCommand": true。`,
    );
  }
  return new GenericMcpCanvas({
    project: null,
    config: {
      provider: serverName,
      label: serverName,
      mcp,
      tools: {},
      nodeTools: {},
      nodeToolMode: "subcommand",
      envelope: "direct",
      targetMode: "flat",
    },
    standalone: true,
  });
}

export function modelSourceClient(project, override = "") {
  const source = modelSourceOf(project, override);
  if (!source.server) {
    throw new Error("没有配置 model_source.server；先运行 model_source.mjs --set-server <Codex MCP 服务名>。");
  }
  return clientForServer(source.server, source.allowCommand);
}

async function withModelSource(project, override, action) {
  const client = modelSourceClient(project, override);
  try {
    await client.connect();
    return await action(client);
  } finally {
    await client.close();
  }
}

export async function listModelSourceModels(project, override = "") {
  return withModelSource(project, override, async (client) => {
    const tools = await client.listTools();
    if (!tools.some((item) => item.name === "list_models")) {
      throw new Error(`模型源 "${modelSourceOf(project, override).server}" 没有 list_models 工具。`);
    }
    const result = await client.call("list_models", {}, null);
    return {
      server: modelSourceOf(project, override).server,
      models: Array.isArray(result?.models) ? result.models : [],
    };
  });
}

export async function prepareModelDraft(project, { mode, prompt, override = "" }) {
  return withModelSource(project, override, async (client) => {
    const tools = await client.listTools();
    if (!tools.some((item) => item.name === "prepare_creation")) {
      throw new Error(`模型源 "${modelSourceOf(project, override).server}" 没有 prepare_creation 工具。`);
    }
    const result = await client.call("prepare_creation", { mode, prompt }, null);
    const file = path.join(project, "00_producer/model-drafts.json");
    const records = Array.isArray(readJson(file)) ? readJson(file) : [];
    records.push({
      version: 1,
      server: modelSourceOf(project, override).server,
      mode,
      prompt,
      result,
      created_at: new Date().toISOString(),
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`, "utf8");
    return { server: modelSourceOf(project, override).server, mode, result, record: "00_producer/model-drafts.json" };
  });
}

export async function modelTaskStatus(project, id, override = "") {
  return withModelSource(project, override, async (client) => {
    const tools = await client.listTools();
    if (!tools.some((item) => item.name === "get_task_status")) {
      throw new Error(`模型源 "${modelSourceOf(project, override).server}" 没有 get_task_status 工具。`);
    }
    return client.call("get_task_status", { id: String(id) }, null);
  });
}

export async function setModelSource(project, serverName, { allowCommand = false } = {}) {
  const server = String(serverName || "").trim();
  if (!server) throw new Error("--set-server 需要 Codex MCP 服务名。");
  const client = clientForServer(server, allowCommand);
  try {
    const tools = await client.listTools();
    if (!tools.some((item) => item.name === "list_models")) {
      throw new Error(`MCP 服务 "${server}" 没有 list_models 工具，不能作为模型源。`);
    }
  } finally {
    await client.close();
  }
  const file = path.join(project, "00_producer/project.json");
  const config = readJson(file);
  if (!config) throw new Error(`找不到项目配置：${file}`);
  config.model_source = {
    ...(config.model_source || {}),
    server,
    mode: "draft",
    ...(allowCommand ? { allowCommand: true } : {}),
  };
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return { server, record: "00_producer/project.json" };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}
