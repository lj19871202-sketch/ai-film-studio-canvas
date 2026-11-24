import fs from "node:fs";
import path from "node:path";
import { storyboardDigestOf } from "./channel-gate.mjs";

/**
 * 4b 段导演合同 + 4c 衔接规划的可执行闸门。
 *
 * 这两步此前只写在文档里：`segment-plan.md` 没有任何脚本读取，
 * `continuity-plan.json` 生成后也没人断言。结果就是 `plan_shot_prompts`
 * 一通过就盖章，首帧和视频可以带着“段合同缺失/衔接冲突”直接开跑。
 *
 * 这里只做结构校验，不评价导演判断：段合同是否覆盖了需要它的段、
 * 关键字段是否留空；衔接报告是否是当前分镜跑的、hard errors 是否清零。
 * 不连 Toonflow、不生成、不计费。
 */

export const LONG_SEGMENT_SECONDS = 15;

function text(value) {
  return String(value ?? "").trim();
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function segmentsOf(shots) {
  const groups = new Map();
  for (const shot of shots) {
    const key = text(shot.segment_id) || text(shot.shot_id);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(shot);
  }
  return [...groups.entries()].map(([segmentId, items]) => ({
    segment_id: segmentId,
    shots: items,
    duration: items.reduce((sum, shot) => sum + (Number(shot.duration) || 0), 0),
    risky: items.some(
      (shot) =>
        shot.risk === true ||
        shot.high_risk === true ||
        (Array.isArray(shot.risks) && shot.risks.length > 0),
    ),
  }));
}

/** 是否需要段合同：高风险段，或累计时长 ≥15 秒的段。 */
export function segmentsNeedingContract(shots) {
  return segmentsOf(shots).filter(
    (segment) => segment.risky || segment.duration >= LONG_SEGMENT_SECONDS,
  );
}

/** 从 markdown 里按 `## SEG01` 切块，识别段号和已填字段。 */
function parseSegmentPlan(markdown) {
  const blocks = new Map();
  if (!markdown) return blocks;
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  let current = null;
  let buffer = [];
  const flush = () => {
    if (!current) return;
    blocks.set(current, buffer.join("\n"));
    buffer = [];
  };
  for (const line of lines) {
    const heading = line.match(/^##\s+(\S+)\s*$/);
    if (heading) {
      flush();
      current = heading[1].trim();
      continue;
    }
    if (current) buffer.push(line);
  }
  flush();
  return blocks;
}

const REQUIRED_FIELDS = [
  { key: "entry_state", patterns: ["入口状态", "entry_state"] },
  { key: "exit_state", patterns: ["出口状态", "exit_state"] },
];

function filledValue(block, patterns) {
  for (const line of String(block).split("\n")) {
    for (const pattern of patterns) {
      const match = line.match(new RegExp(`${pattern}\\s*[：:]\\s*(.*)$`));
      if (match) return text(match[1]).replace(/^[-*]\s*/, "");
    }
  }
  return "";
}

/**
 * 段合同闸门：需要合同的段必须在 `04_storyboard/segment-plan.md` 里有
 * 对应 `## <segment_id>` 块，且 entry/exit 状态已填；简单反应段可只在
 * `storyboard.json` 的 `notes` 里留一句说明，视为已覆盖。
 */
export function segmentContractProblems(project, shots, { context = "生成" } = {}) {
  const required = segmentsNeedingContract(shots);
  if (required.length === 0) return { problems: [], warnings: [], required: [] };
  const file = path.join(project, "04_storyboard/segment-plan.md");
  const plan = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const blocks = parseSegmentPlan(plan);
  const problems = [];
  const warnings = [];
  for (const segment of required) {
    const block = blocks.get(segment.segment_id);
    if (!block) {
      const noted = segment.shots.every((shot) => text(shot.notes));
      if (noted) {
        warnings.push(
          `${segment.segment_id}：没有段合同，但每个镜头都有 notes；确认这是简单反应段。`,
        );
        continue;
      }
      problems.push(
        `${segment.segment_id}：累计 ${segment.duration.toFixed(1)}s${
          segment.risky ? "、高风险" : ""
        }，但 04_storyboard/segment-plan.md 没有该段合同。\n` +
          `  先按 templates/segment-plan.md 补 ## ${segment.segment_id}，再进${context}。`,
      );
      continue;
    }
    const missing = REQUIRED_FIELDS.filter(
      (field) => !filledValue(block, field.patterns),
    ).map((field) => field.key);
    if (missing.length) {
      problems.push(
        `${segment.segment_id}：段合同的 ${missing.join(" / ")} 为空；这两项必须写成画面可核对的事实。`,
      );
    }
  }
  return { problems, warnings, required };
}

/**
 * 衔接闸门：`continuity-plan.json` 必须存在、比 storyboard 新、
 * 且 errors 为空。报告里的 total_shots 还要与当前分镜一致，
 * 避免改了几镜之后拿旧报告放行。
 */
export function continuityGateProblems(project, shots, { context = "生成" } = {}) {
  const reportFile = path.join(project, "04_storyboard/continuity-plan.json");
  const report = readJson(reportFile);
  if (!report) {
    return {
      problems: [
        `缺少衔接规划报告 04_storyboard/continuity-plan.json：${context}前必须先跑\n` +
          `  node scripts/plan_continuity.mjs --project "${project}"`,
      ],
      warnings: [],
    };
  }
  const problems = [];
  const warnings = [];
  if (Number(report.total_shots) !== shots.length) {
    problems.push(
      `衔接报告按 ${report.total_shots ?? "?"} 镜生成，当前分镜 ${shots.length} 镜；分镜改过后必须重跑 plan_continuity.mjs。`,
    );
  }
  if (!report.storyboard_digest) {
    problems.push("衔接报告缺少分镜摘要：重跑 plan_continuity.mjs，不能用旧报告证明当前分镜已检查。");
  } else if (report.storyboard_digest !== storyboardDigestOf({ shots })) {
    problems.push("衔接报告与当前分镜摘要不一致：分镜改过但没重新跑 plan_continuity.mjs。");
  }
  const errors = Array.isArray(report.errors) ? report.errors : [];
  if (errors.length) {
    problems.push(
      `衔接规划有 ${errors.length} 条硬冲突：\n${errors
        .slice(0, 8)
        .map((item) => `  - ${item}`)
        .join("\n")}${errors.length > 8 ? `\n  …共 ${errors.length} 条` : ""}`,
    );
  }
  if (report.channel_status && report.channel_status !== "confirmed") {
    warnings.push("衔接报告是在渠道未确认时生成的；定稿前请重跑。");
  }
  return { problems, warnings };
}

/** 两道闸门一起跑：供生成入口一次性拿到全部阻塞项。 */
export function directingGateProblems(project, shots, { context = "生成" } = {}) {
  const segment = segmentContractProblems(project, shots, { context });
  const continuity = continuityGateProblems(project, shots, { context });
  return {
    problems: [...segment.problems, ...continuity.problems],
    warnings: [...segment.warnings, ...continuity.warnings],
    required_segments: segment.required.map((item) => item.segment_id),
  };
}

/**
 * 入口用的统一执行器。
 *
 * 正式生产始终执行两道闸门；旧项目补报告即可，不因缺配置而绕过。
 */
export function enforceDirectingGates(project, shots, { context = "生成" } = {}) {
  const configFile = path.join(project, "00_producer/project.json");
  const config = readJson(configFile) || {};
  const required = segmentsNeedingContract(shots);
  const result = directingGateProblems(project, shots, { context });
  return {
    ...result,
    required_segments: required.map((item) => item.segment_id),
    enforced: true,
  };
}
