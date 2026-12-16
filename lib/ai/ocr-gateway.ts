import "server-only";

import {
  cleanGeminiModelId,
  generateWithGeminiFallback,
  resolveGeminiApiKeys,
  type GeminiGenerateResult,
} from "@/lib/ai/gemini-client";
import {
  cleanOcrModelId,
  isRetiredOcrModel,
  modelsAtQuota,
  parseModelCascadeOrder,
  readActiveOcrModel,
  readDeadOcrModels,
  readStoredCascadeOrder,
  recordOcrQuota,
} from "@/lib/ai/ocr-quota";
import { createClient } from "@/lib/supabase/server-admin";

type OcrPart = { text: string } | { inlineData: { mimeType: string; data: string } };

type OcrSnapshot = {
  quota: unknown;
  configuredModel: string;
  fallbackModels: string[] | null;
  extraKeys: string[];
  at: number;
};

const SNAPSHOT_TTL_MS = 10_000;
let snapshotCache: OcrSnapshot | null = null;

function configuredModel(value: unknown): string {
  const id = cleanGeminiModelId(value);
  return id && !isRetiredOcrModel(id) ? id : "";
}

function fallbackModelsFrom(row: Record<string, unknown> | null): string[] | null {
  const stored = parseModelCascadeOrder(row?.ocr_fallback_models);
  if (stored && stored.length > 0) return stored;
  const ids = [row?.ocr_primary_model, row?.ocr_fallback_model]
    .map((item) => cleanOcrModelId(String(item ?? "")))
    .filter((id) => id && !isRetiredOcrModel(id));
  return ids.length > 0 ? [...new Set(ids)] : null;
}

function extraKeysFrom(row: Record<string, unknown> | null): string[] {
  if (!row) return [];
  const keys: string[] = [];
  for (const [name, value] of Object.entries(row)) {
    if (!/gemini|google_api|generative/i.test(name)) continue;
    if (typeof value === "string" && value.trim().length > 20) keys.push(value.trim());
  }
  return [...new Set(keys)];
}

async function loadOcrSnapshot(): Promise<OcrSnapshot> {
  if (snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache;
  const admin = createClient();
  const quota = await recordOcrQuota(admin as unknown as Parameters<typeof recordOcrQuota>[0], null, false);
  const [{ data: paramRow }, { data: settings }] = await Promise.all([
    admin.from("system_parameters").select("param_value").eq("param_key", "GEMINI_MODEL_VERSION").maybeSingle(),
    admin.from("system_settings").select("*").eq("id", 1).maybeSingle(),
  ]);
  const row = settings && typeof settings === "object" ? settings as Record<string, unknown> : null;
  snapshotCache = {
    quota,
    configuredModel: configuredModel(paramRow?.param_value),
    fallbackModels: fallbackModelsFrom(row),
    extraKeys: extraKeysFrom(row),
    at: Date.now(),
  };
  return snapshotCache;
}

function rememberQuota(quota: unknown, activeModel?: string): void {
  if (!snapshotCache) return;
  snapshotCache = {
    ...snapshotCache,
    quota: quota ?? snapshotCache.quota,
    configuredModel: activeModel || snapshotCache.configuredModel,
    at: Date.now(),
  };
}

export async function runUnifiedOcrGenerate(input: {
  parts: OcrPart[];
  preferredModel?: string | null;
  isManualOverride?: boolean;
  fastOcr?: boolean;
  timeoutMs?: number;
}): Promise<GeminiGenerateResult> {
  const admin = createClient();
  const snapshot = await loadOcrSnapshot();
  const stickyModel = readActiveOcrModel(snapshot.quota) || snapshot.configuredModel;
  const modelCascade = readStoredCascadeOrder(snapshot.quota) || snapshot.fallbackModels;
  const keys = [...new Set([...resolveGeminiApiKeys(), ...snapshot.extraKeys])].filter((key) => key.length > 20);

  return generateWithGeminiFallback({
    apiKey: keys[0] ?? "",
    apiKeys: keys.slice(1),
    parts: input.parts,
    stickyModel,
    preferredModel: input.preferredModel || stickyModel,
    isManualOverride: input.isManualOverride === true,
    modelCascade,
    skipModels: modelsAtQuota(snapshot.quota),
    deadModels: readDeadOcrModels(snapshot.quota),
    fastOcr: input.fastOcr ?? true,
    timeoutMs: input.timeoutMs,
    onModelOutcome: async (outcome) => {
      const saved = await recordOcrQuota(
        admin as unknown as Parameters<typeof recordOcrQuota>[0],
        outcome.model,
        outcome.exhausted,
        outcome.outcome,
      );
      rememberQuota(saved, outcome.outcome === "SUCCESS" ? outcome.model : undefined);
      if (outcome.outcome !== "SUCCESS") return;
      const { error } = await admin
        .from("system_parameters")
        .update({ param_value: outcome.model })
        .eq("param_key", "GEMINI_MODEL_VERSION");
      if (error) console.warn("[ocr-gateway] GEMINI_MODEL_VERSION", error.message);
    },
  });
}
