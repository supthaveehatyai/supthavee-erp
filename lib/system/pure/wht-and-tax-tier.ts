import { numberToThaiBaht } from "@/lib/system/pure/tax-and-deposit-math";
import { isValidThaiTaxId13 } from "@/lib/system/pure/thai-identity";

export type SystemVendorTaxTier = "CORP_VAT" | "INDIVIDUAL_ID_1_2" | "INTERNAL_NO_ID_1_3";

export const SYSTEM_VENDOR_TAX_TIER_LABELS: Record<SystemVendorTaxTier, string> = {
  CORP_VAT: "1.1 นิติบุคคล / มีใบกำกับภาษีซื้อ",
  INDIVIDUAL_ID_1_2: "1.2 บุคคลธรรมดา / ใบสำคัญรับเงินแนบบัตร ปชช.",
  INTERNAL_NO_ID_1_3: "1.3 บิลเงินสด / บิลภายใน (ไม่ถอด VAT เทียม)",
};

function money(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

export function validateVendorTaxTierRequirements(input: {
  tier: SystemVendorTaxTier;
  taxId?: string | null;
  hasIdCardCopy?: boolean;
}): { valid: boolean; warning: string | null } {
  if (input.tier === "INTERNAL_NO_ID_1_3") return { valid: true, warning: null };
  if (!isValidThaiTaxId13(String(input.taxId ?? ""))) {
    return { valid: false, warning: "เลขผู้เสียภาษี 13 หลักยังไม่ผ่านการตรวจ" };
  }
  if (input.tier === "INDIVIDUAL_ID_1_2" && !input.hasIdCardCopy) {
    return { valid: false, warning: "กลุ่ม 1.2 ต้องแนบสำเนาบัตรประชาชน" };
  }
  return { valid: true, warning: null };
}

export function calculateThaiWithholdingTax(input: {
  preVatAmount: number;
  whtRatePct: number;
  mode?: "DEDUCTED" | "GROSS_UP";
  minThresholdBaht?: number;
  forceBelowThreshold?: boolean;
  vatAmount?: number;
}): {
  applicable: boolean;
  taxBase: number;
  whtRatePct: number;
  whtAmount: number;
  grossUpTaxAdded: number;
  netCashPayable: number;
} {
  const taxBase = money(Math.max(0, Number(input.preVatAmount) || 0));
  const vat = money(Math.max(0, Number(input.vatAmount) || 0));
  const rate = Math.min(100, Math.max(0, Number(input.whtRatePct) || 0));
  const threshold = input.minThresholdBaht == null ? 1000 : Math.max(0, Number(input.minThresholdBaht) || 0);
  const below = taxBase + 0.004 < threshold;
  if ((below && !input.forceBelowThreshold) || rate <= 0) {
    return { applicable: false, taxBase, whtRatePct: rate, whtAmount: 0, grossUpTaxAdded: 0, netCashPayable: money(taxBase + vat) };
  }
  if (input.mode === "GROSS_UP" && rate < 100) {
    const added = money((taxBase * rate) / (100 - rate));
    return { applicable: true, taxBase, whtRatePct: rate, whtAmount: added, grossUpTaxAdded: added, netCashPayable: money(taxBase + vat) };
  }
  const whtAmount = money((taxBase * rate) / 100);
  return { applicable: true, taxBase, whtRatePct: rate, whtAmount, grossUpTaxAdded: 0, netCashPayable: money(taxBase + vat - whtAmount) };
}

export function buildWht50TawiPayload(input: {
  certificateNo: string;
  paymentDate: string;
  payerEntityNameTh: string;
  payerTaxId: string;
  payerAddress: string;
  payeeNameTh: string;
  payeeTaxId: string;
  payeeAddress: string;
  formType: "PND3" | "PND53";
  incomeCategoryLabel: string;
  taxBase: number;
  whtRatePct: number;
  whtAmount: number;
  condition: "DEDUCTED" | "GROSS_UP";
}) {
  const taxBase = money(input.taxBase);
  const whtAmount = money(input.whtAmount);
  return {
    certificateNo: input.certificateNo.trim(),
    paymentDate: input.paymentDate.trim(),
    payerEntityNameTh: input.payerEntityNameTh.trim(),
    payerTaxId: input.payerTaxId.trim(),
    payerAddress: input.payerAddress.trim(),
    payeeNameTh: input.payeeNameTh.trim(),
    payeeTaxId: input.payeeTaxId.trim(),
    payeeAddress: input.payeeAddress.trim(),
    formType: input.formType,
    incomeCategoryLabel: input.incomeCategoryLabel.trim(),
    taxBase,
    whtRatePct: money(input.whtRatePct),
    whtAmount,
    condition: input.condition,
    whtAmountTextTh: numberToThaiBaht(whtAmount),
  };
}
