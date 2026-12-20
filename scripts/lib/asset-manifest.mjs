import fs from "node:fs";
import path from "node:path";
import { digest } from "./canvas-runtime.mjs";
import { assertInside } from "./ffmpeg.mjs";

export function archiveAssetVersion(project, assets) {
  const root = path.join(project, "05_assets/versions");
  const index = [];
  for (const item of assets) {
    if (!item.sha256 || !/^05_assets\//.test(item.file)) continue;
    const source = path.resolve(project, item.file);
    assertInside(project, source);
    const relative = `05_assets/versions/media/${item.sha256}${path.extname(source).toLowerCase()}`;
    const target = path.join(project, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target)) fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    if (digest(fs.readFileSync(target)) !== item.sha256) throw new Error(`资产版本校验失败：${item.file}`);
    index.push({ ...item, archived: relative });
  }
  if (!index.length) return null;
  const version = digest(index);
  const file = path.join(root, `${version}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(index, null, 2), { flag: "wx" });
  if (digest(readJson(file, null)) !== version) throw new Error("资产版本索引与审批内容不一致。");
  return version;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

/**
 * 把已生成并存在的资产写回 asset-manifest.json，保留人工已有条目。
 * 与 gen_assets.mjs 的清单合并规则保持一致；Computer Use 回填也调用这里。
 */
export function syncAssetManifest({ project, tasks, quiet = false }) {
  const manifestFile = path.join(project, "05_assets/asset-manifest.json");
  const manifest = readJson(manifestFile, { characters: [], locations: [], props: [] });
  for (const key of ["characters", "locations", "props"]) {
    if (!Array.isArray(manifest[key])) manifest[key] = [];
  }
  const matches = (item, id, aliases) =>
    [item?.id, item?.name, item?.character_id, item?.location_id, item?.prop_id]
      .filter(Boolean)
      .some((value) => value === id || aliases.includes(value));
  const upsert = (list, id, aliases, patch) => {
    const index = list.findIndex((item) => matches(item, id, aliases));
    if (index >= 0) {
      const current = list[index];
      const merged = [...new Set([...(current.aliases || []), current.name, ...aliases])].filter(
        (value) => value && value !== id,
      );
      list[index] = { ...current, id, ...patch, ...(merged.length ? { aliases: merged } : {}) };
      const names = new Set([id, ...aliases, current.name].filter(Boolean));
      const duplicates = list
        .map((item, i) => ({ item, i }))
        .filter(({ item, i }) => i !== index && item?.name && names.has(item.name))
        .map(({ i }) => i)
        .sort((a, b) => b - a);
      for (const i of duplicates) list.splice(i, 1);
    } else {
      list.push({ id, ...(aliases.length ? { aliases } : {}), ...patch });
    }
  };
  for (const task of tasks) {
    if (!task.file || !fs.existsSync(path.resolve(project, task.file))) continue;
    if (task.asset_type === "character") {
      upsert(manifest.characters, task.id, task.aliases || [], {
        name: task.name,
        sheet: task.file,
        ...(task.board ? { board: task.board } : {}),
        ...(fs.existsSync(path.resolve(project, `05_assets/characters/${task.id}_master_v01.png`))
          ? { master: `05_assets/characters/${task.id}_master_v01.png` }
          : {}),
      });
    } else if (task.asset_type === "prop") {
      upsert(manifest.props, task.id, task.aliases || [], {
        name: task.name,
        sheet: task.file,
        ...(fs.existsSync(path.resolve(project, `05_assets/props/${task.id}_master_v01.png`))
          ? { master: `05_assets/props/${task.id}_master_v01.png` }
          : {}),
      });
    } else if (task.asset_type === "master" && task.subject_type === "character") {
      upsert(manifest.characters, task.id, [], { name: task.name, master: task.file });
    } else if (task.asset_type === "master" && task.subject_type === "prop") {
      upsert(manifest.props, task.id, [], { name: task.name, master: task.file });
    } else if (task.asset_type === "master" && task.subject_type === "location") {
      upsert(manifest.locations, task.id, [], { name: task.name, master: task.file });
    } else if (task.asset_type === "sceneGrid") {
      for (const master of task.masters || []) {
        const cell = (task.cropped_cells || []).find((item) => item.id === master.id);
        const masterFile = `05_assets/locations/${master.id}_master_v01.png`;
        upsert(manifest.locations, master.id, [], {
          name: master.name,
          grid: task.file,
          cells: task.cells,
          ...(cell ? { image: cell.file } : {}),
          ...(fs.existsSync(path.resolve(project, masterFile)) ? { master: masterFile } : {}),
        });
      }
    } else if (task.asset_type === "poster") {
      manifest.poster = task.file;
    }
  }
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  if (!quiet) console.log(`资产清单已更新：${path.relative(project, manifestFile)}`);
}
