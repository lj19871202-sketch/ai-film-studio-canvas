import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  enforceDirectingGates,
  segmentsNeedingContract,
} from "../lib/directing-gates.mjs";
import { storyboardDigestOf } from "../lib/channel-gate.mjs";
import { directingPromptLines, validateDirecting } from "../lib/directing-fields.mjs";

function makeProject({ gates = true, segmentPlan = null, continuity = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "directing-gates-"));
  fs.mkdirSync(path.join(root, "00_producer"), { recursive: true });
  fs.mkdirSync(path.join(root, "04_storyboard"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "00_producer/project.json"),
    JSON.stringify(
      gates
        ? {
            directing_gates: {
              segment_contract: true,
              continuity_plan: true,
            },
          }
        : {},
    ),
  );
  fs.writeFileSync(
    path.join(root, "04_storyboard/storyboard.json"),
    JSON.stringify({ shots: [] }),
  );
  if (segmentPlan !== null) {
    fs.writeFileSync(
      path.join(root, "04_storyboard/segment-plan.md"),
      segmentPlan,
    );
  }
  if (continuity !== null) {
    fs.writeFileSync(
      path.join(root, "04_storyboard/continuity-plan.json"),
      JSON.stringify({
        storyboard_digest: storyboardDigestOf({ shots: shotsOf() }),
        ...continuity,
      }),
    );
  }
  return root;
}

function shotsOf({ segmentId = "SEG01", perShot = 8, count = 2, extra = {} } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    shot_id: `S00${index + 1}`,
    segment_id: segmentId,
    duration: perShot,
    ...extra,
  }));
}

assert.match(validateDirecting({ dialogue_ids: ["L001"] }).errors.join("\n"), /directing.performance/);
assert.match(validateDirecting({ dialogue_ids: ["L001"], characters: ["C01", "C02"], directing: { performance: "看向对方" } }).errors.join("\n"), /non_speaker_mouth_state/);
assert.deepEqual(validateDirecting({ dialogue_ids: ["L001"], characters: ["C01", "C02"], directing: { performance: "看向对方", non_speaker_mouth_state: "另一人闭唇" } }).errors, []);
assert.ok(directingPromptLines({ non_speaker_mouth_state: "闭唇", listener_reaction: "对方捏紧杯沿" }).some((line) => line.includes("听者反应")));

// 1. 15 秒阈值：两镜各 8 秒需要合同，两镜各 6 秒不需要。
assert.equal(segmentsNeedingContract(shotsOf({ perShot: 8, count: 2 })).length, 1);
assert.equal(segmentsNeedingContract(shotsOf({ perShot: 6, count: 2 })).length, 0);

// 2. 高风险标记即使很短也需要合同。
assert.equal(
  segmentsNeedingContract(shotsOf({ perShot: 3, count: 1, extra: { risk: true } }))
    .length,
  1,
);

// 3. 新项目缺段合同 → 硬阻断。
{
  const root = makeProject({
    gates: true,
    continuity: { total_shots: 2, channel_status: "confirmed", errors: [] },
  });
  const result = enforceDirectingGates(root, shotsOf());
  assert.equal(result.problems.length > 0, true);
  assert.match(result.problems.join("\n"), /segment-plan\.md/);
}

// 4. 段合同缺 entry/exit → 硬阻断。
{
  const root = makeProject({
    gates: true,
    segmentPlan: "## SEG01\n\n- 入口状态：\n- 出口状态：\n",
    continuity: { total_shots: 2, channel_status: "confirmed", errors: [] },
  });
  const result = enforceDirectingGates(root, shotsOf());
  assert.equal(result.problems.length > 0, true);
  assert.match(result.problems.join("\n"), /entry_state/);
}

// 5. 段合同完整但衔接报告缺失 → 硬阻断。
{
  const root = makeProject({
    gates: true,
    segmentPlan: "## SEG01\n\n- 入口状态：主角站在门口，右手握钥匙\n- 出口状态：钥匙插进锁孔，门半开\n",
  });
  const result = enforceDirectingGates(root, shotsOf());
  assert.equal(result.problems.length > 0, true);
  assert.match(result.problems.join("\n"), /continuity-plan\.json/);
}

// 6. 两道闸门都满足 → 放行。
{
  const root = makeProject({
    gates: true,
    segmentPlan: "## SEG01\n\n- 入口状态：主角站在门口，右手握钥匙\n- 出口状态：钥匙插进锁孔，门半开\n",
    continuity: { total_shots: 2, channel_status: "confirmed", errors: [] },
  });
  const result = enforceDirectingGates(root, shotsOf());
  assert.deepEqual(result.problems, []);
}

// 7. 老项目没有 directing_gates 也不能跳过导演闸门。
{
  const root = makeProject({ gates: false });
  const result = enforceDirectingGates(root, shotsOf());
  assert.equal(result.enforced, true);
  assert.match(result.problems.join("\n"), /segment-plan\.md|continuity-plan\.json/);
}

// 8. 衔接报告镜头数对不上 → 硬阻断。
{
  const root = makeProject({
    gates: true,
    segmentPlan: "## SEG01\n\n- 入口状态：门口，握钥匙\n- 出口状态：门半开\n",
    continuity: { total_shots: 9, channel_status: "confirmed", errors: [] },
  });
  const result = enforceDirectingGates(root, shotsOf());
  assert.match(result.problems.join("\n"), /按 9 镜生成/);
}

// 9. 衔接报告有硬错误 → 硬阻断。
{
  const root = makeProject({
    gates: true,
    segmentPlan: "## SEG01\n\n- 入口状态：门口，握钥匙\n- 出口状态：门半开\n",
    continuity: {
      total_shots: 2,
      channel_status: "confirmed",
      errors: ["S002：action-continuous 缺 tail-frame"],
    },
  });
  const result = enforceDirectingGates(root, shotsOf());
  assert.match(result.problems.join("\n"), /1 条硬冲突/);
}

console.log("directing-gates.test：全部通过");
