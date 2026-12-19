#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { audioReadiness, voiceAcceptanceProblems } from "./lib/audio-readiness.mjs";
import { episodeScope, lockEpisodeCommand } from "./lib/episode-scope.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：node scripts/voice_acceptance.mjs --project <项目>
  node scripts/voice_acceptance.mjs --project <项目> [--episode E01] --approve --note "<试听依据>"

整批试听本片当前配音，一次确认台词、读音、表演与镜头时长。
确认绑定当前剧本、分镜和全部配音文件；任一变化都会失效。`);
  process.exit(args.project ? 0 : 1);
}
const project = path.resolve(String(args.project));
const scope = episodeScope(project, args.episode);
if (scope && args.approve) lockEpisodeCommand(project, "voice-acceptance");
const readiness = audioReadiness(project, scope);
if (!readiness.needed) {
  console.log("本片没有后期配音台词，无需配音试听确认。");
  process.exit(0);
}
if (!args.approve) {
  console.log(`配音文件：${readiness.files.length} 个`);
  for (const item of readiness.files) console.log(`- ${item.line_id || ""} ${item.file}${item.duration ? `（${item.duration}s）` : ""}`);
  const problems = voiceAcceptanceProblems(project, scope);
  if (problems.length) {
    console.error(`配音试听闸门未通过：\n${problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(2);
  }
  console.log("配音试听闸门已通过。");
  process.exit(0);
}
if (readiness.problems.length) {
  console.error(`先后修好配音清单与文件：\n${readiness.problems.map((item) => `- ${item}`).join("\n")}`);
  process.exit(2);
}
const note = String(args.note || "").trim();
if (!note) {
  console.error("整批试听确认必须用 --note 记录试听依据。");
  process.exit(2);
}
const record = {
  version: 1,
  stage: "videos",
  result: "pass",
  source: "human-review",
  confirmed_at: new Date().toISOString(),
  subject_sha256: readiness.fingerprint,
  note,
  files: readiness.files,
};
const target = path.join(project, scope ? `05_audio/voice-acceptance/${scope.id}.json` : "05_audio/voice-acceptance.json");
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`);
console.log(`配音整批试听已留痕：${readiness.files.length} 个文件，${readiness.fingerprint.slice(0, 12)}`);
