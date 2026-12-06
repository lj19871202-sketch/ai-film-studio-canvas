#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import {
  configuredPromptSpecModels,
  detectModelFamily,
  promptSpecProblems,
  promptSpecPolicyOf,
  readPromptSpecRegistry,
  resolvePromptSpec,
} from "./lib/model-prompt-specs.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/prompt_specs.mjs [选项]

读取 references/model-prompt-specs.json，检查模型提示词规范的覆盖与来源。
不调用模型、不生成媒体、不计费。

  --list                 列出全部规范条目
  --show <spec>          查看一个 provider/modelId 的完整规范
  --validate             校验规范目录结构
  --validate --strict    结构校验 + 拒绝 provisional/deprecated 条目
  --detect --project <项目>  扫描最近一次渠道预检的模型清单，标出已知家族已登记/候选
  --detect --family <name>   只看一个家族：minimax / seedance / wan
  --detect --strict      有家族候选但未登记规范时退出 2
  --check --project <项目>  检查项目已选模型是否有可用规范
  --check --strict       按 verified 策略检查（缺规范或 provisional 都阻断）
  --json                 只输出 JSON

退出码：0 = 通过；1 = 输入缺失；2 = 规范或项目检查未通过。`);
  process.exit(0);
}

for (const flag of ["show", "project"]) {
  if (args[flag] === true) {
    console.error(`--${flag} 需要一个值。`);
    process.exit(1);
  }
}

const strict = Boolean(args.strict);
const registry = readPromptSpecRegistry();
const json = Boolean(args.json);

function printProblems(problems) {
  for (const problem of problems) console.error(`- ${problem}`);
}

function validateRegistry() {
  const problems = [...registry.problems];
  if (strict) {
    for (const [key, spec] of Object.entries(registry.registry.specs || {})) {
      if (spec.status !== "verified") {
        problems.push(`specs["${key}"]：--strict 要求 status=verified，当前为 ${spec.status}。`);
      }
    }
  }
  const payload = {
    file: registry.file,
    version: registry.registry.version,
    updated_at: registry.registry.updated_at,
    policy: registry.registry.policy,
    entries: Object.keys(registry.registry.specs || {}).length,
    strict,
    problems,
    passed: problems.length === 0,
  };
  if (json) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log(`规范目录：${payload.file}`);
    console.log(`版本：${payload.version}｜条目：${payload.entries}｜策略：${payload.policy}｜严格校验：${strict}`);
    if (problems.length) {
      console.error(`校验失败（${problems.length}）：`);
      printProblems(problems);
    } else {
      console.log("校验通过。");
    }
  }
  process.exit(problems.length ? 2 : 0);
}

function listSpecs() {
  const specs = Object.entries(registry.registry.specs || {}).map(([key, spec]) => ({
    spec: key,
    id: spec.id,
    media: spec.media,
    routes: spec.routes,
    style: spec.style,
    status: spec.status,
    basis: spec.basis,
    max_chars: spec.max_chars ?? null,
  }));
  if (json) console.log(JSON.stringify({ file: registry.file, version: registry.registry.version, specs }, null, 2));
  else {
    console.log(`规范目录：${registry.file}（v${registry.registry.version}，${specs.length} 条）`);
    for (const spec of specs) {
      console.log(
        `${spec.spec}｜${spec.media}/${spec.routes.join("+")}｜${spec.style}｜${spec.status}（${spec.basis}）` +
          `${spec.max_chars ? `｜max ${spec.max_chars} 字` : ""}`,
      );
    }
  }
  if (registry.problems.length) {
    console.error("规范目录存在结构错误：");
    printProblems(registry.problems);
    process.exit(2);
  }
}

function showSpec(specKey) {
  const spec = registry.registry.specs?.[String(specKey)];
  if (!spec) {
    console.error(`找不到规范：${specKey}`);
    process.exit(1);
  }
  const payload = {
    spec: specKey,
    status: spec.status,
    basis: spec.basis,
    source: spec.source,
    route_styles: spec.route_styles || null,
    requirement: spec,
  };
  if (json) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log(`规范：${specKey}`);
    console.log(`ID：${spec.id}`);
    console.log(`媒体/路线：${spec.media}/${spec.routes.join("+")}`);
    console.log(`模板：${spec.style}｜状态：${spec.status}｜依据：${spec.basis}`);
    console.log(`来源：${spec.source?.type || "未声明"}${spec.source?.url ? ` ${spec.source.url}` : ""}`);
    console.log(`长度上限：${spec.max_chars ?? "未声明"}`);
    console.log(`negative：${spec.negative_mode || "inline"}`);
    for (const [route, override] of Object.entries(spec.route_styles || {})) {
      console.log(
        `路线覆盖 ${route}：${override.style || spec.style}` +
          `｜renderer=${override.renderer || "通用"}` +
          `｜max ${override.max_chars ?? spec.max_chars ?? "未声明"} 字` +
          `｜reference_limits=${JSON.stringify(override.reference_limits || {})}`,
      );
    }
    console.log("指令：");
    for (const item of spec.instructions || []) console.log(`- ${item}`);
  }
}

function checkProject(projectArg) {
  const project = path.resolve(String(projectArg));
  const projectFile = path.join(project, "00_producer/project.json");
  if (!fs.existsSync(projectFile)) {
    console.error(`找不到项目配置：${projectFile}`);
    process.exit(1);
  }
  const config = JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""));
  const policy = promptSpecPolicyOf(config, { strict, registry: registry.registry });
  const models = configuredPromptSpecModels(config);
  const result = promptSpecProblems(models, {
    policy,
    registry: registry.registry,
    registryResult: registry,
  });
  const payload = {
    project,
    policy: result.policy,
    registry_file: result.registry_file,
    registry_version: result.registry_version,
    models: result.entries,
    problems: result.problems,
    passed: result.blocking.length === 0,
  };
  if (json) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log(`项目：${project}`);
    console.log(`策略：${payload.policy}｜规范目录：v${payload.registry_version}｜检查模型：${payload.models.length}`);
    for (const model of payload.models) {
      console.log(
        `${model.label} ${model.spec || "(未选)"}｜${model.media}/${model.route}｜` +
          `${model.prompt_spec || "无专属规范"}｜${model.prompt_spec_status || model.prompt_spec_source}`,
      );
    }
    if (result.problems.length) {
      for (const problem of result.problems) {
        console.log(`[${problem.blocking ? "阻断" : "提醒"}] ${problem.message}`);
      }
    } else {
      console.log("提示词规范检查通过。");
    }
  }
  process.exit(result.blocking.length ? 2 : 0);
}

function detectModels(projectArg) {
  const project = path.resolve(String(projectArg));
  const planFile = path.join(project, "00_producer/channel-plan.json");
  if (!fs.existsSync(planFile)) {
    console.error(`找不到渠道预检：${planFile}\n先运行 plan_channels.mjs 刷新模型清单。`);
    process.exit(1);
  }
  const plan = JSON.parse(fs.readFileSync(planFile, "utf8").replace(/^\uFEFF/, ""));
  const models = [
    ...(plan.image?.models || []),
    ...(plan.video?.models || []),
  ];
  const familyFilter = String(args.family || "").trim().toLowerCase();
  const rows = models.map((item) => {
    const media = item.type === "image" ? "image" : "video";
    const routes = media === "image" ? ["frame"] : ["fl2va", "ref2va"];
    const routeInfo = Object.fromEntries(
      routes.map((route) => {
        const resolved = resolvePromptSpec(item, {
          route,
          media,
          registry: registry.registry,
        });
        const registered = [
          "registry",
          "model-declared",
          "family-inferred",
        ].includes(resolved.source);
        const renderer = resolved.entry?.renderer || null;
        const rendererRequired = media === "video";
        return [
          route,
          {
            source: resolved.source,
            registered,
            covered: registered && (!rendererRequired || Boolean(renderer)),
            generic: rendererRequired && registered && !renderer,
            prompt_spec: resolved.entry?.id || null,
            renderer,
          },
        ];
      }),
    );
    const family = detectModelFamily(item, { registry: registry.registry });
    return {
      spec: item.spec,
      label: item.label,
      type: item.type,
      selectable: item.selectable === true,
      availability: item.availability,
      registered: Object.values(routeInfo).some((route) => route.registered),
      covered: Object.values(routeInfo).some((route) => route.covered),
      generic: Object.values(routeInfo).some((route) => route.generic),
      prompt_spec: Object.values(routeInfo).find((route) => route.prompt_spec)?.prompt_spec || null,
      family,
      routes: routeInfo,
    };
  }).filter(
    (item) =>
      !familyFilter ||
      item.family.family === familyFilter ||
      (familyFilter === "unknown" && !item.family.family),
  );
  const candidates = rows.filter(
    (item) => item.family.confidence === "candidate" && !item.covered,
  );
  const confirmed = rows.filter(
    (item) => item.family.confidence === "confirmed",
  );
  const familyCounts = {};
  for (const item of confirmed) {
    const label = item.family.family_label || item.family.family;
    familyCounts[label] = (familyCounts[label] || 0) + 1;
  }
  const payload = {
    project,
    plan_file: planFile,
    checked_at: new Date().toISOString(),
    models: rows.length,
    family_filter: familyFilter || null,
    family_counts: familyCounts,
    confirmed: confirmed.length,
    candidates: candidates.length,
    rows,
    pending: candidates.map((item) => ({
      spec: item.spec,
      label: item.label,
      family: item.family,
      signals: item.family.signals,
      action:
        "先在 references/model-prompt-specs.json 增加该 provider/modelId 的精确条目；未登记前先按同品牌同线路继承，没有可继承结构才用能力推导。",
    })),
  };
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`项目：${project}`);
    const familyText = Object.entries(familyCounts)
      .map(([name, count]) => `${name} ${count}`)
      .join(" / ");
    console.log(
      `模型：${rows.length}｜已登记家族：${familyText || "无"}｜候选未登记：${candidates.length}`,
    );
    for (const item of rows) {
      const family =
        item.family.confidence === "confirmed"
          ? "已登记"
          : item.family.confidence === "candidate"
            ? `候选（${item.family.signals.map((signal) => `${signal.field}=${signal.value}`).join("；")}）`
            : "-";
      const renderers = Object.entries(item.routes)
        .map(
          ([route, info]) =>
            `${route}=${info.renderer || (info.generic ? "generic" : info.source)}`,
        )
        .join(" / ");
      console.log(
        `${item.selectable ? "✓" : "×"} ${item.spec}｜${item.availability}｜${item.family.family_label || "普通"} ${family}｜${renderers}`,
      );
    }
    if (candidates.length) {
      console.log("\n家族候选未登记：");
      for (const item of candidates) {
        console.log(
          `- ${item.spec}（${item.family.family_label}）：${item.family.signals.map((signal) => signal.field).join("、")}`,
        );
      }
      console.log(
        "处理：先由用户确认型号/线路/参考上限，再补精确规范条目；未登记前只允许同品牌同线路继承，不能跨线路套用。",
      );
    }
  }
  process.exit(args.strict && candidates.length ? 2 : 0);
}

if (args.validate) {
  validateRegistry();
} else if (args.detect) {
  if (!args.project) {
    console.error("--detect 需要 --project <项目>。");
    process.exit(1);
  }
  detectModels(args.project);
} else if (args.check) {
  if (!args.project) {
    console.error("--check 需要 --project <项目>。");
    process.exit(1);
  }
  checkProject(args.project);
} else if (args.show) {
  showSpec(args.show);
} else if (args.list) {
  listSpecs();
} else {
  listSpecs();
}
