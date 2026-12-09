import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("blocked human-diagnosis issue prevents a new paid retry request", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-auth-guard-"));
  try {
    fs.mkdirSync(path.join(project, "07_delivery/reviews"), { recursive: true });
    fs.writeFileSync(path.join(project, "07_delivery/reviews/issue-ledger.json"), JSON.stringify({
      schema_version: 1,
      issues: [{ issue_id: "ISS-S001", shot_id: "S001", status: "blocked_for_human_review", escalation: "codex_deep_diagnosis" }],
    }));
    const result = spawnSync(process.execPath, [
      path.join(scripts, "generation_authorize.mjs"),
      "--project", project,
      "--request",
      "--shot", "S001",
      "--prompt", "candidate prompt",
      "--by", "operator",
    ], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /人工深度诊断/);
    assert.equal(fs.existsSync(path.join(project, "07_delivery/reviews/generation-authorizations.json")), false);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});
