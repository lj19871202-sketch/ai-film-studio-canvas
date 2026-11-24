import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  channelConfirmed,
  channelGate,
  confirmedModelOf,
} from "../lib/channel-gate.mjs";

function makeProject(config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-channel-"));
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );
  return root;
}

const roots = [];
try {
  const topOnly = makeProject({
    channel_status: "confirmed",
    channels: {
      route: "A",
      image_model: "agnesAi/agnes-image-2.5-flash",
      video_model: "yuyanAi/minimaxH3",
    },
  });
  roots.push(topOnly);
  assert.equal(channelConfirmed({ channel_status: "confirmed" }), true);
  assert.equal(channelGate(topOnly).confirmed, true);
  assert.equal(
    confirmedModelOf(
      { channel_status: "confirmed", channels: { image_model: "a/b" } },
      "image_model",
    ),
    "a/b",
  );

  const nestedOnly = makeProject({
    channels: {
      status: "confirmed",
      route: "A",
      image_model: "agnesAi/agnes-image-2.5-flash",
      video_model: "yuyanAi/minimaxH3FirstLastFrame",
    },
  });
  roots.push(nestedOnly);
  assert.equal(channelGate(nestedOnly).confirmed, true);
  assert.equal(
    confirmedModelOf(
      { channels: { status: "confirmed", video_model: "b/c" } },
      "video_model",
    ),
    "b/c",
  );

  const pending = makeProject({
    channel_status: "pending",
    channels: { status: "pending", route: "A", image_model: "a/b" },
  });
  roots.push(pending);
  assert.equal(channelGate(pending).confirmed, false);
  assert.equal(confirmedModelOf({ channel_status: "pending", channels: { image_model: "a/b" } }, "image_model"), null);

  const lowerRoute = makeProject({
    channel_status: "confirmed",
    channels: { route: "b", image_model: "a/b" },
  });
  roots.push(lowerRoute);
  assert.equal(channelGate(lowerRoute).route, "B");
  assert.equal(channelGate(lowerRoute).confirmed, true);

  const trimmedRoute = makeProject({
    channel_status: "confirmed",
    channels: { route: " a ", image_model: "a/b", video_model: "c/d" },
  });
  roots.push(trimmedRoute);
  assert.equal(channelGate(trimmedRoute).route, "A");
  assert.deepEqual(channelGate(trimmedRoute).missing, []);

  // 路线 B 允许没有图片模型：此时用 make_cards 出信息卡，不能锁死保底路线。
  const routeBWithoutImage = makeProject({
    channel_status: "confirmed",
    channels: { route: "B" },
  });
  roots.push(routeBWithoutImage);
  const gateB = channelGate(routeBWithoutImage);
  assert.equal(gateB.confirmed, true);
  assert.deepEqual(gateB.missing, []);

  // 路线 C 是实拍混剪，没有图片/视频模型档位，不能被误判缺模型。
  const routeC = makeProject({
    channel_status: "confirmed",
    channels: { route: "C" },
  });
  roots.push(routeC);
  const gateC = channelGate(routeC);
  assert.equal(gateC.confirmed, true);
  assert.deepEqual(gateC.missing, []);

  console.log("channel-gate.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
