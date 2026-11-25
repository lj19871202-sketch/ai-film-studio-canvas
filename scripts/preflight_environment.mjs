#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { discoverMediaBinaries, fromPath, parseArgs, run, toonflowDataRoots } from "./lib/ffmpeg.mjs";
import { createClient } from "./lib/toonflow-mcp.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("用法：node scripts/preflight_environment.mjs [--report <报告.json>] [--skip-toonflow] [--json]\n检查 Node、ffmpeg、配音和 Toonflow；不创建项目、不生成媒体、不计费。环境失败退出码 2。");
  process.exit(0);
}
const checks = [];
const add = (name, status, detail, extra = {}) => checks.push({ name, status, detail, ...extra });
const node = spawnSync(process.execPath, ["--version"], { encoding: "utf8" });
add("node", node.status === 0 && Number(process.versions.node.split(".")[0]) >= 18 ? "passed" : "failed", node.stdout.trim() || process.version, { path: process.execPath });
const media = discoverMediaBinaries();
for (const name of ["ffmpeg", "ffprobe"]) {
  const file = media[name];
  const result = file ? run(file, ["-version"], { allowFail: true }) : null;
  add(name, result?.status === 0 ? "passed" : "failed", file ? (result.status === 0 ? result.stdout.split(/\r?\n/)[0] : result.stderr.trim()) : "未找到；设置对应路径、TOONFLOW_DATA_DIR 或 PATH", { path: file, discovery: "environment > Toonflow data > PATH" });
}
if (process.platform === "win32") {
  const shell = ["pwsh", "powershell.exe"].find((name) => fromPath(name));
  const tts = shell ? spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.GetInstalledVoices() | ForEach-Object {$_.VoiceInfo.Name}; $s.Dispose()"], { encoding: "utf8", windowsHide: true }) : null;
  add("local-tts", tts?.status === 0 && tts.stdout.trim() ? "passed" : "warning", tts?.status === 0 && tts.stdout.trim() ? `本机音色：${tts.stdout.trim().replace(/\r?\n/g, "、")}` : "没有可用本机音色；须使用已授权语音 API 或提供音频", { shell });
} else add("local-tts", "skipped", "System.Speech 仅支持 Windows；请使用已授权语音 API 或提供音频");
if (args["skip-toonflow"]) add("toonflow-mcp", "skipped", "用户指定跳过；完整画布制作必须另行通过");
else {
  try {
    const client = createClient({ standalone: true });
    const diagnosis = await client.diagnose({ waitMs: 3000 });
    const available = ["ready", "at-home", "project-loading", "invalid-directory"].includes(diagnosis.status);
    add("toonflow-mcp", diagnosis.status === "ready" ? "passed" : available ? "warning" : "failed", `${diagnosis.status}：${available ? "MCP 已连接" : "MCP 未就绪"}${diagnosis.status === "invalid-directory" ? "；当前旧工作区失效，验收时会打开隔离项目" : ""}`, { toonflow_status: diagnosis.status });
  } catch (error) { add("toonflow-mcp", "failed", error.message); }
}
const report = { version: 1, skillDir, platform: process.platform, checkedAt: new Date().toISOString(), toonflowDataRoots: toonflowDataRoots(), checks, passed: checks.every((item) => item.status !== "failed") };
if (args.report) {
  fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
  fs.writeFileSync(path.resolve(args.report), `${JSON.stringify(report, null, 2)}\n`);
}
if (args.json) console.log(JSON.stringify(report, null, 2));
else for (const item of checks) console.log(`[${item.status}] ${item.name}: ${item.detail}`);
process.exitCode = report.passed ? 0 : 2;
