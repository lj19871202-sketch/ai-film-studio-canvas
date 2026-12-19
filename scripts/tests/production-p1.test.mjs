#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { channelContractOf, storyboardDigestOf } from "../lib/channel-gate.mjs";
import { clipFingerprint } from "../lib/clip-fingerprint.mjs";
import { productionGateProblems } from "../lib/production-gate.mjs";
import { seamGateProblems, seamScope } from "../lib/seam-quality.mjs";
import { findFfmpeg } from "../lib/ffmpeg.mjs";
import { contentAcceptanceProblems, CONTENT_REVIEW_ITEMS } from "../lib/content-acceptance.mjs";
import { confirmStyle } from "../lib/style-gate.mjs";
import { searchStyles } from "../lib/style-library.mjs";
import { hashShots } from "../lib/canvas-board.mjs";
import { scriptDigestOf } from "../lib/creation-gates.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = [];

function write(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2));
}

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-p1-"));
  roots.push(root);
  confirmStyle(root, searchStyles("", 1)[0]);
  const config = {
    brief_status: "confirmed",
    channel_status: "confirmed",
    channels: { route: "A", image_model: "image/test", video_model: "video/test" },
    segment_link_mode: "tail-frame",
  };
  write(root, "00_producer/project.json", config);
  const board = { shots: [
    { shot_id: "S001", scene_id: "L01", characters: ["C01"], duration: 2, link: { mode: "open" } },
    { shot_id: "S002", scene_id: "L01", characters: ["C01"], duration: 2, link: { mode: "action-continuous", anchor: "tail-frame", from: "S001" }, must_hit: ["角色右手举杯"] },
  ] };
  board.channel_contract = { ...channelContractOf(config), status: "sealed", storyboard_digest: storyboardDigestOf(board) };
  write(root, "04_storyboard/storyboard.json", board);
  write(root, "01_story/structure-check.json", { passed: true, errors: [] });
  write(root, "02_script/script.json", { lines: [] });
  write(root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(board), script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: { passed: true, errors: [], script_digest: scriptDigestOf({ lines: [] }), storyboard_digest: storyboardDigestOf(board) },
  });
  write(root, "04_storyboard/continuity-plan.json", { total_shots: board.shots.length, storyboard_digest: storyboardDigestOf(board), errors: [] });
  write(root, "toonflow/assets/BOARD-ALL/content.md", "# BOARD · ALL\n");
  write(root, "04_storyboard/.canvas-sync.json", {
    workspace: "toonflow",
    storyboard_shots_hash: hashShots(board),
    nodes: [{ kind: "board", key: "ALL", label: "BOARD · ALL", node_id: "BOARD-ALL", content_path: "assets/BOARD-ALL/content.md", mtime_ms: fs.statSync(path.join(root, "toonflow/assets/BOARD-ALL/content.md")).mtimeMs }],
  });
  write(root, "05_assets/asset-manifest.json", { characters: [{ id: "C01", master: "05_assets/characters/C01.png" }], locations: [{ id: "L01", master: "05_assets/locations/L01.png" }] });
  write(root, "05_assets/characters/C01.png", "character-v1");
  write(root, "05_assets/locations/L01.png", "location-v1");
  write(root, "05_assets/frames/S002.png", "frame-v1");
  write(root, "05_assets/frame-tasks.json", { tasks: [{ shot_id: "S002", frame_ready: true }] });
  write(root, "06_video/clips/S001.mp4", "clip-v1");
  write(root, "06_video/clips/S002.mp4", "clip-v1");
  write(root, "06_edit/timeline.json", { shots: board.shots.map((shot) => ({ shot_id: shot.shot_id, source: `06_video/clips/${shot.shot_id}.mp4`, duration: 2 })) });
  return root;
}

function run(script, root, extra = []) {
  return spawnSync(process.execPath, [path.join(scripts, script), "--project", root, ...extra], { encoding: "utf8", windowsHide: true });
}

function read(root, rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

try {
  const root = makeProject();
  const board = read(root, "04_storyboard/storyboard.json");
  const fingerprint = clipFingerprint({ shot: board.shots[1], video_route: "fl2va", provider: "video", model_id: "test", tail_frame_from: "S001" });
  assert.notEqual(fingerprint.digest, clipFingerprint({ shot: { ...board.shots[1], action: "改为左手摔杯" }, video_route: "fl2va", provider: "video", model_id: "test", tail_frame_from: "S001" }).digest);
  assert.notEqual(fingerprint.digest, clipFingerprint({ shot: { ...board.shots[1], link: { ...board.shots[1].link, mode: "action-gap" } }, video_route: "fl2va", provider: "video", model_id: "test", tail_frame_from: "S001" }).digest);
  write(root, "06_video/video-tasks.json", { tasks: [{ shot_id: "S002", clip_stale: true, clip_stale_reason: "服装 master 已变化" }] });
  assert.match(productionGateProblems(root).problems.join("\n"), /服装 master 已变化/);
  write(root, "06_video/video-tasks.json", { tasks: [] });

  const audited = run("audit_references.mjs", root);
  assert.equal(audited.status, 0, `${audited.stdout}\n${audited.stderr}`);
  assert.deepEqual(productionGateProblems(root).problems.filter((item) => item.includes("参考")), []);
  write(root, "05_assets/characters/C01.png", "character-v2");
  assert.match(productionGateProblems(root).problems.join("\n"), /实际参考文件在审计后发生变化/);
  write(root, "05_assets/characters/C01.png", "character-v1");

  assert.match(productionGateProblems(root).problems.join("\n"), /MUST-HIT 尚未生成验收记录/);
  const marked = run("audit_must_hit.mjs", root, ["--mark", "S002=pass", "--note", "已看当前首帧"]);
  assert.equal(marked.status, 0, marked.stderr);
  assert.deepEqual(productionGateProblems(root).problems.filter((item) => item.includes("MUST-HIT")), []);
  write(root, "06_video/clips/S002.mp4", "clip-v2");
  assert.deepEqual(productionGateProblems(root).problems.filter((item) => item.includes("MUST-HIT")), []);
  write(root, "05_assets/frames/S002.png", "frame-v2");
  assert.match(productionGateProblems(root).problems.join("\n"), /MUST-HIT 验收后发生变化/);
  const reMarked = run("audit_must_hit.mjs", root, ["--mark", "S002=pass", "--note", "已看新首帧"]);
  assert.equal(reMarked.status, 0, reMarked.stderr);
  write(root, "04_storyboard/must-hit.json", { ...read(root, "04_storyboard/must-hit.json"), shots: read(root, "04_storyboard/must-hit.json").shots.map((row) => row.shot_id === "S002" ? { ...row, status: "fail" } : row) });
  assert.match(productionGateProblems(root).problems.join("\n"), /MUST-HIT 状态为 fail/);
  run("audit_must_hit.mjs", root, ["--mark", "S002=pass", "--note", "返工后复核"]);

  assert.deepEqual(seamScope(root, "06_edit/timeline-E01.json", [
    { shot_id: "S001", episode_id: 1 }, { shot_id: "S002", episode_id: 2 },
  ]).map((shot) => shot.shot_id), ["S001"], "按集接缝不能混入其他集");
  assert.match(seamGateProblems(root, "06_edit/timeline.json", board.shots).join("\n"), /缺少当前接缝审计/);

  const seamRoot = makeProject();
  const ffmpeg = findFfmpeg();
  for (const [id, color] of [["S001", "red"], ["S002", "blue"]]) {
    const clip = path.join(seamRoot, `06_video/clips/${id}.mp4`);
    const result = spawnSync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=320x240:r=30`, "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", clip], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
  }
  const seamBoard = read(seamRoot, "04_storyboard/storyboard.json");
  const failedSeam = run("audit_seams.mjs", seamRoot);
  assert.equal(failedSeam.status, 2, `${failedSeam.stdout}\n${failedSeam.stderr}`);
  assert.match(seamGateProblems(seamRoot, "06_edit/timeline.json", seamBoard.shots).join("\n"), /必须人工复核/);
  const emptyNote = run("audit_seams.mjs", seamRoot, ["--mark", "S001->S002=pass"]);
  assert.equal(emptyNote.status, 2);
  assert.match(seamGateProblems(seamRoot, "06_edit/timeline.json", seamBoard.shots).join("\n"), /缺少具体看片依据/);
  run("audit_seams.mjs", seamRoot, ["--mark", "S001->S002=pass", "--note", "已看 tail/head：动作方向和道具位置可接受，硬切已改写分镜"]);
  assert.deepEqual(seamGateProblems(seamRoot, "06_edit/timeline.json", seamBoard.shots), []);
  const replaced = spawnSync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=green:s=320x240:r=30", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(seamRoot, "06_video/clips/S002.mp4")], { encoding: "utf8", windowsHide: true });
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.match(seamGateProblems(seamRoot, "06_edit/timeline.json", seamBoard.shots).join("\n"), /片段在接缝审计后已变化/);
  const refRoot = makeProject();
  const timeline = "06_edit/timeline.json";
  const config = read(refRoot, "00_producer/project.json");
  write(refRoot, "00_producer/project.json", { ...config, segment_link_mode: "ref2va" });
  const refShots = read(refRoot, "04_storyboard/storyboard.json").shots;
  const task = { shot_id: "S002", image_reference_files: ["05_assets/frames/S002.png"] };
  const gate = () => seamGateProblems(refRoot, timeline, refShots);
  const mark = ["--mark", "S001->S002=pass", "--note", "测试切点复核"];
  for (const [mode, status, video] of [["action-gap", "image-only", 0], ["image-relay", "image-relay", 0], ["video-continuation", "reference", 1], ["action-gap", "reference", 1]]) {
    refShots[1].link = { mode, anchor: "new-composition", from: "S001" };
    write(refRoot, "04_storyboard/storyboard.json", { shots: refShots });
    write(refRoot, "00_producer/channel-plan.json", { video: { models: [{ spec: "video/test", modes: ["imageReference:1", `videoReference:${video}`] }] } });
    const bound = video ? { reference_video_from: "S001", reference_video_file: "tail.mp4", reference_video_use: mode === "action-gap" ? "motion_structure" : "continuation" }
      : mode === "image-relay" ? { tail_frame_from: "S001", tail_frame_file: "S001_tail.png", image_reference_files: ["S001_tail.png"] } : {};
    write(refRoot, "06_video/video-tasks.json", { tasks: [{ ...task, ...bound }] });
    assert.equal(run("audit_seams.mjs", refRoot).status, 0);
    assert.match(gate().join(), /人工复核/);
    assert.equal(run("audit_seams.mjs", refRoot, mark).status, 0);
    assert.equal(read(refRoot, "07_delivery/seams/seam-report.json").results[0].status, status);
    assert.deepEqual(gate(), []);
    write(refRoot, "07_delivery/film.mp4", "fixture");
    write(refRoot, "07_delivery/qc-report.json", {});
    const content = run("review_content.mjs", refRoot, ["--mark", CONTENT_REVIEW_ITEMS.map(([id]) => `${id}=pass`).join(","), "--note", "测试复核"]);
    assert.equal(content.status, 0, content.stderr);
    assert.deepEqual(contentAcceptanceProblems(refRoot, { film: "07_delivery/film.mp4", timeline: path.join(refRoot, timeline), qc: "07_delivery/qc-report.json" }), []);
    write(refRoot, "06_video/clips/S002.mp4", `${mode}-${video}`);
    assert.match(gate().join(), /S002 的片段/);
  }
  write(refRoot, "06_video/video-tasks.json", { tasks: [task] });
  assert.match(gate().join(), /未按 motion_structure/);
  console.log("production-p1.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
