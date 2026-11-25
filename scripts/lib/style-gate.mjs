import fs from "node:fs";
import path from "node:path";
import { findStyle, loadStyles, searchStyles, toBibleStyle } from "./style-library.mjs";

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function styleFile(project) {
  return path.join(project, "03_direction/style-choice.json");
}

function selectedStyle(bible) {
  const ref = String(bible?.style?.style_ref || "").trim();
  return ref ? findStyle(ref) : null;
}

export function styleGateProblems(project) {
  const bibleFile = path.join(project, "03_direction/visual-bible.json");
  const bible = readJson(bibleFile);
  const ref = String(bible?.style?.style_ref || "").trim();
  const entry = selectedStyle(bible);
  if (!ref || !entry) {
    return [
      ref
        ? `导演风格 ${ref} 不在 127 种风格库中；重新选择有效风格。`
        : "导演风格尚未确认：先运行 pick_style.mjs --project <项目>，把 3 条候选交给用户选择。",
    ];
  }
  const record = readJson(styleFile(project));
  if (!record) {
    return [
      `已有 style_ref=${ref}，但缺少导演风格确认记录：运行 pick_style.mjs --project <项目> --show ${ref} --apply <项目> 补登记，不会重选风格。`,
    ];
  }
  const problems = [];
  if (record.status !== "confirmed") {
    problems.push("导演风格确认记录不是 confirmed；先让用户选定风格，或明确授权你定。");
  }
  if (record.style_ref !== ref) {
    problems.push(
      `视觉圣经风格 ${ref} 与确认记录 ${record.style_ref || "(空)"} 不一致；重新确认当前风格。`,
    );
  }
  if (record.style_digest !== entry.id) {
    problems.push(`导演风格 ${ref} 的确认摘要无效；重新登记当前选择。`);
  }
  return problems;
}

export function assertStyleConfirmed(project) {
  const problems = styleGateProblems(project);
  if (!problems.length) return;
  throw new Error(
    `导演风格闸门未通过：\n${problems.map((item) => `- ${item}`).join("\n")}`,
  );
}

export function styleContractOf(project) {
  const problems = styleGateProblems(project);
  if (problems.length) return null;
  const bible = readJson(path.join(project, "03_direction/visual-bible.json"));
  const record = readJson(styleFile(project));
  return {
    style_ref: bible.style.style_ref,
    style_choice_digest: record.confirmed_at,
  };
}

export function styleCandidates(project, { search = "", limit = 3 } = {}) {
  const config = readJson(path.join(project, "00_producer/project.json")) || {};
  // 候选要按剧本内容特征挑，不是直接拿风格库前几条补齐。
  // 只用 genre 搜不到时，旧写法会把“王家卫港夜”当第三条候选交给儿童片，
  // 那不是候选，是噪声：用户看不到真正可选的画风。
  const sources = String(search).trim()
    ? [String(search).trim()]
    : [config.genre, config.emotional_promise, config.visual_style, config.audience]
        .filter(Boolean)
        .map(String);
  const tokens = [];
  for (const source of sources) {
    for (const part of source.split(/[、,，/／|｜·;；\s]+/)) {
      const token = part.trim();
      if (token.length >= 2 && !tokens.includes(token)) tokens.push(token);
    }
  }
  // 题材字段常写成“儿童奇幻冒险 / 家庭超级英雄”这种复合短语，整串在风格库里
  // 必然搜不到；拆成 2 字词才打得到“儿童”“奇幻”“家庭”“英雄”这些真实入口。
  const signals = [];
  for (const token of tokens) {
    signals.push({ term: token, weight: 2 });
    if (token.length >= 4) {
      for (let i = 0; i + 2 <= token.length; i += 1) {
        const gram = token.slice(i, i + 2);
        if (/^[\u4e00-\u9fa5]{2}$/.test(gram)) signals.push({ term: gram, weight: 1 });
      }
    }
  }
  const score = new Map();
  for (const signal of signals) {
    for (const entry of searchStyles(signal.term, 40)) {
      score.set(entry.id, (score.get(entry.id) || 0) + signal.weight);
    }
  }
  const ranked = loadStyles()
    .filter((entry) => score.has(entry.id))
    .sort(
      (a, b) =>
        (score.get(b.id) || 0) - (score.get(a.id) || 0) ||
        (a.index || 0) - (b.index || 0),
    );
  const candidates = ranked.slice(0, limit);
  // 信号太弱时兜底，保证仍有 3 张卡可看；此时排序不代表推荐强度。
  if (candidates.length < limit) {
    const seen = new Set(candidates.map((entry) => entry.id));
    for (const entry of loadStyles()) {
      if (candidates.length >= limit) break;
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      candidates.push(entry);
    }
  }
  return candidates;
}

export function confirmStyle(project, entry, { source = "user", note = "" } = {}) {
  if (!["user", "assumed"].includes(source)) {
    throw new Error("风格确认来源只能是 user 或 assumed");
  }
  const bibleFile = path.join(project, "03_direction/visual-bible.json");
  const bible = readJson(bibleFile) || {};
  const overrides = bible.style?.overrides;
  bible.style = {
    ...toBibleStyle(entry),
    ...(overrides || {}),
    ...(overrides ? { overrides } : {}),
  };
  const now = new Date().toISOString();
  const previous = readJson(styleFile(project));
  const record = {
    version: 1,
    status: "confirmed",
    style_ref: entry.id,
    style_name: entry.name,
    style_digest: entry.id,
    source,
    note: String(note || ""),
    confirmed_at: now,
    previous_style_ref: previous?.style_ref || null,
  };
  fs.mkdirSync(path.dirname(bibleFile), { recursive: true });
  fs.writeFileSync(bibleFile, `${JSON.stringify(bible, null, 2)}\n`, "utf8");
  fs.writeFileSync(styleFile(project), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return { bible, record };
}
