#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { audioReadiness, voiceAcceptanceProblems } from "../lib/audio-readiness.mjs";
import { resolveShotAudioReferences } from "../lib/audio-reference.mjs";
import { audioSourceProblems, writeAudioSourceLedger } from "../lib/audio-sources.mjs";
import { audioQcProblems } from "../lib/audio-qc.mjs";
import { stageFingerprint } from "../lib/workflow-state.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-audio-workflow-"));
const write = (relative, value) => {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
};

try {
  const script = { lines: [{ line_id: "L001", text: "你好" }] };
  write("00_producer/project.json", { rights: { music: true } });
  write("02_script/script.json", script);
  write("04_storyboard/storyboard.json", { shots: [{ shot_id: "S001", line_id: "L001" }] });
  const preflight = path.join(scripts, "preflight_paid.mjs");
  const framePreflight = spawnSync(process.execPath, [preflight, "--project", root, "--stage", "frames"], { encoding: "utf8" });
  assert.doesNotMatch(`${framePreflight.stdout}\n${framePreflight.stderr}`, /缺少 05_audio\/voice-manifest/, "首帧付费不应被后期配音确认阻断");
  const videoPreflight = spawnSync(process.execPath, [preflight, "--project", root, "--stage", "videos"], { encoding: "utf8" });
  assert.match(`${videoPreflight.stdout}\n${videoPreflight.stderr}`, /缺少 05_audio\/voice-manifest/, "视频付费前必须拦截未就绪配音");
  write("05_audio/voice/L001.mp3", "voice-v1");
  const scriptHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "02_script/script.json"))).digest("hex");
  write("05_audio/voice-manifest.json", {
    generated_at: new Date().toISOString(), script_sha256: scriptHash,
    lines: [{ line_id: "L001", file: "05_audio/voice/L001.mp3", duration: 1.2 }],
  });

  const missingApproval = voiceAcceptanceProblems(root);
  assert.ok(missingApproval.some((item) => item.includes("整批试听")));
  const approval = spawnSync(process.execPath, [
    path.join(scripts, "voice_acceptance.mjs"), "--project", root, "--approve", "--note", "整批试听通过",
  ], { encoding: "utf8" });
  assert.equal(approval.status, 0, approval.stderr);
  assert.deepEqual(voiceAcceptanceProblems(root), []);
  const initialRenderFingerprint = stageFingerprint(root, "render");
  write("05_audio/voice/L001.mp3", "voice-v2");
  assert.notEqual(stageFingerprint(root, "render"), initialRenderFingerprint, "声音文件变化必须使渲染失效");
  assert.ok(voiceAcceptanceProblems(root).some((item) => item.includes("试听确认已过期")));

  const audioRef = resolveShotAudioReferences(root, { audio_reference: { line_id: "L001" } });
  assert.equal(audioRef.references[0].rel, "05_audio/voice/L001.mp3", "line_id 默认解析实际 mp3 文件");
  write("05_audio/voice/L001.wav", "replacement");
  fs.rmSync(path.join(root, "05_audio/voice/L001.mp3"));
  const wavRef = resolveShotAudioReferences(root, { audio_reference: { line_id: "L001" } });
  assert.equal(wavRef.references[0].rel, "05_audio/voice/L001.wav", "真人替换 wav 可按 line_id 解析");

  write("05_audio/music/bed.mp3", "bed-v1");
  write("04_storyboard/storyboard.json", { shots: [{ shot_id: "S001", music: { source: "05_audio/music/bed.mp3" } }] });
  assert.ok(audioSourceProblems(root).some((item) => item.includes("缺少 05_audio/audio-sources.json")));
  writeAudioSourceLedger(root);
  assert.ok(audioSourceProblems(root).some((item) => item.includes("license")));
  const ledgerFile = path.join(root, "05_audio/audio-sources.json");
  const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
  ledger.music[0].license = "commercial";
  ledger.music[0].source = "自购曲库";
  ledger.music[0].evidence = "08_records/rights/music-license.md";
  write("08_records/rights/music-license.md", "曲库商用授权证明");
  write("05_audio/audio-sources.json", ledger);
  assert.deepEqual(audioSourceProblems(root), []);
  write("05_audio/music/bed.mp3", "bed-v2");
  assert.ok(audioSourceProblems(root).some((item) => item.includes("发生变化")));

  write("07_delivery/film.mp4", "film");
  write("06_edit/timeline.json", {});
  write("07_delivery/qc-report.json", {});
  const qc = { film: "07_delivery/film.mp4", timeline: "06_edit/timeline.json", qc: "07_delivery/qc-report.json" };
  assert.ok(audioQcProblems(root, qc).some((item) => item.includes("缺少声音专项质检")));
  const reviewAudio = path.join(scripts, "review_audio.mjs");
  const markNa = spawnSync(process.execPath, [
    reviewAudio, "--project", root,
    "--mark", "voice_clarity=na,music_duck=na,silence_balance=na,native_dialogue=na,mix_loudness=na",
    "--note", "该项目无声音设计",
  ], { encoding: "utf8" });
  assert.equal(markNa.status, 0, markNa.stderr);
  const refreshReview = spawnSync(process.execPath, [reviewAudio, "--project", root], { encoding: "utf8" });
  assert.equal(refreshReview.status, 0, refreshReview.stderr);
  const audioQc = JSON.parse(fs.readFileSync(path.join(root, "07_delivery/audio-qc.json"), "utf8"));
  assert.ok(Object.values(audioQc.checks).every((check) => check.status === "na"), "重跑不能把有效 na 验收重置为 pending");
  console.log("audio-workflow.test：全部通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
