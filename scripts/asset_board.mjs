#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  assertNoCanvasSplit,
  canvasBindingOf,
  ensureCanvasBinding,
  resolveCanvasName,
  resolveWorkspacePath,
} from "./lib/canvas-binding.mjs";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";

/**
 * 资产看板：把已通过验收的 master/参考板作为只读「图片」节点摆到画布固定区域。
 *
 * 与 `gen_assets.mjs --keep-nodes` 的区别：
 * - `--keep-nodes` 保留的是**生成工位**（图片生成节点），会随下次生成被复用/清理；
 * - 看板节点是纯输入节点，不能生成、不参与连线，只负责“让人在画布上看得到资产”。
 *
 * 看板不改变资产事实源：文件仍在 `05_assets/`，清单仍是 `asset-manifest.json`。
 * 删掉看板节点不会丢任何资产，重跑 `--push` 可原样恢复。
 */

const BOARD_PREFIX = "资产看板 · ";
const DEFAULT_ORIGIN_X = -1800;
// 创作层占 y=80/758 两行，生成区从 y=1022 起；看板必须落在两者之上，
// 否则会和 STORY/SCRIPT/BOARD 的文本节点叠在一起。
const DEFAULT_ORIGIN_Y = -1000;
const COLUMNS = 5;
const STEP_X = 380;
const STEP_Y = 300;

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help || !args.project || !fs.existsSync(project)) {
  console.log(`用法：node scripts/asset_board.mjs --project <项目目录> [模式] [选项]

零费用：只创建/移动只读「图片」节点，不调用任何生成接口。

  --push              把 asset-manifest.json 里存在的资产摆到画布看板区（默认模式）
  --status            只列出看板节点与文件状态，不改画布
  --clear             删除全部看板节点（只删标签以“资产看板 · ”开头的节点）
  --dry-run           只打印计划，不连接 Toonflow
  --workspace <目录>  Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>     画布名，默认读 project.json 的 toonflow.canvas
  --origin-x <N>      看板左上角 X，默认 ${DEFAULT_ORIGIN_X}（在参考图区左侧，不挡生成区）
  --origin-y <N>      看板左上角 Y，默认 ${DEFAULT_ORIGIN_Y}（在创作层 y=80 之上，避免叠字）
  --keep-stale        资产文件已不存在时保留旧节点（默认删除该节点）

看板只从 asset-manifest.json 取已登记资产：master 优先，其次是 sheet/grid/image。
没有登记过的图不会出现在看板上，避免把草稿当成已批准资产。`);
  process.exit(args.help ? 0 : 1);
}

const mode = args.clear ? "clear" : args.status ? "status" : "push";
const dryRun = Boolean(args["dry-run"]);
const keepStale = Boolean(args["keep-stale"]);
const originX = Number(args["origin-x"] ?? DEFAULT_ORIGIN_X);
const originY = Number(args["origin-y"] ?? DEFAULT_ORIGIN_Y);
if (!Number.isFinite(originX) || !Number.isFinite(originY)) {
  console.error("--origin-x / --origin-y 必须是数字。");
  process.exit(1);
}

const binding = canvasBindingOf(project);
const workspace = path.resolve(
  String(args.workspace || resolveWorkspacePath(project, binding.workspace)),
);
let canvasName;
try {
  canvasName = resolveCanvasName({ project, cliCanvas: args.canvas, workspace });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const manifestFile = path.join(project, "05_assets/asset-manifest.json");
const boardFile = path.join(project, "05_assets/asset-board.json");

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const manifest = readJson(manifestFile, null);
if (!manifest) {
  console.error(
    `找不到资产清单：${manifestFile}\n先跑 gen_assets.mjs 生成最少一张 master，清单才有内容。`,
  );
  process.exit(1);
}

/**
 * 每个资产按 slot 展开成看板卡片。
 * 只收真实存在的文件：清单里登记了但文件被删的条目直接跳过，避免看板显示破图。
 */
function boardEntries() {
  const entries = [];
  const push = (kind, id, name, slot, rel) => {
    const value = String(rel || "").trim();
    if (!value) return;
    entries.push({
      kind,
      id: String(id || "").trim(),
      name: String(name || id || "").trim(),
      slot,
      rel: value.replaceAll("\\", "/"),
      file: path.resolve(project, value),
    });
  };
  for (const item of manifest.characters || []) {
    push("character", item.id, item.name, "master", item.master);
    push("character", item.id, item.name, "sheet", item.sheet);
  }
  for (const item of manifest.locations || []) {
    push("location", item.id, item.name, "master", item.master);
    push("location", item.id, item.name, "image", item.image);
    push("location", item.id, item.name, "grid", item.grid);
  }
  for (const item of manifest.props || []) {
    push("prop", item.id, item.name, "master", item.master);
    push("prop", item.id, item.name, "sheet", item.sheet);
  }
  if (manifest.poster) {
    push("poster", "POSTER", "主视觉海报", "poster", manifest.poster);
  }
  return entries.sort(
    (left, right) =>
      left.kind.localeCompare(right.kind) ||
      left.id.localeCompare(right.id) ||
      left.slot.localeCompare(right.slot),
  );
}

function labelOf(entry) {
  return `${BOARD_PREFIX}${entry.id} · ${entry.slot}`;
}

function positionOf(index) {
  return {
    x: originX + (index % COLUMNS) * STEP_X,
    y: originY + Math.floor(index / COLUMNS) * STEP_Y,
  };
}

const all = boardEntries();
const present = all.filter((entry) => fs.existsSync(entry.file));
const missing = all.filter((entry) => !fs.existsSync(entry.file));

for (const entry of missing) {
  console.warn(`跳过（文件不存在）：${entry.id} ${entry.slot} → ${entry.rel}`);
}
if (present.length === 0) {
  console.error("资产清单里没有任何可用文件；先跑 gen_assets.mjs 生成 master。");
  process.exit(1);
}

if (dryRun) {
  console.log(`项目：${project}`);
  console.log(`画布：${canvasName}（dry-run 不连接 Toonflow）`);
  console.log(`看板卡片 ${present.length} 个，起点 (${originX}, ${originY})，每行 ${COLUMNS} 个：`);
  present.forEach((entry, index) => {
    const { x, y } = positionOf(index);
    console.log(`  ${labelOf(entry)}  (${x}, ${y})  ${entry.rel}`);
  });
  if (missing.length) console.log(`跳过 ${missing.length} 个文件缺失的条目。`);
  console.log("\ndry-run 完成：未创建、未移动、未删除任何节点。");
  process.exit(0);
}

const client = createCanvasClient({ project });
let target;
try {
  assertNoCanvasSplit({ canvas: canvasName, workspace, archived: binding.archived });
  target = await client.ensureProject(workspace);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const canvases = (await client.call("getCanvas", { include: ["canvases"], limit: 100 }, target))
  .canvases || [];
let canvasId = canvases.find((item) => item.name === canvasName)?.id;
if (!canvasId) {
  if (mode !== "push") {
    console.log(`画布 "${canvasName}" 不存在，没有看板可查。`);
    process.exit(0);
  }
  const created = await client.call("addCanvas", { name: canvasName }, target);
  canvasId = created.canvasId || created.id;
  console.log(`新建画布：${canvasId}`);
} else {
  await client.call("switchCanvas", { canvasId }, target);
}
const canvasTarget = { connectionId: target.connectionId, directory: workspace, canvasId };
ensureCanvasBinding({ project, canvas: canvasName, workspace });

// findCanvasNodes 不返回标签，从画布 JSON 补；与 sync_canvas 的处理保持一致。
function labelsFromDisk() {
  const file = path.join(workspace, `${canvasName}.json`);
  if (!fs.existsSync(file)) return new Map();
  try {
    const json = readJson(file, { nodes: [] });
    const map = new Map();
    for (const node of json.nodes || []) {
      const label = String(node?.data?.label || node?.label || "").trim();
      if (label) map.set(node.id, { label, type: node.type });
    }
    return map;
  } catch {
    return new Map();
  }
}

async function listNodes() {
  const disk = labelsFromDisk();
  const nodes = [];
  let cursor;
  for (let page = 0; page < 50; page += 1) {
    const result = await client.call(
      "findCanvasNodes",
      { limit: 100, ...(cursor ? { cursor } : {}) },
      canvasTarget,
    );
    nodes.push(...(result.nodes || []));
    if (!result.hasMore || !result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return nodes.map((node) => {
    const known = disk.get(node.id) || {};
    return {
      ...node,
      label: String(node.label || known.label || "").trim(),
      type: node.type || known.type,
    };
  });
}

const existing = await listNodes();
const boardNodes = existing.filter((node) => node.label.startsWith(BOARD_PREFIX));
const byLabel = new Map(existing.filter((node) => node.label).map((node) => [node.label, node]));

if (mode === "status") {
  console.log(`项目：${project}`);
  console.log(`画布：${canvasName}（${canvasId}）`);
  console.log(
    `清单登记 ${all.length} 个，文件存在 ${present.length} 个，看板节点 ${boardNodes.length} 个。`,
  );
  if (boardNodes.length === 0) {
    console.log("看板为空。运行 --push 创建。");
    process.exit(0);
  }
  const expected = new Set(present.map(labelOf));
  for (const label of expected) {
    console.log(`  ${byLabel.has(label) ? "[有]" : "[缺]"} ${label}`);
  }
  for (const node of boardNodes) {
    if (!expected.has(node.label)) console.log(`  [残留] ${node.label}`);
  }
  process.exit(0);
}

if (mode === "clear") {
  if (boardNodes.length === 0) {
    console.log("没有看板节点，无需清理。");
    process.exit(0);
  }
  console.log(`将删除 ${boardNodes.length} 个看板节点（资产文件不受影响）：`);
  for (const node of boardNodes) console.log(`  - ${node.label} (${node.id})`);
  for (let index = 0; index < boardNodes.length; index += 64) {
    await client.call(
      "deleteNodes",
      { nodeIds: boardNodes.slice(index, index + 64).map((node) => node.id) },
      canvasTarget,
    );
  }
  if (fs.existsSync(boardFile)) fs.rmSync(boardFile);
  console.log("看板已清空。");
  process.exit(0);
}

const nodeTypes = (await client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, canvasTarget))
  .availableNodeTypes || [];
const IMAGE_TYPE = nodeTypes.find((item) => item.label === "图片" || item.type.endsWith("图片"))
  ?.type;
if (!IMAGE_TYPE) {
  console.error("当前画布没有“图片”节点类型，无法创建看板节点。");
  process.exit(1);
}

const IMAGE_GEN_TYPE = nodeTypes.find(
  (item) => item.label === "图片生成" || item.type.endsWith("图片生成"),
)?.type;
// 看板必须是纯输入节点：图片生成节点会出现在“可生成”清单里，
// 容易被下一次批量误当成工位复用。宁可报错也不退化成生成节点。
if (IMAGE_GEN_TYPE && IMAGE_TYPE === IMAGE_GEN_TYPE) {
  console.error(
    `画布把「图片」和「图片生成」解析成了同一个类型（${IMAGE_TYPE}），无法保证看板只读。`,
  );
  process.exit(1);
}

/** node:setImage 的 path 相对工作区，项目里的资产必须先镜像进工作区。 */
function mirrorAsset(entry) {
  const parts = entry.rel.split("/");
  // 海报这类直接放在 05_assets/ 根下的资产没有子目录，退回用资产类型做目录，
  // 否则会拼出 05_assets/board/05_assets/xxx.png。
  const folder = parts.length > 2 ? parts[parts.length - 2] : entry.kind;
  const mirrorRel = ["05_assets/board", folder, path.basename(entry.rel)].join("/");
  const mirrorAbs = path.resolve(workspace, mirrorRel);
  ensureDir(path.dirname(mirrorAbs));
  if (path.resolve(entry.file) !== path.resolve(mirrorAbs)) {
    fs.copyFileSync(entry.file, mirrorAbs);
  }
  return mirrorRel;
}

function mimeOf(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  return "image/jpeg";
}

const records = [];
const moves = [];
let created = 0;
let updated = 0;

for (const [index, entry] of present.entries()) {
  const label = labelOf(entry);
  const position = positionOf(index);
  let nodeId = byLabel.get(label)?.id;
  if (!nodeId) {
    const result = await client.call("addNode", { type: IMAGE_TYPE, position, label }, canvasTarget);
    nodeId = result.node?.id;
    if (!nodeId) {
      console.error(`创建看板节点失败：${label}`);
      process.exit(1);
    }
    byLabel.set(label, { id: nodeId, label });
    created += 1;
  } else if (byLabel.get(label)?.type && byLabel.get(label).type !== IMAGE_TYPE) {
    console.error(
      `标签冲突：画布上已有同名节点 "${label}"，类型不是图片节点。先改名或删除。`,
    );
    process.exit(1);
  } else {
    moves.push({ nodeId, position });
    updated += 1;
  }
  const mirrorRel = mirrorAsset(entry);
  await client.call(
    "nodeTools",
    {
      nodeId,
      name: "node:setImage",
      args: { path: mirrorRel, mimeType: mimeOf(entry.file) },
    },
    canvasTarget,
  );
  records.push({
    label,
    id: entry.id,
    kind: entry.kind,
    slot: entry.slot,
    file: entry.rel,
    workspace_file: mirrorRel,
    node_id: nodeId,
    position,
  });
}

for (let index = 0; index < moves.length; index += 64) {
  await client.call("moveNodes", { moves: moves.slice(index, index + 64) }, canvasTarget);
}

// 文件已删除的资产：默认收掉对应看板节点，避免画布上留下破图。
const stale = boardNodes.filter((node) => !present.some((entry) => labelOf(entry) === node.label));
const staleToDelete = keepStale ? [] : stale;
if (staleToDelete.length) {
  for (let index = 0; index < staleToDelete.length; index += 64) {
    await client.call(
      "deleteNodes",
      { nodeIds: staleToDelete.slice(index, index + 64).map((node) => node.id) },
      canvasTarget,
    );
  }
}

const payload = {
  canvas: canvasName,
  canvas_id: canvasId,
  pushed_at: new Date().toISOString(),
  origin: { x: originX, y: originY },
  nodes: records,
  skipped_missing: missing.map((entry) => ({ id: entry.id, slot: entry.slot, file: entry.rel })),
  removed_stale: staleToDelete.map((node) => node.label),
};
ensureDir(path.dirname(boardFile));
fs.writeFileSync(boardFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

console.log(`画布：${canvasName}（${canvasId}）`);
console.log(
  `看板已同步：新建 ${created}、更新 ${updated}、清理残留 ${staleToDelete.length}、跳过缺失 ${missing.length}。`,
);
console.log(`记录：${path.relative(project, boardFile)}`);
