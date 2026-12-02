#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import {
  canvasBindingOf,
  ensureCanvasBinding,
  resolveCanvasName,
  resolveWorkspacePath,
} from "./lib/canvas-binding.mjs";
import {
  boardNodesOf,
  canvasBoardState,
  hashFile,
  hashShots,
  readBoardSync,
  readJson,
  readNodeText,
  syncFileOf,
  writeJson,
} from "./lib/canvas-board.mjs";
import { channelGate, storyboardContractProblems } from "./lib/channel-gate.mjs";
import { findRetiredCanvasNodes } from "./lib/canvas-cleanup.mjs";
import { creationGateProblems } from "./lib/creation-gates.mjs";
import { enforceDirectingGates } from "./lib/directing-gates.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help) {
  console.log(`用法：node scripts/sync_canvas.mjs --project <项目目录> [--push|--pull|--status] [选项]

把故事、剧本、分镜发布到项目绑定的同一张 Toonflow 画布，并把画布上
人工改过的分镜回写到 04_storyboard/storyboard.json。

  --push          本地 → 画布（默认会阻止覆盖画布上未回写的修改）
  --pull          画布 → 本地（先备份 storyboard.json）
  --status        只读检查同步状态，不连 Toonflow
  --prune         删除撤镜生成节点、旧创作节点和预检探针
  --delete-node <id,...>  一并删除指定节点
  --draft         已移除；草稿只能加 --dry-run 查看，不发布到画布
  --force         冲突时强制覆盖
  --dry-run       只打印将要发布/回收的节点，不删除
  --no-focus      push 后不自动移动视图
  --workspace <目录>   Toonflow 工作区
  --canvas <名称>      画布名
  --timeout <秒>       单次 MCP 调用超时，默认 60 秒
  --json          只输出结构化结果

push 成功后默认回收已撤镜的首帧、视频和参考节点；只删画布节点，
不删本地图片、视频、take。--prune 可单独预览或执行同一套清理。`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/sync_canvas.mjs --project <项目目录> [--push|--pull|--status] [选项]

把故事、剧本、分镜发布到项目绑定的同一张 Toonflow 画布，并把画布上
人工改过的分镜回写到 04_storyboard/storyboard.json。

  --push          本地 → 画布（默认会阻止覆盖画布上未回写的修改）
  --pull          画布 → 本地（先备份 storyboard.json）
  --status        只读检查同步状态，不连 Toonflow
  --prune         删除撤镜生成节点、旧创作节点和预检探针
  --delete-node <id,...>  一并删除指定节点（清理旧画布残留）
  --force         冲突时强制覆盖
  --draft         已移除；草稿只能加 --dry-run 查看，不发布到画布
  --dry-run       只打印将要发布/回收的节点，不删除
  --no-focus      push 后不自动把视图移到创作区
  --workspace <目录>   Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>      画布名，默认读 project.json 的 toonflow.canvas
  --timeout <秒>       单次 MCP 调用超时，默认 60 秒
  --json          只输出结构化结果

分镜节点按集发布：STORY · 故事与设定 / SCRIPT · E01 · 剧本 /
BOARD · E01 · 分镜。改 BOARD 节点里的 json 代码块后跑 --pull。`);
  process.exit(1);
}

const mode = args.push
  ? "push"
  : args.pull
    ? "pull"
    : args.prune
      ? "prune"
    : args.print || args["dry-run"]
      ? "push"
      : "status";
const boardFile = path.join(project, "04_storyboard/storyboard.json");
const configFile = path.join(project, "00_producer/project.json");

if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  process.exit(1);
}

const board = readJson(boardFile, {});
const shots = (Array.isArray(board) ? board : board.shots) || [];
if (shots.length === 0) {
  console.error(
    "storyboard.json 没有镜头，暂不发布。先完成阶段 4 分镜；空分镜发布到画布会得到一个没有内容的空节点。",
  );
  process.exit(1);
}

if (mode === "push" && !args["dry-run"] && args.draft) {
  console.error("--draft 不能发布正式分镜节点。草稿预览请加 --dry-run；正式发布先完成渠道、复审和衔接校验。");
  process.exit(1);
}
// 分镜一旦上画布就会被当成定稿去排首帧和视频。创作、渠道与衔接
// 报告都必须是当前版本，不能用 --draft 把缺章分镜变成可生成输入。
if (mode === "push" && !args["dry-run"]) {
  const gate = channelGate(project);
  if (!gate.confirmed) {
    console.error(
      `输出渠道未确认（缺：${gate.missing.join("、") || "路线/模型"}）：分镜发布前必须先选定路线与模型。\n` +
        `  node scripts/plan_channels.mjs --project "${project}"\n` +
        "只查看草稿请加 --dry-run；正式发布前必须确认渠道。",
    );
    process.exit(2);
  }
  const stale = storyboardContractProblems(board, readJson(configFile, {}), project);
  if (stale.length) {
    console.error(
      `分镜与渠道未对齐：\n${stale.map((item) => `- ${item}`).join("\n")}\n` +
        "先按当前模型复审分镜，再跑 seal_storyboard.mjs。",
    );
    process.exit(2);
  }
  const config = readJson(configFile, {});
  const creation = creationGateProblems(project, config);
  for (const item of creation.warnings) console.warn(`提示：${item}`);
  if (creation.problems.length) {
    console.error(`创作层闸门未通过，不能发布分镜：\n${creation.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
  const directing = enforceDirectingGates(project, shots, { context: "发布分镜" });
  for (const item of directing.warnings) console.warn(`提示：${item}`);
  if (directing.problems.length) {
    console.error(`导演闸门未通过，不能发布分镜：\n${directing.problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
}
const title = String(board.title || path.basename(project));
const binding = canvasBindingOf(project);
// 只读/预览模式不能创建目录：--status、--dry-run、--print、--prune --dry-run
// 都应在没有 Toonflow 工作区时也能跑。
const readOnly =
  mode === "status" || Boolean(args["dry-run"]) || Boolean(args.print);
const workspace = path.resolve(
  String(args.workspace || resolveWorkspacePath(project, binding.workspace)),
);
let canvasName;
try {
  canvasName = resolveCanvasName({ project, cliCanvas: args.canvas, workspace });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const callTimeoutMs = args.timeout
  ? Number(args.timeout) * 1000
  : Number(process.env.TOONFLOW_MCP_TIMEOUT_MS || 60000);
if (!Number.isFinite(callTimeoutMs) || callTimeoutMs < 5000) {
  console.error("--timeout 必须是大于等于 5 的秒数。");
  process.exit(1);
}
const progress = (message) => {
  const line = `[画布] ${message}`;
  if (args.json) console.error(line);
  else console.log(line);
};
const cell = (value) =>
  String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, "<br>");
const episodeKey = (shot) => {
  const value = shot.episode_id;
  if (value === undefined || value === null || value === "") return "ALL";
  return /^\d+$/.test(String(value))
    ? `E${String(value).padStart(2, "0")}`
    : String(value);
};
const episodeValue = (key) =>
  key === "ALL" ? null : /^E\d+$/.test(key) ? Number(key.slice(1)) : key;

function episodeSort(left, right) {
  const a = Number(left);
  const b = Number(right);
  if (Number.isFinite(a) && Number.isFinite(b)) return a - b;
  return String(left).localeCompare(String(right), "zh-CN", { numeric: true });
}

function chunkShots(list, max = 20) {
  const chunks = [];
  let current = [];
  for (const shot of list) {
    const last = current[current.length - 1];
    if (
      current.length >= max &&
      shot.segment_id !== last?.segment_id
    ) {
      chunks.push(current);
      current = [];
    }
    current.push(shot);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function storyEntry() {
  const premise =
    readText("01_story/premise-card.md") || readText("01_story/premise.md");
  const skeleton = readText("01_story/skeleton.md");
  if (!premise && !skeleton) return null;
  return {
    kind: "story",
    key: "STORY",
    label: "STORY · 故事与设定",
    text: [
      `# ${title} · 故事与设定`,
      "",
      "> 本节点是只读展示。要改故事或设定，直接告诉 agent；由它重写剧本和分镜后重新 push。",
      "",
      premise || "",
      skeleton ? `\n---\n\n## 结构骨架\n\n${skeleton}` : "",
    ]
      .join("\n")
      .trimEnd(),
  };
}

function scriptEntries() {
  const dir = path.join(project, "02_script/episodes");
  if (fs.existsSync(dir)) {
    const files = fs
      .readdirSync(dir)
      .filter((name) => /^E\d+.*\.md$/i.test(name))
      .sort((left, right) =>
        left.localeCompare(right, "zh-CN", { numeric: true }),
      );
    if (files.length > 0) {
      return files.map((name) => ({
        kind: "script",
        key: name.replace(/\.md$/i, ""),
        label: `SCRIPT · ${name.replace(/\.md$/i, "")} · 剧本`,
        text: [
          `# ${name.replace(/\.md$/i, "")} · 剧本`,
          "",
          "> 本节点是只读展示。要改台词，回到剧本阶段修改；分镜只消费定稿台词。",
          "",
          fs.readFileSync(path.join(dir, name), "utf8").replace(/^\uFEFF/, ""),
        ].join("\n"),
      }));
    }
  }

  const script = readJson(path.join(project, "02_script/script.json"), { lines: [] });
  const lines = (Array.isArray(script) ? script : script.lines) || [];
  if (lines.length === 0) return [];
  const grouped = new Map();
  for (const line of lines) {
    const key = `E${String(line.episode_id ?? 1).padStart(2, "0")}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(line);
  }
  return [...grouped.keys()].sort(episodeSort).map((key) => ({
    kind: "script",
    key,
    label: `SCRIPT · ${key} · 剧本`,
    text: [
      `# ${key} · 剧本`,
      "",
      "> 本节点是只读展示。要改台词，回到剧本阶段修改。",
      "",
      ...grouped
        .get(key)
        .map(
          (line) =>
            `- **${line.line_id}** ${line.character || "旁白"}：${line.text || ""}`,
        ),
    ].join("\n"),
  }));
}

function boardEntry(key, chunk, index, total) {
  const first = chunk[0].shot_id;
  const last = chunk[chunk.length - 1].shot_id;
  const seconds = chunk.reduce(
    (sum, shot) => sum + (Number(shot.duration) || 0),
    0,
  );
  const part = total > 1 ? ` ${index + 1}/${total}` : "";
  const label =
    total > 1
      ? `BOARD · ${key} · 分镜 ${index + 1}/${total}`
      : `BOARD · ${key} · 分镜`;
  const table = [
    "| 镜头 | 段 | 时长 | 景别 / 运镜 | 动作 | 台词 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...chunk.map((shot) =>
      [
        shot.shot_id,
        shot.segment_id || "",
        Number(shot.duration) || 0,
        `${shot.shot_size || ""} / ${shot.camera_move || shot.camera || ""}`,
        shot.action || shot.story_goal || "",
        shot.subtitle || "",
      ]
        .map(cell)
        .join(" | ")
        .replace(/^/, "| ")
        .concat(" |"),
    ),
  ].join("\n");
  const payload = {
    episode_id: episodeValue(key),
    shots: chunk,
  };
  return {
    kind: "board",
    key,
    label,
    text: [
      `# ${key} · 分镜${part}（${first}–${last} · ${chunk.length} 镜 / ${seconds.toFixed(1)}s）`,
      "",
      "> 表格只供阅读；回写以 JSON 为准。改下面的 json 后保存，再运行：",
      `> \`node scripts/sync_canvas.mjs --project "${project}" --pull\``,
      "> 不要改 shot_id 的格式；删除镜头就从数组里删掉，新增镜头补完整字段。",
      "",
      table,
      "",
      "```json",
      JSON.stringify(payload, null, 2),
      "```",
    ].join("\n"),
  };
}

function readText(relative) {
  const file = path.join(project, relative);
  if (!fs.existsSync(file)) return "";
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trimEnd();
}

function desiredEntries() {
  const entries = [];
  const story = storyEntry();
  if (story) entries.push(story);
  entries.push(...scriptEntries());

  const keys = [];
  const grouped = new Map();
  for (const shot of shots) {
    const key = episodeKey(shot);
    if (!grouped.has(key)) {
      grouped.set(key, []);
      keys.push(key);
    }
    grouped.get(key).push(shot);
  }
  for (const key of keys) {
    const chunks = chunkShots(grouped.get(key));
    chunks.forEach((chunk, index) =>
      entries.push(boardEntry(key, chunk, index, chunks.length)),
    );
  }
  return entries;
}

const entries = desiredEntries();

if (mode === "status") {
  const state = canvasBoardState(project);
  if (!state.manifest) {
    console.log("画布同步：尚未发布（04_storyboard/.canvas-sync.json 不存在）。");
    process.exit(args.json ? 0 : 2);
  }
  const pending =
    state.dirty.length > 0 ||
    state.missing.length > 0 ||
    state.uncovered.length > 0 ||
    state.localChanged;
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          canvas: state.manifest.canvas,
          pushed_at: state.manifest.pushed_at,
          pulled_at: state.manifest.pulled_at || null,
          nodes: boardNodesOf(state.manifest).length,
          dirty: state.dirty.map((item) => item.label),
          missing: state.missing.map((item) => item.label),
          uncovered: state.uncovered,
          local_changed: state.localChanged,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`画布：${state.manifest.canvas}（${state.workspace}）`);
    console.log(`分镜节点：${boardNodesOf(state.manifest).length} 个`);
    console.log(`最近 push：${state.manifest.pushed_at}`);
    console.log(`最近 pull：${state.manifest.pulled_at || "未回写过"}`);
    if (state.dirty.length > 0) {
      console.log(`画布有 ${state.dirty.length} 个节点被修改：`);
      for (const item of state.dirty) console.log(`  - ${item.label}`);
      console.log("处理：node scripts/sync_canvas.mjs --project <项目> --pull");
    }
    if (state.missing.length > 0) {
      console.log(`缺正文文件：${state.missing.map((item) => item.label).join("、")}`);
    }
    if (state.uncovered.length > 0) {
      console.log(`未发布到画布的集：${state.uncovered.join("、")}（重新 push）`);
    }
    if (state.localChanged) {
      console.log("本地 storyboard.json 在 push 后改过，画布是旧版；定稿后重新 push。");
    }
    if (!pending) console.log("状态：已同步，无待处理修改。");
  }
  process.exit(pending && !args.json ? 2 : 0);
}

if (mode === "push") {
  const state = canvasBoardState(project);
  if (state.manifest && state.dirty.length > 0 && !args.force) {
    console.error(
      `拒绝覆盖：画布上有 ${state.dirty.length} 个分镜节点在最近 push 后被修改。\n` +
        state.dirty.map((item) => `  - ${item.label}`).join("\n") +
        "\n先 --pull 回写；确认要丢弃画布修改时再加 --force。",
    );
    process.exit(2);
  }
}

if (args.print) {
  const needle = String(args.print);
  const hit = entries.find((entry) => entry.label.includes(needle));
  if (!hit) {
    console.error(`没有匹配 "${needle}" 的创作节点。`);
    process.exit(1);
  }
  console.log(hit.text);
  process.exit(0);
}

// dry-run 只预览 push；prune 的 dry-run 在 prune 分支里执行。
if (args["dry-run"] && mode === "push") {
  const rows = entries.map((entry, index) => {
    const col = index % 4;
    const row = Math.floor(index / 4);
    return {
      label: entry.label,
      kind: entry.kind,
      chars: entry.text.length,
      position: { x: -2400 + col * 350, y: 80 + row * 320 },
    };
  });
  if (args.json) {
    console.log(JSON.stringify({ canvas: canvasName, workspace, entries: rows }, null, 2));
  } else {
    console.log(`画布：${canvasName}（${workspace}）`);
    console.log(`将发布 ${rows.length} 个创作节点：`);
    for (const row of rows) {
      console.log(
        `  ${row.label}  ${row.chars} 字  (${row.position.x}, ${row.position.y})`,
      );
    }
  }
  process.exit(0);
}

const client = createCanvasClient({ project });
const rawCall = client.call.bind(client);
client.call = (name, callArgs, target, timeout) =>
  rawCall(name, callArgs, target, timeout || callTimeoutMs);
if (!readOnly && !fs.existsSync(workspace)) ensureDir(workspace);

async function listAllNodes(canvasTarget) {
  const projectFile = path.join(workspace, `${canvasName}.json`);
  const fromDisk = () => {
    if (!fs.existsSync(projectFile)) return [];
    try {
      const json = readJson(projectFile, { nodes: [] });
      return (json.nodes || []).map((node) => {
        const label = String(node.label || node.data?.label || "").trim();
        return label ? { ...node, label } : null;
      }).filter(Boolean);
    } catch {
      return [];
    }
  };
  const mergeLabels = (live, disk) => {
    const diskLabels = new Map(disk.map((node) => [node.id, node.label]));
    return live.map((node) => ({
      ...node,
      label: String(node.label || diskLabels.get(node.id) || "").trim(),
    }));
  };
  const nodes = [];
  let cursor;
  const seenCursors = new Set();
  progress("读取画布节点清单");
  for (let page = 0; page < 50; page += 1) {
    const result = await client.call(
      "findCanvasNodes",
      { limit: 100, ...(cursor ? { cursor } : {}) },
      canvasTarget,
    );
    nodes.push(...(result.nodes || []));
    if (!result.hasMore || !result.nextCursor) break;
    if (seenCursors.has(result.nextCursor)) {
      throw new Error(
        `findCanvasNodes 分页游标重复（第 ${page + 1} 页），已停止同步，避免无限等待。` +
          "请把 Toonflow 主窗口保持可见后重试。",
      );
    }
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  progress(`画布节点 ${nodes.length} 个`);
  if (nodes.length > 0) {
    const normalized = mergeLabels(nodes, fromDisk());
    // findCanvasNodes 本身就不返回 label：只要每个节点都能从画布文件补到标签，
    // 就不再逐节点查详情（20 个一批，几十个节点会拖到十几秒）。
    if (normalized.every((node) => node.label)) return normalized;
    try {
      const detailed = [];
      for (let index = 0; index < nodes.length; index += 20) {
        progress(`补读节点标签 ${index + 1}-${Math.min(index + 20, nodes.length)}/${nodes.length}`);
        const batch = nodes.slice(index, index + 20);
        const result = await client.call(
          "getCanvasNodes",
          {
            nodeIds: batch.map((node) => node.id),
            fields: ["label", "type", "position", "data"],
            dataKeys: ["label"],
          },
          canvasTarget,
        );
        const byId = new Map((result.nodes || []).map((node) => [node.id, node]));
        for (const node of batch) {
          const full = byId.get(node.id) || {};
          detailed.push({
            ...node,
            ...full,
            label: String(full.label || full.data?.label || "").trim(),
          });
        }
      }
      if (detailed.some((node) => node.label)) return detailed;
    } catch {}
    return normalized;
  }
  return fromDisk().length > 0 ? fromDisk() : nodes;
}

async function setText(canvasTarget, nodeId, text, label) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await client.call(
        "nodeTools",
        { nodeId, name: "node:setText", args: { text } },
        canvasTarget,
      );
      progress(`已写入 ${label}（${text.length} 字）`);
      return;
    } catch (error) {
      if (!/尚未加载|未就绪|not loaded|not ready/i.test(error.message)) throw error;
      await sleep(400);
    }
  }
  throw new Error(
    `${label}：文本节点一直未就绪。请在 Toonflow 中滚动到该节点后重试。`,
  );
}

function extraDeleteIds() {
  return String(args["delete-node"] || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function deleteCanvasNodes(canvasTarget, removable) {
  for (let index = 0; index < removable.length; index += 64) {
    await client.call(
      "deleteNodes",
      { nodeIds: removable.slice(index, index + 64).map((node) => node.id) },
      canvasTarget,
    );
  }
}

function printRetiredNodes(removable) {
  console.log(`将删除 ${removable.length} 个节点：`);
  for (const node of removable) {
    console.log(`  - ${node.label || node.id} (${node.id})：${node.reason}`);
  }
}

async function connect() {
  progress("检查 Toonflow 工作区与画布");
  const target = await client.ensureProject(workspace);
  progress("Toonflow 工作区已就绪");
  const canvases =
    (await client.call("getCanvas", { include: ["canvases"], limit: 100 }, target))
      .canvases || [];
  let canvasId = canvases.find((item) => item.name === canvasName)?.id;
  if (!canvasId) {
    const created = await client.call("addCanvas", { name: canvasName }, target);
    canvasId = created.canvasId || created.id;
    console.log(`新建画布：${canvasName}`);
  } else {
    await client.call("switchCanvas", { canvasId }, target);
    progress(`已切换到画布 ${canvasName}`);
  }
  const canvasTarget = {
    connectionId: target.connectionId,
    directory: workspace,
    canvasId,
  };
  ensureCanvasBinding({ project, canvas: canvasName, workspace });
  return canvasTarget;
}

if (mode === "prune") {
  const manifest = readBoardSync(project);
  if (!manifest) {
    console.error("尚未发布分镜到画布，没有可清理的节点。");
    process.exit(1);
  }
  const canvasTarget = await connect();
  const existing = await listAllNodes(canvasTarget);
  const removable = findRetiredCanvasNodes(existing, {
    shots,
    manifest,
    extraIds: extraDeleteIds(),
  });
  if (removable.length === 0) {
    console.log("没有需要清理的节点。");
    process.exit(0);
  }
  printRetiredNodes(removable);
  if (args["dry-run"]) {
    console.log("dry-run：未删除。");
    process.exit(0);
  }
  await deleteCanvasNodes(canvasTarget, removable);
  console.log("清理完成。");
  process.exit(0);
}

if (mode === "push") {
  progress(`开始发布 ${entries.length} 个创作节点`);
  const canvasTarget = await connect();
  const nodeTypes =
    (await client.call(
      "getCanvas",
      { include: ["nodeTypes"], limit: 100 },
      canvasTarget,
    )).availableNodeTypes || [];
  const textType = nodeTypes.find(
    (item) => item.label === "文本" || item.type.endsWith("文本"),
  )?.type;
  if (!textType) {
    console.error("当前画布没有“文本”节点类型，请先在 Toonflow 插件市场安装。");
    process.exit(1);
  }

  const existing = await listAllNodes(canvasTarget);
  const byLabel = new Map(existing.map((node) => [node.label, node]));
  let created = 0;
  const moved = [];

  entries.forEach((entry, index) => {
    entry.position = {
      x: -2400 + (index % 4) * 350,
      y: 80 + Math.floor(index / 4) * 320,
    };
  });

  for (const entry of entries) {
    const found = byLabel.get(entry.label);
    if (found) {
      if (!/textNode$/i.test(String(found.type || ""))) {
        console.error(
          `标签冲突：画布上已有同名节点 "${entry.label}"，类型不是文本。先改名或删除。`,
        );
        process.exit(2);
      }
      entry.nodeId = found.id;
      moved.push({ nodeId: found.id, position: entry.position });
      continue;
    }
    const result = await client.call(
      "addNode",
      { type: textType, position: entry.position, label: entry.label },
      canvasTarget,
    );
    entry.nodeId = result.node?.id;
    if (!entry.nodeId) {
      console.error(`创建节点失败：${entry.label}`);
      process.exit(1);
    }
    byLabel.set(entry.label, { id: entry.nodeId, label: entry.label, type: textType });
    created += 1;
  }

  for (let index = 0; index < moved.length; index += 64) {
    await client.call(
      "moveNodes",
      { moves: moved.slice(index, index + 64) },
      canvasTarget,
    );
  }
  if (moved.length) progress(`${moved.length} 个已有节点已定位`);

  let updated = 0;
  let unchanged = 0;
  for (const entry of entries) {
    const relative = path
      .join("assets", entry.nodeId, "content.md")
      .replaceAll("\\", "/");
    const file = path.join(workspace, relative);
    if (
      fs.existsSync(file) &&
      fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trimEnd() ===
        entry.text.trimEnd()
    ) {
      unchanged += 1;
      continue;
    }
    await setText(canvasTarget, entry.nodeId, entry.text, entry.label);
    updated += 1;
  }
  progress(`创作节点写入完成：更新 ${updated}，未变 ${unchanged}，新建 ${created}`);

  const manifestFile = syncFileOf(project);
  const relativeWorkspace = path.relative(project, workspace).replaceAll("\\", "/");
  const manifest = {
    canvas: canvasName,
    workspace:
      path.resolve(workspace) === path.resolve(path.join(project, "toonflow"))
        ? "toonflow"
        : relativeWorkspace && !relativeWorkspace.startsWith("..")
          ? relativeWorkspace
          : workspace,
    pushed_at: new Date().toISOString(),
    storyboard_hash: hashFile(boardFile),
    storyboard_shots_hash: hashShots(board),
    storyboard_shots: shots.length,
    nodes: entries.map((entry) => {
      const contentPath = path
        .join("assets", entry.nodeId, "content.md")
        .replaceAll("\\", "/");
      const file = path.join(workspace, contentPath);
      return {
        kind: entry.kind,
        key: entry.key,
        label: entry.label,
        node_id: entry.nodeId,
        content_path: contentPath,
        mtime_ms: fs.existsSync(file) ? fs.statSync(file).mtimeMs : null,
        sha256: hashFile(file),
      };
    }),
  };
  writeJson(manifestFile, manifest);

  // 发布清单已经更新，再按当前 storyboard 撤掉旧镜生成工位。只动画布，
  // 不碰本地 take；失败时明确让用户用 --prune 补清，不伪装发布失败。
  const retired = findRetiredCanvasNodes(existing, { shots, manifest });
  if (retired.length > 0) {
    printRetiredNodes(retired);
    try {
      await deleteCanvasNodes(canvasTarget, retired);
      console.log(`淘汰节点回收完成：${retired.length} 个；本地付费产物均保留。`);
    } catch (error) {
      console.warn(`淘汰节点回收未完成：${error.message}；请用 --prune --dry-run 检查后补清。`);
    }
  }

  if (!args["no-focus"] && entries.length <= 40) {
    await client
      .call(
        "fitCanvas",
        { nodeIds: entries.map((entry) => entry.nodeId) },
        canvasTarget,
      )
      .catch(() => {});
  }

  console.log(`画布：${canvasName}`);
  console.log(
    `发布完成：${entries.length} 个创作节点（新建 ${created} / 更新 ${updated} / 未变 ${unchanged}）。`,
  );
  console.log(
    `节点：STORY ×1 / SCRIPT ×${entries.filter((item) => item.kind === "script").length} / ` +
      `BOARD ×${entries.filter((item) => item.kind === "board").length}`,
  );
  console.log(`同步清单：${manifestFile}`);
  if (entries.length > 40 && !args["no-focus"]) {
    console.log("创作节点较多，未自动缩放视图；在画布左侧 x≈-2400 处查看。");
  }
  process.exit(0);
}

if (mode === "pull") {
  const manifest = readBoardSync(project);
  if (!manifest) {
    console.error("尚未发布分镜到画布，没有可回写的内容。先跑 --push。");
    process.exit(1);
  }
  const state = canvasBoardState(project);
  if (state.dirty.length === 0 && !args.force) {
    console.log(
      state.localChanged
        ? "画布没有新修改；本地 storyboard.json 比画布新。要更新画布请跑 --push。"
        : "画布没有新修改，无需回写。",
    );
    process.exit(0);
  }
  if (
    state.localChanged &&
    state.dirty.length > 0 &&
    !args.force
  ) {
    console.error(
      "冲突：本地 storyboard.json 在 push 后改过，画布分镜也被改过。\n" +
        "先用 --pull --force 以画布为准覆盖本地，或先 --push --force 以本地为准覆盖画布。",
    );
    process.exit(2);
  }

  const boardEntries = boardNodesOf(manifest);
  const canvasFile = path.join(state.workspace, `${manifest.canvas}.json`);
  if (fs.existsSync(canvasFile)) {
    const canvasJson = readJson(canvasFile, { nodes: [] });
    const nodeIds = new Set((canvasJson.nodes || []).map((node) => node.id));
    const missing = boardEntries.filter((entry) => !nodeIds.has(entry.node_id));
    if (missing.length > 0) {
      console.error(
        `画布上找不到这些分镜节点，拒绝回写：\n` +
          missing.map((entry) => `  - ${entry.label}`).join("\n") +
          "\n节点可能被删除；重新 push 可恢复。",
      );
      process.exit(2);
    }
  } else {
    console.warn(
      `找不到画布文件 ${canvasFile}，跳过节点存在性检查，只按正文文件回写。`,
    );
  }

  const incoming = new Map();
  const incomingOrder = [];
  const pulledMtimes = new Map();
  // stale guard：读完节点后到写盘前，本地分镜或画布正文可能被别的进程改掉。
  // 一旦变化就放弃整次回写，不覆盖任何人的修改。
  const pullBaselineHash = hashFile(boardFile);
  const pullBaselineMtimes = new Map();
  for (const entry of boardEntries) {
    const { file, text } = readNodeText(state.workspace, entry);
    if (text === null) {
      console.error(`${entry.label}：找不到正文文件，先在画布中打开并保存该节点。`);
      process.exit(2);
    }
    pulledMtimes.set(entry.node_id, fs.statSync(file).mtimeMs);
    pullBaselineMtimes.set(entry.node_id, fs.statSync(file).mtimeMs);
    const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/gi)];
    if (blocks.length === 0) {
      console.error(`${entry.label}：找不到 \`\`\`json 代码块，未回写任何内容。`);
      process.exit(2);
    }
    let payload;
    try {
      payload = JSON.parse(blocks[blocks.length - 1][1]);
    } catch (error) {
      console.error(`${entry.label}：JSON 解析失败（${error.message}），未回写任何内容。`);
      process.exit(2);
    }
    const list = Array.isArray(payload) ? payload : payload?.shots;
    if (!Array.isArray(list) || list.length === 0) {
      console.error(`${entry.label}：JSON 里没有 shots 数组，未回写任何内容。`);
      process.exit(2);
    }
    const key = String(entry.key);
    if (!incoming.has(key)) {
      incoming.set(key, []);
      incomingOrder.push(key);
    }
    incoming.get(key).push(...list);
  }

  const oldByKey = new Map();
  const oldOrder = [];
  for (const shot of shots) {
    const key = episodeKey(shot);
    if (!oldByKey.has(key)) {
      oldByKey.set(key, []);
      oldOrder.push(key);
    }
    oldByKey.get(key).push(shot);
  }

  const finalShots = [];
  let durationFixed = 0;
  const ids = new Set();
  for (const key of [...oldOrder, ...incomingOrder.filter((item) => !oldByKey.has(item))]) {
    const list = incoming.get(key) || oldByKey.get(key) || [];
    for (const raw of list) {
      const shot = { ...raw };
      if (!shot.shot_id) {
        console.error(`${key}：有镜头缺少 shot_id，未回写任何内容。`);
        process.exit(2);
      }
      if (ids.has(shot.shot_id)) {
        console.error(`重复 shot_id：${shot.shot_id}，未回写任何内容。`);
        process.exit(2);
      }
      ids.add(shot.shot_id);
      const duration = Number(shot.duration);
      if (!Number.isFinite(duration) || duration <= 0) {
        console.error(`${shot.shot_id}：duration 必须是正数，未回写任何内容。`);
        process.exit(2);
      }
      if (!shot.segment_id) {
        const previous = shots.find((item) => item.shot_id === shot.shot_id);
        shot.segment_id = previous?.segment_id;
      }
      if (!shot.segment_id) {
        console.error(`${shot.shot_id}：缺少 segment_id，未回写任何内容。`);
        process.exit(2);
      }
      if (key !== "ALL" && shot.episode_id === undefined) {
        shot.episode_id = episodeValue(key);
      }
      const gen = Number(shot.gen_duration);
      if (!Number.isFinite(gen) || gen < Math.ceil(duration)) {
        shot.gen_duration = Math.ceil(duration);
        durationFixed += 1;
      }
      finalShots.push(shot);
    }
  }

  const beforeIds = new Set(shots.map((shot) => shot.shot_id));
  const added = finalShots.filter((shot) => !beforeIds.has(shot.shot_id));
  const removed = shots.filter((shot) => !ids.has(shot.shot_id));

  if (hashFile(boardFile) !== pullBaselineHash) {
    console.error(
      "回写中止：读取画布期间 storyboard.json 已被修改，未覆盖本地分镜。\n" +
        "重新跑 --status 看清状态后再 --pull。",
    );
    process.exit(2);
  }
  const driftedNodes = boardEntries.filter((entry) => {
    const { file } = readNodeText(state.workspace, entry);
    if (!fs.existsSync(file)) return true;
    return fs.statSync(file).mtimeMs !== pullBaselineMtimes.get(entry.node_id);
  });
  if (driftedNodes.length > 0) {
    console.error(
      "回写中止：读取后画布正文又被修改，未覆盖本地分镜：\n" +
        driftedNodes.map((entry) => `  - ${entry.label}`).join("\n") +
        "\n等编辑保存完成后再 --pull。",
    );
    process.exit(2);
  }

  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+/, "")
    .replace("T", "-");
  const backup = path.join(
    project,
    "08_records",
    `storyboard-before-pull-${stamp}.json`,
  );
  writeJson(backup, board);

  const nextBoard = Array.isArray(board)
    ? finalShots
    : { ...board, shots: finalShots };
  writeJson(boardFile, nextBoard);
  writeJson(syncFileOf(project), {
    ...manifest,
    pulled_at: new Date().toISOString(),
    storyboard_hash: hashFile(boardFile),
    storyboard_shots_hash: hashShots(nextBoard),
    storyboard_shots: finalShots.length,
    nodes: (manifest.nodes || []).map((node) =>
      pulledMtimes.has(node.node_id)
        ? {
            ...node,
            mtime_ms: pulledMtimes.get(node.node_id),
            sha256: hashFile(readNodeText(state.workspace, node).file),
          }
        : node,
    ),
  });

  console.log(`回写完成：${shots.length} 镜 → ${finalShots.length} 镜。`);
  if (added.length > 0) {
    console.log(`新增：${added.map((shot) => shot.shot_id).join("、")}`);
  }
  if (removed.length > 0) {
    console.log(`删除：${removed.map((shot) => shot.shot_id).join("、")}`);
  }
  if (durationFixed > 0) {
    console.log(`已把 ${durationFixed} 个镜头的 gen_duration 补到不短于 duration。`);
  }
  console.log(`备份：${backup}`);
  const pulledRoute = channelGate(project).route;
  if (pulledRoute === "A") {
    console.log("下一步：重新跑 prepare_video_tasks.mjs，让视频台账跟上新分镜。");
  } else if (pulledRoute === "B") {
    console.log("下一步：重新跑 render_film.mjs 用首帧运镜合成；路线 B 不建视频台账。");
  } else if (pulledRoute === "C") {
    console.log("下一步：把实拍素材对齐到新分镜的 source/video 路径，再运行 render_film.mjs。");
  }
  process.exit(0);
}
