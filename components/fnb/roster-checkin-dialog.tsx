"use client";

import { useState } from "react";
import { toast } from "sonner";
import { checkInShiftCrewAction, getEmployeeDailyCheckinContextAction } from "@/lib/actions/fnb-live-sync";
import type { FnbCheckinSeat } from "@/types/fnb-wfm";

type DeviationKind = "SHIFT_SWAP" | "SHIFT_COVER" | "EXTRA_SHIFT_ADD";

export function RosterDeviationSheet(props: {
  branchCode: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  seats: FnbCheckinSeat[];
  busy: boolean;
  workDate?: string;
  alreadyInOtherSlot?: boolean;
  extraAuthorizedBranches?: string[];
  onCancel: () => void;
  onConfirm: (input: { deviationType: DeviationKind; replacedEmployeeId: string; swapReturnDate: string; deviationReason: string }) => void;
}) {
  const [kind, setKind] = useState<DeviationKind>("SHIFT_COVER");
  const [replacedId, setReplacedId] = useState("");
  const [returnDate, setReturnDate] = useState("");
  const [reason, setReason] = useState("");
  const seats = props.seats.filter((seat) => seat.branchCode === props.branchCode && seat.shiftSlot === props.shiftSlot);
  const needsOwner = kind !== "EXTRA_SHIFT_ADD";
  const extraAllowed = props.extraAuthorizedBranches == null || props.extraAuthorizedBranches.includes(props.branchCode);
  const swapUnlocked = !props.alreadyInOtherSlot || Boolean(returnDate && props.workDate && returnDate !== props.workDate);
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
        props.onConfirm({ deviationType: kind, replacedEmployeeId: replacedId, swapReturnDate: kind === "SHIFT_SWAP" ? returnDate : "", deviationReason: reason.trim() });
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
                <button key={seat.assignmentId || seat.employeeId} type="button" disabled={seat.alreadyCheckedIn === true} className={`rounded-full px-3 py-2 text-sm font-semibold disabled:opacity-60 ${replacedId === seat.employeeId ? "bg-orange-700 text-white" : "bg-orange-50 text-orange-950 ring-1 ring-orange-200"}`} onClick={() => setReplacedId(seat.employeeId)}>{seat.alreadyCheckedIn ? `✓ แทนไม่ได้ (${seat.nickname} เข้ากะแล้ว)` : `แทน ${seat.nickname}`}</button>
              ))}
              {seats.length === 0 ? <p className="text-xs text-slate-500">ยังไม่พบชื่อในตารางกะของสาขานี้</p> : null}
            </div>
          </div>
        ) : null}
        <label className="block text-sm">สาเหตุสั้นๆ
          <textarea required className="mt-1 w-full rounded-lg border px-3 py-2" rows={2} placeholder="สลับเวรกันเมื่อคืน / เพื่อนป่วย มาเปิดร้านแทน 05:30 น." value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button type="button" className="rounded-xl border px-3 py-3 text-sm" onClick={props.onCancel}>↩️ ย้อนกลับ</button>
          <button type="submit" disabled={props.busy} className="rounded-xl bg-[#DC2626] px-3 py-3 text-sm font-bold text-white disabled:opacity-50">{props.busy ? "กำลังบันทึก..." : "✅ ยืนยันเปลี่ยนตารางและล็อกเข้าทำงานทันที"}</button>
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

  async function submit(extra?: { deviationType: DeviationKind; replacedEmployeeId: string; swapReturnDate: string; deviationReason: string }) {
    setBusy(true);
    const saved = await checkInShiftCrewAction({
      branchCode: props.branchCode,
      workDate: props.workDate,
      shiftSlot: props.shiftSlot,
      deviationType: extra?.deviationType,
      replacedEmployeeId: extra?.replacedEmployeeId,
      swapReturnDate: extra?.swapReturnDate,
      deviationReason: extra?.deviationReason,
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
    toast.success(saved.data.provisionalDeviation ? "เข้างานแล้ว และส่งรายการให้ผู้จัดการอนุมัติภายหลัง" : "ลงชื่อเข้ากะแล้ว");
    props.onSuccess(saved.data.provisionalDeviation === true);
  }

  return (
    <>
      <button type="button" className={props.className} onClick={() => { void submit(); }}>{props.label}</button>
      {open ? <RosterDeviationSheet branchCode={props.branchCode} shiftSlot={props.shiftSlot} seats={seats} busy={busy} workDate={props.workDate} alreadyInOtherSlot={alreadyInOtherSlot} extraAuthorizedBranches={extraBranches} onCancel={() => setOpen(false)} onConfirm={(input) => { void submit(input); }} /> : null}
    </>
  );
}
