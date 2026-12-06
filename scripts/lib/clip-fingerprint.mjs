import crypto from "node:crypto";
import { PROMPT_ADAPTER_VERSION } from "./model-prompt-adapter.mjs";

/**
 * 片段指纹：判断 `06_video/clips/<shot>.mp4` 是否还能代表当前分镜。
 *
 * 之前桥接脚本只判断文件存在，分镜改过、模型换过、时长改过都会沿用
 * 旧片段，直到成片才发现内容对不上。
 *
 * 指纹只认“会改变画面的分镜输入 + 路线/模型/时长/参考”，不认最终
 * 提示词文本：prepare 与 bridge 各自拼一次提示词，文本细节不同会让
 * 所有片段永远判过期。只要分镜字段没变，提示词就应当没变。
 */

function pick(value) {
  return value === undefined || value === null ? "" : String(value);
}

/**
 * provider 在不同层写法不完全一致：渠道计划里是 `yuyanAi`，Toonflow
 * 模型定义里可能是 `yuyanAi.ts`。指纹只用于判断“是不是同一个模型”，
 * 不用于展示，所以先归一化，避免升级后所有历史片段被判过期。
 */
function providerKey(value) {
  return pick(value)
    .toLowerCase()
    .replace(/\.(ts|js|mjs|cjs|json)$/i, "");
}

const SHOT_FIELDS = [
  "scene_id",
  "characters",
  "props",
  "references",
  "link",
  "action",
  "action_beats",
  "start_state",
  "mid_state",
  "end_state",
  "camera_move",
  "directing",
  "must_hit",
  "dialogue_ids",
  "visible_mouth_owner",
  "non_speaker_mouth_state",
  "native_dialogue",
  "audio_mode",
  "audio_reference",
  "duration",
  "gen_duration",
  "printed_text",
  "in_image_text",
  "prompt_i18n",
];

function shotFieldsOf(shot = {}) {
  const result = {};
  for (const field of SHOT_FIELDS) {
    if (shot[field] !== undefined) result[field] = shot[field];
  }
  return result;
}

export function clipFingerprint({
  shot = {},
  video_route = null,
  model_id = null,
  provider = null,
  gen_duration = null,
  tail_frame_from = null,
  reference_video_from = null,
  audio_reference_files = [],
  lip_mode = null,
  prompt_adapter = PROMPT_ADAPTER_VERSION,
  prompt_language = null,
  generation_resolution = null,
} = {}) {
  const payload = {
    shot: shotFieldsOf(shot),
    video_route: pick(video_route),
    model_id: pick(model_id).toLowerCase(),
    provider: providerKey(provider),
    gen_duration: Number.isFinite(Number(gen_duration ?? shot.gen_duration)) ? Number(gen_duration ?? shot.gen_duration) : null,
    tail_frame_from: pick(tail_frame_from),
    reference_video_from: pick(reference_video_from),
    audio_reference_files: (audio_reference_files || []).map(pick),
    lip_mode: pick(lip_mode),
    prompt_adapter: pick(prompt_adapter),
    ...(prompt_language ? { prompt_language: pick(prompt_language) } : {}),
    ...(generation_resolution ? { generation_resolution: pick(generation_resolution) } : {}),
  };
  return {
    ...payload,
    digest: crypto
      .createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex")
      .slice(0, 16),
  };
}

/** 旧台账没有指纹时返回 null，调用方按“未知”处理，不直接判过期。 */
export function fingerprintOfTask(task = null) {
  const digest = task?.clip_fingerprint?.digest;
  return digest ? String(digest) : null;
}

export function fingerprintsMatch(left, right) {
  if (!left || !right) return null;
  return left === right;
}
