import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensureNodeBoundToModel,
  modelBindingMismatch,
  nodeConfigOf,
} from "../lib/canvas-node-binding.mjs";

assert.deepEqual(nodeConfigOf({ config: { providerId: "p", modelId: "m" } }), {
  providerId: "p",
  modelId: "m",
});
assert.deepEqual(nodeConfigOf({ providerId: "p", modelId: "m" }), {
  providerId: "p",
  modelId: "m",
});
assert.deepEqual(nodeConfigOf(null), {});

assert.equal(modelBindingMismatch({}, { providerId: "p", modelId: "m" }), null);
assert.equal(
  modelBindingMismatch(
    { providerId: "p", modelId: "m" },
    { providerId: "p", modelId: "m" },
  ),
  null,
);
assert.equal(
  modelBindingMismatch(
    { providerId: "old", modelId: "m" },
    { providerId: "new", modelId: "m" },
  ).field,
  "providerId",
);
assert.equal(
  modelBindingMismatch(
    { providerId: "p", modelId: "old" },
    { providerId: "p", modelId: "new" },
  ).field,
  "modelId",
);
assert.equal(
  modelBindingMismatch(
    { providerId: "p", modelId: "m" },
    { providerId: "p", modelId: "m", external_source: true },
  ),
  null,
);

const makeClient = (config) => {
  const calls = [];
  return {
    calls,
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === "nodeTools" && args.name === "node:getConfig") return config;
      if (name === "deleteNodes") return { deleted: args.nodeIds.length };
      if (name === "addNode") return { node: { id: "fresh-node" } };
      throw new Error(`未预期的调用：${name}`);
    },
  };
};

let client = makeClient({ config: { providerId: "p", modelId: "m" } });
let byLabel = new Map([["S001 · 首帧生成", { id: "same-node" }]]);
let rebuilt = null;
let nodeId = await ensureNodeBoundToModel({
  client,
  canvasTarget: {},
  nodeId: "same-node",
  label: "S001 · 首帧生成",
  type: "remote-imageGenerationNode",
  position: { x: 1, y: 2 },
  model: { providerId: "p", modelId: "m" },
  config: { config: { providerId: "p", modelId: "m" } },
  byLabel,
  onRebuild: (info) => {
    rebuilt = info;
  },
});
assert.equal(nodeId, "same-node", "绑定一致时不能重建节点");
assert.equal(rebuilt, null);
assert.deepEqual(client.calls, [], "绑定一致时不应产生画布写操作");

client = makeClient(null);
byLabel = new Map();
rebuilt = null;
nodeId = await ensureNodeBoundToModel({
  client,
  canvasTarget: {},
  nodeId: "old-node",
  label: "S001 · 首帧生成",
  type: "remote-imageGenerationNode",
  position: { x: 10, y: 20 },
  model: { providerId: "new", modelId: "m" },
  config: { config: { providerId: "old", modelId: "m" } },
  byLabel,
  onRebuild: (info) => {
    rebuilt = info;
  },
});
assert.equal(nodeId, "fresh-node");
assert.equal(client.calls[0].name, "deleteNodes");
assert.deepEqual(client.calls[0].args, { nodeIds: ["old-node"] });
assert.equal(client.calls[1].name, "addNode");
assert.deepEqual(client.calls[1].args, {
  type: "remote-imageGenerationNode",
  position: { x: 10, y: 20 },
  label: "S001 · 首帧生成",
});
assert.equal(byLabel.get("S001 · 首帧生成").id, "fresh-node");
assert.equal(rebuilt.mismatch.field, "providerId");

client = makeClient({ config: { providerId: "old", modelId: "m" } });
nodeId = await ensureNodeBoundToModel({
  client,
  canvasTarget: {},
  nodeId: "external-node",
  label: "S001 · 首帧生成",
  type: "remote-imageGenerationNode",
  position: { x: 1, y: 2 },
  model: { providerId: "new", modelId: "m", external_source: true },
});
assert.equal(nodeId, "external-node", "Computer Use 外部源不绑定画布节点");
assert.deepEqual(client.calls, []);

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bridgeSource = fs.readFileSync(path.join(scripts, "toonflow_bridge.mjs"), "utf8");
assert.equal(
  (bridgeSource.match(/ensureNodeBoundToModel\(/g) || []).length,
  2,
  "首帧与视频节点都必须在模型变化时重建",
);
assert.match(bridgeSource, /已删除并重建首帧生成节点/);
assert.match(bridgeSource, /已删除并重建视频节点/);

console.log("canvas-node-binding：模型变化重建节点与外部源跳过均通过");
