import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MEDIA_LIMITS = Object.freeze({ maxImages: 2, maxBytes: 2 * 1024 * 1024 });

function sha256Of(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function registerMediaReview({ project, file, task, note, session }) {
  if (!file || !task || !note || !session) throw new Error("review_media 必须指定 --file、--task、--note 和 --session");
  const source = path.resolve(project, file);
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error(`审查图片不存在：${source}`);
  const bytes = fs.statSync(source).size;
  if (bytes > MEDIA_LIMITS.maxBytes) throw new Error("单张图片超过 2 MB，请先制作缩略联系图");
  const sha256 = sha256Of(source);
  const ledgerFile = path.join(project, "reviews", `${session}.json`);
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
  const ledger = fs.existsSync(ledgerFile) ? JSON.parse(fs.readFileSync(ledgerFile, "utf8")) : { version: 1, items: [] };
  if (ledger.items.some((item) => item.sha256 === sha256)) throw new Error("该图片在本会话已查看过，禁止重复送入上下文");
  if (ledger.items.length >= MEDIA_LIMITS.maxImages) throw new Error("本会话最多查看 2 张图片；请记录结论并换新会话");
  if (ledger.items.reduce((sum, item) => sum + item.bytes, 0) + bytes > MEDIA_LIMITS.maxBytes) throw new Error("本会话图片总量不得超过 2 MB");
  ledger.items.push({ task, file: source, note: String(note).slice(0, 500), bytes, sha256, at: new Date().toISOString() });
  fs.writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`);
  return { file: source, task, bytes, viewed: ledger.items.length, remaining: MEDIA_LIMITS.maxImages - ledger.items.length, ledger: ledgerFile };
}

/**
 * 读取项目 reviews/ 下的看图台账，校验登记文件仍然存在且摘要未变。
 * 只返回项目内文件；`prefix` 用于限定资产、首帧等目录。
 */
export function readMediaReviews(project, { prefix = "" } = {}) {
  const dir = path.join(project, "reviews");
  const sessions = [];
  const items = [];
  const problems = [];
  if (!fs.existsSync(dir)) return { sessions, items, problems };
  const normalizedPrefix = String(prefix || "").replaceAll("\\", "/").replace(/\/+$/, "");
  for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".json")).sort()) {
    const ledgerFile = path.join(dir, name);
    let ledger = null;
    try {
      ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      problems.push(`看图台账无法解析：reviews/${name}`);
      continue;
    }
    const ledgerItems = Array.isArray(ledger?.items) ? ledger.items : [];
    const session = name.replace(/\.json$/i, "");
    sessions.push({ session, ledger: `reviews/${name}`, items: ledgerItems.length });
    for (const item of ledgerItems) {
      const absolute = path.resolve(String(item?.file || ""));
      const relative = path.relative(project, absolute).replaceAll("\\", "/");
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
      if (normalizedPrefix && relative !== normalizedPrefix && !relative.startsWith(`${normalizedPrefix}/`)) continue;
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
        problems.push(`${relative}：看图登记引用的文件已不存在。`);
        continue;
      }
      const currentSha256 = sha256Of(absolute);
      if (item.sha256 && item.sha256 !== currentSha256) {
        problems.push(`${relative}：看图登记后文件已变化，必须重新看图。`);
        continue;
      }
      items.push({
        session,
        task: item.task || null,
        file: relative,
        sha256: currentSha256,
        note: String(item.note || ""),
        at: item.at || null,
      });
    }
  }
  return { sessions, items, problems };
}
