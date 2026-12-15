#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { storyboardDigestOf } from "./lib/channel-gate.mjs";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  groupSegments,
  normalizeStoryboardRules,
  validateStoryboardRules,
} from "./lib/storyboard-rules.mjs";
import {
  assertRef2VABinding,
  assertTailBinding,
  videoLink,
  resolveShotVideoRoute,
  selectRef2VAMode,
  selectVideoMode,
} from "./lib/video-modes.mjs";
import { buildProductionProfile } from "./lib/production-profile.mjs";
import { channelConfirmed } from "./lib/channel-gate.mjs";

/**
 * 生成前的镜头衔接规划闸门：只读分镜，检查每两镜之间的连接声明是否成立，
 * 输出 continuity-plan.json。不建节点、不生图、不计费。
 *
 * 它只做结构校验。end_state 与 start_state 的语义是否真的接得上，属于导演判断，
 * 脚本不做关键词猜测——那会产出大量假阳性，比不检查更糟。
 */

import { ref2vaLimits } from "./lib/model-prompt-adapter.mjs";

const MODES = new Set(["open", "action-continuous", "image-relay", "video-continuation", "action-gap", "match-cut", "hard-cut"]);
const ANCHORS = new Set(["tail-frame", "new-composition", "none"]);
const SEGMENT_LINK_MODES = new Set(["tail-frame", "ref2va", "mixed", "parallel"]);
const REFERENCE_SOURCES = new Set(["previous-output", "master", "reanchor", "none"]);

// 每种连接方式允许的锚点：尾帧接力只对动作真的延续的镜头有意义。
const ALLOWED_ANCHORS = {
  open: new Set(["new-composition", "none"]),
  "action-continuous": new Set(["tail-frame"]),
  "image-relay": new Set(["new-composition"]),
  "video-continuation": new Set(["new-composition"]),
  "action-gap": new Set(["tail-frame", "new-composition"]),
  "match-cut": new Set(["new-composition"]),
  "hard-cut": new Set(["none", "new-composition"]),
};

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help && !args.project) {
  console.log(`用法：node scripts/plan_continuity.mjs --project <项目目录> [--storyboard <相对路径>]

只读分镜，检查相邻镜头的衔接声明，输出 04_storyboard/continuity-plan.json。
不生成任何媒体，不产生费用。

每个镜头（首镜除外）需要一个 link 对象：
  mode       open | action-continuous | image-relay | video-continuation | action-gap | match-cut | hard-cut
  from       上一镜 shot_id，必须与分镜顺序一致
  anchor     tail-frame | new-composition | none
  reason     为什么这样接
  gap        action-gap 必填：两镜之间缺什么动作
  match_on   match-cut 必填：靠什么匹配（构图/运动方向/颜色/形状）

  --out <相对路径>    报告路径，默认 04_storyboard/continuity-plan.json
  --draft             渠道未确认时只做草稿校验；不跳过衔接与制作约束检查

退出码：0 通过，1 输入错误，2 存在衔接冲突。`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/plan_continuity.mjs --project <项目目录> [--storyboard <相对路径>]

只读分镜，检查相邻镜头的衔接声明，输出 04_storyboard/continuity-plan.json。
不生成任何媒体，不产生费用。

每个镜头（首镜除外）需要一个 link 对象：
  mode       open | action-continuous | image-relay | video-continuation | action-gap | match-cut | hard-cut
  from       上一镜 shot_id，必须与分镜顺序一致
  anchor     tail-frame | new-composition | none
  reason     为什么这样接
  gap        action-gap 必填：两镜之间缺什么动作
  match_on   match-cut 必填：靠什么匹配（构图/运动方向/颜色/形状）

  --draft             渠道未确认时只做草稿校验；不跳过衔接与制作约束检查

退出码：0 通过，1 输入错误，2 存在衔接冲突。`);
  process.exit(1);
}
for (const flag of ["allow-unplanned", "no-rules"]) {
  if (args[flag] !== undefined) {
    console.error(`--${flag} 已移除：正式分镜不能跳过衔接声明或节奏规则；请补齐后重跑。`);
    process.exit(1);
  }
}

const boardFile = path.resolve(
  project,
  String(args.storyboard || "04_storyboard/storyboard.json"),
);
if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    console.error(`读取失败 ${file}：${error.message}`);
    process.exit(1);
  }
}

const board = readJson(boardFile, null);
const shots = (Array.isArray(board) ? board : board?.shots) || [];
if (!Array.isArray(shots) || shots.length === 0) {
  console.error("storyboard.json 没有镜头，先写分镜。");
  process.exit(1);
}

const bible = readJson(path.join(project, "03_direction/visual-bible.json"), {});
const config = readJson(path.join(project, "00_producer/project.json"), {});
const script = readJson(path.join(project, "02_script/script.json"), { lines: [] });
const lines = Array.isArray(script) ? script : script.lines || [];
const draft = Boolean(args.draft);
const channelPlanFile = path.join(project, config.plan_file || "00_producer/channel-plan.json");
const channelPlan = readJson(channelPlanFile, null);
const linkLimits = ref2vaLimits(config, channelPlan);
const configuredRoute =
  String(config.channels?.route || "").trim().toUpperCase() || null;
function planModel(models, spec) {
  if (!spec) return null;
  return (models || []).find((item) => item.spec === spec) || null;
}
const fallbackProductionProfile = channelPlan
  ? buildProductionProfile({
      route: configuredRoute || channelPlan.route,
      segmentLink:
        config.segment_link_mode ||
        channelPlan.production_profile?.segment_link_mode ||
        "parallel",
      image: planModel(channelPlan.image?.models, channelPlan.image?.selected),
      video: planModel(channelPlan.video?.models, channelPlan.video?.selected),
      videoFl2va: planModel(
        channelPlan.video?.models,
        channelPlan.video?.selected_fl2va,
      ),
      videoRef2va: planModel(
        channelPlan.video?.models,
        channelPlan.video?.selected_ref2va,
      ),
      resolution:
        config.channels?.resolution ||
        config.production_profile?.resolution ||
        channelPlan?.production_profile?.resolution ||
        "720P",
      generatedAt: new Date().toISOString(),
    })
  : null;
const productionProfile =
  config.production_profile ||
  channelPlan?.production_profile ||
  fallbackProductionProfile;
const profileFallbackUsed =
  !config.production_profile &&
  !channelPlan?.production_profile &&
  Boolean(fallbackProductionProfile);
const channelStatus = channelConfirmed(config) ? "confirmed" : "pending";
const errors = [];
const warnings = [];
const links = [];
if (profileFallbackUsed) {
  warnings.push(
    "project.json 缺少 production_profile，已从 channel-plan.json 临时推导；重跑 plan_channels.mjs 固化。",
  );
}
if (channelStatus !== "confirmed" && !draft) {
  errors.push(
    "渠道未确认：先跑 plan_channels.mjs 选定路线与模型；只做草稿校验加 --draft。",
  );
}
const segmentLinkMode = String(config.segment_link_mode || "parallel").trim().toLowerCase();
if (!SEGMENT_LINK_MODES.has(segmentLinkMode)) {
  errors.push(
    `segment_link_mode "${segmentLinkMode}" 无效，只能是 ${[...SEGMENT_LINK_MODES].join(" / ")}`,
  );
}
let rulesCheck = null;
{
  const declaredRules = config.storyboard_rules || bible.storyboard_rules;
  if (!declaredRules) {
    errors.push("项目未配置 storyboard_rules：先由 new_project.mjs 补齐，再校验分镜节奏。");
  } else {
    try {
      const rules = normalizeStoryboardRules(declaredRules);
      // 已生成配音时按真实时长判，不再用字数估算；没生成才退回估算。
      const voiceManifest = readJson(
        path.join(project, "05_audio/voice-manifest.json"),
        null,
      );
      const voiceDurations = new Map(
        (voiceManifest?.lines || [])
          .filter((line) => line?.line_id && Number(line.duration) > 0)
          .map((line) => [String(line.line_id), Number(line.duration)]),
      );
      rulesCheck = validateStoryboardRules({ shots, lines, rules, voiceDurations });
      errors.push(...rulesCheck.errors);
      warnings.push(...rulesCheck.warnings);
    } catch (error) {
      errors.push(`storyboard_rules：${error.message}`);
    }
  }
}
const sameSet = (a, b) => {
  const left = [...new Set((a || []).map(String))].sort();
  const right = [...new Set((b || []).map(String))].sort();
  return left.length === right.length && left.every((item, index) => item === right[index]);
};
const trim = (value) => String(value ?? "").trim();
let outputChainDepth = 0;

shots.forEach((shot, index) => {
  const id = trim(shot.shot_id) || `#${index + 1}`;
  const prev = index > 0 && String(shot.episode_id ?? 1) === String(shots[index - 1].episode_id ?? 1) ? shots[index - 1] : null;
  const prevId = prev ? trim(prev.shot_id) || `#${index}` : null;
  const link = shot.link && typeof shot.link === "object" ? shot.link : null;
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  const videoRoute = routeInfo.route;
  const fail = (message) => errors.push(`${id}：${message}`);
  const warn = (message) => warnings.push(`${id}：${message}`);

  if (routeInfo.reason === "invalid") {
    fail(
      `video_route "${shot.video_route}" 无效，只能是 fl2va / ref2va（兼容 tail-frame / reference-video）`,
    );
  } else if (String(shot.video_route ?? "").trim() && segmentLinkMode !== "mixed") {
    fail("video_route 只在 segment_link_mode=mixed 时启用；先改项目策略，或删掉该镜的覆盖字段");
  } else if (segmentLinkMode === "mixed" && routeInfo.reason.startsWith("inferred-")) {
    warn(
      `未写 video_route，已按 link.anchor 推断为 ${videoRoute}；关键镜头建议显式写死控制目标`,
    );
  }

  if (!trim(shot.start_state)) warn("缺少 start_state，首帧没有明确起点");
  if (!trim(shot.end_state)) warn("缺少 end_state，下一镜无法判断能否承接");
  if (!trim(shot.action)) warn("缺少 action");
  // 长镜头里动作容易在中段跑偏或提前收尾；一个文本中段锚点能让提示词和
  // 验收都有落点。短镜头不强求。
  if (Number(shot.duration || 0) >= 8 && !trim(shot.mid_state)) {
    warn(`镜头 ${shot.duration}s 较长，建议写 mid_state：动作过半时应达到的状态`);
  }

  if (!link) {
    const message = "未声明 link，衔接方式未规划";
    fail(message);
    links.push({
      shot_id: id,
      from: prevId,
      mode: null,
      anchor: null,
      video_route: videoRoute,
      route_reason: routeInfo.reason,
      status: "invalid",
    });
    return;
  }

  const mode = trim(link.mode);
  const anchor = trim(link.anchor) || (index === 0 ? "none" : "new-composition");
  const from = trim(link.from);

  if (!MODES.has(mode)) {
    fail(`link.mode "${mode}" 无效，只能是 ${[...MODES].join(" / ")}`);
    links.push({
      shot_id: id,
      from: prevId,
      mode: mode || null,
      anchor: anchor || null,
      video_route: videoRoute,
      route_reason: routeInfo.reason,
      status: "invalid",
    });
    return;
  }
  if (!ANCHORS.has(anchor)) {
    fail(`link.anchor "${anchor}" 无效，只能是 ${[...ANCHORS].join(" / ")}`);
  } else if (!ALLOWED_ANCHORS[mode].has(anchor)) {
    fail(
      `${mode} 不允许 anchor "${anchor}"，只能是 ${[...ALLOWED_ANCHORS[mode]].join(" / ")}`,
    );
  }

  if (!prev) {
    if (mode !== "open") fail(`首个镜头必须是 open，当前是 ${mode}`);
    if (from) fail("首个镜头不应有 link.from");
  } else {
    if (mode === "open") fail("open 只能用于首个镜头");
    if (!from) fail("缺少 link.from，必须写明承接哪一镜");
    else if (from !== prevId) {
      fail(`link.from "${from}" 与上一镜 "${prevId}" 不一致；跨镜跳跃必须拆成显式镜头`);
    }
  }

  if (!trim(link.reason)) fail("缺少 link.reason，说明为什么这样接");
  if (
    trim(link.reference_source) &&
    !REFERENCE_SOURCES.has(trim(link.reference_source).toLowerCase())
  ) {
    fail(
      `link.reference_source "${link.reference_source}" 无效，只能是 previous-output / master / reanchor / none`,
    );
  }

  const outputUsage = videoLink(
    { ...shot, link: { ...link, mode, anchor } },
    videoRoute,
    prev,
    linkLimits,
  );
  if (outputUsage.error) fail(outputUsage.error);
  if (videoRoute === "fl2va" && anchor === "tail-frame") {
    if (outputUsage.reason === "scene-reanchor") {
      fail(
        "尾帧接力不能跨场景；请把 video_route 改成 ref2va，或把 anchor 改成 new-composition 并从本镜计划首帧重新起幅",
      );
    } else if (outputUsage.reason === "master-reanchor") {
      fail(
        "link.reference_source=master 与 anchor=tail-frame 冲突；重新锚定镜头要把 anchor 改成 new-composition",
      );
    }
  }
  if (outputUsage.use) {
    outputChainDepth += 1;
    if (outputChainDepth > 3) {
      fail(
        `连续 ${outputChainDepth} 镜沿用上一镜输出，超过链深度硬上限 3；在这一镜写 link.reference_source="master" 并用本镜计划首帧重新锚定`,
      );
    } else if (outputChainDepth > 2) {
      warn(
        `连续 ${outputChainDepth} 镜沿用上一镜输出，已超过默认链深度 2；建议下一镜 reference_source="master" 重新锚定，避免身份/服装漂移继续传播`,
      );
    }
  } else {
    outputChainDepth = 0;
  }

  if (videoRoute === "ref2va" && anchor === "tail-frame") {
    fail(
      "Ref2VA 不能把上一镜尾帧当强首帧；要严格尾帧接力请把 video_route 改成 fl2va，或把 anchor 改成 new-composition",
    );
  }
  if (videoRoute === "ref2va" && mode === "action-continuous") {
    fail("action-continuous 要求 FL2VA 尾帧接力；不要让 Ref2VA 承担动作无缝连续");
  }
  // parallel 根本不抽上一镜尾帧：这里声明 action-continuous 是假的执行承诺，
  // 到生成阶段只会各镜独立起幅，接缝必然断。必须改衔接方式，不能只警告。
  if (segmentLinkMode === "parallel" && mode === "action-continuous") {
    fail(
      "项目 segment_link_mode=parallel 不抽上一镜尾帧，不能声明 action-continuous；改成 action-gap / hard-cut，或先把项目改成 tail-frame / mixed 并选能钉首帧的模型",
    );
  }
  if (segmentLinkMode === "parallel" && anchor === "tail-frame") {
    fail(
      "项目 segment_link_mode=parallel 不执行尾帧接力，link.anchor 不能写 tail-frame；改成 new-composition，或先改项目衔接策略",
    );
  }

  if (mode === "action-continuous") {
    if (trim(shot.scene_id) !== trim(prev?.scene_id)) {
      fail(
        `action-continuous 要求同一场景，但本镜 ${trim(shot.scene_id) || "未写"} 与上一镜 ${
          trim(prev?.scene_id) || "未写"
        } 不同；改硬切或补过渡镜`,
      );
    }
    if (!sameSet(shot.characters, prev?.characters)) {
      fail(
        `action-continuous 要求出场角色一致；上一镜 [${(prev?.characters || []).join(",")}] 本镜 [${(
          shot.characters || []
        ).join(",")}]`,
      );
    }
  }

  if (mode === "action-gap" && !trim(link.gap)) {
    fail("action-gap 必须写 link.gap：两镜之间缺哪个动作");
  }

  if (mode === "match-cut") {
    if (!trim(link.match_on)) {
      fail("match-cut 必须写 link.match_on：靠构图、运动方向、颜色还是形状匹配");
    }
    if (trim(shot.scene_id) === trim(prev?.scene_id)) {
      warn("match-cut 通常用于换景/换时空；同场景内可考虑 action-continuous");
    }
  }

  // 同场景换机位本身就是常规硬切，不该报警。只有场景、角色、景别、运镜全同
  // 才像是重复切同一个 setup，值得确认。
  if (
    mode === "hard-cut" &&
    trim(shot.scene_id) === trim(prev?.scene_id) &&
    sameSet(shot.characters, prev?.characters) &&
    trim(shot.shot_size) === trim(prev?.shot_size) &&
    trim(shot.camera_move) === trim(prev?.camera_move)
  ) {
    warn("hard-cut 但场景、角色、景别、运镜都与上一镜相同，确认不是误切");
  }

  links.push({
    shot_id: id,
    from: prevId,
    mode,
    anchor,
    reason: trim(link.reason),
    ...(trim(link.gap) ? { gap: trim(link.gap) } : {}),
    ...(trim(link.match_on) ? { match_on: trim(link.match_on) } : {}),
    ...(trim(link.reference_source)
      ? { reference_source: trim(link.reference_source) }
      : {}),
    video_route: videoRoute,
    route_reason: routeInfo.reason,
    uses_previous_output: outputUsage.use,
    reference_video_use: outputUsage.videoUse || null,
    previous_output_reason: outputUsage.reason,
    output_chain_depth: outputUsage.use ? outputChainDepth : 0,
    tail_frame_ok:
      videoRoute === "fl2va" &&
      mode === "action-continuous" &&
      anchor === "tail-frame",
    status: errors.some((item) => item.startsWith(`${id}：`)) ? "invalid" : "ok",
  });
});

const profileRoute =
  configuredRoute ||
  String(productionProfile?.route || "").trim().toUpperCase() ||
  null;
if (channelStatus === "confirmed" && profileRoute === "A" && !productionProfile) {
  const message =
    "渠道已确认但缺少 production_profile；重跑 plan_channels.mjs 生成单镜时长上限。";
  if (draft) warnings.push(message);
  else errors.push(message);
}
if (productionProfile?.route && configuredRoute) {
  const profileRouteValue = String(productionProfile.route).trim().toUpperCase();
  if (profileRouteValue !== configuredRoute) {
    warnings.push(
      `production_profile.route=${profileRouteValue} 与 channels.route=${configuredRoute} 不一致；重跑 plan_channels.mjs。`,
    );
  }
}
if (
  productionProfile?.segment_link_mode &&
  String(productionProfile.segment_link_mode).trim().toLowerCase() !==
    segmentLinkMode
) {
  warnings.push(
    `production_profile.segment_link_mode=${String(
      productionProfile.segment_link_mode,
    ).trim().toLowerCase()} 与项目 ${segmentLinkMode} 不一致；重跑 plan_channels.mjs。`,
  );
}

if (profileRoute === "B") {
  if (segmentLinkMode !== "parallel") {
    errors.push(
      `路线 B 没有视频模型，segment_link_mode 必须是 parallel，当前 ${segmentLinkMode}。`,
    );
  }
  shots.forEach((shot, index) => {
    const id = trim(shot.shot_id) || `#${index + 1}`;
    const link = shot.link && typeof shot.link === "object" ? shot.link : null;
    if (link?.mode === "action-continuous") {
      errors.push(
        `${id}：路线 B 没有视频模型，不能声明 action-continuous；改成 action-gap / hard-cut，或回渠道预检选路线 A。`,
      );
    }
    if (link?.anchor === "tail-frame") {
      errors.push(
        `${id}：路线 B 没有视频模型，不能声明 tail-frame；首帧运镜只能各镜独立起幅。`,
      );
    }
    if (Number(shot.gen_duration) > 0) {
      warnings.push(
        `${id}：路线 B 不使用 gen_duration；镜头时长按时间线与运镜设置。`,
      );
    }
  });
}

if (profileRoute === "A" && productionProfile) {
  shots.forEach((shot, index) => {
    const id = trim(shot.shot_id) || `#${index + 1}`;
    const route = links[index]?.video_route;
    const routeLimit =
      segmentLinkMode === "mixed"
        ? route === "fl2va"
          ? productionProfile.max_shot_seconds_fl2va
          : productionProfile.max_shot_seconds_ref2va
        : segmentLinkMode === "ref2va"
          ? productionProfile.max_shot_seconds_ref2va
          : productionProfile.max_shot_seconds_fl2va;
    const limit = Number.isFinite(routeLimit)
      ? routeLimit
      : productionProfile.max_shot_seconds;
    if (!Number.isFinite(limit) || limit <= 0) return;
    const duration = Number(shot.duration);
    if (Number.isFinite(duration) && duration > limit + 0.001) {
      errors.push(
        `${id}：镜头 ${duration}s 超过 ${route || segmentLinkMode} 模型单次上限 ${limit}s；拆镜或换更长档位模型。`,
      );
    }
    const genDuration = Number(shot.gen_duration);
    if (Number.isFinite(genDuration) && genDuration > limit + 0.001) {
      errors.push(
        `${id}：gen_duration ${genDuration}s 超过模型上限 ${limit}s；分镜里的生成时长必须落在真实档位内。`,
      );
    }
  });
}

const planned = links.filter((item) => item.mode).length;
// 主片实际会抽尾帧的是所有 anchor=tail-frame 的镜头（action-continuous 与
// action-gap 都算）；tail_frame_ok 只标“动作是否无缝连续”，不能拿来当尾帧数量。
const continuous = links.filter(
  (item) => item.video_route === "fl2va" && item.anchor === "tail-frame",
).length;
const routeCounts = {
  fl2va: links.filter((item) => item.video_route === "fl2va").length,
  ref2va: links.filter((item) => item.video_route === "ref2va").length,
};
// 段清单独立于 storyboard_rules：历史项目没配规则时，按段生成仍要知道边界。
const segmentPlan = groupSegments(shots).map((segment) => ({
  segment_id: segment.segment_id || segment.key,
  episode_id: segment.episode,
  scene_id: segment.scene || null,
  start_shot: segment.start_shot,
  end_shot: segment.end_shot,
  shot_count: segment.shot_count,
  duration: segment.duration,
}));
const output = {
  project: path.basename(project),
  storyboard: path.relative(project, boardFile).replaceAll("\\", "/"),
  generated_at: new Date().toISOString(),
  storyboard_digest: storyboardDigestOf(board),
  channel_status: channelStatus,
  segment_link_mode: segmentLinkMode,
  production_profile: productionProfile,
  style_ref: bible?.style?.style_ref || null,
  total_shots: shots.length,
  planned_links: planned,
  tail_frame_links: continuous,
  video_routes: routeCounts,
  storyboard_rules: rulesCheck?.rules || null,
  segment_mode: rulesCheck?.rules?.segment_mode || null,
  segments: rulesCheck?.segments || segmentPlan,
  segment_plan: segmentPlan,
  rules_stats: rulesCheck?.stats || null,
  errors,
  warnings,
  links,
};

// 渠道预检可能早于分镜：到这里再核一次模型能力，避免 399 个尾帧镜头
// 排到生成阶段才逐镜阻断。只读 channel-plan.json，不连接 Toonflow、不计费。
function channelModel(videoSpec, videoModel) {
  if (!videoModel) return null;
  return {
    mode:
      Array.isArray(videoModel.mode_groups) && videoModel.mode_groups.length > 0
        ? videoModel.mode_groups
        : videoModel.modes || [],
  };
}
if (
  configuredRoute === "A" &&
  segmentLinkMode === "tail-frame" &&
  links.some((item) => item.anchor === "tail-frame")
) {
  const videoSpec =
    channelPlan?.video?.selected_fl2va || channelPlan?.video?.selected;
  const videoModel = videoSpec
    ? (channelPlan?.video?.models || []).find((item) => item.spec === videoSpec)
    : null;
  if (!videoModel) {
    warnings.push("项目走尾帧接力，但没有已确认的视频模型；生成前先跑 plan_channels.mjs 并选能钉首帧的模型。");
  } else {
    // channel-plan.json 存的是扁平化的 modes；video-modes 读 Toonflow 原始 mode。
    const selection = assertTailBinding(
      selectVideoMode(channelModel(videoSpec, videoModel), { images: 1 }),
    );
    if (selection.blocked) {
      errors.push(
        `视频模型 ${videoSpec} 不能做尾帧接力：${selection.warning}。换模型，或把 segment_link_mode 改成 parallel 并重写分镜衔接。`,
      );
    }
  }
}
output.warnings = warnings;

if (configuredRoute === "A" && segmentLinkMode === "ref2va") {
  const videoSpec =
    channelPlan?.video?.selected_ref2va || channelPlan?.video?.selected;
  const videoModel = videoSpec
    ? (channelPlan?.video?.models || []).find((item) => item.spec === videoSpec)
    : null;
  if (!videoModel) {
    warnings.push(
      "项目走 Ref2VA 尾段参考，但没有已确认的视频模型；生成前先跑 plan_channels.mjs 并选声明 imageReference（参考图）的模型。",
    );
  } else {
    // Ref2VA 参考视频为可选：模型能接参考图即可，不强制声明 videoReference。
    const selection = selectRef2VAMode(channelModel(videoSpec, videoModel), {
      images: 1,
    });
    if (selection.blocked) {
      errors.push(
        `视频模型 ${videoSpec} 不能做 Ref2VA 尾段参考：${selection.warning}。换模型，或把 segment_link_mode 改成 parallel。`,
      );
    }
  }
}

if (configuredRoute === "A" && segmentLinkMode === "mixed") {
  const slots = [
    {
      route: "fl2va",
      spec: channelPlan?.video?.selected_fl2va || channelPlan?.video?.selected,
      used: links.some((item) => item.video_route === "fl2va"),
      validate(model) {
        return assertTailBinding(selectVideoMode(model, { images: 1 }));
      },
      message: "不能做 FL2VA 强首帧",
    },
    {
      route: "ref2va",
      spec: channelPlan?.video?.selected_ref2va || channelPlan?.video?.selected,
      used: links.some((item) =>
        ["ref2va", null].includes(item.video_route),
      ),
      validate(model) {
        // 参考视频是可选的；只要求模型能接参考图，不强制 videoReference。
        return assertRef2VABinding(
          selectRef2VAMode(model, { images: 1 }),
          { videos: 0 },
        );
      },
      message: "不能做 Ref2VA 参考图生成",
    },
  ];
  for (const slot of slots) {
    if (!slot.used) continue;
    const videoModel = slot.spec
      ? (channelPlan?.video?.models || []).find((item) => item.spec === slot.spec)
      : null;
    if (!videoModel) {
      warnings.push(
        `混排路线缺少可用的 ${slot.route.toUpperCase()} 视频模型；生成前先跑 plan_channels.mjs --segment-link mixed 并选定两个槽位。`,
      );
      continue;
    }
    const selection = slot.validate(channelModel(slot.spec, videoModel));
    if (selection.blocked) {
      errors.push(
        `视频模型 ${slot.spec} ${slot.message}：${selection.warning}。换模型后重试。`,
      );
    }
  }
}

const outFile = path.resolve(project, String(args.out || "04_storyboard/continuity-plan.json"));
fs.writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");

console.log(`分镜：${output.storyboard}`);
console.log(
  `镜头 ${shots.length} 个，已声明衔接 ${planned} 个，其中 FL2VA ${routeCounts.fl2va} 个 / Ref2VA ${routeCounts.ref2va} 个，尾帧接力 ${continuous} 个`,
);
if (output.style_ref) console.log(`风格：${output.style_ref}`);
if (rulesCheck) {
  console.log(
    `分镜规则：${rulesCheck.rules.segment_mode} 切段 · ${rulesCheck.pace.label}节奏 · ${rulesCheck.dialogue.density}台词 · 表演 ${rulesCheck.rules.performance_intensity}/10 · 运镜 ${rulesCheck.rules.camera_energy}/10`,
  );
  console.log(
    `统计：平均镜头 ${rulesCheck.stats.average_shot}s · 台词约 ${rulesCheck.stats.estimated_speech_seconds}s · 剧情段 ${rulesCheck.segments.length} 个`,
  );
  if (
    rulesCheck.stats.target_shots !== "auto" ||
    rulesCheck.stats.target_shot_seconds !== "auto"
  ) {
    console.log(
      `目标：${rulesCheck.stats.target_shots === "auto" ? "镜头数自适应" : `${rulesCheck.stats.target_shots} 镜`} · ${
        rulesCheck.stats.target_shot_seconds === "auto"
          ? "单镜按节奏档"
          : `单镜 ${rulesCheck.stats.target_shot_seconds}s`
      }`,
    );
  }
}
if (productionProfile?.max_shot_seconds) {
  const parts = [`单镜最长 ${productionProfile.max_shot_seconds}s`];
  if (productionProfile.max_shot_seconds_fl2va) {
    parts.push(`FL2VA ${productionProfile.max_shot_seconds_fl2va}s`);
  }
  if (productionProfile.max_shot_seconds_ref2va) {
    parts.push(`Ref2VA ${productionProfile.max_shot_seconds_ref2va}s`);
  }
  console.log(`制作约束：${parts.join(" · ")}`);
}
console.log("");
for (const item of links) {
  const tag = item.mode || "未规划";
  const anchor = item.anchor ? ` · ${item.anchor}` : "";
  const route = item.video_route ? ` · ${item.video_route}` : "";
  console.log(
    `  ${item.shot_id}${item.from ? ` ← ${item.from}` : ""}：${tag}${anchor}${route}`,
  );
  if (item.gap) console.log(`      缺口：${item.gap}`);
  if (item.match_on) console.log(`      匹配：${item.match_on}`);
}
console.log("");
if (warnings.length) {
  console.log(`提示 ${warnings.length} 条：`);
  for (const item of warnings) console.log(`  - ${item}`);
  console.log("");
}
if (errors.length) {
  console.log(`冲突 ${errors.length} 条：`);
  for (const item of errors) console.log(`  - ${item}`);
  console.log("");
  console.log(
    "处置：先按冲突项处理；渠道/模型问题重跑 plan_channels.mjs，分镜问题改分镜，不要靠生成阶段试探。",
  );
  console.log(`报告：${outFile}`);
  process.exit(2);
}
console.log(`结果：通过。报告：${outFile}`);
