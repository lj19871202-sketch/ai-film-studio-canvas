import assert from "node:assert/strict";
import {
  bilingualPrompt,
  promptI18nProblems,
  promptLanguagePolicy,
  referencePromptOf,
  requiredPromptI18nKeys,
  resolvePromptLanguage,
  splitBilingualPrompt,
  submittedPromptOf,
} from "../lib/prompt-language.mjs";
import { storyboardPromptHints } from "../lib/storyboard-rules.mjs";

const h3 = { renderer: "minimax-h3-fl2va", language: "mixed" };
const seedance = { renderer: "seedance2", language: "zh" };
const generic = { renderer: null, language: "zh", id: "generic" };
const shot = {
  shot_id: "S001",
  characters: ["C01"],
  scene_id: "L01",
  props: ["P01"],
  must_hit: ["右手握紧门把"],
  start_state: "站在门内",
  action: "抬眼看门",
  end_state: "停在门边",
};

assert.equal(promptLanguagePolicy({}), "auto");
assert.equal(promptLanguagePolicy({ channels: { prompt_language: "bilingual" } }), "bilingual");
assert.equal(promptLanguagePolicy({ prompt_language: "unknown" }), "auto");

const autoZh = resolvePromptLanguage({ policy: "auto", profile: generic, shot });
assert.equal(autoZh.mode, "zh");
assert.equal(autoZh.submit, "zh");
assert.equal(autoZh.reference, null);

const autoH3 = resolvePromptLanguage({ policy: "auto", profile: h3, shot });
assert.equal(autoH3.mode, "mixed", "没有英文块时不能悄悄改成英文");
assert.equal(autoH3.submit, "mixed");

const i18nShot = {
  ...shot,
  prompt_i18n: {
    en: {
      style: "live-action, cinematic",
      subject: "Lin Shen",
      scene: "an archive room",
      props: "a paper file",
      start_state: "standing inside the door",
      action: "lifting his eyes",
      end_state: "stopping by the door",
      must_hit: ["his right hand grips the handle"],
    },
  },
};
const autoBilingual = resolvePromptLanguage({ policy: "auto", profile: h3, shot: i18nShot });
assert.equal(autoBilingual.mode, "bilingual");
assert.equal(autoBilingual.submit, "en");
assert.equal(autoBilingual.reference, "zh");

const seedanceBilingual = resolvePromptLanguage({
  policy: "bilingual",
  profile: seedance,
  shot: { ...shot, prompt_i18n: { en: { prompt: "English reference" } } },
});
assert.equal(seedanceBilingual.mode, "bilingual");
assert.equal(seedanceBilingual.submit, "zh", "Seedance 原生中文，节点提交中文版");
assert.equal(seedanceBilingual.reference, "en");

assert.deepEqual(requiredPromptI18nKeys({ profile: h3, shot }), [
  "style",
  "start_state",
  "action",
  "end_state",
  "subject",
  "scene",
  "props",
  "must_hit",
]);
assert.deepEqual(requiredPromptI18nKeys({ profile: seedance, shot }), ["prompt"]);
assert.deepEqual(requiredPromptI18nKeys({ profile: generic, shot }), ["prompt"]);

assert.match(
  promptI18nProblems({ profile: h3, shot })[0],
  /缺少 prompt_i18n\.en/,
);
assert.deepEqual(promptI18nProblems({ profile: h3, shot: i18nShot }), []);
assert.match(
  promptI18nProblems({ profile: seedance, shot: i18nShot })[0],
  /prompt_i18n\.en\.prompt 为空/,
);
const ref2va = { renderer: "minimax-h3-ref2va", language: "mixed" };
const refShot = {
  ...i18nShot,
  references: [{ id: "C01", kind: "character", use: "identity" }],
};
assert.match(
  promptI18nProblems({ profile: ref2va, shot: refShot })[0],
  /subjects\.C01/,
);
assert.deepEqual(
  promptI18nProblems({
    profile: ref2va,
    shot: {
      ...refShot,
      prompt_i18n: {
        en: { ...i18nShot.prompt_i18n.en, subjects: { C01: "short hair, grey coat" } },
      },
    },
  }),
  [],
);

const pairText = bilingualPrompt("English body", "中文正文");
assert.match(pairText, /^===== EN =====\nEnglish body\n\n===== ZH =====\n中文正文$/);
assert.deepEqual(splitBilingualPrompt(pairText), {
  en: "English body",
  zh: "中文正文",
});
assert.equal(submittedPromptOf(pairText, "en"), "English body");
assert.equal(submittedPromptOf(pairText, "zh"), "中文正文");
assert.equal(referencePromptOf(pairText, "en"), "中文正文");
assert.equal(submittedPromptOf("不是双语", "en"), "不是双语");
assert.equal(splitBilingualPrompt("不是双语"), null);

const hintsEn = storyboardPromptHints(
  { performance_intensity: 6, camera_energy: 4, transition: "smart" },
  {},
  { language: "en" },
);
assert.match(hintsEn[0], /^Performance intensity 6\/10:/);
assert.match(hintsEn[1], /^Camera energy 4\/10:/);
assert.match(hintsEn[2], /^Transition:/);

console.log("prompt-language：auto/en/bilingual、字段要求与提交/对照拆分均通过");
