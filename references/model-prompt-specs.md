# 模型提示词规范目录

同一个分镜写给不同模型，提示词结构、参考标签、长度和负面词写法并不相同。
`references/model-prompt-specs.json` 用来保存**按完整 `provider/modelId` 精确匹配**的
提示词规范；`scripts/lib/model-prompt-specs.mjs` 负责解析、校验和闸门。

## 解析顺序

1. 模型清单自带的 `prompt_profile`：最高优先级，视为模型声明。
2. 规范目录中的精确 `provider/modelId` 条目。
3. 能力推导模板：只按真实输入能力选择首帧构图式、强首尾帧时间线式或参考槽位式。

不会按模型名称或厂商名猜测私有规则。`MiniMax`、`Seedance`、`Wan` 等名字本身
不能证明厂商要求某种提示词格式。

对象式 `prompt_profile` 同时支持 `routes` 和 `route_styles`。解析时先按当前
线路应用 `route_styles.<线路>`，再检查该线路是否在 `routes` 内；只写了
`route_styles` 时，键名即声明覆盖的线路。未声明支持的线路按
`route-mismatch` 阻断，不能回退到顶层 renderer 或通用模板。

外部生成源的探测记录受命令行字段限制，`prompt_profile` 也可以写成字符串：
规范目录的完整 `provider/modelId`、规范 `id`，或已实现的渲染器名
（`minimax-h3-fl2va` / `minimax-h3-ref2va` / `seedance2`）。写成其他字符串会在
渠道预检中按 `prompt-spec-invalid-declared` 阻断，不会被静默当成空对象。

## 模型 → 线路 → 渲染器

先按完整 `provider/modelId` 命中模型规范，再按这一镜的路线（`fl2va` / `ref2va`）
取该路线的覆盖项。渲染器挂在路线上，不挂在模型名上：同一个模型的两条路线可以
使用完全不同的结构与渲染器。

选型时也按这个顺序：先让用户选视频模型，再读该模型规范里真实覆盖的路线，只把
这些路线列为“可选”；线路确定后才进入分镜和提示词渲染。模型规范没有覆盖的路线
不能靠通用模板兜底，因为那等于用错模型的提示词结构。

| 模型规范 | 路线 | 渲染器 | 输出结构 |
| --- | --- | --- | --- |
| MiniMax H3 | FL2VA | `minimax-h3-fl2va` | 帧对齐指令 + 三字段 |
| MiniMax H3 | Ref2VA | `minimax-h3-ref2va` | 官方六段 |
| Seedance 2.0 / 2.5 | Ref2VA | `seedance2` | 导演轨 + `@图片/@视频/@音频` |
| 其他模型 | 任意 | 通用模板 | 能力推导 |

新增模型时先确认“这个模型的这条路线”用什么结构，再写 `route_styles.<路线>.renderer`；
不允许因为模型同名就把两条路线塞进同一个模板。

## 新增模型家族的实时识别

`plan_channels.mjs` 每次刷新模型清单都会重新判定，不依赖上一次缓存：

- `confirmed`：完整 `provider/modelId` 精确命中规范，或模型自带
  `prompt_profile` 的渲染器是已登记的专用实现（如 `minimax-h3-*`、`seedance2`）。
- `candidate`：`providerId`、`modelId`、显示名、family 或 `prompt_profile.id`
  出现 `minimax` / `hailuo` / `海螺`、独立单词 `h3`、`seedance`、
  `wan-数字` / `通义万相` / `wanx` 等名称信号，但规范未登记。
- `none`：没有命中，只是普通模型。

候选不会直接当成厂商已验证规范，但也不一律退回通用模板。解析顺序是：

1. 模型自带的 `prompt_profile`（只接受已登记的专用渲染器）；
2. 完整 `provider/modelId` 精确命中；
3. **同品牌、同媒体、同线路继承**：该线路已有登记条目和专用渲染器时，
   新型号继承其结构，标记 `family-inferred` + `provisional`；
4. 以上都没有，才使用能力推导模板（`capability-derived`）。

继承只允许发生在同品牌、同媒体、同线路之间；不同品牌、不同媒体、不同线路
不能互相套用。`verified` 策略下 `family-inferred` 仍视为阻断项，只有补充
精确条目并核验后才能升级。

候选仍建议人工确认一次，确认内容不是只看“名字像不像”，而是三件事：

1. 真实型号是什么（不要混用同品牌旧型号的写法）；
2. 支持 `fl2va`、`ref2va` 中的哪条或哪几条；
3. 该线路的参考上限、长度上限和渲染器。

用户确认后由 Agent 写入精确规范；用户否认时不要登记，也不要使用继承结构。
精确命中规范或模型自带专用渲染器时，视为厂商/目录已声明，不需要每次重复确认。

当前已实现的专用渲染器：MiniMax H3 的 `minimax-h3-fl2va`、`minimax-h3-ref2va`，
Seedance 2.0/2.5 的 `seedance2`。Wan 系列尚未实现 `wan-*` 渲染器，因此
Wan 新型号暂时仍走能力推导；补充官方结构后再登记路线。

## 已登记线路但缺少渲染器

视频规范只登记了 `routes`、没有该线路的 `renderer` 时，不能当作“已覆盖”。
渠道预检会写入 `prompt-spec-renderer-missing`，并停在 `partial`：

- 模型表显示“需确认（通用模板）”，不显示“可选”；
- 用户必须用 `--accept-provisional-specs "<依据>" --from-user` 明确接受通用模板；
- `verified` 策略下该问题直接阻断；
- 补上 `route_styles.<线路>.renderer` 后，闸门自动解除。

图片 `frame` 规范不受此闸门影响：图片本来就用通用帧模板，不要求专用渲染器。

外部生成源从网页端确认到 MiniMax H3 时，可在探测记录里显式声明路线渲染器：

```powershell
node scripts/cu_model_probe.mjs --project "<项目>" --record --media video `
  --label "<网页显示名>" --provider-id "<供应商ID>" --model-id "<模型ID>" `
  --mode "imageReference:9" --limit-image 9 `
  --prompt-profile minimax-h3-ref2va `
  --evidence "08_records/cu-model-probe/evidence/video-models.png"
```

这里的 `--prompt-profile` 必须和用户确认的真实路线一致；FL2VA 用
`minimax-h3-fl2va`，Ref2VA 用 `minimax-h3-ref2va`。

```powershell
node scripts/prompt_specs.mjs --detect --project "<项目>"
node scripts/prompt_specs.mjs --detect --project "<项目>" --strict
```

`--detect` 读取最近一次 `00_producer/channel-plan.json`；`--strict` 在存在
未登记候选时退出 2，适合放进发片前检查。

## 条目结构

```json
{
  "version": 1,
  "updated_at": "2026-12-04",
  "policy": "compatible",
  "specs": {
    "provider/modelId": {
      "id": "vendor-model-route-v1",
      "style": "shot-timeline",
      "media": "video",
      "routes": ["fl2va", "ref2va"],
      "route_styles": {
        "ref2va": {
          "style": "reference-slots",
          "renderer": "seedance2",
          "max_chars": 2000,
          "reference_limits": { "image": 9 },
          "reference_labels": { "image": "@图片", "video": "@视频", "audio": "@音频" }
        }
      },
      "language": "zh",
      "max_chars": 7000,
      "section_order": ["references", "start_frame", "action", "end_frame"],
      "reference_labels": { "image": "Picture", "video": "Video", "audio": "Audio" },
      "negative_mode": "inline",
      "instructions": ["厂商特有的提示词硬规则"],
      "basis": "official-doc",
      "status": "verified",
      "source": {
        "type": "official-doc",
        "url": "https://vendor.example/docs/prompt",
        "checked_at": "2026-12-04"
      }
    }
  }
}
```

字段约束：

- `style`：`frame-composition`（图片单帧）、`shot-timeline`（FL2VA 首尾帧时间线）、
  `reference-slots`（Ref2VA 参考槽位）。
- `media`：`image` 或 `video`；图片只能覆盖 `frame`，视频只能覆盖 `fl2va` / `ref2va`。
- `routes`：该条目覆盖的路线。一个模型同时支持 FL2VA 和 Ref2VA 时，用
  `route_styles` 为某条路线覆盖模板，而不是复制成两个模糊 key。
- `language`：`zh` / `en` / `mixed`，表示模型原生提示词的主语言。适配器不自动翻译正文；
  项目 `channels.prompt_language` 另行决定交付语言（`auto / mixed / zh / en / bilingual`）。
  `en` / `bilingual` 要求分镜提供 `prompt_i18n.en`：MiniMax H3 用结构化字段，Seedance
  与通用模板用整段 `prompt`。节点只提交模型主语言，另一版写入 `prompt_reference`；
  Computer Use 计划会同时带出 `prompt` 与 `prompt_reference`，缺少对照版直接阻断。
- `max_chars`：可选。适配器按 Unicode 码点计数，超限直接退出 2，不静默截断。
- `renderer`：可选。已实现 `seedance2`、`minimax-h3-fl2va`、`minimax-h3-ref2va`。
  声明了渲染器就必须由对应实现生成；通用模板会丢失该模型的字段、标签和素材职责，
  因此 `adaptShotPrompt` 会直接阻断，而不是静默降级。
- `reference_limits`：可选。按 `image/video/audio` 声明该规范额外要求的单类型上限；实际生效值取“模型能力声明”和“规范上限”的较小值。
- `total_reference_limit`：可选。限制图片、视频、音频混合总数；只用于确有厂商总上限的模型。
- `negative_mode`：`inline` / `separate` / `unsupported`。当前画布节点只有一个
  prompt 字段，`separate` 会在生成前阻断，要求换模型或补独立 negative 通道。
- `basis`：`official-doc` / `model-declared` / `observed-sample` / `capability-derived`。
- `status`：`verified` / `provisional` / `deprecated`。
- `source`：必填。`verified` 不能以 `capability-derived` 或只有 `skill-default` 为来源；
  `official-doc` 必须写 `url`，且必须写 `checked_at`。

## 策略

规范目录的 `policy` 可被项目 `00_producer/project.json` 的 `prompt_spec_policy` 覆盖。

- `compatible`（默认）：缺规范时回退能力推导模板，但必须在渠道阶段由用户显式接受：
  `plan_channels.mjs` 把未覆盖/仅 `provisional` 的模型写进
  `channels.prompt_spec_gaps`，渠道停在 `partial`；用户确认后加
  `--accept-provisional-specs "<依据>" --from-user` 重跑，才写
  `channels.prompt_spec_ack` 并升到 `confirmed`。换模型后摘要变化，旧接受记录自动失效。
  `deprecated` 始终阻断。
- `verified`：缺规范、`provisional` 都阻断；只允许 `verified`。
- 路线/媒体不匹配在任何策略下都阻断：模型声明只覆盖 `ref2va` 时不能拿它做
  `fl2va`，反之亦然。这不是“缺规范”，不能回退能力推导。分镜审计、任务台账和
  画布桥接会各自再验一次 `route_supported`，避免旧项目绕过选型闸门。

`plan_channels.mjs`、`plan_shot_prompts.mjs`、`prepare_video_tasks.mjs` 和
`toonflow_bridge.mjs` 都支持 `--strict-prompt-specs`，对本次运行强制 `verified`。

## 命令

```powershell
node scripts/prompt_specs.mjs --list
node scripts/prompt_specs.mjs --show "toonflow/Seedance 2.5"
node scripts/prompt_specs.mjs --validate
node scripts/prompt_specs.mjs --validate --strict
node scripts/prompt_specs.mjs --check --project "<项目>"
node scripts/prompt_specs.mjs --check --project "<项目>" --strict
node scripts/plan_channels.mjs --project "<项目>" --route A --from-user `
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>" `
  --accept-provisional-specs "<用户接受能力推导写法的依据>"
```

`--validate --strict` 只用于发布前把关：它要求目录里每个条目都是 `verified`。
日常制作使用默认 `compatible` 或项目自己的策略。

## 当前条目说明

仓库内置条目均标记为 `provisional` + `capability-derived`，来源为 `skill-default`。
它们只表达“按模型真实输入能力应该怎么写”，**不是厂商文档核验过的私有规范**。
拿到官方文档、模型声明或可复现样例后，再补 `source` 并把状态升级为 `verified`；
没有证据时不要改状态。

规范 ID 或内容摘要变化会改变渠道合同与片段指纹，旧分镜封印、旧视频任务和旧片段
会自动失效，必须重新审计、封印和配置。

`toonflow/Seedance 2.0`、`toonflow/Seedance 2.5` 和
`compshare/doubao-seedance-2-0-260128` 的 Ref2VA 条目使用
`renderer: "seedance2"`：单组图片参考最多 9 张，纯净提示词 1900 字安全线、
2000 字硬上限，单段 4–15 秒，素材标签为 `@图片N/@视频N/@音频N`。
渲染顺序固定为：视频延长启动句（仅延长任务，必须在最前）→ 特别注意 →
素材锚定 → 参考/连续性声明（按需）→ 风格锁定（仅硬风格要求）→ 场景锚定 →
镜头轨 → 声音轨 → 硬锁 → 段末状态。首帧图只锁第 0 秒；调度图只锁点位、
移动路线、摄影机安全区和内外侧；场景角度图只锁拍摄方向、空间透视和固定光源；
道具图与首帧/场景角度同段出现时写道具单实例锁。

Seedance 的 FL2VA 条目使用 `renderer: "seedance2-fl2va"`：只接受首帧+尾帧
两张图片，`reference_limits.image = 2`，不接收 `@视频/@音频` 多模态参考。
提示词结构固定为首尾帧对齐 → 素材锚定 → 场景锚定 → 镜头轨 → 声音轨 →
硬锁 → 段末状态；硬锁包含“不得互换首尾帧、不得从尾帧倒放、动作不能提前
到达尾帧”。需要视频延续或多模态参考时改用 Ref2VA，不能把 Ref2VA 的
`@图片N/@视频N/@音频N` 结构套到 FL2VA。

MiniMax H3 条目按路线拆成两个渲染器：

- `minimax-h3-fl2va`：首行是帧对齐指令（`<Picture 1>` 对齐 0.00 秒，
  `<Picture 2>` 对齐结束秒），正文固定为
  `integrated_multimodal_description` / `overall_soundscape` /
  `non_diegetic_music` 三个字段；默认单一连续镜头，FL2VA 只接两张帧图。
- `minimax-h3-ref2va`：固定六段
  `subject_definitions` / `summary` / `retention_analysis` /
  `detailed_description` / `overall_soundscape` / `non_diegetic_music`；
  人物、场景、道具用 `<Subject N>`，只有真正充当首帧/尾帧的图像才单独用
  `<Picture N>`；`summary` 必须带 `[reference generation]` 等任务类型前缀，
  `retention_analysis` 使用 `fully_preserved` / `weak_reference` / `reference`
  等固定关系标记。

两者都保持字段名、参考标签和关系标记英文，描述正文可沿用分镜语言；单段 4–15 秒，
提示词上限 7000 字符。Multimodal 接入端声明图 ≤9、视频 ≤3、音频 ≤3、混合 ≤12；
只开图片的接入端只声明图片上限，视频/音频上限继续由模型能力收窄。
