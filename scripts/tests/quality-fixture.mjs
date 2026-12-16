import { EventEmitter } from "node:events";
import { runCodexReview } from "../lib/codex-review-runner.mjs";

// 只替换外部进程，真实执行上下文、报告转换、证据校验和问题账本。
export function mockReview(options, overrides = {}) {
  const { context: c } = options;
  const frames = c.evidence.filter(e => e.kind === "review_frame");
  return runCodexReview({ ...options, spawnImpl() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    process.nextTick(() => {
      child.stdout.emit("data", JSON.stringify({ shot_id: c.shot_id, reviewer: "fixture", issues: [], confidence: 0.98, verdict: "pass",
        observations: frames.map(({ file, time }) => ({ file, time, observation: "测试画面" })),
        facts: (c.shot.must_hit || []).map(fact => ({ fact, file: frames[0].file, result: "pass" })),
        seams: c.neighbors.map(({ shot_id }) => ({ shot_id, result: "pass", observation: "测试衔接" })), ...overrides }));
      child.emit("close", 0);
    });
    return child;
  }});
}

export const humanInput = (ep, ids = ep.pending, result = "pass") => ({ batch_id: ep.batch_id, by: "fixture-reviewer", note: "测试验收",
  decisions: ids.map(shot_id => ({ shot_id, result })) });
