#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  listModelSourceModels,
  modelTaskStatus,
  prepareModelDraft,
  setModelSource,
} from "./lib/model-source.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：
  node scripts/model_source.mjs --project <项目> --set-server <Codex MCP 服务名> [--allow-stdio-command]
  node scripts/model_source.mjs --project <项目> [--server <服务名>] --list [--json]
  node scripts/model_source.mjs --project <项目> [--server <服务名>] --prepare --mode text|image|video --prompt "<提示词>"
  node scripts/model_source.mjs --project <项目> [--server <服务名>] --status <任务ID>

模型源用于 list_models / prepare_creation / get_task_status 这类有限 MCP。
它不能替代完整画布；canvas/assets/frames/videos 仍须使用完整画布。`);
  process.exit(0);
}

const project = path.resolve(String(args.project || ""));
if (!args.project) {
  console.error("必须指定 --project <项目目录>");
  process.exit(1);
}
const server = args.server ? String(args.server) : "";
const json = Boolean(args.json);

try {
  if (args["set-server"]) {
    const saved = await setModelSource(project, String(args["set-server"]), {
      allowCommand: Boolean(args["allow-stdio-command"]),
    });
    console.log(`已记录模型源：${saved.server}`);
    console.log("项目只保存服务名；地址和 token 留在本机 Codex 配置。");
  } else if (args.prepare) {
    const mode = String(args.mode || "").trim().toLowerCase();
    const prompt = String(args.prompt || "").trim();
    if (!["text", "image", "video"].includes(mode)) {
      throw new Error("--prepare 需要 --mode text|image|video");
    }
    if (!prompt) throw new Error("--prepare 需要非空 --prompt");
    const result = await prepareModelDraft(project, { mode, prompt, override: server });
    console.log(json ? JSON.stringify(result, null, 2) : `已准备 ${mode} 草稿；记录：${result.record}`);
  } else if (args.status) {
    const result = await modelTaskStatus(project, args.status, server);
    console.log(json ? JSON.stringify(result, null, 2) : JSON.stringify(result, null, 2));
  } else {
    const result = await listModelSourceModels(project, server);
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`模型源：${result.server}`);
      const groups = new Map();
      for (const item of result.models) {
        const capability = String(item.capability || "unknown");
        if (!groups.has(capability)) groups.set(capability, []);
        groups.get(capability).push(item);
      }
      for (const [capability, items] of groups) {
        console.log(`\n[${capability}]`);
        for (const item of items) {
          console.log(`- ${item.model || item.modelId || item.id}  ${item.name || ""}  ${item.priceLabel || ""}`.trimEnd());
        }
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
