import fs from "node:fs";
import path from "node:path";
import { evidenceMatches, fileEvidence, readJson, clipFileOf } from "./evidence.mjs";
import { previousOutputUsage, resolveShotVideoRoute } from "./video-modes.mjs";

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
  const expected = new Map();
  for (const [index, shot] of scoped.entries()) {
    const route = resolveShotVideoRoute(shot, config.segment_link_mode || "parallel");
    const previous = index > 0 ? scoped[index - 1] : null;
    const use = previousOutputUsage(shot, route.route, previous);
    if (!use.use) continue;
    const from = shot.link?.from || previous?.shot_id;
    if (!shot.shot_id || !from) continue;
    expected.set(`${from}->${shot.shot_id}`, { route: route.route, from, to: shot.shot_id });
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
    if (item.route === "fl2va") {
      for (const side of [["from", item.from], ["to", item.to]]) {
        const clip = clipFileOf(project, side[1]);
        if (!clip || !evidenceMatches(project, row.clips?.[side[0]], clip)) problems.push(`${key}：${side[1]} 的片段在接缝审计后已变化，必须重新审计。`);
      }
    } else if (item.route === "ref2va") {
      if (row.status !== "reference") problems.push(`${key}：Ref2VA 未记录上一镜视频参考。`);
      if (row.status === "reference" && row.review_status !== "pass") problems.push(`${key}：Ref2VA 连续性必须人工复核并记录为 pass。`);
      if (row.review_status === "pass" && !String(row.review_note || "").trim()) problems.push(`${key}：人工连续性通过结论缺少具体看片依据。`);
      const clip = clipFileOf(project, item.from);
      if (!clip || !evidenceMatches(project, row.clips?.from, clip)) problems.push(`${key}：上一镜视频在参考审计后已变化，必须重新审计。`);
    }
  }
  return problems;
}
