import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { loadLineChannelAccessToken, pushLineMessages } from "@/lib/line/line-oa";
import { loadFnbBrandLineToken } from "@/lib/line/fnb-wfm-line";
import type { FnbBrandCode } from "@/types/fnb";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

async function tokenFor(brand: string, channelCode: string): Promise<string | null> {
  if (channelCode) {
    const listed = await schemaAdmin().schema("holding").from("line_channels").select("channel_access_token,is_active").eq("channel_code", channelCode).maybeSingle();
    const row = listed.data as { channel_access_token?: string; is_active?: boolean } | null;
    if (row?.channel_access_token && row.is_active !== false) return row.channel_access_token;
    if (channelCode === "SUPTHAVEE_MAIN") return loadLineChannelAccessToken();
  }
  if (brand === "LUCKY_CUP" || brand === "CHATORN") return loadFnbBrandLineToken(brand);
  return null;
}

async function routedChannel(groupId: string): Promise<string> {
  if (!groupId) return "";
  const listed = await schemaAdmin().schema("holding").from("line_group_routings").select("channel_code").eq("group_id", groupId).limit(1);
  const row = Array.isArray(listed.data) ? listed.data[0] as { channel_code?: string } | undefined : null;
  return text(row?.channel_code);
}

function shouldRetryChannel(error: string | null): boolean {
  const raw = (error || "").toLowerCase();
  return raw.includes("400") || raw.includes("403") || raw.includes("not a member") || raw.includes("failed to send") || raw.includes("line ตอบกลับ");
}

async function pushWithChannelFallback(
  brand: string,
  channelCode: string,
  groupId: string,
  messages: Array<Record<string, unknown>>,
): Promise<{ ok: boolean; error: string | null }> {
  const routed = await routedChannel(groupId);
  const primary = channelCode || routed;
  const token = await tokenFor(brand, primary);
  if (!token) return { ok: false, error: "ไม่พบโทเคน LINE ของแบรนด์" };
  const sent = await pushLineMessages(token, groupId, messages);
  if (sent.ok) return { ok: true, error: null };
  if (shouldRetryChannel(sent.error) || shouldRetryChannel(sent.errorMessage) || !channelCode) {
    if (routed && routed !== primary) {
      const retryToken = await tokenFor(brand, routed);
      if (retryToken) {
        const retried = await pushLineMessages(retryToken, groupId, messages);
        if (retried.ok) return { ok: true, error: null };
      }
    }
    const hubToken = await loadLineChannelAccessToken();
    if (hubToken && hubToken !== token) {
      const hubSent = await pushLineMessages(hubToken, groupId, messages);
      if (hubSent.ok) return { ok: true, error: null };
      return { ok: false, error: hubSent.error };
    }
  }
  return { ok: false, error: sent.error };
}

export async function pushFnbGroupText(brand: string, channelCode: string, groupId: string, message: string): Promise<{ ok: boolean; error: string | null }> {
  if (!groupId) return { ok: false, error: "ยังไม่ได้ผูกกลุ่ม LINE" };
  return pushWithChannelFallback(brand, channelCode, groupId, [{ type: "text", text: message }]);
}

export async function pushFnbGroupFlex(
  brand: string,
  channelCode: string,
  groupId: string,
  altText: string,
  contents: Record<string, unknown>,
  fallbackText?: string,
): Promise<{ ok: boolean; error: string | null }> {
  if (!groupId) return { ok: false, error: "ยังไม่ได้ผูกกลุ่ม LINE" };
  const sent = await pushWithChannelFallback(brand, channelCode, groupId, [{ type: "flex", altText: altText.slice(0, 390), contents }]);
  if (sent.ok || !fallbackText) return sent;
  return pushFnbGroupText(brand, channelCode, groupId, fallbackText);
}

export async function brandOfChannel(channelCode: string): Promise<FnbBrandCode | null> {
  if (channelCode.includes("CHATORN")) return "CHATORN";
  if (channelCode.includes("LUCKY")) return "LUCKY_CUP";
  return null;
}
