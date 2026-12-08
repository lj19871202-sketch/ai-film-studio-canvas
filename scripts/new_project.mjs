#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAmountLimit, parsePaidAllowed } from "./lib/budget.mjs";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { channelConfirmed } from "./lib/channel-gate.mjs";
import { normalizeStoryboardRules } from "./lib/storyboard-rules.mjs";
import { writeAutoProfile } from "./lib/auto-profile.mjs";
import { currentGenerationSource, currentSelection } from "./lib/canvas-registry.mjs";
import {
  formatPlatformProfiles,
  resolvePlatformProfile,
} from "./lib/platforms.mjs";
import { ASPECT_RATIOS, RESOLUTIONS, dimensionsFor, normalizeAspect, normalizeResolution } from "./lib/output-spec.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = parseArgs(process.argv.slice(2));
if (args["list-platforms"] || args["list-platform"]) {
  console.log("可用发布平台档案（也可用 --list-platforms 查询）：\n");
  console.log(formatPlatformProfiles());
  console.log("\n未列出的平台可自由填写；先选画幅比例，再单独选分辨率。平台只提供建议，不代替确认。");
  process.exit(0);
}
if (args.help) {
  console.log(`用法：node scripts/new_project.mjs --dir <项目目录> --title <片名> [--source <小说文件或目录>] [--brief <文件或JSON>] [--assume] [--character-board four-panel|three-view|headshot] [--segment-link tail-frame|ref2va|mixed|parallel] [--text-strategy none|post|in_image] [--canvas-provider toonflow|<名称>] [--canvas-workspace <目录>] [--canvas-board <画布名>] [--canvas-from-registry]

不传 --brief 时只建立项目骨架并输出立项确认卡，创作项标记为未确认。
收到用户答复后，用 --brief 传入 JSON 文件更新项目。
用户明确说“你定”时用 --assume，把默认值标记为已采用。
小说/长文先跑 plan_adaptation.mjs 产出改编方案，再用 --select 确认方案。`);
  process.exit(0);
}
if (!args.dir) {
  console.error(`用法：node scripts/new_project.mjs --dir <项目目录> --title <片名> [--source <小说文件或目录>] [--brief <文件或JSON>] [--assume] [--character-board four-panel|three-view|headshot] [--segment-link tail-frame|ref2va|mixed|parallel] [--text-strategy none|post|in_image] [--canvas-provider toonflow|<名称>] [--canvas-workspace <目录>] [--canvas-board <画布名>] [--canvas-from-registry]

不传 --brief 时只建立项目骨架并输出立项确认卡，创作项标记为未确认。
收到用户答复后，用 --brief 传入 JSON 文件更新项目。
用户明确说“你定”时用 --assume，把默认值标记为已采用。
小说/长文先跑 plan_adaptation.mjs 产出改编方案，再用 --select 确认方案。`);
  process.exit(1);
}

const root = path.resolve(String(args.dir));
const projectFile = path.join(root, "00_producer/project.json");
const existingProject = fs.existsSync(projectFile)
  ? JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""))
  : null;
const title = String(args.title || existingProject?.title || path.basename(root));
const registeredCanvas = args["canvas-from-registry"] ? currentSelection() : null;
const registeredSource = args["canvas-from-registry"] ? currentGenerationSource() : null;
if (args["canvas-from-registry"] && !registeredCanvas) {
  console.error("registry 中还没有画布选择。先运行 canvas_registry.mjs --menu 并选择或添加画布。");
  process.exit(1);
}
if (registeredCanvas?.credential_warnings?.length) {
  console.error(
    `⚠ 注册表中的明文凭据已被忽略：${registeredCanvas.credential_warnings.join("、")}。` +
      "请改用 tokenEnv 指向环境变量，否则画布鉴权会失败。",
  );
}
const canvasProvider = String(args["canvas-provider"] || registeredCanvas?.provider || existingProject?.canvas?.provider || "toonflow");
const canvasWorkspace = String(
  args["canvas-workspace"] ||
    registeredCanvas?.workspace ||
    existingProject?.canvas?.workspace ||
    (canvasProvider === "toonflow" ? "toonflow" : "canvas"),
);
const canvasBoard = String(args["canvas-board"] || registeredCanvas?.board || existingProject?.canvas?.board || "ai-film-studio-canvas");
const canvasGeneration = String(
  registeredCanvas?.generation_submit ||
    existingProject?.canvas?.generation_submit ||
    "mcp",
).trim();
const canvasMcp = registeredCanvas?.mcp && Object.keys(registeredCanvas.mcp).length ? registeredCanvas.mcp : null;
const canvasExplicit =
  args["canvas-provider"] !== undefined ||
  args["canvas-workspace"] !== undefined ||
  args["canvas-board"] !== undefined;
const canvasApp = registeredCanvas
  ? registeredCanvas.app || null
  : canvasExplicit
    ? null
    : existingProject?.canvas?.app || null;
const canvasUiTarget = String(
  registeredCanvas?.ui_target ||
    (registeredCanvas?.app?.id
      ? "app"
      : canvasExplicit
        ? "web"
        : existingProject?.canvas?.ui_target || (existingProject?.canvas?.app?.id ? "app" : "web")),
).trim();
const canvasWebUrl = registeredCanvas
  ? registeredCanvas.web_url || ""
  : canvasExplicit
    ? ""
    : existingProject?.canvas?.web_url || "";
const canvasModelProbeUrls = registeredCanvas
  ? registeredCanvas.model_probe_urls || {}
  : canvasExplicit
    ? {}
    : existingProject?.canvas?.model_probe_urls || {};
const generationSource = registeredSource
  ? {
      id: registeredSource.id,
      provider: registeredSource.provider,
      label: registeredSource.label,
      server: registeredSource.server || null,
      mcp:
        registeredSource.mcp && Object.keys(registeredSource.mcp).length
          ? registeredSource.mcp
          : null,
      ui_target: registeredSource.ui_target || "web",
      ...(registeredSource.web_url ? { web_url: registeredSource.web_url } : {}),
      ...(registeredSource.app?.id ? { app: registeredSource.app } : {}),
      ...(registeredSource.model_probe_urls
        ? { model_probe_urls: registeredSource.model_probe_urls }
        : {}),
      submit: "computer-use",
      contract_role: registeredSource.contract_role || null,
    }
  : existingProject?.generation_source || null;
const rawFps = args.fps ?? existingProject?.fps ?? 30;
const fps = Number(rawFps);
if (!Number.isFinite(fps) || fps < 12 || fps > 120) {
  console.error(`fps 必须是 12–120 的数字，当前 ${rawFps}`);
  process.exit(1);
}
const format = String(args.format || existingProject?.format || "vertical-drama");
const sourceArg = args.source ? path.resolve(String(args.source)) : null;

// 立项的创作项：必须先让用户确认，或由用户显式授权采用默认值。
// 技术项（fps、编码、目录结构）不在此列，直接取默认，不问。
const CREATIVE = {
  input_mode: {
    label: "素材类型",
    fallback: "novel",
    question:
      "你给的是哪一类素材？novel 小说原文（引号内对白逐字保留）/ script 剧本（只拆镜头，台词一字不改）/ storyboard 分镜表（按原表转录）/ auto 自由创作。",
    why: "决定能不能改台词：越接近成稿，改动权限越小；写错会让整部片子和原著/剧本对不上",
  },
  genre: {
    label: "题材与类型",
    fallback: "都市悬疑 + 情感反转",
    question: "拍什么类型？都市/悬疑/情感/奇幻/纪实，或直接给一句故事。",
    why: "决定剧本、选角与画风的全部下游",
  },
  emotional_promise: {
    label: "核心情绪与结尾落点",
    fallback: "前 3 秒困惑，中段紧张，结尾释放",
    question: "观众看完该得到什么情绪？结尾是释然、反转、遗憾还是追更？",
    why: "决定节拍表与最后 10 秒，改了等于重写",
  },
  audience: {
    label: "受众",
    fallback: "18–35 岁中文短视频用户",
    question: "给谁看？年龄段、观看场景、是否熟悉这个题材。",
    why: "决定信息密度与台词尺度",
  },
  duration: {
    label: "单集时长",
    fallback: 90,
    question: "成片多长？先根据剧本判断单支或系列，并给出推荐时长与备选；用户可选定方案，也可直接填写自己的时长。",
    why: "决定镜头数与预算，后期改会连锁重排",
  },
  protagonist: {
    label: "主角与人物上限",
    fallback: "一个被逼到墙角的普通人，主要角色 1–2 人",
    question: "主角是谁？一共几个主要角色？AI 短剧建议 ≤3。",
    why: "每多一个角色，资产与一致性成本翻倍",
  },
  reference_images: {
    label: "参考图",
    fallback: "none",
    question:
      "有没有人物、场景、道具的参考图（照片、定妆照、场景照、产品图）？给文件或目录路径；确实没有就答“没有”。",
    why: "参考图是角色与场景不漂移的唯一硬锚点；没有它会退回纯文生图，造型每张都可能不一样",
  },
  budget: {
    label: "付费与真人授权",
    fallback: 0,
    question: "本轮是否允许付费生成（是/否）？是否使用真人肖像或真人声音？",
    why: "未授权只能走首帧运镜，授权后才走图生视频；真人必须授权",
  },
  platform: {
    label: "发布平台",
    fallback: "抖音 / 视频号 / 小红书",
    question: "主要发在哪？支持抖音、快手、小红书、视频号、B站、YouTube、YouTube Shorts、TikTok、Instagram Reels，也可自由填写。完整规格用 --list-platforms 查询。",
    why: "竖屏/横屏、时长与封面规格都要按平台定",
  },
};

const BRIEF_KEYS = {
  input_mode: ["input_mode", "material_type", "素材类型"],
  genre: ["genre", "type", "题材"],
  emotional_promise: ["emotional_promise", "emotion", "情绪"],
  audience: ["audience", "受众"],
  duration: ["duration", "seconds", "时长"],
  protagonist: ["protagonist", "lead", "主角"],
  reference_images: ["reference_images", "references", "参考图", "参考图片"],
  budget: ["budget", "budget_cap", "预算"],
  platform: ["platform", "平台"],
  episodes: ["episodes", "episode_count", "集数"],
  source: ["source", "原著", "源文"],
  ratio: ["ratio", "aspect", "画幅"],
  likeness: ["likeness", "真人授权"],
};
const INPUT_MODES = new Set(["novel", "script", "storyboard", "auto"]);

function normalizeInputMode(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const key = raw.toLowerCase();
  if (INPUT_MODES.has(key)) return key;
  if (/小说|原文|novel|原著/i.test(raw)) return "novel";
  if (/剧本|script/i.test(raw)) return "script";
  if (/分镜|storyboard|分镜表/i.test(raw)) return "storyboard";
  if (/自由|原创|auto/i.test(raw)) return "auto";
  return null;
}

function readBrief() {
  if (!args.brief) return null;
  const raw = String(args.brief).trim();
  let text;
  try {
    text = raw.startsWith("{") ? raw : fs.readFileSync(path.resolve(raw), "utf8");
  } catch (error) {
    throw new Error(`读不到 --brief 文件：${raw}\n${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    // 直接抛 JSON.parse 堆栈对用户没用；指出是哪个输入、错在哪一行。
    throw new Error(
      `--brief 不是合法 JSON（${raw.startsWith("{") ? "命令行内联" : raw}）：${error.message}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("--brief 需要 JSON 对象");
  }
  return parsed;
}

let brief;
try {
  brief = readBrief();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const assumeAll = Boolean(args.assume);

function toSeconds(value, fallback = 90) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;
  if (/\d+\s*集/.test(raw)) {
    throw new Error(`duration 只填单集秒数，不能写集数：${raw}。集数请用 --episodes 或 brief.episodes`);
  }
  const minuteMatch = raw.match(/(\d+(?:\.\d+)?)\s*分(?:钟)?\s*(?:(\d+(?:\.\d+)?)\s*秒)?/);
  if (minuteMatch) {
    return Number(minuteMatch[1]) * 60 + Number(minuteMatch[2] || 0);
  }
  // duration 只表示单集秒数。优先取“秒/s”前面的数字，避免把“60集×90秒”读成 60。
  const seconds = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*(?:秒|s(?:ec(?:ond)?s?)?\b)/gi)].map(
    (match) => Number(match[1]),
  );
  if (seconds.length === 1) return seconds[0];
  if (seconds.length > 1) {
    throw new Error(`duration 有多个秒数，无法确定单集时长：${raw}。请只填单集秒数，例如 90 或 "90秒"`);
  }
  const numbers = [...raw.matchAll(/(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (numbers.length === 1) return numbers[0];
  if (numbers.length > 1) {
    throw new Error(`duration 只能填单集秒数，当前 ${raw}。集数请用 --episodes 或 brief.episodes`);
  }
  return fallback;
}

function briefValue(key) {
  if (!brief) return undefined;
  for (const name of BRIEF_KEYS[key] || [key]) {
    const value = brief[name];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return undefined;
}

let normalizedDuration = null;
if (briefValue("duration") !== undefined && briefValue("episodes") === undefined && args.episodes === undefined) {
  const rawDuration = String(briefValue("duration"));
  const episodeMatch = rawDuration.match(/(\d+)\s*集/);
  if (episodeMatch) {
    args.episodes = Number(episodeMatch[1]);
    const seconds = rawDuration.match(/(\d+(?:\.\d+)?)\s*秒/);
    normalizedDuration = seconds ? `${seconds[1]}秒` : null;
    console.log(`从 duration 识别到集数 ${args.episodes}；建议以后把集数写进 episodes 字段。`);
  }
}

const adaptationFile = path.join(root, "01_story/adaptation-plan.json");
let adaptationPlan = null;
if (fs.existsSync(adaptationFile)) {
  try {
    adaptationPlan = JSON.parse(fs.readFileSync(adaptationFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    console.warn(`注意：${path.relative(root, adaptationFile)} 不是合法 JSON，先修好或重跑 plan_adaptation.mjs。`);
  }
}
const sourceValue =
  sourceArg ||
  (briefValue("source") ? path.resolve(String(briefValue("source"))) : existingProject?.source);
const hasSource = Boolean(sourceValue);
if (sourceValue && !fs.existsSync(sourceValue)) {
  console.error(`--source 指向的源文不存在：${sourceValue}`);
  process.exit(1);
}
const adaptationEpisodes = Number(adaptationPlan?.recommended?.episodes);
const adaptationDuration = Number(adaptationPlan?.recommended?.episode_duration);

// 集数优先级：用户显式给 > 已确认的系列项目 > 改编规划推荐（待确认）> 单支默认 1。
// 重跑 --brief 只补一个字段时，集数不能被重置成 1。
const explicitEpisodes = briefValue("episodes") ?? args.episodes;
let episodes;
let episodesSource;
if (explicitEpisodes !== undefined) {
  episodes = Number(explicitEpisodes);
  episodesSource = "user";
} else if (existingProject?.episodes_source && existingProject.episodes_source !== "pending" && existingProject?.episodes) {
  episodes = Number(existingProject.episodes);
  episodesSource = existingProject.episodes_source;
} else if (Number.isInteger(adaptationEpisodes) && adaptationEpisodes > 0) {
  episodes = adaptationEpisodes;
  episodesSource = assumeAll ? "assumed" : "pending";
} else if (hasSource) {
  episodes = 1;
  episodesSource = assumeAll ? "assumed" : "pending";
} else {
  episodes = 1;
  episodesSource = "default";
}
if (!Number.isInteger(episodes) || episodes < 1) {
  console.error(`集数必须是正整数，当前 ${episodes}（来自 --episodes 或 brief.episodes）。`);
  process.exit(1);
}
const series = episodes > 1;
const adaptationCapacity = adaptationPlan?.capacity;
if (
  adaptationCapacity &&
  Number.isInteger(Number(adaptationCapacity.max_episodes)) &&
  episodes > Number(adaptationCapacity.max_episodes)
) {
  console.warn(
    `\n注意：原著 ${adaptationPlan.source?.total_chars ?? "?"} 字，只够约 ${adaptationCapacity.max_episodes} 集；` +
      `当前 ${episodes} 集超出 ${episodes - adaptationCapacity.max_episodes} 集。` +
      "adaptation-plan.md 已列扩写清单，未确认扩写前不要写分集。",
  );
}

const creative = {};
const fieldSources = {};
const creativeFallbacks = Object.fromEntries(
  Object.entries(CREATIVE).map(([key, meta]) => [key, meta.fallback]),
);
if (Number.isInteger(adaptationDuration) && adaptationDuration > 0) {
  creativeFallbacks.duration = adaptationDuration;
}
// 有源文默认按小说改编，没有源文则是一句话/自由创作；不要让原创项目被台词保真闸门误判。
creativeFallbacks.input_mode = hasSource ? "novel" : "auto";
// --ratio 是画幅，不是发布平台；此前把它映射到 platform，会把“抖音”改成“16:9”。
const CLI_ALIASES = { duration: "duration", platform: "platform" };
const existingSources = existingProject?.field_sources || {};
const explicitRatio = briefValue("ratio") ?? args.ratio;
const explicitResolution = briefValue("resolution") ?? args.resolution;
const explicitDuration = briefValue("duration") ?? args.duration;
const existingDurationSource = existingSources.duration;

for (const [key, meta] of Object.entries(CREATIVE)) {
  const cliKey = Object.keys(CLI_ALIASES).find((name) => CLI_ALIASES[name] === key && args[name] !== undefined);
  const answered = briefValue(key) ?? (cliKey ? args[cliKey] : undefined);
  if (answered !== undefined) {
    creative[key] = answered;
    fieldSources[key] = "user";
  } else if (existingSources[key] && existingSources[key] !== "pending") {
    // 已有答复或已采用默认，保留原值，不被本次空白输入覆盖。
    creative[key] =
      (key === "duration" ? existingProject.target_duration : existingProject[key]) ??
      creativeFallbacks[key];
    fieldSources[key] = existingSources[key];
  } else {
    creative[key] = creativeFallbacks[key];
    fieldSources[key] = assumeAll ? "assumed" : "pending";
  }
}
if (fieldSources.input_mode && fieldSources.input_mode !== "pending") {
  const normalizedMode = normalizeInputMode(creative.input_mode);
  if (!normalizedMode) {
    console.error(
      `input_mode "${creative.input_mode}" 无效：只能是 novel / script / storyboard / auto（也接受“小说原文/剧本/分镜/自由创作”）。`,
    );
    process.exit(1);
  }
  creative.input_mode = normalizedMode;
}
if (normalizedDuration !== null && fieldSources.duration === "user") {
  creative.duration = normalizedDuration;
}

// 平台档案只提供画幅等技术参考；时长属于创作项，只能由用户指定。
const platformProfile = resolvePlatformProfile(creative.platform);
if (
  assumeAll &&
  platformProfile &&
  fieldSources.duration !== "user" &&
  explicitDuration === undefined &&
  existingDurationSource !== "user" &&
  !Number.isInteger(adaptationDuration)
) {
  creative.duration = platformProfile.default_seconds;
  fieldSources.duration = "assumed";
}

/**
 * 参考图：用户答“没有/无/none”要落成 none，答路径要拆成数组。
 * 这是资产生成的硬前置：没确认过就不允许纯文生图。
 */
// 只有用户真答过才解析。fallback "none" 是给 --assume 用的默认值，
// 不能在 pending 时被当成“用户确认没有参考图”，否则闸门形同虚设。
const referenceAnswer = (() => {
  const rawValue = briefValue("reference_images") ?? creative.reference_images;
  // existingProject 的 reference_images 是数组，String([]) 会变成空串，
  // 不能拿它判断“用户是否答过”。已确认状态优先沿用。
  if (
    briefValue("reference_images") === undefined &&
    fieldSources.reference_images !== "pending" &&
    (existingProject?.reference_status === "none" ||
      existingProject?.reference_status === "provided")
  ) {
    return {
      status: existingProject.reference_status,
      files: Array.isArray(existingProject.reference_images)
        ? existingProject.reference_images
        : [],
    };
  }
  if (Array.isArray(rawValue)) {
    return { status: rawValue.length ? "provided" : "none", files: rawValue };
  }
  const raw = String(rawValue ?? "").trim();
  if (!raw) return { status: null, files: [] };
  if (/^(none|no|没有|无|暂无|不需要)$/i.test(raw)) return { status: "none", files: [] };
  const files = raw
    .split(/[,，;；\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (path.isAbsolute(item) ? item : path.resolve(item)));
  return { status: files.length ? "provided" : null, files };
})();
if (referenceAnswer.status === "provided") {
  for (const file of referenceAnswer.files) {
    if (!fs.existsSync(file)) {
      console.error(`参考图路径不存在：${file}`);
      process.exit(1);
    }
  }
}

let targetDuration;
try {
  targetDuration = toSeconds(creative.duration, 90);
} catch (error) {
  // 用户填错时给一行原因，不要把内部堆栈甩到终端。
  console.error(error.message);
  process.exit(1);
}
const ratioValue = explicitRatio ?? existingProject?.aspect ?? (assumeAll ? platformProfile?.aspect || "9:16" : null);
const aspect = ratioValue ? normalizeAspect(ratioValue) : null;
if (ratioValue && !aspect) {
  console.error(`画幅只选择比例：${ASPECT_RATIOS.join(" / ")}；不要直接填写宽高。`);
  process.exit(1);
}
const legacyDimensions = !existingProject?.resolution && existingProject?.width && existingProject?.height;
fieldSources.ratio = explicitRatio !== undefined ? "user" : legacyDimensions ? "legacy" : existingProject?.field_sources?.ratio || (assumeAll ? "assumed" : "pending");
const resolutionValue = explicitResolution ?? existingProject?.resolution ?? (assumeAll ? "1080P" : null);
const resolution = legacyDimensions && explicitResolution === undefined ? null : normalizeResolution(resolutionValue);
if (resolutionValue && !resolution && !legacyDimensions) {
  console.error(`分辨率必须单独选择：${RESOLUTIONS.join(" / ")}。`);
  process.exit(1);
}
fieldSources.resolution = explicitResolution !== undefined ? "user" : legacyDimensions && explicitRatio === undefined ? "legacy" : existingProject?.field_sources?.resolution || (assumeAll ? "assumed" : "pending");
const dimensions = aspect && resolution ? dimensionsFor(aspect, resolution) : {
  width: legacyDimensions ? Number(existingProject.width) : null,
  height: legacyDimensions ? Number(existingProject.height) : null,
};
const { width, height } = dimensions;
const platform = String(creative.platform);
const likeness = briefValue("likeness");
const boardRaw = String(
  briefValue("character_board") ?? args["character-board"] ?? existingProject?.character_board ?? "four-panel",
)
  .trim()
  .toLowerCase();
const CHARACTER_BOARDS = {
  "headshot": {
    label: "定妆照 16:9",
    note: "单人正面半身，五官最清晰，出图快、成本低；适合角色多、以对话为主的短剧。",
  },
  "three-view": {
    label: "三视图设定板 16:9",
    note: "正面、侧面、背面全身同一张图，服装与体型一致性最好；适合打戏和全身镜头多的作品。",
  },
  "four-panel": {
    label: "四格资产板 16:9",
    note: "面部特写 + 正/侧/背全身，脸只出现一次、跨集换脸最少；适合长剧与多集复用。",
  },
};
if (!CHARACTER_BOARDS[boardRaw]) {
  console.error(
    `character_board "${boardRaw}" 无效：只能是 headshot / three-view / four-panel。`,
  );
  process.exit(1);
}
let storyboardRules;
try {
  storyboardRules = normalizeStoryboardRules(
    briefValue("storyboard_rules") ?? existingProject?.storyboard_rules ?? {},
  );
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const SEGMENT_LINK_MODES = new Set(["tail-frame", "ref2va", "mixed", "parallel"]);
const segmentLinkMode = String(
  briefValue("segment_link_mode") ??
    args["segment-link"] ??
    existingProject?.segment_link_mode ??
    "tail-frame",
)
  .trim()
  .toLowerCase();
if (!SEGMENT_LINK_MODES.has(segmentLinkMode)) {
  console.error(
    `segment_link_mode "${segmentLinkMode}" 无效：只能是 tail-frame / ref2va / mixed / parallel。`,
  );
  process.exit(1);
}
const TEXT_STRATEGIES = new Set(["none", "post", "in_image"]);
const textStrategy = String(
  briefValue("text_strategy") ??
    args["text-strategy"] ??
    existingProject?.text_strategy ??
    "post",
)
  .trim()
  .toLowerCase()
  .replace(/-/g, "_");
if (!TEXT_STRATEGIES.has(textStrategy)) {
  console.error(
    `text_strategy "${textStrategy}" 无效：只能是 none / post / in_image。`,
  );
  process.exit(1);
}

const paidAllowed = parsePaidAllowed(creative.budget);
const amountLimit = parseAmountLimit(creative.budget);
const pendingFields = Object.entries(fieldSources)
  .filter(([, source]) => source === "pending")
  .map(([key]) => key);
if (episodesSource === "pending") pendingFields.push("episodes");
if (episodesSource === "user" || episodesSource === "assumed") {
  fieldSources.episodes = episodesSource;
}
for (const key of ["ratio", "resolution"]) {
  if (fieldSources[key] === "pending" && !pendingFields.includes(key)) pendingFields.push(key);
}

const folders = [
  "00_producer",
  "01_story",
  "02_script",
  "02_script/episodes",
  "03_direction",
  "04_storyboard",
  "05_assets/characters",
  "05_assets/locations",
  "05_assets/props",
  "05_assets/frames",
  canvasWorkspace,
  "05_audio/voice",
  "05_audio/music",
  "05_audio/sfx",
  "06_video/clips",
  "06_edit",
  "07_delivery",
  "08_records",
];

for (const folder of folders) ensureDir(path.join(root, folder));

function writeIfMissing(file, content) {
  const target = path.join(root, file);
  if (fs.existsSync(target)) return false;
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, content, "utf8");
  return true;
}

const now = new Date().toISOString();
const hasCliInput = [
  ...Object.keys(CLI_ALIASES),
  "ratio",
  "resolution",
  "episodes",
  "title",
  "fps",
  "format",
  "source",
  "character_board",
  "segment-link",
  "text-strategy",
  "width",
  "height",
].some((name) => args[name] !== undefined);
const project = {
  title,
  format,
  ...(sourceValue ? { source: sourceValue } : {}),
  platform,
  platform_profile: platformProfile,
  language: "zh-CN",
  episodes,
  episodes_source: episodesSource,
  target_duration: targetDuration,
  duration_scope: "per-episode",
  series,
  auto_profile: null,
  structure: "01_story/structure.json",
  aspect,
  resolution,
  output_spec_status: aspect && (resolution || legacyDimensions) ? "confirmed" : aspect ? "ratio-selected" : "pending",
  width,
  height,
  fps,
  mode: pendingFields.length ? "confirm-first" : "autopilot",
  brief_status: pendingFields.length ? "pending" : assumeAll ? "assumed" : "confirmed",
  field_sources: fieldSources,
  input_mode: creative.input_mode,
  reference_status: referenceAnswer.status || "pending",
  reference_images: referenceAnswer.files,
  character_board: boardRaw,
  character_board_note: CHARACTER_BOARDS[boardRaw].note,
  storyboard_rules: storyboardRules,
  directing_gates: {
    segment_contract: true,
    continuity_plan: true,
    enabled_at: now,
    note: "高风险段与 ≥15 秒段必须有 segment-plan.md 合同；生成前必须有过期检查通过的 continuity-plan.json。正式生产始终强制，老项目也要补齐。",
  },
  segment_link_mode: segmentLinkMode,
  audience: creative.audience,
  genre: creative.genre,
  emotional_promise: creative.emotional_promise,
  protagonist: creative.protagonist,
  visual_style: "电影写实，低饱和，自然光，轻胶片颗粒",
  dialogue_style: "口语、短句、有潜台词",
  subtitle: "中文硬字幕 + 外挂 SRT",
  // 默认不让模型写字：中文字形、卡面数字和标题最容易在生成阶段被
  // 擦掉或改写，统一后期贴字更稳。要模型直接写字才改成 in_image。
  text_strategy: textStrategy,
  canvas: {
    provider: canvasProvider,
    workspace: canvasWorkspace,
    board: canvasBoard,
    generation_submit: canvasGeneration,
    ui_target: canvasUiTarget,
    ...(canvasApp?.id ? { app: canvasApp } : {}),
    ...(canvasMcp ? { mcp: canvasMcp } : {}),
    ...(canvasWebUrl ? { web_url: canvasWebUrl } : {}),
    ...(Object.keys(canvasModelProbeUrls).length
      ? { model_probe_urls: canvasModelProbeUrls }
      : {}),
  },
  model_source: null,
  generation_source: generationSource,
  toonflow: {
    workspace: canvasWorkspace,
    canvas: canvasBoard,
  },
  channel_status: "pending",
  channels: {
    status: "pending",
    route: null,
    image_model: null,
    video_model: null,
    video_model_fl2va: null,
    video_model_ref2va: null,
    plan_file: "00_producer/channel-plan.json",
  },
  production_profile: null,
  budget: {
    currency: "CNY",
    paid_allowed: paidAllowed,
    amount_limit: amountLimit,
    used: 0,
    max_assets_per_run: 1,
    max_shots_per_run: 1,
    max_generation_attempts: 3,
    note: paidAllowed
      ? amountLimit === null
        ? "用户已授权付费生成；未声明金额上限，脚本不做金额控制（无统一价格接口）"
        : `用户已授权付费生成；amount_limit=${amountLimit} 仅记录与审计，脚本不做金额硬拦截（无统一价格接口）`
      : "未授权付费，不调用付费接口",
  },
  content_boundaries: [],
  rights: {
    likeness: likeness ? String(likeness) : "仅使用已授权或虚构人物",
    voice: likeness ? String(likeness) : "仅使用已授权或虚构音色",
    music: "仅使用已授权/可商用音乐",
    references: "参考只提取方法，不复刻作品",
  },
  created_at: now,
};
if (existingProject?.channels && explicitResolution === undefined && explicitRatio === undefined) {
  project.channels = existingProject.channels;
  project.channel_status = existingProject.channel_status;
  project.production_profile = existingProject.production_profile;
}

const timeline = {
  title,
  width,
  height,
  fps,
  output: "07_delivery/film.mp4",
  subtitle: { burn: true, font: "Microsoft YaHei", max_chars: 16, margin_v_ratio: 0.16 },
  shots: [],
  dialogue: [],
  sfx: [],
  music: null,
};

const created = [];
// Toonflow 打开工作区时必须能读到一张合法的画布 JSON；只有空目录会在
// openProject 阶段被当成“工作目录不存在/无画布”。这里预置空画布，
// 后续所有生成脚本都复用 project.json 绑定的同一张画布。
if (
  canvasProvider === "toonflow" &&
  writeIfMissing(
    `${canvasWorkspace}/${canvasBoard}.json`,
    `${JSON.stringify(
      {
        toonflowCanvas: true,
        nodes: [],
        edges: [],
        viewport: { x: 0, y: 0, zoom: 1 },
      },
      null,
      2,
    )}\n`,
  )
)
  created.push(`${canvasWorkspace}/${canvasBoard}.json`);
if (brief || assumeAll || hasCliInput) {
  const existed = fs.existsSync(projectFile);
  const previous = existed
    ? JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""))
    : {};
  const mergedSources = { ...(previous.field_sources || {}), ...fieldSources };
  const merged = {
    ...previous,
    ...project,
    canvas: previous.canvas || project.canvas,
    generation_source:
      previous.generation_source ?? project.generation_source,
    toonflow: previous.toonflow || project.toonflow,
    channels: previous.channels || project.channels,
    production_profile:
      previous.production_profile ?? project.production_profile,
    channel_status:
      channelConfirmed(previous)
        ? "confirmed"
        : previous.channel_status || project.channel_status,
    field_sources: mergedSources,
    created_at: previous.created_at || project.created_at,
    updated_at: now,
  };
  fs.writeFileSync(projectFile, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  created.push(`${existed ? "更新" : "创建"}：00_producer/project.json`);
} else if (writeIfMissing("00_producer/project.json", `${JSON.stringify(project, null, 2)}\n`)) {
  created.push("00_producer/project.json");
}
// 画布选择留痕：canvas 阶段会硬校验此文件，默认值不能冒充用户选择。
const selectionFile = path.join(root, "00_producer/canvas-selection.json");
if (registeredCanvas || canvasExplicit || !fs.existsSync(selectionFile)) {
  const selection = {
    version: 1,
    id: registeredCanvas?.id || (canvasProvider === "toonflow" ? "toonflow-default" : canvasProvider),
    label: registeredCanvas?.label || (canvasProvider === "toonflow" ? "Toonflow 本地（默认）" : canvasProvider),
    provider: canvasProvider,
    workspace: canvasWorkspace,
    board: canvasBoard,
    generation_submit: canvasGeneration,
    ui_target: canvasUiTarget,
    ...(canvasApp?.id ? { app: canvasApp } : {}),
    ...(canvasMcp ? { mcp: canvasMcp } : {}),
    ...(canvasWebUrl ? { web_url: canvasWebUrl } : {}),
    ...(Object.keys(canvasModelProbeUrls).length
      ? { model_probe_urls: canvasModelProbeUrls }
      : {}),
    ...(generationSource
      ? {
          generation_source: {
            id: generationSource.id,
            provider: generationSource.provider,
            label: generationSource.label,
            server: generationSource.server || null,
            ui_target: generationSource.ui_target || "web",
            ...(generationSource.web_url ? { web_url: generationSource.web_url } : {}),
            ...(generationSource.app?.id ? { app: generationSource.app } : {}),
            submit: "computer-use",
          },
        }
      : {}),
    source: registeredCanvas ? "registry" : canvasExplicit ? "explicit" : "default",
    selected_at: now,
    applied_at: now,
  };
  fs.mkdirSync(path.dirname(selectionFile), { recursive: true });
  fs.writeFileSync(selectionFile, `${JSON.stringify(selection, null, 2)}\n`, "utf8");
  created.push("00_producer/canvas-selection.json");
}
if (writeIfMissing("06_edit/timeline.json", `${JSON.stringify(timeline, null, 2)}\n`)) created.push("06_edit/timeline.json");
// 片型从项目内容自动推导，写入 auto_profile；没有手工覆盖入口。
if (fs.existsSync(projectFile)) {
  const detected = writeAutoProfile(root);
  if (detected) {
    console.log(`片型自动识别：${detected.label}（依据：${detected.basis.join("；")}）`);
  }
}
if (
  writeIfMissing(
    "02_script/script.example.json",
    `${JSON.stringify(
      {
        lines: [
          {
            line_id: "L001",
            character: "角色",
            text: "把这里换成真正要说出口的台词。",
            voice: "Microsoft Huihui Desktop",
            rate: 0,
            volume: 100,
          },
        ],
      },
      null,
      2,
    )}\n`,
  )
)
  created.push("02_script/script.example.json");
if (writeIfMissing("02_script/script.json", `${JSON.stringify({ lines: [] }, null, 2)}\n`)) created.push("02_script/script.json");
if (
  writeIfMissing(
    "05_audio/voice-api.json",
    `${JSON.stringify(
      {
        base_url: "",
        models_path: "models",
        speech_path: "audio/speech",
        voices_path: null,
        model: "",
        voice: "",
        default_speed: 1,
        voices: [],
        voice_map: {},
        instructions: "",
      },
      null,
      2,
    )}\n`,
  )
)
  created.push("05_audio/voice-api.json");

if (
  writeIfMissing(
    "04_storyboard/storyboard.json",
    `${JSON.stringify({ title, width, height, fps, shots: [], sfx: [], music: null }, null, 2)}\n`,
  )
)
  created.push("04_storyboard/storyboard.json");

// 空 shots 的分镜文件看不到字段，Agent 容易漏写 link / mid_state / segment_id。
// 示例单独成文件，不往项目分镜里塞假镜头（那会被时间线和生成当成真镜头）。
if (
  writeIfMissing(
    "04_storyboard/storyboard.example.json",
    `${JSON.stringify(
      {
        ...JSON.parse(
          fs.readFileSync(
            path.join(
              skillDir,
              segmentLinkMode === "mixed"
                ? "templates/storyboard.mixed.json"
                : "templates/storyboard.json",
            ),
            "utf8",
          ),
        ),
        title,
        width,
        height,
        fps,
      },
      null,
      2,
    )}\n`,
  )
)
  created.push("04_storyboard/storyboard.example.json");

if (
  writeIfMissing(
    "03_direction/visual-bible.json",
    `${JSON.stringify(
      {
        style: {
          medium: "电影写实",
          palette: ["#1A1D21", "#C9A227", "#E8E1D5"],
          lighting: "自然侧光，暖色实用光，低照度保留面部细节",
          lens: "35mm 环境 / 50mm 对话 / 85mm 特写",
          texture: "轻胶片颗粒，低饱和，高光柔化",
          negative: "塑料皮肤、过度磨皮、霓虹赛博、文字水印",
        },
        character_board: boardRaw,
        storyboard_rules: storyboardRules,
        segment_link_mode: segmentLinkMode,
        characters: [],
        locations: [],
        props: [],
      },
      null,
      2,
    )}\n`,
  )
)
  created.push("03_direction/visual-bible.json");

if (
  writeIfMissing(
    "05_assets/asset-manifest.json",
    `${JSON.stringify({ characters: [], locations: [], props: [] }, null, 2)}\n`,
  )
)
  created.push("05_assets/asset-manifest.json");

if (
  writeIfMissing(
    "01_story/premise.md",
    `# ${title} · 选题卡

## 一句话卖点

[人物身份] + [当下目标] + [主要阻碍] + [失败代价] + [独特亮点]

## 一句话故事

[给发布包用的一句话剧情简介；不写营销口号]

## 观众与爽点

- 观众代入谁：
- 爽点落在谁脸上：
- 前 3 秒情绪：
- 结尾情绪：

## 故事引擎

- 每一集重复发生的动作：
- 对手每集怎么反扑：
- 主角每赢一次，暗线增加什么债：

## 形态

- 形态：${series ? "系列短剧" : "单支短片"}
- 集数：${episodes}
- 单集时长：${targetDuration} 秒
- 平台：${platform}

## 人物功能位

| ID | 人物 | 功能位 | 想要 | 害怕 | 说话方式 |
| --- | --- | --- | --- | --- | --- |
| C01 |  | 主角 |  |  |  |

## 结尾承诺

[具体动作/选择/新目标，不写黑屏字幕]
`,
  )
)
  created.push("01_story/premise.md");

if (
  writeIfMissing(
    "01_story/premise-card.md",
    `# ${title} · 选题卡（施工版）

> 先填这张卡，再写骨架。没有一句话卖点、观众代入谁、爽点落点，不许开写分集。

## 一句话卖点

[人物身份] + [当下目标] + [主要阻碍] + [失败代价] + [独特亮点]

## 一句话故事

[给发布包用的一句话剧情简介；不写营销口号]

## 三个必须回答的问题

- 观众跟着谁受气、跟着谁翻盘：
- 每次胜利具体打谁的脸：
- 故事靠什么动作一集一集往前推：

## 形态与平台

- 形态：${series ? "系列短剧" : "单支短片"}
- 集数：${episodes}
- 单集时长：${targetDuration} 秒
- 平台：${platform}

## 改编范围（小说/长文才填）

- 改编方案：${
      adaptationPlan
        ? `01_story/adaptation-plan.md（推荐 ${adaptationPlan.recommended?.episodes ?? "?"} 集 × ${adaptationPlan.recommended?.episode_duration ?? "?"} 秒）`
        : "未生成；小说/长文先跑 plan_adaptation.mjs"
    }
- 建议集数依据：
- 原著范围：
- 保留主线：
- 砍掉支线：
- 合并人物：
- 必须保留的名场面：
- 不能改的人物底线：

## 人物功能位

| ID | 人物 | 功能位 | 想要 | 害怕 | 说话方式 |
| --- | --- | --- | --- | --- | --- |
| C01 |  | 主角 |  |  |  |
| C02 |  | 施压者 |  |  |  |

## 结尾承诺

[最后一个动作/选择/画面]
`,
  )
)
  created.push("01_story/premise-card.md");

// 立项确认后，选题卡里的形态/集数/时长/平台必须跟 project.json 一致；
// 首次建项目时这些值还是 pending 默认，brief 回填后要同步。
const premiseCardPath = path.join(root, "01_story/premise-card.md");
if (fs.existsSync(premiseCardPath) && (brief || assumeAll || hasCliInput)) {
  let card = fs.readFileSync(premiseCardPath, "utf8");
  const before = card;
  card = card
    .replace(/^- 形态：.*$/m, `- 形态：${series ? "系列短剧" : "单支短片"}`)
    .replace(/^- 集数：.*$/m, `- 集数：${episodes}`)
    .replace(/^- 单集时长：.*$/m, `- 单集时长：${targetDuration} 秒`)
    .replace(/^- 平台：.*$/m, `- 平台：${platform}`);
  if (card !== before) fs.writeFileSync(premiseCardPath, card, "utf8");
}

if (
  writeIfMissing(
    "01_story/skeleton.md",
    `# ${title} · 全剧骨架

> 人读版。机器校验以 \`01_story/structure.json\` 为准；两份冲突时先改 JSON。

## 真相底账

| fact_id | 客观真相 | 观众最晚知道 | 逻辑风险 | 补丁 |
| --- | --- | --- | --- | --- |
| F01 |  | 第 集 |  | L01 |

## 明暗双线

- 明线：
- 暗线：
- 对手线：

## 倒计时

- 事件：
- 截止集数：
- 归零后果：

## 知情边界

| fact_id | subject | state | episode | evidence_id |
| --- | --- | --- | --- | --- |
| F01 | audience |  |  |  |
| F01 | protagonist |  |  |  |
| F01 | antagonist |  |  |  |

## 证据阶梯

| evidence_id | 证明什么 | 首次露脸 | 使用集数 | 来源 | 类型 |
| --- | --- | --- | --- | --- | --- |
| E01 | F01 | 第 集 | 第 集 |  | planted |

## 回合表

| 回合 | 集数 | 本回合问题 | 证据 | 对手反扑 | 结算/换局 | 下一回合火种 |
| --- | --- | --- | --- | --- | --- | --- |
| R01 | 1– |  |  |  |  |  |

## 胜利与代价

| win_id | 集数 | 赢了什么 | 代价 | 下一阶段压力 |
| --- | --- | --- | --- | --- |
| W01 |  |  |  |  |

## 逻辑补丁

| patch_id | fact_id | 逻辑洞 | 解释 | 埋于 | 解释于 |
| --- | --- | --- | --- | --- | --- |
| L01 | F01 |  |  | 第 集 | 第 集 |

## 自检

- [ ] 3–5 集一个回合，连续覆盖全剧
- [ ] 每个回合都有证据、反扑、结算、换局、火种
- [ ] 每 8 集至少一次可见胜利
- [ ] 每次胜利都有代价
- [ ] 每件证据先露脸、后使用
- [ ] 每个逻辑洞在揭示前解释
`,
  )
)
  created.push("01_story/skeleton.md");

const structureTemplate = {
  _note: series
    ? "填写后保持 enabled=true，再跑 plan_structure.mjs。structure.json 是唯一事实源。"
    : "单支短片可将 enabled 改为 true 并填 settlements；不填则跳过骨架闸门。",
  enabled: series,
  format: series ? "series" : "short",
  title,
  episodes,
  episode_duration: targetDuration,
  selling_point: "",
  audience_surrogate: "",
  payoff_target: "",
  engine: "",
  promise: { opening: "", final_payoff: "" },
  truth: [],
  countdown: series
    ? { name: "", deadline_ep: episodes, consequence: "" }
    : null,
  units: [],
  rounds: [],
  paywalls: [],
  knowledge: [],
  evidence: [],
  wins: [],
  logic_patches: [],
  settlements: series
    ? []
    : [
        { at_ratio: 0.25, change: "" },
        { at_ratio: 0.6, change: "" },
        { at_ratio: 0.88, change: "" },
      ],
};
if (
  writeIfMissing(
    "01_story/structure.json",
    `${JSON.stringify(structureTemplate, null, 2)}\n`,
  )
)
  created.push("01_story/structure.json");

if (
  writeIfMissing(
    "01_story/beats.md",
    `# 节拍表

> 单支短片用一张六拍表；系列项目按集复制，每集标 \`episode_id\` 与 \`round_id\`。

| episode_id | round_id | beat_id | 时间 | 事件 | 局面变化 | 承诺推进 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | R01 | B01 | 0–8s |  |  |  |
| 1 | R01 | B02 | 8–22s |  |  |  |
| 1 | R01 | B03 | 22–50s |  |  |  |
| 1 | R01 | B04 | 50–70s |  |  |  |
| 1 | R01 | B05 | 70–82s |  |  |  |
| 1 | R01 | B06 | 82–90s |  |  |  |
`,
  )
)
  created.push("01_story/beats.md");

if (
  writeIfMissing(
    "01_story/promise-ledger.md",
    `# 承诺账本

| promise_id | 何时许诺 | 许诺内容 | 证据_id | 兑现集/位置 | 兑现方式 | 代价 | 是否成立 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P01 | 首镜 |  |  |  |  |  | 待写 |
`,
  )
)
  created.push("01_story/promise-ledger.md");

if (
  writeIfMissing(
    "02_script/table-read.md",
    `# 试读与时长校准\n\n| 场次 | 台词字数 | 估算秒数（4 字/秒） | 镜头总时长 | 差额 | 处理 |\n| --- | --- | --- | --- | --- | --- |\n|  |  |  |  |  |  |\n\n> 对白总时长不超过目标时长的 85%；超长时先砍解释，不砍转折。\n`,
  )
)
  created.push("02_script/table-read.md");

if (
  writeIfMissing(
    "03_direction/lookbook.md",
    `# ${title} · 导演阐述\n\n## 观众第一眼看到什么\n\n[一个异常、冲突或结果，不写空镜]\n\n## 摄影机站在谁那边\n\n[旁观 / 跟随 / 压迫 / 窥视]\n\n## 空间怎么建立\n\n[门、窗、桌、人物距离，一句话说清]\n\n## 光怎么讲故事\n\n[主光方向、明暗对比、时间变化]\n\n## 色彩怎么变化\n\n[开场 / 升级 / 兑现三个阶段的主色]\n\n## 最后一个画面是什么\n\n[落点、留白或新问题]\n`,
  )
)
  created.push("03_direction/lookbook.md");

if (
  writeIfMissing(
    "06_video/video-tasks.json",
    `${JSON.stringify(
      {
        provider: null,
        model_id: null,
        tasks: [],
        note: "提交视频任务后逐条记录 shot_id、task_id、输入版本、状态、输出文件与费用。",
      },
      null,
      2,
    )}\n`,
  )
)
  created.push("06_video/video-tasks.json");

if (
  writeIfMissing(
    "04_storyboard/shotlist.csv",
    [
      "shot_id,segment_id,episode_id,round_id,beat_id,scene_id,characters,story_goal,shot_size,camera,start_state,action,mid_state,camera_move,end_state,link_mode,link_from,link_anchor,duration,gen_duration,dialogue_ids,evidence_id,reveal_to,audio_mode,transition,subtitle,status,notes",
      "S001,SEG01,1,R01,B01,LOC01,C01,让观众看见人物把手机翻面扣下,中景,平视,人物坐在桌前,把手机翻面扣下,手机翻到一半,固定,手机屏幕朝下,open,,new-composition,4.0,5,L001,,,replace,cut,示例行可删除；以 storyboard.json 为准,draft,示例行可删除",
    ].join("\n") + "\n",
  )
)
  created.push("04_storyboard/shotlist.csv");

const episodesMeta = {
  label: "改编范围与系列长度",
  question: adaptationPlan
    ? `改编规划建议 ${adaptationPlan.recommended.episodes} 集 × ${adaptationPlan.recommended.episode_duration} 秒，覆盖「${adaptationPlan.range?.start_title ?? "第 1 章"}」→「${adaptationPlan.range?.end_title ?? ""}」（第 ${adaptationPlan.range?.end_chapter ?? "?"} 章）；原著容量 ${adaptationPlan.capacity?.min_episodes ?? "?"}–${adaptationPlan.capacity?.max_episodes ?? "?"} 集。选 A/B/C 或直接给集数。`
    : "小说/长文先跑 plan_adaptation.mjs 产出 2–3 个方案；单支短片填 1。",
  why: "集数决定单元链、回合数、总镜头与成本，后改等于重排全剧",
  fallback: episodes,
};
const metaFor = (key) =>
  CREATIVE[key] ||
  (key === "episodes" ? episodesMeta : key === "ratio" ? {
    label: "画幅比例",
    question: `只选择比例：${ASPECT_RATIOS.join(" / ")}。平台建议 ${platformProfile?.aspect || "无"}，不代替你的确认。`,
    why: "统一约束分镜、首帧、视频提示词、模型节点与最终导出",
    fallback: platformProfile?.aspect || "9:16",
  } : key === "resolution" ? {
    label: "分辨率",
    question: `已选画幅 ${aspect || "（先选比例）"}；请再选择 ${RESOLUTIONS.join(" / ")}。`,
    why: "比例不决定像素尺寸；分辨率还影响模型可用档位和单镜时长",
    fallback: "1080P",
  } : { label: key, question: "", why: "", fallback: "" });

const assumptionLines = (source) =>
  Object.entries(fieldSources)
    .filter(([, value]) => value === source)
    .map(([key]) => {
      const label = metaFor(key).label;
      const rawValue = key in creative ? creative[key] : project[key];
      const value =
        rawValue && typeof rawValue === "object" ? JSON.stringify(rawValue) : rawValue;
      return `- ${label}：${value}`;
    })
    .join("\n") || "- 无";

const assumptionsBody = `# 创作假设

> 只记录用户未指定的项。创作项未确认前不得进入阶段 1。

## 已由用户确认

${assumptionLines("user")}

## 采用默认（用户授权“你定”）

${assumptionLines("assumed")}

## 待用户确认（阻塞）

${pendingFields.map((key) => `- [ ] ${metaFor(key).label}：${metaFor(key).why}`).join("\n") || "- 无"}

## 输出渠道（阶段 0.5，立项后立即）

- [ ] 路线 A/B/C 与图片/视频模型：由用户在 plan_channels.mjs 的真实清单里选。未选定前只能做改编容量评估，不能写剧本、分镜或生图。

## 技术默认（不阻塞，可随时改）

- 形态：${series ? "系列短剧" : "单支短片"}，${episodes} 集
- 画幅：${aspect || "待选"}；分辨率：${resolution || "待选"}${width ? `（${width}x${height}）` : ""}，${fps}fps
- 语言：中文
- 字幕：中文硬字幕 + 外挂 SRT
- 编码：H.264 / AAC，faststart
- 分段衔接：${
  segmentLinkMode === "tail-frame"
    ? "尾帧续接（上一镜可用段末帧作为下一镜首帧，按分镜顺序生成）"
    : segmentLinkMode === "ref2va"
      ? "Ref2VA 参考接力（本镜计划首帧 + 上一镜末尾参考视频，各镜独立生成）"
      : segmentLinkMode === "mixed"
        ? "逐镜混排（每个镜头在 FL2VA 强首帧与 Ref2VA 多模态参考中选一个，不叠加）"
        : "各镜独立（不抽上一镜尾帧）"
}
`;

const assumptionsFile = path.join(root, "00_producer/assumptions.md");
if (brief || assumeAll || !fs.existsSync(assumptionsFile)) {
  fs.writeFileSync(assumptionsFile, assumptionsBody, "utf8");
  created.push("00_producer/assumptions.md");
}

if (
  writeIfMissing(
    "08_records/decision-log.md",
    `# 决策记录\n\n| 时间 | 阶段 | 决策 | 理由 | 影响 |\n| --- | --- | --- | --- | --- |\n| ${now} | 立项 | 建立项目 | 用户要求成片 | 进入策划 |\n`,
  )
)
  created.push("08_records/decision-log.md");

if (
  writeIfMissing(
    "08_records/review.md",
    `# 发布复盘\n\n> 发布后填写。没有真实数据就留空，不编造播放量或留存。\n\n## 条件\n\n- 发布日期：\n- 平台：\n- 版本：\n- 是否投放：\n\n## 数据\n\n| 指标 | 数值 | 来源 |\n| --- | --- | --- |\n| 播放 |  |  |\n| 3 秒留存 |  |  |\n| 完播 |  |  |\n| 互动 |  |  |\n\n## 观察\n\n- 开头流失：\n- 中段流失：\n- 结尾反应：\n- 评论问题：\n\n## 下一轮只改一个变量\n\n[钩子 / 节奏 / 结尾 / 封面 / 字幕，只选一个]\n\n## 反证\n\n如果数据不支持上述判断，还可能是：\n`,
  )
)
  created.push("08_records/review.md");

if (
  writeIfMissing(
    "README.md",
    `# ${title}\n\n## 快速命令\n\n\`\`\`powershell\n# 0. 小说/长文先算文本容量、出 A/B/C 改编方案\nnode <skill>/scripts/plan_adaptation.mjs --project . --source "<小说文件或目录>"\nnode <skill>/scripts/plan_adaptation.mjs --project . --check\n\n# 1. 系列项目先跑故事骨架闸门（单支短片可跳过）\nnode <skill>/scripts/plan_structure.mjs --project . --require\n\n# 2. 写完 01_story、02_script、03_direction、04_storyboard 后，一键出片\nnode <skill>/scripts/auto_film.mjs --project .\n#    系列项目一集一个成片（分镜至少 2 集有 episode_id）：\nnode <skill>/scripts/auto_film.mjs --project . --per-episode\n\n# 也可分步：\nnode <skill>/scripts/make_cards.mjs --project .   # 无首帧图时生成信息卡\nnode <skill>/scripts/make_review_sheets.mjs --project . --input 05_assets/frames --out 05_assets/review/ai\nnode <skill>/scripts/build_voice.mjs --project .  # 逐句配音\nnode <skill>/scripts/build_timeline.mjs --project . --force\nnode <skill>/scripts/render_film.mjs --project .\nnode <skill>/scripts/qc_video.mjs --project .     # 自动生成 review/ai 联系表\nnode <skill>/scripts/build_publish_kit.mjs --project .\n\`\`\`\n\n## 目录\n\n- \`01_story/\` 选题卡、骨架、structure.json、节拍、承诺账本\n- \`02_script/episodes/\` 按集剧本；\`script.json\` 逐句台词\n- \`03_direction/\` 导演阐述、视觉设定\n- \`04_storyboard/\` 分镜表、镜头 CSV\n- \`05_assets/\` 角色、场景、道具、首帧、信息卡\n- \`05_audio/\` 配音、音乐、音效\n- \`06_video/clips/\` 生成或实拍片段\n- \`06_video/video-tasks.json\` 视频任务台账（路线 A）\n- \`06_edit/timeline.json\` 最终时间线（唯一渲染输入）\n- \`07_delivery/\` 成片、字幕、QC、联系表、封面、发布包\n\n## 完成标准\n\n1. 系列项目 \`plan_structure.mjs --require\` 退出码 0。\n2. \`07_delivery/film.mp4\` 可播放；按集出片时为 \`07_delivery/E01.mp4\` 等。\n3. 字幕与成片对白一致；按集时在 \`07_delivery/episodes/EXX/subtitles.srt\`。\n4. \`07_delivery/qc-report.md\` 自动检查通过，人工必检完成。\n5. \`07_delivery/publish-kit.md\` 与封面已生成。\n6. \`07_delivery/review/ai/index.md\` 联系表已按批次审完，失败镜头高清复核有记录。\n7. 交付说明写清已验证与未验证项。\n`,
  )
)
  created.push("README.md");

console.log(`项目目录：${root}`);
console.log(created.length ? `已创建：\n- ${created.join("\n- ")}` : "所有基础文件已存在，未覆盖。");

// structure.json 是故事骨架的唯一事实源，不能跟着立项自动改；但两边集数/时长
// 不一致时，plan_structure 会按旧集数校验，必须提前说清。
const structureFile = path.join(root, "01_story/structure.json");
if (fs.existsSync(structureFile)) {
  try {
    const structure = JSON.parse(fs.readFileSync(structureFile, "utf8").replace(/^\uFEFF/, ""));
    const mismatches = [];
    if (Number(structure.episodes) !== episodes) {
      mismatches.push(`集数 structure=${structure.episodes} / project=${episodes}`);
    }
    if (Number(structure.episode_duration) !== targetDuration) {
      mismatches.push(
        `单集时长 structure=${structure.episode_duration}s / project=${targetDuration}s`,
      );
    }
    if (mismatches.length) {
      console.warn(
        `\n注意：01_story/structure.json 与立项不一致（${mismatches.join("；")}）。\n` +
          "structure.json 是故事骨架的唯一事实源，plan_structure 按它校验；请同步修改后再写分集。",
      );
    }
  } catch {
    // 结构文件损坏留给 plan_structure 报错，这里不重复。
  }
}

if (pendingFields.length) {
  console.log("\n=== 立项确认卡（阻塞） ===");
  console.log("进入阶段 1（故事）之前，必须先由用户确认以下创作项。\n");
  pendingFields.forEach((key, index) => {
    const meta = metaFor(key);
    console.log(`${index + 1}. ${meta.label}：${meta.question}`);
    console.log(`   影响：${meta.why}`);
    console.log(
      `   当前填写：${
        key === "episodes"
          ? `${episodes} 集 × ${
              fieldSources.duration === "pending" ? "时长待确认" : `${targetDuration} 秒`
            }${
              adaptationCapacity
                ? `（原著容量建议 ${adaptationCapacity.recommended_episodes} 集，可支撑 ${adaptationCapacity.min_episodes}–${adaptationCapacity.max_episodes} 集）`
                : ""
            }`
          : key === "duration" && fieldSources.duration === "pending"
            ? "未确认（必须由用户指定，不得采用默认值）"
            : key in creative
              ? creative[key]
              : project[key]
      }`,
    );
  });
  if (pendingFields.includes("duration")) {
    console.log(
      "\n时长是硬闸门：先读剧本，判断单支/系列、推荐时长和集数，给出 2–3 个方案及理由，再请用户选择或自填；不能只问数字，也不能替用户决定。",
    );
  }
  if (pendingFields.includes("episodes") && !adaptationPlan) {
    console.log("\n这是小说/长文：先跑改编规划，不要直接按默认 1 集开写：");
    console.log(
      `  node scripts/plan_adaptation.mjs --project "${root}" --source "<小说文件或目录>"`,
    );
    console.log("把产出的 A/B/C 方案给用户选，再用 --brief 回填 episodes。");
  }
  console.log("\n把用户答复写成 JSON 后重跑本命令：");
  console.log(`  node scripts/new_project.mjs --dir "${root}" --brief brief.json`);
  console.log('示例：{"genre":"都市悬疑","emotional_promise":"反转后释然","audience":"20-30 岁通勤族","duration":90}');
  console.log(
    '素材与版式示例：{"input_mode":"novel","character_board":"four-panel","segment_link_mode":"mixed","storyboard_rules":{"shot_pace":"fast","dialogue_density":"dense","shot_count":24,"shot_seconds":4}}',
  );
  console.log('用户说“你定”时，改用 --assume 把默认值标记为已采用。');
  console.log("\n未确认前不要写剧本、不要生图、不要提交付费任务。");
} else {
  console.log(`\n立项已确认（${assumeAll ? "默认值已被用户授权采用" : "全部来自用户答复"}）。`);
  console.log("下一步：填写 01_story/（系列先跑 plan_structure.mjs --require）与 02_script/，再做分镜和 timeline。");
}

const confirmedProject = (() => {
  try {
    return JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
})();
console.log("\n=== 导演风格选择（渠道后、分镜定稿前） ===");
console.log(`  node scripts/pick_style.mjs --project "${root}"`);
  console.log("把 3 条候选交给用户选择；用户选定后加 --from-user，用户明确说“你定”时才加 --assume。");
  console.log("风格不能由 Agent 默认：不要跳过候选、直接把自选记成“用户选择”。");
const channelConfig = confirmedProject.channels || null;
console.log("\n=== 输出渠道预检（立项后、写剧本前） ===");
const channelReady = channelConfirmed(confirmedProject);
if (channelReady) {
  console.log(
    `已确认：路线 ${channelConfig?.route || "-"}｜图片 ${channelConfig?.image_model || "-"}｜视频 ${
      channelConfig?.video_model_fl2va || channelConfig?.video_model_ref2va
        ? `FL2VA=${channelConfig.video_model_fl2va || "-"} / Ref2VA=${channelConfig.video_model_ref2va || "-"}`
        : channelConfig?.video_model || "-"
    }`,
  );
} else {
  console.log("图片/视频模型尚未选定。先列 Toonflow 当前真实可用项，再由用户选定：");
  console.log(`  node scripts/plan_channels.mjs --project "${root}"`);
  console.log(
    `  node scripts/plan_channels.mjs --project "${root}" --route A ` +
      '--image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>"',
  );
  console.log("路线 B 可省略 --video-model；Toonflow 不可用时可加 --route B/C --force 记录保底。");
  console.log(
    "未选定前只能做改编容量评估：不要写剧本、写分镜、发布画布，也不要生图或提交视频任务。\n" +
      "原因：镜头时长、动作密度、参考图数量与接力方式都要按选定模型写，先写后选只能重排。",
  );
}
