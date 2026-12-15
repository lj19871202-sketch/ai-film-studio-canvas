import fs from "node:fs";
import path from "node:path";
import { evidenceMatches, fileEvidence, readJson, clipFileOf } from "./evidence.mjs";
import { resolveShotVideoRoute, videoLink } from "./video-modes.mjs";
import { ref2vaLimits } from "./model-prompt-adapter.mjs";

export function seamLink(shot, route, previous, limits, task) {
  const budget = task?.reference_budget;
  const actual = limits || budget?.limits || (budget?.video?.limit != null
    ? { video: budget.video.limit, image: budget.image?.limit }
    : null);
  const usage = videoLink(shot, route, previous, actual);
  if (route !== "ref2va" || usage.error || (!usage.use && !usage.imageOnly)) return usage;
  const from = previous.shot_id;
  const entries = task?.reference_manifest?.entries || [];
  const images = task?.image_reference_files || entries.filter((entry) => entry.media === "image").map((entry) => entry.file);
  if (usage.imageOnly || usage.imageRelay) {
    if (!actual || !images.length || !images.every(Boolean) || task?.reference_video_file || task?.reference_video_from ||
        task?.reference_video_files?.length || entries.some((entry) => entry.media === "video")) {
      return { error: "缺少纯图参考记录或混入了视频参考" };
    }
    if (usage.imageRelay && (task.tail_frame_from !== from || images.length !== 1 || images[0] !== task.tail_frame_file)) {
      return { error: "单图接力没有绑定上一镜实际尾帧" };
    }
    return { ...usage, status: usage.imageRelay ? "image-relay" : "image-only", images };
  }
  if (task?.reference_video_from !== from || !task.reference_video_file || task.reference_video_use !== usage.videoUse) {
    return { error: `未按 ${usage.videoUse} 接入上一镜视频参考` };
  }
  return { ...usage, status: "reference" };
}

export function seamScope(project, timelineRel, shots) {
  const match = timelineRel.match(/^06_edit\/timeline-(E[A-Za-z0-9]+)\.json$/);
  return match ? shots.filter((shot) => String(shot.episode_id ?? 1) === String(Number(match[1].slice(1)))) : shots;
}

export function seamEvidenceFileOf(project, timelineRel) {
  const match = timelineRel.match(/^06_edit\/timeline-(E[A-Za-z0-9]+)\.json$/);
  return match ? `07_delivery/episodes/${match[1]}/seams/seam-report.json` : "07_delivery/seams/seam-report.json";
}

export function seamGateProblems(project, timelineRel, shots) {
  const config = readJson(path.join(project, "00_producer/project.json"), {});
  if (String(config.channels?.route || "").toUpperCase() !== "A") return [];
  const scoped = seamScope(project, timelineRel, shots);
  const limits = ref2vaLimits(config, readJson(path.join(project, config.plan_file || "00_producer/channel-plan.json")));
  const tasks = new Map((readJson(path.join(project, "06_video/video-tasks.json"))?.tasks || []).map((task) => [task.shot_id, task]));
  const expected = new Map();
  for (const [index, shot] of scoped.entries()) {
    const route = resolveShotVideoRoute(shot, config.segment_link_mode || "parallel");
    const previous = index > 0 ? scoped[index - 1] : null;
    const task = tasks.get(shot.shot_id);
    const use = seamLink(shot, route.route, previous, limits, task);
    if (use.error) return [`${shot.shot_id}：${use.error}。`];
    if (!use.use && !use.imageOnly) continue;
    const from = shot.link?.from || previous?.shot_id;
    if (!shot.shot_id || !from) continue;
    expected.set(`${from}->${shot.shot_id}`, { route: route.route, from, to: shot.shot_id, use, task });
  }
  if (!expected.size) return [];
  const reportRel = seamEvidenceFileOf(project, timelineRel);
  const report = readJson(path.resolve(project, reportRel));
  if (!report) return [`缺少当前接缝审计：${reportRel}；先运行 audit_seams.mjs。`];
  const problems = [];
  const boardRel = "04_storyboard/storyboard.json";
  const boardEvidence = { file: boardRel, sha256: fileEvidence(project, boardRel)?.sha256 };
  if (report.board?.sha256 !== boardEvidence.sha256 || report.timeline?.file !== timelineRel || !evidenceMatches(project, report.timeline, timelineRel)) {
    problems.push("接缝报告不是当前分镜/时间线的版本；重新运行 audit_seams.mjs。");
  }
  const rows = new Map((report.results || []).map((row) => [`${row.from}->${row.shot_id}`, row]));
  for (const [key, item] of expected) {
    const row = rows.get(key);
    if (!row) {
      problems.push(`${key}：接缝未审计。`);
      continue;
    }
    if (row.route !== item.route) problems.push(`${key}：接缝审计使用了错误模型路线。`);
    if (["fail", "review", "skipped"].includes(row.status)) {
      if (row.review_status !== "pass") problems.push(`${key}：接缝 ${row.status}，必须人工复核并记录为 pass，或先返工。`);
      if (row.review_status === "pass" && !String(row.review_note || "").trim()) problems.push(`${key}：人工接缝通过结论缺少具体看片依据。`);
    }
    for (const [side, id] of [["from", item.from], ["to", item.to]]) {
      const clip = clipFileOf(project, id);
      if (!clip || !evidenceMatches(project, row.clips?.[side], clip)) problems.push(`${key}：${id} 的片段在接缝审计后已变化，必须重新审计。`);
    }
    if (item.use.use && item.task?.upstream_sha256 && item.task.upstream_sha256 !== row.clips?.from?.sha256) problems.push(`${key}：接力使用的上游版本已变化。`);
    if (item.route === "ref2va") {
      if (row.status !== item.use.status || (row.reference_video_use || null) !== (item.use.videoUse || null) ||
          (row.reference_video_file || null) !== (item.task?.reference_video_file || null) ||
          JSON.stringify(row.images || []) !== JSON.stringify(item.use.images || [])) problems.push(`${key}：Ref2VA 接缝参考记录不匹配。`);
      if (row.review_status !== "pass") problems.push(`${key}：Ref2VA 连续性必须人工复核并记录为 pass。`);
      if (row.review_status === "pass" && !String(row.review_note || "").trim()) problems.push(`${key}：人工连续性通过结论缺少具体看片依据。`);
    }
  }
  return problems;
}
