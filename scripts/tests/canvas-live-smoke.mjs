import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createClient } from "../lib/toonflow-mcp.mjs";
import { findFfmpeg, run } from "../lib/ffmpeg.mjs";
import { findSharedReferenceNode, sharedMediaReferenceLabel } from "../lib/canvas-cleanup.mjs";
import { clearVideoReferenceEdges, identifyMediaReferences, setSharedMediaReference } from "../lib/canvas-media-reference.mjs";
import { listAllCanvasNodes } from "../lib/canvas-nodes.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const project = process.argv[2];
if (!project) throw new Error("传入隔离测试项目目录，不得传真实影片项目。");
const ffmpeg = findFfmpeg();
fs.mkdirSync(path.join(project, "07_delivery"), { recursive: true });
fs.mkdirSync(path.join(project, "05_audio/voice"), { recursive: true });
run(ffmpeg, ["-f", "lavfi", "-i", "color=c=black:s=180x320:d=1", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", path.join(project, "07_delivery/film.mp4")]);
run(ffmpeg, ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "1", "-c:a", "libmp3lame", "-y", path.join(project, "05_audio/voice/L001.mp3")]);
fs.writeFileSync(path.join(project, "07_delivery/qc-report.md"), "# 隔离测试 QC\n");
for (let index = 0; index < 2; index += 1) {
  const result = spawnSync(process.execPath, [path.join(scripts, "canvas_hub.mjs"), "--project", project, "--sync-delivery"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
const state = JSON.parse(fs.readFileSync(path.join(project, "00_producer/canvas-runtime.json"), "utf8"));
assert.equal(state.deliveryNodes.filter((item) => item.kind === "video").length, 1);
assert.equal(state.deliveryNodes[0].duration, 1);
const client = createClient({ standalone: true });
await client.connect();
const target = await client.ensureProject(path.join(project, "toonflow"));
const nodes = await client.call("findCanvasNodes", { query: "DELIVERY · film.mp4", limit: 100 }, target);
assert.equal(nodes.nodes.length, 1);
const output = await client.call("getCanvasNodes", { nodeIds: [nodes.nodes[0].id], fields: ["label", "outputs"] }, target);
assert.equal(output.nodes[0].outputs.video.value.url, "07_delivery/film.mp4");
console.log("canvas-live-smoke：同画布配音/成片/QC、幂等与媒体路径回读均通过");

const workspace = path.join(project, "toonflow");
const board = { ...target, canvasId: state.canvas.id };
const types = (await client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, board)).availableNodeTypes;
const add = async (typeLabel, label, position) => {
  const type = types.find((item) => item.label === typeLabel || item.type.endsWith(typeLabel))?.type;
  assert.ok(type, `缺少节点类型 ${typeLabel}`);
  const created = await client.call("addNode", { type, label, position }, board);
  return created.node.id;
};
const firstShot = await add("视频生成", "测试镜头 1", { x: 900, y: 80 });
const secondShot = await add("视频生成", "测试镜头 2", { x: 900, y: 540 });
const configured = new Set();
const cache = new Map();
const sharedNodes = [];
for (const [index, { kind, label, rel }] of [
  { kind: "video", label: "视频", rel: "07_delivery/film.mp4" },
  { kind: "audio", label: "音频", rel: "05_audio/voice/L001.mp3" },
].entries()) {
  const [reference] = (await identifyMediaReferences([{ rel, abs: path.join(project, rel) }], cache)).references;
  const nodeId = await add(label, sharedMediaReferenceLabel(rel, kind, reference.sha256), { x: 100, y: 80 + 400 * index });
  await setSharedMediaReference({ client, target: board, workspace, nodeId, reference, kind, configured });
  const canvasNodes = await listAllCanvasNodes(client, board);
  assert.equal(findSharedReferenceNode(canvasNodes, reference.sha256, kind)?.id, nodeId);
  const details = await client.call("getCanvasNodes", { nodeIds: [nodeId], fields: ["outputs"] }, board);
  assert.match(details.nodes[0].outputs[kind].value.url, /05_assets\/shared-media\//);
  sharedNodes.push({ nodeId, kind });
}
await client.call("connectNodes", {
  connections: [firstShot, secondShot].flatMap((shot) => sharedNodes.map(({ nodeId, kind }) => ({
    source: nodeId, sourceHandle: kind, target: shot, targetHandle: "in",
  }))),
}, board);
const readInputs = async (nodeId) => (await client.call("getCanvasEdges", { nodeIds: [nodeId], direction: "incoming", limit: 10 }, board)).edges;
assert.deepEqual((await readInputs(firstShot)).map((edge) => edge.source), sharedNodes.map(({ nodeId }) => nodeId));
assert.deepEqual((await readInputs(secondShot)).map((edge) => edge.source), sharedNodes.map(({ nodeId }) => nodeId));
await clearVideoReferenceEdges(client, board, firstShot);
assert.deepEqual(await readInputs(firstShot), []);
assert.deepEqual((await readInputs(secondShot)).map((edge) => edge.source), sharedNodes.map(({ nodeId }) => nodeId));
console.log("canvas-live-smoke：视频与音频各用一个节点接两镜，单镜撤线保留另一镜的输入");
