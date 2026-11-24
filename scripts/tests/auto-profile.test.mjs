#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectProjectProfile,
  requiresSeriesStructure,
  writeAutoProfile,
} from "../lib/auto-profile.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, "..");
const roots = [];

function makeProject({ project = {}, structure = null, storyboard = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-profile-"));
  roots.push(root);
  for (const dir of ["00_producer", "01_story", "04_storyboard", "06_edit", "07_delivery"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify(
      {
        title: "测试片",
        episodes: 1,
        brief_status: "confirmed",
        input_mode: "auto",
        ...project,
      },
      null,
      2,
    ),
  );
  if (structure !== null) {
    fs.writeFileSync(
      path.join(root, "01_story/structure.json"),
      JSON.stringify(structure, null, 2),
    );
  }
  if (storyboard !== null) {
    fs.writeFileSync(
      path.join(root, "04_storyboard/storyboard.json"),
      JSON.stringify(storyboard, null, 2),
    );
  }
  return root;
}

function run(script, args) {
  return spawnSync(process.execPath, [path.join(scripts, script), ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
}

try {
  // 多集 → 系列；单集且命中品牌词 → 品牌；口播 → 口播；普通单集 → 单支。
  const series = makeProject({ project: { episodes: 3, series: true } });
  assert.equal(detectProjectProfile(series).profile, "series");
  assert.equal(requiresSeriesStructure("series"), true);

  // `series` 是立项时由集数派生的标记。集数明确为 1 时，旧标记不能反向
  // 把项目判成系列；否则改集数后会无端触发结构闸门。
  const staleSeries = makeProject({
    project: {
      title: "三分钟看懂这个知识点",
      genre: "口播知识",
      episodes: 1,
      series: true,
    },
  });
  assert.equal(detectProjectProfile(staleSeries).profile, "talking");
  const staleCheck = run("plan_structure.mjs", [
    "--project",
    staleSeries,
    "--require",
  ]);
  assert.equal(staleCheck.status, 0, staleCheck.stderr);

  // 没有集数时，series 声明仍是合法的系列信号。
  const declaredSeries = makeProject({
    project: {
      title: "长篇连载",
      genre: "都市悬疑",
      episodes: undefined,
      series: true,
    },
  });
  assert.equal(detectProjectProfile(declaredSeries).profile, "series");

  const brand = makeProject({
    project: {
      title: "新品上市品牌片",
      genre: "产品广告",
      episodes: 1,
      series: false,
    },
  });
  assert.equal(detectProjectProfile(brand).profile, "brand");
  assert.equal(requiresSeriesStructure("brand"), false);

  const talking = makeProject({
    project: {
      title: "三分钟看懂这个知识点",
      genre: "口播知识",
      episodes: 1,
      series: false,
    },
  });
  assert.equal(detectProjectProfile(talking).profile, "talking");

  const single = makeProject({
    project: { title: "雨夜归途", genre: "都市悬疑", episodes: 1, series: false },
  });
  assert.equal(detectProjectProfile(single).profile, "single");

  // project.json 损坏时不能写回，更不能覆盖成只剩 auto_profile。
  const broken = makeProject();
  fs.writeFileSync(path.join(broken, "00_producer/project.json"), "{ broken", "utf8");
  assert.equal(writeAutoProfile(broken), null);
  assert.equal(
    fs.readFileSync(path.join(broken, "00_producer/project.json"), "utf8"),
    "{ broken",
  );

  // 写入 auto_profile，且结构闸门对单支片输出"不适用"，不产生假失败。
  const written = writeAutoProfile(single);
  assert.equal(written.profile, "single");
  const config = JSON.parse(
    fs.readFileSync(path.join(single, "00_producer/project.json"), "utf8"),
  );
  assert.equal(config.auto_profile.profile, "single");
  assert.equal(config.auto_profile.fingerprint.length > 0, true);
  // 再写一次不能改文件：否则每次跑闸门都会刷新 project.json 的 mtime，
  // 下游基于时间戳的过期判断会被自己搅乱。
  const projectFile = path.join(single, "00_producer/project.json");
  const beforeWrite = fs.readFileSync(projectFile, "utf8");
  const beforeStat = fs.statSync(projectFile).mtimeMs;
  writeAutoProfile(single);
  assert.equal(fs.readFileSync(projectFile, "utf8"), beforeWrite);
  assert.equal(fs.statSync(projectFile).mtimeMs, beforeStat);

  const structureCheck = run("plan_structure.mjs", ["--project", single, "--require"]);
  assert.equal(structureCheck.status, 0, structureCheck.stderr);
  assert.match(structureCheck.stdout, /按片型免检/);
  const report = JSON.parse(
    fs.readFileSync(path.join(single, "01_story/structure-check.json"), "utf8"),
  );
  assert.equal(report.required, false);
  assert.equal(report.applicable, false);
  assert.equal(report.passed, true);

  // 系列片缺结构文件仍必须阻断。
  const missingSeries = makeProject({ project: { episodes: 2, series: true } });
  const blocked = run("plan_structure.mjs", ["--project", missingSeries, "--require"]);
  assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /找不到故事骨架/);

  // 任何脚本带 --profile 都必须被拒绝，避免手工指定或跳过片型。
  for (const args of [
    ["--profile", "single"],
    ["--profile=single"],
    ["--profile-skip"],
  ]) {
    const rejected = run("plan_structure.mjs", ["--project", single, ...args]);
    assert.equal(rejected.status, 1, `${args.join(" ")} 应被拒绝：${rejected.stdout}`);
    assert.match(rejected.stderr, /不支持 --profile/);
  }

  console.log("auto-profile.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
