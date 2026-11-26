import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 2048;

export function writeHandoff(project, { stage, status, summary = {}, batchId = null, error = null }) {
  const anomalies = (summary.anomalies || []).slice(0, 5);
  const lines = [
    `# 交接：${stage}`,
    "",
    `- 状态：${status || "unknown"}`,
    `- 批次：${batchId || "-"}`,
    `- 总数：${summary.total ?? 0}`,
    `- 完成：${summary.generated ?? 0}，跳过：${summary.skipped ?? 0}`,
    `- 失败：${summary.failed ?? 0}，超时：${summary.timeout ?? 0}`,
    `- 待处理：${summary.pending ?? 0}`,
    `- 报告：${summary.report_path || "-"}`,
    "",
    "## 异常",
    "",
    ...(anomalies.length
      ? anomalies.map((item) => `- ${item.id}（${item.kind}）：${String(item.message || "").replace(/\s+/g, " ").slice(0, 240)}`)
      : ["- 无"]),
    "",
    "## 下一步",
    "",
    summary.next || (error ? `重试：${String(error.message || error).slice(0, 300)}` : "按工作流下一阶段继续。"),
    "",
  ];
  let text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) {
    const next = String(summary.next || error?.message || "见 00_producer/jobs 摘要").replace(/\s+/g, " ").slice(0, 300);
    text = [
      `# 交接：${stage}`,
      "",
      `- 状态：${status || "unknown"}`,
      `- 批次：${batchId || "-"}`,
      `- 总数：${summary.total ?? 0}`,
      `- 完成：${summary.generated ?? 0}，跳过：${summary.skipped ?? 0}`,
      `- 失败：${summary.failed ?? 0}，超时：${summary.timeout ?? 0}`,
      `- 待处理：${summary.pending ?? 0}`,
      "",
      "## 异常",
      "",
      "- 见 00_producer/jobs 摘要",
      "",
      "## 下一步",
      "",
      next,
      "",
    ].join("\n");
  }
  const file = path.join(path.resolve(project), "08_records", `handoff-${stage}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  return file;
}
