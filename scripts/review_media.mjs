#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { registerMediaReview } from "./lib/media-review.mjs";

try {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) throw new Error("用法：node review_media.mjs --project <目录> --session <验收会话ID> --task <任务或镜头ID> --file <图片> --note <原因>");
  console.log(JSON.stringify(registerMediaReview({ project: path.resolve(args.project), file: args.file, task: args.task, note: args.note, session: args.session }), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
