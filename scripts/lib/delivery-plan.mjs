function positiveEpisode(shot) {
  if (shot?.episode_id === undefined) return 1;
  const value = Number(shot.episode_id);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** 只决定交付布局，不改变分镜或视频生成路线。 */
export function deliveryPlanOf({ config = {}, shots = [], perEpisode = false, combineSeries = false, episode = null } = {}) {
  if (perEpisode && combineSeries) {
    return { error: "--per-episode 与 --combine-series 互斥；请选择逐集交付或合集。" };
  }
  const episodeIds = shots.map(positiveEpisode);
  if (episodeIds.some((id) => id === null)) {
    return { error: "分镜存在非正整数 episode_id；先修正分镜再选择交付方式。" };
  }
  const episodes = new Set(episodeIds);
  const count = Number(config.episodes);
  if (!episode && config.channels?.route === "A" && count > 1 &&
      (shots.some(shot => shot.episode_id == null) || episodes.size !== count || episodeIds.some(id => id > count))) {
    return { error: "全剧分镜尚未覆盖计划集数，禁止整剧交付或合成合集；请用 --episode E01 等已完成集号。" };
  }
  const series =
    combineSeries ||
    episodes.size > 1 ||
    config?.auto_profile?.profile === "series" ||
    Number(config?.episodes) > 1;
  return {
    per_episode: series && !combineSeries,
    mode: series && !combineSeries ? "episodes" : "single",
    episode_count: episodes.size,
  };
}
