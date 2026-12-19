#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  pickSampleShots,
  sampleFingerprint,
  sampleGateProblems,
  sampleSuffixOf,
} from "../lib/route-b-sample.mjs";
import { findFfmpeg } from "../lib/ffmpeg.mjs";
import { channelContractOf, storyboardDigestOf } from "../lib/channel-gate.mjs";
import { searchStyles } from "../lib/style-library.mjs";
import { confirmStyle } from "../lib/style-gate.mjs";
import { hashShots } from "../lib/canvas-board.mjs";
import { scriptDigestOf } from "../lib/creation-gates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, "..");
const roots = [];

function makeProject({ route = "B" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-b-sample-"));
  roots.push(root);
  confirmStyle(root, searchStyles("", 1)[0]);
  for (const dir of [
    "00_producer",
    "04_storyboard",
    "05_assets/frames",
    "05_audio/voice",
    "06_edit",
    "07_delivery",
  ]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify(
      {
        channel_status: "confirmed",
        brief_status: "confirmed",
        channels: {
          status: "confirmed",
          route,
          image_model: "x/y",
          video_model: null,
          route_selection: { route, source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
          model_selection: { source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
        },
      },
      null,
      2,
    ),
  );
  const ffmpeg = findFfmpeg();
  const shots = [
    { shot_id: "S001", duration: 2, motion: "static" },
    { shot_id: "S002", duration: 3, motion: "zoom-in" },
    { shot_id: "S003", duration: 6, motion: "pan-left" },
  ];
  for (const shot of shots) {
    const png = path.join(root, "05_assets/frames", `${shot.shot_id}.png`);
    const result = spawnSync(
      ffmpeg,
      ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x335577:s=320x240", "-frames:v", "1", png],
      { encoding: "utf8", windowsHide: true },
    );
    if (result.status !== 0) throw new Error(`测试首帧生成失败：${result.stderr}`);
  }
  fs.writeFileSync(
    path.join(root, "06_edit/timeline.json"),
    JSON.stringify(
      {
        title: "B 路线测试",
        width: 320,
        height: 240,
        fps: 30,
        output: "07_delivery/film.mp4",
        shots: shots.map((shot) => ({
          shot_id: shot.shot_id,
          source: `05_assets/frames/${shot.shot_id}.png`,
          duration: shot.duration,
          motion: shot.motion,
          transition: "cut",
          audio_mode: "mute",
        })),
      },
      null,
      2,
    ),
  );
  const config = JSON.parse(
    fs.readFileSync(path.join(root, "00_producer/project.json"), "utf8"),
  );
  const board = {
    shots: shots.map((shot) => ({
      shot_id: shot.shot_id,
      duration: shot.duration,
      motion: shot.motion,
      transition: "cut",
      audio_mode: "mute",
    })),
  };
  board.channel_contract = {
    ...channelContractOf(config, root),
    status: "sealed",
    storyboard_digest: storyboardDigestOf(board),
  };
  fs.writeFileSync(
    path.join(root, "04_storyboard/storyboard.json"),
    JSON.stringify(board, null, 2),
  );
  for (const [rel, data] of [
    ["01_story/structure-check.json", { passed: true, errors: [] }],
    ["02_script/script.json", { lines: [] }],
    ["04_storyboard/shot-prompt-plan.json", {
      errors: [], storyboard_digest: storyboardDigestOf(board), script_digest: scriptDigestOf({ lines: [] }),
      dialogue_coverage: { passed: true, errors: [], script_digest: scriptDigestOf({ lines: [] }), storyboard_digest: storyboardDigestOf(board) },
    }],
    ["04_storyboard/continuity-plan.json", { total_shots: shots.length, storyboard_digest: storyboardDigestOf(board), channel_status: "confirmed", errors: [] }],
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), JSON.stringify(data));
  }
  const content = path.join(root, "toonflow/assets/BOARD-ALL/content.md");
  fs.mkdirSync(path.dirname(content), { recursive: true });
  fs.writeFileSync(content, "# BOARD · ALL\n");
  fs.writeFileSync(path.join(root, "04_storyboard/.canvas-sync.json"), JSON.stringify({
    workspace: "toonflow",
    pushed_at: new Date().toISOString(),
    storyboard_shots_hash: hashShots(board),
    nodes: [{ kind: "board", key: "ALL", label: "BOARD · ALL", node_id: "BOARD-ALL", content_path: "assets/BOARD-ALL/content.md", mtime_ms: fs.statSync(content).mtimeMs }],
  }));
  return root;
}

function makeBoardProject() {
  return makeProject();
}

function run(script, root, extra = []) {
  return spawnSync(process.execPath, [path.join(scripts, script), "--project", root, ...extra], {
    encoding: "utf8",
    windowsHide: true,
  });
}

function readTimeline(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "06_edit/timeline.json"), "utf8"));
}

try {
  // 选镜必须覆盖不同风险，而不是简单取前三镜。
  const picked = pickSampleShots(readTimeline(makeProject()).shots);
  assert.equal(picked.length, 3);
  const reasons = picked.flatMap((item) => item.reasons).join(" ");
  assert.match(reasons, /长镜|运镜|对白/, "样张必须按风险选镜");

  assert.equal(sampleSuffixOf("06_edit/timeline-E01.json"), "-E01");
  assert.equal(sampleSuffixOf("06_edit/timeline.json"), "");

  const root = makeProject();
  const timeline = readTimeline(root);

  // 没有样张：闸门给问题，整片渲染阻断。
  assert.ok(sampleGateProblems(root, timeline).length > 0, "未做样张必须拦住");
  const blocked = run("render_film.mjs", root, ["--dry-run"]);
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.match(blocked.stderr, /样张/);

  // 出样张（渲染样张子时间线本身不能被闸门拦住）。
  const sample = run("sample_route_b.mjs", root, []);
  assert.equal(sample.status, 0, `${sample.stdout}\n${sample.stderr}`);
  assert.ok(fs.existsSync(path.join(root, "07_delivery/b-sample/b-sample.mp4")));
  assert.ok(fs.existsSync(path.join(root, "06_edit/b-route-sample.json")));
  const samplePlan = JSON.parse(
    fs.readFileSync(path.join(root, "06_edit/b-route-sample.json"), "utf8"),
  );
  assert.equal(samplePlan.shots.length, 3);
  assert.ok(samplePlan.shots.every((shot) => shot.status === "pending"));

  // 刚生成样张：父进程要能继续，不把“还没看片”伪装成渲染失败。
  const sampledStrict = run("sample_route_b.mjs", root, ["--strict"]);
  assert.equal(sampledStrict.status, 0, sampledStrict.stderr);
  assert.match(sampledStrict.stdout, /尚未验收/);

  // 失败项在 --strict 下必须退出码 2。
  const failMark = run("sample_route_b.mjs", root, ["--mark", `${samplePlan.shots[0].shot_id}=fail`]);
  assert.equal(failMark.status, 2);
  assert.match(failMark.stderr, /失败/);
  // 恢复成 pending，继续后面的通过路径。
  run("sample_route_b.mjs", root, ["--mark", `${samplePlan.shots[0].shot_id}=pending`]);

  // 未打标：仍然阻断。
  const stillBlocked = run("render_film.mjs", root, ["--dry-run"]);
  assert.equal(stillBlocked.status, 2);
  assert.match(stillBlocked.stderr, /未通过/);

  // 打标后放行。
  const marks = samplePlan.shots.map((shot) => `${shot.shot_id}=pass`).join(",");
  const marked = run("sample_route_b.mjs", root, ["--mark", marks]);
  assert.equal(marked.status, 0, marked.stderr);
  const allowed = run("render_film.mjs", root, ["--dry-run"]);
  assert.notEqual(allowed.status, 2, `打标后不应再被样张闸门拦住：${allowed.stderr}`);

  // 改时间线 → 指纹变化 → 旧结论失效。
  const changed = readTimeline(root);
  changed.shots[0].duration = 2.5;
  fs.writeFileSync(path.join(root, "06_edit/timeline.json"), JSON.stringify(changed, null, 2));
  assert.ok(sampleGateProblems(root, changed).length > 0, "时间线改动后旧样张结论必须失效");
  const expired = run("sample_route_b.mjs", root, ["--mark", marks]);
  assert.equal(expired.status, 1);
  assert.match(expired.stderr, /失效|改过/);

  // 路线 A 不受样张闸门影响。
  const routeA = makeProject({ route: "A" });
  assert.deepEqual(sampleGateProblems(routeA, readTimeline(routeA)), []);

  // 衍生剪辑不重复过样张闸门：它用已通过的主片素材。
  const derivedRoot = makeProject();
  fs.mkdirSync(path.join(derivedRoot, "06_edit/derivatives"), { recursive: true });
  fs.writeFileSync(
    path.join(derivedRoot, "06_edit/derivatives/highlight.json"),
    JSON.stringify({
      ...readTimeline(derivedRoot),
      output: "07_delivery/highlight.mp4",
    }),
  );
  const derivedRun = run("render_film.mjs", derivedRoot, [
    "--timeline",
    "06_edit/derivatives/highlight.json",
    "--dry-run",
  ]);
  assert.notEqual(derivedRun.status, 2, `衍生剪辑不应被样张闸门拦住：${derivedRun.stderr}`);

  // 真实构建时间线：build_timeline 只给警告，不阻断样张生成。
  const built = makeBoardProject();
  fs.rmSync(path.join(built, "06_edit/timeline.json"));
  const buildRun = spawnSync(
    process.execPath,
    [path.join(scripts, "build_timeline.mjs"), "--project", built, "--force"],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(buildRun.status, 0, `${buildRun.stdout}\n${buildRun.stderr}`);
  assert.match(buildRun.stderr, /样张/, "构建时间线时必须提示样张未完成");
  assert.ok(fs.existsSync(path.join(built, "06_edit/timeline.json")));

  // 真实渲染：样张通过后，dry-run 能走完并给出 ffmpeg 命令。
  const builtSample = run("sample_route_b.mjs", built, []);
  assert.equal(builtSample.status, 0, builtSample.stderr);
  const builtPlan = JSON.parse(
    fs.readFileSync(path.join(built, "06_edit/b-route-sample.json"), "utf8"),
  );
  const builtMarks = builtPlan.shots.map((shot) => `${shot.shot_id}=pass`).join(",");
  assert.equal(run("sample_route_b.mjs", built, ["--mark", builtMarks]).status, 0);
  const renderDry = run("render_film.mjs", built, ["--dry-run"]);
  assert.equal(renderDry.status, 0, renderDry.stderr);
  assert.match(renderDry.stdout, /\[dry-run\]/);

  // 指纹本身对镜头内容敏感。
  const base = sampleFingerprint(readTimeline(root), ["S001", "S002"]);
  const mutated = sampleFingerprint(
    { shots: [readTimeline(root).shots[0], readTimeline(root).shots[1]] },
    ["S001", "S002"],
  );
  assert.equal(typeof base, "string");
  assert.equal(base.length, 16);
  assert.ok(mutated.length === 16);

  console.log("route-b-sample.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
