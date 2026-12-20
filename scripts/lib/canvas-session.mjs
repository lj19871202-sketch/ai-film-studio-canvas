import net from "node:net";

// 只比底层调用自己的超时多留 1 秒：真实错误先返回，兜底只负责“永不返回”的情况。
const TIMEOUT_GRACE_MS = 1000;

function withTimeout(promise, timeoutMs) {
  const budget = Number(timeoutMs);
  if (!Number.isFinite(budget) || budget <= 0) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `共享会话调用超过 ${Math.round(budget / 1000)}s 未返回，已中止等待；` +
            "请确认 Toonflow 主窗口在前台后重试。",
        ),
      );
    }, budget + TIMEOUT_GRACE_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function startSharedCanvasServer(runtime, { host = "127.0.0.1", port = 0 } = {}) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {
      sockets.delete(socket);
      socket.destroy();
    });
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", async (chunk) => {
      // 暂停是逐块背压：一个 75 KB 的 node:setText 请求会被拆成多个 TCP
      // 分块，首块通常还没有换行。无论是否拼出完整请求，都必须恢复读取，
      // 否则共享会话会永久停在半条消息上。
      socket.pause();
      try {
        buffer += chunk;
        let boundary;
        while ((boundary = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 1);
          if (!line) continue;
          let request;
          try {
            request = JSON.parse(line);
          } catch (error) {
            if (!socket.destroyed) {
              socket.write(
                `${JSON.stringify({ id: null, error: `共享会话请求不是合法 JSON：${error.message}` })}\n`,
              );
            }
            continue;
          }
          try {
            if (!["call", "ensureProject"].includes(request.method)) throw new Error("不支持的共享会话方法");
            const callArgs = request.args || [];
            if (request.method === "call" && callArgs.length > 3 &&
                !(Number.isFinite(callArgs[3]) && callArgs[3] > 0)) callArgs[3] = undefined;
            const timeoutMs = Number(
              request.timeoutMs || (request.method === "call" ? callArgs[3] : 0),
            );
            const call = (async () => runtime.client[request.method](...callArgs))();
            const result = await withTimeout(call, timeoutMs);
            if (socket.destroyed) continue;
            socket.write(`${JSON.stringify({ id: request.id, result })}\n`);
          } catch (error) {
            if (socket.destroyed) continue;
            socket.write(`${JSON.stringify({ id: request.id, error: error.message })}\n`);
          }
        }
      } finally {
        if (!socket.destroyed) socket.resume();
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return {
    url: `tcp://${host}:${server.address().port}`,
    server,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(resolve);
    }),
  };
}
