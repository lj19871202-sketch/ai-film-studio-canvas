import fs from "node:fs";
import path from "node:path";
import { canvasConfigOf } from "./canvas-provider.mjs";

/**
 * 一个项目只能绑定一张 Toonflow 画布。所有会建节点或生成媒体的脚本都必须
 * 通过这里解析画布名，避免资产与首帧落到不同画布。
 */
export function readProjectJson(project) {
  const file = path.join(project, "00_producer/project.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function nonEmptyCanvases(workspace) {
  if (!workspace || !fs.existsSync(workspace)) return [];
  return fs
    .readdirSync(workspace)
    .filter((name) => name.toLowerCase().endsWith(".json"))
    .flatMap((file) => {
      try {
        const data = JSON.parse(
          fs.readFileSync(path.join(workspace, file), "utf8").replace(/^\uFEFF/, ""),
        );
        const nodes = Array.isArray(data.nodes) ? data.nodes.length : 0;
        return nodes > 0 ? [{ file, name: file.replace(/\.json$/i, ""), nodes }] : [];
      } catch {
        return [];
      }
    });
}

export function assertNoCanvasSplit({ canvas, workspace, archived = [] }) {
  const archivedSet = new Set(archived);
  const others = nonEmptyCanvases(workspace).filter(
    (item) => item.name !== canvas && !archivedSet.has(item.name),
  );
  if (others.length === 0) return;
  throw new Error(
    `发现同一故事已分散到多张画布，拒绝继续生成：\n` +
      others.map((item) => `  - ${item.name}（${item.nodes} 节点）`).join("\n") +
      `\n主画布是 "${canvas}"。先把其他画布内容并入主画布或清空，再重跑；` +
      `可用 node scripts/audit_canvases.mjs --project <项目> 查看明细。`,
  );
}

export function resolveCanvasName({
  project,
  cliCanvas,
  defaultName = "ai-film-studio-canvas",
  workspace,
}) {
  const bound = String(canvasConfigOf(project).board || "").trim();
  const requested = cliCanvas ? String(cliCanvas).trim() : "";

  if (requested) {
    if (bound && requested !== bound) {
      throw new Error(
        `画布冲突：项目已绑定 "${bound}"，本次传入 --canvas "${requested}"。\n` +
          "同一故事的资产、首帧和视频必须留在同一张画布；如需换画布，先修改 project.json 的 toonflow.canvas。",
      );
    }
    return requested;
  }
  if (bound) return bound;

  const existing = nonEmptyCanvases(workspace);
  if (existing.length === 1) {
    console.log(
      `画布自动绑定：工作区只有一张非空画布 "${existing[0].name}"（${existing[0].nodes} 节点）。`,
    );
    return existing[0].name;
  }
  if (existing.length > 1) {
    throw new Error(
      `工作区存在多张非空画布，项目尚未绑定，拒绝自动选择：\n` +
        existing.map((item) => `  - ${item.name}（${item.nodes} 节点）`).join("\n") +
        `\n先确认哪张是主画布，把名字写入 project.json 的 toonflow.canvas，再重跑。`,
    );
  }
  return defaultName;
}

export function canvasBindingOf(project) {
  const canvas = canvasConfigOf(project);
  return {
    provider: canvas.provider,
    canvas: canvas.board || null,
    workspace: canvas.workspace || null,
    archived: canvas.archived,
  };
}

export function resolveWorkspacePath(project, workspace) {
  const value = String(workspace || "").trim();
  if (!value) return path.join(project, "toonflow");
  return path.isAbsolute(value) ? value : path.resolve(project, value);
}

/**
 * 首次使用时把画布名写进 project.json，后续所有脚本都读同一绑定。
 * 已有不同绑定时不覆盖，直接报错，避免一次误传参数把项目切走。
 */
export function ensureCanvasBinding({ project, canvas, workspace }) {
  const file = path.join(project, "00_producer/project.json");
  if (!fs.existsSync(file)) return;
  const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const current = canvasConfigOf(project);
  const currentCanvas = String(current.board || "").trim();
  if (currentCanvas && currentCanvas !== canvas) {
    throw new Error(
      `画布冲突：项目已绑定 "${currentCanvas}"，本次解析为 "${canvas}"。\n` +
        "同一故事的资产、首帧和视频必须留在同一张画布；如需换画布，先修改 project.json 的 toonflow.canvas。",
    );
  }

  const relativeWorkspace = path.relative(project, workspace).replaceAll("\\", "/");
  const workspaceValue =
    fs.existsSync(path.join(project, "00_producer/project.json")) &&
    path.resolve(workspace) === path.resolve(path.join(project, "toonflow"))
      ? "toonflow"
      : relativeWorkspace && !relativeWorkspace.startsWith("..") && !path.isAbsolute(relativeWorkspace)
      ? relativeWorkspace
      : workspace;
  const board = currentCanvas || canvas;
  const next = {
    ...config,
    canvas: {
      ...(config.canvas || {}),
      provider: current.provider,
      workspace: workspaceValue,
      board,
    },
    // 兼容旧脚本与旧项目：toonflow 字段保留为镜像，但不再是唯一真源。
    toonflow: {
      ...(config.toonflow || {}),
      workspace: workspaceValue,
      canvas: board,
    },
  };
  if (JSON.stringify(next) !== JSON.stringify(config)) {
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  }
  return next.canvas;
}
