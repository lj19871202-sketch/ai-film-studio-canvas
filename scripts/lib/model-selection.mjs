import { normalizeResolution } from "./output-spec.mjs";

function modelSpec(model) {
  return `${model.providerId}/${model.modelId}`;
}

/**
 * provider 是实际计费通道，不是显示名称。一旦用户写了 provider，就只允许
 * 精确命中；绝不能因为 modelId 唯一就替他换到另一家供应商。
 */
export function resolveDeclaredModel(list, spec) {
  const raw = String(spec || "").trim();
  if (!raw) return { model: null, error: "模型不能为空" };
  const slash = raw.indexOf("/");
  if (slash >= 0) {
    const providerId = raw.slice(0, slash);
    const modelId = raw.slice(slash + 1);
    const model = (list || []).find(
      (item) => item.providerId === providerId && item.modelId === modelId,
    );
    if (model) return { model, error: null };
    const sameModel = (list || []).filter((item) => item.modelId === modelId);
    return {
      model: null,
      error:
        sameModel.length > 0
          ? `provider "${providerId}" 与模型 "${modelId}" 的真实通道不匹配；当前声明为 ${sameModel.map(modelSpec).join("、")}，不会自动换供应商。`
          : `"${raw}" 不在当前模型清单中，请重新预检并选择完整的 provider/modelId。`,
    };
  }

  const matches = (list || []).filter((item) => item.modelId === raw);
  if (matches.length === 1) return { model: matches[0], error: null };
  if (matches.length > 1) {
    return {
      model: null,
      error: `模型 "${raw}" 在多个通道下同名：${matches.map(modelSpec).join("、")}；必须写完整 provider/modelId。`,
    };
  }
  return { model: null, error: `模型 "${raw}" 不在当前清单中，请重新预检。` };
}

/** 档位来自模型真实声明，未声明就不能用别的档冒充。 */
export function resolutionSelection(model, requested) {
  const wanted = String(requested || "").trim();
  const wantedTier = normalizeResolution(wanted);
  const available = [
    ...new Set(
      (model?.durationResolutionMap || []).flatMap((entry) =>
        (entry.resolution || []).filter(Boolean),
      ),
    ),
  ];
  const resolution =
    available.find((value) => value.toLowerCase() === wanted.toLowerCase()) ||
    (wantedTier
      ? available.find((value) => normalizeResolution(value) === wantedTier)
      : null) ||
    null;
  return {
    resolution,
    error:
      wanted && available.length > 0 && !resolution
        ? `模型 ${modelSpec(model)} 不支持分辨率 ${wanted}；真实档位为 ${available.join("、")}。`
        : null,
  };
}
