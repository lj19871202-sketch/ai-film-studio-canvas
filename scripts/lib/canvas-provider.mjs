import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexMcpServerConfig, readCodexMcpServer } from "./codex-mcp-config.mjs";

const DEFAULT_PROVIDER = "toonflow";
const DEFAULT_WORKSPACE = "toonflow";
const DEFAULT_BOARD = "ai-film-studio-canvas";

// 画布 MCP 契约：任何画布工具只要实现这些工具名（或通过 tools 做映射），
// 就可以接入本技能。nodeTools 额外要求实现 node:* 子命令，或通过
// nodeTools.nodeToolMode="tool" 映射为独立 MCP 工具。
export const REQUIRED_CANVAS_TOOLS = [
  "getCanvas",
  "addCanvas",
  "switchCanvas",
  "findCanvasNodes",
  "addNode",
  "deleteNodes",
  "moveNodes",
  "connectNodes",
  "deleteEdges",
  "nodeTools",
];

export const REQUIRED_NODE_TOOLS = [
  "node:setText",
  "node:getConfig",
  "node:setConfig",
  "node:setPrompt",
];

export const MEDIA_NODE_TOOLS = [
  "node:generateImage",
  "node:generateVideo",
];

// 生成提交方式：
// - mcp：由 MCP 的 node:generateImage / node:generateVideo 提交；
// - computer-use：MCP 只负责建节点和配置，提交由 Computer Use 在画布界面点击。
export const GENERATION_SUBMIT_MODES = ["mcp", "computer-use"];

const SECRET_KEY_PATTERN =
  /(^|[-_.])(token|secret|password|passwd|credential|authorization|auth[-_]?token|access[-_]?token|api[-_]?key|apikey|cookie)([-_.]|$)/i;
const SECRET_VALUE_PATTERN =
  /(sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+\/-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/;

function normalizedKey(key) {
  return String(key).replace(/([a-z0-9])([A-Z])/g, "$1-$2");
}

export function isSecretKey(key) {
  if (/^(tokenEnv|token_env)$/i.test(key)) return false;
  return SECRET_KEY_PATTERN.test(normalizedKey(key));
}

export function looksLikeSecretValue(value) {
  return typeof value === "string" && SECRET_VALUE_PATTERN.test(value);
}

function redactUrl(value, removed, label) {
  try {
    const url = new URL(String(value));
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      const item = url.searchParams.get(key);
      if (item && item !== "REDACTED" && (isSecretKey(key) || looksLikeSecretValue(item))) {
        url.searchParams.set(key, "REDACTED");
        removed.push(`${label}?${key}`);
        changed = true;
      }
    }
    return changed ? url.toString() : value;
  } catch {
    return value;
  }
}

function redactArgs(args, removed) {
  let previousWasSecretFlag = false;
  return args.map((item, index) => {
    const text = String(item);
    if (previousWasSecretFlag) {
      previousWasSecretFlag = false;
      if (text !== "<REDACTED>") {
        removed.push(`mcp.args[${index}]`);
        return "<REDACTED>";
      }
      return text;
    }
    if (/^--?(token|api[-_]?key|apikey|authorization|secret|password)$/i.test(text)) {
      previousWasSecretFlag = true;
      return text;
    }
    const pair = text.match(/^((?:--?)?(?:token|api[-_]?key|apikey|authorization|secret|password)=)(.+)$/i);
    if (pair) {
      if (pair[2] === "<REDACTED>") return text;
      removed.push(`mcp.args[${index}]`);
      return `${pair[1]}<REDACTED>`;
    }
    return text;
  });
}

/**
 * 返回 mcp 配置中的明文凭据路径。只用于持久化前检查，不会读取环境变量的值。
 */
export function plaintextCredentialPaths(mcp = {}) {
  return sanitizeMcpConfig(mcp).removed;
}

/**
 * 持久化前去除明文凭据。tokenEnv 只保存环境变量名，可以安全落盘。
 * 返回值中的 removed 用于提示用户把凭据迁移到环境变量。
 */
export function sanitizeMcpConfig(mcp = {}) {
  const source = mcp && typeof mcp === "object" ? mcp : {};
  const clean = { ...source };
  const removed = [];
  for (const key of Object.keys(clean)) {
    if (["headers", "env", "url", "args"].includes(key)) continue;
    if (clean[key] && clean[key] !== "REDACTED" && (isSecretKey(key) || looksLikeSecretValue(clean[key]))) {
      removed.push(`mcp.${key}`);
      delete clean[key];
    }
  }
  if (typeof clean.url === "string") clean.url = redactUrl(clean.url, removed, "mcp.url");
  for (const field of ["headers", "env"]) {
    if (!clean[field] || typeof clean[field] !== "object") continue;
    clean[field] = { ...clean[field] };
    for (const key of Object.keys(clean[field])) {
      if (
        clean[field][key] &&
        clean[field][key] !== "REDACTED" &&
        (isSecretKey(key) || looksLikeSecretValue(clean[field][key]))
      ) {
        removed.push(`mcp.${field}.${key}`);
        delete clean[field][key];
      }
    }
  }
  if (Array.isArray(clean.args)) clean.args = redactArgs(clean.args, removed);
  return { mcp: clean, removed };
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function readProjectJson(project) {
  if (!project) return null;
  return readJsonFile(path.join(project, "00_producer/project.json"));
}

function providersFile() {
  return (
    process.env.AI_FILM_CANVAS_PROVIDERS_FILE ||
    path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "canvas-providers.json")
  );
}

export function readProviderProfiles() {
  const data = readJsonFile(providersFile());
  if (!data) return {};
  return data.providers && typeof data.providers === "object" ? data.providers : data;
}

function profileOf(provider) {
  const profiles = readProviderProfiles();
  return profiles[provider] || {};
}

export function resolveCanvasProviderName(project) {
  const config = readProjectJson(project) || {};
  return String(
    process.env.AI_FILM_CANVAS_PROVIDER ||
      config.canvas?.provider ||
      (config.toonflow ? "toonflow" : DEFAULT_PROVIDER),
  ).trim();
}

export function canvasConfigOf(project) {
  const config = readProjectJson(project) || {};
  const legacy = config.toonflow || {};
  const own = config.canvas || {};
  const provider = resolveCanvasProviderName(project);
  const profile = profileOf(provider);
  const base = provider === "toonflow" ? {} : profile;
  const explicitMcp = { ...(base.mcp || {}), ...(own.mcp || {}) };
  const serverName = String(explicitMcp.server || "").trim();
  const codexServer = serverName ? readCodexMcpServer(serverName) : null;
  const mcp = {
    ...(codexServer ? codexMcpServerConfig(codexServer) || {} : {}),
    ...explicitMcp,
  };
  const tools = { ...(base.tools || {}), ...(own.tools || {}) };
  const nodeTools = { ...(base.nodeTools || {}), ...(own.nodeTools || {}) };
  return {
    provider,
    label: String(base.label || own.label || (provider === "toonflow" ? "Toonflow" : provider)),
    workspace: String(own.workspace || legacy.workspace || base.workspace || DEFAULT_WORKSPACE),
    board: String(own.board || own.canvas || legacy.canvas || base.board || DEFAULT_BOARD),
    archived: Array.isArray(own.archived_canvases)
      ? own.archived_canvases.map((item) => String(item).trim()).filter(Boolean)
      : Array.isArray(legacy.archived_canvases)
      ? legacy.archived_canvases.map((item) => String(item).trim()).filter(Boolean)
      : [],
    mcp,
    codexServer: serverName || null,
    codexServerResolved: serverName ? Boolean(codexServer) : null,
    tools,
    nodeTools,
    nodeToolMode: String(own.nodeToolMode || base.nodeToolMode || "subcommand"),
    envelope: String(own.envelope || base.envelope || (provider === "toonflow" ? "toonflow" : "direct")),
    targetMode: String(own.targetMode || base.targetMode || (provider === "toonflow" ? "toonflow" : "flat")),
    generationSubmit: String(
      own.generation_submit ||
        own.generationSubmit ||
        base.generation_submit ||
        base.generationSubmit ||
        own.capabilities?.generation_submit ||
        base.capabilities?.generation_submit ||
        "mcp",
    ),
    requiresProjectOpen: own.requiresProjectOpen ?? base.requiresProjectOpen ?? provider === "toonflow",
    capabilities: { ...(base.capabilities || {}), ...(own.capabilities || {}) },
  };
}

export function providerToolName(canvasConfig, name) {
  return String(canvasConfig.tools?.[name] || name);
}

export function providerNodeToolName(canvasConfig, name) {
  if (canvasConfig.nodeToolMode === "tool") {
    return String(canvasConfig.nodeTools?.[name] || name);
  }
  return name;
}

export function missingCanvasCapabilities(canvasConfig) {
  if (canvasConfig.provider === "toonflow") return [];
  const missing = [];
  const tools = canvasConfig.tools || {};
  for (const name of REQUIRED_CANVAS_TOOLS) {
    // 未声明 tools 时按同名契约处理；显式声明后必须写全。
    if (Object.keys(tools).length > 0 && !(name in tools)) missing.push(name);
  }
  return missing;
}

export function describeCanvasProvider(project) {
  const canvas = canvasConfigOf(project);
  const safeMcp = sanitizeMcpConfig(canvas.mcp).mcp;
  return {
    provider: canvas.provider,
    label: canvas.label,
    workspace: canvas.workspace,
    board: canvas.board,
    server: safeMcp.server || null,
    transport: String(safeMcp.transport || "http"),
    endpoint: safeMcp.url || safeMcp.command || null,
    generation_submit: canvas.generationSubmit,
    capabilities: canvas.capabilities,
  };
}

export function mcpTokenOf(mcp = {}) {
  if (mcp.tokenEnv) return String(process.env[mcp.tokenEnv] || "");
  if (mcp.token) return String(mcp.token);
  return "";
}
