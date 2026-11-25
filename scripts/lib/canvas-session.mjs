import net from "node:net";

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
      socket.pause();
      buffer += chunk;
      let boundary;
      while ((boundary = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        if (!line) continue;
        const request = JSON.parse(line);
        try {
          if (!["call", "ensureProject"].includes(request.method)) throw new Error("不支持的共享会话方法");
          const result = await runtime.client[request.method](...(request.args || []));
          socket.write(`${JSON.stringify({ id: request.id, result })}\n`);
          socket.resume();
        } catch (error) {
          socket.write(`${JSON.stringify({ id: request.id, error: error.message })}\n`);
          socket.resume();
        }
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
