"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listBranchZonesAction, replenishZoneAction } from "@/lib/actions/fnb-store-day";
import { listZoneCountDeskAction } from "@/lib/actions/fnb-zone-uom";
import { locationShortLabel } from "@/lib/utils/fnb-location-label";

type StorePlace = { code: string; name: string };

export function WarehouseToBackroomButton(props: {
  branch: string;
  brand: string;
  actorSource: "desktop" | "liff";
  items: { id: string; code: string; name: string; uom: string; packsPerCarton?: number; cartonLabel?: string }[];
  onMoved?: (itemId: string, detail?: { qty: number; fromLocationCode: string; toLocationCode: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [itemId, setItemId] = useState(props.items[0]?.id || "");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("");
  const [places, setPlaces] = useState<StorePlace[]>([]);
  const [fromCode, setFromCode] = useState("");
  const [toCode, setToCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [packs, setPacks] = useState<{ itemId: string; label: string; multiplier: number }[]>([]);
  const filtered = props.items.filter((row) => `${row.code} ${row.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  const item = props.items.find((row) => row.id === itemId) || filtered[0] || props.items[0];
  const baseUom = item?.uom || "ชิ้น";
  const cartonQty = item?.packsPerCarton || 0;
  const cartonName = item?.cartonLabel || "ลัง";
  const carton = cartonQty >= 2 ? [{ label: `${cartonName} (${cartonQty} ${baseUom})`, multiplier: cartonQty }] : [];
  const units = [{ label: baseUom, multiplier: 1 }, ...carton, ...packs.filter((row) => row.itemId === item?.id && row.multiplier > 1)].filter((row, index, list) => list.findIndex((other) => other.label === row.label || (other.multiplier === row.multiplier && row.multiplier > 1 && other.label.includes(String(row.multiplier)))) === index);
  const chosen = units.find((row) => row.label === unit) || units[0];
  useEffect(() => {
    if (!open) return;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    void listZoneCountDeskAction(props.branch, day).then((loaded) => {
      setPacks(loaded.data.conversions.map((row) => ({ itemId: row.itemId, label: row.label, multiplier: row.multiplier || 1 })));
    });
    void listBranchZonesAction(props.branch).then((loaded) => {
      const rows = (loaded.data ?? []).map((row) => ({ code: row.locationCode, name: locationShortLabel(row.locationCode, row.locationNameTh, row.shortLabel) }));
      const warehouse = loaded.data?.find((row) => row.zoneType === "WAREHOUSE")?.locationCode || rows[0]?.code || "";
      const backroom = loaded.data?.find((row) => row.zoneType === "BACKROOM")?.locationCode || rows.find((row) => row.code !== warehouse)?.code || "";
      setPlaces(rows);
      setFromCode(warehouse);
      setToCode(backroom && backroom !== warehouse ? backroom : rows.find((row) => row.code !== warehouse)?.code || "");
    });
  }, [open, props.branch]);
  useEffect(() => { setUnit(baseUom); }, [item?.id, baseUom]);
  useEffect(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return;
    const hits = props.items.filter((row) => `${row.code} ${row.name}`.toLowerCase().includes(needle));
    if (hits.length > 0 && !hits.some((row) => row.id === itemId)) setItemId(hits[0].id);
  }, [query, itemId, props.items]);
  return (
    <>
      <button type="button" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold" onClick={() => setOpen(true)}>🔁 ย้ายของในร้าน</button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(false)}>
          <form className="w-full max-w-md space-y-3 rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            if (!item || busy) return;
            const factor = chosen?.multiplier || 1;
            const typedQty = Number(qty) || 0;
            const baseQty = typedQty * factor;
            if (baseQty <= 0) { toast.error("กรอกจำนวนที่ย้าย"); return; }
            const from = places.find((row) => row.code === fromCode);
            const to = places.find((row) => row.code === toCode);
            if (!from || !to || from.code === to.code) { toast.error("เลือกคลังต้นทางและคลังปลายทางคนละจุด"); return; }
            const note = `ย้าย ${from.name} ไป ${to.name}`;
            setBusy(true);
            void replenishZoneAction({
              branchCode: props.branch,
              workDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()),
              fromLocationCode: from.code,
              toLocationCode: to.code,
              itemId: item.id,
              qty: baseQty,
              actorSource: props.actorSource,
              brandLock: props.brand,
              notes: note,
              eveningForTomorrow: false,
            }).then((saved) => {
              setBusy(false);
              if (saved.error || !saved.data.ok) toast.error(saved.error || "ย้ายของไม่สำเร็จ");
              else {
                toast.success(`${note}แล้ว ${typedQty} ${chosen?.label || baseUom} = ${baseQty} ${baseUom}`);
                props.onMoved?.(item.id, { qty: baseQty, fromLocationCode: from.code, toLocationCode: to.code });
                setOpen(false);
                setQty("");
              }
            });
          }}>
            <p className="font-semibold">ย้ายของระหว่างคลังในร้าน</p>
            <div className="space-y-2 text-sm">
              <p className="text-xs font-semibold text-slate-500">จากคลังต้นทาง</p>
              <div className="flex flex-wrap gap-2">
                {places.map((row) => <button key={`from-${row.code}`} type="button" className={`rounded-full px-3 py-1 ${fromCode === row.code ? "bg-slate-900 text-white" : "bg-slate-100"} disabled:opacity-40`} disabled={row.code === toCode} onClick={() => setFromCode(row.code)}>{row.name}</button>)}
              </div>
              <p className="text-xs font-semibold text-slate-500">ไปคลังปลายทาง</p>
              <div className="flex flex-wrap gap-2">
                {places.map((row) => <button key={`to-${row.code}`} type="button" className={`rounded-full px-3 py-1 ${toCode === row.code ? "bg-slate-900 text-white" : "bg-slate-100"} disabled:opacity-40`} disabled={row.code === fromCode} onClick={() => setToCode(row.code)}>{row.name}</button>)}
              </div>
            </div>
            <input className="h-10 w-full rounded-md border px-2" placeholder="🔍 พิมพ์ค้นหารหัส เช่น CJ หรือชื่อสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
            <select className="h-10 w-full rounded-md border px-2" value={item?.id || ""} onChange={(event) => setItemId(event.target.value)}>{(filtered.length ? filtered : props.items).map((row) => <option key={row.id} value={row.id}>{row.code} {row.name}</option>)}</select>
            <div className="flex gap-2">
              <input className="h-10 min-w-0 flex-1 rounded-md border px-2" inputMode="decimal" placeholder="จำนวน" value={qty} onChange={(event) => setQty(event.target.value)} />
              <select className="h-10 rounded-md border px-2" value={chosen?.label || ""} onChange={(event) => setUnit(event.target.value)}>{units.map((row) => <option key={row.label} value={row.label}>{row.label}{row.multiplier > 1 && !row.label.includes("×") && !row.label.includes("(") ? ` ×${row.multiplier}` : ""}</option>)}</select>
            </div>
            {(Number(qty) || 0) > 0 && (chosen?.multiplier || 1) > 1 ? <p className="rounded-md bg-sky-50 px-2 py-1 text-sm text-sky-950">สรุปย้ายออก: {Number(qty) || 0} {chosen?.label} = {(Number(qty) || 0) * (chosen?.multiplier || 1)} {baseUom}</p> : null}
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
