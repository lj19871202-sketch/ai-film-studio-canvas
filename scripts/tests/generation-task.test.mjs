#!/usr/bin/env node
import assert from "node:assert/strict";
import { cancelInterruptedTask } from "../lib/generation-task.mjs";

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

console.log("generation-task.test：全部通过");
