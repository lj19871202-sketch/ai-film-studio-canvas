import fs from "node:fs";
import path from "node:path";
import { digest, readJson } from "./canvas-runtime.mjs";
import { seriesScopes } from "./episode-scope.mjs";

const file = (project, relative) => path.join(project, relative);
const normalized = (value) => String(value || "").replaceAll("\\", "/");

function readObject(project, relative, fallback = {}) {
  return readJson(file(project, relative), fallback);
}

function dialogueLines(project, scope) {
  const lines = new Set();
  const directFiles = [];
  const board = readObject(project, "04_storyboard/storyboard.json", { shots: [] });
  for (const shot of scope?.shots || (Array.isArray(board) ? board : board.shots) || []) {
    if (shot.native_dialogue === true) continue;
    if (shot.voice_file) directFiles.push(String(shot.voice_file));
    const ids = shot.line_id
      ? [shot.line_id]
      : Array.isArray(shot.dialogue_ids)
        ? shot.dialogue_ids
        : shot.dialogue_id
          ? [shot.dialogue_id]
          : [];
    for (const id of ids) if (id) lines.add(String(id));
  }
  for (const line of board.dialogue || []) {
    if (scope && line?.episode_id != null && Number(line.episode_id) !== Number(scope.id.slice(1))) continue;
    if (line?.source) directFiles.push(String(line.source));
  }
  return { lineIds: [...lines].sort(), directFiles };
}

function projectRelativeFile(project, value) {
  const absolute = path.resolve(project, value);
  const relative = normalized(path.relative(project, absolute));
  if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return null;
  return { absolute, relative };
}

export function resolveVoiceFile(project, lineId, manifest = null) {
  manifest ||= readObject(project, "05_audio/voice-manifest.json", null);
  const item = (manifest?.lines || []).find((line) => String(line?.line_id) === lineId);
  const declared = item?.file ? projectRelativeFile(project, item.file) : null;
  if (declared && fs.existsSync(declared.absolute)) return declared;
  for (const extension of ["mp3", "wav", "m4a"]) {
    const candidate = projectRelativeFile(project, `05_audio/voice/${lineId}.${extension}`);
    if (candidate && fs.existsSync(candidate.absolute)) return candidate;
  }
  return null;
}

export function audioReadiness(project, scope = null) {
  const scriptFile = file(project, "02_script/script.json");
  const scriptSha256 = fs.existsSync(scriptFile) ? digest(fs.readFileSync(scriptFile)) : null;
  const { lineIds, directFiles } = dialogueLines(project, scope);
  const script = scope && readObject(project, "02_script/script.json");
  const ids = new Set(lineIds);
  const lines = scope ? (Array.isArray(script) ? script : script?.lines || []).filter(line => ids.has(String(line.line_id))) : [];
  const lineHash = scope ? digest(lines) : scriptSha256;
  if (!lineIds.length && !directFiles.length) {
    return { needed: false, problems: [], fingerprint: digest({ scriptSha256: lineHash, lines: [], files: [] }), files: [] };
  }

  const manifest = readObject(project, "05_audio/voice-manifest.json", null);
  const problems = [];
  if (lineIds.length && !manifest) problems.push("缺少 05_audio/voice-manifest.json；先生成配音并记录真实时长。");
  if (lineIds.length && manifest) {
    if (manifest.script_sha256) {
      const unchanged = scope && lines.length === ids.size && lines.every(line => manifest.lines?.find(item => item.line_id === line.line_id)?.line_sha256 === digest(line));
      if (manifest.script_sha256 !== scriptSha256 && !unchanged) problems.push("配音清单对应的剧本已过期；按当前 script.json 更新配音清单。");
    } else {
      const scriptMtime = fs.existsSync(scriptFile) ? fs.statSync(scriptFile).mtimeMs : 0;
      const manifestTime = Date.parse(manifest.generated_at || "") || (fs.existsSync(file(project, "05_audio/voice-manifest.json"))
        ? fs.statSync(file(project, "05_audio/voice-manifest.json")).mtimeMs
        : 0);
      if (!manifestTime || manifestTime < scriptMtime) problems.push("旧配音清单无法证明对应当前剧本；重新生成或刷新配音清单。");
    }
  }

  const files = [];
  for (const lineId of lineIds) {
    const resolved = resolveVoiceFile(project, lineId, manifest);
    const item = (manifest?.lines || []).find((line) => String(line?.line_id) === lineId);
    const line = lines.find(entry => String(entry.line_id) === lineId);
    if (scope && item?.line_sha256 && (!line || digest(line) !== item.line_sha256)) problems.push(`${lineId}：配音台词已变化，需要重新核对。`);
    if (!resolved) {
      problems.push(`${lineId}：缺少配音文件；先运行 build_voice.mjs 或 build_voice_api.mjs。`);
      continue;
    }
    if (!Number.isFinite(Number(item?.duration)) || Number(item.duration) <= 0) {
      problems.push(`${lineId}：配音清单缺少有效真实时长；刷新 voice-manifest.json。`);
    }
    const sha256 = digest(fs.readFileSync(resolved.absolute));
    if (item?.sha256 && item.sha256 !== sha256) problems.push(`${lineId}：配音文件在清单生成后发生变化；刷新配音清单并重新试听。`);
    files.push({ line_id: lineId, file: resolved.relative, sha256, duration: Number(item?.duration) || null });
  }
  for (const raw of directFiles) {
    const resolved = projectRelativeFile(project, raw);
    if (!resolved || !fs.existsSync(resolved.absolute)) {
      problems.push(`分镜 voice_file 不存在或越出项目目录：${raw}`);
      continue;
    }
    files.push({ file: resolved.relative, sha256: digest(fs.readFileSync(resolved.absolute)) });
  }
  const fingerprint = digest({
    scriptSha256: lineHash,
    storyboardSha256: scope ? digest([scope.id, scope.shots]) : fs.existsSync(file(project, "04_storyboard/storyboard.json"))
      ? digest(fs.readFileSync(file(project, "04_storyboard/storyboard.json")))
      : null,
    files,
  });
  return { needed: true, problems, fingerprint, files };
}

export function voiceAcceptanceProblems(project, scope = null) {
  const readiness = audioReadiness(project, scope);
  if (!readiness.needed) return [];
  const global = readObject(project, "05_audio/voice-acceptance.json", null);
  const record = scope ? readObject(project, `05_audio/voice-acceptance/${scope.id}.json`, null) : global;
  if (scope && global?.note && global.confirmed_at && global.subject_sha256 === audioReadiness(project).fingerprint) return readiness.problems;
  if (!scope && !readiness.problems.length && global?.subject_sha256 !== readiness.fingerprint &&
      readObject(project, "00_producer/canvas-workflow.json")?.episodes) {
    return [...seriesScopes(project).values()].flatMap(unit => voiceAcceptanceProblems(project, unit).map(problem => `${unit.id}：${problem}`));
  }
  const problems = [...readiness.problems];
  if (!record) return [...problems, "缺少配音整批试听确认；运行 voice_acceptance.mjs --approve --note \"<试听依据>\"。"];
  if (record.subject_sha256 !== readiness.fingerprint) problems.push("配音试听确认已过期：剧本、分镜或音频文件发生变化，需重新试听。");
  if (!String(record.note || "").trim() || !record.confirmed_at) problems.push("配音试听确认缺少说明或确认时间。");
  return problems;
}
