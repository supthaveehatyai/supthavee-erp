/**
 * Same 7-model order as Smart Goods Receipt when
 * `system_parameters.model_cascade_order` is empty.
 * Live flash ids. Retired 1.5 and missing 3.7 ids are not called.
 */
export const OCR_MODEL_CASCADE = [
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
] as const;

export type OcrModelOutcomeKind = "SUCCESS" | "RPD_EXHAUSTED" | "NOT_FOUND_404" | "TRANSIENT_ERROR";

const RETIRED_OCR_MODELS = new Set<string>();

export const OCR_QUOTA_DAILY_LIMIT = 20;

export const OCR_QUOTA_RESET_NOTE = "รีเซ็ตโควตารายวัน 14:00 น.";

export const OCR_QUOTA_EXHAUSTED_MESSAGE =
  "โควตาฟรีรายวันครบกำหนดแล้ว (รีเซ็ตเวลา 14:00 น.) สามารถตรวจสอบโควตาหรือเปิด Billing ได้ที่ ai.dev/rate-limit";

export type OcrQuotaModelStatus = {
  model: string;
  label: string;
  used: number | null;
  limit: number | null;
  exhausted: boolean;
};

export type OcrQuotaStatus = {
  models: OcrQuotaModelStatus[];
  resetNote: string;
  error: string | null;
};

export function isGeminiQuotaError(
  status: number | undefined,
  message: string,
): boolean {
  if (status === 429) return true;
  return /quota|rate-limit|rate limit|resource_exhausted|free_tier_requests|โควตา/i.test(
    message,
  );
}

/** 429, retired model 404, or a short Gemini outage — move to the next id. */
export function isGeminiCascadeFallbackError(
  status: number | undefined,
  message: string,
): boolean {
  if (status === 429 || status === 404 || status === 503) return true;
  return /quota|rate-limit|rate limit|resource_exhausted|free_tier_requests|overloaded|no longer available|not found|service unavailable|โควตา/i.test(
    message,
  );
}

export function cleanOcrModelId(model: string): string {
  return model.replace(/^models\//, "").trim();
}

export function isRetiredOcrModel(model: string): boolean {
  const id = cleanOcrModelId(model).toLowerCase();
  return (
    /^gemini-1\./.test(id) ||
    /^gemini-2\.0-/.test(id) ||
    id === "gemini-pro-vision" ||
    /^gemini-3\.[5678]/.test(id) ||
    id.includes("nano-banana") ||
    id.includes("imagen") ||
    id.includes("veo") ||
    id.includes("4-neon") ||
    id.includes("4-carbon") ||
    id.includes("omni-")
  );
}

export function isGeminiNotFoundError(status: number | undefined, message: string): boolean {
  return status === 404 || /not found|is not supported for generatecontent|no longer available|does not exist/i.test(message);
}

export function isGeminiDailyQuotaError(status: number | undefined, message: string): boolean {
  if (!(status === 429 || isGeminiQuotaError(status, message))) return false;
  if (/per[_-\s]?day|rpd|daily|requestsperday|free_tier_requests|limit:\s*0\b/i.test(message)) return true;
  if (/per[_-\s]?minute|rpm|tpm|tokensperminute/i.test(message)) return false;
  return true;
}

export function parseModelCascadeOrder(value: unknown): string[] | null {
  let raw = value;
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(/^"|"$/g, "");
    if (!trimmed) return null;
    if (trimmed.startsWith("[")) {
      try {
        raw = JSON.parse(trimmed) as unknown;
      } catch {
        return null;
      }
    } else {
      raw = trimmed.split(",");
    }
  }
  if (!Array.isArray(raw)) return null;
  const ids = raw
    .map((item) => cleanOcrModelId(String(item ?? "")))
    .filter((id) => id && !RETIRED_OCR_MODELS.has(id) && !isRetiredOcrModel(id));
  return ids.length > 0 ? [...new Set(ids)] : null;
}

export function buildOcrModelCascade(
  preferredModel: string,
  configured?: string[] | null,
): string[] {
  const source = (configured && configured.length > 0
    ? configured
    : [...OCR_MODEL_CASCADE]
  )
    .map(cleanOcrModelId)
    .filter((id) => id && !RETIRED_OCR_MODELS.has(id) && !isRetiredOcrModel(id));
  const unique = [...new Set(source)];
  const base = unique.length > 0 ? unique : [...OCR_MODEL_CASCADE];
  const preferred = cleanOcrModelId(preferredModel);
  if (!preferred || RETIRED_OCR_MODELS.has(preferred) || isRetiredOcrModel(preferred) || !base.includes(preferred)) {
    return base;
  }
  return [preferred, ...base.filter((id) => id !== preferred)];
}

export function ocrModelLabel(model: string): string {
  const id = cleanOcrModelId(model);
  if (/^gemma-3-27b-it$/i.test(id)) return "Gemma-3-27B";
  if (/^gemini-flash-lite-latest$/i.test(id)) return "Flash-Lite-Latest";
  if (/^gemini-flash-latest$/i.test(id)) return "Flash-Latest";
  const preview = /-preview$/i.test(id);
  const lite = /gemini-(\d+(?:\.\d+)?)-flash-lite/i.exec(id);
  if (lite) return `${lite[1]}-Flash-Lite${preview ? "-Preview" : ""}`;
  const flash = /gemini-(\d+(?:\.\d+)?)-flash/i.exec(id);
  if (flash) return `${flash[1]}-Flash${preview ? "-Preview" : ""}`;
  const bare = id.replace(/^gemini-/i, "") || id;
  return preview && !/-preview$/i.test(bare) ? `${bare}-Preview` : bare;
}

export function formatOcrQuotaChip(model: OcrQuotaModelStatus): string {
  if (model.used == null || model.limit == null) {
    return `${model.label}: ไม่ทราบโควตา`;
  }
  const full = model.exhausted || model.used >= model.limit;
  return `${model.label}: ${model.used}/${model.limit} (${full ? "เต็ม" : "พร้อมใช้งาน"})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function unwrapQuota(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) return unwrapQuota(data[0]);
  if (!isRecord(data)) return null;
  if (isRecord(data.data) && ("models_usage" in data.data || "models_limits" in data.data)) {
    return data.data;
  }
  return data;
}

function readCountMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const counts: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    const model = cleanOcrModelId(key);
    const count = readNumber(raw);
    if (!model || count == null) continue;
    counts[model] = count;
  }
  return counts;
}

export function readOcrQuotaMaps(data: unknown): {
  usage: Record<string, number>;
  limits: Record<string, number>;
} {
  const root = unwrapQuota(data);
  return {
    usage: readCountMap(root?.models_usage),
    limits: readCountMap(root?.models_limits),
  };
}

type OcrQuotaRpc = {
  rpc: (
    fn: "record_and_get_ocr_quota",
    args: { p_model_used: string | null; p_is_exhausted: boolean; p_outcome?: string | null },
  ) => Promise<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

function isMissingOcrQuotaRpc(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "PGRST202" ||
    /record_and_get_ocr_quota|does not exist|could not find the function|schema cache/i.test(
      message,
    )
  );
}

function isUnknownOutcomeArg(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return error.code === "PGRST202" || /p_outcome|could not find the function|schema cache/i.test(message);
}

/** Shared daily counter used by Smart Goods Receipt and expense OCR. */
export async function recordOcrQuota(
  client: OcrQuotaRpc,
  model: string | null,
  exhausted: boolean,
  outcome?: OcrModelOutcomeKind,
): Promise<unknown> {
  const base = { p_model_used: model, p_is_exhausted: exhausted };
  const first = await client.rpc(
    "record_and_get_ocr_quota",
    outcome ? { ...base, p_outcome: outcome } : base,
  );
  const retry = first.error && outcome && isUnknownOutcomeArg(first.error)
    ? await client.rpc("record_and_get_ocr_quota", base)
    : first;
  if (retry.error && isMissingOcrQuotaRpc(retry.error)) {
    console.warn("[ocr-quota] record_and_get_ocr_quota is not deployed:", retry.error.message);
    return null;
  }
  if (retry.error) {
    console.warn("[ocr-quota]", retry.error.message);
    return null;
  }
  return retry.data;
}

export function readActiveOcrModel(data: unknown): string {
  const id = cleanOcrModelId(String(unwrapQuota(data)?.active_model ?? ""));
  if (!id || isRetiredOcrModel(id)) return "";
  return id;
}

function readModelList(data: unknown, key: "dead_models" | "exhausted_models"): string[] {
  const raw = unwrapQuota(data)?.[key];
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((item) => cleanOcrModelId(String(item ?? ""))).filter(Boolean))];
}

export function readDeadOcrModels(data: unknown): string[] {
  return readModelList(data, "dead_models");
}

export function readExhaustedOcrModels(data: unknown): string[] {
  return readModelList(data, "exhausted_models");
}

export function readStoredCascadeOrder(data: unknown): string[] | null {
  return parseModelCascadeOrder(unwrapQuota(data)?.model_cascade_order);
}

function fallbackQuotaLimit(model: string): number {
  return /flash-lite/i.test(model) ? 500 : OCR_QUOTA_DAILY_LIMIT;
}

/** Models whose stored usage is already at or above the stored limit. */
export function modelsAtQuota(data: unknown): string[] {
  const { usage, limits } = readOcrQuotaMaps(data);
  const fromUsage = Object.keys(usage).filter((model) => {
    const limit = limits[model];
    return limit != null && usage[model] >= limit;
  });
  return [...new Set([...readExhaustedOcrModels(data), ...readDeadOcrModels(data), ...fromUsage])];
}

function quotaRows(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isRecord);
  if (!isRecord(data)) return [];
  for (const key of ["models", "quotas", "rows", "data"]) {
    if (Array.isArray(data[key])) return data[key].filter(isRecord);
  }
  if (data.model || data.model_used || data.p_model_used) return [data];
  return [];
}

export function defaultOcrQuotaModels(): OcrQuotaModelStatus[] {
  return OCR_MODEL_CASCADE.map((model) => ({
    model,
    label: ocrModelLabel(model),
    used: null,
    limit: null,
    exhausted: false,
  }));
}

function visibleQuotaModel(model: string, dead: Set<string>): boolean {
  return Boolean(model) && !RETIRED_OCR_MODELS.has(model) && !dead.has(model) && !isRetiredOcrModel(model);
}

function quotaLabel(model: string, active: string): string {
  const label = ocrModelLabel(model);
  return model === active ? `★ ${label}` : label;
}

export function normalizeOcrQuotaPayload(data: unknown): OcrQuotaModelStatus[] {
  const dead = new Set(readDeadOcrModels(data));
  const exhaustedSet = new Set(readExhaustedOcrModels(data));
  const active = readActiveOcrModel(data);
  const { usage, limits } = readOcrQuotaMaps(data);
  if (Object.keys(usage).length > 0 || Object.keys(limits).length > 0) {
    const ids = [
      ...OCR_MODEL_CASCADE,
      ...Object.keys(usage),
      ...Object.keys(limits),
    ];
    const orderedIds = [...new Set(ids.map(cleanOcrModelId))].filter((model) => visibleQuotaModel(model, dead));
    return orderedIds.map((model) => {
      const limit = limits[model] ?? fallbackQuotaLimit(model);
      const used = model in usage ? usage[model] : 0;
      return {
        model,
        label: quotaLabel(model, active),
        used,
        limit,
        exhausted: exhaustedSet.has(model) || used >= limit,
      };
    });
  }

  const rows = quotaRows(data);
  if (rows.length === 0) return defaultOcrQuotaModels();

  const parsed = rows.flatMap((row) => {
    const model = cleanOcrModelId(String(
      row.model ?? row.model_used ?? row.p_model_used ?? "",
    ));
    if (!visibleQuotaModel(model, dead)) return [];
    const used = readNumber(row.used ?? row.used_today ?? row.request_count ?? row.scans);
    const limit = readNumber(row.limit ?? row.daily_limit ?? row.quota_limit) ?? OCR_QUOTA_DAILY_LIMIT;
    const exhaustedFlag = row.exhausted ?? row.is_exhausted ?? row.p_is_exhausted;
    const exhausted =
      exhaustedFlag === true ||
      exhaustedFlag === "true" ||
      (used != null && limit > 0 && used >= limit);
    return [
      {
        model,
        label: quotaLabel(model, active),
        used,
        limit,
        exhausted,
      },
    ];
  });

  if (parsed.length === 0) return defaultOcrQuotaModels();

  const byModel = new Map(parsed.map((row) => [row.model, row]));
  const ordered = OCR_MODEL_CASCADE.map(
    (model) =>
      byModel.get(model) ?? {
        model,
        label: ocrModelLabel(model),
        used: null,
        limit: OCR_QUOTA_DAILY_LIMIT,
        exhausted: false,
      },
  );
  for (const row of parsed) {
    if (!ordered.some((item) => item.model === row.model)) ordered.push(row);
  }
  return ordered;
}
