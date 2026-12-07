import { formatFnbDateTH } from "@/lib/utils/fnb-format";

export { formatFnbDateTH };

export function formatFnbDateYYMMDD(dateInput: string | Date | null | undefined): string {
  return formatFnbDateTH(dateInput);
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
