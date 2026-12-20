<div align="center">

# AI Film Studio Canvas

**在单张 MCP 无限画布上完成 AI 短片 / 短剧全流程**

[![Version](https://img.shields.io/badge/version-3.0.0-blue.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%2B%20MCP-0078D6.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)
[![Tests](https://img.shields.io/badge/tests-offline%20suite-blue.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)
[![Codex Skill](https://img.shields.io/badge/Codex-Skill-6f42c1.svg)](https://github.com/lj19871202-sketch/ai-film-studio-canvas)

[快速开始](#快速开始) · [13 阶段](#13-阶段工作流) · [画布接入](#画布接入) · [项目结构](#项目结构) · [测试](#测试) · [部署](DEPLOYMENT.md)

</div>

---

## 简介

`ai-film-studio-canvas` 是一个可迁移的 Codex 技能，用于把一句话需求、剧本或小说，推进到可播放的 AI 短片/短剧成片。

它保留完整的创作、授权和验收闸门，同时把画布层抽象为可插拔的 MCP 适配器：**Toonflow 是默认主画布**，其他画布工具只要实现同一套完整 MCP 工具契约也可以替换主画布。MCP 能力不完整的工具不会被硬塞成画布，而是可登记为界面生成源，继续由 Toonflow 串联全链路；生成源既可以是网页，也可以是独立应用窗口。

项目不把“方案”当成“成片”，也不把“文件存在”当成“阶段完成”。每个阶段都必须有当前输入摘要、执行记录和验收证据。

## 核心特性

- **单画布全链路**：故事、剧本、分镜、资产、首帧、视频、配音、成片、质检和交付都在同一张画布上完成。
- **13 阶段状态机**：未通过前一步不能执行下一步；人工选择、资产验收、首帧验收和内容验收分别留痕。
- **变更自动失效**：上游文件、分镜、资产、首帧或审批对象变化，下游旧通过自动变为 `stale` 或 `blocked`。
- **逐镜任务合同**：按模型、线路和生成源分派 MCP 或界面任务；同源分批，有依赖的镜头等上游回填，回执不明时先对账。
- **滚动分集生产**：已完成分镜并通过前置的集可先做首帧到交付；缺集只阻断整剧交付。审批归档资产版本，本集首帧绑定实际引用的资产和参考。
- **声音前置闸门**：付费视频前核对配音清单、音频文件和整批试听留痕；配音/BGM/SFX 变化会使渲染及声音验收失效。
- **声音授权与听验**：音乐、音效按文件哈希登记来源和授权；成片技术 QC 之外，声音听验逐项记录并绑定当前成片。
- **画布可选**：每次重新加载技能先选择画布，历史画布作为候选，也可以注册新画布。
- **生成源可选**：其他画布或工具只提供部分能力时，用 `--add-source` 登记为生成源；生成源不要求 MCP，网页端或独立应用都可以；模型经渠道预检并入 `channels`，网页优先用 Codex 内置浏览器提交，遇到原生文件选择窗口时仅该窗口临时交给 Computer Use，独立应用或不兼容网页才整体回退 Computer Use，结果回灌 Toonflow 节点。
- **模型提示词规范**：按完整 `provider/modelId` 精确匹配提示词模板、参考标签、语言和长度上限；支持 `prompt_language=en|bilingual` 的中英对照，缺英文块在分镜阶段阻断。
- **提示词合同校验**：MiniMax H3 按 FL2VA 三段 / Ref2VA 六段校验；Seedance 2 按 Ref2VA / FL2VA 各自骨架校验并拒绝线路外标签，双语时只校验提交语言。
- **台词覆盖闸门**：已写分镜的集必须把每句台词唯一绑定到本集镜头；未写分镜的计划集单独列为待覆盖，不能算作通过。缺 ID、重复引用或跨集绑定会阻断审计，报告绑定剧本与分镜摘要。
- **对白导演约束**：有对白的镜头必须写可见表演；多人镜头明确非说话者闭唇/反应，长对白明确听者反应或过肩视角。
- **同品牌结构继承**：新型号没有精确条目时，先按同品牌、同媒体、同线路继承已登记的专用渲染器，并标记为 `family-inferred`/`provisional`；`verified` 严格策略仍阻断。
- **缺渲染器不静默通用**：视频线路已登记但没有专用 renderer 时，渠道停在 `partial`，模型表显示“需确认（通用模板）”；用户显式接受后才可选，`verified` 策略直接阻断。
- **模型盘点先问外部源**：`channels` 预检先列出画布内置模型，再明确询问是否还有网页端或独立应用模型；网页优先用 Codex 内置浏览器观察模型选择器并截图留痕，不兼容时回退 Computer Use；用户确认型号后才并入同一份渠道清单，不绕过渠道闸门。
- **减少往返**：共享 MCP 会话、差量同步、工作区路径引用，不通过 Base64 搬运媒体。
- **生成任务可对账**：视频提交写入 `generation-journal.json`，保存幂等键、提示词哈希和供应商任务 ID；超时只进 `unknown`，先对账再决定是否重提。
- **重试有硬上限**：MCP、网页生成源和第三方应用生成源按镜头共用默认 3 次，换渠道或改提示词不能绕过；第 3 次明确失败后状态转为等待人工决定并阻断自动重提，人工审核根因与改动后才可一次批准一笔额外生成。`unknown` 不消耗次数，但必须先对账才能继续。
- **修复两级审批**：审核报告 → 最小修复队列 → 二次生成授权；方案批准不等于生成授权，授权绑定提示词哈希且只能消费一次。问题升级为人工深度诊断后，会阻止该镜头再次申请付费生成，直到问题关闭。
- **统一审核缓存与问题账本**：单镜、批量及生成后审核复用按输入/报告完整性校验的缓存；`report_id` 幂等导入，跨 Take 追踪同根因问题，避免重复审核和重复计数。
- **局部复审依赖图**：按镜头顺序、人物、场景和道具建立依赖图，输出受影响镜头供复审决策；不会自动扩大重生成范围。
- **项目质量中枢**：`quality_control.mjs` 只读汇总 13 阶段、问题与修复状态、缓存、人工验收和成本；缺少成本数据时显示 Unknown。
- **批量质量审核** 按实际剪辑区间抽帧，核对关键事实和同集前后接缝，异常集中转人工。
- **修复隔离暂存**：`repair_execute` 只对已批准方案生成候选提示词包，不覆盖原文件、不授权生成；`repair_queue --show` 先看证据再批准。
- **修复后复审闸门**：修复生成的新视频必须完成局部复审和人工验收，验收绑定视频 SHA-256，否则拒绝正式渲染。
- **[短剧批次验收](#短剧批次验收)** 在 `videos` 内完成。路线 A 默认全量人审，经明确授权后分级抽检。重大问题按影响范围冻结相关集。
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
| 3 | `channels` | 先盘点模型：画布内置 + 明确询问是否有外部网页/应用模型；再选路线 A/B/C，最后确认模型。路线 A 内部先选模型，再选该模型支持的 FL2VA/Ref2VA | `channel-plan.json`、`cu-model-probe.json` |
| 4 | `style` | 用户从候选或风格库中确认导演风格 | `visual-bible.json`、`style-choice.json` |
| 5 | `script` | 结构闸门、剧本、台词保真通过 | `script.json`、结构检查 |
| 6 | `storyboard` | 渠道封印、段合同、衔接、版权、参考职责通过 | 分镜、提示词审计、衔接报告 |
| 7 | `canvas` | 单画布同步且本地与画布一致 | `.canvas-sync.json` |
| 8 | `assets` | 资产任务、清单、参考审计、看图登记通过 | 资产清单、资产审批 |
| 9 | `frames` | 每个镜头首帧与 MUST-HIT 绑定且人工确认 | 首帧、`frame-approval.json` |
| 10 | `videos` | 有后期对白先整批试听。路线 A 在生成与回填后执行硬检、AI 初筛、分集验收 | `voice-acceptance.json`、`video-tasks.json`、`07_delivery/quality/index.json` |
| 11 | `render` | 声音来源/授权台账通过；时间线、成片、技术 QC 全部通过 | `audio-sources.json`、`film.mp4`、`qc-report.json` |
| 12 | `review` | 七项内容验收和声音专项听验逐项通过并带说明/时间 | `content-acceptance.json`、`audio-qc.json` |
| 13 | `publish` | 发布包与画布交付节点完成，音乐/音效授权未过期 | `publish-kit.md`、交付节点 |

> 人工阶段必须先执行到 `awaiting_approval`，再用 `--approve <阶段> --note "<依据>"` 登记通过。空说明、未执行或验收对象变化都会被拒绝。

### 声音闸门

- 有后期对白：`videos` 前生成配音、核对真实时长，并用 `voice_acceptance.mjs --approve --note ...` 做一次整批试听确认；改剧本、分镜或音频后需重验。
- 使用 BGM/SFX：`audit_audio_sources.mjs --init` 生成模板，补齐每个实际引用文件的哈希、授权类型、来源和凭证；改文件后旧授权记录失效。
- 成片 `review`：在七项内容验收之外，用 `review_audio.mjs` 逐项记录对白、混音、静音、原生对白和响度听验；记录绑定当前成片、时间线与技术 QC。
- 变更配音、音乐或音效会让 `render` 及其后的验收/发布过期，不会重跑已通过的视频生成。

## 横向引擎

13 阶段保持原样；声音与质量闸门作为横切能力附着在既有阶段：配音在 `videos` 前确认，声音来源/授权在 `render` 与 `publish` 检查，成片声音听验在 `review` 留痕。

| 引擎 | 实现 | 作用 |
|---|---|---|
| Job Engine | `generation-journal` / `retry-budget` / 项目锁 / `reconcile_generations` | 幂等、对账、断点恢复、费用边界 |
| Quality Engine | `videos` / `review_batch.mjs` | 只读 Codex 审核、按集抽检和版本核验 |
| Review Cache + Issue Ledger | `review-cache.json` / `issue-ledger.json` | 输入哈希与报告完整性校验；跨 Take 问题追踪、报告幂等 |
| Quality Control Center | `quality_control.mjs` | 只读汇总 13 阶段、质量闸门、缓存状态与可用成本数据 |
| Repair Engine | `repair_queue` / `repair_execute` / `generation_authorize` | 失败分类、最小方案、人工批准、隔离暂存、二次授权 |
| Continuity Engine | `plan_continuity` / `audit_seams` + `review_batch` neighbors | 结构接缝 + 语义连续性 |
| Asset Engine | `asset-manifest` / SHA-256 共享 / `review_media` | 版本、引用、审批指纹 |
| Model Engine | `model-prompt-specs` / `model-prompt-adapter` / 专用 renderer | 模型能力与提示词规范 |

路线 A 在 `videos` 内完成初筛和分集验收。发现问题后先复核证据、审批修复方案，按需单独授权重做，再复审并关闭问题。渲染和发布都读取同一验收结果。

## 快速开始

### 环境要求

- Node.js 18+
- `ffmpeg`、`ffprobe`
- 路线 A 需要支持读图与结构化输出的 Codex CLI，可通过 `CODEX_BIN` 指定。自动初筛会使用审核模型额度。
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

注册表默认写入 `~/.codex/canvas-registry.json`，只保存 Codex MCP 服务名，不保存 token 明文；可另存供浏览器打开的 `web_url` / `model_probe_urls`，或独立应用的 `app.id` / `window_title`，但会拒绝带凭据的链接。若画布没有配置到 Codex，才退回到 `--url` + `--token-env` 或 `--command` 的直接连接方式。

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
| `canvas_workflow.mjs --progress` | 只读查看上次记录，不重算阶段有效性 |
| `canvas_workflow.mjs --plan-tasks [--episode E01] [--shots S001,S002]` | 只读查看视频任务的逐镜线路、生成源、依赖与状态 |
| `canvas_workflow.mjs --stage <阶段>` | 执行指定阶段，仍校验全部前置 |
| `canvas_workflow.mjs --approve <阶段> --note <说明>` | 登记人工通过 |
| `canvas_workflow.mjs --job-status <批次ID>` | 只读后台批次摘要 |
| `canvas_workflow.mjs --job-resume <批次ID>` | 恢复可续跑的非付费工作，不重放付费批次 |
| `reconcile_generations.mjs --project <项目> --json` | 只读核对生成台账与画布任务状态；`--recover` 找回已成功输出 |
| `review_batch.mjs --project <项目>` | 只读查看各集状态和阻断原因 |
| `review_batch.mjs --project <项目> --run --episode E01` | 差量复审指定集 |
| `review_batch.mjs --project <项目> --run --shot S001` | 只审核指定镜头，整集仍须有完整证据 |
| `review_batch.mjs --project <项目> --run --no-cache` | 强制刷新 AI 报告 |
| `quality_control.mjs --project <项目> [--refresh --report]` | 查看或保存项目级质量报告 |
| `quality_control.mjs --project <项目> --plan-shots S001 --depth 1` | 依赖镜头局部复审规划 |
| `repair_queue.mjs --project <项目> --build` | 从结构化审核报告生成最小修复队列 |
| `repair_queue.mjs --project <项目> --show <ID>` | 查看单个问题的证据、根因、方案和审批状态 |
| `repair_execute.mjs --project <项目> --stage <ID> --by <执行人>` | 为已批准方案建立隔离暂存包，不改原文件 |
| `generation_authorize.mjs --project <项目> --request ...` | 申请、审批、预检、一次性消费二次生成授权 |
| `review_batch.mjs --project <项目> --human-file <文件>` | 录入一集内多个镜头的人工结论 |
| `cleanup_canvas.mjs --project <项目>` | 预览画布多余节点，默认只读 |
| `cleanup_canvas.mjs --policy safe --apply --failed --include-board` | 只删可证明无用的节点；`canvas` 阶段会自动执行 |
| `cleanup_canvas.mjs --only-stale-work --stale-work --apply` | 回收当前台账已不存在的旧资产/首帧工位；`assets`、`frames` 阶段收尾自动执行 |
| `dedupe_canvas_references.mjs --project <项目>` | 预览同一 SHA 的重复共享参考，默认只读 |
| `dedupe_canvas_references.mjs --project <项目> --apply` | 保留出边最多的参考节点，改接其他重复节点后再删除 |
| `audit_rights.mjs --project <项目>` | 扫描进入图像提示词的品牌/角色名 |
| `review_media.mjs --project <项目>` | 登记单张看图记录 |
| `prompt_specs.mjs --check --project <项目>` | 检查已选模型是否有可用提示词规范 |
| `prompt_specs.mjs --validate` | 校验 `references/model-prompt-specs.json` 结构 |
| `cu_model_probe.mjs --plan --media <类型>` | 生成外部网页/应用模型盘点计划；先确认是否还有外部模型 |
| `cu_model_probe.mjs --record --media <类型> --label <显示名> --evidence <截图>` | 登记网页端或应用界面模型观察结果 |
| `cu_model_probe.mjs --confirm --media <类型> --from-user --note <说明>` | 确认网页模型身份、线路与参考上限 |
| `cu_model_probe.mjs --status` | 查看探测计划、待确认和失效原因 |

`cleanup_canvas.mjs` 只有加 `--apply` 才删除；活动批次、状态未知或成功但未落盘的工位不会被自动清理。`--policy safe` 只回收撤镜节点、旧创作节点、预检探针、失效看板和失败工位；已落盘工位与共享参考仍留给人工确认。`canvas` 阶段在发布节点前会自动跑一次安全清理，报告写入 `08_records/canvas-cleanup-auto.json`。资产或首帧重新生成后，`assets`/`frames` 阶段收尾会用整份台账对账旧工位，只回收台账已不存在的节点；已有成功输出的旧工位转为 `review-required`，报告写入 `08_records/canvas-cleanup-assets.json` 或 `08_records/canvas-cleanup-frames.json`。

### 参考素材复用与节点保留

同一画布上，资产与首帧生成用的参考图按文件内容 SHA-256 复用。脚本分页读取节点，避免因为只查到第一页而重复新建。视频阶段按制作路线处理：

| 路线 | 复用规则 |
| --- | --- |
| A · Ref2VA | 模型支持的图片、视频、音频参考按内容共享；一个节点可连多个镜头，编号和用途仍按镜头记录。纯图模型只接图。 |
| A · FL2VA | 首帧、尾帧是有顺序的输入槽，保留逐镜节点，不按内容合并；上镜尾帧接力传的是抽取后的图片，不是整段视频。不接参考音频。 |
| A · 混排 | 每镜按其实际选用的 FL2VA 或 Ref2VA 规则配置。 |
| B · 首帧运镜 | 生成首帧时可共享参考图，再用每镜首帧做运镜，不使用多模态视频参考连线。 |
| C · 实拍混剪 | 时间线可多次引用同一素材文件，不走生成参考节点。 |

Ref2VA 单镜返工只更新本镜输入连线；源素材换版会使用新节点，不覆盖其他镜头仍在引用的工作区快照。成片和配音回填保持独立。网页和独立应用是提交渠道，共享主画布节点不会自动去重外部上传，仍按逐镜计划和平台能力带入素材。

优先清理失效节点，不为压缩节点数而拆改有效连线。历史画布可先用 `dedupe_canvas_references.mjs` 预览：图片重复共享节点可改线后合并，多个已连线的同内容音视频节点则跳过，避免打乱参考编号。旧的逐镜音视频参考在相应镜头重新配置时替换，不批量迁移。`cleanup_canvas.mjs --orphan-references` 只回收台账无引用且画布无连线的节点；有活动批次时拒绝执行清理或去重。

## 审核与修复闭环

正式渲染前的推荐顺序：

```powershell
# 1. 查看已完成初筛的批次和待审项
node $s/review_batch.mjs --project $p

# 2. 生成最小修复队列；先看证据再批准
node $s/repair_queue.mjs --project $p --build
node $s/repair_queue.mjs --project $p --show <repair_id>
node $s/repair_queue.mjs --project $p --approve <repair_id> --by producer

# 3. 为已批准方案建立隔离暂存包；不改原文件
node $s/repair_execute.mjs --project $p --stage <repair_id> --by operator `
  --replacement-prompt "<修订后的完整提示词>"

# 4. 二次生成授权 + 提交
node $s/generation_authorize.mjs --project $p --request --repair <repair_id> `
  --shot S001 --prompt-file 06_video/prompts/S001.txt --by producer --reason "<根因>"
node $s/generation_authorize.mjs --project $p --approve <authorization_id> --by reviewer
node $s/toonflow_bridge.mjs --project $p --shots S001 --allow-paid `
  --repair-authorization <authorization_id> --repair-executor operator

# 5. 修复后按集复审，核对证据并录入实际人审结果，再关闭对应问题
node $s/review_batch.mjs --project $p --run --episode E01
node $s/review_batch.mjs --project $p --human-file 07_delivery/quality/human.json
node $s/repair_outcome.mjs --project $p --issue <issue_id> --repair <repair_id> --by <记录人> --outcome verified_resolved
```

旧项目首次初筛自动迁移，也可提前执行 `review_batch.mjs --project $p --migrate`。只有可核对版本、审核人及证据的旧人审凭证才可在新初筛后复用。旧开关、自动放行和生成授权不会迁入，原记录保留。修复方案和审核报告均不授权生成。

## 短剧分集生产

路线 A 在同一项目和主画布上共享前八阶段。第 9 至 13 阶段支持按集推进。E02 尚无分镜或缺片时，E01 可以先完成渲染、质检、人工验收和发布包交付。共享决策或本集引用变化时复核受影响的记录；仅修改另一集不自动作废本集首帧。首次按集启动渲染后，后续交付都带集号。整剧进度按集汇总。

已编写的分镜须通过审计，每镜有正整数 `episode_id` 和全剧唯一镜号。整剧交付或生成合集前，必须覆盖 `project.json` 的全部计划集数。已有项目先完成旧批次回填，按需用 `audit_must_hit.mjs --project $p --check-history` 核对历史绑定。旧视频记录不会自动替代图片验收。首次执行分集首帧后，两个生产阶段都使用集号，进度保存在原工作流台账的 `episodes` 中。

```powershell
node $s/canvas_workflow.mjs --project $p --check --episode E01
node $s/canvas_workflow.mjs --project $p --stage frames --episode E01 --detach
node $s/canvas_workflow.mjs --project $p --job-status
```

首帧就绪后，查看 `05_assets/review/ai/E01/index.md`，用 `audit_must_hit.mjs --episode E01 --mark` 按实际结果批量登记。人工核对后使用 `--approve frames --episode E01 --note`。配音试听可用 `voice_acceptance.mjs --episode E01`，然后用 `--stage videos --episode E01 --detach` 生成或复审。每条命令均须指定项目。整剧 `--check` 显示完成集数与待处理集号。

- MCP 首帧可指定 `--concurrency 1–8`，默认 1。按已授权额度传 `--max-shots`，`--shots` 限定本集镜号。并发仅影响首帧请求等待，不扩大授权数量。
- 网页与独立应用按集保存计划和授权，位于 `00_producer/episodes/E01/`。所有 `ui_generation.mjs` 操作携带同一 `--episode`。项目写任务串行执行，后台恢复沿用原批次集号和镜号。
- 首帧默认全检。可在首帧待审时运行 `node $s/audit_must_hit.mjs --project $p --episode E01 --sample --json`。同段、同场景、同景别、同参考图的连续低风险空镜每四镜看第一镜。其余独立首帧逐镜看。样本失败转同组全检。审批保留 `sampled` 镜号、样本与参考摘要。
- 支持图片参考的 Ref2VA 明确采用 `image-relay` 时，符合条件的镜头自动省去独立出图。视频使用同集同场景紧邻上镜的实际尾帧，校验上游和尾帧摘要。MUST-HIT、显式高风险与已有或指定首帧的镜头保留独立首帧。
- 视频通过后，用 `node $s/canvas_workflow.mjs --project $p --episode E01` 依次搭配 `--stage render --detach`、`--stage review --detach`。完成本集七项内容、声音与接缝复核后执行 `--approve review --note "<依据>"`，再 `--stage publish --detach`。核对本集发布包和画布回填后执行 `--approve publish --note "<依据>"`。详见 [分集工作流](SKILL.md)。

## 短剧批次验收

路线 A 的短片、单集和多集项目均在第 10 阶段 `videos` 内执行同一套验收。画布 MCP、网页、独立应用的生成结果完成回填后按集审核。路线 B 继续走样张验收，C 继续走实拍检查。首帧、付费、授权及合规审批独立保留。

```powershell
# 正常流程自动初筛。先只读查看各集状态，待审时退出 2。
node $s/review_batch.mjs --project $p --json
# 需要局部复审或中断恢复时按集执行，默认并发 2，可选 1 到 4。会使用 Codex 额度。
node $s/review_batch.mjs --project $p --run --episode E01 --concurrency 2
# 每份文件绑定一集的 batch_id，按真实审核结论逐镜登记，可一次覆盖多镜。
node $s/review_batch.mjs --project $p --human-file 07_delivery/quality/human.json
# 录入后继续原阶段，无需再次授权生成。
node $s/canvas_workflow.mjs --project $p --stage videos --detach
```

```json
{
  "batch_id": "复制当前批次完整摘要",
  "by": "审核人姓名",
  "note": "S001 身份和动作与分镜一致，S002 道具位置异常，需核对上一镜",
  "decisions": [
    { "shot_id": "S001", "result": "pass" },
    { "shot_id": "S002", "result": "reject" }
  ]
}
```

| 环节 | 放行条件 |
| --- | --- |
| 媒体硬检 | 按集核对成功任务、片段哈希、实际提示词、解码、时长、画幅、生成分辨率和原声对白音轨。黑场与定格转人工。 |
| AI 初筛 | 使用剪辑区间内的 3、5 或 8 帧，附同集相邻镜头的接缝帧。每帧须有时间码和观察，每条 MUST-HIT 须有本镜证据，接缝逐项确认。自动候选要求 `pass`、零问题和置信度 ≥ 0.90。`fail`、关键事实或接缝明确失败、Critical/High 均阻断，人工通过不能覆盖。 |
| 影子审核 | 默认全量人工看片。按集集中提交，允许分次录入。审核人明确授权且全审通过、存在抽检样本、本批无漏检时，最后一次录入可加 `"enable_assisted": true`，适用于后续新批次和本项目已初筛但未开始人审的后续集。 |
| 辅助审核 | 集首尾、首次角色或模型、关键剧情、合规、口型、原声、复杂运动、返工和证据不足等必须人审。其他镜头中风险抽 25%、低风险抽 10%，分组向上取整，按项目和集固定排序。完成必审及抽检后才能放行其余镜头。 |
| 退回与熔断 | 普通退回填 `reject`。重大问题填 `major`，文件顶层 `scope` 默认 `episode`，还可选 `model`、`asset`、`reviewer` 或 `project`。受影响集冻结，暂停新增辅助授权。处理后对受影响集执行 `--run --episode E01`，自动刷新原报告，全量人工复核，最后一次录入加 `"resolve": true`。每集分别解除，恢复影子审核。 |

`pending` 为待审，`rejected` 为阻断，`automatic` 为已自动放行。退出码 2 时先查错误或待审项，禁止直接再次付费提交。单镜 `--run --shot S001` 仅更新指定镜头，其余接缝若也失效，请再按集运行。中断后已完成的有效报告可复用。`--no-cache` 强制刷新 AI 报告，媒体证据仍按版本复用。渲染与发布复核时间线顺序、素材、剪辑区间、未结问题及修复队列。

镜头报告、技术证据和分集索引分别位于 `07_delivery/quality/shots/`、`media/` 和 `index.json`。跨 Take 问题账本、缓存索引和修复队列仍保存在 `07_delivery/reviews/`。审核统计只覆盖人审样本，漏检率按人工判退版本计算，误报率按人工判正常版本计算，分母为零显示 `null`。静帧可能漏掉瞬时错误，置信度不能当作准确率。保留最终接缝检查、七项内容验收、声音听验和发布确认。人工文件需来自真实审核人，本地哈希不能认证身份。

## 模型提示词规范

不同模型对提示词结构、参考标签、语言、长度和负面词字段的要求并不相同。技能内置
`references/model-prompt-specs.json`，只按完整 `provider/modelId` 精确匹配，不按模型名称
猜厂商规则。解析顺序是模型 `prompt_profile` → 规范目录 → 能力推导。
外部生成源的探测记录受命令行字段限制，`prompt_profile` 也可以写成字符串：规范目录的
完整 `provider/modelId`、规范 `id`，或已实现的渲染器名
（`minimax-h3-fl2va` / `minimax-h3-ref2va` / `seedance2` / `seedance2-fl2va`）。写成其他字符串会按
`prompt-spec-invalid-declared` 在渠道预检阻断，不会静默回退通用模板。
对象式 `prompt_profile` 支持按线路声明 `routes` 和 `route_styles`；当前线路覆盖优先，
未声明支持的线路会在渠道预检、分镜审计和任务配置前阻断，不回退到顶层 renderer
或通用模板。

```powershell
node scripts/prompt_specs.mjs --list
node scripts/prompt_specs.mjs --check --project "<项目>"
node scripts/prompt_specs.mjs --validate
```

默认 `compatible` 策略允许缺规范时回退能力推导，但必须由用户显式接受：
`plan_channels.mjs` 会把未覆盖或仅 `provisional` 的模型写入
`channels.prompt_spec_gaps`，渠道停在 `partial`；用户确认后用
`--accept-provisional-specs "<依据>" --from-user` 重跑才写
`channels.prompt_spec_ack` 并升到 `confirmed`。换模型后旧接受记录自动失效。
路线/媒体不匹配在任何策略下都阻断，模型规范没覆盖的线路不能靠通用模板兜底。
`prompt_spec_policy: "verified"` 或命令加 `--strict-prompt-specs` 时，
缺规范和 `provisional` 直接阻断。

`channels.prompt_language` 控制交付语言：`auto` 保持老项目行为，分镜提供
`prompt_i18n.en` 时自动出中英对照；`en` / `bilingual` 强制要求英文块。
MiniMax H3 用结构化英文字段并只向节点提交英文版，Seedance 保持中文原生版；
另一版写入 `prompt_reference`，脚本不做机器翻译。

仓库内置条目均为 `provisional` + `capability-derived`，不是厂商文档核验过的私有规范；
拿到官方文档、模型声明或可复现样例后再升级为 `verified`。详见
[references/model-prompt-specs.md](references/model-prompt-specs.md)。

新增模型不会只凭名字自动套专用模板：渠道预检会把精确登记的标为“已登记”，
把名称里出现 `minimax` / `hailuo` / `海螺` / `h3` / `seedance` / `wan-数字` /
`通义万相` / `wanx` 但规范未登记的标为“候选”。用
`node scripts/prompt_specs.mjs --detect --project "<项目>"` 查看候选，
`--strict` 可在候选未登记时阻断发片前检查。候选仍需人工确认真实型号、线路、
参考上限和提示词规范后才能登记。

Seedance 2.0 / 2.5 的 Ref2VA 使用专用 `seedance2` 渲染器：参考素材写成
`@图片N/@视频N/@音频N`，人物锚定为 `<角色名>`，单组图片最多 9 张，纯净提示词
1900 字安全线、2000 字硬上限，并强制区分视频延长与运动结构参考。视频延长启动句
必须放在纯净提示词最前面；首帧图只锁第 0 秒，调度图只锁点位与轴线，场景角度图
只锁拍摄方向和空间透视，道具图与首帧/场景角度同段出现时启用道具单实例锁。
`风格锁定` 只在 CG/UE5/MetaHuman/动捕/3A 游戏过场等硬风格要求时单独输出。

Seedance 的 FL2VA 使用 `seedance2-fl2va`：只接受首帧+尾帧两张图，
`reference_limits.image = 2`，不接收 `@视频/@音频`。提示词固定为首尾帧对齐 →
素材锚定 → 场景锚定 → 镜头轨 → 声音轨 → 硬锁 → 段末状态，并明确要求
“不得互换首尾帧、不得从尾帧倒放、动作不能提前到达尾帧”。需要视频延续或
多模态参考时改用 Ref2VA。
台账和画布提交使用同一份参考清单。

MiniMax H3 按路线使用两个专用渲染器：FL2VA 走 `minimax-h3-fl2va`，首行是
`<Picture 1>`/`<Picture 2>` 帧对齐指令，正文固定三字段；Ref2VA 走
`minimax-h3-ref2va`，固定 `subject_definitions` / `summary` / `retention_analysis` /
`detailed_description` / `overall_soundscape` / `non_diegetic_music` 六段。
`<Subject N>`、`<Picture N>`、`<Video N>`、`<Audio N>` 与关系标记保持英文，
单段 4–15 秒、提示词上限 7000 字符。渲染器按“模型规范 → 路线覆盖”选择，
同一模型的 FL2VA 与 Ref2VA 不共用模板。

[MiniMax H3 分镜示例](references/04-storyboard.md#h3-分镜写法)演示如何把起势、运镜、可见反应、对白与落幅写成连续画面。中文和英文版都保留英文字段名。说话人按全剧首次发言编号，音频按目标角色绑定，有配音清单时按实测时长标注对白窗口。单图接力承接上一镜动作，不强制复刻首帧。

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

## 有限 MCP：生成源、模型源与主画布分离

先分清两条接入线：

| 角色 | MCP 要求 | 接入方式 |
|---|---|---|
| 主画布 | 必须通过完整 MCP 契约检查 | `canvas_registry.mjs --add --codex-server <服务名>` |
| 生成源 | 不需要 MCP | 网页给 `--web-url`，独立应用给 `--app-id`；有 MCP 才额外写 `--codex-server` |

主画布负责 13 阶段的节点、状态和验收留痕；生成源只负责按计划提交生成并把结果回灌主画布。生成源没有 MCP 不影响登记、选择和界面提交。

有些 MCP 只提供模型清单、草稿准备和任务查询，没有完整节点画布能力；也可能有工具完全没有 MCP，只有网页或独立应用界面。这类工具不能绑定为主画布，但有两种正确用法：

1. 只作为模型/草稿源；
2. 有网页端或独立应用生成界面时，登记为界面生成源，仍由 Toonflow 承载画布；生成源不要求 MCP。

登记为生成源：

```powershell
node $s/canvas_registry.mjs --add-source `
  --id yuyan --label "Yuyan" --provider yuyan `
  --web-url "https://<生成源网页端>" `
  --model-probe-urls '{"image":"https://...","video":"https://..."}'
node $s/canvas_registry.mjs --select-source S1
node $s/canvas_registry.mjs --apply --project $p
```

上面的命令不需要 MCP。只有该生成源同时提供可用的 MCP 模型/任务工具时，才额外加
`--codex-server <服务名>`；它只用于增强模型与任务探测，不改变界面提交方式。

独立应用生成源用 `--app-id` 代替 `--web-url`，同样不需要 MCP，可加窗口标题和自动启动：

```powershell
node $s/canvas_registry.mjs --add-source `
  --id canvas-app --label "Canvas App" --provider canvas-app `
  --app-id "F:\Apps\Canvas.exe" --window-title "Canvas Board" --launch-app
node $s/canvas_registry.mjs --select-source canvas-app
node $s/canvas_registry.mjs --apply --project $p
```

登记为模型/草稿源：

```powershell
node $s/model_source.mjs --project $p --set-server <CODEX_SERVER_NAME>
node $s/model_source.mjs --project $p --list
node $s/model_source.mjs --project $p --prepare --mode image --prompt "<提示词>"
node $s/model_source.mjs --project $p --status <任务ID>
```

项目只保存服务名，地址和 token 留在本机 Codex 配置。`prepare_creation` 返回的是站内草稿路径，需要用户打开预览并提交，不等同于自动生成；`canvas/assets/frames/videos` 仍由主画布执行。

没有 MCP 的生成源不会自动提供模型清单，必须先用 `cu_model_probe.mjs` 观察并由用户确认型号与参考上限；只有确认记录才会进入 `plan_channels.mjs` 的模型清单。生成源无 MCP 不会绕过渠道闸门。

如果候选里只有 `draft`、`catalog` 或 `limited`，不要把它选成主画布。继续选择 Toonflow 或另一个完整画布，再把该 MCP 登记为生成源/模型源。这样不会绕过 13 阶段闸门，也不会产生“第二张工作画布”。

## MCP 不能提交生成时：界面提交

有些画布 MCP 能建节点、配提示词、读状态，但没有 `node:generateImage` / `node:generateVideo`。把项目设为 `canvas.generation_submit: "computer-use"`，工作流会只配置节点并停在 `awaiting_ui`，不提交、不计费：

```powershell
node $s/canvas_workflow.mjs --project $p --stage assets --detach
node $s/ui_generation.mjs --project $p --status
node $s/ui_generation.mjs --project $p --begin --stage assets --allow-paid --from-user --budget-note "<额度与范围>"
node $s/ui_generation.mjs --project $p --mark C01 --status submitted --evidence 08_records/ui-generation/evidence/assets-C01-submitted.png
node $s/ui_generation.mjs --project $p --reconcile --stage assets
node $s/canvas_workflow.mjs --project $p --stage assets --detach
```

视频界面任务需在点击前先执行 `ui_generation.mjs --mark <任务ID> --status submitting --evidence <截图>` 预留逐镜生成次数；MCP、网页和独立应用共用默认 3 次上限。超限后停止自动提交，人工核对根因与修改方案，并通过 `--approve-retry <镜头ID> --by <批准人> --note <审核结论>` 一次放行一笔。

### 镜头衔接与并发

先按 `channels` 确认的能力选路线，再按每镜的 `link.mode` 确定输入。只有实际依赖上一镜输出时才需要等待。

| 目标 | 分镜写法 | 实际输入 | 调度 |
| --- | --- | --- | --- |
| 独立起幅 | `hard-cut`、`match-cut` 或 `reference_source=master` | 本镜计划首帧和资产母版 | 可并发 |
| Ref2VA 纯图重锚 | 无视频参考能力时的普通 `action-gap` | 本镜图片，不截视频，记为 `image-only` | 可并发 |
| Ref2VA 单图接力 | `image-relay` | 上一镜可用段末帧作为唯一图片参考 | 等上一镜 |
| Ref2VA 借用运动 | 支持视频参考的 `action-gap`，写清 `gap` | 参考尾段的运动方向和节奏，记为 `motion_structure` | 等上一镜 |
| Ref2VA 视频延续 | `video-continuation` | 从上一镜参考尾段的动作终点继续，要求 `videoReference>0` | 等上一镜 |
| FL2VA 强首帧 | `action-continuous` 配 `tail-frame` | 将上一镜可用段末帧绑定到起始帧槽 | 等上一镜 |

单图接力适合同集同场景的相邻动作。把上一镜的落幅写进本镜 `start_state`，明确人物朝向、持物手、视线和运动方向。Ref2VA 无法保证逐帧重合。详见 [分镜示例](references/04-storyboard.md) 和 [视频接缝验收](references/07-video.md)。

MCP 视频生成通过 `toonflow_bridge.mjs --video-concurrency N` 限制在途任务数，默认 2（可在 `project.json` 的 `budget.video_concurrency` 设为 1–8）。节点、参考素材和连线仍逐镜串行配置；彼此独立的镜头可并行提交并轮询。FL2VA 首尾帧、Ref2VA 上一镜视频等依赖必须等上游片段成功归档后再配置和提交。渠道明确拒绝并发时，后续任务自动退回串行；超时、掉线或回执不明记为 `unknown` 并阻止重提，必须先对账。`--max-shots` 仍是本轮生成请求总数上限，每镜默认 3 次预算和整批付费授权不变。

网页和独立应用的视频计划记录 `video_concurrency` 和 `depends_on`。外部源回填上游片段后，按计划提取接力图片或视频。下游提交前检查回填状态、片段 SHA-256 和参考清单。独立镜头仍可并发，每次点击逐镜留截图与提交记录。

`--begin` 的一次付费授权绑定当前完整计划，覆盖计划内整批任务；批内逐镜执行 `--mark submitting/submitted/succeeded/failed` 仅用于预留和记录，不需要每镜重新询问。计划或授权范围变化时才重新展示范围并确认。视频镜头第 3 次明确失败后停止该镜自动提交并等待人工复核；`unknown` 状态先对账，不可直接重提。运行 `ui_generation.mjs --status` 可查看本轮授权覆盖任务数和每镜剩余次数。

网页外部生成源优先用 Codex 内置浏览器复用现有标签页，通过语义/DOM 控件操作，不按截图坐标猜测。上传若弹出 Windows/macOS 原生文件选择窗口，只把该窗口临时交给 Computer Use，按计划中的工作区绝对路径选择文件；选择完成后核对网页文件名、缩略图、数量与计划一致，再返回原内置浏览器标签页继续，不需要整批切换到外部浏览器。仅内置浏览器整体不可用、登录态缺失、网页控件不兼容或无法保存项目内截图证据时，才回退外部浏览器 Computer Use。独立应用始终用 Computer Use。内置浏览器与 Edge/Chrome 等系统浏览器的登录态相互独立，迁移到新环境后需在所选浏览器中分别登录。每阶段复用同一标签页/窗口与持久会话；掉线后先用 `ui_generation.mjs --status` 检查授权和任务状态，再续接原计划，不重建链接或重复提交未知状态任务。提示词、模型和比例不得在网页端或应用窗口临时改写。计划里的 `prompt` 是提交版，`prompt_reference` 是对照版；双语任务缺对照版会直接阻断，不能只带一版进界面。外部生成源确认到 MiniMax H3 时，探测记录用 `--prompt-profile minimax-h3-fl2va` 或 `minimax-h3-ref2va` 声明渲染器，且必须与用户确认的真实路线一致。每次提交/结果都要截图留痕；回填只接受本轮授权后、有 `submitted` 留痕的节点媒体，计划输出路径里的旧文件不算完成。回填后仍走原有资产、首帧和内容验收。外部生成源的结果先放到 `08_records/generation-source/intake/<source_stem>.<ext>`，`--reconcile` 再复制到计划路径并调用 `node:setImage` / `node:setVideo` 回灌画布节点。完整步骤见 [references/canvas-computer-use.md](references/canvas-computer-use.md)。

`plan_channels.mjs` 只能列出画布 MCP 返回的模型。确认路线和模型之前，必须先问用户：**除画布内置模型外，是否还有网页端或独立应用里的可用模型？**

- 用户确认没有：直接按内置模型清单选路线和模型。
- 用户说有：先登记生成源或网页目标，再执行下面的盘点；确认后的外部模型会和内置模型进入同一份 `channels` 清单。

外部模型与内置模型对用户是同一份候选清单，区别只在提交方式：内置模型通常走 `mcp`，外部模型走 `computer-use`。先问再做盘点，是为了避免网页端独有模型被误判为“不存在”，导致路线、渲染器、参考上限和首尾帧策略全部按错误模型确定。

网页目标先在 `00_producer/project.json` 写 `canvas.web_url`（画布网页端，不是 MCP API）；启用外部生成源时优先写 `generation_source.web_url` / `generation_source.model_probe_urls`。独立应用写 `ui_target: "app"` 和 `app.id`，可加 `app.window_title`，不需要网页地址。链接不得带 token、API key 或用户名密码。`--plan` 会先输出实际目标，供用户打开或由界面工具导航。

```powershell
node $s/cu_model_probe.mjs --project $p --plan --media video
node $s/cu_model_probe.mjs --project $p --record --media video `
  --label "<界面显示名>" --provider-id "<供应商ID>" --model-id "<模型ID>" `
  --mode "imageReference:9,singleImage" --limit-image 9 `
  --evidence "08_records/cu-model-probe/evidence/video-models.png"
node $s/cu_model_probe.mjs --project $p --confirm --media video --id "<记录ID>" `
  --from-user --note "用户确认型号、线路和参考上限"
node $s/plan_channels.mjs --project $p
```

探测只观察模型选择器，不点击生成；确认记录必须有截图证据和完整 `provider/modelId`。启用 `generation_source.submit=computer-use` 后，确认模型会和 Toonflow 内置模型一起进入 `channels`；画布 `generation_submit=mcp` 且没有生成源时仍会阻断。确认探测不会自动写 `channel_status`，路线与模型仍由用户在渠道预检中正式选择。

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

先在项目确认 `budget.paid_allowed=true`。MCP 付费只能通过单个生成阶段，传 `--allow-paid --budget-note`；资产用 `--max-assets`、首帧或视频用 `--max-shots`。提交前记入 `00_producer/jobs/<批次ID>.requests.jsonl`。`--prepare`、`--deliver` 和 `--job-resume` 均不得携带付费授权。界面生成另用 `ui_generation.mjs --begin` 授权当前计划。资产授权不等于视频授权；4xx/5xx 或等待失败也可能已计费，不能退回次数或直接重提。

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
$tests = Get-ChildItem scripts\tests -Filter *.test.mjs | ForEach-Object { $_.FullName }
node --test --test-concurrency=1 $tests
```

离线测试覆盖状态机、画布注册表与契约、模型绑定与提示词规范、渠道与风格闸门、首帧/资产就绪、任务对账与重试预算、审核缓存和问题账本、修复审批/授权、质量闸门、视频渲染、内容验收、部署与画布会话等。完整回归需要 Node.js 18+；涉及媒体抽帧、渲染与 Route B 的测试还需要可用的 FFmpeg/FFprobe。

质量整合增补：审核缓存完整性、当前 ReviewReport 的 `report_id`/字段兼容、问题账本幂等、跨 Take 追踪、局部依赖图、质量中枢只读报告、未关闭高风险问题阻断与生成后验收哈希校验。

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
