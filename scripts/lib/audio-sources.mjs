import fs from "node:fs";
import path from "node:path";
import { digest, readJson } from "./canvas-runtime.mjs";

const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);
const normalized = (value) => String(value || "").replaceAll("\\", "/");

function audioFiles(root) {
  if (!fs.existsSync(root)) return [];
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(absolute);
    }
  };
  walk(root);
  return files;
}

function boardAudio(project, scope = null) {
  const board = readJson(path.join(project, "04_storyboard/storyboard.json"), { shots: [] });
  const shots = (Array.isArray(board) ? board : board.shots) || [];
  const declared = new Map([["music", new Set()], ["sfx", new Set()]]);
  const problems = [];
  const add = (kind, value, shotId) => {
    const raw = typeof value === "string" ? value : value?.source || value?.file;
    if (!raw) {
      problems.push(`${shotId || "分镜"}：${kind} 缺少 source。`);
      return;
    }
    const absolute = path.resolve(project, String(raw));
    const relative = normalized(path.relative(project, absolute));
    if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
      problems.push(`${shotId || "分镜"}：${kind} 必须放在项目目录内：${raw}`);
      return;
    }
    if (!fs.existsSync(absolute)) {
      problems.push(`${shotId || "分镜"}：${kind} 文件不存在：${relative}`);
      return;
    }
    declared.get(kind).add(relative);
  };
  for (const shot of scope?.shots || shots) {
    if (shot.music) add("music", shot.music, shot.shot_id);
    const sfx = Array.isArray(shot.sfx) ? shot.sfx : shot.sfx ? [shot.sfx] : [];
    for (const item of sfx) add("sfx", item, shot.shot_id);
  }
  if (!Array.isArray(board)) {
    if (board.music) add("music", board.music, "全片");
    for (const item of board.sfx || []) {
      if (!scope || item.episode_id === undefined || Number(item.episode_id) === Number(scope.id.slice(1))) add("sfx", item, "全片");
    }
  }
  return { declared, problems };
}

export function mixInputs(project, scope) {
  const { declared } = boardAudio(project, scope);
  return [...declared].flatMap(([kind, files]) => [...files].sort().map(relative =>
    [kind, relative, digest(fs.readFileSync(path.resolve(project, relative)))]));
}

export function audioSourceProblems(project, scope = null) {
  const projectFile = path.join(project, "00_producer/project.json");
  const config = readJson(projectFile, {});
  const board = boardAudio(project, scope);
  const needLedger = board.declared.get("music").size > 0 || board.declared.get("sfx").size > 0;
  if (!needLedger) return board.problems;

  const ledger = readJson(path.join(project, "05_audio/audio-sources.json"), null);
  const problems = [...board.problems];
  if (!ledger) return [...problems, "存在音乐或音效，但缺少 05_audio/audio-sources.json 来源与授权台账。"];
  const entries = new Map(
    [...(ledger.music || []), ...(ledger.sfx || [])]
      .filter((item) => item?.file)
      .map((item) => [normalized(item.file), item]),
  );
  const expected = new Set([
    ...board.declared.get("music"),
    ...board.declared.get("sfx"),
  ]);
  for (const relative of expected) {
    const entry = entries.get(relative);
    if (!entry) {
      problems.push(`${relative}：缺少声音来源与授权记录。`);
      continue;
    }
    const absolute = path.resolve(project, relative);
    if (!fs.existsSync(absolute)) {
      problems.push(`${relative}：台账引用的声音文件不存在。`);
      continue;
    }
    if (entry.sha256 !== digest(fs.readFileSync(absolute))) problems.push(`${relative}：声音文件在授权记录后发生变化。`);
    if (!["commercial", "licensed", "original", "public-domain", "cc0"].includes(String(entry.license || "").toLowerCase())) {
      problems.push(`${relative}：license 必须明确为商用、已授权、原创、公版或 CC0。`);
    }
    if (!String(entry.source || "").trim()) problems.push(`${relative}：缺少来源说明。`);
    const evidence = String(entry.evidence || "").trim();
    if (!evidence) problems.push(`${relative}：缺少授权凭证或授权说明。`);
    else if (!/^https:\/\//i.test(evidence)) {
      const evidencePath = path.resolve(project, evidence);
      const evidenceRelative = path.relative(project, evidencePath);
      if (evidenceRelative === ".." || evidenceRelative.startsWith(`..${path.sep}`) || path.isAbsolute(evidenceRelative)) {
        problems.push(`${relative}：授权凭证路径必须位于项目目录内：${evidence}`);
      } else if (!fs.existsSync(evidencePath)) {
        problems.push(`${relative}：授权凭证文件不存在：${evidence}`);
      }
    }
  }
  if (board.declared.get("music").size > 0 && config.rights?.music !== true) problems.push("项目 rights.music 未确认，不能交付含音乐成片。");
  return problems;
}

export function writeAudioSourceLedger(project, note = "") {
  const board = boardAudio(project);
  const existing = readJson(path.join(project, "05_audio/audio-sources.json"), {});
  const known = new Map(
    [...(existing.music || []), ...(existing.sfx || [])]
      .filter((item) => item?.file)
      .map((item) => [normalized(item.file), item]),
  );
  const entries = (kind, root) => [...audioFiles(path.join(project, root)), ...board.declared.get(kind)]
    .map((item) => normalized(path.isAbsolute(item) ? path.relative(project, item) : item))
    .filter((relative, index, all) => relative && all.indexOf(relative) === index)
    .map((relative) => {
      const previous = known.get(relative) || {};
      const sha256 = digest(fs.readFileSync(path.resolve(project, relative)));
      const unchanged = previous.sha256 === sha256;
      return {
        file: relative,
        sha256,
        license: unchanged ? previous.license || "unconfirmed" : "unconfirmed",
        source: unchanged ? previous.source || "" : "",
        evidence: unchanged ? previous.evidence || "" : "",
      };
    });
  const ledger = {
    version: 1,
    generated_at: new Date().toISOString(),
    note: String(note || "").trim(),
    music: entries("music", "05_audio/music"),
    sfx: entries("sfx", "05_audio/sfx"),
  };
  const target = path.join(project, "05_audio/audio-sources.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(ledger, null, 2)}\n`);
  return ledger;
}
