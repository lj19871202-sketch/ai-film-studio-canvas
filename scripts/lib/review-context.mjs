import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "./ffmpeg.mjs";
import { extractReviewFrames } from "./review-frames.mjs";

/**
 * 单镜头审核上下文。
 *
 * Codex 审核只拿当前镜头、相邻镜头、最多 6 个参考文件和最多 4 个证据文件。
 * 所有媒体都只传项目内相对路径和 SHA-256，绝不把图片 Base64 或整部影片
 * 塞进上下文。上下文本身不是生成授权。
 */

export const REVIEW_CONTEXT_LIMITS = Object.freeze({
  max_references: 6,
  max_evidence: 4,
  max_prompt_chars: 12000,
});

const IMAGE_RE = /\.(jpe?g|png|webp)$/i;
const IMAGE_OR_VIDEO_RE = /\.(jpe?g|png|webp|mp4|mov|webm|mkv)$/i;

const REFERENCE_BUCKETS = Object.freeze({
  character: "characters",
  location: "locations",
  prop: "props",
});

const REFERENCE_FALLBACK = Object.freeze({
  character: "05_assets/characters",
  location: "05_assets/locations",
  prop: "05_assets/props",
});

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function sha256Text(value) {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex");
}

export function projectRelative(project, file) {
  return path.relative(path.resolve(project), path.resolve(file)).replaceAll("\\", "/");
}

export function contextDirOf(project, shotId) {
  return path.join(path.resolve(project), "07_delivery/reviews/contexts", String(shotId));
}

export function contextFileOf(project, shotId) {
  return path.join(path.resolve(project), "07_delivery/reviews/contexts", `${shotId}.json`);
}

export function readStoryboard(project) {
  const board = readJson(path.join(project, "04_storyboard/storyboard.json"), null);
  const shots = (Array.isArray(board) ? board : board?.shots) || [];
  return { board, shots };
}

export function readVideoTasks(project) {
  return readJson(path.join(project, "06_video/video-tasks.json"), { tasks: [] })?.tasks || [];
}

export function videoOf(project, shotId, tasks = readVideoTasks(project)) {
  const task = tasks.find((item) => String(item.shot_id) === String(shotId)) || null;
  const relative = String(task?.output_file || `06_video/clips/${shotId}.mp4`).replaceAll("\\", "/");
  const absolute = path.resolve(project, relative);
  return {
    task,
    relative,
    absolute,
    exists: fs.existsSync(absolute) && fs.statSync(absolute).isFile(),
    sha256: fs.existsSync(absolute) && fs.statSync(absolute).isFile() ? sha256File(absolute) : null,
  };
}

function manifestMatch(list, id) {
  const wanted = String(id || "");
  return (list || []).find((item) =>
    [item?.id, item?.name, item?.character_id, item?.location_id, item?.prop_id]
      .filter(Boolean)
      .some((value) => String(value) === wanted),
  ) || null;
}

function fileOfManifestItem(item) {
  return item?.master || item?.image || item?.sheet || item?.cells?.[0]?.file || item?.file || null;
}

function pushReference(target, project, raw) {
  if (!raw?.file) return;
  const relative = String(raw.file).replaceAll("\\", "/");
  const absolute = path.resolve(project, relative);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) return;
  if (target.some((item) => item.file === relative)) return;
  target.push({
    id: raw.id ? String(raw.id) : null,
    kind: raw.kind || "reference",
    use: raw.use || null,
    file: relative,
    sha256: sha256File(absolute),
  });
}

function referenceFiles(project, shot, shotId, limit) {
  const manifest = readJson(path.join(project, "05_assets/asset-manifest.json"), {
    characters: [],
    locations: [],
    props: [],
  });
  const refs = [];
  for (const reference of shot?.references || []) {
    const kind = String(reference?.kind || "");
    const bucket = REFERENCE_BUCKETS[kind];
    const item = bucket ? manifestMatch(manifest[bucket], reference.id) : null;
    const manifestFile = fileOfManifestItem(item);
    if (manifestFile) {
      pushReference(refs, project, {
        id: reference.id,
        kind,
        use: reference.use,
        file: manifestFile,
      });
      continue;
    }
    const folder = REFERENCE_FALLBACK[kind];
    if (folder) {
      pushReference(refs, project, {
        id: reference.id,
        kind,
        use: reference.use,
        file: `${folder}/${reference.id}_master_v01.png`,
      });
    }
  }
  // 首帧是 FL2VA 的核心约束，也是 Ref2VA 的构图锚点；有就放进参考。
  pushReference(refs, project, {
    id: shotId,
    kind: "frame",
    use: "planned_start_frame",
    file: `05_assets/frames/${shotId}.png`,
  });
  return refs.slice(0, limit);
}

function listImages(dir, prefix = "") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => IMAGE_RE.test(name) && name.startsWith(prefix))
    .sort((a, b) => a.localeCompare(b, "zh-CN"))
    .map((name) => path.join(dir, name));
}

function evidenceFiles(project, shotId, video, limit) {
  const candidates = [];
  const postFrames = path.join(project, "07_delivery/reviews/post-generation", shotId, "frames");
  const qcFrames = path.join(project, "07_delivery/review/shots");
  candidates.push(...listImages(postFrames));
  candidates.push(...listImages(qcFrames, `${shotId}_`));
  const unique = [];
  const seen = new Set();
  for (const file of candidates) {
    const relative = projectRelative(project, file);
    if (seen.has(relative)) continue;
    seen.add(relative);
    unique.push({
      kind: relative.includes("post-generation") ? "post_generation_frame" : "qc_frame",
      file: relative,
      sha256: sha256File(file),
    });
  }
  const items = [];
  if (video.exists) {
    items.push({
      kind: "video",
      file: video.relative,
      sha256: video.sha256,
    });
  }
  for (const item of unique) {
    if (items.length >= limit) break;
    items.push(item);
  }
  return items.slice(0, limit);
}

function promptOf(project, shotId, task, shot) {
  const relative = `06_video/prompts/${shotId}.txt`;
  const file = path.resolve(project, relative);
  let text = "";
  let source = null;
  if (fs.existsSync(file)) {
    text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
    source = "prompt_file";
  } else if (task?.prompt) {
    text = String(task.prompt).trim();
    source = "video_task";
  } else if (shot) {
    text = [
      shot.start_state && `起始：${shot.start_state}`,
      shot.action && `动作：${shot.action}`,
      shot.mid_state && `中段：${shot.mid_state}`,
      shot.end_state && `落幅：${shot.end_state}`,
      shot.camera_move && `运镜：${shot.camera_move}`,
    ].filter(Boolean).join("\n");
    source = "storyboard";
  }
  return {
    file: fs.existsSync(file) ? relative : null,
    source,
    text,
    sha256: text ? sha256Text(text) : null,
    chars: [...text].length,
  };
}

function neighborOf(shot, relation) {
  if (!shot) return null;
  return {
    relation,
    shot_id: String(shot.shot_id || ""),
    scene_id: shot.scene_id || null,
    characters: Array.isArray(shot.characters) ? shot.characters.map(String) : [],
    start_state: shot.start_state || "",
    action: shot.action || "",
    end_state: shot.end_state || "",
    camera_move: shot.camera_move || "",
    transition: shot.transition || null,
  };
}

export function buildReviewContext(project, shotId, {
  includeNeighbors = true,
  maxReferences = REVIEW_CONTEXT_LIMITS.max_references,
  maxEvidence = REVIEW_CONTEXT_LIMITS.max_evidence,
  extractFrames = false,
  ffmpeg = null,
  ffprobe = null,
  contextExtra = {},
} = {}) {
  const root = path.resolve(project);
  const { shots } = readStoryboard(root);
  const index = shots.findIndex((item) => String(item.shot_id) === String(shotId));
  if (index < 0) {
    throw new Error(`分镜里找不到镜头 ${shotId}`);
  }
  const shot = shots[index];
  const tasks = readVideoTasks(root);
  const video = videoOf(root, shotId, tasks);
  const prompt = promptOf(root, shotId, video.task, shot);
  const references = referenceFiles(root, shot, shotId, maxReferences);
  let extracted = { frames: [], error: null };
  const hasPostFrames = listImages(
    path.join(root, "07_delivery/reviews/post-generation", shotId, "frames"),
  ).length > 0;
  if (extractFrames && ffmpeg && ffprobe && video.exists && !hasPostFrames) {
    extracted = extractReviewFrames({
      project: root,
      shotId,
      video: video.absolute,
      ffmpeg,
      ffprobe,
    });
  }
  const evidence = [...extracted.frames, ...evidenceFiles(root, shotId, video, maxEvidence)]
    .filter((item, index, list) => list.findIndex((entry) => entry.file === item.file) === index)
    .slice(0, maxEvidence);
  const warnings = [];
  if (extracted.error) warnings.push(extracted.error);

  const context = {
    version: 1,
    generated_at: new Date().toISOString(),
    shot_id: String(shotId),
    project: root,
    shot: {
      shot_id: String(shot.shot_id),
      segment_id: shot.segment_id || null,
      episode_id: shot.episode_id ?? null,
      scene_id: shot.scene_id || null,
      characters: Array.isArray(shot.characters) ? shot.characters.map(String) : [],
      story_goal: shot.story_goal || "",
      shot_size: shot.shot_size || "",
      camera: shot.camera || "",
      start_state: shot.start_state || "",
      action: shot.action || "",
      mid_state: shot.mid_state || "",
      camera_move: shot.camera_move || "",
      end_state: shot.end_state || "",
      duration: Number(shot.duration || 0),
      must_hit: Array.isArray(shot.must_hit) ? shot.must_hit.map(String) : [],
      references: Array.isArray(shot.references) ? shot.references : [],
      directing: shot.directing || null,
      transition: shot.transition || null,
    },
    neighbors: includeNeighbors
      ? [
          neighborOf(shots[index - 1], "previous"),
          neighborOf(shots[index + 1], "next"),
        ].filter(Boolean)
      : [],
    video,
    prompt,
    references,
    evidence,
    constraints: {
      ...REVIEW_CONTEXT_LIMITS,
      no_base64: true,
      read_only: true,
      generation_authorized: false,
      execution_authorized: false,
      approval_required: true,
    },
    warnings,
    instructions: [
      "只审核当前镜头及相邻镜头的衔接，不扩展为整部影片复审。",
      "只使用 references 和 evidence 中列出的文件；不要遍历整个项目。",
      "每条问题必须给出证据路径、根因、置信度和最小修复建议。",
      "审核报告不得授权生成、执行或发布。",
    ],
    ...contextExtra,
  };
  return context;
}

function isOutside(relative) {
  const normalized = String(relative || "").replaceAll("\\", "/");
  if (!normalized) return true;
  if (/^[a-z]+:/i.test(normalized)) return true;
  if (normalized.startsWith("/") || normalized.startsWith("../")) return true;
  return normalized.split("/").includes("..");
}

export function reviewContextProblems(context) {
  const problems = [];
  if (!context?.shot_id) problems.push("审核上下文缺少 shot_id");
  if (context?.constraints?.generation_authorized !== false) problems.push("审核上下文不得授权生成");
  if (context?.constraints?.no_base64 !== true) problems.push("审核上下文必须声明 no_base64");
  const references = context?.references || [];
  const evidence = context?.evidence || [];
  if (references.length > REVIEW_CONTEXT_LIMITS.max_references) {
    problems.push(`参考文件超过 ${REVIEW_CONTEXT_LIMITS.max_references} 个`);
  }
  if (evidence.length > REVIEW_CONTEXT_LIMITS.max_evidence) {
    problems.push(`证据文件超过 ${REVIEW_CONTEXT_LIMITS.max_evidence} 个`);
  }
  for (const [label, list] of [["参考", references], ["证据", evidence]]) {
    for (const item of list) {
      if (!item?.file || isOutside(item.file)) {
        problems.push(`${label}路径越界或缺失：${item?.file || "(空)"}`);
        continue;
      }
      if (!fs.existsSync(path.resolve(context.project, item.file))) {
        problems.push(`${label}文件不存在：${item.file}`);
      }
      if (!item.sha256) problems.push(`${label}缺少 SHA-256：${item.file}`);
    }
  }
  if (Number(context?.prompt?.chars || 0) > REVIEW_CONTEXT_LIMITS.max_prompt_chars) {
    problems.push(`提示词超过 ${REVIEW_CONTEXT_LIMITS.max_prompt_chars} 字符`);
  }
  const serialized = JSON.stringify(context);
  if (serialized.includes("data:image/") || serialized.includes(";base64,")) {
    problems.push("审核上下文包含 Base64 图片数据");
  }
  return problems;
}

export function writeReviewContext(project, context) {
  const problems = reviewContextProblems(context);
  if (problems.length) {
    const error = new Error(`审核上下文不完整：${problems.join("；")}`);
    error.code = 2;
    throw error;
  }
  const file = contextFileOf(project, context.shot_id);
  ensureDir(path.dirname(file));
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(context, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
  return file;
}

export function readReviewContext(project, shotId) {
  return readJson(contextFileOf(project, shotId), null);
}

export function contextEvidenceImages(context) {
  return (context?.evidence || [])
    .filter((item) => IMAGE_OR_VIDEO_RE.test(item.file) && IMAGE_RE.test(item.file))
    .map((item) => path.resolve(context.project, item.file));
}
