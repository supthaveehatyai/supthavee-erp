import "server-only";

import { createClient } from "@/lib/supabase/server-admin";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { loadLineOaAccountUid, replyLineMessages } from "@/lib/line/line-oa";
import { resolveCanonicalProductionBaseUrl } from "@/lib/line/line-target";
import { normalizeThaiVendorKeyword } from "@/lib/system/pure/thai-identity";
import { bangkokTodayIso } from "@/lib/system/pure/buddhist-date";
import { nextHoldingDocumentNo } from "@/lib/system/server/document-sequence";
import { archiveSlipToGoogleDrive, buildSlipDriveFileName, loadGoogleDriveSlipConfig } from "@/lib/system/server/google-drive-archiver";
import { runSystemTransferSlipOcr } from "@/lib/system/server/ocr-presets";

const BUCKET = "procurement_bills";
const BRANCHES = ["LC-HDY", "LC-PSU", "CT-KLN", "CT-BNP", "CT-NMM"] as const;
const SLIP_VERBS = /^(โอนจ่าย|จ่ายซัพ|สลิปจ่าย|จ่ายค่าใช้จ่าย|สลิปค่าใช้จ่าย)$/i;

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
  const match = text.trim().match(/^#(โอนจ่าย|จ่ายซัพ|สลิปจ่าย|จ่ายค่าใช้จ่าย|สลิปค่าใช้จ่าย)(?:\s+([\s\S]*))?$/i);
  if (!match || !SLIP_VERBS.test(match[1] || "")) return null;
  const verb = match[1];
  return { verb, rest: (match[2] ?? "").trim(), targetDocKind: /ค่าใช้จ่าย/i.test(verb) ? "EXPENSE" : "PURCHASE" };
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
    targetDocKind: "PURCHASE",
    rawCommandText: "#โอนจ่าย",
  };
}

export function routeSlipTarget(rest: string, groupDefault: string | null, channelWorkspace: string): Omit<SlipRoute, "targetDocKind" | "rawCommandText"> {
  const raw = rest.trim();
  const upper = raw.toUpperCase();
  const branch = BRANCHES.find((code) => upper === code || upper.startsWith(`${code} `));
  const fnbWord = /^(ร้านน้ำ|fnb|lucky|ชาทร)(?:\s+([\s\S]*))?$/i.exec(raw);
  if (branch || fnbWord) {
    const token = branch || raw.split(/\s+/)[0] || "";
    return {
      workspaceKey: "fnb",
      entityCode: "JASMINE_PLUS",
      entityFolder: "บริษัท จัสมิน พลัส จำกัด",
      branchCode: branch || null,
      vendorHint: raw.slice(token.length).trim(),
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
    };
  }
  const workspaceKey = (groupDefault || channelWorkspace || "supthavee").trim() || "supthavee";
  if (workspaceKey === "fnb") {
    return { workspaceKey, entityCode: "JASMINE_PLUS", entityFolder: "บริษัท จัสมิน พลัส จำกัด", branchCode: null, vendorHint: raw };
  }
  if (workspaceKey === "prop" || workspaceKey === "agri") {
    return { workspaceKey, entityCode: "LIMWONWIWAT", entityFolder: "บริษัท ลิ่มวรวิวัฒน์ จำกัด", branchCode: null, vendorHint: raw };
  }
  return {
    workspaceKey: "supthavee",
    entityCode: "SUPTHAVEE",
    entityFolder: "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด",
    branchCode: null,
    vendorHint: raw,
  };
}

async function groupAuthorized(groupId: string | null): Promise<{ ok: boolean; allowSlip: boolean; workspace: string | null; slipClosed: boolean }> {
  if (!groupId) return { ok: false, allowSlip: false, workspace: null, slipClosed: false };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_group_routings")
    .select("group_id, is_internal_authorized, allow_slip_to_draft, default_workspace_key")
    .eq("group_id", groupId)
    .limit(1);
  const row = rowsOf(loaded.data)[0] as (BufferRow & { is_internal_authorized?: boolean; allow_slip_to_draft?: boolean; default_workspace_key?: string }) | undefined;
  const ok = row?.is_internal_authorized === true;
  return {
    ok,
    allowSlip: ok && row?.allow_slip_to_draft !== false,
    workspace: row?.default_workspace_key ? String(row.default_workspace_key) : null,
    slipClosed: row != null && row.allow_slip_to_draft === false,
  };
}

async function userAuthorized(userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const owner = (await loadLineOaAccountUid()).trim();
  if (owner && owner === userId) return true;
  const liff = await schemaAdmin()
    .schema("holding")
    .from("liff_user_registrations")
    .select("line_user_id, is_active, approval_status")
    .eq("line_user_id", userId)
    .limit(5);
  if (rowsOf(liff.data).some((row) => {
    const item = row as BufferRow & { is_active?: boolean; approval_status?: string };
    return item.is_active !== false && String(item.approval_status ?? "") === "APPROVED";
  })) return true;
  const staff = await schemaAdmin()
    .schema("fnb")
    .from("employees")
    .select("line_user_id, employment_status")
    .eq("line_user_id", userId)
    .limit(3);
  return rowsOf(staff.data).some((row) => String((row as { employment_status?: string }).employment_status ?? "") === "ACTIVE");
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
}): Promise<{ ok: boolean; workspace: string | null }> {
  const group = await groupAuthorized(input.groupId);
  const slipBlocked = Boolean(input.requireSlipPermission && input.groupId && group.slipClosed);
  if (slipBlocked) return { ok: false, workspace: group.workspace };
  if (group.ok && (!input.requireSlipPermission || group.allowSlip)) return { ok: true, workspace: group.workspace };
  if (input.allowBootstrap && (await bootstrapOwnerGroup(input.groupId, input.userId, input.channelCode || "SUPTHAVEE_MAIN"))) {
    const again = await groupAuthorized(input.groupId);
    if (input.requireSlipPermission && input.groupId && again.slipClosed) return { ok: false, workspace: again.workspace };
    return { ok: again.ok && (!input.requireSlipPermission || again.allowSlip), workspace: again.workspace };
  }
  if (await userAuthorized(input.userId)) return { ok: true, workspace: group.workspace };
  return { ok: false, workspace: group.workspace };
}

async function reply(token: string, replyToken: string, text: string): Promise<SystemLineOutcome> {
  const sent = await replyLineMessages(token, replyToken, [{ type: "text", text: text.slice(0, 4800) }]);
  return sent.ok
    ? { status: "REPLIED_OK", error: null }
    : { status: "FAILED", error: sent.errorMessage || sent.error || "ตอบ LINE ไม่สำเร็จ" };
}

async function listBuffers(channelCode: string, scope: string, kind: string): Promise<BufferRow[]> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_pending_media_buffers")
    .select("id, channel_code, chat_scope_key, source_group_id, sender_user_id, buffer_kind, line_message_id, pending_command_text, claimed_at, expires_at, created_at")
    .eq("channel_code", channelCode)
    .eq("chat_scope_key", scope)
    .eq("buffer_kind", kind)
    .order("created_at", { ascending: false })
    .limit(8);
  return rowsOf(loaded.data);
}

function pickImages(rows: BufferRow[], userId: string | null, now: number): BufferRow[] {
  const fresh = rows.filter((row) => alive(row, now) && row.line_message_id);
  const mine = userId ? fresh.filter((row) => String(row.sender_user_id ?? "") === userId) : [];
  if (mine.length > 0) return mine.slice(0, 5);
  const recent = fresh.filter((row) => now - Date.parse(String(row.created_at ?? "")) <= 3 * 60 * 1000);
  return recent.slice(0, 5);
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
  const path = `${yyyymm}/lineslip_${Date.now()}_${index}.jpg`;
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
          contains: (column: "contact_roles", value: string[]) => {
            limit: (count: number) => Promise<{ data: { id: string; company_name: string | null; nickname: string | null }[] | null }>;
          };
        };
      };
    };
  };
  const loaded = await admin.from("contacts").select("id, company_name, nickname").eq("is_active", true).contains("contact_roles", ["Vendor"]).limit(800);
  const rows = Array.isArray(loaded.data) ? loaded.data : [];
  let best: { id: string; name: string; score: number } | null = null;
  for (const row of rows) {
    const company = String(row.company_name ?? "");
    const nick = String(row.nickname ?? "");
    const keys = [normalizeThaiVendorKeyword(company), normalizeThaiVendorKeyword(nick)].filter((key) => key.length >= 2);
    const score = keys.reduce((bestScore, key) => {
      if (key === needle) return Math.max(bestScore, 100);
      if (key.includes(needle) || needle.includes(key)) return Math.max(bestScore, Math.min(key.length, needle.length));
      return bestScore;
    }, 0);
    if (score < 2) continue;
    if (!best || score > best.score) best = { id: String(row.id), name: company || nick, score };
  }
  return best ? { id: best.id, name: best.name } : { id: null, name: null };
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

function branchFromMemo(memo: string): string | null {
  const raw = memo.toLowerCase();
  if (/lc-hdy|หาดใหญ่|เพชรเกษม|00001/.test(raw)) return "LC-HDY";
  if (/lc-psu|\bpsu\b|ทุ่งรี|โรงช้าง|00002/.test(raw)) return "LC-PSU";
  if (/ct-kln|คลองแงะ/.test(raw)) return "CT-KLN";
  if (/ct-bnp|บ้านพรุ/.test(raw)) return "CT-BNP";
  if (/ct-nmm|นาหม่อม/.test(raw)) return "CT-NMM";
  return null;
}

function cleanMemoLabel(memo: string): string {
  return memo
    .replace(/LC-HDY|LC-PSU|CT-KLN|CT-BNP|CT-NMM|หาดใหญ่|เพชรเกษม|ทุ่งรี|โรงช้าง|คลองแงะ|บ้านพรุ|นาหม่อม|\bPSU\b|00001|00002/gi, "")
    .replace(/\b20\d{2}[-_/]?\d{2}(?:[-_/]?\d{2})?\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function buildDraft(input: {
  token: string;
  replyToken: string;
  channelCode: string;
  userId: string | null;
  groupId: string | null;
  route: SlipRoute;
  messageIds: string[];
}): Promise<SystemLineOutcome> {
  const files: { buffer: Buffer; mimeType: string; path: string; url: string }[] = [];
  for (let index = 0; index < input.messageIds.slice(0, 5).length; index += 1) {
    const file = await downloadLine(input.token, input.messageIds[index]);
    if (!file) continue;
    const stored = await uploadSlip(file.buffer, file.mimeType, index + 1);
    if (!stored) continue;
    files.push({ ...file, ...stored });
  }
  if (files.length === 0) return reply(input.token, input.replyToken, "รับรูปสลิปไม่สำเร็จ กรุณาส่งรูปอีกครั้งครับ");
  const first = files[0];
  const ocr = await runSystemTransferSlipOcr({ mimeType: first.mimeType, base64Data: first.buffer.toString("base64") }).catch(() => null);
  const transferDate = ocr?.transferDate || bangkokTodayIso();
  const amount = ocr?.amount ?? 0;
  if (ocr?.transRef) {
    const prior = await existingDraft(ocr.transRef);
    if (prior) return reply(input.token, input.replyToken, `สลิปอ้างอิงนี้เคยบันทึกร่างเลขที่ ${prior} ไปแล้ว`);
  }
  let branchCode = input.route.branchCode;
  if (input.route.workspaceKey === "fnb" && !branchCode) branchCode = branchFromMemo(ocr?.memo || "");
  const vendor = await matchVendor(input.route.workspaceKey, input.route.vendorHint || ocr?.payeeName || "");
  const entity = await schemaAdmin().schema("holding").from("legal_entities").select("id").eq("entity_code", input.route.entityCode).limit(1);
  const legalEntityId = String((rowsOf(entity.data)[0] as { id?: string } | undefined)?.id ?? "") || null;
  const draftNo = await nextHoldingDocumentNo(input.route.workspaceKey, "SLIP", transferDate, legalEntityId);
  const driveConfig = await loadGoogleDriveSlipConfig();
  const labelHint = input.route.vendorHint.trim() || cleanMemoLabel(ocr?.memo || "") || vendor.name || ocr?.payeeName || "รายการ";
  const fileName = buildSlipDriveFileName(driveConfig, {
    transferDateIso: transferDate,
    transferTime: ocr?.transferTime ?? null,
    labelHint,
    amount,
    transRef: ocr?.transRef ?? null,
    ext: "jpg",
  });
  let paidFromBank: string | null = null;
  if (input.route.workspaceKey === "fnb" && branchCode) {
    const branchBank = await schemaAdmin().schema("fnb").from("branches").select("default_bank_account_id").eq("branch_code", branchCode).maybeSingle();
    paidFromBank = String((branchBank.data as { default_bank_account_id?: string | null } | null)?.default_bank_account_id ?? "") || null;
  }
  const drive = await archiveSlipToGoogleDrive({
    buffer: first.buffer,
    mimeType: first.mimeType,
    fileName,
    entityCode: input.route.entityCode,
    workspaceKey: input.route.workspaceKey,
    branchCode,
    transferDateIso: transferDate,
  });
  const inserted = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").insert({
    draft_no: draftNo,
    channel_code: input.channelCode,
    workspace_key: input.route.workspaceKey,
    legal_entity_id: legalEntityId,
    entity_code: input.route.entityCode,
    target_doc_kind: input.route.targetDocKind,
    branch_code: branchCode,
    source_group_id: input.groupId,
    sender_line_user_id: input.userId,
    raw_command_text: input.route.rawCommandText || "#โอนจ่าย",
    vendor_hint: input.route.vendorHint || ocr?.payeeName || "ทั่วไป",
    matched_contact_id: vendor.id,
    matched_vendor_name: vendor.name,
    transfer_date: transferDate,
    transfer_time: ocr?.transferTime ?? null,
    slip_amount: amount,
    trans_ref: ocr?.transRef ?? null,
    sender_bank: ocr?.senderBank ?? null,
    payee_name: ocr?.payeeName ?? null,
    payee_account: ocr?.payeeAccount ?? null,
    slip_memo: ocr?.memo ?? null,
    slip_storage_bucket: BUCKET,
    slip_storage_paths: files.map((file) => file.path),
    slip_image_urls: files.map((file) => file.url),
    drive_sync_status: drive.status,
    drive_file_id: drive.fileId,
    drive_file_url: drive.fileUrl,
    drive_file_name: fileName,
    drive_folder_path: drive.folderPath,
    drive_last_error: drive.error,
    status: "DRAFT_PENDING_BILL",
  });
  if (inserted.error) return reply(input.token, input.replyToken, `บันทึกร่างสลิปไม่สำเร็จ: ${inserted.error.message || "ตารางร่างยังไม่พร้อม"}`);
  if (paidFromBank) {
    await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({ paid_from_bank_account_id: paidFromBank }).eq("draft_no", draftNo);
  }
  const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").select("id, draft_no").eq("draft_no", draftNo).limit(1);
  const id = String((rowsOf(saved.data)[0] as { id?: string } | undefined)?.id ?? "");
  const base = resolveCanonicalProductionBaseUrl() || "https://supthavee-erp.vercel.app";
  const driveLabel = drive.status === "SYNCED" ? "ขึ้น Google Drive แล้ว" : drive.status === "PENDING_CONFIG" ? "รอตั้ง Google Drive" : "Google Drive ไม่สำเร็จ";
  const link = !id
    ? ""
    : input.route.targetDocKind === "EXPENSE"
      ? `\nค่าใช้จ่าย: ${base}/expenses/create?tab=ocr&slip_draft=${id}`
      : input.route.workspaceKey === "fnb"
        ? `\nรับของร้านน้ำ: ${base}/fnb/procurement?slip_draft=${id}`
        : `\nคีย์รับสินค้า: ${base}/purchases/manual-receipt?slip_draft=${id}\nOCR: ${base}/dashboard/procurement/goods-receipt?slip_draft=${id}`;
  return reply(
    input.token,
    input.replyToken,
    `📝 ร่าง ${draftNo}\nคู่ค้า: ${vendor.name || input.route.vendorHint || "ยังไม่จับคู่"}\nยอด: ${amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })} บาท\n${driveLabel}\n☁️ Google Drive: ${[drive.folderPath, drive.finalFileName || fileName].filter(Boolean).join(" / ")}${link}`,
  );
}

export async function executeSlipToDraftCommand(input: {
  channelCode: string;
  token: string;
  replyToken: string;
  text: string;
  userId: string | null;
  groupId: string | null;
  workspaceKey: string;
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
  if (!auth.ok) return { status: "SKIPPED", error: null };
  const route: SlipRoute = {
    ...routeSlipTarget(parsed.rest, auth.workspace, input.workspaceKey),
    targetDocKind: parsed.targetDocKind,
    rawCommandText: input.text.trim() || "#โอนจ่าย",
  };
  const scope = scopeKey(input.groupId, input.userId);
  const now = Date.now();
  const images = pickImages(await listBuffers(input.channelCode, scope, "IMAGE_WAITING_CMD"), input.userId, now);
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
    const label = parsed.verb === "โอนจ่าย" ? "#โอนจ่าย" : `#${parsed.verb}`;
    return reply(input.token, input.replyToken, `📥 รับคำสั่ง ${label} (${route.vendorHint || "ทั่วไป"}) แล้ว — กรุณาส่งรูปสลิปโอนเงินตามมาภายใน 10 นาทีครับ`);
  }
  const claimedAt = new Date().toISOString();
  for (const image of images) {
    if (image.id) {
      await schemaAdmin().schema("holding").from("line_pending_media_buffers").update({ claimed_at: claimedAt }).eq("id", image.id);
    }
  }
  return buildDraft({
    token: input.token,
    replyToken: input.replyToken,
    channelCode: input.channelCode,
    userId: input.userId,
    groupId: input.groupId,
    route,
    messageIds: images.map((image) => String(image.line_message_id)),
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
  const waiting = (await listBuffers(input.channelCode, scope, "CMD_WAITING_IMAGE")).filter((row) => alive(row, now));
  const mine = input.userId ? waiting.filter((row) => String(row.sender_user_id ?? "") === input.userId) : waiting;
  const command = (mine[0] || waiting[0]) ?? null;
  if (command?.id && input.replyToken) {
    if (!auth.ok) return { status: "SKIPPED", error: null };
    await schemaAdmin().schema("holding").from("line_pending_media_buffers").update({ claimed_at: new Date().toISOString() }).eq("id", command.id);
    const route = routeFromParked(command.pending_command_text, input.workspaceKey);
    return buildDraft({
      token: input.token,
      replyToken: input.replyToken,
      channelCode: input.channelCode,
      userId: input.userId,
      groupId: input.groupId,
      route,
      messageIds: [input.messageId],
    });
  }
  if (!auth.ok) return { status: "SKIPPED", error: null };
  await schemaAdmin().schema("holding").from("line_pending_media_buffers").insert({
    channel_code: input.channelCode,
    chat_scope_key: scope,
    source_group_id: input.groupId?.trim() || null,
    sender_user_id: input.userId?.trim() || "group_member",
    line_message_id: input.messageId,
    buffer_kind: "IMAGE_WAITING_CMD",
    pending_command_text: "",
    expires_at: new Date(now + 15 * 60 * 1000).toISOString(),
  });
  return { status: "SKIPPED", error: null };
}
