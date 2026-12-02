import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
    mcp: { ...(base.mcp || {}), ...(own.mcp || {}) },
    tools,
    nodeTools,
    nodeToolMode: String(own.nodeToolMode || base.nodeToolMode || "subcommand"),
    envelope: String(own.envelope || base.envelope || (provider === "toonflow" ? "toonflow" : "direct")),
    targetMode: String(own.targetMode || base.targetMode || (provider === "toonflow" ? "toonflow" : "flat")),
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
  return {
    provider: canvas.provider,
    label: canvas.label,
    workspace: canvas.workspace,
    board: canvas.board,
    transport: String(canvas.mcp.transport || "http"),
    endpoint: canvas.mcp.url || canvas.mcp.command || null,
    capabilities: canvas.capabilities,
  };
}

export function mcpTokenOf(mcp = {}) {
  if (mcp.token) return String(mcp.token);
  if (mcp.tokenEnv) return String(process.env[mcp.tokenEnv] || "");
  return "";
}
