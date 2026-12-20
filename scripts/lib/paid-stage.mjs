import fs from "node:fs";
import path from "node:path";
import { newBatchId } from "./job.mjs";
import { WorkflowState } from "./workflow-state.mjs";
import { lockEpisodeCommand } from "./episode-scope.mjs";

export function paidStage(project, stage, config, args, episode = null) {
  const note = args["budget-note"];
  if (config.budget?.paid_allowed !== true || typeof note !== "string" || !note.trim() || args["skip-preflight"]) {
    throw Object.assign(new Error("付费需要项目授权及本批 --budget-note，不能跳过预检。"), { code: 2 });
  }
  lockEpisodeCommand(project, stage);
  const workflow = new WorkflowState(project, null, { readOnly: true, episode });
  const current = workflow.assertReady(stage);
  if (current.status === "awaiting_ui") throw Object.assign(new Error("界面计划尚未对账，不能转 MCP 提交。"), { code: 2 });
  const limit = Number(stage === "assets" ? args["max-assets"] ?? config.budget.max_assets_per_run ?? 1 : args["max-shots"] ?? config.budget.max_shots_per_run ?? 1);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("付费任务上限必须为正整数。");
  const batch = process.env.AI_FILM_JOB_ID || process.env.AI_FILM_PAID_BATCH || newBatchId(stage);
  if (!/^[\w-]+$/.test(batch)) throw new Error("付费批次 ID 无效。");
  const file = path.join(project, "00_producer/jobs", `${batch}.requests.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let used = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
  return {
    get remaining() { return Math.max(0, limit - used); },
    reserve(id, model) {
      if (used >= limit) throw Object.assign(new Error(`已达到本批 ${limit} 次上限，停止提交。`), { code: 2 });
      const entry = { batch, stage, episode, id, model, limit, note: note.trim(), reserved_at: new Date().toISOString() };
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
      used++;
    },
  };
}
