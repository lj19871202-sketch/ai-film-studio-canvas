<div align="center">

# AI Film Studio Canvas

**在单张 MCP 无限画布上完成 AI 短片 / 短剧全流程**

[![Version](https://img.shields.io/badge/version-1.11.0-blue.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%2B%20MCP-0078D6.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)
[![Tests](https://img.shields.io/badge/tests-44%20passed-brightgreen.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)
[![Codex Skill](https://img.shields.io/badge/Codex-Skill-6f42c1.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)

[快速开始](#快速开始) · [13 阶段](#13-阶段工作流) · [画布接入](#画布接入) · [项目结构](#项目结构) · [测试](#测试) · [部署](DEPLOYMENT.md)

</div>

---

## 简介

`ai-film-studio-canvas` 是一个可迁移的 Codex 技能，用于把一句话需求、剧本或小说，推进到可播放的 AI 短片/短剧成片。

它保留完整的创作、授权和验收闸门，同时把画布层抽象为可插拔的 MCP 适配器：**Toonflow 只是内置适配器之一**，其他画布工具只要实现同一套 MCP 工具契约也可以接入。

项目不把“方案”当成“成片”，也不把“文件存在”当成“阶段完成”。每个阶段都必须有当前输入摘要、执行记录和验收证据。

## 核心特性

- **单画布全链路**：故事、剧本、分镜、资产、首帧、视频、配音、成片、质检和交付都在同一张画布上完成。
- **13 阶段状态机**：未通过前一步不能执行下一步；人工选择、资产验收、首帧验收和内容验收分别留痕。
- **变更自动失效**：上游文件、分镜、资产、首帧或审批对象变化，下游旧通过自动变为 `stale` 或 `blocked`。
- **画布可选**：每次重新加载技能先选择画布，历史画布作为候选，也可以注册新画布。
- **减少往返**：共享 MCP 会话、差量同步、工作区路径引用，不通过 Base64 搬运媒体。
- **可迁移部署**：不要求固定盘符，不要求在技能目录执行 `npm install`；依赖和验收方式见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 13 阶段工作流

```mermaid
flowchart TB
  subgraph P1["1-4 立项与决策"]
    direction LR
    A[intake] --> B[spec] --> C[channels] --> D[style]
  end

  subgraph P2["5-7 创作与上画布"]
    direction LR
    E[script] --> F[storyboard] --> G[canvas]
  end

  subgraph P3["8-10 资产、首帧与视频"]
    direction LR
    H[assets] --> I[frames] --> J[videos]
  end

  subgraph P4["11-13 渲染、验收与发布"]
    direction LR
    K[render] --> L[review] --> M[publish]
  end

  D --> E
  G --> H
  J --> K
```

| # | 阶段 | 通过条件 | 主要产物 |
|---|---|---|---|
| 1 | `intake` | 九项创作输入、时长/集数、改编范围已确认 | `project.json`、改编选择、人工确认 |
| 2 | `spec` | 先选画幅比例，再单独选分辨率 | 画幅、分辨率与像素尺寸 |
| 3 | `channels` | 先选路线 A/B/C，再确认模型 | `channel-plan.json` |
| 4 | `style` | 用户从候选或风格库中确认导演风格 | `visual-bible.json`、`style-choice.json` |
| 5 | `script` | 结构闸门、剧本、台词保真通过 | `script.json`、结构检查 |
| 6 | `storyboard` | 渠道封印、段合同、衔接、版权、参考职责通过 | 分镜、提示词审计、衔接报告 |
| 7 | `canvas` | 单画布同步且本地与画布一致 | `.canvas-sync.json` |
| 8 | `assets` | 资产任务、清单、参考审计、看图登记通过 | 资产清单、资产审批 |
| 9 | `frames` | 每个镜头首帧与 MUST-HIT 绑定且人工确认 | 首帧、`frame-approval.json` |
| 10 | `videos` | 路线 A/B/C 的逐镜任务成功且输入未过期 | `video-tasks.json`、逐镜片段 |
| 11 | `render` | 时间线、成片、技术 QC 全部通过 | `film.mp4`、`qc-report.json` |
| 12 | `review` | 七项内容验收逐项通过并带说明/时间 | `content-acceptance.json` |
| 13 | `publish` | 发布包与画布交付节点完成 | `publish-kit.md`、交付节点 |

> 人工阶段必须先执行到 `awaiting_approval`，再用 `--approve <阶段> --note "<依据>"` 登记通过。空说明、未执行或验收对象变化都会被拒绝。

## 快速开始

### 环境要求

- Node.js 18+
- `ffmpeg`、`ffprobe`
- 可用的画布 MCP；默认 Toonflow 适配器需要桌面端主窗口打开
- 完整功能边界为 Windows + 画布 MCP；其他系统可使用本地脚本和已授权语音 API

### 1. 放置技能

把整个 `ai-film-studio-canvas/` 复制到 Codex 技能目录，或保留在任意独立目录用绝对路径运行：

```powershell
$s = "<SKILL_DIR>\scripts"
$p = "<PROJECT_DIR>"
```

### 2. 选择画布

每次重新加载技能后先运行：

```powershell
node $s/canvas_registry.mjs --menu
node $s/canvas_registry.mjs --select <序号|ID>
```

“添加新画布”时，先在 Codex 的 `config.toml` 配好 MCP 服务，再用服务名引用；项目里不保存地址和凭据：

```powershell
node $s/canvas_registry.mjs --add --id <ID> --label "<名称>" `
  --provider <提供商> --workspace <工作区> --board <画布名> `
  --codex-server <CODEX_SERVER_NAME>
node $s/canvas_registry.mjs --select <ID>
```

注册表默认写入 `~/.codex/canvas-registry.json`，只保存 Codex MCP 服务名，不保存 token 明文。若画布没有配置到 Codex，才退回到 `--url` + `--token-env` 或 `--command` 的直接连接方式。

### 3. 创建项目

```powershell
node $s/new_project.mjs --dir $p --title "片名" --canvas-from-registry
```

新建项目会写入 `00_producer/canvas-selection.json`。`canvas_workflow.mjs` 进入 `canvas` 及后续画布阶段前会硬校验该记录；默认值、缺失或与 `project.json` 不一致会直接退出 2。

### 4. 预检

```powershell
node $s/preflight_environment.mjs --project $p --report "$p\00_producer\preflight.json"
```

预检不生成媒体、不计费。画布连接失败时先回到候选菜单重选或补充配置。

### 5. 推进流程

```powershell
node $s/canvas_workflow.mjs --project $p --check
node $s/canvas_workflow.mjs --project $p --stage intake
node $s/canvas_workflow.mjs --project $p --approve intake --note "用户已确认九项、时长/集数与改编范围"
```

未传 `--stage` 时只执行第一个未通过阶段；显式 `--stage` 也必须先通过全部前置。

### 6. 长阶段后台执行

`canvas` 之后的阶段在 Codex 对话中必须后台运行，避免长时间无流事件导致 SSE 空闲断开：

```powershell
node $s/canvas_workflow.mjs --project $p --stage assets --detach --allow-paid --budget-note "本批资产已授权"
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
```

### 7. 人工验收

```powershell
node $s/review_media.mjs --project $p --session "asset-review-1" `
  --task "master" --file "05_assets/review/thumbs/001-master.jpg" --note "核对角色与道具"
node $s/canvas_workflow.mjs --project $p --approve assets --note "已核对当前角色、道具、场景与参考绑定"
node $s/canvas_workflow.mjs --project $p --approve frames --note "已逐张核对当前全部首帧与分镜动作"
node $s/canvas_workflow.mjs --project $p --approve review --note "已完整看片，七项验收与接缝证据已逐项复核"
```

资产审批前必须至少有一条 `review_media` 登记；`reviews/*.json` 会纳入 `assets` 阶段指纹。登记文件被删除或 SHA 变化，资产审批会失效。

## 常用命令

| 命令 | 用途 |
|---|---|
| `canvas_registry.mjs --menu` | 列出历史画布和“添加新画布” |
| `canvas_registry.mjs --apply --project <项目>` | 把当前选择写入已有项目 |
| `canvas_workflow.mjs --check` | 查看 13 阶段状态、下一步与失效原因 |
| `canvas_workflow.mjs --stage <阶段>` | 执行指定阶段，仍校验全部前置 |
| `canvas_workflow.mjs --approve <阶段> --note <说明>` | 登记人工通过 |
| `canvas_workflow.mjs --job-status <批次ID>` | 只读后台批次摘要 |
| `canvas_workflow.mjs --job-resume <批次ID>` | 查询原任务状态后恢复资产批次 |
| `cleanup_canvas.mjs --project <项目>` | 预览画布多余节点，默认只读 |
| `audit_rights.mjs --project <项目>` | 扫描进入图像提示词的品牌/角色名 |
| `review_media.mjs --project <项目>` | 登记单张看图记录 |

`cleanup_canvas.mjs` 只有加 `--apply` 才删除；活动批次、状态未知或成功但未落盘的工位不会被自动清理。

## 画布接入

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

`server` 对应 `~/.codex/config.toml` 里的 `[mcp_servers.<CODEX_SERVER_NAME>]`，脚本会自动读取 `url`、`command`、`args` 和鉴权配置。Toonflow 内置适配器默认读取 `[mcp_servers.toonflow]`，不需要手写 `server`。

没有配置到 Codex 的画布，可以用 `~/.codex/canvas-providers.json`，或在项目里直接写 HTTP/stdio 连接参数。画布需要实现：

```text
getCanvas / addCanvas / switchCanvas / findCanvasNodes
addNode / deleteNodes / moveNodes / connectNodes / deleteEdges
nodeTools
node:setText / node:getConfig / node:setConfig / node:setPrompt
```

完整契约、工具映射和示例见 [references/canvas-providers.md](references/canvas-providers.md)。

## 有限 MCP：模型源与画布分离

有些 MCP 只提供模型清单、草稿准备和任务查询，没有节点画布能力。这类服务不能绑定为画布，但可以登记为模型源：

```powershell
node $s/model_source.mjs --project $p --set-server <CODEX_SERVER_NAME>
node $s/model_source.mjs --project $p --list
node $s/model_source.mjs --project $p --prepare --mode image --prompt "<提示词>"
node $s/model_source.mjs --project $p --status <任务ID>
```

项目只保存 `model_source.server` 服务名，地址和 token 留在本机 Codex 配置。`prepare_creation` 返回的是站内草稿路径，需要用户打开预览并提交，不等同于自动生成；`canvas/assets/frames/videos` 仍必须使用完整画布。自动 A/B 生成不会使用草稿模型源的模型 ID。

如果候选里只有 `draft`、`catalog` 或 `limited`，说明当前没有可用画布，画布阶段不能开始。不要绕过闸门，改用 `ai-film-studio` 的本地/首帧运镜保底路线，或先在 Codex 配置完整画布 MCP，再重新运行 `canvas_registry.mjs --menu` 选择。

## MCP 不能提交生成时：Computer Use

有些画布 MCP 能建节点、配提示词、读状态，但没有 `node:generateImage` / `node:generateVideo`。把项目设为 `canvas.generation_submit: "computer-use"`，工作流会只配置节点并停在 `awaiting_ui`，不提交、不计费：

```powershell
node $s/canvas_workflow.mjs --project $p --stage assets --detach
node $s/ui_generation.mjs --project $p --status
node $s/ui_generation.mjs --project $p --begin --stage assets --allow-paid --from-user --budget-note "<额度与范围>"
node $s/ui_generation.mjs --project $p --mark C01 --status submitted --evidence 08_records/ui-generation/evidence/assets-C01-submitted.png
node $s/ui_generation.mjs --project $p --reconcile --stage assets
node $s/canvas_workflow.mjs --project $p --stage assets --detach
```

Computer Use 只点击计划内节点的生成按钮；提示词、模型和比例不得在界面临时改写。每次提交/结果都要截图留痕；回填只接受本轮授权后、有 `submitted` 留痕的节点媒体，计划输出路径里的旧文件不算完成。回填后仍走原有资产、首帧和内容验收。完整步骤见 [references/canvas-computer-use.md](references/canvas-computer-use.md)。

## 安全与隐私

- 仓库和脚本不硬编码任何 API Key、token 或私钥；语音与画布鉴权只从环境变量或本机 Codex 配置读取。
- 画布优先使用 `mcp.server` 引用 Codex 已配置的 MCP 服务，项目只保存服务名；实际地址和 token 留在本机 `config.toml`。直接用 `url` 连接时才使用 `mcp.tokenEnv` 保存环境变量名。注册表、`project.json` 和 `canvas-selection.json` 发现明文 `token`、`Authorization`、API Key 或同类凭据时会被脱敏；预检和画布阶段会直接阻断。
- stdio 画布会启动本地命令。只有确认画布来源可信后，才能设置 `canvas.mcp.allowCommand: true`（或用 `canvas_registry.mjs --add --allow-stdio-command` 显式授权）；未授权时不会执行命令。
- 只接入可信的 MCP 服务。不要把 `~/.codex/config.toml`、`~/.codex/canvas-providers.json`、含凭据的项目目录或生成日志提交到公开仓库。
- 媒体默认只在本机和已配置的画布/模型服务之间传路径，不写入 Base64，也不向其他端点上报项目内容。
- 公开分发或商用前请阅读 [LICENSE](LICENSE)，并自行确认所用模型、素材、肖像与音乐授权。

## 设计原则

### 1. 不以文件存在代替阶段完成

每阶段使用输入 SHA、执行开始/结束时间、审批对象摘要和人工说明。上游变化或验收对象变化会让本阶段与下游旧通过自动失效。

### 2. 一个项目只绑定一张画布

所有创作和生成节点从同一张画布进入，禁止把不同阶段分发到多张工作画布。画布手改必须先 `--pull`，本地改过必须重新 `--push`。

### 3. 付费生成分阶段授权

资产授权不等于视频授权；视频生成必须单独 `--allow-paid --budget-note`。4xx/5xx 或等待失败也可能已接单/计费，不能把额度退回。

### 4. 媒体只传路径

图片、音频、视频只传工作区相对路径、MIME、任务 ID 和摘要，禁止 Base64 经 MCP 或聊天往返。

## 项目结构

```text
ai-film-studio-canvas/
├── SKILL.md                 # 技能入口与执行规则
├── DEPLOYMENT.md            # 可迁移部署说明
├── README.md                # 本文件
├── references/              # 创作、渠道、分镜、资产、视频、质检等参考
├── scripts/                 # 状态机、画布、生成、验收与交付脚本
├── templates/               # 项目、分镜、结构等模板
└── assets/toonflow-plugin/  # 可选中枢插件源码，不是默认依赖
```

项目默认结构：

```text
<项目>/
├── 00_producer/             # 项目配置、画布选择、状态台账、批次记录
├── 01_story/                # 结构、改编规划
├── 02_script/               # 剧本与台词保真
├── 03_direction/            # 视觉圣经与导演风格
├── 04_storyboard/           # 分镜、提示词审计、衔接、首帧验收
├── 05_assets/               # 资产、首帧、看图表
├── 06_video/                # 视频任务与片段
├── 06_edit/                 # 时间线
├── 07_delivery/             # 成片、QC、内容验收、发布包
├── 08_records/              # 版权审计、清理记录等
├── reviews/                 # review_media 看图台账
└── toonflow/                # 默认 Toonflow 工作区与画布
```

## 测试

```powershell
Get-ChildItem scripts\tests -Filter *.test.mjs | ForEach-Object {
  node --test $_.FullName
}
```

当前版本离线测试共 44 组，覆盖状态机、画布注册表、Codex MCP 配置、画布契约、模型源、Computer Use 界面提交、渠道与风格闸门、分镜审计、资产/首帧就绪、视频与渲染、内容验收、部署与画布会话等。

## 可迁移部署

```powershell
node $s/preflight_environment.mjs --project $p --report "$p\00_producer\preflight.json"
node $s/verify_deployment.mjs --report "$p\00_producer\deployment.json" --live
```

`verify_deployment.mjs` 会把技能复制到临时目录，从副本创建项目并检查相对导入、画布和全部离线测试。`--live` 只做合成媒体的真实画布 MCP 隔离验收，不请求付费模型。

已有项目迁移时，必须保留 `00_producer/canvas-workflow.json`、`00_producer/canvas-selection.json` 及其引用的项目文件。只复制成片不能恢复阶段通过和人工验收。

## 边界与声明

- 已验证的全功能运行边界是 Windows + 画布 MCP；默认适配器为 Toonflow 桌面端。
- 离线测试通过不等于真实模型、供应商余额、付费生成或所有平台均已验收。
- 付费生成必须由用户单独授权；资产授权不等于视频授权。
- `assets/toonflow-plugin/` 是可选源码，当前版本未完成构建和安装验证，不能宣称已安装或可用。
- 不承诺模型生成速度提升；本项目的优化针对通信、重复读取和差量执行。

## 许可证

本项目使用 [MIT License](LICENSE)。第三方模型、画布工具、素材和字体仍受各自许可证约束。

## 贡献

1. Fork 仓库并创建功能分支。
2. 修改后运行完整离线测试。
3. 提交 PR，说明变更的阶段、画布 provider、模型或闸门影响。

如果只是新增画布适配器，请优先实现 [references/canvas-providers.md](references/canvas-providers.md) 的最小 MCP 契约，并补充对应测试。
