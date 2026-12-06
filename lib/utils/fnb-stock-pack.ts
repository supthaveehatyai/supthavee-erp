export function wholeCount(qty: number): number {
  if (!Number.isFinite(qty)) return 0;
  const rounded = Math.round(qty * 1000) / 1000;
  return Math.trunc(rounded + Math.sign(rounded) * 0.0000001);
}

export function cartonParts(qty: number, packsPerCarton: number): { cartons: number; loose: number } | null {
  const packs = Number(packsPerCarton) || 0;
  const whole = Math.abs(wholeCount(qty));
  if (packs < 2 || whole < packs) return null;
  return { cartons: Math.floor(whole / packs), loose: whole % packs };
}

export function zoneStockText(qty: number, packsPerCarton: number, cartonLabel: string): string {
  const whole = wholeCount(qty);
  const parts = cartonParts(whole, packsPerCarton);
  const carton = cartonLabel || "ลัง";
  return parts ? `${whole} (${parts.cartons} ${carton})` : String(whole);
}

export function daysUntilBangkok(iso: string): number | null {
  const match = iso.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const todayMatch = today.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (!todayMatch) return null;
  const target = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const start = Date.UTC(Number(todayMatch[1]), Number(todayMatch[2]) - 1, Number(todayMatch[3]));
  return Math.round((target - start) / 86400000);
}
