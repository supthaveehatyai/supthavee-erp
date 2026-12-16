import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { fetchLineGroupSummary, replyLineMessages } from "@/lib/line/line-oa";
import { resolveCanonicalProductionBaseUrl } from "@/lib/line/line-target";
import type { FnbOnboardingMode } from "@/types/fnb-onboarding";
import { wfmChannelCode } from "@/types/fnb-wfm";

type Brand = "LUCKY_CUP" | "CHATORN";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

export function fnbChannelBrand(channelCode: string): Brand | null {
  if (channelCode === "FNB_LUCKY_CUP") return "LUCKY_CUP";
  if (channelCode === "FNB_CHATORN") return "CHATORN";
  return null;
}

function envValue(name: string): string {
  return text(process.env[name]);
}

export function resolveOnboardingPublicOrigin(rawOrigin?: string | null): string {
  const raw = text(rawOrigin).replace(/\/$/, "");
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(raw)) return raw;
  return (resolveCanonicalProductionBaseUrl() || "https://supthavee-erp.vercel.app").replace(/\/$/, "");
}

export async function loadFnbOaChannelMeta(brand: Brand): Promise<{ channelCode: string; token: string; basicId: string; secret: string; hasToken: boolean }> {
  const channelCode = wfmChannelCode(brand);
  const listed = await schemaAdmin()
    .schema("holding")
    .from("line_channels")
    .select("channel_code, channel_access_token, channel_secret, oa_basic_id, is_active")
    .eq("channel_code", channelCode)
    .maybeSingle();
  const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
  const inactive = row?.is_active === false;
  const token = inactive ? "" : text(row?.channel_access_token) || envValue(`${channelCode}_CHANNEL_ACCESS_TOKEN`) || envValue(`LINE_${channelCode}_ACCESS_TOKEN`);
  const secret = inactive ? "" : text(row?.channel_secret) || envValue(`${channelCode}_CHANNEL_SECRET`) || envValue(`LINE_${channelCode}_SECRET`);
  return { channelCode, token, basicId: text(row?.oa_basic_id), secret, hasToken: Boolean(token) };
}

export async function loadFnbOaChannel(brand: Brand): Promise<{ token: string; basicId: string; secret: string } | null> {
  const meta = await loadFnbOaChannelMeta(brand);
  if (!meta.hasToken) return null;
  return { token: meta.token, basicId: meta.basicId, secret: meta.secret };
}

export function onboardingDeepLink(basicId: string, claimCode: string): string {
  if (!basicId || !basicId.trim()) return "";
  const normalized = `@${basicId.trim().replace(/^@+/, "")}`;
  return `https://line.me/R/oaMessage/${encodeURIComponent(normalized)}/?${encodeURIComponent(`#ลงทะเบียน ${claimCode}`)}`;
}

function flexCard(title: string, body: string, uri: string, button: string): Record<string, unknown> {
  return {
    type: "flex",
    altText: title.slice(0, 300),
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          { type: "text", text: title, weight: "bold", wrap: true, size: "lg" },
          { type: "text", text: body, wrap: true, size: "sm" },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "button", style: "primary", color: "#DC2626", action: { type: "uri", label: button, uri } }],
      },
    },
  };
}

export function onboardingFlex(mode: FnbOnboardingMode, uri: string, brand: Brand): Record<string, unknown> {
  const company = brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup";
  if (mode === "UPDATE_PROFILE") {
    return flexCard(`อัปเดตข้อมูลพนักงาน ${company}`, "กรุณาอัปเดตเบอร์ติดต่อ ผู้ติดต่อฉุกเฉิน และแนบสำเนาบัตรประชาชนหรือสมุดบัญชี", uri, "เปิดแบบฟอร์ม");
  }
  if (mode === "UPLOAD_BANK_LATER") {
    return flexCard(`ส่งหน้าสมุดบัญชี ${company}`, "กรุณาส่งรูปหน้าสมุดบัญชีที่ใช้รับเงินเดือน", uri, "ส่งรูปสมุดบัญชี");
  }
  return flexCard(`ยินดีต้อนรับสู่ ${company}`, "กรอกประวัติพนักงานใหม่ พร้อมสแกนบัตรประชาชนและสมุดบัญชี", uri, "เริ่มกรอกประวัติ");
}

export async function pushOnboardingFlex(input: {
  brand: Brand;
  lineUserId: string;
  mode: FnbOnboardingMode;
  formUrl: string;
}): Promise<{ ok: boolean; error: string | null }> {
  const channel = await loadFnbOaChannel(input.brand);
  if (!channel) return { ok: false, error: "ยังไม่มีโทเคน LINE OA ของแบรนด์นี้" };
  const response = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: { Authorization: `Bearer ${channel.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ to: input.lineUserId, messages: [onboardingFlex(input.mode, input.formUrl, input.brand)] }),
    cache: "no-store",
  });
  if (response.ok) return { ok: true, error: null };
  return { ok: false, error: (await response.text()).slice(0, 400) || "ส่ง LINE OA ไม่สำเร็จ" };
}

export async function fetchLineProfile(token: string, userId: string): Promise<{ displayName: string; pictureUrl: string }> {
  const response = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) return { displayName: "", pictureUrl: "" };
  const body = await response.json() as { displayName?: string; pictureUrl?: string };
  return { displayName: text(body.displayName), pictureUrl: text(body.pictureUrl) };
}

const CLAIM = /^#?\s*ลงทะเบียน\s+(\d{6})\s*$/;

export async function captureFnbOaGroup(input: {
  channelCode: string;
  token: string;
  groupId: string;
  eventType: string;
  messageText: string;
}): Promise<void> {
  const brand = fnbChannelBrand(input.channelCode);
  if (!brand || !input.groupId) return;
  const summary = await fetchLineGroupSummary(input.groupId, input.token);
  const db = schemaAdmin().schema("fnb");
  const existing = await db.from("oa_known_groups").select("id").eq("channel_code", input.channelCode).eq("group_id", input.groupId).maybeSingle();
  const row = {
    channel_code: input.channelCode,
    brand_code: brand,
    group_id: input.groupId,
    group_name: summary.groupName || input.groupId,
    last_message_preview: input.messageText.slice(0, 180),
    last_seen_at: new Date().toISOString(),
  };
  if (existing.data) await db.from("oa_known_groups").update(row).eq("channel_code", input.channelCode).eq("group_id", input.groupId);
  else await db.from("oa_known_groups").insert(row);
}

export async function captureFnbOaEvent(input: {
  channelCode: string;
  token: string;
  eventType: string;
  lineUserId: string;
  messageText: string;
  replyToken: string | null;
  origin: string;
}): Promise<{ replied: boolean; error: string | null }> {
  const brand = fnbChannelBrand(input.channelCode);
  if (!brand || !input.lineUserId) return { replied: false, error: null };
  const profile = await fetchLineProfile(input.token, input.lineUserId);
  const existing = await schemaAdmin().schema("fnb").from("oa_known_users").select("id").eq("channel_code", input.channelCode).eq("line_user_id", input.lineUserId).maybeSingle();
  const row = {
    channel_code: input.channelCode,
    brand_code: brand,
    line_user_id: input.lineUserId,
    display_name: profile.displayName || input.lineUserId,
    picture_url: profile.pictureUrl || null,
    last_event_type: input.eventType,
    last_message_preview: input.messageText.slice(0, 180),
    last_interacted_at: new Date().toISOString(),
  };
  if (existing.data && typeof existing.data === "object") {
    await schemaAdmin().schema("fnb").from("oa_known_users").update(row).eq("line_user_id", input.lineUserId).eq("channel_code", input.channelCode);
  } else {
    await schemaAdmin().schema("fnb").from("oa_known_users").insert(row);
  }
  const claim = input.messageText.match(CLAIM);
  if (!claim || !input.replyToken) return { replied: false, error: null };
  const listed = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("id, token, link_mode, brand_code, status, expires_at, target_employee_id").eq("claim_code", claim[1]).eq("channel_code", input.channelCode).maybeSingle();
  const link = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
  const expired = text(link?.expires_at) && text(link?.expires_at) < new Date().toISOString();
  if (!link || text(link.status) !== "ACTIVE" || expired) {
    await replyLineMessages(input.token, input.replyToken, [{ type: "text", text: "รหัสลงทะเบียนนี้ใช้ไม่ได้หรือหมดอายุแล้ว กรุณาขอรหัสใหม่จากผู้จัดการ" }]);
    return { replied: true, error: null };
  }
  const mode = text(link.link_mode) as FnbOnboardingMode;
  const uri = `${resolveOnboardingPublicOrigin(input.origin)}/onboard/fnb/${text(link.token)}`;
  const replied = await replyLineMessages(input.token, input.replyToken, [onboardingFlex(mode === "UPDATE_PROFILE" || mode === "UPLOAD_BANK_LATER" ? mode : "NEW_HIRE", uri, brand)]);
  await schemaAdmin().schema("fnb").from("employee_onboarding_links").update({
    recipient_line_user_id: input.lineUserId,
    recipient_line_display_name: profile.displayName || null,
    line_delivery_mode: "OA_AUTO_REPLY_CLAIMED",
    line_sent_at: new Date().toISOString(),
    line_send_count: 1,
    line_last_error: replied.ok ? null : replied.error,
  }).eq("id", text(link.id));
  const employeeId = text(link.target_employee_id);
  if (employeeId) {
    await schemaAdmin().schema("fnb").from("employees").update({
      line_user_id: input.lineUserId,
      line_display_name: profile.displayName || null,
      line_linked_at: new Date().toISOString(),
    }).eq("id", employeeId);
    await schemaAdmin().schema("fnb").from("oa_known_users").update({ linked_employee_id: employeeId }).eq("line_user_id", input.lineUserId).eq("channel_code", input.channelCode);
  }
  return { replied: true, error: replied.ok ? null : replied.error };
}
