"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { emptyExpiryLot, MfdExpiryLotEditor, resolvedExpiry, type ExpiryLotDraft } from "@/components/fnb/mfd-expiry-lot-editor";
import { FnbStockCardSheet } from "@/components/fnb/fnb-stock-card-sheet";
import { WarehouseToBackroomButton } from "@/components/fnb/warehouse-to-backroom-modal";
import { getFnbItemStockCardAction, getStaffBranchStockOverviewAction, saveWarehouseExpiryLotsOnlyAction } from "@/lib/actions/fnb-inventory";
import { expiryAlertBadgeMeta, shelfLifeUnit } from "@/lib/utils/fnb-expiry";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";
import { FNB_OVERVIEW_CATEGORIES, inventorySections } from "@/lib/utils/fnb-inventory-groups";
import { cartonParts, daysUntilBangkok, wholeCount, zoneDiscreteStockText } from "@/lib/utils/fnb-stock-pack";
import type { FnbBranchOption, FnbStockCardMovement, FnbStorageZone } from "@/types/fnb";

type Overview = NonNullable<Awaited<ReturnType<typeof getStaffBranchStockOverviewAction>>["data"]>;
type StockItem = Overview["items"][number];
type Filter = "all" | "negative" | "stock" | "expiry" | "missing_exp" | "high" | "receipts";

function closedGroups(): Record<string, boolean> {
  return Object.fromEntries([...FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, false]), ["OTHER", false]]);
}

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

function flowBits(row: FnbStockCardMovement, countUom: string, recipeUom: string, recipePerCountUom = 1, baseUomLabel = ""): { text: string; className: string }[] {
  const bits: { text: string; className: string }[] = [];
  const per = recipePerCountUom > 0 ? recipePerCountUom : 1;
  const subUnit = recipeUom === "pcs" ? (baseUomLabel || "ชิ้น") : (recipeUom || "g");
  const tiny = (recipeQty: number) => recipeQty > 0 && per > 1 && recipeQty < per - 0.05;
  if (tiny(row.in_recipe_qty)) bits.push({ text: `+${amount(row.in_recipe_qty)} ${subUnit}`, className: "font-semibold text-emerald-700" });
  else if (row.in_count_qty) bits.push({ text: `+${amount(row.in_count_qty)} ${countUom}`, className: "font-semibold text-emerald-700" });
  else if (row.in_recipe_qty) bits.push({ text: `+${amount(row.in_recipe_qty)} ${subUnit}`, className: "font-semibold text-emerald-700" });
  if (tiny(row.out_recipe_qty)) bits.push({ text: `-${amount(row.out_recipe_qty)} ${subUnit}`, className: "font-semibold text-red-700" });
  else if (row.out_count_qty) bits.push({ text: `-${amount(row.out_count_qty)} ${countUom}`, className: "font-semibold text-red-700" });
  else if (row.out_recipe_qty) bits.push({ text: `-${amount(row.out_recipe_qty)} ${subUnit}`, className: "font-semibold text-red-700" });
  return bits;
}

function moveLabel(type: string): string {
  if (type === "GR_IN") return "🚛 รับของเข้า";
  if (type === "TRANSFER_IN" || type === "TRANSFER_OUT") return "🔁 ย้ายคลังในร้าน";
  if (type.startsWith("LOAN_")) return "🤝 ยืม-คืนสาขา";
  if (type === "BAR_ISSUE_OUT") return "🥫 เบิกเปิดขึ้นบาร์";
  if (type === "POS_SALE_OUT") return "🍹 ตัดขายตามสูตร";
  if (type === "CALIBRATION_OUT" || type === "COFFEE_CALIBRATION") return "☕ เทสต์เครื่องเปิดร้าน";
  if (type === "DRINK_ERROR_WASTE_OUT") return "🥤 ชงผิด/ทำหก";
  if (type === "STAFF_DRINK_OUT") return "🧑‍🍳 สวัสดิการพนักงาน";
  if (type === "VOID_RETURN_IN") return "↩️ คืนจากยกเลิกบิล";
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
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(closedGroups);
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
  const knownCategories = new Set<string>(FNB_OVERVIEW_CATEGORIES.map((group) => group.key));
  const items = (data?.items ?? []).filter((item) => `${item.shortCode} ${item.externalCode} ${item.name}`.toLowerCase().includes(needle)).filter((item) => {
    if (filter === "negative") return item.totalCountQty < 0 || item.locations.some((zone) => zone.qty < 0);
    if (filter === "stock") return item.totalCountQty > 0 || item.openRemainderRecipeQty > 0;
    if (filter === "high") return (cartonParts(item.totalCountQty, item.packsPerCarton)?.cartons || 0) >= 2;
    if (filter === "missing_exp") return missingExpiry(item);
    if (filter === "expiry") return warehouseDates(item).some((date) => { const days = daysUntilBangkok(date); return days != null && days <= 60; });
    return true;
  });
  if (filter === "expiry") {
    items.sort((left, right) => {
      const leftDays = Math.min(...warehouseDates(left).map((date) => daysUntilBangkok(date) ?? 9999));
      const rightDays = Math.min(...warehouseDates(right).map((date) => daysUntilBangkok(date) ?? 9999));
      return leftDays - rightDays;
    });
  }
  const presentGroups = [...new Set(items.map((item) => knownCategories.has(item.itemCategory) ? item.itemCategory : "OTHER"))].sort().join("|");
  useEffect(() => {
    if (query.trim() === "" && filter === "all") {
      setOpenGroups(closedGroups());
      return;
    }
    if (filter === "receipts") return;
    const next = closedGroups();
    for (const key of presentGroups.split("|").filter(Boolean)) next[key] = true;
    setOpenGroups(next);
  }, [query, filter, presentGroups]);
  const filters: [Filter, string][] = [
    ["all", "ทั้งหมด"],
    ["negative", "🔴 ติดลบ (< 0)"],
    ["stock", "🟢 มีของ (> 0)"],
    ["expiry", "🔥 ใกล้หมดอายุ (≤ 60 วัน)"],
    ["missing_exp", "⚠️ ยังไม่ลงวันหมดอายุ"],
    ["high", "📦 สต็อกสูง (≥ 2 ลัง)"],
    ["receipts", "🧾 ประวัติรับของเข้า"],
  ];
  const groups = [
    ...FNB_OVERVIEW_CATEGORIES.map((group) => ({ key: group.key, label: group.label, rows: items.filter((item) => item.itemCategory === group.key) })),
    { key: "OTHER", label: "อื่นๆ", rows: items.filter((item) => !knownCategories.has(item.itemCategory)) },
  ].filter((group) => group.rows.length > 0);
  function renderStockCard(item: StockItem) {
    const parts = cartonParts(item.totalCountQty, item.packsPerCarton);
    const discrete = zoneDiscreteStockText(item.totalCountQty, { recipe_uom: item.recipeUom, recipe_per_count_uom: item.recipePerCountUom, count_uom: item.countUom, base_uom_label: item.baseUomLabel, packs_per_carton: item.packsPerCarton, carton_uom_label: item.cartonLabel });
    const remainderUnit = item.recipeUom === "pcs" ? (item.baseUomLabel || "ชิ้น") : item.recipeUom;
    const open = openId === item.itemId;
    const selected = selectedZoneByItem[item.itemId] || "ALL";
    const barMeta = item.openedBarExpiry ? expiryAlertBadgeMeta(item.openedBarExpiry) : null;
    const zones = item.locations.filter((zone) => selected === "ALL" || zone.code === selected).filter((zone) => zone.qty > 0 || item.lots.some((lot) => lot.locationCode === zone.code));
    const moves = movesByItem[item.itemId] ?? [];
    return (
      <article key={item.itemId} className="space-y-2 border-t border-slate-200 bg-white px-3 py-3">
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 font-semibold"><span className="font-mono">{item.shortCode}</span> {item.name}</p>
          <button type="button" className="shrink-0 rounded-md border px-2 py-1 text-xs font-semibold" onClick={() => setCardItem(item)}><span className="sm:hidden">📊 บัตรสต็อก</span><span className="hidden sm:inline">📊 เปิดบัตรสต็อกแยกคลัง</span></button>
        </div>
        <p className="text-sm">รวม {discrete || `${wholeCount(item.totalCountQty)} ${item.countUom}${parts ? ` (${parts.cartons} ${item.cartonLabel} + ${parts.loose} ${item.countUom})` : ""}`}</p>
        {item.openRemainderRecipeQty > 0 ? <p className="text-sm text-sky-800">+ เปิดใช้หน้าบาร์ {Math.round(item.openRemainderRecipeQty)} {remainderUnit}</p> : null}
        <div className="flex flex-wrap gap-1">
          <button type="button" className={`rounded-md px-2 py-1 text-xs ${selected === "ALL" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => chooseZone(item.itemId, "ALL")}>ทั้งหมด</button>
              {item.locations.map((zone) => {
                const isFrontGramMl = (zone.zoneType === "FRONT_DISPLAY" || zone.code.toUpperCase().includes("FRONT") || zone.label === "ตู้หน้า") && (item.recipeUom === "g" || item.recipeUom === "ml") && !item.isCatchWeight && item.recipePerCountUom > 1;
                const gQty = Math.round(zone.recipeQty ?? zone.qty * item.recipePerCountUom);
                const toneQty = isFrontGramMl ? gQty : zone.qty;
                const tone = toneQty < 0 ? "bg-red-50 text-red-700 ring-1 ring-red-200 font-semibold" : toneQty > 0 ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 font-semibold" : "bg-slate-100 text-slate-500";
                const chip = isFrontGramMl ? `${zone.label} ${gQty.toLocaleString("th-TH")} ${item.recipeUom}` : `${zone.label} ${wholeCount(zone.qty)} ${item.countUom}`;
                return <button key={zone.code} type="button" className={`rounded-md px-2 py-1 text-xs ${tone} ${selected === zone.code ? "ring-2 ring-slate-900" : ""}`} onClick={() => chooseZone(item.itemId, zone.code)}>{chip}</button>;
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
          <div className="space-y-1 border-t pt-2">
            {moves.length === 0 ? <p className="text-sm text-slate-500">ไม่มีความเคลื่อนไหวในช่วง 120 วันล่าสุด</p> : moves.map((row) => (
              <div key={row.id} className="flex items-start justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-medium text-slate-800">{moveLabel(row.tx_type)} · {row.location_name_th}</p>
                  <p className="break-words text-[11px] text-slate-500">{movementWhen(row.tx_datetime_th)} · {row.actor_name}{row.notes ? ` · ${row.notes}` : ""}</p>
                </div>
                <p className="shrink-0 text-right tabular-nums">{flowBits(row, item.countUom, item.recipeUom, item.recipePerCountUom, item.baseUomLabel).map((bit) => <span key={bit.text} className={bit.className}>{bit.text}</span>)}</p>
              </div>
            ))}
          </div>
        ) : null}
      </article>
    );
  }
  return (
    <section className="space-y-3">
      {props.branches.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {props.branches.map((row) => (
            <button key={row.branch_code} type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${branch === row.branch_code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => { setBranch(row.branch_code); setOpenId(null); setEditor(null); }}>{row.branch_code}</button>
          ))}
        </div>
      ) : <p className="text-sm font-semibold">{branch} {data?.branchName}</p>}
      <div className="flex flex-wrap items-start gap-2">
        <WarehouseToBackroomButton branch={branch} brand={props.branches.find((row) => row.branch_code === branch)?.brand_code || "LUCKY_CUP"} actorSource="liff" items={[]} buttonLabel="🔁 ย้ายของในร้าน (เติมใต้เคาน์เตอร์ / หลังร้าน)" buttonClassName="rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white" showTodayHistory onMoved={() => setTick((value) => value + 1)} />
        {props.onOpenUomInspector ? <button type="button" className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-900" onClick={props.onOpenUomInspector}>[ 📐 ตรวจ/ขอแก้โครงสร้างหน่วยนับ 3 ระดับ ]</button> : null}
      </div>
      <div className="relative">
        <input className="h-11 w-full rounded-md border bg-white px-3 pr-10 text-base" placeholder="ค้นรหัสย่อหรือชื่อสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
        {query ? <button type="button" className="absolute top-1/2 right-2 -translate-y-1/2 px-2 text-sm text-slate-500" onClick={() => setQuery("")}>✕</button> : null}
      </div>
      <div className="flex gap-1.5 overflow-x-auto pb-1 whitespace-nowrap">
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
      ) : (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-700">{items.length} รายการ</span>
          <span className="flex gap-1.5">
            <button type="button" className="rounded-full border bg-white px-2.5 py-1 font-semibold" onClick={() => setOpenGroups(Object.fromEntries([...FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, true]), ["OTHER", true]]))}>[ ขยายทุกหมวด ]</button>
            <button type="button" className="rounded-full border bg-white px-2.5 py-1 font-semibold" onClick={() => setOpenGroups(closedGroups())}>[ ยุบทุกหมวด ]</button>
          </span>
        </div>
        {groups.map((group) => {
          const inStock = group.rows.filter((row) => row.totalCountQty > 0).length;
          const negCount = group.rows.filter((row) => row.totalCountQty < 0 || row.locations.some((zone) => zone.qty < 0)).length;
          const missingCount = group.rows.filter((row) => missingExpiry(row)).length;
          const open = openGroups[group.key] === true;
          const sections = inventorySections(group.key, group.rows.map((row) => ({ ...row, name_th: row.name, display_sub_group: row.displaySubGroup })));
          return (
            <article key={group.key} className="overflow-hidden rounded-2xl border bg-white">
              <button type="button" className="flex w-full items-center gap-2 bg-slate-50 px-3 py-2 text-left" onClick={() => setOpenGroups((current) => ({ ...current, [group.key]: !open }))}>
                <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-white">CATEGORY</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{group.label}</span>
                  <span className="text-[11px] text-slate-500">{group.rows.length} รายการ · มีของ {inStock}</span>
                  {negCount > 0 ? <span className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">ติดลบ {negCount}</span> : null}
                  {missingCount > 0 ? <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">ขาดวันหมดอายุ {missingCount}</span> : null}
                </span>
                <span className="shrink-0 rounded-full border bg-white px-2 py-1 text-[11px] font-semibold">{open ? "หุบ ⌃" : `กางดู ${group.rows.length} ⌄`}</span>
              </button>
              {open ? sections.map((block) => {
                const subKey = `${group.key}:${block.name || "all"}`;
                const subOpen = block.name === "" || openGroups[subKey] !== false;
                return (
                  <div key={subKey}>
                    {block.name ? <button type="button" className="flex w-full items-center justify-between bg-slate-50 px-3 py-1.5 text-left text-xs font-semibold" onClick={() => setOpenGroups((current) => ({ ...current, [subKey]: !subOpen }))}><span>{block.name}</span><span>{subOpen ? "หุบ ⌃" : `กางดู ${block.rows.length} ⌄`}</span></button> : null}
                    {subOpen ? block.rows.map((row) => {
                      const item = group.rows.find((entry) => entry.itemId === row.itemId) ?? row;
                      return renderStockCard(item);
                    }) : null}
                  </div>
                );
              }) : null}
            </article>
          );
        })}
      </div>
      )}
      {cardItem ? (
        <FnbStockCardSheet
          open
          onOpenChange={(open) => { if (!open) setCardItem(null); }}
          branch={branch}
          itemId={cardItem.itemId}
          category=""
          initialZone={selectedZoneByItem[cardItem.itemId] || "ALL"}
          zones={cardItem.locations.map((zone, index): FnbStorageZone => ({
            id: zone.code,
            branchCode: branch,
            locationCode: zone.code,
            locationNameTh: zone.label,
            zoneType: zone.zoneType || (zone.code.toUpperCase().includes("FRONT") ? "FRONT_DISPLAY" : zone.code),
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
