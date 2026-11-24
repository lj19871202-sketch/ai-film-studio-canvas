#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  detectProjectProfile,
  requiresSeriesStructure,
} from "./lib/auto-profile.mjs";

/**
 * 故事骨架闸门：只读 01_story/structure.json，检查连载短剧的回合、
 * 卡点、知情边界、证据预埋、胜利代价与逻辑补丁。
 *
 * 它不写剧本、不生图、不计费。结构没问题才进入分集剧本和分镜。
 */

const STATES = new Set(["unknown", "suspect", "misled", "confirm"]);
const PAYWALL_TYPES = new Set([
  "identity-drop",
  "irreversible-choice",
  "evidence-reveal",
  "emotional-cut",
  "contrast-line",
]);
const EVIDENCE_SOURCE_TYPES = new Set(["planted", "discovered", "provided"]);
const EVIDENCE_STATUSES = new Set(["planted", "used", "destroyed", "recovered"]);

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/plan_structure.mjs [--project <项目目录> | --file <structure.json>] [选项]

故事骨架闸门：只读结构文件，检查回合、卡点、知情边界、证据预埋、
胜利代价与逻辑补丁。不写剧本、不生图、不计费。

  --project <目录>      项目目录（读 01_story/structure.json）
  --file <路径>         直接指定结构文件
  --storyboard <路径>   连分镜一起校验
  --require             硬闸门：不通过则以退出码 2 结束
  --strict              警告也算失败
  --no-write            不写报告文件`);
  process.exit(0);
}
for (const flag of ["project", "file", "storyboard"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const hasProject = Boolean(args.project);
const hasFile = Boolean(args.file);
if (!hasProject && !hasFile) {
  console.error(`用法：
  node scripts/plan_structure.mjs --project <项目目录> [--storyboard <相对路径>]
  node scripts/plan_structure.mjs --file <structure.json> [--no-write]

只读故事骨架，检查：
  - 3–5 集一个回合，回合连续覆盖全剧
  - 大卡点钉在具体集数，且落在回合尾、下一集有兑现
  - 后半程使用的证据，前半程已经露过脸
  - 观众/主角/对手各在第几集知道什么，不在已知后重复揭示
  - 连续超过 8 集没有一次可见胜利
  - 每次胜利都付出下一阶段的代价
  - 关键逻辑洞在揭示前有补丁

默认读取 <项目>/01_story/structure.json，报告写到 <项目>/01_story/。
structure.json 的 enabled 为 false 时视为未启用，退出码 0。
--require  未启用或缺少 structure.json 时退出码 2
--strict   把提示也当作失败
--no-write 只校验，不写报告

退出码：0 通过，1 输入错误，2 结构冲突。`);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    console.error(`读取失败 ${file}：${error.message}`);
    process.exit(1);
  }
}

const project = hasProject ? path.resolve(String(args.project)) : null;
const structureFile = hasFile
  ? path.resolve(String(args.file))
  : path.join(project, "01_story/structure.json");

// 片型自动识别：单支/品牌/口播片不要求连载回合表。之前靠 Agent 自己
// 判断“要不要跳过结构闸门”，结果是同一套闸门时紧时松；现在由项目和
// 骨架内容决定，`--require` 也不会把单支片误判成结构缺失。
const autoProfile = project ? detectProjectProfile(project) : null;
const seriesRequired = autoProfile ? requiresSeriesStructure(autoProfile.profile) : true;

/**
 * 非系列片免检时也落一份报告：下游 creation-gates 只认
 * structure-check.json 的 passed=true；没有报告会被当成“没跑过”。
 */
function writeNotApplicableReport(message) {
  if (args["no-write"] || !project || !autoProfile) return;
  fs.mkdirSync(path.join(project, "01_story"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "01_story/structure-check.json"),
    `${JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        profile: autoProfile.profile,
        profile_basis: autoProfile.basis,
        required: false,
        applicable: false,
        passed: true,
        errors: [],
        warnings: [message],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

if (!fs.existsSync(structureFile)) {
  if (project && !seriesRequired) {
    const message = `片型自动识别为${autoProfile.label}：不要求连载骨架，structure.json 可不存在。`;
    writeNotApplicableReport(message);
    console.log(message);
    console.log("结果：通过（按片型免检）。");
    process.exit(0);
  }
  if (args.require) {
    console.error(`找不到故事骨架：${structureFile}`);
    console.error("连载/小说改编项目必须先写 01_story/structure.json，再写分集剧本和分镜。");
    process.exit(2);
  }
  console.log(`未启用故事骨架层：${structureFile} 不存在。`);
  console.log("单支短片可继续用 01_story/beats.md；连载项目请先补 structure.json。");
  process.exit(0);
}

const data = readJson(structureFile);
if (!data || typeof data !== "object" || Array.isArray(data)) {
  console.error("structure.json 必须是 JSON 对象。");
  process.exit(1);
}

if (data.enabled === false) {
  if (project && !seriesRequired) {
    const message = `片型自动识别为${autoProfile.label}：骨架未启用，按片型免检。`;
    writeNotApplicableReport(message);
    console.log(message);
    console.log("结果：通过（按片型免检）。");
    process.exit(0);
  }
  if (args.require) {
    console.error("structure.json 的 enabled 为 false，但本次要求必须启用骨架层。");
    process.exit(2);
  }
  console.log("故事骨架层未启用（enabled=false），跳过结构检查。");
  process.exit(0);
}

const errors = [];
const warnings = [];
const fail = (message) => errors.push(message);
const warn = (message) => warnings.push(message);
const text = (value) => String(value ?? "").trim();
const nonEmpty = (value) => text(value).length > 0;
const asInt = (value) => {
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
};
const inRange = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max;
const format = data.format === "series" || data.format === "short" ? data.format : null;
if (!format) fail("缺少 format，只能是 series 或 short");
const series = format === "series";

const episodes = asInt(data.episodes);
if (!inRange(episodes, 1, 999)) fail(`episodes 必须是 1–999 的整数，当前 ${data.episodes}`);

const episodeDuration = Number(data.episode_duration);
if (!Number.isFinite(episodeDuration) || episodeDuration <= 0) {
  fail(`episode_duration 必须是正数（秒），当前 ${data.episode_duration}`);
}

const promise = data.promise && typeof data.promise === "object" ? data.promise : {};
if (!nonEmpty(promise.opening)) fail("promise.opening 不能为空：开头向观众承诺什么");
if (!nonEmpty(promise.final_payoff)) fail("promise.final_payoff 不能为空：结尾兑现什么");

if (format === "series") {
  for (const [key, label] of [
    ["selling_point", "一句话卖点"],
    ["audience_surrogate", "观众代入谁"],
    ["payoff_target", "爽点落谁脸上"],
    ["engine", "故事靠什么往前推"],
  ]) {
    if (!nonEmpty(data[key])) fail(`${key} 不能为空：${label}`);
  }
} else {
  for (const [key, label] of [
    ["selling_point", "一句话卖点"],
    ["audience_surrogate", "观众代入谁"],
    ["payoff_target", "爽点落谁脸上"],
    ["engine", "故事靠什么往前推"],
  ]) {
    if (!nonEmpty(data[key])) warn(`${key} 为空：${label}`);
  }
}

if (format === "short" && episodes > 1) {
  fail("short 形态只能 1 集；多集请把 format 改成 series");
}
if (format === "series" && episodes < 2) {
  fail("series 形态至少 2 集；单支短片请把 format 改成 short");
}

const truth = Array.isArray(data.truth) ? data.truth : [];
const truthMap = new Map();
if (format === "series" && truth.length === 0) {
  fail("series 需要 truth 真相底账，至少写一条事实");
}
truth.forEach((fact, index) => {
  const label = `truth[${index}]`;
  const id = text(fact.fact_id);
  if (!id) return fail(`${label} 缺少 fact_id`);
  if (truthMap.has(id)) return fail(`fact_id 重复：${id}`);
  if (!nonEmpty(fact.truth)) fail(`${id} 缺少 truth 事实内容`);
  if (fact.revealed_ep !== undefined && fact.revealed_ep !== null) {
    const episode = asInt(fact.revealed_ep);
    if (!inRange(episode, 1, episodes)) fail(`${id} revealed_ep 必须在 1–${episodes} 之间`);
  }
  if (fact.logic_risk === true && !nonEmpty(fact.logic_risk_note)) {
    warn(`${id} 标了 logic_risk，建议在 logic_risk_note 写清风险点`);
  }
  truthMap.set(id, fact);
});

const knowledge = Array.isArray(data.knowledge) ? data.knowledge : [];
const knowledgeMap = new Map();
if (format === "series" && knowledge.length === 0) {
  fail("series 需要 knowledge 知情边界表，至少写观众/主角/对手各知道什么");
}
knowledge.forEach((row, index) => {
  const label = `knowledge[${index}]`;
  const factId = text(row.fact_id);
  const subject = text(row.subject);
  if (!factId) return fail(`${label} 缺少 fact_id`);
  if (!truthMap.has(factId)) fail(`${label} 的 fact_id "${factId}" 不在 truth 里`);
  if (!subject) return fail(`${label} 缺少 subject`);
  if (!STATES.has(row.state)) {
    fail(`${label} state 只能是 ${[...STATES].join(" / ")}`);
  }
  const episode = row.episode === null || row.episode === undefined ? null : asInt(row.episode);
  if (row.state !== "unknown" && !inRange(episode, 1, episodes)) {
    fail(`${label} 的 state=${row.state} 时必须写 1–${episodes} 的 episode`);
  }
  if (episode !== null && !inRange(episode, 1, episodes)) {
    fail(`${label} episode 必须在 1–${episodes} 之间`);
  }
  const key = `${factId}::${subject}`;
  if (knowledgeMap.has(key)) fail(`同一事实与人物重复登记：${factId} / ${subject}`);
  else knowledgeMap.set(key, { ...row, episode, subject, fact_id: factId });
});

const evidence = Array.isArray(data.evidence) ? data.evidence : [];
const evidenceMap = new Map();
if (format === "series" && evidence.length === 0) {
  fail("series 需要 evidence 证据阶梯，至少写一条可见证据");
}
evidence.forEach((item, index) => {
  const label = `evidence[${index}]`;
  const id = text(item.evidence_id);
  if (!id) return fail(`${label} 缺少 evidence_id`);
  if (evidenceMap.has(id)) return fail(`evidence_id 重复：${id}`);
  if (!truthMap.has(text(item.proves))) {
    fail(`${id} 的 proves "${text(item.proves)}" 不在 truth 里`);
  }
  const firstSeen = asInt(item.first_seen_ep);
  if (!inRange(firstSeen, 1, episodes)) {
    fail(`${id} first_seen_ep 必须在 1–${episodes} 之间`);
  }
  const used = Array.isArray(item.used_ep) ? item.used_ep.map(asInt) : [];
  if (used.length === 0) fail(`${id} 需要至少一个 used_ep`);
  used.forEach((episode) => {
    if (!inRange(episode, 1, episodes)) fail(`${id} used_ep 必须在 1–${episodes} 之间`);
  });
  const firstUse = used.length ? Math.min(...used) : null;
  if (firstUse !== null && firstSeen !== null) {
    if (firstSeen > firstUse) {
      fail(
        `${id} 先在第 ${firstUse} 集使用、第 ${firstSeen} 集才第一次出现；证据不能比使用晚到`,
      );
    } else if (firstSeen === firstUse) {
      warn(`${id} 出现与使用都在第 ${firstUse} 集，像临时送答案；尽量提前露脸`);
    }
  }
  if (!nonEmpty(item.source)) fail(`${id} 缺少 source：证据从哪来`);
  if (item.source_type !== undefined && !EVIDENCE_SOURCE_TYPES.has(text(item.source_type))) {
    fail(`${id} 的 source_type 只能是 ${[...EVIDENCE_SOURCE_TYPES].join(" / ")}`);
  }
  if (item.status !== undefined && !EVIDENCE_STATUSES.has(text(item.status))) {
    fail(`${id} 的 status 只能是 ${[...EVIDENCE_STATUSES].join(" / ")}`);
  }
  if (item.source_type === "provided") {
    warn(`${id} 标为他人提供；确认前文已经建立这个关系，不能天降`);
  }
  evidenceMap.set(id, { ...item, first_seen_ep: firstSeen, used_ep: used });
});

knowledge.forEach((row, index) => {
  const evidenceId = text(row.evidence_id);
  if (evidenceId && !evidenceMap.has(evidenceId)) {
    fail(`knowledge[${index}] 引用了不存在的 evidence_id ${evidenceId}`);
  }
});

const wins = Array.isArray(data.wins) ? data.wins : [];
const winMap = new Map();
if (format === "series" && episodes >= 10 && wins.length === 0) {
  fail("series 至少需要一次可见胜利；连续只输不赢会形成长低谷");
}
wins.forEach((win, index) => {
  const label = `wins[${index}]`;
  const id = text(win.win_id);
  if (!id) return fail(`${label} 缺少 win_id`);
  if (winMap.has(id)) return fail(`win_id 重复：${id}`);
  const episode = asInt(win.episode);
  if (!inRange(episode, 1, episodes)) fail(`${id} episode 必须在 1–${episodes} 之间`);
  if (!nonEmpty(win.win)) fail(`${id} 缺少 win：赢了什么`);
  if (!nonEmpty(win.cost)) fail(`${id} 缺少 cost：这次胜利付出什么代价`);
  if (!nonEmpty(win.next_pressure)) fail(`${id} 缺少 next_pressure：下一阶段的新压力`);
  winMap.set(id, { ...win, episode });
});

if (format === "series" && wins.length > 0) {
  const sorted = [...wins]
    .filter((item) => Number.isInteger(asInt(item.episode)))
    .sort((a, b) => asInt(a.episode) - asInt(b.episode));
  const first = asInt(sorted[0]?.episode);
  if (first > 8) {
    fail(`第 1–${first - 1} 集没有一次可见胜利，前段形成长低谷`);
  }
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = asInt(sorted[index - 1].episode);
    const current = asInt(sorted[index].episode);
    const gap = current - previous - 1;
    if (gap > 8) {
      fail(`第 ${previous + 1}–${current - 1} 集连续 ${gap} 集没有胜利，形成长低谷`);
    }
  }
  const last = asInt(sorted[sorted.length - 1].episode);
  if (episodes - last > 10) {
    warn(`最后一次胜利在第 ${last} 集，到结尾还有 ${episodes - last} 集没有胜利，确认不是长低谷`);
  }
}

const units = Array.isArray(data.units) ? data.units : [];
const unitMap = new Map();
if (format === "series" && episodes >= 30 && units.length === 0) {
  fail("30 集以上需要 units 单元链，至少分成两个单元");
}
if (units.length > 0) {
  let expectedStart = 1;
  units.forEach((unit, index) => {
    const label = `units[${index}]`;
    const id = text(unit.unit_id);
    if (!id) return fail(`${label} 缺少 unit_id`);
    if (unitMap.has(id)) return fail(`unit_id 重复：${id}`);
    if (!Array.isArray(unit.episodes) || unit.episodes.length !== 2) {
      return fail(`${id} episodes 必须是 [起始集, 结束集]`);
    }
    const start = asInt(unit.episodes[0]);
    const end = asInt(unit.episodes[1]);
    if (!inRange(start, 1, episodes) || !inRange(end, 1, episodes) || start > end) {
      return fail(`${id} episodes 范围无效`);
    }
    if (start !== expectedStart) {
      fail(`${id} 从第 ${start} 集开始，但上一单元应在第 ${expectedStart - 1} 集结束`);
    }
    expectedStart = end + 1;
    if (!nonEmpty(unit.question)) fail(`${id} 缺少 question：这个单元要回答什么`);
    unitMap.set(id, { ...unit, start, end });
  });
  if (expectedStart !== episodes + 1) {
    fail(`units 只覆盖到第 ${expectedStart - 1} 集，全剧共 ${episodes} 集`);
  }
}

const rounds = Array.isArray(data.rounds) ? data.rounds : [];
const roundRows = [];
const roundMap = new Map();
if (format === "series" && rounds.length === 0) {
  fail(`series 需要 rounds 回合表（全剧 ${episodes} 集），每 3–5 集一个回合`);
}
let expectedStart = 1;
rounds.forEach((round, index) => {
  const label = `rounds[${index}]`;
  const id = text(round.round_id);
  if (!id) return fail(`${label} 缺少 round_id`);
  if (roundMap.has(id)) return fail(`round_id 重复：${id}`);
  if (!Array.isArray(round.episodes) || round.episodes.length !== 2) {
    return fail(`${id} episodes 必须是 [起始集, 结束集]`);
  }
  const start = asInt(round.episodes[0]);
  const end = asInt(round.episodes[1]);
  if (!inRange(start, 1, episodes) || !inRange(end, 1, episodes) || start > end) {
    return fail(`${id} episodes 范围无效`);
  }
  if (start !== expectedStart) {
    fail(`${id} 从第 ${start} 集开始，但上一回合应在第 ${expectedStart - 1} 集结束`);
  }
  expectedStart = end + 1;
  const length = end - start + 1;
  if (length > 5) fail(`${id} 长 ${length} 集，超过 5 集；回合太大容易注水`);
  if (length < 3 && episodes >= 6) warn(`${id} 只有 ${length} 集，回合偏碎，确认不是过场`);
  if (!nonEmpty(round.question)) fail(`${id} 缺少 question：本回合要解决什么`);
  const evidenceIds = Array.isArray(round.evidence) ? round.evidence.map(text) : [];
  if (evidenceIds.length === 0) fail(`${id} 缺少 evidence：本回合亮出什么证据`);
  evidenceIds.forEach((evidenceId) => {
    if (!evidenceMap.has(evidenceId)) fail(`${id} 引用了不存在的证据 ${evidenceId}`);
  });
  if (!nonEmpty(round.counterattack)) fail(`${id} 缺少 counterattack：对手怎么反扑`);
  if (!nonEmpty(round.settlement)) fail(`${id} 缺少 settlement：本回合怎么收尾`);
  if (!nonEmpty(round.board_change)) fail(`${id} 缺少 board_change：回合结束后局面变成什么`);
  if (!nonEmpty(round.next_fire)) fail(`${id} 缺少 next_fire：下一回合的火种是什么`);
  const reveals = Array.isArray(round.reveals) ? round.reveals.map(text) : [];
  const revealTo = Array.isArray(round.reveal_to) ? round.reveal_to.map(text) : [];
  if (reveals.length > 0 && revealTo.length === 0) {
    fail(`${id} 有 reveals 但缺少 reveal_to：写清让谁知道`);
  }
  if (reveals.length === 0 && revealTo.length > 0) {
    warn(`${id} 写了 reveal_to 但没有 reveals`);
  }
  reveals.forEach((factId) => {
    if (!truthMap.has(factId)) fail(`${id} 揭示的 ${factId} 不在 truth 里`);
  });
  revealTo.forEach((subject) => {
    if (!["audience", "protagonist", "antagonist"].includes(subject) && !text(subject)) {
      fail(`${id} reveal_to 里有空 subject`);
    }
  });
  if (round.win_id && !winMap.has(text(round.win_id))) {
    fail(`${id} 引用了不存在的胜利 ${text(round.win_id)}`);
  }
  if (round.win_id) {
    const win = winMap.get(text(round.win_id));
    if (win && win.episode !== end) {
      warn(`${id} 的胜利在第 ${win.episode} 集，不在回合尾第 ${end} 集`);
    }
  }
  if (unitMap.size > 0) {
    const unitId = text(round.unit_id);
    if (!unitId) fail(`${id} 缺少 unit_id：这个回合属于哪个单元`);
    else {
      const unit = unitMap.get(unitId);
      if (!unit) fail(`${id} 引用了不存在的单元 ${unitId}`);
      else if (start < unit.start || end > unit.end) {
        fail(`${id} 的第 ${start}–${end} 集不在单元 ${unitId} 的第 ${unit.start}–${unit.end} 集内`);
      }
    }
  }
  const row = {
    round_id: id,
    unit_id: text(round.unit_id),
    start,
    end,
    length,
    question: text(round.question),
    evidence: evidenceIds,
    counterattack: text(round.counterattack),
    settlement: text(round.settlement),
    board_change: text(round.board_change),
    next_fire: text(round.next_fire),
    reveals,
    reveal_to: revealTo,
    win_id: text(round.win_id),
  };
  roundRows.push(row);
  roundMap.set(id, row);
});
if (format === "series" && rounds.length > 0 && expectedStart !== episodes + 1) {
  fail(`rounds 只覆盖到第 ${expectedStart - 1} 集，全剧共 ${episodes} 集`);
}

const paywalls = Array.isArray(data.paywalls) ? data.paywalls : [];
const requiredPaywalls =
  episodes >= 40 ? 3 : episodes >= 20 ? 2 : episodes >= 8 ? 1 : 0;
if (format === "series" && paywalls.length < requiredPaywalls) {
  const message = `全剧 ${episodes} 集至少需要 ${requiredPaywalls} 个卡点，当前 ${paywalls.length} 个`;
  if (episodes >= 20) fail(message);
  else warn(message);
}
const paywallLevels = new Set();
paywalls.forEach((paywall, index) => {
  const label = `paywalls[${index}]`;
  const level = asInt(paywall.level);
  if (!inRange(level, 1, 3)) fail(`${label} level 必须是 1–3`);
  if (paywallLevels.has(level)) fail(`卡点 level 重复：${level}`);
  paywallLevels.add(level);
  const episode = asInt(paywall.episode);
  if (!inRange(episode, 1, episodes)) {
    fail(`${label} episode 必须在 1–${episodes} 之间`);
    return;
  }
  if (!PAYWALL_TYPES.has(text(paywall.type))) {
    fail(`${label} type 只能是 ${[...PAYWALL_TYPES].join(" / ")}`);
  }
  if (!nonEmpty(paywall.promise)) fail(`${label} 缺少 promise：卡点承诺什么`);
  const payoffBy = asInt(paywall.payoff_by);
  if (!inRange(payoffBy, 1, episodes) || payoffBy <= episode) {
    fail(`${label} payoff_by 必须是卡点之后、全剧以内的集数`);
  }
  const round = roundRows.find((item) => item.end === episode);
  if (!round) {
    fail(`${label} 在第 ${episode} 集，但没有任何回合在这里收尾；大卡点必须落在回合尾`);
  } else {
    if (!round.settlement || !round.board_change || !round.next_fire) {
      fail(`${label} 所在回合 ${round.round_id} 缺少结算/换局/下一回合火种`);
    }
  }
});

const logicPatches = Array.isArray(data.logic_patches) ? data.logic_patches : [];
const patchedFacts = new Set();
logicPatches.forEach((patch, index) => {
  const label = `logic_patches[${index}]`;
  const id = text(patch.patch_id) || label;
  const factId = text(patch.fact_id);
  if (factId && !truthMap.has(factId)) fail(`${id} 的 fact_id "${factId}" 不在 truth 里`);
  if (factId) patchedFacts.add(factId);
  if (!nonEmpty(patch.question)) fail(`${id} 缺少 question：补哪个逻辑洞`);
  if (!nonEmpty(patch.answer)) fail(`${id} 缺少 answer：怎么解释`);
  const planted = asInt(patch.planted_ep);
  const resolved = asInt(patch.resolved_by_ep);
  if (!inRange(planted, 1, episodes)) fail(`${id} planted_ep 必须在 1–${episodes} 之间`);
  if (!inRange(resolved, 1, episodes)) fail(`${id} resolved_by_ep 必须在 1–${episodes} 之间`);
  if (inRange(planted, 1, episodes) && inRange(resolved, 1, episodes) && planted >= resolved) {
    fail(`${id} 的补丁第 ${planted} 集才埋、第 ${resolved} 集就解释；必须先埋后解`);
  }
  if (factId) {
    const fact = truthMap.get(factId);
    const revealed = fact?.revealed_ep === undefined ? null : asInt(fact.revealed_ep);
    if (revealed !== null && inRange(resolved, 1, episodes) && resolved > revealed) {
      fail(`${id} 第 ${resolved} 集才解释，但 ${factId} 第 ${revealed} 集已揭示；补丁来晚了`);
    }
  }
});
truth.forEach((fact) => {
  const id = text(fact.fact_id);
  if (fact.logic_risk === true && id && !patchedFacts.has(id)) {
    fail(`${id} 标了 logic_risk，但没有 logic_patches 解释它`);
  }
});

if (format === "series") {
  const countdown = data.countdown && typeof data.countdown === "object" ? data.countdown : null;
  if (episodes >= 20 && !countdown) {
    fail("20 集以上需要 countdown 倒计时，把主线事件和截止集数绑住");
  }
  if (countdown) {
    if (!nonEmpty(countdown.name)) fail("countdown 缺少 name");
    const deadline = asInt(countdown.deadline_ep);
    if (!inRange(deadline, 1, episodes)) {
      fail(`countdown.deadline_ep 必须在 1–${episodes} 之间`);
    }
    if (!nonEmpty(countdown.consequence)) {
      fail("countdown 缺少 consequence：倒计时归零会发生什么");
    }
  }

  roundRows.forEach((round) => {
    round.reveals.forEach((factId) => {
      const fact = truthMap.get(factId);
      if (!fact) return;
      round.reveal_to.forEach((subject) => {
        const key = `${factId}::${subject}`;
        const row = knowledgeMap.get(key);
        if (!row) {
          if (subject === "audience" || subject === "protagonist" || subject === "antagonist") {
            fail(`${round.round_id} 让 ${subject} 知道 ${factId}，但知情表没有登记这一行`);
          } else {
            warn(`${round.round_id} 让 ${subject} 知道 ${factId}，但知情表没有登记这一行`);
          }
          return;
        }
        if (row.state === "unknown" && row.episode !== null && round.end < row.episode) {
          fail(
            `${round.round_id}（第 ${round.start}–${round.end} 集）让 ${subject} 知道 ${factId}，` +
              `但知情表写第 ${row.episode} 集才知道`,
          );
        }
        if (
          ["confirm", "suspect", "misled"].includes(row.state) &&
          row.episode !== null &&
          row.episode <= round.start
        ) {
          const stateLabel = {
            confirm: "确认",
            suspect: "怀疑",
            misled: "误判",
          }[row.state];
          if (row.state === "confirm") {
            warn(
              `${round.round_id} 再次向 ${subject} 揭示 ${factId}；` +
                `${subject} 在第 ${row.episode} 集已经${stateLabel}，确认不是重复证明`,
            );
          } else {
            warn(
              `${round.round_id} 让 ${subject} 再次接触 ${factId}；` +
                `${subject} 在第 ${row.episode} 集已经${stateLabel}，确认这次是升级而不是原地打转`,
            );
          }
        }
      });
    });
  });
}

if (format === "short") {
  const settlements = Array.isArray(data.settlements) ? data.settlements : [];
  if (settlements.length < 2) {
    fail("short 至少需要 2 个 settlements；90 秒片也要有局面变化");
  }
  const ratios = [];
  settlements.forEach((item, index) => {
    const label = `settlements[${index}]`;
    const ratio = Number(item.at_ratio);
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
      fail(`${label} at_ratio 必须在 0–1 之间`);
    } else {
      ratios.push(ratio);
    }
    if (!nonEmpty(item.change)) fail(`${label} 缺少 change：局面变成什么`);
  });
  if (ratios.length > 0) {
    if (!ratios.some((ratio) => ratio <= 0.35)) {
      warn("前 35% 没有结算点，开头容易只有铺垫");
    }
    if (!ratios.some((ratio) => ratio >= 0.7)) {
      warn("70% 之后没有结算点，结尾容易没有兑现");
    }
  }
}

let storyboardFile = null;
if (args.storyboard) {
  storyboardFile = path.resolve(
    project && !path.isAbsolute(String(args.storyboard))
      ? path.join(project, String(args.storyboard))
      : String(args.storyboard),
  );
} else if (project) {
  const candidate = path.join(project, "04_storyboard/storyboard.json");
  if (fs.existsSync(candidate)) storyboardFile = candidate;
}

const storyboardStats = { shots: 0, rounds: new Set(), evidence: new Set() };
const episodeDurations = new Map();
const missingEpisodeShots = [];
if (storyboardFile && fs.existsSync(storyboardFile)) {
  const board = readJson(storyboardFile);
  const shots = Array.isArray(board) ? board : board?.shots;
  if (!Array.isArray(shots) || shots.length === 0) {
    warn("分镜存在但没有镜头，先写分镜再跑结构检查");
  } else {
    storyboardStats.shots = shots.length;
    shots.forEach((shot, index) => {
      const label = text(shot.shot_id) || `#${index + 1}`;
      const episodeId = shot.episode_id === undefined ? null : asInt(shot.episode_id);
      if (episodeId !== null && !inRange(episodeId, 1, episodes)) {
        fail(`${label} episode_id 必须在 1–${episodes} 之间`);
      }
      const shotDuration = Number(shot.duration);
      if (Number.isFinite(shotDuration) && shotDuration > 0) {
        // 系列项目漏写 episode_id 的镜头不能算进第 1 集，否则第 1 集会被误判超长；
        // 单支短片没有集的概念，仍按第 1 集统计，用于总时长校验。
        if (!(format === "series" && episodeId === null)) {
          const episodeKey = episodeId ?? 1;
          episodeDurations.set(
            episodeKey,
            Number(((episodeDurations.get(episodeKey) || 0) + shotDuration).toFixed(3)),
          );
        }
      }
      const roundId = text(shot.round_id);
      if (roundId) {
        if (!roundMap.has(roundId)) fail(`${label} 引用了不存在的 round_id ${roundId}`);
        else storyboardStats.rounds.add(roundId);
      }
      const evidenceId = text(shot.evidence_id);
      if (evidenceId) {
        if (!evidenceMap.has(evidenceId)) fail(`${label} 引用了不存在的 evidence_id ${evidenceId}`);
        else storyboardStats.evidence.add(evidenceId);
      }
      if ((roundId || evidenceId) && !nonEmpty(shot.story_goal)) {
        warn(`${label} 有回合/证据引用，但缺少 story_goal：这一镜推进什么`);
      }
      if (format === "series" && !roundId) {
        warn(`${label} 缺少 round_id：这一镜没有挂到回合上`);
      }
      if (format === "series" && episodeId === null) {
        missingEpisodeShots.push(label);
      }
      if (shot.reveal_to !== undefined && !Array.isArray(shot.reveal_to)) {
        warn(`${label} reveal_to 应该是数组`);
      }
    });
    for (const round of roundRows) {
      if (!storyboardStats.rounds.has(round.round_id) && storyboardStats.shots >= episodes) {
        warn(`分镜没有引用回合 ${round.round_id}；如果只做了部分集数，忽略此提示`);
      }
    }
    if (format === "series" && missingEpisodeShots.length) {
      // 缺 episode_id 时无法判断这些镜头属于哪一集，分集时长合计必然失真。
      // 直接报清楚，不用“第 1 集太短”这种误导性的二次冲突代替。
      fail(
        `系列分镜有 ${missingEpisodeShots.length} 镜缺 episode_id（${missingEpisodeShots.join(", ")}）；先标清集数，再核对分集时长`,
      );
    } else {
      // 单集时长是立项约束。分镜总时长偏离太多时，成片要么装不下台词，要么注水；
      // 这里只比较已写集数，系列项目尚未写的集不参与。
      for (const [episodeId, total] of [...episodeDurations.entries()].sort((a, b) => a[0] - b[0])) {
        const diff = Math.abs(total - episodeDuration);
        const ratio = episodeDuration > 0 ? diff / episodeDuration : 0;
        if (ratio > 0.3) {
          fail(
            `第 ${episodeId} 集分镜合计 ${total}s，与 episode_duration ${episodeDuration}s 相差 ${(ratio * 100).toFixed(0)}%；先改分镜或改立项时长`,
          );
        } else if (ratio > 0.1) {
          warn(
            `第 ${episodeId} 集分镜合计 ${total}s，与 episode_duration ${episodeDuration}s 相差 ${(ratio * 100).toFixed(0)}%；确认不是漏镜或多镜`,
          );
        }
      }
    }
  }
} else if (args.storyboard) {
  fail(`找不到分镜文件：${storyboardFile}`);
}

const stats = {
  format,
  episodes,
  episode_duration: episodeDuration,
  series,
  rounds: roundRows.length,
  paywalls: paywalls.length,
  evidence: evidence.length,
  wins: wins.length,
  units: units.length,
  shots: storyboardStats.shots,
};

const output = {
  generated_at: new Date().toISOString(),
  ...(autoProfile
    ? {
        profile: autoProfile.profile,
        profile_basis: autoProfile.basis,
        required: seriesRequired,
        applicable: seriesRequired,
      }
    : {}),
  structure: structureFile,
  storyboard: storyboardFile,
  ...stats,
  errors,
  warnings,
  passed: errors.length === 0 && !(args.strict && warnings.length > 0),
};


const reportDir = project ? path.join(project, "01_story") : path.dirname(structureFile);
if (!args["no-write"]) {
  fs.mkdirSync(reportDir, { recursive: true });

  const csvCell = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const knowledgeCsv = [
    "fact_id,fact,subject,state,episode,evidence_id",
    ...knowledge.map((row) =>
      [
        row.fact_id,
        truthMap.get(text(row.fact_id))?.truth,
        row.subject,
        row.state,
        row.episode,
        row.evidence_id,
      ]
        .map(csvCell)
        .join(","),
    ),
  ].join("\n");
  fs.writeFileSync(path.join(reportDir, "knowledge-boundary.csv"), `${knowledgeCsv}\n`, "utf8");

  const evidenceCsv = [
    "evidence_id,proves,first_seen_ep,used_ep,source,source_type,status",
    ...evidence.map((item) =>
      [
        item.evidence_id,
        item.proves,
        item.first_seen_ep,
        (item.used_ep || []).join("|"),
        item.source,
        item.source_type,
        item.status,
      ]
        .map(csvCell)
        .join(","),
    ),
  ].join("\n");
  fs.writeFileSync(path.join(reportDir, "evidence-ledger.csv"), `${evidenceCsv}\n`, "utf8");

  const roundTable = roundRows.length
    ? [
        "| 回合 | 集数 | 本回合问题 | 证据 | 对手反扑 | 结算/换局 | 下一回合火种 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        ...roundRows.map((round) =>
          [
            round.round_id,
            `${round.start}–${round.end}`,
            round.question,
            round.evidence.join(" / "),
            round.counterattack,
            round.settlement,
            round.next_fire,
          ]
            .map((value) => String(value).replaceAll("|", "\\|"))
            .join(" | ")
            .replace(/^/, "| ")
            .replace(/$/, " |"),
        ),
      ].join("\n")
    : "- 未填写";

  const paywallTable = paywalls.length
    ? [
        "| 等级 | 集数 | 类型 | 承诺 | 兑现不晚于 |",
        "| --- | --- | --- | --- | --- |",
        ...paywalls.map((item) =>
          `| ${item.level ?? ""} | ${item.episode ?? ""} | ${item.type ?? ""} | ${
            item.promise ?? ""
          } | ${item.payoff_by ?? ""} |`,
        ),
      ].join("\n")
    : "- 未填写";

  const winTable = wins.length
    ? [
        "| 胜利 | 集数 | 赢了什么 | 代价 | 下一阶段压力 |",
        "| --- | --- | --- | --- | --- |",
        ...wins.map((item) =>
          `| ${item.win_id ?? ""} | ${item.episode ?? ""} | ${item.win ?? ""} | ${
            item.cost ?? ""
          } | ${item.next_pressure ?? ""} |`,
        ),
      ].join("\n")
    : "- 未填写";

  const logicTable = logicPatches.length
    ? [
        "| 补丁 | 事实 | 逻辑洞 | 解释 | 埋于 | 解释于 |",
        "| --- | --- | --- | --- | --- | --- |",
        ...logicPatches.map((item) =>
          `| ${item.patch_id ?? ""} | ${item.fact_id ?? ""} | ${item.question ?? ""} | ${
            item.answer ?? ""
          } | ${item.planted_ep ?? ""} | ${item.resolved_by_ep ?? ""} |`,
        ),
      ].join("\n")
    : "- 未填写";

  const report = [
    "# 故事骨架检查报告",
    "",
    `- 骨架：${structureFile}`,
    `- 形态：${stats.format || "未写"} · ${stats.episodes ?? "?"} 集 × ${
      stats.episode_duration || "?"
    } 秒`,
    `- 回合：${stats.rounds} 个`,
    `- 卡点：${stats.paywalls} 个`,
    `- 证据：${stats.evidence} 条`,
    `- 胜利：${stats.wins} 次`,
    `- 分镜引用：${stats.shots} 镜`,
    `- 结果：${output.passed ? "通过" : "需修改"}`,
    "",
    "## 回合表",
    "",
    roundTable,
    "",
    "## 卡点",
    "",
    paywallTable,
    "",
    "## 胜利与代价",
    "",
    winTable,
    "",
    "## 逻辑补丁",
    "",
    logicTable,
    "",
    "## 错误",
    "",
    errors.length ? errors.map((item) => `- ${item}`).join("\n") : "- 无",
    "",
    "## 提示",
    "",
    warnings.length ? warnings.map((item) => `- ${item}`).join("\n") : "- 无",
    "",
    "## 读写约定",
    "",
    "- `structure.json` 是回合、卡点、知情边界、证据阶梯的唯一事实源。",
    "- `knowledge-boundary.csv` 与 `evidence-ledger.csv` 是派生报告，不要反向手改后当成源文件。",
    "- 结构通过不等于剧本通过；逐集仍要检查上屏率、对白和断章。",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(reportDir, "structure-report.md"), report, "utf8");
  fs.writeFileSync(
    path.join(reportDir, "structure-check.json"),
    `${JSON.stringify(output, null, 2)}\n`,
    "utf8",
  );
}

console.log(
  `结构：${stats.format || "未写"} · ${stats.episodes ?? "?"} 集 × ${
    stats.episode_duration || "?"
  } 秒`,
);
console.log(
  `回合 ${stats.rounds} 个，卡点 ${stats.paywalls} 个，证据 ${stats.evidence} 条，胜利 ${stats.wins} 次`,
);
if (stats.shots) console.log(`分镜引用 ${stats.shots} 镜`);
if (warnings.length) {
  console.log(`\n提示 ${warnings.length} 条：`);
  warnings.forEach((item) => console.log(`  - ${item}`));
}
if (errors.length) {
  console.log(`\n冲突 ${errors.length} 条：`);
  errors.forEach((item) => console.log(`  - ${item}`));
  console.log("\n处置：先改 structure.json，再写分集剧本和分镜；不要靠生成阶段试探。");
  if (!args["no-write"]) console.log(`报告：${path.join(reportDir, "structure-report.md")}`);
  process.exit(2);
}
if (args.strict && warnings.length) {
  console.log("\n--strict 已开启，提示视为失败。");
  process.exit(2);
}
console.log("\n结果：通过。");
if (!args["no-write"]) console.log(`报告：${path.join(reportDir, "structure-report.md")}`);
process.exit(0);
