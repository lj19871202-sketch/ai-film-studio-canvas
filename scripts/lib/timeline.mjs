import fs from "node:fs";
import path from "node:path";

export const REQUIRED_SHOT_FIELDS = [
  "shot_id",
  "duration",
  "source",
];

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"]);

/**
 * 找 05_assets/frames/<shot_id>.* 的首帧。技能默认写 .png，但用户自备或
 * 别的工具回灌的可能是 .jpg/.webp；只认 .png 会把已有画面误判成缺素材。
 */
export function findFrameFile(project, shotId) {
  if (!shotId) return null;
  for (const ext of IMAGE_EXTENSIONS) {
    const relative = `05_assets/frames/${shotId}${ext}`;
    const absolute = path.join(project, relative);
    if (fs.existsSync(absolute)) return { relative, absolute };
  }
  return null;
}

export function kindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  throw new Error(`不支持的素材类型：${file}`);
}

export function loadTimeline(file, baseDir = null) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const problems = [];

  if (!Array.isArray(raw.shots) || raw.shots.length === 0) {
    problems.push("shots 必须是非空数组");
  }
  if (!raw.output || typeof raw.output !== "string") {
    problems.push("缺少 output（输出文件名）");
  }

  const width = Number(raw.width || 1080);
  const height = Number(raw.height || 1920);
  const fps = Number(raw.fps || 30);
  if (!Number.isInteger(width) || width % 2 !== 0 || width < 240 || width > 4096) {
    problems.push(`width 必须是 240-4096 的偶数，当前 ${raw.width}`);
  }
  if (!Number.isInteger(height) || height % 2 !== 0 || height < 240 || height > 4096) {
    problems.push(`height 必须是 240-4096 的偶数，当前 ${raw.height}`);
  }
  if (!Number.isFinite(fps) || fps < 12 || fps > 120) {
    problems.push(`fps 必须在 12-120 之间，当前 ${raw.fps}`);
  }

  const seen = new Set();
  const base = baseDir ? path.resolve(baseDir) : path.dirname(path.resolve(file));
  const shots = (raw.shots || []).map((shot, index) => {
    const label = shot.shot_id || `#${index + 1}`;
    for (const field of REQUIRED_SHOT_FIELDS) {
      if (shot[field] === undefined || shot[field] === null || shot[field] === "") {
        problems.push(`${label} 缺少字段 ${field}`);
      }
    }
    if (shot.shot_id) {
      if (seen.has(shot.shot_id)) problems.push(`shot_id 重复：${shot.shot_id}`);
      seen.add(shot.shot_id);
    }
    const duration = Number(shot.duration);
    if (!Number.isFinite(duration) || duration < 0.2 || duration > 120) {
      problems.push(`${label} duration 必须在 0.2-120 秒之间`);
    }

    let source = null;
    let audio = shot.audio || null;
    if (shot.source) {
      const candidate = path.resolve(base, shot.source);
      if (!fs.existsSync(candidate)) {
        problems.push(`${label} 素材不存在：${candidate}`);
      } else {
        source = { path: candidate, kind: kindOf(candidate) };
      }
    }
    if (audio) {
      const candidate = path.resolve(base, audio);
      if (!fs.existsSync(candidate)) {
        problems.push(`${label} 音频不存在：${candidate}`);
        audio = null;
      } else {
        audio = candidate;
      }
    }

    const fit = shot.fit || "cover";
    if (!["cover", "contain"].includes(fit)) {
      problems.push(`${label} fit 只能是 cover / contain`);
    }
    const audioMode = shot.audio_mode || (audio ? "replace" : "mute");
    if (!["replace", "mute"].includes(audioMode)) {
      problems.push(
        `${label} audio_mode 只能是 replace / mute；视频原生声请先抽到 05_audio 再作为 audio 引用`,
      );
    }

    return {
      ...shot,
      duration,
      source,
      audio,
      audioMode,
      fit,
      fadeIn: Number(shot.fade_in || 0),
      fadeOut: Number(shot.fade_out || 0),
      sourceIn: Number(shot.source_in || 0),
      transition: shot.transition || null,
    };
  });

  const total = shots.reduce((sum, shot) => sum + shot.duration, 0);
  return { raw, shots, problems, width, height, fps, base, total };
}

export function shotPlan(shot, index) {
  return {
    index,
    shot_id: shot.shot_id,
    kind: shot.source?.kind,
    source: shot.source?.path,
    audio: shot.audio,
    duration: shot.duration,
    transition: shot.transition,
  };
}
