# 阶段 8：剪辑与交付

## 目标

把“按编号排列的素材”变成“控制观众何时知道、何时紧张、何时释放”的成片。剪辑阶段拥有最终否决权：成片里看不懂的铺垫，等于没写。

## 五轮剪辑

### 1. 内容粗剪

- 按分镜顺序摆上已验收片段/首帧，先不管转场与调色。
- 用对白和关键动作搭时间线，删掉没有信息量的开头与尾巴。
- 检查三件事：看得懂、接得上、有推进。

### 2. 节奏精剪

- 切在动作上、反应上、声音上，不要机械地每 3 秒切一刀。
- 快切用于压缩信息/制造急迫；停顿用于反应、决定、证据阅读、情绪落地。
- 对白可以先于画面出现，或切到听者后继续（J/L cut）。
- 每段结束时问：观众比开始时多知道了什么？局面变了吗？没有就删。

### 3. 字幕与信息

- 一句一行，最多两行；每行 ≤ 16 个汉字。
- 阅读速度 ≤ 9 字/秒；重要信息留 2.5 秒以上。
- 字幕不挡脸、不挡道具、不挡关键动作；竖屏放在下方安全区。
- 人名、数字、专名逐字校对；自动字幕必须人工过一遍。
- 屏幕文字/证据优先后期做，别让生成模型画（这是制作期原则）。但模型已经生成的文字（招牌、卡面、内嵌字幕条）写错时，返工走"重生成该镜"，不是本地改图，见 [continuity-qc](continuity-qc.md#生成文字返工不要走本地改图)。

### 4. 声音

- 对白最优先；音乐在对白下压到 -18～-22 dB。
- 每个场景铺环境声，避免“真空感”。
- 关键动作加音效，但不要每个切点都加。
- 转场可以用声音先行/延续，比画面硬切更顺。
- 终混建议 -16 LUFS（社交平台起点），真峰值 ≤ -1.5 dBTP；按平台规范微调。

### 5. 画面统一

- 先统一曝光、白平衡、肤色，再做风格。
- AI 片段之间的脸/服装变化不能靠调色解决；严重时回素材阶段。
- 统一颗粒、锐度、暗角；不要每个镜头各自一种滤镜。

## 时间线

`06_edit/timeline.json` 是唯一渲染输入。最小结构：

```json
{
  "title": "片名",
  "width": 1080,
  "height": 1920,
  "fps": 30,
  "output": "07_delivery/film.mp4",
  "subtitle": { "burn": true, "font": "Microsoft YaHei", "max_chars": 16 },
  "shots": [
    {
      "shot_id": "S001",
      "source": "05_assets/frames/S001.png",
      "duration": 4.0,
      "motion": "zoom-in",
      "fit": "cover",
      "transition": "cut",
      "subtitles": [{ "start": 0.3, "end": 3.6, "text": "这杯酒，算我敬你的。" }],
      "audio_mode": "replace"
    }
  ],
  "dialogue": [
    { "line_id": "L001", "source": "05_audio/voice/L001.mp3", "at": 0.3, "gain_db": 0, "text": "这杯酒，算我敬你的。" }
  ],
  "sfx": [{ "source": "05_audio/sfx/glass.mp3", "at": 2.6, "gain_db": -6 }],
  "music": { "source": "05_audio/music/bed.mp3", "gain_db": -20, "duck": true, "fade_in": 1, "fade_out": 2 }
}
```

字段说明：

- `source`：图片或视频，相对项目根目录。
- `duration`：成片使用时长。
- `source_in`：从素材第几秒开始取；视频片段跳过片头生成余量时由 `build_timeline.mjs` 自动写入，不要手改。
- `motion`：图片运镜；视频忽略。
- `fit`：`cover` 裁切填满 / `contain` 留黑边。
- `transition`：`cut` 硬切 / `fade` 淡入淡出（0.18s）。
- `fade_in` / `fade_out`：可选，单位秒；填了就覆盖 `transition: fade` 的默认 0.18s。
- `audio_mode`：只支持 `replace` / `mute`。视频原生声不会被自动保留；需要时先用 ffmpeg 抽到 `05_audio/sfx|dialogue`，再作为 `audio` 或 `dialogue` 引用。
- 一个镜头挂多句台词（`dialogue_ids`）时，`audio_mode: "mute"` 同样生效：字幕照出，配音不进音轨。别用“多句就没法静音”当绕过。
- 字幕时长落点由 `build_timeline` 决定：手写 `subtitle` 会被截到本镜内（0.05–duration），可用 `subtitle_end` 控制结束时间；给了 `subtitle_end` 超过本镜也按本镜截断。
- `board.sfx` / `board.dialogue` 的 `at` 是整片绝对时间；超出成片总长时 `build_timeline` 会给提示，成片里不会出现。按集出片时带 `episode_id` 的 `at` 按全片绝对时间解释、自动换算成集内时间；不带 `episode_id` 的按每集相对时间。
- `subtitles`：相对本镜开始时间。
- 整片/整集字幕总表写在分镜的 `subtitles`（注意不是单镜的 `subtitle`）：`start` / `end` 是整片绝对时间；按集出片时带 `episode_id` 的条目会换算到集内时间，不带 `episode_id` 的视为每集共用。
- `dialogue.at`：相对整片开始时间。
- `music.duck`：对白时自动压低音乐。

## 渲染

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/render_film.mjs --project "outputs/项目"
```

脚本会：

1. 逐镜统一分辨率、fps、像素格式、时长。
2. 图片镜头加推拉/平移；视频镜头裁切/补帧。
3. 拼接、混音、压音乐、统一响度。
4. 生成 ASS/SRT 字幕并烧录。
5. 输出 H.264/AAC MP4（faststart）。

分段转码有内容寻址缓存：`06_edit/_render_cache/seg_<hash>.mp4`。缓存键覆盖源文件路径、大小、修改时间、裁切区间、时长、运镜、fit、fade 与输出尺寸/fps，所以改一个镜头只重转那一段，其余命中缓存。要全量重转时加 `--no-cache`；缓存目录可以随时删，不会影响交付。

### 系列按集出片

系列项目默认一集一个成片，分镜里每镜都要写 `episode_id`：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/auto_film.mjs --project "outputs/项目" --per-episode
```

它会逐集生成 `06_edit/timeline-E01.json` 并输出 `07_delivery/E01.mp4`；每集字幕写 `07_delivery/episodes/E01/subtitles.srt`，QC 联系表、切点帧与报告也各归各集目录，不会互相覆盖。分镜的 `sfx` / `dialogue` 带 `episode_id` 时只进对应集，不带则每集共用（`at` 按该集起点计）。

单独处理某一集：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/build_timeline.mjs --project "outputs/项目" --episode 2 --force
node .codex/skills/ai-film-studio-canvas/scripts/render_film.mjs --project "outputs/项目" `
  --timeline 06_edit/timeline-E02.json --output 07_delivery/E02.mp4 `
  --srt 07_delivery/episodes/E02/subtitles.srt
```

`auto_film` 对系列项目默认逐集；确需全部镜头合成一个 `film.mp4` 合集时加 `--combine-series`。`--per-episode` 与 `--combine-series` 互斥。分步执行 `build_timeline` 时，未传 `--episode` 仍按所给分镜构建一个完整时间线。

### 亮点与预告

主片剪辑通过后，默认从 `06_edit/timeline.json` 二次剪出 `highlight-90s.mp4` 和 `trailer-3-5min.mp4`。它们不重新生成画面，只重映射对白、音效和字幕；选镜初稿与人工复核项见 [10-derivatives](10-derivatives.md)。素材不足时跳过衍生版本，不影响主片。

### 纯字幕 / 无声片

台词全部写成 `audio_mode: "mute"` 时，成片只有字幕没有配音，QC 会按“整片静音”判失败。这是有意的设计，不是缺陷；加显式放行：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/auto_film.mjs --project "outputs/项目" --allow-silent
```

交付说明必须写“本片无配音/纯字幕”，不能省略。整片本来就没有台词时脚本会自动放行，不需要这个参数。

先 dry-run 检查：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/render_film.mjs --project "outputs/项目" --dry-run
```

## 质检

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/qc_video.mjs --project "outputs/项目"

# 加 --cuts：把每个切点的前几帧/后几帧并排抽出来，专门查衔接
node .codex/skills/ai-film-studio-canvas/scripts/qc_video.mjs --project "outputs/项目" --cuts
```

自动检查：视频流、音频流、时长、分辨率、黑帧、冻结、响度、真峰值、联系表、采样合同。

### 采样合同

QC 不再让执行者随意抽帧。默认固定采这些帧，缺一帧就判「采样合同」失败：

- 每镜 3 帧：起（切点后 0.15s，或短镜的 10%）、中、落（下一个切点前 0.15s）。
- 每个切点：前一镜落帧 + 后一镜起帧。
- 成片首尾各 1 帧。
- 每镜三帧另拼一张 `S0xx_strip.jpg`，方便一眼看人物、服装、道具、光线是否漂移。

产物：

```
07_delivery/review/
  review-plan.json   # 采样点、理由、缺失项
  index.md           # 逐镜表格与图片链接
  ai/index.md        # Codex 默认入口：压缩联系表、批次与字节预算
  shots/S001_01_start.jpg ...
  shots/S001_strip.jpg
  extra/             # 只有 --extra 才生成
```

Codex 不直接读 `shots/`、`extra/` 与 `cuts/` 的原图。先按 `ai/index.md` 的联系表批次审；只有失败镜头才打开对应高清帧并记录原因。

合同之外的帧必须显式申请：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/qc_video.mjs --project "outputs/项目" `
  --extra 12.5,19.8 --reason "核对第 3 镜手部与道具"
```

`--extra` 没带 `--reason` 直接退出码 1；额外帧落在 `review/extra/`，理由写进 `review-plan.json`。`--no-review` 只作临时排查用（例如只跑技术项），不能与 `--extra` 同用；此时才回退到全片 3 张 `frame-at-*.jpg`。

`--strict-scope` 检查交付目录是否干净：项目根目录有 `_*.png`、或 `06_video/check` 有残留就判失败。不加该参数只警告，不阻断。

`--cuts` 额外做一件事：读 `06_edit/timeline.json` 累加每镜时长，在切点前后各取 2 帧并排成 `07_delivery/cuts/cut-NN_S0xx-S0yy.jpg`，写进 QC 报告的「切点边界帧」表。它只负责把人眼最该看的部位裁出来，不判断衔接好坏。

切点边界帧检查法：左右两半应该有明确的**不同**（不同机位或不同主体）；如果看起来几乎一样，可能是误切或重复镜头。动作延续的切点，左边最后一帧和右边第一帧的姿势应能连上，而不是回到起点再走一遍。

人工必检：

- [ ] 前 3 秒是否懂“谁、遇到什么、为什么值得看”
- [ ] 每个切点是否接得上（动作/视线/道具/光）
- [ ] 对白是否清楚，音乐是否盖人声
- [ ] 字幕是否错字、挡脸、断句错
- [ ] 结尾是否有落点/追更动力
- [ ] 手机竖屏、正常亮度下是否可读
- [ ] 有没有平台不允许的内容/水印/未授权素材

自动质检通过 ≠ 内容合格。没有看片/听音，不得写“已验收”。

## 导出规格

编码与封装默认：

```
MP4 / H.264 High / yuv420p / 30fps / AAC 192kbps 48kHz / +faststart
```

像素尺寸严格读取“先比例、后分辨率”的项目确认结果；以下仅是组合示例，不是覆盖项目规格的默认值：

- `9:16 + 1080P`：1080×1920。
- `16:9 + 1080P`：1920×1080。
- `1:1 + 1080P`：1920×1920。

`build_timeline.mjs` 拒绝用 `--width/--height` 绕过已确认规格；`qc_video.mjs` 比对实际成片尺寸，不一致则失败。

不要为“高帧率”盲目插帧；AI 片段的脸/手在插帧后更容易出现伪影。

## 通过条件

- [ ] `07_delivery/film.mp4` 可播放，时长与计划误差 ≤ 0.5s
- [ ] `07_delivery/subtitles.srt` 与成片对白一致
- [ ] `07_delivery/qc-report.md` 自动检查通过
- [ ] `07_delivery/review/ai/index.md` 的联系表已按批次看完，失败镜头再看了高清原图
- [ ] 有 `--cuts` 时，切点边界帧逐张看过
- [ ] 手机外放听清对白
- [ ] 片尾没有未完成的占位镜头
