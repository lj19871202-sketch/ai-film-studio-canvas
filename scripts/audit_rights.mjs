#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { rightsAudit, writeRightsDecision } from "./lib/rights-gate.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：node scripts/audit_rights.mjs --project <项目> [--json]
  node scripts/audit_rights.mjs --project <项目> --approve --note "<用户决定与依据>"

扫描会进入图像提示词的视觉圣经与分镜文本，列出品牌/角色名；
剧本台词中的提及单独记录，不强制改写。`);
  process.exit(args.project ? 0 : 1);
}

const project = path.resolve(String(args.project));
const audit = rightsAudit(project);
if (args.approve) {
  const decision = writeRightsDecision(project, args.note);
  console.log(`版权风险确认已留痕：${decision.hits.length} 处，${decision.subject_sha256.slice(0, 12)}`);
  process.exit(0);
}
if (args.json) {
  console.log(JSON.stringify(audit, null, 2));
  process.exit(audit.passed ? 0 : 2);
}
console.log(`画面提示词风险：${audit.prompt_hits.length} 处`);
for (const hit of audit.prompt_hits.slice(0, 20)) {
  console.log(`- ${hit.term} · ${hit.file} · ${hit.field}${hit.shot_id ? ` · ${hit.shot_id}` : ""}：${hit.text}`);
}
console.log(`台词提及：${audit.dialogue_hits.length} 处（仅记录，不按视觉侵权处理）`);
console.log(`结论：${audit.passed ? "通过" : "待处理"}`);
process.exit(audit.passed ? 0 : 2);
