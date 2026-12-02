#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isPaidAllowed } from "./lib/budget.mjs";
import {
  assertNoCanvasSplit,
  canvasBindingOf,
  ensureCanvasBinding,
  resolveCanvasName,
  resolveWorkspacePath,
} from "./lib/canvas-binding.mjs";
import { ensureDir, findFfmpeg, parseArgs, run } from "./lib/ffmpeg.mjs";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import {
  channelGate,
  confirmedModelOf,
  storyboardContractProblems,
} from "./lib/channel-gate.mjs";
import {
  CHARACTER_BOARD_TYPES,
  GRID_PRESETS,
  composeNegative,
  composePositive,
  findStyle,
} from "./lib/style-library.mjs";
import { supportsMultiReference } from "./lib/video-modes.mjs";
import { resolveDeclaredModel } from "./lib/model-selection.mjs";
import { creationGateProblems } from "./lib/creation-gates.mjs";
import { ratioSupportProblem } from "./lib/output-spec.mjs";
import { updateJob } from "./lib/job.mjs";
import { cancelInterruptedTask } from "./lib/generation-task.mjs";
import { reclaimTemporaryWorkNode, sharedReferenceLabel } from "./lib/canvas-cleanup.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
const quiet = Boolean(args.quiet || process.env.AI_FILM_JOB_ID);
const benchmarkEnabled = Boolean(args.benchmark);
const benchRecords = [];
if (args.help) {
  console.log(`用法：node scripts/gen_assets.mjs --project <项目目录> [选项]

  --type <类型>           master | character | prop | sceneGrid | poster，可逗号分隔
  --ids C01,P01          只处理指定资产 ID
  --list                  只打印待生成清单与合成后的提示词
  --dry-run               跑通连接与节点配置，不发起付费生成
  --image-model <p/m>     图片模型；未传时复用已确认渠道
  --reference <文件>      用户提供的参考图（可逗号分隔或重复传），会接到 master 生成节点
  --no-user-reference     明确表示用户没有提供参考图，纯文字定样
  --allow-paid            真正调用生图
  --max-assets <N>        本次最多生成 N 张，默认 1
  --force                 已有产物也重新生成
  --workspace <目录>      Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>         画布名，默认读 project.json 的 toonflow.canvas`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/gen_assets.mjs --project <项目目录> [选项]

从 visual-bible.json 生成资产定样图：角色参考板、道具四视图、场景多宫格、主视觉海报。
角色参考板按 character_board 选 four-panel（四格资产板，默认）/ three-view / headshot。
默认只输出任务清单与提示词到 05_assets/asset-tasks.json，不调用 API。

  --type <类型>           master | character | prop | sceneGrid | poster，可逗号分隔；默认 master,character,prop,sceneGrid
  --ids C01,P01         只处理指定资产 ID
  --grid <版式>          sceneGrid 用，2x2 | 3x2 | 3x3；默认按场景数量与参考上限自动分组
  --max-refs <N>         sceneGrid 单张最多接 N 张 master 参考，默认 6（当前图片模型实测上限）
  --master               先生成主视觉定样图（master）；角色板/宫格默认以它为参考
  --no-reference         不连接 master 参考图（仅兜底，会破坏一致性）
  --allow-unanchored     缺 master 时仍允许纯文生图，并在任务里标 unanchored
  --reference <文件>     用户提供的参考图（可逗号分隔或重复传），接到 master 与派生图
  --no-user-reference    明确表示用户没有提供参考图；不传又不给 --reference 时会在生成前拦下
  --list                  只打印待生成清单与合成后的提示词
  --dry-run              跑通 Toonflow 连接与节点配置，不发起付费生成
  --image-model <p/m>    图片模型，必填；未传时复用已确认渠道
  --character-board <方案>  角色参考图版式：four-panel（四格资产板，默认）| three-view | headshot
  --allow-paid           真正调用生图
  --budget-note <说明>   未授权付费时必填（显式授权本轮）
  --max-assets <N>       本次最多生成 N 张，默认取 budget.max_assets_per_run，再退回 1
  --concurrency <N>      同时等待生成的张数，默认 1；仅并行“已配置完成”的任务
  --timeout <秒>         单张等待上限，默认 300
  --resume               只继续失败、超时或生成中的任务；先查原任务，不重复成功图
  --quiet                只输出批次汇总，逐项日志留在调用方或批次日志
  --benchmark            记录逐张提交/等待耗时到 08_records/benchmark-assets.json
  --force                已有产物也重新生成
  --workspace <目录>     Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>        画布名；默认读 project.json 的 toonflow.canvas，再退回 ai-film-studio-canvas`);
  process.exit(1);
}

const bibleFile = path.join(project, "03_direction/visual-bible.json");
const projectFile = path.join(project, "00_producer/project.json");
const manifestFile = path.join(project, "05_assets/asset-manifest.json");
const tasksFile = path.join(project, "05_assets/asset-tasks.json");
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

if (!fs.existsSync(bibleFile)) {
  console.error(`找不到视觉设定：${bibleFile}`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const bible = readJson(bibleFile, {});
const config = readJson(projectFile, {});
const assetManifest = readJson(manifestFile, { characters: [], locations: [], props: [] });
// 路线 C 是实拍混剪：必须在风格/版式检查之前拒绝，
// 否则会先报“缺 style_ref”，让人误以为补个风格就能生成资产。
if (!args.list) {
  const entryGate = channelGate(project);
  if (entryGate.confirmed && entryGate.route === "C") {
    console.error(
      "当前路线是 C（实拍混剪）：不生成资产定样图/参考板，避免与实拍人物、场景不一致。\n" +
        "把实拍片段放到分镜声明的 source/video 路径，直接运行 render_film.mjs。",
    );
    process.exit(2);
  }
}
const boardChoice = String(
  args["character-board"] || bible.character_board || config.character_board || "four-panel",
)
  .trim()
  .toLowerCase();
const boardType = CHARACTER_BOARD_TYPES[boardChoice];
if (!boardType) {
  console.error(
    `character_board "${boardChoice}" 无效：只能是 four-panel / three-view / headshot。`,
  );
  process.exit(1);
}
if (!args.list) {
  const creation = creationGateProblems(project, config);
  for (const item of creation.warnings) console.warn(`提示：${item}`);
  if (creation.problems.length) {
    console.error(`创作层闸门未通过，不能生成资产：\n${creation.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
}

const styleRef = bible.style?.style_ref;
const libraryStyle = styleRef ? findStyle(styleRef) : null;
if (styleRef && !libraryStyle) {
  console.error(
    `visual-bible.json 的 style_ref "${styleRef}" 不在 127 种风格库里。\n` +
      `用 node scripts/pick_style.mjs --search <关键词> 找正确 ID，或先去掉 style_ref 使用手写风格。`,
  );
  process.exit(1);
}
if (!libraryStyle) {
  console.error(
    "visual-bible.json 没有有效的 style_ref。资产生成必须先锁定风格：\n" +
      "  node scripts/pick_style.mjs --search <关键词>\n" +
      '  node scripts/pick_style.mjs --show <风格ID> --apply "<项目>"',
  );
  process.exit(1);
}

const requestedTypes = String(args.type || "master,character,prop,sceneGrid")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const ALLOWED = ["master", "character", "prop", "sceneGrid", "poster"];
for (const type of requestedTypes) {
  if (!ALLOWED.includes(type)) {
    console.error(`--type 只能是 ${ALLOWED.join(" / ")}，收到 "${type}"。`);
    process.exit(1);
  }
}

const only = args.ids
  ? new Set(String(args.ids).split(",").map((item) => item.trim()).filter(Boolean))
  : null;
const requestedLocations = (bible.locations || []).filter(
  (item) =>
    !only ||
    only.has(identityOf(item, "location")) ||
    only.has(item.name),
);
const explicitGridKey = args.grid ? String(args.grid) : null;
if (explicitGridKey && !GRID_PRESETS[explicitGridKey]) {
  console.error(
    `--grid 只能是 ${Object.keys(GRID_PRESETS).join(" / ")}，收到 "${explicitGridKey}"。`,
  );
  process.exit(1);
}
const maxSceneRefs = Number(args["max-refs"] ?? 6);
if (!Number.isInteger(maxSceneRefs) || maxSceneRefs < 1 || maxSceneRefs > 9) {
  console.error(
    "--max-refs 必须是 1–9 的整数。当前图片模型单张最多接收 6 张参考图" +
      "（Agnes 实测上限）；换模型前先确认它的参考图上限。",
  );
  process.exit(1);
}
const gridKey = explicitGridKey || "auto";
if (
  explicitGridKey &&
  requestedTypes.includes("sceneGrid") &&
  requestedLocations.length > GRID_PRESETS[explicitGridKey].cols * GRID_PRESETS[explicitGridKey].rows
) {
  const capacity = GRID_PRESETS[explicitGridKey].cols * GRID_PRESETS[explicitGridKey].rows;
  console.error(
    `--grid ${explicitGridKey} 只有 ${capacity} 格，但当前有 ${requestedLocations.length} 个场景，` +
      "继续生成会漏场景。请改用更大的宫格，或用 --ids 分批。",
  );
  process.exit(1);
}
if (
  explicitGridKey &&
  requestedTypes.includes("sceneGrid") &&
  requestedLocations.length > maxSceneRefs
) {
  console.error(
    `--grid ${explicitGridKey} 需要连接 ${requestedLocations.length} 张参考，` +
      `但本次 --max-refs 只允许 ${maxSceneRefs} 张。\n` +
      "去掉 --grid 让脚本自动分组，或换成支持更多参考图的模型并调大 --max-refs。",
  );
  process.exit(1);
}
// 参考图现在是默认行为：角色参考板/宫格/海报必须以 master 为锚点。
// --no-reference 只用于确实没有 master 的极端兜底，会被显式标注。
const useReference = !Boolean(args["no-reference"]);
const strictReference = !Boolean(args["allow-unanchored"]);
const force = Boolean(args.force);
const allowPaid = Boolean(args["allow-paid"]);
const dryRun = Boolean(args["dry-run"]);
const listOnly = Boolean(args.list);
const confirmedImageModel = confirmedModelOf(config, "image_model");
const imageModelSpec = args["image-model"]
  ? String(args["image-model"])
  : confirmedImageModel;
const modelOverride = Boolean(args["image-model"]) && imageModelSpec !== confirmedImageModel;
if (!args["image-model"] && imageModelSpec) {
  console.log(`使用已确认图片渠道：${imageModelSpec}`);
}
const timeoutSec = Number(args.timeout || 300);
const pollMs = 2500;
const BUSY_PATTERN = /图片处理中|请完成后再切换|刷新节点|正在生成|busy/i;

/**
 * 用户参考图：这是唯一“不靠模型想象造型”的输入。
 * 之前的脚本只认自己生成的 master，用户给了照片也没入口，出图必然漂移。
 * 这里把外部文件先收进项目，再走同一条镜像与连线逻辑。
 */
// 立项时已答过“有没有参考图”，这里直接复用，避免每个环节重复追问。
const projectReferenceFiles = Array.isArray(config.reference_images)
  ? config.reference_images
  : [];
const projectReferenceStatus = String(config.reference_status || "").trim();
const referenceArgs = String(args.reference || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const explicitNoUserRef = Boolean(args["no-user-reference"]);
if (referenceArgs.length === 0 && projectReferenceStatus === "provided" && !explicitNoUserRef) {
  referenceArgs.push(...projectReferenceFiles.map((file) => String(file)));
}
const userReferenceEntries = referenceArgs
  .map((entry) => {
    // 支持 "<路径>" 全局参考，或 "C01=<路径>" 只给某个资产。
    const match = entry.match(/^([A-Za-z][\w-]*)=(.+)$/);
    const id = match ? match[1] : null;
    const raw = match ? match[2] : entry;
    return { id, file: path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(project, raw) };
  });
for (const entry of userReferenceEntries) {
  if (!fs.existsSync(entry.file) || !/\.(png|jpe?g|webp|bmp)$/i.test(entry.file)) {
    console.error(`--reference 不是可用的图片：${entry.file}`);
    process.exit(1);
  }
}
const userReferences = userReferenceEntries.map((entry, index) => {
  const rel = `05_assets/references/user/${String(index + 1).padStart(2, "0")}_${path.basename(entry.file)}`;
  const target = path.resolve(project, rel);
  ensureDir(path.dirname(target));
  if (path.resolve(entry.file) !== path.resolve(target)) {
    fs.copyFileSync(entry.file, target);
  }
  return {
    id: entry.id || `USER_REF_${index + 1}`,
    scope: entry.id || "all",
    name: path.basename(entry.file),
    rel,
    user: true,
  };
});
const referenceDecision = userReferences.length
  ? "provided"
  : Boolean(args["no-user-reference"]) || projectReferenceStatus === "none"
    ? "none"
    : null;
const globalUserReferences = userReferences.filter((item) => item.scope === "all");
const assetIds = [
  ...(bible.characters || []).map((item) => identityOf(item, "character")),
  ...(bible.locations || []).map((item) => identityOf(item, "location")),
  ...(bible.props || []).map((item) => identityOf(item, "prop")),
].filter(Boolean);
if (globalUserReferences.length && assetIds.length > 1 && !args["allow-global-reference"]) {
  console.error(
    `参考图 ${globalUserReferences.map((item) => item.name).join("、")} 没有指定作用域，会接到全部 ${assetIds.length} 个资产；` +
      `人物照片、产品图这类身份参考必须写成 --reference "C01=<路径>"（或项目里 reference_images 写成 "C01=<路径>"），` +
      `避免把主角脸接到其他角色、道具与场景上。确认要全局套用风格参考时加 --allow-global-reference。`,
  );
  process.exit(1);
}

// 单次运行的数量闸门：paid_allowed 只判断"是否允许付费"，不复核金额；
// 真正防误触发批量的是这个上限。默认 1，必须显式 --max-assets 才放大。
const maxAssets = Number(
  args["max-assets"] ?? config.budget?.max_assets_per_run ?? 1,
);
if (!Number.isFinite(maxAssets) || maxAssets < 1) {
  console.error("--max-assets 必须是 ≥1 的整数。");
  process.exit(1);
}
// 并发只作用于“节点已配置好、正在等模型出图”的阶段。参考图仍是逐张
// 顺序连接，避免同一画布上的连线互相覆盖；默认 1 保持旧行为。
const concurrency = Number(args.concurrency ?? 1);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
  console.error("--concurrency 必须是 1–8 的整数。");
  process.exit(1);
}

const paidAllowed = isPaidAllowed(config.budget);
if (allowPaid && !paidAllowed && !args["budget-note"]) {
  console.error(
    `拒绝发起付费生成：00_producer/project.json 的 budget.paid_allowed 为 false（未授权付费）。\n` +
      '确认已获付费授权后，用 --budget-note "本轮授权说明" 重跑。',
  );
  process.exit(1);
}

// 生成前必须有已确认渠道：否则资产按默认模型出图，到视频阶段才发现
// 路线/模型不匹配，整条链路只能重做。--dry-run 仍要求渠道，因为它就是
// 用来验证“选定的模型能不能跑通”的。
if (!listOnly) {
  const gate = channelGate(project);
  if (!gate.confirmed) {
    console.error(
      `输出渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：资产生成前必须先由用户选定图片模型与路线。\n` +
        `  node scripts/plan_channels.mjs --project "${project}"\n` +
        "选定后重跑本命令；只查看提示词可加 --list（不连 Toonflow、不要求渠道）。",
    );
    process.exit(2);
  }
  const boardFile = path.join(project, "04_storyboard/storyboard.json");
  if (fs.existsSync(boardFile)) {
    const board = JSON.parse(fs.readFileSync(boardFile, "utf8").replace(/^\uFEFF/, ""));
    const stale = storyboardContractProblems(board, config, project);
    if (stale.length) {
      console.error(
        `分镜与渠道未对齐：\n${stale.map((item) => `- ${item}`).join("\n")}\n` +
          "先按当前模型复审分镜，再跑 seal_storyboard.mjs 重新盖章。",
      );
      process.exit(2);
    }
  }
}

/** 资产事实块：把 visual-bible 里的结构化字段压成可画的具体描述。 */
function isUsable(value) {
  const text = String(value ?? "").trim();
  return Boolean(text) && !text.startsWith("待填写");
}

/**
 * visual-bible 里有两种写法：`id`（新）和 `character_id/location_id/prop_id`（旧）。
 * 统一成稳定身份 ID，避免资产清单用中文名、分镜用 C01 导致参考图永远匹配不上。
 */
function identityOf(item, kind) {
  const keys =
    kind === "character"
      ? ["character_id", "id"]
      : kind === "location"
        ? ["location_id", "id"]
        : ["prop_id", "id"];
  for (const key of keys) {
    const value = String(item?.[key] || "").trim();
    if (value) return value;
  }
  return String(item?.name || "").trim();
}

function aliasesOf(item, id) {
  return [...new Set([item?.id, item?.name, item?.character_id, item?.location_id, item?.prop_id]
    .map((value) => String(value || "").trim())
    .filter((value) => value && value !== id))];
}

function characterFacts(item) {
  const immutable = Array.isArray(item.immutable) && item.immutable.length
    ? `不可变锚点：${item.immutable.join("、")}`
    : "";
  // look 已经是一整段造型描述；有它就不再重复拼 age/face/hair/body/wardrobe。
  const look = String(item.look || "").trim();
  return [
    item.name || item.id,
    look ||
      [
        item.description || item.details,
        item.age,
        item.face,
        item.hair,
        item.body || item.build,
        item.wardrobe,
      ]
        .filter(Boolean)
        .join("；"),
    item.anchors || item.signature,
    item.performance,
    immutable,
  ]
    .filter(Boolean)
    .join("；");
}

function propFacts(item) {
  const states = Array.isArray(item.states) ? item.states.join(" / ") : item.states;
  // 印刷内容是道具外形的一部分：证件、卡面、包装、铭牌的字不能当噪点删。
  const printed = [
    ...(Array.isArray(item.printed_text)
      ? item.printed_text
      : item.printed_text
        ? [item.printed_text]
        : []),
    ...(Array.isArray(item.inscriptions)
      ? item.inscriptions
      : item.inscriptions
        ? [item.inscriptions]
        : []),
  ]
    .map((text) => String(text || "").trim())
    .filter(Boolean);
  return [
    item.name || item.id,
    item.look || item.description || item.details,
    item.material,
    item.color,
    states ? `状态：${states}` : "",
    printed.length
      ? `本体印刷内容（必须逐字保留，不得删除或改写）：${printed.join(" / ")}`
      : "",
  ]
    .filter(Boolean)
    .join("；");
}

function locationFacts(item) {
  return [
    item.name || item.id,
    item.look || item.description || item.details,
    item.light ? `光向：${item.light}` : "",
  ]
    .filter(Boolean)
    .join("；");
}

function sceneGridFacts(items) {
  if (!items.length) return "";
  return items
    .map((item, index) => `${index + 1}. ${locationFacts(item)}`)
    .join("\n");
}

/** master 是唯一“发明造型”的图；角色参考板/宫格/海报都必须从它派生。 */
function masterTaskOf({ assetType, id, name, ratio, output, extra, prompt }) {
  const mode =
    assetType === "location"
      ? "scene"
      : assetType === "prop"
        ? "propMaster"
        : "characterMaster";
  return {
    asset_type: "master",
    subject_type: assetType,
    id,
    name,
    ratio,
    output,
    prompt:
      prompt ||
      composePositive(libraryStyle, mode, extra, { reference: false }),
    negative: composeNegative(libraryStyle, mode),
  };
}

function smallestGridKeyFor(count) {
  return (
    Object.keys(GRID_PRESETS).find(
      (key) => GRID_PRESETS[key].cols * GRID_PRESETS[key].rows >= count,
    ) || null
  );
}

function buildTasks() {
  const tasks = [];

  if (requestedTypes.includes("master")) {
    for (const item of bible.characters || []) {
      const id = identityOf(item, "character");
      if (!id || (only && !only.has(id) && !only.has(item.name))) continue;
      tasks.push(
        masterTaskOf({
          assetType: "character",
          id,
          name: item.name || id,
          ratio: "16:9",
          output: `05_assets/characters/${id}_master_v01.png`,
          extra: [
            isUsable(item.master_composition)
              ? item.master_composition
              : "角色主视觉定样图：单人，正面或三分之一侧身，半身到大腿，清晰可见脸型、发型、体型、服装与固定配饰。",
            characterFacts(item),
            isUsable(item.master_background)
              ? item.master_background
              : "中性浅灰纯色背景，均匀正面光，不出现其他人物、环境、文字和分栏排版。",
          ].join("\n"),
        }),
      );
    }
    for (const item of bible.locations || []) {
      const id = identityOf(item, "location");
      if (!id || (only && !only.has(id) && !only.has(item.name))) continue;
      tasks.push(
        masterTaskOf({
          assetType: "location",
          id,
          name: item.name || id,
          ratio: "16:9",
          output: `05_assets/locations/${id}_master_v01.png`,
          extra: [
            "场景主视觉定样图：无人空景，广角建立镜头，完整交代空间布局、门窗位置、主要家具、固定光源方向与时代质感。",
            locationFacts(item),
            "不出现人物、文字、水印；同一空间只确定一套布局与光向。",
          ].join("\n"),
        }),
      );
    }
    for (const item of bible.props || []) {
      const id = identityOf(item, "prop");
      if (!id || (only && !only.has(id) && !only.has(item.name))) continue;
      tasks.push(
        masterTaskOf({
          assetType: "prop",
          id,
          name: item.name || id,
          ratio: "1:1",
          output: `05_assets/props/${id}_master_v01.png`,
          extra: [
            "道具主视觉定样图：单件道具居中，四分之三视角，完整呈现轮廓、材质、颜色、磨损与当前状态。",
            propFacts(item),
            "中性浅灰纯色背景，柔和物体光，无手、无人物、无桌面、无环境；道具本体原本印有的文字、编号、刻度与标签必须逐字保留，不新增、不改写，也不添加说明性排版。",
          ].join("\n"),
        }),
      );
    }
  }

  if (requestedTypes.includes("character")) {
    for (const item of bible.characters || []) {
      const id = identityOf(item, "character");
      if (!id || (only && !only.has(id) && !only.has(item.name))) continue;
      if (item.skip_sheet === true) continue;
      const sheetItem = isUsable(item.sheet_hair)
        ? { ...item, hair: item.sheet_hair }
        : item;
      const extra = [
        characterFacts(sheetItem),
        isUsable(item.sheet_notes) ? `【角色参考板造型补充】${item.sheet_notes}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const negative = [
        composeNegative(libraryStyle, boardType.type, { reference: useReference }),
        isUsable(item.sheet_negative) ? item.sheet_negative : "",
      ]
        .filter(Boolean)
        .join("、");
      tasks.push({
        asset_type: "character",
        id,
        name: item.name || id,
        aliases: aliasesOf(item, id),
        ratio: boardType.ratio,
        board: boardChoice,
        output: `05_assets/characters/${id}_sheet_v01.png`,
        master: `05_assets/characters/${id}_master_v01.png`,
        prompt: composePositive(libraryStyle, boardType.type, extra, {
          reference: useReference,
        }),
        negative,
      });
    }
  }

  if (requestedTypes.includes("prop")) {
    for (const item of bible.props || []) {
      const id = identityOf(item, "prop");
      if (!id || (only && !only.has(id) && !only.has(item.name))) continue;
      const extra = propFacts(item);
      tasks.push({
        asset_type: "prop",
        id,
        name: item.name || id,
        aliases: aliasesOf(item, id),
        ratio: "1:1",
        output: `05_assets/props/${id}_sheet_v01.png`,
        master: `05_assets/props/${id}_master_v01.png`,
        prompt: composePositive(libraryStyle, "prop", extra, { reference: useReference }),
        negative: composeNegative(libraryStyle, "prop", { reference: useReference }),
      });
    }
  }

  if (requestedTypes.includes("sceneGrid")) {
    const locations = (bible.locations || []).filter(
      (item) =>
        !only ||
        only.has(identityOf(item, "location")) ||
        only.has(item.name),
    );
    if (!locations.length) return tasks;
    if (only && locations.length === 1 && fs.existsSync(path.resolve(project, `05_assets/locations/${identityOf(locations[0], "location")}_master_v01.png`))) {
      const location = locations[0];
      const id = identityOf(location, "location");
      return [{
        asset_type: "sceneGrid",
        id: `SCENE_${id}`,
        name: `${location.name || id} · 单场景参考`,
        ratio: "16:9",
        grid: "single",
        cells: 1,
        output: `05_assets/locations/${id}_v01.png`,
        masters: [{ id, name: location.name || id, rel: `05_assets/locations/${id}_master_v01.png` }],
        reuse_master: true,
        prompt: "",
        negative: "",
      }];
    }
    const groups = [];
    if (explicitGridKey) {
      groups.push({ gridKey: explicitGridKey, locations });
    } else {
      for (let index = 0; index < locations.length; index += maxSceneRefs) {
        const chunk = locations.slice(index, index + maxSceneRefs);
        groups.push({ gridKey: smallestGridKeyFor(chunk.length), locations: chunk });
      }
    }
    const multiple = groups.length > 1;
    for (const [groupIndex, group] of groups.entries()) {
      const grid = GRID_PRESETS[group.gridKey];
      const capacity = grid.cols * grid.rows;
      const blankCells = capacity - group.locations.length;
      const extra = [
        sceneGridFacts(group.locations),
        blankCells > 0
          ? `第 ${group.locations.length + 1} 至第 ${capacity} 格保持中性浅灰纯色空场，不新增场景、家具、人物或剧情信息。`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      const masters = group.locations
        .map((item) => ({
          id: identityOf(item, "location"),
          name: item.name || identityOf(item, "location"),
          rel: `05_assets/locations/${identityOf(item, "location")}_master_v01.png`,
        }))
        .filter((item) => item.id);
      const suffix = multiple ? `_${String(groupIndex + 1).padStart(2, "0")}` : "";
      tasks.push({
        asset_type: "sceneGrid",
        id: `GRID_${group.gridKey}${suffix}`,
        name: `场景多宫格 ${group.gridKey}${multiple ? ` · 第 ${groupIndex + 1} 组` : ""}`,
        ratio: grid.ratio,
        grid: group.gridKey,
        cells: capacity,
        output: `05_assets/locations/scene-grid_${group.gridKey}${suffix}_v01.png`,
        masters,
        prompt: composePositive(libraryStyle, "sceneGrid", extra, {
          reference: useReference,
          grid: group.gridKey,
        }),
        negative: composeNegative(libraryStyle, "sceneGrid", { reference: useReference }),
      });
    }
  }

  if (requestedTypes.includes("poster")) {
    const title = config.title || bible.title || "短剧";
    const lead = (bible.characters || [])[0];
    const place = (bible.locations || [])[0];
    const leadId = lead ? identityOf(lead, "character") : null;
    const placeId = place ? identityOf(place, "location") : null;
    const extra = [
      `《${title}》主视觉海报`,
      lead ? `主视觉人物：${characterFacts(lead)}` : "",
      place ? `空间：${locationFacts(place)}` : "",
      isUsable(config.emotional_promise) ? `情绪承诺：${config.emotional_promise}` : "",
      "画面内不生成可读标题文字，标题区留空由后期排字。",
    ]
      .filter(Boolean)
      .join("\n");
    tasks.push({
      asset_type: "poster",
      id: "POSTER",
      name: `${title} 主视觉海报`,
      ratio: "9:16",
      output: "05_assets/poster_v01.png",
      masters: [
        leadId ? { id: leadId, name: lead.name || leadId, rel: `05_assets/characters/${leadId}_master_v01.png` } : null,
        placeId ? { id: placeId, name: place.name || placeId, rel: `05_assets/locations/${placeId}_master_v01.png` } : null,
      ].filter(Boolean),
      prompt: composePositive(libraryStyle, "poster", extra, { reference: useReference }),
      negative: composeNegative(libraryStyle, "poster", { reference: useReference }),
    });
  }

  return tasks;
}

const tasks = buildTasks();
if (tasks.length === 0) {
  console.error(
    "没有可生成的资产。检查 visual-bible.json 的 characters / locations / props 是否为空，" +
      "或 --ids 是否匹配。",
  );
  process.exit(1);
}

for (const task of tasks) {
  const abs = path.resolve(project, task.output);
  task.exists = fs.existsSync(abs);
  task.status = task.exists && !force ? "exists" : "pending";
  task.generation_version = Number(task.generation_version || 1);
  task.attempt = Number(task.attempt || 0);
  if (process.env.AI_FILM_JOB_ID) task.batch_id = process.env.AI_FILM_JOB_ID;
}

/**
 * 角色参考板/宫格/海报必须由 master 派生。缺 master 时默认不动手，
 * 否则会再次回到“每张图各自想象”的漂移老路。
 */
function missingMasters(task) {
  const masters = task.masters || (task.master ? [{ id: task.id, rel: task.master }] : []);
  return masters.filter((item) => !fs.existsSync(path.resolve(project, item.rel)));
}

if (useReference) {
  const blocking = tasks.filter(
    (task) => ["character", "prop", "sceneGrid", "poster"].includes(task.asset_type),
  );
  const missing = blocking.flatMap((task) =>
    missingMasters(task).map((item) => `${task.asset_type} ${task.id} → ${item.rel}`),
  );
  if (missing.length) {
    const message =
      "以下资产缺少 master 主视觉，无法作为参考锚点：\n  " +
      missing.join("\n  ") +
      "\n\n先运行：\n" +
      `  node scripts/gen_assets.mjs --project "${project}" --type master --image-model "<模型>" --allow-paid\n` +
    "然后重跑角色参考板/宫格。确实要跳过参考，加 --allow-unanchored（会在任务清单标 unanchored）。";
    if (strictReference) {
      console.error(message);
      process.exit(2);
    }
    console.warn(`${message}\n\n已按 --allow-unanchored 继续，但这些任务会标记 unanchored。`);
  }
}

function writeTaskFile() {
  const prior = readJson(tasksFile, { tasks: [] });
  const priorTasks = Array.isArray(prior.tasks) ? prior.tasks : [];
  const currentKeys = new Set(tasks.map((task) => `${task.asset_type}|${task.id}`));
  const replaceTypes = new Set(only ? [] : requestedTypes);
  const preserved = priorTasks.filter((task) => {
    const key = `${task.asset_type}|${task.id}`;
    if (currentKeys.has(key)) return false;
    return !replaceTypes.has(task.asset_type);
  });
  const priorByKey = new Map(priorTasks.map((task) => [`${task.asset_type}|${task.id}`, task]));
  const carryFields = ["batch_id", "generation_version", "attempt", "timeout_at", "last_checked_at", "error"];
  const decorated = tasks.map((task) => {
    const prior = priorByKey.get(`${task.asset_type}|${task.id}`);
    const carried = {};
    if (prior) {
      for (const key of carryFields) if (prior[key] !== undefined) carried[key] = prior[key];
    }
    const keepStatus = args.resume && task.status === "pending" && !task.exists && ["failed", "timeout", "generating"].includes(prior?.status)
      ? prior.status
      : null;
    const masters = task.masters || (task.master ? [{ id: task.id, rel: task.master }] : []);
    const missing = useReference && masters.length ? missingMasters(task) : [];
    const merged = {
      ...task,
      ...carried,
      ...(keepStatus ? { status: keepStatus } : {}),
      ...(useReference && masters.length
        ? {
            reference_state: missing.length ? "unanchored" : "anchored",
            ...(missing.length ? { missing_masters: missing.map((item) => item.rel) } : {}),
          }
        : {}),
    };
    Object.assign(task, merged);
    return merged;
  });
  const typeOrder = { master: 0, character: 1, prop: 2, sceneGrid: 3, poster: 4 };
  const merged = [...preserved, ...decorated].sort(
    (left, right) =>
      (typeOrder[left.asset_type] ?? 9) - (typeOrder[right.asset_type] ?? 9) ||
      String(left.id).localeCompare(String(right.id)),
  );
  const payload = {
    generated_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    batch_id: process.env.AI_FILM_JOB_ID || null,
    workspace,
    canvas: canvasName,
    style_ref: libraryStyle.id,
    style_name: libraryStyle.name,
    reference_mode: useReference,
    strict_reference: strictReference,
    user_reference_decision: referenceDecision,
    user_references: userReferences.map((item) => ({ id: item.id, scope: item.scope, file: item.rel })),
    grid: gridKey,
    max_refs: maxSceneRefs,
    image_model: imageModelSpec,
    scope: {
      types: requestedTypes,
      ids: args.ids ? String(args.ids).split(",").map((item) => item.trim()).filter(Boolean) : null,
    },
    summary: {
      total: merged.length,
      generated: merged.filter((task) => task.status === "generated").length,
      exists: merged.filter((task) => task.status === "exists").length,
      dry_run: merged.filter((task) => task.status === "dry-run").length,
      skipped: merged.filter((task) => task.status === "skipped").length,
      failed: merged.filter((task) => task.status === "failed").length,
      timeout: merged.filter((task) => task.status === "timeout").length,
      generating: merged.filter((task) => task.status === "generating").length,
      pending: merged.filter((task) => task.status === "pending").length,
    },
    tasks: merged,
  };
  ensureDir(path.dirname(tasksFile));
  fs.writeFileSync(tasksFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

writeTaskFile();

if (listOnly) {
  console.log(`风格：${libraryStyle.name}（${libraryStyle.id}）`);
  console.log(`共 ${tasks.length} 项，任务清单：${path.relative(project, tasksFile)}`);
  for (const task of tasks) {
    console.log(`\n=== ${task.id}｜${task.name}｜${task.asset_type}｜${task.ratio} ===`);
    console.log(`输出：${task.output}${task.exists ? "（已存在）" : ""}`);
    console.log(task.prompt);
    console.log(`\n【负面词】${task.negative}`);
  }
  console.log("\n下一步：选定图片模型后加 --image-model 生成；先加 --dry-run 验证连接。");
  process.exit(0);
}

const resumeStatuses = new Set(["failed", "timeout", "generating"]);
const pendingAll = tasks.filter((task) => task.status === "pending" || (args.resume && !task.exists && resumeStatuses.has(task.status)));
const pending = pendingAll.slice(0, maxAssets);
const deferred = pendingAll.slice(maxAssets);

// 生成前必须明确“有没有用户参考图”。没给又没显式声明“没有”，
// 直接按纯文生图跑，就是过去角色造型漂移的根源。
if (!listOnly && pending.length > 0 && referenceDecision === null) {
  console.error(
    "还没有确认用户是否提供了参考图。定样图一旦按纯文生图跑，后续所有首帧都会跟着漂。\n" +
      "  --reference \"<人物/场景/道具参考图>\"  用用户给的图作为造型锚点（可多张）\n" +
      "  --no-user-reference                 用户确实没有参考图，允许纯文字定样\n" +
      "历史项目没有 reference_status 字段时，也按这一条处理：先确认，再重跑。\n" +
      "先跟用户确认，再重跑；只查看提示词可加 --list。",
  );
  process.exit(2);
}
console.log(`风格：${libraryStyle.name}（${libraryStyle.id}）`);
console.log(
  `资产任务 ${tasks.length} 项，待生成 ${pendingAll.length} 项，已存在 ${tasks.length - pendingAll.length} 项，单次上限 ${maxAssets}`,
);
if (deferred.length) {
  console.warn(
    `超过单次上限：本次只做 ${pending.map((t) => t.id).join(", ")}；` +
      `顺延 ${deferred.length} 项（${deferred.map((t) => t.id).join(", ")}）。` +
      "需要更多请显式加 --max-assets <N>。",
  );
}
if (!quiet || listOnly) {
  for (const task of tasks) {
    console.log(`- ${task.id} ${task.asset_type} ${task.ratio} ${task.exists ? "已存在" : "待生成"} → ${task.output}`);
  }
}

if (pending.length === 0) {
  console.log("\n全部资产已存在。需要重生成加 --force。");
  process.exit(0);
}

if (!dryRun && !allowPaid) {
  console.log("\n只写了任务清单，未调用任何 API。");
  console.log(`查看提示词：node scripts/gen_assets.mjs --project "${project}" --list`);
  console.log(`验证连接：  node scripts/gen_assets.mjs --project "${project}" --dry-run --image-model "<供应商>/<模型>"`);
  console.log(`真正生成：  node scripts/gen_assets.mjs --project "${project}" --image-model "<供应商>/<模型>" --allow-paid --max-assets 1 --budget-note "资产 N 张"`);
  console.log("单次上限默认 1 张；确认要批量时再显式加 --max-assets <N>。");
  process.exit(0);
}

if (!imageModelSpec) {
  console.error(
    "\n缺少 --image-model。模型必须先由人选定，脚本不替你猜：\n" +
      `  node scripts/plan_channels.mjs --project "${project}"\n` +
      `  node scripts/plan_channels.mjs --project "${project}" --route B --image-model "<供应商>/<图片模型>"`,
  );
  process.exit(1);
}

const client = createCanvasClient({ project });
if (!fs.existsSync(workspace)) ensureDir(workspace);
try {
  assertNoCanvasSplit({ canvas: canvasName, workspace, archived: binding.archived });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
let target;
try {
  target = await client.ensureProject(workspace);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
console.log(`Toonflow 工作区：${workspace}（画布 ${target.canvasId}）`);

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

const nodeTypes = (await client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, canvasTarget))
  .availableNodeTypes || [];
const IMAGE_GEN_TYPE = nodeTypes.find(
  (item) => item.label === "图片生成" || item.type.endsWith("图片生成"),
)?.type;
const IMAGE_TYPE = nodeTypes.find((item) => item.label === "图片" || item.type.endsWith("图片"))?.type;
if (!IMAGE_GEN_TYPE) {
  console.error("当前画布没有“图片生成”节点类型，请先在 Toonflow 插件市场安装。");
  process.exit(1);
}

const existingNodes = await client.call("findCanvasNodes", { limit: 100 }, canvasTarget);
const byLabel = new Map((existingNodes.nodes || []).map((node) => [node.label, node]));

async function ensureNode(type, label, position) {
  const found = byLabel.get(label);
  if (found) return found.id;
  const created = await client.call("addNode", { type, position, label }, canvasTarget);
  const id = created.node?.id;
  byLabel.set(label, { id, label, type, created: true });
  return id;
}

function mimeOf(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  return "image/jpeg";
}

function safeSegment(value) {
  return String(value || "asset").replace(/[\\/:*?"<>|]/g, "_");
}

/**
 * node:setImage 的 path 相对于 Toonflow 工作区，不是项目目录。
 * 项目里的 master 必须先镜像进工作区，否则会 404。
 */
function mirrorMaster(rel) {
  const sourceAbs = path.resolve(project, rel);
  const mirrorRel = [
    "05_assets/references",
    safeSegment(path.basename(path.dirname(rel))),
    safeSegment(path.basename(rel, path.extname(rel))),
    path.basename(rel),
  ].join("/");
  const mirrorAbs = path.resolve(workspace, mirrorRel);
  ensureDir(path.dirname(mirrorAbs));
  if (path.resolve(sourceAbs) !== path.resolve(mirrorAbs)) {
    fs.copyFileSync(sourceAbs, mirrorAbs);
  }
  return { rel: mirrorRel, abs: mirrorAbs };
}

/**
 * 把 master 主视觉作为真实图片节点接入生成节点。
 * 参考图节点只负责“输入一张已存在的图”，生成节点唯一输入端口是 in。
 */
async function syncMasterReferences({ nodeId, label, masters, baseX, baseY }) {
  const incoming = await client
    .call("getCanvasEdges", { nodeIds: [nodeId], direction: "incoming", limit: 200 }, canvasTarget)
    .catch(() => ({ edges: [] }));
  const oldEdgeIds = (incoming.edges || [])
    .filter(
      (edge) =>
        edge.target === nodeId &&
        edge.targetHandle === "in" &&
        edge.sourceHandle === "image",
    )
    .map((edge) => edge.id)
    .filter(Boolean);
  if (oldEdgeIds.length) {
    await client.call("deleteEdges", { edgeIds: oldEdgeIds }, canvasTarget);
  }
  if (!masters.length) return [];

  if (!IMAGE_TYPE) {
    throw new Error("当前画布没有“图片”节点类型，无法连接 master 参考图。");
  }

  const connections = [];
  const records = [];
  for (const [index, master] of masters.entries()) {
    const shared = sharedReferenceLabel(project, master.id, master.rel, "asset");
    const refLabel = shared.label;
    const refNodeId = await ensureNode(IMAGE_TYPE, refLabel, {
      x: Math.max(0, baseX - 420),
      y: baseY + index * 250,
    });
    const mirror = mirrorMaster(master.rel);
    await client.call(
      "nodeTools",
      {
        nodeId: refNodeId,
        name: "node:setImage",
        args: { path: mirror.rel, mimeType: mimeOf(mirror.abs) },
      },
      canvasTarget,
    );
    connections.push({
      source: refNodeId,
      sourceHandle: "image",
      target: nodeId,
      targetHandle: "in",
    });
    records.push({
      id: master.id,
      name: master.name || master.id,
      file: master.rel,
      workspace_file: mirror.rel,
      sha256: shared.sha256,
      shared: true,
      node_id: refNodeId,
      node_label: refLabel,
      created: Boolean(byLabel.get(refLabel)?.created),
    });
  }
  await client.call("connectNodes", { connections }, canvasTarget);
  return records;
}

function resolveModel(list, spec) {
  const result = resolveDeclaredModel(list, spec);
  if (result.error) console.error(result.error);
  return result.model;
}

function pickImageSize(model) {
  const sizes = (model.imageSizes || []).filter(Boolean);
  if (sizes.length === 0) return null;
  const norm = (value) => Number(String(value).replace(/[^\d.]/g, "")) || 0;
  return sizes
    .slice()
    .sort((a, b) => Math.abs(norm(a) - 2) - Math.abs(norm(b) - 2))[0];
}

function pickImageRatio(model, wanted) {
  const problem = ratioSupportProblem(model, wanted);
  if (problem) throw new Error(problem);
  return wanted;
}

async function waitGeneration(nodeId) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const status = await client
      .call("nodeTools", { nodeId, name: "node:getGenerationStatus", args: {} }, canvasTarget)
      .catch(() => null);
    if (!status) continue;
    if (status.status === "succeeded") return { ok: true, status };
    if (status.status === "failed") return { ok: false, status };
  }
  return { ok: false, status: null };
}

/**
 * 宫格图不能直接当场景参考：把每个格子裁成独立图片，
 * 首帧按 scene_id 取对应单格，避免把整张分格排版带进画面。
 */
function cropSceneGrid({ gridFile, locations, cols, rows }) {
  const ffmpeg = findFfmpeg();
  const outDir = path.join(project, "05_assets/locations");
  ensureDir(outDir);
  const cells = [];
  if (locations.length === 1) {
    const out = path.join(outDir, `${locations[0].id}_v01.png`);
    fs.copyFileSync(gridFile, out);
    return [{ id: locations[0].id, name: locations[0].name, file: `05_assets/locations/${locations[0].id}_v01.png` }];
  }
  for (const [index, location] of locations.entries()) {
    if (index >= cols * rows) break;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const out = path.join(outDir, `${location.id}_v01.png`);
    const cellW = `iw/${cols}`;
    const cellH = `ih/${rows}`;
    run(ffmpeg, [
      "-y",
      "-i",
      gridFile,
      "-vf",
      `crop=${cellW}:${cellH}:${col}*${cellW}:${row}*${cellH}`,
      "-frames:v",
      "1",
      out,
    ]);
    cells.push({ id: location.id, name: location.name, file: `05_assets/locations/${location.id}_v01.png` });
  }
  return cells;
}

let modelChoice = null;
let okCount = 0;
let skipCount = 0;
let failCount = 0;
let timeoutCount = 0;
// 并发收集时多个任务会同时落台账/清单；串行化写入，避免读-改-写互相覆盖。
let writeChain = Promise.resolve();
function serializeWrite(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

function reportJob() {
  const id = process.env.AI_FILM_JOB_ID;
  if (!id) return;
  try {
    const all = readJson(tasksFile, {}).tasks;
    const current = Array.isArray(all) ? all : tasks;
    const count = (status) => current.filter((task) => task.status === status).length;
    updateJob(project, id, {
      total: current.length,
      done: count("generated") + count("exists") + count("skipped"),
      failed: count("failed"),
      timeout: count("timeout"),
      anomalies: current
        .filter((task) => ["failed", "timeout"].includes(task.status))
        .slice(0, 20)
        .map((task) => ({ id: task.id, kind: task.status, message: task.error || "" })),
    });
  } catch {}
}

function writeBenchmark() {
  if (!benchmarkEnabled) return;
  const out = path.join(project, "08_records/benchmark-assets.json");
  ensureDir(path.dirname(out));
  const payload = {
    generated_at: new Date().toISOString(),
    batch_id: process.env.AI_FILM_JOB_ID || null,
    count: benchRecords.length,
    summary: { ok: okCount, skipped: skipCount, failed: failCount, timeout: timeoutCount },
    tasks: benchRecords,
  };
  fs.writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`基准记录：${path.relative(project, out)}`);
}

/**
 * 把“已配置好、正在等模型出图”的任务并行起来。
 *
 * 这里只并发等待与落盘：节点创建、参考连线、生成调用仍按顺序完成，
 * 因为同一画布上的参考节点按 label 复用，并发建节点会互相覆盖。
 * `p-limit` 式窗口保证 --concurrency 1 与旧行为完全一致。
 */
async function runWithConcurrency(items, limit, worker) {
  const queue = [...items];
  const active = [];
  const startNext = () => {
    if (!queue.length) return;
    const item = queue.shift();
    const running = Promise.resolve()
      .then(() => worker(item))
      .finally(() => {
        const index = active.indexOf(running);
        if (index >= 0) active.splice(index, 1);
      });
    active.push(running);
  };
  while (queue.length || active.length) {
    while (active.length < limit && queue.length) startNext();
    await Promise.race(active);
  }
}

async function collectGenerated(task, nodeId, modelChoice) {
  const done = await waitGeneration(nodeId);

  if (!done.ok) {
    const reason = done.status ? done.status.error || "未知错误" : `等待 ${timeoutSec}s 未完成`;
    if (!done.status) {
      task.status = "timeout";
      task.error = reason;
      task.timeout_at = new Date().toISOString();
      timeoutCount += 1;
      console.warn(`${task.id}: ${reason}，标记 timeout；先查原任务再重提。`);
      return { ok: false, reason, timeout: true };
    }
    console.warn(`${task.id}: 失败 ${reason}`);
    const propMaster = task.asset_type === "prop" && task.master && fs.existsSync(path.resolve(project, task.master));
    if (propMaster && !BUSY_PATTERN.test(reason)) {
      // 道具板是补充视角；master 已落地时，供应商拦截不应拖垮整批资产。
      task.status = "skipped";
      task.error = reason;
      skipCount += 1;
      console.warn(`${task.id}: 已有道具 master，跳过补充板（${reason}）`);
      return { ok: true, skipped: true };
    }
    task.status = "failed";
    task.error = reason;
    return { ok: false, reason };
  }

  const url = done.status.outputs?.image?.value?.url;
  const source = url ? path.resolve(workspace, url) : null;
  let copied = null;
  if (source && fs.existsSync(source)) {
    copied = source;
  } else {
    const dir = path.join(workspace, "assets", nodeId);
    const candidate = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
          .sort()
          .at(-1)
      : null;
    if (candidate) copied = path.join(dir, candidate);
  }

  if (!copied) {
    console.warn(`${task.id}: 生成成功但找不到图片文件。`);
    task.status = "failed";
    task.error = "生成成功但找不到图片文件";
    return { ok: false, reason: task.error };
  }

  const outAbs = path.resolve(project, task.output);
  ensureDir(path.dirname(outAbs));
  fs.copyFileSync(copied, outAbs);
  task.status = "generated";
  delete task.error;
  delete task.timeout_at;
  task.file = task.output;
  task.provider = modelChoice.providerId;
  task.model_id = modelChoice.modelId;
  task.generated_at = new Date().toISOString();
  task.last_checked_at = task.generated_at;
  okCount += 1;
  if (!quiet) console.log(`${task.id}: 已保存 → ${task.output}`);

  if (task.asset_type === "sceneGrid" && Array.isArray(task.masters) && task.masters.length) {
    try {
      const cells = cropSceneGrid({
        gridFile: outAbs,
        locations: task.masters,
        cols: GRID_PRESETS[task.grid].cols,
        rows: GRID_PRESETS[task.grid].rows,
      });
      task.cropped_cells = cells;
      if (!quiet) console.log(`场景宫格已裁成 ${cells.length} 张单格参考：${cells.map((c) => c.id).join("、")}`);
    } catch (error) {
      console.warn(`场景宫格裁切失败：${error.message}`);
    }
  }

  await reclaimAssetWorkNode(task, nodeId);
  // 每完成一张就落台账：中断时已付费成功的资产不会被误判为“待生成”。
  await serializeWrite(() => {
    writeTaskFile();
    syncManifest();
  });
  return { ok: true };
}

const jobs = [];
for (const [index, task] of pending.entries()) {
  const label = `资产 · ${task.id} · ${task.asset_type}`;
  const position = { x: 120 + (index % 3) * 620, y: 80 + Math.floor(index / 3) * 520 };
  let nodeId = await ensureNode(
    IMAGE_GEN_TYPE,
    label,
    position,
  );

  if (!modelChoice) {
    const cfg = await client.call(
      "nodeTools",
      { nodeId, name: "node:getConfig", args: {} },
      canvasTarget,
    );
    const models = cfg.models || [];
    modelChoice = resolveModel(models, imageModelSpec);
    if (!modelChoice) {
      console.error(
        `--image-model "${imageModelSpec}" 不在当前可用图片模型里。\n` +
          `可用：${models.map((item) => `${item.providerId}/${item.modelId}`).join("\n  ")}`,
      );
      process.exit(1);
    }
    const modes = modelChoice.mode || [];
    if (
      !modes.includes("text") &&
      !modes.includes("singleImage") &&
      !supportsMultiReference(modelChoice)
    ) {
      console.error(`${modelChoice.modelId} 不支持文生图或参考图，无法生成资产定样图。`);
      process.exit(1);
    }
    if (!quiet) console.log(`图片模型：${modelChoice.providerId} · ${modelChoice.modelId}`);
  }

  // 生成节点会把通道绑定在节点内部：复用节点时只改 config，请求仍可能走旧模型
  // （表现为换了模型却返回旧模型的拦截文案）。模型不一致时删掉重建。
  const nodeConfig = await client.call(
    "nodeTools",
    { nodeId, name: "node:getConfig", args: {} },
    canvasTarget,
  ).catch(() => null);
  const bound = nodeConfig?.config || {};
  if (
    modelOverride ||
    (bound.providerId && bound.providerId !== modelChoice.providerId) ||
    (bound.modelId && bound.modelId !== modelChoice.modelId)
  ) {
    await client.call("deleteNodes", { nodeIds: [nodeId] }, canvasTarget);
    const created = await client.call(
      "addNode",
      { type: IMAGE_GEN_TYPE, position, label },
      canvasTarget,
    );
    nodeId = created.node?.id;
    byLabel.set(label, { id: nodeId, label, type: IMAGE_GEN_TYPE, created: true });
    console.log(`${task.id}: 检测到节点绑定旧模型，已重建生成节点`);
  }

  const masters = task.masters || (task.master ? [{ id: task.id, name: task.name, rel: task.master }] : []);
  const usableMasters =
    useReference && task.asset_type !== "master"
      ? masters.filter((item) => fs.existsSync(path.resolve(project, item.rel)))
      : [];
  // 用户参考图优先于自动派生：master 任务没有 master 可接，只有用户图能定造型。
  // 宫格/海报的 task.id 是 GRID_x / POSTER，用户按场景或角色 ID 给的图
  // 也要能匹配上，否则多场景宫格会漏掉局部参考。
  const refScopeIds = [
    task.id,
    ...(task.masters || []).map((item) => item.id),
    ...(task.master ? [task.id] : []),
  ].filter(Boolean);
  const usableUserRefs = userReferences.filter(
    (item) => item.scope === "all" || refScopeIds.includes(item.scope),
  );
  const allReferences = [...usableUserRefs, ...usableMasters];
  const modes = modelChoice.mode || [];
  const requiredMode =
    allReferences.length > 1
        ? supportsMultiReference(modelChoice)
          ? "multiReference"
          : null
      : allReferences.length === 1
        ? modes.includes("singleImage")
          ? "singleImage"
          : supportsMultiReference(modelChoice)
            ? "multiReference"
            : null
        : null;
  if (allReferences.length > 0 && !requiredMode) {
    console.error(
      `${modelChoice.modelId} 不支持 ${allReferences.length > 1 ? "多参考图（multiReference）" : "参考图输入"}，无法带 ${allReferences.length} 张参考生成 ${task.id}。\n` +
        "换支持 multiReference 的模型，或加 --no-reference 明确放弃参考。",
    );
    process.exit(1);
  }

  const size = pickImageSize(modelChoice);
  await client.call(
    "nodeTools",
    {
      nodeId,
      name: "node:setConfig",
      args: {
        providerId: modelChoice.providerId,
        modelId: modelChoice.modelId,
        ...(size ? { size } : {}),
        ratio: pickImageRatio(modelChoice, task.ratio),
      },
    },
    canvasTarget,
  );

  let referenceRecords = [];
  if (allReferences.length > 0) {
    try {
      referenceRecords = await syncMasterReferences({
        nodeId,
        label,
        masters: allReferences,
        baseX: 120 + (index % 3) * 620,
        baseY: 80 + Math.floor(index / 3) * 520,
      });
      console.log(
        `${task.id}: 已连接 ${referenceRecords.length} 张参考：${referenceRecords
          .map((item) => item.id)
          .join("、")}`,
      );
    } catch (error) {
      console.error(`${task.id}: 参考图连接失败：${error.message}`);
      task.status = "failed";
      failCount += 1;
      await reclaimAssetWorkNode(task, nodeId);
      continue;
    }
  }
  task.references = referenceRecords;
  task.user_references = usableUserRefs.map((item) => item.rel);
  task.anchored = referenceRecords.length > 0;

  // 用户参考图必须逐张写明约束，模型才不会把它当风格图或构图参考。
  const userRefBlock = usableUserRefs.length
    ? `【用户参考图】\n${usableUserRefs
        .map(
          (item, refIndex) =>
            `参考图 ${refIndex + 1}（${item.name}）：${
              task.asset_type === "prop"
                ? "提取外形、材质、颜色、磨损状态，以及道具本体的印刷内容（文字、编号、刻度、标签）；印刷内容属于道具外观，必须逐字保留，不要当排版噪点删除。不复制原图背景、拍摄构图、说明性排版、尺寸标注和水印。"
                : `只提取${task.asset_type === "location" ? "空间布局、材质与光源方向" : "脸型、发型、体型、肤色与服装结构"}；不要复制原图背景、构图、文字和水印。`
            }`,
        )
        .join("\n")}`
    : "";
  const fullPrompt = [task.prompt, userRefBlock, task.negative ? `【避免】${task.negative}` : ""]
    .filter(Boolean)
    .join("\n\n");
  await client.call(
    "nodeTools",
    { nodeId, name: "node:setPrompt", args: { prompt: fullPrompt } },
    canvasTarget,
  );

  if (dryRun) {
    console.log(`${task.id}: 配置完成（dry-run，未发起生成）`);
    task.status = "dry-run";
    await reclaimAssetWorkNode(task, nodeId);
    continue;
  }

  if (!quiet) console.log(`${task.id}: 生成 ${task.asset_type}（${task.ratio}）…`);
  jobs.push({ task, nodeId, modelChoice });
}

await runWithConcurrency(jobs, concurrency, async ({ task, nodeId, modelChoice }) => {
  const bench = benchmarkEnabled
    ? { id: task.id, type: task.asset_type, status: null, submit_ms: 0, wait_ms: 0, total_ms: 0, bytes: null }
    : null;
  if (args.resume) {
    const current = await client
      .call("nodeTools", { nodeId, name: "node:getGenerationStatus", args: {} }, canvasTarget)
      .catch(() => null);
    if (current && ["succeeded", "running", "generating"].includes(current.status)) {
      const started = Date.now();
      const result = await collectGenerated(task, nodeId, modelChoice);
      if (bench) {
        bench.status = task.status;
        bench.wait_ms = Date.now() - started;
        bench.total_ms = bench.wait_ms;
      }
      await serializeWrite(() => { writeTaskFile(); reportJob(); });
      if (result.ok || result.timeout) {
        if (bench && task.file && fs.existsSync(path.resolve(project, task.file))) bench.bytes = fs.statSync(path.resolve(project, task.file)).size;
        if (bench) benchRecords.push(bench);
        return;
      }
      // 原任务已成功但本地文件缺失时，先把问题留在台账里；不要用重新生成掩盖拷贝失败。
      if (current.status === "succeeded") {
        failCount += 1;
        await serializeWrite(() => { writeTaskFile(); reportJob(); });
        if (bench) benchRecords.push(bench);
        return;
      }
    }
  }
  // 节点仍在上一次生成时，Toonflow 会瞬时拒绝“切换/刷新节点”。
  // 这类错误不扣费也不产生结果，等节点空闲后重发即可。
  for (let attempt = 0; ; attempt += 1) {
    const submittedAt = Date.now();
    if (!quiet) console.log(`${task.id}: 发起生成 ${task.asset_type}（${task.ratio}）${attempt ? `（第 ${attempt + 1} 次）` : ""}…`);
    await cancelInterruptedTask(client, canvasTarget, nodeId, task.id);
    await client.call("nodeTools", { nodeId, name: "node:generateImage", args: {} }, canvasTarget);
    const acceptedAt = Date.now();
    task.status = "generating";
    task.attempt = Number(task.attempt || 0) + 1;
    task.last_checked_at = new Date().toISOString();
    await serializeWrite(writeTaskFile);
    const result = await collectGenerated(task, nodeId, modelChoice);
    const finishedAt = Date.now();
    if (bench) {
      bench.status = task.status;
      bench.submit_ms = acceptedAt - submittedAt;
      bench.wait_ms = finishedAt - acceptedAt;
      bench.total_ms = finishedAt - submittedAt;
      if (task.file && fs.existsSync(path.resolve(project, task.file))) bench.bytes = fs.statSync(path.resolve(project, task.file)).size;
    }
    const finalFailure = !result.ok && !result.timeout && (attempt >= 2 || !BUSY_PATTERN.test(result.reason || ""));
    if (finalFailure) failCount += 1;
    if (finalFailure) await reclaimAssetWorkNode(task, nodeId);
    await serializeWrite(() => { writeTaskFile(); reportJob(); });
    if (result.ok || result.timeout || finalFailure) {
      if (bench) benchRecords.push(bench);
      return;
    }
    if (!quiet) console.log(`${task.id}: 节点忙，等待 ${attempt + 1}/2 次重试…`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
});

async function reclaimAssetWorkNode(task, nodeId) {
  const result = await reclaimTemporaryWorkNode({
    client,
    canvasTarget,
    nodeId,
    label: `资产 · ${task.id} · ${task.asset_type}`,
    keep: args["keep-nodes"],
  });
  task.work_node_reclaimed = result.deleted;
  if (result.deleted) byLabel.delete(`资产 · ${task.id} · ${task.asset_type}`);
  else if (result.reason === "error") console.warn(`${task.id}: 临时工位回收失败：${result.error}`);
}

if (dryRun) {
  console.log("\ndry-run 完成：节点与提示词已配置，未调用生成 API。");
} else {
  console.log(`\n生成完成：成功 ${okCount}，跳过 ${skipCount}，失败 ${failCount}，超时 ${timeoutCount}。`);
}

writeTaskFile();
reportJob();
writeBenchmark();

// 失败不能以 0 退出：调用方会误以为资产已就绪，继续首帧或视频阶段。
// dry-run 里的参考连接失败同样算失败，否则“配置通过”是假象。
if (failCount > 0 || timeoutCount > 0) {
  console.error(`资产生成有 ${failCount} 项失败、${timeoutCount} 项超时，见 05_assets/asset-tasks.json 的 status 字段。`);
  process.exitCode = 3;
}

if (allowPaid && args["budget-note"]) {
  const updated = {
    ...config,
    budget: { ...(config.budget || {}), note: String(args["budget-note"]) },
  };
  fs.writeFileSync(projectFile, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
}

/** 把已生成并存在的资产写回 asset-manifest.json，保留人工已有条目。 */
function syncManifest() {
  const manifest = readJson(manifestFile, { characters: [], locations: [], props: [] });
  for (const key of ["characters", "locations", "props"]) {
    if (!Array.isArray(manifest[key])) manifest[key] = [];
  }
  const matches = (item, id, aliases) =>
    [item?.id, item?.name, item?.character_id, item?.location_id, item?.prop_id]
      .filter(Boolean)
      .some((value) => value === id || aliases.includes(value));
  const upsert = (list, id, aliases, patch) => {
    const index = list.findIndex((item) => matches(item, id, aliases));
    if (index >= 0) {
      const current = list[index];
      const merged = [...new Set([...(current.aliases || []), current.name, ...aliases])].filter(
        (value) => value && value !== id,
      );
      list[index] = { ...current, id, ...patch, ...(merged.length ? { aliases: merged } : {}) };
      // 旧清单可能同时存在“中文名条目”和“新 ID 条目”，合并成一个，
      // 否则首帧解析会优先命中没有 master 的旧条目。
      const names = new Set([id, ...aliases, current.name].filter(Boolean));
      const duplicates = list
        .map((item, i) => ({ item, i }))
        .filter(({ item, i }) => i !== index && item?.name && names.has(item.name))
        .map(({ i }) => i)
        .sort((a, b) => b - a);
      for (const i of duplicates) list.splice(i, 1);
    } else {
      list.push({ id, ...(aliases.length ? { aliases } : {}), ...patch });
    }
  };
  for (const task of tasks) {
    if (!task.file || !fs.existsSync(path.resolve(project, task.file))) continue;
    if (task.asset_type === "character") {
      upsert(manifest.characters, task.id, task.aliases || [], {
        name: task.name,
        sheet: task.file,
        ...(task.board ? { board: task.board } : {}),
        ...(fs.existsSync(path.resolve(project, `05_assets/characters/${task.id}_master_v01.png`))
          ? { master: `05_assets/characters/${task.id}_master_v01.png` }
          : {}),
      });
    } else if (task.asset_type === "prop") {
      upsert(manifest.props, task.id, task.aliases || [], {
        name: task.name,
        sheet: task.file,
        ...(fs.existsSync(path.resolve(project, `05_assets/props/${task.id}_master_v01.png`))
          ? { master: `05_assets/props/${task.id}_master_v01.png` }
          : {}),
      });
    } else if (task.asset_type === "master" && task.subject_type === "character") {
      upsert(manifest.characters, task.id, [], { name: task.name, master: task.file });
    } else if (task.asset_type === "master" && task.subject_type === "prop") {
      upsert(manifest.props, task.id, [], { name: task.name, master: task.file });
    } else if (task.asset_type === "master" && task.subject_type === "location") {
      upsert(manifest.locations, task.id, [], { name: task.name, master: task.file });
    } else if (task.asset_type === "sceneGrid") {
      for (const master of task.masters || []) {
        const cell = (task.cropped_cells || []).find((item) => item.id === master.id);
        const masterFile = `05_assets/locations/${master.id}_master_v01.png`;
        upsert(manifest.locations, master.id, [], {
          name: master.name,
          grid: task.file,
          cells: task.cells,
          ...(cell ? { image: cell.file } : {}),
          ...(fs.existsSync(path.resolve(project, masterFile)) ? { master: masterFile } : {}),
        });
      }
    } else if (task.asset_type === "poster") {
      manifest.poster = task.file;
    }
  }
  ensureDir(path.dirname(manifestFile));
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  if (!quiet) console.log(`资产清单已更新：${path.relative(project, manifestFile)}`);
}
