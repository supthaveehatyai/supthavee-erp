export type ShelfLifeUnit = "DAYS" | "MONTHS" | "YEARS";
export type DateStampMode = "MFD" | "EXP";

const NO_OPEN_WEIGHT = new Set(["PACKAGING", "MERCHANDISE", "BAKERY_FROZEN", "CONE"]);

export function shelfLifeUnit(value: string | null | undefined): ShelfLifeUnit {
  const unit = (value || "").trim().toUpperCase();
  if (unit === "DAY" || unit === "DAYS" || unit === "วัน") return "DAYS";
  if (unit === "YEAR" || unit === "YEARS" || unit === "ปี") return "YEARS";
  return "MONTHS";
}

export function dateStampMode(value: string | null | undefined): DateStampMode {
  return (value || "").trim().toUpperCase() === "EXP" ? "EXP" : "MFD";
}

export function shelfLifeLabel(value: number, unit: string | null | undefined): string {
  const amount = Math.max(0, Math.trunc(Number(value) || 0));
  const normalized = shelfLifeUnit(unit);
  if (normalized === "DAYS") return `${amount} วัน`;
  if (normalized === "YEARS") return `${amount} ปี`;
  return `${amount} เดือน`;
}

function isoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseChinese8DigitDate(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const compact = text.replace(/[./]/g, "-");
  const eight = compact.match(/^(\d{4})(\d{2})(\d{2})$/);
  const ymd = compact.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const dmy = compact.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  let year = 0;
  let month = 0;
  let day = 0;
  if (eight) {
    year = Number(eight[1]);
    month = Number(eight[2]);
    day = Number(eight[3]);
  } else if (ymd) {
    year = Number(ymd[1]);
    month = Number(ymd[2]);
    day = Number(ymd[3]);
  } else if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
  } else {
    return null;
  }
  if (year >= 2400) year -= 543;
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return isoDate(year, month, day);
}

export function calcExpiryDateFromMfg(mfgDateStr: string, value: number, unit: ShelfLifeUnit): string | null {
  const parsed = parseChinese8DigitDate(mfgDateStr);
  const amount = Math.trunc(Number(value) || 0);
  if (!parsed || amount <= 0) return null;
  const [yearText, monthText, dayText] = parsed.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (unit === "DAYS") {
    const next = new Date(Date.UTC(year, month - 1, day + amount));
    return isoDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  }
  const months = unit === "YEARS" ? amount * 12 : amount;
  const cursor = month - 1 + months;
  const nextYear = year + Math.floor(cursor / 12);
  const nextMonth = (cursor % 12) + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return isoDate(nextYear, nextMonth, Math.min(day, lastDay));
}

export function bangkokTodayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(now);
}

export function daysUntilDate(iso: string | null | undefined, today = bangkokTodayIso()): number | null {
  const day = (iso || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const target = Date.parse(`${day}T00:00:00Z`);
  const start = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(target) || !Number.isFinite(start)) return null;
  return Math.round((target - start) / 86400000);
}

export const FNB_EXPIRY_ALERT_THRESHOLDS = {
  RED_DAYS: 7,
  ORANGE_DAYS: 14,
  YELLOW_DAYS: 30,
} as const;

export function expiryAlertBadgeMeta(isoDate: string | null | undefined): { daysLeft: number | null; tier: "EXPIRED" | "RED" | "ORANGE" | "YELLOW" | "GREEN" | "NONE"; label: string; badgeClass: string } {
  const daysLeft = daysUntilDate(isoDate);
  if (daysLeft == null) return { daysLeft: null, tier: "NONE", label: "", badgeClass: "bg-slate-100 text-slate-600" };
  if (daysLeft < 0) return { daysLeft, tier: "EXPIRED", label: `เลยกำหนด ${Math.abs(daysLeft)} วัน`, badgeClass: "bg-red-100 text-red-800" };
  if (daysLeft === 0) return { daysLeft, tier: "RED", label: "หมดอายุวันนี้", badgeClass: "bg-red-100 text-red-800" };
  const label = `อีก ${daysLeft} วัน`;
  if (daysLeft <= FNB_EXPIRY_ALERT_THRESHOLDS.RED_DAYS) return { daysLeft, tier: "RED", label, badgeClass: "bg-red-100 text-red-800" };
  if (daysLeft <= FNB_EXPIRY_ALERT_THRESHOLDS.ORANGE_DAYS) return { daysLeft, tier: "ORANGE", label, badgeClass: "bg-orange-100 text-orange-900" };
  if (daysLeft <= FNB_EXPIRY_ALERT_THRESHOLDS.YELLOW_DAYS) return { daysLeft, tier: "YELLOW", label, badgeClass: "bg-yellow-100 text-yellow-900" };
  return { daysLeft, tier: "GREEN", label, badgeClass: "bg-emerald-100 text-emerald-800" };
}

export function formatThaiDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  if (!year || !month || !day) return iso;
  return `${day}/${month}/${year}`;
}

export function openPackNetQty(grossGrams: number, tareGrams: number, specificGravity: number, recipeUom: string): number {
  const netGrams = Math.max(Number(grossGrams) - Number(tareGrams || 0), 0);
  if ((recipeUom || "").toLowerCase() === "ml") return Math.round((netGrams / Math.max(Number(specificGravity) || 1, 0.1)) * 100) / 100;
  return Math.round(netGrams * 100) / 100;
}

export function hidesOpenPackWeight(category: string): boolean {
  return NO_OPEN_WEIGHT.has(category);
}
