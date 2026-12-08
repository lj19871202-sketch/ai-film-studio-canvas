import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fromPath } from "./ffmpeg.mjs";
import {
  contextDirOf,
  contextEvidenceImages,
  reviewContextProblems,
  sha256Text,
} from "./review-context.mjs";
import { createReviewReport } from "./review-report.mjs";

/**
 * 独立 Codex 审核执行器。
 *
 * 安全边界：
 * - 只读沙箱，审核器不能改项目；
 * - 只输入单镜头审核上下文；
 * - 强制 JSON schema，输出转换成 ReviewReport；
 * - 报告永远 generation_authorized=false，不能触发生成。
 */

export const REVIEW_OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["shot_id", "issues"],
  properties: {
    shot_id: { type: "string" },
    reviewer: { type: "string" },
    issues: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "type",
          "severity",
          "confidence",
          "description",
          "evidence",
          "root_cause",
          "repair_suggestion",
          "affected_shots",
        ],
        properties: {
          issue_id: { type: "string" },
          shot_id: { type: "string" },
          type: {
            type: "string",
            enum: [
              "character",
              "scene",
              "action",
              "prompt",
              "camera",
              "start_frame",
              "end_frame",
              "model",
              "audio",
              "technical",
              "continuity",
            ],
          },
          severity: { type: "string", enum: ["critical", "high", "medium", "low"] },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          description: { type: "string" },
          evidence: { type: "array", items: { type: "string" } },
          root_cause: { type: "string" },
          affected_shots: { type: "array", items: { type: "string" } },
          repair_suggestion: { type: "string" },
        },
      },
    },
  },
});

function resolveCodexBin(bin) {
  if (bin && bin !== "codex") return bin;
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  return fromPath("codex") || (process.platform === "win32" ? "codex.exe" : "codex");
}

function extractJsonObject(text) {
  const source = String(text || "").trim();
  if (!source) return null;
  try {
    return JSON.parse(source);
  } catch {
    // 继续尝试从日志/围栏代码块里提取 JSON。
  }
  const fenced = [...source.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
    .map((match) => match[1].trim())
    .reverse();
  for (const block of fenced) {
    try {
      return JSON.parse(block);
    } catch {
      // 尝试下一个代码块。
    }
  }
  for (let start = source.indexOf("{"); start >= 0; start = source.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < source.length; index += 1) {
      const char = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") {
        inString = true;
      } else if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(source.slice(start, index + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function buildPrompt(context) {
  return [
    "你是 AI 影片质量审核器。你只能读取，不得修改文件、不得调用生成、取消、付费或发布工具。",
    "只审核 context 中的当前镜头和相邻镜头衔接。不要遍历整个项目，不要读取未列出的媒体。",
    "逐项检查：人物身份与外观、动作与分镜符合度、场景与道具连续性、运镜、首尾帧、技术质量、音画。",
    "每条问题必须给出：类型、严重程度、置信度、问题描述、证据文件路径、根因、修复建议、受影响镜头。",
    "证据只能是 context.evidence 或 context.references 中出现的相对路径；没有证据就不要报问题。",
    "没有问题就输出 issues: []。不要为了凑数编造问题。",
    "最终只输出符合给定 JSON Schema 的 JSON，不要输出 Markdown 或解释。",
    "",
    "审核上下文：",
    JSON.stringify(context, null, 2),
  ].join("\n");
}

function runProcess({
  command,
  args,
  cwd,
  input,
  timeoutMs,
  spawnImpl = spawn,
}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let child;
    try {
      child = spawnImpl(command, args, {
        cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: process.env,
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // 进程可能已经退出。
      }
      const error = new Error(`Codex 审核超时（${timeoutMs}ms）`);
      error.code = "TIMEOUT";
      reject(error);
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, duration_ms: Date.now() - started });
    });
    if (child.stdin) {
      child.stdin.end(input);
    }
  });
}

export async function runCodexReview({
  project,
  context,
  codexBin = "codex",
  model = null,
  timeoutMs = 10 * 60 * 1000,
  outFile = null,
  spawnImpl = spawn,
} = {}) {
  const root = path.resolve(project);
  const problems = reviewContextProblems(context);
  if (problems.length) {
    throw new Error(`审核上下文不合法：${problems.join("；")}`);
  }
  const dir = contextDirOf(root, context.shot_id);
  fs.mkdirSync(dir, { recursive: true });
  const schemaFile = path.join(dir, "review-schema.json");
  fs.writeFileSync(schemaFile, `${JSON.stringify(REVIEW_OUTPUT_SCHEMA, null, 2)}\n`, "utf8");
  const outputFile = outFile ? path.resolve(root, outFile) : path.join(dir, "codex-output.json");
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.rmSync(outputFile, { force: true });

  const command = resolveCodexBin(codexBin);
  const args = [
    "exec",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "-C",
    root,
    "--color",
    "never",
    "--output-schema",
    schemaFile,
    "-o",
    outputFile,
  ];
  if (model) args.push("-m", String(model));
  for (const image of contextEvidenceImages(context).slice(0, context.constraints.max_evidence)) {
    args.push("-i", image);
  }
  args.push("-");

  const run = await runProcess({
    command,
    args,
    cwd: root,
    input: buildPrompt(context),
    timeoutMs,
    spawnImpl,
  });
  if (run.code !== 0) {
    const tail = `${run.stderr}\n${run.stdout}`.trim().slice(-4000);
    const error = new Error(`Codex 审核失败（退出码 ${run.code}）：${tail}`);
    error.code = "CODEX_FAILED";
    error.details = run;
    throw error;
  }
  const rawText = fs.existsSync(outputFile)
    ? fs.readFileSync(outputFile, "utf8").replace(/^\uFEFF/, "")
    : run.stdout;
  const parsed = extractJsonObject(rawText);
  if (!parsed || !Array.isArray(parsed.issues)) {
    const error = new Error("Codex 审核没有返回符合 schema 的 JSON（缺少 issues 数组）");
    error.code = "INVALID_JSON";
    error.details = { rawText: rawText.slice(0, 4000), run };
    throw error;
  }
  const report = createReviewReport({
    shotId: context.shot_id,
    issues: parsed.issues,
    reviewer: parsed.reviewer || "codex",
    video: context.video?.relative || null,
    videoSha256: context.video?.sha256 || null,
    promptSha256: context.prompt?.sha256 || null,
  });
  report.context_file = path
    .relative(root, path.join(root, "07_delivery/reviews/contexts", `${context.shot_id}.json`))
    .replaceAll("\\", "/");
  report.context_sha256 = sha256Text(JSON.stringify(context));
  report.codex = {
    command,
    model: model || null,
    duration_ms: run.duration_ms,
    exit_code: run.code,
    schema: path.relative(root, schemaFile).replaceAll("\\", "/"),
    output: path.relative(root, outputFile).replaceAll("\\", "/"),
  };
  return { report, run, outputFile };
}

export function reviewReportFileOf(project, shotId) {
  return path.join(path.resolve(project), "07_delivery/reviews/reports", `${shotId}.json`);
}

export function writeReviewReport(project, report) {
  const file = reviewReportFileOf(project, report.shot_id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
  return file;
}

export function reportDigest(report) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(report))
    .digest("hex");
}
