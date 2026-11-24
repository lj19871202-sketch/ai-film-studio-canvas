<template>
  <nodeSkeleton v-bind="nodeProps" :previewReady="true">
    <div class="hub">
      <el-input v-model="outputs.status.value" type="textarea" :rows="12" readonly />
      <el-button @click="refresh">刷新交付状态</el-button>
    </div>
  </nodeSkeleton>
</template>

<script setup lang="ts">
import { ElButton, ElInput } from "element-plus";
import { nodeSkeleton, useNode, z } from "@toonflow/nodes-scaffold/runtime";

defineOptions({ inheritAttrs: false });
const { outputs, nodeTools, files, ai, ffmpeg } = useNode({
  label: "HUB · 全链路制片中枢",
  outputs: {
    status: { dataType: "STRING", value: "制片中枢已就绪。由经确认的生产清单驱动。" },
    film: { dataType: "VIDEO", value: undefined },
  },
});
const workspace = files.getWorkspaceFiles();

const text = z.string().max(2_000_000);
const mediaTask = z.strictObject({
  taskId: z.string().min(1).max(200),
  kind: z.enum(["image", "video"]),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  prompt: z.string().min(1).max(100_000),
  outputDirectory: z.string().min(1).max(500),
  ratio: z.string().optional(),
  size: z.string().optional(),
  duration: z.number().positive().optional(),
  resolution: z.string().optional(),
  generateAudio: z.boolean().optional(),
  mode: z.string().optional(),
  images: z.array(z.strictObject({ path: z.string(), mimeType: z.string() })).max(16).optional(),
  videos: z.array(z.strictObject({ path: z.string(), mimeType: z.string() })).max(8).optional(),
  audios: z.array(z.strictObject({ path: z.string(), mimeType: z.string() })).max(8).optional(),
  firstFrame: z.strictObject({ path: z.string(), mimeType: z.string() }).optional(),
  lastFrame: z.strictObject({ path: z.string(), mimeType: z.string() }).optional(),
});

function report(value: unknown) {
  const summary = JSON.stringify(value, null, 2);
  outputs.value.status.value = summary;
  return value;
}

nodeTools.register({
  name: "syncDocuments",
  description: "按 key 差量写入创作与交付文档；只传发生变化的正文。",
  parameters: z.strictObject({
    documents: z.array(z.strictObject({ path: z.string().min(1), content: text })).max(64),
  }),
  async execute({ documents }) {
    const results = [];
    for (const document of documents) {
      let previous = "";
      try { previous = await workspace.readText(document.path); } catch { /* 新文件 */ }
      if (previous === document.content) results.push({ path: document.path, status: "unchanged" });
      else {
        await workspace.write(document.path, document.content);
        results.push({ path: document.path, status: previous ? "updated" : "created" });
      }
    }
    return report({ documents: results });
  },
});

nodeTools.register({
  name: "getManifest",
  description: "只读生产清单或交付状态，不返回媒体字节。",
  parameters: z.strictObject({ path: z.string().min(1) }),
  async execute({ path }) {
    const value = await workspace.readText(path);
    return { path, content: value };
  },
});

nodeTools.register({
  name: "generateMedia",
  description: "按已确认清单生成媒体。paidAuthorized=true 必须来自用户的付费授权，先检查任务台账。",
  parameters: z.strictObject({ tasks: z.array(mediaTask).min(1).max(64), paidAuthorized: z.literal(true) }),
  async execute({ tasks }, { signal }) {
    const listing = await workspace.list();
    const directory = listing.directory;
    const results = [];
    for (const task of tasks) {
      const input = { ...task, directory, outputDirectory: task.outputDirectory };
      delete input.taskId;
      delete input.kind;
      const generated = task.kind === "image"
        ? await ai.generateImage(input, signal, { taskId: task.taskId, nodeId: "film-canvas-hub" })
        : await ai.generateVideo(input, signal, { taskId: task.taskId, nodeId: "film-canvas-hub" });
      results.push({ taskId: task.taskId, status: "succeeded", outputs: generated });
      report({ current: task.taskId, completed: results.length, total: tasks.length, results });
    }
    return { results };
  },
});

nodeTools.register({
  name: "resumeMedia",
  description: "按已有任务 ID 恢复查询，绝不重新提交生成。",
  parameters: z.strictObject({ tasks: z.array(z.strictObject({ taskId: z.string().min(1) })).min(1).max(64) }),
  async execute({ tasks }, { signal }) {
    const directory = (await workspace.list()).directory;
    const results = [];
    for (const task of tasks) {
      const output = await ai.resumeMedia(directory, task.taskId, signal);
      results.push({ taskId: task.taskId, output });
    }
    return { results };
  },
});

nodeTools.register({
  name: "probeMedia",
  description: "在 Toonflow 工作区内读取媒体信息，不通过 MCP 搬运媒体。",
  parameters: z.strictObject({ paths: z.array(z.string().min(1)).min(1).max(64) }),
  async execute({ paths }, { signal }) {
    const engine = await ffmpeg(signal);
    const results = [];
    for (const path of paths) {
      const metadata = await new Promise((resolve, reject) => {
        engine.ffprobe(path, (error: Error | null, data: unknown) => error ? reject(error) : resolve(data));
      });
      results.push({ path, metadata });
    }
    return { results };
  },
});

nodeTools.register({
  name: "exportFilm",
  description: "按已确认的视频片段顺序在 Toonflow 内合成；不覆盖源片段。",
  parameters: z.strictObject({
    clips: z.array(z.string().min(1)).min(1).max(128),
    output: z.string().min(1),
    overwrite: z.boolean().default(false),
  }),
  async execute({ clips, output, overwrite }, { signal }) {
    const engine = await ffmpeg(signal);
    let command = engine(clips[0]);
    for (const clip of clips.slice(1)) command = command.input(clip);
    const filters = clips.map((_, index) => `[${index}:v]setpts=PTS-STARTPTS,fps=30,scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1[v${index}];[${index}:a]aresample=48000,asetpts=PTS-STARTPTS[a${index}]`).join(";");
    const concat = `${clips.map((_, index) => `[v${index}][a${index}]`).join("")}concat=n=${clips.length}:v=1:a=1[v][a]`;
    await new Promise<void>((resolve, reject) => {
      command.complexFilter(`${filters};${concat}`)
        .outputOptions("-map [v]", "-map [a]", "-c:v libx264", "-pix_fmt yuv420p", "-c:a aac", "-movflags +faststart")
        .on("error", reject).on("end", () => resolve())
        .save(output, { overwrite });
    });
    outputs.value.film = { dataType: "VIDEO", value: { url: output, mimeType: "video/mp4" } };
    return report({ film: output, clips: clips.length });
  },
});

async function refresh() {
  try { await workspace.readText("07_delivery/qc-report.md"); outputs.value.status.value = "质检报告已存在，请在项目交付区查看。"; }
  catch { outputs.value.status.value = "尚未生成质检报告。"; }
}
</script>

<style scoped>
.hub { display: grid; gap: 12px; width: 440px; padding: 12px; }
</style>
