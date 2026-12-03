import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient as createToonflowClient } from "./toonflow-mcp.mjs";
import {
  canvasConfigOf,
  MEDIA_NODE_TOOLS,
  mcpTokenOf,
  providerNodeToolName,
  providerToolName,
  REQUIRED_CANVAS_TOOLS,
  REQUIRED_NODE_TOOLS,
  sanitizeMcpConfig,
} from "./canvas-provider.mjs";

const DEFAULT_TIMEOUT = Number(process.env.AI_FILM_CANVAS_MCP_TIMEOUT_MS || 120000);

function compactError(value, limit = 500) {
  const message = typeof value === "string" ? value : JSON.stringify(value);
  const text = String(message || "未知错误").replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=]+/g, "[媒体数据已省略]");
  return text.length > limit ? `${text.slice(0, limit)}…[响应已截断]` : text;
}

function parseMessages(text) {
  const messages = [];
  for (const block of String(text || "").split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // 心跳或非 JSON 事件忽略。
    }
  }
  if (messages.length === 0) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") messages.push(parsed);
    } catch {}
  }
  return messages;
}

class HttpClient {
  constructor({ url, token, headers = {}, label }) {
    if (!url) throw new Error(`${label} 未配置 MCP URL；请在 project.json 的 canvas.mcp 中填写 server（Codex MCP 服务名）或 url。`);
    this.url = url;
    this.label = label;
    this.sessionId = null;
    this.seq = 0;
    this.headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    };
  }

  async request(method, params, timeoutMs = DEFAULT_TIMEOUT) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = { ...this.headers };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: ++this.seq, method, params }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error(`${this.label} MCP ${method} 返回 HTTP ${response.status}`);
        error.httpStatus = response.status;
        throw error;
      }
      const sid = response.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
      const messages = parseMessages(await response.text());
      const message = messages.find((item) => item.id === this.seq) || messages[0];
      if (!message) throw new Error(`${this.label} MCP ${method} 无响应内容`);
      if (message.error) throw new Error(compactError(message.error.message || message.error));
      return message.result;
    } catch (error) {
      if (error.name === "AbortError") {
        const tool = method === "tools/call" ? params?.name : method;
        throw new Error(`${this.label} MCP ${tool} 超过 ${Math.round(timeoutMs / 1000)}s 未返回。`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async close() {}

  async notify(method, params) {
    const headers = { ...this.headers };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    try {
      await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      });
    } catch {
      // 初始化通知是 fire-and-forget，不阻断主流程。
    }
  }
}

class StdioClient {
  constructor({ command, args = [], cwd, env = {}, label }) {
    if (!command) throw new Error(`${label} 未配置 MCP 启动命令；请在 project.json 的 canvas.mcp 中填写 server（Codex MCP 服务名）或 command。`);
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.label = label;
    this.child = null;
    this.seq = 0;
    this.pending = new Map();
    this.buffer = "";
    this.stderr = "";
  }

  async start() {
    if (this.child) return;
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-4000);
    });
    this.child.on("error", (error) => this.failAll(error));
    this.child.on("close", (code) => {
      this.failAll(new Error(`${this.label} MCP 进程已退出（退出码 ${code}）：${this.stderr.slice(-800)}`));
    });
  }

  onStdout(chunk) {
    this.buffer += chunk;
    let boundary;
    while ((boundary = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, boundary).trim();
      this.buffer = this.buffer.slice(boundary + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const item = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(item.timer);
        if (message.error) item.reject(new Error(compactError(message.error.message || message.error)));
        else item.resolve(message.result);
      }
    }
  }

  failAll(error) {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    this.pending.clear();
  }

  async request(method, params, timeoutMs = DEFAULT_TIMEOUT) {
    await this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.label} MCP ${method} 超过 ${Math.round(timeoutMs / 1000)}s 未返回。`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method, params) {
    this.child?.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async close() {
    if (!this.child) return;
    this.failAll(new Error(`${this.label} MCP 已关闭`));
    this.child.kill();
    this.child = null;
  }
}

export class GenericMcpCanvas {
  constructor({ project, config, standalone = false }) {
    this.project = project;
    this.config = config;
    this.label = config.label || config.provider;
    this.standalone = standalone;
    this.connected = false;
    this.lastDirectory = null;
    const mcp = config.mcp || {};
    const transport = String(mcp.transport || (mcp.command ? "stdio" : "http"));
    const stdioAllowed =
      mcp.allowCommand === true || String(process.env.AI_FILM_CANVAS_ALLOW_STDIO || "") === "1";
    if (transport === "stdio" && !stdioAllowed) {
      throw new Error(
        `画布 ${this.label} 配置了 stdio 启动命令，但未显式授权。` +
          "确认该命令来自可信画布后，在 canvas.mcp 中加 \"allowCommand\": true，" +
          "或设置 AI_FILM_CANVAS_ALLOW_STDIO=1。",
      );
    }
    this.transport =
      transport === "stdio"
        ? new StdioClient({
            command: mcp.command,
            args: mcp.args || [],
            cwd: mcp.cwd ? path.resolve(project || process.cwd(), mcp.cwd) : project || process.cwd(),
            env: mcp.env || {},
            label: this.label,
          })
        : new HttpClient({
            url: mcp.url || process.env.AI_FILM_CANVAS_MCP_URL,
            token: mcpTokenOf(mcp) || process.env.AI_FILM_CANVAS_MCP_TOKEN,
            headers: mcp.headers || {},
            label: this.label,
          });
  }

  async connect() {
    if (this.connected) return this;
    await this.transport.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "ai-film-studio-canvas", version: "1.0.0" },
    });
    if (this.transport.notify) this.transport.notify("notifications/initialized");
    this.connected = true;
    return this;
  }

  payloadOf(args, target) {
    if (this.config.envelope === "toonflow") {
      return {
        ...(target ? { target } : {}),
        ...(args !== undefined ? { args } : {}),
      };
    }
    const merged = { ...(args || {}) };
    if (this.config.targetMode === "flat" && target) Object.assign(merged, target);
    return merged;
  }

  async invoke(toolName, payload, timeoutMs) {
    await this.connect();
    const result = await this.transport.request(
      "tools/call",
      { name: toolName, arguments: payload },
      timeoutMs || DEFAULT_TIMEOUT,
    );
    const text = result?.content?.[0]?.text ?? "";
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (result?.isError) throw new Error(`${toolName}: ${compactError(data)}`);
    return data;
  }

  async listTools(timeoutMs) {
    await this.connect();
    const result = await this.transport.request("tools/list", {}, timeoutMs || DEFAULT_TIMEOUT);
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async call(name, args, target = null, timeoutMs) {
    if (name === "nodeTools" && this.config.nodeToolMode === "tool") {
      const tool = providerNodeToolName(this.config, args?.name);
      const payload = { ...(target || {}), nodeId: args?.nodeId, ...(args?.args || {}) };
      return this.invoke(tool, payload, timeoutMs);
    }
    const tool = providerToolName(this.config, name);
    const nextArgs =
      name === "nodeTools" && args
        ? { ...args, name: providerNodeToolName(this.config, args.name) }
        : args;
    return this.invoke(tool, this.payloadOf(nextArgs, target), timeoutMs);
  }

  async state() {
    if (this.config.tools?.getAppState) {
      return this.call("getAppState", undefined, null);
    }
    return {
      connections: [
        {
          id: "mcp",
          state: {
            ...(this.lastDirectory ? { directory: this.lastDirectory } : {}),
            ...(this.config.mcp?.canvasId ? { canvasId: this.config.mcp.canvasId } : {}),
          },
        },
      ],
    };
  }

  async diagnose({ waitMs = 3000 } = {}) {
    try {
      await this.connect();
      if (this.config.tools?.getAppState) {
        const state = await this.state();
        const ready = (state?.connections || []).find((item) => item?.state?.directory);
        if (ready) {
          return { status: "ready", provider: this.config.provider, state, connection: ready.state, connectionId: ready.id };
        }
        return { status: "at-home", provider: this.config.provider, state };
      }
      const safeMcp = sanitizeMcpConfig(this.config.mcp || {}).mcp;
      return { status: "ready", provider: this.config.provider, endpoint: safeMcp.url || safeMcp.command };
    } catch (error) {
      return { status: "unreachable", provider: this.config.provider, error: error.message, httpStatus: error.httpStatus };
    }
  }

  async openProject(directory) {
    const absolute = path.resolve(directory);
    fs.mkdirSync(absolute, { recursive: true });
    this.lastDirectory = absolute;
    if (this.config.tools?.openProject) {
      await this.call("openProject", { directory: absolute }, null, 30000);
    }
    return {
      connectionId: "mcp",
      directory: absolute,
      ...(this.config.mcp?.canvasId ? { canvasId: this.config.mcp.canvasId } : {}),
    };
  }

  async ensureProject(directory, { waitMs = 15000 } = {}) {
    const absolute = path.resolve(directory);
    fs.mkdirSync(absolute, { recursive: true });
    this.lastDirectory = absolute;
    if (this.config.requiresProjectOpen) return this.openProject(absolute);
    try {
      await this.connect();
    } catch (error) {
      throw new Error(`${this.label} 画布 MCP 未就绪：${error.message}`);
    }
    return {
      connectionId: "mcp",
      directory: absolute,
      ...(this.config.mcp?.canvasId ? { canvasId: this.config.mcp.canvasId } : {}),
    };
  }

  async currentTarget(directory = null) {
    if (directory) return this.ensureProject(directory);
    if (this.lastDirectory) return this.ensureProject(this.lastDirectory);
    return { connectionId: "mcp" };
  }

  ensureWindowReady() {}

  async close() {
    await this.transport.close();
  }
}

export function createCanvasClient({ project = null, standalone = false } = {}) {
  const config = canvasConfigOf(project);
  if (config.provider === "toonflow") {
    return createToonflowClient({
      standalone,
      ...(config.mcp?.url ? { url: config.mcp.url } : {}),
      ...(mcpTokenOf(config.mcp || {}) ? { token: mcpTokenOf(config.mcp || {}) } : {}),
    });
  }
  if (process.env.AI_FILM_CANVAS_SHARED === "1" && !standalone) {
    // 共享会话由父进程的 CanvasRuntime 统一持有；子进程复用父进程的
    // 画布客户端，不另起一个与父进程无关的 MCP 连接。
    return createToonflowClient();
  }
  return new GenericMcpCanvas({ project, config, standalone });
}

const contractCache = new Map();

export function classifyCanvasTools(tools = [], canvasConfig = {}) {
  const names = new Set(tools.map((item) => item.name));
  const required = REQUIRED_CANVAS_TOOLS.map((name) => providerToolName(canvasConfig, name));
  if (canvasConfig.nodeToolMode === "tool") {
    required.push(...REQUIRED_NODE_TOOLS.map((name) => providerNodeToolName(canvasConfig, name)));
  }
  const missing = required.filter((name) => !names.has(name));
  const declared = String(canvasConfig.generationSubmit || canvasConfig.generation_submit || "").trim();
  let generation = "unknown";
  let generationMissing = [];
  if (declared === "computer-use") {
    generation = "ui";
  } else if (canvasConfig.nodeToolMode === "tool") {
    generationMissing = MEDIA_NODE_TOOLS.map((name) => providerNodeToolName(canvasConfig, name))
      .filter((name) => !names.has(name));
    generation = generationMissing.length ? "ui" : "mcp";
  } else if (declared === "mcp") {
    generation = "mcp";
  }
  const generationInfo = {
    generation,
    generationMissing,
    generationSubmit: declared || (generation === "ui" ? "computer-use" : generation === "mcp" ? "mcp" : "unknown"),
  };
  if (!missing.length) return { role: "full", missing: [], tools: [...names], ...generationInfo };
  if (names.has("list_models") && names.has("prepare_creation")) {
    return { role: "draft", missing, tools: [...names], ...generationInfo };
  }
  if (names.has("list_models")) return { role: "catalog", missing, tools: [...names], ...generationInfo };
  return { role: "limited", missing, tools: [...names], ...generationInfo };
}

export async function probeCanvasContract(canvasConfig) {
  if (!canvasConfig || canvasConfig.provider === "toonflow") {
    return { role: "full", missing: [], builtin: true, generation: "mcp", generationMissing: [], generationSubmit: "mcp" };
  }
  const mcp = canvasConfig.mcp || {};
  if (!mcp.url && !mcp.command) {
    return {
      role: "unconfigured",
      missing: REQUIRED_CANVAS_TOOLS.map((name) => providerToolName(canvasConfig, name)),
      generation: "unknown",
      generationMissing: [],
      generationSubmit: "unknown",
      error: "未配置 MCP 地址或启动命令",
    };
  }
  const key = JSON.stringify({
    provider: canvasConfig.provider,
    url: mcp.url || null,
    command: mcp.command || null,
    args: mcp.args || null,
    tools: canvasConfig.tools || null,
    nodeToolMode: canvasConfig.nodeToolMode || null,
    generationSubmit: canvasConfig.generationSubmit || null,
  });
  if (contractCache.has(key)) return contractCache.get(key);
  const client = new GenericMcpCanvas({
    project: null,
    config: {
      ...canvasConfig,
      mcp,
      tools: canvasConfig.tools || {},
      nodeTools: canvasConfig.nodeTools || {},
    },
    standalone: true,
  });
  try {
    const tools = await client.listTools();
    const result = classifyCanvasTools(tools, canvasConfig);
    contractCache.set(key, result);
    return result;
  } catch (error) {
    return { role: "unreachable", missing: [], generation: "unknown", generationMissing: [], generationSubmit: "unknown", error: error.message };
  } finally {
    await client.close();
  }
}
