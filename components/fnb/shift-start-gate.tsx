"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { signOut } from "@/lib/actions/auth.actions";
import { checkInShiftCrewAction, getEmployeeDailyCheckinContextAction, getLiveBranchShiftSnapshotAction, leaveUnusedShiftCrewSeatAction } from "@/lib/actions/fnb-live-sync";
import { BranchPresenceGate, type BranchPresenceState } from "@/components/fnb/branch-presence-gate";
import { suggestRosterFreeShiftSlot } from "@/lib/system/pure/branch-geofence";
import { OffDutyPortal } from "@/components/fnb/schedule/off-duty-portal";
import { getScheduleManageFlagAction } from "@/app/actions/fnb/schedule-actions";
import { getTodayBranchCalendarStatusAction } from "@/lib/actions/enterprise-calendar";
import { RosterDeviationSheet } from "@/components/fnb/roster-checkin-dialog";
import { shouldSkipFnbBackgroundSync } from "@/lib/fnb/camera-guard";
import { OverdueShiftBackfillBanner } from "@/components/fnb/overdue-shift-backfill-banner";
import type { FnbBranchOption, FnbBrandCode, FnbLiveSnapshot, FnbOverdueShiftTask } from "@/types/fnb";
import type { FnbDailyCheckinContext, FnbShiftTakeoverPayload } from "@/types/fnb-wfm";

function todayBangkok(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

export type FnbShiftLock = {
  branchCode: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  confirmedAt: string;
  provisionalDeviation?: boolean;
  isBackfillMode?: boolean;
  backfillWorkDate?: string;
  backfillStage?: "SHIFT_1" | "SHIFT_2" | "CLOSING";
};

const SHIFT_LABEL: Record<FnbShiftLock["shiftSlot"], string> = {
  SHIFT_1: "☀️ กะเช้า (เปิดร้าน & ส่งเงินกะแรก)",
  SHIFT_2: "🌤️ กะบ่าย (ส่งเงินกะสอง & ปิดร้าน)",
};

const EMPTY_PRESENCE: BranchPresenceState = { ready: true, gpsLat: null, gpsLng: null, gpsAccuracyM: null, checkinPhotoUrl: "" };

function brandAccent(brand: FnbBrandCode): string {
  return brand === "CHATORN" ? "bg-[#6B0F1A] text-white" : "bg-[#DC2626] text-white";
}

function rosterFreeOf(branch: FnbBranchOption | null | undefined, brand: FnbBrandCode): boolean {
  return Boolean(branch?.roster_free_checkin_enabled ?? brand === "CHATORN");
}

function shiftLabelOf(slot: FnbShiftLock["shiftSlot"], branch: FnbBranchOption | null | undefined, brand: FnbBrandCode): string {
  if (!rosterFreeOf(branch, brand) && brand !== "CHATORN") return SHIFT_LABEL[slot];
  const start = slot === "SHIFT_1" ? branch?.shift_1_start?.slice(0, 5) : branch?.shift_2_start?.slice(0, 5);
  const end = slot === "SHIFT_1" ? branch?.shift_1_end?.slice(0, 5) : branch?.shift_2_end?.slice(0, 5);
  const hours = start && end ? ` ${start}–${end}` : "";
  return slot === "SHIFT_1" ? `☀️ กะเช้า${hours}` : `🌤️ กะบ่าย${hours}`;
}

function thaiDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function storageKey(userId: string, workDate: string): string {
  return `fnb_locked_shift_${userId}_${workDate}`;
}

function readLock(userId: string, workDate: string): FnbShiftLock | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(storageKey(userId, workDate));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FnbShiftLock>;
    if (!parsed.branchCode || (parsed.shiftSlot !== "SHIFT_1" && parsed.shiftSlot !== "SHIFT_2")) return null;
    return { branchCode: parsed.branchCode, shiftSlot: parsed.shiftSlot, confirmedAt: parsed.confirmedAt || "", provisionalDeviation: parsed.provisionalDeviation === true };
  } catch {
    return null;
  }
}

function rosterOf(snapshot: FnbLiveSnapshot | null, slot: FnbShiftLock["shiftSlot"]) {
  return snapshot?.rosters.find((item) => item.shiftSlot === slot) ?? null;
}

function crewStatus(snapshot: FnbLiveSnapshot | null, slot: FnbShiftLock["shiftSlot"]): string {
  const roster = rosterOf(snapshot, slot);
  const names = roster?.members.map((member) => member.staffName).filter(Boolean) ?? [];
  const max = roster?.maxSeats ?? snapshot?.maxStaffPerShift ?? 2;
  if (names.length >= max) return `🔒 ครบ ${names.length}/${max} คนแล้ว (${names.join(", ")})`;
  if (names.length === 0) return `ว่าง 0/${max} คน`;
  return `เข้ากะแล้ว ${names.length}/${max} คน: 👤 ${names.join(", ")} (กดเพื่อเข้าคู่กับ ${names[0]})`;
}

function teamLabel(snapshot: FnbLiveSnapshot | null, slot: FnbShiftLock["shiftSlot"], actorName: string): string {
  const names = rosterOf(snapshot, slot)?.members.map((member) => member.staffName).filter(Boolean) ?? [];
  const mine = snapshot?.viewer.name || actorName;
  const listed = names.some((name) => name === mine) ? names : [...names, mine];
  return listed.filter(Boolean).join(" + ") || mine;
}

export function LiffShiftSession(props: {
  userId: string;
  actorName: string;
  branches: FnbBranchOption[];
  brand: FnbBrandCode;
  preferredBranch?: string;
  isBranchManager?: boolean;
  simulation?: { role: "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER"; stage: "GATE" | "SHIFT_1" | "SHIFT_2"; safeReadOnly: boolean };
  children: (lock: FnbShiftLock) => React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const workDate = todayBangkok();
  const [ready, setReady] = useState(false);
  const [lock, setLock] = useState<FnbShiftLock | null>(null);
  const [backfillLock, setBackfillLock] = useState<FnbShiftLock | null>(null);
  const isSim = Boolean(props.simulation);
  const simStage = props.simulation?.stage ?? "";
  const simRole = props.simulation?.role ?? "";
  const branchKey = props.branches.map((branch) => branch.branch_code).join("|");

  function enterBackfill(task: FnbOverdueShiftTask) {
    setBackfillLock({
      branchCode: task.branchCode,
      shiftSlot: task.shiftSlot,
      confirmedAt: new Date().toISOString(),
      isBackfillMode: true,
      backfillWorkDate: task.workDate,
      backfillStage: task.targetStage,
    });
  }

  function remember(next: FnbShiftLock) {
    if (props.simulation) {
      setLock(next);
      return;
    }
    if (props.userId) localStorage.setItem(storageKey(props.userId, workDate), JSON.stringify(next));
    const params = new URLSearchParams(window.location.search);
    params.set("branch", next.branchCode);
    params.set("shift", next.shiftSlot);
    if (`${pathname}?${params.toString()}` !== `${pathname}${window.location.search}`) {
      router.replace(`${pathname}?${params.toString()}`);
    }
    setLock(next);
  }

  useEffect(() => {
    if (!isSim) return;
    const targetBranch = props.preferredBranch && props.branches.some((branch) => branch.branch_code === props.preferredBranch)
      ? props.preferredBranch
      : props.branches[0]?.branch_code || "";
    setBackfillLock(null);
    setLock(simStage === "GATE" || !targetBranch || (simStage !== "SHIFT_1" && simStage !== "SHIFT_2") ? null : { branchCode: targetBranch, shiftSlot: simStage, confirmedAt: new Date().toISOString() });
    setReady(true);
  }, [isSim, simStage, simRole, props.preferredBranch, branchKey]);

  useEffect(() => {
    if (isSim) return;
    let active = true;
    void (async () => {
      const stored = readLock(props.userId, workDate);
      const snaps = await Promise.all(props.branches.map((branch) => getLiveBranchShiftSnapshotAction({ branchCode: branch.branch_code, workDate })));
      if (!active) return;
      const seats: FnbShiftLock[] = [];
      for (const snap of snaps) {
        const viewerId = snap.data.viewer.userId;
        for (const roster of snap.data.rosters) {
          const mine = roster.members.find((member) => member.userId && member.userId === viewerId);
          if (mine) seats.push({ branchCode: snap.data.branchCode, shiftSlot: roster.shiftSlot, confirmedAt: mine.checkedInAt });
        }
      }
      const storedOk = stored && props.branches.some((branch) => branch.branch_code === stored.branchCode) ? stored : null;
      const matched = storedOk ? seats.find((seat) => seat.branchCode === storedOk.branchCode && seat.shiftSlot === storedOk.shiftSlot) : null;
      const chosen = matched || storedOk || seats.find((seat) => seat.shiftSlot === "SHIFT_1") || seats[0] || null;
      if (chosen) remember(chosen);
      setReady(true);
    })();
    return () => { active = false; };
    // Resume once per user/day. Branch list identity is the permitted set for this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.userId, workDate, branchKey, props.preferredBranch, isSim]);

  if (!ready) return <p className="rounded-xl bg-white px-3 py-4 text-sm text-slate-600">กำลังเปิดกะที่ล็อกไว้...</p>;
  if (backfillLock) {
    return (
      <>
        <div className="sticky top-0 z-20 mb-3 rounded-2xl border-2 border-orange-600 bg-orange-100 p-3 text-sm text-orange-950">
          <p className="font-bold">🟠 โหมดลงข้อมูลย้อนหลังของวันที่ {thaiDate(backfillLock.backfillWorkDate || "")} · สาขา {backfillLock.branchCode} ({backfillLock.shiftSlot === "SHIFT_2" ? "กะบ่าย & ปิดร้าน" : "กะเช้า"})</p>
          <button type="button" data-nav="1" className="mt-2 rounded-lg bg-white px-3 py-2 text-sm font-semibold ring-1 ring-orange-400" onClick={() => setBackfillLock(null)}>[ ↩️ ออกจากโหมดย้อนหลัง กลับสู่งานวันนี้ ]</button>
        </div>
        {lock ? (
          <PinnedShiftCard
            lock={lock}
            actorName={props.actorName}
            branches={props.branches}
            brand={props.brand}
            workDate={workDate}
            onLock={remember}
            onEnterBackfill={enterBackfill}
            simulation={props.simulation}
            onClear={() => {
              if (!props.simulation && props.userId) localStorage.removeItem(storageKey(props.userId, workDate));
              setLock(null);
            }}
          />
        ) : null}
        {props.children(backfillLock)}
      </>
    );
  }
  if (!lock) {
    return (
      <StartGate
        actorName={props.actorName}
        branches={props.branches}
        brand={props.brand}
        preferredBranch={props.preferredBranch}
        workDate={workDate}
        isBranchManager={props.isBranchManager}
        simulation={props.simulation}
        onLock={remember}
        onEnterBackfill={enterBackfill}
      />
    );
  }
  return (
    <>
      <PinnedShiftCard
        lock={lock}
        actorName={props.actorName}
        branches={props.branches}
        brand={props.brand}
        workDate={workDate}
        onLock={remember}
        onEnterBackfill={enterBackfill}
        simulation={props.simulation}
        onClear={() => {
          if (!props.simulation && props.userId) localStorage.removeItem(storageKey(props.userId, workDate));
          setLock(null);
        }}
      />
      {props.children(lock)}
    </>
  );
}

function StartGate(props: {
  actorName: string;
  branches: FnbBranchOption[];
  brand: FnbBrandCode;
  preferredBranch?: string;
  workDate: string;
  isBranchManager?: boolean;
  simulation?: { role: "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER"; stage: "GATE" | "SHIFT_1" | "SHIFT_2"; safeReadOnly: boolean };
  onLock: (lock: FnbShiftLock) => void;
  onEnterBackfill: (task: FnbOverdueShiftTask) => void;
}) {
  const [branchCode, setBranchCode] = useState(props.branches.some((branch) => branch.branch_code === props.preferredBranch) ? props.preferredBranch || "" : props.branches[0]?.branch_code || "");
  const [shiftSlot, setShiftSlot] = useState<FnbShiftLock["shiftSlot"]>("SHIFT_1");
  const [preview, setPreview] = useState<FnbLiveSnapshot | null>(null);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [context, setContext] = useState<FnbDailyCheckinContext | null>(null);
  const [deviation, setDeviation] = useState(false);
  const [offDutyTab, setOffDutyTab] = useState<null | "schedule" | "recipes" | "manager">(null);
  const [flags, setFlags] = useState<{ canManage: boolean; canApprove: boolean; pendingCount?: number }>({ canManage: false, canApprove: false, pendingCount: 0 });
  const [slotTouched, setSlotTouched] = useState(false);
  const [presence, setPresence] = useState<BranchPresenceState>(EMPTY_PRESENCE);
  const [calStatus, setCalStatus] = useState<{ closed: boolean; customHours: boolean; titleTh: string; openTime: string | null; closeTime: string | null } | null>(null);
  const selected = props.branches.find((branch) => branch.branch_code === branchCode) ?? null;
  const isRosterFree = rosterFreeOf(selected, props.brand);
  const accent = brandAccent(props.brand);
  const isSupervisor = props.simulation ? props.simulation.role === "FNB_BRANCH_MANAGER" : Boolean(props.isBranchManager || flags.canManage || flags.canApprove);
  const pendingCount = flags.pendingCount || 0;

  useEffect(() => {
    if (props.simulation && props.simulation.role !== "FNB_BRANCH_MANAGER") return;
    void getScheduleManageFlagAction().then((loaded) => setFlags(loaded));
  }, [props.simulation]);

  useEffect(() => {
    let active = true;
    void getEmployeeDailyCheckinContextAction(props.workDate).then((loaded) => {
      if (!active) return;
      setContext(loaded.data);
      const planned = loaded.data.plannedBranchCode;
      const plannedBranch = props.branches.find((branch) => branch.branch_code === planned);
      const rosterFree = rosterFreeOf(plannedBranch ?? props.branches[0], props.brand);
      if (!rosterFree && planned && props.branches.some((branch) => branch.branch_code === planned)) setBranchCode(planned);
      if (!rosterFree && (loaded.data.plannedShiftSlot === "SHIFT_1" || loaded.data.plannedShiftSlot === "SHIFT_2")) setShiftSlot(loaded.data.plannedShiftSlot);
    });
    return () => { active = false; };
  }, [props.workDate, props.branches, props.brand]);

  useEffect(() => {
    if (!branchCode) return;
    let active = true;
    const load = () => {
      void getLiveBranchShiftSnapshotAction({ branchCode, workDate: props.workDate }).then((loaded) => {
        if (active && loaded.data.branchCode === branchCode) setPreview(loaded.data);
      });
    };
    load();
    const timer = window.setInterval(() => {
      if (shouldSkipFnbBackgroundSync()) return;
      load();
    }, window.location.pathname.includes("/liff") ? 20000 : 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [branchCode, props.workDate]);

  useEffect(() => {
    if (!branchCode) {
      setCalStatus(null);
      return;
    }
    let active = true;
    void getTodayBranchCalendarStatusAction({ scope: props.brand, branchCode, workDate: props.workDate }).then((loaded) => {
      if (active) setCalStatus(loaded);
    });
    return () => { active = false; };
  }, [branchCode, props.workDate, props.brand]);

  const autoSlot = isRosterFree && preview && !slotTouched
    ? suggestRosterFreeShiftSlot({
      viewerUserId: preview.viewer.userId,
      shift1Members: rosterOf(preview, "SHIFT_1")?.members ?? [],
      shift2Members: rosterOf(preview, "SHIFT_2")?.members ?? [],
      shift2MaxSeats: rosterOf(preview, "SHIFT_2")?.maxSeats ?? preview.maxStaffPerShift ?? 2,
    })
    : shiftSlot;
  const chosen = rosterOf(preview, autoSlot);
  const viewerId = preview?.viewer.userId ?? "";
  const alreadyIn = Boolean(chosen?.members.some((member) => member.userId === viewerId));
  const shiftFull = Boolean(chosen && chosen.members.length >= chosen.maxSeats && !alreadyIn);

  async function confirm(extra?: { deviationType: "SHIFT_SWAP" | "SHIFT_COVER" | "EXTRA_SHIFT_ADD"; replacedEmployeeId: string; swapReturnDate: string; deviationReason: string; takeover?: FnbShiftTakeoverPayload }) {
    if (!selected) {
      toast.error("เลือกสาขาก่อน");
      return;
    }
    if (props.simulation) {
      setAsk(false);
      setDeviation(false);
      props.onLock({ branchCode: selected.branch_code, shiftSlot: autoSlot, confirmedAt: new Date().toISOString() });
      toast.success("👻 เข้าสำรวจหน้าจอกะนี้ในโหมดมนุษย์ล่องหนแล้ว (ไม่กระทบที่นั่งพนักงานจริง)");
      return;
    }
    if (shiftFull && !extra?.takeover) {
      toast.error("กะนี้ครบ 2 คนแล้ว");
      return;
    }
    setBusy(true);
    let provisional = false;
    if (!preview?.viewer.isSuperAdmin) {
      const saved = await checkInShiftCrewAction({
        branchCode: selected.branch_code,
        workDate: props.workDate,
        shiftSlot: autoSlot,
        deviationType: extra?.deviationType,
        replacedEmployeeId: extra?.replacedEmployeeId,
        swapReturnDate: extra?.swapReturnDate,
        deviationReason: extra?.deviationReason,
        takeover: extra?.takeover,
        gpsLat: presence.gpsLat,
        gpsLng: presence.gpsLng,
        gpsAccuracyM: presence.gpsAccuracyM,
        checkinPhotoUrl: presence.checkinPhotoUrl || null,
      });
      if (saved.data.needsDeviationConfirm && !extra) {
        setBusy(false);
        setAsk(false);
        setDeviation(true);
        return;
      }
      if (saved.error || !saved.data.ok) {
        setBusy(false);
        toast.error(saved.error || "ลงชื่อเข้ากะไม่สำเร็จ");
        return;
      }
      provisional = saved.data.provisionalDeviation === true;
    }
    setBusy(false);
    setAsk(false);
    setDeviation(false);
    props.onLock({ branchCode: selected.branch_code, shiftSlot: autoSlot, confirmedAt: new Date().toISOString(), provisionalDeviation: provisional });
    toast.success(provisional ? "เข้างานแล้ว และส่งรายการให้ผู้จัดการอนุมัติภายหลัง" : "ล็อกสาขาและกะแล้ว");
  }

  const plannedBranch = context?.plannedBranchCode || "";
  const wrongBranch = !isRosterFree && Boolean(plannedBranch && branchCode && branchCode !== plannedBranch);

  if (offDutyTab) {
    return (
      <OffDutyPortal
        brand={props.brand}
        actorName={props.actorName}
        branches={props.branches}
        initialBranch={branchCode}
        initialTab={offDutyTab}
        isSupervisor={isSupervisor}
        onBackToCheckIn={() => setOffDutyTab(null)}
      />
    );
  }

  return (
    <section className="space-y-4 rounded-2xl bg-white p-4 shadow-sm" data-brand={props.brand}>
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-xl font-bold">🚪 เริ่มปฏิบัติงานประจำวัน — เลือกสาขาและกะงาน</h2>
        <button type="button" className="shrink-0 rounded-lg border px-2 py-1 text-xs" onClick={() => { void signOut(); }}>ออกจากระบบ</button>
      </div>
      <OverdueShiftBackfillBanner brand={props.brand} onSelectTask={props.onEnterBackfill} />
      {calStatus?.closed ? <div className="rounded-2xl border-2 border-rose-300 bg-rose-50 p-3 text-sm text-rose-950">🏖️ วันนี้สาขา {branchCode} ปิดทำการวันหยุด ({calStatus.titleTh}) — พนักงานไม่ต้องกดลงชื่อเข้ากะหน้าร้าน</div> : null}
      {calStatus?.customHours ? <p className="rounded-full bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950">🕒 วันนี้เปิดทำการเวลาพิเศษ {calStatus.openTime || ""}–{calStatus.closeTime || ""} น. ({calStatus.titleTh})</p> : null}
      <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm font-semibold">🏠 วันหยุด / นอกเวลางาน — เข้าดูข้อมูลโดยไม่ต้องกดเข้ากะ</p>
        <button type="button" className="block w-full rounded-xl bg-white px-3 py-3 text-left text-sm font-semibold ring-1 ring-slate-200" onClick={() => setOffDutyTab("schedule")}>[ 📅 ดูตารางกะ · แจ้งลา / ขอสลับกะ ]</button>
        <button type="button" className="block w-full rounded-xl bg-white px-3 py-3 text-left text-sm font-semibold ring-1 ring-slate-200" onClick={() => setOffDutyTab("recipes")}>[ 🍹 ทบทวนคู่มือสูตรชง (อ่านอย่างเดียว) ]</button>
        {isSupervisor ? <button type="button" className="block w-full rounded-xl bg-slate-900 px-3 py-3 text-left text-sm font-semibold text-white" onClick={() => setOffDutyTab("manager")}>[ 🛡️ ผู้จัดการกะ: ดูตารางรวมสาขา & อนุมัติคำขอลา/สลับกะ ] {pendingCount > 0 ? <span className="ml-1 rounded-full bg-red-600 px-2 py-0.5 text-xs">{pendingCount}</span> : null}</button> : null}
      </div>
      {context?.plannedLabel && !wrongBranch && !isRosterFree ? <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900">✅ ตารางกะของคุณวันนี้: {context.plannedLabel}</p> : null}
      {wrongBranch ? (
        <div className="space-y-2 rounded-xl bg-orange-100 px-3 py-3 text-sm text-orange-950">
          <p className="font-semibold">ตารางกะวันนี้คือ {plannedBranch} แต่กำลังเลือก {branchCode}</p>
          <button type="button" className="rounded-full bg-orange-700 px-3 py-2 text-xs font-bold text-white" onClick={() => { setBranchCode(plannedBranch); if (context?.plannedShiftSlot === "SHIFT_1" || context?.plannedShiftSlot === "SHIFT_2") setShiftSlot(context.plannedShiftSlot); }}>📍 สลับไปสาขา {plannedBranch} ตามตารางวันนี้</button>
        </div>
      ) : null}
      <div className="space-y-2">
        <p className="text-sm font-semibold">เลือกสาขาที่เข้าทำงานวันนี้</p>
        <div className="grid gap-2">
          {props.branches.map((branch) => (
            <button key={branch.branch_code} type="button" className={`rounded-2xl px-4 py-4 text-left text-base font-semibold ${branch.branch_code === branchCode ? accent : "bg-slate-50 ring-1 ring-slate-200"}`} onClick={() => { setBranchCode(branch.branch_code); setSlotTouched(false); }}>
              📍 {branch.branch_code} {branch.branch_name_th}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-semibold">เลือกกะเข้าปฏิบัติงาน</p>
        {(["SHIFT_1", "SHIFT_2"] as const).map((slot) => {
          const roster = rosterOf(preview, slot);
          const inside = Boolean(roster?.members.some((member) => member.userId === viewerId));
          const full = Boolean(roster && roster.members.length >= roster.maxSeats && !inside);
          return (
            <button key={slot} type="button" disabled={!props.simulation && full} className={`block w-full rounded-2xl px-4 py-4 text-left disabled:opacity-60 ${autoSlot === slot ? accent : "bg-slate-50 ring-1 ring-slate-200"}`} onClick={() => { setSlotTouched(true); setShiftSlot(slot); }}>
              <span className="block text-base font-bold">{shiftLabelOf(slot, selected, props.brand)}</span>
              <span className="mt-1 block text-sm">{crewStatus(preview, slot)}{props.simulation && full ? " · 👻 กดเข้าดูแบบล่องหนได้" : ""}</span>
            </button>
          );
        })}
      </div>
      <button type="button" className="w-full rounded-xl bg-slate-900 px-4 py-3 text-base font-bold text-white" onClick={() => {
        const needsPresence = selected?.gps_checkin_enabled === true || selected?.require_checkin_photo === true;
        setPresence({ ...EMPTY_PRESENCE, ready: Boolean(props.simulation) || !needsPresence || preview?.viewer.isSuperAdmin === true });
        setAsk(true);
      }}>ถัดไป — ตรวจสอบและยืนยันเข้ากะ</button>
      {ask ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4">
            <h3 className="text-lg font-bold">ยืนยันการเข้าสาขาและล็อกหน้าจอทำงาน</h3>
            <p className="text-sm text-slate-500">ยืนยันอีกชั้นกันนิ้วพลาด</p>
            <p className="text-base">📍 สาขา: {selected ? `${selected.branch_code} · ${selected.branch_name_th}` : branchCode}</p>
            <p className="text-base">⏰ กะงาน: {shiftLabelOf(autoSlot, selected, props.brand)}</p>
            <p className="text-base font-semibold">👥 ทีมปฏิบัติงานกะนี้: {props.simulation ? `${(rosterOf(preview, autoSlot)?.members.map((member) => member.staffName).filter(Boolean) ?? []).join(" + ") || "ยังไม่มีพนักงานในกะ"} (คุณดูแบบล่องหน 👻)` : teamLabel(preview, autoSlot, props.actorName)}</p>
            {props.simulation ? <p className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white">👻 โหมดมนุษย์ล่องหน: ไม่ต้องถ่ายรูปเช็กอินจริง และไม่เพิ่มชื่อลงในที่นั่งกะของพนักงาน</p> : null}
            {selected ? (
              <BranchPresenceGate
                branchCode={selected.branch_code}
                shiftSlot={autoSlot}
                actorName={props.actorName}
                isSuperAdmin={props.simulation ? false : preview?.viewer.isSuperAdmin === true}
                gpsEnabled={selected.gps_checkin_enabled === true}
                branchLat={selected.gps_latitude ?? null}
                branchLng={selected.gps_longitude ?? null}
                radiusMeters={selected.gps_radius_meters || 100}
                requirePhoto={selected.require_checkin_photo === true}
                onStateChange={setPresence}
              />
            ) : null}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button type="button" className="rounded-xl border px-3 py-3 text-sm font-semibold" onClick={() => setAsk(false)}>↩️ ย้อนกลับไปเลือกใหม่</button>
              <button type="button" data-sim-allow="1" className={`rounded-xl px-3 py-3 text-sm font-bold ${accent}`} disabled={busy || (!props.simulation && !presence.ready)} onClick={() => { void confirm(); }}>{busy ? "กำลังล็อก..." : "✅ ยืนยันเข้าสาขานี้และล็อกหน้าจอ"}</button>
            </div>
          </div>
        </div>
      ) : null}
      {deviation ? <RosterDeviationSheet branchCode={branchCode} shiftSlot={autoSlot} seats={context?.seats ?? []} busy={busy} workDate={props.workDate} alreadyInOtherSlot={context?.alreadyInOtherSlot} extraAuthorizedBranches={context?.extraAuthorizedBranches} onCancel={() => setDeviation(false)} onConfirm={(input) => { void confirm(input); }} /> : null}
    </section>
  );
}

function PinnedShiftCard(props: {
  lock: FnbShiftLock;
  actorName: string;
  branches: FnbBranchOption[];
  brand: FnbBrandCode;
  workDate: string;
  onLock: (lock: FnbShiftLock) => void;
  onEnterBackfill: (task: FnbOverdueShiftTask) => void;
  onClear: () => void;
  simulation?: { role: "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER"; stage: "GATE" | "SHIFT_1" | "SHIFT_2"; safeReadOnly: boolean };
}) {
  const [snapshot, setSnapshot] = useState<FnbLiveSnapshot | null>(null);
  const [dialog, setDialog] = useState<"closed" | "menu" | "switch" | "switch-confirm" | "deviation">("closed");
  const [switchSeats, setSwitchSeats] = useState<FnbDailyCheckinContext["seats"]>([]);
  const [switchContext, setSwitchContext] = useState<FnbDailyCheckinContext | null>(null);
  const [nextBranch, setNextBranch] = useState(props.lock.branchCode);
  const [nextSlot, setNextSlot] = useState<FnbShiftLock["shiftSlot"]>(props.lock.shiftSlot === "SHIFT_1" ? "SHIFT_2" : "SHIFT_1");
  const [busy, setBusy] = useState(false);
  const [presence, setPresence] = useState<BranchPresenceState>(EMPTY_PRESENCE);
  const nextSelected = props.branches.find((item) => item.branch_code === nextBranch) ?? null;
  const accent = brandAccent(props.brand);

  useEffect(() => {
    let active = true;
    const load = () => {
      void getLiveBranchShiftSnapshotAction({ branchCode: props.lock.branchCode, workDate: props.workDate }).then((loaded) => {
        if (active) setSnapshot(loaded.data);
      });
    };
    load();
    const timer = window.setInterval(() => {
      if (shouldSkipFnbBackgroundSync()) return;
      load();
    }, window.location.pathname.includes("/liff") ? 20000 : 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [props.lock.branchCode, props.workDate]);

  const mine = rosterOf(snapshot, props.lock.shiftSlot);
  const realMembers = (mine?.members ?? []).filter((member) => !member.staffName.includes("(ล่องหน)") && !member.staffName.includes("(จำลอง)"));
  const myNames = realMembers.map((member) => member.staffName).filter(Boolean).join(" · ") || props.actorName;
  const count = `${realMembers.length}/${mine?.maxSeats ?? 2}`;

  async function leaveWrongPick() {
    if (props.simulation) {
      props.onClear();
      setDialog("closed");
      toast.success("ออกจากกะจำลองแล้ว เลือกสาขาและกะใหม่ได้");
      return;
    }
    setBusy(true);
    const saved = await leaveUnusedShiftCrewSeatAction({ branchCode: props.lock.branchCode, workDate: props.workDate, shiftSlot: props.lock.shiftSlot });
    setBusy(false);
    if (saved.error || !saved.data.ok) {
      toast.error(saved.error || "ออกจากกะไม่สำเร็จ");
      return;
    }
    props.onClear();
    setDialog("closed");
    toast.success("ออกจากกะแล้ว เลือกสาขาและกะใหม่ได้");
  }

  async function switchSession(extra?: { deviationType: "SHIFT_SWAP" | "SHIFT_COVER" | "EXTRA_SHIFT_ADD"; replacedEmployeeId: string; swapReturnDate: string; deviationReason: string; takeover?: FnbShiftTakeoverPayload }) {
    if (props.simulation) {
      props.onLock({ branchCode: nextBranch, shiftSlot: nextSlot, confirmedAt: new Date().toISOString() });
      setDialog("closed");
      toast.success("ล็อกกะใหม่ในโหมดจำลองแล้ว");
      return;
    }
    setBusy(true);
    const saved = await checkInShiftCrewAction({
      branchCode: nextBranch,
      workDate: props.workDate,
      shiftSlot: nextSlot,
      deviationType: extra?.deviationType,
      replacedEmployeeId: extra?.replacedEmployeeId,
      swapReturnDate: extra?.swapReturnDate,
      deviationReason: extra?.deviationReason,
      takeover: extra?.takeover,
      gpsLat: presence.gpsLat,
      gpsLng: presence.gpsLng,
      gpsAccuracyM: presence.gpsAccuracyM,
      checkinPhotoUrl: presence.checkinPhotoUrl || null,
    });
    if (saved.data.needsDeviationConfirm && !extra) {
      const loaded = await getEmployeeDailyCheckinContextAction(props.workDate);
      setSwitchContext(loaded.data);
      setSwitchSeats(loaded.data.seats);
      setBusy(false);
      setDialog("deviation");
      return;
    }
    setBusy(false);
    if (saved.error || !saved.data.ok) {
      toast.error(saved.error || "สลับกะไม่สำเร็จ");
      return;
    }
    props.onLock({ branchCode: nextBranch, shiftSlot: nextSlot, confirmedAt: new Date().toISOString(), provisionalDeviation: saved.data.provisionalDeviation === true });
    setDialog("closed");
    toast.success(saved.data.provisionalDeviation ? "เข้างานแล้ว และส่งรายการให้ผู้จัดการอนุมัติภายหลัง" : "ล็อกกะใหม่แล้ว");
  }

  const shiftName = props.lock.shiftSlot === "SHIFT_1" ? "☀️ กะเช้า" : "🌤️ กะบ่าย";
  const bangkokHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const viewerId = snapshot?.viewer.userId ?? "";
  const plannedAfternoon = Boolean(snapshot?.rosters.find((item) => item.shiftSlot === "SHIFT_2")?.members.some((member) => member.userId && member.userId === viewerId));
  const currentBranch = props.branches.find((item) => item.branch_code === props.lock.branchCode) ?? null;
  const isRosterFree = rosterFreeOf(currentBranch, props.brand);
  const inShift1 = Boolean(viewerId && rosterOf(snapshot, "SHIFT_1")?.members.some((m) => m.userId === viewerId));
  const inShift2 = Boolean(viewerId && rosterOf(snapshot, "SHIFT_2")?.members.some((m) => m.userId === viewerId));
  const inBothShifts = inShift1 && inShift2;
  const showStayOn = props.lock.shiftSlot === "SHIFT_1" && !inBothShifts && (isRosterFree || bangkokHour >= 11 || plannedAfternoon);
  useEffect(() => {
    const onStayOn = () => {
      if (inBothShifts) {
        props.onLock({ ...props.lock, shiftSlot: "SHIFT_2" });
        return;
      }
      const target = props.branches.find((item) => item.branch_code === props.lock.branchCode);
      const needsPresence = target?.gps_checkin_enabled === true || target?.require_checkin_photo === true;
      setPresence({ ...EMPTY_PRESENCE, ready: Boolean(props.simulation) || !needsPresence || snapshot?.viewer.isSuperAdmin === true });
      setNextBranch(props.lock.branchCode);
      setNextSlot("SHIFT_2");
      setDialog("switch-confirm");
    };
    window.addEventListener("fnb:request-stay-on-shift2", onStayOn);
    return () => window.removeEventListener("fnb:request-stay-on-shift2", onStayOn);
  }, [inBothShifts, props.lock, props.branches, props.onLock, snapshot]);
  return (
    <section className="relative rounded-2xl bg-white p-3 shadow-sm" data-brand={props.brand}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-red-800">{props.brand === "LUCKY_CUP" ? "🔴 Lucky Cup" : "🟠 ชาทรตะโหมด"} · {props.lock.branchCode}</p>
          <p className="mt-1 text-base font-bold">{shiftName} {count}: {myNames}</p>
          {props.simulation ? <p className="mt-1 inline-flex rounded-full bg-slate-900 px-2.5 py-0.5 text-xs font-semibold text-white">👻 โหมดล่องหน (ดู UI อย่างเดียว · ไม่นับรวมในที่นั่งกะจริง)</p> : null}
          {inBothShifts ? <p className="mt-1 inline-flex rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">⚡ โหมดอยู่ต่อเต็มวัน / ควบกะ (เปิดสิทธิ์ทั้งกะเช้าและปิดร้านแล้ว)</p> : null}
          <p className="text-xs text-slate-500">{props.workDate}</p>
          {props.lock.provisionalDeviation ? <p className="mt-1 text-xs font-semibold text-amber-800">⏳ เข้ากะนอกตาราง (รอน้องอัม/ผู้บริหารอนุมัติย้อนหลัง)</p> : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {showStayOn ? <button type="button" className="rounded-lg bg-amber-500 px-2 py-1 text-xs font-bold text-white" onClick={() => {
            const target = props.branches.find((item) => item.branch_code === props.lock.branchCode);
            const needsPresence = target?.gps_checkin_enabled === true || target?.require_checkin_photo === true;
            setPresence({ ...EMPTY_PRESENCE, ready: Boolean(props.simulation) || !needsPresence || snapshot?.viewer.isSuperAdmin === true });
            setNextBranch(props.lock.branchCode);
            setNextSlot("SHIFT_2");
            setDialog("switch-confirm");
          }}>{isRosterFree ? "⚡ อยู่คนเดียวเต็มวัน / ควบกะบ่าย" : "⚡ อยู่ต่อกะบ่าย (ควบกะ)"}</button> : null}
          <button type="button" className="text-xs font-semibold text-slate-600 underline" onClick={() => setDialog("menu")}>⚙️ สลับกะ</button>
          <button type="button" className="rounded-lg bg-slate-900 px-2 py-1 text-xs font-semibold text-white" onClick={() => { void signOut(); }}>ออกจากระบบ</button>
        </div>
      </div>
      {dialog === "deviation" ? <RosterDeviationSheet branchCode={nextBranch} shiftSlot={nextSlot} seats={switchSeats} busy={busy} workDate={props.workDate} alreadyInOtherSlot={switchContext?.alreadyInOtherSlot} extraAuthorizedBranches={switchContext?.extraAuthorizedBranches} onCancel={() => setDialog("switch-confirm")} onConfirm={(input) => { void switchSession(input); }} /> : null}
      {dialog === "closed" || dialog === "deviation" ? null : (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4">
            <h3 className="text-lg font-bold">ยืนยันอีกชั้นก่อนเปลี่ยนกะ</h3>
            {dialog === "menu" ? (
              <>
                <button type="button" data-sim-allow="1" className="block w-full rounded-xl border px-3 py-3 text-left text-sm" disabled={busy} onClick={() => { void leaveWrongPick(); }}>เลือกสาขาหรือกะผิดตั้งแต่แรก — ออกจากที่นั่งนี้ถ้ายังไม่ส่งหมวด</button>
                <button type="button" className="block w-full rounded-xl border px-3 py-3 text-left text-sm" onClick={() => setDialog("switch")}>เข้าทำงานต่อในอีกกะ เช่น ควบกะบ่าย / ย้ายไปช่วยอีกสาขาช่วงบ่าย</button>
              </>
            ) : null}
            {dialog === "switch" || dialog === "switch-confirm" ? (
              <>
                <div className="grid gap-2">
                  {props.branches.map((item) => (
                    <button key={item.branch_code} type="button" className={`rounded-xl px-3 py-2 text-left text-sm ${nextBranch === item.branch_code ? accent : "bg-slate-50"}`} onClick={() => setNextBranch(item.branch_code)}>📍 {item.branch_code} {item.branch_name_th}</button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" className={`rounded-xl px-2 py-2 text-sm ${nextSlot === "SHIFT_1" ? accent : "bg-slate-50"}`} onClick={() => setNextSlot("SHIFT_1")}>{shiftLabelOf("SHIFT_1", nextSelected, props.brand)}</button>
                  <button type="button" className={`rounded-xl px-2 py-2 text-sm ${nextSlot === "SHIFT_2" ? accent : "bg-slate-50"}`} onClick={() => setNextSlot("SHIFT_2")}>{shiftLabelOf("SHIFT_2", nextSelected, props.brand)}</button>
                </div>
              </>
            ) : null}
            {dialog === "switch-confirm" && nextSelected ? (
              <BranchPresenceGate
                branchCode={nextSelected.branch_code}
                shiftSlot={nextSlot}
                actorName={props.actorName}
                isSuperAdmin={props.simulation ? false : snapshot?.viewer.isSuperAdmin === true}
                gpsEnabled={nextSelected.gps_checkin_enabled === true}
                branchLat={nextSelected.gps_latitude ?? null}
                branchLng={nextSelected.gps_longitude ?? null}
                radiusMeters={nextSelected.gps_radius_meters || 100}
                requirePhoto={nextSelected.require_checkin_photo === true}
                onStateChange={setPresence}
              />
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="rounded-xl border px-3 py-3 text-sm" onClick={() => setDialog("closed")}>↩️ ย้อนกลับ</button>
              {dialog === "switch" ? <button type="button" className="rounded-xl bg-slate-900 px-3 py-3 text-sm font-bold text-white" onClick={() => {
                const needsPresence = nextSelected?.gps_checkin_enabled === true || nextSelected?.require_checkin_photo === true;
                setPresence({ ...EMPTY_PRESENCE, ready: Boolean(props.simulation) || !needsPresence || snapshot?.viewer.isSuperAdmin === true });
                setDialog("switch-confirm");
              }}>ถัดไป — ยืนยันอีกครั้ง</button> : null}
              {dialog === "switch-confirm" ? <button type="button" data-sim-allow="1" className={`rounded-xl px-3 py-3 text-sm font-bold ${accent}`} disabled={busy || (!props.simulation && !presence.ready)} onClick={() => { void switchSession(); }}>{busy ? "กำลังสลับ..." : "✅ ยืนยันสลับกะและล็อกหน้าจอ"}</button> : null}
            </div>
          </div>
        </div>
      )}
      {!props.lock.isBackfillMode ? <div className="mt-3"><OverdueShiftBackfillBanner brand={props.brand} onSelectTask={props.onEnterBackfill} /></div> : null}
    </section>
  );
}
