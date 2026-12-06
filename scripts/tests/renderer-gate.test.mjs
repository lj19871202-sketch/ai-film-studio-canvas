#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  promptSpecProblems,
  readPromptSpecRegistry,
  resolvePromptSpec,
} from "../lib/model-prompt-specs.mjs";
import { promptSpecAckProblems } from "../lib/channel-gate.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-renderer-gate-"));

try {
  const registry = readPromptSpecRegistry();
  assert.deepEqual(registry.problems, [], "真实规范目录必须可读取");

  const wan = resolvePromptSpec(
    { spec: "toonflow/wan-3.0" },
    { media: "video", route: "ref2va", registry: registry.registry },
  );
  assert.equal(wan.source, "registry");
  assert.equal(wan.entry?.renderer || null, null, "Wan 当前没有专用渲染器");

  const wanProblems = promptSpecProblems(
    [{ model: { spec: "toonflow/wan-3.0" }, media: "video", route: "ref2va", label: "Wan" }],
    { policy: "compatible", registry: registry.registry, registryResult: registry },
  );
  assert.ok(
    wanProblems.problems.some(
      (item) => item.code === "prompt-spec-renderer-missing" && !item.blocking,
    ),
    "compatible 下必须提醒已登记线路会走通用模板",
  );

  const verifiedWan = promptSpecProblems(
    [{ model: { spec: "toonflow/wan-3.0" }, media: "video", route: "ref2va", label: "Wan" }],
    { policy: "verified", registry: registry.registry, registryResult: registry },
  );
  assert.ok(
    verifiedWan.blocking.some((item) => item.code === "prompt-spec-renderer-missing"),
    "verified 下缺少专用 renderer 必须阻断",
  );

  const seedanceFl2va = promptSpecProblems(
    [{
      model: { spec: "toonflow/Seedance 2.0" },
      media: "video",
      route: "fl2va",
      label: "Seedance",
    }],
    { policy: "compatible", registry: registry.registry, registryResult: registry },
  );
  assert.equal(
    seedanceFl2va.problems.some(
      (item) => item.code === "prompt-spec-renderer-missing",
    ),
    false,
    "Seedance FL2VA 已有 seedance2-fl2va，不应再报缺渲染器",
  );
  const seedanceFl2vaResolved = resolvePromptSpec(
    { spec: "toonflow/Seedance 2.0" },
    { media: "video", route: "fl2va", registry: registry.registry },
  );
  assert.equal(seedanceFl2vaResolved.entry.renderer, "seedance2-fl2va");
  assert.deepEqual(seedanceFl2vaResolved.entry.reference_limits, { image: 2 });

  const seedanceRef2va = promptSpecProblems(
    [{
      model: { spec: "toonflow/Seedance 2.0" },
      media: "video",
      route: "ref2va",
      label: "Seedance",
    }],
    { policy: "compatible", registry: registry.registry, registryResult: registry },
  );
  assert.equal(
    seedanceRef2va.problems.some(
      (item) => item.code === "prompt-spec-renderer-missing",
    ),
    false,
    "Seedance Ref2VA 已有 seedance2，不应报缺渲染器",
  );

  for (const route of ["fl2va", "ref2va"]) {
    const minimax = promptSpecProblems(
      [{
        model: { spec: "toonflow/MiniMax-H3" },
        media: "video",
        route,
        label: "MiniMax",
      }],
      { policy: "compatible", registry: registry.registry, registryResult: registry },
    );
    assert.equal(
      minimax.problems.some(
        (item) => item.code === "prompt-spec-renderer-missing",
      ),
      false,
      `MiniMax ${route} 已有专用 renderer`,
    );
  }

  const gaps = [{
    label: "Wan",
    spec: "toonflow/wan-3.0",
    media: "video",
    route: "ref2va",
    code: "prompt-spec-renderer-missing",
    status: "provisional",
  }];
  assert.equal(
    promptSpecAckProblems({
      prompt_spec_gaps: gaps,
      prompt_spec_gaps_digest: "renderer-gate-1",
    }).length,
    1,
    "缺渲染器必须进入用户接受闸门",
  );
  assert.deepEqual(
    promptSpecAckProblems({
      prompt_spec_gaps: gaps,
      prompt_spec_gaps_digest: "renderer-gate-1",
      prompt_spec_ack: {
        source: "user",
        note: "接受该线路先用通用模板",
        digest: "renderer-gate-1",
      },
    }),
    [],
    "用户明确接受后闸门才放行",
  );

  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "00_producer/channel-plan.json"),
    JSON.stringify({
      image: { models: [] },
      video: {
        models: [{
          spec: "toonflow/wan-3.0",
          label: "Wan 3.0",
          type: "video",
          selectable: true,
          availability: "ready",
        }],
      },
    }),
  );
  const detected = spawnSync(
    process.execPath,
    [path.join(scripts, "prompt_specs.mjs"), "--detect", "--project", project, "--json"],
    { encoding: "utf8", env: { ...process.env } },
  );
  assert.equal(detected.status, 0, detected.stderr);
  const payload = JSON.parse(detected.stdout);
  const wanRow = payload.rows.find((item) => item.spec === "toonflow/wan-3.0");
  assert.ok(wanRow, "报告必须列出 Wan");
  assert.equal(wanRow.registered, true);
  assert.equal(wanRow.covered, false, "没有 renderer 不能算 covered");
  assert.equal(wanRow.generic, true, "已登记但无 renderer 必须标记为通用模板");
  assert.equal(wanRow.routes.ref2va.covered, false);
  assert.equal(wanRow.routes.ref2va.generic, true);

  console.log("renderer-gate.test：缺渲染器闸门、真实 Wan/Seedance/MiniMax 区分均通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
