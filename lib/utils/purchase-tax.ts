/**
 * Purchase-document tax mode for Smart Goods Receipt.
 * Product master stores EXC_VAT / INC_VAT / NON_VAT.
 * Documents persist the same idea as vat_calculation_type: EXCLUSIVE / INCLUSIVE / NONE.
 */

import type { VatCalculationType } from "@/lib/utils/document-summary";

export const PURCHASE_TAX_MODES = ["EXC_VAT", "INC_VAT", "NON_VAT"] as const;

export type PurchaseTaxMode = (typeof PURCHASE_TAX_MODES)[number];

export type TaxModeSource = "ai" | "product" | "manual" | "vat-input";

const PURCHASE_VAT_RATE = 7;

export function money2(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Number(Math.max(0, n).toFixed(2));
}

/** products.tax_type first, then product_models.tax_type. */
export function resolveProductTaxCode(
  productTax: string | null | undefined,
  modelTax?: string | null,
): PurchaseTaxMode | null {
  return normalizePurchaseTaxMode(productTax) ?? normalizePurchaseTaxMode(modelTax);
}

export function normalizePurchaseTaxMode(
  value: string | null | undefined,
): PurchaseTaxMode | null {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (!raw) return null;
  if (raw === "EXC_VAT" || raw === "EXCLUSIVE" || raw === "EXC" || raw === "VAT_EXC") {
    return "EXC_VAT";
  }
  if (raw === "INC_VAT" || raw === "INCLUSIVE" || raw === "INC" || raw === "VAT_INC") {
    return "INC_VAT";
  }
  if (raw === "NON_VAT" || raw === "NONE" || raw === "NON" || raw === "NO_VAT") {
    return "NON_VAT";
  }
  return null;
}

export function purchaseTaxModeToVatType(mode: PurchaseTaxMode): VatCalculationType {
  if (mode === "EXC_VAT") return "EXCLUSIVE";
  if (mode === "INC_VAT") return "INCLUSIVE";
  return "NONE";
}

export function vatTypeToPurchaseTaxMode(vatType: VatCalculationType): PurchaseTaxMode {
  if (vatType === "EXCLUSIVE") return "EXC_VAT";
  if (vatType === "INCLUSIVE") return "INC_VAT";
  return "NON_VAT";
}

/**
 * Delivery notes often have no VAT line, so OCR returns NON_VAT.
 * When matched SKUs are taxable, inherit that mode (majority, else the first match).
 */
export function inheritVatTypeFromMatchedProducts(input: {
  currentVatType: VatCalculationType;
  productTaxCodes: Array<string | null | undefined>;
}): {
  vatType: VatCalculationType;
  inherited: boolean;
  productMode: PurchaseTaxMode | null;
} {
  if (input.currentVatType !== "NONE") {
    return { vatType: input.currentVatType, inherited: false, productMode: null };
  }

  const modes = input.productTaxCodes
    .map((code) => normalizePurchaseTaxMode(code))
    .filter((mode): mode is PurchaseTaxMode => mode === "EXC_VAT" || mode === "INC_VAT");

  if (modes.length === 0) {
    return { vatType: "NONE", inherited: false, productMode: null };
  }

  const exc = modes.filter((mode) => mode === "EXC_VAT").length;
  const inc = modes.filter((mode) => mode === "INC_VAT").length;
  const productMode: PurchaseTaxMode =
    exc > inc ? "EXC_VAT" : inc > exc ? "INC_VAT" : modes[0]!;

  return {
    vatType: purchaseTaxModeToVatType(productMode),
    inherited: true,
    productMode,
  };
}

export type ReceiptVatTotals = {
  preVatAmount: number;
  vatAmount: number;
  grandTotal: number;
  vatRate: number;
};

/**
 * TAS 2 purchase VAT.
 * EXC_VAT: VAT is added on top and is not part of inventory cost.
 * INC_VAT: strip VAT out of the bill amount before costing.
 */
export function resolveReceiptVatTotals(input: {
  netAfterDiscountAndFreight: number;
  vatType: VatCalculationType;
  /** When set on EXCLUSIVE, this replaces the automatic 7%. */
  manualVatAmount?: number | null;
}): ReceiptVatTotals {
  const net = money2(input.netAfterDiscountAndFreight);

  if (input.vatType === "INCLUSIVE") {
    const grandTotal = net;
    const preVatAmount = money2(grandTotal / (1 + PURCHASE_VAT_RATE / 100));
    const vatAmount = money2(grandTotal - preVatAmount);
    return { preVatAmount, vatAmount, grandTotal, vatRate: PURCHASE_VAT_RATE };
  }

  if (input.vatType === "EXCLUSIVE") {
    const preVatAmount = net;
    const autoVat = money2(preVatAmount * (PURCHASE_VAT_RATE / 100));
    const typed = input.manualVatAmount;
    const vatAmount =
      typed != null && Number.isFinite(Number(typed)) ? money2(Number(typed)) : autoVat;
    const grandTotal = money2(preVatAmount + vatAmount);
    return { preVatAmount, vatAmount, grandTotal, vatRate: PURCHASE_VAT_RATE };
  }

  return { preVatAmount: net, vatAmount: 0, grandTotal: net, vatRate: 0 };
}

function roundInvoiceMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * คืนราคาหน้าบิลรวม VAT จากต้นทุนที่ถอด VAT แล้ว
 * เช่น 44.86 → 48.00 และ 56.07 → 60.00
 * เลือกยอดจำนวนเต็มบาทก่อน เมื่อมีมากกว่าหนึ่งราคาที่ถอดกลับมาได้เท่าเดิม
 */
export function recoverIncVatUnitPrice(exVatCost: number): number {
  const ex = roundInvoiceMoney(exVatCost);
  if (!(ex > 0)) return 0;
  const target = ex * 1.07;
  const center = Math.round(target * 100);
  const candidates: number[] = [];
  for (let satang = center - 8; satang <= center + 8; satang += 1) {
    if (satang <= 0) continue;
    const candidate = satang / 100;
    if (roundInvoiceMoney(candidate / 1.07) === ex) candidates.push(candidate);
  }
  if (candidates.length === 0) return roundInvoiceMoney(target);
  const wholeBaht = candidates.filter((price) => Math.round(price * 100) % 100 === 0);
  const pool = wholeBaht.length > 0 ? wholeBaht : candidates;
  return pool.reduce((best, price) => {
    const bestGap = Math.abs(best - target);
    const gap = Math.abs(price - target);
    if (gap < bestGap - 1e-9) return price;
    if (Math.abs(gap - bestGap) <= 1e-9 && price > best) return price;
    return best;
  });
}

/** ราคาหน้าบิลรวม VAT: ถ้าเป็น INC_VAT ใช้ last_invoice_unit_price ตรง ๆ ห้ามคูณ 1.07 ซ้ำ */
export function resolveBaseIncVatPrice(input: {
  netCostExVat: number;
  lastInvoiceUnitPrice?: number | null;
  lastInvoiceVatMode?: string | null;
  productTaxMode?: string | null;
}): number {
  const remembered = Number(input.lastInvoiceUnitPrice);
  const mode = String(input.productTaxMode || input.lastInvoiceVatMode || "")
    .trim()
    .toUpperCase();
  const inclusive = mode === "INC_VAT" || mode === "INCLUSIVE";
  if (inclusive && Number.isFinite(remembered) && remembered > 0) {
    return roundInvoiceMoney(remembered);
  }
  return recoverIncVatUnitPrice(input.netCostExVat);
}

/** Line amount that may enter stock cost. EXCLUSIVE keeps the ex-VAT total. */
export function exVatGoodsAmount(
  lineTotal: number,
  vatType: VatCalculationType,
): number {
  const amount = Number(lineTotal);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (vatType === "INCLUSIVE") {
    return Number((amount / (1 + PURCHASE_VAT_RATE / 100)).toFixed(2));
  }
  return amount;
}

export type LineTaxVote = {
  /** 1-based line number shown in the receipt table. */
  lineNo: number;
  taxType?: string | null;
  /** Unmatched OCR rows are ignored until an internal SKU is confirmed. */
  matched?: boolean;
  /** โหมดภาษีที่จำไว้เฉพาะคู่ผู้ขายนี้ใน vendor_product_mapping.default_tax_type */
  vendorTaxType?: string | null;
  /** true เมื่อสินค้ามี primary_vendor_id และไม่ตรงกับผู้ขายของบิล หรือเปิดโหมดซื้อแก้ขัด */
  isSecondaryVendor?: boolean;
};

export type TaxConsensusGroup = {
  mode: PurchaseTaxMode;
  lineNos: number[];
};

export type LineItemsTaxConsensus = {
  consensusTaxType: PurchaseTaxMode | null;
  hasUnanimousConsensus: boolean;
  hasMixedTaxConflict: boolean;
  groups: TaxConsensusGroup[];
  /** true เมื่อมีเฉพาะ EXC_VAT ปนกับ INC_VAT ซึ่งเป็นสินค้ามี VAT 7% เหมือนกัน */
  hasBillingStyleMix?: boolean;
  /** รายการบรรทัดที่เป็นการซื้อข้ามเจ้าจากร้านสำรอง */
  secondaryVendorLineNos?: number[];
};

/**
 * Product-first tax vote. Matched lines only.
 * Unanimous when every matched line carries the same INC_VAT / EXC_VAT / NON_VAT.
 * Mixed when two or more of those modes appear on one bill.
 */
export function analyzeLineItemsTaxConsensus(
  items: LineTaxVote[],
  options?: { documentDocType?: string | null; isSpotPurchase?: boolean },
): LineItemsTaxConsensus {
  if (options?.documentDocType === "AP_INV") {
    return {
      consensusTaxType: "NON_VAT",
      hasUnanimousConsensus: false,
      hasMixedTaxConflict: false,
      hasBillingStyleMix: false,
      groups: [],
      secondaryVendorLineNos: [],
    };
  }

  const considered = items.filter((item) => item.matched !== false);
  const secondaryVendorLineNos = considered
    .filter((item) => item.isSecondaryVendor === true)
    .map((item) => item.lineNo);
  const votes = considered
    .map((item) => {
      const vendorMode = normalizePurchaseTaxMode(item.vendorTaxType);
      const effectiveMode =
        vendorMode ??
        (item.isSecondaryVendor || options?.isSpotPurchase
          ? null
          : normalizePurchaseTaxMode(item.taxType));
      return { lineNo: item.lineNo, mode: effectiveMode };
    })
    .filter((item): item is { lineNo: number; mode: PurchaseTaxMode } => item.mode != null);

  const grouped = new Map<PurchaseTaxMode, number[]>();
  for (const vote of votes) {
    const lineNos = grouped.get(vote.mode) ?? [];
    lineNos.push(vote.lineNo);
    grouped.set(vote.mode, lineNos);
  }
  const groups = [...grouped.entries()].map(([mode, lineNos]) => ({
    mode,
    lineNos,
  }));

  if (groups.length > 1) {
    const modes = new Set(groups.map((group) => group.mode));
    const billingStyleMix =
      modes.has("EXC_VAT") && modes.has("INC_VAT") && !modes.has("NON_VAT");
    return {
      consensusTaxType: null,
      hasUnanimousConsensus: false,
      hasMixedTaxConflict: !billingStyleMix,
      hasBillingStyleMix: billingStyleMix,
      groups,
      secondaryVendorLineNos,
    };
  }

  if (groups.length === 1 && votes.length === considered.length && votes.length > 0) {
    return {
      consensusTaxType: groups[0]!.mode,
      hasUnanimousConsensus: true,
      hasMixedTaxConflict: false,
      hasBillingStyleMix: false,
      groups,
      secondaryVendorLineNos,
    };
  }

  return {
    consensusTaxType: null,
    hasUnanimousConsensus: false,
    hasMixedTaxConflict: false,
    hasBillingStyleMix: false,
    groups,
    secondaryVendorLineNos,
  };
}

/** Dropdown and banners say NONE; the stored purchase mode stays NON_VAT. */
export function purchaseTaxModeLabel(mode: PurchaseTaxMode): string {
  return mode === "NON_VAT" ? "NONE" : mode;
}

export function formatMixedTaxGroups(groups: TaxConsensusGroup[]): string {
  return groups
    .map(
      (group) =>
        `${purchaseTaxModeLabel(group.mode)}: รายการ ${group.lineNos.map((lineNo) => `#${lineNo}`).join(", ")}`,
    )
    .join(" | ");
}

/** Modes that are not a strict majority — those row badges are highlighted. */
export function minorityTaxModes(groups: TaxConsensusGroup[]): PurchaseTaxMode[] {
  if (groups.length < 2) return [];
  const largest = Math.max(...groups.map((group) => group.lineNos.length));
  const leaders = groups.filter((group) => group.lineNos.length === largest);
  if (leaders.length !== 1) return groups.map((group) => group.mode);
  return groups
    .filter((group) => group.mode !== leaders[0]!.mode)
    .map((group) => group.mode);
}

export function purchaseTaxModeHint(
  source: TaxModeSource,
  mode: PurchaseTaxMode,
): string {
  if (source === "product") {
    return `(ดึงอัตโนมัติจากประเภทภาษีของสินค้า: ${mode})`;
  }
  if (source === "manual") return "(ผู้ใช้เลือกเอง)";
  if (source === "vat-input") return "(สลับเป็นภาษีนอกเพราะกรอก VAT Amount)";
  return "(อ่านจาก AI)";
}
