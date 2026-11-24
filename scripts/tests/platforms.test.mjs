import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePlatformProfile } from "../lib/platforms.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-platform-"));

try {
  assert.equal(resolvePlatformProfile("B站").aspect, "16:9");
  assert.equal(resolvePlatformProfile("YouTube Shorts").id, "youtube-shorts");
  assert.equal(resolvePlatformProfile("抖音 / 视频号").id, "douyin");
  assert.equal(resolvePlatformProfile("企业内部平台"), null);

  const result = spawnSync(
    process.execPath,
    [
      path.join(scripts, "new_project.mjs"),
      "--dir",
      root,
      "--title",
      "横屏测试",
      "--assume",
      "--platform",
      "B站",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr);
  const project = JSON.parse(
    fs.readFileSync(path.join(root, "00_producer/project.json"), "utf8"),
  );
  assert.equal(project.platform_profile.id, "bilibili");
  assert.equal(project.aspect, "16:9");
  assert.equal(project.target_duration, 180);

  const list = spawnSync(
    process.execPath,
    [path.join(scripts, "new_project.mjs"), "--list-platforms"],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /TikTok/);
  assert.match(list.stdout, /B站/);
  console.log("platforms.test：全部通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
