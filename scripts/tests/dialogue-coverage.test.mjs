import assert from "node:assert/strict";
import { dialogueCoverageOf } from "../lib/dialogue-coverage.mjs";

const script = { lines: [{ line_id: "L001", episode_id: 1, text: "一句台词" }] };
const board = { shots: [{ shot_id: "S001", episode_id: 1, dialogue_ids: ["L001"] }] };
assert.deepEqual(dialogueCoverageOf(script, board), {
  passed: true,
  total_lines: 1,
  covered_lines: 1,
  errors: [],
});
assert.match(dialogueCoverageOf({ lines: [{ text: "缺 ID" }] }, board).errors.join("\n"), /缺少 line_id/);
assert.match(dialogueCoverageOf({ lines: [{ ...script.lines[0] }, { ...script.lines[0] }] }, board).errors.join("\n"), /line_id L001 重复/);
assert.match(dialogueCoverageOf(script, { shots: [{ ...board.shots[0], dialogue_ids: ["L001", "L001"] }] }).errors.join("\n"), /dialogue_ids 有重复项/);
assert.match(dialogueCoverageOf(script, { shots: [{ shot_id: "S002", dialogue_ids: ["L404"] }] }).errors.join("\n"), /引用了不存在的台词/);
assert.match(dialogueCoverageOf(script, { shots: [{ shot_id: "S001", dialogue_ids: [] }] }).errors.join("\n"), /没有绑定到任何镜头/);
assert.match(dialogueCoverageOf(script, { shots: [board.shots[0], { shot_id: "S002", episode_id: 1, line_id: "L001" }] }).errors.join("\n"), /只能绑定一个镜头/);
assert.match(dialogueCoverageOf(script, { shots: [{ shot_id: "S001", episode_id: 2, dialogue_ids: ["L001"] }] }).errors.join("\n"), /episode_id 不一致/);
const series = { lines: [...script.lines, { line_id: "L002", episode_id: 2, text: "第二集台词" }] };
assert.match(dialogueCoverageOf(series, board).errors.join("\n"), /L002 没有绑定/);
assert.deepEqual(dialogueCoverageOf(series, board, 2), {
  passed: true, total_lines: 2, covered_lines: 1, deferred_lines: 1, deferred_episodes: [2], errors: [],
});
assert.match(dialogueCoverageOf(series, { shots: [...board.shots, { shot_id: "S002", episode_id: 2 }] }, 2).errors.join("\n"), /L002 没有绑定/);
assert.match(dialogueCoverageOf(series, { shots: [{ ...board.shots[0], dialogue_ids: ["L001", "L002"] }] }, 2).errors.join("\n"), /L002 的 episode_id 不一致/);
console.log("dialogue-coverage.test：全部通过");
