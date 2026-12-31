"use client";

import { useEffect, useLayoutEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { archivePrepBaseAction, copyBrandStarterAction, copyMenuToChatornAction, deleteFnbMenuPermanentlyAction, getBomUsageForecastAction, restorePrepBaseAction, saveMenuAction, saveMenuBomAction, savePrepBaseAction, setFnbMenuActiveStatusAction, updateMenuChannelPricesAction, updateMenuCoreAttributesAction } from "@/lib/actions/fnb-menus";
import { setPrepBaseAvailabilityAction } from "@/lib/actions/fnb-shortage";
import { BrandMenuPostersButtonAndModal, CategoryPosterButtonAndModal, MenuAlbumAndStepsSection, MenuPhotoThumbBadge, PrepBaseSopGallerySection } from "@/components/fnb/menu-media-gallery-editor";
import { SopPdfBulkImporterModal } from "@/components/fnb/sop-pdf-bulk-importer-modal";
import { PosAliasPanel } from "@/components/fnb/pos-shift-desk";
import { MenuProposalBanner, StoreMenuProposalModal } from "@/components/fnb/store-menu-proposal-modal";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { listPendingMenuProposalsAction, packagingPresetAction } from "@/lib/actions/fnb-menu-proposals";
import { listPosAliasDeskAction } from "@/lib/actions/fnb-pos-shift";
import { bomItemBucket, utilityDisplay } from "@/lib/fnb/bom-picker";
import { FNB_SCOOP_HINTS, type FnbBomCatalogItem, type FnbBomVarianceRow, type FnbBranchOption, type FnbMenuBomLineRow, type FnbMenuRow, type FnbPosCategoryOption, type FnbPrepBaseCost, type FnbPrepBaseRow } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";
const priceField = "h-9 w-24 rounded-md border bg-white px-2.5 text-right text-sm font-semibold tabular-nums";
const drawerClass = "overflow-y-auto sm:max-w-xl max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:h-[90dvh] max-sm:rounded-t-2xl max-sm:!inset-y-auto max-sm:!top-auto max-sm:!h-[90dvh]";

function cupRank(size: string): number {
  if (size === "R") return 1;
  if (size === "L") return 2;
  if (size === "16A") return 3;
  if (size === "SINGLE") return 4;
  return 9;
}

function baht(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded} ฿` : `${rounded.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ฿`;
}

function marginClass(pct: number): string {
  if (pct < 0) return "text-red-700";
  if (pct < 30) return "text-orange-700";
  if (pct >= 50) return "text-emerald-700";
  return "text-slate-600";
}

function tempBadge(menu: FnbMenuRow): { label: string; className: string } {
  if (menu.cup_size === "SINGLE") return { label: "📦 ชิ้นเดี่ยว", className: "bg-slate-100 text-slate-700" };
  if (menu.temperature === "HOT" || menu.cup_size === "16A") return { label: `🔥 ร้อน ${menu.cup_size || "16A"}`, className: "bg-orange-100 text-orange-800" };
  if (menu.temperature === "FRAPPE") return { label: `🍧 ปั่น ${menu.cup_size || ""}`.trim(), className: "bg-violet-100 text-violet-800" };
  if (menu.cup_size === "L") return { label: "🧊 เย็น L", className: "bg-indigo-100 text-indigo-800" };
  if (menu.cup_size === "R") return { label: "🧊 เย็น R", className: "bg-sky-100 text-sky-800" };
  return { label: `${menu.temperature || "เมนู"} ${menu.cup_size || ""}`.trim(), className: "bg-slate-100 text-slate-700" };
}

function lineBucket(line: FnbMenuBomLineRow, catalog: FnbBomCatalogItem[]): "base" | "drink" | "pack" {
  if (line.component_type === "UTILITY") return "drink";
  if (line.component_type === "PREP_BASE") return "base";
  const item = catalog.find((entry) => entry.id === line.item_id);
  if (line.is_packaging || bomItemBucket(item?.item_category || "", item?.short_code || "") === "pack") return "pack";
  return "drink";
}

function shownBomUnit(line: FnbMenuBomLineRow, catalog: FnbBomCatalogItem[]) {
  if (line.usage_uom !== "pcs") return line.usage_uom || "pcs";
  const item = catalog.find((row) => row.id === line.item_id);
  if (item?.recipe_uom && item.recipe_uom !== "g" && item.recipe_uom !== "ml" && item.recipe_uom !== "pcs") return item.recipe_uom;
  return "pcs";
}

function partTitle(line: FnbMenuBomLineRow, catalog: FnbBomCatalogItem[], bases: FnbPrepBaseRow[], brand: string): string {
  if (line.component_type === "UTILITY") return utilityDisplay(line.utility_code || "");
  if (line.component_type === "PREP_BASE") {
    const base = bases.find((row) => row.base_code === line.prep_base_code && row.brand_code === brand);
    return `${line.prep_base_code || "เบส"} · ${base?.base_name_th || "น้ำเบส"}`;
  }
  const item = catalog.find((row) => row.id === line.item_id);
  return item ? `${item.short_code} · ${item.name_th}` : "วัตถุดิบ";
}

function recipeBlurb(menu: FnbMenuRow, lines: FnbMenuBomLineRow[], catalog: FnbBomCatalogItem[]): string {
  const recipe = lines.filter((line) => line.menu_id === menu.id);
  const finishedGoods = Boolean(menu.linked_item_id) && /ขนม|ของสะสม/.test(`${menu.pos_cat_label || ""} ${menu.menu_category}`);
  if (recipe.length === 0 && finishedGoods) return "📦 สินค้าสำเร็จรูปตัดสต็อกรายชิ้น";
  if (recipe.length === 0) return "ยังไม่มีสูตรชง";
  const base = recipe.find((line) => line.component_type === "PREP_BASE");
  const drink = recipe.find((line) => lineBucket(line, catalog) === "drink");
  const pack = recipe.some((line) => lineBucket(line, catalog) === "pack");
  const bits: string[] = [];
  if (base) bits.push(`🫖 ${base.prep_base_code} ${base.usage_qty}${base.usage_uom}`);
  if (drink) {
    if (drink.component_type === "UTILITY") bits.push(`${utilityDisplay(drink.utility_code || "")} ${drink.usage_qty}${drink.usage_uom}`);
    else {
      const item = catalog.find((row) => row.id === drink.item_id);
      bits.push(`🥛 ${item?.name_th || item?.short_code || "วัตถุดิบ"} ${drink.usage_qty}${drink.usage_uom}`);
    }
  }
  const head = bits.join(" · ");
  return pack ? `${head}${head ? " + " : ""}ชุดแก้ว ${menu.cup_size || ""}`.trim() : head;
}

export function MenusWorkspace({
  bases,
  menus,
  lines,
  catalog,
  posCategories = [],
  branches,
  brand,
  isSuperAdmin = false,
  canViewCost = false,
  activeBranch = "",
  actorSource = "desktop",
  readOnlyStudy = false,
  brandMenuPosterUrls = [],
}: {
  bases: FnbPrepBaseRow[];
  menus: FnbMenuRow[];
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  prepCosts: FnbPrepBaseCost[];
  posCategories?: FnbPosCategoryOption[];
  branches: FnbBranchOption[];
  brand: "LUCKY_CUP" | "CHATORN";
  isSuperAdmin?: boolean;
  canViewCost?: boolean;
  activeBranch?: string;
  actorSource?: "desktop" | "liff";
  readOnlyStudy?: boolean;
  brandMenuPosterUrls?: string[];
}) {
  const showCost = isSuperAdmin && canViewCost && !readOnlyStudy;
  const [tab, setTab] = useState<"directory" | "forecast">("directory");
  const branchCode = activeBranch || branches.find((item) => item.brand_code === brand)?.branch_code || branches[0]?.branch_code || "";
  return (
    <div className="space-y-4">
      {isSuperAdmin && actorSource !== "liff" ? <SlipQueueGate brand={brand} /> : null}
      {branchCode && !readOnlyStudy ? <MenuProposalBanner brand={brand} branch={branchCode} /> : null}
      {isSuperAdmin ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${tab === "directory" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("directory")}>เมนูและสูตรชง</button>
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${tab === "forecast" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("forecast")}>คาดการณ์การเบิกวัตถุดิบ</button>
        </div>
      ) : null}
      {tab === "forecast" && isSuperAdmin ? <ForecastPanel branches={branches} canViewCost={showCost} /> : (
        <MenuDirectory bases={bases} menus={menus} lines={lines} catalog={catalog} posCategories={posCategories} brand={brand} branchCode={branchCode} isSuperAdmin={isSuperAdmin} showCost={showCost} actorSource={actorSource} readOnlyStudy={readOnlyStudy} brandMenuPosterUrls={brandMenuPosterUrls} />
      )}
    </div>
  );
}

function SlipQueueGate({ brand }: { brand: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => { void listPosAliasDeskAction(brand).then((loaded) => setCount(loaded.data.queue.length)); }, [brand]);
  if (count === 0) return null;
  return <PosAliasPanel brand={brand} />;
}

function MenuDirectory(props: {
  bases: FnbPrepBaseRow[];
  menus: FnbMenuRow[];
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  posCategories: FnbPosCategoryOption[];
  brand: "LUCKY_CUP" | "CHATORN";
  branchCode: string;
  isSuperAdmin: boolean;
  showCost: boolean;
  actorSource: "desktop" | "liff";
  readOnlyStudy?: boolean;
  brandMenuPosterUrls?: string[];
}) {
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState("ALL");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [basesOpen, setBasesOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [proposal, setProposal] = useState<{ mode: "EDIT_BOM" | "REMOVE_NONEXISTENT" | "ADD_SIZE" | "NEW_MENU"; sourceMenuId?: string; name?: string } | null>(null);
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const [editingBase, setEditingBase] = useState<FnbPrepBaseRow | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<FnbPrepBaseRow | null>(null);
  const [archiveReason, setArchiveReason] = useState("");
  const [pauseTarget, setPauseTarget] = useState<FnbPrepBaseRow | null>(null);
  const [pauseNote, setPauseNote] = useState("");
  const [bomOpen, setBomOpen] = useState(false);
  const [channelPrices, setChannelPrices] = useState<Record<string, { retail: string; lineman: string; grab: string }>>({});
  const [isMobileView, setIsMobileView] = useState(props.actorSource === "liff");
  useEffect(() => { setBomOpen(false); }, [selectedId]);
  useEffect(() => { setExpandedKeys(new Set()); setSelectedId(null); }, [props.brand]);
  useLayoutEffect(() => {
    if (props.actorSource === "liff") {
      setIsMobileView(true);
      return;
    }
    const media = window.matchMedia("(max-width: 767px)");
    const apply = () => setIsMobileView(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [props.actorSource]);
  useEffect(() => {
    if (!props.branchCode) return;
    void listPendingMenuProposalsAction(props.brand, props.branchCode).then((loaded) => {
      setRequested(new Set((loaded.data.proposals || []).map((row) => row.menuId).filter(Boolean)));
    });
  }, [props.brand, props.branchCode, proposal]);
  const activeMenus = props.menus.filter((menu) => menu.brand_code === props.brand && menu.is_active);
  const inactiveMenus = props.menus.filter((menu) => menu.brand_code === props.brand && !menu.is_active);
  const pendingCount = activeMenus.filter((menu) => menu.is_bom_pending).length;
  const visibleBases = props.bases.filter((base) => base.brand_code === props.brand && base.is_active).sort((left, right) => left.base_code.localeCompare(right.base_code, "en"));
  const archivedBases = props.bases.filter((base) => base.brand_code === props.brand && !base.is_active);
  const categories = [...props.posCategories].sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, "th"));
  const needle = query.trim().toLowerCase();
  const filtered = (cat === "PAUSED" ? inactiveMenus : activeMenus).filter((menu) => {
    if (cat === "PENDING" && !menu.is_bom_pending) return false;
    if (cat !== "ALL" && cat !== "PENDING" && cat !== "PAUSED" && menu.pos_cat_code !== cat) return false;
    return !needle || `${menu.menu_code} ${menu.menu_name_th} ${menu.archive_reason || ""}`.toLowerCase().includes(needle);
  });
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; sort: number; rows: FnbMenuRow[] }>();
    for (const menu of filtered) {
      const key = menu.pos_cat_code || menu.pos_cat_label || "OTHER";
      const current = map.get(key) || { key, label: menu.pos_cat_label || menu.menu_category || "ไม่ระบุหมวด", sort: menu.pos_cat_sort ?? 999, rows: [] };
      current.rows.push(menu);
      map.set(key, current);
    }
    return [...map.values()].sort((left, right) => left.sort - right.sort || left.label.localeCompare(right.label, "th"));
  }, [filtered]);
  const brandMenus = [...activeMenus, ...inactiveMenus];
  const selected = brandMenus.find((menu) => menu.id === selectedId) || null;
  const siblings = selected ? brandMenus.filter((menu) => menu.menu_name_th === selected.menu_name_th && (menu.pos_cat_code || "") === (selected.pos_cat_code || "")).sort((left, right) => cupRank(left.cup_size) - cupRank(right.cup_size) || left.temperature.localeCompare(right.temperature, "en")) : [];
  useEffect(() => {
    if (needle) setExpandedKeys(new Set(groups.map((group) => group.key)));
    else if (cat === "ALL" || cat === "PAUSED" || cat === "PENDING") setExpandedKeys(new Set());
  }, [needle, cat, groups.length]);
  const allExpanded = groups.length > 0 && groups.every((group) => expandedKeys.has(group.key));
  function toggleGroup(key: string) {
    setExpandedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function toggleFold() {
    if (allExpanded) setExpandedKeys(new Set());
    else setExpandedKeys(new Set(groups.map((group) => group.key)));
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900">เมนู สูตรชง และเบส</h1>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="rounded-full border bg-white px-3 py-2 text-sm" onClick={() => setBasesOpen(true)}>[ 🫖 เบสเตรียมขาย & ช้อนตวง ({visibleBases.length}) ]</button>
          {props.readOnlyStudy ? null : <button type="button" className="rounded-full bg-[#DC2626] px-3 py-2 text-sm text-white" onClick={() => setProposal({ mode: "NEW_MENU" })}>[ ➕ ขอเพิ่มเมนู / ไซส์ / ปรับสูตร ]</button>}
          {props.isSuperAdmin ? <button type="button" className="rounded-full border border-slate-900 px-3 py-2 text-sm" onClick={() => setCreateOpen(true)}>[ ⚡ เพิ่มเมนูใหม่ (Admin) ]</button> : null}
          <BrandMenuPostersButtonAndModal brand={props.brand} posterUrls={props.brandMenuPosterUrls ?? []} isSuperAdmin={props.isSuperAdmin} />
          {props.isSuperAdmin && !props.readOnlyStudy ? <SopPdfBulkImporterModal brand={props.brand} menus={brandMenus} bases={visibleBases} isSuperAdmin={props.isSuperAdmin} /> : null}
        </div>
      </div>
      <div className="sticky top-0 z-20 space-y-2 bg-white/95 py-2 backdrop-blur">
        <div className="relative">
          <input className="h-12 w-full rounded-xl border border-slate-200 px-4 pr-16 text-base" value={query} placeholder="🔍 ค้นหาชื่อเมนู หรือ รหัสย่อ (เช่น อเมริกาโน่, ลาเต้, มัทฉะ, AMER, PREM)..." onChange={(event) => setQuery(event.target.value)} />
          {query ? <button type="button" className="absolute top-1/2 right-3 -translate-y-1/2 text-sm text-slate-500" onClick={() => setQuery("")}>[×]</button> : null}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          <button type="button" className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${cat === "ALL" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => { setCat("ALL"); setExpandedKeys(new Set()); }}>ทั้งหมด ({activeMenus.length})</button>
          <button type="button" className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${cat === "PENDING" ? "bg-amber-500 text-white" : pendingCount > 0 ? "bg-amber-100 text-amber-950 ring-1 ring-amber-300" : "bg-white ring-1 ring-slate-200"}`} onClick={() => { setCat("PENDING"); setExpandedKeys(new Set()); }}>🆕 รอผูกสูตร ({pendingCount})</button>
          {categories.map((item) => {
            const count = activeMenus.filter((menu) => menu.pos_cat_code === item.code).length;
            return <button key={item.code} type="button" className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${cat === item.code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => { setCat(item.code); setExpandedKeys(new Set([item.code])); }}>{item.label} ({count})</button>;
          })}
          <button type="button" className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${cat === "PAUSED" ? "bg-amber-700 text-white" : "bg-amber-50 text-amber-950 ring-1 ring-amber-200"}`} onClick={() => { setCat("PAUSED"); setExpandedKeys(new Set()); }}>⏸️ พักขาย / ตามฤดูกาล ({inactiveMenus.length})</button>
          <button type="button" className="shrink-0 rounded-full bg-slate-100 px-3 py-1.5 text-sm" onClick={toggleFold}>{allExpanded ? "ยุบทุกหมวด" : "ขยายทุกหมวด"}</button>
        </div>
      </div>
      {groups.length === 0 ? <p className="rounded-xl bg-white p-4 text-sm text-slate-500">ไม่พบเมนูที่ตรงกับคำค้น</p> : null}
      {groups.map((group) => (
        <section key={group.key} className="overflow-hidden rounded-xl border bg-white">
          <div className="flex w-full items-center justify-between gap-2 px-4 py-3">
            <button type="button" className="min-w-0 flex-1 text-left font-semibold" onClick={() => toggleGroup(group.key)}>
              <span>{group.label}</span>
            </button>
            <CategoryPosterButtonAndModal category={categories.find((item) => item.code === group.key)} brand={props.brand} isSuperAdmin={props.isSuperAdmin} />
            <button type="button" className="text-sm font-normal text-slate-500" onClick={() => toggleGroup(group.key)}>
              {expandedKeys.has(group.key) ? "พับ" : "กาง"} · {group.rows.length}
            </button>
          </div>
          {expandedKeys.has(group.key) ? group.rows.map((menu) => {
            const badge = tempBadge(menu);
            const cost = props.showCost ? menu.theoretical_cost_thb : null;
            const profit = cost == null ? null : menu.retail_price - cost;
            const pct = cost != null && menu.retail_price > 0 && profit != null ? (profit / menu.retail_price) * 100 : 0;
            const missingCost = menu.missing_cost_items_count ?? 0;
            const expanded = isMobileView && selectedId === menu.id;
            const cue = expanded ? "พับเก็บ ⌃" : isMobileView ? (menu.is_bom_pending ? "ผูกสูตร ⌄" : "ดูสูตร ⌄") : (menu.is_bom_pending ? "ผูกสูตร ›" : "ดูสูตร ›");
            return (
              <div key={menu.id}>
                <button type="button" className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t px-4 py-3 text-left hover:bg-slate-50 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_auto]" onClick={() => setSelectedId(expanded ? null : menu.id)}>
                  <span className="flex min-w-0 items-start gap-2">
                    <MenuPhotoThumbBadge urls={menu.image_urls ?? []} title={menu.menu_name_th} />
                    <span className="min-w-0">
                    <span className="block font-semibold text-slate-900">{menu.menu_name_th}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs text-slate-400">{menu.menu_code}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span>
                      {menu.is_bom_pending ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">🆕 รอผูกสูตร</span> : null}
                      {!menu.is_active ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⏸️ พักขาย: {menu.archive_reason || "เมนูตามฤดูกาล"}</span> : null}
                      {requested.has(menu.id) ? <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-900">⏳ รอตรวจสูตร</span> : null}
                    </span>
                    </span>
                  </span>
                  <span className="hidden truncate text-sm text-slate-500 md:block">{recipeBlurb(menu, props.lines, props.catalog)}</span>
                  <span className="text-right tabular-nums">
                    <span className="block font-semibold text-slate-900">{baht(menu.retail_price)}</span>
                    {props.showCost && cost != null && profit != null ? (missingCost === 0 ? <span className={`block text-xs ${marginClass(pct)}`}>ทุน {cost.toFixed(2)} · กำไร {pct.toFixed(0)}%</span> : cost <= 0 ? <span className="block text-xs text-amber-700">รอลงบิลซื้อ ({missingCost} ตัว)</span> : <span className="block text-xs text-amber-700">ทุนบางส่วน {cost.toFixed(2)} · รอบิลซื้อ {missingCost} ตัว</span>) : null}
                    <span className={`block text-sm ${expanded ? "font-semibold text-slate-900" : menu.is_bom_pending ? "text-orange-700" : "text-slate-500"}`}>{cue}</span>
                  </span>
                </button>
                {expanded && selected ? <MobileRecipeCard menu={selected} siblings={siblings} lines={props.lines} catalog={props.catalog} bases={props.bases} categories={categories} brand={props.brand} branchCode={props.branchCode} isSuperAdmin={props.isSuperAdmin} showCost={props.readOnlyStudy ? false : props.showCost} readOnlyStudy={props.readOnlyStudy} requested={requested.has(selected.id)} bomOpen={bomOpen} setBomOpen={setBomOpen} channelPrices={channelPrices} setChannelPrices={setChannelPrices} pending={pending} start={start} onPick={setSelectedId} onPropose={setProposal} onCopied={setMessage} onCollapse={() => setSelectedId(null)} /> : null}
              </div>
            );
          }) : null}
        </section>
      ))}
      <Sheet open={Boolean(selected && !isMobileView)} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
        <SheetContent className={drawerClass}>
          {selected ? <MenuDrawer menu={selected} siblings={siblings} lines={props.lines} catalog={props.catalog} bases={props.bases} categories={categories} brand={props.brand} branchCode={props.branchCode} isSuperAdmin={props.isSuperAdmin} showCost={props.readOnlyStudy ? false : props.showCost} readOnlyStudy={props.readOnlyStudy} requested={requested.has(selected.id)} bomOpen={bomOpen} setBomOpen={setBomOpen} channelPrices={channelPrices} setChannelPrices={setChannelPrices} pending={pending} start={start} onPick={setSelectedId} onPropose={setProposal} onCopied={setMessage} /> : null}
        </SheetContent>
      </Sheet>
      <Sheet open={basesOpen} onOpenChange={setBasesOpen}>
        <SheetContent className={drawerClass}>
          <SheetHeader><SheetTitle>🫖 เบสเตรียมขาย & ช้อนตวง</SheetTitle><SheetDescription>มาตรฐานหน้าบาร์ของแบรนด์นี้</SheetDescription></SheetHeader>
          <div className="space-y-3 px-6 py-4">
            <div className="flex flex-wrap gap-2">{FNB_SCOOP_HINTS.map((hint) => <span key={hint} className="rounded-full bg-red-50 px-3 py-1 text-xs text-red-800">ช้อนตวง {hint}</span>)}</div>
            {visibleBases.map((base) => (
              <article key={base.base_code} className="rounded-xl border p-3 text-sm">
                <p className="font-semibold">{base.base_code} · {base.base_name_th}</p>
                <p>ปริมาตรที่ได้ {base.yield_qty_ml} ml · อายุหลังต้ม {base.shelf_life_hours ?? "—"} ชม.</p>
                <PrepBaseSopGallerySection base={base} brand={props.brand} isSuperAdmin={props.isSuperAdmin} readOnlyStudy={props.readOnlyStudy} />
                {base.availability_mode === "FRANCHISE_SHORTAGE_PAUSED" ? <p className="text-xs text-amber-800">พักชั่วคราว: {base.shortage_pause_note}</p> : null}
                {props.isSuperAdmin ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className="rounded-md border px-2 py-1" onClick={() => setEditingBase(base)}>แก้ไข</button>
                    {base.availability_mode === "FRANCHISE_SHORTAGE_PAUSED" ? <button type="button" className="rounded-md border px-2 py-1" onClick={() => start(async () => { const saved = await setPrepBaseAvailabilityAction({ brandCode: props.brand, baseCode: base.base_code, mode: "AVAILABLE" }); setMessage(saved.error ?? "เปิดกลับมาขายปกติแล้ว"); })}>เปิดกลับมาขายปกติ</button> : <button type="button" className="rounded-md border px-2 py-1" onClick={() => { setPauseTarget(base); setPauseNote(""); }}>พักชั่วคราว</button>}
                    <button type="button" className="rounded-md border px-2 py-1" onClick={() => { setArchiveTarget(base); setArchiveReason(""); }}>ระงับถาวร</button>
                  </div>
                ) : null}
              </article>
            ))}
            {props.isSuperAdmin ? (
              <form key={editingBase?.base_code ?? "new-base"} className="grid gap-2" onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                start(async () => {
                  const saved = await savePrepBaseAction({ base_code: editingBase?.base_code || String(form.get("base_code") ?? ""), brand_code: props.brand, base_name_th: String(form.get("base_name_th") ?? ""), yield_qty_ml: Number(form.get("yield_qty_ml") ?? 0), shelf_life_hours: Number(form.get("shelf_life_hours") ?? 0) });
                  setMessage(saved.error ?? "บันทึกเบสแล้ว");
                  if (!saved.error) setEditingBase(null);
                });
              }}>
                <input className={field} name="base_code" placeholder="รหัสเบส JT / BT / MMK / ML" defaultValue={editingBase?.base_code ?? ""} readOnly={Boolean(editingBase)} required />
                <input className={field} name="base_name_th" placeholder="ชื่อเบส" defaultValue={editingBase?.base_name_th ?? ""} required />
                <input className={field} name="yield_qty_ml" type="number" placeholder="ปริมาตร ml" defaultValue={editingBase?.yield_qty_ml ?? ""} />
                <input className={field} name="shelf_life_hours" type="number" placeholder="อายุหลังต้ม (ชม.)" defaultValue={editingBase?.shelf_life_hours ?? ""} />
                <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={pending}>{editingBase ? "บันทึกการแก้ไข" : "เพิ่มเบส"}</button>
              </form>
            ) : null}
            {archivedBases.length > 0 && props.isSuperAdmin ? <p className="text-xs text-slate-500">{archivedBases.map((base) => <button key={base.base_code} type="button" className="mr-2 underline" onClick={() => start(async () => { const saved = await restorePrepBaseAction({ brand_code: props.brand, base_code: base.base_code }); setMessage(saved.error ?? "เปิดใช้งานอีกครั้งแล้ว"); })}>เปิดใช้งานอีกครั้ง {base.base_code}</button>)}</p> : null}
            {pauseTarget && props.isSuperAdmin ? (
              <form className="grid gap-2 rounded-xl bg-amber-50 p-3" onSubmit={(event) => { event.preventDefault(); start(async () => { const saved = await setPrepBaseAvailabilityAction({ brandCode: props.brand, baseCode: pauseTarget.base_code, mode: "FRANCHISE_SHORTAGE_PAUSED", note: pauseNote }); setMessage(saved.error ?? "พักเบสชั่วคราวแล้ว"); if (!saved.error) setPauseTarget(null); }); }}>
                <p className="text-sm font-semibold">พักชั่วคราว {pauseTarget.base_code}</p>
                <input className={field} value={pauseNote} required onChange={(event) => setPauseNote(event.target.value)} />
                <button className="rounded-md bg-amber-700 px-3 py-2 text-sm text-white" disabled={pending}>ยืนยันพักชั่วคราว</button>
              </form>
            ) : null}
            {archiveTarget && props.isSuperAdmin ? (
              <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); start(async () => { const saved = await archivePrepBaseAction({ brand_code: props.brand, base_code: archiveTarget.base_code, reason: archiveReason }); setMessage(saved.error ?? "ระงับการใช้เบสแล้ว"); if (!saved.error) setArchiveTarget(null); }); }}>
                <input className={field} value={archiveReason} required placeholder="สาเหตุการระงับ" onChange={(event) => setArchiveReason(event.target.value)} />
                <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={pending}>ยืนยันระงับ {archiveTarget.base_code}</button>
              </form>
            ) : null}
            {message ? <p className="text-sm text-slate-600">{message}</p> : null}
          </div>
        </SheetContent>
      </Sheet>
      <Sheet open={createOpen} onOpenChange={setCreateOpen}>
        <SheetContent className={drawerClass}>
          <SheetHeader><SheetTitle>เพิ่มเมนูใหม่</SheetTitle><SheetDescription>บันทึกตรงโดยผู้บริหาร</SheetDescription></SheetHeader>
          <form className="grid gap-2 px-6 py-4" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const category = categories.find((item) => item.code === String(form.get("pos_cat_code") ?? ""));
            start(async () => {
              const saved = await saveMenuAction({
                brand_code: props.brand,
                menu_code: String(form.get("menu_code") ?? ""),
                menu_name_th: String(form.get("menu_name_th") ?? ""),
                cup_size: String(form.get("cup_size") ?? "R"),
                temperature: String(form.get("temperature") ?? "ICE"),
                retail_price: Number(form.get("retail_price") ?? 0),
                pos_cat_code: category?.code,
                menu_category: category?.label,
                bom: [{ component_type: String(form.get("component_type") ?? "RAW_ITEM"), item_id: String(form.get("item_id") ?? ""), prep_base_code: String(form.get("prep_base_code") ?? ""), usage_qty: Number(form.get("usage_qty") ?? 0), usage_uom: String(form.get("usage_uom") ?? "g") }],
              });
              setMessage(saved.error ?? "บันทึกเมนูแล้ว");
              if (!saved.error) setCreateOpen(false);
            });
          }}>
            <select className={field} name="pos_cat_code"><option value="">หมวดตามสลิป POS</option>{categories.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}</select>
            <input className={field} name="menu_code" placeholder="รหัสเมนู" required />
            <input className={field} name="menu_name_th" placeholder="ชื่อเมนู" required />
            <select className={field} name="cup_size"><option>R</option><option>L</option><option>16A</option><option>SINGLE</option></select>
            <select className={field} name="temperature"><option>ICE</option><option>HOT</option><option>FRAPPE</option><option>READY</option></select>
            <input className={field} name="retail_price" type="number" step="0.01" placeholder="ราคาขายหน้าร้าน" />
            <select className={field} name="component_type"><option value="PREP_BASE">น้ำเบส</option><option value="RAW_ITEM">วัตถุดิบชง</option></select>
            <input className={field} name="prep_base_code" placeholder="รหัสเบส เช่น JT" />
            <input className={field} name="item_id" placeholder="รหัสวัตถุดิบ ถ้ายูนิตเป็นวัตถุดิบชง" />
            <input className={field} name="usage_qty" type="number" step="0.01" placeholder="ปริมาณ" />
            <input className={field} name="usage_uom" placeholder="หน่วย g / ml" defaultValue="g" />
            <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={pending}>บันทึกเมนู</button>
          </form>
        </SheetContent>
      </Sheet>
      {proposal && props.branchCode ? <StoreMenuProposalModal brand={props.brand} branch={props.branchCode} preset={proposal} onClose={() => setProposal(null)} onSaved={() => setProposal(null)} /> : null}
    </div>
  );
}

function MenuAdminTools(props: { menu: FnbMenuRow; categories: FnbPosCategoryOption[]; pending: boolean; start: (callback: () => Promise<void>) => void; onRemoved: () => void }) {
  const router = useRouter();
  const menu = props.menu;
  const [name, setName] = useState(menu.menu_name_th);
  const [temp, setTemp] = useState<"ICE" | "HOT" | "FRAPPE" | "READY">(menu.temperature === "HOT" || menu.temperature === "FRAPPE" || menu.temperature === "READY" ? menu.temperature : "ICE");
  const [size, setSize] = useState<"R" | "L" | "16A" | "SINGLE">(menu.cup_size === "L" || menu.cup_size === "16A" || menu.cup_size === "SINGLE" ? menu.cup_size : "R");
  const [posCat, setPosCat] = useState(menu.pos_cat_code || "");
  const [pauseOpen, setPauseOpen] = useState(false);
  const [note, setNote] = useState("");
  const [pauseKind, setPauseKind] = useState<"season" | "stop">("season");
  const brandCategories = props.categories.filter((item) => item.brandCode === menu.brand_code || !item.brandCode);
  return (
    <div className="space-y-2">
      <details className="rounded-xl border bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-semibold">⚙️ แก้ไขตั้งต้นเมนู (อุณหภูมิ · ขนาดแก้ว · หมวด · ชื่อ)</summary>
        <div className="mt-2 grid gap-2">
          <input className={field} value={name} onChange={(event) => setName(event.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <select className={field} value={temp} onChange={(event) => setTemp(event.target.value as "ICE" | "HOT" | "FRAPPE" | "READY")}>
              <option value="HOT">ร้อน (HOT)</option>
              <option value="ICE">เย็น (ICE)</option>
              <option value="FRAPPE">ปั่น (FRAPPE)</option>
              <option value="READY">พร้อมเสิร์ฟ (READY)</option>
            </select>
            <select className={field} value={size} onChange={(event) => setSize(event.target.value as "R" | "L" | "16A" | "SINGLE")}>
              <option value="R">R</option>
              <option value="L">L</option>
              <option value="16A">16A</option>
              <option value="SINGLE">SINGLE</option>
            </select>
          </div>
          <select className={field} value={posCat} onChange={(event) => setPosCat(event.target.value)}>
            <option value="">หมวดเดิม</option>
            {brandCategories.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={props.pending} onClick={() => props.start(async () => {
            const saved = await updateMenuCoreAttributesAction({ menuId: menu.id, menuNameTh: name, temperature: temp, cupSize: size, posCatCode: posCat || undefined });
            if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกคุณสมบัติเมนูไม่สำเร็จ"); return; }
            toast.success("บันทึกคุณสมบัติเมนูแล้ว");
            router.refresh();
          })}>บันทึกคุณสมบัติเมนู</button>
        </div>
      </details>
      {menu.is_active ? (
        <div className="space-y-2 rounded-xl border p-3">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => setPauseOpen((open) => !open)}>⏸️ พักขาย / เมนูตามฤดูกาล</button>
          {pauseOpen ? (
            <div className="grid gap-2">
              <div className="flex flex-wrap gap-2">
                <button type="button" className={`rounded-full px-3 py-1 text-xs ${pauseKind === "season" ? "bg-amber-700 text-white" : "bg-amber-50 text-amber-950"}`} onClick={() => setPauseKind("season")}>🍂 พักขายจบฤดูกาล (Seasonal)</button>
                <button type="button" className={`rounded-full px-3 py-1 text-xs ${pauseKind === "stop" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setPauseKind("stop")}>🚫 ยกเลิกจำหน่ายถาวร</button>
              </div>
              <input className={field} value={note} placeholder="หมายเหตุสั้นๆ" onChange={(event) => setNote(event.target.value)} />
              <button type="button" className="rounded-md bg-amber-700 px-3 py-2 text-sm text-white" disabled={props.pending} onClick={() => props.start(async () => {
                const reason = note.trim() || (pauseKind === "stop" ? "ยกเลิกจำหน่ายถาวร" : "พักการขายตามฤดูกาล (Seasonal)");
                const saved = await setFnbMenuActiveStatusAction({ menuId: menu.id, isActive: false, reason });
                if (saved.error || !saved.data.ok) { toast.error(saved.error || "พักขายไม่สำเร็จ"); return; }
                toast.success("พักขายเมนูแล้ว");
                router.refresh();
              })}>ยืนยันพักขาย</button>
            </div>
          ) : null}
          <button type="button" className="rounded-md border border-red-200 px-3 py-2 text-sm text-red-800" disabled={props.pending} onClick={() => props.start(async () => {
            if (!window.confirm("ลบถาวรได้เฉพาะเมนูที่ไม่มีประวัติยอดขาย ยืนยันหรือไม่")) return;
            const saved = await deleteFnbMenuPermanentlyAction({ menuId: menu.id });
            if (saved.data.blockedReason) { toast.error(saved.data.blockedReason); return; }
            if (saved.error || !saved.data.ok) { toast.error(saved.error || "ลบเมนูไม่สำเร็จ"); return; }
            toast.success("ลบเมนูถาวรแล้ว");
            props.onRemoved();
            router.refresh();
          })}>🗑️ ลบถาวร (เฉพาะเมนูสร้างผิดไร้ยอดขาย)</button>
        </div>
      ) : (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-semibold">⏸️ พักขาย: {menu.archive_reason || "เมนูตามฤดูกาล"}</p>
          <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white" disabled={props.pending} onClick={() => props.start(async () => {
            const saved = await setFnbMenuActiveStatusAction({ menuId: menu.id, isActive: true });
            if (saved.error || !saved.data.ok) { toast.error(saved.error || "เปิดขายไม่สำเร็จ"); return; }
            toast.success("เปิดกลับมาขายแล้ว");
            router.refresh();
          })}>▶️ เปิดกลับมาขายใหม่ (สูตร BOM เดิมพร้อมใช้ทันที)</button>
        </div>
      )}
    </div>
  );
}

function MobileRecipeCard(props: {
  menu: FnbMenuRow;
  siblings: FnbMenuRow[];
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  bases: FnbPrepBaseRow[];
  categories: FnbPosCategoryOption[];
  brand: "LUCKY_CUP" | "CHATORN";
  branchCode: string;
  isSuperAdmin: boolean;
  showCost: boolean;
  readOnlyStudy?: boolean;
  requested: boolean;
  bomOpen: boolean;
  setBomOpen: (value: boolean) => void;
  channelPrices: Record<string, { retail: string; lineman: string; grab: string }>;
  setChannelPrices: (value: Record<string, { retail: string; lineman: string; grab: string }> | ((current: Record<string, { retail: string; lineman: string; grab: string }>) => Record<string, { retail: string; lineman: string; grab: string }>)) => void;
  pending: boolean;
  start: (callback: () => Promise<void>) => void;
  onPick: (id: string) => void;
  onPropose: (preset: { mode: "EDIT_BOM" | "REMOVE_NONEXISTENT" | "ADD_SIZE"; sourceMenuId: string; name?: string }) => void;
  onCopied: (message: string) => void;
  onCollapse: () => void;
}) {
  const menu = props.menu;
  const recipe = props.lines.filter((line) => line.menu_id === menu.id);
  const groupType = props.categories.find((item) => item.code === menu.pos_cat_code)?.groupType || "";
  const finished = Boolean(menu.linked_item_id) && recipe.length === 0 && /ขนม|ของสะสม/.test(`${menu.pos_cat_label || ""} ${menu.menu_category} ${groupType}`);
  const buckets = {
    base: recipe.filter((line) => lineBucket(line, props.catalog) === "base"),
    drink: recipe.filter((line) => lineBucket(line, props.catalog) === "drink"),
    pack: recipe.filter((line) => lineBucket(line, props.catalog) === "pack"),
  };
  const draft = props.channelPrices[menu.id] || { retail: String(menu.retail_price || ""), lineman: menu.lineman_price == null ? "" : String(menu.lineman_price), grab: menu.grab_price == null ? "" : String(menu.grab_price) };
  const retail = Number(draft.retail) || 0;
  const lineman = draft.lineman.trim() === "" ? null : Number(draft.lineman);
  const grab = draft.grab.trim() === "" ? null : Number(draft.grab);
  const cost = props.showCost ? menu.theoretical_cost_thb : null;
  function channelNote(price: number | null): string {
    if (cost == null || price == null || !(price > 0)) return "";
    const missing = menu.missing_cost_items_count ?? 0;
    if (missing > 0 && cost <= 0) return "รอลงบิลซื้อ";
    const profit = price - cost;
    const pct = (profit / price) * 100;
    const costText = missing > 0 && cost > 0 ? `ทุนบางส่วน ${cost.toFixed(2)}` : `ทุน ${cost.toFixed(2)}`;
    return `${costText} · กำไร ${pct.toFixed(0)}%`;
  }
  return (
    <article className="mx-3 mb-3 space-y-3 rounded-2xl border border-red-100 bg-white p-3 shadow-sm ring-1 ring-slate-200">
      {props.siblings.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {props.siblings.map((item) => {
            const itemBadge = tempBadge(item);
            return <button key={item.id} type="button" className={`rounded-full px-3 py-2 text-sm ${item.id === menu.id ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => props.onPick(item.id)}>{itemBadge.label}</button>;
          })}
        </div>
      ) : null}
      {props.showCost && cost != null ? (
        <form className="space-y-2 rounded-xl bg-slate-50 p-3" onSubmit={(event) => {
          event.preventDefault();
          props.start(async () => {
            const saved = await updateMenuChannelPricesAction(menu.id, retail, lineman != null && Number.isFinite(lineman) ? lineman : null, grab != null && Number.isFinite(grab) ? grab : null);
            if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกราคาไม่สำเร็จ"); return; }
            props.setChannelPrices((current) => ({ ...current, [menu.id]: draft }));
            toast.success("บันทึกราคา 3 ช่องทางแล้ว");
          });
        }}>
          <div className="grid grid-cols-3 gap-2">
            <label className="text-xs text-slate-600">หน้าร้าน<div className="mt-1 flex items-center gap-1"><input className={priceField} inputMode="decimal" value={draft.retail} onChange={(event) => props.setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, retail: event.target.value } }))} /><span>฿</span></div><p className="mt-1 leading-4">{channelNote(retail)}</p></label>
            <label className="text-xs text-slate-600">LineMan<div className="mt-1 flex items-center gap-1"><input className={priceField} inputMode="decimal" value={draft.lineman} onChange={(event) => props.setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, lineman: event.target.value } }))} /><span>฿</span></div><p className="mt-1 leading-4">{channelNote(lineman)}</p></label>
            <label className="text-xs text-slate-600">GrabFood<div className="mt-1 flex items-center gap-1"><input className={priceField} inputMode="decimal" value={draft.grab} onChange={(event) => props.setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, grab: event.target.value } }))} /><span>฿</span></div><p className="mt-1 leading-4">{channelNote(grab)}</p></label>
          </div>
          <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={props.pending}>[ 💾 บันทึกราคา ]</button>
        </form>
      ) : <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm font-semibold">ราคาขายหน้าร้านตามสลิป POS: {menu.retail_price.toLocaleString("th-TH")} บาท</p>}
      {props.showCost && (menu.missing_cost_items_count ?? 0) > 0 ? <p className="text-xs font-medium text-amber-800">⚠️ ต้นทุนสูตรนี้ยังไม่ครบ — รอลงเอกสารซื้อวัตถุดิบอีก {menu.missing_cost_items_count} รายการ</p> : null}
      {props.requested ? <p className="text-sm font-semibold text-sky-800">⏳ ส่งคำขอสูตรแล้ว · รอตรวจอนุมัติ</p> : null}
      <MenuAlbumAndStepsSection key={`media-${menu.id}`} menu={menu} siblingCount={props.siblings.length} isSuperAdmin={props.isSuperAdmin} readOnlyStudy={props.readOnlyStudy} />
      {finished ? <p className="rounded-xl bg-emerald-50 px-3 py-3 text-sm text-emerald-900">📦 สินค้าสำเร็จรูปพร้อมขาย — ตัดสต็อกรายชิ้นอัตโนมัติ</p> : (
        <div className="space-y-2">
          <RecipeBox title="🫖 น้ำเบสเตรียมขาย" rows={buckets.base} catalog={props.catalog} bases={props.bases} brand={props.brand} admin={props.isSuperAdmin} />
          <RecipeBox title="🥛 วัตถุดิบชง & ท็อปปิ้ง" rows={buckets.drink} catalog={props.catalog} bases={props.bases} brand={props.brand} admin={props.isSuperAdmin} />
          <RecipeBox title="🥤 บรรจุภัณฑ์" rows={buckets.pack} catalog={props.catalog} bases={props.bases} brand={props.brand} admin={false} />
        </div>
      )}
      {props.isSuperAdmin && props.bomOpen ? <BomEditor key={menu.id} menuId={menu.id} branchCode={props.branchCode} cupSize={menu.cup_size} temperature={menu.temperature} lines={recipe} catalog={props.catalog.filter((item) => item.brand_scope === menu.brand_code)} bases={props.bases.filter((base) => base.brand_code === props.brand && base.is_active)} pending={props.pending} onSave={(next) => props.start(async () => {
        const saved = await saveMenuBomAction({ menu_id: menu.id, lines: next });
        if (saved.error) toast.error(saved.error);
        else { toast.success("บันทึกสูตรแล้ว"); props.setBomOpen(false); }
      })} /> : null}
      {props.isSuperAdmin ? <MenuAdminTools key={menu.id} menu={menu} categories={props.categories} pending={props.pending} start={props.start} onRemoved={props.onCollapse} /> : null}
      <div className="flex flex-wrap gap-2 pb-2">
        {props.isSuperAdmin ? (
          <>
            <button type="button" className="rounded-md bg-slate-900 px-3 py-3 text-sm text-white" onClick={() => props.setBomOpen(!props.bomOpen)}>[ ✏️ แก้ไขสูตรชง (BOM) ]</button>
            <button type="button" className="rounded-md border px-3 py-3 text-sm" onClick={() => props.onPropose({ mode: "EDIT_BOM", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 🎯 ขอปรับสูตร / ยกเลิกหรือลบเมนู ]</button>
            {menu.brand_code === "LUCKY_CUP" ? <button type="button" className="rounded-md border px-3 py-3 text-sm" disabled={props.pending} onClick={() => props.start(async () => { const copied = await copyMenuToChatornAction(menu.id); props.onCopied(copied.error ?? `คัดลอกเป็น ${copied.data.menu_code}`); })}>คัดลอกไปชาทรตะโหมด</button> : null}
          </>
        ) : !props.isSuperAdmin && props.readOnlyStudy ? (
          <p className="text-xs text-slate-600">📖 โหมดทบทวนสูตรชงนอกเวลางาน (อ่านอย่างเดียว)</p>
        ) : (
          <>
            <button type="button" className="rounded-md bg-emerald-700 px-3 py-3 text-sm text-white" onClick={() => props.onPropose({ mode: "EDIT_BOM", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 📝 ผูกสูตร / ขอปรับสูตร ]</button>
            <button type="button" className="rounded-md border px-3 py-3 text-sm" onClick={() => props.onPropose({ mode: "ADD_SIZE", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ ➕ เพิ่มไซส์ ]</button>
            <button type="button" className="rounded-md border border-red-300 px-3 py-3 text-sm text-red-800" onClick={() => props.onPropose({ mode: "REMOVE_NONEXISTENT", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 🗑️ แจ้งยกเลิก ]</button>
          </>
        )}
        <button type="button" className="rounded-md border px-3 py-3 text-sm" onClick={props.onCollapse}>[ 🔼 พับเก็บ ]</button>
      </div>
    </article>
  );
}

function MenuDrawer(props: {
  menu: FnbMenuRow;
  siblings: FnbMenuRow[];
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  bases: FnbPrepBaseRow[];
  categories: FnbPosCategoryOption[];
  brand: "LUCKY_CUP" | "CHATORN";
  branchCode: string;
  isSuperAdmin: boolean;
  showCost: boolean;
  readOnlyStudy?: boolean;
  requested: boolean;
  bomOpen: boolean;
  setBomOpen: (value: boolean) => void;
  channelPrices: Record<string, { retail: string; lineman: string; grab: string }>;
  setChannelPrices: (value: Record<string, { retail: string; lineman: string; grab: string }> | ((current: Record<string, { retail: string; lineman: string; grab: string }>) => Record<string, { retail: string; lineman: string; grab: string }>)) => void;
  pending: boolean;
  start: (callback: () => Promise<void>) => void;
  onPick: (id: string) => void;
  onPropose: (preset: { mode: "EDIT_BOM" | "REMOVE_NONEXISTENT" | "ADD_SIZE"; sourceMenuId: string; name?: string }) => void;
  onCopied: (message: string) => void;
}) {
  const menu = props.menu;
  const badge = tempBadge(menu);
  const recipe = props.lines.filter((line) => line.menu_id === menu.id);
  const groupType = props.categories.find((item) => item.code === menu.pos_cat_code)?.groupType || "";
  const finished = Boolean(menu.linked_item_id) && recipe.length === 0 && /ขนม|ของสะสม/.test(`${menu.pos_cat_label || ""} ${menu.menu_category} ${groupType}`);
  const buckets = {
    base: recipe.filter((line) => lineBucket(line, props.catalog) === "base"),
    drink: recipe.filter((line) => lineBucket(line, props.catalog) === "drink"),
    pack: recipe.filter((line) => lineBucket(line, props.catalog) === "pack"),
  };
  const draft = props.channelPrices[menu.id] || { retail: String(menu.retail_price || ""), lineman: menu.lineman_price == null ? "" : String(menu.lineman_price), grab: menu.grab_price == null ? "" : String(menu.grab_price) };
  const retail = Number(draft.retail) || 0;
  const lineman = draft.lineman.trim() === "" ? null : Number(draft.lineman);
  const grab = draft.grab.trim() === "" ? null : Number(draft.grab);
  const cost = props.showCost ? menu.theoretical_cost_thb : null;
  function channelNote(price: number | null): string {
    if (cost == null || price == null || !(price > 0)) return "";
    const missing = menu.missing_cost_items_count ?? 0;
    if (missing > 0 && cost <= 0) return "รอลงบิลซื้อ";
    const profit = price - cost;
    const pct = (profit / price) * 100;
    const costText = missing > 0 && cost > 0 ? `ทุนบางส่วน ${cost.toFixed(2)}` : `ทุน ${cost.toFixed(2)}`;
    return `${costText} บาท · กำไร ${profit.toFixed(2)} บาท (${pct.toFixed(0)}%)`;
  }
  function netNote(price: number | null, keep: number): string {
    if (cost == null || price == null || !(price > 0)) return "";
    const missing = menu.missing_cost_items_count ?? 0;
    if (missing > 0 && cost <= 0) return "รอลงบิลซื้อ";
    const net = price * keep;
    const profit = net - cost;
    const pct = net > 0 ? (profit / net) * 100 : 0;
    const costText = missing > 0 && cost > 0 ? `ทุนบางส่วน ${cost.toFixed(2)}` : `ทุน ${cost.toFixed(2)}`;
    return `${costText} บาท · หลังหัก GP รับสุทธิ ${net.toFixed(2)} บาท · กำไร ${profit.toFixed(2)} บาท (${pct.toFixed(0)}%)`;
  }
  return (
    <>
      <SheetHeader>
        <p className="text-xs font-medium text-slate-500">{menu.pos_cat_label || menu.menu_category}</p>
        <SheetTitle className="text-2xl">{menu.menu_name_th}</SheetTitle>
        <SheetDescription className="font-mono">{menu.menu_code}</SheetDescription>
        <span className={`w-fit rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span>
      </SheetHeader>
      <div className="space-y-4 px-6 py-4">
        {props.siblings.length > 1 ? (
          <div className="flex flex-wrap gap-2">
            {props.siblings.map((item) => {
              const itemBadge = tempBadge(item);
              return <button key={item.id} type="button" className={`rounded-full px-3 py-1 text-xs ${item.id === menu.id ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => props.onPick(item.id)}>{itemBadge.label}</button>;
            })}
          </div>
        ) : null}
        {props.showCost && cost != null ? (
          <form className="space-y-3 rounded-xl bg-slate-50 p-3" onSubmit={(event) => {
            event.preventDefault();
            props.start(async () => {
              const saved = await updateMenuChannelPricesAction(menu.id, retail, lineman != null && Number.isFinite(lineman) ? lineman : null, grab != null && Number.isFinite(grab) ? grab : null);
              if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกราคาไม่สำเร็จ"); return; }
              props.setChannelPrices((current) => ({ ...current, [menu.id]: draft }));
              toast.success("บันทึกราคา 3 ช่องทางแล้ว");
            });
          }}>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-slate-600">หน้าร้าน<div className="mt-1 flex items-center gap-1"><input className={priceField} inputMode="decimal" value={draft.retail} onChange={(event) => props.setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, retail: event.target.value } }))} /><span>฿</span></div><p className="mt-1 leading-4">{channelNote(retail)}</p></label>
              <label className="text-xs text-slate-600">LineMan<div className="mt-1 flex items-center gap-1"><input className={priceField} inputMode="decimal" value={draft.lineman} onChange={(event) => props.setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, lineman: event.target.value } }))} /><span>฿</span></div><p className="mt-1 leading-4">{netNote(lineman, 0.75)}</p></label>
              <label className="text-xs text-slate-600">GrabFood<div className="mt-1 flex items-center gap-1"><input className={priceField} inputMode="decimal" value={draft.grab} onChange={(event) => props.setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, grab: event.target.value } }))} /><span>฿</span></div><p className="mt-1 leading-4">{netNote(grab, 1 - 0.321)}</p></label>
            </div>
            <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={props.pending}>[ 💾 บันทึกราคา ]</button>
          </form>
        ) : <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm font-semibold">ราคาขายหน้าร้านตามสลิป POS: {menu.retail_price.toLocaleString("th-TH")} บาท</p>}
        {props.showCost && (menu.missing_cost_items_count ?? 0) > 0 ? <p className="text-xs font-medium text-amber-800">⚠️ ต้นทุนสูตรนี้ยังไม่ครบ — รอลงเอกสารซื้อวัตถุดิบอีก {menu.missing_cost_items_count} รายการ</p> : null}
        {props.requested ? <p className="text-sm font-semibold text-sky-800">⏳ ส่งคำขอสูตรแล้ว · รอตรวจอนุมัติ</p> : null}
        <MenuAlbumAndStepsSection key={`media-${menu.id}`} menu={menu} siblingCount={props.siblings.length} isSuperAdmin={props.isSuperAdmin} readOnlyStudy={props.readOnlyStudy} />
        {finished ? <p className="rounded-xl bg-emerald-50 px-3 py-3 text-sm text-emerald-900">📦 รายการสินค้าสำเร็จรูปพร้อมขาย — ระบบตัดสต็อกอัตโนมัติตามจำนวนชิ้นที่ขายจากคลังตู้โชว์หน้าร้าน</p> : (
          <div className="space-y-3">
            <RecipeBox title="🫖 น้ำเบสเตรียมขาย (Prep Base)" rows={buckets.base} catalog={props.catalog} bases={props.bases} brand={props.brand} admin={props.isSuperAdmin} />
            <RecipeBox title="🥛 วัตถุดิบชง · นม · ไซรัป · น้ำเปล่า & ไอศกรีม" rows={buckets.drink} catalog={props.catalog} bases={props.bases} brand={props.brand} admin={props.isSuperAdmin} />
            <RecipeBox title="🥤 บรรจุภัณฑ์ (แก้ว · ฝา · หลอด · ถุง)" rows={buckets.pack} catalog={props.catalog} bases={props.bases} brand={props.brand} admin={false} />
          </div>
        )}
        {props.isSuperAdmin && props.bomOpen ? <BomEditor key={menu.id} menuId={menu.id} branchCode={props.branchCode} cupSize={menu.cup_size} temperature={menu.temperature} lines={recipe} catalog={props.catalog.filter((item) => item.brand_scope === menu.brand_code)} bases={props.bases.filter((base) => base.brand_code === props.brand && base.is_active)} pending={props.pending} onSave={(next) => props.start(async () => {
          const saved = await saveMenuBomAction({ menu_id: menu.id, lines: next });
          if (saved.error) toast.error(saved.error);
          else { toast.success("บันทึกสูตรแล้ว"); props.setBomOpen(false); }
        })} /> : null}
        {props.isSuperAdmin ? <MenuAdminTools key={menu.id} menu={menu} categories={props.categories} pending={props.pending} start={props.start} onRemoved={() => props.onPick("")} /> : null}
      </div>
      <div className="mt-auto flex flex-wrap gap-2 border-t px-6 py-4">
        {props.isSuperAdmin ? (
          <>
            <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => props.setBomOpen(!props.bomOpen)}>[ ✏️ แก้ไขสูตรชง (BOM) ]</button>
            <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => props.onPropose({ mode: "EDIT_BOM", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 🎯 ขอปรับสูตร / ยกเลิกหรือลบเมนู ]</button>
            {menu.brand_code === "LUCKY_CUP" ? <button type="button" className="rounded-md border px-3 py-2 text-sm" disabled={props.pending} onClick={() => props.start(async () => { const copied = await copyMenuToChatornAction(menu.id); props.onCopied(copied.error ?? `คัดลอกเป็น ${copied.data.menu_code}`); })}>คัดลอกไปชาทรตะโหมด</button> : null}
          </>
        ) : !props.isSuperAdmin && props.readOnlyStudy ? (
          <p className="text-xs text-slate-600">📖 โหมดทบทวนสูตรชงนอกเวลางาน (อ่านอย่างเดียว)</p>
        ) : (
          <>
            <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => props.onPropose({ mode: "EDIT_BOM", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 📝 กดผูกสูตร / ขอปรับสูตรส่งอนุมัติ ]</button>
            <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => props.onPropose({ mode: "ADD_SIZE", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ ➕ ขอเพิ่มไซส์แก้ว ]</button>
            <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800" onClick={() => props.onPropose({ mode: "REMOVE_NONEXISTENT", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 🗑️ แจ้งไม่มีเมนูนี้จริง / เลิกขาย ]</button>
          </>
        )}
      </div>
    </>
  );
}

function RecipeBox(props: { title: string; rows: FnbMenuBomLineRow[]; catalog: FnbBomCatalogItem[]; bases: FnbPrepBaseRow[]; brand: string; admin?: boolean }) {
  return (
    <section className="rounded-xl border p-3">
      <p className="mb-2 font-semibold">{props.title}</p>
      {props.rows.length === 0 ? <p className="text-sm text-slate-400">—</p> : props.rows.map((line) => (
        <p key={line.id} className="flex items-center justify-between gap-3 py-1 text-sm">
          <span>{partTitle(line, props.catalog, props.bases, props.brand)}{props.admin && line.component_type === "UTILITY" ? <span className="ml-2 text-xs text-slate-400">ไม่ตัดสต็อก</span> : null}</span>
          <span className="font-semibold tabular-nums">{line.usage_qty} {line.component_type === "UTILITY" ? "ml" : shownBomUnit(line, props.catalog)}</span>
        </p>
      ))}
    </section>
  );
}


function BomEditor(props: {
  menuId: string;
  branchCode: string;
  cupSize: string;
  temperature: string;
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  bases: FnbPrepBaseRow[];
  pending: boolean;
  onSave: (lines: { component_type: string; item_id: string; prep_base_code: string; usage_qty: number; usage_uom: string; line_tolerance_pct: number; is_packaging: boolean }[]) => void;
}) {
  const [rows, setRows] = useState(props.lines.map((line) => ({
    component_type: line.component_type || "RAW_ITEM",
    item_id: line.item_id ?? "",
    prep_base_code: line.prep_base_code ?? "",
    usage_qty: String(line.usage_qty),
    usage_uom: line.usage_uom || "g",
    line_tolerance_pct: String(line.line_tolerance_pct || 5),
    is_packaging: line.is_packaging,
    utility_code: line.utility_code || "",
  })));
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const drink = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "drink" && (!needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)));
  const ice = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "ice" && (!needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)));
  const leaf = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "leaf" && (!needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)));
  const packs = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "pack");
  function kindOf(row: (typeof rows)[number]): "base" | "drink" | "pack" {
    if (row.component_type === "UTILITY") return "drink";
    if (row.component_type === "PREP_BASE") return "base";
    const item = props.catalog.find((entry) => entry.id === row.item_id);
    if (row.is_packaging || bomItemBucket(item?.item_category || "", item?.short_code || "") === "pack") return "pack";
    return "drink";
  }
  function patch(index: number, next: Partial<(typeof rows)[number]>) {
    setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...next } : item));
  }
  const blank = { component_type: "RAW_ITEM", item_id: "", prep_base_code: "", usage_qty: "", usage_uom: "g", line_tolerance_pct: "5", is_packaging: false, utility_code: "" };
  function addUtility(code: "WATER" | "HOT_WATER") {
    setRows((current) => [...current, { ...blank, component_type: "UTILITY", utility_code: code, usage_uom: "ml", is_packaging: false }]);
  }
  return (
    <div className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3">
      <section className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
        <div className="flex items-center justify-between"><p className="font-semibold">🫖 น้ำเบสเตรียมขาย (Prep Base)</p><button type="button" className="rounded-md border bg-white px-2 py-1 text-sm" onClick={() => setRows((current) => [...current, { ...blank, component_type: "PREP_BASE", usage_uom: "ml" }])}>+ เพิ่มน้ำเบส</button></div>
        {rows.map((row, index) => kindOf(row) === "base" ? (
          <div key={`${props.menuId}-base-${index}`} className="grid grid-cols-[1fr_6rem_2.5rem] gap-2">
            <select className={field} value={row.prep_base_code} onChange={(event) => patch(index, { prep_base_code: event.target.value, usage_uom: "ml" })}><option value="">เลือกเบส</option>{props.bases.map((base) => <option key={base.base_code} value={base.base_code}>{base.base_code} {base.base_name_th}</option>)}</select>
            <input className={field} type="number" step="0.01" value={row.usage_qty} onChange={(event) => patch(index, { usage_qty: event.target.value, usage_uom: "ml" })} />
            <button type="button" className="rounded-md border text-red-700" onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))}>[×]</button>
          </div>
        ) : null)}
      </section>
      <section className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3">
        <p className="font-semibold">🥛 วัตถุดิบชง · นม · ไซรัป · น้ำเปล่า & ไอศกรีม</p>
        <input className={field} value={query} placeholder="🔍 พิมพ์รหัสย่อหรือชื่อวัตถุดิบ..." onChange={(event) => setQuery(event.target.value)} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-md border bg-white px-2 py-1 text-sm" onClick={() => setRows((current) => [...current, blank])}>+ เพิ่มวัตถุดิบชง</button>
          <button type="button" className="rounded-md border bg-white px-2 py-1 text-sm" onClick={() => addUtility("WATER")}>[ 💧 + น้ำเปล่า (ml) ]</button>
          <button type="button" className="rounded-md border bg-white px-2 py-1 text-sm" onClick={() => addUtility("HOT_WATER")}>[ ♨️ + น้ำร้อน (ml) ]</button>
        </div>
        {rows.map((row, index) => kindOf(row) === "drink" ? (
          <div key={`${props.menuId}-drink-${index}`} className="grid grid-cols-[1fr_6rem_5rem_2.5rem] gap-2">
            <select className={field} value={row.component_type === "UTILITY" ? `utility:${row.utility_code || "WATER"}` : row.item_id} onChange={(event) => {
              if (event.target.value.startsWith("utility:")) {
                const code = event.target.value.slice(8);
                patch(index, { component_type: "UTILITY", utility_code: code, item_id: "", prep_base_code: "", usage_uom: "ml", is_packaging: false });
                return;
              }
              const item = props.catalog.find((entry) => entry.id === event.target.value);
              const unit = item?.recipe_uom === "g" || item?.recipe_uom === "ml" ? item.recipe_uom : "pcs";
              patch(index, { item_id: event.target.value, utility_code: "", usage_uom: unit, is_packaging: false, component_type: "RAW_ITEM" });
            }}>
              <option value="">เลือกวัตถุดิบชง</option>
              <optgroup label="💧 น้ำเปล่า / น้ำร้อน (ไม่คิดต้นทุน · ไม่ตัดสต็อก)">
                <option value="utility:WATER">💧 WATER · น้ำเปล่า (กรอง)</option>
                <option value="utility:HOT_WATER">♨️ HOT_WATER · น้ำร้อน</option>
              </optgroup>
              <optgroup label="🥛 วัตถุดิบชง · นม · ไซรัป · ผลไม้ (A–Z)">{drink.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}{item.recipe_uom && item.recipe_uom !== "g" && item.recipe_uom !== "ml" ? ` · 1 ${item.recipe_uom}` : ""}</option>)}</optgroup>
              <optgroup label="🍦 เนื้อไอศกรีม & โคน (A–Z)">{ice.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}{item.recipe_uom && item.recipe_uom !== "g" && item.recipe_uom !== "ml" ? ` · 1 ${item.recipe_uom}` : ""}</option>)}</optgroup>
              <optgroup label="🍃 ใบชาแห้ง (เฉพาะกรณีชงตรงไม่ผ่านเบส)">{leaf.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}{item.recipe_uom && item.recipe_uom !== "g" && item.recipe_uom !== "ml" ? ` · 1 ${item.recipe_uom}` : ""}</option>)}</optgroup>
            </select>
            <input className={field} type="number" step="0.01" value={row.usage_qty} onChange={(event) => patch(index, row.component_type === "UTILITY" ? { usage_qty: event.target.value, usage_uom: "ml" } : { usage_qty: event.target.value })} />
            {row.component_type === "UTILITY" ? <span className="flex h-10 items-center text-sm">ml</span> : <select className={field} value={row.usage_uom} onChange={(event) => patch(index, { usage_uom: event.target.value })}>{["ml", "g", "pcs"].map((unit) => <option key={unit}>{unit}</option>)}</select>}
            <button type="button" className="rounded-md border text-red-700" onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))}>[×]</button>
          </div>
        ) : null)}
      </section>
      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">🥤 บรรจุภัณฑ์ (แก้ว · ฝา · หลอด · ช้อน · ถุง)</p><div className="flex flex-wrap gap-2"><button type="button" className="rounded-md border bg-emerald-50 px-2 py-1 text-sm" onClick={() => {
          void packagingPresetAction(props.branchCode, props.cupSize, props.temperature).then((preset) => {
            if (preset.error) { toast.error(preset.error); return; }
            setRows((current) => [...current.filter((row) => kindOf(row) !== "pack"), ...preset.data.map((line) => ({ component_type: "RAW_ITEM", item_id: line.itemId || "", prep_base_code: "", usage_qty: String(line.usageQty || 1), usage_uom: "pcs", line_tolerance_pct: "5", is_packaging: true, utility_code: "" }))]);
          });
        }}>🥤 เติมชุดแก้ว+ฝา+หลอดอัตโนมัติ</button><button type="button" className="rounded-md border px-2 py-1 text-sm" onClick={() => setRows((current) => [...current, { ...blank, usage_uom: "pcs", is_packaging: true }])}>+ เพิ่มบรรจุภัณฑ์</button></div></div>
        {rows.map((row, index) => kindOf(row) === "pack" ? (
          <div key={`${props.menuId}-pack-${index}`} className="grid grid-cols-[1fr_6rem_2.5rem] gap-2">
            <select className={field} value={row.item_id} onChange={(event) => patch(index, { item_id: event.target.value, usage_uom: "pcs", is_packaging: true, component_type: "RAW_ITEM" })}>
              <option value="">เลือกบรรจุภัณฑ์</option>
              {packs.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}{item.recipe_uom && item.recipe_uom !== "pcs" ? ` · 1 ${item.recipe_uom}` : ""}</option>)}
            </select>
            <input className={field} type="number" step="0.01" value={row.usage_qty} onChange={(event) => patch(index, { usage_qty: event.target.value, usage_uom: "pcs", is_packaging: true })} />
            <button type="button" className="rounded-md border text-red-700" onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))}>[×]</button>
          </div>
        ) : null)}
      </section>
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={props.pending} onClick={() => props.onSave(rows.map((row) => ({ ...row, usage_qty: Number(row.usage_qty) || 0, line_tolerance_pct: Number(row.line_tolerance_pct) || 0 })))}>บันทึกสูตรนี้</button>
    </div>
  );
}

function ForecastPanel({ branches, canViewCost }: { branches: FnbBranchOption[]; canViewCost: boolean }) {
  const today = useMemo(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()), []);
  const [branch, setBranch] = useState(branches[0]?.branch_code ?? "");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [days, setDays] = useState(7);
  const [rows, setRows] = useState<FnbBomVarianceRow[]>([]);
  const [pending, start] = useTransition();
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <div className="grid gap-2 md:grid-cols-5">
        <select className={field} value={branch} onChange={(event) => setBranch(event.target.value)}>{branches.map((item) => <option key={item.branch_code} value={item.branch_code}>{item.branch_code}</option>)}</select>
        <input className={field} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        <input className={field} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        <select className={field} value={days} onChange={(event) => setDays(Number(event.target.value))}>{[3, 7, 14].map((value) => <option key={value} value={value}>คาดการณ์ {value} วัน</option>)}</select>
        <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={pending} onClick={() => start(async () => {
          const loaded = await getBomUsageForecastAction({ branch_code: branch, from_date: from, to_date: to, forecast_days: days });
          if (loaded.error) toast.error(loaded.error);
          setRows(loaded.data.items);
        })}>คำนวณ</button>
      </div>
      <button type="button" className="rounded-md border px-3 py-1 text-sm" onClick={() => {
        const sheet = XLSX.utils.json_to_sheet(rows.map((row) => ({
          รหัส: row.short_code,
          ชื่อ: row.name_th,
          หน่วย: row.count_uom,
          ตามสูตร: row.theoretical_recipe_qty,
          ใช้จริง: row.actual_used_recipe_qty,
          "ส่วนต่าง%": row.variance_pct,
          เกินกรอบ: row.is_over_tolerance ? "ใช่" : "",
          คงเหลือ: row.on_hand_count_qty,
          "ควรสั่ง": row.recommended_order_count_qty,
          ...(canViewCost ? { ทุนตามสูตร: row.theoretical_cost_thb, ทุนใช้จริง: row.actual_cost_thb } : {}),
        })));
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, "Forecast");
        XLSX.writeFile(book, `fnb-bom-forecast-${branch}.xlsx`);
      }}>ดาวน์โหลด .xlsx</button>
      <div className="overflow-auto">
        <table className="min-w-full text-sm">
          <thead><tr className="text-left"><th className="p-2">รหัส</th><th>ชื่อ</th><th>ตามสูตร</th><th>ใช้จริง</th><th>ส่วนต่าง</th><th>คงเหลือ</th><th>ควรสั่ง</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.item_id} className={row.is_over_tolerance ? "bg-red-50" : ""}>
                <td className="p-2">{row.short_code}</td>
                <td>{row.name_th}</td>
                <td>{row.theoretical_recipe_qty}</td>
                <td>{row.actual_used_recipe_qty}</td>
                <td>{row.variance_pct}% {row.is_over_tolerance ? `เกิน ±${row.tolerance_pct}%` : ""}</td>
                <td>{row.on_hand_count_qty} {row.count_uom}</td>
                <td>{row.recommended_order_count_qty} {row.count_uom}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
