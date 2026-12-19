import assert from "node:assert/strict";
import {
  adaptFramePrompt,
  adaptShotPrompt,
  buildReferenceManifest,
  modelDeclarationForTasks,
  modelPromptProfile,
  promptAdapterContractOf,
  referenceManifestForModel,
  storyboardReferenceProblems,
} from "../lib/model-prompt-adapter.mjs";
import { channelContractOf } from "../lib/channel-gate.mjs";
import { clipFingerprint } from "../lib/clip-fingerprint.mjs";
import { promptContractProblems } from "../lib/prompt-contract.mjs";
import { bilingualPrompt } from "../lib/prompt-language.mjs";

const fl2va = { providerId: "p", modelId: "frames", mode: ["endFrameOptional"] };
const imageOnly = { providerId: "p", modelId: "image-only", mode: ["imageReference:3"] };
const multimodal = { providerId: "p", modelId: "multi", mode: ["imageReference:2", "videoReference:1", "audioReference:1"] };
const custom = { ...imageOnly, modelId: "custom", prompt_profile: { id: "vendor-concise-v2", style: "reference-slots", reference_labels: { image: "IMG" } } };
const shot = { shot_id: "S001", ratio: "9:16", start_state: "抬起左手", action: "向左转身", end_state: "站稳" };
const image = { kind: "character", id: "C01", rel: "05_assets/characters/C01.png", use: "identity" };
const video = { fromShotId: "S000", rel: "05_assets/tail-clips/S000_tail.mp4", use: "motion_structure" };
const audio = { rel: "05_audio/voice/L01.wav", use: "lipsync" };

const manifest = buildReferenceManifest({ images: [image], videos: [video], audios: [audio] });
assert.equal(manifest.problems.length, 0);
assert.equal(manifest.entries.length, 3);
assert.equal(manifest.entries[0].slot, "Picture 1");
assert.equal(manifest.entries[0].purpose, "identity");
assert.ok(manifest.entries[0].retain[0].includes("脸型"));
assert.ok(manifest.entries[0].ignore.includes("背景"));
assert.equal(manifest.entries[1].purpose, "motion_structure");
assert.equal(manifest.entries[2].purpose, "lipsync");

const refPrompt = adaptShotPrompt({ profile: modelPromptProfile(multimodal), shot, manifest, contentLines: ["风格：写实"] });
assert.match(refPrompt, /单镜参考生成/);
assert.match(refPrompt, /Picture 1.*identity.*脸型/);
assert.match(refPrompt, /Video 1.*motion_structure/);
assert.match(refPrompt, /Audio 1.*lipsync/);
assert.doesNotMatch(refPrompt, /Video 1 = 无/);

const flManifest = buildReferenceManifest({ images: [{ kind: "frame", id: "S001", rel: "05_assets/frames/S001.png" }] });
const flPrompt = adaptShotPrompt({ profile: modelPromptProfile(fl2va, { route: "fl2va" }), shot, manifest: flManifest });
assert.match(flPrompt, /首尾帧约束/);
assert.doesNotMatch(flPrompt, /Video 1/);
assert.notEqual(flPrompt, refPrompt);

const imageOnlyPrompt = adaptShotPrompt({ profile: modelPromptProfile(imageOnly), shot, manifest: buildReferenceManifest({ images: [image] }) });
assert.doesNotMatch(imageOnlyPrompt, /Video 1/);
const customPrompt = adaptShotPrompt({ profile: modelPromptProfile(custom), shot, manifest: buildReferenceManifest({ images: [image] }), referenceLabels: { image: "IMG" } });
assert.match(customPrompt, /IMG 1/);
assert.notEqual(modelPromptProfile(imageOnly).id, modelPromptProfile(custom).id);

assert.ok(referenceManifestForModel(imageOnly, buildReferenceManifest({ images: [image], videos: [video] })).some((item) => item.includes("超过模型声明上限 0")));
assert.ok(storyboardReferenceProblems({ characters: ["C01"], scene_id: "L01", references: [{ id: "C01", kind: "character", use: "unknown" }] }, { route: "ref2va", model: multimodal }).problems.some((item) => item.includes("无效")));
assert.ok(storyboardReferenceProblems({ characters: ["C01"] }, { route: "ref2va", model: multimodal }).problems.some((item) => item.includes("没有显式 use")));
assert.ok(storyboardReferenceProblems({ audio_reference: [{ file: "a.wav", use: "timbre" }] }, { route: "ref2va", model: imageOnly }).problems.some((item) => item.includes("模型上限 0")));
assert.ok(storyboardReferenceProblems({ audio_reference: { file: "a.wav", use: "timbre" } }, { route: "fl2va", model: multimodal }).problems.some((item) => item.includes("不支持")));

const framePrompt = adaptFramePrompt({ profile: modelPromptProfile(imageOnly, { media: "image" }), contentLines: ["主体：C01"], manifest: buildReferenceManifest({ images: [image] }) });
assert.match(framePrompt, /逐图参考职责/);
assert.match(framePrompt, /参考图 1/);

const config = { channels: { route: "A", image_model: "p/image", video_model: "p/multi" }, production_profile: { image: { spec: "p/image", modes: ["multiReference"] }, video: { spec: "p/multi", modes: ["imageReference:1"] } } };
const contract = channelContractOf(config);
assert.equal(contract.prompt_adapter, promptAdapterContractOf({ image: config.production_profile.image, video: config.production_profile.video }).digest);
assert.notEqual(contract.digest, channelContractOf({ ...config, production_profile: { ...config.production_profile, video: { ...config.production_profile.video, prompt_profile: { id: "vendor-concise-v2" } } } }).digest);
assert.equal(modelPromptProfile(fl2va, { media: "image" }).id, "frame-composition-v1", "图片模型使用首帧构图模板");
assert.equal(modelPromptProfile(imageOnly, { media: "image" }).id, "frame-composition-v1", "首帧不按视频参考槽模板生成");
assert.notEqual(clipFingerprint({ shot }).digest, clipFingerprint({ shot, prompt_adapter: "vendor-concise-v2" }).digest);
assert.equal(modelPromptProfile(modelDeclarationForTasks(custom)).id, "vendor-concise-v2", "任务预览与实际生成共用完整模型声明");
const refOnlyProfile = modelPromptProfile(
  { spec: "yuyanAi/minimaxH3Reference" },
  { route: "fl2va" },
);
assert.equal(refOnlyProfile.route_supported, false, "规范只覆盖 ref2va 时不能声明支持 fl2va");
assert.deepEqual(refOnlyProfile.supported_routes, ["ref2va"]);
assert.equal(refOnlyProfile.renderer, null, "路线不匹配时不能借用基础条目的渲染器");
assert.deepEqual(promptContractProblems(
  { renderer: "minimax-h3-fl2va" },
  "integrated_multimodal_description: action\noverall_soundscape: wind\nnon_diegetic_music: N/A",
), []);
assert.ok(promptContractProblems(
  { renderer: "minimax-h3-ref2va" },
  "subject_definitions:\nsummary:\nretention_analysis:\ndetailed_description:\noverall_soundscape:\nnon_diegetic_music:",
).length === 0);
assert.ok(promptContractProblems(
  { renderer: "seedance2-fl2va" },
  "首尾帧对齐：\n素材锚定：\n场景锚定：\n镜头轨：\n声音轨：\n硬锁：\n段末状态：\n@视频1",
  { language: "zh" },
).some((item) => item.includes("禁止出现外来标签")));
assert.ok(promptContractProblems(
  { renderer: "seedance2" },
  "特别注意：\n素材锚定：\n场景锚定：\n镜头轨：\n声音轨：\n硬锁：\n段末状态：",
  { language: "zh" },
).length === 0);
const seedanceContractProfile = {
  id: "seedance-contract-test",
  renderer: "seedance2",
  language: "zh",
  style: "reference-slots",
};
assert.throws(
  () => adaptShotPrompt({ profile: seedanceContractProfile, shot, manifest, renderedPrompt: "缺少结构的提示词", submit: "zh" }),
  (error) => error.code === 2 && /特别注意/.test(error.message),
);
const zhSeedanceBody = "特别注意：\n素材锚定：\n场景锚定：\n镜头轨：\n声音轨：\n硬锁：\n段末状态：";
assert.equal(
  adaptShotPrompt({
    profile: seedanceContractProfile,
    shot,
    manifest,
    renderedPrompt: bilingualPrompt("Special attention:\nMaterial anchoring:\nScene anchoring:\nShot track:\nSound track:\nHard locks:\nEnd state:", zhSeedanceBody),
    submit: "zh",
  }).includes("特别注意："),
  true,
  "双语对照只验证实际提交的中文块",
);
console.log("model-prompt-adapter：模型模板、逐素材职责、能力闸门与版本失效均通过");
