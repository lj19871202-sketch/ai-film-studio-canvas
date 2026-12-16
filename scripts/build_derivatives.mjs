#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { loadTimeline } from "./lib/timeline.mjs";
import { productionGateProblems } from "./lib/production-gate.mjs";
import { qualityGateProblems } from "./lib/quality-gate.mjs";
import { masterContentAcceptanceProblems } from "./lib/content-acceptance.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/build_derivatives.mjs --project <项目目录> [选项]

从主片时间线做二次剪辑，输出 90 秒亮点与 3–5 分钟预告。不重新生成画面。

  --timeline <文件>          主片时间线，默认 06_edit/timeline.json
  --storyboard <文件>        分镜，默认 04_storyboard/storyboard.json
  --target <highlight|trailer|all>  默认 all
  --highlight-seconds <秒>   亮点目标时长，默认 90（允许 60–180）
  --trailer-seconds <秒>     预告目标时长，默认 210（必须 180–300）
  --reveal-ending            预告允许使用最后 5% 的结局镜头（默认不剧透）
  --plan-only                只选镜、写时间线，不渲染
  --allow-skip               主片素材不足时跳过并退出 0
  --force                    覆盖已有衍生时间线与成片
  --interval <秒>            QC 联系表间隔，默认 4`);
  process.exit(0);
}
for (const flag of ["project", "timeline", "storyboard", "target", "highlight-seconds", "trailer-seconds", "interval"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
if (!args.project) {
  console.error(`用法：node scripts/build_derivatives.mjs --project <项目目录> [选项]

从主片时间线做二次剪辑，不重新生成画面。

  --timeline <文件>          主片时间线，默认 06_edit/timeline.json
  --target <highlight|trailer|all>  默认 all
  --highlight-seconds <秒>   亮点目标时长，默认 90（允许 60–180）
  --trailer-seconds <秒>     预告目标时长，默认 210（必须 180–300）
  --reveal-ending            预告允许使用最后 5% 的结局镜头（默认不剧透）
  --plan-only                只选镜、写时间线，不渲染
  --allow-skip               主片素材不足时跳过并退出 0（供 auto_film 使用）
  --force                    覆盖已有衍生时间线与成片
  --interval <秒>            QC 联系表间隔，默认 4`);
  process.exit(1);
}

const project = path.resolve(String(args.project));
const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const timelineFile = path.resolve(project, args.timeline || "06_edit/timeline.json");
const storyboardFile = path.resolve(project, args.storyboard || "04_storyboard/storyboard.json");
const targetMode = String(args.target || "all");
if (!["all", "highlight", "trailer", "亮点", "预告"].includes(targetMode)) {
  console.error(`--target 只能是 all / highlight / trailer，收到 "${targetMode}"。`);
  process.exit(1);
}
const wantHighlight = targetMode === "all" || targetMode === "highlight" || targetMode === "亮点";
const wantTrailer = targetMode === "all" || targetMode === "trailer" || targetMode === "预告";
const planOnly = Boolean(args["plan-only"]);
const allowSkip = Boolean(args["allow-skip"]);
const force = Boolean(args.force);
const revealEnding = Boolean(args["reveal-ending"]);
if (!planOnly) {
  const gate = productionGateProblems(project, { context: "衍生交付" });
  gate.problems.push(...qualityGateProblems(project, "render", timelineFile));
  for (const item of gate.warnings) console.warn(`提示：${item}`);
  if (gate.problems.length) {
    console.error(`正式生产闸门未通过：\n${gate.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
  const sourceProblems = masterContentAcceptanceProblems(project, timelineFile);
  if (sourceProblems.length) {
    console.error(`主片内容验收未通过，不能生成衍生交付：\n${sourceProblems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
}

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    console.error(`JSON 解析失败：${file}\n${error.message}`);
    process.exit(1);
  }
}

const master = loadTimeline(timelineFile, project);
if (master.problems.length) {
  console.error("主片时间线未通过校验：");
  for (const problem of master.problems) console.error(`- ${problem}`);
  process.exit(2);
}
const rawShots = master.raw.shots || [];
const boardRaw = readJson(storyboardFile, {});
const boardShots = (Array.isArray(boardRaw) ? boardRaw : boardRaw?.shots) || [];
const metadata = new Map(boardShots.filter((shot) => shot?.shot_id).map((shot) => [shot.shot_id, shot]));

let sourceCursor = 0;
const sourceShots = rawShots.map((shot, index) => {
  const duration = Number(shot.duration);
  const item = {
    shot,
    index,
    start: sourceCursor,
    end: sourceCursor + duration,
    duration,
    meta: metadata.get(shot.shot_id) || {},
  };
  sourceCursor += duration;
  return item;
});
const sourceTotal = sourceCursor;
if (Math.abs(sourceTotal - master.total) > 0.05) {
  console.error(`主片时间线时长不一致：镜头合计 ${sourceTotal.toFixed(2)}s，加载器计算 ${master.total.toFixed(2)}s。`);
  process.exit(2);
}

function normalizeRelative(file) {
  if (!file) return file;
  const absolute = path.isAbsolute(String(file)) ? String(file) : path.resolve(project, String(file));
  return path.relative(project, absolute).replaceAll("\\", "/");
}

function textOf(item) {
  const meta = item.meta || {};
  return [
    meta.story_goal,
    meta.action,
    meta.mid_state,
    meta.end_state,
    meta.subtitle,
    meta.notes,
    meta.card?.title,
    meta.card?.footer,
    item.shot.notes,
  ]
    .filter(Boolean)
    .join(" ");
}

function scoreShot(item, spec) {
  const text = textOf(item);
  const reasons = [];
  let score = 1;
  const add = (value, reason) => {
    score += value;
    reasons.push(reason);
  };

  if (item.shot.audio || (item.shot.subtitles || []).length) add(2.2, "有台词/字幕");
  if (item.meta.evidence_id) add(1.8, "证据节点");
  if ((item.meta.reveal_to || []).length) {
    add(spec.spoilerSafe ? 0.5 : 2, spec.spoilerSafe ? "信息揭示（降权）" : "信息揭示");
  }
  if (/(真相|证据|揭|发现|反转|冲突|拒绝|威胁|失去|选择|决定|对峙|反击|打脸|崩溃|追|逃|危险|秘密|背叛|吻|哭|笑|爆)/.test(text)) {
    add(2.4, "强事件/情绪词");
  }
  if (/(过渡|空镜|环境介绍|走路|沉默|插入|转场|铺垫)/.test(text)) add(-1.2, "过渡镜头");
  if (/\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(String(item.shot.source || ""))) add(0.6, "已有动态片段");
  if (item.duration >= 2 && item.duration <= 8) add(0.5, "镜头长度合适");

  const at = sourceTotal > 0 ? item.start / sourceTotal : 0;
  if (at < 0.1) add(2.8, "开场钩子区");
  else if (at < 0.3) add(1, "前段建立区");
  if (at >= 0.45 && at < 0.7) add(1.8, "中段升级区");
  if (at >= 0.75 && at < 0.94) add(2.2, "后段兑现区");
  if (at >= 0.94) add(2.5, "结尾钩子区");

  return { score, reasons };
}

function bestOf(items, spec) {
  return items
    .map((item) => ({ ...item, ...scoreShot(item, spec) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)[0] || null;
}

function hasTimedContentInside(item, limit) {
  const end = item.start + limit - 0.15;
  const items = [
    ...(master.raw.dialogue || []),
    ...(master.raw.sfx || []),
  ];
  return items.some((entry) => {
    const at = Number(entry.at || 0);
    return at >= item.start && at < end;
  });
}

function trimToTarget(selected, target) {
  let total = selected.reduce((sum, item) => sum + item.newDuration, 0);
  let over = total - target;
  if (over <= 0.15) return total;
  const fromEnd = selected.slice().sort((left, right) => right.index - left.index);
  for (const item of fromEnd) {
    if (over <= 0.15) break;
    if (item.shot.audio) continue;
    if (hasTimedContentInside(item, item.newDuration)) continue;
    const room = Math.max(0, item.newDuration - 1.2);
    const cut = Math.min(room, over);
    if (cut <= 0.05) continue;
    item.newDuration = Number((item.newDuration - cut).toFixed(3));
    over -= cut;
  }
  return selected.reduce((sum, item) => sum + item.newDuration, 0);
}

function assignRole(position, index, total, versionName) {
  if (index === 0) return "hook";
  if (index === 1) return "setup";
  if (index === total - 1) return versionName === "trailer" ? "cliffhanger" : "payoff";
  if (position >= 0.7) return "turn";
  if (position >= 0.35) return "escalation";
  return "setup";
}

function selectVersion(name, spec) {
  if (sourceTotal < spec.min) {
    return {
      ok: false,
      reason: `主片总长 ${sourceTotal.toFixed(2)}s，不足 ${spec.min}s，无法不重复素材地生成${spec.label}。`,
    };
  }
  const scored = sourceShots.map((item) => ({ ...item, ...scoreShot(item, spec) }));
  const maxIndex = spec.spoilerSafe
    ? Math.max(0, scored.length - 1 - Math.max(1, Math.floor(scored.length * 0.05)))
    : scored.length - 1;
  const eligible = scored.filter((item) => item.index <= maxIndex);
  const openPool = eligible.filter((item) => item.index < Math.max(2, Math.ceil(eligible.length * 0.12)));
  const endPool = eligible.filter(
    (item) => item.index >= Math.floor(eligible.length * 0.62) && item.index <= maxIndex,
  );
  const opening = bestOf(openPool.length ? openPool : eligible.slice(0, 1), spec);
  const ending =
    bestOf(endPool.filter((item) => item.index !== opening?.index), spec) ||
    bestOf(eligible.filter((item) => item.index !== opening?.index), spec);
  if (!opening || !ending) {
    return { ok: false, reason: "无法找到开场与结尾锚点。" };
  }

  const selected = [];
  const selectedIds = new Set();
  const add = (item) => {
    if (!item || selectedIds.has(item.index)) return;
    selectedIds.add(item.index);
    selected.push({ ...item, newDuration: item.duration });
  };
  add(opening);
  add(ending);
  let total = selected.reduce((sum, item) => sum + item.newDuration, 0);

  const candidates = scored
    .filter(
      (item) =>
        !selectedIds.has(item.index) &&
        item.index > opening.index &&
        item.index < ending.index,
    )
    .sort((left, right) => right.score - left.score || left.index - right.index);

  for (const cap of [2, Number.POSITIVE_INFINITY]) {
    for (const candidate of candidates) {
      if (total >= spec.target) break;
      if (selectedIds.has(candidate.index)) continue;
      if (total + candidate.duration > spec.max) continue;
      const key = candidate.meta.scene_id || candidate.meta.beat_id || `scene-${candidate.index}`;
      const sameKey = selected.filter(
        (item) => (item.meta.scene_id || item.meta.beat_id || `scene-${item.index}`) === key,
      ).length;
      if (sameKey >= cap) continue;
      add(candidate);
      total += candidate.duration;
    }
    if (total >= spec.min) break;
  }

  total = trimToTarget(selected, spec.target);
  if (total < spec.min) {
    return {
      ok: false,
      reason: `${spec.label}只能选到 ${total.toFixed(2)}s，低于最低 ${spec.min}s；主片可复用镜头不足。`,
    };
  }
  if (total > spec.max + 0.05) {
    return {
      ok: false,
      reason: `${spec.label}选到 ${total.toFixed(2)}s，超过上限 ${spec.max}s。`,
    };
  }

  selected.sort((left, right) => left.index - right.index);
  const selectedPlan = selected.map((item, index) => {
    const position = selected.length <= 1 ? 0 : index / (selected.length - 1);
    return {
      order: index + 1,
      shot_id: item.shot.shot_id,
      episode_id: item.meta.episode_id ?? null,
      scene_id: item.meta.scene_id ?? null,
      beat_id: item.meta.beat_id ?? null,
      role: assignRole(position, index, selected.length, name),
      source_start: Number(item.start.toFixed(3)),
      source_end: Number(item.end.toFixed(3)),
      duration: Number(item.newDuration.toFixed(3)),
      trimmed: Number((item.duration - item.newDuration).toFixed(3)),
      score: Number(item.score.toFixed(2)),
      reasons: item.reasons,
    };
  });
  const scenes = new Set(selectedPlan.map((item) => item.scene_id).filter(Boolean));
  const warnings = [];
  if (scenes.size < 2) {
    warnings.push("所选镜头只来自一个场景；若是有意的单场景短片可忽略，否则人工补选空间变化。");
  }
  if (selectedPlan.length < (name === "trailer" ? 8 : 4)) {
    warnings.push("所选镜头数量偏少，节奏可能依赖长镜头；必须看片复核。");
  }

  return {
    ok: true,
    plan: {
      label: spec.label,
      target_seconds: spec.target,
      min_seconds: spec.min,
      max_seconds: spec.max,
      spoiler_safe: spec.spoilerSafe,
      source_duration: Number(sourceTotal.toFixed(3)),
      selected_duration: Number(total.toFixed(3)),
      selected_shots: selectedPlan.length,
      distinct_scenes: scenes.size,
      selections: selectedPlan,
      warnings,
    },
    selected,
  };
}

function mapTimed(items, segments, kind) {
  const mapped = [];
  let dropped = 0;
  for (const item of items || []) {
    if (!item || item[kind] === undefined) continue;
    const at = Number(item.at || 0);
    const segment = segments.find((entry) => at >= entry.sourceStart && at < entry.sourceEnd);
    if (!segment) {
      dropped += 1;
      continue;
    }
    const next = {
      ...item,
      at: Number((segment.targetStart + (at - segment.sourceStart)).toFixed(3)),
    };
    if (item.end !== undefined) {
      const span = Math.max(0, Number(item.end) - at);
      next.end = Number(Math.min(segment.targetEnd, next.at + span).toFixed(3));
    }
    mapped.push(next);
  }
  return { mapped, dropped };
}

function mapSubtitles(items, segments) {
  const mapped = [];
  let dropped = 0;
  for (const cue of items || []) {
    const start = Number(cue.start ?? 0);
    const end = Number(cue.end ?? start + 2.5);
    const segment = segments.find((entry) => start >= entry.sourceStart && start < entry.sourceEnd);
    if (!segment || end <= start) {
      dropped += 1;
      continue;
    }
    const localStart = segment.targetStart + (start - segment.sourceStart);
    const localEnd = Math.min(segment.targetEnd, localStart + (end - start));
    if (localEnd <= localStart) {
      dropped += 1;
      continue;
    }
    mapped.push({
      ...cue,
      start: Number(localStart.toFixed(3)),
      end: Number(localEnd.toFixed(3)),
    });
  }
  return { mapped, dropped };
}

function buildTimelineFor(versionName, selectedPlan, selectedItems, outputRel, timelineRel) {
  const segments = [];
  const shots = [];
  let targetCursor = 0;
  for (const [index, item] of selectedItems.entries()) {
    const duration = Number(item.newDuration.toFixed(3));
    const sourceStart = item.start;
    const sourceEnd = item.start + duration;
    const next = {
      ...item.shot,
      source: normalizeRelative(item.shot.source),
      duration,
      fade_in: index === 0 ? Math.max(0.25, Number(item.shot.fade_in || 0)) : Number(item.shot.fade_in || 0),
      fade_out:
        index === selectedItems.length - 1
          ? Math.max(0.5, Number(item.shot.fade_out || 0))
          : Number(item.shot.fade_out || 0),
    };
    if (next.audio) next.audio = normalizeRelative(next.audio);
    next.subtitles = (next.subtitles || [])
      .filter((cue) => cue?.text && Number(cue.start ?? 0) < duration)
      .map((cue) => ({
        ...cue,
        end: Math.min(duration - 0.05, Math.max(Number(cue.start ?? 0) + 0.1, Number(cue.end ?? duration - 0.05))),
      }));
    shots.push(next);
    segments.push({
      shotId: item.shot.shot_id,
      sourceStart,
      sourceEnd,
      targetStart: targetCursor,
      targetEnd: targetCursor + duration,
    });
    targetCursor += duration;
  }

  const dialogue = mapTimed(master.raw.dialogue, segments, "at");
  const sfx = mapTimed(master.raw.sfx, segments, "at");
  const subtitles = mapSubtitles(master.raw.subtitles, segments);
  const music = master.raw.music
    ? {
        ...master.raw.music,
        at: 0,
        fade_in: Number(master.raw.music.fade_in ?? 0.8),
        fade_out: Number(master.raw.music.fade_out ?? 1.5),
      }
    : null;

  const timeline = {
    title: `${master.raw.title || path.basename(project)} · ${selectedPlan.label}`,
    width: master.width,
    height: master.height,
    fps: master.fps,
    output: outputRel,
    subtitle: master.raw.subtitle || undefined,
    derivative_of: path.relative(project, timelineFile).replaceAll("\\", "/"),
    shots,
    dialogue: dialogue.mapped,
    sfx: sfx.mapped,
    subtitles: subtitles.mapped,
    music,
  };
  ensureDir(path.dirname(path.resolve(project, timelineRel)));
  fs.writeFileSync(path.resolve(project, timelineRel), `${JSON.stringify(timeline, null, 2)}\n`, "utf8");
  const check = loadTimeline(path.resolve(project, timelineRel), project);
  if (check.problems.length) {
    console.error(`${selectedPlan.label}时间线未通过校验：`);
    for (const problem of check.problems) console.error(`- ${problem}`);
    process.exit(2);
  }
  selectedPlan.timeline = timelineRel;
  selectedPlan.output = outputRel;
  selectedPlan.dropped_audio_events = dialogue.dropped + sfx.dropped;
  selectedPlan.dropped_global_subtitles = subtitles.dropped;
  return timeline;
}

function timelineHasAudio(timeline) {
  const shotAudio = (timeline.shots || []).some(
    (shot) => shot.audio && shot.audio_mode !== "mute",
  );
  const dialogue = (timeline.dialogue || []).some((line) => line.source && !line.mute);
  const sfx = (timeline.sfx || []).some((item) => item.source);
  return shotAudio || dialogue || sfx || Boolean(timeline.music?.source);
}

function runStep(name, script, extra) {
  const bin = path.join(skillDir, "scripts", script);
  console.log(`\n=== ${name} ===`);
  const result = spawnSync(
    process.execPath,
    [bin, "--project", project, ...extra],
    { stdio: "inherit", windowsHide: true },
  );
  if (result.status !== 0) {
    console.error(`${name}失败，已停止。`);
    process.exit(result.status || 1);
  }
}

const highlightSeconds = Number(args["highlight-seconds"] ?? 90);
const trailerSeconds = Number(args["trailer-seconds"] ?? 210);
if (!Number.isFinite(highlightSeconds) || highlightSeconds < 60 || highlightSeconds > 180) {
  console.error(`--highlight-seconds 必须在 60–180 之间，收到 "${args["highlight-seconds"]}"。`);
  process.exit(1);
}
if (!Number.isFinite(trailerSeconds) || trailerSeconds < 180 || trailerSeconds > 300) {
  console.error(`--trailer-seconds 必须在 180–300 之间，收到 "${args["trailer-seconds"]}"。`);
  process.exit(1);
}

const specs = [];
if (wantHighlight) {
  specs.push({
    name: "highlight",
    label: "90秒亮点",
    target: highlightSeconds,
    min: Math.max(60, highlightSeconds * 0.95),
    max: Math.min(180, highlightSeconds * 1.05),
    spoilerSafe: false,
    timelineRel: "06_edit/derivatives/highlight-90s.json",
    outputRel: "07_delivery/highlight-90s.mp4",
    versionDirRel: "07_delivery/derivatives/highlight-90s",
    renderReportRel: "06_edit/derivatives/render-highlight.json",
  });
}
if (wantTrailer) {
  specs.push({
    name: "trailer",
    label: "3-5分钟预告",
    target: trailerSeconds,
    min: 180,
    max: 300,
    spoilerSafe: !revealEnding,
    timelineRel: "06_edit/derivatives/trailer-3-5min.json",
    outputRel: "07_delivery/trailer-3-5min.mp4",
    versionDirRel: "07_delivery/derivatives/trailer-3-5min",
    renderReportRel: "06_edit/derivatives/render-trailer.json",
  });
}

const planFile = path.join(project, "07_delivery/derivatives/selection.json");
const deliverables = [
  planFile,
  ...specs.map((spec) => path.resolve(project, spec.timelineRel)),
  ...specs.map((spec) => path.resolve(project, spec.outputRel)),
];
if (!force) {
  const existing = deliverables.filter((file) => fs.existsSync(file));
  if (existing.length) {
    console.error("以下衍生交付已存在，确认覆盖请加 --force：");
    for (const file of existing) console.error(`- ${file}`);
    process.exit(1);
  }
}

const plan = {
  generated_at: new Date().toISOString(),
  source_timeline: path.relative(project, timelineFile).replaceAll("\\", "/"),
  source_duration: Number(sourceTotal.toFixed(3)),
  source_shots: sourceShots.length,
  target: targetMode,
  versions: {},
};

for (const spec of specs) {
  const result = selectVersion(spec.name, spec);
  if (!result.ok) {
    plan.versions[spec.name] = {
      label: spec.label,
      skipped: true,
      reason: result.reason,
    };
    console.warn(`跳过${spec.label}：${result.reason}`);
    continue;
  }
  plan.versions[spec.name] = result.plan;
  buildTimelineFor(
    spec.name,
    result.plan,
    result.selected,
    spec.outputRel,
    spec.timelineRel,
  );
}

const available = Object.values(plan.versions).filter((version) => !version.skipped);
if (available.length === 0) {
  ensureDir(path.dirname(planFile));
  fs.writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  const skippedLines = [
    "# 衍生交付选镜",
    "",
    `- 主片时间线：\`${plan.source_timeline}\``,
    `- 主片总长：${plan.source_duration.toFixed(2)}s / ${plan.source_shots} 镜`,
    "",
  ];
  for (const version of Object.values(plan.versions)) {
    skippedLines.push(`## ${version.label}（跳过）`, "", `- ${version.reason}`, "");
  }
  fs.writeFileSync(
    path.join(path.dirname(planFile), "selection.md"),
    `${skippedLines.join("\n")}\n`,
    "utf8",
  );
  if (allowSkip) {
    console.warn("主片素材不足，已跳过衍生交付；主片不受影响。");
    process.exit(0);
  }
  console.error("没有任何衍生版本可生成；主片素材不足。");
  process.exit(2);
}
ensureDir(path.dirname(planFile));
fs.writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");

const planLines = [
  "# 衍生交付选镜",
  "",
  `- 主片时间线：\`${plan.source_timeline}\``,
  `- 主片总长：${plan.source_duration.toFixed(2)}s / ${plan.source_shots} 镜`,
  "",
];
for (const version of available) {
  planLines.push(
    `## ${version.label}`,
    "",
    `- 目标：${version.target_seconds}s；实际：${version.selected_duration}s；镜头：${version.selected_shots}`,
    `- 剧透保护：${version.spoiler_safe ? "开" : "关"}`,
    "",
    "| # | 镜头 | 集 | 场景 | 角色 | 时长 | 得分 | 选镜理由 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const item of version.selections) {
    planLines.push(
      `| ${item.order} | ${item.shot_id} | ${item.episode_id ?? "-"} | ${item.scene_id ?? "-"} | ${item.role} | ${item.duration}s | ${item.score} | ${item.reasons.join("、") || "-"} |`,
    );
  }
  if (version.warnings.length) {
    planLines.push("", "风险：");
    for (const warning of version.warnings) planLines.push(`- ${warning}`);
  }
  planLines.push("");
}
for (const [name, version] of Object.entries(plan.versions)) {
  if (!version.skipped) continue;
  planLines.push(`## ${version.label}（跳过）`, "", `- ${version.reason}`, "");
}
planLines.push(
  "> 自动选镜只看可字段化的位置、对白、证据和事件词；它不能判断表演好坏或完整的剧透边界。",
  "> 发布前必须看片，确认开场 3 秒、镜头因果、信息暴露和结尾钩子。",
  "",
);
fs.writeFileSync(path.join(path.dirname(planFile), "selection.md"), `${planLines.join("\n")}\n`, "utf8");
console.log(`选镜方案：${planFile}`);

if (!planOnly) {
  for (const spec of specs) {
    const version = plan.versions[spec.name];
    if (!version || version.skipped) continue;
    const timeline = readJson(path.resolve(project, spec.timelineRel));
    const versionDir = path.resolve(project, spec.versionDirRel);
    ensureDir(versionDir);
    runStep(`${version.label}渲染`, "render_film.mjs", [
      "--timeline",
      spec.timelineRel,
      "--output",
      spec.outputRel,
      "--srt",
      `${spec.versionDirRel}/subtitles.srt`,
      "--ass",
      `${spec.versionDirRel}/subtitles.ass`,
      "--report",
      spec.renderReportRel,
    ]);
    runStep(`${version.label}质检`, "qc_video.mjs", [
      "--file",
      spec.outputRel,
      "--timeline",
      spec.timelineRel,
      "--out",
      spec.versionDirRel,
      "--interval",
      String(args.interval || 4),
      "--cuts",
      ...(timelineHasAudio(timeline) ? [] : ["--allow-silent"]),
    ]);
    runStep(`${version.label}内容验收清单`, "review_content.mjs", [
      "--film", spec.outputRel,
      "--timeline", spec.timelineRel,
      "--qc", `${spec.versionDirRel}/qc-report.json`,
      "--init",
    ]);
    runStep(`${version.label}发布包`, "build_publish_kit.mjs", [
      "--film",
      spec.outputRel,
      "--timeline",
      spec.timelineRel,
      "--out",
      spec.versionDirRel,
      "--qc",
      `${spec.versionDirRel}/qc-report.json`,
      "--report",
      spec.renderReportRel,
      "--srt",
      `${spec.versionDirRel}/subtitles.srt`,
    ]);
  }
}

console.log("\n=== 衍生交付 ===");
for (const version of available) {
  console.log(`${version.label}：${path.resolve(project, version.output)}`);
  console.log(`  选镜：${version.selected_shots} 镜 / ${version.selected_duration}s`);
  if (!planOnly) {
    console.log(`  质检：${path.resolve(project, "07_delivery/derivatives", version.output.includes("highlight") ? "highlight-90s" : "trailer-3-5min", "qc-report.md")}`);
  }
}
for (const [name, version] of Object.entries(plan.versions)) {
  if (version.skipped) console.log(`${version.label}：跳过（${version.reason}）`);
}
console.log("自动选镜只能作为剪辑初稿；发布前必须按 selection.md 看片复核。");
