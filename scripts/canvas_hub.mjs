#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { episodeScope } from "./lib/episode-scope.mjs";
import { CanvasRuntime, readJson } from "./lib/canvas-runtime.mjs";
import { findFfprobe, parseArgs, probeDuration } from "./lib/ffmpeg.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log("用法：node scripts/canvas_hub.mjs --project <项目> --build-plugin [--install-plugin]\n构建使用纯 ASCII 临时工作区；--install-plugin 会请求 Toonflow 安装确认，默认只构建。");
  process.exit(args.project ? 0 : 1);
}
const project = path.resolve(String(args.project));
const scope = episodeScope(project, args.episode);
const runtime = new CanvasRuntime({ project, skillDir });
const target = await runtime.openCanvas();
const workspace = runtime.state.canvas.workspace;
const config = readJson(path.join(project, "00_producer/project.json"), {});

if (args["sync-delivery"]) {
  const types = (await runtime.client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, target)).availableNodeTypes || [];
  const videoType = types.find((item) => item.label === "视频" || item.type.endsWith("videoNode"))?.type;
  const audioType = types.find((item) => item.label === "音频" || item.type.endsWith("audioNode"))?.type;
  const textType = types.find((item) => item.label === "文本" || item.type.endsWith("textNode"))?.type;
  const imageType = types.find((item) => item.label === "图片" || item.type.endsWith("imageNode"))?.type;
  if (!videoType || !audioType || !textType || !imageType) throw new Error("当前画布缺少视频、音频、文本或图片节点。");
  const created = [];
  const offset = scope ? (Number(scope.id.slice(1)) - 1) * 640 : 0;
  const prefix = scope ? scope.id + " · " : "";
  const folder = scope ? "07_delivery/episodes/" + scope.id : "07_delivery";
  const copy = (source, relative) => {
    const destination = path.join(workspace, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (!fs.existsSync(destination) || !fs.readFileSync(source).equals(fs.readFileSync(destination))) fs.copyFileSync(source, destination);
    return relative.replaceAll("\\", "/");
  };
  const deliveryFiles = scope ? [{ name: scope.id + ".mp4" }, ...["publish-kit.md", "subtitles.srt", "subtitles.ass", "qc-report.md", "audio-qc.json", "content-acceptance.json"].map(name => ({ name: "episodes/" + scope.id + "/" + name }))] : fs.readdirSync(path.join(project, "07_delivery"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(mp4|srt|jpe?g|png|md)$/i.test(entry.name));
  const episodeDir = path.join(project, "07_delivery/episodes");
  if (!scope && fs.existsSync(episodeDir)) {
    for (const episode of fs.readdirSync(episodeDir, { withFileTypes: true })) {
      if (!episode.isDirectory()) continue;
      for (const entry of fs.readdirSync(path.join(episodeDir, episode.name), { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".mp4")) deliveryFiles.push({ name: `episodes/${episode.name}/${entry.name}` });
      }
    }
  }
  for (const entry of deliveryFiles) {
    const file = entry.name;
    const source = path.join(project, "07_delivery", file);
    if (!fs.existsSync(source)) continue;
    if (!/\.mp4$/i.test(file)) {
      const relative = copy(source, `07_delivery/${file}`);
      created.push({ kind: "document", file, path: relative });
      continue;
    }
    const relative = copy(source, `07_delivery/${file}`);
    const id = await runtime.ensureNode(videoType, `DELIVERY · ${file}`, { x: 2400, y: offset + created.length * 480 }, target);
    await runtime.nodeTool(id, "node:setVideo", { path: relative, mimeType: "video/mp4" }, target);
    created.push({ kind: "video", file, path: relative, nodeId: id });
  }
  const voiceDir = path.join(project, "05_audio/voice");
  if (!scope && fs.existsSync(voiceDir)) {
    const voices = fs.readdirSync(voiceDir).filter((file) => file.endsWith(".mp3"));
    for (const [index, file] of voices.entries()) {
      const relative = copy(path.join(voiceDir, file), `05_audio/voice/${file}`);
      const id = await runtime.ensureNode(audioType, `VOICE · ${file}`, { x: 1800, y: index * 260 }, target);
      await runtime.nodeTool(id, "node:setAudio", { path: relative, mimeType: "audio/mpeg" }, target);
      created.push({ kind: "audio", file, nodeId: id });
    }
  }
  const qcFiles = scope ? [[folder + "/qc-report.md", folder + "/content-acceptance.json"]] : [
    ["07_delivery/qc-report.md", "07_delivery/content-acceptance.json"],
    ...(fs.existsSync(episodeDir) ? fs.readdirSync(episodeDir, { withFileTypes: true }) : [])
      .filter((entry) => entry.isDirectory())
      .map((entry) => [`07_delivery/episodes/${entry.name}/qc-report.md`, `07_delivery/episodes/${entry.name}/content-acceptance.json`]),
  ];
  const qcText = qcFiles.map(([report, content]) => {
    const file = path.join(project, report);
    const acceptance = readJson(path.join(project, content), {});
    return `# ${report}\n${fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "技术质检尚未完成。"}\n\n## 内容验收\n${JSON.stringify(acceptance, null, 2)}`;
  }).join("\n\n");
  const qcId = await runtime.ensureNode(textType, prefix + "QC · 技术与内容验收", { x: scope ? 3600 : 2400, y: scope ? offset : -500 }, target);
  await runtime.nodeTool(qcId, "node:setText", { text: qcText }, target);
  const reviewIndex = path.join(project, "07_delivery/review/ai/index.md");
  const sheetFiles = !scope && fs.existsSync(reviewIndex)
    ? [...fs.readFileSync(reviewIndex, "utf8").matchAll(/!\[[^\]]*\]\(([^)]+\.(?:jpg|png))\)/gi)].map((match) => path.resolve(path.dirname(reviewIndex), match[1]))
    : [];
  for (const [index, source] of [...new Set(sheetFiles)].entries()) {
    if (!fs.existsSync(source)) continue;
    const relative = copy(source, `07_delivery/review/contact-sheet-${String(index + 1).padStart(2, "0")}${path.extname(source)}`);
    const id = await runtime.ensureNode(imageType, `QC · 联系表 ${index + 1}`, { x: 3000, y: index * 440 }, target);
    await runtime.nodeTool(id, "node:setImage", { path: relative, mimeType: source.endsWith(".png") ? "image/png" : "image/jpeg" }, target);
    created.push({ kind: "review", file: relative, nodeId: id });
  }
  const cover = path.join(project, folder, "cover.jpg");
  if (fs.existsSync(cover)) {
    const relative = copy(cover, folder + "/cover.jpg");
    const id = await runtime.ensureNode(imageType, prefix + "DELIVERY · 封面", { x: 3000, y: scope ? offset : -500 }, target);
    await runtime.nodeTool(id, "node:setImage", { path: relative, mimeType: "image/jpeg" }, target);
    created.push({ kind: "cover", file: relative, nodeId: id });
  }
  for (const entry of created.filter((item) => item.kind === "video")) {
    entry.duration = probeDuration(path.join(workspace, entry.path), findFfprobe());
  }
  runtime.state.deliveryNodes = scope ? [
    ...(runtime.state.deliveryNodes || []).filter(entry => entry.episode !== scope.id && entry.file !== scope.id + ".mp4"),
    ...created.map(entry => ({ ...entry, episode: scope.id })),
  ] : created;
  runtime.save();
  console.log(prefix + "已同步到主画布，交付记录 " + created.length + " 条。");
  process.exit(0);
}

if (args["build-plugin"]) {
  const source = path.join(skillDir, "assets/toonflow-plugin");
  const buildRoot = path.join(os.tmpdir(), "ai-film-studio-canvas-plugin-build");
  const destination = path.join(buildRoot, "plugins/filmCanvasHubNode");
  fs.mkdirSync(destination, { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
  const buildTarget = await runtime.client.ensureProject(buildRoot);
  const result = await runtime.client.call("developPlugin", { action: "build", path: "plugins/filmCanvasHubNode" }, buildTarget, 120000);
  if (args["install-plugin"]) {
    const installed = await runtime.client.call("developPlugin", { action: "install", path: "plugins/filmCanvasHubNode" }, buildTarget, 120000);
    console.log(JSON.stringify({ build: result, install: installed }, null, 2));
  } else console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

console.log(JSON.stringify({ canvas: target.canvasId, title: config.title || null, delivery: runtime.state.deliveryNodes || [] }, null, 2));
