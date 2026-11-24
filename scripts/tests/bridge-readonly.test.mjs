#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-readonly-"));
const workspace = path.join(root, "toonflow");
const logFile = path.join(root, "mock-calls.json");
fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(root, "00_producer/project.json"), JSON.stringify({ brief_status: "pending" }));
const mock = spawn(process.execPath, [path.join(here, "fixtures/toonflow-readonly-mock.mjs"), workspace, logFile], {
  stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
});
let stderr = "";
mock.stderr.on("data", (chunk) => { stderr += chunk; });

async function portOf(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`模拟 MCP 启动超时：${stderr}`)), 5000);
    child.stdout.once("data", (chunk) => {
      clearTimeout(timer);
      resolve(Number(String(chunk).trim()));
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`模拟 MCP 提前退出 ${code}：${stderr}`));
    });
  });
}

function waitForCheck(port) {
  return spawnSync(process.execPath, [path.join(scripts, "toonflow_bridge.mjs"), "--project", root, "--list-models"], {
    encoding: "utf8", windowsHide: true, timeout: 45000,
    env: { ...process.env, TOONFLOW_MCP_URL: `http://127.0.0.1:${port}/mcp`, CODEX_HOME: root },
  });
}

try {
  const port = await portOf(mock);
  const result = waitForCheck(port);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /mock\/image-model/);
  assert.match(result.stdout, /mock\/video-model/);
  assert.doesNotMatch(result.stderr, /创作层闸门|storyboard|没有匹配镜头/);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, "utf8")).deletedNodes.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const calls = JSON.parse(fs.readFileSync(logFile, "utf8"));
  assert.equal(calls.createdNodes.length, 2);
  assert.deepEqual(calls.deletedNodes.sort(), calls.createdNodes.sort());
  assert.ok(!calls.calls.includes("startGeneration"));
  console.log("bridge-readonly.test：全部通过");
} finally {
  mock.kill();
  fs.rmSync(root, { recursive: true, force: true });
}
