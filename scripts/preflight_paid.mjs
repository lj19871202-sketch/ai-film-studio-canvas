#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { channelGate, storyboardContractProblems } from "./lib/channel-gate.mjs";
import {
  dialogueIdsOf,
  lipSyncCapabilityOf,
  resolveLipSync,
} from "./lib/lip-sync.mjs";
import { resolveShotAudioReferences } from "./lib/audio-reference.mjs";
import { voiceAcceptanceProblems } from "./lib/audio-readiness.mjs";
import { episodeScope, scopedShotIds } from "./lib/episode-scope.mjs";
import {
  audioReferenceLimit,
  imageReferenceLimit,
  resolveShotVideoRoute,
  videoLink,
} from "./lib/video-modes.mjs";
import { ref2vaLimits } from "./lib/model-prompt-adapter.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { textStrategyOf } from "./lib/text-strategy.mjs";
import { creationGateProblems } from "./lib/creation-gates.mjs";
import { assertCanvasBoardFresh } from "./lib/canvas-board.mjs";
import { enforceDirectingGates } from "./lib/directing-gates.mjs";
import { normalizeResolution } from "./lib/output-spec.mjs";

/**
 * 付费前静态预检：只读本地文件，不连 Toonflow、不计费。
 *
 * 拦的是“生成出来一定返工”的硬冲突：模型没验证口型却要求
 * lipsync、固定机位却写了推近、参考数超过模型声明、镜头超过
 * 单镜档位、文字策略与分镜冲突。其余只给建议，不阻断。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/preflight_paid.mjs --project <项目目录> [选项]

在第一次 --allow-paid 之前运行。只读本地文件，不调用 API、不计费。

  --board <相对路径>   分镜文件，默认 04_storyboard/storyboard.json
  --shots <S001,S002>  只检查指定镜头；默认全量
  --stage <frames|videos> 生成阶段；videos 才检查配音前置闸门
  --strict             把建议也当失败

退出码：0 = 通过；2 = 有硬冲突；1 = 输入缺失。`);
  process.exit(0);
}
for (const flag of ["project", "board", "shots", "stage"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(String(args.project || ""));
if (!args.project || !fs.existsSync(project)) {
  console.error("缺少 --project，或项目目录不存在。用 --help 看用法。");
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const config = readJson(path.join(project, "00_producer/project.json"), {});
const boardFile = path.resolve(
  project,
  args.board || "04_storyboard/storyboard.json",
);
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}
const board = readJson(boardFile, {});
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (!shots.length) {
  console.error("storyboard.json 没有镜头。");
  process.exit(1);
}

const script = readJson(path.join(project, "02_script/script.json"), {
  lines: [],
});
const lines = new Map(
  (Array.isArray(script) ? script : script?.lines || []).map((line) => [
    String(line.line_id || ""),
    line,
  ]),
);
const voiceManifest = readJson(
  path.join(project, "05_audio/voice-manifest.json"),
  null,
);
const channelPlan = readJson(
  path.join(project, config.plan_file || "00_producer/channel-plan.json"),
  null,
);
// channel-plan.json 用 `modes` 保存扁平能力，Toonflow 原始模型用 `mode`。
// 预检按前者读，必须转换成后者，否则所有参考上限都会被误判成 0。
const planModels = (channelPlan?.video?.models || []).map((item) => ({
  ...item,
  mode: Array.isArray(item.mode) ? item.mode : item.modes || item.mode_groups || [],
}));
const textStrategy = textStrategyOf(config, board);
const segmentLinkMode = String(
  config.segment_link_mode ||
    config.production_profile?.segment_link_mode ||
    "tail-frame",
)
  .trim()
  .toLowerCase();
const rules = config.storyboard_rules || {};

const wanted = args.shots
  ? new Set(
      String(args.shots)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    )
  : null;

const errors = [];
const scope = episodeScope(project, args.episode);
if (scope) scopedShotIds(scope, args.shots);
if (args.stage === "videos") errors.push(...voiceAcceptanceProblems(project, scope));
const warnings = [];
let ref2vaNoVideoRefCount = 0;
const creation = creationGateProblems(project, config);
errors.push(...creation.problems);
warnings.push(...creation.warnings);
try {
  assertCanvasBoardFresh(project, { context: "付费生成" });
} catch (error) {
  errors.push(error.message);
}
const directing = enforceDirectingGates(project, shots, { context: "付费生成" });
errors.push(...directing.problems);
warnings.push(...directing.warnings);

const gate = channelGate(project);
if (!gate.confirmed) {
  errors.push(
    `渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：先跑 plan_channels.mjs 并让用户选定。`,
  );
}
for (const problem of storyboardContractProblems(board, config, project)) {
  errors.push(`分镜封印：${problem}`);
}

function modelOf(spec) {
  if (!spec) return null;
  return planModels.find((item) => item.spec === spec) || null;
}

function declaredSpec(shot, route) {
  if (route === "fl2va") {
    return (
      config.channels?.video_model_fl2va ||
      config.channels?.video_model ||
      null
    );
  }
  return (
    config.channels?.video_model_ref2va ||
    config.channels?.video_model ||
    null
  );
}

function texts(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  const text = String(value ?? "").trim();
  return text ? [text] : [];
}

/**
 * 剧本台词解析：优先按 line_id 找；找不到时接受分镜自带的 dialogue
 * 字符串或对象。缺 speaker_id 但在单角色镜头里，仍可推出唯一说话人；
 * 多角色镜头缺 speaker_id 会被判歧义，这正是要拦的情况。
 */
function spokenLinesOf(shot) {
  const ids = dialogueIdsOf(shot);
  const found = ids.map((lineId) => lines.get(String(lineId))).filter(Boolean);
  if (found.length) return found;
  const inline = Array.isArray(shot.dialogue)
    ? shot.dialogue
    : shot.dialogue
      ? [shot.dialogue]
      : [];
  return inline
    .map((item, index) =>
      typeof item === "string"
        ? { line_id: `${shot.shot_id || "S"}-L${index + 1}`, text: item }
        : item,
    )
    .filter(Boolean);
}

const linkLimits = ref2vaLimits(config, channelPlan);
for (const [index, shot] of shots.entries()) {
  if (scope && !scope.ids.has(shot.shot_id)) continue;
  const id = String(shot.shot_id || shot.id || "(未命名)");
  if (wanted && !wanted.has(id)) continue;
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  const route = routeInfo.route;
  const spec = declaredSpec(shot, route);
  if (!spec) errors.push(`${id}：当前路线没有已确认的视频模型，不能估算参考预算。`);
  const model = modelOf(spec);
  const shotLines = spokenLinesOf(shot);
  const audioList = resolveShotAudioReferences(project, shot);
  if (audioList.error) errors.push(`${id}：${audioList.error}`);
  const audioRefs = audioList.references || [];

  if (!route) {
    errors.push(
      `${id}：video_route "${shot.video_route || ""}" 无效，只能是 fl2va / ref2va。`,
    );
    continue;
  }
  if (!model) {
    warnings.push(
      `${id}：channel-plan.json 里找不到模型 ${spec || "(空)"} 的声明，无法核对参考数与时长上限。`,
    );
  }

  const audioLimit = model ? audioReferenceLimit(model) : null;
  if (audioRefs.length && audioLimit !== null && audioRefs.length > audioLimit) {
    errors.push(
      `${id}：声明了 ${audioRefs.length} 段音频参考，但 ${spec} 只支持 ${audioLimit} 段；删到上限内。`,
    );
  }
  const lipsyncRefs = audioRefs.filter((audio) => audio.use === "lipsync");
  if (lipsyncRefs.length) {
    const capability = lipSyncCapabilityOf(model);
    if (capability !== true) {
      warnings.push(
        `${id}：声明了 lipsync 音频参考，但 ${spec || "该模型"} 未验证唇形驱动；运行时会被降级为 timbre，不要按“严格对口型”验收。`,
      );
    }
  }

  const duration = Number(shot.gen_duration || shot.duration || 0);
  if (model && duration > 0) {
    const resolution = String(
      config.channels?.resolution ||
        config.production_profile?.resolution ||
        "",
    )
      .trim()
      .toLowerCase();
    const resolutionTier = normalizeResolution(resolution);
    const entries = model.duration_resolution || [];
    const exact = resolution
      ? entries.filter((entry) =>
          (entry.resolution || []).some(
            (item) => String(item || "").trim().toLowerCase() === resolution,
          ),
        )
      : [];
    const tier = resolution && !exact.length
      ? entries.filter((entry) =>
          (entry.resolution || []).some(
            (item) => {
              const text = String(item || "").trim();
              return Boolean(text && resolutionTier && normalizeResolution(text) === resolutionTier);
            },
          ),
        )
      : [];
    const scoped = exact.length ? exact : tier;
    const maxSeconds = Math.max(
      0,
      ...(scoped.length ? scoped : entries).flatMap((entry) =>
        (entry.duration || []).map(Number),
      ),
    );
    if (maxSeconds && duration > maxSeconds) {
      errors.push(
        `${id}：镜头 ${duration}s 超过 ${spec} 的最长 ${maxSeconds}s；改时长或换模型。`,
      );
    }
  }

  const cameraMove = String(shot.camera_move || "").trim();
  const cameraText = [
    cameraMove,
    ...texts(shot.action),
    ...texts(shot.directing?.camera),
    ...texts(shot.directing?.framing),
  ].join(" ");
  const lockedCamera = /固定|不动|static|locked|定机位/i.test(cameraMove);
  // “全程不推近”“禁止推进”不是推镜指令，不能因为出现关键词就误报。
  const pushMove =
    /(?:推近|推进|推镜|拉近|zoom\s*in|dolly\s*in)/i.test(cameraText) &&
    !/(?:不|禁止|不要|避免|勿|别)\s*(?:再|做|要|使用|加入)?\s*(?:推近|推进|推镜|拉近|zoom\s*in|dolly\s*in)/i.test(
      cameraText,
    );
  if (lockedCamera && pushMove) {
    errors.push(
      `${id}：机位写“${cameraMove}”，但动作/导演字段里有推近；模型会按文字推镜，必须删掉推近或改成固定构图。`,
    );
  }

  if (textStrategy === "in_image") {
    const planned = texts(shot.in_image_text);
    if (!planned.length && shot.printed_text) {
      warnings.push(
        `${id}：文字策略是 in_image，但没有 in_image_text；只有 printed_text 会被当作道具本体字保留，其余标题仍需后期。`,
      );
    }
  } else if (textStrategy === "none" && shot.printed_text) {
    errors.push(
      `${id}：文字策略 none 与 printed_text 冲突；要么保留道具字并改 post，要么删 printed_text。`,
    );
  }

  // 参考预算：只算已存在的文件，避免把尚未生成的首帧算成超限。
  const usage = videoLink(shot, route, shots[index - 1], linkLimits);
  if (usage.error) errors.push(`${id}：${usage.error}`);
  const imageLimit = route === "ref2va" ? linkLimits?.image ?? null : model ? imageReferenceLimit(model) : null;
  const singleFrame = usage.imageRelay || (route === "ref2va" && imageLimit === 1 && findFrameFile(project, id));
  const imageCount = singleFrame ? 1 : Array.isArray(shot.references) ? shot.references.length : 0;
  if (imageLimit !== null && imageCount > imageLimit) {
    errors.push(
      `${id}：references 有 ${imageCount} 张，超过 ${spec} 的 imageReference:${imageLimit}；按角色→道具→场景截断。`,
    );
  }
  if (usage.imageOnly && linkLimits) ref2vaNoVideoRefCount += 1;

  const lip = resolveLipSync({
    shot,
    spokenLines: shotLines,
    voiceManifest,
    nativeAudio: null,
    audioReferences: audioRefs,
    lipSyncCapability: lipSyncCapabilityOf(model),
    rules,
  });
  if (lip.ambiguous) {
    errors.push(
      `${id}：多人可见对白未写 visible_mouth_owner；同一镜只能一人动嘴。`,
    );
  }
}

if (ref2vaNoVideoRefCount > 0) {
  warnings.push(
    `${ref2vaNoVideoRefCount} 个 Ref2VA 镜头：模型未声明 videoReference（参考视频为可选），将改用本镜计划首帧/参考图重新锚定，不截上一镜尾段；如需更强运动衔接可换声明 videoReference 的模型。`,
  );
}

for (const item of errors) console.error(`错误：${item}`);
for (const item of warnings) console.warn(`提示：${item}`);

const strictFailed = args.strict && warnings.length > 0;
if (errors.length || strictFailed) {
  console.error(
    `\n付费前预检未通过：${errors.length} 个硬冲突，${warnings.length} 个建议。修完再提交生成。`,
  );
  process.exit(2);
}
console.log(
  `\n付费前预检通过：${shots.length} 镜，0 个硬冲突，${warnings.length} 个建议。`,
);
