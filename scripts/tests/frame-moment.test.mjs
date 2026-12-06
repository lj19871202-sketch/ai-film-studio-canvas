#!/usr/bin/env node
import assert from "node:assert/strict";
import { frameMomentOf, frameMomentPrompt, helmetLockLine } from "../lib/frame-moment.mjs";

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

const keyframe = frameMomentPrompt({
  start_state: "他盯着天花板，玩具压在胸口",
  action: "手指无意识抠玩具边缘",
  end_state: "眼睛开始发涩",
  must_hit: ["眼睛开始发涩"],
});
assert.match(keyframe.prompt, /他盯着天花板，玩具压在胸口/, "关键帧必须保留起始画面的空间与道具关系");
assert.match(keyframe.prompt, /手指无意识抠玩具边缘/, "关键帧必须保留动作过程");
assert.match(keyframe.prompt, /不要退回起拍前/);

const sleep = frameMomentPrompt({
  end_state: "他睡颜被蓝白光照亮",
  must_hit: ["他睡颜被蓝白光照亮"],
});
assert.match(sleep.prompt, /双眼完全闭合/, "睡颜关键帧必须锁定闭眼");

const locked = helmetLockLine({
  action: "他握拳抵住胸口，六边形核心由暗转亮，头盔横向光带同步闪亮",
  must_hit: ["胸口核心亮起，头盔光带发光"],
  directing: { performance: "不露脸" },
});
assert.match(locked, /闭合面罩/, "戴盔完成的镜头必须锁定闭盔");
assert.match(locked, /不得露出头发、脸或皮肤/);
assert.equal(
  helmetLockLine({ action: "头盔合拢，胸口六边形核心亮起", must_hit: ["头盔合拢"] }),
  "",
  "戴盔过程不能套用闭盔完成约束",
);
assert.equal(helmetLockLine({ action: "他抬头看云海" }), "");

console.log("frame-moment.test：全部通过");
