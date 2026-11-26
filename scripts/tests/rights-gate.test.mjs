#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rightsAudit, rightsGateProblems, writeRightsDecision } from "../lib/rights-gate.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-rights-gate-"));
const write = (relative, value) => {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};

try {
  write("03_direction/visual-bible.json", {
    props: [{ id: "P02", name: "钢铁侠玩具", look: "红金塑料人偶" }],
  });
  write("04_storyboard/storyboard.json", {
    shots: [{ shot_id: "S001", action: "他举起钢铁侠玩具", props: ["P02"] }],
  });
  write("02_script/script.json", {
    lines: [{ id: "L001", text: "我要变钢铁侠！" }],
  });
  const before = rightsAudit(root);
  assert.equal(before.prompt_hits.length, 2);
  assert.equal(before.dialogue_hits.length, 1);
  assert.equal(before.passed, false);
  assert.ok(rightsGateProblems(root).some((item) => item.includes("品牌/角色名")));

  writeRightsDecision(root, "用户确认本片为家庭内部同人观看，不公开商用");
  assert.equal(rightsAudit(root).passed, true);
  assert.equal(rightsGateProblems(root).length, 0);

  write("04_storyboard/storyboard.json", {
    shots: [{ shot_id: "S001", action: "他举起蜘蛛侠面具", props: ["P02"] }],
  });
  assert.equal(rightsAudit(root).passed, false, "风险词变化后旧确认必须失效");

  write("03_direction/visual-bible.json", {
    props: [{ id: "P02", name: "红金机甲玩具", look: "方形头盔与六边形蓝色能量块" }],
  });
  write("04_storyboard/storyboard.json", {
    shots: [{ shot_id: "S001", action: "他举起红金机甲玩具", props: ["P02"] }],
  });
  assert.equal(rightsAudit(root).prompt_hits.length, 0);
  assert.equal(rightsAudit(root).passed, true, "只保留台词里的英雄名不应阻断视觉生成");
  console.log("rights-gate.test：全部通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
