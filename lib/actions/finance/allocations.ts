"use server";

/**
 * Phase 5 — Document allocations for PAY / REC detail views.
 * Zero Client-Side Fetching: Service Role only.
 *
 * Schema: document_allocations.receipt_doc_id = PAY/REC (source)
 *         document_allocations.invoice_doc_id = AP/AR invoice (target)
 */

import { revalidatePath } from "next/cache";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { parseExpenseKnockoffReason } from "@/lib/utils/expense-knockoff";
import { roundMoney } from "@/lib/utils/payment-fifo";
import type {
  DepositAllocationHistoryRow,
  DocumentAllocationRow,
  GetDepositAllocationHistoryResult,
  GetDocumentAllocationsResult,
  UpdateReceiptStatusResult,
} from "@/types/document-allocation";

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

type InvoiceJoin = {
  id?: string;
  doc_no?: string | null;
  notes?: string | null;
  contact_id?: string | null;
  doc_date?: string | null;
  doc_type?: string | null;
  wht_amount?: number | string | null;
  grand_total?: number | string | null;
  sub_total?: number | string | null;
  reference_no?: string | null;
  handwritten_doc_ref?: string | null;
};

const AR_SALES_ALLOCATION_DOC_TYPES = new Set([
  "SO",
  "QT",
  "INV_DO",
  "TAX_INV",
  "CS_TAX",
  "ABB",
  "CN",
  "DEP_IN",
  "AR_REFUND",
  "AR_WRITEOFF",
]);

type AllocationQueryRow = {
  id: string;
  allocated_amount: number | string | null;
  wht_amount: number | string | null;
  invoice_doc_id: string;
  original_receipt_received?: boolean | null;
  adjustment_reason?: string | null;
  /** OPEX knock-off target — null for classic AP/AR allocations */
  expense_id: string | null;
  invoice: InvoiceJoin | InvoiceJoin[] | null;
};

/**
 * Normalize Supabase select results so fallback queries (without expense_id)
 * stay assignable to AllocationQueryRow without Vercel type errors.
 */
function asAllocationQueryRows(
  rows: unknown[] | null | undefined,
): AllocationQueryRow[] {
  return ((rows ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id ?? ""),
    allocated_amount: (row.allocated_amount as number | string | null) ?? null,
    wht_amount: (row.wht_amount as number | string | null) ?? null,
    invoice_doc_id: String(row.invoice_doc_id ?? ""),
    original_receipt_received:
      (row.original_receipt_received as boolean | null | undefined) ?? null,
    adjustment_reason:
      (row.adjustment_reason as string | null | undefined) ?? null,
    expense_id:
      row.expense_id == null || row.expense_id === ""
        ? null
        : String(row.expense_id),
    invoice: (row.invoice as InvoiceJoin | InvoiceJoin[] | null) ?? null,
  }));
}

type ExpenseJoin = {
  id?: string;
  document_no?: string | null;
  vendor_doc_no?: string | null;
  wht_amount?: number | string | null;
  net_payable?: number | string | null;
  grand_total?: number | string | null;
};

function unwrapExpense(
  value: ExpenseJoin | ExpenseJoin[] | null | undefined,
): ExpenseJoin | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function resolveProportionalWht(
  sourceWht: number,
  sourcePayable: number,
  allocatedAmount: number,
): number {
  const wht = roundMoney(sourceWht);
  if (wht <= 0) return 0;
  const payable = roundMoney(sourcePayable);
  const allocated = roundMoney(allocatedAmount);
  if (payable <= 0 || allocated <= 0) return 0;
  if (allocated >= payable - 0.02) return wht;
  return roundMoney((wht * allocated) / payable);
}

function resolveAllocationWhtAmount(input: {
  allocationWht: number;
  sourceWht: number;
  sourcePayable: number;
  allocatedAmount: number;
}): number {
  const stored = roundMoney(input.allocationWht);
  if (stored > 0) return stored;
  return resolveProportionalWht(
    input.sourceWht,
    input.sourcePayable,
    input.allocatedAmount,
  );
}

function mapExpenseAllocationRow(input: {
  id: string;
  expenseId: string;
  documentNo: string;
  vendorDocNo: string | null;
  allocatedAmount: number;
  whtAmount?: number;
  originalReceiptReceived?: boolean;
}): DocumentAllocationRow {
  return {
    id: input.id,
    invoice_doc_id: input.expenseId,
    target_doc_no: input.documentNo || "ไม่ระบุ",
    target_doc_type: "EXPENSE",
    reference_no: input.vendorDocNo,
    allocated_amount: roundMoney(input.allocatedAmount),
    wht_amount: roundMoney(input.whtAmount ?? 0),
    original_receipt_received: input.originalReceiptReceived === true,
    expense_id: input.expenseId,
  };
}

async function loadExpensesByIds(
  supabaseAdmin: SupabaseClient,
  ids: string[],
): Promise<
  Map<
    string,
    {
      document_no: string;
      vendor_doc_no: string | null;
      wht_amount: number;
      net_payable: number;
      grand_total: number;
    }
  >
> {
  const unique = [...new Set(ids.filter(Boolean))];
  const map = new Map<
    string,
    {
      document_no: string;
      vendor_doc_no: string | null;
      wht_amount: number;
      net_payable: number;
      grand_total: number;
    }
  >();
  if (unique.length === 0) return map;

  const { data, error } = await supabaseAdmin
    .from("expenses")
    .select(
      "id, document_no, vendor_doc_no, wht_amount, net_payable, grand_total",
    )
    .in("id", unique);

  if (error) {
    console.error("[loadExpensesByIds]", error.message);
    return map;
  }

  for (const row of data ?? []) {
    map.set(String(row.id), {
      document_no: String(row.document_no ?? "").trim(),
      vendor_doc_no:
        row.vendor_doc_no == null
          ? null
          : String(row.vendor_doc_no).trim() || null,
      wht_amount: toMoney(row.wht_amount),
      net_payable: toMoney(row.net_payable),
      grand_total: toMoney(row.grand_total),
    });
  }
  return map;
}

/**
 * Knock-off rows for a PAY that settled expense installments.
 * Sources (admin / bypass RLS on expenses):
 * 1) payment_allocations.document_id
 * 2) expense_installments via payment_transactions.document_id
 */
async function loadExpenseAllocationsForPayDocument(
  supabaseAdmin: SupabaseClient,
  payDocumentId: string,
): Promise<DocumentAllocationRow[]> {
  const rows: DocumentAllocationRow[] = [];
  const seenExpenseKeys = new Set<string>();

  const { data: payAllocs, error: payAllocError } = await supabaseAdmin
    .from("payment_allocations")
    .select("id, allocated_amount, expense_id, payment_transaction_id")
    .eq("document_id", payDocumentId);

  if (payAllocError && !/document_id|expense_id/i.test(payAllocError.message)) {
    console.error(
      "[loadExpenseAllocationsForPayDocument][payment_allocations]",
      payAllocError.message,
    );
  }

  const payAllocExpenseIds = (payAllocs ?? [])
    .map((row) => String(row.expense_id ?? "").trim())
    .filter(Boolean);
  const expensesFromAlloc = await loadExpensesByIds(
    supabaseAdmin,
    payAllocExpenseIds,
  );

  for (const row of payAllocs ?? []) {
    const expenseId = String(row.expense_id ?? "").trim();
    if (!expenseId) continue;
    const expense = expensesFromAlloc.get(expenseId);
    if (!expense) continue;
    const allocatedAmount = toMoney(row.allocated_amount);
    const key = `${expenseId}:${roundMoney(allocatedAmount)}`;
    seenExpenseKeys.add(key);
    rows.push(
      mapExpenseAllocationRow({
        id: String(row.id),
        expenseId,
        documentNo: expense.document_no,
        vendorDocNo: expense.vendor_doc_no,
        allocatedAmount,
        whtAmount: resolveProportionalWht(
          expense.wht_amount,
          expense.net_payable || expense.grand_total,
          allocatedAmount,
        ),
      }),
    );
  }

  const { data: txs, error: txError } = await supabaseAdmin
    .from("payment_transactions")
    .select("id, amount")
    .eq("document_id", payDocumentId)
    .or("is_voided.eq.false,is_voided.is.null");

  if (txError) {
    console.error(
      "[loadExpenseAllocationsForPayDocument][tx]",
      txError.message,
    );
    return rows;
  }

  const txIds = (txs ?? []).map((row) => String(row.id)).filter(Boolean);
  if (txIds.length === 0) return rows;

  const { data: installments, error: instError } = await supabaseAdmin
    .from("expense_installments")
    .select(
      "id, payment_transaction_id, total_installment, expense_id, expenses!expense_id ( id, document_no, vendor_doc_no, wht_amount, net_payable, grand_total )",
    )
    .in("payment_transaction_id", txIds);

  if (instError) {
    console.error(
      "[loadExpenseAllocationsForPayDocument][installments]",
      instError.message,
    );
    return rows;
  }

  for (const row of installments ?? []) {
    const expense = unwrapExpense(
      row.expenses as ExpenseJoin | ExpenseJoin[] | null,
    );
    const expenseId = String(expense?.id ?? row.expense_id ?? "").trim();
    if (!expenseId) continue;
    const amount = toMoney(
      row.total_installment ??
        (txs ?? []).find((tx) => String(tx.id) === String(row.payment_transaction_id))
          ?.amount,
    );
    const key = `${expenseId}:${roundMoney(amount)}`;
    if (seenExpenseKeys.has(key)) continue;
    seenExpenseKeys.add(key);

    const expenseFromJoin = expensesFromAlloc.get(expenseId);
    const expenseWht = toMoney(
      expenseFromJoin?.wht_amount ?? (expense as ExpenseJoin).wht_amount,
    );
    const expensePayable = toMoney(
      expenseFromJoin?.net_payable ??
        expenseFromJoin?.grand_total ??
        (expense as ExpenseJoin).net_payable ??
        (expense as ExpenseJoin).grand_total,
    );

    rows.push(
      mapExpenseAllocationRow({
        id: String(row.id),
        expenseId,
        documentNo: String(expense?.document_no ?? "").trim(),
        vendorDocNo:
          expense?.vendor_doc_no == null
            ? null
            : String(expense.vendor_doc_no).trim() || null,
        allocatedAmount: amount,
        whtAmount: resolveProportionalWht(
          expenseWht,
          expensePayable,
          amount,
        ),
      }),
    );
  }

  return rows;
}

function unwrapInvoice(
  value: InvoiceJoin | InvoiceJoin[] | null,
): InvoiceJoin | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function toMoney(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function extractVendorReference(notes: string | null | undefined): string | null {
  const raw = notes?.trim() ?? "";
  if (!raw) return null;
  const match = raw.match(/อ้างอิงบิลซัพพลายเออร์:\s*(.+)$/m);
  const value = match?.[1]?.trim() ?? "";
  return value || null;
}

/**
 * Allocations where `receipt_doc_id` = PAY/REC document id.
 */
export async function getDocumentAllocationsByReceiptId(
  receiptDocId: string,
): Promise<GetDocumentAllocationsResult> {
  const trimmed = receiptDocId?.trim() ?? "";
  if (!trimmed) return { data: [], error: null };

  try {
    const supabase = createSupabaseServerClient();
    const supabaseAdmin = createSupabaseAdminClient();
    const selectWithExpense = `
        id,
        allocated_amount,
        wht_amount,
        invoice_doc_id,
        original_receipt_received,
        adjustment_reason,
        expense_id,
        invoice:invoice_doc_id (
          id,
          doc_no,
          doc_type,
          notes,
          contact_id,
          doc_date,
          wht_amount,
          grand_total,
          sub_total,
          reference_no,
          handwritten_doc_ref
        )
      `;
    const selectWithStatus = `
        id,
        allocated_amount,
        wht_amount,
        invoice_doc_id,
        original_receipt_received,
        adjustment_reason,
        invoice:invoice_doc_id (
          id,
          doc_no,
          doc_type,
          notes,
          contact_id,
          doc_date,
          wht_amount,
          grand_total,
          sub_total,
          reference_no,
          handwritten_doc_ref
        )
      `;
    const selectLegacy = `
        id,
        allocated_amount,
        wht_amount,
        invoice_doc_id,
        original_receipt_received,
        invoice:invoice_doc_id (
          id,
          doc_no,
          doc_type,
          notes,
          contact_id,
          doc_date,
          wht_amount,
          grand_total,
          sub_total
        )
      `;

    let data: AllocationQueryRow[] = [];
    let error: { message?: string } | null = null;

    {
      const primary = await supabase
        .from("document_allocations")
        .select(selectWithExpense)
        .eq("receipt_doc_id", trimmed)
        .order("created_at", { ascending: true });
      data = asAllocationQueryRows(primary.data as unknown[] | null);
      error = primary.error;
    }

    if (error && /expense_id/i.test(error.message ?? "")) {
      const withoutExpenseCol = await supabase
        .from("document_allocations")
        .select(selectWithStatus)
        .eq("receipt_doc_id", trimmed)
        .order("created_at", { ascending: true });
      data = asAllocationQueryRows(
        withoutExpenseCol.data as unknown[] | null,
      );
      error = withoutExpenseCol.error;
    }

    if (error && /handwritten_doc_ref|reference_no/i.test(error.message ?? "")) {
      const withoutExternalRefs = await supabase
        .from("document_allocations")
        .select(selectLegacy)
        .eq("receipt_doc_id", trimmed)
        .order("created_at", { ascending: true });
      data = asAllocationQueryRows(
        withoutExternalRefs.data as unknown[] | null,
      );
      error = withoutExternalRefs.error;
    }

    // Fallback before migration `original_receipt_received` is applied
    if (
      error &&
      /original_receipt_received/i.test(error.message ?? "")
    ) {
      const legacy = await supabase
        .from("document_allocations")
        .select(selectLegacy)
        .eq("receipt_doc_id", trimmed)
        .order("created_at", { ascending: true });
      data = asAllocationQueryRows(legacy.data as unknown[] | null);
      error = legacy.error;
    }

    if (error) {
      return { data: [], error: error.message ?? "โหลดรายการตัดยอดไม่สำเร็จ" };
    }

    const rows = data;
    const contactIds = [
      ...new Set(
        rows
          .map((row) => unwrapInvoice(row.invoice)?.contact_id?.trim() || "")
          .filter(Boolean),
      ),
    ];

    const headerRefsByContact = new Map<string, Set<string>>();
    if (contactIds.length > 0) {
      const { data: headers } = await supabase
        .from("doc_headers")
        .select("contact_id, doc_no")
        .in("contact_id", contactIds)
        .neq("doc_type", "PAY");

      for (const header of headers ?? []) {
        const contactId = String(header.contact_id ?? "").trim();
        const docNo = String(header.doc_no ?? "").trim();
        if (!contactId || !docNo) continue;
        const set = headerRefsByContact.get(contactId) ?? new Set<string>();
        set.add(docNo);
        headerRefsByContact.set(contactId, set);
      }
    }

    const knockoffExpenseIds = [
      ...new Set(
        rows
          .map((row) => {
            const fromCol = String(row.expense_id ?? "").trim();
            if (fromCol) return fromCol;
            return parseExpenseKnockoffReason(row.adjustment_reason)?.expense_id ?? "";
          })
          .filter(Boolean),
      ),
    ];
    const expensesById = await loadExpensesByIds(
      supabaseAdmin,
      knockoffExpenseIds,
    );

    const mapped: DocumentAllocationRow[] = [];
    for (const row of rows) {
      const knockoff =
        parseExpenseKnockoffReason(row.adjustment_reason) ??
        (row.expense_id
          ? {
              expense_id: String(row.expense_id),
              document_no: "",
              vendor_doc_no: null as string | null,
            }
          : null);

      if (knockoff) {
        const expense = expensesById.get(knockoff.expense_id);
        const allocatedAmount = toMoney(row.allocated_amount);
        mapped.push(
          mapExpenseAllocationRow({
            id: row.id,
            expenseId: knockoff.expense_id,
            documentNo:
              expense?.document_no || knockoff.document_no,
            vendorDocNo:
              expense?.vendor_doc_no ?? knockoff.vendor_doc_no,
            allocatedAmount,
            originalReceiptReceived: row.original_receipt_received === true,
            whtAmount: expense
              ? resolveProportionalWht(
                  expense.wht_amount,
                  expense.net_payable || expense.grand_total,
                  allocatedAmount,
                )
              : 0,
          }),
        );
        continue;
      }

      const invoice = unwrapInvoice(row.invoice);
      const targetDocNo = invoice?.doc_no?.trim() || "ไม่ระบุ";
      const allocatedAmount = toMoney(row.allocated_amount);
      const fromNotes = extractVendorReference(invoice?.notes);
      const contactId = invoice?.contact_id?.trim() || "";
      const headerSet = contactId
        ? headerRefsByContact.get(contactId)
        : undefined;
      const isArSalesTarget = AR_SALES_ALLOCATION_DOC_TYPES.has(
        String(invoice?.doc_type ?? "").trim().toUpperCase(),
      );

      let referenceNo = fromNotes;
      if (isArSalesTarget) {
        referenceNo =
          invoice?.handwritten_doc_ref?.trim() ||
          invoice?.reference_no?.trim() ||
          null;
      } else if (!referenceNo && headerSet && headerSet.size > 0) {
        const candidates = [...headerSet].filter((no) => no !== targetDocNo);
        referenceNo = candidates[0] ?? [...headerSet][0] ?? null;
      }

      const sourcePayable = toMoney(
        invoice?.grand_total ?? invoice?.sub_total ?? allocatedAmount,
      );

      mapped.push({
        id: row.id,
        invoice_doc_id: row.invoice_doc_id,
        target_doc_no: targetDocNo,
        target_doc_type: String(invoice?.doc_type ?? ""),
        reference_no: referenceNo,
        allocated_amount: roundMoney(allocatedAmount),
        wht_amount: resolveAllocationWhtAmount({
          allocationWht: toMoney(row.wht_amount),
          sourceWht: toMoney(invoice?.wht_amount),
          sourcePayable,
          allocatedAmount,
        }),
        original_receipt_received: row.original_receipt_received === true,
        expense_id: row.expense_id ?? null,
      });
    }

    const expenseFromPay = await loadExpenseAllocationsForPayDocument(
      supabaseAdmin,
      trimmed,
    );
    const existingExpenseKeys = new Set(
      mapped
        .filter((row) => row.target_doc_type === "EXPENSE" || row.expense_id)
        .map(
          (row) =>
            `${row.expense_id ?? row.invoice_doc_id}:${roundMoney(row.allocated_amount)}`,
        ),
    );
    for (const extra of expenseFromPay) {
      const key = `${extra.expense_id ?? extra.invoice_doc_id}:${roundMoney(extra.allocated_amount)}`;
      if (existingExpenseKeys.has(key)) continue;
      existingExpenseKeys.add(key);
      mapped.push(extra);
    }

    const hasExpenseRows = mapped.some(
      (row) => row.target_doc_type === "EXPENSE" || Boolean(row.expense_id),
    );
    const dataOut = hasExpenseRows
      ? mapped.filter(
          (row) =>
            !(
              row.target_doc_type === "PAY" &&
              row.invoice_doc_id === trimmed &&
              !row.expense_id
            ),
        )
      : mapped;

    return { data: dataOut, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดรายการตัดยอดไม่สำเร็จ";
    return { data: [], error: message };
  }
}

type ReceiptJoin = {
  id?: string;
  doc_no?: string | null;
  doc_type?: string | null;
  doc_date?: string | null;
  notes?: string | null;
  status?: string | null;
  is_voided?: boolean | null;
};

type DepositAllocQueryRow = {
  id: string;
  allocated_amount: number | string | null;
  created_at?: string | null;
  adjustment_reason?: string | null;
  receipt_doc_id: string;
  receipt: ReceiptJoin | ReceiptJoin[] | null;
};

function unwrapReceipt(
  value: ReceiptJoin | ReceiptJoin[] | null,
): ReceiptJoin | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function resolveDepositActionType(
  adjustmentReason: string | null | undefined,
  receiptDocType: string,
): DepositAllocationHistoryRow["action_type"] {
  const reason = String(adjustmentReason ?? "").trim().toUpperCase();
  const docType = String(receiptDocType ?? "").trim().toUpperCase();

  if (
    reason.startsWith("WRITE_OFF") ||
    docType === "WRITE_OFF" ||
    docType === "WRITEOFF" ||
    docType === "AR_WRITEOFF" ||
    docType === "AP_WRITEOFF"
  ) {
    return "WRITE_OFF";
  }
  if (
    reason.startsWith("REFUND") ||
    docType === "REFUND" ||
    docType === "AR_REFUND" ||
    docType === "AP_REFUND"
  ) {
    return "REFUND";
  }
  return "APPLY";
}

function extractActionRemark(
  adjustmentReason: string | null | undefined,
  receiptNotes: string | null | undefined,
): string | null {
  const reason = String(adjustmentReason ?? "").trim();
  if (reason.toUpperCase().startsWith("SO_DEPOSIT_LINK")) return "ผูกหักยอดใบสั่งขาย";
  if (reason.includes(":")) {
    const after = reason.slice(reason.indexOf(":") + 1).trim();
    if (after) return after;
  }

  const notes = String(receiptNotes ?? "").trim();
  if (!notes) return null;
  const match = notes.match(/remark=([^|]+)/i);
  const fromNotes = match?.[1]?.trim() ?? "";
  return fromNotes || null;
}

/**
 * Allocation history for a deposit document (DEP_IN / DEP_OUT).
 * Looks up rows where `invoice_doc_id` = deposit id
 * (DEPOSIT_APPLY / REFUND / WRITE_OFF),
 * then resolves sibling invoice knock-offs on the same REC/PAY.
 */
export async function getDepositAllocationHistory(
  depositDocId: string,
): Promise<GetDepositAllocationHistoryResult> {
  const trimmed = depositDocId?.trim() ?? "";
  if (!trimmed) return { data: [], error: null };

  try {
    const supabase = createSupabaseServerClient();

    const { data, error } = await supabase
      .from("document_allocations")
      .select(
        `
        id,
        allocated_amount,
        created_at,
        adjustment_reason,
        receipt_doc_id,
        receipt:receipt_doc_id (
          id,
          doc_no,
          doc_type,
          doc_date,
          notes,
          status,
          is_voided
        )
      `,
      )
      .eq("invoice_doc_id", trimmed)
      .order("created_at", { ascending: false });

    if (error) {
      return { data: [], error: error.message };
    }

    const rows = ((data ?? []) as DepositAllocQueryRow[]).filter((row) => {
      const receipt = unwrapReceipt(row.receipt);
      const status = String(receipt?.status ?? "").toUpperCase();
      return receipt?.is_voided !== true && status !== "VOID" && status !== "CANCELLED";
    });
    if (rows.length === 0) return { data: [], error: null };

    const applyReceiptIds = [
      ...new Set(
        rows
          .filter((row) => {
            const receipt = unwrapReceipt(row.receipt);
            const action = resolveDepositActionType(
              row.adjustment_reason,
              String(receipt?.doc_type ?? ""),
            );
            return action === "APPLY";
          })
          .map((row) => row.receipt_doc_id)
          .filter(Boolean),
      ),
    ];

    const invoicesByReceipt = new Map<string, string[]>();
    if (applyReceiptIds.length > 0) {
      const { data: siblings, error: siblingError } = await supabase
        .from("document_allocations")
        .select(
          `
          receipt_doc_id,
          invoice_doc_id,
          invoice:invoice_doc_id (
            id,
            doc_no,
            doc_type
          )
        `,
        )
        .in("receipt_doc_id", applyReceiptIds);

      if (siblingError) {
        return { data: [], error: siblingError.message };
      }

      for (const sibling of siblings ?? []) {
        const receiptId = String(sibling.receipt_doc_id ?? "");
        const invoice = unwrapInvoice(
          sibling.invoice as InvoiceJoin | InvoiceJoin[] | null,
        );
        const invoiceDocNo = invoice?.doc_no?.trim() || "";
        const invoiceDocType = String(
          (invoice as { doc_type?: string | null } | null)?.doc_type ?? "",
        );
        // Skip the deposit row itself and other deposit / stub types
        if (
          !receiptId ||
          !invoiceDocNo ||
          sibling.invoice_doc_id === trimmed ||
          invoiceDocType === "DEP_IN" ||
          invoiceDocType === "DEP_OUT" ||
          invoiceDocType === "REFUND" ||
          invoiceDocType === "WRITE_OFF" ||
          invoiceDocType === "AR_REFUND" ||
          invoiceDocType === "AR_WRITEOFF" ||
          invoiceDocType === "AP_REFUND" ||
          invoiceDocType === "AP_WRITEOFF"
        ) {
          continue;
        }
        const list = invoicesByReceipt.get(receiptId) ?? [];
        if (!list.includes(invoiceDocNo)) list.push(invoiceDocNo);
        invoicesByReceipt.set(receiptId, list);
      }
    }

    const soIds = [
      ...new Set(
        rows
          .filter((row) => {
            const receipt = unwrapReceipt(row.receipt);
            const docType = String(receipt?.doc_type ?? "");
            return docType === "SO" || docType === "QT" || String(row.adjustment_reason ?? "").toUpperCase().startsWith("SO_DEPOSIT_LINK");
          })
          .map((row) => row.receipt_doc_id)
          .filter(Boolean),
      ),
    ];
    if (soIds.length > 0) {
      const children = await supabase
        .from("documents")
        .select("doc_no, doc_type, status, is_voided, ref_document_id")
        .in("ref_document_id", soIds)
        .in("doc_type", ["ABB", "CS_TAX", "TAX_INV", "INV_DO"]);
      if (children.error) return { data: [], error: children.error.message };
      for (const child of children.data ?? []) {
        const status = String(child.status ?? "").toUpperCase();
        if (child.is_voided === true || status === "VOID" || status === "CANCELLED") continue;
        const soId = String(child.ref_document_id ?? "");
        const docNo = String(child.doc_no ?? "").trim();
        if (!soId || !docNo) continue;
        const list = invoicesByReceipt.get(soId) ?? [];
        if (!list.includes(docNo)) list.push(docNo);
        invoicesByReceipt.set(soId, list);
      }
    }

    const mapped: DepositAllocationHistoryRow[] = rows.map((row) => {
      const receipt = unwrapReceipt(row.receipt);
      const receiptDocType = String(receipt?.doc_type ?? "");
      const actionType = resolveDepositActionType(
        row.adjustment_reason,
        receiptDocType,
      );
      return {
        id: row.id,
        applied_date: receipt?.doc_date
          ? String(receipt.doc_date)
          : row.created_at
            ? String(row.created_at).slice(0, 10)
            : "",
        receipt_doc_id: row.receipt_doc_id,
        receipt_doc_no: receipt?.doc_no?.trim() || "ไม่ระบุ",
        receipt_doc_type: receiptDocType,
        related_invoice_doc_nos:
          actionType === "APPLY"
            ? (invoicesByReceipt.get(row.receipt_doc_id) ?? [])
            : [],
        allocated_amount: roundMoney(toMoney(row.allocated_amount)),
        action_type: actionType,
        remark: extractActionRemark(row.adjustment_reason, receipt?.notes),
      };
    });

    return { data: mapped, error: null };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "โหลดประวัติการใช้งานมัดจำไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/**
 * Toggle whether the original paper receipt was received for an allocation line.
 */
export async function updateReceiptStatus(
  allocationId: string,
  isReceived: boolean,
): Promise<UpdateReceiptStatusResult> {
  const id = allocationId?.trim() ?? "";
  if (!id) {
    return { success: false, error: "ไม่พบรหัสรายการตัดยอด" };
  }

  try {
    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("document_allocations")
      .update({
        original_receipt_received: Boolean(isReceived),
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("id, receipt_doc_id")
      .maybeSingle();

    if (error) {
      if (/original_receipt_received/i.test(error.message ?? "")) {
        return {
          success: false,
          error:
            "ยังไม่ได้รัน migration คอลัมน์ original_receipt_received — รันไฟล์ supabase/migrations/20260729200000_document_allocations_original_receipt.sql ก่อน",
        };
      }
      return { success: false, error: error.message };
    }
    if (!data) {
      return { success: false, error: "ไม่พบรายการตัดยอดที่ต้องการอัปเดต" };
    }

    revalidatePath("/purchases");
    revalidatePath("/sales");
    revalidatePath("/finance/ap-payment");
    revalidatePath("/finance/payments");
    revalidatePath("/finance/ap-ar");

    return { success: true, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "อัปเดตสถานะใบเสร็จไม่สำเร็จ";
    return { success: false, error: message };
  }
}
