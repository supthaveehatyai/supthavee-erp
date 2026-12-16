function money(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

const LAND_TAX_RATE: Record<"AGRICULTURAL" | "RESIDENTIAL_MAIN" | "RESIDENTIAL_OTHER" | "COMMERCIAL_OR_RENTAL", number> = {
  AGRICULTURAL: 0.01,
  RESIDENTIAL_MAIN: 0.02,
  RESIDENTIAL_OTHER: 0.02,
  COMMERCIAL_OR_RENTAL: 0.3,
};

export function calculateStraightLineDepreciation(input: {
  costBaht: number;
  salvageValueBaht?: number;
  usefulLifeYears: number;
  daysInPeriod?: number;
  daysInYear?: number;
}): { depreciableBase: number; annualDepreciation: number; monthlyDepreciation: number; periodDepreciation: number } {
  const cost = Math.max(0, Number(input.costBaht) || 0);
  const salvage = Math.min(cost, Math.max(0, Number(input.salvageValueBaht) || 0));
  const depreciableBase = money(cost - salvage);
  const life = Number(input.usefulLifeYears) || 0;
  const annualDepreciation = life > 0 ? money(depreciableBase / life) : 0;
  const monthlyDepreciation = money(annualDepreciation / 12);
  const days = Number(input.daysInPeriod);
  const yearDays = Number(input.daysInYear) > 0 ? Number(input.daysInYear) : 365;
  const periodDepreciation = Number.isFinite(days) && days > 0 ? money((annualDepreciation * days) / yearDays) : monthlyDepreciation;
  return { depreciableBase, annualDepreciation, monthlyDepreciation, periodDepreciation };
}

export function calculateCapexPaybackSummary(input: {
  totalCapexBaht: number;
  cumulativeNetOperatingCashflowBaht: number;
  monthsElapsed: number;
}): { remainingToRecoverBaht: number; recoveredPct: number; estimatedPaybackMonths: number | null } {
  const total = Math.max(0, Number(input.totalCapexBaht) || 0);
  const cash = Number(input.cumulativeNetOperatingCashflowBaht) || 0;
  const months = Math.max(0, Number(input.monthsElapsed) || 0);
  const monthly = months > 0 ? cash / months : 0;
  return {
    remainingToRecoverBaht: money(Math.max(0, total - cash)),
    recoveredPct: total > 0 ? money((cash / total) * 100) : 0,
    estimatedPaybackMonths: monthly > 0 ? money(total / monthly) : null,
  };
}

export function calculateThaiLandAndBuildingTax(input: {
  usageCategory: "AGRICULTURAL" | "RESIDENTIAL_MAIN" | "RESIDENTIAL_OTHER" | "COMMERCIAL_OR_RENTAL" | "VACANT_LAND";
  appraisedValueBaht: number;
  isIndividualOwner?: boolean;
  vacantConsecutiveYears?: number;
}): { exemptedBaht: number; taxableValueBaht: number; effectiveRatePct: number; annualTaxBaht: number } {
  const appraised = Math.max(0, Number(input.appraisedValueBaht) || 0);
  const individualExempt = input.isIndividualOwner === true && (input.usageCategory === "AGRICULTURAL" || input.usageCategory === "RESIDENTIAL_MAIN");
  const exemptedBaht = individualExempt ? Math.min(appraised, 50_000_000) : 0;
  const taxableValueBaht = money(appraised - exemptedBaht);
  const vacantSteps = Math.max(0, Math.floor((Number(input.vacantConsecutiveYears) || 0) / 3));
  const rate = input.usageCategory === "VACANT_LAND"
    ? Math.min(3, 0.3 + vacantSteps * 0.3)
    : LAND_TAX_RATE[input.usageCategory];
  const annualTaxBaht = money((taxableValueBaht * rate) / 100);
  return {
    exemptedBaht: money(exemptedBaht),
    taxableValueBaht,
    effectiveRatePct: taxableValueBaht > 0 ? rate : 0,
    annualTaxBaht,
  };
}
