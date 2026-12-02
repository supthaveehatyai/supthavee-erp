"use client";

import { useState } from "react";
import { toast } from "sonner";
import { listBranchZonesAction, replenishZoneAction } from "@/lib/actions/fnb-store-day";

export function WarehouseToBackroomButton(props: { branch: string; brand: string; actorSource: "desktop" | "liff"; items: { id: string; code: string; name: string; uom: string }[] }) {
  const [open, setOpen] = useState(false);
  const [itemId, setItemId] = useState(props.items[0]?.id || "");
  const [qty, setQty] = useState("");
  const [busy, setBusy] = useState(false);
  const item = props.items.find((row) => row.id === itemId) || props.items[0];
  return (
    <>
      <button type="button" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold" onClick={() => setOpen(true)}>🔽 ย้ายของ ชั้น 2 → หลังร้าน</button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(false)}>
          <form className="w-full max-w-md space-y-3 rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            if (!item || busy) return;
            setBusy(true);
            void listBranchZonesAction(props.branch).then(async (loaded) => {
              const warehouse = loaded.data.find((row) => row.zoneType === "WAREHOUSE");
              const backroom = loaded.data.find((row) => row.zoneType === "BACKROOM");
              if (!warehouse || !backroom) {
                setBusy(false);
                toast.error(loaded.error || "ไม่พบคลังชั้น 2 หรือคลังหลังร้าน");
                return;
              }
              const saved = await replenishZoneAction({
                branchCode: props.branch,
                workDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()),
                fromLocationCode: warehouse.locationCode,
                toLocationCode: backroom.locationCode,
                itemId: item.id,
                qty: Number(qty),
                actorSource: props.actorSource,
                brandLock: props.brand,
                notes: "ย้ายชั้น 2 ไปหลังร้าน",
                eveningForTomorrow: false,
              });
              setBusy(false);
              if (saved.error || !saved.data.ok) toast.error(saved.error || "ย้ายของไม่สำเร็จ");
              else { toast.success("ย้ายของจากชั้น 2 ไปหลังร้านแล้ว"); setOpen(false); setQty(""); }
            });
          }}>
            <p className="font-semibold">ย้ายของจากชั้น 2/โกดัง ไปคลังหลังร้าน</p>
            <select className="h-10 w-full rounded-md border px-2" value={item?.id || ""} onChange={(event) => setItemId(event.target.value)}>{props.items.map((row) => <option key={row.id} value={row.id}>{row.code} {row.name}</option>)}</select>
            <input className="h-10 w-full rounded-md border px-2" inputMode="decimal" placeholder={`จำนวน (${item?.uom || "ชิ้น"})`} value={qty} onChange={(event) => setQty(event.target.value)} />
            <div className="flex gap-2">
              <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={busy}>ยืนยันย้าย</button>
              <button type="button" className="text-sm underline" onClick={() => setOpen(false)}>ปิด</button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
