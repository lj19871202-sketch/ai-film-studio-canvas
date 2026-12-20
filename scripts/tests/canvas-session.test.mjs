#!/usr/bin/env node
import assert from "node:assert/strict";
import net from "node:net";
import { startSharedCanvasServer } from "../lib/canvas-session.mjs";
import { createClient } from "../lib/toonflow-mcp.mjs";

const runtime = {
  client: {
    call: async (name, args, target, timeoutMs = 5000) => args?.readTimeout ? { timeoutMs } : { ok: true },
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

  // 大请求会被拆成多个 TCP 分块，首块没有换行。服务端必须继续读取剩余
  // 分块并把完整请求交给底层调用；早期实现暂停后不再恢复，会永久挂起。
  const large = await connect();
  large.setEncoding("utf8");
  let largeBuffer = "";
  const largeReply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("大请求分包后共享会话无响应")), 5000);
    large.on("data", (chunk) => {
      largeBuffer += chunk;
      const index = largeBuffer.indexOf("\n");
      if (index < 0) return;
      clearTimeout(timer);
      resolve(JSON.parse(largeBuffer.slice(0, index)));
    });
    large.once("error", reject);
  });
  const payload = JSON.stringify({
    id: 3,
    method: "call",
    args: ["getCanvas", { text: "变".repeat(40000) }],
  });
  large.write(payload.slice(0, 20000));
  await new Promise((resolve) => setTimeout(resolve, 80));
  large.write(payload.slice(20000));
  await new Promise((resolve) => setTimeout(resolve, 80));
  large.write("\n");
  assert.deepEqual(await largeReply, { id: 3, result: { ok: true } });
  large.destroy();
  console.log("canvas-session.test：大请求跨 TCP 分块仍能完成");

  process.env.AI_FILM_CANVAS_SHARED = "1";
  process.env.AI_FILM_CANVAS_SESSION = shared.url;
  const remote = createClient();
  try {
    for (const timeoutMs of [undefined, null, 0, -1, NaN, Infinity]) {
      assert.deepEqual(await remote.call("getCanvas", { readTimeout: true }, null, timeoutMs), { timeoutMs: 5000 });
    }
    assert.deepEqual(await remote.call("getCanvas", { readTimeout: true }, null, 2750), { timeoutMs: 2750 });
  } finally {
    remote.close?.();
    delete process.env.AI_FILM_CANVAS_SHARED;
    delete process.env.AI_FILM_CANVAS_SESSION;
  }
  console.log("canvas-session.test：缺省或无效超时使用默认值，显式额度原样传递");
} finally {
  await shared.close();
}

// 服务端兜底：底层调用永不返回时，请求必须按 timeoutMs 失败，且同一连接
// 之后仍可继续使用，不能把共享会话永久挂住。
const hangRuntime = {
  client: {
    call: async (name, args) => {
      if (args?.hang) return new Promise(() => {});
      return { ok: true };
    },
    ensureProject: async () => ({ directory: "test" }),
  },
};
const hangShared = await startSharedCanvasServer(hangRuntime);
const hangPort = Number(new URL(hangShared.url).port);
try {
  const hangSocket = await new Promise((resolve, reject) => {
    const socket = net.connect(hangPort, "127.0.0.1", () => resolve(socket));
    socket.once("error", reject);
  });
  hangSocket.setEncoding("utf8");
  let hangBuffer = "";
  const replies = [];
  const waiter = new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), 4000);
    hangSocket.on("data", (chunk) => {
      hangBuffer += chunk;
      let index;
      while ((index = hangBuffer.indexOf("\n")) >= 0) {
        const line = hangBuffer.slice(0, index);
        hangBuffer = hangBuffer.slice(index + 1);
        if (line) replies.push(JSON.parse(line));
      }
      if (replies.length >= 2) {
        clearTimeout(timer);
        resolve("done");
      }
    });
  });
  const started = Date.now();
  hangSocket.write(
    `${JSON.stringify({ id: 1, method: "call", args: ["getCanvas", { hang: true }, null, 150], timeoutMs: 150 })}\n`,
  );
  const first = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    const tick = setInterval(() => {
      const hit = replies.find((item) => item.id === 1);
      if (hit) {
        clearTimeout(timer);
        clearInterval(tick);
        resolve(hit);
      }
    }, 30);
  });
  assert.ok(first, "永不返回的共享调用必须在超时后收到错误");
  assert.match(first.error, /共享会话调用超过|超时/);
  assert.ok(Date.now() - started < 3000, "共享调用超时必须按 timeoutMs 生效");
  hangSocket.write(`${JSON.stringify({ id: 2, method: "call", args: ["getCanvas", {}] })}\n`);
  await waiter;
  const second = replies.find((item) => item.id === 2);
  assert.deepEqual(second?.result, { ok: true }, "超时后同一连接仍可继续调用");
  hangSocket.destroy();
  console.log("canvas-session.test：服务端超时兜底后连接仍可复用");
} finally {
  await hangShared.close();
}

// 客户端兜底：共享服务端只接受连接、不回包时，远程调用不能永久 pending。
const silent = await new Promise((resolve, reject) => {
  const server = net.createServer(() => {});
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => resolve(server));
});
try {
  process.env.AI_FILM_CANVAS_SHARED = "1";
  process.env.AI_FILM_CANVAS_SESSION = `tcp://127.0.0.1:${silent.address().port}`;
  const remote = createClient();
  const started = Date.now();
  await assert.rejects(
    () => remote.call("getCanvas", {}, null, 150),
    /共享 Toonflow 会话.*超过|未返回/,
  );
  assert.ok(Date.now() - started < 3000, "远程客户端必须按 timeoutMs 失败");
  remote.close?.();
  console.log("canvas-session.test：远程客户端超时后不遗留 pending");
} finally {
  delete process.env.AI_FILM_CANVAS_SHARED;
  delete process.env.AI_FILM_CANVAS_SESSION;
  // 已接受的静默连接可能停在半关闭状态，close 回调不保证会触发；这里不等待。
  silent.close();
  silent.unref?.();
}
