import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 路线 B（首帧运镜）样张闸门。
 *
 * 路线 B 不需要视频模型，所以没有任何“生成失败”会自然拦住量产；如果
 * 代表镜头没先验过，问题会等到整片渲染完才暴露：运镜幅度过大、字幕挡脸、
 * 静态图撑不住时长、配音与画面不同步。这里把“先做 2–3 个代表镜头小样”
 * 从文档约定变成脚本闸门：
 *
 * 1. `sample_route_b.mjs` 从**整片时间线**里挑代表镜头，生成
 *    `06_edit/b-route-sample.json` 与 `07_delivery/b-sample/` 样张素材。
 * 2. agent 必须真的看过样张，再用 `--mark "S001=pass,S004=fail"`
 *    写结论，不能只凭“渲染成功”自动通过。
 * 3. 样张镜头集合或时间线内容一变，指纹就变，旧结论自动失效。
 * 4. `build_timeline.mjs` / `render_film.mjs` / `auto_film.mjs` 在正式出片前
 *    检查结论：未确认、有失败项、或结论早于当前分镜，直接退出码 2。
 *
 * 只读分镜与样张素材，不调用模型、不产生费用。
 */

export const SAMPLE_MIN_SHOTS = 2;
export const SAMPLE_MAX_SHOTS = 3;

export const SAMPLE_FILE_REL = "06_edit/b-route-sample.json";
export const SAMPLE_DIR_REL = "07_delivery/b-sample";

/**
 * 按集出片时每集是独立时间线，样张结论也必须分开：第 1 集通过不能
 * 顺带放行第 2 集。主片时间线沿用无后缀的默认路径。
 */
export function sampleSuffixOf(timelineRel = "06_edit/timeline.json") {
  const base = path.basename(String(timelineRel));
  const match = base.match(/^timeline(?:-([A-Za-z0-9]+))?\.json$/i);
  if (!match) return "";
  return match[1] ? `-${match[1].toUpperCase()}` : "";
}

export function readJsonFile(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

export function routeOf(project) {
  const config = readJsonFile(path.join(project, "00_producer/project.json"), {}) || {};
  return String(config.channels?.route || "").trim().toUpperCase();
}

export function isRouteB(project) {
  return routeOf(project) === "B";
}

/**
 * 样张代表镜头。
 *
 * 先按“是否有对白、是否长镜、运镜是否激进”打分，保证样张覆盖最容易被
 * 静态图运镜放大的风险，而不是简单取前三镜。都同分时按分镜顺序取，
 * 让结果可复现。
 */
export function pickSampleShots(shots = [], { limit = SAMPLE_MAX_SHOTS } = {}) {
  const scored = shots.map((shot, index) => {
    const reasons = [];
    let score = 0;
    const hasDialogue =
      Boolean(shot.dialogue_ids?.length || shot.line_id || shot.dialogue_id || shot.audio) ||
      Boolean(shot.native_dialogue);
    if (hasDialogue) {
      score += 4;
      reasons.push("含对白/口型");
    }
    const motion = String(shot.motion || "static");
    if (motion !== "static") {
      score += 3;
      reasons.push(`运镜 ${motion}`);
    }
    const duration = Number(shot.duration || 0);
    if (duration >= 5) {
      score += 2;
      reasons.push(`长镜 ${duration.toFixed(1)}s`);
    }
    const cueCount = Array.isArray(shot.subtitles) ? shot.subtitles.length : 0;
    if (cueCount) {
      score += 1;
      reasons.push("含字幕");
    }
    return { shot_id: String(shot.shot_id || ""), index, score, reasons };
  });
  // 代表镜头必须真的覆盖不同风险：先取最高分，再从其余镜头里补
  // 一个“不同运镜/不同有无对白”的镜头，避免 3 镜全是同一类。
  const ordered = [...scored].sort((a, b) => b.score - a.score || a.index - b.index);
  const picked = [];
  for (const item of ordered) {
    if (picked.length >= limit) break;
    if (!item.shot_id) continue;
    if (picked.length === 0) {
      picked.push(item);
      continue;
    }
    const shot = shots[item.index];
    const distinct = picked.some((previous) => {
      const before = shots[previous.index];
      const beforeDialogue = Boolean(
        before.dialogue_ids?.length || before.line_id || before.dialogue_id || before.audio,
      );
      const nowDialogue = Boolean(
        shot.dialogue_ids?.length || shot.line_id || shot.dialogue_id || shot.audio,
      );
      return (
        String(before.motion || "static") !== String(shot.motion || "static") ||
        beforeDialogue !== nowDialogue
      );
    });
    if (distinct) picked.push(item);
  }
  // 可选镜头不足时，按分数补齐，但至少要有 SAMPLE_MIN_SHOTS 个。
  for (const item of ordered) {
    if (picked.length >= Math.min(limit, SAMPLE_MIN_SHOTS)) break;
    if (item.shot_id && !picked.some((previous) => previous.shot_id === item.shot_id)) {
      picked.push(item);
    }
  }
  return picked
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((item) => ({
      shot_id: item.shot_id,
      index: item.index,
      reasons: item.reasons.length ? item.reasons : ["代表镜头"],
    }));
}

/**
 * 样张指纹：镜头集合、镜头内容、时间线关键字段任何一项变了，
 * 之前的人工结论就不能再代表当前版本。
 */
export function sampleFingerprint(timeline, shotIds = []) {
  const wanted = new Set(shotIds);
  const shots = (timeline?.shots || [])
    .filter((shot) => wanted.has(String(shot.shot_id || "")))
    .map((shot) => ({
      shot_id: shot.shot_id,
      duration: Number(shot.duration || 0),
      source: String(shot.source || ""),
      source_in: Number(shot.source_in || 0),
      motion: String(shot.motion || "static"),
      transition: String(shot.transition || "cut"),
      fit: String(shot.fit || "cover"),
      audio: shot.audio || null,
      audio_at: Number(shot.audio_at || 0),
      subtitles: shot.subtitles || [],
    }));
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ shot_ids: [...shotIds].sort(), shots }))
    .digest("hex")
    .slice(0, 16);
}

export function sampleFileOf(project, timelineRel = "06_edit/timeline.json") {
  const suffix = sampleSuffixOf(timelineRel);
  return path.join(
    project,
    `06_edit/b-route-sample${suffix}.json`,
  );
}

export function sampleDirOf(project, timelineRel = "06_edit/timeline.json") {
  const suffix = sampleSuffixOf(timelineRel);
  return path.join(project, `07_delivery/b-sample${suffix}`);
}

/**
 * 闸门判定。
 *
 * `timeline` 传当前**整片**时间线；样张记录必须存在、镜头数在 2–3 之间、
 * 每个样张镜头都有 pass 结论、且指纹与当前时间线一致。
 */
export function sampleGateProblems(project, timeline, timelineRel = "06_edit/timeline.json") {
  if (!isRouteB(project)) return [];
  const sampleFile = sampleFileOf(project, timelineRel);
  const sample = readJsonFile(sampleFile);
  if (!sample) {
    return [
      `路线 B 还没做样张：先在整片时间线上跑 sample_route_b.mjs，` +
        `看完 ${path.relative(project, sampleDirOf(project, timelineRel)).replaceAll("\\", "/")}/ 后用 --mark "S001=pass" 记录结论。`,
    ];
  }
  const shots = Array.isArray(sample.shots) ? sample.shots : [];
  if (shots.length < SAMPLE_MIN_SHOTS || shots.length > SAMPLE_MAX_SHOTS) {
    return [
      `路线 B 样张镜头数是 ${shots.length}，必须在 ${SAMPLE_MIN_SHOTS}–${SAMPLE_MAX_SHOTS} 个之间；` +
        "重跑 sample_route_b.mjs 重新选镜。",
    ];
  }
  const pending = shots.filter((shot) => shot.status !== "pass").map((shot) => shot.shot_id);
  if (pending.length) {
    return [
      `路线 B 样张还有 ${pending.length} 镜未通过：${pending.join("、")}。` +
        '看完样张后用 --mark "S001=pass,S004=pass" 记录；失败项先改分镜/运镜再重做样张。',
    ];
  }
  const shotIds = shots.map((shot) => String(shot.shot_id));
  if (sample.fingerprint !== sampleFingerprint(timeline, shotIds)) {
    return [
      "路线 B 样张结论已过期：样张镜头或时间线在上次确认后改过。" +
        "重跑 sample_route_b.mjs，重新看片并记录结论。",
    ];
  }
  return [];
}

export function assertRouteBSample(
  project,
  timeline,
  { context = "整片渲染", timelineRel = "06_edit/timeline.json" } = {},
) {
  const problems = sampleGateProblems(project, timeline, timelineRel);
  if (problems.length) {
    throw new Error(
      `路线 B 样张闸门未通过，不能${context}：\n${problems.map((item) => `- ${item}`).join("\n")}`,
    );
  }
}

