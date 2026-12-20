import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WorkflowState, WORKFLOW_STAGES } from "../lib/workflow-state.mjs";
import { paidStage } from "../lib/paid-stage.mjs";
import { archiveAssetVersion } from "../lib/asset-manifest.mjs";
import { digest } from "../lib/canvas-runtime.mjs";
import { episodeScope } from "../lib/episode-scope.mjs";
import { dispatchWave, videoPlan, taskRouter } from "../lib/task-plan.mjs";
import { probeModelDecision } from "../lib/cu-model-probe.mjs";

function fixture(context) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-plan-"));
  context.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const write = (relative, data) => {
    const file = path.join(project, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  };
  const run = (script, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(`../${script}.mjs`, import.meta.url)), "--project", project, ...args], { encoding: "utf8" });
  const source = { id: "site", provider: "demo", web_url: "https://example.invalid" };
  const config = { episodes: 100, aspect: "16:9", brief_status: "confirmed", episodes_source: "user", field_sources: { genre: "user", ratio: "user", resolution: "user" },
    generation_source: source, channels: { route: "A", model_routes: {
      image: { submit: "mcp" }, video_fl2va: { submit: "mcp", spec: "test/first" },
      video_ref2va: { submit: "computer-use", generation_source: source, spec: "test/reference" },
    } } };
  write("00_producer/project.json", config);
  return { project, config, run, write };
}

test("规格两次选择只改变规格，不倒退立项；预算及题材变化仍须重审", context => {
  const { project, run, write, config } = fixture(context);
  const state = new WorkflowState(project);
  state.start("intake");
  state.finish("intake", "awaiting_approval");
  state.approve("intake", "fixture");
  for (const args of [["--ratio-only"], ["--resolution", "1080P"]]) {
    assert.equal(run("plan_output_spec", "--ratio", "9:16", ...args).status, 0);
    assert.equal(state.inspect().next, "spec");
  }
  for (const change of [{ budget: { amount_limit: 100 } }, { genre: "科幻" }]) {
    write("00_producer/project.json", { ...config, ...change });
    assert.equal(state.inspect().next, "intake");
  }
});

test("同名不同源保留候选，混排跨源必须等上游完成；状态未知不能重提", context => {
  const { project, config, write } = fixture(context);
  assert.equal(probeModelDecision({ entry: { provider_id: "test", model_id: "first" }, existingSpecs: ["test/first"], generationSource: config.generation_source, computerUse: true }).action, "add");
  const tasks = [{ shot_id: "S1", video_route: "fl2va" }, { shot_id: "S2", video_route: "ref2va", tail_frame_from: "S1" },
    { shot_id: "S3", video_route: "ref2va" }, { shot_id: "S4", video_route: "fl2va" }];
  const plan = () => videoPlan(project, { tasks });
  assert.deepEqual(dispatchWave(plan(), { paid: true }).shots, ["S1", "S4"]);
  assert.deepEqual(dispatchWave(plan(), { paid: true, maxShots: 1 }).shots, ["S1"]);
  assert.deepEqual(dispatchWave(plan()).shots, ["S3"]);
  write("06_video/clips/S1.mp4", "fixture");
  tasks[0].status = "success";
  assert.deepEqual(dispatchWave(plan()).shots, ["S2", "S3"]);
  write("00_producer/generation-journal.json", { entries: [{ stage: "video", shot_id: "S1", status: "unknown" }] });
  assert.throws(() => dispatchWave(plan()), /对账/);
  write("00_producer/generation-journal.json", "{");
  assert.throws(plan, /生成台账不可读/);
  write("00_producer/project.json", { ...config, generation_source: { ...config.generation_source, id: "changed" } });
  assert.throws(() => taskRouter(project)("video", "ref2va"), /生成源发生变化/);
});

test("100 集 2500 镜：单集计划只输出本集，进度查询不读取媒体或审核记录", context => {
  const { project, run, write } = fixture(context);
  const shots = Array.from({ length: 2500 }, (_, index) => ({ shot_id: `S${index}`, episode_id: Math.floor(index / 25) + 1, video_route: index % 2 ? "ref2va" : "fl2va" }));
  write("04_storyboard/storyboard.json", { shots });
  write("06_video/video-tasks.json", { tasks: shots });
  assert.equal(episodeScope(project, "E100").ids.size, 25);
  const result = run("canvas_workflow", "--episode", "E100", "--plan-tasks");
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.generation_authorized, false);
  assert.equal(plan.tasks.length, 25);
  assert.equal(plan.tasks[0].shot_id, "S2475");
  write("00_producer/generation-journal.json", "{");
  const progress = JSON.parse(run("canvas_workflow", "--progress").stdout);
  assert.equal(progress.verified, false);
  assert.equal(progress.planned_episodes, 100);
});

test("拒绝无说明、越级后台与跨阶段付费，拒绝循环依赖", context => {
  const { project, run } = fixture(context);
  for (const flags of [["--stage", "videos", "--allow-paid"], ["--stage", "videos", "--detach"], ["--prepare", "--allow-paid"], ["--job-resume", "--allow-paid"]]) {
    assert.equal(run("canvas_workflow", ...flags).status, 2);
  }
  assert.equal(fs.existsSync(path.join(project, "00_producer/jobs")), false);
  assert.throws(() => videoPlan(project, { tasks: [{ shot_id: "S1", video_route: "fl2va", tail_frame_from: "S1" }] }), /循环/);
});

test("资产主图和补充板共用本批上限，重读预留次数不归零", context => {
  const { project, config, write } = fixture(context);
  config.budget = { paid_allowed: true, max_assets_per_run: 2 };
  write("00_producer/project.json", config);
  const workflow = new WorkflowState(project);
  for (const stage of WORKFLOW_STAGES.slice(0, 7)) {
    workflow.start(stage.id);
    workflow.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
  }
  const prior = { ...process.env };
  context.after(() => { process.env = prior; });
  process.env.AI_FILM_CANVAS_SHARED = "1";
  process.env.AI_FILM_PAID_BATCH = "asset-test";
  const authorize = () => paidStage(project, "assets", config, { "budget-note": "fixture" });
  authorize().reserve("master:C01", "image");
  const sheets = authorize();
  assert.equal(sheets.remaining, 1);
  sheets.reserve("character:C01", "image");
  assert.throws(() => authorize().reserve("prop:P01", "image"), /上限/);
});

test("资产同内容只归档一次，旧版本可核对；无关集更新不清空原集首帧审批", context => {
  const { project, write } = fixture(context);
  const file = "05_assets/characters/C01.png";
  const version = value => {
    write(file, value);
    return archiveAssetVersion(project, [{ id: "C01", file, sha256: digest(value) }]);
  };
  const first = version("v1");
  assert.equal(first, version("v1"));
  assert.notEqual(first, version("v2"));
  assert.equal(fs.readFileSync(path.join(project, `05_assets/versions/media/${digest("v1")}.png`), "utf8"), "v1");
  const shots = [{ episode_id: 1, shot_id: "S1" }];
  const frame = "05_assets/frames/S1.png";
  write(frame, "frame");
  write("04_storyboard/storyboard.json", { shots });
  write("05_assets/frame-tasks.json", { tasks: [{ shot_id: "S1", frame_file: frame, frame_ready: true, references: [{ file }] }] });
  write("04_storyboard/must-hit.json", { shots: [{ shot_id: "S1", status: "pass", visual_file: frame, visual_sha256: digest("frame") }] });
  const shared = new WorkflowState(project);
  function updateShared(state, start) {
    for (const stage of WORKFLOW_STAGES.slice(start, 8)) {
      state.start(stage.id);
      state.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
    }
  }
  updateShared(shared, 0);
  const local = new WorkflowState(project, null, { episode: "E01" });
  local.start("frames");
  local.finish("frames", "awaiting_approval");
  local.approve("frames", "fixture");
  write("04_storyboard/storyboard.json", { shots: [...shots, { episode_id: 2, shot_id: "S2" }] });
  updateShared(new WorkflowState(project), 5);
  const inspect = () => new WorkflowState(project, null, { episode: "E01", readOnly: true }).inspect();
  assert.equal(inspect().next, "videos");
  version("v3");
  assert.equal(inspect().next, "frames");
});
