"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { logAuditTrail } from "@/lib/supabase/auditService";
import { mergeBillNotes } from "@/lib/procurement/bill-notes";
import { roundTaxMoney } from "@/lib/utils/tax-invoice-status";

function createSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY หรือ NEXT_PUBLIC_SUPABASE_URL");
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function isMissingTaxInvoiceStore(error: { code?: string; message?: string } | null): boolean {
  const message = error?.message ?? "";
  return (
    error?.code === "PGRST202" ||
    error?.code === "42703" ||
    /match_vendor_tax_invoice_transaction|tax_invoice_status|tax_invoice_no|tax_reported_base|does not exist|could not find the function|schema cache/i.test(
      message,
    )
  );
}

function parseDefaultDocType(value: unknown): "AP_TAX" | "AP_INV" | "AP_CASH" | null {
  const raw = String(value ?? "").trim().toUpperCase();
  if (raw === "AP_TAX" || raw === "AP_INV" || raw === "AP_CASH") return raw;
  return null;
}

function parseDefaultVatMode(value: unknown): "EXC_VAT" | "INC_VAT" | "NON_VAT" | null {
  const raw = String(value ?? "").trim().toUpperCase();
  if (raw === "EXC_VAT" || raw === "INC_VAT" || raw === "NON_VAT") return raw;
  return null;
}

export async function loadVendorUsesTemporaryBill(vendorId: string): Promise<{
  usesTemporaryBill: boolean;
  defaultTaxInvoiceStatus: "TAX_READY" | "PENDING_TAX_INVOICE" | null;
  vendorTaxTier: string | null;
  defaultDocType: "AP_TAX" | "AP_INV" | "AP_CASH" | null;
  defaultVatMode: "EXC_VAT" | "INC_VAT" | "NON_VAT" | null;
  error: string | null;
}> {
  const owner = await requireSessionUserId();
  if (!owner.ok) {
    return {
      usesTemporaryBill: false,
      defaultTaxInvoiceStatus: null,
      vendorTaxTier: null,
      defaultDocType: null,
      defaultVatMode: null,
      error: owner.error,
    };
  }
  const id = vendorId.trim();
  if (!id) {
    return {
      usesTemporaryBill: false,
      defaultTaxInvoiceStatus: null,
      vendorTaxTier: null,
      defaultDocType: null,
      defaultVatMode: null,
      error: null,
    };
  }

  try {
    const supabase = createSupabaseAdmin();
    const full = await supabase
      .from("contacts")
      .select("company_name, pending_tax_invoice_default, default_tax_invoice_status, vendor_tax_tier, default_doc_type, default_vat_mode")
      .eq("id", id)
      .maybeSingle();
    const missingDefaults = Boolean(
      full.error && /default_doc_type|default_vat_mode|default_tax_invoice_status|42703|schema cache/i.test(full.error.message),
    );
    const loaded = missingDefaults
      ? await supabase
          .from("contacts")
          .select("company_name, pending_tax_invoice_default, default_tax_invoice_status, vendor_tax_tier")
          .eq("id", id)
          .maybeSingle()
      : full;
    const data = loaded.data;
    const error = loaded.error;
    if (error && /default_tax_invoice_status|42703|schema cache/i.test(error.message)) {
      const legacy = await supabase
        .from("contacts")
        .select("company_name, pending_tax_invoice_default")
        .eq("id", id)
        .maybeSingle();
      if (legacy.error && isMissingTaxInvoiceStore(legacy.error)) {
        const nameOnly = await supabase.from("contacts").select("company_name").eq("id", id).maybeSingle();
        const status = rememberedTaxStatus(nameOnly.data?.company_name, null, null);
        return {
          usesTemporaryBill: status === "PENDING_TAX_INVOICE",
          defaultTaxInvoiceStatus: status,
          vendorTaxTier: null,
          defaultDocType: null,
          defaultVatMode: null,
          error: null,
        };
      }
      if (legacy.error) {
        return {
          usesTemporaryBill: false,
          defaultTaxInvoiceStatus: null,
          vendorTaxTier: null,
          defaultDocType: null,
          defaultVatMode: null,
          error: legacy.error.message,
        };
      }
      const status = rememberedTaxStatus(
        legacy.data?.company_name,
        null,
        (legacy.data as { pending_tax_invoice_default?: boolean | null } | null)
          ?.pending_tax_invoice_default,
      );
      return {
        usesTemporaryBill: status === "PENDING_TAX_INVOICE",
        defaultTaxInvoiceStatus: status,
        vendorTaxTier: null,
        defaultDocType: null,
        defaultVatMode: null,
        error: null,
      };
    }
    if (error) {
      if (isMissingTaxInvoiceStore(error)) {
        const nameOnly = await supabase.from("contacts").select("company_name").eq("id", id).maybeSingle();
        const status = rememberedTaxStatus(nameOnly.data?.company_name, null, null);
        return {
          usesTemporaryBill: status === "PENDING_TAX_INVOICE",
          defaultTaxInvoiceStatus: status,
          vendorTaxTier: null,
          defaultDocType: null,
          defaultVatMode: null,
          error: null,
        };
      }
      return {
        usesTemporaryBill: false,
        defaultTaxInvoiceStatus: null,
        vendorTaxTier: null,
        defaultDocType: null,
        defaultVatMode: null,
        error: error.message,
      };
    }
    const row = data as {
      company_name?: string | null;
      pending_tax_invoice_default?: boolean | null;
      default_tax_invoice_status?: string | null;
      vendor_tax_tier?: string | null;
      default_doc_type?: string | null;
      default_vat_mode?: string | null;
    } | null;
    const status = rememberedTaxStatus(
      row?.company_name,
      row?.default_tax_invoice_status,
      row?.pending_tax_invoice_default,
    );
    const vendorTaxTier = String(row?.vendor_tax_tier ?? "").trim() || null;
    return {
      usesTemporaryBill: status === "PENDING_TAX_INVOICE",
      defaultTaxInvoiceStatus: status,
      vendorTaxTier,
      defaultDocType: parseDefaultDocType(row?.default_doc_type),
      defaultVatMode: parseDefaultVatMode(row?.default_vat_mode),
      error: null,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "โหลดรูปแบบบิลผู้จำหน่ายไม่สำเร็จ";
    return {
      usesTemporaryBill: false,
      defaultTaxInvoiceStatus: null,
      vendorTaxTier: null,
      defaultDocType: null,
      defaultVatMode: null,
      error: message,
    };
  }
}

function rememberedTaxStatus(
  companyName: string | null | undefined,
  storedStatus: string | null | undefined,
  pendingFlag: boolean | null | undefined,
): "TAX_READY" | "PENDING_TAX_INVOICE" | null {
  const stored = String(storedStatus ?? "").trim().toUpperCase();
  if (stored === "TAX_READY" || stored === "PENDING_TAX_INVOICE") return stored;
  if (pendingFlag === true) return "PENDING_TAX_INVOICE";
  const name = String(companyName ?? "").replace(/\s+/g, "");
  const nameLower = name.toLowerCase();
  if (
    name.includes("กมลกิจ") ||
    name.includes("ซีพียู") ||
    name.includes("โอไอซี") ||
    name.includes("ขวัญนคร") ||
    name.includes("อีอาร์เค") ||
    nameLower.includes("uea")
  ) {
    return "PENDING_TAX_INVOICE";
  }
  return null;
}

export async function saveVendorReceiptTaxDefaultsAction(input: {
  vendorId: string;
  docType: "AP_TAX" | "AP_INV" | "AP_CASH";
  vatMode: "EXC_VAT" | "INC_VAT" | "NON_VAT";
  taxInvoiceStatus: "TAX_READY" | "PENDING_TAX_INVOICE";
}): Promise<{ success: boolean; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { success: false, error: owner.error };
  const id = input.vendorId.trim();
  if (!id) return { success: false, error: "ไม่พบผู้จำหน่าย" };
  if (input.docType !== "AP_TAX" && input.docType !== "AP_INV" && input.docType !== "AP_CASH") {
    return { success: false, error: "ประเภทเอกสารไม่ถูกต้อง" };
  }
  if (input.vatMode !== "EXC_VAT" && input.vatMode !== "INC_VAT" && input.vatMode !== "NON_VAT") {
    return { success: false, error: "โหมดภาษีไม่ถูกต้อง" };
  }
  if (input.taxInvoiceStatus !== "TAX_READY" && input.taxInvoiceStatus !== "PENDING_TAX_INVOICE") {
    return { success: false, error: "สถานะใบกำกับภาษีไม่ถูกต้อง" };
  }
  try {
    const supabase = createSupabaseAdmin();
    const rememberTaxableVat =
      (input.vatMode === "EXC_VAT" || input.vatMode === "INC_VAT") && input.docType !== "AP_INV";
    const updated = await supabase
      .from("contacts")
      .update({
        default_doc_type: input.docType,
        default_vat_mode: input.vatMode,
        default_tax_invoice_status: input.taxInvoiceStatus,
        ...(rememberTaxableVat ? { vendor_tax_tier: "CORP_VAT" } : {}),
      } as never)
      .eq("id", id);
    if (updated.error) return { success: false, error: updated.error.message };
    await supabase
      .from("contacts")
      .update({ pending_tax_invoice_default: input.taxInvoiceStatus === "PENDING_TAX_INVOICE" } as never)
      .eq("id", id);
    revalidatePath("/dashboard/procurement/goods-receipt");
    revalidatePath("/purchases/manual-receipt");
    return { success: true, error: null };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "บันทึกค่าเริ่มต้นภาษีผู้จำหน่ายไม่สำเร็จ",
    };
  }
}

export async function rememberVendorTaxInvoiceStatus(
  vendorId: string,
  status: "TAX_READY" | "PENDING_TAX_INVOICE",
): Promise<void> {
  const id = vendorId.trim();
  if (!id) return;
  const supabase = createSupabaseAdmin();
  await supabase
    .from("contacts")
    .update({ default_tax_invoice_status: status } as never)
    .eq("id", id);
  await supabase
    .from("contacts")
    .update({ pending_tax_invoice_default: status === "PENDING_TAX_INVOICE" } as never)
    .eq("id", id);
}

export async function togglePurchaseTaxInvoiceStatusAction(
  documentId: string,
  targetStatus: "PENDING_TAX_INVOICE" | "TAX_READY",
): Promise<{ success: boolean; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { success: false, error: owner.error };
  const userId = owner.userId;
  const id = documentId.trim();
  if (!id) return { success: false, error: "ไม่พบเอกสาร" };
  if (targetStatus !== "PENDING_TAX_INVOICE" && targetStatus !== "TAX_READY") {
    return { success: false, error: "สถานะใบกำกับภาษีไม่ถูกต้อง" };
  }

  try {
    const supabase = createSupabaseAdmin();
    const rpcClient = supabase as unknown as {
      rpc: (
        fn: "set_purchase_tax_invoice_status",
        args: {
          p_document_id: string;
          p_target_status: "PENDING_TAX_INVOICE" | "TAX_READY";
          p_actor_id: string;
        },
      ) => Promise<{ error: { code?: string; message?: string } | null }>;
    };
    const { error } = await rpcClient.rpc("set_purchase_tax_invoice_status", {
      p_document_id: id,
      p_target_status: targetStatus,
      p_actor_id: userId,
    });
    if (error && !isMissingTaxInvoiceStore(error)) {
      return { success: false, error: error.message ?? "เปลี่ยนสถานะใบกำกับภาษีไม่สำเร็จ" };
    }
    if (error) {
      const current = await supabase
        .from("documents")
        .select("doc_no, doc_date, reference_no")
        .eq("id", id)
        .maybeSingle();
      const currentRow = current.data as {
        doc_no?: string | null;
        doc_date?: string | null;
        reference_no?: string | null;
      } | null;
      const patch: Record<string, string> = { tax_invoice_status: targetStatus };
      if (targetStatus === "TAX_READY") {
        const taxNo =
          String(currentRow?.reference_no ?? "").trim() ||
          String(currentRow?.doc_no ?? "").trim();
        const taxDate = String(currentRow?.doc_date ?? "").slice(0, 10);
        if (taxNo) patch.tax_invoice_no = taxNo;
        if (/^\d{4}-\d{2}-\d{2}$/.test(taxDate)) patch.tax_invoice_date = taxDate;
      }
      const fallback = await supabase
        .from("documents")
        .update(patch as never)
        .eq("id", id);
      if (fallback.error) {
        if (isMissingTaxInvoiceStore(fallback.error)) {
          return {
            success: false,
            error: "ยังไม่มีคอลัมน์ tax_invoice_status หรือ RPC set_purchase_tax_invoice_status บนฐานข้อมูล",
          };
        }
        return { success: false, error: fallback.error.message };
      }
      await logAuditTrail("documents", id, "UPDATE", null, {
        tax_invoice_status: targetStatus,
        actor_id: userId,
      });
    }

    const { data: header } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", id)
      .maybeSingle();
    revalidatePath("/purchases");
    revalidatePath("/purchases/[docNo]", "page");
    const docNo = String(header?.doc_no ?? "").trim();
    if (docNo) revalidatePath(`/purchases/${docNo}`);
    return { success: true, error: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "เปลี่ยนสถานะใบกำกับภาษีไม่สำเร็จ";
    return { success: false, error: message };
  }
}

type MatchDocumentRow = {
  id: string;
  doc_no: string;
  contact_id: string | null;
  status: string | null;
  grand_total: number | null;
  tax_invoice_status: string | null;
  notes: string | null;
  attachment_url: string | null;
  attachment_urls: string[] | null;
};

type TaxInvoiceAttachment = {
  name: string;
  path: string;
  url: string;
  type: string;
  size: number;
  uploaded_at: string;
};

function mimeFromTaxFileUrl(url: string): string {
  const lower = url.toLowerCase().split("?")[0] ?? "";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "image/webp";
}

function incomingTaxAttachments(
  taxInvoiceNo: string,
  taxInvoiceFileUrl: string | null,
  taxInvoiceAttachments?: TaxInvoiceAttachment[] | null,
): TaxInvoiceAttachment[] {
  const fromInput = (taxInvoiceAttachments ?? []).filter((item) => item?.url && item?.path);
  if (fromInput.length > 0) return fromInput;
  if (!taxInvoiceFileUrl) return [];
  return [
    {
      name: taxInvoiceNo,
      path: taxInvoiceFileUrl,
      url: taxInvoiceFileUrl,
      type: mimeFromTaxFileUrl(taxInvoiceFileUrl),
      size: 0,
      uploaded_at: new Date().toISOString(),
    },
  ];
}

async function appendTaxInvoiceGallery(
  supabase: ReturnType<typeof createSupabaseAdmin>,
  documentIds: string[],
  incomingAttachments: TaxInvoiceAttachment[],
): Promise<string | null> {
  if (incomingAttachments.length === 0) return null;
  const incomingUrls = incomingAttachments.map((item) => item.url).filter(Boolean);
  const { data, error } = await supabase
    .from("documents")
    .select("id, doc_no, notes, attachment_url, attached_file_url, attachment_urls")
    .in("id", documentIds);
  if (error) return error.message;
  for (const row of data ?? []) {
    const current = row as {
      id: string;
      notes?: string | null;
      attachment_url?: string | null;
      attachment_urls?: string[] | null;
    };
    const notes = mergeBillNotes(current.notes, {
      attachment_urls: incomingUrls,
      attachments: incomingAttachments,
    });
    const urls = Array.isArray(current.attachment_urls) ? [...current.attachment_urls] : [];
    for (const url of incomingUrls) {
      if (!urls.includes(url)) urls.push(url);
    }
    const payload: Record<string, unknown> = { notes, attachment_urls: urls };
    if (!String(current.attachment_url ?? "").trim() && incomingUrls[0]) {
      payload.attachment_url = incomingUrls[0];
    }
    const updated = await supabase.from("documents").update(payload as never).eq("id", current.id);
    if (updated.error && /attachment_urls|schema cache/i.test(updated.error.message)) {
      const { attachment_urls: _urls, ...withoutUrls } = payload;
      const retry = await supabase.from("documents").update(withoutUrls as never).eq("id", current.id);
      if (retry.error) return retry.error.message;
    } else if (updated.error) {
      return updated.error.message;
    }
  }
  return null;
}

async function applyTaxInvoiceMatch(
  supabase: ReturnType<typeof createSupabaseAdmin>,
  input: {
    documentIds: string[];
    taxInvoiceNo: string;
    taxInvoiceDate: string;
    actualTaxBase: number;
    actualVatAmount: number;
    taxInvoiceFileUrl: string | null;
    taxInvoiceAttachments: TaxInvoiceAttachment[];
    adjustApToTaxInvoice: boolean;
  },
): Promise<string | null> {
  const { data, error } = await supabase
    .from("documents")
    .select("id, doc_no, contact_id, status, grand_total, tax_invoice_status, notes, attachment_url, attachment_urls")
    .in("id", input.documentIds);
  if (error) return error.message;

  const byId = new Map(
    ((data ?? []) as MatchDocumentRow[]).map((row) => [row.id, row]),
  );
  const rows = input.documentIds.map((id) => byId.get(id)).filter((row): row is MatchDocumentRow => Boolean(row));
  if (rows.length !== input.documentIds.length) return "ไม่พบเอกสารบางใบที่เลือก";

  const vendorIds = new Set(rows.map((row) => row.contact_id).filter(Boolean));
  if (vendorIds.size !== 1) return "ประกบใบกำกับได้เฉพาะเอกสารของผู้จำหน่ายรายเดียวกัน";
  const blocked = rows.find((row) => {
    const status = String(row.status ?? "").toUpperCase();
    const taxStatus = String(row.tax_invoice_status ?? "").toUpperCase();
    return status === "VOID" || taxStatus !== "PENDING_TAX_INVOICE";
  });
  if (blocked) {
    return `เอกสาร ${blocked.doc_no} ไม่ได้อยู่สถานะรอใบกำกับภาษี`;
  }

  const deliveryTotal = roundTaxMoney(
    rows.reduce((sum, row) => sum + Number(row.grand_total ?? 0), 0),
  );
  const taxTotal = roundTaxMoney(input.actualTaxBase + input.actualVatAmount);
  const variance = roundTaxMoney(taxTotal - deliveryTotal);
  const primary = rows[0];
  if (!primary) return "ไม่พบเอกสารสำหรับประกบใบกำกับ";

  for (const [index, row] of rows.entries()) {
    const isPrimary = index === 0;
    const urls = Array.isArray(row.attachment_urls) ? [...row.attachment_urls] : [];
    for (const attachment of input.taxInvoiceAttachments) {
      if (attachment.url && !urls.includes(attachment.url)) urls.push(attachment.url);
    }
    const notes = input.taxInvoiceAttachments.length > 0
      ? mergeBillNotes(row.notes, {
          attachment_urls: input.taxInvoiceAttachments.map((item) => item.url),
          attachments: input.taxInvoiceAttachments,
        })
      : row.notes;
    const nextGrand =
      isPrimary && input.adjustApToTaxInvoice
        ? roundTaxMoney(Number(row.grand_total ?? 0) + variance)
        : Number(row.grand_total ?? 0);
    const payload = {
      tax_invoice_status: isPrimary ? "TAX_READY" : "CONSOLIDATED_CHILD",
      tax_invoice_no: input.taxInvoiceNo,
      tax_invoice_date: input.taxInvoiceDate,
      tax_reported_base: isPrimary ? input.actualTaxBase : null,
      tax_reported_vat: isPrimary ? input.actualVatAmount : null,
      tax_invoice_file_url: input.taxInvoiceFileUrl,
      grand_total: nextGrand,
      notes,
      attachment_urls: urls,
      ...(!String(row.attachment_url ?? "").trim() && urls[0] ? { attachment_url: urls[0] } : {}),
    };
    const { error: updateError } = await supabase
      .from("documents")
      .update(payload as never)
      .eq("id", row.id);
    if (updateError && /attachment_urls|schema cache/i.test(updateError.message)) {
      const { attachment_urls: _urls, ...withoutUrls } = payload;
      const retry = await supabase.from("documents").update(withoutUrls as never).eq("id", row.id);
      if (retry.error) return retry.error.message;
    } else if (updateError) {
      return updateError.message;
    }
  }

  return null;
}

export async function matchVendorTaxInvoiceAction(input: {
  documentIds: string[];
  taxInvoiceNo: string;
  taxInvoiceDate: string;
  actualTaxBase: number;
  actualVatAmount: number;
  taxInvoiceFileUrl?: string | null;
  taxInvoiceAttachments?: {
    name: string;
    path: string;
    url: string;
    type: string;
    size: number;
    uploaded_at: string;
  }[] | null;
  adjustApToTaxInvoice: boolean;
}): Promise<{ success: boolean; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { success: false, error: owner.error };

    const documentIds = [...new Set((input.documentIds ?? []).map((id) => id.trim()).filter(Boolean))];
    const taxInvoiceNo = input.taxInvoiceNo?.trim() ?? "";
    const taxInvoiceDate = input.taxInvoiceDate?.trim() ?? "";
    const actualTaxBase = roundTaxMoney(Number(input.actualTaxBase));
    const actualVatAmount = roundTaxMoney(Number(input.actualVatAmount));
    const taxInvoiceFileUrl = input.taxInvoiceFileUrl?.trim() || null;
    const taxInvoiceAttachments = incomingTaxAttachments(
      taxInvoiceNo,
      taxInvoiceFileUrl,
      input.taxInvoiceAttachments,
    );
    if (documentIds.length === 0) return { success: false, error: "ยังไม่ได้เลือกใบส่งของ" };
    if (!taxInvoiceNo) return { success: false, error: "กรุณากรอกเลขที่ใบกำกับภาษีตัวจริง" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(taxInvoiceDate)) {
      return { success: false, error: "กรุณาระบุวันที่ใบกำกับภาษีตัวจริง" };
    }
    if (actualTaxBase < 0 || actualVatAmount < 0) {
      return { success: false, error: "ฐานภาษีและภาษีมูลค่าเพิ่มต้องไม่ติดลบ" };
    }

    const supabase = createSupabaseAdmin();
    const rpcPayload = {
      p_document_ids: documentIds,
      p_tax_invoice_no: taxInvoiceNo,
      p_tax_invoice_date: taxInvoiceDate,
      p_actual_tax_base: actualTaxBase,
      p_actual_vat_amount: actualVatAmount,
      p_tax_invoice_file_url: taxInvoiceFileUrl,
      p_adjust_ap_to_tax_invoice: input.adjustApToTaxInvoice === true,
    };
    const { error: rpcError } = await supabase.rpc(
      "match_vendor_tax_invoice_transaction",
      rpcPayload,
    );
    if (rpcError && !isMissingTaxInvoiceStore(rpcError)) {
      return { success: false, error: rpcError.message };
    }
    if (rpcError) {
      const fallbackError = await applyTaxInvoiceMatch(supabase, {
        documentIds,
        taxInvoiceNo,
        taxInvoiceDate,
        actualTaxBase,
        actualVatAmount,
        taxInvoiceFileUrl,
        taxInvoiceAttachments,
        adjustApToTaxInvoice: input.adjustApToTaxInvoice === true,
      });
      if (fallbackError) {
        return {
          success: false,
          error: isMissingTaxInvoiceStore({ message: fallbackError })
            ? "ยังไม่ได้ติดตั้งคอลัมน์ใบกำกับภาษี — รัน SQL match_vendor_tax_invoice_transaction บน Supabase ก่อน"
            : fallbackError,
        };
      }
    } else if (taxInvoiceAttachments.length > 0) {
      const galleryError = await appendTaxInvoiceGallery(supabase, documentIds, taxInvoiceAttachments);
      if (galleryError) return { success: false, error: galleryError };
    }

    const correlationId = crypto.randomUUID();
    for (const documentId of documentIds) {
      await logAuditTrail(
        "documents",
        documentId,
        "UPDATE",
        { tax_invoice_status: "PENDING_TAX_INVOICE" },
        {
          tax_invoice_status: documentId === documentIds[0] ? "TAX_READY" : "CONSOLIDATED_CHILD",
          tax_invoice_no: taxInvoiceNo,
          tax_invoice_date: taxInvoiceDate,
          tax_reported_base: documentId === documentIds[0] ? actualTaxBase : null,
          tax_reported_vat: documentId === documentIds[0] ? actualVatAmount : null,
          adjust_ap_to_tax_invoice: input.adjustApToTaxInvoice === true,
        },
        null,
        { correlationId },
      );
    }

    const { data: matchedRows } = await supabase
      .from("documents")
      .select("doc_no")
      .in("id", documentIds);
    const matchedDocNos = (matchedRows ?? [])
      .map((row) => String((row as { doc_no?: string | null }).doc_no ?? "").trim())
      .filter(Boolean);
    revalidatePath("/purchases");
    revalidatePath("/purchases/[doc_no]", "page");
    for (const docNo of matchedDocNos) {
      revalidatePath("/purchases/" + docNo);
      revalidatePath("/purchases/" + encodeURIComponent(docNo));
    }
    revalidatePath("/finance/tax-reports");
    return { success: true, error: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "ประกบใบกำกับภาษีไม่สำเร็จ";
    return { success: false, error: message };
  }
}
