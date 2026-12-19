import fs from "node:fs";
import path from "node:path";
import { assertCanvasBoardFresh } from "./canvas-board.mjs";
import { channelGate, storyboardContractProblems } from "./channel-gate.mjs";
import { creationGateProblems } from "./creation-gates.mjs";
import { enforceDirectingGates } from "./directing-gates.mjs";
import { mustHitProblems, referenceProblems } from "./shot-quality.mjs";

export function productionGateProblems(project, { context = "正式生产", boardFile = null, episode = null } = {}) {
  const problems = [];
  const warnings = [];
  const gate = channelGate(project);
  if (!gate.confirmed || gate.missing.length) {
    problems.push(
      `输出渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：${context}前必须先选定路线与模型。`,
    );
  }
  const creation = creationGateProblems(project, gate.config);
  problems.push(...creation.problems);
  warnings.push(...creation.warnings);

  const file = boardFile || path.join(project, "04_storyboard/storyboard.json");
  let board = null;
  try {
    board = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    problems.push(`找不到或无法解析分镜：${path.relative(project, file)}`);
    return { problems, warnings, board: null, shots: [], config: gate.config };
  }
  const allShots = (Array.isArray(board) ? board : board.shots) || [];
  const shots = episode === null ? allShots : allShots.filter(shot => Number(shot.episode_id ?? 1) === episode);
  if (!shots.length) problems.push("分镜没有镜头。");
  problems.push(...storyboardContractProblems(board, gate.config, project));
  const tasksFile = path.join(project, "06_video/video-tasks.json");
  const tasks = fs.existsSync(tasksFile)
    ? JSON.parse(fs.readFileSync(tasksFile, "utf8").replace(/^\uFEFF/, ""))
    : { tasks: [] };
  const taskMap = new Map((tasks.tasks || []).map((task) => [String(task.shot_id), task]));
  for (const shot of shots) {
    const task = taskMap.get(String(shot.shot_id));
    if (task?.clip_stale) {
      problems.push(`${shot.shot_id}：${task.clip_stale_reason || "片段已过期，必须重生成"}`);
    }
  }
  problems.push(...referenceProblems(project, shots));
  // 路线 A 在统一视频审核中逐项核实 MUST-HIT，首帧记录仍独立留存。
  problems.push(...mustHitProblems(project, shots));
  const directing = enforceDirectingGates(project, allShots, { context });
  problems.push(...directing.problems);
  warnings.push(...directing.warnings);
  try {
    assertCanvasBoardFresh(project, { context });
  } catch (error) {
    problems.push(error.message);
  }
  return { problems, warnings, board, shots, config: gate.config };
}

export function missingRouteAClips(project, shots) {
  return shots.filter((shot) => {
    const shotId = String(shot.shot_id || "");
    return !shotId || !["mp4", "mov", "webm", "mkv"].some((ext) =>
      fs.existsSync(path.join(project, "06_video/clips", `${shotId}.${ext}`)),
    );
  });
}
