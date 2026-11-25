import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-preflight-environment-"));
const script = path.join(scripts, "preflight_environment.mjs");
try {
  const offline = spawnSync(process.execPath, [script, "--skip-toonflow", "--report", path.join(root, "offline.json")], { encoding: "utf8", windowsHide: true });
  assert.equal(offline.status, 0, offline.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "offline.json"), "utf8")).passed, true);
  const unavailable = spawnSync(process.execPath, [script, "--report", path.join(root, "unavailable.json")], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" },
  });
  assert.equal(unavailable.status, 2, unavailable.stdout);
  const report = JSON.parse(fs.readFileSync(path.join(root, "unavailable.json"), "utf8"));
  assert.equal(report.passed, false);
  assert.equal(report.checks.find((check) => check.name === "toonflow-mcp").status, "failed");
  console.log("preflight-environment.test：全部通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
