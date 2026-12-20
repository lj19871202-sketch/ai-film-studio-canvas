#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { findFfmpeg, parseArgs } from "./lib/ffmpeg.mjs";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("用法：node scripts/verify_deployment.mjs --report <报告.json> [--live] [--keep]\n复制到临时目录，验证相对导入、项目创建、默认画布和全部离线测试。--live 另做真实画布 MCP 隔离验收，不生成付费媒体。");
  process.exit(0);
}
if (!args.report) { console.error("必须指定 --report <报告.json>"); process.exit(1); }
const reportFile = path.resolve(String(args.report));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-canvas-deployment-"));
const copy = path.join(root, "relocated skill", "ai-film-studio-canvas");
const project = path.join(root, "isolated-project");
const report = { version: 1, source, copy, project, live: Boolean(args.live), startedAt: new Date().toISOString(), checks: [] };
const record = (name, status, exitCode, detail = "", output = "") => {
  report.checks.push({ name, status, exitCode, detail, output: String(output).slice(-12000) });
  console.log(`[${status}] ${name} exit=${exitCode} ${detail}`);
};
const execute = (name, command, commandArgs, env = {}) => {
  const result = spawnSync(command, commandArgs, { cwd: commandArgs[0]?.endsWith?.(".mjs") && fs.existsSync(commandArgs[0]) ? path.dirname(commandArgs[0]) : copy, encoding: "utf8", windowsHide: true, timeout: 120000, env: { ...process.env, AI_FILM_CANVAS_SHARED: "", AI_FILM_CANVAS_SESSION: "", ...env } });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  record(name, result.status === 0 ? "passed" : "failed", result.status, "", output);
  return { ...result, output };
};
const write = () => {
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  report.finishedAt = new Date().toISOString();
  report.passed = report.checks.every((item) => item.status !== "failed");
  report.livePassed = args.live ? ["live:single-canvas-and-shared-session", "live:delivery-roundtrip"].every((name) => report.checks.some((item) => item.name === name && item.status === "passed")) : null;
  report.complete = report.passed && (!args.live || report.livePassed);
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
};
try {
  fs.cpSync(source, copy, { recursive: true, filter: (file) => !file.split(path.sep).includes(".git") });
  record("copy-to-new-directory", "passed", 0, copy);
  const scripts = path.join(copy, "scripts");
  const imports = execute("relative-imports", process.execPath, ["--input-type=module", "-e", `await Promise.all([import('./scripts/lib/ffmpeg.mjs'), import('./scripts/lib/canvas-runtime.mjs')]); console.log('相对导入通过')`]);
  if (imports.status !== 0) throw new Error("迁移后的相对导入失败");
  const brief = { genre: "部署验收", emotional_promise: "验证后交付", audience: "技能维护者", duration: 30, input_mode: "auto", protagonist: "虚构测试角色", character_board: "four-panel", segment_link_mode: "parallel", platform: "抖音", rights: { likeness: true, voice: true, music: true }, budget: { paid_allowed: false } };
  fs.writeFileSync(path.join(root, "brief.json"), JSON.stringify(brief));
  const created = execute("new-project-in-relocated-skill", process.execPath, [path.join(scripts, "new_project.mjs"), "--dir", project, "--title", "隔离部署验收", "--brief", path.join(root, "brief.json")]);
  if (created.status !== 0) throw new Error("迁移后无法创建项目");
  const config = JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"));
  const defaultBoard = config.canvas?.board || config.toonflow?.canvas;
  const defaultWorkspace = config.canvas?.workspace || config.toonflow?.workspace || "toonflow";
  const defaultCanvas = defaultBoard === "ai-film-studio-canvas" && fs.existsSync(path.join(project, defaultWorkspace, `${defaultBoard}.json`));
  record("default-single-canvas", defaultCanvas ? "passed" : "failed", defaultCanvas ? 0 : 1, `${config.canvas?.provider || "toonflow"} / ${defaultBoard}`);
  execute("output-spec:ratio-only", process.execPath, [path.join(scripts, "plan_output_spec.mjs"), "--project", project, "--ratio", "4:5", "--ratio-only"]);
  const ratioOnly = JSON.parse(fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"));
  record("output-spec:await-resolution", ratioOnly.output_spec_status === "ratio-selected" && !ratioOnly.resolution ? "passed" : "failed", 0, `${ratioOnly.aspect} / ${ratioOnly.resolution || "待选"}`);
  execute("output-spec:resolution", process.execPath, [path.join(scripts, "plan_output_spec.mjs"), "--project", project, "--ratio", "4:5", "--resolution", "720P"]);
  const tests = fs.readdirSync(path.join(scripts, "tests")).filter((name) => name.endsWith(".test.mjs")).sort();
  for (const test of tests) execute(`offline:${test}`, process.execPath, [path.join(scripts, "tests", test)], { CODEX_HOME: path.join(root, "empty-codex-home"), TOONFLOW_MCP_URL: "http://127.0.0.1:1/mcp" });
  const ffmpeg = findFfmpeg();
  execute("ffmpeg-in-relocated-skill", ffmpeg, ["-version"]);
  if (args.live) {
    const workflow = execute("live:single-canvas-and-shared-session", process.execPath, ["--input-type=module", "-e", `
      import { CanvasRuntime } from './scripts/lib/canvas-runtime.mjs';
      const project = process.argv[1];
      const runtime = new CanvasRuntime({ project, skillDir: process.cwd() });
      try {
        await runtime.share();
        const original = await runtime.openCanvas();
        await runtime.run('canvas_hub.mjs', ['--project', project, '--sync-delivery']);
        const { readFileSync } = await import('node:fs');
        const state = JSON.parse(readFileSync(runtime.stateFile, 'utf8'));
        if (state.canvas?.id !== original.canvasId) throw new Error('共享会话绑定的画布不一致');
      } finally {
        await runtime.close();
        await runtime.client.close?.();
      }`, project]);
    if (workflow.status === 0) execute("live:delivery-roundtrip", process.execPath, [path.join(scripts, "tests/canvas-live-smoke.mjs"), project]);
  } else record("live:canvas-mcp", "skipped", null, "未传 --live；不能据此宣称真实画布 MCP 验收通过");
  if (args.keep) record("keep-isolated-artifacts", "passed", 0, root);
} catch (error) { record("deployment-verifier", "failed", 1, error.message); process.exitCode = 1; }
finally {
  write();
  if (!args.keep && !process.exitCode && report.passed) fs.rmSync(root, { recursive: true, force: true });
  if (!report.passed) process.exitCode = 1;
  console.log(`报告：${reportFile}`);
}
