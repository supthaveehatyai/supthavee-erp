"use client";

import { useEffect, useState } from "react";
import { signOut } from "@/lib/actions/auth.actions";
import { listFnbMenusAction } from "@/lib/actions/fnb-menus";
import { MenusWorkspace } from "@/app/fnb/menus/menus-workspace";
import { getFnbScheduleWorkspaceAction } from "@/app/actions/fnb/schedule-actions";
import { AdvanceBoard } from "@/components/fnb/schedule/advance-board";
import { MySchedulePanel } from "@/components/fnb/schedule/my-schedule-panel";
import { RequestBoard } from "@/components/fnb/schedule/request-board";
import { ScheduleBoard } from "@/components/fnb/schedule/schedule-board";
import type { FnbBranchOption, FnbBrandCode } from "@/types/fnb";
import type { WfmScheduleWorkspace } from "@/types/fnb-wfm";

type PortalTab = "schedule" | "recipes" | "manager";
type ManagerTab = "requests" | "advance" | "roster";

export function OffDutyPortal(props: {
  brand: FnbBrandCode;
  actorName: string;
  branches: FnbBranchOption[];
  initialBranch: string;
  initialTab: PortalTab;
  isSupervisor: boolean;
  onBackToCheckIn: () => void;
}) {
  const now = new Date();
  const [tab, setTab] = useState<PortalTab>(props.initialTab);
  const [branch, setBranch] = useState(props.branches.some((item) => item.branch_code === props.initialBranch) ? props.initialBranch : props.branches[0]?.branch_code || "");
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [managerTab, setManagerTab] = useState<ManagerTab>("requests");
  const [payload, setPayload] = useState<WfmScheduleWorkspace | null>(null);
  const [menuData, setMenuData] = useState<Awaited<ReturnType<typeof listFnbMenusAction>>["data"] | null>(null);
  const [menuError, setMenuError] = useState("");

  function reloadWorkspace() {
    void getFnbScheduleWorkspaceAction({ brand: props.brand, year, month, branchCode: branch }).then((loaded) => {
      if (loaded.data) setPayload(loaded.data);
    });
  }

  useEffect(() => {
    if (tab !== "manager") return;
    reloadWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, props.brand, year, month, branch]);

  useEffect(() => {
    if (tab !== "recipes" || menuData) return;
    void listFnbMenusAction().then((loaded) => {
      if (loaded.error) setMenuError(loaded.error);
      setDataSafe(loaded.data);
    });
    function setDataSafe(data: Awaited<ReturnType<typeof listFnbMenusAction>>["data"]) {
      setMenuData(data);
    }
  }, [tab, menuData]);

  function shiftMonth(step: number) {
    const next = new Date(year, month - 1 + step, 1);
    setYear(next.getFullYear());
    setMonth(next.getMonth() + 1);
  }

  const menus = (menuData?.menus || []).filter((menu) => menu.brand_code === props.brand);
  const ids = new Set(menus.map((menu) => menu.id));
  return (
    <section className="space-y-3">
      <div className="sticky top-0 z-20 space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-3">
        <p className="text-sm font-semibold text-amber-950">🏠 โหมดนอกเวลางาน / วันหยุด ({props.actorName}) — ยังไม่ได้ลงชื่อเข้ากะหน้าร้าน</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white" onClick={props.onBackToCheckIn}>[ 🚪 กลับหน้าลงชื่อเข้ากะทำงาน ]</button>
          <button type="button" className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" onClick={() => { void signOut(); }}>[ ออกจากระบบ ]</button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-2 text-sm ${tab === "schedule" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTab("schedule")}>📅 ตารางกะ & แจ้งลา/สลับกะ</button>
        <button type="button" className={`rounded-full px-3 py-2 text-sm ${tab === "recipes" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTab("recipes")}>🍹 ทบทวนสูตรชง (อ่านอย่างเดียว)</button>
        {props.isSupervisor ? <button type="button" className={`rounded-full px-3 py-2 text-sm ${tab === "manager" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTab("manager")}>🛡️ จัดการตารางสาขา & อนุมัติคำขอ {payload && payload.pendingCount > 0 ? <span className="ml-1 rounded-full bg-red-600 px-1.5 text-xs text-white">{payload.pendingCount}</span> : null}</button> : null}
      </div>
      {tab === "schedule" ? <MySchedulePanel brand={props.brand} /> : null}
      {tab === "recipes" ? (
        menuError ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm">{menuError}</p>
          : !menuData ? <p className="text-sm text-slate-600">กำลังเปิดคู่มือสูตรชง...</p>
            : <MenusWorkspace bases={menuData.bases.filter((base) => base.brand_code === props.brand)} menus={menus} lines={menuData.lines.filter((line) => ids.has(line.menu_id))} catalog={menuData.catalog} prepCosts={[]} posCategories={menuData.posCategories.filter((item) => item.brandCode === props.brand)} branches={props.branches} brand={props.brand} isSuperAdmin={false} canViewCost={false} activeBranch={branch} actorSource="liff" readOnlyStudy />
      ) : null}
      {tab === "manager" && props.isSupervisor ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {props.branches.length > 1 ? <select className="h-10 rounded border px-2 text-sm" value={branch} onChange={(event) => setBranch(event.target.value)}>{props.branches.map((item) => <option key={item.branch_code} value={item.branch_code}>{item.branch_code} {item.branch_name_th}</option>)}</select> : null}
            <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => shiftMonth(-1)}>เดือนก่อน</button>
            <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => { const today = new Date(); setYear(today.getFullYear()); setMonth(today.getMonth() + 1); }}>เดือนปัจจุบัน</button>
            <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => shiftMonth(1)}>เดือนถัดไป</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${managerTab === "requests" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setManagerTab("requests")}>🔄 คำขอสลับกะ & ลางาน {payload ? payload.pendingCount : 0}</button>
            <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${managerTab === "advance" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setManagerTab("advance")}>🗓️ แจ้งลาล่วงหน้า {payload?.rosterAlert?.pending_advance ?? 0}</button>
            <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${managerTab === "roster" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setManagerTab("roster")}>📊 ตารางกะรวมสาขา (7 วัน)</button>
          </div>
          {!payload ? <p className="text-sm text-slate-600">กำลังโหลดตารางสาขา...</p> : null}
          {payload && managerTab === "requests" ? <RequestBoard payload={payload} onChanged={reloadWorkspace} /> : null}
          {payload && managerTab === "advance" ? <AdvanceBoard payload={payload} onChanged={reloadWorkspace} /> : null}
          {payload && managerTab === "roster" ? <ScheduleBoard payload={payload} onChanged={reloadWorkspace} /> : null}
        </div>
      ) : null}
    </section>
  );
}
