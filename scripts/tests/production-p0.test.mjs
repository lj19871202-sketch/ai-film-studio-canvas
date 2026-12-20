#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { channelContractOf, storyboardDigestOf } from "../lib/channel-gate.mjs";
import { CONTENT_REVIEW_ITEMS, contentAcceptanceFileOf, contentAcceptanceProblems, masterContentAcceptanceProblems } from "../lib/content-acceptance.mjs";
import { findFfmpeg } from "../lib/ffmpeg.mjs";
import { WorkflowState, WORKFLOW_STAGES } from "../lib/workflow-state.mjs";
import { runScreening } from "../lib/quality-runner.mjs";
import { recordHuman } from "../lib/batch-acceptance.mjs";
import { mockReview, humanInput } from "./quality-fixture.mjs";
import { AUDIO_REVIEW_ITEMS } from "../lib/audio-qc.mjs";
import { searchStyles } from "../lib/style-library.mjs";
import { confirmStyle } from "../lib/style-gate.mjs";
import { hashShots } from "../lib/canvas-board.mjs";
import { scriptDigestOf } from "../lib/creation-gates.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = [];

function write(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2));
}

function makeProject(route = "A") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-p0-"));
  roots.push(root);
  confirmStyle(root, searchStyles("", 1)[0]);
  const config = {
    brief_status: "confirmed",
    aspect: "16:9", resolution: "720P", width: 1280, height: 720,
    channel_status: "confirmed",
    channels: {
      route,
      image_model: "image/test",
      video_model: route === "A" ? "video/test" : null,
      route_selection: { route, source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
      model_selection: { source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
    },
  };
  write(root, "00_producer/project.json", config);
  write(root, "01_story/structure-check.json", { passed: true, errors: [] });
  write(root, "02_script/script.json", { lines: [] });
  const board = {
    shots: [{ shot_id: "S001", duration: 2, link: { mode: "open" } }],
  };
  board.channel_contract = {
    ...channelContractOf(config, root),
    status: "sealed",
    storyboard_digest: storyboardDigestOf(board),
  };
  write(root, "04_storyboard/storyboard.json", board);
  write(root, "04_storyboard/shot-prompt-plan.json", {
    errors: [], storyboard_digest: storyboardDigestOf(board), script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: { passed: true, errors: [], script_digest: scriptDigestOf({ lines: [] }), storyboard_digest: storyboardDigestOf(board) },
  });
  write(root, "04_storyboard/continuity-plan.json", {
    total_shots: board.shots.length,
    storyboard_digest: storyboardDigestOf(board),
    channel_status: "confirmed",
    errors: [],
  });
  write(root, "toonflow/assets/BOARD-ALL/content.md", "# BOARD · ALL\n");
  write(root, "04_storyboard/.canvas-sync.json", {
    workspace: "toonflow",
    pushed_at: new Date().toISOString(),
    storyboard_shots_hash: hashShots(board),
    nodes: [{ kind: "board", key: "ALL", label: "BOARD · ALL", node_id: "BOARD-ALL", content_path: "assets/BOARD-ALL/content.md", mtime_ms: fs.statSync(path.join(root, "toonflow/assets/BOARD-ALL/content.md")).mtimeMs }],
  });
  write(root, "06_edit/timeline.json", {
    width: 320,
    height: 240,
    fps: 30,
    output: "07_delivery/film.mp4",
    shots: [{ shot_id: "S001", source: "05_assets/frames/S001.png", duration: 2 }],
  });
  write(root, "07_delivery/film.mp4", "test-film-v1");
  write(root, "07_delivery/qc-report.json", { checks: [] });
  return root;
}

function run(script, root, extra = []) {
  return spawnSync(process.execPath, [path.join(scripts, script), "--project", root, ...extra], {
    encoding: "utf8",
    windowsHide: true,
  });
}

function makeClip(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const result = spawnSync(findFfmpeg(), [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file,
  ], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
}

async function approveClips(root, ids) {
  write(root, "06_video/video-tasks.json", { tasks: ids.map(shot_id => ({ shot_id, status: "success", prompt: "测试片段" })) });
  const result = await runScreening(root, { review: mockReview });
  assert.deepEqual(result.errors, []);
  for (const ep of result.episodes) assert.ok(recordHuman(root, humanInput(ep)).ready);
}

try {
  const routeA = makeProject();
  const autoBlocked = run("auto_film.mjs", routeA, ["--allow-cards", "--no-derivatives"]);
  assert.equal(autoBlocked.status, 2, autoBlocked.stderr);
  assert.match(autoBlocked.stderr, /重新确认路线 B/);
  const timelineBlocked = run("build_timeline.mjs", routeA, ["--force"]);
  assert.equal(timelineBlocked.status, 2, timelineBlocked.stderr);
  assert.match(timelineBlocked.stderr, /缺 1 个视频片段/);
  const renderBlocked = run("render_film.mjs", routeA, ["--dry-run"]);
  assert.equal(renderBlocked.status, 2, renderBlocked.stderr);
  assert.match(renderBlocked.stderr, /缺 1 个视频片段/);
  write(routeA, "06_video/clips/S001.mp4", "clip");
  write(routeA, "06_edit/timeline.json", {
    width: 320,
    height: 240,
    fps: 30,
    output: "07_delivery/film.mp4",
    shots: [{ shot_id: "S001", source: "06_video/clips/S001.mp4", duration: 2 }],
  });
  const rendered = run("render_film.mjs", routeA, ["--dry-run"]);
  assert.equal(rendered.status, 2, rendered.stderr);
  assert.match(rendered.stderr, /缺少统一视频验收/);
  makeClip(path.join(routeA, "06_video/clips/S001.mp4"));
  await approveClips(routeA, ["S001"]);
  assert.equal(run("render_film.mjs", routeA, ["--dry-run"]).status, 0);
  const brokenSeal = JSON.parse(fs.readFileSync(path.join(routeA, "04_storyboard/storyboard.json"), "utf8"));
  delete brokenSeal.channel_contract;
  write(routeA, "04_storyboard/storyboard.json", brokenSeal);
  const renderGateBlocked = run("render_film.mjs", routeA, ["--dry-run"]);
  assert.equal(renderGateBlocked.status, 2, renderGateBlocked.stderr);
  assert.match(renderGateBlocked.stderr, /渠道封印/);
  const preview = run("render_film.mjs", routeA, ["--timeline", path.join(os.tmpdir(), "p0-preview.json"), "--dry-run"]);
  assert.equal(preview.status, 1, "项目外预览不执行正式入口闸门，但仍检查时间线存在");
  assert.doesNotMatch(preview.stderr, /渠道封印/);

  const unsealed = makeProject("B");
  const board = JSON.parse(fs.readFileSync(path.join(unsealed, "04_storyboard/storyboard.json"), "utf8"));
  delete board.channel_contract;
  write(unsealed, "04_storyboard/storyboard.json", board);
  const bypass = run("render_film.mjs", unsealed, ["--dry-run"]);
  assert.equal(bypass.status, 2, bypass.stderr);
  assert.match(bypass.stderr, /渠道封印/);

  const acceptance = makeProject();
  makeClip(path.join(acceptance, "06_video/clips/S001.mp4"));
  write(acceptance, "05_assets/frames/S001.png", "test-frame-v1");
  await approveClips(acceptance, ["S001"]);
  write(acceptance, "06_edit/timeline.json", {
    width: 320,
    height: 240,
    fps: 30,
    output: "07_delivery/film.mp4",
    shots: [{ shot_id: "S001", source: "06_video/clips/S001.mp4", duration: 2 }],
  });
  const pendingAuto = run("auto_film.mjs", acceptance, ["--no-derivatives"]);
  assert.equal(pendingAuto.status, 0, `${pendingAuto.stdout}\n${pendingAuto.stderr}`);
  assert.match(pendingAuto.stdout, /全部 pass 后，重跑本命令完成交付/);
  assert.equal(fs.existsSync(path.join(acceptance, "07_delivery/publish-kit.md")), false);
  const publishBlocked = run("build_publish_kit.mjs", acceptance);
  assert.equal(publishBlocked.status, 2, publishBlocked.stderr);
  assert.match(publishBlocked.stderr, /内容验收/);
  const pending = run("review_content.mjs", acceptance, ["--mark", "cold_goal=pass", "--note", "已看片"]);
  assert.equal(pending.status, 2, pending.stderr);
  assert.match(pending.stderr, /冷观众能说出核心阻碍：pending/);
  const marks = CONTENT_REVIEW_ITEMS.map(([id]) => `${id}=pass`).join(",");
  const firstTime = JSON.parse(fs.readFileSync(path.join(acceptance, "07_delivery/content-acceptance.json"))).checks.cold_goal.checked_at;
  for (const [id] of CONTENT_REVIEW_ITEMS.slice(1)) {
    const result = run("review_content.mjs", acceptance, ["--mark", `${id}=pass`, "--note", "分项看片复核"]);
    assert.equal(result.status, id === CONTENT_REVIEW_ITEMS.at(-1)[0] ? 0 : 2, result.stderr);
  }
  const passed = run("review_content.mjs", acceptance, ["--init"]);
  assert.equal(passed.status, 0, `${passed.stdout}\n${passed.stderr}`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(acceptance, "07_delivery/content-acceptance.json"))).checks.cold_goal.checked_at, firstTime);
  assert.deepEqual(contentAcceptanceProblems(acceptance, {
    film: "07_delivery/film.mp4",
    timeline: "06_edit/timeline.json",
    qc: "07_delivery/qc-report.json",
  }), []);
  assert.match(run("build_publish_kit.mjs", acceptance).stderr, /声音专项质检/);
  const audio = run("review_audio.mjs", acceptance, ["--mark", AUDIO_REVIEW_ITEMS.map(([id]) => `${id}=na`).join(","), "--note", "静音测试片"]);
  assert.equal(audio.status, 0, audio.stderr);
  const delivered = run("build_publish_kit.mjs", acceptance);
  assert.equal(delivered.status, 0, `${delivered.stdout}\n${delivered.stderr}`);
  assert.equal(fs.existsSync(path.join(acceptance, "07_delivery/publish-kit.md")), true);

  write(acceptance, "07_delivery/film.mp4", "test-film-v2");
  const stale = run("build_publish_kit.mjs", acceptance);
  assert.equal(stale.status, 2, stale.stderr);
  assert.match(stale.stderr, /已过期/);

  const seriesAuto = makeProject("A");
  const seriesConfig = JSON.parse(fs.readFileSync(path.join(seriesAuto, "00_producer/project.json"), "utf8"));
  seriesConfig.episodes = 2;
  write(seriesAuto, "00_producer/project.json", seriesConfig);
  const seriesBoard = {
    shots: [
      { shot_id: "S001", episode_id: 1, duration: 2, link: { mode: "open" } },
      { shot_id: "S002", episode_id: 2, duration: 2, link: { mode: "open" } },
    ],
  };
  seriesBoard.channel_contract = {
    ...channelContractOf(seriesConfig, seriesAuto),
    status: "sealed",
    storyboard_digest: storyboardDigestOf(seriesBoard),
  };
  write(seriesAuto, "04_storyboard/storyboard.json", seriesBoard);
  write(seriesAuto, "04_storyboard/shot-prompt-plan.json", {
    errors: [],
    summary: { shots_with_hard_issues: 0 },
    storyboard_digest: storyboardDigestOf(seriesBoard),
    script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: { passed: true, errors: [], script_digest: scriptDigestOf({ lines: [] }), storyboard_digest: storyboardDigestOf(seriesBoard) },
  });
  write(seriesAuto, "04_storyboard/continuity-plan.json", {
    total_shots: 2,
    storyboard_digest: storyboardDigestOf(seriesBoard),
    channel_status: "confirmed",
    errors: [],
  });
  write(seriesAuto, "toonflow/assets/BOARD-E01/content.md", "# BOARD · E01\n");
  write(seriesAuto, "toonflow/assets/BOARD-E02/content.md", "# BOARD · E02\n");
  const seriesSync = JSON.parse(fs.readFileSync(path.join(seriesAuto, "04_storyboard/.canvas-sync.json"), "utf8"));
  seriesSync.pushed_at = new Date().toISOString();
  seriesSync.storyboard_shots_hash = hashShots(seriesBoard);
  seriesSync.nodes = [
    { kind: "board", key: "E01", label: "BOARD · E01", node_id: "BOARD-E01", content_path: "assets/BOARD-E01/content.md", mtime_ms: fs.statSync(path.join(seriesAuto, "toonflow/assets/BOARD-E01/content.md")).mtimeMs },
    { kind: "board", key: "E02", label: "BOARD · E02", node_id: "BOARD-E02", content_path: "assets/BOARD-E02/content.md", mtime_ms: fs.statSync(path.join(seriesAuto, "toonflow/assets/BOARD-E02/content.md")).mtimeMs },
  ];
  write(seriesAuto, "04_storyboard/.canvas-sync.json", seriesSync);
  makeClip(path.join(seriesAuto, "06_video/clips/S001.mp4"));
  const early = fs.mkdtempSync(path.join(os.tmpdir(), "early-delivery-"));
  roots.push(early);
  fs.cpSync(seriesAuto, early, { recursive: true });
  const canvas = { provider: "stdio-canvas", workspace: "toonflow", board: "ai-film-studio-canvas",
    mcp: { transport: "stdio", allowCommand: true, command: process.execPath, args: [path.join(scripts, "tests/fixtures/mcp-stdio-canvas.mjs")] } };
  write(early, "00_producer/project.json", { ...seriesConfig, canvas, episodes: 3, rights: { music: true } });
  const music = "05_audio/music/test.wav";
  const { writeAudioSourceLedger } = await import("../lib/audio-sources.mjs");
  function changeMusic(frequency) {
    fs.mkdirSync(path.join(early, "05_audio/music"), { recursive: true });
    const audio = spawnSync(findFfmpeg(), ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${frequency}`, "-t", "2", path.join(early, music)]);
    assert.equal(audio.status, 0, String(audio.stderr));
    const ledger = writeAudioSourceLedger(early);
    Object.assign(ledger.music[0], { license: "original", source: "fixture", evidence: "05_audio/test.txt" });
    write(early, "05_audio/test.txt", "sine");
    write(early, "05_audio/audio-sources.json", ledger);
  }
  write(early, "04_storyboard/storyboard.json", { ...seriesBoard, music: { source: music } });
  changeMusic(330);
  write(early, "00_producer/canvas-selection.json", { source: "registry", provider: canvas.provider, workspace: "toonflow", board: "ai-film-studio-canvas", applied_at: new Date().toISOString() });
  write(early, "06_video/video-tasks.json", { tasks: [{ shot_id: "S001", status: "success", prompt: "测试片段" }] });
  write(early, "05_assets/frames/S001.png", "fixture");
  const screened = await runScreening(early, { episode: "E01", review: mockReview });
  assert.deepEqual(screened.errors, []);
  recordHuman(early, humanInput(screened.episodes[0]));
  const shared = new WorkflowState(early);
  for (const stage of WORKFLOW_STAGES.slice(0, 8)) {
    shared.start(stage.id);
    shared.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
  }
  const local = new WorkflowState(early, null, { episode: "E01" });
  local.start("frames");
  write(early, "05_assets/frame-tasks.json", { tasks: [{ shot_id: "S001", frame_ready: true, frame_file: "05_assets/frames/S001.png" }] });
  assert.equal(run("audit_must_hit.mjs", early, ["--episode", "E01"]).status, 0);
  local.finish("frames", "awaiting_approval");
  local.approve("frames", "fixture");
  local.start("videos");
  local.finish("videos", "passed");
  assert.equal(local.inspect().next, "render", local.inspect().stages.videos.reason);
  const execute = (...args) => run("canvas_workflow.mjs", early, ["--episode", "E01", "--foreground", ...args]);
  const renderedEarly = execute("--stage", "render", "--allow-silent");
  assert.equal(renderedEarly.status, 0, renderedEarly.stdout + renderedEarly.stderr);
  const dir = "07_delivery/episodes/E01";
  for (const file of ["E01.mp4", "episodes/E01/qc-report.json", "episodes/E01/subtitles.srt"]) assert.ok(fs.existsSync(path.join(early, "07_delivery", file)), file);
  assert.ok(!fs.existsSync(path.join(early, "07_delivery/E02.mp4")));
  assert.ok(!fs.existsSync(path.join(early, dir, "publish-kit.md")));
  const review = execute("--stage", "review");
  assert.equal(review.status, 2, review.stdout + review.stderr);
  const unitArgs = ["--film", "07_delivery/E01.mp4", "--timeline", "06_edit/timeline-E01.json", "--qc", dir + "/qc-report.json"];
  for (const [script, items] of [["review_content.mjs", CONTENT_REVIEW_ITEMS], ["review_audio.mjs", AUDIO_REVIEW_ITEMS]]) {
    const marked = run(script, early, [...unitArgs, "--mark", items.map(([key]) => key + "=pass").join(","), "--note", "fixture"]);
    assert.equal(marked.status, 0, marked.stderr);
  }
  const signed = execute("--approve", "review", "--note", "fixture");
  assert.equal(signed.status, 0, signed.stderr);
  write(early, "00_producer/canvas-runtime.json", { deliveryNodes: [{ episode: "E02", file: "E02.mp4" }] });
  const earlyKit = execute("--stage", "publish");
  assert.equal(earlyKit.status, 2, earlyKit.stdout + earlyKit.stderr);
  const published = execute("--approve", "publish", "--note", "fixture");
  assert.equal(published.status, 0, published.stderr + earlyKit.stdout + earlyKit.stderr);
  const nodes = JSON.parse(fs.readFileSync(path.join(early, "00_producer/canvas-runtime.json"))).deliveryNodes;
  assert.ok(nodes.some(entry => entry.file === "E02.mp4"));
  assert.ok(nodes.some(entry => entry.episode === "E01" && entry.file === "E01.mp4"));
  assert.ok(!fs.existsSync(path.join(early, "toonflow/07_delivery/film.mp4")));
  assert.ok(fs.existsSync(path.join(early, dir, "publish-kit.md")));
  assert.ok(fs.existsSync(path.join(early, dir, "cover.jpg")));
  assert.ok(!fs.existsSync(path.join(early, "07_delivery/episodes/E02")));
  const inspectEarly = () => new WorkflowState(early, null, { readOnly: true, episode: "E01" }).inspect();
  assert.equal(inspectEarly().next, null);
  assert.equal(new WorkflowState(early, null, { readOnly: true }).inspect().episodes.E03.frames.status, "blocked");
  assert.notEqual(run("auto_film.mjs", early, ["--combine-series"]).status, 0);
  changeMusic(880);
  assert.equal(inspectEarly().next, "render", "配乐换版且重新授权，旧渲染仍必须失效");
  assert.equal(inspectEarly().stages.publish.status, "blocked");
  makeClip(path.join(seriesAuto, "06_video/clips/S002.mp4"));
  await approveClips(seriesAuto, ["S001", "S002"]);
  const seriesAutoResult = run("auto_film.mjs", seriesAuto, ["--no-derivatives", "--allow-silent"]);
  assert.equal(seriesAutoResult.status, 0, `${seriesAutoResult.stdout}\n${seriesAutoResult.stderr}`);
  assert.match(seriesAutoResult.stdout, /内容验收未完成/);
  assert.match(seriesAutoResult.stdout, /E01/);
  assert.match(seriesAutoResult.stdout, /E02/);
  assert.equal(fs.existsSync(path.join(seriesAuto, "07_delivery/E01.mp4")), true, "E01 必须完成渲染");
  assert.equal(fs.existsSync(path.join(seriesAuto, "07_delivery/E02.mp4")), true, "E02 不能因 E01 内容验收而跳过渲染");
  assert.equal(fs.existsSync(path.join(seriesAuto, "07_delivery/episodes/E01/content-acceptance.json")), true);
  assert.equal(fs.existsSync(path.join(seriesAuto, "07_delivery/episodes/E02/content-acceptance.json")), true);
  assert.equal(
    fs.existsSync(path.join(seriesAuto, "07_delivery/episodes/E01/publish-kit.md")),
    false,
    "内容验收未通过不能生成发布包",
  );

  const episode = makeProject("B");
  const episodeFile = contentAcceptanceFileOf(episode, "07_delivery/episodes/E01/qc-report.json");
  assert.equal(episodeFile, path.join(episode, "07_delivery/episodes/E01/content-acceptance.json"));
  const episodeOptions = {
    film: "07_delivery/E01.mp4",
    timeline: "06_edit/timeline-E01.json",
    qc: "07_delivery/episodes/E01/qc-report.json",
  };
  write(episode, "07_delivery/E01.mp4", "episode-v1");
  write(episode, "06_edit/timeline-E01.json", {
    output: "07_delivery/E01.mp4",
    shots: [{ shot_id: "S001", source: "05_assets/frames/S001.png", duration: 2 }],
  });
  write(episode, episodeOptions.qc, { checks: [] });
  assert.equal(run("review_content.mjs", episode, [
    "--film", episodeOptions.film,
    "--timeline", episodeOptions.timeline,
    "--qc", episodeOptions.qc,
    "--mark", marks,
    "--note", "分集完整看片复核",
  ]).status, 0);
  write(episode, "06_edit/timeline-master.json", { shots: [] });
  assert.deepEqual(masterContentAcceptanceProblems(
    episode,
    path.join(episode, "06_edit/timeline-master.json"),
  ), [], "系列衍生母版必须按每集实际路径找到内容验收");

  const help = run("review_content.mjs", acceptance, ["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /不支持一键全过/);
  console.log("production-p0.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
