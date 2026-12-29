/**
 * After AR/AP knock-off: sync related Billing Note (BN) / Bill Receipt (BR)
 * payment_status on `doc_headers` based on linked invoice outstanding.
 *
 * Note: `documents.status` is ENUM document_status — never write PARTIAL there.
 * Use payment_status for PAID/PARTIAL and status=COMPLETED when fully paid.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { roundMoney } from "@/lib/utils/payment-fifo";

const MONEY_EPS = 0.02;

export type SyncBillingNotesResult = {
  updated: number;
  noteIds: string[];
  error: string | null;
};

function toMoney(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Given primary-ledger invoice document IDs that were just paid (partial/full),
 * find parent BN/BR rows and set payment_status to COMPLETED or PARTIAL.
 */
export async function syncBillingNotesAfterInvoicePayment(
  supabase: SupabaseClient,
  invoiceDocumentIds: string[],
  billingNoteId?: string | null,
): Promise<SyncBillingNotesResult> {
  try {
    const explicitNoteId = billingNoteId?.trim() ?? "";
    const ids = Array.from(
      new Set(invoiceDocumentIds.map((id) => id?.trim()).filter(Boolean)),
    );
    if (ids.length === 0 && !explicitNoteId) return { updated: 0, noteIds: [], error: null };

    const billingNoteIds: string[] = [];
    if (ids.length > 0) {
      const { data: invoices, error: invoiceError } = await supabase
        .from("documents")
        .select("id, doc_no, doc_type, contact_id")
        .in("id", ids);

      if (invoiceError) {
        return { updated: 0, noteIds: [], error: invoiceError.message };
      }

      const docNos = Array.from(
        new Set(
          (invoices ?? [])
            .map((row) => String(row.doc_no ?? "").trim())
            .filter(Boolean),
        ),
      );

      if (docNos.length > 0) {
        const { data: headers, error: headerError } = await supabase
          .from("doc_headers")
          .select("id, doc_no, doc_type, contact_id")
          .in("doc_no", docNos);

        if (headerError) {
          return { updated: 0, noteIds: [], error: headerError.message };
        }

        const headerIds = (headers ?? [])
          .filter((h) => {
            const t = String(h.doc_type ?? "");
            return t === "INV_DO" || t === "TAX_INV" || t === "CN" || t === "AP_INV" || t === "AP_TAX" || t === "AP_CN" || t === "TB";
          })
          .map((h) => String(h.id));
        const documentIds = (invoices ?? []).map((row) => String(row.id));
        const lookupIds = Array.from(new Set([...documentIds, ...headerIds].filter(Boolean)));

        if (lookupIds.length > 0) {
          const { data: items, error: itemsError } = await supabase
            .from("billing_note_items")
            .select("billing_note_id, invoice_id")
            .in("invoice_id", lookupIds);

          if (itemsError) {
            return { updated: 0, noteIds: [], error: itemsError.message };
          }

          for (const row of items ?? []) {
            const noteId = String(row.billing_note_id ?? "");
            if (noteId) billingNoteIds.push(noteId);
          }
        }
      }
    }
    if (explicitNoteId) billingNoteIds.push(explicitNoteId);
    const uniqueNoteIds = Array.from(new Set(billingNoteIds));
    if (uniqueNoteIds.length === 0) return { updated: 0, noteIds: [], error: null };

    let updated = 0;
    const nowIso = new Date().toISOString();

    for (const noteId of uniqueNoteIds) {
      const { data: noteItems, error: noteItemsError } = await supabase
        .from("billing_note_items")
        .select("invoice_id")
        .eq("billing_note_id", noteId);

      if (noteItemsError) {
        return { updated, noteIds: uniqueNoteIds, error: noteItemsError.message };
      }

      const itemInvoiceIds = Array.from(
        new Set(
          (noteItems ?? [])
            .map((row) => String(row.invoice_id ?? "").trim())
            .filter(Boolean),
        ),
      );
      const [headerLookup, documentLookup] = await Promise.all([
        itemInvoiceIds.length === 0
          ? Promise.resolve({ data: [], error: null })
          : supabase
              .from("doc_headers")
              .select("id, doc_no, doc_type, contact_id")
              .in("id", itemInvoiceIds),
        itemInvoiceIds.length === 0
          ? Promise.resolve({ data: [], error: null })
          : supabase
              .from("documents")
              .select("id, doc_no, doc_type, contact_id")
              .in("id", itemInvoiceIds),
      ]);
      if (headerLookup.error) {
        return { updated, noteIds: uniqueNoteIds, error: headerLookup.error.message };
      }
      if (documentLookup.error) {
        return { updated, noteIds: uniqueNoteIds, error: documentLookup.error.message };
      }

      type LooseDoc = {
        id?: string;
        doc_no?: string | null;
        doc_type?: string | null;
        contact_id?: string | null;
      };
      const byId = new Map<string, LooseDoc>();
      for (const row of (headerLookup.data ?? []) as LooseDoc[]) {
        if (row.id) byId.set(String(row.id), row);
      }
      for (const row of (documentLookup.data ?? []) as LooseDoc[]) {
        if (row.id) byId.set(String(row.id), row);
      }

      const linked: { doc_no: string; doc_type: string; contact_id: string }[] = [];
      for (const invoiceId of itemInvoiceIds) {
        const inv = byId.get(invoiceId);
        const docNo = inv?.doc_no?.trim();
        const docType = inv?.doc_type?.trim();
        if (!docNo || !docType) continue;
        linked.push({
          doc_no: docNo,
          doc_type: docType,
          contact_id: String(inv?.contact_id ?? ""),
        });
      }

      if (linked.length === 0) continue;

      const linkedNos = Array.from(new Set(linked.map((l) => l.doc_no)));
      const { data: ledgerRows, error: ledgerError } = await supabase
        .from("documents")
        .select("doc_no, doc_type, grand_total, paid_amount, contact_id")
        .in("doc_no", linkedNos);

      if (ledgerError) {
        return { updated, noteIds: uniqueNoteIds, error: ledgerError.message };
      }

      let allFullyPaid = linked.length > 0;
      let anyPaid = false;

      for (const link of linked) {
        const ledger = (ledgerRows ?? []).find(
          (row) =>
            String(row.doc_no) === link.doc_no &&
            String(row.doc_type) === link.doc_type,
        );
        const grand = roundMoney(Math.abs(toMoney(ledger?.grand_total)));
        const paid = roundMoney(Math.abs(toMoney(ledger?.paid_amount)));
        const outstanding = roundMoney(Math.max(0, grand - paid));
        if (paid > MONEY_EPS) anyPaid = true;
        if (outstanding > MONEY_EPS) allFullyPaid = false;
      }

      const nextStatus = allFullyPaid ? "PAID" : anyPaid ? "PARTIAL" : "PENDING";

      const { data: noteHeader, error: updateError } = await supabase
        .from("doc_headers")
        .update({ payment_status: nextStatus })
        .eq("id", noteId)
        .in("doc_type", ["BN", "BR"])
        .select("doc_no, doc_type")
        .maybeSingle();

      if (updateError) {
        return { updated, noteIds: uniqueNoteIds, error: updateError.message };
      }
      const noteNo = String(noteHeader?.doc_no ?? "").trim();
      const noteType = String(noteHeader?.doc_type ?? "").trim();
      if (noteNo && (noteType === "BN" || noteType === "BR")) {
        const ledgerStatus = nextStatus === "PENDING" ? "UNPAID" : nextStatus;
        await supabase
          .from("documents")
          .update({ payment_status: ledgerStatus })
          .eq("doc_no", noteNo)
          .eq("doc_type", noteType);
      }
      updated += 1;
      void nowIso;
    }

    return { updated, noteIds: uniqueNoteIds, error: null };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "อัปเดตสถานะใบวางบิลหลังตัดชำระไม่สำเร็จ";
    return { updated: 0, noteIds: [], error: message };
  }
}
