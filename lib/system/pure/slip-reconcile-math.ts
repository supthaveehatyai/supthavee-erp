function money(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

export function buildTransferSlipFingerprint(input: {
  transRef?: string | null;
  transferDate?: string | null;
  transferTime?: string | null;
  amount?: number | null;
  payeeAccount?: string | null;
}): string {
  const ref = String(input.transRef ?? "").replace(/\s+/g, "").toUpperCase();
  const date = String(input.transferDate ?? "").slice(0, 10);
  const time = String(input.transferTime ?? "").slice(0, 5);
  const amount = input.amount == null || !Number.isFinite(Number(input.amount)) ? "" : money(Number(input.amount)).toFixed(2);
  const account = String(input.payeeAccount ?? "").replace(/\D/g, "");
  return [ref, date, time, amount, account].join("|");
}

export function evaluateSlipToBillMatch(input: {
  slipAmounts: number[];
  billGrandTotals: number[];
  billPreVatBases?: number[];
  candidateWhtRatesPct?: number[];
  pennyTolerance?: number;
}): {
  matched: boolean;
  matchKind: "EXACT" | "PENNY_TOLERANCE" | "WHT_DEDUCTED" | "PARTIAL_UNDERPAID" | "OVERPAID";
  slipSum: number;
  billSum: number;
  variance: number;
  inferredWhtRatePct: number | null;
  inferredWhtAmount: number;
} {
  const slipSum = money(input.slipAmounts.reduce((sum, value) => sum + (Number(value) || 0), 0));
  const billSum = money(input.billGrandTotals.reduce((sum, value) => sum + (Number(value) || 0), 0));
  const variance = money(slipSum - billSum);
  const tolerance = Number.isFinite(input.pennyTolerance) ? Number(input.pennyTolerance) : 1;
  const bases = input.billPreVatBases?.length
    ? input.billPreVatBases
    : input.billGrandTotals;
  const baseSum = money(bases.reduce((sum, value) => sum + (Number(value) || 0), 0));
  const rates = input.candidateWhtRatesPct?.length ? input.candidateWhtRatesPct : [1, 2, 3, 5];
  const blank = {
    slipSum,
    billSum,
    variance,
    inferredWhtRatePct: null as number | null,
    inferredWhtAmount: 0,
  };
  if (Math.abs(variance) <= 0.004) return { ...blank, matched: true, matchKind: "EXACT" };
  if (Math.abs(variance) <= tolerance) return { ...blank, matched: true, matchKind: "PENNY_TOLERANCE" };
  for (const rate of rates) {
    for (const base of [baseSum, billSum]) {
      const wht = money((base * rate) / 100);
      if (Math.abs(slipSum - money(billSum - wht)) <= tolerance) {
        return { ...blank, matched: true, matchKind: "WHT_DEDUCTED", inferredWhtRatePct: rate, inferredWhtAmount: wht };
      }
    }
  }
  if (slipSum + tolerance < billSum) return { ...blank, matched: false, matchKind: "PARTIAL_UNDERPAID" };
  return { ...blank, matched: false, matchKind: "OVERPAID" };
}
