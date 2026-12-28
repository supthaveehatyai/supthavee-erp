/**
 * Gemini REST client (Node + Edge-safe fetch).
 * Daily quota skips to the next flash model instead of retrying the same id.
 */

import {
  isGeminiDailyQuotaError,
  isGeminiNotFoundError,
  isGeminiQuotaError,
  isRetiredOcrModel,
  OCR_MODEL_CASCADE,
  OCR_QUOTA_EXHAUSTED_MESSAGE,
  type OcrModelOutcomeKind,
} from "@/lib/ai/ocr-quota";

export type GeminiModelOption = {
  id: string;
  displayName: string;
};

export type GeminiGenerateResult = {
  text: string;
  modelUsed: string;
  fellBack: boolean;
  notice: string | null;
};

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

type GoogleModelRow = {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
};

const MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";

/** Shared pool: quota / 404 / 503 on one id moves to the next without failing the user. */
export const GEMINI_FALLBACK_POOL = [
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
] as const;

export const GEMINI_API_KEY_MISSING_MESSAGE =
  "ไม่พบ GEMINI_API_KEY ทั้งบน Vercel (Environment Variables) และ Supabase Secrets";

/** Unique keys longer than 20 characters, explicit key first. */
export function resolveGeminiApiKeys(explicitKey?: string | null): string[] {
  const fromList = (process.env.GEMINI_API_KEYS ?? "").split(/[\s,]+/);
  const candidates = [
    explicitKey ?? "",
    ...fromList,
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_BACKUP,
    process.env.GOOGLE_GEMINI_API_KEY,
    process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.NEXT_PUBLIC_GEMINI_API_KEY,
  ];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const raw of candidates) {
    const key = (raw ?? "").trim();
    if (key.length <= 20 || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/** Server-side key. Checks Vercel / Next env names, including a public alias. */
export function resolveGeminiApiKey(): string {
  return resolveGeminiApiKeys()[0] ?? "";
}

/** jsonb / quoted / `models/` prefix → bare model id. */
export function cleanGeminiModelId(raw: unknown): string {
  if (raw == null) return "";
  const rawVal = typeof raw === "string" ? raw : JSON.stringify(raw);
  return String(rawVal)
    .replace(/^"|"$/g, "")
    .replace(/^models\//, "")
    .trim();
}

function versionScore(modelId: string): number {
  const match = modelId.match(/(\d+(?:\.\d+)+)/);
  if (!match) return 0;
  return match[1]
    .split(".")
    .reduce((total, part) => total * 1000 + (Number(part) || 0), 0);
}

function stabilityScore(modelId: string): number {
  let score = 0;
  if (modelId.includes("flash") && !modelId.includes("flash-lite")) score += 50;
  if (modelId.includes("flash-lite")) score += 10;
  if (modelId.includes("-exp") || modelId.includes("preview")) score -= 20;
  if (modelId.endsWith("-latest")) score += 5;
  return score;
}

/** Flash-family ids, newest version first. */
export function rankFlashModelIds(models: GeminiModelOption[]): string[] {
  const flash = models.filter(
    (model) =>
      model.id.includes("gemini") && model.id.includes("flash"),
  );
  const pool = flash.length > 0 ? flash : models;
  return [...pool]
    .sort((a, b) => {
      const versionDelta = versionScore(b.id) - versionScore(a.id);
      if (versionDelta !== 0) return versionDelta;
      return stabilityScore(b.id) - stabilityScore(a.id);
    })
    .map((model) => model.id);
}

export function orderGeminiModels(
  models: GeminiModelOption[],
): GeminiModelOption[] {
  const ranked = rankFlashModelIds(models);
  const byId = new Map(models.map((model) => [model.id, model]));
  const ordered: GeminiModelOption[] = [];
  for (const id of ranked) {
    const model = byId.get(id);
    if (model) ordered.push(model);
  }
  const seen = new Set(ordered.map((model) => model.id));
  const rest = models
    .filter((model) => !seen.has(model.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  return [...ordered, ...rest];
}

async function readGoogleError(
  response: Response,
): Promise<{ status: number; message: string }> {
  let message = response.statusText || "Gemini request failed";
  try {
    const body = (await response.json()) as {
      error?: { message?: string };
    };
    if (body?.error?.message) message = body.error.message;
  } catch {
    // non-JSON error page
  }
  return { status: response.status, message };
}

export async function listGeminiGenerateModels(
  apiKey: string,
): Promise<GeminiModelOption[]> {
  const collected: GeminiModelOption[] = [];
  let pageToken = "";

  for (let page = 0; page < 5; page += 1) {
    const url = new URL(MODELS_URL);
    url.searchParams.set("key", apiKey);
    url.searchParams.set("pageSize", "100");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const response = await fetch(url);
    if (!response.ok) {
      const error = await readGoogleError(response);
      throw new Error(
        `ดึงรายชื่อโมเดลจาก Google ไม่สำเร็จ (${error.status}): ${error.message}`,
      );
    }

    const body = (await response.json()) as {
      models?: GoogleModelRow[];
      nextPageToken?: string;
    };

    for (const row of body.models ?? []) {
      const methods = row.supportedGenerationMethods ?? [];
      const id = cleanGeminiModelId(row.name ?? "");
      if (!id.includes("gemini")) continue;
      if (!methods.includes("generateContent")) continue;
      collected.push({
        id,
        displayName: row.displayName?.trim() || id,
      });
    }

    pageToken = body.nextPageToken ?? "";
    if (!pageToken) break;
  }

  return orderGeminiModels(collected);
}

const LIVE_CATALOG_TTL_MS = 15 * 60 * 1000;
const VISION_RESERVE_IDS = ["gemma-3-27b-it", "gemma-3-12b-it"] as const;
const NON_OCR_MODEL = /tts|image|audio|embedding|veo|live|robotics|computer-use|aqa|thinking-exp/i;

type LiveOcrCatalog = {
  geminiModels: string[];
  visionReserveModels: string[];
  allIds: Set<string>;
  fetchedOk: boolean;
};

const liveCatalogCache = new Map<string, LiveOcrCatalog & { expiresAt: number }>();

export async function discoverLiveOcrModels(apiKey: string): Promise<LiveOcrCatalog> {
  const cached = liveCatalogCache.get(apiKey);
  if (cached && cached.expiresAt > Date.now()) return cached;
  try {
    const url = new URL(MODELS_URL);
    url.searchParams.set("key", apiKey);
    url.searchParams.set("pageSize", "100");
    const response = await fetch(url);
    if (!response.ok) {
      const error = await readGoogleError(response);
      throw new Error(error.message);
    }
    const body = (await response.json()) as { models?: GoogleModelRow[] };
    const generateIds: string[] = [];
    for (const row of body.models ?? []) {
      if (!(row.supportedGenerationMethods ?? []).includes("generateContent")) continue;
      const id = cleanGeminiModelId(row.name ?? "");
      if (id) generateIds.push(id);
    }
    const allIds = new Set(generateIds);
    const geminiModels = orderGeminiModels(
      generateIds
        .filter((id) => id.startsWith("gemini-") && !isRetiredOcrModel(id) && !NON_OCR_MODEL.test(id))
        .map((id) => ({ id, displayName: id })),
    ).map((model) => model.id);
    const catalog: LiveOcrCatalog & { expiresAt: number } = {
      geminiModels,
      visionReserveModels: VISION_RESERVE_IDS.filter((id) => allIds.has(id)),
      allIds,
      fetchedOk: true,
      expiresAt: Date.now() + LIVE_CATALOG_TTL_MS,
    };
    liveCatalogCache.set(apiKey, catalog);
    return catalog;
  } catch (error) {
    console.warn("[gemini] live model catalog unavailable", error instanceof Error ? error.message : error);
    return {
      geminiModels: [...OCR_MODEL_CASCADE],
      visionReserveModels: [],
      allIds: new Set<string>(OCR_MODEL_CASCADE),
      fetchedOk: false,
    };
  }
}

type CooldownKind = "DEAD_404" | "RPM_TEMP" | "RPD_DAILY";

const COOLDOWN_MS: Record<CooldownKind, number> = {
  DEAD_404: 6 * 60 * 60 * 1000,
  RPD_DAILY: 30 * 60 * 1000,
  RPM_TEMP: 45 * 1000,
};

let processStickyModel = "";
const cooldownMap = new Map<string, { until: number; kind: CooldownKind }>();

function activeCooldown(model: string): { until: number; kind: CooldownKind } | null {
  const row = cooldownMap.get(model);
  if (!row) return null;
  if (row.until <= Date.now()) {
    cooldownMap.delete(model);
    return null;
  }
  return row;
}

function markCooldown(model: string, kind: CooldownKind): void {
  cooldownMap.set(model, { until: Date.now() + COOLDOWN_MS[kind], kind });
}

function jsonModeRejected(status: number | undefined, message: string): boolean {
  return status === 400 && /responsemimetype|response_mime_type|json mode|thinking/i.test(message);
}

async function postGenerate(
  apiKey: string,
  modelName: string,
  parts: GeminiPart[],
  generationConfig: Record<string, unknown>,
  timeoutMs: number,
): Promise<string> {
  const url = `${MODELS_URL}/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: parts.map((part) =>
              "text" in part
                ? { text: part.text }
                : {
                    inline_data: {
                      mime_type: part.inlineData.mimeType,
                      data: part.inlineData.data,
                    },
                  },
            ),
          },
        ],
        generationConfig,
      }),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw Object.assign(new Error(`Gemini timeout ${modelName}`), { status: 504 });
    }
    throw error;
  }

  if (response.ok) {
    const body = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const text = (body.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!text) {
      throw Object.assign(new Error("Gemini returned empty response"), { status: 502 });
    }
    return text;
  }

  const error = await readGoogleError(response);
  const status = isGeminiQuotaError(error.status, error.message) ? 429 : error.status;
  throw Object.assign(new Error(error.message), { status });
}

function generationConfigFor(modelName: string, useFastOcr: boolean, plain: boolean): Record<string, unknown> {
  if (plain || /^gemma-/i.test(modelName)) return { temperature: 0.1 };
  const generationConfig: Record<string, unknown> = {
    temperature: 0.1,
  };
  if (useFastOcr && /^gemini-/i.test(modelName)) {
    generationConfig.responseMimeType = "application/json";
  } else if (!useFastOcr) {
    generationConfig.responseMimeType = "application/json";
  }
  if (useFastOcr && /^gemini-2\.5-flash/i.test(modelName)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  return generationConfig;
}

async function generateWithModel(
  apiKey: string,
  modelName: string,
  parts: GeminiPart[],
  options?: { fastOcr?: boolean; timeoutMs?: number },
): Promise<string> {
  const useFastOcr = options?.fastOcr !== false;
  const timeoutMs = options?.timeoutMs ?? 28_000;
  try {
    return await postGenerate(
      apiKey,
      modelName,
      parts,
      generationConfigFor(modelName, useFastOcr, false),
      timeoutMs,
    );
  } catch (error) {
    const status = errorStatus(error);
    const message = error instanceof Error ? error.message : "";
    if (/^gemma-/i.test(modelName) || !jsonModeRejected(status, message)) throw error;
    return postGenerate(apiKey, modelName, parts, { temperature: 0.1 }, timeoutMs);
  }
}

function errorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

export class GeminiQuotaExhaustedError extends Error {
  constructor() {
    super(OCR_QUOTA_EXHAUSTED_MESSAGE);
    this.name = "GeminiQuotaExhaustedError";
  }
}

function dedupeModels(ids: string[]): string[] {
  const seen = new Set<string>();
  const models: string[] = [];
  for (const raw of ids) {
    const id = cleanGeminiModelId(raw);
    if (!id || seen.has(id) || isRetiredOcrModel(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return models;
}

function rotateTo(models: string[], anchor: string): string[] {
  const idx = models.indexOf(anchor);
  if (idx <= 0) return models;
  return [...models.slice(idx), ...models.slice(0, idx)];
}

function partsAllowVisionReserve(parts: GeminiPart[]): boolean {
  return parts.every(
    (part) => "text" in part || ("inlineData" in part && part.inlineData.mimeType.startsWith("image/")),
  );
}

type ModelOutcome = { model: string; exhausted: boolean; outcome: OcrModelOutcomeKind };

/**
 * Sticky circular ring. The last model that succeeded is tried first.
 * A full daily quota or a missing id moves to the next live model.
 */
export async function generateWithGeminiFallback(options: {
  apiKey: string;
  apiKeys?: string[] | null;
  preferredModel?: string | null;
  stickyModel?: string | null;
  parts: GeminiPart[];
  modelCascade?: string[] | null;
  skipModels?: string[] | null;
  deadModels?: string[] | null;
  isManualOverride?: boolean;
  fastOcr?: boolean;
  timeoutMs?: number;
  onModelOutcome?: (outcome: ModelOutcome) => Promise<void>;
}): Promise<GeminiGenerateResult> {
  const keys = [
    ...new Set(
      [...resolveGeminiApiKeys(options.apiKey), ...(options.apiKeys ?? [])]
        .map((key) => key.trim())
        .filter((key) => key.length > 20),
    ),
  ];
  if (keys.length === 0) throw new Error(GEMINI_API_KEY_MISSING_MESSAGE);

  const anchor = cleanGeminiModelId(
    options.isManualOverride
      ? options.preferredModel
      : options.stickyModel || processStickyModel || options.preferredModel,
  );
  const dead = new Set((options.deadModels ?? []).map((model) => cleanGeminiModelId(model)).filter(Boolean));
  const skipped = new Set((options.skipModels ?? []).map((model) => cleanGeminiModelId(model)).filter(Boolean));
  let sawQuotaError = false;
  let lastError: unknown = null;
  let attempted = 0;
  const cascadeStartedAt = Date.now();
  const cascadeBudgetMs = 95_000;

  function remainingCascadeMs(): number {
    return cascadeBudgetMs - (Date.now() - cascadeStartedAt);
  }

  function assertCascadeBudget(): void {
    if (remainingCascadeMs() < 3_000) {
      throw new Error(
        "AI ใช้เวลาอ่านบิลนานเกินกำหนดงบเวลารวมของระบบ กรุณากด Parse with AI อีกครั้ง หรือแยกสแกนทีละหน้า",
      );
    }
  }

  async function report(outcome: ModelOutcome): Promise<void> {
    try {
      await options.onModelOutcome?.(outcome);
    } catch (error) {
      console.warn("[gemini] quota write failed", error instanceof Error ? error.message : error);
    }
  }

  async function tryModel(apiKey: string, modelName: string, startModel: string): Promise<GeminiGenerateResult | null> {
    attempted += 1;
    assertCascadeBudget();
    const timeoutMs = Math.min(options.timeoutMs ?? 28_000, Math.max(3_000, remainingCascadeMs()));
    try {
      const text = await generateWithModel(apiKey, modelName, options.parts, {
        fastOcr: options.fastOcr,
        timeoutMs,
      });
      processStickyModel = modelName;
      cooldownMap.delete(modelName);
      await report({ model: modelName, exhausted: false, outcome: "SUCCESS" });
      const fellBack = Boolean(startModel) && modelName !== startModel;
      console.log(`[gemini] using ${modelName}`);
      return {
        text,
        modelUsed: modelName,
        fellBack,
        notice: fellBack ? `โมเดลก่อนหน้าใช้ไม่ได้ ระบบใช้ ${modelName} แทน` : null,
      };
    } catch (error) {
      lastError = error;
      const status = errorStatus(error);
      const message = error instanceof Error ? error.message : "";
      console.warn(`[gemini] ${modelName} failed (${status ?? "unknown"}) — next model`);
      if (isGeminiNotFoundError(status, message)) {
        markCooldown(modelName, "DEAD_404");
        await report({ model: modelName, exhausted: false, outcome: "NOT_FOUND_404" });
        return null;
      }
      if (isGeminiDailyQuotaError(status, message)) {
        markCooldown(modelName, "RPD_DAILY");
        sawQuotaError = true;
        await report({ model: modelName, exhausted: true, outcome: "RPD_EXHAUSTED" });
        return null;
      }
      if (status === 429 || status === 503 || status === 504 || isGeminiQuotaError(status, message)) {
        markCooldown(modelName, "RPM_TEMP");
        if (status === 429 || isGeminiQuotaError(status, message)) sawQuotaError = true;
        await report({ model: modelName, exhausted: false, outcome: "TRANSIENT_ERROR" });
        return null;
      }
      await report({ model: modelName, exhausted: false, outcome: "TRANSIENT_ERROR" });
      return null;
    }
  }

  for (const apiKey of keys) {
    const live = await discoverLiveOcrModels(apiKey);
    let ring = dedupeModels([
      ...(options.modelCascade ?? []),
      ...GEMINI_FALLBACK_POOL,
      ...live.geminiModels,
    ]).filter((model) => !dead.has(model));
    if (live.fetchedOk) ring = ring.filter((model) => live.allIds.has(model));
    ring = rotateTo(ring, anchor);
    if (options.isManualOverride && anchor && !ring.includes(anchor) && live.fetchedOk && live.allIds.has(anchor) && !isRetiredOcrModel(anchor)) {
      ring = [anchor, ...ring];
    }
    if (partsAllowVisionReserve(options.parts)) {
      for (const model of live.visionReserveModels) {
        if (!dead.has(model) && !isRetiredOcrModel(model) && !ring.includes(model)) ring.push(model);
      }
      if (anchor && live.visionReserveModels.includes(anchor)) ring = rotateTo(ring, anchor);
    }
    const startModel = ring[0] ?? "";
    const pass1 = ring.filter((model) => !skipped.has(model) && !activeCooldown(model));
    for (const modelName of pass1) {
      const generated = await tryModel(apiKey, modelName, startModel);
      if (generated) return generated;
    }
    const pass2 = ring.filter((model) => {
      if (!skipped.has(model)) return false;
      const cool = activeCooldown(model);
      return !cool || (cool.kind !== "DEAD_404" && cool.kind !== "RPD_DAILY");
    });
    for (const modelName of pass2) {
      const generated = await tryModel(apiKey, modelName, startModel);
      if (generated) return generated;
    }
  }

  if (sawQuotaError) throw new GeminiQuotaExhaustedError();
  const detail = lastError instanceof Error ? lastError.message : "ไม่ทราบสาเหตุ";
  throw new Error(attempted === 0 ? "ไม่พบโมเดล Gemini ที่ใช้งานได้" : `เรียก Gemini ไม่สำเร็จ: ${detail}`);
}

/**
 * One generateContent call per invoice. The sticky model is tried before the rest of the ring.
 */
export async function generateGeminiContent(options: {
  apiKey: string;
  apiKeys?: string[] | null;
  preferredModel: string;
  stickyModel?: string | null;
  parts: GeminiPart[];
  modelCascade?: string[] | null;
  skipModels?: string[] | null;
  deadModels?: string[] | null;
  isManualOverride?: boolean;
  fastOcr?: boolean;
  timeoutMs?: number;
  onModelOutcome?: (outcome: ModelOutcome) => Promise<void>;
}): Promise<GeminiGenerateResult> {
  return generateWithGeminiFallback(options);
}
