import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  clearPromptSpecCache,
  configuredPromptSpecModels,
  detectModelFamily,
  minimaxSignals,
  promptSpecProblems,
  promptSpecProblemsForConfig,
  promptSpecPolicyOf,
  readPromptSpecRegistry,
  resolvePromptSpec,
  validatePromptSpecRegistry,
} from "../lib/model-prompt-specs.mjs";
import {
  adaptFramePrompt,
  adaptShotPrompt,
  buildReferenceManifest,
  modelPromptProfile,
  promptAdapterContractOf,
} from "../lib/model-prompt-adapter.mjs";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "film-prompt-specs-"));
const registryFile = path.join(root, "model-prompt-specs.json");
const verifiedFile = path.join(root, "verified-only.json");
const project = path.join(root, "project");

const registry = {
  version: 1,
  updated_at: "2026-12-04",
  policy: "compatible",
  specs: {
    "p/verified-image": {
      id: "verified-image-v1",
      style: "frame-composition",
      media: "image",
      routes: ["frame"],
      language: "zh",
      max_chars: 120,
      section_order: ["subject", "references"],
      reference_labels: { image: "IMG" },
      negative_mode: "inline",
      instructions: ["单帧静帧"],
      basis: "official-doc",
      status: "verified",
      source: {
        type: "official-doc",
        url: "https://example.test/image-doc",
        checked_at: "2026-12-04",
      },
    },
    "p/provisional-video": {
      id: "prov-video-v1",
      style: "shot-timeline",
      media: "video",
      routes: ["fl2va", "ref2va"],
      route_styles: {
        ref2va: {
          style: "reference-slots",
          instructions: ["参考槽位逐项写职责"],
        },
      },
      language: "zh",
      negative_mode: "inline",
      instructions: ["按起始帧、连续动作、结束帧写"],
      basis: "capability-derived",
      status: "provisional",
      source: { type: "skill-default", checked_at: "2026-12-04" },
    },
    "p/deprecated-video": {
      id: "old-video-v1",
      style: "reference-slots",
      media: "video",
      routes: ["ref2va"],
      language: "zh",
      negative_mode: "inline",
      basis: "observed-sample",
      status: "deprecated",
      source: { type: "sample", checked_at: "2026-12-04" },
    },
    "p/separate-video": {
      id: "separate-negative-v1",
      style: "reference-slots",
      media: "video",
      routes: ["ref2va"],
      language: "zh",
      negative_mode: "separate",
      basis: "official-doc",
      status: "verified",
      source: {
        type: "official-doc",
        url: "https://example.test/negative-doc",
        checked_at: "2026-12-04",
      },
    },
    "p/ref-only-video": {
      id: "ref-only-v1",
      style: "reference-slots",
      media: "video",
      routes: ["ref2va"],
      language: "zh",
      negative_mode: "inline",
      basis: "capability-derived",
      status: "provisional",
      source: { type: "skill-default", checked_at: "2026-12-04" },
    },
    "p/minimax-video": {
      id: "minimax-h3-test-v1",
      style: "reference-slots",
      media: "video",
      routes: ["ref2va"],
      language: "mixed",
      negative_mode: "inline",
      basis: "capability-derived",
      status: "provisional",
      source: { type: "skill-default", checked_at: "2026-12-04" },
    },
    "p/minimax-h3-video": {
      id: "minimax-h3-renderer-test-v1",
      style: "reference-slots",
      media: "video",
      routes: ["ref2va"],
      route_styles: {
        ref2va: {
          style: "reference-slots",
          renderer: "minimax-h3-ref2va",
          max_chars: 7000,
        },
      },
      language: "mixed",
      max_chars: 7000,
      negative_mode: "inline",
      basis: "capability-derived",
      status: "provisional",
      source: { type: "skill-default", checked_at: "2026-12-04" },
    },
    "p/seedance-video": {
      id: "seedance-2-test-v1",
      style: "reference-slots",
      media: "video",
      routes: ["ref2va"],
      route_styles: {
        ref2va: {
          style: "reference-slots",
          renderer: "seedance2",
          max_chars: 2000,
          reference_limits: { image: 9 },
        },
      },
      language: "zh",
      negative_mode: "inline",
      basis: "capability-derived",
      status: "provisional",
      source: { type: "skill-default", checked_at: "2026-12-04" },
    },
  },
};

const verifiedOnly = {
  version: 2,
  updated_at: "2026-12-04",
  policy: "verified",
  specs: {
    "p/verified-image": registry.specs["p/verified-image"],
  },
};

try {
  fs.writeFileSync(registryFile, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  fs.writeFileSync(verifiedFile, `${JSON.stringify(verifiedOnly, null, 2)}\n`, "utf8");
  process.env.AI_FILM_PROMPT_SPECS = registryFile;
  clearPromptSpecCache();

  const loaded = readPromptSpecRegistry();
  assert.deepEqual(loaded.problems, []);
  assert.equal(loaded.registry.version, 1);

  const imageSpec = resolvePromptSpec(
    { spec: "p/verified-image" },
    { media: "image", route: "frame" },
  );
  assert.equal(imageSpec.source, "registry");
  assert.equal(imageSpec.entry.id, "verified-image-v1");

  const refSpec = resolvePromptSpec(
    { spec: "p/provisional-video" },
    { media: "video", route: "ref2va" },
  );
  assert.equal(refSpec.entry.style, "reference-slots");
  assert.deepEqual(refSpec.entry.instructions, ["参考槽位逐项写职责"]);

  const imageProfile = modelPromptProfile(
    { spec: "p/verified-image" },
    { media: "image", route: "frame" },
  );
  assert.equal(imageProfile.id, "verified-image-v1");
  assert.equal(imageProfile.spec_status, "verified");
  assert.equal(imageProfile.reference_labels.image, "IMG");
  assert.match(imageProfile.token, /^verified-image-v1@[0-9a-f]{16}$/);

  const declared = modelPromptProfile(
    {
      spec: "p/verified-image",
      prompt_profile: { id: "vendor-override-v1", style: "frame-composition" },
    },
    { media: "image", route: "frame" },
  );
  assert.equal(declared.id, "vendor-override-v1");
  assert.equal(declared.spec_source, "model-declared");

  const declaredRouteProfiles = {
    spec: "external/route-aware-model",
    prompt_profile: {
      id: "route-aware-v1",
      style: "shot-timeline",
      routes: ["fl2va", "ref2va"],
      renderer: "minimax-h3-fl2va",
      route_styles: {
        ref2va: {
          style: "reference-slots",
          renderer: "minimax-h3-ref2va",
          max_chars: 7000,
        },
      },
    },
  };
  const declaredFl2va = modelPromptProfile(declaredRouteProfiles, {
    media: "video",
    route: "fl2va",
  });
  const declaredRef2va = modelPromptProfile(declaredRouteProfiles, {
    media: "video",
    route: "ref2va",
  });
  assert.equal(declaredFl2va.renderer, "minimax-h3-fl2va");
  assert.equal(declaredFl2va.style, "shot-timeline");
  assert.equal(declaredRef2va.renderer, "minimax-h3-ref2va");
  assert.equal(declaredRef2va.style, "reference-slots");
  assert.equal(declaredRef2va.max_chars, 7000);

  const declaredFl2vaOnly = modelPromptProfile({
    spec: "external/fl2va-only-model",
    prompt_profile: {
      id: "fl2va-only-v1",
      routes: ["fl2va"],
      renderer: "minimax-h3-fl2va",
    },
  }, { media: "video", route: "ref2va" });
  assert.equal(declaredFl2vaOnly.route_supported, false);
  assert.equal(declaredFl2vaOnly.spec_source, "route-mismatch");
  const declaredRouteMismatch = promptSpecProblems(
    [{
      model: {
        spec: "external/fl2va-only-model",
        prompt_profile: {
          id: "fl2va-only-v1",
          routes: ["fl2va"],
          renderer: "minimax-h3-fl2va",
        },
      },
      media: "video",
      route: "ref2va",
      label: "FL2VA-only model",
    }],
    { policy: "compatible", registry: registry, registryResult: loaded },
  );
  assert.equal(declaredRouteMismatch.blocking[0]?.code, "prompt-spec-route-mismatch");

  const declaredRoutesInferred = resolvePromptSpec({
    spec: "external/ref2va-only-profile",
    prompt_profile: {
      id: "ref2va-only-profile-v1",
      route_styles: { ref2va: { style: "reference-slots" } },
    },
  }, { media: "video", route: "fl2va" });
  assert.equal(declaredRoutesInferred.source, "route-mismatch");
  assert.deepEqual(declaredRoutesInferred.entry.routes, ["ref2va"]);

  const stringDeclared = modelPromptProfile(
    {
      spec: "external/new-minimax",
      prompt_profile: "minimax-h3-ref2va",
    },
    { media: "video", route: "ref2va" },
  );
  assert.equal(stringDeclared.renderer, "minimax-h3-ref2va");
  assert.equal(stringDeclared.max_chars, 7000);
  assert.equal(stringDeclared.spec_source, "model-declared");

  const stringRegistryId = modelPromptProfile(
    {
      spec: "external/new-minimax",
      prompt_profile: "minimax-h3-renderer-test-v1",
    },
    { media: "video", route: "ref2va" },
  );
  assert.equal(stringRegistryId.renderer, "minimax-h3-ref2va");
  assert.equal(stringRegistryId.spec_source, "registry");

  const familyInherited = resolvePromptSpec(
    { spec: "external/MiniMax-H3.5", modelId: "MiniMax-H3.5" },
    { media: "video", route: "ref2va" },
  );
  assert.equal(familyInherited.source, "family-inferred");
  assert.equal(familyInherited.inherited_from, "p/minimax-h3-video");
  assert.equal(familyInherited.entry.renderer, "minimax-h3-ref2va");
  assert.equal(familyInherited.entry.status, "provisional");

  const unrelatedFamily = resolvePromptSpec(
    { spec: "external/SomeOtherModel", modelId: "SomeOtherModel" },
    { media: "video", route: "ref2va" },
  );
  assert.equal(unrelatedFamily.source, "missing", "不同品牌不能继承专用渲染器");

  const familyRouteGap = resolvePromptSpec(
    { spec: "external/MiniMax-H3.5", modelId: "MiniMax-H3.5" },
    { media: "video", route: "fl2va" },
  );
  assert.equal(
    familyRouteGap.source,
    "missing",
    "同品牌但当前线路没有可继承的专用结构时不能硬套",
  );

  const seedanceInherited = resolvePromptSpec(
    { spec: "external/Seedance 2.6", modelId: "Seedance 2.6" },
    { media: "video", route: "ref2va" },
  );
  assert.equal(seedanceInherited.source, "family-inferred");
  assert.equal(seedanceInherited.inherited_from, "p/seedance-video");
  assert.equal(seedanceInherited.entry.renderer, "seedance2");

  const seedanceRouteGap = resolvePromptSpec(
    { spec: "external/Seedance 2.6", modelId: "Seedance 2.6" },
    { media: "video", route: "fl2va" },
  );
  assert.equal(
    seedanceRouteGap.source,
    "missing",
    "Seedance 只有 ref2va 结构时不能把 ref2va 渲染器套到 fl2va",
  );

  const invalidDeclared = resolvePromptSpec(
    {
      spec: "external/unknown",
      prompt_profile: "external-video",
    },
    { media: "video", route: "ref2va" },
  );
  assert.equal(invalidDeclared.source, "invalid-model-declared");
  const invalidDeclaredProblems = promptSpecProblems(
    [{
      model: {
        spec: "external/unknown",
        prompt_profile: "external-video",
      },
      media: "video",
      route: "ref2va",
    }],
    { policy: "compatible", registry: registry, registryResult: loaded },
  );
  assert.equal(invalidDeclaredProblems.blocking[0]?.code, "prompt-spec-invalid-declared");

  const compatible = promptSpecProblems(
    [
      { model: { spec: "p/provisional-video" }, media: "video", route: "fl2va" },
      { model: { spec: "p/missing" }, media: "video", route: "fl2va" },
      { model: { spec: "p/deprecated-video" }, media: "video", route: "ref2va" },
    ],
    { policy: "compatible", registry: registry, registryResult: loaded },
  );
  assert.equal(compatible.blocking.length, 1, "只有 deprecated 在 compatible 下阻断");
  assert.ok(compatible.problems.some((item) => item.code === "prompt-spec-missing" && !item.blocking));
  assert.ok(
    compatible.problems.some(
      (item) => item.code === "prompt-spec-renderer-missing" && !item.blocking,
    ),
    "已登记线路但没有 renderer 时必须提示会走通用模板",
  );

  const dedicatedProvisional = promptSpecProblems(
    [{ model: { spec: "p/minimax-h3-video" }, media: "video", route: "ref2va" }],
    { policy: "compatible", registry: registry, registryResult: loaded },
  );
  assert.ok(
    dedicatedProvisional.problems.some(
      (item) => item.code === "prompt-spec-provisional" && !item.blocking,
    ),
    "有专用 renderer 的 provisional 规范仍按 provisional 提醒",
  );
  assert.equal(
    dedicatedProvisional.problems.some(
      (item) => item.code === "prompt-spec-renderer-missing",
    ),
    false,
  );

  const routeMismatch = promptSpecProblems(
    [{ model: { spec: "p/ref-only-video" }, media: "video", route: "fl2va" }],
    { policy: "compatible", registry: registry, registryResult: loaded },
  );
  assert.equal(routeMismatch.blocking.length, 1, "路线不匹配在 compatible 下也必须阻断");
  assert.equal(routeMismatch.blocking[0].code, "prompt-spec-route-mismatch");

  const confirmedFamily = detectModelFamily(
    { spec: "p/minimax-video", label: "任意显示名" },
    { registry: registry },
  );
  assert.equal(confirmedFamily.confidence, "confirmed", "精确规范命中优先于显示名");
  const candidateFamily = detectModelFamily(
    { providerId: "newProvider", modelId: "MiniMax-H3-2027" },
    { registry: registry },
  );
  assert.equal(candidateFamily.confidence, "candidate");
  assert.ok(candidateFamily.signals.some((item) => item.field === "modelId"));
  const h3Signal = minimaxSignals({ providerId: "p", modelId: "h3-video" });
  assert.ok(h3Signal.some((item) => item.marker === "h3" && item.strength === "weak"));
  const seedanceConfirmed = detectModelFamily(
    { spec: "p/seedance-video" },
    { registry: registry },
  );
  assert.equal(seedanceConfirmed.family, "seedance");
  assert.equal(seedanceConfirmed.confidence, "confirmed");
  const seedanceCandidate = detectModelFamily(
    { providerId: "newco", modelId: "seedance-3" },
    { registry: registry },
  );
  assert.equal(seedanceCandidate.family, "seedance");
  assert.equal(seedanceCandidate.confidence, "candidate");
  const wanCandidate = detectModelFamily(
    { providerId: "newco", modelId: "wan-3.5" },
    { registry: registry },
  );
  assert.equal(wanCandidate.family, "wan");
  assert.equal(wanCandidate.confidence, "candidate");
  assert.equal(
    detectModelFamily({ providerId: "p", modelId: "ordinary-video" }, { registry: registry }).confidence,
    "none",
  );

  const verified = promptSpecProblems(
    [
      { model: { spec: "p/provisional-video" }, media: "video", route: "fl2va" },
      { model: { spec: "p/missing" }, media: "video", route: "fl2va" },
    ],
    { policy: "verified", registry: registry, registryResult: loaded },
  );
  assert.equal(verified.blocking.length, 2);
  assert.ok(
    verified.blocking.some((item) => item.code === "prompt-spec-renderer-missing"),
    "verified 策略下缺少专用 renderer 必须阻断",
  );

  const manifest = buildReferenceManifest({ images: [] });
  assert.throws(
    () =>
      adaptFramePrompt({
        profile: modelPromptProfile(
          { spec: "p/verified-image" },
          { media: "image", route: "frame" },
        ),
        contentLines: ["长".repeat(200)],
        manifest,
      }),
    (error) => error.code === 2 && /max_chars/.test(error.message),
  );

  assert.throws(
    () =>
      adaptShotPrompt({
        profile: modelPromptProfile(
          { spec: "p/separate-video" },
          { media: "video", route: "ref2va" },
        ),
        shot: { shot_id: "S001" },
        manifest,
      }),
    (error) => error.code === 2 && /negative prompt/.test(error.message),
  );

  const contractBefore = promptAdapterContractOf({
    image: { spec: "p/verified-image" },
  });
  process.env.AI_FILM_PROMPT_SPECS = verifiedFile;
  clearPromptSpecCache();
  const contractAfter = promptAdapterContractOf({
    image: { spec: "p/verified-image" },
  });
  assert.notEqual(contractBefore.digest, contractAfter.digest, "规范版本变化必须改变渠道合同");

  const mixed = configuredPromptSpecModels({
    channels: {
      route: "A",
      image_model: "p/verified-image",
      video_model_fl2va: "p/provisional-video",
      video_model_ref2va: "p/provisional-video",
    },
    segment_link_mode: "mixed",
  });
  assert.deepEqual(
    mixed.map((item) => item.route),
    ["frame", "fl2va", "ref2va"],
  );

  const invalid = validatePromptSpecRegistry({
    version: 1,
    updated_at: "2026-12-04",
    specs: {
      "p/bad": {
        id: "bad-v1",
        style: "frame-composition",
        media: "image",
        routes: ["fl2va"],
        language: "zh",
        negative_mode: "inline",
        basis: "capability-derived",
        status: "verified",
        source: { type: "skill-default" },
      },
    },
  });
  assert.ok(invalid.some((item) => item.includes("图片规范只能覆盖 frame")));
  assert.ok(invalid.some((item) => item.includes("verified 不能以 capability-derived")));

  process.env.AI_FILM_PROMPT_SPECS = registryFile;
  clearPromptSpecCache();
  fs.mkdirSync(path.join(project, "00_producer"), { recursive: true });
  fs.writeFileSync(
    path.join(project, "00_producer/project.json"),
    `${JSON.stringify(
      {
        channels: {
          route: "A",
          image_model: "p/verified-image",
          video_model: "p/missing-video",
        },
        segment_link_mode: "tail-frame",
        prompt_spec_policy: "verified",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const config = JSON.parse(
    fs.readFileSync(path.join(project, "00_producer/project.json"), "utf8"),
  );
  assert.equal(promptSpecPolicyOf(config, { registry }), "verified");
  const projectCheck = promptSpecProblemsForConfig(config, {
    registryResult: readPromptSpecRegistry(),
  });
  assert.equal(projectCheck.blocking.length, 1);

  const strictRegistry = spawnSync(
    process.execPath,
    [path.join(scripts, "prompt_specs.mjs"), "--validate", "--strict"],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, AI_FILM_PROMPT_SPECS: registryFile },
    },
  );
  assert.equal(strictRegistry.status, 2, strictRegistry.stdout);

  const strictVerified = spawnSync(
    process.execPath,
    [path.join(scripts, "prompt_specs.mjs"), "--validate", "--strict"],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, AI_FILM_PROMPT_SPECS: verifiedFile },
    },
  );
  assert.equal(strictVerified.status, 0, strictVerified.stderr);

  const check = spawnSync(
    process.execPath,
    [path.join(scripts, "prompt_specs.mjs"), "--check", "--project", project],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, AI_FILM_PROMPT_SPECS: registryFile },
    },
  );
  assert.equal(check.status, 2, check.stdout);

  console.log("model-prompt-specs.test：精确匹配、策略闸门、长度/negative 校验与版本失效均通过");
} finally {
  delete process.env.AI_FILM_PROMPT_SPECS;
  clearPromptSpecCache();
  fs.rmSync(root, { recursive: true, force: true });
}
