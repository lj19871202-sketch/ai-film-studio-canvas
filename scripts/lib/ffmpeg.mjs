import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function fromPath(name) {
  const locator = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(locator, [name], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) return null;
  const first = result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first || null;
}

function executable(name) {
  return process.platform === "win32" ? `${name}.exe` : name;
}

export function toonflowDataRoots(env = process.env) {
  const roots = [env.TOONFLOW_DATA_DIR, env.TOONFLOW_HOME]
    .filter(Boolean)
    .map((root) => path.resolve(root));
  const localAppData = env.LOCALAPPDATA;
  const appData = env.APPDATA;
  if (process.platform === "win32") {
    for (const root of [localAppData, appData].filter(Boolean)) {
      roots.push(path.join(root, "toonflow"), path.join(root, "Toonflow"));
    }
    // Toonflow 可以装在任何盘；环境变量丢失时仍要能找到异盘安装。
    for (let code = 65; code <= 90; code += 1) {
      const drive = String.fromCharCode(code) + ":\\";
      if (!fs.existsSync(drive)) continue;
      roots.push(path.join(drive, "toonflow"), path.join(drive, "Toonflow"));
    }
  } else {
    roots.push(path.join(os.homedir(), ".toonflow"));
  }
  return [...new Set(roots)].flatMap((root) => [
    path.basename(root).toLowerCase() === "data" ? root : path.join(root, "data"),
    root,
  ]);
}

function toonflowBinary(name, env = process.env) {
  const binary = executable(name);
  for (const root of toonflowDataRoots(env)) {
    const candidates = [
      path.join(root, "ffmpeg", process.platform === "win32" ? "win32-x64" : `${process.platform}-${process.arch}`, binary),
      path.join(root, "ffmpeg", binary),
    ];
    for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
    const ffmpegDir = path.join(root, "ffmpeg");
    if (!fs.existsSync(ffmpegDir)) continue;
    for (const entry of fs.readdirSync(ffmpegDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(ffmpegDir, entry.name, binary);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function discoverMediaBinaries(env = process.env) {
  const ffmpeg = env.FFMPEG_PATH || env.FFMPEG || toonflowBinary("ffmpeg", env) || fromPath("ffmpeg");
  const sibling = ffmpeg && fs.existsSync(ffmpeg) ? path.join(path.dirname(ffmpeg), executable("ffprobe")) : null;
  const ffprobe = env.FFPROBE_PATH || env.FFPROBE || toonflowBinary("ffprobe", env) || sibling || fromPath("ffprobe");
  const result = { ffmpeg: null, ffprobe: null };
  for (const [key, candidate] of Object.entries({ ffmpeg, ffprobe })) {
    if (candidate && fs.existsSync(candidate)) result[key] = path.resolve(candidate);
  }
  return result;
}

export function findFfmpeg() {
  const candidate = discoverMediaBinaries().ffmpeg;
  if (candidate) return candidate;
  throw new Error(
    "找不到 ffmpeg。请设置 FFMPEG_PATH / TOONFLOW_DATA_DIR，或把 ffmpeg 加入 PATH。",
  );
}

export function findFfprobe(ffmpegPath = null) {
  const sibling = ffmpegPath
    ? path.join(path.dirname(ffmpegPath), executable("ffprobe"))
    : null;
  const candidates = [
    discoverMediaBinaries().ffprobe,
    sibling,
  ];
  const candidate = candidates.find((item) => item && fs.existsSync(item));
  if (candidate) return path.resolve(candidate);
  throw new Error(
    "找不到 ffprobe。请设置 FFPROBE_PATH / TOONFLOW_DATA_DIR，或把 ffprobe 加入 PATH。",
  );
}

export function run(bin, args, options = {}) {
  const spawnOptions = {
    cwd: options.cwd,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  };
  let result = spawnSync(bin, args, spawnOptions);
  if (
    result.status !== 0 &&
    args.includes("-filter_complex_script") &&
    /Unrecognized option 'filter_complex_script'/.test(result.stderr || "")
  ) {
    const retryArgs = [];
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === "-filter_complex_script") {
        retryArgs.push("-filter_complex", fs.readFileSync(args[i + 1], "utf8"));
        i += 1;
      } else {
        retryArgs.push(args[i]);
      }
    }
    result = spawnSync(bin, retryArgs, spawnOptions);
  }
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
