import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  channelConfirmed,
  channelGate,
  confirmedModelOf,
  modelSelectionOf,
  routeSelectionOf,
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

const USER_ROUTE = { route: "A", source: "user", decided_at: "2026-11-01T00:00:00.000Z" };
const USER_MODEL = { source: "user", decided_at: "2026-11-01T00:00:00.000Z" };
function confirmedRouteA(extra = {}) {
  return {
    channel_status: "confirmed",
    channels: {
      route: "A",
      image_model: "agnesAi/agnes-image-2.5-flash",
      video_model: "yuyanAi/minimaxH3",
      route_selection: USER_ROUTE,
      model_selection: USER_MODEL,
      ...extra,
    },
  };
}

const roots = [];
try {
  // 1. 带用户来源的完整确认才算确认。
  const confirmed = makeProject(confirmedRouteA());
  roots.push(confirmed);
  assert.equal(channelGate(confirmed).confirmed, true);
  assert.equal(channelGate(confirmed).missing.length, 0);
  assert.equal(
    confirmedModelOf(confirmedRouteA(), "image_model"),
    "agnesAi/agnes-image-2.5-flash",
  );

  // 2. 回归：老写法只写 channel_status=confirmed，没有用户来源 —— 旧版本
  //    “带 --route 就写 confirmed”会在这里冒充用户确认，必须判成未确认。
  const legacyTopOnly = {
    channel_status: "confirmed",
    channels: { route: "A", image_model: "a/b", video_model: "c/d" },
  };
  assert.equal(channelConfirmed(legacyTopOnly), false);
  assert.equal(confirmedModelOf(legacyTopOnly, "image_model"), null);
  const legacyRoot = makeProject(legacyTopOnly);
  roots.push(legacyRoot);
  assert.equal(channelGate(legacyRoot).confirmed, false);
  assert.match(channelGate(legacyRoot).missing.join("、"), /route_selection/);

  // 3. 老写法：channels.status=confirmed 但没有来源，同样不算确认。
  const legacyNested = makeProject({
    channels: {
      status: "confirmed",
      route: "A",
      image_model: "a/b",
      video_model: "c/d",
    },
  });
  roots.push(legacyNested);
  assert.equal(channelGate(legacyNested).confirmed, false);

  // 4. 只选了路线、还没选模型：不能确认，且缺项指向模型确认。
  const routeOnly = makeProject({
    channel_status: "partial",
    channels: {
      status: "partial",
      route: "A",
      route_selection: USER_ROUTE,
    },
  });
  roots.push(routeOnly);
  const routeOnlyGate = channelGate(routeOnly);
  assert.equal(routeOnlyGate.confirmed, false);
  assert.equal(routeOnlyGate.route, "A");
  assert.match(routeOnlyGate.missing.join("、"), /model_selection/);

  // 5. 路线确认了、模型也填了，但模型缺来源 —— 仍然不算确认。
  const modelWithoutSource = makeProject({
    channel_status: "confirmed",
    channels: {
      status: "confirmed",
      route: "A",
      image_model: "a/b",
      video_model: "c/d",
      route_selection: USER_ROUTE,
    },
  });
  roots.push(modelWithoutSource);
  assert.equal(channelGate(modelWithoutSource).confirmed, false);

  // 6. `--assume`（用户明确说“你定”）记的 assumed 来源也算确认。
  const assumed = makeProject({
    channel_status: "confirmed",
    channels: {
      route: "B",
      status: "confirmed",
      image_model: "a/b",
      route_selection: { route: "B", source: "assumed" },
      model_selection: { source: "assumed" },
    },
  });
  roots.push(assumed);
  assert.equal(channelGate(assumed).confirmed, true);

  // 7. 路线 C 是实拍混剪：只确认路线即可，不需要模型来源。
  const routeC = makeProject({
    channel_status: "confirmed",
    channels: {
      status: "confirmed",
      route: "C",
      route_selection: { route: "C", source: "user" },
    },
  });
  roots.push(routeC);
  const gateC = channelGate(routeC);
  assert.equal(gateC.confirmed, true);
  assert.deepEqual(gateC.missing, []);

  // 8. 路线 C 缺路线来源时仍不算确认。
  const routeCNoProof = makeProject({
    channel_status: "confirmed",
    channels: { status: "confirmed", route: "C" },
  });
  roots.push(routeCNoProof);
  assert.equal(channelGate(routeCNoProof).confirmed, false);

  // 9. 非法来源（写错值）不能当成确认。
  const bogusSource = makeProject({
    channel_status: "confirmed",
    channels: {
      route: "A",
      status: "confirmed",
      image_model: "a/b",
      video_model: "c/d",
      route_selection: { route: "A", source: "agent" },
      model_selection: { source: "agent" },
    },
  });
  roots.push(bogusSource);
  assert.equal(routeSelectionOf({ channels: { route_selection: { source: "agent" } } }), null);
  assert.equal(modelSelectionOf({ channels: { model_selection: { source: "agent" } } }), null);
  assert.equal(channelGate(bogusSource).confirmed, false);

  // 10. 小写/带空格的 route 与来源要能正常归一化。
  const normalized = makeProject({
    channel_status: "confirmed",
    channels: {
      route: " a ",
      status: "confirmed",
      image_model: "a/b",
      video_model: "c/d",
      route_selection: { source: "USER" },
      model_selection: { source: "User" },
    },
  });
  roots.push(normalized);
  const normalizedGate = channelGate(normalized);
  assert.equal(normalizedGate.route, "A");
  assert.equal(normalizedGate.confirmed, true);
  assert.deepEqual(normalizedGate.missing, []);

  // 11. 路线 B 允许没有图片模型（信息卡保底），只要路线与模型来源齐全。
  const routeBWithoutImage = makeProject({
    channel_status: "confirmed",
    channels: {
      route: "B",
      status: "confirmed",
      route_selection: { route: "B", source: "user" },
      model_selection: { source: "user" },
    },
  });
  roots.push(routeBWithoutImage);
  const gateB = channelGate(routeBWithoutImage);
  assert.equal(gateB.confirmed, true);
  assert.deepEqual(gateB.missing, []);

  // 12. 未覆盖提示词规范必须由用户显式接受；换模型后旧接受记录失效。
  const gaps = [{
    label: "视频模型",
    spec: "vendor/new-video-1",
    media: "video",
    route: "ref2va",
    code: "prompt-spec-missing",
    status: null,
  }];
  const specBase = {
    channel_status: "confirmed",
    channels: {
      route: "A",
      image_model: "agnesAi/agnes-image-2.5-flash",
      video_model: "vendor/new-video-1",
      route_selection: USER_ROUTE,
      model_selection: USER_MODEL,
      prompt_spec_gaps: gaps,
      prompt_spec_gaps_digest: "gaps-1",
    },
  };
  const unacked = makeProject(specBase);
  roots.push(unacked);
  assert.equal(channelConfirmed(specBase), false);
  assert.equal(channelGate(unacked).confirmed, false);
  assert.match(channelGate(unacked).missing.join("\n"), /提示词规范确认/);

  const staleAck = makeProject({
    ...specBase,
    channels: {
      ...specBase.channels,
      prompt_spec_ack: {
        source: "user",
        note: "接受能力推导",
        digest: "gaps-0",
      },
    },
  });
  roots.push(staleAck);
  assert.equal(channelGate(staleAck).confirmed, false);

  const acked = makeProject({
    ...specBase,
    channels: {
      ...specBase.channels,
      prompt_spec_ack: {
        source: "user",
        note: "用户接受该模型先用能力推导模板",
        digest: "gaps-1",
      },
    },
  });
  roots.push(acked);
  assert.equal(channelGate(acked).confirmed, true);

  console.log("channel-gate.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
