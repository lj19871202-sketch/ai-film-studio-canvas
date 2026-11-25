# 阶段 5：视觉资产

## 目标

先固定“谁、在哪、拿什么”，再生成镜头首帧。资产不统一，后面每一条视频都会漂移。

## 生成顺序

资产必须是一个“锚点 → 派生”的链，不能四类图各自文生图：

1. **master 主视觉**：先给每个角色、每个场景、每个关键道具各生成一张单人/单景/单件主视觉。这是唯一允许“发明造型”的图。
2. **角色参考板/宫格派生**：角色参考板、道具四视图、场景宫格必须把 master 作为真实参考图输入；海报如生成也必须接 master，不允许纯文生图。
3. **场景单格**：宫格生成后按格序裁成 `L01_v01.png`、`L02_v01.png`…；首帧只接单格，不接整张宫格。
4. **逐镜首帧**：带角色 master + 道具 master + 场景单格，按分镜 `start_state` 生成。
5. **局部修正**：只改具体问题，另存新版本，保留原图与主参考。

没有 master 时，`gen_assets.mjs` 默认拒绝生成角色参考板/宫格（退出码 2），不再静默降级成“各画各的”。

## 参考职责与冻结帧

每张参考只控制一个维度，并在资产清单里写清 `controls` 与 `must_not_transfer`：

| 参考 | `controls` | `must_not_transfer` |
| --- | --- | --- |
| 角色参考板 | 脸、发型、肤色、体型、服装结构 | 分格排版、声纹条、背景、额外人物 |
| 道具四视图 | 几何、尺度、材质、连接件、状态、本体印刷内容 | 拼版布局、多个道具复制成多个实体、删除或改写本体文字 |
| 场景宫格/单格 | 布局、固定装置、出入口、光向 | 格线、编号、俯视标注、无人空景构图 |
| 首帧/尾帧 | 这一刻的构图、姿态、遮挡、道具状态 | 上一段已失效的服装/伤势/时间状态 |

高风险剧情时刻可先做 2–4 个覆盖方案，只改变景别、机位、走位或遮挡，静音比较“因果是否最清楚、动作负载是否最低”。通过后再冻结首帧、尾帧或冲击状态帧。冻结帧出现身份、服装、道具或空间错误时先修帧，禁止把错误送进视频再期待模型修好。

### 角色参考图版式（项目级，开工后可改）

`project.json` 的 `character_board` 决定全剧角色参考板用哪种版式。转换成本不同，不能所有项目都套同一张四视图：

| `character_board` | 版式 | 最适合 | 代价 |
| --- | --- | --- | --- |
| `headshot` | 定妆照 16:9：单人正面半身，五官最清晰 | 角色多、以对话为主、预算紧 | 只能锁脸和领口，体型与全身服装信息少 |
| `three-view` | 三视图设定板 16:9：正/侧/背全身 | 打戏、全身镜头多 | 没有脸部特写，五官细节靠全身格辨认 |
| `four-panel` | 四格资产板 16:9：面部特写 + 正/侧/背全身，底部可带抽象声纹条 | 长剧、多集复用、换脸风险高 | 出图最慢、最贵，且必须防排版泄漏 |

默认 `four-panel`。它的关键不是“多画两张”，而是**脸只在第 1 格出现一次**：三格全身主动弱化面部，跨集换脸概率最低。

首帧取用角色参考时必须按版式说明，而不是整张照搬：

- `four-panel`：面部以特写格为准，服装与体型以全身格为准，**不要复制排版、分格、声纹条和背景**。
- `three-view`：脸、发型与服装取三格共同信息，体型以全身格为准，不复制分格与背景。
- `headshot`：只取脸、发型、肤色与领口服装，不复制姿势与背景。

这条说明已写进 `frame-references.mjs`，首帧提示词会自动带上；不要删成一句泛泛的“参考角色图”。

切换版式：

```powershell
# 新建时指定
node <skill>/scripts/new_project.mjs --dir "outputs/项目" --brief '{"character_board":"three-view"}'

# 已有项目临时覆盖（会写进 asset-tasks.json，不自动改 project.json）
node <skill>/scripts/gen_assets.mjs --project "outputs/项目" --type character --character-board headshot --list
```

改版式后旧 `_sheet_v01.png` 不会自动失效。要重做必须加 `--force`，并重新跑 `audit_references.mjs`，确认首帧不再接旧版式。

### 默认四类定样图（海报可选）

`gen_assets.mjs` 从 `visual-bible.json` 读取角色、场景、道具与 `style_ref`，按 127 风格库的固定版式拼提示词。默认先要求 master 存在，再生成角色参考板、道具四视图、场景多宫格；主视觉海报需显式加 `--type poster`。

场景宫格不写死版式，也不写死单张参考数：不传 `--grid` 时按当前场景数与 `--max-refs` 自动分组，每组选最小可容纳版式（≤4→`2x2`，≤6→`3x2`，≤9→`3x3`）。当前实测 Agnes 单张最多 6 张参考，因此 8 个场景会分成 `3x2`（6 格）和 `2x2`（2 格）两张宫格，最后仍裁出 8 张单格；换模型按真实能力调整 `--max-refs`。显式版式容量不足或参考数超过 `--max-refs` 时直接拒绝。

生成式宫格仍可能不遵守行列或场景顺序：实测出现过 `3x2` 被画成三行、`2x2` 中 `L06/L07` 对调。对参考一致性要求高时，不要依赖模型排版，直接用已验收的场景 master 做确定性拼版：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/compose_scene_grid.mjs --project "outputs/20261111-片名"
```

该脚本按 `visual-bible.json` 顺序把 `L01_master_v01.png` 等 master 拼成两张 `2x2` 参考板，裁出 `L01_v01.png` 等单格，并写回 `asset-manifest.json`；不调用 Toonflow、不产生费用、顺序固定。若仍用生成式宫格，生成后必须逐格核对，不能只看“生成成功”。

```powershell
# 1. 渠道预检：列出真实可用图片/视频模型，由人选定（不生成、不计费）
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "<项目>"
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "<项目>" `
  --route B --image-model "<供应商>/<图片模型>"

# 2. 先生成 master 主视觉（角色/场景/道具）
#    用户给了参考图就传进去；没给要显式声明，否则脚本拒绝生成
node .codex/skills/ai-film-studio-canvas/scripts/gen_assets.mjs --project "<项目>" `
  --type master --reference "C01=<人物照片>" --allow-paid --budget-note "master 定样"

node .codex/skills/ai-film-studio-canvas/scripts/gen_assets.mjs --project "<项目>" `
  --type master --no-user-reference --allow-paid --budget-note "master 定样"

# 3. 再生成角色参考板、道具四视图与宫格（自动接 master 参考）
node .codex/skills/ai-film-studio-canvas/scripts/gen_assets.mjs --project "<项目>" `
  --type character,prop,sceneGrid `
  --allow-paid --budget-note "角色参考板/宫格 N 张"
```

渠道确认后 `gen_assets.mjs` 可省略 `--image-model`，自动复用 `channels.image_model`；显式传参仍优先。

参考图分两种，不能混：用户参考图（外部照片/产品图/场景照）是**输入锚点**，用于 master 定样；master 生成后派生的角色参考板、道具四视图、场景宫格是**内部派生**，只接 master。`--reference` 支持 `路径` 或 `C01=路径`（只作用于该资产），多张用逗号分隔；立项时答过 `reference_status=provided` 会自动带进来，不用重复传。没答过又没传 `--reference` / `--no-user-reference`，脚本以退出码 2 停下——这是故意的，避免模型自己发明造型。

没有 ID 前缀的参考图是**全局作用域**，会被接到每一个角色、场景和道具上。人物照片、产品照这类身份锚点必须写成 `C01=<路径>` / `P01=<路径>`；项目里同时有多个资产却只给了全局参考时，脚本直接退出，确认只是风格参考再显式加 `--allow-global-reference`，防止把主角脸串到妈妈、怪兽和场景上。

资产生成失败时进程以退出码 3 结束，失败项保留在 `05_assets/asset-tasks.json` 的 `status` 字段。不要只看终端“生成完成”就进入首帧阶段；先处理失败项，或明确改用其他模型/参考方案重跑。

先 `--list` 只看清单与提示词，或 `--dry-run` 只配置节点不发起生成。`--allow-unanchored` 才会在缺 master 时继续，并在任务清单标 `unanchored`。

首帧提示词与节点必须使用项目已确认的比例和平台安全区。图片尺寸档位随所选分辨率默认取 `720P→1K`、`1080P/2K→2K`；模型不支持所选比例时在选择阶段阻断，不能静默换成其他画幅。下表的资产板比例只约束参考资产，不会覆盖成片规格。

| `--type` | 产物 | 画幅 | 备注 |
| --- | --- | --- | --- |
| `master` | `05_assets/{characters,locations,props}/<ID>_master_v01.png` | 角色/场景 16:9，道具 1:1 | 唯一造型锚点，角色参考板/宫格都从它派生 |
| `character` | `05_assets/characters/<ID>_sheet_v01.png` | 16:9 | 按 `character_board` 出四格资产板 / 三视图 / 定妆照 |
| `prop` | `05_assets/props/<ID>_sheet_v01.png` | 1:1 | 正/侧/后/俯 2×2 |
| `sceneGrid` | `05_assets/locations/scene-grid_<格数>_v01.png` | 2x2→1:1，3x2→16:9，3x3→1:1 | 全部无人空景；按场景数自动选格；生成后自动裁 `L01_v01.png` 等单格 |
| `poster` | `05_assets/poster_v01.png` | 9:16 | 标题区留空，文字后期排 |

常用参数：`--ids C01,P01` 只做指定资产；`--character-board four-panel|three-view|headshot` 覆盖项目版式；`--grid 2x2|3x2|3x3` 指定宫格（容量不足会拒绝）；`--max-refs <N>` 限制单张宫格参考数，默认 6；`--force` 重生成已存在产物；`--max-assets <N>` 限制单次生成张数；`--keep-nodes` 生成后保留生成工位节点；`--no-reference` 不接 master 参考（仅兜底）。

台账逐张落盘：开始生成某张前写 `generating`，成功即写 `generated` 并更新 `asset-manifest.json`。任务被中断时，已完成的图不会在下次运行时被当成待生成；`asset-tasks.json` 的 `summary` 可直接核对 `generated/exists/generating/pending/failed` 数量。

角色参考板出现发型或造型漂移时，在 `visual-bible.json` 的角色条目中使用：

- `sheet_hair`：替换参考板里的发型事实，避免与 master 冲突；主视觉仍用原 `hair`。
- `sheet_notes`：追加参考板造型补充。
- `sheet_negative`：追加参考板负面词（如 `低马尾、扎发、马尾`）。

**单次上限默认 1 张**（取 `budget.max_assets_per_run`，未设则为 1）。超过上限的任务会明确顺延并列出 ID，不会静默批量。要批量必须显式写 `--max-assets <N>`。

产物写回 `asset-manifest.json`：统一用 `C01/L01/P01` 做 `id`，中文名放 `aliases`，同时写 `master`、`sheet`、`grid`、`poster`。逐项状态写 `05_assets/asset-tasks.json`，含 `reference_state: anchored|unanchored`。`--dry-run` 只在画布建节点、接 master 参考、写配置与提示词，不调用生成接口。

角色、场景、道具三类定样图不手写画风：先按阶段 3 锁定的 `style_ref`，用 `pick_style.mjs` 取对应类型的完整提示词（含固定版式），再把项目锁定项作为补充要求传入（`scene/poster` 进「画面要求」，`character/prop/sceneGrid` 进固定版式末尾的事实块）。例如：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/pick_style.mjs --show <风格ID> --type characterFourPanel --reference --prompt
node .codex/skills/ai-film-studio-canvas/scripts/pick_style.mjs --show <风格ID> --type prop --reference --prompt
node .codex/skills/ai-film-studio-canvas/scripts/pick_style.mjs --show <风格ID> --type sceneGrid --grid 3x2 --reference --prompt
```

三种角色参考板都固定 16:9、道具四视图固定 1:1、场景宫格支持 `2x2 / 3x2 / 3x3`；负面词自动带类型级约束（禁止环境、禁止人物、禁止版式文字）。注意道具不是“禁止一切文字”：证件、卡面、包装、铭牌上的印刷内容属于外形，必须保留；禁止的是说明性排版、尺寸标注和水印。场景首帧用 `--type scene`，不带 `--reference` 时是文生图版，带 `--reference` 时是原图转绘版。

### 用 Toonflow 生首帧

首帧同样要先选模型，不假定 agnes 或任何固定模型。立项后先跑 `plan_channels.mjs`；已确认 `channels.image_model` 时，下面第一步可省略。

脚本入口会先执行 Toonflow 四态自检：`port-closed`（端口未监听）、`no-page`（端口正常但没有主窗口连接）、`at-home`（已连上但停在首页）、`ready`（已有工作目录和画布）。`at-home` 会自动打开目标工作区；Windows 下主窗口最小化会自动恢复。不要把 `connections.length > 0` 当成“可以生成”。

```powershell
# 1. 读真实可用的图片模型（同时列出视频模型，便于一起决定路线）
node .codex/skills/ai-film-studio-canvas/scripts/plan_channels.mjs --project "<项目>"

# 2. 由人选定图片模型后生成首帧
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "<项目>" `
  --frames-only --image-model "<供应商>/<图片模型>" `
  --allow-paid --budget-note "首帧 N 张"
```

### 参考图 → 首帧链路

首帧参考数量有两道闸：`--max-frame-refs` 是人工预算上限（默认 8），模型自己声明的 `multiReference:N` 是硬上限。两者取小：模型声明 6 张就只能连 6 张，多出的参考会在终端告警并按“角色 → 道具 → 场景”顺序截断。当前 Toonflow 图片模型多声明裸 `multiReference`（不带数量），这类情况不猜数字，仍按 `--max-frame-refs` 执行；`--no-frame-refs` 时直接文生图。

参考不是“主图够用就收手”。模型明确声明 `multiReference:N` 时，脚本先把角色/道具/场景主参考接上，再从 `asset-manifest.json` 里补**真实存在**的补充视角（角色 `portrait/image/front/side/back`、道具 `image/detail/views`、场景单格 `image/views`），一直补到 `min(--max-frame-refs, N)`。补充视角在提示词里逐张编号并写明职责，不能只写“参考图 1/2”。场景条目的 `cells` 是宫格容量（数字，如 4），不是文件列表，不能当单格图数组读取。项目里没有更多合格素材时，把剩余位数和原因写进台账，不用无关图片凑数；裸 `multiReference` 不猜上限，只按人工上限执行。

一个故事只允许一张 Toonflow 画布。`00_producer/project.json` 的 `toonflow.canvas` 是唯一绑定，资产定样图、参考图、首帧生成与视频节点全部落在这张画布。`gen_assets.mjs` 和 `toonflow_bridge.mjs` 默认读同一绑定；传入不同 `--canvas` 会被拒绝，避免同一故事分叉到多张画布。

```powershell
# 首次绑定（新项目已默认 ai-film-studio-canvas，通常无需执行）
# 修改 project.json 的 toonflow.canvas 后，后续所有 Toonflow 脚本统一生效

# 审计：只读检查工作区内是否有其他画布承载了同一故事的节点
node .codex/skills/ai-film-studio-canvas/scripts/audit_canvases.mjs --project "<项目>"
```

审计退出码 2 表示发现分散内容，先统一画布再继续生成；不要用 `--canvas` 临时绕开。

审计只统计真正承载生成的节点（`图片生成` / `视频生成`），`参考 · S001`、`S001 · 首帧` 这类输入源不算镜头产物，不会造成误报。

### 资产看板：让已验收的资产在画布上可见

资产的事实源永远是 `05_assets/` 下的文件和 `asset-manifest.json`，不依赖画布。但如果需要“打开画布就能看到 C01 定妆照、L01 场景”，用资产看板把已登记资产摆到画布固定区域：

```powershell
# 只读预览：打印会放哪些卡片、落在哪个坐标，不连接 Toonflow
node $s/asset_board.mjs --project $project --dry-run

# 同步到画布（零费用，只建只读「图片」节点）
node $s/asset_board.mjs --project $project --push

# 对账：清单登记 vs 画布看板节点
node $s/asset_board.mjs --project $project --status

# 清空看板（只删「资产看板 · 」开头的节点，资产文件不动）
node $s/asset_board.mjs --project $project --clear
```

规则：

- **只读**。看板节点是 `图片` 输入节点，不是 `图片生成` 节点，不能生成、不参与任何连线，也不会被 `gen_assets.mjs` 复用成工位。脚本发现“图片”和“图片生成”解析成同一类型时直接报错，不退化成可生成节点。
- **只收已登记资产**。只从 `asset-manifest.json` 取 `master`，其次 `sheet` / `image` / `grid` / `poster`。没登记过的图不会出现，避免草稿混入已批准资产。
- **固定区域**。默认起点 `(-1800, -1000)`，每行 5 个、横向 380、纵向 300。创作层占 `y=80/758`，生成区从 `y≈1022` 起，看板必须落在 `y<0` 才不叠字。用 `--origin-x/--origin-y` 改。
- **不参与镜头判定**。`audit_canvases.mjs` 遇到 `资产看板 · ` 前缀会跳过，只单独统计“资产看板：N 个只读陈列节点”；`gen_assets.mjs` 的 `assertNoCanvasSplit` 也不把它算成分散产物。
- **可重建**。删节点不丢图；重跑 `--push` 会按清单恢复。看板状态记在 `05_assets/asset-board.json`。
- **文件缺失自动收口**。清单登记但文件不存在的条目会跳过并告警；画布上对应残留节点默认删除（`--keep-stale` 保留）。

`--keep-nodes` 与资产看板是两套开关，互不影响：

| 开关 | 保留什么 | 用途 | 是否可生成 |
| --- | --- | --- | --- |
| `gen_assets.mjs --keep-nodes` | `资产 · <ID> · <type>` 生成工位节点 | 排查提示词、重试某张图 | 是 |
| `asset_board.mjs --push` | `资产看板 · <ID> · <slot>` 只读图片节点 | 画布上人工核对资产 | 否 |

日常流程：生成资产 → `--push` 看板 → 人工核对 → 首帧。核对完想保持画布干净，跑 `--clear` 即可；看板只是显示层，不影响任何生成阶段。

### 历史画布：归档、并配置、补台账

一个故事中途换过画布时，旧画布不删，登记到 `project.json`：

```json
{
  "toonflow": {
    "workspace": "toonflow",
    "canvas": "ai-film-studio-canvas",
    "archived_canvases": ["ai-assets"]
  }
}
```

归档后旧画布保留历史产物，但不再阻断主画布生成，也不参与跨画布重复判定。归档不是合并：它不会把旧画布的输出搬进主画布，也不会让 `frame-manifest.json` 自动多出记录。

| 需求 | 命令 | 边界 |
| --- | --- | --- |
| 看是否分散 | `audit_canvases.mjs --project <项目>` | 只读；退出码 2 表示同一镜头在多张画布 |
| 把旧画布的节点配置并进来 | `toonflow_bridge.mjs --shots S009 --import-frame-nodes ai-assets` | 只复制提示词、模型配置、参考连线；不复制生成输出，不计费 |
| 把本地已有首帧补进台账 | `toonflow_bridge.mjs --reconcile-frames` | 只读画布与 `05_assets/frames/`；节点无输出时记 `canvas_output: "missing"` |

已知限制：`--import-frame-nodes` 遇到主画布已有同名首帧节点且已带参考连线时会跳过；因此它适合补缺失节点，不适合强制覆盖已有配置。主画布节点已存在但无输出时，导入同样跳过，此时首帧文件只能通过 `--reconcile-frames` 入账，画布 `outputs` 仍为空——这是如实记录，不要当成已生成。

`toonflow_bridge.mjs` 会按镜头的 `characters`、`props`、`scene_id` 自动查找已批准的资产锚点，并把它们接到首帧生成节点：

- 角色：`master` → `portrait/image` → `05_assets/characters/<ID>_master_v01.png` → 旧 `portrait`/`sheet` 兜底。
- 道具：`master` → `image` → `05_assets/props/<ID>_master_v01.png` → 旧 `sheet` 兜底。
- 场景：`master/image` → `05_assets/locations/<ID>_master_v01.png` → `<ID>_v01.png`（宫格裁出的单格）。

首帧默认优先 master，并把四视图 `_sheet_v01.png` 视为“未定妆”状态：缺角色/道具/场景参考，或仍在用四视图排版图时，脚本直接阻断该镜头（退出码 2），要求先补 master。只有显式加 `--allow-missing-refs` 才继续，并把缺口写进 `frame-manifest.json` 的 `reference_gaps`。

参考顺序固定为：角色 → 道具 → 场景；每个参考图建一个 `图片` 节点，源端口 `image`，首帧生成节点唯一输入端口 `in`。节点标签使用 `<镜头> · 参考 <序号> · <资产ID>`，重跑会复用同名节点，不会重复创建。

每次执行先删除该首帧节点已有的 `image → in` 边，再按解析顺序重连；重复执行不会叠边。删除只针对旧的图片参考边，不碰其他类型输入。

```powershell
# 只配置节点、参考图与提示词，不产生费用；--image-model 仍需由人选定
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "<项目>" `
  --frames-only --force-frames --image-model "<供应商>/<图片模型>" --shots S005

# 确认参考图、提示词和模型无误后，才真正发起付费生成
node .codex/skills/ai-film-studio-canvas/scripts/toonflow_bridge.mjs --project "<项目>" `
  --frames-only --force-frames --image-model "<供应商>/<图片模型>" `
  --allow-paid --budget-note "首帧 N 张"
```

常用参数：

| 参数 | 作用 |
| --- | --- |
| `--max-frame-refs <N>` | 最多连接 N 张参考图，默认 8；设为 0 等同不连参考 |
| `--no-frame-refs` | 清空已有图片参考边，退化为纯文生图 |
| `--allow-missing-refs` | 缺角色/道具/场景参考时仍继续，缺口写进台账（默认阻断） |
| `--force-frames` | 已有首帧也重新配置/生成 |
| `--keep-frame-nodes` | 生成成功后保留首帧生成与参考节点 |

模型能力按真实 `mode` 判断：无参考图要求 `text`；单张参考要求 `singleImage` 或 `multiReference`；多张参考要求 `multiReference`。裸 `multiReference` 与 `multiReference:N` 都算声明了多参考能力，后者同时给出硬上限。能力不足会明确报错，不会偷偷降级。

生成前可先做零费用审计：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/audit_references.mjs --project "<项目>"
```

它逐镜解析实际会连接的参考，报告「缺场景参考」「仍在用四视图 / 整张宫格」等问题；退出码 2 表示还有镜头会漂移。

提示词使用“参考图 1（第 1 张输入图）”这种自然语言映射。原因：当前 Agnes 图片 provider 不展开 Toonflow 的 `{{ref n}}` 标记；直接写入占位符会被当成普通文字发给模型。图片输入顺序由连线顺序保证，提示词中的编号必须与连线顺序一致。

当前项目没有场景或道具定样图时，脚本会跳过对应参考，只连接已存在的角色图；不会用文字描述冒充参考图。没有付费授权时只返回 `frame-configured` 配置状态，不写实际 `frame-manifest.json` 成功记录，也不会创建伪造首帧文件。

生成记录写入 `05_assets/frame-manifest.json`（模型、尺寸、比例、提示词、时间）。`make_cards.mjs` 写的占位信息卡会被 `toonflow_bridge.mjs --frames-only` 识别为「缺首帧」并重新生成；`auto_film.mjs` 在已选图片模型时遇到缺首帧会报错，要求先补齐，不会静默把信息卡送进成片。用户自备或已生成的真首帧不受影响。`--force-frames` 强制重生成，`--no-frame-gen` 只读已有首帧，`--keep-frame-nodes` 保留画布上的图片生成节点。

首帧生成后先把原图压成联系表，再让 Codex 审查：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/make_review_sheets.mjs --project "<项目>" `
  --input "05_assets/frames" --out "05_assets/review/ai"
```

默认每张联系表最多 9 格、每批最多 2 张 / 2 MB，每个验收会话累计最多 2 张 / 2 MB。只读 `05_assets/review/ai/index.md`，按 `review_media.mjs` 登记后查看小样或异常镜头，不逐张打开 `05_assets/frames/`；失败镜头再看高清原图。

### 尾帧续接与结束帧

`segment_link_mode: "tail-frame"` 时，声明 `link.anchor: "tail-frame"` 的镜头不再使用自己的计划首帧，而是从上一镜 `06_video/clips/<上一镜ID>.mp4` 的可用段末帧抽 `05_assets/frames/<上一镜ID>_tail.png`。抽帧时间按 `handle_in + 本镜时长 - 0.05s` 计算，避开片头余量和最后一帧的不稳定收尾；抽取记录写 `05_assets/tail-frames.json`。上一镜片段不存在时，配置阶段记 `tail_status: "needs-previous-clip"` 并暂用计划首帧；加 `--allow-paid` 会直接阻断，必须先完成上一镜。

用户自备 `05_assets/frames/<shotId>_end.png`（也接受 jpg/webp）时，会作为第二张图接到视频节点。Toonflow 视频节点只有一个 `in` 口，按连线顺序分配：第一张首帧、第二张结束帧。不要接反，也不要把角色四视图、场景宫格接到这里。

台账来源字段：

- 正常生成：无 `source`，`canvas` / `canvas_id` 记录实际生成画布。
- `--reconcile-frames` 补录：`source: "reconciled_from_file"`；若该镜头的画布生成节点没有输出，再加 `canvas_output: "missing"`。

`build_timeline.mjs` 与渲染只认 `05_assets/frames/<shot_id>.png` 文件，不读台账。因此补录只影响可追溯性，不会凭空改变成片素材；反过来，文件缺失时台账里就算有记录也不能出片。

## 图像提示词结构

```
主体与身份（谁，年龄，脸型，发型，体型）
+ 服装版本与材质
+ 场景与空间位置
+ 道具及状态
+ 景别 / 机位 / 焦段
+ 光线方向与软硬
+ 色彩与材质
+ 首帧静态姿势与表情
+ 画幅与留白
+ 必须保留 / 排除项
```

不要写“连续动作”“然后转身”“镜头推近”这类时间性指令；首帧只负责一个静止瞬间。

## 参考图职责

| 参考 | 只约束 | 不要约束 |
| --- | --- | --- |
| 角色主参考 | 脸、年龄、发型、体型、服装版本 | 场景、构图、光线 |
| 场景参考 | 空间布局、门窗、材质、光向 | 人物身份、动作 |
| 道具参考 | 形状、材质、颜色、尺寸 | 持有人、剧情状态 |
| 风格参考 | 色彩、材质、光线逻辑 | 具体人物脸、剧情 |
| 构图参考 | 机位、景别、留白 | 身份、服装 |

多参考时逐一写明“附件几是什么、约束什么”，不要让模型自己猜。

## 角色一致性

每个角色写 3–5 个不可变锚点，必须具体可见：

- 脸型（窄长/方圆）、眼型（单/双/下垂）、鼻型、眉形、疤/痣/胡茬。
- 发型轮廓、发际线、鬓角。
- 体型与姿态习惯（肩是否塌、是否含胸）。
- 固定服装版本与饰品左右位置。

不要用“清秀”“有故事感”“高级脸”当锚点。服装变化必须建新版本，例如 `C01_LOOK02`，不能在同一版本里随机换色。

## 场景一致性

- 画一张平面关系：门在哪、窗在哪、桌在哪、人物从哪进。
- 固定主光方向；反打时保持光源逻辑。
- 记录常驻物件：墙上的钟、桌上的烟灰缸、门后的雨伞。
- 时间/天气变化单独建版本（日/夜/雨），不要在同一场里随机变化。

## 首帧验收

逐项检查：

- [ ] 是同一角色（脸、年龄、发型、体型、服装版本）
- [ ] 饰品左右位置正确
- [ ] 人物数量正确，没有多余路人
- [ ] 手部/肢体没有明显畸形
- [ ] 道具形状、颜色、持有人、开合状态正确
- [ ] 道具本体印刷内容（证件字、卡面编号、包装标签、刻度）逐字保留，没有被当排版删掉
- [ ] 人物在场景中的位置与分镜一致
- [ ] 视线方向与下一镜匹配
- [ ] 光向与场景参考一致
- [ ] 首帧是动作发生前的状态
- [ ] 下方/上方留出字幕安全区
- [ ] 画面没有新增字幕、水印、商标；道具本体原有印刷内容保留且未被改写

不合格时优先“定点修正”，不要整张重生成；每次只改一个问题，保留原图。

## 局部修正

```
只修正：[具体问题，例如左手手指数量]
保持：脸型、发型、服装、场景、光向、构图不变
输出：另存为 S001_v02.png，保留 v01
```

连续修 2 次仍不稳定时，回到分镜：换机位、换景别、用道具遮挡、改成反应镜头。

## 造型版本传播

角色、场景、道具的 master 一改，依赖它的首帧和片段就过期了。文件名里的 v01/v02 不可靠，用内容 hash 判断。

```powershell
node $s/audit_stale.mjs --project $project
```

- 首次运行只建基线：`08_records/asset-versions.json`。
- 之后每次对比资产 hash、首帧 hash 和片段 mtime：
  - 参考变了、首帧没重做 → `frame-stale`
  - 首帧比片段新 → `clip-stale`
- 报告写 `08_records/stale-report.json` / `.md`；有过期项退出码 2。
- 改完造型先跑它，再决定重做哪些首帧，不要全片重抽。

## 资产清单

`05_assets/asset-manifest.json`：

```json
{
  "characters": [
    { "id": "C01", "name": "陈重", "aliases": ["陈重"], "master": "05_assets/characters/C01_master_v01.png", "sheet": "05_assets/characters/C01_sheet_v01.png", "anchors": ["左眉尾浅疤", "单眼皮", "深灰夹克"] }
  ],
  "locations": [
    { "id": "L01", "name": "牌桌包间", "aliases": ["牌桌包间"], "master": "05_assets/locations/L01_master_v01.png", "image": "05_assets/locations/L01_v01.png", "grid": "05_assets/locations/scene-grid_2x2_v01.png", "light": "右上方暖色吊灯" }
  ],
  "props": [
    { "id": "P01", "name": "旧手机", "aliases": ["旧手机"], "master": "05_assets/props/P01_master_v01.png", "states": ["屏幕朝上", "屏幕朝下"], "printed_text": ["卡面姓名：陈重", "编号：A-0731"] }
  ]
}
```

`id` 必须与分镜的 `characters`、`props`、`scene_id` 一致；中文名只放 `name`/`aliases`，不能拿中文名当唯一 ID，否则首帧永远匹配不到参考。

道具的 `printed_text`（也接受 `inscriptions`）是道具外形的一部分：证件、卡面、包装标签、刻度、铭牌上的字必须逐字保留，不能被当成排版噪点删除。只排除展示用说明文字、尺寸标注、水印和分栏边框。视频阶段的 `shot.printed_text` 与它同一语义。

### 画面文字策略 `text_strategy`

开拍前必须在 `project.json` 定死画面文字由谁负责，不能到首帧生成后再试：

| 值 | 含义 | 生成提示词 | 后期职责 |
| --- | --- | --- | --- |
| `none` | 画面完全无字 | 连道具印刷内容也不要求生成 | 全部文字后期贴 |
| `post`（默认） | 只保留道具本体印刷内容 | 除 `printed_text` 外禁止字幕、标题、数字、UI | 标题、数字、字幕、卡面排版全部后期 |
| `in_image` | 允许模型直接写字 | 只写 `shot.in_image_text` 明确列出的字 | 仍需验收字形、位置与无错字 |

`post` 不是“模型一定写不好中文”的妥协，而是把可控性放在后期：模型负责画面，排版、字形和数字由本地合成保证。分镜要用模型直接写字时，逐镜写 `in_image_text`，不要只靠提示词里一句“写清楚”。

## 无图像能力时的保底

没有 `imagegen`、没有参考图、也不允许调用付费图像接口时，不要停在这里。运行：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/make_cards.mjs --project "outputs/项目"
```

它会按分镜生成 `05_assets/frames/<shot_id>.png` 排版信息卡，内容包括：

- 镜头编号（右上角大字）
- 场次/景别小标题
- 从 `subtitle` 或 `action` 提取的短标题
- 从 `card.kicker` / `card.footer` 读取的补充文字（可选）

分镜里可以这样覆盖默认文案：

```json
{
  "shot_id": "S001",
  "card": { "title": "雨停之前", "kicker": "雨夜 · 便利店屋檐", "footer": "她不是在等雨停" }
}
```

限制必须写进交付说明：信息卡是**图形排版**，不是写实画面，不能替代人物表演、空间关系和动作连续性。它适合概念片、预告、口播提纲、内部提案，以及没有出图能力时的成片保底。

## 通过条件

- [ ] 每个主要角色有批准的主参考
- [ ] 每个场景有空间/光向参考
- [ ] 关键道具至少有初始状态参考
- [ ] 每个首帧通过验收清单
- [ ] 资产文件名与分镜引用一致
- [ ] 参考图版本可追溯，未覆盖已批准版本

## 常见错误

- 只写“保持一致”，不给参考图。
- 用一张多角度拼图直接生成视频，导致模型混淆身份。
- 修图时只带上一版衍生图，越修越不像。
- 让图像模型生成屏幕文字/标题，后期无法控制。
