#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { channelContractOf, storyboardContractIssues } from "../lib/channel-gate.mjs";
import { creationGateProblems } from "../lib/creation-gates.mjs";
import { findStyle } from "../lib/style-library.mjs";
import { styleGateProblems } from "../lib/style-gate.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-style-gate-"));

function run(extra) {
  return spawnSync(process.execPath, [path.join(scripts, "pick_style.mjs"), ...extra], {
    encoding: "utf8",
    windowsHide: true,
  });
}

function read(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

try {
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(root, "03_direction"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify({ brief_status: "confirmed", genre: "悬疑" }),
  );
  fs.writeFileSync(path.join(root, "03_direction/visual-bible.json"), "{}\n");

  assert.match(styleGateProblems(root).join("\n"), /尚未确认/);
  assert.match(creationGateProblems(root).problems.join("\n"), /尚未确认/);

  const choice = run(["--project", root]);
  assert.equal(choice.status, 2, "候选卡必须停在用户选择，不能自动锁定");
  assert.match(choice.stdout, /导演风格选择/);
  assert.match(choice.stdout, /1\./);
  assert.match(choice.stdout, /2\./);
  assert.match(choice.stdout, /3\./);

  const entry = findStyle("realistic-suspense-cool") || findStyle("悬疑") || findStyle("");
  assert.ok(entry);
  // 没有 --from-user 时不能把 Agent 自选写成“用户选择”。
  const noProof = run(["--project", root, "--show", entry.id, "--apply", root]);
  assert.equal(noProof.status, 1, "缺 --from-user 必须拒绝写 user 记录");
  assert.match(noProof.stderr, /必须来自用户/);
  assert.equal(
    fs.existsSync(path.join(root, "03_direction/style-choice.json")),
    false,
    "被拒绝时不应留下确认记录",
  );

  const confirmed = run([
    "--project", root, "--show", entry.id, "--apply", root, "--from-user",
  ]);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(read("03_direction/style-choice.json").status, "confirmed");
  assert.equal(read("03_direction/style-choice.json").source, "user");
  assert.deepEqual(styleGateProblems(root), []);

  const other = findStyle("black-white-ink");
  assert.ok(other && other.id !== entry.id);
  const conflict = run([
    "--project", root, "--show", other.id, "--apply", root, "--from-user",
  ]);
  assert.equal(conflict.status, 1, "换风格必须显式 --force");

  const forced = run([
    "--project", root, "--show", other.id, "--apply", root, "--force", "--from-user",
    "--note", "按新导演风格复审分镜",
  ]);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(read("03_direction/visual-bible.json").style.style_ref, other.id);

  const tampered = read("03_direction/style-choice.json");
  tampered.style_ref = entry.id;
  fs.writeFileSync(path.join(root, "03_direction/style-choice.json"), JSON.stringify(tampered));
  assert.match(styleGateProblems(root).join("\n"), /不一致/);
  run(["--project", root, "--show", other.id, "--apply", root, "--force", "--from-user"]);

  const config = {
    channel_status: "confirmed",
    channels: {
      route: "B",
      status: "confirmed",
      image_model: "image/test",
    },
  };
  const firstContract = channelContractOf(config, root);
  const board = { channel_contract: firstContract, shots: [] };
  assert.deepEqual(storyboardContractIssues(board, config, root), []);
  const later = read("03_direction/style-choice.json");
  later.confirmed_at = new Date(Date.now() + 1000).toISOString();
  fs.writeFileSync(path.join(root, "03_direction/style-choice.json"), JSON.stringify(later));
  assert.match(
    storyboardContractIssues(board, config, root).map((item) => item.code).join(","),
    /style-changed|channel-changed/,
    "风格确认版本变化必须让旧分镜封印失效",
  );

  console.log("style-gate.test：全部通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
