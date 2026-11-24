import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 片型自动识别。
 *
 * 这里只回答“这部片按什么形态生产”，不碰渠道能力（那是
 * production_profile）。片型必须从项目内容推导，不能由命令行指定，
 * 否则 `--profile single` 这类开关会变成绕过结构闸门的逃生门。
 *
 * 判定顺序：
 * 1. 已知集数 > 1：系列；
 * 2. 品牌/产品/广告/带货关键词：品牌片；
 * 3. 口播/知识/访谈/单人讲述：口播片；
 * 4. 其余：单支短片。
 */

export const PROFILE_VALUES = ["series", "brand", "talking", "single"];

const PROFILE_LABEL = {
  series: "系列短剧",
  brand: "品牌/产品片",
  talking: "口播/知识片",
  single: "单支短片",
};

const BRAND_PATTERN =
  /品牌|产品|广告|宣传片|招商|种草|带货|上市|新品|门店|促销|电商|产品片|品牌片|TVC|KV/i;
const WEAK_BRAND_PATTERN = /消费/;
const TALKING_PATTERN = /口播|知识|科普|访谈|讲解|单人讲述|主播|播报|课程|测评/i;

function readJson(file, fallback = null) {
  if (!file || !fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function text(value) {
  return String(value ?? "").trim();
}

function episodeCountOf(config, structure) {
  for (const value of [config?.episodes, structure?.episodes]) {
    const number = Number(value);
    if (Number.isInteger(number) && number > 0) return number;
  }
  return null;
}

function collectText(config, structure, extra = []) {
  return [
    config?.genre,
    config?.title,
    config?.content_profile,
    config?.content_type,
    config?.format,
    structure?.selling_point,
    structure?.engine,
    ...extra,
  ]
    .map(text)
    .filter(Boolean)
    .join(" ");
}

/**
 * 从项目文件推导片型。
 *
 * 每次调用都重新读盘：项目可以在立项后改集数、补品牌信息或把口播改成
 * 剧情片，缓存旧结论会让下游按错的形态校验。
 */
export function detectProjectProfile(project, { config = null, structure = null } = {}) {
  const root = path.resolve(project);
  const projectFile = path.join(root, "00_producer/project.json");
  const structureFile = path.join(root, "01_story/structure.json");
  const cfg =
    config ||
    readJson(projectFile, {}) ||
    {};
  const struct =
    structure ||
    readJson(structureFile, null) ||
    null;

  const basis = [];
  const episodes = episodeCountOf(cfg, struct);
  const episodeSeries = Number.isInteger(episodes) && episodes > 1;
  const structureSeries = struct?.format === "series";
  const declaredSeries = cfg?.series === true;
  // 集数与骨架优先于立项时派生的 series 标记：用户把集数改回 1 后，
  // 旧标记不应把单集项目重新判成系列，触发不必要的结构闸门。
  const seriesFlag =
    structureSeries || episodeSeries || (episodes === null && declaredSeries);
  let profile = "single";

  if (seriesFlag) {
    profile = "series";
    if (structureSeries) {
      basis.push("structure.json.format=series");
    } else if (episodeSeries) {
      basis.push(`集数为 ${episodes}`);
    } else {
      basis.push("未写集数，项目声明 series=true");
    }
  } else {
    const sourceText = collectText(cfg, struct, [
      struct?.format === "short" ? "短片" : "",
    ]);
    if (BRAND_PATTERN.test(sourceText)) {
      profile = "brand";
      basis.push("题材/标题命中品牌或产品关键词");
    } else if (TALKING_PATTERN.test(sourceText)) {
      profile = "talking";
      basis.push("题材/标题命中口播或知识关键词");
    } else if (WEAK_BRAND_PATTERN.test(sourceText)) {
      profile = "brand";
      basis.push("题材/标题命中消费类关键词，按品牌/产品片处理");
    } else {
      basis.push(
        episodes === 1
          ? "单集项目且未命中品牌/口播关键词"
          : "未声明集数，按单支短片处理",
      );
    }
  }

  if (!seriesFlag && declaredSeries && episodes !== null) {
    basis.push(`项目 series=true 但集数为 ${episodes}，按集数与内容判定`);
  }

  // 指纹只由判定结果本身决定，不能带文件时间：写回 auto_profile 会改
  // project.json 的 mtime，用 mtime 会让每次运行都重写一遍。
  const fingerprint = crypto
    .createHash("sha256")
    .update(JSON.stringify({ profile, basis, signals: { episodes, seriesFlag } }))
    .digest("hex")
    .slice(0, 16);

  const result = {
    profile,
    label: PROFILE_LABEL[profile],
    basis,
    signals: {
      episodes,
      series: seriesFlag || profile === "series",
      format: text(cfg?.format) || null,
      structure_format: text(struct?.format) || null,
      genre: text(cfg?.genre) || null,
    },
    fingerprint,
  };
  return result;
}

/**
 * 写回 project.json。字段名固定为 `auto_profile`，不带任何手工覆盖入口。
 * 返回值用于终端提示；写盘失败时抛出，交给调用方决定是否阻断。
 */
export function writeAutoProfile(project, detected = null) {
  const root = path.resolve(project);
  const file = path.join(root, "00_producer/project.json");
  if (!fs.existsSync(file)) return null;
  const config = readJson(file, null);
  // 解析失败时不能写：否则会把用户/Agent 正在修的项目文件覆盖成
  // 只剩 auto_profile 的残缺 JSON。交给上游的闸门报出真正的解析错误。
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const result = detected || detectProjectProfile(root, { config });
  const previous = config.auto_profile || null;
  const comparable = {
    profile: result.profile,
    label: result.label,
    basis: result.basis,
    signals: result.signals,
    fingerprint: result.fingerprint,
  };
  const same =
    previous &&
    JSON.stringify({
      profile: previous.profile,
      label: previous.label,
      basis: previous.basis,
      signals: previous.signals,
      fingerprint: previous.fingerprint,
    }) === JSON.stringify(comparable);
  if (!same) {
    config.auto_profile = {
      ...comparable,
      detected_at: new Date().toISOString(),
    };
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  }
  return config.auto_profile;
}

/** 结构闸门用：单支/品牌/口播都不需要连载回合表。 */
export function requiresSeriesStructure(profile) {
  return profile === "series";
}

export function profileLabel(profile) {
  return PROFILE_LABEL[profile] || PROFILE_LABEL.single;
}
