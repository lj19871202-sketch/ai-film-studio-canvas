#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  normalizeTextStrategy,
  textStrategyOf,
  textStrategyPromptLine,
} from "../lib/text-strategy.mjs";

assert.equal(normalizeTextStrategy(undefined), "post", "缺字段按 post 处理");
assert.equal(normalizeTextStrategy("overlay"), "post");
assert.equal(normalizeTextStrategy("no-text"), "none");
assert.equal(normalizeTextStrategy("printed"), "in_image");

assert.equal(
  textStrategyOf({}, { text_strategy: "none" }),
  "none",
  "分镜级设置优先于项目级",
);
assert.equal(textStrategyOf({ text_strategy: "in_image" }, {}), "in_image");

const post = textStrategyPromptLine("post", { printedText: "德阳" });
assert.match(post, /除道具本体已印好的“德阳”外/);
assert.match(post, /不得出现任何字幕/);

const none = textStrategyPromptLine("none");
assert.match(none, /不出现任何文字/);

const inImage = textStrategyPromptLine("in_image", { planned: "29.40亿" });
assert.match(inImage, /只允许出现「29\.40亿」/);

const postEn = textStrategyPromptLine("post", { printedText: "德阳", language: "en" });
assert.match(postEn, /apart from the pre-printed "德阳"/);
assert.match(postEn, /no subtitles, titles, numbers/);
assert.match(textStrategyPromptLine("none", { language: "en" }), /no words, numbers/);
assert.match(
  textStrategyPromptLine("in_image", { planned: "29.40亿", language: "en" }),
  /only "29\.40亿" is allowed/,
);

console.log("text-strategy.test：全部通过");
