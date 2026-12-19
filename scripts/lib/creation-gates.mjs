import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { storyboardDigestOf } from "./channel-gate.mjs";
import {
  detectProjectProfile,
  requiresSeriesStructure,
} from "./auto-profile.mjs";
import { styleGateProblems } from "./style-gate.mjs";
import { adaptationGateProblems } from "./adaptation-gate.mjs";
import { outputSpecProblems } from "./output-spec.mjs";

/**
 * 创作层入口闸门：立项确认、改编选择、导演风格、结构闸门、台词保真。
 *
 * 这里统一成可复用的只读检查：报告缺失、未通过、摘要过期或早于源文件都算没跑过
 * 当前版本。不生成、不计费。
 */

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

export function scriptDigestOf(script) {
  return crypto.createHash("sha256")
    .update(JSON.stringify(Array.isArray(script) ? script : script?.lines || []))
    .digest("hex").slice(0, 16);
}

export function creationGateProblems(project, config = null) {
  const root = path.resolve(project);
  const cfg = config || readJson(path.join(root, "00_producer/project.json")) || {};
  const problems = [];
  const warnings = [];
  if (Object.hasOwn(cfg, "resolution") || ["user", "assumed"].includes(cfg.field_sources?.resolution)) {
    problems.push(...outputSpecProblems(cfg));
  }
  problems.push(...styleGateProblems(root));
  problems.push(...adaptationGateProblems(root, cfg));

  const briefStatus = String(cfg.brief_status || "").trim().toLowerCase();
  if (!briefStatus) {
    problems.push(
      "project.json 没有 brief_status，无法证明创作输入已确认。历史项目也要用 new_project.mjs --brief 补登记。",
    );
  } else if (!["confirmed", "assumed"].includes(briefStatus)) {
    problems.push(
      `立项未确认（brief_status=${briefStatus}）：先回填九项创作输入，再进入成片。\n` +
        `   node scripts/new_project.mjs --dir "${root}" --brief "<JSON>"`,
    );
  }

  // 片型不再由单个 episodes 字段决定：品牌片/口播片可能也是单集，
  // 但同样不需要连载回合表。只有自动识别为 series 才要求结构闸门。
  const autoProfile = detectProjectProfile(root, { config: cfg });
  const needsStructure = requiresSeriesStructure(autoProfile.profile);
  {
    const structureFile = path.resolve(
      root,
      String(cfg.structure || "01_story/structure.json"),
    );
    const checkFile = path.join(root, "01_story/structure-check.json");
    const report = readJson(checkFile);
    if (!report) {
      problems.push(
        `${needsStructure ? "系列项目" : "当前片型"}缺少结构闸门报告 01_story/structure-check.json（免检片型也需记录）。\n` +
          `   node scripts/plan_structure.mjs --project "${root}" --require`,
      );
    } else if (report.passed !== true) {
      const count = Array.isArray(report.errors) ? report.errors.length : 0;
      problems.push(
        `结构闸门未通过（structure-check.json passed=${report.passed}，冲突 ${count} 条）：先改 structure.json 再重跑。\n` +
          `   node scripts/plan_structure.mjs --project "${root}" --require`,
      );
    } else if (fs.existsSync(structureFile) && mtimeOf(checkFile) + 1000 < mtimeOf(structureFile)) {
      problems.push(
        "结构闸门报告早于 structure.json：骨架改过但没重新检查。\n" +
          `   node scripts/plan_structure.mjs --project "${root}" --require`,
      );
    }
  }

  const scriptFile = path.join(root, "02_script/script.json");
  const boardFile = path.join(root, "04_storyboard/storyboard.json");
  const reviewFile = path.join(root, "04_storyboard/shot-prompt-plan.json");
  const review = readJson(reviewFile);
  if (!fs.existsSync(scriptFile)) {
    problems.push("缺少 02_script/script.json；即使无台词片也要显式保存 { lines: [] }。");
  }
  if (!review) {
    problems.push("缺少分镜复审报告 04_storyboard/shot-prompt-plan.json：先跑 plan_shot_prompts.mjs。");
  } else {
    const script = readJson(scriptFile);
    if (fs.existsSync(scriptFile) && !review.script_digest) {
      problems.push("分镜复审报告缺少剧本摘要：重跑 plan_shot_prompts.mjs 补齐当前剧本记录。");
    } else if (fs.existsSync(scriptFile) && review.script_digest !== scriptDigestOf(script)) {
      problems.push("剧本在分镜复审后发生变化：重跑 plan_shot_prompts.mjs 复审分镜并重新封印。");
    }
    const board = readJson(boardFile);
    const shots = (Array.isArray(board) ? board : board?.shots) || [];
    const shotsDigest = storyboardDigestOf(board);
    if (review.storyboard_digest !== shotsDigest) {
      problems.push("分镜在复审后发生变化：重跑 plan_shot_prompts.mjs，不能沿用旧报告。");
    }
    const coverage = review.dialogue_coverage;
    if (!coverage || typeof coverage !== "object") {
      problems.push("分镜复审报告缺少 dialogue_coverage：重跑 plan_shot_prompts.mjs 完成台词覆盖核验。");
    } else if (coverage.passed !== true) {
      problems.push(`台词覆盖未通过（${Array.isArray(coverage.errors) ? coverage.errors.length : 0} 条冲突）：先修正台词与分镜绑定，再重跑 plan_shot_prompts.mjs。`);
    } else if (
      coverage.script_digest !== review.script_digest ||
      coverage.storyboard_digest !== review.storyboard_digest
    ) {
      problems.push("台词覆盖报告摘要与当前分镜复审摘要不一致：重跑 plan_shot_prompts.mjs。");
    }
  }

  const inputMode = String(cfg.input_mode || "auto").trim().toLowerCase();
  if (["novel", "script", "storyboard"].includes(inputMode)) {
    const reportFile = path.join(root, "02_script/dialogue-fidelity.json");
    const report = readJson(reportFile);
    const errorCount = Array.isArray(report?.errors) ? report.errors.length : 0;
    if (!report) {
      problems.push(
        `素材类型 ${inputMode} 缺少台词保真报告 02_script/dialogue-fidelity.json。\n` +
          `   node scripts/check_dialogue_fidelity.mjs --project "${root}"`,
      );
    } else if (Number(report.rewritten || 0) > 0 || errorCount > 0) {
      problems.push(
        `台词保真未通过（疑似改写 ${report.rewritten || 0} 句，冲突 ${errorCount} 条）：先回剧本改。\n` +
          `   node scripts/check_dialogue_fidelity.mjs --project "${root}"`,
      );
    } else if (
      fs.existsSync(scriptFile) &&
      mtimeOf(reportFile) + 1000 < mtimeOf(scriptFile)
    ) {
      problems.push(
        "台词保真报告早于 script.json：台词改过但没重新检查。\n" +
          `   node scripts/check_dialogue_fidelity.mjs --project "${root}"`,
      );
    }
  }

  return { problems, warnings };
}
