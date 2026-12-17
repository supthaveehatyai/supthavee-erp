"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AdvanceBoard } from "@/components/fnb/schedule/advance-board";
import { CampaignBoard } from "@/components/fnb/schedule/campaign-board";
import { RosterAlertBar } from "@/components/fnb/schedule/roster-dispatch";
import { HolidayBoard } from "@/components/fnb/schedule/holiday-board";
import { MySchedulePanel } from "@/components/fnb/schedule/my-schedule-panel";
import { RequestBoard } from "@/components/fnb/schedule/request-board";
import { ScheduleBoard } from "@/components/fnb/schedule/schedule-board";
import { SettingsBoard } from "@/components/fnb/schedule/settings-board";
import type { WfmScheduleWorkspace } from "@/types/fnb-wfm";

const TABS = [
  { id: "roster", label: "📅 ตารางกะประจำเดือน" },
  { id: "advance", label: "🗓️ แจ้งลา & วันติดธุระล่วงหน้า" },
  { id: "requests", label: "🔄 คำขอสลับกะ & ลางาน" },
  { id: "campaigns", label: "📣 ปฏิทินโปรโมชั่น & LINE OA" },
  { id: "holidays", label: "⭐ วันหยุดนักขัตฤกษ์" },
  { id: "settings", label: "⚙️ ตั้งค่ากะ & สิทธิ์จัดตาราง" },
] as const;

export function ScheduleWorkspace({ payload, initialTab, mine }: { payload: WfmScheduleWorkspace; initialTab: string; mine: boolean }) {
  const router = useRouter();
  const visibleTabs = TABS.filter((item) => payload.canManage || item.id === "roster" || item.id === "advance" || item.id === "requests");
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>(visibleTabs.some((item) => item.id === initialTab) ? initialTab as (typeof TABS)[number]["id"] : "roster");
  const mobileHome = payload.brand === "CHATORN" ? "/liff/chatorn" : "/liff/luckycup";
  if ((!payload.canManage && !payload.canApprove) || mine) {
    return (
      <div className="space-y-3">
        {!payload.isSuperAdmin ? <Link href={mobileHome} className="text-sm font-semibold text-[var(--fnb-brand)]">← กลับหน้ามือถือหน้าร้าน</Link> : null}
        {payload.canManage ? <Link href={`/fnb/schedule?brand=${payload.brand}&branch=${payload.branchCode}`} className="text-sm font-semibold text-[var(--fnb-brand)]">กลับไปจัดตารางทั้งร้าน</Link> : null}
        <MySchedulePanel brand={payload.brand} />
      </div>
    );
  }
  function move(next: { branch?: string; year?: number; month?: number }) {
    const year = next.year ?? payload.year;
    const month = next.month ?? payload.month;
    const query = new URLSearchParams({
      brand: payload.brand,
      branch: next.branch ?? payload.branchCode,
      year: String(year),
      month: String(month),
      tab,
    });
    router.push(`/fnb/schedule?${query.toString()}`);
  }
  const prev = payload.month === 1 ? { year: payload.year - 1, month: 12 } : { year: payload.year, month: payload.month - 1 };
  const nextMonth = payload.month === 12 ? { year: payload.year + 1, month: 1 } : { year: payload.year, month: payload.month + 1 };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {!payload.isSuperAdmin ? <Link href={mobileHome} className="text-sm font-semibold text-[var(--fnb-brand)]">← กลับหน้ามือถือหน้าร้าน</Link> : null}
          <h1 className="text-2xl font-bold">ตารางกะ & ปฏิทินโปรโมชั่น</h1>
          <p className="text-sm text-slate-500">{payload.brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"} · เลือกชื่อจากทะเบียนพนักงานเท่านั้น</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => move(prev)}>เดือนก่อน</button>
          <span className="text-sm font-semibold">{payload.month}/{payload.year}</span>
          <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => move(nextMonth)}>เดือนถัดไป</button>
        </div>
      </div>
      <RosterAlertBar payload={payload} />
      <div className="flex gap-2 overflow-x-auto pb-1">
        {visibleTabs.map((item) => (
          <button key={item.id} type="button" className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${tab === item.id ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTab(item.id)}>
            {item.label}
            {item.id === "requests" && payload.pendingCount > 0 ? <span className="ml-1 rounded-full bg-white px-1.5 text-xs text-red-700">{payload.pendingCount}</span> : null}
            {item.id === "advance" && payload.rosterAlert && payload.rosterAlert.pending_advance > 0 ? <span className="ml-1 rounded-full bg-white px-1.5 text-xs text-red-700">{payload.rosterAlert.pending_advance}</span> : null}
          </button>
        ))}
      </div>
      {tab === "roster" ? <ScheduleBoard payload={payload} /> : null}
      {tab === "advance" ? <AdvanceBoard payload={payload} /> : null}
      {tab === "requests" ? <RequestBoard payload={payload} /> : null}
      {tab === "campaigns" ? <CampaignBoard payload={payload} /> : null}
      {tab === "holidays" ? <HolidayBoard payload={payload} /> : null}
      {tab === "settings" ? <SettingsBoard payload={payload} /> : null}
    </div>
  );
}
