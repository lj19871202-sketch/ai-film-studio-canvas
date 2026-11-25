# 阶段 8b：90 秒亮点与 3–5 分钟预告（详细手册）

## 目标

主片完成后，用同一批已验收镜头做二次剪辑，交付两个可直接发布的衍生版本：

1. 90 秒亮点：用于信息流投放、账号置顶、快速证明故事卖点。
2. 3–5 分钟预告：用于系列招商、长视频预热、完整世界观展示。

衍生剪辑**不重新生图、不重新生视频、不新增配音**，因此不产生生成费用。它只允许裁短镜头尾部；对白、音效和字幕按新时间线重新映射。

## 固定产出

| 文件 | 用途 |
| --- | --- |
| `07_delivery/highlight-90s.mp4` | 90 秒亮点成片 |
| `07_delivery/trailer-3-5min.mp4` | 3–5 分钟预告成片 |
| `06_edit/derivatives/highlight-90s.json` | 亮点渲染时间线 |
| `06_edit/derivatives/trailer-3-5min.json` | 预告渲染时间线 |
| `07_delivery/derivatives/selection.json` | 机器可读选镜方案 |
| `07_delivery/derivatives/selection.md` | 人工审片用选镜表与风险 |
| `07_delivery/derivatives/<版本>/` | SRT、ASS、QC、联系表、切点帧、封面、发布包 |

## 自动执行

`auto_film.mjs` 在主片发布包完成后默认调用 `build_derivatives.mjs`。系列项目按集出片后，先构建完整系列母版时间线 `06_edit/timeline-master.json`，再从母版选镜，不会只看最后一集。

```powershell
# 默认：90 秒亮点 + 210 秒预告
node .codex/skills/ai-film-studio-canvas/scripts/auto_film.mjs --project "outputs/项目"

# 不需要衍生版本
node .codex/skills/ai-film-studio-canvas/scripts/auto_film.mjs --project "outputs/项目" --no-derivatives
```

主片不足 60 秒时，亮点无法在不重复素材的前提下成立；不足 180 秒时，预告同样跳过。`auto_film` 会把它们标记为跳过并继续完成主片，不把已经成功的 `film.mp4` 判成失败。

## 单独运行

```powershell
# 两个版本都重做
node .codex/skills/ai-film-studio-canvas/scripts/build_derivatives.mjs `
  --project "outputs/项目" --force

# 只做亮点或只做预告
node .codex/skills/ai-film-studio-canvas/scripts/build_derivatives.mjs `
  --project "outputs/项目" --target highlight --force
node .codex/skills/ai-film-studio-canvas/scripts/build_derivatives.mjs `
  --project "outputs/项目" --target trailer --force

# 只出选镜表，不渲染
node .codex/skills/ai-film-studio-canvas/scripts/build_derivatives.mjs `
  --project "outputs/项目" --plan-only --force
```

参数：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--highlight-seconds` | `90` | 亮点目标时长，允许 60–180 |
| `--trailer-seconds` | `210` | 预告目标时长，允许 180–300 |
| `--reveal-ending` | 关 | 允许预告使用最后 5% 的结局镜头 |
| `--target` | `all` | `highlight` / `trailer` / `all` |
| `--plan-only` | 关 | 只写选镜与时间线，不渲染 |
| `--force` | 关 | 覆盖已有衍生时间线和成片 |
| `--interval` | `4` | QC 联系表抽帧间隔 |

## 选镜策略

自动选镜是剪辑初稿，不是内容终审。当前评分只使用可字段化信息：

- 开场钩子区、中段升级区、后段兑现区和结尾钩子区加权。
- 有台词/字幕、证据节点、强事件或情绪词加权。
- 过渡、空镜、环境介绍、走路和沉默降权。
- 已有动态视频片段优先于静态图运镜。
- 优先 2–8 秒镜头；首轮同一场景最多选 2 镜，避免单一空间堆满。

90 秒亮点会保留后段兑现，但不会为了“完整”把整个故事压成流水账。3–5 分钟预告默认避开最后 5% 的结局镜头，保留信息缺口；只有显式 `--reveal-ending` 时才允许剧透结局。

选镜脚本不会判断：

- 表演是否自然、台词是否尬、反应是否可信。
- 某个镜头是否真的构成剧透，或观众是否已经知道这个信息。
- 音乐情绪是否连续、动作方向是否冲突。

这些必须在 `selection.md` 上逐镜看片确认。发现因果断裂时，应手动改选镜方案或回到分镜阶段，不要靠重复镜头填时长。

## 时间映射

生成衍生时间线时会同步重映射：

- `dialogue.at`：对白起点与终点。
- `sfx.at`：音效起点与终点。
- 整片 `subtitles`：全局字幕起止时间。
- 单镜 `subtitles`：按镜头裁短后的局部时间。
- `music`：从 0 开始，保留淡入淡出。

只在镜头尾部没有对白/音效时轻微裁短，单镜至少保留约 1.2 秒；有台词的镜头不裁尾，避免声画错位。被丢弃的对白、音效和全局字幕数量写进 `selection.json`。

## 质检

每个衍生版本独立执行：

1. `render_film.mjs` 渲染。
2. `qc_video.mjs --cuts` 检查时长、黑帧、冻结、响度、联系表和每个切点边界帧；先看自动生成的 `review/ai/index.md`，不逐张打开原图。
3. `build_publish_kit.mjs` 生成封面、标题、简介和发布检查。

自动检查必须覆盖：

- 亮点实际时长接近目标，预告在 180–300 秒内。
- 无长黑帧、无异常冻结。
- 每个切点都有边界帧。
- SRT 起止时间不超过成片时长，且无叠字/错位。
- 对白在切点后没有重新从半句开始。

## 人工复核清单

- [ ] 前 3 秒能看懂“谁、遇到什么、为什么值得看”。
- [ ] 每个镜头保留原片因果，不出现“上一秒还在 A，下一秒突然到 C”。
- [ ] 亮点没有把结局一次性讲完，预告没有提前泄底。
- [ ] 对白起点和画面动作同步，切点没有截断语气词。
- [ ] 字幕没有重复、缺失、超出画面或被裁掉。
- [ ] 音乐在开场、升级、落点三处情绪连续。
- [ ] 封面标题与正片承诺一致。
- [ ] 已完整看一遍、听一遍，再标记发布。

自动质检通过只代表文件和技术指标成立，不代表内容已验收。
