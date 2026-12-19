#!/usr/bin/env node
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "initialize") {
    process.stdout.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "stdio-canvas-mock", version: "1.0.0" },
      },
    })}\n`);
    return;
  }
  if (message.method === "tools/call") {
    const name = message.params?.name;
    const args = message.params?.arguments || {};
    const result = name === "addNode" ? { node: { id: args.label } }
      : name === "getCanvas" ? { canvases: [{ id: "board-1", name: "ai-film-studio-canvas" }],
        availableNodeTypes: ["textNode", "audioNode", "imageNode", "videoNode"].map(type => ({ type })) }
      : name === "canvas.list"
      ? { canvases: [{ id: "board-1", name: "ai-film-studio-canvas" }] }
      : name === "canvas.nodes"
      ? { nodes: [{ id: "n1", label: "STORY", type: "text" }], hasMore: false }
      : { tool: name, args };
    process.stdout.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: JSON.stringify(result) }] },
    })}\n`);
  }
});
