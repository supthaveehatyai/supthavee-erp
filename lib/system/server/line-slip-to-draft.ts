import "server-only";

import { createClient } from "@/lib/supabase/server-admin";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { loadLineOaAccountUid, replyLineMessages } from "@/lib/line/line-oa";
import { resolveCanonicalProductionBaseUrl } from "@/lib/line/line-target";
import { compactAccountHint, scoreMaskedAccountMatch } from "@/lib/system/pure/masked-account-match";
import { normalizeThaiVendorKeyword } from "@/lib/system/pure/thai-identity";
import type { TransferSlipOcr } from "@/lib/system/server/ocr-presets";
import { bangkokTodayIso } from "@/lib/system/pure/buddhist-date";
import { nextHoldingDocumentNo } from "@/lib/system/server/document-sequence";
import { archiveSlipToGoogleDrive, buildSlipDriveFileName, loadGoogleDriveSlipConfig } from "@/lib/system/server/google-drive-archiver";
import { runSystemTransferSlipOcr } from "@/lib/system/server/ocr-presets";

const BUCKET = "procurement_bills";
const BRANCHES = ["LC-HDY", "LC-PSU", "CT-KLN", "CT-BNP", "CT-NMM"] as const;
const SLIP_VERBS = /^(โอนจ่าย|ชำระค่าสินค้า|ชำระค่าบริการ|จ่ายซัพ|สลิปจ่าย|จ่ายค่าใช้จ่าย|สลิปค่าใช้จ่าย)$/i;

export type SystemLineOutcome = {
  status: "REPLIED_OK" | "SKIPPED" | "FAILED";
  error: string | null;
};

type SlipRoute = {
  workspaceKey: string;
  entityCode: string;
  entityFolder: string;
  branchCode: string | null;
  vendorHint: string;
  explicitWorkspace: boolean;
  explicitBranch: boolean;
  targetDocKind: "PURCHASE" | "EXPENSE";
  rawCommandText: string;
};

type BufferRow = {
  id?: string;
  line_message_id?: string | null;
  sender_user_id?: string | null;
  source_group_id?: string | null;
  pending_command_text?: string | null;
  created_at?: string | null;
  expires_at?: string | null;
  claimed_at?: string | null;
  buffer_kind?: string | null;
};

function rowsOf(data: unknown): BufferRow[] {
  return Array.isArray(data) ? (data as BufferRow[]) : [];
}

function scopeKey(groupId: string | null, userId: string | null): string {
  return groupId?.trim() || userId?.trim() || "direct";
}

function alive(row: BufferRow, now: number): boolean {
  if (row.claimed_at) return false;
  const exp = Date.parse(String(row.expires_at ?? ""));
  return Number.isFinite(exp) && exp > now;
}

export function parseSlipCommand(text: string): { verb: string; rest: string; targetDocKind: "PURCHASE" | "EXPENSE" } | null {
  const match = text.trim().match(/^#(โอนจ่าย|ชำระค่าสินค้า|ชำระค่าบริการ|จ่ายซัพ|สลิปจ่าย|จ่ายค่าใช้จ่าย|สลิปค่าใช้จ่าย)(?:\s+([\s\S]*))?$/i);
  if (!match || !SLIP_VERBS.test(match[1] || "")) return null;
  const verb = match[1];
  return { verb, rest: (match[2] ?? "").trim(), targetDocKind: /^(จ่ายค่าใช้จ่าย|สลิปค่าใช้จ่าย)$/i.test(verb) ? "EXPENSE" : "PURCHASE" };
}

function parkedCommand(route: SlipRoute): string {
  return JSON.stringify(route);
}

function routeFromParked(raw: string | null | undefined, fallbackWorkspace: string): SlipRoute {
  try {
    const parsed = JSON.parse(String(raw ?? "")) as Partial<SlipRoute>;
    if (parsed.workspaceKey && parsed.entityFolder) {
      return {
        workspaceKey: String(parsed.workspaceKey),
        entityCode: String(parsed.entityCode || "SUPTHAVEE"),
        entityFolder: String(parsed.entityFolder),
        branchCode: parsed.branchCode ? String(parsed.branchCode) : null,
        vendorHint: String(parsed.vendorHint ?? ""),
        explicitWorkspace: parsed.explicitWorkspace === true,
        explicitBranch: parsed.explicitBranch === true,
        targetDocKind: parsed.targetDocKind === "EXPENSE" ? "EXPENSE" : "PURCHASE",
        rawCommandText: String(parsed.rawCommandText || "#โอนจ่าย"),
      };
    }
  } catch {
    /* plain text is not a route */
  }
  return {
    workspaceKey: fallbackWorkspace || "supthavee",
    entityCode: "SUPTHAVEE",
    entityFolder: "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด",
    branchCode: null,
    vendorHint: "",
    explicitWorkspace: false,
    explicitBranch: false,
    targetDocKind: "PURCHASE",
    rawCommandText: "#โอนจ่าย",
  };
}

export function routeSlipTarget(rest: string, groupDefault: string | null, channelWorkspace: string, defaultBranchCode?: string | null): Omit<SlipRoute, "targetDocKind" | "rawCommandText"> {
  const raw = rest.trim();
  const upper = raw.toUpperCase();
  const branch = BRANCHES.find((code) => upper === code || upper.startsWith(`${code} `));
  if (branch) {
    return {
      workspaceKey: "fnb",
      entityCode: "JASMINE_PLUS",
      entityFolder: "บริษัท จัสมิน พลัส จำกัด",
      branchCode: branch,
      vendorHint: raw.slice(branch.length).trim(),
      explicitWorkspace: true,
      explicitBranch: true,
    };
  }
  const thaiBranches: { pattern: RegExp; branchCode: string }[] = [
    { pattern: /^(สาขาหาดใหญ่|ลัคกี้หาดใหญ่|lucky\s*hdy)(?:\s+([\s\S]*))?$/i, branchCode: "LC-HDY" },
    { pattern: /^(สาขามอ|สาขา\s*ม\.อ\.|ลัคกี้มอ|สาขา\s*psu|psu)(?:\s+([\s\S]*))?$/i, branchCode: "LC-PSU" },
    { pattern: /^(สาขาคลองแงะ|คลองแงะ|ชาทรคลองแงะ)(?:\s+([\s\S]*))?$/i, branchCode: "CT-KLN" },
    { pattern: /^(สาขาบ้านพรุ|บ้านพรุ|ชาทรบ้านพรุ)(?:\s+([\s\S]*))?$/i, branchCode: "CT-BNP" },
    { pattern: /^(สาขานาหม่อม|นาหม่อม|ชาทรนาหม่อม)(?:\s+([\s\S]*))?$/i, branchCode: "CT-NMM" },
  ];
  for (const item of thaiBranches) {
    const hit = item.pattern.exec(raw);
    if (!hit) continue;
    return {
      workspaceKey: "fnb",
      entityCode: "JASMINE_PLUS",
      entityFolder: "บริษัท จัสมิน พลัส จำกัด",
      branchCode: item.branchCode,
      vendorHint: (hit[2] ?? "").trim(),
      explicitWorkspace: true,
      explicitBranch: true,
    };
  }
  const fnbWord = /^(ร้านน้ำ|fnb|จัสมิน|บจก\.?\s*จัสมิน(?:\s*พลัส)?|jasmine(?:\s*plus)?|lucky(?:\s*cup)?|ชาทร(?:ตะโหมด)?)(?:\s+([\s\S]*))?$/i.exec(raw);
  if (fnbWord) {
    return {
      workspaceKey: "fnb",
      entityCode: "JASMINE_PLUS",
      entityFolder: "บริษัท จัสมิน พลัส จำกัด",
      branchCode: defaultBranchCode || null,
      vendorHint: (fnbWord[2] ?? "").trim(),
      explicitWorkspace: true,
      explicitBranch: Boolean(defaultBranchCode),
    };
  }
  const prop = /^(บ้านเช่า|prop)(?:\s+([\s\S]*))?$/i.exec(raw);
  if (prop) {
    return {
      workspaceKey: "prop",
      entityCode: "LIMWONWIWAT",
      entityFolder: "บริษัท ลิ่มวรวิวัฒน์ จำกัด",
      branchCode: null,
      vendorHint: (prop[2] ?? "").trim(),
      explicitWorkspace: true,
      explicitBranch: false,
    };
  }
  const agri = /^(สวนยาง|agri)(?:\s+([\s\S]*))?$/i.exec(raw);
  if (agri) {
    return {
      workspaceKey: "agri",
      entityCode: "LIMWONWIWAT",
      entityFolder: "บริษัท ลิ่มวรวิวัฒน์ จำกัด",
      branchCode: null,
      vendorHint: (agri[2] ?? "").trim(),
      explicitWorkspace: true,
      explicitBranch: false,
    };
  }
  const supthavee = /^(ทรัพย์ทวี|บจก\.?\s*ทรัพย์ทวี|supthavee|stv|st)(?:\s+([\s\S]*))?$/i.exec(raw);
  if (supthavee) {
    return {
      workspaceKey: "supthavee",
      entityCode: "SUPTHAVEE",
      entityFolder: "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด",
      branchCode: null,
      vendorHint: (supthavee[2] ?? "").trim(),
      explicitWorkspace: true,
      explicitBranch: false,
    };
  }
  const workspaceKey = (groupDefault || channelWorkspace || "supthavee").trim() || "supthavee";
  if (workspaceKey === "fnb") {
    return { workspaceKey, entityCode: "JASMINE_PLUS", entityFolder: "บริษัท จัสมิน พลัส จำกัด", branchCode: defaultBranchCode || null, vendorHint: raw, explicitWorkspace: false, explicitBranch: Boolean(defaultBranchCode) };
  }
  if (workspaceKey === "prop" || workspaceKey === "agri") {
    return { workspaceKey, entityCode: "LIMWONWIWAT", entityFolder: "บริษัท ลิ่มวรวิวัฒน์ จำกัด", branchCode: null, vendorHint: raw, explicitWorkspace: false, explicitBranch: false };
  }
  return {
    workspaceKey: "supthavee",
    entityCode: "SUPTHAVEE",
    entityFolder: "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด",
    branchCode: null,
    vendorHint: raw,
    explicitWorkspace: false,
    explicitBranch: false,
  };
}

async function groupAuthorized(groupId: string | null, channelCode?: string): Promise<{ ok: boolean; allowSlip: boolean; workspace: string | null; slipClosed: boolean; branchCode: string | null }> {
  if (!groupId) return { ok: false, allowSlip: false, workspace: null, slipClosed: false, branchCode: null };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_group_routings")
    .select("group_id, channel_code, is_internal_authorized, allow_slip_to_draft, default_workspace_key, default_branch_code")
    .eq("group_id", groupId)
    .order("is_internal_authorized", { ascending: false })
    .limit(10);
  const rows = rowsOf(loaded.data) as (BufferRow & { channel_code?: string; is_internal_authorized?: boolean; allow_slip_to_draft?: boolean; default_workspace_key?: string; default_branch_code?: string | null })[];
  const wanted = channelCode?.trim() || "";
  const row = (wanted ? rows.find((item) => String(item.channel_code ?? "") === wanted) : undefined)
    ?? rows.find((item) => item.is_internal_authorized === true)
    ?? rows[0];
  const ok = row?.is_internal_authorized === true;
  return {
    ok,
    allowSlip: ok && row?.allow_slip_to_draft !== false,
    workspace: row?.default_workspace_key ? String(row.default_workspace_key) : null,
    slipClosed: row != null && row.allow_slip_to_draft === false,
    branchCode: row?.default_branch_code ? String(row.default_branch_code).trim() || null : null,
  };
}

async function userAuthorized(userId: string | null, channelCode?: string): Promise<{ ok: boolean; workspace: string | null; branchCode: string | null }> {
  if (!userId) return { ok: false, workspace: null, branchCode: null };
  const owner = (await loadLineOaAccountUid()).trim();
  if (owner && owner === userId) return { ok: true, workspace: null, branchCode: null };
  const liff = await schemaAdmin()
    .schema("holding")
    .from("liff_user_registrations")
    .select("line_user_id, channel_code, is_active, approval_status, assigned_workspace, branch_code")
    .eq("line_user_id", userId)
    .limit(20);
  const approved = (rowsOf(liff.data) as (BufferRow & { channel_code?: string; is_active?: boolean; approval_status?: string; branch_code?: string | null })[])
    .filter((row) => row.is_active !== false && String(row.approval_status ?? "") === "APPROVED")
    .sort((left, right) => Number(String(right.channel_code ?? "") === String(channelCode ?? "")) - Number(String(left.channel_code ?? "") === String(channelCode ?? "")));
  if (approved[0]) return { ok: true, workspace: null, branchCode: approved[0].branch_code ? String(approved[0].branch_code).trim() || null : null };
  const staff = await schemaAdmin()
    .schema("fnb")
    .from("employees")
    .select("line_user_id, employment_status, is_active, primary_branch_code")
    .eq("line_user_id", userId)
    .limit(5);
  const employee = (rowsOf(staff.data) as { employment_status?: string; is_active?: boolean; primary_branch_code?: string | null }[])
    .find((row) => String(row.employment_status ?? "") === "ACTIVE" && row.is_active !== false);
  if (employee) return { ok: true, workspace: channelCode?.startsWith("FNB_") ? "fnb" : null, branchCode: employee.primary_branch_code ? String(employee.primary_branch_code).trim() || null : null };
  return { ok: false, workspace: null, branchCode: null };
}

async function capturePendingDirectUserForApproval(channelCode: string, userId: string | null, token: string, rawCommand: string): Promise<void> {
  if (!userId || !channelCode) return;
  if (!/^#(โอนจ่าย|ชำระค่าสินค้า|ชำระค่าบริการ)(?:\s|$)/i.test(rawCommand.trim())) return;
  try {
    const existing = await schemaAdmin()
      .schema("holding")
      .from("liff_user_registrations")
      .select("id")
      .eq("line_user_id", userId)
      .eq("channel_code", channelCode)
      .limit(1);
    if (rowsOf(existing.data).length > 0) return;
    let displayName = userId.slice(0, 12);
    try {
      const profile = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = profile.ok ? await profile.json() as { displayName?: string } : null;
      if (body?.displayName?.trim()) displayName = body.displayName.trim();
    } catch {
      /* keep the short user id */
    }
    await schemaAdmin().schema("holding").from("liff_user_registrations").insert({
      line_user_id: userId,
      channel_code: channelCode,
      display_name: displayName,
      approval_status: "PENDING",
      is_active: true,
      requested_note: rawCommand.trim().slice(0, 180),
    });
  } catch {
    /* silent capture must not reply in chat */
  }
}

async function bootstrapOwnerGroup(groupId: string | null, userId: string | null, channelCode: string): Promise<boolean> {
  if (!groupId || !userId) return false;
  const owner = (await loadLineOaAccountUid()).trim();
  if (!owner || owner !== userId) return false;
  const known = await schemaAdmin().from("line_known_groups").select("group_id, group_name").eq("group_id", groupId).limit(1);
  const row = rowsOf(known.data)[0];
  if (!row) return false;
  await schemaAdmin().schema("holding").from("line_group_routings").upsert(
    {
      channel_code: channelCode || "SUPTHAVEE_MAIN",
      group_id: groupId,
      group_label: String((row as { group_name?: string }).group_name ?? ""),
      is_internal_authorized: true,
      default_workspace_key: channelCode.startsWith("FNB_") ? "fnb" : channelCode.startsWith("PROP_") ? "prop" : channelCode.startsWith("AGRI_") ? "agri" : "supthavee",
      allow_slip_to_draft: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "channel_code,group_id" },
  );
  return true;
}

export async function isAuthorizedInternalLineSource(input: {
  groupId: string | null;
  userId: string | null;
  channelCode?: string;
  allowBootstrap?: boolean;
  requireSlipPermission?: boolean;
}): Promise<{ ok: boolean; workspace: string | null; branchCode?: string | null }> {
  const group = await groupAuthorized(input.groupId, input.channelCode);
  const slipBlocked = Boolean(input.requireSlipPermission && input.groupId && group.slipClosed);
  if (slipBlocked) return { ok: false, workspace: group.workspace, branchCode: group.branchCode };
  if (group.ok && (!input.requireSlipPermission || group.allowSlip)) return { ok: true, workspace: group.workspace, branchCode: group.branchCode };
  if (input.allowBootstrap && (await bootstrapOwnerGroup(input.groupId, input.userId, input.channelCode || "SUPTHAVEE_MAIN"))) {
    const again = await groupAuthorized(input.groupId, input.channelCode);
    if (input.requireSlipPermission && input.groupId && again.slipClosed) return { ok: false, workspace: again.workspace, branchCode: again.branchCode };
    return { ok: again.ok && (!input.requireSlipPermission || again.allowSlip), workspace: again.workspace, branchCode: again.branchCode };
  }
  const user = await userAuthorized(input.userId, input.channelCode);
  if (user.ok) return { ok: true, workspace: user.workspace, branchCode: user.branchCode };
  return { ok: false, workspace: group.workspace, branchCode: group.branchCode };
}

async function reply(token: string, replyToken: string, text: string): Promise<SystemLineOutcome> {
  const sent = await replyLineMessages(token, replyToken, [{ type: "text", text: text.slice(0, 4800) }]);
  return sent.ok
    ? { status: "REPLIED_OK", error: null }
    : { status: "FAILED", error: sent.errorMessage || sent.error || "ตอบ LINE ไม่สำเร็จ" };
}

async function listBuffers(channelCode: string, scope: string, kind: string): Promise<BufferRow[]> {
  const query = schemaAdmin()
    .schema("holding")
    .from("line_pending_media_buffers")
    .select("id, channel_code, chat_scope_key, source_group_id, sender_user_id, buffer_kind, line_message_id, pending_command_text, claimed_at, expires_at, created_at")
    .eq("channel_code", channelCode)
    .eq("chat_scope_key", scope)
    .eq("buffer_kind", kind);
  const loaded = await (query as unknown as {
    is: (column: string, value: null) => {
      gt: (column: string, value: string) => {
        order: (column: string, options?: { ascending?: boolean }) => {
          limit: (count: number) => Promise<{ data: unknown }>;
        };
      };
    };
  }).is("claimed_at", null).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(30);
  return rowsOf(loaded.data).reverse();
}

async function purgeExpiredBuffers(scope: string): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await (schemaAdmin().schema("holding").from("line_pending_media_buffers").delete().eq("chat_scope_key", scope) as unknown as {
      lt: (column: string, value: string) => Promise<unknown>;
    }).lt("expires_at", cutoff);
  } catch (error) {
    console.error("[line-slip-buffer] purge", error);
  }
}

async function findUnclaimedBufferByMessageId(messageId: string): Promise<BufferRow | null> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_pending_media_buffers")
    .select("id, line_message_id, claimed_at, created_at")
    .eq("line_message_id", messageId)
    .limit(8);
  return rowsOf(loaded.data).find((row) => !row.claimed_at) ?? null;
}

function createdAtMs(row: BufferRow): number {
  const ms = Date.parse(String(row.created_at ?? ""));
  return Number.isFinite(ms) ? ms : 0;
}

function imageSetIdOf(row: BufferRow): string | null {
  try {
    const parsed = JSON.parse(String(row.pending_command_text ?? "")) as { imageSetId?: string };
    return parsed.imageSetId ? String(parsed.imageSetId) : null;
  } catch {
    return null;
  }
}

function imageSetIndex(row: BufferRow): number | null {
  try {
    const parsed = JSON.parse(String(row.pending_command_text ?? "")) as { index?: number };
    return typeof parsed.index === "number" ? parsed.index : null;
  } catch {
    return null;
  }
}

function pickImages(rows: BufferRow[], userId: string | null, now: number): BufferRow[] {
  const fresh = rows.filter((row) => alive(row, now) && row.line_message_id);
  const mine = userId ? fresh.filter((row) => String(row.sender_user_id ?? "") === userId) : [];
  const pool = mine.length > 0 ? mine : fresh.filter((row) => now - createdAtMs(row) <= 3 * 60 * 1000);
  const newestFirst = pool.slice().sort((left, right) => createdAtMs(right) - createdAtMs(left));
  const burst: BufferRow[] = [];
  for (const row of newestFirst) {
    if (burst.length === 0) {
      burst.push(row);
      continue;
    }
    const newer = burst[burst.length - 1];
    const gap = createdAtMs(newer) - createdAtMs(row);
    const setId = imageSetIdOf(row);
    const sameSet = Boolean(setId && burst.some((item) => imageSetIdOf(item) === setId));
    if (!(sameSet || gap <= 60_000)) break;
    burst.push(row);
  }
  return burst
    .sort((left, right) => {
      const leftIndex = imageSetIndex(left);
      const rightIndex = imageSetIndex(right);
      if (leftIndex != null && rightIndex != null && leftIndex !== rightIndex) return leftIndex - rightIndex;
      return createdAtMs(left) - createdAtMs(right);
    })
    .slice(0, 10);
}

function extFromMime(mimeType: string): "pdf" | "png" | "webp" | "jpg" {
  const mime = mimeType.toLowerCase();
  if (mime.includes("application/pdf")) return "pdf";
  if (mime.includes("image/png")) return "png";
  if (mime.includes("image/webp")) return "webp";
  return "jpg";
}

async function downloadLine(token: string, messageId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const response = await fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const mimeType = response.headers.get("content-type") || "image/jpeg";
  return { buffer: Buffer.from(await response.arrayBuffer()), mimeType };
}

async function uploadSlip(buffer: Buffer, mimeType: string, index: number): Promise<{ path: string; url: string } | null> {
  const now = new Date();
  const yyyymm = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit" })
    .format(now)
    .replace("-", "")
    .slice(0, 6);
  const path = `${yyyymm}/lineslip_${Date.now()}_${index}.${extFromMime(mimeType)}`;
  const uploaded = await schemaAdmin().storage.from(BUCKET).upload(path, buffer, { contentType: mimeType || "image/jpeg", upsert: false });
  if (uploaded.error) return null;
  const url = schemaAdmin().storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  return url ? { path, url } : null;
}

function scoreName(needle: string, values: string[]): number {
  return values.map((value) => normalizeThaiVendorKeyword(value)).filter((key) => key.length >= 2).reduce((bestScore, key) => {
    if (key === needle) return Math.max(bestScore, 100);
    if (key.includes(needle) || needle.includes(key)) return Math.max(bestScore, Math.min(key.length, needle.length));
    return bestScore;
  }, 0);
}

async function matchVendor(workspaceKey: string, hint: string): Promise<{ id: string | null; name: string | null }> {
  if (hint.trim().length < 2) return { id: null, name: null };
  const needle = normalizeThaiVendorKeyword(hint);
  if (needle.length < 2) return { id: null, name: null };
  if (workspaceKey === "fnb" || workspaceKey === "prop" || workspaceKey === "agri") {
    const partners = await schemaAdmin()
      .schema("holding")
      .from("business_partners")
      .select("id, partner_name_th, nickname, allowed_workspaces, is_active")
      .eq("is_active", true)
      .limit(400);
    let best: { id: string; name: string; score: number } | null = null;
    for (const row of rowsOf(partners.data)) {
      const item = row as BufferRow & { partner_name_th?: string; nickname?: string; allowed_workspaces?: unknown };
      const allowed = Array.isArray(item.allowed_workspaces) ? item.allowed_workspaces.map((value) => String(value)) : String(item.allowed_workspaces ?? "").split(/[,|]/);
      if (!allowed.map((value) => value.trim()).includes(workspaceKey)) continue;
      const score = scoreName(needle, [String(item.partner_name_th ?? ""), String(item.nickname ?? "")]);
      if (score < 2) continue;
      if (!best || score > best.score) best = { id: String(item.id), name: String(item.partner_name_th || item.nickname || ""), score };
    }
    if (best) return { id: best.id, name: best.name };
    if (workspaceKey !== "fnb") return { id: null, name: null };
    const packs = await schemaAdmin().schema("fnb").from("item_vendor_packs").select("vendor_name").eq("is_active", true).limit(400);
    let packName: { name: string; score: number } | null = null;
    for (const row of rowsOf(packs.data)) {
      const name = String((row as { vendor_name?: string }).vendor_name ?? "");
      const score = scoreName(needle, [name]);
      if (score < 2) continue;
      if (!packName || score > packName.score) packName = { name, score };
    }
    return packName ? { id: null, name: packName.name } : { id: null, name: null };
  }
  if (workspaceKey !== "supthavee") return { id: null, name: null };
  const admin = createClient() as unknown as {
    from: (table: "contacts") => {
      select: (columns: string) => {
        eq: (column: "is_active", value: boolean) => {
          limit: (count: number) => Promise<{ data: { id: string; company_name: string | null; nickname: string | null; contact_roles?: string[] | null }[] | null }>;
        };
      };
    };
  };
  const loaded = await admin.from("contacts").select("id, company_name, nickname, contact_roles").eq("is_active", true).limit(800);
  const rows = Array.isArray(loaded.data) ? loaded.data : [];
  let best: { id: string; name: string; score: number } | null = null;
  for (const row of rows) {
    const company = String(row.company_name ?? "");
    const nick = String(row.nickname ?? "");
    const keys = [normalizeThaiVendorKeyword(company), normalizeThaiVendorKeyword(nick)].filter((key) => key.length >= 2);
    const nameScore = keys.reduce((bestScore, key) => {
      if (key === needle) return Math.max(bestScore, 100);
      if (key.includes(needle) || needle.includes(key)) return Math.max(bestScore, Math.min(key.length, needle.length));
      return bestScore;
    }, 0);
    if (nameScore < 2) continue;
    const roles = Array.isArray(row.contact_roles) ? row.contact_roles.map((role) => String(role)) : [];
    const score = nameScore + (roles.includes("Vendor") ? 20 : 0);
    if (!best || score > best.score) best = { id: String(row.id), name: company || nick, score };
  }
  if (best) return { id: best.id, name: best.name };
  const partners = await schemaAdmin()
    .schema("holding")
    .from("business_partners")
    .select("id, partner_name_th, nickname, allowed_workspaces, is_active")
    .eq("is_active", true)
    .limit(400);
  let partner: { id: string; name: string; score: number } | null = null;
  for (const row of rowsOf(partners.data)) {
    const item = row as BufferRow & { partner_name_th?: string; nickname?: string; allowed_workspaces?: unknown };
    const allowed = Array.isArray(item.allowed_workspaces) ? item.allowed_workspaces.map((value) => String(value)) : String(item.allowed_workspaces ?? "").split(/[,|]/);
    if (!allowed.map((value) => value.trim()).includes("supthavee")) continue;
    const score = scoreName(needle, [String(item.partner_name_th ?? ""), String(item.nickname ?? "")]);
    if (score < 2) continue;
    if (!partner || score > partner.score) partner = { id: String(item.id), name: String(item.partner_name_th || item.nickname || ""), score };
  }
  return partner ? { id: partner.id, name: partner.name } : { id: null, name: null };
}

async function existingDraft(transRef: string): Promise<string | null> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select("draft_no, trans_ref, status")
    .eq("trans_ref", transRef)
    .limit(5);
  const hit = rowsOf(loaded.data).find((row) => String((row as { status?: string }).status ?? "") !== "CANCELLED");
  return hit ? String((hit as { draft_no?: string }).draft_no ?? "") : null;
}

function slipDocPrefix(workspaceKey: string): string {
  if (workspaceKey === "supthavee") return "SLIP-STV";
  if (workspaceKey === "fnb") return "SLIP-FNB";
  if (workspaceKey === "prop") return "SLIP-PRP";
  if (workspaceKey === "agri") return "SLIP-AGR";
  return "SLIP-HLD";
}

function slipSeqOf(draftNo: string): number {
  const tail = String(draftNo ?? "").split("-").pop() || "";
  const seq = Number.parseInt(tail, 10);
  return Number.isFinite(seq) ? seq : 0;
}

async function allocateUniqueSlipDraftNo(workspaceKey: string, transferDate: string, legalEntityId: string | null): Promise<{ prefix: string; yymm: string; seq: number; draftNo: string }> {
  const prefix = slipDocPrefix(workspaceKey);
  const yymm = `${transferDate.slice(2, 4) || "00"}${transferDate.slice(5, 7) || "00"}`;
  const candidate = await nextHoldingDocumentNo(workspaceKey, prefix, transferDate, legalEntityId).catch(() => "");
  const admin = createClient() as unknown as {
    schema: (name: "holding") => {
      from: (table: "line_payment_slip_drafts") => {
        select: (columns: string) => {
          like: (column: string, pattern: string) => {
            order: (column: string, options?: { ascending?: boolean }) => {
              limit: (count: number) => Promise<{ data: { draft_no?: string }[] | null }>;
            };
          };
        };
      };
    };
  };
  const loaded = await admin
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select("draft_no")
    .like("draft_no", `${prefix}-${yymm}-%`)
    .order("draft_no", { ascending: false })
    .limit(1);
  const latest = Array.isArray(loaded.data) ? String(loaded.data[0]?.draft_no ?? "") : "";
  const maxExistingSeq = slipSeqOf(latest);
  const candidateSeq = candidate.startsWith(`${prefix}-${yymm}-`) ? slipSeqOf(candidate) : 0;
  const seq = Math.max(candidateSeq > maxExistingSeq + 1 ? 0 : candidateSeq, maxExistingSeq + 1, 1);
  return { prefix, yymm, seq, draftNo: `${prefix}-${yymm}-${String(seq).padStart(4, "0")}` };
}

function branchFromMemo(memo: string): string | null {
  const raw = memo.toLowerCase();
  if (/lc-hdy|หาดใหญ่|เพชรเกษม|00001/.test(raw)) return "LC-HDY";
  if (/lc-psu|\bpsu\b|ทุ่งรี|โรงช้าง|00002/.test(raw)) return "LC-PSU";
  if (/ct-kln|คลองแงะ/.test(raw)) return "CT-KLN";
  if (/ct-bnp|บ้านพรุ/.test(raw)) return "CT-BNP";
  if (/ct-nmm|นาหม่อม/.test(raw)) return "CT-NMM";
  return null;
}

function cleanMemoLabel(memo: string, workspaceKey?: string): string {
  const branchWords = workspaceKey === "supthavee"
    ? /LC-HDY|LC-PSU|CT-KLN|CT-BNP|CT-NMM/gi
    : /LC-HDY|LC-PSU|CT-KLN|CT-BNP|CT-NMM|หาดใหญ่|เพชรเกษม|ทุ่งรี|โรงช้าง|คลองแงะ|บ้านพรุ|นาหม่อม|\bPSU\b|00001|00002/gi;
  return memo
    .replace(/^(ชำระค่าสินค้า|ชำระค่าบริการ|โอนจ่าย)\s*/i, "")
    .replace(branchWords, "")
    .replace(/\b20\d{2}[-_/]?\d{2}(?:[-_/]?\d{2})?\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

type CompanyBankRow = {
  id: string;
  source: "holding" | "public";
  workspaceKey: string | null;
  branchCode: string | null;
  bankCode: string | null;
  bankName: string | null;
  accountNo: string | null;
};

type ResolvedSender = {
  workspaceKey: string;
  entityCode: string;
  entityFolder: string;
  branchCode: string | null;
  paidFromBankAccountId: string | null;
  note: string;
  accountHint: string;
};

type PreparedSlip = {
  messageId: string;
  buffer: Buffer;
  mimeType: string;
  path: string;
  url: string;
  ocr: TransferSlipOcr | null;
} | null;

type BatchLine = {
  ok: boolean;
  skipped: string | null;
  failed: string | null;
  draftNo: string;
  amount: number;
  branchCode: string | null;
  accountHint: string;
  workspaceKey: string;
  folderPath: string;
  fileName: string;
  link: string;
  driveLabel: string;
  vendorName: string;
};

const SLIP_MARKS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];

function holdingUuid(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? raw : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function claimBuffer(id: string): Promise<boolean> {
  const claimed = await (schemaAdmin().schema("holding").from("line_pending_media_buffers").update({ claimed_at: new Date().toISOString() }).eq("id", id) as unknown as {
    is: (column: string, value: null) => {
      select: (columns: string) => Promise<{ data: unknown }>;
    };
  }).is("claimed_at", null).select("id");
  return Array.isArray(claimed.data) && claimed.data.length > 0;
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next(): Promise<void> {
    const index = cursor;
    cursor += 1;
    if (index >= items.length) return;
    results[index] = await worker(items[index], index);
    await next();
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()));
  return results;
}

function senderBankBonus(senderBank: string | null | undefined, row: CompanyBankRow): number {
  const text = String(senderBank ?? "").toLowerCase();
  if (!text.trim()) return 0;
  const hay = `${row.bankCode ?? ""} ${row.bankName ?? ""}`.toLowerCase();
  const pairs: Array<[RegExp, RegExp]> = [
    [/กสิกร|kbank/, /กสิกร|kbank/],
    [/กรุงไทย|\bktb\b/, /กรุงไทย|\bktb\b/],
    [/ไทยพาณิชย์|\bscb\b/, /ไทยพาณิชย์|\bscb\b/],
    [/กรุงเทพ|\bbbl\b/, /กรุงเทพ|\bbbl\b/],
    [/ยูโอบี|\buob\b/, /ยูโอบี|\buob\b/],
  ];
  return pairs.some(([left, right]) => left.test(text) && right.test(hay)) ? 5 : 0;
}

function workspaceProfile(workspaceKey: string): { entityCode: string; entityFolder: string } {
  if (workspaceKey === "fnb") return { entityCode: "JASMINE_PLUS", entityFolder: "บริษัท จัสมิน พลัส จำกัด" };
  if (workspaceKey === "prop" || workspaceKey === "agri") return { entityCode: "LIMWONWIWAT", entityFolder: "บริษัท ลิ่มวรวิวัฒน์ จำกัด" };
  return { entityCode: "SUPTHAVEE", entityFolder: "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด" };
}

async function loadCompanyBankDirectory(): Promise<CompanyBankRow[]> {
  const holding = await schemaAdmin().schema("holding").from("bank_accounts").select("id, workspace_key, branch_code, bank_code, bank_name, account_no").eq("is_active", true).limit(400);
  const rows: CompanyBankRow[] = rowsOf(holding.data).flatMap((row) => {
    const item = row as BufferRow & { workspace_key?: string; branch_code?: string; bank_code?: string; bank_name?: string; account_no?: string };
    const id = holdingUuid(String(item.id ?? ""));
    if (!id) return [];
    return [{
      id,
      source: "holding" as const,
      workspaceKey: item.workspace_key ? String(item.workspace_key) : null,
      branchCode: item.branch_code ? String(item.branch_code) : null,
      bankCode: item.bank_code ? String(item.bank_code) : null,
      bankName: item.bank_name ? String(item.bank_name) : null,
      accountNo: item.account_no ? String(item.account_no) : null,
    }];
  });
  try {
    const admin = createClient() as unknown as {
      from: (table: "mst_bank_accounts") => {
        select: (columns: string) => {
          eq: (column: "is_active", value: boolean) => {
            limit: (count: number) => Promise<{ data: { id: string; bank_name: string | null; account_no: string | null }[] | null }>;
          };
        };
      };
    };
    const loaded = await admin.from("mst_bank_accounts").select("id, bank_name, account_no").eq("is_active", true).limit(200);
    for (const row of loaded.data ?? []) {
      if (!row.id) continue;
      rows.push({
        id: String(row.id),
        source: "public",
        workspaceKey: "supthavee",
        branchCode: null,
        bankCode: null,
        bankName: row.bank_name,
        accountNo: row.account_no,
      });
    }
  } catch (error) {
    console.warn("[loadCompanyBankDirectory][public]", error instanceof Error ? error.message : error);
  }
  return rows;
}

function resolveSenderBankAccount(ocr: TransferSlipOcr | null, route: SlipRoute, directory: CompanyBankRow[]): ResolvedSender {
  let best: { row: CompanyBankRow; score: number } | null = null;
  for (const row of directory) {
    const mask = scoreMaskedAccountMatch(row.accountNo, ocr?.senderAccount);
    if (mask <= 0) continue;
    const score = mask + senderBankBonus(ocr?.senderBank, row);
    if (!best || score > best.score || (score === best.score && row.source === "holding" && best.row.source !== "holding")) best = { row, score };
  }
  let workspaceKey = route.workspaceKey;
  let entityCode = route.entityCode;
  let entityFolder = route.entityFolder;
  let branchCode = route.branchCode;
  let paidFromBankAccountId: string | null = null;
  const notes: string[] = [];
  if (ocr?.senderAccount) notes.push(`บัญชีผู้โอน ${ocr.senderAccount}`);
  if (ocr?.senderName) notes.push(`ชื่อผู้โอน ${ocr.senderName}`);
  if (best?.row.source === "holding") {
    paidFromBankAccountId = best.row.id;
    if (!route.explicitBranch && best.row.branchCode) branchCode = best.row.branchCode;
    if (!route.explicitWorkspace && best.row.workspaceKey) {
      workspaceKey = best.row.workspaceKey;
      const profile = workspaceProfile(workspaceKey);
      entityCode = profile.entityCode;
      entityFolder = profile.entityFolder;
    }
    notes.push(`จับคู่สมุดบัญชีโฮลดิ้ง ${best.row.accountNo || best.row.id}${branchCode ? ` สาขา ${branchCode}` : ""}`);
  } else if (best) {
    notes.push(`จับคู่บัญชีทรัพย์ทวี ${best.row.bankName || ""} ${best.row.accountNo || ""}`.trim());
    if (!route.explicitWorkspace) {
      workspaceKey = "supthavee";
      entityCode = "SUPTHAVEE";
      entityFolder = "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด";
      branchCode = null;
    }
  } else if (!route.explicitWorkspace && !route.explicitBranch) {
    const sender = ocr?.senderName || "";
    if (/ทรัพย์ทวี|supthavee/i.test(sender)) {
      workspaceKey = "supthavee";
      entityCode = "SUPTHAVEE";
      entityFolder = "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด";
      branchCode = null;
      notes.push("ระบุบริษัทจากชื่อผู้โอนสลิป SUPTHAVEE");
    } else if (/จัสมิน\s*พลัส|jasmine\s*plus/i.test(sender)) {
      workspaceKey = "fnb";
      entityCode = "JASMINE_PLUS";
      entityFolder = "บริษัท จัสมิน พลัส จำกัด";
    } else if (/ลิ่มวรวิวัฒน์|limworawiwat|limwonwiwat/i.test(sender)) {
      entityCode = "LIMWONWIWAT";
      entityFolder = "บริษัท ลิ่มวรวิวัฒน์ จำกัด";
      workspaceKey = route.workspaceKey === "agri" ? "agri" : "prop";
      branchCode = null;
    }
  }
  return {
    workspaceKey,
    entityCode,
    entityFolder,
    branchCode,
    paidFromBankAccountId,
    note: notes.join(" · "),
    accountHint: compactAccountHint(ocr?.senderAccount || best?.row.accountNo || ""),
  };
}

async function fillBranchFallback(resolved: ResolvedSender, ocr: TransferSlipOcr | null): Promise<ResolvedSender> {
  let branchCode = resolved.branchCode;
  let note = resolved.note;
  if (resolved.workspaceKey === "fnb" && !branchCode) {
    branchCode = branchFromMemo(ocr?.memo || "");
    if (branchCode) note = [note, `สาขาจากบันทึกสลิป ${branchCode}`].filter(Boolean).join(" · ");
  }
  let paidFromBankAccountId = resolved.paidFromBankAccountId;
  if (!paidFromBankAccountId && resolved.workspaceKey === "fnb" && branchCode) {
    const branchBank = await schemaAdmin().schema("fnb").from("branches").select("default_bank_account_id").eq("branch_code", branchCode).maybeSingle();
    paidFromBankAccountId = holdingUuid(String((branchBank.data as { default_bank_account_id?: string | null } | null)?.default_bank_account_id ?? ""));
    if (paidFromBankAccountId) note = [note, `สำรองบัญชีสาขา ${branchCode}`].filter(Boolean).join(" · ");
  }
  return { ...resolved, branchCode, paidFromBankAccountId, note };
}

function foldVendorLabel(value: string): string {
  return value.replace(/\s+/g, "").replace(/\./g, "").replace(/^(ชำระค่าสินค้า|ชำระค่าบริการ|โอนจ่าย|ร้าน)/, "").toLowerCase();
}

function slipLabel(route: SlipRoute, ocr: TransferSlipOcr | null, vendorName: string | null, index: number, total: number, workspaceKey?: string): string {
  const hints = route.vendorHint.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  if (total === 1 && hints.length >= 1 && hints[0]) return route.vendorHint.trim();
  if (hints.length === total && hints[index]) return hints[index];
  const sharedHint = hints.length === 1 ? hints[0] : "";
  const memoClean = cleanMemoLabel(ocr?.memo || "", workspaceKey || route.workspaceKey);
  if (sharedHint && memoClean) {
    const hintFold = foldVendorLabel(sharedHint);
    const memoFold = foldVendorLabel(memoClean);
    if (hintFold && memoFold && (hintFold.includes(memoFold) || memoFold.includes(hintFold))) {
      return hintFold.length >= memoFold.length ? sharedHint : memoClean;
    }
    return memoClean.toLowerCase().includes(sharedHint.toLowerCase()) ? memoClean : `${sharedHint}_${memoClean}`;
  }
  return memoClean || sharedHint || vendorName || ocr?.payeeName || "รายการ";
}

function amountFileSuffix(amount: number): string {
  const rounded = Math.round((Number(amount) || 0) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function disambiguateBatchFileName(used: Map<string, Set<string>>, folderKey: string, fileName: string, amount: number): string {
  const names = used.get(folderKey) ?? new Set<string>();
  used.set(folderKey, names);
  if (!names.has(fileName)) {
    names.add(fileName);
    return fileName;
  }
  const dot = fileName.lastIndexOf(".");
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : "";
  const withAmount = `${base}_${amountFileSuffix(amount)}${ext}`;
  if (!names.has(withAmount)) {
    names.add(withAmount);
    return withAmount;
  }
  let seq = 2;
  let candidate = `${base}_${amountFileSuffix(amount)}_${seq}${ext}`;
  while (names.has(candidate)) {
    seq += 1;
    candidate = `${base}_${amountFileSuffix(amount)}_${seq}${ext}`;
  }
  names.add(candidate);
  return candidate;
}

function primaryDraftLink(base: string, id: string, route: SlipRoute): string {
  if (!id) return "";
  if (route.workspaceKey === "fnb") return `${base}/fnb/procurement?slip_draft=${id}`;
  if (route.targetDocKind === "EXPENSE") return `${base}/expenses/create?tab=ocr&slip_draft=${id}`;
  return `${base}/purchases/manual-receipt?slip_draft=${id}`;
}

function bankCaption(branchCode: string | null, accountHint: string, workspaceKey?: string): string {
  if (branchCode && accountHint) return `${branchCode} (${accountHint})`;
  if (branchCode) return branchCode;
  if (!accountHint) return "";
  if (workspaceKey === "supthavee") return `ทรัพย์ทวี (${accountHint})`;
  if (workspaceKey === "fnb") return `จัสมิน พลัส (${accountHint})`;
  if (workspaceKey === "prop" || workspaceKey === "agri") return `ลิ่มวรวิวัฒน์ (${accountHint})`;
  return `(${accountHint})`;
}

async function buildBatchDrafts(input: {
  token: string;
  replyToken: string;
  channelCode: string;
  userId: string | null;
  groupId: string | null;
  route: SlipRoute;
  messageIds: string[];
}): Promise<SystemLineOutcome> {
  const messageIds = input.messageIds.slice(0, 10);
  const directory = await loadCompanyBankDirectory();
  const driveConfig = await loadGoogleDriveSlipConfig();
  const prepared = await mapLimit(messageIds, 4, async (messageId, index): Promise<PreparedSlip> => {
    const file = await downloadLine(input.token, messageId);
    if (!file) return null;
    const stored = await uploadSlip(file.buffer, file.mimeType, index + 1);
    if (!stored) return null;
    const ocr = await runSystemTransferSlipOcr({ mimeType: file.mimeType, base64Data: file.buffer.toString("base64") }).catch(() => null);
    return { messageId, buffer: file.buffer, mimeType: file.mimeType, path: stored.path, url: stored.url, ocr };
  });
  if (prepared.every((item) => !item)) return reply(input.token, input.replyToken, "รับรูปสลิปไม่สำเร็จ กรุณาส่งรูปอีกครั้งครับ");
  const seenRefs = new Set<string>();
  const usedNames = new Map<string, Set<string>>();
  const existingNames = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select("entity_code,branch_code,transfer_date,drive_file_name")
    .neq("status", "CANCELLED")
    .order("created_at", { ascending: false })
    .limit(200);
  for (const row of rowsOf(existingNames.data)) {
    const rec = row as { entity_code?: string | null; branch_code?: string | null; transfer_date?: string | null; drive_file_name?: string | null };
    const fileName = String(rec.drive_file_name ?? "").trim();
    if (!fileName) continue;
    const folderKey = `${String(rec.entity_code ?? "")}|${String(rec.branch_code ?? "")}|${String(rec.transfer_date ?? "").slice(0, 7)}`;
    const names = usedNames.get(folderKey) ?? new Set<string>();
    names.add(fileName);
    usedNames.set(folderKey, names);
  }
  const entityIds = new Map<string, string | null>();
  const lines: BatchLine[] = [];
  for (let index = 0; index < prepared.length; index += 1) {
    const item = prepared[index];
    if (!item) {
      lines.push({ ok: false, skipped: null, failed: `ใบที่ ${index + 1} ดาวน์โหลดไม่สำเร็จ`, draftNo: "", amount: 0, branchCode: null, accountHint: "", workspaceKey: input.route.workspaceKey, folderPath: "", fileName: "", link: "", driveLabel: "", vendorName: "" });
      continue;
    }
    const ref = item.ocr?.transRef?.trim() || "";
    if (ref) {
      const prior = seenRefs.has(ref) ? "ในชุดนี้" : await existingDraft(ref);
      if (prior) {
        lines.push({ ok: false, skipped: `ข้ามสลิปซ้ำ ${ref} (${prior})`, failed: null, draftNo: "", amount: item.ocr?.amount ?? 0, branchCode: null, accountHint: compactAccountHint(item.ocr?.senderAccount), workspaceKey: input.route.workspaceKey, folderPath: "", fileName: "", link: "", driveLabel: "", vendorName: "" });
        seenRefs.add(ref);
        continue;
      }
      seenRefs.add(ref);
    }
    const resolved = await fillBranchFallback(resolveSenderBankAccount(item.ocr, input.route, directory), item.ocr);
    const transferDate = item.ocr?.transferDate || bangkokTodayIso();
    const amount = item.ocr?.amount ?? 0;
    const vendor = await matchVendor(resolved.workspaceKey, input.route.vendorHint || item.ocr?.payeeName || "");
    const labelHint = slipLabel(input.route, item.ocr, vendor.name, index, prepared.length, resolved.workspaceKey);
    if (!entityIds.has(resolved.entityCode)) {
      const entity = await schemaAdmin().schema("holding").from("legal_entities").select("id").eq("entity_code", resolved.entityCode).limit(1);
      entityIds.set(resolved.entityCode, String((rowsOf(entity.data)[0] as { id?: string } | undefined)?.id ?? "") || null);
    }
    const legalEntityId = entityIds.get(resolved.entityCode) ?? null;
    const rawName = buildSlipDriveFileName(driveConfig, {
      transferDateIso: transferDate,
      transferTime: item.ocr?.transferTime ?? null,
      labelHint,
      amount,
      transRef: item.ocr?.transRef ?? null,
      ext: extFromMime(item.mimeType),
    });
    const fileName = disambiguateBatchFileName(usedNames, `${resolved.entityCode}|${resolved.branchCode || ""}|${transferDate.slice(0, 7)}`, rawName, amount);
    const alloc = await allocateUniqueSlipDraftNo(resolved.workspaceKey, transferDate, legalEntityId);
    let draftNo = alloc.draftNo;
    let id = "";
    let savedDraft = false;
    let insertError = "";
    const insertAdmin = createClient() as unknown as {
      schema: (name: "holding") => {
        from: (table: "line_payment_slip_drafts") => {
          insert: (row: Record<string, unknown>) => {
            select: (columns: string) => {
              maybeSingle: () => Promise<{ data: { id?: string; draft_no?: string } | null; error: { code?: string; message?: string } | null }>;
            };
          };
        };
      };
    };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const inserted = await insertAdmin.schema("holding").from("line_payment_slip_drafts").insert({
        draft_no: draftNo,
        channel_code: input.channelCode,
        workspace_key: resolved.workspaceKey,
        legal_entity_id: legalEntityId,
        entity_code: resolved.entityCode,
        target_doc_kind: input.route.targetDocKind,
        branch_code: resolved.branchCode,
        source_group_id: input.groupId,
        sender_line_user_id: input.userId,
        raw_command_text: input.route.rawCommandText || "#โอนจ่าย",
        vendor_hint: labelHint,
        matched_contact_id: vendor.id,
        matched_vendor_name: vendor.name,
        transfer_date: transferDate,
        transfer_time: item.ocr?.transferTime ?? null,
        slip_amount: amount,
        trans_ref: item.ocr?.transRef ?? null,
        sender_bank: item.ocr?.senderBank ? item.ocr.senderBank.slice(0, 80) : null,
        payee_name: item.ocr?.payeeName ?? null,
        payee_account: item.ocr?.payeeAccount ?? null,
        slip_memo: item.ocr?.memo ?? null,
        notes: resolved.note || null,
        paid_from_bank_account_id: resolved.paidFromBankAccountId,
        slip_storage_bucket: BUCKET,
        slip_storage_paths: [item.path],
        slip_image_urls: [item.url],
        drive_sync_status: "PENDING_CONFIG",
        drive_file_id: null,
        drive_file_url: null,
        drive_file_name: fileName,
        drive_folder_path: null,
        drive_last_error: null,
        status: "DRAFT_PENDING_BILL",
      }).select("id, draft_no").maybeSingle();
      if (!inserted.error) {
        id = String(inserted.data?.id ?? "");
        draftNo = String(inserted.data?.draft_no ?? draftNo);
        savedDraft = true;
        break;
      }
      insertError = inserted.error.message || "บันทึกร่างไม่สำเร็จ";
      const duplicate = inserted.error.code === "23505" || /line_payment_slip_drafts_draft_no_key|duplicate key/i.test(insertError);
      if (!duplicate) break;
      if (ref) {
        const prior = await existingDraft(ref);
        if (prior) {
          lines.push({ ok: false, skipped: `ข้ามสลิปซ้ำ ${ref} (${prior})`, failed: null, draftNo: "", amount, branchCode: resolved.branchCode, accountHint: resolved.accountHint, workspaceKey: resolved.workspaceKey, folderPath: "", fileName: "", link: "", driveLabel: "", vendorName: vendor.name || "" });
          savedDraft = false;
          insertError = "";
          break;
        }
      }
      if (attempt === 5) {
        draftNo = `${alloc.prefix}-${alloc.yymm}-${String(alloc.seq).padStart(4, "0")}-${String(Date.now()).slice(-3)}`;
        const last = await insertAdmin.schema("holding").from("line_payment_slip_drafts").insert({
          draft_no: draftNo,
          channel_code: input.channelCode,
          workspace_key: resolved.workspaceKey,
          legal_entity_id: legalEntityId,
          entity_code: resolved.entityCode,
          target_doc_kind: input.route.targetDocKind,
          branch_code: resolved.branchCode,
          source_group_id: input.groupId,
          sender_line_user_id: input.userId,
          raw_command_text: input.route.rawCommandText || "#โอนจ่าย",
          vendor_hint: labelHint,
          matched_contact_id: vendor.id,
          matched_vendor_name: vendor.name,
          transfer_date: transferDate,
          transfer_time: item.ocr?.transferTime ?? null,
          slip_amount: amount,
          trans_ref: item.ocr?.transRef ?? null,
          sender_bank: item.ocr?.senderBank ? item.ocr.senderBank.slice(0, 80) : null,
          payee_name: item.ocr?.payeeName ?? null,
          payee_account: item.ocr?.payeeAccount ?? null,
          slip_memo: item.ocr?.memo ?? null,
          notes: resolved.note || null,
          paid_from_bank_account_id: resolved.paidFromBankAccountId,
          slip_storage_bucket: BUCKET,
          slip_storage_paths: [item.path],
          slip_image_urls: [item.url],
          drive_sync_status: "PENDING_CONFIG",
          drive_file_id: null,
          drive_file_url: null,
          drive_file_name: fileName,
          drive_folder_path: null,
          drive_last_error: null,
          status: "DRAFT_PENDING_BILL",
        }).select("id, draft_no").maybeSingle();
        if (!last.error) {
          id = String(last.data?.id ?? "");
          draftNo = String(last.data?.draft_no ?? draftNo);
          savedDraft = true;
        } else {
          insertError = last.error.message || insertError;
        }
        break;
      }
      alloc.seq += 1;
      draftNo = `${alloc.prefix}-${alloc.yymm}-${String(alloc.seq).padStart(4, "0")}`;
    }
    if (!savedDraft) {
      if (insertError) {
        lines.push({ ok: false, skipped: null, failed: `${draftNo}: ${insertError}`, draftNo, amount, branchCode: resolved.branchCode, accountHint: resolved.accountHint, workspaceKey: resolved.workspaceKey, folderPath: "", fileName, link: "", driveLabel: "", vendorName: vendor.name || "" });
      }
      continue;
    }
    if (!id) {
      const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").select("id, draft_no").eq("draft_no", draftNo).limit(1);
      id = String((rowsOf(saved.data)[0] as { id?: string } | undefined)?.id ?? "");
    }
    const drive = await archiveSlipToGoogleDrive({
      buffer: item.buffer,
      mimeType: item.mimeType,
      fileName,
      entityCode: resolved.entityCode,
      workspaceKey: resolved.workspaceKey,
      branchCode: resolved.branchCode,
      transferDateIso: transferDate,
    });
    if (id) {
      await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
        drive_sync_status: drive.status,
        drive_file_id: drive.fileId,
        drive_file_url: drive.fileUrl,
        drive_file_name: drive.finalFileName || fileName,
        drive_folder_path: drive.folderPath,
        drive_last_error: drive.error,
        updated_at: new Date().toISOString(),
      }).eq("id", id);
    }
    const base = resolveCanonicalProductionBaseUrl() || "https://supthavee-erp.vercel.app";
    const linkRoute = { ...input.route, workspaceKey: resolved.workspaceKey };
    lines.push({
      ok: true,
      skipped: null,
      failed: null,
      draftNo,
      amount,
      branchCode: resolved.branchCode,
      accountHint: resolved.accountHint,
      workspaceKey: resolved.workspaceKey,
      folderPath: drive.folderPath,
      fileName: drive.finalFileName || fileName,
      link: primaryDraftLink(base, id, linkRoute),
      driveLabel: drive.status === "SYNCED" ? "ขึ้น Google Drive แล้ว" : drive.status === "PENDING_CONFIG" ? "รอตั้ง Google Drive" : "Google Drive ไม่สำเร็จ",
      vendorName: vendor.name || labelHint,
    });
  }
  const savedLines = lines.filter((line) => line.ok);
  const baht = (amount: number) => amount.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (messageIds.length === 1) {
    const only = lines[0];
    if (only?.ok) {
      const bank = bankCaption(only.branchCode, only.accountHint, only.workspaceKey);
      const extra = only.link.includes("/purchases/manual-receipt")
        ? `\nOCR: ${only.link.replace("/purchases/manual-receipt", "/dashboard/procurement/goods-receipt")}`
        : "";
      const draftId = only.link.match(/slip_draft=([^&\s]+)/)?.[1] || "";
      const replyBase = resolveCanonicalProductionBaseUrl() || "https://supthavee-erp.vercel.app";
      const service = input.route.workspaceKey === "supthavee" && String(input.route.rawCommandText || "").trim().startsWith("#ชำระค่าบริการ") && draftId
        ? `\nบันทึกค่าบริการ/ค่าใช้จ่าย: ${replyBase}/expenses/create?tab=ocr&slip_draft=${draftId}`
        : "";
      return reply(input.token, input.replyToken, `📝 ร่าง ${only.draftNo}\nคู่ค้า: ${only.vendorName || "ยังไม่จับคู่"}\nยอด: ${baht(only.amount)} บาท${bank ? `\n🏦 บัญชีโอน: ${bank}` : ""}\n${only.driveLabel}\n☁️ Google Drive: ${[only.folderPath, only.fileName].filter(Boolean).join(" / ")}${only.link ? `\n🔗 ${only.link}` : ""}${extra}${service}`);
    }
    return reply(input.token, input.replyToken, only?.skipped || only?.failed || "บันทึกร่างสลิปไม่สำเร็จ");
  }
  const sum = savedLines.reduce((total, line) => total + line.amount, 0);
  const body = lines.map((line, index) => {
    const mark = SLIP_MARKS[index] || `${index + 1}.`;
    if (line.skipped) return `${mark} ${line.skipped}`;
    if (!line.ok) return `${mark} ${line.failed || "ไม่สำเร็จ"}`;
    const bank = bankCaption(line.branchCode, line.accountHint, line.workspaceKey);
    return `${mark} ${line.draftNo}${bank ? ` · ${bank}` : ""} · ${baht(line.amount)} บ.\n☁️ ${[line.folderPath, line.fileName].filter(Boolean).join(" / ")}${line.link ? `\n🔗 ${line.link}` : ""}`;
  }).join("\n");
  return reply(input.token, input.replyToken, `📦 สรุปนำเข้าสลิปชุด ${messageIds.length} ใบ (สำเร็จ ${savedLines.length} ใบ · ยอดรวม ${baht(sum)} บาท)\n${body}`);
}

export async function executeSlipToDraftCommand(input: {
  channelCode: string;
  token: string;
  replyToken: string;
  text: string;
  userId: string | null;
  groupId: string | null;
  workspaceKey: string;
  quotedMessageId?: string | null;
}): Promise<SystemLineOutcome> {
  const parsed = parseSlipCommand(input.text);
  if (!parsed) return { status: "SKIPPED", error: null };
  const auth = await isAuthorizedInternalLineSource({
    groupId: input.groupId,
    userId: input.userId,
    channelCode: input.channelCode,
    allowBootstrap: true,
    requireSlipPermission: true,
  });
  if (!auth.ok) {
    if (!input.groupId) await capturePendingDirectUserForApproval(input.channelCode, input.userId, input.token, input.text);
    return { status: "SKIPPED", error: null };
  }
  const route: SlipRoute = {
    ...routeSlipTarget(parsed.rest, auth.workspace, input.workspaceKey, auth.branchCode),
    targetDocKind: parsed.targetDocKind,
    rawCommandText: input.text.trim() || "#โอนจ่าย",
  };
  const scope = scopeKey(input.groupId, input.userId);
  const quotedId = input.quotedMessageId?.trim() || "";
  if (quotedId) {
    const quoted = await findUnclaimedBufferByMessageId(quotedId);
    if (quoted?.id) await claimBuffer(quoted.id);
    return buildBatchDrafts({
      token: input.token,
      replyToken: input.replyToken,
      channelCode: input.channelCode,
      userId: input.userId,
      groupId: input.groupId,
      route,
      messageIds: [quotedId],
    });
  }
  const now = Date.now();
  let images = pickImages(await listBuffers(input.channelCode, scope, "IMAGE_WAITING_CMD"), input.userId, now);
  if (images.length === 0) {
    await sleep(500);
    images = pickImages(await listBuffers(input.channelCode, scope, "IMAGE_WAITING_CMD"), input.userId, Date.now());
  }
  if (images.length === 0) {
    await schemaAdmin().schema("holding").from("line_pending_media_buffers").insert({
      channel_code: input.channelCode,
      chat_scope_key: scope,
      source_group_id: input.groupId?.trim() || null,
      sender_user_id: input.userId?.trim() || "group_member",
      buffer_kind: "CMD_WAITING_IMAGE",
      pending_command_text: parkedCommand(route),
      expires_at: new Date(now + 10 * 60 * 1000).toISOString(),
    });
    void purgeExpiredBuffers(scope);
    const label = parsed.verb === "โอนจ่าย" ? "#โอนจ่าย" : `#${parsed.verb}`;
    return reply(input.token, input.replyToken, `📥 รับคำสั่ง ${label} (${route.vendorHint || "ทั่วไป"}) แล้ว — กรุณาส่งรูปสลิปโอนเงินตามมาภายใน 10 นาทีครับ`);
  }
  const messageIds: string[] = [];
  for (const image of images) {
    if (!image.id || !image.line_message_id) continue;
    if (await claimBuffer(image.id)) messageIds.push(String(image.line_message_id));
  }
  if (messageIds.length === 0) return { status: "SKIPPED", error: null };
  return buildBatchDrafts({
    token: input.token,
    replyToken: input.replyToken,
    channelCode: input.channelCode,
    userId: input.userId,
    groupId: input.groupId,
    route,
    messageIds,
  });
}

function imageFile(type: string | null, fileName: string | null): boolean {
  if (type === "image") return true;
  if (type !== "file") return false;
  return /\.(pdf|png|jpe?g|webp|heic|heif)$/i.test(fileName || "");
}

export async function bufferIncomingLineMediaIfAuthorized(input: {
  channelCode: string;
  token: string;
  replyToken: string | null;
  messageId: string | null;
  messageType: string | null;
  fileName?: string | null;
  userId: string | null;
  groupId: string | null;
  workspaceKey: string;
  imageSet?: { id?: string; index?: number; total?: number } | null;
  deferWaitingCommandClaim?: boolean;
}): Promise<SystemLineOutcome> {
  if (!imageFile(input.messageType, input.fileName ?? null) || !input.messageId) return { status: "SKIPPED", error: null };
  const scope = scopeKey(input.groupId, input.userId);
  const now = Date.now();
  const auth = await isAuthorizedInternalLineSource({
    groupId: input.groupId,
    userId: input.userId,
    channelCode: input.channelCode,
    requireSlipPermission: true,
  });
  if (!auth.ok) return { status: "SKIPPED", error: null };
  const inserted = await schemaAdmin().schema("holding").from("line_pending_media_buffers").insert({
    channel_code: input.channelCode,
    chat_scope_key: scope,
    source_group_id: input.groupId?.trim() || null,
    sender_user_id: input.userId?.trim() || "group_member",
    line_message_id: input.messageId,
    buffer_kind: "IMAGE_WAITING_CMD",
    pending_command_text: input.imageSet?.id ? JSON.stringify({ imageSetId: input.imageSet.id, index: input.imageSet.index ?? null, total: input.imageSet.total ?? null }) : "",
    expires_at: new Date(now + 15 * 60 * 1000).toISOString(),
  });
  if (inserted.error) console.error("[line-slip-buffer]", inserted.error.message || "บันทึกรูปสลิปรอคำสั่งไม่สำเร็จ");
  void purgeExpiredBuffers(scope);
  if (input.deferWaitingCommandClaim) return { status: "SKIPPED", error: null };
  const waiting = (await listBuffers(input.channelCode, scope, "CMD_WAITING_IMAGE")).filter((row) => alive(row, Date.now()));
  const mine = input.userId ? waiting.filter((row) => String(row.sender_user_id ?? "") === input.userId) : waiting;
  const command = (mine[0] || waiting[0]) ?? null;
  if (!command?.id || !input.replyToken) return { status: "SKIPPED", error: null };
  const total = input.imageSet?.total ?? 0;
  if (input.imageSet?.id && total > 1) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const rows = await listBuffers(input.channelCode, scope, "IMAGE_WAITING_CMD");
      const count = rows.filter((row) => imageSetIdOf(row) === input.imageSet?.id && (!input.userId || String(row.sender_user_id ?? "") === input.userId)).length;
      if (count >= total) break;
      await sleep(350);
    }
  }
  const images = pickImages(await listBuffers(input.channelCode, scope, "IMAGE_WAITING_CMD"), input.userId, Date.now());
  const pendingIds = images.flatMap((image) => (image.id && image.line_message_id ? [{ id: image.id, messageId: String(image.line_message_id) }] : []));
  if (pendingIds.length === 0 && !input.messageId) return { status: "SKIPPED", error: null };
  if (!(await claimBuffer(command.id))) return { status: "SKIPPED", error: null };
  const messageIds: string[] = [];
  for (const image of pendingIds) {
    if (await claimBuffer(image.id)) messageIds.push(image.messageId);
  }
  if (messageIds.length === 0 && input.messageId) messageIds.push(input.messageId);
  if (messageIds.length === 0) return { status: "SKIPPED", error: null };
  try {
    return await buildBatchDrafts({
      token: input.token,
      replyToken: input.replyToken,
      channelCode: input.channelCode,
      userId: input.userId,
      groupId: input.groupId,
      route: routeFromParked(command.pending_command_text, input.workspaceKey),
      messageIds,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "สร้างร่างสลิปไม่สำเร็จ";
    console.error("[line-slip-buffer]", error);
    return reply(input.token, input.replyToken, `รับรูปสลิปแล้ว แต่สร้างร่างไม่สำเร็จ: ${reason}`.slice(0, 480));
  }
}
