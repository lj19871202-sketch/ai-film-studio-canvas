import assert from "node:assert/strict";
import { dimensionsFor, normalizeResolution, outputSpecOf, outputSpecProblems, platformPrompt, ratioSupportProblem, videoRatioSupportProblem } from "../lib/output-spec.mjs";
import { channelContractOf, contractDiff } from "../lib/channel-gate.mjs";
import { buildProductionProfile } from "../lib/production-profile.mjs";

assert.deepEqual(dimensionsFor("9:16", "1080P"), { aspect: "9:16", resolution: "1080P", width: 1080, height: 1920 });
assert.deepEqual(dimensionsFor("16:9", "720P"), { aspect: "16:9", resolution: "720P", width: 1280, height: 720 });
assert.deepEqual(dimensionsFor("4:5", "2K"), { aspect: "4:5", resolution: "2K", width: 2048, height: 2560 });
assert.match(outputSpecProblems({ aspect: "4:5" }).join("\n"), /分辨率未确认/);
assert.equal(normalizeResolution("720p"), "720P");
assert.equal(normalizeResolution("768P"), "720P");
assert.equal(normalizeResolution("1024P"), "1080P");
assert.equal(normalizeResolution("1152P"), "1080P");
assert.equal(normalizeResolution("1200P"), "1080P");
assert.equal(normalizeResolution("1440P"), "2K");
assert.equal(normalizeResolution("1536P"), "2K");
assert.equal(normalizeResolution("2160P"), "2K");
assert.equal(normalizeResolution("4K"), "2K");
assert.equal(normalizeResolution("480P"), null);
assert.deepEqual(outputSpecOf({ aspect: "16:9", resolution: "768P", width: 1920, height: 1080 }), {
  aspect: "16:9", resolution: "720P", width: 1920, height: 1080,
});
assert.deepEqual(outputSpecOf({ aspect: "16:9", resolution: "768P" }), {
  aspect: "16:9", resolution: "720P", width: 1280, height: 720,
});
assert.deepEqual(outputSpecProblems(
  { aspect: "16:9", resolution: "768P", width: 1920, height: 1080 },
  { aspect: "16:9", width: 1920, height: 1080 },
), []);
assert.match(outputSpecProblems({ aspect: "16:9", resolution: "480P", width: 640, height: 480 }).join("\n"), /不在允许档位/);
assert.match(outputSpecProblems({ aspect: "16:9", resolution: "1080P", width: 1920, height: 1080 }, { width: 1080, height: 1920 }).join("\n"), /分镜画幅/);
assert.match(ratioSupportProblem({ spec: "p/image", image_ratios: ["9:16"] }, "16:9"), /不支持画幅/);
assert.match(videoRatioSupportProblem({ spec: "p/video", modes: [{ ratio: ["9:16"] }] }, "16:9"), /不支持视频画幅/);
const config = { aspect: "4:5", resolution: "720P", channels: { route: "A", resolution: "720P" } };
const sealed = channelContractOf(config);
assert.match(contractDiff(sealed, channelContractOf({ ...config, aspect: "9:16" })).join("\n"), /aspect/);
assert.match(contractDiff(sealed, channelContractOf({ ...config, resolution: "1080P" })).join("\n"), /resolution/);
const generationProfile = buildProductionProfile({
  route: "A",
  segmentLink: "ref2va",
  image: null,
  video: null,
  videoRef2va: {
    spec: "web/video",
    modes: ["imageReference:9", "videoReference:1"],
    duration_resolution: [
      { duration: [5, 8], resolution: ["1080P"] },
      { duration: [4, 15], resolution: ["768P"] },
    ],
  },
  resolution: "1080P",
  videoGenerationResolution: "768P",
  generatedAt: "2026-12-06T00:00:00.000Z",
});
assert.equal(generationProfile.resolution, "1080P");
assert.equal(generationProfile.video_generation_resolution, "768P");
assert.equal(generationProfile.max_shot_seconds_ref2va, 15);
assert.match(platformPrompt({ aspect: "9:16", platform_profile: { cover_safe_area: "避开底部交互区" } }), /避开底部交互区/);
console.log("output-spec.test：全部通过");
