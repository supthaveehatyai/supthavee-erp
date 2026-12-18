"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FnbPinInput } from "@/components/fnb/fnb-pin-input";
import { listBranchVoidApproversAction, requestOrApproveStockVoidAction } from "@/lib/actions/fnb-stock-voids";

const REASONS = ["ย้ายผิดคลัง", "เลือกวัตถุดิบผิดตัว", "กรอกจำนวนผิด", "กดปุ่มซ้ำ"];

export function StockVoidRequestModal(props: {
  open: boolean;
  onClose: () => void;
  branch: string;
  brand?: string;
  workDate: string;
  targetType: "BAR_WIP_BATCH" | "INTERNAL_ZONE_TRANSFER";
  targetId: string;
  itemLabel: string;
  movementDetail: string;
  photoUrl?: string;
  onDone: (summary: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [direct, setDirect] = useState(false);
  const [approvers, setApprovers] = useState<{ userId: string; name: string; roleLabel: string }[]>([]);
  const [pinOpen, setPinOpen] = useState(false);
  const [managerId, setManagerId] = useState("");
  const [pin, setPin] = useState("");
  useEffect(() => {
    if (!props.open) return;
    setReason("");
    setNote("");
    setPin("");
    setPinOpen(false);
    void listBranchVoidApproversAction(props.branch).then((loaded) => {
      setDirect(loaded.data?.viewerCanDirectApprove === true);
      setApprovers(loaded.data?.approvers ?? []);
      setManagerId(loaded.data?.approvers?.[0]?.userId || "");
    });
  }, [props.open, props.branch]);
  if (!props.open) return null;
  const fullReason = [reason, note.trim()].filter(Boolean).join(" — ");
  function submit(manager?: { userId: string; pin: string }) {
    if (fullReason.trim().length < 3) { toast.error("เลือกหรือพิมพ์เหตุผลอย่างน้อย 3 ตัวอักษร"); return; }
    setBusy(true);
    void requestOrApproveStockVoidAction({
      branchCode: props.branch,
      brandCode: props.brand,
      workDate: props.workDate,
      targetType: props.targetType,
      targetId: props.targetId,
      itemLabel: props.itemLabel,
      movementDetail: props.movementDetail,
      photoUrl: props.photoUrl,
      reason: fullReason,
      managerUserId: manager?.userId,
      managerPin: manager?.pin,
    }).then((saved) => {
      setBusy(false);
      if (saved.error || !saved.data.ok) { toast.error(saved.error || "ส่งคำขอยกเลิกไม่สำเร็จ"); return; }
      toast.success(saved.data.summary || (saved.data.mode === "APPROVED" ? "อนุมัติยกเลิกและคืนสต็อกแล้ว" : "ส่งคำขอแล้ว"));
      props.onDone(saved.data.summary);
      props.onClose();
    });
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center" onClick={props.onClose}>
      <div className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-4 text-sm" onClick={(event) => event.stopPropagation()}>
        <h3 className="text-base font-bold text-red-800">ขอยกเลิกรายการและคืนสต็อก</h3>
        <p className="font-semibold">{props.itemLabel}</p>
        <p className="text-slate-700">{props.movementDetail}</p>
        <div className="flex flex-wrap gap-2">
          {REASONS.map((item) => <button key={item} type="button" className={`rounded-full px-3 py-1 text-xs ${reason === item ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setReason(item)}>{item}</button>)}
        </div>
        <input className="h-10 w-full rounded-md border px-3" value={note} placeholder="พิมพ์เหตุผลเพิ่มเติม" onChange={(event) => setNote(event.target.value)} />
        {direct ? (
          <button type="button" className="w-full rounded-md bg-red-700 px-3 py-2 font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => submit()}>{busy ? "กำลังคืนสต็อก..." : "🚨 อนุมัติยกเลิกและคืนสต็อกทันที"}</button>
        ) : (
          <>
            <button type="button" className="w-full rounded-md bg-red-700 px-3 py-2 font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => submit()}>{busy ? "กำลังส่ง..." : "📨 ส่งคำขอยกเลิกให้ผู้จัดการกะ / พี่มะเส็งอนุมัติ"}</button>
            <p className="text-xs text-slate-600">หลังกดส่งคำขอ สามารถคีย์รายการเบิก/ย้ายที่ถูกต้องใหม่ได้ทันที ระบบจะคืนสต็อกใบที่ผิดเมื่อได้รับการอนุมัติ</p>
            <button type="button" className="text-sm font-semibold text-slate-800 underline" onClick={() => setPinOpen((value) => !value)}>🔐 ผู้จัดการกะอยู่หน้าร้าน? กดรหัส PIN 6 หลักอนุมัติคืนสต็อกทันที</button>
            {pinOpen ? (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3">
                <select className="h-10 w-full rounded-md border px-2" value={managerId} onChange={(event) => setManagerId(event.target.value)}>
                  {approvers.length === 0 ? <option value="">ไม่พบผู้จัดการกะของสาขานี้</option> : null}
                  {approvers.map((row) => <option key={row.userId} value={row.userId}>{row.name} · {row.roleLabel}</option>)}
                </select>
                <FnbPinInput value={pin} onChange={setPin} placeholder="รหัส PIN 6 หลัก" />
                <button type="button" className="w-full rounded-md bg-slate-900 px-3 py-2 text-white disabled:opacity-60" disabled={busy || !managerId} onClick={() => submit({ userId: managerId, pin })}>ยืนยัน PIN อนุมัติยกเลิกทันที</button>
              </div>
            ) : null}
          </>
        )}
        <button type="button" className="w-full rounded-md border px-3 py-2" onClick={props.onClose}>ปิด</button>
      </div>
    </div>
  );
}
