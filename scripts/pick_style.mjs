#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  GRID_PRESETS,
  STYLE_TYPES,
  TYPE_LABEL,
  composeNegative,
  composePositive,
  findStyle,
  loadStyles,
  searchStyles,
  toBibleStyle,
} from "./lib/style-library.mjs";
import {
  confirmStyle,
  styleCandidates,
  styleGateProblems,
} from "./lib/style-gate.mjs";

const args = parseArgs(process.argv.slice(2));

function usage() {
  console.error(`用法：node scripts/pick_style.mjs <命令> [选项]

  --list                     列出全部 127 种风格（序号 / ID / 名称 / 分类 / 摘要）
  --search <关键词>          按名称、别名、分类、摘要模糊搜索
  --show <风格ID或名称>      看一条完整风格（含合成后的提示词）
  --type <类型>              scene | character | characterFourPanel | characterThreeView | characterHeadshot | prop | sceneGrid | poster | characterMaster | propMaster
  --prompt                   连同 --show，打印该类型合成后的正向提示词
  --negative                 连同 --show，打印该类型拼接后的负面提示词
  --reference                连同 --prompt，追加「参考图职责」与转绘交付要求
  --grid <2x2|3x2|3x3>       场景多宫格版式（默认 2x2）
  --extra "<补充要求>"       角色/道具/宫格作为事实块追加；场景/海报作为画面要求
  --apply <项目目录>         把选中的风格写进 <项目>/03_direction/visual-bible.json
  --project <项目目录>       不选风格时输出 3 条导演风格候选卡
  --from-user                与 --apply 同用：证明风格是用户选的（缺它拒绝写 user 记录）
  --assume                   用户明确说“你定”后采用第 1 条候选并记录
  --note <说明>              记录选择理由或复审说明
  --check                    只检查风格确认记录与视觉圣经是否一致
  --force                    允许覆盖 visual-bible.json 已有的 style 段

示例：
  node scripts/pick_style.mjs --search 悬疑
  node scripts/pick_style.mjs --show realistic-suspense-cool --type scene --prompt
  node scripts/pick_style.mjs --show realistic-suspense-cool --type character --reference --prompt
  node scripts/pick_style.mjs --show black-white-ink --apply "outputs/20261112-取件码" --from-user
  node scripts/pick_style.mjs --project "outputs/20261112-取件码" --assume`);
}

if (args.help) {
  usage();
  process.exit(0);
}

const list = loadStyles();

if (args.check) {
  const project = path.resolve(String(args.project || args.apply || ""));
  const problems = styleGateProblems(project);
  if (problems.length) {
    console.error(problems.map((item) => `- ${item}`).join("\n"));
    process.exit(2);
  }
  console.log("导演风格已确认，视觉圣经与确认记录一致。");
  process.exit(0);
}

if (args.project && !args.show && !args.list && !args.search) {
  const project = path.resolve(String(args.project));
  const candidates = styleCandidates(project);
  if (args.assume) {
    const { record } = confirmStyle(project, candidates[0], {
      source: "assumed",
      note: args.note || "用户明确授权由 Agent 决定导演风格",
    });
    console.log(`已采用候选 1：${record.style_name}（${record.style_ref}）`);
    console.log(`确认记录：${path.join(project, "03_direction/style-choice.json")}`);
    process.exit(0);
  }
  console.log("=== 导演风格选择（独立阻塞闸门） ===");
  console.log("请选择 1–3；也可以指定其他风格 ID，或明确说“你定”。\n");
  console.log("候选按剧本的题材/受众/画风匹配排序；换方向用 --search <关键词>（如 卡通 / 悬疑 / 水墨）。\n");
  candidates.forEach((entry, index) => {
    console.log(`${index + 1}. ${entry.name}（${entry.id}）`);
    console.log(`   ${entry.category}｜${entry.summary}`);
    console.log(`   镜头：${entry.camera}`);
    console.log(`   光线/色彩：${entry.lighting}｜${entry.palette}\n`);
  });
  console.log("确认后执行：");
  console.log(`  node scripts/pick_style.mjs --project "${project}" --show <风格ID> --apply "${project}"`);
  console.log(`用户明确说“你定”时：node scripts/pick_style.mjs --project "${project}" --assume`);
  process.exit(2);
}

function short(text, size) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > size ? `${value.slice(0, size)}…` : value;
}

function printTable(rows) {
  for (const item of rows) {
    console.log(
      `${String(item.index).padStart(3, " ")}  ${item.id}\n     ${item.name}｜${item.category}\n     ${short(item.summary, 60)}`,
    );
  }
  console.log(`\n共 ${rows.length} 条。看详情：--show <风格ID>；按类型看提示词：--show <ID> --type prop --prompt`);
}

if (args.list) {
  printTable(list);
  process.exit(0);
}

if (args.search) {
  const rows = searchStyles(String(args.search), Number(args.limit || 20));
  if (rows.length === 0) {
    console.error(`没有匹配 "${args.search}" 的风格。试试 --list 看全部，或换更短的关键词。`);
    process.exit(1);
  }
  printTable(rows);
  process.exit(0);
}

if (args.show) {
  const entry = findStyle(String(args.show));
  if (!entry) {
    console.error(
      `找不到风格 "${args.show}"。用 --search <关键词> 或 --list 查；ID 要精确匹配。`,
    );
    process.exit(1);
  }
  const type = String(args.type || "scene");
  if (!STYLE_TYPES.includes(type)) {
    console.error(`--type 只能是 ${STYLE_TYPES.join(" / ")}`);
    process.exit(1);
  }
  const grid = String(args.grid || "2x2");
  if (!GRID_PRESETS[grid]) {
    console.error(`--grid 只能是 ${Object.keys(GRID_PRESETS).join(" / ")}`);
    process.exit(1);
  }

  console.log(`# ${entry.name}（${entry.id}）`);
  console.log(`分类：${entry.category}`);
  if (entry.alias) console.log(`别名：${entry.alias}`);
  console.log(`摘要：${entry.summary}\n`);
  console.log(`核心提示词：${entry.promptCore}`);
  console.log(`镜头与焦段：${entry.camera}`);
  console.log(`光线：${entry.lighting}`);
  console.log(`色彩：${entry.palette}`);
  console.log(`材质与颗粒：${entry.texture}`);
  console.log(`角色处理：${entry.character}`);
  console.log(`运动：${entry.motion}`);
  console.log(`一致性锚点：${entry.anchors}`);
  console.log(`负面提示词：${entry.negative}\n`);

  if (args.prompt) {
    console.log(`=== ${TYPE_LABEL[type]} 正向提示词 ===`);
    console.log(
      composePositive(entry, type, String(args.extra || ""), {
        reference: Boolean(args.reference),
        grid,
      }),
    );
    console.log("");
  }
  if (args.negative) {
    console.log(`=== ${TYPE_LABEL[type]} 负面提示词 ===`);
    console.log(composeNegative(entry, type, { reference: Boolean(args.reference) }));
    console.log("");
  }
  if (args.apply) {
    const project = path.resolve(String(args.apply));
    const bibleFile = path.join(project, "03_direction/visual-bible.json");
    if (!fs.existsSync(path.dirname(bibleFile))) {
      console.error(`不是有效项目目录（缺 03_direction）：${project}`);
      process.exit(1);
    }
    const current = fs.existsSync(bibleFile)
      ? JSON.parse(fs.readFileSync(bibleFile, "utf8").replace(/^\uFEFF/, ""))
      : {};
    if (current.style?.style_ref && !args.force && current.style.style_ref !== entry.id) {
      console.error(
        `visual-bible.json 已锁定风格 ${current.style.style_ref}（${current.style.style_name || ""}）。\n` +
          `换风格会推翻已生成的首帧与视频，确认后加 --force。`,
      );
      process.exit(1);
    }
    // 风格和时长一样是创作项：Agent 自选不能记成“用户选择”。
    // 没有 --from-user 就拒绝写 user 记录，逼回“先给候选、再让用户选”。
    const assumed = args.assume === true;
    const fromUser = args["from-user"] === true || args["user-chose"] === true;
    if (!fromUser && !assumed) {
      console.error(
        "风格确认必须来自用户，不能由 Agent 代为决定：\n" +
          `  1. 先出 3 条候选：node scripts/pick_style.mjs --project "${project}"\n` +
          "  2. 用户选定后加 --from-user（建议再带 --note 记下用户原话）；\n" +
          "  3. 只有用户明确说“你定”才加 --assume，记录为 Agent 决定。\n" +
          "禁止把 Agent 自选写成“用户在导演风格候选中选择”。",
      );
      process.exit(1);
    }
    confirmStyle(
      project,
      entry,
      assumed
        ? {
            source: "assumed",
            note: args.note || "用户明确授权由 Agent 决定导演风格",
          }
        : {
            source: "user",
            note: args.note || "用户在导演风格候选中选择",
          },
    );
    console.log(`已写入 ${bibleFile}`);
    console.log(`确认记录：${path.join(project, "03_direction/style-choice.json")}`);
    console.log(`风格：${entry.name}（${entry.id}）`);
    console.log("换风格后必须重跑 plan_shot_prompts.mjs 复审分镜；后续资产与视频继承新风格。");
  }
  process.exit(0);
}

usage();
process.exit(1);
