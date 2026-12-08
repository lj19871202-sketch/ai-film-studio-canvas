import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const PROMPT_SPEC_SCHEMA_VERSION = 1;
export const DEFAULT_PROMPT_SPEC_FILE = path.join(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
  "references/model-prompt-specs.json",
);

const STYLES = new Set(["frame-composition", "shot-timeline", "reference-slots"]);
const MEDIA = new Set(["image", "video"]);
const ROUTES = new Set(["frame", "fl2va", "ref2va"]);
const LANGUAGES = new Set(["zh", "en", "mixed"]);
const NEGATIVE_MODES = new Set(["inline", "separate", "unsupported"]);
const BASIS = new Set([
  "official-doc",
  "model-declared",
  "observed-sample",
  "capability-derived",
]);
const STATUS = new Set(["verified", "provisional", "deprecated"]);
const SOURCE_TYPES = new Set([
  "official-doc",
  "sample",
  "vendor-declaration",
  "skill-default",
]);
const POLICIES = new Set(["compatible", "verified"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const REFERENCE_MEDIA = ["image", "video", "audio"];

let cache = null;

export function promptSpecFile() {
  const custom = String(process.env.AI_FILM_PROMPT_SPECS || "").trim();
  return custom ? path.resolve(custom) : DEFAULT_PROMPT_SPEC_FILE;
}

export function clearPromptSpecCache() {
  cache = null;
}

function emptyRegistry() {
  return {
    version: 0,
    updated_at: null,
    policy: "compatible",
    specs: {},
    __missing: true,
  };
}

/**
 * 读取规范目录。解析或结构错误不会抛异常，而是随结果返回，
 * 让真正的闸门决定是否阻断，避免无关脚本因为一个坏 JSON 直接崩溃。
 */
export function readPromptSpecRegistry({ file = promptSpecFile(), fresh = false } = {}) {
  const resolved = path.resolve(file);
  let stat = null;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return {
      file: resolved,
      registry: emptyRegistry(),
      problems: [`提示词规范目录不存在：${resolved}`],
      error: "missing",
    };
  }
  if (
    !fresh &&
    cache &&
    cache.file === resolved &&
    cache.mtimeMs === stat.mtimeMs &&
    cache.size === stat.size
  ) {
    return cache.result;
  }
  let registry = null;
  try {
    registry = JSON.parse(fs.readFileSync(resolved, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    const result = {
      file: resolved,
      registry: emptyRegistry(),
      problems: [`提示词规范目录不是合法 JSON：${error.message}`],
      error: "parse",
    };
    cache = { file: resolved, mtimeMs: stat.mtimeMs, size: stat.size, result };
    return result;
  }
  const problems = validatePromptSpecRegistry(registry);
  const result = {
    file: resolved,
    registry,
    problems,
    error: problems.length ? "invalid" : null,
  };
  cache = { file: resolved, mtimeMs: stat.mtimeMs, size: stat.size, result };
  return result;
}

export function loadPromptSpecRegistry(options = {}) {
  const result = readPromptSpecRegistry(options);
  if (result.problems.length) {
    throw Object.assign(new Error(result.problems.join("\n")), {
      code: 2,
      problems: result.problems,
    });
  }
  return result.registry;
}

function validateEntry(key, spec, at) {
  const where = `specs["${key}"]`;
  const slash = key.indexOf("/");
  if (
    slash <= 0 ||
    slash === key.length - 1 ||
    key !== key.trim() ||
    /\s/.test(key.slice(0, slash)) ||
    !key.slice(slash + 1).trim()
  ) {
    at(`${where}：key 必须是 provider/modelId；provider 不能含空白，首尾不能有空隙。`);
  }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    at(`${where}：必须是对象。`);
    return;
  }
  if (!String(spec.id || "").trim()) at(`${where}.id 不能为空。`);
  if (!STYLES.has(spec.style)) {
    at(`${where}.style 只能是 ${[...STYLES].join(" / ")}。`);
  }
  if (!MEDIA.has(spec.media)) {
    at(`${where}.media 只能是 ${[...MEDIA].join(" / ")}。`);
  }
  const routes = spec.routes;
  if (!Array.isArray(routes) || routes.length === 0) {
    at(`${where}.routes 必须是非空数组。`);
  } else {
    if (new Set(routes).size !== routes.length) {
      at(`${where}.routes 不能重复。`);
    }
    for (const route of routes) {
      if (!ROUTES.has(route)) at(`${where}.routes 含未知路线 "${route}"。`);
    }
    if (spec.media === "image" && routes.some((route) => route !== "frame")) {
      at(`${where}：图片规范只能覆盖 frame 路线。`);
    }
    if (spec.media === "video" && routes.includes("frame")) {
      at(`${where}：视频规范不能覆盖 frame 路线。`);
    }
  }
  if (spec.media === "image" && spec.style !== "frame-composition") {
    at(`${where}：图片规范必须使用 frame-composition。`);
  }
  if (spec.media === "video" && spec.style === "frame-composition") {
    at(`${where}：视频规范不能使用 frame-composition。`);
  }
  if (spec.route_styles !== undefined) {
    if (spec.media !== "video") {
      at(`${where}.route_styles 只用于视频规范。`);
    } else if (!spec.route_styles || typeof spec.route_styles !== "object" || Array.isArray(spec.route_styles)) {
      at(`${where}.route_styles 必须是对象。`);
    } else {
      for (const [route, override] of Object.entries(spec.route_styles)) {
        if (!ROUTES.has(route) || route === "frame") {
          at(`${where}.route_styles 含未知路线 "${route}"。`);
        } else if (!Array.isArray(routes) || !routes.includes(route)) {
          at(`${where}.route_styles.${route} 不在 routes 中。`);
        }
        if (!override || typeof override !== "object" || Array.isArray(override)) {
          at(`${where}.route_styles.${route} 必须是对象。`);
        } else if (override.style !== undefined && !STYLES.has(override.style)) {
          at(`${where}.route_styles.${route}.style 只能是 ${[...STYLES].join(" / ")}。`);
        } else {
          if (
            override.max_chars !== undefined &&
            (!Number.isInteger(override.max_chars) || override.max_chars <= 0)
          ) {
            at(`${where}.route_styles.${route}.max_chars 必须是正整数。`);
          }
          if (
            override.total_reference_limit !== undefined &&
            (!Number.isInteger(override.total_reference_limit) ||
              override.total_reference_limit <= 0)
          ) {
            at(`${where}.route_styles.${route}.total_reference_limit 必须是正整数。`);
          }
          if (
            override.renderer !== undefined &&
            (typeof override.renderer !== "string" ||
              !/^[a-z0-9][a-z0-9-]*$/.test(override.renderer))
          ) {
            at(`${where}.route_styles.${route}.renderer 格式无效。`);
          }
          if (override.reference_limits !== undefined) {
            if (
              !override.reference_limits ||
              typeof override.reference_limits !== "object" ||
              Array.isArray(override.reference_limits)
            ) {
              at(`${where}.route_styles.${route}.reference_limits 必须是对象。`);
            } else {
              for (const [media, limit] of Object.entries(
                override.reference_limits,
              )) {
                if (!REFERENCE_MEDIA.includes(media)) {
                  at(
                    `${where}.route_styles.${route}.reference_limits 含未知媒体 "${media}"。`,
                  );
                } else if (!Number.isInteger(limit) || limit < 0) {
                  at(
                    `${where}.route_styles.${route}.reference_limits.${media} 必须是非负整数。`,
                  );
                }
              }
            }
          }
        }
      }
    }
  }
  if (spec.language !== undefined && !LANGUAGES.has(spec.language)) {
    at(`${where}.language 只能是 ${[...LANGUAGES].join(" / ")}。`);
  }
  if (
    spec.max_chars !== undefined &&
    (!Number.isInteger(spec.max_chars) || spec.max_chars <= 0)
  ) {
    at(`${where}.max_chars 必须是正整数。`);
  }
  if (
    spec.total_reference_limit !== undefined &&
    (!Number.isInteger(spec.total_reference_limit) || spec.total_reference_limit <= 0)
  ) {
    at(`${where}.total_reference_limit 必须是正整数。`);
  }
  if (spec.reference_limits !== undefined) {
    if (
      !spec.reference_limits ||
      typeof spec.reference_limits !== "object" ||
      Array.isArray(spec.reference_limits)
    ) {
      at(`${where}.reference_limits 必须是对象。`);
    } else {
      for (const [media, limit] of Object.entries(spec.reference_limits)) {
        if (!REFERENCE_MEDIA.includes(media)) {
          at(`${where}.reference_limits 含未知媒体 "${media}"。`);
        } else if (!Number.isInteger(limit) || limit < 0) {
          at(`${where}.reference_limits.${media} 必须是非负整数。`);
        }
      }
    }
  }
  if (
    spec.renderer !== undefined &&
    (typeof spec.renderer !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(spec.renderer))
  ) {
    at(`${where}.renderer 必须是小写字母、数字或连字符组成的标识。`);
  }
  if (spec.section_order !== undefined) {
    if (
      !Array.isArray(spec.section_order) ||
      spec.section_order.some((item) => typeof item !== "string" || !item.trim())
    ) {
      at(`${where}.section_order 必须是非空字符串数组。`);
    } else if (new Set(spec.section_order).size !== spec.section_order.length) {
      at(`${where}.section_order 不能重复。`);
    }
  }
  if (spec.reference_labels !== undefined) {
    if (
      !spec.reference_labels ||
      typeof spec.reference_labels !== "object" ||
      Array.isArray(spec.reference_labels)
    ) {
      at(`${where}.reference_labels 必须是对象。`);
    } else {
      for (const [media, label] of Object.entries(spec.reference_labels)) {
        if (!["image", "video", "audio"].includes(media)) {
          at(`${where}.reference_labels 含未知媒体 "${media}"。`);
        }
        if (typeof label !== "string" || !label.trim()) {
          at(`${where}.reference_labels.${media} 必须是非空字符串。`);
        }
      }
    }
  }
  if (spec.negative_mode !== undefined && !NEGATIVE_MODES.has(spec.negative_mode)) {
    at(`${where}.negative_mode 只能是 ${[...NEGATIVE_MODES].join(" / ")}。`);
  }
  if (spec.instructions !== undefined) {
    if (
      !Array.isArray(spec.instructions) ||
      spec.instructions.some((item) => typeof item !== "string" || !item.trim())
    ) {
      at(`${where}.instructions 必须是非空字符串数组。`);
    }
  }
  if (!BASIS.has(spec.basis)) {
    at(`${where}.basis 只能是 ${[...BASIS].join(" / ")}。`);
  }
  if (!STATUS.has(spec.status)) {
    at(`${where}.status 只能是 ${[...STATUS].join(" / ")}。`);
  }
  if (!spec.source || typeof spec.source !== "object" || Array.isArray(spec.source)) {
    at(`${where}.source 必须记录来源对象。`);
  } else {
    if (!SOURCE_TYPES.has(spec.source.type)) {
      at(`${where}.source.type 只能是 ${[...SOURCE_TYPES].join(" / ")}。`);
    }
    if (spec.status === "verified") {
      if (spec.basis === "capability-derived") {
        at(`${where}：verified 不能以 capability-derived 为依据。`);
      }
      if (spec.source.type === "skill-default") {
        at(`${where}：verified 不能只有 skill-default 来源。`);
      }
      if (!spec.source.checked_at) {
        at(`${where}：verified 必须写 source.checked_at。`);
      } else if (!ISO_DATE.test(String(spec.source.checked_at))) {
        at(`${where}.source.checked_at 必须是 YYYY-MM-DD。`);
      }
      if (spec.source.type === "official-doc" && !spec.source.url) {
        at(`${where}：official-doc 必须写 source.url。`);
      }
    }
  }
}

export function validatePromptSpecRegistry(registry) {
  const problems = [];
  const at = (message) => problems.push(message);
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    at("规范目录必须是对象。");
    return problems;
  }
  if (!Number.isInteger(registry.version) || registry.version < 1) {
    at("version 必须是 ≥1 的整数。");
  }
  if (registry.updated_at !== undefined && !ISO_DATE.test(String(registry.updated_at))) {
    at("updated_at 必须是 YYYY-MM-DD。");
  }
  if (registry.policy !== undefined && !POLICIES.has(registry.policy)) {
    at(`policy 只能是 ${[...POLICIES].join(" / ")}。`);
  }
  if (!registry.specs || typeof registry.specs !== "object" || Array.isArray(registry.specs)) {
    at("specs 必须是对象。");
    return problems;
  }
  for (const [key, spec] of Object.entries(registry.specs)) {
    validateEntry(key, spec, at);
  }
  return problems;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, stableValue(value[key])]),
    );
  }
  return value;
}

export function promptSpecDigest(entry) {
  if (!entry) return null;
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(stableValue(entry)))
    .digest("hex")
    .slice(0, 16);
}

export function promptSpecKeyOf(model) {
  if (!model) return null;
  const spec = String(model.spec || "").trim();
  if (spec) return spec;
  const provider =
    model.providerId ||
    model.provider_id ||
    model.provider?.id ||
    (typeof model.provider === "string" ? model.provider : "");
  const modelId = model.modelId || model.model_id || model.id;
  return provider && modelId ? `${provider}/${modelId}` : null;
}

/**
 * 名称只用来发现“可能是某个家族”的候选，不能直接当成规范。
 * 真正套用专用渲染器仍然必须命中精确 provider/modelId，或模型自带
 * prompt_profile 的渲染器声明。
 */
const FAMILY_RULES = [
  {
    family: "minimax",
    label: "MiniMax",
    strong: [
      { re: /minimax/i, marker: "minimax" },
      { re: /hailuo|海螺/i, marker: "hailuo" },
    ],
    weak: [{ re: /\bh3\b/i, marker: "h3" }],
    renderer: /^minimax-h3-/,
  },
  {
    family: "seedance",
    label: "Seedance",
    strong: [{ re: /seedance/i, marker: "seedance" }],
    weak: [],
    renderer: /^seedance2(-fl2va)?$/,
  },
  {
    family: "wan",
    label: "Wan",
    strong: [
      { re: /\bwan[-_. ]?\d/i, marker: "wan" },
      { re: /通义万相|wanx/i, marker: "wan" },
    ],
    weak: [{ re: /\bwan\b/i, marker: "wan" }],
    renderer: /^wan-/,
  },
];

function familyRule(family) {
  return FAMILY_RULES.find((item) => item.family === family) || null;
}

function familySignals(model, family) {
  const rule = familyRule(family);
  if (!model || !rule) return [];
  const declared = model.prompt_profile || model.promptProfile || {};
  const fields = [
    ["providerId", model.providerId || model.provider_id],
    ["modelId", model.modelId || model.model_id || model.id],
    ["label", model.label || model.name],
    ["family", model.family || model.modelFamily || model.vendor],
    ["prompt_profile.id", declared.id],
    ["prompt_profile.renderer", declared.renderer],
    [
      "prompt_profile.route_styles",
      Object.values(declared.route_styles || {})
        .map((item) => item?.renderer)
        .filter(Boolean)
        .join(" "),
    ],
  ];
  const signals = [];
  for (const [field, raw] of fields) {
    const value = String(raw || "").trim();
    if (!value) continue;
    const strong = rule.strong.find((item) => item.re.test(value));
    if (strong) {
      signals.push({ field, value, marker: strong.marker, strength: "strong" });
      continue;
    }
    const weak = rule.weak.find((item) => item.re.test(value));
    if (weak) {
      signals.push({ field, value, marker: weak.marker, strength: "weak" });
    }
  }
  return signals;
}

export function minimaxSignals(model) {
  return familySignals(model, "minimax");
}

export function detectModelFamily(model, { registry = null } = {}) {
  const reg = registry || readPromptSpecRegistry().registry;
  const key = promptSpecKeyOf(model);
  const entry = key ? reg.specs?.[key] || null : null;
  const declared = model?.prompt_profile || model?.promptProfile || null;
  const declaredRenderers = [
    declared?.renderer,
    ...Object.values(declared?.route_styles || {}).map((item) => item?.renderer),
  ].filter(Boolean);
  const registryRenderers = [
    entry?.renderer,
    ...Object.values(entry?.route_styles || {}).map((item) => item?.renderer),
  ].filter(Boolean);
  const registryRule = entry
    ? FAMILY_RULES.find((rule) =>
        rule.strong.some((item) =>
          item.re.test(`${key || ""} ${entry.id || ""}`),
        ),
      )
    : null;
  if (registryRule) {
    return {
      family: registryRule.family,
      family_label: registryRule.label,
      confidence: "confirmed",
      source: "registry",
      key,
      prompt_spec: entry.id || null,
      signals: [],
    };
  }
  const rendererRule = FAMILY_RULES.find((rule) =>
    [...declaredRenderers, ...registryRenderers].some(
      (renderer) => rule.renderer && rule.renderer.test(String(renderer)),
    ),
  );
  if (rendererRule) {
    return {
      family: rendererRule.family,
      family_label: rendererRule.label,
      confidence: "confirmed",
      source: declaredRenderers.length ? "model-declared" : "registry",
      key,
      prompt_spec: entry?.id || declared?.id || null,
      signals: [],
    };
  }
  let best = null;
  for (const rule of FAMILY_RULES) {
    const signals = familySignals(model, rule.family);
    if (!signals.length) continue;
    const score = signals.reduce(
      (total, signal) => total + (signal.strength === "strong" ? 2 : 1),
      0,
    );
    if (!best || score > best.score) best = { rule, signals, score };
  }
  if (best) {
    return {
      family: best.rule.family,
      family_label: best.rule.label,
      confidence: "candidate",
      source: "name-signal",
      key,
      prompt_spec: entry?.id || null,
      signals: best.signals,
    };
  }
  return {
    family: null,
    family_label: null,
    confidence: "none",
    source: "none",
    key,
    prompt_spec: entry?.id || null,
    signals: [],
  };
}

function defaultStyle(route) {
  return route === "ref2va"
    ? "reference-slots"
    : route === "fl2va"
      ? "shot-timeline"
      : "frame-composition";
}

function declaredEntry(declared, { media, route }) {
  const style = declared.style || defaultStyle(route);
  const declaredRoutes = Array.isArray(declared.routes) && declared.routes.length
    ? declared.routes
    : Object.keys(declared.route_styles || {}).length
      ? Object.keys(declared.route_styles)
      : [route];
  return {
    id: declared.id || `${style}-v1`,
    style,
    media,
    routes: declaredRoutes,
    ...(declared.route_styles ? { route_styles: declared.route_styles } : {}),
    language: declared.language || "mixed",
    ...(declared.max_chars ? { max_chars: declared.max_chars } : {}),
    ...(declared.total_reference_limit
      ? { total_reference_limit: declared.total_reference_limit }
      : {}),
    ...(declared.reference_limits
      ? { reference_limits: declared.reference_limits }
      : {}),
    ...(declared.renderer ? { renderer: declared.renderer } : {}),
    section_order: declared.section_order || [],
    reference_labels: declared.reference_labels || null,
    negative_mode: declared.negative_mode || "inline",
    instructions: declared.instructions || [],
    basis: "model-declared",
    status: "verified",
    source: { type: "vendor-declaration", url: "", checked_at: null },
    __declared: true,
  };
}

function withRouteOverride(entry, route) {
  const override = entry?.route_styles?.[route];
  if (!override) return entry;
  return {
    ...entry,
    ...override,
    style: override.style || entry.style,
    routes: entry.routes,
    media: entry.media,
    route_styles: undefined,
  };
}

function lookupRegistryEntry(reg, ref) {
  const wanted = String(ref || "").trim();
  if (!wanted) return null;
  if (reg.specs?.[wanted]) return { key: wanted, entry: reg.specs[wanted] };
  for (const [key, entry] of Object.entries(reg.specs || {})) {
    if (entry?.id === wanted) return { key, entry };
  }
  return null;
}

function resolveRegistryEntry(found, { key, route, media, reg }) {
  const entry = withRouteOverride(found, route);
  const base = {
    key,
    route,
    media,
    entry,
    digest: promptSpecDigest(entry),
    registryVersion: reg.version,
  };
  if (found.status === "deprecated") {
    return { ...base, source: "deprecated" };
  }
  if (found.media !== media) {
    return { ...base, source: "media-mismatch" };
  }
  if (!found.routes.includes(route)) {
    return { ...base, source: "route-mismatch" };
  }
  return { ...base, source: "registry" };
}

function declaredRendererEntry(reg, renderer, { media, route, key }) {
  const found = Object.entries(reg.specs || {}).find(
    ([, entry]) =>
      entry?.media === media &&
      (entry.renderer === renderer ||
        Object.values(entry.route_styles || {}).some(
          (override) => override?.renderer === renderer,
        )),
  );
  if (!found) return null;
  const [sourceKey, sourceEntry] = found;
  const resolved = resolveRegistryEntry(sourceEntry, {
    key: sourceKey,
    route,
    media,
    reg,
  });
  if (resolved.source !== "registry") return resolved;
  return {
    ...resolved,
    key,
    source: "model-declared",
    entry: {
      ...resolved.entry,
      source: { type: "vendor-declaration", url: "", checked_at: null },
      __declared: true,
    },
  };
}

/**
 * 同品牌兜底：同一 family、同一媒体、同一线路已有专用渲染器时，
 * 新型号可以继承该结构，而不是退回完全通用的能力推导。
 *
 * 必须已有同品牌同线路的精确规范；结果标记为 family-inferred +
 * provisional，严格策略仍会阻断。
 */
function familyFallbackEntry(model, { key, route, media, reg }) {
  const family = detectModelFamily(model, { registry: reg });
  if (!family?.family || family.confidence === "none") return null;
  const candidates = [];
  for (const [sourceKey, entry] of Object.entries(reg.specs || {})) {
    if (!entry || entry.media !== media || entry.status === "deprecated") continue;
    if (!Array.isArray(entry.routes) || !entry.routes.includes(route)) continue;
    const slash = sourceKey.indexOf("/");
    const sourceFamily = detectModelFamily(
      { spec: sourceKey, modelId: slash >= 0 ? sourceKey.slice(slash + 1) : sourceKey },
      { registry: reg },
    );
    if (sourceFamily.family !== family.family) continue;
    const resolved = resolveRegistryEntry(entry, {
      key: sourceKey,
      route,
      media,
      reg,
    });
    if (resolved.source !== "registry") continue;
    // 只认请求线路上的渲染器；不能拿同一条目其他线路的结构顶替。
    const renderer = resolved.entry?.renderer || null;
    if (!renderer) continue;
    candidates.push({ sourceKey, resolved, renderer });
  }
  if (!candidates.length) return null;
  candidates.sort(
    (a, b) =>
      String(a.sourceKey).localeCompare(String(b.sourceKey)) ||
      String(a.renderer).localeCompare(String(b.renderer)),
  );
  const picked = candidates[0];
  const entry = {
    ...picked.resolved.entry,
    id: `${picked.resolved.entry.id}-family-inferred`,
    basis: "family-inferred",
    status: "provisional",
    source: {
      type: "family-inheritance",
      url: "",
      checked_at: null,
      inherited_from: picked.sourceKey,
      family: family.family,
    },
  };
  return {
    key,
    route,
    media,
    source: "family-inferred",
    entry,
    digest: promptSpecDigest(entry),
    registryVersion: reg.version,
    inherited_from: picked.sourceKey,
    family: family.family,
  };
}

/**
 * 解析顺序：模型声明 prompt_profile > 规范目录精确 provider/modelId
 * > 同品牌同线路兜底 > 能力推导。
 */
export function resolvePromptSpec(
  model,
  { route = null, media = "video", registry = null } = {},
) {
  const reg = registry || readPromptSpecRegistry().registry;
  const routeKey = route || (media === "image" ? "frame" : "ref2va");
  const key = promptSpecKeyOf(model);
  const declaredRaw = model?.prompt_profile || model?.promptProfile || null;
  const declared =
    declaredRaw && typeof declaredRaw === "object" && !Array.isArray(declaredRaw)
      ? declaredRaw
      : null;
  // 外部生成源的探测记录通常只能把 prompt_profile 写成字符串。它可以是
  // 规范目录的完整 key、规范 ID，或已实现的渲染器名；不能再被当成空对象。
  if (typeof declaredRaw === "string" && declaredRaw.trim()) {
    const ref = declaredRaw.trim();
    const found = lookupRegistryEntry(reg, ref);
    if (found) {
      return resolveRegistryEntry(found.entry, {
        key: found.key,
        route: routeKey,
        media,
        reg,
      });
    }
    const rendererResolved = declaredRendererEntry(reg, ref, {
      media,
      route: routeKey,
      key,
    });
    if (rendererResolved) return rendererResolved;
    return {
      key,
      route: routeKey,
      media,
      source: "invalid-model-declared",
      entry: null,
      digest: null,
      registryVersion: reg.version,
      message:
        `prompt_profile "${ref}" 无法解析：请写规范目录的完整 provider/modelId、` +
        `规范 ID，或已实现的渲染器名（如 minimax-h3-ref2va、seedance2、seedance2-fl2va）。`,
    };
  }
  if (declared) {
    const baseEntry = declaredEntry(declared, { media, route: routeKey });
    const entry = withRouteOverride(baseEntry, routeKey);
    return {
      key,
      route: routeKey,
      media,
      source: baseEntry.routes.includes(routeKey) ? "model-declared" : "route-mismatch",
      entry,
      digest: promptSpecDigest(entry),
      registryVersion: reg.version,
    };
  }
  if (!key) {
    return {
      key: null,
      route: routeKey,
      media,
      source: "missing",
      entry: null,
      digest: null,
      registryVersion: reg.version,
      message: "模型没有 provider/modelId，无法精确匹配提示词规范。",
    };
  }
  const found = reg.specs?.[key] || null;
  if (!found) {
    const familyFallback = familyFallbackEntry(model, {
      key,
      route: routeKey,
      media,
      reg,
    });
    if (familyFallback) return familyFallback;
    return {
      key,
      route: routeKey,
      media,
      source: "missing",
      entry: null,
      digest: null,
      registryVersion: reg.version,
    };
  }
  return resolveRegistryEntry(found, {
    key,
    route: routeKey,
    media,
    reg,
  });
}

export function promptSpecPolicyOf(
  config = {},
  { strict = false, registry = null } = {},
) {
  if (strict) return "verified";
  const projectPolicy = String(config.prompt_spec_policy || "").trim().toLowerCase();
  if (POLICIES.has(projectPolicy)) return projectPolicy;
  const reg = registry || readPromptSpecRegistry().registry;
  const registryPolicy = String(reg.policy || "").trim().toLowerCase();
  return POLICIES.has(registryPolicy) ? registryPolicy : "compatible";
}

function pushProblem(problems, entry, code, message, blocking) {
  problems.push({ code, message, blocking, ...entry });
}

/**
 * 逐个模型检查规范覆盖。compatible 允许能力推导兜底并记警告；
 * verified 要求每个实际选中的模型都有 verified 规范。
 */
export function promptSpecProblems(
  models = [],
  { policy = "compatible", registry = null, registryResult = null } = {},
) {
  const result = registryResult || readPromptSpecRegistry();
  const reg = registry || result.registry;
  const effectivePolicy = POLICIES.has(policy) ? policy : "compatible";
  const entries = [];
  const problems = [];
  if (models.length && result.problems.length) {
    problems.push({
      code: "prompt-spec-registry",
      message: `提示词规范目录不可用：\n${result.problems.join("\n")}`,
      blocking: true,
      prompt_spec_file: result.file,
    });
  }
  for (const item of models) {
    const model = item.model || item;
    const media = item.media || (model?.type === "image" ? "image" : "video");
    const route = item.route || (media === "image" ? "frame" : "ref2va");
    const label = item.label || "模型";
    const resolved = resolvePromptSpec(model, { route, media, registry: reg });
    const entry = {
      label,
      spec: resolved.key,
      media,
      route,
      prompt_spec: resolved.entry?.id || null,
      prompt_spec_status: resolved.entry?.status || null,
      prompt_spec_basis: resolved.entry?.basis || null,
      prompt_spec_source: resolved.source,
      prompt_spec_renderer: resolved.entry?.renderer || null,
      prompt_spec_digest: resolved.digest,
      prompt_spec_file: result.file,
      ...(resolved.inherited_from
        ? { prompt_spec_inherited_from: resolved.inherited_from }
        : {}),
    };
    entries.push(entry);
    if (resolved.source === "invalid-model-declared") {
      pushProblem(
        problems,
        entry,
        "prompt-spec-invalid-declared",
        `${label} ${resolved.key || "(未声明 spec)"} 的 prompt_profile 无法解析。` +
          (resolved.message || "改成规范 ID、完整 provider/modelId 或已实现的渲染器名。"),
        true,
      );
    } else if (resolved.source === "family-inferred") {
      pushProblem(
        problems,
        entry,
        "prompt-spec-family-inferred",
        `${label} ${resolved.key} 未登记精确规范，按同品牌 ${resolved.family} 的 ` +
          `${resolved.inherited_from} 继承专用结构（family-inferred，provisional）；` +
          "不是该型号的厂商已验证规范。",
        effectivePolicy === "verified",
      );
    } else if (resolved.source === "missing") {
      pushProblem(
        problems,
        entry,
        "prompt-spec-missing",
        `${label} ${resolved.key || "(未声明 spec)"} 没有专属提示词规范；` +
          (effectivePolicy === "verified"
            ? "verified 策略要求先在 references/model-prompt-specs.json 增加精确条目，同品牌兜底不算 verified。"
            : "也没有同品牌同线路可继承的专用结构；将使用能力推导模板（capability-derived）。"),
        effectivePolicy === "verified",
      );
    } else if (resolved.source === "deprecated") {
      pushProblem(
        problems,
        entry,
        "prompt-spec-deprecated",
        `${label} ${resolved.key} 的提示词规范已标记 deprecated，不能继续用于生成。`,
        true,
      );
    } else if (resolved.source === "media-mismatch" || resolved.source === "route-mismatch") {
      pushProblem(
        problems,
        entry,
        `prompt-spec-${resolved.source}`,
        `${label} ${resolved.key} 的规范只覆盖 ${resolved.entry?.media || "?"}/` +
          `${(resolved.entry?.routes || []).join("|") || "?"}，当前需要 ${media}/${route}；` +
          "模型与线路不匹配时不能回退通用模板，先换模型或换线路。",
        true,
      );
    } else if (
      media === "video" &&
      ["registry", "model-declared", "family-inferred"].includes(resolved.source) &&
      !resolved.entry?.renderer
    ) {
      pushProblem(
        problems,
        entry,
        "prompt-spec-renderer-missing",
        `${label} ${resolved.key} 已登记 ${media}/${route}，但没有专用渲染器；` +
          "实际会使用通用模板。补该线路的 renderer，或明确接受通用模板后再生成。",
        effectivePolicy === "verified",
      );
    } else if (resolved.entry?.status === "provisional" && effectivePolicy === "verified") {
      pushProblem(
        problems,
        entry,
        "prompt-spec-provisional",
        `${label} ${resolved.key} 的规范仍是 provisional（basis=${resolved.entry.basis}）；verified 策略要求 verified。`,
        true,
      );
    } else if (resolved.entry?.status === "provisional") {
      pushProblem(
        problems,
        entry,
        "prompt-spec-provisional",
        `${label} ${resolved.key} 使用 provisional 规范（basis=${resolved.entry.basis}）；不是厂商已验证规范。`,
        false,
      );
    }
  }
  return {
    policy: effectivePolicy,
    registry_file: result.file,
    registry_version: reg.version,
    entries,
    problems,
    blocking: problems.filter((item) => item.blocking),
    warnings: problems.filter((item) => !item.blocking),
  };
}

function profileModel(spec, profileModel) {
  if (!spec) return null;
  return {
    spec,
    ...(profileModel?.prompt_profile || profileModel?.promptProfile
      ? { prompt_profile: profileModel.prompt_profile || profileModel.promptProfile }
      : {}),
    ...(Array.isArray(profileModel?.modes) ? { modes: profileModel.modes } : {}),
    ...(Array.isArray(profileModel?.mode) ? { mode: profileModel.mode } : {}),
  };
}

/** 从 project.json 的已确认渠道推导出实际要校验的模型与路线。 */
export function configuredPromptSpecModels(config = {}) {
  const channels = config.channels || {};
  const route = String(channels.route || "").trim().toUpperCase();
  const profile = config.production_profile || {};
  if (!route || route === "C") return [];
  const segment = String(
    config.segment_link_mode || profile.segment_link_mode || "tail-frame",
  )
    .trim()
    .toLowerCase();
  const result = [];
  const image = profileModel(channels.image_model, profile.image);
  if (image) {
    result.push({ model: image, media: "image", route: "frame", label: "图片模型" });
  }
  if (route === "B") return result;
  if (segment === "mixed") {
    const fl2va = profileModel(
      channels.video_model_fl2va,
      profile.video?.fl2va || profile.video,
    );
    const ref2va = profileModel(
      channels.video_model_ref2va,
      profile.video?.ref2va || profile.video,
    );
    if (fl2va) {
      result.push({ model: fl2va, media: "video", route: "fl2va", label: "FL2VA 视频模型" });
    }
    if (ref2va) {
      result.push({ model: ref2va, media: "video", route: "ref2va", label: "Ref2VA 视频模型" });
    }
    return result;
  }
  const videoRoute = segment === "ref2va" ? "ref2va" : "fl2va";
  const video = profileModel(
    videoRoute === "ref2va"
      ? channels.video_model_ref2va || channels.video_model
      : channels.video_model_fl2va || channels.video_model,
    profile.video?.[videoRoute] || profile.video,
  );
  if (video) {
    result.push({ model: video, media: "video", route: videoRoute, label: "视频模型" });
  }
  return result;
}

export function promptSpecProblemsForConfig(
  config = {},
  { strict = false, registryResult = null } = {},
) {
  const result = registryResult || readPromptSpecRegistry();
  const policy = promptSpecPolicyOf(config, {
    strict,
    registry: result.registry,
  });
  return promptSpecProblems(configuredPromptSpecModels(config), {
    policy,
    registry: result.registry,
    registryResult: result,
  });
}
