#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  acknowledgeGenerationAuthorization,
  approveGenerationAuthorization,
  consumeGenerationAuthorization,
  preflightGenerationAuthorization,
  readAuthorizations,
  rejectGenerationAuthorization,
  requestGenerationAuthorization,
} from "./lib/generation-authorization.mjs";
import { generationBlockersForShot } from "./lib/issue-tracker.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project || args.project === true) {
  console.log(`用法：node scripts/generation_authorize.mjs --project <项目> [选项]

两级审批：修复方案批准 ≠ 付费生成批准。
本脚本只记录授权，不调用 Toonflow，不产生费用。

申请：  --request --repair <repair_id> --shot <S001> --prompt-file <文件> --by <申请人> --reason <原因>
审批：  --approve <authorization_id> --by <审批人>     （审批人必须不同于申请人）
预检：  --preflight <authorization_id> [--shot <S001>] [--prompt-file <文件>]
消费：  --consume <authorization_id> --by <执行人> [--node-id <节点>]
回填：  --ack <authorization_id> --task-id <供应商任务ID>
拒绝：  --reject <authorization_id> --by <审批人> --reason <原因>
查看：  --list [--json]`);
  process.exit(args.help ? 0 : 1);
}

const project = path.resolve(String(args.project));

function promptFromArgs() {
  if (args.prompt !== undefined && args.prompt !== true) return String(args.prompt);
  if (args["prompt-file"] !== undefined && args["prompt-file"] !== true) {
    const target = path.resolve(project, String(args["prompt-file"]));
    if (!fs.existsSync(target)) {
      throw new Error(`找不到提示词文件：${target}`);
    }
    return fs.readFileSync(target, "utf8").replace(/^\uFEFF/, "");
  }
  return null;
}

try {
  if (args.request) {
    const prompt = promptFromArgs();
    if (prompt === null) throw new Error("--request 必须给 --prompt-file 或 --prompt，授权要绑定提示词。");
    const shotId = String(args.shot || "").trim();
    const issueLedgerFile = path.join(project, "07_delivery/reviews/issue-ledger.json");
    if (fs.existsSync(issueLedgerFile)) {
      const issueLedger = JSON.parse(fs.readFileSync(issueLedgerFile, "utf8").replace(/^\uFEFF/, ""));
      const blockers = generationBlockersForShot(issueLedger, shotId);
      if (blockers.length) throw Object.assign(new Error(blockers.join("\n")), { code: 2 });
    }
    if (args.repair) {
      const queueFile = path.join(project, "07_delivery/reviews/repair-queue.json");
      const queue = fs.existsSync(queueFile)
        ? JSON.parse(fs.readFileSync(queueFile, "utf8").replace(/^\uFEFF/, ""))
        : null;
      const repair = (queue?.items || []).find((item) => item.repair_id === String(args.repair));
      if (!repair) throw new Error(`找不到修复方案 ${args.repair}；先运行 repair_queue.mjs --build。`);
      if (repair.status !== "approved") {
        throw new Error(`修复方案 ${args.repair} 当前是 ${repair.status}，必须先由人批准方案。`);
      }
    }
    const item = requestGenerationAuthorization(project, {
      repairId: args.repair ? String(args.repair) : null,
      shotId,
      prompt,
      by: String(args.by || "").trim(),
      reason: String(args.reason || ""),
      nodeId: args["node-id"] ? String(args["node-id"]) : null,
    });
    console.log(JSON.stringify(item, null, 2));
  } else if (args.approve) {
    const item = approveGenerationAuthorization(project, {
      authorizationId: String(args.approve),
      by: String(args.by || "").trim(),
    });
    console.log(JSON.stringify(item, null, 2));
  } else if (args.reject) {
    const item = rejectGenerationAuthorization(project, {
      authorizationId: String(args.reject),
      by: String(args.by || "").trim(),
      reason: String(args.reason || ""),
    });
    console.log(JSON.stringify(item, null, 2));
  } else if (args.preflight) {
    const prompt = promptFromArgs();
    const item = preflightGenerationAuthorization(project, {
      authorizationId: String(args.preflight),
      shotId: args.shot ? String(args.shot) : null,
      prompt,
      promptSha256: args["prompt-sha"] ? String(args["prompt-sha"]) : null,
    });
    console.log(`授权预检通过：${item.authorization_id} / ${item.shot_id} / 提示词 ${item.prompt_sha256.slice(0, 12)}…`);
  } else if (args.consume) {
    const item = consumeGenerationAuthorization(project, {
      authorizationId: String(args.consume),
      by: String(args.by || "").trim(),
      provider: args.provider ? String(args.provider) : "toonflow",
      nodeId: args["node-id"] ? String(args["node-id"]) : null,
    });
    console.log(JSON.stringify(item, null, 2));
  } else if (args.ack) {
    const item = acknowledgeGenerationAuthorization(project, {
      authorizationId: String(args.ack),
      providerTaskId: String(args["task-id"] || ""),
    });
    console.log(JSON.stringify(item, null, 2));
  } else {
    const ledger = readAuthorizations(project);
    if (args.json) {
      console.log(JSON.stringify(ledger, null, 2));
    } else {
      console.log(`生成授权：${ledger.items.length} 条`);
      for (const item of ledger.items) {
        console.log(
          `- ${item.authorization_id} ${item.shot_id} [${item.status}] ` +
            `申请人 ${item.requested_by} / 提示词 ${String(item.prompt_sha256).slice(0, 12)}…`,
        );
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exit(error.code || 1);
}
