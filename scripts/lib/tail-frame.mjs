import fs from "node:fs";
import path from "node:path";
import { ensureDir, findFfmpeg, run } from "./ffmpeg.mjs";

const TAIL_GUARD_SEC = 0.05;

/**
 * 计算“可用段”的最后一帧时间。
 *
 * 生成片段可能带 handle_in 片头余量，成片从 handle_in 开始取 shot.duration，
 * 所以尾帧不能直接抽片段最后一帧，而是 handle_in + duration 再回退一帧保护。
 */
export function usableTailTime({ clipDuration, shotDuration, handleIn = 0 }) {
  const total = Number(clipDuration || 0);
  const shot = Number(shotDuration || 0);
  if (!Number.isFinite(total) || total <= 0) {
    throw new Error("片段时长无效，无法抽尾帧");
  }
  if (!Number.isFinite(shot) || shot <= 0) {
    throw new Error("镜头时长无效，无法抽尾帧");
  }
  const wanted = Number(handleIn || 0) + shot - TAIL_GUARD_SEC;
  return Math.max(0, Math.min(wanted, total - TAIL_GUARD_SEC));
}

/**
 * 从片段抽取一帧 PNG。只读视频、写图片，不发起任何生成。
 */
export function extractTailFrame({ clip, out, time, ffmpeg = null }) {
  if (!fs.existsSync(clip)) throw new Error(`找不到上一镜片段：${clip}`);
  const bin = ffmpeg || findFfmpeg();
  ensureDir(path.dirname(out));
  if (fs.existsSync(out)) fs.rmSync(out);
  run(bin, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    Number(time).toFixed(3),
    "-i",
    clip,
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgb24",
    "-y",
    out,
  ]);
  if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
    throw new Error(`尾帧抽取失败，未生成文件：${out}`);
  }
  return out;
}

/** 项目内的尾帧固定落在 05_assets/frames/<上一镜ID>_tail.png。 */
export function tailFramePath(project, previousShotId) {
  return path.join(project, "05_assets/frames", `${previousShotId}_tail.png`);
}

/** Ref2VA 的参考视频固定落在 05_assets/tail-clips/<上一镜ID>_tail.mp4。 */
export function tailClipPath(project, previousShotId) {
  return path.join(project, "05_assets/tail-clips", `${previousShotId}_tail.mp4`);
}

/**
 * 从上一镜可用段末尾截取一段视频参考。
 * 只读上一镜片段、写本地参考片段，不发起任何生成。
 */
export function extractTailClip({
  clip,
  out,
  endTime,
  seconds = 3,
  ffmpeg = null,
}) {
  if (!fs.existsSync(clip)) throw new Error(`找不到上一镜片段：${clip}`);
  const bin = ffmpeg || findFfmpeg();
  const wantedEnd = Number(endTime);
  const wantedSeconds = Number(seconds);
  if (!Number.isFinite(wantedEnd) || wantedEnd <= 0) {
    throw new Error("Ref2VA 参考视频结束时间无效");
  }
  if (!Number.isFinite(wantedSeconds) || wantedSeconds <= 0) {
    throw new Error("Ref2VA 参考视频时长无效");
  }
  const start = Math.max(0, wantedEnd - wantedSeconds);
  const duration = Math.max(0.1, wantedEnd - start);
  ensureDir(path.dirname(out));
  if (fs.existsSync(out)) fs.rmSync(out);
  run(bin, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    start.toFixed(3),
    "-i",
    clip,
    "-t",
    duration.toFixed(3),
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    "-y",
    out,
  ]);
  if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
    throw new Error(`Ref2VA 参考视频截取失败，未生成文件：${out}`);
  }
  return {
    path: out,
    start: Number(start.toFixed(3)),
    duration: Number(duration.toFixed(3)),
  };
}
