#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveFrameReferences } from "../lib/frame-references.mjs";

const project = fs.mkdtempSync(path.join(os.tmpdir(), "film-frame-references-"));
try {
  for (const directory of ["05_assets/characters", "05_assets/props", "05_assets/locations"]) {
    fs.mkdirSync(path.join(project, directory), { recursive: true });
  }
  for (const file of ["characters/C01_master_v01.png", "props/P05_master_v01.png", "locations/L03_master_v01.png"]) {
    fs.writeFileSync(path.join(project, "05_assets", file), "fixture");
  }
  const result = resolveFrameReferences({
    project,
    shot: {
      references: [{ id: "C01", kind: "character", use: "identity" }, { id: "L03", kind: "location", use: "space" }],
      scene_id: "L03",
      props: ["P05"],
    },
    assetManifest: {
      characters: [{ id: "C01", master: "05_assets/characters/C01_master_v01.png" }],
      props: [{ id: "P05", master: "05_assets/props/P05_master_v01.png" }],
      locations: [{ id: "L03", master: "05_assets/locations/L03_master_v01.png" }],
    },
  });
  assert.deepEqual(result.references.map((item) => `${item.kind}:${item.id}`), ["character:C01", "location:L03", "prop:P05"]);
  assert.deepEqual(result.missing, []);
  const implicit = resolveFrameReferences({
    project,
    shot: { references: [{ id: "C01", kind: "character", use: "identity" }], scene_id: "L03", props: ["P05"] },
    assetManifest: {
      characters: [{ id: "C01", master: "05_assets/characters/C01_master_v01.png" }],
      props: [{ id: "P05", master: "05_assets/props/P05_master_v01.png" }],
      locations: [{ id: "L03", master: "05_assets/locations/L03_master_v01.png" }],
    },
  });
  assert.deepEqual(implicit.references.map((item) => `${item.kind}:${item.id}`), ["character:C01", "location:L03", "prop:P05"]);
  const helmet = resolveFrameReferences({
    project,
    shot: {
      characters: ["C01"],
      references: [{ id: "C01", kind: "character", use: "suppress_identity" }, { id: "L03", kind: "location", use: "space" }],
      scene_id: "L03",
      props: ["P05"],
    },
    assetManifest: {
      characters: [{ id: "C01", master: "05_assets/characters/C01_master_v01.png" }],
      props: [{ id: "P05", master: "05_assets/props/P05_master_v01.png" }],
      locations: [{ id: "L03", master: "05_assets/locations/L03_master_v01.png" }],
    },
  });
  assert.deepEqual(helmet.references.map((item) => `${item.kind}:${item.id}`), ["location:L03", "prop:P05"]);
  assert.deepEqual(helmet.unbound, [], "闭盔镜头跳过人脸参考不能误报角色未绑定");
  console.log("frame-references.test：全部通过");
} finally {
  fs.rmSync(project, { recursive: true, force: true });
}
