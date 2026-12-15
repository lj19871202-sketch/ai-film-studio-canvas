import fs from "node:fs";
import path from "node:path";

/**
 * 参考预算：模型声明多少图/视频/音频参考，就按职责优先级把预算用满。
 *
 * 这里不写死任何模型名或数字。上限来自模型 mode（imageReference:N /
 * videoReference:N / audioReference:N），候选来自项目资产与分镜绑定。
 * 预算没用满只有一个诚实原因：没有更多合格素材，而不是脚本忘了取。
 */

function withinProject(project, file) {
  if (!file || typeof file !== "string") return null;
  const abs = path.isAbsolute(file) ? file : path.resolve(project, file);
  if (!fs.existsSync(abs)) return null;
  const rel = path.relative(project, abs).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel;
}

function entryOf(list, id) {
  if (id === undefined || id === null || String(id).trim() === "") return null;
  return (Array.isArray(list) ? list : []).find(
    (item) =>
      item?.id === id ||
      item?.name === id ||
      item?.character_id === id ||
      item?.location_id === id ||
      item?.prop_id === id,
  );
}

function pushCandidate(list, seen, candidate) {
  if (!candidate?.rel || seen.has(candidate.rel)) return;
  seen.add(candidate.rel);
  list.push(candidate);
}

/**
 * 首帧可用的“同一资产另一视角”，只用真实存在的文件：
 * 角色 master 之后再补 portrait/单人图；场景 master 之后再补宫格裁出的单格；
 * 道具 master 之后再补细节图。参考板排版图不当补充图，避免把分格带进画面。
 */
export function supplementaryFrameReferences({ project, shot, assetManifest = {} }) {
  const candidates = [];
  const seen = new Set();
  for (const id of shot?.characters || []) {
    const asset = entryOf(assetManifest.characters, id);
    for (const file of [asset?.portrait, asset?.image, asset?.front, asset?.side, asset?.back]) {
      const rel = withinProject(project, file);
      if (rel) {
        pushCandidate(candidates, seen, {
          kind: "character",
          id,
          label: `${id}·补充${candidates.filter((item) => item.kind === "character" && item.id === id).length + 1}`,
          name: `${asset?.name || id} · 另一视角`,
          rel,
          use: "identity",
          instruction:
            "同一角色的补充视角：只校准脸型、发型、体型与服装版本；不要复制姿势、构图和背景。",
          anchors: "",
        });
      }
    }
  }
  for (const id of shot?.props || []) {
    const asset = entryOf(assetManifest.props, id);
    for (const file of [asset?.image, asset?.detail, ...(asset?.views || [])]) {
      const rel = withinProject(project, file);
      if (rel) {
        pushCandidate(candidates, seen, {
          kind: "prop",
          id,
          label: `${id}·细节${candidates.filter((item) => item.kind === "prop" && item.id === id).length + 1}`,
          name: `${asset?.name || id} · 细节`,
          rel,
          use: "state",
          instruction:
            "同一道具的补充细节：只校准外形、材质、颜色和当前状态；不要复制排版、人物和背景。",
          anchors: "",
        });
      }
    }
  }
  if (shot?.scene_id) {
    const asset = entryOf(assetManifest.locations, shot.scene_id);
    // asset-manifest 里 cells 有两种写法：宫格裁切清单（数组）或宫格容量（数字）。
    // 数字只表示“这张宫格能放几格”，不是文件列表，直接跳过。
    const cellFiles = Array.isArray(asset?.cells)
      ? asset.cells.map((cell) => cell?.file)
      : [];
    for (const file of [asset?.image, ...cellFiles, ...(asset?.views || [])]) {
      const rel = withinProject(project, file);
      if (rel) {
        pushCandidate(candidates, seen, {
          kind: "location",
          id: shot.scene_id,
          label: `${shot.scene_id}·视角${candidates.filter((item) => item.kind === "location").length + 1}`,
          name: `${asset?.name || shot.scene_id} · 补充视角`,
          rel,
          use: "space",
          instruction:
            "同一场景的补充视角：只校准空间布局、家具位置和光源方向；不要复制构图、人物和分镜。",
          anchors: "",
        });
      }
    }
  }
  return candidates;
}

/**
 * 把参考补到上限。已有参考优先（它们由分镜显式绑定或角色/道具/场景主图构成），
 * 补充项只在还有预算时追加；不会为了凑数替换掉任何主参考。
 */
export function fillReferenceBudget({ references = [], candidates = [], limit = 0 }) {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  const out = [];
  const seen = new Set();
  for (const reference of references) {
    if (out.length >= cap) break;
    if (!reference?.rel || seen.has(reference.rel)) continue;
    seen.add(reference.rel);
    out.push(reference);
  }
  let added = 0;
  for (const candidate of candidates) {
    if (out.length >= cap) break;
    if (!candidate?.rel || seen.has(candidate.rel)) continue;
    seen.add(candidate.rel);
    out.push(candidate);
    added += 1;
  }
  return {
    references: out,
    limit: cap,
    used: out.length,
    added,
    unused: Math.max(0, cap - out.length),
  };
}

/** 台账用的紧凑预算记录：上限、实际、补充数、未用原因。 */
export function referenceBudgetRecord(budget, { reason = null } = {}) {
  if (!budget) return null;
  return {
    limit: budget.limit,
    used: budget.used,
    added: budget.added,
    unused: budget.unused,
    ...(budget.unused > 0
      ? { unused_reason: reason || "项目内没有更多合格参考素材" }
      : {}),
  };
}

/**
 * 视频参考候选：按叙事距离由近到远排（上一镜 → 更早镜头），
 * 只取项目里真实存在的片段文件。用途默认 motion_structure；
 * 只有紧邻的上一镜才允许由分镜声明 continuation。
 */
export function collectVideoReferenceCandidates({
  project,
  shots = [],
  shotIndex,
  currentShotId,
  tailSource = null,
  currentSceneId = null,
  planned = false,
}) {
  if (!tailSource?.tailRel) return [];
  const candidates = [];
  const seen = new Set();
  if (tailSource?.tailRel) {
    const abs = path.isAbsolute(tailSource.tailRel)
      ? tailSource.tailRel
      : path.resolve(project, tailSource.tailRel);
    if (planned || fs.existsSync(abs)) {
      seen.add(tailSource.tailRel);
      candidates.push({
        fromShotId: tailSource.fromShotId,
        rel: tailSource.tailRel,
        abs,
        use: tailSource.use || "motion_structure",
      });
    }
  }
  for (let i = shotIndex - 1; i >= 0; i -= 1) {
    const candidateShot = shots[i];
    if (String(candidateShot?.episode_id ?? 1) !== String(shots[shotIndex]?.episode_id ?? 1)) break;
    const id = candidateShot?.shot_id;
    if (!id || id === currentShotId) continue;
    // 只借同场景的前序片段：跨场景片段会把别的空间、人物和光向带进本镜。
    if (
      currentSceneId &&
      String(candidateShot?.scene_id || "").trim() !== String(currentSceneId).trim()
    ) {
      continue;
    }
    const clipRel = `06_video/clips/${id}.mp4`;
    if (!fs.existsSync(path.resolve(project, clipRel))) continue;
    // 正常流程会先截 3 秒参考段；这里直接拿整段成片会是另一条素材，
    // 因此只在已存在独立参考段时才追加。
    const tailRel = `05_assets/tail-clips/${id}_tail.mp4`;
    const tailAbs = path.resolve(project, tailRel);
    if (!fs.existsSync(tailAbs)) continue;
    // 上一镜尾段已经作为 tailSource 入队；循环再遇到同一文件就是重复接线。
    if (seen.has(tailRel)) continue;
    seen.add(tailRel);
    candidates.push({
      fromShotId: id,
      rel: tailRel,
      abs: tailAbs,
      use: "motion_structure",
    });
  }
  return candidates;
}
