#!/usr/bin/env node
import assert from "node:assert/strict";
import { frameMomentOf, frameMomentPrompt } from "../lib/frame-moment.mjs";

const helmet = frameMomentOf({
  start_state: "金属部件从四面飞来",
  action: "战甲逐件扣合",
  end_state: "头盔合拢，胸口六边形核心亮起",
  must_hit: ["头盔合拢，胸口六边形核心亮起"],
});
assert.deepEqual(helmet, { kind: "end", text: "头盔合拢，胸口六边形核心亮起" });

const start = frameMomentOf({
  start_state: "眼睛被蓝光填满",
  end_state: "他抬手",
  must_hit: ["眼睛被蓝光填满"],
});
assert.deepEqual(start, { kind: "start", text: "眼睛被蓝光填满" });

const white = frameMomentPrompt({
  start_state: "光点炸开",
  end_state: "画面全白",
  must_hit: ["画面全白"],
});
assert.match(white.prompt, /满屏纯白/);
assert.match(white.prompt, /不要退回起拍前/);

console.log("frame-moment.test：全部通过");
