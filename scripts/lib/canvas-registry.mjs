import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canvasConfigOf, readProviderProfiles } from "./canvas-provider.mjs";

const BUILTIN_ID = "toonflow-default";

export function registryFile() {
  return (
    process.env.AI_FILM_CANVAS_REGISTRY ||
    path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "canvas-registry.json")
  );
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

export function readRegistry() {
  const data = readJson(registryFile(), null);
  const registry = data && typeof data === "object" ? data : {};
  return {
    version: 1,
    canvases: Array.isArray(registry.canvases) ? registry.canvases : [],
    selection: registry.selection || null,
  };
}

export function writeRegistry(registry) {
  const file = registryFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
  return file;
}

function sanitizeMcp(mcp = {}) {
  const clean = { ...mcp };
  delete clean.token;
  if (clean.headers && typeof clean.headers === "object") {
    clean.headers = { ...clean.headers };
    delete clean.headers.Authorization;
    delete clean.headers.authorization;
  }
  return clean;
}

function builtinCandidate() {
  return {
    id: BUILTIN_ID,
    label: "Toonflow 本地（默认）",
    provider: "toonflow",
    workspace: "toonflow",
    board: "ai-film-studio-canvas",
    mcp: {},
    builtin: true,
  };
}

function profileLabel(provider) {
  const profile = readProviderProfiles()[provider];
  return profile?.label || provider;
}

export function listCandidates() {
  const registry = readRegistry();
  const byId = new Map(registry.canvases.map((item) => [item.id, item]));
  if (!byId.has(BUILTIN_ID)) byId.set(BUILTIN_ID, builtinCandidate());
  const candidates = [...byId.values()].map((item, index) => ({
    ...item,
    label: item.label || profileLabel(item.provider),
    mcp: sanitizeMcp(item.mcp || {}),
    index: index + 1,
    last_used_at: item.last_used_at || null,
    use_count: Number(item.use_count || 0),
  }));
  candidates.sort((left, right) => {
    const leftTime = left.last_used_at ? Date.parse(left.last_used_at) : 0;
    const rightTime = right.last_used_at ? Date.parse(right.last_used_at) : 0;
    if (leftTime !== rightTime) return rightTime - leftTime;
    if (left.builtin !== right.builtin) return left.builtin ? 1 : -1;
    return left.label.localeCompare(right.label, "zh-CN");
  });
  candidates.forEach((item, index) => {
    item.index = index + 1;
  });
  return { registry, candidates };
}

export function addCanvas(entry) {
  const registry = readRegistry();
  const id = String(entry.id || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    throw new Error("画布 ID 只能包含字母、数字、点、下划线和短横线。");
  }
  const next = {
    id,
    label: String(entry.label || id).trim(),
    provider: String(entry.provider || "toonflow").trim(),
    workspace: String(entry.workspace || "toonflow").trim(),
    board: String(entry.board || "ai-film-studio-canvas").trim(),
    mcp: sanitizeMcp(entry.mcp || {}),
    created_at: entry.created_at || new Date().toISOString(),
    last_used_at: entry.last_used_at || null,
    use_count: Number(entry.use_count || 0),
  };
  const index = registry.canvases.findIndex((item) => item.id === id);
  if (index >= 0) registry.canvases[index] = next;
  else registry.canvases.push(next);
  writeRegistry(registry);
  return next;
}

export function selectCanvas(idOrIndex) {
  const { registry, candidates } = listCandidates();
  const key = String(idOrIndex || "").trim();
  const byIndex = /^\d+$/.test(key) ? candidates.find((item) => item.index === Number(key)) : null;
  const selected = byIndex || candidates.find((item) => item.id === key);
  if (!selected) throw new Error(`找不到画布候选：${key}。先运行 canvas_registry.mjs --menu 查看候选。`);
  const now = new Date().toISOString();
  const entry = {
    ...selected,
    last_used_at: now,
    use_count: Number(selected.use_count || 0) + 1,
  };
  delete entry.index;
  delete entry.builtin;
  const index = registry.canvases.findIndex((item) => item.id === entry.id);
  if (index >= 0) registry.canvases[index] = entry;
  else registry.canvases.push(entry);
  registry.selection = { id: entry.id, selected_at: now };
  writeRegistry(registry);
  return entry;
}

export function currentSelection() {
  const registry = readRegistry();
  if (!registry.selection?.id) return null;
  return registry.canvases.find((item) => item.id === registry.selection.id) || null;
}

export function applySelection(project, { force = false } = {}) {
  const selection = currentSelection();
  if (!selection) throw new Error("还没有选择画布。先运行 canvas_registry.mjs --menu 并选择或添加画布。");
  const file = path.join(project, "00_producer/project.json");
  if (!fs.existsSync(file)) throw new Error(`找不到项目配置：${file}`);
  const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const current = canvasConfigOf(project);
  const different =
    current.provider !== selection.provider ||
    current.workspace !== selection.workspace ||
    current.board !== selection.board;
  if (different && !force) {
    throw new Error(
      `项目已绑定画布 ${current.provider}/${current.workspace}/${current.board}，` +
        `与本次选择 ${selection.provider}/${selection.workspace}/${selection.board} 不同。` +
        "确认要切换请加 --force。",
    );
  }
  const workspace = path.isAbsolute(selection.workspace)
    ? selection.workspace
    : path.resolve(project, selection.workspace);
  fs.mkdirSync(workspace, { recursive: true });
  if (selection.provider === "toonflow") {
    const canvasFile = path.join(workspace, `${selection.board}.json`);
    if (!fs.existsSync(canvasFile)) {
      fs.writeFileSync(
        canvasFile,
        `${JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }, null, 2)}\n`,
        "utf8",
      );
    }
  }
  const next = {
    ...config,
    canvas: {
      ...(config.canvas || {}),
      provider: selection.provider,
      workspace: selection.workspace,
      board: selection.board,
      ...(selection.mcp && Object.keys(selection.mcp).length ? { mcp: selection.mcp } : {}),
    },
    toonflow: {
      ...(config.toonflow || {}),
      workspace: selection.workspace,
      canvas: selection.board,
    },
  };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "00_producer/canvas-selection.json"),
    `${JSON.stringify({ ...selection, applied_at: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  return { ...selection, workspace_absolute: workspace };
}
