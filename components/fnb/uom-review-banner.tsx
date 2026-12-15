"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listUomReviewQueueAction, lockItemUomAction } from "@/lib/actions/fnb-zone-uom";
import { formatFnbDateTimeTH } from "@/lib/utils/fnb-format";

type UomRow = Awaited<ReturnType<typeof listUomReviewQueueAction>>["data"][number];

export function UomReviewBanner(props: { brand: string; admin: boolean }) {
  const [rows, setRows] = useState<UomRow[]>([]);
  const [open, setOpen] = useState(false);
  function reload() {
    void listUomReviewQueueAction(props.brand).then((loaded) => setRows(loaded.data));
  }
  useEffect(() => { reload(); }, [props.brand]);
  const pending = rows.filter((row) => row.status === "PENDING_ADMIN_REVIEW");
  if (pending.length === 0 && !open) return null;
  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
      <button type="button" className="font-semibold" onClick={() => setOpen((value) => !value)}>🔔 รายการตั้งค่า/แก้ไขหน่วยนับจากหน้าร้านรอตรวจสอบ ({pending.length} รายการ)</button>
      {open ? pending.map((row) => (
        <div key={row.id} className="mt-2 rounded-lg bg-white p-2">
          <p>{row.itemLabel} · {row.summary}</p>
          <p className="text-slate-700">🕒 {formatFnbDateTimeTH(row.createdAt)} · ตั้งค่าโดย {row.actor}</p>
          <p className="text-slate-600">เหตุผล: {row.reason}</p>
          {props.admin ? (
            <div className="mt-1 flex gap-2">
              <button type="button" className="rounded-md bg-emerald-700 px-2 py-1 text-xs text-white" onClick={() => { void lockItemUomAction({ itemId: row.itemId, lock: true }).then((saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ล็อกไม่สำเร็จ"); else { toast.success("อนุมัติและล็อกมาตรฐานแล้ว"); reload(); } }); }}>✅ อนุมัติและล็อกมาตรฐาน</button>
              <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => { void lockItemUomAction({ itemId: row.itemId, lock: false }).then((saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ปลดล็อกไม่สำเร็จ"); else { toast.success("ปลดล็อกให้แก้ไขแล้ว"); reload(); } }); }}>🔓 ปลดล็อกให้แก้ไข</button>
            </div>
          ) : null}
        </div>
      )) : null}
    </section>
  );
}
