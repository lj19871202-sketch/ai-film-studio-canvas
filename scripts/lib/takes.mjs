import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 候选 take：每次成功生成都归档一份，不覆盖上一版。
 *
 * 时间线只读 06_video/clips/<shot_id>.mp4，所以“选中的 take”要复制回该路径；
 * takes 目录保留全部历史，便于对比、回滚和追溯。
 */
export const TAKES_ROOT = "06_video/takes";

export function takeDirOf(project, shotId) {
  return path.resolve(project, TAKES_ROOT, shotId);
}

export function nextTakeId(project, shotId) {
  const dir = takeDirOf(project, shotId);
  if (!fs.existsSync(dir)) return "take-01";
  const used = fs
    .readdirSync(dir)
    .map((name) => /^take-(\d+)\.mp4$/i.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]));
  const next = used.length ? Math.max(...used) + 1 : 1;
  return `take-${String(next).padStart(2, "0")}`;
}

export function archiveTake({ project, shotId, sourceAbs, meta = {} }) {
  const dir = takeDirOf(project, shotId);
  fs.mkdirSync(dir, { recursive: true });
  const takeId = nextTakeId(project, shotId);
  const relative = `${TAKES_ROOT}/${shotId}/${takeId}.mp4`;
  const absolute = path.resolve(project, relative);
  fs.copyFileSync(sourceAbs, absolute);
  return {
    take_id: takeId,
    file: relative,
    created_at: new Date().toISOString(),
    bytes: fs.statSync(absolute).size,
    sha256: crypto.createHash("sha256").update(fs.readFileSync(absolute)).digest("hex"),
    ...meta,
  };
}

export function selectTake({ project, shotId, takeId, takes = [] }) {
  const take = takes.find((item) => item.take_id === takeId);
  if (!take) {
    throw new Error(`${shotId} 没有 take "${takeId}"；现有：${takes.map((item) => item.take_id).join(" / ") || "无"}`);
  }
  const source = path.resolve(project, take.file);
  if (!fs.existsSync(source)) {
    throw new Error(`${shotId}/${takeId} 的片段文件不存在：${take.file}`);
  }
  const target = path.resolve(project, `06_video/clips/${shotId}.mp4`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  return {
    ...take,
    selected: true,
    selected_at: new Date().toISOString(),
    output_file: `06_video/clips/${shotId}.mp4`,
  };
}
