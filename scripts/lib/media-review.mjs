import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MEDIA_LIMITS = Object.freeze({ maxImages: 2, maxBytes: 2 * 1024 * 1024 });

export function registerMediaReview({ project, file, task, note, session }) {
  if (!file || !task || !note || !session) throw new Error("review_media 必须指定 --file、--task、--note 和 --session");
  const source = path.resolve(project, file);
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error(`审查图片不存在：${source}`);
  const bytes = fs.statSync(source).size;
  if (bytes > MEDIA_LIMITS.maxBytes) throw new Error("单张图片超过 2 MB，请先制作缩略联系图");
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(source)).digest("hex");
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
