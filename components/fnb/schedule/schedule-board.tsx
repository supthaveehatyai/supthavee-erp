"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { copyWfmWeekPatternAction, reviewWfmShiftRequestAction, toggleExtraPromoDateAction, transitionWfmRosterStatusAction, upsertWfmRosterSlotAction } from "@/app/actions/fnb/schedule-actions";
import { availabilityWarning, computeDoubleShiftWindow, conflictBadge, inMonth, monthWindow, recommendReplacementCandidates, shiftNetMinutes, slotNeedsCover, summarizeWfmMonth, workedEmployeeId, type ReplacementCandidate } from "@/lib/fnb/wfm-calculator";
import { wfmEmploymentLabel, type WfmAdvanceRequest, type WfmAttendanceCheckin, type WfmRosterAssignment, type WfmRosterEmployee, type WfmScheduleWorkspace, type WfmShiftRequest, type WfmShiftTemplate } from "@/types/fnb-wfm";

const WEEK_TINT = ["bg-amber-100", "bg-sky-100", "bg-rose-100", "bg-emerald-100", "bg-violet-100"];
const THAI_DOW = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์", "เสาร์"];
const SHORT_DOW = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

function slotLimit(template: WfmShiftTemplate, date: string, extraDates: Set<string>, payload: WfmScheduleWorkspace): number {
  const extra = extraDates.has(date) || payload.campaigns.some((item) => item.is_active && item.requires_extra_staff && item.start_date <= date && item.end_date >= date && (item.branch_codes.length === 0 || item.branch_codes.includes(payload.branchCode)));
  if (template.is_special_only || template.normal_slot_count === 0) return extra ? Math.max(1, template.max_promo_slot_count) : 0;
  return extra ? Math.max(template.normal_slot_count, template.max_promo_slot_count) : template.normal_slot_count;
}

function slotTitle(template: WfmShiftTemplate, slot: number): string {
  if (template.is_special_only) return slot === 1 ? template.shift_name_th : `คนที่ ${slot + 1}`;
  if (slot > template.normal_slot_count) return `${template.shift_name_th}-${slot}`;
  return template.normal_slot_count > 1 ? `${template.shift_name_th}-${slot}` : template.shift_name_th;
}

function findSlot(rows: WfmRosterAssignment[], branch: string, date: string, shift: string, slot: number): WfmRosterAssignment | undefined {
  return rows.find((row) => row.branch_code === branch && row.work_date === date && row.shift_code === shift && row.slot_no === slot);
}

function optionLocked(person: WfmScheduleWorkspace["employees"][number], date: string, template: WfmShiftTemplate, payload: WfmScheduleWorkspace): boolean {
  if (person.scheduled_last_work_date && date > person.scheduled_last_work_date) return true;
  if (advanceHit(payload.advanceRequests, person.id, date, template)) return true;
  return Boolean(conflictBadge({ employeeId: person.id, workDate: date, branchCode: payload.branchCode, start: template.start_time, end: template.end_time, assignments: payload.assignments }));
}

function sameBranchMate(personId: string, date: string, template: WfmShiftTemplate, slot: number, payload: WfmScheduleWorkspace): WfmRosterAssignment | undefined {
  return payload.assignments.find((row) => row.branch_code === payload.branchCode && row.work_date === date && workedEmployeeId(row) === personId && !(row.shift_code === template.shift_code && row.slot_no === slot));
}

function optionRank(person: WfmRosterEmployee, date: string, template: WfmShiftTemplate, slot: number, payload: WfmScheduleWorkspace): number {
  if (optionLocked(person, date, template, payload)) return 4;
  if (sameBranchMate(person.id, date, template, slot, payload)) return 2;
  if (availabilityWarning(person, date, template.start_time, template.shift_code)) return 1;
  return 0;
}

function checkInClock(iso: string | null): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 5);
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(parsed);
}

function personName(payload: WfmScheduleWorkspace, id: string | null | undefined): string {
  if (!id) return "";
  return payload.employees.find((person) => person.id === id)?.nickname || "";
}

function approved(status: string): boolean {
  return status.toUpperCase() === "APPROVED";
}

function waiting(status: string): boolean {
  return ["PENDING", "PENDING_MANAGER", "PENDING_EXEC_APPROVAL", "PENDING_EXECUTIVE"].includes(status.toUpperCase());
}

function slotTrace(current: WfmRosterAssignment, payload: WfmScheduleWorkspace): string {
  const planned = personName(payload, current.planned_employee_id);
  const changed = Boolean(current.planned_employee_id && current.actual_employee_id && current.actual_employee_id !== current.planned_employee_id);
  const request = payload.requests.find((row) => approved(row.status) && (row.source_assignment_id === current.id || row.swap_target_assignment_id === current.id));
  const time = checkInClock(current.actual_check_in_at);
  const clock = time ? ` ✓${time}` : "";
  if (request && (request.request_type === "SHIFT_SWAP" || request.request_type === "DAY_OFF_SWAP")) return `⇄${planned}${clock}`;
  if (request?.request_type === "EXTRA_SHIFT_ADD") return "➕เสริมกะ";
  if ((request?.request_type === "SHIFT_COVER") || changed) return `🔄แทน${planned}${clock}`;
  return time ? `✓${time}` : "";
}

function cellCheckin(payload: WfmScheduleWorkspace, date: string, template: WfmShiftTemplate, current: WfmRosterAssignment | undefined): WfmAttendanceCheckin | undefined {
  return payload.checkins.find((row) => {
    if (row.branch_code !== payload.branchCode || row.work_date !== date || !waiting(row.approval_status)) return false;
    const slot = row.shift_slot.toUpperCase();
    const zone = zoneOf(template);
    if ((slot === "SHIFT_2" || slot === "AFTERNOON") && zone === "morning") return false;
    if ((slot === "SHIFT_1" || slot === "MORNING") && zone !== "morning") return false;
    if (current && row.linked_request_id) {
      const request = payload.requests.find((item) => item.id === row.linked_request_id);
      if (request?.source_assignment_id) return request.source_assignment_id === current.id;
    }
    if (row.replaced_employee_id && current?.planned_employee_id) return row.replaced_employee_id === current.planned_employee_id;
    return false;
  });
}

function payrollCondition(type: string, mode: string, status: string): string {
  if (type === "SHIFT_SWAP" || type === "DAY_OFF_SWAP") return "วันทำงานสุทธิเท่าเดิม";
  if (type === "SHIFT_COVER") {
    if (mode === "USE_LEAVE_QUOTA") return "ใช้สิทธิ์วันลา";
    if (mode === "WAIVE_DEDUCTION") return "อนุโลมไม่หัก";
    return "หักตามสัดส่วนกะ";
  }
  return status.toUpperCase() === "APPROVED" ? "เสริมกะอนุมัติแล้ว" : "เสริมกะรอผู้บริหาร";
}

function hourText(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function optionLabel(person: WfmScheduleWorkspace["employees"][number], date: string, template: WfmShiftTemplate, slot: number, payload: WfmScheduleWorkspace, isSelected: boolean): string {
  if (isSelected) return person.nickname;
  const hit = advanceHit(payload.advanceRequests, person.id, date, template);
  const exited = Boolean(person.scheduled_last_work_date && date > person.scheduled_last_work_date);
  const clash = conflictBadge({ employeeId: person.id, workDate: date, branchCode: payload.branchCode, start: template.start_time, end: template.end_time, assignments: payload.assignments });
  const mate = sameBranchMate(person.id, date, template, slot, payload);
  const avail = availabilityWarning(person, date, template.start_time, template.shift_code);
  if (mate) return `⚡ ${person.nickname} (ควบ)`;
  if (avail) return `📌 ${person.nickname} (วันหยุด)`;
  if (exited || hit || clash) return `⛔ ${person.nickname} (${exited ? "พ้นสภาพ" : hit ? "ลา" : "ชนกะ"})`;
  return person.nickname;
}

function weekday(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1)).getUTCDay();
}

function zoneOf(template: WfmShiftTemplate): "morning" | "special" | "afternoon" {
  const name = template.shift_name_th;
  const code = template.shift_code.toUpperCase();
  if (template.is_special_only || name.includes("สาย") || code.includes("MID")) return "special";
  if (name.includes("เที่ยง") || name.includes("บ่าย") || code.includes("AFTERNOON") || Number(template.start_time.slice(0, 2)) >= 11) return "afternoon";
  return "morning";
}

const ZONE_CLASS = {
  morning: "bg-sky-50/90 text-sky-950 border-l-4 border-l-sky-500",
  special: "bg-violet-50/90 text-violet-950 border-l-4 border-l-violet-500",
  afternoon: "bg-amber-50/90 text-amber-950 border-l-4 border-l-amber-500",
};

function activeAdvance(row: WfmAdvanceRequest): boolean {
  return !["REJECTED", "CANCELLED", "VOID"].includes(row.status.toUpperCase());
}

function advanceHit(rows: WfmAdvanceRequest[], employeeId: string, date: string, template: WfmShiftTemplate): WfmAdvanceRequest | undefined {
  const afternoon = zoneOf(template) === "afternoon";
  return rows.find((row) => {
    if (row.employee_id !== employeeId || !activeAdvance(row) || date < row.start_date || date > row.end_date) return false;
    if (row.unavailable_scope === "MORNING") return !afternoon;
    if (row.unavailable_scope === "AFTERNOON") return afternoon;
    return true;
  });
}

export function ScheduleBoard({ payload, onChanged }: { payload: WfmScheduleWorkspace; onChanged?: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [spotlight, setSpotlight] = useState<string | null>(null);
  const [advisor, setAdvisor] = useState(false);
  const [quick, setQuick] = useState<WfmShiftRequest | null>(null);
  const [doubleDraft, setDoubleDraft] = useState<{ employeeId: string; workDate: string; shiftCode: string; slotNo: number; startTime: string; endTime: string; breakMinutes: number } | null>(null);
  const grid = monthWindow(payload.year, payload.month);
  const roster = payload.rosters.find((item) => item.branch_code === payload.branchCode);
  const extraDates = new Set(roster?.extra_slots_enabled_dates ?? []);
  const templates = payload.templates.filter((item) => item.branch_code === payload.branchCode).sort((a, b) => a.sort_order - b.sort_order || zoneOf(a).localeCompare(zoneOf(b)));
  const rostered = payload.employees.filter((item) => item.is_rostered);
  const home = rostered.filter((item) => item.primary_branch_code === payload.branchCode);
  const borrowed = rostered.filter((item) => item.primary_branch_code !== payload.branchCode);
  const holidayMap = new Map(payload.holidays.filter((item) => item.is_active).map((item) => [item.holiday_date, item.holiday_name_th]));
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of payload.assignments) {
      if (!inMonth(row.work_date, payload.year, payload.month)) continue;
      const owner = workedEmployeeId(row);
      if (owner) map.set(owner, (map.get(owner) ?? 0) + 1);
    }
    return map;
  }, [payload]);
  const summary = useMemo(() => summarizeWfmMonth({
    year: payload.year,
    month: payload.month,
    employees: payload.employees,
    assignments: payload.assignments,
    requests: payload.requests,
    holidayDates: payload.holidays.filter((item) => item.is_active).map((item) => item.holiday_date),
    weeklyRestDays: payload.policy?.weekly_rest_days ?? 1,
    minRestHours: payload.policy?.min_rest_hours_warning ?? 9,
  }), [payload]);
  const vacancies = payload.assignments.filter((row) => row.branch_code === payload.branchCode && inMonth(row.work_date, payload.year, payload.month) && slotNeedsCover(row));

  function run(task: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    start(async () => {
      const saved = await task();
      if (!saved.ok) toast.error(saved.error ?? "บันทึกไม่สำเร็จ");
      else {
        toast.success(success);
        onChanged?.();
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-4">
      <style>{`select.roster-pill{appearance:none;background-image:none;text-align:center;text-align-last:center;font-weight:700}select.roster-pill:hover,select.roster-pill:focus{background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 10px) 55%,calc(100% - 6px) 55%;background-size:4px 4px,4px 4px;background-repeat:no-repeat}`}</style>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold ring-1 ring-slate-200">สถานะ {roster?.status || "DRAFT"}</span>
        <button type="button" disabled={busy || !payload.canManage} className="rounded-full bg-white px-3 py-1.5 text-sm font-semibold ring-1 ring-slate-300 disabled:opacity-50" onClick={() => {
          const source = grid.weeks[0]?.monday;
          if (!source || !window.confirm("คัดลอกแพตเทิร์นสัปดาห์แรกไปทุกสัปดาห์ของเดือนนี้ และเขียนทับช่องเดิม?")) return;
          run(() => copyWfmWeekPatternAction({ brand: payload.brand, branchCode: payload.branchCode, year: payload.year, month: payload.month, sourceMonday: source }), "คัดลอกแพตเทิร์นทั้งเดือนแล้ว");
        }}>⚡ คัดลอกแพตเทิร์นสัปดาห์ทั้งเดือน</button>
        {payload.canManage && (roster?.status || "DRAFT") === "DRAFT" ? <button type="button" disabled={busy} className="rounded-full bg-amber-500 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" onClick={() => run(() => transitionWfmRosterStatusAction({ brand: payload.brand, branchCode: payload.branchCode, year: payload.year, month: payload.month, targetStatus: "PENDING_APPROVAL" }), "ส่งอนุมัติแล้ว")}>ส่งอนุมัติ</button> : null}
        {payload.canApprove && roster?.status === "PENDING_APPROVAL" ? <button type="button" disabled={busy} className="rounded-full bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" onClick={() => run(() => transitionWfmRosterStatusAction({ brand: payload.brand, branchCode: payload.branchCode, year: payload.year, month: payload.month, targetStatus: "PUBLISHED" }), "ประกาศใช้ตารางแล้ว")}>อนุมัติประกาศใช้</button> : null}
      </div>
      {payload.canManage && vacancies.length > 0 ? <div className="rounded-xl border border-orange-400 bg-orange-50 px-3 py-2 text-sm font-semibold text-orange-950">🚨 พบช่องกะว่างรอจัดคนแทน {vacancies.length} กะ — <button type="button" className="underline" onClick={() => setAdvisor(true)}>✨ เปิดแผงวิเคราะห์และแนะนำคนแทนกะอัตโนมัติ</button></div> : null}
      {advisor ? <ReplacementDesk payload={payload} vacancies={vacancies} monthCounts={counts} busy={busy} onClose={() => setAdvisor(false)} onPick={(slot, pick) => {
        if (pick.isDoubleShift && pick.suggestedStart && pick.suggestedEnd) {
          setAdvisor(false);
          setDoubleDraft({ employeeId: pick.employeeId, workDate: slot.work_date, shiftCode: slot.shift_code, slotNo: slot.slot_no, startTime: pick.suggestedStart, endTime: pick.suggestedEnd, breakMinutes: pick.suggestedBreak ?? 0 });
          return;
        }
        if (pick.warning && !window.confirm(`${pick.nickname} ${pick.warning}\nยืนยันจัดลงกะกรณีขาดคนและแจ้งล่วงหน้าแล้วใช่หรือไม่`)) return;
        run(() => upsertWfmRosterSlotAction({ brand: payload.brand, branchCode: payload.branchCode, workDate: slot.work_date, shiftCode: slot.shift_code, slotNo: slot.slot_no, employeeId: pick.employeeId, startTime: slot.start_time, endTime: slot.end_time }), "บรรจุคนแทนแล้ว");
      }} onFill={(pairs) => {
        start(async () => {
          for (const pair of pairs) {
            const saved = await upsertWfmRosterSlotAction({ brand: payload.brand, branchCode: payload.branchCode, workDate: pair.slot.work_date, shiftCode: pair.slot.shift_code, slotNo: pair.slot.slot_no, employeeId: pair.employeeId, startTime: pair.slot.start_time, endTime: pair.slot.end_time });
            if (!saved.ok) { toast.error(saved.error ?? "บรรจุไม่สำเร็จ"); return; }
          }
          toast.success("บรรจุอันดับ 1 ครบทุกกะว่างแล้ว");
          onChanged?.();
          router.refresh();
        });
      }} /> : null}
      {doubleDraft ? <DoubleShiftModal draft={doubleDraft} busy={busy} nickname={payload.employees.find((person) => person.id === doubleDraft.employeeId)?.nickname || ""} onClose={() => setDoubleDraft(null)} onChange={setDoubleDraft} onSave={() => {
        const draft = doubleDraft;
        if (!draft) return;
        if (shiftNetMinutes(draft.startTime, draft.endTime, draft.breakMinutes) <= 0) { toast.error("เวลาเลิกต้องหลังเวลาเริ่ม"); return; }
        run(async () => {
          const saved = await upsertWfmRosterSlotAction({ brand: payload.brand, branchCode: payload.branchCode, workDate: draft.workDate, shiftCode: draft.shiftCode, slotNo: draft.slotNo, employeeId: draft.employeeId, startTime: draft.startTime, endTime: draft.endTime, allowDoubleShift: true, breakMinutes: draft.breakMinutes });
          if (saved.ok) setDoubleDraft(null);
          return saved;
        }, "บันทึกเวลาควบกะแล้ว");
      }} /> : null}
      {quick ? <QuickSwapModal payload={payload} request={quick} busy={busy} onClose={() => setQuick(null)} onSubmit={(input) => {
        start(async () => {
          const saved = await reviewWfmShiftRequestAction(input);
          if (saved.alreadyDecided) {
            setQuick(null);
            toast.message(saved.warning || "มีผู้จัดการอนุมัติรายการนี้ไปก่อนแล้ว");
            onChanged?.();
            router.refresh();
            return;
          }
          if (!saved.ok) toast.error(saved.error ?? "บันทึกไม่สำเร็จ");
          else {
            setQuick(null);
            toast.success("อนุมัติสลับกะแล้ว");
            onChanged?.();
            router.refresh();
          }
        });
      }} /> : null}
      <div className="flex flex-wrap gap-2">
        {rostered.map((person) => (
          <button key={person.id} type="button" className={`rounded-full border px-3 py-1 text-sm font-bold ${spotlight === person.id ? "ring-2 ring-slate-900" : ""}`} style={{ background: person.pastel_bg_hex, color: person.pastel_text_hex, borderColor: person.pastel_border_hex }} onClick={() => setSpotlight((current) => current === person.id ? null : person.id)}>
            {person.nickname} {counts.get(person.id) ?? 0}
          </button>
        ))}
      </div>
      {grid.weeks.map((week) => {
        const rowKeys: { template: WfmShiftTemplate; slot: number }[] = [];
        for (const template of templates) {
          let max = 0;
          for (const date of week.days) {
            max = Math.max(max, slotLimit(template, date, extraDates, payload));
            for (const row of payload.assignments) {
              if (row.branch_code === payload.branchCode && row.work_date === date && row.shift_code === template.shift_code) max = Math.max(max, row.slot_no);
            }
          }
          for (let slot = 1; slot <= max; slot += 1) rowKeys.push({ template, slot });
        }
        return (
          <section key={week.monday} className="overflow-x-auto rounded-2xl border bg-white">
            <div className={`px-3 py-2 text-sm font-bold ${WEEK_TINT[(week.index - 1) % WEEK_TINT.length]}`}>สัปดาห์ที่ {week.index}</div>
            <table className="w-full min-w-[540px] table-fixed border-collapse text-left text-[11px] sm:text-xs">
              <thead>
                <tr>
                  <th className="w-[64px] px-1.5 py-1.5 sm:w-[76px] lg:w-28">กะ</th>
                  {week.days.map((date) => {
                    const holiday = holidayMap.get(date);
                    const promos = payload.campaigns.filter((item) => item.is_active && item.start_date <= date && item.end_date >= date && (item.branch_codes.length === 0 || item.branch_codes.includes(payload.branchCode)));
                    const [, monthText, dayText] = date.split("-");
                    const dow = weekday(date);
                    const outside = !inMonth(date, payload.year, payload.month);
                    const weekend = dow === 0 || dow === 6;
                    const offs = payload.advanceRequests.filter((item) => activeAdvance(item) && item.primary_branch_code === payload.branchCode && date >= item.start_date && date <= item.end_date);
                    const crowded = offs.length > (payload.policy?.max_concurrent_off_per_branch ?? 2);
                    return (
                      <th key={date} className={`group relative px-0.5 py-1.5 align-top font-medium sm:px-1 ${weekend ? "bg-rose-50/80" : ""} ${outside ? "opacity-50" : ""}`}>
                        <div className="space-y-1">
                          {promos.map((item) => <div key={item.id} className="truncate rounded px-1 py-0.5 text-[10px] font-semibold text-slate-900" style={{ background: item.banner_color || "#FDE68A" }}>{item.campaign_title}</div>)}
                          <div className="lg:hidden">{SHORT_DOW[dow]}. {Number(dayText)}/{Number(monthText)}</div>
                          <div className="hidden lg:block">{THAI_DOW[dow]} {Number(dayText)}/{Number(monthText)}</div>
                          {(() => {
                            const offNames = home.filter((person) => person.weekly_availability[String(dow) as "0" | "1" | "2" | "3" | "4" | "5" | "6"] === "OFF").map((person) => person.nickname);
                            return offNames.length > 0 ? <div className="truncate text-[10px] font-semibold text-rose-800" title={offNames.join(" ")}>📌 หยุดประจำ: {offNames.join(" ")}</div> : null;
                          })()}
                          {holiday ? <div className="truncate text-[10px] font-bold text-amber-800" title={holiday}>★ {holiday}</div> : null}
                          {offs.slice(0, 2).map((item) => <div key={item.id} className="truncate text-[10px] text-rose-700" title={item.reason}>ลา: {payload.employees.find((person) => person.id === item.employee_id)?.nickname}</div>)}
                          {crowded ? <div className="text-[10px] font-bold text-red-700">ขอหยุดชนกัน {offs.length} คน</div> : null}
                        </div>
                        {payload.canManage ? <button type="button" className="absolute right-1 top-1 hidden h-5 w-5 rounded-full bg-white text-[11px] font-bold text-slate-700 ring-1 ring-slate-300 group-hover:block" onClick={() => run(() => toggleExtraPromoDateAction({ brand: payload.brand, branchCode: payload.branchCode, year: payload.year, month: payload.month, workDate: date, enabled: !extraDates.has(date) }), extraDates.has(date) ? "ซ่อนกะเสริมแล้ว" : "เปิดกะเสริมแล้ว")}>{extraDates.has(date) ? "–" : "+"}</button> : null}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rowKeys.map(({ template, slot }, index) => {
                  const zone = zoneOf(template);
                  const previous = rowKeys[index - 1];
                  const zoneBreak = previous && zoneOf(previous.template) !== zone && zone !== "morning";
                  const dashed = previous && previous.template.shift_code === template.shift_code;
                  return (
                    <tr key={`${template.shift_code}-${slot}`} className={zoneBreak ? "border-t-[3px] border-slate-400" : dashed ? "border-t border-dashed border-slate-200" : "border-t border-slate-100"}>
                      <th className={`w-[64px] px-1.5 py-1.5 text-left sm:w-[76px] lg:w-28 ${ZONE_CLASS[zone]}`}><span className="lg:hidden">{slotTitle(template, slot).replace(/^กะ/, "")}</span><span className="hidden lg:inline">{zone === "morning" ? "☀️" : zone === "special" ? "⚡" : "🌤️"} {slotTitle(template, slot)}</span><div className="text-[10px] font-normal opacity-70">{template.start_time.slice(0, 5)}-{template.end_time.slice(0, 5)}</div></th>
                      {week.days.map((date) => {
                        const open = slot <= slotLimit(template, date, extraDates, payload) || Boolean(findSlot(payload.assignments, payload.branchCode, date, template.shift_code, slot));
                        if (!open) return <td key={date} className="px-1 py-1 text-slate-300">—</td>;
                        const current = findSlot(payload.assignments, payload.branchCode, date, template.shift_code, slot);
                        const cover = slotNeedsCover(current);
                        const resignedGap = current?.assignment_status.toUpperCase() === "VACANT_RESIGNED";
                        const former = payload.employees.find((person) => person.id === (current?.vacated_from_employee_id || current?.planned_employee_id));
                        const selected = cover ? "" : (current?.actual_employee_id || current?.planned_employee_id || "");
                        const painted = rostered.find((person) => person.id === selected);
                        const dim = Boolean(spotlight && selected && selected !== spotlight);
                        return (
                          <td key={date} className={`px-1 py-1 ${resignedGap ? "bg-orange-50" : cover ? "bg-red-50" : ""} ${dim ? "opacity-20" : ""}`}>
                            <select
                              disabled={!payload.canManage || busy}
                              className={`roster-pill w-full truncate rounded border px-0.5 py-1 text-[11px] leading-tight sm:text-xs ${resignedGap ? "border-2 border-orange-600" : cover ? "border-red-500" : ""}`}
                              style={painted ? { background: painted.pastel_bg_hex, color: painted.pastel_text_hex, borderColor: painted.pastel_border_hex } : undefined}
                              value={selected}
                              onChange={(event) => {
                                const employeeId = event.target.value || null;
                                if (!employeeId) {
                                  run(() => upsertWfmRosterSlotAction({ brand: payload.brand, branchCode: payload.branchCode, workDate: date, shiftCode: template.shift_code, slotNo: slot, employeeId: null, startTime: template.start_time, endTime: template.end_time }), "ล้างช่องกะแล้ว");
                                  return;
                                }
                                const person = rostered.find((item) => item.id === employeeId);
                                const mate = person ? sameBranchMate(person.id, date, template, slot, payload) : undefined;
                                if (person && mate) {
                                  const trimmed = computeDoubleShiftWindow(mate.start_time, mate.end_time, template.start_time, template.end_time);
                                  setDoubleDraft({ employeeId: person.id, workDate: date, shiftCode: template.shift_code, slotNo: slot, startTime: trimmed.startTime, endTime: trimmed.endTime, breakMinutes: 0 });
                                  return;
                                }
                                const avail = person ? availabilityWarning(person, date, template.start_time, template.shift_code) : null;
                                if (avail && !window.confirm(`${person?.nickname || "พนักงาน"} ตรงกับ${avail} ยืนยันจัดลงกะกรณีขาดคนและแจ้งล่วงหน้าแล้วใช่หรือไม่`)) return;
                                run(() => upsertWfmRosterSlotAction({ brand: payload.brand, branchCode: payload.branchCode, workDate: date, shiftCode: template.shift_code, slotNo: slot, employeeId, startTime: template.start_time, endTime: template.end_time }), "จัดคนลงกะแล้ว");
                              }}
                            >
                              <option value="">{resignedGap ? `[🚨 ว่าง - แทน ${former?.nickname || "พนักงานเดิม"}]` : cover ? "[ว่าง - รอจัดคนแทนลา]" : "ว่าง"}</option>
                              <optgroup label="พนักงานประจำสาขานี้">
                                {[...home].sort((left, right) => optionRank(left, date, template, slot, payload) - optionRank(right, date, template, slot, payload) || left.nickname.localeCompare(right.nickname, "th")).map((person) => <option key={person.id} value={person.id} disabled={optionLocked(person, date, template, payload)}>{optionLabel(person, date, template, slot, payload, person.id === selected)}</option>)}
                              </optgroup>
                              <optgroup label="ยืมตัวข้ามสาขา (แบรนด์เดียวกัน)">
                                {[...borrowed].sort((left, right) => optionRank(left, date, template, slot, payload) - optionRank(right, date, template, slot, payload) || left.nickname.localeCompare(right.nickname, "th")).map((person) => <option key={person.id} value={person.id} disabled={optionLocked(person, date, template, payload)}>{optionLabel(person, date, template, slot, payload, person.id === selected)}</option>)}
                              </optgroup>
                            </select>
                            {painted && payload.canManage && !sameBranchMate(painted.id, date, template, slot, payload) && availabilityWarning(painted, date, template.start_time, template.shift_code) ? <p className="mt-1 text-[10px] font-semibold text-rose-800">📌 ลงวันหยุดประจำ</p> : null}
                            {painted && payload.canManage && sameBranchMate(painted.id, date, template, slot, payload) ? (
                              <div className="mt-0.5 flex items-center justify-between gap-0.5 text-[10px] font-semibold text-amber-900"><span className="truncate">⚡ควบ +{hourText(shiftNetMinutes(current?.start_time || template.start_time, current?.end_time || template.end_time, current?.break_minutes ?? template.break_minutes) / 60)}ชม.</span><button type="button" className="shrink-0 underline" onClick={() => setDoubleDraft({ employeeId: painted.id, workDate: date, shiftCode: template.shift_code, slotNo: slot, startTime: (current?.start_time || template.start_time).slice(0, 5), endTime: (current?.end_time || template.end_time).slice(0, 5), breakMinutes: current?.break_minutes ?? 0 })}>⏱️</button></div>
                            ) : null}
                            {cover && payload.canManage ? <button type="button" className="mt-1 text-[10px] font-semibold text-orange-800" onClick={() => setAdvisor(true)}>✨ แนะนำ</button> : null}
                            {(() => {
                              const trace = current ? slotTrace(current, payload) : "";
                              const live = cellCheckin(payload, date, template, current);
                              const request = live?.linked_request_id ? payload.requests.find((item) => item.id === live.linked_request_id) : undefined;
                              const came = personName(payload, live?.employee_id) || live?.staff_name || "";
                              const was = personName(payload, live?.replaced_employee_id || current?.planned_employee_id);
                              const clock = checkInClock(live?.checked_in_at || null);
                              if (live && waiting(live.approval_status)) {
                                const label = `⏳ ${came} แทน ${was} (${clock})`;
                                return payload.canApprove && request ? <button type="button" className="mt-1 w-full truncate rounded bg-amber-200 px-1 py-1 text-left text-[10px] font-semibold text-amber-950" onClick={() => setQuick(request)}>{label}</button> : <p className="mt-1 truncate text-[10px] font-semibold text-amber-900">{label}</p>;
                              }
                              return trace ? <p className="truncate text-[10px] font-semibold text-emerald-800">{trace}</p> : null;
                            })()}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                <tr className="border-t border-slate-200 bg-slate-50">
                  <th className="px-2 py-2 text-left text-[10px] font-semibold text-slate-500">สรุปวัน</th>
                  {week.days.map((date) => {
                    const away = new Map<string, string[]>();
                    const leaveNames: string[] = [];
                    for (const row of payload.assignments) {
                      if (row.work_date !== date) continue;
                      const owner = workedEmployeeId(row);
                      const person = rostered.find((item) => item.id === owner);
                      if (!person || person.primary_branch_code !== payload.branchCode || row.branch_code === payload.branchCode) continue;
                      const list = away.get(row.branch_code) ?? [];
                      list.push(person.nickname);
                      away.set(row.branch_code, list);
                    }
                    for (const item of payload.advanceRequests) {
                      if (!activeAdvance(item) || date < item.start_date || date > item.end_date) continue;
                      const person = home.find((row) => row.id === item.employee_id);
                      if (person) leaveNames.push(person.nickname);
                    }
                    const working = new Set(payload.assignments.filter((row) => row.work_date === date).map((row) => workedEmployeeId(row)).filter(Boolean));
                    const resting = home.filter((person) => !working.has(person.id) && !leaveNames.includes(person.nickname)).map((person) => person.nickname);
                    return (
                      <td key={date} className="px-1 py-1 align-top text-[10px] leading-tight text-slate-600">
                        {[...away.entries()].map(([branch, names]) => <div key={branch}>ไป {branch}: {names.join(" ")}</div>)}
                        {leaveNames.length > 0 ? <div>ลา/ติดธุระ: {leaveNames.join(" ")}</div> : null}
                        {resting.length > 0 ? <div>หยุด: {resting.slice(0, 4).join(" ")}{resting.length > 4 ? ` +${resting.length - 4}` : ""}</div> : null}
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </section>
        );
      })}
      <section className="overflow-x-auto rounded-2xl border bg-white">
        <h3 className="px-3 py-2 text-sm font-bold">สรุปยอดกะและชั่วโมงรายบุคคลประจำเดือน</h3>
        <p className="px-3 pb-2 text-xs text-slate-500">อ้างอิงรหัสพนักงานเดียวกับทะเบียน `/fnb/people` สำหรับนำไปคิดเงินเดือน หน้านี้ไม่แสดงฐานเงินเดือนหรือเรตค่าจ้าง</p>
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="bg-slate-50">
            <tr>
              <th className="px-2 py-2">พนักงาน</th>
              {payload.branches.map((branch) => <th key={branch.code} className="px-2 py-2">{branch.code}</th>)}
              <th className="px-2 py-2">กะปกติ</th>
              <th className="px-2 py-2">เกินวันหยุดสัปดาห์</th>
              <th className="px-2 py-2">นักขัตฤกษ์</th>
              <th className="px-2 py-2">ชั่วโมงสุทธิ</th>
              <th className="px-2 py-2">ชั่วโมงควบกะ</th>
              <th className="px-2 py-2">จำนวนกะ</th>
              <th className="px-2 py-2">ลา</th>
            </tr>
          </thead>
          <tbody>
            {summary.map((row) => {
              const person = payload.employees.find((item) => item.id === row.employee_id);
              const leave = `ป่วย ${row.leave_days.sick} / กิจ ${row.leave_days.personal} / พักร้อน ${row.leave_days.vacation} / ชดเชย ${row.leave_days.comp_off} / ขาด ${row.leave_days.absence}`;
              return (
                <tr key={row.employee_id} className="border-t">
                  <td className="px-2 py-2">{person?.nickname} · {person?.full_name}<div className="text-slate-500">{person?.username} · {wfmEmploymentLabel(person?.employment_type || "")}</div>{row.warnings.map((item) => <div key={item} className="text-amber-800">{item}</div>)}</td>
                  {payload.branches.map((branch) => <td key={branch.code} className="px-2 py-2">{row.shifts_by_branch[branch.code] ?? 0}</td>)}
                  <td className="px-2 py-2">{row.normal_shifts}</td>
                  <td className="px-2 py-2">{row.extra_shifts_over_weekly_rest}</td>
                  <td className="px-2 py-2">{row.holiday_shifts}</td>
                  <td className="px-2 py-2">{person?.employment_type === "PART_TIME_HOURLY" ? row.net_hours : "—"}</td>
                  <td className="px-2 py-2">{person?.employment_type === "FULL_TIME_MONTHLY" ? row.double_shift_hours : "—"}</td>
                  <td className="px-2 py-2">{row.shift_count}</td>
                  <td className="px-2 py-2">{leave}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <section className="overflow-x-auto rounded-2xl border bg-white">
        <h3 className="px-3 py-2 text-sm font-bold">📋 สรุปประวัติการสลับกะ / แทนกะ / เสริมกะประจำเดือน (เชื่อมข้อมูลคำนวณเงินเดือน)</h3>
        <table className="w-full min-w-[880px] text-left text-xs">
          <thead className="bg-slate-50"><tr>{["วันที่", "สาขา·กะ", "แผนตารางเดิม", "ผู้เข้าปฏิบัติงานจริง (เวลาเช็กอิน)", "รูปแบบ (สลับกะ/แทนกะ/เสริมกะ)", "เงื่อนไขเงินเดือน", "สถานะ & ปุ่มลัดอนุมัติ"].map((label) => <th key={label} className="px-2 py-2">{label}</th>)}</tr></thead>
          <tbody>
            {payload.requests.filter((row) => ["SHIFT_SWAP", "DAY_OFF_SWAP", "SHIFT_COVER", "EXTRA_SHIFT_ADD"].includes(row.request_type)).map((row) => {
              const planned = personName(payload, row.requester_employee_id) || "-";
              const checkin = payload.checkins.find((item) => item.linked_request_id === row.id);
              const actual = personName(payload, row.swap_with_employee_id) || checkin?.staff_name || planned;
              const linked = payload.assignments.find((item) => item.id === row.source_assignment_id) || payload.assignments.find((item) => item.branch_code === row.branch_code && item.work_date === row.target_date && item.shift_code === row.source_shift_code);
              const mode = row.request_type === "SHIFT_SWAP" || row.request_type === "DAY_OFF_SWAP" ? "สลับกะ" : row.request_type === "SHIFT_COVER" ? "แทนกะ" : "เสริมกะ";
              const clock = checkInClock(row.actual_check_in_at || checkin?.checked_in_at || linked?.actual_check_in_at || null);
              const [, monthText, dayText] = row.target_date.split("-");
              const pendingRow = waiting(row.status) && payload.canApprove && (!["PENDING_EXEC_APPROVAL", "PENDING_EXECUTIVE"].includes(row.status.toUpperCase()) || payload.isSuperAdmin);
              return (
                <tr key={row.id} className="border-t">
                  <td className="px-2 py-2">{dayText}/{monthText}</td>
                  <td className="px-2 py-2">{row.branch_code} · {row.source_shift_code || "-"}</td>
                  <td className="px-2 py-2">{planned}</td>
                  <td className="px-2 py-2">{actual}{clock ? ` (${clock})` : ""}</td>
                  <td className="px-2 py-2">{mode}</td>
                  <td className="px-2 py-2">{payrollCondition(row.request_type, row.cover_deduction_mode || row.cover_pay_mode, row.status)}</td>
                  <td className="px-2 py-2">{row.status}{row.reviewed_by_name ? ` · ${row.reviewed_by_name}` : ""}{pendingRow ? <button type="button" className="ml-2 rounded bg-emerald-700 px-2 py-1 font-semibold text-white" onClick={() => setQuick(row)}>อนุมัติ</button> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function DoubleShiftModal(props: {
  draft: { employeeId: string; workDate: string; shiftCode: string; slotNo: number; startTime: string; endTime: string; breakMinutes: number };
  nickname: string;
  busy: boolean;
  onClose: () => void;
  onChange: (next: { employeeId: string; workDate: string; shiftCode: string; slotNo: number; startTime: string; endTime: string; breakMinutes: number }) => void;
  onSave: () => void;
}) {
  const net = shiftNetMinutes(props.draft.startTime, props.draft.endTime, props.draft.breakMinutes) / 60;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={props.onClose}>
      <form className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); props.onSave(); }}>
        <h3 className="font-semibold">⚡ ยืนยันการจัดควบกะ & เวลาคิดค่าแรงเพิ่ม</h3>
        <p className="text-sm">{props.nickname} {props.draft.startTime} ถึง {props.draft.endTime}, พัก {props.draft.breakMinutes} นาที = +{net.toFixed(1)} ชม.</p>
        <label className="block text-sm">เวลาเริ่ม<input type="time" className="mt-1 w-full rounded border px-2 py-1" value={props.draft.startTime} onChange={(event) => props.onChange({ ...props.draft, startTime: event.target.value })} /></label>
        <label className="block text-sm">เวลาเลิก<input type="time" className="mt-1 w-full rounded border px-2 py-1" value={props.draft.endTime} onChange={(event) => props.onChange({ ...props.draft, endTime: event.target.value })} /></label>
        <label className="block text-sm">พักเบรก (นาที)<input type="number" min={0} className="mt-1 w-full rounded border px-2 py-1" value={props.draft.breakMinutes} onChange={(event) => props.onChange({ ...props.draft, breakMinutes: Number(event.target.value) || 0 })} /></label>
        <div className="flex gap-2">
          <button className="rounded-lg bg-amber-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={props.busy} type="submit">ยืนยันบันทึก</button>
          <button className="rounded-lg border px-3 py-2 text-sm" type="button" onClick={props.onClose}>ปิด</button>
        </div>
      </form>
    </div>
  );
}

function QuickSwapModal(props: {
  payload: WfmScheduleWorkspace;
  request: WfmShiftRequest;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: { brand: string; requestId: string; decision: "APPROVED" | "REJECTED"; reviewNote: string; overrideRequestType?: string; overrideSwapTargetId?: string | null; allowDoubleShift?: boolean }) => void;
}) {
  const partner = props.payload.employees.find((item) => item.id === props.request.swap_with_employee_id);
  const owner = props.payload.employees.find((item) => item.id === props.request.requester_employee_id);
  const sameDay = props.payload.assignments
    .filter((item) => item.branch_code === props.request.branch_code && item.work_date === props.request.target_date && item.id !== props.request.source_assignment_id && (item.planned_employee_id === props.request.swap_with_employee_id || item.actual_employee_id === props.request.swap_with_employee_id))
    .sort((left, right) => left.start_time.localeCompare(right.start_time))[0] ?? null;
  const [doubleShift, setDoubleShift] = useState(props.request.request_type === "SHIFT_COVER" && Boolean(sameDay));
  const [, month, day] = props.request.target_date.split("-");
  const sameDayShift = sameDay && Number(sameDay.start_time.slice(0, 2)) >= 11 ? "กะบ่าย" : "กะเช้า";
  const note = doubleShift ? "ยืนยันอยู่ควบ 2 กะแทนเพื่อนลา/ป่วย" : sameDay ? "สลับที่นั่งในวันเดียวกัน" : "อนุมัติจากช่องตารางกะ";
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={props.onClose}>
      <form className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit({
          brand: props.payload.brand,
          requestId: props.request.id,
          decision: "APPROVED",
          reviewNote: note,
          overrideRequestType: doubleShift ? "SHIFT_COVER" : "SHIFT_SWAP",
          overrideSwapTargetId: doubleShift ? null : sameDay?.id || props.request.swap_target_assignment_id,
          allowDoubleShift: doubleShift,
        });
      }}>
        <h3 className="font-semibold">อนุมัติจากช่องตาราง</h3>
        {sameDay && partner && doubleShift ? <p className="rounded-md bg-sky-100 px-2 py-1 text-sm text-sky-950">⚡ ยืนยันให้ {partner.nickname} อยู่ควบ 2 กะทั้งวัน (เช้า + บ่าย) แทนเพื่อนที่ลา/ป่วย — กดอนุมัติแล้วจะบันทึกเป็นแทนกะแบบควบ ไม่สลับที่นั่ง</p> : sameDay && partner ? <p className="rounded-md bg-sky-100 px-2 py-1 text-sm text-sky-950">💡 ตรวจพบว่า {partner.nickname} มี{sameDayShift} ({sameDay.start_time.slice(0, 5)}–{sameDay.end_time.slice(0, 5)}) ในวันเดียวกัน ({day}/{month}) — ระบบตั้งค่าสลับที่นั่งให้พร้อมกดอนุมัติทันที</p> : <p className="text-sm">{owner?.nickname || "เจ้าของกะ"} · {props.request.target_date}</p>}
        {sameDay && partner ? <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={doubleShift} onChange={(event) => setDoubleShift(event.target.checked)} />⚡ กรณีพิเศษ: ยืนยันให้ {partner.nickname} อยู่ควบ 2 กะทั้งวัน (เช้า + บ่าย) แทนเพื่อนที่ลาหยุด</label> : null}
        <div className="flex gap-2">
          <button className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={props.busy} type="submit">อนุมัติ</button>
          <button className="rounded-lg border px-3 py-2 text-sm" type="button" onClick={props.onClose}>ปิด</button>
        </div>
      </form>
    </div>
  );
}

function ReplacementDesk(props: {
  payload: WfmScheduleWorkspace;
  vacancies: WfmRosterAssignment[];
  monthCounts: Map<string, number>;
  busy: boolean;
  onClose: () => void;
  onPick: (slot: WfmRosterAssignment, pick: ReplacementCandidate) => void;
  onFill: (pairs: { slot: WfmRosterAssignment; employeeId: string }[]) => void;
}) {
  const counts = Object.fromEntries(props.monthCounts);
  const rows = props.vacancies.map((slot) => ({
    slot,
    picks: recommendReplacementCandidates({
      workDate: slot.work_date,
      branchCode: props.payload.branchCode,
      start: slot.start_time,
      end: slot.end_time,
      shiftCode: slot.shift_code,
      slotNo: slot.slot_no,
      employees: props.payload.employees,
      assignments: props.payload.assignments,
      advanceRequests: props.payload.advanceRequests,
      minRestHours: props.payload.policy?.min_rest_hours_warning ?? 9,
      monthShiftCounts: counts,
    }),
  }));
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={props.onClose}>
      <section className="max-h-[85vh] w-full max-w-3xl space-y-3 overflow-y-auto rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">✨ แนะนำคนแทนกะอัตโนมัติ</h3>
          <button type="button" className="text-sm underline" onClick={props.onClose}>ปิด</button>
        </div>
        <button type="button" disabled={props.busy} className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50" onClick={() => props.onFill(rows.flatMap((row) => {
          const clean = row.picks.find((pick) => !pick.warning && !pick.isDoubleShift);
          return clean ? [{ slot: row.slot, employeeId: clean.employeeId }] : [];
        }))}>⚡ บรรจุตัวเลือกอันดับ #1 ให้ครบทุกกะว่างที่เลือก</button>
        {rows.map((row) => {
          const [, month, day] = row.slot.work_date.split("-");
          return (
            <article key={row.slot.id || `${row.slot.work_date}-${row.slot.shift_code}-${row.slot.slot_no}`} className="rounded-xl border p-3 text-sm">
              <p className="font-semibold">{Number(day)}/{Number(month)} {row.slot.shift_code}-{row.slot.slot_no}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {row.picks.length === 0 ? <span className="text-slate-500">ยังไม่มีคนว่างที่ผ่านเกณฑ์</span> : row.picks.map((pick, index) => (
                  <button key={pick.employeeId} type="button" disabled={props.busy} className="rounded-full border px-3 py-1 text-left" onClick={() => props.onPick(row.slot, pick)}>
                    เลือก {pick.nickname} <span className="text-xs text-slate-600">#{index + 1} {pick.badges.join(" ")} {pick.warning || ""}</span>
                  </button>
                ))}
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
