import test from "node:test";
import assert from "node:assert/strict";
import {
  isConcurrencyRejection,
  videoUpstreamIds,
} from "../lib/video-concurrency.mjs";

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
