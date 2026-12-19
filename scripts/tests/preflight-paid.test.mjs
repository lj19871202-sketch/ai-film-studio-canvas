#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  channelContractOf,
  storyboardDigestOf,
} from "../lib/channel-gate.mjs";
import { confirmStyle } from "../lib/style-gate.mjs";
import { searchStyles } from "../lib/style-library.mjs";
import { hashShots } from "../lib/canvas-board.mjs";
import { scriptDigestOf } from "../lib/creation-gates.mjs";
import { styleContractOf } from "../lib/style-gate.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../preflight_paid.mjs");
const roots = [];

function makeProject({ shots, channels = {}, textStrategy = "post", episodes }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-preflight-"));
  roots.push(root);
  confirmStyle(root, searchStyles("", 1)[0]);
  for (const dir of ["00_producer", "02_script", "04_storyboard", "05_audio"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify(
      {
        channel_status: "confirmed",
        episodes,
        brief_status: "confirmed",
        segment_link_mode: "ref2va",
        text_strategy: textStrategy,
        channels: {
          status: "confirmed",
          route: "A",
          image_model: "mochiDeep/gpt-image-2.5-flare-cdn",
          video_model: "yuyanAi/minimaxH3Reference",
          route_selection: { route: "A", source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
          model_selection: { source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
          ...channels,
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, "00_producer/channel-plan.json"),
    JSON.stringify(
      {
        video: {
          models: [
            {
              spec: "yuyanAi/minimaxH3Reference",
              modes: [
                "imageReference:9",
                "videoReference:3",
                "audioReference:3",
              ],
              duration_resolution: [
                { duration: [4, 5, 6, 7, 8, 9, 10, 11, 12], resolution: ["1080p"] },
              ],
              frame_capability: { audio_reference: 3, lip_sync: null },
              audio_capability: { lip_sync: null },
            },
          ],
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, "02_script/script.json"),
    JSON.stringify({ lines: [] }, null, 2),
  );
  fs.writeFileSync(
    path.join(root, "04_storyboard/storyboard.json"),
    JSON.stringify({ shots }, null, 2),
  );
  // 预检只验证它自己的判定；封印先写一个与当前渠道一致的章，
  // 不在这个测试里重跑整条分镜审计链。
  const project = JSON.parse(
    fs.readFileSync(path.join(root, "00_producer/project.json"), "utf8"),
  );
  const contract = channelContractOf(project, root);
  const boardFile = path.join(root, "04_storyboard/storyboard.json");
  const board = JSON.parse(fs.readFileSync(boardFile, "utf8"));
  fs.writeFileSync(
    boardFile,
    JSON.stringify(
      {
        ...board,
        channel_contract: {
          ...contract,
          status: "sealed",
          storyboard_digest: storyboardDigestOf(board),
        },
      },
      null,
      2,
    ),
  );
  for (const [rel, data] of [
    ["01_story/structure-check.json", { passed: true, errors: [] }],
    ["04_storyboard/shot-prompt-plan.json", {
      storyboard_digest: storyboardDigestOf({ shots }),
      script_digest: scriptDigestOf({ lines: [] }),
      dialogue_coverage: { passed: true, errors: [], script_digest: scriptDigestOf({ lines: [] }), storyboard_digest: storyboardDigestOf({ shots }) },
    }],
    ["04_storyboard/continuity-plan.json", { total_shots: shots.length, storyboard_digest: storyboardDigestOf({ shots }), errors: [] }],
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), JSON.stringify(data));
  }
  const keys = new Set(shots.map(item => item.episode_id ? `E${String(item.episode_id).padStart(2, "0")}` : "ALL"));
  const nodes = [...keys].map(key => {
    const relative = `assets/BOARD-${key}/content.md`;
    const content = path.join(root, "toonflow", relative);
    fs.mkdirSync(path.dirname(content), { recursive: true });
    fs.writeFileSync(content, `# BOARD · ${key}\n`);
    return { kind: "board", key, label: `BOARD · ${key}`, node_id: `BOARD-${key}`, content_path: relative, mtime_ms: fs.statSync(content).mtimeMs };
  });
  fs.writeFileSync(path.join(root, "04_storyboard/.canvas-sync.json"), JSON.stringify({
    workspace: "toonflow",
    storyboard_shots_hash: hashShots({ shots }),
    nodes,
  }));
  return root;
}

function run(root, extra = []) {
  return spawnSync(process.execPath, [script, "--project", root, ...extra], {
    encoding: "utf8",
    windowsHide: true,
  });
}

function shot(overrides = {}) {
  return {
    shot_id: "S001",
    duration: 4.5,
    gen_duration: 5,
    camera_move: "固定",
    characters: ["C01"],
    dialogue_ids: [],
    ...overrides,
  };
}

try {
  const ok = makeProject({
    shots: [shot()],
  });
  const okRun = run(ok);
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.match(okRun.stdout, /预检通过/);

  const series = makeProject({ episodes: 2, shots: [shot({ episode_id: 1 }), shot({ episode_id: 2, shot_id: "S002" })] });
  const otherTask = { shot_id: "S002", status: "submitted", task_id: "prior-task", attempt_no: 2 };
  const ledgerFile = path.join(series, "06_video/video-tasks.json");
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
  fs.writeFileSync(ledgerFile, JSON.stringify({ tasks: [otherTask] }));
  fs.mkdirSync(path.join(series, "05_assets/frames"), { recursive: true });
  fs.writeFileSync(path.join(series, "05_assets/frames/S001.png"), "frame");
  const first = spawnSync(process.execPath, [path.resolve(here, "../prepare_video_tasks.mjs"), "--project", series, "--episode", "E01"], { encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  const ledger = JSON.parse(fs.readFileSync(ledgerFile));
  assert.equal(ledger.tasks[0].frame_ready, true);
  assert.deepEqual(ledger.tasks[1], otherTask);
  const paidCheck = run(series, ["--episode", "E01", "--stage", "videos", "--shots", "S001"]);
  assert.equal(paidCheck.status, 0, paidCheck.stderr);

  for (const mode of ["image-relay", "video-continuation", "action-gap"]) {
    const project = makeProject({ channels: { video_model: "test/reference" }, shots: [shot({ scene_id: "L01" }), shot({
      shot_id: "S002", scene_id: "L01", link: { from: "S001", mode, anchor: "new-composition" },
      references: [{ id: "C01", kind: "character", use: "identity" }, { id: "L01", kind: "location", use: "space" }],
    })] });
    const file = path.join(project, "00_producer/channel-plan.json");
    const plan = JSON.parse(fs.readFileSync(file, "utf8"));
    plan.video.models[0].spec = "test/reference";
    plan.video.models[0].modes = ["imageReference:1"];
    fs.writeFileSync(file, JSON.stringify(plan));
    fs.mkdirSync(path.join(project, "05_assets/frames"), { recursive: true });
    for (const id of ["S001", "S002"]) fs.writeFileSync(path.join(project, `05_assets/frames/${id}.png`), id);
    const result = run(project, ["--shots", "S002"]);
    assert.equal(result.status, mode === "video-continuation" ? 2 : 0, result.stderr);
    if (mode !== "action-gap") assert.doesNotMatch(result.stderr, /重新锚定/);
    if (mode === "video-continuation") {
      assert.match(result.stderr, /videoReference/);
      plan.video.models[0].modes.push("videoReference:1");
      fs.writeFileSync(file, JSON.stringify(plan));
    }
    const prepared = spawnSync(process.execPath, [path.resolve(here, "../prepare_video_tasks.mjs"), "--project", project, "--handle", "0.5"], { encoding: "utf8", windowsHide: true });
    assert.equal(prepared.status, 0, prepared.stderr);
    const task = JSON.parse(fs.readFileSync(path.join(project, "06_video/video-tasks.json"))).tasks[1];
    const expected = [mode === "image-relay" ? "05_assets/frames/S001_tail.png" : "05_assets/frames/S002.png"];
    if (mode === "video-continuation") expected.push("05_assets/tail-clips/S001_tail.mp4");
    assert.deepEqual(task.reference_manifest.entries.map((entry) => entry.file), expected);
    assert.equal(task.handle_in, mode === "action-gap" ? 0.5 : 0);
    assert.equal(task.tail_frame_from, mode === "image-relay" ? "S001" : null);
    assert.equal(task.reference_video_from, mode === "video-continuation" ? "S001" : null);
  }

  const lockedWithPush = makeProject({
    shots: [shot({ action: "人物向前推近镜头", camera_move: "固定机位" })],
  });
  const pushRun = run(lockedWithPush);
  assert.equal(pushRun.status, 2, "固定机位 + 推近必须阻断");
  assert.match(pushRun.stderr, /推近/);

  // 否定句不是推镜指令：真实项目里“全程不推近、不裁切”曾被误报。
  const lockedNegated = makeProject({
    shots: [
      shot({
        camera_move: "固定",
        action: "三块卡片依次亮起",
        directing: { framing: "全程不推近、不裁切卡片与人物" },
      }),
    ],
  });
  const negatedRun = run(lockedNegated);
  assert.equal(negatedRun.status, 0, negatedRun.stderr);

  const tooLong = makeProject({
    shots: [shot({ gen_duration: 15 })],
  });
  const longRun = run(tooLong);
  assert.equal(longRun.status, 2, "超过模型档位必须阻断");
  assert.match(longRun.stderr, /超过/);

  const lipsyncUnknown = makeProject({
    shots: [
      shot({
        audio_reference: { file: "05_audio/voice/L001.mp3", use: "lipsync" },
      }),
    ],
  });
  fs.mkdirSync(path.join(lipsyncUnknown, "05_audio/voice"), { recursive: true });
  fs.writeFileSync(
    path.join(lipsyncUnknown, "05_audio/voice/L001.mp3"),
    "not-real-audio",
  );
  const lipRun = run(lipsyncUnknown);
  assert.equal(lipRun.status, 0, "未验证口型只给建议，不阻断");
  assert.match(lipRun.stderr, /降级为 timbre/);

  const textConflict = makeProject({
    shots: [shot({ printed_text: "德阳" })],
    textStrategy: "none",
  });
  const textRun = run(textConflict);
  assert.equal(textRun.status, 2, "none 与 printed_text 冲突必须阻断");
  assert.match(textRun.stderr, /文字策略 none/);

  console.log("preflight-paid.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
