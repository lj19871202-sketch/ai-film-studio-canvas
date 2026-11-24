#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-long-episode-"));

function run(script, args) {
  return spawnSync(process.execPath, [path.join(scripts, script), ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
}

try {
  const structure = {
    enabled: true,
    format: "short",
    title: "三十分钟单片",
    episodes: 1,
    episode_duration: 1800,
    selling_point: "长片由多个生成片段剪辑",
    audience_surrogate: "主角",
    payoff_target: "真相揭晓",
    engine: "持续调查",
    promise: { opening: "发现疑点", final_payoff: "完成调查" },
    settlements: [
      { at_ratio: 0.3, change: "主角找到调查方向" },
      { at_ratio: 0.9, change: "主角公开真相" },
    ],
  };
  const structureFile = path.join(root, "structure.json");
  fs.writeFileSync(structureFile, JSON.stringify(structure));
  const longEpisode = run("plan_structure.mjs", ["--file", structureFile, "--no-write"]);
  assert.equal(longEpisode.status, 0, longEpisode.stdout + longEpisode.stderr);

  structure.episode_duration = 0;
  fs.writeFileSync(structureFile, JSON.stringify(structure));
  const invalidEpisode = run("plan_structure.mjs", ["--file", structureFile, "--no-write"]);
  assert.equal(invalidEpisode.status, 2);
  assert.match(invalidEpisode.stdout, /episode_duration 必须是正数/);

  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify({ title: "长片", target_duration: 1800 }),
  );
  const source = path.join(root, "source.txt");
  fs.writeFileSync(source, "第一章\n主角发现疑点，继续调查并面对对手。".repeat(100));
  const adaptation = run("plan_adaptation.mjs", [
    "--project", root, "--source", source, "--duration", "1800",
  ]);
  assert.equal(adaptation.status, 0, adaptation.stdout + adaptation.stderr);
  const plan = JSON.parse(
    fs.readFileSync(path.join(root, "01_story/adaptation-plan.json"), "utf8"),
  );
  assert.equal(plan.recommended.episode_duration, 1800);

  console.log("episode-duration.test.mjs: ok（长单集可规划；单镜上限仍由 plan_continuity 按模型校验）");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
