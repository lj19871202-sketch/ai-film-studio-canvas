import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, probeDuration, run } from "./ffmpeg.mjs";

/**
 * 按实际可用片段的起点和时长抽取证据，保留原片时间码。
 */

export function reviewFrameDir(project, shotId) {
  return path.join(path.resolve(project), "07_delivery/reviews/contexts", String(shotId), "frames");
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function extractReviewFrames({
  project,
  shotId,
  video,
  ffmpeg,
  ffprobe,
  percents = [10, 50, 90],
  duration = 0,
  offset = 0,
  outDir = reviewFrameDir(project, shotId),
}) {
  if (!video || !fs.existsSync(video)) {
    return { frames: [], error: "视频不存在，未抽帧" };
  }
  try {
    duration ||= probeDuration(video, ffprobe);
  } catch (error) {
    return { frames: [], error: `读取视频时长失败：${error.message}` };
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    return { frames: [], error: "视频时长无效，未抽帧" };
  }
  ensureDir(outDir);
  const frames = [];
  for (const percent of percents) {
    const at = Number((offset + (duration * percent) / 100).toFixed(3));
    const target = path.join(outDir, `frame-${String(percent).padStart(2, "0")}.jpg`);
    fs.rmSync(target, { force: true });
    run(
      ffmpeg,
      [
        "-y", "-hide_banner", "-loglevel", "error",
        "-ss", String(at), "-i", video, "-frames:v", "1", "-q:v", "2", target,
      ],
      { allowFail: true },
    );
    if (!fs.existsSync(target) || fs.statSync(target).size === 0) {
      return { frames, error: `${percent}% 抽帧失败` };
    }
    frames.push({
      kind: "review_frame",
      percent,
      time: at,
      file: path.relative(path.resolve(project), target).replaceAll("\\", "/"),
      sha256: sha256File(target),
    });
  }
  return { frames, error: null };
}
