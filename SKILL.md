---
name: ai-film-studio-canvas
description: 在 Toonflow 单张无限画布上完成 AI 短片/短剧的立项、创作、资产、首帧、视频、配音、剪辑、质检与交付；保留 ai-film-studio 的创作与验收闸门，以共享会话、差量同步和工作区路径引用减少后台往返。用户要求在 Toonflow 画布内一站式制作或返工影片时使用。
metadata:
  version: "1.2.3"
  displayName: AI 影视工作室（Toonflow 单画布全链路）
---

# AI 影视工作室 · Toonflow 单画布全链路

目标是交付可播放的成片、字幕与质检报告，不以方案代替成片。完整创作规则沿用本技能 `references/`；本入口只改变 Toonflow 的调度与数据流，**不降低创作、授权和验收标准**。

## 单画布契约

一个项目只绑定一张 Toonflow 画布，默认 `ai-film-studio-canvas`。所有故事、剧本、分镜、角色/场景/道具、首帧、视频、配音、成片和质检记录均从这张画布进入，禁止把不同阶段分发到多张工作画布。项目工作区仍是 `<项目>/toonflow/`。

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
5. 复用已有同名节点，按镜头/资产 ID 返工；批量连线合并到一次 `connectNodes`（单次不超过 64 条）。失败先查原任务状态，不能用重新触发生成代替查询。
6. 本地仅保留必要的项目快照、台账、联系表与交付件。这是可靠性与验收需要，不是反复搬运媒体。
7. 不为提速取消闸门、跳过首帧审查、合并未授权生成或把“已开始”写成“已完成”。

## 与旧技能的差别

`ai-film-studio` 的旧桥接每阶段建立独立连接并重复读取状态。本技能通过 `canvas_workflow.mjs` 启动本地共享会话，子进程复用同一个 MCP 客户端；`canvas-runtime.json` 只保存阶段指纹和画布绑定。模型清单只在当前进程内缓存，不跨机器、跨进程复用，未变化且产物齐全的阶段可跳过。

同一画布的现有创作/生成节点由原技能的成熟脚本创建和维护；新增的 `canvas_hub.mjs --sync-delivery` 将配音与成片镜像到同一画布。它们共享连接，不是第二条独立工作流。

## 标准执行顺序

### 0. 创作与渠道确认

必须先确认创作九项、改编范围（长文）、渠道/模型、导演风格。用户已在对话明确给出的信息视为确认，不重复问；用户说“你定”才使用 `--assume`。未确认前禁止写定稿、生成资产或提交付费任务。

用户没有直接给出时长时，不能只问“要多少分钟”，也不能套平台建议或常见短片长度。先读剧本，判断单支还是系列、推荐集数与每集体量，给出 2–3 个方案及取舍，再让用户选定或自填。推荐依据写进立项说明，用户确认后才写入 `duration` / `episodes`。

导演风格同样不能由 Agent 默认：先 `pick_style.mjs --project <项目>` 出 3 条候选（按剧本的题材/受众/画风匹配排序）交给用户选，用户可以挑其中一条、指定别的风格 ID，或明确说“你定”。写确认记录时必须用 `--from-user` 标明来源来自用户；只有用户说“你定”才用 `--assume` 记为 Agent 决定。禁止把 Agent 自选写成“用户在导演风格候选中选择”。

画幅与分辨率是两次独立选择：**先只选比例，再按已选比例选择 720P / 1080P / 2K**。平台只建议比例，不代替用户确认，也不自动决定分辨率。映射统一取长边 1280 / 1920 / 2560，例如 `9:16 + 1080P = 1080×1920`、`4:5 + 720P = 1024×1280`。已确认规格进入渠道封印，并约束分镜、首帧与视频提示词、模型节点、时间线和 QC。

```powershell
$s = Join-Path $PSScriptRoot "scripts" # 或直接填写新环境中的 <技能目录>\scripts
$p = Join-Path (Get-Location) "outputs\片名"

node $s/new_project.mjs --dir $p --title "片名"
# 用户答复后回填；长文先 plan_adaptation.mjs 并由用户选 A/B/C。
node $s/new_project.mjs --dir $p --brief '<已确认的九项JSON>'
# 第一次只选比例；旧项目改比例时也清除旧分辨率。
node $s/plan_output_spec.mjs --project $p --ratio 9:16 --ratio-only
# 第二次单独选分辨率，完成规格确认。
node $s/plan_output_spec.mjs --project $p --ratio 9:16 --resolution 1080P
node $s/plan_channels.mjs --project $p
# 用户选路线与模型后，用 plan_channels.mjs 的确认参数写回。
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
node $s/canvas_workflow.mjs --project $p
```

最后一条命令建立/复用单画布与运行状态节点，不生成媒体。`sync_canvas.mjs --push` 发布创作节点；画布改 `BOARD` 后先 `--pull`，重跑两道分镜审计与封印，再允许生成。

### 2. 资产与首帧

首帧未验收不得批量生成视频。默认只配置、不计费；用户已明确付费额度/批量时才加 `--allow-paid --budget-note "<批次与授权>"`。

```powershell
# 干跑：建立资产、参考与首帧配置，不付费
node $s/canvas_workflow.mjs --project $p --prepare

# 用户确认本批付费后执行
node $s/canvas_workflow.mjs --project $p --prepare --allow-paid --budget-note "master、资产板与首帧，已获本批授权"
```

使用 `make_review_sheets.mjs` 的联系表审查，`audit_must_hit.mjs` 记录结果；看图预算沿用 [references/visual-review-budget.md](references/visual-review-budget.md)。失败后先读 `asset-tasks.json` / `video-tasks.json`，只修复失败项。

### 3. 配音、视频、剪辑与质检

路线 A 先全量 `video-tasks.json`，再试点/批量；路线 B 先样张验收；路线 C 使用用户实拍素材。视频付费生成须由用户单独明确授权，不能因资产已授权而自动放行。

```powershell
node $s/prepare_video_tasks.mjs --project $p --handle 1
node $s/toonflow_bridge.mjs --project $p --handle 1 --dry-run-config
# 实际视频生成仅在用户明确授权后：
node $s/canvas_workflow.mjs --project $p --prepare --generate-video --allow-paid --budget-note "视频生成批次与额度已确认"

# 使用共享运行时渲染、QC，并把配音/成片发布到同画布。
node $s/canvas_workflow.mjs --project $p --deliver
```

渲染后继续接缝审计、联系表检查、冷观众四问、静音观看和物理/说话人复核。`auto_film.mjs` 在验收待完成时保留成片并停止发布步骤；按原技能记录验收结论后，重跑 `--deliver` 完成发布包。七项内容验收及接缝证据齐全前不生成发布包与衍生版本。90 秒亮点和预告只从主片已有时间线二次剪辑，不重新生成。

## 命令职责

| 命令 | 用途 | 副作用 |
| --- | --- | --- |
| `canvas_workflow.mjs --project <项目>` | 建立单画布、共享会话、状态节点 | 只创建/更新画布，不生成 |
| `canvas_workflow.mjs --prepare` | 创作同步、资产、首帧及可选视频链 | 仅显式 `--allow-paid` 才生成 |
| `canvas_workflow.mjs --deliver` | 时间线、配音、渲染、QC、交付上画布 | 本机处理，非付费生成 |
| `canvas_workflow.mjs --check` | 查看画布绑定与阶段状态 | 只读 |
| `canvas_hub.mjs --sync-delivery` | 把配音、成片建立为同画布节点 | 镜像媒体路径，不上传 Base64 |

## 运行边界

- 首次部署和换环境后先执行 `node $s/preflight_environment.mjs --report <报告.json>`；再进行 `node $s/verify_deployment.mjs --report <报告.json> --live` 的隔离验收。迁移与依赖说明见 [DEPLOYMENT.md](DEPLOYMENT.md)。
- 需要 Toonflow 桌面端主窗口打开，且 MCP 可用；切换项目/画布后必须重新获取目标，不复用旧节点 ID。
- 所有节点类型、模型、端口与函数名以实时 Toonflow 清单为准，不能猜参数。
- `assets/toonflow-plugin/` 是可选的增强型中枢源码，不是默认运行依赖；未完成构建和安装验证前不得宣称已安装或可用。
- 优化针对通信、重复读取和差量执行，不宣称模型生成速度提升，也不编造性能倍数。

## 可选中枢插件

`assets/toonflow-plugin/` 提供进一步在节点内直接调用媒体模型、ffmpeg 和文档差量写入的源码。它属于下阶段增强，不是默认依赖：当前版本未通过 Toonflow `developPlugin build` 的安装验证，禁止把它当成已构建、已安装或已验收功能。默认全链路使用已经实测的 Toonflow 原生节点与共享编排器。

## 交付报告

必须给出成片绝对路径、实际时长/规格、路线与模型、单画布路径、字幕与 QC 位置、已完成人工验收、未验证项和发布包位置。只实际验证过的项目才写“通过”。
