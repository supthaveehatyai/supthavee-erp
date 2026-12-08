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

export function zoneDiscreteStockText(qty: number, row: { recipe_uom: string; recipe_per_count_uom: number; count_uom: string; base_uom_label?: string | null; packs_per_carton: number; carton_uom_label: string }): string | null {
  const per = Number(row.recipe_per_count_uom) || 0;
  if (row.recipe_uom !== "pcs" || per <= 1) return null;
  if (!Number.isFinite(qty)) return "0";
  const totalSub = Math.round(qty * per);
  const base = row.base_uom_label || "ชิ้น";
  const count = row.count_uom || "ชิ้น";
  if (totalSub === 0) return "0";
  const negative = totalSub < 0;
  const abs = Math.abs(totalSub);
  const sign = negative ? "-" : "";
  if (abs < per) return `${sign}${abs} ${base}`;
  const packs = Math.trunc(abs / per);
  const rem = abs % per;
  if (rem === 0) return zoneStockText(negative ? -packs : packs, row.packs_per_carton, row.carton_uom_label);
  return `${sign}${packs} ${count} + ${rem} ${base}`;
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
