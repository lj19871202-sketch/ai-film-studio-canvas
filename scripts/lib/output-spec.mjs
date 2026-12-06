export const ASPECT_RATIOS = ["9:16", "16:9", "1:1", "4:3", "3:4", "4:5", "21:9"];
export const RESOLUTIONS = ["720P", "1080P", "2K"];

const LONG_EDGE = { "720P": 1280, "1080P": 1920, "2K": 2560 };
const TIER_HEIGHT = { "720P": 720, "1080P": 1080, "2K": 1440 };
const even = (value) => Math.max(240, Math.round(value / 2) * 2);

export function normalizeAspect(value) {
  const match = String(value || "").trim().match(/^(\d+(?:\.\d+)?)\s*[:：x×/]\s*(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0 && height > 0)) return null;
  return ASPECT_RATIOS.find((ratio) => {
    const [w, h] = ratio.split(":").map(Number);
    return Math.abs(width / height - w / h) < 0.0001;
  }) || null;
}

function closestTier(value, metric) {
  const top = RESOLUTIONS.at(-1);
  const topValue = metric === "height" ? TIER_HEIGHT[top] : LONG_EDGE[top];
  // 高于最高档的模型（如 4K）可以交付 2K，按最高档处理。
  if (value >= topValue) return top;
  let best = null;
  let bestDistance = Infinity;
  for (const level of RESOLUTIONS) {
    const center = metric === "height" ? TIER_HEIGHT[level] : LONG_EDGE[level];
    const distance = Math.abs(value - center) / center;
    if (distance < bestDistance) {
      best = level;
      bestDistance = distance;
    }
  }
  // 只吸收靠近标准档位的写法（如 768P / 1024P / 1440P）；
  // 480P 这类明显低于最低档的声明不能冒充 720P。
  return bestDistance <= 0.2 ? best : null;
}

export function normalizeResolution(value) {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return null;
  const exact = RESOLUTIONS.find((resolution) => resolution === raw);
  if (exact) return exact;
  const pixels = raw.match(/^(\d{3,4})P$/)?.[1];
  if (pixels) return closestTier(Number(pixels), "height");
  const kilo = raw.match(/^(\d+(?:\.\d+)?)K$/)?.[1];
  if (kilo) return closestTier(Number(kilo) * 1024, "longEdge");
  return null;
}

export function dimensionsFor(aspect, resolution) {
  const ratio = normalizeAspect(aspect);
  const level = normalizeResolution(resolution);
  if (!ratio || !level) throw new Error("必须先选择有效画幅比例，再选择 720P / 1080P / 2K 分辨率。");
  if (!LONG_EDGE[level]) throw new Error(`当前脚本尚未支持 ${level} 的像素映射，请选择 720P / 1080P / 2K。`);
  const [w, h] = ratio.split(":").map(Number);
  const width = even(w >= h ? LONG_EDGE[level] : LONG_EDGE[level] * w / h);
  const height = even(h >= w ? LONG_EDGE[level] : LONG_EDGE[level] * h / w);
  return { aspect: ratio, resolution: level, width, height };
}

export function aspectFromDimensions(width, height) {
  const value = Number(width) / Number(height);
  if (!Number.isFinite(value) || value <= 0) return null;
  return ASPECT_RATIOS.find((ratio) => {
    const [w, h] = ratio.split(":").map(Number);
    return Math.abs(value - w / h) < 0.0001;
  }) || null;
}

export function imageSizeFor(resolution) {
  return normalizeResolution(resolution) === "720P" ? "1K" : "2K";
}

function resolutionOf(config) {
  const stored = config.resolution || config.channels?.resolution || config.production_profile?.resolution;
  return normalizeResolution(stored);
}

function canonicalResolutionOf(config) {
  const stored = String(config.resolution || config.channels?.resolution || config.production_profile?.resolution || "").trim().toUpperCase();
  return RESOLUTIONS.includes(stored);
}

export function outputSpecOf(config = {}, board = null) {
  const aspect = normalizeAspect(config.aspect || board?.aspect) || aspectFromDimensions(config.width || board?.width, config.height || board?.height);
  const resolution = resolutionOf(config);
  const width = Number(config.width || board?.width) || null;
  const height = Number(config.height || board?.height) || null;
  // 老项目把 768P 等模型档位直接写在 resolution 里，尺寸仍是当时确认的 1920x1080。
  // 归类到 720P 用于档位校验，但不要按 1280x720 重算尺寸，否则会把运行中的项目判成画幅不一致。
  const keepStoredDimensions = resolution && !canonicalResolutionOf(config) && width && height;
  return {
    aspect,
    resolution,
    ...(aspect && resolution && LONG_EDGE[resolution] && !keepStoredDimensions
      ? dimensionsFor(aspect, resolution)
      : { width, height }),
  };
}

export function outputSpecProblems(config = {}, board = null, { requireResolution = true } = {}) {
  const problems = [];
  const spec = outputSpecOf(config, board);
  const rawResolution = config.resolution || config.channels?.resolution || config.production_profile?.resolution;
  if (requireResolution) {
    if (!spec.aspect) problems.push("画幅比例未确认：先选择 9:16 / 16:9 / 1:1 / 4:3 / 3:4 / 4:5 / 21:9。");
    if (!spec.resolution) {
      problems.push(
        rawResolution
          ? `分辨率 ${rawResolution} 不在允许档位 720P / 1080P / 2K。`
          : "分辨率未确认：选完画幅后，再单独选择 720P / 1080P / 2K。",
      );
    }
  }
  if (board && !Array.isArray(board)) {
    const boardAspect = normalizeAspect(board.aspect) || aspectFromDimensions(board.width, board.height);
    if (requireResolution && boardAspect && spec.aspect && boardAspect !== spec.aspect) {
      problems.push(`分镜画幅 ${boardAspect} 与项目确认的画幅 ${spec.aspect} 不一致；回到立项改规格并复审分镜。`);
    }
    if (requireResolution && spec.resolution && board.width && board.height &&
      (Number(board.width) !== spec.width || Number(board.height) !== spec.height)) {
      problems.push(`分镜尺寸 ${board.width}x${board.height} 与已选 ${spec.aspect} / ${spec.resolution}（${spec.width}x${spec.height}）不一致。`);
    }
  }
  return problems;
}

export function ratioSupportProblem(model, aspect) {
  if (!model) return null;
  const ratios = model.image_ratios || model.imageRatios || [];
  return ratios.length && !ratios.includes(aspect)
    ? `${model.spec || `${model.providerId}/${model.modelId}`} 不支持画幅 ${aspect}；真实档位为 ${ratios.join("、") || "未声明"}。`
    : null;
}

export function videoRatioSupportProblem(model, aspect) {
  if (!model) return null;
  const modes = (model.modes || model.mode || []).flat();
  for (const mode of modes) {
    if (!mode || typeof mode !== "object") continue;
    const ratios = mode.ratio || mode.ratios || mode.aspectRatio || mode.aspectRatios;
    if (Array.isArray(ratios) && ratios.length && !ratios.includes(aspect)) {
      return `${model.spec || `${model.providerId}/${model.modelId}`} 不支持视频画幅 ${aspect}；真实档位为 ${ratios.join("、")}。`;
    }
  }
  return null;
}

export function platformPrompt(config = {}) {
  const aspect = outputSpecOf(config).aspect;
  return [
    aspect ? `成片画幅严格为 ${aspect}，主体、动作和关键信息必须在该画幅内完整可读。` : "",
    aspect === "9:16" ? "竖屏构图：主体居中偏上，关键动作和证据避开底部字幕与平台交互区。" : "",
    aspect === "16:9" ? "横屏构图：保留明确空间层次，主体与关键信息避免贴边。" : "",
    config.platform_profile?.cover_safe_area ? `平台安全区：${config.platform_profile.cover_safe_area}。` : "",
  ].filter(Boolean).join("\n");
}
