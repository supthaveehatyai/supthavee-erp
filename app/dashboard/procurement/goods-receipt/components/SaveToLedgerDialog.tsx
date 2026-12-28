"use client";

/**
 * "Save to Ledger" confirmation dialog — the last checkpoint before
 * `saveGoodsReceiptToLedger` writes `doc_headers`/`doc_details` +
 * Phase 4 `documents` + `inventory_ledger`.
 *
 * Zero Client-Side Fetching: the only network call this component makes is
 * `checkDuplicateInvoice` (a Server Action).
 */

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, PackageCheck } from "lucide-react";
import { checkDuplicateInvoice } from "@/lib/actions/receipt";
import { loadVendorUsesTemporaryBill } from "@/lib/actions/vendor-tax-invoice";
import type { GoodsReceiptDocType } from "@/lib/constants/document";
import { VAT_OPTIONS } from "@/lib/constants/accounting";
import type { VatCalculationType } from "@/lib/utils/document-summary";
import {
  isNonVatPurchaseContext,
  suggestReceiptTaxInvoiceStatus,
  type ReceiptTaxInvoiceChoice,
} from "@/lib/utils/tax-invoice-status";
import { TaxInvoiceStatusPicker } from "@/components/procurement/tax-invoice-status-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  computeReceiptFinancialSnapshot,
  type VendorCalcMode,
} from "@/lib/utils/vendor-calc-mode";
import { type FreightTaxMode } from "@/lib/utils/dual-freight";
import { numberToThaiBaht } from "@/lib/utils/thai-baht-text";
import type {
  BillRoundingTaxTreatment,
  BillTotalRoundingRule,
  UnitPriceRoundingRule,
} from "@/lib/utils/pricing";
import type { VendorCalcLineInput } from "@/lib/utils/vendor-calc-mode";

export type SaveToLedgerConfirmPayload = {
  docNumber: string;
  docDate: string;
  billDiscountText: string;
  docType: GoodsReceiptDocType;
  vatType: VatCalculationType;
  taxInvoiceStatus: ReceiptTaxInvoiceChoice;
  rememberVendorDefaults?: boolean;
};

export type SaveToLedgerPreviewContext = {
  lines: VendorCalcLineInput[];
  manualLineTotals: { id: string; isFoc: boolean; manual: boolean; totalAmount: number }[];
  calcMode: VendorCalcMode;
  unitRoundingRule: UnitPriceRoundingRule;
  pennyDelta: number;
  originFreight: number;
  freightTaxMode: FreightTaxMode;
  destFreight: number;
  receivedQtyLabel: string;
  billRoundingRule: BillTotalRoundingRule;
  billRoundingTaxTreatment: BillRoundingTaxTreatment;
  manualPayableDelta?: number;
  manualVatAmount?: number | null;
};

export type SaveToLedgerDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendorId: string;
  vendorName?: string | null;
  vendorUsesTemporaryBill?: boolean;
  initialDocNumber: string;
  initialDocDate: string;
  initialBillDiscountText: string;
  /** AI-suggested document type (human can override). */
  initialDocType?: GoodsReceiptDocType;
  /** AI-suggested VAT type (human can override). */
  initialVatType?: VatCalculationType;
  initialTaxInvoiceStatus?: ReceiptTaxInvoiceChoice;
  suggestedTaxableVatType?: VatCalculationType;
  previewContext?: SaveToLedgerPreviewContext;
  onSyncSelection?: (next: {
    docType: GoodsReceiptDocType;
    vatType: VatCalculationType;
    taxInvoiceStatus: ReceiptTaxInvoiceChoice;
  }) => void;
  matchedCount: number;
  isSaving: boolean;
  onConfirm: (payload: SaveToLedgerConfirmPayload) => void;
};

const selectClassName = cn(
  "flex h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 shadow-sm outline-none transition",
  "focus:border-blue-400 focus:ring-2 focus:ring-blue-100",
  "disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400",
);

const DOC_TYPE_OPTIONS: { value: GoodsReceiptDocType; label: string }[] = [
  {
    value: "AP_TAX",
    label: "ใบส่งของ/ใบกำกับภาษี (ตั้งหนี้) — AP_TAX",
  },
  {
    value: "AP_INV",
    label: "ใบส่งของ/บิลธรรมดา (ตั้งหนี้ Non-VAT) — AP_INV",
  },
  {
    value: "AP_CASH",
    label: "บิลเงินสด/ใบกำกับภาษี (จ่ายทันที) — AP_CASH",
  },
];

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function SaveToLedgerDialog({
  open,
  onOpenChange,
  vendorId,
  vendorName = "",
  vendorUsesTemporaryBill = false,
  initialDocNumber,
  initialDocDate,
  initialBillDiscountText,
  initialDocType = "AP_TAX",
  initialVatType = "NONE",
  initialTaxInvoiceStatus = "TAX_READY",
  suggestedTaxableVatType = "EXCLUSIVE",
  previewContext,
  onSyncSelection,
  matchedCount,
  isSaving,
  onConfirm,
}: SaveToLedgerDialogProps) {
  const [docNumber, setDocNumber] = useState(initialDocNumber);
  const [docDate, setDocDate] = useState(initialDocDate);
  const [billDiscountText, setBillDiscountText] = useState(initialBillDiscountText);
  const [docType, setDocType] = useState<GoodsReceiptDocType>(
    initialDocType === "AP_TAX" ||
      initialDocType === "AP_INV" ||
      initialDocType === "AP_CASH"
      ? initialDocType
      : "AP_TAX",
  );
  const [vatType, setVatType] = useState<VatCalculationType>(initialVatType);
  const [taxInvoiceStatus, setTaxInvoiceStatus] = useState<ReceiptTaxInvoiceChoice>(initialTaxInvoiceStatus);
  const [taxStatusLocked, setTaxStatusLocked] = useState(false);
  const [rememberVendorDefaults, setRememberVendorDefaults] = useState(false);
  const [loadedTemporaryBill, setLoadedTemporaryBill] = useState(vendorUsesTemporaryBill);
  const [loadedDefaultStatus, setLoadedDefaultStatus] = useState<string | null>(null);
  const [vendorTaxTier, setVendorTaxTier] = useState<string | null>(null);
  const temporaryBillVendor = vendorUsesTemporaryBill || loadedTemporaryBill;

  const [duplicateCheck, setDuplicateCheck] = useState<{
    isDuplicate: boolean;
    isChecking: boolean;
    voidedDocNo: string | null;
  }>({ isDuplicate: false, isChecking: false, voidedDocNo: null });

  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setDocNumber(initialDocNumber);
      setDocDate(initialDocDate);
      setBillDiscountText(initialBillDiscountText);
      setDocType(
        initialDocType === "AP_TAX" ||
          initialDocType === "AP_INV" ||
          initialDocType === "AP_CASH"
          ? initialDocType
          : "AP_TAX",
      );
      setVatType(initialVatType);
      setTaxStatusLocked(true);
      setRememberVendorDefaults(false);
      setVendorTaxTier(null);
      setTaxInvoiceStatus(initialTaxInvoiceStatus);
    }
  }

  useEffect(() => {
    if (!open) return;

    const trimmedDocNumber = docNumber.trim();
    const trimmedDocDate = docDate.trim();
    if (!vendorId || !trimmedDocNumber || !trimmedDocDate) {
      setDuplicateCheck({ isDuplicate: false, isChecking: false, voidedDocNo: null });
      return;
    }

    let cancelled = false;
    setDuplicateCheck((current) => ({ ...current, isChecking: true }));

    const timer = setTimeout(() => {
      void checkDuplicateInvoice(vendorId, trimmedDocNumber, trimmedDocDate).then(
        (result) => {
          if (cancelled) return;
          if (result.error) {
            setDuplicateCheck({ isDuplicate: false, isChecking: false, voidedDocNo: null });
            return;
          }
          setDuplicateCheck({
            isDuplicate: result.isDuplicate,
            isChecking: false,
            voidedDocNo: result.voidedDocNo,
          });
        },
      );
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, vendorId, docNumber, docDate]);

  useEffect(() => {
    if (!open || !vendorId) return;
    let cancelled = false;
    void loadVendorUsesTemporaryBill(vendorId).then((result) => {
      if (cancelled) return;
      setLoadedTemporaryBill(result.usesTemporaryBill);
      setLoadedDefaultStatus(result.defaultTaxInvoiceStatus);
      setVendorTaxTier(result.vendorTaxTier);
    });
    return () => {
      cancelled = true;
    };
  }, [open, vendorId]);

  const vendorTierLocked =
    vendorTaxTier === "INDIVIDUAL_ID_1_2" || vendorTaxTier === "INTERNAL_NO_ID_1_3";
  const nonVatPurchase = isNonVatPurchaseContext({
    docType,
    vendorTaxTier,
  });

  useEffect(() => {
    if (!open) return;
    if (vendorTierLocked && docType !== "AP_INV") setDocType("AP_INV");
    if ((vendorTierLocked || docType === "AP_INV") && vatType !== "NONE") setVatType("NONE");
  }, [open, vendorTierLocked, docType, vatType]);

  useEffect(() => {
    if (!open) return;
    if (nonVatPurchase) {
      setTaxInvoiceStatus("TAX_READY");
      return;
    }
    if (taxStatusLocked) return;
    setTaxInvoiceStatus(
      suggestReceiptTaxInvoiceStatus({
        referenceNo: docNumber,
        vendorName,
        vendorUsesTemporaryBill: temporaryBillVendor,
        defaultTaxInvoiceStatus: loadedDefaultStatus,
      }),
    );
  }, [
    open,
    nonVatPurchase,
    docNumber,
    vendorName,
    temporaryBillVendor,
    loadedDefaultStatus,
    taxStatusLocked,
  ]);

  const preview = useMemo(() => {
    if (!previewContext) return null;
    const snapshotVatType = vendorTierLocked || docType === "AP_INV" ? "NONE" : vatType;
    const snapshot = computeReceiptFinancialSnapshot({
      lines: previewContext.lines,
      manualLineTotals: previewContext.manualLineTotals,
      billDiscountText,
      calcMode: previewContext.calcMode,
      unitRoundingRule: previewContext.unitRoundingRule,
      billRoundingRule: previewContext.billRoundingRule,
      billRoundingTaxTreatment: previewContext.billRoundingTaxTreatment,
      manualPennyDelta: previewContext.pennyDelta,
      manualPayableDelta: previewContext.manualPayableDelta,
      manualVatAmount: vatType === "EXCLUSIVE" ? previewContext.manualVatAmount : null,
      originFreight: previewContext.originFreight,
      freightTaxMode: previewContext.freightTaxMode,
      destFreight: previewContext.destFreight,
      vatType: snapshotVatType === "INCLUSIVE" || snapshotVatType === "EXCLUSIVE" ? snapshotVatType : "NONE",
    });
    return {
      tas2: snapshot.goodsExVatTotal,
      preVat: snapshot.preVatAmount,
      vatAmount: snapshot.vatAmount,
      grandTotal: snapshot.grandTotal,
      unroundedGrandTotal: snapshot.unroundedGrandTotal,
      roundingGap: snapshot.totalRoundingGap,
      taxTreatment: previewContext.billRoundingTaxTreatment,
      billRoundingRule: previewContext.billRoundingRule,
      destFreight: previewContext.destFreight,
      qtyLabel: previewContext.receivedQtyLabel,
    };
  }, [previewContext, billDiscountText, vatType, docType, vendorTierLocked]);

  const isDuplicate = duplicateCheck.isDuplicate;
  const canConfirm =
    !isSaving &&
    !duplicateCheck.isChecking &&
    !isDuplicate &&
    docNumber.trim().length > 0 &&
    docDate.trim().length > 0;

  function syncSelection(
    nextDocType: GoodsReceiptDocType,
    nextVatType: VatCalculationType,
    nextStatus: ReceiptTaxInvoiceChoice,
  ) {
    onSyncSelection?.({
      docType: nextDocType,
      vatType: nextVatType,
      taxInvoiceStatus: nextStatus,
    });
  }

  function handleDocTypeChange(nextDocType: GoodsReceiptDocType) {
    let nextVatType = vatType;
    let nextStatus = taxInvoiceStatus;
    if (nextDocType === "AP_INV") {
      nextVatType = "NONE";
      nextStatus = "TAX_READY";
    } else if (docType === "AP_INV" && vatType === "NONE") {
      nextVatType = suggestedTaxableVatType === "NONE" ? "EXCLUSIVE" : suggestedTaxableVatType;
    }
    setDocType(nextDocType);
    setVatType(nextVatType);
    setTaxInvoiceStatus(nextStatus);
    syncSelection(nextDocType, nextVatType, nextStatus);
  }

  function handleVatTypeChange(nextVatType: VatCalculationType) {
    setVatType(nextVatType);
    syncSelection(docType, nextVatType, taxInvoiceStatus);
  }

  function handleConfirm() {
    if (!canConfirm) return;
    onConfirm({
      docNumber: docNumber.trim(),
      docDate: docDate.trim(),
      billDiscountText: billDiscountText.trim(),
      docType: vendorTierLocked ? "AP_INV" : docType,
      vatType: vendorTierLocked || docType === "AP_INV" ? "NONE" : vatType,
      taxInvoiceStatus: nonVatPurchase ? "TAX_READY" : taxInvoiceStatus,
      rememberVendorDefaults: !vendorTierLocked && rememberVendorDefaults,
    });
  }

  const vatBadge =
    vatType === "NONE"
      ? "0% Non-VAT"
      : taxInvoiceStatus === "PENDING_TAX_INVOICE"
        ? "🟠 พักรอใบกำกับภาษีตัวจริง 7%"
        : "🟢 ภาษีซื้อพร้อมยื่น 7%";

  return (
    <Dialog open={open} onOpenChange={(next) => !isSaving && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>บันทึกรับสินค้าเข้าคลัง (Save to Ledger)</DialogTitle>
          <DialogDescription>
            ตรวจสอบเลขที่ / วันที่ / ประเภทเอกสารและภาษีก่อนบันทึก — ค่าเริ่มต้นมาจาก AI
            (แก้ไขได้หากอ่านพลาด) · {matchedCount.toLocaleString("th-TH")} รายการที่จับคู่แล้วจะถูกบันทึกเข้าคลัง
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="save-ledger-doc-number">เลขที่เอกสารอ้างอิง</Label>
            <Input
              id="save-ledger-doc-number"
              value={docNumber}
              onChange={(e) => setDocNumber(e.target.value)}
              placeholder="เช่น INV-24011234"
              disabled={isSaving}
              className={isDuplicate ? "border-red-400 focus-visible:ring-red-400" : ""}
              autoFocus
            />
          </div>
          <div>
            <Label htmlFor="save-ledger-doc-date">วันที่เอกสาร</Label>
            <Input
              id="save-ledger-doc-date"
              type="date"
              value={docDate}
              onChange={(e) => setDocDate(e.target.value)}
              disabled={isSaving}
              className={isDuplicate ? "border-red-400 focus-visible:ring-red-400" : ""}
            />
          </div>
        </div>

        <div className="mt-3">
          {nonVatPurchase ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
              ✅ เอกสาร Non-VAT (ตั้งหนี้และรับเข้าคลังตาม TAS 2 ทันที ไม่ต้องรอใบกำกับภาษีซื้อ)
            </p>
          ) : (
            <TaxInvoiceStatusPicker
              value={taxInvoiceStatus}
              disabled={isSaving}
              onChange={(next) => {
                setTaxStatusLocked(true);
                setTaxInvoiceStatus(next);
                syncSelection(docType, vatType, next);
              }}
            />
          )}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="save-ledger-doc-type">ประเภทเอกสาร (Document Type)</Label>
            <select
              id="save-ledger-doc-type"
              value={docType}
              onChange={(e) => handleDocTypeChange(e.target.value as GoodsReceiptDocType)}
              disabled={isSaving || vendorTierLocked}
              className={selectClassName}
            >
              {DOC_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="save-ledger-vat-type">ประเภทภาษี (VAT Type)</Label>
            <select
              id="save-ledger-vat-type"
              value={vatType}
              onChange={(e) => handleVatTypeChange(e.target.value as VatCalculationType)}
              disabled={isSaving || vendorTierLocked || docType === "AP_INV"}
              className={selectClassName}
            >
              {VAT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-3">
          <Label htmlFor="save-ledger-bill-discount">ส่วนลดท้ายบิล (%, บาท)</Label>
          <Input
            id="save-ledger-bill-discount"
            value={billDiscountText}
            onChange={(e) => setBillDiscountText(e.target.value)}
            placeholder="เช่น 40%, 1500"
            disabled={isSaving}
          />
          <p className="mt-1 text-[11px] text-slate-400">
            เช่น 40%, 1500 — ระบบจะกระจายส่วนลดนี้ลงทุกรายการตามสัดส่วนมูลค่า
            {vatType === "INCLUSIVE"
              ? " (โหมดรวมภาษี: ถอด VAT 7% ออกก่อนคำนวณต้นทุน LPP)"
              : ""}
          </p>
        </div>

        {preview ? (
          <div className="mt-3 space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm">
            <p className="text-xs font-semibold text-slate-700">สรุปยอดบันทึกบัญชีและยอดชำระผู้ขาย (Live Financial & TAS 2 Preview)</p>
            <div className="flex items-start justify-between gap-3">
              <span className="text-slate-600">มูลค่าต้นทุนสินค้าเข้าคลัง (TAS 2 · ก่อน VAT) · {preview.qtyLabel}</span>
              <span className="font-mono font-semibold tabular-nums">฿{formatMoney(preview.tas2)}</span>
            </div>
            <div className="flex items-start justify-between gap-3">
              <span className="text-slate-600">ฐานภาษีก่อน VAT</span>
              <span className="font-mono font-semibold tabular-nums">฿{formatMoney(preview.preVat)}</span>
            </div>
            <div className="flex items-start justify-between gap-3">
              <span className="text-slate-600">ภาษีมูลค่าเพิ่ม (VAT) · {vatBadge}</span>
              <span className="font-mono font-semibold tabular-nums">฿{formatMoney(preview.vatAmount)}</span>
            </div>
            {Math.abs(preview.roundingGap) >= 0.005 ? (
              <div className="flex items-start justify-between gap-3 text-orange-700">
                <span>
                  {preview.taxTreatment === "PAYABLE_ONLY"
                    ? "ส่วนต่างปัดเศษท้ายบิล (ปัดเฉพาะยอดจ่ายสุทธิ)"
                    : "ส่วนต่างปัดเศษท้ายบิล (รวมในฐานภาษี/ต้นทุนแล้ว)"}
                  {` · จาก ฿${formatMoney(preview.unroundedGrandTotal)}`}
                </span>
                <span className="font-mono font-semibold tabular-nums text-emerald-800">
                  {preview.roundingGap > 0 ? "+" : ""}฿{formatMoney(preview.roundingGap)}
                </span>
              </div>
            ) : null}
            <div className="flex items-start justify-between gap-3 border-t border-slate-200 pt-2">
              <span className="font-semibold text-emerald-800">ยอดสุทธิตั้งหนี้เจ้าหนี้ผู้ขาย (Grand Total AP)</span>
              <span className="font-mono text-lg font-bold tabular-nums text-emerald-800">฿{formatMoney(preview.grandTotal)}</span>
            </div>
            <p className="text-right text-[11px] text-slate-500">({numberToThaiBaht(preview.grandTotal)})</p>
            {preview.destFreight > 0 ? (
              <p className="text-[11px] text-slate-500">ค่าขนส่งปลายทาง ฿{formatMoney(preview.destFreight)} จ่ายแยกให้ขนส่ง ไม่รวมในหนี้ผู้ขาย</p>
            ) : null}
          </div>
        ) : null}

        {!vendorTierLocked ? (
          <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={rememberVendorDefaults}
              onChange={(event) => setRememberVendorDefaults(event.target.checked)}
              disabled={isSaving}
            />
            📌 จำประเภทเอกสารและโหมดภาษีนี้ไว้เป็นค่าเริ่มต้นของผู้ขายรายนี้
          </label>
        ) : null}

        {isDuplicate && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-red-700">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            <span>⚠️ บิลเลขที่และวันที่นี้ ถูกบันทึกเข้าระบบแล้ว</span>
          </div>
        )}
        {!isDuplicate && duplicateCheck.voidedDocNo ? (
          <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sm font-medium text-sky-800">
            ℹ️ พบบิลเลขที่นี้ที่ถูกยกเลิกไปแล้ว ({duplicateCheck.voidedDocNo}) ระบบพร้อมออกเอกสารใบใหม่ทดแทน
          </div>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isSaving}
            onClick={() => onOpenChange(false)}
          >
            ยกเลิก
          </Button>
          <Button
            type="button"
            className="bg-emerald-600 hover:bg-emerald-700 focus-visible:ring-emerald-500"
            disabled={!canConfirm}
            onClick={handleConfirm}
          >
            {isSaving ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <PackageCheck className="size-4" aria-hidden />
            )}
            {isSaving ? "กำลังบันทึก..." : "ยืนยันบันทึก"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
