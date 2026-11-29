import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 画布创作层同步状态。
 *
 * 分镜以文本节点发布到 Toonflow 画布，正文落在
 * <workspace>/assets/<nodeId>/content.md。用户可能直接在画布上改，
 * 因此生成前必须能判断“画布比本地分镜新”，否则会拿旧 JSON 去生成。
 */
export const SYNC_FILE = "04_storyboard/.canvas-sync.json";
export const MTIME_TOLERANCE_MS = 3000;

export function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function hashFile(file) {
  if (!fs.existsSync(file)) return null;
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** 画布发布的是镜头，不是整份分镜文件；封印、标题等顶层字段变化不该算改分镜。 */
export function hashShots(board) {
  const shots = (Array.isArray(board) ? board : board?.shots) || [];
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(shots))
    .digest("hex");
}

export function syncFileOf(project) {
  return path.join(project, SYNC_FILE);
}

export function readBoardSync(project) {
  return readJson(syncFileOf(project), null);
}

export function boardNodesOf(manifest) {
  return (manifest?.nodes || []).filter((node) => node?.kind === "board");
}

export function readNodeText(workspace, node) {
  const relative = node?.content_path || path.join("assets", node?.node_id || "", "content.md");
  const file = path.resolve(workspace, relative);
  if (!fs.existsSync(file)) return { file, text: null };
  return { file, text: fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") };
}

/**
 * 只读本地文件，不连 Toonflow。--status / 生成前闸门都走这里。
 */
export function canvasBoardState(project) {
  const manifest = readBoardSync(project);
  if (!manifest) return { manifest: null };

  const workspace = path.resolve(project, manifest.workspace || "toonflow");
  const boardFile = path.join(project, "04_storyboard/storyboard.json");
  const board = readJson(boardFile, { shots: [] });
  const shots = (Array.isArray(board) ? board : board.shots) || [];
  const episodeKeys = new Set(
    shots.map((shot) => {
      const value = shot.episode_id;
      if (value === undefined || value === null || value === "") return "ALL";
      return /^\d+$/.test(String(value))
        ? `E${String(value).padStart(2, "0")}`
        : String(value);
    }),
  );
  const pushedAt = Date.parse(manifest.pushed_at || "");
  const dirty = [];
  const missing = [];

  for (const node of boardNodesOf(manifest)) {
    const { file, text } = readNodeText(workspace, node);
    if (text === null) {
      missing.push({ label: node.label, file });
      continue;
    }
    const mtime = fs.statSync(file).mtimeMs;
    const known = Number(node.mtime_ms) || pushedAt;
    const sha256 = hashFile(file);
    // 新版清单记录内容哈希：只有正文真的变了才算画布有修改，避免编辑器
    // 自动保存/同内容重写只刷新 mtime 就触发“拒绝覆盖”。老清单没有哈希时
    // 仍按 mtime 兜底。
    const dirtyByHash = node.sha256 ? sha256 !== node.sha256 : null;
    const dirtyByMtime =
      Number.isFinite(known) && mtime > known + MTIME_TOLERANCE_MS;
    if (dirtyByHash === true || (dirtyByHash === null && dirtyByMtime)) {
      dirty.push({ label: node.label, node_id: node.node_id, mtime, file });
    }
  }

  const covered = new Set(boardNodesOf(manifest).map((node) => String(node.key)));
  const uncovered = [...episodeKeys].filter((key) => !covered.has(key));
  const currentHash = hashFile(boardFile);
  // 分镜封印只改顶层 channel_contract，不动镜头。整文件 hash 会因此变化，
  // 但画布发布的是镜头，不能把“补章”误判成“本地分镜改过”。
  const currentShotsHash = hashShots(board);
  const localChanged = manifest.storyboard_shots_hash
    ? manifest.storyboard_shots_hash !== currentShotsHash
    : Boolean(manifest.storyboard_hash) && manifest.storyboard_hash !== currentHash;

  return {
    manifest,
    workspace,
    boardFile,
    shots,
    pushedAt,
    dirty,
    missing,
    uncovered,
    localChanged,
    currentHash,
    currentShotsHash,
  };
}

/**
 * 生成前闸门：画布上有未回写的分镜修改就阻断。
 * 未发布也必须先 push；路线 B/C 可以不使用生成模型，但仍需可读、可回写的分镜。
 */
export function assertCanvasBoardFresh(project, { context = "生成" } = {}) {
  const state = canvasBoardState(project);
  if (!state.manifest) {
    throw new Error(
      `分镜尚未发布到画布，${context}前无法人工核对。` +
        `先运行：node scripts/sync_canvas.mjs --project "${project}" --push`,
    );
    return state;
  }
  if (state.dirty.length > 0) {
    const preview = state.dirty
      .slice(0, 5)
      .map((item) => `  - ${item.label}（${path.basename(item.file)}）`)
      .join("\n");
    throw new Error(
      `画布分镜在 ${state.manifest.pushed_at} 之后被修改过，${context}前必须先回写：\n` +
        `${preview}${state.dirty.length > 5 ? `\n  …共 ${state.dirty.length} 个节点` : ""}\n` +
        "运行：node scripts/sync_canvas.mjs --project <项目> --pull",
    );
  }
  if (state.missing.length > 0) {
    throw new Error(
      `${state.missing.length} 个分镜节点找不到正文文件，画布与本地不一致：` +
        state.missing.map((item) => item.label).join("、"),
    );
  }
  if (state.localChanged) {
    throw new Error(
      "本地 storyboard.json 在最近一次 push 后改过，画布上仍是旧分镜。" +
        "重新 push 让画布与本地一致后再继续。\n" +
        `运行：node scripts/sync_canvas.mjs --project "${project}" --push`,
    );
  }
  if (state.uncovered.length > 0) {
    throw new Error(
      `这些集没有分镜节点：${state.uncovered.join("、")}。重新 push 补齐后再继续。`,
    );
  }
  return state;
}
