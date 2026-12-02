"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getActiveStaffPromoAlertsAction, getScheduleManageFlagAction } from "@/app/actions/fnb/schedule-actions";
import type { FnbBrandCode } from "@/types/fnb";
import type { WfmPromoAlert } from "@/types/fnb-wfm";

export function StaffScheduleStrip({ brand, branchCode, onOpenSchedule }: { brand: FnbBrandCode; branchCode: string; onOpenSchedule?: () => void }) {
  const [alerts, setAlerts] = useState<WfmPromoAlert[]>([]);
  const [canManageSchedule, setCanManageSchedule] = useState(false);
  useEffect(() => {
    if (!branchCode) return;
    void getActiveStaffPromoAlertsAction(branchCode).then((loaded) => setAlerts(loaded.data));
    void getScheduleManageFlagAction().then((loaded) => setCanManageSchedule(loaded.canManage));
  }, [branchCode]);
  const mineHref = `/fnb/schedule?view=mine&brand=${brand}&branch=${branchCode}`;
  const manageHref = `/fnb/schedule?brand=${brand}&branch=${branchCode}`;
  return (
    <section className="mb-4 space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-amber-950">📢 โปรโมชั่น & กิจกรรมเร็วๆ นี้</h2>
        <div className="flex flex-wrap gap-2">
          {canManageSchedule ? <Link href={manageHref} className="rounded-full bg-[#DC2626] px-3 py-1.5 text-xs font-semibold text-white">🗓️ จัดการตารางกะทั้งร้าน & อนุมัติสลับกะ</Link> : null}
          {onOpenSchedule ? <button type="button" className="rounded-full bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white" onClick={onOpenSchedule}>ดูตารางของฉัน</button> : <Link href={mineHref} className="rounded-full bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">{canManageSchedule ? "ดูตารางของฉัน" : "ตารางกะของฉัน & ขอสลับกะ/ลางาน"}</Link>}
        </div>
      </div>
      {alerts.length === 0 ? <p className="text-xs text-amber-900">ไม่มีโปรโมชั่นในช่วงเตือนล่วงหน้า</p> : null}
      <div className="grid gap-2">
        {alerts.map((item) => (
          <article key={item.id} className="rounded-xl bg-white p-3 text-sm" style={{ borderTop: `4px solid ${item.banner_color || "#F59E0B"}` }}>
            <p className="font-semibold">{item.campaign_title}</p>
            <p className="text-xs text-slate-500">{item.start_date} – {item.end_date}</p>
            {item.staff_prep_note ? <p className="mt-1 text-slate-700">{item.staff_prep_note}</p> : null}
          </article>
        ))}
      </div>
    </section>
  );
}
