#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { findFrameFile } from "./lib/timeline.mjs";
import { assertCanvasBoardFresh } from "./lib/canvas-board.mjs";
import {
  previousOutputUsage,
  resolveShotVideoRoute,
} from "./lib/video-modes.mjs";
import {
  channelConfirmed,
  channelGate,
  storyboardContractProblems,
} from "./lib/channel-gate.mjs";
import { creationGateProblems } from "./lib/creation-gates.mjs";
import { enforceDirectingGates } from "./lib/directing-gates.mjs";
import { detectProjectProfile, writeAutoProfile } from "./lib/auto-profile.mjs";
import { deliveryPlanOf } from "./lib/delivery-plan.mjs";
import { audioReadiness, resolveVoiceFile, voiceAcceptanceProblems } from "./lib/audio-readiness.mjs";
import { episodeScope } from "./lib/episode-scope.mjs";
import { audioSourceProblems } from "./lib/audio-sources.mjs";
import {
  isRouteB,
  readJsonFile as readRouteSampleFile,
  sampleGateProblems,
  sampleFileOf,
} from "./lib/route-b-sample.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/auto_film.mjs --project <项目目录> [选项]

主片已就位后一键跑完：首帧补齐 → 配音 → 时间线 → 渲染 → 质检 → 发布包 → 衍生剪辑。
不写选题卡、骨架、剧本和分镜；这些必须先由 Agent 完成。渠道未确认时直接退出码 2。
入口会校验立项确认、系列结构闸门与台词保真报告；缺一项直接退出码 2。

  --no-voice              跳过配音生成
  --keep-timeline         保留已有时间线，不强制重建
  --episode E01           路线 A 只渲染指定集，沿用已验收的配音
  --per-episode           按集出片；系列项目默认如此
  --combine-series        系列项目显式合成一个合集
  --allow-silent          允许整片无台词
  --no-derivatives        跳过 90 秒亮点与预告
  --b-sample              路线 B 先只出样张，供人工验收；不渲染整片
  --b-sample-mark <标记>  记录路线 B 样张结论，如 "S001=pass,S004=pass"
  --allow-cards           缺首帧时允许信息卡兜底
  --highlight-seconds <秒>  亮点时长，默认 90
  --trailer-seconds <秒>    预告时长，默认 180
  --interval <秒>         片段间隔停顿
  --reveal-ending         预告保留结局画面`);
  process.exit(0);
}
if (args.interval === true) {
  console.error("--interval 需要一个秒数。");
  process.exit(1);
}
if (args.interval !== undefined && (!Number.isFinite(Number(args.interval)) || Number(args.interval) <= 0)) {
  console.error(`--interval 必须是大于 0 的秒数，收到 "${args.interval}"。`);
  process.exit(1);
}
for (const flag of ["highlight-seconds", "trailer-seconds"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个秒数。`);
    process.exit(1);
  }
}
if (!args.project) {
  console.error(
    "用法：node scripts/auto_film.mjs --project <项目目录> [--no-voice] [--keep-timeline] [--combine-series] [--allow-silent] [--no-derivatives] [--allow-cards]\n" +
      "       [--highlight-seconds <秒>] [--trailer-seconds <秒>] [--reveal-ending]",
  );
  process.exit(1);
}

// 这两个参数只在入口读了文件，却没有传给下游 build_timeline/build_voice，
// 结果预检用自定义分镜、构建时又读默认路径，跑到一半才失败。与其半支持，
// 不如明确拒绝：全流程固定使用项目内的标准路径。
for (const flag of ["board", "script"]) {
  if (args[flag] !== undefined) {
    console.error(
      `auto_film 不支持 --${flag}：全流程按项目标准路径读取 04_storyboard/storyboard.json 与 02_script/script.json。\n` +
        `需要自定义路径时，请改用分步命令（build_timeline --storyboard、build_voice --script）。`,
    );
    process.exit(1);
  }
}

const project = path.resolve(String(args.project));
// 每次一键成片都重新识别片型，避免立项后改过集数或内容类型仍沿用旧判断。
const autoProfile = args.episode ? detectProjectProfile(project) : writeAutoProfile(project);
if (autoProfile) {
  console.log(`片型自动识别：${autoProfile.label}（依据：${autoProfile.basis.join("；")}）`);
}
const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const boardFile = path.join(project, args.board || "04_storyboard/storyboard.json");
const scriptFile = path.join(project, args.script || "02_script/script.json");
const scope = episodeScope(project, args.episode);
if (scope && args["combine-series"]) throw new Error("指定单集时不能同时合成合集。");
const buildDerivatives = !scope && !args["no-derivatives"];

// 先拦渠道再读分镜：否则“没分镜/没资产”的报错会盖住真正的阻塞原因。
const entryConfig = (() => {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8").replace(/^\uFEFF/, ""),
    );
  } catch {
    return {};
  }
})();
const entryGate = channelGate(project);
if (!entryGate.confirmed || entryGate.missing.length) {
  const detail = entryGate.missing.length
    ? `（缺：${entryGate.missing.join("、")}）`
    : "";
  console.error(
    `输出渠道未确认${detail}：一键成片前必须先由用户选定路线与模型。\n` +
      `  node scripts/plan_channels.mjs --project "${project}"`,
  );
  process.exit(2);
}

// 创作层三道闸门：立项、结构、台词。此前只有文档要求，一键成片可以直接
// 绕过；现在在入口统一拦下，报告过期也算没跑过。
const creationGate = creationGateProblems(project, entryConfig);
for (const item of creationGate.warnings) console.warn(`提示：${item}`);
if (creationGate.problems.length) {
  console.error(
    `创作层闸门未通过，不能进入成片：\n${creationGate.problems
      .map((item) => `- ${item}`)
      .join("\n")}`,
  );
  process.exit(2);
}

if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}

try {
  assertCanvasBoardFresh(project, { context: "自动成片" });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

function step(name, script, extra = []) {
  const bin = path.join(skillDir, "scripts", script);
  console.log(`\n=== ${name} ===`);
  const result = spawnSync(
    process.execPath,
    [bin, "--project", project, ...extra],
    { stdio: "inherit", windowsHide: true },
  );
  if (result.status !== 0) {
    console.error(`\n${name}失败，已停止。修复后重跑本命令即可。`);
    process.exit(result.status || 1);
  }
}

function initContentReview(extra = []) {
  const bin = path.join(skillDir, "scripts", "review_content.mjs");
  console.log("\n=== 生成内容验收清单 ===");
  const result = spawnSync(process.execPath, [bin, "--project", project, "--init", ...extra], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0 && result.status !== 2) process.exit(result.status || 1);
  return result.status === 0;
}

function printContentReviewPending(pending) {
  console.log(
    `\n=== 内容验收未完成 ===\n${pending.join("、")} 的成片与技术 QC 已保留。先按 \`review/ai/index.md\` 的联系表批次看片，` +
      "只对失败镜头打开高清原图；再用 review_content.mjs 逐项记录七项验收。" +
      "系列项目每集验收后开新会话，新会话先读 review-packet.json 与 content-acceptance.json。" +
      "未全过不会生成发布包或衍生交付。全部 pass 后，重跑本命令完成交付。",
  );
}

// 接缝审计是辅助证据：SSIM 低不等于一定穿帮（快速运动、调色都可能拉低），
// 所以不让它中断成片，只把失败项显式打印出来并要求人工看切点图。
function auditStep(name, script, extra = []) {
  const bin = path.join(skillDir, "scripts", script);
  console.log(`\n=== ${name} ===`);
  const result = spawnSync(
    process.execPath,
    [bin, "--project", project, ...extra],
    { stdio: "inherit", windowsHide: true },
  );
  if (result.status !== 0) {
    console.warn(`${name}有失败项，见报告；不阻断成片，但交付前必须人工复核。`);
  }
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    // 直接抛 JSON.parse 堆栈会让用户看到一段内部路径；指出文件与行列更有用。
    console.error(`JSON 解析失败：${file}\n${error.message}`);
    process.exit(1);
  }
}

function timelineAudioCount(file) {
  const plan = readJson(file, null);
  if (!plan) return 0;
  const shotAudio = (plan.shots || []).filter(
    (shot) => shot.audio && shot.audio_mode !== "mute",
  ).length;
  // build_timeline 对“多句台词 + audio_mode=mute”写 dialogue.mute，只上字幕；
  // 这里若继续计数，会把纯字幕集误判成有声，QC 不放行静音。
  const dialogue = (plan.dialogue || []).filter((line) => line?.source && !line.mute).length;
  const sfx = (plan.sfx || []).filter((item) => item?.source).length;
  const music = plan.music?.source ? 1 : 0;
  return shotAudio + dialogue + sfx + music;
}

const board = readJson(boardFile, null);
const allShots = (Array.isArray(board) ? board : board?.shots) || [];
const shots = scope?.shots || allShots;
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头。先写分镜，再运行 auto_film。");
  process.exit(1);
}
const projectConfig = readJson(path.join(project, "00_producer/project.json"), {});
const channels = projectConfig.channels || {};
const channelRoute = String(channels.route || "").trim().toUpperCase();
const hasVisualChannel =
  Boolean(channels.image_model) || channelRoute === "A";

const directing = enforceDirectingGates(project, allShots, { context: "自动成片" });
for (const item of directing.warnings) console.warn(`提示：${item}`);
if (directing.problems.length) {
  console.error(
    `导演闸门未通过，不能成片：\n${directing.problems
      .map((item) => `- ${item}`)
      .join("\n")}`,
  );
  process.exit(2);
}

// 一键成片最容易绕过前面的闸门：没选模型就先出信息卡，最后交付一部
// 和视频路线无关的片子。这里要求渠道必须先由用户确认。
if (!channelConfirmed(projectConfig)) {
  console.error(
    "输出渠道未确认：一键成片前必须先由用户选定路线与模型。\n" +
      `  node scripts/plan_channels.mjs --project "${project}"`,
  );
  process.exit(2);
}

// 渠道确认不等于分镜与渠道一致：一键成片最容易拿一份“先写后选”的
// 分镜直接跑完，所以这里也要验封印。
const contractProblems = storyboardContractProblems(board, projectConfig, project);
if (contractProblems.length) {
  console.error(
    `分镜与渠道未对齐：\n${contractProblems.map((item) => `- ${item}`).join("\n")}\n` +
      "先跑 node scripts/plan_shot_prompts.mjs 复审并盖章。",
  );
  process.exit(2);
}

// 系列项目默认一集一个 mp4、一份字幕、一次 QC；合集必须显式选择。
const episodeIds = [
  ...new Set(shots.map((shot) => (shot.episode_id === undefined ? 1 : Number(shot.episode_id)))),
]
  .filter((value) => Number.isInteger(value) && value >= 1)
  .sort((a, b) => a - b);
const deliveryPlan = deliveryPlanOf({
  config: projectConfig,
  shots,
  perEpisode: Boolean(args["per-episode"]),
  combineSeries: Boolean(args["combine-series"]),
});
if (deliveryPlan.error) {
  console.error(deliveryPlan.error);
  process.exit(1);
}
const perEpisode = deliveryPlan.per_episode;
if (perEpisode && !args["per-episode"]) {
  console.log("系列项目默认逐集交付；需要合集时请显式加 --combine-series。");
}
const badEpisodeShots = shots.filter((shot) => {
  if (shot.episode_id === undefined) return false;
  const value = Number(shot.episode_id);
  return !Number.isInteger(value) || value < 1;
});
if (badEpisodeShots.length) {
  const detail = badEpisodeShots
    .map((shot) => `${shot.shot_id || "(未命名)"}=${shot.episode_id}`)
    .join(", ");
  if (perEpisode) {
    console.error(
      `以下镜头的 episode_id 不是正整数，按集出片会漏掉：${detail}。先改分镜再重跑。`,
    );
    process.exit(1);
  }
  console.warn(`以下镜头的 episode_id 不是正整数，按集出片会漏掉：${detail}`);
}

if (perEpisode) {
  const noEpisode = shots.filter((shot) => shot.episode_id === undefined);
  if (noEpisode.length) {
    console.error(
      `--per-episode 要求每个镜头都写 episode_id；以下镜头没写：${noEpisode
        .map((shot) => shot.shot_id || "(未命名)")
        .join(", ")}。先补分镜再重跑。`,
    );
    process.exit(1);
  }
}

const missing = shots.filter((shot) => {
  const shotId = shot.shot_id || "";
  const clipExists = ["mp4", "mov", "webm", "mkv"].some((ext) =>
    fs.existsSync(path.join(project, "06_video/clips", `${shotId}.${ext}`)),
  );
  if (clipExists) return false;
  // 尾帧接力的镜头在视频生成前可以先用上一镜尾帧做首帧运镜，
  // 不应再生成一张与接缝无关的排版信息卡。
  const routeInfo = resolveShotVideoRoute(
    shot,
    projectConfig.segment_link_mode || "parallel",
  );
  const globalIndex = shots.indexOf(shot);
  const outputUsage = previousOutputUsage(
    shot,
    routeInfo.route,
    globalIndex > 0 ? shots[globalIndex - 1] : null,
  );
  if (
    !routeInfo.conflict &&
    routeInfo.route === "fl2va" &&
    outputUsage.use &&
    (shot.link?.from || shots[globalIndex - 1]?.shot_id) &&
    findFrameFile(
      project,
      `${shot.link?.from || shots[globalIndex - 1]?.shot_id}_tail`,
    )
  ) {
    return false;
  }
  if (shotId && findFrameFile(project, shotId)) return false;
  if (shot.source || shot.frame || shot.video) {
    const file = path.resolve(project, shot.source || shot.frame || shot.video);
    return !fs.existsSync(file);
  }
  if (!shotId) {
    console.warn("发现没有 shot_id 的镜头；自动信息卡无法命名，请先补 shot_id。");
  }
  return true;
});

if (channelRoute === "A") {
  const missingClips = shots.filter((shot) => {
    const shotId = shot.shot_id || "";
    return !shotId || !["mp4", "mov", "webm", "mkv"].some((ext) =>
      fs.existsSync(path.join(project, "06_video/clips", `${shotId}.${ext}`)),
    );
  });
  if (missingClips.length) {
    console.error(
      `路线 A 有 ${missingClips.length} 个镜头没有视频片段：${missingClips.map((shot) => shot.shot_id || "(未命名)").join("、")}。\n` +
        "不能用首帧/尾帧运镜静默替代。先用 toonflow_bridge.mjs 补齐 06_video/clips；" +
        "要改成首帧运镜，必须重新确认路线 B 并重审分镜，--allow-cards 不能替代路线切换。",
    );
    process.exit(2);
  }
}

if (missing.length) {
  // 路线 C 是实拍混剪：缺的就是镜头本身，不能用信息卡顶替，
  // 否则交付出去会变成“文字卡+局部实拍”的伪成片。
  if (channelRoute === "C") {
    console.error(
      `路线 C 有 ${missing.length} 个镜头缺实拍素材，不能用信息卡兜底：`,
    );
    for (const shot of missing) {
      const declared = shot.source || shot.frame || shot.video;
      const note = declared ? `（声明的 ${declared} 不存在）` : "（未声明 source/video 路径）";
      console.error(`- ${shot.shot_id || "(未命名)"}${note}`);
    }
    console.error("把实拍片段放到分镜声明的路径后重跑；或明确改走路线 A/B。");
    process.exit(1);
  }
  if (hasVisualChannel && !args["allow-cards"]) {
    console.error(
      `有 ${missing.length} 个镜头没有可用首帧或视频片段，但项目已选定图片模型/路线 A。` +
        "此时生成排版信息卡会把写实画面静默降级，已停止。",
    );
    for (const shot of missing) {
      const declared = shot.source || shot.frame || shot.video;
      const note = declared ? `（声明的 ${declared} 不存在）` : "";
      console.error(`- ${shot.shot_id || "(未命名)"}${note}`);
    }
    console.error("先补齐首帧/片段，或明确加 --allow-cards 接受信息卡版本。");
    process.exit(1);
  }
  console.log(
    `有 ${missing.length} 个镜头没有可用素材，将生成排版信息卡兜底${args["allow-cards"] ? "（--allow-cards 已显式允许）" : ""}：`,
  );
  for (const shot of missing) {
    const declared = shot.source || shot.frame || shot.video;
    const note = declared ? `（声明的 ${declared} 不存在）` : "";
    console.log(`- ${shot.shot_id || "(未命名)"}${note}`);
  }
  step("生成信息卡", "make_cards.mjs");
} else {
  console.log(`素材检查：${shots.length} 个镜头均有现成素材，跳过信息卡。`);
}

const script = readJson(scriptFile, { lines: [] });
const lines = Array.isArray(script) ? script : script.lines || [];
// 原生对白镜头的台词由视频模型直接生成，成片保留片段原声；
// 这类镜头不需要 TTS 文件，也不能被 --no-voice 误判成“缺配音”。
// 但片段必须已经生成，否则没有任何可用人声，仍按缺配音处理。
function hasNativeClip(shot) {
  const shotId = shot.shot_id || "";
  if (!shotId) return false;
  return ["mp4", "mov", "webm", "mkv"].some((ext) =>
    fs.existsSync(path.join(project, "06_video/clips", `${shotId}.${ext}`)),
  );
}
function needsPostVoice(shot) {
  return !(shot.native_dialogue === true && hasNativeClip(shot));
}
function findMissingVoice() {
  const missing = [];
  for (const shot of shots) {
    if (!needsPostVoice(shot)) continue;
    const lineIds = shot.line_id
      ? [shot.line_id]
      : Array.isArray(shot.dialogue_ids)
        ? shot.dialogue_ids
        : shot.dialogue_id
          ? [shot.dialogue_id]
          : [];
    for (const id of lineIds) {
      if (!resolveVoiceFile(project, id)) {
        missing.push(`${shot.shot_id || "(未命名)"}:${id}`);
      }
    }
  }
  return missing;
}
const missingVoice = findMissingVoice();
const nativeWithoutClip = shots.filter(
  (shot) => shot.native_dialogue === true && !hasNativeClip(shot),
);
if (nativeWithoutClip.length) {
  console.warn(
    `以下镜头声明原生对白但还没有视频片段，将按后期配音检查：${nativeWithoutClip
      .map((shot) => shot.shot_id || "(未命名)")
      .join(", ")}。先补齐片段，或把 native_dialogue 改回 false。`,
  );
}
if (scope || args["no-voice"]) {
  console.log("已指定 --no-voice，跳过配音。");
  // --no-voice 只跳过“生成”，不解除分镜对已存在配音的依赖。缺音频时
  // build_timeline 会拒绝，这里提前说清是哪几句，避免跑到一半才失败。
  if (missingVoice.length) {
    console.error(
      `--no-voice 只跳过配音生成，但这些台词没有现成音频：${missingVoice.join(", ")}。\n` +
        "去掉 --no-voice 让技能生成配音，或先运行 build_voice.mjs；" +
        "若成片不要这些台词，先从分镜删除 dialogue_ids。",
    );
    process.exit(1);
  }
} else if (lines.length === 0) {
  console.log("script.json 没有台词，跳过配音；成片只保留分镜里手写的字幕与环境声。");
} else {
  const manifestFile = path.join(project, "05_audio/voice-manifest.json");
  const manifest = fs.existsSync(manifestFile) ? readJson(manifestFile, null) : null;
  const apiEngine = /api|openai-compatible/i.test(String(manifest?.engine || ""));
  if (apiEngine) {
    const stale =
      fs.statSync(scriptFile).mtimeMs > fs.statSync(manifestFile).mtimeMs;
    if (stale) {
      console.error(
        "检测到 API 配音清单，但剧本更新时间晚于清单；为避免用本机 TTS 覆盖云端音频，已停止。\n" +
          "重跑 build_voice_api.mjs 更新配音，或在不改台词的情况下加 --no-voice 明确沿用现有音频。",
      );
      process.exit(1);
    }
    console.log("检测到 API 配音清单，沿用现有音频，不调用本机 TTS。");
  } else {
    const stale =
      !manifest ||
      fs.statSync(scriptFile).mtimeMs > fs.statSync(manifestFile).mtimeMs;
    if (stale) {
      console.log("剧本已更新或尚无配音清单，重新生成全部台词。");
      step("生成配音", "build_voice.mjs", ["--force"]);
    } else {
      step("生成配音", "build_voice.mjs");
    }
  }
  const stillMissing = findMissingVoice();
  if (stillMissing.length) {
    console.error(
      `分镜引用的台词没有生成音频：${stillMissing.join(", ")}。\n` +
        "检查 script.json 是否有对应 line_id 与非空 text，再运行 build_voice.mjs。",
    );
    process.exit(1);
  }
}

// 整片没有台词才自动放行静音；显式 --allow-silent 用于“有台词但全部
// audio_mode=mute、成片只上字幕”的有意设计。--no-voice 只跳过生成，
// 不解除依赖：分镜仍引用配音时前面已经报错退出。
const allowSilentRequested = Boolean(args["allow-silent"]);
const allowSilent = lines.length === 0 || allowSilentRequested;
const pendingContentReview = [];
const audioGateProblems = args["b-sample"]
  ? audioReadiness(project).problems
  : [...voiceAcceptanceProblems(project, scope), ...audioSourceProblems(project, scope)];
if (audioGateProblems.length) {
  console.error(`${args["b-sample"] ? "样张声音就绪" : "声音就绪"}闸门未通过：\n${audioGateProblems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
if (allowSilent) {
  console.warn(
    lines.length === 0
      ? "注意：本次没有台词或已跳过配音，QC 将允许静音；交付说明必须写明没有声音设计。"
      : "注意：已指定 --allow-silent，QC 将允许整片静音；交付说明必须写明这是纯字幕/无声设计。",
  );
}

if (perEpisode) {
  if (args["keep-timeline"]) {
    console.warn("--per-episode 会逐集重建时间线，--keep-timeline 在按集模式下不生效。");
  }
  console.log(`按集出片：${episodeIds.map((id) => `E${String(id).padStart(2, "0")}`).join(", ")}`);
  for (const id of episodeIds) {
    const suffix = String(id).padStart(2, "0");
    const episodeDir = `07_delivery/episodes/E${suffix}`;
    const episodeShots = shots.filter((shot) => Number(shot.episode_id) === id);
    const episodeHasAudio =
      episodeShots.some((shot) => {
        // 镜头明确 mute 时，配音只上字幕，不算本集有声音。
        if (shot.audio_mode === "mute") return false;
        // 原生对白用片段原声，不依赖 TTS；片段存在即算本集有声音。
        if (shot.native_dialogue === true && hasNativeClip(shot)) return true;
        const lineIds = shot.line_id
          ? [shot.line_id]
          : Array.isArray(shot.dialogue_ids)
            ? shot.dialogue_ids
            : shot.dialogue_id
              ? [shot.dialogue_id]
              : [];
        return Boolean(shot.voice_file) || lineIds.length > 0;
      }) ||
      // 与 build_timeline 的归属规则保持一致：不带 episode_id 的 board.dialogue
      // 是每集共用，不能因为这一集没写自己的对白就误判成静音集。
      (board.dialogue || []).some(
        (line) =>
          !line.mute &&
          (line.episode_id === undefined || Number(line.episode_id) === id),
      ) ||
      // 只有音效或音乐也没有对白的集不是静音集；漏掉会把有声音的集误判。
      Boolean(board.music?.source) ||
      (board.sfx || []).some(
        (item) =>
          item?.source &&
          (item.episode_id === undefined || Number(item.episode_id) === id),
      );
    const episodeAllowSilent = allowSilent || !episodeHasAudio;
    if (!episodeHasAudio) {
      console.warn(
        `第 ${id} 集没有台词或对白，QC 将允许静音；交付说明必须写明本集没有声音设计。`,
      );
    }
    step("构建时间线", "build_timeline.mjs", [
      "--force",
      "--episode",
      String(id),
      "--timeline",
      `06_edit/timeline-E${suffix}.json`,
      "--output",
      `07_delivery/E${suffix}.mp4`,
    ]);
    if (isRouteB(project)) {
      const episodeTimelineRel = `06_edit/timeline-E${suffix}.json`;
      if (args["b-sample"]) {
        step("路线 B 样张", "sample_route_b.mjs", ["--timeline", episodeTimelineRel]);
      }
      if (typeof args["b-sample-mark"] === "string") {
        step("记录路线 B 样张结论", "sample_route_b.mjs", [
          "--timeline",
          episodeTimelineRel,
          "--mark",
          args["b-sample-mark"],
        ]);
      }
      const episodeTimeline = readRouteSampleFile(path.join(project, episodeTimelineRel));
      const episodeProblems = episodeTimeline
        ? sampleGateProblems(project, episodeTimeline, episodeTimelineRel)
        : [];
      if (episodeProblems.length) {
        console.error(`路线 B 第 ${id} 集样张闸门未通过，不能渲染本集：`);
        for (const problem of episodeProblems) console.error(`- ${problem}`);
        console.error(
          `\n  先跑：node scripts/auto_film.mjs --project "${project}" --per-episode --b-sample\n` +
            `  看片后：--per-episode --b-sample-mark "S001=pass,S004=pass"`,
        );
        process.exit(2);
      }
    }
    step("渲染成片", "render_film.mjs", [
      "--timeline",
      `06_edit/timeline-E${suffix}.json`,
      "--output",
      `07_delivery/E${suffix}.mp4`,
      "--srt",
      `${episodeDir}/subtitles.srt`,
      "--ass",
      `${episodeDir}/subtitles.ass`,
      "--report",
      `06_edit/render-report-E${suffix}.json`,
    ]);
    step("技术质检", "qc_video.mjs", [
      "--file",
      `07_delivery/E${suffix}.mp4`,
      "--timeline",
      `06_edit/timeline-E${suffix}.json`,
      "--out",
      episodeDir,
      "--interval",
      String(args.interval || 4),
      "--cuts",
      ...(episodeAllowSilent ? ["--allow-silent"] : []),
    ]);
    auditStep("接缝审计", "audit_seams.mjs", [
      "--timeline",
      `06_edit/timeline-E${suffix}.json`,
      "--out",
      `${episodeDir}/seams`,
    ]);
    const contentReady = initContentReview([
      "--film", `07_delivery/E${suffix}.mp4`,
      "--timeline", `06_edit/timeline-E${suffix}.json`,
      "--qc", `${episodeDir}/qc-report.json`,
    ]);
    if (scope) continue;
    if (contentReady) {
      step("发布包", "build_publish_kit.mjs", [
        "--film",
        `07_delivery/E${suffix}.mp4`,
        "--timeline",
        `06_edit/timeline-E${suffix}.json`,
        "--out",
        episodeDir,
        "--qc",
        `${episodeDir}/qc-report.json`,
        "--report",
        `06_edit/render-report-E${suffix}.json`,
        "--srt",
        `${episodeDir}/subtitles.srt`,
      ]);
    } else {
      pendingContentReview.push(`E${suffix}`);
      console.log(`第 ${id} 集内容验收未完成：保留成片与 QC，继续处理后续集。`);
    }
  }
} else {
  // 打标必须在重建时间线之前：样张指纹是按当前时间线算的，先重建再
  // 打标会被自己的指纹校验拦成“时间线已改过”。
  if (isRouteB(project) && typeof args["b-sample-mark"] === "string") {
    step("记录路线 B 样张结论", "sample_route_b.mjs", ["--mark", args["b-sample-mark"]]);
  }
  if (args["keep-timeline"] && fs.existsSync(path.join(project, "06_edit/timeline.json"))) {
    console.log("已指定 --keep-timeline，沿用现有时间线。");
  } else {
    step("构建时间线", "build_timeline.mjs", ["--force"]);
  }
  if (isRouteB(project)) {
    // 路线 B 没有视频模型这一步，样张就是唯一的“试拍”。只有样张
    // 全部通过、指纹与当前时间线一致，才允许往下走整片渲染。
    if (args["b-sample"]) {
      step("路线 B 样张", "sample_route_b.mjs", []);
      console.log(
        `\n样张已生成：${path.join(project, "07_delivery/b-sample/b-sample.mp4")}\n` +
          '看完后用 --b-sample-mark "S001=pass,S004=pass" 记录结论，再重跑本命令出整片。',
      );
      process.exit(0);
    }
    const timelineNow = readRouteSampleFile(path.join(project, "06_edit/timeline.json"));
    const sampleProblems = timelineNow
      ? sampleGateProblems(project, timelineNow, "06_edit/timeline.json")
      : [];
    if (sampleProblems.length) {
      console.error("路线 B 样张闸门未通过，不能渲染整片：");
      for (const problem of sampleProblems) console.error(`- ${problem}`);
      console.error(
        `\n  先跑：node scripts/auto_film.mjs --project "${project}" --b-sample\n` +
          '  看片后：--b-sample-mark "S001=pass,S004=pass"',
      );
      process.exit(2);
    }
    console.log(
      `路线 B 样张已通过：${path.relative(project, sampleFileOf(project, "06_edit/timeline.json")).replaceAll("\\", "/")}`,
    );
  }
  step("渲染成片", "render_film.mjs");
  step("技术质检", "qc_video.mjs", [
    "--interval",
    String(args.interval || 4),
    "--cuts",
    ...(allowSilent ? ["--allow-silent"] : []),
  ]);
  auditStep("接缝审计", "audit_seams.mjs");
  if (initContentReview()) {
    step("发布包", "build_publish_kit.mjs");
  } else {
    pendingContentReview.push("主片");
  }
}

if (pendingContentReview.length) printContentReviewPending(pendingContentReview);

if (buildDerivatives && pendingContentReview.length === 0) {
  let derivativeTimeline = "06_edit/timeline.json";
  if (perEpisode) {
    step("构建衍生母版时间线", "build_timeline.mjs", [
      "--force",
      "--timeline",
      "06_edit/timeline-master.json",
      "--output",
      "07_delivery/series-master.mp4",
    ]);
    derivativeTimeline = "06_edit/timeline-master.json";
  }
  step("90秒亮点与3-5分钟预告", "build_derivatives.mjs", [
    "--force",
    "--allow-skip",
    "--timeline",
    derivativeTimeline,
    "--target",
    "all",
    ...(args["highlight-seconds"] ? ["--highlight-seconds", String(args["highlight-seconds"])] : []),
    ...(args["trailer-seconds"] ? ["--trailer-seconds", String(args["trailer-seconds"])] : []),
    ...(args["reveal-ending"] ? ["--reveal-ending"] : []),
    "--interval",
    String(args.interval || 4),
  ]);
}

const delivery = path.join(project, "07_delivery");
const emptyShots = shots.filter(
  (shot) =>
    !shot.line_id &&
    !(shot.dialogue_ids || []).length &&
    !shot.voice_file &&
    !shot.subtitle,
);
console.log("\n=== 交付 ===");
if (perEpisode) {
  for (const id of episodeIds) {
    const suffix = String(id).padStart(2, "0");
    const report = readJson(
      path.join(project, `06_edit/render-report-E${suffix}.json`),
      null,
    );
    console.log(`第 ${id} 集：${path.join(delivery, `E${suffix}.mp4`)}`);
    if (report) {
      console.log(
        `  规格：${report.duration?.toFixed(2)}s / ${report.width}x${report.height} / ${report.fps}，镜头 ${report.shots}，字幕 ${report.subtitle_cues}`,
      );
    }
    const episodeDir = path.join(delivery, "episodes", `E${suffix}`);
    console.log(`  质检：${path.join(episodeDir, "qc-report.md")}`);
    if (scope) console.log("  发布包：完成本集内容和声音验收后执行 publish。");
    else console.log(`  发布包：${pendingContentReview.includes(`E${suffix}`) ? "待内容验收通过后生成" : path.join(episodeDir, "publish-kit.md")}`);
  }
} else {
  const report = readJson(path.join(project, "06_edit/render-report.json"), null);
  console.log(`成片：${path.join(delivery, "film.mp4")}`);
  if (report) {
    console.log(`规格：${report.duration?.toFixed(2)}s / ${report.width}x${report.height} / ${report.fps}`);
    console.log(`镜头：${report.shots}，字幕：${report.subtitle_cues}`);
  }
  console.log(`质检：${path.join(delivery, "qc-report.md")}`);
  console.log(`发布包：${pendingContentReview.length ? "待内容验收通过后生成" : path.join(delivery, "publish-kit.md")}`);
}
if (perEpisode && fs.existsSync(path.join(delivery, "film.mp4"))) {
  console.warn(
    "注意：07_delivery/film.mp4 是之前合集/单集模式的旧文件，本次按集出片没有更新它；发布时别拿错。",
  );
}
if (emptyShots.length) {
  console.warn(
    `提示：${emptyShots.map((shot) => shot.shot_id || "(未命名)").join(", ")} 既无台词也无字幕；确认是有意的纯画面镜头。`,
  );
}
if (buildDerivatives) {
  for (const [label, file] of [
    ["90秒亮点", path.join(delivery, "highlight-90s.mp4")],
    ["3-5分钟预告", path.join(delivery, "trailer-3-5min.mp4")],
  ]) {
    if (fs.existsSync(file)) console.log(`${label}：${file}`);
  }
}
console.log("自动质检通过不等于内容已验收；请按 QC 报告的人工必检项看片。");
