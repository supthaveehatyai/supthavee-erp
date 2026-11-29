import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { pushLineMessages } from "@/lib/line/line-oa";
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
  }
  if (brand === "LUCKY_CUP" || brand === "CHATORN") return loadFnbBrandLineToken(brand);
  return null;
}

export async function pushFnbGroupText(brand: string, channelCode: string, groupId: string, message: string): Promise<{ ok: boolean; error: string | null }> {
  if (!groupId) return { ok: false, error: "ยังไม่ได้ผูกกลุ่ม LINE" };
  const token = await tokenFor(brand, channelCode);
  if (!token) return { ok: false, error: "ไม่พบโทเคน LINE ของแบรนด์" };
  const sent = await pushLineMessages(token, groupId, [{ type: "text", text: message }]);
  return { ok: sent.ok, error: sent.error };
}

export async function brandOfChannel(channelCode: string): Promise<FnbBrandCode | null> {
  if (channelCode.includes("CHATORN")) return "CHATORN";
  if (channelCode.includes("LUCKY")) return "LUCKY_CUP";
  return null;
}
