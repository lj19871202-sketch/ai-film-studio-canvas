import fs from "node:fs";
import path from "node:path";
import { probe, run, assertInside } from "./ffmpeg.mjs";
import { dimensionsFor, normalizeResolution } from "./output-spec.mjs";
import { dialogueIdsOf } from "./lip-sync.mjs";
import { extractReviewFrames } from "./review-frames.mjs";
import { promptOf, readStoryboard, readVideoTasks, referenceFiles, REVIEW_CONTEXT_LIMITS, sha256File, sha256Text, videoOf } from "./review-context.mjs";
import { generationProblems } from "./generation-journal.mjs";

export const policy = { version: 2, confidence: 0.9, medium: 0.25, low: 0.1 };
export const hash = value => sha256Text(JSON.stringify(value));
export const qualityDir = "07_delivery/quality";
export function read(root, rel) {
  const file = path.resolve(root, rel);
  assertInside(root, file);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : null;
}
export function write(root, rel, data) {
  const file = path.resolve(root, rel);
  assertInside(root, file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(temp, file);
}
export const episodeOf = shot => `E${String(Number(shot.episode_id ?? 1)).padStart(2, "0")}`;
const anchors = shot => [...(shot.characters || []).map(id => `character:${id}`), ...(shot.props || []).map(id => `prop:${id}`),
  ...(shot.references || []).filter(r => ["character", "prop", "costume"].includes(r.kind)).map(r => `${r.kind}:${r.id}`)];

export function classify(shots, i, task, seen, firstModel, failures = 0) {
  const shot = shots[i], previous = shots[i - 1], next = shots[i + 1];
  const high = [], medium = [];
  if (!previous || !next || episodeOf(previous) !== episodeOf(shot) || episodeOf(next) !== episodeOf(shot)) high.push("集首尾");
  if (firstModel) high.push("新模型或渠道首镜");
  if (anchors(shot).some(id => !seen.has(id))) high.push("首次出现的角色、服装或道具");
  if (!shot.scene_id || !shot.shot_size || !shot.action) high.push("分镜证据不足");
  const text = [shot.action, shot.story_goal, shot.must_hit, shot.camera, shot.shot_size].join(" ");
  if (shot.high_risk || shot.risk_level === "high" || /反转|悬念|关键证据|身份揭露|换装|变身|产品|商标|文字|招牌|logo|合规/i.test(text)) high.push("关键事实或合规");
  if (task.repair_authorization_id || task.clip_fingerprint?.source === "approved_repair_prompt" || task.attempt_no > 1 || task.takes?.length > 1 || failures >= 2) high.push("返工或多次失败");
  const lip = task.lip_sync?.lip_mode;
  const dialogue = Boolean(shot.native_dialogue || dialogueIdsOf(shot).length || shot.dialogue?.length || (lip && lip !== "closed"));
  const complex = shot.action_beats > 1 || shot.duration >= 15 || /追逐|打斗|翻滚|复杂|碰撞|变身|换装/.test(text);
  if (dialogue || shot.characters?.length || /特写|近景|close.?up/i.test(text)) medium.push("人物或对白");
  if (complex || shot.must_hit?.length || previous?.scene_id !== shot.scene_id) medium.push("动作、关键事实或转场");
  if (task.tail_frame_from || task.reference_video_from || task.reference_video_file || task.audio_reference_file || task.audio_reference_files?.length ||
      ["image-relay", "video-continuation"].includes(shot.link?.mode) || shot.references?.some(r => /audio|video/.test(r.kind))) medium.push("接缝或音视频参考");
  if (failures || task.error || shot.risk_level === "medium") medium.push("需加强检查");
  // 静帧不能证明音画同步和连续运动。未具备对应能力时保留人工检查。
  if (shot.native_dialogue || (lip && lip !== "closed") || (dialogue && !lip && shot.audio_mode !== "mute")) high.push("口型或原声须听看");
  if (complex) high.push("连续动作须看片");
  const percents = complex ? [5, 15, 30, 45, 55, 70, 85, 95] : high.length || medium.length ? [5, 25, 50, 75, 95] : [10, 50, 90];
  return { high, medium, percents };
}

// 只绑定创作输入和实际引用。任务时间、备注、费用、任务状态不参与内容版本。
export function planReview(root, filter = null) {
  const config = read(root, "00_producer/project.json");
  const { shots } = readStoryboard(root);
  const tasks = readVideoTasks(root);
  const byId = new Map(tasks.map(t => [t.shot_id, t]));
  if (!shots.length || new Set(shots.map(s => s.shot_id)).size !== shots.length || byId.size !== tasks.length) throw new Error("分镜缺失或镜头、任务编号重复");
  const seen = new Set(), models = new Set(), versions = new Map(), rows = [];
  const journal = read(root, "00_producer/generation-journal.json");
  if (journal && !Array.isArray(journal.entries)) throw new Error("生成台账损坏，请先对账");
  const failures = new Map();
  for (const e of journal?.entries || []) if (e.stage === "video" && e.status === "failed") failures.set(e.shot_id, (failures.get(e.shot_id) || 0) + 1);
  const selected = shots.filter(s => !filter || filter.has(episodeOf(s)));
  const needed = new Set(selected.flatMap(s => { const t = byId.get(s.shot_id); return [s.shot_id, t?.tail_frame_from, t?.reference_video_from]; }));
  const blocked = generationProblems(root, { stage: "video", shotIds: filter ? needed : null });
  if (blocked.length) throw new Error(blocked.join("\n"));
  for (const shot of shots) {
    const id = shot.shot_id;
    if (!/^[\p{L}\p{N}_-]+$/u.test(id || "") || !Number.isInteger(Number(shot.episode_id ?? 1)) || Number(shot.episode_id ?? 1) < 1) throw new Error("镜号或集号无效");
    if (!needed.has(id)) continue;
    const task = byId.get(id);
    const file = ["mp4", "mov", "webm", "mkv"].map(ext => `06_video/clips/${id}.${ext}`).find(f => fs.existsSync(path.join(root, f)));
    if (!file || task?.status !== "success" || task.clip_stale || path.resolve(root, task.output_file || file) !== path.resolve(root, file)) throw new Error(`${id}：缺当前成功任务或片段已过期`);
    const video = videoOf(root, id, [{ ...task, output_file: file }]);
    if (!video.sha256 || task.clip_sha256 && task.clip_sha256 !== video.sha256) throw new Error(`${id}：片段与生成记录不符`);
    versions.set(id, video);
  }
  const assetHashes = new Map();
  const manifest = read(root, "05_assets/asset-manifest.json") || {};
  for (const [i, shot] of shots.entries()) {
    const id = shot.shot_id, task = byId.get(id) || {}, episode = episodeOf(shot);
    const routes = config.channels.model_routes;
    const channel = routes?.[`video_${task.video_route}`] || routes?.video;
    const source = channel?.submit === "mcp" ? null : channel?.generation_source || config.generation_source || config.canvas?.generation_source;
    const model = hash([task.provider, task.model_id, task.video_route, config.channels[`video_model_${task.video_route}`] || config.channels.video_model,
      channel?.spec, channel?.submit, source?.id || source?.provider || (typeof source === "string" ? source : null), source?.ui_target]);
    const risk = classify(shots, i, task, seen, !models.has(model), failures.get(id));
    models.add(model);
    for (const ref of anchors(shot)) seen.add(ref);
    if (filter && !filter.has(episode)) continue;
    const video = versions.get(id);
    const prompt = promptOf(root, id, task, shot);
    if (!prompt.sha256 || prompt.source === "storyboard") throw new Error(`${id}：缺实际生成提示词`);
    const refs = referenceFiles(root, shot, id, Infinity, assetHashes, manifest);
    const slots = (task.reference_manifest?.entries || []).map(({ file, purpose, source, media }) => ({ file, purpose, source, media }));
    for (const file of [task.frame_file, task.tail_frame_file, task.reference_video_file, task.audio_reference_file, ...(task.image_reference_files || []), ...(task.audio_reference_files || []), ...slots.map(s => s.file)]) {
      if (!file || typeof file !== "string") continue;
      const absolute = path.resolve(root, file);
      assertInside(root, absolute);
      const relative = path.relative(root, absolute).replaceAll("\\", "/");
      if (refs.some(r => r.file === relative)) continue;
      if (!fs.existsSync(absolute)) { risk.high.push("引用文件缺失"); continue; }
      if (!assetHashes.has(absolute)) assetHashes.set(absolute, sha256File(absolute));
      refs.push({ file: relative, sha256: assetHashes.get(absolute), kind: "input", use: slots.find(s => s.file === file)?.purpose });
    }
    if (refs.length > REVIEW_CONTEXT_LIMITS.max_references || shot.references?.some(r => !refs.some(ref => ref.kind === r.kind && ref.id === String(r.id)))) risk.high.push("参考证据不足");
    const upstream = [task.tail_frame_from, task.reference_video_from].filter(Boolean).map(source => {
      const sha = versions.get(source)?.sha256;
      if (!sha || (task.upstream_sha256 && task.upstream_sha256 !== sha)) throw new Error(`${id}：上游 ${source} 已换片或缺失，先核对引用`);
      if (!task.upstream_sha256) risk.high.push("上游引用缺少版本凭证");
      return [source, sha];
    });
    const resolution = config.channels.video_generation_resolution || config.production_profile?.video_generation_resolution || task.generation_resolution || config.resolution;
    const { notes, updated_at, ...story } = shot;
    const handle = ["image-relay", "video-continuation"].includes(shot.link?.mode) || (task.video_route === "fl2va" && task.tail_frame_from) ? 0 : Number(task.handle_in || 0);
    const version = hash([story, video.sha256, prompt.sha256, refs, slots, upstream, model, config.aspect, resolution, handle, task.prompt, task.lip_sync?.lip_mode, task.repair_authorization_id]);
    rows.push({ shot_id: id, episode, index: i, model, shot, video, prompt, refs, risk, version, resolution, handle, aspect: config.aspect });
  }
  for (const [i, row] of rows.entries()) {
    row.neighbors = [rows[i-1], rows[i+1]].filter(n => n?.episode === row.episode).map(n => ({ shot_id: n.shot_id, relation: n.index < row.index ? "previous" : "next", sha256: n.video.sha256, handle: n.handle, duration: n.shot.duration, action: n.shot.action, start_state: n.shot.start_state, end_state: n.shot.end_state }));
    row.input = hash([policy, row.version, row.episode, row.neighbors, row.risk]);
  }
  return { rows, shots, tasks, config };
}

export function mediaEvidence(root, row, media) {
  const { shot, video, risk } = row;
  const native = Boolean(shot.native_dialogue || video.task.lip_sync?.lip_mode === "native");
  const key = hash([2, video.sha256, native, risk.percents, row.handle, shot.duration]);
  const dir = `${qualityDir}/media/${key}`;
  const cached = read(root, `${dir}/media.json`);
  let data = cached?.data;
  if (!data || cached.digest !== hash(data) || data.key !== key || !validFrames(root, data.frames, risk.percents)) {
    const info = probe(video.absolute, media.ffprobe);
    const stream = info.streams.find(s => s.codec_type === "video");
    const duration = Number(stream?.duration) || Number(info.format?.duration);
    if (!stream || !(duration > 0 && stream.width > 0 && stream.height > 0)) throw new Error("缺有效视频流");
    if (native && !info.streams.some(s => s.codec_type === "audio")) throw new Error("原声对白缺少音轨");
    const scan = run(media.ffmpeg, ["-hide_banner", "-nostats", "-xerror", "-i", video.absolute, "-vf", "blackdetect=d=0.3:pix_th=0.10,freezedetect=n=0.003:d=1.5", ...(native ? ["-af", "volumedetect"] : ["-an"]), "-f", "null", "-"]);
    const volume = scan.stderr.match(/max_volume:\s*(-?[\d.]+) dB/);
    if (native && (!volume || Number(volume[1]) <= -45)) throw new Error("原声对白静音或音量不可验证");
    const flags = scan.stderr.match(/(?:black_start|freeze_start):\s*[\d.]+/g) || [];
    if (!(shot.duration > 0 && duration >= Number(shot.duration) - 0.3)) throw new Error("片段时长不足");
    const offset = Math.min(row.handle, Math.max(0, duration - shot.duration));
    const source_in = offset > 0.01 ? Number(offset.toFixed(3)) : 0;
    const { frames, error } = extractReviewFrames({ ...media, project: root, shotId: row.shot_id, video: video.absolute, offset: source_in,
      duration: Math.min(duration - source_in, Number(shot.duration)), outDir: path.join(root, dir), percents: risk.percents });
    if (error) throw new Error(error);
    data = { key, duration, source_in, width: stream.width, height: stream.height, flags, frames };
    write(root, `${dir}/media.json`, { data, digest: hash(data) });
  }
  const expected = dimensionsFor(row.aspect, normalizeResolution(row.resolution));
  if (Math.abs(data.width / data.height / (expected.width / expected.height) - 1) > 0.03 || Math.max(data.width, data.height) < Math.max(expected.width, expected.height) * 0.8) throw new Error("画幅或生成分辨率不足");
  return data;
}

export function validFrames(root, frames, percents) {
  return Array.isArray(frames) && frames.length === percents.length && frames.every((f, i) => {
    if (!f?.file || !Number.isFinite(f.time)) return false;
    const file = path.resolve(root, f.file);
    assertInside(root, file);
    return f.percent === percents[i] && fs.existsSync(file) && sha256File(file) === f.sha256;
  });
}
