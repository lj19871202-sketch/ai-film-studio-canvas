#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findFfmpeg } from "../lib/ffmpeg.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../qc_video.mjs");
const roots = [];

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-qc-review-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "06_edit"), { recursive: true });
  fs.mkdirSync(path.join(root, "07_delivery"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "06_edit/timeline.json"),
    JSON.stringify(
      {
        width: 320,
        height: 240,
        fps: 30,
        shots: [
          { shot_id: "S001", source: "06_video/clips/S001.mp4", duration: 2 },
          { shot_id: "S002", source: "06_video/clips/S002.mp4", duration: 2 },
        ],
      },
      null,
      2,
    ),
  );
  const film = path.join(root, "07_delivery/film.mp4");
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
      "testsrc2=size=320x240:rate=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "4",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      film,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0) throw new Error(`测试视频生成失败：${result.stderr}`);
  return root;
}

function run(root, extra = []) {
  return spawnSync(process.execPath, [script, "--project", root, ...extra], {
    encoding: "utf8",
    windowsHide: true,
  });
}

function checkOf(root, name) {
  const report = JSON.parse(
    fs.readFileSync(path.join(root, "07_delivery/qc-report.json"), "utf8"),
  );
  return report.checks.find((item) => item.name === name);
}

try {
  const root = makeProject();

  const missingReason = run(root, ["--extra", "1.2"]);
  assert.equal(missingReason.status, 1, "额外抽帧缺理由必须阻断");
  assert.match(missingReason.stderr, /--reason/);

  const conflict = run(root, ["--no-review", "--extra", "1.2", "--reason", "看手部"]);
  assert.equal(conflict.status, 1, "--no-review 与 --extra 不能同时用");
  assert.match(conflict.stderr, /--no-review/);

  const extra = run(root, ["--cuts", "--extra", "1.2", "--reason", "看手部"]);
  assert.notEqual(extra.status, 2, extra.stderr);
  const reviewDir = path.join(root, "07_delivery/review");
  const plan = JSON.parse(fs.readFileSync(path.join(reviewDir, "review-plan.json"), "utf8"));
  assert.equal(plan.shots.length, 2);
  for (const shot of plan.shots) {
    assert.equal(shot.samples.length, 3, `${shot.shot_id} 必须是起/中/落三帧`);
    assert.deepEqual(
      shot.samples.map((sample) => sample.kind),
      ["start", "mid", "end"],
    );
    assert.ok(shot.samples.every((sample) => sample.ok), `${shot.shot_id} 采样帧必须生成`);
    assert.ok(shot.samples[0].time >= shot.start && shot.samples[0].time < shot.end);
    assert.ok(shot.samples[2].time < shot.end && shot.samples[2].time > shot.samples[1].time);
    assert.ok(
      shot.samples[0].time <= shot.samples[1].time && shot.samples[1].time <= shot.samples[2].time,
      `${shot.shot_id} 起/中/落必须按时间顺序`,
    );
    assert.ok(shot.strip && fs.existsSync(path.resolve(root, shot.strip)), "每镜应有采样条");
  }
  assert.equal(plan.cuts.length, 1, "两镜必须有一个切点");
  assert.ok(plan.cuts[0].before && plan.cuts[0].after, "切点必须能指到前一镜落帧与后一镜起帧");
  assert.equal(plan.extras.length, 1);
  assert.equal(plan.extras[0].reason, "看手部");
  assert.ok(plan.extras[0].file.includes("review/extra/"), "额外抽帧必须落在 review/extra/");
  assert.ok(fs.existsSync(path.join(reviewDir, "index.md")));
  assert.ok(fs.existsSync(path.join(reviewDir, "film_head.jpg")));
  assert.ok(fs.existsSync(path.join(reviewDir, "film_tail.jpg")));
  const packetFile = path.join(reviewDir, "ai/review-packet.json");
  assert.ok(fs.existsSync(packetFile), "QC 必须默认生成 Codex 轻量审查包");
  const packet = JSON.parse(fs.readFileSync(packetFile, "utf8"));
  assert.equal(packet.source_images, 2, "两个镜头应各有一张采样条进入审查包");
  assert.equal(packet.totals.sheets, 1, "两张采样条应合并在同一张联系表");
  assert.equal(packet.contract.max_images_per_turn, 2);
  assert.equal(packet.contract.max_bytes_per_turn, 2 * 1024 * 1024);
  assert.equal(packet.contract.max_images_per_session, 2);
  assert.equal(packet.contract.max_bytes_per_session, 2 * 1024 * 1024);
  assert.ok(fs.existsSync(path.join(reviewDir, "ai/index.md")));
  assert.equal(checkOf(root, "采样合同").ok, true);
  assert.equal(checkOf(root, "轻量审查包").ok, true);
  assert.equal(checkOf(root, "额外采样").ok, true);
  assert.equal(
    fs.readdirSync(path.join(reviewDir, "extra")).length,
    1,
    "重跑不能留下上一轮额外抽帧",
  );
  const rerun = run(root, ["--cuts"]);
  assert.equal(checkOf(root, "额外采样").detail, "未额外抽帧");
  assert.equal(fs.readdirSync(path.join(reviewDir, "extra")).length, 0, "本轮没要额外帧就必须清空旧帧");
  assert.notEqual(rerun.status, 2, rerun.stderr);

  fs.writeFileSync(path.join(root, "_stray.png"), "not-a-real-png");
  fs.mkdirSync(path.join(root, "06_video/check"), { recursive: true });
  fs.writeFileSync(path.join(root, "06_video/check/leftover.txt"), "x");
  const strict = run(root, ["--no-review", "--strict-scope"]);
  assert.equal(strict.status, 1, "残留产物在 --strict-scope 下必须判失败");
  assert.equal(checkOf(root, "产物散落").ok, false);
  assert.match(checkOf(root, "产物散落").detail, /_\*\.png/);

  fs.rmSync(path.join(root, "_stray.png"), { force: true });
  fs.rmSync(path.join(root, "06_video/check"), { recursive: true, force: true });
  run(root, ["--no-review", "--strict-scope"]);
  assert.equal(checkOf(root, "产物散落").ok, true, "清理后不应再报产物散落");

  console.log("qc-review.test：全部通过");
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
