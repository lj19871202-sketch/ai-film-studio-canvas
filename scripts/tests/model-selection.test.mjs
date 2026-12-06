#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  resolutionSelection,
  resolveDeclaredModel,
} from "../lib/model-selection.mjs";
import {
  hasResolution,
  maxShotSeconds,
  resolveResolution,
} from "../lib/production-profile.mjs";

const models = [
  { providerId: "provider-a", modelId: "same-model" },
  { providerId: "provider-b", modelId: "same-model" },
  { providerId: "provider-c", modelId: "other-model" },
];

assert.equal(
  resolveDeclaredModel(models, "provider-a/same-model").model.providerId,
  "provider-a",
);
assert.match(
  resolveDeclaredModel(models, "wrong-provider/other-model").error,
  /真实通道不匹配.*provider-c\/other-model.*不会自动换供应商/,
);
assert.match(
  resolveDeclaredModel(models, "same-model").error,
  /多个通道下同名.*必须写完整 provider\/modelId/,
);
assert.equal(
  resolveDeclaredModel(models, "other-model").model.providerId,
  "provider-c",
);

const video = {
  providerId: "provider-a",
  modelId: "video-model",
  durationResolutionMap: [{ resolution: ["720P", "1080P"], duration: [5, 10] }],
};
assert.deepEqual(resolutionSelection(video, "720p"), {
  resolution: "720P",
  error: null,
});
assert.match(resolutionSelection(video, "4K").error, /真实档位为 720P、1080P/);
assert.equal(resolutionSelection(video, "720p").resolution, "720P");
assert.equal(resolutionSelection(video, "1024P").resolution, "1080P");

const minimax = {
  providerId: "provider-b",
  modelId: "minimax",
  duration_resolution: [{ resolution: ["768P"], duration: [5, 10] }],
  durationResolutionMap: [{ resolution: ["768P"], duration: [5, 10] }],
};
assert.deepEqual(resolutionSelection(minimax, "720P"), {
  resolution: "768P",
  error: null,
});
assert.deepEqual(resolveResolution(minimax, "720P"), {
  resolution: "768P",
  declared: true,
  available: ["768P"],
});
assert.equal(hasResolution(minimax, "720P"), true);
assert.equal(maxShotSeconds(minimax, "720P"), 10);

const dual = {
  providerId: "provider-c",
  modelId: "dual",
  duration_resolution: [
    { resolution: ["720P"], duration: [5] },
    { resolution: ["768P"], duration: [10] },
  ],
};
assert.equal(maxShotSeconds(dual, "720P"), 5);
assert.equal(maxShotSeconds(dual, "768P"), 10);

console.log("model-selection.test.mjs: ok");
