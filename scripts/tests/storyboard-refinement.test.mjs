import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { confirmStyle } from "../lib/style-gate.mjs";
import { searchStyles } from "../lib/style-library.mjs";
import { refineStoryboard } from "../lib/storyboard-refinement.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "storyboard-refinement-"));
const write = (rel, value) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const read = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
const run = (script, flags = []) => spawnSync(process.execPath, [path.join(scripts, script), "--project", root, ...flags], { encoding: "utf8", windowsHide: true, timeout: 10000 });

try {
  confirmStyle(root, searchStyles("", 1)[0]);
  const config = {
    channel_status: "confirmed",
    channels: {
      route: "A", image_model: "p/image", video_model: "p/ref",
      route_selection: { source: "user" }, model_selection: { source: "user" },
    },
    segment_link_mode: "ref2va",
    storyboard_rules: { shot_count: "auto", shot_seconds: "auto" },
    production_profile: {
      route: "A", segment_link_mode: "ref2va",
      image: { spec: "p/image", modes: ["multiReference"] },
      video: { spec: "p/ref", modes: ["imageReference:9"], max_shot_seconds: 8 },
      max_shot_seconds_ref2va: 8,
      motion_budget: { max_beats_ref2va: 2, reference_video_max_seconds: null },
    },
  };
  write("00_producer/project.json", config);
  write("00_producer/channel-plan.json", { video: { models: [{ spec: "p/ref", modes: ["imageReference:9"] }] } });
  write("02_script/script.json", { lines: [] });
  const shots = [
    { shot_id: "S001", episode_id: 1, segment_id: "A", scene_id: "L01", characters: ["C01"], duration: 4, start_state: "人物站在门边", action: "抬头", camera_move: "固定", link: { mode: "open", anchor: "new-composition", reason: "建立场景" } },
    { shot_id: "S002", episode_id: 1, segment_id: "A", scene_id: "L01", characters: ["C01"], duration: 4, action: "抬手，停住，再回头", camera_move: "快速推近", link: { mode: "action-continuous", anchor: "tail-frame", from: "S001" } },
  ];
  write("04_storyboard/storyboard.json", { shots });
  for (const mode of ["image-relay", "video-continuation"]) {
    const link = { mode, from: "S001", anchor: "new-composition", reason: "延续抬手动作" };
    const board = { shots: [shots[0], { ...shots[1], link }] };
    const audit = { shots: [{ shot_id: "S001" }, { shot_id: "S002", video_route: "ref2va", previous_output_use: true, reference_video_supported: mode === "video-continuation" }] };
    assert.deepEqual(refineStoryboard(board, audit).board.shots[1].link, link);
  }
  const audited = run("plan_shot_prompts.mjs");
  assert.equal(read("04_storyboard/shot-prompt-plan.json").dialogue_coverage.passed, true, "实际分镜审计写出覆盖结果");
  const nextEpisode = { ...shots[0], shot_id: "S003", episode_id: 2 };
  const across = refineStoryboard({ shots: [shots[0], nextEpisode] }, { shots: [shots[0], nextEpisode] });
  assert.deepEqual(across.board.shots[1].link, nextEpisode.link);
  assert.equal(audited.status, 2, audited.stderr);
  const originalText = fs.readFileSync(path.join(root, "04_storyboard/storyboard.json"), "utf8");
  const proposed = run("refine_storyboard.mjs");
  assert.equal(proposed.status, 2, "动作超预算必须由导演决定拆镜或改动作，不能自动删减");
  let proposal = read("04_storyboard/storyboard-refinement.json");
  assert.equal(fs.readFileSync(path.join(root, "04_storyboard/storyboard.json"), "utf8"), originalText, "候选稿不改原分镜");
  assert.ok(proposal.changes.length > 0);
  assert.equal(proposal.board.shots[1].link.anchor, "new-composition");
  assert.equal(proposal.board.shots[1].link.mode, "action-gap");
  assert.equal(proposal.board.shots[1].link.reference_source, "master", "纯参考图从母版重锚，不虚构参考视频");
  assert.equal(proposal.board.shots[1].references[0].use, "identity");
  assert.deepEqual(proposal.board.shots[1].characters, shots[1].characters, "不得改剧情身份");
  assert.ok(proposal.unresolved.some((item) => item.code === "action-beats-over-budget"));
  const rejected = run("refine_storyboard.mjs", ["--apply", "--confirm-reviewed", "人工复核"]);
  assert.equal(rejected.status, 2, "未解决硬问题不能应用");

  const successfulShots = JSON.parse(JSON.stringify(shots));
  successfulShots[1].action = "抬手后停住";
  successfulShots[1].camera_move = "固定";
  successfulShots[1].link = { mode: "hard-cut", anchor: "new-composition", from: "S001", reason: "换机位重新起幅" };
  write("04_storyboard/storyboard.json", { shots: successfulShots });
  assert.equal(run("plan_shot_prompts.mjs").status, 2, "原稿仍缺素材用途，应该生成候选稿");
  assert.equal(run("refine_storyboard.mjs").status, 2, "默认不能覆盖未审候选稿");
  assert.equal(run("refine_storyboard.mjs", ["--regenerate"]).status, 0);
  proposal = read("04_storyboard/storyboard-refinement.json");
  const applied = run("refine_storyboard.mjs", ["--apply", "--confirm-reviewed", "只采纳技术约束，保留角色和剧情"]);
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  const result = read("04_storyboard/storyboard.json");
  assert.equal(result.shots.length, 2);
  assert.equal(result.shots[1].link.mode, "hard-cut");
  assert.equal(result.shots[1].link.anchor, "new-composition");
  assert.equal(result.shots[1].camera_move, "固定");
  assert.equal(result.channel_contract.status, "sealed", "应用后必须实际重审封印");
  assert.ok(read("04_storyboard/storyboard-refinement.applied.json").review.note.includes("人工") || read("04_storyboard/storyboard-refinement.applied.json").review.note.includes("技术"));
  assert.ok(fs.existsSync(path.join(root, read("04_storyboard/storyboard-refinement.json").review.backup)));
  assert.equal(read("04_storyboard/storyboard-refinement.json").unresolved.length, 0, "候选稿应用前已处理全部非硬审阅项");
  assert.equal(run("refine_storyboard.mjs").status, 2, "已应用候选稿不应静默覆盖当前分镜");

  const stale = read("04_storyboard/storyboard-refinement.json");
  stale.board.shots[0].characters = ["C99"];
  write("04_storyboard/storyboard-refinement.json", stale);
  const tampered = run("refine_storyboard.mjs", ["--apply", "--confirm-reviewed", "试图篡改", "--force"]);
  assert.equal(tampered.status, 2);
  assert.match(tampered.stderr, /原分镜已改变|候选稿内容被修改/);
  write("00_producer/project.json", { ...config, episodes: 2 });
  write("02_script/script.json", { lines: [{ line_id: "L002", episode_id: 2, text: "下一集的台词" }] });
  const rolling = run("plan_shot_prompts.mjs");
  assert.equal(rolling.status, 0, `${rolling.stdout}\n${rolling.stderr}`);
  assert.deepEqual(read("04_storyboard/shot-prompt-plan.json").dialogue_coverage.deferred_episodes, [2]);
  console.log("storyboard-refinement：候选稿隔离、技术约束改写、人工应用与篡改阻断均通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
