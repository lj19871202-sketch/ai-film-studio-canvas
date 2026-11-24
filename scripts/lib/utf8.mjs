import fs from "node:fs";

/**
 * 读文本源文件，兼容 Windows 上常见的 GBK/GB18030 小说与剧本。
 *
 * 先按 UTF-8 严格解码（不允许替换字符）：能解通说明本来就是 UTF-8。
 * 失败再按 GB18030 解码；GB18030 覆盖 GBK/GB2312，是中文文本的常见超集。
 * 两种都解不出干净文本时返回 UTF-8 宽松结果并在 encoding 上标 warn，
 * 让调用方决定是继续还是报错，而不是静默产出乱码。
 */
export function readTextFile(file) {
  const buffer = fs.readFileSync(file);
  const decoded = decodeTextBuffer(buffer);
  return { ...decoded, text: decoded.text.replace(/^\uFEFF/, "") };
}

export function decodeTextBuffer(buffer) {
  const attempts = [];
  for (const encoding of ["utf-8", "gb18030"]) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
      return { text, encoding };
    } catch (error) {
      attempts.push(`${encoding}: ${error.message}`);
    }
  }
  return {
    text: new TextDecoder("utf-8").decode(buffer),
    encoding: "utf-8",
    warn: `无法严格解码，已按 UTF-8 宽松读取（${attempts.join("；")}）`,
  };
}
