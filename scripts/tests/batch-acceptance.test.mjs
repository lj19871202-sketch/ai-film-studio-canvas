import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { episodeScope } from "../lib/episode-scope.mjs";
import { CONTENT_REVIEW_ITEMS } from "../lib/content-acceptance.mjs";
import { AUDIO_REVIEW_ITEMS } from "../lib/audio-qc.mjs";
import { WorkflowState, WORKFLOW_STAGES, deliveryUnits, stageProblems } from "../lib/workflow-state.mjs";
import { createJob, loadJob, updateJob } from "../lib/job.mjs";
import { discoverMediaBinaries, run } from "../lib/ffmpeg.mjs";
import { planReview, hash, mediaEvidence, read, write } from "../lib/quality-media.mjs";
import { batchProblems, loadIndex, recordHuman, sampleIds, verdict, verifiedRepair } from "../lib/batch-acceptance.mjs";
import { qualityGateProblems } from "../lib/quality-gate.mjs";
import { runScreening } from "../lib/quality-runner.mjs";
import { mockReview, humanInput } from "./quality-fixture.mjs";
import { digest } from "../lib/canvas-runtime.mjs";

const media = discoverMediaBinaries();
process.env.CODEX_BIN = path.join(os.tmpdir(), "film-test-no-codex");
const mediaTest = media.ffmpeg && media.ffprobe ? test : test.skip;
const config = { project_id: "demo", aspect: "16:9", resolution: "720P", channels: { route: "A" }, quality_engine: { gate: "off", batch_acceptance: "assisted" } };
const taskFile = "06_video/video-tasks.json";
const cli = (root, file, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(`../${file}.mjs`, import.meta.url)), "--project", root, ...args], { encoding: "utf8", windowsHide: true });
function fixture(t, count = 6, episodes = 2) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-quality-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const shots = Array.from({ length: count * episodes }, (_, i) => ({ shot_id: `S${i+1}`, episode_id: 1 + Math.floor(i / count), duration: 1, action: "树叶摇动", scene_id: "park", shot_size: "远景" }));
  const tasks = shots.map(s => ({ shot_id: s.shot_id, status: "success", prompt: "风吹树叶", provider: "demo", model_id: `m${s.episode_id}` }));
  write(root, "00_producer/project.json", config);
  write(root, "04_storyboard/storyboard.json", { shots });
  write(root, taskFile, { tasks });
  const clip = id => path.join(root, `06_video/clips/${id}.mp4`);
  fs.mkdirSync(path.dirname(clip("S1")));
  run(media.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=1", "-c:v", "libx264", clip("S1")]);
  for (const { shot_id } of shots.slice(1)) fs.copyFileSync(clip("S1"), clip(shot_id));
  const screen = opts => runScreening(root, { media, review: mockReview, ...opts });
  return { root, shots, tasks, clip, screen };
}

test("低风险空镜按段抽检，样本失败转整段复核，接力只接受真实上游", context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "frame-policy-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const shots = Array.from({ length: 9 }, (_, index) => ({ shot_id: "S" + (index + 1), episode_id: 1,
    segment_id: "segment", scene_id: "park", action: "树叶摇动", shot_size: "远景" }));
  shots[6].must_hit = ["树叶上的露珠"];
  shots[7].link = { mode: "image-relay", from: "S7", anchor: "new-composition" };
  shots[8].link = { ...shots[7].link, from: "S8" };
  shots[8].high_risk = true;
  write(root, "00_producer/project.json", { episodes: 2, channels: { route: "A", video_model: "demo/reference" }, segment_link_mode: "ref2va" });
  write(root, "04_storyboard/storyboard.json", { shots: [...shots, { ...shots[7], shot_id: "S10", episode_id: 2 }] });
  const scopeOf = () => episodeScope(root, "E01");
  assert.equal(scopeOf().relays.size, 0);
  write(root, "00_producer/channel-plan.json", { video: { models: [{ spec: "demo/reference", modes: ["imageReference:1"] }] } });
  const scope = scopeOf();
  assert.deepEqual([...scope.relays.keys()], ["S8"]);
  assert.equal(episodeScope(root, "E02").relays.size, 0);
  write(root, "05_assets/park.png", "park");
  const tasks = shots.filter(shot => shot.shot_id !== "S8").map(({ shot_id }) => {
    const frame_file = "05_assets/frames/" + shot_id + ".png";
    write(root, frame_file, shot_id);
    return { shot_id, frame_file, frame_ready: true, references: [{ kind: "location", id: "park", file: "05_assets/park.png" }] };
  });
  write(root, "05_assets/frame-tasks.json", { tasks });
  const audit = (...args) => {
    const result = cli(root, "audit_must_hit", "--episode", "E01", ...args);
    assert.equal(result.status, 0, result.stderr);
    return read(root, "04_storyboard/must-hit.json").shots;
  };
  const workflow = new WorkflowState(root);
  for (const stage of WORKFLOW_STAGES.slice(0, 8)) {
    workflow.start(stage.id);
    workflow.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
  }
  const local = new WorkflowState(root, null, { episode: scope.id });
  local.start("frames");
  audit();
  local.finish("frames", "awaiting_approval");
  const rows = audit("--sample");
  assert.deepEqual(rows.map(row => row.status), ["pending", "pending", "sampled", "sampled", "sampled", "pending", "pending", "relay", "pending"]);
  assert.equal(rows[3].sample.anchor, "S2");
  assert.throws(() => local.approve("frames", "fixture"), /验收状态/);
  audit("--mark", "S1=pass,S2=pass,S6=pass,S7=pass,S9=pass");
  local.approve("frames", "fixture");
  assert.equal(local.inspect().next, "videos");
  assert.equal(read(root, "04_storyboard/frame-approval/E01.json").samples.filter(row => row.status === "sampled").length, 3);
  write(root, "05_assets/park.png", "changed");
  assert.equal(local.inspect().stages.frames.status, "stale");
  write(root, "05_assets/park.png", "park");
  local.start("frames");
  local.finish("frames", "awaiting_approval");
  const failed = audit("--mark", "S1=pass,S2=fail,S6=pass,S7=pass,S9=pass");
  assert.equal(failed[2].status, "pending");
  audit("--mark", "S2=pass");
  assert.throws(() => local.approve("frames", "fixture"), /验收状态/);
  audit("--mark", "S3=pass,S4=pass,S5=pass");
  local.approve("frames", "fixture");
  assert.equal(local.inspect().next, "videos");
  const problems = () => stageProblems(root, "videos", { scope }).filter(problem => problem.startsWith("S8："));
  const relay = scope.relays.get("S8");
  write(root, relay.file, "tail");
  write(root, "06_video/clips/S7.mp4", "clip7");
  write(root, "06_video/clips/S8.mp4", "clip8");
  const sha = file => digest(fs.readFileSync(path.resolve(root, file)));
  write(root, taskFile, { tasks: [{ shot_id: "S7", status: "success" }, { shot_id: "S8", status: "success", tail_frame_from: "S7",
    upstream_sha256: sha("06_video/clips/S7.mp4"), tail_frame_file: relay.file, tail_frame_sha256: sha(relay.file), image_reference_files: [relay.file] }] });
  assert.deepEqual(problems(), []);
  write(root, relay.file, "changed");
  assert.match(problems().join(), /尾帧/);
  write(root, "05_assets/frames/S3.png", "changed");
  assert.equal(local.inspect().stages.frames.status, "stale");
});

test("中低风险按集稳定抽检，分开向上取整", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ shot_id: `S${i}`, level: i < 20 ? "medium" : "low" }));
  const sample = sampleIds(rows, "E01");
  assert.equal(sample.length, 7);
  assert.deepEqual(sample, sampleIds(rows.reverse(), "E01"));
});

mediaTest("分集首帧、视频审批与全剧汇总隔离，未就绪的下一集不阻塞上一集", async context => {
  const { root, screen, clip, tasks } = fixture(context, 1, 2);
  write(root, "00_producer/project.json", { ...config, episodes: 2 });
  write(root, "00_producer/canvas-selection.json", { source: "registry", provider: "toonflow", workspace: "toonflow", board: "ai-film-studio-canvas", applied_at: new Date().toISOString() });
  const frames = path.join(root, "05_assets/frames");
  fs.mkdirSync(frames, { recursive: true });
  const clips = fs.readFileSync(clip("S2"));
  fs.unlinkSync(clip("S2"));
  const shared = new WorkflowState(root);
  for (const stage of WORKFLOW_STAGES.slice(0, 8)) {
    shared.start(stage.id);
    shared.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
  }
  const inspect = episode => new WorkflowState(root, null, { episode, readOnly: true }).inspect();
  const runEpisode = (episode, ...args) => cli(root, "canvas_workflow", "--episode", episode, ...args);
  assert.equal(runEpisode("E02", "--stage", "videos", "--foreground").status, 2);
  assert.equal(runEpisode("E01", "--stage", "frames", "--shots", "S2", "--foreground").status, 2);
  assert.equal(runEpisode("E01", "--stage", "frames", "--concurrency", "9", "--foreground").status, 2);
  assert.equal(runEpisode("E03", "--check").status, 2);
  const frameTasks = [];
  for (const [index, task] of tasks.entries()) {
    const episode = `E0${index + 1}`;
    const id = task.shot_id;
    if (index === 1) fs.writeFileSync(clip(id), clips);
    const frame = path.join(frames, `${id}.png`);
    run(media.ffmpeg, ["-v", "error", "-i", clip(id), "-frames:v", "1", frame]);
    frameTasks.push({ shot_id: id, frame_ready: true, frame_file: `05_assets/frames/${id}.png` });
    write(root, "05_assets/frame-tasks.json", { tasks: frameTasks });
    const audit = runEpisode(episode, "--stage", "frames", "--foreground");
    assert.equal(audit.status, 2, audit.stderr);
    assert.equal(inspect(episode).stages.frames.status, "awaiting_approval", audit.stderr);
    assert.ok(fs.existsSync(path.join(root, `05_assets/review/ai/${episode}/index.md`)));
    const mark = cli(root, "audit_must_hit", "--episode", episode, "--mark", `${id}=pass`);
    assert.equal(mark.status, 0, mark.stderr);
    const approved = runEpisode(episode, "--approve", "frames", "--note", "测试核对");
    assert.equal(approved.status, 0, approved.stderr);
    assert.equal(inspect(episode).next, "videos");
    assert.equal(read(root, `04_storyboard/frame-approval/${episode}.json`).shots[id].sha256, digest(fs.readFileSync(frame)));
    const result = await screen({ episode });
    assert.deepEqual(result.errors, []);
    recordHuman(root, humanInput(result.episodes[0]));
    const accepted = runEpisode(episode, "--stage", "videos", "--foreground");
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(inspect(episode).stages.videos.status, "passed");
    if (index === 0) {
      assert.equal(inspect().stages.render.status, "blocked");
      assert.equal(inspect().stages.videos.completed, 1);
      assert.equal(inspect("E02").stages.videos.status, "blocked");
      assert.equal(inspect(episode).next, "render");
      assert.equal(runEpisode(episode, "--stage", "publish", "--foreground").status, 2);
      const delivery = new WorkflowState(root, null, { episode });
      const unit = deliveryUnits(root, delivery.scope)[0];
      const options = ["--film", unit.film, "--timeline", unit.timeline, "--qc", unit.qc];
      delivery.start("render");
      write(root, unit.timeline, { shots: [{ shot_id: id, source: "06_video/clips/S1.mp4", duration: 1, source_in: 0 }] });
      fs.copyFileSync(clip(id), path.join(root, unit.film));
      write(root, unit.qc, { checks: [{ ok: true }] });
      assert.deepEqual(stageProblems(root, "render", { scope: delivery.scope }), []);
      delivery.finish("render", "passed");
      delivery.start("review");
      delivery.finish("review", "awaiting_approval");
      assert.throws(() => delivery.approve("review", "fixture"), /缺少内容验收/);
      for (const [file, items] of [["review_content", CONTENT_REVIEW_ITEMS], ["review_audio", AUDIO_REVIEW_ITEMS]]) {
        const marked = cli(root, file, ...options, "--mark", items.map(([key]) => key + "=pass").join(","), "--note", "fixture");
        assert.equal(marked.status, 0, marked.stderr);
      }
      delivery.approve("review", "fixture");
      delivery.start("publish");
      write(root, unit.kit, "kit");
      const cover = "07_delivery/episodes/E01/cover.jpg";
      write(root, cover, "cover");
      delivery.finish("publish", "awaiting_approval");
      delivery.approve("publish", "fixture");
      assert.equal(inspect(episode).next, null);
      assert.equal(inspect().stages.publish.completed, 1);
      write(root, cover, "changed");
      assert.equal(inspect(episode).next, "publish");
      write(root, cover, "cover");
      assert.equal(inspect(episode).next, null);
      assert.equal(runEpisode("E02", "--stage", "render", "--foreground").status, 2);
    }
  }
  assert.equal(inspect().next, "render");
  assert.equal(inspect("E01").next, null);
  fs.writeFileSync(path.join(frames, "S2.png"), "X2");
  assert.equal(inspect("E02").stages.frames.status, "stale");
  assert.equal(inspect("E01").stages.videos.status, "passed");
  assert.equal(inspect().stages.render.status, "blocked");
  assert.equal(cli(root, "canvas_workflow", "--stage", "videos", "--foreground").status, 2);
});

mediaTest("旧版批审按摘要一次性迁入，旧自动放行与旧配置不生效", async t => {
  const { root, screen, tasks, shots } = fixture(t, 3, 1);
  const policy = { version: 1, confidence: 0.9, sample_rate: 0.2 };
  const row = planReview(root).rows[0];
  const digest = hash([policy, config.aspect, config.resolution, "A", null, null, null, null, null, [], null, shots[0], shots[1], tasks[0], row.video.relative, row.video.sha256, row.prompt.sha256]);
  const report = { shot_id: "S1", video_sha256: row.video.sha256, prompt_sha256: row.prompt.sha256, screening: { input_sha256: digest } };
  const old = { project: "demo", policy, assisted: true, rows: [{ shot_id: "S1", input_sha256: digest, report_sha256: hash(report) }],
    decisions: { S1: "pass" }, events: [{ by: "reviewer", note: "历史记录", at: new Date().toISOString(), decisions: [{ shot_id: "S1", result: "pass" }] }] };
  write(root, "07_delivery/reviews/reports/S1.json", report);
  write(root, "07_delivery/reviews/batch-acceptance.json", { ...old, state_sha256: hash(old) });
  assert.equal(cli(root, "review_batch", "--migrate").status, 0);
  write(root, "07_delivery/reviews/batch-acceptance.json", {});
  const result = await screen();
  assert.equal(result.episodes[0].mode, "shadow");
  assert.deepEqual(result.episodes[0].pending, ["S2", "S3"]);
  assert.equal(loadIndex(root).episodes.E01.decisions.S1.migrated, true);
});

mediaTest("旧熔断与旧退回不被辅助模式绕过，审核器范围可冻结相关集", async t => {
  const { root, screen } = fixture(t, 3, 2);
  const old = { project: "demo", rows: [{ shot_id: "S2" }], decisions: { S2: "major" }, breaker: { shot_id: "S2" } };
  write(root, "07_delivery/reviews/batch-acceptance.json", { ...old, state_sha256: hash(old) });
  const result = await screen();
  assert.ok(result.episodes.every(e => e.frozen));
  assert.ok(loadIndex(root).episodes.E01.rows[1].reasons.includes("历史凭证待复核"));
  for (const ep of result.episodes) recordHuman(root, { ...humanInput(ep), resolve: true });
  recordHuman(root, { ...humanInput(result.episodes[0], ["S2"], "major"), scope: "reviewer" });
  assert.ok(loadIndex(root).episodes.E02.breaker);
});

mediaTest("13 阶段 videos 等待本集人工，交付不重提，签收后只用缓存，换片阻断下游", async t => {
  const { root, screen, clip } = fixture(t, 3, 1);
  write(root, "00_producer/canvas-selection.json", { source: "registry", provider: "toonflow", workspace: "toonflow", board: "ai-film-studio-canvas", applied_at: new Date().toISOString() });
  const workflow = new WorkflowState(root);
  for (const stage of WORKFLOW_STAGES.slice(0, 9)) {
    workflow.start(stage.id);
    workflow.finish(stage.id, "passed", stage.manual ? { approval: { note: "fixture" } } : {});
  }
  const result = await screen();
  const waiting = cli(root, "canvas_workflow", "--stage", "videos", "--foreground");
  assert.equal(waiting.status, 2, waiting.stderr);
  assert.match(waiting.stderr, /待人工/);
  const deliver = cli(root, "canvas_workflow", "--deliver");
  assert.match(deliver.stderr, /待人工/);
  assert.doesNotMatch(deliver.stderr, /须单独授权|提交生成/);
  const job = createJob(root, { stage: "videos", total: 3 });
  updateJob(root, job.batch_id, { phase: "videos:review", status: "interrupted" });
  const resumedJob = cli(root, "canvas_workflow", "--job-resume", job.batch_id);
  assert.equal(resumedJob.status, 0, resumedJob.stderr);
  for (let n = 0; n < 100 && loadJob(root, job.batch_id).status === "running"; n++) await new Promise(resolve => setTimeout(resolve, 100));
  const status = cli(root, "canvas_workflow", "--job-status", job.batch_id);
  assert.match(status.stdout, /待人工 3 镜/);
  assert.equal(loadJob(root, job.batch_id).status, "awaiting_approval");
  write(root, "07_delivery/quality/human.json", humanInput(result.episodes[0]));
  const accepted = cli(root, "review_batch", "--human-file", "07_delivery/quality/human.json");
  assert.equal(accepted.status, 0, accepted.stderr);
  const resumed = cli(root, "canvas_workflow", "--stage", "videos", "--foreground");
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(new WorkflowState(root).inspect().next, "render");
  fs.appendFileSync(clip("S2"), "changed");
  const after = new WorkflowState(root).inspect();
  assert.equal(after.stages.videos.status, "stale");
  assert.equal(after.stages.render.status, "blocked");
});

mediaTest("全渠道按集初筛、授权、抽检、重大退回、分范围刷新与解除", async t => {
  const { root, screen, tasks, shots } = fixture(t);
  assert.ok(qualityGateProblems(root).length);
  assert.equal(cli(root, "review_batch", "--run", "--max-shots", "1").status, 2);
  const first = await screen();
  assert.deepEqual(first.errors, []);
  assert.equal(first.reviewed, 12);
  const [one, two] = first.episodes;
  assert.equal(one.pending.length, 6);
  assert.equal(two.mode, "shadow");
  assert.throws(() => recordHuman(root, { ...humanInput(one), by: "codex" }), /真实审核人/);
  assert.ok(recordHuman(root, { ...humanInput(one), enable_assisted: true }).ready);
  const next = loadIndex(root).episodes.E02;
  assert.equal(next.mode, "assisted");
  assert.equal(next.pending.length, 3);
  const accepted = recordHuman(root, humanInput(next));
  assert.equal(accepted.automatic.length, 3);
  assert.deepEqual(qualityGateProblems(root), []);
  tasks[1].notes = "不改变创作输入";
  write(root, taskFile, { tasks });
  assert.equal((await screen()).reused, 12);
  const timeline = "06_edit/timeline-E01.json";
  const sources = shots.slice(0, 6).map(({ shot_id, duration }) => ({ shot_id, duration, source: `06_video/clips/${shot_id}.mp4` }));
  write(root, timeline, { shots: sources });
  assert.deepEqual(qualityGateProblems(root, "render", path.join(root, timeline)), []);
  write(root, timeline, { shots: sources.reverse() });
  assert.match(batchProblems(root, timeline).join(), /时间线/);
  write(root, timeline, { shots: sources.reverse() });
  const bad = accepted.automatic[0];
  const rejected = recordHuman(root, humanInput(next, [bad], "reject"));
  assert.ok(rejected.pending.includes(bad));
  assert.equal((await screen()).ready, false);
  const frozen = recordHuman(root, { ...humanInput(next, [bad], "major"), scope: "model" });
  assert.ok(frozen.breaker);
  assert.deepEqual(batchProblems(root, timeline), []);
  assert.throws(() => recordHuman(root, { ...humanInput(frozen), resolve: true }), /刷新/);
  const redo = await screen();
  assert.equal(redo.reviewed, 6);
  assert.equal(redo.episodes[1].pending.length, 6);
  assert.throws(() => recordHuman(root, humanInput(next)), /当前分集/);
  assert.ok(recordHuman(root, { ...humanInput(redo.episodes[1]), resolve: true }).ready);
  assert.deepEqual(batchProblems(root), []);
  recordHuman(root, { ...humanInput(one, ["S1"], "major"), scope: "project" });
  assert.ok(Object.values(loadIndex(root).episodes).every(e => e.breaker));
});

mediaTest("单镜不冒充全量，换片仅复审本镜及两侧接缝，其他集可单独使用", async t => {
  const { root, screen, clip, tasks } = fixture(t);
  const first = await screen({ shot: "S3" });
  assert.equal(first.reviewed, 1);
  assert.equal(first.ready, false);
  assert.ok(batchProblems(root).length);
  const result = await screen();
  assert.equal(result.cached, 1);
  for (const ep of result.episodes) recordHuman(root, humanInput(ep));
  fs.appendFileSync(clip("S3"), "changed");
  assert.ok(batchProblems(root).length);
  const partial = await screen({ shot: "S3" });
  assert.equal(partial.reviewed, 1);
  assert.equal(partial.ready, false);
  const rest = await screen({ episode: "E01" });
  assert.equal(rest.reviewed, 2);
  assert.equal(rest.cached, 1);
  assert.deepEqual(rest.episodes[0].pending, ["S3"]);
  recordHuman(root, humanInput(rest.episodes[0]));
  tasks[2].prompt = "新提示词";
  write(root, taskFile, { tasks });
  const changed = await screen({ shot: "S3" });
  assert.equal(changed.reviewed, 1);
  assert.deepEqual(changed.episodes[0].pending, ["S3"]);
  fs.rmSync(clip("S2"));
  assert.equal((await screen({ episode: "E02" })).ready, true);
  assert.ok(batchProblems(root).length);
});

mediaTest("真实硬检、抽帧缓存、接缝与关键事实，证据丢失拒绝放行", async t => {
  const { root, screen, shots } = fixture(t, 5, 1);
  shots[1].must_hit = ["树叶"];
  shots[2].action = "复杂连续动作";
  write(root, "04_storyboard/storyboard.json", { shots });
  const { rows } = planReview(root);
  assert.deepEqual(rows.map(r => r.risk.percents.length), [5,5,8,3,5]);
  const a = rows[0];
  const evidence = mediaEvidence(root, a, media);
  assert.deepEqual(mediaEvidence(root, a, {}), evidence);
  for (const [change, reason] of [[{ duration: 3 }, /时长不足/], [{ native_dialogue: true }, /缺少音轨/]]) {
    assert.throws(() => mediaEvidence(root, { ...a, shot: { ...a.shot, ...change } }, media), reason);
  }
  assert.throws(() => mediaEvidence(root, { ...a, aspect: "9:16" }, media), /画幅/);
  const result = await screen();
  assert.deepEqual(result.errors, []);
  const ep = recordHuman(root, humanInput(result.episodes[0]));
  const report = read(root, ep.rows[1].report);
  for (const patch of [{ facts: [] }, { seams: [] }, { observations: [] }, { confidence: 0.89 }]) {
    assert.equal(verdict(rows[1], { ...report, screening: { ...report.screening, ...patch } }).level, "high");
  }
  assert.equal(verdict(rows[1], { ...report, screening: { ...report.screening, verdict: "fail" } }).blocking, true);
  fs.rmSync(path.join(root, report.screening.frames[0].file));
  assert.match(batchProblems(root).join(), /证据变化/);
});

mediaTest("审核中断可恢复，审核中输入变化不得签收", async t => {
  const { root, screen, tasks } = fixture(t, 3, 1);
  const interrupted = await screen({ concurrency: 1, review: opts => {
    if (opts.context.shot_id === "S2") throw new Error("模拟断开");
    return mockReview(opts);
  }});
  assert.match(interrupted.errors.join(), /模拟断开/);
  assert.equal(loadIndex(root).episodes.E01.screening_pending, true);
  assert.equal((await screen()).cached, 1);
  const failed = await screen({ noCache: true, review: () => { throw new Error("强制复审中断"); } });
  assert.ok(failed.errors.length);
  assert.equal((await screen()).reviewed, 3);
  const changed = await screen({ noCache: true, review: opts => {
    tasks[0].prompt = "临时换词";
    write(root, taskFile, { tasks });
    return mockReview(opts);
  }});
  assert.match(changed.errors.join(), /输入变化/);
  assert.ok(batchProblems(root).length);
});

mediaTest("同一参考变更跨集定位真实引用，按可用区间抽帧，未用素材不触发全审", async t => {
  const { root, screen, tasks } = fixture(t, 4, 2);
  const file = "05_assets/test.png";
  write(root, file, "asset-v1");
  for (const i of [1, 5]) tasks[i].reference_manifest = { entries: [{ file, purpose: "identity" }] };
  write(root, taskFile, { tasks });
  const row = planReview(root).rows[1];
  const mediaRow = mediaEvidence(root, { ...row, handle: 0.25, shot: { ...row.shot, duration: 0.5 } }, media);
  assert.equal(mediaRow.source_in, 0.25);
  assert.deepEqual(mediaRow.frames.map(f => f.time), [0.3, 0.5, 0.7]);
  const original = await screen();
  for (const ep of original.episodes) recordHuman(root, humanInput(ep));
  write(root, "05_assets/unused.png", "asset-unused");
  assert.equal((await screen()).reused, 8);
  write(root, file, "asset-v2");
  const changed = await screen();
  assert.equal(changed.reviewed, 2);
  assert.deepEqual(changed.episodes.map(ep => ep.pending), [["S2"], ["S6"]]);
  recordHuman(root, { ...humanInput(changed.episodes[0], ["S2"], "major"), scope: "asset" });
  assert.ok(loadIndex(root).episodes.E02.breaker);
});

mediaTest("高危问题从当前报告建队列，修复后须人工验收才可关闭", async t => {
  const { root, screen, tasks } = fixture(t, 1, 1);
  const result = await screen({ review: opts => mockReview(opts, { issues: [{ type: "action", severity: "high", confidence: 0.99,
    description: "动作方向错误", evidence: [opts.context.evidence[0].file], root_cause: "运镜错误", repair_suggestion: "修正方向" }] }) });
  assert.deepEqual(result.errors, []);
  assert.throws(() => recordHuman(root, humanInput(result.episodes[0])), /硬性阻断/);
  assert.match(qualityGateProblems(root).join(), /High/);
  const build = cli(root, "repair_queue", "--build", "--json");
  assert.equal(build.status, 0, build.stderr);
  const item = JSON.parse(build.stdout).items[0];
  const repeated = cli(root, "repair_queue", "--build", "--episode", "E01", "--json");
  assert.equal(JSON.parse(repeated.stdout).items[0].repair_id, item.repair_id);
  tasks[0].repair_authorization_id = "test";
  write(root, taskFile, { tasks });
  const repaired = await screen();
  assert.throws(() => verifiedRepair(root, "S1"), /人工验收/);
  recordHuman(root, humanInput(repaired.episodes[0]));
  assert.ok(qualityGateProblems(root).length);
  const outcome = cli(root, "repair_outcome", "--issue", item.issue_ids[0], "--repair", item.repair_id, "--by", "reviewer", "--outcome", "verified_resolved");
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.deepEqual(qualityGateProblems(root), []);
});
