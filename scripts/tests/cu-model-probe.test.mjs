#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  confirmProbes,
  confirmedProbeEntries,
  createProbePlan,
  probeEntryProblems,
  probeModelDecision,
  rawModelFromProbe,
  readProbeState,
  recordProbe,
} from "../lib/cu-model-probe.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-cu-probe-"));
const previousProviders = process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
process.env.AI_FILM_CANVAS_PROVIDERS_FILE = path.join(root, "providers.json");

function write(relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
  return file;
}

const project = path.join(root, "project");
write(
  "project/00_producer/project.json",
  JSON.stringify({
    title: "探测测试",
    canvas: {
      provider: "cu-test",
      workspace: "canvas",
      board: "board",
      generation_submit: "computer-use",
      mcp: { url: "http://127.0.0.1:1/mcp" },
    },
  }),
);
write("project/08_records/cu-model-probe/evidence/video-models.png", "png-bytes");
write("outside.png", "outside");

try {
  assert.throws(
    () =>
      recordProbe({
        project,
        media: "video",
        label: "未计划",
        modes: ["singleImage"],
        evidence: "08_records/cu-model-probe/evidence/video-models.png",
      }),
    /先运行 --plan/,
  );

  createProbePlan({ project, media: "video" });
  assert.ok(readProbeState(project).media.video.planned_at);

  assert.throws(
    () =>
      recordProbe({
        project,
        media: "video",
        label: "缺 mode",
        evidence: "08_records/cu-model-probe/evidence/video-models.png",
      }),
    /必须提供 --mode/,
  );
  assert.throws(
    () =>
      recordProbe({
        project,
        media: "video",
        label: "缺截图",
        modes: ["singleImage"],
      }),
    /--evidence/,
  );
  assert.throws(
    () =>
      recordProbe({
        project,
        media: "video",
        label: "越界截图",
        modes: ["singleImage"],
        evidence: "../outside.png",
      }),
    /08_records\/cu-model-probe\/evidence/,
  );

  const candidate = recordProbe({
    project,
    media: "video",
    label: "网页候选模型",
    modes: ["singleImage"],
    evidence: "08_records/cu-model-probe/evidence/video-models.png",
  });
  assert.equal(candidate.identity, "candidate");
  assert.equal(candidate.status, "observed");
  assert.throws(
    () =>
      confirmProbes({
        project,
        media: "video",
        id: candidate.id,
        fromUser: true,
        note: "用户确认",
      }),
    /缺少完整 providerId \/ modelId/,
  );

  const entry = recordProbe({
    project,
    media: "video",
    label: "网页独有视频模型",
    providerId: "web-provider",
    modelId: "web-video-1",
    modes: ["imageReference:9", "singleImage"],
    limits: { image: 9, video: 0, audio: 0 },
    durationResolution: '[{"duration":[5,10],"resolution":["720P"]}]',
    nativeAudio: true,
    evidence: "08_records/cu-model-probe/evidence/video-models.png",
  });
  assert.equal(entry.identity, "complete");

  assert.throws(
    () =>
      confirmProbes({
        project,
        media: "video",
        id: entry.id,
        fromUser: false,
        note: "用户确认",
      }),
    /--from-user/,
  );
  assert.throws(
    () =>
      confirmProbes({
        project,
        media: "video",
        id: entry.id,
        fromUser: true,
        note: "",
      }),
    /--note/,
  );

  confirmProbes({
    project,
    media: "video",
    id: entry.id,
    fromUser: true,
    note: "用户确认网页显示名对应 web-provider/web-video-1，走 Ref2VA，图参考上限 9",
  });
  const confirmed = confirmedProbeEntries(project);
  assert.equal(confirmed.entries.length, 1);
  assert.equal(confirmed.invalid.length, 0);

  const projectConfig = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  assert.notEqual(projectConfig.channel_status, "confirmed");
  assert.equal(projectConfig.channels, undefined);

  const raw = rawModelFromProbe(confirmed.entries[0]);
  assert.equal(raw.type, "video");
  assert.ok(raw.mode.includes("imageReference:9"));
  assert.ok(raw.mode.includes("audio"));
  assert.equal(raw.durationResolutionMap[0].duration[1], 10);

  assert.deepEqual(
    probeModelDecision({
      entry: confirmed.entries[0],
      generationSubmit: "computer-use",
      existingSpecs: [],
    }).action,
    "add",
  );
  assert.equal(
    probeModelDecision({
      entry: confirmed.entries[0],
      generationSubmit: "computer-use",
      existingSpecs: ["web-provider/web-video-1"],
    }).action,
    "skip",
  );
  assert.equal(
    probeModelDecision({
      entry: confirmed.entries[0],
      generationSubmit: "mcp",
      existingSpecs: [],
    }).action,
    "block",
  );

  fs.writeFileSync(
    path.join(project, "08_records/cu-model-probe/evidence/video-models.png"),
    "changed-bytes",
  );
  const changedEvidence = confirmedProbeEntries(project);
  assert.equal(changedEvidence.entries.length, 0);
  assert.match(changedEvidence.invalid[0].problems.join("\n"), /截图证据在登记后发生变化/);
  assert.match(
    probeEntryProblems(project, confirmed.entries[0]).join("\n"),
    /截图证据在登记后发生变化/,
  );

  fs.writeFileSync(
    path.join(project, "08_records/cu-model-probe/evidence/video-models.png"),
    "png-bytes",
  );
  const restored = recordProbe({
    project,
    media: "video",
    id: entry.id,
    label: "网页独有视频模型",
    providerId: "web-provider",
    modelId: "web-video-1",
    modes: ["imageReference:9", "singleImage"],
    limits: { image: 9, video: 0, audio: 0 },
    durationResolution: '[{"duration":[5,10],"resolution":["720P"]}]',
    evidence: "08_records/cu-model-probe/evidence/video-models.png",
  });
  assert.equal(restored.status, "observed");
  assert.equal(restored.confirmation, null);
  assert.equal(confirmedProbeEntries(project).entries.length, 0);

  confirmProbes({
    project,
    media: "video",
    id: entry.id,
    fromUser: true,
    note: "重新确认同一型号与参考上限",
  });
  assert.equal(confirmedProbeEntries(project).entries.length, 1);

  const configFile = path.join(project, "00_producer/project.json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  config.canvas.board = "another-board";
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  const changedCanvas = confirmedProbeEntries(project);
  assert.equal(changedCanvas.entries.length, 0);
  assert.match(changedCanvas.invalid[0].problems.join("\n"), /画布绑定在确认后发生变化/);

  console.log("cu-model-probe.test.mjs: ok");
} finally {
  if (previousProviders === undefined) delete process.env.AI_FILM_CANVAS_PROVIDERS_FILE;
  else process.env.AI_FILM_CANVAS_PROVIDERS_FILE = previousProviders;
  fs.rmSync(root, { recursive: true, force: true });
}
