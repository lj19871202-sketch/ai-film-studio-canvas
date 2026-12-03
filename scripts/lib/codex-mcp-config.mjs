import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function codexConfigPath() {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
}

function splitSections(text) {
  const sections = new Map();
  let current = "";
  for (const line of String(text).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      current = header[1].trim();
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) sections.get(current).push(line);
  }
  return sections;
}

function readString(text, key) {
  const match = text.match(new RegExp(`^\\s*${key}\\s*=\\s*(["'])(.*?)\\1\\s*$`, "m"));
  return match ? match[2] : "";
}

function readArray(text, key) {
  const match = text.match(new RegExp(`^\\s*${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`, "m"));
  if (!match) return [];
  return [...match[1].matchAll(/(["'])(.*?)\1/g)].map((item) => item[2]);
}

function readInlineTable(text, key) {
  const match = text.match(new RegExp(`^\\s*${key}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*$`, "m"));
  if (!match) return {};
  const result = {};
  for (const item of match[1].matchAll(/(["']?)([A-Za-z0-9_.-]+)\1\s*=\s*(["'])(.*?)\3/g)) {
    result[item[2]] = item[4];
  }
  return result;
}

function readKeyValueLines(lines) {
  const result = {};
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(["'])(.*?)\2\s*$/);
    if (match) result[match[1]] = match[3];
  }
  return result;
}

function looksLikeToken(value) {
  const text = String(value);
  if (/^(sk-|gh[pousr]_|github_pat_|eyJ)/.test(text)) return true;
  // 全大写下划线形式视为环境变量名；长随机串才按字面量 token 兼容。
  if (/^[A-Z][A-Z0-9_]*$/.test(text)) return false;
  return text.length >= 24 && /^[A-Za-z0-9._~+\/-]+$/.test(text);
}

export function listCodexMcpServers() {
  const file = codexConfigPath();
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const names = [];
  for (const match of text.matchAll(/^\s*\[mcp_servers\.([^.\[\]]+)\]\s*$/gm)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

/**
 * 读取 Codex 已配置的 MCP 服务。只在内存中使用，不写回项目。
 * 支持 url/command/args/env/http_headers/env_http_headers/bearer_token_env_var。
 */
export function readCodexMcpServer(name) {
  const serverName = String(name || "").trim();
  if (!serverName) return null;
  const file = codexConfigPath();
  if (!fs.existsSync(file)) return null;
  const sections = splitSections(fs.readFileSync(file, "utf8"));
  const lines = sections.get(`mcp_servers.${serverName}`);
  if (!lines) return null;
  const body = lines.join("\n");
  const headers = {
    ...readInlineTable(body, "http_headers"),
    ...readInlineTable(body, "headers"),
  };
  const envHeaders = readInlineTable(body, "env_http_headers");
  for (const [header, envName] of Object.entries(envHeaders)) {
    if (process.env[envName]) headers[header] = process.env[envName];
  }
  const env = {
    ...readInlineTable(body, "env"),
    ...readKeyValueLines(sections.get(`mcp_servers.${serverName}.env`) || []),
  };
  const bearerName = readString(body, "bearer_token_env_var");
  let token = "";
  if (bearerName) {
    token = process.env[bearerName] || "";
    if (!token && looksLikeToken(bearerName)) token = bearerName;
  }
  const authorization = headers.Authorization || headers.authorization || "";
  if (!token && /^Bearer\s+/i.test(authorization)) {
    token = authorization.replace(/^Bearer\s+/i, "");
  }
  return {
    server: serverName,
    url: readString(body, "url"),
    command: readString(body, "command"),
    args: readArray(body, "args"),
    env,
    headers,
    token,
    source: file,
  };
}

export function codexMcpServerConfig(nameOrServer) {
  const server =
    nameOrServer && typeof nameOrServer === "object"
      ? nameOrServer
      : readCodexMcpServer(nameOrServer);
  if (!server) return null;
  return {
    ...(server.url ? { url: server.url } : {}),
    ...(server.command ? { command: server.command } : {}),
    ...(server.args.length ? { args: server.args } : {}),
    ...(Object.keys(server.env).length ? { env: server.env } : {}),
    ...(Object.keys(server.headers).length ? { headers: server.headers } : {}),
    ...(server.token ? { token: server.token } : {}),
  };
}
