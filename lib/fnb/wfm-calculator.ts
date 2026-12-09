import type {
  WfmAdvanceRequest,
  WfmEmployeeMonthSummary,
  WfmLeaveTotals,
  WfmRosterAssignment,
  WfmRosterEmployee,
  WfmShiftRequest,
  WfmShiftTemplate,
  WfmWeeklyAvailability,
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

function clockFromMinutes(total: number): string {
  const normalized = ((Math.round(total) % (24 * 60)) + 24 * 60) % (24 * 60);
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const THAI_WEEKDAY = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];

export function availabilityWarning(person: WfmRosterEmployee, workDate: string, start: string, shiftCode: string): string | null {
  const dow = String(utcDate(workDate).getUTCDay()) as keyof WfmWeeklyAvailability;
  const mode = person.weekly_availability?.[dow] ?? "ALL";
  const isAfternoon = shiftCode.toUpperCase().includes("AFTERNOON") || shiftCode.toUpperCase().includes("NOON") || minutesOf(start) >= 11 * 60;
  if (mode === "OFF") {
    const day = THAI_WEEKDAY[Number(dow)] || "";
    return person.employment_type === "FULL_TIME_MONTHLY" ? `จองหยุดประจำวัน${day}` : `ไม่สะดวกวัน${day}`;
  }
  if (mode === "MORNING_ONLY" && isAfternoon) return "สะดวกเฉพาะกะเช้า";
  if (mode === "AFTERNOON_ONLY" && !isAfternoon) return "สะดวกเฉพาะกะบ่าย";
  return null;
}

export function computeDoubleShiftWindow(existingStart: string, existingEnd: string, targetStart: string, targetEnd: string): { startTime: string; endTime: string; breakMinutes: number; netHours: number } {
  const existing = openSpan(existingStart, existingEnd);
  const target = openSpan(targetStart, targetEnd);
  const overlapStart = Math.max(existing.start, target.start);
  const overlapEnd = Math.min(existing.end, target.end);
  let from = target.start;
  let to = target.end;
  if (overlapEnd > overlapStart) {
    const prefix = overlapStart - target.start;
    const suffix = target.end - overlapEnd;
    if (suffix >= prefix && suffix > 0) {
      from = overlapEnd;
      to = target.end;
    } else if (prefix > 0) {
      from = target.start;
      to = overlapStart;
    }
  }
  const netMinutes = Math.max(0, to - from);
  return {
    startTime: clockFromMinutes(from),
    endTime: clockFromMinutes(to),
    breakMinutes: 0,
    netHours: Math.round((netMinutes / 60) * 100) / 100,
  };
}

function openSpan(start: string, end: string): { start: number; end: number } {
  const opened = minutesOf(start);
  let closed = minutesOf(end);
  if (closed <= opened) closed += 24 * 60;
  return { start: opened, end: closed };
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
  if (status === "CANCELLED" || status === "VOID" || status === "DELETED" || status === "VACANT_RESIGNED") return null;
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
    let doubleMinutes = 0;
    if ((employee?.employment_type ?? "FULL_TIME_MONTHLY") === "FULL_TIME_MONTHLY") {
      const byDate = new Map<string, WfmRosterAssignment[]>();
      for (const item of mine) {
        const date = item.row.work_date.slice(0, 10);
        const list = byDate.get(date) ?? [];
        list.push(item.row);
        byDate.set(date, list);
      }
      for (const rows of byDate.values()) {
        if (rows.length < 2) continue;
        const orderedShifts = [...rows].sort((left, right) => minutesOf(left.start_time) - minutesOf(right.start_time));
        const primary = orderedShifts[0];
        if (!primary) continue;
        for (const extra of orderedShifts.slice(1)) {
          const window = computeDoubleShiftWindow(primary.start_time, primary.end_time, extra.start_time, extra.end_time);
          doubleMinutes += Math.max(0, Math.round(window.netHours * 60) - Math.max(0, extra.break_minutes));
        }
      }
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
      double_shift_hours: Math.round((doubleMinutes / 60) * 100) / 100,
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
  const status = row?.assignment_status.toUpperCase();
  if (!row || row.actual_employee_id) return false;
  return status === "ON_LEAVE" || status === "VACANT_RESIGNED";
}

export type ReplacementCandidate = {
  employeeId: string;
  nickname: string;
  score: number;
  badges: string[];
  warning: string | null;
  isDoubleShift?: boolean;
  suggestedStart?: string;
  suggestedEnd?: string;
  suggestedBreak?: number;
};

function advanceBlocksCandidate(rows: WfmAdvanceRequest[], employeeId: string, workDate: string, start: string): boolean {
  const afternoon = minutesOf(start) >= 14 * 60;
  return rows.some((row) => {
    if (row.employee_id !== employeeId || workDate < row.start_date || workDate > row.end_date) return false;
    if (["REJECTED", "CANCELLED", "VOID"].includes(row.status.toUpperCase())) return false;
    if (row.unavailable_scope === "MORNING") return !afternoon;
    if (row.unavailable_scope === "AFTERNOON") return afternoon;
    return true;
  });
}

export function recommendReplacementCandidates(input: {
  workDate: string;
  branchCode: string;
  start: string;
  end: string;
  shiftCode: string;
  slotNo: number;
  employees: WfmRosterEmployee[];
  assignments: WfmRosterAssignment[];
  advanceRequests: WfmAdvanceRequest[];
  minRestHours: number;
  monthShiftCounts: Record<string, number>;
}): ReplacementCandidate[] {
  const partner = input.assignments.find((row) => row.branch_code === input.branchCode && row.work_date === input.workDate && row.shift_code === input.shiftCode && row.slot_no !== input.slotNo && workedEmployeeId(row));
  const partnerPerson = input.employees.find((person) => person.id === (partner ? workedEmployeeId(partner) : ""));
  const partnerNeedsFullTime = partnerPerson?.employment_type === "PART_TIME_HOURLY" || partnerPerson?.employment_type === "DAILY_WAGE";
  const tier1: ReplacementCandidate[] = [];
  const tier2: ReplacementCandidate[] = [];
  const tier3: ReplacementCandidate[] = [];
  for (const person of input.employees) {
    if (!person.is_rostered || person.status !== "ACTIVE") continue;
    if (person.scheduled_last_work_date && input.workDate > person.scheduled_last_work_date) continue;
    if (advanceBlocksCandidate(input.advanceRequests, person.id, input.workDate, input.start)) continue;
    const own = input.assignments.filter((row) => row.work_date.slice(0, 10) === input.workDate.slice(0, 10) && workedEmployeeId(row) === person.id);
    if (own.some((row) => row.branch_code !== input.branchCode)) continue;
    const mate = own.find((row) => row.branch_code === input.branchCode && !(row.shift_code === input.shiftCode && row.slot_no === input.slotNo)) ?? null;
    const badges: string[] = [];
    let score = person.primary_branch_code === input.branchCode ? 8 : 0;
    const monthShifts = input.monthShiftCounts[person.id] ?? 0;
    const yesterday = addDays(input.workDate, -1);
    const late = input.assignments.find((row) => row.work_date.slice(0, 10) === yesterday && workedEmployeeId(row) === person.id);
    let warning: string | null = null;
    if (late) {
      const restHours = (instant(input.workDate, input.start) - shiftEndInstant(late.work_date, late.start_time, late.end_time)) / 3600000;
      if (restHours < input.minRestHours) {
        score -= 25;
        warning = "⚠️ เพิ่งปิดกะดึกเมื่อวาน";
      }
    }
    if (partnerNeedsFullTime && person.employment_type === "FULL_TIME_MONTHLY") {
      score += 40;
      badges.push("🛡️ จับคู่ประจำคุมบาร์");
    }
    if (person.employment_type === "PART_TIME_HOURLY" || person.employment_type === "DAILY_WAGE") {
      score += 55;
      badges.push("💡 PT/รายวันว่าง · คุ้มค่าแรง");
    } else if (person.employment_type === "FULL_TIME_MONTHLY") {
      score += 35 - monthShifts;
      badges.push(`⚡ ประจำว่าง (กะเดือนนี้ ${monthShifts} -> ${monthShifts + 1})`);
    }
    if (mate) {
      const window = computeDoubleShiftWindow(mate.start_time, mate.end_time, input.start, input.end);
      tier3.push({
        employeeId: person.id,
        nickname: person.nickname,
        score: score - 45,
        badges: [...badges, "⚡ ควบกะต่อ"],
        warning: null,
        isDoubleShift: true,
        suggestedStart: window.startTime,
        suggestedEnd: window.endTime,
        suggestedBreak: 0,
      });
      continue;
    }
    if (own.length > 0) continue;
    const availWarn = availabilityWarning(person, input.workDate, input.start, input.shiftCode);
    if (availWarn) {
      tier2.push({ employeeId: person.id, nickname: person.nickname, score: score - 35, badges, warning: warning ? `${warning} · ⚠️ ${availWarn}` : `⚠️ ${availWarn}` });
      continue;
    }
    tier1.push({ employeeId: person.id, nickname: person.nickname, score, badges, warning });
  }
  const pool = tier1.length > 0 ? [...tier1, ...tier2] : [...tier1, ...tier2, ...tier3];
  return pool.sort((left, right) => right.score - left.score || (input.monthShiftCounts[left.employeeId] ?? 0) - (input.monthShiftCounts[right.employeeId] ?? 0)).slice(0, 3);
}
