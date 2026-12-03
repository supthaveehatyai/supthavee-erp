"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listBranchZonesAction, replenishZoneAction } from "@/lib/actions/fnb-store-day";
import { listZoneCountDeskAction } from "@/lib/actions/fnb-zone-uom";

type Direction = "WH_TO_BACK" | "BACK_TO_FRONT";

export function WarehouseToBackroomButton(props: {
  branch: string;
  brand: string;
  actorSource: "desktop" | "liff";
  items: { id: string; code: string; name: string; uom: string }[];
  onMoved?: (itemId: string, detail?: { qty: number; fromLocationCode: string; toLocationCode: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [itemId, setItemId] = useState(props.items[0]?.id || "");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("");
  const [direction, setDirection] = useState<Direction>("WH_TO_BACK");
  const [busy, setBusy] = useState(false);
  const [packs, setPacks] = useState<{ itemId: string; label: string; multiplier: number }[]>([]);
  const item = props.items.find((row) => row.id === itemId) || props.items[0];
  const units = [{ label: item?.uom || "ชิ้น", multiplier: 1 }, ...packs.filter((row) => row.itemId === item?.id && row.label && row.label !== (item?.uom || "ชิ้น"))];
  const chosen = units.find((row) => row.label === unit) || units[0];
  useEffect(() => {
    if (!open) return;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    void listZoneCountDeskAction(props.branch, day).then((loaded) => {
      setPacks(loaded.data.conversions.map((row) => ({ itemId: row.itemId, label: row.label, multiplier: row.multiplier || 1 })));
    });
  }, [open, props.branch]);
  useEffect(() => { setUnit(item?.uom || "ชิ้น"); }, [item?.id, item?.uom]);
  return (
    <>
      <button type="button" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold" onClick={() => setOpen(true)}>🔁 ย้ายของในร้าน</button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(false)}>
          <form className="w-full max-w-md space-y-3 rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            if (!item || busy) return;
            const factor = chosen?.multiplier || 1;
            const baseQty = (Number(qty) || 0) * factor;
            if (baseQty <= 0) { toast.error("กรอกจำนวนที่ย้าย"); return; }
            setBusy(true);
            void listBranchZonesAction(props.branch).then(async (loaded) => {
              const warehouse = loaded.data.find((row) => row.zoneType === "WAREHOUSE");
              const backroom = loaded.data.find((row) => row.zoneType === "BACKROOM");
              const front = loaded.data.find((row) => row.zoneType === "FRONT_DISPLAY");
              const from = direction === "WH_TO_BACK" ? warehouse : backroom;
              const to = direction === "WH_TO_BACK" ? backroom : front;
              if (!from || !to) {
                setBusy(false);
                toast.error(loaded.error || "ไม่พบคลังต้นทางหรือคลังปลายทาง");
                return;
              }
              const saved = await replenishZoneAction({
                branchCode: props.branch,
                workDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()),
                fromLocationCode: from.locationCode,
                toLocationCode: to.locationCode,
                itemId: item.id,
                qty: baseQty,
                actorSource: props.actorSource,
                brandLock: props.brand,
                notes: direction === "WH_TO_BACK" ? "ย้ายชั้น 2 ไปหลังร้าน" : "ย้ายหลังร้านไปหน้าบาร์",
                eveningForTomorrow: false,
              });
              setBusy(false);
              if (saved.error || !saved.data.ok) toast.error(saved.error || "ย้ายของไม่สำเร็จ");
              else {
                toast.success(direction === "WH_TO_BACK" ? `ย้ายจากชั้น 2 ไปหลังร้านแล้ว (หักย้ายออก ${baseQty})` : `ย้ายจากหลังร้านไปหน้าบาร์แล้ว (หักย้ายออก ${baseQty})`);
                props.onMoved?.(item.id, { qty: baseQty, fromLocationCode: from.locationCode, toLocationCode: to.locationCode });
                setOpen(false);
                setQty("");
              }
            });
          }}>
            <p className="font-semibold">ย้ายของระหว่างคลังในร้าน</p>
            <div className="flex flex-col gap-2 text-sm">
              <button type="button" className={`rounded-lg px-3 py-2 text-left ${direction === "WH_TO_BACK" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setDirection("WH_TO_BACK")}>🏢 ชั้น 2/โกดัง ➡️ 📦 คลังหลังร้าน</button>
              <button type="button" className={`rounded-lg px-3 py-2 text-left ${direction === "BACK_TO_FRONT" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setDirection("BACK_TO_FRONT")}>📦 คลังหลังร้าน ➡️ 🏪 หน้าบาร์/ตู้โชว์</button>
            </div>
            <select className="h-10 w-full rounded-md border px-2" value={item?.id || ""} onChange={(event) => setItemId(event.target.value)}>{props.items.map((row) => <option key={row.id} value={row.id}>{row.code} {row.name}</option>)}</select>
            <div className="flex gap-2">
              <input className="h-10 min-w-0 flex-1 rounded-md border px-2" inputMode="decimal" placeholder="จำนวน" value={qty} onChange={(event) => setQty(event.target.value)} />
              <select className="h-10 rounded-md border px-2" value={chosen?.label || ""} onChange={(event) => setUnit(event.target.value)}>{units.map((row) => <option key={row.label} value={row.label}>{row.label}{row.multiplier > 1 ? ` ×${row.multiplier}` : ""}</option>)}</select>
            </div>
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
