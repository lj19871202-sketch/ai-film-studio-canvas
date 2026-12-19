import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-frame-readiness-"));
const write = (relative, value) => {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(root, relative), "utf8"));
const audit = (...extra) => {
  const result = spawnSync(
    process.execPath,
    [path.join(scripts, "audit_must_hit.mjs"), "--project", root, "--json", ...extra],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

write("04_storyboard/storyboard.json", {
  shots: [{ shot_id: "S001", must_hit: ["画面全白"] }],
});
write("05_assets/frames/S001.png", "old-frame");
write("05_assets/frame-tasks.json", {
  tasks: [
    {
      shot_id: "S001",
      frame_file: null,
      frame_ready: false,
      frame_configured: true,
      status: "frame-configured",
    },
  ],
});

let report = audit();
let row = report.shots[0];
assert.equal(row.frame_ready, false, "定向重配后旧图不能继续算作就绪");
assert.equal(row.frame, null);
assert.equal(row.stale_frame, "05_assets/frames/S001.png");
assert.equal(row.status, "pending");

report = audit("--mark", "S001=pass", "--note", "误标旧图");
assert.equal(report.shots[0].status, "pending", "旧图存在时禁止打 pass");

const tasks = readJson("05_assets/frame-tasks.json");
tasks.tasks[0].frame_ready = true;
tasks.tasks[0].frame_file = "05_assets/frames/S001.png";
write("05_assets/frame-tasks.json", tasks);
report = audit();
assert.equal(report.shots[0].frame_ready, true);
assert.equal(report.shots[0].frame, "05_assets/frames/S001.png");
assert.equal(report.shots[0].stale_frame, null);

report = audit("--mark", "S001=pass", "--note", "当前版本已核对");
assert.equal(report.shots[0].status, "pass");

write("00_producer/project.json", { channels: { route: "A" } });
write("04_storyboard/frame-approval.json", { result: "pass", confirmed_at: "2026-11-01", note: "fixture",
  shots: { S001: { file: report.shots[0].visual_file, sha256: report.shots[0].visual_sha256 } } });
report.shots[0].visual_file = "06_video/clips/S001.mp4";
report.shots[0].visual_sha256 = "old-video";
write("04_storyboard/must-hit.json", report);
assert.equal(audit("--check-history").prior_frame_matches, 1);
assert.deepEqual(readJson("04_storyboard/must-hit.json"), report);
const corrected = audit().shots[0];
assert.equal(corrected.status, "pending");
assert.equal(corrected.prior_video_review.sha256, "old-video");
assert.equal(corrected.checked_at, null);

const bridgeSource = fs.readFileSync(path.join(scripts, "toonflow_bridge.mjs"), "utf8");
assert.match(
  bridgeSource,
  /const frameReady = hasFrame && !forceFrames;/,
  "force-frames 未付费时只配置，旧图不能算 ready",
);
assert.match(bridgeSource, /旧首帧保留为历史文件，但不计入当前版本/);

console.log("frame-readiness：旧图隔离与 frame-tasks 就绪闸门通过");
