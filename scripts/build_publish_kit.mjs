#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, findFfmpeg, findFfprobe, parseArgs, probe, run } from "./lib/ffmpeg.mjs";
import { resolvePlatformProfile } from "./lib/platforms.mjs";
import { contentAcceptanceProblems } from "./lib/content-acceptance.mjs";
import { qualityGateProblems } from "./lib/quality-control-center.mjs";
import { episodeScope } from "./lib/episode-scope.mjs";
import { audioSourceProblems } from "./lib/audio-sources.mjs";
import { audioQcProblems } from "./lib/audio-qc.mjs";
import { voiceAcceptanceProblems } from "./lib/audio-readiness.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/build_publish_kit.mjs --project <项目目录> [选项]

按成片、时间线与质检报告生成发布包：封面、标题候选、简介、发布检查表。
不重新剪辑、不生成画面。

  --film <路径>       成片，默认 07_delivery/film.mp4
  --timeline <路径>   时间线，默认 06_edit/timeline.json
  --qc <路径>         质检结果，默认 07_delivery/qc-report.json
  --report <路径>     渲染报告，默认 06_edit/render-report.json
  --srt <路径>        字幕，默认 07_delivery/subtitles.srt
  --out <目录>        输出目录，默认 07_delivery
  --cover-at <秒>     封面取帧时间，默认 1.2`);
  process.exit(0);
}
for (const flag of ["film", "out", "timeline", "qc", "report", "srt", "cover_at"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
const film = path.resolve(project, args.film || "07_delivery/film.mp4");
const outDir = path.resolve(project, args.out || "07_delivery");
const timelineFile = path.resolve(project, args.timeline || "06_edit/timeline.json");
const qcFile = path.resolve(project, args.qc || "07_delivery/qc-report.json");
const renderFile = path.resolve(project, args.report || "06_edit/render-report.json");
const srtFile = path.resolve(project, args.srt || "07_delivery/subtitles.srt");

if (!fs.existsSync(film)) {
  console.error(`找不到成片：${film}`);
  process.exit(1);
}

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const config = readJson(path.join(project, "00_producer/project.json"), {});
const board = readJson(path.join(project, "04_storyboard/storyboard.json"), {});
const timeline = readJson(timelineFile, {});
const render = readJson(renderFile, {});
const qc = readJson(qcFile, {});
const scope = episodeScope(project, args.episode);
if (scope && (timelineFile !== path.resolve(project, `06_edit/timeline-${scope.id}.json`) || film !== path.resolve(project, `07_delivery/${scope.id}.mp4`))) throw new Error("发布集号与时间线或成片不一致。");
const qualityProblems = qualityGateProblems(project, "publish", timelineFile, scope);
if (qualityProblems.length) {
  console.error(`质量闸门未通过，不能生成发布包：\n${qualityProblems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const contentProblems = contentAcceptanceProblems(project, {
  film,
  timeline: timelineFile,
  qc: qcFile,
});
if (contentProblems.length) {
  console.error(`内容验收未闭环，不能生成发布包：\n${contentProblems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const audioProblems = [...voiceAcceptanceProblems(project, scope), ...audioSourceProblems(project, scope), ...audioQcProblems(project, {
  film: path.relative(project, film),
  timeline: path.relative(project, timelineFile),
  qc: path.relative(project, qcFile),
})];
if (audioProblems.length) {
  console.error(`声音授权/听验未闭环，不能生成发布包：\n${audioProblems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const timelineShotIds = new Set((timeline.shots || []).map((shot) => shot.shot_id).filter(Boolean));
const allShots = (Array.isArray(board) ? board : board.shots) || [];
const matchedShots = allShots.filter((shot) => timelineShotIds.has(shot.shot_id));
const shots = matchedShots.length ? matchedShots : allShots;
const title = String(timeline.title || config.title || path.basename(project));

function section(file, heading) {
  if (!fs.existsSync(file)) return "";
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const start = text.indexOf(heading);
  if (start < 0) return "";
  const rest = text.slice(start + heading.length);
  const end = rest.search(/\n##\s/);
  return rest.slice(0, end < 0 ? undefined : end).replace(/^#+\s*/gm, "").trim();
}

const isPlaceholder = (line) => /^\[.*\]$/.test(line) && /[【\u4e00-\u9fa5]/.test(line);
const firstRealLine = (file, heading) =>
  section(file, heading)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !isPlaceholder(line)) || "";

const premiseFile = path.join(project, "01_story/premise.md");
const cardFile = path.join(project, "01_story/premise-card.md");
const logline =
  firstRealLine(premiseFile, "## 一句话故事") ||
  firstRealLine(cardFile, "## 一句话卖点") ||
  firstRealLine(premiseFile, "## 一句话卖点") ||
  "";

const subtitles = [];
for (const shot of shots) {
  if (shot.subtitle) subtitles.push(String(shot.subtitle).trim());
}
for (const shot of timeline.shots || []) {
  for (const cue of shot.subtitles || []) {
    if (cue.text) subtitles.push(String(cue.text).trim());
  }
}
for (const line of timeline.dialogue || []) {
  if (line.text) subtitles.push(String(line.text).trim());
}
const uniqueLines = [...new Set(subtitles.filter(Boolean))];
const hook = uniqueLines[0] || "";
const lastLine = uniqueLines.at(-1) || "";

const cardTitles = shots
  .map((shot) => shot.card?.title || shot.card_title)
  .filter(Boolean)
  .map((value) => String(value).trim());
const beats = [...new Set(cardTitles)].slice(0, 5);

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const info = probe(film, ffprobe);
const video = info.streams.find((stream) => stream.codec_type === "video");
const width = Number(video?.width || timeline.width || 1080);
const height = Number(video?.height || timeline.height || 1920);
const duration = Number(info.format?.duration || 0);
const rawCoverAt = args.cover_at === undefined ? 1.2 : Number(args.cover_at);
if (!Number.isFinite(rawCoverAt)) {
  console.error(`--cover_at 必须是秒数，收到 "${args.cover_at}"。`);
  process.exit(1);
}
const coverTime = Math.min(Math.max(0.3, rawCoverAt), Math.max(0.3, duration - 0.2));
const cover = path.join(outDir, "cover.jpg");
ensureDir(outDir);

let coverSource = null;
let cursor = 0;
for (const shot of timeline.shots || []) {
  const span = Number(shot.duration || 0);
  if (coverTime >= cursor && coverTime < cursor + span) {
    const declared = shot.source ? path.resolve(project, shot.source) : null;
    if (declared && fs.existsSync(declared) && /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(declared)) {
      coverSource = declared;
    }
    break;
  }
  cursor += span;
}

const coverFilter = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
const coverResult = coverSource
  ? run(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        coverSource,
        "-frames:v",
        "1",
        "-vf",
        coverFilter,
        "-q:v",
        "2",
        cover,
      ],
      { allowFail: true },
    )
  : run(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        String(coverTime),
        "-i",
        film,
        "-frames:v",
        "1",
        "-vf",
        coverFilter,
        "-q:v",
        "2",
        cover,
      ],
      { allowFail: true },
    );

const titleOptions = [title, hook, lastLine]
  .filter(Boolean)
  .filter((value, index, list) => list.indexOf(value) === index)
  .slice(0, 3);

const descriptionParts = [
  logline ? `${logline}` : "",
  beats.length ? `章节：${beats.join(" / ")}` : "",
  lastLine ? `最后一句：${lastLine}` : "",
].filter(Boolean);

const platform = String(config.platform || "抖音 / 视频号 / 小红书");
const platformProfile = resolvePlatformProfile(platform);
const qcPassed = Array.isArray(qc.checks) && qc.checks.every((item) => item.ok);

const kit = `# ${title} · 发布包

## 成片

- 文件：${path.relative(project, film).replaceAll("\\", "/")}
- 规格：${duration.toFixed(2)}s / ${width}x${height} / ${render.fps || video?.avg_frame_rate || "30/1"}
- 封面：${fs.existsSync(cover) ? path.relative(project, cover).replaceAll("\\", "/") : "未生成"}
- 字幕：${path.relative(project, srtFile).replaceAll("\\", "/")}
- 平台：${platform}
- 平台规格：${platformProfile ? `${platformProfile.aspect}，建议 ${platformProfile.recommended_seconds}` : "未匹配内置档案；以当前成片规格与目标平台最新规则为准"}

## 一句话卖点

${logline || "（未写：请先在 01_story/premise-card.md 填一句话卖点；本次未自动编造）"}

## 标题候选

${titleOptions.map((value) => `- ${value}`).join("\n") || "- （待填写）"}

## 简介草稿

${descriptionParts.join("\n\n") || "（待填写）"}

## 结构节点

${beats.map((value, index) => `${index + 1}. ${value}`).join("\n") || "（分镜未设置 card.title）"}

## 封面建议

- 当前封面取自${coverSource ? "对应镜头首帧" : `成片 ${coverTime.toFixed(1)}s`}，不含额外文字${coverSource ? "" : "（可能含烧录字幕，建议另出无字版）"}。
- 封面文字必须与内容一致，不写未兑现的承诺。
- ${platformProfile?.cover_safe_area || "按目标平台最新界面预留封面安全区，避免主体与关键信息被 UI 遮挡。"}
- 需要更强封面时，单独生成 3 张候选，人物/场景必须与成片一致。

## 发布前检查

- [ ] 标题、封面、简介与正片承诺一致
- [ ] 没有未授权的真人肖像、声音、音乐、字体、商标
- [ ] 字幕无错字，专名与数字逐字核对
- [ ] 手机外放能听清对白
- [ ] 平台规范与敏感内容已自查
- [ ] 画幅、单集时长与目标平台匹配：${platformProfile ? `${platformProfile.aspect} / ${platformProfile.recommended_seconds}` : "未匹配内置档案，需人工确认"}
- [ ] 技术质检：${qcPassed ? "自动项通过" : "见 qc-report.md"}

## 复盘记录（发布后填写）

| 日期 | 平台 | 播放 | 3 秒留存 | 完播 | 互动 | 本次只改的变量 |
| --- | --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |  |

> 不承诺播放量或爆款。复盘只改一个变量，否则无法判断因果。
`;

fs.writeFileSync(path.join(outDir, "publish-kit.md"), kit, "utf8");
fs.writeFileSync(path.join(outDir, "title.txt"), `${titleOptions[0] || title}\n`, "utf8");
fs.writeFileSync(
  path.join(outDir, "description.txt"),
  `${descriptionParts.join("\n\n") || "（待填写）"}\n`,
  "utf8",
);

console.log(`发布包：${path.join(outDir, "publish-kit.md")}`);
console.log(`封面：${fs.existsSync(cover) ? cover : `未生成（${coverResult.stderr?.trim() || "ffmpeg 失败"}）`}`);
