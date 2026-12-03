# 画布提供商（MCP）契约

本技能不再把 Toonflow 写死为唯一画布。任何画布工具，只要提供下面这组 MCP 工具，就可以作为画布提供商接入；Toonflow 是内置适配器。

## 零、启动时选择画布

每次重新加载技能，先运行：

```powershell
node scripts/canvas_registry.mjs --menu
```

脚本会列出历史使用过的画布（最近使用优先）和“添加新画布”。用户选定后：

```powershell
node scripts/canvas_registry.mjs --select <序号|ID>
```

注册表默认写入 `~/.codex/canvas-registry.json`，记录 provider、workspace、board、MCP 连接信息和 token 环境变量名，不保存 token 明文。新建项目用 `--canvas-from-registry` 套用；已有项目用 `--apply --project <项目>`，绑定不同画布时需用户确认后加 `--force`。

项目侧必须留下 `00_producer/canvas-selection.json`。`canvas_workflow.mjs` 进入 `canvas` 及后续画布阶段前会校验它存在、来源不是默认值，并且 `provider/workspace/board` 与 `project.json` 一致；缺失或不一致直接阻断，旧项目先补一次 `--apply`。

## 一、配置位置

项目级配置写在 `00_producer/project.json` 的 `canvas` 块：

```json
{
  "canvas": {
    "provider": "toonflow",
    "workspace": "toonflow",
    "board": "ai-film-studio-canvas",
    "mcp": {
      "transport": "http",
      "url": "http://127.0.0.1:10590/mcp"
    }
  }
}
```

- `provider`：提供商名称。`toonflow` 使用内置适配器；其他名称按通用 MCP 客户端处理。
- `workspace`：画布工作区目录，可写相对项目目录的路径或绝对路径。
- `board`：单画布名称/ID；一个项目只绑定一张。
- `mcp`：通用 MCP 连接参数。HTTP 用 `url`/`token`/`headers`；stdio 用 `command`/`args`/`cwd`/`env`。
- `tools`：可选。把本技能的规范工具名映射到提供商实际工具名。
- `nodeTools`：可选。把 `node:*` 子命令映射到提供商实际工具名（配合 `nodeToolMode: "tool"`）。
- `envelope`：`toonflow` 表示调用参数包成 `{ target, args }`；`direct` 表示参数直接作为工具参数。
- `targetMode`：`toonflow` 表示原样传 target；`flat` 表示把 `canvasId`/`directory` 合并进参数。
- `nodeToolMode`：`subcommand` 表示仍调用 `nodeTools` 工具的 `name` 字段；`tool` 表示每个节点函数是独立 MCP 工具。

旧项目的 `toonflow: { workspace, canvas }` 继续兼容；新项目优先写 `canvas`。

## 二、提供商档案文件

也可以把提供商连接信息集中放到 `~/.codex/canvas-providers.json`（或 `AI_FILM_CANVAS_PROVIDERS_FILE`），项目里只写名称：

```json
{
  "providers": {
    "my-canvas": {
      "label": "My Canvas",
      "mcp": {
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@acme/canvas-mcp"],
        "env": { "CANVAS_TOKEN": "..." }
      },
      "envelope": "direct",
      "targetMode": "flat",
      "tools": {
        "getCanvas": "canvas.list",
        "addCanvas": "canvas.create",
        "switchCanvas": "canvas.switch",
        "findCanvasNodes": "canvas.nodes.list",
        "addNode": "canvas.nodes.add",
        "deleteNodes": "canvas.nodes.delete",
        "moveNodes": "canvas.nodes.move",
        "connectNodes": "canvas.edges.connect",
        "deleteEdges": "canvas.edges.delete",
        "nodeTools": "canvas.node.call"
      },
      "nodeTools": {
        "node:setText": "canvas.node.set_text",
        "node:getConfig": "canvas.node.get_config",
        "node:setConfig": "canvas.node.set_config",
        "node:setPrompt": "canvas.node.set_prompt"
      },
      "nodeToolMode": "tool"
    }
  }
}
```

也可以用环境变量临时覆盖：

- `AI_FILM_CANVAS_PROVIDER`：覆盖提供商名称。
- `AI_FILM_CANVAS_MCP_URL` / `AI_FILM_CANVAS_MCP_TOKEN`：覆盖 HTTP 端点。
- `AI_FILM_CANVAS_MCP_TIMEOUT_MS`：单次 MCP 调用超时。
- `TOONFLOW_MCP_URL` / `TOONFLOW_MCP_TOKEN`：Toonflow 适配器的兼容变量。

## 三、必须实现的 MCP 工具

画布基础工具：

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `getCanvas` | `{ include: ["canvases"|"nodeTypes"], limit }` | `{ canvases: [{id,name}], availableNodeTypes: [...] }` |
| `addCanvas` | `{ name }` | `{ canvasId }` 或 `{ canvas: { id } }` |
| `switchCanvas` | `{ canvasId }` | 任意 |
| `findCanvasNodes` | `{ limit, cursor?, query?, types? }` | `{ nodes: [{id,label,type,position}], hasMore, nextCursor }` |
| `addNode` | `{ type, position, label }` | `{ node: { id } }` |
| `deleteNodes` | `{ nodeIds }` | 任意 |
| `moveNodes` | `{ moves }` | 任意 |
| `connectNodes` | `{ connections }` | 任意 |
| `deleteEdges` | `{ edgeIds }` | 任意 |
| `nodeTools` | `{ nodeId, name, args }` | 该节点函数的返回 |

节点函数：

| 名称 | 用途 |
| --- | --- |
| `node:setText` | 写入故事/剧本/分镜文本 |
| `node:getConfig` | 读取模型与节点配置 |
| `node:setConfig` | 写入模型、比例、分辨率等 |
| `node:setPrompt` | 写入提示词 |
| `node:generateImage` | 触发图片生成（路线 A/B） |
| `node:generateVideo` | 触发视频生成（路线 A） |
| `node:getGenerationStatus` | 查询生成状态 |
| `node:cancelGeneration` | 取消残留任务 |
| `node:setImage` / `node:setVideo` / `node:setAudio` | 回灌媒体路径 |

没有图片/视频节点能力的画布仍可用于路线 B/C 的创作、审计、时间线和本地渲染，但不能假装具备路线 A 的生成能力。

## 四、目标与参数约定

Toonflow 的调用形状是：

```json
{ "target": { "connectionId": "...", "directory": "...", "canvasId": "..." }, "args": { } }
```

通用画布默认使用 `envelope: "direct"`，即：

```json
{ "canvasId": "...", "directory": "...", "nodeId": "...", "name": "node:setText", "args": { } }
```

如果提供商的参数形状不同，优先在 `tools` 里做工具名映射；参数键名变化较大时，建议在提供商 MCP 服务里做一层薄适配，保持上表这套规范参数。

## 五、验证

```powershell
node scripts/preflight_environment.mjs --project <项目> --report <报告.json>
```

预检会显示实际 provider 与连接状态。`--skip-toonflow` 保留为 `--skip-canvas` 的兼容别名，只用于纯离线开发，不代表完整环境通过。
