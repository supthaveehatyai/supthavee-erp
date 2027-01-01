import type { EnterpriseCalendarDay } from "@/types/enterprise-calendar";

const FIXED_SOLAR_HOLIDAYS: { md: string; titleTh: string; isMajor: boolean }[] = [
  { md: "01-01", titleTh: "วันขึ้นปีใหม่", isMajor: true },
  { md: "04-06", titleTh: "วันจักรี", isMajor: false },
  { md: "04-13", titleTh: "วันสงกรานต์", isMajor: true },
  { md: "04-14", titleTh: "วันสงกรานต์", isMajor: true },
  { md: "04-15", titleTh: "วันสงกรานต์", isMajor: true },
  { md: "05-01", titleTh: "วันแรงงานแห่งชาติ", isMajor: true },
  { md: "05-04", titleTh: "วันฉัตรมงคล", isMajor: false },
  { md: "06-03", titleTh: "วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี", isMajor: false },
  { md: "07-28", titleTh: "วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว", isMajor: false },
  { md: "08-12", titleTh: "วันแม่แห่งชาติ", isMajor: false },
  { md: "10-13", titleTh: "วันนวมินทรมหาราช", isMajor: false },
  { md: "10-23", titleTh: "วันปิยมหาราช", isMajor: false },
  { md: "12-05", titleTh: "วันพ่อแห่งชาติ", isMajor: false },
  { md: "12-10", titleTh: "วันรัฐธรรมนูญ", isMajor: false },
  { md: "12-31", titleTh: "วันสิ้นปี", isMajor: true },
];

function isoOf(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function weekdayUtc(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return 0;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

function addDaysIso(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return isoOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function generateThaiStandardHolidaysForYear(year: number, includeSubstitutes = true): { date: string; titleTh: string; isMajor: boolean; isSubstitute: boolean }[] {
  const holidays = FIXED_SOLAR_HOLIDAYS.map((item) => ({
    date: `${year}-${item.md}`,
    titleTh: item.titleTh,
    isMajor: item.isMajor,
    isSubstitute: false,
  }));
  if (!includeSubstitutes) return holidays;
  const occupied = new Set(holidays.map((item) => item.date));
  const substitutes: { date: string; titleTh: string; isMajor: boolean; isSubstitute: boolean }[] = [];
  for (const holiday of holidays) {
    const weekday = weekdayUtc(holiday.date);
    if (weekday !== 0 && weekday !== 6) continue;
    let cursor = addDaysIso(holiday.date, 1);
    while (weekdayUtc(cursor) === 0 || weekdayUtc(cursor) === 6 || occupied.has(cursor)) {
      cursor = addDaysIso(cursor, 1);
    }
    occupied.add(cursor);
    substitutes.push({
      date: cursor,
      titleTh: `วันหยุดชดเชย${holiday.titleTh}`,
      isMajor: holiday.isMajor,
      isSubstitute: true,
    });
  }
  return [...holidays, ...substitutes].sort((left, right) => left.date.localeCompare(right.date));
}

export function expandIsoDateRange(startIso: string, endIso: string, maxDays = 31): string[] {
  const start = startIso.slice(0, 10);
  const end = (endIso || startIso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return [];
  const dates: string[] = [];
  let cursor = start;
  while (cursor <= end && dates.length < maxDays) {
    dates.push(cursor);
    cursor = addDaysIso(cursor, 1);
  }
  return dates;
}

export function calendarEntryAppliesToBranch(entry: Pick<EnterpriseCalendarDay, "branchCodes" | "isActive">, branchCode?: string | null): boolean {
  return entry.isActive !== false && (entry.branchCodes.length === 0 || !branchCode || entry.branchCodes.includes(branchCode));
}
