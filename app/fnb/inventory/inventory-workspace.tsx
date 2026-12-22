"use client";

import { useEffect, useRef, useMemo, useState, useTransition, type FormEvent } from "react";
import { UomReviewBanner } from "@/components/fnb/uom-review-banner";
import Link from "next/link";
import { Package, RotateCcw, Search, X } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { ZoneCountDesk } from "@/components/fnb/zone-count-desk";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { ItemSlideShowPreview } from "@/components/fnb/item-slide-show";
import { emptyExpiryLot, MfdExpiryLotEditor, resolvedExpiry, type ExpiryLotDraft } from "@/components/fnb/mfd-expiry-lot-editor";
import { FnbStockCardSheet } from "@/components/fnb/fnb-stock-card-sheet";
import { getExecutiveInventoryOverviewAction, listZoneCountBoardAction, saveItemCartonPackAction, saveSingleInventoryItemCountAction, submitManagerZoneAuditAction } from "@/lib/actions/fnb-inventory";
import { getBranchLineBindingContextAction, previewStockAndExpiryLineAlertAction, saveBranchLineGroupAction, saveStoreOpsPolicyAction, sendStockAndExpiryLineAlertNowAction, testLineGroupAction } from "@/lib/actions/fnb-shortage";
import { PinnedLoanBanner } from "@/components/fnb/pinned-loan-banner";
import { BranchLoanDesk } from "@/components/fnb/branch-loan-desk";
import { WarehouseToBackroomButton } from "@/components/fnb/warehouse-to-backroom-modal";
import { listBranchZonesAction } from "@/lib/actions/fnb-store-day";
import { branchForBrand } from "@/lib/fnb/brand-branch";
import { expiryAlertBadgeMeta, hidesOpenPackWeight, openPackNetQty } from "@/lib/utils/fnb-expiry";
import { formatFnbDateYYMMDD } from "@/lib/fnb/date-format";
import { cartonParts, wholeCount, zoneDiscreteStockText, zoneStockText } from "@/lib/utils/fnb-stock-pack";
import { formatFnbDateTH, formatFnbQty, formatShortDateTH, formatTimeHHMM } from "@/lib/utils/fnb-format";
import { FNB_OVERVIEW_CATEGORIES, inventorySections } from "@/lib/utils/fnb-inventory-groups";
import { locationShortLabel } from "@/lib/utils/fnb-location-label";
import { FNB_BRAND_THEME, type FnbBranchOption, type FnbBrandCode, type FnbExecutiveInventory, type FnbExecutiveInventoryItem, type FnbStockBalanceRow, type FnbStorageZone } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";

type CountItem = {
  id: string;
  short_code: string;
  name_th: string;
  item_category: string;
  count_uom: string;
  allow_decimal_count_qty: boolean;
  recipe_per_count_uom: number;
  recipe_uom?: string;
  is_catch_weight_produce?: boolean;
  piece_uom_label?: string;
  avg_gross_grams_per_piece?: number;
  default_date_stamp_mode?: string;
  shelf_life_value?: number;
  shelf_life_unit?: string;
  tare_weight_g?: number;
  specific_gravity?: number;
  image_urls?: string[];
  image_captions?: string[];
  display_sub_group?: string;
  external_code?: string;
  spec_text?: string;
  shelf_life_text?: string;
  has_carton_uom?: boolean;
  packs_per_carton?: number;
  carton_uom_label?: string;
  default_purchase_uom?: string;
  recipe_per_purchase_uom?: number;
};

function loanPack(item: { has_carton_uom?: boolean; packs_per_carton?: number; carton_uom_label?: string; default_purchase_uom?: string; recipe_per_count_uom?: number; recipe_per_purchase_uom?: number }) {
  const stored = item.has_carton_uom && (item.packs_per_carton || 0) >= 2 ? item.packs_per_carton || 0 : 0;
  const per = item.recipe_per_count_uom || 0;
  const purchase = item.recipe_per_purchase_uom || 0;
  const ratio = per > 0 && purchase > per ? Math.round((purchase / per) * 100) / 100 : 0;
  return { packsPerCarton: stored >= 2 ? stored : ratio >= 2 ? ratio : 0, cartonLabel: item.carton_uom_label || item.default_purchase_uom || "ลัง" };
}

const categoryOpen = Object.fromEntries(FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, true]));

export function InventoryWorkspace({
  brand,
  branches,
  peerBranches,
  balances,
  items,
  blindCount = false,
  showCost = false,
  canAudit = false,
  isSuperAdmin = false,
  initialBranch = "",
  actorName = "",
}: {
  brand: FnbBrandCode;
  branches: FnbBranchOption[];
  peerBranches?: FnbBranchOption[];
  balances: FnbStockBalanceRow[];
  items: CountItem[];
  blindCount?: boolean;
  showCost?: boolean;
  canAudit?: boolean;
  isSuperAdmin?: boolean;
  initialBranch?: string;
  actorName?: string;
}) {
  const [tab, setTab] = useState<"work" | "transfer">("work");
  const [lens, setLens] = useState<"executive" | "count">("executive");
  const [overview, setOverview] = useState<FnbExecutiveInventory | null>(null);
  const [ledgerFrom, setLedgerFrom] = useState("");
  const [ledgerTo, setLedgerTo] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [view, setView] = useState<"table" | "focus">("table");
  const [pin, setPin] = useState("");
  const [focusIndex, setFocusIndex] = useState(0);
  const [branch, setBranch] = useState(() => branchForBrand(branches, brand, initialBranch || branches[0]?.branch_code || ""));
  const seenBranch = useRef(initialBranch);
  useEffect(() => {
    if (initialBranch === seenBranch.current) return;
    seenBranch.current = initialBranch;
    const next = branchForBrand(branches, brand, initialBranch);
    if (next) setBranch(next);
  }, [brand, branches, initialBranch]);
  useEffect(() => {
    const next = branchForBrand(branches, brand, branch);
    if (next !== branch) setBranch(next);
  }, [brand, branches, branch]);
  const [zones, setZones] = useState<FnbStorageZone[]>([]);
  const [location, setLocation] = useState("");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(categoryOpen);
  const [packs, setPacks] = useState<Record<string, string>>({});
  const [cartons, setCartons] = useState<Record<string, string>>({});
  const [packLink, setPackLink] = useState<Record<string, string>>({});
  const [zoneRows, setZoneRows] = useState<Awaited<ReturnType<typeof listZoneCountBoardAction>>["data"]>([]);
  const [auditTick, setAuditTick] = useState(0);
  const [carton, setCarton] = useState<Record<string, boolean>>({});
  const [openGrams, setOpenGrams] = useState<Record<string, string>>({});
  const [lots, setLots] = useState<Record<string, ExpiryLotDraft[]>>({});
  const [savedRow, setSavedRow] = useState<Record<string, string>>({});
  const [cardItem, setCardItem] = useState("");
  const [cardInitialZone, setCardInitialZone] = useState("ALL");
  const [message, setMessage] = useState("");
  const [stockAlertOpen, setStockAlertOpen] = useState(false);
  const [stockAlertTab, setStockAlertTab] = useState<"branch" | "mgmt">("branch");
  const [stockAlertPreview, setStockAlertPreview] = useState<{ branchText: string; mgmtText: string; branchSections: { title: string; items: { name: string; color: string; lines: string[] }[] }[]; mgmtSections: { title: string; items: { name: string; color: string; lines: string[] }[] }[]; lowCount: number; expiryCount: number; branchBound: boolean; mgmtBound: boolean } | null>(null);
  const [stockAlertRaw, setStockAlertRaw] = useState(false);
  const [lineBindOpen, setLineBindOpen] = useState(false);
  const [lineBind, setLineBind] = useState<{ crosscheck: boolean; groups: { id: string; name: string; suggestedChannelCode: string }[]; channels: { channelCode: string; channelName: string; oaBasicId: string }[]; mgmtGroupId: string; mgmtChannelCode: string; branchGroupId: string; branchChannelCode: string } | null>(null);
  const [pending, start] = useTransition();
  const tone = brand === "CHATORN" ? "fnb-chatorn" : "fnb-lucky";
  const sameBrand = branches.filter((item) => item.brand_code === brand);
  const onHand = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of balances) {
      if (row.branch_code === branch) map.set(row.item_id, row.on_hand_recipe);
    }
    return map;
  }, [balances, branch]);
  const pieceOnHand = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of balances) {
      if (row.branch_code === branch) map.set(row.item_id, row.piece_on_hand);
    }
    return map;
  }, [balances, branch]);
  useEffect(() => {
    void listBranchZonesAction(branch).then((loaded) => {
      setZones(loaded.data);
      setLocation(loaded.data[0]?.locationCode ?? "");
    });
  }, [branch]);
  useEffect(() => {
    if (lens !== "executive" || !branch) return;
    let active = true;
    void getExecutiveInventoryOverviewAction(branch).then((loaded) => {
      if (!active) return;
      if (loaded.error) toast.error(loaded.error);
      setOverview(loaded.data);
    });
    return () => { active = false; };
  }, [branch, lens, auditTick]);
  const workDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  useEffect(() => {
    if (!branch) return;
    void listZoneCountBoardAction(branch, workDate).then((loaded) => setZoneRows(loaded.data));
  }, [branch, workDate, savedRow, auditTick]);
  const pinned = useMemo(() => {
    const query = pin.trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) => `${item.short_code} ${item.name_th}`.toLowerCase().includes(query));
  }, [items, pin]);
  const focusItem = pinned[Math.min(focusIndex, Math.max(pinned.length - 1, 0))];
  function lotsFor(item: CountItem): ExpiryLotDraft[] {
    return lots[item.id] ?? [emptyExpiryLot({ mode: item.default_date_stamp_mode, shelfLifeValue: item.shelf_life_value, shelfLifeUnit: item.shelf_life_unit })];
  }
  function saveOne(item: CountItem, andNext = false) {
    start(async () => {
      const fruit = item.is_catch_weight_produce === true;
      const per = item.has_carton_uom && (item.packs_per_carton || 0) > 1 ? item.packs_per_carton || 0 : 0;
      const cartonQty = Number(cartons[item.id]) || 0;
      const looseQty = fruit || !item.allow_decimal_count_qty ? Math.trunc(Number(packs[item.id]) || 0) : Number(packs[item.id]) || 0;
      const sealed = per > 1 ? cartonQty * per + looseQty : looseQty;
      const zone = zones.find((row) => row.locationCode === location);
      const saved = await saveSingleInventoryItemCountAction({
        branch_code: branch,
        location_code: location,
        count_date: workDate,
        item_id: item.id,
        sealed_pack_qty: sealed,
        carton_qty: cartonQty,
        loose_pack_qty: looseQty,
        packs_per_carton: per,
        open_pack_gross_weight_g: zone?.allowOpenPackWeight ? Number(openGrams[item.id]) || 0 : 0,
        expiry_lots: lotsFor(item).map((lot) => ({
          entry_mode: lot.entry_mode,
          mfg_date: lot.mfg_date,
          shelf_life_value: Number(lot.shelf_life_value) || 0,
          shelf_life_unit: lot.shelf_life_unit,
          expiry_date: resolvedExpiry(lot) || "",
          qty: Number(lot.qty) || 0,
          carton_qty: Number(lot.carton_qty) || 0,
          loose_qty: Number(lot.loose_qty) || 0,
        })),
      });
      if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกรายการนี้ไม่สำเร็จ"); return; }
      const clock = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(new Date(saved.data.saved_at || Date.now()));
      setSavedRow((current) => ({ ...current, [item.id]: `✅ บันทึกแล้ว · ${saved.data.saved_by || actorName} ${clock} น.` }));
      toast.success(`บันทึก ${item.short_code} แล้ว`);
      if (andNext) setFocusIndex((value) => Math.min(value + 1, Math.max(pinned.length - 1, 0)));
    });
  }
  const mode = tab === "transfer" ? "transfer" : lens;
  return (
    <div className={`flex flex-col gap-6 ${tone}`}>
      <UomReviewBanner brand={brand} admin={canAudit} />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight text-slate-900">📦 บัตรสต็อก (Inventory Overview)</h1>
          <p className="text-sm text-slate-500">หมวดหมู่ → กลุ่มย่อย → รายการวัตถุดิบ · กดดูความเคลื่อนไหวเพื่อเปิด Ledger แบบ Slide-over</p>
        </div>
        <div className="flex flex-col items-start gap-2 lg:items-end">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${mode === "executive" ? "bg-slate-900 text-white" : "border border-slate-200 bg-white text-slate-700"}`} onClick={() => { setTab("work"); setLens("executive"); }}>[ 👔 ภาพรวมสต็อก (Overview) ]</button>
            <button type="button" className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${mode === "count" ? "bg-[var(--fnb-brand)] text-white" : "border border-slate-200 bg-white text-slate-700"}`} onClick={() => { setTab("work"); setLens("count"); }}>[ ✍️ คีย์ตรวจนับหน้างาน ]</button>
            <button type="button" className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${mode === "transfer" ? "bg-[var(--fnb-brand)] text-white" : "border border-slate-200 bg-white text-slate-700"}`} onClick={() => setTab("transfer")}>[ 🤝 ยืม–คืน & โอนระหว่างสาขา ]</button>
            {canAudit || isSuperAdmin ? <button type="button" className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700" onClick={() => {
              setStockAlertOpen(true);
              setStockAlertTab("branch");
              setStockAlertRaw(false);
              setStockAlertPreview(null);
              void previewStockAndExpiryLineAlertAction({ brandCode: brand, branchCode: branch }).then((loaded) => {
                if (loaded.error) toast.error(loaded.error);
                const branchBound = loaded.data.branchBound[branch] === true;
                setStockAlertPreview({
                  branchText: loaded.data.branchMessages[branch] || "ยังไม่มีข้อความของสาขานี้",
                  mgmtText: loaded.data.mgmtMessage || "ยังไม่มีข้อความกลุ่มผู้บริหาร",
                  branchSections: loaded.data.branchSections[branch] ?? [],
                  mgmtSections: loaded.data.mgmtSections,
                  lowCount: loaded.data.lowCount,
                  expiryCount: loaded.data.expiryCount,
                  branchBound,
                  mgmtBound: loaded.data.mgmtBound,
                });
                setLineBindOpen(!branchBound || !loaded.data.mgmtBound);
              }).catch((error) => toast.error(error instanceof Error ? error.message : "สร้างตัวอย่างข้อความไม่สำเร็จ"));
              void getBranchLineBindingContextAction(brand, branch).then((loaded) => {
                if (loaded.error) toast.error(loaded.error);
                setLineBind({
                  crosscheck: loaded.data.crosscheck,
                  groups: loaded.data.groups,
                  channels: loaded.data.channels,
                  mgmtGroupId: loaded.data.mgmtGroupId,
                  mgmtChannelCode: loaded.data.mgmtChannelCode || (brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP"),
                  branchGroupId: loaded.data.branchGroupId,
                  branchChannelCode: loaded.data.branchChannelCode || (brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP"),
                });
              });
            }}>[ 📲 แจ้งเตือนใกล้หมด & หมดอายุ (LINE) ]</button> : null}
          </div>
          {isSuperAdmin ? <Link href={`/fnb/sop-settings?brand=${brand}&branch=${branch}`} className="text-xs text-[var(--fnb-brand)]">ตั้งชื่อย่อจุดจัดเก็บ</Link> : null}
        </div>
      </div>
      <PinnedLoanBanner brand={brand} branchCode={branch} actorSource="desktop" isManagerOrAdmin={canAudit} />
      <WarehouseToBackroomButton branch={branch} brand={brand} actorSource="desktop" items={items.map((item) => item.is_catch_weight_produce === true ? { id: item.id, code: item.short_code, name: item.name_th, uom: item.piece_uom_label || "ลูก", packsPerCarton: 0 } : { id: item.id, code: item.short_code, name: item.name_th, uom: item.count_uom, ...loanPack(item) })} onMoved={() => setAuditTick((value) => value + 1)} />
      {message ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p> : null}
      {stockAlertOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/40 p-3 sm:items-center">
          <div className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-4 shadow-xl">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <p className="text-lg font-bold">แจ้งเตือนสต็อกใกล้หมด & หมดอายุ</p>
                <p className="text-xs text-slate-500">สาขา {branch} · ใกล้หมด {stockAlertPreview?.lowCount ?? 0} รายการ · ใกล้หมดอายุ {stockAlertPreview?.expiryCount ?? 0} รายการ</p>
                <p className="text-xs text-slate-500">{stockAlertPreview ? `${stockAlertPreview.branchBound ? "ผูกกลุ่มสาขาแล้ว" : "ยังไม่ผูกกลุ่มสาขา"} · ${stockAlertPreview.mgmtBound ? "ผูกกลุ่มผู้บริหารแล้ว" : "ยังไม่ผูกกลุ่มผู้บริหาร"}` : "กำลังสร้างตัวอย่างข้อความ..."}</p>
              </div>
              <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => setStockAlertOpen(false)}>ปิด</button>
            </div>
            <button type="button" className="mb-3 rounded-full border px-3 py-1 text-xs font-semibold" onClick={() => setLineBindOpen((value) => !value)}>[ ⚙️ ตั้งค่าผูกกลุ่ม LINE สาขา & ผู้บริหาร ]</button>
            {lineBindOpen && lineBind ? (
              <div className="mb-3 space-y-2 rounded-xl border bg-slate-50 p-3 text-xs">
                <label className="block">กลุ่ม LINE สาขา {branch}
                  <select className="mt-1 h-9 w-full rounded-md border px-2" value={lineBind.branchGroupId} onChange={(event) => {
                    const groupId = event.target.value;
                    const suggested = lineBind.groups.find((group) => group.id === groupId)?.suggestedChannelCode;
                    setLineBind({ ...lineBind, branchGroupId: groupId, branchChannelCode: suggested || lineBind.branchChannelCode });
                  }}>
                    <option value="">ยังไม่ผูก</option>
                    {lineBind.groups.map((group) => <option key={`ib-${group.id}`} value={group.id}>{group.name}</option>)}
                  </select>
                </label>
                <label className="block">LINE OA ของกลุ่มสาขา
                  <select className="mt-1 h-9 w-full rounded-md border px-2" value={lineBind.branchChannelCode} onChange={(event) => setLineBind({ ...lineBind, branchChannelCode: event.target.value })}>
                    {lineBind.channels.map((channel) => <option key={`ibc-${channel.channelCode}`} value={channel.channelCode}>{channel.channelCode}{channel.oaBasicId ? ` ${channel.oaBasicId}` : ""} · {channel.channelName}</option>)}
                  </select>
                </label>
                <label className="block">กลุ่ม LINE ผู้บริหาร
                  <select className="mt-1 h-9 w-full rounded-md border px-2" value={lineBind.mgmtGroupId} onChange={(event) => {
                    const groupId = event.target.value;
                    const suggested = lineBind.groups.find((group) => group.id === groupId)?.suggestedChannelCode;
                    setLineBind({ ...lineBind, mgmtGroupId: groupId, mgmtChannelCode: suggested || lineBind.mgmtChannelCode });
                  }}>
                    <option value="">ยังไม่ผูก</option>
                    {lineBind.groups.map((group) => <option key={`im-${group.id}`} value={group.id}>{group.name}</option>)}
                  </select>
                </label>
                <label className="block">LINE OA ของกลุ่มผู้บริหาร
                  <select className="mt-1 h-9 w-full rounded-md border px-2" value={lineBind.mgmtChannelCode} onChange={(event) => setLineBind({ ...lineBind, mgmtChannelCode: event.target.value })}>
                    {lineBind.channels.map((channel) => <option key={`imc-${channel.channelCode}`} value={channel.channelCode}>{channel.channelCode}{channel.oaBasicId ? ` ${channel.oaBasicId}` : ""} · {channel.channelName}</option>)}
                  </select>
                </label>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="rounded-md bg-slate-900 px-3 py-1.5 font-semibold text-white" onClick={() => start(async () => {
                    const branchGroup = lineBind.groups.find((group) => group.id === lineBind.branchGroupId);
                    const mgmtGroup = lineBind.groups.find((group) => group.id === lineBind.mgmtGroupId);
                    const branchSaved = await saveBranchLineGroupAction({ branchCode: branch, groupId: lineBind.branchGroupId, groupLabel: branchGroup?.name || "", channelCode: lineBind.branchChannelCode });
                    const mgmtSaved = await saveStoreOpsPolicyAction({ brandCode: brand, enableStockCrosscheck: lineBind.crosscheck, mgmtGroupId: lineBind.mgmtGroupId, mgmtGroupLabel: mgmtGroup?.name || "", mgmtChannelCode: lineBind.mgmtChannelCode });
                    if (branchSaved.error || mgmtSaved.error) toast.error(branchSaved.error || mgmtSaved.error || "บันทึกกลุ่ม LINE ไม่สำเร็จ");
                    else {
                      toast.success("บันทึกการผูกกลุ่ม LINE แล้ว");
                      setStockAlertPreview((current) => current ? { ...current, branchBound: Boolean(lineBind.branchGroupId), mgmtBound: Boolean(lineBind.mgmtGroupId) } : current);
                    }
                  })}>บันทึกการผูกกลุ่ม</button>
                  <button type="button" className="rounded-md border px-3 py-1.5 font-semibold" disabled={!lineBind.branchGroupId} onClick={() => start(async () => {
                    const sent = await testLineGroupAction({ brandCode: brand, channelCode: lineBind.branchChannelCode, groupId: lineBind.branchGroupId });
                    if (sent.error) toast.error(sent.error);
                    else toast.success("ส่งทดสอบเข้ากลุ่มสาขาแล้ว");
                  })}>ทดสอบกลุ่มสาขา</button>
                  <button type="button" className="rounded-md border px-3 py-1.5 font-semibold" disabled={!lineBind.mgmtGroupId} onClick={() => start(async () => {
                    const sent = await testLineGroupAction({ brandCode: brand, channelCode: lineBind.mgmtChannelCode, groupId: lineBind.mgmtGroupId });
                    if (sent.error) toast.error(sent.error);
                    else toast.success("ส่งทดสอบเข้ากลุ่มผู้บริหารแล้ว");
                  })}>ทดสอบกลุ่มผู้บริหาร</button>
                </div>
              </div>
            ) : null}
            <div className="mb-3 flex flex-wrap gap-2">
              <button type="button" className={`rounded-full px-3 py-1 text-xs font-semibold ${stockAlertTab === "branch" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setStockAlertTab("branch")}>ข้อความกลุ่มสาขา</button>
              <button type="button" className={`rounded-full px-3 py-1 text-xs font-semibold ${stockAlertTab === "mgmt" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setStockAlertTab("mgmt")}>ข้อความกลุ่มผู้บริหาร/จัดซื้อ</button>
              <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => setStockAlertRaw((value) => !value)}>{stockAlertRaw ? "ดูการ์ดสี" : "ดูข้อความดิบ"}</button>
            </div>
            {stockAlertRaw ? <pre className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-800">{stockAlertTab === "branch" ? (stockAlertPreview?.branchText || "กำลังโหลด...") : (stockAlertPreview?.mgmtText || "กำลังโหลด...")}</pre> : (
              <div className="space-y-3">
                {(stockAlertTab === "branch" ? stockAlertPreview?.branchSections : stockAlertPreview?.mgmtSections)?.map((section) => (
                  <section key={section.title} className="rounded-xl border bg-white p-3">
                    <p className="mb-2 text-sm font-bold text-slate-900">{section.title}</p>
                    <div className="space-y-2">
                      {section.items.map((item) => (
                        <article key={`${section.title}-${item.name}`}>
                          <p className="text-sm font-bold" style={{ color: item.color }}>{item.name}</p>
                          {item.lines.map((line) => <p key={line} className="text-xs text-slate-600">{line}</p>)}
                        </article>
                      ))}
                    </div>
                  </section>
                )) ?? <p className="text-xs text-slate-500">กำลังโหลด...</p>}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white" onClick={() => start(async () => {
                const sent = await sendStockAndExpiryLineAlertNowAction({ brandCode: brand, branchCode: branch, target: "BRANCH_ONLY" });
                if (sent.error || !sent.data.ok) toast.error(sent.error || "ส่งเข้ากลุ่มสาขาไม่สำเร็จ");
                else toast.success("ส่งเข้ากลุ่มสาขานี้แล้ว");
              })}>ส่งเข้ากลุ่มสาขานี้</button>
              <button type="button" className="rounded-lg border px-3 py-2 text-xs font-semibold" onClick={() => start(async () => {
                const sent = await sendStockAndExpiryLineAlertNowAction({ brandCode: brand, branchCode: branch, target: "MGMT_ONLY" });
                if (sent.error || !sent.data.ok) toast.error(sent.error || "ส่งเข้ากลุ่มผู้บริหารไม่สำเร็จ");
                else toast.success("ส่งเข้ากลุ่มผู้บริหารแล้ว");
              })}>ส่งเข้ากลุ่มผู้บริหาร</button>
              <button type="button" className="rounded-lg bg-[var(--fnb-brand)] px-3 py-2 text-xs font-semibold text-white" onClick={() => start(async () => {
                const sent = await sendStockAndExpiryLineAlertNowAction({ brandCode: brand, branchCode: branch, target: "BOTH" });
                if (sent.error || !sent.data.ok) toast.error(sent.error || "ส่งทั้งสองกลุ่มไม่สำเร็จ");
                else toast.success("ส่งทั้งสองกลุ่มแล้ว");
              })}>ส่งทั้งสองกลุ่มทันที</button>
            </div>
          </div>
        </div>
      ) : null}
      <FnbStockCardSheet open={sheetOpen} onOpenChange={setSheetOpen} branch={branch} itemId={cardItem} category={items.find((item) => item.id === cardItem)?.item_category || overview?.items.find((item) => item.item_id === cardItem)?.item_category || ""} zones={zones} fromDate={ledgerFrom} toDate={ledgerTo} initialZone={cardInitialZone} />
      {tab === "work" && lens === "executive" ? <ExecutiveOverview overview={overview} zones={zones} zoneRows={zoneRows} showCost={showCost} canAudit={canAudit} fromDate={ledgerFrom} toDate={ledgerTo} onDates={(from, to) => { setLedgerFrom(from); setLedgerTo(to); }} onOpen={(itemId, zoneCode) => { setCardInitialZone(zoneCode || "ALL"); setCardItem(itemId); setSheetOpen(true); }} onAudited={() => setAuditTick((value) => value + 1)} /> : null}
      {tab === "work" && lens === "count" ? <ZoneCountDesk key={`count-${auditTick}`} branch={branch} workDate={workDate} brand={brand} staffName={actorName} stage="CLOSING" admin={showCost} onDataChanged={() => setAuditTick((value) => value + 1)} /> : null}
      {false ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`rounded-full px-3 py-1 text-sm ${view === "focus" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setView("focus")}>🎯 โหมดนับทีละ 1 รายการ</button>
            <button type="button" className={`rounded-full px-3 py-1 text-sm ${view === "table" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setView("table")}>📑 โหมดตารางแยกหมวด</button>
            <input className="h-10 w-64 rounded-md border px-3 text-sm" value={pin} placeholder="🔍 กรองเจาะจง 1 รายการ" onChange={(event) => { setPin(event.target.value); setFocusIndex(0); }} />
          </div>
          <div className="flex flex-wrap gap-2">
            {zones.map((zone, index) => (
              <button key={zone.locationCode} type="button" className={`rounded-full px-3 py-1 text-sm ${location === zone.locationCode ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setLocation(zone.locationCode)}>{index + 1}. {zone.locationNameTh}</button>
            ))}
          </div>
          {view === "focus" && focusItem ? (
            <article className={`space-y-3 rounded-xl border bg-white p-4 ${savedRow[focusItem.id] ? "border-emerald-400" : ""}`}>
              <p className="font-semibold">{focusIndex + 1}/{pinned.length} · {focusItem.short_code} {focusItem.name_th}</p>
              <ItemSlideShowPreview title={focusItem.name_th} urls={focusItem.image_urls ?? []} captions={focusItem.image_captions ?? []} />
              <CountFields item={focusItem} packs={packs} setPacks={setPacks} cartons={cartons} setCartons={setCartons} packLink={packLink} setPackLink={setPackLink} openGrams={openGrams} setOpenGrams={setOpenGrams} lots={lotsFor(focusItem)} setLots={(next) => setLots((current) => ({ ...current, [focusItem.id]: next }))} showOpen={zones.find((zone) => zone.locationCode === location)?.allowOpenPackWeight === true} carton={carton[focusItem.id] === true} setCarton={(value) => setCarton((current) => ({ ...current, [focusItem.id]: value }))} />
              {savedRow[focusItem.id] ? <p className="text-sm text-emerald-800">{savedRow[focusItem.id]}</p> : null}
              <div className="flex gap-2">
                <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => setFocusIndex((value) => Math.max(value - 1, 0))}>ก่อนหน้า</button>
                <MovementButton onClick={() => { setCardItem(focusItem.id); setSheetOpen(true); }} />
                <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={pending} onClick={() => saveOne(focusItem, true)}>💾 บันทึก & ไปตัวถัดไป ➡️</button>
              </div>
            </article>
          ) : null}
          {view === "table" ? (
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries(FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, true])))}>ขยายทุกหมวด</button>
              <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries(FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, false])))}>ยุบทุกหมวด</button>
            </div>
          ) : null}
          {view === "table" ? FNB_OVERVIEW_CATEGORIES.map((group) => {
            const rows = pinned.filter((item) => item.item_category === group.key);
            if (rows.length === 0) return null;
            const open = openGroups[group.key] !== false;
            const counted = rows.filter((row) => savedRow[row.id]).length;
            const sections = inventorySections(group.key, rows);
            const showOpen = !hidesOpenPackWeight(group.key);
            return (
              <article key={group.key} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <button type="button" className="flex w-full items-center gap-3 bg-slate-50/80 px-5 py-3.5 text-left" onClick={() => setOpenGroups((current) => ({ ...current, [group.key]: !open }))}>
                  <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">CATEGORY</span>
                  <span className="text-sm font-semibold text-slate-800">{group.label}</span>
                  <span className="text-[11px] text-slate-500">นับแล้ว {counted} / {rows.length} รายการ</span>
                  <span className="ml-auto rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700">{open ? "[ หุบ ⌃ ]" : `[ กางดู ${rows.length} รายการ ⌄ ]`}</span>
                </button>
                {open ? sections.map((section) => {
                  const subKey = `${group.key}:${section.name || "all"}`;
                  const subOpen = section.name === "" || openGroups[subKey] !== false;
                  return (
                    <div key={subKey}>
                      {section.name ? <button type="button" className="flex w-full items-center justify-between bg-slate-50/90 px-4 py-1.5 text-left text-xs font-semibold text-slate-700" onClick={() => setOpenGroups((current) => ({ ...current, [subKey]: !subOpen }))}><span>{section.name}</span><span>{subOpen ? "[ หุบ ⌃ ]" : `[ กางดู ${section.rows.length} รายการ ⌄ ]`}</span></button> : null}
                      {subOpen ? section.rows.map((row) => {
                        const fruit = row.is_catch_weight_produce === true;
                        const unit = fruit ? (row.piece_uom_label || "ลูก") : row.count_uom;
                        const system = fruit ? `${Math.round(pieceOnHand.get(row.id) ?? 0)} ${unit}` : `${((onHand.get(row.id) ?? 0) / (row.recipe_per_count_uom || 1)).toFixed(0)} ${row.count_uom}`;
                        return (
                          <div key={row.id} className={`space-y-2 border-t p-3 ${savedRow[row.id] ? "bg-emerald-50" : "bg-white"}`}>
                            <div className="flex items-center gap-2">
                              <ItemThumb title={row.name_th} urls={row.image_urls ?? []} captions={row.image_captions ?? []} />
                              <div>
                                <span className="font-mono text-sm font-bold text-slate-900">{row.short_code}</span>
                                {row.external_code ? <span className="ml-1 font-mono text-[10px] text-slate-400">{row.external_code}</span> : null}
                                <span className="block text-xs leading-tight text-slate-500">{row.name_th}{row.spec_text ? ` · ${row.spec_text}` : ""}</span>
                                {blindCount ? null : <p className="text-xs text-slate-500">ยอดระบบ {system}</p>}
                                {savedRow[row.id] ? <p className="text-sm text-emerald-800">{savedRow[row.id]}</p> : null}
                              </div>
                            </div>
                            <CountFields item={row} packs={packs} setPacks={setPacks} cartons={cartons} setCartons={setCartons} packLink={packLink} setPackLink={setPackLink} openGrams={openGrams} setOpenGrams={setOpenGrams} lots={lotsFor(row)} setLots={(next) => setLots((current) => ({ ...current, [row.id]: next }))} showOpen={zones.find((zone) => zone.locationCode === location)?.allowOpenPackWeight === true && showOpen} carton={carton[row.id] === true} setCarton={(value) => setCarton((current) => ({ ...current, [row.id]: value }))} />
                            <div className="flex gap-2">
                              <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={pending || !location} onClick={() => saveOne(row)}>💾 บันทึก</button>
                              <MovementButton onClick={() => { setCardItem(row.id); setSheetOpen(true); }} />
                            </div>
                          </div>
                        );
                      }) : null}
                    </div>
                  );
                }) : null}
              </article>
            );
          }) : null}
        </section>
      ) : null}
      {tab === "transfer" ? (() => {
        const loanPeers = (peerBranches ?? sameBrand).filter((item) => item.brand_code === brand && item.branch_status !== "INACTIVE" && item.branch_status !== "PIPELINE");
        return <BranchLoanDesk brand={brand} branchCode={branch} branches={loanPeers.map((item) => ({ code: item.branch_code, name: item.branch_name_th, brandCode: item.brand_code }))} items={items.map((item) => ({ id: item.id, code: item.short_code, name: item.name_th, uom: item.count_uom, catchWeight: item.is_catch_weight_produce === true, pieceLabel: item.piece_uom_label || "ลูก", front: item.item_category === "ICE_CREAM" || item.short_code === "LEM", ...loanPack(item) }))} actorSource="desktop" isManagerOrAdmin={canAudit} />;
      })() : null}
    </div>
  );
}

function CountFields(props: {
  item: CountItem;
  packs: Record<string, string>;
  setPacks: (value: Record<string, string>) => void;
  cartons: Record<string, string>;
  setCartons: (value: Record<string, string>) => void;
  packLink: Record<string, string>;
  setPackLink: (value: Record<string, string>) => void;
  openGrams: Record<string, string>;
  setOpenGrams: (value: Record<string, string>) => void;
  lots: ExpiryLotDraft[];
  setLots: (lots: ExpiryLotDraft[]) => void;
  showOpen: boolean;
  carton: boolean;
  setCarton: (value: boolean) => void;
}) {
  const fruit = props.item.is_catch_weight_produce === true;
  const unit = fruit ? (props.item.piece_uom_label || "ลูก") : props.item.count_uom;
  const per = props.item.has_carton_uom && (props.item.packs_per_carton || 0) > 1 ? props.item.packs_per_carton || 0 : 0;
  const cartonQty = Number(props.cartons[props.item.id]) || 0;
  const looseQty = Number(props.packs[props.item.id]) || 0;
  const total = per > 1 ? cartonQty * per + looseQty : looseQty;
  const gross = Number(props.openGrams[props.item.id]) || 0;
  const net = openPackNetQty(gross, props.item.tare_weight_g || 0, props.item.specific_gravity || 1, props.item.recipe_uom || "g");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        {per > 1 ? (
          <>
            <label className="text-sm">[ <input className="h-10 w-16 rounded-md border px-2" type="number" min={0} value={props.cartons[props.item.id] ?? ""} onChange={(event) => props.setCartons({ ...props.cartons, [props.item.id]: event.target.value })} /> ] ลัง (ลังละ {per} {unit})</label>
            <label className="text-sm">[ <input className="h-10 w-16 rounded-md border px-2" type="number" min={0} value={props.packs[props.item.id] ?? ""} onChange={(event) => props.setPacks({ ...props.packs, [props.item.id]: event.target.value })} /> ] {unit}</label>
          </>
        ) : (
          <label className="text-sm">จำนวนแพ็คเต็ม
            <span className="mt-1 block">
              {fruit && props.carton ? <FnbQtyInput allowDecimal unit="กก." onChange={(value) => props.setPacks({ ...props.packs, [props.item.id]: String(Math.round(((Number(value) || 0) * 1000) / (props.item.avg_gross_grams_per_piece || 110))) })} /> : <FnbQtyInput value={props.packs[props.item.id] ?? ""} onChange={(value) => props.setPacks({ ...props.packs, [props.item.id]: value })} unit={unit} allowDecimal={fruit ? false : props.item.allow_decimal_count_qty} />}
            </span>
          </label>
        )}
        {per <= 1 ? (
          <label className="text-xs">ผูกจำนวนต่อลัง
            <span className="mt-1 flex gap-1">
              <input className="h-9 w-16 rounded-md border px-2" type="number" min={2} placeholder="12" value={props.packLink[props.item.id] ?? ""} onChange={(event) => props.setPackLink({ ...props.packLink, [props.item.id]: event.target.value })} />
              <button type="button" className="rounded-md border px-2" onClick={() => {
                const packs = Number(props.packLink[props.item.id]) || 0;
                if (packs < 2) return;
                void saveItemCartonPackAction(props.item.id, packs).then((saved) => {
                  if (saved.error) toast.error(saved.error);
                  else toast.success("บันทึกจำนวนต่อลังแล้ว รีเฟรชหน้าเพื่อใช้ช่องลัง");
                });
              }}>ตั้งค่า</button>
            </span>
          </label>
        ) : null}
        {fruit && per <= 1 ? <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={props.carton} onChange={(event) => props.setCarton(event.target.checked)} /> นับลังปิดเป็น กก.</label> : null}
        {props.showOpen ? (
          <label className="text-sm">น้ำหนักแพ็คเปิดค้าง (g/ml)
            <span className="mt-1 block"><FnbQtyInput allowDecimal unit="g" value={props.openGrams[props.item.id] ?? ""} onChange={(value) => props.setOpenGrams({ ...props.openGrams, [props.item.id]: value })} /></span>
            {gross > 0 ? <span className="text-xs text-slate-500">สุทธิหลังหักภาชนะ ~{net} {props.item.recipe_uom || "g"}</span> : null}
          </label>
        ) : null}
      </div>
      {per > 1 ? <p className="rounded-md bg-sky-50 px-2 py-1 text-sm text-sky-950">สรุปยอดโซนนี้: {cartonQty} ลัง ({cartonQty * per} {unit}) + {looseQty} {unit} = รวม {total} {unit}</p> : null}
      <MfdExpiryLotEditor
        lots={props.lots}
        onChange={props.setLots}
        countUom={unit}
        allowDecimal={props.item.allow_decimal_count_qty}
        expectedQty={total}
        packsPerCarton={per}
        defaults={{ mode: props.item.default_date_stamp_mode, shelfLifeValue: props.item.shelf_life_value, shelfLifeUnit: props.item.shelf_life_unit }}
      />
    </div>
  );
}

function ItemThumb(props: { title: string; urls: string[]; captions: string[] }) {
  if (props.urls.filter(Boolean).length === 0) {
    return <span className="flex h-8 w-8 items-center justify-center rounded-md bg-slate-100 text-slate-300"><Package className="h-4 w-4" /></span>;
  }
  return <ItemSlideShowPreview title={props.title} urls={props.urls} captions={props.captions} compact />;
}

function MovementButton(props: { onClick: () => void }) {
  return (
    <button type="button" onClick={props.onClick} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium whitespace-nowrap text-slate-700 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900">
      <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
      ดูความเคลื่อนไหว
    </button>
  );
}

type StockPill = "all" | "negative" | "positive" | "urgent7" | "rush14" | "watch30" | "missing" | "low" | "audit";

function daysUntil(iso: string): number | null {
  const day = iso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

function tracksExpiry(row: FnbExecutiveInventoryItem): boolean {
  return row.requires_expiry_tracking === true && !["MERCHANDISE", "EQUIPMENT_CAPEX", "CLEANING_SUPPLY"].includes(row.item_category);
}

function lotWithin(row: FnbExecutiveInventoryItem, days: number): boolean {
  const fromLots = row.expiry_lots.some((lot) => {
    const left = daysUntil(lot.expiry_date);
    return left != null && left <= days;
  });
  const nearest = row.nearest_expiry_date ? daysUntil(row.nearest_expiry_date) : null;
  return fromLots || (nearest != null && nearest <= days);
}

function FefoLots({ row, locations }: { row: FnbExecutiveInventoryItem; locations: { location_code: string; location_name_th: string; short_label: string }[] }) {
  const [open, setOpen] = useState(false);
  const lots = [...row.expiry_lots].filter((lot) => lot.expiry_date).sort((left, right) => left.expiry_date.localeCompare(right.expiry_date));
  const nearest = lots[0];
  const place = (code: string) => locations.find((zone) => zone.location_code === code)?.short_label || locationShortLabel(code, code, "") || code;
  const opened = row.opened_bar_expiry_date ? expiryAlertBadgeMeta(row.opened_bar_expiry_date) : null;
  const nearestMeta = nearest ? expiryAlertBadgeMeta(nearest.expiry_date) : null;
  const tone = nearestMeta && nearestMeta.tier !== "NONE" ? `rounded px-1.5 font-semibold ${nearestMeta.badgeClass}` : "";
  return (
    <div className="min-w-40 space-y-1 whitespace-normal">
      {nearest ? (
        <>
          <span className={tone}>{formatFnbDateTH(nearest.expiry_date)}{nearestMeta?.label ? ` · ${nearestMeta.label}` : ""} · {wholeCount(nearest.qty)} {nearest.uom || row.count_uom} ({place(nearest.location_code)})</span>
          {nearest.recorded_by ? <span className="block text-[11px] text-slate-500">บันทึกโดย {nearest.recorded_by}</span> : null}
          <button type="button" className="text-[11px] font-semibold text-slate-700 underline" onClick={() => setOpen((value) => !value)}>{open ? "[ หุบ ⌃ ]" : `[ 📋 ดูรายละเอียด ${lots.length} ล็อต ⌄ ]`}</button>
          {open ? <div className="space-y-1 rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] leading-5 text-slate-700">{lots.map((lot, index) => <p key={`${lot.location_code}-${lot.expiry_date}-${index}`}>หมดอายุ {formatFnbDateTH(lot.expiry_date)} · วันผลิต {lot.mfg_date ? formatFnbDateTH(lot.mfg_date) : "—"} · {wholeCount(lot.qty)} {lot.uom || row.count_uom} · {place(lot.location_code)} · {lot.recorded_by || "—"}</p>)}</div> : null}
        </>
      ) : tracksExpiry(row) && row.total_count_qty > 0 ? (
        <>
          <span className="rounded bg-amber-100 px-1.5 font-semibold text-amber-900">⚠️ ยังไม่ลงวันหมดอายุ</span>
          {row.shelf_life_text && row.shelf_life_text !== "-" ? <span className="block text-[11px] text-slate-500">อายุมาตรฐาน {row.shelf_life_text}</span> : null}
        </>
      ) : <span>—</span>}
      {row.opened_bar_expiry_date ? <span className={`mt-1 inline-block rounded px-1.5 text-[11px] font-semibold ${opened?.badgeClass || "bg-slate-100 text-slate-700"}`}>{opened?.tier === "EXPIRED" ? `🔴 ขวดเปิดหน้าบาร์เลยกำหนด: ${formatFnbDateTH(row.opened_bar_expiry_date)} (${opened.label})` : `🥫 ขวดเปิดหน้าบาร์หมด: ${formatFnbDateTH(row.opened_bar_expiry_date)}${opened?.label ? ` (${opened.label})` : ""}`}{row.opened_bar_by_name ? ` (${row.opened_bar_by_name})` : ""}</span> : null}
    </div>
  );
}

function zoneNegative(row: FnbExecutiveInventoryItem): boolean {
  return Object.values(row.by_location_count_qty).some((qty) => qty < 0);
}

function ExecutiveOverview(props: {
  overview: FnbExecutiveInventory | null;
  zones: FnbStorageZone[];
  zoneRows: Awaited<ReturnType<typeof listZoneCountBoardAction>>["data"];
  showCost: boolean;
  canAudit: boolean;
  fromDate: string;
  toDate: string;
  onDates: (from: string, to: string) => void;
  onOpen: (itemId: string, zoneCode?: string) => void;
  onAudited: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [pill, setPill] = useState<StockPill>("all");
  const [auditItem, setAuditItem] = useState("");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => Object.fromEntries(FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, false])));
  const rows = props.overview?.items ?? [];
  const locations = (props.overview?.locations.length ? props.overview.locations : props.zones.map((zone) => ({ location_code: zone.locationCode, location_name_th: zone.locationNameTh, short_label: zone.shortLabel, zone_type: zone.zoneType }))).map((zone) => ({
    location_code: zone.location_code,
    location_name_th: zone.location_name_th,
    short_label: locationShortLabel(zone.location_code, zone.location_name_th, zone.short_label),
    zone_type: zone.zone_type || "",
  }));
  const visible = rows.filter((row) => {
    const low = row.total_count_qty < 0 || (row.reorder_point_count_qty > 0 && row.total_count_qty < row.reorder_point_count_qty);
    if (pill === "negative" && !(row.total_count_qty < 0 || zoneNegative(row))) return false;
    if (pill === "positive" && !(row.total_count_qty > 0)) return false;
    if (pill === "urgent7" && !lotWithin(row, 7)) return false;
    if (pill === "rush14" && !lotWithin(row, 14)) return false;
    if (pill === "watch30" && !lotWithin(row, 30)) return false;
    if (pill === "missing" && !(row.total_count_qty > 0 && tracksExpiry(row) && row.expiry_lots.length === 0)) return false;
    if (pill === "low" && !low) return false;
    if (pill === "audit" && !props.zoneRows.some((zone) => zone.itemId === row.item_id && zone.needsAudit)) return false;
    const needle = query.trim().toLowerCase();
    return !needle || `${row.short_code} ${row.name_th}`.toLowerCase().includes(needle);
  });
  function onSearch(event: FormEvent) {
    event.preventDefault();
    setQuery(draft.trim());
  }
  function download() {
    const sheet = XLSX.utils.json_to_sheet(visible.map((row) => ({
      รหัส: row.short_code,
      ชื่อ: row.name_th,
      คงเหลือ: row.total_count_qty,
      หน่วย: row.count_uom,
      ทุนต่อหน่วย: props.showCost ? row.unit_cost_per_count_uom ?? "" : "",
      มูลค่า: props.showCost ? row.total_stock_value_thb ?? "" : "",
      หมดอายุใกล้สุด: formatFnbDateYYMMDD(row.nearest_expiry_date),
      นับล่าสุด: formatShortDateTH(row.last_counted_at),
      ผู้บันทึก: row.last_counted_by,
    })));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Stock");
    XLSX.writeFile(book, `fnb-stock-${props.overview?.branch_code || "branch"}.xlsx`);
  }
  const pills: [StockPill, string][] = [
    ["all", "ทั้งหมด (All)"],
    ["negative", "🔴 เฉพาะสต็อกติดลบ (< 0)"],
    ["positive", "🟢 มีสินค้าคงเหลือ (> 0)"],
    ["urgent7", "🔴 ด่วนมาก (≤ 7 วัน)"],
    ["rush14", "🟠 เร่งใช้ (≤ 14 วัน)"],
    ["watch30", "🟡 เฝ้าระวัง (≤ 30 วัน)"],
    ["missing", "⚠️ มีของแต่ยังไม่ลงวันหมดอายุ"],
    ["low", "⚠️ ต่ำกว่าจุดเตือน"],
    ...(props.canAudit ? [["audit", "🕵️ มีส่วนต่าง / รอสุ่มตรวจ (Audit)"] as [StockPill, string]] : []),
  ];
  const incompleteItems = new Set(props.zoneRows.filter((row) => row.incomplete).map((row) => row.itemId));
  const matchKey = FNB_OVERVIEW_CATEGORIES.filter((group) => visible.some((row) => row.item_category === group.key)).map((group) => group.key).join("|");
  useEffect(() => {
    if (!query.trim() && pill === "all") return;
    setOpenGroups((current) => {
      const next = { ...current };
      for (const key of matchKey.split("|").filter(Boolean)) next[key] = true;
      return next;
    });
  }, [query, pill, matchKey]);
  return (
    <section className="flex flex-col gap-4">
      {incompleteItems.size > 0 ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">🔴 วันหมดอายุไม่ครบ {incompleteItems.size} รายการ — แจ้งพนักงานกลับมากรอกต่อ</p> : null}
      <form onSubmit={onSearch} className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:grid-cols-[minmax(0,1.8fr)_repeat(2,minmax(0,1fr))_auto]">
        <div className="space-y-1.5">
          <label htmlFor="fnb-inventory-q" className="text-xs font-medium text-slate-600">ค้นหารหัส / ชื่อวัตถุดิบ</label>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input id="fnb-inventory-q" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="เว้นว่าง = แสดงทุกรายการ · หรือพิมพ์รหัส/ชื่อไทย..." className="h-11 w-full rounded-md border border-slate-200 bg-white pr-3 pl-9 text-sm" />
          </div>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-slate-600">ตั้งแต่วันที่ (Ledger)</label>
          <input type="date" value={props.fromDate} onChange={(event) => props.onDates(event.target.value, props.toDate)} className="h-11 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-slate-600">ถึงวันที่ (Ledger)</label>
          <input type="date" value={props.toDate} onChange={(event) => props.onDates(props.fromDate, event.target.value)} className="h-11 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" />
        </div>
        <div className="flex items-end gap-2">
          <button type="submit" className="h-11 rounded-md bg-[var(--fnb-brand)] px-4 text-sm font-semibold text-white">ค้นหา</button>
          <button type="button" className="inline-flex h-11 items-center gap-1.5 rounded-md border border-slate-200 px-3 text-sm" onClick={() => { setDraft(""); setQuery(""); props.onDates("", ""); }}><X className="h-3.5 w-3.5" />ล้าง</button>
          <button type="button" className="h-11 rounded-md border border-slate-200 px-3 text-sm" onClick={download}>📥 ดาวน์โหลด .xlsx</button>
        </div>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {pills.map(([id, label]) => (
            <button key={id} type="button" className={pill === id ? "rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white" : "rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"} onClick={() => setPill(id)}>{label}</button>
          ))}
        </div>
        <div className="flex gap-2">
          <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries(FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, true])))}>ขยายทุกหมวด</button>
          <button type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries(FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, false])))}>ยุบทุกหมวด</button>
        </div>
      </div>
      {visible.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center text-sm text-slate-500">ไม่พบวัตถุดิบตามเงื่อนไขค้นหา</div> : null}
      <div className="flex flex-col gap-5">
        {FNB_OVERVIEW_CATEGORIES.map((group) => {
          const section = visible.filter((row) => row.item_category === group.key);
          if (section.length === 0) return null;
          const inStock = section.filter((row) => row.total_count_qty > 0).length;
          const negative = section.filter((row) => row.total_count_qty < 0 || zoneNegative(row)).length;
          const value = section.reduce((sum, row) => sum + (row.total_stock_value_thb ?? 0), 0);
          const sections = inventorySections(group.key, section);
          const open = openGroups[group.key] === true;
          return (
            <article key={group.key} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <button type="button" className="flex w-full items-center gap-3 bg-slate-50/80 px-5 py-3.5 text-left" onClick={() => setOpenGroups((current) => ({ ...current, [group.key]: !open }))}>
                <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">CATEGORY</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-slate-800">{group.label}</span>
                  <span className="text-[11px] text-slate-500">{section.length} รายการ · มีของคงเหลือ {inStock} รายการ</span>
                  {negative > 0 ? <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">ติดลบ {negative}</span> : null}
                </span>
                <span className="text-right text-xs text-slate-600">มีของ {inStock} รายการ{props.showCost ? ` · มูลค่ารวม ฿${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ""}</span>
                <span className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700">{open ? "[ หุบ ⌃ ]" : `[ กางดู ${section.length} รายการ ⌄ ]`}</span>
              </button>
              {open ? sections.map((block) => {
                const lines = block.rows;
                const subKey = `${group.key}:${block.name || "all"}`;
                const subOpen = block.name === "" || openGroups[subKey] !== false;
                return (
                  <div key={subKey}>
                    {block.name ? <button type="button" className="flex w-full items-center justify-between bg-slate-50/90 px-4 py-1.5 text-left text-xs font-semibold text-slate-700" onClick={() => setOpenGroups((current) => ({ ...current, [subKey]: !subOpen }))}><span>{block.name}</span><span>{subOpen ? "[ หุบ ⌃ ]" : `[ กางดู ${lines.length} รายการ ⌄ ]`}</span></button> : null}
                    {subOpen ? (
                      <div className="overflow-auto">
                        <table className="min-w-full text-left">
                          <thead>
                            <tr className="bg-slate-50/90 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                              <th className="h-9 px-3">รหัส / ชื่อสินค้า</th>
                              <th className="h-9 px-3">แยกตามจุดจัดเก็บ</th>
                              <th className="h-9 px-3 text-right">คงเหลือ</th>
                              {props.showCost ? <th className="h-9 px-3 text-right">Unit Cost</th> : null}
                              {props.showCost ? <th className="h-9 px-3 text-right">Value</th> : null}
                              <th className="h-9 px-3">ล็อตวันหมดอายุ (FEFO)</th>
                              <th className="h-9 px-3">นับล่าสุด</th>
                              <th className="h-9 px-3 text-right">การทำงาน</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {lines.map((row) => (
                              <tr key={row.item_id} className="text-xs hover:bg-slate-50/80">
                                <td className="px-3 py-2.5">
                                  <div className="flex items-center gap-2">
                                    <ItemThumb title={row.name_th} urls={row.image_urls} captions={row.image_captions} />
                                    <span>
                                      <span className="font-mono text-sm font-bold text-slate-900">{row.short_code}</span>
                                      {row.external_code ? <span className="ml-1 font-mono text-[10px] text-slate-400">{row.external_code}</span> : null}
                                      <span className="block text-xs leading-tight text-slate-500">{row.name_th}{row.spec_text ? ` · ${row.spec_text}` : ""}</span>
                                      {incompleteItems.has(row.item_id) ? <span className="mt-1 inline-block rounded bg-red-100 px-1.5 text-[11px] font-semibold text-red-800">🔴 วันหมดอายุไม่ครบ</span> : null}
                                      {props.zoneRows.filter((zone) => zone.itemId === row.item_id && countLineMatters(zone)).map((zone) => {
                                        const place = resolveZoneLabel(zone, locations, props.zones);
                                        const amount = countedAmountText(zone, row);
                                        const who = zone.countedBy || "—";
                                        if (zone.countStage === "OPENING") return <span key={zone.zoneCountId || `${zone.locationCode}-${zone.countStage}`} className="block text-[11px] text-slate-400">☀️ เช็กเปิดร้าน · {place}: {amount} ({who})</span>;
                                        if (zone.auditStatus === "PASSED") return <span key={zone.zoneCountId || `${zone.locationCode}-${zone.countStage}`} className="block text-[11px] text-slate-600">📋 นับวันนี้ · {place}: {amount} ({who}) · 🛡️ ตรวจผ่านโดย {zone.auditedBy}</span>;
                                        if (zone.needsAudit) return <span key={zone.zoneCountId || `${zone.locationCode}-${zone.countStage}`} className="block text-[11px] font-semibold text-amber-800">📋 นับวันนี้ · {place}: {amount} ({who}) · ⏳ รอสุ่มตรวจ (ระบบ {auditFigure(zone.systemBefore, row)} → นับ {auditFigure(zone.total, row)} · ต่าง {auditFigure(zone.variance, row, true)})</span>;
                                        return <span key={zone.zoneCountId || `${zone.locationCode}-${zone.countStage}`} className="block text-[11px] text-slate-500">📋 นับวันนี้ · {place}: {amount} ({who} · ตรงยอดระบบ)</span>;
                                      })}
                                    </span>
                                  </div>
                                </td>
                                <td className="px-3 py-2.5">
                                  <div className="flex flex-wrap gap-1">
                                    {locations.map((zone) => {
                                      const amount = row.by_location_count_qty[zone.location_code] ?? 0;
                                      const isFrontGramMl = (zone.zone_type === "FRONT_DISPLAY" || zone.location_code.toUpperCase().includes("FRONT") || zone.short_label === "ตู้หน้า") && (row.recipe_uom === "g" || row.recipe_uom === "ml") && !row.is_catch_weight_produce && row.recipe_per_count_uom > 1;
                                      const gQty = Math.round(row.by_location_recipe_qty?.[zone.location_code] ?? amount * row.recipe_per_count_uom);
                                      const tone = isFrontGramMl ? (gQty < 0 ? "border border-red-200 bg-red-50 font-semibold text-red-700" : gQty > 0 ? "border border-emerald-200 bg-emerald-50 font-semibold text-emerald-800" : "bg-slate-50 text-slate-400") : zoneQtyTone(amount, row);
                                      const label = isFrontGramMl ? `${zone.short_label} ${gQty.toLocaleString("th-TH")} ${row.recipe_uom}` : `${zone.short_label} ${stockAmountText(amount, row)}`;
                                      return <button key={zone.location_code} type="button" title={zone.location_name_th} className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs tabular-nums ${tone}`} onClick={() => props.onOpen(row.item_id, zone.location_code)}>{label}</button>;
                                    })}
                                  </div>
                                </td>
                                <td className={`px-3 py-2.5 text-right text-sm font-semibold tabular-nums ${row.total_count_qty < 0 ? "text-red-600" : "text-slate-900"}`}>
                                  <span className="block">{balanceText(row)}</span>
                                  {row.recipe_uom === "pcs" && row.recipe_per_count_uom > 1 ? null : cartonParts(row.total_count_qty, row.packs_per_carton) ? <span className="block text-[11px] font-normal text-slate-500">= {cartonParts(row.total_count_qty, row.packs_per_carton)?.cartons} {row.carton_uom_label || "ลัง"} + {cartonParts(row.total_count_qty, row.packs_per_carton)?.loose} {row.count_uom}</span> : null}
                                  {row.open_remainder_recipe_qty > 0 ? <span className="block text-[11px] font-normal text-sky-700">{row.recipe_uom === "pcs" ? `+ เศษ ${Math.round(row.open_remainder_recipe_qty)} ${row.base_uom_label || "ชิ้น"}` : `+ เปิดใช้หน้าบาร์ ${Math.round(row.open_remainder_recipe_qty)} ${row.recipe_uom}`}</span> : null}
                                  {(row.avg_daily_count_qty ?? 0) > 0 && row.days_of_supply != null ? <span className="block text-[11px] font-normal text-slate-500">⏳ พอใช้อีก ~{Math.abs(Math.round(row.days_of_supply))} วัน</span> : null}
                                </td>
                                {props.showCost ? <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">฿{(row.unit_cost_per_count_uom ?? 0).toFixed(2)}{row.is_reference_cost_fallback ? <span className="block text-[10px] font-normal text-slate-400">อ้างอิง</span> : null}</td> : null}
                                {props.showCost ? <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">฿{(row.total_stock_value_thb ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td> : null}
                                <td className="px-3 py-2.5"><FefoLots row={row} locations={locations} /></td>
                                <td className="px-3 py-2.5 whitespace-nowrap">
                                  {row.last_counted_at ? (
                                    <>
                                      <span className="block text-xs font-medium whitespace-nowrap text-slate-700">{formatShortDateTH(row.last_counted_at)}</span>
                                      <span className="block text-[11px] whitespace-nowrap text-slate-400">{formatTimeHHMM(row.last_counted_at)} · {row.last_counted_by || "—"}</span>
                                    </>
                                  ) : "—"}
                                </td>
                                <td className="px-3 py-2.5 text-right"><span className="inline-flex gap-1"><MovementButton onClick={() => props.onOpen(row.item_id)} />{props.canAudit ? <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => setAuditItem(row.item_id)}>🔍 สุ่มตรวจ</button> : null}</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </div>
                );
              }) : null}
            </article>
          );
        })}
      </div>
      {auditItem ? (
        <AuditModal
          item={rows.find((row) => row.item_id === auditItem) ?? null}
          zones={props.zoneRows.filter((row) => row.itemId === auditItem)}
          names={props.zones}
          locations={locations}
          onClose={() => setAuditItem("")}
          onDone={() => { setAuditItem(""); props.onAudited(); }}
        />
      ) : null}
    </section>
  );
}

function resolveZoneLabel(zone: { locationCode?: string; zoneCode: string }, locations: { location_code: string; location_name_th: string; short_label: string }[], storage: FnbStorageZone[]) {
  const codes = [zone.locationCode || "", zone.zoneCode].filter(Boolean);
  const named = storage.find((item) => codes.includes(item.locationCode));
  if (named?.shortLabel) return named.shortLabel;
  const place = locations.find((item) => codes.includes(item.location_code));
  if (place?.short_label) return place.short_label;
  const rawText = `${zone.locationCode || ""} ${zone.zoneCode} ${named?.locationNameTh || ""} ${place?.location_name_th || ""}`;
  const rawUpper = rawText.toUpperCase();
  if (rawText.includes("ใต้เคาน์เตอร์") || rawText.includes("เคาน์เตอร์") || rawUpper.includes("SUB_STOCK") || rawUpper.includes("-MID")) return "ใต้เคาน์เตอร์";
  if (named?.locationNameTh) return named.locationNameTh;
  if (place?.location_name_th) return place.location_name_th;
  const raw = zone.locationCode || zone.zoneCode;
  const short = locationShortLabel(raw, "", "");
  if (short && !/^ZONE_/i.test(short)) return short;
  const blob = `${zone.locationCode || ""} ${zone.zoneCode}`.toUpperCase();
  if (blob.includes("FRONT") || blob.includes("BAR") || blob.includes("DISPLAY") || blob.includes("ZONE_1")) return "ตู้หน้า";
  if (blob.includes("WAREHOUSE") || blob.includes("WH") || blob.includes("ZONE_3")) return "โกดัง";
  if (blob.includes("BACK") || blob.includes("ZONE_2")) return "ด้านหลัง";
  return "จุดจัดเก็บ";
}

function stockAmountText(qty: number, row: { recipe_uom: string; recipe_per_count_uom: number; count_uom: string; base_uom_label?: string | null; packs_per_carton: number; carton_uom_label: string }) {
  return zoneDiscreteStockText(qty, row) || zoneStockText(qty, row.packs_per_carton, row.carton_uom_label);
}

function auditFigure(qty: number, row: FnbExecutiveInventoryItem, withSign = false) {
  const discrete = zoneDiscreteStockText(qty, row);
  if (discrete) return withSign && qty > 0 && !discrete.startsWith("-") ? `+${discrete}` : discrete;
  const whole = wholeCount(qty);
  const signed = withSign && whole > 0 ? `+${whole}` : String(whole);
  return withSign ? `${signed} ${row.count_uom}` : signed;
}

function zoneQtyTone(qty: number, row: { recipe_uom: string; recipe_per_count_uom: number }) {
  const sub = row.recipe_uom === "pcs" && row.recipe_per_count_uom > 1 ? Math.round(qty * row.recipe_per_count_uom) : wholeCount(qty);
  if (sub < 0) return "border border-red-200 bg-red-50 font-semibold text-red-700";
  if (sub > 0) return "border border-emerald-200 bg-emerald-50 font-semibold text-emerald-800";
  return "bg-slate-50 text-slate-400";
}

function balanceText(row: FnbExecutiveInventoryItem) {
  const discrete = row.recipe_uom === "pcs" && row.recipe_per_count_uom > 1 ? zoneDiscreteStockText(row.total_count_qty, row) : null;
  return discrete || `${wholeCount(row.total_count_qty)} ${row.count_uom}`;
}

function countedAmountText(zone: { cartons: number; loose: number; total: number; openG: number; countUom?: string }, row: FnbExecutiveInventoryItem) {
  const uom = zone.countUom || row.count_uom;
  const loose = zone.cartons > 0 ? null : zoneDiscreteStockText(zone.total, row);
  const packs = zone.cartons > 0
    ? zone.loose > 0
      ? `${zone.cartons} ${row.carton_uom_label || "ลัง"} + ${zone.loose} ${uom} (= ${stockAmountText(zone.total, row)})`
      : `${zone.cartons} ${row.carton_uom_label || "ลัง"} (= ${stockAmountText(zone.total, row)})`
    : loose || `${wholeCount(zone.total)} ${uom}`;
  return zone.openG > 0 ? `${packs} + เปิดค้าง ${Math.round(zone.openG)} g` : packs;
}

function countLineMatters(zone: { total: number; openG: number; needsAudit: boolean; auditStatus: string }) {
  return !(zone.total === 0 && zone.openG === 0 && !zone.needsAudit && zone.auditStatus !== "PASSED");
}

function AuditModal(props: {
  item: FnbExecutiveInventoryItem | null;
  zones: Awaited<ReturnType<typeof listZoneCountBoardAction>>["data"];
  names: FnbStorageZone[];
  locations: { location_code: string; location_name_th: string; short_label: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!props.item) return null;
  async function save(zoneCountId: string, adjust: boolean) {
    setBusy(true);
    const saved = await submitManagerZoneAuditAction({ zoneCountId, auditedQty: Number(qty[zoneCountId]) || 0, auditedOpenWeight: 0, note, adjust });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกผลตรวจไม่สำเร็จ"); return; }
    toast.success(adjust ? "ปรับยอดตามผลตรวจแล้ว" : "ยืนยันตรงจริงแล้ว");
    props.onDone();
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={props.onClose}>
      <div className="max-h-[80vh] w-full max-w-lg space-y-3 overflow-auto rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
        <p className="font-semibold">🔍 สุ่มตรวจ {props.item.short_code} {props.item.name_th}</p>
        {props.zones.length === 0 ? <p className="text-sm text-slate-500">ยังไม่มีใบนับของวันนี้</p> : props.zones.map((zone) => {
          const place = resolveZoneLabel(zone, props.locations, props.names);
          const uom = zone.countUom || props.item?.count_uom || "ชิ้น";
          return (
          <div key={zone.zoneCountId || `${zone.locationCode}-${zone.countStage}`} className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="font-semibold">{place}</p>
            {zone.countStage === "OPENING" ? <p>ยอดเช็กตู้โชว์ตอนเปิดร้าน: {props.item ? stockAmountText(zone.total, props.item) : `${wholeCount(zone.total)} ${uom}`}</p> : <p>ยอดระบบก่อนนับ {props.item ? stockAmountText(zone.systemBefore, props.item) : `${wholeCount(zone.systemBefore)} ${uom}`} → พนักงานนับ {props.item ? stockAmountText(zone.total, props.item) : `${wholeCount(zone.total)} ${uom}`}{zone.auditedBy ? ` · 🛡️ ตรวจผ่านโดย ${zone.auditedBy}` : ""}</p>}
            <input className="h-10 w-full rounded-md border px-2" placeholder="ยอดผู้จัดการนับซ้ำจริง" value={qty[zone.zoneCountId] ?? ""} onChange={(event) => setQty((current) => ({ ...current, [zone.zoneCountId]: event.target.value }))} />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" disabled={busy || !zone.zoneCountId} onClick={() => { void save(zone.zoneCountId, false); }}>✅ ยืนยันตรงจริง</button>
              <button type="button" className="rounded-md bg-amber-700 px-3 py-2 text-white" disabled={busy || !zone.zoneCountId} onClick={() => { void save(zone.zoneCountId, true); }}>⚖️ ปรับยอดตามผลตรวจ</button>
            </div>
          </div>
          );
        })}
        <input className="h-10 w-full rounded-md border px-2" placeholder="หมายเหตุ" value={note} onChange={(event) => setNote(event.target.value)} />
        <button type="button" className="text-sm underline" onClick={props.onClose}>ปิด</button>
      </div>
    </div>
  );
}
