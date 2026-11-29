export function formatFnbDateYYMMDD(dateInput: string | Date | null | undefined): string {
  if (dateInput == null || dateInput === "") return "-";
  if (typeof dateInput === "string") {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateInput.trim());
    if (match) return `${match[1].slice(-2)}/${match[2]}/${match[3]}`;
  }
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "-";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  if (!year || !month || !day) return "-";
  return `${year.slice(-2)}/${month}/${day}`;
}

export function addFnbCalendarDays(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return iso.slice(0, 10);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function positiveShelfDays(value: unknown, fallback = 0): number {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? Math.trunc(days) : fallback;
}

export function correctOpenedExpiry(opened: string, stored: string, days: number): string {
  const openDay = opened.slice(0, 10);
  const storedDay = stored.slice(0, 10);
  if (days > 0 && /^\d{4}-\d{2}-\d{2}$/.test(openDay) && (!/^\d{4}-\d{2}-\d{2}$/.test(storedDay) || storedDay <= openDay)) {
    return addFnbCalendarDays(openDay, days);
  }
  return storedDay || stored;
}
