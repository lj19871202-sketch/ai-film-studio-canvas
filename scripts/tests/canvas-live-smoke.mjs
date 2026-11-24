import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createClient } from "../lib/toonflow-mcp.mjs";
import { findFfmpeg, run } from "../lib/ffmpeg.mjs";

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
