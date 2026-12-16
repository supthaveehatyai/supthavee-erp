"use server";

import { requireSessionUserId } from "@/lib/auth/current-user";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { saveDocumentProcurementBills } from "@/lib/actions/procurement-bills";
import {
  archiveSlipToGoogleDrive,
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

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  return [];
}

async function withPreview(row: LinePaymentSlipDraftRow): Promise<LinePaymentSlipDraftRow> {
  const signed = await signStoragePaths(BUCKET, row.slip_storage_paths).catch(() => ({} as Record<string, string>));
  const preview = row.slip_storage_paths.map((path) => signed[path]).filter(Boolean);
  return { ...row, preview_urls: preview.length > 0 ? preview : row.slip_image_urls };
}

function draftOf(value: unknown): LinePaymentSlipDraftRow | null {
  const row = value as Record<string, unknown> | null;
  if (!row || !text(row.id)) return null;
  const drive = text(row.drive_status);
  const status = text(row.status) || "DRAFT_PENDING_BILL";
  return {
    id: text(row.id),
    draft_no: text(row.draft_no),
    workspace_key: text(row.workspace_key) || "supthavee",
    channel_code: text(row.channel_code) || null,
    entity_code: text(row.entity_code) || null,
    branch_code: text(row.branch_code) || null,
    vendor_hint: text(row.vendor_hint) || null,
    matched_contact_id: text(row.matched_contact_id) || null,
    matched_contact_name: text(row.matched_contact_name) || null,
    transfer_date: text(row.transfer_date) || null,
    transfer_time: text(row.transfer_time) || null,
    amount: Number.isFinite(Number(row.amount)) ? Number(row.amount) : null,
    trans_ref: text(row.trans_ref) || null,
    sender_bank: text(row.sender_bank) || null,
    payee_name: text(row.payee_name) || null,
    memo: text(row.memo) || null,
    slip_image_urls: list(row.slip_image_urls),
    slip_storage_paths: list(row.slip_storage_paths),
    drive_status: drive === "SYNCED" || drive === "PENDING_CONFIG" || drive === "FAILED" ? drive : null,
    drive_file_id: text(row.drive_file_id) || null,
    drive_file_url: text(row.drive_file_url) || null,
    drive_folder_path: text(row.drive_folder_path) || null,
    status: status === "COMPLETED" || status === "CANCELLED" ? status : "DRAFT_PENDING_BILL",
    completed_document_id: text(row.completed_document_id) || null,
    completed_doc_no: text(row.completed_doc_no) || null,
    created_at: text(row.created_at) || null,
  };
}

async function attachDraftSlips(draft: LinePaymentSlipDraftRow, documentId: string): Promise<string | null> {
  const attachments = (draft.slip_storage_paths.length > 0 ? draft.slip_storage_paths : draft.slip_image_urls).map((path, index) => {
    const url = path.startsWith("http")
      ? path
      : schemaAdmin().storage.from(BUCKET).getPublicUrl(path).data.publicUrl || draft.slip_image_urls[index] || path;
    return {
      name: `สลิปโอน-${index + 1}.jpg`,
      path: url,
      url,
      type: "image/jpeg",
      size: 0,
      uploaded_at: new Date().toISOString(),
    };
  });
  if (attachments.length === 0) return null;
  const saved = await saveDocumentProcurementBills({
    documentId,
    docHeaderId: documentId,
    bills: { attachment_urls: attachments.map((item) => item.url), attachments },
  });
  return saved.success ? null : saved.error;
}

export async function listLineOaCommandsAction(channelCode: string): Promise<{ data: LineOaCommandRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_oa_commands")
    .select("id, channel_code, command_key, title_th, reply_mode, visibility, reply_text, image_url, flex_url, is_active, sort_order")
    .eq("channel_code", channelCode)
    .order("sort_order", { ascending: true })
    .limit(80);
  if (loaded.error) return { data: [], error: loaded.error.message || "โหลดคำสั่งไม่สำเร็จ" };
  const data = (Array.isArray(loaded.data) ? loaded.data : []).map((item) => {
    const row = item as Record<string, unknown>;
    const mode = text(row.reply_mode);
    const visibility = text(row.visibility);
    return {
      id: text(row.id),
      channel_code: text(row.channel_code),
      command_key: text(row.command_key).replace(/^#/, ""),
      title_th: text(row.title_th),
      reply_mode: mode === "IMAGE_TEXT" || mode === "FLEX_LINK" || mode === "SLIP_TO_DRAFT" ? mode : "TEXT",
      visibility: visibility === "INTERNAL_ONLY" ? "INTERNAL_ONLY" : "PUBLIC",
      reply_text: text(row.reply_text) || null,
      image_url: text(row.image_url) || null,
      flex_url: text(row.flex_url) || null,
      is_active: row.is_active !== false,
      sort_order: Number(row.sort_order) || 0,
    } satisfies LineOaCommandRow;
  });
  return { data, error: null };
}

export async function saveLineOaCommandAction(input: {
  id?: string | null;
  channelCode: string;
  commandKey: string;
  titleTh: string;
  replyMode: LineOaCommandRow["reply_mode"];
  visibility: LineOaCommandRow["visibility"];
  replyText?: string | null;
  imageUrl?: string | null;
  flexUrl?: string | null;
  isActive: boolean;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const commandKey = input.commandKey.trim().replace(/^#/, "");
  if (!input.channelCode.trim() || !commandKey) return { error: "ระบุช่องและคำสั่ง" };
  const row = {
    channel_code: input.channelCode.trim(),
    command_key: commandKey,
    title_th: input.titleTh.trim(),
    reply_mode: input.replyMode,
    visibility: input.visibility,
    reply_text: input.replyText?.trim() || null,
    image_url: input.imageUrl?.trim() || null,
    flex_url: input.flexUrl?.trim() || null,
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
  const saved = await schemaAdmin().schema("holding").from("line_oa_commands").delete().eq("id", id);
  return { error: saved.error?.message || null };
}

export async function listKnownGroupsForRoutingAction(): Promise<{ data: LineGroupRoutingRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const [groups, routes] = await Promise.all([
    schemaAdmin().from("line_known_groups").select("group_id, group_name").order("last_active_at", { ascending: false }).limit(80),
    schemaAdmin().schema("holding").from("line_group_routings").select("id, channel_code, group_id, group_name, is_internal_authorized, default_workspace_key").limit(200),
  ]);
  if (groups.error) return { data: [], error: groups.error.message || "โหลดกลุ่มไม่สำเร็จ" };
  const routed = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(routes.data) ? routes.data : []) {
    const row = item as Record<string, unknown>;
    routed.set(text(row.group_id), row);
  }
  const data = (Array.isArray(groups.data) ? groups.data : []).map((item) => {
    const group = item as Record<string, unknown>;
    const route = routed.get(text(group.group_id));
    const workspace = text(route?.default_workspace_key);
    return {
      id: text(route?.id) || text(group.group_id),
      channel_code: text(route?.channel_code) || null,
      group_id: text(group.group_id),
      group_name: text(group.group_name) || text(route?.group_name) || null,
      is_internal_authorized: route?.is_internal_authorized === true,
      default_workspace_key: (workspace || null) as WorkspaceKey | null,
    } satisfies LineGroupRoutingRow;
  });
  return { data, error: routes.error?.message || null };
}

export async function saveLineGroupRoutingAction(input: {
  groupId: string;
  groupName?: string | null;
  channelCode?: string | null;
  isInternalAuthorized: boolean;
  defaultWorkspaceKey: string | null;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const saved = await schemaAdmin().schema("holding").from("line_group_routings").upsert(
    {
      group_id: input.groupId,
      group_name: input.groupName?.trim() || null,
      channel_code: input.channelCode?.trim() || null,
      is_internal_authorized: input.isInternalAuthorized,
      default_workspace_key: input.defaultWorkspaceKey,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "group_id" },
  );
  return { error: saved.error?.message || null };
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
    },
    appsScript: GOOGLE_APPS_SCRIPT_SLIP_BRIDGE_CODE,
    error: null,
  };
}

export async function saveGoogleDriveSlipConfigAction(input: {
  webappUrl: string;
  sharedSecret: string;
  rootFolderName?: string;
}): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const root = input.rootFolderName?.trim() || "สลิปโอนจ่าย";
  const saved = await schemaAdmin().schema("holding").from("system_integrations").upsert(
    {
      integration_key: "GOOGLE_DRIVE_SLIP_ARCHIVER",
      webapp_url: input.webappUrl.trim(),
      shared_secret: input.sharedSecret.trim(),
      root_folder_name: root,
      config_json: { webapp_url: input.webappUrl.trim(), shared_secret: input.sharedSecret.trim(), root_folder_name: root },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "integration_key" },
  );
  return { error: saved.error?.message || null };
}

export async function testGoogleDriveSlipUploadAction(): Promise<{ error: string | null; status: string }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error, status: "FAILED" };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const result = await archiveSlipToGoogleDrive({
    buffer: png,
    mimeType: "image/png",
    fileName: `test_${Date.now()}.png`,
    entityFolderName: "ทดสอบ",
    yearMonthFolder: new Date().toISOString().slice(0, 7),
  });
  return { error: result.error, status: result.status };
}

export async function syncPendingSlipsToGoogleDriveAction(): Promise<{ error: string | null; synced: number }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error, synced: 0 };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_payment_slip_drafts")
    .select("id, draft_no, entity_code, transfer_date, amount, trans_ref, vendor_hint, matched_contact_name, slip_storage_paths, slip_image_urls, drive_status, drive_folder_path, status")
    .order("created_at", { ascending: false })
    .limit(40);
  if (loaded.error) return { error: loaded.error.message || "โหลดสลิปค้างไม่สำเร็จ", synced: 0 };
  let synced = 0;
  for (const item of Array.isArray(loaded.data) ? loaded.data : []) {
    const draft = draftOf(item);
    if (!draft || draft.status === "CANCELLED" || draft.drive_status === "SYNCED") continue;
    const path = draft.slip_storage_paths[0];
    const source = path ? schemaAdmin().storage.from(BUCKET).getPublicUrl(path).data.publicUrl : draft.slip_image_urls[0];
    if (!source) continue;
    const file = await fetch(source).then((response) => (response.ok ? response.arrayBuffer() : null)).catch(() => null);
    if (!file) continue;
    const archived = await archiveSlipToGoogleDrive({
      buffer: Buffer.from(file),
      mimeType: "image/jpeg",
      fileName: `${draft.draft_no}.jpg`,
      entityFolderName: draft.entity_code === "JASMINE_PLUS" ? "บริษัท จัสมิน พลัส จำกัด" : draft.entity_code === "LIMWONWIWAT" ? "บริษัท ลิ่มวรวิวัฒน์ จำกัด" : "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด",
      yearMonthFolder: (draft.transfer_date || new Date().toISOString()).slice(0, 7),
    });
    await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
      drive_status: archived.status,
      drive_file_id: archived.fileId,
      drive_file_url: archived.fileUrl,
      drive_folder_path: archived.folderPath,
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
    .select("id, draft_no, workspace_key, channel_code, entity_code, branch_code, vendor_hint, matched_contact_id, matched_contact_name, transfer_date, transfer_time, amount, trans_ref, sender_bank, payee_name, memo, slip_image_urls, slip_storage_paths, drive_status, drive_file_id, drive_file_url, drive_folder_path, status, completed_document_id, completed_doc_no, created_at")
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
    .select("id, draft_no, workspace_key, channel_code, entity_code, branch_code, vendor_hint, matched_contact_id, matched_contact_name, transfer_date, transfer_time, amount, trans_ref, sender_bank, payee_name, memo, slip_image_urls, slip_storage_paths, drive_status, drive_file_id, drive_file_url, drive_folder_path, status, completed_document_id, completed_doc_no, created_at")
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
  const attached = await attachDraftSlips(loaded.data, input.documentId);
  const saved = await schemaAdmin().schema("holding").from("line_payment_slip_drafts").update({
    status: "COMPLETED",
    completed_document_id: input.documentId,
    completed_doc_no: input.docNo,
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
