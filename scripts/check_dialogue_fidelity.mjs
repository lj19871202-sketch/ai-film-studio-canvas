#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { readTextFile } from "./lib/utf8.mjs";
import { channelConfirmed } from "./lib/channel-gate.mjs";

/**
 * 台词保真闸门：按素材类型检查台词是否被改写。
 *
 * novel      小说原文：引号内对白逐字保留，新增台词必须显式标 original
 * script     剧本：只拆镜头，台词一字不改
 * storyboard 分镜：按原表转录，台词一字不改
 * auto       无源文/自由创作，不检查
 *
 * 只读，不生成、不计费。
 */

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/check_dialogue_fidelity.mjs --project <项目目录> [选项]

按 project.json 的 input_mode 检查 script.json 台词是否被改写：
  novel       引号内对白逐字保留；新增台词须标 "original": true
  script      台词一字不改，缺句只提示
  storyboard  按原分镜表转录，缺句只提示

  --source <文件>   覆盖 project.source
  --strict          新增台词也判失败（剧本/分镜默认严格）
  --draft           渠道未确认时只做草稿检查；定稿前必须去掉

退出码：0 通过，1 输入错误，2 存在改写、未登记的新增台词或渠道未确认。`);
  process.exit(0);
}
const project = path.resolve(String(args.project || ""));
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/check_dialogue_fidelity.mjs --project <项目目录> [--source <原文件>] [--strict] [--draft]

按 project.json 的 input_mode 检查 script.json 台词是否被改写：
  novel       引号内对白逐字保留；新增台词须标 "original": true
  script      台词一字不改，缺句只提示
  storyboard  按原分镜表转录，缺句只提示

  --source <文件>   覆盖 project.source
  --strict          新增台词也判失败（剧本/分镜默认严格）
  --draft           渠道未确认时只做草稿检查；定稿前必须去掉

退出码：0 通过，1 输入错误，2 存在改写、未登记的新增台词或渠道未确认。`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const config = readJson(path.join(project, "00_producer/project.json"), null);
if (!config) {
  console.error("找不到 00_producer/project.json，先跑 new_project.mjs。");
  process.exit(1);
}
const channelStatus = channelConfirmed(config) ? "confirmed" : "pending";
if (!channelConfirmed(config) && !args.draft) {
  console.error(
    `渠道未确认（channel_status=${channelStatus}）：先跑 plan_channels.mjs 选定路线与模型；只做草稿检查加 --draft。`,
  );
  process.exit(2);
}
const script = readJson(path.join(project, "02_script/script.json"), { lines: [] });
const lines = Array.isArray(script) ? script : script.lines || [];
if (!Array.isArray(lines) || lines.length === 0) {
  console.error("script.json 没有台词，先写剧本再跑本检查。");
  process.exit(1);
}

const inputMode = String(config.input_mode || "auto");
const sourceFile = args.source
  ? path.resolve(String(args.source))
  : config.source
    ? path.resolve(String(config.source))
    : null;
if (inputMode === "auto") {
  console.log("input_mode=auto：自由创作，不做台词保真检查。");
  process.exit(0);
}
if (!sourceFile || !fs.existsSync(sourceFile)) {
  console.error(
    `input_mode=${inputMode} 但没有可读的源文：${sourceFile || "未设置"}。用 --source 指定，或把 input_mode 改成 auto。`,
  );
  process.exit(1);
}

const sourceRead = readTextFile(sourceFile);
if (sourceRead.warn) console.warn(`${sourceFile}：${sourceRead.warn}`);
else if (sourceRead.encoding !== "utf-8") {
  console.log(`源文按 ${sourceRead.encoding} 读取（原文件编码不是 UTF-8，内容未改动）`);
}
const sourceText = sourceRead.text.replace(/\r\n?/g, "\n");

function normalize(text) {
  return String(text || "")
    .replace(/[“”「」『』"]/g, "")
    // Markdown 排版标记不是台词内容：`愿望——**变身**。` 与 `愿望——变身。`
    // 必须视为同一句，否则剧本里正常加的粗体会被误判成改写。
    .replace(/\*\*/g, "")
    .replace(/[…]+/g, "…")
    .replace(/[，,]/g, "，")
    .replace(/[。\.]/g, "。")
    .replace(/[！!]/g, "！")
    .replace(/[？?]/g, "？")
    .replace(/[：:]/g, "：")
    .replace(/\s+/g, "")
    .trim();
}

function collectQuotedDialogue(text) {
  const found = new Set();
  const patterns = [
    /“([^”]{1,200})”/g,
    /「([^」]{1,200})」/g,
    /『([^』]{1,200})』/g,
    /"([^"\n]{1,200})"/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = normalize(match[1]);
      if (value) found.add(value);
    }
  }
  return found;
}

// 剧本格式“角色：台词”也算原文台词；只取冒号后的整行，避免把动作行收进来。
function collectScriptDialogue(text) {
  const found = collectQuotedDialogue(text);
  for (const line of text.split("\n")) {
    const match = line.match(/^\s*[^\s：:]{1,12}[（(]?[^：:]{0,30}[）)]?\s*[：:]\s*(.+)$/);
    if (!match) continue;
    const value = normalize(match[1]);
    if (value && value.length <= 200 && !/^[△【\[]/.test(value)) found.add(value);
  }
  return found;
}

const external = readJson(path.join(project, "02_script/original-dialogue.json"), null);
let sourceLines;
if (external && Array.isArray(external.lines)) {
  sourceLines = new Set(external.lines.map((item) => normalize(item.text || item)).filter(Boolean));
} else if (inputMode === "novel") {
  sourceLines = collectQuotedDialogue(sourceText);
} else {
  sourceLines = collectScriptDialogue(sourceText);
}

const strict = Boolean(args.strict) || inputMode === "script" || inputMode === "storyboard";
const errors = [];
const warnings = [];
let matched = 0;
let original = 0;
let rewritten = 0;

if (sourceLines.size === 0) {
  console.error(
    "源文里没有识别到台词。剧本/分镜请用“角色：台词”格式，或提供 02_script/original-dialogue.json（{lines:[{text}]}）。",
  );
  process.exit(1);
}

for (const line of lines) {
  const id = line.line_id || "(未编号)";
  const text = normalize(line.text);
  if (!text) continue;
  if (line.original === true || line.source_text === null) {
    original += 1;
    if (strict) errors.push(`${id}：新增台词（未标 original 或输入类型要求逐字保留）：${line.text}`);
    else warnings.push(`${id}：新增台词，已按 original 登记：${line.text}`);
    continue;
  }
  const declared = line.source_text ? normalize(line.source_text) : null;
  if (declared) {
    if (sourceLines.has(declared) || sourceText.includes(String(line.source_text))) {
      // 长台词可以按镜头拆开配音；必须登记原句，且拆出的各段仍能在
      // 这句原文里逐字找到，不能用“有 source_text”绕过改写检查。
      if (text && text !== declared && !declared.includes(text)) {
        rewritten += 1;
        errors.push(`${id}：台词不是 source_text 的连续原文片段：${line.text}`);
        continue;
      }
      matched += 1;
      continue;
    }
    rewritten += 1;
    errors.push(`${id}：source_text 在源文中找不到：${line.source_text}`);
    continue;
  }
  if (sourceLines.has(text)) {
    matched += 1;
    continue;
  }
  rewritten += 1;
  errors.push(
    `${id}：台词在源文中找不到逐字匹配，疑似改写。原文请写进 source_text，新增请标 "original": true。\n    当前：${line.text}`,
  );
}

const coverage = sourceLines.size ? matched / sourceLines.size : 0;
if (inputMode !== "novel" && coverage < 0.8) {
  warnings.push(
    `只覆盖了源文 ${(coverage * 100).toFixed(0)}% 的台词（${matched}/${sourceLines.size}）；若本集只改一部分章节，可忽略`,
  );
}

const report = {
  project: path.basename(project),
  input_mode: inputMode,
  source: path.relative(project, sourceFile).replaceAll("\\", "/"),
  checked_at: new Date().toISOString(),
  strict,
  source_dialogue_count: sourceLines.size,
  script_line_count: lines.length,
  matched,
  original,
  rewritten,
  errors,
  warnings,
};
const outFile = path.join(project, "02_script/dialogue-fidelity.json");
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(`素材类型：${inputMode}｜源文台词 ${sourceLines.size} 句｜剧本 ${lines.length} 句`);
console.log(`逐字命中 ${matched} 句，新增 ${original} 句，疑似改写 ${rewritten} 句`);
if (warnings.length) {
  console.log(`\n提示 ${warnings.length} 条：`);
  for (const item of warnings) console.log(`  - ${item}`);
}
if (errors.length) {
  console.log(`\n冲突 ${errors.length} 条：`);
  for (const item of errors) console.log(`  - ${item}`);
  console.log(`\n报告：${outFile}`);
  process.exit(2);
}
console.log(`\n结果：通过。报告：${outFile}`);
