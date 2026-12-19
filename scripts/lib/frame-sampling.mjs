import fs from "node:fs";
import path from "node:path";
import { digest } from "./canvas-runtime.mjs";
import { classify } from "./quality-media.mjs";
import { normalizeMustHit } from "./shot-contract.mjs";

export function frameSamples(project, scope, tasks, checks) {
  const groups = new Map();
  const hashes = new Map();
  let previousKey;
  let group;
  for (const [index, shot] of scope.shots.entries()) {
    const id = shot.shot_id;
    const task = tasks.get(id);
    const risk = classify(scope.shots, index, task || {}, new Set(), false);
    if (!shot.segment_id || risk.high.length || risk.medium.length || normalizeMustHit(shot).length ||
        shot.props?.length || shot.in_image_text?.length || shot.printed_text || shot.reference_gaps?.length ||
        shot.link?.anchor === "tail-frame" || task?.reference_gaps?.length || !task?.frame_ready || !task.references?.length ||
        task.references.some(ref => !ref.file || !["scene", "location", "sceneGrid", "sceneAngle"].includes(ref.kind))) {
      previousKey = null;
      continue;
    }
    const references = task.references.map(ref => {
      const absolute = path.resolve(project, ref.file);
      if (!hashes.has(absolute)) hashes.set(absolute, fs.existsSync(absolute) ? digest(fs.readFileSync(absolute)) : null);
      return [ref.kind, ref.id, hashes.get(absolute)];
    });
    if (references.some(ref => !ref[2])) { previousKey = null; continue; }
    const key = digest([scope.id, shot.segment_id, shot.scene_id, shot.shot_size, shot.video_route, shot.references, references]);
    if (previousKey !== key) {
      group = [];
      groups.set(id, group);
      previousKey = key;
    }
    group.push({ id, key });
  }
  const plan = new Map();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const full = members.some(({ id }) => checks.get(id)?.status === "fail" || checks.get(id)?.sample?.full);
    for (const [index, { id, key }] of members.entries()) {
      const anchor = full ? id : members[index - index % 4].id;
      plan.set(id, { key, anchor, full });
    }
  }
  return plan;
}
