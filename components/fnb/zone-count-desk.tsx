"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { emptyExpiryLot, MfdExpiryLotEditor, resolvedExpiry, resolvedMfgDate, type ExpiryLotDraft } from "@/components/fnb/mfd-expiry-lot-editor";
import { UomLadderModal } from "@/components/fnb/uom-ladder-modal";
import { fileToWebp, blockWindowFileDrop } from "@/lib/fnb/client-webp";
import { FnbApprovalBanner } from "@/app/fnb/approvals/fnb-approvals-workspace";
import { StoreItemProposalModal } from "@/components/fnb/store-item-proposal-modal";
import { WarehouseToBackroomButton } from "@/components/fnb/warehouse-to-backroom-modal";
import { listZoneCountDeskAction, saveZoneItemCountAction, setItemCoverFromUploadAction } from "@/lib/actions/fnb-zone-uom";
import { listBranchStockVoidStatusesAction } from "@/lib/actions/fnb-stock-voids";
import { StockVoidRequestModal } from "@/components/fnb/stock-void-request-modal";
import { FNB_OVERVIEW_CATEGORIES } from "@/lib/utils/fnb-inventory-groups";

type Desk = Awaited<ReturnType<typeof listZoneCountDeskAction>>["data"];
type Line = { qty: string; label: string; multiplier: number; isBaseUnit?: boolean; shortLabel?: string };
type UnitChoice = { label: string; shortLabel: string; multiplier: number; isBaseUnit: boolean };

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

function isFrontSubUnitCount(item: Desk["items"][number], zoneCode: string, zoneObj?: Desk["zones"][number]): boolean {
  return (zoneCode === "ZONE_1_BAR_DISPLAY" || zoneCode.toUpperCase().includes("FRONT") || (zoneObj?.mapped || "").toUpperCase().includes("FRONT")) && (item.recipeUom === "g" || item.recipeUom === "ml") && !item.catchWeight && item.recipePer > 1;
}

function clockOf(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 16);
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(date);
}

export function ZoneCountDesk(props: { branch: string; workDate: string; brand: string; staffName: string; stage: string; admin?: boolean; actorSource?: "desktop" | "liff"; onDataChanged?: () => void; onSwitchToReceive?: () => void }) {
  const [desk, setDesk] = useState<Desk>({ zones: [], items: [], conversions: [], saved: [], todayMoves: [], existingLots: [] });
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
  const [voidMove, setVoidMove] = useState<Desk["todayMoves"][number] | null>(null);
  const [voids, setVoids] = useState<{ targetId: string; status: string }[]>([]);
  const [bulkCountConfirmed, setBulkCountConfirmed] = useState(false);
  useEffect(() => blockWindowFileDrop(), []);
  useEffect(() => { setBulkCountConfirmed(false); }, [props.branch]);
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
  useEffect(() => {
    void listBranchStockVoidStatusesAction(props.branch, props.workDate).then((loaded) => setVoids(loaded.data ?? []));
  }, [props.branch, props.workDate, desk.todayMoves.length]);
  const currentZone = desk.zones.find((row) => row.code === zone);
  const savedInZone = desk.saved.filter((row) => row.zone === zone);
  function cellKey(itemId: string) { return `${zone}:${itemId}`; }
  function savedRecord(itemId: string) { return savedInZone.find((row) => row.itemId === itemId); }
  function unitsOf(item: Desk["items"][number]): UnitChoice[] {
    const list: UnitChoice[] = [{ label: item.countUom, shortLabel: item.countUom, multiplier: 1, isBaseUnit: false }];
    if (!item.catchWeight && (item.recipeUom === "g" || item.recipeUom === "ml") && item.recipePer > 1) {
      list.push({
        label: item.recipeUom === "g" ? `กรัม (g) · หน่วยย่อยหน้าบาร์ (${item.recipePer.toLocaleString("th-TH")} g/${item.countUom})` : `มิลลิลิตร (ml) · หน่วยย่อยหน้าบาร์ (${item.recipePer.toLocaleString("th-TH")} ml/${item.countUom})`,
        shortLabel: item.recipeUom,
        multiplier: 1 / item.recipePer,
        isBaseUnit: true,
      });
    }
    const legacyCarton = item.recipePer > 500 && item.countUom === "ลัง";
    if (item.recipeUom === "pcs" && !item.catchWeight && item.recipePer > 1 && item.baseUomLabel && item.baseUomLabel !== item.countUom && !legacyCarton) {
      list.push({
        label: `${item.baseUomLabel} (เศษแยก · ${item.recipePer} ${item.baseUomLabel}/${item.countUom})`,
        shortLabel: item.baseUomLabel,
        multiplier: 1 / item.recipePer,
        isBaseUnit: true,
      });
    }
    const conversions = desk.conversions.filter((row) => row.itemId === item.id);
    if (item.packsPerCarton >= 2 && !conversions.some((row) => Math.abs(row.multiplier - item.packsPerCarton) < 0.001)) {
      const carton = item.cartonUomLabel || "ลัง";
      list.push({ label: `${carton} (${item.packsPerCarton} ${item.countUom})`, shortLabel: carton, multiplier: item.packsPerCarton, isBaseUnit: false });
    }
    for (const row of conversions) {
      list.push({ label: row.label, shortLabel: row.shortName || row.label.split("(")[0]?.trim() || row.label, multiplier: row.multiplier, isBaseUnit: row.multiplier > 0 && row.multiplier < 1 });
    }
    return list.filter((unit, index, all) => all.findIndex((row) => row.label === unit.label) === index);
  }
  function adoptLine(row: { qty: string | number; label: string; multiplier: number; isBaseUnit?: boolean }, units: UnitChoice[], countUom: string): Line {
    const base = row.isBaseUnit === true || (Number(row.multiplier) > 0 && Number(row.multiplier) < 1);
    const match = base
      ? units.find((unit) => unit.isBaseUnit)
      : units.find((unit) => unit.label === row.label) || units.find((unit) => !unit.isBaseUnit && Math.abs(unit.multiplier - (Number(row.multiplier) || 1)) < 0.001);
    const unit = match || { label: row.label || countUom, shortLabel: (row.label || countUom).split("(")[0]?.trim() || countUom, multiplier: Number(row.multiplier) || 1, isBaseUnit: base };
    return { qty: row.qty ? String(row.qty) : "", label: unit.label, shortLabel: unit.shortLabel, multiplier: unit.multiplier, isBaseUnit: unit.isBaseUnit };
  }
  function rowsOf(item: Desk["items"][number]): Line[] {
    const cached = lines[cellKey(item.id)];
    if (cached) return cached;
    const units = unitsOf(item);
    const recorded = savedRecord(item.id);
    if (recorded && recorded.rows.length > 0) return recorded.rows.map((row) => adoptLine(row, units, item.countUom));
    const raw = typeof window === "undefined" ? "" : window.localStorage.getItem(draftKey(props.branch, props.workDate, zone, item.id)) || "";
    if (raw) {
      try { return (JSON.parse(raw) as Line[]).map((row) => adoptLine(row, units, item.countUom)); } catch { /* fresh row */ }
    }
    if (isFrontSubUnitCount(item, zone, currentZone)) {
      const base = units.find((unit) => unit.isBaseUnit && (unit.shortLabel === "g" || unit.shortLabel === "ml"));
      if (base) return [{ qty: "", label: base.label, shortLabel: base.shortLabel, multiplier: base.multiplier, isBaseUnit: true }];
    }
    const preferSubUnit = zone === "ZONE_1_BAR_DISPLAY" || currentZone?.preferCarton === false || currentZone?.allowOpen === true;
    if (preferSubUnit) return [{ qty: "", label: item.countUom, shortLabel: item.countUom, multiplier: 1, isBaseUnit: false }];
    const conversions = desk.conversions.filter((row) => row.itemId === item.id);
    const pack = conversions.find((row) => row.zones.includes(zone)) || conversions[0];
    const match = pack ? units.find((unit) => unit.label === pack.label) || units.find((unit) => !unit.isBaseUnit && Math.abs(unit.multiplier - pack.multiplier) < 0.001) : undefined;
    if (match) return [{ qty: "", label: match.label, shortLabel: match.shortLabel, multiplier: match.multiplier, isBaseUnit: match.isBaseUnit }];
    return [{ qty: "", label: item.countUom, shortLabel: item.countUom, multiplier: 1, isBaseUnit: false }];
  }
  function countBar(item: Desk["items"][number], entry: Line[]): string {
    const active = entry.filter((row) => Number(row.qty) > 0);
    const gramItem = (item.recipeUom === "g" || item.recipeUom === "ml") && !item.catchWeight && item.recipePer > 1;
    if (gramItem && (entry.some((row) => row.isBaseUnit) || Number(openOf(item.id)) > 0)) {
      const usesBase = entry.some((row) => row.isBaseUnit);
      const totalGrams = Math.round(entry.reduce((sum, row) => sum + (Number(row.qty) || 0) * (row.isBaseUnit ? 1 : row.multiplier * item.recipePer), 0) + (usesBase ? 0 : Number(openOf(item.id)) || 0));
      if (totalGrams < item.recipePer) return `${totalGrams.toLocaleString("th-TH")} ${item.recipeUom}`;
      const packs = Math.floor(totalGrams / item.recipePer);
      const rem = totalGrams - packs * item.recipePer;
      return rem > 0
        ? `${packs.toLocaleString("th-TH")} ${item.countUom} + ${rem.toLocaleString("th-TH")} ${item.recipeUom} (รวม ${totalGrams.toLocaleString("th-TH")} ${item.recipeUom})`
        : `${packs.toLocaleString("th-TH")} ${item.countUom} (รวม ${totalGrams.toLocaleString("th-TH")} ${item.recipeUom})`;
    }
    const discrete = item.recipeUom === "pcs" && !item.catchWeight && item.recipePer > 1 && Boolean(item.baseUomLabel);
    const nameOf = (row: Line) => row.isBaseUnit ? item.baseUomLabel : (row.shortLabel || row.label.split("(")[0]?.trim() || item.countUom);
    if (!discrete) {
      const total = entry.reduce((sum, row) => sum + (Number(row.qty) || 0) * row.multiplier, 0);
      const shown = active.map((row) => `${row.qty} ${nameOf(row)}`).join(" + ") || "0";
      const clean = Math.abs(total - Math.round(total)) < 0.0001 ? String(Math.round(total)) : String(Math.round(total * 100) / 100);
      return `${shown} = ${clean} ${item.countUom}`;
    }
    const exact = Math.round(entry.reduce((sum, row) => sum + (Number(row.qty) || 0) * (row.isBaseUnit ? 1 : row.multiplier * item.recipePer), 0));
    if (exact <= 0) return "0";
    const packs = Math.trunc(exact / item.recipePer);
    const rem = exact - packs * item.recipePer;
    if (packs === 0) return `${rem} ${item.baseUomLabel} (จาก${item.countUom}ละ ${item.recipePer} ${item.baseUomLabel})`;
    const shown = active.map((row) => `${Number.isInteger(Number(row.qty)) ? String(Number(row.qty)) : row.qty} ${nameOf(row)}`).join(" + ");
    if (rem === 0) return shown;
    return `${shown} (รวม ${exact} ${item.baseUomLabel})`;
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
    const existing = (desk.existingLots ?? []).filter((lot) => lot.zone === zone && lot.itemId === itemId);
    if (raw) {
      try {
        const drafted = JSON.parse(raw) as ExpiryLotDraft[];
        const draftEmpty = drafted.every((lot) => Number(lot.qty) <= 0);
        const dbHasQty = existing.some((lot) => Number(lot.qty) > 0);
        if (!(draftEmpty && dbHasQty)) return drafted;
      } catch { /* ใช้ล็อตคงเหลือในคลังแทน */ }
    }
    return existing.map((lot) => ({
      entry_mode: lot.entry_mode === "MFD" ? "MFD" as const : "EXP" as const,
      mfg_date: lot.mfg_date,
      stamp_raw: (lot.entry_mode === "MFD" ? lot.mfg_date : lot.expiry_date).replace(/-/g, ""),
      shelf_life_value: "12",
      shelf_life_unit: "MONTHS" as const,
      expiry_date: lot.expiry_date,
      qty: lot.qty,
    }));
  }
  function setRows(itemId: string, next: Line[]) {
    setLines((current) => ({ ...current, [cellKey(itemId)]: next }));
    window.localStorage.setItem(draftKey(props.branch, props.workDate, zone, itemId), JSON.stringify(next));
  }
  const visible = useMemo(() => desk.items.filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase())).sort((left, right) => left.walk - right.walk || left.name.localeCompare(right.name, "th")), [desk.items, query]);
  function needsPack(item: Desk["items"][number]): boolean {
    if (item.packsPerCarton >= 2) return false;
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
    const entry = rowsOf(item);
    const usesBaseUnit = entry.some((row) => row.isBaseUnit === true);
    const total = entry.reduce((sum, row) => sum + (Number(row.qty) || 0) * row.multiplier, 0);
    if (isFrontSubUnitCount(item, zone, currentZone) && !usesBaseUnit && total >= 10) {
      const confirmed = window.confirm(`ยืนยันบันทึก ${item.code} ${item.name} จำนวน ${Math.round(total * 100) / 100} ${item.countUom} ลงในโซน "${currentZone?.name || "ตู้หน้า"}" ใช่หรือไม่?\n(หากกำลังนับคลังหลังร้านหรือชั้น 2 กรุณากดยกเลิกแล้วสลับปุ่มโซนด้านบน)`);
      if (!confirmed) return;
    }
    if (usesBaseUnit && typeof window !== "undefined") window.localStorage.removeItem(openKey(props.branch, props.workDate, zone, itemId));
    const sealedTotal = Math.floor(total + 0.0001);
    const rawLots = lotsOf(itemId);
    const touchedLots = rawLots.filter((lot) => Boolean(lot.mfg_date || lot.stamp_raw || lot.expiry_date) || Number(lot.qty) > 0);
    if (touchedLots.some((lot) => !resolvedExpiry(lot))) {
      toast.error("วันที่ผลิต/วันหมดอายุของล็อตยังไม่สมบูรณ์ กรุณาตรวจสอบวันที่ให้ขึ้นแถบคำนวณวันหมดอายุก่อนบันทึก");
      return;
    }
    let readyLots = touchedLots;
    if (readyLots.length === 1 && resolvedExpiry(readyLots[0]) && Number(readyLots[0].qty) <= 0 && sealedTotal > 0) {
      readyLots = [{ ...readyLots[0], qty: String(sealedTotal) }];
    }
    if (readyLots.length > 1 && readyLots.some((lot) => Boolean(lot.mfg_date || lot.stamp_raw || lot.expiry_date) && Number(lot.qty) <= 0)) {
      toast.error("กรุณาระบุจำนวนในแต่ละล็อตวันหมดอายุให้มากกว่า 0 หรือกดลบล็อตแถวที่ว่างออก");
      return;
    }
    if (sealedTotal === 0 && Number(openOf(itemId)) <= 0 && (desk.existingLots ?? []).some((lot) => lot.zone === zone && lot.itemId === itemId && Number(lot.qty) > 0)) {
      const confirmed = window.confirm("คลังนี้มีล็อตวันหมดอายุบันทึกอยู่ในระบบ การบันทึกยอดนับเป็น 0 จะล้างยอดและล็อตวันหมดอายุของคลังนี้ออก ยืนยันว่าของในคลังนี้หมดเกลี้ยง (0) จริงใช่หรือไม่?");
      if (!confirmed) return;
    }
    const hasTodayCount = Boolean(savedRecord(itemId));
    const hasZoneLots = (desk.existingLots ?? []).some((lot) => lot.zone === zone && lot.itemId === itemId);
    if (!bulkCountConfirmed && !isFrontSubUnitCount(item, zone, currentZone) && !hasTodayCount && !hasZoneLots && ((item.packsPerCarton >= 2 && sealedTotal >= item.packsPerCarton) || sealedTotal >= 10)) {
      const confirmed = window.confirm("คุณกำลังปรับเพิ่มสต็อกจำนวนมากผ่านหน้า 'นับสต็อก'\n• หากเป็นของที่มาส่งใหม่จากร้านค้า/ซัพพลายเออร์ แนะนำให้กด 'ยกเลิก' แล้วไปบันทึกที่เมนู '🚛 รับของมาส่งใหม่' เพื่อออกใบรับของชนบิลบัญชี\n• กด 'ตกลง' หากเป็นการตรวจนับเช็กสต็อกเดิมที่มีอยู่แล้วในคลังจริง");
      if (!confirmed) return;
      setBulkCountConfirmed(true);
    }
    const saved = await saveZoneItemCountAction({
      branchCode: props.branch,
      countDate: props.workDate,
      zoneCode: zone,
      itemId,
      rows: entry.map((row) => ({ qty: Number(row.qty) || 0, label: row.shortLabel || row.label.split("(")[0]?.trim() || row.label, multiplier: row.multiplier, isBaseUnit: row.isBaseUnit === true })),
      openWeight: usesBaseUnit ? 0 : (currentZone?.allowOpen && item.category === "RAW_MATERIAL" && (item.recipeUom === "g" || item.recipeUom === "ml") && !item.catchWeight ? Number(openOf(itemId)) || 0 : 0),
      lotPacks: readyLots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0),
      lots: readyLots.map((lot) => ({ entry_mode: lot.entry_mode, mfg_date: resolvedMfgDate(lot) || "", shelf_life_value: lot.shelf_life_value, shelf_life_unit: lot.shelf_life_unit, expiry_date: resolvedExpiry(lot) || "", qty: lot.qty })),
      stage: props.stage,
    });
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกไม่สำเร็จ"); return; }
    window.localStorage.removeItem(lotsKey(props.branch, props.workDate, zone, itemId));
    setLots((current) => {
      const next = { ...current };
      delete next[cellKey(itemId)];
      return next;
    });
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
  const presentCatKeys = FNB_OVERVIEW_CATEGORIES.filter((g) => visible.some((item) => item.category === g.key)).map((g) => g.key);
  const allCatsOpen = presentCatKeys.length > 0 && presentCatKeys.every((k) => openCat[k] === true);
  return (
    <section className="space-y-3">
      <FnbApprovalBanner brand={props.brand} />
      <article className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        <p>💡 หน้านี้สำหรับ &quot;ตรวจนับเช็กยอดคงเหลือจริงในคลัง&quot; · หากมีสินค้ามาส่งใหม่จากซัพพลายเออร์ กรุณาบันทึกที่เมนูรับของเข้าเพื่อออกใบรับของชนบิลบัญชี</p>
        {props.onSwitchToReceive ? <button type="button" className="mt-2 rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm font-semibold text-white" onClick={() => props.onSwitchToReceive?.()}>[ 🚛 ไปหน้ารับของมาส่งใหม่ ]</button> : null}
      </article>
      <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white" onClick={() => setItemProposal(true)}>📦 ขอเพิ่ม / แก้ไข / ยกเลิกวัตถุดิบ</button>
      {itemProposal ? <StoreItemProposalModal brand={props.brand} branch={props.branch} onClose={() => setItemProposal(false)} /> : null}
      <WarehouseToBackroomButton branch={props.branch} brand={props.brand} actorSource={props.actorSource || "desktop"} items={desk.items.map((item) => ({ id: item.id, code: item.code, name: item.name, uom: item.countUom, packsPerCarton: item.packsPerCarton, cartonLabel: item.cartonUomLabel }))} onMoved={releaseMoved} />
      <article className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">
        <p className="font-semibold">📋 ประวัติย้ายของระหว่างคลังในร้านวันนี้ ({desk.todayMoves.length} รายการ)</p>
        {desk.todayMoves.length === 0 ? <p className="text-xs text-sky-800">ยังไม่มียอดย้ายในวันนี้</p> : desk.todayMoves.slice(0, 12).map((move) => (
          <p key={move.id} className="mt-1 flex flex-wrap items-center gap-2 text-xs leading-5">
            <span>{clockOf(move.at)} · {move.staffName || "พนักงาน"} · {move.itemCode} {move.itemName} {move.qty} {move.uom} · {move.fromZoneName} ➡️ {move.toZoneName}</span>
            {voids.some((item) => item.targetId === move.id && item.status === "PENDING_APPROVAL") ? <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-950">⏳ รออนุมัติยกเลิก</span> : <button type="button" className="rounded-md border border-red-300 bg-white px-2 py-0.5 text-red-700" onClick={() => setVoidMove(move)}>[ 🚫 ขอยกเลิก ]</button>}
          </p>
        ))}
        {voidMove ? <StockVoidRequestModal open branch={props.branch} brand={props.brand} workDate={props.workDate} targetType="INTERNAL_ZONE_TRANSFER" targetId={voidMove.id} itemLabel={`${voidMove.itemCode} ${voidMove.itemName}`} movementDetail={`${voidMove.qty} ${voidMove.uom} · ${voidMove.fromZoneName} ➡️ ${voidMove.toZoneName}`} onClose={() => setVoidMove(null)} onDone={() => { setVoidMove(null); reload(); props.onDataChanged?.(); void listBranchStockVoidStatusesAction(props.branch, props.workDate).then((loaded) => setVoids(loaded.data ?? [])); }} /> : null}
      </article>
      <div className="flex flex-wrap gap-2">
        {desk.zones.map((row, index) => {
          const done = desk.saved.filter((item) => item.zone === row.code).length;
          const cleanName = row.name.replace(/^\d+\.\s*/, "");
          const label = `${index + 1}. ${cleanName}`;
          return <button key={row.code} type="button" className={`rounded-full px-3 py-1 text-sm ${zone === row.code ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setZone(row.code)}>{label} · บันทึกแล้ว {done}/{desk.items.length}</button>;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input className="h-10 min-w-48 flex-1 rounded-md border px-3 text-sm" placeholder="🔍 ค้นหาชื่อ/รหัสสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="h-10 shrink-0 rounded-md border bg-white px-3 text-xs font-semibold" onClick={() => setOpenCat(allCatsOpen ? {} : Object.fromEntries(presentCatKeys.map((k) => [k, true])))}>{allCatsOpen ? "[ ยุบทุกหมวด ]" : "[ ขยายทุกหมวด ]"}</button>
      </div>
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
              const units = unitsOf(item);
              const entry = rowsOf(item);
              const total = entry.reduce((sum, row) => sum + (Number(row.qty) || 0) * row.multiplier, 0);
              const sealedTotal = Math.floor(total + 0.0001);
              const clock = savedAt[`${zone}:${item.id}`] || (savedInZone.find((row) => row.itemId === item.id)?.at ? new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(new Date(savedInZone.find((row) => row.itemId === item.id)?.at || "")) : "");
              const lotQty = lotsOf(item.id).reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
              const showOpen = currentZone?.allowOpen === true && item.category === "RAW_MATERIAL" && (item.recipeUom === "g" || item.recipeUom === "ml") && !item.catchWeight && !entry.some((row) => row.isBaseUnit);
              return (
                <div key={item.id} className="space-y-2 border-t p-3">
                  <div className="flex items-start gap-2">
                    {item.image ? <img src={item.image} alt="" className="h-11 w-11 shrink-0 rounded-lg object-cover" /> : <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${pastel[item.code.length % pastel.length]}`}>{item.code.slice(0, 2)}</span>}
                    <label className="shrink-0 text-xs text-slate-500">📷<input className="hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; if (file) void cover(item.id, file); }} /></label>
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-base font-bold leading-snug text-slate-900">{item.name}</p>
                      <p className="text-xs font-mono text-slate-500">{item.code}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <span className={`rounded-full px-2 py-0.5 text-xs ${clock ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-600"}`}>{clock ? `✅ บันทึกแล้ว ${clock}` : "รอตรวจนับ"}</span>
                        {desk.conversions.some((row) => row.itemId === item.id && row.pending) ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⏳ รอผู้จัดการ/ผู้บริหารอนุมัติล็อก</span> : null}
                      </div>
                    </div>
                  </div>
                  {entry.map((line, index) => (
                    <div key={index} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="rounded bg-slate-100 px-2 py-1 text-xs">{currentZone?.name || zone}</span>
                      <input className="h-10 w-20 rounded-md border px-2 text-base" type="text" inputMode="decimal" value={line.qty} onFocus={() => { if (needsPack(item) && !skippedUom[item.id]) openPack(item.id, true); }} onChange={(event) => setRows(item.id, entry.map((row, rowIndex) => rowIndex === index ? { ...row, qty: event.target.value } : row))} />
                      <select className="h-10 rounded-md border px-2" value={line.label} onChange={(event) => {
                        const unit = units.find((row) => row.label === event.target.value) || units[0];
                        setRows(item.id, entry.map((row, rowIndex) => rowIndex === index ? { ...row, label: unit.label, shortLabel: unit.shortLabel, multiplier: unit.multiplier, isBaseUnit: unit.isBaseUnit } : row));
                      }}>{units.map((unit) => <option key={unit.label}>{unit.label}</option>)}</select>
                    </div>
                  ))}
                  <button type="button" className="text-sm text-[var(--fnb-brand)]" onClick={() => {
                    const base = units.find((unit) => unit.isBaseUnit);
                    const first = entry[0];
                    const firstIsCount = Boolean(first) && first.isBaseUnit !== true && Math.abs(first.multiplier - 1) < 0.001 && (first.shortLabel || first.label) === item.countUom;
                    const next: Line = firstIsCount && base
                      ? { qty: "", label: base.label, shortLabel: base.shortLabel, multiplier: base.multiplier, isBaseUnit: true }
                      : { qty: "", label: item.countUom, shortLabel: item.countUom, multiplier: 1, isBaseUnit: false };
                    setRows(item.id, [...entry, next]);
                  }}>+ เพิ่มหน่วยย่อย</button>
                  {showOpen ? <label className="block text-xs">น้ำหนักแพ็คเปิดค้าง (g/ml)<input className="mt-1 h-10 w-28 rounded-md border px-2 text-base" type="text" inputMode="decimal" value={openOf(item.id)} onChange={(event) => { setOpenG((current) => ({ ...current, [cellKey(item.id)]: event.target.value })); window.localStorage.setItem(openKey(props.branch, props.workDate, zone, item.id), event.target.value); }} /></label> : null}
                  <p className="rounded-md bg-sky-50 px-2 py-1 text-sm text-sky-950">รวมยอดในคลังนี้: {countBar(item, entry)}</p>
                  {desk.todayMoves.some((move) => move.itemCode === item.code) || pulled[`${zone}:${item.id}`] ? <p className="rounded-md bg-emerald-50 px-2 py-1 text-sm text-emerald-900">📦 อัปเดตยอดย้ายคลังทั้งต้นทางและปลายทางแล้ว</p> : null}
                  {item.tracksExpiry ? <button type="button" className="flex w-full items-center justify-between rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm font-semibold text-amber-950" onClick={() => setLotOpen((current) => ({ ...current, [cellKey(item.id)]: !current[cellKey(item.id)] }))}>📅 วันหมดอายุล็อตในคลังนี้ (ระบุแล้ว {Math.round(lotQty * 100) / 100}/{Math.round(total * 100) / 100} {item.countUom}) {lotOpen[cellKey(item.id)] ? "⌃" : "⌄"}</button> : null}
                  {item.tracksExpiry && lotOpen[cellKey(item.id)] ? <MfdExpiryLotEditor lots={lotsOf(item.id).length ? lotsOf(item.id) : [emptyExpiryLot({ mode: item.defaultDateStampMode, shelfLifeValue: item.shelfLifeValue, shelfLifeUnit: item.shelfLifeUnit, initialQty: sealedTotal > 0 ? sealedTotal : undefined, packsPerCarton: item.packsPerCarton })]} countUom={item.countUom} expectedQty={total} packsPerCarton={isFrontSubUnitCount(item, zone, currentZone) ? 0 : item.packsPerCarton} allowDecimal={item.allowDecimal} defaults={{ mode: item.defaultDateStampMode, shelfLifeValue: item.shelfLifeValue, shelfLifeUnit: item.shelfLifeUnit }} onChange={(next) => { setLots((current) => ({ ...current, [cellKey(item.id)]: next })); window.localStorage.setItem(lotsKey(props.branch, props.workDate, zone, item.id), JSON.stringify(next)); }} /> : null}
                  {item.tracksExpiry && sealedTotal > 0 && lotQty < sealedTotal ? <p className="text-sm font-semibold text-red-700">🔴 ข้อมูลวันหมดอายุยังไม่ครบ</p> : null}
                  <div className="flex gap-2">
                    <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => { void save(item.id); }}>{`💾 บันทึก (${(currentZone?.name || zone).replace(/^\d+\.\s*/, "")})`}</button>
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
        return <UomLadderModal key={`${item.id}-${quickUom ? "quick" : "edit"}`} brand={props.brand} branch={props.branch} itemId={item.id} code={item.code} name={item.name} countUom={item.countUom} recipeUom={item.recipeUom} recipePer={item.recipePer} baseUomLabel={item.baseUomLabel} packsPerCarton={item.packsPerCarton} cartonUomLabel={item.cartonUomLabel} locked={item.locked} admin={props.admin === true} quick={quickUom} onClose={() => setUomItem("")} onSkip={() => { setSkippedUom((current) => ({ ...current, [item.id]: true })); setUomItem(""); }} onSaved={() => { setLines((current) => { const next = { ...current }; delete next[cellKey(item.id)]; return next; }); window.localStorage.removeItem(draftKey(props.branch, props.workDate, zone, item.id)); reload(); }} />;
      })() : null}
    </section>
  );
}
