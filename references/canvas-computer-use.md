# Computer Use 提交生成

适用于画布 MCP 能建节点、改提示词和读状态，但不能在 MCP 内提交图片/视频生成的画布。MCP 仍是唯一画布操作入口；Computer Use 只补“点击生成按钮”这一段。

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

- 画布通过完整结构契约（`canvas-contract` 为 `full`）。
- 画布界面能提交生成，且 MCP 没有 `node:generateImage` / `node:generateVideo`，或生成工具不可用。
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

界面提交前必须取得用户明确确认，然后：

```powershell
node scripts/ui_generation.mjs --project <项目> --begin --stage assets `
  --allow-paid --from-user --budget-note "本批 4 张资产，仅限计划内节点"
```

授权写入 `00_producer/ui-generation-approval.json`，并绑定当前计划摘要。重新生成计划或本轮全部回填完成后授权自动失效，不能跨轮复用。

## 5. Computer Use 操作

用当前环境的 Computer Use 工具打开画布界面，只执行计划内动作：

1. 按 `label` / `node_id` 定位节点，确认模型、比例、提示词。
2. 点击该节点的生成按钮。一次只提交计划内的一批，不能顺手提交计划外节点。
3. 每次提交后记录：

```powershell
node scripts/ui_generation.mjs --project <项目> --mark C01 `
  --status submitted --note "已点击生成，节点 n1" `
  --evidence 08_records/ui-generation/evidence/assets-C01-submitted.png
```

4. 界面显示成功或失败后记录结果：

```powershell
node scripts/ui_generation.mjs --project <项目> --mark C01 `
  --status succeeded --evidence 08_records/ui-generation/evidence/assets-C01-succeeded.png
```

`submitted` / `succeeded` 必须带截图，截图保存在 `08_records/ui-generation/evidence/`；截图只作为操作留痕，不能代替媒体文件。

没有 Computer Use 工具时，停在 `awaiting_ui`，让用户手动点击，并按同样格式记录 `--mark` 与截图。

## 6. 回填与继续

```powershell
node scripts/ui_generation.mjs --project <项目> --reconcile --stage assets
node scripts/canvas_workflow.mjs --project <项目> --stage assets --detach
```

回填会：

- 只接受本轮授权后、且有界面提交留痕的节点媒体。
- 从节点状态或工作区 `assets/<nodeId>/` 找到媒体；计划输出路径里已有旧文件不会被当成完成。
- 媒体时间早于本轮授权时保持待完成，必须重新提交节点。
- 复制到计划声明的输出路径。
- 更新 `asset-tasks.json` / `frame-tasks.json` / `video-tasks.json`。
- 资产阶段同步更新 `asset-manifest.json`。

回填退出码 3 表示仍有待完成或失败项，阶段保持 `awaiting_ui`。先查界面和节点状态，不要重复点击已成功的节点。

## 7. 禁止事项

- 不得把 `awaiting_ui` 当成已通过，也不得手工改台账冒充回填。
- 不得在 Computer Use 中修改提示词、模型、比例或参考图来“碰运气”。
- 不得用截图、空文件或旧媒体冒充本次生成。
- 不得跳过用户付费授权；`--mark submitted/succeeded` 没有有效授权会被拒绝。
- 不得用 Computer Use 代替资产、首帧或内容验收；这些仍是独立人工闸门。
