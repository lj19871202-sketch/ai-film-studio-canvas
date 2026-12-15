import fs from "node:fs";
import path from "node:path";
import { readJson } from "./canvas-runtime.mjs";

/**
 * Ref2VA 音频参考：逐镜显式声明才启用。
 *
 * 台词本来走后期配音，如果默认把 TTS 塞进视频生成，会多花一次钱，
 * 还可能让模型自己发声、和后期音轨打架。所以这里只认分镜里的
 * `shot.audio_reference`，没有声明就返回 null，不生成任何音频节点。
 */
export const AUDIO_REFERENCE_USES = {
  timbre: "音色参考：只借说话人的音色、音高与语气质感，不复制台词内容。",
  continuation: "声音延续：承接参考音频末尾的语速、气息与情绪，不从新起句。",
  lipsync: "口型对齐：按这段参考音频的真实语音节奏张嘴、闭合与停顿，嘴形只跟随音频，不由模型自由发挥。",
};

const MIME_BY_EXT = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};

export function mimeForAudio(file) {
  return MIME_BY_EXT[path.extname(String(file || "")).toLowerCase()] || "audio/mpeg";
}

export function resolveShotAudioReference(project, shot) {
  const list = resolveShotAudioReferences(project, shot);
  if (list.error) return { error: list.error };
  return list.references[0] || null;
}

function resolveOne(project, raw) {
  const spec = typeof raw === "string" ? { file: raw } : raw;
  const declared = String(spec?.file || spec?.path || "").trim();
  const lineId = String(spec?.line_id || "").trim();
  const candidates = declared ? [declared] : [];
  if (!declared && lineId) {
    // 配音输出已统一为 mp3，但真人替换或旧项目可能保留 wav/m4a。
    const manifest = readJson(path.join(project, "05_audio/voice-manifest.json"), null);
    const manifestFile = (manifest?.lines || []).find((line) => String(line?.line_id) === lineId)?.file;
    if (manifestFile) candidates.push(String(manifestFile));
    for (const extension of ["mp3", "wav", "m4a"]) candidates.push(`05_audio/voice/${lineId}.${extension}`);
  }
  if (!candidates.length) {
    return { error: "audio_reference 需要 file 或 line_id" };
  }
  const file = candidates.find((candidate) => fs.existsSync(path.isAbsolute(candidate) ? candidate : path.resolve(project, candidate)));
  if (!file) {
    return { error: `音频参考不存在：${declared || lineId}` };
  }
  const abs = path.isAbsolute(file) ? file : path.resolve(project, file);
  const rel = path.relative(project, abs).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { error: `音频参考必须放在项目目录内：${declared || lineId}` };
  }
  const use = AUDIO_REFERENCE_USES[String(spec?.use || "").trim()]
    ? String(spec.use).trim()
    : "timbre";
  return {
    file: rel, rel, abs, use, mimeType: mimeForAudio(abs),
    ...(lineId ? { line_id: lineId } : {}),
    ...(spec.speaker_id ? { speaker_id: String(spec.speaker_id).trim() } : {}),
  };
}

/**
 * 一个镜头可挂多段音频参考：模型声明 audioReference:N 时最多接 N 段。
 * 顺序就是提示词里 Audio 1..N 的顺序，每段各自声明用途。
 */
export function resolveShotAudioReferences(project, shot) {
  const raw = shot?.audio_reference;
  if (!raw) return { references: [], total: 0 };
  const items = Array.isArray(raw) ? raw : [raw];
  const references = [];
  for (const item of items) {
    const resolved = resolveOne(project, item);
    if (resolved.error) return { references: [], total: 0, error: resolved.error };
    references.push(resolved);
  }
  return { references, total: references.length };
}
