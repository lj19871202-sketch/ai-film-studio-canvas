#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  LIP_MODES,
  framePromptLineFor,
  lipSyncCapabilityOf,
  nativeAudioOf,
  resolveLipSync,
  speechWindowOf,
  validateLipSync,
} from "../lib/lip-sync.mjs";
import { DEFAULT_STORYBOARD_RULES } from "../lib/storyboard-rules.mjs";

const rules = DEFAULT_STORYBOARD_RULES;
const line = {
  line_id: "L001",
  character: "C01",
  speaker_id: "C01",
  text: "这是台词",
  source_type: "visible",
};
const shot = {
  shot_id: "S001",
  characters: ["C01"],
  audio_mode: "replace",
};

assert.equal(
  resolveLipSync({ shot, spokenLines: [line], rules }).mode,
  LIP_MODES.SYNC,
  "后期配音的可对白镜头必须给 sync，而不是闭嘴",
);
assert.match(
  resolveLipSync({ shot, spokenLines: [line], rules }).prompt,
  /C01/,
  "口型提示词必须点名唯一说话人",
);

assert.equal(
  resolveLipSync({
    shot: { ...shot, audio_mode: "mute" },
    spokenLines: [line],
    rules,
  }).mode,
  LIP_MODES.CLOSED,
  "显式静音镜头闭嘴",
);

assert.equal(
  resolveLipSync({
    shot,
    spokenLines: [{ ...line, source_type: "offscreen" }],
    rules,
  }).mode,
  LIP_MODES.CLOSED,
  "画外音不要求画面人员对口型",
);

assert.equal(
  resolveLipSync({
    shot,
    spokenLines: [line],
    nativeAudio: true,
    rules,
  }).mode,
  LIP_MODES.SYNC,
  "模型支持原生音频但本片仍后期配音时，必须按 sync 写口型",
);

assert.equal(
  resolveLipSync({
    shot: { ...shot, native_dialogue: true },
    spokenLines: [line],
    nativeAudio: true,
    rules,
  }).mode,
  LIP_MODES.NATIVE,
  "只有镜头显式 native_dialogue 才走 native",
);

assert.equal(
  resolveLipSync({
    shot: { ...shot, native_dialogue: true },
    spokenLines: [line],
    nativeAudio: null,
    rules,
  }).mode,
  LIP_MODES.SYNC,
  "模型不支持原生音频时，显式申请也要退回后期配音口型",
);

assert.equal(
  resolveLipSync({
    shot: { ...shot, audio_reference: { line_id: "L001", use: "lipsync" } },
    spokenLines: [line],
    audioReferences: [{ file: "05_audio/voice/L001.mp3", use: "lipsync" }],
    lipSyncCapability: true,
    rules,
  }).mode,
  LIP_MODES.AUDIO_DRIVEN,
  "模型已验证支持唇形驱动时，lipsync 参考才让嘴跟随音频",
);

const downgraded = resolveLipSync({
  shot: { ...shot, audio_reference: { line_id: "L001", use: "lipsync" } },
  spokenLines: [line],
  audioReferences: [{ file: "05_audio/voice/L001.mp3", use: "lipsync" }],
  lipSyncCapability: null,
  rules,
});
assert.equal(
  downgraded.mode,
  LIP_MODES.SYNC,
  "模型未验证唇形驱动时，lipsync 必须降级为后期配音口型",
);
assert.equal(downgraded.lipsync_downgraded, true);
assert.equal(downgraded.audio_reference_use, "timbre");

assert.equal(
  resolveLipSync({
    shot: { ...shot, audio_reference: { line_id: "L001", use: "lipsync" } },
    spokenLines: [line],
    audioReferences: [{ file: "05_audio/voice/L001.mp3", use: "lipsync" }],
    lipSyncCapability: false,
    rules,
  }).mode,
  LIP_MODES.SYNC,
  "模型明确不支持唇形驱动时，不能按 audio-driven 走",
);

assert.equal(
  nativeAudioOf({ mode: [["imageReference:9", "audio"]] }),
  true,
  "Toonflow 原始 mode 里的 audio 也要识别为原生音频",
);
assert.equal(nativeAudioOf({ modes: ["imageReference:9"] }), null);
assert.equal(lipSyncCapabilityOf({ audio_capability: { lip_sync: true } }), true);
assert.equal(lipSyncCapabilityOf({ modes: ["audioReference:3"] }), null);
assert.equal(lipSyncCapabilityOf({ lip_sync: false }), false);

const window = speechWindowOf({
  spokenLines: [line],
  voiceManifest: { lines: [{ line_id: "L001", duration: 3.4 }] },
  rules,
});
assert.equal(window.seconds, 3.4);
assert.equal(window.source, "voice-manifest");

const estimated = speechWindowOf({ spokenLines: [line], rules });
assert.equal(estimated.source, "estimated");
assert.ok(estimated.seconds > 0);

assert.match(framePromptLineFor({ mode: LIP_MODES.SYNC, mouth_owner: "C01" }), /起始口型/);
assert.match(framePromptLineFor({ mode: LIP_MODES.CLOSED }), /嘴唇闭合/);

const ambiguous = validateLipSync(shot, {
  spokenLines: [
    { ...line, line_id: "L001", speaker_id: "C01" },
    { ...line, line_id: "L002", speaker_id: "C02", character: "C02" },
  ],
});
assert.equal(ambiguous.errors.length, 1, "多人可见对白未写 owner 必须硬错");
assert.match(ambiguous.errors[0], /visible_mouth_owner/);

const wrongOwner = validateLipSync(
  { ...shot, visible_mouth_owner: "C09" },
  { spokenLines: [line] },
);
assert.equal(wrongOwner.errors.length, 1, "owner 不在本镜角色里必须硬错");

const mixedWithOwner = validateLipSync(
  { ...shot, characters: ["C01", "C02"], visible_mouth_owner: "C01" },
  {
    spokenLines: [
      { ...line, line_id: "L001", speaker_id: "C01" },
      { ...line, line_id: "L002", speaker_id: "C02", character: "C02" },
    ],
  },
);
assert.equal(
  mixedWithOwner.errors.length,
  1,
  "同一镜多人说话时不能只指定一个 owner 假装只有一人动嘴",
);
assert.match(mixedWithOwner.errors[0], /mouth_mode="chorus"/);

const chorus = validateLipSync(
  {
    ...shot,
    characters: ["C01", "C02"],
    visible_mouth_owner: "C01",
    mouth_mode: "chorus",
    non_speaker_mouth_state: "另一名角色同声齐喊",
  },
  {
    spokenLines: [
      { ...line, line_id: "L001", speaker_id: "C01" },
      { ...line, line_id: "L002", speaker_id: "C02", character: "C02" },
    ],
  },
);
assert.equal(chorus.errors.length, 0, "显式 chorus 应允许多人同声");

const offscreenWithOwner = validateLipSync(
  { ...shot, visible_mouth_owner: "C01" },
  { spokenLines: [{ ...line, source_type: "phone" }] },
);
assert.equal(offscreenWithOwner.errors.length, 1, "电话声指定对口型必须硬错");

const nativeButMuted = validateLipSync(
  { ...shot, native_dialogue: true, audio_mode: "mute" },
  { spokenLines: [line] },
);
assert.equal(nativeButMuted.errors.length, 1, "原生音频与 mute 冲突必须硬错");

const ok = validateLipSync(
  { ...shot, non_speaker_mouth_state: "其余角色侧脸闭嘴" },
  { spokenLines: [line] },
);
assert.equal(ok.errors.length, 0);

console.log("lip-sync.test：全部通过");
