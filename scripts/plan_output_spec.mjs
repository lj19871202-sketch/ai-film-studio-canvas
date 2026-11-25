#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/ffmpeg.mjs";
import { ASPECT_RATIOS, RESOLUTIONS, dimensionsFor, normalizeAspect, normalizeResolution } from "./lib/output-spec.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.project) {
  console.log("用法：node scripts/plan_output_spec.mjs --project <项目> --ratio <比例> --ratio-only\n再执行：node scripts/plan_output_spec.mjs --project <项目> --ratio <比例> --resolution <720P|1080P|2K>\n先只选画幅比例；再单独选分辨率。只写规格，不生成媒体。");
  process.exit(args.project ? 0 : 1);
}
const project = path.resolve(String(args.project));
const file = path.join(project, "00_producer/project.json");
if (!fs.existsSync(file)) throw new Error("找不到 project.json，先运行 new_project.mjs。");
const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const aspect = normalizeAspect(args.ratio);
if (!aspect) throw new Error(`画幅比例无效；可选：${ASPECT_RATIOS.join(" / ")}`);
if (args["ratio-only"] && args.resolution !== undefined) throw new Error("--ratio-only 只选择比例；请下一步再单独传 --resolution。");
const resolution = args.resolution === undefined ? normalizeResolution(config.resolution) : normalizeResolution(args.resolution);
if (args.resolution !== undefined && !resolution) throw new Error(`分辨率无效；可选：${RESOLUTIONS.join(" / ")}`);
if (args["ratio-only"] || (args.ratio !== undefined && args.resolution === undefined && !config.resolution)) {
  const partial = {
    ...config,
    aspect,
    field_sources: { ...(config.field_sources || {}), ratio: "user", resolution: "pending" },
    brief_status: "pending",
    output_spec_status: "ratio-selected",
    updated_at: new Date().toISOString(),
  };
  delete partial.resolution;
  delete partial.width;
  delete partial.height;
  if (partial.channels) delete partial.channels.resolution;
  if (partial.production_profile) delete partial.production_profile.resolution;
  fs.writeFileSync(file, `${JSON.stringify(partial, null, 2)}\n`);
  console.log(`画幅已选：${aspect}。下一步请单独选择分辨率：node scripts/plan_output_spec.mjs --project "${project}" --ratio "${aspect}" --resolution <${RESOLUTIONS.join("|")}>`);
  process.exit(0);
}
const otherPending = Object.entries(config.field_sources || {})
  .some(([key, source]) => !["ratio", "resolution"].includes(key) && source === "pending") || config.episodes_source === "pending";
const next = {
  ...config,
  aspect,
  field_sources: { ...(config.field_sources || {}), ratio: "user", resolution: resolution ? "user" : "pending" },
  brief_status: resolution && !otherPending ? (config.brief_status === "assumed" ? "assumed" : "confirmed") : "pending",
  output_spec_status: resolution ? "confirmed" : "ratio-selected",
  updated_at: new Date().toISOString(),
};
if (resolution) Object.assign(next, dimensionsFor(aspect, resolution));
fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
for (const relative of ["04_storyboard/storyboard.json", "06_edit/timeline.json"]) {
  const target = path.join(project, relative);
  if (!resolution || !fs.existsSync(target)) continue;
  const value = JSON.parse(fs.readFileSync(target, "utf8").replace(/^\uFEFF/, ""));
  if (Array.isArray(value)) continue;
  fs.writeFileSync(target, `${JSON.stringify({ ...value, aspect, resolution, width: next.width, height: next.height }, null, 2)}\n`);
}
console.log(resolution
  ? `规格已确认：${aspect} / ${resolution} / ${next.width}x${next.height}`
  : `画幅已选：${aspect}。下一步请单独选择分辨率：node scripts/plan_output_spec.mjs --project "${project}" --ratio "${aspect}" --resolution <${RESOLUTIONS.join("|")}>`);
