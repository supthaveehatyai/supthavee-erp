const DISCRETE_UNITS = new Set([
  "ชิ้น",
  "อัน",
  "ใบ",
  "ไส้กรอง",
  "ชุด",
  "แท่ง",
  "แผ่น",
  "เล่ม",
  "โคน",
  "ม้วน",
  "คู่",
  "แถว",
  "แพ็ค",
  "ห่อ",
  "มัด",
  "ถุง",
  "ซอง",
  "ขวด",
  "กล่อง",
  "กระป๋อง",
  "แกลลอน",
  "ถัง",
  "หลอด",
  "เส้น",
  "คัน",
  "เม็ด",
  "ก้อน",
  "ข้าง",
  "ลูก",
  "ลัง",
  "กระสอบ",
  "ml",
]);

export function formatFnbQty(qty: number | string | null | undefined, uom?: string, allowDecimal?: boolean): string {
  const amount = Number(qty ?? 0);
  const safe = Number.isFinite(amount) ? amount : 0;
  const unit = (uom || "").trim();
  const discrete = DISCRETE_UNITS.has(unit) || allowDecimal === false || Number.isInteger(safe);
  const shown = discrete
    ? Math.round(safe).toLocaleString("en-US")
    : String(Number(safe.toFixed(2)));
  return unit ? `${shown} ${unit}` : shown;
}

export function produceProfile(item: {
  is_catch_weight_produce?: boolean | null;
  piece_uom_label?: string | null;
  avg_gross_grams_per_piece?: number | null;
  prep_yield_pct?: number | null;
} | null | undefined) {
  const label = (item?.piece_uom_label || "").trim() || "ลูก";
  const avg = Number(item?.avg_gross_grams_per_piece) > 0 ? Number(item?.avg_gross_grams_per_piece) : 110;
  const yieldPct = Number(item?.prep_yield_pct) > 0 ? Number(item?.prep_yield_pct) : 80;
  return {
    enabled: item?.is_catch_weight_produce === true,
    label,
    avg,
    yieldPct,
    usablePerPiece: Math.round((avg * yieldPct) / 100),
  };
}

function beYear(year: number): number {
  return year >= 2400 ? year : year + 543;
}

function two(value: string | number): string {
  return String(value).padStart(2, "0");
}

function datePartsTH(day: string, month: string, year: number): string {
  return `${two(day)}/${two(month)}/${beYear(year)}`;
}

function bangkokClock(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(pick("year"));
  const month = pick("month");
  const day = pick("day");
  if (!year || !month || !day) return "—";
  return datePartsTH(day, month, year);
}

export function formatFnbDateTH(input: string | Date | null | undefined): string {
  if (input == null) return "—";
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? "—" : bangkokClock(input);
  const raw = input.trim();
  if (!raw || raw === "-" || raw === "—" || raw === "–") return "—";
  const ymd = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw);
  if (ymd) return datePartsTH(ymd[3], ymd[2], Number(ymd[1]));
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(raw);
  if (dmy) return datePartsTH(dmy[1], dmy[2], Number(dmy[3]));
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  return bangkokClock(date);
}

function bangkokParts(input: string | Date): { year: number; month: number; day: number; hour: number; minute: number } | null {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  if (!year || !month || !day) return null;
  return { year, month, day, hour: pick("hour") || 0, minute: pick("minute") || 0 };
}

export function formatShortDateTH(input: string | Date | null | undefined): string {
  return formatFnbDateTH(input);
}

export function formatFnbDateTimeTH(input: string | Date | null | undefined): string {
  if (input == null) return "—";
  if (typeof input === "string") {
    const raw = input.trim();
    if (!raw || raw === "-" || raw === "—" || raw === "–") return "—";
    if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(raw)) return formatFnbDateTH(raw);
  }
  if (input instanceof Date && Number.isNaN(input.getTime())) return "—";
  const day = formatFnbDateTH(input);
  const clock = formatTimeHHMM(input);
  if (day === "—" || clock === "—") return "—";
  return `${day} · ${clock} น.`;
}

export function formatFnbAgeBadgeTH(input: string | Date | null | undefined, nowMs = Date.now()): { label: string; tone: "fresh" | "warn" | "stale" } | null {
  if (input == null || input === "") return null;
  if (typeof input === "string" && (!input.trim() || input.trim() === "-" || input.trim() === "—" || input.trim() === "–")) return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const diffMin = Math.max(0, Math.floor((nowMs - date.getTime()) / 60000));
  if (diffMin < 1) return { label: "เพิ่งส่งเมื่อสักครู่", tone: "fresh" };
  if (diffMin <= 59) return { label: `เพิ่งส่ง ${diffMin} นาทีที่แล้ว`, tone: "fresh" };
  if (diffMin <= 359) return { label: `ค้าง ${Math.floor(diffMin / 60)} ชม.`, tone: "fresh" };
  if (diffMin <= 1439) return { label: `ค้าง ${Math.floor(diffMin / 60)} ชม.`, tone: "warn" };
  return { label: `ค้าง ${Math.floor(diffMin / 1440)} วัน`, tone: "stale" };
}

export function formatTimeHHMM(input: string | Date | null | undefined): string {
  if (input == null || input === "") return "—";
  if (typeof input === "string") {
    const raw = input.trim();
    if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(raw)) return "—";
    const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(raw);
    if (dmy) return dmy[4] ? `${two(dmy[4])}:${dmy[5]}` : "—";
  }
  const parts = bangkokParts(input);
  if (!parts) return "—";
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export function formatPrepPortionPct(packsDeducted: number, brewPortionMode?: string): string {
  const mode = (brewPortionMode || "").trim().toUpperCase();
  if (mode === "PCT_25") return "25%";
  if (mode === "PCT_50") return "50%";
  if (mode === "PCT_75") return "75%";
  const packs = Number(packsDeducted);
  if (Number.isFinite(packs) && packs > 0 && packs < 1) return `${Math.round(packs * 100)}%`;
  if (mode === "FULL_RECIPE" || mode === "1" || packs === 1) return "100%";
  if (Number.isFinite(packs) && packs > 1 && packs <= 100 && Number.isInteger(packs)) return `${Math.round(packs)}%`;
  if (Number.isFinite(packs) && packs > 0) return `${Math.round(packs * 100)}%`;
  return "100%";
}
