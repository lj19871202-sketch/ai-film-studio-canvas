function linesOf(script) {
  return (Array.isArray(script) ? script : script?.lines || []).filter(Boolean);
}

function idsOf(shot) {
  if (Array.isArray(shot?.dialogue_ids)) return shot.dialogue_ids;
  if (Array.isArray(shot?.dialogue_id)) return shot.dialogue_id;
  if (shot?.line_id) return [shot.line_id];
  if (shot?.dialogue_id) return [shot.dialogue_id];
  return [];
}

export function dialogueCoverageOf(script, board, plannedEpisodes = 0) {
  const lines = linesOf(script);
  const shots = (Array.isArray(board) ? board : board?.shots || []).filter(Boolean);
  const episodeIds = new Set(shots.map(shot => Number(shot.episode_id)));
  const rolling = Number.isInteger(plannedEpisodes) && plannedEpisodes > 1 && plannedEpisodes <= 999 && shots.length > 0 &&
    [...episodeIds].every(id => Number.isInteger(id) && id >= 1 && id <= plannedEpisodes);
  const deferred = new Set();
  let deferredLines = 0;
  const errors = [];
  const byId = new Map();
  const lineShotCounts = new Map();

  for (const [index, line] of lines.entries()) {
    const id = String(line.line_id ?? "").trim();
    if (line.text && !id) errors.push(`剧本第 ${index + 1} 句有台词正文但缺少 line_id。`);
    if (!id) continue;
    if (byId.has(id)) errors.push(`剧本 line_id ${id} 重复。`);
    else byId.set(id, line);
  }

  for (const [index, shot] of shots.entries()) {
    const shotId = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
    const ids = idsOf(shot).map((id) => String(id ?? "").trim()).filter(Boolean);
    if (new Set(ids).size !== ids.length) errors.push(`${shotId} 的 dialogue_ids 有重复项。`);
    for (const id of ids) {
      const line = byId.get(id);
      if (!line) {
        errors.push(`${shotId} 引用了不存在的台词 ${id}。`);
        continue;
      }
      lineShotCounts.set(id, (lineShotCounts.get(id) || 0) + 1);
      if (line.episode_id != null && shot.episode_id != null && String(line.episode_id) !== String(shot.episode_id)) {
        errors.push(`${shotId} 与台词 ${id} 的 episode_id 不一致。`);
      }
    }
  }

  for (const line of lines) {
    const id = String(line.line_id ?? "").trim();
    if (!id || !line.text) continue;
    const count = lineShotCounts.get(id) || 0;
    const episode = Number(line.episode_id);
    if (!count && rolling && Number.isInteger(episode) && episode >= 1 && episode <= plannedEpisodes && !episodeIds.has(episode)) {
      deferred.add(episode);
      deferredLines++;
      continue;
    }
    if (count === 0) errors.push(`台词 ${id} 没有绑定到任何镜头。`);
    if (count > 1) errors.push(`台词 ${id} 被 ${count} 个镜头重复引用；每句台词只能绑定一个镜头。`);
  }

  return {
    passed: errors.length === 0,
    total_lines: lines.filter((line) => Boolean(line.text)).length,
    covered_lines: [...lineShotCounts.keys()].filter((id) => byId.get(id)?.text).length,
    ...(deferredLines ? { deferred_lines: deferredLines, deferred_episodes: [...deferred].sort((left, right) => left - right) } : {}),
    errors,
  };
}
