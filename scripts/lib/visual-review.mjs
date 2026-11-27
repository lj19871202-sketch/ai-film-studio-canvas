import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureDir, run } from "./ffmpeg.mjs";

export const REVIEW_LIMITS = Object.freeze({
  max_images_per_turn: 2,
  max_bytes_per_turn: 2 * 1024 * 1024,
  max_full_resolution_images_per_turn: 1,
  max_images_per_session: 2,
  max_bytes_per_session: 2 * 1024 * 1024,
});

export function imageFilesUnder(input) {
  const target = path.resolve(input);
  if (!fs.existsSync(target)) return [];
  if (fs.statSync(target).isFile()) {
    return /\.(jpe?g|png|webp)$/i.test(target) ? [target] : [];
  }
  const files = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...imageFilesUnder(full));
    else if (/\.(jpe?g|png|webp)$/i.test(entry.name)) files.push(full);
  }
  return files.sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function clearGenerated(outDir) {
  ensureDir(outDir);
  for (const name of fs.readdirSync(outDir)) {
    if (/^sheet-\d+\.jpg$/i.test(name) || name === "review-packet.json" || name === "index.md") {
      fs.rmSync(path.join(outDir, name), { force: true });
    }
  }
}

function normalizeCell(ffmpeg, source, target, width, height) {
  const scale = `scale=${width}:${height}:force_original_aspect_ratio=decrease`;
  const encode = (filter) => run(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      source,
      "-frames:v",
      "1",
      ...(filter ? ["-vf", filter] : []),
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "4",
      target,
    ],
    { allowFail: true },
  );
  encode(`${scale},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x111111,format=yuvj420p`);
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return;
  // ffmpeg 的 pad 在“缩放后尺寸刚好等于目标尺寸”时会报
  // “Padded dimensions cannot be smaller”；此时不需要留黑边，直接重跑缩放。
  fs.rmSync(target, { force: true });
  encode(`${scale},format=yuvj420p`);
  if (!fs.existsSync(target) || fs.statSync(target).size === 0) {
    throw new Error(`审查缩略图生成失败：${source}`);
  }
}

function blankCell(ffmpeg, target, width, height) {
  run(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=0x111111:s=${width}x${height}:d=1`,
      "-frames:v",
      "1",
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "4",
      target,
    ],
    { allowFail: true },
  );
  if (!fs.existsSync(target)) throw new Error("审查联系表空白格生成失败");
}

function buildSheet(ffmpeg, sheetDir, files, target, cellWidth, cellHeight) {
  ensureDir(sheetDir);
  const count = files.length;
  const columns = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(count))));
  const rows = Math.max(1, Math.ceil(count / columns));
  const blank = path.join(sheetDir, "blank.jpg");
  blankCell(ffmpeg, blank, cellWidth, cellHeight);
  for (let index = 0; index < columns * rows; index += 1) {
    const numbered = path.join(sheetDir, `${String(index + 1).padStart(3, "0")}.jpg`);
    if (index < files.length) {
      normalizeCell(ffmpeg, files[index], numbered, cellWidth, cellHeight);
    } else {
      fs.copyFileSync(blank, numbered);
    }
  }
  fs.rmSync(blank, { force: true });
  run(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-framerate",
      "1",
      "-i",
      "%03d.jpg",
      "-vf",
      `tile=${columns}x${rows}:padding=6:margin=6:color=0x111111,format=yuvj420p`,
      "-frames:v",
      "1",
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "4",
      target,
    ],
    { cwd: sheetDir, allowFail: true },
  );
  if (!fs.existsSync(target)) throw new Error(`审查联系表拼接失败：${target}`);
  return { columns, rows };
}

function batchesOf(sheets, maxSheets, maxBytes) {
  const batches = [];
  let current = [];
  let bytes = 0;
  for (const sheet of sheets) {
    const exceeds = current.length > 0 && (
      current.length >= maxSheets ||
      bytes + sheet.bytes > maxBytes
    );
    if (exceeds) {
      batches.push({
        batch: batches.length + 1,
        sheets: current.map((item) => item.file),
        total_bytes: bytes,
        shot_ids: current.flatMap((item) => item.shot_ids),
      });
      current = [];
      bytes = 0;
    }
    current.push(sheet);
    bytes += sheet.bytes;
  }
  if (current.length) {
    batches.push({
      batch: batches.length + 1,
      sheets: current.map((item) => item.file),
      total_bytes: bytes,
      shot_ids: current.flatMap((item) => item.shot_ids),
    });
  }
  return batches;
}

export function createReviewPacket({
  ffmpeg,
  project,
  items,
  outDir,
  title = "视觉审查",
  maxPerSheet = 9,
  maxSheetsPerBatch = 2,
  maxBytesPerBatch = REVIEW_LIMITS.max_bytes_per_turn,
  cellWidth = 360,
  cellHeight = 240,
}) {
  if (!Number.isInteger(maxPerSheet) || maxPerSheet < 1 || maxPerSheet > 16) {
    throw new Error("maxPerSheet 必须是 1–16 的整数");
  }
  if (!Number.isInteger(maxSheetsPerBatch) || maxSheetsPerBatch < 1) {
    throw new Error("maxSheetsPerBatch 必须 ≥1");
  }
  if (!Number.isFinite(maxBytesPerBatch) || maxBytesPerBatch < 1024) {
    throw new Error("maxBytesPerBatch 必须是 ≥1024 的字节数");
  }

  const seen = new Set();
  const sources = [];
  for (const raw of items) {
    if (!raw?.file) continue;
    const file = path.resolve(project, raw.file);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    if (seen.has(file)) continue;
    seen.add(file);
    sources.push({ ...raw, file });
  }
  if (!sources.length) throw new Error("没有可审查的图片");

  clearGenerated(outDir);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-review-"));
  const sheets = [];
  try {
    for (let start = 0; start < sources.length; start += maxPerSheet) {
      const chunk = sources.slice(start, start + maxPerSheet);
      const sheetNumber = sheets.length + 1;
      const target = path.join(outDir, `sheet-${String(sheetNumber).padStart(2, "0")}.jpg`);
      const layout = buildSheet(
        ffmpeg,
        path.join(tempDir, `sheet-${String(sheetNumber).padStart(2, "0")}`),
        chunk.map((item) => item.file),
        target,
        cellWidth,
        cellHeight,
      );
      sheets.push({
        file: path.relative(project, target).split(path.sep).join("/"),
        columns: layout.columns,
        rows: layout.rows,
        bytes: fs.statSync(target).size,
        sha256: sha256File(target),
        items: chunk.map((item, index) => ({
          cell: index + 1,
          shot_id: item.shot_id || null,
          label: item.label || null,
          source: path.relative(project, item.file).split(path.sep).join("/"),
        })),
        shot_ids: chunk.map((item) => item.shot_id).filter(Boolean),
      });
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const batches = batchesOf(sheets, maxSheetsPerBatch, maxBytesPerBatch);
  const packet = {
    version: 1,
    generated_at: new Date().toISOString(),
    title,
    project,
    source_images: sources.length,
    contract: {
      ...REVIEW_LIMITS,
      agent_input: "只打开本清单列出的联系表；原图默认不进 Codex 上下文",
      duplicate_policy: "同一路径或同一 sha256 在当前会话只打开一次",
      high_resolution_policy: "只对失败镜头按需打开高清原图，每轮最多 1 张并记录原因",
      session_policy: "生成阶段零图片；每个验收会话累计最多 2 张/2MB，达到上限后记录结论并换会话",
    },
    limits: {
      max_per_sheet: maxPerSheet,
      max_sheets_per_batch: maxSheetsPerBatch,
      max_bytes_per_batch: maxBytesPerBatch,
    },
    totals: {
      sheets: sheets.length,
      batches: batches.length,
      sheet_bytes: sheets.reduce((sum, item) => sum + item.bytes, 0),
    },
    batches,
    sheets,
  };
  fs.writeFileSync(
    path.join(outDir, "review-packet.json"),
    `${JSON.stringify(packet, null, 2)}\n`,
    "utf8",
  );

  const lines = [
    `# ${title} · Codex 轻量审查包`,
    "",
    "**默认只打开本页列出的联系表，不要打开 `shots/`、`extra/`、`cuts/` 下的原图。**",
    "原图留在磁盘供返工与高清复核，不进入 Codex 会话历史。",
    "",
    `- 源图：${sources.length} 张`,
    `- 联系表：${sheets.length} 张，共 ${(packet.totals.sheet_bytes / 1024 / 1024).toFixed(2)} MB`,
    `- 单轮上限：${REVIEW_LIMITS.max_images_per_turn} 张 / ${(REVIEW_LIMITS.max_bytes_per_turn / 1024 / 1024).toFixed(0)} MB`,
    `- 单会话累计：${REVIEW_LIMITS.max_images_per_session} 张 / ${(REVIEW_LIMITS.max_bytes_per_session / 1024 / 1024).toFixed(0)} MB，超额换会话`,
    `- 高清例外：仅失败镜头，每轮最多 ${REVIEW_LIMITS.max_full_resolution_images_per_turn} 张，必须记录原因`,
    "- 去重：同一路径或同一 sha256 在当前会话只打开一次",
    "",
    "## 批次",
    "",
    "| 批次 | 联系表 | 结果 | 字节 | 镜头 |",
    "| --- | --- | --- | --- | --- |",
    ...batches.map(
      (batch) =>
        `| ${batch.batch} | ${batch.sheets.map((item) => `\`${path.basename(item)}\``).join("、")} | 待审 | ${(batch.total_bytes / 1024).toFixed(0)} KB | ${batch.shot_ids.join("、") || "见联系表"} |`,
    ),
    "",
    "## 联系表",
    "",
    "| # | 文件 | 格数 | 镜头与源图 |",
    "| --- | --- | --- | --- |",
    ...sheets.map(
      (sheet) =>
        `| ${path.basename(sheet.file)} | [${path.basename(sheet.file)}](${path.basename(sheet.file)}) | ${sheet.items.length} | ${sheet.items.map((item) => `${item.cell}. ${item.shot_id || path.basename(item.source)}`).join("；")} |`,
    ),
    "",
    "## 审查顺序",
    "",
    "1. 按批次打开联系表，先查身份、服装、道具、场景、光向与构图漂移。",
    "2. 只在发现异常时打开对应镜头高清帧；同一异常不要重复打开同一张图。",
    "3. 把结论写入 QC / MUST-HIT / 内容验收记录；视觉结论不靠聊天记忆交接。",
    "4. 系列或长片每完成一集或一个阶段，开新会话再从本清单继续。",
    "",
  ];
  fs.writeFileSync(path.join(outDir, "index.md"), lines.join("\n"), "utf8");
  return packet;
}
