"use client";

/**
 * Phase 5 — Knock-off allocation form (client island for number state only).
 * Persist via Server Action `processPaymentKnockoff` + FormData.
 * Payment Details (date / bank / ref / slip) mirrors AP Payment layout.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { getInvoicesByBillingNote } from "@/app/actions/billing";
import type { OpenBillingNoteOption } from "@/types/billing";
import { processPaymentKnockoff } from "@/lib/actions/finance/payment";
import { allocateFifo, roundMoney } from "@/lib/utils/payment-fifo";
import {
  salesWhtAmount,
  salesWhtBase,
  SALES_WHT_RATE_OPTIONS,
} from "@/lib/finance/wht-base";
import {
  checkedDepositIdsFromAmounts,
  redistributeCheckedDeposits,
} from "@/lib/utils/deposit-apply";
import { formatThaiDate } from "@/lib/utils/date-formatter";
import { currentBangkokTime } from "@/lib/utils/payment-timestamp";
import { compressImage } from "@/lib/utils/image-compression";
import {
  formatSignedCreditMoney,
  isCreditNoteDocType,
  splitRecAllocationTotals,
  summarizeRecPayment,
} from "@/lib/utils/rec-payment-summary";
import {
  NET_CASH_NEGATIVE_MESSAGE,
  recNetCashGuardSchema,
} from "@/lib/validations/payment-knockoff";
import type { BankAccount } from "@/types/bank-account";
import type { AvailableDeposit, UnpaidInvoice } from "@/types/payment";
import { AllocatedAmountCell } from "@/components/finance/AllocatedAmountCell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Wand2,
  CheckCircle2,
  Eye,
  FileUp,
  HandCoins,
  Loader2,
  AlertCircle,
} from "lucide-react";

export type PaymentKnockoffFormProps = {
  invoices: UnpaidInvoice[];
  availableDeposits?: AvailableDeposit[];
  bankAccounts: BankAccount[];
  contactId: string;
  /** ติ๊กบิลนี้ให้เมื่อเปิดจาก ?doc_id= */
  presetInvoiceId?: string;
  /** Open BN documents for this contact (from Server Component). */
  billingNotes?: OpenBillingNoteOption[];
};

type LineState = {
  invoice_id: string;
  allocated_amount: number;
  wht_amount: number;
};

function emptyLines(
  invoices: UnpaidInvoice[],
  presetInvoiceId = "",
): LineState[] {
  return invoices.map((inv) => ({
    invoice_id: inv.id,
    allocated_amount:
      presetInvoiceId && inv.id === presetInvoiceId ? inv.remaining_balance : 0,
    wht_amount: 0,
  }));
}

function todayIsoLocal(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function PaymentKnockoffForm({
  invoices: initialInvoices,
  availableDeposits = [],
  bankAccounts,
  contactId,
  presetInvoiceId = "",
  billingNotes = [],
}: PaymentKnockoffFormProps) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [isLoadingBn, setIsLoadingBn] = useState(false);
  const activeBanks = bankAccounts.filter((b) => b.is_active);

  const [selectedBillingNoteId, setSelectedBillingNoteId] = useState("");
  const [invoices, setInvoices] = useState<UnpaidInvoice[]>(initialInvoices);

  const [amount, setAmount] = useState("");
  const [whtAmount, setWhtAmount] = useState("");
  const [whtRate, setWhtRate] = useState("0");
  const [paymentDate, setPaymentDate] = useState(todayIsoLocal);
  const [paymentTime, setPaymentTime] = useState(currentBangkokTime);
  const [bankAccountId, setBankAccountId] = useState(
    activeBanks[0]?.id ?? "CASH",
  );
  const [referenceNo, setReferenceNo] = useState("");
  const [slipFile, setSlipFile] = useState<File | null>(null);
  const [lines, setLines] = useState<LineState[]>(() =>
    emptyLines(initialInvoices, presetInvoiceId),
  );
  const [depositAmounts, setDepositAmounts] = useState<Record<string, string>>(
    {},
  );

  useEffect(() => {
    setInvoices(initialInvoices);
    setLines(emptyLines(initialInvoices, presetInvoiceId));
    const preset = initialInvoices.find((row) => row.id === presetInvoiceId);
    if (preset && preset.remaining_balance > 0) {
      setAmount(preset.remaining_balance.toFixed(2));
    }
    setSelectedBillingNoteId("");
    setDepositAmounts({});
  }, [initialInvoices, presetInvoiceId]);

  function applyInvoiceList(nextInvoices: UnpaidInvoice[]) {
    setInvoices(nextInvoices);
    setLines(emptyLines(nextInvoices));
    setDepositAmounts({});
  }

  async function handleBillingNoteChange(noteId: string) {
    setSelectedBillingNoteId(noteId);
    if (!noteId) {
      applyInvoiceList(initialInvoices);
      return;
    }

    setIsLoadingBn(true);
    try {
      const result = await getInvoicesByBillingNote(noteId);
      if (result.error) {
        toast.error(result.error);
        setSelectedBillingNoteId("");
        applyInvoiceList(initialInvoices);
        return;
      }

      const sourcesByInvoiceId = new Map(
        initialInvoices.map((inv) => [inv.id, inv.allocation_sources] as const),
      );
      const mapped: UnpaidInvoice[] = result.data.map((row) => ({
        id: row.id,
        display_doc_no: row.doc_no,
        document_date: row.doc_date,
        doc_type: row.doc_type,
        payment_status: row.payment_status,
        grand_total: row.grand_total,
        net_amount_calc: row.grand_total,
        paid_amount: row.paid_amount,
        allocated_amount: roundMoney(
          Math.max(0, row.grand_total - row.outstanding),
        ),
        allocation_sources: sourcesByInvoiceId.get(row.id) ?? [],
        remaining_balance: row.outstanding,
        contact_id: row.contact_id || contactId,
        net_before_vat: initialInvoices.find((inv) => inv.id === row.id)?.net_before_vat,
        deposit_net_deducted: initialInvoices.find((inv) => inv.id === row.id)
          ?.deposit_net_deducted,
        deposit_deducted: initialInvoices.find((inv) => inv.id === row.id)?.deposit_deducted,
        vat_rate: initialInvoices.find((inv) => inv.id === row.id)?.vat_rate,
      }));

      const creditNotes = initialInvoices.filter((row) =>
        isCreditNoteDocType(row.doc_type),
      );
      const mappedIds = new Set(mapped.map((row) => row.id));
      const merged = [
        ...mapped,
        ...creditNotes.filter((row) => !mappedIds.has(row.id)),
      ];

      if (mapped.length === 0 && creditNotes.length === 0) {
        toast.message("ใบวางบิลนี้ไม่มีบิลค้างชำระแล้ว");
      } else {
        toast.success(
          `โหลด ${mapped.length} บิลจากใบวางบิลแล้ว` +
            (creditNotes.length > 0
              ? ` · คงใบลดหนี้ ${creditNotes.length} ใบ`
              : ""),
        );
      }
      applyInvoiceList(merged);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "โหลดบิลจากใบวางบิลไม่สำเร็จ";
      toast.error(message);
      setSelectedBillingNoteId("");
      applyInvoiceList(initialInvoices);
    } finally {
      setIsLoadingBn(false);
    }
  }

  const cash = roundMoney(Number(amount) || 0);
  const wht = roundMoney(Number(whtAmount) || 0);
  const poolTotal = roundMoney(cash + wht);

  const depositTotal = useMemo(
    () =>
      roundMoney(
        availableDeposits.reduce((sum, dep) => {
          const n = Number(depositAmounts[dep.id] || 0);
          return Number.isFinite(n) && n > 0 ? sum + n : sum;
        }, 0),
      ),
    [availableDeposits, depositAmounts],
  );

  const recSummary = useMemo(() => {
    const split = splitRecAllocationTotals(lines, invoices);
    return summarizeRecPayment({
      totalInvoices: split.totalInvoices,
      totalCnApplied: split.totalCnApplied,
      depositApplied: depositTotal,
      whtAmount: wht,
    });
  }, [lines, invoices, depositTotal, wht]);

  const netCashGuard = recNetCashGuardSchema.safeParse(recSummary);
  const netCashNegative = recSummary.netCash < 0;
  const netCashMessage = netCashNegative
    ? (netCashGuard.error?.issues[0]?.message ?? NET_CASH_NEGATIVE_MESSAGE)
    : null;
  const canSubmit =
    recSummary.totalInvoices > 0 &&
    recSummary.netCash >= 0 &&
    netCashGuard.success;
  const netPaymentAmount = recSummary.netCash;
  const whtBaseTotal = useMemo(
    () =>
      roundMoney(
        lines.reduce((sum, line) => {
          const invoice = invoices.find((row) => row.id === line.invoice_id);
          if (!invoice || line.allocated_amount <= 0 || isCreditNoteDocType(invoice.doc_type)) {
            return sum;
          }
          return (
            sum +
            salesWhtBase({
              payAmount: line.allocated_amount,
              remainingGrand: invoice.remaining_balance,
              grandTotal: invoice.grand_total,
              netBeforeVat: invoice.net_before_vat ?? 0,
              depositNetDeducted: invoice.deposit_net_deducted ?? 0,
              depositDeducted: invoice.deposit_deducted ?? 0,
              paidAmount: invoice.paid_amount,
              vatRate: invoice.vat_rate ?? 7,
            })
          );
        }, 0),
      ),
    [lines, invoices],
  );

  const allocationsJson = useMemo(() => JSON.stringify(lines), [lines]);
  const depositsJson = useMemo(
    () =>
      JSON.stringify(
        availableDeposits
          .map((dep) => ({
            deposit_id: dep.id,
            allocated_amount: roundMoney(Number(depositAmounts[dep.id] || 0)),
          }))
          .filter((row) => row.allocated_amount > 0),
      ),
    [availableDeposits, depositAmounts],
  );

  function buildSummary(
    nextLines: LineState[],
    nextDepositTotal: number,
    docs: UnpaidInvoice[] = invoices,
  ) {
    const split = splitRecAllocationTotals(nextLines, docs);
    return summarizeRecPayment({
      totalInvoices: split.totalInvoices,
      totalCnApplied: split.totalCnApplied,
      depositApplied: nextDepositTotal,
      whtAmount: wht,
    });
  }

  function syncNetCashFromSummary(summary: {
    totalInvoices: number;
    totalCnApplied: number;
    netCash: number;
  }) {
    const hasActivity =
      summary.totalInvoices > 0 || summary.totalCnApplied > 0;
    if (summary.netCash > 0) {
      setAmount(String(summary.netCash));
      return;
    }
    if (summary.netCash === 0 && hasActivity) {
      setAmount("0");
      return;
    }
    if (summary.netCash < 0 && hasActivity) {
      setAmount("0");
      return;
    }
    setAmount("");
  }

  function currentDepositTotal(next: Record<string, string>): number {
    return roundMoney(
      availableDeposits.reduce((sum, dep) => {
        const n = Number(next[dep.id] || 0);
        return Number.isFinite(n) && n > 0 ? sum + n : sum;
      }, 0),
    );
  }

  /** Auto-fill checked deposits against leftover after CN (invoices − CN). */
  function syncDepositsToInvoiceTotal(
    leftoverAfterCn: number,
    baseAmounts: Record<string, string>,
    checkedIds: string[],
  ): Record<string, string> {
    if (checkedIds.length === 0) return {};
    return redistributeCheckedDeposits(
      leftoverAfterCn,
      availableDeposits,
      checkedIds,
    );
  }

  function applyInvoiceTotalAndDeposits(
    nextLines: LineState[],
    baseDepositAmounts: Record<string, string> = depositAmounts,
  ) {
    const split = splitRecAllocationTotals(nextLines, invoices);
    const lineWht = roundMoney(nextLines.reduce((sum, line) => sum + line.wht_amount, 0));
    const leftoverAfterCn = roundMoney(
      Math.max(0, split.totalInvoices - split.totalCnApplied),
    );
    const checkedIds = checkedDepositIdsFromAmounts(baseDepositAmounts);
    const nextDeposits = syncDepositsToInvoiceTotal(
      leftoverAfterCn,
      baseDepositAmounts,
      checkedIds,
    );
    const nextDepositTotal = currentDepositTotal(nextDeposits);
    setLines(nextLines);
    setDepositAmounts(nextDeposits);
    syncNetCashFromSummary(
      summarizeRecPayment({
        totalInvoices: split.totalInvoices,
        totalCnApplied: split.totalCnApplied,
        depositApplied: nextDepositTotal,
        whtAmount: lineWht > 0 ? lineWht : wht,
      }),
    );
  }

  function whtForAllocation(invoice: UnpaidInvoice, payAmount: number, rate: string): number {
    if (isCreditNoteDocType(invoice.doc_type) || Number(rate) <= 0 || payAmount <= 0) return 0;
    const base = salesWhtBase({
      payAmount,
      remainingGrand: invoice.remaining_balance,
      grandTotal: invoice.grand_total,
      netBeforeVat: invoice.net_before_vat ?? 0,
      depositNetDeducted: invoice.deposit_net_deducted ?? 0,
      depositDeducted: invoice.deposit_deducted ?? 0,
      paidAmount: invoice.paid_amount,
      vatRate: invoice.vat_rate ?? 7,
    });
    return salesWhtAmount(base, Number(rate));
  }

  function applyWhtRate(nextRate: string, sourceLines: LineState[] = lines) {
    setWhtRate(nextRate);
    const next = sourceLines.map((line) => {
      const invoice = invoices.find((row) => row.id === line.invoice_id);
      if (!invoice) return line;
      return {
        ...line,
        wht_amount: whtForAllocation(invoice, line.allocated_amount, nextRate),
      };
    });
    const totalWht = roundMoney(next.reduce((sum, line) => sum + line.wht_amount, 0));
    setWhtAmount(totalWht > 0 ? totalWht.toFixed(2) : "");
    setLines(next);
    const split = splitRecAllocationTotals(next, invoices);
    syncNetCashFromSummary(
      summarizeRecPayment({
        totalInvoices: split.totalInvoices,
        totalCnApplied: split.totalCnApplied,
        depositApplied: depositTotal,
        whtAmount: totalWht,
      }),
    );
  }

  function handleAutoAllocate() {
    const cnPool = recSummary.totalCnApplied;
    if (poolTotal <= 0 && depositTotal <= 0 && cnPool <= 0) {
      toast.error(
        "กรุณาระบุยอดเงินโอนจริง ยอด WHT ใบลดหนี้ หรือมัดจำ ก่อน Auto-Allocate",
      );
      return;
    }

    const salesInvoices = invoices.filter(
      (inv) => !isCreditNoteDocType(inv.doc_type),
    );
    const sorted = [...salesInvoices].sort((a, b) => {
      const da = a.document_date || "";
      const db = b.document_date || "";
      if (da !== db) return da.localeCompare(db);
      return a.display_doc_no.localeCompare(b.display_doc_no);
    });

    const fifo = allocateFifo(
      sorted.map((inv) => ({
        id: inv.id,
        remaining_balance: inv.remaining_balance,
      })),
      roundMoney(cash + depositTotal + cnPool),
      wht,
    );

    const byId = new Map(fifo.map((row) => [row.invoice_id, row]));
    const next = invoices.map((inv) => {
      if (isCreditNoteDocType(inv.doc_type)) {
        const existing = lines.find((line) => line.invoice_id === inv.id);
        return {
          invoice_id: inv.id,
          allocated_amount: existing?.allocated_amount ?? 0,
          wht_amount: 0,
        };
      }
      const row = byId.get(inv.id);
      const cashPart = row?.allocated_amount ?? 0;
      const whtPart = row?.wht_amount ?? 0;
      return {
        invoice_id: inv.id,
        allocated_amount: roundMoney(cashPart + whtPart),
        wht_amount: whtPart,
      };
    });
    applyInvoiceTotalAndDeposits(next);
    toast.success("กระจายยอดแบบ FIFO เรียบร้อย — แก้ไขรายบิลได้ก่อนบันทึก");
  }

  function updateLine(
    invoiceId: string,
    field: "allocated_amount" | "wht_amount",
    raw: string,
  ) {
    const invoice = invoices.find((inv) => inv.id === invoiceId);
    const isCn = invoice ? isCreditNoteDocType(invoice.doc_type) : false;
    if (isCn && field === "wht_amount") return;

    const value = roundMoney(Math.max(0, Number(raw) || 0));
    const next = lines.map((line) => {
      if (line.invoice_id !== invoiceId) return line;
      if (isCn) return { ...line, [field]: value, wht_amount: 0 };
      if (field === "allocated_amount" && Number(whtRate) > 0 && invoice) {
        return {
          ...line,
          allocated_amount: value,
          wht_amount: whtForAllocation(invoice, value, whtRate),
        };
      }
      return { ...line, [field]: value };
    });
    if (field === "wht_amount" || Number(whtRate) > 0) {
      const totalWht = roundMoney(next.reduce((sum, line) => sum + line.wht_amount, 0));
      setWhtAmount(totalWht > 0 ? totalWht.toFixed(2) : "");
    }
    applyInvoiceTotalAndDeposits(next);
  }

  function handleRowCheck(invoiceId: string, checked: boolean) {
    const invoice = invoices.find((inv) => inv.id === invoiceId);
    if (!invoice) return;
    const isCn = isCreditNoteDocType(invoice.doc_type);
    const next = lines.map((line) => {
      if (line.invoice_id !== invoiceId) return line;
      if (!checked) {
        return { ...line, allocated_amount: 0, wht_amount: 0 };
      }
      const allocated = roundMoney(invoice.remaining_balance);
      return {
        ...line,
        allocated_amount: allocated,
        wht_amount: isCn ? 0 : whtForAllocation(invoice, allocated, whtRate),
      };
    });
    applyInvoiceTotalAndDeposits(next);
  }

  function handleSelectAll(checked: boolean) {
    if (!checked) {
      setLines(emptyLines(invoices));
      setAmount("");
      setWhtAmount("");
      // Keep deposits checked but recalc against 0 invoice total
      const leftoverAfterCn = 0;
      const checkedIds = checkedDepositIdsFromAmounts(depositAmounts);
      const nextDeposits = syncDepositsToInvoiceTotal(
        leftoverAfterCn,
        depositAmounts,
        checkedIds,
      );
      setDepositAmounts(nextDeposits);
      return;
    }
    const next = invoices.map((inv) => {
      const allocated = roundMoney(inv.remaining_balance);
      return {
        invoice_id: inv.id,
        allocated_amount: allocated,
        wht_amount: whtForAllocation(inv, allocated, whtRate),
      };
    });
    const totalWht = roundMoney(next.reduce((sum, line) => sum + line.wht_amount, 0));
    setWhtAmount(totalWht > 0 ? totalWht.toFixed(2) : "");
    applyInvoiceTotalAndDeposits(next);
  }

  function handleDepositCheck(depositId: string, checked: boolean) {
    const deposit = availableDeposits.find((d) => d.id === depositId);
    if (!deposit) return;

    const prevChecked = checkedDepositIdsFromAmounts(depositAmounts);
    const nextChecked = checked
      ? Array.from(new Set([...prevChecked, depositId]))
      : prevChecked.filter((id) => id !== depositId);

    const leftoverAfterCn = roundMoney(
      Math.max(0, recSummary.totalInvoices - recSummary.totalCnApplied),
    );
    const next = syncDepositsToInvoiceTotal(
      leftoverAfterCn,
      depositAmounts,
      nextChecked,
    );
    setDepositAmounts(next);
    syncNetCashFromSummary(
      buildSummary(lines, currentDepositTotal(next)),
    );
  }

  function handleDepositSelectAll(checked: boolean) {
    if (!checked) {
      setDepositAmounts({});
      syncNetCashFromSummary(buildSummary(lines, 0));
      return;
    }
    const leftoverAfterCn = roundMoney(
      Math.max(0, recSummary.totalInvoices - recSummary.totalCnApplied),
    );
    const next = redistributeCheckedDeposits(
      leftoverAfterCn,
      availableDeposits,
      availableDeposits.map((d) => d.id),
    );
    setDepositAmounts(next);
    syncNetCashFromSummary(
      buildSummary(lines, currentDepositTotal(next)),
    );
  }

  const selectedCount = useMemo(
    () =>
      lines.filter(
        (line) => line.allocated_amount > 0 || line.wht_amount > 0,
      ).length,
    [lines],
  );
  const allSelected =
    invoices.length > 0 && selectedCount === invoices.length;
  const someSelected = selectedCount > 0 && !allSelected;

  const selectedDepositCount = useMemo(
    () => checkedDepositIdsFromAmounts(depositAmounts).length,
    [depositAmounts],
  );
  const allDepositsSelected =
    availableDeposits.length > 0 &&
    selectedDepositCount === availableDeposits.length;
  const someDepositsSelected =
    selectedDepositCount > 0 && !allDepositsSelected;

  async function handleSlipChange(fileList: FileList | null) {
    const file = fileList?.[0] ?? null;
    if (!file) {
      setSlipFile(null);
      return;
    }
    const mime = (file.type || "").toLowerCase();
    const allowed =
      mime.startsWith("image/") || mime === "application/pdf" || !mime;
    if (!allowed) {
      toast.error("แนบได้เฉพาะไฟล์รูปภาพ หรือ PDF");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("ไฟล์สลิปใหญ่เกิน 10MB");
      return;
    }

    if (mime.startsWith("image/")) {
      try {
        const compressed = await compressImage(file);
        setSlipFile(compressed);
      } catch (err) {
        toast.error(
          err instanceof Error
            ? `บีบอัดสลิปไม่สำเร็จ: ${err.message}`
            : "บีบอัดสลิปไม่สำเร็จ",
        );
        setSlipFile(null);
      }
      return;
    }

    setSlipFile(file);
  }

  async function handleSubmit(formData: FormData) {
    if (isSubmitting || submitLockRef.current) return;
    if (recSummary.totalInvoices <= 0) {
      toast.error("กรุณาเลือกบิลขายที่ต้องการตัดยอดอย่างน้อย 1 รายการ");
      return;
    }
    if (!netCashGuard.success || recSummary.netCash < 0) {
      toast.error(netCashMessage ?? NET_CASH_NEGATIVE_MESSAGE);
      return;
    }

    if (slipFile) {
      formData.set("slip_file", slipFile);
    } else {
      formData.delete("slip_file");
    }

    setIsSubmitting(true);
    submitLockRef.current = true;
    try {
      const result = await processPaymentKnockoff(formData);
      if (!result.success) {
        toast.error(result.error ?? "ตัดยอดไม่สำเร็จ");
        return;
      }
      toast.success(
        result.receipt_doc_no
          ? `บันทึกตัดยอดสำเร็จ — ใบเสร็จ ${result.receipt_doc_no}`
          : "บันทึกตัดยอดสำเร็จ",
      );
      setAmount("");
      setWhtAmount("");
      setReferenceNo("");
      setSlipFile(null);
      setLines(emptyLines(invoices));
      setDepositAmounts({});
      setSelectedBillingNoteId("");
      router.refresh();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "ตัดยอดไม่สำเร็จ";
      toast.error(message);
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  }

  return (
    <div className="space-y-4 rounded-lg border border-blue-200 bg-white p-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-lg font-semibold text-slate-900">
          3. ฟอร์มตัดยอดชำระเงิน (Knock-off)
        </h3>
        <p className="text-sm text-slate-500">
          เลือกใบวางบิล (ถ้ามี) หรือเลือกบิลทีละใบ → Auto-Allocate (FIFO)
        </p>
      </div>

      {billingNotes.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-4">
          <Label htmlFor="billing_note_id">
            ใบวางบิล (Billing Note) — โหลดบิลอัตโนมัติ
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            <select
              id="billing_note_id"
              className="h-10 min-w-[280px] flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
              value={selectedBillingNoteId}
              disabled={isLoadingBn || isSubmitting}
              onChange={(e) => void handleBillingNoteChange(e.target.value)}
            >
              <option value="">— ใช้บิลค้างชำระทั้งหมดของลูกค้า —</option>
              {billingNotes.map((note) => (
                <option key={note.id} value={note.id}>
                  {note.doc_no} · {note.invoice_count} บิล · ฿
                  {note.grand_total.toLocaleString("th-TH", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{" "}
                  ({note.payment_status})
                </option>
              ))}
            </select>
            {isLoadingBn ? (
              <Loader2 className="size-4 animate-spin text-blue-600" />
            ) : null}
          </div>
        </div>
      ) : null}

      {invoices.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 py-8 text-center text-sm text-slate-500">
          ไม่พบบิลค้างชำระสำหรับตัดยอด
          {selectedBillingNoteId ? " ในใบวางบิลที่เลือก" : ""}
        </div>
      ) : null}

      {invoices.length === 0 ? null : (
      <form action={handleSubmit} className="space-y-4">
        <input type="hidden" name="contact_id" value={contactId} />
        <input type="hidden" name="allocations_json" value={allocationsJson} />
        <input type="hidden" name="deposits_json" value={depositsJson} />

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="amount">
              ยอดรับชำระจริง (Net) <span className="text-red-500">*</span>
            </Label>
            <Input
              id="amount"
              name="amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <p className="text-xs text-slate-500">
              คำนวณอัตโนมัติ = บิลขาย − ใบลดหนี้ − มัดจำ − WHT (฿
              {netPaymentAmount.toLocaleString("th-TH", {
                minimumFractionDigits: 2,
              })}
              )
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="wht_rate">อัตราหัก ณ ที่จ่าย จากฐานก่อน VAT</Label>
            <select
              id="wht_rate"
              value={whtRate}
              onChange={(event) => applyWhtRate(event.target.value)}
              className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
            >
              {SALES_WHT_RATE_OPTIONS.map((rate) => (
                <option key={rate} value={String(rate)}>
                  {rate === 0 ? "ไม่หัก ณ ที่จ่าย" : `${rate}% ของฐานก่อน VAT`}
                </option>
              ))}
            </select>
            <Label htmlFor="wht_amount">ยอดภาษีหัก ณ ที่จ่าย (บาท)</Label>
            <Input
              id="wht_amount"
              name="wht_amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={whtAmount}
              onChange={(e) => {
                setWhtAmount(e.target.value);
                setWhtRate("0");
                const nextWht = roundMoney(Number(e.target.value) || 0);
                const split = splitRecAllocationTotals(lines, invoices);
                syncNetCashFromSummary(
                  summarizeRecPayment({
                    totalInvoices: split.totalInvoices,
                    totalCnApplied: split.totalCnApplied,
                    depositApplied: depositTotal,
                    whtAmount: nextWht,
                  }),
                );
              }}
            />
            <p className="text-xs text-slate-600">
              ฐานก่อน VAT{" "}
              {whtBaseTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })} ฿ · หัก ณ
              ที่จ่าย ({whtRate}%) ={" "}
              {wht.toLocaleString("th-TH", { minimumFractionDigits: 2 })} ฿ · ยอดโอนเข้าบัญชีจริง ={" "}
              {netPaymentAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })} ฿
            </p>
          </div>

          <div className="flex items-end">
            <Button
              type="button"
              variant="secondary"
              onClick={handleAutoAllocate}
              disabled={isSubmitting}
              className="w-full gap-2 md:w-auto"
            >
              <Wand2 className="h-4 w-4" />
              Auto-Allocate (FIFO)
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
          <div className="flex flex-wrap gap-4 text-slate-600">
            <span>
              ยอดหนี้รวม:{" "}
              <strong className="text-slate-900">
                {recSummary.totalInvoices.toLocaleString("th-TH", {
                  minimumFractionDigits: 2,
                })}
              </strong>
            </span>
            <span>
              ใบลดหนี้ที่ใช้:{" "}
              <strong className="text-destructive">
                {formatSignedCreditMoney(recSummary.totalCnApplied)}
              </strong>
            </span>
            <span>
              มัดจำใช้:{" "}
              <strong className="text-emerald-700">
                {recSummary.depositApplied.toLocaleString("th-TH", {
                  minimumFractionDigits: 2,
                })}
              </strong>
            </span>
            <span>
              WHT:{" "}
              <strong className="text-slate-900">
                {recSummary.whtAmount.toLocaleString("th-TH", {
                  minimumFractionDigits: 2,
                })}
              </strong>
            </span>
            <span>
              ยอดโอนจริง:{" "}
              <strong
                className={
                  netCashNegative ? "text-destructive" : "text-blue-800"
                }
              >
                {netPaymentAmount.toLocaleString("th-TH", {
                  minimumFractionDigits: 2,
                })}
              </strong>
            </span>
          </div>
        </div>

        <div className="overflow-hidden rounded-md border border-slate-200">
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-800">
            เอกสารค้างชำระ (Outstanding Invoices)
          </div>
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-50">
                <TableHead className="w-14 px-2 text-center">
                  <div className="flex flex-col items-center gap-1">
                    <input
                      type="checkbox"
                      className="size-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      checked={allSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someSelected;
                      }}
                      onChange={(e) => handleSelectAll(e.target.checked)}
                      aria-label="เลือกทั้งหมด"
                    />
                    <span className="text-[10px] font-medium leading-none text-slate-500">
                      ทั้งหมด
                    </span>
                  </div>
                </TableHead>
                <TableHead>เลขที่บิล</TableHead>
                <TableHead>วันที่</TableHead>
                <TableHead className="text-right">ยอดบิลเต็ม (Gross)</TableHead>
                <TableHead className="text-right">
                  ตัด/ลดหนี้แล้ว (Allocated)
                </TableHead>
                <TableHead className="text-right">ยอดค้างสุทธิ (Outstanding)</TableHead>
                <TableHead className="text-right">
                  ยอดหนี้ที่ต้องการตัด (รวมมัดจำ)
                </TableHead>
                <TableHead className="text-right">WHT</TableHead>
                <TableHead className="text-right">ตัดรวม</TableHead>
                <TableHead className="text-center">ดูบิล</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((inv) => {
                const line = lines.find((l) => l.invoice_id === inv.id) ?? {
                  invoice_id: inv.id,
                  allocated_amount: 0,
                  wht_amount: 0,
                };
                const isCn = isCreditNoteDocType(inv.doc_type);
                const applied = roundMoney(
                  line.allocated_amount + line.wht_amount,
                );
                const isChecked =
                  line.allocated_amount > 0 || line.wht_amount > 0;
                const docHref = `/sales/${encodeURIComponent(inv.display_doc_no)}`;
                return (
                  <TableRow
                    key={inv.id}
                    className={
                      isChecked
                        ? isCn
                          ? "bg-red-50/50"
                          : "bg-blue-50/40"
                        : undefined
                    }
                  >
                    <TableCell className="text-center">
                      <input
                        type="checkbox"
                        className="size-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        checked={isChecked}
                        onChange={(e) =>
                          handleRowCheck(inv.id, e.target.checked)
                        }
                        aria-label={`เลือกบิล ${inv.display_doc_no}`}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={docHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-blue-700 underline-offset-2 hover:underline"
                        >
                          {inv.display_doc_no}
                        </a>
                        {isCn ? (
                          <Badge className="bg-red-100 text-destructive">
                            CN
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      {inv.document_date
                        ? formatThaiDate(inv.document_date, "short")
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-slate-600">
                      {isCn
                        ? formatSignedCreditMoney(inv.grand_total ?? inv.net_amount_calc)
                        : (inv.grand_total ?? inv.net_amount_calc).toLocaleString(
                            "th-TH",
                            {
                              minimumFractionDigits: 2,
                            },
                          )}
                    </TableCell>
                    <TableCell className="text-right">
                      <AllocatedAmountCell
                        allocatedAmount={inv.allocated_amount ?? 0}
                        sources={inv.allocation_sources}
                        formatMoney={(value) =>
                          value.toLocaleString("th-TH", {
                            minimumFractionDigits: 2,
                          })
                        }
                      />
                    </TableCell>
                    <TableCell
                      className={
                        isCn
                          ? "text-right font-semibold tabular-nums text-destructive"
                          : "text-right font-semibold tabular-nums text-red-600"
                      }
                    >
                      {isCn
                        ? formatSignedCreditMoney(inv.remaining_balance)
                        : inv.remaining_balance.toLocaleString("th-TH", {
                            minimumFractionDigits: 2,
                          })}
                    </TableCell>
                    <TableCell className="text-right">
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        placeholder={
                          isCn ? "ยอดเครดิตที่ใช้" : "กรอกยอดหนี้รวมที่ต้องการล้าง"
                        }
                        className={
                          isCn
                            ? "ml-auto h-9 w-32 text-right text-destructive"
                            : "ml-auto h-9 w-32 text-right"
                        }
                        value={line.allocated_amount || ""}
                        onChange={(e) =>
                          updateLine(
                            inv.id,
                            "allocated_amount",
                            e.target.value,
                          )
                        }
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        disabled={isCn}
                        className="ml-auto h-9 w-28 text-right disabled:bg-slate-50"
                        value={isCn ? "" : line.wht_amount || ""}
                        onChange={(e) =>
                          updateLine(inv.id, "wht_amount", e.target.value)
                        }
                      />
                    </TableCell>
                    <TableCell
                      className={
                        isCn
                          ? "text-right font-medium tabular-nums text-destructive"
                          : "text-right font-medium tabular-nums text-slate-900"
                      }
                    >
                      {isCn
                        ? formatSignedCreditMoney(applied)
                        : applied.toLocaleString("th-TH", {
                            minimumFractionDigits: 2,
                          })}
                    </TableCell>
                    <TableCell className="text-center">
                      <a
                        href={docHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        ดูบิล
                      </a>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-blue-200 bg-blue-50/60 px-4 py-3 text-sm">
          <span className="text-slate-600">
            เลือกแล้ว {selectedCount}/{invoices.length} รายการ
            {allSelected ? " · เลือกทั้งหมด" : ""} · ยอดโอนจริง = บิลขาย −
            ใบลดหนี้ − มัดจำ − WHT
          </span>
          <span className="text-slate-700">
            Net Cash:{" "}
            <strong
              className={
                netCashNegative ? "text-lg text-destructive" : "text-lg text-blue-800"
              }
            >
              ฿
              {netPaymentAmount.toLocaleString("th-TH", {
                minimumFractionDigits: 2,
              })}
            </strong>
          </span>
        </div>

        {availableDeposits.length > 0 ? (
          <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
            <div className="flex items-center gap-2">
              <HandCoins className="h-5 w-5 text-emerald-700" />
              <div>
                <h4 className="font-semibold text-slate-900">
                  เงินมัดจำที่สามารถใช้ได้ (DEP_IN)
                </h4>
                <p className="text-xs text-slate-500">
                  ติ๊กเลือกมัดจำเพื่อหักจากยอดรับชำระจริง
                </p>
              </div>
            </div>
            <div className="overflow-hidden rounded-md border border-emerald-200 bg-white">
              <Table>
                <TableHeader>
                  <TableRow className="bg-emerald-50/80">
                    <TableHead className="w-14 px-2 text-center">
                      <div className="flex flex-col items-center gap-1">
                        <input
                          type="checkbox"
                          className="size-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                          checked={allDepositsSelected}
                          ref={(el) => {
                            if (el) el.indeterminate = someDepositsSelected;
                          }}
                          onChange={(e) =>
                            handleDepositSelectAll(e.target.checked)
                          }
                          aria-label="เลือกมัดจำทั้งหมด"
                        />
                        <span className="text-[10px] font-medium leading-none text-slate-500">
                          ทั้งหมด
                        </span>
                      </div>
                    </TableHead>
                    <TableHead>เลขที่มัดจำ</TableHead>
                    <TableHead>วันที่</TableHead>
                    <TableHead className="text-right">ยอดมัดจำเต็ม</TableHead>
                    <TableHead className="text-right">คงเหลือใช้ได้</TableHead>
                    <TableHead className="text-right">ยอดที่ใช้</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {availableDeposits.map((dep) => {
                    const raw = depositAmounts[dep.id];
                    const isChecked = raw !== undefined && raw !== "";
                    const used = Number(raw || 0);
                    const overLimit =
                      Number.isFinite(used) &&
                      used > dep.remaining_balance + 0.02;
                    return (
                      <TableRow
                        key={dep.id}
                        className={isChecked ? "bg-emerald-50/50" : undefined}
                      >
                        <TableCell className="text-center">
                          <input
                            type="checkbox"
                            className="size-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            checked={isChecked}
                            onChange={(e) =>
                              handleDepositCheck(dep.id, e.target.checked)
                            }
                            aria-label={`เลือกมัดจำ ${dep.doc_no}`}
                          />
                        </TableCell>
                        <TableCell className="font-mono text-sm font-semibold">
                          {dep.doc_no}
                        </TableCell>
                        <TableCell>
                          {dep.document_date
                            ? new Date(dep.document_date).toLocaleDateString(
                                "th-TH",
                              )
                            : "—"}
                        </TableCell>
                        <TableCell className="text-right text-slate-500">
                          {dep.grand_total.toLocaleString("th-TH", {
                            minimumFractionDigits: 2,
                          })}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-emerald-700">
                          {dep.remaining_balance.toLocaleString("th-TH", {
                            minimumFractionDigits: 2,
                          })}
                        </TableCell>
                        <TableCell className="text-right">
                          <Input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0"
                            max={dep.remaining_balance}
                            className={
                              overLimit
                                ? "ml-auto h-9 w-32 border-red-300 text-right"
                                : "ml-auto h-9 w-32 text-right"
                            }
                            value={raw ?? ""}
                            onChange={(e) => {
                              const next = {
                                ...depositAmounts,
                                [dep.id]: e.target.value,
                              };
                              setDepositAmounts(next);
                              syncNetCashFromSummary(
                                buildSummary(lines, currentDepositTotal(next)),
                              );
                            }}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-600">
              <span>
                เลือกมัดจำ {selectedDepositCount}/{availableDeposits.length} ใบ
              </span>
              <span>
                รวมมัดจำที่ใช้:{" "}
                <strong className="text-emerald-800">
                  ฿
                  {depositTotal.toLocaleString("th-TH", {
                    minimumFractionDigits: 2,
                  })}
                </strong>
              </span>
            </div>
          </div>
        ) : null}

        <div className="space-y-4 rounded-lg border border-blue-200 bg-white p-4">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              4. รายละเอียดการชำระเงิน (Payment Details)
            </h3>
            <p className="text-sm text-slate-500">
              ระบุวันที่รับ บัญชี/เงินสด เลขอ้างอิง และแนบสลิปโอนเงิน
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="payment_date">
                วันที่รับเงิน (Payment Date){" "}
                <span className="text-red-500">*</span>
              </Label>
              <Input
                id="payment_date"
                name="payment_date"
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="payment_time">
                เวลาที่โอน/รับเงิน (Time){" "}
                <span className="text-red-500">*</span>
              </Label>
              <Input
                id="payment_time"
                name="payment_time"
                type="time"
                required
                value={paymentTime}
                onChange={(e) => setPaymentTime(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="bank_account_id">
                บัญชีรับเงิน / เงินสด{" "}
                <span className="text-red-500">*</span>
              </Label>
              <select
                id="bank_account_id"
                name="bank_account_id"
                required
                value={bankAccountId}
                onChange={(e) => setBankAccountId(e.target.value)}
                className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm outline-none focus-visible:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500/20"
              >
                <option value="CASH">เงินสด (Cash)</option>
                {activeBanks.map((bank) => (
                  <option key={bank.id} value={bank.id}>
                    {bank.bank_name} · {bank.account_no}
                  </option>
                ))}
              </select>
              {activeBanks.length === 0 ? (
                <p className="text-xs text-amber-700">
                  ยังไม่มีสมุดบัญชี — ใช้เงินสดได้ หรือไปเพิ่มที่เมนูสมุดบัญชีธนาคาร
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="reference_no">Reference / Cheque No.</Label>
              <Input
                id="reference_no"
                name="reference_no"
                placeholder="เลขสลิป / เลขเช็ค"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="slip_file">
              อัปโหลดสลิปโอนเงิน (Slip Attachment)
            </Label>
            <div className="flex flex-col gap-2 rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3 text-sm text-slate-600">
                <FileUp className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
                <div>
                  <p className="font-medium text-slate-800">
                    แนบไฟล์รูปภาพ หรือ PDF (สูงสุด 10MB)
                  </p>
                  <p className="text-xs text-slate-500">
                    {slipFile
                      ? `เลือกแล้ว: ${slipFile.name}`
                      : "ยังไม่ได้เลือกไฟล์ — ไม่บังคับ แต่แนะนำให้แนบหลักฐาน"}
                  </p>
                </div>
              </div>
              <Input
                id="slip_file"
                name="slip_file"
                type="file"
                accept="image/*,application/pdf,.pdf"
                className="max-w-xs cursor-pointer bg-white"
                onChange={(e) => void handleSlipChange(e.target.files)}
              />
            </div>
          </div>
        </div>

        {netCashNegative ? (
          <Alert variant="destructive">
            <AlertCircle className="mb-1 h-4 w-4" />
            <AlertTitle>ไม่สามารถบันทึกได้</AlertTitle>
            <AlertDescription>{netCashMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex justify-end border-t border-slate-100 pt-4">
          <Button
            type="submit"
            size="lg"
            disabled={isSubmitting || !canSubmit}
            className="h-12 gap-2 bg-blue-600 px-8 text-base font-semibold shadow-md hover:bg-blue-700 disabled:opacity-50"
          >
            <CheckCircle2 className="h-5 w-5" />
            {isSubmitting
              ? "กำลังบันทึก..."
              : "ยืนยันการชำระเงิน (Submit Payment)"}
          </Button>
        </div>
      </form>
      )}
    </div>
  );
}
