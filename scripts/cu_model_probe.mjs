#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  PROBE_CHECKLIST,
  PROBE_MEDIA,
  PROBE_FILE,
  confirmProbes,
  confirmedProbeEntries,
  createProbePlan,
  probeEntryProblems,
  probeFile,
  readProbeState,
  recordProbe,
} from "./lib/cu-model-probe.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/cu_model_probe.mjs --project <项目目录> <命令>

可选的 Computer Use 模型探测。只在 MCP 模型清单缺少网页端模型时使用，
只观察模型选择器，不点击生成、不修改提示词/比例，也不产生费用。

  --plan --media image|video|both [--note <说明>]
      生成探测计划。必须先做这一步，才能登记观察结果。
  --record --media <类型> --label "<界面显示名>" --evidence <项目内截图>
      [--provider-id <ID> --model-id <ID>]
      [--mode "imageReference:9,singleImage"] [--limit-image 9]
      [--limit-video 0] [--limit-audio 0]
      [--duration-resolution '[{"duration":[5,10],"resolution":["720P"]}]']
      [--prompt-profile <名称>] [--native-audio] [--lip-sync]
      [--id <记录ID>] [--note <说明>]
      登记一条 observed 记录；缺少 provider/model 时只能作为候选。
  --confirm --media <类型> [--id <ID>|--label <显示名>|--spec <provider/model>|--all]
      --from-user --note "<用户确认了型号、线路和参考上限>"
      把观察记录升为 confirmed。没有用户来源和说明时拒绝。
  --status
      只读查看计划、待确认、已确认和失效记录。

探测记录：${PROBE_FILE}
截图目录：08_records/cu-model-probe/evidence/
确认只证明网页端模型身份与能力，不会自动写入 project.json 的 channels；
仍需用 plan_channels.mjs 由用户正式选择路线与模型。`);
  process.exit(0);
}

const project = path.resolve(String(args.project || ""));
if (!args.project) {
  console.error("必须指定 --project <项目目录>。");
  process.exit(1);
}

function mediaOf(value, fallback = "both") {
  const media = String(value || fallback).trim().toLowerCase();
  if (media !== "both" && !PROBE_MEDIA.includes(media)) {
    throw new Error("--media 只能是 image / video / both。");
  }
  return media;
}

function boolOf(value, fallback = null) {
  return value === true ? true : value === false ? false : fallback;
}

function printStatus(state) {
  const probes = confirmedProbeEntries(project);
  console.log(`Computer Use 模型探测（可选）`);
  console.log(`文件：${probeFile(project)}`);
  console.log(
    `画布：${probes.state.canvas?.provider || "-"}/${probes.state.canvas?.board || "-"}` +
      `  generation_submit=${probes.state.canvas?.generation_submit || "-"}`,
  );
  for (const media of PROBE_MEDIA) {
    const section = state.media?.[media];
    const entries = section?.entries || [];
    const confirmed = probes.entries.filter((entry) => entry.media === media).length;
    const observed = entries.filter((entry) => entry.status === "observed").length;
    const invalid = probes.invalid.filter((item) => item.entry.media === media).length;
    console.log(
      `${media === "image" ? "图片" : "视频"}：` +
        `${section?.planned_at ? "已计划" : "未计划"}；` +
        `已确认 ${confirmed}；待确认 ${observed}；失效 ${invalid}`,
    );
  }
  if (!probes.entries.length && !probes.invalid.length) {
    const anyEntries = PROBE_MEDIA.some(
      (media) => (state.media?.[media]?.entries || []).length,
    );
    console.log(anyEntries ? "没有通过校验的确认记录。" : "还没有探测记录。");
    return;
  }
  console.log("条目：");
  for (const media of PROBE_MEDIA) {
    for (const entry of state.media?.[media]?.entries || []) {
      const problems =
        entry.status === "confirmed"
          ? probeEntryProblems(project, entry, { requireConfirmed: true })
          : probeEntryProblems(project, entry, { requireConfirmed: false });
      const status = problems.length
        ? entry.status === "confirmed"
          ? "invalid"
          : "observed"
        : entry.status;
      const spec = entry.provider_id && entry.model_id
        ? `${entry.provider_id}/${entry.model_id}`
        : "候选（缺 provider/modelId）";
      console.log(`- [${status}] ${entry.id}｜${entry.media}｜${entry.label}｜${spec}`);
      console.log(
        `  mode=${(entry.modes || []).join("/") || "-"}；` +
          `参考 图×${entry.limits?.image ?? "-"} / 视频×${entry.limits?.video ?? "-"} / 音频×${entry.limits?.audio ?? "-"}`,
      );
      console.log(`  证据=${entry.evidence?.file || "-"}`);
      if (problems.length) console.log(`  问题=${problems.join("；")}`);
    }
  }
}

try {
  if (args.plan) {
    const state = createProbePlan({
      project,
      media: mediaOf(args.media),
      note: args.note ? String(args.note) : "",
    });
    if (args.json) {
      console.log(JSON.stringify(state, null, 2));
    } else {
      console.log(`已生成模型探测计划：${probeFile(project)}`);
      for (const item of PROBE_CHECKLIST) console.log(`- ${item}`);
      console.log(
        `下一步：观察后运行 --record --media <类型> --label "<显示名>" --evidence ${"08_records/cu-model-probe/evidence/<截图>"}。`,
      );
    }
  } else if (args.record) {
    const entry = recordProbe({
      project,
      media: mediaOf(args.media, ""),
      label: args.label ? String(args.label) : "",
      providerId: args["provider-id"] ? String(args["provider-id"]) : "",
      modelId: args["model-id"] ? String(args["model-id"]) : "",
      modes: args.mode || args.modes || [],
      limits: {
        image: args["limit-image"],
        video: args["limit-video"],
        audio: args["limit-audio"],
      },
      durationResolution: args["duration-resolution"],
      promptProfile: args["prompt-profile"],
      nativeAudio: boolOf(args["native-audio"], args["no-native-audio"] === true ? false : null),
      lipSync: boolOf(args["lip-sync"], args["no-lip-sync"] === true ? false : null),
      evidence: args.evidence ? String(args.evidence) : "",
      note: args.note ? String(args.note) : "",
      id: args.id ? String(args.id) : "",
    });
    if (args.json) {
      console.log(JSON.stringify(entry, null, 2));
    } else {
      console.log(
        `已登记 ${entry.status}：${entry.id}｜${entry.label}｜` +
          `${entry.identity === "complete" ? `${entry.provider_id}/${entry.model_id}` : "候选（缺 provider/modelId）"}`,
      );
      console.log(
        entry.identity === "complete"
          ? "下一步：让用户确认型号、线路和参考上限后运行 --confirm --from-user --note \"<依据>\"。"
          : "缺少 provider/modelId，只能作为候选；补全后重新 --record 才能确认。",
      );
    }
  } else if (args.confirm) {
    const entries = confirmProbes({
      project,
      media: mediaOf(args.media, ""),
      id: args.id ? String(args.id) : "",
      label: args.label ? String(args.label) : "",
      spec: args.spec ? String(args.spec) : "",
      all: args.all === true,
      fromUser: args["from-user"] === true,
      note: args.note ? String(args.note) : "",
    });
    if (args.json) {
      console.log(JSON.stringify(entries, null, 2));
    } else {
      for (const entry of entries) {
        console.log(`已确认：${entry.id}｜${entry.label}｜${entry.provider_id}/${entry.model_id}`);
      }
      console.log(
        "下一步：运行 plan_channels.mjs，由用户正式选择路线与模型；探测确认本身不会写 channel_status。",
      );
    }
  } else {
    printStatus(readProbeState(project));
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
