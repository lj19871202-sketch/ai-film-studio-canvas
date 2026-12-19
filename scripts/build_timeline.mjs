#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  parseArgs,
  probeDuration,
  findFfmpeg,
  findFfprobe,
  run,
} from "./lib/ffmpeg.mjs";
import { outputSpecOf, outputSpecProblems } from "./lib/output-spec.mjs";
import { resolveVoiceFile } from "./lib/audio-readiness.mjs";
import { readJson } from "./lib/canvas-runtime.mjs";
import { findFrameFile, loadTimeline } from "./lib/timeline.mjs";
import { missingRouteAClips, productionGateProblems } from "./lib/production-gate.mjs";
import { detectProjectProfile, writeAutoProfile } from "./lib/auto-profile.mjs";
import {
  isRouteB,
  sampleGateProblems,
} from "./lib/route-b-sample.mjs";
import {
  previousOutputUsage,
  resolveShotVideoRoute,
} from "./lib/video-modes.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/build_timeline.mjs --project <项目目录> [选项]

按分镜与素材生成时间线 06_edit/timeline.json，是渲染的唯一输入。
不生成画面、不调用模型。
默认路径会校验创作、渠道封印、画布新鲜度和导演闸门，缺一项退出码 2。
--timeline 写到项目外才视为临时预览；项目内改名不能绕过闸门。

  --storyboard <路径>  分镜文件，默认 04_storyboard/storyboard.json
  --timeline <路径>    输出时间线，默认 06_edit/timeline.json（按集时自动带 -E01）
  --episode <集数>     只构建该集
  --handle <秒>        每镜片头余量，默认 0；写完自动记录 source_in 供剪辑跳过
  --output <路径>      成片目标路径，默认 07_delivery/film.mp4
  --width/--height     覆盖画幅，默认读分镜与项目配置
  --fps <数值>         覆盖帧率
  --force              已有时间线也覆盖重建`);
  process.exit(0);
}
for (const flag of ["storyboard", "episode", "timeline", "output", "handle", "width", "height", "fps"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
const autoProfile = args.episode ? detectProjectProfile(project) : writeAutoProfile(project);
if (autoProfile) {
  console.log(`片型自动识别：${autoProfile.label}（依据：${autoProfile.basis.join("；")}）`);
}
const storyboardFile = path.resolve(project, args.storyboard || "04_storyboard/storyboard.json");
const tasksFile = path.join(project, "06_video/video-tasks.json");

// 只有写到项目外（例如临时目录）才算预览；项目内的自定义时间线仍是
// 正式产物，不能靠改个文件名绕过闸门。
const timelinePreview =
  args.timeline !== undefined &&
  (() => {
    const target = path.isAbsolute(String(args.timeline))
      ? String(args.timeline)
      : path.join(project, String(args.timeline));
    const root = path.resolve(project);
    const resolved = path.resolve(target);
    return resolved !== root && !resolved.startsWith(root + path.sep);
  })();
// 生成余量：视频模型往往在首尾各有一段“起步/收尾”不稳的画面。生成时多要一点、
// 剪辑时把片头余量跳掉，切点才落在稳定帧上。默认 0，保持旧项目行为不变。
const handleSec = args.handle === undefined ? 0 : Number(args.handle);
if (!Number.isFinite(handleSec) || handleSec < 0) {
  console.error("--handle 必须是 ≥0 的秒数。");
  process.exit(1);
}

if (!fs.existsSync(storyboardFile)) {
  console.error(`找不到分镜文件：${storyboardFile}`);
  process.exit(1);
}

const board = JSON.parse(fs.readFileSync(storyboardFile, "utf8").replace(/^\uFEFF/, ""));
const allShots = Array.isArray(board) ? board : board.shots;
if (!Array.isArray(allShots) || allShots.length === 0) {
  console.error("storyboard.json 需要是非空数组，或带 shots 数组的对象");
  process.exit(1);
}

// 系列项目按集出片：--episode 3 只把第 3 集的镜头写进时间线。
// 单支短片不传，保持旧行为。
if (args.episode === true) {
  console.error("--episode 需要一个正整数，例如 --episode 2。");
  process.exit(1);
}
const episodeFilter =
  args.episode === undefined || args.episode === true ? null : Number(args.episode);
if (episodeFilter !== null && (!Number.isInteger(episodeFilter) || episodeFilter < 1)) {
  console.error("--episode 必须是正整数。");
  process.exit(1);
}
const shots =
  episodeFilter === null
    ? allShots
    : allShots.filter(
        (shot) => (shot.episode_id === undefined ? 1 : Number(shot.episode_id)) === episodeFilter,
      );
if (shots.length === 0) {
  console.error(
    `storyboard.json 里没有 episode_id=${episodeFilter} 的镜头。检查分镜的 episode_id，或去掉 --episode。`,
  );
  process.exit(1);
}

if (!timelinePreview) {
  const gate = productionGateProblems(project, {
    context: "构建正式时间线",
    boardFile: storyboardFile,
    episode: episodeFilter,
  });
  for (const item of gate.warnings) console.warn(`提示：${item}`);
  if (String(gate.config.channels?.route || "").toUpperCase() === "A") {
    const missingClips = missingRouteAClips(project, shots);
    if (missingClips.length) {
      gate.problems.push(
        `路线 A 缺 ${missingClips.length} 个视频片段：${missingClips.map((shot) => shot.shot_id || "(未命名)").join("、")}。` +
          "不能用首帧/尾帧运镜静默替代；补齐 06_video/clips，或重新确认路线 B。",
      );
    }
  }
  if (gate.problems.length) {
    console.error(`正式生产闸门未通过：\n${gate.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
}

if (episodeFilter !== null) {
  const missingEpisode = allShots.filter((shot) => shot.episode_id === undefined);
  const definedEpisodes = new Set(
    allShots
      .filter((shot) => shot.episode_id !== undefined)
      .map((shot) => Number(shot.episode_id)),
  );
  if (missingEpisode.length && definedEpisodes.size > 0) {
    console.error(
      `有 ${missingEpisode.length} 个镜头没写 episode_id，无法可靠地按集切分：` +
        `${missingEpisode.map((shot) => shot.shot_id || "(未命名)").join(", ")}。先补分镜再重跑。`,
    );
    process.exit(1);
  }
  let previousEpisode = 0;
  for (const shot of allShots) {
    const episode = shot.episode_id === undefined ? 1 : Number(shot.episode_id);
    if (episode < previousEpisode) {
      console.warn(
        `分镜的 episode_id 不按顺序（${shot.shot_id || "(未命名)"} 属于第 ${episode} 集，前面已出现第 ${previousEpisode} 集）；` +
          "按集出片的声音绝对时间换算可能不准，建议按集顺序整理分镜。",
      );
      break;
    }
    previousEpisode = Math.max(previousEpisode, episode);
  }
}

// 分镜里的 sfx / dialogue.at 是整片绝对时间；按集出片时换算成该集时间线内的
// 相对时间，否则第 2 集之后的声音会整体后移。
let episodeOffset = 0;
if (episodeFilter !== null) {
  for (const shot of allShots) {
    const episode = shot.episode_id === undefined ? 1 : Number(shot.episode_id);
    if (episode < episodeFilter) {
      episodeOffset += Number(shot.duration) || 0;
    }
  }
}

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const projectConfig = fs.existsSync(path.join(project, "00_producer/project.json"))
  ? JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"))
  : {};
const segmentLinkMode = String(projectConfig.segment_link_mode || "parallel")
  .trim()
  .toLowerCase();
const scriptFile = path.join(project, "02_script/script.json");
const voiceManifest = readJson(path.join(project, "05_audio/voice-manifest.json"), null);
const scriptLines = fs.existsSync(scriptFile)
  ? (() => {
      const parsed = JSON.parse(fs.readFileSync(scriptFile, "utf8").replace(/^\uFEFF/, ""));
      const list = Array.isArray(parsed) ? parsed : parsed.lines || [];
      return new Map(list.filter((line) => line?.line_id).map((line) => [line.line_id, line]));
    })()
  : new Map();

// video-tasks.json 记录了每条片段实际留了多少片头余量，优先于命令行默认值。
const taskHandles = new Map();
if (fs.existsSync(tasksFile)) {
  const tasks = JSON.parse(fs.readFileSync(tasksFile, "utf8").replace(/^\uFEFF/, ""));
  for (const task of tasks.tasks || []) {
    if (task?.shot_id != null && Number(task.handle_in) > 0) {
      taskHandles.set(task.shot_id, Number(task.handle_in));
    }
  }
}

const output = {
  title:
    episodeFilter === null
      ? board.title || projectConfig.title || path.basename(project)
      : `${board.title || projectConfig.title || path.basename(project)} · 第 ${episodeFilter} 集`,
  width: Number(args.width || board.width || projectConfig.width || 1080),
  height: Number(args.height || board.height || projectConfig.height || 1920),
  fps: Number(args.fps || board.fps || projectConfig.fps || 30),
  output: args.output || "07_delivery/film.mp4",
  shots: [],
  dialogue: [],
  sfx: [],
  subtitles: [],
  music: board.music || null,
  subtitle: (board.subtitle && typeof board.subtitle === "object" ? board.subtitle : null)
    || (projectConfig.subtitle && typeof projectConfig.subtitle === "object" ? projectConfig.subtitle : null)
    || {
    burn: true,
    font: "Microsoft YaHei",
    max_chars: 16,
    margin_v_ratio: 0.16,
    },
};
const spec = outputSpecOf(projectConfig, board);
const specProblems = outputSpecProblems(projectConfig, board, { requireResolution: Object.hasOwn(projectConfig, "resolution") || ["user", "assumed"].includes(projectConfig.field_sources?.resolution) });
if (args.width && Number(args.width) !== spec.width || args.height && Number(args.height) !== spec.height) {
  specProblems.push("不能用 --width/--height 绕过已确认规格；请先用 plan_output_spec.mjs 改画幅比例或分辨率。 ");
}
if (specProblems.length) {
  console.error(specProblems.join("\n"));
  process.exit(2);
}

// 与 lib/timeline.mjs 的 loadTimeline 保持同一套约束，避免写出一个
// 能过 build 却在 render 才失败的时间线（例如 --width 1001）。
for (const [key, label] of [["width", "宽"], ["height", "高"]]) {
  const value = output[key];
  if (!Number.isInteger(value) || value < 240 || value > 4096 || value % 2 !== 0) {
    console.error(`${label}必须是 240–4096 的偶数，当前 ${value}（来自 --${key} / 分镜 / project.json）。`);
    process.exit(1);
  }
}
if (!Number.isFinite(output.fps) || output.fps < 12 || output.fps > 120) {
  console.error(`fps 必须在 12–120 之间，当前 ${output.fps}。`);
  process.exit(1);
}

const MOTION_ALIASES = new Map([
  ["固定", "static"],
  ["静止", "static"],
  ["无", "static"],
  ["推", "zoom-in"],
  ["推近", "zoom-in"],
  ["轻推", "zoom-in"],
  ["推镜", "zoom-in"],
  ["拉", "zoom-out"],
  ["拉远", "zoom-out"],
  ["轻拉", "zoom-out"],
  ["摇左", "pan-left"],
  ["左摇", "pan-left"],
  ["左移", "pan-left"],
  ["横移左", "pan-left"],
  ["摇右", "pan-right"],
  ["右摇", "pan-right"],
  ["右移", "pan-right"],
  ["横移右", "pan-right"],
  ["横移", "pan-right"],
  ["移", "pan-right"],
  ["平移", "pan-right"],
]);

// problems 会让 auto_film 停止；warnings 只提示。片段短、余量不足这类
// 问题渲染器已经能兜底（克隆尾帧 / 不跳片头），不该阻断整条出片链路。
const problems = [];
const warnings = [];

function normalizeMotion(value) {
  const raw = String(value || "static").trim();
  const mapped = MOTION_ALIASES.get(raw) || raw;
  if (!["static", "zoom-in", "zoom-out", "pan-left", "pan-right"].includes(mapped)) {
    warnings.push(`未知运镜 "${raw}"，已按 static 处理`);
    return "static";
  }
  return mapped;
}

function normalizeTransition(value) {
  const raw = String(value || "cut").trim();
  if (["切", "硬切", "cut"].includes(raw)) return "cut";
  if (["淡入淡出", "叠化", "fade"].includes(raw)) return "fade";
  warnings.push(`未知转场 "${raw}"，已按 cut 处理`);
  return "cut";
}

let cursor = 0;
const seenShotIds = new Set();
for (const [index, shot] of shots.entries()) {
  const duration = Number(shot.duration);
  // 与 loadTimeline 的 0.2–120 秒约束保持一致，避免时间线能生成、
  // 渲染前才被拒。
  if (!Number.isFinite(duration) || duration < 0.2 || duration > 120) {
    problems.push(
      `${shot.shot_id || "(未命名)"}: duration 必须是 0.2–120 秒，当前 ${shot.duration}`,
    );
    continue;
  }
  const shotId = shot.shot_id || `S${String(output.shots.length + 1).padStart(3, "0")}`;
  // loadTimeline 会拒绝重复 shot_id；时间线是下游唯一输入，在这里就拦住，
  // 否则渲染前的校验才失败，前面的配音与素材检查都白跑。
  if (seenShotIds.has(shotId)) {
    problems.push(`${shotId}: shot_id 重复，时间线无法区分两个镜头`);
    continue;
  }
  seenShotIds.add(shotId);
  const frameFile = findFrameFile(project, shotId);
  // 尾帧接力镜还没生成视频时，首帧运镜路线应沿用上一镜尾帧，
  // 否则画面会跳回本镜计划首帧，接缝处动作倒退。
  const routeInfo = resolveShotVideoRoute(shot, segmentLinkMode);
  if (routeInfo.conflict) {
    problems.push(
      `${shotId}: video_route 只在 segment_link_mode=mixed 时启用；当前项目策略是 ${segmentLinkMode}`,
    );
  } else if (!routeInfo.route) {
    problems.push(
      `${shotId}: video_route "${shot.video_route}" 无效，只能是 fl2va / ref2va`,
    );
  }
  const previousShot = index > 0 ? shots[index - 1] : null;
  const outputUsage = previousOutputUsage(shot, routeInfo.route, previousShot);
  const tailFrom = shot.link?.from || previousShot?.shot_id;
  const tailFrame =
    !routeInfo.conflict &&
    routeInfo.route === "fl2va" &&
    outputUsage.use &&
    tailFrom
      ? findFrameFile(project, `${tailFrom}_tail`)
      : null;
  const declared = shot.source || shot.frame || shot.video;
  const clipFile = ["mp4", "mov", "webm", "mkv"]
    .map((ext) => path.join(project, "06_video/clips", `${shotId}.${ext}`))
    .find((file) => fs.existsSync(file));
  let source = declared;
  if (declared && !fs.existsSync(path.resolve(project, declared))) {
    if (clipFile) {
      source = path.relative(project, clipFile).replaceAll("\\", "/");
      console.warn(`${shotId}: 声明的素材不存在，改用已生成视频 ${source}`);
    } else if (tailFrame || frameFile) {
      source = (tailFrame || frameFile).relative;
      console.warn(
        `${shotId}: 声明的素材不存在，改用${tailFrame ? "上一镜尾帧" : "首帧"} ${source}`,
      );
    }
  } else if (!declared) {
    if (clipFile) {
      source = path.relative(project, clipFile).replaceAll("\\", "/");
    } else if (tailFrame || frameFile) {
      source = (tailFrame || frameFile).relative;
    }
  }
  if (!source) {
    // 兜底路径只是为了让字段完整，文件并不存在；不在这里报出来，
    // 就要等到 render 才失败，而且错误信息只剩一个不存在的 .png。
    problems.push(
      `${shotId}: 找不到首帧或视频片段（05_assets/frames/${shotId}.*、06_video/clips/${shotId}.mp4 都没有）`,
    );
  }
  const lineIds = shot.line_id
    ? [shot.line_id]
    : Array.isArray(shot.dialogue_ids)
      ? shot.dialogue_ids
      : shot.dialogue_id
        ? [shot.dialogue_id]
        : [];
  // voice_file 不存在时不能先塞进 voiceFiles：后面 probeDuration 会直接抛
  // ffprobe 堆栈，绕过 problems 汇总，用户只看到内部路径。
  const voiceFiles = shot.voice_file
    ? [path.resolve(project, shot.voice_file)].filter((file) => fs.existsSync(file))
    : lineIds
        .map((id) => resolveVoiceFile(project, id, voiceManifest)?.absolute)
        .filter(Boolean);
  // 原生对白镜头的台词由视频模型直接生成，成片保留片段原声；
  // 这类镜头不能再要求后期 TTS 文件，否则会在时间线阶段假报“缺配音”。
  const nativeDialogue = shot.native_dialogue === true;
  if (
    !nativeDialogue &&
    !shot.voice_file &&
    lineIds.length &&
    voiceFiles.length < lineIds.length
  ) {
    const missing = lineIds.filter((id) => !resolveVoiceFile(project, id, voiceManifest));
    problems.push(`${shotId}: 找不到配音 ${missing.join(", ")}；先运行 build_voice.mjs`);
  }
  if (shot.voice_file && !fs.existsSync(path.resolve(project, shot.voice_file))) {
    problems.push(`${shotId}: voice_file 不存在：${shot.voice_file}`);
  }
  const hasVoice = voiceFiles.length > 0;
  const multiVoice = voiceFiles.length > 1;
  if (multiVoice && shot.subtitle) {
    problems.push(
      `${shotId}: 多句台词时不要再用 shot.subtitle，字幕会与逐句对白重复；请在 script.json 写 text`,
    );
  }
  if (multiVoice) {
    let offset = Number(shot.voice_at || 0);
    for (const file of voiceFiles) {
      const id = path.basename(file, path.extname(file));
      output.dialogue.push({
        line_id: id,
        source: path.relative(project, file).replaceAll("\\", "/"),
        at: Number((cursor + offset).toFixed(3)),
        gain_db: Number(shot.voice_gain_db || 0),
        text: scriptLines.get(id)?.text || "",
        // 多句台词统一挂在 timeline.dialogue，单句才走 shot.audio。之前只按
        // 单句路径处理 mute，多句镜头写 audio_mode=mute 仍会把配音混进成片。
        // 保留条目用于字幕，渲染时按 mute 跳过音轨。
        ...(shot.audio_mode === "mute" ? { mute: true } : {}),
      });
      offset += probeDuration(file, ffprobe) + 0.15;
    }
    if (offset > duration + 0.05) {
      problems.push(
        `${shotId}: ${voiceFiles.length} 句台词合计 ${offset.toFixed(2)}s 超过镜头 ${duration}s，需加长镜头或拆镜`,
      );
    }
  }
  const item = {
    shot_id: shotId,
    source: source || `05_assets/frames/${shotId}.png`,
    duration,
    motion: normalizeMotion(shot.motion || shot.camera_move),
    fit: shot.fit || "cover",
    transition: normalizeTransition(shot.transition),
    // 多句台词的音频走 timeline.dialogue，不在 shot.audio；audio_mode 仍要如实
    // 反映分镜意图，否则审计时会看到“replace 的镜头被标成 mute”。
    audio_mode: hasVoice ? (shot.audio_mode || "replace") : "mute",
    fade_in: Number(shot.fade_in || 0),
    fade_out: Number(shot.fade_out || 0),
    subtitles: shot.subtitle
      ? [
          (() => {
            // 手写字幕不能超出本镜时长，否则会压到下一镜的字幕上；
            // 但也不能短到只剩一两帧，所以下限取本镜可见区间的末端。
            const end = Math.min(
              duration - 0.05,
              Math.max(0.5, Number(shot.subtitle_end || duration - 0.2)),
            );
            const start = Math.min(0.25, Math.max(0, duration * 0.1));
            return { start: Number(start.toFixed(2)), end: Number(end.toFixed(2)), text: shot.subtitle };
          })(),
        ]
      : [],
    notes: shot.notes || "",
  };
  if (source && /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(source)) {
    const clipPath = path.resolve(project, source);
    if (fs.existsSync(clipPath)) {
      const clipDuration = probeDuration(clipPath, ffprobe);
      if (clipDuration > 0 && clipDuration < duration - 0.3) {
        warnings.push(
          `${shotId}: 视频片段只有 ${clipDuration.toFixed(2)}s，短于镜头 ${duration}s；将克隆尾帧补齐，建议重新生成或缩短镜头`,
        );
      }
      const preserveStart = (routeInfo.route === "fl2va" && outputUsage.use) || ["image-relay", "video-continuation"].includes(shot.link?.mode);
      const wantedHandle = preserveStart ? 0 : taskHandles.get(shotId) ?? handleSec;
      const room = Math.max(0, clipDuration - duration);
      if (wantedHandle > 0) {
        const usable = Math.min(wantedHandle, room);
        if (usable > 0.01) {
          item.source_in = Number(usable.toFixed(3));
          console.log(
            `${shotId}: 跳过片头 ${usable.toFixed(2)}s 余量（片段 ${clipDuration.toFixed(2)}s / 成片 ${duration}s）`,
          );
        } else {
          warnings.push(
            `${shotId}: 片段没有片头余量可跳（${clipDuration.toFixed(2)}s / ${duration}s）；重生成时加 --handle`,
          );
        }
        const tailRoom = Math.max(0, clipDuration - duration - wantedHandle);
        if (tailRoom + 0.05 < wantedHandle) {
          warnings.push(
            `${shotId}: 片尾余量只有 ${tailRoom.toFixed(2)}s / 期望 ${wantedHandle.toFixed(2)}s；重生成时提高 --handle 或让模型多要一档`,
          );
        }
      }
    }
  }
  if (hasVoice && !multiVoice) {
    item.audio = path.relative(project, voiceFiles[0]).replaceAll("\\", "/");
    item.audio_at = Number(shot.voice_at || 0);
    item.audio_gain_db = Number(shot.voice_gain_db || 0);
    item.voice_duration = Number(probeDuration(voiceFiles[0], ffprobe).toFixed(2));
    if (item.voice_duration > duration + 0.05) {
      problems.push(
        `${item.shot_id}: 台词 ${item.voice_duration.toFixed(2)}s 超过镜头 ${duration}s，需加长镜头或重写台词`,
      );
    }
    if (!shot.subtitle) {
      const text = scriptLines.get(lineIds[0])?.text;
      if (text) {
        const start = Math.min(
          Math.max(0, duration - 0.15),
          Number(shot.voice_at || 0) + 0.1,
        );
        const end = Math.min(duration - 0.05, start + Math.max(0.8, item.voice_duration));
        if (end > start + 0.2) {
          item.subtitles = [
            { start: Number(start.toFixed(2)), end: Number(end.toFixed(2)), text: String(text) },
          ];
        }
      }
    }
  }
  // 原生对白镜头的台词只在片段音轨里；渲染阶段会统一 -an，所以必须先把
  // 片段音轨抽成独立声源，否则成片会静音，字幕却还在，口型也白做。
  if (nativeDialogue && /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(String(source || ""))) {
    const nativeDir = path.join(project, "05_audio/native");
    ensureDir(nativeDir);
    const nativeRel = `05_audio/native/${shotId}.m4a`;
    const nativeAbs = path.join(project, nativeRel);
    const probe = run(
      ffprobe,
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", path.resolve(project, source)],
      { allowFail: true },
    );
    if (!String(probe.stdout || "").trim()) {
      problems.push(
        `${shotId}: native_dialogue=true，但片段没有音轨；重新生成时确认模型原生音频已开启`,
      );
    } else {
      run(ffmpeg, [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        path.resolve(project, source),
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        nativeAbs,
      ]);
      item.audio = nativeRel;
      item.audio_at = Number(shot.voice_at || 0);
      item.audio_gain_db = Number(shot.voice_gain_db || 0);
      item.voice_duration = Number(probeDuration(nativeAbs, ffprobe).toFixed(2));
      item.native_dialogue = true;
      // 上面 item 创建时按“没有 TTS”写成了 mute；原声已抽出来，必须
      // 改回 replace，否则 render_film 会按 mute 跳过这条音轨。
      item.audio_mode = "replace";
    }
  }
  output.shots.push(item);
  cursor += duration;
}

// 按集出片时，带 episode_id 的音效/对白只进对应集；不带 episode_id 的视为
// 全剧共用（如贯穿环境声），每集都会铺。at 按该集时间线的起点计算。
const belongsToEpisode = (item) =>
  episodeFilter === null ||
  item.episode_id === undefined ||
  Number(item.episode_id) === episodeFilter;

for (const item of (board.sfx || []).filter(belongsToEpisode)) {
  if (!item.source) {
    // 写了音效条目却没 source，多半是漏字段；静默丢掉会让人以为有音效。
    problems.push(
      `音效缺少 source：at=${item.at ?? "未写"} 的条目被跳过；补上文件路径或删掉该条`,
    );
    continue;
  }
  const file = path.resolve(project, item.source);
  if (!fs.existsSync(file)) {
    problems.push(`音效不存在：${item.source}`);
    continue;
  }
  output.sfx.push({
    ...item,
    source: path.relative(project, file).replaceAll("\\", "/"),
    // 带 episode_id 的 at 是整片绝对时间；不带的视为每集相对时间（如贯穿环境声）。
    at:
      item.episode_id === undefined
        ? Number(item.at || 0)
        : Math.max(0, Number(item.at || 0) - episodeOffset),
  });
}
for (const item of (board.dialogue || []).filter(belongsToEpisode)) {
  if (!item.source) continue;
  const file = path.resolve(project, item.source);
  if (!fs.existsSync(file)) {
    problems.push(`对白不存在：${item.source}`);
    continue;
  }
  // 同一句台词既挂在镜头上、又写进 board.dialogue 时会叠放两次，
  // 听起来像回声。这里只提示，不自动删——重复使用可能是刻意的。
  if (item.line_id && output.dialogue.some((line) => line.line_id === item.line_id)) {
    problems.push(
      `对白 ${item.line_id} 同时出现在镜头配音和 board.dialogue 里，会重复播放；确认是否只想保留一处`,
    );
  }
  output.dialogue.push({
    ...item,
    source: path.relative(project, file).replaceAll("\\", "/"),
    at:
      item.episode_id === undefined
        ? Number(item.at || 0)
        : Math.max(0, Number(item.at || 0) - episodeOffset),
  });
}

// 分镜可以写一张整片字幕总表（board.subtitles），渲染器本来就支持
// timeline.subtitles；之前 build_timeline 没透传，整张表被静默丢掉。
// 时间语义与 sfx 一致：带 episode_id 的 start/end 是整片绝对时间，
// 按集出片时换算；不带 episode_id 的视为每集共用、本身是集内时间。
for (const cue of (board.subtitles || []).filter(belongsToEpisode)) {
  if (!cue?.text) continue;
  const start = Number(cue.start ?? 0);
  const end = Number(cue.end ?? start + 2.5);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    problems.push(
      `字幕总表的时间码无效：${start}s → ${end}s「${String(cue.text).slice(0, 20)}」`,
    );
    continue;
  }
  const shift = cue.episode_id === undefined ? 0 : episodeOffset;
  // 按集换算后可能整条落到本集之前；直接 clamp 成 0 会留下零长度字幕。
  const localStart = Number((start - shift).toFixed(3));
  const localEnd = Number((end - shift).toFixed(3));
  if (localEnd <= 0) continue;
  output.subtitles.push({
    ...cue,
    start: Number(Math.max(0, localStart).toFixed(3)),
    end: localEnd,
  });
}

// 字幕跨镜头重叠时，两条 cue 会叠在画面上。分镜手写字幕超出本镜已在上面
// 截断；这里兜住“对白字幕起点早于上一镜结束”这类跨镜情况，并如实提示。
// 必须放在 board.dialogue 合并之后，否则漏掉外部对白。
const cueRanges = [];
let cueCursor = 0;
for (const shot of output.shots) {
  for (const cue of shot.subtitles || []) {
    cueRanges.push({
      shot_id: shot.shot_id,
      start: cueCursor + Number(cue.start || 0),
      end: cueCursor + Number(cue.end || 0),
      text: cue.text,
    });
  }
  cueCursor += shot.duration;
}
for (const cue of output.subtitles) {
  cueRanges.push({
    shot_id: "subtitle",
    start: Number(cue.start || 0),
    end: Number(cue.end || 0),
    text: cue.text,
  });
}
for (const cue of output.dialogue.filter((line) => line.text)) {
  const file = path.resolve(project, cue.source);
  const duration = fs.existsSync(file) ? probeDuration(file, ffprobe) : 0;
  cueRanges.push({
    shot_id: cue.line_id || "dialogue",
    start: Number(cue.at || 0),
    end: Number(cue.at || 0) + Math.max(0.8, duration - 0.05),
    text: cue.text,
  });
}
cueRanges.sort((a, b) => a.start - b.start);
for (let index = 1; index < cueRanges.length; index += 1) {
  const previous = cueRanges[index - 1];
  const current = cueRanges[index];
  if (current.start < previous.end - 0.05) {
    warnings.push(
      `字幕重叠：${previous.shot_id}「${previous.text}」到 ${previous.end.toFixed(2)}s，` +
        `${current.shot_id}「${current.text}」${current.start.toFixed(2)}s 就开始；确认不是两句同时上屏`,
    );
  }
}

// --timeline 接受相对路径（按项目根解析）和绝对路径；之前直接 path.join
// 会把绝对路径再拼一次项目根，报一个不存在的嵌套目录。
const timelineArg =
  args.timeline ||
  (episodeFilter === null
    ? "06_edit/timeline.json"
    : `06_edit/timeline-E${String(episodeFilter).padStart(2, "0")}.json`);
const outFile = path.isAbsolute(String(timelineArg))
  ? String(timelineArg)
  : path.join(project, String(timelineArg));
ensureDir(path.dirname(outFile));
if (!args.force && fs.existsSync(outFile)) {
  const existing = loadTimeline(outFile, project);
  if (existing.raw.shots?.length) {
    console.error(`${outFile} 已有 ${existing.raw.shots.length} 个镜头，拒绝覆盖。确认重建请加 --force`);
    process.exit(1);
  }
}
fs.writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");

const total = output.shots.reduce((sum, shot) => sum + shot.duration, 0);

// 路线 B 没有视频模型把关，整片渲染前必须先有样张结论。这里只提示，
// 不阻断 build_timeline：样张本身要用同一份时间线做子集。
if (isRouteB(project)) {
  const timelineRelForSample = path
    .relative(project, outFile)
    .replaceAll("\\", "/");
  const sampleProblems = sampleGateProblems(project, output, timelineRelForSample);
  if (sampleProblems.length) {
    warnings.push(
      `路线 B 样张闸门：${sampleProblems.join(" ")} ` +
        "（时间线已生成，渲染整片前必须完成样张。）",
    );
  }
}

// board.music 声明了 source 就必须存在；否则渲染器会当作没有配乐静默跳过。
if (board.music?.source) {
  const musicFile = path.resolve(project, board.music.source);
  if (!fs.existsSync(musicFile)) {
    problems.push(`配乐不存在：${board.music.source}（board.music.source）`);
  }
}

// 声音事件的 at 是绝对时间。写在整片时长之外时，ffmpeg 的 adelay 仍会
// 接受，但成片里完全听不到，属于静默丢失。这里统一提示，不阻断（可能
// 是有意为后续加长留的位置）。
for (const [kind, items] of [
  ["对白", output.dialogue],
  ["音效", output.sfx],
]) {
  for (const item of items) {
    const at = Number(item.at || 0);
    if (at >= total) {
      warnings.push(
        `${kind} ${item.line_id || path.basename(String(item.source || ""))} 的 at=${at}s 超出成片总长 ${total.toFixed(2)}s，成片里不会出现`,
      );
    }
  }
}

const voiceCount =
  output.shots.filter((shot) => shot.audio).length + output.dialogue.length;
console.log(`时间线：${outFile}`);
console.log(`镜头 ${output.shots.length} 个，总时长 ${total.toFixed(2)} 秒，配音 ${voiceCount} 条`);
if (warnings.length) {
  console.warn(`有 ${warnings.length} 条提示：`);
  for (const warning of warnings) console.warn(`- ${warning}`);
}
if (problems.length) {
  console.warn(`有 ${problems.length} 个问题：`);
  for (const problem of problems) console.warn(`- ${problem}`);
  process.exitCode = 2;
}
