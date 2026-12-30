"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { checkInShiftCrewAction, getBranchCheckinSecurityConfigAction, getEmployeeDailyCheckinContextAction, listShiftTakeoverApproversAction } from "@/lib/actions/fnb-live-sync";
import { BranchPresenceGate, type BranchPresenceState } from "@/components/fnb/branch-presence-gate";
import { FnbPinInput } from "@/components/fnb/fnb-pin-input";
import type { BranchCheckinSecurityConfig } from "@/lib/system/pure/branch-geofence";
import type { FnbCheckinSeat, FnbShiftTakeoverPayload, FnbTakeoverApproverOption, FnbTakeoverMode } from "@/types/fnb-wfm";

const EMPTY_PRESENCE: BranchPresenceState = { ready: true, gpsLat: null, gpsLng: null, gpsAccuracyM: null, checkinPhotoUrl: "" };

type DeviationKind = "SHIFT_SWAP" | "SHIFT_COVER" | "EXTRA_SHIFT_ADD";

type DeviationConfirm = {
  deviationType: DeviationKind;
  replacedEmployeeId: string;
  swapReturnDate: string;
  deviationReason: string;
  takeover?: FnbShiftTakeoverPayload;
};

export function RosterDeviationSheet(props: {
  branchCode: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  seats: FnbCheckinSeat[];
  busy: boolean;
  workDate?: string;
  alreadyInOtherSlot?: boolean;
  extraAuthorizedBranches?: string[];
  onCancel: () => void;
  onConfirm: (input: DeviationConfirm) => void;
}) {
  const [kind, setKind] = useState<DeviationKind>("SHIFT_COVER");
  const [replacedId, setReplacedId] = useState("");
  const [returnDate, setReturnDate] = useState("");
  const [reason, setReason] = useState("");
  const [takeoverMode, setTakeoverMode] = useState<FnbTakeoverMode>("FULL_SHIFT_MISTAKE");
  const [ownerPin, setOwnerPin] = useState("");
  const [ownerAbsent, setOwnerAbsent] = useState(false);
  const [approverUserId, setApproverUserId] = useState("");
  const [approverPin, setApproverPin] = useState("");
  const [approvers, setApprovers] = useState<FnbTakeoverApproverOption[]>([]);
  const [approverError, setApproverError] = useState("");
  const seats = props.seats.filter((seat) => seat.branchCode === props.branchCode && seat.shiftSlot === props.shiftSlot);
  const selectedSeat = seats.find((seat) => seat.employeeId === replacedId);
  const takeoverSeat = selectedSeat?.alreadyCheckedIn === true ? selectedSeat : null;
  const needsOwner = kind !== "EXTRA_SHIFT_ADD";
  const extraAllowed = props.extraAuthorizedBranches == null || props.extraAuthorizedBranches.includes(props.branchCode);
  const swapUnlocked = !props.alreadyInOtherSlot || Boolean(returnDate && props.workDate && returnDate !== props.workDate);
  const takeoverId = takeoverSeat?.employeeId || "";
  const [loadedTakeoverId, setLoadedTakeoverId] = useState(takeoverId);
  if (takeoverId !== loadedTakeoverId) {
    setLoadedTakeoverId(takeoverId);
    if (!takeoverId) {
      setApprovers([]);
      setApproverError("");
    }
  }

  useEffect(() => {
    if (!takeoverSeat) return;
    let active = true;
    void listShiftTakeoverApproversAction({
      branchCode: props.branchCode,
      workDate: props.workDate || "",
      shiftSlot: props.shiftSlot,
      replacedEmployeeId: takeoverSeat.employeeId,
    }).then((loaded) => {
      if (!active) return;
      setApprovers(loaded.data);
      setApproverError(loaded.error || "");
      setApproverUserId((current) => loaded.data.some((item) => item.userId === current) ? current : (loaded.data[0]?.userId || ""));
    });
    return () => { active = false; };
  }, [props.branchCode, props.shiftSlot, props.workDate, takeoverSeat]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
      <form className="max-h-[90vh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl bg-white p-4" onSubmit={(event) => {
        event.preventDefault();
        if (needsOwner && !replacedId) {
          toast.error("แตะชื่อเจ้าของกะเดิมก่อน");
          return;
        }
        if (reason.trim().length < 4) {
          toast.error("พิมพ์สาเหตุสั้นๆ");
          return;
        }
        if (takeoverSeat) {
          if (!ownerAbsent && ownerPin.length !== 6) {
            toast.error("กรอกรหัส PIN 6 หลักของเจ้าของกะเดิม");
            return;
          }
          if (!approverUserId || approverPin.length !== 6) {
            toast.error("เลือกผู้อนุมัติและกรอกรหัส PIN 6 หลัก");
            return;
          }
        }
        props.onConfirm({
          deviationType: kind,
          replacedEmployeeId: replacedId,
          swapReturnDate: kind === "SHIFT_SWAP" ? returnDate : "",
          deviationReason: reason.trim(),
          takeover: takeoverSeat ? {
            takeoverMode,
            ownerAbsentEmergency: ownerAbsent,
            ownerPin: ownerAbsent ? undefined : ownerPin,
            approverUserId,
            approverPin,
          } : undefined,
        });
      }}>
        <h3 className="text-lg font-bold">⚠️ เข้างานไม่ตรงตารางกะที่วางไว้ — ยืนยันการเปลี่ยนตาราง (เริ่มงานได้ทันที · ส่งผู้จัดการอนุมัติภายหลัง)</h3>
        <div className="grid gap-2">
          {swapUnlocked ? <button type="button" className={`rounded-2xl px-3 py-3 text-left text-sm font-semibold ${kind === "SHIFT_SWAP" ? "bg-slate-900 text-white" : "bg-slate-50 ring-1 ring-slate-200"}`} onClick={() => setKind("SHIFT_SWAP")}>🔄 สลับกะ / สลับวันหยุดกัน (Swap)</button> : null}
          <button type="button" className={`rounded-2xl px-3 py-3 text-left text-sm font-semibold ${kind === "SHIFT_COVER" ? "bg-slate-900 text-white" : "bg-slate-50 ring-1 ring-slate-200"}`} onClick={() => setKind("SHIFT_COVER")}>{props.alreadyInOtherSlot ? "🤝 อยู่ควบกะแทนเพื่อนที่ลา" : "🤝 มาขึ้นกะแทนเพื่อนเลย (Cover — ยกกะให้ทำแทน)"}</button>
          {extraAllowed ? <button type="button" className={`rounded-2xl px-3 py-3 text-left text-sm font-semibold ${kind === "EXTRA_SHIFT_ADD" ? "bg-slate-900 text-white" : "bg-slate-50 ring-1 ring-slate-200"}`} onClick={() => setKind("EXTRA_SHIFT_ADD")}>➕ มาเสริมกะพิเศษเพิ่ม (Extra Shift)</button> : null}
        </div>
        {props.alreadyInOtherSlot || kind === "SHIFT_SWAP" ? <label className="block text-sm">วันที่สลับคืนถ้าทราบแล้ว<input type="date" className="mt-1 w-full rounded-lg border px-3 py-2" value={returnDate} onChange={(event) => setReturnDate(event.target.value)} /></label> : null}
        {needsOwner ? (
          <div className="space-y-2">
            <p className="text-sm font-semibold">เจ้าของกะเดิมในตารางวันนี้</p>
            <div className="flex flex-wrap gap-2">
              {seats.map((seat) => (
                <button
                  key={seat.assignmentId || seat.employeeId}
                  type="button"
                  className={`rounded-full px-3 py-2 text-sm font-semibold ${replacedId === seat.employeeId ? "bg-orange-700 text-white" : seat.alreadyCheckedIn ? "bg-amber-100 text-amber-950 ring-1 ring-amber-300" : "bg-orange-50 text-orange-950 ring-1 ring-orange-200"}`}
                  onClick={() => {
                    setReplacedId(seat.employeeId);
                    setOwnerPin("");
                    setOwnerAbsent(false);
                    setApproverPin("");
                  }}
                >
                  {seat.alreadyCheckedIn
                    ? `🔐 แทน ${seat.nickname} (${seat.currentlyInLiveCrew === false ? "เช็กอินค้าง" : "เข้ากะแล้ว"}${seat.checkedInTimeTh ? ` ${seat.checkedInTimeTh} น.` : ""})`
                    : `แทน ${seat.nickname}`}
                </button>
              ))}
              {seats.length === 0 ? <p className="text-xs text-slate-500">ยังไม่พบชื่อในตารางกะของสาขานี้</p> : null}
            </div>
          </div>
        ) : null}
        {takeoverSeat ? (
          <div className="space-y-3 rounded-2xl bg-amber-50 p-3 ring-1 ring-amber-200">
            <p className="text-sm font-bold text-amber-950">🔐 ยืนยันการรับกะแทนผู้ที่เช็กอินแล้ว (ส่งศูนย์อนุมัติผู้บริหาร)</p>
            <div className="grid gap-2">
              <label className="flex items-start gap-2 text-sm"><input type="radio" checked={takeoverMode === "FULL_SHIFT_MISTAKE"} onChange={() => setTakeoverMode("FULL_SHIFT_MISTAKE")} />1️⃣ แทนทั้งกะ (เพื่อนเผลอกดเข้ากะผิด / ไม่ได้ทำงานกะนี้)</label>
              <label className="flex items-start gap-2 text-sm"><input type="radio" checked={takeoverMode === "MID_SHIFT_HANDOVER"} onChange={() => setTakeoverMode("MID_SHIFT_HANDOVER")} />2️⃣ รับช่วงต่อกลางกะ (เพื่อนทำงานช่วงแรกแล้วป่วย/ออกก่อนเวลา)</label>
            </div>
            <div className="space-y-2">
              <p className="text-sm font-semibold">รหัส PIN ขั้นที่ 1 — เจ้าของกะเดิม ({takeoverSeat.nickname})</p>
              {ownerAbsent ? null : <FnbPinInput value={ownerPin} onChange={setOwnerPin} placeholder="PIN 6 หลักของเจ้าของกะเดิม" />}
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={ownerAbsent} onChange={(event) => { setOwnerAbsent(event.target.checked); if (event.target.checked) setOwnerPin(""); }} />
                ⚠️ {takeoverSeat.nickname} ไม่ได้อยู่ที่ร้าน (เช่น กดเข้าผิดจากบ้าน / ป่วยกลับไปแล้ว)
              </label>
              {ownerAbsent ? <p className="text-xs font-semibold text-orange-800">ระบบจะส่งป้ายแจ้งเตือนแทนกะฉุกเฉินให้พี่มะเส็งตรวจสอบในศูนย์อนุมัติ</p> : null}
            </div>
            <div className="space-y-2">
              <p className="text-sm font-semibold">รหัส PIN ขั้นที่ 2 — ผู้จัดการกะ / ผู้อนุมัติหน้างาน</p>
              <select className="h-11 w-full rounded-lg border px-2 text-sm" value={approverUserId} onChange={(event) => setApproverUserId(event.target.value)}>
                <option value="">เลือกผู้อนุมัติ</option>
                {approvers.map((item) => <option key={item.userId} value={item.userId}>{item.nickname} · {item.roleLabel}</option>)}
              </select>
              {approverError ? <p className="text-xs text-red-700">{approverError}</p> : null}
              <FnbPinInput value={approverPin} onChange={setApproverPin} placeholder="PIN 6 หลักของผู้อนุมัติ" />
            </div>
          </div>
        ) : null}
        <label className="block text-sm">สาเหตุสั้นๆ
          <textarea required className="mt-1 w-full rounded-lg border px-3 py-2" rows={2} placeholder="สลับเวรกันเมื่อคืน / เพื่อนป่วย มาเปิดร้านแทน 05:30 น." value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button type="button" className="rounded-xl border px-3 py-3 text-sm" onClick={props.onCancel}>↩️ ย้อนกลับ</button>
          <button type="submit" disabled={props.busy} className="rounded-xl bg-[#DC2626] px-3 py-3 text-sm font-bold text-white disabled:opacity-50">{props.busy ? "กำลังบันทึก..." : takeoverSeat ? "🔐 ยืนยันรหัส PIN & เข้าปฏิบัติงานแทนทันที" : "✅ ยืนยันเปลี่ยนตารางและล็อกเข้าทำงานทันที"}</button>
        </div>
      </form>
    </div>
  );
}

export function RosterCheckInButton(props: {
  branchCode: string;
  workDate: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  className: string;
  label: string;
  onSuccess: (provisional: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [seats, setSeats] = useState<FnbCheckinSeat[]>([]);
  const [alreadyInOtherSlot, setAlreadyInOtherSlot] = useState(false);
  const [extraBranches, setExtraBranches] = useState<string[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [presenceOpen, setPresenceOpen] = useState(false);
  const [security, setSecurity] = useState<BranchCheckinSecurityConfig | null>(null);
  const [presence, setPresence] = useState<BranchPresenceState>(EMPTY_PRESENCE);

  async function submit(extra?: DeviationConfirm) {
    setBusy(true);
    const saved = await checkInShiftCrewAction({
      branchCode: props.branchCode,
      workDate: props.workDate,
      shiftSlot: props.shiftSlot,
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
    setBusy(false);
    if (saved.data.needsDeviationConfirm && !extra) {
      const loaded = await getEmployeeDailyCheckinContextAction(props.workDate);
      setSeats(loaded.data.seats);
      setAlreadyInOtherSlot(loaded.data.alreadyInOtherSlot === true);
      setExtraBranches(loaded.data.extraAuthorizedBranches);
      setOpen(true);
      return;
    }
    if (saved.error || !saved.data.ok) {
      toast.error(saved.error || "ลงชื่อเข้ากะไม่สำเร็จ");
      return;
    }
    setOpen(false);
    setPresenceOpen(false);
    toast.success(saved.data.provisionalDeviation ? "เข้างานแล้ว และส่งรายการให้ผู้จัดการอนุมัติภายหลัง" : "ลงชื่อเข้ากะแล้ว");
    props.onSuccess(saved.data.provisionalDeviation === true);
  }

  async function startCheckIn() {
    setBusy(true);
    const loaded = await getBranchCheckinSecurityConfigAction(props.branchCode);
    setBusy(false);
    if (loaded.error) {
      toast.error(loaded.error);
      return;
    }
    const cfg = loaded.data;
    if (cfg.gpsCheckinEnabled || cfg.requireCheckinPhoto) {
      setSecurity(cfg);
      setPresence({ ...EMPTY_PRESENCE, ready: false });
      setPresenceOpen(true);
      return;
    }
    await submit();
  }

  return (
    <>
      <button type="button" className={props.className} disabled={busy} onClick={() => { void startCheckIn(); }}>{props.label}</button>
      {presenceOpen && security ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4">
            <h3 className="text-lg font-bold">ยืนยันการเข้ากะ</h3>
            <BranchPresenceGate
              branchCode={props.branchCode}
              shiftSlot={props.shiftSlot}
              actorName="พนักงาน"
              gpsEnabled={security.gpsCheckinEnabled}
              branchLat={security.gpsLatitude}
              branchLng={security.gpsLongitude}
              radiusMeters={security.gpsRadiusMeters}
              requirePhoto={security.requireCheckinPhoto}
              onStateChange={setPresence}
            />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="rounded-xl border px-3 py-3 text-sm" onClick={() => setPresenceOpen(false)}>↩️ ย้อนกลับ</button>
              <button type="button" className="rounded-xl bg-slate-900 px-3 py-3 text-sm font-bold text-white" disabled={busy || !presence.ready} onClick={() => { void submit(); }}>{busy ? "กำลังลงชื่อ..." : "✅ ยืนยันเข้ากะ"}</button>
            </div>
          </div>
        </div>
      ) : null}
      {open ? <RosterDeviationSheet branchCode={props.branchCode} shiftSlot={props.shiftSlot} seats={seats} busy={busy} workDate={props.workDate} alreadyInOtherSlot={alreadyInOtherSlot} extraAuthorizedBranches={extraBranches} onCancel={() => setOpen(false)} onConfirm={(input) => { void submit(input); }} /> : null}
    </>
  );
}
