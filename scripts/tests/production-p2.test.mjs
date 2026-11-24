#!/usr/bin/env node
import assert from "node:assert/strict";
import { deliveryPlanOf } from "../lib/delivery-plan.mjs";
import { continuousShotPromptLine } from "../lib/shot-contract.mjs";
import { buildRef2VAPrompt } from "../lib/ref2va-prompt.mjs";
import { clipFingerprint } from "../lib/clip-fingerprint.mjs";

const seriesShots = [
  { shot_id: "S001", episode_id: 1 },
  { shot_id: "S002", episode_id: 2 },
];
assert.equal(deliveryPlanOf({ config: { episodes: 2 }, shots: seriesShots }).per_episode, true);
assert.equal(
  deliveryPlanOf({ config: { episodes: 2 }, shots: seriesShots, combineSeries: true }).per_episode,
  false,
);
assert.match(
  deliveryPlanOf({ shots: seriesShots, perEpisode: true, combineSeries: true }).error,
  /互斥/,
);
assert.equal(
  deliveryPlanOf({
    config: { episodes: 3 },
    shots: [{ shot_id: "S001", episode_id: 1 }],
  }).per_episode,
  true,
  "系列项目先只做一集也必须允许逐集交付",
);
assert.equal(deliveryPlanOf({ shots: [{ shot_id: "S001" }] }).per_episode, false);
assert.match(
  deliveryPlanOf({ shots: [{ shot_id: "S001", episode_id: 0 }] }).error,
  /episode_id/,
);

assert.match(continuousShotPromptLine({}), /只做一个连续动作/);
assert.match(continuousShotPromptLine({ action_beats: 4 }), /4 个可观察节拍/);
const longPrompt = buildRef2VAPrompt({ action: "抬手，停住，再回头", actionBeats: 3 });
assert.match(longPrompt, /3 个可观察节拍/);
assert.doesNotMatch(longPrompt, /只做一个连续动作/);

const base = clipFingerprint({ shot: { shot_id: "S001", action_beats: 2 } });
const changed = clipFingerprint({ shot: { shot_id: "S001", action_beats: 3 } });
assert.notEqual(base.digest, changed.digest, "动作节拍变化必须让旧片段过期");

console.log("production-p2.test.mjs: ok（长镜头单请求；多镜不合并；系列默认逐集，合集显式选择）");
