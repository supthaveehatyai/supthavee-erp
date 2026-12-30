"use client";

import { useState, useTransition } from "react";
import { Loader2, Receipt } from "lucide-react";
import { toast } from "sonner";
import { issueReceiptForTaxInvoice } from "@/lib/actions/sales-receipt-actions";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

function getBangkokTodayIso(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function resolveDefaultReceiptDate(defaultReceiptDate?: string | null): string {
  const raw = defaultReceiptDate?.trim() ?? "";
  if (raw && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return getBangkokTodayIso();
}

export function IssueSalesReceiptButton({
  documentId,
  sourceDocNo,
  defaultReceiptDate,
  settledAmount,
  whtAmount,
  netReceivedAmount,
}: {
  documentId: string;
  sourceDocNo?: string;
  defaultReceiptDate?: string | null;
  settledAmount?: number;
  whtAmount?: number;
  netReceivedAmount?: number;
}) {
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [receiptDate, setReceiptDate] = useState(() => resolveDefaultReceiptDate(defaultReceiptDate));
  const prefilledFromPaymentDate = Boolean(
    defaultReceiptDate && /^\d{4}-\d{2}-\d{2}/.test(defaultReceiptDate.trim()),
  );

  function openDialog() {
    if (pending) return;
    setReceiptDate(resolveDefaultReceiptDate(defaultReceiptDate));
    setOpen(true);
  }

  function confirmIssue() {
    if (pending || !/^\d{4}-\d{2}-\d{2}$/.test(receiptDate)) return;
    startTransition(async () => {
      const result = await issueReceiptForTaxInvoice({
        sourceDocumentId: documentId,
        receiptDate,
      });
      if (result.error || !result.data?.doc_no) {
        toast.error(result.error ?? "ออกใบเสร็จรับเงินไม่สำเร็จ");
        return;
      }
      window.location.assign(`/sales/${encodeURIComponent(result.data.doc_no)}`);
    });
  }

  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={openDialog}
        className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-60"
      >
        {pending ? <Loader2 className="size-4 animate-spin" /> : <Receipt className="size-4" />}
        🧾 ออกใบเสร็จรับเงิน (REC)
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              ออกใบเสร็จรับเงิน (REC){sourceDocNo ? ` · ${sourceDocNo}` : ""}
            </DialogTitle>
            <DialogDescription>
              ตรวจสอบวันที่รับเงินจริงสำหรับออกเลขที่ใบเสร็จรับเงิน (REC-YYMM-XXXX)
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1.5 text-sm">
              <span className="font-medium text-slate-700">วันที่ใบเสร็จรับเงิน</span>
              <Input
                type="date"
                value={receiptDate}
                onChange={(e) => setReceiptDate(e.target.value)}
                disabled={pending}
              />
            </label>
            <p className="text-xs text-slate-500">
              {prefilledFromPaymentDate
                ? "ดึงจากวันที่รับชำระของบิล"
                : "ใช้วันที่ปัจจุบัน"}
            </p>
            {typeof settledAmount === "number" ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span>มูลค่าบิลที่ตัดชำระ</span>
                  <span>{formatMoney(settledAmount)} ฿</span>
                </div>
                {(whtAmount ?? 0) > 0.005 ? (
                  <div className="flex items-center justify-between gap-3 text-rose-700 font-medium">
                    <span>หักภาษี ณ ที่จ่าย</span>
                    <span>−{formatMoney(whtAmount ?? 0)} ฿</span>
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-3 font-bold text-emerald-700">
                  <span>ยอดรับชำระสุทธิ</span>
                  <span>
                    {formatMoney(
                      netReceivedAmount ?? Math.max(0, settledAmount - (whtAmount ?? 0)),
                    )}{" "}
                    ฿
                  </span>
                </div>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <button
              type="button"
              disabled={pending}
              onClick={() => setOpen(false)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={pending || !/^\d{4}-\d{2}-\d{2}$/.test(receiptDate)}
              onClick={confirmIssue}
              className="rounded-xl bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              ยืนยันออกใบเสร็จ (REC)
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
