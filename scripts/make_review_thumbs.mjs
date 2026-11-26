#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, findFfmpeg, parseArgs, run } from "./lib/ffmpeg.mjs";
import { imageFilesUnder } from "./lib/visual-review.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || !args.input) {
  console.log(`用法：node scripts/make_review_thumbs.mjs --project <项目> --input <文件或目录> [选项]

  --out <相对路径>   输出目录，默认 05_assets/review/thumbs
  --size <像素>      长边上限，默认 512
  --quality <1-31>   JPEG 质量，默认 4

生成个体缩略图，供 review_media 登记后查看；原图仍留在磁盘。
每轮最多看 2 张 / 2 MB，超出必须换验收会话。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const input = path.resolve(project, String(args.input));
const outDir = path.resolve(project, String(args.out || "05_assets/review/thumbs"));
const size = Math.max(128, Math.min(1024, Number(args.size || 512)));
const quality = Math.max(1, Math.min(31, Number(args.quality || 4)));
const sources = imageFilesUnder(input);
if (!sources.length) {
  console.error(`没有可生成缩略图的图片：${input}`);
  process.exit(1);
}

const ffmpeg = findFfmpeg();
ensureDir(outDir);
const files = [];
for (const [index, source] of sources.entries()) {
  const stem = path.basename(source).replace(/\.[^.]+$/, "");
  const target = path.join(outDir, `${String(index + 1).padStart(3, "0")}-${stem}.jpg`);
  run(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-i", source,
      "-frames:v", "1",
      "-vf", `scale=${size}:${size}:force_original_aspect_ratio=decrease`,
      "-q:v", String(quality),
      target,
    ],
    { allowFail: true },
  );
  if (!fs.existsSync(target)) throw new Error(`缩略图生成失败：${source}`);
  files.push({
    source: path.relative(project, source).replaceAll("\\", "/"),
    file: path.relative(project, target).replaceAll("\\", "/"),
    bytes: fs.statSync(target).size,
    sha256: crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex"),
  });
}

const packet = {
  version: 1,
  generated_at: new Date().toISOString(),
  long_edge: size,
  quality,
  source_images: sources.length,
  total_bytes: files.reduce((sum, item) => sum + item.bytes, 0),
  files,
};
const manifest = path.join(outDir, "thumbnails.json");
fs.writeFileSync(manifest, `${JSON.stringify(packet, null, 2)}\n`, "utf8");
console.log(`缩略图：${files.length} 张 → ${path.relative(project, outDir)}`);
console.log(`单张长边 ${size}px，共 ${(packet.total_bytes / 1024).toFixed(0)} KB`);
console.log(`清单：${path.relative(project, manifest)}`);
