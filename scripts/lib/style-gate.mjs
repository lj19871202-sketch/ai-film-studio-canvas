import fs from "node:fs";
import path from "node:path";
import { findStyle, searchStyles, toBibleStyle } from "./style-library.mjs";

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

export function styleCandidates(project, { search = "" } = {}) {
  const terms = String(search).trim()
    ? [String(search).trim()]
    : [readJson(path.join(project, "00_producer/project.json"))?.genre || ""];
  const candidates = [];
  const seen = new Set();
  for (const term of terms) {
    for (const entry of searchStyles(term, 12)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      candidates.push(entry);
      if (candidates.length === 3) break;
    }
    if (candidates.length === 3) break;
  }
  for (const entry of searchStyles("", 20)) {
    if (candidates.length === 3) break;
    if (!seen.has(entry.id)) {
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
