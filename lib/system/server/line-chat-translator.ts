import "server-only";

import { resolveGeminiApiKeys } from "@/lib/ai/gemini-client";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { loadLineOaAccountUid, replyLineMessages } from "@/lib/line/line-oa";
import { createClient } from "@/lib/supabase/server-admin";
import type { SystemLineOutcome } from "@/lib/system/server/line-slip-to-draft";

const SKIPPED: SystemLineOutcome = { status: "SKIPPED", error: null };
const DEADLINE_MS = 4200;
const MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"] as const;
const POSITIVE_TTL_MS = 15_000;
const NEGATIVE_TTL_MS = 30_000;
const GLOSSARY_TTL_MS = 5 * 60 * 1000;
const SETTINGS_TTL_MS = 5 * 60 * 1000;
const CONTEXT_TTL_MS = 20 * 60 * 1000;
const MODEL_COOLDOWN_MS = 60_000;

type GroupTranslateRouting = {
  channel_code: string;
  group_id: string;
  group_label: string;
  allow_chat_translate: boolean;
  auto_translate_enabled: boolean;
  translate_brand_scope: string;
  translate_context_note: string | null;
  translate_toggled_by_name: string | null;
};

type GlossaryTerm = {
  brand_scope: string;
  term_zh: string;
  term_th: string;
  always: boolean;
};

type TranslateJson = {
  shouldReply?: boolean;
  targetLang?: string;
  translated?: string;
};

const groupRoutingCache = new Map<string, { data: GroupTranslateRouting | null; expiresAt: number }>();
const processedEventCache = new Set<string>();
const rollingRoomContext = new Map<string, Array<{ at: number; text: string }>>();
const modelCooldownUntil = new Map<string, number>();
let glossaryCache: { data: GlossaryTerm[]; expiresAt: number } | null = null;
let settingsKeyCache: { keys: string[]; expiresAt: number } | null = null;
let stickyModel: string = MODELS[0];

function rowsOf(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

function cacheKey(channelCode: string, targetChatId: string): string {
  return `${channelCode}::${targetChatId}`;
}

function rememberEvent(id: string | null | undefined): void {
  const key = String(id ?? "").trim();
  if (!key) return;
  processedEventCache.add(key);
  if (processedEventCache.size > 500) {
    const first = processedEventCache.values().next().value;
    if (first) processedEventCache.delete(first);
  }
}

function seenEvent(id: string | null | undefined): boolean {
  const key = String(id ?? "").trim();
  return Boolean(key && processedEventCache.has(key));
}

export function invalidateGroupRoutingCache(channelCode: string, targetChatId: string): void {
  groupRoutingCache.delete(cacheKey(channelCode, targetChatId));
}

function asRouting(row: Record<string, unknown> | null, channelCode: string, groupId: string): GroupTranslateRouting | null {
  if (!row) return null;
  return {
    channel_code: String(row.channel_code ?? channelCode),
    group_id: String(row.group_id ?? groupId),
    group_label: String(row.group_label ?? ""),
    allow_chat_translate: row.allow_chat_translate === true,
    auto_translate_enabled: row.auto_translate_enabled === true,
    translate_brand_scope: String(row.translate_brand_scope ?? "ALL") || "ALL",
    translate_context_note: row.translate_context_note == null ? null : String(row.translate_context_note),
    translate_toggled_by_name: row.translate_toggled_by_name == null ? null : String(row.translate_toggled_by_name),
  };
}

async function loadRoutingLive(channelCode: string, chatId: string): Promise<GroupTranslateRouting | null> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_group_routings")
    .select("channel_code, group_id, group_label, allow_chat_translate, auto_translate_enabled, translate_brand_scope, translate_context_note, translate_toggled_by_name")
    .eq("channel_code", channelCode)
    .eq("group_id", chatId)
    .maybeSingle();
  return asRouting((loaded.data ?? null) as Record<string, unknown> | null, channelCode, chatId);
}

async function loadRoutingCached(channelCode: string, chatId: string): Promise<GroupTranslateRouting | null> {
  const key = cacheKey(channelCode, chatId);
  const hit = groupRoutingCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.data;
  const data = await loadRoutingLive(channelCode, chatId).catch(() => null);
  const ttl = data?.allow_chat_translate ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
  groupRoutingCache.set(key, { data, expiresAt: Date.now() + ttl });
  return data;
}

async function writeAudit(input: {
  workspaceKey: string;
  actionType: string;
  actorUserId: string | null;
  actorName: string;
  targetName: string;
  details: Record<string, unknown>;
}): Promise<void> {
  try {
    await schemaAdmin().schema("holding").from("iam_hr_audit_logs").insert({
      workspace_key: input.workspaceKey,
      action_type: input.actionType,
      actor_user_id: input.actorUserId,
      actor_name: input.actorName,
      target_user_id: null,
      target_name: input.targetName,
      details_json: input.details,
    });
  } catch {
    /* audit must not break webhook */
  }
}

async function replyTranslate(
  token: string,
  replyToken: string,
  text: string,
  quoteToken: string | null | undefined,
  retryWithoutQuote: boolean,
): Promise<SystemLineOutcome> {
  const body = text.slice(0, 4800);
  const quoted = quoteToken?.trim()
    ? [{ type: "text", text: body, quoteToken: quoteToken.trim() }]
    : [{ type: "text", text: body }];
  const sent = await replyLineMessages(token, replyToken, quoted);
  if (sent.ok) return { status: "REPLIED_OK", error: null };
  const quoteFailed = /quote/i.test(`${sent.error ?? ""} ${sent.errorMessage ?? ""} ${sent.errorDetails ?? ""}`);
  if (retryWithoutQuote && quoteToken && quoteFailed) {
    const retry = await replyLineMessages(token, replyToken, [{ type: "text", text: body }]);
    return retry.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: retry.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
  }
  if (!retryWithoutQuote && quoteFailed) return SKIPPED;
  return { status: "FAILED", error: sent.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
}

async function grantsAllow(userId: string): Promise<boolean> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("user_workspace_grants")
    .select("user_id, is_active")
    .eq("user_id", userId)
    .limit(20);
  const rows = rowsOf(loaded.data);
  if (rows.length === 0) return true;
  return rows.some((row) => row.is_active !== false);
}

async function employeeActive(employeeId: string): Promise<{ nickname?: string; full_name_th?: string } | null> {
  const loaded = await schemaAdmin()
    .schema("fnb")
    .from("employees")
    .select("id, nickname, full_name_th, employment_status, is_active")
    .eq("id", employeeId)
    .limit(1);
  const row = rowsOf(loaded.data)[0];
  if (!row || row.is_active === false || String(row.employment_status ?? "") !== "ACTIVE") return null;
  return { nickname: row.nickname ? String(row.nickname) : undefined, full_name_th: row.full_name_th ? String(row.full_name_th) : undefined };
}

export async function resolveRegisteredLineOperator(channelCode: string, lineUserId: string | null): Promise<{ authorized: boolean; operatorName: string | null; actorUserId: string | null }> {
  if (!lineUserId) return { authorized: false, operatorName: null, actorUserId: null };
  const bindings = await schemaAdmin()
    .schema("holding")
    .from("line_operator_bindings")
    .select("channel_code, line_user_id, operator_name, user_id, can_toggle_translate, is_active")
    .eq("line_user_id", lineUserId)
    .eq("is_active", true)
    .eq("can_toggle_translate", true)
    .limit(10);
  const binding = rowsOf(bindings.data).find((row) => {
    const code = String(row.channel_code ?? "");
    return code === channelCode || code === "ALL";
  });
  if (binding) {
    const actorUserId = binding.user_id ? String(binding.user_id) : null;
    if (!actorUserId || (await grantsAllow(actorUserId))) {
      return { authorized: true, operatorName: String(binding.operator_name || "พนักงาน"), actorUserId };
    }
  }
  const owner = (await loadLineOaAccountUid()).trim();
  if (owner && owner === lineUserId) return { authorized: true, operatorName: "ผู้บริหารระบบ", actorUserId: null };
  const liff = await schemaAdmin()
    .schema("holding")
    .from("liff_user_registrations")
    .select("line_user_id, display_name, staff_nickname, approval_status, is_active")
    .eq("line_user_id", lineUserId)
    .limit(10);
  const approved = rowsOf(liff.data).find((row) => row.is_active !== false && String(row.approval_status ?? "") === "APPROVED");
  if (approved) {
    return {
      authorized: true,
      operatorName: String(approved.staff_nickname || approved.display_name || "พนักงาน"),
      actorUserId: null,
    };
  }
  const staff = await schemaAdmin()
    .schema("fnb")
    .from("employees")
    .select("line_user_id, nickname, full_name_th, employment_status, is_active")
    .eq("line_user_id", lineUserId)
    .limit(5);
  const employee = rowsOf(staff.data).find((row) => row.is_active !== false && String(row.employment_status ?? "") === "ACTIVE");
  if (employee) {
    return { authorized: true, operatorName: String(employee.nickname || employee.full_name_th || "พนักงาน"), actorUserId: null };
  }
  const known = await schemaAdmin()
    .schema("fnb")
    .from("oa_known_users")
    .select("line_user_id, linked_employee_id")
    .eq("line_user_id", lineUserId)
    .limit(5);
  const knownId = rowsOf(known.data).map((row) => (row.linked_employee_id ? String(row.linked_employee_id) : "")).find(Boolean);
  if (knownId) {
    const emp = await employeeActive(knownId);
    if (emp) return { authorized: true, operatorName: String(emp.nickname || emp.full_name_th || "พนักงาน"), actorUserId: null };
  }
  const wfm = await schemaAdmin()
    .schema("fnb")
    .from("wfm_line_known_targets")
    .select("target_id, target_type, linked_employee_id")
    .eq("target_id", lineUserId)
    .eq("target_type", "user")
    .limit(5);
  const wfmId = rowsOf(wfm.data).map((row) => (row.linked_employee_id ? String(row.linked_employee_id) : "")).find(Boolean);
  if (wfmId) {
    const emp = await employeeActive(wfmId);
    if (emp) return { authorized: true, operatorName: String(emp.nickname || emp.full_name_th || "พนักงาน"), actorUserId: null };
  }
  return { authorized: false, operatorName: null, actorUserId: null };
}

export function isTranslateLineCommand(verb: string): boolean {
  return /^(แปล|translate|tr)$/i.test(verb.trim());
}

async function loadGlossary(): Promise<GlossaryTerm[]> {
  if (glossaryCache && glossaryCache.expiresAt > Date.now()) return glossaryCache.data;
  const terms: GlossaryTerm[] = [];
  const gloss = await schemaAdmin()
    .schema("holding")
    .from("translation_glossaries")
    .select("brand_scope, term_zh, term_th, category_code, is_always_injected, is_active")
    .eq("is_active", true)
    .limit(500);
  for (const row of rowsOf(gloss.data)) {
    terms.push({
      brand_scope: String(row.brand_scope ?? "ALL") || "ALL",
      term_zh: String(row.term_zh ?? ""),
      term_th: String(row.term_th ?? ""),
      always: row.is_always_injected === true,
    });
  }
  for (let from = 0; from < 8000; from += 1000) {
    const page = await schemaAdmin()
      .schema("fnb")
      .from("items")
      .select("short_code, brand_scope, name_th, name_cn, is_active, archived_at")
      .eq("is_active", true)
      .range(from, from + 999);
    const rows = rowsOf(page.data);
    for (const row of rows) {
      if (row.archived_at || !row.name_cn) continue;
      terms.push({
        brand_scope: String(row.brand_scope ?? "ALL") || "ALL",
        term_zh: String(row.name_cn ?? ""),
        term_th: String(row.name_th ?? ""),
        always: false,
      });
    }
    if (rows.length < 1000) break;
  }
  glossaryCache = { data: terms, expiresAt: Date.now() + GLOSSARY_TTL_MS };
  return terms;
}

function pickGlossary(terms: GlossaryTerm[], brandScope: string, source: string): GlossaryTerm[] {
  const scope = brandScope || "ALL";
  const picked: GlossaryTerm[] = [];
  for (const term of terms) {
    if (term.brand_scope !== "ALL" && term.brand_scope !== scope) continue;
    const hit = term.always || (term.term_th && source.includes(term.term_th)) || (term.term_zh && source.includes(term.term_zh));
    if (!hit) continue;
    picked.push(term);
    if (picked.length >= 30) break;
  }
  return picked;
}

async function loadSettingsKeys(): Promise<string[]> {
  if (settingsKeyCache && settingsKeyCache.expiresAt > Date.now()) return settingsKeyCache.keys;
  const keys: string[] = [];
  try {
    const loaded = await createClient().from("system_settings").select("*").eq("id", 1).maybeSingle();
    const row = (loaded.data ?? null) as Record<string, unknown> | null;
    if (row) {
      for (const [name, value] of Object.entries(row)) {
        if (!/gemini|google_api|generative/i.test(name)) continue;
        const text = typeof value === "string" ? value.trim() : "";
        if (text.length > 20) keys.push(text);
      }
    }
  } catch {
    /* read-only fallback */
  }
  settingsKeyCache = { keys, expiresAt: Date.now() + SETTINGS_TTL_MS };
  return keys;
}

async function resolveTranslateKeys(): Promise<string[]> {
  const keys: string[] = [];
  const dedicated = process.env.GEMINI_TRANSLATE_API_KEY?.trim() ?? "";
  if (dedicated.length > 20) keys.push(dedicated);
  for (const key of resolveGeminiApiKeys()) {
    if (!keys.includes(key)) keys.push(key);
  }
  for (const key of await loadSettingsKeys()) {
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

function extractJson(text: string): TranslateJson | null {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed) as TranslateJson;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as TranslateJson;
    } catch {
      return null;
    }
  }
}

async function callGemini(model: string, apiKey: string, prompt: string, deadline: number, plain: boolean): Promise<{ status: number; text: string }> {
  const left = remainingMs(deadline);
  if (left < 200) return { status: 0, text: "" };
  const generationConfig = plain
    ? { temperature: 0.1, maxOutputTokens: 512 }
    : {
        temperature: 0.1,
        maxOutputTokens: 512,
        responseMimeType: "application/json",
        ...(/^gemini-2\.5-flash/i.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      };
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig,
      }),
      signal: AbortSignal.timeout(left),
    },
  );
  const raw = await response.text();
  if (!response.ok) return { status: response.status, text: raw.slice(0, 400) };
  try {
    const body = JSON.parse(raw) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") ?? "";
    return { status: 200, text };
  } catch {
    return { status: 200, text: raw };
  }
}

function roomContext(chatId: string): string {
  const now = Date.now();
  const rows = (rollingRoomContext.get(chatId) ?? []).filter((row) => now - row.at <= CONTEXT_TTL_MS).slice(-4);
  rollingRoomContext.set(chatId, rows);
  return rows.map((row) => row.text).join("\n");
}

function pushRoomContext(chatId: string, text: string): void {
  const now = Date.now();
  const rows = (rollingRoomContext.get(chatId) ?? []).filter((row) => now - row.at <= CONTEXT_TTL_MS);
  rows.push({ at: now, text: text.slice(0, 160) });
  rollingRoomContext.set(chatId, rows.slice(-4));
}

async function translateText(input: {
  text: string;
  brandScope: string;
  contextNote: string | null;
  chatId: string | null;
}): Promise<{ ok: true; shouldReply: boolean; targetLang: "th" | "zh-CN"; translated: string } | { ok: false }> {
  const deadline = Date.now() + DEADLINE_MS;
  const thCount = (input.text.match(/[\u0E00-\u0E7F]/g) ?? []).length;
  const zhCount = (input.text.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) ?? []).length;
  const targetLang: "th" | "zh-CN" = zhCount > thCount ? "th" : "zh-CN";
  const bilingual = thCount >= 8 && zhCount >= 5;
  const glossary = pickGlossary(await loadGlossary().catch(() => []), input.brandScope, input.text);
  const glossaryLines = glossary.map((term) => `${term.term_zh} = ${term.term_th}`).join("\n");
  const context = input.chatId ? roomContext(input.chatId) : "";
  const prompt = [
    "You are a business chat translator for Thai and Simplified Chinese (zh-CN).",
    `Translate into ${targetLang}.`,
    "Return JSON only: {\"shouldReply\":true|false,\"targetLang\":\"th\"|\"zh-CN\",\"translated\":\"...\"}",
    "Translate the business meaning tightly and naturally. No preface, no extra explanation, no opinion.",
    "Keep every @mention, proper name, brand, number, amount, time, and date exactly as in the source.",
    "Correct homophone pinyin typos from business context, e.g. 达人的诗情 in influencer work chat means 达人的事情.",
    bilingual ? "If the message is already bilingual with the same meaning in Thai and Chinese, return {\"shouldReply\":false,\"targetLang\":\"th\",\"translated\":\"\"}." : "",
    input.contextNote ? `Room note: ${input.contextNote}` : "",
    glossaryLines ? `Glossary:\n${glossaryLines}` : "",
    context ? `Recent room context for typo correction only:\n${context}` : "",
    `Source:\n${input.text}`,
  ].filter(Boolean).join("\n");
  const keys = await resolveTranslateKeys();
  if (keys.length === 0) {
    console.warn("[line-chat-translator] missing Gemini key");
    return { ok: false };
  }
  const order = [stickyModel, ...MODELS.filter((model) => model !== stickyModel)];
  for (const model of order) {
    if ((modelCooldownUntil.get(model) ?? 0) > Date.now()) continue;
    for (const apiKey of keys) {
      if (remainingMs(deadline) < 200) {
        console.warn("[line-chat-translator] deadline exceeded");
        return { ok: false };
      }
      try {
        let result = await callGemini(model, apiKey, prompt, deadline, false);
        if (result.status === 400) result = await callGemini(model, apiKey, prompt, deadline, true);
        if (result.status === 429 || result.status === 404 || result.status === 503) {
          modelCooldownUntil.set(model, Date.now() + MODEL_COOLDOWN_MS);
          break;
        }
        if (result.status !== 200) continue;
        const parsed = extractJson(result.text);
        if (!parsed) continue;
        stickyModel = model;
        const translated = String(parsed.translated ?? "").trim();
        const lang = parsed.targetLang === "zh-CN" || parsed.targetLang === "th" ? parsed.targetLang : targetLang;
        return { ok: true, shouldReply: parsed.shouldReply !== false && Boolean(translated), targetLang: lang, translated };
      } catch (error) {
        console.warn("[line-chat-translator]", error instanceof Error ? error.message : "translate failed");
      }
    }
  }
  console.warn("[line-chat-translator] all models failed or quota exhausted");
  return { ok: false };
}

function stripForDetect(text: string, mentionees?: Array<{ index?: number; length?: number; isSelf?: boolean }> | null): string {
  let clean = text;
  const spans = [...(mentionees ?? [])]
    .filter((item) => Number.isFinite(item.index) && Number.isFinite(item.length))
    .sort((left, right) => Number(right.index) - Number(left.index));
  for (const span of spans) {
    const start = Number(span.index);
    const length = Number(span.length);
    if (start < 0 || length <= 0 || start >= clean.length) continue;
    clean = `${clean.slice(0, start)}${clean.slice(start + length)}`;
  }
  return clean
    .replace(/@\S+/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\d[\d:./,\-]*\d|\d+/g, " ")
    .replace(/[฿$¥€£%,.:;!?()[\]{}'"“”‘’…·•\-_/\\|+=*#~`<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sensitive(text: string): boolean {
  return /\b\d{13}\b/.test(text) || /\bOTP\b/i.test(text) || /รหัสผ่าน|password/i.test(text);
}

export async function handleLineTranslateCommand(input: {
  channelCode: string;
  token: string;
  replyToken: string;
  verb: string;
  rest: string;
  userId: string | null;
  groupId: string | null;
  roomId?: string | null;
  workspaceKey: string;
  quoteToken?: string | null;
}): Promise<SystemLineOutcome> {
  try {
    const chatId = input.groupId?.trim() || input.roomId?.trim() || null;
    const arg = input.rest.trim();
    if (!chatId) {
      const operator = await resolveRegisteredLineOperator(input.channelCode, input.userId);
      if (!operator.authorized) return SKIPPED;
      if (/^(เปิด|on|enable|start|ปิด|off|disable|stop|pause)$/i.test(arg)) {
        return replyTranslate(input.token, input.replyToken, "คำสั่ง #แปล เปิด/ปิด ใช้สำหรับห้องแชทกลุ่มเท่านั้น", input.quoteToken, true);
      }
      if (!arg || /^(สถานะ|status)$/i.test(arg)) {
        return replyTranslate(input.token, input.replyToken, "แชทส่วนตัวใช้ #แปล <ข้อความ> เพื่อแปลเฉพาะประโยคได้", input.quoteToken, true);
      }
      const translated = await translateText({ text: arg, brandScope: "ALL", contextNote: null, chatId: null });
      if (!translated.ok || !translated.shouldReply) {
        return replyTranslate(input.token, input.replyToken, "แปลข้อความไม่สำเร็จในขณะนี้ กรุณาลองใหม่ภายหลัง", input.quoteToken, true);
      }
      const flag = translated.targetLang === "th" ? "🇹🇭" : "🇨🇳";
      return replyTranslate(input.token, input.replyToken, `${flag} ${translated.translated}`, input.quoteToken, true);
    }

    const routing = await loadRoutingLive(input.channelCode, chatId);
    const enable = /^(เปิด|on|enable|start)$/i.test(arg);
    const disable = /^(ปิด|off|disable|stop|pause)$/i.test(arg);
    if (enable || disable) {
      const operator = await resolveRegisteredLineOperator(input.channelCode, input.userId);
      if (!operator.authorized) {
        if (routing?.allow_chat_translate === true) {
          await writeAudit({
            workspaceKey: input.workspaceKey,
            actionType: "LINE_TRANSLATE_TOGGLE_DENIED",
            actorUserId: null,
            actorName: input.userId || "UNKNOWN_LINE_USER",
            targetName: routing.group_label || chatId,
            details: { channel_code: input.channelCode, group_id: chatId, command: arg },
          });
          return replyTranslate(input.token, input.replyToken, "⛔ คำสั่ง #แปล เปิด/ปิด จำกัดเฉพาะผู้บริหารและพนักงานที่ลงทะเบียนในระบบเท่านั้น", input.quoteToken, true);
        }
        return SKIPPED;
      }
      if (!routing || !routing.allow_chat_translate) {
        return replyTranslate(
          input.token,
          input.replyToken,
          `⚠️ ห้องนี้ยังไม่ได้เปิดสิทธิ์แปลภาษาในระบบ\nChannel: ${input.channelCode}\nGroup ID: ${chatId}`,
          input.quoteToken,
          true,
        );
      }
      const targetEnabled = enable;
      await schemaAdmin()
        .schema("holding")
        .from("line_group_routings")
        .update({
          auto_translate_enabled: targetEnabled,
          translate_toggled_by_name: operator.operatorName,
          translate_toggled_by_line_uid: input.userId,
          translate_toggled_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("channel_code", input.channelCode)
        .eq("group_id", chatId);
      invalidateGroupRoutingCache(input.channelCode, chatId);
      if (!targetEnabled) rollingRoomContext.delete(chatId);
      await writeAudit({
        workspaceKey: input.workspaceKey,
        actionType: targetEnabled ? "LINE_TRANSLATE_ENABLED" : "LINE_TRANSLATE_DISABLED",
        actorUserId: operator.actorUserId,
        actorName: operator.operatorName || "พนักงาน",
        targetName: routing.group_label || chatId,
        details: { channel_code: input.channelCode, group_id: chatId },
      });
      const notice = targetEnabled
        ? `🟢 เปิดแปลภาษาอัตโนมัติ (ไทย ⇄ จีน) แล้วโดย ${operator.operatorName}`
        : `⏸️ พักการแปลภาษาอัตโนมัติแล้วโดย ${operator.operatorName}\n(พิมพ์ #แปล <ข้อความ> เพื่อแปลเฉพาะประโยคได้)`;
      return replyTranslate(input.token, input.replyToken, notice, input.quoteToken, true);
    }

    if (!arg || /^(สถานะ|status)$/i.test(arg)) {
      if (routing?.allow_chat_translate === true) {
        const state = routing.auto_translate_enabled ? "🟢 เปิดอัตโนมัติ" : "⏸️ พักชั่วคราว";
        const who = routing.translate_toggled_by_name ? `\nสลับล่าสุดโดย ${routing.translate_toggled_by_name}` : "";
        return replyTranslate(
          input.token,
          input.replyToken,
          `สถานะแปลภาษา: ${state}\nคลังศัพท์: ${routing.translate_brand_scope || "ALL"}${who}`,
          input.quoteToken,
          true,
        );
      }
      const operator = await resolveRegisteredLineOperator(input.channelCode, input.userId);
      if (!operator.authorized) return SKIPPED;
      return replyTranslate(
        input.token,
        input.replyToken,
        `⚠️ ห้องนี้ยังไม่ได้เปิดสิทธิ์แปลภาษาในระบบ\nChannel: ${input.channelCode}\nGroup ID: ${chatId}`,
        input.quoteToken,
        true,
      );
    }

    if (routing?.allow_chat_translate !== true) return SKIPPED;
    const translated = await translateText({
      text: arg,
      brandScope: routing.translate_brand_scope || "ALL",
      contextNote: routing.translate_context_note,
      chatId,
    });
    if (!translated.ok || !translated.shouldReply) {
      return replyTranslate(input.token, input.replyToken, "แปลข้อความไม่สำเร็จในขณะนี้ กรุณาลองใหม่ภายหลัง", input.quoteToken, true);
    }
    const flag = translated.targetLang === "th" ? "🇹🇭" : "🇨🇳";
    return replyTranslate(input.token, input.replyToken, `${flag} ${translated.translated}`, input.quoteToken, true);
  } catch (error) {
    console.warn("[line-chat-translator] command", error instanceof Error ? error.message : error);
    return SKIPPED;
  }
}

export async function tryAutoTranslateLineGroupMessage(input: {
  channelCode: string;
  workspaceKey: string;
  token: string;
  replyToken: string;
  text: string;
  groupId: string | null;
  roomId?: string | null;
  userId: string | null;
  messageId?: string | null;
  webhookEventId?: string | null;
  isRedelivery?: boolean;
  quoteToken?: string | null;
  mentionees?: Array<{ index?: number; length?: number; isSelf?: boolean }> | null;
}): Promise<SystemLineOutcome> {
  try {
    if (input.isRedelivery || seenEvent(input.webhookEventId) || seenEvent(input.messageId)) return SKIPPED;
    const chatId = input.groupId?.trim() || input.roomId?.trim() || null;
    const text = input.text.trim();
    if (!chatId || !text || text.startsWith("#")) return SKIPPED;
    const routing = await loadRoutingCached(input.channelCode, chatId);
    if (!routing || !routing.allow_chat_translate || !routing.auto_translate_enabled) return SKIPPED;
    if (sensitive(text)) return SKIPPED;
    const cleanForDetect = stripForDetect(text, input.mentionees);
    const thCount = (cleanForDetect.match(/[\u0E00-\u0E7F]/g) ?? []).length;
    const zhCount = (cleanForDetect.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) ?? []).length;
    if (thCount === 0 && zhCount === 0) return SKIPPED;
    const translated = await translateText({
      text,
      brandScope: routing.translate_brand_scope || "ALL",
      contextNote: routing.translate_context_note,
      chatId,
    });
    if (!translated.ok) return SKIPPED;
    if (!translated.shouldReply) {
      rememberEvent(input.webhookEventId);
      rememberEvent(input.messageId);
      return SKIPPED;
    }
    const flag = translated.targetLang === "th" ? "🇹🇭" : "🇨🇳";
    const replied = await replyTranslate(input.token, input.replyToken, `${flag} ${translated.translated}`, input.quoteToken, false);
    if (replied.status !== "REPLIED_OK") return replied.status === "SKIPPED" ? SKIPPED : replied;
    rememberEvent(input.webhookEventId);
    rememberEvent(input.messageId);
    pushRoomContext(chatId, text);
    return { status: "REPLIED_OK", error: null };
  } catch (error) {
    console.warn("[line-chat-translator] auto", error instanceof Error ? error.message : error);
    return SKIPPED;
  }
}
