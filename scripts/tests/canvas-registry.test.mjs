import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  addCanvas,
  applySelection,
  canvasCredentialProblems,
  canvasSelectionProblems,
  currentSelection,
  listCandidates,
  readRegistry,
  registryFile,
  selectCanvas,
  writeRegistry,
} from "../lib/canvas-registry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-registry-"));
process.env.AI_FILM_CANVAS_REGISTRY = path.join(root, "registry.json");
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");
const previousCodexHome = process.env.CODEX_HOME;
process.env.CODEX_HOME = path.join(root, "codex-home");
fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });

const fullTools = [
  "getCanvas",
  "addCanvas",
  "switchCanvas",
  "findCanvasNodes",
  "addNode",
  "deleteNodes",
  "moveNodes",
  "connectNodes",
  "deleteEdges",
  "nodeTools",
];
const draftTools = ["list_models", "prepare_creation", "get_task_status", "list_canvases"];

function startServer(tools) {
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    if (message.method === "notifications/initialized") {
      response.writeHead(202).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    if (message.method === "initialize") {
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } },
      }));
      return;
    }
    if (message.method === "tools/list") {
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: tools.map((name) => ({ name, inputSchema: { type: "object" } })) },
      }));
      return;
    }
    response.writeHead(400).end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const fullServer = await startServer(fullTools);
const draftServer = await startServer(draftTools);

fs.writeFileSync(
  path.join(process.env.CODEX_HOME, "config.toml"),
  `[mcp_servers.mock-codex]
url = "http://127.0.0.1:${fullServer.address().port}/mcp"
http_headers = { "Authorization" = "Bearer test-token" }

[mcp_servers.mock-draft]
url = "http://127.0.0.1:${draftServer.address().port}/mcp"

[mcp_servers.mock-offline]
url = "http://127.0.0.1:9/mcp"

[mcp_servers.mock-stdio-codex]
command = "node"
args = []
`,
);

function runCli(extra) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(scripts, "canvas_registry.mjs"), ...extra], {
      windowsHide: true,
      env: { ...process.env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

try {
  const empty = listCandidates();
  assert.equal(empty.candidates[0].id, "toonflow-default");
  assert.equal(empty.candidates[0].builtin, true);

  assert.throws(
    () =>
      addCanvas({
        id: "unsafe-web",
        label: "不安全网页端",
        provider: "mock",
        workspace: "canvas",
        board: "board-unsafe",
        web_url: "https://canvas.example.com/board?token=should-not-persist",
      }),
    /含凭据/,
  );

  addCanvas({
    id: "mock-canvas",
    label: "模拟画布",
    provider: "mock",
    workspace: "canvas",
    board: "board-a",
    web_url: "https://canvas.example.com/board",
    model_probe_urls: {
      image: "https://canvas.example.com/board?panel=models&media=image",
      video: "https://canvas.example.com/board?panel=models&media=video",
    },
    mcp: {
      transport: "http",
      url: "http://127.0.0.1:9/mcp?api_key=should-not-persist-url",
      token: "should-not-persist",
      tokenEnv: "MOCK_CANVAS_TOKEN",
      headers: {
        Authorization: "Bearer should-not-persist-header",
        "X-Api-Key": "should-not-persist-key",
        "X-Trace-Id": "trace-ok",
      },
      env: { CANVAS_TOKEN: "should-not-persist-env", SAFE_MODE: "1" },
    },
  });
  const registryText = fs.readFileSync(registryFile(), "utf8");
  for (const secret of [
    "should-not-persist",
    "should-not-persist-header",
    "should-not-persist-key",
    "should-not-persist-env",
    "should-not-persist-url",
  ]) {
    assert.equal(registryText.includes(secret), false, `注册表不应包含 ${secret}`);
  }
  selectCanvas("mock-canvas");
  assert.equal(currentSelection().id, "mock-canvas");
  assert.equal(currentSelection().mcp.headers["X-Trace-Id"], "trace-ok");
  assert.equal(currentSelection().mcp.env.SAFE_MODE, "1");
  assert.equal(currentSelection().mcp.url.includes("REDACTED"), true);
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
  assert.equal(config.canvas.web_url, "https://canvas.example.com/board");
  assert.equal(
    config.canvas.model_probe_urls.video,
    "https://canvas.example.com/board?panel=models&media=video",
  );
  assert.equal(config.canvas.mcp.tokenEnv, "MOCK_CANVAS_TOKEN");
  assert.equal(config.canvas.mcp.headers["X-Trace-Id"], "trace-ok");
  assert.equal(config.canvas.mcp.env.SAFE_MODE, "1");
  const projectText = fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8");
  const selectionText = fs.readFileSync(path.join(project, "00_producer/canvas-selection.json"), "utf8");
  for (const text of [projectText, selectionText]) {
    for (const secret of [
      "should-not-persist",
      "should-not-persist-header",
      "should-not-persist-key",
      "should-not-persist-env",
      "should-not-persist-url",
    ]) {
      assert.equal(text.includes(secret), false, `项目文件不应包含 ${secret}`);
    }
  }
  assert.deepEqual(canvasCredentialProblems(project), []);
  assert.equal(config.toonflow.canvas, "board-a");
  assert.ok(fs.existsSync(path.join(project, "00_producer/canvas-selection.json")));

  const legacyRegistry = readRegistry();
  legacyRegistry.canvases.push({
    id: "legacy-canvas",
    label: "旧版明文画布",
    provider: "legacy",
    workspace: "canvas",
    board: "board-legacy",
    web_url: "https://canvas.example.com/legacy?token=legacy-web-secret",
    mcp: {
      transport: "http",
      url: "http://127.0.0.1:9/mcp",
      token: "legacy-plaintext-token",
      headers: { "X-Api-Key": "legacy-header-secret" },
      env: { CANVAS_TOKEN: "legacy-env-secret" },
    },
  });
  legacyRegistry.selection = { id: "legacy-canvas", selected_at: new Date().toISOString() };
  writeRegistry(legacyRegistry);
  const legacyJson = await runCli(["--json"]);
  assert.equal(legacyJson.status, 0, legacyJson.stderr);
  assert.equal(legacyJson.stdout.includes("legacy-web-secret"), false);
  const legacySelection = currentSelection();
  assert.ok(legacySelection.credential_warnings.length >= 3);
  const legacyProject = path.join(root, "legacy-project");
  fs.mkdirSync(path.join(legacyProject, "00_producer"), { recursive: true });
  fs.writeFileSync(path.join(legacyProject, "00_producer/project.json"), JSON.stringify({ title: "旧项目" }, null, 2));
  applySelection(legacyProject, { force: true });
  const legacyProjectText = fs.readFileSync(path.join(legacyProject, "00_producer/project.json"), "utf8");
  const legacySelectionText = fs.readFileSync(path.join(legacyProject, "00_producer/canvas-selection.json"), "utf8");
  for (const text of [legacyProjectText, legacySelectionText]) {
    for (const secret of [
      "legacy-plaintext-token",
      "legacy-header-secret",
      "legacy-env-secret",
      "legacy-web-secret",
    ]) {
      assert.equal(text.includes(secret), false, `旧版明文凭据不应写入项目：${secret}`);
    }
  }
  assert.deepEqual(canvasCredentialProblems(legacyProject), []);

  const dirtyProject = path.join(root, "dirty-project");
  fs.mkdirSync(path.join(dirtyProject, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(dirtyProject, "00_producer/project.json"),
    JSON.stringify({ canvas: { provider: "mock", mcp: { transport: "http", token: "dirty-token" } } }, null, 2),
  );
  assert.match(canvasCredentialProblems(dirtyProject).join("\n"), /明文凭据|tokenEnv/);
  selectCanvas("mock-canvas");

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
  assert.equal(secondConfig.canvas.web_url, "https://canvas.example.com/board");
  assert.equal(
    secondConfig.canvas.model_probe_urls.image,
    "https://canvas.example.com/board?panel=models&media=image",
  );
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

  const blockedStdio = spawnSync(
    process.execPath,
    [
      path.join(scripts, "canvas_registry.mjs"),
      "--add",
      "--id",
      "blocked-stdio",
      "--label",
      "未授权 stdio",
      "--provider",
      "blocked",
      "--workspace",
      "canvas",
      "--board",
      "board-blocked",
      "--command",
      process.execPath,
      "--args",
      "[]",
    ],
    { encoding: "utf8", windowsHide: true, env: { ...process.env } },
  );
  assert.notEqual(blockedStdio.status, 0);
  assert.match(blockedStdio.stderr, /allow-stdio-command/);

  const codexAdded = await runCli([
    "--add",
    "--id",
    "codex-canvas",
    "--label",
    "Codex 配置画布",
    "--provider",
    "codex-canvas",
    "--workspace",
    "canvas",
    "--board",
    "board-codex",
    "--web-url",
    "https://canvas.example.com/codex-board",
    "--model-probe-urls",
    '{"video":"https://canvas.example.com/codex-board?panel=models&media=video"}',
    "--codex-server",
    "mock-codex",
    "--generation-submit",
    "computer-use",
  ]);
  assert.equal(codexAdded.status, 0, `${codexAdded.stdout}\n${codexAdded.stderr}`);
  const codexEntry = readRegistry().canvases.find((item) => item.id === "codex-canvas");
  assert.equal(codexEntry.mcp.server, "mock-codex");
  assert.equal(codexEntry.role, "canvas");
  assert.equal(codexEntry.generation_submit, "computer-use");
  assert.equal(codexEntry.web_url, "https://canvas.example.com/codex-board");
  assert.equal(
    codexEntry.model_probe_urls.video,
    "https://canvas.example.com/codex-board?panel=models&media=video",
  );
  assert.equal(codexEntry.mcp.url, undefined);
  assert.equal(JSON.stringify(codexEntry).includes("test-token"), false);

  const appCanvasAdded = await runCli([
    "--add",
    "--id",
    "app-canvas",
    "--label",
    "独立应用画布",
    "--provider",
    "app-canvas",
    "--workspace",
    "canvas",
    "--board",
    "board-app",
    "--codex-server",
    "mock-codex",
    "--app-id",
    "C:\\Apps\\Editor.exe",
    "--window-title",
    "Editor",
    "--generation-submit",
    "computer-use",
  ]);
  assert.equal(appCanvasAdded.status, 0, `${appCanvasAdded.stdout}\n${appCanvasAdded.stderr}`);
  const appCanvasEntry = readRegistry().canvases.find((item) => item.id === "app-canvas");
  assert.equal(appCanvasEntry.ui_target, "app");
  assert.equal(appCanvasEntry.app.id, "C:\\Apps\\Editor.exe");
  assert.equal(appCanvasEntry.app.window_title, "Editor");
  selectCanvas("app-canvas");
  const appCanvasProject = path.join(root, "app-canvas-project");
  fs.mkdirSync(path.join(appCanvasProject, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(appCanvasProject, "00_producer/project.json"),
    JSON.stringify({ title: "应用画布" }, null, 2),
  );
  applySelection(appCanvasProject, { force: true });
  const appCanvasConfig = JSON.parse(
    fs.readFileSync(path.join(appCanvasProject, "00_producer/project.json"), "utf8"),
  );
  assert.equal(appCanvasConfig.canvas.ui_target, "app");
  assert.equal(appCanvasConfig.canvas.app.id, "C:\\Apps\\Editor.exe");
  assert.deepEqual(canvasSelectionProblems(appCanvasProject), []);
  const appNewProject = path.join(root, "app-new-project");
  const appCreated = spawnSync(
    process.execPath,
    [path.join(scripts, "new_project.mjs"), "--dir", appNewProject, "--title", "注册表应用画布", "--canvas-from-registry"],
    { encoding: "utf8", windowsHide: true, env: { ...process.env } },
  );
  assert.equal(appCreated.status, 0, `${appCreated.stdout}\n${appCreated.stderr}`);
  const appNewConfig = JSON.parse(
    fs.readFileSync(path.join(appNewProject, "00_producer/project.json"), "utf8"),
  );
  assert.equal(appNewConfig.canvas.ui_target, "app");
  assert.equal(appNewConfig.canvas.app.id, "C:\\Apps\\Editor.exe");
  assert.deepEqual(canvasSelectionProblems(appNewProject), []);
  selectCanvas("mock-canvas");

  const sourceAdded = await runCli([
    "--add-source",
    "--id",
    "external-source",
    "--label",
    "外部生成源",
    "--provider",
    "external",
    "--codex-server",
    "mock-draft",
    "--web-url",
    "https://source.example.com/ui",
    "--model-probe-urls",
    '{"image":"https://source.example.com/ui?panel=image","video":"https://source.example.com/ui?panel=video"}',
  ]);
  assert.equal(sourceAdded.status, 0, `${sourceAdded.stdout}\n${sourceAdded.stderr}`);
  const sourceEntry = readRegistry().generation_sources.find(
    (item) => item.id === "external-source",
  );
  assert.equal(sourceEntry.role, "generation-source");
  assert.equal(sourceEntry.contract_role, "draft");
  assert.equal(sourceEntry.web_url, "https://source.example.com/ui");
  assert.equal(
    sourceEntry.model_probe_urls.video,
    "https://source.example.com/ui?panel=video",
  );
  assert.equal(
    readRegistry().selection.id,
    "mock-canvas",
    "添加/选择生成源不能改动画布选择",
  );

  const appSourceAdded = await runCli([
    "--add-source",
    "--id",
    "app-source",
    "--label",
    "独立应用生成源",
    "--provider",
    "app-external",
    "--app-id",
    "F:\\Apps\\Canvas.exe",
    "--window-title",
    "Canvas Board",
    "--launch-app",
  ]);
  assert.equal(appSourceAdded.status, 0, `${appSourceAdded.stdout}\n${appSourceAdded.stderr}`);
  const appSourceEntry = readRegistry().generation_sources.find(
    (item) => item.id === "app-source",
  );
  assert.equal(appSourceEntry.ui_target, "app");
  assert.equal(appSourceEntry.app.id, "F:\\Apps\\Canvas.exe");
  assert.equal(appSourceEntry.app.window_title, "Canvas Board");
  assert.equal(appSourceEntry.app.launch, true);
  assert.equal(appSourceEntry.web_url, undefined);
  assert.equal(appSourceEntry.contract_role, "external");
  assert.deepEqual(appSourceEntry.mcp, {});

  const pureWebSource = await runCli([
    "--add-source",
    "--id",
    "pure-web-source",
    "--label",
    "纯网页生成源",
    "--provider",
    "pure-web",
    "--web-url",
    "https://pure.example.com/ui",
  ]);
  assert.equal(pureWebSource.status, 0, `${pureWebSource.stdout}\n${pureWebSource.stderr}`);
  const pureWebEntry = readRegistry().generation_sources.find(
    (item) => item.id === "pure-web-source",
  );
  assert.equal(pureWebEntry.ui_target, "web");
  assert.equal(pureWebEntry.contract_role, "external");
  assert.deepEqual(pureWebEntry.mcp, {});

  const missingAppSource = await runCli([
    "--add-source",
    "--id",
    "missing-app-source",
    "--label",
    "缺应用目标",
    "--provider",
    "app-external",
    "--codex-server",
    "mock-draft",
    "--ui-target",
    "app",
  ]);
  assert.notEqual(missingAppSource.status, 0);
  assert.match(missingAppSource.stderr, /--app-id/);

  const appSourceSelected = await runCli(["--select-source", "app-source"]);
  assert.equal(appSourceSelected.status, 0, `${appSourceSelected.stdout}\n${appSourceSelected.stderr}`);
  const appSourceProject = path.join(root, "app-source-project");
  fs.mkdirSync(path.join(appSourceProject, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(appSourceProject, "00_producer/project.json"),
    JSON.stringify({ title: "应用生成源", canvas: { provider: "mock", workspace: "canvas", board: "board-a" } }, null, 2),
  );
  applySelection(appSourceProject, { force: true });
  const appSourceConfig = JSON.parse(
    fs.readFileSync(path.join(appSourceProject, "00_producer/project.json"), "utf8"),
  );
  assert.equal(appSourceConfig.generation_source.ui_target, "app");
  assert.equal(appSourceConfig.generation_source.app.id, "F:\\Apps\\Canvas.exe");
  assert.equal(appSourceConfig.generation_source.web_url, undefined);
  assert.deepEqual(canvasSelectionProblems(appSourceProject), []);

  const sourceSelected = await runCli(["--select-source", "external-source"]);
  assert.equal(sourceSelected.status, 0, `${sourceSelected.stdout}\n${sourceSelected.stderr}`);
  const sourceProject = path.join(root, "source-project");
  fs.mkdirSync(path.join(sourceProject, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(sourceProject, "00_producer/project.json"),
    JSON.stringify({ title: "生成源应用", canvas: { provider: "mock", workspace: "canvas", board: "board-a" } }, null, 2),
  );
  const sourceApplied = applySelection(sourceProject, { force: true });
  assert.equal(sourceApplied.generation_source.id, "external-source");
  const sourceConfig = JSON.parse(
    fs.readFileSync(path.join(sourceProject, "00_producer/project.json"), "utf8"),
  );
  assert.equal(sourceConfig.canvas.provider, "mock");
  assert.equal(sourceConfig.generation_source.id, "external-source");
  assert.equal(sourceConfig.generation_source.submit, "computer-use");
  assert.deepEqual(canvasSelectionProblems(sourceProject), []);

  const noWebSource = await runCli([
    "--add-source",
    "--id",
    "no-web-source",
    "--label",
    "缺网页端",
    "--provider",
    "external",
    "--codex-server",
    "mock-draft",
  ]);
  assert.notEqual(noWebSource.status, 0);
  assert.match(noWebSource.stderr, /--web-url/);

  const unsafeSource = await runCli([
    "--add-source",
    "--id",
    "unsafe-source",
    "--label",
    "不安全网页端",
    "--provider",
    "external",
    "--codex-server",
    "mock-draft",
    "--web-url",
    "https://source.example.com/ui?token=should-not-persist",
  ]);
  assert.notEqual(unsafeSource.status, 0);
  assert.match(unsafeSource.stderr, /含凭据/);

  const limitedAdded = await runCli([
    "--add",
    "--id",
    "draft-canvas",
    "--label",
    "草稿模型源",
    "--provider",
    "draft-canvas",
    "--workspace",
    "canvas",
    "--board",
    "board-draft",
    "--codex-server",
    "mock-draft",
  ]);
  assert.notEqual(limitedAdded.status, 0);
  assert.match(limitedAdded.stderr, /model_source\.mjs/);
  assert.equal(readRegistry().canvases.some((item) => item.id === "draft-canvas"), false);

  const offlineAdded = await runCli([
    "--add",
    "--id",
    "offline-canvas",
    "--label",
    "离线画布",
    "--provider",
    "offline-canvas",
    "--workspace",
    "canvas",
    "--board",
    "board-offline",
    "--codex-server",
    "mock-offline",
  ]);
  assert.notEqual(offlineAdded.status, 0);
  assert.match(offlineAdded.stderr, /无法验证/);

  const blockedCodexStdio = spawnSync(
    process.execPath,
    [
      path.join(scripts, "canvas_registry.mjs"),
      "--add",
      "--id",
      "codex-stdio",
      "--label",
      "Codex stdio 画布",
      "--provider",
      "codex-stdio",
      "--workspace",
      "canvas",
      "--board",
      "board-codex-stdio",
      "--codex-server",
      "mock-stdio-codex",
    ],
    { encoding: "utf8", windowsHide: true, env: { ...process.env } },
  );
  assert.notEqual(blockedCodexStdio.status, 0);
  assert.match(blockedCodexStdio.stderr, /allow-stdio-command/);
  console.log("canvas-registry：历史候选、token 脱敏、选择、应用与新建项目均通过");
} finally {
  fullServer.close();
  draftServer.close();
  delete process.env.AI_FILM_CANVAS_REGISTRY;
  delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousCodexHome;
  fs.rmSync(root, { recursive: true, force: true });
}
