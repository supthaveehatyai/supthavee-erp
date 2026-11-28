import type {
  WfmEmployeeMonthSummary,
  WfmLeaveTotals,
  WfmRosterAssignment,
  WfmRosterEmployee,
  WfmShiftRequest,
  WfmShiftTemplate,
} from "@/types/fnb-wfm";

export type WfmWeekBlock = {
  index: number;
  monday: string;
  days: string[];
};

export type WfmMonthWindow = {
  monthStart: string;
  monthEnd: string;
  gridStart: string;
  gridEnd: string;
  weeks: WfmWeekBlock[];
};

const LEAVE_FIELD: Record<string, keyof WfmLeaveTotals> = {
  SICK_LEAVE: "sick",
  PERSONAL_LEAVE: "personal",
  VACATION_LEAVE: "vacation",
  COMP_OFF_LEAVE: "comp_off",
  ABSENCE: "absence",
};

function utcDate(iso: string): Date {
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1));
}

export function formatIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const date = utcDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return formatIso(date);
}

export function clockLabel(value: string | null | undefined): string {
  return String(value ?? "").slice(0, 5);
}

export function inMonth(iso: string, year: number, month: number): boolean {
  const [y, m] = iso.slice(0, 10).split("-").map(Number);
  return y === year && m === month;
}

export function countOpenRosterSlots(input: {
  year: number;
  month: number;
  branchCode: string;
  templates: WfmShiftTemplate[];
  assignments: WfmRosterAssignment[];
}): { empty: number; total: number } {
  const window = monthWindow(input.year, input.month);
  const templates = input.templates.filter((item) => item.branch_code === input.branchCode && item.is_active && !item.is_special_only && item.normal_slot_count > 0);
  let empty = 0;
  let total = 0;
  let cursor = window.monthStart;
  while (cursor <= window.monthEnd) {
    for (const template of templates) {
      for (let slot = 1; slot <= template.normal_slot_count; slot += 1) {
        total += 1;
        const row = input.assignments.find((item) => item.branch_code === input.branchCode && item.work_date === cursor && item.shift_code === template.shift_code && item.slot_no === slot);
        if (!row || !workedEmployeeId(row)) empty += 1;
      }
    }
    cursor = addDays(cursor, 1);
  }
  return { empty, total };
}

export function monthWindow(year: number, month: number): WfmMonthWindow {
  const monthStart = formatIso(new Date(Date.UTC(year, month - 1, 1)));
  const monthEnd = formatIso(new Date(Date.UTC(year, month, 0)));
  const startDow = utcDate(monthStart).getUTCDay();
  const gridStart = addDays(monthStart, -((startDow + 6) % 7));
  const endDow = utcDate(monthEnd).getUTCDay();
  const gridEnd = addDays(monthEnd, (7 - endDow) % 7);
  const weeks: WfmWeekBlock[] = [];
  let cursor = gridStart;
  let index = 1;
  while (cursor <= gridEnd) {
    const days = Array.from({ length: 7 }, (_, offset) => addDays(cursor, offset));
    weeks.push({ index, monday: cursor, days });
    cursor = addDays(cursor, 7);
    index += 1;
  }
  return { monthStart, monthEnd, gridStart, gridEnd, weeks };
}

function minutesOf(clock: string): number {
  const [hour, minute] = clockLabel(clock).split(":").map(Number);
  return (hour || 0) * 60 + (minute || 0);
}

export function shiftNetMinutes(start: string, end: string, breakMinutes: number): number {
  const startMin = minutesOf(start);
  let endMin = minutesOf(end);
  if (endMin <= startMin) endMin += 24 * 60;
  return Math.max(0, endMin - startMin - Math.max(0, breakMinutes));
}

function instant(date: string, clock: string): number {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  const [hour, minute] = clockLabel(clock).split(":").map(Number);
  return Date.UTC(year || 1970, (month || 1) - 1, day || 1, hour || 0, minute || 0);
}

export function shiftEndInstant(date: string, start: string, end: string): number {
  const opened = instant(date, start);
  let closed = instant(date, end);
  if (closed <= opened) closed += 24 * 60 * 60 * 1000;
  return closed;
}

export function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function workedEmployeeId(row: WfmRosterAssignment): string | null {
  const status = row.assignment_status.toUpperCase();
  if (status === "CANCELLED" || status === "VOID" || status === "DELETED") return null;
  if (status === "ON_LEAVE") return row.actual_employee_id;
  return row.actual_employee_id || row.planned_employee_id;
}

function emptyLeave(): WfmLeaveTotals {
  return { sick: 0, personal: 0, vacation: 0, comp_off: 0, absence: 0 };
}

function mondayOf(iso: string): string {
  const dow = utcDate(iso).getUTCDay();
  return addDays(iso.slice(0, 10), -((dow + 6) % 7));
}

function approved(status: string): boolean {
  const value = status.toUpperCase();
  return value === "APPROVED" || value === "APPROVE";
}

function leaveDaysInMonth(row: WfmShiftRequest, year: number, month: number): number {
  const start = row.target_date.slice(0, 10);
  const end = (row.target_end_date || row.target_date).slice(0, 10);
  let count = 0;
  let cursor = start;
  let guard = 0;
  while (cursor <= end && guard < 62) {
    if (inMonth(cursor, year, month)) count += 1;
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  if (row.leave_days_count > 0 && count === 0) return 0;
  return count || Math.max(0, row.leave_days_count);
}

export function summarizeWfmMonth(input: {
  year: number;
  month: number;
  employees: WfmRosterEmployee[];
  assignments: WfmRosterAssignment[];
  requests: WfmShiftRequest[];
  holidayDates: string[];
  weeklyRestDays: number;
  minRestHours: number;
}): WfmEmployeeMonthSummary[] {
  const holidays = new Set(input.holidayDates.map((item) => item.slice(0, 10)));
  const worked = input.assignments
    .filter((row) => inMonth(row.work_date, input.year, input.month))
    .map((row) => ({ row, employeeId: workedEmployeeId(row) }))
    .filter((item): item is { row: WfmRosterAssignment; employeeId: string } => Boolean(item.employeeId));
  const ids = new Set<string>(input.employees.filter((item) => item.is_rostered).map((item) => item.id));
  for (const item of worked) ids.add(item.employeeId);
  for (const request of input.requests) {
    if (approved(request.status)) ids.add(request.requester_employee_id);
  }
  return [...ids].map((employeeId) => {
    const employee = input.employees.find((item) => item.id === employeeId);
    const mine = worked.filter((item) => item.employeeId === employeeId);
    const shiftsByBranch: Record<string, number> = {};
    const weekCounts = new Map<string, Set<string>>();
    let holidayShifts = 0;
    let netMinutes = 0;
    const warnings: string[] = [];
    for (const item of mine) {
      const date = item.row.work_date.slice(0, 10);
      shiftsByBranch[item.row.branch_code] = (shiftsByBranch[item.row.branch_code] ?? 0) + 1;
      const bucket = weekCounts.get(mondayOf(date)) ?? new Set<string>();
      bucket.add(date);
      weekCounts.set(mondayOf(date), bucket);
      if (holidays.has(date)) holidayShifts += 1;
      netMinutes += shiftNetMinutes(item.row.start_time, item.row.end_time, item.row.break_minutes);
    }
    const expected = Math.max(0, 7 - Math.max(0, input.weeklyRestDays));
    let extra = 0;
    if ((employee?.employment_type ?? "FULL_TIME_MONTHLY") === "FULL_TIME_MONTHLY") {
      for (const dates of weekCounts.values()) extra += Math.max(0, dates.size - expected);
    }
    const ordered = [...mine].sort((a, b) => instant(a.row.work_date, a.row.start_time) - instant(b.row.work_date, b.row.start_time));
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1]?.row;
      const current = ordered[index]?.row;
      if (!previous || !current) continue;
      const gapHours = (instant(current.work_date, current.start_time) - shiftEndInstant(previous.work_date, previous.start_time, previous.end_time)) / 3600000;
      if (gapHours >= 0 && gapHours <= input.minRestHours) {
        warnings.push(`พักข้ามวัน ${gapHours.toFixed(1)} ชม. ก่อนกะ ${current.branch_code} ${clockLabel(current.start_time)} (เกณฑ์ ${input.minRestHours} ชม.)`);
      }
    }
    const leave = emptyLeave();
    for (const request of input.requests) {
      if (request.requester_employee_id !== employeeId || !approved(request.status)) continue;
      const field = LEAVE_FIELD[request.request_type];
      if (!field) continue;
      leave[field] += leaveDaysInMonth(request, input.year, input.month);
    }
    const normal = mine.length - extra;
    return {
      employee_id: employeeId,
      shifts_by_branch: shiftsByBranch,
      normal_shifts: Math.max(0, normal),
      extra_shifts_over_weekly_rest: extra,
      holiday_shifts: holidayShifts,
      net_hours: Math.round((netMinutes / 60) * 100) / 100,
      shift_count: mine.length,
      leave_days: leave,
      warnings,
    };
  }).sort((a, b) => {
    const left = input.employees.find((item) => item.id === a.employee_id)?.nickname ?? "";
    const right = input.employees.find((item) => item.id === b.employee_id)?.nickname ?? "";
    return left.localeCompare(right, "th");
  });
}

export function conflictBadge(input: {
  employeeId: string;
  workDate: string;
  branchCode: string;
  start: string;
  end: string;
  assignments: WfmRosterAssignment[];
}): string | null {
  const startAt = instant(input.workDate, input.start);
  const endAt = shiftEndInstant(input.workDate, input.start, input.end);
  const hit = input.assignments.find((row) => {
    if (row.branch_code === input.branchCode || row.work_date.slice(0, 10) !== input.workDate.slice(0, 10)) return false;
    const owner = workedEmployeeId(row) || row.planned_employee_id;
    if (owner !== input.employeeId) return false;
    return rangesOverlap(startAt, endAt, instant(row.work_date, row.start_time), shiftEndInstant(row.work_date, row.start_time, row.end_time));
  });
  if (!hit) return null;
  return `[ติดกะ ${hit.branch_code} ${clockLabel(hit.start_time)}-${clockLabel(hit.end_time)}]`;
}

export function slotNeedsCover(row: WfmRosterAssignment | undefined): boolean {
  return row?.assignment_status.toUpperCase() === "ON_LEAVE" && !row.actual_employee_id;
}
