import "server-only";

import { todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { loadLineChannelAccessToken } from "@/lib/line/line-oa";
import type { FnbBrandCode } from "@/types/fnb";
import type { WfmLineQuota } from "@/types/fnb-wfm";
import { wfmChannelCode, wfmRequestLabel } from "@/types/fnb-wfm";

type LineSend = { ok: boolean; error: string | null; warning?: string };

function text(value: unknown): string {
  return String(value ?? "").trim();
}

export function withExternalBrowser(url: string): string {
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

export async function resolveWfmLineTokenByMode(brand: FnbBrandCode, channelMode?: string): Promise<{ token: string | null; error: string | null; warning?: string }> {
  if (channelMode === "SUPTHAVEE_OA") {
    const token = await loadLineChannelAccessToken();
    return token ? { token, error: null } : { token: null, error: "ยังไม่มี Token ของ LINE OA ทรัพย์ทวี (@hzr1801v)" };
  }
  if (channelMode === "BRAND_OA") {
    const listed = await schemaAdmin().schema("holding").from("line_channels").select("channel_code, channel_access_token, is_active").eq("channel_code", wfmChannelCode(brand)).maybeSingle();
    const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
    const token = text(row?.channel_access_token);
    if (token && row?.is_active !== false) return { token, error: null };
    const fallback = await loadLineChannelAccessToken();
    if (fallback) return { token: fallback, error: null, warning: "ยังไม่ได้ใส่ Token ของ LINE OA แบรนด์ ระบบส่งผ่าน LINE OA ทรัพย์ทวีแทน" };
    return { token: null, error: "ยังไม่ได้ใส่ Token ของ LINE OA แบรนด์" };
  }
  const token = await loadFnbBrandLineToken(brand);
  return token ? { token, error: null } : { token: null, error: "ยังไม่มี Channel access token ของ LINE OA แบรนด์นี้" };
}

export async function pushFnbWfmText(brand: FnbBrandCode, targetId: string, message: string, channelMode?: string): Promise<LineSend> {
  const resolved = await resolveWfmLineTokenByMode(brand, channelMode);
  if (!resolved.token) return { ok: false, error: resolved.error || "ยังไม่มี Channel access token ของ LINE OA" };
  if (!targetId) return { ok: false, error: "ยังไม่ได้ผูกกลุ่ม LINE สำหรับแจ้งตารางกะ" };
  const sent = await postLine("https://api.line.me/v2/bot/message/push", resolved.token, {
    to: targetId,
    messages: [{ type: "text", text: message.slice(0, 4800) }],
  });
  return resolved.warning ? { ...sent, warning: resolved.warning } : sent;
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

type AlertPolicy = {
  line_notify_target_id: string;
  manager_alert_enabled: boolean;
  manager_alert_channel_mode: string;
  manager_alert_target_id: string;
  last_daily_digest_date: string;
};

const POLICY_BASE = "brand_code, line_notify_target_id, line_notify_target_label";
const POLICY_ALERT = `${POLICY_BASE}, line_notify_channel_mode, manager_alert_enabled, manager_alert_channel_mode, manager_alert_target_id, manager_alert_target_label, last_daily_digest_date`;

function rowsOf(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
}

function thaiDay(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${Number(day)}/${Number(month)}/${Number(year) + 543}`;
}

function coversDay(start: string, end: string, day: string): boolean {
  return Boolean(start) && start <= day && (end || start) >= day;
}

function requestStatusLabel(status: string): string {
  const code = status.toUpperCase();
  if (code === "APPROVED") return "อนุมัติแล้ว";
  if (["REJECTED", "CANCELLED", "VOID", "VOIDED"].includes(code)) return "ปิดแล้ว";
  return "รออนุมัติ";
}

function closedRequest(status: string): boolean {
  return ["REJECTED", "CANCELLED", "VOID", "VOIDED"].includes(status.toUpperCase());
}

async function readAlertPolicy(brand: FnbBrandCode): Promise<AlertPolicy | null> {
  const db = schemaAdmin().schema("fnb");
  const full = await db.from("wfm_brand_policies").select(POLICY_ALERT).eq("brand_code", brand).maybeSingle();
  const picked = full.error ? await db.from("wfm_brand_policies").select(POLICY_BASE).eq("brand_code", brand).maybeSingle() : full;
  const row = picked.data && typeof picked.data === "object" ? picked.data as Record<string, unknown> : null;
  if (!row) return null;
  return {
    line_notify_target_id: text(row.line_notify_target_id),
    manager_alert_enabled: row.manager_alert_enabled === true,
    manager_alert_channel_mode: text(row.manager_alert_channel_mode) || "SUPTHAVEE_OA",
    manager_alert_target_id: text(row.manager_alert_target_id),
    last_daily_digest_date: text(row.last_daily_digest_date).slice(0, 10),
  };
}

async function stampDigestDate(brand: FnbBrandCode, workDate: string) {
  await schemaAdmin().schema("fnb").from("wfm_brand_policies").update({ last_daily_digest_date: workDate }).eq("brand_code", brand);
}

function scheduleLink(brand: FnbBrandCode): string {
  const host = text(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL);
  const origin = host ? (host.startsWith("http") ? host : `https://${host}`) : "";
  const path = `/fnb/schedule?brand=${brand}`;
  return origin ? withExternalBrowser(`${origin.replace(/\/$/, "")}${path}`) : withExternalBrowser(path);
}

export async function buildAndSendDailyShiftChangeDigest(input: { brand: FnbBrandCode; workDate?: string; forceSendEvenIfNoChanges?: boolean; skipDateLock?: boolean }): Promise<{ ok: boolean; sent: boolean; messageText: string; warning?: string; error?: string }> {
  const workDate = input.workDate || todayBangkok();
  const policy = await readAlertPolicy(input.brand);
  if (!policy) return { ok: false, sent: false, messageText: "", error: "ไม่พบนโยบายกะของแบรนด์" };
  if (!input.skipDateLock && !input.forceSendEvenIfNoChanges && policy.last_daily_digest_date === workDate) {
    return { ok: true, sent: false, messageText: "", warning: "ส่งสรุปวันนี้ไปแล้ว" };
  }
  if (!policy.manager_alert_enabled && !input.forceSendEvenIfNoChanges) {
    return { ok: true, sent: false, messageText: "", warning: "ยังไม่เปิดแจ้งเตือนผู้จัดตาราง" };
  }
  const targetId = policy.manager_alert_target_id || policy.line_notify_target_id;
  if (!targetId) return { ok: false, sent: false, messageText: "", error: "ยังไม่ได้ตั้งค่าปลายทาง LINE ของผู้จัดตาราง" };
  const db = schemaAdmin().schema("fnb");
  const [people, branches, requests, assignments, advances] = await Promise.all([
    db.from("employees").select("id,nickname,primary_branch_code").eq("brand_code", input.brand).limit(400),
    db.from("branches").select("branch_code,branch_name_th").eq("brand_code", input.brand).neq("branch_status", "INACTIVE").limit(20),
    db.from("wfm_shift_requests").select("id,request_no,branch_code,request_type,status,target_date,target_end_date,source_shift_code,requester_employee_id,swap_with_employee_id,reason").eq("brand_code", input.brand).lte("target_date", workDate).order("target_date", { ascending: false }).limit(400),
    (async () => {
      const full = await db.from("wfm_roster_assignments").select("branch_code,work_date,shift_code,planned_employee_id,actual_employee_id,assignment_status,last_change_request_id").eq("work_date", workDate).limit(800);
      if (!full.error) return full;
      return db.from("wfm_roster_assignments").select("branch_code,work_date,shift_code,planned_employee_id,actual_employee_id,assignment_status").eq("work_date", workDate).limit(800);
    })(),
    db.from("wfm_advance_requests").select("primary_branch_code,employee_id,advance_type,start_date,end_date,reason,status").eq("brand_code", input.brand).lte("start_date", workDate).gte("end_date", workDate).limit(200),
  ]);
  const nick = new Map(rowsOf(people.data).map((row) => [text(row.id), text(row.nickname) || "พนักงาน"]));
  const branchName = new Map(rowsOf(branches.data).map((row) => [text(row.branch_code), text(row.branch_name_th) || text(row.branch_code)]));
  const codes = new Set(branchName.keys());
  const buckets = new Map<string, string[]>();
  const printedRequests: { id: string; branch: string; shift: string; left: string; right: string }[] = [];
  const add = (branch: string, line: string) => {
    if (!branch || (codes.size > 0 && !codes.has(branch))) return;
    const list = buckets.get(branch) || [];
    if (!list.includes(line)) list.push(line);
    buckets.set(branch, list);
  };
  for (const row of rowsOf(requests.data)) {
    if (closedRequest(text(row.status)) || !coversDay(text(row.target_date), text(row.target_end_date), workDate)) continue;
    const planned = nick.get(text(row.requester_employee_id)) || "แผนเดิม";
    const actual = nick.get(text(row.swap_with_employee_id)) || "";
    const move = actual ? `${planned} ➡️ ${actual}` : planned;
    printedRequests.push({ id: text(row.id), branch: text(row.branch_code), shift: text(row.source_shift_code), left: text(row.requester_employee_id), right: text(row.swap_with_employee_id) });
    add(text(row.branch_code), `- ${move} · ${wfmRequestLabel(text(row.request_type))} · ${requestStatusLabel(text(row.status))}${text(row.reason) ? ` · ${text(row.reason)}` : ""}`);
  }
  for (const row of rowsOf(assignments.data)) {
    const status = text(row.assignment_status).toUpperCase();
    const plannedId = text(row.planned_employee_id);
    const actualId = text(row.actual_employee_id);
    const changed = Boolean(plannedId && actualId && plannedId !== actualId);
    const vacant = status === "ON_LEAVE" || status === "ABSENT" || status === "VACANT_RESIGNED";
    if (!changed && !vacant) continue;
    const linked = text(row.last_change_request_id);
    const echoed = printedRequests.some((item) => item.id === linked || (item.branch === text(row.branch_code) && (!item.shift || item.shift === text(row.shift_code)) && ((item.left === plannedId && item.right === actualId) || (item.right === plannedId && item.left === actualId))));
    if (echoed) continue;
    const planned = nick.get(plannedId) || "แผนเดิม";
    const actual = nick.get(actualId) || "";
    const mark = status === "ON_LEAVE" ? "ลาหยุด" : status === "ABSENT" ? "ขาด" : status === "VACANT_RESIGNED" ? "ว่างเพราะพ้นสภาพ" : "เข้าทำจริงต่างจากแผน";
    add(text(row.branch_code), `- ${planned}${actual ? ` ➡️ ${actual}` : ""} · ${mark} · ${text(row.shift_code)}`);
  }
  for (const row of rowsOf(advances.data)) {
    if (closedRequest(text(row.status))) continue;
    add(text(row.primary_branch_code), `- ${nick.get(text(row.employee_id)) || "พนักงาน"} ลา/ติดธุระ · ${requestStatusLabel(text(row.status))}${text(row.reason) ? ` · ${text(row.reason)}` : ""}`);
  }
  const changed = [...buckets.values()].some((lines) => lines.length > 0);
  if (!changed && !input.forceSendEvenIfNoChanges) {
    await stampDigestDate(input.brand, workDate);
    return { ok: true, sent: false, messageText: "" };
  }
  const blocks = [...buckets.entries()].filter(([, lines]) => lines.length > 0).map(([branch, lines]) => `สาขา ${branchName.get(branch) || branch}\n${lines.join("\n")}`);
  const messageText = [`📋 สรุปคนลา/สลับกะ ${thaiDay(workDate)}`, blocks.length > 0 ? blocks.join("\n") : "วันนี้ไม่มีการลา สลับกะ หรือเช็กอินนอกตาราง", `เปิดตาราง ${scheduleLink(input.brand)}`].join("\n");
  const sent = await pushFnbWfmText(input.brand, targetId, messageText, policy.manager_alert_channel_mode || "SUPTHAVEE_OA");
  if (!sent.ok) return { ok: false, sent: false, messageText, error: sent.error || "ส่งสรุปไม่สำเร็จ", warning: sent.warning };
  await stampDigestDate(input.brand, workDate);
  return { ok: true, sent: true, messageText, warning: sent.warning };
}

export async function notifyManagerRealtimeShiftChange(input: { brand: FnbBrandCode; heading: string; branchCode: string; lines: string[] }): Promise<LineSend> {
  const policy = await readAlertPolicy(input.brand);
  if (!policy?.manager_alert_enabled || !policy.manager_alert_target_id) return { ok: false, error: "ยังไม่เปิดแจ้งเตือนผู้จัดตาราง" };
  const message = [input.heading, `สาขา ${input.branchCode}`, ...input.lines.filter(Boolean), `เปิดตาราง ${scheduleLink(input.brand)}`].join("\n");
  return pushFnbWfmText(input.brand, policy.manager_alert_target_id, message, policy.manager_alert_channel_mode || "SUPTHAVEE_OA");
}
