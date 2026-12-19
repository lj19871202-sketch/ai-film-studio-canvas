import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WorkflowState, WORKFLOW_STAGES, stageProblems, stageFingerprint, deliveryUnits } from "../lib/workflow-state.mjs";
import { digest } from "../lib/canvas-runtime.mjs";
import { registerMediaReview } from "../lib/media-review.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-state-"));
const write = (relative, value) => {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};
const run = (extra) => spawnSync(process.execPath, [path.join(scripts, "canvas_workflow.mjs"), "--project", root, ...extra], { encoding: "utf8", env: { ...process.env, TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" } });

assert.equal(WORKFLOW_STAGES.length, 13);
assert.equal(
  WORKFLOW_STAGES.find((stage) => stage.id === "publish").manual,
  true,
  "发布包必须人工确认封面与标题候选，不能自动通过",
);
const workflowSource = fs.readFileSync(path.join(scripts, "canvas_workflow.mjs"), "utf8");
assert.match(
  workflowSource,
  /if \(id === "publish"\)[\s\S]*?problems\.length \? "failed" : "awaiting_approval"/,
  "发布包生成后必须停在待人工确认",
);
assert.match(
  workflowSource,
  /"cleanup_canvas\.mjs"[\s\S]*?"--policy", "safe"[\s\S]*?"08_records\/canvas-cleanup-auto\.json"/,
  "发布节点前必须按安全策略自动回收可证明无用的节点",
);
assert.match(
  workflowSource,
  /if \(id === "canvas"\)[\s\S]*?const problems = stageProblems\(project, id\)/,
  "画布同步完成后必须用当前同步清单复核，不能只凭 push 成功就判通过",
);
assert.match(
  workflowSource,
  /if \(id === "frames"\)[\s\S]*?const problems = stageProblems\(project, id, \{ scope, pendingMarks: Boolean\(scope\) \}\)[\s\S]*?awaiting_approval/,
  "首帧结束前必须复核 MUST-HIT 与首帧证据，缺图不能进入人工验收",
);
assert.match(
  workflowSource,
  /else if \(config\.channels\?\.route !== "C"\)[\s\S]*?未知视频制作路线/,
  "路线 C 不能落入只支持路线 A 的视频任务脚本",
);
assert.doesNotMatch(
  workflowSource,
  /else await runtime\.run\("prepare_video_tasks\.mjs"/,
  "未知或实拍路线不能用路线 A 脚本兜底",
);
assert.match(
  workflowSource,
  /if \(id === "publish"\)[\s\S]*?try \{\s*await publishRuntimeNode\(\);[\s\S]*?\} catch/,
  "发布状态节点失败不能把已生成的发布包判为失败",
);
assert.match(
  workflowSource,
  /async function refreshUiPlan[\s\S]*?uiApprovalProblems/,
  "已有界面计划必须先按台账刷新，并校验计划变化后的授权",
);
assert.match(
  workflowSource,
  /if \(uiGenerationMode\)[\s\S]*?audit_references\.mjs/,
  "Computer Use 资产路径必须补做参考审计，不能绕过资产阶段闸门",
);
assert.match(workflowSource, /runtime\.run\("make_review_sheets\.mjs", \["--project", project, "--input", "05_assets\/frames", "--out", "05_assets\/review\/ai"\]\)/, "首帧联系表必须收到项目目录与项目相对路径");
assert.match(workflowSource, /if \(pendingFrames\.length\)[\s\S]*?configuration_pending: true/, "缺首帧时必须停在配置记录，不能制作空联系表或登记待验收");
assert.match(workflowSource, /const status = frameConfig \? "configured"/, "配置完成但尚未付费不是生成失败");
assert.match(workflowSource, /function frameCounts\(\)[\s\S]*?status === "frame-missing"/, "首帧请求失败必须进入批次摘要的 failed/anomalies");
assert.match(workflowSource, /args\.shots \? \["--shots", String\(args\.shots\)\]/, "首帧试片必须把指定镜头传入桥接");
assert.match(workflowSource, /args\["max-shots"\] \? \["--max-shots", String\(args\["max-shots"\]\)\]/, "首帧试片必须把张数上限传入桥接");
assert.match(workflowSource, /args\["force-frames"\] \? \["--force-frames"\]/, "失败首帧重试必须允许定向覆盖");
const bridgeSource = fs.readFileSync(path.join(scripts, "toonflow_bridge.mjs"), "utf8");
assert.doesNotMatch(
  bridgeSource,
  /if \(done\.generated\)[\s\S]{0,300}else if \(allowPaid\) \{\s*generated -= 1;/,
  "已提交但失败的首帧请求不能退回 --max-shots 额度",
);
assert.match(bridgeSource, /done\.error \? \{ error: done\.error \}/, "首帧失败原因必须写入台账");
assert.match(
  bridgeSource,
  /item\?\.kind === "character" && item\?\.use === "suppress_identity"/,
  "闭盔镜头的人脸参考抑制不能被缺角色校验重新拦回",
);
const syncCanvasSource = fs.readFileSync(path.join(scripts, "sync_canvas.mjs"), "utf8");
assert.match(
  syncCanvasSource,
  /const pending =[\s\S]{0,220}state\.uncovered\.length > 0[\s\S]{0,100}state\.localChanged/,
  "--status 必须把未发布分镜集计为待同步，不能误报已同步",
);
assert.equal(new WorkflowState(root).inspect().next, "intake");
assert.throws(() => new WorkflowState(root).assertReady("publish"), /前置阶段 intake 未通过/);
const skipped = run(["--stage", "publish"]);
assert.equal(skipped.status, 2, skipped.stderr);
assert.equal(fs.existsSync(path.join(root, "00_producer/.canvas-runtime-descriptor.json")), false, "越级不能启动共享会话或写运行描述");
const localIntake = run(["--stage", "intake"]);
assert.equal(localIntake.status, 2, "未确认立项应停在待处理，但不需要 Toonflow");
assert.doesNotMatch(localIntake.stderr, /MCP|Toonflow 桌面端/);
assert.equal(fs.existsSync(path.join(root, "00_producer/.canvas-runtime-descriptor.json")), false);

write("00_producer/project.json", {
  brief_status: "confirmed", field_sources: { genre: "user", duration: "user" },
  input_mode: "auto", episodes: 1, episodes_source: "user", channels: { route: "C", status: "confirmed" },
});
const intake = new WorkflowState(root);
intake.start("intake");
intake.finish("intake", "awaiting_approval");
assert.throws(() => intake.approve("intake", "  "), /必须填写 --note/);
intake.approve("intake", "用户已在对话确认九项与单集时长");
assert.equal(intake.inspect().stages.intake.status, "passed");
assert.ok(intake.state.stages.intake.approval.decision_snapshot, "人工决定保留独立快照，不受后续进度回写影响");
assert.throws(() => intake.approve("publish", "越级"), /前置阶段|不是人工确认/);

const pendingRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-pending-change-"));
fs.mkdirSync(path.join(pendingRoot, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(pendingRoot, "00_producer/project.json"), JSON.stringify({
  brief_status: "confirmed", field_sources: { genre: "user", duration: "user" },
  input_mode: "auto", episodes: 1, episodes_source: "user", genre: "儿童奇幻",
  channels: { route: "C", status: "confirmed" },
}));
const pending = new WorkflowState(pendingRoot);
pending.start("intake");
pending.finish("intake", "awaiting_approval");
const pendingConfig = JSON.parse(fs.readFileSync(path.join(pendingRoot, "00_producer/project.json"), "utf8"));
pendingConfig.genre = "改为科幻";
fs.writeFileSync(path.join(pendingRoot, "00_producer/project.json"), JSON.stringify(pendingConfig));
const pendingView = pending.inspect();
assert.equal(pendingView.stages.intake.status, "stale", "待审批阶段输入变化必须失效，不能继续用旧结果审批");
assert.throws(() => pending.approve("intake", "按旧内容确认"), /尚未执行/);

const scopeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-scope-"));
const scopeFile = path.join(scopeRoot, "00_producer/project.json");
const scopeWrite = (change) => {
  const current = JSON.parse(fs.readFileSync(scopeFile, "utf8"));
  change(current);
  fs.writeFileSync(scopeFile, JSON.stringify(current));
};
fs.mkdirSync(path.join(scopeRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(scopeRoot, "03_direction"), { recursive: true });
fs.writeFileSync(scopeFile, JSON.stringify({
  title: "范围测试片",
  format: "brand-film",
  platform: "视频号",
  language: "zh-CN",
  episodes: 1,
  episodes_source: "user",
  target_duration: 60,
  duration_scope: "per-episode",
  series: false,
  brief_status: "confirmed",
  input_mode: "auto",
  field_sources: {
    input_mode: "user", genre: "user", emotional_promise: "user", audience: "user",
    duration: "user", protagonist: "user", budget: "user", platform: "user",
    ratio: "user", resolution: "user",
  },
  audience: "通勤人群",
  genre: "都市剧情",
  emotional_promise: "先压抑后释放",
  protagonist: "一名夜班司机",
  aspect: "9:16",
  resolution: "1080P",
  width: 1080,
  height: 1920,
  fps: 30,
  output_spec_status: "confirmed",
  channel_status: "confirmed",
  channels: { route: "C", status: "confirmed", route_selection: { source: "user", note: "用户选择实拍混剪" } },
  budget: { paid_allowed: false, amount_limit: null },
  visual_style: "电影写实，低饱和",
  dialogue_style: "短句",
  subtitle: "中文硬字幕",
  storyboard_rules: { shot_pace: "standard" },
}));
const styleEntry = "semi-real-cinematic-cg";
fs.writeFileSync(path.join(scopeRoot, "03_direction/visual-bible.json"), JSON.stringify({ style: { style_ref: styleEntry } }));
fs.writeFileSync(path.join(scopeRoot, "03_direction/style-choice.json"), JSON.stringify({
  status: "confirmed", style_ref: styleEntry, style_digest: styleEntry,
  source: "user", confirmed_at: new Date().toISOString(),
}));
const scopeState = new WorkflowState(scopeRoot);
for (const id of ["intake", "spec", "channels", "style"]) {
  scopeState.start(id);
  scopeState.finish(id, "awaiting_approval");
  scopeState.approve(id, `${id} 的人工依据`);
}
assert.equal(scopeState.inspect().stages.style.status, "passed");

scopeWrite((config) => { config.genre = "硬核科幻"; });
assert.equal(scopeState.inspect().stages.intake.status, "stale", "审批后改创作输入必须让立项失效");
scopeWrite((config) => { config.genre = "都市剧情"; });
assert.equal(scopeState.inspect().stages.intake.status, "passed", "恢复原值后不应继续失效");

scopeWrite((config) => { config.resolution = "2K"; });
const resolutionView = scopeState.inspect();
assert.equal(resolutionView.stages.intake.status, "passed", "只改分辨率不应让立项失效");
assert.equal(resolutionView.stages.spec.status, "stale", "改分辨率必须让规格阶段失效");
scopeWrite((config) => { config.resolution = "1080P"; });

scopeWrite((config) => { config.channels.video_model = "demo/video"; });
const channelView = scopeState.inspect();
assert.equal(channelView.stages.spec.status, "passed", "只改渠道模型不应让规格阶段失效");
assert.equal(channelView.stages.channels.status, "stale", "改模型必须让渠道阶段失效");
scopeWrite((config) => { delete config.channels.video_model; });

scopeWrite((config) => { config.visual_style = "高饱和拼贴"; });
const styleView = scopeState.inspect();
assert.equal(styleView.stages.channels.status, "passed", "只改导演风格不应让渠道阶段失效");
assert.equal(styleView.stages.style.status, "stale", "改导演风格必须让风格阶段失效");

const episodeReviewRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-review-"));
const reviewWrite = (relative, value) => {
  const file = path.join(episodeReviewRoot, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};
reviewWrite("00_producer/project.json", { episodes: 2, channels: { route: "C" } });
reviewWrite("04_storyboard/storyboard.json", { shots: [{ shot_id: "S001", episode_id: 1 }, { shot_id: "S002", episode_id: 2 }] });
for (const episode of ["E01", "E02"]) {
  reviewWrite(`07_delivery/${episode}.mp4`, "film");
  reviewWrite(`06_edit/timeline-${episode}.json`, { shots: [] });
  reviewWrite(`07_delivery/episodes/${episode}/qc-report.json`, { checks: [] });
  reviewWrite(`07_delivery/episodes/${episode}/content-acceptance.json`, { checks: {} });
}
const episodeReview = new WorkflowState(episodeReviewRoot);
for (const definition of WORKFLOW_STAGES) {
  if (definition.id === "review") break;
  episodeReview.start(definition.id);
  episodeReview.finish(definition.id, "passed", definition.manual ? { approval: { note: "前序确认" } } : {});
}
episodeReview.start("review");
episodeReview.finish("review", "awaiting_approval");
reviewWrite("07_delivery/episodes/E01/content-acceptance.json", { checks: { story: { status: "pass" } } });
assert.equal(episodeReview.inspect().stages.review.status, "awaiting_approval", "人工逐项标记内容验收不能把待验收阶段判成 stale");
assert.doesNotThrow(() => episodeReview.assertReady("review"), "标记完成后必须允许登记内容验收");
episodeReview.state.stages.review.status = "running";
episodeReview.finish("review", "passed", { approval: { note: "已逐项验收" } });
assert.equal(episodeReview.inspect().stages.review.status, "passed");
reviewWrite("07_delivery/episodes/E01/content-acceptance.json", { checks: { story: { status: "fail" } } });
assert.equal(episodeReview.inspect().stages.review.status, "stale", "验收通过后篡改分集验收记录必须失效");

const singleReviewRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-review-single-"));
const singleReviewWrite = (relative, value) => {
  const file = path.join(singleReviewRoot, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};
singleReviewWrite("00_producer/project.json", { episodes: 1, channels: { route: "C" } });
singleReviewWrite("04_storyboard/storyboard.json", { shots: [{ shot_id: "S001" }] });
singleReviewWrite("07_delivery/film.mp4", "film");
singleReviewWrite("06_edit/timeline.json", { shots: [] });
singleReviewWrite("07_delivery/qc-report.json", { checks: [] });
singleReviewWrite("07_delivery/content-acceptance.json", { checks: { cold_goal: { status: "pass", note: "已看片", checked_at: new Date().toISOString() } } });
const singleReview = new WorkflowState(singleReviewRoot);
for (const definition of WORKFLOW_STAGES) {
  if (definition.id === "review") break;
  singleReview.start(definition.id);
  singleReview.finish(definition.id, "passed", definition.manual ? { approval: { note: "前序确认" } } : {});
}
singleReview.start("review");
singleReview.finish("review", "awaiting_approval");
singleReview.state.stages.review.status = "running";
singleReview.finish("review", "passed", { approval: { note: "已逐项验收" } });
assert.equal(singleReview.inspect().stages.review.status, "passed");
singleReviewWrite("07_delivery/content-acceptance.json", { checks: { cold_goal: { status: "fail" } } });
assert.equal(singleReview.inspect().stages.review.status, "stale", "单片内容验收通过后篡改验收记录必须失效");

const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-legacy-"));
fs.mkdirSync(path.join(legacyRoot, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(legacyRoot, "00_producer/canvas-workflow.json"), JSON.stringify({ version: 2, stages: { publish: { status: "passed" }, deliver: { status: "passed" } } }));
const legacy = new WorkflowState(legacyRoot);
assert.equal(legacy.inspect().next, "intake");
assert.equal(legacy.inspect().stages.publish.status, "blocked");

const ordered = new WorkflowState(root);
for (const definition of WORKFLOW_STAGES) {
  ordered.state.stages[definition.id] = { status: "passed", input_sha256: "old" };
}
ordered.save();
const stale = ordered.inspect();
assert.equal(stale.stages.intake.status, "stale");
assert.equal(stale.stages.spec.status, "blocked");
assert.equal(stale.stages.publish.status, "blocked");

const chainRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-chain-"));
const chain = new WorkflowState(chainRoot);
for (const definition of WORKFLOW_STAGES) {
  chain.start(definition.id);
  chain.finish(definition.id, "passed", definition.manual ? { approval: { note: "已确认" } } : {});
}
assert.equal(chain.inspect().next, null);
const previousFrames = chain.state.stages.frames;
chain.start("frames");
chain.finish("frames", "awaiting_approval");
assert.equal(chain.inspect().stages.videos.status, "blocked");
chain.state.stages.frames = previousFrames;
chain.state.stages.frames.finished_at = new Date(Date.now() + 1000).toISOString();
assert.equal(chain.inspect().stages.videos.status, "stale", "上游重新执行后，下游旧通过必须失效");

const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-output-"));
const outputState = new WorkflowState(outputRoot);
for (const id of ["intake", "spec", "channels", "style", "script", "storyboard"]) {
  outputState.start(id);
  outputState.finish(id, "passed", { approval: { note: "已确认" } });
}
fs.mkdirSync(path.join(outputRoot, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(outputRoot, "00_producer/canvas-selection.json"), JSON.stringify({
  source: "registry",
  provider: "toonflow",
  workspace: "toonflow",
  board: "ai-film-studio-canvas",
  selected_at: new Date().toISOString(),
  applied_at: new Date().toISOString(),
}));
outputState.start("canvas");
fs.mkdirSync(path.join(outputRoot, "04_storyboard"), { recursive: true });
fs.writeFileSync(path.join(outputRoot, "04_storyboard/.canvas-sync.json"), JSON.stringify({ synchronized_at: "2026-11-26T01:18:24.000Z" }));
outputState.finish("canvas", "passed");
assert.equal(outputState.inspect().stages.canvas.status, "passed", "阶段输出在完成时写入后，不得让本阶段立即失效");
assert.notEqual(outputState.state.stages.canvas.started_input_sha256, outputState.state.stages.canvas.input_sha256, "执行开始与完成的输入证据分别留痕");

write("00_producer/project.json", {
  brief_status: "confirmed", field_sources: { genre: "user", duration: "user" },
  input_mode: "auto", episodes: 1, episodes_source: "user", aspect: "9:16", resolution: "720P",
  width: 720, height: 1280, output_spec_status: "confirmed", channels: { route: "A", status: "confirmed" },
});
write("02_script/script.json", { lines: [] });
write("04_storyboard/storyboard.json", { shots: [{ shot_id: "S001" }, { shot_id: "S002", must_hit: ["动作完整"] }] });
write("05_assets/frames/S001.png", "frame-one");
write("05_assets/frames/S002.png", "frame-two");
write("05_assets/frame-tasks.json", { tasks: [
  { shot_id: "S001", frame_file: "05_assets/frames/S001.png", frame_ready: true },
  { shot_id: "S002", frame_file: "05_assets/frames/S002.png", frame_ready: true },
] });
write("04_storyboard/must-hit.json", { shots: [
  { shot_id: "S001", status: "no-checklist", visual_file: "05_assets/frames/S001.png", visual_sha256: digest("frame-one") },
  { shot_id: "S002", status: "pass", visual_file: "05_assets/frames/S002.png", visual_sha256: digest("frame-two") },
] });
assert.ok(stageProblems(root, "frames", { approval: true }).some((item) => item.includes("人工通过记录")), "无 MUST-HIT 的镜头也不能免除整体首帧审批");
write("05_assets/frame-tasks.json", { tasks: [
  { shot_id: "S001", frame_file: "05_assets/frames/S001.png", frame_ready: false },
  { shot_id: "S002", frame_file: "05_assets/frames/S002.png", frame_ready: true },
] });
assert.ok(
  stageProblems(root, "frames").some((item) => item.includes("S001") && item.includes("未就绪")),
  "旧首帧文件存在但 frame_ready=false 时不能进入验收",
);
write("05_assets/frame-tasks.json", { tasks: [
  { shot_id: "S001", frame_file: "05_assets/frames/S001.png", frame_ready: true },
  { shot_id: "S002", frame_file: "05_assets/frames/S002.png", frame_ready: true },
] });
const noExecution = run(["--approve", "frames", "--note", "两张首帧已逐张查看"]);
assert.equal(noExecution.status, 2, noExecution.stderr);
const frames = new WorkflowState(root);
for (const id of ["intake", "spec", "channels", "style", "script", "storyboard", "canvas", "assets"]) {
  frames.start(id);
  frames.finish(id, "passed", { approval: { note: "测试前序确认" } });
}
frames.start("frames");
frames.finish("frames", "awaiting_approval");
frames.save();
const approved = run(["--approve", "frames", "--note", "两张首帧已逐张查看，主体与动作符合分镜"]);
assert.equal(approved.status, 0, approved.stderr);
assert.equal(stageProblems(root, "frames", { approval: true }).length, 0);
write("05_assets/frames/S001.png", "changed-frame");
assert.ok(stageProblems(root, "frames", { approval: true }).some((item) => item.includes("S001")));
assert.equal(new WorkflowState(root).inspect().stages.frames.status, "stale");

const assetRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-assets-"));
fs.mkdirSync(path.join(assetRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(assetRoot, "04_storyboard"), { recursive: true });
fs.mkdirSync(path.join(assetRoot, "05_assets/master"), { recursive: true });
fs.mkdirSync(path.join(assetRoot, "05_assets/characters"), { recursive: true });
fs.writeFileSync(path.join(assetRoot, "00_producer/project.json"), JSON.stringify({ channels: { route: "A" } }));
fs.writeFileSync(path.join(assetRoot, "04_storyboard/storyboard.json"), JSON.stringify({ shots: [{ shot_id: "S001" }] }));
fs.writeFileSync(path.join(assetRoot, "05_assets/asset-tasks.json"), JSON.stringify({ tasks: [{ id: "master", status: "generated" }] }));
fs.writeFileSync(path.join(assetRoot, "05_assets/asset-manifest.json"), JSON.stringify({
  master: "05_assets/master/a.png",
  characters: [{ id: "C01", master: "05_assets/characters/C01_master_v01.png" }],
}));
fs.writeFileSync(path.join(assetRoot, "05_assets/master/a.png"), "asset-one");
fs.writeFileSync(path.join(assetRoot, "05_assets/characters/C01_master_v01.png"), "character-one");
assert.match(
  stageProblems(assetRoot, "assets", { approving: true }).join("\n"),
  /缺少资产看图登记/,
  "资产审批必须有 review_media 看图登记",
);
registerMediaReview({ project: assetRoot, file: "05_assets/master/a.png", task: "master", note: "核对主图造型与文字", session: "asset-review-1" });
assert.deepEqual(stageProblems(assetRoot, "assets", { approving: true }), []);
const assetBefore = stageFingerprint(assetRoot, "assets");
write("reviews/FRAMES-DOWNSTREAM.json", { session: "FRAMES-DOWNSTREAM", items: [{ file: "05_assets/frames/S001.png" }] });
assert.equal(
  stageFingerprint(assetRoot, "assets"),
  assetBefore,
  "下游首帧复核记录不能使已通过的资产审批失效",
);
fs.writeFileSync(path.join(assetRoot, "05_assets/master/a.png"), "asset-two");
assert.notEqual(stageFingerprint(assetRoot, "assets"), assetBefore, "资产文件变化必须使审批失效");
const assetApprovalRecord = {
  note: "资产已逐张核对",
  confirmed_at: new Date().toISOString(),
  assets: [
    { id: "master", file: "05_assets/master/a.png", sha256: digest("asset-two") },
    { id: "characters:C01:master", file: "05_assets/characters/C01_master_v01.png", sha256: digest("character-one") },
  ],
};
fs.writeFileSync(path.join(assetRoot, "00_producer/asset-approval.json"), JSON.stringify({
  subject_sha256: stageFingerprint(assetRoot, "assets"),
  ...assetApprovalRecord,
}));
assert.deepEqual(
  stageProblems(assetRoot, "assets", { approval: true }).filter((item) => item.includes("人工通过记录")),
  [],
  "审批记录必须绑定当前资产文件",
);
fs.writeFileSync(path.join(assetRoot, "05_assets/characters/C01_master_v01.png"), "character-two");
assert.ok(
  stageProblems(assetRoot, "assets", { approval: true }).some((item) => item.includes("人工通过记录")),
  "角色图片字节变化必须使资产审批失效",
);
fs.writeFileSync(path.join(assetRoot, "05_assets/asset-tasks.json"), JSON.stringify({ tasks: [{ id: "master", status: "failed" }] }));
assert.ok(
  stageProblems(assetRoot, "assets").some((item) => item.includes("资产任务未完成")),
  "失败的资产任务不能被人工审批洗白",
);
fs.writeFileSync(path.join(assetRoot, "05_assets/asset-tasks.json"), JSON.stringify({ tasks: [{ id: "master", status: "generated" }] }));

const canvasRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-canvas-selection-"));
fs.mkdirSync(path.join(canvasRoot, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(canvasRoot, "00_producer/project.json"), JSON.stringify({ canvas: { provider: "toonflow", workspace: "toonflow", board: "ai-film-studio-canvas" } }));
assert.match(stageProblems(canvasRoot, "canvas").join("\n"), /缺少画布选择留痕/);
fs.writeFileSync(path.join(canvasRoot, "00_producer/canvas-selection.json"), JSON.stringify({ source: "default", provider: "toonflow", workspace: "toonflow", board: "ai-film-studio-canvas" }));
assert.match(stageProblems(canvasRoot, "canvas").join("\n"), /默认值|未经用户选择/);
fs.writeFileSync(path.join(canvasRoot, "00_producer/canvas-selection.json"), JSON.stringify({ source: "registry", provider: "toonflow", workspace: "toonflow", board: "ai-film-studio-canvas", applied_at: new Date().toISOString() }));
assert.doesNotMatch(stageProblems(canvasRoot, "canvas").join("\n"), /缺少画布选择留痕|默认值|未经用户选择/);

const directoryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-directory-"));
fs.mkdirSync(path.join(directoryRoot, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(directoryRoot, "00_producer/project.json"), JSON.stringify({ channels: { route: "A" } }));
fs.mkdirSync(path.join(directoryRoot, "05_assets/master"), { recursive: true });
fs.writeFileSync(path.join(directoryRoot, "05_assets/master/a.png"), "one");
const directoryBefore = stageFingerprint(directoryRoot, "assets");
fs.writeFileSync(path.join(directoryRoot, "05_assets/master/a.png"), "two");
assert.notEqual(stageFingerprint(directoryRoot, "assets"), directoryBefore, "目录中媒体变化必须使指纹变化");
const progressConfig = JSON.parse(fs.readFileSync(path.join(directoryRoot, "00_producer/project.json"), "utf8"));
progressConfig.budget = { paid_allowed: true, amount_limit: null, used: 0, note: "第一次资产授权" };
fs.writeFileSync(path.join(directoryRoot, "00_producer/project.json"), JSON.stringify(progressConfig));
const beforeProgress = stageFingerprint(directoryRoot, "intake");
progressConfig.updated_at = "2026-11-26T00:00:00.000Z";
progressConfig.budget.used = 12;
progressConfig.budget.note = "本次仅重试失败资产";
progressConfig.channels.checked_at = "2026-11-26T00:00:00.000Z";
progressConfig.channels.connection_error = null;
fs.writeFileSync(path.join(directoryRoot, "00_producer/project.json"), JSON.stringify(progressConfig));
assert.equal(stageFingerprint(directoryRoot, "intake"), beforeProgress, "生成进度回写不能把项目退回立项");
progressConfig.budget.amount_limit = 100;
fs.writeFileSync(path.join(directoryRoot, "00_producer/project.json"), JSON.stringify(progressConfig));
assert.notEqual(stageFingerprint(directoryRoot, "intake"), beforeProgress, "预算上限变化必须重新确认");
progressConfig.budget.max_assets_per_run = 40;
fs.writeFileSync(path.join(directoryRoot, "00_producer/project.json"), JSON.stringify(progressConfig));
assert.notEqual(stageFingerprint(directoryRoot, "assets"), directoryBefore, "下游资产阶段仍需感知批次上限");

const timelineDependencyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-videos-"));
fs.mkdirSync(path.join(timelineDependencyRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(timelineDependencyRoot, "06_edit"), { recursive: true });
fs.writeFileSync(path.join(timelineDependencyRoot, "00_producer/project.json"), JSON.stringify({ channels: { route: "A" } }));
fs.writeFileSync(path.join(timelineDependencyRoot, "06_edit/timeline.json"), JSON.stringify({ shots: [] }));
const videosBefore = stageFingerprint(timelineDependencyRoot, "videos");
fs.writeFileSync(path.join(timelineDependencyRoot, "06_edit/timeline.json"), JSON.stringify({ shots: [{ shot_id: "S001" }] }));
assert.equal(
  stageFingerprint(timelineDependencyRoot, "videos"),
  videosBefore,
  "render 重写 timeline 不能把已通过的 videos 阶段判成过期",
);

const publishRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-publish-"));
fs.mkdirSync(path.join(publishRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(publishRoot, "04_storyboard"), { recursive: true });
fs.mkdirSync(path.join(publishRoot, "06_edit"), { recursive: true });
fs.mkdirSync(path.join(publishRoot, "07_delivery"), { recursive: true });
fs.writeFileSync(path.join(publishRoot, "00_producer/project.json"), JSON.stringify({ channels: { route: "A" } }));
fs.writeFileSync(path.join(publishRoot, "04_storyboard/storyboard.json"), JSON.stringify({ shots: [{ shot_id: "S001" }] }));
fs.writeFileSync(path.join(publishRoot, "06_edit/timeline.json"), JSON.stringify({ output: "07_delivery/film.mp4", shots: [{ shot_id: "S001" }] }));
fs.writeFileSync(path.join(publishRoot, "07_delivery/film.mp4"), "film");
fs.writeFileSync(path.join(publishRoot, "07_delivery/qc-report.json"), JSON.stringify({ checks: [] }));
fs.writeFileSync(path.join(publishRoot, "07_delivery/publish-kit.md"), "# 旧发布包");
fs.writeFileSync(path.join(publishRoot, "07_delivery/cover.jpg"), "cover");
assert.match(
  stageProblems(publishRoot, "publish").join("\n"),
  /缺少内容验收/,
  "旧发布包不能替代当前成片的内容验收",
);

const seriesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-series-"));
fs.mkdirSync(path.join(seriesRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(seriesRoot, "04_storyboard"), { recursive: true });
fs.writeFileSync(path.join(seriesRoot, "00_producer/project.json"), JSON.stringify({ episodes: 2, channels: { route: "A" } }));
fs.writeFileSync(path.join(seriesRoot, "04_storyboard/storyboard.json"), JSON.stringify({ shots: [{ shot_id: "S001", episode_id: 1 }, { shot_id: "S002", episode_id: 2 }] }));
assert.deepEqual(deliveryUnits(seriesRoot).map((unit) => unit.id), ["E01", "E02"]);
assert.ok(stageProblems(seriesRoot, "render").some((item) => item.includes("E02")));
assert.ok(stageProblems(seriesRoot, "review").some((item) => item.includes("E01")));
fs.mkdirSync(path.join(seriesRoot, "06_edit"), { recursive: true });
fs.writeFileSync(path.join(seriesRoot, "06_edit/timeline-master.json"), JSON.stringify({ shots: [] }));
assert.deepEqual(
  deliveryUnits(seriesRoot).map((unit) => unit.id),
  ["E01", "E02"],
  "衍生合集时间线不能替代逐集交付、QC 与内容验收",
);

const videoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-video-sha-"));
fs.mkdirSync(path.join(videoRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(videoRoot, "04_storyboard"), { recursive: true });
fs.mkdirSync(path.join(videoRoot, "06_video/clips"), { recursive: true });
fs.writeFileSync(path.join(videoRoot, "00_producer/project.json"), JSON.stringify({ channels: { route: "A" } }));
fs.writeFileSync(path.join(videoRoot, "04_storyboard/storyboard.json"), JSON.stringify({ shots: [{ shot_id: "S001" }] }));
fs.writeFileSync(path.join(videoRoot, "06_video/video-tasks.json"), JSON.stringify({
  tasks: [{ shot_id: "S001", status: "success", output_file: "06_video/clips/S001.mp4", clip_sha256: digest("clip-one") }],
}));
fs.writeFileSync(path.join(videoRoot, "06_video/clips/S001.mp4"), "clip-one");
assert.deepEqual(stageProblems(videoRoot, "videos"), []);
fs.writeFileSync(path.join(videoRoot, "06_video/clips/S001.mp4"), "clip-two");
assert.ok(
  stageProblems(videoRoot, "videos").some((item) => item.includes("S001") && item.includes("不一致")),
  "片段字节被替换后 videos 阶段必须失效",
);
fs.writeFileSync(path.join(videoRoot, "04_storyboard/storyboard.json"), JSON.stringify({ shots: [{ shot_id: "S001" }, { shot_id: "S002" }] }));
fs.writeFileSync(path.join(videoRoot, "06_video/clips/S002.mp4"), "next");
fs.writeFileSync(path.join(videoRoot, "06_video/video-tasks.json"), JSON.stringify({ tasks: [
  { shot_id: "S001", status: "success", clip_sha256: digest("clip-two") },
  { shot_id: "S002", status: "success", clip_sha256: digest("next"), tail_frame_from: "S001", upstream_sha256: digest("clip-one") },
] }));
assert.match(stageProblems(videoRoot, "videos").join(), /S002.*S001.*换片/);

const routeCRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-route-c-"));
fs.mkdirSync(path.join(routeCRoot, "00_producer"), { recursive: true });
fs.mkdirSync(path.join(routeCRoot, "04_storyboard"), { recursive: true });
fs.mkdirSync(path.join(routeCRoot, "06_video/clips"), { recursive: true });
fs.writeFileSync(path.join(routeCRoot, "00_producer/project.json"), JSON.stringify({ channels: { route: "C" } }));
fs.writeFileSync(path.join(routeCRoot, "04_storyboard/storyboard.json"), JSON.stringify({ shots: [{ shot_id: "S001" }, { shot_id: "S002", source: "05_assets/real/S002.mov" }] }));
fs.mkdirSync(path.join(routeCRoot, "05_assets/real"), { recursive: true });
fs.writeFileSync(path.join(routeCRoot, "05_assets/real/S002.mov"), "real-clip");
assert.deepEqual(
  stageProblems(routeCRoot, "videos"),
  ["S001：缺少用户实拍片段。"],
  "路线 C 必须同时识别 06_video/clips 与分镜声明的 source/video 路径",
);
const routeCFingerprint = stageFingerprint(routeCRoot, "videos");
fs.writeFileSync(path.join(routeCRoot, "05_assets/real/S002.mov"), "real-clip-v2");
assert.notEqual(stageFingerprint(routeCRoot, "videos"), routeCFingerprint, "路线 C 的声明实拍文件变化必须使 videos 失效");
fs.writeFileSync(path.join(routeCRoot, "06_video/clips/S001.mp4"), "clip-one");
assert.deepEqual(stageProblems(routeCRoot, "videos"), [], "路线 C 的逐镜实拍素材齐全后可以进入渲染");

write("00_producer/project.json", { channels: { route: "B" } });
assert.ok(stageProblems(root, "videos").some((item) => item.includes("路线 B")), "路线 B 缺样张不能进入渲染");

for (const relative of ["04_storyboard/storyboard.json", "06_edit/timeline.json", "07_delivery/film.mp4", "07_delivery/qc-report.json"]) write(relative, relative.endsWith(".mp4") ? "film-v1" : { shots: [{ shot_id: "S001" }] });
write("07_delivery/content-acceptance.json", { checks: { cold_goal: { status: "pending" } } });
assert.ok(stageProblems(root, "review").length > 0, "有文件不等于七项内容验收通过");
write("07_delivery/film.mp4", "film-v2");
assert.ok(stageProblems(root, "review").some((item) => item.includes("过期") || item.includes("不匹配")));

const aliasRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-alias-"));
const alias = new WorkflowState(aliasRoot);
for (const id of ["intake", "spec", "channels", "style", "script", "storyboard"]) {
  alias.start(id);
  alias.finish(id, "passed", { approval: { note: "已确认" } });
}
fs.mkdirSync(path.join(aliasRoot, "00_producer"), { recursive: true });
fs.writeFileSync(path.join(aliasRoot, "00_producer/canvas-selection.json"), JSON.stringify({ source: "registry", provider: "toonflow", workspace: "toonflow", board: "ai-film-studio-canvas", applied_at: new Date().toISOString() }));
const aliasRun = spawnSync(process.execPath, [path.join(scripts, "canvas_workflow.mjs"), "--project", aliasRoot, "--prepare"], { encoding: "utf8", env: { ...process.env, TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" } });
assert.doesNotMatch(aliasRun.stderr, /assets 不能执行：前置阶段 canvas 未通过/, "别名不能把自己的后续阶段误判为越级");

const longForeground = spawnSync(process.execPath, [path.join(scripts, "canvas_workflow.mjs"), "--project", chainRoot, "--stage", "canvas"], { encoding: "utf8", env: { ...process.env, TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" } });
assert.equal(longForeground.status, 2, "长阶段不能在前台阻塞 Codex 流");
assert.match(longForeground.stderr, /--detach/, "必须提示改用后台批次");

const deliverRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-deliver-"));
const deliver = new WorkflowState(deliverRoot);
for (const definition of WORKFLOW_STAGES.slice(0, 11)) {
  deliver.start(definition.id);
  deliver.finish(definition.id, "passed", definition.manual ? { approval: { note: "已确认" } } : {});
}
deliver.start("review");
deliver.finish("review", "awaiting_approval");
deliver.save();
const deliverWaiting = spawnSync(process.execPath, [path.join(scripts, "canvas_workflow.mjs"), "--project", deliverRoot, "--deliver"], { encoding: "utf8", env: { ...process.env, TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" } });
assert.equal(deliverWaiting.status, 2, "待人工验收时 --deliver 必须停下");
assert.match(deliverWaiting.stderr, /review 当前状态为 awaiting_approval/, "--deliver 不能越过待确认的 review");
assert.doesNotMatch(deliverWaiting.stderr, /Toonflow|MCP/, "待验收检查不能提前启动画布会话");

deliver.state.stages.review.status = "passed";
deliver.state.stages.review.approval = { note: "已确认", confirmed_at: new Date().toISOString() };
deliver.state.stages.publish = { status: "awaiting_approval" };
deliver.save();
const deliverPublish = spawnSync(process.execPath, [path.join(scripts, "canvas_workflow.mjs"), "--project", deliverRoot, "--deliver"], { encoding: "utf8", env: { ...process.env, TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" } });
assert.equal(deliverPublish.status, 2, "待确认的 publish 必须停下");
assert.match(deliverPublish.stderr, /publish 当前状态为 awaiting_approval/, "已通过 review 后 --deliver 应从 publish 继续，不能重跑 render");

const interrupted = new WorkflowState(aliasRoot, null, { readOnly: true });
interrupted.state.stages.intake.status = "running";
interrupted.save();
const interruptedView = new WorkflowState(aliasRoot, null, { readOnly: true }).inspect();
assert.equal(interruptedView.stages.intake.status, "failed");
assert.match(interruptedView.stages.intake.reason, /中断/);

const liveRoot = fs.mkdtempSync(path.join(os.tmpdir(), "film-workflow-live-"));
fs.mkdirSync(path.join(liveRoot, "00_producer/jobs"), { recursive: true });
fs.writeFileSync(path.join(liveRoot, "00_producer/canvas-workflow.json"), JSON.stringify({
  version: 1,
  stages: { intake: { status: "running", input_sha256: "live" } },
  events: [],
}));
const liveJobFile = path.join(liveRoot, "00_producer/jobs/INTAKE-LIVE.json");
fs.writeFileSync(liveJobFile, JSON.stringify({
  version: 1, batch_id: "INTAKE-LIVE", stage: "intake", status: "running",
  pid: process.pid, created_at: new Date().toISOString(),
}));
const liveGuard = new WorkflowState(liveRoot);
assert.equal(liveGuard.state.stages.intake.status, "running", "活跃批次仍在运行时，旁路命令不能把阶段改判失败");
assert.equal(new WorkflowState(liveRoot, null, { readOnly: true }).inspect().stages.intake.status, "running", "--check 不能把仍在运行的后台批次误报为中断");
assert.equal(
  new WorkflowState(liveRoot, null, { readOnly: true }).inspect().stages.spec.status,
  "blocked",
  "running 的前序阶段必须阻断下游",
);
fs.writeFileSync(liveJobFile, JSON.stringify({
  version: 1, batch_id: "INTAKE-LIVE", stage: "intake", status: "running",
  pid: 999999, created_at: new Date().toISOString(),
}));
const deadGuard = new WorkflowState(liveRoot);
assert.equal(deadGuard.state.stages.intake.status, "failed", "进程已退出时才允许把 running 判为中断");
console.log("canvas-workflow：顺序、执行留痕、独立人工审批、变更失效与旧状态隔离均通过");
