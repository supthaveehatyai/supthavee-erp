"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { getMyScheduleAndSwapWorkspaceAction, submitWfmAdvanceRequestAction, submitWfmShiftRequestAction } from "@/app/actions/fnb/schedule-actions";
import { addDays, clockLabel } from "@/lib/fnb/wfm-calculator";
import { WFM_ADVANCE_TYPES, WFM_LEAVE_SUBTYPES, WFM_REQUEST_TYPES, WFM_UNAVAILABLE_SCOPES, wfmAdvanceLabel, wfmEmploymentLabel, wfmRequestLabel, type WfmMyScheduleWorkspace } from "@/types/fnb-wfm";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

export function MySchedulePanel({ brand }: { brand: string }) {
  const [data, setData] = useState<WfmMyScheduleWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requestType, setRequestType] = useState<string>("SHIFT_SWAP");
  const [busy, start] = useTransition();
  const spec = WFM_REQUEST_TYPES.find((item) => item.code === requestType) ?? WFM_REQUEST_TYPES[0];

  function reload() {
    void getMyScheduleAndSwapWorkspaceAction().then((loaded) => {
      setData(loaded.data);
      setError(loaded.error);
    });
  }

  useEffect(() => { reload(); }, []);

  if (!data && !error) return <p className="text-sm text-slate-500">กำลังโหลดตารางกะของฉัน...</p>;
  if (!data) return <p className="text-sm text-red-700">{error}</p>;
  const branch = data.assignments[0]?.branch_code || data.templates[0]?.branch_code || "";
  return (
    <div className="space-y-4">
      <section className="rounded-2xl border bg-white p-4">
        <h2 className="text-lg font-bold">ตารางกะของฉัน</h2>
        <p className="text-sm text-slate-500">{data.employee ? `${data.employee.nickname} · ${data.employee.full_name}` : "ไม่พบบัญชีนี้ในทะเบียนพนักงาน"} · งวด {data.monthLabel}</p>
        <ul className="mt-3 space-y-2 text-sm">
          {data.assignments.map((row) => (
            <li key={row.id} className="rounded-lg bg-slate-50 px-3 py-2">{row.work_date} · {row.branch_code} · {row.shift_code} {clockLabel(row.start_time)}-{clockLabel(row.end_time)} · {row.assignment_status}</li>
          ))}
          {data.assignments.length === 0 ? <li className="text-slate-500">เดือนนี้ยังไม่มีกะที่ประกาศในชื่อของคุณ</li> : null}
        </ul>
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
