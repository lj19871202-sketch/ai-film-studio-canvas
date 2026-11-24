#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { REFERENCE_USES, resolveFrameReferences } from "./lib/frame-references.mjs";
import { hashShotReferences, referenceSignature } from "./lib/shot-quality.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help && !args.project) {
  console.log(`用法：node scripts/audit_references.mjs --project <项目目录> [选项]

只读审计：逐镜解析会连接哪些角色/道具/场景参考，标出缺失与不推荐的参考板排版图/整张宫格。
不调用 Toonflow，不产生费用。路线 C 实拍混剪直接跳过。

  --max-refs <N>   与 toonflow_bridge 保持一致，默认 8
  --json           输出 JSON`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/audit_references.mjs --project <项目目录>

 只读审计：逐镜解析会连接哪些角色/道具/场景参考，标出缺失与不推荐的参考板排版图/整张宫格。
不调用 Toonflow，不产生费用。

  --max-refs <N>   与 toonflow_bridge 保持一致，默认 8
  --json           输出 JSON`);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

const board = readJson(path.join(project, "04_storyboard/storyboard.json"), null);
if (!board) {
  console.error(`找不到分镜：${path.join(project, "04_storyboard/storyboard.json")}`);
  process.exit(1);
}
const config = readJson(path.join(project, "00_producer/project.json"), {});
// 路线 C 是实拍混剪：画面来自用户素材，角色/场景参考图不参与生成，
// 强行审计只会把“实拍没有资产板”误报成缺参考。
if (String(config.channels?.route || "").trim().toUpperCase() === "C") {
  console.log("路线 C 是实拍混剪，参考图审计不适用；请检查每镜 source/video 素材是否齐全。");
  process.exit(0);
}
const bible = readJson(path.join(project, "03_direction/visual-bible.json"), {});
const manifest = readJson(path.join(project, "05_assets/asset-manifest.json"), {
  characters: [],
  locations: [],
  props: [],
});
const maxRefs = Number(args["max-refs"] ?? 8);
const shots = Array.isArray(board) ? board : board.shots || [];

let problems = 0;
const rows = [];
for (const [index, shot] of shots.entries()) {
  const shotId = shot.shot_id || `S${String(index + 1).padStart(3, "0")}`;
  const resolved = resolveFrameReferences({
    project,
    shot,
    assetManifest: manifest,
    bible,
    maxRefs,
  });
  const refs = resolved.references;
  const issues = [];

  if (Array.isArray(shot.references)) {
    const seen = new Set();
    for (const item of shot.references) {
      const raw = typeof item === "string" ? { id: item } : item || {};
      const id = String(raw.id || "").trim();
      if (!id) {
        issues.push("references 里有空 id");
        continue;
      }
      if (seen.has(id)) issues.push(`references 重复绑定 ${id}`);
      seen.add(id);
      const kind = String(raw.kind || "").trim();
      if (kind && !["character", "prop", "location"].includes(kind)) {
        issues.push(`references ${id} 的 kind "${kind}" 无效`);
      }
      const use = String(raw.use || "").trim();
      if (use && !REFERENCE_USES[use]) {
        issues.push(
          `references ${id} 的 use "${use}" 无效，只能是 ${Object.keys(REFERENCE_USES).join(" / ")}`,
        );
      }
    }
    for (const miss of resolved.unbound || []) {
      const declared = shot.references.some(
        (item) => String(typeof item === "string" ? item : item?.id || "").trim() === miss.id,
      );
      if (!declared) {
        issues.push(`${miss.kind} ${miss.id} 在分镜里出现，但没有绑定参考图`);
      }
    }
    for (const miss of resolved.missing || []) {
      issues.push(
        miss.kind === "unknown"
          ? `绑定的 ${miss.id} 找不到对应资产，也判断不出类型`
          : `${miss.kind} ${miss.id} 已绑定，但找不到对应资产文件`,
      );
    }
  }

  if (!resolved.bound) {
    for (const id of shot.characters || []) {
      if (!refs.some((item) => item.kind === "character" && item.id === id)) {
        issues.push(`缺角色参考 ${id}`);
      }
    }
    for (const id of shot.props || []) {
      if (!refs.some((item) => item.kind === "prop" && item.id === id)) {
        issues.push(`缺道具参考 ${id}`);
      }
    }
    if (
      shot.scene_id &&
      !refs.some((item) => item.kind === "location" && item.id === shot.scene_id)
    ) {
      issues.push(`缺场景参考 ${shot.scene_id}`);
    }
  }
  for (const ref of refs) {
    if (/_sheet_v\d+\.png$/i.test(ref.rel)) {
      issues.push(`${ref.kind} ${ref.id} 用了角色参考板排版图（建议 master）`);
    }
    if (/scene-grid_/i.test(ref.rel)) {
      issues.push(`场景 ${ref.id} 用了整张宫格（应裁单格）`);
    }
  }
  if (resolved.total > refs.length) {
    issues.push(`参考 ${resolved.total} 张超过上限 ${maxRefs}`);
  }
  if (issues.length) problems += 1;
  rows.push({
    shot_id: shotId,
    shot_hash: hashShotReferences(shot),
    resolved_signature: referenceSignature(project, shot),
    bound: Boolean(resolved.bound),
    references: refs.map((item) => `${item.id}:${item.kind}:${path.basename(item.rel)}`),
    issues,
  });
}

const reportFile = path.join(project, "08_records/reference-audit.json");
fs.mkdirSync(path.dirname(reportFile), { recursive: true });
fs.writeFileSync(reportFile, `${JSON.stringify({ generated_at: new Date().toISOString(), total: rows.length, problems, shots: rows }, null, 2)}\n`, "utf8");

if (args.json) {
  console.log(JSON.stringify({ total: rows.length, problems, rows }, null, 2));
} else {
  console.log(`镜头 ${rows.length} 个，有参考问题 ${problems} 个。`);
  for (const row of rows) {
    const mark = row.issues.length ? "✗" : "✓";
    console.log(
      `${mark} ${row.shot_id}${row.bound ? " [绑定]" : ""}：${row.references.length ? row.references.join("、") : "无参考"}`,
    );
    for (const issue of row.issues) console.log(`    - ${issue}`);
  }
}
process.exit(problems > 0 ? 2 : 0);
