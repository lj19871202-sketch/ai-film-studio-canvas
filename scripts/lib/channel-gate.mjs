import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { hashShots } from "./canvas-board.mjs";
import { styleContractOf } from "./style-gate.mjs";
import { promptAdapterContractOf } from "./model-prompt-adapter.mjs";

/**
 * 渠道闸门：只有用户真正选过路线与模型，才允许进入资产生成、首帧与视频。
 *
 * 之前 channel_status 只在部分脚本里检查，sync_canvas / prepare_video_tasks /
 * toonflow_bridge 都能在“未选模型”时继续跑，结果分镜按默认模型写法写完，
 * 到生成阶段才发现模型不支持，整条链路只能重写。这里统一成一个判据。
 */
export function channelGate(project) {
  const file = path.join(project, "00_producer/project.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    config = {};
  }
  const channels = config.channels || {};
  const route = String(channels.route || "").trim().toUpperCase();
  const routeSelection = routeSelectionOf(config);
  const modelSelection = modelSelectionOf(config);
  const confirmed = channelConfirmed(config) && Boolean(route);
  const missing = [];
  if (!route) missing.push("路线 A/B/C");
  else if (!routeSelection) missing.push("路线由用户确认（route_selection.source）");
  // 路线 C 是实拍混剪，只确认路线即可；A/B 还要确认模型。
  if (route && route !== "C" && !modelSelection) {
    missing.push("模型由用户确认（model_selection.source）");
  }
  if (route === "A") {
    if (!channels.image_model) missing.push("图片模型");
    if (
      !channels.video_model &&
      !channels.video_model_fl2va &&
      !channels.video_model_ref2va
    ) {
      missing.push("视频模型");
    }
  }
  missing.push(...promptSpecAckProblems(channels));
  // 路线 B 允许没有图片模型：此时用 make_cards.mjs 出排版信息卡，
  // 不是写实首帧。若把图片模型列为必需，会在下游把这条保底路线锁死。
  return {
    confirmed,
    route,
    channels,
    config,
    missing,
    route_selection: routeSelection,
    model_selection: modelSelection,
  };
}

/**
 * 提示词规范确认。
 *
 * compatible 策略允许没有专属规范的新模型用能力推导模板，但那是“未验证写法”，
 * 不能由脚本默默放行。plan_channels 会把未覆盖/仅 provisional 的模型写进
 * channels.prompt_spec_gaps；用户明确接受后才写 prompt_spec_ack。
 * 换模型导致 gaps 变了，旧确认自动失效。
 */
export function promptSpecAckProblems(channels = {}) {
  const gaps = Array.isArray(channels?.prompt_spec_gaps) ? channels.prompt_spec_gaps : [];
  if (!gaps.length) return [];
  const digest = String(channels?.prompt_spec_gaps_digest || "").trim();
  const ack = channels?.prompt_spec_ack;
  const source = String(ack?.source || "").trim().toLowerCase();
  const specs = gaps.map((item) => item?.spec || item?.label || "未知模型").join("、");
  if (!digest || !ack) {
    return [`提示词规范确认（${specs} 无专属规范，需用户接受能力推导写法）`];
  }
  if (!["user", "assumed"].includes(source) || !String(ack.note || "").trim()) {
    return [`提示词规范确认（${specs} 的接受说明缺少用户来源或依据）`];
  }
  if (String(ack.digest || "") !== digest) {
    return [`提示词规范确认（所选模型已变化，${specs} 需重新确认）`];
  }
  return [];
}

const SELECTION_SOURCES = new Set(["user", "assumed"]);

function normalizeSelection(value) {
  if (!value || typeof value !== "object") return null;
  const source = String(value.source || "").trim().toLowerCase();
  if (!SELECTION_SOURCES.has(source)) return null;
  return { ...value, source };
}

/**
 * 路线选择来源。用户选过 A/B/C 才算数；脚本自己写一个 route 字段不算确认。
 * 只有用户亲口说“你定”时，`--assume` 才会写 `assumed`。
 */
export function routeSelectionOf(config = {}) {
  return normalizeSelection(config?.channels?.route_selection);
}

/** 模型选择来源。选路线不等于选模型，两者必须分开确认。 */
export function modelSelectionOf(config = {}) {
  return normalizeSelection(config?.channels?.model_selection);
}

/**
 * 渠道是否已确认。
 *
 * `channel_status` 是对外唯一状态，`channels.status` 是早期项目留下的副本。
 * 两处任意一处为 confirmed 都算确认，否则 `new_project --brief` 只补顶层、
 * 老项目只写子字段时，同一项目会在不同脚本里得到相反结论。
 *
 * 但状态字符串本身不足以证明“用户选过”：早期版本只要带 `--route` 就会写
 * `confirmed`，Agent 自选路线也能冒充用户确认。因此还要求
 * `route_selection` / `model_selection` 有明确来源（user 或 assumed）。
 * 没有来源的旧项目一律按未确认处理，必须重新走一次用户闸门。
 */
export function channelConfirmed(config = {}) {
  const top = String(config?.channel_status || "").trim().toLowerCase();
  const nested = String(config?.channels?.status || "").trim().toLowerCase();
  if (top !== "confirmed" && nested !== "confirmed") return false;
  const route = String(config?.channels?.route || "").trim().toUpperCase();
  if (!route) return false;
  if (!routeSelectionOf(config)) return false;
  if (route !== "C" && !modelSelectionOf(config)) return false;
  if (promptSpecAckProblems(config?.channels || {}).length) return false;
  return true;
}

/** 已确认渠道里的某个模型；未确认时一律返回 null，避免拿草稿模型去生成。 */
export function confirmedModelOf(config = {}, key) {
  if (!channelConfirmed(config)) return null;
  const value = String(config.channels?.[key] || "").trim();
  return value || null;
}

export function assertChannelConfirmed(project, { context = "生成", allowDraft = false } = {}) {
  const gate = channelGate(project);
  if (gate.confirmed || allowDraft) return gate;
  const detail = gate.missing.length ? `（缺：${gate.missing.join("、")}）` : "";
  throw new Error(
    `输出渠道未确认${detail}：${context}前必须先由用户选定路线与模型。\n` +
      `  node scripts/plan_channels.mjs --project "${project}"\n` +
      "先让用户选路线 A/B/C，再让用户选模型；写回时用 --from-user 记录来源，\n" +
      "只有用户明确说“你定”才能用 --assume。只做草稿校验请显式加 --draft。",
  );
}

/**
 * 分镜-渠道合同。
 *
 * 光有“渠道已确认”还不够：分镜可以先写好、再随便点一个模型，两边照样对不上。
 * 这里把路线、分段衔接方式、图片/视频模型与单镜上限算成一个摘要，写进
 * storyboard.json 的 channel_contract。之后换模型或换路线，摘要就变，
 * 下游一律拒绝把旧分镜当定稿使用。
 */
export function channelContractOf(config, project = null) {
  const channels = config.channels || {};
  config = {
    ...config,
    channels: {
      ...channels,
      ...(config.resolution ? { resolution: config.resolution } : {}),
    },
  };
  const profile = config.production_profile || {};
  // 老项目没有分辨率字段，不能塞一个 null 进摘要：
  // 那会让已封印的分镜全部被判成“渠道变了”。
  const resolution = resolutionOf(config);
  const videoGenerationResolution = videoGenerationResolutionOf(config);
  const externalSources = externalSourceContractOf(channels);
  const payload = {
    route: String(channels.route || "").trim().toUpperCase(),
    segment_link_mode: String(
      config.segment_link_mode || profile.segment_link_mode || "",
    )
      .trim()
      .toLowerCase(),
    image_model: channels.image_model || null,
    video_model: channels.video_model || null,
    video_model_fl2va: channels.video_model_fl2va || null,
    video_model_ref2va: channels.video_model_ref2va || null,
    ...(config.aspect ? { aspect: config.aspect } : {}),
    ...(resolution ? { resolution } : {}),
    ...(videoGenerationResolution ? { video_generation_resolution: videoGenerationResolution } : {}),
    ...(channels.prompt_language && channels.prompt_language !== "auto"
      ? { prompt_language: channels.prompt_language }
      : {}),
    max_shot_seconds_fl2va: profile.max_shot_seconds_fl2va ?? null,
    max_shot_seconds_ref2va: profile.max_shot_seconds_ref2va ?? null,
    prompt_adapter: promptAdapterContractOf({
      image: profile.image || null,
      video: profile.video || null,
    }).digest,
    ...(externalSources ? { external_sources: externalSources } : {}),
    ...(project ? styleContractOf(project) || {} : {}),
  };
  return {
    ...payload,
    digest: crypto
      .createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex")
      .slice(0, 16),
  };
}

/**
 * 外部生成源摘要：只收 “提交方式 + 来源身份”。
 *
 * 同样的 provider/modelId，从画布内置通道换成网页生成源（Computer Use），
 * 制作方式已经不同，旧分镜不能继续算定稿。内置通道不写 model_routes，
 * 或没有 generation_source 时返回 null，老项目摘要保持不变。
 */
function externalSourceContractOf(channels = {}) {
  const routes = channels?.model_routes;
  if (!routes || typeof routes !== "object") return null;
  const out = {};
  for (const slot of ["image", "video", "video_fl2va", "video_ref2va"]) {
    const route = routes[slot];
    if (!route || !route.generation_source) continue;
    const source = route.generation_source;
    out[slot] = {
      spec: route.spec || null,
      submit: route.submit || "computer-use",
      source: String(source.id || source.provider || source.label || ""),
      target: source.ui_target || (source.app ? "app" : "web"),
      web: String(source.web_url || ""),
      app: String(source.app?.id || ""),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** 老项目没有分辨率字段；新项目才有。两者要能区分。 */
export function resolutionOf(config) {
  return (
    String(
      config?.channels?.resolution ||
        config?.resolution ||
        config?.production_profile?.resolution ||
        "",
    ).trim() || null
  );
}

/**
 * 视频生成档位与母版输出规格分开。
 *
 * 母版 `resolution` 决定分镜、首帧尺寸、时间线和最终交付；网页生成源可能
 * 只提供 768P 等模型档位。两者混用会让一次渠道切换把整片母版降级。
 */
export function videoGenerationResolutionOf(config) {
  return (
    String(
      config?.channels?.video_generation_resolution ||
        config?.production_profile?.video_generation_resolution ||
        "",
    ).trim() || null
  );
}

/** 分镜内容摘要：任何镜头被手改，摘要就变，旧封印自动失效。 */
export function storyboardDigestOf(board) {
  const shots = (Array.isArray(board) ? board : board?.shots) || [];
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(shots))
    .digest("hex")
    .slice(0, 16);
}

export function contractDiff(sealed = {}, current = {}) {
  const fields = [
    "route",
    "segment_link_mode",
    "image_model",
    "video_model",
    "video_model_fl2va",
    "video_model_ref2va",
    "max_shot_seconds_fl2va",
    "max_shot_seconds_ref2va",
    "prompt_adapter",
    "style_ref",
    "style_choice_digest",
  ];
  const stable = (value) =>
    value && typeof value === "object" ? JSON.stringify(value) : String(value ?? "");
  // 只在现有值里出现时才比较分辨率，避免老项目被误报。
  if (sealed.aspect || current.aspect) fields.push("aspect");
  if (sealed.resolution || current.resolution) fields.push("resolution");
  if (sealed.video_generation_resolution || current.video_generation_resolution) {
    fields.push("video_generation_resolution");
  }
  if (sealed.prompt_language || current.prompt_language) fields.push("prompt_language");
  if (sealed.external_sources || current.external_sources) fields.push("external_sources");
  return fields
    .filter((field) => stable(sealed[field]) !== stable(current[field]))
    .map((field) => `${field}: ${stable(sealed[field]) || "-"} → ${stable(current[field]) || "-"}`);
}

export function storyboardContractIssues(board, config, project = null) {
  const shots = (Array.isArray(board) ? board : board?.shots) || [];
  // 路线 C 是实拍混剪，没有图片/视频模型档位可对齐；
  // 分镜只作剪辑计划，不要求渠道封印。若之后改回 A/B，
  // 没有章会被重新拦下。
  if (String(config?.channels?.route || "").trim().toUpperCase() === "C") return [];
  const sealed = board?.channel_contract || null;
  if (!sealed) {
    return [
      {
        code: "missing-seal",
        message:
          "分镜还没有渠道封印：说明它是按模型选之前写的，或直接手写绕过了闸门。\n" +
          '  先确认 channels，再跑 node scripts/seal_storyboard.mjs --project "<项目>"',
      },
    ];
  }
  const current = channelContractOf(config, project);
  if (sealed.digest !== current.digest) {
    if (
      project &&
      !sealed.style_ref &&
      current.style_ref &&
      contractDiff(sealed, current).every((item) => item.startsWith("style_"))
    ) {
      return [
        {
          code: "seal-upgrade",
          message:
            "分镜封印缺少导演风格摘要（本次技能升级新增）。重跑 plan_shot_prompts.mjs 复审后会自动补章。",
        },
      ];
    }
    // 本次升级才引入 resolution：旧章没有这个字段，但除了它以外
    // 路线、模型与上限都没变，说明分镜内容没有被换过制作方式。
    // 这种情况归为“可复审”，交给 plan_shot_prompts 复审后自动补盖，
    // 否则老项目会卡在“审计要新章、盖章要新审计”的死锁里。
    if (
      (!sealed.resolution || !sealed.aspect) &&
      (current.resolution || current.aspect) &&
      contractDiff(sealed, current).every((item) =>
        item.startsWith("resolution:") || item.startsWith("aspect:"),
      )
    ) {
      return [
        {
          code: "seal-upgrade",
          message:
            "分镜封印缺少画幅或分辨率（本次技能升级新增）。其他渠道约束未变；重跑 plan_shot_prompts.mjs 复审后会自动补章。",
        },
      ];
    }
    const diff = contractDiff(sealed, current);
    return [
      {
        code: sealed.style_ref !== current.style_ref ? "style-changed" : "channel-changed",
        message:
          "分镜封印与当前渠道不一致：选完模型后改过路线/模型/时长档位，分镜已不代表当前制作方式。\n" +
          (diff.length ? `  变化：${diff.join("；")}\n` : "") +
          "  按新模型复审分镜，再重跑 seal_storyboard.mjs --force 重新封印。",
      },
    ];
  }
  const contentDigest = storyboardDigestOf(board);
  if (sealed.storyboard_digest && sealed.storyboard_digest !== contentDigest) {
    return [
      {
        code: "content-changed",
        message:
          "分镜在封印之后被改过：当前内容没有经过所选模型的时长与节拍复核。\n" +
          "  重跑 node scripts/plan_shot_prompts.mjs 让审计通过，再 seal_storyboard.mjs 重新盖章。",
      },
    ];
  }
  const problems = [];
  if (current.segment_link_mode === "mixed") {
    const missing = shots
      .filter((shot) => !String(shot?.video_route ?? "").trim())
      .map((shot) => shot?.shot_id || "(未命名)");
    if (missing.length) {
      problems.push(
        {
          code: "mixed-missing-route",
          message: `混排分镜缺少 video_route：${missing.join("、")}。每个镜头必须写明 fl2va 或 ref2va，否则三条线路无法逐镜对齐。`,
        },
      );
    }
  }
  return problems;
}

export function storyboardContractProblems(board, config, project = null) {
  return storyboardContractIssues(board, config, project).map((item) => item.message);
}

export function assertStoryboardContract(project, board, { context = "生成" } = {}) {
  const file = path.join(project, "00_producer/project.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    config = {};
  }
  const problems = storyboardContractProblems(board, config, project);
  if (problems.length) {
    throw new Error(
      `分镜与渠道未对齐，${context}前必须先处理：\n${problems
        .map((item) => `- ${item}`)
        .join("\n")}`,
    );
  }
}

/**
 * 自动封印：只在分镜审计真的通过后调用。
 *
 * 之前把封印做成独立手工步骤会绕死：闸门要求先有章，盖章又要求先复审，
 * 而复审脚本本身也看章。现在由审计脚本在通过时写入，Agent 不需要记步骤。
 */
export function sealStoryboard(project, boardFile, board, { reviewedNote = null } = {}) {
  if (Array.isArray(board)) return null;
  const file = path.join(project, "00_producer/project.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  // 自动盖章不能成为“先写分镜、后选模型”的洗白通道。
  // 分镜文件早于渠道确认，就必须有人明确说明按新模型复审了什么。
  const checkedAt = Date.parse(config.channels?.checked_at || "");
  const boardTime = fs.statSync(boardFile).mtimeMs;
  if (Number.isFinite(checkedAt) && boardTime + 1000 < checkedAt && !reviewedNote) {
    throw new Error(
      `分镜文件比渠道确认更早（分镜 ${new Date(boardTime).toISOString()}，渠道 ${config.channels.checked_at}）：` +
        "它是在模型未知时写的，不能自动盖章。\n" +
        "  按当前模型逐镜复审时长、动作密度、参考绑定和接力方式后，重跑：\n" +
        '  node scripts/plan_shot_prompts.mjs --project "<项目>" --confirm-reviewed "<复审说明>"',
    );
  }
  const sealed = {
    ...channelContractOf(config, project),
    status: "sealed",
    sealed_at: new Date().toISOString(),
    storyboard_digest: storyboardDigestOf(board),
    ...(reviewedNote ? { reviewed_note: reviewedNote } : {}),
  };
  fs.writeFileSync(
    boardFile,
    `${JSON.stringify({ ...board, channel_contract: sealed }, null, 2)}\n`,
    "utf8",
  );
  // 封印只改顶层 channel_contract，不动 shots；画布发布的是镜头，
  // 不能因为多了一个章就让 sync_canvas 误判“本地分镜在 push 后改过”。
  refreshCanvasShotsHash(project, board);
  return sealed;
}

function refreshCanvasShotsHash(project, board) {
  const syncFile = path.join(project, "04_storyboard/.canvas-sync.json");
  if (!fs.existsSync(syncFile)) return;
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(syncFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return;
  }
  const shotsHash = hashShots(board);
  // 只在补记 shots 摘要时保留旧的全文件 hash 作为回退依据。
  fs.writeFileSync(
    syncFile,
    `${JSON.stringify({ ...manifest, storyboard_shots_hash: shotsHash }, null, 2)}\n`,
    "utf8",
  );
}
