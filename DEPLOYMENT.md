# 可迁移部署

## 部署范围

技能目录可以复制到任意路径，不要求 `D:`、`F:` 盘，不需要在技能目录执行 `npm install`。运行脚本只需要 Node.js 18+ 自带模块；可选中枢插件的构建依赖由 Toonflow 开发工具处理，插件不是默认依赖。

路线 A 的 `videos` 需要 FFmpeg、FFprobe、可运行 `codex exec` 的 Codex CLI 和可读图的模型。无法通过 PATH 找到程序时，分别配置 `FFMPEG_PATH`、`FFPROBE_PATH`、`CODEX_BIN`。预检仅验证命令可用，实际审核会使用模型额度。CLI 不可用、审核失败或证据不足时不得自动放行。

迁移项目须保留 `07_delivery/quality/` 的索引、镜头报告和媒体证据，以及 `07_delivery/reviews/` 的问题账本、修复队列和缓存。旧版项目首次审核自动迁移，也可执行 `node $s/review_batch.mjs --project $p --migrate`。旧文件保持只读，只有版本和依据可核实的人工记录可在新初筛后复用，旧自动通过和旧配置开关均不继承。请将旧的单镜及生成后审核命令替换为[统一验收命令](README.md#短剧批次验收)。

已验证的全功能运行边界是 Windows + 画布 MCP。默认适配器是 Toonflow 桌面端；其他画布工具只要实现 [canvas-providers](references/canvas-providers.md) 的 MCP 契约即可接入。ffmpeg 与脚本可在其他系统执行，但窗口恢复、本机 System.Speech 配音仅支持 Windows；其他系统的预检会明确跳过本机 TTS，需使用已授权语音 API 或提供音频。不能把离线测试通过等同于真实模型、供应商余额、付费生成或所有平台均已验收。

## 首次部署

1. 把整个 `ai-film-studio-canvas/` 目录复制到 `${CODEX_HOME}/skills/`，未设置 `CODEX_HOME` 时复制到 `~/.codex/skills/`；也可以保留在任意独立目录，用绝对路径执行。
2. 安装 Node.js 18+，准备 ffmpeg 与 ffprobe。脚本按“`FFMPEG_PATH` / `FFPROBE_PATH` 环境变量 → Toonflow 数据目录 → PATH”查找。可用 `TOONFLOW_DATA_DIR` 指向实际 Toonflow `data` 目录，或 `TOONFLOW_HOME` 指向其上级目录。
3. 启动画布工具并确保其 MCP 可用。默认 Toonflow 适配器需要桌面端主窗口可见，默认地址是 `http://127.0.0.1:10590/mcp`；可用 `TOONFLOW_MCP_URL`、`TOONFLOW_MCP_TOKEN` 覆盖，也读取 `${CODEX_HOME}/config.toml` 的 `[mcp_servers.toonflow]`。其他画布优先在 Codex `config.toml` 配好 MCP，再在 `project.json` 用 `canvas.mcp.server` 引用服务名；没有配置到 Codex 时才用 `canvas.mcp.url`/`command` 或 `~/.codex/canvas-providers.json`。
4. 在画布工具内重新安装所需模型供应商、配置 API key、核对模型能力与余额。供应商授权不随技能目录迁移，不承诺沿用原机器的模型、音色或账号。
5. 依次执行下面的预检和部署验收；全部通过后才把迁移部署标为通过。

```powershell
$s = "<技能目录>\scripts"
$r = "<验收报告目录>"
node $s/preflight_environment.mjs --project <项目> --report "$r/preflight.json"
node $s/verify_deployment.mjs --report "$r/deployment.json" --live
```

`preflight_environment.mjs` 不生成媒体。`--skip-toonflow` 保留为 `--skip-canvas` 的兼容别名，只用于纯离线开发；它会把画布 MCP 标为跳过，不是完整环境通过。

`verify_deployment.mjs` 会复制技能到新的临时目录，从副本创建项目，检查默认单画布、相对导入、ffmpeg 和全部离线测试。`--live` 连接真实画布 MCP，在临时项目中验证共享会话、同画布节点、配音/成片镜像与媒体路径回读；只用合成测试媒体，不请求付费模型。`--keep` 保留隔离目录供排查。

## 部署后的使用

```powershell
$s = "<技能目录>\scripts"
$p = "<新环境>\outputs\片名"
node $s/new_project.mjs --dir $p --title "片名"
node $s/canvas_workflow.mjs --project $p --check
node $s/canvas_workflow.mjs --project $p --stage intake
```

默认画布为 `ai-film-studio-canvas`，默认提供商为 `toonflow`，项目工作区为 `<项目>/toonflow/`。新建时可传 `--canvas-provider`、`--canvas-workspace`、`--canvas-board`。移动技能后无需改脚本；已有影片项目若显式绑定其他画布名，会保留该绑定，不自动覆盖。

每次重新加载技能后先运行 `node scripts/canvas_registry.mjs --menu`，由用户从历史画布中选择或添加新画布。选择写入 `~/.codex/canvas-registry.json`；新建项目可加 `--canvas-from-registry`，已有项目用 `canvas_registry.mjs --apply --project <项目>` 应用。注册表只保存 Codex MCP 服务名；可另存供浏览器打开的 `web_url` / `model_probe_urls`，但不得含凭据。直接连接时才保存 `tokenEnv` 环境变量名，不保存 token 明文。

迁移旧配置时，若注册表或项目里仍有明文 `mcp.token`、`Authorization`、API Key 或同类凭据，脚本会在写入前脱敏并提示；预检的 `canvas-credentials` 检查和画布阶段会直接阻断，直到改为 `mcp.server` 引用 Codex MCP，或直接连接时改用 `mcp.tokenEnv` 并在新环境设置对应环境变量。stdio 画布必须在 `canvas.mcp` 显式写 `"allowCommand": true`，或在 `canvas_registry.mjs --add` 时加 `--allow-stdio-command`；未授权时不会启动本地命令。只接入可信画布，不要把本机 Codex 配置或含凭据的项目目录提交到公开仓库。

只有模型清单、草稿准备和任务查询能力的 MCP 不能当主画布。仍用 Toonflow 或另一个完整画布承载全链路：有网页生成界面时，用 `node scripts/canvas_registry.mjs --add-source ... --web-url <生成源网页端>` 登记为界面生成源；只列模型/准备草稿时，用 `node scripts/model_source.mjs --project <项目> --set-server <Codex MCP 服务名>` 登记为 `model_source`。`canvas/assets/frames/videos` 仍由主画布执行。

画布结构完整但 MCP 不能提交生成时，把 `00_producer/project.json` 的 `canvas.generation_submit` 设为 `"computer-use"`（或登记画布时加 `--generation-submit computer-use`）。这是兼容的内部值，代表界面提交，不代表必须使用屏幕点击。外部生成源则写 `generation_source`，其中 `submit` 固定为 `"computer-use"`，主画布仍保持 Toonflow/完整画布。两种模式都会让 `assets/frames/videos` 只配置节点并停在 `awaiting_ui`；必须用 `ui_generation.mjs --begin --allow-paid --from-user` 取得本轮授权，界面工具提交后 `--reconcile` 回填，再重跑阶段。

外部网页生成源优先使用 Codex 内置浏览器中的现有标签页，以 DOM/语义控件操作并复用当前登录会话。网页上传若弹出原生文件选择窗口，只把该窗口临时切换给 Computer Use，按计划中的工作区绝对路径选择文件；窗口关闭后核对网页文件名、缩略图和数量，再返回原内置浏览器标签页继续。只有内置浏览器整体不可用、缺少登录态、网页不兼容或不能保存项目内操作截图时，才回退整个网页阶段到外部浏览器 Computer Use。独立应用始终使用 Computer Use。Codex 内置浏览器与系统浏览器的登录态相互独立，新环境需分别登录；两种浏览器都必须保留现有授权、提交留痕和回填闸门。

生成源的结果先放 `08_records/generation-source/intake/<source_stem>.<ext>`；`--reconcile` 会复制到预期输出并回灌主画布节点。Toonflow 节点不会写入生成源专属的 provider/model ID。迁移到新环境时保留 `00_producer/ui-generation-plan.json` 与 `00_producer/ui-generation-approval.json` 可恢复进度，但换环境后必须重新核对计划、画布节点和生成源登录态是否一致。

如果使用可选的网页端模型探测，迁移时同时保留 `00_producer/cu-model-probe.json`、`08_records/cu-model-probe/evidence/` 和 `canvas.web_url` / `canvas.model_probe_urls`。网页端地址必须是浏览器可打开的界面，不是 MCP API；新环境需要重新登录画布。换画布 `provider/workspace/board`、替换截图或修改探测字段后旧确认自动失效，必须重新观察、截图并由用户确认；探测确认不写 `channel_status`，换环境后仍要重新选择路线与模型。

新建项目会写 `00_producer/canvas-selection.json`；`canvas_workflow.mjs` 在进入 `canvas` 及后续画布阶段前会硬校验该记录与 `project.json` 的 `provider/workspace/board` 一致。默认值、缺失记录或绑定不一致都会退出 2，旧项目必须先执行一次 `canvas_registry.mjs --apply --project <项目>`。

模型配置仅缓存在当前共享会话内，不写回可迁移项目。换环境、换供应商或新会话会重新读取真实模型清单；仍须在制作前由用户确认路线、模型和风格。

提示词适配器与 `references/model-prompt-specs.json` 随技能目录迁移，无额外安装依赖。解析顺序是模型声明的 `prompt_profile` → 规范目录精确 `provider/modelId` → 能力推导，不凭模型名称猜语言或私有提示词格式。迁移后先跑 `node scripts/prompt_specs.mjs --validate` 和 `--check --project <项目>`；默认 `compatible` 允许能力推导兜底并警告，项目 `prompt_spec_policy: "verified"` 或 `--strict-prompt-specs` 会阻断缺规范与 provisional 条目。内置条目只作能力推导基线，换环境后仍需用真实模型小样核验；技能升级、规范 ID/摘要或目录版本变化会使旧分镜合同与任务指纹失效，必须重新审计、封印和配置。离线测试不证明某个供应商的真实提示词效果。

迁移已有项目时必须同时保留 `00_producer/canvas-workflow.json` 及其中引用的项目文件。只复制成片或任务文件不能恢复阶段通过；缺失的执行/人工记录会在 `--check` 显示为待执行、失效或阻断，需按当前对象重新验收。

升级或迁移 v3 项目时，一并保留 `05_assets/versions/`、`04_storyboard/frame-approval/`、`00_producer/episodes/`、`00_producer/jobs/`、`00_producer/generation-journal.json` 及任务台账。换环境后先核对生成源与未确认回执，再用 `--check` 和 `--plan-tasks` 检查当前范围。旧批次的授权不能用于在新机器上重新提交；仅在对账后对确需生成的范围单独授权。

## 验收证据

`preflight` 与 `deployment` 报告分别记录检查状态和退出码。只有 `deployment.passed=true` 且包含 `live:single-canvas-and-shared-session`、`live:delivery-roundtrip` 两项通过，才能称为当前机器上的可迁移部署验收通过。报告不包含真实模型生成、账户授权或成片质量的证明。
