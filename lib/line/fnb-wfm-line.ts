import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { loadLineChannelAccessToken } from "@/lib/line/line-oa";
import type { FnbBrandCode } from "@/types/fnb";
import type { WfmLineQuota } from "@/types/fnb-wfm";
import { wfmChannelCode, wfmRequestLabel } from "@/types/fnb-wfm";

type LineSend = { ok: boolean; error: string | null };

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function withExternalBrowser(url: string): string {
  const trimmed = text(url);
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    parsed.searchParams.set("openExternalBrowser", "1");
    return parsed.toString();
  } catch {
    return trimmed.includes("?") ? `${trimmed}&openExternalBrowser=1` : `${trimmed}?openExternalBrowser=1`;
  }
}

export async function loadFnbBrandLineToken(brand: FnbBrandCode): Promise<string | null> {
  const listed = await schemaAdmin()
    .schema("holding")
    .from("line_channels")
    .select("channel_code, channel_access_token, is_active")
    .eq("channel_code", wfmChannelCode(brand))
    .maybeSingle();
  const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
  const token = text(row?.channel_access_token);
  if (token && row?.is_active !== false) return token;
  return loadLineChannelAccessToken();
}

async function postLine(url: string, token: string, body: Record<string, unknown>): Promise<LineSend> {
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (response.ok) return { ok: true, error: null };
  const raw = (await response.text()).slice(0, 500);
  return { ok: false, error: raw || `LINE ตอบกลับ ${response.status}` };
}

export async function pushFnbRosterCard(brand: FnbBrandCode, targetId: string, imageUrl: string, title: string, buttonUrl: string): Promise<LineSend> {
  const token = await loadFnbBrandLineToken(brand);
  if (!token) return { ok: false, error: "ยังไม่มี Channel access token ของ LINE OA แบรนด์นี้" };
  if (!targetId) return { ok: false, error: "ยังไม่มีผู้รับ LINE" };
  if (!imageUrl.startsWith("https://")) return { ok: false, error: "ลิงก์รูปต้องเป็น HTTPS เพื่อให้ LINE ดึงได้" };
  return postLine("https://api.line.me/v2/bot/message/push", token, {
    to: targetId,
    messages: [
      { type: "image", originalContentUrl: imageUrl, previewImageUrl: imageUrl },
      {
        type: "flex",
        altText: title.slice(0, 300),
        contents: {
          type: "bubble",
          body: { type: "box", layout: "vertical", contents: [{ type: "text", text: title.slice(0, 200), wrap: true, weight: "bold" }] },
          footer: {
            type: "box",
            layout: "vertical",
            contents: [{ type: "button", style: "primary", color: "#0F766E", action: { type: "uri", label: "สลับกะ / ดูตารางสด", uri: withExternalBrowser(buttonUrl) } }],
          },
        },
      },
    ],
  });
}

export async function pushFnbWfmText(brand: FnbBrandCode, targetId: string, message: string): Promise<LineSend> {
  const token = await loadFnbBrandLineToken(brand);
  if (!token) return { ok: false, error: "ยังไม่มี Channel access token ของ LINE OA แบรนด์นี้" };
  if (!targetId) return { ok: false, error: "ยังไม่ได้ผูกกลุ่ม LINE สำหรับแจ้งตารางกะ" };
  return postLine("https://api.line.me/v2/bot/message/push", token, {
    to: targetId,
    messages: [{ type: "text", text: message.slice(0, 4800) }],
  });
}

export function wfmRequestNotice(input: {
  requestNo: string;
  branchCode: string;
  requesterLabel: string;
  requestType: string;
  whenLabel: string;
  partnerLabel: string | null;
  reason: string;
  approveUrl: string;
}): string {
  const lines = [
    `คำขอตารางกะ ${input.requestNo}`,
    `สาขา ${input.branchCode}`,
    `ผู้ขอ ${input.requesterLabel}`,
    `ประเภท ${wfmRequestLabel(input.requestType)}`,
    `วันที่/กะ ${input.whenLabel}`,
  ];
  if (input.partnerLabel) lines.push(`สลับ/อยู่แทน ${input.partnerLabel}`);
  if (input.reason) lines.push(`เหตุผล ${input.reason}`);
  if (input.approveUrl) lines.push(`อนุมัติ ${withExternalBrowser(input.approveUrl)}`);
  return lines.join("\n");
}

export function wfmDecisionNotice(input: {
  requestNo: string;
  decisionLabel: string;
  reviewerName: string;
  reviewNote: string;
  requesterLabel: string;
}): string {
  return [
    `ผลคำขอ ${input.requestNo}: ${input.decisionLabel}`,
    `ผู้ขอ ${input.requesterLabel}`,
    `ผู้อนุมัติ ${input.reviewerName}`,
    `หมายเหตุ ${input.reviewNote || "-"}`,
  ].join("\n");
}

export function campaignFlexBubble(input: { title: string; message: string; posterUrl: string | null; test: boolean }): Record<string, unknown> {
  const body: Record<string, unknown>[] = [
    { type: "text", text: input.test ? `ทดสอบ: ${input.title}` : input.title, weight: "bold", wrap: true, size: "lg" },
    { type: "text", text: input.message || input.title, wrap: true, size: "sm" },
  ];
  const bubble: Record<string, unknown> = {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "md", contents: body },
  };
  if (input.posterUrl) {
    bubble.hero = { type: "image", url: input.posterUrl, size: "full", aspectRatio: "20:13", aspectMode: "cover" };
  }
  return {
    type: "flex",
    altText: (input.test ? `ทดสอบ ${input.title}` : input.title).slice(0, 300),
    contents: bubble,
  };
}

export async function readFnbLineQuota(brand: FnbBrandCode): Promise<WfmLineQuota> {
  const token = await loadFnbBrandLineToken(brand);
  if (!token) return { limited: false, quota: null, used: null, remaining: null, error: "ยังไม่มีโทเคน LINE OA ของแบรนด์นี้" };
  const headers = { Authorization: `Bearer ${token}` };
  const [quotaRes, usedRes] = await Promise.all([
    fetch("https://api.line.me/v2/bot/message/quota", { headers, cache: "no-store" }),
    fetch("https://api.line.me/v2/bot/message/quota/consumption", { headers, cache: "no-store" }),
  ]);
  if (!quotaRes.ok || !usedRes.ok) {
    return { limited: false, quota: null, used: null, remaining: null, error: "อ่านโควตาข้อความ LINE ไม่สำเร็จ" };
  }
  const quota = await quotaRes.json() as { type?: string; value?: number };
  const used = await usedRes.json() as { totalUsage?: number };
  const limited = quota.type !== "none";
  const cap = typeof quota.value === "number" ? quota.value : null;
  const spent = typeof used.totalUsage === "number" ? used.totalUsage : null;
  return {
    limited,
    quota: cap,
    used: spent,
    remaining: limited && cap != null && spent != null ? Math.max(0, cap - spent) : null,
    error: null,
  };
}

export async function sendFnbCampaignFlex(input: {
  brand: FnbBrandCode;
  title: string;
  message: string;
  posterUrl: string | null;
  mode: "test" | "broadcast";
  testTargetId: string | null;
}): Promise<LineSend> {
  const token = await loadFnbBrandLineToken(input.brand);
  if (!token) return { ok: false, error: "ยังไม่มี Channel access token ของ LINE OA แบรนด์นี้" };
  const flex = campaignFlexBubble({
    title: input.title,
    message: input.message,
    posterUrl: input.posterUrl,
    test: input.mode === "test",
  });
  if (input.mode === "test") {
    if (!input.testTargetId) return { ok: false, error: "ผูกกลุ่ม LINE ในแท็บตั้งค่ากะก่อน จึงจะส่งทดสอบได้" };
    return postLine("https://api.line.me/v2/bot/message/push", token, { to: input.testTargetId, messages: [flex] });
  }
  return postLine("https://api.line.me/v2/bot/message/broadcast", token, { messages: [flex] });
}
