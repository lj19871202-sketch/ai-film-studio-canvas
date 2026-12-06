#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { channelModelOf } from "../lib/channel-model.mjs";
import { channelContractOf } from "../lib/channel-gate.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-channel-model-"));
const project = path.join(root, "project");
fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
fs.writeFileSync(
  path.join(project, "00_producer/project.json"),
  JSON.stringify({
    canvas: { provider: "toonflow", workspace: "toonflow", board: "board" },
    generation_source: {
      id: "external-source",
      provider: "external",
      web_url: "https://source.example.com",
      submit: "computer-use",
    },
  }, null, 2),
);
fs.writeFileSync(
  path.join(project, "00_producer/channel-plan.json"),
  JSON.stringify({
    image: {
      models: [{
        spec: "builtin/image-1",
        provider_id: "builtin",
        model_id: "image-1",
        type: "image",
        modes: ["text", "singleImage"],
        generation_submit: "mcp",
      }],
    },
    video: {
      models: [{
        spec: "external/video-1",
        provider_id: "external",
        model_id: "video-1",
        type: "video",
        modes: ["imageReference:9", "singleImage"],
        generation_submit: "computer-use",
        generation_source: { id: "external-source" },
        duration_resolution: [{ duration: [5, 10], resolution: ["720P"] }],
        reference_limits: { image: 9, video: 0, audio: 0 },
        prompt_profile: "external-video",
      }],
    },
  }, null, 2),
);

try {
  const external = channelModelOf(project, "external/video-1", "video");
  assert.equal(external.providerId, "external");
  assert.equal(external.modelId, "video-1");
  assert.equal(external.external_source, true);
  assert.equal(external.generation_source, "external-source");
  assert.ok(external.mode.includes("imageReference:9"));
  assert.equal(external.durationResolutionMap[0].resolution[0], "720P");
  assert.equal(external.imageReference, 9);
  assert.equal(channelModelOf(project, "builtin/image-1", "image"), null);
  assert.equal(channelModelOf(project, "external/missing", "video"), null);
  const builtin = {
    channels: {
      route: "A",
      image_model: "builtin/image-1",
      video_model: "external/video-1",
      model_routes: {
        image: { spec: "builtin/image-1", submit: "mcp" },
        video: { spec: "external/video-1", submit: "mcp" },
      },
    },
  };
  // 老项目没有 model_routes 或全是内置通道时，摘要不变，
  // 不能把“内置通道补写 model_routes”误判成换了制作方式。
  assert.equal(channelContractOf(builtin).digest, channelContractOf({
    channels: { ...builtin.channels, model_routes: undefined },
  }).digest);
  const viaSource = (sourceId) => channelContractOf({
    channels: {
      ...builtin.channels,
      model_routes: {
        ...builtin.channels.model_routes,
        video: {
          spec: "external/video-1",
          submit: "computer-use",
          generation_source: { id: sourceId, web_url: `https://${sourceId}.example.com` },
        },
      },
    },
  });
  assert.notEqual(
    viaSource("source-a").digest,
    viaSource("source-b").digest,
    "同一模型换生成源后分镜封印必须失效",
  );
  assert.equal(viaSource("source-a").external_sources.video.submit, "computer-use");
  const viaResolution = (value) => channelContractOf({
    ...builtin,
    channels: { ...builtin.channels, video_generation_resolution: value },
  });
  assert.notEqual(
    viaResolution("768P").digest,
    viaResolution("1080P").digest,
    "视频生成档位变化后分镜封印必须失效",
  );
  console.log("channel-model：生成源能力字段转换与外部模型识别均通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
