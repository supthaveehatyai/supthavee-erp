"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { acknowledgeCheckinPartnerAction, getMyScheduleAndSwapWorkspaceAction, submitWfmAdvanceRequestAction, submitWfmShiftRequestAction } from "@/app/actions/fnb/schedule-actions";
import { addDays, clockLabel, monthWindow } from "@/lib/fnb/wfm-calculator";
import { WFM_ADVANCE_TYPES, WFM_LEAVE_SUBTYPES, WFM_REQUEST_TYPES, WFM_UNAVAILABLE_SCOPES, wfmAdvanceLabel, wfmEmploymentLabel, wfmRequestLabel, type WfmMyScheduleWorkspace } from "@/types/fnb-wfm";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

export function MySchedulePanel({ brand }: { brand: string }) {
  const [data, setData] = useState<WfmMyScheduleWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requestType, setRequestType] = useState<string>("SHIFT_SWAP");
  const [view, setView] = useState<"mine" | "branch">("mine");
  const [branchCode, setBranchCode] = useState("");
  const [busy, start] = useTransition();
  const spec = WFM_REQUEST_TYPES.find((item) => item.code === requestType) ?? WFM_REQUEST_TYPES[0];

  function reload(year?: number, month?: number) {
    void getMyScheduleAndSwapWorkspaceAction(year && month ? { year, month } : undefined).then((loaded) => {
      setData(loaded.data);
      setError(loaded.error);
      if (loaded.data) setBranchCode((current) => current || loaded.data?.allowedBranchCodes[0] || loaded.data?.branches[0]?.code || "");
    });
  }

  function moveMonth(delta: number) {
    if (!data) return;
    const next = new Date(Date.UTC(data.year, data.month - 1 + delta, 1));
    reload(next.getUTCFullYear(), next.getUTCMonth() + 1);
  }

  useEffect(() => { reload(); }, []);

  if (!data && !error) return <p className="text-sm text-slate-500">กำลังโหลดตารางกะของฉัน...</p>;
  if (!data) return <p className="text-sm text-red-700">{error}</p>;
  const branch = branchCode || data.assignments[0]?.branch_code || data.templates[0]?.branch_code || "";
  const window = monthWindow(data.year, data.month);
  const mineId = data.employee?.id || "";
  const myShifts = data.assignments.filter((row) => (row.actual_employee_id || row.planned_employee_id) === mineId);
  const nick = (id: string | null) => data.coworkers.find((item) => item.id === id)?.nickname || (id === mineId ? data.employee?.nickname : "") || "";
  function clockOf(iso: string | null): string {
    if (!iso) return "";
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso.slice(0, 5);
    return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(parsed);
  }
  return (
    <div className="space-y-4">
      {data.employee?.can_manage_schedule ? <Link href={`/fnb/schedule?brand=${brand}`} className="inline-flex rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white">[ 📊 เปิดตารางกะทั้งร้าน (มุมมองแนวนอน 7 วัน) ]</Link> : null}
      <section className="space-y-3 rounded-2xl border bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">📅 ตารางงาน</h2>
          <div className="flex gap-2 text-xs">
            <button type="button" className="rounded-full border px-3 py-1" onClick={() => moveMonth(-1)}>เดือนก่อน</button>
            <button type="button" className="rounded-full border px-3 py-1" onClick={() => reload()}>เดือนปัจจุบัน</button>
            <button type="button" className="rounded-full border px-3 py-1" onClick={() => moveMonth(1)}>เดือนถัดไป</button>
          </div>
        </div>
        <p className="text-sm text-slate-500">{data.employee ? `${data.employee.nickname} · ${data.employee.full_name}` : "ไม่พบบัญชีนี้ในทะเบียนพนักงาน"} · งวด {data.monthLabel}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${view === "mine" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setView("mine")}>👤 ตารางงานของฉัน</button>
          <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${view === "branch" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setView("branch")}>🏪 ตารางกะของสาขา</button>
        </div>
        {data.partnerAcks.map((row) => (
          <button key={row.id} type="button" disabled={busy} className="block w-full rounded-xl bg-emerald-700 px-3 py-3 text-left text-sm font-semibold text-white disabled:opacity-50" onClick={() => start(async () => {
            const saved = await acknowledgeCheckinPartnerAction(row.id);
            if (!saved.ok) toast.error(saved.error);
            else { toast.success("รับทราบการสลับ/แทนกะแล้ว"); reload(data.year, data.month); }
          })}>👍 รับทราบว่าสลับ/ให้เพื่อนเข้าแทนจริง · {row.target_date} {row.branch_code}</button>
        ))}
        {view === "mine" ? (
          <>
            <p className="rounded-xl px-3 py-2 text-sm font-semibold text-slate-900" style={{ background: data.employee?.pastel_bg_hex || "#F8FAFC" }}>กะทั้งเดือน {myShifts.length} กะ</p>
            {window.weeks.map((week) => (
              <div key={week.monday} className="space-y-2">
                <p className="text-xs font-bold text-slate-500">สัปดาห์ที่ {week.index}</p>
                {week.days.filter((date) => date.slice(0, 7) === `${data.year}-${String(data.month).padStart(2, "0")}`).map((date) => {
                  const rows = myShifts.filter((row) => row.work_date === date);
                  const pending = data.requests.some((row) => row.target_date === date && !["APPROVED", "REJECTED", "CANCELLED"].includes(row.status.toUpperCase()));
                  return (
                    <article key={date} className="rounded-xl border px-3 py-2 text-sm" style={rows[0] ? { background: data.employee?.pastel_bg_hex, borderColor: data.employee?.pastel_border_hex } : undefined}>
                      <p className="font-semibold">{date.slice(8)}/{date.slice(5, 7)}</p>
                      {rows.length === 0 ? <p className="text-slate-500">หยุด</p> : rows.map((row) => {
                        const buddy = data.assignments.find((item) => item.id !== row.id && item.work_date === date && item.branch_code === row.branch_code && item.shift_code === row.shift_code && (item.actual_employee_id || item.planned_employee_id));
                        const buddyName = nick(buddy?.actual_employee_id || buddy?.planned_employee_id || null);
                        const arrived = clockOf(row.actual_check_in_at);
                        return (
                          <p key={row.id}>{row.branch_code} · {row.shift_code} {clockLabel(row.start_time)}-{clockLabel(row.end_time)}{buddyName ? ` · คู่บัดดี้ ${buddyName}` : ""}{arrived ? ` · 🟢 เข้างานแล้ว ${arrived} น.` : ""}</p>
                        );
                      })}
                      {pending ? <p className="text-xs font-semibold text-amber-800">⏳ รออนุมัติสลับ/แทนกะ</p> : null}
                    </article>
                  );
                })}
              </div>
            ))}
          </>
        ) : (
          <>
            <label className="block text-sm">สาขา
              <select className={field} value={branch} onChange={(event) => setBranchCode(event.target.value)}>
                {data.branches.map((item) => <option key={item.code} value={item.code}>{item.code} {item.name}</option>)}
              </select>
            </label>
            {(() => {
              const roster = data.rosters.find((item) => item.branch_code === branch);
              const published = ["PUBLISHED", "APPROVED", "ACTIVE", "LOCKED"].includes((roster?.status || "").toUpperCase());
              return <p className={`rounded-xl px-3 py-2 text-sm font-semibold ${published ? "bg-emerald-50 text-emerald-900" : "bg-slate-100 text-slate-700"}`}>{published ? "📢 ตารางประกาศใช้แล้ว" : "📝 ตารางร่างล่วงหน้า"}</p>;
            })()}
            {window.weeks.map((week) => (
              <div key={week.monday} className="space-y-2">
                <p className="text-xs font-bold text-slate-500">สัปดาห์ที่ {week.index}</p>
                {week.days.filter((date) => date.slice(0, 7) === `${data.year}-${String(data.month).padStart(2, "0")}`).map((date) => {
                  const rows = data.assignments.filter((row) => row.work_date === date && row.branch_code === branch);
                  return (
                    <article key={date} className="rounded-xl bg-slate-50 px-3 py-2 text-sm">
                      <p className="font-semibold">{date.slice(8)}/{date.slice(5, 7)}</p>
                      {rows.length === 0 ? <p className="text-slate-500">ยังไม่จัดคน</p> : rows.map((row) => {
                        const owner = row.actual_employee_id || row.planned_employee_id;
                        return <p key={row.id}>{nick(owner) || "ว่าง"} · {row.shift_code} {clockLabel(row.start_time)}-{clockLabel(row.end_time)}</p>;
                      })}
                    </article>
                  );
                })}
              </div>
            ))}
          </>
        )}
      </section>
      {data.employee ? (
        <form className="grid gap-3 rounded-2xl border bg-white p-4" onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          const advanceType = String(body.get("advance_type") || "PREFERRED_WEEKLY_OFF");
          start(async () => {
            const saved = await submitWfmAdvanceRequestAction({
              brand,
              branchCode: String(body.get("branch_code") || branch),
              employeeId: data.employee?.id || "",
              advanceType,
              leaveSubtype: advanceType === "ADVANCE_LEAVE" ? String(body.get("leave_subtype") || "PERSONAL") : "NONE",
              startDate: String(body.get("start_date") || ""),
              endDate: String(body.get("end_date") || ""),
              unavailableScope: advanceType === "PT_UNAVAILABLE" ? String(body.get("unavailable_scope") || "ALL_DAY") : "ALL_DAY",
              reason: String(body.get("reason") || ""),
            });
            if (!saved.ok) toast.error(saved.error);
            else {
              toast.success(saved.warning || "ส่งแจ้งลาล่วงหน้าแล้ว");
              reload();
            }
          });
        }}>
          <h3 className="font-semibold">🗓️ แจ้งลา & วันติดธุระล่วงหน้า</h3>
          <label className="text-sm">ประเภท
            <select name="advance_type" className={field} defaultValue="PREFERRED_WEEKLY_OFF">
              {WFM_ADVANCE_TYPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
          <label className="text-sm">สิทธิ์ลา
            <select name="leave_subtype" className={field}>
              {WFM_LEAVE_SUBTYPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
          <label className="text-sm">ช่วงที่ติด
            <select name="unavailable_scope" className={field}>
              {WFM_UNAVAILABLE_SCOPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
          <label className="text-sm">วันเริ่ม<input type="date" name="start_date" required className={field} /></label>
          <label className="text-sm">วันสิ้นสุด<input type="date" name="end_date" className={field} /></label>
          <label className="text-sm">สาขา
            <select name="branch_code" className={field} defaultValue={branch}>
              {[...new Set(data.templates.map((item) => item.branch_code))].map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
          <label className="text-sm">เหตุผล<textarea name="reason" required className={field} /></label>
          <button disabled={busy} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white" type="submit">ส่งแจ้งล่วงหน้า</button>
          <ul className="space-y-1 text-xs text-slate-600">
            {data.advanceRequests.map((row) => <li key={row.id}>{wfmAdvanceLabel(row.advance_type)} · {row.start_date} – {row.end_date} · {row.status} · {row.reason}</li>)}
          </ul>
        </form>
      ) : null}
      {data.employee ? (
        <form className="grid gap-3 rounded-2xl border bg-white p-4" onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          const startDate = String(body.get("target_date") || "");
          const endDate = String(body.get("target_end_date") || "") || startDate;
          let leaveDays = 0;
          if (spec.isLeave && startDate) {
            let cursor = startDate;
            while (cursor <= endDate && leaveDays < 62) {
              leaveDays += 1;
              cursor = addDays(cursor, 1);
            }
          }
          start(async () => {
            const saved = await submitWfmShiftRequestAction({
              brand,
              branchCode: String(body.get("branch_code") || branch),
              requestType,
              requesterEmployeeId: data.employee?.id || "",
              targetDate: startDate,
              targetEndDate: spec.isLeave ? endDate : null,
              sourceShiftCode: String(body.get("source_shift_code") || "") || null,
              swapWithEmployeeId: spec.needsPartner ? String(body.get("swap_with_employee_id") || "") : null,
              leaveDaysCount: leaveDays,
              reason: String(body.get("reason") || ""),
            });
            if (!saved.ok) toast.error(saved.error);
            else {
              toast.success(saved.warning || `ส่งคำขอ ${saved.requestNo} แล้ว`);
              reload();
            }
          });
        }}>
          <h3 className="font-semibold">ขอสลับกะ / ลางาน</h3>
          <label className="text-sm">ประเภท
            <select className={field} value={requestType} onChange={(event) => setRequestType(event.target.value)}>
              {WFM_REQUEST_TYPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
          <label className="text-sm">สาขา
            <select name="branch_code" className={field} defaultValue={branch}>
              {[...new Set(data.templates.map((item) => item.branch_code))].map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
          <label className="text-sm">วันที่<input type="date" name="target_date" required className={field} /></label>
          {spec.isLeave ? <label className="text-sm">ถึงวันที่<input type="date" name="target_end_date" className={field} /></label> : null}
          <label className="text-sm">กะ
            <select name="source_shift_code" className={field}>
              {data.templates.filter((item) => item.branch_code === branch || !branch).map((item) => <option key={item.id} value={item.shift_code}>{item.branch_code} {item.shift_name_th}</option>)}
            </select>
          </label>
          {spec.needsPartner ? (
            <label className="text-sm">เพื่อนร่วมกะ
              <select name="swap_with_employee_id" required className={field} defaultValue="">
                <option value="" disabled>เลือกชื่อจากทะเบียน</option>
                {data.coworkers.map((item) => <option key={item.id} value={item.id}>{item.nickname} · {wfmEmploymentLabel(item.employment_type)}</option>)}
              </select>
            </label>
          ) : null}
          <label className="text-sm">เหตุผล<textarea name="reason" required className={field} rows={2} /></label>
          <button disabled={busy} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white" type="submit">ส่งคำขอ</button>
        </form>
      ) : null}
      <ul className="space-y-2 text-sm">
        {data.requests.map((row) => <li key={row.id} className="rounded-lg border bg-white px-3 py-2">{row.request_no} · {wfmRequestLabel(row.request_type)} · {row.target_date} · {row.status}</li>)}
      </ul>
    </div>
  );
}
