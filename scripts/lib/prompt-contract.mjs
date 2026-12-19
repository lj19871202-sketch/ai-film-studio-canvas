const MINIMAX_FL2VA = [
  "integrated_multimodal_description",
  "overall_soundscape",
  "non_diegetic_music",
];
const MINIMAX_REF2VA = [
  "subject_definitions",
  "summary",
  "retention_analysis",
  "detailed_description",
  "overall_soundscape",
  "non_diegetic_music",
];
const SEEDANCE_ZH = {
  "seedance2": ["特别注意：", "素材锚定：", "场景锚定：", "镜头轨：", "声音轨：", "硬锁：", "段末状态："],
  "seedance2-fl2va": ["首尾帧对齐：", "素材锚定：", "场景锚定：", "镜头轨：", "声音轨：", "硬锁：", "段末状态："],
};
const SEEDANCE_EN = [
  "Special attention:",
  "Material anchoring:",
  "Scene anchoring:",
  "Shot track:",
  "Sound track:",
  "Hard locks:",
  "End state:",
];

function hasLabel(prompt, label) {
  return String(prompt).split(/\r?\n/).some((line) => {
    const value = line.trimStart();
    return value === label || value.startsWith(label.endsWith(":") ? label : `${label}:`) || value.startsWith(`${label} `);
  });
}

export function promptContractProblems(profile, prompt, { language = "en" } = {}) {
  const renderer = profile?.renderer;
  const source = String(prompt || "");
  const problems = [];
  if (!renderer) return problems;

  let required = [];
  if (renderer === "minimax-h3-fl2va") required = MINIMAX_FL2VA;
  if (renderer === "minimax-h3-ref2va") required = MINIMAX_REF2VA;
  if (renderer === "seedance2" || renderer === "seedance2-fl2va") {
    required = language === "zh" ? SEEDANCE_ZH[renderer] : SEEDANCE_EN;
  }
  for (const label of required) {
    if (!hasLabel(source, label)) problems.push(`缺少必需提示词段落：${label}`);
  }

  const forbidden = renderer === "minimax-h3-fl2va"
    ? ["subject_definitions", "retention_analysis"]
    : renderer === "minimax-h3-ref2va"
      ? ["integrated_multimodal_description"]
      : renderer === "seedance2-fl2va"
        ? ["@视频", "@音频", "@Video", "@Audio"]
        : [];
  for (const label of forbidden) {
    if (source.includes(label)) problems.push(`当前渲染器 ${renderer} 禁止出现外来标签：${label}`);
  }
  return problems;
}
