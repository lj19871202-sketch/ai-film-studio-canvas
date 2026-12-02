import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createCanvasClient } from "./canvas-mcp.mjs";
import { canvasConfigOf } from "./canvas-provider.mjs";
import { startSharedCanvasServer } from "./canvas-session.mjs";

export const digest = (value) => crypto.createHash("sha256")
  .update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch { return fallback; }
}
export function changedInputs(project, files, previous = {}) {
  const inputs = Object.fromEntries(files.map((file) => {
    const absolute = path.resolve(project, file);
    const stat = fs.statSync(absolute);
    return [file, { mtimeMs: stat.mtimeMs, size: stat.size, digest: digest(fs.readFileSync(absolute)) }];
  }));
  const changed = files.filter((file) => {
    const before = previous[file];
    const now = inputs[file];
    return !before || before.digest !== now.digest;
  });
  return { inputs, changed };
}

function fileFingerprint(project, file) {
  const absolute = path.resolve(project, file);
  if (!fs.existsSync(absolute)) return null;
  const stat = fs.statSync(absolute);
  if (stat.isFile()) return digest(fs.readFileSync(absolute));
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const item = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(item);
      else if (entry.isFile()) files.push(item);
    }
  };
  walk(absolute);
  return digest(files.sort().map((item) => [path.relative(absolute, item), digest(fs.readFileSync(item))]));
}

export function planDelta(previous, next) {
  const before = new Map((previous || []).map((item) => [item.key, item]));
  const after = new Map(next.map((item) => [item.key, item]));
  const changes = { create: [], update: [], skip: [], remove: [] };
  for (const item of next) {
    const { hash: ignored, ...content } = item;
    const hash = digest(content);
    const old = before.get(item.key);
    if (!old) changes.create.push({ ...content, hash });
    else if (old.hash !== hash) changes.update.push({ ...content, hash });
    else changes.skip.push(item.key);
  }
  for (const key of before.keys()) if (!after.has(key)) changes.remove.push(key);
  return changes;
}

export function attachCanvasClient(client, state) {
  const modelCache = new Map();
  if (client.__canvasRawCall) return client;
  const call = client.__canvasRawCall = client.call.bind(client);
  client.call = async (name, args, target, timeout) => {
    if (name === "nodeTools" && args?.name === "node:getConfig") {
      const key = digest([target?.directory, target?.canvasId, args.nodeId]);
      if (modelCache.has(key)) return modelCache.get(key);
      const result = await call(name, args, target, timeout);
      modelCache.set(key, result);
      return result;
    }
    if (name === "findCanvasNodes" && !args?.cursor && args?.limit === 100 && !args?.query && !args?.types) {
      const key = digest([target?.directory, target?.canvasId]);
      if (!client._nodeLists) client._nodeLists = new Map();
      if (client._nodeLists.has(key)) return { nodes: client._nodeLists.get(key).map((node) => ({ ...node })) };
      const nodes = [];
      let cursor;
      do {
        const page = await call(name, { ...args, ...(cursor ? { cursor } : {}) }, target, timeout);
        nodes.push(...(page.nodes || []));
        cursor = page.hasMore ? page.nextCursor : null;
        if (page.hasMore && !cursor) throw new Error("findCanvasNodes 分页缺少 nextCursor");
      } while (cursor);
      client._nodeLists.set(key, nodes);
      return { nodes: nodes.map((node) => ({ ...node })) };
    }
    const result = await call(name, args, target, timeout);
    if (["addNode", "deleteNodes", "switchCanvas", "openProject"].includes(name)) client._nodeLists?.clear();
    return result;
  };
  return client;
}

export class CanvasRuntime extends EventEmitter {
  constructor({ project, skillDir, stateFile }) {
    super();
    this.project = path.resolve(project);
    this.skillDir = skillDir;
    this.stateFile = stateFile || path.join(this.project, "00_producer/canvas-runtime.json");
    this.state = readJson(this.stateFile, null) || { version: 2, stages: {}, tasks: {} };
    if (typeof this.state !== "object" || Array.isArray(this.state)) this.state = {};
    this.state.version = 2;
    delete this.state.cache;
    this.state.stages ||= {};
    this.state.tasks ||= {};
    this.client = attachCanvasClient(createCanvasClient({ project: this.project }), this.state);
  }

  save() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const temp = `${this.stateFile}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`);
    fs.renameSync(temp, this.stateFile);
  }

  async openCanvas() {
    if (this.canvasTarget) return this.canvasTarget;
    const canvasConfig = canvasConfigOf(this.project);
    const workspace = path.resolve(this.project, canvasConfig.workspace);
    const name = canvasConfig.board;
    fs.mkdirSync(workspace, { recursive: true });
    const target = await this.client.ensureProject(workspace);
    const canvases = (await this.client.call("getCanvas", { include: ["canvases"], limit: 100 }, target)).canvases || [];
    let canvasId = canvases.find((item) => item.name === name)?.id;
    if (canvasId) await this.client.call("switchCanvas", { canvasId }, target);
    else {
      const created = await this.client.call("addCanvas", { name }, target);
      canvasId = created.canvasId || created.canvas?.id || created.id;
    }
    if (!canvasId) throw new Error(`${canvasConfig.label} 未返回画布 ID，停止绑定，防止写入其它画布。`);
    this.canvasTarget = { ...target, canvasId };
    this.state.canvas = { id: canvasId, name, workspace, provider: canvasConfig.provider };
    this.save();
    return this.canvasTarget;
  }

  async share() {
    if (this.sharedServer) return this.sharedServer;
    const server = await startSharedCanvasServer(this);
    this.sharedServer = server;
    this.sessionUrl = server.url;
    return server;
  }

  async close() {
    await this.sharedServer?.close();
    this.sharedServer = null;
  }

  async ensureNode(type, label, position, target) {
    const nodes = (await this.client.call("findCanvasNodes", { limit: 100 }, target)).nodes || [];
    const existing = nodes.find((node) => node.label === label);
    if (existing) return existing.id;
    const created = await this.client.call("addNode", { type, position, label }, target);
    this.client._nodeLists?.clear();
    return created.node.id;
  }

  async nodeTool(nodeId, name, args, target) {
    return this.client.call("nodeTools", { nodeId, name, args }, target);
  }

  async stage(name, { inputs = [], outputs = [], force = false, run }) {
    const fingerprint = digest(inputs.map((file) => fileFingerprint(this.project, file)));
    const previous = this.state.stages[name];
    if (!force && previous?.fingerprint === fingerprint && previous.status === "passed" &&
      outputs.every((file) => fs.existsSync(path.resolve(this.project, file)))) {
      this.emit("stage", { stage: name, status: "skipped" });
      return { status: "skipped" };
    }
    this.emit("stage", { stage: name, status: "started" });
    this.state.stages[name] = { status: "running", fingerprint, updatedAt: new Date().toISOString() };
    this.save();
    try {
      const result = await run();
      this.state.stages[name] = { status: "passed", fingerprint, updatedAt: new Date().toISOString() };
      this.save();
      this.emit("stage", { stage: name, status: "passed" });
      return result || { status: "passed" };
    } catch (error) {
      this.state.stages[name] = { status: "failed", fingerprint, error: error.message, updatedAt: new Date().toISOString() };
      this.save();
      throw error;
    }
  }

  run(script, args = []) {
    this.emit("stage", { script, args, status: "started" });
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(this.skillDir, "scripts", script), ...args], {
        cwd: this.project,
        env: {
          ...process.env,
          AI_FILM_CANVAS_SHARED: "1",
          AI_FILM_CANVAS_SESSION: this.sessionUrl || process.env.AI_FILM_CANVAS_SESSION || "",
          AI_FILM_CANVAS_RUNTIME: path.join(this.project, "00_producer/.canvas-runtime-descriptor.json"),
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const append = (chunk) => {
        const text = chunk.toString();
        output = `${output}${text}`.slice(-20000);
        this.emit("log", text);
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      child.on("error", reject);
      child.on("close", (code) => {
        this.emit("stage", { script, args, status: code === 0 ? "passed" : "failed", code });
        if (code === 0) resolve({ code, output });
        else reject(Object.assign(new Error(`${script} 失败（退出码 ${code}）：\n${output.slice(-1500)}`), { code }));
      });
    });
  }
}
