import type { FnbStageConfirmation } from "@/types/fnb";

const OPENING_SECTIONS = [1, 2, 3, 4, 5, 6, 7];
const CLOSING_SECTIONS = [1, 2, 3, 4];

export function sectionNumber(stage: "OPENING" | "CLOSING", sectionKey: string): number | null {
  if (sectionKey.includes("_SPOT_")) return null;
  if (sectionKey.startsWith("CLOSE_")) {
    const closeNo = Number(sectionKey.split("_")[1]);
    return closeNo >= 1 && closeNo <= 4 ? closeNo : null;
  }
  if (stage === "OPENING") {
    if (sectionKey.startsWith("SEC_7")) return 7;
    const match = sectionKey.match(/^SEC_(\d+)/);
    const value = match ? Number(match[1]) : 0;
    return value >= 1 && value <= 7 ? value : null;
  }
  if (sectionKey.startsWith("SEC_2") || sectionKey.startsWith("CL_SPOT")) return 2;
  if (sectionKey.startsWith("SEC_1")) return 1;
  if (sectionKey.startsWith("SEC_3")) return 3;
  if (sectionKey.startsWith("SEC_4")) return 4;
  return null;
}

export function formatSectionList(numbers: number[]): string {
  const unique = [...new Set(numbers)].sort((left, right) => left - right);
  const parts: string[] = [];
  let index = 0;
  while (index < unique.length) {
    let end = index;
    while (end + 1 < unique.length && unique[end + 1] === unique[end] + 1) end += 1;
    parts.push(end > index ? `${unique[index]}–${unique[end]}` : String(unique[index]));
    index = end + 1;
  }
  return parts.join(", ");
}

export function nicknameFromStaff(name: string, staff: { name: string; fullName?: string }[]): string {
  const raw = name.trim();
  if (!raw) return raw;
  const exact = staff.find((person) => person.fullName && person.fullName.trim() === raw && person.name.trim());
  if (exact && exact.name.trim() !== raw) return exact.name.trim();
  const nested = staff.find((person) => person.fullName && person.fullName.trim().length > 1 && raw.includes(person.fullName.trim()) && person.name.trim());
  if (nested && nested.name.trim() !== raw) return nested.name.trim();
  return raw;
}

export function progressSummary(stage: "OPENING" | "CLOSING", rows: FnbStageConfirmation[], staff: { name: string; fullName?: string }[] = [], requiredSections?: number[]): { done: number; total: number; badges: string[] } {
  const activeNos = requiredSections && requiredSections.length > 0 ? requiredSections : (stage === "OPENING" ? OPENING_SECTIONS : CLOSING_SECTIONS);
  const allowedSet = new Set(activeNos);
  const byStaff = new Map<string, number[]>();
  const done = new Set<number>();
  for (const row of rows) {
    const number = sectionNumber(stage, row.sectionKey);
    if (!number || !allowedSet.has(number)) continue;
    done.add(number);
    const name = nicknameFromStaff(row.confirmedByName, staff);
    const list = byStaff.get(name) ?? [];
    list.push(number);
    byStaff.set(name, list);
  }
  const badges = [...byStaff.entries()].map(([name, numbers]) => `👤 ${name}: หมวด ${formatSectionList(numbers)}`);
  return { done: done.size, total: activeNos.length, badges };
}

export function bangkokWeekday(iso: string): number {
  const date = new Date(`${iso.slice(0, 10)}T12:00:00+07:00`);
  return Number.isNaN(date.getTime()) ? 0 : date.getUTCDay();
}

export function bangkokHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", hourCycle: "h23" }).format(now));
}

export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso.slice(0, 10)}T12:00:00+07:00`);
  date.setDate(date.getDate() + days);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(date);
}

export function shortThaiDate(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split("-");
  if (!year || !month || !day) return iso;
  return `${Number(day)}/${Number(month)}`;
}

export function bangkokClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date)} น.`;
}
