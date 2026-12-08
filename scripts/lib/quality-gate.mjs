import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Quality Engine 的正式渲染闸门。
 *
 * project.json:
 *   "quality_engine": { "gate": "off" | "repaired" | "required" }
 *
 * - off：不检查；
 * - repaired（默认）：只检查使用二次生成授权产生的新 Take；
 * - required：所有已有视频片段的镜头都必须有当前视频的复审报告。
 */

const CLIP_EXTENSIONS = ["mp4", "mov", "webm", "mkv"];

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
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
      return { relative: relative.replaceAll("\\", "/"), absolute };
    }
  }
  return null;
}

export function qualityGateMode(project) {
  const config = readJson(path.join(path.resolve(project), "00_producer/project.json"), {});
  const mode = String(config.quality_engine?.gate || "repaired").toLowerCase();
  return ["off", "repaired", "required"].includes(mode) ? mode : "repaired";
}

export function qualityGateProblems(project, shots = null) {
  const root = path.resolve(project);
  const mode = qualityGateMode(root);
  if (mode === "off") return [];

  const tasks = readJson(path.join(root, "06_video/video-tasks.json"), { tasks: [] })?.tasks || [];
  const taskById = new Map(
    tasks.filter((task) => task?.shot_id).map((task) => [String(task.shot_id), task]),
  );
  const board = readJson(path.join(root, "04_storyboard/storyboard.json"), null);
  const boardShots = (Array.isArray(board) ? board : board?.shots) || [];
  const rows = Array.isArray(shots) && shots.length ? shots : boardShots;

  const problems = [];
  for (const shot of rows) {
    const shotId = String(shot?.shot_id || "");
    if (!shotId) continue;
    const task = taskById.get(shotId) || {};
    const clip = clipOf(root, shotId, task);
    if (!clip) continue;

    const repaired =
      Boolean(task.repair_authorization_id) ||
      task?.clip_fingerprint?.source === "approved_repair_prompt";
    if (mode === "repaired" && !repaired) continue;

    const reportFile = path.join(root, "07_delivery/reviews/reports", `${shotId}.json`);
    const report = readJson(reportFile, null);
    if (!report) {
      problems.push(`${shotId}：缺少质量复审报告；先运行 review_with_codex.mjs 或 review_batch.mjs --run。`);
      continue;
    }
    if (report.generation_authorized !== false) {
      problems.push(`${shotId}：复审报告不得授权生成。`);
    }
    if (!Array.isArray(report.issues) || !Number.isInteger(report?.summary?.blocking)) {
      problems.push(`${shotId}：复审报告结构不完整（缺 issues 或 summary.blocking）。`);
    } else if (report.summary.blocking > 0) {
      problems.push(`${shotId}：复审仍有 critical/high 问题（${report.summary.blocking}），不能进入正式渲染。`);
    }
    if (report.video_sha256 && report.video_sha256 !== sha256File(clip.absolute)) {
      problems.push(`${shotId}：视频在复审后发生变化，原复审结果已失效。`);
    }
  }
  return problems;
}
