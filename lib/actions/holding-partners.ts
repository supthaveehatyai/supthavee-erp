"use server";

import { revalidatePath } from "next/cache";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { allowsFnbModule } from "@/lib/holding/access-routes";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { getUserAccessContext, requireSuperAdmin } from "@/lib/holding/workspace-access";
import { bangkokTodayIso } from "@/lib/system/pure/buddhist-date";
import { nextHoldingDocumentNo } from "@/lib/system/server/document-sequence";
import { writeSystemHoldingAuditLog } from "@/lib/system/server/governance-guard";
import { runSystemBankBookOcr, runSystemThaiIdCardOcr } from "@/lib/system/server/ocr-presets";
import { signStoragePaths } from "@/lib/system/server/signed-storage-cache";
import { uploadToCorporateVault } from "@/lib/system/server/vault-and-media";
import type {
  HoldingBusinessPartnerRow,
  HoldingPartnerBankAccountRow,
  WorkspaceKey,
} from "@/types/holding";

const WORKSPACES: WorkspaceKey[] = ["supthavee", "fnb", "agri", "prop", "holding"];
const TIERS = ["CORP_VAT", "INDIVIDUAL_ID_1_2", "INTERNAL_NO_ID_1_3"] as const;
const PARTNER_COLUMNS = "id, partner_code, partner_name_th, nickname, entity_type, tax_id, vat_branch_code, vendor_tax_tier, default_wht_rate, partner_roles, allowed_workspaces, default_legal_entity_id, phone, email, address, line_target_id, id_card_vault_path, uses_temporary_bill, notes, is_active, updated_at";
const BANK_COLUMNS = "id, partner_id, bank_code, bank_name, account_no, account_name, promptpay_id, is_default, is_active, notes";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function orNull(value: unknown): string | null {
  const raw = text(value);
  return raw || null;
}

function workspacesOf(value: unknown): WorkspaceKey[] {
  const raw = Array.isArray(value) ? value.map((item) => text(item)) : text(value).split(/[,|]/);
  return raw.filter((item): item is WorkspaceKey => WORKSPACES.includes(item as WorkspaceKey));
}

function stringsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  return text(value).split(/[,|]/).map((item) => item.trim()).filter(Boolean);
}

function tierOf(value: unknown): HoldingBusinessPartnerRow["vendor_tax_tier"] {
  const raw = text(value);
  return TIERS.includes(raw as (typeof TIERS)[number]) ? raw as HoldingBusinessPartnerRow["vendor_tax_tier"] : "CORP_VAT";
}

function partnerOf(value: unknown): HoldingBusinessPartnerRow | null {
  const row = value as Record<string, unknown> | null;
  if (!row || !text(row.id)) return null;
  const rate = Number(row.default_wht_rate);
  return {
    id: text(row.id),
    partner_code: text(row.partner_code),
    partner_name_th: text(row.partner_name_th),
    nickname: orNull(row.nickname),
    entity_type: text(row.entity_type) === "INDIVIDUAL" ? "INDIVIDUAL" : "CORPORATE",
    tax_id: orNull(row.tax_id),
    vat_branch_code: orNull(row.vat_branch_code),
    vendor_tax_tier: tierOf(row.vendor_tax_tier),
    default_wht_rate: Number.isFinite(rate) ? rate : 0,
    partner_roles: stringsOf(row.partner_roles),
    allowed_workspaces: workspacesOf(row.allowed_workspaces),
    default_legal_entity_id: orNull(row.default_legal_entity_id),
    phone: orNull(row.phone),
    email: orNull(row.email),
    address: orNull(row.address),
    line_target_id: orNull(row.line_target_id),
    id_card_vault_path: orNull(row.id_card_vault_path),
    id_card_preview_url: null,
    uses_temporary_bill: row.uses_temporary_bill === true,
    notes: orNull(row.notes),
    is_active: row.is_active !== false,
    updated_at: orNull(row.updated_at),
    bank_accounts: [],
  };
}

function bankOf(value: unknown): HoldingPartnerBankAccountRow | null {
  const row = value as Record<string, unknown> | null;
  if (!row || !text(row.id)) return null;
  return {
    id: text(row.id),
    partner_id: text(row.partner_id),
    bank_code: orNull(row.bank_code),
    bank_name: text(row.bank_name),
    account_no: text(row.account_no),
    account_name: text(row.account_name),
    promptpay_id: orNull(row.promptpay_id),
    is_default: row.is_default === true,
    is_active: row.is_active !== false,
    notes: orNull(row.notes),
  };
}

async function actor(): Promise<{ userId: string; name: string }> {
  const session = await requireSuperAdmin();
  const ctx = await getUserAccessContext(session.userId);
  return { userId: session.userId, name: ctx?.displayActorName || "Super Admin" };
}

async function readPartners(includeInactive: boolean): Promise<{ rows: HoldingBusinessPartnerRow[]; error: string | null }> {
  const rows: HoldingBusinessPartnerRow[] = [];
  for (let page = 0; page < 8; page += 1) {
    let query = schemaAdmin().schema("holding").from("business_partners").select(PARTNER_COLUMNS).order("partner_name_th", { ascending: true });
    if (!includeInactive) query = query.eq("is_active", true);
    const loaded = await query.range(page * 1000, page * 1000 + 999);
    if (loaded.error) return { rows: [], error: loaded.error.message || "โหลดคู่ค้ากลางไม่สำเร็จ" };
    const chunk = (Array.isArray(loaded.data) ? loaded.data : []).map(partnerOf).filter((row): row is HoldingBusinessPartnerRow => Boolean(row));
    rows.push(...chunk);
    if (chunk.length < 1000) break;
  }
  return { rows, error: null };
}

async function attachBanks(rows: HoldingBusinessPartnerRow[]): Promise<void> {
  const ids = rows.map((row) => row.id);
  const banks: HoldingPartnerBankAccountRow[] = [];
  for (let index = 0; index < ids.length; index += 200) {
    const loaded = await schemaAdmin().schema("holding").from("business_partner_bank_accounts").select(BANK_COLUMNS).in("partner_id", ids.slice(index, index + 200)).limit(2000);
    if (loaded.error) continue;
    banks.push(...(Array.isArray(loaded.data) ? loaded.data : []).map(bankOf).filter((row): row is HoldingPartnerBankAccountRow => Boolean(row)));
  }
  const grouped = new Map<string, HoldingPartnerBankAccountRow[]>();
  for (const bank of banks) {
    const list = grouped.get(bank.partner_id) ?? [];
    list.push(bank);
    grouped.set(bank.partner_id, list);
  }
  const paths = rows.map((row) => row.id_card_vault_path || "").filter(Boolean);
  const signed = paths.length ? await signStoragePaths("corporate_vault", paths).catch(() => ({} as Record<string, string>)) : {};
  for (const row of rows) {
    row.bank_accounts = grouped.get(row.id) ?? [];
    row.id_card_preview_url = row.id_card_vault_path ? signed[row.id_card_vault_path] ?? null : null;
  }
}

export async function listHoldingBusinessPartnersAction(opts?: { workspace?: WorkspaceKey; includeInactive?: boolean }): Promise<{ data: HoldingBusinessPartnerRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const ctx = await getUserAccessContext(owner.userId);
  const superAdmin = ctx?.isSuperAdmin === true;
  const fnbReader = ctx ? allowsFnbModule(ctx.fnbModulePermissions, "procurement") : false;
  if (!superAdmin && !fnbReader) return { data: [], error: "ไม่มีสิทธิ์ดูทะเบียนคู่ค้า" };
  const workspace = superAdmin ? opts?.workspace : "fnb";
  const loaded = await readPartners(superAdmin ? opts?.includeInactive === true : false);
  if (loaded.error) return { data: [], error: loaded.error };
  await attachBanks(loaded.rows);
  const data = workspace ? loaded.rows.filter((row) => row.allowed_workspaces.includes(workspace)) : loaded.rows;
  return { data, error: null };
}

export async function saveHoldingBusinessPartnerAction(formData: FormData): Promise<{ error: string | null; partnerCode: string | null }> {
  const who = await actor();
  const name = text(formData.get("partner_name_th"));
  if (!name) return { error: "กรอกชื่อคู่ค้า", partnerCode: null };
  const partnerCode = text(formData.get("partner_code")) || await nextHoldingDocumentNo("holding", "BP", bangkokTodayIso());
  const entityId = text(formData.get("default_legal_entity_id"));
  const row = {
    partner_code: partnerCode,
    partner_name_th: name,
    nickname: orNull(formData.get("nickname")),
    entity_type: text(formData.get("entity_type")) === "INDIVIDUAL" ? "INDIVIDUAL" : "CORPORATE",
    tax_id: orNull(text(formData.get("tax_id")).replace(/\D/g, "")),
    vat_branch_code: text(formData.get("vat_branch_code")) || "00000",
    vendor_tax_tier: tierOf(formData.get("vendor_tax_tier")),
    default_wht_rate: Number(formData.get("default_wht_rate")) || 0,
    partner_roles: formData.getAll("partner_roles").map((item) => text(item)).filter(Boolean),
    allowed_workspaces: workspacesOf(formData.getAll("allowed_workspaces")),
    default_legal_entity_id: entityId || null,
    phone: orNull(formData.get("phone")),
    email: orNull(formData.get("email")),
    address: orNull(formData.get("address")),
    line_target_id: orNull(formData.get("line_target_id")),
    id_card_vault_path: orNull(formData.get("id_card_vault_path")),
    uses_temporary_bill: text(formData.get("uses_temporary_bill")) === "true" || text(formData.get("uses_temporary_bill")) === "on",
    notes: orNull(formData.get("notes")),
    is_active: text(formData.get("is_active")) !== "false",
    updated_at: new Date().toISOString(),
  };
  const id = text(formData.get("id"));
  const saved = id
    ? await schemaAdmin().schema("holding").from("business_partners").update(row).eq("id", id)
    : await schemaAdmin().schema("holding").from("business_partners").insert(row);
  if (saved.error) return { error: saved.error.message || "บันทึกคู่ค้าไม่สำเร็จ", partnerCode: null };
  await writeSystemHoldingAuditLog({
    workspaceKey: "holding",
    actionType: "PARTNER_UPSERT",
    actorUserId: who.userId,
    actorName: who.name,
    targetName: name,
    details: { partner_code: partnerCode, vendor_tax_tier: row.vendor_tax_tier },
  });
  revalidatePath("/holding/partners");
  return { error: null, partnerCode };
}

export async function upsertHoldingPartnerBankAccountAction(formData: FormData): Promise<{ error: string | null }> {
  const who = await actor();
  const partnerId = text(formData.get("partner_id"));
  const accountNo = text(formData.get("account_no")).replace(/\s/g, "");
  if (!partnerId || !accountNo) return { error: "ระบุคู่ค้าและเลขบัญชี" };
  const isDefault = text(formData.get("is_default")) === "true" || text(formData.get("is_default")) === "on";
  if (isDefault) {
    await schemaAdmin().schema("holding").from("business_partner_bank_accounts").update({ is_default: false }).eq("partner_id", partnerId);
  }
  const row = {
    partner_id: partnerId,
    bank_code: orNull(formData.get("bank_code")),
    bank_name: text(formData.get("bank_name")),
    account_no: accountNo,
    account_name: text(formData.get("account_name")),
    promptpay_id: orNull(formData.get("promptpay_id")),
    is_default: isDefault,
    is_active: text(formData.get("is_active")) !== "false",
    notes: orNull(formData.get("notes")),
  };
  const id = text(formData.get("id"));
  const saved = id
    ? await schemaAdmin().schema("holding").from("business_partner_bank_accounts").update(row).eq("id", id)
    : await schemaAdmin().schema("holding").from("business_partner_bank_accounts").insert(row);
  if (saved.error) return { error: saved.error.message || "บันทึกสมุดบัญชีไม่สำเร็จ" };
  await writeSystemHoldingAuditLog({
    workspaceKey: "holding",
    actionType: "PARTNER_BANK_UPSERT",
    actorUserId: who.userId,
    actorName: who.name,
    targetName: accountNo,
    details: { partner_id: partnerId, is_default: isDefault },
  });
  revalidatePath("/holding/partners");
  return { error: null };
}

export async function deleteHoldingPartnerBankAccountAction(id: string): Promise<{ error: string | null }> {
  const who = await actor();
  const bankId = text(id);
  if (!bankId) return { error: "ไม่พบสมุดบัญชี" };
  const saved = await schemaAdmin().schema("holding").from("business_partner_bank_accounts").delete().eq("id", bankId);
  if (saved.error) return { error: saved.error.message || "ลบบัญชีไม่สำเร็จ" };
  await writeSystemHoldingAuditLog({
    workspaceKey: "holding",
    actionType: "PARTNER_BANK_DELETE",
    actorUserId: who.userId,
    actorName: who.name,
    targetName: bankId,
  });
  revalidatePath("/holding/partners");
  return { error: null };
}

export async function listHoldingPartnerBankAccountsAction(partnerId: string): Promise<{ data: HoldingPartnerBankAccountRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const loaded = await schemaAdmin().schema("holding").from("business_partner_bank_accounts").select(BANK_COLUMNS).eq("partner_id", partnerId).limit(40);
  if (loaded.error) return { data: [], error: loaded.error.message || "โหลดบัญชีคู่ค้าไม่สำเร็จ" };
  return { data: (Array.isArray(loaded.data) ? loaded.data : []).map(bankOf).filter((row): row is HoldingPartnerBankAccountRow => Boolean(row)), error: null };
}

export async function scanPartnerIdCardOcrAction(formData: FormData): Promise<{ data: { fullNameTh: string; nationalId: string; address: string; storagePath: string; previewUrl: string | null; checksumOk: boolean } | null; error: string | null }> {
  await actor();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size <= 0) return { data: null, error: "ยังไม่มีรูปบัตรประชาชน" };
  const buffer = Buffer.from(await file.arrayBuffer());
  const uploaded = await uploadToCorporateVault({
    buffer,
    mimeType: file.type || "image/jpeg",
    workspace: "holding",
    folder: "partner-idcards",
    originalName: file.name,
  });
  if (!uploaded.storagePath) return { data: null, error: uploaded.error };
  const ocr = await runSystemThaiIdCardOcr(buffer.toString("base64"));
  const fullNameTh = [ocr.title_th, ocr.first_name_th, ocr.last_name_th].filter(Boolean).join(" ");
  const previewUrl = await signStoragePaths("corporate_vault", [uploaded.storagePath]).then((signed) => signed[uploaded.storagePath || ""] ?? null).catch(() => null);
  return {
    data: {
      fullNameTh,
      nationalId: ocr.national_id,
      address: ocr.registered_address,
      storagePath: uploaded.storagePath,
      previewUrl,
      checksumOk: ocr.checksum_ok,
    },
    error: null,
  };
}

export async function scanPartnerBankBookOcrAction(formData: FormData): Promise<{ data: { bankCode: string; bankName: string; accountNo: string; accountName: string } | null; error: string | null }> {
  await actor();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size <= 0) return { data: null, error: "ยังไม่มีรูปสมุดบัญชี" };
  const ocr = await runSystemBankBookOcr(Buffer.from(await file.arrayBuffer()).toString("base64"), text(formData.get("holder_name")));
  return {
    data: {
      bankCode: ocr.bank_code,
      bankName: ocr.bank_name,
      accountNo: ocr.account_no,
      accountName: ocr.bank_account_name,
    },
    error: null,
  };
}
