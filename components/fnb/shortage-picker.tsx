"use client";

import { useState } from "react";
import { toast } from "sonner";
import { FnbPinInput } from "@/components/fnb/fnb-pin-input";
import { getShortageConfirmContextAction, reportBranchShortageAction } from "@/lib/actions/fnb-shortage";
import { FNB_SHORTAGE_REASONS } from "@/lib/fnb/shortage-labels";

export function FranchisePauseBanner({ note }: { note?: string }) {
  return <p className="rounded-md bg-amber-100 px-2 py-1 text-sm text-amber-950">⏸️ งดเตรียมชั่วคราว (ของขาดจากแฟรนไชส์){note ? ` — ${note}` : ""}</p>;
}

export function ShortageMenuBox({ menus, mismatch, stockQty, hint }: { menus: string[]; mismatch?: boolean; stockQty?: number; hint?: string }) {
  if (menus.length === 0 && !mismatch && !hint) return null;
  return (
    <div className="rounded-md bg-red-50 px-2 py-2 text-sm text-red-950">
      <p className="font-semibold">ไปกดปิดเมนูบน POS / LINE MAN / GrabFood ทันที</p>
      {menus.map((name) => <p key={name}>• {name}</p>)}
      {mismatch ? <p>⚠️ พนักงานแจ้งของหมด แต่สต็อกในระบบยังมีคงเหลือ {stockQty} หน่วย (โปรดตรวจเช็กของจริงหลังร้าน)</p> : null}
      {hint ? <p>{hint}</p> : null}
    </div>
  );
}

export function ShortagePicker(props: {
  branch: string;
  brand: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  section: string;
  targetKey: string;
  itemId?: string;
  code: string;
  name: string;
  label?: string;
  onReported?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState("OUT_OF_BRANCH_STOCK");
  const [note, setNote] = useState("");
  const [menus, setMenus] = useState<string[]>([]);
  const [extra, setExtra] = useState<{ mismatch: boolean; stockQty: number; hint: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [zones, setZones] = useState<{ label: string; qty: number }[]>([]);
  const [affected, setAffected] = useState<string[]>([]);
  const [employees, setEmployees] = useState<{ id: string; name: string; userId: string }[]>([]);
  const [employeeId, setEmployeeId] = useState("");
  const [pin, setPin] = useState("");
  const [bypassPin, setBypassPin] = useState(false);
  function openConfirm() {
    setBusy(true);
    void getShortageConfirmContextAction({ branchCode: props.branch, brandCode: props.brand, targetCode: props.code, itemId: props.itemId }).then((loaded) => {
      setBusy(false);
      if (loaded.error && (loaded.data?.zones.length ?? 0) === 0 && (loaded.data?.employees.length ?? 0) === 0) toast.error(loaded.error);
      setZones(loaded.data?.zones ?? []);
      setAffected(loaded.data?.menus ?? []);
      setEmployees(loaded.data?.employees ?? []);
      setEmployeeId(loaded.data?.defaultEmployeeId || loaded.data?.employees?.[0]?.id || "");
      setBypassPin(loaded.data?.bypassPin === true);
      setPin("");
      setConfirm(true);
    });
  }
  function save() {
    setBusy(true);
    void reportBranchShortageAction({
      branchCode: props.branch,
      brandCode: props.brand,
      workDate: props.workDate,
      sourceSection: props.section,
      targetKey: props.targetKey,
      itemId: props.itemId,
      targetCode: props.code,
      targetName: props.name,
      reason,
      note,
      actorSource: props.actorSource,
      brandLock: props.brand,
      employeeId,
      pin,
    }).then((saved) => {
      setBusy(false);
      if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกของขาดไม่สำเร็จ"); return; }
      setMenus(saved.data.menus);
      setExtra({ mismatch: saved.data.mismatch, stockQty: saved.data.stockQty, hint: saved.data.hint });
      setConfirm(false);
      setOpen(false);
      toast.success("บันทึกของหมดคลังสาขาแล้ว");
      props.onReported?.();
    });
  }
  return (
    <div className="space-y-2">
      <button type="button" className="rounded-full bg-white px-3 py-1 text-sm ring-1 ring-slate-300" onClick={() => setOpen((value) => !value)}>{props.label || "🚫 วัตถุดิบหมดคลังสาขา"}</button>
      {open ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap gap-2">
            {FNB_SHORTAGE_REASONS.map((item) => (
              <button key={item.code} type="button" className={`rounded-full px-3 py-1 text-xs ${reason === item.code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setReason(item.code)}>{item.label}</button>
            ))}
          </div>
          <input className="h-10 rounded-md border px-2 text-sm" value={note} placeholder="หมายเหตุเพิ่มเติม (ไม่บังคับ)" onChange={(event) => setNote(event.target.value)} />
          <button type="button" className="rounded-md bg-red-700 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={openConfirm}>{busy ? "กำลังตรวจสต็อก..." : "ดำเนินการต่อ"}</button>
        </div>
      ) : null}
      {confirm ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center" onClick={() => setConfirm(false)}>
          <div className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-4 text-sm" onClick={(event) => event.stopPropagation()}>
            <p className="text-lg font-bold text-red-800">{props.code} · {props.name}</p>
            <p className="text-base font-semibold">สาขา {props.branch}</p>
            <div className="space-y-1 rounded-lg border p-2">
              <p className="font-semibold">ยอดสต็อกคงเหลือแยกตามคลัง</p>
              {zones.length === 0 ? <p className="text-slate-600">ยังไม่พบจุดเก็บของสาขานี้</p> : zones.map((zone) => (
                <p key={zone.label} className={zone.qty > 0 ? "rounded-md bg-amber-100 px-2 py-1 text-amber-950" : ""}>{zone.label}: {zone.qty.toLocaleString("th-TH")}{zone.qty > 0 ? " — ยังมียอดในระบบ เดินตรวจชั้นวางซ้ำก่อนกดยืนยัน" : ""}</p>
              ))}
            </div>
            <div>
              <p className="font-semibold">เมนูที่ต้องกดปิดบน POS / เดลิเวอรี</p>
              {affected.length === 0 ? <p className="text-slate-600">ยังไม่พบเมนูที่ผูกสูตรนี้</p> : affected.map((name) => <p key={name}>• {name}</p>)}
            </div>
            {bypassPin ? <p className="text-xs text-slate-600">บัญชีผู้จัดการบนเดสก์ท็อปยืนยันได้โดยไม่ต้องกรอก PIN</p> : (
              <>
                <select className="h-10 w-full rounded-md border px-2" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
                  {employees.length === 0 ? <option value="">ไม่พบพนักงานของสาขานี้</option> : null}
                  {employees.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
                <FnbPinInput value={pin} onChange={setPin} placeholder="รหัส PIN 6 หลัก" />
              </>
            )}
            <button type="button" className="w-full rounded-md bg-red-700 px-3 py-2 font-semibold text-white disabled:opacity-60" disabled={busy} onClick={save}>{busy ? "กำลังบันทึก..." : "🚨 ยืนยันแจ้งวัตถุดิบหมดคลัง"}</button>
            <button type="button" className="w-full rounded-md border px-3 py-2" onClick={() => setConfirm(false)}>ปิด</button>
          </div>
        </div>
      ) : null}
      <ShortageMenuBox menus={menus} mismatch={extra?.mismatch} stockQty={extra?.stockQty} hint={extra?.hint} />
    </div>
  );
}
