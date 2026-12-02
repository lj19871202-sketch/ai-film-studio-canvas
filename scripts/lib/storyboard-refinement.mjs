import { storyboardDigestOf } from "./channel-gate.mjs";

export const STORYBOARD_REFINEMENT_VERSION = 1;
const text = (value) => String(value || "").trim();
const copy = (value) => JSON.parse(JSON.stringify(value));

const PROTECTED_FIELDS = [
  "characters", "props", "scene_id", "episode_id", "segment_id", "dialogue",
  "dialogue_ids", "line_ids", "printed_text", "in_image_text", "story_goal",
];

/**
 * 只补技术约束，不猜剧情事实。镜头不能安全改写时保留原状并列出人工决策。
 */
export function refineStoryboard(board, audit) {
  const proposed = copy(board);
  const originalShots = (Array.isArray(board) ? board : board?.shots) || [];
  const proposedShots = (Array.isArray(proposed) ? proposed : proposed?.shots) || [];
  const changes = [];
  const unresolved = [];
  const apply = (shot, field, value, code, reason) => {
    if (JSON.stringify(shot[field]) === JSON.stringify(value)) return;
    shot[field] = value;
    changes.push({ shot_id: shot.shot_id, field, from: copy(originalShots.find((item) => item.shot_id === shot.shot_id)?.[field] ?? null), to: copy(value), code, reason });
  };

  for (const [index, report] of (audit?.shots || []).entries()) {
    const shot = proposedShots[index];
    const original = originalShots[index];
    if (!shot || shot.shot_id !== report.shot_id) {
      unresolved.push({ shot_id: report.shot_id, code: "shot-order-changed", message: "审计与分镜顺序不一致，必须重新审计。" });
      continue;
    }
    const codes = new Set([...(report.issues || []), ...(report.suggestions || [])].map((item) => item.code));
    const automatic = new Set([
      "static-route-video-route", "static-route-tail-frame", "static-route-action-continuous",
      "static-route-motion", "static-route-framing", "route-outside-mixed",
      "tail-frame-on-non-fl2va", "continuation-prefers-fl2va", "ref2va-cut-reanchor",
      "camera-energy-unknown", "missing-gap-description", "ref2va-reference-window-short",
    ]);
    for (const item of [...(report.issues || []), ...(report.suggestions || [])]) {
      if (!automatic.has(item.code) && item.code !== "reference-purpose-or-capability" && !["keyframe-pending", "keyframe-missing"].includes(item.code) && !(item.code === "tail-frame-too-short" && report.video_route === "ref2va" && report.anchor === "tail-frame")) unresolved.push({ shot_id: report.shot_id, code: item.code, severity: report.issues?.includes(item) ? "error" : "review", message: item.message });
    }
    const referenceProblems = (report.issues || []).filter((item) => item.code === "reference-purpose-or-capability");
    const autoReferenceProblems = referenceProblems.filter((item) => /没有显式 use|缺少模型能力声明/.test(item.message));
    if (autoReferenceProblems.length && report.prompt_adapter) {
      const defaultUse = { character: "identity", prop: "state", location: "space", frame: "composition", "end-frame": "composition" };
      const references = (shot.references || []).filter((reference) => typeof reference !== "string");
      const additions = [
        ...(shot.characters || []).map((id) => ({ id, kind: "character" })),
        ...(shot.props || []).map((id) => ({ id, kind: "prop" })),
        ...(shot.scene_id ? [{ id: shot.scene_id, kind: "location" }] : []),
      ];
      const updated = [...references];
      for (const item of additions) {
        const found = updated.find((reference) => typeof reference !== "string" && reference.id === item.id && reference.kind === item.kind);
        if (found) {
          if (!text(found.use)) found.use = defaultUse[item.kind];
        } else {
          updated.push({ ...item, use: defaultUse[item.kind] });
        }
      }
      apply(shot, "references", updated, "reference-purpose", "按素材类型明确默认参考职责；suppress_identity 等特殊用途仍需人工声明。");
      const remains = referenceProblems.filter((item) => !autoReferenceProblems.includes(item));
      for (const item of remains) unresolved.push({ shot_id: report.shot_id, code: item.code, severity: "error", message: item.message });
    } else if (referenceProblems.length) {
      for (const item of referenceProblems) unresolved.push({ shot_id: report.shot_id, code: item.code, severity: "error", message: item.message });
    }

    const needsReanchor = ["static-route-tail-frame", "static-route-action-continuous", "tail-frame-on-non-fl2va", "continuation-prefers-fl2va"].some((code) => codes.has(code))
      || report.video_route === "static"
      || (report.video_route === "ref2va" && report.reference_video_supported === false && report.previous_output_use);
    if (codes.has("route-outside-mixed")) apply(shot, "video_route", undefined, "route-consistency", "非 mixed 项目由统一衔接策略决定模型路线。");
    if (codes.has("static-route-video-route")) apply(shot, "video_route", undefined, "static-route", "路线 B 没有视频模型路线。");
    if (needsReanchor) {
      if (index === 0) {
        apply(shot, "link", { mode: "open", anchor: "new-composition", reference_source: "master", reason: "首镜独立起幅，明确首帧构图。" }, "first-shot-anchor", "首镜不能承接不存在的上一镜。");
      } else {
        apply(shot, "link", { ...(shot.link || {}), from: originalShots[index - 1]?.shot_id, mode: report.video_route === "static" ? "hard-cut" : "action-gap", anchor: "new-composition", reference_source: "master", reason: "当前模型不承担无缝逐帧接力，本镜从计划首帧重新锚定，接缝由剪辑明确处理。" }, "explicit-reanchor", "不用提示词承诺模型不支持的逐帧连续。");
      }
    }
    if (report.video_route === "ref2va" && report.previous_output_use) {
      const reference = report.reference_video_supported === false ? "master" : (shot.link?.reference_source || "previous-output");
      if (codes.has("missing-gap-description") && reference !== "master") {
        const previous = originalShots[index - 1];
        apply(shot, "link", { ...(shot.link || {}), gap: `只借 ${previous?.shot_id || "上一镜"} 尾段可辨认的动作阶段、运动方向与节奏，不继承其人物身份和场景。`, reference_source: "previous-output" }, "reference-intent", "把上一镜视频的参考职责写清楚，避免把它当作逐帧接力。");
      }
    }
    if (codes.has("ref2va-cut-reanchor")) {
      apply(shot, "link", { ...(shot.link || {}), anchor: "new-composition", reference_source: "master" }, "master-reanchor", "硬切或匹配剪辑从长期资产母版和本镜首帧重锚，避免漂移沿镜头链传播。");
    }
    if (codes.has("ref2va-reference-window-short")) {
      apply(shot, "link", { ...(shot.link || {}), anchor: "new-composition", reference_source: "master", reason: "上一镜可用参考窗口不足，本镜从资产母版与计划首帧重锚。" }, "short-reference-reanchor", "不虚构上一镜不存在的运动参考窗口。");
    }
    if (report.video_route === "fl2va") {
      if (!text(shot.start_state)) apply(shot, "start_state", "沿用本镜计划首帧的主体位置、朝向、服装、道具与场景光线。", "first-frame-anchor", "强首帧模型需要明确的起始状态。");
      if (!text(shot.end_state)) apply(shot, "end_state", "主体完成本镜动作后保持朝向、手持物与位置不变，画面稳定停留约半秒，供后续抽帧。", "stable-ending", "首尾帧模型必须有可核对的落幅。");
      else if (report.next_output_use && !/稳定|静止|停留|停住/.test(text(shot.end_state))) apply(shot, "end_state", `${text(shot.end_state).replace(/[。；\s]+$/, "")}；随后保持姿态与道具位置不变，画面稳定停留约半秒。`, "stable-handoff", "下一镜承接本镜输出时，本镜必须留下稳定落幅。");
      if (codes.has("tail-frame-too-short") && !dialogueIds(shot).length) apply(shot, "duration", 2, "handoff-duration", "无台词尾帧接力至少保留 2 秒；有台词的镜头不擅自压缩或拉长。");
    }
    if (report.video_route === "static") {
      if (codes.has("static-route-motion")) apply(shot, "action", "主体保持首帧姿态，仅有自然呼吸与轻微重心变化；通过前中后景层次和光影变化推进画面。", "static-motion", "首帧运镜路线不把复杂动作伪装成视频生成能力。");
      if (!text(shot.end_state)) apply(shot, "end_state", "主体维持首帧姿态与构图，前后景层次清楚，画面稳定停留。", "static-ending", "静态路线用稳定构图而非复杂动作收尾。");
    }
    if (codes.has("camera-energy-unknown")) {
      apply(shot, "camera_move", "缓慢稳定推近，不变焦，不甩镜", "camera-energy", "模型未声明快速运镜能力时采用保守稳定运镜。");
    }
    if (report.video_route !== "ref2va" && shot.audio_reference) apply(shot, "audio_reference", undefined, "route-audio-reference", "FL2VA 或首帧运镜路线不接受 Ref2VA 音频参考；配音仍由后期声音策略处理。");
    if (report.video_route === "ref2va" && report.previous_output_use && !text(shot.link?.gap)) {
      if (report.reference_video_supported) {
        apply(shot, "link", { ...(shot.link || {}), gap: `只借 ${originalShots[index - 1]?.shot_id || "上一镜"} 尾段可辨认的动作阶段、运动方向与节奏，不继承人物身份和场景。`, reference_source: "previous-output" }, "reference-intent", "参考视频只提供运动结构，不承诺逐帧一致。");
      } else {
        apply(shot, "link", { ...(shot.link || {}), reference_source: "master", gap: "模型不支持参考视频，本镜从资产母版与计划首帧重新锚定，不截上一镜尾段。" }, "image-only-reanchor", "纯参考图模型不虚构上一镜视频参考。");
      }
    }
    if (!shot.link) apply(shot, "link", index === 0
      ? { mode: "open", anchor: "new-composition", reason: "首镜独立起幅，先建立人物与空间。" }
      : { mode: "hard-cut", anchor: "new-composition", from: originalShots[index - 1]?.shot_id, reference_source: "master", reason: "原分镜没有连续动作依据，采用明确硬切并从本镜首帧起幅。" }, "missing-link", "缺少衔接声明时选择不依赖上一镜输出的保守方案。");
    if (shot.link?.mode === "action-gap" && !text(shot.link.gap)) apply(shot, "link", { ...shot.link, gap: "上一镜动作结束与本镜独立起幅之间不展示中间过程，由剪辑省略过渡。" }, "action-gap-description", "action-gap 必须明确省略的动作，不能冒充无缝连续。");
    if (shot.link && !text(shot.link.reason)) apply(shot, "link", { ...shot.link, reason: index === 0 ? "首镜独立起幅，先建立人物与空间。" : "按相邻镜头的动作与构图关系剪辑，避免无依据的连续动作承诺。" }, "link-reason", "衔接方式必须留下可审阅的理由。");
    if (index === 0 && shot.link?.mode === "open" && shot.link.from) apply(shot, "link", { ...shot.link, from: undefined }, "first-shot-link", "首镜没有上一镜来源。");
    if (index > 0 && shot.link && !shot.link.from) apply(shot, "link", { ...shot.link, from: originalShots[index - 1]?.shot_id }, "adjacent-link", "镜头承接必须与实际顺序一致。");
  }
  for (const [index, shot] of proposedShots.entries()) {
    if (shot.link && index > 0 && shot.link.from !== originalShots[index - 1]?.shot_id) apply(shot, "link", { ...shot.link, from: originalShots[index - 1]?.shot_id }, "adjacent-link", "镜头承接必须与实际顺序一致。");
  }
  for (const [index, before] of originalShots.entries()) {
    if (!proposedShots[index] || before.shot_id !== proposedShots[index].shot_id) throw new Error("优化器禁止新增、删除或重排镜头。");
    for (const field of PROTECTED_FIELDS) {
      if (JSON.stringify(before[field]) !== JSON.stringify(proposedShots[index][field])) throw new Error(`${before.shot_id}：优化器禁止修改剧情字段 ${field}。`);
    }
  }
  if (board?.channel_contract) delete proposed.channel_contract;
  return {
    version: STORYBOARD_REFINEMENT_VERSION,
    status: unresolved.some((item) => item.severity === "error") ? "needs_decision" : "awaiting_review",
    source_storyboard_digest: storyboardDigestOf(board),
    channel_contract_digest: audit?.channel_contract_digest || null,
    audit_storyboard_digest: audit?.storyboard_digest || null,
    proposal_storyboard_digest: storyboardDigestOf(proposed),
    limits: "不自动改剧情、角色、场景、道具、台词和镜数；候选稿应用后仍须重跑审计、连续性与封印。",
    changes,
    unresolved,
    board: proposed,
  };
}

function dialogueIds(shot) {
  return shot.dialogue_ids || shot.line_ids || shot.dialogue || [];
}
