#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import {
  normalizeStoryboardRules,
  segmentIndex,
  storyboardPromptHints,
} from "./lib/storyboard-rules.mjs";
import { composeNegative, findStyle } from "./lib/style-library.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { episodeScope } from "./lib/episode-scope.mjs";
import { taskRouter } from "./lib/task-plan.mjs";
import { hashFile } from "./lib/evidence.mjs";
import { resolveFrameReferences } from "./lib/frame-references.mjs";
import {
  collectVideoReferenceCandidates,
  fillReferenceBudget,
  supplementaryFrameReferences,
} from "./lib/reference-budget.mjs";
import { assertCanvasBoardFresh } from "./lib/canvas-board.mjs";
import { enforceDirectingGates } from "./lib/directing-gates.mjs";
import { clipFingerprint } from "./lib/clip-fingerprint.mjs";
import {
  channelConfirmed,
  channelGate,
  storyboardContractProblems,
  videoGenerationResolutionOf,
} from "./lib/channel-gate.mjs";
import { creationGateProblems } from "./lib/creation-gates.mjs";
import { buildRef2VAPrompt } from "./lib/ref2va-prompt.mjs";
import { textStrategyOf, textStrategyPromptLine } from "./lib/text-strategy.mjs";
import { resolveShotAudioReferences } from "./lib/audio-reference.mjs";
import {
  dialogueIdsOf,
  lipSyncCapabilityOf,
  nativeAudioOf,
  resolveLipSync,
  speechWindowOf,
} from "./lib/lip-sync.mjs";
import { directingPromptLines } from "./lib/directing-fields.mjs";
import { continuousShotPromptLine, mustHitPromptLine } from "./lib/shot-contract.mjs";
import {
  planFl2vaFrames,
  videoLink,
  resolveShotVideoRoute,
} from "./lib/video-modes.mjs";
import { aspectFromDimensions, outputSpecProblems, platformPrompt } from "./lib/output-spec.mjs";
import { adaptShotPrompt, buildDedicatedPrompt, buildReferenceManifest, modelDeclarationForTasks, modelPromptProfile, ref2vaDeclaration, referenceManifestForModel } from "./lib/model-prompt-adapter.mjs";
import {
  promptLanguagePolicy,
  promptLanguageRecord,
  referencePromptOf,
  resolvePromptLanguage,
  submittedPromptOf,
} from "./lib/prompt-language.mjs";
import { promptSpecProblemsForConfig } from "./lib/model-prompt-specs.mjs";

/**
 * 用法：node scripts/prepare_video_tasks.mjs --project <项目> [--provider x] [--model y] [--handle 秒]
 *
 * 只写任务清单，不调 API。--handle 指定生成时前后各留多少余量，
 * 写入 gen_duration 与 handle_in，供 build_timeline.mjs 跳片头。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/prepare_video_tasks.mjs --project <项目目录> [选项]

按当前分镜生成全量视频任务台账，不调用 API、不计费。
这是路线 A 的第一步；台账建立后才能用 toonflow_bridge.mjs --shots 做单镜试点。

  --board <相对路径>     分镜文件，默认 04_storyboard/storyboard.json
  --provider <id>        视频供应商，写入台账
  --model <modelId>      视频模型，写入台账
  --strict-prompt-specs  要求所选模型都有 verified 提示词规范；缺规范或 provisional 都阻断
  --handle <秒>          生成前后余量，默认 0；尾帧接力建议 1
  --out <相对路径>       输出文件，默认 06_video/video-tasks.json`);
  process.exit(0);
}
for (const flag of ["board", "provider", "model", "handle", "out"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
const scope = episodeScope(project, args.episode);
const boardFile = path.resolve(project, args.board || "04_storyboard/storyboard.json");

if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const board = readJson(boardFile, null);
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头。");
  process.exit(1);
}

const config = readJson(path.join(project, "00_producer/project.json"), {});
const videoGenerationResolution =
  videoGenerationResolutionOf(config) ||
  String(config.resolution || "").trim() ||
  null;
const specProblems = outputSpecProblems(config, board, { requireResolution: Object.hasOwn(config, "resolution") || ["user", "assumed"].includes(config.field_sources?.resolution) });
if (specProblems.length) {
  console.error(specProblems.join("\n"));
  process.exit(2);
}
const creation = creationGateProblems(project, config);
for (const item of creation.warnings) console.warn(`提示：${item}`);
if (creation.problems.length) {
  console.error(`创作层闸门未通过，不能建立视频台账：\n${creation.problems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const textStrategy = textStrategyOf(config, board);

// 台账决定每镜用哪个模型、多长、怎么接力。渠道没确认就建台账，
// 等于用猜的模型能力写死全片，后面改模型要整表重排。
const gate = channelGate(project);
if (!gate.confirmed) {
  console.error(
    `输出渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：建视频台账前必须先选定路线与模型。\n` +
      `  node scripts/plan_channels.mjs --project "${project}"`,
  );
  process.exit(2);
}
if (gate.route !== "A") {
  console.error(
    `当前路线是 ${gate.route || "未知"}，本脚本只用于路线 A（图生视频）。\n` +
      (gate.route === "B"
        ? "路线 B 是首帧运镜保底，不建视频台账；直接运行 render_film.mjs 用首帧做运镜。"
        : "路线 C 是实拍混剪，不建视频台账；把实拍素材放入分镜声明的 source/video 路径后直接渲染。"),
  );
  process.exit(2);
}
const promptSpec = promptSpecProblemsForConfig(config, {
  strict: Boolean(args["strict-prompt-specs"]),
});
for (const item of promptSpec.warnings) console.warn(`提示词规范：${item.message}`);
if (promptSpec.blocking.length) {
  console.error(
    `提示词规范闸门未通过，不能建立视频台账：\n${promptSpec.blocking
      .map((item) => `- ${item.message}`)
      .join("\n")}`,
  );
  process.exit(2);
}
const contractProblems = storyboardContractProblems(board, config, project);
if (contractProblems.length) {
  console.error(
    `分镜与渠道未对齐：\n${contractProblems.map((item) => `- ${item}`).join("\n")}\n` +
      "先按当前模型复审分镜，再跑 seal_storyboard.mjs 重新盖章。",
  );
  process.exit(2);
}
try {
  assertCanvasBoardFresh(project, { context: "建立视频台账" });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const directing = enforceDirectingGates(project, shots, {
  context: "建立视频台账",
});
for (const item of directing.warnings) console.warn(`提示：${item}`);
if (directing.problems.length) {
  console.error(
    `导演闸门未通过，不能建立视频台账：\n${directing.problems
      .map((item) => `- ${item}`)
      .join("\n")}`,
  );
  process.exit(2);
}
const bible = readJson(path.join(project, "03_direction/visual-bible.json"), {});
const assetManifest = readJson(
  path.join(project, "05_assets/asset-manifest.json"),
  {},
);
let storyboardRules;
try {
  storyboardRules = normalizeStoryboardRules(
    config.storyboard_rules || bible.storyboard_rules || {},
  );
} catch (error) {
  console.error(`storyboard_rules 无效：${error.message}`);
  process.exit(1);
}
const script = readJson(path.join(project, "02_script/script.json"), { lines: [] });
const lines = new Map(
  ((Array.isArray(script) ? script : script.lines) || [])
    .filter((line) => line?.line_id)
    .map((line) => [line.line_id, line]),
);
const voiceManifest = readJson(
  path.join(project, "05_audio/voice-manifest.json"),
  null,
);
const spokenLinesOf = (shot) =>
  dialogueIdsOf(shot)
    .map((id) => lines.get(id))
    .filter(Boolean);

// 已确认渠道优先：prepare 通常在建渠道后运行，没必要要求用户重复写
// provider/model；显式传参只能复述已确认配置。拆成台账里的两个字段，避免整条
// "yuyanAi/minimaxH3FirstLastFrame" 落到 model_id。
const confirmedChannel = channelConfirmed(config);
const confirmedVideoModel = confirmedChannel
  ? String(config.channels?.video_model || "") || null
  : null;
// 混排项目没有共享 video_model，模型按镜头路线分别取 fl2va / ref2va。
// 闸门必须把这一组都算进来，否则混排能靠 --model 静默换模型。
const confirmedRouteSpecs = confirmedChannel
  ? [
      config.channels?.video_model,
      config.channels?.video_model_fl2va,
      config.channels?.video_model_ref2va,
    ]
      .filter(Boolean)
      .map(String)
  : [];
// 台账只能按已确认渠道建：--model 换成别的模型会让 gen_duration 的上限失去依据。
if ((args.model || args.provider) && confirmedRouteSpecs.length) {
  const requested = args.provider
    ? `${String(args.provider)}/${String(args.model || "")}`
    : String(args.model);
  const allowed = args.provider
    ? confirmedRouteSpecs.includes(requested)
    : confirmedRouteSpecs.some(
        (spec) => spec === requested || spec.endsWith(`/${requested}`),
      );
  if (!allowed) {
    console.error(
      `--provider/--model "${requested}" 不是已确认渠道：${confirmedRouteSpecs.join("、")}。\n` +
        "换模型会改变单镜时长上限，必须重跑 plan_channels.mjs 并重新封印分镜。",
    );
    process.exit(2);
  }
}
const confirmedParts = confirmedVideoModel?.split("/") || [];
const provider = args.provider
  ? String(args.provider)
  : confirmedParts.length > 1
    ? confirmedParts[0]
    : null;
const model = args.model
  ? String(args.model)
  : confirmedParts.length > 1
    ? confirmedParts.slice(1).join("/")
    : confirmedVideoModel;
const segmentLinkMode = String(
  config.segment_link_mode || "parallel",
)
  .trim()
  .toLowerCase();

function splitSpec(spec, fallbackProvider = null) {
  const raw = String(spec || "").trim();
  if (!raw) return { provider: fallbackProvider, model_id: null, spec: null };
  const parts = raw.split("/");
  if (parts.length > 1) {
    return {
      provider: parts[0],
      model_id: parts.slice(1).join("/"),
      spec: raw,
    };
  }
  return { provider: fallbackProvider, model_id: raw, spec: raw };
}

const sharedRouteModel = splitSpec(
  args.model
    ? args.provider
      ? `${args.provider}/${args.model}`
      : String(args.model)
    : confirmedVideoModel,
  provider,
);
const channelRouteModels = {
  fl2va: splitSpec(
    config.channels?.video_model_fl2va || confirmedVideoModel,
    provider,
  ),
  ref2va: splitSpec(
    config.channels?.video_model_ref2va || confirmedVideoModel,
    provider,
  ),
};
function routeModelOf(route) {
  if (args.model || args.provider) return sharedRouteModel;
  return channelRouteModels[route] || sharedRouteModel;
}

// 渠道预检里存的是模型真实声明；台账必须按同一份声明判断 FL2VA 双帧能力，
// 否则台账写“结束帧已接”、画布却只连了首帧。找不到就返回 null（未知），
// 由调用方保留旧行为并在台账标记未核验。
const channelPlan = readJson(
  path.join(project, config.plan_file || "00_producer/channel-plan.json"),
  null,
);
function modelDeclarationOf(spec) {
  if (!spec) return null;
  const models = channelPlan?.video?.models || [];
  return models.find((item) => item.spec === spec) || null;
}
for (const shot of shots) {
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  if (!routeInfo.route) {
    console.error(
      `${shot.shot_id || "(未命名)"}: video_route "${shot.video_route}" 无效，只能是 fl2va / ref2va。`,
    );
    process.exit(1);
  }
  if (String(shot.video_route ?? "").trim() && segmentLinkMode !== "mixed") {
    console.error(
      `${shot.shot_id || "(未命名)"}: video_route 只在 segment_link_mode=mixed 时启用；当前项目策略是 ${segmentLinkMode}。`,
    );
    process.exit(1);
  }
}
const shotSegments = segmentIndex(shots);
const handleSec = args.handle === undefined ? 0 : Number(args.handle);
if (!Number.isFinite(handleSec) || handleSec < 0) {
  console.error("--handle 必须是 ≥0 的秒数。");
  process.exit(1);
}
const outFile = path.resolve(project, args.out || "06_video/video-tasks.json");
ensureDir(path.dirname(outFile));
ensureDir(path.join(project, "06_video/clips"));

// 配音一旦生成，就必须用真实时长反过来卡镜头：分镜期的字数估算会低估
// 停顿和气息，等视频生成完再发现音轨超长，返工的是付费片段。
const timingProblems = [];
const timingWarnings = [];
for (const shot of shots) {
  if (scope && !scope.ids.has(shot.shot_id)) continue;
  const spokenLines = spokenLinesOf(shot);
  if (!spokenLines.length || String(shot.audio_mode || "").toLowerCase() === "mute") {
    continue;
  }
  const window = speechWindowOf({
    spokenLines,
    voiceManifest,
    rules: storyboardRules,
  });
  const duration = Number(shot.duration || 0);
  if (window.source !== "voice-manifest") continue;
  const shotId = shot.shot_id || "(未命名)";
  if (window.seconds > duration + 0.15) {
    timingProblems.push(
      `${shotId}：已生成配音合计 ${window.seconds}s，镜头只有 ${duration}s；加长镜头、删句或重配，不能带着超长音轨进视频。`,
    );
  } else if (window.seconds > duration - 0.2) {
    timingWarnings.push(
      `${shotId}：配音占满 ${window.seconds}s / ${duration}s，没有留反应时间`,
    );
  }
}
if (timingProblems.length) {
  console.error(`配音与镜头时长冲突：\n${timingProblems.map((item) => `- ${item}`).join("\n")}`);
  console.error("先改分镜或重配，再建视频台账。");
  process.exit(2);
}
for (const warning of timingWarnings) console.warn(warning);

const style = bible.style || {};
const libraryStyle = style.style_ref ? findStyle(style.style_ref) : null;
if (style.style_ref && !libraryStyle) {
  console.warn(
    `visual-bible.json 的 style_ref "${style.style_ref}" 不在 127 种风格库里，改用 style 手写字段。`,
  );
}
const characters = new Map((bible.characters || []).map((item) => [item.id, item]));
const locations = new Map((bible.locations || []).map((item) => [item.id, item]));
const props = new Map((bible.props || []).map((item) => [item.id, item]));

const paletteText = Array.isArray(style.palette)
  ? style.palette.join(" / ")
  : String(style.palette || "");

const STYLE_TEXT = libraryStyle
  ? [
      libraryStyle.promptCore,
      libraryStyle.camera,
      libraryStyle.lighting,
      libraryStyle.palette,
      libraryStyle.texture,
      libraryStyle.character,
      libraryStyle.motion,
      `避免：${composeNegative(libraryStyle, "scene")}`,
    ]
      .filter(Boolean)
      .join("\n")
  : [
      style.medium ? `画面：${style.medium}` : "",
      style.lighting ? `光线：${style.lighting}` : "",
      style.lens ? `镜头：${style.lens}` : "",
      style.texture ? `材质：${style.texture}` : "",
      paletteText ? `色彩：${paletteText}` : "",
      style.negative ? `避免：${style.negative}` : "",
    ]
      .filter(Boolean)
      .join("；");
// 风格锁定与负面词只在专用渲染器需要拆分时单独传递；STYLE_TEXT 已包含完整风格，
// 这里不再重复拼接，避免 Seedance 纯净提示词出现两份相同约束。
const STYLE_NOTE = String(style.note || style.notes || "").trim();
const STYLE_NEGATIVE = "";

function characterText(ids = []) {
  return ids
    .map((id) => characters.get(id))
    .filter(Boolean)
    .map((item) => {
      // look 是完整造型描述；有它就不要再拼细分字段，避免同一件衣服写两遍。
      const look = String(item.look || "").trim();
      const body =
        look ||
        [item.age, item.face, item.hair, item.body, item.wardrobe]
          .filter(Boolean)
          .join("，");
      const fixed = Array.isArray(item.immutable)
        ? item.immutable
        : Array.isArray(item.anchors)
          ? item.anchors
          : item.anchors
            ? [item.anchors]
            : [];
      const anchors = fixed.length ? `固定特征：${fixed.join("、")}` : "";
      return [item.name || item.id, body, anchors].filter(Boolean).join("；");
    })
    .join("。");
}

function propTextOf(ids = []) {
  return (ids || [])
    .map((id) => props.get(id))
    .filter(Boolean)
    .map(
      (item) =>
        `${item.name}（${item.look || item.description || item.details || "出现状态按首帧"}）`,
    )
    .join("；");
}

function locationText(id) {
  const item = locations.get(id);
  if (!item) return "";
  return [item.name || item.id, item.look || item.description || item.details]
    .filter(Boolean)
    .join("：");
}

function dialogueTextOf(shot) {
  const dialogueIds = Array.isArray(shot.dialogue_ids)
    ? shot.dialogue_ids
    : shot.line_id
      ? [shot.line_id]
      : [];
  return dialogueIds
    .map((id) => lines.get(id))
    .filter(Boolean)
    .map((line) => `${line.character || "角色"}：${line.text}`)
    .join("；");
}

function findEndFrame(shotId) {
  if (!shotId) return null;
  for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
    const relative = `05_assets/frames/${shotId}_end${ext}`;
    if (fs.existsSync(path.resolve(project, relative))) return relative;
  }
  return null;
}

/** FL2VA：强首帧 / 首尾帧，按 toonflow_bridge 的措辞写。 */
function buildFl2vaPrompt(
  shot,
  { hasFrame = true, tailFrame = false, endFrame = false, lipSync = null } = {},
) {
  const dialogue = dialogueTextOf(shot);
  const subject = characterText(shot.characters);
  const scene = shot.scene_id ? locationText(shot.scene_id) : "";
  const propText = propTextOf(shot.props);
  return [
    `视频画幅严格为 ${config.aspect || aspectFromDimensions(board.width || config.width, board.height || config.height)}。`,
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
    subject ? `主体：${subject}` : "",
    scene ? `场景：${scene}` : "",
    propText ? `道具：${propText}` : "",
    `起始状态：${shot.start_state || "见首帧"}`,
    `主要动作：${shot.action || "轻微呼吸与自然微动"}`,
    shot.mid_state ? `中段状态（动作进行到一半时应达到）：${shot.mid_state}` : "",
    `镜头运动：${shot.camera_move || "固定"}`,
    `结束状态：${shot.end_state || "动作完成后的稳定姿态"}`,
    ...directingPromptLines(shot.directing),
    mustHitPromptLine(shot),
    ...storyboardPromptHints(storyboardRules, shot),
    dialogue ? `台词（后期配音，不生成台词文字）：${dialogue}` : "",
    lipSync?.prompt || "",
    "必须保持：人物身份、服装版本、场景结构、光向、道具状态不变。",
    STYLE_TEXT,
    continuousShotPromptLine(shot),
    "不要字幕，不要屏幕文字，不要水印，不要生成额外人物。",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Ref2VA：六段式，图片是参考而非强首帧；Video 1 必须说明用途。 */
function buildRef2vaTaskPrompt(
  shot,
  {
    hasFrame = true,
    hasEndFrame = false,
    referenceImages = null,
    referenceVideo = null,
    referenceVideos = null,
    referenceAudios = null,
    ratio = "9:16",
    lipSync = null,
  },
) {
  return buildRef2VAPrompt({
    subjectText: characterText(shot.characters),
    sceneText: shot.scene_id ? locationText(shot.scene_id) : "",
    propText: propTextOf(shot.props),
    dialogue: dialogueTextOf(shot),
    startState: shot.start_state,
    action: shot.action,
    midState: shot.mid_state,
    cameraMove: shot.camera_move,
    endState: shot.end_state,
    directing: shot.directing,
    mustHit: shot.must_hit,
    actionBeats: shot.action_beats,
    hasFrame,
    hasEndFrame,
    referenceImages,
    referenceVideo,
    referenceVideos,
    referenceAudios,
    lipSync,
    styleText: STYLE_TEXT,
    hints: storyboardPromptHints(storyboardRules, shot),
    ratio,
    printedText: shot.printed_text || "",
    textStrategyPrompt: textStrategyPromptLine(textStrategy, {
      printedText: shot.printed_text || "",
      planned: shot.in_image_text || "",
    }),
  });
}

const previous = readJson(outFile, null);
const previousTasks = new Map((previous?.tasks || []).map((task) => [task.shot_id, task]));
const routeTask = taskRouter(project, config);
const tasks = shots.map((shot, index) => {
  if (scope && !scope.ids.has(shot.shot_id)) {
    return previousTasks.get(shot.shot_id) || { shot_id: shot.shot_id, status: "draft", frame_ready: false };
  }
  const shotId = shot.shot_id;
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  const route = routeInfo.route;
  const routeModel = routeModelOf(route);
  const declared = [shot.frame, shot.source].find(
    (value) =>
      value &&
      /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(String(value)) &&
      fs.existsSync(path.resolve(project, value)),
  );
  // 用户自备或别的工具回灌的 JPG/WebP 首帧没有写进分镜时，
  // 不能只按 .png 猜路径，否则任务台账把已就绪的首帧记成缺失。
  const frameFile =
    declared ||
    findFrameFile(project, shotId)?.relative ||
    `05_assets/frames/${shotId}.png`;
  const outputFile = `06_video/clips/${shotId}.mp4`;
  const exists = fs.existsSync(path.resolve(project, outputFile));
  const duration = Number(shot.duration || 0);
  const declaredGen = Number(shot.gen_duration || 0);
  const routeMaxSeconds = Number(
    route === "fl2va"
      ? config.production_profile?.max_shot_seconds_fl2va
      : config.production_profile?.max_shot_seconds_ref2va,
  );
  if (
    Number.isFinite(routeMaxSeconds) &&
    routeMaxSeconds > 0 &&
    duration > routeMaxSeconds
  ) {
    console.error(
      `${shotId}: 镜头 ${duration}s 超过当前模型 ${route} 单段上限 ${routeMaxSeconds}s；` +
        "先合并/拆分镜头或换模型，不能提交超界任务。",
    );
    process.exit(2);
  }
  // 余量是“最低要求”，不能因为分镜里写过 gen_duration 就被抵消；
  // 用 max 而不是相加，重复运行不会越加越长。
  const desiredGenDuration = Math.ceil(
    Math.max(declaredGen, duration + handleSec * 2),
  );
  const genDuration =
    Number.isFinite(routeMaxSeconds) && routeMaxSeconds > 0
      ? Math.min(desiredGenDuration, routeMaxSeconds)
      : desiredGenDuration;
  if (genDuration < duration) {
    console.error(
      `${shotId}: 生成时长 ${genDuration}s 小于镜头 ${duration}s；当前模型无法承载该镜头。`,
    );
    process.exit(2);
  }
  const previousShot = index > 0 ? shots[index - 1] : null;
  const previousId = previousShot?.shot_id || null;
  const declaration = route === "ref2va" ? ref2vaDeclaration(config, channelPlan, routeModel.spec) : modelDeclarationOf(routeModel.spec);
  const declaredModel = modelDeclarationForTasks(declaration);
  const promptProfile = modelPromptProfile(declaredModel || routeModel, { route });
  const outputUsage = videoLink(shot, route, previousShot, promptProfile.limits);
  if (outputUsage.error) throw new Error(`${shotId}: ${outputUsage.error}`);
  const handleIn = outputUsage.use && outputUsage.videoUse !== "motion_structure" ? 0 : Math.min(handleSec, Math.max(0, genDuration - duration) / 2);
  const languageState = resolvePromptLanguage({
    policy: promptLanguagePolicy(config),
    profile: promptProfile,
    shot,
  });
  if (
    promptProfile.route_supported === false &&
    promptProfile.spec_source !== "missing"
  ) {
    console.error(
      `${shotId}: 模型 ${promptProfile.model} 的提示词规范只覆盖 ` +
        `${(promptProfile.supported_routes || []).join("|") || "?"}，当前镜头走 ${route}；` +
        "先换模型或改 video_route，不能回退通用模板。",
    );
    process.exit(2);
  }
  const videoLimit = promptProfile.limits.video ?? 0;
  const audioLimit = promptProfile.limits.audio ?? 0;
  const tailFrameFrom =
    (route === "fl2va" && outputUsage.use) || outputUsage.imageRelay ? previousId : null;
  // 模型不接受参考视频时，台账不能写 reference_video_from，否则桥接会去截尾段。
  const referenceVideoFrom =
    outputUsage.videoUse ? previousId : null;
  const ratio = config.aspect || aspectFromDimensions(board.width || config.width, board.height || config.height);
  const inputFrame = outputUsage.imageRelay ? `05_assets/frames/${previousId}_tail.png` : frameFile;
  const frameReady = fs.existsSync(path.resolve(project, inputFrame));
  const endFrameFile = frameReady ? findEndFrame(shotId) : null;
  const frameSlots =
    route === "fl2va" && declaredModel
      ? planFl2vaFrames(declaredModel, {
          start: frameReady,
          end: Boolean(endFrameFile),
        })
      : null;
  const useEndFrame =
    route === "ref2va"
      ? !outputUsage.imageRelay && Boolean(endFrameFile)
      : frameSlots
        ? Boolean(frameSlots.useEnd)
        : Boolean(endFrameFile);
  // 音频参考逐镜显式声明；台账和桥接必须用同一解析器，避免两边记录不一致。
  if (route === "fl2va" && shot.audio_reference) {
    console.error(
      `${shotId}: audio_reference 只对 Ref2VA 生效，本镜是 FL2VA；删掉该字段或改 video_route。`,
    );
    process.exit(2);
  }
  const audioList =
    route === "ref2va"
      ? resolveShotAudioReferences(project, shot)
      : { references: [], total: 0 };
  if (audioList.error) {
    console.error(`${shotId}: ${audioList.error}`);
    process.exit(2);
  }
  const referenceDeclarationProblems = [];
  const plannedAudioReferences = audioList.references.slice(0, audioLimit);
  const audioRef = plannedAudioReferences[0] || null;
  const lipSyncCapability = lipSyncCapabilityOf(declaredModel);
  if (
    plannedAudioReferences.some((audio) => audio.use === "lipsync") &&
    lipSyncCapability !== true
  ) {
    console.warn(
      `${shotId}: 该镜声明了 lipsync 音频参考，但模型 ${routeModel.spec} 未验证支持唇形驱动；台账已降级为 timbre，提示词不会承诺严格口型。`,
    );
  }
  const referenceVideos =
    referenceVideoFrom
      ? collectVideoReferenceCandidates({
          project,
          shots,
          shotIndex: index,
          currentShotId: shotId,
          currentSceneId: shot.scene_id,
          tailSource: {
            fromShotId: referenceVideoFrom,
            tailRel: `05_assets/tail-clips/${referenceVideoFrom}_tail.mp4`,
            use: outputUsage.videoUse,
          },
          planned: true,
        }).slice(0, videoLimit || 0)
      : [];
  const imageLimit = outputUsage.imageRelay ? 1 : declaredModel ? promptProfile.limits.image ?? 0 : 0;
  // 没有渠道声明时保留旧行为（最多预览 8 张主参考）；有声明就必须严格按声明，
  // 包括声明为 0——0 不能被 `|| 8` 偷偷变回默认预算。
  const frameRefLimit = declaredModel ? imageLimit : 8;
  const frameSeed = [
    frameReady || outputUsage.imageRelay
      ? {
          kind: "frame",
          id: shotId,
          name: outputUsage.imageRelay ? "上一镜可用段末帧" : "计划首帧",
          fromShotId: outputUsage.imageRelay ? previousId : null,
          rel: inputFrame.replaceAll("\\", "/"),
          use: "composition",
          instruction: "只作构图与状态锚点，不自动等于强首帧。",
        }
      : null,
    useEndFrame && endFrameFile
      ? {
          kind: "end-frame",
          id: `${shotId}_end`,
          name: "计划结束帧",
          rel: endFrameFile.replaceAll("\\", "/"),
          instruction: "只作落幅锚点。",
        }
      : null,
  ].filter(Boolean);
  const mainReferences = [
    ...frameSeed,
    ...resolveFrameReferences({
      project,
      shot,
      assetManifest,
      bible,
      maxRefs: frameRefLimit,
    }).references,
  ];
  // 有模型声明才补满预算；没有声明时只预览主参考，不拿猜的数字去补。
  const plannedImages =
    route === "ref2va"
      ? declaredModel
        ? fillReferenceBudget({
            references: mainReferences,
            candidates: supplementaryFrameReferences({
              project,
              shot,
              assetManifest,
            }),
            limit: imageLimit,
          })
        : {
            references: mainReferences,
            limit: null,
            used: mainReferences.length,
            added: 0,
            unused: null,
          }
      : null;
  if (route === "ref2va") {
    for (const reference of mainReferences) reference.required = true;
  }
  const plannedHasFrame = Boolean(
    plannedImages?.references.some((reference) => reference.kind === "frame"),
  );
  const plannedHasEndFrame = Boolean(
    plannedImages?.references.some((reference) => reference.kind === "end-frame"),
  );
  const referenceManifest = buildReferenceManifest({
    images: plannedImages?.references || [],
    videos: referenceVideos,
    audios: plannedAudioReferences,
    labels: promptProfile.reference_labels,
  });
  referenceDeclarationProblems.push(...referenceManifestForModel(declaredModel || routeModel, referenceManifest));
  if (referenceDeclarationProblems.length) {
    console.error(`${shotId}: ${referenceDeclarationProblems.join("\n")}`);
    process.exit(2);
  }
  const lipSync = resolveLipSync({
    shot,
    spokenLines: spokenLinesOf(shot),
    voiceManifest,
    nativeAudio: nativeAudioOf(declaredModel),
    audioReferences: route === "ref2va" ? plannedAudioReferences : [],
    lipSyncCapability,
    rules: storyboardRules,
  });
  const renderedPrompt = promptProfile.renderer
    ? buildDedicatedPrompt(promptProfile, {
        language: languageState.mode,
        shot: { ...shot, ratio },
        manifest: referenceManifest,
        subjectText: characterText(shot.characters),
        sceneText: shot.scene_id ? locationText(shot.scene_id) : "",
        propText: propTextOf(shot.props),
        dialogue: dialogueTextOf(shot),
        spokenLines: spokenLinesOf(shot),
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
        styleText: STYLE_TEXT,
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
        ...(route === "fl2va"
          ? {
              startFrame: frameReady ? { id: shotId, rel: frameFile } : null,
              endFrame: useEndFrame && endFrameFile ? { id: `${shotId}_end`, rel: endFrameFile } : null,
              duration: genDuration,
            }
          : {}),
      })
    : null;
  const prompt = renderedPrompt
    ? adaptShotPrompt({
        profile: promptProfile,
        shot: { ...shot, ratio },
        manifest: referenceManifest,
        renderedPrompt,
        language: languageState.mode,
        submit: languageState.submit,
      })
    : route === "ref2va"
      ? adaptShotPrompt({
          profile: promptProfile,
          shot: { ...shot, ratio },
          manifest: referenceManifest,
          contentLines: [
            buildRef2vaTaskPrompt(shot, {
              hasFrame: plannedHasFrame,
              hasEndFrame: plannedHasEndFrame,
              ratio,
              lipSync,
            }),
          ],
          language: languageState.mode,
          submit: languageState.submit,
        })
      : buildFl2vaPrompt(shot, {
          hasFrame: frameReady,
          tailFrame: Boolean(tailFrameFrom),
          endFrame: useEndFrame,
          lipSync,
        });
  const submittedPrompt = submittedPromptOf(prompt, languageState.submit);
  const referencePrompt = referencePromptOf(prompt, languageState.submit);
  const promptChars = [...submittedPrompt].length;
  const seedancePrompt =
    promptProfile.renderer === "seedance2" ||
    promptProfile.renderer === "seedance2-fl2va";
  const seedanceModel = seedancePrompt || /seedance/i.test(
    `${routeModel.spec || ""}/${routeModel.model_id || ""}`,
  );
  if (seedanceModel && (genDuration < 4 || genDuration > 15)) {
    console.error(
      `${shotId}: Seedance 单段必须 4-15 秒，当前计划生成 ${genDuration}s；` +
        "先合并、扩展或按镜头边界拆段，不能提交超界时长。",
    );
    process.exit(2);
  }
  if (seedancePrompt && promptChars > 1900 && promptChars <= 2000) {
    console.warn(
      `${shotId}: Seedance 纯净提示词 ${promptChars} 字，超过 1900 字安全线；` +
        "交付前压缩一轮低收益后缀、管理话术和重复字段。",
    );
  }
  const planned_fingerprint = clipFingerprint({
    shot,
    video_route: route,
    provider: routeModel.provider,
    model_id: routeModel.model_id,
    tail_frame_from: tailFrameFrom,
    reference_video_from: referenceVideoFrom,
    audio_reference_files: plannedAudioReferences.map((audio) => audio.rel),
    lip_mode: lipSync.lip_mode,
    prompt_adapter: promptProfile.token,
    prompt_language: languageState.mode,
    generation_resolution: videoGenerationResolution,
  });
  return {
    shot_id: shotId,
    execution: routeTask("video", route),
    video_route: route,
    route_reason: routeInfo.reason,
    segment_id: shotSegments.get(String(shotId))?.segment_id || null,
    frame_file: inputFrame,
    frame_ready: frameReady,
    prompt_version: "v03",
    prompt_route: route,
    prompt_adapter: promptProfile.token,
    prompt_adapter_version: promptProfile.version,
    prompt_language: promptLanguageRecord(languageState, {
      chars: promptChars,
      referenceChars: referencePrompt ? [...referencePrompt].length : null,
    }),
    prompt_chars: promptChars,
    prompt_limits: seedancePrompt ? { soft: 1900, hard: 2000 } : null,
    reference_manifest: referenceManifest,
    prompt: submittedPrompt,
    ...(referencePrompt ? { prompt_reference: referencePrompt } : {}),
    duration,
    gen_duration: genDuration,
    handle_in: Number(handleIn.toFixed(3)),
    generation_resolution: videoGenerationResolution,
    master_resolution: config.resolution || null,
    segment_link_mode: segmentLinkMode,
    tail_frame_from: tailFrameFrom,
    reference_video_from: referenceVideoFrom,
    reference_video_use: outputUsage.videoUse || null,
    audio_reference_file: audioRef?.rel || null,
    audio_reference_use: audioRef?.use || null,
    audio_reference_files: plannedAudioReferences.map((audio) => audio.rel),
    audio_reference_uses: plannedAudioReferences.map((audio) => audio.use),
    lip_sync: lipSync,
    planned_fingerprint,
    clip_fingerprint: null,
    reference_budget: {
      limits: declaredModel
        ? promptProfile.limits
        : null,
      planned: {
        images: plannedImages?.used ?? null,
        videos: referenceVideos.length,
        audios: declaredModel ? plannedAudioReferences.length : null,
      },
      note: "这里只记计划预算；实际接线条数以 toonflow_bridge 台账为准。",
    },
    frame_slots: frameSlots
      ? {
          start_frame: frameReady,
          end_frame: useEndFrame,
          end_frame_dropped: Boolean(frameSlots.droppedEndFrame),
          reason: frameSlots.droppedEndFrame ? frameSlots.warning : null,
        }
      : null,
    previous_output_reason: outputUsage.reason,
    aspect: `${board.width || config.width || 1080}x${board.height || config.height || 1920}`,
    status: exists ? "success" : "draft",
    provider: routeModel.provider,
    model_id: routeModel.model_id,
    task_id: null,
    attempt_no: 0,
    takes: [],
    selected_take: null,
    output_file: exists ? outputFile : null,
    usable_in: exists ? 0 : null,
    usable_out: exists ? Number(shot.duration || 0) : null,
    actual_cost: null,
    review_result: null,
    repair_authorization_id: null,
    notes: shot.notes || "",
  };
});

for (const task of tasks) {
  if (scope && !scope.ids.has(task.shot_id)) continue;
  const old = previousTasks.get(task.shot_id);
  if (task.output_file && (!old || old.status !== "success" || !old.output_file)) {
    task.clip_stale = true;
    task.clip_stale_reason = "文件存在但没有匹配的成功任务，请先对账。";
  }
  if (!old) continue;
  // failed 是未完成状态：任务表重建后应回到 draft 重新进入流程，
  // 否则 S001 会永久卡在 failed，后续批量统计看起来像全部失败。
  // 失败原因保留在 error 里，作为诊断证据。
  task.status = old.status === "failed" ? task.status : old.status || task.status;
  task.task_id = old.task_id ?? task.task_id;
  task.attempt_no = old.attempt_no ?? task.attempt_no;
  task.takes = old.takes || task.takes;
  task.selected_take = old.selected_take ?? task.selected_take;
  task.actual_cost = old.actual_cost ?? task.actual_cost;
  task.review_result = old.review_result ?? task.review_result;
  task.repair_authorization_id = old.repair_authorization_id ?? task.repair_authorization_id;
  // 失败原因属于下一次诊断的证据，重排台账时不能丢。
  if (!task.error && old.error) task.error = old.error;
  // 重跑时不带 --provider / --model 不应该清掉上次记录的真实模型。
  if (!task.provider && old.provider) task.provider = old.provider;
  if (!task.model_id && old.model_id) task.model_id = old.model_id;
  if (old.output_file && fs.existsSync(path.resolve(project, old.output_file))) {
    if (old.execution && JSON.stringify(old.execution) !== JSON.stringify(task.execution)) {
      task.clip_stale = true;
      task.clip_stale_reason = "生成渠道已变化，请核对原片来源。";
    }
    if (old.source_frame_sha256) {
      task.source_frame_sha256 = old.source_frame_sha256;
      const frame = findFrameFile(project, task.shot_id);
      if (!frame || hashFile(frame.absolute) !== task.source_frame_sha256) {
        task.clip_stale = true;
        task.clip_stale_reason = "首帧已更换，需复核对应视频。";
      }
    }
    task.status = "success";
    delete task.error;
    task.output_file = old.output_file;
    for (const key of ["reference_video_file", "reference_video_use", "reference_video_from", "tail_frame_from", "tail_frame_file", "tail_frame_sha256", "image_reference_files", "reference_manifest", "handle_in", "upstream_sha256"]) {
      if (Object.hasOwn(old, key)) task[key] = old[key];
    }
    const actualSha = crypto.createHash("sha256").update(fs.readFileSync(path.resolve(project, old.output_file))).digest("hex");
    task.clip_sha256 = old.clip_sha256 || actualSha;
    if (task.clip_sha256 !== actualSha) {
      task.clip_stale = true;
      task.clip_stale_reason = "片段内容与生成台账不一致，请核对来源并重新回填。";
    }
    task.usable_in = old.usable_in ?? 0;
    task.usable_out = old.usable_out ?? task.duration;
    // `clip_fingerprint` 记的是磁盘上这条片段生成时的输入；`planned_fingerprint`
    // 是本次分镜计划。两者分开存，否则每次 prepare 都会把计划值写成片段来源，
    // 桥接就再也判不出“镜头改了但片段没重生成”。
    const plannedDigest = task.planned_fingerprint?.digest || null;
    const clipDigest = old.clip_fingerprint?.digest || null;
    if (clipDigest) {
      task.clip_fingerprint = old.clip_fingerprint;
    }
    if (plannedDigest && clipDigest) {
      if (clipDigest !== plannedDigest) {
        task.clip_stale = true;
        task.clip_stale_reason =
          "分镜内容/路线/模型/时长与生成该片段时不一致，需重新生成或显式沿用";
      } else if (old.clip_stale && !old.clip_stale_reason?.startsWith("分镜内容")) {
        // 来源不明（例如旧版台账）的过期标记保留，不能因为本轮计划算得出来就洗白。
        task.clip_stale = true;
        task.clip_stale_reason = old.clip_stale_reason || null;
      }
    } else if (!clipDigest && old.clip_stale) {
      task.clip_stale = true;
      task.clip_stale_reason = old.clip_stale_reason || null;
    }
  }
}

const payload = {
  provider,
  model_id: model,
  master_resolution: config.resolution || null,
  video_generation_resolution: videoGenerationResolution,
  segment_link_mode: segmentLinkMode,
  video_models: {
    fl2va: channelRouteModels.fl2va.spec || sharedRouteModel.spec || null,
    ref2va: channelRouteModels.ref2va.spec || sharedRouteModel.spec || null,
  },
  model_capabilities: {
    fl2va: (() => {
      const spec = channelRouteModels.fl2va.spec || sharedRouteModel.spec;
      const entry = modelDeclarationOf(spec);
      return entry
        ? {
            spec,
            modes: entry.modes || [],
            reference_limits: entry.reference_limits || null,
            dual_frame: entry.frame_capability?.dual_frame ?? null,
            dual_frame_mode: entry.frame_capability?.dual_frame_mode ?? null,
            single: entry.frame_capability?.single ?? null,
          }
        : null;
    })(),
    ref2va: (() => {
      const spec = channelRouteModels.ref2va.spec || sharedRouteModel.spec;
      const entry = modelDeclarationOf(spec);
      return entry
        ? {
            spec,
            modes: entry.modes || [],
            reference_limits: entry.reference_limits || null,
          }
        : null;
    })(),
  },
  generated_at: new Date().toISOString(),
  note: "本文件只准备任务，不调用 API。提交后回填 task_id/status/output_file；成功后把片段放到 06_video/clips/<shot_id>.mp4。",
  tasks,
};

fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

const missingFrames = tasks.filter((task) => (!scope || scope.ids.has(task.shot_id)) && !task.frame_ready);
console.log(`视频任务：${outFile}`);
console.log(`镜头 ${tasks.length} 个；首帧齐全 ${tasks.length - missingFrames.length} 个；已有片段 ${tasks.filter((task) => task.output_file).length} 个`);
if (missingFrames.length) {
  console.warn(`缺首帧：${missingFrames.map((task) => task.shot_id).join(", ")}`);
}
