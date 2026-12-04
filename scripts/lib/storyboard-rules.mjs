export const SHOT_PACE = {
  "very-fast": { label: "极快", min: 1.5, max: 3 },
  fast: { label: "快", min: 2, max: 4 },
  standard: { label: "标准", min: 3, max: 6 },
  relaxed: { label: "舒缓", min: 5, max: 9 },
  slow: { label: "慢", min: 8, max: 15 },
};

export const DIALOGUE_DENSITY = {
  dense: { label: "密集", gap: 3, max_chars: 12, cps: 4.5, breath: 0.3 },
  standard: { label: "标准", gap: 5, max_chars: 20, cps: 4.2, breath: 0.5 },
  restrained: { label: "克制", gap: 8, max_chars: 28, cps: 4.0, breath: 0.8 },
};

export const DEFAULT_STORYBOARD_RULES = {
  segment_mode: "smart",
  segment_seconds: 10,
  segment_range: [8, 12],
  shot_count: "auto",
  shot_seconds: "auto",
  shot_pace: "standard",
  dialogue_density: "standard",
  dialogue: null,
  performance_intensity: 5,
  camera_energy: 5,
  transition: "smart",
  transition_ms: 150,
};

const SEGMENT_MODES = new Set(["smart", "fixed", "range"]);
const TRANSITIONS = new Set(["smart", "cut", "fade-black", "flash-white"]);

export function normalizeStoryboardRules(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const rules = {
    ...DEFAULT_STORYBOARD_RULES,
    ...raw,
  };
  if (!SEGMENT_MODES.has(rules.segment_mode)) {
    throw new Error(
      `storyboard_rules.segment_mode "${rules.segment_mode}" 无效，只能是 smart / fixed / range`,
    );
  }
  if (!SHOT_PACE[rules.shot_pace]) {
    throw new Error(
      `storyboard_rules.shot_pace "${rules.shot_pace}" 无效，只能是 ${Object.keys(SHOT_PACE).join(" / ")}`,
    );
  }
  if (rules.dialogue_density !== "custom" && !DIALOGUE_DENSITY[rules.dialogue_density]) {
    throw new Error(
      `storyboard_rules.dialogue_density "${rules.dialogue_density}" 无效，只能是 dense / standard / restrained / custom`,
    );
  }
  if (!TRANSITIONS.has(rules.transition)) {
    throw new Error(
      `storyboard_rules.transition "${rules.transition}" 无效，只能是 smart / cut / fade-black / flash-white`,
    );
  }
  // 显式目标：写数字就是硬指标，写 auto 才交给节奏档推导。
  for (const [key, min, max] of [
    ["shot_count", 1, 500],
    ["shot_seconds", 1, 60],
  ]) {
    const value = rules[key];
    if (value === "auto" || value === undefined || value === null || value === "") {
      rules[key] = "auto";
      continue;
    }
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
      throw new Error(
        `storyboard_rules.${key} 必须是 "auto" 或 ${min}–${max} 的整数`,
      );
    }
    rules[key] = number;
  }
  const segmentSeconds = Number(rules.segment_seconds);
  if (!Number.isFinite(segmentSeconds) || segmentSeconds < 2 || segmentSeconds > 60) {
    throw new Error("storyboard_rules.segment_seconds 必须是 2–60 的秒数");
  }
  rules.segment_seconds = segmentSeconds;
  const range = Array.isArray(rules.segment_range) ? rules.segment_range.map(Number) : [8, 12];
  if (range.length !== 2 || !range.every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("storyboard_rules.segment_range 必须是 [下限, 上限] 两个正数");
  }
  if (range[0] > range[1]) throw new Error("storyboard_rules.segment_range 下限不能大于上限");
  rules.segment_range = range;
  for (const key of ["performance_intensity", "camera_energy"]) {
    const value = Number(rules[key]);
    if (!Number.isInteger(value) || value < 0 || value > 10) {
      throw new Error(`storyboard_rules.${key} 必须是 0–10 的整数`);
    }
    rules[key] = value;
  }
  const transitionMs = Number(rules.transition_ms);
  if (!Number.isFinite(transitionMs) || transitionMs < 0 || transitionMs > 2000) {
    throw new Error("storyboard_rules.transition_ms 必须是 0–2000 的毫秒数");
  }
  rules.transition_ms = transitionMs;
  if (rules.dialogue_density === "custom") {
    const custom = rules.dialogue && typeof rules.dialogue === "object" ? rules.dialogue : {};
    for (const key of ["gap", "max_chars", "cps", "breath"]) {
      const value = Number(custom[key]);
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(
          `storyboard_rules.dialogue_density=custom 时，dialogue.${key} 必须是正数`,
        );
      }
    }
    rules.dialogue = {
      gap: Number(custom.gap),
      max_chars: Number(custom.max_chars),
      cps: Number(custom.cps),
      breath: Number(custom.breath),
    };
  } else {
    rules.dialogue = null;
  }
  return rules;
}

export function dialogueRuleOf(rules = {}) {
  const normalized = normalizeStoryboardRules(rules);
  const preset =
    normalized.dialogue_density === "custom"
      ? normalized.dialogue
      : DIALOGUE_DENSITY[normalized.dialogue_density];
  return {
    ...preset,
    density: normalized.dialogue_density,
  };
}

function intensityLabel(value) {
  if (value <= 2) return "内敛，靠眼神和停顿，不放大动作";
  if (value <= 4) return "克制，情绪压在动作里，只给一处外露";
  if (value <= 6) return "自然，情绪跟着事件走，不表演情绪本身";
  if (value <= 8) return "饱满，冲突处允许瞪眼、咬牙、红眼眶，关键句爆发";
  return "夸张，短剧式强反应，表情与音量都推到最大";
}

function intensityLabelEn(value) {
  if (value <= 2) return "restrained, carried by the eyes and pauses, with no amplified movement";
  if (value <= 4) return "contained, with emotion pressed into the action and only one outward release";
  if (value <= 6) return "natural, following the event without performing the emotion itself";
  if (value <= 8) return "full, allowing widened eyes, clenched teeth, and rimmed eyes at the conflict, with the key line breaking out";
  return "heightened short-drama reaction, with expression and volume pushed to the maximum";
}

function cameraLabel(value) {
  if (value <= 2) return "静态，固定机位为主，只在情绪高点轻推";
  if (value <= 4) return "稳定，固定机位与缓慢推拉，对话用正反打";
  if (value <= 6) return "标准，跟着动作走，起幅落幅清楚";
  if (value <= 8) return "动感，允许跟拍、甩镜和快速推近，但只服务一个动作";
  return "强烈，镜头本身参与冲突，快速推拉摇移，不做无意义环绕";
}

function cameraLabelEn(value) {
  if (value <= 2) return "static, mostly locked off, with only a slight push at emotional peaks";
  if (value <= 4) return "steady, locked-off shots and slow push-pull, with dialogue covered in shot-reverse-shot";
  if (value <= 6) return "standard, following the action with clear start and end framing";
  if (value <= 8) return "kinetic, allowing tracking, whip pans, and fast push-ins, but only in service of one action";
  return "intense, with the camera participating in the conflict through fast push-pull-pan moves and no meaningless orbit";
}

export function storyboardPromptHints(rules = {}, shot = {}, { language = "zh" } = {}) {
  const normalized = normalizeStoryboardRules(rules);
  if (language === "en") {
    const transition =
      shot.transition === "fade"
        ? "Transition: fade through black."
        : normalized.transition === "smart"
          ? "Transition: hard cut by default; black fade for scene jumps; white flash for memory."
          : {
              cut: "Transition: hard cut.",
              "fade-black": "Transition: fade through black.",
              "flash-white": "Transition: white flash.",
            }[normalized.transition];
    return [
      `Performance intensity ${normalized.performance_intensity}/10: ${intensityLabelEn(normalized.performance_intensity)}.`,
      `Camera energy ${normalized.camera_energy}/10: ${cameraLabelEn(normalized.camera_energy)}.`,
      transition,
    ];
  }
  const transition =
    shot.transition === "fade"
      ? "转场：黑场过渡"
      : normalized.transition === "smart"
        ? "转场：默认硬切，场景跳转用黑场，回忆用闪白"
        : {
            cut: "转场：硬切",
            "fade-black": "转场：黑场过渡",
            "flash-white": "转场：闪白",
          }[normalized.transition];
  return [
    `表演强度 ${normalized.performance_intensity}/10：${intensityLabel(normalized.performance_intensity)}。`,
    `运镜动感 ${normalized.camera_energy}/10：${cameraLabel(normalized.camera_energy)}。`,
    transition,
  ];
}

function episodeKey(shot, index) {
  return String(shot.episode_id ?? `#${index}`);
}

/**
 * 剧情段归并：显式 `segment_id` 以导演划段为准（段内可跨场景），
 * 没写才按「同集 + 同场景」自动归并，只服务长度统计，不代表真实分段意图。
 */
export function groupSegments(shots = []) {
  const segments = [];
  let autoSeq = 0;
  shots.forEach((shot, index) => {
    const episode = episodeKey(shot, index);
    const scene = String(shot.scene_id ?? "");
    const last = segments[segments.length - 1];
    const explicit = String(shot?.segment_id ?? "").trim();
    const continues = Boolean(
      last &&
        last.episode === episode &&
        (explicit
          ? last.segment_id === explicit
          : last.scene === scene && scene !== "" && !last.segment_id),
    );
    if (!continues) autoSeq += 1;
    const key = explicit || (continues ? last.key : `AUTO${String(autoSeq).padStart(2, "0")}`);
    if (continues) {
      last.shots.push(shot);
      last.duration += Number(shot.duration || 0);
      return;
    }
    segments.push({
      index: segments.length + 1,
      key,
      segment_id: explicit || null,
      episode,
      scene,
      start_shot: shot.shot_id || `#${index + 1}`,
      end_shot: shot.shot_id || `#${index + 1}`,
      duration: Number(shot.duration || 0),
      shots: [shot],
    });
  });
  return segments.map(({ shots: list, ...rest }) => ({
    ...rest,
    shot_count: list.length,
    duration: Number(rest.duration.toFixed(3)),
  }));
}

/** 供下游按段过滤时复用同一套归并口径，避免校验与生成各算一套。 */
export function segmentIndex(shots = []) {
  const list = Array.isArray(shots) ? shots : [];
  const indexOfShot = new Map(
    list
      .map((shot, index) => [String(shot?.shot_id ?? ""), index])
      .filter(([id]) => id),
  );
  const summaries = groupSegments(list);
  const map = new Map();
  summaries.forEach((segment, index) => {
    // groupSegments 返回的摘要不含 shots，用“本段起点 → 下一段起点”切分原数组，
    // 不依赖 end_shot 反查（同镜号或边界漂移时会错位）。
    const start = indexOfShot.get(String(segment.start_shot));
    const nextStart =
      index + 1 < summaries.length
        ? indexOfShot.get(String(summaries[index + 1].start_shot))
        : list.length;
    if (start === undefined || nextStart === undefined || nextStart <= start) return;
    for (const shot of list.slice(start, nextStart)) {
      if (shot?.shot_id) map.set(String(shot.shot_id), segment);
    }
  });
  return map;
}

export function validateStoryboardRules({
  shots = [],
  lines = [],
  rules = DEFAULT_STORYBOARD_RULES,
  voiceDurations = null,
} = {}) {
  const normalized = normalizeStoryboardRules(rules);
  // 显式单镜目标优先于节奏档：两者同时存在时，以用户写死的秒数为准，
  // 否则会一边要求 2 秒一边按 standard 判 2 秒不合规。
  const pace =
    normalized.shot_seconds === "auto"
      ? SHOT_PACE[normalized.shot_pace]
      : {
          label: `目标 ${normalized.shot_seconds}s`,
          min: Number((normalized.shot_seconds * 0.8).toFixed(2)),
          max: Number((normalized.shot_seconds * 1.2).toFixed(2)),
        };
  const dialogue = dialogueRuleOf(normalized);
  const errors = [];
  const warnings = [];
  const lineMap = new Map(
    (Array.isArray(lines) ? lines : [])
      .filter((line) => line?.line_id)
      .map((line) => [String(line.line_id), line]),
  );
  const perEpisode = new Map();

  shots.forEach((shot, index) => {
    const id = String(shot.shot_id || `#${index + 1}`);
    const episode = episodeKey(shot, index);
    const duration = Number(shot.duration || 0);
    const bucket = perEpisode.get(episode) || { total: 0, outside: 0 };
    bucket.total += 1;
    if (!Number.isFinite(duration) || duration <= 0) {
      errors.push(`${id}：duration 必须是正数`);
    } else if (duration < pace.min / 2 || duration > pace.max * 2) {
      bucket.outside += 1;
      errors.push(
        `${id}：${duration}s 严重偏离「${pace.label}」节奏 ${pace.min}–${pace.max}s`,
      );
    } else if (duration < pace.min || duration > pace.max) {
      bucket.outside += 1;
      warnings.push(
        `${id}：${duration}s 超出「${pace.label}」节奏 ${pace.min}–${pace.max}s`,
      );
    }
    perEpisode.set(episode, bucket);

    const dialogueIds = Array.isArray(shot.dialogue_ids)
      ? shot.dialogue_ids
      : shot.line_id
        ? [shot.line_id]
        : [];
    const spoken = dialogueIds.map((lineId) => lineMap.get(String(lineId))).filter(Boolean);
    if (spoken.length) {
      let speechSeconds = 0;
      let usedRealAudio = false;
      for (const line of spoken) {
        const chars = String(line.text || "").replace(/\s/g, "").length;
        if (chars > dialogue.max_chars * 1.2) {
          errors.push(
            `${id}/${line.line_id}：单句 ${chars} 字，超过「${dialogue.density}」上限 ${dialogue.max_chars} 字 20% 以上`,
          );
        } else if (chars > dialogue.max_chars) {
          warnings.push(
            `${id}/${line.line_id}：单句 ${chars} 字，超过「${dialogue.density}」上限 ${dialogue.max_chars} 字`,
          );
        }
        const real = Number(voiceDurations?.get?.(String(line.line_id)));
        if (Number.isFinite(real) && real > 0) {
          speechSeconds += real;
          usedRealAudio = true;
        } else {
          speechSeconds += chars / dialogue.cps + dialogue.breath;
        }
      }
      if (speechSeconds > duration + 0.15) {
        errors.push(
          `${id}：${spoken.length} 句台词${usedRealAudio ? "（按已生成配音）" : "约"}需 ${speechSeconds.toFixed(1)}s，镜头只有 ${duration}s；删句或加长镜头`,
        );
      } else if (speechSeconds > duration - 0.2) {
        warnings.push(
          `${id}：台词占满 ${speechSeconds.toFixed(1)}s，镜头 ${duration}s，没有留反应时间`,
        );
      }
    }
  });

  for (const [episode, bucket] of perEpisode) {
    if (bucket.total >= 3 && bucket.outside / bucket.total > 0.3) {
      errors.push(
        `第 ${episode} 集：${bucket.outside}/${bucket.total} 个镜头超出「${pace.label}」节奏，先统一节奏档或改分镜`,
      );
    }
  }

  // 显式分段一旦重名或跨集，按段生成、按段重做资产都会选错镜头；
  // 这类错误在文本阶段就能查出来，不要留到付费生成。
  const segmentSeen = new Map();
  let previousSegment = null;
  let previousEpisode = null;
  shots.forEach((shot, index) => {
    const id = String(shot.shot_id || `#${index + 1}`);
    const raw = shot.segment_id;
    if (raw === undefined || raw === null || String(raw).trim() === "") return;
    const segmentId = String(raw).trim();
    const episode = episodeKey(shot, index);
    // 已关闭的段再出现就说明镜头被切碎了，即使用户中间只隔了一镜也要拦。
    if (segmentSeen.has(segmentId) && previousSegment !== segmentId) {
      errors.push(
        `${id}：segment_id "${segmentId}" 不连续，同一段必须由连续镜头组成`,
      );
    }
    if (segmentSeen.has(segmentId) && segmentSeen.get(segmentId) !== episode) {
      errors.push(`${id}：segment_id "${segmentId}" 跨集，段不能跨 episode_id`);
    }
    if (!segmentSeen.has(segmentId)) segmentSeen.set(segmentId, episode);
    previousSegment = segmentId;
    previousEpisode = episode;
  });

  const segments = groupSegments(shots);
  if (normalized.segment_mode === "fixed") {
    for (const segment of segments) {
      if (segment.duration > normalized.segment_seconds + 0.5) {
        warnings.push(
          `段 ${segment.index}（${segment.start_shot}–${segment.end_shot}）：${segment.duration}s 超过固定切段 ${normalized.segment_seconds}s，考虑拆段`,
        );
      }
    }
  } else if (normalized.segment_mode === "range") {
    for (const segment of segments) {
      if (
        segment.duration < normalized.segment_range[0] - 0.5 ||
        segment.duration > normalized.segment_range[1] + 0.5
      ) {
        warnings.push(
          `段 ${segment.index}（${segment.start_shot}–${segment.end_shot}）：${segment.duration}s 不在 ${normalized.segment_range[0]}–${normalized.segment_range[1]}s 范围`,
        );
      }
    }
  }

  for (const [index, shot] of shots.entries()) {
    const transition = String(shot.transition || "").trim();
    if (!transition) continue;
    const id = String(shot.shot_id || `#${index + 1}`);
    if (normalized.transition === "cut" && transition !== "cut") {
      warnings.push(`${id}：全剧转场设为硬切，本镜却写了 ${transition}`);
    } else if (normalized.transition === "fade-black" && transition !== "fade") {
      warnings.push(`${id}：全剧转场设为黑场，本镜却写了 ${transition}`);
    }
  }

  const totalDuration = shots.reduce((sum, shot) => sum + Number(shot.duration || 0), 0);

  // 显式镜头数 / 单镜时长是“生成前目标”，只做偏差提示，不替代逐镜内容判断。
  const targetCount = normalized.shot_count;
  const targetSeconds = normalized.shot_seconds;
  if (targetCount !== "auto" && shots.length > 0) {
    const diff = shots.length - targetCount;
    const ratio = Math.abs(diff) / targetCount;
    const message =
      `镜头数目标 ${targetCount}，实际 ${shots.length}（${diff > 0 ? "+" : ""}${diff}）`;
    if (ratio > 0.25) {
      errors.push(
        `${message}，偏差超过 25%；补足内容或改 shot_count，不要硬凑镜头`,
      );
    } else if (diff !== 0) {
      warnings.push(`${message}；在容差内，确认节奏没被拉垮`);
    }
  }
  // 两个目标同时写死时，镜头数 × 单镜秒数就是一个硬总时长；
  // 实际时长对不上，说明目标自相矛盾或分镜注水，先改目标再改镜头。
  if (
    targetCount !== "auto" &&
    targetSeconds !== "auto" &&
    shots.length > 0
  ) {
    const targetTotal = targetCount * targetSeconds;
    const ratio = Math.abs(totalDuration - targetTotal) / targetTotal;
    if (ratio > 0.25) {
      errors.push(
        `目标 ${targetCount} 镜 × ${targetSeconds}s = ${targetTotal}s，实际 ${Number(totalDuration.toFixed(1))}s，偏差超过 25%；先统一目标或重排镜头`,
      );
    }
  }
  return {
    rules: normalized,
    pace,
    dialogue,
    errors,
    warnings,
    segments,
    stats: {
      total_shots: shots.length,
      target_shots: targetCount,
      target_shot_seconds: targetSeconds,
      total_duration: Number(totalDuration.toFixed(3)),
      average_shot: shots.length ? Number((totalDuration / shots.length).toFixed(3)) : 0,
      total_lines: (Array.isArray(lines) ? lines : []).length,
      total_segments: segments.length,
      estimated_speech_seconds: Number(
        (Array.isArray(lines) ? lines : [])
          .reduce(
            (sum, line) =>
              sum + String(line.text || "").replace(/\s/g, "").length / dialogue.cps,
            0,
          )
          .toFixed(3),
      ),
    },
  };
}
