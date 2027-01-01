"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { getLiveBranchShiftSnapshotAction, swapShiftCrewSeatAction } from "@/lib/actions/fnb-live-sync";
import { RosterCheckInButton } from "@/components/fnb/roster-checkin-dialog";
import { shouldSkipFnbBackgroundSync } from "@/lib/fnb/camera-guard";
import type { FnbLiveSnapshot } from "@/types/fnb";

type LiveValue = {
  snapshot: FnbLiveSnapshot | null;
  refresh: () => Promise<void>;
  lastSyncedAt: Date | null;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  assistReason: string;
  assistArmed: boolean;
  setAssistReason: (value: string) => void;
  armAssist: (reason: string) => boolean;
  inputsLocked: boolean;
  lockMessage: string;
};

export function crewAssist(live: LiveValue): { assistReason?: string; isEdit?: true; editReason?: string } {
  if (!live.assistArmed || live.assistReason.trim().length < 3) return {};
  const reason = live.assistReason.trim();
  return { assistReason: reason, isEdit: true, editReason: reason };
}

const LiveBranchContext = createContext<LiveValue | null>(null);

export const FnbLiffSimContext = createContext<{ active: boolean; role: "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER"; shiftSlot: "SHIFT_1" | "SHIFT_2" | null; safeReadOnly: boolean } | null>(null);

export function CrewLockedFieldset({ monthLocked, children }: { monthLocked: boolean; children: React.ReactNode }) {
  const live = useLiveBranch();
  const inCrew = Boolean(live.snapshot?.rosters.some((item) => item.members.some((member) => member.userId === live.snapshot?.viewer.userId)));
  const roster = live.snapshot?.rosters.find((item) => item.shiftSlot === live.shiftSlot);
  const fullForMe = Boolean(roster && roster.members.length >= roster.maxSeats && !inCrew);
  const superAdminWaiting = live.snapshot?.viewer.isSuperAdmin === true && !inCrew && !live.assistArmed;
  const isLocked = monthLocked || (fullForMe && !live.assistArmed) || superAdminWaiting;
  if (!isLocked) return <div className="min-w-0 space-y-4">{children}</div>;
  return <fieldset disabled className="min-w-0 space-y-4 border-0 p-0 opacity-70">{children}</fieldset>;
}

export function useLiveBranch(): LiveValue {
  return useContext(LiveBranchContext) ?? {
    snapshot: null,
    refresh: async () => undefined,
    lastSyncedAt: null,
    shiftSlot: "SHIFT_1",
    assistReason: "",
    assistArmed: false,
    setAssistReason: () => undefined,
    armAssist: () => false,
    inputsLocked: false,
    lockMessage: "",
  };
}

export function LiveBranchProvider(props: {
  branch: string;
  workDate: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  pinSlot?: "SHIFT_1" | "SHIFT_2" | null;
  showCrewChrome?: boolean;
  autoArmSupervisorReason?: string;
  children: React.ReactNode;
}) {
  const simCtx = useContext(FnbLiffSimContext);
  const [snapshot, setSnapshot] = useState<FnbLiveSnapshot | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [assistReason, setAssistReason] = useState("");
  const [assistArmed, setAssistArmed] = useState(false);
  const [askAssist, setAskAssist] = useState(false);
  const [viewSlot, setViewSlot] = useState(props.shiftSlot);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const refresh = useCallback(async () => {
    if (!props.branch) return;
    if (inFlightRef.current) return inFlightRef.current;
    const run = (async () => {
      try {
        const loaded = await getLiveBranchShiftSnapshotAction({ branchCode: props.branch, workDate: props.workDate });
        if (loaded.data.branchCode === props.branch) {
          setSnapshot(loaded.data);
          setLastSyncedAt(new Date());
        }
        if (loaded.error) toast.error(loaded.error);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "โหลดข้อมูลสาขาไม่สำเร็จ");
      } finally {
        inFlightRef.current = null;
      }
    })();
    inFlightRef.current = run;
    return run;
  }, [props.branch, props.workDate]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const liff = window.location.pathname.includes("/liff");
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (shouldSkipFnbBackgroundSync()) return;
      void refresh();
    }, liff ? 20000 : 10000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);
  useEffect(() => { setViewSlot(props.shiftSlot); }, [props.shiftSlot]);
  useEffect(() => {
    if (props.autoArmSupervisorReason && !assistArmed) {
      setAssistReason(props.autoArmSupervisorReason);
      setAssistArmed(true);
    }
    if (!props.autoArmSupervisorReason && assistArmed && assistReason === "ผู้บริหารคีย์ข้อมูลแทนพนักงานบน Desktop") {
      setAssistArmed(false);
    }
  }, [props.autoArmSupervisorReason, assistArmed, assistReason]);
  const targetGhostSlot = props.pinSlot || simCtx?.shiftSlot || props.shiftSlot;
  const effectiveSnapshot = useMemo(() => {
    if (!simCtx?.active || !snapshot) return snapshot;
    const viewerId = snapshot.viewer.userId;
    const ghostSeated = props.pinSlot === "SHIFT_1" || props.pinSlot === "SHIFT_2" || simCtx.shiftSlot === "SHIFT_1" || simCtx.shiftSlot === "SHIFT_2";
    return {
      ...snapshot,
      viewer: {
        ...snapshot.viewer,
        isSuperAdmin: false,
        isSupervisor: simCtx.role === "FNB_BRANCH_MANAGER",
        workspaceRole: simCtx.role,
        canViewCostPrice: false,
      },
      rosters: snapshot.rosters.map((item) => {
        if (!ghostSeated) return item;
        if (item.shiftSlot !== targetGhostSlot) return item;
        if (item.members.some((member) => member.userId === viewerId)) return item;
        const members = [...item.members, { userId: viewerId, staffName: `👻 ${snapshot.viewer.name} (ล่องหน)`, role: simCtx.role, checkedInAt: new Date().toISOString() }];
        return { ...item, members, maxSeats: members.length > item.maxSeats ? members.length : item.maxSeats };
      }),
    };
  }, [props.pinSlot, simCtx, snapshot, targetGhostSlot]);
  const seatSlot = props.pinSlot || props.shiftSlot;
  const roster = effectiveSnapshot?.rosters.find((item) => item.shiftSlot === seatSlot) ?? effectiveSnapshot?.rosters[0];
  const viewerId = effectiveSnapshot?.viewer.userId ?? "";
  const inCrew = Boolean(roster?.members.some((member) => member.userId === viewerId));
  const full = Boolean(roster && roster.members.length >= roster.maxSeats);
  const inputsLocked = full && !inCrew && effectiveSnapshot?.viewer.isSuperAdmin !== true && !assistArmed;
  const names = roster?.members.map((member) => member.staffName).filter(Boolean).join(", ") || "";
  const lockMessage = inputsLocked ? `🔒 กะนี้มีผู้ปฏิบัติงานครบ ${roster?.maxSeats ?? 2} คนแล้ว (${names}) — ระบบล็อกป้องกันพนักงานท่านอื่นคีย์ข้อมูลซ้ำทับ` : "";
  const value = useMemo<LiveValue>(() => ({
    snapshot: effectiveSnapshot,
    refresh,
    lastSyncedAt,
    shiftSlot: seatSlot,
    assistReason,
    assistArmed,
    setAssistReason,
    armAssist: (reason: string) => {
      if (reason.trim().length < 3) return false;
      setAssistReason(reason.trim());
      setAssistArmed(true);
      return true;
    },
    inputsLocked,
    lockMessage,
  }), [assistArmed, assistReason, effectiveSnapshot, inputsLocked, lastSyncedAt, lockMessage, refresh, seatSlot]);
  return (
    <LiveBranchContext.Provider value={value}>
      <CrewChromeGate show={props.showCrewChrome !== false} viewSlot={props.pinSlot || viewSlot} setViewSlot={setViewSlot} askAssist={askAssist} setAskAssist={setAskAssist} pinned={Boolean(props.pinSlot)} />
      {props.children}
    </LiveBranchContext.Provider>
  );
}

function CrewChromeGate(props: {
  show: boolean;
  viewSlot: "SHIFT_1" | "SHIFT_2";
  setViewSlot: (slot: "SHIFT_1" | "SHIFT_2") => void;
  askAssist: boolean;
  setAskAssist: (open: boolean) => void;
  pinned: boolean;
}) {
  const live = useLiveBranch();
  if (!props.show && !live.lockMessage) return null;
  return <ShiftCrewChrome viewSlot={props.viewSlot} setViewSlot={props.setViewSlot} askAssist={props.askAssist} setAskAssist={props.setAskAssist} pinned={props.pinned} />;
}

function ShiftCrewChrome(props: {
  viewSlot: "SHIFT_1" | "SHIFT_2";
  setViewSlot: (slot: "SHIFT_1" | "SHIFT_2") => void;
  askAssist: boolean;
  setAskAssist: (open: boolean) => void;
  pinned: boolean;
}) {
  const live = useLiveBranch();
  const roster = live.snapshot?.rosters.find((item) => item.shiftSlot === props.viewSlot);
  const max = roster?.maxSeats ?? live.snapshot?.maxStaffPerShift ?? 2;
  const members = roster?.members ?? [];
  const viewer = live.snapshot?.viewer;
  const inCrew = members.some((member) => member.userId === viewer?.userId);
  const [removeId, setRemoveId] = useState(members[0]?.userId ?? "");
  const [nextId, setNextId] = useState("");
  const [swapReason, setSwapReason] = useState("");
  const [swapOpen, setSwapOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">👥 ผู้ปฏิบัติงานประจำกะ — ล็อกสูงสุด {max} คน/กะ</h2>
          {!props.pinned ? (
            <div className="flex gap-1">
              <button type="button" className={`rounded-md px-2 py-1 text-xs font-semibold ${props.viewSlot === "SHIFT_1" ? "bg-amber-600 text-white" : "bg-amber-50 text-amber-950"}`} onClick={() => props.setViewSlot("SHIFT_1")}>☀️ กะเช้า</button>
              <button type="button" className={`rounded-md px-2 py-1 text-xs font-semibold ${props.viewSlot === "SHIFT_2" ? "bg-sky-700 text-white" : "bg-sky-50 text-sky-950"}`} onClick={() => props.setViewSlot("SHIFT_2")}>🌤️ กะบ่าย</button>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="rounded-md bg-slate-900 px-3 py-1 text-sm text-white disabled:opacity-70" disabled={syncing} onClick={() => { setSyncing(true); void live.refresh().finally(() => setSyncing(false)); }}>{syncing ? "⏳ กำลังซิงก์..." : "🔄 ซิงก์ข้อมูลเพื่อนร่วมกะ"}</button>
          {live.lastSyncedAt ? <span className="text-xs font-medium text-emerald-800">🟢 ซิงก์ล่าสุด {new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(live.lastSyncedAt)} น.</span> : null}
        </div>
      </div>
      {viewer && !viewer.isSuperAdmin && !inCrew && members.length < max ? (
        <RosterCheckInButton branchCode={live.snapshot?.branchCode || ""} workDate={live.snapshot?.workDate || ""} shiftSlot={props.viewSlot} className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm font-semibold text-white" label="👋 กดลงชื่อเข้าปฏิบัติงานกะนี้" onSuccess={() => { void live.refresh(); }} />
      ) : null}
      {live.lockMessage ? <p className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white">{live.lockMessage}</p> : null}
      {viewer && !viewer.isSuperAdmin && !inCrew && members.length >= max ? (
        <RosterCheckInButton branchCode={live.snapshot?.branchCode || ""} workDate={live.snapshot?.workDate || ""} shiftSlot={props.viewSlot} className="rounded-md bg-amber-500 px-3 py-2 text-sm font-semibold text-amber-950" label="🔐 ขอเข้ากะแทนผู้ที่อยู่ในกะ (ใช้รหัส PIN อนุมัติ)" onSuccess={() => { void live.refresh(); }} />
      ) : null}
      {viewer?.isSuperAdmin || (viewer?.workspaceRole === "FNB_BRANCH_MANAGER" && members.length >= max && !inCrew) ? (
        <button type="button" className="rounded-md bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950" onClick={() => props.setAskAssist(true)}>🛠️ โหมดผู้บริหาร/ผู้จัดการเข้าช่วยเหลือหรือแก้ไขข้อมูล (ต้องระบุเหตุผล)</button>
      ) : null}
      {viewer?.isSuperAdmin || viewer?.workspaceRole === "FNB_BRANCH_MANAGER" ? (
        <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => { setRemoveId(members.length < max ? "" : (members[0]?.userId ?? "")); setSwapOpen(true); }}>🔄 เปลี่ยนตัวผู้ปฏิบัติงานในกะ (กรณีป่วย/สลับเวร)</button>
      ) : null}
      {props.askAssist ? (
        <div className="space-y-2 rounded-lg bg-amber-50 p-3">
          <label className="block text-sm">เหตุผลการเข้าช่วยเหลือ/แก้ไข (อย่างน้อย 3 ตัวอักษร)
            <input className="mt-1 h-10 w-full rounded-md border px-2" value={live.assistReason} onChange={(event) => live.setAssistReason(event.target.value)} />
          </label>
          <button type="button" className="rounded-md bg-amber-900 px-3 py-2 text-sm text-white" onClick={() => {
            if (live.assistReason.trim().length < 3) { toast.error("ระบุเหตุผลการเข้าช่วยเหลือ/แก้ไข (อย่างน้อย 3 ตัวอักษร)"); return; }
            if (!live.armAssist(live.assistReason)) { toast.error("ระบุเหตุผลการเข้าช่วยเหลือ/แก้ไข (อย่างน้อย 3 ตัวอักษร)"); return; }
            props.setAskAssist(false);
            toast.success("เปิดโหมดช่วยเหลือแล้ว บันทึกหมวดได้ตามเหตุผลนี้");
          }}>ยืนยันเหตุผลและเริ่มช่วยเหลือ</button>
        </div>
      ) : null}
      {swapOpen ? (
        <div className="grid gap-2 rounded-lg bg-slate-50 p-3 md:grid-cols-2">
          <select className="h-10 rounded-md border px-2 text-sm" value={removeId} onChange={(event) => setRemoveId(event.target.value)}>
            {members.length < max ? <option value="">➕ เติมเข้าที่นั่งว่าง (ไม่ถอดคนเดิม)</option> : null}
            {members.map((member) => <option key={member.userId} value={member.userId}>{member.staffName}</option>)}
          </select>
          <select className="h-10 rounded-md border px-2 text-sm" value={nextId} onChange={(event) => setNextId(event.target.value)}>
            <option value="">เลือกพนักงานที่เข้าแทน</option>
            {(live.snapshot?.staffOptions ?? []).map((person) => <option key={person.userId} value={person.userId}>{person.name}</option>)}
          </select>
          <input className="h-10 rounded-md border px-2 text-sm md:col-span-2" placeholder="สาเหตุ เช่น ป่วยกะทันหัน / สลับเวร" value={swapReason} onChange={(event) => setSwapReason(event.target.value)} />
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => {
            const next = live.snapshot?.staffOptions.find((person) => person.userId === nextId);
            void swapShiftCrewSeatAction({
              branchCode: live.snapshot?.branchCode || "",
              workDate: live.snapshot?.workDate || "",
              shiftSlot: props.viewSlot,
              removeUserId: removeId,
              newUserId: nextId,
              newStaffName: next?.name || "",
              reason: swapReason,
            }).then((saved) => {
              if (saved.error || !saved.data.ok) toast.error(saved.error || "เปลี่ยนตัวไม่สำเร็จ");
              else { toast.success("เปลี่ยนตัวผู้ปฏิบัติงานแล้ว"); setSwapOpen(false); void live.refresh(); }
            });
          }}>บันทึกการเปลี่ยนตัว</button>
        </div>
      ) : null}
    </section>
  );
}
