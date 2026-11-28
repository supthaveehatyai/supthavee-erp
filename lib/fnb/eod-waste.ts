import type { FnbEodWasteBreakdown, FnbEodWasteComponent, FnbEodWasteLine } from "@/types/fnb";

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function num(value: unknown): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
}

function urls(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter((item) => item.startsWith("http"));
  const one = text(value);
  return one.startsWith("http") ? [one] : [];
}

function componentOf(value: unknown): FnbEodWasteComponent | null {
  const row = recordOf(value);
  const shortCode = text(row.short_code || row.shortCode);
  const nameTh = text(row.name_th || row.nameTh);
  if (!shortCode && !nameTh) return null;
  return {
    shortCode,
    nameTh,
    rawQty: num(row.raw_qty ?? row.rawQty),
    uom: text(row.uom) || "g",
    unitCostThb: num(row.unit_cost_thb ?? row.unitCostThb),
    lineCostThb: num(row.line_cost_thb ?? row.lineCostThb),
  };
}

function lineOf(value: unknown): FnbEodWasteLine | null {
  const row = recordOf(value);
  const code = text(row.item_code || row.code || row.short_code || row.prep_base_code);
  const nameTh = text(row.name_th || row.nameTh || row.item_name_th);
  if (!code && !nameTh) return null;
  const pctRaw = row.waste_pct_of_brewed ?? row.wastePct;
  const bom = (Array.isArray(row.bom_components) ? row.bom_components : Array.isArray(row.bom) ? row.bom : []).flatMap((item) => {
    const component = componentOf(item);
    return component ? [component] : [];
  });
  return {
    code: code || nameTh,
    nameTh: nameTh || code,
    brewedTodayQty: num(row.brewed_today_qty ?? row.brewedTodayQty),
    wastedQty: num(row.wasted_qty ?? row.wastedQty ?? row.qty),
    uom: text(row.uom) || "ml",
    wastePct: pctRaw == null || pctRaw === "" ? null : num(pctRaw),
    photoUrls: urls(row.photo_urls ?? row.photoUrls ?? row.photo_url),
    costThb: num(row.cost_thb ?? row.costThb ?? row.line_cost_thb),
    formulaNote: text(row.formula_note || row.formulaNote),
    bom,
  };
}

export function parseEodWasteBreakdown(data: unknown): FnbEodWasteBreakdown | null {
  const root = recordOf(data);
  const nested = recordOf(root.eod_waste_breakdown || root.breakdown);
  const payload = Object.keys(nested).length > 0 ? nested : root;
  const rawLines = Array.isArray(payload.lines) ? payload.lines : Array.isArray(payload.items) ? payload.items : [];
  const lines = rawLines.flatMap((item) => {
    const line = lineOf(item);
    return line ? [line] : [];
  });
  const total = num(payload.total_waste_cost_thb ?? payload.totalCostThb);
  if (lines.length === 0 && total <= 0 && !text(payload.recorded_by || payload.recordedBy)) return null;
  return {
    itemCount: num(payload.item_count ?? payload.itemCount) || lines.length,
    recordedBy: text(payload.recorded_by || payload.recordedBy),
    recordedAt: text(payload.recorded_at || payload.recordedAt),
    totalCostThb: total || lines.reduce((sum, line) => sum + line.costThb, 0),
    lines,
  };
}
