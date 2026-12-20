import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { mimeForAudio } from "./audio-reference.mjs";

export async function identifyMediaReferences(references, cache) {
  const seen = new Set();
  const identified = [];
  for (const reference of references) {
    const stat = fs.statSync(reference.abs);
    const version = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    let cached = cache.get(reference.abs);
    if (cached?.version !== version) {
      const hash = crypto.createHash("sha256");
      for await (const chunk of fs.createReadStream(reference.abs)) hash.update(chunk);
      cached = { version, sha256: hash.digest("hex") };
      cache.set(reference.abs, cached);
    }
    if (seen.has(cached.sha256)) return { duplicate: reference.rel };
    seen.add(cached.sha256);
    identified.push({ ...reference, sha256: cached.sha256 });
  }
  return { references: identified };
}

export async function setSharedMediaReference({ client, target, workspace, nodeId, reference, kind, configured }) {
  if (configured.has(nodeId)) return;
  const audio = kind === "audio";
  const relative = `05_assets/shared-media/${kind}/${reference.sha256}${path.extname(reference.abs).toLowerCase()}`;
  const snapshot = path.join(workspace, relative);
  fs.mkdirSync(path.dirname(snapshot), { recursive: true });
  if (!fs.existsSync(snapshot)) fs.copyFileSync(reference.abs, snapshot);
  await client.call("nodeTools", {
    nodeId,
    name: audio ? "node:setAudio" : "node:setVideo",
    args: { path: relative, mimeType: audio ? mimeForAudio(snapshot) : "video/mp4" },
  }, target);
  configured.add(nodeId);
}

export async function clearVideoReferenceEdges(client, target, videoNodeId, { requireComplete = true } = {}) {
  const incoming = await client.call(
    "getCanvasEdges",
    { nodeIds: [videoNodeId], direction: "incoming", limit: 200 },
    target,
  ).catch((error) => {
    if (requireComplete) throw error;
    return { edges: [] };
  });
  if (requireComplete && (!Array.isArray(incoming?.edges) || incoming.hasMore)) {
    throw new Error("无法完整读取该镜头的输入连线，停止改线以保护参考编号。");
  }
  const edgeIds = (incoming?.edges || []).filter((edge) =>
    edge.target === videoNodeId &&
    edge.targetHandle === "in" &&
    ["image", "video", "audio"].includes(edge.sourceHandle),
  ).map((edge) => edge.id);
  if (requireComplete && edgeIds.some((id) => !id)) throw new Error("参考连线缺少 ID，停止改线以保护参考编号。");
  const removable = edgeIds.filter(Boolean);
  if (removable.length) await client.call("deleteEdges", { edgeIds: removable }, target);
}
