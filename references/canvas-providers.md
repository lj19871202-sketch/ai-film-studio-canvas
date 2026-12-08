# 画布提供商（MCP）契约

Toonflow 是默认主画布。任何画布工具，只要提供下面这组完整 MCP 工具，就可以替换主画布；MCP 能力不完整时，不要登记为 canvas，而是登记为界面生成源，继续由 Toonflow 串联全链路。

## 零、启动时选择画布

每次重新加载技能，先运行：

```powershell
node scripts/canvas_registry.mjs --menu
```

脚本会列出历史使用过的画布（最近使用优先）和“添加新画布”。用户选定后：

```powershell
node scripts/canvas_registry.mjs --select <序号|ID>
```

注册表默认写入 `~/.codex/canvas-registry.json`，记录 provider、workspace、board、Codex MCP 服务名，以及可选的 `web_url` / `model_probe_urls` / `ui_target` / `app`；不保存 token 明文，网页链接也不得带凭据。新建项目用 `--canvas-from-registry` 套用；已有项目用 `--apply --project <项目>`，绑定不同画布时需用户确认后加 `--force`。

项目侧必须留下 `00_producer/canvas-selection.json`。`canvas_workflow.mjs` 进入 `canvas` 及后续画布阶段前会校验它存在、来源不是默认值，并且 `provider/workspace/board` 与 `project.json` 一致；缺失或不一致直接阻断，旧项目先补一次 `--apply`。

## 一、配置位置

项目级配置写在 `00_producer/project.json` 的 `canvas` 块：

```json
{
  "canvas": {
    "provider": "<CANVAS_PROVIDER>",
    "workspace": "canvas",
    "board": "ai-film-studio-canvas",
    "mcp": {
      "server": "<CODEX_SERVER_NAME>"
    }
  }
}
```

- `provider`：提供商名称。`toonflow` 使用内置适配器；其他名称按通用 MCP 客户端处理。
- `workspace`：画布工作区目录，可写相对项目目录的路径或绝对路径。
- `board`：单画布名称/ID；一个项目只绑定一张。
- `web_url`：可选。浏览器里能打开的画布网页端，用于内置浏览器或 Computer Use 模型探测和人工核对；不是 MCP API 地址。
- `model_probe_urls`：可选。`image` / `video` 对应的模型选择页；缺省时回退到 `web_url`。网页链接拒绝用户名密码、token/API key 查询参数，请依赖浏览器登录态。
- `ui_target`：可选，`web`（默认）或 `app`。`app` 表示 Computer Use 操作独立应用窗口，不需要 `web_url`。
- `app`：`ui_target: "app"` 时使用。`app.id` 填 Computer Use 返回的应用 ID 或 `.exe` 路径；`app.window_title` 用于多窗口定位；`app.launch: true` 表示窗口未开时先启动。
- `mcp.server`：推荐方式。引用 `~/.codex/config.toml` 里的 `[mcp_servers.<CODEX_SERVER_NAME>]`，脚本自动读取 `url`、`command`、`args`、`http_headers`、`env_http_headers` 和 `bearer_token_env_var`。项目只保存服务名。
- `mcp.url` / `mcp.command`：可选。画布没有配置到 Codex 时，才直接在项目里写 HTTP 或 stdio 连接参数。
- `mcp.tokenEnv`：仅用于直接连接 HTTP 端点的兼容方式，只保存环境变量名。禁止把 token、`Authorization` 或 API Key 明文写进项目。
- `tools`：可选。把本技能的规范工具名映射到提供商实际工具名。
- `nodeTools`：可选。把 `node:*` 子命令映射到提供商实际工具名（配合 `nodeToolMode: "tool"`）。
- `envelope`：`toonflow` 表示调用参数包成 `{ target, args }`；`direct` 表示参数直接作为工具参数。
- `targetMode`：`toonflow` 表示原样传 target；`flat` 表示把 `canvasId`/`directory` 合并进参数。
- `nodeToolMode`：`subcommand` 表示仍调用 `nodeTools` 工具的 `name` 字段；`tool` 表示每个节点函数是独立 MCP 工具。
- `generation_source`：可选，外部界面生成源。它不是画布；只提供模型网页端或独立应用窗口和提交入口，主画布仍由 `canvas` 决定。详见第六节。

旧项目的 `toonflow: { workspace, canvas }` 继续兼容；新项目优先写 `canvas`。

## 二、提供商档案文件

推荐先把画布 MCP 配置到 Codex 的 `~/.codex/config.toml`：

```toml
[mcp_servers.<CODEX_SERVER_NAME>]
url = "https://<CANVAS_HOST>/api/mcp"
http_headers = { "Authorization" = "Bearer <TOKEN>" }
```

也可以改用环境变量名，避免把 token 直接写在 Codex 配置里：

```toml
[mcp_servers.<CODEX_SERVER_NAME>]
url = "https://<CANVAS_HOST>/api/mcp"
bearer_token_env_var = "<TOKEN_ENV_NAME>"
```

然后在项目里只写 `"mcp": { "server": "<CODEX_SERVER_NAME>" }`。没有配置到 Codex 的画布，才使用提供商档案文件 `~/.codex/canvas-providers.json`（或 `AI_FILM_CANVAS_PROVIDERS_FILE`）：

```json
{
  "providers": {
    "my-canvas": {
      "label": "My Canvas",
      "mcp": {
        "server": "<CODEX_SERVER_NAME>"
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

## 六、能力分级与模型源

选择画布和预检时会对 MCP 执行 `tools/list`，按实际工具分类：

| 角色 | 判定 | 用途 |
| --- | --- | --- |
| `full` | 完整实现画布与节点工具 | 可作为 canvas，执行 `canvas/assets/frames/videos` |
| `draft` | 有 `list_models` + `prepare_creation`，但缺少画布工具 | 可作为模型/草稿源；有网页或独立应用生成界面时也可作界面生成源 |
| `catalog` | 只有 `list_models` | 只能读取模型清单 |
| `limited` | 工具不足且没有草稿能力 | 不能作为主画布；有网页界面时登记为生成源 |
| `unreachable` | 无法连接 | 先修配置或启动服务 |

结构完整不等于能提交生成。`canvas.generation_submit` 单独声明提交方式：

| 取值 | 判定 | 用途 |
| --- | --- | --- |
| `mcp` | 默认；`node:generateImage` / `node:generateVideo` 可提交 | MCP 直接生成 |
| `computer-use` | MCP 只建节点/配提示词，网页或应用界面按钮提交 | 网页优先内置浏览器；应用或网页不兼容时用 Computer Use 点击生成并回填 |

`nodeToolMode: "tool"` 时，契约探测会检查独立的生成工具；缺少生成工具时提示改用 `computer-use`（内部值，代表界面提交；网页优先内置浏览器）。`nodeToolMode: "subcommand"` 无法从 `tools/list` 看到子命令，需按实际能力显式声明。界面提交流程、授权和回填命令见 [canvas-computer-use](canvas-computer-use.md)。

完整画布至少需要：

```text
getCanvas / addCanvas / switchCanvas / findCanvasNodes
addNode / deleteNodes / moveNodes / connectNodes / deleteEdges
nodeTools
node:setText / node:getConfig / node:setConfig / node:setPrompt
```

有限 MCP 的模型源配置写在 `00_producer/project.json`：

```json
{
  "model_source": {
    "server": "<CODEX_SERVER_NAME>"
  }
}
```

对应命令：

```powershell
node scripts/model_source.mjs --project <项目> --set-server <CODEX_SERVER_NAME>
node scripts/model_source.mjs --project <项目> --list
node scripts/model_source.mjs --project <项目> --prepare --mode text|image|video --prompt "<提示词>"
node scripts/model_source.mjs --project <项目> --status <任务ID>
```

`prepare_creation` 只返回站内草稿路径，需要用户打开并提交；它不是自动生成，也不能替代 `canvas/assets/frames/videos`。

### 界面生成源

能力不完整、甚至没有 MCP，但有网页端或独立应用生成界面的工具，继续保留 Toonflow 或另一个完整画布作主画布，并登记生成源：

```powershell
node scripts/canvas_registry.mjs --add-source `
  --id <SOURCE_ID> --label "<名称>" --provider <PROVIDER> `
  --codex-server <CODEX_MCP_SERVER> `
  --web-url "https://<生成源网页端>" `
  --model-probe-urls '{"image":"https://...","video":"https://..."}'
node scripts/canvas_registry.mjs --select-source S1
node scripts/canvas_registry.mjs --apply --project <项目>
```

独立应用生成源用 `--app-id` 代替 `--web-url`：

```powershell
node scripts/canvas_registry.mjs --add-source `
  --id <SOURCE_ID> --label "<名称>" --provider <PROVIDER> `
  --codex-server <CODEX_MCP_SERVER> `
  --app-id "F:\Apps\Canvas.exe" --window-title "Canvas Board" --launch-app
node scripts/canvas_registry.mjs --select-source <SOURCE_ID>
node scripts/canvas_registry.mjs --apply --project <项目>
```

项目会同时保留主画布和 `generation_source`：

```json
{
  "canvas": {
    "provider": "toonflow",
    "workspace": "toonflow",
    "board": "ai-film-studio-canvas",
    "generation_submit": "mcp"
  },
  "generation_source": {
    "id": "<SOURCE_ID>",
    "provider": "<PROVIDER>",
    "server": "<CODEX_MCP_SERVER>",
    "ui_target": "web",
    "web_url": "https://<生成源网页端>",
    "submit": "computer-use"
  }
}
```

应用目标写成：

```json
{
  "generation_source": {
    "id": "<SOURCE_ID>",
    "provider": "<PROVIDER>",
    "server": "<CODEX_MCP_SERVER>",
    "ui_target": "app",
    "app": { "id": "F:\\Apps\\Canvas.exe", "window_title": "Canvas Board", "launch": true },
    "submit": "computer-use"
  }
}
```

`plan_channels.mjs` 会把生成源模型与主画布内置模型放进同一份渠道清单。Toonflow 节点只写提示词、比例、参考等参数，不写生成源专属模型 ID；网页生成源优先由 Codex 内置浏览器提交，独立应用或不兼容网页由 Computer Use 提交。结果先放 `08_records/generation-source/intake/<source_stem>.<ext>`，再由 `ui_generation.mjs --reconcile` 回灌节点。

生成源不要求 MCP。没有 MCP 时不会自动提供模型清单；模型必须先用 `cu_model_probe.mjs` 观察并由用户确认，确认记录才会进入渠道清单。

`canvas_registry.mjs --add` 和 `--apply` 仍会先探测完整画布契约，非 `full` 不能当主画布。若当前环境只有 `draft` / `catalog` / `limited` 服务，继续用 Toonflow 作主画布并登记生成源，或先在 Codex 配置完整画布 MCP。不要用有限 MCP 绕过 `canvas` 阶段闸门。

## 七、安全要求

- 只接入可信画布。stdio 会启动本地命令，必须确认来源后显式设置 `"allowCommand": true`；用 `canvas_registry.mjs --add` 添加时加 `--allow-stdio-command`。未授权时连接阶段直接报错，不会执行命令。
- 优先用 `"server": "<CODEX_SERVER_NAME>"` 引用 Codex 已配置的 MCP；实际地址和 token 留在本机 `~/.codex/config.toml`，项目只保存服务名。`bearer_token_env_var` 应填环境变量名，不要填 token 值；兼容旧配置时，字面量 token 只在内存中使用，不会写回项目。
- 直接连接 HTTP 端点时才使用 `"tokenEnv": "变量名"`。不要写 `"token"`、`"Authorization"` 或任何明文 API Key。注册表、`project.json` 和 `canvas-selection.json` 写入前会统一脱敏，预检和画布阶段会阻断残留明文凭据。
- `headers` 和 `env` 同样会被检查。键名或值命中 token、API Key、Authorization、secret 等模式时会被移除并提示；需要鉴权的环境变量请在新环境的系统环境或 shell 中设置。
- 提供商档案 `~/.codex/canvas-providers.json` 可能包含本机连接信息，不要提交到公开仓库；项目目录对外分享前先确认 `00_producer/project.json` 和 `00_producer/canvas-selection.json` 不含凭据。
