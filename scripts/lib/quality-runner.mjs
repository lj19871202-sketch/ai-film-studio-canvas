import path from "node:path";
import { findFfmpeg, findFfprobe } from "./ffmpeg.mjs";
import { episodeOf, hash, mediaEvidence, planReview, qualityDir, read, write } from "./quality-media.mjs";
import { batchEnabled, checkReport, finishEpisode, loadIndex, migrateQuality, saveIndex, verdict } from "./batch-acceptance.mjs";
import { REVIEW_CONTEXT_LIMITS, readStoryboard, writeReviewContext } from "./review-context.mjs";
import { runCodexReview } from "./codex-review-runner.mjs";
import { codexReviewerFingerprint } from "./review-cache.mjs";
import { findQualityReviewCache, recordQualityReview, reviewCacheKeyForContext } from "./review-quality-integration.mjs";
import { buildShotDependencyGraph } from "./shot-dependency-graph.mjs";
import { issueFingerprint } from "./issue-tracker.mjs";

function contextFor(root, row, mediaById, prior) {
  const { shot_id, video, prompt, shot, neighbors, refs, input } = row;
  const { frames, ...hard } = mediaById.get(shot_id);
  const boundaries = neighbors.map(n => {
    const evidence = mediaById.get(n.shot_id).frames;
    return { ...evidence[n.relation === "previous" ? evidence.length - 1 : 0], kind: "seam_frame", shot_id: n.shot_id, relation: n.relation };
  });
  const previous = prior && prior.version !== row.version ? read(root, prior.report) : null;
  return {
    version: 2, project: root, shot_id, shot, neighbors, prompt,
    video: { relative: video.relative, sha256: video.sha256 }, references: refs.slice(0, REVIEW_CONTEXT_LIMITS.max_references),
    evidence: [...frames, ...boundaries], screening: { input_sha256: input, hard_check: { ...hard, passed: true } },
    previous_review: previous && hash(previous) === prior.report_sha256 ? { video_sha256: previous.video_sha256, issues: previous.issues, observations: previous.screening.observations } : null,
    constraints: { ...REVIEW_CONTEXT_LIMITS, read_only: true, no_base64: true, approval_required: true, generation_authorized: false, execution_authorized: false },
  };
}

function summary(ep) {
  const { episode, batch_id, mode, pending, rejected, sample, automatic, ready, stats, breaker } = ep;
  return { episode, batch_id, mode, pending, rejected, sample, automatic, ready, stats, frozen: Boolean(breaker) };
}

// 调用方持有项目锁。审核仅处理已落盘的当前版本，不走生成入口。
export async function runScreening(root, { episode, shot, concurrency = 2, noCache = false, model = null, codexBin = "codex", timeoutMs = 600000,
  review = runCodexReview, media, progress = () => {} } = {}) {
  if (!batchEnabled(root)) throw new Error("统一视频审核适用于路线 A，路线 B/C 使用样张或实拍验收");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("审核并发须为 1–4，超时须为正数");
  const initial = loadIndex(root);
  if (shot && !episode) {
    const target = readStoryboard(root).shots.find(s => s.shot_id === shot);
    if (!target) throw new Error("镜号不存在");
    episode = episodeOf(target);
  }
  const legacy = !initial && (read(root, "07_delivery/reviews/batch-acceptance.json") || read(root, "07_delivery/reviews/post-generation-gate.json"));
  const plan = planReview(root, !legacy && episode ? new Set([episode]) : null);
  const selected = shot ? plan.rows.find(r => r.shot_id === shot) : null;
  if (shot && !selected) throw new Error("镜号不存在或与集号不符");
  const ids = [...new Set(plan.rows.map(r => r.episode))].filter(id => (!episode || id === episode) && (!selected || selected.episode === id));
  if (!ids.length) throw new Error("目标集不存在");
  const state = initial || migrateQuality(root, plan);
  const reviewer = hash(codexReviewerFingerprint({ command: codexBin === "codex" ? process.env.CODEX_BIN || codexBin : codexBin, env: { ...process.env, CODEX_MODEL: model || process.env.CODEX_MODEL || "" } }));
  const graph = buildShotDependencyGraph(plan.shots, plan.tasks);
  const graphFile = "07_delivery/reviews/shot-dependency-graph.json";
  const graphHash = hash([graph.nodes, graph.edges]);
  if (read(root, graphFile)?.digest !== graphHash) write(root, graphFile, { ...graph, digest: graphHash });
  const stats = { total: 0, reused: 0, cached: 0, reviewed: 0, episodes: [], errors: [], generation_authorized: false };
  for (const id of ids) {
    const rows = plan.rows.filter(row => row.episode === id);
    const old = state.episodes[id] || { rows: [], decisions: {}, failures: [] };
    const previous = new Map(old.rows.map(r => [r.shot_id, r]));
    const results = new Map(), work = [], needed = new Set();
    for (const row of rows) {
      const targeted = !shot || row.shot_id === shot;
      if (targeted) stats.total++;
      const prior = previous.get(row.shot_id);
      const forced = noCache && targeted || old.refresh?.includes(row.shot_id) || old.breaker?.reports.includes(prior?.report_id);
      if (!forced && prior?.reviewer === reviewer && prior.input === row.input) {
        try {
          checkReport(root, row, prior);
          results.set(row.shot_id, prior);
          if (targeted) stats.reused++;
          continue;
        } catch { /* 原有证据不足，下面重新分析 */ }
      }
      if (!targeted) continue;
      work.push({ row, forced });
      needed.add(row.shot_id);
      for (const n of row.neighbors) needed.add(n.shot_id);
    }
    if (work.length || old.screening_pending || results.size !== rows.length || old.rows.length !== rows.length) {
      const refresh = [...new Set([...(old.refresh || []), ...work.filter(w => w.forced).map(w => w.row.shot_id)])];
      state.episodes[id] = { ...old, episode: id, ready: false, automatic: [], screening_pending: true, refresh };
      saveIndex(root, state);
      const mediaById = new Map(), errors = [];
      progress("media", { episode: id, count: needed.size });
      for (const row of rows) if (needed.has(row.shot_id)) {
        try {
          media ||= { ffmpeg: findFfmpeg(), ffprobe: findFfprobe() };
          mediaById.set(row.shot_id, mediaEvidence(root, row, media));
        } catch (err) { errors.push(`${id}/${row.shot_id} 硬检失败：${err.message}`); }
      }
      const worker = async () => {
        while (work.length && !errors.length) {
          const { row, forced } = work.shift();
          try {
            const context = contextFor(root, row, mediaById, previous.get(row.shot_id));
            writeReviewContext(root, context);
            const key = reviewCacheKeyForContext(context, reviewer);
            const cached = forced ? null : findQualityReviewCache(root, key);
            progress("review", { episode: id, shot_id: row.shot_id });
            const { report } = cached || await review({ project: root, context, model, codexBin, timeoutMs });
            const decision = verdict(row, report);
            if (!cached) for (const issue of report.issues) {
              issue.shot_id = row.shot_id;
              issue.issue_id = `ISS-${issueFingerprint(issue).slice(0, 16)}`;
            }
            const file = cached?.report_path || `${qualityDir}/shots/${row.shot_id}/${row.version}/${report.report_id}.json`;
            if (!cached) write(root, file, report);
            const record = { ...decision, shot_id: row.shot_id, episode: id, version: row.version, input: row.input, model: row.model, reviewer,
              source: row.video.relative, source_in: report.screening.hard_check.source_in, video_sha256: row.video.sha256, assets: row.refs.map(r => r.sha256), report: file,
              audit_uncertain: decision.reasons.length > row.risk.high.length + row.risk.medium.length,
              report_id: report.report_id, report_sha256: hash(report) };
            checkReport(root, row, record);
            recordQualityReview({ project: root, reportFile: path.join(root, file), report, cacheKey: cached ? null : key });
            results.set(row.shot_id, record);
            if (cached) stats.cached++; else stats.reviewed++;
          } catch (err) { errors.push(`${id}/${row.shot_id}：${err.message}`); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, worker));
      if (errors.length) { stats.errors.push(...errors); continue; }
      const latest = planReview(root, new Set([id]));
      if (hash(latest.rows.map(r => r.input)) !== hash(rows.map(r => r.input))) { stats.errors.push(`${id}：审核过程中输入变化，请继续复审`); continue; }
      if (results.size !== rows.length) {
        const pending = rows.filter(r => !results.has(r.shot_id)).map(r => r.shot_id);
        stats.episodes.push({ episode: id, ready: false, screening_pending: true, pending, rejected: [], frozen: Boolean(old.breaker) });
        // 单镜报告已入缓存，其他失效镜头未复审之前保留旧批次以供差量对比。
        continue;
      }
      finishEpisode(state, id, rows.map(row => results.get(row.shot_id)));
      saveIndex(root, state);
    }
    stats.episodes.push(summary(state.episodes[id]));
  }
  stats.ready = !stats.errors.length && stats.episodes.every(e => e.ready);
  return stats;
}
