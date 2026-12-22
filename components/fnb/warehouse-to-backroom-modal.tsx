"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { getItemZoneBalancesForMoveAction, listBranchZonesAction, replenishZoneAction } from "@/lib/actions/fnb-store-day";
import { listZoneCountDeskAction } from "@/lib/actions/fnb-zone-uom";
import { listBranchStockVoidStatusesAction } from "@/lib/actions/fnb-stock-voids";
import { StockVoidRequestModal } from "@/components/fnb/stock-void-request-modal";
import { locationShortLabel } from "@/lib/utils/fnb-location-label";

type MoveItem = { id: string; code: string; name: string; uom: string; packsPerCarton?: number; cartonLabel?: string };
type StorePlace = { code: string; name: string; zoneType: string };
type TodayMove = { id: string; itemCode: string; itemName: string; fromZoneName: string; toZoneName: string; qty: number; uom: string; staffName: string; at: string };

function bangkokDay(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function clockOf(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(date);
}

export function WarehouseToBackroomButton(props: {
  branch: string;
  brand: string;
  actorSource: "desktop" | "liff";
  items: { id: string; code: string; name: string; uom: string; packsPerCarton?: number; cartonLabel?: string }[];
  onMoved?: (itemId: string, detail?: { qty: number; fromLocationCode: string; toLocationCode: string }) => void;
  buttonLabel?: string;
  buttonClassName?: string;
  showTodayHistory?: boolean;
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
  const [deskItems, setDeskItems] = useState<MoveItem[]>([]);
  const [todayMoves, setTodayMoves] = useState<TodayMove[]>([]);
  const [voids, setVoids] = useState<{ targetId: string; status: string }[]>([]);
  const [voidMove, setVoidMove] = useState<TodayMove | null>(null);
  const [balances, setBalances] = useState<Record<string, number>>({});
  const [balanceUom, setBalanceUom] = useState("");
  const [balanceReady, setBalanceReady] = useState(false);
  const catalog = props.items.length > 0 ? props.items : deskItems;
  const filtered = catalog.filter((row) => `${row.code} ${row.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  const item = catalog.find((row) => row.id === itemId) || filtered[0] || catalog[0];
  const baseUom = item?.uom || "ชิ้น";
  const cartonQty = item?.packsPerCarton || 0;
  const cartonName = item?.cartonLabel || "ลัง";
  const carton = cartonQty >= 2 ? [{ label: `${cartonName} (${cartonQty} ${baseUom})`, multiplier: cartonQty }] : [];
  const units = [{ label: baseUom, multiplier: 1 }, ...carton, ...packs.filter((row) => row.itemId === item?.id && row.multiplier > 1)].filter((row, index, list) => list.findIndex((other) => other.label === row.label || (other.multiplier === row.multiplier && row.multiplier > 1 && other.label.includes(String(row.multiplier)))) === index);
  const chosen = units.find((row) => row.label === unit) || units[0];
  const back = places.find((row) => row.zoneType === "BACKROOM");
  const subStock = places.find((row) => row.zoneType === "SUB_STOCK");
  const warehouse = places.find((row) => row.zoneType === "WAREHOUSE");
  const workDate = bangkokDay();
  function reloadHistory() {
    void listZoneCountDeskAction(props.branch, workDate).then((loaded) => {
      setTodayMoves(loaded.data.todayMoves);
      if (props.items.length === 0) {
        setDeskItems(loaded.data.items.map((row) => ({ id: row.id, code: row.code, name: row.name, uom: row.countUom, packsPerCarton: row.packsPerCarton, cartonLabel: row.cartonUomLabel })));
      }
    });
    void listBranchStockVoidStatusesAction(props.branch, workDate).then((loaded) => setVoids((loaded.data ?? []).map((row) => ({ targetId: row.targetId, status: row.status }))));
  }
  useEffect(() => {
    if (!props.showTodayHistory) return;
    reloadHistory();
  }, [props.branch, props.showTodayHistory, props.items.length]);
  useEffect(() => {
    if (!open) return;
    const day = bangkokDay();
    void listZoneCountDeskAction(props.branch, day).then((loaded) => {
      setPacks(loaded.data.conversions.map((row) => ({ itemId: row.itemId, label: row.label, multiplier: row.multiplier || 1 })));
      setTodayMoves(loaded.data.todayMoves);
      if (props.items.length === 0) {
        const nextItems = loaded.data.items.map((row) => ({ id: row.id, code: row.code, name: row.name, uom: row.countUom, packsPerCarton: row.packsPerCarton, cartonLabel: row.cartonUomLabel }));
        setDeskItems(nextItems);
        setItemId((current) => current || nextItems[0]?.id || "");
      }
    });
    void listBranchZonesAction(props.branch).then((loaded) => {
      const rows = (loaded.data ?? []).filter((row) => row.zoneType !== "FRONT_DISPLAY").map((row) => ({ code: row.locationCode, name: locationShortLabel(row.locationCode, row.locationNameTh, row.shortLabel), zoneType: row.zoneType }));
      const backroom = rows.find((row) => row.zoneType === "BACKROOM")?.code || "";
      const sub = rows.find((row) => row.zoneType === "SUB_STOCK")?.code || "";
      const warehouseCode = rows.find((row) => row.zoneType === "WAREHOUSE")?.code || "";
      setPlaces(rows);
      if (sub && backroom) {
        setFromCode(backroom);
        setToCode(sub);
      } else {
        setFromCode(warehouseCode || rows[0]?.code || "");
        setToCode(backroom && backroom !== warehouseCode ? backroom : rows.find((row) => row.code !== warehouseCode)?.code || "");
      }
    });
  }, [open, props.branch, props.items.length]);
  useEffect(() => { setUnit(baseUom); }, [item?.id, baseUom]);
  useEffect(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return;
    const hits = catalog.filter((row) => `${row.code} ${row.name}`.toLowerCase().includes(needle));
    if (hits.length > 0 && !hits.some((row) => row.id === itemId)) setItemId(hits[0].id);
  }, [query, itemId, catalog]);
  useEffect(() => {
    if (!open || !item?.id) {
      setBalances({});
      setBalanceUom("");
      setBalanceReady(false);
      return;
    }
    setBalanceReady(false);
    void getItemZoneBalancesForMoveAction(props.branch, item.id).then((loaded) => {
      setBalances(loaded.data.balances);
      setBalanceUom(loaded.data.uom);
      setBalanceReady(true);
    });
  }, [open, props.branch, item?.id]);
  const balanceText = places.map((row) => `${row.name} ${balances[row.code] ?? 0} ${balanceUom || baseUom}`).join(" · ");
  const typedNum = Number(qty) || 0;
  const plannedBaseQty = typedNum * (chosen?.multiplier || 1);
  const sourceAvail = balances[fromCode] ?? 0;
  const insufficientSource = balanceReady && Boolean(fromCode) && plannedBaseQty > 0 && plannedBaseQty > sourceAvail + 0.001;
  const insufficientNote = `⚠️ คลัง "${places.find((row) => row.code === fromCode)?.name || fromCode}" มียอดในระบบ ${sourceAvail} ${balanceUom || baseUom} ไม่พอย้าย ${plannedBaseQty} ${baseUom} (กรุณาเช็กคลังต้นทาง หรือบันทึกรับของ/นับสต็อกก่อนย้าย)`;
  return (
    <>
      <button type="button" className={props.buttonClassName || "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"} onClick={() => setOpen(true)}>{props.buttonLabel || "🔁 ย้ายของในร้าน"}</button>
      {props.showTodayHistory ? (
        <article className="mt-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">
          <p className="font-semibold">📋 ประวัติย้ายของระหว่างคลังในร้านวันนี้ ({todayMoves.length} รายการ)</p>
          {todayMoves.length === 0 ? <p className="text-xs text-sky-800">ยังไม่มียอดย้ายในวันนี้</p> : todayMoves.slice(0, 12).map((move) => (
            <p key={move.id} className="mt-1 flex flex-wrap items-center gap-2 text-xs leading-5">
              <span>{clockOf(move.at)} · {move.staffName || "พนักงาน"} · {move.itemCode} {move.itemName} {move.qty} {move.uom} · {move.fromZoneName} ➡️ {move.toZoneName}</span>
              {voids.some((row) => row.targetId === move.id && row.status === "PENDING_APPROVAL") ? <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-950">⏳ รออนุมัติยกเลิก</span> : <button type="button" className="rounded-md border border-red-300 bg-white px-2 py-0.5 text-red-700" onClick={() => setVoidMove(move)}>[ 🚫 ขอยกเลิก ]</button>}
            </p>
          ))}
        </article>
      ) : null}
      {voidMove ? <StockVoidRequestModal open branch={props.branch} brand={props.brand} workDate={workDate} targetType="INTERNAL_ZONE_TRANSFER" targetId={voidMove.id} itemLabel={`${voidMove.itemCode} ${voidMove.itemName}`} movementDetail={`${voidMove.qty} ${voidMove.uom} · ${voidMove.fromZoneName} ➡️ ${voidMove.toZoneName}`} onClose={() => setVoidMove(null)} onDone={() => { setVoidMove(null); reloadHistory(); }} /> : null}
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(false)}>
          <form className="max-h-[90vh] w-full max-w-md space-y-3 overflow-y-auto rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            if (!item || busy) return;
            const factor = chosen?.multiplier || 1;
            const typedQty = Number(qty) || 0;
            const baseQty = typedQty * factor;
            if (baseQty <= 0) { toast.error("กรอกจำนวนที่ย้าย"); return; }
            if (insufficientSource) { toast.error(insufficientNote); return; }
            const from = places.find((row) => row.code === fromCode);
            const to = places.find((row) => row.code === toCode);
            if (!from || !to || from.code === to.code) { toast.error("เลือกคลังต้นทางและคลังปลายทางคนละจุด"); return; }
            const note = `ย้าย ${from.name} ไป ${to.name}`;
            setBusy(true);
            void replenishZoneAction({
              branchCode: props.branch,
              workDate: bangkokDay(),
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
                if (props.showTodayHistory) reloadHistory();
                void getItemZoneBalancesForMoveAction(props.branch, item.id).then((loaded) => {
                  setBalances(loaded.data.balances);
                  setBalanceUom(loaded.data.uom);
                  setBalanceReady(true);
                });
                setOpen(false);
                setQty("");
              }
            });
          }}>
            <p className="font-semibold">ย้ายของระหว่างคลังในร้าน</p>
            <div className="flex flex-wrap gap-2">
              {back && subStock ? <button type="button" className={`rounded-full px-3 py-1 text-xs ${fromCode === back.code && toCode === subStock.code ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => { setFromCode(back.code); setToCode(subStock.code); }}>📦 ด้านหลัง ➡️ 🧊 ใต้เคาน์เตอร์</button> : null}
              {warehouse && back ? <button type="button" className={`rounded-full px-3 py-1 text-xs ${fromCode === warehouse.code && toCode === back.code ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => { setFromCode(warehouse.code); setToCode(back.code); }}>🏢 ชั้น 2/โกดัง ➡️ 📦 ด้านหลัง</button> : null}
              {warehouse && subStock ? <button type="button" className={`rounded-full px-3 py-1 text-xs ${fromCode === warehouse.code && toCode === subStock.code ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => { setFromCode(warehouse.code); setToCode(subStock.code); }}>🏢 ชั้น 2/โกดัง ➡️ 🧊 ใต้เคาน์เตอร์</button> : null}
            </div>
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
            <select className="h-10 w-full rounded-md border px-2" value={item?.id || ""} onChange={(event) => setItemId(event.target.value)}>{(filtered.length ? filtered : catalog).map((row) => <option key={row.id} value={row.id}>{row.code} {row.name}</option>)}</select>
            {item ? <p className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-700">📦 ยอดในคลังตอนนี้: {balanceText || "กำลังอ่านยอด"}</p> : null}
            <div className="flex gap-2">
              <input className="h-10 min-w-0 flex-1 rounded-md border px-2" inputMode="decimal" placeholder="จำนวน" value={qty} onChange={(event) => setQty(event.target.value)} />
              <select className="h-10 rounded-md border px-2" value={chosen?.label || ""} onChange={(event) => setUnit(event.target.value)}>{units.map((row) => <option key={row.label} value={row.label}>{row.label}{row.multiplier > 1 && !row.label.includes("×") && !row.label.includes("(") ? ` ×${row.multiplier}` : ""}</option>)}</select>
            </div>
            {(Number(qty) || 0) > 0 && (chosen?.multiplier || 1) > 1 ? <p className="rounded-md bg-sky-50 px-2 py-1 text-sm text-sky-950">สรุปย้ายออก: {Number(qty) || 0} {chosen?.label} = {(Number(qty) || 0) * (chosen?.multiplier || 1)} {baseUom}</p> : null}
            {insufficientSource ? <p className="rounded-md bg-red-50 px-2 py-1 text-sm text-red-800">{insufficientNote}</p> : null}
            <p className="text-xs leading-snug text-slate-500">💡 สำหรับย้ายของที่ &quot;ยังไม่แกะซีล&quot; ระหว่างคลังเก็บ · หากแกะฝาเปิดใช้ชงบนบาร์ให้กดเมนู &quot;เบิกเปิดขึ้นบาร์&quot;</p>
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
