#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  approveExtraRetry,
  beginGeneration,
  markSubmissionAccepted,
  markSubmissionUnknown,
  maxAttemptsOf,
  updateGeneration,
} from "./lib/generation-journal.mjs";
import {
  acknowledgeGenerationAuthorization,
  consumeGenerationAuthorization,
  preflightGenerationAuthorization,
} from "./lib/generation-authorization.mjs";
import { generationSubmissionDecision } from "./lib/generation-task.mjs";
import { isConcurrencyRejection, videoUpstreamIds } from "./lib/video-concurrency.mjs";
import {
  assertNoCanvasSplit,
  canvasBindingOf,
  ensureCanvasBinding,
  resolveCanvasName,
  resolveWorkspacePath,
} from "./lib/canvas-binding.mjs";
import { ensureDir, findFfprobe, parseArgs, probeDuration } from "./lib/ffmpeg.mjs";
import { normalizeStoryboardRules, storyboardPromptHints } from "./lib/storyboard-rules.mjs";
import { assertCanvasBoardFresh } from "./lib/canvas-board.mjs";
import {
  channelGate,
  confirmedModelOf,
  storyboardContractProblems,
  videoGenerationResolutionOf,
} from "./lib/channel-gate.mjs";
import { creationGateProblems } from "./lib/creation-gates.mjs";
import { enforceDirectingGates } from "./lib/directing-gates.mjs";
import { clipFingerprint } from "./lib/clip-fingerprint.mjs";
import { promptSpecProblemsForConfig } from "./lib/model-prompt-specs.mjs";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import {
  generationSourceOf,
} from "./lib/canvas-provider.mjs";
import { channelModelOf } from "./lib/channel-model.mjs";
import {
  composeNegative,
  composePositive,
  findStyle,
} from "./lib/style-library.mjs";
import {
  mimeForImage,
  resolveFrameReferences,
} from "./lib/frame-references.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import {
  extractTailFrame,
  extractTailClip,
  tailClipPath,
  tailFramePath,
  usableTailTime,
} from "./lib/tail-frame.mjs";
import {
  assertRef2VABinding,
  assertTailBinding,
  imageModelReferenceLimit,
  imageReferenceLimit,
  modelModes,
  planFl2vaFrames,
  videoLink,
  resolveShotVideoRoute,
  selectRef2VAMode,
  supportsMultiReference,
  audioReferenceLimit,
} from "./lib/video-modes.mjs";
import {
  dialogueIdsOf,
  framePromptLineFor,
  lipSyncCapabilityOf,
  nativeAudioOf,
  resolveLipSync,
} from "./lib/lip-sync.mjs";
import { resolveShotAudioReferences } from "./lib/audio-reference.mjs";
import { directingFrameLines, directingPromptLines } from "./lib/directing-fields.mjs";
import { findSharedReferenceNode, reclaimTemporaryWorkNode, sharedMediaReferenceLabel, sharedReferenceKind, sharedReferenceLabel, sharedReferenceLabelFromAbsolute } from "./lib/canvas-cleanup.mjs";
import { clearVideoReferenceEdges, identifyMediaReferences, setSharedMediaReference } from "./lib/canvas-media-reference.mjs";
import { listAllCanvasNodes } from "./lib/canvas-nodes.mjs";
import { textStrategyOf, textStrategyPromptLine } from "./lib/text-strategy.mjs";
import { continuousShotPromptLine, mustHitPromptLine } from "./lib/shot-contract.mjs";
import { frameMomentPrompt, helmetLockLine } from "./lib/frame-moment.mjs";
import { archiveTake } from "./lib/takes.mjs";
import {
  collectVideoReferenceCandidates,
  fillReferenceBudget,
  referenceBudgetRecord,
  supplementaryFrameReferences,
} from "./lib/reference-budget.mjs";
import {
  resolutionSelection,
  resolveDeclaredModel,
} from "./lib/model-selection.mjs";
import { aspectFromDimensions, imageSizeFor, normalizeResolution, outputSpecProblems, platformPrompt, ratioSupportProblem, videoRatioSupportProblem } from "./lib/output-spec.mjs";
import { adaptFramePrompt, adaptShotPrompt, buildDedicatedPrompt, buildReferenceManifest, modelPromptProfile, ref2vaLimits, referenceManifestForModel } from "./lib/model-prompt-adapter.mjs";
import { hashFile } from "./lib/evidence.mjs";
import { episodeScope, scopedShotIds } from "./lib/episode-scope.mjs";
import { paidStage } from "./lib/paid-stage.mjs";
import { taskRouter } from "./lib/task-plan.mjs";
import {
  promptLanguagePolicy,
  promptLanguageRecord,
  referencePromptOf,
  resolvePromptLanguage,
  submittedPromptOf,
} from "./lib/prompt-language.mjs";
import { ensureNodeBoundToModel } from "./lib/canvas-node-binding.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/toonflow_bridge.mjs --project <项目目录> [选项]

默认只建节点、写提示词、连参考、配参数，不发起付费生成。
模型优先复用 project.json 的 channels；没有已确认渠道时，先运行 --list-models 由人选择，
再用 --model / --image-model 指定。

  --workspace <目录>     Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>        画布名；默认读 project.json 的 toonflow.canvas，再退回“ai-film-studio-canvas”
  --provider <id>        只列举该供应商的模型（过滤用）
  --model <provider/modelId>   共享视频模型；非混排路线使用
  --model-fl2va <provider/modelId>  混排时 FL2VA 镜头使用的视频模型
  --model-ref2va <provider/modelId> 混排时 Ref2VA 镜头使用的视频模型
  --image-model <provider/modelId>  首帧生图模型，必填；也接受裸 modelId
  --resolution <档位>    默认 720p
  --image-size <档位>    首帧尺寸档位，默认 2K
  --image-timeout <秒>   单张首帧等待上限，默认 300
  --frames-only          只处理首帧，不建视频节点，也不改写 video-tasks.json
  --concurrency <N>      首帧并发数（仅 --frames-only），默认 1
  --video-concurrency <N> 视频提交并发上限，默认读 budget.video_concurrency 或 2
  --force-frames         已有首帧也重新配置/生成
  --no-frame-gen         不调用生图，只读已有首帧
  --keep-frame-nodes     保留“首帧生成”节点（默认生成后删除，保持画布干净）
  --max-frame-refs <N>   首帧最多连接几张资产参考图，默认 8
  --no-frame-refs        不连接资产参考图，退化为纯文生图
  --allow-missing-refs   缺角色/道具/场景参考时仍继续生成（会写入 reference_gaps）
  --allow-no-keyframe    FL2VA 缺首帧时仍继续，降级为文生视频（会在台账记 keyframe_gap）
  --allow-stale-clip     分镜/模型/时长已变，仍沿用已有片段（默认拒绝，避免旧画面混入成片）
  --dry-run-config       已有本地片段也重建节点/连线；绝不发起付费生成
  --shots S001,S002      只处理指定镜头
  --segment SEG01        只处理指定剧情段（可用逗号分隔多段）；与 --shots 同时使用时取交集
  --max-shots <N>        本次最多发起 N 次生成；默认取 budget.max_shots_per_run，再退回 1
  --handle <秒>          前后各留多少余量，重生成时多要 2 倍时长，剪辑跳掉片头；默认 0
  --segment-link <模式>  tail-frame 首尾帧接力 / ref2va 尾段参考 / mixed 按镜头混排 / parallel 各镜独立；默认读 project.json
  --no-tail-frame        本次运行改为并行策略，不改项目配置
  --ref2va-tail-seconds <秒>  Ref2VA 从上一镜截取的参考视频时长，默认 3
  --allow-paid           真正调用生成
  --approve-retry S001   人工批准该镜头在次数上限外再生成一次；只批准一次，必须同时给 --approve-retry-by
  --approve-retry-by <批准人>  记录超预算重试的批准人
  --approve-retry-note <说明>  记录超预算重试的人工依据
  --repair-authorization <ID>  使用已审批的二次生成授权；只能处理一个镜头，必须同时给 --repair-executor
  --repair-executor <执行人>   记录本次修复生成的实际执行人
  --strict-prompt-specs  要求所选模型都有 verified 提示词规范；缺规范或 provisional 都阻断
  --budget-note <说明>   付费时必填，记录本轮额度与范围
  --force                已有片段也重新生成
  --timeout <秒>         单镜等待上限，默认 900
  --list-models          只列出可用图片/视频模型与可用状态
  --reconcile-frames     只读扫描画布与本地首帧，把未入账的首帧补进 frame-manifest
  --import-frame-nodes <画布ID>  从旧画布并入指定镜头的首帧节点（仅提示词与参考，不复制输出）
  --rebuild              生成完成后自动重建时间线并渲染`);
  process.exit(0);
}
const project = path.resolve(String(args.project || ""));
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/toonflow_bridge.mjs --project <项目目录> [选项]

默认只建节点、写提示词、连参考、配参数，不发起付费生成。
模型优先复用 project.json 的 channels；没有已确认渠道时，先运行 --list-models 由人选择，
再用 --model / --image-model 指定。

  --workspace <目录>     Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>        画布名；默认读 project.json 的 toonflow.canvas，再退回“ai-film-studio-canvas”
  --provider <id>        只列举该供应商的模型（过滤用）
  --model <provider/modelId>   共享视频模型；非混排路线使用
  --model-fl2va <provider/modelId>  混排时 FL2VA 镜头使用的视频模型
  --model-ref2va <provider/modelId> 混排时 Ref2VA 镜头使用的视频模型
  --image-model <provider/modelId>  首帧生图模型，必填；也接受裸 modelId
  --resolution <档位>    默认 720p
  --image-size <档位>    首帧尺寸档位，默认 2K
  --image-timeout <秒>   单张首帧等待上限，默认 300
  --concurrency <N>      首帧并发数（仅 --frames-only），默认 1
  --video-concurrency <N> 视频提交并发上限，默认读 budget.video_concurrency 或 2
  --force-frames         已有首帧也重新配置/生成
  --no-frame-gen         不调用生图，只读已有首帧
  --keep-frame-nodes     保留“首帧生成”节点（默认生成后删除，保持画布干净）
  --max-frame-refs <N>   首帧最多连接几张资产参考图，默认 8
  --no-frame-refs        不连接资产参考图，退化为纯文生图
  --allow-missing-refs   缺角色/道具/场景参考时仍继续生成（会写入 reference_gaps）
  --allow-no-keyframe    FL2VA 缺首帧时仍继续，降级为文生视频（会在台账记 keyframe_gap）
  --allow-stale-clip     分镜/模型/时长已变，仍沿用已有片段（默认拒绝，避免旧画面混入成片）
  --dry-run-config       已有本地片段也重建节点/连线；绝不发起付费生成
  --shots S001,S002      只处理指定镜头
  --segment SEG01        只处理指定剧情段（可用逗号分隔多段）；与 --shots 同时使用时取交集
  --max-shots <N>        本次最多发起 N 次生成；默认取 budget.max_shots_per_run，再退回 1
  --handle <秒>          前后各留多少余量，重生成时多要 2 倍时长，剪辑跳掉片头；默认 0
  --segment-link <模式>  tail-frame 首尾帧接力 / ref2va 尾段参考 / mixed 按镜头混排 / parallel 各镜独立；默认读 project.json
  --no-tail-frame        本次运行改为并行策略，不改项目配置
  --ref2va-tail-seconds <秒>  Ref2VA 从上一镜截取的参考视频时长，默认 3
  --allow-paid           真正调用生成
  --approve-retry S001   人工批准该镜头在次数上限外再生成一次；只批准一次，必须同时给 --approve-retry-by
  --approve-retry-by <批准人>  记录超预算重试的批准人
  --approve-retry-note <说明>  记录超预算重试的人工依据
  --repair-authorization <ID>  使用已审批的二次生成授权；只能处理一个镜头，必须同时给 --repair-executor
  --repair-executor <执行人>   记录本次修复生成的实际执行人
  --budget-note <说明>   付费时必填，记录本轮额度与范围
  --force                已有片段也重新生成
  --timeout <秒>         单镜等待上限，默认 900
  --list-models          只列出可用图片/视频模型与可用状态
  --reconcile-frames     只读扫描画布与本地首帧，把未入账的首帧补进 frame-manifest
  --import-frame-nodes <画布ID>  从旧画布并入指定镜头的首帧节点（仅提示词与参考，不复制输出）
  --rebuild             生成完成后自动重建时间线并渲染`);
  process.exit(1);
}
const bridgeReadOnly =
  Boolean(args["list-models"]) ||
  Boolean(args["reconcile-frames"]) ||
  Boolean(args["import-frame-nodes"]);

const binding = canvasBindingOf(project);
const workspace = path.resolve(
  String(args.workspace || resolveWorkspacePath(project, binding.workspace)),
);
let canvasName;
try {
  canvasName = resolveCanvasName({ project, cliCanvas: args.canvas, workspace });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const boardFile = path.join(project, "04_storyboard/storyboard.json");
const projectFile = path.join(project, "00_producer/project.json");
const bibleFile = path.join(project, "03_direction/visual-bible.json");
const scriptFile = path.join(project, "02_script/script.json");
const tasksFile = path.join(project, "06_video/video-tasks.json");
const clipsDir = path.join(project, "06_video/clips");
const cardManifestFile = path.join(project, "05_assets/card-manifest.json");
const frameManifestFile = path.join(project, "05_assets/frame-manifest.json");
const assetManifestFile = path.join(project, "05_assets/asset-manifest.json");

for (const file of args["list-models"] ? [] : [boardFile]) {
  if (!fs.existsSync(file)) {
    console.error(`缺少必要文件：${file}`);
    process.exit(1);
  }
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const board = readJson(boardFile, {});
const shots = (Array.isArray(board) ? board : board.shots) || [];
if (!args["list-models"] && shots.length === 0) {
  console.error("storyboard.json 没有镜头。先写分镜。");
  process.exit(1);
}
const config = readJson(projectFile, {});
const routeTask = taskRouter(project, config);
// 渠道预检保存的是模型真实能力声明。桥接必须据此决定能不能接参考视频，
// 不能只因为“上一镜有片段”就默认截尾段——模型不接受参考视频时上传必失败。
const channelPlan = readJson(
  path.join(project, config.plan_file || "00_producer/channel-plan.json"),
  null,
);
if (!bridgeReadOnly) {
  const creation = creationGateProblems(project, config);
  for (const item of creation.warnings) console.warn(`提示：${item}`);
  if (creation.problems.length) {
    console.error(`创作层闸门未通过，不能生成首帧/视频：\n${creation.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
}
const textStrategy = textStrategyOf(config, board);
// 只读模式（列模型、对账、导入节点）不受渠道闸门影响；
// 其余模式要么会写台账、要么会配模型、要么会真的生成，必须先有确认渠道。
if (!bridgeReadOnly) {
  const gate = channelGate(project);
  if (!gate.confirmed) {
    console.error(
      `输出渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：首帧与视频生成前必须先选定路线与模型。\n` +
        `  node scripts/plan_channels.mjs --project "${project}"\n` +
        "只列模型可加 --list-models；只对账可加 --reconcile-frames。",
    );
    process.exit(2);
  }
  const framesOnlyRequested = Boolean(args["frames-only"]);
  if (bridgeReadOnly) {
    // 只读查询与对账不能加载生产配置，否则查询模型也会先被渠道、
    // 分镜规则或风格配置拦住。
  } else if (gate.route === "C") {
    console.error(
      "当前路线是 C（实拍混剪）：本脚本不生成首帧，也不建视频节点。\n" +
        "把实拍片段放到分镜声明的 source/video 路径，直接运行 render_film.mjs。",
    );
    process.exit(2);
  } else if (gate.route === "B" && !framesOnlyRequested) {
    console.error(
      "当前路线是 B（首帧运镜保底）：只允许 --frames-only 生成/补齐首帧，不建视频节点、不调视频模型。\n" +
        "首帧齐全后直接运行 render_film.mjs 做运镜合成。",
    );
    process.exit(2);
  } else if (gate.route === "A") {
    // 路线 A 继续执行后面的分镜合同、画布与导演闸门。
  } else if (!["A", "B", "C"].includes(gate.route)) {
    console.error(`未知制作路线：${gate.route || "未填写"}`);
    process.exit(2);
  }
}
if (!bridgeReadOnly) {
  const contractProblems = storyboardContractProblems(board, config, project);
  if (contractProblems.length) {
    console.error(
      `分镜与渠道未对齐：\n${contractProblems.map((item) => `- ${item}`).join("\n")}\n` +
        "先按当前模型复审分镜，再跑 seal_storyboard.mjs 重新盖章。",
    );
    process.exit(2);
  }
  const promptSpec = promptSpecProblemsForConfig(config, {
    strict: Boolean(args["strict-prompt-specs"]),
  });
  for (const item of promptSpec.warnings) console.warn(`提示词规范：${item.message}`);
  if (promptSpec.blocking.length) {
    console.error(
      `提示词规范闸门未通过，不能生成首帧/视频：\n${promptSpec.blocking
        .map((item) => `- ${item.message}`)
        .join("\n")}`,
    );
    process.exit(2);
  }
}
if (!bridgeReadOnly) {
  try {
    assertCanvasBoardFresh(project, { context: "生成首帧/视频" });
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const directing = enforceDirectingGates(project, shots, {
    context: "生成首帧/视频",
  });
  for (const item of directing.warnings) console.warn(`提示：${item}`);
  if (directing.problems.length) {
    console.error(
      `导演闸门未通过，不能生成首帧/视频：\n${directing.problems
        .map((item) => `- ${item}`)
        .join("\n")}`,
    );
    process.exit(2);
  }
}
const bible = readJson(bibleFile, {});
const assetManifest = readJson(assetManifestFile, {
  characters: [],
  locations: [],
  props: [],
});
// 上一镜片头余量优先读时间线实际跳过的 source_in（成片真实剪辑点）；
// 时间线缺失该镜记录时，才回退到任务台账的 handle_in。
const timelineShots = readJson(path.join(project, "06_edit/timeline.json"), {
  shots: [],
}).shots || [];
const timelineHandles = new Map(
  timelineShots
    .filter((shot) => shot?.shot_id && shot.source_in !== undefined && shot.source_in !== null)
    .map((shot) => [shot.shot_id, Number(shot.source_in)]),
);
const timelineDurations = new Map(
  timelineShots
    .filter((shot) => shot?.shot_id && Number(shot.duration) > 0)
    .map((shot) => [shot.shot_id, Number(shot.duration)]),
);
const script = readJson(scriptFile, { lines: [] });
let storyboardRules = null;
if (!args["list-models"]) {
  try {
    storyboardRules = normalizeStoryboardRules(
      config.storyboard_rules || bible.storyboard_rules || {},
    );
  } catch (error) {
    console.error(`storyboard_rules 无效：${error.message}`);
    process.exit(1);
  }
}
const lines = new Map(
  ((Array.isArray(script) ? script : script.lines) || [])
    .filter((line) => line?.line_id)
    .map((line) => [line.line_id, line]),
);
const voiceManifest = readJson(
  path.join(project, "05_audio/voice-manifest.json"),
  null,
);

const episode = episodeScope(project, args.episode);
if (episode) args.shots = scopedShotIds(episode, args.shots).join(",");
const only = args.shots
  ? new Set(String(args.shots).split(",").map((item) => item.trim()).filter(Boolean))
  : null;
const onlySegments = args.segment
  ? new Set(String(args.segment).split(",").map((item) => item.trim()).filter(Boolean))
  : null;
// 镜头筛选在连接 Toonflow 之前就校验：参数写错时不应该先建画布、再报错。
if (only) {
  const known = new Set(shots.map((shot) => shot.shot_id).filter(Boolean));
  const missed = [...only].filter((id) => !known.has(id));
  if (missed.length) {
    console.error(
      `--shots 里这些镜头不存在：${missed.join(", ")}。` +
        `\n可用镜头：${[...known].join(", ") || "（无）"}`,
    );
    process.exit(1);
  }
}
if (onlySegments) {
  const knownSegments = new Set(
    shots.map((shot) => String(shot.segment_id ?? "").trim()).filter(Boolean),
  );
  const missed = [...onlySegments].filter((id) => !knownSegments.has(id));
  if (missed.length) {
    console.error(
      `--segment ${missed.join(",")} 在分镜里不存在。已知段：${[...knownSegments].join(", ") || "（分镜未写 segment_id）"}`,
    );
    process.exit(1);
  }
}
const allowPaid = Boolean(args["allow-paid"]);
if (args["approve-retry"] !== undefined) {
  const shotId = String(args["approve-retry"] || "").trim();
  if (!shotId || !only || only.size !== 1 || !only.has(shotId)) {
    console.error("--approve-retry 必须指定一个存在的镜头，并同时用 --shots 限定该镜头。");
    process.exit(1);
  }
  const approval = approveExtraRetry(project, {
    shotId,
    by: String(args["approve-retry-by"] || "").trim(),
    note: String(args["approve-retry-note"] || args["budget-note"] || "").trim(),
  });
  console.log(`${shotId}: 已记录一次超预算重试批准（${approval.approval_id}）。`);
  process.exit(0);
}
const repairAuthorizationId = args["repair-authorization"] && args["repair-authorization"] !== true
  ? String(args["repair-authorization"])
  : null;
const repairExecutor = args["repair-executor"] && args["repair-executor"] !== true
  ? String(args["repair-executor"]).trim()
  : "";
if (repairAuthorizationId) {
  if (!allowPaid) {
    console.error("--repair-authorization 只能与 --allow-paid 一起使用：授权不等于自动付费，仍需显式开启。");
    process.exit(2);
  }
  if (!only || only.size !== 1) {
    console.error("--repair-authorization 一次只能处理一个镜头：请用 --shots S001 精确限定。");
    process.exit(2);
  }
  if (!repairExecutor) {
    console.error("--repair-authorization 必须同时给 --repair-executor <执行人>。");
    process.exit(2);
  }
}
// 缺首帧默认按路线阻断；只有明确声明“接受文生视频降级”才放行。
const allowNoKeyframe = Boolean(args["allow-no-keyframe"]);
const force = Boolean(args.force);
// 测试/审计用：本地已有占位片段时不跳过节点配置，但仍强制保持未付费。
// 正常产出不会用到；它解决的是“要做连线验证，又不能真的调用生成”的冲突。
const dryRunConfig = Boolean(args["dry-run-config"]);
if (dryRunConfig && allowPaid) {
  console.error("--dry-run-config 与 --allow-paid 不能同时使用：演练模式绝不发起付费生成。");
  process.exit(1);
}
const authorization = allowPaid && !bridgeReadOnly ? paidStage(project, args["frames-only"] ? "frames" : "videos", config, args, episode?.id) : null;
if (authorization) {
  if (args["image-model"] && args["image-model"] !== confirmedModelOf(config, "image_model")) throw new Error("首帧付费模型与已确认渠道不符。");
  if (args["segment-link"] && args["segment-link"] !== (config.segment_link_mode || config.production_profile?.segment_link_mode || "parallel")) throw new Error("提交线路与渠道确认不符。");
  if (args.model && (config.channels?.video_model_fl2va || config.channels?.video_model_ref2va)) throw new Error("混排任务不允许用 --model 覆盖两个线路槽位。");
  const mode = config.segment_link_mode || config.production_profile?.segment_link_mode;
  const targets = shots.filter(shot => (!only || only.has(shot.shot_id)) && (!onlySegments || onlySegments.has(String(shot.segment_id))));
  const routes = args["frames-only"] ? [routeTask("image")] : targets.map(shot => routeTask("video", resolveShotVideoRoute(shot, mode).route));
  if (routes.some(route => route.submit !== "mcp")) {
    console.error("选中任务包含界面生成源，禁止直接通过 MCP 付费提交。");
    process.exit(2);
  }
  const preflightScript = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "preflight_paid.mjs",
  );
  const preflight = spawnSync(
    process.execPath,
    [preflightScript, "--project", project, "--stage", args["frames-only"] ? "frames" : "videos",
      ...(episode ? ["--episode", episode.id, "--shots", args.shots] : [])],
    { encoding: "utf8", windowsHide: true },
  );
  if (preflight.stdout) process.stdout.write(preflight.stdout);
  if (preflight.stderr) process.stderr.write(preflight.stderr);
  if (preflight.status !== 0) {
    console.error(
      "付费前预检未通过，已拒绝发起生成。修完分镜/渠道后重跑。",
    );
    process.exit(preflight.status || 2);
  }
}
// 单次运行闸门：paid_allowed 只判断“是否允许付费”，金额不在此复算；
// 真正防误触发批量的是数量上限。默认 1，必须显式 --max-shots 才放大。
const maxShots = Number(args["max-shots"] ?? config.budget?.max_shots_per_run ?? 1);
if (!Number.isSafeInteger(maxShots) || maxShots < 1) {
  console.error("--max-shots 必须是 ≥1 的整数。");
  process.exit(1);
}
const timeoutSec = Number(args.timeout || 900);
const pollMs = Number(args.poll || 3000);
const masterResolution = String(
  args.resolution ||
    config.resolution ||
    config.channels?.resolution ||
    config.production_profile?.resolution ||
    "720p",
);
const resolutionWanted = String(
  videoGenerationResolutionOf(config) || masterResolution,
);
const imageSizeWanted = String(args["image-size"] || imageSizeFor(masterResolution));
const imageTimeoutSec = Number(args["image-timeout"] || 300);
const framesOnly = Boolean(args["frames-only"]);
// 首帧与视频提交使用独立并发参数；画布节点配置始终串行。
const frameConcurrency = Number(args.concurrency ?? 1);
if (!Number.isInteger(frameConcurrency) || frameConcurrency < 1 || frameConcurrency > 8) {
  console.error("--concurrency 必须是 1–8 的整数。");
  process.exit(1);
}
const configuredVideoConcurrency = Number(
  args["video-concurrency"] ?? config.budget?.video_concurrency ?? 2,
);
if (!Number.isInteger(configuredVideoConcurrency) || configuredVideoConcurrency < 1 || configuredVideoConcurrency > 8) {
  console.error("--video-concurrency 必须是 1–8 的整数。");
  process.exit(1);
}
if (frameConcurrency > 1 && !framesOnly) {
  console.warn("--concurrency 只在 --frames-only 生效；视频请使用 --video-concurrency。");
}
const forceFrames = Boolean(args["force-frames"]);
const noFrameGen = Boolean(args["no-frame-gen"]);
const handleSec = args.handle === undefined ? 0 : Number(args.handle);
if (!Number.isFinite(handleSec) || handleSec < 0) {
  console.error("--handle 必须是 ≥0 的秒数。");
  process.exit(1);
}
const ref2vaTailSeconds =
  args["ref2va-tail-seconds"] === undefined ? 3 : Number(args["ref2va-tail-seconds"]);
if (!Number.isFinite(ref2vaTailSeconds) || ref2vaTailSeconds <= 0 || ref2vaTailSeconds > 10) {
  console.error("--ref2va-tail-seconds 必须是 0–10 之间的正数。");
  process.exit(1);
}
const keepFrameNodes = Boolean(args["keep-frame-nodes"]);
const maxFrameRefs = Number(args["max-frame-refs"] ?? 8);
if (!Number.isInteger(maxFrameRefs) || maxFrameRefs < 0) {
  console.error("--max-frame-refs 必须是 ≥0 的整数。");
  process.exit(1);
}
const useFrameRefs = !Boolean(args["no-frame-refs"]);
const width = Number(board.width || config.width || 1080);
const height = Number(board.height || config.height || 1920);
const specProblems = outputSpecProblems(config, board, { requireResolution: Object.hasOwn(config, "resolution") || ["user", "assumed"].includes(config.field_sources?.resolution) });
if (specProblems.length && !bridgeReadOnly) {
  console.error(specProblems.join("\n"));
  process.exit(2);
}

// 尾帧接力是新项目的默认生成策略；历史项目没有该字段时按并行处理，
// 避免升级技能后突然改变老项目的生成结果。
const SEGMENT_LINK_MODES = new Set(["tail-frame", "ref2va", "mixed", "parallel"]);
const segmentLinkMode = String(
  args["no-tail-frame"]
    ? "parallel"
    : args["segment-link"] ?? config.segment_link_mode ?? "parallel",
)
  .trim()
  .toLowerCase();
if (!SEGMENT_LINK_MODES.has(segmentLinkMode)) {
  console.error(
    `--segment-link "${segmentLinkMode}" 无效：只能是 tail-frame / ref2va / mixed / parallel。`,
  );
  process.exit(1);
}
if (
  segmentLinkMode !== "mixed" &&
  shots.some((shot) => String(shot.video_route ?? "").trim())
) {
  console.error(
    `本次 segment_link_mode=${segmentLinkMode}，但分镜里有逐镜 video_route。\n` +
      "混排不能临时降级为 parallel / tail-frame；要么用 mixed 运行，要么先从分镜删掉 video_route。",
  );
  process.exit(1);
}
if (["tail-frame", "mixed"].includes(segmentLinkMode) && handleSec === 0) {
  console.warn(
    "FL2VA 强首帧/尾帧续接建议加 --handle 1：模型首尾各留余量，抽到的尾帧才落在稳定画面上。",
  );
}

// 视频任务台账必须在任何 Toonflow 调用之前校验：台账不完整时先补
// prepare_video_tasks，不能先建画布、试点 1 镜，再把全量台账写坏。
// 只读/修复模式（首帧、列模型、核对、画布并入）不要求台账完整。
// 未知参数不能静默忽略：例如把 --frames-only 写成 --images-only，
// 会进入视频生成分支并触发台账闸门，甚至被误当成已授权。
const KNOWN_FLAGS = new Set([
  "_",
  "project",
  "workspace",
  "canvas",
  "provider",
  "model",
  "model-fl2va",
  "model-ref2va",
  "image-model",
  "resolution",
  "image-size",
  "image-timeout",
  "frames-only",
  "concurrency",
  "video-concurrency",
  "force-frames",
  "no-frame-gen",
  "keep-frame-nodes",
  "max-frame-refs",
  "no-frame-refs",
  "allow-missing-refs",
  "allow-no-keyframe",
  "allow-stale-clip",
  "dry-run-config",
  "shots",
  "episode",
  "segment",
  "max-shots",
  "handle",
  "segment-link",
  "no-tail-frame",
  "ref2va-tail-seconds",
  "allow-paid",
  "repair-authorization",
  "repair-executor",
  "skip-preflight",
  "budget-note",
  "force",
  "timeout",
  "poll",
  "list-models",
  "reconcile-frames",
  "import-frame-nodes",
  "rebuild",
  "style-note",
  "help",
]);
const unknownArgs = Object.keys(args).filter((name) => !KNOWN_FLAGS.has(name));
if (unknownArgs.length) {
  console.error(
    `未知参数：${unknownArgs.map((name) => `--${name}`).join(", ")}。\n` +
      "参数写错不会被静默忽略；用 --help 查看可用选项。",
  );
  process.exit(1);
}
const readOnlyLedgerModes = Boolean(
  framesOnly ||
    args["list-models"] ||
    args["reconcile-frames"] ||
    args["import-frame-nodes"],
);
const tasks = readJson(tasksFile, { tasks: [] });
const taskMap = new Map((tasks.tasks || []).map((task) => [task.shot_id, task]));
const ledgerTotalBefore = taskMap.size;
const ledgerScope = framesOnly
  ? "frames-only"
  : readOnlyLedgerModes
    ? "repair"
    : args.shots || args.segment
      ? "subset"
      : "all";
if (!readOnlyLedgerModes) {
  const expected = new Set(shots.map((shot) => shot.shot_id).filter(Boolean));
  const actual = new Set(taskMap.keys());
  const missing = [...expected].filter((id) => !actual.has(id));
  const extra = [...actual].filter((id) => !expected.has(id));
  if (missing.length || extra.length || taskMap.size !== shots.length) {
    const preview = (ids) =>
      ids.length > 10 ? `${ids.slice(0, 10).join(", ")} 等 ${ids.length} 个` : ids.join(", ");
    console.error(
      `拒绝执行：视频任务台账不完整（台账 ${taskMap.size} 条 / 分镜 ${shots.length} 镜）。\n` +
        (missing.length ? `  缺台账：${preview(missing)}\n` : "") +
        (extra.length ? `  台账多出（分镜已无此镜）：${preview(extra)}\n` : "") +
        "先建立全量台账，再做单镜/单段试点：\n" +
        `  node scripts/prepare_video_tasks.mjs --project "${project}" --handle 1\n` +
        "核对 video-tasks.json 的 tasks 数量等于分镜镜头数后，再用 --shots S001 试点。\n" +
        "不要先跑 toonflow_bridge 再补台账；--frames-only 只生成首帧，不写视频台账。",
    );
    process.exit(5);
  }
}

const ratio = config.aspect || aspectFromDimensions(width, height);

// make_cards 写出的信息卡只是占位，默认用生图替换；用户自备或已生成的真首帧不受影响。
const cardManifest = readJson(cardManifestFile, null);
const frameManifest = readJson(frameManifestFile, { frames: [] });
const tailManifest = readJson(path.join(project, "05_assets/tail-frames.json"), {
  frames: [],
});
const generatedFrames = new Set(
  (frameManifest.frames || []).map((item) => item.shot_id),
);
const placeholderShots = new Set(
  (cardManifest?.cards || [])
    .filter((card) => card.generated && !generatedFrames.has(card.shot_id))
    .map((card) => card.shot_id),
);

const imageExt = /\.(png|jpe?g|webp|bmp|tiff?)$/i;

export function findEndFrame(projectDir, shotId) {
  for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
    const rel = `05_assets/frames/${shotId}_end${ext}`;
    if (fs.existsSync(path.resolve(projectDir, rel))) {
      return { relative: rel, absolute: path.resolve(projectDir, rel) };
    }
  }
  return null;
}

function frameOf(shot, index) {
  const shotId = shot.shot_id || `S${String(index + 1).padStart(3, "0")}`;
  const declared = [shot.frame, shot.source].filter(Boolean);
  // 用户可能自备 .jpg/.webp 首帧；不只在 .png 上找，否则会把已有画面当缺帧重生成。
  const existing = findFrameFile(project, shotId);
  const declaredImage = declared.find(
    (item) => imageExt.test(item) && fs.existsSync(path.resolve(project, item)),
  );
  const frameRel =
    declaredImage ||
    existing?.relative ||
    `05_assets/frames/${shotId}.png`;
  const frameAbs = path.resolve(project, frameRel);
  const exists =
    imageExt.test(frameRel) &&
    fs.existsSync(frameAbs) &&
    !placeholderShots.has(shotId);
  return { shotId, frameRel, frameAbs, exists };
}

const budget = config.budget || {};

function characterOf(id) {
  const item = (bible.characters || []).find(
    (entry) => entry.id === id || entry.character_id === id || entry.name === id,
  );
  if (!item) return id;
  // look 是视觉圣经里最完整的造型描述；有它就不再拼 face/hair/wardrobe，
  // 避免同一套服装在提示词里写两遍。旧项目的细分字段仍然兼容。
  const look = String(item.look || "").trim();
  const age = String(item.age || "").trim();
  return [
    item.name || item.id || item.character_id,
    age ? (/岁$/.test(age) ? age : `${age}岁`) : "",
    look ||
      [item.face, item.hair, item.build || item.body, item.wardrobe]
        .filter(Boolean)
        .join("，"),
    item.signature,
    item.performance,
    Array.isArray(item.anchors) ? item.anchors.join("、") : item.anchors,
  ]
    .filter(Boolean)
    .join("，");
}

function locationOf(id) {
  const item = (bible.locations || []).find(
    (entry) => entry.id === id || entry.location_id === id || entry.name === id,
  );
  if (!item) return "";
  return [
    item.name || item.id || item.location_id,
    item.look || item.description || item.details,
  ]
    .filter(Boolean)
    .join("：");
}

function propOf(id) {
  const item = (bible.props || []).find(
    (entry) => entry.id === id || entry.prop_id === id || entry.name === id,
  );
  if (!item) return "";
  return `${item.name || item.id || item.prop_id}（${
    item.look || item.description || item.details || "按首帧"
  }）`;
}

// visual-bible.style.style_ref 指向 127 种短剧风格库；有则用库里的完整风格，无则退回手写字段。
const bibleStyle = bible.style || {};
const libraryStyle = bibleStyle.style_ref ? findStyle(bibleStyle.style_ref) : null;
if (bibleStyle.style_ref && !libraryStyle) {
  console.warn(
    `visual-bible.json 的 style_ref "${bibleStyle.style_ref}" 不在 127 种风格库里，改用 style 手写字段。\n` +
      `用 node scripts/pick_style.mjs --search <关键词> 找正确 ID。`,
  );
}

// 首帧用插件完整结构（含生成类型）；视频提示词只要风格字段，不要版式标题。
const FRAME_STYLE = libraryStyle
  ? composePositive(libraryStyle, "scene", "", { sample: false })
  : "";
const STYLE = libraryStyle
  ? [
      libraryStyle.promptCore,
      libraryStyle.camera,
      libraryStyle.lighting,
      libraryStyle.palette,
      libraryStyle.texture,
      libraryStyle.character,
      libraryStyle.motion,
    ]
      .filter(Boolean)
      .join("\n")
  : [
      bibleStyle.medium,
      bibleStyle.lighting,
      bibleStyle.lens,
      bibleStyle.texture,
    ]
      .filter(Boolean)
      .join("；");

const STYLE_NEGATIVE = libraryStyle
  ? composeNegative(libraryStyle, "scene")
  : String(bibleStyle.negative || "");

const PERIOD_NOTE = String(bibleStyle.period_note || "").trim();
const STYLE_NOTE = [
  PERIOD_NOTE,
  String(args["style-note"] || "").trim(),
]
  .filter(Boolean)
  .join("；");

if (libraryStyle) {
  console.log(`风格库：${libraryStyle.name}（${libraryStyle.id}）· ${libraryStyle.category}`);
}

function buildFramePrompt(shot, references = []) {
  const profile = modelPromptProfile(imageModelChoice, { media: "image" });
  const manifest = buildReferenceManifest({ images: references, labels: { image: "参考图" } });
  const capabilityProblems = referenceManifestForModel(imageModelChoice, manifest, { media: "image" });
  if (capabilityProblems.length) throw Object.assign(new Error(capabilityProblems.join("\n")), { code: 2 });
  const dialogueIds = dialogueIdsOf(shot);
  const spokenLines = dialogueIds.map((id) => lines.get(id)).filter(Boolean);
  const audioReference = resolveShotAudioReferences(project, shot);
  const lip = resolveLipSync({
    shot,
    spokenLines,
    voiceManifest,
    nativeAudio: null,
    audioReferences: audioReference.error ? [] : audioReference.references,
    lipSyncCapability: lipSyncCapabilityOf(
      config?.video_model || config?.channels?.video_model || null,
    ),
    rules: storyboardRules,
  });
  const contentLines = [
    `静止单帧剧照，${ratio === "9:16" ? "竖构图 9:16" : `构图 ${ratio}`}。`,
    platformPrompt(config),
    (shot.characters || []).length
      ? `主体：${(shot.characters || []).map(characterOf).join("。")}`
      : "",
    shot.scene_id ? `场景：${locationOf(shot.scene_id)}` : "",
    (shot.props || []).length
      ? `道具：${(shot.props || []).map(propOf).filter(Boolean).join("；")}`
      : "",
    frameMomentPrompt(shot).prompt,
    helmetLockLine(shot),
    shot.shot_size ? `景别：${shot.shot_size}` : "",
    shot.camera_move ? `机位：${shot.camera_move === "固定" ? "固定机位" : shot.camera_move}` : "",
    ...directingFrameLines(shot.directing),
    mustHitPromptLine(shot),
    ...storyboardPromptHints(storyboardRules, shot),
    framePromptLineFor(lip),
    shot.printed_text
      ? `道具参考图上的印刷内容属于道具外观：画面中的道具表面必须逐字照抄「${shot.printed_text}」，字号、行距、颜色与位置按参考图还原，不得留白、重绘、改写、省略或新增其他文字。`
      : "",
    shot.printed_text
      ? "上面“不要复制参考图排版”只约束参考图的外框、背景、分栏与多视图排布；道具表面的印刷文字、数字及其版式属于道具本体，必须连同透视一起照抄到画面中的该道具上。"
      : "",
    libraryStyle ? FRAME_STYLE : STYLE,
    STYLE_NOTE ? `风格补充：${STYLE_NOTE}` : "",
    STYLE_NEGATIVE ? `避免：${STYLE_NEGATIVE}` : "",
    textStrategyPromptLine(textStrategy, {
      printedText: shot.printed_text || "",
      planned: shot.in_image_text || "",
    }),
    "画面只允许出现主体与道具；不得新增未列出的角色、路人、人形剪影或多余肢体。姿态自然，解剖结构正常。",
  ].filter(Boolean);
  return {
    prompt: adaptFramePrompt({ profile, contentLines, manifest }),
    lipSync: lip,
    promptProfile: profile,
    referenceManifest: manifest,
  };
}

function buildPrompt(
  shot,
  hasFrame,
  { tailFrame = false, endFrame = false, lipSync = null } = {},
) {
  const dialogueIds = dialogueIdsOf(shot);
  const spokenLines = dialogueIds.map((id) => lines.get(id)).filter(Boolean);
  const dialogue = spokenLines
    .map((line) => `${line.character || "角色"}：${line.text}`)
    .join("；");
  // 视频阶段的口型模式和台账必须同源：外面已按真实模型能力判定过就直接用，
  // 不能再在这里用 nativeAudio:null 重算一遍，否则原生音频模型会出现
  // “台账写 native、提示词写 sync”的分裂。
  const lip =
    lipSync ||
    resolveLipSync({
      shot,
      spokenLines,
      voiceManifest,
      nativeAudio: null,
      audioReferences: [],
      rules: storyboardRules,
    });
  return {
    prompt: [
    `视频画幅严格为 ${ratio}，不得改成其他横竖比例。`,
    platformPrompt(config),
    hasFrame
      ? tailFrame
        ? "以参考图 1 为首帧；它是上一镜成片的最后一帧，必须从该画面无缝继续。"
        : "以参考图为首帧。"
      : "文生视频。",
    hasFrame
      ? tailFrame
        ? "参考图 1 是上一镜的结束画面：保持人物身份、服装、姿势、构图、光线和场景结构，从这个状态继续动作，不要重新构图或跳回动作起点。"
        : "参考图 1 是起始画面，保持其中的人物身份、服装、构图、光线和场景结构，从该画面开始做一个连续动作。"
      : "",
    endFrame
      ? "最后一张参考图是本镜结束帧：动作应在本镜结尾自然到达该画面，不要提前停下。"
      : "",
    (shot.characters || []).length
      ? `主体：${(shot.characters || []).map(characterOf).join("。")}`
      : "",
    shot.scene_id ? `场景：${locationOf(shot.scene_id)}` : "",
    (shot.props || []).length
      ? `道具：${(shot.props || []).map(propOf).filter(Boolean).join("；")}`
      : "",
    `起始状态：${shot.start_state || "见首帧"}`,
    `主要动作：${shot.action || "轻微呼吸与自然微动"}`,
    shot.mid_state ? `中段状态（动作进行到一半时应达到）：${shot.mid_state}` : "",
    `镜头运动：${shot.camera_move || "固定"}`,
    `结束状态：${shot.end_state || "动作完成后的稳定姿态"}`,
    ...directingPromptLines(shot.directing),
    mustHitPromptLine(shot),
    ...storyboardPromptHints(storyboardRules, shot),
    dialogue ? `台词（后期配音，不生成台词文字）：${dialogue}` : "",
    lip.prompt,
    "必须保持：人物身份、服装版本、场景结构、光向、道具状态不变。",
    STYLE,
    STYLE_NOTE ? `风格补充：${STYLE_NOTE}` : "",
    STYLE_NEGATIVE ? `避免：${STYLE_NEGATIVE}` : "",
    continuousShotPromptLine(shot),
    textStrategyPromptLine(textStrategy, {
      printedText: shot.printed_text || "",
      planned: shot.in_image_text || "",
    }),
    "不要生成额外人物。",
  ]
    .filter(Boolean)
    .join("\n"),
    lipSync: lip,
  };
}

function promptStyleContent(shot, { hasFrame = false, hasEndFrame = false, lipSync = null } = {}) {
  const spokenLines = dialogueIdsOf(shot).map((id) => lines.get(id)).filter(Boolean);
  return [
    ...directingPromptLines(shot.directing),
    mustHitPromptLine(shot),
    continuousShotPromptLine(shot),
    lipSync?.prompt || "",
    libraryStyle ? STYLE : "",
    STYLE_NOTE ? `风格补充：${STYLE_NOTE}` : "",
    STYLE_NEGATIVE ? `避免：${STYLE_NEGATIVE}` : "",
    textStrategyPromptLine(textStrategy, { printedText: shot.printed_text || "", planned: shot.in_image_text || "" }),
    `本镜${hasFrame ? "有计划首帧" : "没有计划首帧"}${hasEndFrame ? "，有计划结束帧" : ""}。`,
    spokenLines.length ? "台词按本镜声音策略处理，不把台词画成屏幕文字。" : "",
  ].filter(Boolean).join("\n");
}

function pickDuration(model, wanted) {
  const map = model.durationResolutionMap || [];
  const wantedTier = normalizeResolution(resolutionWanted);
  const declaredValue = (value) => {
    const items = (value || []).map((item) => String(item));
    const exact = items.find(
      (item) => item.toLowerCase() === resolutionWanted.toLowerCase(),
    );
    if (exact) return exact;
    return wantedTier
      ? items.find((item) => normalizeResolution(item) === wantedTier) || null
      : null;
  };
  const declared = (value) => Boolean(declaredValue(value));
  const exactEntry = map.find((item) =>
    (item.resolution || []).some(
      (value) => String(value).toLowerCase() === resolutionWanted.toLowerCase(),
    ),
  );
  const tierEntry = exactEntry
    ? null
    : map.find((item) =>
        (item.resolution || []).some(
          (value) => Boolean(wantedTier && normalizeResolution(value) === wantedTier),
        ),
      );
  const entry = exactEntry || tierEntry || map[map.length - 1];
  if (!entry) {
    return {
      duration: Math.max(4, Math.round(wanted)),
      resolution: resolutionWanted,
      resolution_declared: false,
    };
  }
  const allowed = (entry.duration || []).slice().sort((a, b) => a - b);
  const resolution =
    declaredValue(entry.resolution) ||
    (entry.resolution || []).at(-1);
  const resolutionDeclared = Boolean(declaredValue(entry.resolution));
  if (!allowed.length) {
    return {
      duration: Math.max(4, Math.round(wanted)),
      resolution,
      resolution_declared: resolutionDeclared,
    };
  }
  const target = Math.ceil(Number(wanted) || 4);
  const duration = allowed.find((value) => value >= target) ?? allowed.at(-1);
  return { duration, resolution, resolution_declared: resolutionDeclared };
}

/** provider 已明确时禁止按唯一模型名换通道；裸模型名必须唯一。 */
function resolveModel(list, spec, label) {
  const result = resolveDeclaredModel(list, spec);
  if (result.error) console.error(`${label}：${result.error}`);
  return result.model;
}

/**
 * 生成源网页端模型不在 Toonflow 的模型清单里。它仍可参与渠道、
 * 提示词和参考预算，但只复用渠道预检已确认的能力；找不到确认记录
 * 就继续走原来的失败路径，不能按模型名猜。
 */
function resolveNodeModel(list, spec, media, label, route) {
  const execution = routeTask(media, route);
  const local = execution.source_id === "canvas" ? resolveModel(list, spec, label) : null;
  if (local) return local;
  if (execution.submit !== "computer-use") return null;
  const external = channelModelOf(project, spec, media);
  if (external) {
    console.log(
      `${media === "image" ? "首帧" : "视频"}模型：${external.providerId} · ${external.modelId}` +
        `（生成源 ${generationSourceOf(project).label}，Computer Use 提交；Toonflow 节点不绑定该外部模型）`,
    );
  }
  return external;
}

function failMissingModel(kind, spec, list, flagOverride = null) {
  const flag =
    flagOverride || (kind === "image" ? "--image-model" : "--model");
  const listFlag = flag;
  console.error(
    spec
      ? `${flag} "${spec}" 不在 Toonflow 当前可用${kind === "image" ? "图片" : "视频"}模型里。`
      : `缺少 ${flag}。模型必须先由人选定，脚本不替你猜。`,
  );
  const rows = list.map((item) => `${item.providerId}/${item.modelId}`);
  if (rows.length) {
    console.error(`\n当前可用（先跑 --list-models 看完整能力）：\n  ${rows.join("\n  ")}`);
    console.error(`\n示例：${listFlag} "${rows[0]}"`);
  } else {
    console.error("Toonflow 未返回任何该类模型，请先在设置或插件市场安装供应商。");
  }
  process.exit(1);
}

const client = createCanvasClient({ project });
if (!fs.existsSync(workspace)) ensureDir(workspace);
let target;
try {
  target = await client.ensureProject(workspace);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
console.log(`Toonflow 工作区：${workspace}（画布 ${target.canvasId}）`);

// 画布准备
const canvases = (await client.call("getCanvas", { include: ["canvases"], limit: 100 }, target))
  .canvases || [];
let canvasId = canvases.find((item) => item.name === canvasName)?.id;
if (!canvasId) {
  const created = await client.call("addCanvas", { name: canvasName }, target);
  canvasId = created.canvasId || created.id;
  console.log(`新建画布：${canvasId}`);
} else {
  await client.call("switchCanvas", { canvasId }, target);
  console.log(`复用画布：${canvasId}`);
}
const canvasTarget = { connectionId: target.connectionId, directory: workspace, canvasId };
ensureCanvasBinding({ project, canvas: canvasName, workspace });

if (args["reconcile-frames"]) {
  const total = syncFrameManifestFromFiles(canvasId);
  console.log(`核对完成：新增 ${total} 条，当前共 ${frameManifest.frames.length} 条。`);
  process.exit(0);
}

const nodeTypes = (await client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, canvasTarget))
  .availableNodeTypes || [];
const typeOf = (name) =>
  nodeTypes.find((item) => item.label === name || item.type.endsWith(name))?.type;
const TEXT_TYPE = typeOf("文本");
const IMAGE_TYPE = typeOf("图片");
const IMAGE_GEN_TYPE = typeOf("图片生成");
const VIDEO_TYPE = typeOf("视频生成");
const VIDEO_NODE_TYPE = typeOf("视频");
const AUDIO_NODE_TYPE = typeOf("音频");
if (!VIDEO_TYPE && !args["frames-only"]) {
  console.error(
    "当前画布没有“视频生成”节点类型，请先在 Toonflow 插件市场安装；只做首帧可加 --frames-only。",
  );
  process.exit(1);
}
if (!IMAGE_GEN_TYPE && !args["no-frame-gen"]) {
  console.warn(
    "当前画布没有“图片生成”节点：缺首帧的镜头会退回文生视频。装插件后可生成首帧，或补 05_assets/frames/<shot_id>.png。",
  );
}

async function listNodes() {
  return listAllCanvasNodes(client, canvasTarget, { workspace, canvasName });
}

const existingNodes = await listNodes();
const byLabel = new Map();
const duplicateLabels = new Set();
for (const node of existingNodes) {
  if (!node?.label) continue;
  if (byLabel.has(node.label)) duplicateLabels.add(node.label);
  byLabel.set(node.label, node);
}
if (duplicateLabels.size) {
  const names = [...duplicateLabels].slice(0, 10).join("、");
  console.warn(
    `画布存在重复节点标签：${names}${duplicateLabels.size > 10 ? " 等" : ""}。` +
      "生成只会落在最后列出的同名节点上；先跑 cleanup_canvas.mjs 预览，确认后再清理。",
  );
}

async function ensureNode(type, label, position) {
  const found = byLabel.get(label);
  if (found) return found.id;
  const created = await client.call("addNode", { type, position, label }, canvasTarget);
  const id = created.node?.id;
  const node = { id, label, type, created: true };
  existingNodes.push(node);
  byLabel.set(label, node);
  return id;
}

async function ensureSharedReferenceNode(type, shared, position, kind = "image") {
  const found = findSharedReferenceNode(existingNodes, shared.sha256, kind) || byLabel.get(shared.label);
  if (found) return found.id;
  return ensureNode(type, shared.label, position);
}

const selected = shots.filter(
  (shot) =>
    (!only || only.has(shot.shot_id)) &&
    (!onlySegments || onlySegments.has(String(shot.segment_id ?? "").trim())),
);
const boardPositions = new Map(shots.map((shot, index) => [shot.shot_id, index]));
function shotPosition(shotId, index) {
  const position = boardPositions?.get(shotId) ?? index;
  return { baseX: 120 + (position % 2) * 900, baseY: 80 + Math.floor(position / 2) * 420 };
}
if (!args["list-models"] && selected.length === 0) {
  console.error("没有匹配的镜头。");
  process.exit(1);
}

if (args["import-frame-nodes"]) {
  const sourceCanvasId = String(args["import-frame-nodes"]).endsWith(".json")
    ? String(args["import-frame-nodes"])
    : `${String(args["import-frame-nodes"])}.json`;
  const shotIds = selected.map((shot) => shot.shot_id);
  try {
    const count = await importFrameNodes({ sourceCanvasId, shotIds });
    console.log(`并入完成：${count} 个镜头。`);
    process.exit(0);
  } catch (error) {
    console.error(`并画布失败：${error.message}`);
    process.exit(1);
  }
}

try {
  assertNoCanvasSplit({ canvas: canvasName, workspace, archived: binding.archived });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// 尾段参考需要在同一张画布上保留上一镜“视频”节点的输出。这里只找
// 标准视频节点，不依赖任何外部插件；没有就用已回灌的 local clip。
async function findPreviousVideoNodeOutput(previousShotId) {
  const labels = [
    `${previousShotId} · 视频`,
    `${previousShotId} · 视频输出`,
  ];
  for (const label of labels) {
    const found = byLabel.get(label);
    if (!found) continue;
    const node = await client
      .call(
        "getCanvasNodes",
        { nodeIds: [found.id], fields: ["label", "type", "outputs"] },
        canvasTarget,
      )
      .catch(() => null);
    const value = node?.nodes?.[0]?.outputs?.video?.value;
    if (!value?.url) continue;
    const absolute = path.resolve(workspace, value.url);
    if (!fs.existsSync(absolute)) continue;
    return {
      node_id: found.id,
      relative: value.url.replaceAll("\\", "/"),
      absolute,
    };
  }
  return null;
}

async function readModels(nodeId) {
  const cfg = await client.call(
    "nodeTools",
    { nodeId, name: "node:getConfig", args: {} },
    canvasTarget,
  );
  return cfg.models || [];
}

async function waitGeneration(nodeId, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const status = await client
      .call(
        "nodeTools",
        { nodeId, name: "node:getGenerationStatus", args: {} },
        canvasTarget,
      )
      .catch(() => null);
    if (!status) continue;
    if (status.status === "succeeded") return { ok: true, status };
    if (status.status === "failed") return { ok: false, status };
  }
  return { ok: false, status: null };
}

async function cancelIfInterrupted(nodeId, shotId) {
  const before = await client
    .call(
      "nodeTools",
      { nodeId, name: "node:getGenerationStatus", args: {} },
      canvasTarget,
    )
    .catch(() => null);
  if (before?.task?.state !== "interrupted") return;
  console.warn(`${shotId}: 上次任务状态 interrupted，先放弃旧任务。`);
  await client.call(
    "nodeTools",
    { nodeId, name: "node:cancelGeneration", args: {} },
    canvasTarget,
  );
}

function pickImageSize(model, wanted) {
  const sizes = (model.imageSizes || []).filter(Boolean);
  if (sizes.length === 0) return null;
  const norm = (value) => Number(String(value).replace(/[^\d.]/g, "")) || 0;
  const target = norm(wanted) || 2;
  return sizes
    .slice()
    .sort((a, b) => Math.abs(norm(a) - target) - Math.abs(norm(b) - target))[0];
}

function pickImageRatio(model, wanted) {
  const ratios = (model.imageRatios || []).filter(Boolean);
  const problem = ratioSupportProblem(model, wanted);
  if (problem) throw new Error(problem);
  return wanted;
}

function safePathSegment(value) {
  return String(value || "ref")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, 80);
}

function mirrorFrameReference(reference) {
  const sourceAbs = path.resolve(project, reference.rel);
  const mirrorRel = [
    "05_assets/references",
    safePathSegment(reference.kind),
    safePathSegment(reference.id),
    path.basename(reference.rel),
  ].join("/");
  const mirrorAbs = path.resolve(workspace, mirrorRel);
  ensureDir(path.dirname(mirrorAbs));
  if (path.resolve(sourceAbs) !== path.resolve(mirrorAbs)) {
    fs.copyFileSync(sourceAbs, mirrorAbs);
  }
  return { rel: mirrorRel, abs: mirrorAbs };
}

async function syncFrameReferenceNodes(shotId, references, frameNodeId, baseX, baseY) {
  if (references.length > 0 && !IMAGE_TYPE) {
    throw new Error("当前画布没有“图片”节点类型，无法连接参考图。");
  }

  const incoming = await client
    .call(
      "getCanvasEdges",
      { nodeIds: [frameNodeId], direction: "incoming", limit: 200 },
      canvasTarget,
    )
    .catch(() => ({ edges: [] }));
  const oldEdgeIds = (incoming.edges || [])
    .filter(
      (edge) =>
        edge.target === frameNodeId &&
        edge.targetHandle === "in" &&
        edge.sourceHandle === "image",
    )
    .map((edge) => edge.id)
    .filter(Boolean);
  if (oldEdgeIds.length > 0) {
    await client.call("deleteEdges", { edgeIds: oldEdgeIds }, canvasTarget);
  }

  const records = [];
  const connections = [];
  const seen = new Set();
  for (const [index, reference] of references.entries()) {
    const shared = sharedReferenceLabel(project, reference.id, reference.rel, reference.kind || "frame");
    const nodeId = await ensureSharedReferenceNode(IMAGE_TYPE, shared, {
      x: Math.max(0, baseX - 420),
      y: baseY + index * 250,
    });
    const mirror = mirrorFrameReference(reference);
    await client.call(
      "nodeTools",
      {
        nodeId,
        name: "node:setImage",
        args: { path: mirror.rel, mimeType: mimeForImage(mirror.abs) },
      },
      canvasTarget,
    );
    const connection = {
      source: nodeId,
      sourceHandle: "image",
      target: frameNodeId,
      targetHandle: "in",
    };
    const key = `${connection.source}|${connection.sourceHandle}|${connection.target}|${connection.targetHandle}`;
    if (!seen.has(key)) {
      seen.add(key);
      connections.push(connection);
    }
    records.push({
      ...reference,
      node_id: nodeId,
      node_label: byLabel.get(shared.label)?.label || shared.label,
      workspace_file: mirror.rel,
      sha256: shared.sha256,
      shared: true,
      created: Boolean(byLabel.get(shared.label)?.created),
    });
  }

  if (connections.length > 0) {
    await client.call("connectNodes", { connections }, canvasTarget);
  }
  return records;
}

async function cleanupFrameNodes(shotId, frameNodeId, referenceNodes) {
  if (keepFrameNodes) return;
  const result = await reclaimTemporaryWorkNode({
    client,
    canvasTarget,
    nodeId: frameNodeId,
    label: `${shotId} · 首帧生成`,
  });
  if (result.deleted) byLabel.delete(`${shotId} · 首帧生成`);
  else if (result.reason === "error") console.warn(`${shotId}: 首帧临时工位回收失败：${result.error}`);
  return result;
}

/** 把已生成但未入账的本地首帧补进 frame-manifest，保留原记录。 */
function syncFrameManifestFromFiles(canvasId) {
  const frames = (frameManifest.frames || []).slice();
  const indexed = new Map(frames.map((item) => [item.shot_id, item]));
  let canvasNodes = [];
  const canvasFile = path.join(workspace, canvasId);
  if (fs.existsSync(canvasFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(canvasFile, "utf8").replace(/^\uFEFF/, ""));
      canvasNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
    } catch {
      canvasNodes = [];
    }
  }
  let added = 0;
  for (const shot of shots) {
    const shotId = shot.shot_id;
    if (!shotId || indexed.has(shotId)) continue;
    const { frameRel, frameAbs, exists } = frameOf(shot, 0);
    if (!exists) continue;
    const canvasNode = canvasNodes.find(
      (node) => node?.data?.label === `${shotId} · 首帧生成`,
    );
    const url = canvasNode?.data?.outputs?.image?.value?.url;
    const spec = args["image-model"] ? String(args["image-model"]) : "";
    let parsedModel = null;
    try {
      parsedModel = canvasNode?.data?.model ? JSON.parse(canvasNode.data.model) : null;
    } catch {
      parsedModel = null;
    }
    const inferred = {
      provider: spec.includes("/")
        ? spec.split("/")[0]
        : parsedModel?.[0] || null,
      modelId: spec.includes("/")
        ? spec.split("/").slice(1).join("/")
        : parsedModel?.[1] || null,
      size: canvasNode?.data?.size || null,
      ratio: canvasNode?.data?.ratio || ratio,
      prompt: canvasNode?.data?.prompt || null,
    };
    frames.push({
      shot_id: shotId,
      file: frameRel.replaceAll("\\", "/"),
      provider: inferred?.provider || "unknown",
      model_id: inferred?.modelId || "unknown",
      size: inferred?.size || null,
      ratio: inferred?.ratio || ratio,
      prompt: inferred.prompt,
      references: [],
      canvas: canvasName,
      canvas_id: canvasId,
      generated_at: fs.statSync(frameAbs).mtime.toISOString(),
      source: "reconciled_from_file",
      // 画布节点没有输出（例如生成在旧画布、本地已回灌）时如实标注，
      // 不能让人误以为这张图由当前绑定画布生成。
      ...(canvasNode && !url ? { canvas_output: "missing" } : {}),
    });
    indexed.set(shotId, true);
    added += 1;
  }
  if (added > 0) {
    frameManifest.frames = frames;
    ensureDir(path.dirname(frameManifestFile));
    fs.writeFileSync(
      frameManifestFile,
      `${JSON.stringify(frameManifest, null, 2)}\n`,
      "utf8",
    );
    console.log(`首帧台账已补齐：${added} 条（标记 reconciled_from_file）。`);
  }
  return added;
}

/**
 * 把旧画布中缺失的首帧节点并入主画布。只处理指定镜头、只复制提示词与参考连线，
 * 不复制生成输出，不发起任何生成。调用方负责确认来源画布。
 */
async function importFrameNodes({ sourceCanvasId, shotIds }) {
  const sourceFile = path.join(workspace, sourceCanvasId);
  if (!fs.existsSync(sourceFile)) {
    throw new Error(`来源画布不存在：${sourceCanvasId}`);
  }
  const parsed = JSON.parse(fs.readFileSync(sourceFile, "utf8").replace(/^\uFEFF/, ""));
  const sourceNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
  const sourceEdges = Array.isArray(parsed.edges) ? parsed.edges : [];
  if (!IMAGE_GEN_TYPE || !IMAGE_TYPE) {
    throw new Error("主画布缺少图片生成或图片节点类型，无法导入。");
  }

  let imported = 0;
  for (const shotId of shotIds) {
    const sourceNode = sourceNodes.find(
      (node) => node?.data?.label === `${shotId} · 首帧生成`,
    );
    if (!sourceNode) {
      console.log(`${shotId}: 来源画布没有首帧生成节点，跳过。`);
      continue;
    }
    const label = `${shotId} · 首帧生成`;
    const existing = byLabel.get(label);
    if (existing) {
      const count = await client
        .call(
          "getCanvasEdges",
          { nodeIds: [existing.id], direction: "incoming", limit: 200 },
          canvasTarget,
        )
        .then((result) => (result.edges || []).length)
        .catch(() => 0);
      if (count > 0) {
        console.log(`${shotId}: 主画布已有首帧节点且带参考，跳过。`);
        continue;
      }
    }

    const frameNodeId = await ensureNode(IMAGE_GEN_TYPE, label, sourceNode.position || {
      x: 120,
      y: 80,
    });
    if (sourceNode.data?.model) {
      await client.call(
        "nodeTools",
        {
          nodeId: frameNodeId,
          name: "node:setConfig",
          args: {
            providerId: JSON.parse(sourceNode.data.model)[0],
            modelId: JSON.parse(sourceNode.data.model)[1],
            ...(sourceNode.data.size ? { size: sourceNode.data.size } : {}),
            ...(sourceNode.data.ratio ? { ratio: sourceNode.data.ratio } : {}),
          },
        },
        canvasTarget,
      );
    }
    if (sourceNode.data?.prompt) {
      await client.call(
        "nodeTools",
        { nodeId: frameNodeId, name: "node:setPrompt", args: { prompt: sourceNode.data.prompt } },
        canvasTarget,
      );
    }

    const refs = sourceEdges
      .filter((edge) => edge.target === sourceNode.id)
      .map((edge) => {
        const refNode = sourceNodes.find((node) => node.id === edge.source);
        return refNode?.data?.outputs?.image?.value?.url
          ? { node: refNode, edge }
          : null;
      })
      .filter(Boolean);
    for (const [index, ref] of refs.entries()) {
      const rel = ref.node.data.outputs.image.value.url;
      const absolute = path.resolve(workspace, rel);
      const shared = fs.existsSync(absolute)
        ? sharedReferenceLabelFromAbsolute(absolute, rel)
        : null;
      const refNodeId = shared
        ? await ensureSharedReferenceNode(IMAGE_TYPE, shared, {
            x: Math.max(0, (sourceNode.position?.x || 120) - 420),
            y: (sourceNode.position?.y || 80) + index * 250,
          })
        : await ensureNode(
            IMAGE_TYPE,
            `${shotId} · 参考 ${index + 1} · 导入`,
            { x: Math.max(0, (sourceNode.position?.x || 120) - 420), y: (sourceNode.position?.y || 80) + index * 250 },
          );
      await client.call(
        "nodeTools",
        {
          nodeId: refNodeId,
          name: "node:setImage",
          args: { path: rel, mimeType: ref.node.data.outputs.image.value.mimeType || "image/png" },
        },
        canvasTarget,
      );
      await client.call(
        "connectNodes",
        {
          connections: [
            {
              source: refNodeId,
              sourceHandle: "image",
              target: frameNodeId,
              targetHandle: "in",
            },
          ],
        },
        canvasTarget,
      );
    }
    imported += 1;
    console.log(`${shotId}: 已并入主画布（提示词 + ${refs.length} 张参考，未复制生成输出）。`);
  }
  return imported;
}

/** 首帧必须携带分镜声明的每个角色、道具与场景参考；缺一项就可能漂移。 */
function missingReferenceProblems(shot, references) {
  const problems = [];
  const has = (kind, id) => references.some((item) => item.kind === kind && item.id === id);
  const suppressed = new Set(
    (shot.references || [])
      .filter((item) => item?.kind === "character" && item?.use === "suppress_identity")
      .map((item) => item.id),
  );
  for (const id of shot.characters || []) {
    if (!has("character", id) && !suppressed.has(id)) problems.push(`缺角色参考 ${id}`);
  }
  for (const id of shot.props || []) {
    if (!has("prop", id)) problems.push(`缺道具参考 ${id}`);
  }
  if (shot.scene_id && !has("location", shot.scene_id)) {
    problems.push(`缺场景参考 ${shot.scene_id}`);
  }
  for (const reference of references) {
    if (/_sheet_v\d+\.png$/i.test(reference.rel)) {
      problems.push(`${reference.kind} ${reference.id} 仍在用参考板排版图，应先补 master`);
    }
  }
  return problems;
}

async function finishFrameGeneration({ shotId, shot, frameAbs, manifestRel, nodeId, chosen, references, referenceNodes }) {
  const done = await waitGeneration(nodeId, imageTimeoutSec);
  if (!done.ok) {
    const failure = done.status
      ? done.status.error || `生成状态 ${done.status.state || "失败"}`
      : `等待 ${imageTimeoutSec}s 未完成`;
    console.warn(
      `${shotId}: 首帧${done.status ? `失败：${failure}` : failure}`,
    );
    if (done.status) await cleanupFrameNodes(shotId, nodeId, referenceNodes);
    return { generated: false, configured: true, references, referenceNodes, error: failure };
  }

  const url = done.status.outputs?.image?.value?.url;
  const source = url ? path.resolve(workspace, url) : null;
  if (!source || !fs.existsSync(source)) {
    const dir = path.join(workspace, "assets", nodeId);
    const candidate = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
          .sort()
          .at(-1)
      : null;
    if (!candidate) {
      console.warn(`${shotId}: 生成成功但找不到图片文件。`);
      return {
        generated: false,
        configured: true,
        references,
        referenceNodes,
        error: "生成成功但找不到图片文件",
      };
    }
    ensureDir(path.dirname(frameAbs));
    fs.copyFileSync(path.join(dir, candidate), frameAbs);
    saveFrameRecord(shotId, shot, manifestRel, chosen, referenceNodes.length ? referenceNodes : references);
    await cleanupFrameNodes(shotId, nodeId, referenceNodes);
    return { generated: true, configured: true, references, referenceNodes };
  }
  ensureDir(path.dirname(frameAbs));
  fs.copyFileSync(source, frameAbs);
  saveFrameRecord(shotId, shot, manifestRel, chosen, referenceNodes.length ? referenceNodes : references);
  await cleanupFrameNodes(shotId, nodeId, referenceNodes);
  return { generated: true, configured: true, references, referenceNodes };
}

async function generateFrame(
  shot,
  shotId,
  frameAbs,
  manifestRel,
  baseX,
  baseY,
  { deferWait = false } = {},
) {
  const resolved = useFrameRefs
    ? resolveFrameReferences({
        project,
        shot,
        assetManifest,
        bible,
        maxRefs: maxFrameRefs,
      })
    : { references: [], total: 0 };
  let references = resolved.references;
  if (useFrameRefs) {
    const problems = missingReferenceProblems(shot, references);
    if (problems.length) {
      const message =
        `${shotId}: 参考图不完整，拒绝生成以避免身份/场景漂移：\n` +
        problems.map((item) => `  - ${item}`).join("\n");
      if (!args["allow-missing-refs"]) {
        console.error(
          `${message}\n补资产：node scripts/gen_assets.mjs --project "${project}" --type master\n` +
            "或明确降级：加 --allow-missing-refs（会在首帧台账记录 reference_gaps）。",
        );
        return {
          generated: false,
          configured: false,
          references,
          referenceGaps: problems,
          blocked: true,
        };
      }
      console.warn(`${message}\n已按 --allow-missing-refs 继续，缺口会写入台账。`);
      shot.reference_gaps = problems;
    }
  }

  let nodeId = await ensureNode(IMAGE_GEN_TYPE, `${shotId} · 首帧生成`, {
    x: baseX,
    y: baseY,
  });
  const cfg = await client.call(
    "nodeTools",
    { nodeId, name: "node:getConfig", args: {} },
    canvasTarget,
  );
  const list = cfg.models || [];
  if (imageModelChoice === null) {
    if (!imageModelSpec) failMissingModel("image", imageModelSpec, list);
    imageModelChoice = resolveNodeModel(
      list,
      imageModelSpec,
      "image",
      "--image-model",
    );
    if (!imageModelChoice) failMissingModel("image", imageModelSpec, list);
    if (!imageModelChoice.external_source) {
      console.log(
        `首帧模型：${imageModelChoice.providerId} · ${imageModelChoice.modelId}`,
      );
    }
  }
  const chosen = imageModelChoice;
  nodeId = await ensureNodeBoundToModel({
    client,
    canvasTarget,
    nodeId,
    label: `${shotId} · 首帧生成`,
    type: IMAGE_GEN_TYPE,
    position: { x: baseX, y: baseY },
    model: chosen,
    config: cfg,
    byLabel,
    onRebuild: ({ mismatch, previous, current }) => {
      console.log(
        `${shotId}: 首帧节点绑定 ${previous.providerId || "?"}/${previous.modelId || "?"}，` +
          `与当前模型 ${current.providerId}/${current.modelId} 不一致（${mismatch.field}），已删除并重建首帧生成节点`,
      );
    },
  });
  const modes = modelModes(chosen);
  // 模型自己声明的多图上限优先于命令行默认值：声明 N 张就只能连 N 张。
  // 裸 multiReference 不带数量时返回 null，保持 --max-frame-refs 原值。
  const modelRefLimit = imageModelReferenceLimit(chosen);
  const effectiveRefLimit =
    modelRefLimit === null ? maxFrameRefs : Math.min(maxFrameRefs, modelRefLimit);
  // 只凑够角色/道具/场景主图就收手，会把模型声明的多图能力浪费掉。
  // 有明确上限时按“主参考 → 补充视角”补满；没有声明上限时不猜数字。
  const frameBudget = useFrameRefs
    ? fillReferenceBudget({
        references,
        candidates: supplementaryFrameReferences({ project, shot, assetManifest }),
        limit: effectiveRefLimit,
      })
    : null;
  references = frameBudget ? frameBudget.references : references;
  if (
    frameBudget &&
    frameBudget.limit > 0 &&
    frameBudget.used < frameBudget.limit &&
    resolved.total < frameBudget.limit
  ) {
    console.log(
      `${shotId}: 首帧参考 ${frameBudget.used}/${frameBudget.limit}（模型 ${chosen.modelId}）` +
        `${frameBudget.added ? `，补充 ${frameBudget.added} 张` : ""}` +
        `${frameBudget.unused ? `；项目内没有更多合格素材，余 ${frameBudget.unused} 位` : ""}`,
    );
  }
  if (resolved.missing?.length) {
    console.warn(
      `${shotId}: 资产清单缺参考：${resolved.missing.map((item) => `${item.kind}:${item.id}`).join("、")}`,
    );
  }
  if (resolved.total > references.length) {
    console.warn(
      `${shotId}: 参考图 ${resolved.total} 张，超过上限 ${effectiveRefLimit}，只连接前 ${references.length} 张。`,
    );
  }
  const imageMode =
    references.length > 1
      ? "multiReference"
      : references.length === 1
        ? modes.includes("singleImage")
          ? "singleImage"
          : supportsMultiReference(chosen)
            ? "multiReference"
            : null
        : null;
  if (references.length === 0 && !modes.includes("text")) {
    console.warn(`${shotId}: ${chosen.modelId} 不支持文生图，跳过首帧生成。`);
    return { generated: false, configured: false, references };
  }
  if (references.length > 1 && !supportsMultiReference(chosen)) {
    console.warn(
      `${shotId}: ${chosen.modelId} 不支持多图参考，跳过首帧生成。`,
    );
    return { generated: false, configured: false, references };
  }
  if (references.length > 0 && !imageMode) {
    console.warn(
      `${shotId}: ${chosen.modelId} 不支持 ${references.length > 1 ? "多图参考" : "单图参考"}，跳过首帧生成。`,
    );
    return { generated: false, configured: false, references };
  }

  let referenceNodes = [];
  try {
    referenceNodes = await syncFrameReferenceNodes(
      shotId,
      references,
      nodeId,
      baseX,
      baseY,
    );
  } catch (error) {
    console.warn(`${shotId}: 参考图配置失败：${error.message}`);
    await cleanupFrameNodes(shotId, nodeId, referenceNodes);
    return { generated: false, configured: false, references };
  }

  const size = pickImageSize(chosen, imageSizeWanted);
  await client.call(
    "nodeTools",
    {
      nodeId,
      name: "node:setConfig",
      args: {
        ...(!chosen.external_source
          ? {
              providerId: chosen.providerId,
              modelId: chosen.modelId,
            }
          : {}),
        ...(size ? { size } : {}),
        ratio: pickImageRatio(chosen, ratio),
      },
    },
    canvasTarget,
  );
  await client.call(
    "nodeTools",
    {
      nodeId,
      name: "node:setPrompt",
      args: { prompt: buildFramePrompt(shot, references).prompt },
    },
    canvasTarget,
  );

  if (references.length > 0) {
    console.log(
      `${shotId}: 已连接 ${references.length} 张参考图：${references
        .map((item) => `${item.id}(${item.kind})`)
        .join("、")}；模型模式 ${imageMode}。`,
    );
  } else {
    console.log(`${shotId}: 未连接参考图，使用文生图模式。`);
  }

  if (!allowPaid) {
    console.log(`${shotId}: 参考与提示词已配置，未付费，不发起生成。`);
    await cleanupFrameNodes(shotId, nodeId, referenceNodes);
    return {
      generated: false,
      configured: true,
      references,
      referenceNodes,
      nodeId,
    };
  }

  await cancelIfInterrupted(nodeId, shotId);
  console.log(
    `${shotId}: 生成首帧（${chosen.providerId} · ${chosen.modelId} / ${size || "默认"} / ${ratio}）…`,
  );
  authorization.reserve(shotId, imageModelSpec);
  await client.call(
    "nodeTools",
    { nodeId, name: "node:generateImage", args: {} },
    canvasTarget,
  );

  if (deferWait) {
    return {
      pending: true,
      generated: false,
      configured: true,
      references,
      referenceNodes,
      nodeId,
      chosen,
      shotId,
      shot,
      frameAbs,
      manifestRel,
    };
  }

  return finishFrameGeneration({
    shotId,
    shot,
    frameAbs,
    manifestRel,
    nodeId,
    chosen,
    references,
    referenceNodes,
  });
}

if (args["list-models"]) {
  const probes = [];
  const readProbe = async (type, label) => {
    if (!type) return [];
    const id = await ensureNode(type, label, { x: 120, y: 80 });
    probes.push({ id, label, created: byLabel.get(label)?.created });
    return readModels(id);
  };

  const imageModels = await readProbe(IMAGE_GEN_TYPE, "调试 · 图片生成");
  const videoModels = await readProbe(VIDEO_TYPE, "调试 · 视频");

  const providerFilter = args.provider ? String(args.provider) : null;
  const settings = await client
    .call("getSettings", {}, { connectionId: target.connectionId, directory: workspace })
    .catch(() => ({}));
  const mediaKeys = settings.mediaProviderConfigs || {};
  function availability(item) {
    if (item.providerId === "toonflow") {
      const account = settings.toonflowAccount;
      return account ? "待余额确认" : "未登录账号";
    }
    const config = mediaKeys[item.providerId];
    if (!config) return "未安装供应商";
    return config.apiKey ? "已配置 key" : "缺 API key";
  }
  function priceNote(item) {
    return item.supportsPrice ? "可查价" : "无价格接口";
  }

  function printSection(title, list) {
    const rows = list.filter((item) => !providerFilter || item.providerId === providerFilter);
    console.log(`\n=== ${title}（${rows.length}）===`);
    if (rows.length === 0) {
      console.log(providerFilter ? `供应商 ${providerFilter} 没有该类模型` : "无可用模型");
      return;
    }
    for (const item of rows) {
      const modes = (item.mode || [])
        .flat()
        .filter((entry) => typeof entry === "string")
        .join("/");
      const detail =
        item.type === "image"
          ? `尺寸 ${(item.imageSizes || []).join("|") || "默认"}；比例 ${(item.imageRatios || []).join("|") || "默认"}`
          : (item.durationResolutionMap || [])
              .map(
                (entry) =>
                  `${(entry.resolution || []).join("|")}:${(entry.duration || [])[0]}-${(entry.duration || []).at(-1)}s`,
              )
              .join("，");
      console.log(
        `${item.providerId}/${item.modelId}\n  ${item.label || item.modelId}｜${availability(item)}｜${priceNote(item)}\n  mode: ${modes || "-"}\n  ${detail}\n  指定：--${item.type === "image" ? "image-" : ""}model "${item.providerId}/${item.modelId}"`,
      );
    }
  }

  printSection("图片模型", imageModels);
  printSection("视频模型", videoModels);
  console.log(
    "\n可用状态来自 Toonflow 当前设置：只有“已配置 key”或“待余额确认”的供应商才能真正生成；其余先到 Toonflow 设置里补齐。",
  );

  for (const probe of probes) {
    if (probe.created) {
      await client.call("deleteNodes", { nodeIds: [probe.id] }, canvasTarget).catch(() => {});
      byLabel.delete(probe.label);
    }
  }
  process.exit(0);
}

let models = [];
let model = null;
const routeModels = new Map();
const confirmedImageModel = confirmedModelOf(config, "image_model");
const confirmedVideoModel = confirmedModelOf(config, "video_model");
const confirmedVideoFl2va = confirmedModelOf(config, "video_model_fl2va");
const confirmedVideoRef2va = confirmedModelOf(config, "video_model_ref2va");
const imageModelSpec = args["image-model"]
  ? String(args["image-model"])
  : confirmedImageModel;
const sharedVideoModelSpec = args.model ? String(args.model) : null;
const videoModelSpecs = {
  fl2va: args["model-fl2va"]
    ? String(args["model-fl2va"])
    : sharedVideoModelSpec || confirmedVideoFl2va || confirmedVideoModel,
  ref2va: args["model-ref2va"]
    ? String(args["model-ref2va"])
    : sharedVideoModelSpec || confirmedVideoRef2va || confirmedVideoModel,
};
// --model 只能用来复述已确认的渠道，不能临时换成别的模型：
// 单镜时长上限、首尾帧能力与参考预算都是按已确认模型算的，临换等于绕过闸门。
if (!bridgeReadOnly) {
  // 混排项目没有共享 video_model：--model 允许复述任一已确认路线模型，
  // 但不能是清单外的第三个模型。逐路线参数必须对得上自己的槽位。
  const confirmedSpecs = [
    confirmedVideoModel,
    confirmedVideoFl2va,
    confirmedVideoRef2va,
  ].filter(Boolean);
  const explicit = [
    ["--model", args.model, null],
    ["--model-fl2va", args["model-fl2va"], confirmedVideoFl2va],
    ["--model-ref2va", args["model-ref2va"], confirmedVideoRef2va],
  ].filter(([, value]) => value);
  for (const [flag, value, exact] of explicit) {
    const requested = String(value);
    const allowed = exact
      ? requested === String(exact)
      : confirmedSpecs.some(
          (spec) => requested === spec || spec.endsWith(`/${requested}`),
        );
    if (allowed) continue;
    console.error(
      `${flag} "${requested}" 与已确认渠道 "${confirmedSpecs.join("、") || "（未确认）"}" 不一致。\n` +
        "换模型会改变单镜时长上限与首尾帧能力，必须重跑渠道预检并重新封印分镜：\n" +
        `  node scripts/plan_channels.mjs --project "${project}" --route A ...\n` +
        "不要把 --model 当临时覆盖开关用。",
    );
    process.exit(2);
  }
}
if (!args["image-model"] && imageModelSpec) {
  console.log(`使用已确认图片渠道：${imageModelSpec}`);
}
let imageModelChoice = null;

ensureDir(clipsDir);

function saveFrameRecord(shotId, shot, file, chosen, references = []) {
  const promptProfile = modelPromptProfile(chosen, { media: "image" });
  const entry = {
    shot_id: shotId,
    file: file.replaceAll("\\", "/"),
    provider: chosen.providerId,
    model_id: chosen.modelId,
    prompt_adapter: promptProfile.token,
    prompt_adapter_version: promptProfile.version,
    reference_manifest: buildReferenceManifest({ images: references, labels: { image: "参考图" } }),
    size: pickImageSize(chosen, imageSizeWanted),
    ratio: pickImageRatio(chosen, ratio),
    prompt: buildFramePrompt(shot, references).prompt,
    references: references.map((item) => ({
      kind: item.kind,
      id: item.id,
      name: item.name,
      file: item.rel,
      node_id: item.node_id,
    })),
    ...(Array.isArray(shot.reference_gaps) && shot.reference_gaps.length
      ? { reference_gaps: shot.reference_gaps }
      : {}),
    generated_at: new Date().toISOString(),
  };
  const frames = (frameManifest.frames || []).filter((item) => item.shot_id !== shotId);
  frames.push(entry);
  frameManifest.frames = frames;
  ensureDir(path.dirname(frameManifestFile));
  fs.writeFileSync(frameManifestFile, `${JSON.stringify(frameManifest, null, 2)}\n`, "utf8");
}

function saveTailRecord({ fromShotId, toShotId, clip, time, file }) {
  const entry = {
    from_shot_id: fromShotId,
    to_shot_id: toShotId,
    clip_file: clip.replaceAll("\\", "/"),
    tail_time: Number(Number(time).toFixed(3)),
    file: file.replaceAll("\\", "/"),
    generated_at: new Date().toISOString(),
  };
  const frames = (tailManifest.frames || []).filter(
    (item) => !(item.from_shot_id === fromShotId && item.to_shot_id === toShotId),
  );
  frames.push(entry);
  tailManifest.frames = frames;
  const filePath = path.join(project, "05_assets/tail-frames.json");
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(tailManifest, null, 2)}\n`, "utf8");
}

async function setImageNode(nodeId, absolute, relative) {
  let pathForNode = relative.replaceAll("\\", "/");
  if (path.resolve(workspace) !== project) {
    const mirror = path.join(workspace, "05_assets/frames", path.basename(absolute));
    ensureDir(path.dirname(mirror));
    fs.copyFileSync(absolute, mirror);
    pathForNode = `05_assets/frames/${path.basename(absolute)}`;
  }
  await client.call(
    "nodeTools",
    {
      nodeId,
      name: "node:setImage",
      args: { path: pathForNode, mimeType: mimeForImage(absolute) },
    },
    canvasTarget,
  );
}

const mediaReferenceCache = new Map();
const configuredMediaReferences = new Set();
let hasSharedMediaReferences = existingNodes.some((node) => sharedReferenceKind(node) !== "image");

async function ensureMediaReferenceNode(type, kind, reference, position) {
  const label = sharedMediaReferenceLabel(reference.rel, kind, reference.sha256);
  const nodeId = await ensureSharedReferenceNode(type, { label, sha256: reference.sha256 }, position, kind);
  await setSharedMediaReference({
    client, target: canvasTarget, workspace, nodeId, reference, kind, configured: configuredMediaReferences,
  });
  hasSharedMediaReferences = true;
  return nodeId;
}

/**
 * 重跑时清掉本镜上一轮的参考节点：预算变小或引用文件变了，
 * 旧节点会继续挂在画布上，让审计误以为还在用。
 */
async function cleanupStaleReferenceNodes(shotId, keepIds = []) {
  const keep = new Set(keepIds.filter(Boolean));
  const pattern = new RegExp(
    `^${shotId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} · (参考|视频参考|音频参考|结束帧)`,
  );
  const stale = [...byLabel.entries()]
    .filter(([label, node]) => pattern.test(label) && !keep.has(node.id))
    .map(([label, node]) => ({ label, id: node.id }));
  if (!stale.length) return 0;
  await client
    .call("deleteNodes", { nodeIds: stale.map((item) => item.id) }, canvasTarget)
    .catch(() => {});
  for (const item of stale) byLabel.delete(item.label);
  return stale.length;
}

const results = [];
let generated = 0;

/**
 * `--frames-only` 的并发实现：只并行“首帧生成请求 + 等待出图”。
 * 参考节点按 label 在整张画布上复用，配置阶段必须串行；否则两镜
 * 同时建同名参考节点时会互相覆盖。视频阶段有尾帧依赖，永不并发。
 */
async function runFramesOnly() {
  const items = selected.map((shot, index) => ({ shot, index })).filter(({ shot }) => !episode?.relays.has(shot.shot_id));
  const activeJobs = new Set();

  const processFrameJob = async (job) => {
    const done = await finishFrameGeneration(job);
    if (done.generated) {
      if (fs.existsSync(job.mirrored) && path.resolve(job.mirrored) !== job.frameAbs) {
        ensureDir(path.dirname(job.frameAbs));
        fs.copyFileSync(job.mirrored, job.frameAbs);
      }
    }
    const status = done.generated ? "frame-configured" : "frame-missing";
    const staleFrameRetained = !done.generated && fs.existsSync(job.frameAbs);
    console.log(
      `${job.shotId}: 首帧${done.generated ? "已生成" : staleFrameRetained ? "未出图（旧图保留但不计入）" : "未出图"} → ${job.frameRel}`,
    );
    results.push({
      shot_id: job.shotId,
      frame_file: done.generated ? job.frameRel.replaceAll("\\", "/") : null,
      frame_ready: done.generated,
      frame_configured: true,
      node_id: job.nodeId || null,
      references: (done.references || []).map((item) => ({
        kind: item.kind,
        id: item.id,
        name: item.name,
        file: item.rel,
        node_id: item.node_id,
      })),
      ...(Array.isArray(job.shot.reference_gaps) && job.shot.reference_gaps.length
        ? { reference_gaps: job.shot.reference_gaps }
        : {}),
      ...(done.error ? { error: done.error } : {}),
      status,
      mode: "frame-only",
    });
  };

  // generateImage 提交本身也占用并发位；不能先把所有镜头全部提交，
  // 否则 --concurrency 只限制等待，实际仍在同时消耗全部生成额度。
  const submitFrameJob = (job) => {
    const task = processFrameJob(job)
      .catch((error) => {
        // 生成请求此时已提交（可能已计费），不能把额度退回，
        // 否则失败会把 budget.max_shots_per_run 的实际消耗放大。
        console.warn(`${job.shotId}: 首帧等待失败：${error.message}`);
        results.push({
          shot_id: job.shotId,
          frame_file: null,
          frame_ready: false,
          frame_configured: true,
          error: error.message,
          status: "frame-missing",
          mode: "frame-only",
        });
      })
      .finally(() => activeJobs.delete(task));
    activeJobs.add(task);
  };

  const waitForSlot = async () => {
    while (activeJobs.size >= frameConcurrency) {
      await Promise.race([...activeJobs]);
    }
  };

  // 阶段一：串行配置并提交生成。node 与参考图都按 label 复用，
  // 并发建节点会互相覆盖，所以这一步必须单线程。
  for (const { shot, index } of items) {
    const { shotId, frameRel, frameAbs, exists: hasFrameFile } = frameOf(shot, index);
    const { baseX, baseY } = shotPosition(shotId, index);
    let hasFrame = hasFrameFile;
    const staleFrameRetained = hasFrameFile;
    let frameConfigured = false;
    let frameResultNodeId = null;
    let frameReferences = [];
    const needFrame = (forceFrames || !hasFrameFile) && !noFrameGen && IMAGE_GEN_TYPE;
    if (needFrame) {
      if (allowPaid && generated >= maxShots) {
        console.warn(`${shotId}: 已达本次生成上限 ${maxShots}，跳过首帧生成。`);
        results.push({
          shot_id: shotId,
      frame_file: null,
      frame_ready: false,
      frame_configured: false,
          status: "deferred",
          reason: "达到本次生成上限（首帧）",
        });
        continue;
      }
      if (allowPaid) generated += 1;
      const frameResult = await generateFrame(shot, shotId, frameAbs, frameRel, baseX, baseY, {
        deferWait: true,
      });
      if (frameResult.blocked) {
        if (allowPaid) generated -= 1;
        results.push({
          shot_id: shotId,
          frame_file: null,
          frame_ready: false,
          frame_configured: false,
          status: "blocked",
          reason: "参考图不完整",
          reference_gaps: frameResult.referenceGaps || [],
        });
        continue;
      }
      if (frameResult.pending) {
        submitFrameJob({
          ...frameResult,
          shotId,
          shot,
          frameAbs,
          frameRel,
          mirrored: frameAbs,
          hasFrame,
        });
        await waitForSlot();
        continue;
      }
      // 未付费时 generateFrame 只配置、不生成：直接记为已配置。
      if (allowPaid) generated -= 1;
      frameConfigured = frameResult.configured;
      frameReferences = frameResult.referenceNodes?.length
        ? frameResult.referenceNodes
        : frameResult.references || [];
      if (frameResult.nodeId) frameResultNodeId = frameResult.nodeId;
    }
    // --force-frames 表示“按当前提示词与参考重新生成”。未付费时只配置，
    // 旧图可以保留作历史证据，但不能继续算作当前版本已就绪，否则会在
    // 联系表与 MUST-HIT 审计里被误当成新结果。
    const frameReady = hasFrame && !forceFrames;
    if (staleFrameRetained) {
      console.warn(`${shotId}: 旧首帧保留为历史文件，但不计入当前版本；付费生成成功前保持缺失。`);
    }
    const status = frameConfigured ? "frame-configured" : frameReady ? "frame-ready" : "frame-missing";
    console.log(
      `${shotId}: 首帧${
        frameConfigured
          ? "参考与提示词已配置（未重新生成）"
          : hasFrame
            ? "已有旧图（未重新生成）"
            : "缺失"
      } → ${frameRel}`,
    );
    results.push({
      shot_id: shotId,
      frame_file: frameReady ? frameRel.replaceAll("\\", "/") : null,
      frame_ready: frameReady,
      frame_configured: frameConfigured,
      ...(frameResultNodeId ? { node_id: frameResultNodeId } : {}),
      references: frameReferences.map((item) => ({
        kind: item.kind,
        id: item.id,
        name: item.name,
        file: item.rel,
        node_id: item.node_id,
      })),
      ...(Array.isArray(shot.reference_gaps) && shot.reference_gaps.length
        ? { reference_gaps: shot.reference_gaps }
        : {}),
      status,
      mode: "frame-only",
    });
  }

  // 阶段二：等剩余在途生成收尾。等待任务在提交时已启动，这里只收口。
  while (activeJobs.size > 0) {
    await Promise.all([...activeJobs]);
  }

  // 并发完成顺序不稳定；按分镜顺序重排，报表与 --shots 选择保持一致。
  const order = new Map(selected.map((shot, index) => [shot.shot_id, index]));
  results.sort(
    (left, right) => (order.get(left.shot_id) ?? 0) - (order.get(right.shot_id) ?? 0),
  );
}

const skipMainLoop = framesOnly;
const linkLimits = ref2vaLimits(config, channelPlan, videoModelSpecs.ref2va);
if (framesOnly) {
  await runFramesOnly();
}

const videoJobs = new Map();
let videoConcurrency = configuredVideoConcurrency;
const waitVideoJobs = async () => {
  if (videoJobs.size) await Promise.race(videoJobs.values());
};

for (const [index, shot] of (skipMainLoop ? [] : selected).entries()) {
  const globalIndex = shots.indexOf(shot);
  const previousShot = globalIndex > 0 ? shots[globalIndex - 1] : null;
  const { shotId, frameRel, frameAbs, exists: hasFrameFile } = frameOf(shot, index);
  const outputRel = `06_video/clips/${shotId}.mp4`;
  const outputAbs = path.resolve(project, outputRel);
  const { baseX, baseY } = shotPosition(shotId, index);

  // 旧片段不能只看“文件存在”就复用：分镜提示词、模型或时长变了，
  // 画面已经不代表当前镜头。台账有指纹时按指纹比对；旧台账没有指纹
  // 视为未知，保持旧行为，避免升级后所有历史片段突然被判过期。
  if (!framesOnly && fs.existsSync(outputAbs) && !force && !dryRunConfig) {
    const task = taskMap.get(shotId);
    const ledgerDigest = task?.clip_fingerprint?.digest || null;
    const routeNow = resolveShotVideoRoute(shot, segmentLinkMode).route;
    // 用“当前分镜 + 当前路线”重算，不能拿台账自己的字段回算：
    // 那样摘要永远等于台账，改了分镜也发现不了。
    const current = task && routeNow
      ? clipFingerprint({
          shot,
          video_route: routeNow,
          provider: task.provider,
          model_id: task.model_id,
          tail_frame_from: task.tail_frame_from,
          reference_video_from: task.reference_video_from,
          audio_reference_files: task.audio_reference_files || [],
          lip_mode: task.lip_sync?.lip_mode || null,
          prompt_adapter: task.prompt_adapter,
          prompt_language: task.prompt_language?.mode,
          generation_resolution: resolutionWanted,
        })
      : null;
    const digestChanged =
      Boolean(ledgerDigest) &&
      Boolean(current?.digest) &&
      ledgerDigest !== current.digest;
    const stale = digestChanged || task?.clip_stale === true;
    if (stale && !args["allow-stale-clip"]) {
      const detail = digestChanged
        ? `台账指纹 ${ledgerDigest}，当前 ${current.digest}`
        : task?.clip_stale_reason || "上次重排台账时已标记过期";
      console.error(
        `${shotId}: 已有片段与当前分镜/模型不一致（${detail}）。\n` +
          "默认不沿用旧画面：重跑 prepare_video_tasks.mjs 后加 --force 重生成；\n" +
          "确认旧片段仍可用时再显式加 --allow-stale-clip。",
      );
      results.push({
        shot_id: shotId,
        status: "blocked",
        reason: "旧片段与当前分镜不一致",
      });
      continue;
    }
    console.log(
      `${shotId}: 已有片段，跳过（--force 可重生成${
        stale && args["allow-stale-clip"] ? "；已显式允许沿用旧片段" : ""
      }）`,
    );
    results.push({ shot_id: shotId, status: "skipped", output: outputRel });
    continue;
  }

  const dialogueIds = Array.isArray(shot.dialogue_ids)
    ? shot.dialogue_ids
    : shot.line_id
      ? [shot.line_id]
      : [];
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  const shotVideoRoute = routeInfo.route;
  const routeFlag =
    segmentLinkMode === "mixed"
      ? shotVideoRoute === "ref2va"
        ? "--model-ref2va"
        : "--model-fl2va"
      : "--model";
  if (!shotVideoRoute) {
    console.error(
      `${shotId}: video_route "${shot.video_route}" 无效，只能是 fl2va / ref2va。`,
    );
    results.push({
      shot_id: shotId,
      status: "failed",
      reason: "video_route 无效",
    });
    continue;
  }
  if (String(shot.video_route ?? "").trim() && segmentLinkMode !== "mixed") {
    console.error(
      `${shotId}: video_route 只在 segment_link_mode=mixed 时启用；当前项目策略是 ${segmentLinkMode}。`,
    );
    results.push({
      shot_id: shotId,
      status: "failed",
      reason: "逐镜 video_route 与项目策略冲突",
    });
    continue;
  }
  const isFl2va = shotVideoRoute === "fl2va";
  const isRef2va = shotVideoRoute === "ref2va";
  // 音频参考默认关闭：只有分镜显式写 audio_reference 才建节点、连线、计费。
  // 台词本来走后期配音，默认塞 TTS 会让模型自己发声并与后期音轨打架。
  const audioList =
    !framesOnly && isRef2va
      ? resolveShotAudioReferences(project, shot)
      : { references: [], total: 0 };
  const audioRef = audioList.references[0] || null;
  if (!framesOnly && isFl2va && shot.audio_reference) {
    console.error(
      `${shotId}: audio_reference 只对 Ref2VA 生效，本镜是 FL2VA；删掉该字段或改 video_route。`,
    );
    results.push({
      shot_id: shotId,
      status: "failed",
      reason: "FL2VA 镜头不支持音频参考",
    });
    continue;
  }
  if (audioList.error) {
    console.error(`${shotId}: ${audioList.error}（Ref2VA 音频参考未接通）`);
    results.push({
      shot_id: shotId,
      status: "blocked",
      reason: audioList.error,
    });
    continue;
  }
  const outputUsage = videoLink(shot, shotVideoRoute, previousShot, linkLimits);
  if (outputUsage.error) {
    results.push({ shot_id: shotId, status: "blocked", reason: outputUsage.error });
    continue;
  }
  // FL2VA 的 tail-frame 必须真的接上一镜输出；跨场景、重新锚定或首镜都不能假装接力。
  if (
    !framesOnly &&
    isFl2va &&
    shot.link?.anchor === "tail-frame" &&
    !outputUsage.use
  ) {
    console.error(
      `${shotId}: 声明尾帧接力，但 ${outputUsage.reason}；不能让本镜从上一镜尾帧起幅。` +
        "改 anchor=new-composition 用本镜计划首帧，或修正 link.reference_source。",
    );
    results.push({
      shot_id: shotId,
      status: "blocked",
      reason: `尾帧接力条件不成立：${outputUsage.reason}`,
    });
    continue;
  }
  const tailRequested = !framesOnly && outputUsage.use && (isFl2va || outputUsage.imageRelay);
  const ref2vaRequested = !framesOnly && Boolean(outputUsage.videoUse);
  let upstreamSha256 = null;
  let tailSource = null;
  let tailStatus = null;
  if (isRef2va && !framesOnly && !outputUsage.use) {
    tailStatus =
      outputUsage.reason === "no-previous"
        ? "ref2va-optional"
        : `ref2va-reanchor:${outputUsage.reason}`;
    console.log(
      `${shotId}: Ref2VA 不接上一镜视频（${outputUsage.reason}），用本镜计划首帧重新锚定。`,
    );
  }
  if (outputUsage.imageOnly) {
    tailStatus = "ref2va-image-only-reanchor";
    console.log(
      `${shotId}: Ref2VA 模型仅支持参考图（videoReference=0），不截上一镜尾段；用本镜计划首帧重新锚定。`,
    );
  }
  if (tailRequested || ref2vaRequested) {
    const previousId = previousShot?.shot_id;
    if (!previousShot || !previousId) {
      if (ref2vaRequested) {
        // 首镜没有上一镜片段是正常情况：Ref2VA 可以只用首帧 + 文本，
        // 不能因为“没有视频参考”就阻断整片第一镜。
        tailStatus = "ref2va-optional";
        console.log(`${shotId}: 首镜无上一镜，Ref2VA 走单图/文本参考。`);
      } else {
        tailStatus = "invalid-previous";
      }
      if (allowPaid && !ref2vaRequested) {
        results.push({
          shot_id: shotId,
          status: "blocked",
          reason: "尾帧接力没有上一镜，无法生成",
        });
        continue;
      }
      if (!ref2vaRequested) {
        console.warn(`${shotId}: 尾帧接力没有上一镜；仅配置阶段按计划首帧继续。`);
      }
    } else {
      const previousClipRel = `06_video/clips/${previousId}.mp4`;
      const previousClipAbs = path.resolve(project, previousClipRel);
      const previousJob = videoJobs.get(previousId);
      const declaredUpstreams = videoUpstreamIds({
        shot_id: shotId,
        tail_frame_from: tailRequested ? previousId : null,
        reference_video_from: ref2vaRequested ? previousId : null,
      });
      if (previousJob && declaredUpstreams.includes(previousId)) {
        console.log(`${shotId}: 等待依赖镜头 ${previousId} 成片…`);
        await previousJob;
        const upstreamSucceeded = results.some(
          (item) => item.shot_id === previousId && item.status === "success",
        );
        if (!upstreamSucceeded) {
          console.error(`${shotId}: 上游 ${previousId} 未成功生成，依赖镜头阻断。`);
          results.push({
            shot_id: shotId,
            status: "blocked",
            reason_code: "upstream_clip_missing",
            error: `上游 ${previousId} 未成功，不能使用旧画布输出代替本轮依赖。`,
          });
          continue;
        }
      }
      const upstream = taskMap.get(previousId);
      const localReady = fs.existsSync(previousClipAbs) && !upstream?.clip_stale && upstream?.status === "success";
      const previousOutput = localReady || upstream
        ? null
        : await findPreviousVideoNodeOutput(previousId).catch(() => null);
      if (!localReady && !previousOutput) {
        tailStatus = ref2vaRequested ? "ref2va-needs-previous-clip" : "needs-previous-clip";
        if (allowPaid) {
          console.error(
            `${shotId}: ${
              ref2vaRequested ? "声明 Ref2VA 尾段参考" : "声明尾帧接力"
            }，但上一镜片段不存在：${previousClipRel}。` +
              "先按顺序生成上一镜，再生成本镜；本次未发起生成。",
          );
          results.push({
            shot_id: shotId,
            status: "blocked",
            reason: ref2vaRequested
              ? "缺少上一镜片段，Ref2VA 尾段无法截取"
              : "缺少上一镜片段，尾帧无法抽取",
            tail_frame_from: previousId,
          });
          continue;
        }
        console.warn(
          `${shotId}: ${
            ref2vaRequested ? "Ref2VA 尾段参考" : "尾帧接力"
          }待上一镜成片（${previousClipRel} 不存在）；` +
            "本轮只配置，暂用计划首帧占位。",
        );
      } else {
        try {
          const ffprobe = findFfprobe();
          const sourceAbs = localReady ? previousClipAbs : previousOutput.absolute;
          upstreamSha256 = hashFile(sourceAbs);
          if (upstream?.clip_sha256 && upstream.clip_sha256 !== upstreamSha256) throw new Error(`${previousId} 上游片段与台账不符`);
          const clipDuration = probeDuration(sourceAbs, ffprobe);
          const previousTask = taskMap.get(previousId);
          const timelineHandle = timelineHandles.get(previousId);
          const handleIn = Number(
            timelineHandle !== undefined && timelineHandle !== null
              ? timelineHandle
              : previousTask?.handle_in || 0,
          );
          const time = usableTailTime({
            clipDuration,
            shotDuration: timelineDurations.get(previousId) || previousShot.duration,
            handleIn,
          });
          if (ref2vaRequested) {
            const tailAbs = tailClipPath(project, previousId);
            extractTailClip({
              clip: sourceAbs,
              out: tailAbs,
              endTime: time,
              seconds: ref2vaTailSeconds,
            });
            const tailRel = path
              .relative(project, tailAbs)
              .replaceAll("\\", "/");
            tailSource = {
              fromShotId: previousId,
              clipFile: localReady ? previousClipRel : previousOutput.relative,
              tailTime: Number(time.toFixed(3)),
              tailRel,
              tailAbs,
              use: outputUsage.videoUse,
            };
            tailStatus = "ref2va-ready";
            console.log(
              `${shotId}: 从 ${previousId} 可用段末截取 ${ref2vaTailSeconds}s 参考视频（结束 ${time.toFixed(2)}s）→ ${tailRel}`,
            );
          } else {
            const tailAbs = tailFramePath(project, previousId);
            extractTailFrame({ clip: sourceAbs, out: tailAbs, time });
            const tailRel = path
              .relative(project, tailAbs)
              .replaceAll("\\", "/");
            saveTailRecord({
              fromShotId: previousId,
              toShotId: shotId,
              clip: localReady ? previousClipRel : previousOutput.relative,
              time,
              file: tailRel,
            });
            tailSource = {
              fromShotId: previousId,
              clipFile: localReady ? previousClipRel : previousOutput.relative,
              tailTime: Number(time.toFixed(3)),
              tailRel,
              tailAbs,
            };
            tailStatus = "ready";
            console.log(
              `${shotId}: 从 ${previousId} 可用段末帧抽帧（${time.toFixed(2)}s）→ ${tailRel}`,
            );
          }
        } catch (error) {
          tailStatus = "extract-failed";
          console.error(
            `${shotId}: ${ref2vaRequested ? "Ref2VA 尾段截取" : "尾帧抽取"}失败：${error.message}`,
          );
          results.push({
            shot_id: shotId,
            status: "blocked",
            reason: ref2vaRequested ? "Ref2VA 尾段截取失败" : "尾帧抽取失败",
            error: error.message,
          });
          continue;
        }
      }
    }
  }

  const deferredFrame = episode?.relays.has(shotId);
  if (deferredFrame && !outputUsage.imageRelay) throw new Error(shotId + " 接力能力已变化，需要重新核对首帧。");
  let hasFrame = hasFrameFile;
  let frameConfigured = false;
  let frameReferences = [];
  // 已经拿到上一镜尾帧时，不再为这一镜生成计划首帧，避免白花一次生图费用。
  const needFrame =
    !deferredFrame && (forceFrames || !hasFrameFile) && (!tailSource || ref2vaRequested);
  if (allowPaid && needFrame) throw new Error(`${shotId} 缺少已验收首帧，请回到 frames；视频授权不包含生图。`);
  if (needFrame && !noFrameGen && IMAGE_GEN_TYPE) {
    // 首帧也是付费生成，必须计入同一上限，否则 --max-shots 会被绕过。
    if (allowPaid && generated >= maxShots) {
      console.warn(`${shotId}: 已达本次生成上限 ${maxShots}，跳过首帧生成。`);
      results.push({
        shot_id: shotId,
        status: "deferred",
        reason: "达到本次生成上限（首帧）",
      });
      continue;
    }
    const mirrored = path.resolve(workspace, "05_assets/frames", `${shotId}.png`);
    const frameResult = await generateFrame(
      shot,
      shotId,
      mirrored,
      frameRel,
      baseX,
      baseY,
    );
    frameConfigured = frameResult.configured;
    frameReferences = frameResult.references || [];
    if (frameResult.blocked) {
      results.push({
        shot_id: shotId,
        status: "blocked",
        reason: "参考图不完整",
        reference_gaps: frameResult.referenceGaps || [],
      });
      continue;
    }
    if (frameResult.generated) {
      if (allowPaid) generated += 1;
      hasFrame = true;
      if (path.resolve(mirrored) !== frameAbs) {
        ensureDir(path.dirname(frameAbs));
        fs.copyFileSync(mirrored, frameAbs);
      }
    }
  }

  const endFrameFound = findEndFrame(project, shotId);
  const startFrame = tailSource && tailRequested
    ? {
        relative: tailSource.tailRel,
        absolute: tailSource.tailAbs,
        label: `${shotId} · 尾帧（来自 ${tailSource.fromShotId}）`,
        source: "previous-tail",
      }
    : hasFrame
      ? {
          relative: frameRel,
          absolute: frameAbs,
          label: `${shotId} · 首帧`,
          source: "planned",
        }
      : null;
  // 结束帧只在首帧成立时才是一个合法的“落幅槽位”；
  // 单独存在结束帧不等于模型能从结尾倒着起幅。
  let endFrame = startFrame && !outputUsage.imageRelay ? endFrameFound : null;

  let imageNodeId = null;
  let endImageNodeId = null;
  let ref2vaImageBudget = null;
  let ref2vaVideoBudget = null;
  let ref2vaAudioBudget = null;
  let ref2vaImages = [];
  let ref2vaVideos = [];
  let ref2vaAudios = [];
  let keyframeGap = null;
  if (startFrame && !IMAGE_TYPE) {
    console.error(
      `${shotId}: 画布没有“图片”节点类型，无法把首帧接进视频节点。装图片节点，或改走首帧运镜路线。`,
    );
    results.push({
      shot_id: shotId,
      status: "failed",
      reason: "画布缺少图片节点类型",
    });
    continue;
  }
  let fl2vaFramePlan = null;
  // Ref2VA 的首帧/结束帧已经作为预算列表的第 1、2 张参考统一建节点，
  // 这里不能再建一张，否则同一张图会被接两次、Picture 编号也会错位。
  if (startFrame && !isRef2va) {
    imageNodeId = await ensureNode(IMAGE_TYPE, startFrame.label, { x: baseX, y: baseY });
    await setImageNode(imageNodeId, startFrame.absolute, startFrame.relative);
  } else if (!hasFrame && !tailSource) {
    // FL2VA 的强首帧是模型语义的一部分，缺帧就等于把可控性交给文本；
    // 这里必须和 plan_shot_prompts 的 keyframeRequirement 用同一套判定。
    if (isFl2va && !dryRunConfig && !allowNoKeyframe) {
      console.error(
        `${shotId}: ${shotVideoRoute.toUpperCase()} 必须有本镜首帧，当前缺失；` +
          "先跑 --frames-only 生成并验收首帧，再加 --allow-missing-refs 也不放行缺帧。",
      );
      results.push({
        shot_id: shotId,
        status: "blocked",
        reason: "keyframe-missing",
      });
      continue;
    }
    console.warn(`${shotId}: 没有首帧，将走文生视频（内容可控性下降）`);
    if (isFl2va) keyframeGap = "missing";
  }
  let videoNodeId = await ensureNode(
    VIDEO_TYPE,
    `${shotId} · 视频`,
    { x: baseX + 460, y: baseY },
  );

  const cfg = await client.call(
    "nodeTools",
    { nodeId: videoNodeId, name: "node:getConfig", args: {} },
    canvasTarget,
  );
  models = cfg.models || models;

  let routeModel = routeModels.get(shotVideoRoute);
  if (!routeModel) {
    const routeSpec = videoModelSpecs[shotVideoRoute];
    if (!routeSpec) failMissingModel("video", routeSpec, models, routeFlag);
    routeModel = resolveNodeModel(models, routeSpec, "video", routeFlag, shotVideoRoute);
    if (!routeModel) failMissingModel("video", routeSpec, models, routeFlag);
    routeModels.set(shotVideoRoute, routeModel);
    if (!routeModel.external_source) {
      console.log(
        `${shotId}: ${shotVideoRoute.toUpperCase()} 视频模型：${routeModel.providerId} · ${routeModel.modelId}`,
      );
    }
  }
  model = routeModel;
  videoNodeId = await ensureNodeBoundToModel({
    client,
    canvasTarget,
    nodeId: videoNodeId,
    label: `${shotId} · 视频`,
    type: VIDEO_TYPE,
    position: { x: baseX + 460, y: baseY },
    model,
    config: cfg,
    byLabel,
    onRebuild: ({ mismatch, previous, current }) => {
      console.log(
        `${shotId}: 视频节点绑定 ${previous.providerId || "?"}/${previous.modelId || "?"}，` +
          `与当前模型 ${current.providerId}/${current.modelId} 不一致（${mismatch.field}），已删除并重建视频节点`,
      );
    },
  });
  const nodeTools = await client.call("getNodeTools", { nodeIds: [videoNodeId] }, canvasTarget);
  const toolNames = new Set((nodeTools.nodeTools || []).map((item) => item.name));
  if (!toolNames.has("node:setPrompt") || !toolNames.has("node:setConfig")) {
    console.error(`${shotId}: 视频节点没有 setPrompt/setConfig，无法配置。`);
    results.push({ shot_id: shotId, status: "failed", reason: "节点缺少必要函数" });
    continue;
  }
  const ratioProblem = videoRatioSupportProblem(routeModel, ratio);
  if (ratioProblem) {
    console.error(`${shotId}: ${ratioProblem}`);
    process.exit(2);
  }

  const resolutionCheck = resolutionSelection(routeModel, resolutionWanted);
  if (resolutionCheck.error) {
    console.error(`${shotId}: ${resolutionCheck.error}未配置、未发起生成；请重跑 plan_channels.mjs 选择真实档位。`);
    results.push({
      shot_id: shotId,
      status: "blocked",
      reason: "model-resolution-mismatch",
      video_route: shotVideoRoute,
    });
    continue;
  }

  const promptProfile = modelPromptProfile(routeModel, { route: shotVideoRoute });
  const languageState = resolvePromptLanguage({
    policy: promptLanguagePolicy(config),
    profile: promptProfile,
    shot,
  });
  if (
    promptProfile.route_supported === false &&
    promptProfile.spec_source !== "missing"
  ) {
    results.push({
      shot_id: shotId,
      status: "blocked",
      reason: "model-route-mismatch",
      message:
        `模型 ${promptProfile.model} 的提示词规范只覆盖 ` +
        `${(promptProfile.supported_routes || []).join("|") || "?"}，当前镜头走 ${shotVideoRoute}；` +
        "先换模型或改 video_route，不能回退通用模板。",
      video_route: shotVideoRoute,
    });
    continue;
  }
  let selection;
  if (isRef2va) {
    // 三类预算都来自模型真实声明；没声明就是 0，不按“至少 1”猜。
    const imageRoom = outputUsage.imageRelay ? 1 : Math.max(0, promptProfile.limits.image ?? 0);
    const videoRoom = ref2vaRequested ? Math.min(promptProfile.limits.video, linkLimits.video) : 0;
    if (ref2vaRequested && !videoRoom || outputUsage.imageRelay && !promptProfile.limits.image) {
      results.push({ shot_id: shotId, status: "blocked", reason: "当前模型与已确认的接力能力不一致，重跑渠道预检。" });
      continue;
    }
    const audioRoom = Math.max(0, promptProfile.limits.audio ?? 0);
    const frameSeed = [
      startFrame || deferredFrame
        ? {
            kind: "frame",
            id: shotId,
            name: outputUsage.imageRelay ? "上一镜可用段末帧" : "计划首帧",
            fromShotId: outputUsage.imageRelay ? previousShot.shot_id : null,
            rel: (startFrame?.relative || episode.relays.get(shotId).file).replaceAll("\\", "/"),
            instruction: "只作构图与状态锚点，不自动等于强首帧。",
          }
        : null,
      endFrame
        ? {
            kind: "end-frame",
            id: `${shotId}_end`,
            name: "计划结束帧",
            rel: endFrame.relative.replaceAll("\\", "/"),
            instruction: "本镜结束帧：只作落幅锚点。",
          }
        : null,
    ].filter(Boolean);
    const seedResolved = resolveFrameReferences({
      project,
      shot,
      assetManifest,
      bible,
      maxRefs: imageRoom,
    });
    ref2vaImages = fillReferenceBudget({
      references: [...frameSeed, ...seedResolved.references],
      candidates: supplementaryFrameReferences({ project, shot, assetManifest }),
      limit: imageRoom,
    });
    ref2vaImageBudget = ref2vaImages;
    // 视频预算：紧邻上一镜尾段优先（可声明 continuation），更早的已完成片段
    // 只作运动结构参考。候选全部来自真实存在的 06_video/clips 文件。
    const videoSeeds = collectVideoReferenceCandidates({
      project,
      shots,
      shotIndex: globalIndex,
      currentShotId: shotId,
      tailSource: ref2vaRequested ? tailSource : null,
      currentSceneId: shot.scene_id,
    });
    const videoMedia = await identifyMediaReferences(videoSeeds.slice(0, videoRoom), mediaReferenceCache);
    const audioMedia = await identifyMediaReferences(audioList.references.slice(0, audioRoom), mediaReferenceCache);
    const duplicateMedia = videoMedia.duplicate || audioMedia.duplicate;
    if (duplicateMedia) {
      const reason = `同镜重复引用相同内容的视频或音频：${duplicateMedia}；请合并用途后只引用一次，避免素材编号与连线不符。`;
      console.error(`${shotId}: ${reason}`);
      results.push({ shot_id: shotId, status: "blocked", reason });
      continue;
    }
    ref2vaVideos = {
      references: videoMedia.references,
      limit: videoRoom,
      used: Math.min(videoSeeds.length, videoRoom),
      added: 0,
      unused: Math.max(0, videoRoom - videoSeeds.length),
    };
    ref2vaVideoBudget = ref2vaVideos;
    const audioCapability = lipSyncCapabilityOf(routeModel);
    ref2vaAudios = {
      references: audioMedia.references.map((audio) =>
        audio.use === "lipsync" && audioCapability !== true
          ? { ...audio, use: "timbre", requested_use: "lipsync" }
          : audio,
      ),
      limit: audioRoom,
      used: Math.min(audioList.references.length, audioRoom),
      added: 0,
      unused: Math.max(0, audioRoom - audioList.references.length),
    };
    ref2vaAudioBudget = ref2vaAudios;
    selection = selectRef2VAMode(routeModel, {
      images: ref2vaImages.used,
      videos: ref2vaVideos.used,
      audios: ref2vaAudios.used,
    });
    selection = assertRef2VABinding(selection, {
      videos: ref2vaVideos.used,
      audios: ref2vaAudios.used,
    });
    const referenceManifest = buildReferenceManifest({
      images: ref2vaImages.references,
      videos: ref2vaVideos.references,
      audios: ref2vaAudios.references,
      labels: promptProfile.reference_labels,
    });
    const referenceProblems = referenceManifestForModel(routeModel, referenceManifest);
    if (referenceProblems.length) {
      results.push({ shot_id: shotId, status: "blocked", reason: "参考职责或能力不匹配", error: referenceProblems.join("\n") });
      continue;
    }
  } else {
    // FL2VA 不按“有几张图就接几张”猜能力：双帧模型才接结束帧，
    // 单帧模型只接首帧，结束帧降级并留台账，绝不悄悄丢掉。
    fl2vaFramePlan = planFl2vaFrames(routeModel, {
      start: Boolean(startFrame),
      end: Boolean(endFrame),
    });
    selection = fl2vaFramePlan;
    if (fl2vaFramePlan.droppedEndFrame && endFrame) {
      console.warn(`${shotId}: ${fl2vaFramePlan.warning}`);
    }
    if (!fl2vaFramePlan.useEnd) endFrame = null;
    if (segmentLinkMode === "mixed" || tailSource) {
      selection = assertTailBinding(selection);
    }
  }
  if (selection.blocked) {
    console.error(`${shotId}: ${selection.warning}（模型 ${routeModel.modelId}）`);
    results.push({
      shot_id: shotId,
      status: "failed",
      reason: selection.warning,
      segment_link_mode: segmentLinkMode,
      video_route: shotVideoRoute,
      route_reason: routeInfo.reason,
    });
    continue;
  }
  const { mode, binding } = selection;
  if (selection.warning) console.warn(`${shotId}: ${selection.warning}`);

  // 节点类型按“这一镜实际要连的数量”检查，而不是按“声明了字段”检查：
  // 没有首帧但有补充图、没有上一镜但有更早片段，都不该被误判成缺节点。
  if (isRef2va) {
    if (ref2vaImages.used > 0 && !IMAGE_TYPE) {
      console.error(`${shotId}: 需要接 ${ref2vaImages.used} 张图片参考，但画布没有“图片”节点类型。`);
      results.push({
        shot_id: shotId,
        status: "failed",
        reason: "画布缺少图片节点类型",
      });
      continue;
    }
    if (ref2vaVideos.used > 0 && !VIDEO_NODE_TYPE) {
      console.error(`${shotId}: 需要接 ${ref2vaVideos.used} 段视频参考，但画布没有“视频”节点类型。`);
      results.push({
        shot_id: shotId,
        status: "failed",
        reason: "画布缺少视频节点类型",
      });
      continue;
    }
    if (ref2vaAudios.used > 0 && !AUDIO_NODE_TYPE) {
      console.error(`${shotId}: 需要接 ${ref2vaAudios.used} 段音频参考，但画布没有“音频”节点类型。`);
      results.push({
        shot_id: shotId,
        status: "failed",
        reason: "画布缺少音频节点类型",
      });
      continue;
    }
  }

  // 结束帧节点必须在模型能力确认后再建：模型只支持单帧时，
  // 建了不连会留下孤儿节点，审计也会误以为双帧已生效。
  if (!isRef2va && fl2vaFramePlan?.useEnd && endFrame) {
    endImageNodeId = await ensureNode(IMAGE_TYPE, `${shotId} · 结束帧`, {
      x: baseX,
      y: baseY + 230,
    });
    await setImageNode(endImageNodeId, endFrame.absolute, endFrame.relative);
    console.log(`${shotId}: 模型支持双帧，已接入首帧+结束帧。`);
  }

  let ref2vaImageNodes = [];
  let ref2vaVideoNodes = [];
  let ref2vaAudioNodes = [];
  if (isRef2va) {
    if (ref2vaImages?.references?.length && !(deferredFrame && !tailSource)) {
      for (const [index, reference] of ref2vaImages.references.entries()) {
        const shared = sharedReferenceLabel(project, reference.id, reference.rel, reference.kind || "frame");
        const nodeId = await ensureSharedReferenceNode(IMAGE_TYPE, shared, {
          x: Math.max(0, baseX - 420),
          y: baseY + index * 230,
        });
        const mirror = mirrorFrameReference(reference);
        await client.call(
          "nodeTools",
          {
            nodeId,
            name: "node:setImage",
            args: { path: mirror.rel, mimeType: mimeForImage(mirror.abs) },
          },
          canvasTarget,
        );
        ref2vaImageNodes.push({ node_id: nodeId, kind: reference.kind, id: reference.id, file: reference.rel });
      }
    }
    for (const [index, video] of (ref2vaVideos?.references || []).entries()) {
      const nodeId = await ensureMediaReferenceNode(
        VIDEO_NODE_TYPE,
        "video",
        video,
        { x: baseX, y: baseY + 460 + index * 250 },
      );
      ref2vaVideoNodes.push({ node_id: nodeId, from: video.fromShotId, file: video.rel, use: video.use });
    }
    for (const [index, audio] of (ref2vaAudios?.references || []).entries()) {
      const nodeId = await ensureMediaReferenceNode(
        AUDIO_NODE_TYPE,
        "audio",
        audio,
        { x: baseX, y: baseY + 690 + index * 200 },
      );
      ref2vaAudioNodes.push({ node_id: nodeId, file: audio.rel, use: audio.use });
    }
  }

  // 有 --handle 时多要一点：模型首尾各一段不稳的画面留给剪辑跳掉，
  // 切点才落在稳定帧上。没有余量时保持旧行为。
  const baseWanted = Number(shot.gen_duration || shot.duration || 4);
  // 同 prepare_video_tasks：余量是下限，取 max 而不是相加，
  // 否则分镜写死 gen_duration 就白加了。
  const wanted =
    handleSec > 0
      ? Math.max(baseWanted, Number(shot.duration || 0) + handleSec * 2)
      : baseWanted;
  const picked = pickDuration(model, wanted);
  if (picked.duration < Number(shot.duration)) {
    console.warn(
      `${shotId}: 模型时长档位 ${picked.duration}s 短于镜头 ${shot.duration}s，成片会克隆尾帧补齐。`,
    );
  }
  // 余量在前后之间均分：模型档位不够时，宁可两边都少留，也不要吃光片尾。
  const room = Math.max(0, picked.duration - Number(shot.duration || 0));
  const handleIn = tailRequested || outputUsage.videoUse === "continuation" ? 0 : Math.min(handleSec, room / 2);
  if (handleSec > 0 && picked.duration < Number(shot.duration || 0) + handleSec * 2) {
    console.warn(
      `${shotId}: 模型最高只能给 ${picked.duration}s，余量不足前后各 ${handleSec}s；片尾仍可能落在收尾不稳帧上。`,
    );
  }

  // 连线顺序决定首帧/尾帧分配：先首帧、再结束帧。重跑先删旧图片边，避免叠边；
  await clearVideoReferenceEdges(client, canvasTarget, videoNodeId, { requireComplete: hasSharedMediaReferences });
  const connections = [];
  const seenConnections = new Set();
  const addConnection = (connection) => {
    const key = `${connection.source}|${connection.sourceHandle}|${connection.target}|${connection.targetHandle}`;
    if (seenConnections.has(key)) return;
    seenConnections.add(key);
    connections.push(connection);
  };
  if (isRef2va) {
    // Ref2VA：图按预算顺序接，再视频，再音频；同类内部顺序即提示词 Picture/Video/Audio 编号。
    for (const item of ref2vaImageNodes) {
      addConnection({
        source: item.node_id,
        sourceHandle: "image",
        target: videoNodeId,
        targetHandle: "in",
      });
    }
    for (const item of ref2vaVideoNodes) {
      addConnection({
        source: item.node_id,
        sourceHandle: "video",
        target: videoNodeId,
        targetHandle: "in",
      });
    }
    for (const item of ref2vaAudioNodes) {
      addConnection({
        source: item.node_id,
        sourceHandle: "audio",
        target: videoNodeId,
        targetHandle: "in",
      });
    }
  } else if (imageNodeId) {
    addConnection({
      source: imageNodeId,
      sourceHandle: "image",
      target: videoNodeId,
      targetHandle: "in",
    });
    if (endImageNodeId) {
      addConnection({
        source: endImageNodeId,
        sourceHandle: "image",
        target: videoNodeId,
        targetHandle: "in",
      });
    }
  }
  if (connections.length) {
    await client.call("connectNodes", { connections }, canvasTarget);
  }
  if (
    isRef2va &&
    (ref2vaAudios?.references || []).some(
      (audio) => audio.requested_use === "lipsync",
    )
  ) {
    console.warn(
      `${shotId}: 该镜请求 lipsync，但模型 ${model.modelId} 未验证唇形驱动；已按 timbre 接入音频，提示词不会承诺严格口型。`,
    );
  }
  // 建完新节点后再删本轮没用到的旧引用，避免先删后建失败时画布彻底空掉。
  await cleanupStaleReferenceNodes(shotId, [
    imageNodeId,
    endImageNodeId,
    ...ref2vaImageNodes.map((item) => item.node_id),
    ...ref2vaVideoNodes.map((item) => item.node_id),
    ...ref2vaAudioNodes.map((item) => item.node_id),
  ]);

  // 口型模式必须先于节点配置判定：generateAudio 不能只看“模型支持不支持”，
  // 还要看这一镜是否显式选用原生对白。否则后期配音镜头会被模型自编的
  // 声轨覆盖，口型与最终音轨仍然对不上。
  const spokenLines = dialogueIds.map((id) => lines.get(id)).filter(Boolean);
  const lipSync = resolveLipSync({
    shot,
    spokenLines,
    voiceManifest,
    nativeAudio: nativeAudioOf(model),
    audioReferences: isRef2va ? ref2vaAudios?.references || [] : [],
    lipSyncCapability: lipSyncCapabilityOf(model),
    rules: storyboardRules,
  });
  const nativeAudio = lipSync.lip_mode === "native";
  const clip_fingerprint = clipFingerprint({
    shot,
    video_route: shotVideoRoute,
    provider: model.providerId,
    model_id: model.modelId,
    tail_frame_from: tailRequested ? previousShot.shot_id : null,
    reference_video_from: ref2vaRequested ? previousShot.shot_id : null,
    audio_reference_files: isRef2va
      ? (ref2vaAudios?.references || []).map((audio) => audio.rel)
      : [],
    lip_mode: lipSync.lip_mode,
    prompt_adapter: modelPromptProfile(model, { route: shotVideoRoute }).token,
    prompt_language: languageState.mode,
    generation_resolution: resolutionWanted,
  });
  await client.call(
    "nodeTools",
    {
      nodeId: videoNodeId,
      name: "node:setConfig",
      args: {
        ...(!model.external_source
          ? {
              providerId: model.providerId,
              modelId: model.modelId,
            }
          : {}),
        // 外部网页模型的参考组合由网页端自行选择；Toonflow 节点只保留
        // 一个内置模型认识的参考模式，避免把网页端组合数组直接写进节点。
        mode: model.external_source
          ? `imageReference:${Math.max(1, ref2vaImages.used || 1)}`
          : mode,
        duration: picked.duration,
        // 外部网页模型的生成档位由网页端决定；Toonflow 节点仍绑在默认内置模型上，
        // 写入 768P 会被内置模型按“当前时长不支持该分辨率”拒绝。
        ...(!model.external_source ? { resolution: picked.resolution } : {}),
        ratio,
        generateAudio: nativeAudio,
      },
    },
    canvasTarget,
  );

  const referenceManifest = buildReferenceManifest({
    images: isRef2va ? ref2vaImages.references : [startFrame, endFrame].filter(Boolean).map((reference, index) => ({
      ...reference,
      rel: reference.relative,
      kind: index === 0 ? "frame" : "end-frame",
      id: index === 0 ? shotId : `${shotId}_end`,
      name: index === 0 ? "起始帧" : "结束帧",
      instruction: index === 0 ? "保持起始人物、服装、姿势、构图、光线与场景状态" : "作为本镜结尾的落幅锚点",
    })),
    videos: isRef2va ? ref2vaVideos.references : [],
    audios: isRef2va ? ref2vaAudios.references : [],
    labels: promptProfile.reference_labels,
  });
  for (const entry of referenceManifest.entries) {
    const pool = entry.media === "image" ? ref2vaImageNodes : entry.media === "video" ? ref2vaVideoNodes : ref2vaAudioNodes;
    const index = referenceManifest.entries.filter((item) => item.media === entry.media).indexOf(entry);
    entry.node_id = pool[index]?.node_id || null;
  }
  const renderedPrompt = promptProfile.renderer
    ? buildDedicatedPrompt(promptProfile, {
        language: languageState.mode,
        shot: { ...shot, ratio },
        manifest: referenceManifest,
        subjectText: (shot.characters || []).map(characterOf).filter(Boolean).join("。"),
        sceneText: shot.scene_id ? locationOf(shot.scene_id) : "",
        propText: (shot.props || []).map(propOf).filter(Boolean).join("；"),
        dialogue: spokenLines
          .map((line) => `${line.character || "角色"}：${line.text}`)
          .join("；"),
        spokenLines,
        scriptLines: lines,
        voiceManifest,
        handleIn,
        textStrategy,
        startState: shot.start_state,
        action: shot.action,
        midState: shot.mid_state,
        cameraMove: shot.camera_move,
        endState: shot.end_state,
        directing: shot.directing,
        mustHit: shot.must_hit,
        actionBeats: shot.action_beats,
        styleText: STYLE,
        styleNote: STYLE_NOTE,
        styleNegative: STYLE_NEGATIVE,
        hints: storyboardPromptHints(storyboardRules, shot, { language: "zh" }),
        hintsEn: storyboardPromptHints(storyboardRules, shot, { language: "en" }),
        printedText: shot.printed_text || "",
        textStrategyPrompt: textStrategyPromptLine(textStrategy, {
          printedText: shot.printed_text || "",
          planned: shot.in_image_text || "",
        }),
        textStrategyPromptEn: textStrategyPromptLine(textStrategy, {
          printedText: shot.printed_text || "",
          planned: shot.in_image_text || "",
          language: "en",
        }),
        lipSync,
        soundDesign: String(shot.directing?.sound || "").trim(),
        ...(isFl2va
          ? {
              startFrame: startFrame ? { id: shotId } : null,
              endFrame: endFrame ? { id: `${shotId}_end` } : null,
              duration: picked.duration,
            }
          : {}),
      })
    : null;
  const builtPrompt = adaptShotPrompt(
    renderedPrompt
      ? {
          profile: promptProfile,
          shot: { ...shot, ratio },
          manifest: referenceManifest,
          renderedPrompt,
          language: languageState.mode,
          submit: languageState.submit,
        }
      : {
          profile: promptProfile,
          shot: { ...shot, ratio },
          manifest: referenceManifest,
          contentLines: isRef2va
            ? [promptStyleContent(shot, { hasFrame: Boolean(startFrame), hasEndFrame: Boolean(endFrame), lipSync })]
            : [buildPrompt(shot, Boolean(startFrame), {
                tailFrame: Boolean(tailSource),
                endFrame: Boolean(endFrame),
                lipSync,
              }).prompt],
          language: languageState.mode,
          submit: languageState.submit,
        },
  );
  const pendingTail = !allowPaid && model.external_source && outputUsage.use && !tailSource;
  const planned = pendingTail && isRef2va ? taskMap.get(shotId) : null;
  if (pendingTail && isRef2va && (!planned?.reference_manifest || !planned.prompt || planned.planned_fingerprint?.digest !== clip_fingerprint.digest)) {
    throw new Error(`${shotId} 缺少匹配的接力计划，先重建视频任务。`);
  }
  const prompt = planned ? planned.prompt : submittedPromptOf(builtPrompt, languageState.submit);
  const promptReference = planned ? planned.prompt_reference : referencePromptOf(builtPrompt, languageState.submit);
  // 提交提示词落盘：授权、复审和复现都绑定同一份文本，不能只存在节点里。
  const promptFileRel = `06_video/prompts/${shotId}.txt`;
  const promptFileAbs = path.resolve(project, promptFileRel);
  ensureDir(path.dirname(promptFileAbs));
  fs.writeFileSync(promptFileAbs, `${prompt}\n`, "utf8");
  if (repairAuthorizationId) {
    try {
      preflightGenerationAuthorization(project, {
        authorizationId: repairAuthorizationId,
        shotId,
        prompt,
      });
    } catch (error) {
      console.error(`${shotId}: 生成授权预检失败：${error.message}`);
      results.push({
        shot_id: shotId,
        status: "blocked",
        reason_code: "repair_authorization_invalid",
        error: error.message,
      });
      continue;
    }
  }
  await client.call(
    "nodeTools",
    { nodeId: videoNodeId, name: "node:setPrompt", args: { prompt } },
    canvasTarget,
  );

  const record = {
    shot_id: shotId,
    video_route: shotVideoRoute,
    route_reason: routeInfo.reason,
    execution: routeTask("video", shotVideoRoute),
    frame_file: startFrame ? startFrame.relative.replaceAll("\\", "/") : null,
    frame_ready: Boolean(startFrame),
    ...(keyframeGap ? { keyframe_gap: keyframeGap } : {}),
    node_id: videoNodeId,
    image_node_id: imageNodeId,
    end_image_node_id: endImageNodeId,
    end_frame_file: endFrame ? endFrame.relative : null,
    provider: model.providerId,
    model_id: model.modelId,
    mode,
    frame_binding: binding,
    segment_link_mode: segmentLinkMode,
    start_frame_source: startFrame?.source || null,
    planned_frame_file: frameRel.replaceAll("\\", "/"),
    ...(episode && hasFrameFile ? { source_frame_sha256: hashFile(frameAbs) } : {}),
    tail_frame_from: tailRequested ? previousShot.shot_id : null,
    upstream_sha256: upstreamSha256,
    planned_fingerprint: clip_fingerprint,
    previous_output_reason: outputUsage.reason,
    tail_frame_file: tailRequested ? tailSource?.tailRel || null : null,
    ...(deferredFrame && tailSource ? { tail_frame_sha256: hashFile(tailSource.tailAbs) } : {}),
    tail_frame_time: tailRequested ? tailSource?.tailTime ?? null : null,
    tail_status: tailStatus,
    reference_video_from: ref2vaRequested ? previousShot.shot_id : null,
    reference_video_file: ref2vaRequested ? tailSource?.tailRel || null : null,
    reference_video_node_id: ref2vaVideoNodes[0]?.node_id || null,
    reference_video_nodes: ref2vaVideoNodes,
    reference_video_time: ref2vaRequested ? tailSource?.tailTime ?? null : null,
    reference_video_use: outputUsage.videoUse || null,
    audio_reference_file: isRef2va && audioRef ? audioRef.rel : null,
    audio_reference_use: isRef2va && audioRef ? audioRef.use : null,
    audio_reference_files: isRef2va
      ? ref2vaAudios.references.map((audio) => audio.rel)
      : [],
    audio_reference_uses: isRef2va
      ? ref2vaAudios.references.map((audio) => audio.use)
      : [],
    audio_reference_node_id: ref2vaAudioNodes[0]?.node_id || null,
    audio_reference_nodes: ref2vaAudioNodes,
    lip_sync: lipSync,
    // 配置阶段还没生成新片段时，保留原片段的指纹；只有真正换片才更新。
    clip_fingerprint: taskMap.get(shotId)?.clip_fingerprint || null,
    ...(taskMap.get(shotId)?.clip_stale
      ? {
          clip_stale: true,
          clip_stale_reason: taskMap.get(shotId)?.clip_stale_reason || null,
        }
      : {}),
    image_reference_files: isRef2va
      ? ref2vaImages.references.map((reference) => reference.rel)
      : [],
    reference_video_files: isRef2va
      ? ref2vaVideos.references.map((video) => video.rel)
      : [],
    image_reference_nodes: ref2vaImageNodes,
    frame_slots: isRef2va
      ? null
      : {
          requested: Boolean(startFrame) || Boolean(endFrameFound),
          start_frame: Boolean(startFrame),
          end_frame: Boolean(endFrame),
          end_frame_dropped: Boolean(fl2vaFramePlan?.droppedEndFrame),
          reason: fl2vaFramePlan?.droppedEndFrame
            ? fl2vaFramePlan.warning
            : null,
        },
    reference_budget: isRef2va
      ? {
          image: referenceBudgetRecord(ref2vaImageBudget),
          video: referenceBudgetRecord(ref2vaVideoBudget, {
            reason: "没有同场景、已生成的参考尾段；或模型未声明 videoReference",
          }),
          audio: referenceBudgetRecord(ref2vaAudioBudget, {
            reason: "分镜未声明 audio_reference；或模型未声明 audioReference",
          }),
        }
      : null,
    tail_frame_from_declared:
      isFl2va && shot.link?.anchor === "tail-frame"
        ? previousShot?.shot_id || null
        : null,
    duration: Number(shot.duration || 0),
    gen_duration: picked.duration,
    handle_in: Number(handleIn.toFixed(3)),
    resolution: picked.resolution,
    ratio,
    prompt_version: "v03",
    prompt_adapter: promptProfile.token,
    prompt_adapter_version: promptProfile.version,
    prompt_language: promptLanguageRecord(languageState, {
      chars: [...prompt].length,
      referenceChars: promptReference ? [...promptReference].length : null,
    }),
    reference_manifest: referenceManifest,
    prompt,
    prompt_file: promptFileRel,
    ...(promptReference ? { prompt_reference: promptReference } : {}),
    status: "configured",
    task_id: null,
    attempt_no: Number(taskMap.get(shotId)?.attempt_no || 0),
    takes: taskMap.get(shotId)?.takes || [],
    selected_take: taskMap.get(shotId)?.selected_take || null,
    output_file: null,
    actual_cost: null,
    repair_authorization_id:
      repairAuthorizationId || taskMap.get(shotId)?.repair_authorization_id || null,
  };

  if (!allowPaid) {
    if (pendingTail) {
      if (planned) {
        record.reference_manifest = planned.reference_manifest;
        record.prompt_language = planned.prompt_language;
        record.image_reference_files = planned.reference_manifest.entries.filter((entry) => entry.media === "image").map((entry) => entry.file);
      } else {
        const first = record.reference_manifest.entries.find((entry) => entry.kind === "frame");
        if (!first) throw new Error(`${shotId} 缺少接力首帧槽位。`);
        first.file = `05_assets/frames/${previousShot.shot_id}_tail.png`;
        first.node_id = null;
      }
      record.pending_tail = { seconds: ref2vaRequested ? ref2vaTailSeconds : null };
    }
    console.log(`${shotId}: 配置就绪（${mode} / ${picked.duration}s / ${picked.resolution} / ${ratio}）`);
    results.push(record);
    taskMap.set(shotId, record);
    continue;
  }

  if (generated >= maxShots) {
    console.warn(`${shotId}: 已达 --max-shots ${maxShots} 上限，停止发起新生成。`);
    results.push({ ...record, status: "deferred", reason: "达到本次生成上限" });
    taskMap.set(shotId, results.at(-1));
    continue;
  }

  generated += 1;

  let before = null;
  let statusQueryFailed = false;
  try {
    before = await client.call(
      "nodeTools",
      { nodeId: videoNodeId, name: "node:getGenerationStatus", args: {} },
      canvasTarget,
    );
  } catch (error) {
    statusQueryFailed = true;
    console.warn(`${shotId}: 无法确认画布现有任务状态：${error.message}`);
  }
  const beforeState = String(before?.task?.state || before?.status || "").toLowerCase();
  const submissionDecision = generationSubmissionDecision(before, { queryFailed: statusQueryFailed });
  const priorSucceeded = ["succeeded", "success", "completed", "complete"].includes(beforeState);
  // --force 只允许覆盖“旧任务已成功且本地成片仍在”的明确状态；状态未知或查询失败一律不提交。
  const forceOverridesSucceeded = force && priorSucceeded && fs.existsSync(outputAbs);
  if (submissionDecision.action !== "submit" && !forceOverridesSucceeded) {
    const outputMissing = priorSucceeded && !fs.existsSync(outputAbs);
    record.status = outputMissing
      ? "recovery_pending"
      : submissionDecision.action === "wait"
        ? "generating"
        : "blocked";
    record.reason_code = outputMissing
      ? "remote_succeeded_output_missing"
      : submissionDecision.action === "wait"
        ? "generation_in_flight"
        : "generation_state_unknown";
    record.error = outputMissing
      ? "画布节点显示已成功，但本地没有视频；先运行 reconcile_generations.mjs --recover，不能重提。"
      : `${submissionDecision.reason}；为避免重复生成，本次不重新提交。请先在 Toonflow 对账并恢复结果。`;
    console.warn(`${shotId}: ${record.error}`);
    results.push(record);
    taskMap.set(shotId, record);
    continue;
  }
  if (submissionDecision.cancelFirst) {
    console.warn(`${shotId}: 检测到上次任务状态 interrupted，先放弃旧任务再重生成。`);
    await client.call(
      "nodeTools",
      { nodeId: videoNodeId, name: "node:cancelGeneration", args: {} },
      canvasTarget,
    );
  }

  while (videoJobs.size >= videoConcurrency) await waitVideoJobs();

  let journalEntry = null;
  try {
    authorization.reserve(shotId, `${model.providerId}/${model.modelId}`);
    journalEntry = beginGeneration(project, {
      shotId,
      stage: "video",
      nodeId: videoNodeId,
      provider: model.providerId,
      modelId: model.modelId,
      mode,
      prompt,
      request: {
        prompt_sha256: crypto.createHash("sha256").update(prompt, "utf8").digest("hex"),
        clip_fingerprint,
        model: `${model.providerId}/${model.modelId}`,
        resolution: picked.resolution,
        duration: picked.duration,
      },
      maxAttempts: maxAttemptsOf(config),
    });
  } catch (error) {
    record.status = "blocked";
    record.reason_code = error.code === 4 ? "retry_budget_exhausted" : "generation_reconcile_required";
    record.error = error.message;
    console.error(`${shotId}: ${error.message}`);
    results.push(record);
    taskMap.set(shotId, record);
    continue;
  }
  record.attempt_no = journalEntry.attempt_no;
  record.journal_id = journalEntry.journal_id;
  record.idempotency_key = journalEntry.idempotency_key;

  if (repairAuthorizationId) {
    try {
      consumeGenerationAuthorization(project, {
        authorizationId: repairAuthorizationId,
        by: repairExecutor,
        provider: "toonflow",
        nodeId: videoNodeId,
      });
    } catch (error) {
      updateGeneration(project, journalEntry.journal_id, {
        status: "confirmed_absent",
        reason_code: "authorization_consume_failed",
        error: error.message,
        note: "授权消费失败，未调用生成接口",
      });
      record.status = "blocked";
      record.reason_code = "authorization_consume_failed";
      record.error = error.message;
      console.error(`${shotId}: ${error.message}`);
      results.push(record);
      taskMap.set(shotId, record);
      continue;
    }
  }

  console.log(`${shotId}: 发起生成（第 ${record.attempt_no} 次）…`);
  let submitResponse = null;
  try {
    submitResponse = await client.call(
      "nodeTools",
      { nodeId: videoNodeId, name: "node:generateVideo", args: {} },
      canvasTarget,
    );
  } catch (error) {
    if (isConcurrencyRejection(error)) {
      videoConcurrency = 1;
      updateGeneration(project, journalEntry.journal_id, {
        status: "confirmed_absent",
        reason_code: "channel_concurrency_rejected",
        error: error.message,
        note: "渠道明确拒绝并发提交；本次不自动重提，后续任务退回串行。",
      });
      record.status = "failed";
      record.reason_code = "channel_concurrency_rejected";
      record.error = `渠道拒绝并发提交；已将后续并发降为 1。本镜未自动重提：${error.message}`;
    } else {
      markSubmissionUnknown(project, journalEntry.journal_id, error);
      record.status = "unknown";
      record.reason_code = "submit_unknown";
      record.error = `提交未得到明确回执：${error.message}；已记 unknown，先对账，不要重提。`;
    }
    console.error(`${shotId}: ${record.error}`);
    results.push(record);
    taskMap.set(shotId, record);
    continue;
  }
  const submittedTaskId =
    submitResponse?.task?.taskId ||
    submitResponse?.task?.id ||
    submitResponse?.taskId ||
    submitResponse?.task_id ||
    null;
  markSubmissionAccepted(project, journalEntry.journal_id, {
    providerTaskId: submittedTaskId,
    status: "accepted",
    note: "node:generateVideo 已返回",
  });
  if (repairAuthorizationId && submittedTaskId) {
    acknowledgeGenerationAuthorization(project, {
      authorizationId: repairAuthorizationId,
      providerTaskId: submittedTaskId,
    });
  }
  record.status = "generating";

  const videoJob = (async () => {
  const deadline = Date.now() + timeoutSec * 1000;
  let final = null;
  let lastJournalState = null;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const status = await client
      .call("nodeTools", { nodeId: videoNodeId, name: "node:getGenerationStatus", args: {} }, canvasTarget)
      .catch(() => null);
    if (!status) continue;
    const state = String(status?.task?.state || status.status || "").toLowerCase();
    if (["running", "processing", "generating"].includes(state) && lastJournalState !== "running") {
      updateGeneration(project, journalEntry.journal_id, { status: "running", note: "轮询到 running" });
      lastJournalState = "running";
    }
    if (status.status === "succeeded" || state === "succeeded" || state === "completed") {
      final = status;
      break;
    }
    if (status.status === "failed" || state === "failed") {
      updateGeneration(project, journalEntry.journal_id, {
        status: "failed",
        error: status.error || "生成失败",
        provider_task_id: status?.task?.taskId || journalEntry.provider_task_id || null,
        note: "远端明确失败",
      });
      record.status = "failed";
      record.error = status.error || "生成失败";
      break;
    }
  }

  if (final) {
    const url = final.outputs?.video?.value?.url;
    let sourceAbs = null;
    if (url) {
      const candidate = path.resolve(workspace, url);
      if (candidate.startsWith(`${workspace}${path.sep}`) && fs.existsSync(candidate)) sourceAbs = candidate;
    }
    if (!sourceAbs) {
      const dir = path.join(workspace, "assets", videoNodeId);
      const candidate = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((name) => name.endsWith(".mp4")).sort().at(-1)
        : null;
      if (candidate) sourceAbs = path.join(dir, candidate);
    }
    if (sourceAbs) {
      // 候选 take 先归档，再覆盖 clips；重生成不会丢掉上一版。
      const take = archiveTake({
        project,
        shotId,
        sourceAbs,
        meta: {
          provider: model.providerId,
          model_id: model.modelId,
          prompt_version: "v03",
          mode,
          attempt: record.attempt_no,
          gen_duration: picked.duration,
          journal_id: journalEntry.journal_id,
        },
      });
      record.takes = [...(record.takes || []), take];
      record.selected_take = take.take_id;
      fs.copyFileSync(sourceAbs, outputAbs);
      record.clip_sha256 = crypto.createHash("sha256").update(fs.readFileSync(outputAbs)).digest("hex");
      record.clip_fingerprint = clip_fingerprint;
      delete record.clip_stale;
      delete record.clip_stale_reason;
      updateGeneration(project, journalEntry.journal_id, {
        status: "succeeded",
        provider_task_id: final?.task?.taskId || journalEntry.provider_task_id || null,
        output_file: outputRel,
        output_sha256: record.clip_sha256,
        note: "视频已归档到 clips 与 takes",
      });
      record.task_id = final.task?.taskId || null;
      if (repairAuthorizationId && final.task?.taskId) {
        acknowledgeGenerationAuthorization(project, {
          authorizationId: repairAuthorizationId,
          providerTaskId: final.task.taskId,
        });
      }
      record.status = "success";
      record.output_file = outputRel;
      record.cost_note = model.supportsPrice
        ? "供应商支持价格查询，实际扣费以 Toonflow 账单为准"
        : "供应商未提供价格接口，实际扣费以账单为准";
    } else {
      updateGeneration(project, journalEntry.journal_id, {
        status: "recovery_pending",
        provider_task_id: final?.task?.taskId || journalEntry.provider_task_id || null,
        reason_code: "remote_succeeded_output_missing",
        error: "远端已成功，但本地找不到视频；禁止重提，先对账/恢复。",
        note: "远端成功但输出缺失",
      });
      record.status = "recovery_pending";
      record.error = "远端已成功但未找到视频文件；运行 reconcile_generations.mjs --recover。";
    }
  } else if (record.status !== "failed") {
    updateGeneration(project, journalEntry.journal_id, {
      status: "unknown",
      reason_code: "poll_timeout",
      error: `等待 ${timeoutSec}s 未确认终态`,
      note: "超时未确认；禁止自动重提，先对账",
    });
    record.status = "unknown";
    record.reason_code = "poll_timeout";
    record.error = `等待 ${timeoutSec}s 未确认终态；已记 unknown，先运行 reconcile_generations.mjs。`;
  }

  console.log(`${shotId}: ${record.status}${record.output_file ? ` → ${record.output_file}` : ""}`);
  results.push(record);
  taskMap.set(shotId, record);
  })();
  const settledVideoJob = videoJob
    .catch((error) => {
      updateGeneration(project, journalEntry.journal_id, {
        status: "unknown",
        reason_code: "video_job_error",
        error: error.message,
        note: "后台状态核对或归档异常；禁止自动重提，先对账",
      });
      record.status = "unknown";
      record.reason_code = "video_job_error";
      record.error = `后台任务处理异常：${error.message}；先运行 reconcile_generations.mjs。`;
      console.error(`${shotId}: ${record.error}`);
      results.push(record);
      taskMap.set(shotId, record);
    })
    .finally(() => videoJobs.delete(shotId));
  videoJobs.set(shotId, settledVideoJob);
}

while (videoJobs.size) await waitVideoJobs();
const resultOrder = new Map(selected.map((shot, index) => [shot.shot_id, index]));
results.sort((left, right) => (resultOrder.get(left.shot_id) ?? 0) - (resultOrder.get(right.shot_id) ?? 0));

const ledgerTotalAfter = taskMap.size;
const usedRouteModels = [...routeModels.entries()].map(([route, item]) => ({
  route,
  provider: item.providerId,
  model_id: item.modelId,
  spec: `${item.providerId}/${item.modelId}`,
}));
const payload = {
  provider: usedRouteModels.length === 1 ? usedRouteModels[0].provider : null,
  model_id: usedRouteModels.length === 1 ? usedRouteModels[0].model_id : null,
  video_models: {
    fl2va:
      usedRouteModels.find((item) => item.route === "fl2va")?.spec ||
      videoModelSpecs.fl2va ||
      null,
    ref2va:
      usedRouteModels.find((item) => item.route === "ref2va")?.spec ||
      videoModelSpecs.ref2va ||
      null,
  },
  used_video_routes: usedRouteModels.map((item) => item.route),
  workspace,
  canvas: canvasName,
  canvas_id: canvasId,
  segment_link_mode: segmentLinkMode,
  generated_at: new Date().toISOString(),
  paid: allowPaid,
  ledger_scope: ledgerScope,
  ledger_total_before: ledgerTotalBefore,
  ledger_total_after: ledgerTotalAfter,
  note: allowPaid
    ? "本次允许付费生成；task_id、输出路径与失败原因已回填。"
    : "只准备任务与节点，未调用生成 API。确认后加 --allow-paid 重跑。",
  tasks: [...taskMap.values()],
};
const ledgerShrank =
  ledgerScope === "subset" && ledgerTotalAfter < ledgerTotalBefore;
if (ledgerShrank) {
  console.error(
    `拒绝落盘：子集运行后台账从 ${ledgerTotalBefore} 条降到 ${ledgerTotalAfter} 条。\n` +
      "video-tasks.json 保持原样。请检查是否误删了台账记录，再重跑。",
  );
  process.exitCode = 4;
} else if (ledgerScope === "all" || ledgerScope === "subset") {
  ensureDir(path.dirname(tasksFile));
  fs.writeFileSync(tasksFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

if (allowPaid && args["budget-note"]) {
  const updated = { ...config, budget: { ...budget, note: String(args["budget-note"]) } };
  fs.writeFileSync(projectFile, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
}

const ok = results.filter((item) => item.status === "success").length;
const ready = results.filter(
  (item) =>
    !item.status ||
    ["configured", "frame-configured", "frame-ready"].includes(item.status),
).length;
const missing = results.filter((item) => item.status === "frame-missing").length;
const bad = results.filter((item) => ["failed", "timeout"].includes(item.status)).length;
const blocked = results.filter((item) => item.status === "blocked").length;
console.log(`\n=== Toonflow 桥接 ===`);
console.log(`任务清单：${tasksFile}`);
console.log(
  `成功 ${ok} / 待生成 ${ready} / 缺首帧 ${missing} / 参考不足阻断 ${blocked} / 失败 ${bad} / 运行模式 ${
    allowPaid ? "已授权生成" : "仅配置"
  }`,
);
if (blocked > 0) {
  const referenceBlocked = results.filter(
    (item) => item.status === "blocked" && item.reason === "参考图不完整",
  ).length;
  const tailBlocked = results.filter(
    (item) =>
      item.status === "blocked" &&
      String(item.reason || "").includes("尾帧"),
  ).length;
  if (referenceBlocked > 0) {
    console.log(
      "参考不足的镜头未生成。先补 master：node scripts/gen_assets.mjs --project <项目> --type master",
    );
  }
  if (tailBlocked > 0) {
    console.log(
      "尾帧续接的镜头未生成。先按分镜顺序生成上一镜，再重跑本镜；不要跳过顺序直接生成。",
    );
  }
  process.exitCode = 2;
}

// 失败镜头不能只写进 JSON 就返回 0：调用方会以为成功并继续后面阶段。
// 把每条真实原因打到终端，并用非零退出码停下。
if (bad > 0) {
  console.log("\n失败镜头：");
  for (const item of results.filter((item) => ["failed", "timeout"].includes(item.status))) {
    console.log(`  - ${item.shot_id}：${item.error || item.reason || "未知错误"}`);
  }
  process.exitCode = 3;
}

if (ledgerScope === "frames-only") {
  const frameTasksFile = path.join(project, "05_assets/frame-tasks.json");
  const previousFrameTasks = readJson(frameTasksFile, {})?.tasks;
  const mergedFrameTasks = new Map(
    (Array.isArray(previousFrameTasks) ? previousFrameTasks : [])
      .filter((task) => task?.shot_id)
      .map((task) => [task.shot_id, task]),
  );
  for (const result of results) {
    if (result?.shot_id) mergedFrameTasks.set(result.shot_id, result);
  }
  const shotOrder = new Map(shots.map((shot, index) => [shot.shot_id, index]));
  ensureDir(path.dirname(frameTasksFile));
  fs.writeFileSync(frameTasksFile, `${JSON.stringify({
    version: 1,
    generated_at: new Date().toISOString(),
    paid: allowPaid,
    tasks: [...mergedFrameTasks.values()].sort(
      (left, right) => (shotOrder.get(left.shot_id) ?? 0) - (shotOrder.get(right.shot_id) ?? 0),
    ),
  }, null, 2)}\n`, "utf8");
  console.log("台账：本次只处理首帧，video-tasks.json 未改动。");
} else if (ledgerScope === "subset") {
  console.log(
    `台账：本次处理 ${results.length} 个镜头；运行前 ${ledgerTotalBefore} 条，运行后 ${ledgerTotalAfter} 条。`,
  );
}

if (allowPaid && args.rebuild && ok > 0) {
  const autoFilm = path.join(path.dirname(fileURLToPath(import.meta.url)), "auto_film.mjs");
  const rendered = spawnSync(process.execPath, [autoFilm, "--project", project], {
    stdio: "inherit",
    windowsHide: true,
  });
  process.exit(rendered.status || 0);
}

console.log(
  allowPaid
    ? "下一步：node scripts/auto_film.mjs --project " + project
    : "确认后加 --allow-paid 重跑（会在 Toonflow 里真正生成并计费）。",
);
