"use server";

/**
 * Phase 5 — AP Payment (จ่ายชำระหนี้ซัพพลายเออร์) Server Actions.
 * Zero Client-Side Fetching: Service Role (`supabaseAdmin`) only.
 *
 * Ledger source: Phase 4/5 `documents` (internal doc_no).
 * Payables: AP_TAX / AP_INV (บิลซัพพลายเออร์) + TB (สรุปวางบิลช่าง).
 * Vendor invoice ref lives in `notes` — no dedicated reference_no column yet.
 */

import { revalidatePath } from "next/cache";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { generateDocumentNumber } from "@/lib/actions/document-actions";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { syncBillingNotesAfterInvoicePayment } from "@/lib/actions/finance/billing-note-status";
import {
  getLinePaymentSlipDraftByIdAction,
  markLineSlipDraftCompletedAction,
} from "@/lib/actions/holding-line-commands";
import { saveDocumentProcurementBills } from "@/lib/actions/procurement-bills";
import { roundMoney } from "@/lib/utils/payment-fifo";
import {
  isOverdue,
  resolveDueDate,
  todayIsoDate,
} from "@/lib/utils/outstanding-summary";
import { paymentTimestampIso } from "@/lib/utils/payment-timestamp";
import type {
  ApAllocationInput,
  ApVendorOption,
  DepositAllocationInput,
  OutstandingApInvoice,
  SubmitAPPaymentResult,
  VendorPaymentContext,
} from "@/types/ap-payment";
import { AP_PAYABLE_DOC_TYPES } from "@/lib/constants/document";
import { getAvailableDepositsForContact } from "@/lib/actions/finance/available-deposits";
import {
  OUTSTANDING_ALLOCATION_EMBED,
  mapAllocationSources,
  resolveAllocatedAmount,
  sumAllocationSources,
  type NestedAllocationRow,
} from "@/lib/finance/invoice-allocation-summary";

const OPEN_PAYMENT_STATUSES = ["UNPAID", "PARTIAL", "Pending"] as const;
const MONEY_EPS = 0.02;
const DOCUMENT_ATTACHMENTS_BUCKET = "document_attachments";
const ALLOWED_SLIP_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);
const CASH_ACCOUNT_SENTINEL = "CASH";


/**
 * Raw service-role client — bypasses RLS.
 * Never falls back to anon / SSR cookie clients.
 */
async function mirrorPayDocumentHeader(
  supabaseAdmin: SupabaseClient,
  header: {
    id: string;
    docNo: string;
    docDate: string;
    contactId: string;
    subTotal: number;
    grandTotal: number;
    slipUrl: string | null;
    originalFileName: string | null;
  },
): Promise<{ id: string; error: string | null }> {
  const row = {
    id: header.id,
    doc_no: header.docNo,
    doc_type: "PAY" as const,
    doc_date: header.docDate,
    contact_id: header.contactId,
    sub_total: header.subTotal,
    discount_amount: 0,
    grand_total: header.grandTotal,
    payment_status: "PAID",
    attached_file_url: header.slipUrl,
    original_file_name: header.originalFileName,
  };
  const { error } = await supabaseAdmin
    .from("doc_headers")
    .upsert(row, { onConflict: "id" });
  if (!error) return { id: header.id, error: null };
  const duplicate =
    error.code === "23505" ||
    /doc_headers_contact_doc_no_date_key|duplicate key/i.test(error.message ?? "");
  if (!duplicate) return { id: header.id, error: error.message };
  const { data: existing, error: findError } = await supabaseAdmin
    .from("doc_headers")
    .select("id")
    .eq("contact_id", header.contactId)
    .eq("doc_no", header.docNo)
    .eq("doc_date", header.docDate)
    .eq("doc_type", "PAY")
    .maybeSingle();
  if (findError || !existing?.id) {
    return { id: header.id, error: error.message };
  }
  const { error: updateError } = await supabaseAdmin
    .from("doc_headers")
    .update({
      sub_total: header.subTotal,
      discount_amount: 0,
      grand_total: header.grandTotal,
      payment_status: "PAID",
      attached_file_url: header.slipUrl,
      original_file_name: header.originalFileName,
    })
    .eq("id", existing.id);
  return { id: String(existing.id), error: updateError?.message ?? null };
}

async function removeMirroredPayHeader(
  supabaseAdmin: SupabaseClient,
  documentId: string | null,
  headerId: string | null,
  docNo: string | null,
) {
  const ids = Array.from(new Set([documentId, headerId].filter((id): id is string => Boolean(id))));
  if (ids.length > 0) {
    await supabaseAdmin.from("doc_headers").delete().in("id", ids);
  }
  if (docNo) {
    await supabaseAdmin.from("doc_headers").delete().eq("doc_no", docNo).eq("doc_type", "PAY");
  }
}

function createSupabaseAdminClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing SUPABASE_SERVICE_ROLE_KEY (หรือ NEXT_PUBLIC_SUPABASE_URL) — ตั้งค่าใน .env.development แล้วรีสตาร์ท next dev",
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

type ContactJoin = {
  id?: string;
  company_name?: string | null;
  credit_days?: number | null;
};

type ApDocRow = {
  id: string;
  contact_id: string | null;
  doc_no: string | null;
  notes?: string | null;
  doc_date: string | null;
  due_date?: string | null;
  grand_total: number | string | null;
  total_amount?: number | string | null;
  paid_amount?: number | string | null;
  payment_status: string | null;
  doc_type: string | null;
  contacts?: ContactJoin | ContactJoin[] | null;
  allocations?: NestedAllocationRow[] | NestedAllocationRow | null;
};

type SummaryBucket = {
  name: string;
  outstanding_total: number;
  overdue_amount: number;
  invoice_count: number;
  oldest_invoice_date: string | null;
};

function unwrapContact(
  value: ContactJoin | ContactJoin[] | null | undefined,
): ContactJoin | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function toMoney(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function minDate(
  current: string | null,
  next: string,
): string | null {
  if (!next) return current;
  if (!current) return next;
  return next < current ? next : current;
}

/** Extract vendor invoice no from Goods Receipt notes pattern. */
function extractVendorReference(notes: string | null | undefined): string | null {
  const raw = notes?.trim() ?? "";
  if (!raw) return null;
  const match = raw.match(/อ้างอิงบิลซัพพลายเออร์:\s*(.+)$/m);
  const value = match?.[1]?.trim() ?? "";
  return value || null;
}

/**
 * Outstanding AP summary by vendor (Server-calculated overdue + oldest invoice).
 * Alias used by Outstanding Summary Table / Smart Combobox.
 */
export async function getOutstandingSummary(): Promise<ApVendorOption[]> {
  return getVendors();
}

/**
 * Vendors / technicians with outstanding AP > 0 (from `documents`).
 * Includes AP_TAX, AP_INV, and TB (Technician Bill).
 */
export async function getVendors(): Promise<ApVendorOption[]> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const today = todayIsoDate();

    const { data, error } = await supabaseAdmin
      .from("documents")
      .select(
        `
        contact_id,
        doc_type,
        doc_date,
        due_date,
        grand_total,
        total_amount,
        paid_amount,
        payment_status,
        contacts:contact_id (
          id,
          company_name,
          credit_days
        )
      `,
      )
      .in("doc_type", [...AP_PAYABLE_DOC_TYPES])
      .in("payment_status", [...OPEN_PAYMENT_STATUSES])
      .in("status", ["ISSUED", "COMPLETED"])
      .or("is_voided.is.null,is_voided.eq.false");

    if (error) {
      console.error("Error fetching AP outstanding summary:", error.message);
      return [];
    }

    const grouped = new Map<string, SummaryBucket>();

    for (const raw of (data ?? []) as ApDocRow[]) {
      const contact = unwrapContact(raw.contacts);
      const vendorId = raw.contact_id?.trim() || contact?.id || "";
      if (!vendorId) continue;

      const grand = toMoney(raw.grand_total ?? raw.total_amount);
      const purchaseCredit = String(raw.doc_type ?? "") === "AP_CN";
      const remaining = purchaseCredit
        ? roundMoney(-(Math.abs(grand) - Math.abs(toMoney(raw.paid_amount))))
        : roundMoney(grand - toMoney(raw.paid_amount));
      if (Math.abs(remaining) <= 0) continue;

      const docDate = raw.doc_date ? String(raw.doc_date) : "";
      const due = resolveDueDate(docDate, raw.due_date, contact?.credit_days);
      const overdue = isOverdue(due, today) ? remaining : 0;

      const existing = grouped.get(vendorId);
      if (!existing) {
        grouped.set(vendorId, {
          name: contact?.company_name?.trim() || "ไม่ระบุชื่อผู้จำหน่าย",
          outstanding_total: remaining,
          overdue_amount: overdue,
          invoice_count: 1,
          oldest_invoice_date: docDate || null,
        });
        continue;
      }

      existing.outstanding_total = roundMoney(
        existing.outstanding_total + remaining,
      );
      existing.overdue_amount = roundMoney(existing.overdue_amount + overdue);
      existing.invoice_count += 1;
      existing.oldest_invoice_date = minDate(
        existing.oldest_invoice_date,
        docDate,
      );
    }

    return Array.from(grouped.entries())
      .map(([id, row]) => ({
        id,
        name: row.name,
        outstanding_total: row.outstanding_total,
        invoice_count: row.invoice_count,
        overdue_amount: row.overdue_amount,
        oldest_invoice_date: row.oldest_invoice_date,
      }))
      .filter((row) => Math.abs(row.outstanding_total) > 0.02)
      .sort((a, b) => b.outstanding_total - a.outstanding_total);
  } catch (err) {
    console.error("Error fetching AP outstanding summary:", err);
    return [];
  }
}

/**
 * Outstanding AP invoices + available DEP_OUT for one vendor (`vendor_id` from URL).
 * Includes AP_TAX, AP_INV, and TB (Technician Bill) for PAY knock-off.
 * Internal `document_no` = documents.doc_no.
 * Vendor ref parsed from `notes` (documents has no reference_no column yet).
 * Sorted by document_date ASC for FIFO.
 */
export async function getOutstandingAP(
  vendorId: string,
): Promise<VendorPaymentContext> {
  const trimmed = vendorId?.trim() ?? "";
  if (!trimmed) {
    return { invoices: [], availableDeposits: [] };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("documents")
      .select(
        `
        id,
        contact_id,
        doc_no,
        notes,
        doc_date,
        grand_total,
        total_amount,
        paid_amount,
        payment_status,
        doc_type,
        ${OUTSTANDING_ALLOCATION_EMBED}
      `,
      )
      .eq("contact_id", trimmed)
      .in("doc_type", [...AP_PAYABLE_DOC_TYPES])
      .in("payment_status", [...OPEN_PAYMENT_STATUSES])
      .in("status", ["ISSUED", "COMPLETED"])
      .or("is_voided.is.null,is_voided.eq.false")
      .order("doc_date", { ascending: true });

    if (error) {
      console.error("Error fetching outstanding AP:", error.message);
      return { invoices: [], availableDeposits: [] };
    }

    const rows = (data ?? []) as ApDocRow[];
    const invoices = rows
      .map((doc) => {
        const face = roundMoney(Math.abs(toMoney(doc.grand_total ?? doc.total_amount)));
        const paidAmount = roundMoney(toMoney(doc.paid_amount));
        const allocationSources = mapAllocationSources(doc.allocations);
        const allocatedAmount = resolveAllocatedAmount(
          sumAllocationSources(allocationSources),
          paidAmount,
        );
        const purchaseCredit = String(doc.doc_type ?? "") === "AP_CN";
        const remaining = purchaseCredit
          ? roundMoney(-(face - allocatedAmount))
          : roundMoney(face - allocatedAmount);
        return {
          id: doc.id,
          contact_id: doc.contact_id?.trim() || trimmed,
          document_no: doc.doc_no?.trim() || "ไม่ระบุ",
          reference_no: extractVendorReference(doc.notes),
          document_date: doc.doc_date ? String(doc.doc_date) : "",
          grand_total: purchaseCredit ? roundMoney(-face) : face,
          paid_amount: paidAmount,
          allocated_amount: allocatedAmount,
          allocation_sources: allocationSources,
          remaining_balance: remaining,
          payment_status: String(doc.payment_status ?? "UNPAID"),
          doc_type: doc.doc_type ?? "",
        } satisfies OutstandingApInvoice;
      })
      .filter((inv) => Math.abs(inv.remaining_balance) > 0.02);

    const availableDeposits = await getAvailableDepositsForContact(
      trimmed,
      "DEP_OUT",
      supabaseAdmin,
    );

    return { invoices, availableDeposits };
  } catch (err) {
    console.error("Error fetching outstanding AP:", err);
    return { invoices: [], availableDeposits: [] };
  }
}

function parseAllocationsJson(
  raw: FormDataEntryValue | null,
): ApAllocationInput[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((row) => {
        const item = row as Record<string, unknown>;
        return {
          invoice_id: String(item.invoice_id ?? "").trim(),
          allocated_amount: roundMoney(Number(item.allocated_amount ?? 0)),
        };
      })
      .filter((row) => row.invoice_id.length > 0);
  } catch {
    return [];
  }
}

function parseDepositsJson(
  raw: FormDataEntryValue | null,
): DepositAllocationInput[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((row) => {
        const item = row as Record<string, unknown>;
        return {
          deposit_id: String(item.deposit_id ?? "").trim(),
          allocated_amount: roundMoney(Number(item.allocated_amount ?? 0)),
        };
      })
      .filter((row) => row.deposit_id.length > 0 && row.allocated_amount > 0);
  } catch {
    return [];
  }
}

async function uploadPaymentSlip(
  supabaseAdmin: SupabaseClient,
  file: File,
): Promise<{ url: string; path: string } | { error: string }> {
  const mimeType = (file.type || "").toLowerCase();
  if (mimeType && !ALLOWED_SLIP_MIME_TYPES.has(mimeType)) {
    return {
      error: `ประเภทไฟล์ไม่รองรับ (${mimeType || "unknown"}) — ใช้ JPG/PNG/WEBP/GIF/PDF`,
    };
  }

  const maxBytes = 10 * 1024 * 1024;
  if (file.size > maxBytes) {
    return { error: "ไฟล์สลิปใหญ่เกิน 10MB" };
  }

  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const source = Buffer.from(await file.arrayBuffer());
  const isPdf =
    mimeType === "application/pdf" ||
    (source.length > 4 && source.subarray(0, 4).toString("ascii") === "%PDF");
  const isJpeg =
    source.length > 3 && source[0] === 0xff && source[1] === 0xd8 && source[2] === 0xff;
  let body = source;
  let contentType = mimeType || "application/octet-stream";
  let ext = ".jpg";
  if (isPdf) {
    contentType = "application/pdf";
    ext = ".pdf";
  } else if (mimeType.startsWith("image/") || isJpeg) {
    if (!isJpeg) {
      return { error: "รูปสลิปต้องเป็นไฟล์ JPEG (.jpg) — เลือกไฟล์ใหม่อีกครั้ง" };
    }
    contentType = "image/jpeg";
    ext = ".jpg";
  }
  const objectPath = `ap-payment/${yyyy}/${mm}/${crypto.randomUUID()}${ext}`;

  const { error: uploadError } = await supabaseAdmin.storage
    .from(DOCUMENT_ATTACHMENTS_BUCKET)
    .upload(objectPath, body, {
      contentType,
      upsert: false,
    });

  if (uploadError) {
    return {
      error: uploadError.message ?? "อัปโหลดสลิปขึ้น Storage ไม่สำเร็จ",
    };
  }

  const { data: publicData } = supabaseAdmin.storage
    .from(DOCUMENT_ATTACHMENTS_BUCKET)
    .getPublicUrl(objectPath);

  const url = publicData?.publicUrl?.trim();
  if (!url) {
    return { error: "อัปโหลดสลิปสำเร็จ แต่สร้าง URL ไม่ได้" };
  }

  return { url, path: objectPath };
}

/**
 * Submit AP Payment (Knock-off):
 * A) generate PAY doc no
 * B) upload slip → Storage
 * C) insert PAY header on documents — doc_headers is mirrored by trg_mirror_documents_to_doc_headers
 * D) insert document_allocations
 * E) update AP invoice paid_amount / payment_status
 */
export async function submitAPPayment(
  formData: FormData,
): Promise<SubmitAPPaymentResult> {
  const supabaseAdmin = createSupabaseAdminClient();
  let payDocId: string | null = null;
  let payHeaderId: string | null = null;
  let payDocNoSaved: string | null = null;
  let slipStoragePath: string | null = null;

  try {
    const vendorId = String(formData.get("vendor_id") ?? "").trim();
    const paymentDateRaw = String(formData.get("payment_date") ?? "").trim();
    const paymentTimeRaw = String(formData.get("payment_time") ?? "").trim();
    const bankAccountRaw = String(formData.get("bank_account_id") ?? "").trim();
    const referenceNo =
      String(formData.get("reference_no") ?? "").trim() || null;
    const allocations = parseAllocationsJson(formData.get("allocations_json"));
    const depositAllocations = parseDepositsJson(
      formData.get("deposits_json"),
    );
    const slipFile = formData.get("slip_file");
    const slipDraftId = String(formData.get("slip_draft_id") ?? "").trim();

    const paymentDate = /^\d{4}-\d{2}-\d{2}$/.test(paymentDateRaw)
      ? paymentDateRaw
      : todayIsoDate();

    const activeAllocations = allocations.filter(
      (row) => row.allocated_amount > 0,
    );
    const creditAllocations = allocations.filter(
      (row) => row.allocated_amount < -MONEY_EPS,
    );
    const creditTotal = roundMoney(
      creditAllocations.reduce((sum, row) => sum + Math.abs(row.allocated_amount), 0),
    );
    const invoiceFace = roundMoney(
      activeAllocations.reduce((sum, row) => sum + row.allocated_amount, 0),
    );
    const totalInvoicePaid = roundMoney(Math.max(0, invoiceFace - creditTotal));
    const depositTotal = roundMoney(
      depositAllocations.reduce((sum, row) => sum + row.allocated_amount, 0),
    );
    // Net cash out = invoices − deposits (floored at 0)
    const totalPaid = roundMoney(Math.max(0, totalInvoicePaid - depositTotal));

    if (!vendorId) {
      return { success: false, error: "ไม่พบรหัสผู้จำหน่าย" };
    }
    if (activeAllocations.length === 0 || invoiceFace <= 0) {
      return {
        success: false,
        error: "ห้ามบันทึก — ผลรวมยอดตัดหนี้ (Allocations) ต้องมากกว่า 0",
      };
    }
    if (creditTotal > invoiceFace + MONEY_EPS) {
      return {
        success: false,
        error: `ยอดใบลดหนี้ (${creditTotal.toFixed(2)}) เกินยอดบิลที่ตัด (${invoiceFace.toFixed(2)})`,
      };
    }
    if (depositTotal > totalInvoicePaid + MONEY_EPS) {
      return {
        success: false,
        error: `ยอดมัดจำที่ใช้ (${depositTotal.toFixed(2)}) เกินยอดตัดหนี้หลังหักใบลดหนี้ (${totalInvoicePaid.toFixed(2)})`,
      };
    }
    if (!bankAccountRaw) {
      return {
        success: false,
        error: "กรุณาเลือกสมุดบัญชีธนาคาร หรือเงินสด",
      };
    }

    const isCash = bankAccountRaw === CASH_ACCOUNT_SENTINEL;
    let bankAccountId: string | null = null;

    if (!isCash) {
      bankAccountId = bankAccountRaw;
      const { data: bank, error: bankError } = await supabaseAdmin
        .from("mst_bank_accounts")
        .select("id, is_active")
        .eq("id", bankAccountId)
        .maybeSingle();

      if (bankError || !bank) {
        return { success: false, error: "ไม่พบสมุดบัญชีที่เลือก" };
      }
      if (bank.is_active === false) {
        return { success: false, error: "สมุดบัญชีนี้ถูกปิดการใช้งานแล้ว" };
      }
    }

    const invoiceIds = [
      ...activeAllocations.map((row) => row.invoice_id),
      ...creditAllocations.map((row) => row.invoice_id),
    ];
    const { data: invoices, error: invoicesError } = await supabaseAdmin
      .from("documents")
      .select(
        "id, contact_id, grand_total, total_amount, paid_amount, payment_status, doc_type, status, is_voided",
      )
      .in("id", invoiceIds);

    if (invoicesError) {
      return {
        success: false,
        error: invoicesError.message ?? "โหลดบิลต้นทางไม่สำเร็จ",
      };
    }

    const invoiceMap = new Map(
      (invoices ?? []).map((row) => [row.id as string, row]),
    );

    for (const alloc of activeAllocations) {
      const invoice = invoiceMap.get(alloc.invoice_id);
      if (!invoice) {
        return {
          success: false,
          error: `ไม่พบบิลต้นทาง ${alloc.invoice_id}`,
        };
      }
      if (invoice.contact_id !== vendorId) {
        return {
          success: false,
          error: "พบบิลที่ไม่ใช่ของผู้จำหน่ายรายนี้",
        };
      }
      if (invoice.is_voided === true) {
        return { success: false, error: "มีบิลที่ถูกยกเลิก ไม่สามารถตัดยอดได้" };
      }
      if (invoice.status !== "ISSUED" && invoice.status !== "COMPLETED") {
        return {
          success: false,
          error: "ตัดยอดได้เฉพาะบิลที่ออกแล้ว (ISSUED/COMPLETED)",
        };
      }
      if (
        !AP_PAYABLE_DOC_TYPES.includes(
          invoice.doc_type as (typeof AP_PAYABLE_DOC_TYPES)[number],
        )
      ) {
        return {
          success: false,
          error: `ประเภทเอกสารไม่รองรับการตัดหนี้: ${invoice.doc_type}`,
        };
      }

      const grandTotal = toMoney(invoice.grand_total ?? invoice.total_amount);
      const paidAmount = toMoney(invoice.paid_amount);
      const remaining = roundMoney(grandTotal - paidAmount);

      if (alloc.allocated_amount > remaining + MONEY_EPS) {
        return {
          success: false,
          error: `ยอดตัดหนี้เกินยอดค้างของบิล (เหลือ ${remaining.toFixed(2)})`,
        };
      }
    }

    for (const alloc of creditAllocations) {
      const invoice = invoiceMap.get(alloc.invoice_id);
      if (!invoice) {
        return { success: false, error: `ไม่พบใบลดหนี้ซื้อ ${alloc.invoice_id}` };
      }
      if (invoice.contact_id !== vendorId) {
        return { success: false, error: "พบใบลดหนี้ที่ไม่ใช่ของผู้จำหน่ายรายนี้" };
      }
      if (String(invoice.doc_type ?? "") !== "AP_CN") {
        return { success: false, error: "ยอดติดลบใช้ได้เฉพาะใบลดหนี้ซื้อ (AP_CN)" };
      }
      if (invoice.is_voided === true || (invoice.status !== "ISSUED" && invoice.status !== "COMPLETED")) {
        return { success: false, error: "ใบลดหนี้ซื้อที่เลือกใช้หักกลบไม่ได้" };
      }
      const open = roundMoney(
        Math.abs(toMoney(invoice.grand_total ?? invoice.total_amount)) - toMoney(invoice.paid_amount),
      );
      if (Math.abs(alloc.allocated_amount) > open + MONEY_EPS) {
        return {
          success: false,
          error: `ยอดหักใบลดหนี้เกินยอดคงเหลือ (เหลือ ${open.toFixed(2)})`,
        };
      }
    }

    // Validate DEP_OUT deposits
    if (depositAllocations.length > 0) {
      const depositIds = depositAllocations.map((row) => row.deposit_id);
      const { data: deposits, error: depositsError } = await supabaseAdmin
        .from("documents")
        .select(
          "id, contact_id, grand_total, deposit_deducted, doc_type, status, is_voided",
        )
        .in("id", depositIds);

      if (depositsError) {
        return {
          success: false,
          error: depositsError.message ?? "โหลดเอกสารมัดจำไม่สำเร็จ",
        };
      }

      const depositMap = new Map(
        (deposits ?? []).map((row) => [row.id as string, row]),
      );

      const { data: priorDepositAllocs } = await supabaseAdmin
        .from("document_allocations")
        .select("invoice_doc_id, allocated_amount")
        .in("invoice_doc_id", depositIds);

      const usedByDeposit = new Map<string, number>();
      for (const row of priorDepositAllocs ?? []) {
        const id = String(row.invoice_doc_id);
        usedByDeposit.set(
          id,
          roundMoney(
            (usedByDeposit.get(id) ?? 0) + toMoney(row.allocated_amount),
          ),
        );
      }

      for (const alloc of depositAllocations) {
        const deposit = depositMap.get(alloc.deposit_id);
        if (!deposit) {
          return {
            success: false,
            error: `ไม่พบเอกสารมัดจำ ${alloc.deposit_id}`,
          };
        }
        if (deposit.contact_id !== vendorId) {
          return {
            success: false,
            error: "พบมัดจำที่ไม่ใช่ของผู้จำหน่ายรายนี้",
          };
        }
        if (deposit.is_voided === true) {
          return { success: false, error: "มีมัดจำที่ถูกยกเลิก" };
        }
        if (deposit.doc_type !== "DEP_OUT") {
          return {
            success: false,
            error: `ประเภทมัดจำไม่ถูกต้อง: ${deposit.doc_type}`,
          };
        }
        const grand = toMoney(deposit.grand_total);
        const used = roundMoney(
          Math.max(
            usedByDeposit.get(alloc.deposit_id) ?? 0,
            toMoney(deposit.deposit_deducted),
          ),
        );
        const remaining = roundMoney(grand - used);
        if (alloc.allocated_amount > remaining + MONEY_EPS) {
          return {
            success: false,
            error: `ยอดมัดจำเกินคงเหลือ (เหลือ ${remaining.toFixed(2)})`,
          };
        }
      }
    }

    // Step A — PAY running number
    const numberResult = await generateDocumentNumber("PAY", paymentDate);
    if (!numberResult.data) {
      return {
        success: false,
        error: numberResult.error ?? "สร้างเลขที่เอกสาร PAY ไม่สำเร็จ",
      };
    }
    const payDocNo = numberResult.data;
    const nowIso = new Date().toISOString();
    const paymentTime = /^\d{2}:\d{2}$/.test(paymentTimeRaw) ? paymentTimeRaw : "00:00";
    const paymentDateIso = paymentTimestampIso(paymentDate, paymentTime);

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { success: false, error: owner.error };
    }

    // Step B — Slip upload (optional)
    let slipUrl: string | null = null;
    let slipOriginalName: string | null =
      slipFile instanceof File && slipFile.size > 0
        ? slipFile.name.slice(0, 255)
        : null;
    let draftSlipUrls: string[] = [];
    if (slipFile instanceof File && slipFile.size > 0) {
      const uploaded = await uploadPaymentSlip(supabaseAdmin, slipFile);
      if ("error" in uploaded) {
        return { success: false, error: uploaded.error };
      }
      slipUrl = uploaded.url;
      slipStoragePath = uploaded.path;
    } else if (slipDraftId) {
      const loadedDraft = await getLinePaymentSlipDraftByIdAction(slipDraftId);
      if (!loadedDraft.data) {
        return { success: false, error: loadedDraft.error || "ไม่พบร่างสลิป LINE OA" };
      }
      const draft = loadedDraft.data;
      const paths = draft.slip_storage_paths.length > 0 ? draft.slip_storage_paths : draft.slip_image_urls;
      draftSlipUrls = paths
        .map((path, index) => {
          if (path.startsWith("http")) return path;
          return (
            supabaseAdmin.storage.from("procurement_bills").getPublicUrl(path).data.publicUrl ||
            draft.slip_image_urls[index] ||
            path
          );
        })
        .filter(Boolean);
      slipUrl = draftSlipUrls[0] ?? null;
      slipOriginalName = `สลิปโอน-${draft.draft_no}.jpg`;
    }

    // Step C — PAY header on documents (ledger used by allocations FK)
    // grand_total = มูลค่าบิลที่ตัดยอด (ไม่หักมัดจำ)
    // cash fields = เงินจ่ายจริงหลังหักมัดจำ (totalPaid)
    const { data: payDoc, error: payDocError } = await supabaseAdmin
      .from("documents")
      .insert({
        doc_no: payDocNo,
        doc_type: "PAY",
        status: "COMPLETED",
        doc_date: paymentDate,
        contact_id: vendorId,
        sub_total: totalPaid,
        discount_amount: 0,
        tax_rate: 0,
        tax_amount: 0,
        wht_rate: 0,
        wht_amount: 0,
        grand_total: totalInvoicePaid,
        total_amount: totalPaid,
        net_before_vat: totalPaid,
        vat_amount: 0,
        vat_rate: 0,
        vat_type: "NONE",
        paid_amount: totalPaid,
        payment_status: "PAID",
        attachment_url: slipUrl,
        attached_file_url: slipUrl,
        original_file_name: slipOriginalName,
        notes: `AP Knock-off | invoices=${totalInvoicePaid} | deposit=${depositTotal} | cash=${totalPaid}${referenceNo ? ` | ref=${referenceNo}` : ""}`,
        created_by: owner.userId,
        updated_at: nowIso,
      })
      .select("id, doc_no")
      .single();

    if (payDocError || !payDoc) {
      if (slipStoragePath) {
        await supabaseAdmin.storage
          .from(DOCUMENT_ATTACHMENTS_BUCKET)
          .remove([slipStoragePath]);
      }
      return {
        success: false,
        error: payDocError?.message ?? "สร้างเอกสารจ่ายชำระ (PAY) ไม่สำเร็จ",
      };
    }

    payDocId = payDoc.id as string;
    payDocNoSaved = payDocNo;
    payHeaderId = payDocId;
    const mirror = await mirrorPayDocumentHeader(supabaseAdmin, {
      id: payDocId,
      docNo: payDocNo,
      docDate: paymentDate,
      contactId: vendorId,
      subTotal: totalPaid,
      grandTotal: totalInvoicePaid,
      slipUrl,
      originalFileName: slipOriginalName,
    });
    if (mirror.id) payHeaderId = mirror.id;
    if (mirror.error) {
      console.error("[submitAPPayment] doc_headers mirror", mirror.error);
    }

    const { error: txError } = await supabaseAdmin
      .from("payment_transactions")
      .insert({
        document_id: payDocId,
        payment_method: isCash ? "CASH" : "BANK_TRANSFER",
        bank_account_id: bankAccountId,
        amount: totalPaid,
        reference_no: referenceNo,
        payment_date: paymentDateIso,
        attachment_url: slipUrl,
        is_reconciled: false,
        is_voided: false,
      });

    if (txError) {
      await removeMirroredPayHeader(supabaseAdmin, payDocId, payHeaderId, payDocNo);
      await supabaseAdmin.from("documents").delete().eq("id", payDocId);
      if (slipStoragePath) {
        await supabaseAdmin.storage
          .from(DOCUMENT_ATTACHMENTS_BUCKET)
          .remove([slipStoragePath]);
      }
      return {
        success: false,
        error: txError.message ?? "บันทึก payment_transactions ไม่สำเร็จ",
      };
    }

    // Step D — allocations (PAY → AP invoices + DEP_OUT)
    const allocationRows = [
      ...activeAllocations.map((row) => ({
        receipt_doc_id: payDocId,
        invoice_doc_id: row.invoice_id,
        allocated_amount: row.allocated_amount,
        wht_amount: 0,
        adjustment_amount: 0,
        adjustment_reason: null as string | null,
      })),
      ...creditAllocations.map((row) => ({
        receipt_doc_id: payDocId,
        invoice_doc_id: row.invoice_id,
        allocated_amount: roundMoney(Math.abs(row.allocated_amount)),
        wht_amount: 0,
        adjustment_amount: 0,
        adjustment_reason: "AP_CN",
      })),
      ...depositAllocations.map((row) => ({
        receipt_doc_id: payDocId,
        invoice_doc_id: row.deposit_id,
        allocated_amount: row.allocated_amount,
        wht_amount: 0,
        adjustment_amount: 0,
        adjustment_reason: "DEPOSIT_APPLY",
      })),
    ];

    const { error: allocError } = await supabaseAdmin
      .from("document_allocations")
      .insert(allocationRows);

    if (allocError) {
      await supabaseAdmin
        .from("payment_transactions")
        .delete()
        .eq("document_id", payDocId);
      await removeMirroredPayHeader(supabaseAdmin, payDocId, payHeaderId, payDocNo);
      await supabaseAdmin.from("documents").delete().eq("id", payDocId);
      if (slipStoragePath) {
        await supabaseAdmin.storage
          .from(DOCUMENT_ATTACHMENTS_BUCKET)
          .remove([slipStoragePath]);
      }
      return {
        success: false,
        error: allocError.message ?? "บันทึก document_allocations ไม่สำเร็จ",
      };
    }

    const billingNoteId = String(formData.get("billing_note_id") ?? "").trim();
    const touchedInvoiceIds = [
      ...activeAllocations.map((row) => row.invoice_id),
      ...creditAllocations.map((row) => row.invoice_id),
    ];
    const settleRpc = supabaseAdmin as unknown as {
      rpc: (
        fn: "settle_ap_invoices_bulk_fast",
        args: {
          p_pay_doc_id: string;
          p_billing_note_id: string | null;
          p_allocations: { invoice_id: string; amount: number; wht_amount: number }[];
        },
      ) => Promise<{ error: { message?: string } | null }>;
    };
    const { error: bulkErr } = await settleRpc.rpc("settle_ap_invoices_bulk_fast", {
      p_pay_doc_id: payDocId,
      p_billing_note_id: billingNoteId || null,
      p_allocations: activeAllocations.map((row) => ({
        invoice_id: row.invoice_id,
        amount: row.allocated_amount,
        wht_amount: 0,
      })),
    });
    if (bulkErr) throw new Error(bulkErr.message ?? "ตัดชำระบิลต้นทางไม่สำเร็จ");

    for (const alloc of creditAllocations) {
      const invoice = invoiceMap.get(alloc.invoice_id);
      const face = roundMoney(Math.abs(toMoney(invoice?.grand_total ?? invoice?.total_amount)));
      const prevPaid = roundMoney(Math.abs(toMoney(invoice?.paid_amount)));
      const nextPaid = roundMoney(Math.min(face, prevPaid + Math.abs(alloc.allocated_amount)));
      const nextStatus = face - nextPaid <= MONEY_EPS ? "PAID" : "PARTIAL";
      const { error: creditError } = await supabaseAdmin
        .from("documents")
        .update({
          paid_amount: nextPaid,
          payment_status: nextStatus,
          updated_at: nowIso,
        })
        .eq("id", alloc.invoice_id);
      if (creditError) {
        return {
          success: false,
          error: `บันทึก PAY ${payDocNo} แล้ว แต่ปิดสิทธิ์ใบลดหนี้ไม่สำเร็จ: ${creditError.message}`,
          payment_doc_no: payDocNo,
        };
      }
      await supabaseAdmin
        .from("doc_headers")
        .update({ payment_status: nextStatus })
        .eq("id", alloc.invoice_id);
    }

    if (touchedInvoiceIds.length > 0 || billingNoteId) {
      const bnSync = await syncBillingNotesAfterInvoicePayment(
        supabaseAdmin,
        touchedInvoiceIds,
        billingNoteId || null,
      );
      if (bnSync.error) {
        return {
          success: false,
          error: `บันทึก PAY ${payDocNo} แล้ว แต่อัปเดตสถานะใบรับวางบิลไม่สำเร็จ: ${bnSync.error}`,
          payment_doc_no: payDocNo,
        };
      }
      for (const noteId of bnSync.noteIds) {
        revalidatePath(`/finance/billing-notes/${noteId}`);
      }
    }

    // Step F — update deposit_deducted on DEP_OUT
    for (const alloc of depositAllocations) {
      const { data: depositRow, error: depositLoadError } = await supabaseAdmin
        .from("documents")
        .select("id, deposit_deducted, grand_total, doc_no")
        .eq("id", alloc.deposit_id)
        .maybeSingle();

      if (depositLoadError || !depositRow) {
        return {
          success: false,
          error: `บันทึก PAY ${payDocNo} แล้ว แต่อัปเดตมัดจำไม่สำเร็จ`,
          payment_doc_no: payDocNo,
        };
      }

      const prevDeducted = toMoney(depositRow.deposit_deducted);
      const newDeducted = roundMoney(prevDeducted + alloc.allocated_amount);

      const { error: depositUpdateError } = await supabaseAdmin
        .from("documents")
        .update({
          deposit_deducted: newDeducted,
          updated_at: nowIso,
        })
        .eq("id", alloc.deposit_id);

      if (depositUpdateError) {
        return {
          success: false,
          error: `บันทึก PAY ${payDocNo} แล้ว แต่อัปเดตมัดจำไม่สำเร็จ: ${depositUpdateError.message}`,
          payment_doc_no: payDocNo,
        };
      }

      if (depositRow.doc_no) {
        await supabaseAdmin
          .from("doc_headers")
          .update({ deposit_deducted: newDeducted })
          .eq("doc_no", depositRow.doc_no)
          .eq("doc_type", "DEP_OUT");
      }
    }

    if (slipDraftId && payDocId) {
      const completed = await markLineSlipDraftCompletedAction({
        draftId: slipDraftId,
        documentId: payDocId,
        docNo: payDocNo,
      });
      if (completed.error) {
        console.error("[submitAPPayment] close slip draft", completed.error);
      }
      if (billingNoteId && draftSlipUrls.length > 0) {
        const attached = await saveDocumentProcurementBills({
          documentId: billingNoteId,
          docHeaderId: billingNoteId,
          bills: {
            attachment_urls: draftSlipUrls,
            attachments: draftSlipUrls.map((url, index) => ({
              name: `${slipOriginalName || "สลิปโอน"}${draftSlipUrls.length > 1 ? `-${index + 1}` : ""}`,
              path: url,
              url,
              type: "image/jpeg",
              size: 0,
              uploaded_at: new Date().toISOString(),
            })),
          },
          append: true,
        });
        if (!attached.success) {
          console.error("[submitAPPayment] attach slip to billing note", attached.error);
        }
        const header = await supabaseAdmin
          .from("doc_headers")
          .select("attached_file_url, attachment_urls")
          .eq("id", billingNoteId)
          .maybeSingle();
        const priorUrls = Array.isArray(header.data?.attachment_urls)
          ? header.data.attachment_urls.map((item) => String(item ?? "").trim()).filter(Boolean)
          : [];
        const mergedUrls = [...priorUrls, ...draftSlipUrls].filter(
          (url, index, all) => url && all.indexOf(url) === index,
        );
        await supabaseAdmin
          .from("doc_headers")
          .update({
            attached_file_url: header.data?.attached_file_url || draftSlipUrls[0],
            attachment_urls: mergedUrls,
          })
          .eq("id", billingNoteId);
      }
    }

    revalidatePath("/finance/ap-payment");
    revalidatePath("/finance/ap-ar");
    revalidatePath("/finance/deposits");
    revalidatePath("/finance/billing-notes");
    if (billingNoteId) {
      revalidatePath(`/finance/billing-notes/${billingNoteId}`);
    }
    revalidatePath("/purchases");

    return {
      success: true,
      error: null,
      payment_doc_no: payDocNo,
      slip_url: slipUrl,
    };
  } catch (err) {
    if (payDocId) {
      await supabaseAdmin
        .from("document_allocations")
        .delete()
        .eq("receipt_doc_id", payDocId);
      await supabaseAdmin
        .from("payment_transactions")
        .delete()
        .eq("document_id", payDocId);
      await supabaseAdmin.from("documents").delete().eq("id", payDocId);
    }
    if (payDocId || payHeaderId || payDocNoSaved) {
      await removeMirroredPayHeader(supabaseAdmin, payDocId, payHeaderId, payDocNoSaved);
    }
    if (slipStoragePath) {
      await supabaseAdmin.storage
        .from(DOCUMENT_ATTACHMENTS_BUCKET)
        .remove([slipStoragePath]);
    }
    const message =
      err instanceof Error ? err.message : "บันทึกการจ่ายชำระหนี้ไม่สำเร็จ";
    return { success: false, error: message };
  }
}

function replacementTimestamp(raw: string | undefined): string | null {
  const value = raw?.trim() ?? "";
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return paymentTimestampIso(value, "00:00");
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return value;
}

function isMissingReplaceSlipRpc(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function|schema cache/i.test(message)
  );
}

async function applyReplacementSlip(
  supabaseAdmin: SupabaseClient,
  voucherDocId: string,
  newSlipUrl: string,
  paymentDate: string | null,
  referenceNo: string | null,
): Promise<string | null> {
  const { data: voucher, error: voucherError } = await supabaseAdmin
    .from("documents")
    .select("id, doc_no, doc_type")
    .eq("id", voucherDocId)
    .maybeSingle();
  if (voucherError) return voucherError.message;
  const docType = String(voucher?.doc_type ?? "");
  if (!voucher || (docType !== "PAY" && docType !== "REC")) {
    return "ไม่พบใบสำคัญจ่ายหรือใบรับเงินที่จะเปลี่ยนสลิป";
  }

  const txPatch: {
    attachment_url: string;
    updated_at: string;
    payment_date?: string;
    reference_no?: string;
  } = {
    attachment_url: newSlipUrl,
    updated_at: new Date().toISOString(),
  };
  if (paymentDate) txPatch.payment_date = paymentDate;
  if (referenceNo) txPatch.reference_no = referenceNo;

  const { error: txError } = await supabaseAdmin
    .from("payment_transactions")
    .update(txPatch)
    .eq("document_id", voucherDocId)
    .or("is_voided.is.null,is_voided.eq.false");
  if (txError) return txError.message;

  const { error: docError } = await supabaseAdmin
    .from("documents")
    .update({
      attachment_url: newSlipUrl,
      attached_file_url: newSlipUrl,
      original_receipt_url: newSlipUrl,
      updated_at: new Date().toISOString(),
    })
    .eq("id", voucherDocId);
  if (docError) return docError.message;

  const headerPatch = {
    attached_file_url: newSlipUrl,
    original_receipt_url: newSlipUrl,
  };
  const { error: headerError } = await supabaseAdmin
    .from("doc_headers")
    .update(headerPatch)
    .eq("id", voucherDocId);
  if (headerError) return headerError.message;
  if (voucher.doc_no) {
    const { error: mirroredError } = await supabaseAdmin
      .from("doc_headers")
      .update(headerPatch)
      .eq("doc_no", voucher.doc_no)
      .eq("doc_type", docType);
    if (mirroredError) return mirroredError.message;
  }
  return null;
}

export async function uploadReplacementPaymentSlipAction(
  formData: FormData,
): Promise<{ success: boolean; url: string | null; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { success: false, url: null, error: owner.error };
  const file = formData.get("slip_file");
  if (!(file instanceof File) || file.size <= 0) {
    return { success: false, url: null, error: "กรุณาเลือกไฟล์สลิปใหม่" };
  }
  const supabaseAdmin = createSupabaseAdminClient();
  const uploaded = await uploadPaymentSlip(supabaseAdmin, file);
  if ("error" in uploaded) return { success: false, url: null, error: uploaded.error };
  return { success: true, url: uploaded.url, error: null };
}

/**
 * Replace the slip on an existing PAY/REC voucher.
 * Calls `replace_payment_slip_transaction`. If that RPC is not installed yet,
 * the same columns are updated here so the voucher is not deleted or re-posted.
 */
export async function replacePaymentSlipAction(payload: {
  voucherDocId: string;
  newSlipUrl: string;
  paymentDate?: string;
  referenceNo?: string;
}): Promise<{ success: boolean; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { success: false, error: owner.error };

  const voucherDocId = payload.voucherDocId.trim();
  const newSlipUrl = payload.newSlipUrl.trim();
  const referenceNo = payload.referenceNo?.trim() || null;
  const paymentDate = replacementTimestamp(payload.paymentDate);
  if (!voucherDocId) return { success: false, error: "ไม่พบใบสำคัญจ่าย" };
  if (!newSlipUrl.startsWith("https://")) {
    return { success: false, error: "ลิงก์สลิปใหม่ไม่ถูกต้อง" };
  }

  const supabaseAdmin = createSupabaseAdminClient();
  const settleRpc = supabaseAdmin as unknown as {
    rpc: (
      fn: "replace_payment_slip_transaction",
      args: {
        p_voucher_doc_id: string;
        p_new_slip_url: string;
        p_payment_date: string | null;
        p_reference_no: string | null;
      },
    ) => Promise<{ error: { code?: string; message?: string } | null }>;
  };
  const { error: rpcError } = await settleRpc.rpc("replace_payment_slip_transaction", {
    p_voucher_doc_id: voucherDocId,
    p_new_slip_url: newSlipUrl,
    p_payment_date: paymentDate,
    p_reference_no: referenceNo,
  });
  if (rpcError && !isMissingReplaceSlipRpc(rpcError)) {
    return { success: false, error: rpcError.message ?? "เปลี่ยนสลิปไม่สำเร็จ" };
  }
  if (rpcError) {
    const applied = await applyReplacementSlip(
      supabaseAdmin,
      voucherDocId,
      newSlipUrl,
      paymentDate,
      referenceNo,
    );
    if (applied) return { success: false, error: applied };
  }

  revalidatePath("/finance/ap-payment");
  revalidatePath("/finance/billing-notes", "layout");
  revalidatePath("/finance/tax-reports");
  revalidatePath("/reports");
  return { success: true, error: null };
}
