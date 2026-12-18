"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { emptyExpiryLot, MfdExpiryLotEditor, resolvedExpiry, type ExpiryLotDraft } from "@/components/fnb/mfd-expiry-lot-editor";
import { FnbStockCardSheet } from "@/components/fnb/fnb-stock-card-sheet";
import { getFnbItemStockCardAction, getStaffBranchStockOverviewAction, saveWarehouseExpiryLotsOnlyAction } from "@/lib/actions/fnb-inventory";
import { expiryAlertBadgeMeta, shelfLifeUnit } from "@/lib/utils/fnb-expiry";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";
import { cartonParts, daysUntilBangkok, wholeCount } from "@/lib/utils/fnb-stock-pack";
import type { FnbBranchOption, FnbStockCardMovement, FnbStorageZone } from "@/types/fnb";

type Overview = NonNullable<Awaited<ReturnType<typeof getStaffBranchStockOverviewAction>>["data"]>;
type StockItem = Overview["items"][number];
type Filter = "all" | "stock" | "expiry" | "missing_exp" | "high" | "receipts";

function newestMovements(rows: FnbStockCardMovement[]): FnbStockCardMovement[] {
  return [...rows].reverse().slice(0, 10);
}

function amount(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function movementWhen(raw: string): string {
  const value = (raw || "").trim();
  const be = (year: number) => (year >= 2400 ? year : year + 543);
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(value);
  if (dmy) {
    const clock = dmy[4] ? ` ${dmy[4].padStart(2, "0")}:${dmy[5]} น.` : "";
    return `${dmy[1].padStart(2, "0")}/${dmy[2].padStart(2, "0")}/${be(Number(dmy[3]))}${clock}`;
  }
  const ymd = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/.exec(value);
  if (ymd) {
    const clock = ymd[4] ? ` ${ymd[4]}:${ymd[5]} น.` : "";
    return `${ymd[3]}/${ymd[2]}/${be(Number(ymd[1]))}${clock}`;
  }
  return formatFnbDateTH(value);
}

function flowBits(row: FnbStockCardMovement, countUom: string, recipeUom: string): { text: string; className: string }[] {
  const bits: { text: string; className: string }[] = [];
  if (row.in_count_qty) bits.push({ text: `+${amount(row.in_count_qty)} ${countUom}`, className: "font-semibold text-emerald-700" });
  else if (row.in_recipe_qty) bits.push({ text: `+${amount(row.in_recipe_qty)} ${recipeUom}`, className: "font-semibold text-emerald-700" });
  if (row.out_count_qty) bits.push({ text: `-${amount(row.out_count_qty)} ${countUom}`, className: "font-semibold text-red-700" });
  else if (row.out_recipe_qty) bits.push({ text: `-${amount(row.out_recipe_qty)} ${recipeUom}`, className: "font-semibold text-red-700" });
  return bits;
}

function moveLabel(type: string): string {
  if (type === "GR_IN") return "🚛 รับของเข้า";
  if (type === "TRANSFER_IN" || type === "TRANSFER_OUT") return "🔁 ย้ายคลังในร้าน";
  if (type.startsWith("LOAN_")) return "🤝 ยืม-คืนสาขา";
  if (type === "BAR_ISSUE_OUT") return "🥫 เบิกเปิดขึ้นบาร์";
  if (type === "POS_SALE_OUT") return "🍹 ตัดขายตามสูตร";
  if (type === "NIGHT_WASTE_OUT") return "🗑️ ตัดเสีย/เททิ้ง";
  if (type.includes("ADJ") || type.includes("COUNT")) return "📋 ปรับตามนับจริง";
  return type || "รายการ";
}

function warehouseDates(item: StockItem): string[] {
  return [item.nearestExpiry, ...item.lots.map((lot) => lot.expiry)].filter(Boolean);
}

function missingExpiry(item: StockItem): boolean {
  if (!item.requiresExpiryTracking) return false;
  return item.locations.some((zone) => {
    if (zone.qty <= 0) return false;
    const covered = item.lots.filter((lot) => lot.locationCode === zone.code).reduce((sum, lot) => sum + lot.qty, 0);
    return covered + 0.05 < zone.qty;
  });
}

function draftsFromLots(item: StockItem, locationCode: string): ExpiryLotDraft[] {
  const rows = item.lots.filter((lot) => lot.locationCode === locationCode);
  if (rows.length === 0) return [emptyExpiryLot({ mode: item.defaultDateStampMode, shelfLifeValue: item.shelfLifeValue, shelfLifeUnit: item.shelfLifeUnit })];
  return rows.map((lot) => ({
    entry_mode: lot.mfg ? "MFD" : "EXP",
    mfg_date: lot.mfg,
    stamp_raw: (lot.mfg || lot.expiry).replace(/-/g, ""),
    shelf_life_value: String(item.shelfLifeValue || 12),
    shelf_life_unit: shelfLifeUnit(item.shelfLifeUnit),
    expiry_date: lot.expiry,
    qty: amount(lot.qty),
  }));
}

export function StaffBranchStockView(props: { branches: FnbBranchOption[]; branchCode: string; onOpenUomInspector?: () => void }) {
  const [branch, setBranch] = useState(props.branchCode);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selectedZoneByItem, setSelectedZoneByItem] = useState<Record<string, string>>({});
  const [moveTarget, setMoveTarget] = useState("");
  const [movesByItem, setMovesByItem] = useState<Record<string, FnbStockCardMovement[]>>({});
  const [editor, setEditor] = useState<{ itemId: string; locationCode: string; lots: ExpiryLotDraft[] } | null>(null);
  const [savingLots, setSavingLots] = useState(false);
  const [cardItem, setCardItem] = useState<StockItem | null>(null);
  useEffect(() => { setBranch(props.branchCode); }, [props.branchCode]);
  useEffect(() => {
    if (!branch) return;
    let active = true;
    setError("");
    void getStaffBranchStockOverviewAction(branch).then((loaded) => {
      if (!active) return;
      if (loaded.error) setError(loaded.error);
      setData(loaded.data);
    });
    return () => { active = false; };
  }, [branch, tick]);
  useEffect(() => {
    const [itemId, location] = moveTarget.split("|");
    if (!itemId || !branch) return;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const from = new Date();
    from.setDate(from.getDate() - 120);
    const start = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(from);
    let active = true;
    void getFnbItemStockCardAction({ branch_code: branch, item_id: itemId, location_code: location || "ALL", from_date: start, to_date: today }).then((loaded) => {
      if (!active) return;
      setMovesByItem((current) => ({ ...current, [itemId]: newestMovements(loaded.data?.movements ?? []) }));
    });
    return () => { active = false; };
  }, [moveTarget, branch]);
  function chooseZone(itemId: string, code: string) {
    setSelectedZoneByItem((current) => ({ ...current, [itemId]: code }));
    setMoveTarget(`${itemId}|${code}`);
  }
  async function saveLots(item: StockItem) {
    if (!editor || editor.itemId !== item.itemId) return;
    setSavingLots(true);
    const saved = await saveWarehouseExpiryLotsOnlyAction({
      branchCode: branch,
      locationCode: editor.locationCode,
      itemId: editor.itemId,
      lots: editor.lots.map((lot) => ({
        entry_mode: lot.entry_mode,
        mfg_date: lot.entry_mode === "MFD" ? (resolvedExpiry({ ...lot, entry_mode: "EXP", expiry_date: lot.mfg_date }) || "") : "",
        shelf_life_value: Number(lot.shelf_life_value) || item.shelfLifeValue || 12,
        shelf_life_unit: lot.shelf_life_unit,
        expiry_date: resolvedExpiry(lot) || "",
        qty: Number(lot.qty) || 0,
      })),
    });
    setSavingLots(false);
    if (saved.error || !saved.data?.ok) { toast.error(saved.error || "บันทึกวันหมดอายุไม่สำเร็จ"); return; }
    toast.success("บันทึกวันหมดอายุของคลังนี้แล้ว");
    setEditor(null);
    setTick((value) => value + 1);
  }
  const needle = query.trim().toLowerCase();
  const items = (data?.items ?? []).filter((item) => `${item.shortCode} ${item.name}`.toLowerCase().includes(needle)).filter((item) => {
    if (filter === "stock") return item.totalCountQty > 0 || item.openRemainderRecipeQty > 0;
    if (filter === "high") return (cartonParts(item.totalCountQty, item.packsPerCarton)?.cartons || 0) >= 2;
    if (filter === "missing_exp") return missingExpiry(item);
    if (filter === "expiry") return warehouseDates(item).some((date) => { const days = daysUntilBangkok(date); return days != null && days <= 60; });
    return true;
  }).sort((left, right) => {
    if (filter !== "expiry") return left.name.localeCompare(right.name, "th");
    const leftDays = Math.min(...warehouseDates(left).map((date) => daysUntilBangkok(date) ?? 9999));
    const rightDays = Math.min(...warehouseDates(right).map((date) => daysUntilBangkok(date) ?? 9999));
    return leftDays - rightDays;
  });
  const filters: [Filter, string][] = [
    ["all", "ทั้งหมด"],
    ["stock", "🟢 มีของในคลัง"],
    ["expiry", "🔥 ใกล้หมดอายุ / แจ้งจัดโปรฯ ระบายของ (≤ 60 วัน)"],
    ["missing_exp", "⚠️ มีของแต่ยังไม่ลงวันหมดอายุ"],
    ["high", "📦 สต็อกสะสมสูง (≥ 2 ลัง)"],
    ["receipts", "🧾 ประวัติรับของเข้าล่าสุด"],
  ];
  return (
    <section className="space-y-3">
      {props.branches.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {props.branches.map((row) => (
            <button key={row.branch_code} type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${branch === row.branch_code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => { setBranch(row.branch_code); setOpenId(null); setEditor(null); }}>{row.branch_code}</button>
          ))}
        </div>
      ) : <p className="text-sm font-semibold">{branch} {data?.branchName}</p>}
      {props.onOpenUomInspector ? <button type="button" className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-900" onClick={props.onOpenUomInspector}>[ 📐 ตรวจ/ขอแก้โครงสร้างหน่วยนับ 3 ระดับ ]</button> : null}
      <input className="h-11 w-full rounded-md border bg-white px-3 text-base" placeholder="ค้นรหัสย่อหรือชื่อสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="flex flex-wrap gap-2">
        {filters.map(([key, label]) => (
          <button key={key} type="button" className={`rounded-full px-3 py-2 text-sm ${filter === key ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFilter(key)}>{label}</button>
        ))}
      </div>
      {error ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{error}</p> : null}
      {!data && !error ? <p className="text-sm text-slate-600">กำลังอ่านสต็อกสาขา...</p> : null}
      {filter === "receipts" ? (
        <div className="space-y-2">
          {(data?.receipts ?? []).map((receipt) => (
            <article key={receipt.grNo} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
              <p className="font-semibold">{receipt.grNo}</p>
              <p className="text-sm text-slate-600">{receipt.when} · ผู้รับ {receipt.receiver}</p>
              {receipt.lines.map((line, index) => (
                <p key={`${receipt.grNo}-${index}`} className="text-sm">{line.name} · {line.qty} {line.uom} · {line.slot}{line.expiry ? ` · หมดอายุ ${line.expiry}` : ""}</p>
              ))}
            </article>
          ))}
          {data && data.receipts.length === 0 ? <p className="text-sm text-slate-600">ยังไม่มีใบรับของของสาขานี้</p> : null}
        </div>
      ) : items.map((item) => {
        const parts = cartonParts(item.totalCountQty, item.packsPerCarton);
        const open = openId === item.itemId;
        const selected = selectedZoneByItem[item.itemId] || "ALL";
        const barMeta = item.openedBarExpiry ? expiryAlertBadgeMeta(item.openedBarExpiry) : null;
        const zones = item.locations.filter((zone) => selected === "ALL" || zone.code === selected).filter((zone) => zone.qty > 0 || item.lots.some((lot) => lot.locationCode === zone.code));
        const moves = movesByItem[item.itemId] ?? [];
        return (
          <article key={item.itemId} className="space-y-2 rounded-2xl border border-slate-200 bg-white px-3 py-3">
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold"><span className="font-mono">{item.shortCode}</span> {item.name}</p>
              <button type="button" className="shrink-0 rounded-md border px-2 py-1 text-xs font-semibold" onClick={() => setCardItem(item)}>[ 📊 เปิดบัตรสต็อกแยกคลัง ]</button>
            </div>
            <p className="text-sm">รวม {wholeCount(item.totalCountQty)} {item.countUom}{parts ? ` (${parts.cartons} ${item.cartonLabel} + ${parts.loose} ${item.countUom})` : ""}</p>
            {item.openRemainderRecipeQty > 0 ? <p className="text-sm text-sky-800">+ เปิดใช้หน้าบาร์ {Math.round(item.openRemainderRecipeQty)} {item.recipeUom}</p> : null}
            <div className="flex flex-wrap gap-1">
              <button type="button" className={`rounded-md px-2 py-1 text-xs ${selected === "ALL" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => chooseZone(item.itemId, "ALL")}>ทั้งหมด</button>
              {item.locations.map((zone) => {
                const tone = zone.qty < 0 ? "bg-red-50 text-red-700 ring-1 ring-red-200 font-semibold" : zone.qty > 0 ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 font-semibold" : "bg-slate-100 text-slate-500";
                return <button key={zone.code} type="button" className={`rounded-md px-2 py-1 text-xs ${tone} ${selected === zone.code ? "ring-2 ring-slate-900" : ""}`} onClick={() => chooseZone(item.itemId, zone.code)}>{zone.label} {wholeCount(zone.qty)}</button>;
              })}
            </div>
            {barMeta ? <p className={`rounded-md px-2 py-1 text-xs font-semibold ${barMeta.badgeClass}`}>🫙 ขวด/ถุงเปิดใช้หน้าบาร์: ป้ายหมด {formatFnbDateTH(item.openedBarExpiry)} ({barMeta.label})</p> : null}
            {item.requiresExpiryTracking ? (
              <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/40 p-2">
                <p className="text-xs font-semibold text-amber-950">📦 รายละเอียดจำนวน & วันหมดอายุแยกตามคลัง</p>
                {zones.length === 0 ? <p className="text-xs text-slate-500">ไม่มีของในคลังที่เลือก</p> : zones.map((zone) => {
                  const lots = item.lots.filter((lot) => lot.locationCode === zone.code).sort((left, right) => left.expiry.localeCompare(right.expiry));
                  const covered = lots.reduce((sum, lot) => sum + lot.qty, 0);
                  const gap = Math.round((zone.qty - covered) * 100) / 100;
                  const editing = editor?.itemId === item.itemId && editor.locationCode === zone.code;
                  return (
                    <div key={zone.code} className="space-y-1 rounded-lg bg-white px-2 py-2 text-xs">
                      {lots.length > 0 ? (
                        <>
                          {lots.map((lot) => {
                            const meta = expiryAlertBadgeMeta(lot.expiry);
                            return (
                              <p key={`${lot.locationCode}-${lot.expiry}-${lot.qty}`}>
                                <span className="font-semibold">{lot.location || zone.label}</span>
                                {lot.mfg ? ` · MFD ${formatFnbDateTH(lot.mfg)}` : ""}
                                {" · EXP "}
                                <span className={`rounded px-1.5 py-0.5 font-semibold ${meta.badgeClass}`}>{formatFnbDateTH(lot.expiry)} ({meta.label || "—"})</span>
                                {` · ${amount(lot.qty)} ${lot.uom}`}
                                {lot.recordedBy ? ` · ${lot.recordedBy}` : ""}
                              </p>
                            );
                          })}
                          {gap > 0.05 ? <p className="text-amber-800">· ยังไม่ลงวันหมดอายุอีก {amount(gap)} {item.countUom}</p> : null}
                          <button type="button" className="rounded-full border px-2 py-1" onClick={() => setEditor(editing ? null : { itemId: item.itemId, locationCode: zone.code, lots: draftsFromLots(item, zone.code) })}>[ ✏️ แก้ล็อต ]</button>
                        </>
                      ) : (
                        <>
                          <p className="font-semibold text-amber-900">{zone.label}: มี {wholeCount(zone.qty)} {item.countUom} · ⚠️ ยังไม่ระบุวันหมดอายุ</p>
                          <button type="button" className="rounded-full border border-amber-300 bg-amber-100 px-2 py-1 font-semibold text-amber-950" onClick={() => setEditor(editing ? null : { itemId: item.itemId, locationCode: zone.code, lots: draftsFromLots(item, zone.code) })}>[ 📅 ลงวันหมดอายุ ]</button>
                        </>
                      )}
                      {editing && editor ? (
                        <div className="space-y-2 border-t pt-2">
                          <MfdExpiryLotEditor lots={editor.lots} countUom={item.countUom} expectedQty={Math.max(0, wholeCount(zone.qty))} packsPerCarton={item.packsPerCarton} allowDecimal={item.allowDecimal} defaults={{ mode: item.defaultDateStampMode, shelfLifeValue: item.shelfLifeValue, shelfLifeUnit: item.shelfLifeUnit }} onChange={(lots) => setEditor({ ...editor, lots })} />
                          <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={savingLots} onClick={() => { void saveLots(item); }}>{savingLots ? "กำลังบันทึก..." : "บันทึกวันหมดอายุคลังนี้"}</button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {item.avgDailyCountQty > 0 || item.daysOfSupply != null ? <p className="text-xs text-slate-600">📈 ใช้เฉลี่ย {amount(item.avgDailyCountQty)} {item.countUom}/วัน · ⏳ สต็อกรวมพอใช้อีก ~{item.daysOfSupply == null ? "—" : Math.round(item.daysOfSupply)} วัน</p> : null}
            <button type="button" className="text-xs text-slate-500" onClick={() => { const next = open ? null : item.itemId; setOpenId(next); if (next) setMoveTarget(`${item.itemId}|${selected}`); }}>{open ? "พับกระแสความเคลื่อนไหว ⌃" : "ดูกระแสความเคลื่อนไหว 10 รายการล่าสุด ⌄"}</button>
            {open ? (
              <div className="space-y-1 border-t pt-2 text-sm">
                {moves.length === 0 ? <p className="text-slate-500">ไม่มีความเคลื่อนไหวในช่วง 120 วันล่าสุด</p> : moves.map((row) => (
                  <p key={row.id}>{moveLabel(row.tx_type)} · {movementWhen(row.tx_datetime_th)} · {row.location_name_th}{row.notes ? ` · ${row.notes}` : ""} · {row.actor_name} {flowBits(row, item.countUom, item.recipeUom).map((bit) => <span key={bit.text} className={bit.className}> {bit.text}</span>)}</p>
                ))}
              </div>
            ) : null}
          </article>
        );
      })}
      {cardItem ? (
        <FnbStockCardSheet
          open
          onOpenChange={(open) => { if (!open) setCardItem(null); }}
          branch={branch}
          itemId={cardItem.itemId}
          category=""
          zones={cardItem.locations.map((zone, index): FnbStorageZone => ({
            id: zone.code,
            branchCode: branch,
            locationCode: zone.code,
            locationNameTh: zone.label,
            zoneType: zone.code,
            defaultCountSchedule: "",
            countWeekdays: [],
            isDefaultGrTarget: false,
            sortOrder: index,
            shortLabel: zone.label,
          }))}
        />
      ) : null}
    </section>
  );
}
