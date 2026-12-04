import fs from "node:fs";
import path from "node:path";

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function text(value) {
  return String(value ?? "").trim();
}

function sourceIdOf(value) {
  if (!value) return null;
  if (typeof value === "string") return text(value) || null;
  return text(value.id) || null;
}

/**
 * 把 channel-plan 的蛇形能力字段还原成节点脚本使用的驼峰形状。
 *
 * 生成源网页端模型不在 Toonflow 的模型清单里，不可能通过
 * node:getConfig 反查能力；但渠道预检已经把用户确认过的能力写进
 * channel-plan.json。这里只复用该确认结果，不凭模型名猜能力。
 */
export function channelModelOf(project, spec, media = "video") {
  const wanted = text(spec);
  if (!wanted) return null;
  const config = readJson(path.join(project, "00_producer/project.json"), {}) || {};
  const planFile = path.join(
    project,
    config.plan_file || "00_producer/channel-plan.json",
  );
  const plan = readJson(planFile, null);
  if (!plan) return null;
  const list = (media === "image" ? plan.image?.models : plan.video?.models) || [];
  const item = list.find((entry) => entry?.spec === wanted);
  if (!item) return null;
  const source = sourceIdOf(item.generation_source);
  const external =
    item.generation_submit === "computer-use" ||
    Boolean(source) ||
    item.source === "cu-probe";
  if (!external) return null;
  const modes = [
    ...(Array.isArray(item.mode_groups) ? item.mode_groups : []),
    ...(Array.isArray(item.modes) ? item.modes : []),
  ];
  return {
    providerId: text(item.provider_id),
    modelId: text(item.model_id),
    label: text(item.label) || text(item.model_id),
    type: media,
    mode: modes.filter(Boolean),
    durationResolutionMap: item.duration_resolution || [],
    imageSizes: item.image_sizes || [],
    imageRatios: item.image_ratios || [],
    imageReference: item.reference_limits?.image ?? 0,
    videoReference: item.reference_limits?.video ?? 0,
    audioReference: item.reference_limits?.audio ?? 0,
    ...(item.prompt_profile ? { prompt_profile: item.prompt_profile } : {}),
    ...(item.audio_capability || item.native_audio !== undefined || item.lip_sync !== undefined
      ? {
          audio_capability: {
            ...(item.audio_capability || {}),
            ...(item.native_audio !== undefined ? { native_audio: item.native_audio } : {}),
            ...(item.lip_sync !== undefined ? { lip_sync: item.lip_sync } : {}),
          },
        }
      : {}),
    ...(item.native_audio !== undefined ? { native_audio: item.native_audio } : {}),
    ...(item.lip_sync !== undefined ? { lip_sync: item.lip_sync } : {}),
    generation_source: source,
    generation_submit: "computer-use",
    external_source: true,
  };
}
