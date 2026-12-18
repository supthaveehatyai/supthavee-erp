"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FnbPinInput } from "@/components/fnb/fnb-pin-input";
import { cancelBranchShortageAction, getShortageConfirmContextAction, listBranchShortagesAction } from "@/lib/actions/fnb-shortage";

type ShortageRow = { id: string; branchCode: string; targetKey: string; itemId: string; code: string; name: string; reason: string; status: string; mismatch: boolean; stockQty: number; hint: string; reportedBy: string };

export function ShortageCancelButton(props: {
  brand: string;
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  targetCode: string;
  targetKey?: string;
  itemId?: string;
  label?: string;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"FALSE_ALARM" | "RESTOCKED">("FALSE_ALARM");
  const [note, setNote] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [employees, setEmployees] = useState<{ id: string; name: string }[]>([]);
  const [pin, setPin] = useState("");
  const [bypassPin, setBypassPin] = useState(false);
  const [busy, setBusy] = useState(false);
  function openDialog() {
    setOpen(true);
    void getShortageConfirmContextAction({ branchCode: props.branch, brandCode: props.brand, targetCode: props.targetCode, itemId: props.itemId }).then((loaded) => {
      setEmployees((loaded.data?.employees ?? []).map((row) => ({ id: row.id, name: row.name })));
      setEmployeeId(loaded.data?.defaultEmployeeId || "");
      setBypassPin(loaded.data?.bypassPin === true);
    });
  }
  function save() {
    setBusy(true);
    void cancelBranchShortageAction({
      branchCode: props.branch,
      brandCode: props.brand,
      workDate: props.workDate,
      targetCode: props.targetCode,
      targetKey: props.targetKey,
      itemId: props.itemId,
      cancelMode: mode,
      note,
      employeeId,
      pin,
      actorSource: props.actorSource,
    }).then((saved) => {
      setBusy(false);
      if (saved.error || !saved.data.ok) { toast.error(saved.error || "ยกเลิกการแจ้งของหมดไม่สำเร็จ"); return; }
      toast.success(mode === "FALSE_ALARM" ? "ยกเลิกการแจ้งของหมดและกู้สถานะขวดเดิมแล้ว" : "ปิดรายการแจ้งของหมดแล้ว");
      setOpen(false);
      props.onDone();
    });
  }
  return (
    <>
      <button type="button" className="rounded-full border border-red-300 bg-white px-2 py-1 text-xs font-semibold text-red-800" onClick={openDialog}>{props.label || "[ ↩️ ยกเลิกแจ้งของหมด / แก้ไข ]"}</button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center" onClick={() => setOpen(false)}>
          <div className="w-full max-w-lg space-y-3 rounded-2xl bg-white p-4 text-sm" onClick={(event) => event.stopPropagation()}>
            <h3 className="font-bold">ยกเลิกการแจ้งของหมด</h3>
            <button type="button" className={`w-full rounded-md px-3 py-2 text-left ${mode === "FALSE_ALARM" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("FALSE_ALARM")}>1. เผลอกดผิด — มีของใช้งานปกติ (กู้คืนขวดหน้าบาร์เดิม)</button>
            <button type="button" className={`w-full rounded-md px-3 py-2 text-left ${mode === "RESTOCKED" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("RESTOCKED")}>2. พบของในคลัง / ได้รับของเติมแล้ว</button>
            <input className="h-10 w-full rounded-md border px-2" value={note} placeholder="หมายเหตุสั้นๆ" onChange={(event) => setNote(event.target.value)} />
            {bypassPin ? <p className="text-xs text-slate-600">บัญชีผู้จัดการบนเดสก์ท็อปยืนยันได้โดยไม่ต้องกรอก PIN</p> : (
              <>
                <select className="h-10 w-full rounded-md border px-2" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
                  {employees.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
                <FnbPinInput value={pin} onChange={setPin} placeholder="รหัส PIN 6 หลัก" />
              </>
            )}
            <button type="button" className="w-full rounded-md bg-red-700 px-3 py-2 font-semibold text-white disabled:opacity-60" disabled={busy} onClick={save}>{busy ? "กำลังบันทึก..." : "ยืนยันยกเลิกการแจ้งของหมด"}</button>
            <button type="button" className="w-full rounded-md border px-3 py-2" onClick={() => setOpen(false)}>ปิด</button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function ShortageOpsBanner(props: { brand: string; workDate: string; branchCode?: string; actorSource?: "desktop" | "liff"; canDirectCancel?: boolean }) {
  const [rows, setRows] = useState<ShortageRow[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    void listBranchShortagesAction(props.brand, props.workDate).then((listed) => setRows((listed.data ?? []).filter((row) => row.status !== "RESTOCKED_RESOLVED")));
  }, [props.brand, props.workDate, tick]);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2 rounded-xl bg-red-50 p-3 text-sm text-red-950">
      {rows.map((row) => {
        const own = Boolean(props.branchCode) && row.branchCode === props.branchCode;
        const canCancel = own || props.canDirectCancel === true;
        return (
          <p key={row.id || `${row.branchCode}-${row.code}`} className="flex flex-wrap items-center gap-2">
            <span>
              ⚠️ {row.branchCode} ของหมด: {row.code} · {row.name} ({row.reason})
              {row.mismatch ? ` — พนักงานแจ้งของหมด แต่สต็อกในระบบยังมีคงเหลือ ${row.stockQty} หน่วย (โปรดตรวจเช็กของจริงหลังร้าน)` : ""}
              {row.hint ? ` ${row.hint}` : ""}
            </span>
            {canCancel && props.actorSource ? (
              <ShortageCancelButton brand={props.brand} branch={row.branchCode} workDate={props.workDate} actorSource={props.actorSource} targetCode={row.code} targetKey={row.targetKey} itemId={row.itemId} onDone={() => setTick((value) => value + 1)} />
            ) : null}
          </p>
        );
      })}
    </div>
  );
}
