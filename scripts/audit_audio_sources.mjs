#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { audioSourceProblems, writeAudioSourceLedger } from "./lib/audio-sources.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log(`用法：node scripts/audit_audio_sources.mjs --project <项目>
  node scripts/audit_audio_sources.mjs --project <项目> --init

检查 05_audio/music、05_audio/sfx 和分镜声明的音乐/音效，
要求授权台账记录文件哈希、来源与授权依据。`);
  process.exit(args.project ? 0 : 1);
}
const project = path.resolve(String(args.project));
if (args.init) {
  const ledger = writeAudioSourceLedger(project, args.note || "");
  console.log(`已创建声音授权台账：${path.join(project, "05_audio/audio-sources.json")}`);
  console.log(`音乐 ${ledger.music.length} 个，音效 ${ledger.sfx.length} 个；请补齐 license/source/evidence。`);
  process.exit(0);
}
const problems = audioSourceProblems(project);
if (!problems.length) {
  console.log("声音来源与授权台账：通过");
  process.exit(0);
}
console.error(`声音来源与授权台账未通过：\n${problems.map((item) => `- ${item}`).join("\n")}`);
process.exit(2);
