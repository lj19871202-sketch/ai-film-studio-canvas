# 网页/应用界面提交生成

适用于两类场景：

- 主画布 MCP 能建节点、改提示词和读状态，但不能在 MCP 内提交图片/视频生成；
- 另一个画布或工具的 MCP 能力不完整，甚至完全没有 MCP，但网页端或独立应用能生成；此时 Toonflow 仍是主画布，该工具登记为外部生成源，在生成源网页端或应用窗口提交，结果回灌 Toonflow 节点。

MCP 仍是画布操作入口。网页生成目标优先由 Codex 内置浏览器操作；Computer Use 主要用于独立应用，并作为网页不兼容时的回退方式。

## 0. 可选：模型探测（不提交生成）

如果模型只存在于网页端或独立应用界面的模型选择器、MCP 模型清单没有返回，先用 `cu_model_probe.mjs` 做一次模型探测，再进入渠道预检：

默认读 `canvas.web_url` / `canvas.model_probe_urls`；启用外部生成源时优先读 `generation_source`。网页目标用 `web_url` / `model_probe_urls`，独立应用目标用 `app.id` / `app.window_title`。`--plan` 会先输出实际目标。网页目标优先复用 Codex 内置浏览器中已打开的匹配标签页；没有匹配标签页时只新建一个并在本阶段内复用。独立应用按 `app.id` / `window_title` 使用 Computer Use。链接不得带 token、API key 或用户名密码。

```powershell
node scripts/cu_model_probe.mjs --project <项目> --plan --media video
node scripts/cu_model_probe.mjs --project <项目> --record --media video `
  --label "<界面显示名>" --provider-id "<供应商ID>" --model-id "<模型ID>" `
  --mode "imageReference:9,singleImage" --limit-image 9 `
  --evidence "08_records/cu-model-probe/evidence/video-models.png"
node scripts/cu_model_probe.mjs --project <项目> --confirm --media video --id "<记录ID>" `
  --from-user --note "用户确认型号、线路与参考上限"
```

探测阶段只打开模型选择器并截图，**不点击生成**；不改提示词、比例、参考图和模型配置。网页先用 Codex 内置浏览器读取页面并保存项目内截图；如果当前工具无法导出截图到项目证据目录，或页面登录/控件/画布不兼容，则回退到外部浏览器 Computer Use。探测确认只证明用户认定了界面显示名对应的 `providerId/modelId` 与能力，不会写入 `project.json` 的 `channels`，也不能绕过渠道闸门。

画布 `generation_submit=mcp` 且没有外部生成源时，网页端或应用端独有模型会被 `plan_channels.mjs` 阻断。启用 `generation_source.submit=computer-use` 后，模型与内置模型一起进入渠道清单；生成源模型不会写入 Toonflow 节点的 `providerId/modelId`，避免未知模型被 `node:setConfig` 拒绝。

## 0.1 外部生成源模式

项目同时保留主画布和生成源：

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
    "model_probe_urls": {
      "image": "https://<生成源网页端>/<图片模型选择页>",
      "video": "https://<生成源网页端>/<视频模型选择页>"
    },
    "submit": "computer-use"
  }
}
```

独立应用把 `ui_target` 改为 `app`，不需要 `web_url`：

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

`app.id` 用 Computer Use `list_apps()` 返回的应用 ID 或 `.exe` 路径；`window_title` 用于多窗口时精确定位；`launch: true` 表示窗口未开时先启动。应用目标没有 `web_url` 时，`ui_generation.mjs --plan` 和 `cu_model_probe.mjs --plan` 会输出应用目标，而不是报缺少网页地址。

生成源不要求 MCP。没有 MCP 时不会自动提供模型清单；先通过 `cu_model_probe.mjs` 观察并让用户确认型号、线路和参考上限，确认记录才会进入渠道清单。

行为约束：

1. `channels` 预检把生成源模型与主画布内置模型放在同一清单，仍由用户正式选择路线与模型。
2. 配置阶段只把提示词、比例、分辨率和参考接到主画布节点；不把生成源模型 ID 强写进节点。
3. 生成计划里带 `source_stem`。结果文件放到：

```text
08_records/generation-source/intake/<source_stem>.<png|jpg|jpeg|webp|bmp|mp4|mov|webm|mkv>
```

4. `--reconcile` 只接受本轮授权后、有提交留痕的结果；复制到预期路径后，用 `node:setImage` / `node:setVideo` 回灌主画布节点。
5. 生成源不是画布，不改变 13 阶段、单画布、首帧验收或内容验收。

## 1. 启用条件

项目 `00_producer/project.json`：

```json
{
  "canvas": {
    "provider": "<PROVIDER>",
    "workspace": "<WORKSPACE>",
    "board": "<BOARD>",
    "generation_submit": "computer-use"
  }
}
```

`canvas_registry.mjs --add` 时加 `--generation-submit computer-use`，选择后 `--apply` 会写入项目。预检的 `canvas-generation` 会显示当前提交方式。

只有同时满足以下条件才使用本流程：

- 画布通过完整结构契约（`canvas-contract` 为 `full`），或者主画布是 Toonflow 且已配置外部生成源。
- 主画布/生成源界面能提交生成；主画布 MCP 没有生成工具，或当前模型只存在于生成源网页端/应用界面。
- 用户已确认本轮生成预算。界面点击和 MCP 提交一样计费。

## 2. 配置节点

工作流会先配置、不提交：

```powershell
node scripts/canvas_workflow.mjs --project <项目> --stage assets --detach
node scripts/canvas_workflow.mjs --project <项目> --stage frames --detach
node scripts/canvas_workflow.mjs --project <项目> --stage videos --detach
```

阶段返回 `awaiting_ui`，并生成 `00_producer/ui-generation-plan.json`。此时：

- 资产节点保留（`--keep-nodes`），首帧节点保留（`--keep-frame-nodes`）。
- 不调用生成接口，不产生费用。
- 台账里的任务状态仍是未完成，不能进入资产验收、首帧联系表或视频完成检查。

## 3. 核对计划

```powershell
node scripts/ui_generation.mjs --project <项目> --status
```

逐项核对：

- `label` 与画布节点标签一致。
- `node_id` 指向本次配置的节点，不是旧节点。
- `expected_output` 是当前阶段要求的文件。
- 计划里带 `prompt` 时，画布节点提示词必须与它一致；不带 `prompt` 时以画布节点当前提示词为准，但不得在界面里临时改写。
- 模型、比例、分辨率与已确认渠道一致。

发现不一致：停止提交，重新配置节点并重跑 `--plan`。不要用界面操作绕过配置闸门。

## 4. 用户授权

界面提交前必须向用户展示当前阶段的完整计划及费用范围，并取得一次覆盖整批计划的明确确认，然后：

```powershell
node scripts/ui_generation.mjs --project <项目> --begin --stage assets `
  --allow-paid --from-user --budget-note "本批 4 张资产，仅限计划内节点"
```

授权写入 `00_producer/ui-generation-approval.json`，并绑定当前计划摘要及任务清单。一次授权覆盖计划内全部任务；批内逐镜执行 `--mark submitting/submitted/succeeded/failed` 是提交和结果留痕，不是新的付费授权，不得因此逐镜再次询问。计划语义未变时，重复运行 `--begin` 会复用原授权，不重置授权时间。计划变化、扩大任务/费用范围或本轮全部回填完成后授权失效；此时才重新展示范围并询问。达到逐镜重试上限或状态为 `unknown` 时暂停相关镜头，转人工核实，不影响授权内其他未完成镜头继续。

## 5. 界面操作

网页优先用 Codex 内置浏览器打开并绑定画布；独立应用用 Computer Use 按 `app.id` / `window_title` 绑定窗口。只执行计划内动作：

- **网页优先级**：先用 Codex 内置浏览器绑定现有匹配标签页；若不存在，只创建一个标签页并复用于本阶段。优先使用网页语义/DOM 定位，不用坐标猜测。网页点击上传后若弹出 Windows/macOS 原生文件选择窗口，内置浏览器不能用 DOM 控制该窗口；此时只将原生窗口交给 Computer Use，按计划中的工作区绝对路径选择文件。优先在文件名输入框直接输入绝对路径，必要时逐级导航；只选计划内文件，不改名、不换素材。窗口关闭后回到原 Codex 内置浏览器的同一标签页，核对网页显示的文件名、缩略图和数量与计划一致，并确认没有上传错误，再继续提交生成。不要因此整批切换浏览器或重建网页会话。只有内置浏览器整体不可用、登录态缺失、网页控件/画布不兼容或无法把必需截图写入项目证据目录时，才将网页阶段整体回退到外部浏览器 Computer Use；外部浏览器仍复用同一标签页。独立应用始终使用 Computer Use。
- 内置浏览器登录态与 Edge/Chrome 等外部浏览器相互独立。新环境没有登录态时，使用该浏览器自己的正常登录流程；不得把账号密码、验证码或密钥写入项目配置或 URL。
- 每个阶段只建立一次网页/应用目标；整批任务复用同一浏览器标签页或应用窗口。工具支持持久会话、tab ID 或 window handle 时，在长生命周期会话中保存并复用；不要每个任务重新打开链接、创建标签页、初始化控制会话或重新登录。
- 每阶段只建立一次网页/应用目标，批次内复用原标签页/窗口。视频计划按 `video_concurrency` 分组：同组独立镜头可连续提交，不必等前一任务生成完；达到上限后等待并回填，再继续下一组。任务 `depends_on` 中的镜头必须先成功回填，才允许提交依赖镜头。只有登录过期、目标确实关闭或控制会话失效时才重连。

1. 按 `label` / `node_id` 定位节点，确认模型、比例、提示词。
2. 视频节点点击前，先预留一次生成额度；如果次数上限已满，命令会阻断，必须交人工决定，禁止先点后补记：

```powershell
node scripts/ui_generation.mjs --project <项目> --mark S001 `
  --status submitting --note "第 1 次提交前预留" `
  --evidence 08_records/ui-generation/evidence/S001-before-submit.png
```

资产和首帧仍按原流程提交，不使用视频逐镜次数预算。点击视频节点前确认预留成功，再点击生成按钮；一次只提交计划内的一批，不能顺手提交计划外节点。
3. 每次提交后记录：

双语视频任务必须核对计划里的 `prompt` 与 `prompt_reference`：`prompt` 是实际提交版，
`prompt_reference` 是对照核对版。计划标记 `prompt_language.mode=bilingual` 却缺少
`prompt_reference` 时，`--plan` 会直接阻断，不能只提交单语版。

```powershell
node scripts/ui_generation.mjs --project <项目> --mark C01 `
  --status submitted --note "已点击生成，节点 n1" `
  --evidence 08_records/ui-generation/evidence/assets-C01-submitted.png
```

视频任务同样将状态记为 `submitted`；它必须对应前一步已写入的 `generation_journal_id`。MCP、网页和独立应用使用同一本 `generation-journal.json`，默认每镜最多 3 次。若提示 `retry_budget_exhausted`，停止自动操作，人工审查失败原因和拟修改项；只有确认继续时才执行：

```powershell
node scripts/ui_generation.mjs --project <项目> --approve-retry S001 `
  --by <批准人> --note "已确认失败根因与本次修改"
```

该批准只释放一次额度，不能批量解除上限；后续仍须重新取得界面付费授权。提交状态无法核实时记为 `unknown` 并停止，不得重提，先由人工确认网页/应用任务是否已受理。

4. 界面显示成功或失败后记录结果：

```powershell
node scripts/ui_generation.mjs --project <项目> --mark C01 `
  --status succeeded --evidence 08_records/ui-generation/evidence/assets-C01-succeeded.png
```

`submitted` / `succeeded` 必须带截图，截图保存在 `08_records/ui-generation/evidence/`；截图只作为操作留痕，不能代替媒体文件。

没有可用界面工具时，停在 `awaiting_ui`，让用户手动点击，并按同样格式记录 `--mark` 与截图。

### 断线续接

界面控制断线不代表计划、画布任务或用户授权失效。恢复时先复用原网页标签页/应用窗口并运行：

```powershell
node scripts/ui_generation.mjs --project <项目> --status
```

`--status` 显示本轮授权是否仍对当前计划有效。只要计划内容未变且授权仍有效，就继续当前计划，不重跑 `--plan`、不重复 `--begin`、不重新选择模型，也不重新提交已显示为 `submitted` / `succeeded` / `reconciled` 的任务。只对仍为 `pending_ui_submit` 的任务，在界面确认其确实未提交后继续点击。

如果断线发生在点击生成后、提交留痕前，先重连并检查网页任务队列/任务详情/生成记录。确认已经排队或运行后，截图留证并记为 `submitted`；确认已完成后记为 `succeeded`。状态无法确认时停止该任务并保留为待核实，不能盲目二次点击，以免重复计费。若计划摘要变化导致授权失效，先重新核对差异，再取得用户对新计划的授权。

## 6. 回填与继续

```powershell
node scripts/ui_generation.mjs --project <项目> --reconcile --stage assets
node scripts/canvas_workflow.mjs --project <项目> --stage assets --detach
```

回填会：

- 只接受本轮授权后、且有界面提交留痕的节点媒体。
- 有外部生成源时，优先从 `08_records/generation-source/intake/<source_stem>.<ext>` 读取结果；否则从节点状态或工作区 `assets/<nodeId>/` 找到媒体。计划输出路径里已有旧文件不会被当成完成。
- 媒体时间早于本轮授权时保持待完成，必须重新提交节点。
- 复制到计划声明的输出路径。
- 有外部生成源时，调用主画布的 `node:setImage` / `node:setVideo` 把结果回灌计划节点，并记录 `source_workspace_file`；回灌失败标 `failed`，不能继续。
- 更新 `asset-tasks.json` / `frame-tasks.json` / `video-tasks.json`。
- 资产阶段同步更新 `asset-manifest.json`。

回填退出码 3 表示仍有待完成或失败项，阶段保持 `awaiting_ui`。先查界面和节点状态，不要重复点击已成功的节点。视频任务显示达到次数上限时，不再作为普通 `awaiting_ui` 操作继续点击；停止生成，由人工核对后明确记录一次性重试批准。

路线 A 视频全部回填后执行 `canvas_workflow.mjs --project <项目> --stage videos --detach`。任务与片段核对通过后只做统一初筛，按集集中验收。使用 `review_batch.mjs --project <项目>` 查看待审项。等待人审、复审中断和审核异常均不能作为再次提交网页或应用生成的依据。

## 7. 禁止事项

- 不得把 `awaiting_ui` 当成已通过，也不得手工改台账冒充回填。
- 不得在界面操作中修改提示词、模型、比例或参考图来“碰运气”。
- 不得用截图、空文件或旧媒体冒充本次生成。
- 不得跳过用户付费授权；`--mark submitted/succeeded` 没有有效授权会被拒绝。视频另须先 `--mark --status submitting` 预留逐镜预算。
- 不得用界面提交代替资产、首帧或内容验收；这些仍是独立人工闸门。
