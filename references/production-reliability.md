# 生产任务、候选与恢复

创意状态和执行状态必须分开。故事、角色、空间、连续性是可迁移的创意事实；模型 ID、任务 ID、轮询状态、临时下载地址只是运行记录。把运行记录写进 `08_records/generation-ledger.csv`，不要把临时状态写回剧本、分镜或视觉圣经。

本文用于付费批量、系列剧和跨天任务。单支短片仍可使用现有 `06_video/video-tasks.json`，但同样遵守“超时不等于失败、重试只改一个变量”。

## 请求身份

每次正式提交前记录：

| 字段 | 内容 |
| --- | --- |
| `request_fingerprint` | 规范化后的提示词、参数版本、精确模型、模式、参考摘要和输出规格 |
| `idempotency_key` | 同一逻辑提交的稳定键，例如 `项目/段/镜/版本/模型` |
| `authorization_scope_id` | 本次请求落在哪个平台、费用、上传和重试授权内 |
| `context_path` | 能返回对应剧情段、镜头、参考和 QA 的项目内路径 |

任何会改变像素、声音、时长或费用的字段变化，都创建新候选，不覆盖旧请求。临时下载 URL 不参与指纹，真实素材摘要要参与。

所有视频渠道都把这些字段落到 `00_producer/generation-journal.json`：每条记录保存 `journal_id`、`shot_id`、`node_id`、`prompt_sha256`、`request_fingerprint`、`idempotency_key`、`provider_task_id`、`attempt_no`、`output_file` 和 `output_sha256`，并记录提交渠道。`toonflow_bridge.mjs` 在调用 `node:generateVideo` 之前先写 `submitting`；网页/应用必须在点击前由 `ui_generation.mjs` 预留；明确接收后记为已提交；超时或断开只写 `unknown`。不能用“本地没有视频”推断任务不存在。

## 状态机

```
planned → previewed → confirmed → submitted → processing
→ completed → reviewed → accepted | repair | rejected
```

旁路状态：

```
cancel_requested → cancelled
unknown → reconciling → recovered | confirmed_absent | failed
```

规则：

- `confirmed` 只对完整请求指纹有效；请求变化后回到 `previewed`。
- 超时、断网或客户端退出只产生 `unknown`，不能直接重提。
- 每次提交前先查 `node:getGenerationStatus`；查询异常、返回空值或状态无法识别时按 `unknown` 处理，fail-closed，不得当成“没有任务”继续提交。
- 先按任务 ID、幂等键或服务商任务历史恢复；确认不存在后才允许新提交。
- `completed` 只代表拿到输出；只有 `accepted` 才解锁依赖段。
- 已取消任务后来返回结果，保留为未验收候选，不自动进入正式状态。

对账命令：

```powershell
node scripts/reconcile_generations.mjs --project "<项目>" --json
node scripts/reconcile_generations.mjs --project "<项目>" --recover
```

对账只查询 `node:getGenerationStatus`，不调用生成接口、不取消任务、不自动重试。`recovery_pending` 表示远端已成功但本地找不到视频，必须继续找回，不能重提。`confirmed_absent` 才表示可以重新提交。

## 失败分类与恢复

| 类别 | 先做什么 | 禁止 |
| --- | --- | --- |
| `transport` | 轮询、查历史、恢复下载 | 盲目重提 |
| `schema` | 重新读取当前 schema，重编请求预览 | 沿用旧字段猜测 |
| `authorization` | 回到授权边界 | 偷换入口或模型 |
| `provider_rejected` | 保存原始错误，修合法输入 | 无限重试同一请求 |
| `generation_quality` | QA 定位最小失败单元 | 把质量失败当网络失败 |
| `asset_missing` | 找回或重建已批准依赖 | 用近似素材悄悄替换 |
| `human_edit_conflict` | 刷新项目状态并使下游失效 | 覆盖人工修改 |

## 候选谱系

每次重试记录：

- `parent_job_id`：从哪个候选派生；
- `candidate_id`：本次候选唯一 ID；
- `changed_variable`：只写一个高层变量，例如种子、提示词条款、参考、模式或时长；
- `failure_category`：失败归类；
- `reject_reason`：为什么没通过。

需要同时改多项时，视为重新设计，创建新的谱系根，不要伪装成一次普通重试。

候选不能只按“最好看”挑。先过 MUST-HIT 二元门，再比较：

1. 剧情任务是否完成；
2. 身份/画风是否保持；
3. 空间/物理是否成立；
4. 表演/声音是否可用；
5. 可剪辑性是否足够；
6. 是否有意外价值。

关键候选尽量隐藏模型、种子和生成顺序做 A/B。评分者先发现和分级，创作/修复者再决定改法，避免同一轮为自己的结果辩护。

Toonflow 路线已落地：`toonflow_bridge.mjs` 每次成功先归档 `06_video/takes/<shot_id>/take-NN.mp4`，`pick_take.mjs` 切换并在台账写 `selected_take`；造型改动后用 `audit_stale.mjs` 找过期首帧与片段。

## 重试预算

第一条请求前写明：

- 最大候选数/重试数；
- “足够好”的验收标准；
- 本次授权覆盖的模型、平台和费用。

每次重试只改一个变量。达到一半预算仍无进展，就切换模式、拆分镜头、降低复杂度或换方案，不得无限重抽。同一候选连续 2–3 次同类失败，视为系统性问题，不再换种子。

所有视频渠道（Toonflow MCP、网页和独立应用）统一执行硬限制：`00_producer/project.json` 的 `budget.max_generation_attempts` 默认 3，按 `shot_id` 统计，不按提示词指纹或渠道分别统计，换模型、换平台、改提示词都不能绕过。`unknown / submitting / reconciling` 不消耗次数，但会阻断重提；明确已提交或已失败的任务计数。界面渠道必须在点击生成前通过 `ui_generation.mjs --mark <任务ID> --status submitting` 预留额度。达到上限后自动流程停止并转人工核对；人工批准只放行一次：

```powershell
node scripts/ui_generation.mjs --project "<项目>" --approve-retry S001 `
  --by producer --note "已定位根因，只改动作方向"
```

网页/应用界面渠道使用上面的命令；Toonflow MCP 使用 `toonflow_bridge.mjs --approve-retry` 参数。批准均记录批准人、时间和原因，一次性消费后失效；继续生成仍需单独的付费授权，其他镜头不受影响。

## 并发与断点

- 只并发没有状态依赖的节点；每个节点记录依赖任务和解锁条件。
- 同一节点同一指纹只允许一个有效租约，防止两个 Agent 重复付费。
- 项目级执行锁在 `00_producer/locks/workflow.lock`，前台、后台、恢复和审批入口共用；PID 已退出的锁才会被回收，活进程的锁绝不抢占。
- 检查点至少保存：最近已验收段、未决任务、费用余额、候选谱系、人工修改后的失效范围。
- 恢复时先刷新运行状态和项目文件，再继续；不得凭旧对话记忆假设任务仍在运行。
- 自动重试受 `max_retries`、预算、授权、重复失败模式和时间窗共同限制。

## 生成台账字段

`08_records/generation-ledger.csv` 至少包含：

```csv
job_id,parent_job_id,candidate_id,request_fingerprint,idempotency_key,authorization_scope_id,context_path,model,mode,provider_task_id,status,cost,submitted_at,completed_at,changed_variable,failure_category,review_result,accepted_ranges,output_file
```

没有台账时，至少把 `task_id / model / input_version / submitted_at / status / cost` 写进对应 `video-tasks.json` 条目。不能只有聊天记录。

## 适配器边界

模型适配器只负责能力发现、请求编译、提交、轮询、取消、结果解析和错误归一化。它不得修改故事、镜头意图或连续性真相。换服务商时重编运行请求，不重写创意文件。

## 通过条件

- [ ] 每次付费提交都有请求指纹和幂等键
- [ ] 超时先进入 `unknown` 并尝试找回
- [ ] 重试记录父候选和唯一改动变量
- [ ] 候选先过 MUST-HIT，再评分
- [ ] 自动重试有上限，达到一半预算无进展会换方案
- [ ] 交付时能追溯每个成片片段的模型、请求、费用和验收状态
