/**
 * Pricing utilities for Goods Receipt / document line costing.
 */

export const UNIT_PRICE_ROUNDING_RULES = [
  "EXACT_2DEC",
  "HALF_UP_1BAHT",
  "HALF_DOWN_1BAHT",
  "CEIL_1BAHT",
  "FLOOR_1BAHT",
  "STEP_050",
] as const;

export type UnitPriceRoundingRule = (typeof UNIT_PRICE_ROUNDING_RULES)[number];

export const BILL_TOTAL_ROUNDING_RULES = [
  "EXACT_2DEC",
  "HALF_UP_1BAHT",
  "HALF_DOWN_1BAHT",
  "CEIL_1BAHT",
  "FLOOR_1BAHT",
] as const;

export type BillTotalRoundingRule = (typeof BILL_TOTAL_ROUNDING_RULES)[number];

export const BILL_ROUNDING_TAX_TREATMENTS = ["ADJUST_TAX_BASE", "PAYABLE_ONLY"] as const;

export type BillRoundingTaxTreatment = (typeof BILL_ROUNDING_TAX_TREATMENTS)[number];
export type SkuPricingMemoryMode = "FOLLOW_VENDOR" | "FIXED_NET_PRICE" | "CUSTOM_RULE";

export function normalizeUnitPriceRoundingRule(value: unknown): UnitPriceRoundingRule {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  return (UNIT_PRICE_ROUNDING_RULES as readonly string[]).includes(raw)
    ? (raw as UnitPriceRoundingRule)
    : "EXACT_2DEC";
}

export function unitPriceRoundingRuleLabel(rule: UnitPriceRoundingRule): string {
  if (rule === "HALF_UP_1BAHT") return "ปัดเต็มบาท · เกณฑ์ ≥ .50 ปัดขึ้น (เช่น 136.50 -> 137)";
  if (rule === "HALF_DOWN_1BAHT") return "ปัดเต็มบาท · เกณฑ์ ≤ .50 ปัดลง (เช่น 136.50 -> 136)";
  if (rule === "CEIL_1BAHT") return "ปัดขึ้นเต็มบาทเมื่อมีเศษสตางค์ (เช่น 194.35 -> 195)";
  if (rule === "FLOOR_1BAHT") return "ปัดลง/ตัดเศษสตางค์ทิ้งเป็นบาทเต็ม (เช่น 213.85 -> 213)";
  if (rule === "STEP_050") return "ปัดทีละ 0.50 บาท / 50 สตางค์ (เช่น 194.35 -> 194.50)";
  return "ทศนิยม 2 ตำแหน่งตามจริง (เช่น 136.50)";
}

function snapIeee(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function applyUnitPriceRoundingRule(
  rawPrice: number,
  rule: UnitPriceRoundingRule = "EXACT_2DEC",
): number {
  const snapped = snapIeee(Number(rawPrice) || 0);
  if (!Number.isFinite(snapped) || snapped <= 0) return 0;
  if (rule === "HALF_UP_1BAHT") {
    const whole = Math.floor(snapped);
    const frac = snapIeee(snapped - whole);
    return frac >= 0.5 ? whole + 1 : whole;
  }
  if (rule === "HALF_DOWN_1BAHT") {
    const whole = Math.floor(snapped);
    const frac = snapIeee(snapped - whole);
    return frac > 0.5 ? whole + 1 : whole;
  }
  if (rule === "CEIL_1BAHT") return Math.ceil(snapIeee(snapped - 1e-9));
  if (rule === "FLOOR_1BAHT") return Math.floor(snapIeee(snapped + 1e-9));
  if (rule === "STEP_050") return Math.round(snapped * 2) / 2;
  return Math.round((snapped + Number.EPSILON) * 100) / 100;
}

export function normalizeBillTotalRoundingRule(value: unknown): BillTotalRoundingRule {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  return (BILL_TOTAL_ROUNDING_RULES as readonly string[]).includes(raw)
    ? (raw as BillTotalRoundingRule)
    : "EXACT_2DEC";
}

export function normalizeBillRoundingTaxTreatment(value: unknown): BillRoundingTaxTreatment {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  return raw === "PAYABLE_ONLY" ? "PAYABLE_ONLY" : "ADJUST_TAX_BASE";
}

export function billTotalRoundingRuleLabel(rule: BillTotalRoundingRule): string {
  if (rule === "HALF_UP_1BAHT") {
    return "ปัดยอดรวมเต็มบาท · เกณฑ์ ≥ .50 ปัดขึ้น (เช่น 2,918.50 -> 2,919)";
  }
  if (rule === "HALF_DOWN_1BAHT") {
    return "ปัดยอดรวมเต็มบาท · เกณฑ์ ≤ .50 ปัดลง (เช่น 2,918.50 -> 2,918)";
  }
  if (rule === "CEIL_1BAHT") return "ปัดยอดรวมขึ้นเต็มบาทเสมอเมื่อมีเศษสตางค์";
  if (rule === "FLOOR_1BAHT") return "ปัดยอดรวมลง / ตัดเศษสตางค์ท้ายบิลทิ้งเป็นบาทเต็ม";
  return "ทศนิยม 2 ตำแหน่งตามจริง";
}

export function applyBillTotalRoundingRule(
  rawTotal: number,
  rule: BillTotalRoundingRule = "EXACT_2DEC",
): number {
  const snapped = snapIeee(Number(rawTotal) || 0);
  if (!Number.isFinite(snapped)) return 0;
  if (snapped <= 0) return 0;
  if (rule === "HALF_UP_1BAHT") {
    const whole = Math.floor(snapped);
    const frac = snapIeee(snapped - whole);
    return frac >= 0.5 ? whole + 1 : whole;
  }
  if (rule === "HALF_DOWN_1BAHT") {
    const whole = Math.floor(snapped);
    const frac = snapIeee(snapped - whole);
    return frac > 0.5 ? whole + 1 : whole;
  }
  if (rule === "CEIL_1BAHT") return Math.ceil(snapIeee(snapped - 1e-9));
  if (rule === "FLOOR_1BAHT") return Math.floor(snapIeee(snapped + 1e-9));
  return Math.round((snapped + Number.EPSILON) * 100) / 100;
}

/** Result of net unit cost calculation for `doc_details.unit_cost_price`. */
export interface NetUnitCostResult {
  /** Net cost per unit after discount (2 d.p.) */
  unitCostPrice: number;
  /** Discount amount subtracted per unit (2 d.p.) */
  discountAmountPerUnit: number;
}

/**
 * Round a number to 2 decimal places using banker's-safe half-up via integer cents.
 */
function roundToTwoDecimals(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Parse a numeric token from discount text (strips spaces, percent sign, commas).
 * Returns `null` when the value is not a finite number.
 */
function parseDiscountNumber(raw: string): number | null {
  const cleaned = raw.replace(/[%\s,]/g, "").trim();
  if (!cleaned) return null;

  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return value;
}

/**
 * Calculate the exact net unit cost from a vendor invoice unit price and discount text.
 *
 * Discount rules:
 * - Contains `%` → percentage off (e.g. `"40%"` of 289 → discount 115.60, net 173.40;
 *   supports decimals like `"41.8%"`).
 * - No `%` but a valid number → flat discount per unit (e.g. `"50"` off 289 → net 239).
 * - Empty / null / invalid → no discount; returns the original unit price.
 *
 * Outputs are rounded to 2 decimal places. Net cost is never negative (floored at 0).
 *
 * @param unitPrice - Raw unit price from OCR / invoice line
 * @param discountText - Discount string such as `"40%"`, `"41.8%"`, `"50"`, or empty
 * @returns `{ unitCostPrice, discountAmountPerUnit }`
 *
 * @example
 * calculateNetUnitCost(289, "40%")
 * // → { unitCostPrice: 173.4, discountAmountPerUnit: 115.6 }
 *
 * @example
 * calculateNetUnitCost(289, "50")
 * // → { unitCostPrice: 239, discountAmountPerUnit: 50 }
 */
function stackedPercentKeep(text: string): number | null {
  const clean = text.replace(/\s/g, "");
  if (!clean.includes("%") && !clean.includes("+")) return null;
  const steps = clean.split("+");
  let keep = 1;
  let saw = false;
  for (const step of steps) {
    const parsed = parseDiscountNumber(step);
    if (parsed == null || parsed < 0) continue;
    keep *= 1 - Math.min(parsed, 100) / 100;
    saw = true;
  }
  return saw ? keep : null;
}

export function calculateNetUnitCost(
  unitPrice: number,
  discountText: string | null,
  unitRoundingRule: UnitPriceRoundingRule = "EXACT_2DEC",
): NetUnitCostResult {
  const safeUnitPrice =
    Number.isFinite(unitPrice) && unitPrice > 0 ? unitPrice : 0;

  const noDiscount = (): NetUnitCostResult => ({
    unitCostPrice: roundToTwoDecimals(safeUnitPrice),
    discountAmountPerUnit: 0,
  });

  if (!Number.isFinite(unitPrice)) {
    return { unitCostPrice: 0, discountAmountPerUnit: 0 };
  }

  const text = (discountText ?? "").trim();
  if (!text) {
    return noDiscount();
  }

  const keep = stackedPercentKeep(text);
  let rawNetUnit: number;
  if (keep != null) {
    rawNetUnit = Math.max(0, safeUnitPrice * keep);
    rawNetUnit = applyUnitPriceRoundingRule(rawNetUnit, unitRoundingRule);
  } else {
    const parsed = parseDiscountNumber(text);
    if (parsed === null || parsed < 0) return noDiscount();
    rawNetUnit = Math.max(0, safeUnitPrice - Math.min(parsed, safeUnitPrice));
  }

  const unitCostPrice = roundToTwoDecimals(rawNetUnit);
  return {
    unitCostPrice,
    discountAmountPerUnit: Math.max(0, roundToTwoDecimals(safeUnitPrice - unitCostPrice)),
  };
}

/**
 * Dynamic `unit_cost_price` for `doc_details` / Goods Receipt lines.
 * Thin wrapper over {@link calculateNetUnitCost} when only the net price is needed.
 */
export function calculateUnitCostPrice(
  unitPrice: number,
  discountText: string | null,
): number {
  return calculateNetUnitCost(unitPrice, discountText).unitCostPrice;
}
