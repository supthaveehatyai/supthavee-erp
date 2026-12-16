function two(value: string | number): string {
  return String(value).padStart(2, "0");
}

function beYear(year: number): number {
  return year >= 2400 ? year : year + 543;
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

function emptyDate(input: string | Date | null | undefined): boolean {
  if (input == null) return true;
  if (typeof input === "string") {
    const raw = input.trim();
    return !raw || raw === "-" || raw === "—" || raw === "–";
  }
  return Number.isNaN(input.getTime());
}

export function formatSystemDateTH(input: string | Date | null | undefined): string {
  if (typeof input !== "string") {
    if (!(input instanceof Date) || Number.isNaN(input.getTime())) return "—";
    return bangkokClock(input);
  }
  if (emptyDate(input)) return "—";
  const raw = input.trim();
  const ymd = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw);
  if (ymd) return datePartsTH(ymd[3], ymd[2], Number(ymd[1]));
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(raw);
  if (dmy) return datePartsTH(dmy[1], dmy[2], Number(dmy[3]));
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  return bangkokClock(date);
}

export function formatSystemDateTimeTH(input: string | Date | null | undefined): string {
  if (emptyDate(input)) return "—";
  const day = formatSystemDateTH(input);
  if (typeof input === "string" && /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(input.trim())) return day;
  const parts = bangkokParts(input as string | Date);
  if (!parts || day === "—") return "—";
  return `${day} · ${two(parts.hour)}:${two(parts.minute)} น.`;
}

export function formatSystemAgeBadgeTH(
  input: string | Date | null | undefined,
  nowMs?: number,
): { label: string; tone: "fresh" | "warn" | "stale" } | null {
  if (emptyDate(input)) return null;
  const date = input instanceof Date ? input : new Date(input as string);
  if (Number.isNaN(date.getTime())) return null;
  const now = nowMs ?? Date.now();
  const diffMin = Math.max(0, Math.floor((now - date.getTime()) / 60000));
  if (diffMin < 1) return { label: "เพิ่งส่งเมื่อสักครู่", tone: "fresh" };
  if (diffMin <= 59) return { label: `เพิ่งส่ง ${diffMin} นาทีที่แล้ว`, tone: "fresh" };
  if (diffMin <= 1439) return { label: `ค้าง ${Math.floor(diffMin / 60)} ชม.`, tone: diffMin <= 359 ? "fresh" : "warn" };
  return { label: `ค้าง ${Math.floor(diffMin / 1440)} วัน`, tone: "stale" };
}

export function bangkokTodayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
