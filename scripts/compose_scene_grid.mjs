#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, findFfmpeg, parseArgs, run } from "./lib/ffmpeg.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help && !args.project) {
  console.log(`用法：node scripts/compose_scene_grid.mjs --project <项目目录> [选项]

用已验收的场景 master 确定性拼成 2x2 场景参考板，并裁成 L01_v01.png 等单格。
不调用 Toonflow、不生成新画面、不产生费用。

  --per-grid <N>  每组场景数，默认 4（2x2）
  --cell <像素>   单格边长，默认 1024
  --dry-run       只打印计划，不写文件`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/compose_scene_grid.mjs --project <项目目录>

用已验收的场景 master 确定性拼成 2x2 场景参考板，并裁成 L01_v01.png 等单格。
不调用 Toonflow、不生成新画面、不产生费用。

  --per-grid <N>  每组场景数，默认 4（2x2）
  --cell <像素>   单格边长，默认 1024
  --dry-run       只打印计划，不写文件`);
  process.exit(1);
}

const perGrid = Number(args["per-grid"] ?? 4);
const cell = Number(args.cell ?? 1024);
if (!Number.isInteger(perGrid) || perGrid < 1 || perGrid > 4) {
  console.error("--per-grid 目前只支持 1–4（2x2 最多 4 格）。");
  process.exit(1);
}
if (!Number.isInteger(cell) || cell < 256) {
  console.error("--cell 必须是 ≥256 的整数。");
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function identityOf(item) {
  return String(item?.location_id || item?.id || item?.name || "").trim();
}

const bible = readJson(path.join(project, "03_direction/visual-bible.json"), {});
const manifestFile = path.join(project, "05_assets/asset-manifest.json");
const manifest = readJson(manifestFile, { characters: [], locations: [], props: [] });
if (!Array.isArray(manifest.locations)) manifest.locations = [];

const locations = (bible.locations || []).map((item) => ({
  id: identityOf(item),
  name: String(item?.name || identityOf(item)),
}));
if (!locations.length) {
  console.error("visual-bible.json 没有 locations。");
  process.exit(1);
}

const groups = [];
for (let index = 0; index < locations.length; index += perGrid) {
  groups.push(locations.slice(index, index + perGrid));
}

if (args["dry-run"]) {
  for (const [index, group] of groups.entries()) {
    console.log(
      `第 ${index + 1} 组（2x2）：${group.map((item) => item.id).join("、")}`,
    );
  }
  process.exit(0);
}

const ffmpeg = findFfmpeg();
const outDir = path.join(project, "05_assets/locations");
ensureDir(outDir);
const multiple = groups.length > 1;

function composeGroup(group, groupIndex) {
  const inputArgs = [];
  const filters = [];
  const labels = [];
  for (let index = 0; index < 4; index += 1) {
    const location = group[index];
    if (location) {
      const master = path.join(outDir, `${location.id}_master_v01.png`);
      if (!fs.existsSync(master)) {
        throw new Error(`缺少场景 master：${master}`);
      }
      inputArgs.push("-i", master);
    } else {
      inputArgs.push(
        "-f",
        "lavfi",
        "-i",
        `color=c=0xD8D8D8:s=${cell}x${cell}:r=1`,
      );
    }
    const label = `v${index}`;
    labels.push(`[${label}]`);
    filters.push(
      location
        ? `[${index}:v]scale=${cell}:${cell}:force_original_aspect_ratio=increase,crop=${cell}:${cell},setsar=1[${label}]`
        : `[${index}:v]format=rgb24,setsar=1[${label}]`,
    );
  }
  filters.push(`${labels[0]}${labels[1]}hstack=inputs=2[top]`);
  filters.push(`${labels[2]}${labels[3]}hstack=inputs=2[bottom]`);
  filters.push("[top][bottom]vstack=inputs=2[out]");

  const suffix = multiple ? `_${String(groupIndex + 1).padStart(2, "0")}` : "";
  const gridName = `scene-grid_2x2${suffix}_v01.png`;
  const gridAbs = path.join(outDir, gridName);
  run(ffmpeg, [
    "-y",
    ...inputArgs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[out]",
    "-frames:v",
    "1",
    "-update",
    "1",
    gridAbs,
  ]);
  console.log(`拼版：${gridName}`);

  for (const [index, location] of group.entries()) {
    const x = (index % 2) * cell;
    const y = Math.floor(index / 2) * cell;
    const cellName = `${location.id}_v01.png`;
    const cellAbs = path.join(outDir, cellName);
    run(ffmpeg, [
      "-y",
      "-i",
      gridAbs,
      "-vf",
      `crop=${cell}:${cell}:${x}:${y}`,
      "-frames:v",
      "1",
      "-update",
      "1",
      cellAbs,
    ]);
    const entry = manifest.locations.find((item) => item.id === location.id);
    if (entry) {
      entry.master = `05_assets/locations/${location.id}_master_v01.png`;
      entry.image = `05_assets/locations/${cellName}`;
      entry.grid = `05_assets/locations/${gridName}`;
      entry.cells = 4;
    } else {
      manifest.locations.push({
        id: location.id,
        name: location.name,
        master: `05_assets/locations/${location.id}_master_v01.png`,
        image: `05_assets/locations/${cellName}`,
        grid: `05_assets/locations/${gridName}`,
        cells: 4,
      });
    }
    console.log(`  单格：${cellName}`);
  }
}

for (const [index, group] of groups.entries()) composeGroup(group, index);
fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`资产清单已更新：${path.relative(project, manifestFile)}`);
