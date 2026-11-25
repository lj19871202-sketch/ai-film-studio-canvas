#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { canvasBindingOf, resolveWorkspacePath } from "./lib/canvas-binding.mjs";
import { parseArgs } from "./lib/ffmpeg.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help && !args.project) {
  console.log(`用法：node scripts/audit_canvases.mjs --project <项目目录> [--workspace <目录>]

只读扫描 Toonflow 工作区全部画布，检查同一故事的节点是否分散在多张画布。
不建节点、不切画布、不发起生成。`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/audit_canvases.mjs --project <项目目录> [--workspace <目录>]

只读扫描 Toonflow 工作区全部画布，检查同一故事的节点是否分散在多张画布。
不建节点、不切画布、不发起生成。`);
  process.exit(1);
}

const binding = canvasBindingOf(project);
const workspace = path.resolve(
  String(args.workspace || resolveWorkspacePath(project, binding.workspace)),
);
const expected = binding.canvas || "ai-film-studio-canvas";

if (!fs.existsSync(workspace)) {
  console.error(`工作区不存在：${workspace}`);
  process.exit(1);
}

const canvasFiles = fs
  .readdirSync(workspace)
  .filter((name) => name.toLowerCase().endsWith(".json"))
  .sort();

const rows = [];
for (const file of canvasFiles) {
  const full = path.join(workspace, file);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(full, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    rows.push({ file, error: error.message });
    continue;
  }
  if (!Array.isArray(data.nodes)) {
    // 项目清单、素材索引等 JSON 不是画布，跳过。
    continue;
  }
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const labels = nodes.map((node) => node?.data?.label).filter(Boolean);
  const shots = new Set();
  const assets = new Set();
  for (const node of nodes) {
    const label = String(node?.data?.label || "");
    if (!label) continue;
    // 资产看板是只读陈列节点（asset_board.mjs 创建），不是镜头产物；
    // 它按资产 ID 命名，计入 assets 会让人误以为画布上发生过资产生成。
    if (label.startsWith("资产看板 · ")) continue;
    // 只统计真正承载生成的节点；“参考 · S001”“S001 · 首帧”是输入源，不是镜头产物。
    const type = String(node?.type || "");
    const isGeneration =
      /imageGenerationNode|videoGenerationNode/i.test(type) ||
      /首帧生成|·\s*视频$/.test(label);
    if (isGeneration) {
      const shot = label.match(/\bS\d{3}\b/);
      if (shot) shots.add(shot[0]);
    }
    const asset = label.match(/(?:资产|定妆|参考)\s*·\s*([CP][A-Z0-9_]+)/);
    if (asset) assets.add(asset[1]);
  }
  const boardNodes = nodes.filter((node) =>
    String(node?.data?.label || "").startsWith("资产看板 · "),
  ).length;
  rows.push({
    file,
    canvas: file.replace(/\.json$/i, ""),
    nodes: nodes.length,
    edges: Array.isArray(data.edges) ? data.edges.length : 0,
    shots: [...shots].sort(),
    assets: [...assets].sort(),
    board: boardNodes,
    // 看板节点天然带 outputs（它就是一张已存在的图），但那是陈列不是生成；
    // 计入“有输出”会让人误判生成进度。
    generated: nodes.filter(
      (node) =>
        !String(node?.data?.label || "").startsWith("资产看板 · ") &&
        node?.data?.outputs &&
        Object.keys(node.data.outputs).length,
    ).length,
  });
}

const contentRows = rows.filter((row) => row.nodes > 0);
console.log(`项目：${project}`);
console.log(`期望画布：${expected}${binding.canvas ? "（项目已绑定）" : "（未绑定，使用默认值）"}`);
console.log(`工作区：${workspace}`);
if (binding.archived.length) {
  console.log(`已归档画布：${binding.archived.join(", ")}`);
}
console.log("");
for (const row of rows) {
  if (row.error) {
    console.log(`${row.file}  读取失败：${row.error}`);
    continue;
  }
  console.log(
    `${row.canvas === expected ? "[绑定]" : "[其他]"} ${row.canvas}: ${row.nodes} 节点 / ${row.edges} 边 / ${row.generated} 有输出`,
  );
  if (row.shots.length) console.log(`  镜头：${row.shots.join(", ")}`);
  if (row.assets.length) console.log(`  资产：${row.assets.join(", ")}`);
  if (row.board) console.log(`  资产看板：${row.board} 个只读陈列节点（不计入镜头判定）`);
}
if (contentRows.length === 0) {
  console.log("结果：通过，工作区还没有任何画布内容；首次生成会创建绑定画布。");
  process.exit(0);
}

const archived = new Set(binding.archived);
const crossCanvas = new Set();
for (const row of contentRows) {
  if (row.canvas !== expected && archived.has(row.canvas)) continue;
  for (const shot of row.shots) {
    const owners = contentRows.filter(
      (item) =>
        item.shots.includes(shot) && (item.canvas === expected || !archived.has(item.canvas)),
    );
    if (owners.length > 1) {
      crossCanvas.add(`${shot}：${owners.map((item) => item.canvas).join(", ")}`);
    }
  }
}

const otherWithContent = contentRows.filter(
  (row) => row.canvas !== expected && !archived.has(row.canvas),
);
const missingExpected = !contentRows.some((row) => row.canvas === expected);
console.log("");
if (crossCanvas.size > 0) {
  console.log("结果：同一镜头出现在多张画布。");
  for (const item of crossCanvas) console.log(`  - ${item}`);
  console.log("这些重复镜头的生成结果可能不一致，必须先确认保留哪一张画布。");
  process.exit(2);
}

if (otherWithContent.length > 0 || missingExpected) {
  console.log("结果：发现画布分散。");
  if (missingExpected) console.log(`  - 绑定画布 "${expected}" 不存在或为空。`);
  for (const row of otherWithContent) {
    console.log(`  - 另有内容的画布：${row.canvas}（${row.nodes} 节点）`);
  }
  console.log("处置：把 project.json 的 toonflow.canvas 指向内容完整的画布，");
  console.log("或先把分散节点合并到绑定画布；完成前不要继续生成。");
  process.exit(2);
}

console.log("结果：通过，同一故事的节点都在绑定画布内。");
