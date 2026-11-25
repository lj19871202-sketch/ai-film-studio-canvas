# 阶段 6：配音与预演

## 目标

在花钱生成视频之前，用“首帧 + 声音 + 字幕”把整片时间线跑一遍。故事不成立、台词太长、情绪不到位，在这一步改最便宜。

## 配音流程

1. 从定稿剧本提取逐句台词，每句一个 `line_id`。
2. 每个角色先定一个音色方向：年龄感、音区、语速、口音、句尾习惯。
3. 先试关键句：情绪最高、最低、最日常各一句。
4. 逐句或按自然语义段生成，保留每句音频文件，方便替换。
5. 用实际音频时长回填分镜；超长的句子改词或加镜头，不要硬压语速。
6. 正式配音前锁定台词版本；后期改字会导致口型与字幕返工。

## 声线圣经

每个常驻说话人建立独立声线，不允许多人共用一条模糊参考。至少记录：`voice_id` / `character_id`、语言与口音、听感年龄、音色、音高、语速、气息、强度范围、情绪基线、经授权的 8–20 秒干净参考、麦克风/房间质感与响度目标。角色声线身份与混响分开记录，换场景的混响变化不能误判为变声。

## 多人对白：说话者与嘴型

每句台词记录 `speaker_id`、`source_type`（visible/offscreen/PA/phone）、`visible_mouth_owner`、`non_speaker_mouth_state`、`turn_order`、说话时动作和听者反应。常规可见对白只有一个嘴型主体；其他角色闭嘴、侧脸、背对、遮挡或虚焦。多人齐声喊口号是显式例外：镜头写 `mouth_mode: "chorus"` 才能让多个可见说话者同步动嘴，仍须句末闭合；不得用它掩盖多人各说各话。工作人员讲规则时必须由本人可见开口，或把声音绑定到可见广播设备/画外来源。错人开口、声线串角色、非说话者同步张嘴均为 P0，不能靠字幕修复。

多人对白按“说话者动作 → 台词 → 听者闭嘴反应 → 下一轮”编排。完整表演模式、参考音频绑定与音乐弧见 [performance-and-sound](performance-and-sound.md)。

## 本机零成本 TTS

Windows 自带中文音色：

- `Microsoft Huihui Desktop`：女声，通用旁白/中年女性。
- `Microsoft Kangkang Desktop`：男声，偏低沉，适合叙事。
- `Microsoft Yaoyao Desktop`：女声，偏年轻。

部分 Windows 会把 Kangkang 注册为“存在但不可选”。脚本会自动回退到可用的中文音色，并在 `voice-manifest.json` 标 `fallback: true`；正式片请换成已授权的男声，不要用女声硬配。

调用：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/build_voice.mjs --project "outputs/项目" --rate -2
```

脚本会读取 `02_script/script.json`，输出 `05_audio/voice/L001.mp3` 与 `voice-manifest.json`，并统一响度到 -16 LUFS。SAPI 只适合试配/保底；正式片优先用 `build_voice_api.mjs` 接有授权的音频 API，或用 MiniMax、ElevenLabs、真人配音替换同名文件。

## 云端音频 API（OpenAI 兼容）

需要稳定角色声线或更好的表演时，可以用 `build_voice_api.mjs` 接 OpenAI 兼容的 `/audio/speech` 接口。它不写死供应商、模型或音色；先列模型，再由用户选择，最后显式授权才计费。

项目配置文件默认是 `05_audio/voice-api.json`：

```json
{
  "base_url": "https://api.example.com/v1",
  "models_path": "models",
  "speech_path": "audio/speech",
  "voices_path": null,
  "model": "供应商的TTS模型ID",
  "voice": "默认音色ID",
  "default_speed": 1,
  "voices": [
    { "id": "voice-a", "label": "女主：克制、偏低" },
    { "id": "voice-b", "label": "男主：低沉、偏慢" }
  ],
  "voice_map": {
    "C01": "voice-a",
    "C02": "voice-b"
  },
  "instructions": ""
}
```

API key 只从环境变量读取，不写进配置文件、清单或日志：

```powershell
$env:VOICE_API_KEY = "<你的临时 key>"
# 也兼容 OPENAI_API_KEY / TTS_API_KEY
```

先看有哪些模型和音色，不产生生成费用：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/build_voice_api.mjs `
  --project "outputs/项目" --list-models

node .codex/skills/ai-film-studio-canvas/scripts/build_voice_api.mjs `
  --project "outputs/项目" --list-voices
```

用户选定模型和音色后，先 dry-run。没有 `--allow-paid` 时永远不调用生成接口：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/build_voice_api.mjs `
  --project "outputs/项目" `
  --model "选定的TTS模型" `
  --voice "选定的音色ID"
```

确认句数、字数和音色映射后正式生成：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/build_voice_api.mjs `
  --project "outputs/项目" `
  --model "选定的TTS模型" `
  --voice "选定的音色ID" `
  --use-performance `
  --allow-paid
```

默认每次最多 20 句、3000 字；超过会拒绝调用，先用 `--only L001,L002` 分批。`script.json` 中角色音色可用 `voice_id` 指定，也可以用 `--voice-map`。生成结果写入同名 `05_audio/voice/<line_id>.mp3`，并回写 `voice-manifest.json`，之后的 `build_timeline` 不需要改。

API 返回后统一用 ffmpeg 转成 48kHz 单声道 MP3、约 -16 LUFS。`performance` 只有在 `--use-performance` 时才作为 `instructions` 发送；供应商不支持该参数时会被拒绝，不能假装已经生效。

已生成 API 配音后，`auto_film` 检测到清单引擎为 API，会沿用音频而不调用本机 SAPI。若之后改了台词但没有重跑 API，`auto_film` 会停止并提示，避免本机 TTS 静默覆盖云端音频。也可以显式：

```powershell
node .codex/skills/ai-film-studio-canvas/scripts/auto_film.mjs `
  --project "outputs/项目" --no-voice
```

## 台词表字段

| 字段 | 说明 |
| --- | --- |
| line_id | `L001`，全片唯一 |
| character | 角色 ID |
| text | 实际朗读文本，不含表演说明 |
| performance | 导演指令：情绪、重音、停顿 |
| pronunciation | 多音字/数字/专名读法 |
| shot_id | 对应镜头 |
| audio_mode | OS/VO/正面/其他 |
| voice_id | 音色标识 |
| duration | 实际音频时长 |

## 表演指导

不要写“悲伤地读”。写可执行的调整：

- “前半句压低，说到‘算了’停半拍，尾音不上扬。”
- “笑着说完，但眼神不看他。”
- “把重音放在‘最后一次’，不要放在‘机会’。”

关键台词给两个方向：更克制 / 更爆发。让声音先演，再决定画面。

## 三种对白路线

| 路线 | 适用 | 注意 |
| --- | --- | --- |
| 画外音 + 反应 | 低成本、口型难匹配 | 标 `source_type: offscreen/phone/PA`，画面人物全程闭嘴；不要让闭嘴人物正面停留太久假装说话 |
| 原生音视频 | 模型支持且台词短，且本镜显式写 `native_dialogue: true` | 走 `lip_mode: native`；成片必须保留片段原声，检查台词准确度、音色稳定、口型 |
| 后期配音 + 可见开口 | 模型无原生音频，但镜头里的说话人必须被看见 | 走 `lip_mode: sync`；嘴型跟着配音节奏，句末闭合，不生成字幕 |
| 最终音频驱动口型 | 需要稳定角色声线、Ref2VA 支持音频参考 | 走 `lip_mode: audio-driven`；先锁音频，再做口型；换音轨要重查 |

口型模式由 `scripts/lib/lip-sync.mjs` 统一判定，四条提示词链路共用：首帧只要求“起始口型”，FL2VA 与 Ref2VA 按同一模式写嘴部开合，后期配音不再与画面对打。没有可靠口型能力时，优先把正面说话改成：背影/侧脸/听者反应/手部动作/画外音；这属于 `closed` 模式，不能一边写画外音、一边让人物对口型。

配音清单生成后，`05_audio/voice-manifest.json` 的每句 `duration` 就是口型窗口的真实长度。`prepare_video_tasks.mjs` 和 `plan_continuity.mjs` 会用它反过来卡 `shot.duration`：音轨超长直接阻断，不再等视频生成完才发现。

## 静帧预演

用 `render_film.mjs` 把首帧按分镜时长排成视频，带配音与字幕，不生成 AI 视频。检查：

- 前 3 秒是否看懂？
- 每 10 秒是否有新信息/局面变化？
- 台词是否有呼吸和反应时间？
- 证据/字幕是否来得及读？
- 结尾是否真的兑现？

预演版就是“动态分镜”（animatic）。它本身可以作为路线 B 的最终成片，也可以作为路线 A 的施工图。

## 声音层次

最终混音至少分四轨：

1. **对白**：最清楚，居中，-16 LUFS 基准。
2. **环境声**：房间底噪、街道、雨声；不要全程静音。
3. **动作音效**：关门、杯子、手机、脚步；只在关键动作点加，不要每切一刀都加。
4. **音乐**：对白下压到 -18～-22 dB；转折/兑现处再抬起。

用耳机和手机外放各听一遍。常见问题：音乐盖人声、爆音、底噪忽大忽小、静音突兀。

## 正式配音验收

逐句过一遍，不靠整体“感觉还行”：

- 读音：多音字、数字、缩写、人名地名。
- 文本：缺字、多字、串行、把表演说明读出来。
- 表演：重音位置、停顿长短、语气是否贴角色，语速是否被压得发飘。
- 一致性：同一角色跨场次音色、音量、底噪是否突变。
- 影响面：这句话改动后，是否要改口型、镜头长度或字幕断句。

输出一张修订清单：`line_id`、问题、修订朗读文本、单独表演说明、需调整的受支持参数、是否影响口型或剪辑长度、建议版本号。

没有实际音频时只检查文本与指令，不写成“已听验通过”。改完只替换对应 `line_id` 的文件，不整集重合成。

## 通过条件

- [ ] 每句台词有独立音频文件与时长
- [ ] 没有一句超出对应镜头时长
- [ ] 关键句有两种表演方向可比较
- [ ] 多音字/数字/专名已核对
- [ ] 静帧预演能讲清故事
- [ ] 对白、音乐、音效分轨可替换
- [ ] 口型路线已确定并写进分镜

## 常见错误

- 把表演说明读进 TTS 正文。
- 整集一次合成，发现一句错就要重做全部。
- 先做视频再配音，导致每句都对不上。
- 音乐全程同一音量，没有情绪起伏。
