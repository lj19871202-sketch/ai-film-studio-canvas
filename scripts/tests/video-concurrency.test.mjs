import test from "node:test";
import assert from "node:assert/strict";
import { videoLink } from "../lib/video-modes.mjs";
import { collectVideoReferenceCandidates } from "../lib/reference-budget.mjs";
import {
  isConcurrencyRejection,
  videoUpstreamIds,
} from "../lib/video-concurrency.mjs";

test("Ref2VA 按能力选择纯图、单图接力、视频延续或运动参考", () => {
  const previous = { shot_id: "S001", scene_id: "L01" };
  const link = (mode, video, extra = {}) => videoLink({ scene_id: "L01", link: { mode, from: "S001", ...extra } }, "ref2va", previous, { image: 1, video });
  assert.equal(link("action-gap", 0).use, false);
  assert.equal(link("image-relay", 1).imageRelay, true);
  assert.equal(link("video-continuation", 1).videoUse, "continuation");
  assert.match(link("video-continuation", 0).error, /videoReference/);
  assert.equal(link("action-gap", 1).videoUse, "motion_structure");
  assert.equal(link("action-gap", 1, { reference_source: "master" }).use, false);
  assert.equal(link("hard-cut", 1).use, false);
  assert.match(link("image-relay", 0, { reference_source: "master" }).error, /不能重新锚定/);
  assert.match(link("video-continuation", 1, { from: "S009" }).error, /紧邻/);
  assert.match(videoLink({ scene_id: "L01", episode_id: 2, link: { mode: "image-relay" } }, "ref2va", previous, { image: 1 }).error, /本集/);
  assert.deepEqual(collectVideoReferenceCandidates({ project: ".", shots: [previous], shotIndex: 1, tailSource: null }), []);
});

test("尾帧接力和 Ref2VA 视频参考登记上游镜头，且去除重复和自依赖", () => {
  assert.deepEqual(videoUpstreamIds({
    shot_id: "S002",
    tail_frame_from: "S001",
    reference_video_from: "S001",
    tail_frame_from_declared: "S002",
  }), ["S001"]);
});

test("Ref2VA 尾段参考依赖同样阻断，未声明视频参考则不误等", () => {
  assert.deepEqual(videoUpstreamIds({ shot_id: "S002", reference_video_from: "S001" }), ["S001"]);
  assert.deepEqual(
    videoUpstreamIds({ shot_id: "S002", reference_video_from: null, tail_frame_from: null }),
    [],
  );
  assert.deepEqual(
    videoUpstreamIds({ shot_id: "S002", reference_video_from: "S002" }),
    [],
  );
});

test("只有明确并发拒绝才允许降级；超时保持 unknown 路径", () => {
  assert.equal(isConcurrencyRejection(new Error("HTTP 429 rate limit")), true);
  assert.equal(isConcurrencyRejection(new Error("provider busy: too many concurrent tasks")), true);
  assert.equal(isConcurrencyRejection(new Error("请求超时 timeout")), false);
  assert.equal(isConcurrencyRejection(new Error("ECONNRESET")), false);
});
