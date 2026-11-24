#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { selectTake } from "./lib/takes.mjs";

/**
 * 在候选 take 之间切换。
 *
 * 只改 06_video/clips/<shot_id>.mp4 与 video-tasks.json 的 selected_take，
 * 不重新生成、不产生费用。
 */
const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/pick_take.mjs --project <项目目录> [选项]

  （无 --shot）              列出每个镜头已有的候选 take
  --shot S001 --take take-02  把指定 take 切为成片使用版本
  --json                    输出 JSON

切 take 只复制文件、更新台账，不调用模型、不产生费用。`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));
const tasksFile = path.join(project, "06_video/video-tasks.json");
if (!fs.existsSync(tasksFile)) {
  console.error(`找不到视频台账：${tasksFile}；先跑 prepare_video_tasks.mjs。`);
  process.exit(1);
}
const ledger = JSON.parse(fs.readFileSync(tasksFile, "utf8").replace(/^\uFEFF/, ""));
const tasks = ledger.tasks || [];

if (!args.shot) {
  const rows = tasks
    .filter((task) => (task.takes || []).length > 0)
    .map((task) => ({
      shot_id: task.shot_id,
      selected_take: task.selected_take || null,
      takes: (task.takes || []).map((take) => ({
        take_id: take.take_id,
        file: take.file,
        created_at: take.created_at,
        model_id: take.model_id || null,
        prompt_version: take.prompt_version || null,
      })),
    }));
  if (args.json) {
    console.log(JSON.stringify({ total: rows.length, rows }, null, 2));
  } else if (rows.length === 0) {
    console.log("还没有候选 take。生成成功后会自动归档到 06_video/takes/<shot_id>/。");
  } else {
    for (const row of rows) {
      console.log(`${row.shot_id}（当前 ${row.selected_take || "未选"}）`);
      for (const take of row.takes) {
        const mark = take.take_id === row.selected_take ? "✓" : " ";
        console.log(`  ${mark} ${take.take_id}  ${take.created_at}  ${take.model_id || ""}`);
      }
    }
  }
  process.exit(0);
}

const shotId = String(args.shot);
const task = tasks.find((item) => item.shot_id === shotId);
if (!task) {
  console.error(`台账里没有镜头 ${shotId}。`);
  process.exit(1);
}
if (!args.take || args.take === true) {
  console.error(`请用 --take 指定 take；${shotId} 现有：${(task.takes || []).map((item) => item.take_id).join(" / ") || "无"}`);
  process.exit(1);
}

try {
  const picked = selectTake({
    project,
    shotId,
    takeId: String(args.take),
    takes: task.takes || [],
  });
  task.selected_take = picked.take_id;
  task.output_file = picked.output_file;
  task.status = "success";
  delete task.error;
  fs.writeFileSync(tasksFile, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  console.log(
    `${shotId}：已切换到 ${picked.take_id} → ${picked.output_file}（来源 ${picked.file}）`,
  );
  console.log("下一步：重跑 build_timeline.mjs，让时间线引用新片段。");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
