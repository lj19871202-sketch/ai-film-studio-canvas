# 阶段 7：视频生成

## 目标

把通过验收的首帧变成有动作的视频片段。输入必须是：已验收首帧 + 已确认动作提示词 + 真实模型参数 + 声音路线。缺一项就补齐，不直接提交。

## 先做小样

批量前用 3 个代表镜头验证：

1. 人物微表情（近景，轻微动作）。
2. 人物与道具互动（中景，一个明确动作）。
3. 轻运镜（推/拉/固定对比）。

如果项目有正面对白，再加一个口型样本。小样全部通过再批量；一类失败就调整路线，不要用数量赌成功率。

## 选择路线

| 条件 | 路线 | 说明 |
| --- | --- | --- |
| 有可用视频 API 且 `paid_allowed=true` | A 图生视频 | 优先 Seedance/MiniMax/可灵等；按真实文档参数 |
| 无 API / 未授权付费 / 连续失败 | B 首帧运镜 | 先过样张闸门，再进 `render_film.mjs` 用运动参数做动态分镜 |
| 用户提供实拍素材 | C 实拍混剪 | 补首帧、补反应镜、统一调色 |

路线 B 的 motion 取值：`zoom-in`、`zoom-out`、`pan-left`、`pan-right`、`static`。一个镜头只选一种；对白镜头建议 `static` 或极轻推，避免观众晕。

### 路线 B 样张闸门

路线 B 不调用视频模型，没有“生成失败”会自然拦住量产；如果运镜、字幕或构图有问题，会等整片渲染完才暴露。所以整片渲染前必须过样张：

```powershell
# 1. 先构建整片时间线（样张会从这份时间线取子集）
node scripts/build_timeline.mjs --project "<项目>" --force

# 2. 自动挑 2–3 个代表镜头（优先含对白、非静态运镜、长镜），渲染样张
node scripts/sample_route_b.mjs --project "<项目>"

# 3. 打开样张看片
#    07_delivery/b-sample/b-sample.mp4
#    07_delivery/b-sample/b-sample.md（必看项）

# 4. 逐镜记录结论；全部 pass 才放行
node scripts/sample_route_b.mjs --project "<项目>" --mark "S001=pass,S004=pass"

# 5. 再渲染整片
node scripts/render_film.mjs --project "<项目>"
```

判据：

- 至少 2 个、最多 3 个样张镜头；人工指定用 `--shots S001,S004`。
- 任何一镜 `fail` 或 `pending`，`render_film.mjs` / `auto_film.mjs` 退出码 2，不渲染整片。
- 样张指纹覆盖镜头内容、时长、素材、运镜、字幕与音频；改过分镜或时间线后旧结论自动失效。
- 按集出片时每集独立样张：`--timeline 06_edit/timeline-E01.json`，记录在 `06_edit/b-route-sample-E01.json`。
- 样张渲染本身不会被闸门拦住（识别 `06_edit/b-sample[-E##].timeline.json`），但样张不能替代整片。

`auto_film.mjs` 的路线 B 入口：

```powershell
node scripts/auto_film.mjs --project "<项目>" --b-sample
node scripts/auto_film.mjs --project "<项目>" --b-sample-mark "S001=pass,S004=pass"
node scripts/auto_film.mjs --project "<项目>"
```

## 视频提示词

```
以首帧为起点。
主体：[谁，画面位置，谁不动]
起始状态：[首帧实际状态]
主要动作：[一个动作，明确起止]
中段状态：[动作过半时应达到的状态；没有就省略]
动作节奏：[快/慢，幅度，先后]
自然次级运动：[呼吸、衣料、环境，必要时省略]
镜头运动：[固定/轻推/轻拉，只一种]
结束状态：[姿态、位置、道具、视线]
必须保持：[身份、服装版本、场景、光向、道具状态]
声音路线：[无对白/原生音频/后期配音]
避免：[本镜具体问题]
```

不要把“然后”“接着”“同时”堆进一个短镜头；模型无法可靠执行多段时间。

走 Toonflow 时不要手写风格段：`toonflow_bridge.mjs` 会把 `visual-bible.json` 的 `style_ref` 展开成风格库里的完整字段（核心提示词、镜头焦段、光线、色彩、材质、角色处理、运动），再追加该风格的负面词。本镜只需保证 `start_state / action / camera_move / end_state` 明确；风格偏移用 `--style-note`。

Ref2VA 的默认提示词按 `lib/ref2va-prompt.mjs` 的六段式生成：`Picture 1` 是构图/身份锚点，不是强首帧；没有第二张结束帧图时不会伪造 `Picture 2`；`Video 1` 逐字写明 `continuation` 或 `motion_structure`。中文台词只放 `<d>[Chinese]…</d>`，其余说明用英文自然句。

提交前由线路合同校验必需段落和外来标签：MiniMax H3 FL2VA 校验三段、Ref2VA 校验官方六段；Seedance Ref2VA 与 FL2VA 校验各自骨架，FL2VA 禁止混入 `@视频` / `@音频`。双语任务只检查实际提交的语言块，不用另一语言的正文冒充本语言结构。合同错误退出码 2，不会静默回退通用提示词。

Seedance 2.0 / 2.5 命中 `renderer: "seedance2"` 时改用 `lib/seedance2-prompt.mjs`：参考素材统一写成 `@图片N / @视频N / @音频N`，每个上传素材都必须在“素材锚定”或“参考/连续性声明”里写清“只参考什么 / 不参考什么”，单组实际图片参考最多 9 张（人物、场景、道具、首帧、调度图、场景角度图全部计入），单段 4–15 秒，纯净提示词 1900 字安全线、2000 字硬上限。角色用固定句式锚定：`将 @图片N 中的[造型描述]定义为 <角色名>`，造型与固定特征来自资产库 `look/immutable`；没有正式角色名时退化为 `<角色A>`、`<角色B>`，禁止用 `CH001`、`C01`、`S001` 等内部编号做人物锚定，锚定句后不得留 `<角色名>` 占位符。视频延长启动句放在纯净提示词最前面并写清延长秒数；只借运镜/动作结构时写进 `参考/连续性声明`，不能写成延长。首帧图只锁第 0 秒；调度图只锁点位、移动路线、摄影机安全区和内外侧；场景角度图只锁拍摄方向、空间透视和固定光源；道具图与首帧/场景角度同段出现时，必须写“只修正同一件道具外观，不新增第二个实例”。普通真人写实段用项目风格自然语言继承，只有 CG/UE5/MetaHuman/动捕/3A 游戏过场/实时渲染/禁止真人质感才单独输出 `风格锁定`。台词只保留原文并做时长检查，默认不生成 BGM。台账与画布提交共用同一份 `reference_manifest` 和渲染器结果。

Seedance FL2VA: seedance2-fl2va 仅接受首帧+尾帧两张图，reference_limits.image = 2，不接收 @视频/@音频。提示词结构固定为首尾帧对齐 → 素材锚点 → 场景锚点 → 镜头轨 → 声音轨 → 硬锁 → 段末状态；硬锁定必须明确“不得互换首尾帧、不得从尾帧倒放、动作不得提前到达尾帧”。需要视频延伸或多模态参考时改用 Ref2VA，不能将 Ref2VA 的 @图片N/@视频N/@音频N 结构应用到 FL2VA。

MiniMax H3 按[分镜写法](04-storyboard.md#h3-分镜写法)准备镜头。两条路线都保留英文字段名。Ref2VA 的 `detailed_description` 在 `[Shot 1]` 前写风格，FL2VA 在 `[Shot 1]` 后写风格。每个任务单独起镜，不把后期转场写入单镜正文。

剧本首次发言顺序决定 `(Sx)`，和 `<Subject N>`、`<Audio N>` 各自编号独立。参考音频由 `line_id` 找到说话人，`speaker_id` 可显式指定目标。多人且无法唯一匹配时先补绑定。`retention_analysis` 不含 `(Sx)`。有实测配音时长时对白时间包含片头剪辑余量、`voice_at` 和多句间隔 0.15 秒。静音镜不输出对白，画外音期间画内人物闭唇，后期配音镜只按原词做口型。

- FL2VA 用 `lib/minimax-h3-prompt.mjs` 的 `minimax-h3-fl2va`：首行固定写帧对齐指令（`<Picture 1>` 对齐 0.00 秒，`<Picture 2>` 对齐结束秒；只有首帧按 I2VA，只有尾帧按 L2VA），正文固定 `integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music` 三个字段。默认单一连续镜头，从首帧状态经可观察中间变化收窄到尾帧。FL2VA 只接两张帧图，人物/场景/道具图不进这条路线。
- Ref2VA 用 `minimax-h3-ref2va`：固定六段 `subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`。人物、场景、道具定义成 `<Subject N>`，图片作为它的来源写在定义内；只有真正充当首帧、尾帧或关键帧的图像才单独用 `<Picture N>`。`summary` 必须带 `[reference generation]`、`[video continuation]`、`keyframe completion`、`audio reference` 等任务类型前缀，多任务用 ` + ` 连接；`retention_analysis` 每项一行，只能用 `fully_preserved`、`partially_preserved`、`attribute_transfer`、`weak_reference`、`fully_copy`、`partially_copy`、`reference`。音频用 `<Audio N>`，口型/音色/延续必须写清，且不复制参考音频里的台词。

两条 H3 路线都保持字段名、参考标签和关系标记英文；默认英文正文，项目 `channels.prompt_language=en|bilingual` 时由分镜 `prompt_i18n.en` 提供英文块，缺少时在分镜阶段阻断。`bilingual` 会在台账生成 EN/ZH 对照，但节点只提交英文版，中文版写 `prompt_reference`。单段 4–15 秒、24fps，提示词上限 7000 字符，无配乐写 `non_diegetic_music: N/A`。全能参考接入端按图 ≤9、视频 ≤3、音频 ≤3、混合 ≤12；只开图片的接入端只声明图片上限，其余由模型能力收窄。渲染器按“模型规范 → 路线覆盖”选择，台账与画布共用同一份结果。

首帧的参考图链路由阶段 5 完成：角色、道具、场景定样图先接入首帧生成节点，首帧通过验收后，视频节点只接收这张首帧。不要把角色四视图、场景宫格直接接到视频节点，否则模型会同时处理排版图与动作，身份和构图更容易漂移。

## 提交台账与失败恢复

视频提交必须走 `00_producer/generation-journal.json`，不能只看 `06_video/clips/<shot>.mp4` 是否存在：

- 提交前写 `submitting`、`idempotency_key`、`prompt_sha256` 和请求指纹；
- `node:generateVideo` 返回后写 `accepted`，能拿到就记录 `provider_task_id`；
- 轮询到运行中写 `running`，明确失败写 `failed`，成功并落盘后写 `succeeded`；
- 超时、断网、进程退出或提交异常只写 `unknown`，禁止自动重提；
- 远端成功但本地找不到视频写 `recovery_pending`，先找回，不能重生成。

```powershell
node scripts/reconcile_generations.mjs --project "<项目>" --json
node scripts/reconcile_generations.mjs --project "<项目>" --recover
```

同一镜头跨所有渠道默认最多生成 3 次（`budget.max_generation_attempts`）：Toonflow MCP、网页、独立应用共用同一本逐镜台账，换渠道、换模型或改提示词都不能重置次数。界面渠道必须先执行 `ui_generation.mjs --mark <任务ID> --status submitting` 预留额度，再点击生成；`unknown` 不消耗次数但会阻断重提。达到上限后停止自动返工，转人工核对问题等级、根因和修复变量；只有人工确认后才批准一次：

```powershell
node scripts/ui_generation.mjs --project "<项目>" --approve-retry S001 `
  --by producer --note "<根因与修改点>"
```

Toonflow MCP 渠道仍使用 `toonflow_bridge.mjs --approve-retry`。一次人工批准只消费一次额外额度；再次超限仍转人工，不会自动连续批准。每次只改一个变量。同类失败连续出现时先停，不要继续换种子或改提示词绕过次数限制。

## 修复生成的两级审批

审核发现问题后，不允许直接重新生成。先产出结构化报告和最小修复方案，再按两级审批执行：

1. 路线 A 在 `videos` 内自动按集审核。`review_batch.mjs --project <项目>` 查看结果和阻断原因，`--run` 用于差量复审。
2. 修复方案批准：`repair_queue.mjs --show` 查看证据与根因，再用 `--approve` 只批准“怎么修”，`execution_authorized / generation_authorized` 仍为 false。
3. 隔离暂存：`repair_execute.mjs --stage <repair_id> --by <执行人> --replacement-prompt "<新提示词>"` 只写 `07_delivery/reviews/staged-repairs/<stage_id>/repair-stage.json`，不覆盖原始分镜或提示词。非提示词修复不接收替换文本。
4. 二次生成授权：`generation_authorize.mjs --request / --approve / --preflight / --consume / --ack`。申请人不能批准自己的申请；授权绑定 `shot_id + prompt_sha256`，提示词在审批后变化立即失效；授权只能消费一次。

`toonflow_bridge.mjs --repair-authorization <ID> --repair-executor <执行人> --allow-paid` 会先做授权预检，再消费授权、写生成台账、提交。没有明确回执时进入 `unknown`，必须对账，不能再次提交。

修复生成的新片段执行 `review_batch.mjs --project <项目> --run --episode E01`，仅刷新失效输入和接缝。取得真实人工结论后用 `--human-file` 录入，再用 `repair_outcome.mjs --outcome verified_resolved` 关闭问题。渲染与发布复用 `07_delivery/quality/index.json`，复核实际片段与剪辑区间。详见[短剧批次验收](../README.md#短剧批次验收)。

## 提交前八问

每次正式提交前，用当前入口的真实 schema 回答：

1. 原生支持多长？提示词能否承载段合同里的 3–6 个节拍？
2. 能否同时接收人物母版和已验收状态帧？
3. 首尾帧模式是否与其他参考互斥？
4. 图、视频、音频参考的角色是否明确绑定？
5. 是否生成对白/音频，能否关闭随机音乐？
6. 是否支持尾帧、编辑、续写或口型？
7. 哪些分辨率是原生，哪些是放大？
8. 当前价格、队列、重试与素材保存规则是什么？

另查精确 model ID 是否仍可用、异步任务如何找回、prompt/params/refs/schema 任一变化是否会使旧确认失效。答案写进 `00_producer/channel-plan.md` 或模型卡；不能凭品牌印象或旧截图假设。

高风险段按 [segment-directing](segment-directing.md) 的段合同编译提示词。付费批量、系列剧和跨天任务在 `08_records/generation-ledger.csv` 记录请求指纹、幂等键、父候选、唯一改动变量和费用；超时只进 `unknown`，先找回再决定是否重提。完整状态机与失败分类见 [production-reliability](production-reliability.md)。

跨镜连续性由 `project.json.segment_link_mode` 控制，共有四种执行策略：

| 模式 | 本镜首帧 | 上一镜输入 | 适用模型 | 生成顺序 |
| --- | --- | --- | --- | --- |
| `tail-frame` | 上一镜可用段末帧（强首帧） | 尾帧 PNG | `endFrameOptional / singleImage / startEndRequired` | 必须顺序 |
| `ref2va` | 本镜计划首帧或上一镜末帧（弱参考） | 仅有视频依赖时提供尾段 MP4 | 至少 `imageReference:N`，`videoReference` 可选 | 单图接力和视频依赖等待上游，其余可并发 |
| `mixed` | 逐镜决定 | FL2VA 用尾帧，Ref2VA 用尾段视频 | 两个视频模型槽位分别确认 | 按镜头顺序；Ref2VA 可按段并行 |
| `parallel` | 本镜计划首帧 | 无 | 任意可用视频模型 | 完全独立 |

`tail-frame`（新项目默认）下，分镜声明 `link.anchor: "tail-frame"` 的镜头按顺序生成：上一镜成片 → 抽取可用段末帧 → 本镜视频节点首帧输入。`--no-tail-frame` 只改本次运行。尾帧只从 `06_video/clips/<上一镜ID>.mp4` 读，不直接读原始生成缓存；抽帧时间见 [05-assets](05-assets.md#尾帧续接与结束帧)。

FL2VA 也必须按模型声明判断，但判断的是**槽位**而不是“任意 N 张参考”：

| 模型声明 | 单张首帧 | 首帧 + 结束帧 | 处理 |
| --- | --- | --- | --- |
| `endFrameOptional` | 强首帧 | 支持 | 先连首帧、再连结束帧 |
| `startFrameOptional` | 单图按尾帧语义，代码不承诺首帧 | 支持 | 先连首帧、再连结束帧 |
| `startEndRequired` | 仅在同时声明 `singleImage` / `endFrameOptional` 时才能单图 | 支持 | 先连首帧、再连结束帧 |
| `singleImage` | 强首帧 | 不支持双帧 | 只接首帧；有结束帧时明确降级并记 `frame_slots.end_frame_dropped`，不留下不连接的孤儿节点 |
| 只有 `imageReference:N` | 弱参考 | 不支持双帧 | 可生成，但提示词与台账标 `reference-only`，不能承诺构图被钉死 |
| 仅有 `text` | 不支持 | 不支持 | 没有首帧才可文生视频；有首帧却无图输入能力时阻断 |

结束帧只有在首帧成立时才是合法落幅槽位；单独一张 `_end.png` 不能倒着起幅。模型不支持双帧时，脚本保留首帧、把结束帧降级写进台账，并在终端说明原因；不会整镜失败，也不会偷偷丢弃。

### 独立 Ref2VA 路线

Ref2VA 默认用本镜已验收的计划首帧。选择 `link.mode=image-relay` 时，只用同集同场景紧邻上一镜可用段的末帧做图片参考，不补结束帧、母版或参考视频。提示词写明姿态、视线、持物手和运动方向。需要强制从指定画面起幅时选 FL2VA。

```powershell
# 渠道预检：至少选声明 imageReference 的模型；要接上一镜尾段才需要 videoReference
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "outputs/项目" `
  --route A --segment-link ref2va `
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<Ref2VA 模型>"

# 配置或生成：默认读 project.json 的 ref2va
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "outputs/项目" `
  --allow-paid --max-shots 1
```

执行细节：

- 有视频依赖且 `videoReference>0` 时，从上一镜可用段末尾截取默认 3 秒，写 `05_assets/tail-clips/<上一镜ID>_tail.mp4`（`--ref2va-tail-seconds` 可调，上限 10 秒）。普通 `action-gap` 只借运动结构。显式 `video-continuation` 从动作终点继续，缺少视频参考能力时阻断。
- 只有接入参考视频时才新建标准“视频”节点承载参考片段并连到视频生成节点的 `in` 口；不依赖 `videoTailReference` 插件。
- 单图接力用 `05_assets/frames/<上一镜ID>_tail.png`，其他镜头用 `05_assets/frames/<shotId>.png`。连线顺序固定为**所有图片 → 所有视频 → 所有音频**，同类内部顺序即提示词里的 Picture / Video / Audio 编号。
- 除单图接力外，图片按首帧、结束帧、角色、道具、场景和补充视角排序。接视频时先取上一镜尾段，余量可补同集同场景更早的尾段。母版重锚不接历史视频。音频参考按 `audio_reference` 的声明顺序取。
- 每一类都只按模型真实声明的上限截断；没用满时在 `video-tasks.json` 的 `reference_budget` 记录 `limit / used / added / unused / unused_reason`，不用无关素材凑数。
- 模型必须由 `plan_channels.mjs` 现场读取并由人选定；`selectRef2VAMode` 只接受模型真实声明的组合，至少要有 `imageReference`，`videoReference` 按需且可为 0，不临时拼 mode。
- 每集首镜独立起幅。上一镜未成片时，有依赖的任务可以预留参考槽位，但不能提交。网页或独立应用作为外部生成源时，`ui_generation.mjs --reconcile` 在上游成功回填后按 `pending_tail` 提取素材。提交前复核上游状态、片段哈希和清单。若上游换片，重新配置受影响的下游任务并刷新计划。
- 音频参考默认关闭：只有分镜逐镜写 `audio_reference` 才建“音频”节点并接 `audio → in`；未声明不建节点、不额外计费。模型必须声明 `audioReference:N`，否则 `selectRef2VAMode` 直接阻断。
- 重跑会清理视频节点所有 image/video/audio 输入边，避免旧参考残留。

提示词按参考生成的语义写：每张图片都逐条编号并写明职责（`Picture 1 = 计划首帧，用途 = 构图`、`Picture 3 = C01，用途 = 身份`），不能只写前两张；首帧不自动等于强首帧。`Video 1..N` 逐条写明用途是 `continuation`（动作直接延续）还是 `motion_structure`（只借运动结构）；`Audio 1..N` 逐条写明 `timbre`、`continuation` 或 `lipsync`。台词仍走后期配音，不让视频模型生成台词文字或字幕；但可见说话人的嘴部必须按 `lip_mode` 给出可信开合，不能一律写“不要口型”。

音频参考的两种用途必须分开写：`timbre` 只借音色、音高与语气质感，不复制台词内容；`continuation` 承接参考音频末尾的语速、气息与情绪，不从新起句。它解决的是“同一角色跨镜声音不稳”，不是让模型代录台词；台词依旧走 `06_voice`。

口型按 `lib/lip-sync.mjs` 判定的四种模式写：

| 模式 | FL2VA 写法 | Ref2VA 写法 |
| --- | --- | --- |
| `sync` | 可见说话者允许自然开口，嘴型跟着后期配音的语速与停顿，句末闭合 | 在 `detailed_description` 写同一句口型约束；不要写“不要口型” |
| `native` | 仅当本镜显式 `native_dialogue: true` 时由模型直接生成该说话者语音，只保留对白/动作声/环境声 | 同左；`Audio 1` 不是台词源时不得叠加无关人声；成片保留片段原声 |
| `audio-driven` | 不适用（FL2VA 不接音频参考） | `Audio N` 用途写 `lipsync`，嘴部严格跟随音频节奏 |
| `closed` | 所有人物闭嘴；画外音、电话、背影、静音镜头统一用此模式 | 同左；画外音不得指定 `visible_mouth_owner` |

多人齐声口号只用于短镜：分镜写 `mouth_mode: "chorus"`，提示词写明“所有可见说话者同步开口、同一句、句末一起闭合”，不要让角色各自说不同台词。除此之外，一镜仍只能一个嘴型主体。

```json
{ "shot_id": "S003", "audio_reference": { "line_id": "L001", "use": "timbre" } }
```

只写 `line_id` 时先读取 `voice-manifest.json` 的实际文件，再按 `mp3/wav/m4a` 顺序兼容查找 `05_audio/voice/<line_id>.*`；文件不存在或越出项目目录会直接阻断该镜，不会静默跳过。需要多段参考时，`audio_reference` 可以写成数组，按声明顺序对应 `Audio 1..N`：

```json
{
  "shot_id": "S003",
  "audio_reference": [
    { "line_id": "L001", "use": "timbre" },
    { "line_id": "L002", "use": "continuation" }
  ]
}
```

### 混排：逐镜选一个控制目标

`mixed` 不是把首尾帧和参考视频同时塞进一个请求，而是每个镜头只选一种控制目标：

- `video_route: "fl2va"`：强首帧。`link.anchor=tail-frame` 时用上一镜可用段末帧；`new-composition` 时用本镜已验收计划首帧。
- `video_route: "ref2va"` 允许单图接力和视频延续，均用 `anchor=new-composition`，不能用 `anchor=tail-frame` 承诺逐帧重合。
- `action-continuous` 必须写 `fl2va + tail-frame`；硬切、匹配剪辑或换场景默认让 Ref2VA 从本镜计划首帧重新锚定。
- 未写 `video_route` 时按 `link.anchor` 推断：`tail-frame` → `fl2va`，其余 → `ref2va`；关键镜头必须显式写死。
- `link.reference_source: "master"` 可强制重新锚定，本镜不接上一镜尾帧或尾段视频；`"previous-output"` 才允许显式跨场景沿用。
- 连续使用上一镜输出时默认链深度 2，硬上限 3。第 3 镜起给出提示，第 4 镜直接阻断；跨场景、硬切或身份漂移后必须重新开链。

渠道预检必须同时确认两个槽位：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "outputs/项目" `
  --route A --segment-link mixed `
  --image-model "<供应商>/<图片模型>" `
  --video-model-fl2va "<供应商>/<FL2VA 模型>" `
  --video-model-ref2va "<供应商>/<Ref2VA 模型>"
```

台账记录 `tail_frame_from`、`reference_video_from`、`reference_video_use` 和 `upstream_sha256`。FL2VA 尾帧接力、Ref2VA 单图接力及视频延续保留片头，`--handle` 不裁掉承接动作的起点。

混排的真实连线条目：

| 镜头 | 视频节点输入 | 不能出现 |
| --- | --- | --- |
| `fl2va` + `tail-frame` | `上一镜ID_tail.png → image → in` | 上一镜整段视频、本镜计划首帧 |
| `fl2va` + `new-composition` | `本镜ID.png → image → in` | 上一镜尾帧 |
| `ref2va` + 沿用上一镜 | `本镜ID.png → image → in`、`上一镜ID_tail.mp4 → video → in` | 上一镜尾帧 PNG |
| `ref2va` + 硬切/换场景重新锚定 | `本镜ID.png → image → in` | 任何 `video → in` |

桥接默认会跳过本地已有片段。要验证节点与连线而不付费，加 `--dry-run-config`：它强制重建配置，仍绝不调用生成；不要用 `--force` 代替，`--force` 是给已授权重生成用的。

`--model` / `--model-fl2va` / `--model-ref2va` 只能复述渠道预检已确认的模型；写成别的模型会直接退出码 2。单镜时长上限、首尾帧能力和参考预算都是按已确认模型算的，临时换模型等于让分镜在错误的约束下生成。要换模型，先重跑 `plan_channels.mjs`，再复审并重新封印分镜。

`--resolution` 只能复述用户在选完画幅后单独确认、并由 `plan_channels.mjs` 写入 `production_profile.resolution` 的档位，不再退回默认 `720p`。视频节点同时读取已确认画幅；比例或档位不被所选模型支持时直接阻断。`pickDuration()` 只在所选档位内取档，档位未声明时报 `resolution_declared: false` 并在台账记录，不会静默按别的档位算。

视频节点的首尾帧没有独立配置字段，靠图片连线顺序区分：先连首帧，再连结束帧。单图首帧优先 `endFrameOptional` / `singleImage`；不要用 `startFrameOptional` 接单张图——Toonflow 会把它当尾帧。需要两张图时用 `startEndRequired` / `startFrameOptional` / `endFrameOptional`。模型只有混合参考时，尾帧接力阻断。

## 生成余量（handle）

模型产出的片段首尾各有一小段不稳：开头是静止起幅或渐入，结尾是动作收不住或开始回弹。直接把整段铺进时间线，切点就落在这些帧上，接起来会“顿一下”。

做法是生成时多要、剪辑时跳过片头：

```powershell
# 生成：每镜前后各留 1 秒，即 4 秒镜头向模型要 6 秒
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "outputs/项目" `
  --model "<供应商/模型>" --handle 1 --allow-paid --max-shots 1

# 重建时间线：读 video-tasks.json 的 handle_in，自动写 source_in
node .codex/skills/ai-film-studio-canvas/scripts/build_timeline.mjs --project "outputs/项目" --force
```

规则：

- `handle_in` 记录**片头**跳过多少秒；`build_timeline.mjs` 优先读它，其次读命令行 `--handle`。
- 余量按“下限”处理：分镜里写死的 `gen_duration` 不会被覆盖，脚本取 `max(gen_duration, duration + 2 × handle)`，重复运行不会越加越长。
- 片头余量必须真正存在。片段总长只比成片多 0.5 秒时，脚本报“没有片头余量可跳”，不会假装跳过。
- 模型档位不够时，余量在前后之间均分，不会把片尾吃光。
- 只有视频片段走这条路；图片首帧运镜不需要余量。
- 余量增加的是**生成时长**，也就是费用。只给确实有动作起收的镜头加，静态对白镜可以不加。

## 候选 take

每次成功生成都会先归档到 `06_video/takes/<shot_id>/take-NN.mp4`，再覆盖 `06_video/clips/<shot_id>.mp4`。重生成不再销毁上一版。

```powershell
# 列出每个镜头已有候选
node $s/pick_take.mjs --project $project

# 切换成片使用版本（只复制文件、改台账，不重新生成）
node $s/pick_take.mjs --project $project --shot S001 --take take-02
```

台账里每镜有 `takes` 与 `selected_take`，`prepare_video_tasks.mjs` 重排全表时保留。

- 先过 MUST-HIT 二元门，再比较画面质量；不要只因“更好看”换 take。
- 换 take 后重跑 `build_timeline.mjs`，否则时间线仍指向旧片段。
- 同一镜超过 5 个 take 仍无进展，按失败分类处理，不要继续抽。

## 生成后的接缝审计

片段回灌并建立当前时间线后，运行本地接缝审计。

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/audit_seams.mjs --project "outputs/项目"
```

FL2VA 尾帧接力按时间线实际 `source_in + duration` 抽末帧，与下一镜片头比 SSIM，默认低于 0.75 判失败、低于 0.85 提示复核。先看 `07_delivery/seams/` 的对照图，再决定改首帧、重生成或改剪辑点。

Ref2VA 的 `image-only`、`image-relay`、`reference` 分别核对纯图、单图接力、视频来源及用途。集中看片后以 `--mark "S001->S002=pass" --note "实际看片依据"` 留痕。任一侧片段、分镜、时间线或参考记录变化后，原结论失效。成片 QC 按视频流和容器中较短的时长，结合帧率向前留出取帧余量，避免旧版 FFmpeg 在音轨长于画面时抽不到尾图。

## API 接入检查

1. 在官方控制台确认：账号区域、模型权限、余额、计费单位。
2. 密钥只放环境变量或本机凭据管理，不进聊天、代码、截图、表格。
3. 确认图片输入方式：上传 / 可访问 URL / base64；远程 API 读不到本机路径。
4. 先用一个请求核对模型、图片、时长、比例、音频参数。
5. 创建任务后立即记录：shot_id、task_id、model、输入版本、提交时间。
6. 轮询或回调按真实状态字段；超时且无法判断时标 `待核对`，不盲目重提。
7. 成功后下载到 `06_video/clips/`，校验可读；失败记录错误原因。
8. 不因业务拒绝、余额不足、参数错误无限重试。
9. 单次生成数量默认上限 1（`--max-shots` 或 `budget.max_shots_per_run`）；首帧生成同样计入，不能借 `--frames-only` 绕过。

## 走 Toonflow 时先选模型

不要凭记忆写模型名。路线和模型应已在阶段 0.5 的渠道预检中由用户选定，写进 `project.json` 的 `channels`。没做预检就先补：

运行前若连接异常，先看 `ensureProject()` 的自检状态：`port-closed` 是端口/进程问题；`no-page` 是主窗口没连上；`at-home` 会自动打开项目；`ready` 才表示画布可用。不要用“有 connection”代替“工作区和画布已就绪”。

```powershell
# 渠道预检：图片 + 视频模型一次列出，由人选定（不生成、不计费）
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "<项目>"

# 路线 A：图片 + 视频都选
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "<项目>" `
  --route A --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>"

# 也可以只列模型，再用 toonflow_bridge --list-models 看完整能力
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "<项目>" --list-models
```

`plan_channels.mjs` 输出图片/视频两段清单，每项带 `供应商/模型ID`、mode、尺寸/比例或时长档位、可用状态。把 `00_producer/channel-plan.md` 给用户看，让其选定路线与模型；再用 `--route`、`--image-model`、`--video-model` 写回。`toonflow_bridge.mjs --list-models` 可看更细的节点能力，但不要用它替代用户选择。

按段生成或返工时用 `--segment`，比逐个列 `--shots` 稳定：

```powershell
# 只配置/生成 SEG02 这一段；段内仍按 tail-frame 顺序接力
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "outputs/项目" --segment SEG02 --allow-paid --max-shots 2
```

段名必须在分镜里存在，写错直接退出，不会先建节点再报错。`--segment` 与 `--shots` 同时给出时取交集。

渠道确认后，`toonflow_bridge.mjs` 未显式传 `--image-model` / `--model` 时会复用 `channels.image_model` / `channels.video_model`；混排读取 `channels.video_model_fl2va / video_model_ref2va`，也可用 `--model-fl2va / --model-ref2va` 临时覆盖。显式传参优先。路线 B 的 `video_model` 可以为 null，只跑 `--frames-only` 或首帧运镜不报错。

| 可用状态 | 含义 | 能否生成 |
| --- | --- | --- |
| 已配置 key | 供应商密钥已填 | 能 |
| 缺 API key | 供应商已装但没密钥 | 不能，先去设置补 |
| 未安装供应商 | 只有插件声明，未在本机装 | 不能 |
| 待余额确认 | toonflow 官方通道 | 需账号余额 > 0 才能确认 |

选型建议：人物写实首帧优先带 `multiReference` 的图片模型；视频单张首帧优先 `endFrameOptional` 或 `singleImage`。`startFrameOptional` 只有一张图时会把这张图当尾帧，只适合“首帧 + 结束帧”两张图的场景；需要双帧时选 `startEndRequired` / `startFrameOptional` / `endFrameOptional`。不要选 mode 为空的模型。

## 任务表

`06_video/video-tasks.json`：

进入路线 A 后第一步是建立**全量**台账，不是先拿一个镜头试桥接。`prepare_video_tasks.mjs` 按当前分镜重写整表，`tasks` 数必须等于分镜镜头数；核对通过后才允许 `toonflow_bridge.mjs --shots S001` 或 `--segment SEG01` 做小样。

`toonflow_bridge.mjs` 在任何 Toonflow 调用前会检查台账完整性：缺镜、多镜或数量不符时退出码 5，并打印缺失的 `shot_id`，不会先建节点再报错。`--frames-only` 只处理首帧，不改写 `video-tasks.json`；`--reconcile-frames`、`--list-models`、`--import-frame-nodes` 属于只读/修复模式，不受台账完整性限制。

### 片段指纹与过期旧片

台账里每条片段有两个指纹，别再混用：

- `clip_fingerprint` 记的是**磁盘上这条 mp4 生成时**的分镜字段、路线、模型、时长、尾帧/参考视频来源、音频参考与口型模式；只有真正换片才更新。
- `planned_fingerprint` 记的是**本次 prepare**按当前分镜算出的计划值；两者不一致时，prepare 会写 `clip_stale: true`。

`toonflow_bridge.mjs` 在复用已有 `06_video/clips/<shot>.mp4` 前会用“当前分镜 + 当前路线”重算摘要，并同时检查 `clip_stale`。不一致默认 `blocked`，不会把旧画面悄悄混进成片。确认旧片段仍可用时，只能显式加 `--allow-stale-clip`；正常返工应加 `--force` 重生成。

### 并发边界

- `gen_assets.mjs --concurrency N` 只并行“节点已配置好、正在等出图”的任务；参考图连接仍串行，默认 1。
- `toonflow_bridge.mjs --frames-only --concurrency N` 把“提交生成 + 等待出图 + 落盘”整体限制在 N 个在途任务内；节点/参考配置串行，默认 1。达到窗口后先等一张完成再配置下一镜，不会一次提交全部首帧。
- `toonflow_bridge.mjs --video-concurrency N` 控制 MCP 视频在途上限，默认 2；也可在 `budget.video_concurrency` 配置 1–8。画布节点、参考素材和连线仍串行配置，已提交任务的状态轮询与归档并行。
- 独立镜头可并发。FL2VA 尾帧接力、Ref2VA 单图接力和上一镜视频参考必须等待上游成片成功归档。失败、阻断或 `unknown` 不视为依赖完成。
- 渠道明确返回 429、并发限制或忙碌拒绝时，后续 MCP 提交降为串行；该次被拒绝任务不自动重提，留待下一轮串行恢复。超时、断线、无法确认是否接单一律记 `unknown`，先对账。
- Computer Use 视频计划写入 `video_concurrency` 与逐镜 `depends_on`；按依赖和上限分批点击，独立任务可在上一任务运行期间继续提交，依赖镜头须等上游回填成功。每次提交仍需留逐镜证据。
- 并发不改变 `--max-shots`、整批付费授权或每镜默认 3 次生成预算。

```json
{
  "provider": "seedance",
  "model_id": "真实模型 ID",
  "tasks": [
    {
      "shot_id": "S001",
      "video_route": "fl2va",
      "frame_file": "05_assets/frames/S001_v01.png",
      "prompt_version": "v02",
      "prompt_route": "fl2va",
      "duration": 4,
      "gen_duration": 6,
      "handle_in": 1,
      "status": "submitted",
      "task_id": "服务商返回",
      "attempt_no": 1,
      "output_file": null,
      "usable_in": null,
      "usable_out": null,
      "actual_cost": null,
      "review_result": null
    }
  ]
}
```

`status`：`draft / submitted / running / success / failed / needs_check / accepted / rejected`。只有 `accepted` 计入成片。

台账 `prompt` 按 `video_route` 生成两套：

- `fl2va`：强首帧措辞；`tail_frame_from` 非空时写“上一镜成片最后一帧，必须无缝继续”，有结束帧时写“最后一帧是结束帧”。
- MiniMax H3 `ref2va` 使用六段式（`subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`）。只有实际接入视频才写 `Video 1`，`video-continuation` 对应 `continuation`，其他视频参考为 `motion_structure`。单图接力的中英文提示词均说明图片来自上一镜末帧。

台账只写提示词，不调用模型；真正生成时 `toonflow_bridge.mjs` 会用同一套 `lib/ref2va-prompt.mjs` 重建，以便与画布节点一致。

`duration` 是成片使用时长，`gen_duration` 是向模型要的时长，`handle_in` 是要跳过的片头余量。三者关系固定为 `gen_duration ≈ duration + 2 × handle_in`；`build_timeline.mjs` 只信 `handle_in`，不自己猜。

## 退出码

| 退出码 | 含义 | 处理 |
| --- | --- | --- |
| 0 | 配置完成或生成成功 | 继续下一阶段 |
| 1 | 参数、模型、路径或连接错误 | 按提示修正 |
| 2 | 参考图不足或尾帧前置条件未满足 | 补齐首帧/上一镜后再跑 |
| 3 | 生成失败或超时 | 看终端逐镜错误；鉴权/余额问题去 Toonflow 修，不反复重试 |
| 4 | 子集运行导致台账缩小，已拒绝落盘 | 检查是否误删台账，重建全量台账 |
| 5 | 视频任务台账不完整 | 先跑 `prepare_video_tasks.mjs`，再试点 |

失败镜头会回填 `error` 字段，不能只看 `status: "failed"` 就猜原因。供应商鉴权失败、余额不足、模型权限不足属于账号问题，改脚本不能解决。

## 失败诊断

| 现象 | 优先检查 | 修正 |
| --- | --- | --- |
| 一开始脸/服装就不对 | 首帧、参考图 | 回首帧修正，不重试视频 |
| 开始对、运动后变形 | 动作幅度、时长、遮挡 | 缩小动作、拆镜、减少遮挡 |
| 手/道具穿模 | 互动复杂度 | 改成动作前后状态、特写、声音暗示 |
| 动作没完成 | 提示词含糊、时间不够 | 明确起止，减少同时发生的事 |
| 突然切镜/乱运镜 | 运镜指令矛盾 | 只保留一种运动，必要时固定 |
| 与下一镜接不上 | 结束姿态/道具/视线/光 | 改 end_state 或加过渡反应镜 |
| API 失败 | 参数、权限、图片可访问、余额 | 修输入/账号，不靠反复点生成 |

每个失败镜头给三层方案：

- **A 最小修正**：只改一个最可能因素。
- **B 拆镜**：把动作拆成可执行片段。
- **C 剪辑替代**：用反应、道具、静帧完成同一叙事功能。

## 验收

影子期逐条播放。人工授权辅助模式后，按集集中播放必审与抽检镜头，检查以下项目。

- [ ] 人物身份、服装、年龄感一致
- [ ] 场景结构、光向、色彩一致
- [ ] 动作完成，顺序正确
- [ ] 手、道具、肢体无明显穿模/变形
- [ ] 运镜符合要求，没有突然切镜/变焦
- [ ] 起止状态能接前后镜
- [ ] 实际可用片段起止时间已记录
- [ ] 台词/口型/声音路线正确
- [ ] 长镜头有 `mid_state`，且生成结果的中段确实经过该状态

对必审、抽检及异常镜头必须打开原片。按集汇总问题，生成过程中不逐镜索要确认。

## 通过条件

- [ ] 每个 `accepted` 镜头有真实文件与可用区间
- [ ] 没有未记录的付费尝试
- [ ] 失败镜头有诊断与替代方案
- [ ] 批量前小样已通过
- [ ] 生成结果已下载到项目目录，不依赖临时链接

## 常见错误

- 首帧没过就批量生成。
- 一条失败就整批重跑，浪费预算。
- 只看联系表或首帧缩略图，不完整播放视频就判定合格。
- 把“任务已提交”写成“视频已完成”。
