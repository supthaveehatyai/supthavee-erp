"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { HandCoins, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  applyCustomerDepositToOrderAction,
  createDepositDocument,
  listAvailableCustomerDepositsAction,
} from "@/app/actions/finance/deposit-actions";
import { UnlinkOrderDepositButton } from "@/components/sales/unlink-order-deposit-button";
import type { AvailableCustomerDeposit } from "@/types/deposit";
import type { LinkedDepositReceipt } from "@/types/document";
import { parseTransferSlipOcr } from "@/lib/actions/sales-ocr-actions";
import { PaymentChannelPicker } from "@/components/finance/payment-channel-picker";
import {
  bankAccountDisplay,
  initialBankAccountId,
  paymentChannelLabel,
  resolveSlipBankAccount,
  selectedBankAccount,
  type ActiveBankAccount,
  type PaymentChannel,
} from "@/lib/finance/payment-channel";
import { formatBuddhistSlash } from "@/lib/utils/deposit-note";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  calculateDocumentSummary,
  type VatCalculationType,
} from "@/lib/utils/document-summary";

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function chunkStep(value: number): number {
  return value >= 10000 ? 1000 : 100;
}

function roundDownChunk(value: number): number {
  const step = chunkStep(value);
  return Math.floor(value / step) * step;
}

function roundUpChunk(value: number): number {
  const step = chunkStep(value);
  const down = roundDownChunk(value);
  return Math.abs(down - value) < 0.001 ? value : down + step;
}

function monthKey(value: string): string {
  return value.trim().slice(0, 7);
}

function isoDate(value: string | null | undefined): string {
  const text = String(value ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

export function ReceiveDepositDialog({
  documentId,
  docNo,
  contactId,
  customerName,
  orderTotal,
  salesChannel,
  bankAccounts = [],
  docDate = "",
  lastPaymentDate = null,
  existingDepositDeducted = 0,
  paidAmount = 0,
  linkedDeposits = [],
  lockedByChildInvoice = false,
}: {
  documentId: string;
  docNo: string;
  contactId: string;
  customerName: string;
  orderTotal: number;
  salesChannel?: string | null;
  bankAccounts?: ActiveBankAccount[];
  docDate?: string;
  lastPaymentDate?: string | null;
  existingDepositDeducted?: number;
  paidAmount?: number;
  linkedDeposits?: LinkedDepositReceipt[];
  lockedByChildInvoice?: boolean;
}) {
  const router = useRouter();
  const sourceDocDate = isoDate(docDate);
  const defaultPaymentDate = isoDate(lastPaymentDate) || sourceDocDate;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [vatType, setVatType] = useState<VatCalculationType>("INCLUSIVE");
  const [documentDate, setDocumentDate] = useState(
    () => defaultPaymentDate || new Date().toISOString().slice(0, 10),
  );
  const paymentMonthDiffers =
    Boolean(sourceDocDate) &&
    Boolean(documentDate) &&
    monthKey(documentDate) !== monthKey(sourceDocDate);
  const [paymentChannel, setPaymentChannel] = useState<PaymentChannel>("COMPANY_BANK");
  const [bankAccountId, setBankAccountId] = useState<string | null>(() =>
    initialBankAccountId(bankAccounts, "COMPANY_BANK"),
  );
  const [referenceNo, setReferenceNo] = useState("");
  const [slipFile, setSlipFile] = useState<File | null>(null);
  const [isReadingSlip, setIsReadingSlip] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [availableDeposits, setAvailableDeposits] = useState<AvailableCustomerDeposit[]>([]);
  const [tab, setTab] = useState<"link" | "new">("new");
  const [selectedDepositId, setSelectedDepositId] = useState("");
  const [applyAmount, setApplyAmount] = useState("");
  const orderRemainingCap = Math.max(0, orderTotal - existingDepositDeducted - Math.max(0, paidAmount - existingDepositDeducted));

  const half = Math.round(Math.max(0, orderTotal) * 50) / 100;
  const summary = useMemo(() => {
    const raw = Number(amount);
    const lineAmount = Number.isFinite(raw) && raw > 0 ? raw : 0;
    return calculateDocumentSummary({
      lineTotals: [lineAmount],
      vatType,
      vatRate: vatType === "NONE" ? 0 : 7,
    });
  }, [amount, vatType]);

  function choose(value: number) {
    setAmount(value > 0 ? value.toFixed(2) : "");
  }

  async function readSlip(file: File | null) {
    if (!file || file.size <= 0) {
      setSlipFile(null);
      return;
    }
    setSlipFile(file);
    setIsReadingSlip(true);
    try {
      const formData = new FormData();
      formData.set("file", file);
      const result = await parseTransferSlipOcr(formData);
      if (result.error || !result.data) {
        toast.error(result.error ?? "อ่านสลิปไม่สำเร็จ");
        return;
      }
      if (result.data.doc_date) {
        setDocumentDate(result.data.doc_date);
        toast.success(
          `ดึงวันที่โอนจากสลิป: ${formatBuddhistSlash(result.data.doc_date)} อัตโนมัติ`,
        );
      }
      if (result.data.reference_no) setReferenceNo(result.data.reference_no);
      if (result.data.amount && !(Number(amount) > 0)) {
        setAmount(result.data.amount.toFixed(2));
      }
      const payee = resolveSlipBankAccount(
        bankAccounts,
        result.data.payee_name,
        result.data.payee_account,
      );
      if (payee) {
        setPaymentChannel(payee.channel);
        setBankAccountId(
          payee.bankAccountId ?? initialBankAccountId(bankAccounts, payee.channel),
        );
        toast.message(payee.notice);
      }
    } finally {
      setIsReadingSlip(false);
    }
  }

  useEffect(() => {
    if (!contactId) {
      setAvailableDeposits([]);
      return;
    }
    let active = true;
    void listAvailableCustomerDepositsAction(contactId).then((loaded) => {
      if (!active) return;
      setAvailableDeposits(loaded.data);
    });
    return () => {
      active = false;
    };
  }, [contactId]);

  const selectedDeposit = availableDeposits.find((row) => row.id === selectedDepositId) ?? null;
  const applyCap = selectedDeposit ? Math.min(selectedDeposit.available_amount, orderRemainingCap) : 0;
  const applyGross = Math.min(applyCap, Math.max(0, Number(applyAmount) || 0));
  const applyRatio = selectedDeposit && selectedDeposit.grand_total > 0 ? applyGross / selectedDeposit.grand_total : 0;
  const applyNet = Math.round((selectedDeposit?.net_before_vat ?? 0) * applyRatio * 100) / 100;
  const applyVat = Math.round((selectedDeposit?.vat_amount ?? 0) * applyRatio * 100) / 100;

  function openDialog() {
    setTab(availableDeposits.length > 0 ? "link" : "new");
    setOpen(true);
  }

  function applyExisting() {
    if (!selectedDeposit) {
      toast.error("เลือกใบมัดจำที่ต้องการใช้");
      return;
    }
    if (applyGross <= 0) {
      toast.error("ระบุยอดมัดจำที่ต้องการนำมาหัก");
      return;
    }
    startTransition(async () => {
      const result = await applyCustomerDepositToOrderAction({
        soDocumentId: documentId,
        depositId: selectedDeposit.id,
        amount: applyGross,
      });
      if (!result.success) {
        toast.error(result.error ?? "ผูกมัดจำไม่สำเร็จ");
        return;
      }
      toast.success(`ดึง ${selectedDeposit.doc_no} มาหัก ${formatMoney(applyGross)} ฿ แล้ว`);
      setOpen(false);
      setApplyAmount("");
      router.refresh();
    });
  }

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !isPending) setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, isPending]);

  function handleSubmit() {
    const raw = Number(amount);
    if (!Number.isFinite(raw) || raw <= 0) {
      toast.error("กรุณาระบุยอดเงินมัดจำ");
      return;
    }
    const formData = new FormData();
    formData.set("doc_type", "DEP_IN");
    formData.set("contact_id", contactId);
    formData.set("document_date", documentDate);
    formData.set("amount", raw.toFixed(2));
    formData.set("vat_type", vatType);
    formData.set("vat_rate", "7");
    formData.set("reference_no", referenceNo.trim());
    const account = selectedBankAccount(bankAccounts, paymentChannel, bankAccountId);
    formData.set("payment_channel", paymentChannel);
    formData.set("bank_account_id", account?.id ?? "");
    formData.set(
      "receiving_bank_label",
      account ? bankAccountDisplay(account) : paymentChannelLabel(paymentChannel),
    );
    formData.set("ref_document_id", documentId);
    formData.set("sales_channel", String(salesChannel ?? "").trim());
    formData.set("mark_paid", "1");
    if (slipFile) formData.set("slip_file", slipFile);

    startTransition(async () => {
      const result = await createDepositDocument(formData);
      if (!result.success) {
        toast.error(result.error ?? "ออกใบมัดจำไม่สำเร็จ");
        return;
      }
      toast.success(`ออกใบมัดจำ ${result.doc_no ?? ""} แล้ว`);
      setOpen(false);
      setAmount("");
      setReferenceNo("");
      setSlipFile(null);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-10 gap-2 border-amber-200 bg-amber-50 font-semibold text-amber-900 hover:bg-amber-100"
        onClick={openDialog}
      >
        <HandCoins className="size-4" />
        {availableDeposits.length > 0
          ? `💰 รับ/ดึงเงินมัดจำ (มีมัดจำรอใช้ ${availableDeposits.length} ใบ)`
          : "💰 รับเงินมัดจำ (ออกใบกำกับภาษีมัดจำ)"}
      </Button>
      {open
        ? createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-3 sm:p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isPending) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="receive-deposit-title"
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b bg-white px-5 py-3.5">
              <h2 id="receive-deposit-title" className="text-base font-semibold text-slate-900">
                รับเงินมัดจำจาก {docNo}
              </h2>
              <button
                type="button"
                aria-label="ปิด"
                disabled={isPending}
                onClick={() => setOpen(false)}
                className="grid size-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-50"
              >
                ✕
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setTab("link")} className={`rounded-lg border px-2 py-2 text-xs font-semibold ${tab === "link" ? "border-amber-400 bg-amber-50 text-amber-900" : "border-slate-200 text-slate-600"}`}>🔗 ใช้ใบมัดจำเดิมของลูกค้า ({availableDeposits.length})</button>
              <button type="button" onClick={() => setTab("new")} className={`rounded-lg border px-2 py-2 text-xs font-semibold ${tab === "new" ? "border-amber-400 bg-amber-50 text-amber-900" : "border-slate-200 text-slate-600"}`}>➕ ออกใบมัดจำรับก้อนใหม่</button>
            </div>
            {tab === "link" ? (
              <div className="space-y-3">
                {availableDeposits.length === 0 ? <p className="text-xs text-slate-500">ลูกค้ารายนี้ไม่มีใบมัดจำคงเหลือ</p> : availableDeposits.map((row) => (
                  <button key={row.id} type="button" onClick={() => { setSelectedDepositId(row.id); setApplyAmount(Math.min(row.available_amount, orderRemainingCap).toFixed(2)); }} className={`block w-full rounded-xl border px-3 py-2 text-left ${selectedDepositId === row.id ? "border-amber-400 bg-amber-50" : "border-slate-200"}`}>
                    <span className="font-semibold">{row.doc_no}</span> · {row.doc_date}<br />
                    เต็ม {formatMoney(row.grand_total)} · ใช้ไป {formatMoney(row.allocated_amount)} · คงเหลือใช้ได้ {formatMoney(row.available_amount)} ฿<br />
                    <span className="text-xs text-slate-500">{row.receiving_bank_label || row.payment_channel || "—"}{row.reference_no ? ` · สลิป ${row.reference_no}` : ""}</span>
                  </button>
                ))}
                <div className="space-y-1.5">
                  <Label htmlFor="apply-deposit-amount">ยอดมัดจำที่ต้องการนำมาหักในใบสั่งขายนี้ (บาท)</Label>
                  <Input id="apply-deposit-amount" inputMode="decimal" value={applyAmount} onChange={(event) => setApplyAmount(event.target.value)} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" onClick={() => setApplyAmount(applyCap.toFixed(2))}>ใช้สูงสุดที่ใช้ได้</Button>
                  <Button type="button" variant="outline" onClick={() => setApplyAmount((Math.round((selectedDeposit?.available_amount ?? 0) * 50) / 100).toFixed(2))}>แบ่งครึ่ง 50% ของมัดจำ</Button>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  หักรอบนี้ {formatMoney(applyGross)} ฿ (ฐาน {formatMoney(applyNet)} + VAT {formatMoney(applyVat)})<br />
                  คงเหลือติดใบ {selectedDeposit?.doc_no ?? "DIN"} {formatMoney(Math.max(0, (selectedDeposit?.available_amount ?? 0) - applyGross))} ฿<br />
                  ยอดคงค้างสุทธิของใบสั่งขายนี้หลังหักมัดจำ {formatMoney(Math.max(0, orderRemainingCap - applyGross))} ฿
                </div>
                {linkedDeposits.length > 0 ? (
                  <div className="space-y-2 border-t pt-2">
                    {linkedDeposits.map((deposit) => (
                      <div key={deposit.id} className="flex items-center justify-between gap-2 text-xs">
                        <span>{deposit.doc_no} · {formatMoney(deposit.grand_total)} ฿</span>
                        {!lockedByChildInvoice ? <UnlinkOrderDepositButton soDocumentId={documentId} depositId={deposit.id} depositDocNo={deposit.doc_no} appliedAmount={deposit.grand_total} /> : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {tab === "new" ? <>
            <p className="text-xs text-slate-500">
              ลูกค้า {customerName} · ออกใบเสร็จรับเงิน/ใบกำกับภาษีมัดจำ (DEP_IN) และผูกกับบิลนี้ทันที
            </p>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              ยอดเอกสาร {formatMoney(orderTotal)} ฿
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => choose(half)}>
                50% พอดี ({formatMoney(half)} ฿)
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => choose(roundDownChunk(half))}
              >
                50% ปัดลงก้อนกลม ({formatMoney(roundDownChunk(half))} ฿)
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => choose(roundUpChunk(half))}
              >
                50% ปัดขึ้นก้อนกลม ({formatMoney(roundUpChunk(half))} ฿)
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="deposit-date">วันที่รับเงินมัดจำ</Label>
                <Input
                  id="deposit-date"
                  type="date"
                  value={documentDate}
                  onChange={(event) => setDocumentDate(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="deposit-amount">ยอดมัดจำก้อนกลม (บาท)</Label>
                <Input
                  id="deposit-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0.00"
                />
              </div>
              {paymentMonthDiffers ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-snug text-amber-800 sm:col-span-2">
                  ⚠️ วันที่รับเงินอยู่ในเดือนที่ต่างจากใบสั่งขายต้นทาง ({sourceDocDate}) — เอกสารภาษีที่ออกตามวันที่นี้จะรันเลขในหมวดเดือนของวันที่รับเงิน
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deposit-vat">ประเภท VAT</Label>
              <select
                id="deposit-vat"
                value={vatType}
                onChange={(event) =>
                  setVatType(event.target.value as VatCalculationType)
                }
                className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
              >
                <option value="INCLUSIVE">
                  INCLUSIVE — รวมภาษีมูลค่าเพิ่ม 7% (VAT ใน)
                </option>
                <option value="EXCLUSIVE">EXCLUSIVE — แยกภาษี (VAT นอก)</option>
                <option value="NONE">NONE — ไม่มี VAT</option>
              </select>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              {vatType === "INCLUSIVE"
                ? `รับโอน ${formatMoney(summary.grand_total)} ฿ = มูลค่าก่อนภาษี ${formatMoney(summary.net_before_vat)} ฿ + VAT ${formatMoney(summary.vat_amount)} ฿`
                : vatType === "EXCLUSIVE"
                  ? `ฐาน ${formatMoney(summary.net_before_vat)} ฿ + VAT ${formatMoney(summary.vat_amount)} ฿ = ยอดรับ ${formatMoney(summary.grand_total)} ฿`
                  : `ยอดมัดจำ ${formatMoney(summary.grand_total)} ฿ (ไม่มี VAT)`}
            </div>
            <PaymentChannelPicker
              value={paymentChannel}
              bankAccountId={bankAccountId}
              accounts={bankAccounts}
              disabled={isPending}
              onChange={(channel, accountId) => {
                setPaymentChannel(channel);
                setBankAccountId(accountId);
              }}
            />
            <div className="space-y-1.5">
              <Label htmlFor="deposit-ref">เลขที่อ้างอิงสลิป</Label>
              <Input
                id="deposit-ref"
                value={referenceNo}
                onChange={(event) => setReferenceNo(event.target.value)}
                placeholder="เช่น เลขอ้างอิงโอน"
              />
            </div>
            <div
              className="space-y-1.5"
              onDragOver={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void readSlip(event.dataTransfer.files?.[0] ?? null);
              }}
            >
              <Label htmlFor="deposit-slip">แนบสลิปโอนเงิน</Label>
              <Input
                id="deposit-slip"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                onChange={(event) => {
                  void readSlip(event.target.files?.[0] ?? null);
                }}
              />
              {isReadingSlip ? (
                <p className="text-xs text-slate-500">กำลังอ่านวันที่และเลขสลิป...</p>
              ) : slipFile ? (
                <p className="text-xs text-slate-500">{slipFile.name}</p>
              ) : null}
            </div>
            </> : null}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-slate-50 px-5 py-3">
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={() => setOpen(false)}
              >
                ยกเลิก
              </Button>
              <Button
                type="button"
                disabled={isPending || isReadingSlip}
                onClick={tab === "link" ? applyExisting : handleSubmit}
                className="bg-amber-600 hover:bg-amber-700"
              >
                {isPending ? <Loader2 className="size-4 animate-spin" /> : null}
                {tab === "link" ? "ยืนยันดึงมัดจำเดิม" : "ยืนยันออกใบมัดจำ"}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )
        : null}
    </>
  );
}
