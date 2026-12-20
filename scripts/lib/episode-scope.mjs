import path from "node:path";
import { ref2vaLimits } from "./model-prompt-adapter.mjs";
import { resolveShotVideoRoute, videoLink } from "./video-modes.mjs";
import { normalizeMustHit } from "./shot-contract.mjs";
import { findFrameFile } from "./timeline.mjs";
import { readJson } from "./canvas-runtime.mjs";
import { acquireProjectLock, releaseProjectLock } from "./job.mjs";

function invalid(message) {
  throw Object.assign(new Error(message), { code: 2 });
}

export function seriesScopes(project, selected = null) {
  const config = readJson(path.join(project, "00_producer/project.json"));
  const board = readJson(path.join(project, "04_storyboard/storyboard.json"));
  const shots = Array.isArray(board) ? board : board?.shots || [];
  const count = Number(config?.episodes);
  if (config?.channels?.route !== "A" || !Number.isInteger(count) || count < 2 || count > 999) {
    invalid("分集生产仅适用于已确认集数的路线 A 系列项目。");
  }
  const scopes = new Map();
  const seen = new Set();
  for (const shot of shots) {
    const number = Number(shot.episode_id);
    if (!Number.isInteger(number) || number < 1 || number > count || !/^[\p{L}\p{N}_-]+$/u.test(shot.shot_id || "") || seen.has(shot.shot_id)) {
      invalid("分集生产要求每镜有有效集号和全剧唯一镜号。");
    }
    seen.add(shot.shot_id);
    const id = `E${String(number).padStart(2, "0")}`;
    if (!scopes.has(id)) scopes.set(id, { id, shots: [], ids: new Set() });
    const scope = scopes.get(id);
    scope.shots.push(shot);
    scope.ids.add(shot.shot_id);
  }
  const mode = config.segment_link_mode || config.production_profile?.segment_link_mode;
  const plan = readJson(path.join(project, config.plan_file || "00_producer/channel-plan.json"));
  const limits = ref2vaLimits(config, plan);
  for (const scope of scopes.values()) {
    if (selected && scope.id !== selected) continue;
    scope.relays = new Map();
    for (const [index, shot] of scope.shots.entries()) {
      if (shot.link?.mode !== "image-relay" || shot.link.anchor !== "new-composition" || shot.frame || shot.source ||
          normalizeMustHit(shot).length || shot.high_risk || shot.risk_level === "high" || findFrameFile(project, shot.shot_id)) continue;
      const route = resolveShotVideoRoute(shot, mode);
      const previous = scope.shots[index - 1];
      if (!route.conflict && videoLink(shot, route.route, previous, limits).imageRelay) {
        scope.relays.set(shot.shot_id, { from: previous.shot_id, mode: "image-relay", file: "05_assets/frames/" + previous.shot_id + "_tail.png" });
      }
    }
  }
  return scopes;
}

export function episodeScope(project, id) {
  if (id == null) return null;
  const scope = seriesScopes(project, id).get(id);
  if (!scope) invalid(`无效集号 ${id}，请用 E01、E02 等当前分镜集号。`);
  return scope;
}

export function scopedShotIds(scope, shots) {
  const ids = shots == null ? [...scope.ids] : String(shots).split(",").map(item => item.trim());
  if (!ids.length || ids.some(id => !scope.ids.has(id))) invalid(`${scope.id} 的镜头清单为空或包含跨集镜号。`);
  return [...new Set(ids)];
}

export function lockEpisodeCommand(project, stage) {
  if (process.env.AI_FILM_CANVAS_SHARED === "1") return;
  const lock = acquireProjectLock(project, { stage });
  process.on("exit", () => releaseProjectLock(project, lock.token));
}
