"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { reviewWfmShiftRequestAction, submitWfmShiftRequestAction } from "@/app/actions/fnb/schedule-actions";
import { addDays } from "@/lib/fnb/wfm-calculator";
import { WFM_REQUEST_TYPES, wfmEmploymentLabel, wfmRequestLabel, type WfmRosterAssignment, type WfmScheduleWorkspace, type WfmShiftRequest } from "@/types/fnb-wfm";
import { formatFnbDateTimeTH } from "@/lib/utils/fnb-format";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

function dayLabel(iso: string): string {
  const [, month, day] = iso.split("-");
  return `${day}/${month}`;
}

function periodName(start: string, code: string): string {
  const hour = Number(start.slice(0, 2));
  if (code.toUpperCase().includes("AFTER") || code.toUpperCase().includes("MID") || hour >= 11) return "กะบ่าย";
  return "กะเช้า";
}

function returnSlots(payload: WfmScheduleWorkspace, row: WfmShiftRequest): WfmRosterAssignment[] {
  return payload.assignments
    .filter((item) => {
      if (item.work_date < row.target_date) return false;
      if (row.source_assignment_id && item.id === row.source_assignment_id) return false;
      if (item.branch_code !== row.branch_code) return false;
      if (!row.swap_with_employee_id) return true;
      return item.planned_employee_id === row.swap_with_employee_id || item.actual_employee_id === row.swap_with_employee_id;
    })
    .sort((left, right) => left.work_date.localeCompare(right.work_date) || left.start_time.localeCompare(right.start_time) || left.slot_no - right.slot_no)
    .slice(0, 80);
}

function ApprovalForm(props: {
  payload: WfmScheduleWorkspace;
  row: WfmShiftRequest;
  adjustable: boolean;
  approveLabel: string;
  busy: boolean;
  onSubmit: (input: { brand: string; requestId: string; decision: "APPROVED" | "REJECTED"; reviewNote: string; coverPayMode?: string; overrideRequestType?: string; overrideSwapTargetId?: string | null; allowDoubleShift?: boolean }) => void;
}) {
  const targets = returnSlots(props.payload, props.row);
  const sameDay = targets.find((item) => item.work_date === props.row.target_date) ?? null;
  const partner = props.payload.employees.find((item) => item.id === props.row.swap_with_employee_id);
  const owner = props.payload.employees.find((item) => item.id === props.row.requester_employee_id);
  const source = props.payload.assignments.find((item) => item.id === props.row.source_assignment_id);
  const [kind, setKind] = useState(sameDay ? "SHIFT_SWAP" : props.row.request_type);
  const [targetId, setTargetId] = useState(sameDay?.id || props.row.swap_target_assignment_id || "");
  const [doubleShift, setDoubleShift] = useState(false);
  const sentKind = doubleShift ? "SHIFT_COVER" : kind;
  const sourcePeriod = periodName(source?.start_time || "06:00", props.row.source_shift_code || source?.shift_code || "");
  const returnPeriod = sameDay ? periodName(sameDay.start_time, sameDay.shift_code) : "กะบ่าย";
  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      const body = new FormData(event.currentTarget);
      props.onSubmit({
        brand: props.payload.brand,
        requestId: props.row.id,
        decision: String(body.get("decision")) === "REJECTED" ? "REJECTED" : "APPROVED",
        reviewNote: String(body.get("review_note") || ""),
        coverPayMode: String(body.get("cover_pay_mode") || ""),
        overrideRequestType: props.adjustable ? sentKind : undefined,
        overrideSwapTargetId: props.adjustable && !doubleShift ? (targetId || null) : null,
        allowDoubleShift: doubleShift,
      });
    }}>
      {sameDay && partner ? (
        <p className="rounded-md bg-sky-100 px-2 py-1 text-xs font-semibold text-sky-950">💡 ตรวจพบว่า {partner.nickname} มี{returnPeriod} ({sameDay.start_time.slice(0, 5)}–{sameDay.end_time.slice(0, 5)}) ในวันเดียวกัน ({dayLabel(props.row.target_date)}) — ระบบตั้งค่าสลับที่นั่ง ({partner.nickname} ขึ้น{sourcePeriod} ⇄ {owner?.nickname || "เจ้าของกะ"} ลง{returnPeriod}) ให้พร้อมกดอนุมัติทันที</p>
      ) : null}
      {props.adjustable ? (
        <select className="w-full rounded border px-2 py-1 text-xs" value={sentKind} onChange={(event) => { setDoubleShift(false); setKind(event.target.value); }}>
          <option value="SHIFT_SWAP">แลกกะกัน 2 ทาง (SHIFT_SWAP)</option>
          <option value="DAY_OFF_SWAP">สลับวันหยุด</option>
          <option value="SHIFT_COVER">แทนกะ</option>
        </select>
      ) : null}
      {props.adjustable && !doubleShift ? (
        <select className="w-full rounded border px-2 py-1 text-xs" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
          <option value="">ช่องกะวันที่สลับคืน</option>
          {targets.map((item) => <option key={item.id} value={item.id}>{dayLabel(item.work_date)} {item.shift_code}-{item.slot_no} {item.start_time.slice(0, 5)}-{item.end_time.slice(0, 5)} {props.payload.employees.find((person) => person.id === (item.actual_employee_id || item.planned_employee_id))?.nickname || "ว่าง"}</option>)}
        </select>
      ) : null}
      {sameDay && partner ? (
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={doubleShift} onChange={(event) => setDoubleShift(event.target.checked)} />⚡ กรณีพิเศษ: ยืนยันให้ {partner.nickname} อยู่ควบ 2 กะทั้งวัน (เช้า + บ่าย) แทนเพื่อนที่ลาหยุด</label>
      ) : null}
      {props.row.request_type === "SHIFT_COVER" || props.row.origin_source === "CHECKIN_DEVIATION" || doubleShift ? <select name="cover_pay_mode" className="w-full rounded border px-2 py-1 text-xs" defaultValue={props.row.cover_deduction_mode || props.row.cover_pay_mode || props.payload.policy?.default_shift_cover_pay_mode || "DEDUCT_PRO_RATA"}><option value="DEDUCT_PRO_RATA">💸 หักตามสัดส่วนกะที่หยุด (นำงบไปจ่ายคนมาแทน)</option><option value="USE_LEAVE_QUOTA">🎟️ ใช้สิทธิ์วันลา/วันหยุดสะสม (ไม่หักเงิน)</option><option value="WAIVE_DEDUCTION">🛡️ ผู้บริหารอนุโลมพิเศษ (ไม่หักเงิน)</option></select> : null}
      <textarea name="review_note" required placeholder="หมายเหตุ" className="w-full rounded border px-2 py-1 text-xs" rows={2} defaultValue={sameDay ? "สลับที่นั่งในวันเดียวกัน" : ""} />
      <div className="flex gap-2">
        <button name="decision" value="APPROVED" className="rounded bg-emerald-700 px-2 py-1 text-xs font-semibold text-white" type="submit" disabled={props.busy}>{props.approveLabel}</button>
        <button name="decision" value="REJECTED" className="rounded bg-red-700 px-2 py-1 text-xs font-semibold text-white" type="submit" disabled={props.busy}>ไม่อนุมัติ</button>
      </div>
    </form>
  );
}

export function RequestBoard({ payload, onChanged }: { payload: WfmScheduleWorkspace; onChanged?: () => void }) {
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
            onChanged?.();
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
              const checkIn = row.actual_check_in_at ? new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(row.actual_check_in_at)) : "";
              const approveLabel = row.request_type === "EXTRA_SHIFT_ADD" && !payload.isSuperAdmin
                ? "📨 ตรวจทานผ่าน — ส่งต่อพี่มะเส็งอนุมัติ"
                : row.request_type === "EXTRA_SHIFT_ADD" && payload.isSuperAdmin && execQueue
                  ? "✅ อนุมัติขั้นสุดท้าย (เสริมกะพิเศษ)"
                  : "อนุมัติ";
              return (
                <tr key={row.id} className={`border-t align-top ${execQueue ? "bg-amber-50" : ""}`}>
                  <td className="px-3 py-2">{row.request_no}<div className="text-xs text-slate-500">{row.branch_code}</div></td>
                  <td className="px-3 py-2">{requester ? `${requester.nickname} · ${requester.full_name}` : row.requester_employee_id}{partner ? <div className="text-xs">กับ {partner.nickname}</div> : null}<div className="text-xs text-slate-500">🕒 ส่งคำขอเมื่อ {formatFnbDateTimeTH(row.created_at)}</div><div className="text-xs text-slate-500">{row.reason}</div>
                    {row.origin_source === "CHECKIN_DEVIATION" ? <div className="mt-1 text-xs font-semibold text-amber-900">🌅 เช็กอินหน้าร้านจริงเวลา {checkIn || "-"} น.<div>แผนเดิม: {requester?.nickname || "-"} ➡️ เข้าทำจริง: {partner?.nickname || requester?.nickname || "-"}</div></div> : null}
                  </td>
                  <td className="px-3 py-2">{wfmRequestLabel(row.request_type)}</td>
                  <td className="px-3 py-2">{row.target_date}{row.target_end_date ? ` – ${row.target_end_date}` : ""} {row.source_shift_code || ""}</td>
                  <td className="px-3 py-2">{row.status}{!pending && row.reviewed_at ? <div className="text-xs">🕒 {formatFnbDateTimeTH(row.reviewed_at)}</div> : null}{row.review_note ? <div className="text-xs">{row.review_note}</div> : null}</td>
                  <td className="px-3 py-2">
                    {payload.canApprove && pending && (!execQueue || payload.isSuperAdmin) ? (
                      <ApprovalForm payload={payload} row={row} adjustable={adjustable} approveLabel={approveLabel} busy={busy} onSubmit={(input) => start(async () => {
                        const saved = await reviewWfmShiftRequestAction(input);
                        if (!saved.ok) toast.error(saved.error);
                        else {
                          toast.success(saved.warning || "บันทึกผลและแจ้ง LINE แล้ว");
                          onChanged?.();
                          router.refresh();
                        }
                      })} />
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
