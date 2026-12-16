"use server";

import { requireSessionUserId } from "@/lib/auth/current-user";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { bangkokTodayIso } from "@/lib/system/pure/buddhist-date";
import { nextHoldingDocumentNo } from "@/lib/system/server/document-sequence";
import type { HoldingBusinessPartnerRow, HoldingPartnerBankAccountRow, WorkspaceKey } from "@/types/holding";

const WORKSPACES: WorkspaceKey[] = ["supthavee", "fnb", "agri", "prop", "holding"];

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function workspacesOf(value: unknown): WorkspaceKey[] {
  const raw = Array.isArray(value) ? value.map((item) => text(item)) : text(value).split(/[,|]/);
  return raw.filter((item): item is WorkspaceKey => WORKSPACES.includes(item as WorkspaceKey));
}

function partnerOf(value: unknown): HoldingBusinessPartnerRow | null {
  const row = value as Record<string, unknown> | null;
  if (!row || !text(row.id)) return null;
  return {
    id: text(row.id),
    partner_code: text(row.partner_code),
    partner_name_th: text(row.partner_name_th),
    nickname: text(row.nickname) || null,
    allowed_workspaces: workspacesOf(row.allowed_workspaces),
    is_active: row.is_active !== false,
  };
}

export async function listHoldingBusinessPartnersAction(workspace?: WorkspaceKey): Promise<{ data: HoldingBusinessPartnerRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("business_partners")
    .select("id, partner_code, partner_name_th, nickname, allowed_workspaces, is_active")
    .eq("is_active", true)
    .order("partner_name_th", { ascending: true })
    .limit(400);
  if (loaded.error) return { data: [], error: loaded.error.message || "โหลดคู่ค้ากลางไม่สำเร็จ" };
  const rows = (Array.isArray(loaded.data) ? loaded.data : []).map(partnerOf).filter((row): row is HoldingBusinessPartnerRow => Boolean(row));
  return { data: workspace ? rows.filter((row) => row.allowed_workspaces.includes(workspace)) : rows, error: null };
}

export async function saveHoldingBusinessPartnerAction(formData: FormData): Promise<{ error: string | null; partnerCode: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error, partnerCode: null };
  const name = text(formData.get("partner_name_th"));
  if (!name) return { error: "กรอกชื่อคู่ค้า", partnerCode: null };
  const partnerCode = text(formData.get("partner_code")) || await nextHoldingDocumentNo("holding", "BP", bangkokTodayIso());
  const row = {
    partner_code: partnerCode,
    partner_name_th: name,
    nickname: text(formData.get("nickname")) || null,
    allowed_workspaces: workspacesOf(text(formData.get("allowed_workspaces"))),
    is_active: text(formData.get("is_active")) !== "false",
    updated_at: new Date().toISOString(),
  };
  const id = text(formData.get("id"));
  const saved = id
    ? await schemaAdmin().schema("holding").from("business_partners").update(row).eq("id", id)
    : await schemaAdmin().schema("holding").from("business_partners").insert(row);
  return { error: saved.error?.message || null, partnerCode };
}

export async function upsertHoldingPartnerBankAccountAction(formData: FormData): Promise<{ error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };
  const partnerId = text(formData.get("partner_id"));
  const accountNo = text(formData.get("account_no"));
  if (!partnerId || !accountNo) return { error: "ระบุคู่ค้าและเลขบัญชี" };
  const row = {
    partner_id: partnerId,
    bank_name: text(formData.get("bank_name")),
    account_name: text(formData.get("account_name")),
    account_no: accountNo,
    is_active: text(formData.get("is_active")) !== "false",
    updated_at: new Date().toISOString(),
  };
  const id = text(formData.get("id"));
  const saved = id
    ? await schemaAdmin().schema("holding").from("business_partner_bank_accounts").update(row).eq("id", id)
    : await schemaAdmin().schema("holding").from("business_partner_bank_accounts").upsert(row, { onConflict: "partner_id,account_no" });
  return { error: saved.error?.message || null };
}

export async function listHoldingPartnerBankAccountsAction(partnerId: string): Promise<{ data: HoldingPartnerBankAccountRow[]; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: [], error: owner.error };
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("business_partner_bank_accounts")
    .select("id, partner_id, bank_name, account_name, account_no, is_active")
    .eq("partner_id", partnerId)
    .limit(20);
  if (loaded.error) return { data: [], error: loaded.error.message || "โหลดบัญชีคู่ค้าไม่สำเร็จ" };
  const data = (Array.isArray(loaded.data) ? loaded.data : []).map((item) => {
    const row = item as Record<string, unknown>;
    return {
      id: text(row.id),
      partner_id: text(row.partner_id),
      bank_name: text(row.bank_name),
      account_name: text(row.account_name),
      account_no: text(row.account_no),
      is_active: row.is_active !== false,
    };
  });
  return { data, error: null };
}
