import assert from "node:assert/strict";
import { dimensionsFor, outputSpecProblems, platformPrompt, ratioSupportProblem, videoRatioSupportProblem } from "../lib/output-spec.mjs";
import { channelContractOf, contractDiff } from "../lib/channel-gate.mjs";

assert.deepEqual(dimensionsFor("9:16", "1080P"), { aspect: "9:16", resolution: "1080P", width: 1080, height: 1920 });
assert.deepEqual(dimensionsFor("16:9", "720P"), { aspect: "16:9", resolution: "720P", width: 1280, height: 720 });
assert.deepEqual(dimensionsFor("4:5", "2K"), { aspect: "4:5", resolution: "2K", width: 2048, height: 2560 });
assert.match(outputSpecProblems({ aspect: "4:5" }).join("\n"), /分辨率未确认/);
assert.match(outputSpecProblems({ aspect: "16:9", resolution: "1080P", width: 1920, height: 1080 }, { width: 1080, height: 1920 }).join("\n"), /分镜画幅/);
assert.match(ratioSupportProblem({ spec: "p/image", image_ratios: ["9:16"] }, "16:9"), /不支持画幅/);
assert.match(videoRatioSupportProblem({ spec: "p/video", modes: [{ ratio: ["9:16"] }] }, "16:9"), /不支持视频画幅/);
const config = { aspect: "4:5", resolution: "720P", channels: { route: "A", resolution: "720P" } };
const sealed = channelContractOf(config);
assert.match(contractDiff(sealed, channelContractOf({ ...config, aspect: "9:16" })).join("\n"), /aspect/);
assert.match(contractDiff(sealed, channelContractOf({ ...config, resolution: "1080P" })).join("\n"), /resolution/);
assert.match(platformPrompt({ aspect: "9:16", platform_profile: { cover_safe_area: "避开底部交互区" } }), /避开底部交互区/);
console.log("output-spec.test：全部通过");
