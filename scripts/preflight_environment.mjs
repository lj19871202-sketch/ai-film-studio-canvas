#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { discoverMediaBinaries, fromPath, parseArgs, run, toonflowDataRoots } from "./lib/ffmpeg.mjs";
import { createCanvasClient, probeCanvasContract } from "./lib/canvas-mcp.mjs";
import { canvasConfigOf } from "./lib/canvas-provider.mjs";
import { canvasCredentialProblems, canvasSelectionProblems } from "./lib/canvas-registry.mjs";
import {
  promptSpecProblemsForConfig,
  readPromptSpecRegistry,
} from "./lib/model-prompt-specs.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("用法：node scripts/preflight_environment.mjs [--project <项目>] [--report <报告.json>] [--skip-toonflow|--skip-canvas] [--strict-prompt-specs] [--json]\n检查 Node、ffmpeg、配音、画布 MCP 和模型提示词规范；不创建项目、不生成媒体、不计费。环境失败退出码 2。--skip-toonflow 保留为 --skip-canvas 的兼容别名。");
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
const promptSpecRegistry = readPromptSpecRegistry();
add(
  "model-prompt-specs",
  promptSpecRegistry.problems.length ? "failed" : "passed",
  promptSpecRegistry.problems.length
    ? `规范目录不可用：${promptSpecRegistry.problems.join("；")}`
    : `v${promptSpecRegistry.registry.version}，${Object.keys(promptSpecRegistry.registry.specs || {}).length} 条，策略 ${promptSpecRegistry.registry.policy || "compatible"}`,
  { file: promptSpecRegistry.file, version: promptSpecRegistry.registry.version },
);
const preflightProject = args.project ? path.resolve(String(args.project)) : null;
const reviewer = process.env.CODEX_BIN || fromPath("codex");
const reviewerProbe = reviewer && spawnSync(reviewer, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10000 });
const reviewerAvailable = reviewerProbe?.status === 0;
let needsReviewer = false;
if (preflightProject) {
  const projectFile = path.join(preflightProject, "00_producer/project.json");
  if (fs.existsSync(projectFile)) {
    try {
      const config = JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""));
      needsReviewer = config.channels?.route === "A";
      const promptSpec = promptSpecProblemsForConfig(config, {
        strict: Boolean(args["strict-prompt-specs"]),
        registryResult: promptSpecRegistry,
      });
      add(
        "model-prompt-specs-project",
        promptSpec.blocking.length ? "failed" : promptSpec.warnings.length ? "warning" : "passed",
        promptSpec.blocking.length
          ? promptSpec.blocking.map((item) => item.message).join("；")
          : `${promptSpec.entries.length} 个模型，策略 ${promptSpec.policy}，${promptSpec.warnings.length} 条提醒`,
        { policy: promptSpec.policy, models: promptSpec.entries },
      );
    } catch (error) {
      add("model-prompt-specs-project", "failed", `项目配置无法解析：${error.message}`);
    }
  }
}
const canvasConfig = canvasConfigOf(preflightProject);
if (preflightProject) {
  const selectionProblems = canvasSelectionProblems(preflightProject);
  add("canvas-selection", selectionProblems.length ? "failed" : "passed", selectionProblems.length ? selectionProblems.join("；") : "已记录本次画布选择，且与项目绑定一致");
  const credentialProblems = canvasCredentialProblems(preflightProject);
  add("canvas-credentials", credentialProblems.length ? "failed" : "passed", credentialProblems.length ? credentialProblems.join("；") : "项目未持久化明文凭据");
}
const canvasCheckName = canvasConfig.provider === "toonflow" ? "toonflow-mcp" : `canvas-mcp:${canvasConfig.provider}`;
if (canvasConfig.codexServer && !canvasConfig.codexServerResolved) {
  add("canvas-server", "failed", `Codex 配置中找不到 MCP 服务 "${canvasConfig.codexServer}"；检查 ~/.codex/config.toml 的 [mcp_servers.${canvasConfig.codexServer}]`);
}
let canvasContract = null;
if (canvasConfig.provider !== "toonflow") {
  const contract = canvasContract = await probeCanvasContract(canvasConfig);
  add(
    "canvas-contract",
    contract.role === "full" ? "passed" : "failed",
    contract.role === "full"
      ? `${canvasConfig.provider} 是完整画布`
      : `${canvasConfig.provider} 的角色是 ${contract.role}，缺少画布工具：${(contract.missing || []).join("、") || "未知"}。有限 MCP 请配置为 model_source，画布改用完整画布。`,
    { provider: canvasConfig.provider, role: contract.role, missing: contract.missing || [] },
  );
}
if (canvasConfig.provider === "toonflow") {
  add("canvas-generation", "passed", "Toonflow 内置 node:generateImage / node:generateVideo 提交");
} else if (canvasConfig.generationSubmit === "computer-use") {
  add("canvas-generation", "passed", "生成提交方式：Computer Use；必须先用 ui_generation.mjs --begin 取得本轮付费授权并留痕");
} else if (canvasContract?.generation === "mcp") {
  add("canvas-generation", "passed", "MCP 声明了图片/视频生成提交工具");
} else if (canvasContract?.generation === "ui") {
  add(
    "canvas-generation",
    "warning",
    "MCP 缺少 node:generateImage / node:generateVideo；若界面可提交生成，请在 canvas 中设置 generation_submit: \"computer-use\"。",
  );
} else {
  add(
    "canvas-generation",
    "warning",
    "无法从 tools/list 判断生成提交能力；若该 MCP 不能提交生成，请设置 generation_submit: \"computer-use\"。",
  );
}
if (args["skip-toonflow"] || args["skip-canvas"]) add(canvasCheckName, "skipped", "用户指定跳过；完整画布制作必须另行通过");
else {
  try {
    const client = createCanvasClient({ project: preflightProject, standalone: true });
    const diagnosis = await client.diagnose({ waitMs: 3000 });
    const available = ["ready", "at-home", "project-loading", "invalid-directory"].includes(diagnosis.status);
    add(canvasCheckName, diagnosis.status === "ready" ? "passed" : available ? "warning" : "failed", `${canvasConfig.label}：${diagnosis.status}：${available ? "MCP 已连接" : "MCP 未就绪"}${diagnosis.status === "invalid-directory" ? "；当前旧工作区失效，验收时会打开隔离项目" : ""}`, { canvas_status: diagnosis.status, provider: canvasConfig.provider });
  } catch (error) { add(canvasCheckName, "failed", error.message, { provider: canvasConfig.provider }); }
}
add("codex-review", reviewerAvailable ? "passed" : needsReviewer ? "failed" : "warning",
  reviewerAvailable ? reviewerProbe.stdout.trim() : "路线 A 自动审核需要 Codex CLI，请设置 CODEX_BIN 或 PATH 并确认可用额度");
const report = { version: 1, skillDir, platform: process.platform, checkedAt: new Date().toISOString(), canvasProvider: canvasConfig.provider, toonflowDataRoots: toonflowDataRoots(), checks, passed: checks.every((item) => item.status !== "failed") };
if (args.report) {
  fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
  fs.writeFileSync(path.resolve(args.report), `${JSON.stringify(report, null, 2)}\n`);
}
if (args.json) console.log(JSON.stringify(report, null, 2));
else for (const item of checks) console.log(`[${item.status}] ${item.name}: ${item.detail}`);
process.exitCode = report.passed ? 0 : 2;
