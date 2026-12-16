import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolveShotAudioReferences } from "../lib/audio-reference.mjs";
import {
  adaptShotPrompt,
  buildDedicatedPrompt,
  buildReferenceManifest,
  modelPromptProfile,
} from "../lib/model-prompt-adapter.mjs";
import {
  splitBilingualPrompt,
  submittedPromptOf,
} from "../lib/prompt-language.mjs";

const model = {
  spec: "toonflow/MiniMax-H3",
  mode: ["imageReference:9", "videoReference:3", "audioReference:3", "endFrameOptional"],
};
const shot = {
  shot_id: "S001",
  duration: 5,
  start_state: "林深站在门内侧",
  action: "林深抬眼看门口",
  mid_state: "手指收紧",
  end_state: "停在门边",
  camera_move: "固定机位，缓慢推近",
};

const fl = modelPromptProfile(model, { route: "fl2va" });
assert.equal(fl.renderer, "minimax-h3-fl2va");
assert.equal(fl.max_chars, 7000);
assert.equal(fl.limits.image, 2);

const flPrompt = buildDedicatedPrompt(fl, {
  shot,
  startFrame: { id: "S001" },
  endFrame: { id: "S001_end" },
  duration: 5,
  styleText: "写实电影感，冷色调",
  sceneText: "旧档案室",
  subjectText: "林深，短发，深灰外套",
  startState: shot.start_state,
  action: shot.action,
  midState: shot.mid_state,
  cameraMove: shot.camera_move,
  endState: shot.end_state,
  spokenLines: [{ character: "林深", text: "谁在外面？" }],
  soundDesign: "室外风声与铁柜轻响",
  mustHit: ["右手握紧门把"],
});

assert.match(
  flPrompt,
  /^How the reference pictures align with the target video — Picture 1 \(from \[Shot 1\]\) aligns with the 0\.00-second mark/,
);
assert.match(flPrompt, /Picture 2 \(from \[Shot 1\]\) aligns with the 5\.00-second mark/);
assert.match(flPrompt, /integrated_multimodal_description: \[Shot 1\]/);
assert.match(flPrompt, /overall_soundscape: 室外风声与铁柜轻响/);
assert.match(flPrompt, /non_diegetic_music: N\/A/);
assert.match(flPrompt, /林深 \(S1\) says: <d>\[Chinese\] 谁在外面？<\/d>/);
assert.match(flPrompt, /The camera pushes in at slow speed/);
assert.doesNotMatch(flPrompt, /Static Shot/);
assert.doesNotMatch(flPrompt, /任务：|模型提示词规范|Picture 1 =/);

const ref = modelPromptProfile(model, { route: "ref2va" });
assert.equal(ref.renderer, "minimax-h3-ref2va");
assert.equal(ref.limits.image, 9);
assert.equal(ref.limits.video, 3);
assert.equal(ref.limits.audio, 3);
assert.equal(ref.total_reference_limit, 12);

const manifest = buildReferenceManifest({
  images: [
    { kind: "frame", id: "S001", rel: "05_assets/frames/S001.png", use: "composition" },
    {
      kind: "character",
      id: "C01",
      name: "林深",
      rel: "05_assets/characters/C01.png",
      use: "identity",
      anchors: "短发，深灰外套",
    },
    { kind: "location", id: "L01", name: "旧档案室", rel: "05_assets/locations/L01.png", use: "space" },
  ],
  videos: [{ fromShotId: "S000", rel: "05_assets/tail-clips/S000_tail.mp4", use: "continuation" }],
  audios: [{ rel: "05_audio/voice/L001.wav", use: "lipsync" }],
});
const refPrompt = buildDedicatedPrompt(ref, {
  shot,
  manifest,
  subjectText: "林深，短发，深灰外套",
  sceneText: "旧档案室，铁柜沿墙排列",
  startState: shot.start_state,
  action: shot.action,
  midState: shot.mid_state,
  endState: shot.end_state,
  cameraMove: shot.camera_move,
  styleText: "写实电影感，冷色调",
  spokenLines: [{ character: "林深", text: "谁在外面？" }],
  soundDesign: "室外风声与铁柜轻响",
});

const order = [
  "subject_definitions:",
  "summary:",
  "retention_analysis:",
  "detailed_description:",
  "overall_soundscape:",
  "non_diegetic_music:",
];
let cursor = -1;
for (const section of order) {
  const index = refPrompt.indexOf(section);
  assert.ok(index > cursor, `${section} 必须按官方六段顺序出现`);
  cursor = index;
}
assert.match(refPrompt, /\[video continuation \+ keyframe completion \+ reference generation \+ audio reference\]/);
assert.match(refPrompt, /<Subject 1> is 林深 \(S1\) from <Picture 2>, with 短发，深灰外套\./);
assert.doesNotMatch(refPrompt, /^<Picture 2>/m);
assert.match(refPrompt, /<Subject 1> \(appears in \[Shot 1\]\): fully_preserved/);
assert.match(refPrompt, /<Video 1> \(continuation source\): partially_preserved/);
assert.match(refPrompt, /<Audio 1> is the lip-sync reference for <Subject 1> \(S1\)\./);
assert.match(refPrompt, /<Audio 1>: reference - mouth movement/);
assert.doesNotMatch(refPrompt, /Picture 1 =|模型提示词规范|任务：/);

const bilingualShot = {
  ...shot,
  prompt_i18n: {
    en: {
      style: "live-action, cinematic, cold desaturated palette",
      subject: "Lin Shen, short hair, dark grey coat",
      scene: "an old archive room",
      start_state: "Lin Shen stands just inside the doorway",
      action: "Lin Shen lifts his eyes toward the entrance",
      mid_state: "his fingers tighten",
      end_state: "he stops beside the door",
      camera_move: "locked-off camera, slow Push In",
      focus: "his right hand on the door handle",
      framing: "medium close-up, subject on the right third",
      lighting: "cold window light from the left",
      performance: "his gaze stays low, then lifts on a half-beat",
      sound: "wind outside and a soft metallic rattle",
      must_hit: ["his right hand grips the door handle"],
    },
  },
};

const relay = buildDedicatedPrompt(ref, {
  language: "bilingual",
  shot: { ...bilingualShot, link: { mode: "image-relay" } },
  manifest: { entries: [manifest.entries[0]] },
});
assert.match(relay, /last usable frame of the previous shot/);
assert.match(relay, /上一镜可用段末帧/);
assert.doesNotMatch(relay, /keyframe completion|video continuation|<Video 1>|first-frame|开场沿用/);
assert.match(relay, /<Picture 1>: partially_preserved/);

const enPrompt = buildDedicatedPrompt(fl, {
  language: "en",
  shot: bilingualShot,
  startFrame: { id: "S001" },
  endFrame: { id: "S001_end" },
  duration: 5,
  styleText: "写实电影感，冷色调",
  sceneText: "旧档案室",
  subjectText: "林深，短发，深灰外套",
  startState: shot.start_state,
  action: shot.action,
  midState: shot.mid_state,
  cameraMove: shot.camera_move,
  endState: shot.end_state,
  spokenLines: [{ character: "林深", text: "谁在外面？" }],
  soundDesign: "室外风声与铁柜轻响",
  mustHit: ["右手握紧门把"],
});
assert.match(enPrompt, /Lin Shen, short hair, dark grey coat\./);
assert.match(enPrompt, /^[\s\S]*integrated_multimodal_description: \[Shot 1\] Live-action, cinematic, cold desaturated palette\./);
assert.match(enPrompt, /Lin Shen lifts his eyes toward the entrance\./);
assert.match(enPrompt, /The camera pushes in at slow speed\./);
assert.doesNotMatch(enPrompt, /The continuous action:|Midway:|At the start:/);
assert.match(enPrompt, /clearly shows the following: his right hand grips the door handle\./);
assert.match(enPrompt, /overall_soundscape: wind outside and a soft metallic rattle/);
assert.doesNotMatch(enPrompt, /必须看见|连续动作：/);

const bilingualPromptText = buildDedicatedPrompt(fl, {
  language: "bilingual",
  shot: bilingualShot,
  startFrame: { id: "S001" },
  endFrame: { id: "S001_end" },
  duration: 5,
  styleText: "写实电影感，冷色调",
  sceneText: "旧档案室",
  subjectText: "林深，短发，深灰外套",
  startState: shot.start_state,
  action: shot.action,
  midState: shot.mid_state,
  cameraMove: shot.camera_move,
  endState: shot.end_state,
  spokenLines: [{ character: "林深", text: "谁在外面？" }],
  mustHit: ["右手握紧门把"],
});
const pair = splitBilingualPrompt(bilingualPromptText);
assert.ok(pair, "双语提示词必须带 EN/ZH 分隔线");
assert.match(pair.en, /Lin Shen lifts his eyes/);
assert.match(pair.zh, /林深抬眼看门口/);
assert.equal(submittedPromptOf(bilingualPromptText, "en"), pair.en);
assert.equal(submittedPromptOf(bilingualPromptText, "zh"), pair.zh);

const zhPrompt = buildDedicatedPrompt(fl, {
  language: "zh",
  shot,
  startFrame: { id: "S001" },
  duration: 5,
  startState: shot.start_state,
  action: shot.action,
  endState: shot.end_state,
  cameraMove: shot.camera_move,
});
assert.match(zhPrompt, /integrated_multimodal_description: \[Shot 1\]/);
assert.match(zhPrompt, /overall_soundscape:/);
assert.match(zhPrompt, /non_diegetic_music: N\/A/);
assert.match(zhPrompt, /0\.00 seconds.*<Picture 1>/);
const tailOnly = buildDedicatedPrompt(fl, { endFrame: {}, duration: 6.5, endState: "手停在门边" });
assert.match(tailOnly, /<Picture 1> .*6\.50-second mark/);
assert.doesNotMatch(tailOnly, /Picture 2/);

const voiceoverPrompt = buildDedicatedPrompt(fl, {
  language: "en",
  shot: bilingualShot,
  duration: 5,
  startState: shot.start_state,
  action: shot.action,
  endState: shot.end_state,
  spokenLines: [
    {
      character: "林深",
      text: "谁在外面？",
      audio_mode: "OS",
      scenetrans: true,
      cutoff: true,
    },
  ],
});
assert.match(voiceoverPrompt, /says in an off-screen voiceover/);
assert.match(voiceoverPrompt, /lips remain completely closed/);
assert.match(voiceoverPrompt, /<scenetrans>/);
assert.match(voiceoverPrompt, /<cutoff>/);

const cameraPrompt = buildDedicatedPrompt(fl, {
  language: "en",
  shot,
  duration: 5,
  action: shot.action,
  cameraMove: "快速下降，顺时针旋转",
});
assert.match(cameraPrompt, /Pedestal Down/);
assert.match(cameraPrompt, /Roll Clockwise/);
assert.match(cameraPrompt, /快速下降/);

const bilingualRef = buildDedicatedPrompt(ref, {
  language: "bilingual",
  shot: bilingualShot,
  manifest,
  subjectText: "林深，短发，深灰外套",
  sceneText: "旧档案室，铁柜沿墙排列",
  startState: shot.start_state,
  action: shot.action,
  endState: shot.end_state,
  cameraMove: shot.camera_move,
  spokenLines: [{ character: "林深", text: "谁在外面？" }],
});
const refPair = splitBilingualPrompt(bilingualRef);
assert.ok(refPair, "Ref2VA 双语版必须有 EN/ZH 分隔线");
for (const prompt of [refPair.zh, refPair.en]) {
  assert.deepEqual(prompt.match(/^[a-z_]+:/gm), order);
  assert.match(prompt, /detailed_description:\n[^\n]+\n\[Shot 1\] /);
  assert.doesNotMatch(prompt.split("retention_analysis:")[1].split("detailed_description:")[0], /\(S\d+\)/);
}
assert.match(refPair.zh, /<Subject 1>抬眼看门口/);
assert.match(refPair.en, /subject_definitions:/);
assert.match(refPair.en, /reference generation/);

const first = { character: "林深", speaker_id: "C01", line_id: "L1", text: "谁？", voice_description: "低哑慢声" };
const second = { character: "陈雨", speaker_id: "C02", line_id: "L2", text: "是我。", source_type: "phone" };
const third = { character: "林深", speaker_id: "C01", line_id: "L3", text: "等我。" };
const scriptLines = new Map([first, second, third].map((line) => [line.line_id, line]));
const audio = resolveShotAudioReferences(fileURLToPath(new URL("../../", import.meta.url)), { audio_reference: [
  { file: "SKILL.md", line_id: "L1", use: "lipsync" },
  { file: "README.md", speaker_id: "C02", use: "timbre" },
] });
assert.equal(audio.error, undefined);
const twoPeople = buildReferenceManifest({
  images: [second, first].map((line) => ({ kind: "character", name: line.character, id: line.speaker_id, rel: `${line.speaker_id}.png` })),
  audios: audio.references,
});
const conversation = {
  shot: { ...shot, voice_at: 0.25, visible_mouth_owner: "C01" },
  handleIn: 0.2, manifest: twoPeople, scriptLines, spokenLines: [second, third],
  voiceManifest: { lines: [{ line_id: "L2", duration: 1.25 }, { line_id: "L3", duration: 1 }] },
  hints: ["Transition: hard cut."], lipSync: { lip_mode: "sync", lipsync_downgraded: true },
};
const talk = buildDedicatedPrompt(ref, conversation);
assert.match(talk, /<Audio 1> is the voice-timbre reference for <Subject 2> \(S1\)/);
assert.match(talk, /<Audio 2> is the voice-timbre reference for <Subject 1> \(S2\)/);
assert.match(talk, /From 00:00\.450 to 00:01\.700, <Subject 1> \(S2\) says in an off-screen voiceover/);
assert.match(talk, /From 00:01\.850 to 00:02\.850, <Subject 2> \(S1\), with 低哑慢声, mouths/);
assert.match(talk, /once each in order, without overlap/);
assert.doesNotMatch(talk, /Transition:|lip-sync reference|谁？/);
assert.throws(() => buildDedicatedPrompt(ref, { ...conversation, manifest: buildReferenceManifest({ audios: [{ file: "v.mp3" }] }) }), /speaker_id/);
const next = buildDedicatedPrompt(fl, { scriptLines, spokenLines: [second] });
assert.match(next, /陈雨 \(S2\)/);
assert.doesNotMatch(next, /00:00/);
const translated = buildDedicatedPrompt(fl, {
  language: "en", scriptLines, spokenLines: [third],
  shot: { prompt_i18n: { en: { names: { C01: "Lin Shen" }, voices: { C01: "a low, raspy voice" } } } },
});
assert.match(translated, /Lin Shen \(S1\), with a low, raspy voice, says: <d>\[Chinese\] 等我。<\/d>/);
assert.doesNotMatch(translated, /低哑慢声|林深/);
const silent = buildDedicatedPrompt(fl, { shot: { audio_mode: "mute" }, spokenLines: [first] });
assert.doesNotMatch(silent, /<d>|\(S1\)/);
assert.match(silent, /dialogue-free/);
const packageShot = { printed_text: "晨光", in_image_text: "开门", prompt_i18n: { en: { printed_text: "Sunrise" } } };
for (const [textStrategy, expected] of [["none", ""], ["post", "晨光"], ["in_image", "开门"]]) {
  const result = buildDedicatedPrompt(fl, {
    language: "bilingual", textStrategy, shot: packageShot,
    styleText: "暖光\n避免：水印、logo、塑料质感、杂乱文字", hints: ["运镜动感 3/10：正反打", "表演强度 4/10：克制"],
  });
  assert.doesNotMatch(result, /水印|logo|杂乱文字|正反打|\/10/);
  assert.match(result, /塑料质感/);
  assert.deepEqual(result.match(/"[^"]+"/g) || [], expected ? Array(2).fill(`"${expected}"`) : []);
}

assert.throws(
  () => adaptShotPrompt({ profile: ref, shot, manifest }),
  (error) => error.code === 2 && /minimax-h3-ref2va/.test(error.message),
);

const longPrompt = buildDedicatedPrompt(fl, {
  shot,
  startFrame: { id: "S001" },
  duration: 5,
  styleText: "长描述".repeat(2500),
});
assert.throws(
  () => adaptShotPrompt({ profile: fl, shot, manifest, renderedPrompt: longPrompt }),
  (error) => error.code === 2 && /max_chars=7000/.test(error.message),
);

console.log("minimax-h3-prompt：FL2VA 三字段、Ref2VA 官方六段、参考标签与 7000 字闸门均通过");
