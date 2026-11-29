import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

function compactError(value, limit = 500) {
  const message = typeof value === "string" ? value : JSON.stringify(value);
  const text = String(message || "未知错误").replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=]+/g, "[媒体数据已省略]");
  return text.length > limit ? `${text.slice(0, limit)}…[响应已截断]` : text;
}
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { toonflowDataRoots } from "./ffmpeg.mjs";

const DEFAULT_URL = "http://127.0.0.1:10590/mcp";
const DEFAULT_TIMEOUT = Number(process.env.TOONFLOW_MCP_TIMEOUT_MS || 120000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sameDirectory(left, right) {
  if (!left || !right) return false;
  const normalize = (value) =>
    path.resolve(String(value)).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  try {
    return normalize(left) === normalize(right);
  } catch {
    return String(left).replace(/\\/g, "/").toLowerCase() ===
      String(right).replace(/\\/g, "/").toLowerCase();
  }
}

function targetOf(connection) {
  return {
    connectionId: connection.id,
    ...(connection.state?.directory ? { directory: connection.state.directory } : {}),
    ...(connection.state?.canvasId ? { canvasId: connection.state.canvasId } : {}),
  };
}

function readyConnection(state, directory = null) {
  const ready = (state?.connections || []).filter(
    (connection) => connection?.state?.directory && connection?.state?.canvasId,
  );
  return directory
    ? ready.find((connection) => sameDirectory(connection.state.directory, directory)) || null
    : ready[0] || null;
}

function projectsOf(state) {
  const seen = new Set();
  const projects = [];
  for (const connection of state?.connections || []) {
    for (const project of connection?.state?.projectList || []) {
      const key = String(project?.directory || "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      projects.push(project);
    }
  }
  return projects;
}

function directoryExists(directory) {
  try {
    return Boolean(directory) && fs.existsSync(directory) && fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function tcpCheck(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function inspectToonflowWindow(port, { restore = false } = {}) {
  if (process.platform !== "win32") return { checked: false, found: false };
  const scriptFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "toonflow-window.ps1");
  const scriptArgs = [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    scriptFile,
    "-Port",
    String(port),
  ];
  if (restore) scriptArgs.push("-Restore");
  const result = spawnSync(
    "powershell.exe",
    scriptArgs,
    { encoding: "utf8", timeout: 20000, windowsHide: true },
  );
  if (result.error) {
    return { checked: true, found: false, error: result.error.message };
  }
  const line = String(result.stdout || "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .pop();
  if (!line) {
    return { checked: true, found: false, error: String(result.stderr || "").trim() || "窗口检测无输出" };
  }
  try {
    return JSON.parse(line);
  } catch {
    return { checked: true, found: false, error: line };
  }
}

function readConfig() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const file = path.join(home, "config.toml");
  let url = process.env.TOONFLOW_MCP_URL || DEFAULT_URL;
  let token = process.env.TOONFLOW_MCP_TOKEN || "";
  if (!process.env.TOONFLOW_MCP_URL) {
    for (const root of toonflowDataRoots()) {
      if (!fs.existsSync(root)) continue;
      const candidates = fs.readdirSync(root).filter((name) => /^mcpRuntime\d+\.json$/i.test(name));
      for (const name of candidates) {
        try {
          const runtime = JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
          const port = new URL(runtime.url).port;
          if (runtime.url && net.isIPv4(new URL(runtime.url).hostname) && port) {
            const listening = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `if (Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`], { windowsHide: true, timeout: 3000 });
            if (listening.status === 0) {
              url = runtime.url;
              if (!process.env.TOONFLOW_MCP_TOKEN && runtime.token) token = runtime.token;
              return { url, token };
            }
          }
        } catch {}
      }
    }
  }
  if (!fs.existsSync(file)) return { url, token };
  const text = fs.readFileSync(file, "utf8");
  const block = text
    .split(/^\[/m)
    .find((section) => section.startsWith("mcp_servers.toonflow]"));
  if (!block) return { url, token };
  const urlMatch = block.match(/^\s*url\s*=\s*"([^"]+)"/m);
  const tokenMatch = block.match(/Authorization"?\s*=\s*"Bearer\s+([^"]+)"/);
  if (urlMatch && !process.env.TOONFLOW_MCP_URL) url = urlMatch[1];
  if (tokenMatch && !process.env.TOONFLOW_MCP_TOKEN) token = tokenMatch[1];
  return { url, token };
}

function parseSse(text) {
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // 非 JSON 事件（心跳等）忽略
    }
  }
  return messages;
}

export class ToonflowMcp {
  constructor({ url, token } = {}) {
    const fromConfig = readConfig();
    this.url = url || fromConfig.url;
    this.token = token || fromConfig.token;
    this.sessionId = null;
    this.seq = 0;
    this.windowReadyAt = 0;
    this.headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };
  }

  async rpc(method, params, timeoutMs = DEFAULT_TIMEOUT) {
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
        const error = new Error(`Toonflow MCP ${method} 返回 HTTP ${response.status}`);
        error.httpStatus = response.status;
        throw error;
      }
      const sid = response.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
      const messages = parseSse(await response.text());
      const message = messages.find((item) => item.id === this.seq) || messages[0];
      if (!message) throw new Error(`Toonflow MCP ${method} 无响应内容`);
      if (message.error) throw new Error(compactError(message.error.message || message.error));
      return message.result;
    } catch (error) {
      if (error.name === "AbortError") {
        const label = method === "tools/call" ? params?.name : method;
        throw new Error(
          `Toonflow MCP ${label} 超过 ${Math.round(timeoutMs / 1000)}s 未返回。` +
            `画布类调用依赖 Toonflow 渲染进程，窗口最小化或隐藏时会挂起；` +
            `请把 Toonflow 窗口恢复为前台后重跑。`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async connect() {
    // 同一会话重复 initialize 会被服务端判定为 400；已有 session 直接复用。
    if (this.sessionId) return this;
    await this.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "ai-film-studio-bridge", version: "1.0.0" },
    });
    const headers = { ...this.headers, "Mcp-Session-Id": this.sessionId };
    // 初始化通知是 fire-and-forget；Toonflow 窗口忙时这个 HTTP 请求可能长期
    // 不返回，不能让它把整个画布流水线无限挂住。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        signal: controller.signal,
      }).then((response) => response.text());
    } catch (error) {
      if (error.name !== "AbortError") throw error;
    } finally {
      clearTimeout(timer);
    }
    return this;
  }

  async call(name, args, target = null, timeoutMs) {
    const payload = {};
    if (target) payload.target = target;
    if (args !== undefined) payload.args = args;
    // Toonflow 画布是单控制器：同一条命令还没结束时再发一条，服务端会回
    // “正在执行另一条控制命令”。这是可恢复的忙态，不是连接损坏，
    // 不应立刻让整条流水线失败。只对这类错误做短重试。
    const isBusy = (message) =>
      /正在执行另一条控制命令|another control command/i.test(message || "");
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await this.rpc(
          "tools/call",
          { name, arguments: payload },
          timeoutMs,
        );
        const text = result?.content?.[0]?.text ?? "";
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
        if (result?.isError) {
          throw new Error(
            `${name}: ${compactError(data)}`,
          );
        }
        return data;
      } catch (error) {
        if (!isBusy(error.message) || attempt >= 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
  }

  async state() {
    return this.call("getAppState", undefined);
  }

  async currentTarget(directory = null) {
    if (!this.sessionId) await this.connect();
    const state = await this.state();
    const connection =
      readyConnection(state, directory) ||
      (state?.connections || []).find((item) => sameDirectory(item.state?.directory, directory)) ||
      readyConnection(state) ||
      state?.connections?.[0];
    if (!connection) {
      throw new Error("Toonflow 已启动，但没有主窗口页面连上 MCP；请打开 Toonflow 主窗口后重试");
    }
    return targetOf(connection);
  }

  async diagnose({ waitMs = 15000, pollMs = 1000 } = {}) {
    const endpoint = new URL(this.url);
    const port = Number(endpoint.port || (endpoint.protocol === "https:" ? 443 : 80));
    const base = {
      endpoint: `${endpoint.protocol}//${endpoint.host}`,
      port,
      authConfigured: Boolean(this.token),
    };
    if (!(await tcpCheck(endpoint.hostname, port))) {
      return { ...base, status: "port-closed" };
    }

    const deadline = Date.now() + Math.max(0, waitMs);
    let lastState = null;
    let lastError = null;
    let connected = Boolean(this.sessionId);
    while (true) {
      try {
        if (!connected) {
          await this.connect();
          connected = true;
        }
        const state = await this.state();
        lastState = state;
        const candidates = (state?.connections || []).filter(
          (connection) => connection?.state?.directory && connection?.state?.canvasId,
        );
        // Toonflow 的项目列表可能保留已删除目录的最近记录。只要页面里还有
        // 一个真实可用的工作区，就不能因为列表里更靠前的失效记录把整条
        // 流水线判成不可用。
        const ready = candidates.find((connection) =>
          directoryExists(connection.state.directory),
        );
        if (ready) {
          return {
            ...base,
            status: "ready",
            state,
            connection: ready.state,
            connectionId: ready.id,
            projects: projectsOf(state),
          };
        }
        if (candidates.length > 0) {
          // Toonflow 仍会把自己的 state 报成 ready；若所有候选目录都已失效，
          // openProject/getCanvas 只会反复返回 404 或 ENOENT。这里把
          // “窗口已连接、工作区已失效”与“没连上 Toonflow”区分开。
          return {
            ...base,
            status: "invalid-directory",
            state,
            connection: candidates[0].state,
            connectionId: candidates[0].id,
            projects: projectsOf(state),
            directory: candidates[0].state.directory,
          };
        }
        const connections = state?.connections || [];
        if (connections.length > 0 && !connections.some((item) => item.state?.directory)) {
          return {
            ...base,
            status: "at-home",
            state,
            connection: connections[0].state,
            connectionId: connections[0].id,
            projects: projectsOf(state),
          };
        }
      } catch (error) {
        lastError = error;
        if (error.httpStatus === 401 || error.httpStatus === 403) {
          return {
            ...base,
            status: "auth-failed",
            httpStatus: error.httpStatus,
            error: error.message,
          };
        }
        if (error.httpStatus && error.httpStatus < 500 && error.httpStatus !== 429) {
          return {
            ...base,
            status: "mcp-error",
            httpStatus: error.httpStatus,
            error: error.message,
          };
        }
        connected = false;
      }
      if (Date.now() >= deadline) break;
      await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
    }

    const connections = lastState?.connections || [];
    if (connections.some((item) => item.state?.directory)) {
      return {
        ...base,
        status: "project-loading",
        state: lastState,
        connection: connections.find((item) => item.state?.directory)?.state,
        projects: projectsOf(lastState),
      };
    }
    if (connections.length > 0) {
      return {
        ...base,
        status: "at-home",
        state: lastState,
        connection: connections[0].state,
        connectionId: connections[0].id,
        projects: projectsOf(lastState),
      };
    }
    if (lastError?.httpStatus) {
      return {
        ...base,
        status: "mcp-error",
        httpStatus: lastError.httpStatus,
        error: lastError.message,
      };
    }
    if (lastError) {
      return {
        ...base,
        status: "unreachable",
        error: lastError.message,
      };
    }
    return {
      ...base,
      status: "no-page",
      error: null,
    };
  }

  async openProject(directory, timeoutMs = 30000) {
    const absolute = path.resolve(directory);
    if (!this.sessionId) await this.connect();
    this.ensureWindowReady();
    const state = await this.state();
    const connections = state?.connections || [];
    if (connections.length === 0) {
      throw new Error(
        "Toonflow 已启动，但主窗口尚未连上 MCP。请打开或恢复 Toonflow 主窗口后重试；不需要重启 Codex。",
      );
    }
    const current = readyConnection(state, absolute);
    if (current) {
      return { connectionId: current.id, directory: current.state.directory, canvasId: current.state.canvasId };
    }
    const connection =
      connections.find((item) => sameDirectory(item.state?.directory, absolute)) ||
      connections.find((item) => item.state?.directory && item.state?.canvasId) ||
      connections[0];
    // 当前绑定的工作区已被删除时，不能把旧 directory/canvasId 带进 target：
    // Toonflow 会先对旧目录做 realpath，返回 ENOENT，连新项目也打不开。
    // 只传 connectionId，让页面从首页重新打开目标目录。
    const target =
      connection.state?.directory && directoryExists(connection.state.directory)
        ? targetOf(connection)
        : { connectionId: connection.id };
    // 正常约 1s；超过 30s 基本是 Toonflow 窗口不在前台，早失败早提示。
    await this.call("openProject", { directory }, target, Math.max(timeoutMs, 30000));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const nextState = await this.state();
      const ready = readyConnection(nextState, absolute);
      if (ready) {
        return { connectionId: ready.id, directory: ready.state.directory, canvasId: ready.state.canvasId };
      }
    }
    const diagnosis = await this.diagnose({ waitMs: 0 }).catch((error) => ({
      status: "unknown",
      error: error.message,
    }));
    throw new Error(
      `Toonflow 已连接，但工作区未在 ${timeoutMs / 1000}s 内就绪：${absolute}\n` +
        `当前状态：${diagnosis.status}。请确认 Toonflow 窗口未最小化、项目路径可访问后重试。`,
    );
  }

  async ensureProject(directory, { waitMs = 15000, openTimeoutMs = 30000, pollMs = 1000 } = {}) {
    const absolute = path.resolve(directory);
    // 目标目录尚不存在时先建空工作区，由调用方随后创建画布；这里不能
    // 只报“目录不存在”，否则新项目的第一个预检脚本无法自举。
    if (!directoryExists(absolute)) {
      fs.mkdirSync(absolute, { recursive: true });
    }
    this.ensureWindowReady();
    const diagnosis = await this.diagnose({ waitMs, pollMs });
    if (diagnosis.status === "ready") {
      if (sameDirectory(diagnosis.connection?.directory, absolute)) {
        return {
          connectionId: diagnosis.connectionId,
          directory: diagnosis.connection.directory,
          canvasId: diagnosis.connection.canvasId,
        };
      }
      return this.openProject(absolute, openTimeoutMs);
    }
    if (
      diagnosis.status === "at-home" ||
      diagnosis.status === "project-loading" ||
      // Toonflow 停在已删除的工作区时，state 仍会报 ready；不主动切项目，
      // 后续 getCanvas 只会 404 / ENOENT。先把目标项目真正打开。
      diagnosis.status === "invalid-directory"
    ) {
      // 失效绑定由 openProject 内部改用最小 target（只带 connectionId），
      // 避免先对旧目录做 realpath 而 ENOENT。
      return this.openProject(absolute, openTimeoutMs);
    }
    const projects = (diagnosis.projects || [])
      .slice(0, 5)
      .map((item) => `  - ${item.directory}`)
      .join("\n");
    const messages = {
      "port-closed":
        `Toonflow 桌面端没有启动，或 MCP 端口 ${diagnosis.port} 未监听。\n` +
        "请启动 Toonflow；若已启动但仍报错，检查是否还有另一个 Toonflow 实例占用了端口。",
      "no-page":
        `Toonflow 已启动（端口 ${diagnosis.port} 正常），但 ${Math.round(waitMs / 1000)}s 内没有主窗口页面连上 MCP。\n` +
        "请打开或恢复 Toonflow 主窗口后重试；不需要重启 Codex。",
      "auth-failed":
        "Toonflow 端口正常，但 MCP 鉴权失败。请检查 ~/.codex/config.toml 的 " +
        "[mcp_servers.toonflow] 中 http_headers.Authorization 是否与 Toonflow 当前设置一致。",
      "mcp-error": `Toonflow 端口正常，但 MCP 返回 HTTP ${diagnosis.httpStatus}：${diagnosis.error}`,
      "invalid-directory":
        `Toonflow 已启动，但当前绑定的工作区已不存在：${diagnosis.directory || "(未知)"}\n` +
        "目标工作区已存在时会自动尝试打开；若仍停在旧项目，请在 Toonflow 主窗口回到首页，重新选择目标项目文件夹后再重试。",
      unreachable: `Toonflow 端口正常，但 MCP 握手失败：${diagnosis.error || "未知错误"}`,
    };
    throw new Error(
      (messages[diagnosis.status] || `Toonflow 连接未就绪：${diagnosis.status}`) +
        (projects ? `\n当前可见项目：\n${projects}` : ""),
    );
  }

  ensureWindowReady() {
    if (this.windowReadyAt && Date.now() - this.windowReadyAt < 5000) {
      return this.lastWindowState;
    }
    // 自定义 MCP 端点可能是远程服务或离线 mock，不存在本机 Toonflow 窗口，
    // 不能拿本机锁屏状态去阻断它。
    if (this.url !== DEFAULT_URL) {
      this.lastWindowState = { checked: false, found: false, skipped: true };
      this.windowReadyAt = Date.now();
      return this.lastWindowState;
    }
    const endpoint = new URL(this.url);
    const port = Number(endpoint.port || (endpoint.protocol === "https:" ? 443 : 80));
    const result = inspectToonflowWindow(port, { restore: true });
    this.lastWindowState = result;
    this.windowReadyAt = Date.now();
    if (result.locked) {
      throw new Error(
        "Windows 当前处于锁屏状态，Toonflow 的渲染进程会被系统挂起，画布与媒体生成会一直等待。" +
          "请解锁屏幕并保持会话唤醒后重试。",
      );
    }
    if (result.found && result.minimizedAfter) {
      throw new Error(
        "检测到 Toonflow 主窗口仍处于最小化，且自动恢复失败。请手动恢复 Toonflow 窗口后重试；" +
          "画布调用依赖渲染进程，窗口最小化时会一直挂起。",
      );
    }
    return result;
  }
}

export function createClient(options) {
  if (process.env.AI_FILM_CANVAS_SHARED === "1" && !options?.standalone) {
    if (process.env.AI_FILM_CANVAS_SESSION) {
      return createRemoteClient(process.env.AI_FILM_CANVAS_SESSION);
    }
    // 老脚本以 const client = createClient() 同步接收客户端；不能让共享
    // 初始化的 Promise 泄漏成客户端本身。方法调用仍可 await，保持原 API。
    return new Proxy({}, {
      get(_target, property) {
        return (...args) => sharedClient().then((client) => client[property](...args));
      },
    });
  }
  return new ToonflowMcp(options);
}

function createRemoteClient(url) {
  const pending = new Map();
  let socket;
  let connecting;
  let sequence = 0;
  let buffer = "";
  const DEFAULT_REMOTE_TIMEOUT = 120000;
  const timeoutMessage = (method, timeoutMs) =>
    `共享 Toonflow 会话 ${method} 超过 ${Math.round(timeoutMs / 1000)}s 未返回，已中止等待。` +
    `请确认 Toonflow 主窗口在前台后重试；不允许整条流水线无限挂起。`;
  const fail = (error) => {
    for (const item of pending.values()) item.reject(error);
    pending.clear();
  };
  const connect = async () => {
    if (socket) return;
    if (connecting) return connecting;
    connecting = import("node:net").then(({ default: net }) => new Promise((resolve, reject) => {
      const target = new URL(url);
      socket = net.connect(Number(target.port), target.hostname, resolve);
      socket.setEncoding("utf8");
      socket.unref();
      socket.on("data", (chunk) => {
        buffer += chunk;
        let boundary;
        while ((boundary = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 1);
          if (!line) continue;
          const message = JSON.parse(line);
          const item = pending.get(message.id);
          if (!item) continue;
          pending.delete(message.id);
          if (message.error) item.reject(new Error(message.error));
          else item.resolve(message.result);
        }
        if (pending.size === 0) socket.unref();
      });
      socket.on("error", (error) => { socket = null; fail(error); reject(error); });
      socket.on("close", () => { socket = null; fail(new Error("共享 Toonflow 会话已关闭")); });
    }));
    return connecting;
  };
  const remote = async (method, args, timeoutMs) => {
    await connect();
    const budget =
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_REMOTE_TIMEOUT;
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      // 服务端已经按同一额度兜底；这里多留 2 秒让服务端错误先到。超时后
      // 必须删除 pending，否则调用方永远等不到结果。
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(timeoutMessage(method, budget)));
      }, budget + 2000);
      timer.unref?.();
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      socket.ref();
      socket.write(`${JSON.stringify({ id, method, args, timeoutMs: budget })}\n`);
    });
  };
  return {
    call: (...args) => remote("call", args, args[3]),
    ensureProject: (...args) => remote("ensureProject", args, 180000),
    ensureWindowReady: () => ({}),
    close: () => {
      if (socket) {
        socket.destroy();
        socket = null;
      }
    },
  };
}

let sharedPromise;
async function sharedClient() {
  if (!sharedPromise) {
    if (process.env.AI_FILM_CANVAS_SESSION) {
      // 必须缓存：否则 Proxy 每次方法调用都会新建一条 socket，且永不关闭。
      sharedPromise = Promise.resolve(createRemoteClient(process.env.AI_FILM_CANVAS_SESSION));
    } else {
      sharedPromise = Promise.reject(new Error("共享运行时未提供 AI_FILM_CANVAS_SESSION，请从 canvas_workflow.mjs 启动；禁止静默新建独立 MCP 会话。"));
      sharedPromise.catch(() => {});
    }
  }
  return sharedPromise;
}
