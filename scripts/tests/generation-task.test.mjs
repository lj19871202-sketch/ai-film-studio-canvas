#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  cancelInterruptedTask,
  generationSubmissionDecision,
} from "../lib/generation-task.mjs";

function fakeClient(state, calls) {
  return {
    call: async (_method, params) => {
      calls.push(params.name);
      if (params.name === "node:getGenerationStatus") return { task: { state } };
      return {};
    },
  };
}

const interruptedCalls = [];
assert.equal(
  await cancelInterruptedTask(fakeClient("interrupted", interruptedCalls), {}, "node-1", "P05"),
  true,
);
assert.deepEqual(interruptedCalls, ["node:getGenerationStatus", "node:cancelGeneration"]);

const idleCalls = [];
assert.equal(
  await cancelInterruptedTask(fakeClient("succeeded", idleCalls), {}, "node-1", "P05"),
  false,
);
assert.deepEqual(idleCalls, ["node:getGenerationStatus"]);

assert.equal(
  await cancelInterruptedTask(
    { call: async () => { throw new Error("no node"); } },
    {},
    "node-1",
    "P05",
  ),
  false,
);

assert.deepEqual(generationSubmissionDecision({}), {
  action: "submit", reason: "node has no recorded generation task",
});
assert.equal(generationSubmissionDecision({ task: { state: "interrupted" } }).cancelFirst, true);
assert.equal(generationSubmissionDecision({ status: "failed" }).action, "submit");
assert.equal(generationSubmissionDecision({ status: "accepted" }).action, "wait");
assert.equal(generationSubmissionDecision({ status: "running" }).action, "wait");
assert.equal(generationSubmissionDecision({ status: "succeeded" }).action, "reconcile");
assert.equal(generationSubmissionDecision({ task: { state: "new-provider-state" } }).action, "reconcile");
assert.equal(generationSubmissionDecision(null).action, "reconcile");
assert.equal(generationSubmissionDecision({}, { queryFailed: true }).action, "reconcile");

console.log("generation-task.test：全部通过");
