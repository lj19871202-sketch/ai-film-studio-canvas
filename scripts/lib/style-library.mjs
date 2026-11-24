import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LIBRARY_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../references/style-library",
);
const CSV_FILE = path.join(LIBRARY_DIR, "短剧风格库-127种.csv");

/** 按类型裁剪时必须过滤掉的人物相关词（来自插件 v1.2.4 实现）。 */
const PERSON_WORDS =
  /人物|角色|主角|主演|演员|艺人|真人|模特|人群|群众|偶像|爱豆|古偶|现偶|恋爱|写真|美妆|时装|肖像|面部|脸部|人脸|五官|皮肤|肤色|头发|发型|衣料|服装|躯干|身体|肢体|动作|表情|眼神|嘴角|鼻梁|眼窝|下颌|背影|侧脸|人像|特写|身材|手指|手臂|腿|脚|主体|person|character|actor|human|face|skin|hair|body|subject/i;

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((item) => item.some((cell) => cell.trim()));
}

function toEntry(header, cells) {
  const get = (name) => (cells[header.indexOf(name)] || "").trim();
  return {
    index: Number(get("序号")) || null,
    id: get("风格ID"),
    name: get("风格名称"),
    alias: get("别名"),
    category: get("分类"),
    summary: get("一句话摘要"),
    promptCore: get("核心风格提示词"),
    camera: get("镜头与焦段"),
    lighting: get("光线"),
    palette: get("色彩"),
    texture: get("材质与颗粒"),
    character: get("角色处理"),
    motion: get("运动"),
    negative: get("负面提示词"),
    anchors: get("一致性锚点"),
  };
}

let cache = null;

export function loadStyles() {
  if (cache) return cache;
  if (!fs.existsSync(CSV_FILE)) {
    throw new Error(
      `缺少风格库：${CSV_FILE}\n把「短剧风格库-127种.csv」放进 references/style-library/ 后重试。`,
    );
  }
  const rows = parseCsv(fs.readFileSync(CSV_FILE, "utf8"));
  const [header, ...body] = rows;
  cache = body.map((cells) => toEntry(header, cells)).filter((item) => item.id);
  return cache;
}

/** 按风格 ID、名称、别名做精确匹配；找不到返回 null。 */
export function findStyle(query) {
  const key = String(query || "").trim();
  if (!key) return null;
  const lower = key.toLowerCase();
  return (
    loadStyles().find(
      (item) =>
        item.id.toLowerCase() === lower ||
        item.name === key ||
        item.alias.split(/[、,，/]/).some((part) => part.trim() === key),
    ) || null
  );
}

/** 关键词模糊搜索，返回按命中字段数排序的结果。 */
export function searchStyles(keyword, limit = 20) {
  const key = String(keyword || "").trim().toLowerCase();
  const all = loadStyles();
  if (!key) return all.slice(0, limit);
  const scored = [];
  for (const item of all) {
    let score = 0;
    if (item.id.toLowerCase().includes(key)) score += 6;
    if (item.name.toLowerCase().includes(key)) score += 5;
    if (item.alias.toLowerCase().includes(key)) score += 4;
    if (item.category.toLowerCase().includes(key)) score += 3;
    if (item.summary.toLowerCase().includes(key)) score += 2;
    if (item.promptCore.toLowerCase().includes(key)) score += 1;
    if (score > 0) scored.push({ item, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || (a.item.index || 0) - (b.item.index || 0))
    .slice(0, limit)
    .map((entry) => entry.item);
}

/** 去掉含人物相关词的句子，用于纯环境/道具/宫格。 */
function stripPersonSentences(text) {
  return String(text || "")
    .split(/[。；;\n]/)
    .map((part) => part.trim())
    .filter((part) => part && !PERSON_WORDS.test(part))
    .map((part) => `${part}。`)
    .join("\n");
}

/**
 * 把风格条目转成 visual-bible.json 的 style 对象。
 * 这里只取通用字段，不按生成类型裁剪。
 */
export function toBibleStyle(entry) {
  return {
    style_ref: entry.id,
    style_name: entry.name,
    category: entry.category,
    medium: entry.promptCore,
    lighting: entry.lighting,
    lens: entry.camera,
    palette: entry.palette,
    texture: entry.texture,
    character: entry.character,
    motion: entry.motion,
    negative: entry.negative,
    anchors: entry.anchors,
  };
}

export const STYLE_TYPES = [
  "scene",
  "character",
  "characterFourPanel",
  "characterThreeView",
  "characterHeadshot",
  "prop",
  "sceneGrid",
  "poster",
  "characterMaster",
  "propMaster",
];

/** 角色参考图方案 → 提示词版式类型与画幅。 */
export const CHARACTER_BOARD_TYPES = {
  "four-panel": { type: "characterFourPanel", ratio: "16:9" },
  "three-view": { type: "characterThreeView", ratio: "16:9" },
  headshot: { type: "characterHeadshot", ratio: "16:9" },
};

const TYPE_LABEL = {
  scene: "短剧场景",
  character: "角色四视图",
  characterFourPanel: "角色四格资产板",
  characterThreeView: "角色三视图设定板",
  characterHeadshot: "角色定妆照",
  prop: "道具四视图",
  sceneGrid: "场景多宫格",
  poster: "主视觉海报",
  characterMaster: "角色主视觉定样图",
  propMaster: "道具主视觉定样图",
};

const TYPE_NEGATIVE = {
  character:
    "身份漂移、换脸、换装、年龄变化、发型不一致、服装结构变化、配饰漂移、四视图缺失、脸部特写位置错误、脸部特写过小、多个不同角色、头身比例不一致、脚部裁切、背景色块不连续、街景、霓虹、城市、窗户、玻璃反光、室内外环境、家具、灯具、墙体、背景道具、渐变背景、分隔线、边框、箭头、尺寸标注、可读文字",
  characterMaster:
    "身份漂移、换脸、换装、年龄变化、发型不一致、服装结构变化、配饰漂移、多个人物、环境背景、街景、霓虹、城市、窗户、家具、灯具、渐变背景、分隔线、边框、可读文字",
  characterFourPanel:
    "身份漂移、换脸、换装、年龄变化、发型不一致、服装结构变化、配饰漂移、四格缺失、格数错误、全身格出现清晰五官、第二张可辨认的脸、马赛克遮挡、像素化遮挡、额外人物、头身比例不一致、脚部裁切、背景色块不连续、街景、霓虹、城市、窗户、玻璃反光、室内外环境、家具、灯具、分隔线、边框、箭头、尺寸标注、角色名、音色标签、可读文字",
  characterThreeView:
    "身份漂移、换脸、换装、年龄变化、发型不一致、服装结构变化、配饰漂移、三视图缺失、格数错误、额外人物、头身比例不一致、脚部裁切、背景色块不连续、街景、霓虹、城市、窗户、玻璃反光、室内外环境、家具、灯具、分隔线、边框、箭头、尺寸标注、可读文字",
  characterHeadshot:
    "身份漂移、换脸、换装、年龄变化、发型不一致、服装结构变化、配饰漂移、半身裁切错误、第二个人物、手部特写、环境背景、街景、霓虹、城市、窗户、家具、灯具、渐变背景、分隔线、边框、可读文字",
  propMaster:
    "道具形变、材质变化、比例漂移、多件重复主体、手、人物、桌面、环境背景、渐变背景、分隔线、边框、版式标签、尺寸标注、无关排版文字",
  prop: "道具形变、材质变化、比例漂移、多件重复主体、四视图缺失、开合状态冲突、损伤位置漂移、手、人物、桌面、环境背景、渐变背景、分隔线、边框、版式标签、尺寸标注、无关排版文字",
  sceneGrid:
    "人物、人脸、人体局部、走路的人、坐着的角色、背影、剪影、人群、人物倒影、动物拟人角色、宫格数量错误、行列错误、串格、跨格、重复构图、世界观混杂、时代混杂、光线逻辑冲突、场号、数字、标题、图注、箭头、水印、可读文字",
};

const COMMON_NEGATIVE =
  "低清晰度、人物身份漂移、五官畸形、多手多指、重复人物、构图拥挤、风格混杂、过饱和、塑料皮肤、杂乱文字、水印、logo、拼贴、分屏";

/** 场景多宫格预设：列 × 行 → 画幅与格数。 */
export const GRID_PRESETS = {
  "2x2": { cols: 2, rows: 2, ratio: "1:1" },
  "3x2": { cols: 3, rows: 2, ratio: "16:9" },
  "3x3": { cols: 3, rows: 3, ratio: "1:1" },
};

const LAYOUT = {
  character: `单张短剧角色身份设定板，固定为 16:9 横向画布。
同一名角色、同一时刻、同一套服装与配饰；四个区域共用一整块完全均匀的中性浅灰纯色背景（约 #D8D8D8），背景干净连续，不添加任何其他视觉元素。
版面严格参考角色设定图：最左侧约占总宽 30% 的大幅脸部正面特写，从头顶发际完整显示到上胸与领口；右侧剩余约 70% 均分为三列，从左到右依次为全身正视图、全身 90° 正侧视图、全身后视图。
左侧特写与右侧三视图共用同一条连续的中性浅灰纯色背景，左侧特写背景与右侧保持一致，不出现分栏底色差、边框、分割线或贴片感。
三个全身视图必须从头到脚完整显示，鞋、手和衣摆不得裁切；三者的脚底水平对齐、整体占高一致、头身比例一致；左侧脸部特写必须能核对发型、发际、脸型、眉眼鼻唇、耳部结构以及上胸领口。
四个区域的脸、发型、肤色、体型、服装结构、颜色、材质和配饰位置完全一致，禁止换装、年龄变化、身份漂移或多出人物。
使用均匀柔和的正面光，并允许极轻的轮廓分离；不产生彩色环境光。画面内不出现分隔线、边框、箭头、尺寸线、图注、角色名或任何可读文字。`,
  characterFourPanel: `单张短剧角色四格资产板，固定为 16:9 横向画布。
同一名角色、同一时刻、同一套服装与配饰；四格等高横向排列，共用一整块完全均匀的中性浅灰纯色背景（约 #D8D8D8），不出现分栏底色差、边框、分割线或贴片感。
第 1 格为面部特写：这是全图唯一一张清晰可辨的脸，从头顶发际完整显示到上胸与领口，五官、脸型、发际线、眉眼、鼻唇、肤色、痣与疤痕必须完整锁定。
第 2 格为正面全身，第 3 格为 90° 侧面全身，第 4 格为背面全身；三格全身必须从头顶到鞋底完整入画，不裁切头部、手、衣摆和鞋，脚底水平对齐、整体占高一致、头身比例一致。
三格全身只交代服装、体型和轮廓，面部必须弱化：不出现清晰五官、不出现第二张可辨认的脸，不做马赛克或像素化遮挡，只保留自然的低细节面部。
四格中的脸型、发型、肤色、体型、服装结构、颜色、材质和配饰位置完全一致，禁止换装、年龄变化、身份漂移或多出人物。
画面底部允许一条细横带，只放抽象声纹波形或频谱图形，不出现音色标签、角色名、数字或任何可读文字。
使用均匀柔和的正面光，并允许极轻的轮廓分离；不产生彩色环境光。画面内不出现分格编号、箭头、尺寸线、图注、水印。`,
  characterThreeView: `单张短剧角色三视图设定板，固定为 16:9 横向画布。
同一名角色、同一时刻、同一套服装与配饰；三格等高横向排列，从左到右依次为全身正视图、全身 90° 正侧视图、全身后视图。
三格共用一整块完全均匀的中性浅灰纯色背景（约 #D8D8D8），背景干净连续，不出现分栏底色差、边框、分割线或贴片感。
三个全身视图必须从头顶到鞋底完整显示，鞋、手和衣摆不得裁切；脚底水平对齐、整体占高一致、头身比例一致。
三格的脸、发型、肤色、体型、服装结构、颜色、材质和配饰位置完全一致，禁止换装、年龄变化、身份漂移或多出人物。
面部只用于确认身份，不放大、不另加特写、不出现第二张可辨认的脸。
使用均匀柔和的正面光，并允许极轻的轮廓分离；不产生彩色环境光。画面内不出现分隔线、边框、箭头、尺寸线、图注、角色名或任何可读文字。`,
  characterHeadshot: `单张短剧角色定妆照，固定为 16:9 横向画布。
单人正面半身，人物位于画面中央，从头顶发际完整显示到上胸与领口，面部占据画面主要面积，五官、脸型、发际线、眉眼、鼻唇、肤色、痣与疤痕清晰可辨。
只出现这一名角色，不出现第二个人、手部特写、道具或环境叙事元素；背景为均匀的中性浅灰纯色（约 #D8D8D8）。
服装领口、肩线和固定配饰必须完整可见，发型不得遮挡脸型判断。
使用均匀柔和的正面光，允许极轻的轮廓分离；不产生彩色环境光。画面内不出现文字、标签、边框、箭头、尺寸线、水印。`,
  prop: `单张道具四视图设定板，固定为 1:1 方形画布。
同一件道具、同一尺寸关系、同一当前状态；使用统一的中性浅灰纯色背景（约 #D8D8D8），全图无手、无人物、无环境、无桌面、无地平线、无渐变。
采用 2 × 2 四个等大区域：左上为完整正视图；右上为 90° 侧视图；左下为完整后视图；右下为顶部俯视图。
四个视图均居中、完整、不裁切，保持一致缩放比例和同一透视标准；正、侧、后视图交代轮廓和厚度，俯视图交代功能结构、开口、接口或握持区域。
同一件道具的轮廓、比例、主次材质、颜色、接缝、扣件、活动件、磨损与损伤位置必须一致，不添加剧情人物或无关配件。
使用柔和均匀的物体光，允许极浅的接触阴影以稳定落地感，但不形成场景。画面内不出现分隔线、边框、尺寸标注或版式标签；道具本体原本印有的文字、编号、刻度与标签必须保留，不新增、不改写。`,
};

const REFERENCE_DUTY = {
  character: `将已连接的参考图作为同一角色的身份与造型锚点，只参考脸型、五官比例、肤色、发际、发长发色、体态、服装结构、颜色和配饰位置。
不要把参考图原本的单人站姿、半身裁切、镜头角度或背景照搬进四视图；允许重新安排为全身正视图、侧视图、后视图和脸部特写。
四个视图必须表现为同一名角色、同一套服装、同一时刻的造型，不得换脸、换装、改变年龄或增减长期识别配饰。`,
  characterFourPanel: `将已连接的参考图作为同一角色的身份与造型锚点，只参考脸型、五官比例、肤色、发际、发长发色、体态、服装结构、颜色和配饰位置。
不要把参考图原本的站姿、半身裁切、镜头角度或背景照搬进四格资产板；需要重新安排为面部特写、正面全身、侧面全身和背面全身。
脸只在第 1 格出现一次并保持清晰；三格全身必须弱化面部，不复制参考图的清晰五官到全身格。
四格必须表现为同一名角色、同一套服装、同一时刻的造型，不得换脸、换装、改变年龄或增减长期识别配饰。`,
  characterThreeView: `将已连接的参考图作为同一角色的身份与造型锚点，只参考脸型、五官比例、肤色、发际、发长发色、体态、服装结构、颜色和配饰位置。
不要把参考图原本的站姿、半身裁切、镜头角度或背景照搬进三视图；需要重新安排为全身正视图、侧面全身和背面全身。
三格必须表现为同一名角色、同一套服装、同一时刻的造型，不得换脸、换装、改变年龄或增减长期识别配饰。`,
  characterHeadshot: `将已连接的参考图作为同一角色的身份与造型锚点，只参考脸型、五官比例、肤色、发际、发长发色、体态、服装结构和配饰位置。
不要把参考图原本的姿势、全身构图或环境背景照搬进定妆照；需要重新安排为单人正面半身。
只出现这一名角色，服装领口与固定配饰保持完整，不得换脸、换装、改变年龄。`,
  prop: `将已连接的参考图作为同一件道具的形制锚点，只参考整体轮廓、主要比例、主次材质、结构功能、固定颜色、长期磨损和当前状态。
道具表面的印刷内容（证件文字、卡面编号、包装标签、刻度、铭文）属于道具外观本身，必须按参考图逐字保留，不要把印刷内容当成排版噪点删除。
只排除不属于道具本体的排版元素：展示用说明文字、尺寸标注、水印和分栏边框。
允许重新安排为道具四视图，不复制参考图原有的拍摄角度、桌面、手部、人物或环境背景。
四个视图必须保持同一件道具、同一尺寸关系、同一开合状态和同一损伤位置，不得重新设计形状、材质或文字内容。`,
  sceneGrid: `将已连接的参考图作为世界观、空间地理、材质、光色和画风的参考锚点，可以据此推导多个不同空间或同一地点的不同区域。
不要强行保留参考图原来的单一构图；每个宫格可以改变机位、景别和场景内容，但必须属于同一短剧世界且保持建筑结构、时代、主要色调和光线逻辑一致。`,
  scene: `以已连接的第 1 张原图作为唯一画面底图，执行图像到图像的视觉风格转绘，不是重新设计画面。
完整保留原图的主体种类与数量、姿态、朝向、位置、相互遮挡、物体比例、画面边界、景别、视角、透视和构图关系；不得新增、删除或替换主体。
只改变媒介、笔触、材质、色彩、光线表现和细节组织方式；保持可以一眼认出原图内容。`,
};

REFERENCE_DUTY.poster = REFERENCE_DUTY.scene;

const REFERENCE_NEGATIVE =
  "主体被替换、主体消失、主体数量变化、姿态改变、位置漂移、构图改变、视角改变、透视改变、重新设计画面、裁切、新增无关主体";

/** 黑白水墨：参考图职责与负面词各追加一条硬约束。 */
const INK_ID = "black-white-ink";
const INK_REFERENCE =
  "严格黑白灰：除极浅的纸色微暖灰外，不保留原图的红、橙、黄、绿、蓝、紫或青色调；花朵、果实和背景也不能以彩色点染。";
const INK_NEGATIVE =
  "彩色花朵、红色果实、赭石、朱砂、高饱和色彩、彩色照片、数码渐变色";

const DEFAULT_REQUIREMENT = {
  poster: "单张短剧主视觉海报，中心主体明确，标题区域干净；除非补充要求中明确给出文案，否则不生成可读文字。",
  scene: "单张短剧场景风格样片，一名成年角色位于可信的故事空间中，人物、环境、道具和光线关系清楚，中景电影构图。",
};

/** 固定版式内部的“事实”补充块标题，按插件原文。 */
const FACT_LABEL = {
  character: "角色与造型事实",
  characterMaster: "角色与造型事实",
  prop: "道具形制与状态事实",
  propMaster: "道具形制与状态事实",
  sceneGrid: "场景顺序与内容",
};

const DELIVERY = {
  character:
    "输出一张 16:9 角色四视图设定板，四视图数量、排列和统一身份完整可核对，纯色背景干净，无文字、标签、边框、水印和裁切。",
  prop: "输出一张 1:1 道具四视图设定板，四视图数量、排列、比例和材质状态完整可核对，纯色背景干净，无版式标签、边框、水印和裁切；道具本体印刷内容保留。",
  characterMaster:
    "输出一张角色主视觉定样图，单人、身份清晰、服装与配饰完整可核对，中性背景干净，无文字、标签、边框、水印和裁切。",
  propMaster:
    "输出一张道具主视觉定样图，单件道具形制、材质与状态清晰可核对，中性背景干净，无版式标签、边框、水印和裁切；道具本体印刷内容保留。",
};

const DELIVERY_SCENE_PLAIN =
  "单张完整画面，主体明确，构图完整，风格统一，细节清晰，无拼贴、分屏、联系表、水印、边框和无关文字。";
const DELIVERY_SCENE_TRANSFER =
  "输出一张完整图片，保持原图画幅和构图，不拼接、不分屏、不加边框、文字、签名、印章或水印。";

function gridLayout(grid) {
  const count = grid.cols * grid.rows;
  return `单张短剧多场景宫格图，整体画幅 ${grid.ratio}，严格采用横向 ${grid.cols} 列 × 纵向 ${grid.rows} 行，共 ${count} 个等大宫格。
按照从左到右、从上到下的顺序组织 ${count} 个相互不同且完整可读的短剧空景，每个宫格拥有独立构图、机位和景别，不重复同一构图。
所有宫格必须是无人空景，这是优先于全部风格描述和场景描述的绝对硬约束：不得出现人物、人脸、人体局部、背影、剪影、人群、动物拟人角色或人物倒影；即使其他文字提到人物、动作或情绪，也全部忽略。只通过建筑、空间、家具、道具、痕迹、天气、灯光和氛围交代剧情信息。
所有宫格必须属于同一短剧世界，统一时代、建筑语言、材质、主色、光线逻辑和视觉风格。
宫格之间使用均匀、细窄的纯色留白分隔，内容严格限制在各自格内，不跨格、不串格、不切碎主体。
画面内不出现场号、数字、标题、图注、箭头、水印、界面文字或任何可读文字。`;
}

function layoutBlock(type, grid, extra) {
  const base = type === "sceneGrid" ? gridLayout(grid) : LAYOUT[type];
  if (!base) return "";
  if (type === "sceneGrid" && !extra) {
    const count = grid.cols * grid.rows;
    return `${base}\n【场景顺序与内容】自动生成 ${count} 个相互不同、能够组成同一短剧世界观的可信场景。`;
  }
  return extra ? `${base}\n【${FACT_LABEL[type]}】${extra}` : base;
}

/**
 * 按插件规则合成正向提示词。
 * type: scene | character | prop | sceneGrid | poster
 * options.reference: 是否已连接参考图（决定是否写入参考图职责与转绘交付）
 * options.grid: 场景多宫格预设 2x2 | 3x2 | 3x3
 * options.sample: 缺省补充要求时是否使用插件的样片默认值（桥接生成时传 false）
 */
export function composePositive(entry, type = "scene", extra = "", options = {}) {
  const grid = GRID_PRESETS[options.grid] || GRID_PRESETS["2x2"];
  const lines = [];
  if (type === "characterMaster" || type === "propMaster") {
    lines.push(
      `角色/道具设计画风参考：${entry.name}。只把风格落实在造型、材质、色彩与光的完成方式上。`,
    );
    for (const field of [entry.promptCore, entry.lighting, entry.palette, entry.texture]) {
      const kept =
        type === "propMaster" ? stripPersonSentences(field) : String(field || "").trim();
      if (kept) lines.push(kept);
    }
  } else if (type === "character") {
    lines.push(
      `角色设计画风参考：${entry.name}。只将风格落实在角色服饰、妆发、材质、线条或笔触的完成方式上。`,
    );
    if (entry.palette) {
      lines.push(`角色服饰、妆发与材质可使用该风格的色彩倾向：${entry.palette}`);
    }
    lines.push(
      "只将视觉风格作用于角色本身；不要根据风格名称添加城市、街道、霓虹、建筑、门窗、家具、灯具、室内外环境或任何叙事背景。",
    );
  } else if (type === "prop" || type === "sceneGrid") {
    // 风格名本身含人物词时（如“古偶”），改用中性说法，避免把人物带进空景/道具。
    const styleName = PERSON_WORDS.test(entry.name) ? "该分类的环境视觉体系" : entry.name;
    lines.push(
      `画面风格参考：${styleName}。只把该风格用于环境建模或绘制、材质、光线和色彩；以下描述只涉及环境、物件、材质、光线和色彩。`,
    );
    for (const field of [entry.promptCore, entry.camera, entry.lighting, entry.palette, entry.texture]) {
      const kept = stripPersonSentences(field);
      if (kept) lines.push(kept);
    }
  } else {
    for (const field of [
      entry.promptCore,
      entry.camera,
      entry.lighting,
      entry.palette,
      entry.texture,
      entry.character,
      entry.motion,
    ]) {
      if (field) lines.push(field);
    }
  }

  const blocks = [`【短剧视觉风格：${entry.name}】`, lines.join("\n"), `【生成类型】${TYPE_LABEL[type]}`];
  if (options.reference && REFERENCE_DUTY[type]) {
    const ink = entry.id === INK_ID && (type === "scene" || type === "poster") ? INK_REFERENCE : "";
    const duty = [REFERENCE_DUTY[type], ink]
      .filter(Boolean)
      .join("\n");
    blocks.push(`【参考图职责】\n${duty}`);
  }
  const layout = layoutBlock(type, grid, extra);
  if (layout) {
    blocks.push(`【固定版式】\n${layout}`);
  } else {
    const requirement =
      extra || (options.sample === false ? "" : DEFAULT_REQUIREMENT[type] || "");
    if (requirement) blocks.push(`【画面要求】${requirement}`);
  }

  const delivery =
    type === "sceneGrid"
      ? `输出一张完整的 ${grid.cols} × ${grid.rows} 多场景宫格图，宫格数量准确、边界清楚、每格场景完整，无文字、编号、水印和拼接错误。`
      : type === "scene" || type === "poster"
        ? options.reference
          ? DELIVERY_SCENE_TRANSFER
          : DELIVERY_SCENE_PLAIN
        : DELIVERY[type];
  if (delivery) blocks.push(`【交付要求】${delivery}`);
  return blocks.filter(Boolean).join("\n\n");
}

export function composeNegative(entry, type = "scene", options = {}) {
  const parts = [
    entry.negative,
    options.reference ? REFERENCE_NEGATIVE : "",
    TYPE_NEGATIVE[type],
    entry.id === INK_ID ? INK_NEGATIVE : "",
    COMMON_NEGATIVE,
  ].filter(Boolean);
  return [
    ...new Set(
      parts
        .join("、")
        .split(/[、，；]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].join("、");
}

export { TYPE_LABEL };
