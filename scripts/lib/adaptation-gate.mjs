import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readTextFile } from "./utf8.mjs";

export function readAdaptationJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function adaptationPlanFile(project) {
  return path.join(project, "01_story/adaptation-plan.json");
}

export function adaptationSourceDigest(sourcePath, files = null) {
  const hash = crypto.createHash("sha256");
  const inputs = files || [sourcePath];
  if (!Array.isArray(inputs) || inputs.length === 0 || inputs.some((file) => !file || !fs.existsSync(file))) {
    throw new Error(`源文不存在或没有可读取的 .txt/.md：${sourcePath || "未填写"}`);
  }
  const ordered = [...inputs].sort((a, b) => a.localeCompare(b, "zh-CN"));
  for (const file of ordered) {
    const { text, warn } = readTextFile(file);
    if (warn) throw new Error(`${file}：${warn}`);
    const replacements = (text.match(/\uFFFD/g) || []).length;
    if (text.length > 20 && replacements / text.length > 0.01) {
      throw new Error(`${file} 无法可靠解码，请转成 UTF-8 或 GBK。`);
    }
    hash.update(path.resolve(file));
    hash.update(text);
  }
  return hash.digest("hex").slice(0, 16);
}

export function adaptationPlanDigest(plan) {
  if (!plan) return null;
  const { selection, ...content } = plan;
  return crypto.createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);
}

export function adaptationPlanProblems(plan) {
  const problems = [];
  if (!plan) return ["改编规划 adaptation-plan.json 不存在或不是合法 JSON。"];
  if (!plan.source?.digest) problems.push("源文摘要缺失：重跑 plan_adaptation.mjs 生成当前规划。");
  if (!Array.isArray(plan.options) || plan.options.length < 2) {
    problems.push("options 少于 2 个：用户没有可比较的改编方案");
  }
  if (!Number(plan.recommended?.episodes) || plan.recommended.episodes < 1) {
    problems.push("recommended.episodes 未填写");
  }
  if (!Number.isFinite(Number(plan.recommended?.episode_duration)) || Number(plan.recommended.episode_duration) <= 0) {
    problems.push("recommended.episode_duration 必须是正数（秒）");
  }
  if (!plan.range?.start_title || !plan.range?.end_title) {
    problems.push("range 未写改编起止章节");
  }
  if (!Array.isArray(plan.units) || plan.units.length < 1) {
    problems.push("units 为空：没有单元链");
  }
  for (const unit of plan.units || []) {
    if (!String(unit.stage_question || "").trim()) {
      problems.push(`units.${unit.unit_id || "?"}.stage_question 为空`);
    }
  }
  for (const round of plan.rounds || []) {
    for (const field of ["question", "evidence", "counterattack", "settlement", "next_fire"]) {
      if (!String(round[field] || "").trim()) {
        problems.push(`rounds.${round.round_id || "?"}.${field} 为空`);
      }
    }
  }
  if (!Array.isArray(plan.decisions?.keep_mainline) || plan.decisions.keep_mainline.length < 1) {
    problems.push("decisions.keep_mainline 为空：没有写保留主线");
  }
  if (!Array.isArray(plan.decisions?.cut_subplots) || plan.decisions.cut_subplots.length < 1) {
    problems.push("decisions.cut_subplots 为空：没有写砍掉的支线");
  }
  for (const field of ["must_keep_scenes", "merge_characters", "cannot_change"]) {
    if (!Array.isArray(plan.decisions?.[field])) {
      problems.push(`decisions.${field} 必须是数组（可为空）`);
    }
  }
  return problems;
}

export function adaptationGateProblems(project, config = {}) {
  if (String(config.input_mode || "").trim().toLowerCase() !== "novel") return [];
  const plan = readAdaptationJson(adaptationPlanFile(project));
  const problems = adaptationPlanProblems(plan);
  if (problems.length) {
    return [`小说/长文改编规划未通过：${problems.join("；")}\n  先补规划，再运行 plan_adaptation.mjs --check。`];
  }
  const selection = plan.selection;
  if (!selection || selection.status !== "confirmed") {
    return ["改编方案尚未由用户确认：运行 plan_adaptation.mjs --project <项目> --select <A|B|C> [--assume]。"];
  }
  const option = plan.options.find((item) => item.id === selection.option);
  if (!option) return [`改编确认记录指向不存在的方案 ${selection.option}；重新选择。`];
  if (!Number.isInteger(Number(config.episodes)) || Number(config.episodes) !== option.episodes) {
    return [`项目集数 ${config.episodes ?? "未填"} 与已确认方案 ${selection.option} 的 ${option.episodes} 集不一致；重新确认方案或回填集数。`];
  }
  if (Number(config.target_duration) !== option.episode_duration) {
    return [`单集时长 ${config.target_duration ?? "未填"} 秒与已确认方案的 ${option.episode_duration} 秒不一致；重新确认方案。`];
  }
  if (selection.plan_digest !== adaptationPlanDigest(plan)) {
    return ["改编规划在确认后发生变化：重新运行 plan_adaptation.mjs --check，再确认当前方案。"];
  }
  if (!plan.selection.source_digest) {
    return ["改编确认记录缺少源文摘要：重跑 plan_adaptation.mjs 生成当前规划并重新选择。"];
  }
  if (plan.source.digest !== plan.selection.source_digest) {
    return ["原著在改编确认后发生变化：重新运行 plan_adaptation.mjs，复审容量并重新选择方案。"];
  }
  try {
    return adaptationCurrentSourceProblems(project, plan);
  } catch (error) {
    return [`原著无法复核：${error.message} 重新提供源文并运行 plan_adaptation.mjs。`];
  }
}

export function adaptationCurrentSourceProblems(project, plan) {
  const config = readAdaptationJson(path.join(project, "00_producer/project.json")) || {};
  const files = plan?.source?.files?.map((item) => item.path).filter(Boolean);
  const current = adaptationSourceDigest(
    plan?.source?.path || config.source,
    files?.length ? files : null,
  );
  if (plan?.source?.digest !== current) {
    return ["原著在改编确认后发生变化：重新运行 plan_adaptation.mjs，复审容量并重新选择方案。"];
  }
  return [];
}

export function confirmAdaptation(project, optionId, { source = "user", note = "" } = {}) {
  const file = adaptationPlanFile(project);
  const plan = readAdaptationJson(file);
  const problems = adaptationPlanProblems(plan);
  const sourceProblems = adaptationCurrentSourceProblems(project, plan);
  if (problems.length || sourceProblems.length) {
    throw new Error(`改编规划未通过，不能确认：\n${[...problems, ...sourceProblems].map((item) => `- ${item}`).join("\n")}`);
  }
  const option = plan.options.find((item) => item.id === String(optionId || "").trim().toUpperCase());
  if (!option) throw new Error(`没有方案 ${optionId}；只能选 ${plan.options.map((item) => item.id).join(" / ")}。`);
  const selection = {
    status: "confirmed",
    option: option.id,
    source,
    note: String(note || ""),
    confirmed_at: new Date().toISOString(),
    plan_digest: adaptationPlanDigest(plan),
    source_digest: plan.source.digest,
  };
  const configFile = path.join(project, "00_producer/project.json");
  const config = readAdaptationJson(configFile) || {};
  config.episodes = option.episodes;
  config.episodes_source = source === "assumed" ? "assumed" : "user";
  config.series = option.episodes > 1;
  config.target_duration = option.episode_duration;
  config.field_sources = { ...(config.field_sources || {}), episodes: config.episodes_source };
  plan.selection = selection;
  selection.plan_digest = adaptationPlanDigest(plan);
  fs.writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return { plan, option, selection };
}
