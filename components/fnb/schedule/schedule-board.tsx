"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { copyWfmWeekPatternAction, toggleExtraPromoDateAction, transitionWfmRosterStatusAction, upsertWfmRosterSlotAction } from "@/app/actions/fnb/schedule-actions";
import { conflictBadge, monthWindow, slotNeedsCover, summarizeWfmMonth } from "@/lib/fnb/wfm-calculator";
import { wfmEmploymentLabel, type WfmRosterAssignment, type WfmScheduleWorkspace, type WfmShiftTemplate } from "@/types/fnb-wfm";

const WEEK_TINT = ["bg-amber-100", "bg-sky-100", "bg-rose-100", "bg-emerald-100", "bg-violet-100"];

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

export function ScheduleBoard({ payload }: { payload: WfmScheduleWorkspace }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const grid = monthWindow(payload.year, payload.month);
  const roster = payload.rosters.find((item) => item.branch_code === payload.branchCode);
  const extraDates = new Set(roster?.extra_slots_enabled_dates ?? []);
  const templates = payload.templates.filter((item) => item.branch_code === payload.branchCode).sort((a, b) => a.sort_order - b.sort_order);
  const rostered = payload.employees.filter((item) => item.is_rostered);
  const home = rostered.filter((item) => item.primary_branch_code === payload.branchCode);
  const borrowed = rostered.filter((item) => item.primary_branch_code !== payload.branchCode);
  const holidayMap = new Map(payload.holidays.filter((item) => item.is_active).map((item) => [item.holiday_date, item.holiday_name_th]));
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

  function run(task: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    start(async () => {
      const saved = await task();
      if (!saved.ok) toast.error(saved.error ?? "บันทึกไม่สำเร็จ");
      else {
        toast.success(success);
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-4">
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
            <table className="min-w-[880px] w-full border-collapse text-left text-xs">
              <thead>
                <tr>
                  <th className="w-28 px-2 py-2">กะ</th>
                  {week.days.map((date) => {
                    const holiday = holidayMap.get(date);
                    const promos = payload.campaigns.filter((item) => item.is_active && item.start_date <= date && item.end_date >= date && (item.branch_codes.length === 0 || item.branch_codes.includes(payload.branchCode)));
                    const [, month, day] = date.split("-");
                    return (
                      <th key={date} className="min-w-36 px-1 py-2 align-top font-medium">
                        <div className="space-y-1">
                          {promos.map((item) => <div key={item.id} className="rounded px-1 py-0.5 text-[10px] font-semibold text-slate-900" style={{ background: item.banner_color || "#FDE68A" }}>{item.campaign_title}</div>)}
                          <div>{day}/{month}{holiday ? <span className="ml-1 rounded bg-amber-300 px-1 text-[10px] font-bold">★ นักขัตฤกษ์ {holiday}</span> : null}</div>
                          {payload.canManage ? <button type="button" className="text-[10px] text-[var(--fnb-brand)]" onClick={() => run(() => toggleExtraPromoDateAction({ brand: payload.brand, branchCode: payload.branchCode, year: payload.year, month: payload.month, workDate: date, enabled: !extraDates.has(date) }), extraDates.has(date) ? "ซ่อนกะเสริมแล้ว" : "เปิดกะเสริมแล้ว")}>{extraDates.has(date) ? "ซ่อนกะเสริม" : "+ เสริมกะ"}</button> : null}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rowKeys.map(({ template, slot }) => (
                  <tr key={`${template.shift_code}-${slot}`} className="border-t">
                    <th className="px-2 py-2 text-left">{slotTitle(template, slot)}<div className="font-normal text-slate-500">{template.start_time.slice(0, 5)}-{template.end_time.slice(0, 5)}</div></th>
                    {week.days.map((date) => {
                      const open = slot <= slotLimit(template, date, extraDates, payload) || Boolean(findSlot(payload.assignments, payload.branchCode, date, template.shift_code, slot));
                      if (!open) return <td key={date} className="px-1 py-1 text-slate-300">—</td>;
                      const current = findSlot(payload.assignments, payload.branchCode, date, template.shift_code, slot);
                      const cover = slotNeedsCover(current);
                      const selected = cover ? "" : (current?.actual_employee_id || current?.planned_employee_id || "");
                      return (
                        <td key={date} className={`px-1 py-1 ${cover ? "bg-red-50" : ""}`}>
                          <select
                            disabled={!payload.canManage || busy}
                            className={`w-full rounded border px-1 py-1 ${cover ? "border-red-500" : "border-slate-200"}`}
                            value={selected}
                            onChange={(event) => {
                              const employeeId = event.target.value || null;
                              run(() => upsertWfmRosterSlotAction({
                                brand: payload.brand,
                                branchCode: payload.branchCode,
                                workDate: date,
                                shiftCode: template.shift_code,
                                slotNo: slot,
                                employeeId,
                                startTime: template.start_time,
                                endTime: template.end_time,
                              }), employeeId ? "จัดคนลงกะแล้ว" : "ล้างช่องกะแล้ว");
                            }}
                          >
                            <option value="">{cover ? "[ว่าง - รอจัดคนแทนลา]" : "— ว่าง —"}</option>
                            <optgroup label="พนักงานประจำสาขานี้">
                              {home.map((person) => <option key={person.id} value={person.id}>{person.nickname} · {wfmEmploymentLabel(person.employment_type)} {conflictBadge({ employeeId: person.id, workDate: date, branchCode: payload.branchCode, start: template.start_time, end: template.end_time, assignments: payload.assignments }) ?? ""}</option>)}
                            </optgroup>
                            <optgroup label="ยืมตัวข้ามสาขา (แบรนด์เดียวกัน)">
                              {borrowed.map((person) => <option key={person.id} value={person.id}>{person.nickname} · {wfmEmploymentLabel(person.employment_type)} {conflictBadge({ employeeId: person.id, workDate: date, branchCode: payload.branchCode, start: template.start_time, end: template.end_time, assignments: payload.assignments }) ?? ""}</option>)}
                            </optgroup>
                          </select>
                        </td>
                      );
                    })}
                  </tr>
                ))}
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
                  <td className="px-2 py-2">{person?.employment_type === "DAILY_WAGE" ? row.shift_count : row.shift_count}</td>
                  <td className="px-2 py-2">{leave}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
