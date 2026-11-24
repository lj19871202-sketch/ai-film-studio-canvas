export function isPaidAllowed(budget = {}) {
  if (typeof budget.paid_allowed === "boolean") return budget.paid_allowed;
  if (Number(budget.amount_limit) > 0) return true;
  return Number(budget.cap) > 0;
}

export function parsePaidAllowed(value) {
  if (value && typeof value === "object") return isPaidAllowed(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value > 0;
  const text = String(value ?? "").trim().toLowerCase();
  if (["是", "允许", "授权", "yes", "true", "y"].includes(text)) return true;
  if (["否", "不", "不允许", "未授权", "no", "false", "n", ""].includes(text)) return false;
  if (Number(text) > 0) return true;
  return parseAmountLimit(value) !== null;
}

export function parseAmountLimit(value) {
  if (value && typeof value === "object") {
    const raw = value.amount_limit ?? value.amountLimit ?? value.cap;
    return normalizeAmount(raw);
  }
  return normalizeAmount(value);
}

function normalizeAmount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^(是|允许|授权|yes|true|y|否|不|不允许|未授权|no|false|n)$/i.test(text)) return null;
  const match = text.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const amount = Number(match[1]);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}
