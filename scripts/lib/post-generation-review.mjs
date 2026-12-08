import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function postReviewDir(project, shotId) {
  return path.join(path.resolve(project), "07_delivery/reviews/post-generation", shotId);
}

export function postReviewFile(project, shotId) {
  return path.join(postReviewDir(project, shotId), "review.json");
}

export const POST_GENERATION_LEDGER_REL = "07_delivery/reviews/post-generation-gate.json";

export function postGenerationLedgerFile(project) {
  return path.join(path.resolve(project), POST_GENERATION_LEDGER_REL);
}

export function readPostGenerationLedger(project) {
  try {
    const raw = JSON.parse(
      fs.readFileSync(postGenerationLedgerFile(project), "utf8").replace(/^\uFEFF/, ""),
    );
    return {
      schema_version: 1,
      updated_at: raw.updated_at || null,
      shots: raw.shots && typeof raw.shots === "object" ? raw.shots : {},
    };
  } catch {
    return { schema_version: 1, updated_at: null, shots: {} };
  }
}

export function writePostGenerationLedger(project, shotId, entry) {
  const ledger = readPostGenerationLedger(project);
  ledger.shots[String(shotId)] = {
    ...(ledger.shots[String(shotId)] || {}),
    ...entry,
    shot_id: String(shotId),
    updated_at: new Date().toISOString(),
  };
  ledger.updated_at = new Date().toISOString();
  const file = postGenerationLedgerFile(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
  return ledger.shots[String(shotId)];
}

export function readPostGenerationReview(project, shotId) {
  try {
    return JSON.parse(fs.readFileSync(postReviewFile(project, shotId), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/**
 * 只对“使用二次生成授权产生的 take”执行复审闸门。
 * 普通首次生成仍走原有 review 阶段，不扩大阻塞范围。
 */
export function postGenerationGateProblems(project) {
  const tasksFile = path.join(project, "06_video/video-tasks.json");
  let tasks = [];
  try {
    tasks = JSON.parse(fs.readFileSync(tasksFile, "utf8").replace(/^\uFEFF/, "")).tasks || [];
  } catch {
    return [];
  }
  const problems = [];
  for (const task of tasks) {
    const reviewed = readPostGenerationReview(project, task.shot_id);
    if (!task.repair_authorization_id && !reviewed) continue;
    if (!reviewed) {
      problems.push(`${task.shot_id}：修复生成后缺少局部复审记录（post-generation review）。`);
      continue;
    }
    if (reviewed.accepted !== true || !reviewed.accepted_by || !reviewed.accepted_at) {
      problems.push(`${task.shot_id}：修复生成后尚未完成人工验收。`);
    }
    const output = path.resolve(project, task.output_file || `06_video/clips/${task.shot_id}.mp4`);
    if (!fs.existsSync(output)) {
      problems.push(`${task.shot_id}：复审对应的视频不存在。`);
      continue;
    }
    if (reviewed.video_sha256 && reviewed.video_sha256 !== sha256File(output)) {
      problems.push(`${task.shot_id}：视频在复审后发生变化，原验收已失效。`);
    }
    if (reviewed.report?.summary?.blocking > 0) {
      problems.push(`${task.shot_id}：复审仍有 critical/high 问题，不能进入正式渲染。`);
    }
  }
  return problems;
}
