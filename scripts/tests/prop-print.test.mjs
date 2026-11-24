import assert from "node:assert/strict";
import {
  composeNegative,
  composePositive,
  findStyle,
} from "../lib/style-library.mjs";

const style = findStyle("realistic-suspense-cool") || findStyle("realistic") || {
  id: "test",
  name: "测试风格",
  negative: "",
  promptCore: "",
  camera: "",
  lighting: "",
  palette: "",
  texture: "",
  character: "",
  motion: "",
};

// 道具负面词不能再把“可读文字”一刀切禁掉，否则证件/卡面/包装会被清零。
for (const type of ["prop", "propMaster"]) {
  const negative = composeNegative(style, type, { reference: true });
  assert.ok(
    !negative.includes("可读文字"),
    `${type} 负面词仍包含“可读文字”，会删掉道具本体印刷内容`,
  );
  assert.ok(
    negative.includes("无关排版文字") || negative.includes("版式标签"),
    `${type} 负面词应只禁止排版类文字`,
  );
}

// 参考图职责必须明确：本体印刷内容保留，说明性排版才排除。
const propPositive = composePositive(style, "prop", "道具：旧证件", { reference: true });
assert.ok(propPositive.includes("印刷内容"), "道具参考职责缺少印刷内容保留说明");
assert.ok(propPositive.includes("逐字保留"), "道具参考职责缺少逐字保留要求");

const masterPositive = composePositive(style, "propMaster", "道具：旧证件", { reference: false });
assert.ok(
  masterPositive.includes("原本印有的文字") || masterPositive.includes("印刷"),
  "道具主视觉缺少本体文字保留要求",
);

console.log("prop-print.test：全部通过");
