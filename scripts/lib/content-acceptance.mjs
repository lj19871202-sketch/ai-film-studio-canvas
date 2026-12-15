import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { seamGateProblems } from "./seam-quality.mjs";

export const CONTENT_REVIEW_ITEMS = [
  ["cold_goal", "冷观众能说出主角目标"],
  ["cold_obstacle", "冷观众能说出核心阻碍"],
  ["cold_choice", "冷观众能说出主角选择或行动"],
  ["cold_outcome", "冷观众能说出结果及结局原因"],
  ["silent_causality", "静音观看能看懂主要因果与结尾"],
  ["physical_continuity", "物理、空间、人物、道具与切点连续"],
  ["speaker_lip_sync", "说话人、声线与口型一致"],
];

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function contentAcceptanceFileOf(project, qcFile) {
  return path.join(path.dirname(path.resolve(project, qcFile)), "content-acceptance.json");
}

export function contentAcceptanceContext(project, { film, timeline, qc, board = "04_storyboard/storyboard.json" }) {
  const files = { film, timeline, qc, board };
  const resolved = {};
  const hashes = {};
  const missing = [];
  for (const [key, value] of Object.entries(files)) {
    const file = path.resolve(project, value);
    resolved[key] = file;
    if (!fs.existsSync(file)) {
      missing.push(`${key}: ${path.relative(project, file)}`);
      continue;
    }
    hashes[`${key}_sha256`] = hashFile(file);
  }
  return { files: resolved, hashes, missing };
}

export function contentAcceptanceProblems(project, options) {
  const context = contentAcceptanceContext(project, options);
  const file = contentAcceptanceFileOf(project, options.qc);
  const problems = context.missing.map((item) => `内容验收输入不存在：${item}`);
  const record = readJson(file);
  if (!record) {
    return [
      ...problems,
      `缺少内容验收：${path.relative(project, file)}；先完整看片并用 review_content.mjs 逐项记录。`,
    ];
  }
  const board = readJson(path.resolve(project, options.board || "04_storyboard/storyboard.json"));
  const shots = (Array.isArray(board) ? board : board?.shots) || [];
  const timelineRel = path.relative(project, context.files.timeline).replaceAll("\\", "/");
  problems.push(...seamGateProblems(project, timelineRel, shots));
  for (const key of ["film", "timeline", "qc", "board"]) {
    const expected = path.relative(project, context.files[key]).replaceAll("\\", "/");
    if (record[key] !== expected) {
      problems.push(`内容验收对象不匹配：${key} 当前为 ${expected}，记录为 ${record[key] || "(未记录)"}。`);
    }
  }
  for (const [key, hash] of Object.entries(context.hashes)) {
    if (record[key] !== hash) {
      problems.push(`内容验收已过期：${key.replace(/_sha256$/, "")} 在验收后发生变化，必须重新看片验收。`);
    }
  }
  const checks = record.checks || {};
  for (const [id, label] of CONTENT_REVIEW_ITEMS) {
    if (checks[id]?.status !== "pass") {
      problems.push(`${label}：${checks[id]?.status || "pending"}`);
    } else if (!String(checks[id]?.note || "").trim() || !checks[id]?.checked_at) {
      problems.push(`${label}：缺少本次人工验收说明或确认时间。`);
    }
  }
  return problems;
}

export function masterContentAcceptanceProblems(project, timelineFile) {
  const timelineRel = path.relative(project, path.resolve(project, timelineFile)).replaceAll("\\", "/");
  const check = (rel, qc) => contentAcceptanceProblems(project, {
    film: readJson(path.resolve(project, rel), {})?.output || defaultFilmOf(rel),
    timeline: rel,
    qc,
  });
  if (timelineRel !== "06_edit/timeline-master.json") {
    const match = timelineRel.match(/^06_edit\/timeline-(E[A-Za-z0-9]+)\.json$/);
    return check(timelineRel, match
      ? `07_delivery/episodes/${match[1]}/qc-report.json`
      : "07_delivery/qc-report.json");
  }
  const episodeFiles = fs.existsSync(path.dirname(timelineFile))
    ? fs.readdirSync(path.dirname(timelineFile))
      .filter((name) => /^timeline-E[A-Za-z0-9]+\.json$/.test(name))
      .sort()
    : [];
  if (!episodeFiles.length) return ["衍生母版没有对应的按集内容验收。"];
  return episodeFiles.flatMap((name) => {
    const episode = name.match(/^timeline-(E[A-Za-z0-9]+)/)[1];
    return check(`06_edit/${name}`, `07_delivery/episodes/${episode}/qc-report.json`);
  });
}

function defaultFilmOf(timelineRel) {
  const match = timelineRel.match(/^06_edit\/timeline-(E[A-Za-z0-9]+)\.json$/);
  return match ? `07_delivery/${match[1]}.mp4` : "07_delivery/film.mp4";
}
