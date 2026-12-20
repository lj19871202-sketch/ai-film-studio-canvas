#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { createCanvasClient } from "./lib/canvas-mcp.mjs";
import {
  assertTailBinding,
  audioReferenceLimit,
  imageReferenceLimit,
  selectRef2VAMode,
  selectVideoMode,
  videoReferenceLimit,
} from "./lib/video-modes.mjs";
import {
  buildProductionProfile,
  resolveResolution,
} from "./lib/production-profile.mjs";
import {
  canvasBindingOf,
  ensureCanvasBinding,
  resolveCanvasName,
  resolveWorkspacePath,
} from "./lib/canvas-binding.mjs";
import {
  canvasConfigOf,
  generationSourceOf,
  usesComputerUseGeneration,
} from "./lib/canvas-provider.mjs";
import { channelConfirmed } from "./lib/channel-gate.mjs";
import { listModelSourceModels } from "./lib/model-source.mjs";
import { resolveDeclaredModel } from "./lib/model-selection.mjs";
import {
  confirmedProbeEntries,
  probeModelDecision,
  probeLinksOf,
  rawModelFromProbe,
} from "./lib/cu-model-probe.mjs";
import {
  RESOLUTIONS,
  normalizeResolution,
  outputSpecProblems,
  ratioSupportProblem,
  videoRatioSupportProblem,
} from "./lib/output-spec.mjs";
import {
  detectModelFamily,
  promptSpecPolicyOf,
  promptSpecProblems,
  readPromptSpecRegistry,
  resolvePromptSpec,
} from "./lib/model-prompt-specs.mjs";

const args = parseArgs(process.argv.slice(2));
const project = path.resolve(String(args.project || ""));
if (args.help && !args.project) {
  console.log(`用法：node scripts/plan_channels.mjs --project <项目目录> [选项]

立项后、写剧本前运行。读取 Toonflow 当前图片/视频模型；已启用的
Computer Use 生成源网页端模型也会并入同一份渠道清单，不生成、不计费。
把可用模型和状态输出到 00_producer/channel-plan.md，由用户选定后再回填。

  --workspace <目录>       Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>          画布名；默认读 project.json 的 toonflow.canvas
  --route A|B|C            选定制作路线：A 图生视频 / B 首帧运镜 / C 实拍混剪
  --image-model <p/m>      选定图片模型，必须是预检清单里的可用项
  --video-model <p/m>      选定共享视频模型，路线 A 的非混排必填
  --video-model-fl2va <p/m>    混排时 FL2VA 镜头使用的视频模型
  --video-model-ref2va <p/m>   混排时 Ref2VA 镜头使用的视频模型
  --image-source / --video-source <ID>  同名模型来自多个来源时，指定 canvas 或生成源 ID
  --video-source-fl2va / --video-source-ref2va <ID>  指定混排槽位的来源
  --segment-link <模式>    tail-frame 首尾帧接力 / ref2va 尾段参考 / mixed 按镜头混排 / parallel 各镜独立
  --ref2va-tail-seconds <秒>  Ref2VA 每镜参考尾段长度，默认 3（仅当模型声明 videoReference 时生效）
  --resolution <档位>      复述已选分辨率，不静默指定；不同档位支持的单镜时长可能不同
  --video-generation-resolution <档位>
                           视频模型实际生成档位；母版分辨率仍由 --resolution 决定
  --prompt-language <模式> auto / mixed / zh / en / bilingual；英文与双语需要分镜补 prompt_i18n.en
  --from-user              证明路线/模型是用户选的；缺它（也没 --assume）时拒绝写确认记录
  --assume                 用户明确说“你定”后由 Agent 决定，并如实记录来源
  --provider <id>          只看某个供应商
  --force                  连接失败时也允许把 B/C 路线写进项目（用于明确保底）
  --accept-provisional-specs "<依据>"  用户接受未覆盖模型的能力推导写法；需配合 --from-user
  --json                   终端只输出 channel-plan.json

确认路线与模型前，先问用户是否还有网页端/独立应用模型；有就先运行
cu_model_probe.mjs --plan，用 Computer Use 观察并截图，用户确认型号后
已确认记录才会进入本清单。
画布 generation_submit=mcp 且没有启用 Computer Use 生成源时，网页端独有模型
会被阻断；启用 generation_source 后可与内置模型一起选择。`);
  process.exit(0);
}
if (!args.project || !fs.existsSync(project)) {
  console.error(`用法：node scripts/plan_channels.mjs --project <项目目录> [选项]

立项后、写剧本前运行。读取 Toonflow 当前图片/视频模型；已启用的
Computer Use 生成源网页端模型也会并入同一份渠道清单，不生成、不计费。
把可用模型和状态输出到 00_producer/channel-plan.md，由用户选定后再回填。

  --workspace <目录>       Toonflow 工作区，默认 <项目>/toonflow
  --canvas <名称>          画布名；默认读 project.json 的 toonflow.canvas
  --route A|B|C            选定制作路线：A 图生视频 / B 首帧运镜 / C 实拍混剪
  --image-model <p/m>      选定图片模型，必须是预检清单里的可用项
  --video-model <p/m>      选定共享视频模型，路线 A 的非混排必填
  --video-model-fl2va <p/m>    混排时 FL2VA 镜头使用的视频模型
  --video-model-ref2va <p/m>   混排时 Ref2VA 镜头使用的视频模型
  --image-source / --video-source <ID>  同名模型来自多个来源时，指定 canvas 或生成源 ID
  --video-source-fl2va / --video-source-ref2va <ID>  指定混排槽位的来源
  --segment-link <模式>    tail-frame 首尾帧接力 / ref2va 尾段参考 / mixed 按镜头混排 / parallel 各镜独立
  --ref2va-tail-seconds <秒>  Ref2VA 每镜参考尾段长度，默认 3（仅当模型声明 videoReference 时生效）
  --resolution <档位>      复述已选分辨率，不静默指定；不同档位支持的单镜时长可能不同
  --video-generation-resolution <档位>
                           视频模型实际生成档位；母版分辨率仍由 --resolution 决定
  --prompt-language <模式> auto / mixed / zh / en / bilingual；英文与双语需要分镜补 prompt_i18n.en
  --from-user              证明路线/模型是用户选的；缺它（也没 --assume）时拒绝写确认记录
  --assume                 用户明确说“你定”后由 Agent 决定，并如实记录来源
  --provider <id>          只看某个供应商
  --force                  连接失败时也允许把 B/C 路线写进项目（用于明确保底）
  --strict-prompt-specs    要求所选模型都有 verified 提示词规范；缺规范或 provisional 都阻断
  --accept-provisional-specs "<依据>"  用户接受未覆盖模型的能力推导写法；需配合 --from-user
  --json                   终端只输出 channel-plan.json

不带选择参数时只做预检并输出选择卡；带 --route 只记录“用户已选路线”，
带 --image-model/--video-model 再记录“用户已选模型”。两步都拿到用户来源后
才写 channel_status=confirmed，后续剧本、分镜和生成脚本直接复用。

确认路线与模型前，先问用户是否还有网页端/独立应用模型；有就先运行
cu_model_probe.mjs --plan，用 Computer Use 观察并截图，用户确认型号后
已确认记录才会进入本清单。
画布 generation_submit=mcp 且没有启用 Computer Use 生成源时，网页端独有模型
会被阻断；启用 generation_source 后可与内置模型一起选择。`);
  process.exit(1);
}

const projectFile = path.join(project, "00_producer/project.json");
const planJsonFile = path.join(project, "00_producer/channel-plan.json");
const planMdFile = path.join(project, "00_producer/channel-plan.md");
const config = readJson(projectFile, {});
const specProblems = outputSpecProblems(config, null, { requireResolution: Object.hasOwn(config, "resolution") || ["user", "assumed"].includes(config.field_sources?.resolution) });
if (config.brief_status === "pending") {
  specProblems.push("创作九项与画幅/分辨率尚未全部确认，不能选择模型或进入生产。");
}
if (specProblems.length && !(args.force && ["B", "C"].includes(String(args.route || "").toUpperCase()))) {
  console.error(`${specProblems.join("\n")}\n先运行 plan_output_spec.mjs 完成两段规格确认，再选择模型。`);
  process.exit(2);
}
const binding = canvasBindingOf(project);
const workspace = path.resolve(
  String(args.workspace || resolveWorkspacePath(project, binding.workspace)),
);
let canvasName;
try {
  canvasName = resolveCanvasName({ project, cliCanvas: args.canvas, workspace });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function modelSpec(item) {
  return `${item.providerId}/${item.modelId}`;
}

function modesOf(item) {
  return (item.mode || [])
    .flat()
    .filter((entry) => typeof entry === "string");
}

/**
 * 首帧能力不是“能用图片”就行：混合参考模型只能把首帧当参考，
 * 不能把构图钉死。渠道预检必须提前说清，不能等 399 个镜头排完再阻断。
 */
function frameCapability(item) {
  const single = selectVideoMode(item, { images: 1 });
  const tail = assertTailBinding(single);
  const dual = selectVideoMode(item, { images: 2 });
  // Ref2VA 的参考视频是可选的：只要模型能接参考图就应判为可用，
  // 不能因为没声明 videoReference 就把纯参考图模型挡在门外。
  const ref2va = selectRef2VAMode(item, { images: 1 });
  return {
    single: single.blocked ? "不支持单图首帧" : single.binding,
    single_warning: single.warning,
    dual_frame: !dual.blocked,
    dual_frame_mode: dual.blocked ? null : dual.mode,
    dual_frame_block_reason: dual.blocked ? dual.warning : null,
    tail_frame: !tail.blocked,
    tail_block_reason: tail.blocked ? tail.warning : null,
    ref2va: !ref2va.blocked,
    ref2va_block_reason: ref2va.blocked ? ref2va.warning : null,
    image_reference: imageReferenceLimit(item),
    video_reference: videoReferenceLimit(item),
    audio_reference: audioReferenceLimit(item),
    // 模型“能接音频”不等于“会按音频驱动唇形”。这里只读取模型/供应商
    // 显式声明，没声明就是 null，下游必须把它当未知并降级，不能猜测。
    lip_sync:
      item?.audioCapability?.lip_sync === true ||
      item?.lip_sync === true
        ? true
        : item?.audioCapability?.lip_sync === false ||
            item?.lip_sync === false
          ? false
          : null,
  };
}

function availabilityOf(item, settings) {
  if (settings.__error) return "状态未知";
  const providerId = item.providerId || item.provider_id;
  if (providerId === "toonflow") {
    return settings.toonflowAccount ? "待余额确认" : "未登录账号";
  }
  const providerConfig = (settings.mediaProviderConfigs || {})[providerId];
  if (!providerConfig) return "未安装供应商";
  return providerConfig.apiKey ? "已配置 key" : "缺 API key";
}

function usable(item) {
  return ["已配置 key", "待余额确认"].includes(item.availability);
}

function summarizeModel(item, settings) {
  const capability = item.type === "video" ? frameCapability(item) : null;
  return {
    spec: modelSpec(item),
    provider_id: item.providerId,
    model_id: item.modelId,
    label: item.label || item.modelId,
    type: item.type,
    modes: modesOf(item),
    mode_groups: (item.mode || []).filter(Array.isArray),
    ...(item.prompt_profile || item.promptProfile ? { prompt_profile: item.prompt_profile || item.promptProfile } : {}),
    image_sizes: item.imageSizes || [],
    image_ratios: item.imageRatios || [],
    duration_resolution: item.durationResolutionMap || [],
    availability: availabilityOf(item, settings),
    selectable: usable({ ...item, availability: availabilityOf(item, settings) }),
    ...(capability ? { frame_capability: capability } : {}),
    ...(capability
      ? { audio_capability: { lip_sync: capability.lip_sync } }
      : {}),
    ...(item.type === "video"
      ? {
          reference_limits: {
            image: imageReferenceLimit(item),
            video: videoReferenceLimit(item),
            audio: audioReferenceLimit(item),
          },
        }
      : {}),
  };
}

function byUsableThenName(left, right) {
  if (left.selectable !== right.selectable) return left.selectable ? -1 : 1;
  return left.spec.localeCompare(right.spec);
}

// 连接失败时仍可复用上次预检清单；但只有用户显式选 B/C 才允许离线落盘。
const previousPlan = readJson(planJsonFile, null);
let connectionError = null;
let imageModels = previousPlan?.image?.models || [];
let videoModels = previousPlan?.video?.models || [];
let canvasId = null;
let settings = {};
let settingsError = null;
let boundWorkspace = "toonflow";

const client = createCanvasClient({ project });
if (!fs.existsSync(workspace)) ensureDir(workspace);
try {
  const target = await client.ensureProject(workspace);
  console.log(`Toonflow 工作区：${workspace}（画布 ${target.canvasId}）`);
  const canvases =
    (await client.call("getCanvas", { include: ["canvases"], limit: 100 }, target)).canvases ||
    [];
  canvasId = canvases.find((item) => item.name === canvasName)?.id;
  if (!canvasId) {
    const created = await client.call("addCanvas", { name: canvasName }, target);
    canvasId = created.canvasId || created.id;
    console.log(`新建画布：${canvasId}`);
  } else {
    await client.call("switchCanvas", { canvasId }, target);
    console.log(`复用画布：${canvasId}`);
  }
  const canvasTarget = {
    connectionId: target.connectionId,
    directory: workspace,
    canvasId,
  };
  const bound = ensureCanvasBinding({ project, canvas: canvasName, workspace });
  boundWorkspace = bound?.workspace || "toonflow";

  const nodeTypes =
    (await client.call("getCanvas", { include: ["nodeTypes"], limit: 100 }, canvasTarget))
      .availableNodeTypes || [];
  const typeOf = (name) =>
    nodeTypes.find((item) => item.label === name || item.type.endsWith(name))?.type;
  const imageType = typeOf("图片生成");
  const videoType = typeOf("视频生成");

  const existingNodes =
    (await client.call("findCanvasNodes", { limit: 100 }, canvasTarget)).nodes || [];
  const byLabel = new Map(existingNodes.map((node) => [node.label, node]));
  const probes = [];
  async function readModels(type, label) {
    if (!type) return [];
    const found = byLabel.get(label);
    let nodeId = found?.id;
    let created = false;
    if (!nodeId) {
      const result = await client.call(
        "addNode",
        { type, position: { x: 120, y: 80 }, label },
        canvasTarget,
      );
      nodeId = result.node?.id;
      created = true;
      probes.push({ nodeId, label, created });
    }
    const nodeConfig = await client.call(
      "nodeTools",
      { nodeId, name: "node:getConfig", args: {} },
      canvasTarget,
    );
    return nodeConfig.models || [];
  }

  imageModels = (await readModels(imageType, "预检 · 图片模型")).map((item) =>
    summarizeModel(item, settings),
  );
  videoModels = (await readModels(videoType, "预检 · 视频模型")).map((item) =>
    summarizeModel(item, settings),
  );

  settings = await client
    .call("getSettings", {}, { connectionId: target.connectionId, directory: workspace })
    .catch((error) => {
      settingsError = error.message;
      return {};
    });
  if (settingsError) settings.__error = settingsError;
  imageModels = imageModels.map((item) => {
    const availability = availabilityOf(item, settings);
    return { ...item, availability, selectable: usable({ ...item, availability }) };
  });
  videoModels = videoModels.map((item) => {
    const availability = availabilityOf(item, settings);
    return { ...item, availability, selectable: usable({ ...item, availability }) };
  });

  for (const probe of probes) {
    if (!probe.created) continue;
    await client
      .call("deleteNodes", { nodeIds: [probe.nodeId] }, canvasTarget)
      .catch(() => {});
  }
} catch (error) {
  connectionError = error.message;
  if (!args.force && !args.route) {
    console.error(`Toonflow 预检失败：${error.message}`);
    console.error(
      "\n请启动并恢复 Toonflow 主窗口后重试；若已确定走 B 首帧运镜或 C 实拍，可加 --route B/C --force 记录保底路线。",
    );
  }
}

// 网页端模型探测是可选的补充源。它只接纳“已有截图、已由用户确认、
// 画布绑定未变化”的记录；旧计划里的探测模型先移除，避免确认失效后
// 仍从缓存清单里被选中。
const canvasConfig = canvasConfigOf(project);
const generationSource = generationSourceOf(project);
const computerUseGeneration = usesComputerUseGeneration(project);
const probeLinks = probeLinksOf(project, "both");
const probeResult = confirmedProbeEntries(project);
imageModels = imageModels.filter((item) => item.source !== "cu-probe");
videoModels = videoModels.filter((item) => item.source !== "cu-probe");
const probeApplied = [];
const probeBlockReasons = [];
for (const entry of probeResult.entries) {
  if (args.provider && entry.provider_id !== String(args.provider)) continue;
  const list = entry.media === "image" ? imageModels : videoModels;
  const decision = probeModelDecision({
    entry,
    generationSubmit: canvasConfig.generationSubmit,
    computerUse: computerUseGeneration,
    generationSource: generationSource.enabled ? generationSource : null,
    existingSpecs: list.map((item) => item.spec),
  });
  if (list.some(item => item.spec === decision.spec && item.generation_source?.id === generationSource.id)) continue;
  if (decision.action === "skip") {
    probeApplied.push({ ...decision, probe_id: entry.id, label: entry.label });
    continue;
  }
  if (decision.action === "block") {
    probeBlockReasons.push(decision.reason);
    probeApplied.push({ ...decision, probe_id: entry.id, label: entry.label });
    continue;
  }
  const summary = summarizeModel(rawModelFromProbe(entry), settings);
  const model = {
    ...summary,
    availability: generationSource.enabled
      ? `${generationSource.uiTarget === "app" ? "应用" : "网页端"}已确认（${generationSource.label} / Computer Use 提交）`
      : `${generationSource.uiTarget === "app" ? "应用" : "网页端"}已确认（Computer Use 提交）`,
    selectable: true,
    source: "cu-probe",
    generation_submit: "computer-use",
    ...(generationSource.enabled
      ? {
          generation_source: {
            id: generationSource.id,
            provider: generationSource.provider,
            label: generationSource.label,
            ui_target: generationSource.uiTarget || "web",
            ...(generationSource.uiTarget === "app"
              ? { app: generationSource.app }
              : { web_url: probeLinks.generation_source?.web_url || null }),
          },
        }
      : {}),
    probe_id: entry.id,
    probe_evidence: entry.evidence?.file || null,
  };
  list.push(model);
  probeApplied.push({
    action: "add",
    spec: model.spec,
    probe_id: entry.id,
    label: model.label,
    reason: null,
  });
}

for (const item of [...imageModels, ...videoModels]) {
  item.generation_submit = item.source === "cu-probe" ? "computer-use" : canvasConfig.generationSubmit;
  item.source_id = item.generation_source?.id || "canvas";
}

imageModels.sort(byUsableThenName);
videoModels.sort(byUsableThenName);

let manualModels = [];
let modelSourceError = null;
const modelSourceName = String(config.model_source?.server || "").trim();
if (modelSourceName) {
  try {
    const source = await listModelSourceModels(project);
    manualModels = source.models.map((item) => ({
      ...item,
      manual_only: true,
      spec: `${source.server}/${item.model || item.modelId || item.id || "unknown"}`,
      label: item.name || item.model || "",
      availability: "仅手动草稿",
    }));
  } catch (error) {
    modelSourceError = error.message;
  }
}

const providerFilter = args.provider ? String(args.provider) : null;
if (providerFilter) {
  imageModels = imageModels.filter((item) => item.provider_id === providerFilter);
  videoModels = videoModels.filter((item) => item.provider_id === providerFilter);
}

const imageReady = imageModels.some((item) => item.selectable);
const videoReady = videoModels.some((item) => item.selectable);
const suggestedRoute = imageReady && videoReady ? "A" : "B";
const blockers = [];
if (!imageReady) blockers.push("没有可用的图片模型；路线 B 会退回信息卡，写实首帧需先补图片 key");
if (!videoReady) blockers.push("没有可用的视频模型；不能走路线 A，可选 B 首帧运镜或先补视频 key");
if (connectionError) blockers.push(`Toonflow 未连接：${connectionError}`);
if (settingsError) blockers.push(`无法读取 Toonflow 供应商设置：${settingsError}`);
for (const reason of probeBlockReasons) {
  if (!blockers.includes(reason)) blockers.push(reason);
}

const routeArg = args.route ? String(args.route).toUpperCase() : null;
if (routeArg && !["A", "B", "C"].includes(routeArg)) {
  console.error(`--route 只能是 A / B / C，收到 "${args.route}"。`);
  process.exit(1);
}
const segmentLinkArg = args["segment-link"]
  ? String(args["segment-link"]).trim().toLowerCase()
  : null;
const promptLanguageArg = args["prompt-language"]
  ? String(args["prompt-language"]).trim().toLowerCase()
  : null;
if (
  promptLanguageArg &&
  !["auto", "mixed", "zh", "en", "bilingual"].includes(promptLanguageArg)
) {
  console.error(
    `--prompt-language 只能是 auto / mixed / zh / en / bilingual，收到 "${args["prompt-language"]}"。`,
  );
  process.exit(1);
}
const resolutionInput = String(
  args.resolution || config.resolution || config.channels?.resolution || config.production_profile?.resolution || "",
).trim() || null;
const resolutionRequested = normalizeResolution(resolutionInput);
if (resolutionInput && !resolutionRequested) {
  console.error(`分辨率 "${resolutionInput}" 不在允许档位：${RESOLUTIONS.join(" / ")}。`);
  process.exit(1);
}
const videoGenerationResolutionInput = String(
  args["video-generation-resolution"] ||
    config.channels?.video_generation_resolution ||
    config.production_profile?.video_generation_resolution ||
    "",
).trim() || null;
const videoGenerationResolutionRequested = normalizeResolution(
  videoGenerationResolutionInput,
);
if (videoGenerationResolutionInput && !videoGenerationResolutionRequested) {
  console.error(
    `视频生成分辨率 "${videoGenerationResolutionInput}" 不在允许档位：${RESOLUTIONS.join(" / ")}。`,
  );
  process.exit(1);
}
const ref2vaTailSeconds =
  args["ref2va-tail-seconds"] === undefined
    ? 3
    : Number(args["ref2va-tail-seconds"]);
if (
  !Number.isFinite(ref2vaTailSeconds) ||
  ref2vaTailSeconds <= 0 ||
  ref2vaTailSeconds > 10
) {
  console.error("--ref2va-tail-seconds 必须是 0–10 之间的正数。");
  process.exit(1);
}
if (
  segmentLinkArg &&
  !["tail-frame", "ref2va", "mixed", "parallel"].includes(segmentLinkArg)
) {
  console.error(
    `--segment-link 只能是 tail-frame / ref2va / mixed / parallel，收到 "${segmentLinkArg}"。`,
  );
  process.exit(1);
}
const requestedModel =
  args["image-model"] ||
  args["video-model"] ||
  args["video-model-fl2va"] ||
  args["video-model-ref2va"] ||
  args.model;
if (requestedModel && manualModels.some((item) =>
  String(requestedModel) === String(item.model) ||
  String(requestedModel).endsWith(`/${item.model}`)
)) {
  console.error(
    "该模型来自外部模型源，只能用于 prepare_creation 手动草稿；自动 A/B 生成请选完整画布里的模型。",
  );
  process.exit(2);
}
const offlineFallback = Boolean(args.force) && ["B", "C"].includes(routeArg);
if (connectionError && requestedModel && !offlineFallback) {
  console.error(
    `Toonflow 未连接，无法核对模型是否真实存在、是否有 key：${connectionError}\n` +
      "先恢复 Toonflow 主窗口再预检，不要按上一次清单盲选模型。\n" +
      "若已确定走 B 首帧运镜或 C 实拍，用 --route B/C --force 记录保底路线。",
  );
  process.exit(1);
}
const configuredRoute = String(config.channels?.route || "").trim().toUpperCase() || null;
const effectiveRoute = routeArg || configuredRoute;
if (routeArg === "B" && segmentLinkArg && segmentLinkArg !== "parallel") {
  console.error("路线 B 没有视频模型，--segment-link 只能是 parallel。");
  process.exit(1);
}
const routeIsB = effectiveRoute === "B";
const autoParallel =
  routeIsB &&
  !segmentLinkArg &&
  (config.segment_link_mode || "tail-frame") !== "parallel";
if (autoParallel) {
  console.warn(
    "路线 B 没有视频模型：segment_link_mode 自动改为 parallel，分镜不能声明尾帧接力。",
  );
}
const effectiveSegmentLink =
  segmentLinkArg ??
  (routeIsB ? "parallel" : config.segment_link_mode ?? "tail-frame");
const wantsMixed = effectiveSegmentLink === "mixed";
const imageArg = args["image-model"] ? String(args["image-model"]) : null;
const videoArg = args["video-model"]
  ? String(args["video-model"])
  : args.model
    ? String(args.model)
    : null;
const videoFl2vaArg = args["video-model-fl2va"]
  ? String(args["video-model-fl2va"])
  : null;
const videoRef2vaArg = args["video-model-ref2va"]
  ? String(args["video-model-ref2va"])
  : null;

function chooseModel(list, spec, flag) {
  if (!spec) return null;
  const sourceFlag = flag.replace("-model", "-source");
  const source = args[sourceFlag.slice(2)];
  const matches = list.filter(item => item.spec === spec || item.model_id === spec);
  if (!source && matches.length > 1 && new Set(matches.map(item => item.source_id)).size > 1) {
    console.error(`${spec} 在多个生成源可用，请用 ${sourceFlag} 指定：${[...new Set(matches.map(item => item.source_id))].join(" / ")}`);
    process.exit(2);
  }
  if (source) list = list.filter(item => item.source_id === source);
  const resolved = resolveDeclaredModel(
    list.map((item) => ({ providerId: item.provider_id, modelId: item.model_id })),
    spec,
  );
  const found = resolved.model
    ? list.find(
        (item) =>
          item.provider_id === resolved.model.providerId &&
          item.model_id === resolved.model.modelId,
      )
    : null;
  if (!found) {
    console.error(`\n${flag} "${spec}"：${resolved.error}\n可选：`);
    console.error(
      list.length
        ? list.map((item) => `  ${item.spec}｜${item.availability}`).join("\n")
        : "  （无，请先连接 Toonflow 预检）",
    );
    process.exit(1);
  }
  if (!found.selectable) {
    console.error(
      `\n${flag} "${found.spec}" 当前不可生成：${found.availability}。` +
        "\n先到 Toonflow 设置补齐 key/余额，或换一个可用模型。",
    );
    process.exit(1);
  }
  return found;
}

const selectedImage = chooseModel(imageModels, imageArg, "--image-model");
const selectedVideo = chooseModel(videoModels, videoArg, "--video-model");
const selectedVideoFl2va = chooseModel(
  videoModels,
  videoFl2vaArg,
  "--video-model-fl2va",
);
const selectedVideoRef2va = chooseModel(
  videoModels,
  videoRef2vaArg,
  "--video-model-ref2va",
);
// 旧预检里的 selected / production_profile 只有在“渠道确已由用户确认”时
// 才能沿用。未确认项目重跑预检时，它们是上一次 Agent 的提案，不能变成
// 既有选择，否则下游会把提案当确认结果回填。
const priorConfirmed = channelConfirmed(config);
function priorModel(list, spec, slot) {
  const route = config.channels?.model_routes?.[slot];
  const candidates = list.filter(item => item.spec === spec);
  if (!route) return candidates.length === 1 ? candidates[0] : null;
  return candidates.find(item => item.source_id === (route.generation_source?.id || "canvas") && item.generation_submit === route.submit);
}
const previousImage = priorConfirmed && previousPlan?.image?.selected
  ? priorModel(imageModels, previousPlan.image.selected, "image")
  : null;
const previousVideo = priorConfirmed && previousPlan?.video?.selected
  ? priorModel(videoModels, previousPlan.video.selected, "video")
  : null;
const previousVideoFl2va = priorConfirmed && previousPlan?.video?.selected_fl2va
  ? priorModel(videoModels, previousPlan.video.selected_fl2va, "video_fl2va")
  : previousVideo;
const previousVideoRef2va = priorConfirmed && previousPlan?.video?.selected_ref2va
  ? priorModel(videoModels, previousPlan.video.selected_ref2va, "video_ref2va")
  : previousVideo;
const configuredVideoFl2va = priorConfirmed && config.channels?.video_model_fl2va
  ? priorModel(videoModels, config.channels.video_model_fl2va, "video_fl2va")
  : null;
const configuredVideoRef2va = priorConfirmed && config.channels?.video_model_ref2va
  ? priorModel(videoModels, config.channels.video_model_ref2va, "video_ref2va")
  : null;
const effectiveVideoFl2va =
  selectedVideoFl2va ||
  selectedVideo ||
  configuredVideoFl2va ||
  previousVideoFl2va ||
  previousVideo;
const effectiveVideoRef2va =
  selectedVideoRef2va ||
  selectedVideo ||
  configuredVideoRef2va ||
  previousVideoRef2va ||
  previousVideo;
const effectiveVideo = wantsMixed
  ? null
  : effectiveSegmentLink === "ref2va"
    ? effectiveVideoRef2va
    : effectiveVideoFl2va;
const effectiveImage = selectedImage || previousImage;
if (wantsMixed && effectiveVideoFl2va && effectiveVideoFl2va.spec === effectiveVideoRef2va?.spec && effectiveVideoFl2va.source_id !== effectiveVideoRef2va.source_id) {
  console.error("同一型号的两条线路不能隐式共用不同来源的能力声明，请统一该型号的生成源或选择不同型号。");
  process.exit(2);
}
const chosen = new Set([effectiveImage, effectiveVideo, ...(wantsMixed ? [effectiveVideoFl2va, effectiveVideoRef2va] : [])]);
for (const list of [imageModels, videoModels]) list.sort((left, right) => Number(chosen.has(right)) - Number(chosen.has(left)));
if (effectiveImage && config.aspect) {
  const problem = ratioSupportProblem(effectiveImage, config.aspect);
  if (problem) {
    console.error(problem);
    process.exit(2);
  }
}
for (const item of [effectiveVideo, effectiveVideoFl2va, effectiveVideoRef2va].filter(Boolean)) {
  const problem = videoRatioSupportProblem(item, config.aspect);
  if (problem) {
    console.error(problem);
    process.exit(2);
  }
}
// 分辨率必须取模型真的声明过的一档：手写一个它没有的档位，
// 生成时会静默回落到最后一档，时长上限也跟着算错。
const generationResolutionRequested =
  videoGenerationResolutionRequested || resolutionRequested;
const resolutionModels = wantsMixed
  ? [effectiveVideoFl2va, effectiveVideoRef2va]
  : [effectiveVideo];
const resolutionChecks = resolutionModels
  .filter(Boolean)
  .map((item) => resolveResolution(item, generationResolutionRequested));
// 混排是一条成片：两个模型必须共用同一个档位，不能各选各的。
// 取交集后按 720P 优先规则挑一档，交集为空就阻断。
const resolutionForMixed = (() => {
  if (!wantsMixed || resolutionChecks.length < 2) return null;
  // 混排只要求两个模型落在同一个标准档位，不要求声明字符串完全一样：
  // 一个只声明 768P、另一个只声明 720P 时，仍同属 720P 档。
  const tierSets = resolutionChecks.map(
    (check) =>
      new Set(
        check.available
          .map((value) => normalizeResolution(value))
          .filter(Boolean),
      ),
  );
  const commonTiers = RESOLUTIONS.filter((tier) =>
    tierSets.every((set) => set.has(tier)),
  );
  if (!commonTiers.length) return { resolution: null, available: [] };
  const preferred =
    generationResolutionRequested && commonTiers.includes(generationResolutionRequested)
      ? generationResolutionRequested
      : commonTiers[0];
  return { resolution: preferred, available: commonTiers };
})();
const resolutionUndefined = resolutionChecks.filter(
  (check) =>
    generationResolutionRequested &&
    !check.declared &&
    check.available.length > 0,
);
if (resolutionUndefined.length) {
  const detail = resolutionModels
    .filter(Boolean)
    .filter((item) => {
      const check = resolveResolution(item, generationResolutionRequested);
      return !check.declared && check.available.length > 0;
    })
    .map(
      (item) =>
        `${item.spec} 只支持 ${
          resolveResolution(item, generationResolutionRequested).available.join("/") ||
          "（未声明档位）"
        }`,
    );
  console.error(
    `视频生成分辨率 "${videoGenerationResolutionInput || generationResolutionRequested}" 不是所选模型声明的档位：\n  ${detail.join("\n  ")}\n` +
      "换一个声明过的档位，或换支持该档位的模型。",
  );
  process.exit(1);
}
const resolutionUndeclared = resolutionChecks.filter(
  (check) =>
    generationResolutionRequested &&
    !check.declared &&
    check.available.length === 0,
);
if (resolutionUndeclared.length) {
  console.warn(
    `所选网页/外部模型未声明时长分辨率表；按用户确认的视频生成档位 ` +
      `${videoGenerationResolutionInput || generationResolutionRequested} 记录，` +
      "生成前仍需在界面核对。",
  );
}
if (wantsMixed && resolutionChecks.length >= 2 && !resolutionForMixed?.resolution) {
  console.error(
    "--segment-link mixed 的两个模型没有共同的分辨率档位：\n" +
      resolutionModels
        .filter(Boolean)
        .map(
          (item) =>
            `  ${item.spec}: ${resolveResolution(item, null).available.join("/") || "（未声明）"}`,
        )
        .join("\n") +
      "\n换模型，或改成分开的两条路线。",
  );
  process.exit(1);
}
const generationResolutionArg =
  (wantsMixed ? resolutionForMixed?.resolution : null) ||
  resolutionChecks
    .map((check) => check.resolution)
    .filter(Boolean)
    .at(-1) ||
  videoGenerationResolutionInput ||
  generationResolutionRequested ||
  null;
// 母版规格取用户本次复述或项目已保存的输出档位；不能拿视频模型实际
// 生成档位覆盖，否则切网页模型会把 1080P 母版降成 768P。
const resolutionArg =
  (args.resolution ? resolutionRequested : null) ||
  resolutionInput ||
  resolutionRequested ||
  null;
const selectsModels = Boolean(
  selectedImage || selectedVideo || selectedVideoFl2va || selectedVideoRef2va,
);
const needsWrite = Boolean(
  routeArg ||
    selectsModels ||
    args["segment-link"] ||
    args["video-generation-resolution"] ||
    promptLanguageArg,
);
const now = new Date().toISOString();

// 路线与模型是两个独立的用户闸门：选路线不等于选模型。
// 没有 --from-user / --assume 证明来源时拒绝写确认记录，避免 Agent
// 自己挑一套渠道再标成“用户已确认”。旧项目只有 route 字段、没有来源时，
// channelConfirmed() 会把它们判成未确认，必须重新走一次闸门。
const proofSource =
  args["from-user"] === true || args["user-chose"] === true
    ? "user"
    : args.assume === true
      ? "assumed"
      : null;
function priorSource(value) {
  const source = String(value?.source || "").trim().toLowerCase();
  return source === "user" || source === "assumed" ? source : null;
}
const previousRouteSelection = config.channels?.route_selection || null;
const previousModelSelection = config.channels?.model_selection || null;
const routeSelectionSource = proofSource || priorSource(previousRouteSelection);
const modelSelectionSource = proofSource || priorSource(previousModelSelection);
if (needsWrite) {
  const missingProof = [];
  if ((routeArg || args["segment-link"]) && !routeSelectionSource) {
    missingProof.push("路线选择来源");
  }
  if (selectsModels && !modelSelectionSource) {
    missingProof.push("模型选择来源");
  }
  if (args["video-generation-resolution"] && !modelSelectionSource) {
    missingProof.push("视频生成档位选择来源");
  }
  if (promptLanguageArg && !routeSelectionSource && !modelSelectionSource) {
    missingProof.push("提示词语言选择来源");
  }
  if (missingProof.length) {
    console.error(
      `拒绝写回渠道：缺少${missingProof.join("、")}。\n` +
        "先让用户选路线与模型，再用 --from-user 写回；\n" +
        "只有用户明确说“你定”才用 --assume。不带这两个参数时只做预检，不改项目。",
    );
    process.exit(1);
  }
}
const productionProfile = effectiveRoute
  ? buildProductionProfile({
      route: effectiveRoute,
      segmentLink: effectiveSegmentLink,
      image: effectiveImage,
      video: effectiveVideo,
      videoFl2va: effectiveVideoFl2va,
      videoRef2va: effectiveVideoRef2va,
      resolution: resolutionArg,
      videoGenerationResolution: generationResolutionArg,
      generatedAt: now,
      referenceVideoMaxSeconds: ref2vaTailSeconds,
    })
  : priorConfirmed
    ? previousPlan?.production_profile || config.production_profile || null
    : null;

// 已确认渠道可能在 Toonflow 升级、供应商下线或插件重装后消失。
// 只在本次没有重新选模型时检查，避免用旧配置干扰一次显式换模型。
const confirmedImageSpec =
  channelConfirmed(config) && config.channels?.image_model
    ? String(config.channels.image_model)
    : null;
const confirmedVideoSpec =
  channelConfirmed(config) && config.channels?.video_model
    ? String(config.channels.video_model)
    : null;
const confirmedVideoFl2vaSpec =
  channelConfirmed(config) && config.channels?.video_model_fl2va
    ? String(config.channels.video_model_fl2va)
    : null;
const confirmedVideoRef2vaSpec =
  channelConfirmed(config) && config.channels?.video_model_ref2va
    ? String(config.channels.video_model_ref2va)
    : null;
const confirmedImage =
  !selectedImage && confirmedImageSpec
    ? priorModel(imageModels, confirmedImageSpec, "image")
    : null;
const confirmedVideo =
  !selectedVideo && confirmedVideoSpec
    ? priorModel(videoModels, confirmedVideoSpec, "video")
    : null;
const confirmedVideoFl2va =
  !selectedVideoFl2va && confirmedVideoFl2vaSpec
    ? priorModel(videoModels, confirmedVideoFl2vaSpec, "video_fl2va")
    : null;
const confirmedVideoRef2va =
  !selectedVideoRef2va && confirmedVideoRef2vaSpec
    ? priorModel(videoModels, confirmedVideoRef2vaSpec, "video_ref2va")
    : null;
const staleChannels = [];
if (!selectedImage && confirmedImageSpec && !confirmedImage) {
  staleChannels.push(`图片模型 ${confirmedImageSpec} 已不在 Toonflow 当前清单`);
} else if (!selectedImage && confirmedImage && !confirmedImage.selectable) {
  staleChannels.push(
    `图片模型 ${confirmedImage.spec} 当前不可生成（${confirmedImage.availability}）`,
  );
}
const confirmedVideoChecks = [
  {
    selected: selectedVideo,
    spec: confirmedVideoSpec,
    model: confirmedVideo,
    label: "视频模型",
  },
  {
    selected: selectedVideoFl2va,
    spec: confirmedVideoFl2vaSpec,
    model: confirmedVideoFl2va,
    label: "FL2VA 视频模型",
  },
  {
    selected: selectedVideoRef2va,
    spec: confirmedVideoRef2vaSpec,
    model: confirmedVideoRef2va,
    label: "Ref2VA 视频模型",
  },
];
const checkedVideoSpecs = new Set();
for (const check of confirmedVideoChecks) {
  if (check.selected || !check.spec || checkedVideoSpecs.has(check.spec)) continue;
  checkedVideoSpecs.add(check.spec);
  if (!check.model) {
    staleChannels.push(`${check.label} ${check.spec} 已不在 Toonflow 当前清单`);
  } else if (!check.model.selectable) {
    staleChannels.push(
      `${check.label} ${check.model.spec} 当前不可生成（${check.model.availability}）`,
    );
  }
}
for (const message of staleChannels) {
  blockers.push(`已确认渠道失效：${message}。重新选择模型后再生成。`);
}

// 提示词规范是独立闸门：模型可用不等于提示词写法可用。
// 规范目录只按完整 provider/modelId 精确匹配，不做名称猜测。
const promptSpecRegistry = readPromptSpecRegistry();
const promptSpecPolicy = promptSpecPolicyOf(config, {
  strict: Boolean(args["strict-prompt-specs"]),
  registry: promptSpecRegistry.registry,
});
function promptSpecModel(model, media, route, label) {
  if (!model) return null;
  return {
    model: {
      spec: model.spec,
      modes: model.modes || model.mode || [],
      ...(model.prompt_profile || model.promptProfile
        ? { prompt_profile: model.prompt_profile || model.promptProfile }
        : {}),
    },
    media,
    route,
    label,
  };
}
const promptSpecModels = [
  promptSpecModel(effectiveImage, "image", "frame", "图片模型"),
  effectiveRoute === "A" && wantsMixed
    ? promptSpecModel(effectiveVideoFl2va, "video", "fl2va", "FL2VA 视频模型")
    : null,
  effectiveRoute === "A" && wantsMixed
    ? promptSpecModel(effectiveVideoRef2va, "video", "ref2va", "Ref2VA 视频模型")
    : effectiveRoute === "A" && effectiveVideo
      ? promptSpecModel(
          effectiveVideo,
          "video",
          effectiveSegmentLink === "ref2va" ? "ref2va" : "fl2va",
          "视频模型",
        )
      : null,
].filter(Boolean);
const promptSpecCheck = promptSpecProblems(promptSpecModels, {
  policy: promptSpecPolicy,
  registry: promptSpecRegistry.registry,
  registryResult: promptSpecRegistry,
});
const promptSpecBlocks = promptSpecCheck.blocking;
for (const item of promptSpecBlocks) {
  const message = `提示词规范：${item.message}`;
  if (!blockers.includes(message)) blockers.push(message);
}
if (promptSpecCheck.warnings.length) {
  console.warn(
    `提示词规范（${promptSpecPolicy}）：${promptSpecCheck.warnings.length} 条提醒；` +
      `运行 node scripts/prompt_specs.mjs --check --project "${project}" 查看。`,
  );
}
// compatible 策略不能把“没有专属规范”当成静默兜底：未覆盖或仅 provisional
// 的模型必须让用户明确接受能力推导写法。接受记录绑定当前 gaps 摘要，
// 之后换模型会自动失效。
const promptSpecGaps = promptSpecCheck.warnings
  .filter((item) =>
    [
      "prompt-spec-missing",
      "prompt-spec-provisional",
      "prompt-spec-family-inferred",
      "prompt-spec-renderer-missing",
    ].includes(item.code),
  )
  .map((item) => ({
    label: item.label,
    spec: item.spec,
    media: item.media,
    route: item.route,
    code: item.code,
    status: item.prompt_spec_status || null,
    renderer: item.prompt_spec_renderer || null,
    ...(item.prompt_spec_inherited_from
      ? { inherited_from: item.prompt_spec_inherited_from }
      : {}),
    message: item.message,
  }));
function promptSpecGapState(item) {
  if (item.code === "prompt-spec-family-inferred") {
    return `同品牌继承 ${item.inherited_from || ""}`.trim();
  }
  if (item.code === "prompt-spec-renderer-missing") {
    return "缺少专用渲染器（通用模板）";
  }
  if (item.code === "prompt-spec-provisional") return "provisional";
  return "无规范";
}
const promptSpecGapsDigest = promptSpecGaps.length
  ? crypto
      .createHash("sha256")
      .update(
        JSON.stringify(
          promptSpecGaps.map(
            ({ label, spec, media, route, code, status, renderer }) => ({
              label,
              spec,
              media,
              route,
              code,
              status,
              renderer,
            }),
          ),
        ),
      )
      .digest("hex")
      .slice(0, 16)
  : null;
const promptSpecAckArg =
  typeof args["accept-provisional-specs"] === "string"
    ? String(args["accept-provisional-specs"]).trim()
    : "";
const previousPromptSpecAck = config.channels?.prompt_spec_ack || null;
const promptSpecAck = (() => {
  if (!promptSpecGapsDigest) return null;
  if (args["accept-provisional-specs"] === true) {
    console.error(
      "拒绝写回提示词规范确认：--accept-provisional-specs 必须带一段接受依据。\n" +
        "例如：--accept-provisional-specs \"用户接受该模型先用能力推导模板\" --from-user",
    );
    process.exit(1);
  }
  if (promptSpecAckArg) {
    const source = proofSource || priorSource(previousPromptSpecAck);
    if (!source) {
      console.error(
        "拒绝写回提示词规范确认：缺少用户来源。\n" +
          "让用户明确接受后，再加 --from-user（或用户说“你定”时用 --assume）。",
      );
      process.exit(1);
    }
    return {
      source,
      note: promptSpecAckArg,
      digest: promptSpecGapsDigest,
      decided_at: now,
    };
  }
  if (
    previousPromptSpecAck &&
    String(previousPromptSpecAck.digest || "") === promptSpecGapsDigest &&
    ["user", "assumed"].includes(
      String(previousPromptSpecAck.source || "").trim().toLowerCase(),
    ) &&
    String(previousPromptSpecAck.note || "").trim()
  ) {
    return previousPromptSpecAck;
  }
  return null;
})();
const promptSpecAckReady = !promptSpecGaps.length || Boolean(promptSpecAck);
if (promptSpecGaps.length && !promptSpecAck) {
  const list = promptSpecGaps
    .map(
      (item) =>
        `${item.spec || item.label}（${item.media}/${item.route}，${promptSpecGapState(item)}）`,
    )
    .join("；");
  const message =
    `提示词规范确认：${list} 没有该型号的厂商已验证规范；` +
    "缺少专用渲染器的线路将使用通用模板，其余使用同品牌继承或能力推导写法。" +
    `用户明确接受后加 --accept-provisional-specs "<依据>" --from-user 重跑。`;
  if (!blockers.includes(message)) blockers.push(message);
}
if (productionProfile) {
  productionProfile.prompt_specs = {
    registry_version: promptSpecCheck.registry_version,
    policy: promptSpecCheck.policy,
    blocking: promptSpecBlocks.length,
    entries: promptSpecCheck.entries.map((item) => ({
      label: item.label,
      spec: item.spec,
      media: item.media,
      route: item.route,
      prompt_spec: item.prompt_spec,
      prompt_spec_status: item.prompt_spec_status,
      prompt_spec_basis: item.prompt_spec_basis,
      prompt_spec_source: item.prompt_spec_source,
      prompt_spec_digest: item.prompt_spec_digest,
    })),
  };
}

// 尾帧接力是项目级策略；选了只有混合参考的视频模型却继续排尾帧，
// 只会在生成阶段逐镜阻断。这里提前把冲突说清，让人当场换模型或改策略。
const wantsTailFrame = effectiveSegmentLink === "tail-frame";
const tailVideoForCheck = selectedVideo || selectedVideoFl2va;
if (
  tailVideoForCheck &&
  wantsTailFrame &&
  tailVideoForCheck.frame_capability &&
  !tailVideoForCheck.frame_capability.tail_frame
) {
  console.error(
    `\n--video-model "${tailVideoForCheck.spec}" 不能做尾帧接力：${tailVideoForCheck.frame_capability.tail_block_reason}。\n` +
      "两种处理：\n" +
      "  1. 换成能钉首帧的模型（预检表 tail-frame=yes 的项）；\n" +
      "  2. 明确改成分镜独立生成：加 --segment-link parallel（会写回 project.json）。\n" +
      "不要带着这个模型生成 399 个 tail-frame 镜头。",
  );
  process.exit(1);
}

const wantsRef2VA = effectiveSegmentLink === "ref2va";
const refVideoForCheck = selectedVideo || selectedVideoRef2va;
if (
  refVideoForCheck &&
  wantsRef2VA &&
  refVideoForCheck.frame_capability &&
  !refVideoForCheck.frame_capability.ref2va
) {
  console.error(
    `\n--video-model "${refVideoForCheck.spec}" 不能做 Ref2VA 尾段参考：${refVideoForCheck.frame_capability.ref2va_block_reason}。\n` +
      "换成声明 imageReference（参考图）的模型，或改用 --segment-link parallel。",
  );
  process.exit(1);
}
if (
  wantsMixed &&
  (routeArg === "A" ||
    selectedVideo ||
    selectedVideoFl2va ||
    selectedVideoRef2va)
) {
  if (!effectiveVideoFl2va || !effectiveVideoRef2va) {
    console.error(
      "\n混排路线必须同时准备两个视频模型槽位：\n" +
        "  --video-model-fl2va <能钉首帧的模型>\n" +
        "  --video-model-ref2va <声明 imageReference 的模型；videoReference 可选>\n" +
        "同一个模型若确实同时具备两种能力，可以把两个参数写成同一个 spec。",
    );
    process.exit(1);
  }
  if (
    effectiveVideoFl2va.frame_capability &&
    !effectiveVideoFl2va.frame_capability.tail_frame
  ) {
    console.error(
      `\n--video-model-fl2va "${effectiveVideoFl2va.spec}" 不能做 FL2VA：` +
        `${effectiveVideoFl2va.frame_capability.tail_block_reason}。换模型后重试。`,
    );
    process.exit(1);
  }
  if (
    effectiveVideoRef2va.frame_capability &&
    !effectiveVideoRef2va.frame_capability.ref2va
  ) {
    console.error(
      `\n--video-model-ref2va "${effectiveVideoRef2va.spec}" 不能做 Ref2VA：` +
        `${effectiveVideoRef2va.frame_capability.ref2va_block_reason}。换模型后重试。`,
    );
    process.exit(1);
  }
}

if (connectionError && needsWrite && !args.force) {
  console.error(
    `Toonflow 未连接，无法核对模型是否可用：${connectionError}\n` +
      "如已确定走 B 首帧运镜或 C 实拍，请加 --force 记录保底路线；否则先恢复 Toonflow 再预检。",
  );
  process.exit(1);
}

if (routeArg === "A" && selectsModels) {
  const videoReadyForRoute = wantsMixed
    ? effectiveVideoFl2va?.selectable && effectiveVideoRef2va?.selectable
    : effectiveVideo?.selectable;
  if (!effectiveImage?.selectable || !videoReadyForRoute) {
    console.error(
      wantsMixed
        ? "路线 A 混排必须同时选定可用的 --image-model、--video-model-fl2va 和 --video-model-ref2va。\n" +
            "图片模型用于首帧，两个视频槽位分别负责 FL2VA 与 Ref2VA 镜头；缺一个都不要提交付费任务。"
        : "路线 A 必须同时选定可用的 --image-model 和 --video-model。\n" +
            "图片模型用于首帧，视频模型用于图生视频；缺一个都不要提交付费任务。",
    );
    process.exit(1);
  }
}
if (routeArg === "A" && !selectsModels) {
  console.warn(
    "已记录路线 A，但还没选模型：媒体生成前必须再让用户选定图片模型与视频模型，\n" +
      "否则 channel_status 停在 partial，分镜脚本不会放行。",
  );
}
if (routeArg === "B" && !effectiveImage && imageReady) {
  console.warn(
    "路线 B 未选图片模型：将退回 make_cards.mjs 信息卡，不是写实首帧。" +
      "要写实画面请补 --image-model。",
  );
}
if (routeArg === "B" && !imageReady) {
  console.warn("没有可用图片模型：路线 B 将使用 make_cards.mjs 的信息卡，不是写实首帧。");
}
if (routeArg === "C") console.warn("路线 C 需要用户提供实拍素材；请在分镜/素材目录里落实后再渲染。");

// 只要本次不换模型、原渠道本次预检仍可用，就不能因为“没带 --route”把
// 已确认状态降级；否则同一次预检会改坏 project.json，下游以为模型没选。
// 这里只认“带用户来源”的确认：旧项目无来源时不会被当成已确认。
const keepsConfirmed =
  !needsWrite &&
  channelConfirmed(config) &&
  staleChannels.length === 0 &&
  promptSpecBlocks.length === 0 &&
  (!Array.isArray(config.channels?.prompt_spec_gaps) || promptSpecAckReady);

const routeSelection = routeArg
  ? {
      route: effectiveRoute,
      source: routeSelectionSource || "unconfirmed",
      decided_at: now,
      ...(args.note ? { note: String(args.note) } : {}),
    }
  : previousRouteSelection;
// effectiveVideo / effectiveVideoFl2va / effectiveVideoRef2va 已按衔接方式
// 解析出真正要用的槽位：ref2va 只占 ref2va 槽，mixed 同时占两个槽。
// 这里直接看解析结果，避免只传 --video-model-ref2va 时被判成“没选模型”。
const modelsComplete =
  effectiveRoute === "A"
    ? Boolean(
        effectiveImage &&
          (wantsMixed
            ? effectiveVideoFl2va && effectiveVideoRef2va
            : effectiveVideo),
      )
    : effectiveRoute === "B" || effectiveRoute === "C";
function modelRouteOf(item) {
  if (!item) return null;
  return {
    spec: item.spec,
    submit: item.generation_submit || (item.source === "cu-probe" ? "computer-use" : "mcp"),
    ...(item.generation_source
      ? { generation_source: item.generation_source }
      : {}),
  };
}
const modelSelection =
  selectsModels && effectiveRoute && effectiveRoute !== "C"
    ? {
        source: modelSelectionSource || "unconfirmed",
        decided_at: now,
        image_model: selectedImage?.spec || confirmedImageSpec || null,
        // ref2va 槽位是从 --video-model-ref2va 选进来的，selectedVideo 为空；
        // 这里记 effectiveVideo（已按衔接方式解析）才是真正选中的模型。
        video_model: wantsMixed ? null : effectiveVideo?.spec || null,
        video_model_fl2va: wantsMixed
          ? selectedVideoFl2va?.spec || confirmedVideoFl2vaSpec || null
          : null,
        video_model_ref2va: wantsMixed
          ? selectedVideoRef2va?.spec || confirmedVideoRef2vaSpec || null
          : null,
        video_generation_resolution: generationResolutionArg,
        ...(args.note ? { note: String(args.note) } : {}),
      }
    : previousModelSelection;
const modelRoutes = {
  image: modelRouteOf(effectiveImage),
  video: wantsMixed ? null : modelRouteOf(effectiveVideo),
  video_fl2va: wantsMixed ? modelRouteOf(effectiveVideoFl2va) : null,
  video_ref2va: wantsMixed ? modelRouteOf(effectiveVideoRef2va) : null,
};
const routeGateReady =
  Boolean(effectiveRoute) && Boolean(priorSource(routeSelection));
const modelGateReady =
  effectiveRoute === "C" ||
  Boolean(modelsComplete && priorSource(modelSelection));
const fullConfirmed =
  routeGateReady &&
  modelGateReady &&
  staleChannels.length === 0 &&
  promptSpecBlocks.length === 0 &&
  promptSpecAckReady;
const nextChannelStatus =
  keepsConfirmed || fullConfirmed
    ? "confirmed"
    : routeGateReady || routeSelection
      ? "partial"
      : "pending";
let status = "pending";
if (needsWrite) status = nextChannelStatus === "confirmed" ? "confirmed" : "partial";
if (!needsWrite && keepsConfirmed) status = "confirmed";
// 显式重选模型时，旧的失效渠道不再阻止本轮写回；但预检本身的阻塞项
// 仍保留在 blockers 里，避免把“已换模型”误报成“连接失败”。
if (needsWrite && selectsModels) {
  const onlyStale = blockers.every((item) => item.startsWith("已确认渠道失效："));
  if (onlyStale) blockers.length = 0;
} else if (staleChannels.length) {
  status = "stale";
} else if (connectionError || settingsError) {
  status = "unavailable";
} else if (!needsWrite && (imageReady || videoReady)) {
  status = "ready";
}

function promptSpecRouteSummary(item) {
  const media = item.type === "image" ? "image" : "video";
  const routes = media === "image" ? ["frame"] : ["fl2va", "ref2va"];
  return Object.fromEntries(
    routes.map((route) => {
      const resolved = resolvePromptSpec(item, {
        route,
        media,
        registry: promptSpecRegistry.registry,
      });
      const registered = ["registry", "model-declared", "family-inferred"].includes(
        resolved.source,
      );
      const renderer = resolved.entry?.renderer || null;
      const rendererRequired = media === "video";
      const dedicated = registered && (!rendererRequired || Boolean(renderer));
      return [
        route,
        {
          source: resolved.source,
          registered,
          covered: dedicated,
          generic: rendererRequired && registered && !renderer,
          needs_acceptance:
            !promptSpecAck &&
            ((registered && !dedicated) || resolved.entry?.status === "provisional"),
          prompt_spec: resolved.entry?.id || null,
          renderer,
          ...(resolved.inherited_from
            ? { inherited_from: resolved.inherited_from }
            : {}),
        },
      ];
    }),
  );
}

// 每次预检都重新识别：新增模型一出现在画布清单里，就带出可能的
// MiniMax / Seedance / Wan 候选；候选只告警，不会自动套专用渲染器。
for (const item of [...imageModels, ...videoModels]) {
  item.family = detectModelFamily(item, {
    registry: promptSpecRegistry.registry,
  });
  item.prompt_spec = promptSpecRouteSummary(item);
}

const plan = {
  generated_at: now,
  project,
  workspace,
  canvas: canvasName,
  canvas_id: canvasId,
  status,
  connection_error: connectionError,
  model_source: modelSourceName || null,
  model_source_error: modelSourceError,
  manual_models: manualModels,
  cu_probe: {
    optional: true,
    file: "00_producer/cu-model-probe.json",
    generation_submit: canvasConfig.generationSubmit,
    computer_use: computerUseGeneration,
    ...(generationSource.enabled
      ? {
          generation_source: {
            id: generationSource.id,
            provider: generationSource.provider,
            label: generationSource.label,
            ui_target: generationSource.uiTarget || "web",
            ...(generationSource.uiTarget === "app"
              ? { app: generationSource.app }
              : { web_url: probeLinks.generation_source?.web_url || null }),
            submit: generationSource.submit,
          },
        }
      : {}),
    links: probeLinks,
    confirmed: probeResult.entries.length,
    invalid: probeResult.invalid.map(({ entry, problems }) => ({
      id: entry.id,
      label: entry.label,
      spec:
        entry.provider_id && entry.model_id
          ? `${entry.provider_id}/${entry.model_id}`
          : null,
      problems,
    })),
    applied: probeApplied,
  },
  suggested_route: suggestedRoute,
  route: effectiveRoute,
  route_selection: routeSelection,
  model_selection: modelSelection,
  image: {
    selected: effectiveImage?.spec || confirmedImageSpec || null,
    models: imageModels,
  },
  video: {
    selected: wantsMixed
      ? null
      : effectiveVideo?.spec || confirmedVideoSpec || null,
    selected_fl2va: wantsMixed
      ? effectiveVideoFl2va?.spec || confirmedVideoFl2vaSpec || null
      : null,
    selected_ref2va: wantsMixed
      ? effectiveVideoRef2va?.spec || confirmedVideoRef2vaSpec || null
      : null,
    models: videoModels,
  },
  video_generation_resolution: generationResolutionArg,
  production_profile: productionProfile,
  prompt_specs: promptSpecCheck,
  prompt_spec_gaps: promptSpecGaps,
  prompt_spec_ack: promptSpecAck,
  blockers,
};
writeJson(planJsonFile, plan);

function markdownTable(models) {
  if (models.length === 0) return "（无）\n";
  const rows = models.map(
    (item) =>
      `| [ ] | \`${item.spec}\` | ${item.label}（${item.source_id}） | ${item.modes.join("/") || "-"} | ${capabilityText(item)} | ${routeSpecText(item)} | ${tierText(item)} | ${item.availability} |`,
  );
  return [
    "| 选择 | 模型 | 名称 | mode | 首帧能力 | 线路 → 渲染器 | 规格 / 档位 | 状态 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n") + "\n";
}

function routeSpecText(item) {
  if (item.type !== "video") return "-";
  const model = {
    spec: item.spec,
    modes: item.modes || item.mode || [],
    ...(item.prompt_profile || item.promptProfile
      ? { prompt_profile: item.prompt_profile || item.promptProfile }
      : {}),
  };
  const cap = item.frame_capability || {};
  const family = detectModelFamily(item, {
    registry: promptSpecRegistry.registry,
  });
  const familyNote =
    family.confidence === "confirmed"
      ? `；${family.family_label} 已登记`
      : family.confidence === "candidate"
        ? `；⚠ ${family.family_label} 候选（未登记）`
        : "";
  return ["fl2va", "ref2va"]
    .map((route) => {
      const capable = route === "fl2va" ? cap.tail_frame : cap.ref2va;
      const resolved = resolvePromptSpec(model, {
        route,
        media: "video",
        registry: promptSpecRegistry.registry,
      });
      const registered = ["registry", "model-declared", "family-inferred"].includes(
        resolved.source,
      );
      const dedicated = registered && Boolean(resolved.entry?.renderer);
      const provisional = resolved.entry?.status === "provisional";
      const fallback = resolved.source === "missing";
      const needsAck = (dedicated && provisional) || (registered && !dedicated) || fallback;
      const renderer = dedicated
        ? resolved.entry.renderer
        : registered
          ? `通用模板${promptSpecAck ? "，已接受" : "，需确认"}`
          : fallback
            ? `能力推导${promptSpecAck ? "，已接受" : "，需确认"}`
            : "规范未覆盖";
      const usable = capable && (dedicated || registered || fallback);
      const state = usable ? (needsAck && !promptSpecAck ? "需确认" : "可选") : "不可选";
      return `${route === "fl2va" ? "FL2VA" : "Ref2VA"} ${
        state
      }（${renderer}）`;
    })
    .join("；") + familyNote;
}

function tierText(item) {
  if (item.type === "video") {
    const maps = item.duration_resolution || [];
    if (!maps.length) return "未声明";
    return maps
      .map((entry) => {
        const durations = (entry.duration || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
        const resolutions = entry.resolution || [];
        const durationText = durations.length
          ? durations.length === 1
            ? `${durations[0]}s`
            : `${durations[0]}–${durations[durations.length - 1]}s`
          : "时长未声明";
        return `${durationText} / ${resolutions.join(",") || "分辨率未声明"}`;
      })
      .join("；");
  }
  const sizes = item.image_sizes || [];
  const ratios = item.image_ratios || [];
  if (!sizes.length && !ratios.length) return "未声明";
  return `${sizes.join(",") || "尺寸未声明"} · ${ratios.join(",") || "比例未声明"}`;
}

function capabilityText(item) {
  const cap = item.frame_capability;
  if (!cap) return "-";
  const parts = [];
  parts.push(cap.tail_frame ? `FL2VA=yes（${cap.single}）` : `FL2VA=no（${cap.single}）`);
  parts.push(
    cap.dual_frame
      ? `双帧=yes（${cap.dual_frame_mode}）`
      : "双帧=no（只接首帧）",
  );
  parts.push(
    cap.ref2va
      ? `Ref2VA=yes（图×${cap.image_reference || 0} / 视频×${cap.video_reference || 0} / 音频×${
          cap.audio_reference || 0
        }）`
      : cap.image_reference || cap.audio_reference
        ? `Ref2VA=no（缺 imageReference 参考图能力；图×${cap.image_reference || 0} / 音频×${
            cap.audio_reference || 0
          }）`
        : "Ref2VA=no（无多模态参考）",
  );
  parts.push(
    cap.lip_sync === true
      ? "真口型=yes（已声明）"
      : cap.audio_reference
        ? "真口型=no/未验证（只借音色）"
        : "真口型=no（无音频参考）",
  );
  return parts.join("；");
}

function videoSlotText(label, video) {
  const refs = [
    Number.isFinite(video.image_reference_limit)
      ? `图×${video.image_reference_limit}`
      : "",
    Number.isFinite(video.video_reference_limit)
      ? `视频×${video.video_reference_limit}`
      : "",
    video.audio_reference
      ? `音频×${video.audio_reference_limit ?? "?"}`
      : "",
  ].filter(Boolean);
  return `${label} ${refs.length ? refs.join(" / ") : "无参考"}；原生音频 ${
    video.native_audio === true ? "已声明" : "未声明"
  }`;
}

function profileText(profile) {
  if (!profile) return "未确认（先选定路线与模型）";
  const seconds = (value) =>
    Number.isFinite(value) && value > 0 ? `${value}s` : "未声明";
  const parts = [
    `路线 ${profile.route || "未选"}`,
    `衔接 ${profile.segment_link_mode || "-"}`,
    ...(profile.video_generation_resolution &&
    profile.video_generation_resolution !== profile.resolution
      ? [
          `母版 ${profile.resolution || "-"} / 视频生成 ${profile.video_generation_resolution}`,
        ]
      : []),
    `单镜最长 ${seconds(profile.max_shot_seconds)}`,
  ];
  if (
    profile.max_shot_seconds_fl2va ||
    profile.max_shot_seconds_ref2va
  ) {
    parts.push(
      `FL2VA ${seconds(profile.max_shot_seconds_fl2va)} / Ref2VA ${seconds(profile.max_shot_seconds_ref2va)}`,
    );
  }
  if (profile.image) {
    parts.push(
      profile.image.multi_reference
        ? `图片参考 multiReference${profile.image.max_reference_images ? `×${profile.image.max_reference_images}` : ""}`
        : "图片参考 无多参考",
    );
  }
  // 混排时必须两个槽位分别报：只取 fl2va 会把 Ref2VA 的图/视频/音频上限全部漏掉。
  if (profile.video?.fl2va) {
    parts.push(videoSlotText("FL2VA 参考", profile.video.fl2va));
  }
  if (profile.video?.ref2va) {
    parts.push(videoSlotText("Ref2VA 参考", profile.video.ref2va));
  }
  if (profile.video && !profile.video.fl2va && !profile.video.ref2va) {
    parts.push(videoSlotText("视频参考", profile.video));
  }
  const budget = profile.motion_budget;
  if (budget?.static_only) {
    parts.push("动作节拍 0（静态构图）");
  } else if (budget) {
    const beats = [
      Number.isFinite(budget.max_beats_fl2va)
        ? `FL2VA ${budget.max_beats_fl2va}`
        : "",
      Number.isFinite(budget.max_beats_ref2va)
        ? `Ref2VA ${budget.max_beats_ref2va}`
        : "",
    ].filter(Boolean);
    if (beats.length) parts.push(`动作节拍估算 ${beats.join(" / ")}`);
    if (budget.strong_first_frame) {
      parts.push(`FL2VA 首帧槽 ${budget.strong_first_frame}`);
    }
  }
  return parts.join("；");
}
const md = `# 输出渠道预检

- 生成时间：${now}
- 工作区：\`${workspace}\`
- 画布：\`${canvasName}\`${canvasId ? `（${canvasId}）` : ""}
- 状态：${status}
- 建议路线：${suggestedRoute}
- 已选路线：${effectiveRoute || "未选"}
- 图片模型：${plan.image.selected || "未选"}
- 视频模型：${
  wantsMixed
    ? `FL2VA=${plan.video.selected_fl2va || "未选"}；Ref2VA=${plan.video.selected_ref2va || "未选"}`
    : plan.video.selected || "未选"
}
- 路线确认：${plan.route_selection ? `已确认（来源：${plan.route_selection.source}）` : "未确认"}
- 模型确认：${plan.model_selection ? `已确认（来源：${plan.model_selection.source}）` : "未确认"}
- 视频生成档位：${plan.video_generation_resolution || "未指定"}（母版规格仍为 ${plan.production_profile?.resolution || "未指定"}）
- 制作约束：${profileText(productionProfile)}
- 提示词语言：${promptLanguageArg || config.channels?.prompt_language || "auto"}（auto 有 prompt_i18n.en 时自动出中英对照；en/bilingual 需分镜补英文块）

## 图片模型

${markdownTable(imageModels)}
## 视频模型

${markdownTable(videoModels)}
先让用户选视频模型，再从该模型标为“可选”的线路里选衔接方式；标为“不可选”的线路
不要列给用户，也不能靠 compatible 策略回退通用模板。线路决定后续提示词渲染器：
FL2VA 与 Ref2VA 即使同属一个模型，也必须各用各的结构。

## 外部网页 / 应用模型盘点（先于模型确认）

- 记录文件：\`00_producer/cu-model-probe.json\`
- 当前画布提交方式：${canvasConfig.generationSubmit}
- 画布网页端：${probeLinks.web_url ? `\`${probeLinks.web_url}\`` : "未配置"}
- 模型选择页：图片 ${probeLinks.media.image?.url ? `\`${probeLinks.media.image.url}\`` : "未配置"}；视频 ${probeLinks.media.video?.url ? `\`${probeLinks.media.video.url}\`` : "未配置"}
${probeLinks.problems.length ? `- 链接配置问题：${probeLinks.problems.join("；")}\n` : ""}- 已确认且可用的网页端模型：${probeResult.entries.length}
- 已失效的确认记录：${probeResult.invalid.length}

上表只包含画布 MCP 能直接返回的模型。确认模型前必须先问用户：
**除画布内置模型外，是否还有网页端或独立应用里的可用模型？**

- 没有：直接按上表选路线和模型。
- 有：先登记生成源或网页目标，再运行 \`cu_model_probe.mjs --plan\`，观察并截图模型选择器；用户确认后重新预检，外部模型会并入同一张表。
- 外部模型与内置模型对用户是同一份候选清单，但提交方式不同：内置模型通常走 \`mcp\`，外部模型走 \`computer-use\`。

${
  probeApplied.length
    ? probeApplied
        .map(
          (item) =>
            `- ${item.action === "add" ? "已并入清单" : item.action === "block" ? "已阻断" : "跳过"}：${item.spec || item.label || item.probe_id}${item.reason ? `（${item.reason}）` : ""}`,
        )
        .join("\n")
    : "- 尚未登记外部模型。若用户确认没有外部模型，可继续；若 MCP 清单缺少网页端模型，先运行 \`cu_model_probe.mjs --plan\`。"
}

探测记录只有同时具备截图证据、完整 \`provider/modelId\`、视频 \`mode\` 和用户确认时才会进入上表。
\`generation_submit=mcp\` 时，网页端独有模型不会列入可选清单。
需要探测时，先运行 \`cu_model_probe.mjs --plan\`，把上面列出的网页端链接发给用户或用 Computer Use 打开，再观察模型选择器；不要把 MCP API 地址当网页端。探测确认只证明模型存在与能力，不替代路线/模型选择。

## 阻塞项

${blockers.length ? blockers.map((item) => `- ${item}`).join("\n") : "- 无"}

## 提示词规范

- 策略：${promptSpecCheck.policy}（目录版本 v${promptSpecCheck.registry_version}）
- 阻断：${promptSpecBlocks.length} 条
- 提醒：${promptSpecCheck.warnings.length} 条
- 待用户接受：${promptSpecGaps.length ? "有（见下表）" : "无"}
- 详细检查：\`node scripts/prompt_specs.mjs --check --project "${project}"\`
${
  promptSpecGaps.length
    ? `
| 模型 | 媒体/线路 | 状态 | 处理 |
| --- | --- | --- | --- |
${promptSpecGaps
  .map(
    (item) =>
      `| \`${item.spec || "-"}\` | ${item.media}/${item.route} | ${
        item.code === "prompt-spec-family-inferred"
          ? `同品牌继承（${item.inherited_from || "已登记型号"}）`
          : item.code === "prompt-spec-provisional"
            ? "provisional"
            : "无专属规范"
      } | ${promptSpecAck ? "已接受" : "需用户确认"} |`,
  )
  .join("\n")}

这些模型没有该型号的厂商已验证规范；有同品牌同线路条目时继承其专用结构，
没有时才使用能力推导写法。用户明确接受后，用：
\`node scripts/plan_channels.mjs --project "${project}" --route <A|B> --from-user --accept-provisional-specs "<接受依据>"\`

换模型后会重新计算，旧的接受记录自动失效。
`
    : ""
}

## 回填命令

路线与模型要分两步，且每一步都必须带上用户来源（\`--from-user\`）。
只有用户明确说“你定”时改用 \`--assume\`。
只带 \`--route\` 只写“已选路线”，此时 \`channel_status=partial\`，还不能写分镜。
路线 A 选完模型后，先看 \`channel-plan.md\` 的“线路 → 渲染器”列：用户只能从该模型
标为“可选”的 FL2VA / Ref2VA 里选衔接方式；不可选线路不要展示，也不要传
\`--segment-link\`。

\`\`\`powershell
# 第一步：只记录用户选定的路线
node scripts/plan_channels.mjs --project "${project}" --route A --from-user

# 第二步（路线 A）：先让用户选定图片模型与视频模型
node scripts/plan_channels.mjs --project "${project}" --route A --from-user \`
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<视频模型>"

# 第三步（可选）：模型确认后，再从其“可选线路”里选衔接方式
# 下面三条命令只能在对应模型/线路标为“可选”时使用

# 路线 A · 独立 Ref2VA：各镜用本镜首帧/参考图生成；模型支持时才接上一镜尾段
node scripts/plan_channels.mjs --project "${project}" --route A --segment-link ref2va --from-user \`
  --image-model "<供应商>/<图片模型>" --video-model "<供应商>/<Ref2VA 视频模型>"

# 路线 A · FL2VA + Ref2VA 按镜头混排：两个视频槽位分别选定
node scripts/plan_channels.mjs --project "${project}" --route A --segment-link mixed --from-user \`
  --image-model "<供应商>/<图片模型>" \`
  --video-model-fl2va "<供应商>/<FL2VA 视频模型>" \`
  --video-model-ref2va "<供应商>/<Ref2VA 视频模型>"

# 路线 B：首帧 + 运镜（无视频模型也能出片）
node scripts/plan_channels.mjs --project "${project}" --route B --from-user \`
  --image-model "<供应商>/<图片模型>"

# 路线 C：实拍混剪（只确认路线即可，不需要模型）
node scripts/plan_channels.mjs --project "${project}" --route C --from-user --force
\`\`\`
`;
ensureDir(path.dirname(planMdFile));
fs.writeFileSync(planMdFile, md, "utf8");

if (needsWrite) {
  const channels = {
    status: nextChannelStatus,
    route: effectiveRoute,
    image_model: plan.image.selected,
    video_model: wantsMixed ? null : plan.video.selected,
    video_model_fl2va: wantsMixed ? plan.video.selected_fl2va : null,
    video_model_ref2va: wantsMixed ? plan.video.selected_ref2va : null,
    model_routes: modelRoutes,
    resolution: resolutionArg,
    ...(generationResolutionArg
      ? { video_generation_resolution: generationResolutionArg }
      : {}),
    prompt_language:
      promptLanguageArg || config.channels?.prompt_language || "auto",
    plan_file: "00_producer/channel-plan.json",
    workspace: boundWorkspace,
    canvas: canvasName,
    checked_at: now,
    connection_error: connectionError,
    ...(routeSelection ? { route_selection: routeSelection } : {}),
    ...(modelSelection ? { model_selection: modelSelection } : {}),
    ...(promptSpecGaps.length
      ? {
          prompt_spec_gaps: promptSpecGaps,
          prompt_spec_gaps_digest: promptSpecGapsDigest,
        }
      : {}),
    ...(promptSpecAck ? { prompt_spec_ack: promptSpecAck } : {}),
  };
  writeJson(projectFile, {
    ...config,
    ...(resolutionArg ? { resolution: resolutionArg, output_spec_status: "confirmed" } : {}),
    field_sources: { ...(config.field_sources || {}), ...(resolutionArg ? { resolution: "user" } : {}) },
    prompt_spec_policy: promptSpecPolicy,
    channel_status: nextChannelStatus,
    channels,
    ...(segmentLinkArg || autoParallel
      ? { segment_link_mode: effectiveSegmentLink }
      : {}),
    ...(productionProfile ? { production_profile: productionProfile } : {}),
    updated_at: now,
  });
}

if (args.json) {
  console.log(JSON.stringify(plan, null, 2));
} else {
  console.log(`\n=== 输出渠道预检（${status}） ===`);
  console.log(`建议路线：${suggestedRoute}${routeArg ? `｜已选：${routeArg}` : ""}`);
  console.log(`\n图片模型（${imageModels.length}）：`);
  for (const item of imageModels) {
    console.log(`  ${item.selectable ? "✓" : "×"} ${item.spec}｜${item.source_id}｜${item.availability}`);
  }
  console.log(`\n视频模型（${videoModels.length}）：`);
  for (const item of videoModels) {
    console.log(
      `  ${item.selectable ? "✓" : "×"} ${item.spec}｜${item.source_id}｜${capabilityText(item)}｜${item.availability}`,
    );
  }
  if (modelSourceName) {
    console.log(`\n外部模型源（仅手动草稿）：${modelSourceName}（${manualModels.length}）`);
    for (const item of manualModels) {
      console.log(`  · ${item.spec}｜${item.label}｜${item.priceLabel || ""}`.trimEnd());
    }
    if (modelSourceError) console.log(`  ! ${modelSourceError}`);
  }
  if (blockers.length) {
    console.log("\n阻塞项：");
    blockers.forEach((item) => console.log(`  - ${item}`));
  }
  if ((!imageReady || !videoReady) && !probeApplied.length) {
    console.log(
      "\n如果模型只出现在网页端或应用界面选择器、MCP 清单没有返回：先运行 " +
        "scripts/cu_model_probe.mjs --plan --media video，再按提示观察截图并让用户确认。",
    );
    if (probeLinks.ui_target === "app" && probeLinks.canvas_app?.id) {
      console.log(`画布应用：${probeLinks.canvas_app.id}`);
    } else if (probeLinks.web_url) {
      console.log(`画布网页端：${probeLinks.web_url}`);
    }
  }
  console.log(`\n选择卡：${planMdFile}`);
  if (!needsWrite) {
    console.log(
      `\n第一步（选路线）：node scripts/plan_channels.mjs --project "${project}" --route A --from-user\n` +
        "第二步（选模型）：再加 --image-model/--video-model 写回；两步都要用户来源。",
    );
    console.log("路线 B 可省略 --video-model；路线 C 只确认路线。Toonflow 不可用时加 --force 记录保底路线。");
  } else {
    console.log(`\n已写回：${projectFile}`);
    if (connectionError) {
      console.log("已记录保底路线，但 Toonflow 未连接；恢复后请重跑预检补模型。");
    } else if (nextChannelStatus !== "confirmed") {
      const specHint =
        promptSpecGaps.length && !promptSpecAck
          ? `\n提示词规范：${promptSpecGaps.map((item) => item.spec || item.label).join("、")} 没有专属规范；` +
            "用户接受能力推导写法后加 --accept-provisional-specs \"<依据>\" --from-user。"
          : "";
      console.log(
        "已记录用户来源，但路线或模型还没选全：channel_status 停在 partial，\n" +
          "写分镜前必须补选模型（图片模型 + 视频模型），让状态变成 confirmed。" +
          specHint,
      );
    } else {
      console.log("后续生成可直接复用已确认的图片/视频模型。");
    }
  }
}

if (promptSpecBlocks.length) {
  console.error("\n提示词规范闸门未通过，渠道不能标为 confirmed：");
  promptSpecBlocks.forEach((item) => console.error(`  - ${item.message}`));
  console.error(
    `\n处理：在 references/model-prompt-specs.json 增加精确条目并升级为 verified，` +
      `或把项目 prompt_spec_policy 改为 compatible（允许能力推导兜底）。`,
  );
  process.exit(2);
}
if (staleChannels.length && !needsWrite) {
  console.error("\n已确认渠道已失效，后续生成会失败：");
  staleChannels.forEach((item) => console.error(`  - ${item}`));
  console.error("重新运行 --route A/B 并指定当前可用模型后再进入资产/首帧阶段。");
  process.exit(2);
}
if (connectionError && !args.force && !needsWrite) process.exit(2);
