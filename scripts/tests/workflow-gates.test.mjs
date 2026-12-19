#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adaptationGateProblems, adaptationSourceDigest, confirmAdaptation } from "../lib/adaptation-gate.mjs";
import { assertCanvasBoardFresh, hashShots } from "../lib/canvas-board.mjs";
import { creationGateProblems, scriptDigestOf } from "../lib/creation-gates.mjs";
import { channelContractOf, storyboardDigestOf } from "../lib/channel-gate.mjs";
import { continuityGateProblems } from "../lib/directing-gates.mjs";
import { confirmStyle } from "../lib/style-gate.mjs";
import { searchStyles } from "../lib/style-library.mjs";
import { WorkflowState } from "../lib/workflow-state.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = [];

function write(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
}

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-workflow-gates-"));
  roots.push(root);
  confirmStyle(root, searchStyles("", 1)[0]);
  const config = { brief_status: "confirmed", input_mode: "auto", episodes: 1 };
  write(root, "00_producer/project.json", config);
  write(root, "01_story/structure-check.json", { passed: true, errors: [] });
  write(root, "02_script/script.json", { lines: [] });
  write(root, "04_storyboard/storyboard.json", { shots: [{ shot_id: "S001" }] });
  return { root, config };
}

function coverageFor(board, script = { lines: [] }) {
  const scriptDigest = scriptDigestOf(script);
  const storyboardDigest = storyboardDigestOf(board);
  return { passed: true, errors: [], script_digest: scriptDigest, storyboard_digest: storyboardDigest };
}

function adaptationPlan(source) {
  return {
    source: { path: source, digest: adaptationSourceDigest(source), files: [{ path: source }] },
    options: [
      { id: "A", episodes: 2, episode_duration: 90 },
      { id: "B", episodes: 4, episode_duration: 90 },
      { id: "C", episodes: 8, episode_duration: 90 },
    ],
    recommended: { episodes: 4, episode_duration: 90 },
    range: { start_title: "第一章", end_title: "第二章" },
    units: [{ unit_id: "U01", stage_question: "主角能否拿回证据？" }],
    rounds: [{ round_id: "R01", question: "谁换了证据？", evidence: "监控", counterattack: "反诉", settlement: "拿回原件", next_fire: "内鬼现身" }],
    decisions: { keep_mainline: ["追证据"], cut_subplots: ["无关支线"], merge_characters: [], must_keep_scenes: [], cannot_change: [] },
  };
}

try {
  const { root, config } = makeProject();
  const source = path.join(root, "00_producer/source.txt");
  write(root, "00_producer/source.txt", "原著内容");
  config.input_mode = "novel";
  config.source = source;
  write(root, "01_story/adaptation-plan.json", adaptationPlan(source));
  assert.match(adaptationGateProblems(root, config).join("\n"), /尚未由用户确认/);
  confirmAdaptation(root, "B");
  assert.deepEqual(adaptationGateProblems(root, { ...config, episodes: 4, target_duration: 90 }), []);
  write(root, "00_producer/source.txt", "原著已改动");
  assert.match(adaptationGateProblems(root, { ...config, episodes: 4, target_duration: 90 }).join("\n"), /原著在改编确认后发生变化/);
  write(root, "00_producer/source.txt", "原著内容");
  fs.rmSync(source);
  assert.match(adaptationGateProblems(root, { ...config, episodes: 4, target_duration: 90 }).join("\n"), /原著无法复核.*源文不存在/s);

  assert.throws(() => assertCanvasBoardFresh(root), /尚未发布到画布/);
  const board = { shots: [{ shot_id: "S001" }] };
  write(root, "toonflow/assets/BOARD-ALL/content.md", "# BOARD\n");
  write(root, "04_storyboard/.canvas-sync.json", {
    workspace: "toonflow",
    storyboard_shots_hash: hashShots(board),
    nodes: [{ kind: "board", key: "ALL", label: "BOARD · ALL", node_id: "BOARD-ALL", content_path: "assets/BOARD-ALL/content.md", mtime_ms: fs.statSync(path.join(root, "toonflow/assets/BOARD-ALL/content.md")).mtimeMs }],
  });
  assert.doesNotThrow(() => assertCanvasBoardFresh(root));

  const plain = makeProject();
  assert.match(creationGateProblems(plain.root, plain.config).problems.join("\n"), /缺少分镜复审报告/);
  write(plain.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: "stale",
    script_digest: "stale",
  });
  assert.match(creationGateProblems(plain.root, plain.config).problems.join("\n"), /剧本在分镜复审后发生变化/);
  assert.match(creationGateProblems(plain.root, plain.config).problems.join("\n"), /分镜在复审后发生变化/);

  const missingBrief = makeProject();
  delete missingBrief.config.brief_status;
  write(missingBrief.root, "00_producer/project.json", missingBrief.config);
  assert.match(creationGateProblems(missingBrief.root, missingBrief.config).problems.join("\n"), /没有 brief_status/);

  const valid = makeProject();
  const validBoard = { shots: [{ shot_id: "S001" }] };
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(validBoard),
    script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: coverageFor(validBoard),
  });
  assert.deepEqual(creationGateProblems(valid.root, valid.config).problems, []);
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(validBoard),
    script_digest: scriptDigestOf({ lines: [] }),
  });
  assert.match(creationGateProblems(valid.root, valid.config).problems.join("\n"), /缺少 dialogue_coverage/);
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(validBoard),
    script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: { ...coverageFor(validBoard), passed: false, errors: ["覆盖失败"] },
  });
  assert.match(creationGateProblems(valid.root, valid.config).problems.join("\n"), /台词覆盖未通过/);
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(validBoard),
    script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: { ...coverageFor(validBoard), storyboard_digest: "stale" },
  });
  assert.match(creationGateProblems(valid.root, valid.config).problems.join("\n"), /覆盖报告摘要与当前分镜复审摘要不一致/);
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(validBoard),
    script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: coverageFor(validBoard),
  });
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    script_digest: scriptDigestOf({ lines: [] }),
    dialogue_coverage: coverageFor(validBoard),
  });
  assert.match(creationGateProblems(valid.root, valid.config).problems.join("\n"), /分镜在复审后发生变化/);
  write(valid.root, "04_storyboard/shot-prompt-plan.json", {
    storyboard_digest: storyboardDigestOf(validBoard),
    dialogue_coverage: coverageFor(validBoard),
  });
  assert.match(creationGateProblems(valid.root, valid.config).problems.join("\n"), /缺少剧本摘要/);

  write(valid.root, "04_storyboard/continuity-plan.json", { total_shots: 1, errors: [] });
  assert.match(continuityGateProblems(valid.root, validBoard.shots).problems.join("\n"), /缺少分镜摘要/);
  const currentContinuity = {
    total_shots: 1,
    storyboard_digest: storyboardDigestOf(validBoard),
    errors: [],
  };
  write(valid.root, "04_storyboard/continuity-plan.json", currentContinuity);
  const future = new Date(Date.now() + 10000);
  fs.utimesSync(path.join(valid.root, "04_storyboard/storyboard.json"), future, future);
  assert.deepEqual(continuityGateProblems(valid.root, validBoard.shots).problems, []);

  const draftPublish = makeProject();
  const draftResult = spawnSync(process.execPath, [
    path.join(scripts, "sync_canvas.mjs"), "--project", draftPublish.root, "--push", "--draft",
  ], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(draftResult.status, 1);
  assert.match(draftResult.stderr, /--draft 不能发布正式分镜节点/);

  for (const script of ["gen_assets.mjs", "prepare_video_tasks.mjs", "toonflow_bridge.mjs"]) {
    const incomplete = makeProject();
    if (script === "gen_assets.mjs") write(incomplete.root, "03_direction/visual-bible.json", {});
    const extra = script === "gen_assets.mjs" ? [] : script === "toonflow_bridge.mjs" ? ["--frames-only"] : [];
    const result = spawnSync(process.execPath, [path.join(scripts, script), "--project", incomplete.root, ...extra], {
      encoding: "utf8", windowsHide: true, timeout: 5000,
    });
    assert.equal(result.status, 2, `${script}: ${result.stderr}`);
    assert.match(result.stderr, /创作层闸门未通过/);
  }

  const flagProject = makeProject();
  const allowedFlag = spawnSync(process.execPath, [
    path.join(scripts, "toonflow_bridge.mjs"), "--project", flagProject.root, "--allow-no-keyframe",
  ], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(allowedFlag.status, 2);
  assert.doesNotMatch(allowedFlag.stderr, /未知参数/);

  const routeC = makeProject();
  const routeCConfig = {
    ...routeC.config,
    channel_status: "confirmed",
    channels: {
      route: "C",
      status: "confirmed",
      route_selection: { route: "C", source: "user", decided_at: "2026-11-01T00:00:00.000Z" },
    },
    production_profile: { route: "C", segment_link_mode: "parallel" },
  };
  write(routeC.root, "00_producer/project.json", routeCConfig);
  const routeCResult = spawnSync(process.execPath, [
    path.join(scripts, "plan_shot_prompts.mjs"), "--project", routeC.root,
  ], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(routeCResult.status, 0, routeCResult.stderr);
  const routeCReport = JSON.parse(fs.readFileSync(path.join(routeC.root, "04_storyboard/shot-prompt-plan.json"), "utf8"));
  assert.equal(routeCReport.route, "C");
  assert.equal(routeCReport.script_digest, scriptDigestOf({ lines: [] }));
  assert.equal(routeCReport.storyboard_digest, storyboardDigestOf(validBoard));
  assert.deepEqual(creationGateProblems(routeC.root, routeCConfig).problems, []);

  const specProject = makeProject();
  const specConfig = {
    ...routeCConfig,
    aspect: "9:16",
    resolution: "1080P",
    width: 1080,
    height: 1920,
    output_spec_status: "confirmed",
  };
  write(specProject.root, "00_producer/project.json", specConfig);
  write(specProject.root, "04_storyboard/storyboard.json", {
    aspect: "16:9",
    width: 1920,
    height: 1080,
    shots: [{ shot_id: "S001" }],
  });
  const specResult = spawnSync(process.execPath, [
    path.join(scripts, "plan_shot_prompts.mjs"), "--project", specProject.root,
  ], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(specResult.status, 2, "分镜画幅与项目规格不一致必须阻断");
  const specReport = JSON.parse(fs.readFileSync(path.join(specProject.root, "04_storyboard/shot-prompt-plan.json"), "utf8"));
  assert.ok(specReport.project_issues.some((item) => item.message.includes("分镜画幅")), "项目级规格冲突必须写入报告");
  assert.equal(specReport.output_spec.resolution, "1080P");
  assert.match(specReport.platform_guidance, /9:16/);

  const declaredRouteProject = makeProject();
  const declaredRouteConfig = {
    ...specConfig,
    channel_status: "confirmed",
    channels: {
      route: "A",
      image_model: "p/image",
      video_model: "p/declared-fl2va",
      route_selection: { source: "user" },
      model_selection: { source: "user" },
    },
    segment_link_mode: "ref2va",
    production_profile: {
      route: "A",
      segment_link_mode: "ref2va",
      image: { spec: "p/image", modes: ["multiReference"] },
      video: {
        spec: "p/declared-fl2va",
        prompt_profile: {
          id: "fl2va-only-declared-v1",
          routes: ["fl2va"],
          renderer: "minimax-h3-fl2va",
        },
        modes: ["imageReference:9"],
      },
      max_shot_seconds_ref2va: 8,
      motion_budget: { max_beats_ref2va: 2, reference_video_max_seconds: null },
    },
  };
  write(declaredRouteProject.root, "00_producer/project.json", declaredRouteConfig);
  const declaredRouteBoard = {
    shots: [{ shot_id: "S001", duration: 4, link: { mode: "open", anchor: "new-composition" } }],
  };
  declaredRouteBoard.channel_contract = {
    ...channelContractOf(declaredRouteConfig, declaredRouteProject.root),
    status: "sealed",
  };
  write(declaredRouteProject.root, "04_storyboard/storyboard.json", declaredRouteBoard);
  const declaredRouteResult = spawnSync(process.execPath, [
    path.join(scripts, "plan_shot_prompts.mjs"), "--project", declaredRouteProject.root, "--draft",
  ], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(
    declaredRouteResult.status,
    2,
    `对象声明只覆盖 fl2va 时，ref2va 分镜必须阻断：${declaredRouteResult.stdout}\n${declaredRouteResult.stderr}`,
  );
  const declaredRouteReport = JSON.parse(fs.readFileSync(path.join(declaredRouteProject.root, "04_storyboard/shot-prompt-plan.json"), "utf8"));
  assert.ok(
    declaredRouteReport.shots.some((shot) =>
      shot.issues.some((item) => item.code === "model-route-mismatch"),
    ),
    "分镜审计必须提前拦截模型声明不支持的线路",
  );

  for (const flag of ["--allow-unplanned", "--no-rules"]) {
    const result = spawnSync(process.execPath, [path.join(scripts, "plan_continuity.mjs"), "--project", plain.root, flag], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /已移除/);
  }
  const uiStateProject = makeProject();
  const uiState = new WorkflowState(uiStateProject.root);
  uiState.start("intake");
  uiState.finish("intake", "awaiting_ui", { reason: "等待 Computer Use 提交" });
  assert.equal(uiState.inspect().stages.intake.status, "awaiting_ui");
  assert.equal(uiState.inspect().next, "intake");
  console.log("workflow-gates.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
