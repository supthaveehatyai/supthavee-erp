import { bangkokTodayIso } from "@/lib/system/pure/buddhist-date";

function round4(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 10000) / 10000;
}

function dayStamp(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function calculateMovingAverageCost(input: {
  currentQty: number;
  currentAvgCost: number;
  incomingBaseQty: number;
  incomingTotalNetCostExVat: number;
}): { nextQty: number; nextAvgCost: number } {
  const currentQty = Math.max(0, Number(input.currentQty) || 0);
  const currentAvg = Math.max(0, Number(input.currentAvgCost) || 0);
  const incomingQty = Number(input.incomingBaseQty) || 0;
  const incomingCost = Math.max(0, Number(input.incomingTotalNetCostExVat) || 0);
  const nextQty = round4(Math.max(0, currentQty + incomingQty));
  if (nextQty <= 0) return { nextQty: 0, nextAvgCost: 0 };
  if (incomingQty < 0) return { nextQty, nextAvgCost: round4(currentAvg) };
  const pool = currentQty * currentAvg + incomingCost;
  return { nextQty, nextAvgCost: round4(pool / nextQty) };
}

export function convertThreeTierUomQty(input: {
  qty: number;
  fromTier: "PURCHASE" | "COUNT" | "BASE";
  countPerPurchase: number;
  basePerCount: number;
}): { purchaseQty: number; countQty: number; baseQty: number } {
  const qty = Number(input.qty) || 0;
  const countPerPurchase = Number(input.countPerPurchase) > 0 ? Number(input.countPerPurchase) : 0;
  const basePerCount = Number(input.basePerCount) > 0 ? Number(input.basePerCount) : 0;
  if (input.fromTier === "COUNT") {
    const countQty = round4(qty);
    return {
      purchaseQty: countPerPurchase > 0 ? round4(countQty / countPerPurchase) : 0,
      countQty,
      baseQty: basePerCount > 0 ? round4(countQty * basePerCount) : 0,
    };
  }
  if (input.fromTier === "BASE") {
    const baseQty = round4(qty);
    const countQty = basePerCount > 0 ? round4(baseQty / basePerCount) : 0;
    return {
      purchaseQty: countPerPurchase > 0 ? round4(countQty / countPerPurchase) : 0,
      countQty,
      baseQty,
    };
  }
  const purchaseQty = round4(qty);
  const countQty = countPerPurchase > 0 ? round4(purchaseQty * countPerPurchase) : 0;
  return {
    purchaseQty,
    countQty,
    baseQty: basePerCount > 0 ? round4(countQty * basePerCount) : 0,
  };
}

export function evaluateFefoExpiryAlert(
  expiryIso: string | null | undefined,
  todayIso?: string,
): { daysLeft: number | null; level: "EXPIRED" | "CRITICAL_7D" | "WARN_14D" | "NOTICE_30D" | "OK" | "NONE"; labelTh: string } {
  const expiry = dayStamp(String(expiryIso ?? ""));
  const today = dayStamp(todayIso?.trim() || bangkokTodayIso());
  if (expiry == null || today == null) return { daysLeft: null, level: "NONE", labelTh: "ไม่ระบุวันหมดอายุ" };
  const daysLeft = Math.round((expiry - today) / 86_400_000);
  if (daysLeft < 0) return { daysLeft, level: "EXPIRED", labelTh: "หมดอายุแล้ว" };
  if (daysLeft <= 7) return { daysLeft, level: "CRITICAL_7D", labelTh: "เหลือไม่เกิน 7 วัน" };
  if (daysLeft <= 14) return { daysLeft, level: "WARN_14D", labelTh: "เหลือไม่เกิน 14 วัน" };
  if (daysLeft <= 30) return { daysLeft, level: "NOTICE_30D", labelTh: "เหลือไม่เกิน 30 วัน" };
  return { daysLeft, level: "OK", labelTh: "ยังไม่ถึงเกณฑ์เตือน" };
}

export function calculateDryRubberWeight(input: {
  freshWeightKg: number;
  drcPct: number;
}): { dryWeightKg: number; waterWeightKg: number } {
  const fresh = Math.max(0, Number(input.freshWeightKg) || 0);
  const drc = Math.min(100, Math.max(0, Number(input.drcPct) || 0));
  const dry = round4((fresh * drc) / 100);
  return { dryWeightKg: dry, waterWeightKg: round4(Math.max(0, fresh - dry)) };
}
