import fs from "node:fs";
import path from "node:path";
import { ensureDir, findFfmpeg, run } from "./ffmpeg.mjs";

/**
 * 把场景宫格裁成独立参考图。MCP 生成和 Computer Use 回填共用同一规则。
 */
export function cropSceneGrid({ project, gridFile, locations, cols, rows }) {
  const ffmpeg = findFfmpeg();
  const outDir = path.join(project, "05_assets/locations");
  ensureDir(outDir);
  const cells = [];
  if (locations.length === 1) {
    const out = path.join(outDir, `${locations[0].id}_v01.png`);
    fs.copyFileSync(gridFile, out);
    return [{ id: locations[0].id, name: locations[0].name, file: "05_assets/locations/" + locations[0].id + "_v01.png" }];
  }
  for (const [index, location] of locations.entries()) {
    if (index >= cols * rows) break;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const out = path.join(outDir, `${location.id}_v01.png`);
    const cellW = `iw/${cols}`;
    const cellH = `ih/${rows}`;
    run(ffmpeg, [
      "-y",
      "-i",
      gridFile,
      "-vf",
      `crop=${cellW}:${cellH}:${col}*${cellW}:${row}*${cellH}`,
      "-frames:v",
      "1",
      out,
    ]);
    cells.push({ id: location.id, name: location.name, file: `05_assets/locations/${location.id}_v01.png` });
  }
  return cells;
}
