function money(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

export function calculateThaiSsoContribution(wage: number, enrolled = true): {
  employee: number;
  employer: number;
  base: number;
} {
  if (!enrolled) return { employee: 0, employer: 0, base: 0 };
  const base = Math.min(15000, Math.max(0, Number(wage) || 0));
  const amount = Math.min(750, money(base * 0.05));
  return { employee: amount, employer: amount, base: money(base) };
}

export function calculateHarvestProfitShare(input: {
  grossLatexBaht: number;
  expenseBaht: number;
  ownerSharePct: number;
}): { net: number; owner: number; tapper: number } {
  const net = money((Number(input.grossLatexBaht) || 0) - (Number(input.expenseBaht) || 0));
  const ownerPct = Math.min(100, Math.max(0, Number(input.ownerSharePct) || 0));
  const owner = money((net * ownerPct) / 100);
  return { net, owner, tapper: money(net - owner) };
}
