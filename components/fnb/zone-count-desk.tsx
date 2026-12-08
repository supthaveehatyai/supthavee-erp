"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { emptyExpiryLot, MfdExpiryLotEditor, resolvedExpiry, type ExpiryLotDraft } from "@/components/fnb/mfd-expiry-lot-editor";
import { UomLadderModal } from "@/components/fnb/uom-ladder-modal";
import { fileToWebp, blockWindowFileDrop } from "@/lib/fnb/client-webp";
import { FnbApprovalBanner } from "@/app/fnb/approvals/fnb-approvals-workspace";
import { StoreItemProposalModal } from "@/components/fnb/store-item-proposal-modal";
import { WarehouseToBackroomButton } from "@/components/fnb/warehouse-to-backroom-modal";
import { listZoneCountDeskAction, saveZoneItemCountAction, setItemCoverFromUploadAction } from "@/lib/actions/fnb-zone-uom";
import { FNB_OVERVIEW_CATEGORIES } from "@/lib/utils/fnb-inventory-groups";

type Desk = Awaited<ReturnType<typeof listZoneCountDeskAction>>["data"];
type Line = { qty: string; label: string; multiplier: number };

const pastel = ["bg-rose-100 text-rose-800", "bg-amber-100 text-amber-800", "bg-emerald-100 text-emerald-800", "bg-sky-100 text-sky-800", "bg-violet-100 text-violet-800"];

function draftKey(branch: string, date: string, zone: string, itemId: string) {
  return `fnb-count:${branch}:${date}:${zone}:${itemId}`;
}

function openKey(branch: string, date: string, zone: string, itemId: string) {
  return `fnb-count-open:${branch}:${date}:${zone}:${itemId}`;
}

function lotsKey(branch: string, date: string, zone: string, itemId: string) {
  return `fnb-count-lots:${branch}:${date}:${zone}:${itemId}`;
}

function clockOf(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 16);
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(date);
}

export function ZoneCountDesk(props: { branch: string; workDate: string; brand: string; staffName: string; stage: string; admin?: boolean; actorSource?: "desktop" | "liff"; onDataChanged?: () => void }) {
  const [desk, setDesk] = useState<Desk>({ zones: [], items: [], conversions: [], saved: [], todayMoves: [] });
  const [itemProposal, setItemProposal] = useState(false);
  const [zone, setZone] = useState("");
  const [query, setQuery] = useState("");
  const [openCat, setOpenCat] = useState<Record<string, boolean>>({});
  const [lines, setLines] = useState<Record<string, Line[]>>({});
  const [openG, setOpenG] = useState<Record<string, string>>({});
  const [lots, setLots] = useState<Record<string, ExpiryLotDraft[]>>({});
  const [lotOpen, setLotOpen] = useState<Record<string, boolean>>({});
  const [savedAt, setSavedAt] = useState<Record<string, string>>({});
  const [uomItem, setUomItem] = useState<string>("");
  const [quickUom, setQuickUom] = useState(false);
  const [skippedUom, setSkippedUom] = useState<Record<string, boolean>>({});
  const [pulled, setPulled] = useState<Record<string, { qty: number; zone: string }>>({});
  useEffect(() => blockWindowFileDrop(), []);
  function releaseMoved(itemId: string, detail?: { qty: number; fromLocationCode: string; toLocationCode: string }) {
    const zones = desk.zones;
    const source = zones.find((row) => row.mapped === detail?.fromLocationCode);
    setLines((current) => {
      const next = { ...current };
      for (const row of zones) delete next[`${row.code}:${itemId}`];
      return next;
    });
    if (typeof window !== "undefined") {
      for (const row of zones) window.localStorage.removeItem(draftKey(props.branch, props.workDate, row.code, itemId));
    }
    if (source && detail) setPulled((current) => ({ ...current, [`${source.code}:${itemId}`]: { qty: detail.qty, zone: source.code } }));
    reload();
    props.onDataChanged?.();
  }
  function reload() {
    void listZoneCountDeskAction(props.branch, props.workDate).then((loaded) => {
      setDesk(loaded.data);
      setZone((current) => current || loaded.data.zones[0]?.code || "");
    });
  }
  useEffect(() => { reload(); }, [props.branch, props.workDate]);
  const currentZone = desk.zones.find((row) => row.code === zone);
  const savedInZone = desk.saved.filter((row) => row.zone === zone);
  function cellKey(itemId: string) { return `${zone}:${itemId}`; }
  function savedRecord(itemId: string) { return savedInZone.find((row) => row.itemId === itemId); }
  function rowsOf(itemId: string, countUom: string): Line[] {
    const cached = lines[cellKey(itemId)];
    if (cached) return cached;
    const recorded = savedRecord(itemId);
    if (recorded && recorded.rows.length > 0) return recorded.rows.map((row) => ({ qty: row.qty ? String(row.qty) : "", label: row.label || countUom, multiplier: row.multiplier || 1 }));
    const raw = typeof window === "undefined" ? "" : window.localStorage.getItem(draftKey(props.branch, props.workDate, zone, itemId)) || "";
    if (raw) {
      try { return JSON.parse(raw) as Line[]; } catch { /* fresh row */ }
    }
    const units = desk.conversions.filter((row) => row.itemId === itemId);
    const front = zone === "ZONE_1_BAR_DISPLAY" || currentZone?.allowOpen === true;
    if (front) {
      const zoned = units.find((row) => row.zones.includes("ZONE_1_BAR_DISPLAY"));
      return [{ qty: "", label: zoned?.label || countUom, multiplier: zoned?.multiplier || 1 }];
    }
    const pack = units.find((row) => row.zones.includes(zone)) || units[0];
    return [{ qty: "", label: pack?.label || countUom, multiplier: pack?.multiplier || 1 }];
  }
  function openOf(itemId: string): string {
    const key = cellKey(itemId);
    if (openG[key] != null) return openG[key];
    const recorded = savedRecord(itemId);
    if (recorded) return recorded.openWeight > 0 ? String(recorded.openWeight) : "";
    return typeof window === "undefined" ? "" : window.localStorage.getItem(openKey(props.branch, props.workDate, zone, itemId)) || "";
  }
  function lotsOf(itemId: string): ExpiryLotDraft[] {
    const key = cellKey(itemId);
    if (lots[key]) return lots[key];
    const recorded = savedRecord(itemId);
    if (recorded && recorded.lots.length > 0) return recorded.lots as ExpiryLotDraft[];
    const raw = typeof window === "undefined" ? "" : window.localStorage.getItem(lotsKey(props.branch, props.workDate, zone, itemId)) || "";
    if (!raw) return [];
    try { return JSON.parse(raw) as ExpiryLotDraft[]; } catch { return []; }
  }
  function setRows(itemId: string, next: Line[]) {
    setLines((current) => ({ ...current, [cellKey(itemId)]: next }));
    window.localStorage.setItem(draftKey(props.branch, props.workDate, zone, itemId), JSON.stringify(next));
  }
  const visible = useMemo(() => desk.items.filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase())).sort((left, right) => left.walk - right.walk || left.name.localeCompare(right.name, "th")), [desk.items, query]);
  function needsPack(item: Desk["items"][number]): boolean {
    const back = zone === "ZONE_2_BACKROOM" || zone === "ZONE_3_FLOOR2_WAREHOUSE";
    if (!back || item.locked) return false;
    const none = desk.conversions.every((row) => row.itemId !== item.id);
    return item.category === "BAKERY_FROZEN" || none;
  }
  function openPack(itemId: string, quick: boolean) {
    setQuickUom(quick);
    setUomItem(itemId);
  }
  async function save(itemId: string) {
    const item = desk.items.find((row) => row.id === itemId);
    if (!item || !zone) return;
    const saved = await saveZoneItemCountAction({
      branchCode: props.branch,
      countDate: props.workDate,
      zoneCode: zone,
      itemId,
      rows: rowsOf(itemId, item.countUom).map((row) => ({ qty: Number(row.qty) || 0, label: row.label, multiplier: row.multiplier })),
      openWeight: currentZone?.allowOpen && item.category === "RAW_MATERIAL" && (item.recipeUom === "g" || item.recipeUom === "ml") && !item.catchWeight ? Number(openOf(itemId)) || 0 : 0,
      lotPacks: lotsOf(itemId).reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0),
      lots: lotsOf(itemId).map((lot) => ({ entry_mode: lot.entry_mode, mfg_date: lot.mfg_date, shelf_life_value: lot.shelf_life_value, shelf_life_unit: lot.shelf_life_unit, expiry_date: resolvedExpiry(lot) || "", qty: lot.qty })),
      stage: props.stage,
    });
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกไม่สำเร็จ"); return; }
    const clock = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(new Date(saved.data.at));
    setSavedAt((current) => ({ ...current, [`${zone}:${itemId}`]: clock }));
    toast.success(`บันทึก ${item.code} แล้ว`);
    reload();
  }
  async function cover(itemId: string, file: File) {
    const webp = await fileToWebp(file);
    const body = new FormData();
    body.set("file", new File([webp.blob], "cover.jpg", { type: "image/jpeg" }));
    body.set("branchCode", props.branch);
    const response = await fetch("/api/fnb/upload-photo", { method: "POST", body });
    const data = await response.json() as { publicUrl?: string; error?: string };
    if (!data.publicUrl) { toast.error(data.error || "อัปโหลดรูปไม่สำเร็จ"); return; }
    const path = data.publicUrl.split("/fnb_operations/")[1]?.split("?")[0] || "";
    const saved = await setItemCoverFromUploadAction(itemId, data.publicUrl, path);
    if (saved.error) toast.error(saved.error);
    else { toast.success("บันทึกรูปปกแล้ว"); reload(); }
  }
  return (
    <section className="space-y-3">
      <FnbApprovalBanner brand={props.brand} />
      <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white" onClick={() => setItemProposal(true)}>📦 ขอเพิ่ม / แก้ไข / ยกเลิกวัตถุดิบ</button>
      {itemProposal ? <StoreItemProposalModal brand={props.brand} branch={props.branch} onClose={() => setItemProposal(false)} /> : null}
      <WarehouseToBackroomButton branch={props.branch} brand={props.brand} actorSource={props.actorSource || "desktop"} items={desk.items.map((item) => ({ id: item.id, code: item.code, name: item.name, uom: item.countUom, packsPerCarton: item.packsPerCarton, cartonLabel: item.cartonUomLabel }))} onMoved={releaseMoved} />
      <article className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">
        <p className="font-semibold">📋 ประวัติย้ายของระหว่างคลังในร้านวันนี้ ({desk.todayMoves.length} รายการ)</p>
        {desk.todayMoves.length === 0 ? <p className="text-xs text-sky-800">ยังไม่มียอดย้ายในวันนี้</p> : desk.todayMoves.slice(0, 12).map((move) => (
          <p key={move.id} className="mt-1 text-xs leading-5">{clockOf(move.at)} · {move.staffName || "พนักงาน"} · {move.itemCode} {move.itemName} {move.qty} {move.uom} · {move.fromZoneName} ➡️ {move.toZoneName}</p>
        ))}
      </article>
      <div className="flex flex-wrap gap-2">
        {desk.zones.map((row, index) => {
          const done = desk.saved.filter((item) => item.zone === row.code).length;
          const label = /^\d+\.\s/.test(row.name) ? row.name : `${index + 1}. ${row.name}`;
          return <button key={row.code} type="button" className={`rounded-full px-3 py-1 text-sm ${zone === row.code ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setZone(row.code)}>{label} · บันทึกแล้ว {done}/{desk.items.length}</button>;
        })}
      </div>
      <input className="h-10 w-full rounded-md border px-3 text-sm" placeholder="🔍 ค้นหาชื่อ/รหัสสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
      {FNB_OVERVIEW_CATEGORIES.map((group) => {
        const rows = visible.filter((item) => item.category === group.key);
        if (rows.length === 0) return null;
        const done = rows.filter((item) => savedInZone.some((row) => row.itemId === item.id) || savedAt[`${zone}:${item.id}`]).length;
        const opened = query.trim().length > 0 ? true : openCat[group.key] === true;
        return (
          <article key={group.key} className="overflow-hidden rounded-xl border bg-white">
            <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-semibold" onClick={() => setOpenCat((current) => ({ ...current, [group.key]: !opened }))}>
              <span>{group.label}</span><span>บันทึกแล้ว {done}/{rows.length}</span>
            </button>
            {opened ? rows.map((item) => {
              const units = [{ label: item.countUom, multiplier: 1 }, ...desk.conversions.filter((row) => row.itemId === item.id).map((row) => ({ label: row.label, multiplier: row.multiplier }))].filter((unit, index, list) => list.findIndex((row) => row.label === unit.label) === index);
              const entry = rowsOf(item.id, item.countUom);
              const total = entry.reduce((sum, row) => sum + (Number(row.qty) || 0) * row.multiplier, 0);
              const clock = savedAt[`${zone}:${item.id}`] || (savedInZone.find((row) => row.itemId === item.id)?.at ? new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(new Date(savedInZone.find((row) => row.itemId === item.id)?.at || "")) : "");
              const lotQty = lotsOf(item.id).reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
              const showOpen = currentZone?.allowOpen === true && item.category === "RAW_MATERIAL" && (item.recipeUom === "g" || item.recipeUom === "ml") && !item.catchWeight;
              return (
                <div key={item.id} className="space-y-2 border-t p-3">
                  <div className="flex items-center gap-2">
                    {item.image ? <img src={item.image} alt="" className="h-11 w-11 rounded-lg object-cover" /> : <span className={`flex h-11 w-11 items-center justify-center rounded-lg text-xs font-bold ${pastel[item.code.length % pastel.length]}`}>{item.code.slice(0, 2)}</span>}
                    <label className="text-xs text-slate-500">📷<input className="hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; if (file) void cover(item.id, file); }} /></label>
                    <div className="min-w-0 flex-1">
                      <p className="text-base font-bold leading-snug text-slate-900">{item.name}</p>
                      <p className="text-xs font-mono text-slate-500">{item.code}</p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${clock ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-600"}`}>{clock ? `✅ บันทึกแล้ว ${clock}` : "รอตรวจนับ"}</span>
                    {desk.conversions.some((row) => row.itemId === item.id && row.pending) ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⏳ รอผู้จัดการ/ผู้บริหารอนุมัติล็อก</span> : null}
                  </div>
                  {entry.map((line, index) => (
                    <div key={index} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="rounded bg-slate-100 px-2 py-1 text-xs">{currentZone?.name || zone}</span>
                      <input className="h-10 w-20 rounded-md border px-2 text-base" type="text" inputMode="decimal" value={line.qty} onFocus={() => { if (needsPack(item) && !skippedUom[item.id]) openPack(item.id, true); }} onChange={(event) => setRows(item.id, entry.map((row, rowIndex) => rowIndex === index ? { ...row, qty: event.target.value } : row))} />
                      <select className="h-10 rounded-md border px-2" value={line.label} onChange={(event) => {
                        const unit = units.find((row) => row.label === event.target.value) || units[0];
                        setRows(item.id, entry.map((row, rowIndex) => rowIndex === index ? { ...row, label: unit.label, multiplier: unit.multiplier } : row));
                      }}>{units.map((unit) => <option key={unit.label}>{unit.label}</option>)}</select>
                    </div>
                  ))}
                  <button type="button" className="text-sm text-[var(--fnb-brand)]" onClick={() => setRows(item.id, [...entry, { qty: "", label: item.countUom, multiplier: 1 }])}>+ เพิ่มหน่วยย่อย</button>
                  {showOpen ? <label className="block text-xs">น้ำหนักแพ็คเปิดค้าง (g/ml)<input className="mt-1 h-10 w-28 rounded-md border px-2 text-base" type="text" inputMode="decimal" value={openOf(item.id)} onChange={(event) => { setOpenG((current) => ({ ...current, [cellKey(item.id)]: event.target.value })); window.localStorage.setItem(openKey(props.branch, props.workDate, zone, item.id), event.target.value); }} /></label> : null}
                  <p className="rounded-md bg-sky-50 px-2 py-1 text-sm text-sky-950">รวมยอดในคลังนี้: {entry.filter((row) => Number(row.qty) > 0).map((row) => `${row.qty} ${row.label}`).join(" + ") || "0"} = {total} {item.countUom}</p>
                  {desk.todayMoves.some((move) => move.itemCode === item.code) || pulled[`${zone}:${item.id}`] ? <p className="rounded-md bg-emerald-50 px-2 py-1 text-sm text-emerald-900">📦 อัปเดตยอดย้ายคลังทั้งต้นทางและปลายทางแล้ว</p> : null}
                  <button type="button" className="text-xs underline" onClick={() => setLotOpen((current) => ({ ...current, [cellKey(item.id)]: !current[cellKey(item.id)] }))}>{lotOpen[cellKey(item.id)] ? "หุบวันหมดอายุ" : "📅 กางระบุวันผลิตจีน (MFD) / วันหมดอายุ (EXP)"}</button>
                  {lotOpen[cellKey(item.id)] ? <MfdExpiryLotEditor lots={lotsOf(item.id).length ? lotsOf(item.id) : [emptyExpiryLot()]} countUom={item.countUom} expectedQty={["MERCHANDISE", "EQUIPMENT_CAPEX", "CLEANING_SUPPLY"].includes(item.category) ? undefined : total} onChange={(next) => { setLots((current) => ({ ...current, [cellKey(item.id)]: next })); window.localStorage.setItem(lotsKey(props.branch, props.workDate, zone, item.id), JSON.stringify(next)); }} /> : null}
                  {!["MERCHANDISE", "EQUIPMENT_CAPEX", "CLEANING_SUPPLY"].includes(item.category) && total > 0 && lotQty < total ? <p className="text-sm font-semibold text-red-700">🔴 ข้อมูลวันหมดอายุยังไม่ครบ</p> : null}
                  <div className="flex gap-2">
                    <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => { void save(item.id); }}>💾 บันทึก</button>
                    {needsPack(item) ? <button type="button" className="rounded-md bg-amber-500 px-3 py-2 text-sm font-semibold text-white" onClick={() => openPack(item.id, true)}>⚡ กำหนดหน่วยแพ็ค/กล่อง (ใช้ได้ทันที)</button> : null}
                    <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => openPack(item.id, false)}>{item.locked && !props.admin ? "🔒 ล็อกหน่วยนับมาตรฐานแล้ว" : "⚙️ ตั้งค่า/แก้หน่วยนับ"}</button>
                  </div>
                </div>
              );
            }) : null}
          </article>
        );
      })}
      {uomItem ? (() => {
        const item = desk.items.find((row) => row.id === uomItem);
        if (!item) return null;
        return <UomLadderModal key={`${item.id}-${quickUom ? "quick" : "edit"}`} brand={props.brand} branch={props.branch} itemId={item.id} code={item.code} name={item.name} countUom={item.countUom} recipeUom={item.recipeUom} recipePer={item.recipePer} locked={item.locked} admin={props.admin === true} quick={quickUom} onClose={() => setUomItem("")} onSkip={() => { setSkippedUom((current) => ({ ...current, [item.id]: true })); setUomItem(""); }} onSaved={() => { setLines((current) => { const next = { ...current }; delete next[cellKey(item.id)]; return next; }); window.localStorage.removeItem(draftKey(props.branch, props.workDate, zone, item.id)); reload(); }} />;
      })() : null}
    </section>
  );
}
