"use client";

import { useEffect, useState, useTransition } from "react";
import { Package } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { getFnbItemStockCardAction } from "@/lib/actions/fnb-inventory";
import { formatFnbDateTH, formatShortDateTH, formatTimeHHMM } from "@/lib/utils/fnb-format";
import { daysUntilDate, expiryAlertBadgeMeta } from "@/lib/utils/fnb-expiry";
import { locationShortLabel } from "@/lib/utils/fnb-location-label";
import { cartonParts, wholeCount } from "@/lib/utils/fnb-stock-pack";
import type { FnbStockCard, FnbStockCardLot, FnbStockCardMovement, FnbStorageZone } from "@/types/fnb";

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(date);
}

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function qty(value: number): string {
  return value.toLocaleString("th-TH", { maximumFractionDigits: 2 });
}

function movementBadge(type: string): { label: string; className: string } {
  if (type === "GR_IN") return { label: "🚛 รับของเข้า (IN)", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" };
  if (type === "TRANSFER_IN" || type === "TRANSFER_OUT") return { label: "🔁 ย้ายคลังในร้าน", className: "bg-sky-50 text-sky-800 ring-sky-200" };
  if (type === "LOAN_IN" || type === "LOAN_OUT" || type === "LOAN_RETURN_IN" || type === "LOAN_RETURN_OUT") return { label: "🤝 ยืม-คืนสาขา", className: "bg-violet-50 text-violet-800 ring-violet-200" };
  if (type === "BAR_ISSUE_OUT") return { label: "🥫 เบิกเปิดขึ้นบาร์", className: "bg-cyan-50 text-cyan-900 ring-cyan-200" };
  if (type === "POS_SALE_OUT") return { label: "🍹 ตัดขายตามสูตร", className: "bg-pink-100 text-pink-900 ring-pink-300" };
  if (type === "NIGHT_WASTE_OUT") return { label: "🗑️ ตัดเสีย/เททิ้ง", className: "bg-orange-100 text-orange-900 ring-orange-200" };
  if (type === "CYCLE_COUNT_ADJ" || type === "BLIND_COUNT_ADJ") return { label: "📋 ปรับตามนับจริง (ADJ)", className: "bg-amber-50 text-amber-800 ring-amber-200" };
  return { label: type || "รายการ", className: "bg-slate-50 text-slate-700 ring-slate-200" };
}

function countMoveText(row: FnbStockCardMovement, direction: "in" | "out", card: FnbStockCard | null): string {
  const count = direction === "in" ? row.in_count_qty : row.out_count_qty;
  const recipe = direction === "in" ? row.in_recipe_qty : row.out_recipe_qty;
  if (!count && !recipe) return "—";
  if (row.tx_type === "POS_SALE_OUT" && direction === "out" && recipe > 0 && Math.abs(count) < 1) return `-${Math.round(recipe)} ${card?.recipe_uom || "ml"}`;
  const whole = wholeCount(count);
  if (row.tx_type === "GR_IN" && direction === "in") {
    const parts = cartonParts(whole, card?.packs_per_carton || 0);
    return parts ? `+${whole} (${parts.cartons} ${card?.carton_uom_label || "ลัง"})` : `+${whole}`;
  }
  return String(whole);
}

function countBalanceLabel(countQty: number, recipeQty: number, card: FnbStockCard | null): { text: string; danger: boolean } {
  const countUom = card?.count_uom || "";
  const recipeUom = card?.recipe_uom || "";
  const per = card && card.recipe_per_count_uom > 0 ? card.recipe_per_count_uom : 1;
  const whole = Math.trunc(countQty);
  const remainder = Math.round((recipeQty - whole * per) * 100) / 100;
  const danger = countQty < -0.0001 || recipeQty < -0.0001;
  if (Math.abs(recipeQty) > 0.0001 && per > 1 && Math.abs(remainder) >= 0.5) {
    if (whole === 0 && recipeQty < 0) return { text: `-${qty(Math.abs(recipeQty))} ${recipeUom}`.trim(), danger: true };
    return { text: `${whole} ${countUom} (${remainder > 0 ? "+" : ""}${qty(remainder)} ${recipeUom})`.trim(), danger };
  }
  return { text: `${wholeCount(countQty)} ${countUom}`.trim(), danger };
}

function balanceCell(countQty: number, recipeQty: number, countMode: boolean, card: FnbStockCard | null): { text: string; danger: boolean } {
  if (!countMode) return { text: `${qty(recipeQty)} ${card?.recipe_uom || ""}`.trim(), danger: recipeQty < -0.0001 };
  return countBalanceLabel(countQty, recipeQty, card);
}

function lotPlace(code: string, zones: FnbStorageZone[]): string {
  if (code === "DISPLAY") return "ตู้โชว์";
  if (code === "GR") return "คลังรับเข้า";
  const zone = zones.find((row) => row.locationCode === code);
  return zone ? locationShortLabel(zone.locationCode, zone.locationNameTh, zone.shortLabel) : locationShortLabel(code, code, "");
}

function frontZone(zone: string, zones: FnbStorageZone[]): boolean {
  if (zone === "ALL") return true;
  const row = zones.find((item) => item.locationCode === zone);
  return row?.zoneType === "FRONT_DISPLAY" || zone.includes("FRONT");
}

function burnNotes(lots: FnbStockCardLot[], daily: number): Map<number, string> {
  const notes = new Map<number, string>();
  if (daily <= 0) return notes;
  const order = lots.map((lot, index) => ({ lot, index })).sort((left, right) => left.lot.expiry_date.localeCompare(right.lot.expiry_date));
  let cursor = 0;
  for (const row of order) {
    const left = daysUntilDate(row.lot.expiry_date);
    const need = row.lot.qty / daily;
    if (left != null && cursor + need <= Math.max(left, 0)) notes.set(row.index, `คาดว่าใช้หมดใน ~${Math.max(1, Math.ceil(need))} วัน`);
    else {
      const usable = left == null ? 0 : Math.max(0, left - cursor);
      const leftover = Math.max(0, Math.round((row.lot.qty - usable * daily) * 100) / 100);
      notes.set(row.index, `เสี่ยงเหลือ ${qty(leftover)} หน่วย`);
    }
    cursor += need;
  }
  return notes;
}

export function FnbStockCardSheet(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branch: string;
  itemId: string;
  category: string;
  zones: FnbStorageZone[];
  fromDate?: string;
  toDate?: string;
}) {
  const [from, setFrom] = useState(props.fromDate || isoDaysAgo(30));
  const [to, setTo] = useState(props.toDate || today());
  const [zone, setZone] = useState("ALL");
  const [unit, setUnit] = useState<"count" | "recipe">("count");
  const [newestFirst, setNewestFirst] = useState(true);
  const [card, setCard] = useState<FnbStockCard | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => { if (props.fromDate) setFrom(props.fromDate); }, [props.fromDate, props.open]);
  useEffect(() => { if (props.toDate) setTo(props.toDate); }, [props.toDate, props.open]);
  useEffect(() => {
    if (!props.open || !props.itemId || !props.branch) return;
    let active = true;
    start(async () => {
      const loaded = await getFnbItemStockCardAction({
        branch_code: props.branch,
        item_id: props.itemId,
        location_code: zone,
        from_date: from,
        to_date: to,
      });
      if (!active) return;
      if (loaded.error) toast.error(loaded.error);
      setCard(loaded.data);
    });
    return () => { active = false; };
  }, [props.open, props.branch, props.itemId, zone, from, to]);
  const countMode = unit === "count";
  const brought = countMode ? card?.brought_forward_count_qty ?? 0 : card?.brought_forward_recipe_qty ?? 0;
  const closing = countMode ? card?.closing_count_qty ?? 0 : card?.closing_recipe_qty ?? 0;
  const movements = newestFirst ? [...(card?.movements ?? [])].reverse() : (card?.movements ?? []);
  const broughtBalance = balanceCell(card?.brought_forward_count_qty ?? 0, card?.brought_forward_recipe_qty ?? 0, countMode, card);
  const closingBalance = balanceCell(card?.closing_count_qty ?? 0, card?.closing_recipe_qty ?? 0, countMode, card);
  const headerBalance = card ? countBalanceLabel(card.closing_count_qty, card.closing_recipe_qty, card) : null;
  const daily = card?.avg_daily_count_qty ?? 0;
  const windowDays = card?.usage_window_days || 14;
  const supplyDays = card?.days_of_supply;
  const suggest = card ? Math.max(0, Math.ceil(daily * 14 - Math.max(0, card.closing_count_qty))) : 0;
  const suggestParts = card ? cartonParts(suggest, card.packs_per_carton) : null;
  const supplyClass = supplyDays == null ? "text-slate-600" : supplyDays <= 3 ? "text-red-700" : supplyDays <= 7 ? "text-orange-800" : "text-emerald-800";
  const supplyNote = supplyDays == null ? "ยังไม่มีข้อมูลพอใช้" : supplyDays <= 3 ? "🚨 ควรสั่ง/โอนด่วน" : supplyDays <= 7 ? "⚠️ เตรียมสั่งเพิ่ม" : "🟢 เพียงพอ";
  const lots = card?.expiry_lots ?? [];
  const notes = burnNotes(lots, daily);
  const listedQty = lots.reduce((sum, lot) => sum + lot.qty, 0);
  const unlisted = card ? Math.max(0, Math.round((card.closing_count_qty - listedQty) * 100) / 100) : 0;
  const showOpened = Boolean(card?.opened_bar_lot && frontZone(zone, props.zones));
  const openedMeta = expiryAlertBadgeMeta(card?.opened_bar_lot?.expiry_date);
  let burnText = "ยังไม่มีล็อตวันหมดอายุให้เทียบ";
  if (daily > 0 && lots.length > 0 && card) {
    const ordered = [...lots].sort((left, right) => left.expiry_date.localeCompare(right.expiry_date));
    let cursor = 0;
    let risk: { leftover: number; expiry: string } | null = null;
    for (const lot of ordered) {
      const left = daysUntilDate(lot.expiry_date);
      const need = lot.qty / daily;
      if (left != null && cursor + need > Math.max(left, 0)) {
        const usable = Math.max(0, left - cursor);
        risk = { leftover: Math.max(0, Math.round((lot.qty - usable * daily) * 100) / 100), expiry: lot.expiry_date };
        break;
      }
      cursor += need;
    }
    burnText = risk ? `🔴 เสี่ยงเหลือหมดอายุ ~${qty(risk.leftover)} ${card.count_uom} (ล็อตหมด ${formatFnbDateTH(risk.expiry)})` : "🟢 ใช้ทันก่อนหมดอายุทุกล็อต";
  } else if (daily <= 0) burnText = "ยังไม่มีอัตราใช้จริง จึงยังประเมินการใช้ทันก่อนหมดอายุไม่ได้";
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-3xl">
        <SheetHeader>
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-50 text-[var(--fnb-brand)]">
              <Package className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <SheetTitle className="font-mono text-sm tracking-tight">{card?.short_code || "บัตรสต็อก (Stock Card)"}</SheetTitle>
              <SheetDescription className="mt-0.5 text-sm font-medium text-slate-700">{card?.name_th || "ความเคลื่อนไหวสินค้าคงคลัง"}</SheetDescription>
              {props.category ? <p className="mt-2 text-[11px] text-slate-500">{props.category}</p> : null}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">คงเหลือปลายงวด</p>
              <p className={`text-xl font-bold tabular-nums ${headerBalance?.danger ? "text-red-700" : "text-slate-900"}`}>{headerBalance?.text || "—"}</p>
              {card && cartonParts(card.closing_count_qty, card.packs_per_carton) ? <p className="text-[11px] text-slate-500">{cartonParts(card.closing_count_qty, card.packs_per_carton)?.cartons} {card.carton_uom_label || "ลัง"} + {cartonParts(card.closing_count_qty, card.packs_per_carton)?.loose} {card.count_uom}</p> : null}
              {card && card.open_remainder_recipe_qty > 0 ? <p className="text-[11px] text-sky-700">+ เปิดใช้ {Math.round(card.open_remainder_recipe_qty)} {card.recipe_uom}</p> : null}
            </div>
          </div>
        </SheetHeader>
        <div className="flex-1 space-y-3 overflow-y-auto px-6 py-4">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`rounded-full px-3 py-1 text-xs font-semibold ${zone === "ALL" ? "bg-slate-900 text-white" : "border border-slate-200 bg-white text-slate-700"}`} onClick={() => setZone("ALL")}>ทั้งหมด</button>
            {props.zones.map((row) => {
              const label = locationShortLabel(row.locationCode, row.locationNameTh, row.shortLabel);
              return <button key={row.locationCode} type="button" title={row.locationNameTh} className={`rounded-full px-3 py-1 text-xs font-semibold ${zone === row.locationCode ? "bg-slate-900 text-white" : "border border-slate-200 bg-white text-slate-700"}`} onClick={() => setZone(row.locationCode)}>{label}</button>;
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input className="h-9 rounded-md border border-slate-200 px-2 text-sm" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            <input className="h-9 rounded-md border border-slate-200 px-2 text-sm" type="date" value={to} onChange={(event) => setTo(event.target.value)} />
            <button type="button" className={`rounded-full px-3 py-1 text-xs ${countMode ? "bg-[var(--fnb-brand)] text-white" : "bg-slate-100"}`} onClick={() => setUnit("count")}>หน่วยนับ</button>
            <button type="button" className={`rounded-full px-3 py-1 text-xs ${countMode ? "bg-slate-100" : "bg-[var(--fnb-brand)] text-white"}`} onClick={() => setUnit("recipe")}>หน่วยสูตร {card?.recipe_uom}</button>
            <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs" onClick={() => setNewestFirst((value) => !value)}>{newestFirst ? "⬇️ ล่าสุดอยู่บน" : "⬆️ เก่าสุดอยู่บน"}</button>
            <button type="button" className="ml-auto rounded-md border border-slate-200 px-3 py-1 text-xs" disabled={!card} onClick={() => {
              if (!card) return;
              const moveRows = movements.map((row) => ({
                วันเวลา: `${formatShortDateTH(row.tx_datetime_th)} ${formatTimeHHMM(row.tx_datetime_th)}`,
                ประเภท: row.tx_type,
                ผู้ทำรายการ: row.actor_name,
                รับ: countMode ? row.in_count_qty : row.in_recipe_qty,
                จ่าย: countMode ? row.out_count_qty : row.out_recipe_qty,
                คงเหลือ: countMode ? row.balance_count_qty : row.balance_recipe_qty,
              }));
              const broughtRow = { วันเวลา: "ยอดยกมา", ประเภท: "", ผู้ทำรายการ: "", รับ: brought, จ่าย: "", คงเหลือ: brought };
              const closeRow = { วันเวลา: "ยอดคงเหลือปัจจุบัน / ปลายงวด", ประเภท: "", ผู้ทำรายการ: "", รับ: "", จ่าย: "", คงเหลือ: closing };
              const sheet = XLSX.utils.json_to_sheet(newestFirst ? [closeRow, ...moveRows, broughtRow] : [broughtRow, ...moveRows, closeRow]);
              const book = XLSX.utils.book_new();
              XLSX.utils.book_append_sheet(book, sheet, "StockCard");
              XLSX.writeFile(book, `fnb-stock-card-${card.short_code}.xlsx`);
            }}>📥 ดาวน์โหลด .xlsx</button>
          </div>
          {pending ? <p className="text-sm text-slate-500">กำลังอ่านความเคลื่อนไหว...</p> : null}
          {card ? (
            <section className="grid gap-2 md:grid-cols-3">
              <article className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
                <p className="text-xs font-semibold text-slate-500">ประเมินการใช้งาน & การสั่งซื้อ</p>
                <p className="mt-1 font-semibold">อัตราใช้จริงเฉลี่ย</p>
                <p className="tabular-nums">{qty(daily)} {card.count_uom}/วัน</p>
                <p className="text-xs text-slate-500">({qty(card.avg_daily_recipe_qty ?? 0)} {card.recipe_uom}/วัน · เฉลี่ย {windowDays} วันล่าสุด)</p>
              </article>
              <article className={`rounded-xl border border-slate-200 bg-white p-3 text-sm ${supplyClass}`}>
                <p className="font-semibold text-slate-800">สต็อกพอใช้อีก</p>
                <p className="text-lg font-bold tabular-nums">{supplyDays == null ? "—" : `~${qty(supplyDays)} วัน`}</p>
                <p className="font-semibold">{supplyNote}</p>
                {daily > 0 ? <p className="mt-1 text-xs text-slate-600">แนะนำสั่งเติมให้พอใช้ 14 วัน: {suggest} {card.count_uom}{suggestParts ? ` (${suggestParts.cartons} ${card.carton_uom_label || "ลัง"} + ${suggestParts.loose} ${card.count_uom})` : ""}</p> : null}
              </article>
              <article className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
                <p className="font-semibold">ประเมินใช้ทันก่อนหมดอายุ</p>
                <p className={burnText.startsWith("🔴") ? "mt-1 font-semibold text-red-700" : "mt-1 font-semibold text-emerald-800"}>{burnText}</p>
              </article>
            </section>
          ) : null}
          {showOpened && card?.opened_bar_lot ? (
            <article className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">
              <p className="font-semibold">🫙 ภาชนะที่กำลังเปิดใช้หน้าบาร์</p>
              <p className="mt-1">แกะเปิดเมื่อ {formatFnbDateTH(card.opened_bar_lot.opened_date)} → <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${openedMeta.badgeClass}`}>ป้ายหมดอายุหลังเปิด {formatFnbDateTH(card.opened_bar_lot.expiry_date)} · {openedMeta.label || "—"}</span></p>
              <p className="text-xs">ผู้เปิด {card.opened_bar_lot.opened_by || "—"} · {card.opened_bar_lot.uom}</p>
            </article>
          ) : null}
          <div className="overflow-hidden rounded-xl border border-amber-200">
            <p className="bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">📦 ล็อตวันหมดอายุสต็อกยังไม่แกะตามคลัง (FEFO Stock Lots)</p>
            {lots.length === 0 ? <p className="px-3 py-2 text-xs text-slate-500">ยังไม่มีล็อตสต็อกที่ยังไม่แกะ</p> : (
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="text-left text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    <th className="h-8 px-3">จุดจัดเก็บ</th>
                    <th className="h-8 px-3">วันผลิต MFD</th>
                    <th className="h-8 px-3">วันหมดอายุ EXP</th>
                    <th className="h-8 px-3 text-right">คงเหลือ</th>
                    <th className="h-8 px-3">ประเมินการใช้ล็อตนี้</th>
                    <th className="h-8 px-3">ผู้บันทึก</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-amber-100">
                  {lots.map((lot, index) => {
                    const meta = expiryAlertBadgeMeta(lot.expiry_date);
                    return (
                      <tr key={`${lot.location_code}-${lot.expiry_date}-${index}`}>
                        <td className="px-3 py-1.5">{lotPlace(lot.location_code, props.zones)}</td>
                        <td className="px-3 py-1.5">{lot.mfg_date ? formatFnbDateTH(lot.mfg_date) : "—"}</td>
                        <td className="px-3 py-1.5"><span className={`rounded px-1.5 py-0.5 font-semibold ${meta.badgeClass}`}>{formatFnbDateTH(lot.expiry_date)} · {meta.label || "—"}</span></td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{qty(lot.qty)} {lot.uom}</td>
                        <td className={`px-3 py-1.5 ${notes.get(index)?.startsWith("เสี่ยง") ? "font-semibold text-red-700" : "text-slate-600"}`}>{notes.get(index) || "—"}</td>
                        <td className="px-3 py-1.5">{lot.recorded_by || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {card && unlisted > 0.05 && (card.requires_expiry_tracking || lots.length > 0) ? <p className="bg-amber-100 px-3 py-2 text-xs font-semibold text-amber-950">⚠️ มีสต็อกในคลังอีก {qty(unlisted)} {card.count_uom} ที่ยังไม่ได้ระบุวันหมดอายุ</p> : null}
          </div>
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="bg-slate-50/90 text-left text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="h-9 px-3">วันที่</th>
                  <th className="h-9 px-3">ประเภท</th>
                  <th className="h-9 px-3 text-right">รับ</th>
                  <th className="h-9 px-3 text-right">จ่าย</th>
                  <th className="h-9 px-3 text-right">คงเหลือ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {newestFirst ? (
                  <tr className="bg-slate-50/80">
                    <td className="px-3 py-2.5 text-slate-400">—</td>
                    <td className="px-3 py-2.5 font-semibold text-slate-800" colSpan={3}>ยอดคงเหลือปัจจุบัน / ปลายงวด</td>
                    <td className={`px-3 py-2.5 text-right font-bold tabular-nums ${closingBalance.danger ? "text-red-700" : ""}`}>{closingBalance.text}</td>
                  </tr>
                ) : (
                  <tr className="bg-slate-50/50">
                    <td className="px-3 py-2.5 text-slate-400">—</td>
                    <td className="px-3 py-2.5 font-semibold text-slate-800" colSpan={3}>ยอดยกมา (Brought Forward)</td>
                    <td className={`px-3 py-2.5 text-right font-bold tabular-nums ${broughtBalance.danger ? "text-red-700" : ""}`}>{broughtBalance.text}</td>
                  </tr>
                )}
                {movements.map((row) => {
                  const inbound = countMode ? row.in_count_qty : row.in_recipe_qty;
                  const outbound = countMode ? row.out_count_qty : row.out_recipe_qty;
                  const balance = balanceCell(row.balance_count_qty, row.balance_recipe_qty, countMode, card);
                  const badge = movementBadge(row.tx_type);
                  const inboundText = countMode ? countMoveText(row, "in", card) : inbound ? qty(inbound) : "—";
                  const outboundText = countMode ? countMoveText(row, "out", card) : outbound ? qty(outbound) : "—";
                  return (
                    <tr key={row.id}>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <p className="font-medium text-slate-700">{formatShortDateTH(row.tx_datetime_th)} {formatTimeHHMM(row.tx_datetime_th)}</p>
                        <p className="text-[11px] text-slate-400">{row.actor_name || "—"}</p>
                        {row.location_name_th ? <p className="text-[11px] text-slate-500">{row.location_name_th}</p> : null}
                        {row.notes ? <p className="max-w-48 text-[11px] text-slate-500">{row.notes}</p> : null}
                      </td>
                      <td className="px-3 py-2.5"><span className={`inline-flex rounded-md px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${badge.className}`}>{badge.label}</span></td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${inboundText !== "—" ? "font-semibold text-emerald-600" : "text-slate-300"}`}>{inboundText}</td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${outboundText !== "—" ? "font-semibold text-rose-600" : "text-slate-300"}`}>{outboundText}</td>
                      <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${balance.danger ? "text-red-700" : ""}`}>{balance.text}</td>
                    </tr>
                  );
                })}
                {newestFirst ? (
                  <tr className="bg-slate-50/50">
                    <td className="px-3 py-2.5 text-slate-400">—</td>
                    <td className="px-3 py-2.5 font-semibold text-slate-800" colSpan={3}>ยอดยกมา (Brought Forward)</td>
                    <td className={`px-3 py-2.5 text-right font-bold tabular-nums ${broughtBalance.danger ? "text-red-700" : ""}`}>{broughtBalance.text}</td>
                  </tr>
                ) : null}
              </tbody>
              {newestFirst ? null : (
                <tfoot>
                  <tr className="border-t bg-slate-50/80">
                    <td className="px-3 py-2.5 text-right text-xs font-semibold" colSpan={4}>ยอดคงเหลือปลายงวด</td>
                    <td className={`px-3 py-2.5 text-right text-sm font-bold tabular-nums ${closingBalance.danger ? "text-red-700" : ""}`}>{closingBalance.text}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
