#!/usr/bin/env node
import assert from "node:assert/strict";
import net from "node:net";
import { startSharedCanvasServer } from "../lib/canvas-session.mjs";

const runtime = {
  client: {
    call: async () => ({ ok: true }),
    ensureProject: async () => ({ directory: "test" }),
  },
};
const shared = await startSharedCanvasServer(runtime);
const port = Number(new URL(shared.url).port);

function connect() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => resolve(socket));
    socket.once("error", reject);
  });
}

try {
  const abrupt = await connect();
  abrupt.write(`${JSON.stringify({ id: 1, method: "call", args: ["getCanvas", {}] })}\n`);
  abrupt.resetAndDestroy();
  await new Promise((resolve) => setTimeout(resolve, 80));

  const next = await connect();
  const reply = await new Promise((resolve, reject) => {
    let buffer = "";
    next.setEncoding("utf8");
    next.on("data", (chunk) => {
      buffer += chunk;
      const line = buffer.split("\n").find(Boolean);
      if (!line) return;
      resolve(JSON.parse(line));
    });
    next.once("error", reject);
    next.write(`${JSON.stringify({ id: 2, method: "call", args: ["getCanvas", {}] })}\n`);
  });
  assert.deepEqual(reply, { id: 2, result: { ok: true } });
  next.destroy();
  console.log("canvas-session.test：客户端重置连接后共享会话仍可用");
} finally {
  await shared.close();
}
