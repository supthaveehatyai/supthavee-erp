"use server";

import { requireSessionUserId } from "@/lib/auth/current-user";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { saveDocumentProcurementBills } from "@/lib/actions/procurement-bills";
import {
  archiveSlipToGoogleDrive,
  buildSlipDriveFileName,
  DEFAULT_FNB_BRANCH_FOLDERS,
  extractGoogleDriveFolderId,
  GOOGLE_APPS_SCRIPT_SLIP_BRIDGE_CODE,
  loadGoogleDriveSlipConfig,
} from "@/lib/system/server/google-drive-archiver";
import { signStoragePaths } from "@/lib/system/server/signed-storage-cache";
import type {
  GoogleDriveArchiverConfig,
  LineGroupRoutingRow,
  LineOaCommandRow,
  LinePaymentSlipDraftRow,
  WorkspaceKey,
} from "@/types/holding";

const BUCKET = "procurement_bills";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function slipFileMeta(path: string): { ext: "pdf" | "png" | "webp" | "jpg"; mimeType: string } {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) return { ext: "pdf", mimeType: "application/pdf" };
  if (lower.endsWith(".png")) return { ext: "png", mimeType: "image/png" };
  if (lower.endsWith(".webp")) return { ext: "webp", mimeType: "image/webp" };
  return { ext: "jpg", mimeType: "image/jpeg" };
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  return [];
}

async function withPreview(row: LinePaymentSlipDraftRow): Promise<LinePaymentSlipDraftRow> {
  const signed = await signStoragePaths(BUCKET, row.slip_storage_paths).catch(() => ({} as Record<string, string>));
  const preview = row.slip_storage_paths.map((path) => signed[path]).filter(Boolean);
  return { ...row, preview_urls: preview.length > 0 ? preview : row.slip_image_urls };
}

const DRAFT_COLUMNS = "id, draft_no, channel_code, workspace_key, legal_entity_id, entity_code, target_doc_kind, branch_code, source_group_id, sender_line_user_id, sender_display_name, raw_command_text, vendor_hint, matched_contact_id, matched_vendor_name, transfer_date, transfer_time, slip_amount, trans_ref, sender_bank, payee_name, payee_account, slip_memo, slip_storage_bucket, slip_storage_paths, slip_image_urls, drive_sync_status, drive_file_id, drive_file_url, drive_file_name, drive_folder_path, drive_last_error, status, linked_document_id, linked_doc_no, notes, created_at";
const DOCUMENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function workspaceForChannel(channelCode: string): WorkspaceKey {
  const code = channelCode.trim().toLowerCase();
  if (
    code.startsWith("fnb_") ||
    code.includes("fnb_") ||
    code.includes("lucky") ||
    code.includes("lc-") ||
    code.includes("lc_") ||
    code.includes("chatorn") ||
    code.includes("ct-") ||
    code.includes("ct_")
  ) {
    return "fnb";
  }
  if (code.startsWith("prop_")) return "prop";
  if (code.startsWith("agri_")) return "agri";
  if (code === "supthavee_main") return "supthavee";
  return "holding";
}

function draftOf(value: unknown): LinePaymentSlipDraftRow | null {
  const row = value as Record<string, unknown> | null;
  if (!row || !text(row.id)) return null;
  const drive = text(row.drive_sync_status);
  const status = text(row.status) || "DRAFT_PENDING_BILL";
  const kind = text(row.target_doc_kind);
  return {
    id: text(row.id),
    draft_no: text(row.draft_no),
    channel_code: text(row.channel_code) || null,
    workspace_key: text(row.workspace_key) || "supthavee",
    legal_entity_id: text(row.legal_entity_id) || null,
    entity_code: text(row.entity_code) || null,
    target_doc_kind: kind === "EXPENSE" ? "EXPENSE" : "PURCHASE",
    branch_code: text(row.branch_code) || null,
    source_group_id: text(row.source_group_id) || null,
    sender_line_user_id: text(row.sender_line_user_id) || null,
    sender_display_name: text(row.sender_display_name) || null,
    raw_command_text: text(row.raw_command_text) || null,
    vendor_hint: text(row.vendor_hint) || null,
    matched_contact_id: text(row.matched_contact_id) || null,
    matched_vendor_name: text(row.matched_vendor_name) || null,
    transfer_date: text(row.transfer_date) || null,
    transfer_time: text(row.transfer_time) || null,
    slip_amount: Number.isFinite(Number(row.slip_amount)) ? Number(row.slip_amount) : null,
    trans_ref: text(row.trans_ref) || null,
    sender_bank: text(row.sender_bank) || null,
    payee_name: text(row.payee_name) || null,
    payee_account: text(row.payee_account) || null,
    slip_memo: text(row.slip_memo) || null,
    slip_storage_bucket: text(row.slip_storage_bucket) || null,
    slip_storage_paths: list(row.slip_storage_paths),
    slip_image_urls: list(row.slip_image_urls),
    drive_sync_status: drive === "SYNCED" || drive === "PENDING_CONFIG" || drive === "FAILED" ? drive : null,
    drive_file_id: text(row.drive_file_id) || null,
    drive_file_url: text(row.drive_file_url) || null,
    drive_file_name: text(row.drive_file_name) || null,
    drive_folder_path: text(row.drive_folder_path) || null,
    drive_last_error: text(row.drive_last_error) || null,
    status: status === "COMPLETED" || status === "CANCELLED" ? status : "DRAFT_PENDING_BILL",
    linked_document_id: text(row.linked_document_id) || null,
    linked_doc_no: text(row.linked_doc_no) || null,
    notes: text(row.notes) || null,
    created_at: text(row.created_at) || null,
  };
}

async function attachDraftSlips(draft: LinePaymentSlipDraftRow, documentId: string, extraNote?: string | null): Promise<string | null> {
  const attachments = (draft.slip_storage_paths.length > 0 ? draft.slip_storage_paths : draft.slip_image_urls).map((path, index) => {
    const url = path.startsWith("http")
      ? path
      : schemaAdmin().storage.from(BUCKET).getPublicUrl(path).data.publicUrl || draft.slip_image_urls[index] || path;
    const meta = slipFileMeta(path || url);
    return {
      name: `สลิปโอน-${draft.draft_no}-${index + 1}.${meta.ext}`,
      path: url,
      url,
      type: meta.mimeType,
      size: 0,
      uploaded_at: new Date().toISOString(),
    };
  });
  if (attachments.length === 0) return null;
  const saved = await saveDocumentProcurementBills({
    documentId,
    docHeaderId: documentId,
    bills: { attachment_urls: attachments.map((item) => item.url), attachments },
    append: true,
    extraNote,
  });
  return saved.success ? null : saved.error;
}

function uniqueKeepOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const item = text(value);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function draftPublicUrls(draft: LinePaymentSlipDraftRow): string[] {
  return uniqueKeepOrder((draft.slip_storage_paths.length > 0 ? draft.slip_storage_paths : draft.slip_image_urls).map((path, index) => {
    if (path.startsWith("http")) return path;
    return schemaAdmin().storage.from(BUCKET).getPublicUrl(path).data.publicUrl || draft.slip_image_urls[index] || path;
  }));
}

function slipNoteTag(draft: LinePaymentSlipDraftRow): string {
  return `แนบสลิปโอนเพิ่ม ${draft.draft_no} ยอด ${Number(draft.slip_amount || 0).toFixed(2)} บาท อ้างอิง ${draft.trans_ref || "—"}`;
}

function normalizeVendorSearchKey(value: string): string {
  const withoutParens = text(value).replace(/\([^)]*\)/g, " ").toLowerCase();
  const compact = withoutParens.replace(/[.\-_\s()/:;"'•·,]+/g, "");
  if (!compact) return "";
  const core = compact
    .replace(/^(บริษัท|ห้างหุ้นส่วนจำกัด|ห้างหุ้นส่วนสามัญนิติบุคคล|ห้างหุ้นส่วนสามัญ|หจก|บจก|บมจ|ร้าน)/, "")
    .replace(/(จำกัดมหาชน|มหาชน|จำกัด|สำนักงานใหญ่)+$/g, "");
  return core || compact;
}

function vendorScore(name: string, hint: string): number {
  const left = normalizeVendorSearchKey(name);
  const right = normalizeVendorSearchKey(hint);
  if (!left || !right) return 0;
  if (left === right) return 4;
  if (left.startsWith(right) || right.startsWith(left)) return 3;
  if (left.includes(right) || right.includes(left)) return 2;
  return 0;
}

function paidStatus(value: unknown): boolean {
  const status = text(value).toUpperCase();
  return status === "PAID" || status === "COMPLETED";
}

type LooseQuery = Promise<{ data: unknown; error: { message?: string } | null }> & {
  eq: (column: string, value: string | boolean | number | null) => LooseQuery;
  in: (column: string, values: string[]) => LooseQuery;
  or: (filters: string) => LooseQuery;
  ilike: (column: string, pattern: string) => LooseQuery;
  order: (column: string, options?: { ascending?: boolean }) => LooseQuery;
  limit: (count: number) => LooseQuery;
};

function looseSelect(table: string, columns: string): LooseQuery {
  return (schemaAdmin() as unknown as {
    from: (name: string) => { select: (cols: string) => LooseQuery };
  }).from(table).select(columns);
}

async function fillEmptyPaymentSlipUrl(documentId: string, slipUrl: string): Promise<void> {
  if (!documentId || !slipUrl) return;
  const loaded = await schemaAdmin()
    .from("payment_transactions")
    .select("id, attachment_url")
    .eq("document_id", documentId)
    .limit(20);
  for (const row of Array.isArray(loaded.data) ? loaded.data as Record<string, unknown>[] : []) {
    if (text(row.attachment_url)) continue;
    await schemaAdmin().from("payment_transactions").update({ attachment_url: slipUrl }).eq("id", text(row.id));
  }
}

async function attachSlipUrlsToBillingNote(noteId: string, slipUrls: string[], noteTag: string): Promise<string | null> {
  if (!noteId || slipUrls.length === 0) return null;
  const documentRow = await schemaAdmin().from("documents").select("id").eq("id", noteId).maybeSingle();
  if (documentRow.data) {
    const attached = await saveDocumentProcurementBills({
      documentId: noteId,
      docHeaderId: noteId,
      bills: {
        attachment_urls: slipUrls,
        attachments: slipUrls.map((url, index) => ({
          name: `สลิปโอน-${index + 1}.jpg`,
          path: url,
          url,
          type: "image/jpeg",
          size: 0,
          uploaded_at: new Date().toISOString(),
        })),
      },
      append: true,
      extraNote: noteTag,
    });
    if (!attached.success) return attached.error;
  }
  const header = await schemaAdmin()
    .from("doc_headers")
    .select("id, attached_file_url, attachment_urls, notes")
    .eq("id", noteId)
    .maybeSingle();
  if (header.error) return header.error.message || "อ่านใบรับวางบิลไม่สำเร็จ";
  const headerRow = header.data && typeof header.data === "object" ? header.data as Record<string, unknown> : null;
  if (!headerRow) return documentRow.data ? null : "ไม่พบใบรับวางบิลที่เลือก";
  const priorUrls = Array.isArray(headerRow.attachment_urls)
    ? headerRow.attachment_urls.map((item) => text(item)).filter(Boolean)
    : [];
  const merged = uniqueKeepOrder([...priorUrls, ...slipUrls]);
  const updated = await schemaAdmin().from("doc_headers").update({
    attached_file_url: text(headerRow.attached_file_url) || slipUrls[0] || null,
    attachment_urls: merged,
    notes: [text(headerRow.notes), noteTag].filter(Boolean).join("\n"),
  }).eq("id", noteId);
  return updated.error?.message || null;
}

async function findPayDocumentIdsForBillingNote(noteId: string): Promise<string[]> {
  const items = await schemaAdmin()
    .from("billing_note_items")
    .select("invoice_id")
    .eq("billing_note_id", noteId)
    .limit(200);
  const invoiceIds = uniqueKeepOrder(
    (Array.isArray(items.data) ? items.data as Record<string, unknown>[] : []).map((row) => text(row.invoice_id)),
  );
  if (invoiceIds.length === 0) return [];
  const headers = await schemaAdmin().from("doc_headers").select("id, doc_no").in("id", invoiceIds).limit(200);
  const docNos = uniqueKeepOrder(
    (Array.isArray(headers.data) ? headers.data as Record<string, unknown>[] : []).map((row) => text(row.doc_no)),
  );
  const ledgerIds = new Set(invoiceIds);
  if (docNos.length > 0) {
    const ledger = await schemaAdmin().from("documents").select("id").in("doc_no", docNos).limit(200);
    for (const row of Array.isArray(ledger.data) ? ledger.data as Record<string, unknown>[] : []) {
      const id = text(row.id);
      if (id) ledgerIds.add(id);
    }
  }
  const allocations = await schemaAdmin()
    .from("document_allocations")
    .select("receipt_doc_id")
    .in("invoice_doc_id", Array.from(ledgerIds))
    .limit(200);
  const receiptIds = uniqueKeepOrder(
    (Array.isArray(allocations.data) ? allocations.data as Record<string, unknown>[] : []).map((row) => text(row.receipt_doc_id)),
  );
  if (receiptIds.length === 0) return [];
  const payments = await schemaAdmin()
    .from("documents")
    .select("id")
    .in("id", receiptIds)
    .eq("doc_type", "PAY")
    .limit(50);
  return uniqueKeepOrder(
    (Array.isArray(payments.data) ? payments.data as Record<string, unknown>[] : []).map((row) => text(row.id)),
  );
}

export async function listLineOaCommandsAction(channelCode: string): Promise<{ data: LineOaCommandRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_oa_commands")
    .select("id, channel_code, workspace_key, command_key, aliases, display_syntax, badge_label, badge_tone, audience_scope, handler_type, system_handler_code, description_th, example_chips, reply_mode, reply_text, reply_image_url, reply_link_url, reply_link_label, sort_order, is_active")
    .eq("channel_code", channelCode)
    .order("sort_order", { ascending: true })
    .limit(80);
  if (loaded.error) return { data: [], error: loaded.error.message || "โหลดคำสั่งไม่สำเร็จ" };
  const data = (Array.isArray(loaded.data) ? loaded.data : []).map((item) => {
    const row = item as Record<string, unknown>;
    const mode = text(row.reply_mode);
    const audience = text(row.audience_scope);
    const handler = text(row.handler_type);
    const workspace = text(row.workspace_key);
    return {
      id: text(row.id),
      channel_code: text(row.channel_code),
      workspace_key: (workspace || workspaceForChannel(text(row.channel_code))) as WorkspaceKey,
      command_key: text(row.command_key).replace(/^#/, ""),
      aliases: list(row.aliases),
      display_syntax: text(row.display_syntax) || `#${text(row.command_key)}`,
      badge_label: text(row.badge_label),
      badge_tone: text(row.badge_tone) || "slate",
      audience_scope: audience === "INTERNAL_ONLY" ? "INTERNAL_ONLY" : "PUBLIC_SAFE",
      handler_type: handler === "SYSTEM_BUILTIN" ? "SYSTEM_BUILTIN" : "CUSTOM_REPLY",
      system_handler_code: text(row.system_handler_code) || null,
      description_th: text(row.description_th),
      example_chips: list(row.example_chips),
      reply_mode: mode === "IMAGE_TEXT" || mode === "FLEX_LINK" ? mode : "TEXT",
      reply_text: text(row.reply_text) || null,
      reply_image_url: text(row.reply_image_url) || null,
      reply_link_url: text(row.reply_link_url) || null,
      reply_link_label: text(row.reply_link_label) || null,
      sort_order: Number(row.sort_order) || 0,
      is_active: row.is_active !== false,
    } satisfies LineOaCommandRow;
  });
  return { data, error: null };
}

export async function saveLineOaCommandAction(input: {
  id?: string | null;
  channelCode: string;
  commandKey: string;
  aliases?: string[];
  displaySyntax?: string | null;
  badgeLabel?: string | null;
  badgeTone?: string | null;
  audienceScope: LineOaCommandRow["audience_scope"];
  handlerType?: LineOaCommandRow["handler_type"];
  systemHandlerCode?: string | null;
  descriptionTh?: string | null;
  exampleChips?: string[];
  replyMode: LineOaCommandRow["reply_mode"];
  replyText?: string | null;
  replyImageUrl?: string | null;
  replyLinkUrl?: string | null;
  replyLinkLabel?: string | null;
  isActive: boolean;
  sortOrder?: number;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const commandKey = input.commandKey.trim().replace(/^#/, "");
  if (!input.channelCode.trim() || !commandKey) return { error: "ระบุช่องและคำสั่ง" };
  const row = {
    channel_code: input.channelCode.trim(),
    workspace_key: workspaceForChannel(input.channelCode.trim()),
    command_key: commandKey,
    aliases: input.aliases ?? [],
    display_syntax: input.displaySyntax?.trim() || `#${commandKey}`,
    badge_label: input.badgeLabel?.trim() || commandKey,
    badge_tone: input.badgeTone?.trim() || "slate",
    audience_scope: input.audienceScope,
    handler_type: input.handlerType || "CUSTOM_REPLY",
    system_handler_code: input.systemHandlerCode?.trim() || null,
    description_th: input.descriptionTh?.trim() || "",
    example_chips: input.exampleChips ?? [],
    reply_mode: input.replyMode,
    reply_text: input.replyText?.trim() || null,
    reply_image_url: input.replyImageUrl?.trim() || null,
    reply_link_url: input.replyLinkUrl?.trim() || null,
    reply_link_label: input.replyLinkLabel?.trim() || null,
    sort_order: input.sortOrder ?? 100,
    is_active: input.isActive,
    updated_at: new Date().toISOString(),
  };
  const saved = input.id
    ? await schemaAdmin().schema("holding").from("line_oa_commands").update(row).eq("id", input.id)
    : await schemaAdmin().schema("holding").from("line_oa_commands").insert(row);
  return { error: saved.error?.message || null };
}

export async function deleteLineOaCommandAction(id: string): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const existing = await schemaAdmin().schema("holding").from("line_oa_commands").select("id, handler_type").eq("id", id).limit(1);
  const handler = text((Array.isArray(existing.data) ? existing.data[0] as { handler_type?: string } : undefined)?.handler_type);
  if (handler === "SYSTEM_BUILTIN") return { error: "คำสั่งระบบปิดได้ด้วยสวิตช์ is_active ไม่สามารถลบแถว SYSTEM_BUILTIN" };
  const saved = await schemaAdmin().schema("holding").from("line_oa_commands").delete().eq("id", id);
  return { error: saved.error?.message || null };
}

export async function listKnownGroupsForRoutingAction(): Promise<{ data: LineGroupRoutingRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const [groups, fnbGroups, routes] = await Promise.all([
    schemaAdmin().from("line_known_groups").select("group_id, group_name").order("last_active_at", { ascending: false }).limit(80),
    schemaAdmin().schema("fnb").from("oa_known_groups").select("channel_code, group_id, group_name").order("last_seen_at", { ascending: false }).limit(80),
    schemaAdmin().schema("holding").from("line_group_routings").select("*").limit(200),
  ]);
  if (groups.error) return { data: [], error: groups.error.message || "โหลดกลุ่มไม่สำเร็จ" };
  const routed = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(routes.data) ? routes.data : []) {
    const row = item as Record<string, unknown>;
    routed.set(`${text(row.channel_code)}::${text(row.group_id)}`, row);
  }
  const known = [
    ...(Array.isArray(groups.data) ? groups.data : []).map((item) => {
      const group = item as Record<string, unknown>;
      return { channel_code: "SUPTHAVEE_MAIN", group_id: text(group.group_id), group_name: text(group.group_name) };
    }),
    ...(Array.isArray(fnbGroups.data) ? fnbGroups.data : []).map((item) => {
      const group = item as Record<string, unknown>;
      return { channel_code: text(group.channel_code), group_id: text(group.group_id), group_name: text(group.group_name) };
    }),
  ];
  const knownKeys = new Set(known.map((group) => `${group.channel_code}::${group.group_id}`));
  for (const item of Array.isArray(routes.data) ? routes.data : []) {
    const row = item as Record<string, unknown>;
    const channelCode = text(row.channel_code);
    const groupId = text(row.group_id);
    if (!channelCode || !groupId) continue;
    const key = `${channelCode}::${groupId}`;
    const privileged = row.is_internal_authorized === true || row.allow_chat_translate === true;
    if (!privileged || knownKeys.has(key)) continue;
    known.push({
      channel_code: channelCode,
      group_id: groupId,
      group_name: text(row.group_label),
    });
    knownKeys.add(key);
  }
  const data = known.filter((group) => group.group_id).map((group) => {
    const route = routed.get(`${group.channel_code}::${group.group_id}`);
    const workspace = text(route?.default_workspace_key) || workspaceForChannel(group.channel_code);
    return {
      id: text(route?.id) || `${group.channel_code}:${group.group_id}`,
      channel_code: text(route?.channel_code) || group.channel_code,
      group_id: group.group_id,
      group_label: text(route?.group_label) || group.group_name || "",
      is_internal_authorized: route?.is_internal_authorized === true,
      default_workspace_key: workspace as WorkspaceKey,
      default_legal_entity_id: text(route?.default_legal_entity_id) || null,
      default_branch_code: text(route?.default_branch_code) || null,
      allow_slip_to_draft: route?.allow_slip_to_draft !== false,
      notes: text(route?.notes) || null,
      allow_chat_translate: route?.allow_chat_translate === true,
      auto_translate_enabled: route?.auto_translate_enabled === true,
    } satisfies LineGroupRoutingRow;
  });
  return { data, error: routes.error?.message || fnbGroups.error?.message || null };
}

export async function saveLineGroupRoutingAction(input: {
  groupId: string;
  groupLabel?: string | null;
  channelCode?: string | null;
  isInternalAuthorized: boolean;
  defaultWorkspaceKey: string | null;
  defaultBranchCode?: string | null;
  allowSlipToDraft?: boolean;
  allowChatTranslate?: boolean;
  autoTranslateEnabled?: boolean;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const channelCode = input.channelCode?.trim() || "SUPTHAVEE_MAIN";
  const payload: Record<string, unknown> = {
    channel_code: channelCode,
    group_id: input.groupId,
    group_label: input.groupLabel?.trim() || "",
    is_internal_authorized: input.isInternalAuthorized,
    default_workspace_key: input.defaultWorkspaceKey || workspaceForChannel(channelCode),
    default_branch_code: input.defaultBranchCode?.trim() || null,
    allow_slip_to_draft: input.allowSlipToDraft !== false,
    updated_at: new Date().toISOString(),
  };
  if (typeof input.allowChatTranslate === "boolean") {
    payload.allow_chat_translate = input.allowChatTranslate;
    if (input.allowChatTranslate === false) payload.auto_translate_enabled = false;
  }
  if (input.allowChatTranslate !== false && typeof input.autoTranslateEnabled === "boolean") {
    payload.auto_translate_enabled = input.autoTranslateEnabled;
  }
  const saved = await schemaAdmin().schema("holding").from("line_group_routings").upsert(
    payload,
    { onConflict: "channel_code,group_id" },
  );
  const message = saved.error?.message || "";
  if (
    saved.error?.code === "42703" ||
    /allow_chat_translate|auto_translate_enabled|column .* does not exist/i.test(message)
  ) {
    return { error: "ต้องรัน SQL เพิ่มคอลัมน์แปลภาษาบนตาราง holding.line_group_routings ก่อน" };
  }
  return { error: message || null };
}

export async function getGoogleDriveSlipConfigAction(): Promise<{
  data: GoogleDriveArchiverConfig;
  appsScript: string;
  error: string | null;
}> {
  const owner = await requireSessionUserId();
  const empty: GoogleDriveArchiverConfig = {
    integration_key: "GOOGLE_DRIVE_SLIP_ARCHIVER",
    webapp_url: "",
    shared_secret: "",
    root_folder_name: "สลิปโอนจ่าย",
    month_folder_format: "YYYY_MM",
    file_naming_mode: "JUANG_CLEAN",
    entity_folder_ids: { JASMINE_PLUS: "", SUPTHAVEE: "", LIMWONWIWAT: "" },
    fnb_branch_folder_names: { ...DEFAULT_FNB_BRANCH_FOLDERS },
    supthavee_month_folder_format: "YYYYMM",
    supthavee_pay_subfolder_name: "BankSlip-Pay",
    updated_at: null,
  };
  if (!owner.ok) return { data: empty, appsScript: GOOGLE_APPS_SCRIPT_SLIP_BRIDGE_CODE, error: owner.error };
  const config = await loadGoogleDriveSlipConfig().catch(() => null);
  return {
    data: {
      ...empty,
      webapp_url: config?.webappUrl || "",
      shared_secret: config?.secret || "",
      root_folder_name: config?.rootFolder || "สลิปโอนจ่าย",
      month_folder_format: config?.monthFolderFormat || "YYYY_MM",
      file_naming_mode: config?.fileNamingMode || "JUANG_CLEAN",
      entity_folder_ids: config?.entityFolderIds || empty.entity_folder_ids,
      fnb_branch_folder_names: config?.fnbBranchFolderNames || empty.fnb_branch_folder_names,
      supthavee_month_folder_format: config?.supthaveeMonthFolderFormat || "YYYYMM",
      supthavee_pay_subfolder_name: config?.supthaveePaySubfolderName || "BankSlip-Pay",
      updated_at: config?.updatedAt ?? null,
    },
    appsScript: GOOGLE_APPS_SCRIPT_SLIP_BRIDGE_CODE,
    error: null,
  };
}

function storedFolderRef(value: string, fallback = ""): string {
  const raw = value.trim() || fallback;
  if (!raw) return "";
  if (/\/folders\/|[?&]id=/.test(raw) || /^[A-Za-z0-9_-]{20,}$/.test(raw)) return extractGoogleDriveFolderId(raw);
  return raw;
}

export async function saveGoogleDriveSlipConfigAction(input: {
  webappUrl: string;
  sharedSecret: string;
  rootFolderName?: string;
  monthFolderFormat?: "YYYY_MM" | "YYYY-MM";
  fileNamingMode?: "JUANG_CLEAN" | "FULL_AUDIT";
  entityFolderIds?: { JASMINE_PLUS?: string; SUPTHAVEE?: string; LIMWONWIWAT?: string };
  fnbBranchFolderNames?: Partial<GoogleDriveArchiverConfig["fnb_branch_folder_names"]>;
  supthaveeMonthFolderFormat?: "YYYYMM" | "YYYY_MM" | "YYYY-MM";
  supthaveePaySubfolderName?: string;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const current = await loadGoogleDriveSlipConfig().catch(() => null);
  const root = input.rootFolderName?.trim() || "สลิปโอนจ่าย";
  const branches = input.fnbBranchFolderNames ?? {};
  const stvMonth = input.supthaveeMonthFolderFormat === "YYYYMM" || input.supthaveeMonthFolderFormat === "YYYY_MM" || input.supthaveeMonthFolderFormat === "YYYY-MM"
    ? input.supthaveeMonthFolderFormat
    : current?.supthaveeMonthFolderFormat || "YYYYMM";
  const paySub = input.supthaveePaySubfolderName?.trim() || current?.supthaveePaySubfolderName || "BankSlip-Pay";
  const saved = await schemaAdmin().schema("holding").from("system_integrations").upsert(
    {
      integration_key: "GOOGLE_DRIVE_SLIP_ARCHIVER",
      is_enabled: true,
      config_json: {
        webapp_url: input.webappUrl.trim(),
        shared_secret: input.sharedSecret.trim(),
        root_folder_name: root,
        month_folder_format: input.monthFolderFormat === "YYYY-MM" ? "YYYY-MM" : "YYYY_MM",
        file_naming_mode: input.fileNamingMode === "FULL_AUDIT" ? "FULL_AUDIT" : "JUANG_CLEAN",
        entity_folder_ids: {
          JASMINE_PLUS: storedFolderRef(input.entityFolderIds?.JASMINE_PLUS || ""),
          SUPTHAVEE: storedFolderRef(input.entityFolderIds?.SUPTHAVEE || ""),
          LIMWONWIWAT: storedFolderRef(input.entityFolderIds?.LIMWONWIWAT || ""),
        },
        fnb_branch_folder_names: {
          "LC-HDY": storedFolderRef(branches["LC-HDY"] || "", DEFAULT_FNB_BRANCH_FOLDERS["LC-HDY"]),
          "LC-PSU": storedFolderRef(branches["LC-PSU"] || "", DEFAULT_FNB_BRANCH_FOLDERS["LC-PSU"]),
          "CT-KLN": storedFolderRef(branches["CT-KLN"] || "", DEFAULT_FNB_BRANCH_FOLDERS["CT-KLN"]),
          "CT-BNP": storedFolderRef(branches["CT-BNP"] || "", DEFAULT_FNB_BRANCH_FOLDERS["CT-BNP"]),
          "CT-NMM": storedFolderRef(branches["CT-NMM"] || "", DEFAULT_FNB_BRANCH_FOLDERS["CT-NMM"]),
          UNSPECIFIED: storedFolderRef(branches.UNSPECIFIED || "", DEFAULT_FNB_BRANCH_FOLDERS.UNSPECIFIED),
        },
        supthavee_month_folder_format: stvMonth,
        supthavee_pay_subfolder_name: paySub,
      },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "integration_key" },
  );
  return { error: saved.error?.message || null };
}

export async function testGoogleDriveSlipUploadAction(targetScope?: "JASMINE_LC_HDY" | "JASMINE_LC_PSU" | "SUPTHAVEE" | "DEFAULT"): Promise<{ error: string | null; status: string; folderPath: string; fileUrl: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error, status: "FAILED", folderPath: "", fileUrl: null };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const today = new Date().toISOString().slice(0, 10);
  const config = await loadGoogleDriveSlipConfig();
  const fileName = buildSlipDriveFileName(config, { transferDateIso: today, labelHint: "ทดสอบสลิป", amount: 1, ext: "png" });
  const scoped = targetScope === "JASMINE_LC_HDY" || targetScope === "JASMINE_LC_PSU"
    ? { entityCode: "JASMINE_PLUS", workspaceKey: "fnb", branchCode: targetScope === "JASMINE_LC_PSU" ? "LC-PSU" : "LC-HDY", transferDateIso: today }
    : targetScope === "SUPTHAVEE"
      ? { entityCode: "SUPTHAVEE", workspaceKey: "supthavee", branchCode: null, transferDateIso: today }
      : null;
  const result = scoped
    ? await archiveSlipToGoogleDrive({ buffer: png, mimeType: "image/png", fileName, ...scoped })
    : await archiveSlipToGoogleDrive({ buffer: png, mimeType: "image/png", fileName, entityFolderName: "ทดสอบ", yearMonthFolder: today.slice(0, 7) });
  return { error: result.error, status: result.status, folderPath: [result.folderPath, result.finalFileName || fileName].filter(Boolean).join(" / "), fileUrl: result.fileUrl };
}

export async function syncPendingSlipsToGoogleDriveAction(): Promise<{ error: string | null; synced: number }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error, synced: 0 };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select(DRAFT_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(40);
  if (loaded.error) return { error: loaded.error.message || "โหลดสลิปค้างไม่สำเร็จ", synced: 0 };
  const driveConfig = await loadGoogleDriveSlipConfig();
  let synced = 0;
  for (const item of Array.isArray(loaded.data) ? loaded.data : []) {
    const draft = draftOf(item);
    if (!draft || draft.status === "CANCELLED" || draft.drive_sync_status === "SYNCED") continue;
    const path = draft.slip_storage_paths[0];
    const source = path ? schemaAdmin().storage.from(BUCKET).getPublicUrl(path).data.publicUrl : draft.slip_image_urls[0];
    if (!source) continue;
    const file = await fetch(source).then((response) => (response.ok ? response.arrayBuffer() : null)).catch(() => null);
    if (!file) continue;
    const transferDateIso = (draft.transfer_date || new Date().toISOString()).slice(0, 10);
    const stored = slipFileMeta(path || source);
    const fileName = buildSlipDriveFileName(driveConfig, {
      transferDateIso,
      transferTime: draft.transfer_time,
      labelHint: draft.vendor_hint || draft.matched_vendor_name || draft.draft_no,
      amount: draft.slip_amount ?? 0,
      transRef: draft.trans_ref,
      ext: stored.ext,
    });
    const archived = await archiveSlipToGoogleDrive({
      buffer: Buffer.from(file),
      mimeType: stored.mimeType,
      fileName,
      entityCode: draft.entity_code,
      workspaceKey: draft.workspace_key,
      branchCode: draft.branch_code,
      transferDateIso,
    });
    await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      drive_sync_status: archived.status,
      drive_file_id: archived.fileId,
      drive_file_url: archived.fileUrl,
      drive_file_name: archived.finalFileName || fileName,
      drive_folder_path: archived.folderPath,
      drive_last_error: archived.error,
    }).eq("id", draft.id);
    if (archived.status === "SYNCED") synced += 1;
  }
  return { error: null, synced };
}

export async function listLinePaymentSlipDraftsAction(workspace = "supthavee"): Promise<{ data: LinePaymentSlipDraftRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select(DRAFT_COLUMNS)
    .eq("workspace_key", workspace)
    .eq("status", "DRAFT_PENDING_BILL")
    .order("created_at", { ascending: false })
    .limit(20);
  if (loaded.error) return { data: [], error: loaded.error.message || "โหลดร่างสลิปไม่สำเร็จ" };
  const rows = (Array.isArray(loaded.data) ? loaded.data : []).map(draftOf).filter((row): row is LinePaymentSlipDraftRow => Boolean(row));
  return { data: await Promise.all(rows.map(withPreview)), error: null };
}

export async function getLinePaymentSlipDraftByIdAction(id: string): Promise<{ data: LinePaymentSlipDraftRow | null; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: null, error: owner.error };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select(DRAFT_COLUMNS)
    .eq("id", id)
    .limit(1);
  if (loaded.error) return { data: null, error: loaded.error.message || "โหลดร่างสลิปไม่สำเร็จ" };
  const draft = draftOf((Array.isArray(loaded.data) ? loaded.data : [])[0]);
  return { data: draft ? await withPreview(draft) : null, error: null };
}

export async function markLineSlipDraftCompletedAction(input: {
  draftId: string;
  documentId: string;
  docNo: string;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const loaded = await getLinePaymentSlipDraftByIdAction(input.draftId);
  if (!loaded.data) return { error: loaded.error || "ไม่พบร่างสลิป" };
  const canAttach = loaded.data.workspace_key === "supthavee" && DOCUMENT_UUID.test(input.documentId);
  const attached = canAttach ? await attachDraftSlips(loaded.data, input.documentId) : null;
  const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
    status: "COMPLETED",
    linked_document_id: canAttach ? input.documentId : null,
    linked_doc_no: input.docNo || null,
    updated_at: new Date().toISOString(),
  }).eq("id", input.draftId);
  return { error: saved.error?.message || attached };
}

export async function attachSlipDraftToExistingDocumentAction(input: {
  draftId: string;
  documentId: string;
  docNo: string;
}): Promise<{ error: string | null }> {
  return markLineSlipDraftCompletedAction(input);
}

export async function cancelLineSlipDraftAction(draftId: string): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
    status: "CANCELLED",
    updated_at: new Date().toISOString(),
  }).eq("id", draftId);
  return { error: saved.error?.message || null };
}

export async function mergeLinePaymentSlipDraftsAction(input: {
  draftIds: string[];
}): Promise<{ data: LinePaymentSlipDraftRow | null; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: null, error: owner.error };
  const draftIds = uniqueKeepOrder(input.draftIds || []);
  if (draftIds.length < 2) return { data: null, error: "เลือกสลิปอย่างน้อย 2 ใบเพื่อรวมเป็นร่างเดียว" };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select(DRAFT_COLUMNS)
    .in("id", draftIds)
    .eq("status", "DRAFT_PENDING_BILL")
    .limit(20);
  if (loaded.error) return { data: null, error: loaded.error.message || "โหลดร่างสลิปไม่สำเร็จ" };
  const rows = (Array.isArray(loaded.data) ? loaded.data : []).map(draftOf).filter((row): row is LinePaymentSlipDraftRow => Boolean(row));
  if (rows.length < 2) return { data: null, error: "พบร่างสลิปที่รวมได้ไม่ครบ 2 ใบ" };
  const workspace = rows[0]?.workspace_key;
  if (!workspace || rows.some((row) => row.workspace_key !== workspace)) return { data: null, error: "รวมได้เฉพาะสลิปในธุรกิจเดียวกัน" };
  const ordered = [...rows].sort((left, right) => {
    const date = text(left.transfer_date).localeCompare(text(right.transfer_date));
    if (date !== 0) return date;
    const time = text(left.transfer_time).localeCompare(text(right.transfer_time));
    if (time !== 0) return time;
    return text(left.created_at).localeCompare(text(right.created_at));
  });
  const primary = ordered[0];
  const others = ordered.slice(1);
  if (!primary) return { data: null, error: "ไม่พบร่างสลิปหลัก" };
  const paths = uniqueKeepOrder(ordered.flatMap((row) => row.slip_storage_paths));
  const urls = uniqueKeepOrder(ordered.flatMap((row) => row.slip_image_urls));
  const amount = Math.round(ordered.reduce((sum, row) => sum + Number(row.slip_amount || 0), 0) * 100) / 100;
  const summary = ordered.map((row) => `${row.draft_no} ${Number(row.slip_amount || 0).toFixed(2)} บาท อ้างอิง ${row.trans_ref || "—"}`).join(" · ");
  const notes = [text(primary.notes), `รวม ${ordered.length} สลิป: ${summary}`].filter(Boolean).join("\n");
  const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
    slip_storage_paths: paths,
    slip_image_urls: urls,
    slip_amount: amount,
    notes,
    updated_at: new Date().toISOString(),
  }).eq("id", primary.id);
  if (saved.error) return { data: null, error: saved.error.message || "รวมร่างสลิปไม่สำเร็จ" };
  for (const row of others) {
    const closed = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      status: "COMPLETED",
      linked_doc_no: `MERGED:${primary.draft_no}`,
      notes: [text(row.notes), `รวมเข้ากับร่าง ${primary.draft_no}`].filter(Boolean).join("\n"),
      updated_at: new Date().toISOString(),
    }).eq("id", row.id);
    if (closed.error) return { data: null, error: closed.error.message || "ปิดร่างสลิปรองไม่สำเร็จ" };
  }
  const refreshed = await getLinePaymentSlipDraftByIdAction(primary.id);
  return { data: refreshed.data, error: refreshed.error };
}

export async function searchExistingDocumentsForSlipAppendAction(input: {
  workspace: "supthavee" | "fnb";
  brand?: "LUCKY_CUP" | "CHATORN";
  query?: string;
  vendorHint?: string;
  slipAmount?: number | null;
  contactIdHint?: string | null;
}): Promise<{
  data: {
    targetKind: "SUPTHAVEE_DOC" | "SUPTHAVEE_BR" | "SUPTHAVEE_PAY" | "SUPTHAVEE_EXPENSE" | "FNB_GR";
    id: string;
    docNo: string;
    kindBadge: string;
    vendorName: string;
    contactId?: string | null;
    paymentStatus?: string | null;
    isAmountExact?: boolean;
    amount: number;
    docDate: string;
  }[];
  error: string | null;
}> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  type Hit = {
    targetKind: "SUPTHAVEE_DOC" | "SUPTHAVEE_BR" | "SUPTHAVEE_PAY" | "SUPTHAVEE_EXPENSE" | "FNB_GR";
    id: string;
    docNo: string;
    kindBadge: string;
    vendorName: string;
    contactId?: string | null;
    paymentStatus?: string | null;
    isAmountExact?: boolean;
    amount: number;
    docDate: string;
  };
  const hits: Hit[] = [];
  if (input.workspace === "supthavee") {
    const queryText = text(input.query);
    const headerBr = await schemaAdmin()
      .from("doc_headers")
      .select("id, doc_no, contact_id, grand_total, doc_date, payment_status, created_at")
      .eq("doc_type", "BR")
      .order("created_at", { ascending: false })
      .limit(120);
    if (headerBr.error) return { data: [], error: headerBr.error.message || "ค้นหาใบรับวางบิลไม่สำเร็จ" };
    const documentBr = await looseSelect(
      "documents",
      "id, doc_no, contact_id, grand_total, total_amount, doc_date, payment_status, created_at",
    )
      .eq("doc_type", "BR")
      .or("is_voided.is.null,is_voided.eq.false")
      .order("created_at", { ascending: false })
      .limit(120);
    if (documentBr.error) return { data: [], error: documentBr.error.message || "ค้นหาใบรับวางบิลไม่สำเร็จ" };
    const headerBrQuery = queryText
      ? await looseSelect(
          "doc_headers",
          "id, doc_no, contact_id, grand_total, doc_date, payment_status, created_at",
        )
          .eq("doc_type", "BR")
          .ilike("doc_no", `%${queryText}%`)
          .limit(40)
      : { data: [], error: null };
    const documentBrQuery = queryText
      ? await looseSelect(
          "documents",
          "id, doc_no, contact_id, grand_total, total_amount, doc_date, payment_status, created_at",
        )
          .eq("doc_type", "BR")
          .or("is_voided.is.null,is_voided.eq.false")
          .ilike("doc_no", `%${queryText}%`)
          .limit(40)
      : { data: [], error: null };
    const brByDocNo = new Map<string, Record<string, unknown>>();
    for (const row of [
      ...(Array.isArray(documentBr.data) ? documentBr.data as Record<string, unknown>[] : []),
      ...(Array.isArray(documentBrQuery.data) ? documentBrQuery.data as Record<string, unknown>[] : []),
    ]) {
      const docNo = text(row.doc_no);
      if (docNo) brByDocNo.set(docNo, row);
    }
    for (const row of [
      ...(Array.isArray(headerBr.data) ? headerBr.data as Record<string, unknown>[] : []),
      ...(Array.isArray(headerBrQuery.data) ? headerBrQuery.data as Record<string, unknown>[] : []),
    ]) {
      const docNo = text(row.doc_no);
      if (docNo) brByDocNo.set(docNo, row);
    }

    const purchaseTypes = ["PO", "REC", "AP_TAX", "AP_INV", "AP_CASH", "AP_CN", "TB", "PAY"];
    const docs = await looseSelect(
      "documents",
      "id, doc_no, doc_type, contact_id, grand_total, total_amount, doc_date, payment_status, one_time_customer_name, ecommerce_buyer_name",
    )
      .in("doc_type", purchaseTypes)
      .or("is_voided.is.null,is_voided.eq.false")
      .order("created_at", { ascending: false })
      .limit(120);
    if (docs.error) return { data: [], error: docs.error.message || "ค้นหาเอกสารซื้อไม่สำเร็จ" };
    const docsByQuery = queryText
      ? await looseSelect(
          "documents",
          "id, doc_no, doc_type, contact_id, grand_total, total_amount, doc_date, payment_status, one_time_customer_name, ecommerce_buyer_name",
        )
          .in("doc_type", purchaseTypes)
          .or("is_voided.is.null,is_voided.eq.false")
          .ilike("doc_no", `%${queryText}%`)
          .limit(40)
      : { data: [], error: null };
    const docById = new Map<string, Record<string, unknown>>();
    for (const row of [
      ...(Array.isArray(docs.data) ? docs.data as Record<string, unknown>[] : []),
      ...(Array.isArray(docsByQuery.data) ? docsByQuery.data as Record<string, unknown>[] : []),
    ]) {
      const id = text(row.id);
      if (id) docById.set(id, row);
    }
    const contactIds = uniqueKeepOrder([
      ...Array.from(brByDocNo.values()).map((row) => text(row.contact_id)),
      ...Array.from(docById.values()).map((row) => text(row.contact_id)),
    ]);
    const contacts = contactIds.length > 0
      ? await schemaAdmin().from("contacts").select("id,company_name,nickname").in("id", contactIds).limit(240)
      : { data: [], error: null };
    const contactName = new Map((Array.isArray(contacts.data) ? contacts.data as Record<string, unknown>[] : []).map((row) => [text(row.id), text(row.company_name) || text(row.nickname)]));

    for (const row of brByDocNo.values()) {
      const paymentStatus = text(row.payment_status).toUpperCase() || "PENDING";
      hits.push({
        targetKind: "SUPTHAVEE_BR",
        id: text(row.id),
        docNo: text(row.doc_no),
        kindBadge: paidStatus(paymentStatus) ? "ใบรับวางบิล (จ่ายแล้ว)" : "ใบรับวางบิล (รอตัดจ่าย)",
        vendorName: contactName.get(text(row.contact_id)) || "",
        contactId: text(row.contact_id) || null,
        paymentStatus,
        amount: Number(row.grand_total ?? row.total_amount) || 0,
        docDate: text(row.doc_date).slice(0, 10),
      });
    }
    for (const row of docById.values()) {
      const docType = text(row.doc_type);
      const isPay = docType === "PAY";
      hits.push({
        targetKind: isPay ? "SUPTHAVEE_PAY" : "SUPTHAVEE_DOC",
        id: text(row.id),
        docNo: text(row.doc_no),
        kindBadge: isPay ? "ใบสำคัญจ่าย PAY" : "เอกสารซื้อ",
        vendorName: contactName.get(text(row.contact_id)) || text(row.one_time_customer_name) || text(row.ecommerce_buyer_name),
        contactId: text(row.contact_id) || null,
        paymentStatus: isPay ? "PAID" : text(row.payment_status).toUpperCase() || null,
        amount: Number(row.grand_total ?? row.total_amount) || 0,
        docDate: text(row.doc_date).slice(0, 10),
      });
    }
    const expenses = await schemaAdmin().from("expenses").select("*").order("created_at", { ascending: false }).limit(80);
    if (expenses.error) return { data: [], error: expenses.error.message || "ค้นหาค่าใช้จ่ายไม่สำเร็จ" };
    for (const row of Array.isArray(expenses.data) ? expenses.data as Record<string, unknown>[] : []) {
      hits.push({
        targetKind: "SUPTHAVEE_EXPENSE",
        id: text(row.id),
        docNo: text(row.doc_no) || text(row.expense_no) || text(row.document_no),
        kindBadge: "ค่าใช้จ่าย OPEX",
        vendorName: text(row.vendor_name),
        amount: Number(row.grand_total ?? (Number(row.net_amount || 0) + Number(row.vat_amount || 0))) || 0,
        docDate: (text(row.doc_date) || text(row.expense_date)).slice(0, 10),
      });
    }
  } else {
    const receipts = await schemaAdmin().schema("fnb").from("goods_receipts").select("*").order("created_at", { ascending: false }).limit(60);
    if (receipts.error) return { data: [], error: receipts.error.message || "ค้นหาใบรับของไม่สำเร็จ" };
    const prefix = input.brand === "CHATORN" ? "CT-" : input.brand === "LUCKY_CUP" ? "LC-" : "";
    for (const row of Array.isArray(receipts.data) ? receipts.data as Record<string, unknown>[] : []) {
      const branch = text(row.receiving_branch_code);
      if (prefix && !branch.startsWith(prefix)) continue;
      hits.push({
        targetKind: "FNB_GR",
        id: text(row.id),
        docNo: text(row.gr_no),
        kindBadge: `ใบรับของ ${branch}`,
        vendorName: text(row.vendor_name),
        amount: Number(row.grand_total) || 0,
        docDate: text(row.received_date).slice(0, 10),
      });
    }
  }
  const query = text(input.query);
  const queryLower = query.toLowerCase();
  const queryKey = normalizeVendorSearchKey(query);
  const hint = text(input.vendorHint);
  const contactIdHint = text(input.contactIdHint);
  const targetAmount = Number(input.slipAmount) || 0;
  const ranked = hits
    .map((hit) => ({
      ...hit,
      isAmountExact: targetAmount > 0 && Math.abs(hit.amount - targetAmount) <= 0.05,
    }))
    .filter((hit) => {
      if (!query) return true;
      const haystack = `${hit.docNo} ${hit.vendorName} ${hit.amount}`.toLowerCase();
      if (haystack.includes(queryLower)) return true;
      if (queryKey && normalizeVendorSearchKey(hit.vendorName).includes(queryKey)) return true;
      if (queryKey && normalizeVendorSearchKey(hit.docNo).includes(queryKey)) return true;
      return String(hit.amount).includes(query.replace(/,/g, ""));
    })
    .sort((left, right) => {
      const score = (hit: Hit) => {
        let value = vendorScore(hit.vendorName, hint) * 30;
        if (hit.isAmountExact) value += 100;
        if (hit.isAmountExact && hit.targetKind === "SUPTHAVEE_BR" && !paidStatus(hit.paymentStatus)) value += 25;
        if (contactIdHint && hit.contactId === contactIdHint) value += 50;
        return value;
      };
      return score(right) - score(left);
    });
  return { data: ranked.slice(0, 30), error: null };
}

export async function appendSlipDraftToExistingRecordAction(input: {
  draftId: string;
  targetKind: "SUPTHAVEE_DOC" | "SUPTHAVEE_BR" | "SUPTHAVEE_PAY" | "SUPTHAVEE_EXPENSE" | "FNB_GR";
  targetId: string;
  docNo: string;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const loaded = await getLinePaymentSlipDraftByIdAction(input.draftId);
  if (!loaded.data) return { error: loaded.error || "ไม่พบร่างสลิป" };
  const draft = loaded.data;
  const slipUrls = draftPublicUrls(draft);
  const noteTag = slipNoteTag(draft);
  if (input.targetKind === "SUPTHAVEE_PAY") {
    const attached = await attachDraftSlips(draft, input.targetId, noteTag);
    if (attached) return { error: attached };
    if (slipUrls[0]) await fillEmptyPaymentSlipUrl(input.targetId, slipUrls[0]);
    const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      status: "COMPLETED",
      linked_document_id: DOCUMENT_UUID.test(input.targetId) ? input.targetId : null,
      linked_doc_no: input.docNo,
      updated_at: new Date().toISOString(),
    }).eq("id", draft.id);
    return { error: saved.error?.message || null };
  }
  if (input.targetKind === "SUPTHAVEE_BR") {
    const header = await schemaAdmin()
      .from("doc_headers")
      .select("id, payment_status")
      .eq("id", input.targetId)
      .maybeSingle();
    const document = header.data
      ? { data: null, error: null }
      : await schemaAdmin().from("documents").select("id, payment_status").eq("id", input.targetId).maybeSingle();
    const statusRow = (header.data && typeof header.data === "object" ? header.data : document.data) as Record<string, unknown> | null;
    if (!statusRow) return { error: "ไม่พบใบรับวางบิลที่เลือก" };
    if (!paidStatus(statusRow.payment_status)) {
      return { error: "ใบรับวางบิลนี้ยังไม่ได้บันทึกตัดจ่ายชำระหนี้ กรุณากดปุ่ม นำสลิปไปตัดจ่ายใบวางบิล เพื่อปิดหนี้และออกใบสำคัญจ่าย" };
    }
    const attachedNote = await attachSlipUrlsToBillingNote(input.targetId, slipUrls, noteTag);
    if (attachedNote) return { error: attachedNote };
    const payIds = await findPayDocumentIdsForBillingNote(input.targetId);
    for (const payId of payIds) {
      const attachedPay = await attachDraftSlips(draft, payId, noteTag);
      if (attachedPay) return { error: attachedPay };
      if (slipUrls[0]) await fillEmptyPaymentSlipUrl(payId, slipUrls[0]);
    }
    const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      status: "COMPLETED",
      linked_document_id: DOCUMENT_UUID.test(input.targetId) ? input.targetId : null,
      linked_doc_no: input.docNo,
      updated_at: new Date().toISOString(),
    }).eq("id", draft.id);
    return { error: saved.error?.message || null };
  }
  if (input.targetKind === "SUPTHAVEE_DOC") {
    const attached = await attachDraftSlips(draft, input.targetId, noteTag);
    if (attached) return { error: attached };
    const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      status: "COMPLETED",
      linked_document_id: DOCUMENT_UUID.test(input.targetId) ? input.targetId : null,
      linked_doc_no: input.docNo,
      updated_at: new Date().toISOString(),
    }).eq("id", draft.id);
    return { error: saved.error?.message || null };
  }
  if (input.targetKind === "SUPTHAVEE_EXPENSE") {
    const found = await schemaAdmin().from("expenses").select("*").eq("id", input.targetId).maybeSingle();
    if (found.error) return { error: found.error.message || "อ่านค่าใช้จ่ายไม่สำเร็จ" };
    const expRow = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    if (!expRow) return { error: "ไม่พบค่าใช้จ่ายที่เลือก" };
    const keys = new Set(Object.keys(expRow));
    const updatePayload: Record<string, unknown> = {};
    const slipText = slipUrls.join("\n");
    if (keys.has("notes")) updatePayload.notes = [text(expRow.notes), noteTag, slipText].filter(Boolean).join("\n");
    if (keys.has("description")) updatePayload.description = [text(expRow.description), noteTag, slipText].filter(Boolean).join("\n");
    if (keys.has("attachment_urls") && Array.isArray(expRow.attachment_urls)) {
      updatePayload.attachment_urls = uniqueKeepOrder([...(expRow.attachment_urls as unknown[]).map((item) => text(item)), ...slipUrls]);
    }
    if (keys.has("receipt_url") && !text(expRow.receipt_url) && slipUrls[0]) updatePayload.receipt_url = slipUrls[0];
    if (Object.keys(updatePayload).length > 0) {
      const updated = await schemaAdmin().from("expenses").update(updatePayload).eq("id", input.targetId);
      if (updated.error) return { error: updated.error.message || "แนบสลิปเข้าค่าใช้จ่ายไม่สำเร็จ" };
    }
    const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      status: "COMPLETED",
      linked_document_id: null,
      linked_doc_no: input.docNo,
      updated_at: new Date().toISOString(),
    }).eq("id", draft.id);
    return { error: saved.error?.message || null };
  }
  const found = await schemaAdmin().schema("fnb").from("goods_receipts").select("id,gr_no,delivery_photo_urls,notes").eq("id", input.targetId).maybeSingle();
  if (found.error) return { error: found.error.message || "อ่านใบรับของไม่สำเร็จ" };
  const grRow = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
  if (!grRow) return { error: "ไม่พบใบรับของที่เลือก" };
  const photos = uniqueKeepOrder([...(Array.isArray(grRow.delivery_photo_urls) ? grRow.delivery_photo_urls.map((item) => text(item)) : []), ...slipUrls]);
  const updated = await schemaAdmin().schema("fnb").from("goods_receipts").update({
    delivery_photo_urls: photos,
    notes: [text(grRow.notes), noteTag].filter(Boolean).join("\n"),
  }).eq("id", input.targetId);
  if (updated.error) return { error: updated.error.message || "แนบสลิปเข้าใบรับของไม่สำเร็จ" };
  const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
    status: "COMPLETED",
    linked_document_id: null,
    linked_doc_no: input.docNo,
    updated_at: new Date().toISOString(),
  }).eq("id", draft.id);
  return { error: saved.error?.message || null };
}
