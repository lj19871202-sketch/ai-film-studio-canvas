# 阶段 0.5：输出渠道预检

## 目标

在写剧本前确认三件事：

1. 图片模型用哪个，是否真的能生成、是否支持多参考图。
2. 视频模型用哪个，是否有首帧模式、时长档位是否够用。
3. 制作路线走 A 图生视频、B 首帧运镜，还是 C 实拍混剪。

渠道不是“有 API 就默认选最贵/最强”，而是由用户看到真实清单后选定。预检不发起生成、不产生费用；会在目标画布临时创建两个预检节点后删除，缺画布时会新建。

## 什么时候跑

- 立项且画幅比例、分辨率均确认后立即跑；小说/长文可以等改编方案选定集数后紧接着跑，但必须在写剧本、写分镜之前完成。规格用 `plan_output_spec.mjs` 分两次选择，不在本步骤默认。
- 集数变化后重跑一次，让单镜时长上限与总镜头预算跟着重算。
- 换供应商、补 key、Toonflow 升级、或视频连续失败后重跑一次。

`channel_status` 与 `brief_status` 分开：

- `brief_status = pending`：不能写剧本。
- `channel_status = pending`：只能做改编容量评估。不能写剧本、写分镜、发布画布，也不能生图、生首帧或提交视频任务。

## 命令

```powershell
$skill = ".codex/skills/ai-film-studio-canvas"
$project = "outputs/20261112-片名"

# 预检：列出图片/视频模型与可用状态
node "$skill/scripts/plan_channels.mjs" --project $project

# 第一步：只记录用户选定的路线
node "$skill/scripts/plan_channels.mjs" --project $project --route A --from-user

# 第二步（路线 A）：用户选定图片模型与视频模型后再写回
node "$skill/scripts/plan_channels.mjs" --project $project --route A --from-user `
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>"

# 路线 B：首帧 + 运镜
node "$skill/scripts/plan_channels.mjs" --project $project --route B --from-user `
  --image-model "<供应商>/<图片模型>"

# 路线 C：实拍混剪（只确认路线，不需要模型）
node "$skill/scripts/plan_channels.mjs" --project $project --route C --from-user --force

# 只看某个供应商
node "$skill/scripts/plan_channels.mjs" --project $project --provider "<供应商ID>"
```

## 路线与模型是两个用户闸门

选路线不等于选模型。`plan_channels.mjs` 把两者拆成两步，并且都要求来源证明：

- **第一步只允许选路线**：`--route A|B|C` 必须配 `--from-user`（用户选的）或 `--assume`（用户明确说“你定”）。只带 `--route` 时只写 `channels.route_selection`，`channel_status` 停在 `partial`，不能写分镜。
- **第二步才选模型**：`--image-model` / `--video-model` / `--video-model-fl2va` / `--video-model-ref2va` 同样要带来源证明，写 `channels.model_selection` 后才把 `channel_status` 置为 `confirmed`。
- **路线 C 例外**：实拍混剪没有模型档位，只确认路线即可置为 `confirmed`。

缺少 `--from-user` / `--assume` 时脚本直接拒绝写回，避免 Agent 自己挑一套渠道再标成“用户已确认”。早期版本只要带 `--route` 就写 `confirmed`，这类没有 `route_selection` / `model_selection` 来源的旧项目一律按未确认处理，下游 `sync_canvas` / `gen_assets` / `prepare_video_tasks` / `toonflow_bridge` / `auto_film` 会照常拦下，必须重新走一次用户闸门。

命令只做预检、不写回时，不带这两个来源参数是正常的；只有要改 `project.json` 才强制要求来源。

## 必问：网页端/应用界面模型盘点（界面工具）

`plan_channels.mjs` 只列出画布 MCP `node:getConfig` 返回的 `models[]`。确认路线和模型之前，必须先问用户：**除画布内置模型外，是否还有网页端或独立应用里的可用模型？** 用户说没有，才按内置清单继续；用户说有，就先登记生成源或网页目标，再做一次模型探测。

不先问会直接导致错误决策：网页端独有模型被当成“不存在”，用户只能从残缺清单里选路线和模型，后面的渲染器、参考上限、首尾帧策略全部跟着错。

探测不是新的工作流阶段，不改变 13 阶段顺序，也不产生费用：

外部画布 MCP 能力不完整、甚至没有 MCP 时，继续用 Toonflow 作主画布，并把该工具登记为 `generation_source`。生成源不要求 MCP；`plan_channels.mjs` 会把其中已确认的网页端或应用端模型与 Toonflow 内置模型放进同一清单，并给模型标记 `generation_submit: "computer-use"` 与来源 ID。没有 MCP 的生成源必须先用 `cu_model_probe.mjs` 观察并由用户确认模型。

先补目标。网页画布默认读 `canvas.web_url` 和 `canvas.model_probe_urls.image/video`；启用外部生成源时优先读 `generation_source.web_url` 和 `generation_source.model_probe_urls`。省略分媒体链接时回退到对应 `web_url`。独立应用写 `ui_target: "app"` 和 `app.id`，可加 `app.window_title` 定位窗口，不需要 `web_url`。链接不要带 token、API key 或用户名密码。

```powershell
# 1. 生成探测计划；先打印画布网页端/应用目标，只观察模型选择器
node scripts/cu_model_probe.mjs --project <项目> --plan --media video

# 2. 网页优先用 Codex 内置浏览器复用现有标签页；应用或网页不兼容时用 Computer Use。截图模型列表，不点击生成
node scripts/cu_model_probe.mjs --project <项目> --record --media video `
  --label "<界面显示名>" --provider-id "<供应商ID>" --model-id "<模型ID>" `
  --mode "imageReference:9,singleImage" --limit-image 9 `
  --duration-resolution '[{"duration":[5,10],"resolution":["720P"]}]' `
  --evidence "08_records/cu-model-probe/evidence/video-models.png"

# 3. 用户确认后升为 confirmed
node scripts/cu_model_probe.mjs --project <项目> --confirm --media video --id "<记录ID>" `
  --from-user --note "用户确认网页显示名对应 <供应商>/<模型>，走 Ref2VA，图参考上限 9"

# 4. 重新预检；已确认记录会并入模型清单
node scripts/plan_channels.mjs --project <项目>
```

规则：

- 记录状态是 `planned → observed → confirmed`。没有 `--plan` 不能登记；没有截图不能 `observed`；没有 `--from-user` 和 `--note` 不能 `confirmed`。
- `--plan` 输出实际 `网页端` 和 `模型选择页`，或 `画布应用` / `外部生成源应用`；启用生成源时明确标注来源。缺失时提示补配置，不要用 MCP API 地址代替。
- 界面显示名不等于真实型号。必须同时给出 `providerId`、`modelId` 和视频 `mode`；缺任一项只能作为候选，不能用于生成。
- 截图必须放在 `08_records/cu-model-probe/evidence/`，记录会保存 SHA-256。截图被替换或删除后，旧确认自动失效。
- 探测记录在确认后被修改，或画布 `provider/workspace/board/ui_target/app`、生成源 `id/web_url/app/submit` 变化，旧确认会失效。
- 画布 `generation_submit=mcp` 且没有外部生成源时，网页端或应用端独有模型会被阻断。启用 `generation_source.submit=computer-use` 后，它与主画布内置模型一起进入同一份渠道清单。
- 生成源模型不会强写进 Toonflow 节点的 `providerId/modelId`；节点只承载提示词、比例、分辨率和参考，结果由内置浏览器或 Computer Use 生成后回灌。
- 探测确认不写 `channel_status`，不替代路线/模型选择。用户仍需用 `plan_channels.mjs --from-user` 正式选路线和模型。

## 可用状态

| 状态 | 含义 | 能否选定 |
| --- | --- | --- |
| 已配置 key | 供应商密钥已填 | 能 |
| 待余额确认 | Toonflow 官方通道，需账号余额 > 0 | 能，但生成前先确认余额 |
| 缺 API key | 供应商已安装但没密钥 | 不能，先去 Toonflow 设置补 |
| 未安装供应商 | 只有插件声明，本机没装 | 不能，先安装供应商 |
| 未登录账号 | Toonflow 官方账号未登录 | 不能，先登录 |

## 路线规则

| 路线 | 必选 | 说明 |
| --- | --- | --- |
| A 图生视频 | 图片模型 + 视频模型 | 视频模型必须有 `singleImage` / `startFrameOptional` / `startEndRequired` 等首帧能力；混排另需 FL2VA 与 Ref2VA 两个可生成槽位 |
| B 首帧运镜 | 图片模型（可缺省） | 缺图片模型时用 `make_cards.mjs` 信息卡，交付必须写明不是写实首帧 |
| C 实拍混剪 | 无 | 需要用户提供实拍素材；脚本只记录路线 |

路线 A 的图片模型优先 `multiReference`；视频模型优先 `endFrameOptional`、`startFrameOptional` 或 `singleImage`。mode 为空的模型不选。

### 首帧能力看 `tail-frame` 列，不只看“已配置 key”

预检表新增一列 `首帧能力`：

- `FL2VA=yes（strict-start-frame / single-image）`：能把首帧钉成画面起点，可用于 `segment_link_mode=tail-frame`。
- `FL2VA=no（reference-only，仅参考）`：只有 `imageReference` 混合参考，首帧只是“参考图”，不能保证从该画面起幅。可用于 `segment_link_mode=ref2va` 或 `parallel`，不能做尾帧接力。
- `双帧=yes（startEndRequired / startFrameOptional / endFrameOptional）`：模型能同时接收首帧与结束帧，两张图都参与控制。
- `双帧=no（只接首帧）`：模型只支持单张图；分镜写了结束帧时，生成阶段只接首帧，并把结束帧降级原因写进 `frame_slots`，不会假装双帧生效。
- `Ref2VA=yes（图×N / 视频×M）`：模型至少能接参考图（N>0）即可做 Ref2VA；只有 M>0 时才能额外接上一镜尾段视频，M=0 时只用本镜首帧/参考图重新锚定。
- `真口型=yes（已声明）`：模型/供应商明确验证过按音频驱动唇形。只有这一列是 yes，`audio_reference.use` 才允许写 `lipsync`。
- `真口型=no/未验证（只借音色）`：模型能接 `audioReference`，但不保证按音素开合。写 `lipsync` 会被降级为 `timbre`，提示词也不会承诺严格口型。
- `无单图首帧`：纯文生视频模型，连参考首帧都不接。

如果项目 `segment_link_mode=tail-frame`，却选了 `FL2VA=no` 的模型，`plan_channels.mjs` 会直接拒绝写回，并给出两条出路：换能钉首帧的模型，或加 `--segment-link ref2va` / `parallel` 明确改成分镜独立生成。`plan_continuity.mjs` 在分镜阶段会再拦一次，不会等 399 个镜头排到生成阶段才逐镜阻断。

`--segment-link` 只能取 `tail-frame` / `ref2va` / `mixed` / `parallel`。写回后项目级策略会改变，后续 `toonflow_bridge.mjs` 默认读 `project.json`；只想临时改一次生成策略时用 `--no-tail-frame`，不要改项目文件。弱首帧模型 + 尾帧分镜的组合必须在渠道预检和分镜校验两处都被拦下，不能等到生成阶段才发现。

### Ref2VA 与 FL2VA 是两条不同的输入语义

| 路线 | 首帧 | 上一镜 | 模型要求 | 生成顺序 |
| --- | --- | --- | --- | --- |
| FL2VA `tail-frame` | 首帧 = 上一镜可用段末帧，强绑定 | 只提供尾帧 PNG | `endFrameOptional / singleImage / startEndRequired` | 必须顺序 |
| Ref2VA `ref2va` | 本镜计划首帧或单图接力的上一镜末帧，均为弱参考 | 只在声明视频能力并有视频依赖时截尾段 | 至少 `imageReference:N`，`videoReference` 可选 | 独立镜头可并发，接力镜头等待上游 |
| 混排 `mixed` | 逐镜在 FL2VA 强首帧与 Ref2VA 计划首帧之间选一个 | FL2VA 只接尾帧；Ref2VA 仅在模型支持时接尾段视频 | 两个槽位分别满足对应能力 | 按镜头顺序；Ref2VA 可按段并行 |
| `parallel` | 本镜计划首帧 | 不提供 | 任意可用视频模型 | 完全独立 |

Ref2VA 的参考视频是“动作、运镜、光线和姿态的续接依据”，不是 FL2VA 的强首帧。因此：

- 不能用 `assertTailBinding` 检查 Ref2VA，否则真实 Ref2VA 模型会被误判。
- 按已确认的模型和线路读取 `channel-plan.json`，缺失时查同模型的 `production_profile`。没有 `videoReference` 的模型不截视频，默认用本镜计划首帧重锚。若有 `imageReference>0`，可明确选择 `image-relay`，等待上一镜后只抽一张末帧作为图片参考。
- 支持 `videoReference>0` 时，普通运动参考只借节奏与方向。仅 `video-continuation` 要求从上一镜动作终点继续。两种显式接力都不允许静默降级。硬切和母版重锚不补入历史视频。
- 首镜没有上一镜片段是合法的，走首帧 + 文本参考即可，不阻断。
- 模型支持且本镜需要参考视频、但上一镜未成片时，付费生成会阻断并记 `ref2va-needs-previous-clip`。
- 参考视频只截上一镜可用段末尾，默认 3 秒；不拿整段上一镜当参考，也不拿计划首帧冒充视频。

### 混排：两个模型槽位，逐镜选一个控制目标

`mixed` 不是把首尾帧和参考视频同时塞进一个请求，而是同一片子里不同镜头分别使用 FL2VA 或 Ref2VA。渠道预检必须同时确认：

```powershell
node scripts/plan_channels.mjs --project "<项目>" --route A --segment-link mixed `
  --image-model "<供应商>/<图片模型>" `
  --video-model-fl2va "<供应商>/<FL2VA 模型>" `
  --video-model-ref2va "<供应商>/<Ref2VA 模型>"
```

规则：

- `video_route: "fl2va"`：强首帧路线。`action-continuous` / `anchor=tail-frame` 时必须用上一镜可用段末帧；`new-composition` 时用本镜已验收计划首帧。
- `video_route: "ref2va"` 使用本镜图、单图接力或视频参考。两种显式接力都用 `anchor=new-composition`，不使用强首帧槽。
- `action-continuous` 只能走 `fl2va + tail-frame`；Ref2VA 只借运动结构，不承担无缝动作续接。
- 一个模型若确实同时具备两种能力，可以把两个槽位写成同一个 spec，但仍按镜头只选一种控制目标。
- 同名模型来自不同生成源时，用 `--image-source`、`--video-source`，或混排时的 `--video-source-fl2va`、`--video-source-ref2va` 消歧；值取候选表中的 `canvas` 或生成源 ID。混排中同一型号不能用两套来源能力声明。
- 两条线路可使用不同模型与生成方式。任务按本镜线路绑定生成源，每轮只执行同源、同提交方式的任务；跨源接力先等上游回填。
- 跨场景、`hard-cut`、`match-cut` 默认让 Ref2VA 从本镜计划首帧重新锚定；确需沿用上一镜视频时写 `link.reference_source: "previous-output"`。
- 连续沿用上一镜输出默认链深度 2，硬上限 3；第 3 镜提示，第 4 镜阻断。用 `link.reference_source: "master"` 或 `"reanchor"` 重新开链。

## 产出

### `00_producer/channel-plan.md`

给人看的选择卡：

- 工作区、画布、预检时间、状态、建议路线。
- 图片模型表：`[ ]`、`供应商/模型`、名称、mode、规格/档位（尺寸与比例）、可用状态。
- 视频模型表：同上，另含 `首帧能力` 列（`tail-frame=yes` / `tail-frame=no` / `无单图首帧`）与时长/分辨率档位。
- 阻塞项与回填命令。

选择卡里的 `首帧能力` 是硬约束，不是参考信息。用户选定模型时要把这一列一起给他看，不能只报“已配置 key”。

`真口型` 同样是硬约束：`audioReference` 存在只说明能接音频。模型没在定义里声明 `lip_sync` 时一律按“未验证”处理，不能因为接线成功就按严格口型验收，也不能在分镜里写 `use: "lipsync"` 后又期望它真的对上。

### 分镜封印：渠道确认的落点

渠道确认不是写进 `project.json` 就结束。分镜定稿时，`plan_shot_prompts.mjs` 会把路线、衔接方式、图片/视频模型与单镜上限算成渠道摘要（`channel_contract.digest`），连同镜头内容摘要（`channel_contract.storyboard_digest`）写进 `04_storyboard/storyboard.json`。这才是“这份分镜按这套模型写的”的证据。

提示词规范也是渠道确认的一部分：`compatible` 策略下若所选模型没有专属规范或只有 `provisional` 规范，`plan_channels.mjs` 会写入 `channels.prompt_spec_gaps`，渠道停在 `partial`。用户明确接受能力推导写法后，用 `--accept-provisional-specs "<依据>" --from-user` 重跑，写入 `channels.prompt_spec_ack` 才升到 `confirmed`；换模型后旧确认自动失效。

闸门链：

| 脚本 | 检查 | 未通过 |
| --- | --- | --- |
| `sync_canvas.mjs --push` | 渠道已确认 + 分镜已封印且未过期 | 退出码 2 |
| `gen_assets.mjs` | 同上（`--list` 只看提示词，不受限） | 退出码 2 |
| `prepare_video_tasks.mjs` | 同上 | 退出码 2 |
| `toonflow_bridge.mjs` | 同上（只读对账模式除外）；MCP 付费必须有对应阶段前置、项目授权和本批说明，自动预检且不可跳过 | 退出码 2 |
| `auto_film.mjs` | 同上 | 退出码 2 |

换模型、换路线、换 `segment_link_mode`、改单镜上限，或把同一模型从画布内置通道换成外部生成源（`model_routes` 里的提交方式或来源变化），`digest` 变；手改任何镜头，`storyboard_digest` 变。两种情况都必须重跑 `plan_shot_prompts.mjs`，审计通过后自动重盖；`seal_storyboard.mjs --force` 只用于单独重盖，且必须有同渠道、同镜头内容的审计报告。分镜文件早于 `channels.checked_at` 时，必须加 `--confirm-reviewed "<复审说明>"`，否则拒绝盖章。

### `00_producer/channel-plan.json`

给脚本读的清单：

```json
{
  "status": "ready",
  "suggested_route": "A",
  "route": null,
  "image": {
    "selected": null,
    "models": []
  },
  "video": {
    "selected": null,
    "selected_fl2va": null,
    "selected_ref2va": null,
    "models": []
  },
  "production_profile": null,
  "blockers": []
}
```

`status` 取值：

- `pending`：已预检，但用户还没选。
- `ready`：有可用模型，等用户选。
- `stale`：项目写回的已确认模型已不在 Toonflow 当前清单，或当前不可生成。后续资产生成会失败，必须重新选模型；预检以退出码 2 停下。
- `unavailable`：Toonflow 没连上，且用户还没选保底路线。
- `partial`：已写回部分模型，但路线或另一类模型尚未完整确认；不能进入生成。
- `confirmed`：路线与模型已写回项目。

### `00_producer/project.json`

```json
{
  "channel_status": "confirmed",
  "channels": {
    "status": "confirmed",
    "route": "A",
    "image_model": "<供应商>/<图片模型>",
    "video_model": null,
    "video_model_fl2va": "<供应商>/<FL2VA 模型>",
    "video_model_ref2va": "<供应商>/<Ref2VA 模型>",
    "route_selection": {
      "route": "A",
      "source": "user",
      "decided_at": "2026-11-15T00:00:00.000Z"
    },
    "model_selection": {
      "source": "user",
      "decided_at": "2026-11-15T00:05:00.000Z",
      "image_model": "<供应商>/<图片模型>",
      "video_model_fl2va": "<供应商>/<FL2VA 模型>",
      "video_model_ref2va": "<供应商>/<Ref2VA 模型>"
    },
    "resolution": "720P",
    "plan_file": "00_producer/channel-plan.json",
    "workspace": "toonflow",
    "canvas": "ai-film-studio-canvas",
    "checked_at": "2026-11-15T00:00:00.000Z"
  },
  "production_profile": {
    "route": "A",
    "segment_link_mode": "mixed",
    "resolution": "720P",
    "max_shot_seconds": 5,
    "max_shot_seconds_fl2va": 10,
    "max_shot_seconds_ref2va": 5,
    "image": {
      "spec": "<供应商>/<图片模型>",
      "multi_reference": true,
      "max_reference_images": null
    },
    "video": {
      "fl2va": {
        "spec": "<供应商>/<FL2VA 模型>",
        "max_shot_seconds": 10,
        "audio_reference": true,
        "audio_reference_limit": 3,
        "native_audio": null
      },
      "ref2va": {
        "spec": "<供应商>/<Ref2VA 模型>",
        "max_shot_seconds": 5,
        "audio_reference": true,
        "audio_reference_limit": 3,
        "native_audio": null
      }
    },
    "motion_budget": {
      "basis": "duration_estimate",
      "estimated": true,
      "max_beats": null,
      "max_beats_fl2va": 2,
      "max_beats_ref2va": 1,
      "camera_max_energy": null,
      "camera_types": null,
      "native_dialogue": false,
      "reference_video_max_seconds": 3,
      "strong_first_frame": "endFrameOptional"
    },
    "notes": [
      "混排逐镜按 video_route 取对应上限；两个模型时长档位不一致，分镜不能按较短的那个统一写。"
    ]
  }
}
```

### `production_profile` 是创作硬约束

`plan_channels.mjs` 选定路线与模型后，同时写入 `channel-plan.json` 和 `project.json` 的 `production_profile`。它把“模型能做什么”翻译成分镜能执行的限制；`--ref2va-tail-seconds <秒>` 可与后续 `toonflow_bridge.mjs` 的同名参数对齐，默认 3。

| 字段 | 用途 |
| --- | --- |
| `route` | `A` 图生视频 / `B` 首帧运镜 / `C` 实拍混剪 |
| `segment_link_mode` | `tail-frame` / `ref2va` / `mixed` / `parallel` |
| `resolution` | 用户在画幅之后单独确认的成片档位，没有默认 `720P`。同一模型不同分辨率可能支持不同单镜时长，上限按这一档计算 |
| `max_shot_seconds` | 当前路线允许的单镜最长秒数；混排取两个模型的上限较小值 |
| `max_shot_seconds_fl2va` / `_ref2va` | 混排时逐镜按 `video_route` 取用 |
| `image.multi_reference` | 图片模型是否支持多参考图 |
| `image.max_reference_images` | 接口声明了 `multiReference:N` 时的上限；未声明为 `null` |
| `video.fl2va.dual_frame` | 渠道预检里 `frame_capability.dual_frame` 的投影；`false` 时只接首帧，结束帧不接入并记 `frame_slots` |
| `video.audio_reference` | 视频模型是否支持音频参考，不等于原生对白输出 |
| `motion_budget.max_beats` / `_fl2va` / `_ref2va` | 单镜可承载的动作节拍上限，按 `ceil(单镜最长秒数/5)` 估算、封顶 6；规划上限，不是模型保证。混排没有统一值，逐镜读后两个 |
| `motion_budget.camera_max_energy` / `camera_types` | 运镜能量与类型；模型未声明时为 `null`，分镜只用稳定推拉横移 |
| `motion_budget.native_dialogue` | 仅当视频模型声明原生音频输出时为 `true`；否则台词按后期配音写 |
| `motion_budget.reference_video_max_seconds` | Ref2VA 尾段参考的截取秒数，和 `toonflow_bridge.mjs --ref2va-tail-seconds` 同源；仅当模型声明 `videoReference` 时有值，仅参考图模型为 `null` |
| `motion_budget.strong_first_frame` | FL2VA 可用的强首帧槽位；`null` 表示只能做混合参考，不能排尾帧接力 |
| `video.native_audio` | `true` 仅在模型声明音频输出模式时成立；`null` 表示未声明 |

路线 B 没有视频模型：`plan_channels.mjs --route B` 会把 `segment_link_mode` 自动改为 `parallel`，分镜不能写 `action-continuous` 或 `tail-frame`。路线 C 按实拍素材剪辑，不设模型时长上限。

分辨率也是渠道合同的一部分：`channels.resolution` 会进分镜的 `channel_contract` 摘要，换档位就要重跑预检与 `plan_shot_prompts.mjs`。原因是同一模型可能 720P 只到 10 秒、1080P 到 15 秒；只取全局最大值会让分镜写出实际给不了的时长。模型没声明该档位时，`production_profile.notes` 会明确提示，上限退回全部档位的最大值。

模型清单可能声明 `768P`、`1024P`、`1440P` 这类非标准写法。工具按最接近的标准档位归类：`768P → 720P`，`1024P / 1152P / 1200P → 1080P`，`1440P 及以上 → 2K`；用户仍然只在 `720P / 1080P / 2K` 三档中选择。归类只用于档位匹配和时长上限，不覆盖旧项目已确认的宽高，避免把运行中的 1920×1080 画布强制改成 1280×720。明显低于最低档的 `480P` 仍会被拒绝。

渠道未确认时，`check_dialogue_fidelity.mjs` 与 `plan_continuity.mjs` 都以退出码 2 阻断；只写草稿时加 `--draft`。`plan_continuity.mjs` 会读取 `production_profile`：路线 A 的镜头 `duration` 或 `gen_duration` 超过对应模型上限直接失败；路线 B 出现 `action-continuous` / `tail-frame` 也直接失败。旧项目缺少 `production_profile` 时，它只读 `channel-plan.json` 临时推导并提示重跑，不会静默跳过时长校验。模型/路线变更后重跑 `plan_channels.mjs`，不要手改 `production_profile`。

## 与生成脚本的关系

- `gen_assets.mjs`：未传 `--image-model` 时读 `channels.image_model`；显式传参优先。
- `toonflow_bridge.mjs`：未传 `--image-model` 时读 `channels.image_model`；普通路线未传 `--model` 时读 `channels.video_model`；混排读取 `channels.video_model_fl2va / video_model_ref2va`，也可用 `--model-fl2va / --model-ref2va` 临时覆盖。显式传参优先。
- 路线 B 的 `video_model` 可以为 null；只跑 `--frames-only` 或首帧运镜时不报错。
- 路线 A 缺视频模型时，`toonflow_bridge.mjs` 会报缺 `--model` 并列出可选项，不会自动猜。

## 画布 MCP 不可用时

预检会写 `status: "unavailable"`、`connection_error` 和阻塞项。处理顺序：

1. 启动当前 `canvas.provider` 对应的画布工具。Toonflow 是默认适配器，需启动桌面端并保持主窗口可见。
2. 确认画布工具的 MCP 端点/进程可用；Toonflow 还要确认主窗口没有最小化、没有缩到托盘。
3. 重跑预检。
4. 仍不可用且已决定走 B/C：加 `--force` 记录路线，例如 `--route B --force`。

不要用“有 connection”代替“模型可用”。预检必须能从画布 MCP 列出具体模型，才算通过。其他画布工具接入方式见 [canvas-providers](canvas-providers.md)。

## 常见失败

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `port-closed` | Toonflow 没启动或端口未监听 | 启动 Toonflow，检查是否有多个实例 |
| `no-page` | 端口正常但主窗口没连上 MCP | 打开/恢复主窗口 |
| `at-home` | 停在首页，工作区没载入 | 预检会自动打开项目；仍失败则手动打开 |
| 模型列表为空 | 没装图片生成/视频生成插件 | 去 Toonflow 插件市场安装 |
| 模型全部“缺 API key” | 供应商已装但没配密钥 | 在 Toonflow 设置补 key，不把 key 写进项目文件 |
| 路线 A 选不了视频模型 | 视频模型不可用或 mode 为空 | 换模型，或改走 B |
