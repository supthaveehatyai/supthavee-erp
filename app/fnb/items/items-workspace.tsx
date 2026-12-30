"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Package } from "lucide-react";
import { toast } from "sonner";
import Link from "next/link";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { OpenShelfLifePanel } from "@/components/fnb/open-shelf-life-panel";
import { StoreItemProposalModal } from "@/components/fnb/store-item-proposal-modal";
import { UomLadderModal } from "@/components/fnb/uom-ladder-modal";
import { UomReviewBanner } from "@/components/fnb/uom-review-banner";
import { QuickAddUomButton } from "@/components/fnb/quick-add-uom-button";
import { commitFnbPriceExcelAction, copySelectedItemsToBrandAction, deleteFnbItemPermanentlyAction, inspectFnbItemLifecycleImpactAction, listCopyableStarterItemsAction, listFnbMasterUomsAction, previewFnbPriceExcelAction, saveFnbItemAction, saveFnbVendorPackAction, setFnbItemActiveStatusAction, toggleDirectFrontReceiveAction, uploadFnbItemPhotoAction } from "@/lib/actions/fnb-items";
import { listPendingItemUomProposalsAction, submitStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { dateStampMode, shelfLifeLabel, shelfLifeUnit } from "@/lib/utils/fnb-expiry";
import { itemMatches } from "@/lib/fnb/item-search";
import { produceProfile } from "@/lib/utils/fnb-format";
import { FNB_BACKROOM_SCHEDULE_LABEL, FNB_BACKROOM_SCHEDULES, FNB_CATEGORY_LABEL, FNB_DISPLAY_SUB_GROUPS, FNB_FRONT_GROUPS, FNB_ITEM_CATEGORIES, FNB_VAT_MODES, FNB_WEEKDAY_OPTIONS, type FnbExcelPriceRow, type FnbItemRow, type FnbMasterUomRow, type FnbVendorPackRow } from "@/types/fnb";

const field = "h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-2xs transition focus:border-red-600 focus:ring-2 focus:ring-red-100 focus:outline-none";

function amount(value: number, digits = 2) {
  return value.toLocaleString("th-TH", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function qtyText(value: number) {
  return (Math.round(value * 100) / 100).toLocaleString("th-TH", { maximumFractionDigits: 2 });
}

function UomCostTranslator(props: { baseUomLabel: string; countUom: string; recipePerCount: string; purchaseUom: string; packsPerPurchase: string; purchasePrice: string; vatMode: string; itemCategory?: string; recipeUom?: string; showCost?: boolean }) {
  const base = props.baseUomLabel.trim() || "ชิ้น";
  const count = props.countUom.trim() || "หน่วยนับสต็อก";
  const purchase = props.purchaseUom.trim() || "หน่วยซื้อใหญ่";
  const perCount = Number(props.recipePerCount) || 0;
  const packs = Number(props.packsPerPurchase) || 0;
  const total = Math.round(((packs || 1) * (perCount || 1)) * 10000) / 10000;
  const price = Number(props.purchasePrice) || 0;
  const inc = props.vatMode === "INC_VAT" ? price : props.vatMode === "EXEMPT" ? price : price * 1.07;
  const ex = props.vatMode === "INC_VAT" ? price / 1.07 : price;
  const vatNote = props.vatMode === "INC_VAT" ? `รวม VAT แล้ว · ก่อน VAT = ${amount(ex)} ฿` : props.vatMode === "EXEMPT" ? "ยกเว้นภาษี/ไม่มี VAT" : `ไม่รวม VAT · รวม VAT = ${amount(inc)} ฿`;
  const eachPack = packs >= 2 ? price / packs : price;
  const eachBase = total > 0 ? price / total : 0;
  const tiny = Math.abs(eachBase) > 0 && Math.abs(eachBase) < 1 ? 4 : 2;
  const exEachBase = total > 0 ? ex / total : 0;
  const sameBuy = purchase === count && Math.abs(packs - 1) < 0.001;
  const scoop = props.itemCategory === "ICE_CREAM" && props.recipeUom === "g" && perCount >= 1000;
  return (
    <div className="space-y-1 rounded-lg border border-sky-300 bg-sky-100 px-3 py-2 text-sm leading-6 text-sky-950">
      {sameBuy ? <p>📦 รูปแบบสั่งซื้อ: ซื้อแยกเป็นราย{count}ตรงกับหน่วยนับสต็อก (1 {purchase} = {qtyText(perCount)} {base} · ไม่มียกลัง)</p> : <p>📦 หน่วยสั่งซื้อใหญ่: 1 {purchase} = {qtyText(packs)} {count} (รวมทั้งสิ้น {qtyText(total)} {base})</p>}
      <p>🛍️ หน่วยนับสต็อก: 1 {count} = {qtyText(perCount)} {base} | 🔹 หน่วยย่อยที่สุด: {base}{scoop ? ` · ตักขายลูกละ 60 g (~${Math.round(perCount / 60)} ลูก/${count})` : ""}</p>
      {props.showCost === false ? null : <p>💰 ราคาต้นทุนอ้างอิง: {amount(price)} บาท/{purchase} ({vatNote}) ➡️ เฉลี่ย{count}ละ {amount(eachPack)} บาท (เฉลี่ย{base}ละ {amount(eachBase, tiny)} บาท){price > 0 && props.vatMode === "INC_VAT" ? ` (ต้นทุนเข้าสูตรก่อน VAT = ${amount(exEachBase, tiny)} บาท/${base})` : ""}{scoop ? ` · ต้นทุนเฉลี่ยต่อ 1 ลูก 60 g = ${amount(eachBase * 60, tiny)} บาท` : ""}</p>}
    </div>
  );
}

type StatusFilter = "all" | "photo" | "nophoto" | "nocost" | "pending" | "inactive";
type LifeAsk = { item: FnbItemRow; mode: "suspend" | "delete" };
type EditorTab = "main" | "packs" | "ops";
type ZoomState = { code: string; title: string; urls: string[]; captions: string[]; index: number };
type ItemShot = { url: string; previewUrl: string; caption: string };

function shotsFromItem(item: FnbItemRow): ItemShot[] {
  return (item.image_urls ?? []).map((url, index) => ({ url, previewUrl: item.image_preview_urls?.[index] || url, caption: item.image_captions?.[index] ?? "" }));
}

function shotKey(rows: ItemShot[]) {
  return rows.map((row) => `${row.url}\n${row.caption}`).join("\n---\n");
}

function hasPhoto(item: FnbItemRow) {
  return (item.image_preview_urls ?? []).some(Boolean) || item.image_urls.some(Boolean);
}

function thumbOf(item: FnbItemRow) {
  return (item.image_preview_urls ?? []).find(Boolean) || item.image_urls.find(Boolean) || "";
}

function galleryOf(item: FnbItemRow) {
  const urls = (item.image_preview_urls ?? []).filter(Boolean);
  return urls.length ? urls : item.image_urls.filter(Boolean);
}

function shelfText(item: FnbItemRow) {
  return item.shelf_life_value > 0 ? shelfLifeLabel(item.shelf_life_value, item.shelf_life_unit) : "ไม่จำกัดอายุ";
}

function baseLabelOf(item: FnbItemRow) {
  const stored = (item.base_uom_label || "").trim();
  if (stored) return stored;
  if (item.recipe_uom === "g") return "g";
  if (item.recipe_uom === "ml") return "ml";
  return "ชิ้น";
}

function uomLine(item: FnbItemRow) {
  const perCount = item.recipe_per_count_uom || 0;
  const perPurchase = item.recipe_per_purchase_uom || 0;
  const packs = perCount > 0 ? perPurchase / perCount : 0;
  const count = item.count_uom || "หน่วย";
  const purchase = item.default_purchase_uom || count;
  const base = baseLabelOf(item);
  const same = purchase === count && Math.abs(packs - 1) < 0.001;
  const buy = same ? `ซื้อราย${purchase}` : packs >= 2 ? `ซื้อเป็น ${purchase} (${qtyText(packs)} ${count} · รวม ${qtyText(perPurchase)} ${base})` : `ซื้อเป็น ${purchase}`;
  const scoop = item.item_category === "ICE_CREAM" && item.recipe_uom === "g" && perCount >= 1000 ? ` · ตักขายลูกละ 60 g (~${Math.round(perCount / 60)} ลูก/${count})` : "";
  return { text: `${buy} · นับเป็น ${count} (${qtyText(perCount)} ${base})${scoop}`, warn: count.trim() === "ลัง" };
}

function priceLine(item: FnbItemRow) {
  const price = item.reference_purchase_price;
  const moving = item.moving_avg_cost_per_recipe_unit || 0;
  const perCount = item.recipe_per_count_uom || 0;
  const perPurchase = item.recipe_per_purchase_uom || 0;
  const packs = perCount > 0 ? perPurchase / perCount : 0;
  const count = item.count_uom || "หน่วย";
  const purchase = item.default_purchase_uom || count;
  const movingPerCount = moving > 0 && perCount > 0 ? moving * perCount : 0;
  if (price > 0 && movingPerCount > 0) return `฿${amount(price)} / ${purchase} · ทุนเฉลี่ย(ก่อน VAT) ฿${amount(movingPerCount)}/${count}`;
  if (price > 0) {
    const each = packs >= 2 ? price / packs : price;
    return `฿${amount(price)} / ${purchase} (เฉลี่ย ฿${amount(each)}/${count})`;
  }
  if (movingPerCount > 0) return `ทุนเฉลี่ย(ก่อน VAT) ฿${amount(movingPerCount)}/${count}`;
  return "";
}

function matchesStatus(item: FnbItemRow, status: StatusFilter) {
  if (status === "photo") return hasPhoto(item);
  if (status === "nophoto") return !hasPhoto(item);
  if (status === "nocost") return !(item.reference_purchase_price > 0 || (item.moving_avg_cost_per_recipe_unit || 0) > 0);
  if (status === "pending") return item.approval_status === "PENDING_APPROVAL";
  return true;
}

type PendingUom = { status: string; requestedBy: string; beforeUomText: string; afterUomText: string; reason: string };

export function ItemsWorkspace({ items, packs, initialTab = "items", brand, admin = false, canViewCost = false, isBranchManager = false, defaultBranch = "" }: { items: FnbItemRow[]; packs: FnbVendorPackRow[]; initialTab?: string; brand: "LUCKY_CUP" | "CHATORN"; admin?: boolean; canViewCost?: boolean; isBranchManager?: boolean; defaultBranch?: string }) {
  const router = useRouter();
  const [tab, setTab] = useState(initialTab === "shelf" ? "shelf" : "items");
  const [category, setCategory] = useState("ALL");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [excelOpen, setExcelOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [zoom, setZoom] = useState<ZoomState | null>(null);
  const [query, setQuery] = useState("");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [life, setLife] = useState<LifeAsk | null>(null);
  const [preview, setPreview] = useState<FnbExcelPriceRow[]>([]);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const [proposalOpen, setProposalOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [uoms, setUoms] = useState<FnbMasterUomRow[]>([]);
  const [uomAdmin, setUomAdmin] = useState(false);
  const [pendingUom, setPendingUom] = useState<Record<string, PendingUom>>({});
  useEffect(() => {
    void listPendingItemUomProposalsAction(brand).then((loaded) => {
      const next: Record<string, PendingUom> = {};
      for (const row of loaded.data.proposals) {
        if (next[row.itemId]) continue;
        next[row.itemId] = { status: row.status, requestedBy: row.requestedBy, beforeUomText: row.beforeUomText, afterUomText: row.afterUomText, reason: row.reason };
      }
      setPendingUom(next);
    });
  }, [brand]);
  useEffect(() => {
    void listFnbMasterUomsAction().then((loaded) => { setUoms(loaded.data.uoms); setUomAdmin(loaded.data.isSuperAdmin); });
  }, []);
  const packCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const pack of packs) map.set(pack.item_id, (map.get(pack.item_id) ?? 0) + 1);
    return map;
  }, [packs]);
  const searched = useMemo(
    () => items.filter((item) => item.brand_scope === brand && itemMatches(query, item)),
    [items, brand, query],
  );
  const activePool = useMemo(() => searched.filter((item) => item.is_active !== false), [searched]);
  const statused = useMemo(
    () => (status === "inactive" ? searched.filter((item) => item.is_active === false) : activePool.filter((item) => matchesStatus(item, status))),
    [searched, activePool, status],
  );
  const visible = useMemo(
    () => statused.filter((item) => category === "ALL" || item.item_category === category),
    [statused, category],
  );
  const groups = useMemo(() => {
    const known = new Set<string>(FNB_ITEM_CATEGORIES);
    const listed = FNB_ITEM_CATEGORIES.map((key) => ({ key, label: FNB_CATEGORY_LABEL[key], rows: visible.filter((item) => item.item_category === key) })).filter((group) => group.rows.length > 0);
    const extra = visible.filter((item) => !known.has(item.item_category));
    return extra.length ? [...listed, { key: "OTHER", label: "หมวดอื่น", rows: extra }] : listed;
  }, [visible]);
  const item = items.find((row) => row.id === selected) ?? null;
  const editorItem = creating ? blankAdminItem(brand) : item;
  const itemPacks = packs.filter((pack) => pack.item_id === selected);
  const statusCounts: Record<StatusFilter, number> = {
    all: activePool.length,
    photo: activePool.filter((row) => hasPhoto(row)).length,
    nophoto: activePool.filter((row) => !hasPhoto(row)).length,
    nocost: activePool.filter((row) => !(row.reference_purchase_price > 0 || (row.moving_avg_cost_per_recipe_unit || 0) > 0)).length,
    pending: activePool.filter((row) => row.approval_status === "PENDING_APPROVAL").length,
    inactive: searched.filter((row) => row.is_active === false).length,
  };
  const browseOpen = query.trim() !== "" || category !== "ALL" || status !== "all";
  function activateItem(itemId: string) {
    start(async () => {
      const saved = await setFnbItemActiveStatusAction({ itemId, isActive: true });
      if (saved.error || !saved.data.ok) toast.error(saved.error || "เปิดใช้งานไม่สำเร็จ");
      else { toast.success("เปิดใช้งานสินค้าแล้ว"); router.refresh(); }
    });
  }
  useEffect(() => {
    const block = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-slate-900">{canViewCost ? "วัตถุดิบหลายแหล่งซื้อ & นำเข้าราคา" : "ทะเบียนวัตถุดิบ & ตรวจสอบโครงสร้างหน่วยนับ 3 ระดับ"}</h1>
        {admin || isBranchManager ? <Link href={`/fnb/approvals?brand=${brand}`} className="text-sm text-red-800">ไปศูนย์อนุมัติร้านน้ำ</Link> : null}
      </div>
      {proposalOpen ? <StoreItemProposalModal brand={brand} branch="" onClose={() => { setProposalOpen(false); router.refresh(); }} /> : null}
      <UomReviewBanner brand={brand} admin={admin} />
      {message ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "items" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("items")}>รายการวัตถุดิบ</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "shelf" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("shelf")}>อายุวัตถุดิบหลังเปิดใช้ / หลังผสม (แยกแบรนด์)</button>
      </div>
      {tab === "shelf" ? <OpenShelfLifePanel /> : null}
      {tab === "items" ? <>
      <div className="space-y-2 rounded-xl border bg-white p-3">
        <div className="flex flex-wrap items-center gap-2">
          <input className="h-10 min-w-[16rem] flex-1 rounded-md border border-slate-200 px-3 text-sm" value={query} placeholder="ค้นรหัสย่อ, รหัสคลังจีน X..., หรือชื่อสินค้า" onChange={(event) => setQuery(event.target.value)} />
          <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white" onClick={() => setProposalOpen(true)}>📦 ขอเพิ่ม / แก้ไข / ยกเลิกวัตถุดิบ</button>
          {admin ? <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white" onClick={() => { setSelected(""); setCreating(true); }}>⚡ เพิ่มวัตถุดิบใหม่ตรง (Admin)</button> : null}
          {admin && brand === "CHATORN" ? <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold" onClick={() => setCloneOpen(true)}>📋 คัดลอกของใช้/วัตถุดิบพื้นฐานจากต้นแบบ</button> : null}
          {canViewCost ? <button type="button" className={`rounded-md border px-3 py-2 text-sm ${excelOpen ? "border-red-700 bg-red-50 text-red-900" : "border-slate-200"}`} onClick={() => setExcelOpen((open) => !open)}>📥 นำเข้าราคา Excel</button> : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={`rounded-full px-3 py-1 text-xs ${category === "ALL" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`} onClick={() => setCategory("ALL")}>ทั้งหมด ({statused.length})</button>
          {FNB_ITEM_CATEGORIES.map((key) => {
            const count = statused.filter((row) => row.item_category === key).length;
            return <button key={key} type="button" className={`rounded-full px-3 py-1 text-xs ${category === key ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`} onClick={() => setCategory(key)}>{FNB_CATEGORY_LABEL[key]} ({count})</button>;
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {([
              ["all", "ทั้งหมด"],
              ["photo", "🖼️ มีรูปแล้ว"],
              ["nophoto", "📷 ยังไม่มีรูป"],
              ...(canViewCost ? [["nocost", "💰 ยังไม่ใส่ราคาทุน"]] : []),
              ["pending", "⏳ รออนุมัติ"],
            ] as [StatusFilter, string][]).map(([key, label]) => (
              <button key={key} type="button" className={`rounded-full px-3 py-1 text-xs ${status === key ? "bg-red-800 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setStatus(key)}>[ {label} {statusCounts[key]} ]</button>
            ))}
            <button type="button" className={`rounded-full px-3 py-1 text-xs ${status === "inactive" ? "bg-amber-700 text-white" : "bg-white ring-1 ring-amber-300 text-amber-900"}`} onClick={() => setStatus("inactive")}>[ ⏸️ ระงับชั่วคราว {statusCounts.inactive} ]</button>
          </div>
          <div className="flex gap-1.5">
            <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries([...FNB_ITEM_CATEGORIES, "OTHER"].map((key) => [key, true])))}>[ ขยายทุกหมวด ]</button>
            <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries([...FNB_ITEM_CATEGORIES, "OTHER"].map((key) => [key, false])))}>[ ยุบทุกหมวด ]</button>
          </div>
        </div>
        {excelOpen ? (
          <section
            className="rounded-lg border border-dashed border-red-200 bg-red-50/40 p-3"
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const file = event.dataTransfer.files?.[0];
              if (file) readExcel(file);
            }}
          >
            <p className="text-sm font-semibold">นำเข้ารายการและราคา Excel ({brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"})</p>
            <input className="mt-2 text-sm" type="file" accept=".xlsx,.xls" onChange={(event) => { const file = event.target.files?.[0]; if (file) readExcel(file); }} />
            {preview.length > 0 ? (
              <div className="mt-3 space-y-2">
                {preview.slice(0, 20).map((row) => <p key={row.external_code} className="text-sm">{row.action === "insert" ? "ใหม่" : "อัปเดต"} {row.external_code} {row.unit_price.toFixed(2)}</p>)}
                <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white disabled:opacity-60" disabled={pending} onClick={() => start(async () => {
                  const saved = await commitFnbPriceExcelAction(preview, brand);
                  if (saved.error) toast.error(saved.error);
                  else { toast.success(`ยืนยันอัปเดตราคา ${saved.data.saved} รายการแล้ว`); router.refresh(); }
                  setMessage(saved.error ?? `บันทึก ${saved.data.saved} รายการ`);
                })}>{pending ? "กำลังบันทึก..." : "ยืนยันอัปเดตราคา"}</button>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
      <div className="space-y-3">
        {groups.map((group) => {
          const open = browseOpen ? openGroups[group.key] !== false : openGroups[group.key] === true;
          const withPhoto = group.rows.filter((row) => hasPhoto(row)).length;
          return (
          <article key={group.key} className="overflow-hidden rounded-xl border bg-white">
            <button type="button" className="flex w-full items-center gap-3 bg-slate-50 px-3 py-2 text-left text-sm font-semibold text-slate-800" onClick={() => setOpenGroups((current) => ({ ...current, [group.key]: !open }))}>
              <span className="min-w-0 flex-1">{group.label} · {group.rows.length} รายการ · มีรูปแล้ว {withPhoto}</span>
              <span className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold">{open ? "[ หุบ ⌃ ]" : `[ กางดู ${group.rows.length} รายการ ⌄ ]`}</span>
            </button>
            {open ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-sm">
                <thead className="text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">รูป</th>
                    <th className="px-3 py-2 font-medium">รหัส / ชื่อสินค้า</th>
                    <th className="px-3 py-2 font-medium">โครงสร้างหน่วยนับ</th>
                    {canViewCost ? <th className="px-3 py-2 font-medium">ราคาทุน & แหล่งซื้อ</th> : null}
                    <th className="px-3 py-2 font-medium">อายุ & รอบนับ</th>
                    <th className="px-3 py-2 font-medium">จัดการ</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => {
                    const line = uomLine(row);
                    const shots = galleryOf(row);
                    const sources = packCount.get(row.id) ?? 0;
                    const schedule = FNB_BACKROOM_SCHEDULE_LABEL[row.backroom_count_schedule as keyof typeof FNB_BACKROOM_SCHEDULE_LABEL] || row.backroom_count_schedule;
                    return (
                      <tr key={row.id} className="cursor-pointer border-t hover:bg-red-50/40" onClick={() => setSelected(row.id)}>
                        <td className="px-3 py-2">
                          {thumbOf(row) ? (
                            <button type="button" className="relative block" onClick={(event) => { event.stopPropagation(); setZoom({ code: row.short_code, title: row.name_th, urls: shots, captions: row.image_captions ?? [], index: 0 }); }}>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={thumbOf(row)} alt={row.name_th} className="h-12 w-12 rounded-lg border object-cover" />
                              {shots.length > 1 ? <span className="absolute right-0 bottom-0 rounded bg-slate-900/80 px-1 text-[10px] text-white">+{shots.length - 1}</span> : null}
                            </button>
                          ) : (
                            <span className="flex h-12 w-12 flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-[10px] text-slate-400">
                              <Package className="size-4" />
                              ไม่มีรูป
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <p className="flex flex-wrap items-center gap-1">
                            <span className="font-semibold">{row.short_code}</span>
                            {row.external_code ? <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{row.external_code}</span> : null}
                            {row.approval_status === "PENDING_APPROVAL" ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">รออนุมัติ</span> : null}
                            {pendingUom[row.id]?.status === "PENDING_MANAGER" ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⏳ รอผู้จัดการตรวจแก้หน่วยนับ</span> : null}
                            {pendingUom[row.id]?.status === "PENDING_EXEC" ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⏳ รอผู้บริหารอนุมัติแก้หน่วยนับ</span> : null}
                            {row.is_catch_weight_produce ? <span className="text-xs">🍋 นับคู่</span> : null}
                          </p>
                          <p className="text-slate-700">{row.name_th}</p>
                        </td>
                        <td className="px-3 py-2">
                          <p>{line.text}</p>
                          {line.warn ? <span className="mt-1 inline-block rounded bg-orange-100 px-1.5 py-0.5 text-xs text-orange-800">หน่วยนับย่อยยังเป็นลัง</span> : null}
                        </td>
                        {canViewCost ? <td className="px-3 py-2">
                          <p className={priceLine(row) ? "" : "text-slate-400"}>{priceLine(row) || "ยังไม่ระบุราคา"}</p>
                          {sources > 0 ? <span className="mt-1 inline-block rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-800">🏪 {sources} แหล่งซื้อ</span> : null}
                        </td> : null}
                        <td className="px-3 py-2 whitespace-nowrap">{shelfText(row)}<p className="text-xs text-slate-500">{schedule}</p></td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={(event) => { event.stopPropagation(); setSelected(row.id); }}>✏️ ดูรูป / แก้ไข</button>
                            {admin && row.is_active === false ? <button type="button" className="rounded-md bg-emerald-700 px-2 py-1 text-xs font-semibold text-white" onClick={(event) => { event.stopPropagation(); activateItem(row.id); }}>[ ▶️ เปิดใช้งาน ]</button> : null}
                            {admin && row.is_active !== false ? <button type="button" className="rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-900" onClick={(event) => { event.stopPropagation(); setLife({ item: row, mode: "suspend" }); }}>⏸️ ระงับการใช้</button> : null}
                            {admin ? <button type="button" className="rounded-md border border-red-300 px-2 py-1 text-xs font-semibold text-red-700" onClick={(event) => { event.stopPropagation(); setLife({ item: row, mode: "delete" }); }}>🗑️ ลบสินค้า</button> : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            ) : null}
          </article>
          );
        })}
        {groups.length === 0 ? <p className="rounded-xl border bg-white px-4 py-8 text-center text-sm text-slate-500">ไม่พบวัตถุดิบตามตัวกรองนี้</p> : null}
      </div>
      </> : null}
      <Sheet open={Boolean(editorItem)} onOpenChange={(open) => { if (!open) { setSelected(""); setCreating(false); } }}>
        <SheetContent side="right" className="w-full p-0 sm:max-w-3xl flex flex-col">
          {editorItem ? (
            <ItemEditor
              key={editorItem.id || "new"}
              item={editorItem}
              packs={itemPacks}
              brand={brand}
              admin={admin}
              canViewCost={canViewCost}
              isBranchManager={isBranchManager}
              defaultBranch={defaultBranch}
              pendingUom={pendingUom[editorItem.id] ?? null}
              pending={pending}
              start={start}
              setMessage={setMessage}
              uoms={uoms}
              uomAdmin={uomAdmin}
              onUom={(row) => setUoms((current) => [...current, row])}
              onClose={() => { setSelected(""); setCreating(false); }}
              onZoom={setZoom}
              onRefresh={() => router.refresh()}
              onAsk={(mode) => { if (item) setLife({ item, mode }); }}
              onActivate={() => { if (item) activateItem(item.id); }}
            />
          ) : <SheetTitle className="sr-only">วัตถุดิบ</SheetTitle>}
        </SheetContent>
      </Sheet>
      {zoom ? <PhotoLightbox zoom={zoom} onClose={() => setZoom(null)} onIndex={(index) => setZoom((current) => current ? { ...current, index } : current)} /> : null}
      {life ? <ItemLifecycleDialog item={life.item} mode={life.mode} onClose={() => setLife(null)} onDone={(removed) => { setLife(null); if (removed) setSelected(""); router.refresh(); }} /> : null}
      {cloneOpen ? <StarterCloneModal brand={brand} onClose={() => setCloneOpen(false)} onDone={() => { setCloneOpen(false); router.refresh(); }} /> : null}
    </div>
  );

  function readExcel(file: File) {
    const body = new FormData();
    body.set("file", file);
    body.set("brand_scope", brand);
    start(async () => {
      const parsed = await previewFnbPriceExcelAction(body);
      setPreview(parsed.data);
      if (parsed.error) toast.error(parsed.error);
      else toast.success(`อ่านได้ ${parsed.data.length} รายการ`);
      setMessage(parsed.error ?? `พบ ${parsed.data.length} รหัส`);
    });
  }
}

function blankAdminItem(brand: "LUCKY_CUP" | "CHATORN"): FnbItemRow {
  return {
    id: "",
    short_code: "",
    external_code: null,
    brand_scope: brand,
    item_category: "RAW_MATERIAL",
    name_th: "",
    name_cn: null,
    recipe_uom: "g",
    base_uom_label: "g",
    count_uom: "ถุง",
    recipe_per_count_uom: 1000,
    default_purchase_uom: "ลัง",
    recipe_per_purchase_uom: 12000,
    specific_gravity: 1,
    tare_weight_g: 0,
    reference_purchase_price: 0,
    default_vat_mode: "INC_VAT",
    moving_avg_cost_per_recipe_unit: 0,
    is_front_back_checked: false,
    front_back_group: null,
    is_active: true,
    shelf_life_months: 12,
    requires_expiry_tracking: true,
    alias_codes: [],
    track_front_display_daily: false,
    backroom_count_schedule: "WEEKLY_2X",
    backroom_count_weekdays: [],
    allow_decimal_count_qty: false,
    display_shelf_life_days: null,
    display_sub_group: null,
    display_walk_order: 100,
    is_catch_weight_produce: false,
    piece_uom_label: "ลูก",
    avg_gross_grams_per_piece: 110,
    prep_yield_pct: 80,
    default_date_stamp_mode: "MFD",
    shelf_life_value: 12,
    shelf_life_unit: "MONTHS",
    shelf_life_text: "",
    usage_tolerance_pct: 5,
    image_urls: [],
    image_captions: [],
    approval_status: "APPROVED",
  };
}

const STARTER_GROUPS = ["RAW_MATERIAL", "PACKAGING", "CLEANING_SUPPLY", "EQUIPMENT_CAPEX"] as const;

function StarterCloneModal({ brand, onClose, onDone }: { brand: "LUCKY_CUP" | "CHATORN"; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<{ id: string; short_code: string; name_th: string; clean_name_th: string; item_category: string; count_uom: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    void listCopyableStarterItemsAction(brand).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setRows(loaded.data);
      setPicked(loaded.data.filter((row) => row.item_category === "RAW_MATERIAL" || row.item_category === "EQUIPMENT_CAPEX").map((row) => row.id));
    });
  }, [brand]);
  const visible = rows.filter((row) => `${row.short_code} ${row.clean_name_th} ${row.name_th}`.toLocaleLowerCase("th").includes(keyword.trim().toLocaleLowerCase("th")));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
      <div className="max-h-[85vh] w-full max-w-3xl space-y-3 overflow-y-auto rounded-xl bg-white p-4">
        <h2 className="text-lg font-semibold">คัดลอกของใช้และวัตถุดิบพื้นฐานเข้าชาทร</h2>
        <div className="flex flex-wrap gap-2">
          <input className="h-10 min-w-48 flex-1 rounded border px-3 text-sm" value={keyword} placeholder="ค้นรหัสหรือชื่อ" onChange={(event) => setKeyword(event.target.value)} />
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => setPicked(rows.filter((row) => row.item_category === "PACKAGING" || row.item_category === "CLEANING_SUPPLY").map((row) => row.id))}>เลือกหมวดบรรจุภัณฑ์ & ความสะอาดทั้งหมด</button>
        </div>
        {STARTER_GROUPS.map((group) => {
          const list = visible.filter((row) => row.item_category === group);
          if (list.length === 0) return null;
          return (
            <section key={group}>
              <h3 className="text-sm font-semibold">{FNB_CATEGORY_LABEL[group] || group}</h3>
              <div className="mt-1 space-y-1">
                {list.map((row) => (
                  <label key={row.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={picked.includes(row.id)} onChange={() => setPicked((current) => current.includes(row.id) ? current.filter((id) => id !== row.id) : [...current, row.id])} />
                    <span className="font-semibold">{row.short_code}</span>
                    <span>{row.clean_name_th || row.name_th}</span>
                    <span className="text-slate-500">{row.count_uom}</span>
                  </label>
                ))}
              </div>
            </section>
          );
        })}
        <div className="flex justify-end gap-2">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={onClose}>ปิด</button>
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={pending || picked.length === 0} onClick={() => start(async () => {
            const saved = await copySelectedItemsToBrandAction({ targetBrand: brand, itemIds: picked });
            if (saved.error || !saved.data) toast.error(saved.error || "คัดลอกไม่สำเร็จ");
            else { toast.success(`คัดลอก ${saved.data.copied} รายการ ข้ามซ้ำ ${saved.data.skipped}`); onDone(); }
          })}>{pending ? "กำลังคัดลอก..." : `ยืนยันคัดลอก ${picked.length} รายการ`}</button>
        </div>
      </div>
    </div>
  );
}

function openingBase(item: FnbItemRow) {
  if (item.recipe_uom === "g") return { recipe: "g", base: "g" };
  if (item.recipe_uom === "ml") return { recipe: "ml", base: "ml" };
  return { recipe: "pcs", base: (item.base_uom_label || "").trim() || "ชิ้น" };
}

function openingPacks(item: FnbItemRow) {
  const count = (item.count_uom || "").trim();
  const purchase = (item.default_purchase_uom || "").trim();
  if (count && (!purchase || purchase === count)) return "1";
  const per = item.recipe_per_count_uom || 0;
  if (!(per > 0)) return "1";
  const ratio = (item.recipe_per_purchase_uom || 0) / per;
  return ratio >= 1 ? String(Number(ratio.toFixed(4))) : "1";
}

function ItemEditor({
  item,
  packs,
  brand,
  admin,
  canViewCost = false,
  isBranchManager = false,
  defaultBranch = "",
  pendingUom = null,
  pending,
  start,
  setMessage,
  uoms,
  uomAdmin,
  onUom,
  onClose,
  onZoom,
  onRefresh,
  onAsk,
  onActivate,
}: {
  item: FnbItemRow;
  packs: FnbVendorPackRow[];
  brand: "LUCKY_CUP" | "CHATORN";
  admin: boolean;
  canViewCost?: boolean;
  isBranchManager?: boolean;
  defaultBranch?: string;
  pendingUom?: PendingUom | null;
  pending: boolean;
  start: (callback: () => void) => void;
  setMessage: (message: string) => void;
  uoms: FnbMasterUomRow[];
  uomAdmin: boolean;
  onUom: (row: FnbMasterUomRow) => void;
  onClose: () => void;
  onZoom: (zoom: ZoomState) => void;
  onRefresh: () => void;
  onAsk: (mode: "suspend" | "delete") => void;
  onActivate: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [editorTab, setEditorTab] = useState<EditorTab>("main");
  const [ladderOpen, setLadderOpen] = useState(false);
  const [allowFront, setAllowFront] = useState(item.allow_direct_front_receive === true);
  const [photos, setPhotos] = useState<ItemShot[]>(() => shotsFromItem(item));
  const [photoBaseline, setPhotoBaseline] = useState(() => shotKey(shotsFromItem(item)));
  const [lifeValue, setLifeValue] = useState(String(item.shelf_life_value > 0 ? item.shelf_life_value : item.shelf_life_months || 0));
  const [lifeUnit, setLifeUnit] = useState(shelfLifeUnit(item.shelf_life_unit));
  const opened = openingBase(item);
  const [itemCategory, setItemCategory] = useState(item.item_category || "RAW_MATERIAL");
  const [recipeUom, setRecipeUom] = useState(opened.recipe);
  const [baseUomLabel, setBaseUomLabel] = useState(opened.base);
  const [countUom, setCountUom] = useState(item.count_uom || "");
  const [recipePerCount, setRecipePerCount] = useState(String(item.recipe_per_count_uom ?? 1));
  const [purchaseUom, setPurchaseUom] = useState(item.default_purchase_uom || "");
  const [packsPerPurchase, setPacksPerPurchase] = useState(openingPacks(item));
  const [purchasePrice, setPurchasePrice] = useState(String(item.reference_purchase_price ?? 0));
  const [vatMode, setVatMode] = useState(item.default_vat_mode || "EX_VAT");
  const [uomReason, setUomReason] = useState("");
  const cover = photos[0]?.previewUrl || photos[0]?.url || "";
  const photosDirty = shotKey(photos) !== photoBaseline;
  const itemId = item.id;
  useEffect(() => {
    const next = shotsFromItem(item);
    setPhotos(next);
    setPhotoBaseline(shotKey(next));
    setLifeValue(String(item.shelf_life_value > 0 ? item.shelf_life_value : item.shelf_life_months || 0));
    setLifeUnit(shelfLifeUnit(item.shelf_life_unit));
    const nextBase = openingBase(item);
    setItemCategory(item.item_category || "RAW_MATERIAL");
    setRecipeUom(nextBase.recipe);
    setBaseUomLabel(nextBase.base);
    setCountUom(item.count_uom || "");
    setRecipePerCount(String(item.recipe_per_count_uom ?? 1));
    setPurchaseUom(item.default_purchase_uom || "");
    setPacksPerPurchase(openingPacks(item));
    setPurchasePrice(String(item.reference_purchase_price ?? 0));
    setVatMode(item.default_vat_mode || "EX_VAT");
    setAllowFront(item.allow_direct_front_receive === true);
    // รีเซ็ตเฉพาะตอนเปลี่ยนรายการ ไม่ให้รีเฟรชตารางเขียนทับรูปที่เพิ่งบันทึก
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);
  useEffect(() => {
    const block = (event: DragEvent) => { event.preventDefault(); };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);
  async function storePhoto(file: File, index: number) {
    const code = String(new FormData(formRef.current ?? undefined).get("short_code") ?? item.short_code ?? "ITEM");
    const body = new FormData();
    body.set("file", file);
    body.set("brand_code", brand);
    body.set("short_code", code);
    body.set("index", String(index));
    const saved = await uploadFnbItemPhotoAction(body);
    if (saved.error || !saved.data.url) { toast.error(saved.error || "อัปโหลดรูปไม่สำเร็จ"); return null; }
    return { url: saved.data.url, previewUrl: saved.data.previewUrl || saved.data.url };
  }
  async function replaceCover(file: File) {
    const uploaded = await storePhoto(file, 0);
    if (!uploaded) return;
    setPhotos((current) => current.length === 0
      ? [{ url: uploaded.url, previewUrl: uploaded.previewUrl, caption: "" }]
      : [{ url: uploaded.url, previewUrl: uploaded.previewUrl, caption: current[0]?.caption ?? "" }, ...current.slice(1)]);
  }
  async function appendPhotos(files: File[]) {
    for (const [index, file] of files.entries()) {
      const uploaded = await storePhoto(file, photos.length + index);
      if (!uploaded) return;
      setPhotos((current) => [...current, { url: uploaded.url, previewUrl: uploaded.previewUrl, caption: "" }]);
    }
  }
  const pieceUnits = uoms.filter((row) => row.allowAsBaseUom || row.uomGroup === "PIECE_SINGLE");
  const countUnits = [...uoms.filter((row) => row.allowAsCountUom)].sort((left, right) => Number(right.compatibleRecipeUoms.includes(recipeUom)) - Number(left.compatibleRecipeUoms.includes(recipeUom)) || left.sortOrder - right.sortOrder);
  const baseDisplay = recipeUom === "g" ? "กรัม (g)" : recipeUom === "ml" ? "มิลลิลิตร (ml)" : (baseUomLabel || "ชิ้น");
  const sameCount = recipeUom === "pcs" && countUom === baseUomLabel;
  const samePurchase = purchaseUom === countUom;
  const countFactor = sameCount ? 1 : Number(recipePerCount) || 1;
  const packFactor = samePurchase ? 1 : Number(packsPerPurchase) || 1;
  const computedRecipePerPurchase = Math.round((packFactor * countFactor) * 10000) / 10000;
  const tabClass = (key: EditorTab) => `rounded-full px-3 py-1 text-xs ${editorTab === key ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex gap-3 border-b bg-white px-4 py-3 pr-12">
        <div className="relative shrink-0">
          {cover ? (
            <button type="button" onClick={() => onZoom({ code: item.short_code, title: item.name_th, urls: photos.map((photo) => photo.previewUrl || photo.url), captions: photos.map((photo) => photo.caption), index: 0 })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={cover} alt={item.name_th} className="h-24 w-24 rounded-xl border-2 border-slate-200 bg-slate-50 object-cover shadow-xs" />
            </button>
          ) : (
            <button type="button" className="flex h-24 w-24 flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-1 text-center text-[11px] leading-tight text-slate-500" onClick={() => fileRef.current?.click()}>[ 📷 เพิ่มรูปสินค้า ]</button>
          )}
          {photos.length > 0 ? <button type="button" className="absolute right-1 bottom-1 rounded bg-white/95 px-1 py-0.5 text-[10px] shadow-xs" onClick={() => fileRef.current?.click()}>[ 🔄 เปลี่ยนรูปหลัก ]</button> : null}
          <input ref={fileRef} className="hidden" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void replaceCover(file); }} />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <SheetTitle className="text-lg leading-tight">{item.name_th}</SheetTitle>
          {item.is_active === false ? <p className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">⏸️ ระงับการใช้ชั่วคราว</p> : null}
          <p className="flex flex-wrap items-center gap-1 text-xs">
            <span className="font-semibold">{item.short_code}</span>
            {item.external_code ? <span className="rounded bg-slate-100 px-1.5 py-0.5">{item.external_code}</span> : null}
            <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-800">{FNB_CATEGORY_LABEL[item.item_category as keyof typeof FNB_CATEGORY_LABEL] || item.item_category}</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {item.id ? <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => setLadderOpen(true)}>{item.is_uom_locked && !admin ? "🔒 ล็อกหน่วยนับมาตรฐานแล้ว" : "⚙️ ตั้งค่า/แก้หน่วยนับ"}</button> : null}
            {admin && item.id ? <label className="inline-flex items-center gap-1 text-xs"><input type="checkbox" checked={allowFront} onChange={(event) => { const next = event.target.checked; setAllowFront(next); void toggleDirectFrontReceiveAction(item.id, next).then((saved) => { if (saved.error) { setAllowFront(!next); toast.error(saved.error); return; } toast.success(next ? "เปิดรับเข้าหน้าบาร์แล้ว" : "ปิดรับเข้าหน้าบาร์แล้ว"); onRefresh(); }); }} />🏪 อนุญาตรับของเข้าหน้าบาร์โดยตรง</label> : null}
            {!admin && pendingUom ? <p className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-950">คำขอค้างโดย {pendingUom.requestedBy}: {pendingUom.beforeUomText} → {pendingUom.afterUomText}{pendingUom.reason ? ` · ${pendingUom.reason}` : ""}</p> : null}
          </div>
        </div>
      </header>
      <div className="flex flex-wrap gap-1 border-b px-4 py-2">
        <button type="button" className={tabClass("main")} onClick={() => setEditorTab("main")}>📐 ข้อมูลหลัก · หน่วยนับ & ราคาทุน</button>
        {canViewCost && item.id ? <button type="button" className={tabClass("packs")} onClick={() => setEditorTab("packs")}>🏪 แหล่งซื้อหลายซัพพลายเออร์ ({packs.length})</button> : null}
        {admin ? <button type="button" className={tabClass("ops")} onClick={() => setEditorTab("ops")}>⚙️ วันหมดอายุ · ตู้โชว์ & รอบนับสต็อก</button> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <form ref={formRef} id="fnb-item-master-form" className={editorTab === "packs" ? "hidden" : ""} onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      start(async () => {
        const effectivePerCount = recipeUom === "pcs" && countUom.trim() === baseUomLabel.trim() ? 1 : (Number(recipePerCount) || 1);
        const isSamePurchaseUom = !purchaseUom.trim() || purchaseUom.trim() === countUom.trim();
        const effectivePacks = isSamePurchaseUom ? 1 : Math.max(1, Number(packsPerPurchase) || 1);
        const effectivePerPurchase = isSamePurchaseUom
          ? effectivePerCount
          : Math.round(effectivePacks * effectivePerCount * 10000) / 10000;
        if (!admin && item.id) {
          const saved = await submitStoreItemProposalAction({
            brand,
            branchCode: defaultBranch,
            mode: "UPDATE_ITEM",
            editScope: "UOM_3TIER",
            actorSource: "desktop",
            itemId: item.id,
            name: String(form.get("name_th") ?? ""),
            externalCode: String(form.get("external_code") ?? ""),
            recipeUom,
            baseUomLabel,
            countUom,
            recipePer: effectivePerCount,
            purchaseUom,
            packsPerCarton: effectivePacks,
            recipePerPurchase: effectivePerPurchase,
            photoUrl: photos[0]?.url || "",
            reason: uomReason,
          });
          if (saved.error || !saved.data.ok) toast.error(saved.error || "ส่งคำขอไม่สำเร็จ");
          else { toast.success("ส่งคำขอแก้หน่วยนับแล้ว"); onRefresh(); }
          setMessage(saved.error ?? "ส่งคำขอแก้หน่วยนับแล้ว");
          return;
        }
        const saved = await saveFnbItemAction({
          id: item.id || undefined,
          short_code: String(form.get("short_code") ?? ""),
          external_code: String(form.get("external_code") ?? ""),
          brand_scope: brand,
          item_category: itemCategory,
          name_th: String(form.get("name_th") ?? ""),
          recipe_uom: recipeUom,
          base_uom_label: baseUomLabel,
          count_uom: countUom,
          recipe_per_count_uom: effectivePerCount,
          default_purchase_uom: purchaseUom,
          recipe_per_purchase_uom: effectivePerPurchase,
          reference_purchase_price: Number(form.get("reference_purchase_price") ?? 0),
          default_vat_mode: String(form.get("default_vat_mode") ?? "EX_VAT"),
          is_front_back_checked: form.get("is_front_back_checked") === "on",
          front_back_group: String(form.get("front_back_group") ?? ""),
          shelf_life_months: Number(form.get("shelf_life_months") ?? 0),
          requires_expiry_tracking: form.get("requires_expiry_tracking") === "on",
          alias_codes: String(form.get("alias_codes") ?? ""),
          track_front_display_daily: form.get("track_front_display_daily") === "on",
          backroom_count_schedule: String(form.get("backroom_count_schedule") ?? "WEEKLY_2X"),
          backroom_count_weekdays: form.getAll("weekday").map((day) => Number(day)),
          display_shelf_life_days: Number(form.get("display_shelf_life_days") ?? 0),
          display_sub_group: String(form.get("display_sub_group") ?? ""),
          display_walk_order: Number(form.get("display_walk_order") ?? 100),
          is_catch_weight_produce: form.get("is_catch_weight_produce") === "on",
          piece_uom_label: String(form.get("piece_uom_label") ?? "ลูก"),
          avg_gross_grams_per_piece: Number(form.get("avg_gross_grams_per_piece") ?? 110),
          prep_yield_pct: Number(form.get("prep_yield_pct") ?? 80),
          default_date_stamp_mode: String(form.get("default_date_stamp_mode") ?? "MFD"),
          shelf_life_value: Number(form.get("shelf_life_value") ?? 0),
          shelf_life_unit: String(form.get("shelf_life_unit") ?? "MONTHS"),
          usage_tolerance_pct: Number(form.get("usage_tolerance_pct") ?? 5),
          specific_gravity: Number(form.get("specific_gravity") ?? 1),
          tare_weight_g: Number(form.get("tare_weight_g") ?? 0),
          image_urls: photos.map((photo) => photo.url),
          image_captions: photos.map((photo) => photo.caption),
        });
        if (saved.error || !saved.data.ok) toast.error(saved.error || "บันทึกวัตถุดิบไม่สำเร็จ");
        else {
          const next = (saved.data.image_urls ?? []).map((url, index) => ({ url, previewUrl: saved.data.image_preview_urls?.[index] || url, caption: saved.data.image_captions?.[index] ?? "" }));
          setPhotos(next);
          setPhotoBaseline(shotKey(next));
          toast.success("บันทึกวัตถุดิบแล้ว");
          onRefresh();
          if (!item.id) onClose();
        }
        setMessage(saved.error ?? "บันทึกวัตถุดิบแล้ว");
      });
    }}>
      <div className={editorTab === "main" ? "grid gap-2 p-4 md:grid-cols-2" : "hidden"}>
      <label className="text-sm">รหัสย่อตามคู่มือ (Short Code)<input className={field} name="short_code" defaultValue={item.short_code} required /></label>
      <label className="text-sm">รหัสเรียกติดปากสำรอง (Aliases)<input className={field} name="alias_codes" defaultValue={item.alias_codes?.join(", ") ?? ""} placeholder="รหัสเรียกสำรอง (ถ้ามี เว้นว่างได้)" /></label>
      <label className="text-sm">รหัสคลังจีน<input className={field} name="external_code" defaultValue={item.external_code ?? ""} /></label>
      <label className="text-sm">ชื่อวัตถุดิบ<input className={field} name="name_th" defaultValue={item.name_th} required /></label>
      <p className="text-sm">แบรนด์ <strong>{brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"}</strong><input type="hidden" name="brand_scope" value={brand} /></p>
      <label className="text-sm">หมวดวัตถุดิบ<select className={field} name="item_category" value={itemCategory} onChange={(event) => setItemCategory(event.target.value)}>{FNB_ITEM_CATEGORIES.map((key) => <option key={key} value={key}>{FNB_CATEGORY_LABEL[key]}</option>)}</select></label>
      <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-3 md:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="text-sm font-semibold text-sky-950">📐 โครงสร้างหน่วยนับ 3 ระดับ & ราคาต้นทุนอ้างอิง</p>
          <QuickAddUomButton isSuperAdmin={uomAdmin} onCreated={onUom} />
        </div>
        <p className="text-xs font-semibold text-slate-600">ขั้นที่ 1 — หน่วยย่อยที่สุด</p>
        <div className="flex flex-col">
          <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">{itemCategory === "RAW_MATERIAL" || itemCategory === "ICE_CREAM" ? "หน่วยย่อยที่สุด (สำหรับตัดสูตรชง / คำนวณต้นทุน)" : "หน่วยย่อยที่สุดของตัวสินค้า (เช่น ใบ, ชิ้น, อัน, แผ่น, เส้น, มล.)"}</span>
          <select className={field} value={recipeUom === "g" || recipeUom === "ml" ? recipeUom : baseUomLabel} onChange={(event) => {
            const value = event.target.value;
            if (value === "g" || value === "ml") { setRecipeUom(value); setBaseUomLabel(value); return; }
            setRecipeUom("pcs");
            setBaseUomLabel(value);
            if (countUom === value) setRecipePerCount("1");
          }}>
            <optgroup label="⚖️ ตวงตามน้ำหนัก / ปริมาตร">
              <option value="g">กรัม (g)</option>
              <option value="ml">มิลลิลิตร (ml)</option>
            </optgroup>
            <optgroup label="🔢 นับรายหน่วยย่อย (ลักษณะนาม)">
              {pieceUnits.map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}
              {baseUomLabel && recipeUom === "pcs" && !pieceUnits.some((row) => row.uomNameTh === baseUomLabel) ? <option value={baseUomLabel}>{baseUomLabel}</option> : null}
            </optgroup>
          </select>
        </div>
        <p className="text-xs font-semibold text-slate-600">ขั้นที่ 2 — หน่วยนับสต็อกหน้าร้าน</p>
        <div className="grid items-start gap-2 md:grid-cols-2">
          <div className="flex flex-col">
            <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">หน่วยนับสต็อกย่อย (Count UOM)</span>
            <select className={field} name="count_uom" value={countUom} onChange={(event) => {
              const next = event.target.value;
              setCountUom(next);
              if (recipeUom === "pcs" && next === baseUomLabel) setRecipePerCount("1");
              if (next.trim() === purchaseUom.trim()) setPacksPerPurchase("1");
            }}>
              {countUnits.map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}
              {countUom && !countUnits.some((row) => row.uomNameTh === countUom) ? <option value={countUom}>{countUom}</option> : null}
            </select>
          </div>
          <div className="flex flex-col">
            <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">{sameCount ? `นับสต็อกราย${baseUomLabel}` : `1 ${countUom || "หน่วยนับ"} มีกี่ ${baseDisplay}`}</span>
            <input className={sameCount ? `${field} bg-slate-100 text-slate-500` : field} name="recipe_per_count_uom" type="number" step="0.0001" readOnly={sameCount} value={sameCount ? "1" : recipePerCount} onChange={(event) => setRecipePerCount(event.target.value)} />
            <span className="mt-1 block text-[11px] text-slate-500">{sameCount ? `นับสต็อกราย${baseUomLabel}โดยตรง (1 ${countUom} = 1 ${baseUomLabel})` : `กรอกจำนวน${baseDisplay}ใน 1 ${countUom || "หน่วยนับ"}`}</span>
          </div>
        </div>
        <p className="text-xs font-semibold text-slate-600">ขั้นที่ 3 — หน่วยสั่งซื้อใหญ่</p>
        <div className="grid items-start gap-2 md:grid-cols-2">
          <div className="flex flex-col">
            <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">หน่วยสั่งซื้อใหญ่ (Purchase UOM)</span>
            <select className={field} name="default_purchase_uom" value={purchaseUom} onChange={(event) => {
              const next = event.target.value;
              setPurchaseUom(next);
              if (next === countUom) setPacksPerPurchase("1");
            }}>
              {uoms.filter((row) => row.allowAsPurchaseUom).map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}
              {purchaseUom && !uoms.some((row) => row.allowAsPurchaseUom && row.uomNameTh === purchaseUom) ? <option value={purchaseUom}>{purchaseUom}</option> : null}
            </select>
          </div>
          <div className="flex flex-col">
            <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">{samePurchase ? `ซื้อราย${countUom}` : `1 ${purchaseUom || "ลัง"} มีกี่ ${countUom || "หน่วยนับ"}`}</span>
            <input className={samePurchase ? `${field} bg-slate-100 text-slate-500` : field} type="number" step="0.0001" readOnly={samePurchase} value={samePurchase ? "1" : packsPerPurchase} onChange={(event) => setPacksPerPurchase(event.target.value)} />
            <span className="mt-1 block text-[11px] text-slate-500">{samePurchase ? `ซื้อแยกเป็นราย${countUom}ตรงกับหน่วยนับสต็อก (ไม่มียกลัง)` : `= รวม ${qtyText(computedRecipePerPurchase)} ${baseUomLabel} ต่อ 1 ${purchaseUom || "ลัง"}`}</span>
          </div>
        </div>
        {canViewCost ? <><p className="text-xs font-semibold text-slate-600">ราคาต้นทุนอ้างอิง</p>
        <div className="grid items-start gap-2 md:grid-cols-2">
          <div className="flex flex-col">
            <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">ราคาต้นทุนซื้อต่อ 1 หน่วยซื้อใหญ่ (บาท)</span>
            <input className={field} name="reference_purchase_price" type="number" step="0.01" value={purchasePrice} onChange={(event) => setPurchasePrice(event.target.value)} />
          </div>
          <div className="flex flex-col">
            <span className="mb-1.5 block truncate text-xs font-semibold text-slate-700">รูปแบบภาษีมูลค่าเพิ่ม (VAT Mode)</span>
            <select className={field} name="default_vat_mode" value={vatMode} onChange={(event) => setVatMode(event.target.value)}>
              <option value="EX_VAT">EX_VAT · ราคาไม่รวม VAT 7%</option>
              <option value="INC_VAT">INC_VAT · ราคารวม VAT 7% แล้ว</option>
              <option value="EXEMPT">EXEMPT · ยกเว้นภาษี/ไม่มี VAT</option>
            </select>
          </div>
        </div></> : null}
        {!admin ? <label className="text-sm md:col-span-2">เหตุผลที่ขอแก้ไขโครงสร้างหน่วยนับ *<textarea className={field} value={uomReason} onChange={(event) => setUomReason(event.target.value)} placeholder="เช่น ตรวจฉลากข้างลังจริง 1 ลังมี 12 แกลลอน แกลลอนละ 1,200 กรัม" /></label> : null}
        <UomCostTranslator showCost={canViewCost} baseUomLabel={baseUomLabel} countUom={countUom} recipePerCount={sameCount ? "1" : recipePerCount} purchaseUom={purchaseUom} packsPerPurchase={samePurchase ? "1" : packsPerPurchase} purchasePrice={purchasePrice} vatMode={vatMode} itemCategory={itemCategory} recipeUom={recipeUom} />
      </div>
      <div
        className="space-y-2 rounded-lg border border-dashed p-3 md:col-span-2"
        onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); void appendPhotos([...event.dataTransfer.files]); }}
      >
        <p className="text-sm font-medium">🖼️ รูปภาพตัวอย่าง Slide Show (อัปโหลดได้หลายรูปพร้อมคำอธิบายใต้ภาพ)</p>
        <label className="inline-flex cursor-pointer rounded-md border px-3 py-2 text-sm">[ ➕ เพิ่มรูปเพิ่มเติมใน Slide Show ]
          <input className="hidden" type="file" accept="image/*" multiple onChange={(event) => { if (event.target.files) void appendPhotos([...event.target.files]); event.target.value = ""; }} />
        </label>
        {photos.map((photo, index) => (
          <div key={`${photo.url}-${index}`} className="flex items-center gap-2">
            <button type="button" onClick={() => onZoom({ code: item.short_code, title: item.name_th, urls: photos.map((shot) => shot.previewUrl || shot.url), captions: photos.map((shot) => shot.caption), index })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.previewUrl || photo.url} alt={photo.caption || "ตัวอย่างสินค้า"} className="h-16 w-16 rounded object-cover" />
            </button>
            <div className="min-w-0 flex-1 space-y-1">
              {index === 0 ? <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-900">⭐ รูปหลัก</span> : photos.length > 1 ? <button type="button" className="rounded border px-2 py-0.5 text-[11px]" onClick={() => setPhotos((current) => { const next = [...current]; const [picked] = next.splice(index, 1); return picked ? [picked, ...next] : current; })}>[ ตั้งเป็นรูปหลัก ]</button> : null}
              <input className={field} value={photo.caption} placeholder="คำอธิบายใต้ภาพ" onChange={(event) => setPhotos((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, caption: event.target.value } : row))} />
            </div>
            <button type="button" className="text-sm text-red-700" onClick={() => setPhotos((current) => current.filter((_, rowIndex) => rowIndex !== index))}>[ ลบ ]</button>
          </div>
        ))}
      </div>
      </div>
      <div className={editorTab === "ops" ? "grid gap-2 p-4 md:grid-cols-2" : "hidden"}>
      <div className="space-y-2 rounded-lg border border-slate-200 p-3 md:col-span-2">
        <p className="text-sm font-medium">รูปแบบฉลากวันที่ข้างลัง/ซองเริ่มต้น</p>
        <select className={field} name="default_date_stamp_mode" defaultValue={dateStampMode(item?.default_date_stamp_mode)}>
          <option value="MFD">🏭 พิมพ์วันผลิต MFD + อายุ (สินค้าจีน)</option>
          <option value="EXP">📅 พิมพ์วันหมดอายุ EXP ตรง (สินค้าไทย)</option>
        </select>
        <div className="grid gap-2 md:grid-cols-3">
          <label className="text-sm">อายุเก็บรักษามาตรฐานยังไม่เปิดซอง
            <input className={field} name="shelf_life_value" type="number" min={0} step={1} value={lifeValue} onChange={(event) => setLifeValue(event.target.value)} />
          </label>
          <label className="text-sm">หน่วย
            <select className={field} name="shelf_life_unit" value={lifeUnit} onChange={(event) => setLifeUnit(shelfLifeUnit(event.target.value))}>
              <option value="DAYS">วัน (DAYS)</option>
              <option value="MONTHS">เดือน (MONTHS)</option>
              <option value="YEARS">ปี (YEARS)</option>
            </select>
          </label>
          <p className="self-end text-sm">ข้อความอายุ: {Number(lifeValue) > 0 ? shelfLifeLabel(Number(lifeValue), lifeUnit) : "ไม่จำกัดอายุ"}</p>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          <label className="text-sm">กรอบค่าคลาดเคลื่อนการใช้วัตถุดิบที่ยอมรับได้ (±%)<input className={field} name="usage_tolerance_pct" type="number" min={0} step="0.1" defaultValue={item.usage_tolerance_pct ?? 5} /></label>
          <label className="text-sm">น้ำหนักภาชนะเปล่า Tare Weight (g)<input className={field} name="tare_weight_g" type="number" min={0} step="0.01" defaultValue={item.tare_weight_g ?? 0} /></label>
          <label className="text-sm">ความถ่วงจำเพาะ Specific Gravity<input className={field} name="specific_gravity" type="number" min={0.1} step="0.001" defaultValue={item.specific_gravity ?? 1} /></label>
        </div>
      </div>
      <label className="text-sm md:col-span-2">อายุวางขายในตู้โชว์หน้าร้านหลังนำออกจากช่องแข็ง (วัน)<input className={field} name="display_shelf_life_days" type="number" min="0" step="1" defaultValue={item.display_shelf_life_days ?? (item.item_category === "BAKERY_FROZEN" ? 4 : "")} placeholder="เบเกอรี่ค่าเริ่มต้น 4 วัน" /></label>
      <label className="text-sm">กลุ่มตำแหน่งวางโชว์<select className={field} name="display_sub_group" defaultValue={item?.display_sub_group ?? ""}><option value="">ไม่จัดกลุ่มโชว์</option>{FNB_DISPLAY_SUB_GROUPS.map((group) => <option key={group.code} value={group.code}>{group.walk / 10}. {group.label}</option>)}</select></label>
      <label className="text-sm">ลำดับเดินนับ<input className={field} name="display_walk_order" type="number" min="1" step="1" defaultValue={item?.display_walk_order ?? 100} /></label>
      <label className="flex items-center gap-2 text-sm"><input name="requires_expiry_tracking" type="checkbox" defaultChecked={item?.requires_expiry_tracking !== false} />ต้องแกะกล่องลงวันหมดอายุหลังรับของ</label>
      <label className="flex items-center gap-2 text-sm md:col-span-2"><input name="track_front_display_daily" type="checkbox" defaultChecked={item ? item.track_front_display_daily : false} />เช็คจำนวนชั้นโชว์/ตู้แช่หน้าร้านทุกวัน (เปิด-ปิดร้าน)</label>
      <label className="text-sm md:col-span-2">รอบความถี่ตรวจนับคลังหลังร้าน / วัสดุสิ้นเปลืองตอนปิดร้าน
        <select className={field} name="backroom_count_schedule" defaultValue={item?.backroom_count_schedule || "WEEKLY_2X"}>{FNB_BACKROOM_SCHEDULES.map((key) => <option key={key} value={key}>{FNB_BACKROOM_SCHEDULE_LABEL[key]}</option>)}</select>
      </label>
      <div className="flex flex-wrap gap-3 text-sm md:col-span-2">{FNB_WEEKDAY_OPTIONS.map((day) => <label key={day.day} className="flex items-center gap-1"><input type="checkbox" name="weekday" value={day.day} defaultChecked={item?.backroom_count_weekdays?.includes(day.day)} />{day.label}</label>)}</div>
      <CatchWeightFields item={item} />
      <label className="flex items-center gap-2 text-sm"><input name="is_front_back_checked" type="checkbox" defaultChecked={item.is_front_back_checked} />เช็กหน้า/หลัง</label>
      <label className="text-sm">กลุ่มเช็กหน้า/หลัง<select className={field} name="front_back_group" defaultValue={item.front_back_group ?? "BAKERY_CAKE"}>{FNB_FRONT_GROUPS.map((group) => <option key={group}>{group}</option>)}</select></label>
      </div>
        </form>
        {editorTab === "packs" ? <PackForm itemId={item.id} packs={packs} pending={pending} start={start} setMessage={setMessage} uoms={uoms} onRefresh={onRefresh} /> : null}
      </div>
      <footer className="border-t bg-white px-4 py-3">
        {photosDirty ? <p className="mb-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">⚠️ มีการแก้ไขรูปภาพ — กดปุ่มบันทึกสีแดงด้านล่างเพื่อยืนยัน</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {admin && item.id && item.is_active !== false ? <button type="button" className="rounded-md bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900" onClick={() => onAsk("suspend")}>⏸️ ระงับการใช้</button> : null}
            {admin && item.id && item.is_active === false ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white" onClick={onActivate}>▶️ เปิดใช้งานสินค้า</button> : null}
            {admin && item.id ? <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm font-semibold text-red-700" onClick={() => onAsk("delete")}>🗑️ ลบสินค้า</button> : null}
          </div>
          <div className="flex gap-2">
            <button type="button" className="rounded-md border px-4 py-2 text-sm" onClick={onClose}>ปิด</button>
            <button type="submit" form="fnb-item-master-form" className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={pending}>{admin || !item.id ? "💾 บันทึกการแก้ไขข้อมูลสินค้า" : isBranchManager ? "📨 ส่งคำขอแก้หน่วยนับให้พี่มะเส็งอนุมัติ" : "📨 ส่งคำขอแก้หน่วยนับ (ผ่านผู้จัดการขั้นที่ 1)"}</button>
          </div>
        </div>
      </footer>
      {ladderOpen ? <UomLadderModal brand={brand} branch="" itemId={item.id} code={item.short_code} name={item.name_th} countUom={item.count_uom} recipeUom={item.recipe_uom} recipePer={item.recipe_per_count_uom} locked={item.is_uom_locked === true} admin={admin} onClose={() => setLadderOpen(false)} onSaved={() => { setLadderOpen(false); onRefresh(); }} /> : null}
    </div>
  );
}

function ItemLifecycleDialog({ item, mode, onClose, onDone }: { item: FnbItemRow; mode: "suspend" | "delete"; onClose: () => void; onDone: (removed: boolean) => void }) {
  const [impact, setImpact] = useState<{ branchBalances: { branchCode: string; qty: number; uom: string }[]; activeMenus: string[]; activeBases: string[]; ledgerTxCount: number; canHardDelete: boolean } | null>(null);
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    void inspectFnbItemLifecycleImpactAction(item.id).then((loaded) => {
      setImpact(loaded.data);
      if (loaded.error) setNote(loaded.error);
    });
  }, [item.id]);
  const stock = impact?.branchBalances[0];
  const preview = mode === "delete" && impact && !impact.canHardDelete
    ? stock
      ? `ลบไม่ได้: ยังมียอดสต็อกคงเหลือที่ ${stock.branchCode} (${Math.abs(stock.qty).toLocaleString("th-TH", { maximumFractionDigits: 3 })} ${stock.uom}) — กรุณาปรับสต็อกเป็น 0 ก่อน หรือใช้ปุ่ม 'ระงับการใช้ชั่วคราว'`
      : impact.activeMenus.length + impact.activeBases.length > 0
        ? `ลบไม่ได้: ยังผูกอยู่ในสูตรชง ${[...impact.activeMenus, ...impact.activeBases.map((name) => `เบส ${name}`)].join(", ")} — ถอดออกจากสูตรก่อน หรือระงับการใช้ชั่วคราว`
        : `ลบถาวรไม่ได้: เคยมีประวัติเคลื่อนไหวในสมุดบัญชีคลัง ${impact.ledgerTxCount} รายการ แม้ยอดปัจจุบันเป็น 0 แล้ว แนะนำให้กดระงับเก็บเข้ากรุแทน`
    : "";
  function archive() {
    start(async () => {
      const saved = await setFnbItemActiveStatusAction({ itemId: item.id, isActive: false, reason: "ระงับการใช้ชั่วคราว (ยังไม่มีจำหน่าย)" });
      if (saved.error || !saved.data.ok) { toast.error(saved.error || "ระงับไม่สำเร็จ"); return; }
      toast.success("ระงับการใช้ชั่วคราวแล้ว");
      onDone(false);
    });
  }
  function remove() {
    start(async () => {
      const saved = await deleteFnbItemPermanentlyAction({ itemId: item.id });
      if (!saved.data.ok) { setNote(saved.data.blockedReason || saved.error || "ลบสินค้าไม่สำเร็จ"); return; }
      toast.success("ลบสินค้าแล้ว");
      onDone(true);
    });
  }
  const shown = note || preview;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="max-h-[80vh] w-full max-w-lg overflow-auto rounded-xl bg-white p-4 shadow-xl" onClick={(event) => event.stopPropagation()}>
        <h2 className="text-base font-bold text-slate-900">{mode === "suspend" ? `ระงับการใช้ ${item.short_code}` : `ลบสินค้า ${item.short_code}`}</h2>
        <p className="mt-1 text-sm text-slate-600">{item.name_th}</p>
        {!impact ? <p className="mt-3 text-sm text-slate-500">กำลังตรวจสต็อกทุกสาขาและสูตรชง...</p> : (
          <div className="mt-3 space-y-2 text-sm text-slate-800">
            <p className="font-semibold">ยอดคงเหลือรายสาขา</p>
            {impact.branchBalances.length === 0 ? <p className="text-slate-500">ไม่มีสต็อกคงเหลือ</p> : impact.branchBalances.map((row) => <p key={row.branchCode}>{row.branchCode}: {row.qty.toLocaleString("th-TH", { maximumFractionDigits: 3 })} {row.uom}</p>)}
            <p className="font-semibold">สูตรชงที่ใช้อยู่</p>
            {impact.activeMenus.length + impact.activeBases.length === 0 ? <p className="text-slate-500">ไม่ได้ผูกเมนูหรือเบสที่เปิดใช้งาน</p> : <p>{[...impact.activeMenus, ...impact.activeBases.map((name) => `เบส ${name}`)].join(", ")}</p>}
            <p>ประวัติสมุดบัญชีคลัง {impact.ledgerTxCount.toLocaleString("th-TH")} รายการ</p>
          </div>
        )}
        {shown ? <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-950">{shown}</p> : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={onClose}>ปิด</button>
          {mode === "delete" && (Boolean(shown) || (impact != null && !impact.canHardDelete)) ? <button type="button" className="rounded-md bg-amber-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={pending} onClick={archive}>⏸️ ระงับการใช้แทน</button> : null}
          {mode === "delete" && impact?.canHardDelete && !note ? <button type="button" className="rounded-md bg-red-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={pending} onClick={remove}>ยืนยันลบถาวร</button> : null}
          {mode === "suspend" ? <button type="button" className="rounded-md bg-amber-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={pending} onClick={archive}>ยืนยันระงับการใช้</button> : null}
        </div>
      </div>
    </div>
  );
}

function CatchWeightFields({ item }: { item: FnbItemRow | null }) {
  const [on, setOn] = useState(item?.is_catch_weight_produce === true);
  const [label, setLabel] = useState(item?.piece_uom_label || "ลูก");
  const [avg, setAvg] = useState(String(item?.avg_gross_grams_per_piece || 110));
  const [yieldPct, setYieldPct] = useState(String(item?.prep_yield_pct || 80));
  const profile = produceProfile({ is_catch_weight_produce: on, piece_uom_label: label, avg_gross_grams_per_piece: Number(avg), prep_yield_pct: Number(yieldPct) });
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 md:col-span-2">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input name="is_catch_weight_produce" type="checkbox" checked={on} onChange={(event) => setOn(event.target.checked)} />
        🍋 โหมดผลไม้สดนับคู่ (ซื้อเป็น กก./ลูก · หั่นเป็นลูก · ชั่งทิ้งเป็นกรัม)
      </label>
      {on ? (
        <div className="mt-2 grid gap-2 md:grid-cols-3">
          <label className="text-xs">หน่วยนับรายผล<input className={field} name="piece_uom_label" value={label} onChange={(event) => setLabel(event.target.value)} /></label>
          <label className="text-xs">น้ำหนักเฉลี่ยต่อลูกเริ่มต้น (g)<input className={field} name="avg_gross_grams_per_piece" type="number" min="1" step="1" value={avg} onChange={(event) => setAvg(event.target.value)} /></label>
          <label className="text-xs">เปอร์เซ็นต์เนื้อพร้อมใช้หลังหั่นปาดหัวท้าย/แกน (%)<input className={field} name="prep_yield_pct" type="number" min="1" max="100" step="1" value={yieldPct} onChange={(event) => setYieldPct(event.target.value)} /></label>
          <p className="text-sm md:col-span-3">หั่น 1 {profile.label} (~{profile.avg} g) ได้เนื้อพร้อมใช้เฉลี่ย ~{profile.usablePerPiece} g</p>
        </div>
      ) : (
        <>
          <input type="hidden" name="piece_uom_label" value={label || "ลูก"} />
          <input type="hidden" name="avg_gross_grams_per_piece" value={avg || "110"} />
          <input type="hidden" name="prep_yield_pct" value={yieldPct || "80"} />
        </>
      )}
    </div>
  );
}

function PackForm({
  itemId,
  packs,
  pending,
  start,
  setMessage,
  uoms,
  onRefresh,
}: {
  itemId: string;
  packs: FnbVendorPackRow[];
  pending: boolean;
  start: (callback: () => void) => void;
  setMessage: (message: string) => void;
  uoms: FnbMasterUomRow[];
  onRefresh: () => void;
}) {
  return (
    <form className="space-y-3 p-4" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const node = event.currentTarget;
      start(async () => {
        const saved = await saveFnbVendorPackAction({
          item_id: itemId,
          vendor_name: String(form.get("vendor_name") ?? ""),
          pack_label: String(form.get("pack_label") ?? ""),
          purchase_uom: String(form.get("purchase_uom") ?? ""),
          recipe_qty_per_pack: Number(form.get("recipe_qty_per_pack") ?? 1),
          unit_price: Number(form.get("unit_price") ?? 0),
          vat_mode: String(form.get("vat_mode") ?? "EX_VAT"),
          moq_qty: Number(form.get("moq_qty") ?? 0),
          under_moq_surcharge_thb: Number(form.get("under_moq_surcharge_thb") ?? 0),
          is_local_urgent_pack: form.get("is_local_urgent_pack") === "on",
        });
        if (saved.error) toast.error(saved.error);
        else { toast.success("บันทึกแหล่งซื้อแล้ว"); node.reset(); onRefresh(); }
        setMessage(saved.error ?? "บันทึกแหล่งซื้อแล้ว");
      });
    }}>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="py-1">ผู้ขาย</th><th>ขนาดแพ็ก</th><th>ราคา</th><th>VAT</th><th>MOQ</th></tr></thead>
        <tbody>
          {packs.map((pack) => <tr key={pack.id} className="border-t"><td className="py-1">{pack.vendor_name}</td><td>{pack.pack_label} · {pack.purchase_uom}</td><td>{pack.unit_price.toFixed(2)}</td><td>{pack.vat_mode}</td><td>{pack.moq_qty ?? 0}</td></tr>)}
          {packs.length === 0 ? <tr><td colSpan={5} className="py-3 text-slate-400">ยังไม่มีแหล่งซื้อ</td></tr> : null}
        </tbody>
      </table>
      <input className={field} name="vendor_name" placeholder="SUPER DAN / มาลี / แพนฟู้ด / GO Wholesale" required />
      <div className="grid gap-2 md:grid-cols-2">
        <input className={field} name="pack_label" placeholder="Litre / Carton" />
        <select className={field} name="purchase_uom" defaultValue={uoms.find((row) => row.allowAsPurchaseUom)?.uomNameTh || "ชิ้น"}>{uoms.filter((row) => row.allowAsPurchaseUom).map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}</select>
        <input className={field} name="recipe_qty_per_pack" type="number" step="0.0001" placeholder="ปริมาณสูตรต่อแพ็ก" />
        <input className={field} name="unit_price" type="number" step="0.01" placeholder="ราคา" />
        <select className={field} name="vat_mode">{FNB_VAT_MODES.map((mode) => <option key={mode}>{mode}</option>)}</select>
        <input className={field} name="moq_qty" type="number" placeholder="MOQ" />
        <input className={field} name="under_moq_surcharge_thb" type="number" step="0.01" placeholder="ค่าไม่ถึงขั้นต่ำ" />
        <label className="flex items-center gap-2 text-sm"><input name="is_local_urgent_pack" type="checkbox" />แพ็กด่วนในพื้นที่</label>
      </div>
      <button className="rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white" disabled={pending}>เพิ่มแหล่งซื้อ</button>
    </form>
  );
}

function PhotoLightbox({ zoom, onClose, onIndex }: { zoom: ZoomState; onClose: () => void; onIndex: (index: number) => void }) {
  const url = zoom.urls[zoom.index] || "";
  const caption = zoom.captions[zoom.index] || "";
  return (
    <div className="fixed inset-0 z-[10050] flex items-center justify-center bg-slate-950/80 p-4" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-3xl overflow-auto rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
        <p className="text-sm font-semibold text-slate-900">{zoom.code} · {zoom.title}</p>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={caption || zoom.title} className="mt-3 max-h-[70vh] w-full object-contain" />
        ) : null}
        {caption ? <p className="mt-2 text-sm text-slate-600">{caption}</p> : null}
        <div className="mt-3 flex items-center justify-between gap-2">
          {zoom.urls.length > 1 ? <button type="button" className="rounded-md border px-3 py-1 text-sm disabled:opacity-40" disabled={zoom.index <= 0} onClick={() => onIndex(zoom.index - 1)}>ก่อนหน้า</button> : <span />}
          <span className="text-xs text-slate-500">{zoom.urls.length ? `${zoom.index + 1} / ${zoom.urls.length}` : ""}</span>
          {zoom.urls.length > 1 ? <button type="button" className="rounded-md border px-3 py-1 text-sm disabled:opacity-40" disabled={zoom.index >= zoom.urls.length - 1} onClick={() => onIndex(zoom.index + 1)}>ถัดไป</button> : null}
          <button type="button" className="rounded-md bg-slate-900 px-3 py-1 text-sm text-white" onClick={onClose}>ปิด</button>
        </div>
      </div>
    </div>
  );
}
