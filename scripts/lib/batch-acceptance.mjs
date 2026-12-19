import path from "node:path";
import { hash, planReview, policy, qualityDir, read, validFrames, write } from "./quality-media.mjs";

export const stateFile = `${qualityDir}/index.json`;
export const batchEnabled = root => String(read(root, "00_producer/project.json")?.channels?.route).toUpperCase() === "A";
const now = () => new Date().toISOString();
const human = by => typeof by === "string" && by.trim() && !/^(ai|codex|assistant|system|auto|bot|chatgpt)$/i.test(by.trim());
export function loadIndex(root) {
  const saved = read(root, stateFile);
  if (!saved) return null;
  const { state_sha256, ...state } = saved;
  if (state.schema !== 2 || hash(state) !== state_sha256) throw new Error("统一验收索引损坏，请恢复可信备份");
  return state;
}
export function saveIndex(root, state) {
  write(root, stateFile, { ...state, state_sha256: hash(state) });
  return state;
}

// 一次导入旧人审凭证，不继承旧自动通过、授权或旧审核策略。旧文件始终只读。
export function migrateQuality(root, plan) {
  const current = loadIndex(root);
  if (current) return current;
  const project = plan.config.project_id || path.basename(path.resolve(root));
  const state = { schema: 2, project, episodes: {}, events: [], assisted: false, migration: { at: now(), candidates: {}, unverified: [] } };
  const old = read(root, "07_delivery/reviews/batch-acceptance.json");
  if (old) {
    const { state_sha256, ...data } = old;
    if (hash(data) !== state_sha256 || data.project !== project) throw new Error("旧批审台账损坏或项目不匹配，请核对备份");
  }
  const post = read(root, "07_delivery/reviews/post-generation-gate.json");
  if (plan.config.quality_engine) state.migration.ignored_legacy_config = true;
  for (const row of plan.rows) {
    const id = row.shot_id;
    const prior = old?.rows?.find(r => r.shot_id === id);
    const report = read(root, `07_delivery/reviews/reports/${id}.json`);
    const event = old?.events?.slice().reverse().find(e => e.decisions?.some(d => d.shot_id === id));
    const local = read(root, `07_delivery/reviews/post-generation/${id}/review.json`);
    const { route, video_model, video_model_fl2va, video_model_ref2va, video_generation_resolution } = plan.config.channels;
    const i = row.index;
    const digest = hash([old?.policy, row.aspect, plan.config.resolution, route, video_model, video_model_fl2va, video_model_ref2va,
      video_generation_resolution, plan.config.production_profile?.video_generation_resolution, row.refs.slice(0, 6), plan.shots[i-1], row.shot, plan.shots[i+1],
      plan.tasks.find(t => t.shot_id === id), row.video.relative, row.video.sha256, row.prompt.sha256]);
    let approval;
    if (prior && old.policy?.version === 1 && !old.breaker && !old.screening_pending && old.decisions?.[id] === "pass" && event?.decisions.some(d => d.shot_id === id && d.result === "pass") &&
        prior.input_sha256 === digest && prior.report_sha256 === hash(report) && report?.shot_id === id && report.screening?.input_sha256 === digest &&
        report.video_sha256 === row.video.sha256 && report.prompt_sha256 === row.prompt.sha256 && !prior.blocking) {
      approval = { by: event.by, at: event.at, note: event.note };
    }
    if (local?.accepted && local.shot_id === id && local.video_sha256 === row.video.sha256 && local.report?.prompt_sha256 === row.prompt.sha256 &&
        local.report?.summary?.blocking === 0 && !prior && local.report?.screening?.input_sha256 === digest) {
      approval = { by: local.accepted_by, at: local.accepted_at, note: local.acceptance_note };
    }
    if (approval && human(approval.by) && approval.note?.trim() && Date.parse(approval.at) && !old?.breaker && !row.shot.must_hit?.length &&
        (!post?.shots?.[id] || post.shots[id].status === "accepted" && post.shots[id].video_sha256 === row.video.sha256)) {
      state.migration.candidates[id] = { ...approval, result: "pass", version: row.version, migrated: true };
    } else if (prior || local || report || post?.shots?.[id]) state.migration.unverified.push(id);
    if (old?.breaker || prior || local || post?.shots?.[id]) {
      const ep = state.episodes[row.episode] ||= { episode: row.episode, rows: [], decisions: {}, failures: [] };
      if (old?.breaker) ep.breaker = { scope: "project", at: now(), shot_id: old.breaker.shot_id, reports: [] };
      if (!state.migration.candidates[id] && (old?.decisions?.[id] === "reject" || old?.decisions?.[id] === "major" || prior?.blocking || local || post?.shots?.[id])) {
        (ep.migration_review ||= []).push(id);
      }
    }
  }
  state.events.push({ type: "migration", at: now(), imported: Object.keys(state.migration.candidates), unverified: state.migration.unverified });
  return saveIndex(root, state);
}

export function sampleIds(rows, seed) {
  return ["medium", "low"].flatMap(level => {
    const candidates = rows.filter(row => row.level === level);
    const rank = row => hash([seed, level, row.shot_id]);
    return candidates.sort((a, b) => rank(a).localeCompare(rank(b))).slice(0, Math.ceil(candidates.length * policy[level])).map(row => row.shot_id);
  });
}

export function verdict(row, report) {
  const ai = report?.screening;
  if (report?.shot_id !== row.shot_id || !report.report_id || report.video_sha256 !== row.video.sha256 || report.prompt_sha256 !== row.prompt.sha256 ||
      report.generation_authorized !== false || report.execution_authorized !== false || !Array.isArray(report.issues) || !Number.isInteger(report.summary?.blocking) ||
      ai?.input_sha256 !== row.input || ai.hard_check?.passed !== true || !Array.isArray(ai.hard_check.flags) || !Array.isArray(ai.frames) || !ai.frames.length ||
      !Array.isArray(ai.boundaries) || !["pass", "review", "fail"].includes(ai.verdict)) throw new Error(`${row.shot_id}：审核报告或版本无效`);
  const reasons = [...row.risk.high, ...ai.hard_check.flags];
  const observed = f => ai.observations?.some(o => o.file === f.file && o.time === f.time && o.observation?.trim());
  if (!ai.frames.every(observed)) reasons.push("缺少逐帧观察");
  if (!Array.isArray(ai.facts) || !Array.isArray(ai.seams)) reasons.push("证据清单不完整");
  const facts = (row.shot.must_hit || []).map(fact => ai.facts?.find(f => f.fact === fact && ai.frames.some(frame => frame.file === f.file && observed(frame))));
  const seams = row.neighbors.map(n => ai.seams?.find(s => s.shot_id === n.shot_id && s.observation?.trim()));
  if (facts.some(f => f?.result !== "pass")) reasons.push("关键事实待确认");
  if (seams.some(s => s?.result !== "pass")) reasons.push("接缝待确认");
  if (!Number.isFinite(ai.confidence) || ai.confidence < policy.confidence || ai.confidence > 1) reasons.push("置信度不足");
  if (ai.verdict !== "pass" || report.issues.length) reasons.push("AI 存疑或发现问题");
  const blocking = ai.verdict === "fail" || report.summary.blocking !== 0 || report.issues.some(i => ["critical", "high"].includes(i.severity)) ||
    [...(ai.facts || []), ...(ai.seams || [])].some(f => f.result === "fail");
  return { level: blocking || reasons.length ? "high" : row.risk.medium.length ? "medium" : "low", reasons: [...reasons, ...row.risk.medium],
    blocking, ai_pass: !blocking && ai.verdict === "pass", coverage: hash([reasons, blocking, report.issues.map(i => [i.type, i.description]), ai.facts, ai.seams?.map(s => [s.shot_id, s.result])]) };
}

export function evaluate(ep) {
  const { rows, decisions, breaker, mode } = ep;
  const sample = sampleIds(rows, ep.seed);
  const required = rows.filter(r => breaker || mode !== "assisted" || ep.failures.includes(r.version) || r.level === "high" || sample.includes(r.shot_id)).map(r => r.shot_id);
  const pending = required.filter(id => decisions[id]?.result !== "pass");
  const rejected = rows.filter(r => r.blocking || ["reject", "major"].includes(decisions[r.shot_id]?.result)).map(r => r.shot_id);
  const ready = !ep.screening_pending && !breaker && !pending.length && !rejected.length && rows.length > 0;
  const automatic = ready ? rows.filter(r => !decisions[r.shot_id]).map(r => r.shot_id) : [];
  const reviewed = rows.filter(r => decisions[r.shot_id]);
  const actual = reviewed.filter(r => ep.failures.includes(r.version));
  const missed = actual.filter(r => r.ai_pass).length;
  const falseAlerts = reviewed.filter(r => !r.ai_pass && !ep.failures.includes(r.version)).length;
  const stats = { reviewed: reviewed.length, sampled: sample.filter(id => decisions[id]).length, missed, false_alerts: falseAlerts,
    miss_rate: actual.length ? missed / actual.length : null,
    false_alert_rate: reviewed.length > actual.length ? falseAlerts / (reviewed.length - actual.length) : null };
  return { ...ep, sample, required, pending, rejected, ready, automatic, stats };
}

export function finishEpisode(state, episode, rows) {
  const old = state.episodes[episode];
  const seed = hash([state.project, episode, policy]);
  const batch_id = hash([seed, rows.map(r => [r.input, r.report_sha256])]);
  const mode = old?.batch_id === batch_id ? old.mode : state.assisted && !old?.breaker ? "assisted" : "shadow";
  const decisions = {};
  const previous = new Map((old?.rows || []).map(r => [r.shot_id, r]));
  for (const r of rows) {
    const prior = previous.get(r.shot_id);
    const decision = old?.decisions?.[r.shot_id] || (!old?.batch_id && state.migration.candidates[r.shot_id]);
    if (old?.migration_review?.includes(r.shot_id) || (prior?.version === r.version && prior.reasons.includes("历史凭证待复核"))) {
      r.level = "high";
      if (!r.reasons.includes("历史凭证待复核")) r.reasons.push("历史凭证待复核");
    }
    if ((decision && decision.result !== "pass" && decision.version !== r.version) || (prior?.version === r.version && prior.reasons.includes("人工退回后复审"))) {
      r.level = "high";
      if (!r.reasons.includes("人工退回后复审")) r.reasons.push("人工退回后复审");
    }
    if (!decision || decision.version !== r.version || (decision.result === "pass" && old?.breaker && old.batch_id !== batch_id)) continue;
    if (decision.result !== "pass" || (!r.blocking && (prior ? prior.coverage === r.coverage && (!r.reasons.includes("接缝待确认") || r.input === prior.input) : r.ai_pass && !r.audit_uncertain))) decisions[r.shot_id] = decision;
  }
  const next = evaluate({ episode, rows, seed, mode, batch_id, decisions, breaker: old?.breaker || null, failures: old?.failures || [] });
  state.episodes[episode] = next;
  if (old?.batch_id !== batch_id) state.events.push({ type: "screened", at: now(), episode, batch_id, mode, previous_stats: old?.stats, reports: rows.map(r => r.report) });
  return next;
}

export function checkReport(root, input, row) {
  const report = read(root, row.report);
  if (!report || hash(report) !== row.report_sha256 || row.input !== input.input || row.source !== input.video.relative) throw new Error(`${row.shot_id}：输入或报告变化，须局部复审`);
  const ai = report.screening;
  if (!validFrames(root, ai?.frames, input.risk.percents) || ai.boundaries?.length !== input.neighbors.length ||
      !validFrames(root, ai.boundaries, ai.boundaries.map(f => f?.percent)) || ai.boundaries.some((f, i) => f.shot_id !== input.neighbors[i].shot_id || f.relation !== input.neighbors[i].relation)) throw new Error(`${row.shot_id}：画面证据变化，须局部复审`);
  verdict(input, report);
  return report;
}

function verifyEpisode(root, state, id, plan) {
  const ep = state.episodes[id];
  if (!ep?.batch_id || ep.screening_pending) throw new Error(`${id}：初筛未完成，请继续 videos 或 review_batch.mjs --run`);
  const inputs = plan.rows.filter(r => r.episode === id);
  if (inputs.length !== ep.rows.length || !inputs.length) throw new Error(`${id}：分镜清单变化`);
  for (const [i, input] of inputs.entries()) checkReport(root, input, ep.rows[i]);
  return evaluate(ep);
}

export function recordHuman(root, input) {
  const state = loadIndex(root);
  if (!state || !batchEnabled(root)) throw new Error("未建立统一审核索引");
  const { batch_id, by, note, decisions, resolve, enable_assisted, scope = "episode" } = input;
  const id = Object.keys(state.episodes).find(key => batch_id && state.episodes[key].batch_id === batch_id);
  if (!id || !human(by) || !note?.trim()) throw new Error("需要当前分集批次号、真实审核人和说明");
  const plan = planReview(root, new Set([id]));
  let ep = verifyEpisode(root, state, id, plan);
  if (!Array.isArray(decisions) || !decisions.length || new Set(decisions.map(d => d.shot_id)).size !== decisions.length) throw new Error("须逐镜提交人工结论且不能重复");
  if (resolve && enable_assisted) throw new Error("解除熔断与启用辅助审核必须分开确认");
  const at = now(), major = [], records = [];
  for (const { shot_id, result } of decisions) {
    const row = ep.rows.find(r => r.shot_id === shot_id);
    if (!row || !["pass", "reject", "major"].includes(result)) throw new Error("未知镜头或人工结论");
    if (result === "pass" && row.blocking) throw new Error(`${shot_id}：有硬性阻断，须先修复并复审`);
    const decision = { by, note, at, result, version: row.version, report: row.report };
    ep.decisions[shot_id] = decision;
    records.push({ shot_id, ...decision });
    if (result !== "pass" && !ep.failures.includes(row.version)) ep.failures.push(row.version);
    if (result === "major") major.push(row);
  }
  ep = evaluate(ep);
  state.episodes[id] = ep;
  if (major.length) {
    if (!["episode", "project", "model", "asset", "reviewer"].includes(scope)) throw new Error("无效熔断范围");
    state.assisted = false;
    for (const [key, other] of Object.entries(state.episodes)) {
      const affected = key === id || scope === "project" || other.rows.some(r => major.some(m =>
        (scope === "model" && m.model === r.model) || (scope === "reviewer" && m.reviewer === r.reviewer) ||
        (scope === "asset" && (!m.assets.length || m.assets.some(a => r.assets.includes(a))))));
      if (!affected) continue;
      const breaker = { scope, at, by, shot_id: major[0].shot_id, reports: other.rows.map(r => r.report_id) };
      state.episodes[key] = evaluate({ ...other, breaker, mode: "shadow", failures: other.failures || [] });
    }
  } else if (resolve) {
    if (resolve !== true || !ep.breaker || ep.pending.length || ep.rejected.length || ep.rows.some(r => ep.breaker.reports.includes(r.report_id))) throw new Error("解除熔断须刷新该集全部报告并全量人工复核通过");
    state.episodes[id] = evaluate({ ...ep, breaker: null, mode: "shadow" });
  } else if (enable_assisted) {
    if (enable_assisted !== true || !ep.ready || ep.mode !== "shadow" || ep.stats.missed || !ep.sample.length || Object.values(state.episodes).some(e => e.breaker)) throw new Error("须先完成影子全审且无漏检、有抽检样本，才可授权后续辅助审核");
    state.assisted = true;
    // 首次全项目初筛可能已覆盖后续集。授权只影响尚未开展人审的后续集。
    for (const [key, other] of Object.entries(state.episodes)) {
      if (Number(key.slice(1)) > Number(id.slice(1)) && other.batch_id && !other.screening_pending && !Object.keys(other.decisions).length) {
        state.episodes[key] = evaluate({ ...other, mode: "assisted" });
      }
    }
  }
  state.events.push({ type: "human", at, by, note, episode: id, batch_id, records, scope, resolve: !major.length && resolve, enable_assisted: !major.length && enable_assisted, stats: ep.stats });
  saveIndex(root, state);
  return state.episodes[id];
}

export function verifiedRepair(root, shotId) {
  const state = loadIndex(root);
  const ep = Object.values(state?.episodes || {}).find(e => e.rows.some(r => r.shot_id === shotId));
  if (!ep) throw new Error("找不到本镜统一复审记录");
  const plan = planReview(root, new Set([ep.episode]));
  verifyEpisode(root, state, ep.episode, plan);
  const row = ep.rows.find(r => r.shot_id === shotId), decision = ep.decisions[shotId];
  if (row.blocking || decision?.result !== "pass" || decision.version !== row.version || ep.breaker) throw new Error("当前版本尚未完成修复复审和人工验收");
  return { report: read(root, row.report), decision, reportSha256: row.report_sha256, videoSha256: row.video_sha256 };
}

export function batchProblems(root, timeline = null, scope = null) {
  try {
    if (!batchEnabled(root)) return [];
    const state = loadIndex(root);
    if (!state) return ["缺少统一视频验收，请继续 videos 阶段"];
    const target = /timeline-E(\d+)\.json$/i.exec(timeline || "");
    const filter = scope ? new Set([scope.id]) : target ? new Set([`E${String(Number(target[1])).padStart(2, "0")}`]) : null;
    const plan = planReview(root, filter);
    if (!plan.rows.length) throw new Error("分集不存在");
    if (timeline) {
      const shots = read(root, timeline)?.shots;
      const records = new Map(Object.values(state.episodes).flatMap(ep => ep.rows.map(r => [r.shot_id, r])));
      if (shots?.length !== plan.rows.length || plan.rows.some((r,i) => shots[i].shot_id !== r.shot_id || !shots[i].source ||
          path.resolve(root, shots[i].source) !== r.video.absolute || Number(shots[i].source_in ?? 0) !== records.get(r.shot_id)?.source_in ||
          Number(shots[i].duration) !== Number(r.shot.duration))) throw new Error("时间线素材、剪辑区间或镜头顺序与验收版本不一致");
    }
    const problems = [];
    for (const id of new Set(plan.rows.map(r => r.episode))) {
      const ep = verifyEpisode(root, state, id, plan);
      if (ep.breaker) problems.push(`${id} 熔断，需全集复审与人工解除`);
      else if (!ep.ready) problems.push(`${id} 待人工 ${ep.pending.length} 镜，阻断 ${ep.rejected.length} 镜，见 ${stateFile}`);
    }
    return problems;
  } catch (error) { return [`统一验收阻断：${error.message}`]; }
}
