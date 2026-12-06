import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { planDelta, changedInputs, attachCanvasClient, CanvasRuntime } from "../lib/canvas-runtime.mjs";
import { listAllCanvasNodes } from "../lib/canvas-nodes.mjs";
import { createClient } from "../lib/toonflow-mcp.mjs";
import { spawn } from "node:child_process";

const first = { key: "S001", prompt: "甲" };
const initial = planDelta([], [first]);
assert.equal(initial.create.length, 1);
const after = planDelta(initial.create, [first]);
assert.equal(after.skip.length, 1);
assert.equal(after.update.length, 0);
assert.equal(planDelta(initial.create, [{ ...first, prompt: "乙" }]).update.length, 1);
assert.equal(planDelta(initial.create, []).remove[0], "S001");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-runtime-"));
try {
  fs.writeFileSync(path.join(root, "a.txt"), "甲");
  const before = changedInputs(root, ["a.txt"]);
  assert.deepEqual(changedInputs(root, ["a.txt"], before.inputs).changed, []);
  fs.writeFileSync(path.join(root, "a.txt"), "乙");
  assert.deepEqual(changedInputs(root, ["a.txt"], before.inputs).changed, ["a.txt"]);

  const calls = [];
  const fake = {
    call: async (name, args) => {
      calls.push([name, args]);
      if (name === "nodeTools") return { models: [{ modelId: "demo" }] };
      return { nodes: [], hasMore: false };
    },
  };
  const cached = attachCanvasClient(fake, { cache: {} });
  const target = { directory: root, canvasId: "one.json" };
  await cached.call("nodeTools", { nodeId: "a", name: "node:getConfig", args: {} }, target);
  await cached.call("nodeTools", { nodeId: "a", name: "node:getConfig", args: {} }, target);
  assert.equal(calls.filter(([name]) => name === "nodeTools").length, 1);
  await cached.call("findCanvasNodes", { limit: 100 }, target);
  await cached.call("findCanvasNodes", { limit: 100 }, target);
  assert.equal(calls.filter(([name]) => name === "findCanvasNodes").length, 1);

  const pageCalls = [];
  const paged = await listAllCanvasNodes({
    call: async (name, args) => {
      pageCalls.push(args);
      if (!args.cursor) {
        return { nodes: [{ id: "a", label: "S001 · 参考 1" }], hasMore: true, nextCursor: "p2" };
      }
      return { nodes: [{ id: "b", label: "S002 · 参考 1" }], hasMore: false };
    },
  }, target);
  assert.deepEqual(paged.map((node) => node.id), ["a", "b"]);
  assert.equal(pageCalls.length, 2, "大画布必须读取全部分页，不能只看前 100 个节点");

  const runtime = new CanvasRuntime({ project: root, skillDir: root });
  assert.equal(runtime.state.cache, undefined);
  fs.mkdirSync(path.join(root, "input"));
  fs.writeFileSync(path.join(root, "input/board.json"), "1");
  fs.writeFileSync(path.join(root, "output.txt"), "ok");
  let runs = 0;
  const spec = { inputs: ["input"], outputs: ["output.txt"], run: async () => { runs += 1; } };
  await runtime.stage("test", spec);
  await runtime.stage("test", spec);
  assert.equal(runs, 1);
  fs.writeFileSync(path.join(root, "input/board.json"), "2");
  await runtime.stage("test", spec);
  assert.equal(runs, 2);
  fs.rmSync(path.join(root, "output.txt"));
  await runtime.stage("test", spec);
  assert.equal(runs, 3);
  process.env.AI_FILM_CANVAS_RUNTIME = path.join(root, "descriptor.json");
  process.env.AI_FILM_CANVAS_SHARED = "1";
  fs.writeFileSync(process.env.AI_FILM_CANVAS_RUNTIME, JSON.stringify({ project: root, skillDir: root }));
  const shared = createClient();
  assert.equal(typeof shared.ensureProject, "function");
  assert.equal(typeof shared.then, "function");
  const remoteCalls = [];
  runtime.client = attachCanvasClient({
    ensureProject: async (directory) => ({ connectionId: "test", directory, canvasId: "one.json" }),
    call: async (name) => {
      remoteCalls.push(name);
      return { models: [{ modelId: "fresh-model" }] };
    },
  }, runtime.state);
  const server = await runtime.share();
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createClient } from ${JSON.stringify(new URL("../lib/toonflow-mcp.mjs", import.meta.url).href)};
    const client = createClient();
    const target = await client.ensureProject(${JSON.stringify(path.join(root, "toonflow"))});
    const config = await client.call("nodeTools", { nodeId: "a", name: "node:getConfig", args: {} }, target);
    if (config.models[0].modelId !== "fresh-model") throw new Error("模型缓存迁移错误");
    console.log(JSON.stringify(target));
    client.close?.();
  `], { env: { ...process.env, AI_FILM_CANVAS_SESSION: server.url }, windowsHide: true });
  let childOutput = "";
  child.stdout.on("data", (chunk) => { childOutput += chunk; });
  child.stderr.on("data", (chunk) => { childOutput += chunk; });
  const childCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`共享子进程超时：${childOutput}`)), 15000);
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.equal(childCode, 0, childOutput);
  assert.equal(remoteCalls.filter((name) => name === "getAppState").length, 0);
  await runtime.close();
  delete process.env.AI_FILM_CANVAS_RUNTIME;
  delete process.env.AI_FILM_CANVAS_SHARED;
  console.log("canvas-runtime：差量、缓存、目录指纹、缺失产物重建均通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
