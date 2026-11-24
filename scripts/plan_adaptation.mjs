#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { readTextFile } from "./lib/utf8.mjs";
import {
  adaptationPlanProblems,
  adaptationCurrentSourceProblems,
  adaptationSourceDigest,
  confirmAdaptation,
  readAdaptationJson,
} from "./lib/adaptation-gate.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/plan_adaptation.mjs --project <项目目录> --source <小说文件或目录> [选项]

读原著并产出 01_story/adaptation-plan.md 与 adaptation-plan.json：
章节盘点、字数、对话占比、人物/场景候选、情绪峰值章节，
2–3 个改编方案（覆盖到第几章、多少集、多少镜头、多少次生成），
以及单元链草案与前两个回合。

  --source <路径>     原著文件或目录
  --episodes <集数>   期望集数（用于容量对照）
  --duration <秒>     单集秒数，默认 90
  --check             只校验规划是否完整可执行；缺项退出码 2
  --select <A|B|C>    用户选定方案，写确认记录并同步项目集数/单集时长
  --assume            用户明确“你定”后，记录为 Agent 代选
  --note <说明>       记录选择理由

  先跑本脚本，把方案给用户选，再用 --select 确认方案并同步集数。`);
  process.exit(0);
}
if (!args.project) {
  console.error(`用法：node scripts/plan_adaptation.mjs --project <项目目录> --source <小说文件或目录> [--episodes 40] [--duration 90]

读原著并产出 01_story/adaptation-plan.md 与 adaptation-plan.json：
- 章节盘点、字数、对话占比、人物/场景候选、情绪峰值章节
- 2–3 个改编方案（覆盖到第几章、多少集、多少镜头、多少次生成）
- 单元链草案与前两个回合

--check：只校验规划是否完整可执行；缺项退出码 2。
先跑本脚本，把方案给用户选，再用 new_project.mjs --brief 回填集数。`);
  process.exit(1);
}

const root = path.resolve(String(args.project));
const storyDir = path.join(root, "01_story");
const planFile = path.join(storyDir, "adaptation-plan.json");
const planMdFile = path.join(storyDir, "adaptation-plan.md");

if (args.select) {
  try {
    const { option, selection } = confirmAdaptation(root, args.select, {
      source: args.assume ? "assumed" : "user",
      note: args.note,
    });
    console.log(`已确认 ${option.id} 方案：${option.episodes} 集 × ${option.episode_duration} 秒。`);
    console.log(`确认记录：${path.relative(root, planFile)}（source=${selection.source}）`);
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}

if (args.check) {
  if (!fs.existsSync(planFile)) {
    console.error(`缺少 ${path.relative(root, planFile)}。先跑 plan_adaptation.mjs，不要直接写分集。`);
    process.exit(2);
  }
  const plan = readAdaptationJson(planFile);
  let problems;
  try {
    problems = [...adaptationPlanProblems(plan), ...adaptationCurrentSourceProblems(root, plan)];
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (problems.length) {
    console.error("改编规划未通过：");
    for (const problem of problems) console.error(`- ${problem}`);
    console.error("\n先补 adaptation-plan.json，不要进入骨架与分集。");
    process.exit(2);
  }
  console.log(
    `改编规划通过：${plan.options.length} 个方案，推荐 ${plan.recommended.episodes} 集 × ${plan.recommended.episode_duration} 秒，范围「${plan.range.start_title}」→「${plan.range.end_title}」。`,
  );
  process.exit(0);
}

if (!args.source) {
  console.error("缺少 --source：请给小说文件（.txt/.md）或放小说的目录。");
  process.exit(1);
}

const TEXT_EXT = new Set([".txt", ".md", ".markdown"]);
const sourcePath = path.resolve(String(args.source));

function collectFiles(target) {
  if (!fs.existsSync(target)) throw new Error(`源文不存在：${target}`);
  const stat = fs.statSync(target);
  if (stat.isFile()) {
    if (!TEXT_EXT.has(path.extname(target).toLowerCase())) {
      throw new Error(`只支持 .txt / .md，当前文件：${target}`);
    }
    return [target];
  }
  const files = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(full));
    else if (TEXT_EXT.has(path.extname(entry.name).toLowerCase())) files.push(full);
  }
  return files.sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function readUtf8(file) {
  const { text, encoding, warn } = readTextFile(file);
  const bad = (text.match(/\uFFFD/g) || []).length;
  if (text.length > 20 && bad / text.length > 0.01) {
    throw new Error(`${file} 无法解码（替换字符 ${bad} 个）。请转成 UTF-8 或 GBK 后重跑。`);
  }
  if (warn) console.warn(`${file}：${warn}`);
  else if (encoding !== "utf-8") {
    console.log(`${path.basename(file)}：按 ${encoding} 读取（原文件编码不是 UTF-8，内容未改动）`);
  }
  return text;
}

let files;
try {
  files = collectFiles(sourcePath);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (!files.length) {
  console.error(`目录里没有 .txt/.md：${sourcePath}`);
  process.exit(1);
}

const fileStats = [];
let merged = "";
for (const file of files) {
  const text = readUtf8(file);
  const chars = countChars(text);
  fileStats.push({ path: file, chars });
  // 多文件时补一个一级标题，保证章节解析有边界；单文件不额外加标题。
  const header = files.length > 1 ? `# ${path.basename(file, path.extname(file))}\n\n` : "";
  merged += `\n\n${header}${text}\n`;
}

function countChars(text) {
  return text.replace(/\s+/g, "").length;
}

function cleanHeading(line) {
  return line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^\s+|\s+$/g, "")
    .slice(0, 80);
}

function isHeading(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^#{1,2}\s+\S/.test(trimmed)) return trimmed.length <= 80;
  if (/^第[零一二三四五六七八九十百千万两0-9]+[章回节卷篇](?:[\s　:：、.．-]|$)/.test(trimmed)) {
    return trimmed.length <= 80;
  }
  if (/^Chapter\s+\d+\b/i.test(trimmed)) return trimmed.length <= 80;
  return false;
}

const lines = merged.split(/\r?\n/);
const headings = [];
lines.forEach((line, index) => {
  if (isHeading(line)) headings.push({ line: index, title: cleanHeading(line) });
});

let chapters = [];
if (headings.length >= 3) {
  if (headings[0].line > 0) {
    const preface = lines.slice(0, headings[0].line).join("\n");
    if (countChars(preface) > 200) {
      chapters.push({
        index: 0,
        title: "序章（标题前正文）",
        chars: countChars(preface),
        start: 0,
        text: preface,
      });
    }
  }
  headings.forEach((heading, i) => {
    const end = i + 1 < headings.length ? headings[i + 1].line : lines.length;
    const body = lines.slice(heading.line, end).join("\n");
    chapters.push({
      index: chapters.length,
      title: heading.title,
      chars: countChars(body),
      start: heading.line,
      text: body,
    });
  });
  // 多文件拼接会留下“只有文件名、没有正文”的空章节；不算一章。
  chapters = chapters
    .filter((chapter) => chapter.chars >= 50)
    .map((chapter, index) => ({ ...chapter, index }));
} else {
  // 没有章节标记：按 2000 字切块，尽量落在空行。
  const paragraphs = merged.split(/\n{2,}/);
  let buffer = "";
  let chunk = 1;
  const flush = () => {
    if (countChars(buffer) < 100) return;
    chapters.push({
      index: chapters.length,
      title: `段落块 ${String(chunk).padStart(2, "0")}`,
      chars: countChars(buffer),
      start: 0,
      text: buffer,
    });
    chunk += 1;
    buffer = "";
  };
  for (const paragraph of paragraphs) {
    buffer += `${paragraph}\n\n`;
    if (countChars(buffer) >= 2000) flush();
  }
  flush();
}

const totalChars = chapters.reduce((sum, chapter) => sum + chapter.chars, 0);
if (!totalChars) {
  console.error("源文没有可读正文。");
  process.exit(1);
}

const dialogueMatches = merged.match(/[“"「][^”"」]{1,800}[”"」]/g) || [];
const dialogueChars = dialogueMatches.reduce((sum, match) => sum + countChars(match.slice(1, -1)), 0);
const dialogueRatio = Math.min(1, dialogueChars / totalChars);

const SPEECH_RE =
  /([\u4e00-\u9fa5]{2,3})\s*(?:说|道|问|喊|答|笑道|冷笑|低声|沉声|开口|回答|嘟囔|吼道|叫道|问道|答道)/g;
const STOP_NAMES = new Set([
  "他们", "我们", "你们", "自己", "这个", "那个", "什么", "怎么", "这样", "那样",
  "现在", "然后", "可是", "但是", "因为", "所以", "已经", "还是", "就是", "不是",
  "没有", "知道", "觉得", "看着", "说道", "低声", "沉声", "冷笑", "开口", "回答",
  "母亲", "父亲", "老人", "男人", "女人", "孩子", "对方", "众人", "有人", "没人",
]);
const NAME_NOISE_RE =
  /^(没有|声音|冷笑|低声|沉声|突然|缓缓|轻轻|淡淡|说|道|问|喊|答|笑|哭|吼|叫)|(冷笑|笑道|低声|沉声|声音|回答|问道|答道|说道|开口|皱眉|摇头|点头|沉默|没有|继续|突然|缓缓|轻轻|淡淡|说|道|问|喊|答|笑|哭|吼|叫)$/;
const characterCounts = new Map();
for (const regex of [SPEECH_RE]) {
  regex.lastIndex = 0;
  for (const match of merged.matchAll(regex)) {
    const name = match[1];
    if (STOP_NAMES.has(name)) continue;
    if (NAME_NOISE_RE.test(name)) continue;
    if (/[的了着过是在有和与就都也还只把被给对从向于为]$/.test(name)) continue;
    characterCounts.set(name, (characterCounts.get(name) || 0) + 1);
  }
}
const characters = [...characterCounts.entries()]
  .filter(([, hits]) => hits >= 2)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 10)
  .map(([name, hits]) => ({ name, hits }));

const PLACE_WORDS = [
  "办公室", "客厅", "卧室", "医院", "病房", "学校", "教室", "酒店", "别墅", "走廊",
  "天台", "地下车库", "车库", "法院", "法庭", "警局", "派出所", "宴会厅", "婚礼现场",
  "餐厅", "咖啡厅", "厨房", "街道", "公园", "码头", "仓库", "车里", "电梯", "楼梯间",
  "公司", "会议室", "手术室", "停尸房", "解剖室", "机场", "车站", "商场", "超市",
];
const locationCounts = PLACE_WORDS.map((name) => ({
  name,
  hits: (merged.match(new RegExp(name, "g")) || []).length,
}))
  .filter((item) => item.hits > 0)
  .sort((a, b) => b.hits - a.hits)
  .slice(0, 10);

const CONFLICT_WORDS = [
  ["死", 3], ["杀", 3], ["血", 2], ["枪", 3], ["刀", 1.5], ["耳光", 3], ["跪下", 3],
  ["离婚", 2], ["背叛", 2], ["证据", 1.5], ["真相", 1.5], ["报警", 2], ["法庭", 1.5],
  ["撕", 1], ["摔", 1], ["吼", 1], ["哭", 1], ["抢", 1.5], ["绑", 2], ["威胁", 2],
  ["揭穿", 2], ["身份", 1], ["遗嘱", 2], ["签字", 1.5], ["车祸", 2.5],
];
const peaks = chapters
  .map((chapter) => {
    let score = 0;
    for (const [word, weight] of CONFLICT_WORDS) {
      score += (chapter.text.match(new RegExp(word, "g")) || []).length * weight;
    }
    return {
      chapter: chapter.index + 1,
      title: chapter.title,
      chars: chapter.chars,
      score: Number(((score / Math.max(1, chapter.chars)) * 1000).toFixed(2)),
    };
  })
  .sort((a, b) => b.score - a.score)
  .slice(0, 6);

// 峰值按章节位置补比例，供方案锚点使用。
let cumulative = 0;
const chapterPositions = chapters.map((chapter) => {
  const before = cumulative / totalChars;
  cumulative += chapter.chars;
  return { chapter: chapter.index + 1, title: chapter.title, before, after: cumulative / totalChars };
});
for (const peak of peaks) {
  const position = chapterPositions.find((item) => item.chapter === peak.chapter);
  peak.position = position ? Number(position.after.toFixed(3)) : 0;
}
peaks.sort((a, b) => b.score - a.score);

const projectFile = path.join(root, "00_producer/project.json");
const project = fs.existsSync(projectFile)
  ? JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""))
  : {};
const duration = Number(args.duration ?? project.target_duration ?? 90);
if (!Number.isFinite(duration) || duration <= 0) {
  console.error(`单集时长必须是正数（秒），当前 ${args.duration ?? project.target_duration}`);
  process.exit(1);
}
const fixedEpisodes = args.episodes !== undefined ? Number(args.episodes) : null;
if (fixedEpisodes !== null && (!Number.isInteger(fixedEpisodes) || fixedEpisodes < 1)) {
  console.error(`--episodes 必须是正整数，当前 ${args.episodes}`);
  process.exit(1);
}

// 容量经验值（以 90 秒/集为基准，按单集时长等比缩放）：
// 6000 字/集 = 精编（只留主冲突）；3500 字/集 = 标准（网文 1 章 ≈ 1 集）；
// 2000 字/集 = 慢档，低于此值就是在用原创内容填时长，必须列扩写清单。
const BASE_DURATION = 90;
const durationScale = duration / BASE_DURATION;
const CHARS_PER_EPISODE = {
  dense: Math.round(6000 * durationScale),
  standard: Math.round(3500 * durationScale),
  slow: Math.round(2000 * durationScale),
};

function roundEpisodes(value) {
  return Math.max(1, Math.round(value / 2) * 2);
}

function chapterAt(ratio) {
  const index = chapterPositions.findIndex((item) => item.after >= ratio);
  return index === -1 ? chapters.length : index + 1;
}

const inRange = (peak, min, max) => peak.position >= min && peak.position <= max;
const earlyPeak = peaks.find((peak) => inRange(peak, 0.15, 0.5));
const anchorA = earlyPeak?.chapter ?? chapterAt(0.35);

function chapterTitle(index) {
  return chapters[Math.min(chapters.length - 1, Math.max(0, index - 1))].title;
}

function coveredCharsTo(endChapter) {
  return chapters.slice(0, endChapter).reduce((sum, chapter) => sum + chapter.chars, 0);
}

const capacity = {
  duration,
  chars_per_episode: CHARS_PER_EPISODE,
  min_episodes: roundEpisodes(totalChars / CHARS_PER_EPISODE.dense),
  recommended_episodes: roundEpisodes(totalChars / CHARS_PER_EPISODE.standard),
  // 上限向下取整，保证每集仍有慢档所需字数，不把“刚好多一集”误判成需扩写。
  max_episodes: Math.max(4, Math.floor(totalChars / CHARS_PER_EPISODE.slow)),
};

function buildExpansion(gapEpisodes) {
  if (gapEpisodes <= 0) return [];
  const modules = [
    ["人物前史与动机", 0.15, "给主角/对手补关键前史，每段必须改变当下选择"],
    ["对手线升级", 0.25, "每个单元换一次对手手段：毁证→栽赃→绑人→合法夺权"],
    ["单元事件/单元案", 0.35, "每 3–5 集一个独立小事件，结果必须推主线一格"],
    ["配角线", 0.15, "助力者/棋子各一条欲望线，不能只当工具人"],
    ["关系递进", 0.1, "信任→怀疑→背叛→复合，每次变化落到可见行动"],
  ];
  if (gapEpisodes < modules.length) {
    return modules.slice(0, gapEpisodes).map(([module, , note]) => ({ module, episodes: 1, note }));
  }
  let assigned = 0;
  return modules.map(([module, ratio, note], index) => {
    const episodes =
      index === modules.length - 1 ? gapEpisodes - assigned : Math.max(1, Math.floor(gapEpisodes * ratio));
    assigned += episodes;
    return { module, episodes, note };
  });
}

function buildOption(id, label, endChapter, episodes, tradeoff) {
  const coveredChars = coveredCharsTo(endChapter);
  const charsPerEpisode = Math.round(coveredChars / episodes);
  const maxSupported = Math.max(1, Math.floor(coveredChars / CHARS_PER_EPISODE.slow));
  const gapEpisodes = Math.max(0, episodes - maxSupported);
  const gapChars = Math.max(0, episodes * CHARS_PER_EPISODE.slow - coveredChars);
  const needsExpansion = gapEpisodes > 0;
  const shots = Math.round((episodes * duration) / 4);
  return {
    id,
    label,
    range: {
      start_chapter: 1,
      start_title: chapterTitle(1),
      end_chapter: endChapter,
      end_title: chapterTitle(endChapter),
      covered_chars: coveredChars,
      coverage_ratio: Number((coveredChars / totalChars).toFixed(3)),
    },
    episodes,
    episode_duration: duration,
    total_duration_seconds: episodes * duration,
    chars_per_episode: charsPerEpisode,
    density: needsExpansion
      ? "不足（需扩写）"
      : charsPerEpisode >= CHARS_PER_EPISODE.standard * 1.4
        ? "宽松（可加戏）"
        : "标准",
    max_supported_episodes: maxSupported,
    needs_expansion: needsExpansion,
    gap_episodes: gapEpisodes,
    gap_chars: gapChars,
    expansion_modules: needsExpansion ? buildExpansion(gapEpisodes) : [],
    shots,
    video_tasks: shots,
    generation_attempts: Math.ceil(shots * 1.6),
    tradeoff,
  };
}

// 短文本（标准密度只够 20 集以内）没有“范围”可裁，三档都覆盖全本，
// 区别只在每集塞多少原著：精编 / 标准 / 慢档（慢档超出容量就必须扩写）。
const shortForm = capacity.recommended_episodes <= 20;
const longFormA = roundEpisodes(coveredCharsTo(anchorA) / CHARS_PER_EPISODE.dense);
const longFormB = roundEpisodes(totalChars / CHARS_PER_EPISODE.standard);
const longFormC = fixedEpisodes ?? capacity.max_episodes;

const options = shortForm
  ? [
      buildOption(
        "A",
        "精编短档",
        chapters.length,
        capacity.min_episodes,
        `全书 ${totalChars} 字压进 ${capacity.min_episodes} 集，每集约 ${Math.round(totalChars / capacity.min_episodes)} 字；只留主冲突和两次反转，支线基本删光。`,
      ),
      buildOption(
        "B",
        "容量匹配档",
        chapters.length,
        capacity.recommended_episodes,
        `按标准密度做 ${capacity.recommended_episodes} 集，每集约 ${Math.round(totalChars / capacity.recommended_episodes)} 字；主线完整、节奏正常，推荐先做这一档。`,
      ),
      buildOption(
        "C",
        "长系列档",
        chapters.length,
        fixedEpisodes ?? capacity.max_episodes,
        `把 ${totalChars} 字拉到 ${fixedEpisodes ?? capacity.max_episodes} 集，每集只有约 ${Math.round(totalChars / (fixedEpisodes ?? capacity.max_episodes))} 字原著；缺口需要原创扩写，不是靠放慢节奏能解决。`,
      ),
    ]
  : [
      buildOption(
        "A",
        "精编短档",
        anchorA,
        longFormA,
        `只取到第一个情绪峰值（第 ${anchorA} 章），信息密度最高、成本最低；代价是后续人物与暗线收不完整，适合先试水。`,
      ),
      buildOption(
        "B",
        "主线标准档",
        chapters.length,
        longFormB,
        `覆盖全书 ${chapters.length} 章，按标准密度做 ${longFormB} 集，每集约 ${Math.round(totalChars / longFormB)} 字；主线完整、节奏正常，适合大多数短剧。`,
      ),
      buildOption(
        "C",
        "全本长档",
        chapters.length,
        longFormC,
        `覆盖全书 ${chapters.length} 章，按慢档密度拉长到 ${longFormC} 集，人物与暗线最完整；代价是集数与成本最高，中段最容易注水。`,
      ),
    ];

const requestedFeasible = fixedEpisodes === null || fixedEpisodes <= capacity.max_episodes;
let recommended = options[1];
let recommendReason;
if (fixedEpisodes !== null && requestedFeasible) {
  recommended = options[2];
  recommendReason = `你要的 ${fixedEpisodes} 集在文本容量内（约 ${capacity.min_episodes}–${capacity.max_episodes} 集），可以按全本做。`;
} else if (fixedEpisodes !== null) {
  recommended = options[1];
  recommendReason = `你要的 ${fixedEpisodes} 集超出文本容量（上限约 ${capacity.max_episodes} 集）。建议先按 B 做 ${options[1].episodes} 集；若坚持 ${fixedEpisodes} 集，按 C 的扩写清单补 ${options[2].gap_episodes} 集原创内容（约 ${options[2].gap_chars} 字体量）。`;
} else {
  recommendReason = shortForm
    ? `原著 ${totalChars} 字，按标准密度只够 ${capacity.recommended_episodes} 集；做更长系列需要扩写，做更短会砍掉支线。`
    : `覆盖全书 ${chapters.length} 章，按标准密度 ${longFormB} 集（每集约 ${Math.round(totalChars / longFormB)} 字），主线完整且不注水。`;
}

const feasibility = {
  status: requestedFeasible ? "ok" : "insufficient",
  requested_episodes: fixedEpisodes,
  suggested_episodes: capacity.recommended_episodes,
  supported_range: [capacity.min_episodes, capacity.max_episodes],
  gap_episodes: fixedEpisodes === null ? 0 : Math.max(0, fixedEpisodes - capacity.max_episodes),
  gap_chars:
    fixedEpisodes === null ? 0 : Math.max(0, fixedEpisodes * CHARS_PER_EPISODE.slow - totalChars),
  note: requestedFeasible
    ? "目标集数在文本可支撑范围内。"
    : `文本只够约 ${capacity.max_episodes} 集；超出部分必须原创扩写，不能靠拖节奏或重复误会充数。`,
};

function splitUnits(episodes, chapterCount) {
  const unitCount =
    episodes <= 2 ? 1 : episodes <= 12 ? 2 : episodes <= 30 ? 3 : episodes <= 60 ? 4 : 5;
  const units = [];
  let chapterCursor = 1;
  for (let i = 0; i < unitCount; i += 1) {
    const epStart = Math.floor((episodes * i) / unitCount) + 1;
    const epEnd = Math.floor((episodes * (i + 1)) / unitCount);
    const ratioStart = (epStart - 1) / episodes;
    const ratioEnd = epEnd / episodes;
    const chStart = chapterCursor;
    const chEnd = i === unitCount - 1 ? chapterCount : Math.max(chStart, chapterAt(ratioEnd));
    chapterCursor = Math.min(chapterCount, chEnd + 1);
    units.push({
      unit_id: `U${String(i + 1).padStart(2, "0")}`,
      episodes: [epStart, epEnd],
      chapters: [chStart, chEnd],
      stage_question: "",
      peak_chapter: peaks.find((peak) => peak.chapter >= chStart && peak.chapter <= chEnd)?.chapter ?? null,
    });
  }
  return units;
}

const units = splitUnits(recommended.episodes, recommended.range.end_chapter);
const roundLength = recommended.episodes >= 8 ? 4 : Math.max(2, Math.floor(recommended.episodes / 2));
const rounds = [1, 2]
  .map((n) => {
    const epStart = (n - 1) * roundLength + 1;
    const epEnd = Math.min(recommended.episodes, n * roundLength);
    if (epStart > recommended.episodes) return null;
    const chStart = chapterAt((epStart - 1) / recommended.episodes);
    const chEnd = Math.max(chStart, chapterAt(epEnd / recommended.episodes));
    return {
      round_id: `R${String(n).padStart(2, "0")}`,
      episodes: [epStart, epEnd],
      chapters: [chStart, Math.min(recommended.range.end_chapter, chEnd)],
      question: "",
      evidence: "",
      counterattack: "",
      settlement: "",
      next_fire: "",
      status: "draft",
    };
  })
  .filter(Boolean);

// 重跑（例如改集数）时保留 Agent 已填的取舍，不让规划退回到空模板。
let previousPlan = null;
if (fs.existsSync(planFile)) {
  try {
    previousPlan = JSON.parse(fs.readFileSync(planFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    previousPlan = null;
  }
}
// 集数没变时保留已填的单元问题与前两个回合；改了集数，边界会变，重填。
const keepFilledStructure = previousPlan?.recommended?.episodes === recommended.episodes;
const mergeUnit = (unit) => {
  if (!keepFilledStructure) return unit;
  const previous = (previousPlan.units || []).find((item) => item.unit_id === unit.unit_id);
  return previous?.stage_question ? { ...unit, stage_question: previous.stage_question } : unit;
};
const mergeRound = (round) => {
  if (!keepFilledStructure) return round;
  const previous = (previousPlan.rounds || []).find((item) => item.round_id === round.round_id);
  if (!previous) return round;
  const merged = { ...round };
  for (const field of ["question", "evidence", "counterattack", "settlement", "next_fire"]) {
    if (previous[field]) merged[field] = previous[field];
  }
  return merged;
};

const plan = {
  version: 1,
  generated_at: new Date().toISOString(),
  source: {
    path: sourcePath,
    digest: adaptationSourceDigest(sourcePath, files),
    files: fileStats,
    total_chars: totalChars,
    chapter_count: chapters.length,
    avg_chapter_chars: Math.round(totalChars / chapters.length),
    dialogue_ratio: Number(dialogueRatio.toFixed(3)),
  },
  analysis: {
    characters,
    locations: locationCounts,
    peaks,
  },
  capacity,
  feasibility,
  options,
  recommended: {
    option: recommended.id,
    episodes: recommended.episodes,
    episode_duration: duration,
    chars_per_episode: recommended.chars_per_episode,
    density: recommended.density,
    gap_episodes: recommended.gap_episodes,
    reason: recommendReason,
  },
  range: {
    start_chapter: 1,
    start_title: chapterTitle(1),
    end_chapter: recommended.range.end_chapter,
    end_title: recommended.range.end_title,
    coverage_ratio: recommended.range.coverage_ratio,
  },
  units: units.map(mergeUnit),
  rounds: rounds.map(mergeRound),
  decisions: previousPlan?.decisions ?? {
    keep_mainline: [],
    cut_subplots: [],
    merge_characters: [],
    must_keep_scenes: [],
    cannot_change: [],
  },
  budget: {
    currency: "CNY",
    video_tasks: recommended.shots,
    generation_attempts: Math.ceil(recommended.shots * 1.6),
    unit_price_note: "金额 = 所选模型单价 × 生成次数；脚本不内置价格，避免把估价当报价",
    amount_estimate: null,
  },
  assumptions: {
    chars_per_episode_by_density: CHARS_PER_EPISODE,
    base_duration: BASE_DURATION,
    shots_per_episode: Math.round(duration / 4),
    retry_factor: 1.6,
  },
};

function renderMarkdown(data) {
  const pct = (value) => `${(value * 100).toFixed(1)}%`;
  const optionRows = data.options
    .map(
      (option) =>
        `| ${option.id} | ${option.label} | ${option.range.start_title} → ${option.range.end_title}（${option.range.end_chapter} 章，${pct(option.range.coverage_ratio)}） | ${option.episodes} | ${option.chars_per_episode} | ${option.density} | ${option.gap_episodes || "—"} | ${option.shots} |`,
    )
    .join("\n");
  const unitRows = data.units
    .map(
      (unit) =>
        `| ${unit.unit_id} | ${unit.episodes[0]}–${unit.episodes[1]} | ${unit.chapters[0]}–${unit.chapters[1]} | ${unit.peak_chapter ?? "待定"} | 待填 |`,
    )
    .join("\n");
  const roundRows = data.rounds
    .map(
      (round) =>
        `| ${round.round_id} | ${round.episodes[0]}–${round.episodes[1]} | ${round.chapters[0]}–${round.chapters[1]} | 待填 | 待填 | 待填 | 待填 | 待填 |`,
    )
    .join("\n");
  const peakRows = data.analysis.peaks
    .map(
      (peak) =>
        `| ${peak.chapter} | ${peak.title} | ${peak.chars} | ${peak.score} | ${pct(peak.position || 0)} |`,
    )
    .join("\n");
  const characterText = data.analysis.characters.length
    ? data.analysis.characters.map((item) => `${item.name}（${item.hits}）`).join("、")
    : "未识别到稳定人名，请人工通读确认";
  const locationText = data.analysis.locations.length
    ? data.analysis.locations.map((item) => `${item.name}（${item.hits}）`).join("、")
    : "未识别到固定场景，请人工通读确认";
  const expansionOption = data.options.find((option) => option.expansion_modules.length);
  const expansionSection = expansionOption
    ? `## 三、扩写清单（目标集数超出文本容量）

> 原著只够约 ${expansionOption.max_supported_episodes} 集；目标 ${expansionOption.episodes} 集，缺口 **${expansionOption.gap_episodes} 集 / 约 ${expansionOption.gap_chars} 字**。下面是补法，不是把现有剧情拉长。

| 模块 | 需补集数 | 怎么补 |
| --- | --- | --- |
${expansionOption.expansion_modules.map((item) => `| ${item.module} | ${item.episodes} | ${item.note} |`).join("\n")}

扩写硬规则：每个新增集仍要有独立回合（证据 → 反扑 → 结算/换局 → 火种），不允许用回忆、重复误会、慢镜头空镜凑时长。

`
    : "";
  const capacityWarning =
    data.feasibility.status === "insufficient"
      ? `\n> ⚠️ 你要的 ${data.feasibility.requested_episodes} 集超出文本容量（可支撑约 ${data.feasibility.supported_range[1]} 集）。缺口 ${data.feasibility.gap_episodes} 集 / 约 ${data.feasibility.gap_chars} 字。直接拉长会注水：要么缩到 ${data.feasibility.suggested_episodes} 集，要么按下面的扩写清单补原创内容。\n`
      : "";

  return `# 改编规划

> 由 \`plan_adaptation.mjs\` 从原著实测生成。脚本只做盘点与量级初算；保留主线、砍支线、名场面取舍必须由 Agent 读完文本后填入 \`decisions\`，再交用户确认。

## 零、文本容量结论（先看这个）

- 原著：${data.source.total_chars} 字 / ${data.source.chapter_count} 章
- 舒适区（${data.capacity.duration} 秒/集）：**${data.capacity.min_episodes}–${data.capacity.max_episodes} 集**
- 标准密度建议：**${data.capacity.recommended_episodes} 集**（每集约 ${data.capacity.chars_per_episode.standard} 字原著）
- 精编下限：${data.capacity.min_episodes} 集（每集 ${data.capacity.chars_per_episode.dense} 字，支线基本删光）
- 可支撑上限：${data.capacity.max_episodes} 集（每集 ${data.capacity.chars_per_episode.slow} 字，低于此值必须原创扩写）
- 你的目标：${data.feasibility.requested_episodes ? `${data.feasibility.requested_episodes} 集` : "未指定"}
- 判定：${data.feasibility.note}
${capacityWarning}
## 一、原著盘点

- 源文：${data.source.path}
- 总字数：${data.source.total_chars}
- 章节数：${data.source.chapter_count}（章均 ${data.source.avg_chapter_chars} 字）
- 对话占比：${pct(data.source.dialogue_ratio)}
- 人物候选（启发式，需人工核对）：${characterText}
- 场景候选：${locationText}

### 情绪峰值章节

| 章 | 标题 | 字数 | 冲突分 | 位置 |
| --- | --- | --- | --- | --- |
${peakRows}

## 二、改编方案

| 方案 | 定位 | 覆盖范围 | 集数 | 每集原著字数 | 密度 | 缺口集数 | 预估镜头 |
| --- | --- | --- | --- | --- | --- | --- | --- |
${optionRows}

**推荐：${data.recommended.option} 方案，${data.recommended.episodes} 集 × ${data.recommended.episode_duration} 秒。**

理由：${data.recommended.reason}

${data.options.map((option) => `- ${option.id}（${option.label}）：${option.tradeoff}`).join("\n")}

${expansionSection}## 四、单元链草案（推荐方案）

> 每个单元必须回答一个阶段问题（如“新郎是不是替身”“谁改了尸检报告”）；留空则 \`--check\` 不通过。

| 单元 | 集数 | 章节 | 峰值章 | 阶段问题（待填） |
| --- | --- | --- | --- | --- |
${unitRows}

## 五、前两个回合（待 Agent 填）

> 五列都要写具体动作与证据，不能写“待定”“危机升级”“留下悬念”。

| 回合 | 集数 | 章节 | 本回合问题 | 证据 | 对手反扑 | 结算/换局 | 下一回合火种 |
| --- | --- | --- | --- | --- | --- | --- | --- |
${roundRows}

## 六、取舍决策（阻塞，Agent 读完后填）

- 保留主线：待填
- 砍掉支线：待填
- 合并人物：待填
- 必须保留的名场面：待填
- 不能改的人物底线：待填

填完 \`adaptation-plan.json\` 的 \`decisions\` 后跑：

\`\`\`powershell
node scripts/plan_adaptation.mjs --project "${root}" --check
\`\`\`

## 七、成本与周期

- 视频任务：${data.budget.video_tasks} 条镜头
- 生成次数：${data.budget.generation_attempts} 次（含重试余量）
- 金额：${data.budget.unit_price_note}
- 单集制作：约 ${Math.round(data.recommended.episode_duration / 4)} 个镜头；全剧 ${data.recommended.episodes} 集

## 八、请用户确认

先看“零、文本容量结论”：如果目标集数超过可支撑上限，只有两条路——缩到容量内，或按扩写清单补内容。确认后请选 **A / B / C**，或直接给「集数 + 单集秒数 + 改到第几章」；把集数写入 \`new_project.mjs --brief\` 的 \`episodes\`，再进入选题卡与骨架。
`;
}

ensureDir(storyDir);
fs.writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
fs.writeFileSync(planMdFile, renderMarkdown(plan), "utf8");

// 选题卡在 plan_adaptation 之前就已由 new_project 生成，这里把“改编方案”
// 两行回填成真实推荐值，避免卡片一直停在“未生成”。
const premiseCardFile = path.join(storyDir, "premise-card.md");
if (fs.existsSync(premiseCardFile)) {
  let card = fs.readFileSync(premiseCardFile, "utf8");
  const before = card;
  card = card.replace(
    /^- 改编方案：.*$/m,
    `- 改编方案：01_story/adaptation-plan.md（${plan.recommended.option} 方案，${plan.recommended.episodes} 集 × ${duration} 秒；原著容量 ${capacity.min_episodes}–${capacity.max_episodes} 集）`,
  );
  card = card.replace(
    /^- 建议集数依据：.*$/m,
    `- 建议集数依据：原著 ${totalChars} 字，标准密度 ${capacity.recommended_episodes} 集；${feasibility.note}`,
  );
  if (card !== before) fs.writeFileSync(premiseCardFile, card, "utf8");
}

console.log(`已生成：${path.relative(root, planMdFile)}`);
console.log(`已生成：${path.relative(root, planFile)}`);
console.log(
  `\n原著：${plan.source.chapter_count} 章 / ${plan.source.total_chars} 字 / 对话 ${(plan.source.dialogue_ratio * 100).toFixed(1)}%`,
);
console.log("方案：");
for (const option of plan.options) {
  console.log(
    `  ${option.id}. ${option.label}：${option.range.end_chapter} 章内，${option.episodes} 集 × ${option.episode_duration}s，每集约 ${option.chars_per_episode} 字原著（${option.density}），约 ${option.shots} 镜`,
  );
}
console.log(
  `\n容量：标准 ${plan.capacity.recommended_episodes} 集，舒适区 ${plan.capacity.min_episodes}–${plan.capacity.max_episodes} 集。`,
);
if (plan.feasibility.status === "insufficient") {
  console.log(
    `警告：目标 ${plan.feasibility.requested_episodes} 集超出可支撑上限，缺口 ${plan.feasibility.gap_episodes} 集 / 约 ${plan.feasibility.gap_chars} 字，必须按扩写清单补原创内容。`,
  );
}
console.log(`推荐：${plan.recommended.option}，${plan.recommended.episodes} 集。`);
console.log("\n下一步：读完原著，把保留主线/砍支线/名场面填进 adaptation-plan.json 的 decisions，再 --check。用户选择后运行 --select <A|B|C>。");
