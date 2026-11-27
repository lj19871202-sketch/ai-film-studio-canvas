#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findFfmpeg } from "../lib/ffmpeg.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../make_review_sheets.mjs");
const roots = [];

try {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-review-packet-"));
  roots.push(root);
  const frames = path.join(root, "05_assets", "frames");
  fs.mkdirSync(frames, { recursive: true });
  const formats = ["yuvj444p", "yuvj420p", "yuvj444p", "yuvj420p", "yuvj444p"];
  const colors = ["ff0000", "00ff00", "0000ff", "ffff00", "00ffff"];
  for (let index = 1; index <= 5; index += 1) {
    const result = spawnSync(
      findFfmpeg(),
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=0x${colors[index - 1]}:s=160x120:d=1`,
        "-frames:v",
        "1",
        "-pix_fmt",
        formats[index - 1],
        path.join(frames, `S00${index}.jpg`),
      ],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(result.status, 0, result.stderr);
  }

  const run = spawnSync(
    process.execPath,
    [
      script,
      "--project",
      root,
      "--input",
      "05_assets/frames",
      "--out",
      "05_assets/review/ai",
      "--max-per-sheet",
      "2",
      "--max-sheets-per-batch",
      "1",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(run.status, 0, run.stderr);

  const packet = JSON.parse(
    fs.readFileSync(path.join(root, "05_assets/review/ai/review-packet.json"), "utf8"),
  );
  assert.equal(packet.source_images, 5);
  assert.equal(packet.totals.sheets, 3);
  assert.equal(packet.totals.batches, 3);
  assert.ok(packet.batches.every((batch) => batch.sheets.length <= 1));
  assert.ok(
    packet.batches.every(
      (batch) => batch.total_bytes <= packet.limits.max_bytes_per_batch,
    ),
  );
  assert.deepEqual(
    packet.sheets.map((sheet) => sheet.items.length),
    [2, 2, 1],
  );
  assert.ok(fs.existsSync(path.join(root, "05_assets/review/ai/index.md")));

  const sheet = path.join(root, "05_assets/review/ai/sheet-01.jpg");
  const pixels = spawnSync(
    findFfmpeg(),
    ["-v", "error", "-i", sheet, "-vf", "scale=96:96,format=gray", "-f", "rawvideo", "-"],
    { encoding: "buffer", windowsHide: true },
  );
  assert.equal(pixels.status, 0, String(pixels.stderr));
  assert.ok(Math.max(...pixels.stdout) - Math.min(...pixels.stdout) > 20, "混合像素格式的联系表不能输出全黑");

  const exactFrame = path.join(frames, "S006.jpg");
  const exact = spawnSync(
    findFfmpeg(),
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x336699:s=160x90:d=1",
      "-frames:v",
      "1",
      "-pix_fmt",
      "yuvj420p",
      exactFrame,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(exact.status, 0, exact.stderr);
  const exactRun = spawnSync(
    process.execPath,
    [
      script,
      "--project",
      root,
      "--input",
      "05_assets/frames/S006.jpg",
      "--out",
      "05_assets/review/exact",
      "--max-per-sheet",
      "1",
      "--cell-width",
      "720",
      "--cell-height",
      "405",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(exactRun.status, 0, exactRun.stderr);
  assert.ok(fs.existsSync(path.join(root, "05_assets/review/exact/sheet-01.jpg")));

  console.log("review-packet.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
