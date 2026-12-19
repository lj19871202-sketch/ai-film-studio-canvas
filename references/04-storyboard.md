# 阶段 4：分镜

## 画布创作层

分镜不是只落在 `storyboard.json` 里。定稿后必须发布到项目绑定的同一张 Toonflow 画布，让人能在画布上直接读故事、剧本、逐镜分镜，并在生成前改。

| 节点 | 内容 | 能否改 |
| --- | --- | --- |
| `STORY · 故事与设定` | 选题卡、故事骨架 | 只读展示；要改就让 agent 重写并重新 push |
| `SCRIPT · E01 · 剧本` | 该集剧本或台词清单 | 只读展示；改台词回剧本阶段 |
| `BOARD · E01 · 分镜` | 逐镜表格 + 完整 `json` 代码块 | **唯一人工入口**：改表格下方 json，再 `--pull` 回写 |

节点统一放在画布左侧创作区（`x ≈ -2400`），资产、首帧、视频节点仍在右侧生成区。同一集镜头多时按 `BOARD · E01 · 分镜 1/2`、`2/2` 分块，每块不超过 20 镜且不切断 `segment_id`。

```powershell
$s = ".codex/skills/ai-film-studio-canvas/scripts"
$project = "outputs/20261111-片名"

# 4c 闸门通过、分镜已带 channel_contract 后发布（可先 --dry-run 看节点清单）
node $s/sync_canvas.mjs --project $project --push --dry-run
node $s/sync_canvas.mjs --project $project --push

# 在画布上改完 BOARD 节点，保存后回写
node $s/sync_canvas.mjs --project $project --status
node $s/sync_canvas.mjs --project $project --pull
```

在 Codex 对话里，正式上画布优先用 `canvas_workflow.mjs --project $project --stage canvas --detach`，再用 `--job-status <批次ID>` 查结果；直接前台 `sync_canvas.mjs --push` 只用于小画布的短同步。卡住时不要重复重跑，先看 `[画布]` 阶段日志和 `--timeout` 报错，并确认 Toonflow 窗口可见。

回写规则：

- 只解析 `BOARD` 节点里**最后一个** ```` ```json ```` 代码块；表格只是给人看的，不参与回写。
- 回写前把当前 `storyboard.json` 备份到 `08_records/storyboard-before-pull-<时间>.json`。
- 回写前后各校验一次：本地 `storyboard.json` 的 hash 和画布正文的 mtime 在读取期间变了，整次回写中止并退出码 2，不覆盖任何人的修改。
- 缺 `shot_id`、`duration` 非正数、`shot_id` 重复、缺 `segment_id`、JSON 解析失败，整次回写拒绝执行，不会只写一半。
- `gen_duration` 会自动补到不短于 `duration`，避免模型时长档位短于镜头。
- 回写改过镜头后旧封印失效，必须重跑 `plan_shot_prompts.mjs` 重新盖章，再跑 `plan_continuity.mjs` 和 `prepare_video_tasks.mjs`，否则视频台账还是旧分镜。

同步状态记在 `04_storyboard/.canvas-sync.json`。`sync_canvas.mjs --status` 零费用、不连 Toonflow，能报四种情况：

| 状态 | 含义 | 处理 |
| --- | --- | --- |
| 已同步 | 画布与本地一致 | 继续 |
| 画布节点被修改 | 用户在画布上改过、还没 pull | `--pull` |
| 本地在 push 后改过 | 画布是旧版 | 重新 `--push` |
| 有集未发布 | 新增集或节点被删 | 重新 `--push` |

`prepare_video_tasks.mjs`、`toonflow_bridge.mjs`、`auto_film.mjs` 都会先检查这张状态表：画布有新修改未回写、或本地分镜在 push 后又改过，直接以退出码 2 停下，不会拿旧分镜去生成。

首帧要求不是独立开关，是 `production_profile` 路线的投影：`plan_shot_prompts.mjs` 的输出里每镜有一列 `首帧要求`，`必须` = FL2VA / 路线 B，`建议` = Ref2VA。

缺首帧的判定分两个时点，不要混：

- **分镜期（步骤 4c，默认）**：首帧还没生成，缺帧是既定事实，只写进 `suggestions`（`keyframe-pending`），退出码仍为 0，不阻塞分镜定稿。
- **生成后复核**：加 `--require-keyframes`，缺帧变硬错 `keyframe-missing`，退出码 2。
- **真正生成视频时**：`toonflow_bridge.mjs` 对 FL2VA 缺帧直接 `blocked`（`reason: keyframe-missing`），不降级；只有显式 `--allow-no-keyframe` 才走文生视频，并在台账记 `keyframe_gap: "missing"`。

不要在分镜里另写 `keyframe: true`，那会和路线打架。

`sync_canvas.mjs --push` 成功后会自动回收已撤出镜头的首帧生成、首帧/尾帧/结束帧、视频、图片/视频/音频参考节点，同时清掉旧创作节点与预检探针。也可以单独用 `sync_canvas.mjs --project <项目> --prune` 清理；先加 `--dry-run` 查看节点、镜头 ID 和淘汰原因。`--delete-node <id,...>` 仍可明确点名节点。

回收只认技能写出的完整固定标签和当前 `storyboard.json` 的镜头 ID。当前镜头节点、当前镜头仍在引用的历史尾帧/视频参考、用户手工节点、`资产看板 · ` 节点均保留；空分镜不会触发镜头工位回收。它只删画布节点，不删本地首帧、视频、take 等付费产物。`--pull` 撤镜后重新 `--push` 即会自动回收，无需另删节点。

## 目标

把定稿剧本拆成一组可生成、可剪辑、可验收的镜头。分镜不是“画面描述”，而是生产指令。

## 分镜前：回合定位

系列项目写分镜前，先读 `01_story/structure.json`，把每一镜挂到具体回合上。一个镜头只回答一个问题：**它推进本回合的哪个目标？**

- 只证明观众已经知道的事 → 删或改成反应镜。
- 只展示气氛、不改变信息/关系/危险 → 删。
- 亮出证据 → 必须写 `evidence_id`，并确认它在前面露过脸。
- 让人物知道新事实 → 必须写 `reveal_to`，并与 `knowledge-boundary.csv` 对齐。
- 本集断章 → 必须对应 `structure.json` 的 `next_fire` 或 `paywall`。

分镜不是剧本的“配图”，是回合的施工分解。挂不上回合的镜头，通常就是注水镜头。

## 分镜表字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| shot_id | 是 | `S001`，删除后不复用 |
| segment_id | 建议 | 剧情段 ID，如 `SEG01`。同一段必须连续、不能跨集；不写则按「同集+同场景」自动归并 |
| beat_id | 是 | 对应节拍 |
| episode_id | 系列必填 | 第几集；单支短片可省略 |
| round_id | 系列必填 | 对应 `structure.json` 的回合 ID |
| scene_id | 是 | 对应场景 |
| characters | 是 | 角色 ID 列表 |
| story_goal | 系列必填 | 这一镜推进本回合的哪个具体目标 |
| shot_size | 是 | 远景/全景/中景/中近/特写/大特写 |
| camera | 是 | 机位、角度、镜头焦段 |
| start_state | 是 | 首帧必须呈现的状态 |
| action | 是 | 一个主要动作 |
| mid_state | 否 | 动作过半时应达到的状态；≥8 秒镜头建议写 |
| action_beats | 否 | 本镜动作节拍数；不写时由 `plan_shot_prompts.mjs` 从 `action` 文本估算 |
| camera_move | 是 | 固定/推/拉/摇/移/跟 |
| directing | 有对白镜头必填关键项 | 导演字段：`shot_role` / `focus` / `framing` / `lighting` / `performance` / `non_speaker_mouth_state` / `listener_reaction` / `sound`，见「导演字段」 |
| references | 建议 | 单镜参考绑定：`[{id,kind,use}]`，顺序即上传顺序；写了就是完整白名单，见「单镜参考绑定」 |
| must_hit | 建议 | 逐镜 MUST-HIT：观众必须看见的 1–3 个事实，生成后逐项验收 |
| end_state | 是 | 结束姿态、位置、道具、视线 |
| link | 是 | 与上一镜的衔接声明，见「镜头衔接声明」 |
| duration | 是 | 成片使用秒数，0.2–120；小于 0.2 会被 build_timeline 拒绝 |
| gen_duration | 否 | 生成时长，需符合模型档位 |
| dialogue_ids | 否 | 对应台词 |
| visible_mouth_owner | 有可见对白时建议 | 本镜唯一动嘴的角色 ID；不写时从台词 `speaker_id`/`character` 推，多个可见说话人推不出就判硬错。多人同声口号改为写 `mouth_mode: "chorus"`，不要假装只有一人动嘴 |
| mouth_mode | 否 | 默认单人；`"chorus"` 表示本镜是多人同声口号/齐声喊话的短镜，允许所有可见说话者同步张嘴，仍要求句末闭合、不出现台词文字 |
| non_speaker_mouth_state | 多人同框建议 | 其他角色的嘴部状态：闭嘴/侧脸/背对/遮挡/虚焦；不写时默认全部闭嘴 |
| audio_reference | 否 | Ref2VA 音频参考，只在该镜显式需要音色/声音延续/口型驱动时写：`{"file": "05_audio/xxx.wav"}` 或 `{"line_id": "L001", "use": "timbre"}`；`use` 取 `timbre`（只借音色）、`continuation`（承接语速气息）或 `lipsync`（只驱动口型）。不写＝不接音频、不建节点、不额外计费；仅 Ref2VA 路线生效 |
| evidence_id | 否 | 本镜亮出的证据 ID；必须存在于 `structure.json` |
| reveal_to | 否 | 本镜让谁知道什么：`["audience"]` / `["protagonist"]` / 角色 ID |
| audio_mode | 是 | `replace` / `mute`（实现只支持这两种；视频原生声先抽到 `05_audio/` 再作为音效引用） |
| transition | 是 | cut/fade |
| subtitle | 否 | 本镜字幕 |
| card | 否 | 无图像能力时的信息卡文案：`title` / `kicker` / `footer` |
| status | 是 | draft/ready/generating/pass/fail |
| notes | 否 | 风险、替代方案 |

## 导演字段

动作字段只回答“发生什么”，`shot.directing` 回答“怎么拍”。一般字段可选，但有台词的镜头必须有 `performance`；多人镜头必须写清非说话者口型；长对白还必须给出听者反应或过肩/听者视角。字段会进入 FL2VA 与 Ref2VA 的视频提示词。

| 子字段 | 上限 | 写什么 | 例子 |
| --- | --- | --- | --- |
| `shot_role` | 枚举 | 这一镜在段里的功能：`establish` / `escalate` / `turn` / `payoff` / `reaction` / `insert` / `transition` | `escalate` |
| `focus` | 30 字 | 观众第一眼该看什么，只能一个 | `压在手机上的右手` |
| `framing` | 40 字 | 构图、留白、前景、轴线关系 | `三分构图，人物居右，左侧留牌桌纵深；前景酒杯虚化` |
| `lighting` | 40 字 | 本镜相对全片光线的变化：方向、软硬、明暗比 | `窗侧冷光作主光，桌面暖灯补脸，明暗比 4:1` |
| `performance` | 60 字 | 眼神落点、手部动作、呼吸与停顿 | `视线落在牌桌不抬眼；翻面前停半拍，指节发白` |
| `non_speaker_mouth_state` | 60 字 | 多人镜头中非说话者的嘴部状态 | `陈重闭唇，只用眼神追随对方的手` |
| `listener_reaction` | 60 字 | 长对白中可见的听者反应；也可在 `framing` 声明过肩/听者视角 | `对白后半段切在听者肩后，听者捏紧杯沿但不张嘴` |
| `sound` | 40 字 | 环境声、动作声、静默点 | `压低的人声与牌桌摩擦；翻面瞬间抽掉环境声` |

写法：

- `focus` 一镜只写一个重心。“她的手和窗外的雨”等于没有重心。
- `lighting` 只写和全片不同的部分；全片光线已在 `visual-bible.style.lighting`，不要每镜重抄。
- 有台词的镜头缺 `performance` 会硬阻断；它必须描述可见表演而不只是情绪词。
- 多人镜头缺 `non_speaker_mouth_state` 会硬阻断，避免非说话者被模型擅自安排开口。
- 多句或正文合计超过 45 字的长对白，必须写 `listener_reaction`，或在 `framing` 明确过肩/听者视角。
- 特写/大特写必须写 `focus`，否则模型会自己挑一个细节放大。
- `shot_role` 用来人工检查组内节奏：一段里不能只有 `establish`，也不能连续三镜 `payoff`。
- `sound` 不要求视频模型出声也有用：它决定后期配音与音效的落点。
- 不写“电影感”“高级感”。写方向、软硬、色温、明暗比，这些能被画面核对。

导演字段只补动作字段表达不了的信息，不要复述 `start_state` / `action` / `camera_move`。写完跑 `plan_shot_prompts.mjs`：它逐镜检查字段越界、缺失与自相矛盾，并把覆盖率写进报告。

## 口型合同

台词在后期配音，不等于画面可以全程闭嘴。每一镜先定“谁说话、谁动嘴、嘴怎么动”，再写提示词：

| `lip_mode` | 触发条件 | 画面怎么演 | 提示词硬约束 |
| --- | --- | --- | --- |
| `sync` | 有可见对白，且本镜没显式选用原生音频（模型支持与否都不影响） | 说话者自然开口，嘴型跟着后期配音的语速与停顿 | 句末闭合、不长时间大张嘴、不出现台词文字 |
| `native` | 模型声明原生音频输出，且本镜写了 `native_dialogue: true` | 由模型直接生成这一人的对白，成片保留片段原声 | 只生成该说话者语音，不叠无关人声 |
| `audio-driven` | Ref2VA 接了 `audio_reference.use: "lipsync"` | 嘴部严格跟随参考音频开合 | 有声音时张嘴、换气/句末闭合 |
| `closed` | 无对白、`audio_mode=mute`、画外音/电话/广播 | 所有人物闭嘴，用侧脸、背影、听者反应或可见声源交代 | 不得出现对口型的嘴部动作 |

规则：

- 常规对白同一镜只能有一个 `visible_mouth_owner`。多人轮流说话要么拆镜，要么明确谁在这一镜开口。
- 多人同声口号是唯一例外：写 `mouth_mode: "chorus"`，且只用于一两句齐声短喊；人数、口型同步方向与句末闭合要在 `notes` 或 `performance` 里写明。不能用它掩盖“几个人各说各的”的错人开口。
- 画外音/电话/广播归 `closed`，不能一边标画外音、一边让人物对口型。
- “模型支持原生音频”只是能力，不会自动启用；本片仍走后期配音时一律 `sync`，否则模型按自编语音动嘴、最终换上 TTS 仍对不上。
- 首帧只写“起始口型”：允许自然闭合或微启，不要提前给说话中途的夸张嘴形。
- 有配音清单时，`speechWindowOf` 用真实 `duration` 卡镜头；没有清单才退回字数估算，并在台账标 `estimated`。

## 单镜参考绑定

旧项目不写 `references` 时，参考图仍可按 `characters` / `props` / `scene_id` 推导；但正式分镜复审要求为这些素材补上带 `use` 的显式职责。图一多，模型就会把四视图版式、整张宫格、无关背景一起带进来——这是参考图漂移的主要来源。

`references` 是显式白名单：写了它，只上传列出的图，顺序就是数组顺序，脚本不再自动补。

```json
"references": [
  { "id": "C01", "kind": "character", "use": "identity" },
  { "id": "L01", "kind": "location", "use": "space" },
  { "id": "P01", "kind": "prop", "use": "state" }
]
```

| `use` | 这张图只负责 | 明确禁止带入 |
| --- | --- | --- |
| `identity` | 脸型、发型、体型、服装版本、固定锚点 | 姿势、构图、背景 |
| `space` | 空间布局、家具位置、光源方向、时代质感 | 构图、人物、分镜 |
| `state` | 道具外形、材质、颜色、当前持有状态 | 分栏排版、人物、背景 |
| `composition` | 景别、构图、画面重心、前后景关系 | 人物身份、场景内容 |
| `style` | 色彩、材质、光线质感 | 具体人物、场景、构图 |

规则：

- 写了 `references` 就必须覆盖 `characters` / `props` / `scene_id` 里所有需要的项；漏一个，`audit_references.mjs` 报“没有绑定参考图”。
- 顺序就是上传顺序，提示词里的“参考图 1 / 2 / 3”与它一一对应。
- 绑定项找不到资产文件同样报错，不会静默跳过。
- 一镜的参考数量先看 `--max-frame-refs`，再看图片模型声明的 `multiReference:N`，取两者较小值；超过只连前面的，并警告。裸 `multiReference` 不代表无限张，仍按人工上限执行。
- 参考预算不是“主参考够用就收手”：模型明确声明上限时，脚本会从 `asset-manifest.json` 补角色另一视角、道具细节、场景单格，并逐张写用途；没有合格素材就留空并记原因。
- 首帧生成前必须跑 `audit_references.mjs`。缺图、用错版式、绑定漏项都退出码 2。
- `plan_shot_prompts.mjs` 会拒绝未知用途、缺用途和超模型上限的音频声明。生成前的 `reference_manifest` 为每个实际素材记录 `slot / file / purpose / retain / ignore / required / node_id`，提示词、连线和任务台账共用同一顺序。

### 模型提示词适配

剧情事实不随模型改变，提示词结构必须随模型真实声明改变。`scripts/lib/model-prompt-adapter.mjs` 将同一分镜分别投影为首帧构图式、强首尾帧时间线式和多模态分槽参考式。模板优先级是模型 `prompt_profile` → `references/model-prompt-specs.json` 的精确 `provider/modelId` → 能力推导；未声明时不按模型名称猜私有提示词规则。规范条目可声明语言、`max_chars`、参考标签、段落顺序和 `negative_mode`；超长或要求独立 negative 字段时在生成前阻断。

默认 `compatible` 策略允许缺规范时回退能力推导并警告；项目 `prompt_spec_policy: "verified"` 或命令加 `--strict-prompt-specs` 时，缺规范、`provisional`、路线/媒体不匹配都阻断。当前 `prompt_adapter` 的 ID、规范摘要与目录版本进入 `channel_contract`、视频任务指纹和任务台账；适配器或规范变化后须重新审计、封印和配置旧任务，不能继续沿用旧提示词生成的片段。完整 schema 与命令见 [model-prompt-specs.md](model-prompt-specs.md)。

### H3 分镜写法

先对照本镜剧本、已确认的画风、参考图和上一镜落幅。用一两句定下媒介、光色和空间。按下列顺序写可以直接拍摄的句子。每个字段贡献一个新变化，连读时能看出谁做了什么、为什么动、最后停在哪里。脚本负责装配，动作细节由分镜创作时写足。

| 分镜字段 | 写作要点 | 同一个档案室镜头的例子 |
| --- | --- | --- |
| `directing.framing`、`start_state` | 景别、主体位置、手中物和视线。接力时从已完成的姿势开始 | 中近景，门框压在画面左沿。林深右手还搭在门把上，目光停在锁孔。 |
| `camera_move`、`action` | 运镜的方向、幅度、速度与动作触发点写在一起 | 门外的脚步忽然停住，镜头从他右手小幅慢推至眼睛。林深先抬眼，头只转了半寸。 |
| `directing.focus`、`mid_state`、`directing.performance` | 中途给一个可见变化。让呼吸、停顿或视线交代表演 | 焦点落到门缝的倒影上。他的拇指压住把手，屏住呼吸，隔了半拍才开口。 |
| `end_state`、`directing.sound` | 句末反应和下一镜能接上的位置。声景只写环境、物理声及非语言人声 | 他闭上嘴，右手仍压着门把，门没有开。走廊脚步收住后，只剩锁舌轻响和窗缝风声。 |

用剧本给出的事实，不照搬例子里的动作。产品镜头写材质如何受光、接触点与落位。多人戏分清动作发起者和反应者。`must_hit` 放进可见动作中。一个任务对应一个连续镜头，内部节拍不用切镜时间码。需要正反打时拆成独立分镜，转场留给剪辑。单图接力只承接视线、持物手、运动方向等，保留新动作的空间。

对白只写进 `script.json` 的 `text`。同一说话人统一用 `speaker_id`，未设置时统一用 `character`。首次发言时按已知资料补 `speaker_identity` 和 `voice_description`，写出身份、年龄、音高、音色、语速、口音中有依据的特征。画外音标 `source_type: "offscreen"`。多句顺序由 `dialogue_ids` 决定。音色参考和台词来源可以不同，`audio_reference.line_id` 指来源，跨角色借音色用 `speaker_id` 指明目标。模型没有验证口型驱动时只借音色。

预览时各读一遍中英文正文。检查原台词只在 `<d>` 中出现一次，道具印字保留原文。删去重复的外貌、情绪形容词和冲突的运镜。连续镜头间核对动作落点，单镜内保持同一动作方向。中英文都遵循同一套镜头事实。

### 双语提示词（`prompt_i18n`）

脚本不会把中文分镜机器翻译成英文。项目 `channels.prompt_language` 取 `auto / mixed / zh / en / bilingual`：

- `auto`：没有英文块时沿用规范语言；分镜提供 `prompt_i18n.en` 时自动输出 EN/ZH 对照。
- `en` / `bilingual`：`plan_shot_prompts.mjs` 要求每镜都有英文块，缺失按硬问题阻断，不能等到生成前才补。
- 节点只提交一种语言：MiniMax H3 提交英文版，Seedance 提交中文原生版；另一版写入任务台账 `prompt_reference`，只作人工复核。脚本不把双语全文塞进画布节点。

MiniMax H3 用结构化英文块，字段与本镜分镜对应；对话仍保留原文，由脚本包进 `<d>[Chinese] …</d>`：

```json
"prompt_i18n": {
  "en": {
    "style": "live-action, cinematic, cold desaturated palette",
    "subject": "Lin Shen, short hair, dark grey coat",
    "scene": "an old archive room with filing cabinets along the wall",
    "props": "a paper file with a worn cover",
    "start_state": "Lin Shen stands just inside the doorway",
    "action": "he lifts his eyes toward the entrance",
    "mid_state": "his fingers tighten around the file",
    "camera_move": "As the footsteps stop, the camera pushes in slowly from his right hand to his eyes",
    "end_state": "he stops beside the door, gaze fixed on the entrance",
    "focus": "his right hand on the door handle",
    "framing": "medium close-up, subject on the right third",
    "lighting": "cold window light from the left",
    "performance": "his gaze stays low, then lifts on a half-beat",
    "sound": "wind outside and a soft metallic rattle",
    "must_hit": ["his right hand grips the door handle"],
    "names": { "C01": "Lin Shen" },
    "voices": { "C01": "a low, slightly raspy voice at a measured pace" },
    "subjects": {
      "C01": "short hair, dark grey coat, a scar through the left eyebrow"
    }
  }
}
```

`subjects` 和 `names` 按参考资产 ID 填英文外观与英文名。`voices` 按剧本 `speaker_id` 或角色名填英文声音描述。原台词和画内印字始终保留原文。

Seedance 2.0 / 2.5 的中文脚手架是模型原生写法，不套 H3 字段名；英文版改成整段覆盖：

```json
"prompt_i18n": {
  "en": {
    "prompt": "Full English Seedance prompt using @图片1 / @视频1 / @音频1 …"
  }
}
```

英文块只写英文描述，字段名、参考标签、关系标记、任务前缀和运镜词仍由渲染器统一生成。对话、歌词和画面可见文字保留原始语言，不要翻译。

Seedance FL2VA（`seedance2-fl2va`）的英文块同样用 `prompt_i18n.en.prompt` 整段覆盖；
中文版由首帧、尾帧、镜头轨和硬锁装配。该路线只接首帧+尾帧两张图，
不使用 `@视频N/@音频N`，因此英文块不要写视频延长或多模态参考。

## 逐镜 MUST-HIT

段级 MUST-HIT 写在 `segment-plan.md`，保整段不丢关键事实；逐镜 `must_hit` 保这一镜真的被看见。

```json
"must_hit": ["手机屏幕朝下", "右手仍压在机背上"]
```

- 1–3 条，每条一句、不超过 24 字。
- 只写画面能核对的事实。“氛围压抑”“情绪到位”验收不了，`plan_shot_prompts.mjs` 会警告。
- 同时写进首帧与视频提示词：`必须看见：…。缺一项即视为失败`。
- 生成后跑 `audit_must_hit.mjs` 出清单；看完首帧或片段再 `--mark "S001=pass"` 记录。`--strict` 时有 pending 或 fail，退出码 2。

## 拆镜规则

1. **一镜一动作**：一个镜头只完成一个叙事动作；复杂动作拆成三镜。
2. **一镜一运镜**：固定、推、拉、摇、移只选一种。
3. **首尾可接**：上一镜的 end_state 必须是下一镜 start_state 的合理前因。
4. **时长由内容定**：对白长度 + 反应时间 + 动作时间；不要先定 5 秒再塞内容。
5. **信息分层**：主信息在画面中心；次要信息在背景/道具；不要让观众同时读三处文字。
6. **覆盖剪辑**：每场至少有一个主镜头、一个反应镜头、一个细节/证据镜头。
7. **生成可行性**：避免多人复杂互动、长距离行走、快速转身、手指精细操作、镜面/透明物反射。
8. **衔接显式化**：每两镜之间必须声明怎么接（见下节），不写就等于没规划。
9. **中段有锚点**：≥8 秒的镜头补 `mid_state`。只写起点和终点，模型最容易“开头动一下、中段漂、最后硬停”。

## 项目级分镜规则

### 按模型写分镜

同样的故事，写给不同模型的分镜不是同一份。`production_profile` 定了用哪条路线之后，先读 `motion_budget`，再决定这一镜能写几拍、能不能跟拍、要不要写落幅。

| 路线/能力 | 分镜必须怎么写 |
| --- | --- |
| FL2VA 强首帧（`strong_first_frame` 非空） | `start_state` / `end_state` 写成画面能核对的事实（位置、朝向、手里拿着什么、光从哪来）；`action` 只写一条连续动作链；`action-continuous` 只能配 `anchor=tail-frame`；不跨场景接力，换时空一律 `hard-cut`。需要结束帧时，先在渠道预检确认模型 `dual_frame=yes`；只支持单帧的模型只接首帧，结束帧降级并在 `frame_slots` 留原因 |
| Ref2VA 参考图生成（`imageReference` 必需，`videoReference` / `audioReference` 视模型而可选） | `action` 写清“要借的运动结构”（节奏、方向、能量），不承诺逐帧一致；硬切/匹配剪辑默认从本镜计划首帧重锚；模型有 `videoReference` 时写 `link.gap` 说明尾段借哪一段，没有则只靠首帧/参考图；连续沿用上一镜输出默认不超过 2 镜、硬上限 3 镜 |
| 路线 B 无视频模型 | 只写静态构图 + 分层景深 + 微小位移；信息交给旁白/字幕；禁止 `action-continuous` 与 `tail-frame`，`mid_state` 写光影或前后景关系，不写动作阶段 |
| 模型家族观察（Seedance / MiniMax H3 / Wan 3 等） | 只作选型参考：一般更擅长单一主体、稳定机位、慢速推拉；多人互动、快速转身、手指精细操作、镜面反射风险高。**这是实测观察，不是模型保证**，换模型后必须重新看预检表与小样 |

#### 按衔接路径写分镜（四套写法）

衔接路径不是生成阶段才决定的参数。它决定**上一镜怎么收、本镜怎么起**，写错了到下游只能靠剪辑遮掩。同一个故事点，四条路径要写成四种分镜。

**A. FL2VA + `tail-frame`：上一镜的结尾就是本镜的开头**

上一镜的 `end_state` 必须先落成一个能抽帧的稳定画面：主体完整、姿态停住、无运动模糊，最后约半秒不甩镜、不出画。本镜 `start_state` 复述这张尾帧的事实，不要写“接着刚才”。

```json
// 上一镜：收在稳定落幅
"action": "把照片推到桌面中央，手收回身侧",
"end_state": "照片正面朝上停在桌面中央，双手离开画面，画面静止半秒"
// 本镜：从这个画面起，只做一个动作链
"start_state": "照片正面朝上停在桌面中央，双手垂在身侧",
"action": "右手抬起，食指按住照片右下角",
"link": { "mode": "action-continuous", "anchor": "tail-frame" }
```

不要写：“说完转身走出门”作为结尾——这句结束时人已经出画，尾帧抽不到可用画面。也不要跨场景接力；换时空一律 `hard-cut`。尾帧接力镜头不得短于 2 秒。

**B. Ref2VA：上一镜贡献一段可借的运动，本镜从自己的首帧起**

上一镜最后 `reference_video_max_seconds`（默认 3 秒）必须是一段看得清的运动：起手、惯性、转身、推拉。本镜 `start_state` 写自己计划首帧的独立状态，不写“接上一帧”；用 `link.gap` 说明借的是哪一段。

```json
// 本镜：首帧独立，借上一镜的手部惯性
"start_state": "照片正面朝上，手指停在照片右下角",
"action": "手指沿照片边缘滑到日期处停住",
"link": {
  "mode": "action-gap",
  "anchor": "new-composition",
  "gap": "照片翻正后到手指滑动之间的半拍停顿",
  "reason": "同场景同角色，只借上一镜手部惯性与节奏"
}
```

不要写 `action-continuous`：Ref2VA 不做逐帧无缝续接。上一镜如果没有 3 秒可借的运动窗口，先在上一镜补足时长，别指望本镜自己补出来。

**C. Mixed：按“链”分段，不按镜平均分配**

连续动作链整段给 FL2VA；需要多模态参考（身份、场景、道具细节、音频）的镜头给 Ref2VA。链路切换点必须用 `hard-cut` / `match-cut` / `action-gap` 明确断开。

```json
// 连续动作链：FL2VA 一路接下去
S001 fl2va open            → S002 fl2va action-continuous tail-frame
// 切到证据特写：断链重锚
S003 ref2va hard-cut new-composition  （reference_source: "master"）
// 借参考但不要无缝：同一链内改用 action-gap
S004 ref2va action-gap new-composition + link.gap
```

每镜必须写 `video_route`。同一镜不能既要求严格首尾帧、又接多模态参考。

**D. Parallel：每镜自足，不承诺任何跨镜连续**

`start_state` 必须能由本镜首帧独立建立，`end_state` 只写戏剧落点，不作为抽帧源。不要写 `tail-frame`、`action-continuous`，也不要引用“上一镜的手”“刚才那张纸”。

```json
"start_state": "陈重独自坐在牌桌前，手机扣在右手边",
"link": { "mode": "hard-cut", "anchor": "new-composition", "reason": "各镜独立生成，本镜自足起幅" }
```

四条路径的验收落点：`plan_shot_prompts.mjs` 查时长、节拍、FL2VA 落幅与 Ref2VA 参考窗口；`plan_continuity.mjs` 查衔接模式与路径是否互斥（`parallel` 下出现 `tail-frame` / `action-continuous` 直接失败）。

`motion_budget` 的读法：

| 字段 | 用法 |
| --- | --- |
| `max_beats` / `max_beats_fl2va` / `max_beats_ref2va` | 单次请求能承载的动作节拍上限。按 `ceil(单镜最长秒数 / 5)` 估算、封顶 6，是**规划上限不是模型保证**；分镜里写 `shot.action_beats` 时以显式值为准。Ref2VA 的“1 个主节拍 + 1 个微动”算 2 段，属于可用范围，超过 2 段才提示拆镜 |
| `camera_max_energy` / `camera_types` | 模型是否声明了跟拍、甩镜、快速推拉。当前为 `null` 表示未声明，默认只写稳定推拉/横移 |
| `native_dialogue` | 镜头级显式选用原生对白；只有模型声明原生音频输出时才能设 `true`。不写或 `false` 时，即使模型支持原生音频也按后期配音写口型。与 `audio_mode: "mute"` 互斥 |
| `reference_video_max_seconds` | Ref2VA 尾段参考的截取秒数，与 `toonflow_bridge.mjs --ref2va-tail-seconds` 同源，默认 3 秒；仅当模型声明 `videoReference` 时有值，仅参考图模型为 `null`，不截尾段 |
| `strong_first_frame` | FL2VA 的首帧槽位（`endFrameOptional` / `singleImage` / `startEndRequired`）；为 `null` 表示该模型不能钉强首帧，不能排尾帧接力 |

写完分镜先跑 `plan_shot_prompts.mjs`：它只读分镜，逐镜核对时长、节拍数、衔接方式、导演字段与路线是否匹配，并核对每句台词恰好绑定一个镜头，输出 `04_storyboard/shot-prompt-plan.json` 与 `.md`。覆盖报告绑定当前剧本和分镜摘要；缺报告、未通过或摘要过期都不能进入后续创作闸门。硬冲突退出码 2；建议项不阻断。确认后再跑 `plan_continuity.mjs`。

`refine_storyboard.mjs` 把可确定的修正输出为 `04_storyboard/storyboard-refinement.json`，不直接改原分镜。候选稿记录 `changes`（原值、新值、规则、原因）和 `unresolved`（仍需导演决策）；默认不写原分镜，也不代替人工创作审阅。确认后：

```powershell
node scripts/refine_storyboard.mjs --project <项目> --apply --confirm-reviewed "逐镜核对候选修改，保留剧情、角色和台词"
```

应用前会在独立目录重跑模型审计和连续性校验，再备份原分镜、写入候选稿、对实际文件重审并封印。原分镜、渠道合同或候选稿摘要变化都拒绝应用；原分镜人工修改后用 `--regenerate` 明确重新生成候选稿。工具不自动拆镜、改台词、换模型或删除剧情信息；动作/时长超预算等问题必须人工处理。`--force` 只允许重复应用已审候选稿，不能跳过硬冲突。

### 分镜-渠道合同（`channel_contract`）

分镜必须证明它是按当前选定的模型写的，而不是先写完再随便点一个模型。这个证明就是 `storyboard.json` 顶层的 `channel_contract`：

```json
"channel_contract": {
  "route": "A",
  "segment_link_mode": "mixed",
  "aspect": "9:16",
  "resolution": "1080P",
  "image_model": "供应商/图片模型",
  "video_model_fl2va": "供应商/FL2VA 模型",
  "video_model_ref2va": "供应商/Ref2VA 模型",
  "max_shot_seconds_fl2va": 10,
  "max_shot_seconds_ref2va": 20,
  "digest": "渠道摘要",
  "status": "sealed",
  "sealed_at": "2026-11-20T…",
  "storyboard_digest": "镜头摘要",
  "reviewed_note": "分镜早于渠道确认时，按新模型复审了什么"
}
```

两条摘要各管一件事：

- `digest` 是渠道合同摘要（路线、衔接方式、图片/视频模型、画幅、分辨率、单镜上限）。换模型、换路线、改画幅、改分辨率或改单镜上限，摘要就变。
- `storyboard_digest` 是镜头内容摘要。任何镜头字段被手改，摘要就变。

用法：

```powershell
# 标准路径：审计通过自动盖章（不需要单独跑 seal）
node scripts/plan_shot_prompts.mjs --project "outputs/项目"

# 分镜写在渠道确认之前：必须说明按新模型复审了什么，才能盖章
node scripts/plan_shot_prompts.mjs --project "outputs/项目" `
  --confirm-reviewed "按 20s Ref2VA 上限重排 7 镜，删掉 2 个连续动作镜"

# 审计与盖章分开跑时，seal 只接受同渠道、同镜头内容的审计报告
node scripts/seal_storyboard.mjs --project "outputs/项目" --check
node scripts/seal_storyboard.mjs --project "outputs/项目" --force
```

规则：

- 没有 `channel_contract` 的分镜，`sync_canvas.mjs --push`、`gen_assets.mjs`、`prepare_video_tasks.mjs`、`toonflow_bridge.mjs`、`auto_film.mjs` 全部以退出码 2 拒绝。
- 换模型后先按新模型复审分镜，再重跑审计；`seal_storyboard.mjs --force` 只覆盖章，不替代复审。
- 盖过章后又手改镜头，`plan_shot_prompts.mjs` 会重审并重盖；下游在重盖前不会拿旧章放行。
- `mixed` 项目每镜必须有 `video_route`，否则审计判硬错——三条工作线路要和分镜逐镜对齐。
- 封印只改顶层 `channel_contract`，不动 `shots`；画布同步按镜头摘要判断，不会把补章误报成“本地分镜改过”。

### 先划段，再排镜

`segment_id` 是生成与返工的单位，不是排版用的标签。一段 = 一次连贯的戏剧动作（同一时空、同一目标、能连续看下去的一组镜头）；段内可以换景别、换机位，但不换事件。

写法：

- 同一段的镜头必须**连续**放在 `shots` 数组里，中间不能插入别的段；跳回去会被 `plan_continuity.mjs` 判为不连续。
- 一段不能跨 `episode_id`。跨集必须重新开段。
- 段内允许跨 `scene_id`（例如同一段戏从门口走到屋里），这正是显式 `segment_id` 比“按场景自动归并”强的地方。
- 不写 `segment_id` 时，脚本按「同集 + 同场景」自动归并，只为长度统计服务，不代表导演真的这样划分。

段是下列动作的最小单位：

- 按段生成：`toonflow_bridge.mjs --segment SEG01` 只处理这一段；段内仍按 `link.anchor: "tail-frame"` 顺序接力。
- 按段返工：某段画面不成立时，只重做该段的镜头，不牵连前后段。
- 按段核算：`continuity-plan.json` 的 `segment_plan` 给出每段首尾镜、镜头数与时长，可直接用于预算与排期。

段长不是硬约束：`storyboard_rules` 的 `segment_seconds` / `segment_range` 只用于提示，超长段应考虑拆段，但不要为了凑秒数把一场戏切成两段。

### 段合同：把 `segment_id` 变成可执行单位

`segment_id` 同时是导演单位、生成分组和返工单位。高风险段（多角色、重复道具、镜面、巨物、精确走位、关键接触）以及所有 15 秒以上段，生成首帧前必须写 `04_storyboard/segment-plan.md`，模板见 `templates/segment-plan.md`，完整规则见 [segment-directing](segment-directing.md)。

每段至少回答：

| 项目 | 要求 |
| --- | --- |
| `entry_state` / `exit_state` | 人物位置、朝向、伤势、服装、道具、谁知道什么、声音状态；必须是画面能检查的事实 |
| `macro_goal_id` | 本段推进的宏观目标；删掉本段，主线是否受损 |
| 节拍表 | 3–6 个带时间的节拍；10–12 秒段 2–3 个，20–30 秒段 4–6 个 |
| 事件负载 | 一个主道具系统、一个高风险物理链、一个主要情绪/笑点/揭示 |
| 空间锚点 | 入口、出口、中心、固定装置、危险边界、反射面、遮挡物、道具停放点、机位区 |
| 物理合同 | 起始状态、控制输入、世界/屏幕方向、阶段序列、终止状态 |
| MUST-HIT | 观众必须看见的 3–5 个事实；缺一个就失败 |

简单反应段可以只把这几项写进 `storyboard.json` 的 `notes`，不强制新建文件。长段不是“把更多事塞进一个请求”：需要长镜头时，单个 `shot_id` 写足时长与 `action_beats`，先用 `--shots` 对真实模型出小样；多个 `shot_id` 仍分别生成，`segment_id` 负责计划、连续性和返工边界。

这一段是**可执行闸门**，不只是写作要求。项目 `00_producer/project.json` 里的 `directing_gates` 记录默认配置，但正式生产始终强制：

```json
{
  "directing_gates": {
    "segment_contract": true,
    "continuity_plan": true
  }
}
```

- `segment_contract: true`：`prepare_video_tasks.mjs`、`toonflow_bridge.mjs`、`auto_film.mjs` 在建立视频台账/配置视频前，读取 `04_storyboard/segment-plan.md`。高风险段或累计 ≥15 秒的段必须存在 `## SEGxx` 块，且“入口状态 / 出口状态”已填；缺项直接退出码 2。所有镜头都有 `notes` 时只给警告。
- `continuity_plan: true`：同一组脚本复核 `04_storyboard/continuity-plan.json`：文件必须存在、带当前分镜摘要、`total_shots` 等于当前镜头数、`errors` 为空；否则退出码 2。
- 老项目也必须补齐段合同与衔接报告；缺失或把配置写成 `false` 都不能跳过。

### 段内节拍与生成边界

一个有效节拍是观众能感知的一次变化：行动、反应、信息、风险、关系、目标或空间状态。它不等于一句台词、一次切镜或一次生成请求。

- 10–12 秒对白段：通常 2–3 个节拍；
- 15–30 秒长段：通常 4–6 个节拍，内部可有 2–5 次有动机的切镜；
- 90 秒高密度短剧：可先按 18–24 个有效节拍规划，但不得退化成 4–5 秒碎片硬拼。

同一段要求换地点、多人轮流说话、多次道具交接、复杂接触和方向反转，属于事件过载。拆成“建立 → 峰值 → 后果”三段，每段终态成为下一段起点。生成时长不等于入片时长，`generated_duration`、`accepted_ranges`、`edit_duration` 分开记录。

逐镜写 `duration` 只解决“这一镜多长”，解决不了“整集是什么节奏”。`project.json` 的 `storyboard_rules` 是全剧统一口径，分镜必须服从它；改它等于重排镜头，不是随手调一个参数。

| 字段 | 取值 | 作用 |
| --- | --- | --- |
| `segment_mode` | `smart` / `fixed` / `range` | 剧情段怎么切：按场景与冲突切、固定秒数切、或在秒数范围内按场景断 |
| `segment_seconds` | 2–60 | `fixed` 的每段秒数；默认 10 |
| `segment_range` | `[下限, 上限]` | `range` 的允许区间；默认 `[8, 12]` |
| `shot_count` | `auto` / 1–500 | 全片（或单集）镜头数目标；写数字就按偏差校验，`auto` 交给节奏档推导 |
| `shot_seconds` | `auto` / 1–60 | 单镜时长目标；写数字时按 20% 容差检查每个镜头 |
| `shot_pace` | `very-fast` / `fast` / `standard` / `relaxed` / `slow` | 镜头节奏：1.5–3 / 2–4 / 3–6 / 5–9 / 8–15 秒 |
| `dialogue_density` | `dense` / `standard` / `restrained` / `custom` | 对白密度，决定单句字数、句间隔、语速与气口 |
| `dialogue` | `{gap,max_chars,cps,breath}` | 仅 `custom` 必填；全剧统一口径 |
| `performance_intensity` | 0–10 | 表演强度：内敛 → 夸张 |
| `camera_energy` | 0–10 | 运镜动感：静态 → 强烈 |
| `transition` | `smart` / `cut` / `fade-black` / `flash-white` | 全剧转场策略；`smart` = 默认硬切、场景跳转黑场、回忆闪白 |
| `transition_ms` | 0–2000 | 转场时长，默认 150ms |

三档对白密度的默认口径：

| 档位 | 句间隔 | 单句上限 | 语速 | 气口 |
| --- | --- | --- | --- | --- |
| `dense` 密集 | 约 3 秒一句 | 12 字 | 4.5 字/秒 | 0.3 秒 |
| `standard` 标准 | 约 5 秒一句 | 20 字 | 4.2 字/秒 | 0.5 秒 |
| `restrained` 克制 | 约 8 秒一句 | 28 字 | 4.0 字/秒 | 0.8 秒 |

`dense` 适合爽剧和对手戏；`restrained` 适合动作、氛围和留白。选了档位就按档位写，不要一边标 `dense` 一边写 30 字长句。

`shot_count` 与 `shot_seconds` 是生成前的定量目标，不是结果统计：

- 两个都写：`镜头数 × 单镜秒数` 对总时长偏差超过 ±25% 时，先改目标或补删内容，不要靠拉长单镜凑时长。
- 只写 `shot_count`：镜头数偏差 >25% 直接失败，否则只提示。
- 只写 `shot_seconds`：它直接取代 `shot_pace` 区间，每镜按目标 ±20% 判；与节奏档冲突时以显式秒数为准。
- 两个都 `auto`：完全按 `shot_pace` 推导，和以前一致。

写法建议：预告、广告、90 秒短剧这类时长死的项目写 `shot_count`；对话密集或动作密集、但总时长可浮动的项目写 `shot_seconds`。两个都锁死容易逼出注水镜头。

### 先估算，再写分镜

写分镜前用规则反推容量，不要写完再发现装不下：

```
每集镜头数 ≈ 单集秒数 ÷ 该节奏档的平均镜头长度
每集台词数 ≈ 单集秒数 ÷ 该密度档的句间隔
每段镜头数 ≈ 每段秒数 ÷ 平均镜头长度
```

例如 90 秒 / `standard` / `dense` / 10 秒一段：约 20–30 个镜头、约 30 句台词、约 9 段、每段约 2–3 镜。若写出来只有 12 个镜头，不是“节奏舒缓”，而是镜头装不满，先回改分镜。

### 生成前闸门

`plan_continuity.mjs` 会同时校验衔接声明与 `storyboard_rules`，输出 `04_storyboard/continuity-plan.json` 的 `storyboard_rules`、`segments` 与 `rules_stats`：

- 镜头数目标偏差超过 25% → 失败；`shot_seconds` 显式时每镜按 ±20% 判，超出一半或两倍即失败。
- `segment_id` 跳回已关闭的段、或跨集 → 失败。
- 镜头时长严重偏离节奏档（低于下限一半或高于上限两倍）→ 失败。
- 一集内超过 30% 的镜头偏离节奏档 → 失败。
- 单句台词超过密度档上限 20% 以上 → 失败；超上限但不到 20% → 提示。
- 按语速与气口估算的台词时长超过镜头时长 → 失败。
- 镜头 `duration` / `gen_duration` 超过 `production_profile` 的模型单次上限 → 失败；混排按该镜 `video_route` 取 FL2VA 或 Ref2VA 的上限。
- 路线 A 的 `action` 动作节拍超过 `motion_budget` 的规划上限、或 `tail-frame` 配了非 FL2VA 路线 → `plan_shot_prompts.mjs` 判硬冲突（`plan_continuity.mjs` 只管时长与衔接，不管节拍）。
- 剧情段长度超出 `fixed`/`range` 设定 → 提示，不阻断；段是剪辑单位，不是单镜硬约束。

新项目在立项时写入 `storyboard_rules`；历史项目也必须补齐该字段，不能用 `--no-rules` 跳过。渠道未确认时只能加 `--draft` 做草稿校验；定稿必须去掉。路线 B 没有视频模型，出现 `action-continuous` 或 `tail-frame` 直接失败。

### 写分镜时的落点

- `duration` 服从 `shot_pace`，不要靠拉长镜头凑时长。
- 一个镜头挂几句台词，先按 `dialogue_density` 算得下再写，不靠后期加速语速。
- 表演与运镜强度写进 `notes` 或分镜表备注，`toonflow_bridge.mjs` 会自动拼进首帧与视频提示词。
- 转场以 `transition` 为准；单镜 `transition` 只写 `cut`/`fade`，不要自创第三种。

## 跨集连续性

系列项目的连续性不只在镜头之间，还在集与集之间。每集结尾另做一张跨集交接单：

| 项目 | 本集结束时 | 下一集开始时 |
| --- | --- | --- |
| 时间/地点 |  |  |
| 人物位置/伤势/服装 |  |  |
| 证据在谁手里、什么状态 |  |  |
| 谁知道什么（`fact_id`） |  |  |
| 未兑现的承诺/卡点 |  |  |

每集首镜使用 `open`，不写 `link.from`。跨集呼应通过资产母版、人物状态与构图设计实现，生成任务不绑定上一集片段。

每集第一镜必须回答两件事：

1. 上一集断章承诺的事，本集前 15 秒怎么回答/推进？
2. 本集第一个新压力是什么？

没有回答，就不要写“上集回顾”字幕。观众要看的是后果，不是摘要。

## 镜头衔接声明

分镜写完后、生首帧之前，每镜必须有一个 `link` 对象。它回答的是“这两镜凭什么能放在一起”，不是“画面上有什么”。

```json
"link": {
  "mode": "action-continuous",
  "from": "S004",
  "anchor": "tail-frame",
  "reason": "同一空间，手从推牌延续到数钱"
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `mode` | 是 | `open` / `action-continuous` / `image-relay` / `video-continuation` / `action-gap` / `match-cut` / `hard-cut` |
| `from` | 除首镜外 | 上一镜 `shot_id`，必须与分镜顺序一致 |
| `anchor` | 否 | `tail-frame` / `new-composition` / `none`，默认非首镜为 `new-composition` |
| `reason` | 是 | 为什么这样接 |
| `gap` | `action-gap` 必填 | 两镜之间缺哪个动作 |
| `match_on` | `match-cut` 必填 | 靠构图 / 运动方向 / 颜色 / 形状匹配 |
| `reference_source` | 否 | `previous-output` 强制沿用上一镜；`master` / `reanchor` 强制重新锚定；不写时按场景与剪辑方式自动判断 |

`segment_link_mode=mixed` 时，再在镜头顶层写 `video_route`：

| `video_route` | 本镜控制目标 | 允许的衔接 |
| --- | --- | --- |
| `fl2va` | 强首帧：上一镜可用段末帧或本镜计划首帧 | `action-continuous` 只能配 `anchor=tail-frame`；其余可用 `new-composition` |
| `ref2va` | 本镜计划首帧、单图接力或视频参考 | 两种显式接力配 `new-composition`，不能配 `tail-frame` 或 `action-continuous` |

同一镜头只能有一种控制目标。跨场景、硬切或匹配剪辑默认不沿上一镜视频；连续沿用上一镜输出默认不超过 2 镜，硬上限 3 镜，超限前要在分镜写 `link.reference_source: "master"` 重新开链。

七种衔接模式按下表选用。

| mode | 用在什么时候 | 允许的 anchor | 生成策略 |
| --- | --- | --- | --- |
| `open` | 每集第一镜 | `new-composition` / `none` | 独立生成 |
| `action-continuous` | 同场景、同角色、动作真的延续 | 只能 `tail-frame` | 上一镜尾帧作为本镜首帧 |
| `image-relay` | Ref2VA 只用一张图承接动作 | `new-composition` | 同集同场景紧邻上一镜的可用段末帧作为唯一图片参考，不截视频 |
| `video-continuation` | Ref2VA 从视频结尾延续动作 | `new-composition` | 同集同场景紧邻上一镜的尾段作为 `continuation`，必须支持 `videoReference` |
| `action-gap` | 动作缺了中间一段 | `tail-frame` / `new-composition` | 先补缺口动作，再决定是否插过渡镜 |
| `match-cut` | 换景但靠构图/运动/颜色/形状咬合 | 只能 `new-composition` | 独立生成，靠剪辑点对齐 |
| `hard-cut` | 时间、地点、视角跳跃 | `none` / `new-composition` | 独立生成，不做首尾帧接力 |

根据剪辑意图和已确认的模型能力选择衔接。全景切特写、换场景、时间省略优先考虑 `hard-cut` 或 `match-cut`。单图接力时把上一镜的 `end_state` 转成下一镜可核对的起始状态。例如 S001 结束时右手刚触到门把，S002 可这样写。

```json
{
  "shot_id": "S002",
  "scene_id": "L01",
  "link": { "mode": "image-relay", "from": "S001", "anchor": "new-composition", "reason": "沿用右手接触门把的姿态" },
  "start_state": "人物面朝画面右侧，右手刚触到门把，视线落在锁孔，左侧窗光不变。",
  "action": "右手顺势下压门把，身体前倾，不重复伸手。",
  "end_state": "门开一条缝，右手仍握住门把。"
}
```

示例用于 `segment_link_mode=ref2va`。混排时另加 `video_route: "ref2va"`。若需要重新锚定，改为普通剪辑模式并写 `reference_source=master`，不要在显式接力上同时要求重锚。

FL2VA 的 `tail-frame` 和 Ref2VA 的 `image-relay` 都从上一镜可用段抽取 `05_assets/frames/<上一镜ID>_tail.png`。前者绑定强首帧，后者作为构图及状态参考。`mixed` 逐镜按 `video_route` 选择模型。`parallel` 所有镜头独立生成，只允许 `new-composition` / `none`，禁止跨镜接力。混排项目不能用 `--no-tail-frame` 临时降级为并行。

尾帧接力要求模型能强绑首帧（`endFrameOptional` / `singleImage`，或配第二张结束帧时的 `startEndRequired`）。`startFrameOptional` 只有一张图时，Toonflow 会把它当**尾帧**，不能用于单首帧；这类模型只在“首帧 + 结束帧”两张图时可用。模型只有混合参考时，`toonflow_bridge.mjs` 会阻断尾帧接力，不拿参考图冒充首帧。

校验命令：

```powershell
# 先查故事骨架：回合、卡点、证据、知情边界、长低谷
node .codex/skills/ai-film-studio-canvas/scripts/plan_structure.mjs --project "outputs/项目" --require

# 再查镜头衔接：每两镜怎么接
node .codex/skills/ai-film-studio-canvas/scripts/plan_continuity.mjs --project "outputs/项目"
```

`plan_structure.mjs` 退出码 0 后才写分镜；它检查的是回合和证据层，不替代 `plan_continuity.mjs`。`plan_continuity.mjs` 退出码 0 / 2，报告写在 `04_storyboard/continuity-plan.json`，包含每镜的 `tail_frame_ok` 标记，供后续视频生成读取。

脚本只做结构校验：场景是否一致、角色集合是否一致、`from` 是否等于上一镜、`gap` / `match_on` 是否填了。**它不判断 `end_state` 和 `start_state` 的语义是否真的接得上**——那需要读剧本和看画面，交给导演岗位和人工复核。不要指望关键词匹配能替代这个判断。

历史项目也必须补齐 `link`；不再提供 `--allow-unplanned` 跳过入口。

## 中段锚点

`start_state` / `end_state` 只界定了头尾，长镜头的中段仍是空白。`mid_state` 用一句话写清“动作进行到一半时，画面应该是什么样”，同时喂给视频提示词和人眼验收。

```json
"start_state": "陈重左手把手机贴在耳边，右手捏着一张麻将牌悬在桌面",
"action": "他一边应电话，一边把牌扔出去",
"mid_state": "电话还在耳边，右手捏着牌抬到桌面边缘",
"end_state": "牌停在桌面，手机仍贴在耳边，他的表情没有变化"
```

写法三条：

1. 写可观察的物理状态（位置、朝向、手里拿着什么），不写情绪形容词。
2. 中段必须是起点到终点的中间态，不能是另一个动作。
3. 一个镜头只写一个中段锚点；需要两个，说明该拆镜。

`plan_continuity.mjs` 对 ≥8 秒且没有 `mid_state` 的镜头给提示，不判失败——它是建议项，不是硬闸门。

## 镜头长度参考

| 内容 | 建议时长 |
| --- | --- |
| 情绪特写/反应 | 1.5–3s |
| 普通对白镜 | 2.5–5s |
| 动作镜头 | 2–4s |
| 建立空间 | 3–6s |
| 证据/文字阅读 | 2.5–5s（按实际阅读时间） |
| 片尾落点 | 3–6s |

90 秒片通常 18–28 镜；低于 15 镜容易拖，高于 35 镜容易碎。

## 对话场景

- 先定主镜头（双人中景/过肩），再补单人近景与听者反应。
- 说话者不一定每次都给正面；听者反应往往更有信息。
- 画外音（OS）可以继续覆盖切走的画面，但要保证空间关系清楚。
- 正面说话镜头必须标口型需求；没有口型能力时改用画外音+反应。
- 对话中插入手部/道具/屏幕细节，可以替代重复正反打。

## 动作场景

- 拆成“意图—动作—结果—反应”四段。
- 动作方向保持一致；从画左到画右，不要无故反向。
- 需要身体接触时，用近景、遮挡、切出、声音暗示，避免生成穿模。
- 关键动作可以只给结果（杯子已碎、门已关），中间过程用声音/反应补足。

## 竖屏构图

- 主体居中偏上，眼睛在画面上 1/3 附近。
- 下方 20% 留给字幕，避免关键信息。
- 两人对话可用上下分层或前后景，不要硬塞左右宽构图。
- 手部/道具特写比大远景更适合竖屏信息传递。

## 分镜 JSON

```json
{
  "title": "片名",
  "width": 1080,
  "height": 1920,
  "fps": 30,
  "shots": [
    {
      "shot_id": "S001",
      "beat_id": "B01",
      "episode_id": 1,
      "round_id": "R01",
      "scene_id": "LOC01",
      "characters": ["C01"],
      "story_goal": "让观众看见程野的左手虎口没有疤",
      "shot_size": "中近景",
      "camera": "平视，50mm",
      "start_state": "陈重坐在牌桌前，右手压在扣着的手机上",
      "action": "把手机翻面扣下",
      "mid_state": "手机已经翻到一半，指尖还搭在屏幕边缘",
      "camera_move": "固定",
      "end_state": "手机屏幕朝下，手指仍压在机背上",
      "link": {
        "mode": "open",
        "anchor": "new-composition",
        "reason": "全片第一镜，直接建立人物与牌桌"
      },
      "duration": 4.0,
      "gen_duration": 5,
      "dialogue_ids": ["L001"],
      "evidence_id": "E01",
      "reveal_to": ["audience", "protagonist"],
      "audio_mode": "replace",
      "transition": "cut",
      "subtitle": "这杯酒，算我敬你的。",
      "status": "ready"
    }
  ]
}
```

第二镜起必须写 `link.from`，指向上一个 `shot_id`。完整示例：

```json
{
  "shot_id": "S002",
  "episode_id": 1,
  "round_id": "R01",
  "scene_id": "LOC01",
  "characters": ["C01"],
  "story_goal": "把视线从手引到门口，制造下一拍的压力",
  "start_state": "手机屏幕朝下，他的手还压在机背上",
  "action": "把手收回，抬眼看门口",
  "camera_move": "轻推",
  "end_state": "视线落在门口方向",
  "link": {
    "mode": "action-continuous",
    "from": "S001",
    "anchor": "tail-frame",
    "reason": "同一空间，手部动作延续后自然抬眼"
  },
  "duration": 3.0,
  "audio_mode": "mute",
  "transition": "cut",
  "status": "ready"
}
```

## 分镜审查

逐镜检查：

- 这一镜推进 `story_goal` 的哪一项？删掉会损失什么？
- `round_id` 是否真实属于本集？这一镜是不是只在重复观众已知的信息？
- 亮证据的镜头是否写了 `evidence_id`，且该证据在前面露过脸？
- 让人物知道新事实的镜头是否写了 `reveal_to`，并与知情边界表一致？
- 首帧是否适合作为动作起点？
- 一个普通观众能否在 1 秒内知道“谁、在哪、在看什么”？
- 动作是否超过模型能力？
- 上一镜结束与这一镜开始是否接得上（位置、视线、道具、光）？
- `link.mode` 是否真的符合内容：动作延续才用 `action-continuous`，换时空就该写 `hard-cut`？
- 跑过 `plan_continuity.mjs` 且退出码为 0？
- 这一镜删掉会损失什么？没有损失就删。
- 字幕是否超过 2 行/16 字？
- 对白时长是否超过镜头时长？

## 画风归属

分镜不重复写画风。所有镜头继承 `03_direction/visual-bible.json` 的 `style.style_ref`；首帧与视频提示词由 `toonflow_bridge.mjs` 自动拼接。分镜只负责：景别、机位、`start_state`、`action`、`camera_move`、`end_state`、角色/场景/道具 ID。某镜需要额外风格偏移时，用 `toonflow_bridge.mjs --style-note "..."` 做单次补充，不改 `style_ref`。

## 多句台词

一个镜头只自动挂载一句台词时，用 `line_id`：

```json
{ "shot_id": "S001", "line_id": "L001", "voice_at": 0.6 }
```

单句台词会从 `script.json` 的 `text` 自动生成字幕，起点为 `voice_at + 0.1s`，终点不超出本镜；此时不需要再写 `subtitle`。写了 `subtitle` 则手写值优先，用于旁白与台词不一致、或需要缩短字数的情形。

一个镜头内连续说多句、且不需要拆镜时，用 `dialogue_ids`。脚本会按音频实际时长顺序排入，并从 `script.json` 的 `text` 自动生成逐句字幕：

```json
{ "shot_id": "S001", "dialogue_ids": ["L001", "L002"], "voice_at": 0.6 }
```

此时不要再写 `subtitle`，否则会与逐句字幕重复。多句合计超过镜头时长时，优先拆镜；不要硬压语速或让第二句压到下一镜。

## 通过条件

- [ ] 总时长与目标时长误差 ≤ 5%
- [ ] 每镜只有一个主要动作、一种主要运镜
- [ ] 系列项目每镜都有 `episode_id`、`round_id`、`story_goal`
- [ ] 每集分镜时长合计与 `structure.json` 的 `episode_duration` 相差不超过 10%（超过 30% 直接判冲突）
- [ ] 亮证据的镜头都有 `evidence_id`，且证据先于使用出现
- [ ] 让人物知道新事实的镜头都有 `reveal_to`，且不违反知情边界
- [ ] 每场有主镜头+反应+细节
- [ ] 相邻镜头角度差 ≥ 30°，不无理由越轴
- [ ] 所有对白都能在镜头时长内读完
- [ ] 所有高难镜头都有低成本替代方案
- [ ] 首帧状态具体到姿态、位置、道具、光向

## 常见错误

- 用“两人激烈争吵”当一个镜头。
- 分镜只写“她调查线索”，没有具体证据和 `evidence_id`。
- 角色在第 3 集就知道的事，第 8 集还拍成“第一次发现”。
- 先写 60 个镜头再发现总时长 3 分钟。
- 每个镜头都推拉摇移，剪辑没有呼吸。
- 首帧画的是动作结束后，视频却要求“开始动作”。
