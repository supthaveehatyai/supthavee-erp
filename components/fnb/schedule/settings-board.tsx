"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { assignEmployeePastelAction, sendManagerDailyDigestTestAction, sendWfmPolicyTestLineAction, syncWfmLineTargetsAction, updateWfmBrandPolicyAction, updateWfmEmployeeSettingAction, upsertWfmShiftTemplateAction } from "@/app/actions/fnb/schedule-actions";
import { wfmEmploymentLabel, type WfmDayAvailability, type WfmLineGroup, type WfmScheduleWorkspace, type WfmShiftTemplate, type WfmWeeklyAvailability } from "@/types/fnb-wfm";

const WEEK_KEYS: { key: keyof WfmWeeklyAvailability; label: string }[] = [
  { key: "1", label: "จ" },
  { key: "2", label: "อ" },
  { key: "3", label: "พ" },
  { key: "4", label: "พฤ" },
  { key: "5", label: "ศ" },
  { key: "6", label: "ส" },
  { key: "0", label: "อา" },
];
const NEXT_MODE: Record<WfmDayAvailability, WfmDayAvailability> = { ALL: "OFF", OFF: "MORNING_ONLY", MORNING_ONLY: "AFTERNOON_ONLY", AFTERNOON_ONLY: "ALL" };
const MODE_MARK: Record<WfmDayAvailability, string> = { ALL: "🟢", OFF: "🔴", MORNING_ONLY: "☀️", AFTERNOON_ONLY: "🌤️" };
const MODE_TITLE: Record<WfmDayAvailability, string> = { ALL: "ว่างทั้งวัน", OFF: "หยุดประจำ/ไม่สะดวก", MORNING_ONLY: "เฉพาะกะเช้า", AFTERNOON_ONLY: "เฉพาะกะบ่าย" };
const MODE_CLASS: Record<WfmDayAvailability, string> = {
  ALL: "border-emerald-300 bg-emerald-50/60",
  OFF: "border-rose-300 bg-rose-50 text-rose-900 font-semibold",
  MORNING_ONLY: "border-sky-300 bg-sky-50 text-sky-900",
  AFTERNOON_ONLY: "border-amber-300 bg-amber-50 text-amber-900",
};

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

function targetOptionLabel(item: WfmLineGroup): string {
  const oa = item.source === "BRAND_OA" ? "OA ร้านน้ำ" : "OA ทรัพย์ทวี";
  if (item.target_type === "USER") return `👤 [1:1 ${oa}] ${item.group_name}`;
  return `👥 [กลุ่ม ${oa}] ${item.group_name}`;
}

function TargetOptions(props: { items: WfmLineGroup[] }) {
  const users = props.items.filter((item) => item.target_type === "USER");
  const groups = props.items.filter((item) => item.target_type !== "USER");
  return (
    <>
      <optgroup label="👤 แชทส่วนตัว 1:1 (ส่งตรงรายบุคคล — คนอื่นไม่เห็น · ประหยัดโควตา 1 ข้อความ)">
        {users.map((item) => <option key={`${item.source}-USER-${item.group_id}`} value={item.group_id}>{targetOptionLabel(item)}</option>)}
      </optgroup>
      <optgroup label="👥 กลุ่ม LINE (ส่งเข้าห้องแชทกลุ่ม)">
        {groups.map((item) => <option key={`${item.source}-GROUP-${item.group_id}`} value={item.group_id}>{targetOptionLabel(item)}</option>)}
      </optgroup>
    </>
  );
}

export function SettingsBoard({ payload }: { payload: WfmScheduleWorkspace }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [branch, setBranch] = useState(payload.branchCode);
  const [managerMode, setManagerMode] = useState(payload.policy?.manager_alert_channel_mode || "SUPTHAVEE_OA");
  const [targets, setTargets] = useState<WfmLineGroup[]>(payload.lineGroups);
  const savedManagerTarget = payload.policy?.manager_alert_target_id || "";
  const savedManagerInList = payload.lineGroups.some((item) => item.group_id === savedManagerTarget);
  const [selectedManagerGroup, setSelectedManagerGroup] = useState(savedManagerInList ? savedManagerTarget : "");
  const [manualManagerTarget, setManualManagerTarget] = useState(savedManagerInList ? "" : savedManagerTarget);
  const templates = payload.templates.filter((item) => item.branch_code === branch);
  useEffect(() => { setTargets(payload.lineGroups); }, [payload.lineGroups]);
  function syncTargets() {
    start(async () => {
      const saved = await syncWfmLineTargetsAction({ brand: payload.brand });
      if (saved.targets) setTargets(saved.targets);
      if (!saved.ok) toast.error(saved.error || "ซิงก์ไม่สำเร็จ");
      else {
        const typed = manualManagerTarget.trim();
        if (typed && saved.targets?.some((item) => item.group_id === typed)) {
          setSelectedManagerGroup(typed);
          setManualManagerTarget("");
        }
        toast.success(`ซิงก์แล้ว แชท 1:1 ${saved.syncedUsers ?? 0} คน · กลุ่ม ${saved.syncedGroups ?? 0} ห้อง`);
      }
    });
  }
  const managerPool = targets.filter((item) => (item.source || "SUPTHAVEE_OA") === managerMode);
  const currentTarget = managerPool.find((item) => item.group_id === payload.policy?.manager_alert_target_id) || targets.find((item) => item.group_id === payload.policy?.manager_alert_target_id);
  return (
    <div className="space-y-4">
      <section className="rounded-2xl border bg-white p-4">
        <h3 className="font-semibold">กลุ่ม LINE แจ้งคำขอสลับกะ</h3>
        <form className="mt-3 grid gap-3 md:grid-cols-2" onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          const groupId = String(body.get("line_group") || "");
          const group = targets.find((item) => item.group_id === groupId);
          start(async () => {
            const saved = await updateWfmBrandPolicyAction({
              brand: payload.brand,
              weeklyRestDays: Number(body.get("weekly_rest_days") || 1),
              minRestHoursWarning: Number(body.get("min_rest_hours_warning") || 9),
              promoAlertDaysBefore: Number(body.get("promo_alert_days_before") || 3),
              lineNotifyTargetId: groupId || null,
              lineNotifyTargetLabel: group?.group_name || null,
              lineNotifyChannelMode: String(body.get("line_channel_mode") || "") || group?.source || null,
              preMonthAlertDays: Number(body.get("pre_month_alert_days") || 7),
              maxConcurrentOff: Number(body.get("max_concurrent_off_per_branch") || 2),
              defaultShiftCoverPayMode: String(body.get("default_shift_cover_pay_mode") || "DEDUCT_PRO_RATA"),
            });
            if (!saved.ok) toast.error(saved.error);
            else {
              if (saved.warning) toast.message(saved.warning);
              else toast.success("บันทึกนโยบายกะแล้ว");
              router.refresh();
            }
          });
        }}>
          <label className="text-sm">วันหยุดประจำสัปดาห์ของพนักงานประจำ<input type="number" min={0} max={6} name="weekly_rest_days" defaultValue={payload.policy?.weekly_rest_days ?? 1} className={field} /></label>
          <label className="text-sm">เกณฑ์พักข้ามวัน (ชั่วโมง)<input type="number" step="0.5" name="min_rest_hours_warning" defaultValue={payload.policy?.min_rest_hours_warning ?? 9} className={field} /></label>
          <label className="text-sm">เตือนโปรโมชั่นล่วงหน้า (วัน)<input type="number" name="promo_alert_days_before" defaultValue={payload.policy?.promo_alert_days_before ?? 3} className={field} /></label>
          <label className="text-sm">เตือนตารางเดือนใหม่ล่วงหน้า (วัน)<input type="number" name="pre_month_alert_days" defaultValue={payload.policy?.pre_month_alert_days ?? 7} className={field} /></label>
          <label className="text-sm">เพดานคนขอหยุดพร้อมกันต่อสาขา<input type="number" name="max_concurrent_off_per_branch" defaultValue={payload.policy?.max_concurrent_off_per_branch ?? 2} className={field} /></label>
          <label className="text-sm">ค่าเริ่มต้นเมื่อประจำให้เพื่อนแทนกะ
            <select name="default_shift_cover_pay_mode" className={field} defaultValue={payload.policy?.default_shift_cover_pay_mode || "DEDUCT_PRO_RATA"}>
              <option value="DEDUCT_PRO_RATA">💸 หักตามสัดส่วนกะที่หยุด (นำงบไปจ่ายคนมาแทน)</option>
              <option value="USE_LEAVE_QUOTA">🎟️ ใช้สิทธิ์วันลา/วันหยุดสะสม (ไม่หักเงิน)</option>
              <option value="WAIVE_DEDUCTION">🛡️ ผู้บริหารอนุโลมพิเศษ (ไม่หักเงิน)</option>
            </select>
          </label>
          <label className="text-sm">OA ที่ใช้ส่งกลุ่มคำขอ
            <select name="line_channel_mode" className={field} defaultValue={payload.policy?.line_notify_channel_mode || ""}>
              <option value="">ค่าเดิมของระบบ</option>
              <option value="SUPTHAVEE_OA">🏢 LINE OA ทรัพย์ทวี (@hzr1801v)</option>
              <option value="BRAND_OA">🥤 LINE OA ประจำแบรนด์</option>
            </select>
          </label>
          <label className="text-sm">กลุ่ม LINE
            <select name="line_group" className={field} defaultValue={payload.policy?.line_notify_target_id ?? ""}>
              <option value="">ยังไม่ผูก</option>
              <TargetOptions items={targets} />
            </select>
          </label>
          <div className="flex gap-2 md:col-span-2">
            <button disabled={busy || !payload.canManage} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white" type="submit">บันทึก</button>
            <button type="button" className="rounded-xl border px-4 py-2 text-sm" disabled={busy || !payload.canManage} onClick={syncTargets}>[ 🔄 ซิงก์รายชื่อแชท 1:1 & กลุ่มล่าสุด ]</button>
            <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={() => start(async () => {
              const saved = await sendWfmPolicyTestLineAction(payload.brand);
              if (!saved.ok) toast.error(saved.error);
              else toast.success("ส่งข้อความทดสอบเข้ากลุ่มแล้ว");
            })}>ทดสอบ LINE</button>
          </div>
        </form>
      </section>
      <section className="rounded-2xl border bg-white p-4">
        <h3 className="font-semibold">🔔 แจ้งเตือน LINE OA กันลืมสำหรับผู้จัดตาราง (คนลาหยุด / สลับกะ / เช็กอินนอกตารางในวันนั้นๆ)</h3>
        <form className="mt-3 grid gap-3 md:grid-cols-2" onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          const manual = manualManagerTarget.trim();
          const groupId = selectedManagerGroup;
          const group = targets.find((item) => item.group_id === (manual || groupId));
          start(async () => {
            const saved = await updateWfmBrandPolicyAction({
              brand: payload.brand,
              weeklyRestDays: payload.policy?.weekly_rest_days ?? 1,
              minRestHoursWarning: payload.policy?.min_rest_hours_warning ?? 9,
              promoAlertDaysBefore: payload.policy?.promo_alert_days_before ?? 3,
              lineNotifyTargetId: payload.policy?.line_notify_target_id ?? null,
              lineNotifyTargetLabel: payload.policy?.line_notify_target_label ?? null,
              lineNotifyChannelMode: payload.policy?.line_notify_channel_mode || null,
              preMonthAlertDays: payload.policy?.pre_month_alert_days ?? 7,
              maxConcurrentOff: payload.policy?.max_concurrent_off_per_branch ?? 2,
              defaultShiftCoverPayMode: payload.policy?.default_shift_cover_pay_mode || "DEDUCT_PRO_RATA",
              managerAlertEnabled: body.get("manager_alert_enabled") === "on",
              managerAlertChannelMode: String(body.get("manager_channel") || "SUPTHAVEE_OA"),
              managerAlertTargetId: manual || groupId || null,
              managerAlertTargetLabel: group?.group_name || manual || null,
            });
            if (!saved.ok) toast.error(saved.error);
            else {
              if (saved.warning) toast.message(saved.warning);
              else toast.success("บันทึกแจ้งเตือนผู้จัดตารางแล้ว");
              router.refresh();
            }
          });
        }}>
          <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" name="manager_alert_enabled" value="on" defaultChecked={payload.policy?.manager_alert_enabled === true} /> เปิดแจ้งเตือนผู้จัดตาราง</label>
          <label className="text-sm">ช่องทาง LINE OA ผู้ส่ง
            <select name="manager_channel" className={field} value={managerMode} onChange={(event) => setManagerMode(event.target.value)}>
              <option value="SUPTHAVEE_OA">🏢 LINE OA ทรัพย์ทวี (@hzr1801v — ส่วนตัวผู้จัดการ พนักงานร้านน้ำไม่เห็นหลังบ้าน)</option>
              <option value="BRAND_OA">🥤 LINE OA ประจำแบรนด์ (Lucky Cup / ชาทรตะโหมด)</option>
            </select>
          </label>
          <label className="text-sm">ปลายทางแจ้งเตือน (เลือกแชทส่วนตัว 1:1 หรือกลุ่ม LINE)
            <select name="manager_group" className={field} value={selectedManagerGroup} onChange={(event) => { setSelectedManagerGroup(event.target.value); setManualManagerTarget(""); }}>
              <option value="">ยังไม่เลือก</option>
              <TargetOptions items={managerPool} />
            </select>
            {currentTarget ? <p className="mt-1 text-xs font-semibold text-emerald-800">✅ ปลายทางปัจจุบัน: {currentTarget.target_type === "USER" ? "👤" : "👥"} {currentTarget.group_name} ({currentTarget.target_type === "USER" ? "ส่งเดี่ยว 1:1" : "กลุ่ม LINE"})</p> : null}
          </label>
          <label className="text-sm md:col-span-2">Group ID (C...) หรือ User ID (U...) ส่งเดี่ยว 1:1
            <input name="manager_target_manual" className={field} placeholder="เว้นว่างถ้าเลือกจากรายการด้านบน" value={manualManagerTarget} onChange={(event) => setManualManagerTarget(event.target.value)} />
            <p className="mt-1 text-xs text-amber-800">ห้ามวางลิงก์จาก chat.line.biz — รหัสบนลิงก์เว็บเป็นรหัสห้องแชทภายใน ไม่ใช่ Messaging API ID</p>
          </label>
          <div className="flex flex-wrap gap-2 md:col-span-2">
            <button disabled={busy || !payload.canManage} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white" type="submit">บันทึกแจ้งเตือน</button>
            <button type="button" className="rounded-xl border px-4 py-2 text-sm" disabled={busy || !payload.canManage} onClick={syncTargets}>[ 🔄 ซิงก์รายชื่อแชท 1:1 & กลุ่มล่าสุด ]</button>
            <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={() => start(async () => {
              const saved = await sendManagerDailyDigestTestAction({ brand: payload.brand, mode: "PING" });
              if (!saved.ok) toast.error(saved.error);
              else toast.success(saved.warning || "ส่งข้อความทดสอบแล้ว");
            })}>[ 🧪 ทดสอบส่งข้อความ ]</button>
            <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={() => start(async () => {
              const saved = await sendManagerDailyDigestTestAction({ brand: payload.brand, mode: "TODAY_SUMMARY" });
              if (!saved.ok) toast.error(saved.error);
              else toast.success(saved.warning || "ส่งสรุปวันนี้เข้า LINE แล้ว");
            })}>[ 📋 ส่งสรุปคนลา/สลับกะของวันนี้เข้า LINE ทันที ]</button>
          </div>
        </form>
      </section>
      <section className="rounded-2xl border bg-white p-4">
        <div className="flex flex-wrap gap-2">
          {payload.branches.map((item) => <button key={item.code} type="button" className={`rounded-full px-3 py-1 text-sm ${item.code === branch ? "bg-[var(--fnb-brand)] text-white" : "bg-slate-100"}`} onClick={() => setBranch(item.code)}>{item.code}</button>)}
        </div>
        <div className="mt-3 space-y-3">
          {templates.map((item) => <TemplateRow key={item.id} item={item} brand={payload.brand} disabled={!payload.canManage || busy} onSaved={() => router.refresh()} />)}
        </div>
      </section>
      <section className="rounded-2xl border bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">สิทธิ์จากทะเบียนพนักงาน</h3>
          <Link href={`/fnb/people?brand=${payload.brand}`} className="rounded-full bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">ไปเพิ่มพนักงานที่ /fnb/people</Link>
        </div>
        <p className="mt-1 text-xs text-slate-500">คลิกปุ่มวัน (จ–อา) เพื่อสลับสถานะ: 🟢 ว่างทั้งวัน → 🔴 หยุดประจำ/ไม่สะดวก → ☀️ เฉพาะกะเช้า → 🌤️ เฉพาะกะบ่าย (แก้ไขแล้วกดปุ่มบันทึกท้ายแถว)</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs text-slate-500"><tr><th className="px-2 py-2">พนักงาน</th><th>ลงกะหน้าร้าน</th><th>จัดตาราง</th><th>อนุมัติคำขอ</th><th>สีป้าย</th><th></th></tr></thead>
            <tbody>
              {payload.employees.map((person) => (
                <EmployeeSettingRow key={`${person.id}-${person.is_rostered}-${person.can_manage_schedule}-${person.can_approve_requests}-${person.pastel_code}-${person.availability_note}-${person.double_shift_hourly_rate ?? ""}-${WEEK_KEYS.map((day) => person.weekly_availability[day.key]).join("")}`} person={person} payload={payload} onSaved={() => router.refresh()} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function TemplateRow({ item, brand, disabled, onSaved }: { item: WfmShiftTemplate; brand: string; disabled: boolean; onSaved: () => void }) {
  return (
    <form className="grid gap-2 rounded-xl bg-slate-50 p-3 md:grid-cols-6" onSubmit={(event) => {
      event.preventDefault();
      const body = new FormData(event.currentTarget);
      void upsertWfmShiftTemplateAction({
        brand,
        id: item.id,
        branchCode: item.branch_code,
        shiftCode: item.shift_code,
        shiftNameTh: String(body.get("shift_name_th") || item.shift_name_th),
        startTime: String(body.get("start_time") || item.start_time),
        endTime: String(body.get("end_time") || item.end_time),
        breakMinutes: Number(body.get("break_minutes") || 0),
        normalSlotCount: Number(body.get("normal_slot_count") || 0),
        maxPromoSlotCount: Number(body.get("max_promo_slot_count") || 0),
        isSpecialOnly: body.get("is_special_only") === "true",
        isActive: body.get("is_active") === "true",
      }).then((saved) => {
        if (!saved.ok) toast.error(saved.error);
        else {
          toast.success("บันทึกเวลากะแล้ว");
          onSaved();
        }
      });
    }}>
      <input name="shift_name_th" defaultValue={item.shift_name_th} className="rounded border px-2 py-1 text-sm" />
      <input name="start_time" type="time" defaultValue={item.start_time.slice(0, 5)} className="rounded border px-2 py-1 text-sm" />
      <input name="end_time" type="time" defaultValue={item.end_time.slice(0, 5)} className="rounded border px-2 py-1 text-sm" />
      <input name="break_minutes" type="number" defaultValue={item.break_minutes} className="rounded border px-2 py-1 text-sm" />
      <input name="normal_slot_count" type="number" defaultValue={item.normal_slot_count} className="rounded border px-2 py-1 text-sm" />
      <input name="max_promo_slot_count" type="number" defaultValue={item.max_promo_slot_count} className="rounded border px-2 py-1 text-sm" />
      <label className="text-xs"><input type="checkbox" name="is_special_only" value="true" defaultChecked={item.is_special_only} /> เฉพาะวันเสริม</label>
      <label className="text-xs"><input type="checkbox" name="is_active" value="true" defaultChecked={item.is_active} /> ใช้งาน</label>
      <button disabled={disabled} className="rounded bg-slate-900 px-3 py-1 text-xs text-white" type="submit">บันทึกกะ</button>
    </form>
  );
}

function EmployeeSettingRow({ person, payload, onSaved }: { person: WfmScheduleWorkspace["employees"][number]; payload: WfmScheduleWorkspace; onSaved: () => void }) {
  const [week, setWeek] = useState<WfmWeeklyAvailability>(person.weekly_availability);
  const [note, setNote] = useState(person.availability_note || "");
  const [rate, setRate] = useState(person.double_shift_hourly_rate && person.double_shift_hourly_rate > 0 ? String(person.double_shift_hourly_rate) : "");
  const showRate = payload.isSuperAdmin && person.employment_type === "FULL_TIME_MONTHLY";
  return (
    <tr className="border-t">
      <td className="px-2 py-2">
        {person.nickname} · {person.full_name}
        <div className="text-xs text-slate-500">{person.username} · {wfmEmploymentLabel(person.employment_type)}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {WEEK_KEYS.map((day) => {
            const mode = week[day.key];
            return <button key={day.key} type="button" title={`${day.label}: ${MODE_TITLE[mode]}`} className={`rounded border px-1 py-0.5 text-[10px] leading-none ${MODE_CLASS[mode]}`} onClick={() => setWeek((current) => ({ ...current, [day.key]: NEXT_MODE[current[day.key]] }))}>{MODE_MARK[mode]} {day.label}</button>;
          })}
        </div>
        <input className="mt-1 w-full rounded border px-1 py-1 text-xs" placeholder="หมายเหตุวันหยุด/ตารางเรียน" value={note} onChange={(event) => setNote(event.target.value)} />
        {showRate ? <label className="mt-1 block text-[10px] text-slate-500">เรทควบกะ (บ./ชม.)<input className="mt-0.5 w-full rounded border px-1 py-1 text-xs" inputMode="decimal" placeholder="0 = เงินเดือน÷30÷8" value={rate} onChange={(event) => setRate(event.target.value)} /></label> : null}
      </td>
      <SettingCells personId={person.id} nickname={person.nickname} brand={payload.brand} rostered={person.is_rostered} manage={person.can_manage_schedule} approve={person.can_approve_requests} color={person.badge_color_hex || "#DC2626"} pastelCode={person.pastel_code} palette={payload.palette} taken={new Set(payload.employees.filter((item) => item.id !== person.id && item.holds_active_color && item.pastel_code).map((item) => item.pastel_code || ""))} disabled={!payload.canManage} initialWeek={person.weekly_availability} weeklyAvailability={week} initialNote={person.availability_note || ""} availabilityNote={note} showRate={showRate} initialRate={person.double_shift_hourly_rate} rateText={rate} doubleShiftHourlyRate={showRate ? Number(rate) || 0 : undefined} onSaved={onSaved} />
    </tr>
  );
}

function SettingCells({ personId, nickname, brand, rostered, manage, approve, color, pastelCode, palette, taken, disabled, initialWeek, weeklyAvailability, initialNote, availabilityNote, showRate, initialRate, rateText, doubleShiftHourlyRate, onSaved }: {
  personId: string;
  nickname: string;
  brand: string;
  rostered: boolean;
  manage: boolean;
  approve: boolean;
  color: string;
  pastelCode: string | null;
  palette: WfmScheduleWorkspace["palette"];
  taken: Set<string>;
  disabled: boolean;
  initialWeek: WfmWeeklyAvailability;
  weeklyAvailability: WfmWeeklyAvailability;
  initialNote: string;
  availabilityNote: string;
  showRate: boolean;
  initialRate: number | null;
  rateText: string;
  doubleShiftHourlyRate?: number;
  onSaved: () => void;
}) {
  const [isRostered, setRostered] = useState(rostered);
  const [canManage, setManage] = useState(manage);
  const [canApprove, setApprove] = useState(approve);
  const [badge, setBadge] = useState(color);
  const [saving, setSaving] = useState(false);
  const rateValue = Number(rateText) || 0;
  const storedRate = initialRate && initialRate > 0 ? initialRate : 0;
  const isDirty = WEEK_KEYS.some((day) => weeklyAvailability[day.key] !== initialWeek[day.key])
    || availabilityNote !== initialNote
    || (showRate && rateValue !== storedRate)
    || isRostered !== rostered
    || canManage !== manage
    || canApprove !== approve
    || badge !== color;
  return (
    <>
      <td><input type="checkbox" checked={isRostered} onChange={(event) => setRostered(event.target.checked)} /></td>
      <td><input type="checkbox" checked={canManage} onChange={(event) => setManage(event.target.checked)} /></td>
      <td><input type="checkbox" checked={canApprove} onChange={(event) => setApprove(event.target.checked)} /></td>
      <td>
        <div className="flex max-w-56 flex-wrap gap-1">
          {palette.map((swatch) => {
            const locked = taken.has(swatch.pastel_code);
            return <button key={swatch.pastel_code} type="button" title={locked ? `${swatch.pastel_name_th} ถูกใช้แล้ว` : swatch.pastel_name_th} disabled={disabled || locked} className={`h-5 w-5 rounded-full border ${pastelCode === swatch.pastel_code ? "ring-2 ring-slate-900" : ""} disabled:opacity-30`} style={{ background: swatch.bg_hex, borderColor: swatch.border_hex }} onClick={() => {
              void assignEmployeePastelAction({ brand, employeeId: personId, pastelCode: swatch.pastel_code }).then((saved) => {
                if (!saved.ok) toast.error(saved.error);
                else {
                  toast.success("เปลี่ยนสีพาสเทลแล้ว");
                  onSaved();
                }
              });
            }} />;
          })}
        </div>
        <input type="color" value={badge} onChange={(event) => setBadge(event.target.value)} />
      </td>
      <td><button type="button" disabled={disabled || saving} className={isDirty ? "rounded-lg bg-[var(--fnb-brand)] px-2.5 py-1 text-xs font-semibold text-white" : "text-xs text-[var(--fnb-brand)]"} onClick={() => {
        setSaving(true);
        void updateWfmEmployeeSettingAction({ brand, employeeId: personId, isRostered, canManageSchedule: canManage, canApproveRequests: canApprove, badgeColorHex: badge, weeklyAvailability, availabilityNote, doubleShiftHourlyRate }).then((saved) => {
          if (!saved.ok) toast.error(saved.error);
          else {
            if (saved.warning) toast.message(saved.warning);
            else toast.success("บันทึกวันหยุดและสิทธิ์ของ " + nickname + " แล้ว");
            onSaved();
          }
        }).finally(() => setSaving(false));
      }}>{isDirty ? "💾 บันทึก*" : "บันทึก"}</button></td>
    </>
  );
}
