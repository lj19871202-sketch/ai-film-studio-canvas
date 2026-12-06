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
  probeLinksOf,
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
网页端：启用 generation_source 时优先读它的 model_probe_urls.<media>/web_url，
否则读 canvas.model_probe_urls.<media>/canvas.web_url。
独立应用生成源没有网页地址时，按 app.id / window_title 打开应用窗口并截图；
--plan 输出会给出实际目标；没有配置也能登记，但应先让用户补上目标。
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

function printProbeLinks(links, media) {
  if (links.generation_source) {
    const source = links.generation_source;
    console.log(
      source.ui_target === "app"
        ? `外部生成源应用：${source.app?.id || "未配置"}` +
            `（${source.label || source.id}）`
        : `外部生成源网页端：${source.web_url || "未配置"}` +
            `（${source.label || source.id}）`,
    );
    console.log(
      links.canvas_ui_target === "app"
        ? `画布应用：${links.canvas_app?.id || "未配置"}`
        : `画布网页端：${links.canvas_web_url || "未配置"}`,
    );
  } else {
    console.log(
      links.canvas_ui_target === "app"
        ? `画布应用：${links.canvas_app?.id || "未配置"}`
        : `画布网页端：${links.web_url || "未配置"}`,
    );
  }
  if (links.ui_target === "app") {
    console.log("模型选择：在应用界面内查看并截图；没有网页模型选择页。");
  } else if (media === "both") {
    for (const item of PROBE_MEDIA) {
      console.log(
        `${item === "image" ? "图片" : "视频"}模型选择页：${links.media?.[item]?.url || "未配置"}`,
      );
    }
  } else {
    console.log(
      `${media === "image" ? "图片" : "视频"}模型选择页：${links.media?.[media]?.url || "未配置"}`,
    );
  }
  if (
    links.ui_target !== "app" &&
    !links.web_url &&
    !Object.values(links.media || {}).some((item) => item.url)
  ) {
    console.log(
      "请在 00_producer/project.json 增加 canvas.web_url 或 generation_source.web_url，或在登记时加 --web-url；独立应用改用 app.id。不要把 MCP API 地址或 token 填进来。",
    );
  }
  for (const problem of links.problems || []) console.log(`注意：${problem}`);
}

function printStatus(state) {
  const probes = confirmedProbeEntries(project);
  console.log(`外部网页 / 应用模型盘点`);
  console.log(`文件：${probeFile(project)}`);
  console.log(
    `画布：${probes.state.canvas?.provider || "-"}/${probes.state.canvas?.board || "-"}` +
      `  generation_submit=${probes.state.canvas?.generation_submit || "-"}`,
  );
  if (probes.state.canvas?.generation_source) {
    const source = probes.state.canvas.generation_source;
    console.log(
      `生成源：${source.label || source.id}` +
        `  submit=${source.submit || "-"}` +
        `  目标=${source.ui_target === "app" ? source.app?.id || "未配置" : source.web_url || "未配置"}`,
    );
  }
  printProbeLinks(probeLinksOf(project, "both"), "both");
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
    console.log(
      anyEntries
        ? "没有通过校验的确认记录。"
        : "还没有外部模型记录；若用户确认没有外部模型，可直接回到 plan_channels.mjs。",
    );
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
    const media = mediaOf(args.media);
    const links = probeLinksOf(project, media);
    const state = createProbePlan({
      project,
      media,
      note: args.note ? String(args.note) : "",
    });
    if (args.json) {
      console.log(JSON.stringify({ ...state, links }, null, 2));
    } else {
      console.log(`已生成模型探测计划：${probeFile(project)}`);
      console.log(
        "先确认：除主画布内置模型外，是否还有网页端或独立应用里的可用模型？没有就跳过本步，直接回到 plan_channels.mjs。",
      );
      printProbeLinks(links, media);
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
