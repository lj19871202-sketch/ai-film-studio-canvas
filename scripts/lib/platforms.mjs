const PROFILES = [
  {
    id: "douyin",
    label: "抖音",
    aliases: ["抖音", "douyin"],
    aspect: "9:16",
    default_seconds: 90,
    recommended_seconds: "30–120 秒",
    cover_safe_area: "主体与关键信息避开上下各 12–15% 的 UI 区域",
  },
  {
    id: "kuaishou",
    label: "快手",
    aliases: ["快手", "kuaishou"],
    aspect: "9:16",
    default_seconds: 90,
    recommended_seconds: "30–120 秒",
    cover_safe_area: "主体与关键信息避开上下各 12–15% 的 UI 区域",
  },
  {
    id: "xiaohongshu",
    label: "小红书",
    aliases: ["小红书", "xiaohongshu", "rednote"],
    aspect: "9:16",
    default_seconds: 90,
    recommended_seconds: "30–180 秒",
    cover_safe_area: "封面主体居中，标题避开底部文案与交互区",
  },
  {
    id: "wechat-channels",
    label: "视频号",
    aliases: ["视频号", "微信视频号", "wechat channels"],
    aspect: "9:16",
    default_seconds: 90,
    recommended_seconds: "30–180 秒",
    cover_safe_area: "主体与关键信息避开上下各 12–15% 的 UI 区域",
  },
  {
    id: "bilibili",
    label: "B站 / 哔哩哔哩",
    aliases: ["b站", "哔哩哔哩", "bilibili"],
    aspect: "16:9",
    default_seconds: 180,
    recommended_seconds: "90–300 秒",
    cover_safe_area: "横屏封面保留标题区，主体避免贴边",
  },
  {
    id: "youtube",
    label: "YouTube",
    aliases: ["youtube"],
    aspect: "16:9",
    default_seconds: 180,
    recommended_seconds: "90–300 秒",
    cover_safe_area: "横屏封面主体与标题分区，避免贴边",
  },
  {
    id: "youtube-shorts",
    label: "YouTube Shorts",
    aliases: ["youtube shorts", "shorts"],
    aspect: "9:16",
    default_seconds: 60,
    recommended_seconds: "30–60 秒",
    cover_safe_area: "主体与关键信息避开右侧按钮及底部标题区",
  },
  {
    id: "tiktok",
    label: "TikTok",
    aliases: ["tiktok"],
    aspect: "9:16",
    default_seconds: 60,
    recommended_seconds: "30–90 秒",
    cover_safe_area: "主体与关键信息避开右侧按钮及底部文案区",
  },
  {
    id: "instagram-reels",
    label: "Instagram Reels",
    aliases: ["instagram reels", "instagram", "reels", "ig reels"],
    aspect: "9:16",
    default_seconds: 90,
    recommended_seconds: "30–90 秒",
    cover_safe_area: "主体与关键信息避开右侧按钮及底部文案区",
  },
];

const bySpecificity = [...PROFILES].sort(
  (left, right) =>
    Math.max(...right.aliases.map((alias) => alias.length)) -
    Math.max(...left.aliases.map((alias) => alias.length)),
);

export function resolvePlatformProfile(value) {
  const input = String(value ?? "").trim().toLowerCase();
  if (!input) return null;
  const tokens = input.split(/[/／,，;；]+/).map((token) => token.trim()).filter(Boolean);
  let profile = null;
  for (const token of tokens) {
    profile = bySpecificity.find(
      (item) => item.id === token || item.aliases.includes(token),
    );
    if (profile) break;
  }
  return profile ? { ...profile, aliases: undefined } : null;
}

export function formatPlatformProfiles() {
  return PROFILES.map(
    (item) =>
      `${item.label}：${item.aspect}，建议 ${item.recommended_seconds}；封面：${item.cover_safe_area}`,
  ).join("\n");
}
