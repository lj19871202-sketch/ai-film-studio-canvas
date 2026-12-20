#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import {
  ensureDir,
  findFfmpeg,
  findFfprobe,
  parseArgs,
  probeDuration,
} from "./lib/ffmpeg.mjs";
import { isPaidAllowed } from "./lib/budget.mjs";

const args = parseArgs(process.argv.slice(2));
for (const flag of [
  "project",
  "config",
  "script",
  "out",
  "only",
  "episode",
  "base-url",
  "model",
  "voice",
  "voice-map",
  "speed",
  "format",
  "instructions",
  "cap-lines",
  "cap-chars",
]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
if (args.help || !args.project) {
  console.error(`用法：node scripts/build_voice_api.mjs --project <项目目录> [选项]

通过 OpenAI 兼容的 /audio/speech 接口逐句生成配音。默认只做 dry-run，
必须显式加 --allow-paid 才发起付费请求。

  --config <文件>       默认 05_audio/voice-api.json
  --base-url <url>      API 根地址，如 https://api.example.com/v1
  --model <id>          TTS 模型 ID
  --voice <id>          默认音色 ID
  --voice-map <json>    角色/台词到音色的映射，JSON 字符串或文件
  --speed <数值>        默认语速，0.25–4
  --format <格式>       请求格式，默认 mp3
  --instructions <文本> 可选表演指令；仅供应商支持时使用
  --use-performance     把 script.json 的 performance 作为 instructions
  --episode <集数>      只处理该集台词
  --only <L001,L002>    只处理指定台词
  --out <目录>          默认 05_audio/voice
  --cap-lines <数量>    单次最多生成句数，默认 20
  --cap-chars <数量>    单次最多字符数，默认 3000
  --list-models         只列出 /models 返回的模型，不计费
  --list-voices         列出配置或 voices_path 返回的音色
  --dry-run             只写任务清单，不调用生成接口
  --allow-paid          确认调用付费音频接口
  --force               覆盖已有同名音频
  --keep-raw            保留供应商返回的原始音频

API key 只从环境变量读取：VOICE_API_KEY、OPENAI_API_KEY 或 TTS_API_KEY。
配置文件不保存 key。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const configFile = path.resolve(project, args.config || "05_audio/voice-api.json");
const scriptFile = path.resolve(project, args.script || "02_script/script.json");
const outDir = path.isAbsolute(String(args.out || ""))
  ? String(args.out)
  : path.join(project, args.out || "05_audio/voice");
const manifestFile = path.join(project, "05_audio/voice-manifest.json");
const jobsFile = path.join(project, "05_audio/voice-api-jobs.json");
const acceptanceFile = path.join(project, "05_audio/voice-api-acceptance.md");

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    console.error(`JSON 解析失败：${file}\n${error.message}`);
    process.exit(1);
  }
}

const config = readJson(configFile, {});
const script = readJson(scriptFile, null);
if (!script) {
  console.error(`找不到剧本：${scriptFile}`);
  process.exit(1);
}
const lines = Array.isArray(script) ? script : script.lines;
if (!Array.isArray(lines)) {
  console.error("script.json 需要是数组，或带 lines 数组的对象。");
  process.exit(1);
}

const baseUrl = String(
  args["base-url"] || process.env.VOICE_API_BASE_URL || config.base_url || "",
).replace(/\/+$/, "");
if (!baseUrl) {
  console.error(
    `缺少 API 根地址。用 --base-url、VOICE_API_BASE_URL，或在 ${configFile} 写 "base_url"。`,
  );
  process.exit(1);
}

const apiKey =
  process.env.VOICE_API_KEY ||
  process.env.OPENAI_API_KEY ||
  process.env.TTS_API_KEY ||
  "";
const headers = {
  ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
};

function apiUrl(key, fallback) {
  const rel = String(config[key] || fallback).replace(/^\/+/, "");
  return `${baseUrl}/${rel}`;
}

async function fetchResponse(url, options = {}, label = "API") {
  const attempts = 3;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Number(process.env.VOICE_API_TIMEOUT_MS || 180000),
    );
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (response.status === 429 || response.status >= 500) {
        const detail = (await response.text()).slice(0, 800);
        lastError = new Error(`${label} HTTP ${response.status}: ${detail}`);
        if (attempt < attempts) {
          await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 1500 : 4000));
          continue;
        }
        throw lastError;
      }
      return response;
    } catch (error) {
      if (error.name === "AbortError") {
        lastError = new Error(`${label} 超过 ${Math.round(Number(process.env.VOICE_API_TIMEOUT_MS || 180000) / 1000)}s 未返回。`);
      } else {
        lastError = error;
      }
      if (attempt < attempts && !String(lastError.message).startsWith(`${label} HTTP 4`)) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 1500 : 4000));
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error(`${label} 请求失败`);
}

function printVoice(item) {
  if (typeof item === "string") return item;
  return [item.id || item.voice_id || item.name, item.label || item.description]
    .filter(Boolean)
    .join(" · ");
}

if (args["list-models"]) {
  const response = await fetchResponse(
    apiUrl("models_path", "models"),
    { headers },
    "模型列表",
  );
  if (!response.ok) {
    console.error(`模型列表请求失败：HTTP ${response.status}\n${(await response.text()).slice(0, 1200)}`);
    process.exit(1);
  }
  const payload = await response.json();
  const models = Array.isArray(payload) ? payload : payload.data || payload.models || [];
  console.log(`模型接口：${apiUrl("models_path", "models")}`);
  if (!models.length) {
    console.log("接口没有返回模型。请向供应商确认 TTS 模型 ID 后用 --model 显式指定。");
  } else {
    for (const item of models) {
      const id = typeof item === "string" ? item : item.id || item.model || item.name;
      if (id) console.log(`- ${id}`);
    }
    console.log("注意：模型接口不一定标注音频能力；确认支持 speech 后再生成。");
  }
  process.exit(0);
}

if (args["list-voices"]) {
  let voices = Array.isArray(config.voices) ? config.voices : [];
  if (!voices.length && config.voices_path) {
    const response = await fetchResponse(
      apiUrl("voices_path", String(config.voices_path)),
      { headers },
      "音色列表",
    );
    if (!response.ok) {
      console.error(`音色列表请求失败：HTTP ${response.status}\n${(await response.text()).slice(0, 1200)}`);
      process.exit(1);
    }
    const payload = await response.json();
    voices = Array.isArray(payload) ? payload : payload.data || payload.voices || [];
  }
  if (!voices.length) {
    console.log("没有配置音色列表。请在 voice-api.json 的 voices 数组写可选音色，或用 --voice 显式指定。");
  } else {
    for (const item of voices) console.log(`- ${printVoice(item)}`);
  }
  process.exit(0);
}

const defaultModel = String(args.model || config.model || "");
if (!defaultModel) {
  console.error(
    `缺少 TTS 模型。先运行 --list-models，再把选中的模型写到 --model 或 ${configFile} 的 "model"。`,
  );
  process.exit(1);
}

function parseVoiceMap(value) {
  if (!value) return config.voice_map || {};
  const file = path.isAbsolute(String(value))
    ? String(value)
    : path.resolve(project, String(value));
  const raw = fs.existsSync(file)
    ? fs.readFileSync(file, "utf8")
    : String(value);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
      throw new Error("必须是 JSON 对象");
    }
    return parsed;
  } catch (error) {
    console.error(`--voice-map 解析失败：${error.message}`);
    process.exit(1);
  }
}

const voiceMap = parseVoiceMap(args["voice-map"]);
const defaultVoice = String(args.voice || config.voice || "");
const defaultSpeed = Number(args.speed ?? config.default_speed ?? 1);
if (!Number.isFinite(defaultSpeed) || defaultSpeed < 0.25 || defaultSpeed > 4) {
  console.error(`--speed 必须在 0.25–4 之间，收到 "${args.speed ?? config.default_speed}"。`);
  process.exit(1);
}
const format = String(args.format || config.format || "mp3").toLowerCase();
if (!["mp3", "wav", "opus", "aac", "flac"].includes(format)) {
  console.error(`--format 不支持 "${format}"。可用：mp3 / wav / opus / aac / flac。`);
  process.exit(1);
}

const episode = args.episode === undefined ? null : Number(args.episode);
if (episode !== null && (!Number.isInteger(episode) || episode < 1)) {
  console.error(`--episode 必须是正整数，收到 "${args.episode}"。`);
  process.exit(1);
}
const only = args.only ? new Set(String(args.only).split(",").map((item) => item.trim()).filter(Boolean)) : null;
const force = Boolean(args.force);
const allowPaid = Boolean(args["allow-paid"]);
const dryRun = Boolean(args["dry-run"]) || !allowPaid;
const usePerformance = Boolean(args["use-performance"]);
const capLines = Number(args["cap-lines"] ?? 20);
const capChars = Number(args["cap-chars"] ?? 3000);
if (!Number.isInteger(capLines) || capLines < 1) {
  console.error(`--cap-lines 必须是正整数，收到 "${args["cap-lines"]}"。`);
  process.exit(1);
}
if (!Number.isInteger(capChars) || capChars < 1) {
  console.error(`--cap-chars 必须是正整数，收到 "${args["cap-chars"]}"。`);
  process.exit(1);
}

const selectedLines = lines.filter((line) => {
  if (!line?.line_id || !line?.text) return false;
  if (only && !only.has(line.line_id)) return false;
  if (
    episode !== null &&
    line.episode_id !== undefined &&
    Number(line.episode_id) !== episode
  ) {
    return false;
  }
  return true;
});
if (only) {
  const found = new Set(selectedLines.map((line) => line.line_id));
  const missing = [...only].filter((id) => !found.has(id));
  if (missing.length) {
    console.error(`--only 中这些 line_id 不存在或没有 text：${missing.join(", ")}`);
    process.exit(1);
  }
}

const planned = [];
const skipped = [];
for (const line of selectedLines) {
  const target = path.join(outDir, `${line.line_id}.mp3`);
  const voice = String(
    voiceMap[line.line_id] ||
      voiceMap[line.character] ||
      line.voice_id ||
      line.api_voice ||
      defaultVoice ||
      "",
  );
  if (!voice) {
    console.error(
      `${line.line_id}: 缺少 API 音色。用 --voice、--voice-map，或在 script.json 写 voice_id。`,
    );
    process.exit(1);
  }
  const speed = Number(line.speed ?? defaultSpeed);
  if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) {
    console.error(`${line.line_id}: speed 必须在 0.25–4 之间，收到 "${line.speed}"。`);
    process.exit(1);
  }
  const instructions = String(
    line.api_instructions ||
      (usePerformance ? line.performance || "" : "") ||
      args.instructions ||
      config.instructions ||
      "",
  ).trim();
  if (fs.existsSync(target) && !force) {
    skipped.push({ line, target, voice, speed, instructions });
  } else {
    planned.push({
      line_id: line.line_id,
      episode_id: line.episode_id ?? null,
      character: line.character || null,
      text: String(line.text).replace(/\r?\n/g, " "),
      voice,
      speed,
      instructions,
      model: defaultModel,
      target,
    });
  }
}

const totalChars = planned.reduce((sum, job) => sum + job.text.length, 0);
if (planned.length > capLines) {
  console.error(
    `本次将生成 ${planned.length} 句，超过 --cap-lines ${capLines}。先用 --only 分批，或显式提高上限。`,
  );
  process.exit(2);
}
if (totalChars > capChars) {
  console.error(
    `本次台词共 ${totalChars} 字，超过 --cap-chars ${capChars}。分批生成，或显式提高上限。`,
  );
  process.exit(2);
}

const projectConfig = readJson(path.join(project, "00_producer/project.json"), {});
if (!dryRun && !isPaidAllowed(projectConfig.budget)) {
  console.error(
    "项目未授权付费生成：00_producer/project.json 的 budget.paid_allowed 为 false。先完成付费授权，再运行。",
  );
  process.exit(1);
}

ensureDir(outDir);
ensureDir(path.dirname(jobsFile));
const jobPlan = {
  generated_at: new Date().toISOString(),
  project,
  endpoint: apiUrl("speech_path", "audio/speech"),
  model: defaultModel,
  format,
  dry_run: dryRun,
  cap_lines: capLines,
  cap_chars: capChars,
  planned_count: planned.length,
  planned_chars: totalChars,
  skipped_existing: skipped.map((item) => item.line.line_id),
  jobs: planned.map((job) => ({
    line_id: job.line_id,
    character: job.character,
    voice: job.voice,
    speed: job.speed,
    chars: job.text.length,
    instructions: job.instructions || null,
    target: path.relative(project, job.target).replaceAll("\\", "/"),
  })),
};
fs.writeFileSync(jobsFile, `${JSON.stringify(jobPlan, null, 2)}\n`, "utf8");

console.log(`API：${apiUrl("speech_path", "audio/speech")}`);
console.log(`模型：${defaultModel}`);
console.log(`待生成：${planned.length} 句 / ${totalChars} 字；已有并跳过：${skipped.length} 句`);
console.log(`上限：${capLines} 句 / ${capChars} 字`);
for (const job of planned) {
  console.log(`- ${job.line_id}｜${job.character || "未标角色"}｜${job.voice}｜${job.text.length} 字`);
}
if (!planned.length) {
  console.log("没有需要新生成的台词。");
  process.exit(0);
}
if (dryRun) {
  console.log(`\n演练模式：未调用生成接口。任务清单：${jobsFile}`);
  console.log("确认模型、音色、台词和数量后，加 --allow-paid 正式生成。");
  process.exit(0);
}

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const previousManifest = readJson(manifestFile, null);
const previousLines = new Map(
  (previousManifest?.lines || [])
    .filter((item) => item?.line_id && item?.file)
    .map((item) => [item.line_id, item]),
);
const currentIds = new Set(lines.map((line) => line.line_id).filter(Boolean));
const results = [];

function saveManifest(problems = []) {
  const merged = new Map(
    [...previousLines.entries()].filter(([id]) => currentIds.has(id)),
  );
  for (const item of results) {
    const line = lines.find(entry => entry.line_id === item.line_id);
    const line_sha256 = item.skipped || !line ? previousLines.get(item.line_id)?.line_sha256 : crypto.createHash("sha256").update(JSON.stringify(line)).digest("hex");
    merged.set(item.line_id, { ...item, line_sha256 });
  }
  const apiGenerated = results.some(
    (item) => item.provider === "openai-compatible-tts",
  );
  const mixedProvenance = [...merged.values()].some(
    (item) => item.provider !== "openai-compatible-tts",
  );
  const manifest = {
    generated_at: new Date().toISOString(),
    script_sha256: crypto.createHash("sha256").update(fs.readFileSync(scriptFile)).digest("hex"),
    engine: apiGenerated
      ? "OpenAI-compatible TTS API"
      : previousManifest?.engine || "Existing audio files",
    endpoint: apiGenerated
      ? apiUrl("speech_path", "audio/speech")
      : previousManifest?.endpoint || null,
    model: apiGenerated ? defaultModel : previousManifest?.model || null,
    total_lines: lines.length,
    generated: merged.size,
    mixed_provenance: mixedProvenance,
    problems,
    lines: [...merged.values()]
      .sort((a, b) => String(a.line_id).localeCompare(String(b.line_id)))
      .map((item) => ({
        ...item,
        sha256: item.file && fs.existsSync(path.resolve(project, item.file))
          ? crypto.createHash("sha256").update(fs.readFileSync(path.resolve(project, item.file))).digest("hex")
          : null,
      })),
  };
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function downloadAudio(job, rawFile) {
  const response = await fetchResponse(
    apiUrl("speech_path", "audio/speech"),
    {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: job.model,
        input: job.text,
        voice: job.voice,
        response_format: format,
        speed: job.speed,
        ...(job.instructions ? { instructions: job.instructions } : {}),
      }),
    },
    `${job.line_id} 配音`,
  );
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1200);
    throw new Error(`${job.line_id}: HTTP ${response.status} ${detail}`);
  }
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    const payload = await response.json();
    const candidate =
      payload.audio ||
      payload.b64_json ||
      payload.data?.[0]?.b64_json ||
      payload.data?.[0]?.audio;
    const remoteUrl =
      payload.url ||
      payload.data?.[0]?.url;
    if (candidate) {
      const base64 = String(candidate).replace(/^data:[^;]+;base64,/, "");
      fs.writeFileSync(rawFile, Buffer.from(base64, "base64"));
      return;
    }
    if (remoteUrl) {
      const audioResponse = await fetchResponse(String(remoteUrl), {}, `${job.line_id} 音频下载`);
      if (!audioResponse.ok) {
        throw new Error(`${job.line_id}: 音频 URL 下载失败 HTTP ${audioResponse.status}`);
      }
      fs.writeFileSync(rawFile, Buffer.from(await audioResponse.arrayBuffer()));
      return;
    }
    throw new Error(`${job.line_id}: JSON 响应里没有 audio/base64/url 字段`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error(`${job.line_id}: API 返回了空音频`);
  fs.writeFileSync(rawFile, buffer);
}

for (const job of planned) {
  const rawFile = path.join(outDir, `${job.line_id}.src.${format}`);
  try {
    console.log(`生成 ${job.line_id}（${job.voice}）…`);
    await downloadAudio(job, rawFile);
    const convert = spawnSync(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        rawFile,
        "-af",
        "highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11",
        "-ar",
        "48000",
        "-ac",
        "1",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        job.target,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    if (convert.status !== 0) {
      throw new Error(`${job.line_id}: ffmpeg 转换失败 ${convert.stderr}`);
    }
    const duration = Number(probeDuration(job.target, ffprobe).toFixed(2));
    results.push({
      line_id: job.line_id,
      file: path.relative(project, job.target).replaceAll("\\", "/"),
      duration,
      voice: job.voice,
      model: job.model,
      chars: job.text.length,
      provider: "openai-compatible-tts",
      instructions: job.instructions || null,
      skipped: null,
    });
    saveManifest();
    if (!args["keep-raw"]) fs.rmSync(rawFile, { force: true });
    console.log(`  ✓ ${duration.toFixed(2)}s`);
  } catch (error) {
    if (!args["keep-raw"]) fs.rmSync(rawFile, { force: true });
    const problems = [String(error.message)];
    saveManifest(problems);
    console.error(error.message);
    process.exit(1);
  }
}

for (const item of skipped) {
  const duration = Number(probeDuration(item.target, ffprobe).toFixed(2));
  const previous = previousLines.get(item.line.line_id);
  results.push({
    line_id: item.line.line_id,
    file: path.relative(project, item.target).replaceAll("\\", "/"),
    duration,
    voice: previous?.voice || null,
    model: previous?.model || null,
    chars: String(item.line.text).length,
    provider: previous?.provider || "existing-unknown",
    instructions: previous?.instructions || null,
    skipped: "exists",
  });
}
saveManifest();

const rows = results
  .sort((left, right) => String(left.line_id).localeCompare(String(right.line_id)))
  .map((item) => {
    const line = lines.find((entry) => entry.line_id === item.line_id) || {};
    const text = String(line.text || "").replace(/\r?\n/g, " ").replaceAll("|", "\\|");
    return `| ${item.line_id} | ${line.character || ""} | ${text} | ${item.duration} | ${item.voice} | ${item.model} |  |  |  |`;
  });
fs.writeFileSync(
  acceptanceFile,
  [
    "# API 配音验收表",
    "",
    "逐句试听后填写；没有实际试听，不得写“已听验通过”。",
    "",
    "| line_id | 角色 | 台词 | 时长(s) | 音色 | 模型 | 读音/缺字 | 表演/底噪 | 修订 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n"),
  "utf8",
);

const totalSeconds = results.reduce((sum, item) => sum + item.duration, 0);
console.log(`\n已生成 ${planned.length} 句，跳过 ${skipped.length} 句，合计 ${totalSeconds.toFixed(1)} 秒。`);
console.log(`清单：${manifestFile}`);
console.log(`验收表：${acceptanceFile}`);
console.log("下一步：node scripts/auto_film.mjs --project <项目> --no-voice");
