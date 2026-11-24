import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const FFMPEG_CANDIDATES = [
  process.env.FFMPEG_PATH,
  process.env.FFMPEG,
  "F:/toonflow/data/ffmpeg/win32-x64/ffmpeg.exe",
  "D:/软件/CapCut/9.2.0.3931/ffmpeg.exe",
  "C:/ffmpeg/bin/ffmpeg.exe",
].filter(Boolean);

const FFPROBE_CANDIDATES = [
  process.env.FFPROBE_PATH,
  process.env.FFPROBE,
  "F:/toonflow/data/ffmpeg/win32-x64/ffprobe.exe",
  "C:/ffmpeg/bin/ffprobe.exe",
].filter(Boolean);

function fromPath(name) {
  const result = spawnSync("where.exe", [name], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const first = result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first || null;
}

export function findFfmpeg() {
  for (const candidate of [...FFMPEG_CANDIDATES, fromPath("ffmpeg")]) {
    if (candidate && fs.existsSync(candidate)) return path.resolve(candidate);
  }
  throw new Error(
    "找不到 ffmpeg。请设置 FFMPEG_PATH，或把 ffmpeg 加入 PATH。",
  );
}

export function findFfprobe(ffmpegPath = null) {
  const sibling = ffmpegPath
    ? path.join(path.dirname(ffmpegPath), process.platform === "win32" ? "ffprobe.exe" : "ffprobe")
    : null;
  for (const candidate of [sibling, ...FFPROBE_CANDIDATES, fromPath("ffprobe")]) {
    if (candidate && fs.existsSync(candidate)) return path.resolve(candidate);
  }
  throw new Error(
    "找不到 ffprobe。请设置 FFPROBE_PATH，或把 ffprobe 加入 PATH。",
  );
}

export function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    cwd: options.cwd,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.status !== 0 && !options.allowFail) {
    const tail = `${result.stderr || ""}\n${result.stdout || ""}`.trim().slice(-4000);
    throw new Error(`命令失败：${bin}\n${args.join(" ")}\n\n${tail}`);
  }
  return result;
}

export function probe(file, ffprobePath) {
  const result = run(
    ffprobePath,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    { allowFail: true },
  );
  if (result.status !== 0) throw new Error(`ffprobe 读取失败：${file}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

export function probeDuration(file, ffprobePath) {
  const info = probe(file, ffprobePath);
  return Number(info.format?.duration || 0);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function parseArgs(argv) {
  const parsed = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "-?") {
      parsed.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      parsed._.push(token);
      continue;
    }
    const key = token.slice(2);
    // 片型由项目内容自动识别（project.json.auto_profile），不提供
    // `--profile` 手工指定或跳过入口。这里直接拒绝，避免任何脚本
    // 静默接受一个会改变闸门强制的参数。
    if (
      key === "profile" ||
      key.startsWith("profile=") ||
      key.startsWith("profile-")
    ) {
      console.error(
        "不支持 --profile：片型由项目内容自动识别（project.json.auto_profile），不能手工指定或跳过。",
      );
      process.exit(1);
    }
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      parsed[key] = next;
      i += 1;
    } else {
      parsed[key] = true;
    }
  }
  return parsed;
}

export function assertInside(base, target) {
  const root = path.resolve(base);
  const resolved = path.resolve(target);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`拒绝操作项目目录之外的路径：${resolved}`);
  }
}
