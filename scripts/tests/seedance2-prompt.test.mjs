import assert from "node:assert/strict";
import {
  adaptShotPrompt,
  buildReferenceManifest,
  modelPromptProfile,
  referenceManifestForModel,
} from "../lib/model-prompt-adapter.mjs";
import {
  SEEDANCE_DURATION_RANGE,
  SEEDANCE_PROMPT_SOFT_LIMIT,
  buildSeedance2Fl2vaPrompt,
  buildSeedance2Prompt,
} from "../lib/seedance2-prompt.mjs";
import { splitBilingualPrompt, submittedPromptOf } from "../lib/prompt-language.mjs";

const model = {
  spec: "toonflow/Seedance 2.0",
  mode: ["imageReference:9", "videoReference:3", "audioReference:3"],
};
const profile = modelPromptProfile(model, { route: "ref2va" });
assert.equal(profile.renderer, "seedance2");
assert.equal(profile.max_chars, 2000);
assert.equal(profile.limits.image, 9);
assert.equal(profile.reference_labels.image, "@图片");

const shot = {
  shot_id: "S001",
  characters: ["C01"],
  props: ["P01"],
  scene_id: "L01",
  start_state: "林深站在门内侧",
  action: "林深抬眼看向门口",
  camera_move: "固定机位，轻微推近",
  end_state: "林深停在门边，视线锁定门口",
  printed_text: "旧档案",
};
const relay = buildSeedance2Prompt({
  shot: { ...shot, link: { mode: "image-relay" } },
  manifest: buildReferenceManifest({ images: [{ kind: "frame", fromShotId: "S000", rel: "S000_tail.png" }] }),
});
assert.match(relay, /上一镜可用段末帧/);
assert.doesNotMatch(relay, /本镜第 0 秒首帧|@视频1/);

const manifest = buildReferenceManifest({
  images: [
    {
      kind: "frame",
      id: "S001",
      rel: "05_assets/frames/S001.png",
      use: "composition",
      name: "计划首帧",
    },
    {
      kind: "character",
      id: "C01",
      name: "林深",
      rel: "05_assets/characters/C01.png",
      use: "identity",
      anchors: "林深，短发，深灰外套；固定特征：左眉疤",
    },
    {
      kind: "location",
      id: "L01",
      name: "旧档案室",
      rel: "05_assets/locations/L01.png",
      use: "space",
    },
    {
      kind: "prop",
      id: "P01",
      name: "旧档案",
      rel: "05_assets/props/P01.png",
      use: "state",
    },
  ],
  videos: [
    {
      fromShotId: "S000",
      rel: "05_assets/tail-clips/S000_tail.mp4",
      use: "continuation",
    },
  ],
  audios: [
    {
      rel: "05_audio/voice/L001.wav",
      use: "lipsync",
    },
  ],
  labels: profile.reference_labels,
});

const prompt = buildSeedance2Prompt({
  shot,
  manifest,
  subjectText: "林深，短发，深灰外套",
  sceneText: "旧档案室，铁柜沿墙排列",
  propText: "旧档案，牛皮纸封面",
  dialogue: "林深：谁在外面？",
  startState: shot.start_state,
  action: shot.action,
  cameraMove: shot.camera_move,
  endState: shot.end_state,
  printedText: shot.printed_text,
  lipSync: { prompt: "口型：林深按音频参考自然开口。" },
  soundDesign: "室外风声与铁柜轻响",
});
assert.match(prompt, /素材锚定/);
assert.match(prompt, /@图片1/);
assert.match(prompt, /@图片2/);
assert.match(prompt, /<林深>/);
assert.match(prompt, /将 @图片2 中的短发、深灰外套定义为 <林深>/);
assert.match(
  prompt,
  /@图片2 只提供 <林深> 的身份、外观和服装，不继承该图姿势、构图和背景；后续镜头只写 <林深>/,
);
assert.match(prompt, /<林深> 固定特征：左眉疤/);
assert.match(prompt, /使用 @视频1 作为上一段成片视频/);
assert.match(prompt, /不重置 <林深> 的身份/);
assert.match(prompt, /@音频1/);
assert.match(prompt, /旧档案/);
assert.doesNotMatch(prompt, /Picture 1/);
assert.doesNotMatch(prompt, /9:16|1080p|参考生视频|多模态参考/);
assert.ok(
  prompt.startsWith("使用 @视频1 作为上一段成片视频"),
  "视频延长启动句必须在纯净提示词最前面",
);
assert.equal(SEEDANCE_PROMPT_SOFT_LIMIT, 1900);

// FL2VA 只接受首帧+尾帧两张图，不能把 Ref2VA 的多模态参考混进来。
const fl2vaManifest = buildReferenceManifest({
  images: [
    {
      kind: "frame",
      id: "S001",
      rel: "05_assets/frames/S001.png",
      use: "composition",
      name: "计划首帧",
    },
    {
      kind: "end-frame",
      id: "S001_end",
      rel: "05_assets/frames/S001_end.png",
      use: "composition",
      name: "计划尾帧",
    }
  ],
});
const fl2vaPrompt = buildSeedance2Fl2vaPrompt({
  shot: { ...shot, characters: [], props: [] },
  manifest: fl2vaManifest,
  startFrame: { id: "S001" },
  endFrame: { id: "S001_end" },
  startState: shot.start_state,
  action: shot.action,
  endState: shot.end_state,
});
assert.match(fl2vaPrompt, /首尾帧对齐：/);
assert.match(fl2vaPrompt, /@图片1 是本镜第 0 秒首帧/);
assert.match(fl2vaPrompt, /@图片2 是本镜最后一帧/);
assert.match(fl2vaPrompt, /不得互换首尾帧/);
assert.match(fl2vaPrompt, /不能提前定格/);
assert.doesNotMatch(fl2vaPrompt, /@视频|@音频/);

const fl2vaNoEnd = buildSeedance2Fl2vaPrompt({
  shot: { ...shot, characters: [], props: [] },
  manifest: buildReferenceManifest({
    images: [{
      kind: "frame",
      id: "S001",
      rel: "05_assets/frames/S001.png",
      use: "composition",
    }],
  }),
  startFrame: { id: "S001" },
  startState: shot.start_state,
  action: shot.action,
});
assert.match(fl2vaNoEnd, /本镜只有首帧/);
assert.doesNotMatch(fl2vaNoEnd, /@图片2/);

assert.throws(
  () => buildSeedance2Fl2vaPrompt({
    shot,
    startFrame: { id: "S001" },
    manifest: buildReferenceManifest({
      images: [
        { kind: "frame", id: "S001", rel: "05_assets/frames/S001.png", use: "composition" },
        { kind: "character", id: "C01", rel: "05_assets/characters/C01.png", use: "identity" },
      ],
    }),
  }),
  (error) =>
    error.code === 2 &&
    /必须同时提供首帧（kind=frame）和尾帧（kind=end-frame）/.test(error.message),
);

assert.deepEqual(SEEDANCE_DURATION_RANGE, { min: 4, max: 15 });

// 调度图和场景角度图只锁空间逻辑，不能在纯净提示词里退化成“参考 MAP001”。
const spaceManifest = buildReferenceManifest({
  images: [
    {
      kind: "map",
      id: "MAP001",
      name: "B01 调度图",
      rel: "05_assets/maps/MAP001.png",
      use: "blocking",
    },
    {
      kind: "scene-angle",
      id: "SC001_V02",
      name: "反向空景",
      rel: "05_assets/scene-angles/SC001_V02.png",
      use: "angle",
    },
  ],
  labels: profile.reference_labels,
});
const spacePrompt = buildSeedance2Prompt({
  shot,
  manifest: spaceManifest,
  action: "林深回头",
});
assert.match(spacePrompt, /调度图参考：只锁人物点位、移动路线、摄影机安全区/);
assert.match(spacePrompt, /场景角度参考：只锁当前拍摄方向、空间透视/);
assert.doesNotMatch(spacePrompt, /参考 MAP001|参考 SC001_V02/);

// 普通真人写实段不强行输出风格锁定；CG/UE5 等硬风格要求才单独成段。
const realisticStyle = buildSeedance2Prompt({
  shot,
  manifest: buildReferenceManifest({ images: [] }),
  styleText: "90 年代香港写实剧集质感；暖黄侧光；胶片颗粒",
});
assert.match(realisticStyle, /项目风格：90 年代香港写实剧集质感/);
assert.doesNotMatch(realisticStyle, /风格锁定：/);
const cgStyle = buildSeedance2Prompt({
  shot,
  manifest: buildReferenceManifest({ images: [] }),
  styleText: "UE5 引擎过场质感；MetaHuman 数字人；动捕驱动",
});
assert.match(cgStyle, /风格锁定：/);
assert.match(cgStyle, /UE5 引擎过场质感/);

// 道具图与首帧/场景角度同时存在时，必须锁成同一件道具。
const propLockManifest = buildReferenceManifest({
  images: [
    {
      kind: "frame",
      id: "S001",
      rel: "05_assets/frames/S001.png",
      use: "composition",
    },
    {
      kind: "prop",
      id: "P01",
      name: "旧手机",
      rel: "05_assets/props/P01.png",
      use: "state",
    },
  ],
  labels: profile.reference_labels,
});
const propLockPrompt = buildSeedance2Prompt({
  shot,
  manifest: propLockManifest,
  propText: "旧手机，碎屏",
});
assert.match(propLockPrompt, /道具单实例锁：/);
assert.match(propLockPrompt, /不新增第二个实例/);

const motionManifest = buildReferenceManifest({
  images: [],
  videos: [
    {
      fromShotId: "S000",
      rel: "05_assets/tail-clips/S000_tail.mp4",
      use: "motion_structure",
    },
  ],
});
const motionPrompt = buildSeedance2Prompt({
  shot,
  manifest: motionManifest,
  startState: shot.start_state,
  action: shot.action,
  endState: shot.end_state,
});
assert.match(motionPrompt, /参考 @视频1 的运镜/);
assert.doesNotMatch(motionPrompt, /作为上一段成片视频/);

// 没有任何角色锚定时，延长句也不能留下 <角色名> 占位符。
const noNamePrompt = buildSeedance2Prompt({
  shot,
  manifest: buildReferenceManifest({
    images: [],
    videos: [
      {
        fromShotId: "S000",
        rel: "05_assets/tail-clips/S000_tail.mp4",
        use: "continuation",
      },
    ],
  }),
  action: "继续向前走",
});
assert.match(noNamePrompt, /不重置 人物的身份/);
assert.doesNotMatch(noNamePrompt, /<角色名>/);

// 资产名缺省时不能用 C01 这类内部编号做角色锚定，也不能留 <角色名> 占位符。
const idManifest = buildReferenceManifest({
  images: [
    {
      kind: "character",
      id: "C01",
      name: "C01",
      rel: "05_assets/characters/C01.png",
      use: "identity",
      anchors: "短发，深灰外套；固定特征：左眉疤",
    },
    {
      kind: "character",
      id: "C02",
      rel: "05_assets/characters/C02.png",
      use: "identity",
    },
  ],
  videos: [
    {
      fromShotId: "S000",
      rel: "05_assets/tail-clips/S000_tail.mp4",
      use: "continuation",
    },
  ],
});
const idPrompt = buildSeedance2Prompt({
  shot: { ...shot, characters: ["C01", "C02"] },
  manifest: idManifest,
  subjectText: "C01，短发，深灰外套。C02，黑夹克。",
  action: "两人对视",
});
assert.doesNotMatch(idPrompt, /<C0\d>/);
assert.doesNotMatch(idPrompt, /<角色名>/);
assert.match(idPrompt, /将 @图片1 中的短发、深灰外套定义为 <角色A>/);
assert.match(idPrompt, /将 @图片2 中的人物定义为 <角色B>/);
assert.match(idPrompt, /<角色A> 固定特征：左眉疤/);
assert.match(idPrompt, /不重置 <角色A>、<角色B> 的身份/);

const rendered = adaptShotPrompt({
  profile,
  shot,
  manifest,
  renderedPrompt: prompt,
});
assert.equal(rendered, prompt);
assert.throws(
  () => adaptShotPrompt({ profile, shot, manifest }),
  (error) => error.code === 2 && /Seedance 专用渲染器/.test(error.message),
);

const tenImages = Array.from({ length: 10 }, (_, index) => ({
  kind: "character",
  id: `C${index + 1}`,
  name: `角色${index + 1}`,
  rel: `05_assets/characters/C${index + 1}.png`,
  use: "identity",
}));
assert.ok(
  referenceManifestForModel(
    model,
    buildReferenceManifest({ images: tenImages }),
  ).some((item) => item.includes("image 实际参考 10 个")),
);

const longPrompt = buildSeedance2Prompt({
  shot,
  manifest: buildReferenceManifest({ images: [] }),
  action: "连续动作".repeat(600),
  endState: "收尾",
});
assert.throws(
  () =>
    adaptShotPrompt({
      profile,
      shot,
      manifest: buildReferenceManifest({ images: [] }),
      renderedPrompt: longPrompt,
    }),
  (error) => error.code === 2 && /max_chars=2000/.test(error.message),
);

const bilingualShot = {
  ...shot,
  prompt_i18n: {
    en: {
      prompt:
        "Seedance English reference: use @图片1 as the frame, anchor <Lin Shen>, and extend from @视频1.",
    },
  },
};
const bilingual = buildSeedance2Prompt({
  language: "bilingual",
  shot: bilingualShot,
  manifest,
  action: "林深抬眼",
});
const bilingualPair = splitBilingualPrompt(bilingual);
assert.ok(bilingualPair, "Seedance 双语版必须有 EN/ZH 分隔线");
assert.match(bilingualPair.en, /@图片1/);
assert.match(bilingualPair.zh, /素材锚定/);
assert.equal(submittedPromptOf(bilingual, "zh"), bilingualPair.zh);
assert.match(
  buildSeedance2Prompt({
    language: "en",
    shot: bilingualShot,
    manifest,
    action: "林深抬眼",
  }),
  /Seedance English reference/,
);
assert.throws(
  () => buildSeedance2Prompt({ language: "bilingual", shot, manifest, action: "林深抬眼" }),
  (error) => error.code === 2 && /prompt_i18n\.en\.prompt/.test(error.message),
);

console.log("seedance2-prompt：@素材标签、角色锚定、视频用途、9 图上限与 2000 字闸门均通过");
