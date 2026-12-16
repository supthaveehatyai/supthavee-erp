export { calculateDocumentSummary, salesPayableTotals } from "@/lib/utils/document-summary";
export { calculateNetCostApportionment, roundTo4Decimals } from "@/lib/utils/accounting";
export { numberToThaiBaht } from "@/lib/utils/thai-baht-text";

export function calculateSecurityDepositSettlement(input: {
  deposit: number;
  deductions: number;
  refunded?: number;
}): { held: number; deductible: number; refund: number } {
  const held = Math.max(0, Number(input.deposit) || 0);
  const deductible = Math.min(held, Math.max(0, Number(input.deductions) || 0));
  const already = Math.max(0, Number(input.refunded) || 0);
  const refund = Math.max(0, Math.round((held - deductible - already) * 100) / 100);
  return { held: Math.round(held * 100) / 100, deductible: Math.round(deductible * 100) / 100, refund };
}
