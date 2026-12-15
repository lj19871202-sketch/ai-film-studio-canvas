/**
 * 视频节点的首尾帧模式选择。
 *
 * Toonflow 的视频节点只有一个 `in` 输入口，首帧/尾帧不是配置字段，
 * 而是按图片连线的先后顺序分配。因此这里必须严格按语义选 mode：
 * - 单张图 + `startFrameOptional` 会被当成尾帧，不能用来钉首帧；
 * - 单张首帧优先 `endFrameOptional`（首帧必填、尾帧可选）；
 * - 首帧 + 结束帧两张图才用 `startEndRequired` / `startFrameOptional`。
 */

export const FRAME_BINDING = {
  STRICT: "strict-start-frame",
  SINGLE: "single-image",
  REFERENCE: "reference-only",
  DUAL: "start-end-frame",
  REF2VA: "reference-video",
};

export const SHOT_VIDEO_ROUTE = {
  FL2VA: "fl2va",
  REF2VA: "ref2va",
};

const ROUTE_ALIASES = new Map([
  ["fl2va", SHOT_VIDEO_ROUTE.FL2VA],
  ["fl2v", SHOT_VIDEO_ROUTE.FL2VA],
  ["tail-frame", SHOT_VIDEO_ROUTE.FL2VA],
  ["first-frame", SHOT_VIDEO_ROUTE.FL2VA],
  ["first-last-frame", SHOT_VIDEO_ROUTE.FL2VA],
  ["ref2va", SHOT_VIDEO_ROUTE.REF2VA],
  ["r2v", SHOT_VIDEO_ROUTE.REF2VA],
  ["reference", SHOT_VIDEO_ROUTE.REF2VA],
  ["reference-video", SHOT_VIDEO_ROUTE.REF2VA],
]);

export function normalizeShotVideoRoute(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  return raw ? ROUTE_ALIASES.get(raw) || null : null;
}

/**
 * 混排只决定“这一镜用哪套控制目标”，不会把首尾帧和参考视频塞进同一个请求。
 * 未显式写 video_route 时，尾帧衔接推断为 FL2VA，其余推断为 Ref2VA。
 */
export function resolveShotVideoRoute(shot, segmentLinkMode) {
  const declared = String(shot?.video_route ?? "").trim();
  const explicit = normalizeShotVideoRoute(declared);
  const mode = String(segmentLinkMode || "parallel").trim().toLowerCase();
  if (explicit) {
    return mode === "mixed"
      ? { route: explicit, reason: "explicit" }
      : { route: explicit, reason: "explicit-non-mixed", conflict: true };
  }
  if (declared) return { route: null, reason: "invalid" };

  if (mode === "mixed") {
    return shot?.link?.anchor === "tail-frame"
      ? { route: SHOT_VIDEO_ROUTE.FL2VA, reason: "inferred-tail-frame" }
      : { route: SHOT_VIDEO_ROUTE.REF2VA, reason: "inferred-new-composition" };
  }
  if (mode === "ref2va") {
    return { route: SHOT_VIDEO_ROUTE.REF2VA, reason: "project-ref2va" };
  }
  if (mode === "tail-frame") {
    return { route: SHOT_VIDEO_ROUTE.FL2VA, reason: "project-tail-frame" };
  }
  return { route: SHOT_VIDEO_ROUTE.FL2VA, reason: "parallel-default" };
}

/**
 * 首帧要求：从生产路线推导出来，不是第二个独立开关。
 *
 * FL2VA 的镜头必须有本镜首帧（尾帧接力时是上一镜可用段末帧）；
 * 路线 B 全部靠首帧做静态运镜；Ref2VA 首帧是构图锚点，缺了也能跑，
 * 但会退化成纯文生视频，所以标 recommended 而不是 required。
 */
export function keyframeRequirement(shot, { route, segmentLinkMode, previousShot = null } = {}) {
  const mode = String(segmentLinkMode || "parallel").trim().toLowerCase();
  if (route === "static") return { level: "required", reason: "路线 B 无视频模型，只能靠首帧运镜" };
  if (!route) return { level: "required", reason: "路线无效，无法确定首帧来源" };
  if (route === SHOT_VIDEO_ROUTE.FL2VA) {
    return shot?.link?.anchor === "tail-frame"
      ? { level: "required", reason: "FL2VA 尾帧接力，首帧来自上一镜可用段末帧" }
      : { level: "required", reason: "FL2VA 强首帧，缺首帧不能开工" };
  }
  if (previousOutputMaybeUsed(shot, route, previousShot)) {
    return { level: "recommended", reason: "Ref2VA 借上一镜尾段，本镜首帧仍是构图锚点" };
  }
  return { level: "recommended", reason: "Ref2VA 缺首帧会退化为纯文生视频" };
}

/** 只做路线判定，不读文件；真正的片段存在性由生成脚本检查。 */
function previousOutputMaybeUsed(shot, route, previousShot) {
  if (!previousShot) return false;
  const source = String(shot?.link?.reference_source ?? "").trim().toLowerCase();
  if (source === "previous-output") return true;
  if (source === "master" || source === "reanchor" || source === "none") return false;
  return route === SHOT_VIDEO_ROUTE.REF2VA && shot?.link?.anchor !== "hard-cut";
}

/**
 * 判断这一镜是否真的允许把上一镜输出接进来。
 *
 * `link.reference_source` 可显式写 `master`（重新锚定）或 `previous-output`
 * （强制沿用上一镜）；不写时：FL2VA 只在 tail-frame 且同场景时接尾帧，
 * Ref2VA 在硬切、匹配剪辑或换场景时默认回长期母版，不沿上一镜无限传播。
 */
export function previousOutputUsage(shot, route, previousShot) {
  if (!previousShot) return { use: false, reason: "no-previous" };
  if (String(shot.episode_id ?? 1) !== String(previousShot.episode_id ?? 1)) return { use: false, reason: "episode-reanchor" };
  const source = String(shot?.link?.reference_source ?? "").trim().toLowerCase();
  if (["master", "reanchor", "none"].includes(source)) {
    return { use: false, reason: "master-reanchor" };
  }
  const sameScene =
    String(shot?.scene_id ?? "").trim() === String(previousShot?.scene_id ?? "").trim();

  if (route === SHOT_VIDEO_ROUTE.FL2VA) {
    if (shot?.link?.anchor !== "tail-frame") {
      return { use: false, reason: "not-tail-frame" };
    }
    if (!sameScene && source !== "previous-output") {
      return { use: false, reason: "scene-reanchor" };
    }
    return { use: true, reason: "tail-frame" };
  }

  if (route === SHOT_VIDEO_ROUTE.REF2VA) {
    if (source === "previous-output") {
      return { use: true, reason: "explicit-previous" };
    }
    const mode = String(shot?.link?.mode ?? "").trim();
    if (["hard-cut", "match-cut"].includes(mode)) {
      return { use: false, reason: "cut-reanchor" };
    }
    if (!sameScene) return { use: false, reason: "scene-reanchor" };
    return { use: true, reason: "ref2va" };
  }

  return { use: false, reason: "no-route" };
}

export function videoLink(shot, route, previous, limits) {
  const usage = previousOutputUsage(shot, route, previous);
  const mode = shot.link?.mode;
  const relay = mode === "image-relay";
  const extend = mode === "video-continuation";
  if (relay || extend) {
    if (route !== "ref2va" || !usage.use || !previous || !String(shot.scene_id ?? "").trim() ||
        previous.scene_id !== shot.scene_id || !shot.link.from || shot.link.from !== previous.shot_id) {
      return { use: false, error: `${mode} 必须由 Ref2VA 承接本集同场景的紧邻上一镜，不能重新锚定。` };
    }
    if (relay && !(limits?.image > 0)) return { use: false, error: "单图接力需要已确认的图片参考能力。" };
    if (extend && !(limits?.video > 0)) return { use: false, error: "视频延续需要已确认的 videoReference 能力。" };
  }
  if (!usage.use || route !== "ref2va") return usage;
  if (relay) return { use: true, reason: "image-relay", imageRelay: true };
  if (!(limits?.video > 0)) return { use: false, reason: "image-only", imageOnly: true };
  return { ...usage, videoUse: extend ? "continuation" : "motion_structure" };
}

export function modelModes(model) {
  return (model?.mode || []).flat().filter((item) => typeof item === "string");
}

function referenceMode(model) {
  const raw = model?.mode || [];
  const group = raw.find(
    (entry) =>
      Array.isArray(entry) &&
      entry.some(
        (value) => typeof value === "string" && value.startsWith("imageReference"),
      ),
  );
  if (group) return group;
  // channel-plan.json 存的是扁平化 modes；只有字符串时也要能识别
  // imageReference:N，否则“预检通过、桥接却说不支持单图”会前后打架。
  const hasFlat = raw.some(
    (value) => typeof value === "string" && value.startsWith("imageReference"),
  );
  return hasFlat
    ? raw.filter(
        (value) =>
          typeof value === "string" && value.startsWith("imageReference"),
      )
    : null;
}

function referenceLimitFromModes(modes, name) {
  let limit = 0;
  for (const mode of modes) {
    const match = new RegExp(`^${name}:(\\d+)$`).exec(mode);
    if (match) limit = Math.max(limit, Number(match[1]));
  }
  return limit;
}

export function imageReferenceLimit(model) {
  return referenceLimitFromModes(modelModes(model), "imageReference");
}

export function videoReferenceLimit(model) {
  return referenceLimitFromModes(modelModes(model), "videoReference");
}

export function audioReferenceLimit(model) {
  return referenceLimitFromModes(modelModes(model), "audioReference");
}

/**
 * 图片模型声明的多图参考上限。
 *
 * 真实 Toonflow 图片模型目前只声明裸 `multiReference`（不带数量），
 * 这时返回 null，表示“未声明上限”，不能拿一个猜的数字去截断用户素材。
 * 一旦供应商开始声明 `multiReference:N`，这里会自动收紧。
 */
export function imageModelReferenceLimit(model) {
  let limit = null;
  for (const mode of modelModes(model)) {
    const match = /^multiReference:(\d+)$/.exec(mode);
    if (match) limit = Math.max(limit ?? 0, Number(match[1]));
  }
  return limit;
}

/** 图片模型是否声明了多参考能力；裸 multiReference 与 multiReference:N 都算。 */
export function supportsMultiReference(model) {
  return modelModes(model).some(
    (mode) => mode === "multiReference" || /^multiReference:\d+$/.test(mode),
  );
}

/**
 * @param {object} model Toonflow 模型定义
 * @param {{images?: number}} options images=接到视频节点的图片数（0/1/2）
 * @returns {{mode: string|null, binding: string|null, warning: string|null, blocked: boolean}}
 */
export function selectVideoMode(model, { images = 0 } = {}) {
  const modes = modelModes(model);

  if (images <= 0) {
    return modes.includes("text")
      ? { mode: "text", binding: null, warning: null, blocked: false }
      : {
          mode: null,
          binding: null,
          warning: "模型不支持文生视频",
          blocked: true,
        };
  }

  if (images === 1) {
    // 单张图必须是首帧。startFrameOptional 只有一张图时语义是尾帧，排除。
    if (modes.includes("endFrameOptional")) {
      return {
        mode: "endFrameOptional",
        binding: FRAME_BINDING.STRICT,
        warning: null,
        blocked: false,
      };
    }
    if (modes.includes("singleImage")) {
      return {
        mode: "singleImage",
        binding: FRAME_BINDING.SINGLE,
        warning: null,
        blocked: false,
      };
    }
    const reference = referenceMode(model);
    if (reference) {
      return {
        mode: reference,
        binding: FRAME_BINDING.REFERENCE,
        warning: "模型只有混合参考模式，首帧只能作为参考图，构图绑定较弱",
        blocked: false,
      };
    }
    return {
      mode: null,
      binding: null,
      warning: "模型不支持单图首帧",
      blocked: true,
    };
  }

  // 两张图 = 首帧 + 结束帧，按顺序分配。
  if (modes.includes("startEndRequired")) {
    return {
      mode: "startEndRequired",
      binding: FRAME_BINDING.DUAL,
      warning: null,
      blocked: false,
    };
  }
  if (modes.includes("startFrameOptional")) {
    return {
      mode: "startFrameOptional",
      binding: FRAME_BINDING.DUAL,
      warning: null,
      blocked: false,
    };
  }
  if (modes.includes("endFrameOptional")) {
    return {
      mode: "endFrameOptional",
      binding: FRAME_BINDING.DUAL,
      warning: null,
      blocked: false,
    };
  }
  return {
    mode: null,
    binding: null,
    warning: "模型不支持首尾帧两张图输入",
    blocked: true,
  };
}

/**
 * FL2VA 的“参考预算”不是任意 N 张，而是首帧/结束帧两个结构槽位。
 *
 * 这里按模型真实声明决定这一镜实际能接几张：
 * - 双帧可用：接首帧 + 结束帧；
 * - 只支持单帧：只接首帧，结束帧明确降级并在台账记录原因；
 * - 只有混合参考：允许 reference-only，但提示构图绑定较弱；
 * - 什么都不支持：阻断，不偷偷退回文生视频。
 */
export function planFl2vaFrames(model, { start = false, end = false } = {}) {
  if (end && !start) {
    return {
      mode: null,
      binding: null,
      warning: "只有结束帧、没有首帧：FL2VA 无法从结束帧起幅",
      blocked: true,
      useStart: false,
      useEnd: false,
      droppedEndFrame: true,
    };
  }
  if (!start) {
    const text = selectVideoMode(model, { images: 0 });
    return {
      ...text,
      useStart: false,
      useEnd: false,
      droppedEndFrame: false,
    };
  }

  if (end) {
    const dual = selectVideoMode(model, { images: 2 });
    if (!dual.blocked) {
      return {
        ...dual,
        useStart: true,
        useEnd: true,
        droppedEndFrame: false,
      };
    }
    const single = selectVideoMode(model, { images: 1 });
    if (!single.blocked) {
      return {
        ...single,
        warning: `模型不支持首帧+结束帧双图，本镜只用首帧；结束帧不接入（${dual.warning}）`,
        useStart: true,
        useEnd: false,
        droppedEndFrame: true,
      };
    }
    return {
      ...dual,
      useStart: false,
      useEnd: false,
      droppedEndFrame: true,
    };
  }

  const single = selectVideoMode(model, { images: 1 });
  return {
    ...single,
    useStart: true,
    useEnd: false,
    droppedEndFrame: false,
  };
}

/** 尾帧接力要求强首帧绑定；混合参考不能把上一镜尾帧钉成起始画面。 */
export function assertTailBinding(selection) {
  if (selection.blocked) return selection;
  if (
    selection.binding === FRAME_BINDING.STRICT ||
    selection.binding === FRAME_BINDING.SINGLE ||
    selection.binding === FRAME_BINDING.DUAL
  ) {
    return selection;
  }
  return {
    ...selection,
    mode: null,
    blocked: true,
    warning:
      "尾帧续接需要强首帧绑定（endFrameOptional / singleImage / startEndRequired）；当前模型只能做混合参考",
  };
}

/**
 * Ref2VA 不把图片当首帧，而是把图片、视频、音频登记为同类参考。
 * 这里只返回模型真实声明的组合组，不临时拼一个未声明的 mode。
 */
export function selectRef2VAMode(model, { images = 0, videos = 0, audios = 0 } = {}) {
  const raw = model?.mode || [];
  const groups = raw.filter(Array.isArray);
  // channel-plan.json 存的是扁平化 modes；没有原始组合组时，用这一组能力
  // 还原，避免预检通过、分镜校验却误判“没有 Ref2VA 组”。
  if (groups.length === 0 && Array.isArray(raw) && raw.length > 0) {
    const limits = {};
    for (const entry of raw.filter((value) => typeof value === "string")) {
      const match = /^([a-zA-Z]+):(\d+)$/.exec(entry);
      if (!match) continue;
      limits[match[1]] = Math.max(limits[match[1]] || 0, Number(match[2]));
    }
    const restored = Object.entries(limits).map(([name, limit]) => `${name}:${limit}`);
    if (
      (limits.imageReference || 0) >= images &&
      (limits.videoReference || 0) >= videos &&
      (limits.audioReference || 0) >= audios &&
      restored.length > 0
    ) {
      groups.push(restored);
    }
  }
  const group = groups.find((entry) => {
    const flat = entry.filter((value) => typeof value === "string");
    return (
      referenceLimitFromModes(flat, "imageReference") >= images &&
      referenceLimitFromModes(flat, "videoReference") >= videos &&
      referenceLimitFromModes(flat, "audioReference") >= audios
    );
  });
  if (group) {
    return {
      mode: group,
      binding: FRAME_BINDING.REF2VA,
      warning: null,
      blocked: false,
    };
  }

  const missing = [];
  if (images > 0 && imageReferenceLimit(model) < images) {
    missing.push(`imageReference 需要 ${images}，模型未声明`);
  }
  if (videos > 0 && videoReferenceLimit(model) < videos) {
    missing.push(`videoReference 需要 ${videos}，模型未声明`);
  }
  if (audios > 0 && audioReferenceLimit(model) < audios) {
    missing.push(`audioReference 需要 ${audios}，模型未声明`);
  }
  return {
    mode: null,
    binding: null,
    warning: missing.length
      ? `模型不支持当前 Ref2VA 参考组合：${missing.join("；")}`
      : "模型没有可用的 Ref2VA 多模态参考组",
    blocked: true,
  };
}

/** Ref2VA 只有在模型声明 videoReference / audioReference 时才允许接对应参考。 */
export function assertRef2VABinding(selection, { videos = 0, audios = 0 } = {}) {
  if (selection.blocked) return selection;
  if (videos > 0 && !Array.isArray(selection.mode)) {
    return {
      ...selection,
      mode: null,
      blocked: true,
      warning: "Ref2VA 参考视频需要模型声明 videoReference",
    };
  }
  if (
    audios > 0 &&
    (!Array.isArray(selection.mode) || audioReferenceLimit({ mode: selection.mode }) < audios)
  ) {
    return {
      ...selection,
      mode: null,
      blocked: true,
      warning: "Ref2VA 音频参考需要模型声明 audioReference",
    };
  }
  return selection;
}
