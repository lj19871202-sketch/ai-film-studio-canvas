#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/normalize_assets.mjs --project <项目目录> [选项]

把 asset-manifest.json 统一成稳定 ID（C01/L01/P01），合并旧的中文名条目。
只读本地文件，不调用 Toonflow，不产生费用。

  --dry-run   只打印会怎么改，不写文件`);
  process.exit(0);
}
const project = path.resolve(String(args.project || ""));
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/normalize_assets.mjs --project <项目目录>

把 asset-manifest.json 统一成稳定 ID（C01/L01/P01），合并旧的中文名条目。
只读本地文件，不调用 Toonflow，不产生费用。

  --dry-run   只打印会怎么改，不写文件`);
  process.exit(1);
}

const manifestFile = path.join(project, "05_assets/asset-manifest.json");
const bibleFile = path.join(project, "03_direction/visual-bible.json");
if (!fs.existsSync(manifestFile)) {
  console.error(`找不到资产清单：${manifestFile}`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const manifest = readJson(manifestFile, {});
const bible = readJson(bibleFile, {});

const identity = (item, keys) => {
  for (const key of keys) {
    const value = String(item?.[key] || "").trim();
    if (value) return value;
  }
  return String(item?.name || "").trim();
};

const groups = [
  { key: "characters", keys: ["character_id", "id"] },
  { key: "locations", keys: ["location_id", "id"] },
  { key: "props", keys: ["prop_id", "id"] },
];

const changes = [];
for (const { key, keys } of groups) {
  const list = Array.isArray(manifest[key]) ? manifest[key] : [];
  const byName = new Map();
  for (const entry of list) {
    const names = [entry.id, entry.name, ...(entry.aliases || [])].filter(Boolean);
    for (const name of names) {
      if (!byName.has(name)) byName.set(name, entry);
    }
  }
  const facts = new Map();
  for (const item of bible[key] || []) {
    const id = identity(item, keys);
    if (id) facts.set(id, item);
    if (item?.name) facts.set(item.name, item);
  }

  const merged = [];
  const seen = new Set();
  for (const entry of list) {
    const fact = facts.get(entry.id) || facts.get(entry.name);
    const id = identity(fact, keys) || entry.id || entry.name;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const aliases = new Set([...(entry.aliases || [])]);
    for (const name of [entry.name, entry.id, fact?.name]) {
      if (name && name !== id) aliases.add(name);
    }
    for (const [name, owner] of byName) {
      if (owner !== entry) continue;
      if (name !== id) aliases.add(name);
    }
    const masterFile =
      key === "characters"
        ? `05_assets/characters/${id}_master_v01.png`
        : key === "props"
          ? `05_assets/props/${id}_master_v01.png`
          : `05_assets/locations/${id}_master_v01.png`;
    const sheetFile =
      key === "characters"
        ? `05_assets/characters/${id}_sheet_v01.png`
        : key === "props"
          ? `05_assets/props/${id}_sheet_v01.png`
          : null;
    const imageFile = key === "locations" ? `05_assets/locations/${id}_v01.png` : null;
    const master = fs.existsSync(path.join(project, masterFile))
      ? masterFile
      : entry.master || null;
    const sheet = sheetFile && fs.existsSync(path.join(project, sheetFile))
      ? sheetFile
      : entry.sheet || null;
    const image = imageFile && fs.existsSync(path.join(project, imageFile))
      ? imageFile
      : entry.image || null;
    const next = {
      ...entry,
      id,
      name: fact?.name || entry.name || id,
      ...(aliases.size ? { aliases: [...aliases] } : {}),
      ...(master ? { master } : {}),
      ...(sheet ? { sheet } : {}),
      ...(image ? { image } : {}),
    };
    if (entry.id !== id) changes.push(`${key}: ${entry.id} → ${id}`);
    if (entry.master && master && entry.master !== master) {
      changes.push(`${key} ${id}: master ${entry.master} → ${master}`);
    }
    if (entry.sheet && sheet && entry.sheet !== sheet) {
      changes.push(`${key} ${id}: sheet ${entry.sheet} → ${sheet}`);
    }
    if (entry.image && image && entry.image !== image) {
      changes.push(`${key} ${id}: image ${entry.image} → ${image}`);
    }
    merged.push(next);
  }
  manifest[key] = merged;
}

console.log(`清单：characters ${manifest.characters.length} / locations ${manifest.locations.length} / props ${manifest.props.length}`);
if (changes.length) {
  console.log("变更：");
  for (const line of changes) console.log(`  - ${line}`);
} else {
  console.log("无需变更。");
}

if (!args["dry-run"] && changes.length) {
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`已写回：${manifestFile}`);
}
