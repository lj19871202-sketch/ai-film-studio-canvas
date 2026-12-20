---
name: ai-film-studio-canvas
description: 在任意具备 MCP 工具的单张无限画布上完成 AI 短片/短剧的立项、创作、资产、首帧、视频、配音、剪辑、质检与交付；保留 ai-film-studio 的创作与验收闸门，以共享会话、差量同步和工作区路径引用减少后台往返。Toonflow 只是内置画布适配器之一，其他画布工具实现同一 MCP 契约即可接入；MCP 不能提交生成时支持内置浏览器或 Computer Use 界面提交与回填。用户要求在画布内一站式制作或返工影片时使用。
metadata:
  version: "3.0.0"
  displayName: AI 影视工作室（MCP 画布单画布全链路）
---

# AI 影视工作室 · MCP 画布单画布全链路

目标是交付可播放的成片、字幕与质检报告，不以方案代替成片。完整创作规则沿用本技能 `references/`；本入口只改变画布的调度与数据流，**不降低创作、授权和验收标准**。

## 启动闸门：先选择画布

**每次重新加载本技能，在读取剧本、立项、创建或更新项目、执行任何阶段之前，必须先让用户选择画布。**

```powershell
node $s/canvas_registry.mjs --menu
```

把候选列表原样交给用户，候选至少包含：

- 历史使用过的画布，按最近使用排序，显示 provider、workspace、board 和 Codex MCP 服务名（或直接端点）
- `添加新画布`

用户没有明确选择前，不得创建项目、读取素材或发起生成。用户本轮已经直接点名某个画布时，视为已选择，但仍要执行 `--select` 写入选择留痕。

```powershell
# 选择已有画布
node $s/canvas_registry.mjs --select <序号|ID>

# 添加新画布：先在 Codex config.toml 配好 MCP，再引用服务名
node $s/canvas_registry.mjs --add --id <ID> --label "<名称>" --provider <提供商> `
  --workspace <工作区目录> --board <画布名> --codex-server <CODEX_SERVER_NAME>
node $s/canvas_registry.mjs --select <ID>

# 新建项目时直接套用本次选择
node $s/new_project.mjs --dir $p --title "片名" --canvas-from-registry

# 已有项目切换画布（绑定不同画布时必须先得到用户确认，再加 --force）
node $s/canvas_registry.mjs --apply --project $p
```

注册表默认是 `~/.codex/canvas-registry.json`，可用 `AI_FILM_CANVAS_REGISTRY` 覆盖。项目只记录 Codex MCP 服务名，不保存地址和 token；可另存供人打开的 `web_url` / `model_probe_urls`（不得含凭据）。画布没有配置到 Codex 时，才回退到直接写 URL/命令和 `tokenEnv`。选择后先跑 `preflight_environment.mjs --project <项目>`；连接失败就回到候选菜单重选或补配置，不能跳过启动闸门。

项目侧必须留下 `00_producer/canvas-selection.json`，且 `provider/workspace/board` 与 `project.json` 一致。`canvas_workflow.mjs` 在进入 `canvas` 及后续画布阶段前会硬校验该记录；默认值、缺失或与项目绑定不一致都会直接退出 2。旧项目先执行：

```powershell
node $s/canvas_registry.mjs --apply --project $p
```

## 单画布契约

一个项目只绑定一张主画布，默认 `ai-film-studio-canvas`。所有故事、剧本、分镜、角色/场景/道具、首帧、视频、配音、成片和质检记录均由这张主画布串联，禁止把不同阶段分发到多张工作画布。主画布默认是 Toonflow；其他画布只要通过完整 MCP 契约检查，就可以替换为主画布。

其他画布的 MCP 只提供部分能力时，**不要把它伪装成画布**：继续用 Toonflow 作主画布，把该工具登记为外部**生成源**（`generation_source`），在其网页端或独立应用窗口提交生成，再把结果回灌 Toonflow 节点。网页目标优先用 Codex 内置浏览器，独立应用或不兼容网页用 Computer Use；生成源不是第二张画布，不改变 13 阶段、单画布或人工验收闸门。

## 画布提供商（MCP）

- 提供商配置写在 `00_producer/project.json` 的 `canvas` 块：`provider`、`workspace`、`board`、`mcp`、`tools`、`nodeTools`，以及可选的 `ui_target` / `app`。旧项目的 `toonflow` 块继续兼容读取，新项目优先读 `canvas`。
- 内置 `toonflow` 适配器；其他提供商优先用 `mcp.server` 引用 Codex 已配置的 MCP，项目只保存服务名，地址和 token 留在本机 `config.toml`。没有配置到 Codex 时才直接写 `url`/`command`，HTTP 鉴权用 `mcp.tokenEnv`。stdio 命令必须显式设置 `mcp.allowCommand: true`。完整契约、字段和示例见 [canvas-providers](references/canvas-providers.md)。
- 画布必须通过 `tools/list` 的完整契约检查。只有 `list_models`、`prepare_creation`、`get_task_status` 这类有限 MCP 不能绑定为主画布；可以继续用 Toonflow 作画布，并通过 `canvas_registry.mjs --add-source` 把该工具登记为 Computer Use 生成源。**生成源不要求 MCP**：网页端给 `--web-url`，独立应用给 `--app-id <应用ID或exe路径>`（可加 `--window-title` / `--launch-app`），两者都不需要 MCP；有 MCP 时才额外探测模型/任务能力。无 MCP 的生成源不会自动给出模型清单，模型仍要先用 `cu_model_probe.mjs` 观察并由用户确认；只有确认记录才会进入渠道清单。仍有 MCP 能力的服务也可以继续用 `model_source.mjs` 作模型/草稿源。两者都不替代主画布，也不能绕过 `canvas/assets/frames/videos` 的阶段闸门。
- 画布工具至少要实现 `getCanvas`、`addCanvas`、`switchCanvas`、`findCanvasNodes`、`addNode`、`deleteNodes`、`moveNodes`、`connectNodes`、`deleteEdges`、`nodeTools`，以及 `node:setText`、`node:getConfig`、`node:setConfig`、`node:setPrompt`。不同工具名通过 `canvas.tools` 映射，参数默认直传；Toonflow 使用 `envelope: "toonflow"`。
- 任何画布工具都不能只靠“文件存在”冒充阶段完成；本技能的 13 阶段闸门和人工验收留痕不变。

## 生成提交：MCP 或界面提交

画布结构完整，不等于 MCP 能提交生成。项目在 `canvas.generation_submit` 声明提交方式：

| 取值 | 含义 | 适用 |
| --- | --- | --- |
| `mcp` | 由 `node:generateImage` / `node:generateVideo` 提交 | Toonflow 及实现生成工具的完整画布 |
| `computer-use` | MCP 只建节点、配提示词；生成按钮在画布网页或独立应用界面点击 | 有界面、但 MCP 没有生成提交工具的画布；网页优先内置浏览器，应用或网页不兼容时用 Computer Use |

渠道按模型和生成源一起确认。同名候选用 `plan_channels.mjs --image-source` / `--video-source` 明确选择 `canvas` 或生成源 ID；混排两槽分别用 `--video-source-fl2va` / `--video-source-ref2va`。不要仅凭模型名判断提交方式。

`computer-use` 的硬流程：

1. 先跑 `canvas_workflow.mjs --stage assets|frames|videos --detach`。脚本只配置节点，阶段停在 `awaiting_ui`，并写 `00_producer/ui-generation-plan.json`；不会调用生成接口，也不会计费。
2. 读取计划，逐项核对节点标签、模型、比例和提示词。计划与画布不一致时停止，先修配置，不能边点边改提示词。
3. 界面提交是付费动作，要求项目 `budget.paid_allowed=true`。先把本轮完整计划展示给用户，并一次性确认整批任务的费用范围；取得授权后运行 `ui_generation.mjs --begin --allow-paid --from-user --budget-note "<额度与范围>"`。这份授权绑定当前计划，覆盖其中全部任务，不是逐镜授权；没有授权，`--mark submitted/succeeded` 会被拒绝。
4. 网页目标优先使用 Codex 内置浏览器的现有标签页和 DOM 控件；整阶段复用同一标签页与浏览器会话。网页上传若弹出 Windows/macOS 原生文件选择窗口，仅该窗口切换到 Computer Use，按计划中的工作区绝对路径选择文件；窗口关闭后核对网页已显示正确文件名/缩略图/数量，再回到原 Codex 内置浏览器标签页继续网页操作。不要因此整批切换到外部浏览器或新建标签页。仅在内置浏览器不可用、无法登录/操作网页或不能保存项目内截图证据时，才将网页阶段整体回退到外部浏览器 Computer Use；独立应用始终使用 Computer Use。批次授权有效且计划未变时，按计划连续提交全部待处理任务；不得因每镜的 `--mark submitting/submitted` 留痕而逐镜询问或重复 `--begin`。视频点击生成前必须先用 `ui_generation.mjs --mark <任务ID> --status submitting --evidence <项目内截图>` 预留逐镜次数；只有预留成功才可点击。点击后记 `submitted`，结果记 `succeeded|failed|unknown`。Toonflow MCP、网页和独立应用视频共用 `budget.max_generation_attempts` 与 `generation-journal.json`，默认每镜 3 次；超限立即停止自动生成并转人工核对，只有人工执行 `--approve-retry <镜头ID> --by <批准人> --note <根因与修改>` 才一次放行。仅计划变化、授权范围变化、次数超限或 `unknown` 等需人工判定的状态才暂停批次并重新确认。掉线后先用 `--status` 核对授权与任务状态，再复用原标签页/窗口续接，不重复建计划或重提未知状态任务。没有可用界面工具时停在 `awaiting_ui`，让用户手动提交后记录同样的证据。
5. 运行 `ui_generation.mjs --reconcile --stage <阶段>` 从画布节点回填媒体、更新台账和资产清单，再重跑 `canvas_workflow.mjs --stage <阶段>`。回填只接受本轮授权后、有 `submitted` 留痕的节点媒体；计划输出路径里的旧文件不算完成，媒体时间早于授权也会保持待完成。回填不通过时阶段仍是 `awaiting_ui`，不能进入联系表或人工验收。

外部生成源复用同一套界面提交流程，但项目同时保留：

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
    "label": "<SOURCE_LABEL>",
    "provider": "<SOURCE_PROVIDER>",
    "server": "<CODEX_MCP_SERVER>",
    "ui_target": "web",
    "web_url": "https://<生成源网页端>",
    "submit": "computer-use"
  }
}
```

独立应用把 `ui_target` 改为 `app`，用 `app.id` 指向 Computer Use 可识别的应用 ID 或 `.exe` 路径；`window_title` 用于多窗口定位，`launch: true` 表示窗口未开时先启动。应用目标不需要 `web_url`：

```json
{
  "generation_source": {
    "id": "<SOURCE_ID>",
    "label": "<SOURCE_LABEL>",
    "provider": "<SOURCE_PROVIDER>",
    "server": "<CODEX_MCP_SERVER>",
    "ui_target": "app",
    "app": {
      "id": "F:\\Apps\\Canvas.exe",
      "window_title": "Canvas Board",
      "launch": true
    },
    "submit": "computer-use"
  }
}
```

此时 `plan_channels.mjs` 会把生成源里已确认的模型与 Toonflow 内置模型放进同一份渠道清单；Toonflow 节点只承载提示词、比例和参考，不写入生成源专属的 provider/model ID，避免 `node:setConfig` 拒绝未知模型。提交后结果按计划放到 `08_records/generation-source/intake/<source_stem>.<ext>`，`--reconcile` 再回灌节点。

内置浏览器与 Computer Use 都只能执行计划内的界面操作：不得代替用户做资产/首帧/内容验收，不得跳过授权，不得把“已点击”写成“已生成”，不得用截图代替真实媒体文件。详细步骤见 [canvas-computer-use](references/canvas-computer-use.md)。

如果模型只出现在画布网页端或独立应用界面的选择器、MCP 模型清单没有返回，先做一次**可选的网页/应用模型探测**（见下方阶段 0 的“网页端/应用模型探测”）。网页目标优先使用 Codex 内置浏览器观察现有标签页；不可用或页面不兼容时回退到外部浏览器 Computer Use。独立应用使用 Computer Use。探测只观察模型选择器并保存截图，不点击生成；确认结果也不会绕过渠道闸门。启用外部生成源时，探测目标优先指向生成源网页端或应用窗口。

布局按固定区域阅读：

| 区域 | 内容 | 权威记录 |
| --- | --- | --- |
| `x≈-2400` | `STORY`、`SCRIPT · E0x`、`BOARD · E0x`、运行状态 | 故事、剧本、分镜的本地快照与画布同步台账 |
| `x≈0…1200` | 定样、资产板、首帧与逐镜视频 | `05_assets/`、`06_video/video-tasks.json` |
| `x≈1800` | 配音节点 | `05_audio/voice-manifest.json` |
| `x≈2400` | `DELIVERY · film.mp4` 等成片节点 | `07_delivery/`、时间线、QC 与内容验收 |

画布是统一操作入口，本地快照是恢复、审计和渲染输入；两者不是各自为政的两份项目。不得直接修改画布 JSON 代替节点工具。

## 减少往返的硬规则

1. 一次流程只创建一个 MCP 会话；不要让每个脚本各自初始化、读取应用状态、切换项目。
2. 画布节点清单、模型配置在本次运行中缓存；用户手工修改画布后，重跑前通过 `--pull` 明确回读，不拿缓存冒充实时人工修改。
3. 创作文档按内容摘要做差量同步；未变内容不重写、不重新读取，不把长剧本或全画布大对象塞入对话。
4. 图片、音频、视频只传工作区相对路径、MIME、任务 ID 与摘要，**禁止 Base64 经 MCP 或聊天往返**。生成结果只在画布/工作区落盘，再按需要建立路径引用。
5. 分页读取全部画布节点，按标签与文件内容 SHA 复用已有节点；同一张图被多个镜头/资产引用时只建一个共享图片节点，再从它分别连线。批量连线合并到一次 `connectNodes`（单次不超过 64 条）。失败先查原任务状态，不能用重新触发生成代替查询。
6. 本地仅保留必要的项目快照、台账、联系表与交付件。这是可靠性与验收需要，不是反复搬运媒体。
7. 不为提速取消闸门、跳过首帧审查、合并未授权生成或把“已开始”写成“已完成”。
8. 付费批量生成一次只启动一个阶段；用 `--detach` 后结束 turn，后续只读 `--job-status` 摘要，不在对话里高频轮询。
9. 看图先走联系表或 512px 缩略图，并用 `review_media.mjs` 登记；原图只用于已定位失败镜头，每轮最多 1 张。
10. 在 Codex 对话里，`canvas/assets/frames/videos/render/review/publish` 不得前台等待。超过约 60 秒没有流事件会出现 `stream disconnected before completion: idle timeout waiting for SSE`；这不是上下文超限。必须 `--detach` 后用 `--job-status` 轮询，只有真实终端排障才加 `--foreground`。
11. 共享画布 MCP 会话同样受 `--timeout` 约束：远程客户端与服务端都要在额度内失败并清理 pending，任何一侧都不能无限等待；只报“已定位节点”却长时间无新增日志时，按超时故障处理（查日志 mtime 与 `--job-status`），不要误当成仍在生成。大请求（如 60 KB 以上的 `node:setText`）会拆成多个 TCP 分块，共享会话必须逐块拼完整再执行；`canvas-session.test.mjs` 已覆盖这一路径，不能靠调大超时掩盖分包停读。

## 与旧技能的差别

`ai-film-studio` 的旧桥接每阶段建立独立连接并重复读取状态。本技能通过 `canvas_workflow.mjs` 启动本地共享会话，子进程复用同一个 MCP 客户端；`canvas-runtime.json` 只保存画布绑定与底层任务缓存。模型清单只在当前进程内缓存，不跨机器、跨进程复用。

首帧免费干跑只配置节点与参考，不写空联系表。配置结果写入 `05_assets/frame-tasks.json`，缺图时阶段停在 `00_producer/frame-config.json` 并列出待生成镜头。首帧付费生成单独授权。默认出图后看联系表逐镜验收。路线 A 分集模式按下文处理低风险空镜抽检和单图接力。

`00_producer/canvas-workflow.json` 是唯一的 13 阶段状态台账，依次为 `intake → spec → channels → style → script → storyboard → canvas → assets → frames → videos → render → review → publish`。每次只执行第一个未通过阶段；未通过前置时退出码 2，不能用 `--prepare`、`--deliver` 或 `--stage` 越级。`pending/running/failed/awaiting_approval/awaiting_ui/stale/passed/blocked` 分别表达未开始、执行中、失败、待人工、待界面提交、已失效、通过和被前置阻断。旧版 `canvas-runtime.json` 中的 `publish/deliver=passed` 不会升级为本流程通过。

横向引擎不新增第 14 个阶段，而是挂在这条流水线上：

- **Job Engine**：`generation-journal` + `retry-budget` + `job` 项目锁 + `reconcile_generations`；负责幂等、对账、断点恢复和费用边界。
- **Quality Engine** 在 `videos` 内按集自动初筛。`review_batch.mjs` 负责状态、差量复审和人审登记，按 `report_id` 幂等写入跨 Take 问题账本。
- **Repair Engine**：`repair_queue` / `repair_execute` / `generation_authorize`；失败分类、最小修复方案、人工批准、隔离暂存、二次生成授权。
- **Continuity Engine**：`plan_continuity` + `audit_seams` 做确定性接缝检查；审核批次刷新 `shot-dependency-graph.json`，把相关镜头范围写入问题记录，供局部复审规划，不自动扩大重生成范围。SSIM 只做证据，不替代动作、视线和因果判断。
- **衔接决策**按当前模型的真实参考能力逐镜执行。每集首镜用 `open`。Ref2VA 默认用本镜图重锚或借上一镜视频运动结构。仅需一张图承接动作时，明确写 `link.mode=image-relay`，只传上一镜可用段末帧这一张图。要从视频结尾继续，写 `video-continuation` 并确认 `videoReference>0`。两者都用 `anchor=new-composition`，限同集同场景紧邻镜头，缺能力时阻断。强首帧接力用 FL2VA 的 `action-continuous` 和 `tail-frame`。详见 `references/04-storyboard.md`。
- **生成与验收**只让有实际依赖的镜头等待。网页和独立应用先回填上游，再核对片段哈希与参考槽位，禁止上传占位图。首帧接力、单图接力和视频延续保留起始画面。Ref2VA 的纯图衔接、单图接力和视频参考均在接缝审计阶段记录人工看片依据，任一侧片段变化都需重审。不要为此在生成批次内逐镜索要确认。
- **Asset Engine**：`asset-manifest` + SHA-256 共享 + `review_media` + 审批指纹；只复用文件内容相同的素材。
- **Model Engine**：`model-prompt-specs` + `model-prompt-adapter` + 专用 renderer；先定模型/线路，再选提示词规范。
- **Quality Control Center**：`quality_control.mjs` 只读汇总 13 阶段、问题账本、修复队列、审核缓存、生成后验收与成本数据；未知成本保持 `Unknown`，不推算金额。

**文件存在不等于阶段完成**：每阶段必须有当前输入摘要、执行开始/结束和证据；人工阶段另存带说明、来源与确认时间的审批。上游输入或媒体变化、上游重新执行后，本阶段和下游旧通过自动失效。待审批阶段在执行完成到人工确认之间若输入或验收对象变化，也会直接失效，不能继续用旧结果审批。人工阶段的审批只绑定本阶段真正决定的字段：后续写规格、渠道或风格不会反过来让上游审批失效，但本阶段决策字段一变（例如立项后改题材、规格后改分辨率）就立即失效。资产审批写入 `00_producer/asset-approval.json`；首帧逐镜记录与全量审批分别为 `04_storyboard/must-hit.json`、`04_storyboard/frame-approval.json`；单集内容验收写入 `07_delivery/content-acceptance.json`，七项逐项记录；声音验收写入同目录 `audio-qc.json`。

目录输入按递归文件 SHA 计算，目录内改图也会使审批失效。资产审批记录当前清单中的逐资产文件 SHA；首帧审批同时绑定分镜与全部首帧。只有全部校验通过后才写独立审批与阶段通过，不保留“文件已通过、阶段未通过”的半成品记录。纯本地前置阶段不启动画布 MCP；`--prepare` / `--deliver` 逐阶段推进，只校验当前阶段的真实前置。

系列项目按 `E01/E02...` 分别校验时间线、成片、技术 QC、七项内容验收、声音专项验收和发布包。每集验收分别写入 `07_delivery/episodes/EXX/content-acceptance.json` 与 `audio-qc.json`。路线 A 可按集独立确认交付，整剧发布要求全部集通过。`--combine-series` 的正式合集仍使用 `06_edit/timeline.json`、`07_delivery/film.mp4` 和主交付目录的验收记录。`06_edit/timeline-master.json` 只用于逐集完成后的衍生母版，不能替代逐集 QC 与内容验收。

同一画布的现有创作/生成节点由原技能的成熟脚本创建和维护；新增的 `canvas_hub.mjs --sync-delivery` 将配音与成片镜像到同一画布。它们共享连接，不是第二条独立工作流。

## 标准执行顺序

### 0. 创作与渠道确认

必须先确认创作九项、改编范围（长文）、渠道/模型、导演风格。用户已在对话明确给出的信息视为确认，不重复问；用户说“你定”才使用 `--assume`。未确认前禁止写定稿、生成资产或提交付费任务。

用户没有直接给出时长时，不能只问“要多少分钟”，也不能套平台建议或常见短片长度。先读剧本，判断单支还是系列、推荐集数与每集体量，给出 2–3 个方案及取舍，再让用户选定或自填。推荐依据写进立项说明，用户确认后才写入 `duration` / `episodes`。

导演风格同样不能由 Agent 默认：先 `pick_style.mjs --project <项目>` 出 3 条候选（按剧本的题材/受众/画风匹配排序）交给用户选，用户可以挑其中一条、指定别的风格 ID，或明确说“你定”。写确认记录时必须用 `--from-user` 标明来源来自用户；只有用户说“你定”才用 `--assume` 记为 Agent 决定。禁止把 Agent 自选写成“用户在导演风格候选中选择”。

画幅与分辨率是两次独立选择：**先只选比例，再按已选比例选择 720P / 1080P / 2K**。平台只建议比例，不代替用户确认，也不自动决定分辨率。映射统一取长边 1280 / 1920 / 2560，例如 `9:16 + 1080P = 1080×1920`、`4:5 + 720P = 1024×1280`。模型清单里的 `768P` 等非标准档位按最接近的标准档归类（`768P→720P`、`1440P 及以上→2K`），不改变用户三档选择。已确认规格进入渠道封印，并约束分镜、首帧与视频提示词、模型节点、时间线和 QC。

制作路线与模型同样是两次独立确认，且**必须在写分镜之前完成**：先让用户从 A 图生视频 / B 首帧运镜 / C 实拍混剪里选路线（`plan_channels.mjs --route <A|B|C> --from-user`，只写 `channels.route_selection`，状态停在 `partial`）；若用户选 A，脚本会读一遍画布工具真实可用模型给出推荐，但也允许用户手动指定；用户确认图片/视频模型与衔接方式后，再用 `--from-user` 写 `channels.model_selection`，状态才升到 `confirmed`。没有用户来源（`--from-user` 或用户明确说“你定”后的 `--assume`）时脚本拒绝写回；旧项目里没有来源的 `channel_status: confirmed` 会被判为未确认，必须重走一次闸门。先写分镜再把模型标成 confirmed 一律视为跳过闸门。

路线 A 内部还要**先看模型、再看线路**：`channel-plan.md` 的“视频模型 → 线路 → 渲染器”表会先列出每个视频模型实际可用的 FL2VA / Ref2VA 及对应渲染器。用户先选模型，再从该模型标为“可选”的线路里选衔接方式；标为“不可选”的线路不要展示，也不要传 `--segment-link`。模型规范未覆盖某条线路时直接阻断，不能靠 `compatible` 策略回退通用模板。

提示词规范同样要落到用户确认：`compatible` 策略下，未覆盖或仅 provisional 的模型会把缺口写入 `channels.prompt_spec_gaps`，渠道停在 `partial`；把缺口表交给用户，明确接受能力推导写法后再用 `--accept-provisional-specs "<依据>" --from-user` 重跑，才写 `channels.prompt_spec_ack` 并升到 `confirmed`。换模型后摘要变化，旧接受记录自动失效。严格项目可改用 `--strict-prompt-specs`，缺规范直接阻断。

提示词语言也要单独确认：用户要中英对照时，用 `--prompt-language bilingual --from-user` 写回 `channels.prompt_language`；`en` / `bilingual` 会让分镜阶段强制校验 `prompt_i18n.en`。不指定时保持 `auto`，不改变老项目。

#### 必问：网页端/应用模型盘点（界面工具）

`channels` 预检只列出画布 MCP 返回的模型。确认路线和模型之前，必须先问用户：**除画布内置模型外，是否还有网页端或独立应用里的可用模型？** 用户确认没有，才可按内置清单继续；用户说有，就先登记生成源或网页目标并做一次模型探测。否则会把真实可用模型误判为不存在，后面按错误模型选线路和提示词规范。

外部模型与内置模型对用户是同一份候选清单，区别只在提交方式：内置模型通常走 `mcp`，外部模型走 `computer-use`。探测不是新的第 14 阶段，也不改变 13 阶段顺序，只作为 `channels` 阶段前的模型盘点证据。

先配置探测目标：网页画布写网页端地址，独立应用写 `ui_target: "app"` 和 `app.id`。探测计划会输出实际目标，供用户打开或由界面工具导航。默认读画布目标；启用外部生成源时优先读生成源：

```json
{
  "canvas": {
    "web_url": "https://<画布网页端>",
    "model_probe_urls": {
      "image": "https://<画布网页端>/<图片模型选择页>",
      "video": "https://<画布网页端>/<视频模型选择页>"
    }
  },
  "generation_source": {
    "id": "<SOURCE_ID>",
    "provider": "<SOURCE_PROVIDER>",
    "ui_target": "app",
    "app": { "id": "F:\\Apps\\Canvas.exe", "window_title": "Canvas Board" },
    "submit": "computer-use"
  }
}
```

网页目标的 `web_url` 是浏览器里能打开的界面，不是 MCP API；`model_probe_urls` 可省略，省略时回退到 `web_url`。应用目标没有网页地址时按 `app.id` / `window_title` 定位窗口。不要把 token、API key 或用户名密码放进链接，使用浏览器登录态。

```powershell
# 1. 生成探测计划：先打印画布网页端/模型选择页链接；只观察，不提交、不计费
node $s/cu_model_probe.mjs --project $p --plan --media video

# 2. 网页优先用 Codex 内置浏览器复用现有标签页；应用或网页不兼容时用 Computer Use。只观察并截图，不点生成
node $s/cu_model_probe.mjs --project $p --record --media video `
  --label "<界面显示名>" --provider-id "<供应商ID>" --model-id "<模型ID>" `
  --mode "imageReference:9,singleImage" --limit-image 9 `
  --duration-resolution '[{"duration":[5,10],"resolution":["720P"]}]' `
  --evidence "08_records/cu-model-probe/evidence/video-models.png"

# 3. 用户确认型号、线路和参考上限后才升为 confirmed
node $s/cu_model_probe.mjs --project $p --confirm --media video --id "<记录ID>" `
  --from-user --note "用户确认网页显示名对应 <供应商>/<模型>，走 Ref2VA，图参考上限 9"

# 4. 回到正常渠道预检；已确认记录才会出现在模型清单
node $s/plan_channels.mjs --project $p
```

- 只有 `confirmed`、截图哈希未变、`provider/modelId/mode` 完整、画布/生成源绑定未变的记录才会进入 `channel-plan`。
- `--plan` 会输出实际目标：网页端显示 `画布网页端` 与当前媒体的 `模型选择页`，独立应用显示 `画布应用` / `外部生成源应用`；没有目标时只提示补配置，不阻断登记，但不要拿 MCP API 地址代替。
- 网页显示名不能自动映射成 `provider/modelId`；缺一项只能登记为候选，候选永远不能用于生成。
- 画布 `generation_submit=mcp` 且没有外部生成源时，网页端或应用端独有模型会被阻断；启用 `generation_source.submit=computer-use` 后，它会与内置模型一起进入渠道清单。
- 生成源模型不写入 Toonflow 节点的 `providerId/modelId`；节点只写提示词、比例、参考等可承载参数，提交与结果回灌走界面工具。
- 外部生成源确认到 MiniMax H3 时，探测记录可用 `--prompt-profile minimax-h3-fl2va` 或 `minimax-h3-ref2va` 声明路线渲染器；写成无法解析的字符串会在渠道预检阻断，不能静默回退通用模板。
- 探测确认不写 `channel_status`，不能替代渠道闸门、首帧验收或内容验收；路线与模型仍必须由用户在 `plan_channels.mjs` 中正式选择。

```powershell
$s = Join-Path $PSScriptRoot "scripts" # 或直接填写新环境中的 <技能目录>\scripts
$p = Join-Path (Get-Location) "outputs\片名"

# 每次加载技能后先做：node $s/canvas_registry.mjs --menu 并由用户选择
node $s/new_project.mjs --dir $p --title "片名" --canvas-from-registry
# 用户答复后回填；长文先 plan_adaptation.mjs 并由用户选 A/B/C。
node $s/new_project.mjs --dir $p --brief '<已确认的九项JSON>'
# 第一次只选比例；旧项目改比例时也清除旧分辨率。
node $s/plan_output_spec.mjs --project $p --ratio 9:16 --ratio-only
# 第二次单独选分辨率，完成规格确认。
node $s/plan_output_spec.mjs --project $p --ratio 9:16 --resolution 1080P
node $s/plan_channels.mjs --project $p
# 第一步：只记录用户选定的路线（此时状态停在 partial）
node $s/plan_channels.mjs --project $p --route A --from-user
# 第二步：用户选定模型后再写回，状态才升到 confirmed
node $s/plan_channels.mjs --project $p --route A --from-user `
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>"
# 若 channel-plan.md 列出“待用户接受”的模型，用户确认后再补一次：
node $s/plan_channels.mjs --project $p --route A --from-user `
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>" `
  --accept-provisional-specs "<用户接受能力推导写法的依据>"
node $s/pick_style.mjs --project $p
# 用户选风格后：pick_style.mjs --show <ID> --apply $p --from-user
# 用户说“你定”才：pick_style.mjs --project $p --assume
```

### 1. 创作、分镜与上画布

按当前片型只读所需 reference：选题/骨架/节拍 → 结构闸门 → 剧本保真 → 视觉圣经 → 分镜与段合同 → 提示词/连续性审计。参考索引见 [references/workflow.md](references/workflow.md)。

```powershell
node $s/plan_structure.mjs --project $p --require
node $s/check_dialogue_fidelity.mjs --project $p
node $s/plan_shot_prompts.mjs --project $p
node $s/plan_continuity.mjs --project $p
# 每次只推进当前阶段；人工选择后明确留痕。
node $s/canvas_workflow.mjs --project $p --stage intake
node $s/canvas_workflow.mjs --project $p --approve intake --note "用户已确认九项、时长/集数及改编范围"
node $s/canvas_workflow.mjs --project $p --check
```

规格、渠道、风格分别用 `--stage spec|channels|style` 检查，再以 `--approve <同名阶段> --note "<用户选择依据>"` 留痕；`script`、`storyboard` 必须通过当前报告校验后才进入画布。`--stage canvas` 建立/复用单画布并发布创作节点，不生成媒体；在对话里必须后台执行：

```powershell
node $s/canvas_workflow.mjs --project $p --stage canvas --detach
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
```

画布改 `BOARD` 后先 `--pull`，重跑两道分镜审计与封印，再允许生成。

模型审计发现可安全修正的技术问题时，可先生成候选稿，不直接覆盖分镜：

```powershell
# 输出修改前后、规则原因与仍需导演决策的问题；原分镜不变。
node $s/refine_storyboard.mjs --project $p
# 原分镜人工修改后，明确放弃旧候选稿再生成。
node $s/refine_storyboard.mjs --project $p --regenerate
# 人工核对候选稿后才应用；先隔离复审，再备份原稿、应用、重审封印。
node $s/refine_storyboard.mjs --project $p --apply --confirm-reviewed "已逐镜核对落幅、参考职责与重锚，不改剧情和台词"
```

候选稿只能补参考职责、稳定落幅、保守运镜、重锚与衔接说明等确定性技术约束。动作超预算、超模型时长、台词时长不足等需要改剧情或拆镜的问题保留人工决策；不得靠删错误记录或加 `--force` 放行。应用后重新执行 `plan_shot_prompts.mjs` 与 `plan_continuity.mjs`，并同步画布，旧生成任务和人工验收按摘要失效。

道具连续性靠 `shot.props`，不是靠分镜文字里出现过。凡是画面里需要保持同一造型的手环、玩具、面具、战甲、斗篷，都必须写入对应镜头的 `props`；否则首帧与视频不会拿到道具参考。已绑定道具但视觉圣经还写着受版权保护角色名时，先做原创视觉改写，不要只改名不改造型。

分镜的 `references` 显式控制角色与场景时，`shot.props` 和 `scene_id` 仍会补齐参考；同一角色、道具或场景只连接一次。单场景定向返工直接复用该场景主图，不生成单格宫格。

分镜定稿按模型真实能力经过 `scripts/lib/model-prompt-adapter.mjs`：强首尾帧、仅参考图和多模态参考使用不同提示词结构。模板解析顺序是模型声明的 `prompt_profile` → `references/model-prompt-specs.json` 的精确 `provider/modelId` 条目 → 能力推导；禁止按模型名称猜厂商私有规则。每个实际图片、视频、音频参考必须有明确用途、保留内容和禁止带入内容，统一写入 `reference_manifest`；缺用途、超模型预算或参考职责不完整时阻断，不能静默丢素材。规范条目还可声明语言、`max_chars`、`renderer`、单类型/混合参考上限、参考标签、段落顺序和 `negative_mode`；超长或要求独立 negative 字段时在生成前阻断。Seedance 2.0/2.5 的 Ref2VA 走 `seedance2` 专用渲染器：使用 `@图片N/@视频N/@音频N`，人物锚定成 `<角色名>`，单组图片最多 9 张、提示词硬上限 2000 字，并区分“视频延长”与“运动结构参考”。默认策略 `compatible` 允许能力推导兜底并警告；项目 `prompt_spec_policy` 或 `--strict-prompt-specs` 设为 `verified` 时，缺规范、provisional、路线/媒体不匹配都阻断。旧项目须给角色、场景、道具显式补 `references[].use` 后重新审计封印。`plan_shot_prompts.mjs` 同时把已确认的画幅、分辨率与 `platformPrompt` 写入报告，并校验分镜画幅/尺寸；不一致按硬问题阻断，不能只靠生成阶段兜底。规范目录用法见 [references/model-prompt-specs.md](references/model-prompt-specs.md)。

首帧提示词按 MUST-HIT 选择关键帧落点：硬约束命中结束态或中段态时，直接生成该完成瞬间，不能同时要求起始悬空态；纯白/纯黑满屏转场必须生成无主体纯色帧。试片失败先改命中镜头的提示词，不批量放大未验证批次。`--force-frames` 未付费时只重配节点与参考；旧图即使仍在磁盘上也必须标记为未就绪，不能进入联系表或 MUST-HIT 通过。生成失败同样保留旧图作历史证据，但就绪状态以 `05_assets/frame-tasks.json` 的 `frame_ready` 为准，不能只看文件存在。重配后旧图的 `pass/fail` 会按新素材退回 `pending`，需对新图重新验收；`pending` 不等于“从未生成”，汇报时要区分返工与首批未生成。`--max-shots` 按“已提交请求”计数：HTTP 4xx/5xx 或等待失败也可能已接单/计费，不能把额度退回；因此一批 20 次请求可能只有不到 20 张成图。批次摘要必须分别报告 ready 与 failed，不能用 `failed: 0` 掩盖失败请求。

首帧不出现未登记角色：画面只允许主体与道具，模型新增的路人、人形剪影、女性/儿童替身都按失败处理。战甲已完成佩戴的镜头必须强制闭盔（覆盖头发、脸与皮肤，光带按参考图发光）；戴盔过程（合拢/组装/摘下）不套用。若道具参考本身有闭盔而生成仍露脸，保留 `characters` 的剧情身份，把该角色显式参考改为 `use: "suppress_identity"`，只向模型提供闭盔道具与场景；不要删除角色或绕过缺参考校验。`sync_canvas --status` 必须把未覆盖的分镜集也算待同步，不能只看 mtime 就报“已同步”。

视觉版权闸门会扫描视觉圣经与分镜中会进入图像提示词的品牌/角色名，报告写到 `08_records/rights-audit.json`。有画面风险时 `storyboard` 与 `assets` 阶段会拒绝通过：

```powershell
node $s/audit_rights.mjs --project $p --json
# 仅当用户明确决定保留某角色、并接受平台与相似性防护风险时：
node $s/audit_rights.mjs --project $p --approve --note "<用户决定与发布范围>"
```

台词里提到英雄名可以单独记录为“提及”，不强制改写；若用户要求台词保真，优先保留台词、只把视觉造型改为原创致敬。模型因相似性防护拒绝生成时，不得靠反复重试或换措辞绕过，应修改造型或取得用户的新决定。

### 2. 资产与首帧

#### 路线 A 系列生产

新建路线 A 多集项目优先按集生产。整剧共用立项、画幅、模型、风格、主画布和资产验收。已完成的分镜通过审计并上画布后，可先推进对应集，不必等后续集分镜。`episode_id` 是从 1 起的正整数且 `shot_id` 全剧唯一。未覆盖计划集数时，未准备的集显示为阻断，不能整剧交付或生成系列合集。先完成 E01 的视频审核再扩大批次。历史项目默认沿用整剧入口，切换前先对账旧界面计划，逐集重新核对首帧；不要把历史总签字拆成逐集授权。

`--episode E01` 覆盖第 9 至 13 阶段。`00_producer/canvas-workflow.json` 的 `episodes` 记录各集进度。每次先查 `--check --episode E01`，整剧 `--check` 汇总各集。同一项目一次只运行一个写任务。首次按集启动 render 后，后续交付均带集号。历史整剧交付可继续沿用整剧入口。

1. `canvas_workflow.mjs --project $p --stage frames --episode E01 --detach`。首帧齐全且任务就绪时本地出联系表，不重新建节点。MCP 生图有本批明确授权后才加 `--allow-paid --budget-note "<授权依据>" --max-shots <上限>`，可按渠道允许的并发加 `--concurrency 2`（1–8，默认 1）。定向返工同时给 `--shots <本集镜号>` 与 `--force-frames`。
2. 看 `05_assets/review/ai/E01/index.md`，默认全检。用户选用抽检时先运行 `audit_must_hit.mjs --project $p --episode E01 --sample --json`。仅同段、同场景、同景别、同参考图的连续低风险空镜，每四镜看第一镜。集首尾、人物、对白、MUST-HIT、转场、风险镜头与缺证据镜头逐镜看。只对实际看过的镜头用 `--mark "S001=pass,S002=fail" --note "<依据>"` 登记。样本失败则同组转全检。`sampled` 记录对应样本和参考摘要，样本通过才可覆盖。核对后用 `canvas_workflow.mjs --project $p --episode E01 --approve frames --note "<本集人工确认>"`，审批写入 `04_storyboard/frame-approval/E01.json`。历史记录用 `--check-history` 只读核对。
3. 有后期对白先完成配音，`voice_acceptance.mjs --project $p --episode E01 --approve --note "<试听依据>"`。整剧有效的试听记录也可用。`canvas_workflow.mjs --project $p --episode E01 --stage videos --detach` 按本集执行；MCP 生成需独立付费授权，复审不带付费参数。批审、失败上限、重试与修复审批仍按原规则。
4. 网页和独立应用的 `ui_generation.mjs` 每条操作（包括查询、授权、预留、回填、重试）都带同一 `--episode E01`。计划和授权在 `00_producer/episodes/E01/`，不要重建未对账的批次。`--job-resume` 本身不传集号，自动沿用原批次范围。已进入分集模式后，不用整剧 `--prepare` 推进首帧，不用 `--deliver` 代替分集视频复审。

5. `canvas_workflow.mjs --project $p --episode E01 --stage render --detach` 渲染本集并执行技术 QC、接缝审计。随后 `--stage review --detach`，看片、听音。用 `review_content.mjs` 和 `review_audio.mjs` 逐项登记，均带 `--project $p --film 07_delivery/E01.mp4 --timeline 06_edit/timeline-E01.json --qc 07_delivery/episodes/E01/qc-report.json`。完成后在工作流用同一集号 `--approve review --note "<验收依据>"`。
6. 同一集号执行 `--stage publish --detach` 生成发布包并回填主画布，人工核对标题、封面、字幕与清单后再 `--approve publish --note "<确认依据>"`。单集通过只代表本集交付完成。

分集 Ref2VA 已确认图片能力，分镜明确写 `image-relay`、`new-composition` 和同集同场景紧邻上镜 `from` 时，如无指定或已有独立首帧、MUST-HIT 或显式高风险，自动省去本镜独立出图。`relay` 记录接力计划。视频阶段必须等上镜成功，抽取可用段末帧，校验唯一图片槽、尾帧和上镜片段摘要，再完成视频审核和接缝复核。普通重锚、视频延续和 FL2VA 仍准备独立首帧。

以下整剧命令适用于未启用分集的项目。

首帧未验收不得批量生成视频。默认只配置、不计费；用户已明确付费额度/批量时才加 `--allow-paid --budget-note "<批次与授权>"`。

```powershell
# 干跑也按阶段后台执行，不在对话里同步等待
node $s/canvas_workflow.mjs --project $p --stage canvas --detach
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
node $s/canvas_workflow.mjs --project $p --stage assets --detach

# 用户确认本批付费后执行
node $s/canvas_workflow.mjs --project $p --stage assets --detach --allow-paid --budget-note "资产板已获本批授权"
# 资产与首帧分别看图、分别审批；没有 MUST-HIT 的镜头也不能免除整体首帧审批。
# 资产审批前必须至少有一条 review_media 登记（联系表或缩略图均可）。
node $s/canvas_workflow.mjs --project $p --approve assets --note "已核对当前角色、道具、场景与参考绑定"
node $s/canvas_workflow.mjs --project $p --approve frames --note "已逐张核对当前全部首帧与分镜动作"
```

资产看图台账在 `reviews/*.json`，会纳入 `assets` 阶段指纹；登记文件缺失、SHA 变化或没有登记时，资产审批直接拒绝。只写审批说明不能替代看图登记。

资产审批按内容摘要把可归档媒体去重保存到 `05_assets/versions/media/`，版本索引位于 `05_assets/versions/<摘要>.json`。归档用于追溯，不替代当前资产。分集首帧审批核对本集实际引用、参考绑定和共享决策；无关集改动不会单独作废该集审批。

`--prepare` 和 `--deliver` 只用于真实终端手动串阶段，不在 Codex 对话中使用。二者不能携带付费授权；MCP 付费必须指定单个 `--stage assets|frames|videos`，且项目已授权、前置已通过、当前批次已获明确授权。资产用 `--max-assets`，首帧与视频用 `--max-shots` 限制请求数。提交前计入 `00_producer/jobs/<批次ID>.requests.jsonl`，超时或不明回执不退次数。预检不可跳过。一次只启动一个阶段：

```powershell
node $s/canvas_workflow.mjs --project $p --stage assets --detach --allow-paid --budget-note "本批资产已授权"
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
node $s/canvas_workflow.mjs --project $p --job-resume <批次ID>
```

`--detach` 立即返回 `batch_id`，主 turn 可以结束；后台进程继续生成。`--job-status` 只读 `00_producer/jobs/*.summary.json`，不给模型返回完整任务清单。`--job-resume` 不能携带付费参数；原批涉及付费时，仅支持已进入视频媒体检查或审核阶段的无付费恢复。生成中断先对账，`timeout` 不等于失败；确认未完成范围和额度并取得新授权后，才可提交新批次。

所有渠道的视频提交都写入 `00_producer/generation-journal.json`。MCP 在调用生成前写 `submitting` 和幂等键；网页/应用必须先用 `ui_generation.mjs --mark <任务ID> --status submitting` 预留预算，再点击；拿到回执后记录 `accepted / provider_task_id` 或界面 `submitted`。超时或断开只记 `unknown`。`unknown / accepted / running / recovery_pending` 以及“远端成功但本地无视频”都会阻断重提，必须先运行：

```powershell
node $s/reconcile_generations.mjs --project $p --json
node $s/reconcile_generations.mjs --project $p --recover
```

对账只查状态，不调用生成、不取消任务、不重试。只有明确 `failed / cancelled / confirmed_absent` 才允许再次提交。各渠道按 `shot_id` 共用默认 3 次生成预算（`budget.max_generation_attempts`）；达到上限后停止自动返工并转人工审核，记录批准人、时间、根因和修改方案后，一次只放行一笔额外生成。MCP 视频以 `--video-concurrency N`（默认 2，范围 1–8）提交独立镜头；画布配置仍串行，首尾帧/上游视频依赖必须等待成片。明确并发拒绝时后续降为串行；状态不明一律 `unknown`，不可自动重提。Computer Use 视频计划按 `video_concurrency` 与 `depends_on` 分批，依赖镜头等上游回填成功：

```powershell
node $s/toonflow_bridge.mjs --project $p --shots S001 --allow-paid `
  --approve-retry S001 --approve-retry-by <批准人> --approve-retry-note "<原因>"
```

先用 5 张图测一次耗时，再决定并发与批次大小：

```powershell
node $s/benchmark_assets.mjs --project $p --count 5 --allow-paid --budget-note "基准测试 5 张"
```

补充角色板/道具板失败、但定样图已齐备时，可用 `--stage assets --resume-assets` 只重跑免费看板与参考审计。它不会重试付费生成，未完成项写入 `00_producer/asset-recovery.json`，阶段仍停在人工验收，不能据此自动通过。

使用 `make_review_sheets.mjs` 的联系表审查，`audit_must_hit.mjs` 记录结果；看图预算沿用 [references/visual-review-budget.md](references/visual-review-budget.md)。失败后先读 `asset-tasks.json` / `video-tasks.json`，只修复失败项。

联系表出现全黑、大片空白或只有一格有图时，先重生成联系表再审查；这种表不能作为验收证据。混合像素格式必须统一为全范围 JPEG 后再拼接。

需要看单张细节时，先生成 512px 缩略图，再用 `review_media.mjs` 登记；未登记的图片不得 `view_image`：

```powershell
node $s/make_review_thumbs.mjs --project $p --input "05_assets/props"
node $s/review_media.mjs --project $p --session "<验收会话ID>" --task P02 `
  --file "05_assets/review/thumbs/001-P02_master_v01.jpg" --note "核对道具文字"
```

缩略图默认输出到 `05_assets/review/thumbs/`，清单为 `thumbnails.json`；批量阶段不会自动生成，避免为整批资产额外增加耗时。

### 3. 配音、视频、剪辑与质检

路线 A 先全量 `video-tasks.json`，再试点/批量；路线 B 先样张验收；路线 C 使用用户实拍素材。视频付费生成须由用户单独明确授权，不能因资产已授权而自动放行。

路线 A 从任务台账读取逐镜合同：模型、线路、生成源、提交方式、依赖、提示词与参考摘要。用 `--plan-tasks [--episode E01] [--shots S001,S002]` 只读核对。混排可以让 FL2VA 与 Ref2VA 分别走 MCP 或界面；每轮只跑同源、同提交方式的一组，接力镜头等上游成功回填后再提交。遇到需对账或返工的任务先处理，不自动换源或补交下一批。`--progress` 只显示上次记录，不替代执行前的 `--check`。

有后期配音台词时，先生成/更新配音，再用真实时长校验分镜，并整批试听确认后才能进入 `videos`。更改配音、BGM 或音效会让渲染及后续验收失效。音乐和音效须先记录来源/授权，成片 `review` 还要逐项做声音听验。

```powershell
# 有后期对白时，先生成配音并整批试听确认；API TTS 仍需单独的付费授权。
node $s/build_voice.mjs --project $p
node $s/voice_acceptance.mjs --project $p --approve --note "已整批试听：读音、表演和镜头时长通过"
node $s/prepare_video_tasks.mjs --project $p --handle 1
node $s/canvas_workflow.mjs --project $p --plan-tasks

# MCP 视频生成仅在用户明确授权后；界面生成计划使用不带付费参数的 videos 入口。
node $s/canvas_workflow.mjs --project $p --stage videos --detach --allow-paid --budget-note "视频生成批次与额度已确认"
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
# 路线 A 在 videos 内自动初筛。按集集中展示待审项，退出 2 先查原因。
node $s/review_batch.mjs --project $p --json
# 只在取得本集真实逐镜结论后录入，全部处理完继续原阶段，不带付费参数。
node $s/review_batch.mjs --project $p --human-file 07_delivery/quality/human.json
node $s/canvas_workflow.mjs --project $p --stage videos --detach
# 首次使用 BGM/SFX 时创建来源台账，补齐来源、授权和凭证后再渲染。
node $s/audit_audio_sources.mjs --project $p --init
node $s/canvas_workflow.mjs --project $p --stage render --detach
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
node $s/canvas_workflow.mjs --project $p --stage review --detach
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
# review_content.mjs 与 review_audio.mjs 分别逐项通过后，登记本阶段人工验收。
node $s/review_audio.mjs --project $p --mark "voice_clarity=pass,music_duck=pass,silence_balance=pass,native_dialogue=na,mix_loudness=pass" --note "耳机和手机外放均已听验"
node $s/canvas_workflow.mjs --project $p --approve review --note "已完整看片和听音，内容与声音验收均逐项复核"
node $s/canvas_workflow.mjs --project $p --stage publish --detach
node $s/canvas_workflow.mjs --project $p --job-status <批次ID>
# 发布包生成后停在 awaiting_approval；核对封面取帧、标题候选与平台清单后再确认。
node $s/canvas_workflow.mjs --project $p --approve publish --note "已核对封面、标题候选与平台发布清单"
```

渲染后继续接缝审计、联系表检查、冷观众四问、静音观看和物理/说话人复核。`auto_film.mjs` 在验收待完成时保留成片并停止发布步骤；系列项目会先把其余集渲染完，再统一停在内容验收，不会只做完 E01 就退出。按原技能记录验收结论后，重跑 `--deliver` 只生成发布包与画布交付节点，不重跑剪辑和 QC。七项内容验收及接缝证据齐全前不生成发布包与衍生版本。90 秒亮点和预告只从主片已有时间线二次剪辑，不重新生成。

## 提示词渲染器矩阵

提示词不是按模型名套一个模板，而是**先看模型、再看线路**：先按完整 `provider/modelId` 命中 `references/model-prompt-specs.json`，再按这一镜的 `fl2va` / `ref2va` 取该路线的 `renderer`。同一模型的两条路线可以使用完全不同的结构。

每次渠道预检都会重新识别模型家族，不依赖上一次缓存：精确命中规范的标“已登记”，只靠 `provider/modelId/显示名/family` 出现 `minimax`、`hailuo`、`海螺`、独立 `h3`、`seedance`、`wan-数字`、`通义万相/wanx` 等名称信号判断出的只标“候选（未登记）”。候选不会自动套专用渲染器；先用 `prompt_specs.mjs --detect --project <项目>` 查看。候选必须由用户确认“真实型号、走 FL2VA 还是 Ref2VA、参考上限、提示词规范”，再补精确规范条目；Agent 不得只凭名称自行登记。精确命中或模型自带对应渲染器时无需重复确认。`--detect --strict` 会在候选未登记时退出 2。

| 模型 | 路线 | 渲染器 | 结构 |
| --- | --- | --- | --- |
| MiniMax H3 | FL2VA | `minimax-h3-fl2va` | 帧对齐指令 + `integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music` |
| MiniMax H3 | Ref2VA | `minimax-h3-ref2va` | `subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music` |
| Seedance 2.0 / 2.5 | Ref2VA | `seedance2` | 导演轨 + `@图片N/@视频N/@音频N` |
| Seedance 2.0 / 2.5 | FL2VA | `seedance2-fl2va` | 首尾帧对齐 + 方向锁 |
| 其他模型 | 任意 | 通用模板 | 按能力推导 |

选定 MiniMax H3 后，画布、网页和独立应用都先读 [H3 分镜写法](references/04-storyboard.md#h3-分镜写法)。逐镜把动作缘由、运镜、表演、对白和落幅写成连续画面，预览时检查动作接缝、说话人和每份参考的用途。

MiniMax H3 的 FL2VA 最多接两张帧图。两张时 `Picture 1` 对齐 0.00 秒，`Picture 2` 对齐结束秒。单张首帧按 I2VA，单张尾帧按 L2VA，均只用 `Picture 1`。Ref2VA 的人物、场景、道具定义成 `<Subject N>`，来源图写在定义内。帧或构图锚点单列 `<Picture N>`。`summary` 带任务类型前缀，`retention_analysis` 按用途逐项说明保留范围。字段名、标签和关系标记保持英文。按渠道语言选择输出，中英对照用 `prompt_language=bilingual` 并补 `prompt_i18n.en`。单段 4–15 秒，提示词上限 7000 字符，无配乐写 `non_diegetic_music: N/A`。

Seedance 2.0 / 2.5 的 Ref2VA 使用 `@图片N/@视频N/@音频N`，每个素材必须写清“只参考什么 / 不参考什么”。视频延长启动句放在纯净提示词最前面；只借运动结构时写进 `参考/连续性声明`，不能写成延长。首帧图只锁第 0 秒；调度图只锁点位、移动路线、摄影机安全区和内外侧；场景角度图只锁拍摄方向、空间透视和固定光源；道具图与首帧/场景角度同段出现时写道具单实例锁。普通真人写实段用项目风格自然语言继承，只有 CG/UE5/MetaHuman/动捕/3A 游戏过场/实时渲染/禁止真人质感才单独输出 `风格锁定`。单组图片 ≤9，单段 4–15 秒，1900 字安全线、2000 字硬上限；06 不改写台词，默认不生成 BGM。

Seedance 的 FL2VA 使用 `seedance2-fl2va` 渲染器：只接受首帧+尾帧两张图片，`reference_limits.image = 2`，不接收 `@视频/@音频` 多模态参考。提示词结构固定为首尾帧对齐 → 素材锚定 → 场景锚定 → 镜头轨 → 声音轨 → 硬锁 → 段末状态。硬锁包含“不得互换首尾帧、不得从尾帧倒放、动作不能提前到达尾帧”。需要视频延续或多模态参考时改用 Ref2VA，不能把 Ref2VA 的 `@图片N/@视频N/@音频N` 结构套到 FL2VA 上。

### 提示词语言与中英对照

`channels.prompt_language` 在渠道阶段随路线、模型一起确认，取 `auto / mixed / zh / en / bilingual`：

- `auto`：没有 `prompt_i18n.en` 时保持规范声明语言；有英文块时自动输出 `===== EN =====` / `===== ZH =====` 对照。
- `en` / `bilingual`：分镜阶段强制要求每镜有 `prompt_i18n.en`，缺字段直接阻断，不能等到生成前再补。
- 节点只提交一种语言：MiniMax H3 提交英文版，Seedance 提交中文原生版；另一版写入 `prompt_reference` 供人工复核，不塞进画布节点。
- 外部生成源的界面提交计划同时保存 `prompt`（提交版）和 `prompt_reference`（对照版）；双语任务缺 `prompt_reference` 时计划直接阻断。
- 脚本不翻译中文正文。H3 用结构化字段（`style / subject / scene / start_state / action / mid_state / end_state / camera_move / sound / must_hit` 等），Seedance 与通用模板用整段 `prompt` 覆盖；对话、歌词和画面可见文字保留原文。
- H3 英文正文建议 350–500 词；中文对照保留英文语法标签、参考标签、关系标记、任务前缀和运镜词，只把描述正文与字段名中文化。

分镜字段、示例与闸门见 [04-storyboard](references/04-storyboard.md) 的“双语提示词”一节。

声明了 `renderer` 就必须由对应实现生成；通用模板会丢失字段、标签和素材职责，`adaptShotPrompt` 会直接阻断，不会静默降级。台账与画布必须共用同一份渲染结果。

## 审核、修复与二次生成

审核结论必须先落成结构化报告，不能只在对话里说“有问题”。每条问题至少包含镜头 ID、类型、严重程度、置信度、证据路径、根因和修复建议；报告与修复队列都不授权生成。

```powershell
# 0. 默认只读查看。需要局部复审或中断恢复时才单独 --run
node $s/review_batch.mjs --project $p
node $s/review_batch.mjs --project $p --run --episode E01
# 相同输入优先复用完整性校验通过的审核报告；要强制复审时加 --no-cache
node $s/review_batch.mjs --project $p --run --no-cache

# 查看 13 阶段与质量闸门摘要；--refresh --report 会写入项目质量快照
node $s/quality_control.mjs --project $p
node $s/quality_control.mjs --project $p --refresh --report

# 1. 从结构化报告生成最小修复队列；先看证据再批准
node $s/repair_queue.mjs --project $p --build
node $s/repair_queue.mjs --project $p --show <repair_id>
node $s/repair_queue.mjs --project $p --approve <repair_id> --by producer

# 2. 已批准方案先建立隔离暂存包；只写候选提示词，不改原文件
node $s/repair_execute.mjs --project $p --stage <repair_id> --by operator `
  --replacement-prompt "修订后的完整提示词"

# 3. 需要重新生成时，单独申请二次生成授权；审批人不能是申请人
node $s/generation_authorize.mjs --project $p --request --repair <repair_id> `
  --shot S001 --prompt-file 06_video/prompts/S001.txt --by producer --reason "动作错误已修订"
node $s/generation_authorize.mjs --project $p --approve <authorization_id> --by reviewer
node $s/generation_authorize.mjs --project $p --preflight <authorization_id> `
  --shot S001 --prompt-file 06_video/prompts/S001.txt

# 4. 用授权提交；提交前会再次核对提示词哈希，授权只能消费一次
node $s/toonflow_bridge.mjs --project $p --shots S001 --allow-paid `
  --repair-authorization <authorization_id> --repair-executor operator

# 5. 返工落盘后差量复审，录入实际人审结果，关闭已解决的问题
node $s/review_batch.mjs --project $p --run --episode E01
node $s/review_batch.mjs --project $p --human-file 07_delivery/quality/human.json
node $s/repair_outcome.mjs --project $p --issue <issue_id> --repair <repair_id> --by <记录人> --outcome verified_resolved
```

**路线 A 的统一验收**在 `videos` 内完成，覆盖单集、多集、MCP、内置浏览器及 Computer Use 回填。路线 B 继续验收样张，C 核实实拍。完整字段和示例见 [短剧批次验收](README.md#短剧批次验收)。

1. 先核对 FFmpeg、FFprobe 和可用的 Codex CLI。确认审核模型额度，正常生成阶段按授权连续执行。片段回填齐全后自动按集审核，禁止逐镜询问、为初筛再次生成视频、用 `--max-shots` 截断验收。状态不明先 `reconcile_generations.mjs` 对账。
2. 硬检后按可用区间抽 3、5 或 8 帧，核对逐帧观察、每条 MUST-HIT 和同集前后接缝。硬检失败、报告无效、明确失败或 Critical/High 均阻断。技术证据按视频及区间复用，镜头报告绑定实际输入。换片复核相邻接缝，共享资产变化只复核实际引用者。相同版本且结论覆盖未变的人审可复用。
3. 从 `07_delivery/quality/index.json` 按集汇总 `pending`、`rejected`、`rows[].reasons`、原片和证据路径。影子模式全量人工看片，集中录入。禁止代签、预填通过或自行启用辅助模式。审核人全审通过、本批无漏检且存在抽检样本后，方可明确授权 `enable_assisted`。后续辅助审核高风险必审，中风险抽 25%、低风险抽 10%，各自向上取整。口型、原声、复杂运动须人工听看。置信度低于 0.90、证据不全或返工均转人工。
4. 普通退回用 `reject`，重大问题用 `major`。按 `episode`（默认）、`model`、`asset`、`reviewer` 或 `project` 范围冻结。处理后逐集 `--run --episode E01` 刷新报告，全量人工重审，最后一次录入显式 `resolve` 才能解除该集冻结。退出 2 先查报告，禁止自动付费重试。
5. `quality_control.mjs` 只读汇总各集、依赖、问题和修复。`07_delivery/reviews/` 保留缓存、跨 Take 问题账本及修复队列。未结严重问题或未闭环修复阻断正式渲染和发布。成本缺数据报告 `Unknown`。审核不能替代资产、首帧、合规、付费、成片内容、声音和发布审批。

已有项目首次初筛自动一次性迁移，亦可先 `review_batch.mjs --project $p --migrate`。保留原始文件，只复用可核实的人工凭证。旧自动放行和旧审核开关不生效。

## 命令职责

| 命令 | 用途 | 副作用 |
| --- | --- | --- |
| `canvas_workflow.mjs --project <项目>` | 只推进第一个未通过阶段 | 人工阶段会停下等待确认 |
| `canvas_workflow.mjs --stage <阶段>` | 执行指定阶段，仍校验全部前置 | 重跑会使下游旧通过失效 |
| `canvas_workflow.mjs --approve <阶段> --note <说明>` | 给已执行的人工阶段登记通过 | 空说明、未执行或对象已变化均拒绝 |
| `canvas_workflow.mjs --prepare` | `canvas → assets → frames` 阶段别名 | 仅真实终端手动排障，不在 Codex 对话等待 |
| `canvas_workflow.mjs --deliver` | 从 `render → review → publish` 中第一个未通过阶段继续 | 仅真实终端手动排障；已通过的阶段不重跑，待验收即停止 |
| `canvas_workflow.mjs --check` | 查看 13 阶段、当前下一歩与失效原因 | 只读，不启动画布会话 |
| `canvas_workflow.mjs --progress` | 快速查看全剧和分集台账的上次状态 | 只读，不复核媒体或审批 |
| `canvas_workflow.mjs --plan-tasks [--episode E01]` | 核对逐镜路线、生成源、依赖和状态 | 只读，不授权生成 |
| `canvas_workflow.mjs --stage <阶段> --detach` | 后台执行单个阶段并立即返回批次 | 写 `00_producer/jobs/` 台账与日志 |
| `canvas_workflow.mjs --job-status [ID]` | 只读批次进度与异常摘要 | 无 |
| `canvas_workflow.mjs --job-resume [ID]` | 恢复可续跑的非付费工作 | 不重放付费批次；`unknown` 任务先对账 |
| `reconcile_generations.mjs --project <项目>` | 只读核对生成台账与画布任务状态 | 不生成、不取消、不重试；`--recover` 才尝试找回已成功输出 |
| `review_batch.mjs --project <项目>` | 查看各集状态和阻断项 | 只读，不调用模型 |
| `review_batch.mjs --project <项目> --run --no-cache` | 强制重跑批量审核 | 更新审核报告、缓存和幂等问题账本 |
| `review_batch.mjs --project <项目> --run --shot <镜头>` | 单镜差量审核 | 其余镜头证据不全时本集保持待审 |
| `quality_control.mjs --project <项目>` | 查看阶段、审核缓存、问题/修复状态和 Render/Publish 闸门 | 默认只读；`--refresh --report` 写入质量快照 |
| `quality_control.mjs --project <项目> --plan-shots S001 --depth 1` | 根据镜头依赖图规划局部复审 | 只输出镜头范围，不执行审核或生成 |
| `repair_outcome.mjs --project <项目> --issue <ID> --repair <ID> --by <人> --outcome verified_resolved` | 记录已复审解决的问题 | 自动查验当前报告、视频哈希、人工结论和修复项 |
| `repair_queue.mjs --project <项目> --build` | 从结构化审核报告生成最小修复队列 | 批准方案不授权执行或生成 |
| `repair_queue.mjs --project <项目> --show <ID>` | 查看单个问题的证据、根因、方案与审批状态 | 只读；不修改队列 |
| `repair_execute.mjs --project <项目> --stage <ID>` | 为已批准方案建立隔离暂存包 | 提示词只写候选文件；不改原文件、不授权生成 |
| `generation_authorize.mjs --project <项目> --request ...` | 申请/审批/预检/一次性消费二次生成授权 | 审批人不能是申请人；提示词变化使授权失效 |
| `review_batch.mjs --project <项目> --human-file <文件>` | 按集录入逐镜人工决定 | 必须使用真实审核人结论 |
| `benchmark_assets.mjs --count 5` | 记录 5 张图的提交/等待耗时 | 真实计费，必须显式 `--allow-paid` |
| `make_review_thumbs.mjs --input <目录>` | 生成 512px 单图缩略图 | 不替代联系表；先登记后查看 |
| `cleanup_canvas.mjs --project <项目>` | 预览撤镜节点、旧创作节点和预检探针 | 默认只读；`--apply` 才删除，活动批次拒绝清理 |
| `cleanup_canvas.mjs --policy safe --apply --failed --include-board` | 只删可证明无用的节点（撤镜、旧创作、预检、失效看板、失败工位） | `canvas` 阶段会自动跑一次；已落盘工位与共享参考仍留给人工 |
| `cleanup_canvas.mjs --only-stale-work --stale-work` | 回收当前资产/首帧台账已不存在的旧生成工位 | `assets`、`frames` 阶段收尾会自动加 `--apply` 执行；仍须 `--apply` 才手动删除 |
| `cleanup_canvas.mjs --failed --include-board` | 预览分类统计、失败/超时工位及失效资产看板 | 先查实时状态；成功输出未落盘核验的节点不自动删除 |
| `cleanup_canvas.mjs --settled --orphan-references` | 预览已落盘临时工位与零引用参考节点 | 仍须 `--apply` 才删除；使用中的共享引用绝不删除 |
| `dedupe_canvas_references.mjs --project <项目>` | 预览同一 SHA 的重复共享参考节点 | 默认只读；保留出边最多的节点，其他节点先改线再删 |
| `dedupe_canvas_references.mjs --project <项目> --apply` | 合并重复共享参考并保留连线 | 活动批次拒绝执行；报告写入 `08_records/canvas-reference-dedupe.json` |
| `audit_rights.mjs --project <项目>` | 扫描进入图像提示词的品牌/角色名 | 只读；有风险时退出码 2 |
| `audit_rights.mjs --approve --note <说明>` | 登记用户保留某角色的决定 | 写入 `00_producer/rights-decision.json`，风险词变化即失效 |
| `canvas_hub.mjs --sync-delivery` | 把配音、成片建立为同画布节点 | 镜像媒体路径，不上传 Base64 |
| `canvas_registry.mjs --add-source ... --web-url <网页端>` 或 `--app-id <应用ID>` | 把能力不完整或没有 MCP 的工具登记为界面生成源 | 不替换主画布；项目写入 `generation_source`；生成源不要求 MCP |
| `canvas_registry.mjs --select-source <S1\|ID\|none>` | 选择/关闭外部生成源 | 与画布选择分开留痕 |
| `model_source.mjs --set-server <服务名>` | 把有限 MCP 登记为模型/草稿源 | 项目只保存服务名，不保存地址和 token |
| `model_source.mjs --list` | 读取模型源的模型清单 | 只读 |
| `model_source.mjs --prepare --mode text\|image\|video --prompt <提示词>` | 准备站内草稿并记录路径 | 创建草稿记录，不等于生成或验收 |
| `model_source.mjs --status <任务ID>` | 查询模型源任务状态 | 只读 |
| `ui_generation.mjs --plan --stage <阶段>` | 生成界面提交计划 | 只配置，不提交、不计费 |
| `ui_generation.mjs --begin --allow-paid --from-user --budget-note <说明>` | 登记本轮界面提交的用户付费授权 | 缺少授权时拒绝记录提交成功 |
| `ui_generation.mjs --mark <任务ID> --status <状态> --evidence <截图>` | 预留视频次数并记录界面提交/结果证据 | 视频先 `submitting` 再点击；`submitted/succeeded` 必须带项目内截图 |
| `ui_generation.mjs --approve-retry <镜头ID> --by <批准人> --note <根因>` | 人工批准一笔超限视频生成 | 每次只放行一次，仍需本轮付费授权 |
| `ui_generation.mjs --reconcile --stage <阶段>` | 从画布节点回填媒体并更新台账 | 未完成时退出码 3，阶段保持 awaiting_ui |
| `cu_model_probe.mjs --plan --media <类型>` | 生成可选的网页端/应用端模型探测计划 | 生成源优先；只读，不提交、不计费 |
| `cu_model_probe.mjs --record --media <类型> --label <显示名> --evidence <截图>` | 登记网页端或应用界面的模型观察结果 | 缺少截图或身份只能候选 |
| `cu_model_probe.mjs --confirm --media <类型> --from-user --note <说明>` | 用户确认模型身份、线路与参考上限 | 不写 `channel_status` |
| `cu_model_probe.mjs --status` | 查看探测计划、待确认和失效原因 | 只读 |

## 运行边界

- 首次部署和换环境后先执行 `node $s/preflight_environment.mjs --report <报告.json>`；再进行 `node $s/verify_deployment.mjs --report <报告.json> --live` 的隔离验收。迁移与依赖说明见 [DEPLOYMENT.md](DEPLOYMENT.md)。
- 画布 MCP 必须可用；Toonflow 适配器需要桌面端主窗口打开，其他画布按其 MCP 进程/端点要求启动。切换项目/画布后必须重新获取目标，不复用旧节点 ID。
- 画布渲染进程（如 Toonflow）在 Windows 锁屏或屏幕休眠时可能被挂起；共享会话会在单次 `--timeout`（默认 60s）后失败并清理等待项，不会无限挂起。先恢复画布进程与会话唤醒；超时后旧控制命令可能仍在画布工具内收尾，先看日志 mtime 与节点状态，确认结束后再重跑，避免叠加重试。共享会话在大文本分包时必须逐块拼完整再执行；若仍卡住，先确认技能为最新版本，再查画布进程是否存活，而不是继续加大 `--timeout`。
- 画布回写判定以 `.canvas-sync.json` 里的 `sha256` 为准：同一正文被编辑器自动保存或同内容重写只刷新 mtime，不再误报“画布有修改”；只有老清单缺少 `sha256` 时才退回 mtime 容差判断。`--push` 报“拒绝覆盖”前先跑 `--status`，内容确实不同才需要 `--pull` 或 `--force`。
- 生成节点若残留 `mediaTask.state=interrupted`，直接重发会复用旧任务，表现为主图已改提示词却反复返回同一条错误。`gen_assets.mjs` 现在会在每次 `node:generateImage` 前调用 `node:cancelGeneration` 放弃旧任务；排障时先看节点状态，不要只换措辞重试。
- 换图片/视频模型后不能只依赖 `node:setConfig` 复用旧节点：生成节点会把模型与任务状态绑在节点实例里。`gen_assets.mjs` 和 `toonflow_bridge.mjs` 都会先比对 `node:getConfig` 返回的 `providerId/modelId`，不一致就删除节点，并按原标签、原位置重建，再写提示词和参考；首帧与视频节点都适用。画布上若仍有同名旧节点，先跑 `cleanup_canvas.mjs` 预览，不能把“标签还在”当成没有重建。
- 长批次中途出现 `fetch failed` 且 MCP 端口不再监听，通常是画布进程崩溃而非业务错误：按该提供商的启动方式恢复进程（Toonflow 默认用安装目录下的 `<TOONFLOW_HOME>\bin\launcher.exe`）；续跑同一批剩余镜头即可，磁盘上已落盘的首帧会自动计为就绪，不要加 `--force` 重烧已完成的图。
- 生图返回 `HTTP 400` 且正文是“目前无法在此对话直接生成图片…”一类聊天式文字，属上游偶发把图像请求误路由到对话模型；原样重试同一镜通常一次即成功，不要因此改写分镜或换模型。
- 画布 `canvas` 阶段在同步成功后还要发布 HUB 运行状态节点；该步骤偶发 `fetch failed` 不应否定已完成的同步。`canvas_workflow.mjs` 已将 `publishRuntimeNode` 改为非阻断（失败只告警），排障时以 `sync_canvas` 的同步结果为准。
- 同一项目的后台批次互斥：启动新批次前必须先用 `--job-status` 检查；恢复当前 `--run-job` 不会被自己的批次锁误拦截。
- 出现 `stream disconnected before completion` 时先查后台任务、`--job-status`、日志和文件 mtime；不要立刻重跑同一条长命令。上下文窗口未超限也会出现这种错误，根因是事件流长时间无输出。
- 所有节点类型、模型、端口与函数名以实时画布 MCP 清单为准，不能猜参数。
- `assets/toonflow-plugin/` 是 Toonflow 专用的可选中枢源码，不是默认运行依赖；未完成构建和安装验证前不得宣称已安装或可用。
- 优化针对通信、重复读取和差量执行，不宣称模型生成速度提升，也不编造性能倍数。
- 画布清理由 `cleanup_canvas.mjs` 统一预览和执行。只按技能固定标签、同步清单与任务台账识别，不按“看起来没用”删除；默认不改画布。`canvas` 阶段在发布节点前会自动执行一次 `--policy safe --apply --failed --include-board`，只回收撤镜节点、旧创作节点、预检探针、失效看板和失败工位；已落盘工位、共享参考和成功输出一律保留。`assets`/`frames` 阶段收尾再执行 `--only-stale-work --stale-work --apply`，仅回收当前整份台账中已不存在的旧生成工位，报告分别写入 `08_records/canvas-cleanup-assets.json`、`08_records/canvas-cleanup-frames.json`。旧工位若已有成功输出会转为 `review-required`，不自动删除。需要回收已落盘工位或零引用参考时才手动加 `--settled` / `--orphan-references` 和 `--apply`。
- 参考图节点只按文件内容 SHA-256 全局共享，资产 ID、镜头 ID 和用途都不进入节点身份；同一张图无论被多少资产/镜头引用，都复用同一个图片节点并分别连线。生成脚本必须分页读取全部画布节点，不能只看前 100 个，否则会把已有参考误判为不存在并重复新建。资产与首帧任务台账记录参考节点 ID，形成引用计数；生成成功并落盘、免费配置完成、明确失败时，本次临时工位默认回收；共享参考保留到不再被任何任务引用。资产旧工位只按资产台账对账，首帧旧工位只按首帧台账对账；台账存在的工位即使写在撤下记录里也不删除。活动、超时、状态未知或成功但未落盘的工位不自动删除。视频生成节点是正式结果与尾帧接力输入，不按临时工位自动回收。
- Ref2VA 视频/音频参考也按媒体类型与 SHA-256 同画布共享，工作区保存按内容命名的快照。同一素材可以连到多个镜头，但同一镜头只占一个同类参考位；逐镜用途和编号仍保存在本镜台账。单镜返工只改本镜输入边，不能删其他镜头仍在引用的共享节点。仅当任务台账无引用且画布无连线时，才允许手动回收；多个已连线的音视频重复节点不自动合并，以免改变参考顺序。旧逐镜参考在该镜重新配置时替换；成片和配音回填保持独立。
- 安全边界：只接入可信画布。项目配置和选择留痕出现明文 `token`、`Authorization`、API Key 或同类凭据时，预检与画布阶段直接阻断；stdio 画布未显式授权时不会启动本地命令。不要把 `~/.codex/config.toml`、提供商档案或含凭据的项目目录提交到公开仓库。

## 可选中枢插件

`assets/toonflow-plugin/` 提供进一步在节点内直接调用媒体模型、ffmpeg 和文档差量写入的源码。它属于 Toonflow 专用的下阶段增强，不是默认依赖：当前版本未通过 Toonflow `developPlugin build` 的安装验证，禁止把它当成已构建、已安装或已验收功能。默认全链路使用画布 MCP 原生节点与共享编排器。

## 交付报告

必须给出成片绝对路径、实际时长/规格、路线与模型、单画布路径、字幕与 QC 位置、已完成人工验收、未验证项和发布包位置。只实际验证过的项目才写“通过”。
