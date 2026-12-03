import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  canvasConfigOf,
  plaintextCredentialPaths,
  readProviderProfiles,
  sanitizeMcpConfig,
} from "./canvas-provider.mjs";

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
  const candidates = [...byId.values()].map((item, index) => {
    const { mcp, removed } = sanitizeMcpConfig(item.mcp || {});
    return {
      ...item,
      label: item.label || profileLabel(item.provider),
      mcp,
      ...(removed.length ? { credential_warnings: removed } : {}),
      index: index + 1,
      last_used_at: item.last_used_at || null,
      use_count: Number(item.use_count || 0),
    };
  });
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
    mcp: sanitizeMcpConfig(entry.mcp || {}).mcp,
    ...(entry.generation_submit ? { generation_submit: String(entry.generation_submit) } : {}),
    ...(entry.role ? { role: String(entry.role) } : {}),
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
  delete entry.credential_warnings;
  const index = registry.canvases.findIndex((item) => item.id === entry.id);
  if (index >= 0) registry.canvases[index] = entry;
  else registry.canvases.push(entry);
  registry.selection = { id: entry.id, selected_at: now };
  writeRegistry(registry);
  const warnings = selected.credential_warnings || [];
  return { ...entry, ...(warnings.length ? { credential_warnings: warnings } : {}) };
}

export function currentSelection() {
  const registry = readRegistry();
  if (!registry.selection?.id) return null;
  const item = registry.canvases.find((canvas) => canvas.id === registry.selection.id);
  if (!item) return null;
  const { mcp, removed } = sanitizeMcpConfig(item.mcp || {});
  return {
    ...item,
    mcp,
    ...(removed.length ? { credential_warnings: removed } : {}),
  };
}

/**
 * 检查项目里是否落盘了明文凭据。tokenEnv 只保存环境变量名，不算凭据。
 */
export function canvasCredentialProblems(project) {
  if (!project) return [];
  const problems = [];
  const inspect = (label, mcp) => {
    for (const item of plaintextCredentialPaths(mcp || {})) {
      problems.push(
        `${label} 存在明文凭据 ${item}。请改用 mcp.tokenEnv 指向环境变量，或把凭据放到本机提供商配置/环境变量中；不要写入项目文件。`,
      );
    }
  };
  const config = readJson(path.join(project, "00_producer/project.json"), null);
  inspect("project.json 的 canvas.mcp", config?.canvas?.mcp);
  inspect("project.json 的 toonflow.mcp", config?.toonflow?.mcp);
  const record = readJson(path.join(project, "00_producer/canvas-selection.json"), null);
  inspect("canvas-selection.json 的 mcp", record?.mcp);
  return [...new Set(problems)];
}

/**
 * 项目侧画布选择留痕。canvas 阶段必须能证明“这张画布是用户选过的”，
 * 并且与 project.json 当前绑定一致；文件存在本身不算通过。
 */
export function canvasSelectionProblems(project) {
  const file = path.join(project, "00_producer/canvas-selection.json");
  const record = readJson(file, null);
  if (!record || typeof record !== "object") {
    return [
      "缺少画布选择留痕 00_producer/canvas-selection.json：先运行 canvas_registry.mjs --menu 选择画布，再用 --apply 写入当前项目。",
    ];
  }
  const source = String(record.source || "").trim();
  if (source === "default") {
    return [
      "当前画布仍是默认值，未经用户选择：先运行 canvas_registry.mjs --menu 选择或添加画布，再执行 --apply --project <项目>。",
    ];
  }
  const canvas = canvasConfigOf(project);
  const problems = [];
  for (const key of ["provider", "workspace", "board"]) {
    const recorded = String(record[key] || "").trim();
    const current = String(canvas[key] || "").trim();
    if (recorded !== current) {
      problems.push(`画布选择留痕与当前项目不一致：${key} 记录=${recorded || "(空)"}，项目=${current || "(空)"}。重新执行 --apply 或修正项目绑定。`);
    }
  }
  const recordedServer = String(record.mcp?.server || "").trim();
  const currentServer = String(canvas.mcp?.server || "").trim();
  if (recordedServer !== currentServer) {
    problems.push(
      `画布选择留痕与当前项目不一致：mcp.server 记录=${recordedServer || "(空)"}，项目=${currentServer || "(空)"}。重新执行 --apply。`,
    );
  }
  const recordedGeneration = String(record.generation_submit || "mcp").trim();
  const currentGeneration = String(canvas.generationSubmit || "mcp").trim();
  if (recordedGeneration !== currentGeneration) {
    problems.push(
      `画布选择留痕与当前项目不一致：generation_submit 记录=${recordedGeneration}，项目=${currentGeneration}。重新执行 --apply。`,
    );
  }
  if (!record.applied_at && !record.selected_at) {
    problems.push("画布选择留痕缺少 selected_at/applied_at，无法证明本次加载已选择画布。重新执行 --apply。");
  }
  return problems;
}

export function applySelection(project, { force = false } = {}) {
  const selection = currentSelection();
  if (!selection) throw new Error("还没有选择画布。先运行 canvas_registry.mjs --menu 并选择或添加画布。");
  const { mcp: safeMcp, removed } = sanitizeMcpConfig(selection.mcp || {});
  const credentialWarnings = [...new Set([...(selection.credential_warnings || []), ...removed])];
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
      generation_submit: selection.generation_submit || current.generationSubmit || "mcp",
      ...(Object.keys(safeMcp).length ? { mcp: safeMcp } : {}),
    },
    toonflow: {
      ...(config.toonflow || {}),
      workspace: selection.workspace,
      canvas: selection.board,
    },
  };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  const record = {
    ...selection,
    mcp: safeMcp,
    source: "registry-apply",
    applied_at: new Date().toISOString(),
    ...(credentialWarnings.length ? { credential_warnings: credentialWarnings } : {}),
  };
  fs.writeFileSync(
    path.join(project, "00_producer/canvas-selection.json"),
    `${JSON.stringify(record, null, 2)}\n`,
    "utf8",
  );
  return { ...record, workspace_absolute: workspace };
}
