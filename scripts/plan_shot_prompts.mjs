#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { scriptDigestOf } from "./lib/creation-gates.mjs";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import {
  keyframeRequirement,
  videoLink,
  resolveShotVideoRoute,
} from "./lib/video-modes.mjs";
import { directingCoverage, validateDirecting } from "./lib/directing-fields.mjs";
import { normalizeMustHit, validateMustHit } from "./lib/shot-contract.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { dialogueIdsOf, validateLipSync } from "./lib/lip-sync.mjs";
import { dialogueCoverageOf } from "./lib/dialogue-coverage.mjs";
import {
  channelConfirmed,
  channelContractOf,
  sealStoryboard,
  storyboardContractIssues,
  storyboardDigestOf,
} from "./lib/channel-gate.mjs";
import { styleGateProblems } from "./lib/style-gate.mjs";
import { modelPromptProfile, ref2vaLimits, storyboardReferenceProblems } from "./lib/model-prompt-adapter.mjs";
import { promptSpecProblemsForConfig } from "./lib/model-prompt-specs.mjs";
import { outputSpecOf, outputSpecProblems, platformPrompt } from "./lib/output-spec.mjs";
import {
  promptI18nProblems,
  promptLanguagePolicy,
  promptLanguageRecord,
  resolvePromptLanguage,
} from "./lib/prompt-language.mjs";

/**
 * 按 production_profile 审计分镜，给出逐镜改写建议。
 *
 * 只读 storyboard.json，不调 API、不改分镜。硬冲突退出码 2；
 * 建议项只提示，不阻断。
 *
 * 用法：node scripts/plan_shot_prompts.mjs --project <项目> [--board ...] [--json]
 */
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/plan_shot_prompts.mjs --project <项目目录> [选项]

按已确认的 production_profile 检查分镜能否被所选模型生成，输出逐镜改写建议。
不调用模型、不产生费用、不改分镜。

  --board <相对路径>   分镜文件，默认 04_storyboard/storyboard.json
  --out <相对路径>     输出文件，默认 04_storyboard/shot-prompt-plan.json
  --json               终端只输出 JSON
  --require-keyframes  首帧已生成后复核：缺首帧判硬错（默认规划期只记建议）
  --confirm-reviewed <说明>  分镜写在渠道确认之前时，写明按新模型复审了什么
  --strict-prompt-specs  要求所选模型都有 verified 提示词规范；缺规范或 provisional 都阻断
  --draft              渠道未确认时只做草稿审计；定稿前必须去掉

退出码：0 = 无硬冲突；2 = 有必须先改的分镜问题；1 = 输入缺失或配置不可用。`);
  process.exit(0);
}
for (const flag of ["project", "board", "out"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
if (!args.project) {
  console.error("缺少 --project。用 --help 看用法。");
  process.exit(1);
}
const project = path.resolve(String(args.project));
// 分镜阶段（步骤 4d）跑本脚本时首帧还没生成，缺首帧是既定事实而非分镜错误。
// 默认按“规划期”处理：只提示，不阻断；进入视频前由 toonflow_bridge 用真实文件复检。
// 显式加 --require-keyframes 才把缺首帧当硬错，供生成后复核使用。
const requireKeyframes = Boolean(args["require-keyframes"]);
const boardFile = path.resolve(
  project,
  args.board || "04_storyboard/storyboard.json",
);
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const config = readJson(path.join(project, "00_producer/project.json"), {});
if (!args.draft) {
  const styleProblems = styleGateProblems(project);
  if (styleProblems.length) {
    console.error(styleProblems.map((item) => `- ${item}`).join("\n"));
    process.exit(2);
  }
}
const script = readJson(path.join(project, "02_script/script.json"), { lines: [] });
const scriptDigest = scriptDigestOf(script);
const dialogueCoverage = dialogueCoverageOf(script, readJson(boardFile, null), config.channels?.route === "A" ? Number(config.episodes) : 0);
const scriptLines = new Map(
  ((Array.isArray(script) ? script : script.lines) || [])
    .filter((line) => line?.line_id)
    .map((line) => [String(line.line_id), line]),
);

// 没选模型就排分镜，等于按默认模型猜时长与运镜。规划期可以用 --draft
// 出草稿，但不能把草稿当定稿交给下游。
if (!channelConfirmed(config) && !args.draft) {
  console.error(
    "输出渠道未确认：先跑 plan_channels.mjs 选定路线与模型，再按模型排分镜。\n" +
      `  node scripts/plan_channels.mjs --project "${project}"\n` +
      "只做草稿审计请加 --draft。",
  );
  process.exit(2);
}
const channelPlan = readJson(
  path.join(project, config.plan_file || "00_producer/channel-plan.json"),
  null,
);
const profile = config.production_profile || channelPlan?.production_profile || null;
if (!profile) {
  console.error(
    "项目还没有 production_profile。先跑 plan_channels.mjs 选定路线与模型，再排分镜。",
  );
  process.exit(1);
}
const profileRoute = String(profile.route || "").trim().toUpperCase();
const board = readJson(boardFile, null);
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头。");
  process.exit(1);
}
const outputSpec = outputSpecOf(config, board);
const requireResolution =
  Object.hasOwn(config, "resolution") ||
  ["user", "assumed"].includes(config.field_sources?.resolution);
const promptSpec = promptSpecProblemsForConfig(config, {
  strict: Boolean(args["strict-prompt-specs"]),
});
const promptLanguagePolicyValue = promptLanguagePolicy(config);
const projectIssues = [
  ...outputSpecProblems(config, board, { requireResolution }).map((message) =>
    record("output-spec-mismatch", message),
  ),
  ...promptSpec.blocking.map((item) => record("prompt-spec", item.message)),
  ...dialogueCoverage.errors.map((message) => record("dialogue-coverage", message)),
];
const outFile = path.resolve(
  project,
  args.out || "04_storyboard/shot-prompt-plan.json",
);
const segmentLinkMode = String(
  config.segment_link_mode || profile.segment_link_mode || "parallel",
)
  .trim()
  .toLowerCase();
if (profileRoute === "C") {
  const payload = {
    generated_at: new Date().toISOString(),
    project,
    route: "C",
    segment_link_mode: segmentLinkMode,
    channel_contract_digest: channelContractOf(config, project).digest,
    storyboard_digest: storyboardDigestOf(board),
    script_digest: scriptDigest,
    dialogue_coverage: {
      ...dialogueCoverage,
      script_digest: scriptDigest,
      storyboard_digest: storyboardDigestOf(board),
    },
    output_spec: outputSpec,
    platform_guidance: platformPrompt(config),
    project_issues: projectIssues,
    prompt_specs: promptSpec,
    prompt_language_policy: promptLanguagePolicyValue,
    profile_source: config.production_profile ? "project" : "channel-plan",
    profile_warnings: promptSpec.warnings.map((item) => `提示词规范：${item.message}`),
    summary: {
      shots: shots.length,
      shots_with_hard_issues: 0,
      project_issues: projectIssues.length,
      suggestions: 0,
      estimated_beats: 0,
      shots_with_directing: 0,
      shots_with_must_hit: 0,
    },
    shots: shots.map((shot) => ({
      shot_id: shot.shot_id,
      video_route: null,
      route_reason: "实拍混剪，不生成逐镜提示词。",
      route_model: null,
      keyframe_required: false,
      duration: shot.duration,
      output_spec: outputSpec,
      directing_fields: 0,
      must_hit: [],
      issues: [],
      suggestions: [],
    })),
    not_applicable: "实拍混剪不生成逐镜提示词；仍记录当前剧本、分镜与渠道摘要。",
  };
  ensureDir(path.dirname(outFile));
  fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log("路线 C 是实拍混剪：已记录免检报告，分镜与剧本摘要仍可被下游验真。");
  for (const issue of projectIssues) console.error(`[${issue.code}] ${issue.message}`);
  process.exit(projectIssues.length ? 2 : 0);
}
// 分镜必须先和已确认渠道对齐：没有封印就说明它是按模型选之前写的，
// 时长、运镜与接力都可能是另一条路线的写法。
// 审计本身就是复审：首次未盖章、盖章后被手改，都允许审完自动重盖；
// 但“渠道变了”必须先显式重选与重盖，不能靠一次审计悄悄换掉合同。
const REVIEW_CODES = new Set(["missing-seal", "content-changed", "seal-upgrade"]);
const contractProblems = storyboardContractIssues(board, config, project)
  .filter((item) => !REVIEW_CODES.has(item.code))
  .map((item) => item.message);
if (contractProblems.length && !args.draft) {
  console.error(
    `分镜与渠道未对齐：\n${contractProblems.map((item) => `- ${item}`).join("\n")}\n` +
      "只做草稿审计请加 --draft。",
  );
  process.exit(2);
}
// 混排项目的每一镜都必须写明走 FL2VA 还是 Ref2VA。缺了就只能靠推断，
// 等于三条工作线路在分镜里没有落点，生成时再对齐已经太晚。
const mixedMissingRoute =
  segmentLinkMode === "mixed"
    ? shots
        .filter((shot) => !String(shot?.video_route ?? "").trim())
        .map((shot, index) => shot?.shot_id || `S${String(index + 1).padStart(3, "0")}`)
    : [];
const budget = profile.motion_budget || {};
const profileWarnings = [];
for (const item of promptSpec.warnings) {
  profileWarnings.push(`提示词规范：${item.message}`);
}
if (!profile.motion_budget) {
  profileWarnings.push(
    "production_profile 是旧版本，没有 motion_budget；重跑 plan_channels.mjs 写入后再审计节拍上限。",
  );
}
const projectHasDirecting = shots.some(
  (shot) => shot.directing && typeof shot.directing === "object",
);
const projectHasMustHit = shots.some(
  (shot) => Array.isArray(shot.must_hit) && shot.must_hit.length > 0,
);
/** 首帧就绪只看文件真的在：分镜里可能写 png/jpg/webp，也可能没写路径。 */
function frameExists(shotId, shot) {
  if (findFrameFile(project, shotId)) return true;
  for (const value of [shot?.frame, shot?.source]) {
    const raw = String(value || "").trim();
    if (raw && fs.existsSync(path.resolve(project, raw))) return true;
  }
  return false;
}
if (!projectHasDirecting) {
  profileWarnings.push(
    "整份分镜没有 shot.directing 导演字段；先按 04-storyboard 的「导演字段」补 focus / lighting / performance，再谈模型能不能演出层次。",
  );
}

const BEAT_SPLIT = /[。；;、]|然后|接着|随即|随后|同时|又|再/;
const BIG_MOTION =
  /转身|奔跑|跑动|追逐|跳跃|扑倒|摔倒|挥拳|出拳|踢|甩头|冲刺|翻滚|打斗|腾空|飞起/;
const FAST_CAMERA = /甩镜|甩镜头|快速推|快速拉|急推|急拉|跟拍|手持晃动|变焦/;

/** 从 action 文本估算动作节拍；返回值只作为规划参考。 */
function estimateActionBeats(action) {
  const text = String(action || "").trim();
  if (!text) return 1;
  const strong = text.split(BEAT_SPLIT).map((item) => item.trim()).filter(Boolean);
  const commas = text.split(/[，,]/).map((item) => item.trim()).filter(Boolean);
  return Math.max(1, strong.length, commas.length);
}

function record(code, message) {
  return { code, message };
}

function routeLimit(route) {
  return route === "ref2va"
    ? profile.max_shot_seconds_ref2va
    : profile.max_shot_seconds_fl2va;
}

function routeBeats(route) {
  return route === "ref2va"
    ? budget.max_beats_ref2va
    : budget.max_beats_fl2va;
}

function routeModel(route) {
  if (route === "ref2va") {
    return (
      config.channels?.video_model_ref2va ||
      profile.video?.ref2va?.spec ||
      profile.video?.spec ||
      config.channels?.video_model ||
      null
    );
  }
  return (
    config.channels?.video_model_fl2va ||
    profile.video?.fl2va?.spec ||
    profile.video?.spec ||
    config.channels?.video_model ||
    null
  );
}

function routeModelDeclaration(route) {
  const spec = routeModel(route);
  const declared = (channelPlan?.video?.models || []).find((model) => model.spec === spec);
  if (declared) return declared;
  const source = route === "ref2va" ? profile.video?.ref2va || profile.video : profile.video?.fl2va || profile.video;
  return source ? { ...source, spec, mode: source.modes || source.mode || source.mode_groups || [] } : null;
}

const linkLimits = ref2vaLimits(config, channelPlan);
const reportShots = shots.map((shot, index) => {
  const shotId = shot.shot_id || `S${String(index + 1).padStart(3, "0")}`;
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  // 路线 B 没有视频模型，逐镜不是 FL2VA/Ref2VA，统一按 static 审计。
  const isStaticRoute = profileRoute === "B";
  const route = isStaticRoute ? "static" : routeInfo.route;
  const modelDeclaration = isStaticRoute ? null : routeModelDeclaration(route);
  const promptProfile = modelDeclaration ? modelPromptProfile(modelDeclaration, { route }) : null;
  const languageState = promptProfile
    ? resolvePromptLanguage({
        policy: promptLanguagePolicyValue,
        profile: promptProfile,
        shot,
      })
    : null;
  const referenceCheck = isStaticRoute ? { problems: [], intents: [] } : storyboardReferenceProblems(shot, { route, model: modelDeclaration });
  const previousShot = index > 0 ? shots[index - 1] : null;
  const outputUsage = isStaticRoute
    ? { use: false, reason: "static-route" }
    : videoLink(shot, route, previousShot, linkLimits);
  const duration = Number(shot.duration || 0);
  const maxSeconds = isStaticRoute ? null : routeLimit(route);
  const maxBeats = isStaticRoute ? 0 : routeBeats(route);
  const explicitBeats =
    Number.isFinite(Number(shot.action_beats)) && Number(shot.action_beats) > 0
      ? Number(shot.action_beats)
      : null;
  const estBeats = explicitBeats ?? estimateActionBeats(shot.action);
  const issues = [];
  if (outputUsage.error) issues.push(record("invalid-video-link", outputUsage.error));
  const suggestions = [];
  if (promptProfile?.route_supported === false && promptProfile.spec_source !== "missing") {
    issues.push(
      record(
        "model-route-mismatch",
        `${shotId}: 模型 ${promptProfile.model} 的提示词规范只覆盖 ` +
          `${(promptProfile.supported_routes || []).join("|") || "?"}，当前镜头走 ${route}；` +
          "先换模型或改 video_route，不能回退通用模板。",
      ),
    );
  }
  if (languageState?.requires_i18n) {
    for (const problem of promptI18nProblems({ profile: promptProfile, shot })) {
      issues.push(record("prompt-i18n-missing", `${shotId}: ${problem}`));
    }
  } else if (languageState?.mode === "bilingual") {
    for (const problem of promptI18nProblems({ profile: promptProfile, shot })) {
      suggestions.push(record("prompt-i18n-incomplete", `${shotId}: ${problem}`));
    }
  }
  for (const problem of referenceCheck.problems) issues.push(record("reference-purpose-or-capability", problem));
  const keyframe = isStaticRoute
    ? { level: "required", reason: "路线 B 无视频模型，只能靠首帧运镜" }
    : keyframeRequirement(shot, { route, segmentLinkMode, previousShot });
  if (
    keyframe.level === "required" &&
    !frameExists(shotId, shot)
  ) {
    const message = `${route} 必须先有本镜首帧（${keyframe.reason}）；先出首帧并验收，再进视频。`;
    // 规划期与生成后复核的区别只在“缺首帧算不算错”，判定本身共用同一个投影。
    if (requireKeyframes) {
      issues.push(record("keyframe-missing", message));
    } else {
      suggestions.push(
        record(
          "keyframe-pending",
          `${message}（规划期提前发现：本镜首帧尚未生成，属阶段 5 待办）`,
        ),
      );
    }
  }
  // 全项目都没写导演字段时只在顶部提示一次，不给每一镜刷同样的警告。
  if (projectHasDirecting || shot.directing) {
    const directing = validateDirecting(shot);
    for (const message of directing.errors) {
      issues.push(record("directing-invalid", message));
    }
    for (const message of directing.warnings) {
      suggestions.push(record("directing-craft", message));
    }
  }
  const mustHitCheck = validateMustHit(shot);
  for (const message of mustHitCheck.errors) {
    issues.push(record("must-hit-invalid", message));
  }
  for (const message of mustHitCheck.warnings) {
    suggestions.push(record("must-hit-craft", message));
  }
  const spokenLines = dialogueIdsOf(shot)
    .map((id) => scriptLines.get(String(id)))
    .filter(Boolean);
  const lipCheck = validateLipSync(shot, { spokenLines });
  for (const message of lipCheck.errors) {
    issues.push(record("lip-sync-invalid", message));
  }
  for (const message of lipCheck.warnings) {
    suggestions.push(record("lip-sync-craft", message));
  }
  const dialogueLength = spokenLines.reduce((total, line) => total + String(line.text || "").length, 0);
  const longDialogue = spokenLines.length > 1 || dialogueLength > 45;
  if (longDialogue) {
    const directing = shot.directing || {};
    const listenerFraming = /过肩|听者|反应镜头|OTS|over[- ]the[- ]shoulder|listener/i.test(
      `${directing.framing || ""} ${directing.listener_reaction || ""}`,
    );
    if (!listenerFraming) {
      issues.push(record(
        "long-dialogue-reaction-missing",
        `${shotId}：长对白缺少可见听者反应或过肩/听者视角声明；补 directing.listener_reaction 或在 framing 中明确视角。`,
      ));
    }
  }
  if (
    projectHasMustHit &&
    (shot.must_hit === undefined || shot.must_hit === null)
  ) {
    suggestions.push(
      record(
        "missing-must-hit",
        `${shotId}：这一镜没有 must_hit；补 1–3 条必须看见的事实，否则生成完只能靠感觉验收。`,
      ),
    );
  }

  if (isStaticRoute) {
    if (String(shot.video_route ?? "").trim()) {
      issues.push(
        record(
          "static-route-video-route",
          "路线 B 没有视频模型，镜头不要写 video_route；删掉该字段，按静态首帧运镜写。",
        ),
      );
    }
    if (shot.link?.anchor === "tail-frame") {
      issues.push(
        record(
          "static-route-tail-frame",
          "路线 B 不能用上一镜尾帧接力；把 link.anchor 改成 new-composition，或用 hard-cut 明确断开。",
        ),
      );
    }
    if (["action-continuous", "image-relay", "video-continuation"].includes(shot.link?.mode)) {
      issues.push(
        record(
          "static-route-action-continuous",
          "路线 B 不能声明动作无缝连续；改成 action-gap 或 hard-cut。",
        ),
      );
    }
  } else if (!route) {
    issues.push(
      record(
        "invalid-video-route",
        `video_route "${shot.video_route}" 无效；只能是 fl2va / ref2va。`,
      ),
    );
  } else if (routeInfo.conflict) {
    issues.push(
      record(
        "route-outside-mixed",
        `项目衔接策略是 ${segmentLinkMode}，分镜却显式写了 video_route=${shot.video_route}；删掉该字段或把项目改成 mixed。`,
      ),
    );
  }

  if (!isStaticRoute && Number.isFinite(maxSeconds) && duration > maxSeconds) {
    issues.push(
      record(
        "duration-over-model-limit",
        `${route} 单镜 ${duration}s，超过模型上限 ${maxSeconds}s；拆镜或缩短，否则 plan_continuity 会挡。`,
      ),
    );
  }
  if (!isStaticRoute && Number.isFinite(maxBeats) && estBeats > maxBeats) {
    issues.push(
      record(
        "action-beats-over-budget",
        `${route} 这一镜估算 ${estBeats} 个动作节拍，超过 ${maxBeats} 的规划上限；拆成两镜，或把 action 压成一条连续动作链。`,
      ),
    );
  }
  if (isStaticRoute) {
    const bigMotion = BIG_MOTION.test(String(shot.action || ""));
    if (estBeats > 1 || bigMotion) {
      suggestions.push(
        record(
          "static-route-motion",
          "路线 B 只有首帧运镜：当前动作节拍偏多，建议改成静态构图 + 分层景深 + 微小位移。",
        ),
      );
    } else {
      suggestions.push(
        record(
          "static-route-framing",
          "保持一个静态主体、前中后景分层；信息交给旁白/字幕，不靠动作推进。",
        ),
      );
    }
  }
  if (!isStaticRoute && shot.link?.anchor === "tail-frame" && route !== "fl2va") {
    issues.push(
      record(
        "tail-frame-on-non-fl2va",
        "写的是 tail-frame 首尾帧接力，但这一镜不是 FL2VA；改 video_route=fl2va，或把 anchor 改成 new-composition。",
      ),
    );
  }
  if (
    !isStaticRoute &&
    segmentLinkMode === "mixed" &&
    shot.link?.mode === "action-continuous" &&
    route === "ref2va"
  ) {
    suggestions.push(
      record(
        "continuation-prefers-fl2va",
        "动作无缝连续优先给 FL2VA（强首帧 + 尾帧）；Ref2VA 只能借运动结构，逐帧一致性弱。改 fl2va，或把 link.mode 改成 action-gap。",
      ),
    );
  }
  const referenceVideoSupported = promptProfile?.limits.video > 0;
  if (outputUsage.videoUse === "motion_structure" && !shot.link?.gap) {
    suggestions.push(
      record(
        "missing-gap-description",
        `这一镜会接 ${previousShot?.shot_id || "上一镜"} 的尾段参考，建议在 link.gap 写清借的是哪段运动（例如“抬手到一半的惯性”）。`,
      ),
    );
  }
  // Ref2VA 默认也要从本镜首帧重锚；缺 link.gap 时先提示“明确参考意图”，
  // 不能要求每镜都写 gap，否则普通硬切会被误报成缺字段。
  if (
    route === "ref2va" &&
    !outputUsage.use &&
    outputUsage.reason === "cut-reanchor"
  ) {
    suggestions.push(
      record(
        "ref2va-cut-reanchor",
        "Ref2VA 这一镜按硬切/匹配剪辑从本镜首帧重锚；确认上一镜没有必须继承的手势或道具状态，必要时把 link.mode 改成 action-gap。",
      ),
    );
  }
  if (!isStaticRoute && route === "fl2va" && !shot.end_state) {
    issues.push(
      record(
        "missing-end-state",
        "FL2VA 靠首尾帧定落点；补 end_state，写成可抽帧的稳定落幅，避免模型自己决定停在哪。",
      ),
    );
  }
  if (!isStaticRoute && route === "fl2va" && outputUsage.use && duration < 2) {
    issues.push(
      record(
        "tail-frame-too-short",
        "尾帧接力镜头短于 2s，动作没有起-落空间，也抽不出稳定尾帧；至少给 2s，或改成静态微动。",
      ),
    );
  }
  if (FAST_CAMERA.test(String(shot.camera_move || ""))) {
    suggestions.push(
      record(
        "camera-energy-unknown",
        "production_profile 没有声明运镜能量上限；先用稳定推拉/横移，避免甩镜和快速变焦。",
      ),
    );
  }
  if (outputUsage.videoUse && estBeats > 2 && Number.isFinite(maxBeats)) {
    suggestions.push(
      record(
        "ref2va-beat-compression",
        `Ref2VA 的 action 建议只留 1 个主节拍 + 1 个微动；现在是 ${estBeats} 段，尾段参考只有 ${budget.reference_video_max_seconds ?? 3}s 可借。`,
      ),
    );
  }
  // 尾段参考是从上一镜“可用段末尾”截出来的：上一镜本身太短，
  // 能借到的运动窗口就不完整，分镜里的“借这一段”会落空。
  if (outputUsage.videoUse === "motion_structure" && previousShot) {
    const window = Number(budget.reference_video_max_seconds) || 3;
    const previousDuration = Number(previousShot.duration || 0);
    if (previousDuration > 0 && previousDuration < window) {
      suggestions.push(
        record(
          "ref2va-reference-window-short",
          `本镜要借上一镜 ${window}s 尾段，但 ${previousShot.shot_id || "上一镜"} 只有 ${previousDuration}s；参考窗口不完整，建议加长上一镜或把 link.mode 改成 action-gap。`,
        ),
      );
    }
  }
  if (mixedMissingRoute.length && shotId === mixedMissingRoute[0]) {
    issues.push(
      record(
        "mixed-missing-video-route",
        `混排项目缺少 video_route 的镜头：${mixedMissingRoute.join("、")}。每镜必须写明 fl2va 或 ref2va，否则三条工作线路和分镜没有对应关系。`,
      ),
    );
  }

  return {
    shot_id: shotId,
    scene_id: shot.scene_id || null,
    output_spec: outputSpec,
    video_route: isStaticRoute ? null : route,
    route_reason: routeInfo.reason,
    route_model: isStaticRoute ? null : routeModel(route),
    prompt_adapter: promptProfile
      ? {
          id: promptProfile.id,
          token: promptProfile.token,
          version: promptProfile.version,
          basis: promptProfile.basis,
          status: promptProfile.spec_status,
          source: promptProfile.spec_source,
          digest: promptProfile.spec_digest,
        }
      : null,
    prompt_language: languageState
      ? promptLanguageRecord(languageState)
      : null,
    reference_intent: referenceCheck.intents,
    keyframe_required: keyframe.level === "required",
    keyframe_reason: keyframe.reason,
    link_mode: shot.link?.mode || null,
    anchor: shot.link?.anchor || null,
    duration,
    max_shot_seconds: Number.isFinite(maxSeconds) ? maxSeconds : null,
    action_beats_source: explicitBeats ? "declared" : "estimated",
    est_beats: estBeats,
    max_beats: Number.isFinite(maxBeats) ? maxBeats : null,
    previous_output_use: outputUsage.use,
    previous_output_reason: outputUsage.reason,
    reference_video_supported: referenceVideoSupported,
    next_output_use: index + 1 < shots.length
      ? videoLink(shots[index + 1], isStaticRoute ? "static" : resolveShotVideoRoute(shots[index + 1], segmentLinkMode).route, shot, linkLimits).use
      : false,
    directing_fields: directingCoverage(shot),
    must_hit: normalizeMustHit(shot),
    issues,
    suggestions,
  };
});

const shotHardCount = reportShots.filter((shot) => shot.issues.length > 0).length;
const hardCount = shotHardCount + (projectIssues.length ? 1 : 0);
const suggestionCount = reportShots.reduce(
  (total, shot) => total + shot.suggestions.length,
  0,
);
const payload = {
  generated_at: new Date().toISOString(),
  project,
  route: profileRoute || null,
  segment_link_mode: segmentLinkMode,
  // 审计与渠道合同绑定：渠道一换，这份报告就不能再当作盖章依据。
  channel_contract_digest: channelContractOf(config, project).digest,
  storyboard_digest: storyboardDigestOf(board),
  script_digest: scriptDigest,
  dialogue_coverage: {
    ...dialogueCoverage,
    script_digest: scriptDigest,
    storyboard_digest: storyboardDigestOf(board),
  },
  output_spec: outputSpec,
  platform_guidance: platformPrompt(config),
  project_issues: projectIssues,
  prompt_specs: promptSpec,
  prompt_language_policy: promptLanguagePolicyValue,
  profile_source: config.production_profile ? "project" : "channel-plan",
  profile_warnings: profileWarnings,
  summary: {
    shots: reportShots.length,
    shots_with_hard_issues: shotHardCount,
    project_issues: projectIssues.length,
    suggestions: suggestionCount,
    estimated_beats: reportShots.filter(
      (shot) => shot.action_beats_source === "estimated",
    ).length,
    shots_with_directing: reportShots.filter((shot) => shot.directing_fields > 0).length,
    shots_with_must_hit: reportShots.filter((shot) => shot.must_hit.length > 0).length,
  },
  shots: reportShots,
};

ensureDir(path.dirname(outFile));
fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

const md = `# 分镜提示词审计

- 生成时间：${payload.generated_at}
- 项目：\`${project}\`
- 路线：${payload.route}（${payload.segment_link_mode}）
- 约束来源：${payload.profile_source}
- 画幅/分辨率：${payload.output_spec?.aspect || "未确认"} / ${payload.output_spec?.resolution || "未确认"}${payload.output_spec?.width ? `（${payload.output_spec.width}x${payload.output_spec.height}）` : ""}
- 画幅提示词约束：${payload.platform_guidance || "未配置"}
- 配置提醒：${profileWarnings.length ? profileWarnings.join("；") : "无"}
- 镜头：${payload.summary.shots} 个；有硬问题 ${payload.summary.shots_with_hard_issues} 个；建议 ${payload.summary.suggestions} 条
- 导演字段：${payload.summary.shots_with_directing}/${payload.summary.shots} 个镜头写了 directing
- 台词覆盖：${payload.dialogue_coverage.covered_lines}/${payload.dialogue_coverage.total_lines} 句；${payload.dialogue_coverage.passed ? "通过" : `未通过（${payload.dialogue_coverage.errors.length} 条冲突）`}
- MUST-HIT：${payload.summary.shots_with_must_hit}/${payload.summary.shots} 个镜头写了逐镜验收清单
- 节拍数为规划估算（每 5 秒 1 个、封顶 6），不是模型保证

| 镜头 | 路线 | 模型 | 首帧要求 | 时长/上限 | 节拍/上限 | 导演字段 | 硬问题 | 建议 |
|---|---|---|---|---|---|---|---|---|
${reportShots
  .map(
    (shot) =>
      `| ${shot.shot_id} | ${shot.video_route || "-"} | ${shot.route_model || "-"} | ${shot.keyframe_required ? "必须" : "建议"} | ${shot.duration}s / ${shot.max_shot_seconds ?? "-"}s | ${shot.est_beats}${shot.action_beats_source === "estimated" ? "*" : ""} / ${shot.max_beats ?? "-"} | ${shot.directing_fields} | ${shot.issues.length} | ${shot.suggestions.length} |`,
  )
  .join("\n")}

${reportShots
  .filter((shot) => shot.issues.length || shot.suggestions.length)
  .map(
    (shot) => `## ${shot.shot_id}

${shot.issues.map((item) => `- [硬] ${item.message}`).join("\n")}
${shot.suggestions.map((item) => `- [建议] ${item.message}`).join("\n")}`.trim(),
  )
  .join("\n\n")}

${projectIssues.length ? `## 项目级硬问题\n\n${projectIssues.map((item) => `- [硬] ${item.message}`).join("\n")}` : ""}

* 带 \\* 的节拍数由 action 文本估算；在分镜里写 \`action_beats\` 可直接覆盖。
`;
const mdFile = /\.json$/i.test(outFile)
  ? outFile.replace(/\.json$/i, ".md")
  : `${outFile}.md`;
fs.writeFileSync(mdFile, md, "utf8");

if (args.json) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(`分镜审计：${outFile}`);
  console.log(`可读报告：${mdFile}`);
  console.log(
    `镜头 ${payload.summary.shots} 个；有硬问题 ${shotHardCount} 个；项目级硬问题 ${projectIssues.length} 个；建议 ${suggestionCount} 条`,
  );
  for (const shot of reportShots) {
    for (const item of shot.issues) {
      console.error(`${shot.shot_id}: [${item.code}] ${item.message}`);
    }
  }
}

// 审计通过即盖章：把“这份分镜已按当前模型复核”的事实写进分镜本身。
// 盖章失败必须阻断：没有章的定稿下游一律不用，不能把审计 0 当成可交付。
if (hardCount === 0 && !args.draft) {
  try {
    const sealed = sealStoryboard(project, boardFile, board, {
      reviewedNote: args["confirm-reviewed"] === true ? null : args["confirm-reviewed"] || null,
    });
    if (sealed && !args.json) {
      console.log(`已按当前渠道封印分镜：${sealed.route} / ${sealed.digest}`);
    }
  } catch (error) {
    console.error(`分镜封印失败，不能作为定稿推进：\n${error.message}`);
    process.exit(2);
  }
}
process.exit(hardCount > 0 ? 2 : 0);
