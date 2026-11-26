import fs from "node:fs";
import path from "node:path";
import { digest, readJson } from "./canvas-runtime.mjs";

const TERMS = [
  "钢铁侠", "蜘蛛侠", "一拳超人", "漫威", "复仇者联盟", "复仇者",
  "蝙蝠侠", "超人", "神奇女侠", "闪电侠", "海王",
  "奥特曼", "假面骑士", "火影忍者", "海贼王", "名侦探柯南",
  "哆啦A梦", "蜡笔小新", "樱桃小丸子", "龙珠", "灌篮高手",
  "小猪佩奇", "汪汪队", "奥特曼", "宝可梦", "皮卡丘", "精灵宝可梦",
  "冰雪奇缘", "艾莎", "米老鼠", "迪士尼", "哈利波特", "霍格沃茨",
  "Marvel", "Avengers", "Spider-Man", "Spiderman", "Iron Man",
  "Batman", "Superman", "Wonder Woman", "Pokemon", "Pikachu",
  "Disney", "Elsa", "Harry Potter", "Ultraman", "Kamen Rider",
];

const file = (project, relative) => path.join(project, relative);
const normalize = (value) => String(value || "").toLowerCase();
const termOf = (text) => TERMS.find((term) => normalize(text).includes(normalize(term))) || null;
const snippet = (text) => String(text || "").replace(/\s+/g, " ").trim().slice(0, 160);

function collectStrings(value, prefix = "", out = []) {
  if (typeof value === "string") {
    out.push({ path: prefix, text: value });
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${prefix}[${index}]`, out));
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) collectStrings(item, prefix ? `${prefix}.${key}` : key, out);
  }
  return out;
}

function hitOf(fileName, field, text, extra = {}) {
  const term = termOf(text);
  return term ? { term, file: fileName, field, text: snippet(text), ...extra } : null;
}

function scanVisualBible(project) {
  const bible = readJson(file(project, "03_direction/visual-bible.json"), null);
  if (!bible) return [];
  return collectStrings(bible)
    .map((item) => hitOf("03_direction/visual-bible.json", item.path, item.text))
    .filter(Boolean);
}

function scanStoryboard(project) {
  const board = readJson(file(project, "04_storyboard/storyboard.json"), null);
  const shots = (Array.isArray(board) ? board : board?.shots) || [];
  const hits = [];
  for (const shot of shots) {
    for (const item of collectStrings(shot)) {
      if (["shot_id", "scene_id", "episode_id", "segment_id", "beat_id", "props", "characters", "references", "dialogue_ids"].some((key) => item.path === key || item.path.startsWith(`${key}.`) || item.path.startsWith(`${key}[`))) continue;
      const hit = hitOf("04_storyboard/storyboard.json", item.path, item.text, { shot_id: shot.shot_id });
      if (hit) hits.push(hit);
    }
  }
  return hits;
}

function scanDialogue(project) {
  const script = readJson(file(project, "02_script/script.json"), null);
  const lines = Array.isArray(script?.lines) ? script.lines : [];
  return lines
    .map((line, index) => hitOf("02_script/script.json", `lines[${index}].text`, line?.text, { line_id: line?.id || null }))
    .filter(Boolean);
}

function uniqueHits(hits) {
  const seen = new Set();
  return hits.filter((hit) => {
    const key = `${hit.file}|${hit.field}|${hit.term}|${hit.shot_id || hit.line_id || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function rightsAudit(project) {
  const visualHits = uniqueHits([...scanVisualBible(project), ...scanStoryboard(project)]);
  const dialogueHits = uniqueHits(scanDialogue(project));
  const decision = readJson(file(project, "00_producer/rights-decision.json"), null);
  const fingerprint = digest(visualHits);
  return {
    version: 1,
    generated_at: new Date().toISOString(),
    terms: TERMS,
    prompt_hits: visualHits,
    dialogue_hits: dialogueHits,
    fingerprint,
    decision: decision && decision.subject_sha256 === fingerprint ? decision : null,
    passed: visualHits.length === 0 || Boolean(decision && decision.subject_sha256 === fingerprint && String(decision.note || "").trim()),
  };
}

export function rightsGateProblems(project) {
  const audit = rightsAudit(project);
  if (audit.passed) return [];
  const names = [...new Set(audit.prompt_hits.map((hit) => hit.term))].join("、");
  return [
    `画面提示词含 ${audit.prompt_hits.length} 处品牌/角色名（${names}），可能被模型相似性防护拒绝或带来发布风险。`,
    "先改写成原创视觉造型；若用户明确要求保留，运行 audit_rights.mjs --approve --note \"<依据>\" 留痕后才能继续。",
  ];
}

export function writeRightsDecision(project, note) {
  if (!String(note || "").trim()) throw Object.assign(new Error("版权风险确认必须填写 --note。"), { code: 2 });
  const audit = rightsAudit(project);
  if (!audit.prompt_hits.length) throw Object.assign(new Error("当前没有需要确认的画面品牌/角色名。"), { code: 2 });
  const decision = {
    version: 1,
    result: "pass",
    note: String(note).trim(),
    source: "human-review",
    confirmed_at: new Date().toISOString(),
    subject_sha256: audit.fingerprint,
    hits: audit.prompt_hits,
  };
  const target = file(project, "00_producer/rights-decision.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(decision, null, 2)}\n`);
  return decision;
}
