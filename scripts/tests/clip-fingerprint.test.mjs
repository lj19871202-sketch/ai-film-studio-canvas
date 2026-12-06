import assert from "node:assert/strict";
import { clipFingerprint } from "../lib/clip-fingerprint.mjs";

const shot = {
  shot_id: "S001",
  scene_id: "LOC01",
  characters: ["C01"],
  action: "推门进入房间",
  start_state: "站在门口",
  end_state: "站在房间中央",
  duration: 4,
  gen_duration: 6,
  dialogue_ids: [],
  notes: "内部备注不影响画面",
};
const plan = {
  shot,
  video_route: "fl2va",
  provider: "yuyanAi",
  model_id: "minimaxH3FirstLastFrame",
  tail_frame_from: "S000",
  reference_video_from: null,
  audio_reference_files: [],
  lip_mode: "closed",
};

assert.ok(clipFingerprint(plan).digest, "应产出摘要");
assert.equal(clipFingerprint(plan).digest, clipFingerprint(plan).digest, "同样输入应稳定");

// 只改 notes 不该让已有片段过期：notes 不参与画面。
assert.equal(
  clipFingerprint({ ...plan, shot: { ...shot, notes: "换个说法" } }).digest,
  clipFingerprint(plan).digest,
  "notes 不参与指纹",
);

// 会改变画面的分镜字段必须让摘要变化。
for (const [label, patch] of [
  ["action", { action: "抬手打开信封" }],
  ["camera_move", { camera_move: "轻微推近" }],
  ["directing", { directing: { shot_role: "insert", focus: "信封" } }],
  ["must_hit", { must_hit: ["信封被打开"] }],
  ["duration", { duration: 5 }],
  ["gen_duration", { gen_duration: 8 }],
  ["scene_id", { scene_id: "LOC02" }],
  ["native_dialogue", { native_dialogue: true }],
  ["prompt_i18n", { prompt_i18n: { en: { action: "opens the envelope" } } }],
]) {
  assert.notEqual(
    clipFingerprint({ ...plan, shot: { ...shot, ...patch } }).digest,
    clipFingerprint(plan).digest,
    `改 ${label} 应改变指纹`,
  );
}

// 路线/模型/时长/参考/口型任一变化都要重生成。
for (const [label, patch] of [
  ["video_route", { video_route: "ref2va" }],
  ["model_id", { model_id: "minimaxH3Reference" }],
  ["provider", { provider: "other" }],
  ["tail_frame_from", { tail_frame_from: "S002" }],
  ["reference_video_from", { reference_video_from: "S002" }],
  ["audio_reference_files", { audio_reference_files: ["05_audio/line1.mp3"] }],
  ["lip_mode", { lip_mode: "sync" }],
  ["prompt_language", { prompt_language: "bilingual" }],
  ["generation_resolution", { generation_resolution: "768P" }],
]) {
  assert.notEqual(
    clipFingerprint({ ...plan, ...patch }).digest,
    clipFingerprint(plan).digest,
    `改 ${label} 应改变指纹`,
  );
}

// 供应商写法差异（Toonflow 常带 .ts）不应造成全员误判过期。
assert.equal(
  clipFingerprint({ ...plan, provider: "yuyanAi.ts" }).digest,
  clipFingerprint(plan).digest,
  "provider 扩展名应归一化",
);

// 分镜里多出来的非画面字段不应参与摘要。
assert.equal(
  clipFingerprint({
    ...plan,
    shot: { ...shot, status: "approved", review_note: "已过审" },
  }).digest,
  clipFingerprint(plan).digest,
  "状态/审阅字段不参与指纹",
);

console.log("clip-fingerprint.test：全部通过");
