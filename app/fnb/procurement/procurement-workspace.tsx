"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  depleteExpiryLotAction,
  markReimbursementsPaidAction,
  parseFnbBillImageAction,
  previewVendorSheetAction,
  saveExpiryLotsAction,
  submitBlindGoodsReceiptAction,
} from "@/lib/actions/fnb-procurement";
import { markLineSlipDraftCompletedAction } from "@/lib/actions/holding-line-commands";
import { ActiveLineSlipDraftBar, LineSlipDraftsInbox } from "@/components/procurement/line-slip-drafts-inbox";
import type { LinePaymentSlipDraftRow } from "@/types/holding";
import { listBranchZonesAction } from "@/lib/actions/fnb-store-day";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { formatJasmineBranchTaxHeader } from "@/lib/system/pure/fnb-branch-tax-profile";
import { VendorClaimPanel, WriteOffButton } from "@/components/fnb/write-off-panel";
import { branchForBrand } from "@/lib/fnb/brand-branch";
import { itemMatches } from "@/lib/fnb/item-search";
import { emptyExpiryLot, MfdExpiryLotEditor, resolvedExpiry, resolvedMfgDate, type ExpiryLotDraft } from "@/components/fnb/mfd-expiry-lot-editor";
import { clearSectionDraft, readSectionDraft, writeSectionDraft } from "@/lib/fnb/instant-client";
import { formatFnbDateTH, produceProfile } from "@/lib/utils/fnb-format";
import { compressToWebpBlob } from "@/lib/fnb/webp-upload";
import type { FnbBranchOption, FnbBrandCode, FnbExpiryLotRow, FnbItemRow, FnbReimbursementRow, FnbUnpackLine, FnbVendorSheetRow } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";
type FnbBankChoice = { id: string; branch_code: string; bank_name: string; account_no: string; account_name: string };
type StoreSlot = "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE";
type SplitSlot = "SUB_STOCK" | "BACKROOM" | "WAREHOUSE";

function storeSlotOf(zoneType: string): StoreSlot {
  if (zoneType === "FRONT_DISPLAY" || zoneType === "SUB_STOCK" || zoneType === "WAREHOUSE") return zoneType;
  return "BACKROOM";
}

function storeSlotLabel(slot: string): string {
  if (slot === "SUB_STOCK") return "ใต้เคาน์เตอร์";
  if (slot === "WAREHOUSE") return "ชั้น 2/โกดัง";
  if (slot === "FRONT_DISPLAY") return "หน้าบาร์";
  return "คลังหลังร้าน";
}

function defaultSplitSlot(storeSlot: StoreSlot, hasSubStock: boolean): SplitSlot {
  if (storeSlot === "WAREHOUSE") return "BACKROOM";
  if (storeSlot === "SUB_STOCK" || storeSlot === "FRONT_DISPLAY") return "BACKROOM";
  return hasSubStock ? "SUB_STOCK" : "WAREHOUSE";
}

function resolveLineRecipeQtyPerUnit(item: { default_purchase_uom?: string; count_uom?: string; recipe_per_count_uom?: number; recipe_per_purchase_uom?: number; has_carton_uom?: boolean; packs_per_carton?: number; carton_uom_label?: string } | undefined, selectedUom: string): number {
  const uom = (selectedUom || item?.default_purchase_uom || "").trim();
  const countUom = (item?.count_uom || "").trim();
  const perCount = Number(item?.recipe_per_count_uom) || 0;
  if (uom && countUom && uom === countUom && perCount > 0) return perCount;
  const cartonLabel = (item?.carton_uom_label || "ลัง").trim();
  if (item?.has_carton_uom && (Number(item?.packs_per_carton) || 0) >= 2 && perCount > 0 && uom === cartonLabel) {
    return Math.round(Number(item.packs_per_carton) * perCount * 10000) / 10000;
  }
  return Number(item?.recipe_per_purchase_uom) || perCount || 1;
}

function sampleWeigh(line: { pieces: string; sampleCount?: string; sampleGrams?: string; grams: string; gramUnit: "g" | "kg" }, avg: number) {
  const pieceCount = Math.trunc(Number(line.pieces) || 0);
  const sampleN = Math.max(1, Math.trunc(Number(line.sampleCount) || 5));
  const rawSampleG = Number(line.sampleGrams) > 0 ? Number(line.sampleGrams) : (Number(line.grams) > 0 ? (line.gramUnit === "kg" ? Number(line.grams) * 1000 : Number(line.grams)) : 0);
  let avgGramsPerPiece = avg;
  let totalGrams = pieceCount * avg;
  if (rawSampleG > 0 && pieceCount > 0) {
    if (line.sampleCount === "ALL") {
      avgGramsPerPiece = rawSampleG / pieceCount;
      totalGrams = Math.round(rawSampleG * 10) / 10;
    } else {
      avgGramsPerPiece = rawSampleG / sampleN;
      totalGrams = Math.round(pieceCount * avgGramsPerPiece * 10) / 10;
    }
  }
  return { pieceCount, sampleN, rawSampleG, avgGramsPerPiece, totalGrams };
}

function branchPay(branches: FnbBranchOption[], banks: FnbBankChoice[], branchCode: string) {
  const branch = branches.find((item) => item.branch_code === branchCode);
  const bank = banks.find((item) => item.id === branch?.default_bank_account_id) || banks.find((item) => item.branch_code === branchCode);
  const header = formatJasmineBranchTaxHeader({
    branchCode,
    branchNameTh: branch?.branch_name_th || branchCode,
    vatBranchCode: branch?.vat_branch_code,
    vatBranchStatus: branch?.vat_branch_status || (branch?.vat_branch_code && branch.vat_branch_code !== "00000" ? "CONFIRMED" : "PENDING_REGISTRATION"),
    address: branch?.address,
  });
  return { branch, bank, header };
}

function stampBranchPay(form: FormData, branches: FnbBranchOption[], banks: FnbBankChoice[], branchCode: string) {
  const { branch, bank } = branchPay(branches, banks, branchCode);
  const code = branch?.vat_branch_code && branch.vat_branch_code !== "00000" ? branch.vat_branch_code : "";
  if (code) form.set("tax_invoice_branch_code", code);
  if (bank) form.set("paid_from_bank_account_id", bank.id);
}

function BranchPayBar({ branches, banks, branchCode }: { branches: FnbBranchOption[]; banks: FnbBankChoice[]; branchCode: string }) {
  if (!branchCode) return null;
  const { bank, header } = branchPay(branches, banks, branchCode);
  return <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{header.singleLineSummary} · สมุดบัญชีโอนจ่าย {bank ? `${bank.bank_name} ${bank.account_no}` : "ยังไม่ผูกบัญชีสาขา"}</p>;
}

export function ProcurementWorkspace({
  branches,
  items,
  pending,
  lots,
  payouts,
  showGoods = true,
  showPayout = true,
  revealCost = true,
  brand,
  scopeBranch = "ALL",
  activeSlipDraft = null,
  bankAccounts = [],
}: {
  branches: FnbBranchOption[];
  items: (Pick<FnbItemRow, "id" | "short_code" | "name_th" | "default_purchase_uom" | "recipe_per_purchase_uom" | "allow_decimal_count_qty" | "count_uom" | "is_catch_weight_produce" | "piece_uom_label" | "avg_gross_grams_per_piece" | "prep_yield_pct" | "requires_expiry_tracking" | "default_date_stamp_mode" | "shelf_life_value" | "shelf_life_unit" | "item_category"> & { allow_direct_front_receive?: boolean; recipe_per_count_uom?: number; has_carton_uom?: boolean; packs_per_carton?: number; carton_uom_label?: string })[];
  brand: FnbBrandCode;
  scopeBranch?: string;
  pending: FnbUnpackLine[];
  lots: FnbExpiryLotRow[];
  payouts: FnbReimbursementRow[];
  showGoods?: boolean;
  showPayout?: boolean;
  revealCost?: boolean;
  activeSlipDraft?: LinePaymentSlipDraftRow | null;
  bankAccounts?: FnbBankChoice[];
}) {
  const scope = scopeBranch && scopeBranch !== "ALL" ? scopeBranch : "";
  const pendingView = scope ? pending.filter((row) => row.branch_code === scope) : pending;
  const lotView = scope ? lots.filter((row) => row.branch_code === scope) : lots;
  const payoutView = scope ? payouts.filter((row) => row.branch_code === scope) : payouts;
  const [tab, setTab] = useState<"scan" | "manual" | "lots" | "pay">(showGoods ? "scan" : "pay");
  const [message, setMessage] = useState("");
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
      <LineSlipDraftsInbox workspace="fnb" brand={brand} />
      {activeSlipDraft ? <ActiveLineSlipDraftBar draft={activeSlipDraft} /> : null}
      <h1 className="text-2xl font-bold text-slate-900">รับของเข้าและชนบิลภาษี</h1>
      {message ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p> : null}
      <div className="flex flex-wrap gap-2">
        {showGoods ? <Tab active={tab === "scan"} onClick={() => setTab("scan")}>สแกนบิล / นำเข้าใบสั่งของ</Tab> : null}
        {showGoods ? <Tab active={tab === "manual"} onClick={() => setTab("manual")}>รับวัตถุดิบเข้าด่วน</Tab> : null}
        {showGoods ? <Tab active={tab === "lots"} onClick={() => setTab("lots")}>แกะกล่องลงวันหมดอายุ</Tab> : null}
        {showPayout ? <Tab active={tab === "pay"} onClick={() => setTab("pay")}>คิวโอนคืนพนักงาน</Tab> : null}
      </div>
      {tab === "scan" && showGoods ? <ScanTab branches={branches} items={items} brand={brand} preferredBranch={scope} setMessage={setMessage} slipDraft={activeSlipDraft} bankAccounts={bankAccounts} /> : null}
      {tab === "manual" && showGoods ? <ManualReceive branches={branches} items={items} brandLock={brand} revealCost={revealCost} branchCode={scope} setMessage={setMessage} slipDraft={activeSlipDraft} bankAccounts={bankAccounts} /> : null}
      {tab === "lots" && showGoods ? <ExpiryPanel pending={pendingView} lots={lotView} brandLock={brand} /> : null}
      {tab === "pay" && showPayout ? <PayoutQueue payouts={payoutView} setMessage={setMessage} bankAccounts={bankAccounts} branches={branches} /> : null}
      <WriteOffButton branch={scope || branches[0]?.branch_code || ""} workDate={new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date())} actorSource="desktop" brand={brand} staffName="" locations={[]} />
      <VendorClaimPanel brand={brand} />
    </div>
  );
}

function ScanTab({
  branches,
  items,
  brand,
  preferredBranch = "",
  setMessage,
  slipDraft = null,
  bankAccounts = [],
}: {
  branches: FnbBranchOption[];
  items: Pick<FnbItemRow, "id" | "short_code" | "name_th" | "default_purchase_uom" | "recipe_per_purchase_uom">[];
  brand: FnbBrandCode;
  preferredBranch?: string;
  setMessage: (message: string) => void;
  slipDraft?: LinePaymentSlipDraftRow | null;
  bankAccounts?: FnbBankChoice[];
}) {
  const [rows, setRows] = useState<FnbVendorSheetRow[]>([]);
  const [branch, setBranch] = useState(preferredBranch || branches[0]?.branch_code || "");
  useEffect(() => {
    if (preferredBranch && branches.some((item) => item.branch_code === preferredBranch)) setBranch(preferredBranch);
  }, [preferredBranch, branches]);
  useEffect(() => {
    const next = branchForBrand(branches, brand, branch);
    if (next && next !== branch) setBranch(next);
  }, [brand, branches, branch]);
  const [vendor, setVendor] = useState(slipDraft?.matched_vendor_name || slipDraft?.vendor_hint || "");
  const [busy, setBusy] = useState(false);
  const [, start] = useTransition();
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); const file = event.dataTransfer.files?.[0]; if (file) read(file); }}>
      <p className="text-sm text-slate-600">วางรูปบิลหรือไฟล์ Excel เช่น 19 店 - SuperDan</p>
      <input type="file" accept="image/*,.pdf,.xlsx,.xls" onChange={(event) => { const file = event.target.files?.[0]; if (file) read(file); }} />
      <BranchPayBar branches={branches} banks={bankAccounts} branchCode={branch} />
      <div className="grid gap-2 md:grid-cols-2">
        <select className={field} value={branch} onChange={(event) => setBranch(event.target.value)}>{branches.map((item) => <option key={item.branch_code} value={item.branch_code}>{item.branch_code}</option>)}</select>
        <input className={field} value={vendor} placeholder="ผู้ขาย" onChange={(event) => setVendor(event.target.value)} />
      </div>
      {rows.map((row, index) => (
        <div key={`${row.external_code}-${index}`} className="grid gap-2 text-sm md:grid-cols-4">
          <p>{row.external_code || row.raw_desc}</p>
          <p>{row.item_name ?? "ยังไม่จับคู่"} · {row.received_qty} {row.received_uom}</p>
          <p>{row.unit_price.toFixed(2)}</p>
        </div>
      ))}
      <SaveButton busy={busy} onClick={() => {
        const body = new FormData();
        body.set("receiving_branch_code", branch);
        stampBranchPay(body, branches, bankAccounts, branch);
        body.set("actor_source", "desktop");
        body.set("vendor_name", vendor);
        if (slipDraft?.slip_image_urls.length) body.set("photo_urls", slipDraft.slip_image_urls.join("|"));
        body.set("reveal_cost", "true");
        body.set("lines_json", JSON.stringify(rows.filter((row) => row.item_id).map((row) => ({
          item_id: row.item_id,
          raw_desc: row.raw_desc,
          raw_code: row.raw_code,
          received_qty: row.received_qty || 1,
          received_uom: row.received_uom,
          unit_price: row.unit_price,
          line_vat_mode: "EX_VAT",
        }))));
        setBusy(true);
        start(async () => {
          const saved = await submitBlindGoodsReceiptAction(body);
          setBusy(false);
          if (saved.error) { toast.error(saved.error); setMessage(saved.error); }
          else {
            if (slipDraft?.id && saved.data.gr_no) {
              const closed = await markLineSlipDraftCompletedAction({ draftId: slipDraft.id, documentId: "", docNo: saved.data.gr_no });
              if (closed.error) toast.error(closed.error);
            }
            toast.success(`บันทึกรับวัตถุดิบเข้าคลัง ${saved.data.gr_no} แล้ว`);
            setMessage(`บันทึก ${saved.data.gr_no} แล้ว รายการที่ต้องคุมวันหมดอายุจะไปรอแกะกล่อง`);
          }
        });
      }}>บันทึกรับวัตถุดิบเข้าคลัง</SaveButton>
    </section>
  );

  function read(file: File) {
    setBusy(true);
    start(async () => {
      const image = file.type.startsWith("image/") ? new File([await compressToWebpBlob(file)], "bill.jpg", { type: "image/jpeg" }) : file;
      const body = new FormData();
      body.set("file", image);
      body.set("brand_lock", brand);
      if (file.name.toLowerCase().endsWith(".xlsx") || file.name.toLowerCase().endsWith(".xls")) {
        const parsed = await previewVendorSheetAction(body);
        setRows(parsed.data.rows);
        if (parsed.data.branch_code) setBranch(parsed.data.branch_code);
        setBusy(false);
        if (parsed.error) { toast.error(parsed.error); setMessage(parsed.error); }
        else toast.success(`อ่านได้ ${parsed.data.rows.length} รายการ`);
        return;
      }
      const parsed = await parseFnbBillImageAction(body);
      setVendor(parsed.data.vendor_name);
      setRows(parsed.data.lines.map((line) => {
        const item = items.find((candidate) => candidate.name_th.includes(line.name) || line.name.includes(candidate.short_code));
        return {
          raw_code: "",
          raw_desc: line.name,
          received_qty: line.qty,
          received_uom: line.uom || item?.default_purchase_uom || "",
          unit_price: line.price,
          external_code: item?.short_code ?? "",
          item_id: item?.id ?? null,
          item_name: item?.name_th ?? null,
        };
      }));
      setBusy(false);
      if (parsed.error) { toast.error(parsed.error); setMessage(parsed.error); }
      else toast.success(`อ่านบิลได้ ${parsed.data.lines.length} รายการ`);
    });
  }
}

export function ManualReceive({
  branches,
  items,
  brandLock,
  revealCost,
  actorSource = "desktop",
  setMessage,
  branchCode = "",
  onSwitchToInternalMove,
  onViewStock,
  slipDraft = null,
  bankAccounts = [],
}: {
  branches: FnbBranchOption[];
  items: (Pick<FnbItemRow, "id" | "short_code" | "name_th" | "default_purchase_uom" | "recipe_per_purchase_uom" | "allow_decimal_count_qty" | "count_uom" | "is_catch_weight_produce" | "piece_uom_label" | "avg_gross_grams_per_piece" | "prep_yield_pct" | "requires_expiry_tracking" | "default_date_stamp_mode" | "shelf_life_value" | "shelf_life_unit" | "item_category"> & { allow_direct_front_receive?: boolean; recipe_per_count_uom?: number; has_carton_uom?: boolean; packs_per_carton?: number; carton_uom_label?: string })[];
  brandLock: FnbBrandCode | null;
  revealCost: boolean;
  actorSource?: "desktop" | "liff";
  setMessage?: (message: string) => void;
  branchCode?: string;
  onSwitchToInternalMove?: () => void;
  onViewStock?: () => void;
  slipDraft?: LinePaymentSlipDraftRow | null;
  bankAccounts?: FnbBankChoice[];
}) {
  const blankLine = { item_id: items[0]?.id ?? "", qty: "", uom: items[0]?.default_purchase_uom ?? "", mode: "PIECE" as "WEIGHT" | "PIECE", pieces: "", grams: "", gramUnit: (items[0]?.is_catch_weight_produce === true ? "g" : "kg") as "g" | "kg", sampleCount: "5", sampleGrams: "", lots: [] as ExpiryLotDraft[], storeSlot: "BACKROOM" as StoreSlot, split: false, splitQty: "", splitSlot: "WAREHOUSE" as SplitSlot, slotTouched: false };
  const [lines, setLines] = useState([blankLine]);
  const [receiveBranch, setReceiveBranch] = useState(branchCode || branches[0]?.branch_code || "");
  const [query, setQuery] = useState("");
  const [zones, setZones] = useState<{ locationCode: string; locationNameTh: string; isDefaultGrTarget: boolean; zoneType: string }[]>([]);
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  const [photoUrls, setPhotoUrls] = useState<string[]>(slipDraft?.slip_image_urls ?? []);
  const [savedGr, setSavedGr] = useState("");
  const [, start] = useTransition();
  const draftDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const skipDraftWrite = useRef(true);
  const visible = items.filter((item) => itemMatches(query, item));
  const visibleKey = visible.map((item) => item.id).join("|");
  useEffect(() => {
    if (!query.trim() || visible.length === 0) return;
    const next = visible[0];
    setLines((current) => {
      if (current.length !== 1) return current;
      const line = current[0];
      if (line.qty || visible.some((item) => item.id === line.item_id)) return current;
      return [{ ...line, item_id: next.id, uom: next.default_purchase_uom || line.uom, ...(next.is_catch_weight_produce === true ? { mode: "PIECE" as const, sampleCount: line.sampleCount || "5", gramUnit: "g" as const } : {}) }];
    });
  }, [query, visibleKey]);
  useEffect(() => {
    if (!receiveBranch) return;
    const draft = readSectionDraft(receiveBranch, draftDay, "GOODS_RECEIPT");
    const stored = draft.photos ? draft.photos.split("|").filter(Boolean) : [];
    const seeded = [...stored];
    for (const url of slipDraft?.slip_image_urls ?? []) if (!seeded.includes(url)) seeded.push(url);
    if (seeded.length) setPhotoUrls(seeded);
    if (draft.lines) {
      try {
        const parsed = JSON.parse(draft.lines) as typeof lines;
        if (Array.isArray(parsed) && parsed.length > 0) setLines(parsed.map((row) => ({ ...blankLine, ...row, sampleCount: row.sampleCount || "5", sampleGrams: row.sampleGrams || "" })));
      } catch { /* keep the blank line */ }
    }
  }, [receiveBranch, draftDay]);
  useEffect(() => {
    if (!receiveBranch) return;
    if (skipDraftWrite.current) { skipDraftWrite.current = false; return; }
    writeSectionDraft(receiveBranch, draftDay, "GOODS_RECEIPT", { photos: photoUrls.join("|"), lines: JSON.stringify(lines) });
  }, [receiveBranch, draftDay, photoUrls, lines]);
  useEffect(() => {
    if (branchCode && branches.some((item) => item.branch_code === branchCode)) setReceiveBranch(branchCode);
  }, [branchCode, branches]);
  useEffect(() => {
    const branch = receiveBranch || branches[0]?.branch_code;
    if (!branch) return;
    void listBranchZonesAction(branch).then((loaded) => {
      const next = loaded.data.map((row) => ({ locationCode: row.locationCode, locationNameTh: row.locationNameTh, isDefaultGrTarget: row.isDefaultGrTarget, zoneType: row.zoneType }));
      setZones(next);
      const chosen = next.find((row) => /หลังร้าน|BACKROOM|ZONE_2/i.test(`${row.locationNameTh} ${row.locationCode}`))?.locationCode ?? next.find((row) => row.isDefaultGrTarget)?.locationCode ?? next[0]?.locationCode ?? "";
      setLocation(chosen);
      const slot = storeSlotOf(next.find((row) => row.locationCode === chosen)?.zoneType || "BACKROOM");
      const hasSubStock = next.some((row) => row.zoneType === "SUB_STOCK");
      setLines((current) => current.map((row) => row.slotTouched ? row : { ...row, storeSlot: slot, splitSlot: defaultSplitSlot(slot, hasSubStock) }));
    });
  }, [branches, receiveBranch]);
  return (
    <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={(event) => {
      event.preventDefault();
      const formElement = event.currentTarget;
      const form = new FormData(formElement);
      form.set("brand_lock", brandLock ?? "");
      form.set("actor_source", actorSource);
      form.set("reveal_cost", revealCost ? "true" : "false");
      const catchMissing = lines.find((line) => {
        const item = items.find((row) => row.id === line.item_id);
        return item?.is_catch_weight_produce === true && Math.trunc(Number(line.pieces) || 0) <= 0;
      });
      if (catchMissing) {
        const item = items.find((row) => row.id === catchMissing.item_id);
        toast.error(`นับจำนวน${produceProfile(item).label}จริงในล็อตนี้`);
        return;
      }
      const weightMissing = lines.find((line) => {
        const item = items.find((row) => row.id === line.item_id);
        return item?.is_catch_weight_produce === true && line.mode === "WEIGHT" && Number(line.qty) <= 0;
      });
      if (weightMissing) {
        toast.error("กรอกจำนวนลัง/กก. หรือสลับปุ่มด้านบนเป็น 'นับรายลูก + สุ่มชั่งตัวอย่าง'");
        return;
      }
      const badLot = lines.find((line) => line.lots.some((lot) => Boolean(lot.mfg_date || lot.stamp_raw || lot.expiry_date) && !resolvedExpiry(lot)));
      if (badLot) {
        toast.error("กรุณาตรวจสอบวันที่ผลิต/วันหมดอายุของล็อตให้ถูกต้องก่อนบันทึกรับของ");
        return;
      }
      const readyLines = lines.map((line) => {
        const item = items.find((row) => row.id === line.item_id);
        const profile = produceProfile(item);
        const received = profile.enabled && line.mode === "PIECE" ? Math.trunc(Number(line.pieces) || 0) : Number(line.qty) || 0;
        const dated = line.lots.filter((lot) => resolvedExpiry(lot));
        if (dated.length === 1 && Number(dated[0].qty) <= 0 && received > 0) {
          return { ...line, lots: line.lots.map((lot) => lot === dated[0] ? { ...lot, qty: String(received) } : lot) };
        }
        return line;
      });
      form.set("lines_json", JSON.stringify(readyLines.map((line) => {
        const item = items.find((row) => row.id === line.item_id);
        const profile = produceProfile(item);
        const typedGrams = Number(line.grams) > 0 ? (line.gramUnit === "kg" ? Number(line.grams) * 1000 : Number(line.grams)) : 0;
        const weighed = sampleWeigh(line, profile.avg);
        return {
          item_id: line.item_id,
          raw_desc: item ? `${item.short_code} ${item.name_th}` : "",
          received_qty: profile.enabled && line.mode === "PIECE" ? Math.trunc(Number(line.pieces) || 0) : Number(line.qty) || 0,
          received_uom: profile.enabled && line.mode === "PIECE" ? profile.label : (line.uom || item?.default_purchase_uom || "ชิ้น"),
          recipe_qty_per_unit: resolveLineRecipeQtyPerUnit(item, line.uom),
          unit_price: 0,
          receive_mode: profile.enabled ? line.mode : "",
          actual_piece_count: profile.enabled ? Math.trunc(Number(line.pieces) || 0) : 0,
          weight_grams: profile.enabled && line.mode === "PIECE" ? weighed.totalGrams : (profile.enabled ? typedGrams : 0),
          store_slot: line.storeSlot || "BACKROOM",
          split_slot: line.split ? line.splitSlot : "",
          split_qty: line.split ? Number(line.splitQty) || 0 : 0,
          expiry_lots: line.lots.map((lot) => ({
            entry_mode: lot.entry_mode,
            mfg_date: resolvedMfgDate(lot) || lot.mfg_date || "",
            shelf_life_value: Number(lot.shelf_life_value) || 0,
            shelf_life_unit: lot.shelf_life_unit,
            expiry_date: resolvedExpiry(lot) || lot.expiry_date || "",
            qty: Number(lot.qty) || 0,
          })),
        };
      })));
      form.set("receiving_branch_code", receiveBranch || branchCode || branches[0]?.branch_code || "");
      stampBranchPay(form, branches, bankAccounts, receiveBranch || branchCode || branches[0]?.branch_code || "");
      form.set("target_location_code", location);
      setBusy(true);
      start(async () => {
        const saved = await submitBlindGoodsReceiptAction(form);
        setBusy(false);
        if (saved.error) { toast.error(saved.error); setMessage?.(saved.error); }
        else {
          clearSectionDraft(receiveBranch, draftDay, "GOODS_RECEIPT");
          setLines([{ ...blankLine, item_id: items[0]?.id ?? "", uom: items[0]?.default_purchase_uom ?? "" }]);
          setPhotoUrls([]);
          if (slipDraft?.id && saved.data.gr_no) {
            const closed = await markLineSlipDraftCompletedAction({ draftId: slipDraft.id, documentId: "", docNo: saved.data.gr_no });
            if (closed.error) toast.error(closed.error);
          }
          setSavedGr(saved.data.gr_no);
          formElement.reset();
          toast.success(`รับของ ${saved.data.gr_no} เข้าคลังแล้ว`);
          setMessage?.(`รับของ ${saved.data.gr_no} แล้ว`);
        }
      });
    }}>
      {actorSource === "liff" ? (
        <div className="space-y-2 rounded-lg bg-sky-100 px-3 py-2 text-sm text-sky-950">
          <p>🚛 หน้านี้สำหรับรับสินค้าที่มาส่งใหม่เข้าสาขา (จากรถขนส่ง / ซัพพลายเออร์) — หากต้องการเบิกย้ายของที่มีอยู่แล้วในร้าน (เช่น ชั้น 2 -&gt; หลังร้าน หรือ หลังร้าน -&gt; เติมตู้โชว์หน้าร้าน) กดปุ่มด้านล่าง</p>
          {onSwitchToInternalMove ? <button type="button" className="rounded-lg bg-sky-800 px-3 py-2 text-sm font-semibold text-white" onClick={onSwitchToInternalMove}>ไปหน้าเบิกย้ายคลังในร้าน</button> : null}
        </div>
      ) : null}
      {savedGr ? (
        <div className="space-y-2 rounded-xl bg-emerald-50 px-3 py-3 text-sm text-emerald-950 ring-1 ring-emerald-200">
          <p className="font-semibold">✅ บันทึกรับของ {savedGr} เข้าคลังเรียบร้อยแล้ว</p>
          {onViewStock ? <button type="button" className="rounded-md bg-emerald-800 px-3 py-2 text-sm font-semibold text-white" onClick={onViewStock}>[ 📦 กดดูยอดสต็อกในคลังตอนนี้ ]</button> : null}
        </div>
      ) : null}
      <h2 className="font-semibold">รับวัตถุดิบเข้าด่วน</h2>
      <div className="grid gap-2 md:grid-cols-2">
        <BranchPayBar branches={branches} banks={bankAccounts} branchCode={receiveBranch} />
        <select className={field} name="receiving_branch_code" value={receiveBranch} disabled={branches.length <= 1} onChange={(event) => setReceiveBranch(event.target.value)}>{branches.map((branch) => <option key={branch.branch_code} value={branch.branch_code}>{branch.branch_code} {branch.branch_name_th}</option>)}</select>
        <select className={field} name="target_location_code" value={location} onChange={(event) => {
          const nextLocation = event.target.value;
          setLocation(nextLocation);
          const slot = storeSlotOf(zones.find((zone) => zone.locationCode === nextLocation)?.zoneType || "BACKROOM");
          const hasSubStock = zones.some((zone) => zone.zoneType === "SUB_STOCK");
          setLines((current) => current.map((row) => row.slotTouched ? row : { ...row, storeSlot: slot, splitSlot: defaultSplitSlot(slot, hasSubStock) }));
        }}>{zones.map((zone) => <option key={zone.locationCode} value={zone.locationCode}>รับเข้าเก็บที่ {zone.locationNameTh}</option>)}</select>
        <input className={`${field} md:col-span-2`} value={query} placeholder="ค้นรหัสย่อ รหัสเรียก หรือชื่อสินค้า" onChange={(event) => setQuery(event.target.value)} />
        <input className={field} name="vendor_name" placeholder="ผู้ขาย" defaultValue={slipDraft?.matched_vendor_name || slipDraft?.vendor_hint || ""} />
      </div>
      {lines.map((line, index) => {
        const item = items.find((row) => row.id === line.item_id);
        const profile = produceProfile(item);
        const weighed = sampleWeigh(line, profile.avg);
        const pieceCount = weighed.pieceCount;
        const sampleN = weighed.sampleN;
        const rawSampleG = weighed.rawSampleG;
        const totalGrams = !profile.enabled ? 0 : line.mode === "PIECE"
          ? weighed.totalGrams
          : (line.uom === "กก." || line.uom.toLowerCase() === "kg" ? (Number(line.qty) || 0) * 1000 : (Number(line.qty) || 0) * (item?.recipe_per_purchase_uom || 1000));
        const choices = visible.some((row) => row.id === line.item_id) ? visible : items.filter((row) => row.id === line.item_id).concat(visible);
        const hasSubStock = zones.some((zone) => zone.zoneType === "SUB_STOCK");
        const splitChoices = (["SUB_STOCK", "BACKROOM", "WAREHOUSE"] as SplitSlot[]).filter((slot) => slot !== line.storeSlot && zones.some((zone) => zone.zoneType === slot));
        return (
          <div key={index} className="space-y-2 rounded-lg bg-slate-50 p-3">
            <select className={field} value={line.item_id} onChange={(event) => setLines((current) => current.map((row, rowIndex) => {
              if (rowIndex !== index) return row;
              const nextItem = items.find((candidate) => candidate.id === event.target.value);
              return { ...row, item_id: event.target.value, uom: nextItem?.default_purchase_uom ?? row.uom, ...(nextItem?.is_catch_weight_produce === true ? { mode: "PIECE" as const, sampleCount: row.sampleCount || "5", gramUnit: "g" as const } : {}) };
            }))}>{choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.short_code} {choice.name_th}</option>)}</select>
            {profile.enabled ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2 text-sm">
                  <button type="button" className={`rounded-full px-3 py-2 ${line.mode === "PIECE" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, mode: "PIECE", sampleCount: row.sampleCount || "5", gramUnit: "g" } : row))}>🔢 นับรายลูก + สุ่มชั่งตัวอย่าง (ตาชั่งบาร์ ≤ 3 กก.)</button>
                  <button type="button" className={`rounded-full px-3 py-2 ${line.mode === "WEIGHT" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, mode: "WEIGHT" } : row))}>📦 ซื้อยกลัง / ทราบน้ำหนัก กก. ตามบิล</button>
                </div>
                {line.mode === "WEIGHT" ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="text-sm">จำนวนลัง/กก. ที่รับเข้า
                      <span className="mt-1 flex items-center gap-2"><FnbQtyInput allowDecimal value={line.qty} onChange={(value) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, qty: value } : row))} /><select className="h-10 rounded-md border px-2 text-sm" value={line.uom || "กก."} onChange={(event) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, uom: event.target.value } : row))}><option value={item?.default_purchase_uom || "ลัง"}>{item?.default_purchase_uom || "ลัง"}</option><option value="กก.">กก.</option></select></span>
                    </label>
                    <label className="text-sm">🔢 นับจำนวน{profile.label}จริงในลัง/ถุงนี้ *
                      <span className="mt-1 flex items-center gap-2"><FnbQtyInput className="h-10 w-24" min={1} value={line.pieces} onChange={(value) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, pieces: value } : row))} /><strong>{profile.label}</strong></span>
                    </label>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block text-sm">🔢 จำนวน{profile.label}ที่รับเข้าทั้งหมด *
                      <span className="mt-1 flex items-center gap-2"><FnbQtyInput className="h-10 w-24" min={1} value={line.pieces} onChange={(value) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, pieces: value } : row))} /><strong>{profile.label}</strong></span>
                    </label>
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                      <p className="text-sm font-semibold">⚖️ สุ่มชั่งตัวอย่างบนตาชั่งดิจิทัลหน้าบาร์ (กด Tare ตัดน้ำหนักภาชนะก่อนชั่ง)</p>
                      <div className="flex flex-wrap gap-2 text-sm">
                        <button type="button" className={`rounded-full px-3 py-2 ${line.sampleCount === "5" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, sampleCount: "5" } : row))}>สุ่มชั่ง 5 {profile.label} (แนะนำ)</button>
                        <button type="button" className={`rounded-full px-3 py-2 ${line.sampleCount === "3" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, sampleCount: "3" } : row))}>สุ่มชั่ง 3 {profile.label}</button>
                        <button type="button" className={`rounded-full px-3 py-2 ${line.sampleCount === "1" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, sampleCount: "1" } : row))}>สุ่มชั่ง 1 {profile.label}</button>
                        <button type="button" className={`rounded-full px-3 py-2 ${line.sampleCount === "ALL" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, sampleCount: "ALL" } : row))}>ชั่งรวมทั้งถุง</button>
                      </div>
                      <label className="block text-sm">น้ำหนักที่ชั่งได้จาก {line.sampleCount === "ALL" ? `ทั้งหมด ${pieceCount || 0}` : `${sampleN}`} {profile.label} (หน่วย: กรัม g — เว้นว่างได้ถ้าไม่มีตาชั่ง)
                        <span className="mt-1 flex items-center gap-2"><FnbQtyInput allowDecimal value={line.sampleGrams} unit="g" onChange={(value) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, sampleGrams: value, gramUnit: "g" } : row))} /></span>
                      </label>
                    </div>
                    {pieceCount > 0 && rawSampleG > 0 ? <p className="text-sm font-semibold text-emerald-800">✅ เฉลี่ยลูกละ {(totalGrams / pieceCount).toFixed(1)} g/{profile.label} ➡️ คิดเป็นน้ำหนักรับเข้ารวม {pieceCount} {profile.label} = {Math.round(totalGrams).toLocaleString("th-TH")} g ({(totalGrams / 1000).toFixed(2)} กก.)</p> : null}
                    {pieceCount > 0 && rawSampleG <= 0 ? <p className="text-sm text-slate-700">ℹ️ ไม่ได้ระบุน้ำหนักชั่ง — ระบบใช้ค่าเฉลี่ยมาตรฐาน {profile.avg} g/{profile.label} (รวม {(pieceCount * profile.avg / 1000).toFixed(2)} กก.)</p> : null}
                    {rawSampleG > 3200 ? <p className="rounded-md bg-yellow-50 px-2 py-1 text-sm text-yellow-950">💡 น้ำหนักที่กรอกเกิน 3,000 g กรุณาเช็กว่ากรอกเป็นหน่วยกรัม (g) ถูกต้องแล้ว</p> : null}
                    {pieceCount > 0 && rawSampleG > 0 && (totalGrams / pieceCount < 55 || totalGrams / pieceCount > 220) ? <p className="rounded-md bg-yellow-50 px-2 py-1 text-sm text-yellow-950">💡 น้ำหนักเฉลี่ย {(totalGrams / pieceCount).toFixed(0)} g/{profile.label} ต่างจากขนาดปกติ (60–200 g) กรุณาเช็กว่ากด Tare ตัดน้ำหนักภาชนะแล้ว และเลือกจำนวนลูกที่สุ่มชั่งตรงกัน</p> : null}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid gap-2 md:grid-cols-2">
                <FnbQtyInput value={line.qty} unit={item?.default_purchase_uom || "ชิ้น"} allowDecimal={item?.allow_decimal_count_qty === true} onChange={(value) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, qty: value } : row))} />
                <input className={field} placeholder="หน่วยรับ เช่น แกลลอน" value={line.uom} onChange={(event) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, uom: event.target.value } : row))} />
              </div>
            )}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2 text-sm">
                {hasSubStock ? <button type="button" className={`rounded-full px-3 py-1 ${line.storeSlot === "SUB_STOCK" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, storeSlot: "SUB_STOCK", splitSlot: defaultSplitSlot("SUB_STOCK", hasSubStock), slotTouched: true } : row))}>🧊 ใต้เคาน์เตอร์</button> : null}
                <button type="button" className={`rounded-full px-3 py-1 ${line.storeSlot === "BACKROOM" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, storeSlot: "BACKROOM", splitSlot: defaultSplitSlot("BACKROOM", hasSubStock), slotTouched: true } : row))}>📦 2. หลังร้าน</button>
                <button type="button" className={`rounded-full px-3 py-1 ${line.storeSlot === "WAREHOUSE" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, storeSlot: "WAREHOUSE", splitSlot: defaultSplitSlot("WAREHOUSE", hasSubStock), slotTouched: true } : row))}>🏢 3. ชั้น 2 / โกดัง</button>
                {item?.allow_direct_front_receive === true || item?.short_code === "LEM" || item?.item_category === "ICE_CREAM" ? <button type="button" className={`rounded-full px-3 py-1 ${line.storeSlot === "FRONT_DISPLAY" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, storeSlot: "FRONT_DISPLAY", splitSlot: defaultSplitSlot("FRONT_DISPLAY", hasSubStock), slotTouched: true } : row))}>🏪 1. หน้าบาร์ / ตู้โชว์</button> : null}
                <button type="button" className={`rounded-full px-3 py-1 ${line.split ? "bg-amber-700 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, split: !row.split, splitSlot: defaultSplitSlot(row.storeSlot, hasSubStock), slotTouched: true } : row))}>➗ แบ่งเก็บ 2 จุด</button>
              </div>
              {line.split ? (
                <div className="space-y-1 text-sm">
                  <div className="flex flex-wrap gap-2">
                    {splitChoices.map((slot) => <button key={slot} type="button" className={`rounded-full px-3 py-1 ${line.splitSlot === slot ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, splitSlot: slot, slotTouched: true } : row))}>{slot === "SUB_STOCK" ? "🧊 ใต้เคาน์เตอร์" : slot === "WAREHOUSE" ? "🏢 ชั้น 2 / โกดัง" : "📦 หลังร้าน"}</button>)}
                  </div>
                  <label className="flex items-center gap-2">จำนวนที่แบ่งไปอีกจุด <FnbQtyInput value={line.splitQty} onChange={(value) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, splitQty: value } : row))} /></label>
                  <p className="font-semibold text-slate-800">เก็บที่ {storeSlotLabel(line.storeSlot)} {Math.max(0, (profile.enabled ? pieceCount : Number(line.qty) || 0) - (Number(line.splitQty) || 0))} {profile.enabled ? profile.label : (line.uom || item?.count_uom || "หน่วย")} + แบ่งเก็บที่ {storeSlotLabel(line.splitSlot)} {Number(line.splitQty) || 0} {profile.enabled ? profile.label : (line.uom || item?.count_uom || "หน่วย")}</p>
                </div>
              ) : null}
            </div>
            {item?.requires_expiry_tracking ? (
              <MfdExpiryLotEditor
                lots={line.lots}
                countUom={profile.enabled ? profile.label : (line.uom || item.count_uom || "ชิ้น")}
                allowDecimal={item.allow_decimal_count_qty}
                expectedQty={profile.enabled ? pieceCount : Number(line.qty) || 0}
                defaults={{ mode: item.default_date_stamp_mode, shelfLifeValue: item.shelf_life_value, shelfLifeUnit: item.shelf_life_unit }}
                onChange={(lots) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, lots } : row))}
              />
            ) : null}
          </div>
        );
      })}
      <button type="button" className="text-sm text-red-700" onClick={() => setLines((current) => [...current, { ...blankLine, item_id: items[0]?.id ?? "", uom: items[0]?.default_purchase_uom ?? "", storeSlot: storeSlotOf(zones.find((zone) => zone.locationCode === location)?.zoneType || "BACKROOM"), splitSlot: defaultSplitSlot(storeSlotOf(zones.find((zone) => zone.locationCode === location)?.zoneType || "BACKROOM"), zones.some((zone) => zone.zoneType === "SUB_STOCK")) }])}>เพิ่มรายการ</button>
      <label className="block rounded-lg border border-dashed p-3 text-sm" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); }}>รูปของที่มาส่ง<input className="mt-2 block text-base" name="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => {
        const files = [...(event.target.files ?? [])];
        event.target.value = "";
        void (async () => {
          for (const file of files) {
            const blob = file.type.startsWith("image/") ? await compressToWebpBlob(file) : file;
            const body = new FormData();
            body.set("file", new File([blob], file.type.startsWith("image/") ? "photo.jpg" : file.name, { type: file.type.startsWith("image/") ? "image/jpeg" : file.type }));
            body.set("branchCode", receiveBranch);
            const data = await fetch("/api/fnb/upload-photo", { method: "POST", body }).then((response) => response.json()) as { publicUrl?: string };
            if (data.publicUrl) setPhotoUrls((current) => [...current, data.publicUrl!]);
          }
        })();
      }} /></label>
      <input type="hidden" name="photo_urls" value={photoUrls.join("|")} />
      {photoUrls.length > 0 ? <p className="text-xs text-emerald-800">☁️ บันทึกรูปรับของไว้แล้ว {photoUrls.length} รูป</p> : null}
      <SaveButton busy={busy}>บันทึกรับของ</SaveButton>
    </form>
  );
}

export function ExpiryPanel({ pending, lots, brandLock, actorSource = "desktop" }: { pending: FnbUnpackLine[]; lots: FnbExpiryLotRow[]; brandLock: FnbBrandCode | null; actorSource?: "desktop" | "liff" }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, start] = useTransition();
  const line = pending.find((row) => row.id === openId) ?? null;
  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-xl border bg-white p-4">
        <h2 className="font-semibold">รอแกะกล่องระบุวันหมดอายุ</h2>
        {pending.map((row) => {
          const remain = row.received_qty - row.allocated_lot_qty;
          return (
            <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 p-3 text-sm">
              <p>{row.short_code} {row.name_th} · รับมา {row.received_qty} {row.received_uom} · ระบุแล้ว {row.allocated_lot_qty} · ค้างระบุ {remain} {row.received_uom}</p>
              <button type="button" className="rounded-md border px-3 py-1" onClick={() => setOpenId(row.id)}>แยกล็อตวันหมดอายุ</button>
            </div>
          );
        })}
        {line ? <LotSplitter line={line} brandLock={brandLock} busy={busy} onSave={(lotsToSave) => {
          setBusy(true);
          start(async () => {
            const saved = await saveExpiryLotsAction({ gr_line_id: line.id, staff_name: "", actor_source: actorSource, brand_lock: brandLock, lots: lotsToSave });
            setBusy(false);
            if (saved.error) toast.error(saved.error);
            else { toast.success("บันทึกล็อตวันหมดอายุแล้ว"); setOpenId(null); }
          });
        }} /> : null}
      </section>
      <section className="space-y-2 rounded-xl border bg-white p-4">
        <h2 className="font-semibold">แผนการหยิบใช้วัตถุดิบ หมดอายุก่อนใช้ก่อน</h2>
        {lots.map((lot) => {
          const days = Math.ceil((new Date(`${lot.expiry_date}T00:00:00+07:00`).getTime() - Date.now()) / 86400000);
          const badge = days <= 7 ? "ใช้ก่อนด่วน" : days <= 30 ? "ใกล้ครบกำหนด" : "ปกติ";
          return (
            <div key={lot.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p>{lot.short_code} {lot.name_th} · คงเหลือ {lot.remaining_pack_qty} {lot.pack_uom} · หมดอายุ {actorSource === "liff" ? lot.expiry_date : formatFnbDateTH(lot.expiry_date)} · {badge} เหลือ {days} วัน</p>
              <button type="button" className="rounded-md border px-3 py-1" disabled={busy} onClick={() => {
                setBusy(true);
                start(async () => {
                  const saved = await depleteExpiryLotAction(lot.id);
                  setBusy(false);
                  if (saved.error) toast.error(saved.error);
                  else toast.success("ตัดล็อตที่ใช้หมดแล้ว");
                });
              }}>ตัดล็อตเมื่อใช้หมดแล้ว</button>
            </div>
          );
        })}
      </section>
    </div>
  );
}

function LotSplitter({
  line,
  busy,
  onSave,
}: {
  line: FnbUnpackLine;
  brandLock: FnbBrandCode | null;
  busy: boolean;
  onSave: (lots: { pack_qty: number; mfg_date: string; expiry_date: string; shelf_life_months: number | null }[]) => void;
}) {
  const remain = line.received_qty - line.allocated_lot_qty;
  const [rows, setRows] = useState([{ qty: String(remain), mfg: "", expiry: "" }]);
  const months = line.shelf_life_months ?? 12;
  return (
    <form className="space-y-2 rounded-lg border border-red-100 p-3" onSubmit={(event) => {
      event.preventDefault();
      onSave(rows.map((row) => ({ pack_qty: Number(row.qty) || 0, mfg_date: row.mfg, expiry_date: row.expiry, shelf_life_months: line.shelf_life_months })));
    }}>
      <p className="text-sm">อายุเก็บรักษาตามมาตรฐาน: {months} เดือน นับจากวันผลิต</p>
      {rows.map((row, index) => (
        <div key={index} className="grid gap-2 md:grid-cols-3">
          <input className={field} type="number" step="0.01" value={row.qty} onChange={(event) => setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, qty: event.target.value } : item))} />
          <input className={field} type="date" value={row.mfg} onChange={(event) => {
            const mfg = event.target.value;
            const expiry = mfg ? addMonths(mfg, months) : row.expiry;
            setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, mfg, expiry } : item));
          }} />
          <input className={field} type="date" value={row.expiry} onChange={(event) => setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, expiry: event.target.value } : item))} />
        </div>
      ))}
      <button type="button" className="text-sm text-red-700" onClick={() => {
        const used = rows.reduce((sum, row) => sum + (Number(row.qty) || 0), 0);
        setRows((current) => [...current, { qty: String(Math.max(remain - used, 0)), mfg: "", expiry: "" }]);
      }}>เพิ่มล็อต</button>
      <SaveButton busy={busy}>บันทึกล็อต</SaveButton>
    </form>
  );
}

function PayoutQueue({ payouts, setMessage, bankAccounts, branches }: { payouts: FnbReimbursementRow[]; setMessage: (message: string) => void; bankAccounts: FnbBankChoice[]; branches: FnbBranchOption[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [bankId, setBankId] = useState("");
  const [busy, setBusy] = useState(false);
  const [, start] = useTransition();
  const pickedBranch = payouts.find((row) => picked.includes(row.id))?.branch_code || "";
  useEffect(() => {
    const match = branchPay(branches, bankAccounts, pickedBranch).bank;
    if (match) setBankId(match.id);
  }, [pickedBranch, bankAccounts, branches]);
  return (
    <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={(event) => {
      event.preventDefault();
      const body = new FormData(event.currentTarget);
      body.set("ids", picked.join(","));
      if (bankId) body.set("paid_from_bank_account_id", bankId);
      setBusy(true);
      start(async () => {
        const saved = await markReimbursementsPaidAction(body);
        setBusy(false);
        if (saved.error) { toast.error(saved.error); setMessage(saved.error); }
        else { toast.success(`โอนแล้ว ${saved.data.paid} รายการ`); setMessage(`โอนแล้ว ${saved.data.paid} รายการ`); }
      });
    }}>
      <h2 className="font-semibold">คิวโอนคืน 7-Eleven 15 บาท และเบิกซื้อด่วน</h2>
      {payouts.map((row) => <label key={row.id} className="flex gap-2 text-sm"><input type="checkbox" checked={picked.includes(row.id)} onChange={(event) => setPicked((current) => event.target.checked ? [...current, row.id] : current.filter((id) => id !== row.id))} />{row.reimb_no} · {row.staff_name} · {row.reimb_mode} · {row.total_amount.toFixed(2)}</label>)}
      <label className="block text-sm">โอนจ่ายจากบัญชีธนาคารสาขา
        <select className={field} value={bankId} onChange={(event) => setBankId(event.target.value)}>
          <option value="">เลือกบัญชีสาขา</option>
          {bankAccounts.map((row) => <option key={row.id} value={row.id}>{row.branch_code} · {row.bank_name} {row.account_no}</option>)}
        </select>
      </label>
      <input name="slip" type="file" accept="image/jpeg,image/png,image/webp" className="text-base" onChange={(event) => { const input = event.currentTarget; const file = input.files?.[0]; if (!file || !file.type.startsWith("image/")) return; void compressToWebpBlob(file).then((blob) => { const next = new DataTransfer(); next.items.add(new File([blob], "slip.jpg", { type: blob.type || "image/jpeg" })); input.files = next.files; }); }} />
      <SaveButton busy={busy}>ทำเครื่องหมายว่าโอนแล้ว</SaveButton>
    </form>
  );
}

function addMonths(iso: string, months: number): string {
  const date = new Date(`${iso}T00:00:00`);
  date.setMonth(date.getMonth() + months);
  return date.toISOString().slice(0, 10);
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return <button type="button" onClick={onClick} className={`rounded-full px-3 py-1.5 text-sm ${active ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`}>{children}</button>;
}

function SaveButton({ busy, children, onClick }: { busy: boolean; children: string; onClick?: () => void }) {
  return <button type={onClick ? "button" : "submit"} onClick={onClick} disabled={busy} className="inline-flex items-center gap-2 rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white disabled:opacity-60">{busy ? <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : null}{busy ? "กำลังบันทึก..." : children}</button>;
}
