export type StorefrontScheduleMode = "DAILY_SAME" | "MON_SAT_SUN_CLOSED" | "WEEKDAY_WEEKEND" | "CUSTOM_7DAY";

export type StorefrontDaySlot = { open: string; close: string; closed: boolean };

export type StorefrontHoursJson = {
  mode: StorefrontScheduleMode;
  days: Record<string, StorefrontDaySlot>;
  note?: string;
};

export type HolidayOverrideConfig = {
  start: string | null;
  end: string | null;
  mode: "CLOSED" | "CUSTOM_HOURS" | null;
  open: string | null;
  close: string | null;
  note: string | null;
};

export type StorefrontLiveStatus = {
  code: string;
  badgeText: string;
  badgeColor: string;
  upcomingHolidayText: string;
  activeHolidayRangeText: string;
};

const DAY_NAMES = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const WEEK_FROM_MONDAY = [1, 2, 3, 4, 5, 6, 0];
const MODES = new Set<StorefrontScheduleMode>(["DAILY_SAME", "MON_SAT_SUN_CLOSED", "WEEKDAY_WEEKEND", "CUSTOM_7DAY"]);

function clockOr(value: unknown, fallback: string): string {
  const match = String(value ?? "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return fallback;
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

function slotOf(value: unknown, fallbackOpen: string, fallbackClose: string): StorefrontDaySlot {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    open: clockOr(row.open, fallbackOpen),
    close: clockOr(row.close, fallbackClose),
    closed: row.closed === true,
  };
}

function fillDays(source: unknown, fallbackOpen: string, fallbackClose: string): Record<string, StorefrontDaySlot> {
  const days = source && typeof source === "object" ? source as Record<string, unknown> : {};
  return Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [String(day), slotOf(days[String(day)], fallbackOpen, fallbackClose)]));
}

export function bangkokNowParts(now = new Date()): { date: string; weekday: number; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]));
  const weekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[parts.weekday] ?? 0;
  const hour = String(Math.min(23, Number(parts.hour) || 0)).padStart(2, "0");
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday, time: `${hour}:${parts.minute}` };
}

export function formatThaiDate(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${Number(match[1]) + 543}`;
}

export function normalizeStorefrontHours(raw: unknown, fallbackOpen = "08:00", fallbackClose = "20:00"): StorefrontHoursJson {
  let value = raw;
  if (typeof raw === "string" && raw.trim()) {
    try { value = JSON.parse(raw); } catch { value = null; }
  }
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const mode = MODES.has(row.mode as StorefrontScheduleMode) ? row.mode as StorefrontScheduleMode : "DAILY_SAME";
  const note = typeof row.note === "string" && row.note.trim() ? row.note.trim() : undefined;
  return { mode, days: fillDays(row.days, fallbackOpen, fallbackClose), ...(note ? { note } : {}) };
}

export function buildStorefrontHoursFromPreset(mode: StorefrontScheduleMode, params: {
  dailyOpen: string;
  dailyClose: string;
  weekendOpen?: string;
  weekendClose?: string;
  sundayClosed?: boolean;
  customDays?: Record<string, StorefrontDaySlot>;
  note?: string;
}): StorefrontHoursJson {
  const open = clockOr(params.dailyOpen, "08:00");
  const close = clockOr(params.dailyClose, "20:00");
  const weekendOpen = clockOr(params.weekendOpen, open);
  const weekendClose = clockOr(params.weekendClose, close);
  const days = fillDays(params.customDays, open, close);
  if (mode === "DAILY_SAME") {
    for (const day of [0, 1, 2, 3, 4, 5, 6]) days[String(day)] = { open, close, closed: false };
  } else if (mode === "MON_SAT_SUN_CLOSED") {
    for (const day of [1, 2, 3, 4, 5, 6]) days[String(day)] = { open, close, closed: false };
    days["0"] = { open, close, closed: params.sundayClosed !== false };
  } else if (mode === "WEEKDAY_WEEKEND") {
    for (const day of [1, 2, 3, 4, 5]) days[String(day)] = { open, close, closed: false };
    days["6"] = { open: weekendOpen, close: weekendClose, closed: false };
    days["0"] = { open: weekendOpen, close: weekendClose, closed: params.sundayClosed === true };
  } else {
    for (const day of [0, 1, 2, 3, 4, 5, 6]) days[String(day)] = slotOf(params.customDays?.[String(day)], open, close);
  }
  return { mode, days, ...(params.note?.trim() ? { note: params.note.trim() } : {}) };
}

function daySpan(days: number[]): string {
  if (days.length === 1) return `วัน${DAY_NAMES[days[0]]}`;
  return `${DAY_NAMES[days[0]]}–${DAY_NAMES[days[days.length - 1]]}`;
}

function minutesOf(clock: string): number {
  const [hour, minute] = clock.split(":").map(Number);
  return hour * 60 + minute;
}

function minusMinutes(clock: string, minutes: number): string {
  const total = ((minutesOf(clock) - minutes) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function formatStorefrontScheduleLines(hours: StorefrontHoursJson, lastOrderBeforeCloseMin?: number | null): string[] {
  const normalized = normalizeStorefrontHours(hours);
  const slots = WEEK_FROM_MONDAY.map((day) => normalized.days[String(day)]);
  const signature = (slot: StorefrontDaySlot) => slot.closed ? "closed" : `${slot.open}-${slot.close}`;
  const first = signature(normalized.days["0"]);
  const sameEveryDay = [0, 1, 2, 3, 4, 5, 6].every((day) => signature(normalized.days[String(day)]) === first);
  const lines = sameEveryDay && first !== "closed"
    ? [`เปิดทุกวัน (อาทิตย์–เสาร์) ${normalized.days["0"].open} – ${normalized.days["0"].close} น.`]
    : WEEK_FROM_MONDAY.reduce<{ days: number[]; slot: StorefrontDaySlot }[]>((groups, day) => {
      const slot = normalized.days[String(day)];
      const previous = groups[groups.length - 1];
      if (previous && signature(previous.slot) === signature(slot)) previous.days.push(day);
      else groups.push({ days: [day], slot });
      return groups;
    }, []).map((group) => group.slot.closed
      ? `${daySpan(group.days)}: หยุดทำการ`
      : `${daySpan(group.days)}: ${group.slot.open} – ${group.slot.close} น.`);
  if (normalized.note) lines.push(normalized.note);
  const lastOrder = Number(lastOrderBeforeCloseMin ?? 0);
  const closes = [...new Set(slots.filter((slot) => !slot.closed).map((slot) => slot.close))];
  if (lastOrder > 0 && closes.length > 0) {
    const clocks = closes.map((close) => minusMinutes(close, lastOrder)).join(" / ");
    lines.push(`⏳ ปิดรับออเดอร์สุดท้าย (Last Order) ก่อนร้านปิด ${lastOrder} นาที (${clocks} น.)`);
  }
  return lines;
}

function daysUntil(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00+07:00`);
  const end = Date.parse(`${to}T00:00:00+07:00`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 99;
  return Math.round((end - start) / 86400000);
}

function nextOpenText(hours: StorefrontHoursJson, weekday: number): string {
  for (let ahead = 1; ahead <= 7; ahead += 1) {
    const day = (weekday + ahead) % 7;
    const slot = hours.days[String(day)];
    if (slot && !slot.closed) return ahead === 1 ? `เปิดอีกครั้งพรุ่งนี้ ${slot.open} น.` : `เปิดอีกครั้งวัน${DAY_NAMES[day]} ${slot.open} น.`;
  }
  return "ยังไม่มีวันเปิดทำการในตาราง";
}

function clockStatus(open: string, close: string, now: string, lastOrder: number | null, suffix: string): StorefrontLiveStatus {
  const empty = { upcomingHolidayText: "", activeHolidayRangeText: "" };
  if (now < open) return { code: "BEFORE_OPEN", badgeText: `🔴 ขณะนี้ยังไม่เปิดทำการ · เปิดวันนี้ ${open} น.${suffix}`, badgeColor: "#DC2626", ...empty };
  if (now >= close) return { code: "AFTER_CLOSE", badgeText: `🔴 ขณะนี้ปิดทำการแล้ว${suffix}`, badgeColor: "#DC2626", ...empty };
  const lastClock = lastOrder && lastOrder > 0 ? minusMinutes(close, lastOrder) : "";
  if (lastClock && now >= lastClock) return { code: "LAST_ORDER", badgeText: `🟡 ปิดรับออเดอร์สุดท้ายแล้ว (ร้านปิด ${close} น.)${suffix}`, badgeColor: "#D97706", ...empty };
  const remaining = lastClock ? minutesOf(lastClock) - minutesOf(now) : minutesOf(close) - minutesOf(now);
  if (remaining <= 30) return { code: "CLOSING_SOON", badgeText: `🟡 ใกล้เวลาปิดให้บริการ (ปิด ${close} น.)${suffix}`, badgeColor: "#D97706", ...empty };
  return { code: "OPEN", badgeText: `🟢 ขณะนี้เปิดให้บริการ (วันนี้เปิดถึง ${close} น.)${suffix}`, badgeColor: "#16A34A", ...empty };
}

export function evaluateRealtimeStoreStatus(input: {
  isHoursPublished: boolean;
  hours: StorefrontHoursJson;
  lastOrderBeforeCloseMin?: number | null;
  branchStatus?: string | null;
  targetOpenDate?: string | null;
  holiday?: HolidayOverrideConfig;
  now?: Date;
}): StorefrontLiveStatus {
  const clock = bangkokNowParts(input.now);
  const hours = normalizeStorefrontHours(input.hours);
  const holiday = input.holiday;
  const upcoming = holiday?.start && holiday.end && holiday.mode && holiday.start > clock.date && daysUntil(clock.date, holiday.start) <= 7
    ? `🗓️ มีประกาศพิเศษ ${formatThaiDate(holiday.start)}–${formatThaiDate(holiday.end)}${holiday.note ? ` (${holiday.note})` : ""}${holiday.mode === "CLOSED" ? " หยุดทำการ" : ` เปิด ${holiday.open || "08:00"}–${holiday.close || "20:00"} น.`}`
    : "";
  if (input.branchStatus === "PRE_OPENING" || input.branchStatus === "PIPELINE") {
    return {
      code: "PRE_OPENING",
      badgeText: input.targetOpenDate ? `🎉 เตรียมเปิดให้บริการ ${formatThaiDate(input.targetOpenDate)}` : "🏗️ อยู่ระหว่างเตรียมเปิดสาขา",
      badgeColor: "#D97706",
      upcomingHolidayText: "",
      activeHolidayRangeText: "",
    };
  }
  if (holiday?.start && holiday.end && holiday.mode && holiday.start <= holiday.end && clock.date >= holiday.start && clock.date <= holiday.end) {
    const range = `ประกาศพิเศษ ${formatThaiDate(holiday.start)}–${formatThaiDate(holiday.end)}${holiday.note ? ` · ${holiday.note}` : ""}`;
    if (holiday.mode === "CLOSED") {
      return { code: "HOLIDAY_CLOSED", badgeText: `🔴 วันนี้หยุดทำการพิเศษ${holiday.note ? ` (${holiday.note})` : ""}`, badgeColor: "#DC2626", upcomingHolidayText: "", activeHolidayRangeText: range };
    }
    const status = clockStatus(clockOr(holiday.open, "08:00"), clockOr(holiday.close, "20:00"), clock.time, input.lastOrderBeforeCloseMin ?? null, ` (เวลาพิเศษวันนี้ ${clockOr(holiday.open, "08:00")}–${clockOr(holiday.close, "20:00")} น.)`);
    return { ...status, code: `HOLIDAY_${status.code}`, upcomingHolidayText: "", activeHolidayRangeText: range };
  }
  if (!input.isHoursPublished) {
    return { code: "UNPUBLISHED", badgeText: "🕒 เวลาเปิด–ปิด: อยู่ระหว่างอัปเดตข้อมูล", badgeColor: "#64748B", upcomingHolidayText: upcoming, activeHolidayRangeText: "" };
  }
  const today = hours.days[String(clock.weekday)] || { open: "08:00", close: "20:00", closed: true };
  if (today.closed) {
    return { code: "CLOSED_TODAY", badgeText: `🔴 วันนี้หยุดทำการ · ${nextOpenText(hours, clock.weekday)}`, badgeColor: "#DC2626", upcomingHolidayText: upcoming, activeHolidayRangeText: "" };
  }
  const status = clockStatus(today.open, today.close, clock.time, input.lastOrderBeforeCloseMin ?? null, "");
  if (status.code === "AFTER_CLOSE") status.badgeText = `🔴 ขณะนี้ปิดทำการแล้ว · ${nextOpenText(hours, clock.weekday)}`;
  return { ...status, upcomingHolidayText: upcoming, activeHolidayRangeText: "" };
}
