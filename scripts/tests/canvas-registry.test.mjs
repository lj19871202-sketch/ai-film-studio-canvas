import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  addCanvas,
  applySelection,
  canvasSelectionProblems,
  currentSelection,
  listCandidates,
  readRegistry,
  registryFile,
  selectCanvas,
} from "../lib/canvas-registry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-registry-"));
process.env.AI_FILM_CANVAS_REGISTRY = path.join(root, "registry.json");
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");

try {
  const empty = listCandidates();
  assert.equal(empty.candidates[0].id, "toonflow-default");
  assert.equal(empty.candidates[0].builtin, true);

  addCanvas({
    id: "mock-canvas",
    label: "模拟画布",
    provider: "mock",
    workspace: "canvas",
    board: "board-a",
    mcp: { transport: "http", url: "http://127.0.0.1:9/mcp", token: "should-not-persist", tokenEnv: "MOCK_CANVAS_TOKEN" },
  });
  const registryText = fs.readFileSync(registryFile(), "utf8");
  assert.equal(registryText.includes("should-not-persist"), false);
  selectCanvas("mock-canvas");
  assert.equal(currentSelection().id, "mock-canvas");
  assert.equal(readRegistry().canvases.find((item) => item.id === "mock-canvas").use_count, 1);

  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(project, "00_producer/project.json"), JSON.stringify({ title: "测试" }, null, 2));
  const applied = applySelection(project, { force: true });
  assert.equal(applied.board, "board-a");
  const config = JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"));
  assert.equal(config.canvas.provider, "mock");
  assert.equal(config.canvas.workspace, "canvas");
  assert.equal(config.canvas.board, "board-a");
  assert.equal(config.canvas.mcp.tokenEnv, "MOCK_CANVAS_TOKEN");
  assert.equal(config.toonflow.canvas, "board-a");
  assert.ok(fs.existsSync(path.join(project, "00_producer/canvas-selection.json")));

  const second = path.join(root, "second-project");
  const created = spawnSync(
    process.execPath,
    [path.join(scripts, "new_project.mjs"), "--dir", second, "--title", "注册表新项目", "--canvas-from-registry"],
    { encoding: "utf8", windowsHide: true, env: { ...process.env } },
  );
  assert.equal(created.status, 0, `${created.stdout}\n${created.stderr}`);
  const secondConfig = JSON.parse(fs.readFileSync(path.join(second, "00_producer/project.json"), "utf8"));
  assert.equal(secondConfig.canvas.provider, "mock");
  assert.equal(secondConfig.canvas.workspace, "canvas");
  assert.equal(secondConfig.canvas.board, "board-a");
  const secondSelection = JSON.parse(fs.readFileSync(path.join(second, "00_producer/canvas-selection.json"), "utf8"));
  assert.equal(secondSelection.source, "registry");
  assert.equal(secondSelection.provider, "mock");
  assert.deepEqual(canvasSelectionProblems(second), []);

  const defaultProject = path.join(root, "default-project");
  const defaultCreated = spawnSync(
    process.execPath,
    [path.join(scripts, "new_project.mjs"), "--dir", defaultProject, "--title", "默认画布项目"],
    { encoding: "utf8", windowsHide: true, env: { ...process.env } },
  );
  assert.equal(defaultCreated.status, 0, `${defaultCreated.stdout}\n${defaultCreated.stderr}`);
  assert.match(canvasSelectionProblems(defaultProject).join("\n"), /默认值|未经用户选择/);
  console.log("canvas-registry：历史候选、token 脱敏、选择、应用与新建项目均通过");
} finally {
  delete process.env.AI_FILM_CANVAS_REGISTRY;
  delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  fs.rmSync(root, { recursive: true, force: true });
}
