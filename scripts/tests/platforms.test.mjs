import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePlatformProfile } from "../lib/platforms.mjs";
import { outputSpecProblems } from "../lib/output-spec.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-platform-"));
const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "ai-film-platform-ask-"));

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
  assert.equal(project.resolution, "1080P");
  assert.equal(project.width, 1920);
  assert.equal(project.height, 1080);
  assert.equal(project.target_duration, 180);
  assert.equal(project.field_sources.duration, "assumed");

  const ask = spawnSync(
    process.execPath,
    [
      path.join(scripts, "new_project.mjs"),
      "--dir",
      root2,
      "--title",
      "横屏待确认",
      "--platform",
      "B站",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(ask.status, 0, ask.stderr);
  const pending = JSON.parse(
    fs.readFileSync(path.join(root2, "00_producer/project.json"), "utf8"),
  );
  assert.equal(pending.field_sources.duration, "pending");
  assert.notEqual(pending.field_sources.duration, "platform-default");
  assert.match(ask.stdout, /先读剧本.*推荐时长/);
  assert.doesNotMatch(ask.stdout, /当前填写：90/);
  assert.equal((ask.stdout.match(/画幅比例：/g) || []).length, 1);
  assert.equal((ask.stdout.match(/分辨率：/g) || []).length, 1);

  const partial = spawnSync(process.execPath, [
    path.join(scripts, "plan_output_spec.mjs"), "--project", root, "--ratio", "4:5", "--ratio-only",
  ], { encoding: "utf8", windowsHide: true });
  assert.equal(partial.status, 0, partial.stderr);
  const ratioOnly = JSON.parse(fs.readFileSync(path.join(root, "00_producer/project.json"), "utf8"));
  assert.equal(ratioOnly.aspect, "4:5");
  assert.equal(ratioOnly.output_spec_status, "ratio-selected");
  assert.equal(ratioOnly.brief_status, "pending");
  assert.equal(ratioOnly.resolution, undefined);
  assert.equal(ratioOnly.width, undefined);
  assert.equal(ratioOnly.height, undefined);
  assert.equal(ratioOnly.channels.resolution, undefined);
  assert.equal(ratioOnly.production_profile?.resolution, undefined);
  assert.match(outputSpecProblems(ratioOnly).join("\n"), /分辨率未确认/);

  const complete = spawnSync(process.execPath, [
    path.join(scripts, "plan_output_spec.mjs"), "--project", root, "--ratio", "4:5", "--resolution", "720P",
  ], { encoding: "utf8", windowsHide: true });
  assert.equal(complete.status, 0, complete.stderr);
  const confirmed = JSON.parse(fs.readFileSync(path.join(root, "00_producer/project.json"), "utf8"));
  assert.equal(confirmed.resolution, "720P");
  assert.equal(confirmed.width, 1024);
  assert.equal(confirmed.height, 1280);
  assert.equal(confirmed.brief_status, "confirmed");
  assert.deepEqual(outputSpecProblems(confirmed), []);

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
  fs.rmSync(root2, { recursive: true, force: true });
}
