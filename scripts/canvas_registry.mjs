#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { codexMcpServerConfig, listCodexMcpServers, readCodexMcpServer } from "./lib/codex-mcp-config.mjs";
import {
  GENERATION_SUBMIT_MODES,
  UI_TARGETS,
  plaintextCredentialPaths,
  readProviderProfiles,
  sanitizeMcpConfig,
} from "./lib/canvas-provider.mjs";
import { probeCanvasContract } from "./lib/canvas-mcp.mjs";
import {
  addGenerationSource,
  addCanvas,
  applySelection,
  currentGenerationSource,
  currentSelection,
  listCandidates,
  listGenerationSources,
  sanitizeCanvasWebConfig,
  selectCanvas,
  selectGenerationSource,
} from "./lib/canvas-registry.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：
  node scripts/canvas_registry.mjs --menu [--json]
  node scripts/canvas_registry.mjs --select <ID或序号>
  node scripts/canvas_registry.mjs --select-source <S1|ID|none>
  node scripts/canvas_registry.mjs --add-source --id <ID> --label <名称> --provider <提供商> --web-url <生成源网页端> [--codex-server <Codex MCP 服务名>|--url <MCP URL>] [--model-probe-urls '<JSON>']
  node scripts/canvas_registry.mjs --add-source ... --app-id <应用ID或exe路径> [--window-title <窗口标题>] [--launch-app]
  node scripts/canvas_registry.mjs --add --id <ID> --label <名称> --provider <提供商> --workspace <目录> --board <画布名> --codex-server <Codex MCP 服务名> [--web-url <画布网页端>] [--model-probe-urls '<JSON>'] [--generation-submit mcp|computer-use] [--allow-stdio-command]
  node scripts/canvas_registry.mjs --add ... --app-id <应用ID或exe路径> [--window-title <窗口标题>] [--launch-app]
  node scripts/canvas_registry.mjs --add ... [--transport http|stdio] [--url <URL>|--command <命令> --args '<JSON数组>'] [--token-env <环境变量名>]
  node scripts/canvas_registry.mjs --apply --project <项目目录> [--force]

每次加载技能后先运行 --menu，把候选原样交给用户选择；用户选“添加新画布”时用 --add。
默认画布是 Toonflow。其他 MCP 能力完整时可用 --add 作为画布；能力不完整时用 --add-source
登记为生成源，仍由 Toonflow 承载全链路，Computer Use 在生成源网页端提交。
生成源不要求 MCP：只有 --web-url 或 --app-id 也能登记；有 MCP 时才额外探测模型/任务能力。
注册表默认在 ~/.codex/canvas-registry.json，可用 AI_FILM_CANVAS_REGISTRY 覆盖。
优先用 --codex-server 引用 ~/.codex/config.toml 已配置的 MCP 服务；项目只保存服务名，不保存地址和凭据。
登记前会探测 MCP 画布契约：只有实现完整画布工具的 MCP 才能登记为画布；
只有模型清单/草稿能力的 MCP 请改用 model_source.mjs --set-server 登记为模型源。
--generation-submit computer-use 表示画布 MCP 不能提交生成，生成按钮由 Computer Use 点击。
直接填写 URL/命令时才会用到 tokenEnv；token 不写入注册表。
--web-url 是给人打开的画布界面，不是 MCP API；可用 --model-probe-urls '{"image":"...","video":"..."}' 指定模型选择页。
独立应用改用 --app-id（Computer Use 返回的应用 ID 或 .exe 路径），可加 --window-title 精确定位；--launch-app 表示窗口未开时先启动。
--ui-target 可显式写 web|app；同时给 --app-id 时默认 app，否则默认 web。应用目标不需要 --web-url。
网页链接会拒绝用户名密码、token/API key 查询参数；请依赖浏览器登录态。
stdio 画布会启动本地命令，只有确认画布来源可信时才加 --allow-stdio-command。`);
  process.exit(0);
}

function jsonValue(value, fallback) {
  if (value === undefined) return fallback;
  try {
    return JSON.parse(String(value));
  } catch (error) {
    throw new Error(`JSON 参数解析失败：${error.message}`);
  }
}

function mcpFromArgs() {
  const mcp = args["mcp-json"] ? jsonValue(args["mcp-json"], {}) : {};
  if (mcp.server && !readCodexMcpServer(mcp.server)) {
    const available = listCodexMcpServers();
    throw new Error(
      `Codex 配置中找不到 MCP 服务 "${mcp.server}"。可用服务：${available.length ? available.join("、") : "（无）"}`,
    );
  }
  if (args["codex-server"]) {
    const server = String(args["codex-server"]).trim();
    if (!readCodexMcpServer(server)) {
      const available = listCodexMcpServers();
      throw new Error(
        `Codex 配置中找不到 MCP 服务 "${server}"。可用服务：${available.length ? available.join("、") : "（无）"}`,
      );
    }
    mcp.server = server;
  }
  if (args.transport) mcp.transport = String(args.transport);
  if (args.url) mcp.url = String(args.url);
  if (args["token-env"]) mcp.tokenEnv = String(args["token-env"]);
  if (args.command) mcp.command = String(args.command);
  if (args.args !== undefined) mcp.args = jsonValue(args.args, []);
  if (args.cwd) mcp.cwd = String(args.cwd);
  if (args.env) mcp.env = jsonValue(args.env, {});
  if (args.headers) mcp.headers = jsonValue(args.headers, {});
  return mcp;
}

function modelProbeUrlsFromArgs() {
  if (args["model-probe-urls"] === undefined) return {};
  const value = jsonValue(args["model-probe-urls"], {});
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("--model-probe-urls 必须是 JSON 对象，例如 '{\"image\":\"...\",\"video\":\"...\"}'。");
  }
  return value;
}

function appFromArgs() {
  if (!args["app-id"]) return null;
  return {
    id: String(args["app-id"]).trim(),
    ...(args["window-title"] ? { window_title: String(args["window-title"]).trim() } : {}),
    ...(args["launch-app"] === true ? { launch: true } : {}),
  };
}

function uiTargetFromArgs() {
  const declared = String(args["ui-target"] || "").trim().toLowerCase();
  if (declared && !UI_TARGETS.includes(declared)) {
    throw new Error(`--ui-target 只能是 ${UI_TARGETS.join(" / ")}，收到 "${declared}"。`);
  }
  return declared || (args["app-id"] ? "app" : "web");
}

async function assertFullCanvas(mcp, provider, label, generationSubmit = "") {
  if (provider === "toonflow") return { role: "full", builtin: true };
  const profiles = readProviderProfiles();
  const profile = profiles[provider] || {};
  const serverConfig = mcp.server ? readCodexMcpServer(mcp.server) : null;
  const contract = await probeCanvasContract({
    provider,
    label,
    mcp: {
      ...(serverConfig ? codexMcpServerConfig(serverConfig) || {} : {}),
      ...(profile.mcp || {}),
      ...mcp,
    },
    tools: { ...(profile.tools || {}) },
    nodeTools: { ...(profile.nodeTools || {}) },
    nodeToolMode: profile.nodeToolMode || "subcommand",
    generationSubmit: generationSubmit || profile.generation_submit || profile.generationSubmit || "mcp",
  });
  if (contract.role === "full") return contract;
  if (["draft", "catalog"].includes(contract.role)) {
    throw new Error(
      `MCP "${label}" 只有模型清单${contract.role === "draft" ? "/草稿" : ""}能力，缺少画布工具：` +
        `${contract.missing.join("、") || "(未知)"}。它不能登记为画布；` +
        "请运行 node scripts/model_source.mjs --set-server <服务名> 登记为模型源，" +
        "画布则选择实现完整画布契约的 MCP。",
    );
  }
  if (contract.role === "unreachable") {
    throw new Error(
      `无法验证 MCP "${label}" 的画布能力：${contract.error}。` +
        "先确认画布服务已启动、Codex 配置和凭据有效后重试；" +
        "若它只是模型服务，请运行 node scripts/model_source.mjs --set-server <服务名>。",
    );
  }
  throw new Error(
    `MCP "${label}" 未通过画布契约检查（role=${contract.role}），` +
      `缺少：${(contract.missing || []).join("、") || "(未知)"}。请确认地址或服务名正确。`,
  );
}

async function assertGenerationSource(mcp, provider, label) {
  const profiles = readProviderProfiles();
  const profile = profiles[provider] || {};
  const serverConfig = mcp.server ? readCodexMcpServer(mcp.server) : null;
  if (!mcp.server && !mcp.url && !mcp.command && !serverConfig) {
    return { role: "external", missing: [], tools: [], unconfigured: true };
  }
  const contract = await probeCanvasContract({
    provider,
    label,
    mcp: {
      ...(serverConfig ? codexMcpServerConfig(serverConfig) || {} : {}),
      ...(profile.mcp || {}),
      ...mcp,
    },
    tools: { ...(profile.tools || {}) },
    nodeTools: { ...(profile.nodeTools || {}) },
    nodeToolMode: profile.nodeToolMode || "subcommand",
    generationSubmit: "computer-use",
  });
  if (["unreachable", "unconfigured"].includes(contract.role)) {
    throw new Error(
      `无法验证生成源 "${label}" 的 MCP：${contract.error || contract.role}。` +
        "先确认服务已启动、Codex 配置和凭据有效后重试。",
    );
  }
  return contract;
}

function printMenu() {
  const { registry, candidates } = listCandidates();
  const sources = listGenerationSources();
  console.log("画布候选（每次加载技能都必须重新选择）：\n");
  for (const item of candidates) {
    const mark = registry.selection?.id === item.id ? "  ← 上次选择" : "";
    console.log(`[${item.index}] ${item.label}${mark}`);
    console.log(`    id=${item.id} provider=${item.provider} workspace=${item.workspace} board=${item.board}`);
    if (item.mcp?.url || item.mcp?.command) {
      console.log(`    mcp=${item.mcp.url || item.mcp.command}`);
    } else if (item.mcp?.server) {
      console.log(`    mcp=Codex 服务 ${item.mcp.server}`);
    }
    if (item.ui_target === "app") {
      console.log(`    应用=${item.app?.id || "未配置"}`);
    } else if (item.web_url) {
      console.log(`    网页端=${item.web_url}`);
    }
    if (item.web_url_warnings?.length) {
      console.log(`    ⚠ 已忽略无效网页端地址：${item.web_url_warnings.join("；")}`);
    }
    if (item.last_used_at) console.log(`    上次使用=${item.last_used_at} 次数=${item.use_count}`);
    if (item.credential_warnings?.length) {
      console.log(`    ⚠ 已忽略注册表中的明文凭据：${item.credential_warnings.join("、")}；请改用 tokenEnv。`);
    }
  }
  console.log("\n[0] 添加新画布");
  console.log("\n选择序号或 ID 后运行：node scripts/canvas_registry.mjs --select <序号|ID>");
  console.log("选择 0 时，先收集新画布的名称、provider、MCP 连接方式、工作区、画布名，再运行 --add。");
  console.log("\n生成源（可选，Computer Use；默认不使用）：");
  if (!sources.length) {
    console.log("  （无）其他 MCP 画布能力不完整时，用 --add-source 登记为生成源。");
  } else {
    for (const item of sources) {
      const mark =
        registry.generation_source_selection?.id === item.id ? "  ← 上次选择" : "";
      console.log(`[${item.menu_id}] ${item.label}${mark}`);
      console.log(
        `    id=${item.id} provider=${item.provider} mcp=${item.mcp?.server || item.mcp?.url || item.mcp?.command || "未配置"}`,
      );
      console.log(
        item.ui_target === "app"
          ? `    应用=${item.app?.id || "未配置"} 角色=${item.contract_role || "-"}`
          : `    网页端=${item.web_url || "未配置"} 角色=${item.contract_role || "-"}`,
      );
      if (item.web_url_warnings?.length) {
        console.log(`    ⚠ ${item.web_url_warnings.join("；")}`);
      }
    }
  }
  console.log("\n选择生成源：node scripts/canvas_registry.mjs --select-source <S1|ID|none>");
  console.log("Toonflow 仍是默认画布；生成源只负责网页端或应用界面生成，结果回灌 Toonflow 节点。");
}

try {
  if (args["select-source"] !== undefined) {
    const selected = selectGenerationSource(args["select-source"]);
    if (args.json) {
      console.log(JSON.stringify({ selected }, null, 2));
    } else if (!selected) {
      console.log("已关闭外部生成源；Toonflow 画布继续执行全链路。");
    } else {
      console.log(`已选择生成源：${selected.label}`);
      console.log(`provider=${selected.provider} role=${selected.contract_role || "-"}`);
      console.log(
        selected.ui_target === "app"
          ? `应用=${selected.app?.id || "未配置"}`
          : `网页端=${selected.web_url}`,
      );
      console.log("生成提交：computer-use（结果回灌 Toonflow 节点）");
    }
  } else if (args["add-source"]) {
    const mcp = mcpFromArgs();
    const serverConfig = mcp.server ? readCodexMcpServer(mcp.server) : null;
    const provider = String(args.provider || args.id || "").trim();
    const label = String(args.label || args.id || provider).trim();
    const usesStdio =
      String(mcp.transport || "") === "stdio" || Boolean(mcp.command) || Boolean(serverConfig?.command);
    if (usesStdio) {
      if (!args["allow-stdio-command"]) {
        throw new Error(
          "新增 stdio 生成源会启动本地命令，必须确认真实来源可信后显式加 --allow-stdio-command。",
        );
      }
      mcp.allowCommand = true;
    }
    const uiTarget = uiTargetFromArgs();
    const app = appFromArgs();
    if (uiTarget === "app" && !app) {
      throw new Error("--add-source 的应用目标必须提供 --app-id（应用 ID 或 .exe 路径）。");
    }
    if (uiTarget === "web" && !args["web-url"]) {
      throw new Error("--add-source 的网页目标必须提供 --web-url；独立应用改用 --app-id。");
    }
    const contract = await assertGenerationSource(mcp, provider, label);
    const added = addGenerationSource({
      id: args.id,
      label,
      provider,
      mcp,
      ui_target: uiTarget,
      ...(app ? { app } : {}),
      web_url: args["web-url"] ? String(args["web-url"]) : "",
      model_probe_urls: modelProbeUrlsFromArgs(),
      contract_role: contract.role,
    });
    if (args.json) {
      console.log(JSON.stringify({ added, contract }, null, 2));
    } else {
      console.log(`已添加生成源：${added.label} (${added.id})`);
      console.log(
        contract.unconfigured
          ? "MCP：未配置（生成源只走 Computer Use）"
          : `MCP 角色：${contract.role}`,
      );
      console.log(
        added.ui_target === "app"
          ? `应用目标：${added.app.id}${added.app.window_title ? `（窗口 ${added.app.window_title}）` : ""}${added.app.launch ? " 未开时启动" : ""}`
          : `网页端：${added.web_url}`,
      );
      console.log(`下一步：node scripts/canvas_registry.mjs --select-source ${added.id}`);
    }
  } else if (args.select !== undefined) {
    const selected = selectCanvas(args.select);
    if (selected.credential_warnings?.length) {
      console.error(
        `⚠ 注册表中的明文凭据已被移除：${selected.credential_warnings.join("、")}。` +
          "请改用 --token-env 指向环境变量后重新添加该画布。",
      );
    }
    if (args.json) {
      console.log(JSON.stringify({ selected }, null, 2));
    } else {
      console.log(`已选择画布：${selected.label}`);
      console.log(`provider=${selected.provider} workspace=${selected.workspace} board=${selected.board}`);
      if (selected.ui_target === "app") {
        console.log(`应用=${selected.app?.id || "未配置"}`);
      } else if (selected.web_url) {
        console.log(`网页端=${selected.web_url}`);
      }
    }
  } else if (args.add) {
    const mcp = mcpFromArgs();
    const serverConfig = mcp.server ? readCodexMcpServer(mcp.server) : null;
    const provider = String(args.provider || "toonflow").trim();
    const label = String(args.label || args.id || provider).trim();
    const profile = readProviderProfiles()[provider] || {};
    const generationSubmit = String(
      args["generation-submit"] || profile.generation_submit || profile.generationSubmit || "mcp",
    ).trim();
    if (!GENERATION_SUBMIT_MODES.includes(generationSubmit)) {
      throw new Error(`--generation-submit 只能是 ${GENERATION_SUBMIT_MODES.join(" / ")}，收到 "${generationSubmit}"。`);
    }
    const usesStdio =
      String(mcp.transport || "") === "stdio" || Boolean(mcp.command) || Boolean(serverConfig?.command);
    if (usesStdio) {
      if (!args["allow-stdio-command"]) {
        throw new Error(
          "新增 stdio 画布会启动本地命令，必须确认真实来源可信后显式加 --allow-stdio-command。",
        );
      }
      mcp.allowCommand = true;
    }
    const uiTarget = uiTargetFromArgs();
    const app = appFromArgs();
    if (uiTarget === "app" && !app) {
      throw new Error("--add 的应用目标必须提供 --app-id（应用 ID 或 .exe 路径）。");
    }
    const contract = await assertFullCanvas(mcp, provider, label, generationSubmit);
    const warnings = plaintextCredentialPaths(mcp);
    const added = addCanvas({
      id: args.id,
      label,
      provider,
      workspace: args.workspace,
      board: args.board,
      mcp,
      ui_target: uiTarget,
      ...(app ? { app } : {}),
      web_url: args["web-url"] ? String(args["web-url"]) : "",
      model_probe_urls: modelProbeUrlsFromArgs(),
      generation_submit: generationSubmit,
      role: "canvas",
    });
    if (warnings.length) {
      console.error(
        `⚠ 已忽略明文凭据：${warnings.join("、")}。请改用 --token-env 指向环境变量。`,
      );
    }
    if (args.json) {
      console.log(JSON.stringify({ added }, null, 2));
    } else {
      console.log(`已添加画布：${added.label} (${added.id})`);
      console.log(`契约检查：role=${contract.role}${contract.missing?.length ? ` 缺少=${contract.missing.join("、")}` : ""}`);
      console.log(`生成提交：${added.generation_submit}`);
      if (added.ui_target === "app") {
        console.log(
          `画布应用：${added.app.id}${added.app.window_title ? `（窗口 ${added.app.window_title}）` : ""}${added.app.launch ? " 未开时启动" : ""}`,
        );
      } else if (added.web_url) {
        console.log(`画布网页端：${added.web_url}`);
      }
      for (const [media, url] of Object.entries(added.model_probe_urls || {})) {
        console.log(`模型选择页（${media}）：${url}`);
      }
      console.log(`下一步：node scripts/canvas_registry.mjs --select ${added.id}`);
    }
  } else if (args.apply) {
    const project = path.resolve(String(args.project || ""));
    if (!args.project) throw new Error("--apply 需要 --project <项目目录>");
    const selection = currentSelection();
    if (!selection) throw new Error("还没有选择画布。先运行 canvas_registry.mjs --menu 并选择或添加画布。");
    await assertFullCanvas(
      selection.mcp || {},
      selection.provider,
      selection.label || selection.provider,
      selection.generation_submit || "",
    );
    const applied = applySelection(project, { force: Boolean(args.force) });
    if (applied.credential_warnings?.length) {
      console.error(
        `⚠ 已从项目持久化配置中移除明文凭据：${applied.credential_warnings.join("、")}。` +
          "请改用 tokenEnv，否则画布鉴权会失败。",
      );
    }
    if (args.json) {
      console.log(JSON.stringify({ applied }, null, 2));
    } else {
      console.log(`已应用画布：${applied.label}`);
      console.log(`provider=${applied.provider} workspace=${applied.workspace_absolute} board=${applied.board}`);
      if (applied.ui_target === "app") {
        console.log(`应用=${applied.app?.id || "未配置"}`);
      } else if (applied.web_url) {
        console.log(`网页端=${applied.web_url}`);
      }
      if (applied.generation_source) {
        const sourceTarget =
          applied.generation_source.ui_target === "app"
            ? `应用=${applied.generation_source.app?.id || "未配置"}`
            : `网页端=${applied.generation_source.web_url}`;
        console.log(
          `生成源=${applied.generation_source.label}（${applied.generation_source.id}）` +
            ` 提交=computer-use ${sourceTarget}`,
        );
      } else {
        console.log("生成源=不使用（Toonflow 直接生成）");
      }
    }
  } else {
    if (args.json) {
      const { registry, candidates } = listCandidates();
      const registryView = {
        ...registry,
        canvases: registry.canvases.map((item) => {
          const web = sanitizeCanvasWebConfig(item);
          const clean = {
            ...item,
            mcp: sanitizeMcpConfig(item.mcp || {}).mcp,
          };
          delete clean.web_url;
          delete clean.model_probe_urls;
          if (web.web_url) clean.web_url = web.web_url;
          if (Object.keys(web.model_probe_urls).length) {
            clean.model_probe_urls = web.model_probe_urls;
          }
          if (web.warnings.length) clean.web_url_warnings = web.warnings;
          return clean;
        }),
      };
      console.log(JSON.stringify({
        registry: {
          ...registryView,
          generation_sources: listGenerationSources(),
        },
        selection: currentSelection(),
        generation_source: currentGenerationSource(),
        candidates: candidates.map(({ index, id, label, provider, workspace, board, mcp, ui_target, app, web_url, model_probe_urls, last_used_at, use_count, builtin, credential_warnings }) => ({ index, id, label, provider, workspace, board, mcp, ui_target, app, web_url, model_probe_urls, last_used_at, use_count, builtin, ...(credential_warnings?.length ? { credential_warnings } : {}) })),
      }, null, 2));
    } else {
      printMenu();
    }
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
