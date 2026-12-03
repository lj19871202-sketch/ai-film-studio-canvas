import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  codexMcpServerConfig,
  listCodexMcpServers,
  readCodexMcpServer,
} from "../lib/codex-mcp-config.mjs";
import { canvasConfigOf, sanitizeMcpConfig } from "../lib/canvas-provider.mjs";
import { canvasCredentialProblems } from "../lib/canvas-registry.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-codex-mcp-"));
const previousCodexHome = process.env.CODEX_HOME;
const previousProviders = process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
process.env.CODEX_HOME = root;
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");
process.env.MOCK_CANVAS_MCP_TOKEN = "env-token-value";

try {
  fs.writeFileSync(
    path.join(root, "config.toml"),
    `[mcp_servers.http-canvas]
url = "http://127.0.0.1:9/mcp"
http_headers = { "Authorization" = "Bearer header-token", "X-Trace" = "ok" }

[mcp_servers.env-canvas]
url = "http://127.0.0.1:9/mcp"
bearer_token_env_var = "MOCK_CANVAS_MCP_TOKEN"

[mcp_servers.literal-token]
url = "http://127.0.0.1:9/mcp"
bearer_token_env_var = "sk-literal-token"

[mcp_servers.stdio-canvas]
command = "node"
args = ["server.mjs", "--flag"]

[mcp_servers.stdio-canvas.env]
LOG_LEVEL = "info"
`,
  );

  assert.deepEqual(listCodexMcpServers().sort(), [
    "env-canvas",
    "http-canvas",
    "literal-token",
    "stdio-canvas",
  ]);
  const http = readCodexMcpServer("http-canvas");
  assert.equal(http.url, "http://127.0.0.1:9/mcp");
  assert.equal(http.token, "header-token");
  assert.equal(http.headers["X-Trace"], "ok");
  assert.equal(readCodexMcpServer("env-canvas").token, "env-token-value");
  assert.equal(readCodexMcpServer("literal-token").token, "sk-literal-token");
  assert.deepEqual(readCodexMcpServer("stdio-canvas").args, ["server.mjs", "--flag"]);
  assert.equal(readCodexMcpServer("stdio-canvas").env.LOG_LEVEL, "info");
  assert.deepEqual(codexMcpServerConfig("http-canvas"), {
    url: "http://127.0.0.1:9/mcp",
    headers: { Authorization: "Bearer header-token", "X-Trace": "ok" },
    token: "header-token",
  });

  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "00_producer/project.json"),
    JSON.stringify({
      canvas: {
        provider: "generic",
        workspace: "canvas",
        board: "board-a",
        mcp: { server: "http-canvas" },
      },
    }),
  );
  const config = canvasConfigOf(project);
  assert.equal(config.codexServer, "http-canvas");
  assert.equal(config.codexServerResolved, true);
  assert.equal(config.mcp.url, "http://127.0.0.1:9/mcp");
  assert.equal(config.mcp.token, "header-token");
  const safe = sanitizeMcpConfig(config.mcp);
  assert.equal(safe.mcp.token, undefined);
  assert.equal(safe.mcp.headers.Authorization, undefined);
  assert.equal(safe.mcp.server, "http-canvas");
  assert.deepEqual(canvasCredentialProblems(project), []);

  const missing = path.join(root, "missing");
  fs.mkdirSync(path.join(missing, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(missing, "00_producer/project.json"),
    JSON.stringify({ canvas: { provider: "generic", mcp: { server: "not-configured" } } }),
  );
  const missingConfig = canvasConfigOf(missing);
  assert.equal(missingConfig.codexServerResolved, false);
  assert.equal(missingConfig.mcp.url, undefined);

  console.log("codex-mcp-config：server 引用、HTTP/stdio、env 与 token 解析均通过");
} finally {
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousCodexHome;
  if (previousProviders === undefined) delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  else process.env.AI_FILM_CANVAS_PROVIDERS_FILE = previousProviders;
  delete process.env.MOCK_CANVAS_MCP_TOKEN;
  fs.rmSync(root, { recursive: true, force: true });
}
