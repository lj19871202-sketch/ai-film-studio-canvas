import assert from "node:assert/strict";
import {
  adaptShotPrompt,
  buildDedicatedPrompt,
  buildReferenceManifest,
  modelPromptProfile,
} from "../lib/model-prompt-adapter.mjs";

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
  /^How the reference pictures align with the target video — <Picture 1> \(from \[Shot 1\]\) aligns with the 0\.00-second mark/,
);
assert.match(flPrompt, /<Picture 2> \(from \[Shot 1\]\) aligns with the 5\.00-second mark/);
assert.match(flPrompt, /integrated_multimodal_description: \[Shot 1\]/);
assert.match(flPrompt, /overall_soundscape: 室外风声与铁柜轻响/);
assert.match(flPrompt, /non_diegetic_music: N\/A/);
assert.match(flPrompt, /林深 \(S1\) says: <d>\[Chinese\] 谁在外面？<\/d>/);
assert.match(flPrompt, /The camera uses Push In（固定机位，缓慢推近）/);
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
assert.match(refPrompt, /<Subject 1> is the character shown in <Picture 2>, with 短发，深灰外套\./);
assert.match(refPrompt, /<Subject 1> \(appears in \[Shot 1\]\): fully_preserved/);
assert.match(refPrompt, /<Video 1> \(continuation source\): partially_preserved/);
assert.match(refPrompt, /<Audio 1> is the lip-sync reference for <Subject 1> \(S1\)\./);
assert.match(refPrompt, /<Audio 1>: reference - mouth movement/);
assert.doesNotMatch(refPrompt, /Picture 1 =|模型提示词规范|任务：/);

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
