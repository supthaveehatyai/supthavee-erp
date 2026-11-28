"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { deleteWfmHolidayAction, upsertWfmHolidayAction } from "@/app/actions/fnb/schedule-actions";
import type { WfmScheduleWorkspace } from "@/types/fnb-wfm";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

export function HolidayBoard({ payload }: { payload: WfmScheduleWorkspace }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <div className="space-y-4">
      <form className="grid gap-3 rounded-2xl border bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
        event.preventDefault();
        const body = new FormData(event.currentTarget);
        const policy = String(body.get("compensation_policy")) === "COMP_OFF" ? "COMP_OFF" : "MULTIPLIER";
        start(async () => {
          const saved = await upsertWfmHolidayAction({
            brand: payload.brand,
            holidayDate: String(body.get("holiday_date") || ""),
            holidayNameTh: String(body.get("holiday_name_th") || ""),
            compensationPolicy: policy,
            ftExtraPayMultiplier: Number(body.get("ft_extra_pay_multiplier") || 1),
            ptPayMultiplier: Number(body.get("pt_pay_multiplier") || 1),
            ptFlatBonusThb: Number(body.get("pt_flat_bonus_thb") || 0),
            notes: String(body.get("notes") || ""),
            isActive: true,
          });
          if (!saved.ok) toast.error(saved.error);
          else {
            toast.success("บันทึกวันนักขัตฤกษ์แล้ว");
            router.refresh();
          }
        });
      }}>
        <label className="text-sm">วันที่<input type="date" name="holiday_date" required className={field} /></label>
        <label className="text-sm">ชื่อวันหยุด<input name="holiday_name_th" required className={field} /></label>
        <label className="text-sm">วิธีตอบแทน
          <select name="compensation_policy" className={field} defaultValue="MULTIPLIER">
            <option value="MULTIPLIER">ตัวคูณค่าแรง</option>
            <option value="COMP_OFF">สะสมวันหยุดชดเชย</option>
          </select>
        </label>
        <label className="text-sm">ตัวคูณพนักงานประจำ<input type="number" step="0.1" name="ft_extra_pay_multiplier" defaultValue={1} className={field} /></label>
        <label className="text-sm">ตัวคูณพาร์ทไทม์<input type="number" step="0.1" name="pt_pay_multiplier" defaultValue={1} className={field} /></label>
        <label className="text-sm">โบนัสพาร์ทไทม์ (บาท)<input type="number" step="0.01" name="pt_flat_bonus_thb" defaultValue={0} className={field} /></label>
        <label className="text-sm md:col-span-2">หมายเหตุ<textarea name="notes" className={field} rows={2} /></label>
        <button disabled={busy || !payload.canManage} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white" type="submit">เพิ่มวันนักขัตฤกษ์</button>
      </form>
      <ul className="space-y-2">
        {payload.holidays.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-sm ring-1 ring-amber-200">
            <span><strong className="text-amber-800">★ {item.holiday_name_th}</strong> {item.holiday_date} · {item.compensation_policy === "COMP_OFF" ? "สะสมวันหยุดชดเชย" : `ประจำ x${item.ft_extra_pay_multiplier} / PT x${item.pt_pay_multiplier}`}</span>
            <button type="button" className="text-xs text-red-700" onClick={() => start(async () => {
              const saved = await deleteWfmHolidayAction({ brand: payload.brand, id: item.id });
              if (!saved.ok) toast.error(saved.error);
              else router.refresh();
            })}>ลบ</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
