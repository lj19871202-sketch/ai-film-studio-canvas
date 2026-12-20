import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  canvasConfigOf,
  generationSourceOf,
  inspectPublicWebUrl,
} from "./canvas-provider.mjs";

export const PROBE_MEDIA = ["image", "video"];
export const PROBE_FILE = "00_producer/cu-model-probe.json";
export const PROBE_EVIDENCE_DIR = "08_records/cu-model-probe/evidence";

export const PROBE_CHECKLIST = [
  "先盘点主画布内置模型；再问用户是否还有外部网页端或独立应用里的可用模型。",
  "有外部模型时，打开对应网页端或应用窗口的模型选择器，只观察，不点击生成。",
  "截图必须完整显示当前媒体类型下的模型列表或模型卡片。",
  "逐项记录界面显示名，以及画布实际使用的 providerId / modelId；名称对不上时只能登记为候选。",
  "记录该模型可用的 mode 和参考上限；视频模型必须写清 FL2VA / Ref2VA 所需 mode。",
  "探测只观察模型选择器，不改提示词、不改比例、不提交任务、不计费。",
];

const digest = (value) =>
  crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

function nowIso() {
  return new Date().toISOString();
}

function text(value) {
  return String(value ?? "").trim();
}

function listOf(value) {
  const raw = Array.isArray(value) ? value : String(value ?? "").split(/[,，\n]/);
  return [...new Set(raw.map((item) => text(item)).filter(Boolean))];
}

function limitOf(value) {
  if (value === undefined || value === null || value === "") return null;
  if (value === true || value === false) {
    throw new Error("参考上限必须是 0 或正整数，不能只写 --limit-image 而不给数值。");
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || !Number.isInteger(number)) {
    throw new Error(`参考上限必须是 0 或正整数，收到 "${value}"。`);
  }
  return number;
}

function durationResolutionOf(value) {
  if (value === undefined || value === null || value === "") return [];
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch (error) {
      throw new Error(`--duration-resolution 必须是 JSON 数组：${error.message}`);
    }
  }
  if (!Array.isArray(parsed)) {
    throw new Error("--duration-resolution 必须是数组，例如 '[{\"duration\":[5,10],\"resolution\":[\"720P\"]}]'。");
  }
  return parsed.map((entry, index) => {
    const duration = (Array.isArray(entry?.duration) ? entry.duration : [])
      .map(Number)
      .filter((item) => Number.isFinite(item) && item > 0);
    const resolution = listOf(entry?.resolution);
    if (!duration.length) {
      throw new Error(`--duration-resolution 第 ${index + 1} 项缺少有效 duration。`);
    }
    if (!resolution.length) {
      throw new Error(`--duration-resolution 第 ${index + 1} 项缺少 resolution。`);
    }
    return { duration, resolution };
  });
}

function canvasContextOf(project) {
  const canvas = canvasConfigOf(project);
  const source = generationSourceOf(project);
  return {
    provider: canvas.provider,
    workspace: canvas.workspace,
    board: canvas.board,
    generation_submit: canvas.generationSubmit,
    generation_source: source.enabled
      ? {
          id: source.id,
          provider: source.provider,
          ui_target: source.uiTarget,
          app: source.app || null,
          web_url: source.webUrl || null,
          submit: source.submit,
        }
      : null,
  };
}

function canvasDigestOf(project) {
  const context = canvasContextOf(project);
  return digest({
    provider: context.provider,
    workspace: context.workspace,
    board: context.board,
    generation_source: context.generation_source
      ? {
          id: context.generation_source.id,
          provider: context.generation_source.provider,
          ui_target: context.generation_source.ui_target,
          app: context.generation_source.app,
          web_url: context.generation_source.web_url,
          submit: context.generation_source.submit,
        }
      : null,
  });
}

function sameEndpoint(left, right) {
  try {
    const a = new URL(left);
    const b = new URL(right);
    return (
      a.protocol === b.protocol &&
      a.host === b.host &&
      a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

/**
 * 返回给人打开的网页端地址，以及当前媒体类型对应的模型选择页。
 * 这不是 MCP 端点；调用方应先把它发给用户或用 CU 打开，再开始观察。
 */
export function probeLinksOf(project, media = "both") {
  const mediaList = media === "both" ? PROBE_MEDIA : [media];
  if (!mediaList.every((item) => PROBE_MEDIA.includes(item))) {
    throw new Error("探测链接的 media 只能是 image / video / both。");
  }
  const canvas = canvasConfigOf(project);
  const source = generationSourceOf(project);
  const canvasWeb = inspectPublicWebUrl(canvas.webUrl, "canvas.web_url");
  const problems = [...canvasWeb.problems];
  let canvasWebUrl = canvasWeb.url;
  if (canvasWebUrl && canvas.mcp?.url && sameEndpoint(canvasWebUrl, canvas.mcp.url)) {
    problems.push(
      "canvas.web_url 指向了 MCP API 端点；请改成浏览器里可打开的画布网页端地址。",
    );
    canvasWebUrl = null;
  }
  const sourceWeb = source.enabled
    ? inspectPublicWebUrl(source.webUrl, "generation_source.web_url")
    : { url: null, problems: [] };
  problems.push(...sourceWeb.problems);
  let sourceWebUrl = sourceWeb.url;
  const sourceIsApp = source.enabled && source.uiTarget === "app";
  if (sourceIsApp && !source.app?.id) {
    problems.push(
      `生成源 ${source.label || source.id} 缺少 app.id；界面工具无法定位独立应用窗口。`,
    );
  }
  if (source.enabled && !sourceIsApp && !sourceWebUrl && !sourceWeb.problems.length) {
    problems.push(
      `生成源 ${source.label || source.id} 缺少 web_url；界面工具无法打开模型网页端。`,
    );
  }
  if (sourceWebUrl && source.mcp?.url && sameEndpoint(sourceWebUrl, source.mcp.url)) {
    problems.push(
      "generation_source.web_url 指向了 MCP API 端点；请改成浏览器里可打开的生成源网页端地址。",
    );
    sourceWebUrl = null;
  }
  const activeWebUrl = sourceIsApp ? null : sourceWebUrl || canvasWebUrl;
  const activeWebSource = sourceIsApp
    ? null
    : sourceWebUrl
      ? "generation_source.web_url"
      : canvasWebUrl
        ? "web_url"
        : null;
  const specificOf = (item) => {
    if (source.enabled && source.modelProbeUrls?.[item]) {
      return {
        value: source.modelProbeUrls[item],
        label: `generation_source.model_probe_urls.${item}`,
        source: `generation_source.model_probe_urls.${item}`,
      };
    }
    if (canvas.modelProbeUrls?.[item]) {
      return {
        value: canvas.modelProbeUrls[item],
        label: `canvas.model_probe_urls.${item}`,
        source: `model_probe_urls.${item}`,
      };
    }
    return null;
  };
  const links = {};
  for (const item of mediaList) {
    const specific = specificOf(item);
    if (specific) {
      const checked = inspectPublicWebUrl(specific.value, specific.label);
      problems.push(...checked.problems);
      if (checked.url) {
        links[item] = { url: checked.url, source: specific.source };
        continue;
      }
    }
    links[item] = {
      url: activeWebUrl,
      source: activeWebSource,
    };
  }
  return {
    web_url: activeWebUrl,
    web_source: activeWebSource,
    ui_target: sourceIsApp ? "app" : "web",
    ...(sourceIsApp && source.app?.id ? { app: source.app } : {}),
    canvas_web_url: canvasWebUrl,
    canvas_ui_target: canvas.uiTarget || "web",
    ...(canvas.app?.id ? { canvas_app: canvas.app } : {}),
    ...(source.enabled
      ? {
          generation_source: {
            id: source.id,
            provider: source.provider,
            label: source.label,
            ui_target: source.uiTarget,
            ...(sourceIsApp && source.app?.id ? { app: source.app } : {}),
            web_url: sourceWebUrl,
            submit: source.submit,
          },
        }
      : {}),
    media: links,
    problems: [...new Set(problems)],
  };
}

export function probeFile(project) {
  return path.join(project, PROBE_FILE);
}

export function probeEvidenceRoot(project) {
  return path.join(project, PROBE_EVIDENCE_DIR);
}

function emptyState() {
  return { version: 1, created_at: nowIso(), updated_at: nowIso(), media: {} };
}

export function readProbeState(project) {
  const state = readJson(probeFile(project), null);
  if (!state || state.version !== 1 || typeof state.media !== "object") {
    return emptyState();
  }
  return state;
}

function evidenceInfo(project, value) {
  const raw = text(value);
  if (!raw) throw new Error("--record 必须提供 --evidence <项目内截图>。");
  const absolute = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(project, raw);
  const relative = path.relative(project, absolute).replaceAll("\\", "/");
  if (
    !relative ||
    relative.startsWith("../") ||
    path.isAbsolute(relative) ||
    !relative.startsWith(`${PROBE_EVIDENCE_DIR}/`)
  ) {
    throw new Error(`截图必须放在 ${PROBE_EVIDENCE_DIR}/ 下，收到 "${raw}"。`);
  }
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
    throw new Error(`截图不存在：${relative}`);
  }
  const bytes = fs.readFileSync(absolute);
  if (!bytes.length) throw new Error(`截图为空文件：${relative}`);
  return {
    file: relative,
    sha256: digest(bytes),
    size: bytes.length,
    recorded_at: nowIso(),
  };
}

function evidenceProblems(project, entry) {
  const relative = text(entry?.evidence?.file);
  if (!relative) return ["缺少截图证据。"];
  const absolute = path.join(project, relative);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
    return [`截图证据不存在：${relative}`];
  }
  if (digest(fs.readFileSync(absolute)) !== entry.evidence.sha256) {
    return [`截图证据在登记后发生变化：${relative}`];
  }
  return [];
}

function limitsOf(entry) {
  return {
    image: entry?.limits?.image ?? null,
    video: entry?.limits?.video ?? null,
    audio: entry?.limits?.audio ?? null,
  };
}

function subjectOf(entry) {
  return {
    media: entry.media,
    label: entry.label,
    provider_id: entry.provider_id,
    model_id: entry.model_id,
    modes: entry.modes || [],
    limits: limitsOf(entry),
    duration_resolution: entry.duration_resolution || [],
    prompt_profile: entry.prompt_profile || null,
    native_audio: entry.native_audio ?? null,
    lip_sync: entry.lip_sync ?? null,
    evidence_sha256: entry.evidence?.sha256 || null,
  };
}

function subjectDigestOf(entry) {
  return digest(subjectOf(entry));
}

function entryId(media, providerId, modelId, label) {
  const base = `${media}:${providerId || "candidate"}:${modelId || label}`
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5:_-]+/g, "-")
    .slice(0, 96);
  return `${base}:${digest({ media, providerId, modelId, label }).slice(0, 8)}`;
}

export function probeEntryProblems(project, entry, { requireConfirmed = false } = {}) {
  const problems = [];
  if (!PROBE_MEDIA.includes(entry?.media)) {
    problems.push("媒体类型只能是 image / video。");
  }
  if (!text(entry?.label)) problems.push("缺少界面显示名。");
  if (!text(entry?.provider_id) || !text(entry?.model_id)) {
    problems.push("缺少完整 providerId / modelId，只能作为候选，不能用于生成。");
  }
  if (entry?.media === "video" && !(entry?.modes || []).length) {
    problems.push("视频模型缺少 mode，无法判断 FL2VA / Ref2VA 能力。");
  }
  problems.push(...evidenceProblems(project, entry));
  if (entry?.status === "confirmed" || requireConfirmed) {
    const confirmation = entry?.confirmation || {};
    if (confirmation.source !== "user-confirmed") {
      problems.push("确认记录不是用户来源。");
    }
    if (!text(confirmation.note)) {
      problems.push("确认记录缺少人工说明。");
    }
    if (confirmation.subject_sha256 !== subjectDigestOf(entry)) {
      problems.push("探测记录在确认后被修改，旧确认已失效。");
    }
    if (confirmation.canvas_sha256 !== canvasDigestOf(project)) {
      problems.push("画布绑定在确认后发生变化，旧确认已失效。");
    }
  }
  return problems;
}

export function createProbePlan({ project, media = "both", note = "" } = {}) {
  const mediaList = media === "both" ? PROBE_MEDIA : [media];
  if (!mediaList.every((item) => PROBE_MEDIA.includes(item))) {
    throw new Error("--plan 的 --media 只能是 image / video / both。");
  }
  const state = readProbeState(project);
  const canvas = canvasContextOf(project);
  const stamp = nowIso();
  state.created_at = state.created_at || stamp;
  state.updated_at = stamp;
  state.canvas = canvas;
  for (const item of mediaList) {
    state.media[item] = {
      ...(state.media[item] || {}),
      planned_at: stamp,
      generation_submit: canvas.generation_submit,
      checklist: PROBE_CHECKLIST,
      ...(text(note) ? { note: text(note) } : {}),
    };
    if (!Array.isArray(state.media[item].entries)) state.media[item].entries = [];
  }
  writeJson(probeFile(project), state);
  return state;
}

export function recordProbe({
  project,
  media,
  label,
  providerId = "",
  modelId = "",
  modes = [],
  limits = {},
  durationResolution = [],
  promptProfile = "",
  nativeAudio = null,
  lipSync = null,
  evidence = "",
  note = "",
  id = "",
} = {}) {
  if (!PROBE_MEDIA.includes(media)) {
    throw new Error("--record 的 --media 只能是 image / video。");
  }
  if (!text(label)) throw new Error("--record 必须提供 --label。");
  const state = readProbeState(project);
  if (!state.media?.[media]?.planned_at) {
    throw new Error(`还没有 ${media} 模型探测计划；先运行 --plan --media ${media}。`);
  }
  const normalizedModes = listOf(modes);
  if (media === "video" && !normalizedModes.length) {
    throw new Error("视频模型探测必须提供 --mode，例如 imageReference:9 或 singleImage。");
  }
  const normalizedLimits = {
    image: limitOf(limits.image),
    video: limitOf(limits.video),
    audio: limitOf(limits.audio),
  };
  const normalizedDuration = durationResolutionOf(durationResolution);
  const evidenceRecord = evidenceInfo(project, evidence);
  const provider = text(providerId);
  const model = text(modelId);
  const entries = state.media[media].entries;
  const existing = id
    ? entries.find((entry) => entry.id === id)
    : entries.find((entry) =>
        provider && model
          ? entry.provider_id === provider && entry.model_id === model
          : entry.label === text(label) && !entry.provider_id && !entry.model_id,
      );
  if (id && !existing) throw new Error(`探测记录中找不到 ID "${id}"。`);
  const stamp = nowIso();
  const entry = {
    ...(existing || {}),
    id: existing?.id || entryId(media, provider, model, text(label)),
    media,
    label: text(label),
    provider_id: provider,
    model_id: model,
    identity: provider && model ? "complete" : "candidate",
    modes: normalizedModes,
    limits: normalizedLimits,
    duration_resolution: normalizedDuration,
    prompt_profile: text(promptProfile) || null,
    native_audio: nativeAudio === true ? true : nativeAudio === false ? false : null,
    lip_sync: lipSync === true ? true : lipSync === false ? false : null,
    status: "observed",
    evidence: evidenceRecord,
    recorded_at: stamp,
    confirmed_at: null,
    confirmation: null,
    ...(text(note) ? { note: text(note) } : {}),
  };
  if (existing) {
    const index = entries.findIndex((item) => item.id === existing.id);
    entries[index] = entry;
  } else {
    entries.push(entry);
  }
  state.updated_at = stamp;
  writeJson(probeFile(project), state);
  return entry;
}

function selectTargets(entries, { id = "", label = "", spec = "", all = false } = {}) {
  if (all) return entries.filter((entry) => entry.status === "observed");
  if (id) {
    const found = entries.find((entry) => entry.id === id);
    if (!found) throw new Error(`探测记录中找不到 ID "${id}"。`);
    return [found];
  }
  if (spec) {
    const found = entries.find(
      (entry) => `${entry.provider_id}/${entry.model_id}` === spec,
    );
    if (!found) throw new Error(`探测记录中找不到模型 "${spec}"。`);
    return [found];
  }
  if (label) {
    const found = entries.find((entry) => entry.label === label);
    if (!found) throw new Error(`探测记录中找不到显示名 "${label}"。`);
    return [found];
  }
  const observed = entries.filter((entry) => entry.status === "observed");
  if (observed.length === 1) return observed;
  throw new Error(
    `有 ${observed.length} 条待确认记录；用 --id / --label / --spec 指定一条，或加 --all。`,
  );
}

export function confirmProbes({
  project,
  media,
  id = "",
  label = "",
  spec = "",
  all = false,
  fromUser = false,
  note = "",
} = {}) {
  if (!PROBE_MEDIA.includes(media)) {
    throw new Error("--confirm 的 --media 只能是 image / video。");
  }
  if (!fromUser) {
    throw new Error("模型身份与线路必须由用户确认后加 --from-user。");
  }
  if (!text(note)) {
    throw new Error("--confirm 必须提供 --note，记录用户确认了哪些型号、线路和参考上限。");
  }
  const state = readProbeState(project);
  const entries = state.media?.[media]?.entries || [];
  const targets = selectTargets(entries, { id, label, spec, all });
  if (!targets.length) throw new Error("没有待确认的探测记录。");
  const problems = [];
  for (const entry of targets) {
    // 用户重新确认时，旧 confirmation 只代表上一次绑定，不能反过来
    // 阻止这次显式确认；仍要校验身份、模式和截图这些观察证据。
    const found = probeEntryProblems(
      project,
      { ...entry, status: "observed" },
      { requireConfirmed: false },
    );
    for (const problem of found) problems.push(`${entry.label || entry.id}：${problem}`);
  }
  if (problems.length) throw new Error(problems.join("\n"));
  const stamp = nowIso();
  const canvasSha = canvasDigestOf(project);
  const generationSubmit = canvasContextOf(project).generation_submit;
  for (const entry of targets) {
    entry.status = "confirmed";
    entry.confirmed_at = stamp;
    entry.confirmation = {
      source: "user-confirmed",
      note: text(note),
      confirmed_at: stamp,
      subject_sha256: subjectDigestOf(entry),
      canvas_sha256: canvasSha,
      generation_submit: generationSubmit,
    };
  }
  state.updated_at = stamp;
  writeJson(probeFile(project), state);
  return targets;
}

export function confirmedProbeEntries(project) {
  const state = readProbeState(project);
  const entries = [];
  const invalid = [];
  for (const media of PROBE_MEDIA) {
    for (const entry of state.media?.[media]?.entries || []) {
      if (entry.status !== "confirmed") continue;
      const problems = probeEntryProblems(project, entry, { requireConfirmed: true });
      if (problems.length) invalid.push({ entry, problems });
      else entries.push(entry);
    }
  }
  return { state, entries, invalid };
}

function modesWithLimits(entry) {
  const modes = [...new Set(entry.modes || [])];
  if (entry.native_audio === true && !modes.includes("audio")) modes.push("audio");
  const add = (limit, name) => {
    if (!Number.isFinite(limit) || limit <= 0) return;
    if (modes.some((mode) => new RegExp(`^${name}:\\d+$`).test(mode))) return;
    modes.push(`${name}:${limit}`);
  };
  add(entry.limits?.image, "imageReference");
  add(entry.limits?.video, "videoReference");
  add(entry.limits?.audio, "audioReference");
  return modes;
}

export function rawModelFromProbe(entry) {
  const limits = limitsOf(entry);
  return {
    providerId: entry.provider_id,
    modelId: entry.model_id,
    label: entry.label,
    type: entry.media,
    mode: modesWithLimits(entry),
    durationResolutionMap: entry.duration_resolution || [],
    ...(entry.prompt_profile ? { prompt_profile: entry.prompt_profile } : {}),
    ...(entry.native_audio !== null || entry.lip_sync !== null
      ? {
          audioCapability: {
            ...(entry.native_audio !== null ? { native_audio: entry.native_audio } : {}),
            ...(entry.lip_sync !== null ? { lip_sync: entry.lip_sync } : {}),
          },
        }
      : {}),
    imageReference: limits.image ?? 0,
    videoReference: limits.video ?? 0,
    audioReference: limits.audio ?? 0,
  };
}

export function probeModelDecision({
  entry,
  generationSubmit,
  computerUse = false,
  generationSource = null,
  existingSpecs = [],
} = {}) {
  const spec = `${entry.provider_id}/${entry.model_id}`;
  if (existingSpecs.includes(spec) && !generationSource?.id) {
    return {
      action: "skip",
      spec,
      reason: "MCP 模型清单已返回同名模型，以 MCP 清单为准。",
    };
  }
  const canComputerUse =
    computerUse === true || String(generationSubmit || "mcp") === "computer-use";
  if (!canComputerUse) {
    return {
      action: "block",
      spec,
      reason:
        `网页端模型 ${spec} 不在 MCP 模型清单里，当前画布 generation_submit=` +
        `${generationSubmit || "mcp"}，也没有启用 Computer Use 生成源；不能纳入自动生成。`,
    };
  }
  return {
    action: "add",
    spec,
    reason: null,
    generation_submit: "computer-use",
    generation_source: generationSource?.id || null,
  };
}
