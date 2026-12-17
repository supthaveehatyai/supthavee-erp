"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { reviewWfmAdvanceRequestAction, submitWfmAdvanceRequestAction } from "@/app/actions/fnb/schedule-actions";
import { WFM_ADVANCE_TYPES, WFM_LEAVE_SUBTYPES, WFM_UNAVAILABLE_SCOPES, wfmAdvanceLabel, wfmLeaveSubtypeLabel, type WfmScheduleWorkspace } from "@/types/fnb-wfm";
import { formatFnbDateTimeTH } from "@/lib/utils/fnb-format";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

export function AdvanceBoard({ payload, onChanged }: { payload: WfmScheduleWorkspace; onChanged?: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [advanceType, setAdvanceType] = useState<string>("PREFERRED_WEEKLY_OFF");
  const rostered = payload.employees.filter((item) => item.is_rostered);
  const mine = payload.actorEmployeeId;
  return (
    <div className="space-y-4">
      <form className="grid gap-3 rounded-2xl border bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
        event.preventDefault();
        const body = new FormData(event.currentTarget);
        const reason = String(body.get("reason") || "").trim();
        if (!reason) {
          toast.error("กรอกเหตุผลทุกครั้ง");
          return;
        }
        start(async () => {
          const saved = await submitWfmAdvanceRequestAction({
            brand: payload.brand,
            branchCode: String(body.get("branch_code") || payload.branchCode),
            employeeId: String(body.get("employee_id") || ""),
            advanceType,
            leaveSubtype: advanceType === "ADVANCE_LEAVE" ? String(body.get("leave_subtype") || "PERSONAL") : "NONE",
            startDate: String(body.get("start_date") || ""),
            endDate: String(body.get("end_date") || ""),
            unavailableScope: advanceType === "PT_UNAVAILABLE" ? String(body.get("unavailable_scope") || "ALL_DAY") : "ALL_DAY",
            reason,
          });
          if (!saved.ok) toast.error(saved.error);
          else {
            toast.success(saved.warning || "ส่งคำขอแล้ว");
            onChanged?.();
            router.refresh();
          }
        });
      }}>
        <h3 className="font-semibold md:col-span-2">🗓️ แจ้งลา & วันติดธุระล่วงหน้า (ก่อนจัดตาราง)</h3>
        <label className="text-sm">พนักงาน
          <select name="employee_id" className={field} defaultValue={mine || rostered[0]?.id || ""} required>
            {rostered.map((person) => <option key={person.id} value={person.id}>{person.nickname} · {person.full_name}</option>)}
          </select>
        </label>
        <label className="text-sm">สาขา
          <select name="branch_code" className={field} defaultValue={payload.branchCode}>
            {payload.branches.map((item) => <option key={item.code} value={item.code}>{item.code}</option>)}
          </select>
        </label>
        <label className="text-sm">ประเภท
          <select className={field} value={advanceType} onChange={(event) => setAdvanceType(event.target.value)}>
            {WFM_ADVANCE_TYPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
        </label>
        {advanceType === "ADVANCE_LEAVE" ? (
          <label className="text-sm">สิทธิ์ลา
            <select name="leave_subtype" className={field}>
              {WFM_LEAVE_SUBTYPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
        ) : null}
        {advanceType === "PT_UNAVAILABLE" ? (
          <label className="text-sm">ช่วงที่ติด
            <select name="unavailable_scope" className={field}>
              {WFM_UNAVAILABLE_SCOPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
        ) : null}
        <label className="text-sm">วันเริ่ม<input type="date" name="start_date" required className={field} /></label>
        <label className="text-sm">วันสิ้นสุด<input type="date" name="end_date" className={field} /></label>
        <label className="text-sm md:col-span-2">เหตุผล<textarea name="reason" required className={field} /></label>
        <button disabled={busy} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" type="submit">{busy ? "กำลังส่ง..." : "ส่งคำขอ"}</button>
      </form>
      <section className="overflow-x-auto rounded-2xl border bg-white">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500"><tr><th className="px-3 py-2">พนักงาน</th><th>ประเภท</th><th>ช่วง</th><th>เหตุผล</th><th>สถานะ</th><th></th></tr></thead>
          <tbody>
            {payload.advanceRequests.map((row) => {
              const person = payload.employees.find((item) => item.id === row.employee_id);
              const open = !["APPROVED", "ACKNOWLEDGED", "REJECTED", "CANCELLED"].includes(row.status.toUpperCase());
              return (
                <tr key={row.id} className="border-t align-top">
                  <td className="px-3 py-2">{person?.nickname || row.employee_id}<div className="text-xs text-slate-500">🕒 ส่งคำขอเมื่อ {formatFnbDateTimeTH(row.created_at)}</div></td>
                  <td className="px-2 py-2">{wfmAdvanceLabel(row.advance_type)} {wfmLeaveSubtypeLabel(row.leave_subtype)}</td>
                  <td className="px-2 py-2">{row.start_date} – {row.end_date}</td>
                  <td className="px-2 py-2">{row.reason}</td>
                  <td className="px-2 py-2">{row.status}{!open && row.reviewed_at ? <div className="text-xs">🕒 {formatFnbDateTimeTH(row.reviewed_at)}</div> : null}</td>
                  <td className="px-2 py-2">
                    {payload.canApprove && open ? (
                      <form className="flex flex-wrap gap-1" onSubmit={(event) => {
                        event.preventDefault();
                        const body = new FormData(event.currentTarget);
                        const decision = String(body.get("decision") || "APPROVED");
                        start(async () => {
                          const saved = await reviewWfmAdvanceRequestAction({
                            brand: payload.brand,
                            requestId: row.id,
                            decision: decision === "REJECTED" ? "REJECTED" : decision === "ACKNOWLEDGED" ? "ACKNOWLEDGED" : "APPROVED",
                            reviewNote: String(body.get("review_note") || ""),
                          });
                          if (!saved.ok) toast.error(saved.error);
                          else {
                            toast.success(saved.warning || "บันทึกผลแล้ว");
                            onChanged?.();
                            router.refresh();
                          }
                        });
                      }}>
                        <input name="review_note" required placeholder="เหตุผล" className="w-28 rounded border px-2 py-1 text-xs" />
                        <button name="decision" value="APPROVED" className="rounded bg-emerald-700 px-2 py-1 text-xs text-white" type="submit">อนุมัติ</button>
                        <button name="decision" value="ACKNOWLEDGED" className="rounded bg-sky-700 px-2 py-1 text-xs text-white" type="submit">รับทราบ</button>
                        <button name="decision" value="REJECTED" className="rounded bg-red-700 px-2 py-1 text-xs text-white" type="submit">ไม่อนุมัติ</button>
                      </form>
                    ) : <span className="text-xs text-slate-500">{row.review_note}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
