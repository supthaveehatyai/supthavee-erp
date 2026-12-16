"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ShowcaseRestockList } from "@/components/fnb/showcase-restock-list";
import { cancelShowcaseRestockAction, listBranchZonesAction, listShowcaseMovesAction, saveShowcaseRestockBatchAction } from "@/lib/actions/fnb-store-day";
import { formatFnbDateYYMMDD } from "@/lib/fnb/date-format";
import { compareDisplayFamily } from "@/lib/fnb/display-order";
import { addDays } from "@/lib/fnb/stage-progress";
import type { FnbShowcaseMove } from "@/types/fnb";

type RestockItem = {
  id: string;
  short_code: string;
  name_th: string;
  item_category?: string;
  count_uom?: string;
  packs_per_carton?: number;
  carton_uom_label?: string;
  display_sub_group?: string;
  display_walk_order?: number;
  display_shelf_life_days?: number | null;
};

const TABS = [
  { id: "ICE", title: "🍦 ตู้แช่แข็งไอศกรีม & โคน" },
  { id: "BAKERY", title: "🥐 ตู้แช่เบเกอรี่" },
  { id: "MERCH", title: "🎁 ชั้นโชว์ของพรีเมียม" },
] as const;

function subStockButtonLabel(name: string, shortLabel: string): string {
  if (name.includes("ใต้เคาน์เตอร์")) return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || "ใต้เคาน์เตอร์ & ตู้แช่เย็น";
  return shortLabel.trim() || "ใต้เคาน์เตอร์ & ตู้แช่เย็น";
}

function familyOf(item: RestockItem): string {
  const known = item.display_sub_group || "";
  if (["CROISSANT", "PUFF_PIE", "CAKE_MOUSSE", "HANJUKU"].includes(known)) return known;
  return "CAKE_MOUSSE";
}

function isCone(item: RestockItem): boolean {
  return item.short_code === "IC" || item.short_code === "CONE" || item.count_uom === "โคน" || item.item_category === "CONE";
}

export function ShowcaseRestockPanel(props: {
  items: RestockItem[];
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brandLock: string;
  onDone?: () => void;
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("ICE");
  const [places, setPlaces] = useState({ back: "BACKROOM", subStock: "", subLabel: "ใต้เคาน์เตอร์ & ตู้แช่เย็น", warehouse: "WAREHOUSE", front: "FRONT_DISPLAY" });
  const [fromKind, setFromKind] = useState<"BACK" | "SUB_STOCK" | "WAREHOUSE">("BACK");
  const [zonesReady, setZonesReady] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [coneUnit, setConeUnit] = useState<"ROW" | "PIECE">("ROW");
  const [evening, setEvening] = useState(false);
  const [moves, setMoves] = useState<FnbShowcaseMove[]>([]);
  const [busy, setBusy] = useState(false);

  function reloadMoves() {
    void listShowcaseMovesAction(props.branch, props.workDate, props.actorSource, props.brandLock).then((listed) => setMoves(listed.data));
  }

  useEffect(() => { reloadMoves(); }, [props.branch, props.workDate, props.actorSource, props.brandLock]);
  useEffect(() => {
    void listBranchZonesAction(props.branch).then((loaded) => {
      const back = loaded.data.find((row) => row.zoneType === "BACKROOM" || row.locationCode === "BACKROOM") || loaded.data.find((row) => /หลังร้าน/.test(row.locationNameTh));
      const sub = loaded.data.find((row) => row.zoneType === "SUB_STOCK");
      const warehouse = loaded.data.find((row) => row.zoneType === "WAREHOUSE" || row.locationCode === "WAREHOUSE") || loaded.data.find((row) => /โกดัง|ชั้น 2|ชั้น2/.test(row.locationNameTh));
      const front = loaded.data.find((row) => row.zoneType === "FRONT_DISPLAY" || row.locationCode === "FRONT_DISPLAY") || loaded.data.find((row) => /ตู้โชว์|หน้าร้าน/.test(row.locationNameTh));
      setPlaces({
        back: back?.locationCode || "BACKROOM",
        subStock: sub?.locationCode || "",
        subLabel: sub ? subStockButtonLabel(sub.locationNameTh, sub.shortLabel) : "ใต้เคาน์เตอร์ & ตู้แช่เย็น",
        warehouse: warehouse?.locationCode || "WAREHOUSE",
        front: front?.locationCode || "FRONT_DISPLAY",
      });
      setFromKind("BACK");
      setZonesReady(true);
    });
  }, [props.branch]);

  const ice = props.items.filter((item) => item.item_category === "ICE_CREAM" || item.item_category === "CONE" || isCone(item));
  const bakery = props.items.filter((item) => item.item_category === "BAKERY_FROZEN").slice().sort((left, right) => compareDisplayFamily(
    { family: familyOf(left), walk: left.display_walk_order ?? 0, name: left.name_th },
    { family: familyOf(right), walk: right.display_walk_order ?? 0, name: right.name_th },
  ));
  const merch = props.items.filter((item) => item.item_category === "MERCHANDISE");
  const rows = tab === "ICE" ? ice : tab === "BAKERY" ? bakery : merch;

  function piecesOf(item: RestockItem): number {
    const typed = qty[item.id] ?? 0;
    return isCone(item) && coneUnit === "ROW" ? typed * 20 : typed;
  }
  const chosen = props.items.filter((item) => piecesOf(item) > 0);

  function bump(id: string, delta: number) {
    setQty((current) => ({ ...current, [id]: Math.max(0, (current[id] ?? 0) + delta) }));
  }

  function typeQty(id: string, raw: string) {
    const digits = raw.replace(/[^\d]/g, "");
    setQty((current) => ({ ...current, [id]: digits === "" ? 0 : Math.max(0, Math.trunc(Number(digits) || 0)) }));
  }

  function switchCone(next: "ROW" | "PIECE") {
    if (next === coneUnit) return;
    setQty((current) => {
      const copy = { ...current };
      for (const item of ice.filter(isCone)) {
        const typed = copy[item.id] ?? 0;
        copy[item.id] = next === "PIECE" ? typed * 20 : Math.round(typed / 20);
      }
      return copy;
    });
    setConeUnit(next);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1 text-sm ${fromKind === "BACK" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFromKind("BACK")}>📦 คลังสต็อกหลังร้าน</button>
        {places.subStock ? <button type="button" className={`rounded-full px-3 py-1 text-sm ${fromKind === "SUB_STOCK" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFromKind("SUB_STOCK")}>🧊 {places.subLabel}</button> : null}
        <button type="button" className={`rounded-full px-3 py-1 text-sm ${fromKind === "WAREHOUSE" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFromKind("WAREHOUSE")}>🏢 ชั้น 2 และ โกดัง</button>
        <span className="self-center text-xs text-slate-500">→ 🏪 ตู้แช่ / ชั้นโชว์หน้าร้าน</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {TABS.map((item) => <button key={item.id} type="button" className={`rounded-full px-3 py-1 text-sm ${tab === item.id ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTab(item.id)}>{item.title}</button>)}
      </div>
      {tab === "ICE" ? (
        <div className="flex flex-wrap gap-2 text-sm">
          <span>หน่วยโคนกรอบ</span>
          <button type="button" className={`rounded-full px-3 py-1 ${coneUnit === "ROW" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => switchCone("ROW")}>แถว (20 โคน)</button>
          <button type="button" className={`rounded-full px-3 py-1 ${coneUnit === "PIECE" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => switchCone("PIECE")}>โคน</button>
        </div>
      ) : null}
      {tab === "BAKERY" ? (
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={evening} onChange={(event) => setEvening(event.target.checked)} />🌙 เติมช่วงเย็นเตรียมขายพรุ่งนี้ (นับพรุ่งนี้เป็นวันที่ 1)</label>
      ) : null}
      {rows.map((item) => {
        const life = item.display_shelf_life_days && item.display_shelf_life_days > 0 ? item.display_shelf_life_days : 4;
        const start = evening ? addDays(props.workDate, 1) : props.workDate;
        const scoop = item.item_category === "ICE_CREAM" && !isCone(item);
        const unitLabel = scoop ? "กล่อง" : isCone(item) ? (coneUnit === "ROW" ? "แถว" : "โคน") : item.item_category === "BAKERY_FROZEN" ? (item.count_uom === "กล่อง" ? "กล่อง" : "ชิ้น") : (item.count_uom || "ชิ้น");
        const packSize = tab === "BAKERY" && (item.packs_per_carton ?? 0) >= 2 ? item.packs_per_carton ?? 0 : 0;
        const packLabel = item.carton_uom_label || "แพ็ค";
        return (
          <div key={item.id} className="flex items-center gap-2 rounded-lg bg-slate-50 px-2 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-base font-bold leading-snug text-slate-900">{item.name_th}</p>
              <p className="text-xs font-mono text-slate-500">{item.short_code} · เบิกเป็น {unitLabel}{packSize >= 2 ? ` (1 ${packLabel} = ${packSize} ${unitLabel})` : ""}</p>
              {scoop ? <p className="text-xs text-slate-500">ย้ายเข้าตู้หน้าร้านเตรียมตักขาย · คุมวันหมดอายุตามล็อตข้างกล่องปกติ</p> : null}
              {tab === "BAKERY" ? <p className="text-xs text-slate-500">สติ๊กเกอร์หมด {formatFnbDateYYMMDD(addDays(start, life - 1))}</p> : null}
            </div>
            <span className="flex items-center gap-1">
              <button type="button" className="h-10 w-10 rounded-lg border text-base" onClick={() => bump(item.id, -1)}>-</button>
              <input type="text" inputMode="numeric" className="h-10 w-14 rounded-lg border text-center text-base font-semibold tabular-nums" value={String(qty[item.id] ?? 0)} onChange={(event) => typeQty(item.id, event.target.value)} />
              <button type="button" className="h-10 w-10 rounded-lg border text-base" onClick={() => bump(item.id, 1)}>+</button>
              {packSize >= 2 ? <button type="button" className="h-10 rounded-lg border px-2 text-xs leading-tight" onClick={() => bump(item.id, packSize)}>+{packSize}<span className="block">+1 {packLabel}</span></button> : null}
            </span>
          </div>
        );
      })}
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy || !zonesReady || chosen.length === 0} onClick={() => {
        setBusy(true);
        void saveShowcaseRestockBatchAction({
          branchCode: props.branch,
          workDate: props.workDate,
          fromLocationCode: fromKind === "WAREHOUSE" ? places.warehouse : fromKind === "SUB_STOCK" && places.subStock ? places.subStock : places.back,
          toLocationCode: places.front,
          actorSource: props.actorSource,
          brandLock: props.brandLock,
          eveningForTomorrow: tab === "BAKERY" && evening,
          lines: chosen.map((item) => ({ itemId: item.id, qty: piecesOf(item) })),
        }).then((saved) => {
          setBusy(false);
          if (saved.error || !saved.data.ok) toast.error(saved.error || "บันทึกเบิกเติมไม่สำเร็จ");
          else {
            toast.success(`บันทึกเบิกเติมตู้หน้าร้าน ${saved.data.saved} รายการ`);
            setQty({});
            reloadMoves();
            props.onDone?.();
          }
        });
      }}>{busy ? "กำลังบันทึก..." : `📦 บันทึกเบิกเติมตู้หน้าร้าน (${chosen.length} รายการ)`}</button>
      <div>
        <h4 className="font-semibold">รายการเบิกเติมตู้หน้าร้านวันนี้</h4>
        <ShowcaseRestockList rows={moves} onCancel={(row) => {
          const reason = window.prompt("สาเหตุที่ยกเลิกรายการเบิกเติม", "");
          if (!reason || reason.trim().length < 3) { toast.error("ระบุสาเหตุสั้นๆ"); return; }
          void cancelShowcaseRestockAction({ transferId: row.id, reason, actorSource: props.actorSource, brandLock: props.brandLock }).then((saved) => {
            if (saved.error || !saved.data.ok) toast.error(saved.error || "ยกเลิกรายการไม่สำเร็จ");
            else { toast.success("ยกเลิกรายการเบิกเติมแล้ว"); reloadMoves(); props.onDone?.(); }
          });
        }} />
      </div>
    </div>
  );
}
