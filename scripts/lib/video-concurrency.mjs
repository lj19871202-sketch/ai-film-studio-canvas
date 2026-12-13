/**
 * 视频阶段的依赖与并发判定。
 *
 * 画布节点配置必须串行；允许并发的只有“已经提交、正在等远端终态”的镜头。
 * 有首尾帧/上一镜尾段依赖的镜头，必须先拿到对应成片。
 */
export function videoUpstreamIds(record) {
  return [...new Set(
    [record?.tail_frame_from, record?.reference_video_from, record?.tail_frame_from_declared]
      .filter(Boolean),
  )].filter((shotId) => shotId !== record?.shot_id);
}

export function isConcurrencyRejection(error) {
  const text = `${error?.message || ""} ${error?.code || ""}`.toLowerCase();
  return /\b(429|concurrency|rate[ _-]?limit|too many|busy)\b/.test(text) ||
    text.includes("并发") ||
    text.includes("限流");
}
