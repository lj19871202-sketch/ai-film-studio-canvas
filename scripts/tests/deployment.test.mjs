import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { discoverMediaBinaries } from "../lib/ffmpeg.mjs";
import { attachCanvasClient } from "../lib/canvas-runtime.mjs";
import { resolveCanvasName } from "../lib/canvas-binding.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-portable-"));
try {
  const data = path.join(root, "custom-toonflow", "data");
  const dir = path.join(data, "ffmpeg", "win32-x64");
  fs.mkdirSync(dir, { recursive: true });
  const ffmpeg = path.join(dir, "ffmpeg.exe");
  const ffprobe = path.join(dir, "ffprobe.exe");
  fs.writeFileSync(ffmpeg, "");
  fs.writeFileSync(ffprobe, "");
  const found = discoverMediaBinaries({ TOONFLOW_DATA_DIR: data });
  assert.equal(found.ffmpeg, ffmpeg);
  assert.equal(found.ffprobe, ffprobe);
  for (const file of ["scripts/lib/ffmpeg.mjs", "scripts/canvas_hub.mjs"]) {
    const text = fs.readFileSync(path.join(scripts, "..", file), "utf8");
    assert.doesNotMatch(text, /[A-Za-z]:\/toonflow|[A-Za-z]:\/codex|[A-Za-z]:\/软件/);
  }
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  assert.equal(resolveCanvasName({ project: root }), "ai-film-studio-canvas");
  const config = JSON.parse(fs.readFileSync(path.join(scripts, "../templates/project.json"), "utf8"));
  assert.equal(config.toonflow.canvas, "ai-film-studio-canvas");

  let reads = 0;
  const client = attachCanvasClient({ call: async () => ({ models: [{ modelId: `model-${++reads}` }] }) }, { cache: { models: { stale: { models: [{ modelId: "stale" }] } } } });
  const first = await client.call("nodeTools", { nodeId: "same", name: "node:getConfig", args: {} }, {});
  const second = await client.call("nodeTools", { nodeId: "same", name: "node:getConfig", args: {} }, {});
  assert.equal(first.models[0].modelId, "model-1");
  assert.deepEqual(first, second);
  assert.equal(reads, 1);

  const isolated = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-process-"));
  fs.mkdirSync(path.join(isolated, "00_producer"), { recursive: true });
  const state = { version: 1, cache: { models: { stale: { models: [{ modelId: "stale" }] } } }, stages: {}, tasks: {} };
  fs.writeFileSync(path.join(isolated, "00_producer/canvas-runtime.json"), JSON.stringify(state));
  const expression = `import {CanvasRuntime} from './scripts/lib/canvas-runtime.mjs'; const runtime = new CanvasRuntime({project: process.argv[1], skillDir: process.cwd()}); if(runtime.state.cache) throw new Error('旧缓存不应跨进程加载'); runtime.save();`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", expression, isolated], { cwd: path.join(scripts, ".."), encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(isolated, "00_producer/canvas-runtime.json"), "utf8")).cache, undefined);
  console.log("deployment.test.mjs: ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
