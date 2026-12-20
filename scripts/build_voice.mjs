#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ensureDir, findFfmpeg, findFfprobe, parseArgs, probeDuration } from "./lib/ffmpeg.mjs";
import crypto from "node:crypto";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/build_voice.mjs --project <项目目录> [选项]

用本机 TTS 逐句配音，按 script.json 的台词生成 05_audio/voice/<line_id>.mp3。
不调用云 API、不产生接口费用。

  --script <路径>   剧本文件，默认 02_script/script.json
  --out <目录>      输出目录，默认 05_audio/voice
  --only <ID,ID>    只处理指定台词
  --rate <数值>     默认语速偏移
  --volume <数值>   默认音量，默认 100
  --force           已有音频也重新生成
  --keep            保留中间文件
  --debug           打印 TTS 命令细节`);
  process.exit(0);
}
for (const flag of ["script", "out", "only", "rate", "volume"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}
const project = path.resolve(args.project || ".");
const scriptFile = path.resolve(project, args.script || "02_script/script.json");
// 与 build_timeline 的 --timeline 一致：相对路径按项目根解析，绝对路径原样用。
const outDir = path.isAbsolute(String(args.out || ""))
  ? String(args.out)
  : path.join(project, args.out || "05_audio/voice");

if (!fs.existsSync(scriptFile)) {
  console.error(`找不到剧本文件：${scriptFile}`);
  process.exit(1);
}

const script = JSON.parse(fs.readFileSync(scriptFile, "utf8").replace(/^\uFEFF/, ""));
const lines = Array.isArray(script) ? script : script.lines;
if (!Array.isArray(lines) || lines.length === 0) {
  console.error("script.json 需要是非空数组，或带 lines 数组的对象");
  process.exit(1);
}

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
ensureDir(outDir);

const only = args.only ? new Set(String(args.only).split(",").map((item) => item.trim())) : null;
const rate = Number(args.rate || 0);
const volume = Number(args.volume || 100);
const force = Boolean(args.force);
const ffmpegDir = path.dirname(ffmpeg);
const results = [];
const problems = [];
const jobsFile = path.join(project, "05_audio", "voice-jobs.json");
ensureDir(path.dirname(jobsFile));
const jobs = lines
  .filter((line) => line?.text && line?.line_id && (!only || only.has(line.line_id)))
  .map((line) => ({
    line_id: line.line_id,
    text: String(line.text).replace(/\r?\n/g, " "),
    voice: line.voice || "Microsoft Huihui Desktop",
    rate: Number(line.rate ?? rate ?? 0),
    volume: Number(line.volume ?? volume ?? 100),
    output: path.join(outDir, `${line.line_id}.wav`),
  }));
if (jobs.length === 0) {
  const known = lines.filter((line) => line?.line_id).map((line) => line.line_id);
  if (only) {
    const matched = new Set(jobs.map((job) => job.line_id));
    const missed = [...only].filter((id) => !matched.has(id));
    console.error(
      `--only 没有匹配到任何台词：${missed.join(", ") || String(args.only)}。` +
        `script.json 现有 line_id：${known.join(", ") || "（无）"}`,
    );
  } else {
    console.error("script.json 里没有可配音的台词（需要 line_id 与非空 text）。");
  }
  process.exit(1);
}

// 部分匹配也要说清楚：--only L001,L404 只生成 L001 时，L404 会被静默跳过，
// 后续分镜仍引用 L404，一直到渲染才报缺音频。
if (only) {
  const matched = new Set(jobs.map((job) => job.line_id));
  const missed = [...only].filter((id) => !matched.has(id));
  if (missed.length) {
    console.error(
      `--only 里这些 line_id 在 script.json 中不存在或没有 text：${missed.join(", ")}。` +
        `\n现有可配音 line_id：${[...matched].join(", ")}`,
    );
    process.exit(1);
  }
}
fs.writeFileSync(jobsFile, JSON.stringify(jobs, null, 2), "utf8");

const ps = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Speech",
  `$ffmpegDir=${JSON.stringify(ffmpegDir)}`,
  "$env:PATH = $ffmpegDir + ';' + $env:PATH",
  `$jobsFile=${JSON.stringify(jobsFile)}`,
  "$rawFile = Get-Content -Raw -Encoding UTF8 $jobsFile",
  "$jobs = $rawFile | ConvertFrom-Json",
  "if ($jobs -isnot [System.Array]) { $jobs = @($jobs) }",
  "$utf8 = New-Object System.Text.UTF8Encoding($false)",
  "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
  "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
  "$results = @()",
  "foreach ($job in $jobs) {",
  "  $fallback = $false",
  "  $mp3 = [System.IO.Path]::ChangeExtension([string]$job.output, '.mp3')",
  "  try {",
  "    if ((Test-Path $mp3) -and -not $env:VOICE_FORCE) { $results += [pscustomobject]@{ line_id=$job.line_id; output=$mp3; voice=$job.voice; skipped='exists' }; continue }",
  "    try { $s.SelectVoice([string]$job.voice) } catch { $zh = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1; if (-not $zh) { throw '没有可用的中文音色' }; $s.SelectVoice($zh.VoiceInfo.Name); $fallback = $true }",
  "    $s.Rate = [int]$job.rate",
  "    $s.Volume = [int]$job.volume",
  "    $s.SetOutputToWaveFile($job.output, $fmt)",
  "    $s.Speak($job.text)",
  "    $s.SetOutputToNull()",
  "    $results += [pscustomobject]@{ line_id=$job.line_id; output=$job.output; voice=$s.Voice.Name; requested=$job.voice; fallback=$fallback; skipped=$null }",
  "  } catch {",
  "    $results += [pscustomobject]@{ line_id=$job.line_id; error=$_.Exception.Message }",
  "  }",
  "}",
  "$s.Dispose()",
  "$json = $results | ConvertTo-Json -Compress",
  "[System.IO.File]::WriteAllText($env:VOICE_RESULT_FILE, $json, $utf8)",
  "Write-Output '<<<VOICE_RESULTS>>>'",
].join("\n");

if (force) process.env.VOICE_FORCE = "1";
const resultFile = path.join(project, "05_audio", "voice-result.json");
fs.rmSync(resultFile, { force: true });
// Windows PowerShell 5.1 的 SAPI 看不到部分中文男声（如 Kangkang），
// PowerShell 7 能看到同一台机器上的完整音色列表。优先用 pwsh。
const psProbe = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], {
  encoding: "utf8",
  windowsHide: true,
});
const psExe = psProbe.status === 0 ? "pwsh" : "powershell.exe";
const result = spawnSync(
  psExe,
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
  {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      VOICE_FORCE: force ? "1" : "",
      VOICE_RESULT_FILE: resultFile,
    },
  },
);

if (result.status !== 0) {
  console.error(result.stderr || result.stdout);
  process.exit(1);
}
if (args.debug) {
  console.log("--- PowerShell stdout ---");
  console.log(result.stdout);
  console.log("--- PowerShell stderr ---");
  console.log(result.stderr);
}

let parsed = [];
try {
  if (!fs.existsSync(resultFile)) throw new Error("PowerShell 没有写出 voice-result.json");
  parsed = JSON.parse(fs.readFileSync(resultFile, "utf8").replace(/^\uFEFF/, ""));
  parsed = Array.isArray(parsed) ? parsed : [parsed];
} catch {
  console.error(`无法解析语音合成结果：\n${result.stdout}`);
  process.exit(1);
}

for (const item of parsed) {
  if (item.error) {
    problems.push(`${item.line_id}: ${item.error}`);
    continue;
  }
  const mp3 = String(item.output).replace(/\.wav$/i, ".mp3");
  if (item.skipped && fs.existsSync(mp3)) {
    results.push({
      line_id: item.line_id,
      file: path.relative(project, mp3).replaceAll("\\", "/"),
      duration: Number(probeDuration(mp3, ffprobe).toFixed(2)),
      voice: item.voice || lines.find((line) => line.line_id === item.line_id)?.voice || "Microsoft Huihui Desktop",
      requested_voice: item.requested || null,
      fallback: Boolean(item.fallback),
      skipped: "exists",
    });
    continue;
  }
  if (!fs.existsSync(item.output)) {
    problems.push(`${item.line_id}: 未生成文件`);
    continue;
  }
  const wav = `${item.output}.src.wav`;
  fs.renameSync(item.output, wav);
  const convert = spawnSync(
    ffmpeg,
    ["-y", "-hide_banner", "-loglevel", "error", "-i", wav, "-af", "highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", mp3],
    { encoding: "utf8", windowsHide: true },
  );
  if (convert.status !== 0) {
    problems.push(`${item.line_id}: ffmpeg 转换失败 ${convert.stderr}`);
    continue;
  }
  results.push({
    line_id: item.line_id,
    file: path.relative(project, mp3).replaceAll("\\", "/"),
    duration: Number(probeDuration(mp3, ffprobe).toFixed(2)),
    voice: item.voice || lines.find((line) => line.line_id === item.line_id)?.voice || "Microsoft Huihui Desktop",
    requested_voice: item.requested || null,
    fallback: Boolean(item.fallback),
    skipped: item.skipped || null,
  });
  if (item.fallback) {
    console.warn(
      `${item.line_id}: 音色 "${item.requested}" 不可用，已回退到 "${item.voice}"。正式片请换用已授权音色。`,
    );
  }
  if (!args.keep) fs.rmSync(wav, { force: true });
}

const manifestFile = path.join(project, "05_audio", "voice-manifest.json");
const previousManifest = fs.existsSync(manifestFile)
  ? JSON.parse(fs.readFileSync(manifestFile, "utf8").replace(/^\uFEFF/, ""))
  : null;
for (const item of results) {
  const line = lines.find(entry => entry.line_id === item.line_id);
  if (item.skipped) item.line_sha256 = previousManifest?.lines?.find(entry => entry.line_id === item.line_id)?.line_sha256;
  else if (line) item.line_sha256 = crypto.createHash("sha256").update(JSON.stringify(line)).digest("hex");
}
const mergedLines = only
  ? [
      ...(previousManifest?.lines || []).filter((line) => !only.has(line.line_id)),
      ...results,
    ].sort((a, b) => String(a.line_id).localeCompare(String(b.line_id)))
  : results;
const manifest = {
  generated_at: new Date().toISOString(),
  engine: "Windows SAPI (System.Speech)",
  script_sha256: crypto.createHash("sha256").update(fs.readFileSync(scriptFile)).digest("hex"),
  total_lines: lines.length,
  generated: mergedLines.length,
  problems,
  lines: mergedLines.map((item) => ({
    ...item,
    sha256: item.file && fs.existsSync(path.resolve(project, item.file))
      ? crypto.createHash("sha256").update(fs.readFileSync(path.resolve(project, item.file))).digest("hex")
      : null,
  })),
};
fs.writeFileSync(
  manifestFile,
  JSON.stringify(manifest, null, 2),
  "utf8",
);

const acceptanceFile = path.join(project, "05_audio", "voice-acceptance.md");
if (!only && (force || !fs.existsSync(acceptanceFile))) {
  const rows = results.map((item) => {
    const line = lines.find((entry) => entry.line_id === item.line_id) || {};
    const text = String(line.text || "").replace(/\r?\n/g, " ").replaceAll("|", "\\|");
    return `| ${item.line_id} | ${line.character || ""} | ${text} | ${item.duration} |  |  |  |  |  |`;
  });
  const body = [
    "# 正式配音验收表",
    "",
    "逐句试听后填写；没有实际音频时只检查文本与指令，不写“已听验通过”。",
    "",
    "| line_id | 角色 | 台词 | 时长(s) | 读音/缺字 | 表演 | 底噪/音量 | 影响口型或剪辑 | 修订 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
  fs.writeFileSync(acceptanceFile, body, "utf8");
}

const totalSeconds = results.reduce((sum, item) => sum + item.duration, 0);
const skippedCount = results.filter((item) => item.skipped).length;
const madeCount = results.length - skippedCount;
const skipNote = skippedCount ? `，跳过 ${skippedCount} 句已有音频` : "";
console.log(`已生成 ${madeCount} 句${skipNote}，合计 ${totalSeconds.toFixed(1)} 秒 → ${outDir}`);
if (problems.length) {
  console.warn(`有 ${problems.length} 个问题：`);
  for (const problem of problems) console.warn(`- ${problem}`);
}
