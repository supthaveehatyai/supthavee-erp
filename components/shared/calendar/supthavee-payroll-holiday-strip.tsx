"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { listEnterpriseCalendarYearAction } from "@/lib/actions/enterprise-calendar";

function todayBangkok(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

export function SupthaveePayrollHolidayStrip() {
  const today = todayBangkok();
  const year = Number(today.slice(0, 4));
  const month = today.slice(0, 7);
  const [open, setOpen] = useState(true);
  const [yearCount, setYearCount] = useState(0);
  const [monthCount, setMonthCount] = useState(0);

  useEffect(() => {
    void listEnterpriseCalendarYearAction({ scope: "SUPTHAVEE", year }).then((loaded) => {
      const closed = loaded.days.filter((item) => item.operatingMode === "STORE_CLOSED" || item.operatingMode === "CUSTOM_HOURS");
      setYearCount(closed.length);
      setMonthCount(closed.filter((item) => item.calendarDate.startsWith(month)).length);
    });
  }, [month, year]);

  return (
    <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4">
      <button type="button" className="flex w-full items-center justify-between text-left" onClick={() => setOpen((value) => !value)}>
        <span className="font-semibold text-blue-950">🔴 วันหยุดบริษัทเดือนนี้ {monthCount} วัน · ทั้งปี {yearCount} วัน</span>
        <span className="text-xs text-blue-800">{open ? "ย่อ" : "ขยาย"}</span>
      </button>
      {open ? (
        <div className="mt-3">
          <Link href="/settings/company?tab=calendar" className="inline-flex rounded-xl bg-blue-700 px-3 py-2 text-sm font-semibold text-white">
            [ 📅 เปิดปฏิทินตั้งค่าวันหยุดประจำปี บจก. ทรัพย์ทวี ]
          </Link>
        </div>
      ) : null}
    </div>
  );
}
