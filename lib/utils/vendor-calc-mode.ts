/**
 * Vendor invoice rounding.
 * LINE_2DEC is the historical receipt formula: discount each line, round to
 * 2 decimals, then sum. HEADER_2DEC and UNIT_4DEC exist for vendors whose
 * paper total is 0.01–0.05 away from that sum.
 */

import {
  calculateNetCostApportionment,
  roundTo4Decimals,
  type ApportionmentItem,
} from "@/lib/utils/accounting";
import { computeVendorPayable } from "@/lib/utils/dual-freight";
import { resolveFreightExVat } from "@/lib/utils/landed-cost";
import { exVatGoodsAmount } from "@/lib/utils/purchase-tax";
import {
  applyBillTotalRoundingRule,
  applyUnitPriceRoundingRule,
  BILL_TOTAL_ROUNDING_RULES,
  normalizeBillRoundingTaxTreatment,
  normalizeBillTotalRoundingRule,
  normalizeUnitPriceRoundingRule,
  type BillRoundingTaxTreatment,
  type BillTotalRoundingRule,
  type SkuPricingMemoryMode,
  type UnitPriceRoundingRule,
  UNIT_PRICE_ROUNDING_RULES,
} from "@/lib/utils/pricing";

export const VENDOR_CALC_MODES = ["LINE_2DEC", "HEADER_2DEC", "UNIT_4DEC"] as const;

export type VendorCalcMode = (typeof VENDOR_CALC_MODES)[number];

export type VendorCalcLineInput = {
  id: string;
  unitPrice: number;
  qty: number;
  discountText?: string | null;
  isFoc?: boolean;
  skuPricingMemoryMode?: SkuPricingMemoryMode | null;
  skuAgreedNetUnitPrice?: number | null;
  skuUnitRoundingOverride?: UnitPriceRoundingRule | null;
};

export type VendorSkuPricingOverride = {
  productId: string;
  pricingMemoryMode: SkuPricingMemoryMode;
  agreedNetUnitPrice: number | null;
  unitRoundingOverride: UnitPriceRoundingRule | null;
  agreedDiscountText: string | null;
};

export type VendorPricingRoundingProfile = {
  calcMode: VendorCalcMode;
  unitRoundingRule: UnitPriceRoundingRule;
  billRoundingRule: BillTotalRoundingRule;
  billRoundingTaxTreatment: BillRoundingTaxTreatment;
  defaultDiscountPercent: number | null;
  skuOverrides: Record<string, VendorSkuPricingOverride>;
};

export type VendorCalcLineResult = {
  id: string;
  lineTotal: number;
};

export function roundMoney2(value: number): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function normalizeVendorCalcMode(value: unknown): VendorCalcMode {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (raw === "HEADER_2DEC" || raw === "UNIT_4DEC") return raw;
  return "LINE_2DEC";
}

export function vendorCalcModeLabel(mode: VendorCalcMode): string {
  if (mode === "HEADER_2DEC") return "ยอดรวมท้ายบิล";
  if (mode === "UNIT_4DEC") return "ทศนิยม 4 ตำแหน่ง";
  return "รายบรรทัด";
}

function toApportionmentItems(
  lines: VendorCalcLineInput[],
  dropLineDiscount: boolean,
): ApportionmentItem[] {
  return lines.map((line) => ({
    id: line.id,
    unitPrice: Number(line.unitPrice) || 0,
    qty: Math.max(0, Number(line.qty) || 0),
    discountText: dropLineDiscount ? null : line.discountText,
    isFoc: Boolean(line.isFoc),
  }));
}

/** Existing engine, then the same 2-decimal line round the receipt table already uses. */
function lineTotals2Dec(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
  dropLineDiscount = false,
): Map<string, number> {
  const results = calculateNetCostApportionment(
    toApportionmentItems(lines, dropLineDiscount),
    billDiscountText?.trim() || null,
  );
  return new Map(
    results.map((row) => [row.id, row.finalLineTotal === 0 ? 0 : roundMoney2(row.finalLineTotal)]),
  );
}

function parsePercentKeep(text: string | null | undefined): number | null {
  const clean = String(text ?? "")
    .replace(/\s|บาท|B|-/gi, "")
    .trim();
  if (!clean) return null;
  const steps = clean.split("+");
  const percentSteps = steps.length > 1 || clean.includes("%");
  if (!percentSteps) return null;
  let keep = 1;
  for (const step of steps) {
    const match = step.match(/[\d.]+/);
    if (!match) continue;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) continue;
    keep *= 1 - value / 100;
  }
  return keep;
}

function parseFlatAmount(text: string | null | undefined): number | null {
  const clean = String(text ?? "")
    .replace(/\s|บาท|B|-/gi, "")
    .trim();
  if (!clean || clean.includes("%") || clean.includes("+")) return null;
  const match = clean.match(/[\d.]+/);
  if (!match) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? Math.max(0, value) : null;
}

/** Same percent printed on every priced line, e.g. a 40% bill discount OCR copied onto each row. */
function sharedLineKeep(lines: VendorCalcLineInput[]): number | null {
  const priced = lines.filter((line) => !line.isFoc && (Number(line.qty) || 0) > 0);
  if (priced.length === 0) return null;
  const keeps = priced.map((line) => parsePercentKeep(line.discountText));
  const first = keeps[0];
  if (first == null) return null;
  if (!keeps.every((keep) => keep != null && Math.abs(keep - first) < 0.0000001)) return null;
  return first;
}

function sumTotals(totals: Map<string, number>, lines: VendorCalcLineInput[]): number {
  return roundMoney2(
    lines.reduce((sum, line) => sum + (line.isFoc ? 0 : totals.get(line.id) ?? 0), 0),
  );
}

function shiftLastLine(
  totals: Map<string, number>,
  lines: VendorCalcLineInput[],
  delta: number,
): Map<string, number> {
  const next = new Map(totals);
  if (Math.abs(delta) < 0.001) return next;
  const last = [...lines].reverse().find((line) => !line.isFoc && (Number(line.qty) || 0) > 0);
  if (!last) return next;
  next.set(last.id, roundMoney2((next.get(last.id) ?? 0) + delta));
  return next;
}

function headerTotals(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
): Map<string, number> {
  const billText = billDiscountText?.trim() || "";
  const sharedKeep = billText ? null : sharedLineKeep(lines);
  const grossLines = sharedKeep == null ? lines : lines.map((line) => ({ ...line, discountText: null }));
  const grossTotals = lineTotals2Dec(grossLines, null, false);
  const gross = sumTotals(grossTotals, grossLines);
  const lineTotals = lineTotals2Dec(lines, billText || null, false);
  const lineSum = sumTotals(lineTotals, lines);

  let target = lineSum;
  const billKeep = parsePercentKeep(billText);
  const keep = billKeep ?? sharedKeep;
  if (keep != null) {
    const discount = roundMoney2(gross * (1 - keep));
    target = roundMoney2(gross - discount);
  } else {
    const flat = parseFlatAmount(billText);
    if (flat != null && flat > 0) {
      target = roundMoney2(Math.max(0, gross - roundMoney2(flat)));
    }
  }

  return shiftLastLine(lineTotals, lines, roundMoney2(target - lineSum));
}

function applyKeep(unitPrice: number, keep: number | null): number {
  if (keep == null) return unitPrice;
  return roundTo4Decimals(unitPrice * keep);
}

function unit4Totals(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
): Map<string, number> {
  const billText = billDiscountText?.trim() || "";
  const billKeep = parsePercentKeep(billText);
  const billFlat = parseFlatAmount(billText);
  const sharedKeep = billText ? null : sharedLineKeep(lines);
  const raw = new Map<string, number>();

  for (const line of lines) {
    if (line.isFoc || (Number(line.qty) || 0) <= 0) {
      raw.set(line.id, 0);
      continue;
    }
    const lineKeep = parsePercentKeep(line.discountText);
    const lineFlat = parseFlatAmount(line.discountText);
    let unit = Number(line.unitPrice) || 0;
    if (sharedKeep != null) {
      unit = applyKeep(unit, sharedKeep);
    } else {
      unit = applyKeep(unit, lineKeep);
      if (lineFlat != null && line.qty > 0) {
        unit = roundTo4Decimals(Math.max(0, unit - lineFlat / line.qty));
      }
    }
    unit = applyKeep(unit, billKeep);
    raw.set(line.id, unit * line.qty);
  }

  const rawSum = lines.reduce((sum, line) => sum + (raw.get(line.id) ?? 0), 0);
  const flat = billFlat ?? 0;
  const target = roundMoney2(Math.max(0, rawSum - flat));
  const rounded = new Map<string, number>();
  for (const line of lines) {
    rounded.set(line.id, line.isFoc ? 0 : roundMoney2(raw.get(line.id) ?? 0));
  }
  const roundedSum = sumTotals(rounded, lines);
  return shiftLastLine(rounded, lines, roundMoney2(target - roundedSum));
}

function lineHasPercentDiscount(
  line: VendorCalcLineInput,
  billDiscountText: string | null | undefined,
): boolean {
  return parsePercentKeep(line.discountText) != null || parsePercentKeep(billDiscountText) != null;
}

function effectiveUnitRule(
  line: VendorCalcLineInput,
  unitRoundingRule: UnitPriceRoundingRule,
): UnitPriceRoundingRule {
  if (line.skuPricingMemoryMode === "CUSTOM_RULE" && line.skuUnitRoundingOverride) {
    return normalizeUnitPriceRoundingRule(line.skuUnitRoundingOverride);
  }
  return unitRoundingRule;
}

function roundedPercentTotals(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
  unitRoundingRule: UnitPriceRoundingRule,
): Map<string, number> {
  const billKeep = parsePercentKeep(billDiscountText);
  const billFlat = parseFlatAmount(billDiscountText);
  const raw = new Map<string, number>();
  for (const line of lines) {
    if (line.isFoc || (Number(line.qty) || 0) <= 0) {
      raw.set(line.id, 0);
      continue;
    }
    if (
      line.skuPricingMemoryMode === "FIXED_NET_PRICE" &&
      line.skuAgreedNetUnitPrice != null &&
      line.skuAgreedNetUnitPrice >= 0
    ) {
      raw.set(line.id, roundMoney2(line.skuAgreedNetUnitPrice * line.qty));
      continue;
    }
    const rule = effectiveUnitRule(line, unitRoundingRule);
    const lineKeep = parsePercentKeep(line.discountText);
    const lineFlat = parseFlatAmount(line.discountText);
    let unit = Number(line.unitPrice) || 0;
    if (lineKeep != null) unit *= lineKeep;
    if (billKeep != null) unit *= billKeep;
    if (lineKeep != null || billKeep != null) {
      unit = applyUnitPriceRoundingRule(unit, rule);
    } else if (lineFlat != null && line.qty > 0) {
      unit = Math.max(0, unit - lineFlat / line.qty);
    }
    raw.set(line.id, roundMoney2(unit * line.qty));
  }
  const rawSum = lines.reduce((sum, line) => sum + (raw.get(line.id) ?? 0), 0);
  if (billFlat != null && billFlat > 0 && rawSum > 0) {
    for (const line of lines) {
      if (line.isFoc) continue;
      const share = (raw.get(line.id) ?? 0) / rawSum;
      raw.set(line.id, roundMoney2(Math.max(0, (raw.get(line.id) ?? 0) - billFlat * share)));
    }
  }
  return raw;
}

function needsUnitRoundingPath(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
  unitRoundingRule: UnitPriceRoundingRule,
): boolean {
  return lines.some((line) => {
    if (line.isFoc) return false;
    if (line.skuPricingMemoryMode === "FIXED_NET_PRICE" && line.skuAgreedNetUnitPrice != null) return true;
    const rule = effectiveUnitRule(line, unitRoundingRule);
    return rule !== "EXACT_2DEC" && lineHasPercentDiscount(line, billDiscountText);
  });
}

export function calculateVendorLineTotals(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
  mode: VendorCalcMode,
  unitRoundingRule: UnitPriceRoundingRule = "EXACT_2DEC",
): VendorCalcLineResult[] {
  const rule = normalizeUnitPriceRoundingRule(unitRoundingRule);
  const totals = needsUnitRoundingPath(lines, billDiscountText, rule)
    ? roundedPercentTotals(lines, billDiscountText, rule)
    : mode === "HEADER_2DEC"
      ? headerTotals(lines, billDiscountText)
      : mode === "UNIT_4DEC"
        ? unit4Totals(lines, billDiscountText)
        : lineTotals2Dec(lines, billDiscountText, false);

  return lines.map((line) => ({
    id: line.id,
    lineTotal: line.isFoc ? 0 : (totals.get(line.id) ?? 0),
  }));
}

export function sumVendorLineTotals(results: VendorCalcLineResult[]): number {
  return roundMoney2(results.reduce((sum, line) => sum + line.lineTotal, 0));
}

/** Payable goods amount. EXCLUSIVE adds 7% once at the header. */
export function vendorGoodsGrand(
  goodsNet: number,
  vatType: "NONE" | "INCLUSIVE" | "EXCLUSIVE",
): number {
  const net = roundMoney2(goodsNet);
  if (vatType === "EXCLUSIVE") {
    return roundMoney2(net + roundMoney2(net * 0.07));
  }
  return net;
}

export type VendorCalcQuote = {
  mode: VendorCalcMode;
  goodsNet: number;
  grandTotal: number;
};

export function quoteVendorCalcModes(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
  vatType: "NONE" | "INCLUSIVE" | "EXCLUSIVE",
  unitRoundingRule: UnitPriceRoundingRule = "EXACT_2DEC",
): VendorCalcQuote[] {
  return VENDOR_CALC_MODES.map((mode) => {
    const goodsNet = sumVendorLineTotals(
      calculateVendorLineTotals(lines, billDiscountText, mode, unitRoundingRule),
    );
    return { mode, goodsNet, grandTotal: vendorGoodsGrand(goodsNet, vatType) };
  });
}

export type VendorUnitRuleQuote = { rule: UnitPriceRoundingRule; goodsNet: number; grandTotal: number };

export function quoteVendorUnitRoundingRules(
  lines: VendorCalcLineInput[],
  billDiscountText: string | null | undefined,
  vatType: "NONE" | "INCLUSIVE" | "EXCLUSIVE",
  calcMode: VendorCalcMode = "LINE_2DEC",
): VendorUnitRuleQuote[] {
  return UNIT_PRICE_ROUNDING_RULES.map((rule) => {
    const goodsNet = sumVendorLineTotals(
      calculateVendorLineTotals(lines, billDiscountText, calcMode, rule),
    );
    return { rule, goodsNet, grandTotal: vendorGoodsGrand(goodsNet, vatType) };
  });
}

function paperClose(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.01;
}

export function matchVendorPricingFromPaper(input: {
  preferredCalcMode: VendorCalcMode;
  preferredUnitRule: UnitPriceRoundingRule;
  preferredBillRoundingRule?: BillTotalRoundingRule;
  lines: VendorCalcLineInput[];
  billDiscountText?: string | null;
  vatType: "NONE" | "INCLUSIVE" | "EXCLUSIVE";
  paperSubtotal?: number | null;
  paperGrand?: number | null;
  freight?: number | null;
}): {
  calcMode: VendorCalcMode;
  unitRoundingRule: UnitPriceRoundingRule;
  billRoundingRule: BillTotalRoundingRule;
  autoMatched: boolean;
} {
  const paperSubtotal = paperAmount(input.paperSubtotal);
  const paperGrand = paperAmount(input.paperGrand);
  const freight = roundMoney2(Math.max(0, Number(input.freight) || 0));
  const preferredRule = normalizeUnitPriceRoundingRule(input.preferredUnitRule);
  const preferredBill = normalizeBillTotalRoundingRule(input.preferredBillRoundingRule);
  const exact = {
    calcMode: input.preferredCalcMode,
    unitRoundingRule: preferredRule,
    billRoundingRule: preferredBill,
    autoMatched: false,
  };
  const matches = (mode: VendorCalcMode, rule: UnitPriceRoundingRule) => {
    const goodsNet = sumVendorLineTotals(
      calculateVendorLineTotals(input.lines, input.billDiscountText, mode, rule),
    );
    const grandTotal = vendorGoodsGrand(goodsNet, input.vatType);
    if (paperGrand != null) {
      if (paperClose(grandTotal, paperGrand)) return true;
      return paperClose(roundMoney2(grandTotal + freight), paperGrand);
    }
    return paperSubtotal != null && paperClose(goodsNet, paperSubtotal);
  };
  if (paperSubtotal == null && paperGrand == null) return exact;
  if (matches(input.preferredCalcMode, preferredRule)) return exact;
  for (const rule of UNIT_PRICE_ROUNDING_RULES) {
    for (const mode of VENDOR_CALC_MODES) {
      if (matches(mode, rule)) {
        return {
          calcMode: mode,
          unitRoundingRule: rule,
          billRoundingRule: "EXACT_2DEC",
          autoMatched: true,
        };
      }
    }
  }
  if (paperGrand != null) {
    const goodsNet = sumVendorLineTotals(
      calculateVendorLineTotals(input.lines, input.billDiscountText, "LINE_2DEC", "EXACT_2DEC"),
    );
    const grandTotal = vendorGoodsGrand(goodsNet, input.vatType);
    for (const rule of BILL_TOTAL_ROUNDING_RULES) {
      if (rule === "EXACT_2DEC") continue;
      const rounded = applyBillTotalRoundingRule(grandTotal, rule);
      const roundedWithFreight = applyBillTotalRoundingRule(roundMoney2(grandTotal + freight), rule);
      if (paperClose(rounded, paperGrand) || paperClose(roundedWithFreight, paperGrand)) {
        return {
          calcMode: "LINE_2DEC",
          unitRoundingRule: "EXACT_2DEC",
          billRoundingRule: rule,
          autoMatched: true,
        };
      }
    }
  }
  return exact;
}

export type VendorBillRoundingQuote = {
  rule: BillTotalRoundingRule;
  unroundedGrandTotal: number;
  grandTotal: number;
  roundingGap: number;
};

export function quoteVendorBillTotalRoundingRules(
  unroundedGrandTotal: number,
): VendorBillRoundingQuote[] {
  const base = roundMoney2(unroundedGrandTotal);
  return BILL_TOTAL_ROUNDING_RULES.map((rule) => {
    const grandTotal = applyBillTotalRoundingRule(base, rule);
    return {
      rule,
      unroundedGrandTotal: base,
      grandTotal,
      roundingGap: roundMoney2(grandTotal - base),
    };
  });
}

export function resolveBillTotalRoundingAdjustment(input: {
  unroundedGoodsNet: number;
  originFreight: number;
  freightTaxMode: "INCLUDED_IN_TAX" | "SEPARATE_NON_VAT";
  vatType: "NONE" | "INCLUSIVE" | "EXCLUSIVE";
  billRoundingRule: BillTotalRoundingRule;
  taxTreatment: BillRoundingTaxTreatment;
}): {
  targetGrandTotal: number;
  unroundedGrandTotal: number;
  totalRoundingGap: number;
  lineDelta: number;
  payableOnlyDelta: number;
} {
  const rule = normalizeBillTotalRoundingRule(input.billRoundingRule);
  const treatment = normalizeBillRoundingTaxTreatment(input.taxTreatment);
  const goodsNet = roundMoney2(input.unroundedGoodsNet);
  const freight = roundMoney2(Math.max(0, input.originFreight));
  const payableOf = (goods: number) =>
    computeVendorPayable({
      goodsNet: goods,
      originFreight: freight,
      freightTaxMode: input.freightTaxMode,
      vatType: input.vatType,
    }).grandTotal;
  const unroundedGrandTotal = payableOf(goodsNet);
  const zero = {
    targetGrandTotal: unroundedGrandTotal,
    unroundedGrandTotal,
    totalRoundingGap: 0,
    lineDelta: 0,
    payableOnlyDelta: 0,
  };
  if (rule === "EXACT_2DEC") return zero;
  const targetGrandTotal = applyBillTotalRoundingRule(unroundedGrandTotal, rule);
  const totalRoundingGap = roundMoney2(targetGrandTotal - unroundedGrandTotal);
  if (totalRoundingGap === 0) return { ...zero, targetGrandTotal };
  if (treatment === "PAYABLE_ONLY") {
    return {
      targetGrandTotal,
      unroundedGrandTotal,
      totalRoundingGap,
      lineDelta: 0,
      payableOnlyDelta: totalRoundingGap,
    };
  }
  if (input.vatType === "INCLUSIVE" || input.vatType === "NONE") {
    return {
      targetGrandTotal,
      unroundedGrandTotal,
      totalRoundingGap,
      lineDelta: totalRoundingGap,
      payableOnlyDelta: 0,
    };
  }
  const approx = roundMoney2(totalRoundingGap / 1.07);
  for (const offset of [0, 0.01, -0.01, 0.02, -0.02]) {
    const cand = roundMoney2(approx + offset);
    if (roundMoney2(payableOf(roundMoney2(goodsNet + cand)) - targetGrandTotal) === 0) {
      return {
        targetGrandTotal,
        unroundedGrandTotal,
        totalRoundingGap,
        lineDelta: cand,
        payableOnlyDelta: 0,
      };
    }
  }
  const landed = payableOf(roundMoney2(goodsNet + approx));
  return {
    targetGrandTotal,
    unroundedGrandTotal,
    totalRoundingGap,
    lineDelta: approx,
    payableOnlyDelta: roundMoney2(targetGrandTotal - landed),
  };
}

export type ReceiptFinancialSnapshotInput = {
  lines: VendorCalcLineInput[];
  manualLineTotals?: Array<{ id: string; isFoc: boolean; manual: boolean; totalAmount: number }>;
  billDiscountText?: string | null;
  calcMode: VendorCalcMode;
  unitRoundingRule: UnitPriceRoundingRule;
  billRoundingRule: BillTotalRoundingRule;
  billRoundingTaxTreatment: BillRoundingTaxTreatment;
  manualPennyDelta?: number;
  manualPayableDelta?: number;
  manualVatAmount?: number | null;
  originFreight: number;
  freightTaxMode: "INCLUDED_IN_TAX" | "SEPARATE_NON_VAT";
  destFreight: number;
  vatType: "NONE" | "INCLUSIVE" | "EXCLUSIVE";
};

export type ReceiptFinancialSnapshotResult = {
  unroundedGoodsNet: number;
  unroundedGrandTotal: number;
  effectiveLineDelta: number;
  effectivePayableOnlyDelta: number;
  totalRoundingGap: number;
  adjustedLineTotalsById: Record<string, number>;
  goodsNet: number;
  goodsExVatTotal: number;
  originFreightExVat: number;
  landedCostPool: number;
  preVatAmount: number;
  vatAmount: number;
  grandTotal: number;
};

export function computeReceiptFinancialSnapshot(
  input: ReceiptFinancialSnapshotInput,
): ReceiptFinancialSnapshotResult {
  const calculated = new Map(
    calculateVendorLineTotals(
      input.lines,
      input.billDiscountText,
      input.calcMode,
      input.unitRoundingRule,
    ).map((line) => [line.id, line.lineTotal]),
  );
  const manualById = new Map((input.manualLineTotals ?? []).map((row) => [row.id, row]));
  const unroundedById: Record<string, number> = {};
  let unroundedGoodsNet = 0;
  let lastPricedLineId: string | null = null;
  for (const line of input.lines) {
    const manual = manualById.get(line.id);
    const foc = Boolean(line.isFoc || manual?.isFoc);
    const amount = foc
      ? 0
      : manual?.manual && !manual.isFoc
        ? roundMoney2(manual.totalAmount)
        : roundMoney2(calculated.get(line.id) ?? 0);
    unroundedById[line.id] = amount;
    if (!foc) unroundedGoodsNet = roundMoney2(unroundedGoodsNet + amount);
    if (!foc && (Number(line.qty) || 0) > 0) lastPricedLineId = line.id;
  }

  const unroundedPayable = computeVendorPayable({
    goodsNet: unroundedGoodsNet,
    originFreight: input.originFreight,
    freightTaxMode: input.freightTaxMode,
    vatType: input.vatType,
    manualVatAmount: input.manualVatAmount,
  });

  let effectiveLineDelta = 0;
  let effectivePayableOnlyDelta = 0;
  let totalRoundingGap = 0;
  if (input.billRoundingRule !== "EXACT_2DEC") {
    const adjustment = resolveBillTotalRoundingAdjustment({
      unroundedGoodsNet,
      originFreight: input.originFreight,
      freightTaxMode: input.freightTaxMode,
      vatType: input.vatType,
      billRoundingRule: input.billRoundingRule,
      taxTreatment: input.billRoundingTaxTreatment,
    });
    effectiveLineDelta = adjustment.lineDelta;
    effectivePayableOnlyDelta = adjustment.payableOnlyDelta;
    totalRoundingGap = adjustment.totalRoundingGap;
  } else {
    effectiveLineDelta = roundMoney2(input.manualPennyDelta || 0);
    effectivePayableOnlyDelta = roundMoney2(input.manualPayableDelta || 0);
  }

  const adjustedLineTotalsById: Record<string, number> = { ...unroundedById };
  if (lastPricedLineId && effectiveLineDelta) {
    adjustedLineTotalsById[lastPricedLineId] = Math.max(
      0,
      roundMoney2((adjustedLineTotalsById[lastPricedLineId] ?? 0) + effectiveLineDelta),
    );
  }

  let goodsNet = 0;
  let goodsExVatTotal = 0;
  for (const line of input.lines) {
    const amount = adjustedLineTotalsById[line.id] ?? 0;
    goodsNet = roundMoney2(goodsNet + amount);
    goodsExVatTotal = roundMoney2(goodsExVatTotal + exVatGoodsAmount(amount, input.vatType));
  }

  const payable = computeVendorPayable({
    goodsNet,
    originFreight: input.originFreight,
    freightTaxMode: input.freightTaxMode,
    vatType: input.vatType,
    manualVatAmount: input.manualVatAmount,
  });
  const grandTotal = roundMoney2(payable.grandTotal + effectivePayableOnlyDelta);
  if (input.billRoundingRule === "EXACT_2DEC") {
    totalRoundingGap = roundMoney2(grandTotal - unroundedPayable.grandTotal);
  }

  const destFreight = roundMoney2(Math.max(0, input.destFreight));
  const originFreightExVat =
    input.freightTaxMode === "SEPARATE_NON_VAT"
      ? roundMoney2(Math.max(0, input.originFreight))
      : roundMoney2(
          resolveFreightExVat(
            input.originFreight,
            input.vatType,
            input.vatType === "NONE" ? 0 : 7,
          ),
        );

  return {
    unroundedGoodsNet,
    unroundedGrandTotal: unroundedPayable.grandTotal,
    effectiveLineDelta,
    effectivePayableOnlyDelta,
    totalRoundingGap,
    adjustedLineTotalsById,
    goodsNet,
    goodsExVatTotal,
    originFreightExVat,
    landedCostPool: roundMoney2(goodsExVatTotal + originFreightExVat + destFreight),
    preVatAmount: payable.preVatAmount,
    vatAmount: payable.vatAmount,
    grandTotal,
  };
}

export function vendorCalcSpread(quotes: VendorCalcQuote[]): number {
  if (quotes.length === 0) return 0;
  const grands = quotes.map((quote) => quote.grandTotal);
  return roundMoney2(Math.max(...grands) - Math.min(...grands));
}

function paperAmount(value: number | null | undefined): number | null {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return roundMoney2(amount);
}

function quoteMatchesPaper(
  quote: VendorCalcQuote,
  paperSubtotal: number | null,
  paperGrand: number | null,
  freight: number,
): boolean {
  if (paperSubtotal != null && Math.abs(quote.goodsNet - paperSubtotal) < 0.001) return true;
  if (paperGrand == null) return false;
  if (Math.abs(quote.grandTotal - paperGrand) < 0.001) return true;
  return Math.abs(roundMoney2(quote.grandTotal + freight) - paperGrand) < 0.001;
}

/**
 * Keep the current mode when it already matches the paper.
 * Otherwise switch to the first other mode that matches. LINE_2DEC stays
 * when nothing on the paper matches.
 */
export function matchVendorCalcMode(input: {
  preferred: VendorCalcMode;
  quotes: VendorCalcQuote[];
  paperSubtotal?: number | null;
  paperGrand?: number | null;
  freight?: number | null;
}): VendorCalcMode {
  const paperSubtotal = paperAmount(input.paperSubtotal);
  const paperGrand = paperAmount(input.paperGrand);
  if (paperSubtotal == null && paperGrand == null) return input.preferred;
  const freight = roundMoney2(Math.max(0, Number(input.freight) || 0));
  const preferred = input.quotes.find((quote) => quote.mode === input.preferred);
  if (preferred && quoteMatchesPaper(preferred, paperSubtotal, paperGrand, freight)) {
    return input.preferred;
  }
  const matched = input.quotes.find((quote) =>
    quoteMatchesPaper(quote, paperSubtotal, paperGrand, freight),
  );
  return matched?.mode ?? input.preferred;
}
