"use client";

import type { LineItemsTaxConsensus, PurchaseTaxMode } from "@/lib/utils/purchase-tax";
import { formatMixedTaxGroups, purchaseTaxModeLabel } from "@/lib/utils/purchase-tax";

export function MixedTaxConflictBanner({
  consensus,
  confirmed,
  onConfirmedChange,
  showConfirm = true,
  onSelectDocumentTaxMode,
  currentDocumentMode,
}: {
  consensus: LineItemsTaxConsensus;
  confirmed: boolean;
  onConfirmedChange: (checked: boolean) => void;
  showConfirm?: boolean;
  onSelectDocumentTaxMode?: (mode: PurchaseTaxMode) => void;
  currentDocumentMode?: PurchaseTaxMode;
}) {
  const detail = formatMixedTaxGroups(consensus.groups);

  if (consensus.hasMixedTaxConflict) {
    return (
      <div className="mb-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
        <p className="font-semibold leading-relaxed">
          🚨 ตรวจพบสินค้าคนละประเภทภาษีปะปนกันในบิลเดียว! ({detail}) โดยปกติผู้จำหน่ายจะแยกบิลตามประเภทภาษี โปรดตรวจสอบว่าเลือก SKU ผิดรุ่นหรือไม่
        </p>
        <label className="mt-2 flex items-start gap-2 text-xs font-medium">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={confirmed}
            onChange={(event) => onConfirmedChange(event.target.checked)}
          />
          <span>ยืนยันว่าบิลนี้มีสินค้าหลายประเภทภาษีปนกันจริง</span>
        </label>
      </div>
    );
  }

  if (consensus.hasBillingStyleMix) {
    return (
      <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <p className="leading-relaxed">
          ℹ️ รายการในตารางมีค่าตั้งต้นภาษีจากผู้ขายหลักต่างกัน ({detail}) — กรุณาเลือกโหมดภาษีตามหน้าบิลจริงของผู้ขายรายนี้ และตรวจราคาซื้อ/หน่วยให้ตรงกระดาษ
        </p>
        {onSelectDocumentTaxMode ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                currentDocumentMode === "EXC_VAT"
                  ? "bg-amber-700 text-white"
                  : "border border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
              }`}
              onClick={() => onSelectDocumentTaxMode("EXC_VAT")}
            >
              ใช้บิลภาษีนอก EXC_VAT
            </button>
            <button
              type="button"
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                currentDocumentMode === "INC_VAT"
                  ? "bg-amber-700 text-white"
                  : "border border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
              }`}
              onClick={() => onSelectDocumentTaxMode("INC_VAT")}
            >
              ใช้บิลรวมภาษี INC_VAT
            </button>
            <button
              type="button"
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                currentDocumentMode === "NON_VAT"
                  ? "bg-amber-700 text-white"
                  : "border border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
              }`}
              onClick={() => onSelectDocumentTaxMode("NON_VAT")}
            >
              บิลธรรมดาไม่มี VAT (NONE)
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  return null;
}

export function TaxModeMismatchBanner({
  documentMode,
  consensusTaxType,
  onApplyConsensus,
}: {
  documentMode: PurchaseTaxMode;
  consensusTaxType: PurchaseTaxMode;
  onApplyConsensus: () => void;
}) {
  if (documentMode === consensusTaxType) return null;
  return (
    <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <p className="leading-relaxed">
        ⚠️ โหมดภาษีของเอกสาร ({purchaseTaxModeLabel(documentMode)}) ขัดแย้งกับประเภทภาษีของสินค้าทุกรายการในตาราง ({purchaseTaxModeLabel(consensusTaxType)}) ซึ่งจะทำให้ต้นทุนสินค้า TAS 2 และยอดเจ้าหนี้คลาดเคลื่อน 7%
      </p>
      <button
        type="button"
        className="mt-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
        onClick={onApplyConsensus}
      >
        ⚡ ปรับโหมดภาษีเป็น {purchaseTaxModeLabel(consensusTaxType)} ตามสินค้าทันที
      </button>
    </div>
  );
}
