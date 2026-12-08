import fs from "node:fs";
import path from "node:path";
import {
  buildReviewContext,
  readStoryboard,
  readVideoTasks,
  writeReviewContext,
} from "./review-context.mjs";

/**
 * 批量审核发现。
 *
 * 只读扫描分镜与视频任务，逐镜生成受限上下文；默认不调用模型。
 * 相邻镜头写进 packet，用于连续性判断，但不把整部影片塞进上下文。
 */

const CLIP_EXTENSIONS = ["mp4", "mov", "webm", "mkv"];
const COMPLETED_STATES = new Set(["success", "succeeded", "completed", "complete"]);

function cleanId(value, index) {
  const id = String(value || "").trim();
  return id || `S${String(index + 1).padStart(3, "0")}`;
}

function clipOf(project, shotId, task) {
  const candidates = [];
  if (task?.output_file) candidates.push(String(task.output_file));
  for (const extension of CLIP_EXTENSIONS) {
    candidates.push(`06_video/clips/${shotId}.${extension}`);
  }
  for (const relative of candidates) {
    const absolute = path.resolve(project, relative);
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) {
      return relative.replaceAll("\\", "/");
    }
  }
  return null;
}

export function discoverReviewShots(project) {
  const root = path.resolve(project);
  const { shots } = readStoryboard(root);
  if (!shots.length) {
    throw new Error("找不到分镜镜头：需要 04_storyboard/storyboard.json 的 shots 数组。");
  }
  const tasks = readVideoTasks(root);
  const taskById = new Map(
    tasks.filter((task) => task?.shot_id).map((task) => [String(task.shot_id), task]),
  );
  return shots.map((shot, index) => {
    const shotId = cleanId(shot.shot_id, index);
    const task = taskById.get(shotId) || {};
    const clip = clipOf(root, shotId, task);
    const status = String(task.status || "").toLowerCase();
    const completed = Boolean(clip) || COMPLETED_STATES.has(status);
    return {
      shot,
      shot_id: shotId,
      sequence_index: index,
      task,
      clip,
      status: status || (clip ? "clip_found" : "missing_clip"),
      completed,
      previous_shot_id: index > 0 ? cleanId(shots[index - 1].shot_id, index - 1) : null,
      next_shot_id: index + 1 < shots.length ? cleanId(shots[index + 1].shot_id, index + 1) : null,
    };
  });
}

export function buildReviewBatch(project, { maxShots = 50, includeIncomplete = false } = {}) {
  if (!Number.isInteger(maxShots) || maxShots < 1 || maxShots > 200) {
    throw new Error("maxShots 必须是 1–200 的整数");
  }
  const root = path.resolve(project);
  const discovered = discoverReviewShots(root);
  const selected = discovered
    .filter((item) => includeIncomplete || item.completed)
    .slice(0, maxShots);

  const manifest = {
    schema_version: 1,
    created_at: new Date().toISOString(),
    project: path.basename(root),
    source: "04_storyboard/storyboard.json",
    total_discovered: discovered.length,
    selected_count: selected.length,
    skipped_incomplete: discovered.filter((item) => !item.completed).map((item) => item.shot_id),
    skipped_over_limit: discovered
      .filter((item) => includeIncomplete || item.completed)
      .slice(maxShots)
      .map((item) => item.shot_id),
    continuity_pairs: [],
    items: [],
    safety: {
      generation_authorized: false,
      execution_authorized: false,
      auto_repair: false,
      human_approval_required: true,
    },
  };

  const seen = new Set();
  for (const item of selected) {
    const context = buildReviewContext(root, item.shot_id, {
      includeNeighbors: true,
      extractFrames: false,
    });
    const file = writeReviewContext(root, context);
    manifest.items.push({
      shot_id: item.shot_id,
      context: path.relative(root, file).replaceAll("\\", "/"),
      clip: item.clip,
      status: item.status,
      completed: item.completed,
      references: context.references.length,
      evidence: context.evidence.length,
      previous_shot_id: item.previous_shot_id,
      next_shot_id: item.next_shot_id,
      sequence_index: item.sequence_index,
    });
    if (item.previous_shot_id && !seen.has(`${item.previous_shot_id}->${item.shot_id}`)) {
      seen.add(`${item.previous_shot_id}->${item.shot_id}`);
      manifest.continuity_pairs.push({
        from: item.previous_shot_id,
        to: item.shot_id,
      });
    }
  }

  const output = path.join(root, "07_delivery/reviews/review-batch.json");
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return {
    manifest,
    output: path.relative(root, output).replaceAll("\\", "/"),
  };
}

export function reviewBatchReportFileOf(project, shotId) {
  return path.join(path.resolve(project), "07_delivery/reviews/reports", `${shotId}.json`);
}
