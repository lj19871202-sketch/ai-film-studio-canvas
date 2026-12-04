import fs from "node:fs";
import path from "node:path";

function projectRelative(project, value) {
  if (!value || typeof value !== "string") return null;
  const raw = value.replaceAll("\\", "/").trim();
  if (!raw) return null;
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(project, raw);
  if (!fs.existsSync(absolute)) return null;
  const relative = path.relative(project, absolute).replaceAll("\\", "/");
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative;
}

function firstExisting(project, candidates) {
  for (const candidate of candidates) {
    const relative = projectRelative(project, candidate);
    if (relative) return relative;
  }
  return null;
}

/**
 * 角色参考板版式：四格资产板只在特写格保留清晰的脸，全身格弱化面部。
 * 首帧必须按“脸看特写格、服装体型看全身格”取用，不能整板照搬。
 */
const CHARACTER_BOARD_INSTRUCTION = {
  "four-panel":
    "角色四格资产板参考：面部以特写格为准，服装与体型以全身格为准；不要复制排版、分格、声纹条和背景。",
  "three-view":
    "角色三视图参考：脸、发型与服装以三格共同信息为准，体型以全身格为准；不要复制排版、分格和背景。",
  headshot:
    "角色定妆照参考：只提取脸型、五官、发型、肤色和领口服装；不要复制姿势与背景。",
};

/**
 * 参考图职责：单镜显式绑定后，每张图只负责一件事。
 * 不写 use 时按自动推导的老行为处理。
 */
export const REFERENCE_USES = {
  suppress_identity: {
    label: "隐藏身份",
    scope: "闭盔或遮挡镜头保留角色剧情身份，但不向图片模型提供人脸参考",
    avoid: "人脸、发型、肤色",
  },
  identity: {
    label: "身份",
    scope: "只提取脸型、发型、体型、服装版本与固定识别锚点",
    avoid: "姿势、构图、背景",
  },
  space: {
    label: "空间",
    scope: "只提取空间布局、家具位置、光源方向与时代质感",
    avoid: "构图、人物、分镜",
  },
  state: {
    label: "道具状态",
    scope: "只提取该道具的外形、材质、颜色、表面印刷内容与当前持有状态",
    avoid: "分栏排版、人物、背景",
  },
  composition: {
    label: "构图",
    scope: "只提取景别、构图、画面重心与前后景关系",
    avoid: "人物身份、场景内容",
  },
  blocking: {
    label: "调度",
    scope: "只提取人物点位、移动路线、摄影机安全区、轴线和内外侧关系",
    avoid: "人物外观、画风、光影、剧情动作",
  },
  angle: {
    label: "场景角度",
    scope: "只提取当前拍摄方向、空间透视、门窗/家具相对位置和固定光源方向",
    avoid: "人物、人群、剧情动作、第 0 秒构图",
  },
  style: {
    label: "风格",
    scope: "只提取色彩、材质与光线质感，不取其中的人物和内容",
    avoid: "具体人物、场景、构图",
  },
};

function entryOf(list, id) {
  // 空 id 不能参与匹配：否则 undefined === item.character_id 会把
  // 第一个资产当成“按名字找到”，让找不到的引用静默绑到别人的图上。
  if (id === undefined || id === null || String(id).trim() === "") return undefined;
  return (Array.isArray(list) ? list : []).find(
    (item) =>
      item?.id === id ||
      item?.name === id ||
      item?.character_id === id ||
      item?.location_id === id ||
      item?.prop_id === id,
  );
}

function characterReference({ project, id, assetManifest, bible }) {
  const fact = entryOf(bible?.characters, id);
  const asset =
    entryOf(assetManifest?.characters, id) ||
    entryOf(assetManifest?.characters, fact?.character_id) ||
    entryOf(assetManifest?.characters, fact?.name);
  // 首帧优先用单人 master，不直接把四视图排版图当参考：
  // 四视图会让模型把多角度、分割版式一起带进画面。
  const rel = firstExisting(project, [
    asset?.master,
    asset?.portrait,
    asset?.image,
    `05_assets/characters/${id}_master_v01.png`,
    `05_assets/characters/${id}.png`,
    `05_assets/characters/${id}_portrait_v01.png`,
    asset?.sheet,
    `05_assets/characters/${id}_sheet_v01.png`,
  ]);
  if (!rel) return null;
  const usingBoard = Boolean(asset?.sheet && rel === asset.sheet) || /_sheet_v\d+\./i.test(rel);
  const look = String(fact?.look || "").trim();
  const fixed = Array.isArray(fact?.immutable)
    ? fact.immutable
    : Array.isArray(fact?.anchors)
      ? fact.anchors
      : fact?.anchors
        ? [fact.anchors]
        : [];
  // 完整造型和固定特征各司其职：look 描述整体，锚点只补充不可变细节。
  const anchors = [look, fixed.length ? `固定特征：${fixed.join("、")}` : ""]
    .filter(Boolean)
    .join("；");
  return {
    kind: "character",
    id,
    name: fact?.name || asset?.name || id,
    rel,
    instruction: usingBoard
      ? CHARACTER_BOARD_INSTRUCTION[asset?.board] || CHARACTER_BOARD_INSTRUCTION["four-panel"]
      : "角色定妆参考：只提取脸型、发型、体型、服装和固定锚点；不要复制参考图的姿势、构图和背景。",
    anchors,
  };
}

function propReference({ project, id, assetManifest, bible }) {
  const fact = entryOf(bible?.props, id);
  const asset =
    entryOf(assetManifest?.props, id) ||
    entryOf(assetManifest?.props, fact?.prop_id) ||
    entryOf(assetManifest?.props, fact?.name);
  const rel = firstExisting(project, [
    asset?.master,
    asset?.image,
    `05_assets/props/${id}_master_v01.png`,
    `05_assets/props/${id}.png`,
    asset?.sheet,
    `05_assets/props/${id}_sheet_v01.png`,
  ]);
  if (!rel) return null;
  const anchors = [fact?.look, fact?.details, fact?.material, fact?.color]
    .filter(Boolean)
    .join("；");
  return {
    kind: "prop",
    id,
    name: fact?.name || asset?.name || id,
    rel,
    instruction:
      "道具定样参考：提取外形、材质、颜色、表面印刷文字与当前状态；不要复制参考图的分栏排版、人物和背景。",
    anchors,
  };
}

function locationReference({ project, id, assetManifest, bible }) {
  const fact = entryOf(bible?.locations, id);
  const asset =
    entryOf(assetManifest?.locations, id) ||
    entryOf(assetManifest?.locations, fact?.location_id) ||
    entryOf(assetManifest?.locations, fact?.name);
  const candidates = [
    asset?.master,
    asset?.image,
    asset?.sheet,
    `05_assets/locations/${id}_master_v01.png`,
    `05_assets/locations/${id}.png`,
    `05_assets/locations/${id}_v01.png`,
    `05_assets/locations/${id}_sheet_v01.png`,
  ];
  // 宫格只在无法确定是哪一格时才兜底；正常应使用 gen_assets 裁出的单格参考。
  const rel = firstExisting(project, candidates);
  if (!rel) return null;
  return {
    kind: "location",
    id,
    name: fact?.name || asset?.name || id,
    rel,
    instruction:
      "场景参考：只提取空间布局、家具位置、光源方向和时代质感；不要复制参考图的构图、人物和分镜。",
    anchors: fact?.look || fact?.details || "",
  };
}

export function resolveFrameReferences({
  project,
  shot,
  assetManifest = {},
  bible = {},
  maxRefs = 8,
}) {
  const explicit = Array.isArray(shot?.references) ? shot.references : null;
  const references = [];
  const seen = new Set();
  const add = (reference) => {
    if (!reference) return;
    const key = `${reference.kind}:${reference.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    references.push(reference);
  };

  if (explicit) {
    // 显式绑定控制角色与场景；shot.props 是独立的道具契约，必须一并接入。
    const unbound = [];
    const missing = [];
    const used = new Set();
    const found = new Set(seen);
    for (const item of explicit) {
      const raw = typeof item === "string" ? { id: item } : item || {};
      const id = String(raw.id || "").trim();
      const kind = String(raw.kind || "").trim();
      // 调度图和场景角度图通常不是角色/场景/道具资产，允许直接按工作区路径引用；
      // 仍然要求明确 kind，避免把任意图片静默当成角色参考。
      const directRel = String(raw.rel || raw.file || "").trim();
      if (!id && directRel && ["map", "blocking", "scene-angle", "angle"].includes(kind)) {
        const rel = projectRelative(project, directRel);
        if (!rel) {
          missing.push({ kind, id: directRel });
          continue;
        }
        add({
          kind,
          id: raw.name || kind,
          name: raw.name || kind,
          rel,
          use: raw.use || (kind === "map" || kind === "blocking" ? "blocking" : "angle"),
          instruction: raw.instruction || "",
          anchors: raw.anchors || "",
        });
        continue;
      }
      if (!id) continue;
      const byKind = {
        character: characterReference,
        prop: propReference,
        location: locationReference,
      };
      const resolvers = kind
        ? byKind[kind]
          ? [byKind[kind]]
          : []
        : [characterReference, propReference, locationReference];
      let resolved = null;
      for (const resolve of resolvers) {
        resolved = resolve({ project, id, assetManifest, bible });
        if (resolved) break;
      }
      if (!resolved) {
        missing.push({ kind: kind || "unknown", id });
        continue;
      }
      const use = String(raw.use || "").trim();
      if (use && REFERENCE_USES[use]) resolved.use = use;
      used.add(`${resolved.kind}:${resolved.id}`);
      if (use === "suppress_identity" && resolved.kind === "character") continue;
      add(resolved);
    }
    for (const [kind, ids] of [
      ["character", shot?.characters],
    ]) {
      for (const id of ids || []) {
        if (!used.has(`${kind}:${id}`)) unbound.push({ kind, id });
      }
    }
    if (shot?.scene_id && !used.has(`location:${shot.scene_id}`)) {
      const reference = locationReference({ project, id: shot.scene_id, assetManifest, bible });
      if (!reference) missing.push({ kind: "location", id: shot.scene_id });
      if (reference) found.add(`location:${shot.scene_id}`);
      add(reference);
    }
    for (const id of shot?.props || []) {
      const reference = propReference({ project, id, assetManifest, bible });
      if (!reference && !found.has(`prop:${id}`)) missing.push({ kind: "prop", id });
      if (reference) found.add(`prop:${id}`);
      add(reference);
    }
    const limit = Number.isFinite(maxRefs) ? Math.max(0, Math.floor(maxRefs)) : 8;
    return {
      references: references.slice(0, limit),
      total: references.length,
      bound: true,
      unbound,
      missing,
    };
  }

  for (const id of shot?.characters || []) {
    add(characterReference({ project, id, assetManifest, bible }));
  }
  for (const id of shot?.props || []) {
    add(propReference({ project, id, assetManifest, bible }));
  }
  if (shot?.scene_id) {
    add(locationReference({ project, id: shot.scene_id, assetManifest, bible }));
  }

  const limit = Number.isFinite(maxRefs) ? Math.max(0, Math.floor(maxRefs)) : 8;
  return {
    references: references.slice(0, limit),
    total: references.length,
    bound: false,
    unbound: [],
    missing: [],
  };
}

export function buildReferenceBlock(references = []) {
  if (references.length === 0) return "";
  return [
    "参考图只用于锁定身份、服装、道具与空间；不要复制参考图的排版、分格、姿势、构图和背景。",
    ...references.map((reference, index) => {
      const anchors = reference.anchors ? ` 关键锚点：${reference.anchors}。` : "";
      const use = REFERENCE_USES[reference.use];
      if (!use) {
        return `参考图 ${index + 1}（第 ${index + 1} 张输入图）：${reference.name}。${reference.instruction}${anchors}`;
      }
      return `参考图 ${index + 1}（第 ${index + 1} 张输入图）= ${reference.name}，职责=${use.label}。${use.scope}；不得把参考图 ${index + 1} 的${use.avoid}带入本镜。${anchors}`;
    }),
  ].join("\n");
}

export function mimeForImage(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  if (ext === ".tif" || ext === ".tiff") return "image/tiff";
  return "image/jpeg";
}
