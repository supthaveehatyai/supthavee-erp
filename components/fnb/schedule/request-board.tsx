"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { reviewWfmShiftRequestAction, submitWfmShiftRequestAction } from "@/app/actions/fnb/schedule-actions";
import { addDays } from "@/lib/fnb/wfm-calculator";
import { WFM_REQUEST_TYPES, wfmEmploymentLabel, wfmRequestLabel, type WfmScheduleWorkspace } from "@/types/fnb-wfm";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

export function RequestBoard({ payload }: { payload: WfmScheduleWorkspace }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [requestType, setRequestType] = useState<string>(WFM_REQUEST_TYPES[0].code);
  const people = payload.employees.filter((item) => item.is_rostered);
  const requesterDefault = payload.actorEmployeeId && people.some((item) => item.id === payload.actorEmployeeId) ? payload.actorEmployeeId : people[0]?.id ?? "";
  const [requesterId, setRequesterId] = useState(requesterDefault);
  const spec = WFM_REQUEST_TYPES.find((item) => item.code === requestType) ?? WFM_REQUEST_TYPES[0];
  const templates = payload.templates.filter((item) => item.branch_code === payload.branchCode);

  return (
    <div className="space-y-4">
      <form className="grid gap-3 rounded-2xl border bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
        event.preventDefault();
        const body = new FormData(event.currentTarget);
        const startDate = String(body.get("target_date") || "");
        const endDate = String(body.get("target_end_date") || "") || startDate;
        let leaveDays = 0;
        if (spec.isLeave && startDate && endDate) {
          let cursor = startDate;
          while (cursor <= endDate && leaveDays < 62) {
            leaveDays += 1;
            cursor = addDays(cursor, 1);
          }
        }
        start(async () => {
          const saved = await submitWfmShiftRequestAction({
            brand: payload.brand,
            branchCode: String(body.get("branch_code") || payload.branchCode),
            requestType,
            requesterEmployeeId: String(body.get("requester_employee_id") || requesterId),
            targetDate: startDate,
            targetEndDate: spec.isLeave ? endDate : null,
            sourceShiftCode: String(body.get("source_shift_code") || "") || null,
            swapWithEmployeeId: spec.needsPartner ? String(body.get("swap_with_employee_id") || "") : null,
            leaveDaysCount: leaveDays,
            reason: String(body.get("reason") || ""),
          });
          if (!saved.ok) toast.error(saved.error);
          else {
            toast.success(saved.warning ? `ส่ง ${saved.requestNo} แล้ว — ${saved.warning}` : `ส่งคำขอ ${saved.requestNo} แล้ว`);
            router.refresh();
          }
        });
      }}>
        <label className="text-sm md:col-span-2">ประเภทคำขอ
          <select className={field} value={requestType} onChange={(event) => setRequestType(event.target.value)}>
            {WFM_REQUEST_TYPES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
        </label>
        <label className="text-sm">สาขา
          <select name="branch_code" className={field} defaultValue={payload.branchCode}>
            {payload.branches.map((item) => <option key={item.code} value={item.code}>{item.code} {item.name}</option>)}
          </select>
        </label>
        <label className="text-sm">ผู้ขอ
          <select name="requester_employee_id" className={field} value={requesterId} disabled={!payload.canManage} onChange={(event) => setRequesterId(event.target.value)}>
            {people.map((item) => <option key={item.id} value={item.id}>{item.nickname} · {wfmEmploymentLabel(item.employment_type)}</option>)}
          </select>
        </label>
        {!payload.canManage ? <input type="hidden" name="requester_employee_id" value={requesterId} /> : null}
        <label className="text-sm">วันที่เริ่ม<input name="target_date" type="date" required className={field} /></label>
        {spec.isLeave ? <label className="text-sm">วันที่สิ้นสุด<input name="target_end_date" type="date" className={field} /></label> : null}
        <label className="text-sm">กะ
          <select name="source_shift_code" className={field} defaultValue={templates[0]?.shift_code ?? ""}>
            <option value="">ไม่ระบุกะ</option>
            {templates.map((item) => <option key={item.id} value={item.shift_code}>{item.shift_name_th} {item.start_time.slice(0, 5)}-{item.end_time.slice(0, 5)}</option>)}
          </select>
        </label>
        {spec.needsPartner ? (
          <label className="text-sm">พนักงานที่สลับหรืออยู่แทน
            <select name="swap_with_employee_id" required className={field} defaultValue="">
              <option value="" disabled>เลือกจากทะเบียนพนักงาน</option>
              {people.filter((item) => item.id !== requesterId).map((item) => <option key={item.id} value={item.id}>{item.nickname} · {wfmEmploymentLabel(item.employment_type)}</option>)}
            </select>
          </label>
        ) : null}
        <label className="text-sm md:col-span-2">เหตุผล<textarea name="reason" required className={field} rows={2} /></label>
        <button disabled={busy} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" type="submit">ส่งคำขอเข้ากลุ่ม LINE</button>
      </form>
      <div className="overflow-x-auto rounded-2xl border bg-white">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-slate-50 text-xs"><tr><th className="px-3 py-2">เลขที่</th><th className="px-3 py-2">ผู้ขอ</th><th className="px-3 py-2">ประเภท</th><th className="px-3 py-2">วันที่</th><th className="px-3 py-2">สถานะ</th><th className="px-3 py-2">อนุมัติ</th></tr></thead>
          <tbody>
            {payload.requests.map((row) => {
              const requester = payload.employees.find((item) => item.id === row.requester_employee_id);
              const partner = payload.employees.find((item) => item.id === row.swap_with_employee_id);
              const status = row.status.toUpperCase();
              const execQueue = status === "PENDING_EXEC_APPROVAL" || status === "PENDING_EXECUTIVE";
              const pending = !["APPROVED", "REJECTED", "CANCELLED"].includes(status);
              const adjustable = ["SHIFT_SWAP", "DAY_OFF_SWAP", "SHIFT_COVER"].includes(row.request_type) || row.origin_source === "CHECKIN_DEVIATION";
              const targets = payload.assignments.filter((item) => item.branch_code === row.branch_code && item.work_date >= row.target_date).slice(0, 40);
              const checkIn = row.actual_check_in_at ? new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(row.actual_check_in_at)) : "";
              const approveLabel = row.request_type === "EXTRA_SHIFT_ADD" && !payload.isSuperAdmin
                ? "📨 ตรวจทานผ่าน — ส่งต่อพี่มะเส็งอนุมัติ"
                : row.request_type === "EXTRA_SHIFT_ADD" && payload.isSuperAdmin && execQueue
                  ? "✅ อนุมัติขั้นสุดท้าย (เสริมกะพิเศษ)"
                  : "อนุมัติ";
              return (
                <tr key={row.id} className={`border-t align-top ${execQueue ? "bg-amber-50" : ""}`}>
                  <td className="px-3 py-2">{row.request_no}<div className="text-xs text-slate-500">{row.branch_code}</div></td>
                  <td className="px-3 py-2">{requester ? `${requester.nickname} · ${requester.full_name}` : row.requester_employee_id}{partner ? <div className="text-xs">กับ {partner.nickname}</div> : null}<div className="text-xs text-slate-500">{row.reason}</div>
                    {row.origin_source === "CHECKIN_DEVIATION" ? <div className="mt-1 text-xs font-semibold text-amber-900">🌅 เช็กอินหน้าร้านจริงเวลา {checkIn || "-"} น.<div>แผนเดิม: {requester?.nickname || "-"} ➡️ เข้าทำจริง: {partner?.nickname || requester?.nickname || "-"}</div></div> : null}
                  </td>
                  <td className="px-3 py-2">{wfmRequestLabel(row.request_type)}</td>
                  <td className="px-3 py-2">{row.target_date}{row.target_end_date ? ` – ${row.target_end_date}` : ""} {row.source_shift_code || ""}</td>
                  <td className="px-3 py-2">{row.status}{row.review_note ? <div className="text-xs">{row.review_note}</div> : null}</td>
                  <td className="px-3 py-2">
                    {payload.canApprove && pending && (!execQueue || payload.isSuperAdmin) ? (
                      <form className="space-y-2" onSubmit={(event) => {
                        event.preventDefault();
                        const body = new FormData(event.currentTarget);
                        const decision = String(body.get("decision")) === "REJECTED" ? "REJECTED" : "APPROVED";
                        start(async () => {
                          const saved = await reviewWfmShiftRequestAction({
                            brand: payload.brand,
                            requestId: row.id,
                            decision,
                            reviewNote: String(body.get("review_note") || ""),
                            coverPayMode: String(body.get("cover_pay_mode") || ""),
                            overrideRequestType: String(body.get("override_request_type") || "") || undefined,
                            overrideSwapTargetId: String(body.get("swap_target_assignment_id") || "") || null,
                          });
                          if (!saved.ok) toast.error(saved.error);
                          else {
                            toast.success(saved.warning || "บันทึกผลและแจ้ง LINE แล้ว");
                            router.refresh();
                          }
                        });
                      }}>
                        {adjustable ? <select name="override_request_type" className="w-full rounded border px-2 py-1 text-xs" defaultValue={row.request_type}><option value="SHIFT_SWAP">สลับกะ</option><option value="DAY_OFF_SWAP">สลับวันหยุด</option><option value="SHIFT_COVER">แทนกะ</option></select> : null}
                        {adjustable ? <select name="swap_target_assignment_id" className="w-full rounded border px-2 py-1 text-xs" defaultValue={row.swap_target_assignment_id || ""}><option value="">ช่องกะวันที่สลับคืน</option>{targets.map((item) => <option key={item.id} value={item.id}>{item.work_date} {item.shift_code}-{item.slot_no} {payload.employees.find((person) => person.id === (item.actual_employee_id || item.planned_employee_id))?.nickname || "ว่าง"}</option>)}</select> : null}
                        {row.request_type === "SHIFT_COVER" || row.origin_source === "CHECKIN_DEVIATION" ? <select name="cover_pay_mode" className="w-full rounded border px-2 py-1 text-xs" defaultValue={row.cover_deduction_mode || row.cover_pay_mode || payload.policy?.default_shift_cover_pay_mode || "DEDUCT_PRO_RATA"}><option value="DEDUCT_PRO_RATA">💸 หักตามสัดส่วนกะที่หยุด (นำงบไปจ่ายคนมาแทน)</option><option value="USE_LEAVE_QUOTA">🎟️ ใช้สิทธิ์วันลา/วันหยุดสะสม (ไม่หักเงิน)</option><option value="WAIVE_DEDUCTION">🛡️ ผู้บริหารอนุโลมพิเศษ (ไม่หักเงิน)</option></select> : null}
                        <textarea name="review_note" required placeholder="หมายเหตุ" className="w-full rounded border px-2 py-1 text-xs" rows={2} />
                        <div className="flex gap-2">
                          <button name="decision" value="APPROVED" className="rounded bg-emerald-700 px-2 py-1 text-xs font-semibold text-white" type="submit">{approveLabel}</button>
                          <button name="decision" value="REJECTED" className="rounded bg-red-700 px-2 py-1 text-xs font-semibold text-white" type="submit">ไม่อนุมัติ</button>
                        </div>
                      </form>
                    ) : <span className="text-xs text-slate-500">{execQueue && !payload.isSuperAdmin ? "รอพี่มะเส็งอนุมัติขั้นสุดท้าย" : row.reviewed_by_name || "—"}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
