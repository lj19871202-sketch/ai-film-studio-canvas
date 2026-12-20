import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findOrphanReferenceNodes, findRetiredCanvasNodes, findSharedReferenceNode, sharedMediaReferenceLabel } from "../lib/canvas-cleanup.mjs";
import { clearVideoReferenceEdges, identifyMediaReferences, setSharedMediaReference } from "../lib/canvas-media-reference.mjs";
import { planReferenceDedupe } from "../lib/reference-dedupe.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-media-ref-"));
try {
  const media = (rel, use, content = "shared bytes") => {
    const abs = path.join(root, rel);
    fs.writeFileSync(abs, content);
    return { rel, abs, use };
  };
  const video = media("clip.mp4", "continuation");
  const alias = media("copy.mp4", "motion_structure");
  const audio = media("sound.mp3", "timbre");
  const cache = new Map();
  const [first] = (await identifyMediaReferences([video], cache)).references;
  const [second] = (await identifyMediaReferences([alias], cache)).references;
  const videoNode = { id: "video", label: sharedMediaReferenceLabel(first.rel, "video", first.sha256) };
  const audioNode = { id: "audio", label: sharedMediaReferenceLabel(audio.rel, "audio", first.sha256) };
  const aliasNode = { id: "alias", label: sharedMediaReferenceLabel(alias.rel, "video", first.sha256) };
  const staleAudio = { id: "unused", label: sharedMediaReferenceLabel("old.mp3", "audio", "a".repeat(64)) };
  const nodes = [videoNode, audioNode, staleAudio];
  const aliasMatch = findSharedReferenceNode(nodes, second.sha256, "video");
  assert.equal(aliasMatch?.id, videoNode.id);
  assert.equal(findSharedReferenceNode(nodes, second.sha256, "audio")?.id, audioNode.id);
  assert.equal(findSharedReferenceNode(nodes, second.sha256), null);
  assert.equal(first.use, "continuation");
  assert.equal(second.use, "motion_structure");
  assert.deepEqual(await identifyMediaReferences([video, alias], cache), { duplicate: "copy.mp4" });

  let edges = [
    { id: "edge-1", source: videoNode.id, sourceHandle: "video", target: "shot-1", targetHandle: "in" },
    { id: "edge-2", source: videoNode.id, sourceHandle: "video", target: "shot-2", targetHandle: "in" },
    { id: "edge-3", source: audioNode.id, sourceHandle: "audio", target: "shot-2", targetHandle: "in" },
  ];
  const calls = [];
  const client = { call: async (method, args) => {
    calls.push({ method, args });
    if (method === "getCanvasEdges") return { edges };
    if (method === "deleteEdges") edges = edges.filter((edge) => !args.edgeIds.includes(edge.id));
    return {};
  } };
  const configured = new Set();
  const binding = { client, target: {}, workspace: root, nodeId: videoNode.id, kind: "video", configured };
  await setSharedMediaReference({ ...binding, reference: first });
  await setSharedMediaReference({ ...binding, reference: second });
  await setSharedMediaReference({ ...binding, nodeId: audioNode.id, kind: "audio", reference: { ...audio, sha256: first.sha256 } });
  assert.deepEqual(calls.map(({ args }) => args.name), ["node:setVideo", "node:setAudio"]);
  const originalSnapshot = path.join(root, calls[0].args.args.path);
  media(video.rel, video.use, "new take");
  const [updated] = (await identifyMediaReferences([video], cache)).references;
  assert.notEqual(updated.sha256, first.sha256);
  assert.equal(findSharedReferenceNode(nodes, updated.sha256, "video"), null);
  await setSharedMediaReference({ ...binding, nodeId: "new-video", reference: updated });
  assert.equal(fs.readFileSync(originalSnapshot, "utf8"), "shared bytes");
  assert.equal(fs.readFileSync(path.join(root, calls.at(-1).args.args.path), "utf8"), "new take");

  await clearVideoReferenceEdges(client, {}, "shot-1");
  assert.deepEqual(edges.map((edge) => edge.id), ["edge-2", "edge-3"]);
  await assert.rejects(clearVideoReferenceEdges({ call: async () => ({ edges, hasMore: true }) }, {}, "shot-2"), /完整读取/);
  assert.deepEqual(findRetiredCanvasNodes(nodes, { shots: [{ shot_id: "S002" }] }), []);
  assert.deepEqual(findOrphanReferenceNodes(nodes), []);
  assert.deepEqual(findOrphanReferenceNodes(nodes, {
    videoTasks: [{ reference_video_nodes: [{ node_id: videoNode.id }], audio_reference_nodes: [{ node_id: audioNode.id }] }],
  }).map((node) => node.id), [staleAudio.id]);

  const outgoing = new Map([[videoNode.id, [edges[0]]]]);
  const duplicateNodes = [videoNode, aliasNode, audioNode];
  assert.deepEqual(planReferenceDedupe(duplicateNodes, outgoing).duplicates.map((node) => node.id), [aliasNode.id]);
  outgoing.set(aliasNode.id, [{ ...edges[0], source: aliasNode.id, target: "shot-3" }]);
  const unsafeDedupe = planReferenceDedupe(duplicateNodes, outgoing);
  assert.deepEqual(unsafeDedupe.duplicates, []);
  assert.equal(unsafeDedupe.skipped.length, 1);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
