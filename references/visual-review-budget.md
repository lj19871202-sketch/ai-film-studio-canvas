# 视觉审查与上下文预算

这个流程解决两个问题：Codex 会话被大量图片历史撑慢、长片看到后段时已经卡住。原则是**原图落盘，联系表进上下文**。减少的是图片回传，不是镜头验收。

## 硬预算

| 项目 | 上限 | 说明 |
| --- | --- | --- |
| 每轮图片数 | 2 张 | 只算 `view_image` 等真正送入上下文的内容 |
| 每轮图片总量 | 2 MB | 以联系表文件大小估算，不是磁盘原图总量 |
| 每会话图片总数 | 2 张 | 跨多轮累计；达到上限记录结论并换会话 |
| 每会话图片总量 | 2 MB | 跨多轮累计；不得靠删除台账或拆目录重置 |
| 单张联系表 | 9 格 | 默认 3×3；短批次自动少格 |
| 每批联系表 | 2 张 | 按 `review-packet.json` 的批次执行 |
| 高清例外 | 1 张/轮 | 只用于失败镜头，必须记录原因 |
| 重复查看 | 0 次 | 同一路径或同一 sha256 在当前会话只打开一次 |

超过预算时拆批次或换新会话，不要靠“再看一眼确认”反复打开同一张图。

创作、配置、付费生成和状态轮询阶段禁止 `view_image`。生成批次完成后，先保存任务状态与待审清单，再换验收会话；禁止在生成循环中插入图片审查。

## 生成审查包

首帧、资产和 QC 采样都先压联系表。

```powershell
# 首帧：全部镜头压成联系表
node .codex/skills/ai-film-studio-canvas/scripts/make_review_sheets.mjs --project "outputs/项目" `
  --input "05_assets/frames" --out "05_assets/review/ai"

# 单个资产目录
node .codex/skills/ai-film-studio-canvas/scripts/make_review_sheets.mjs --project "outputs/项目" `
  --input "05_assets/characters" --out "05_assets/review/characters"

# 成片 QC 会自动生成；也可手动重建
node .codex/skills/ai-film-studio-canvas/scripts/make_review_sheets.mjs --project "outputs/项目"
```

QC 默认输出：

```text
07_delivery/review/ai/
  index.md             # 唯一默认入口
  review-packet.json   # 批次、字节、哈希、镜头映射
  sheet-01.jpg ...
```

`index.md` 列出每张联系表的镜头映射。按批次打开，看完立即把结论写进 QC / MUST-HIT / `content-acceptance.json`，不要只留在聊天里。

## 单图缩略图

联系表定位到具体镜头后，需要看单张细节时，先生成 512px 缩略图，再用 `review_media.mjs` 登记。未登记的图片不得直接 `view_image`。

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/make_review_thumbs.mjs --project "outputs/项目" `
  --input "05_assets/props"

node .codex/skills/ai-film-studio-canvas/scripts/review_media.mjs --project "outputs/项目" `
  --session "<验收会话ID>" --task "P02" `
  --file "05_assets/review/thumbs/001-P02_master_v01.jpg" --note "核对道具文字"
```

输出目录默认 `05_assets/review/thumbs/`，清单为 `thumbnails.json`。缩略图只用于单镜头细节，不替代联系表批次验收；批量生成阶段不自动调用，避免为整批资产增加额外耗时。原图仍只允许在已定位失败镜头时打开，每轮最多 1 张。

## 审查顺序

1. 先读 `index.md` 与 `review-packet.json`，确认本批联系表、镜头范围和字节数。
2. 每批只打开清单内的联系表，检查身份、服装、道具、场景、光向、构图和接缝。
3. 发现异常时，才打开对应镜头高清原图；记录 `shot_id`、问题、判断依据。
4. 结论落进验收记录，再进入下一批。
5. 全片必须完整播放一次，检查动作、声音、因果和表演；联系表不能替代播放。

## 分会话交接

系列、长片或镜头数较多时，按集或阶段拆会话。

- 一集一个审查会话；资产、首帧、成片三个阶段也可分开。
- 新会话先读：`review/ai/index.md`、`review-packet.json`、`qc-report.json`、`must-hit.json`、`content-acceptance.json`。
- 旧会话只交接文件结论，不复述图片内容，不把原图重新塞进新会话。
- 未完成项写清 `shot_id`、失败类型、下一动作；不要在交接里写“整体感觉可以”。

## 高清例外

只有以下情况允许打开原图：

- 联系表里已定位到具体失败镜头；
- 需要确认文字、手指、道具细节、口型或接缝；
- 该镜头即将返工或需要判 P0/P1。

每次最多 1 张，并在记录里写明为什么联系表不够。不能因为“想确认整片”而批量打开原图。
