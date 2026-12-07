"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { OpenShelfLifePanel } from "@/components/fnb/open-shelf-life-panel";
import { StoreItemProposalModal } from "@/components/fnb/store-item-proposal-modal";
import { UomLadderModal } from "@/components/fnb/uom-ladder-modal";
import { UomReviewBanner } from "@/components/fnb/uom-review-banner";
import { QuickAddUomButton } from "@/components/fnb/quick-add-uom-button";
import { commitFnbPriceExcelAction, listFnbMasterUomsAction, previewFnbPriceExcelAction, saveFnbItemAction, saveFnbVendorPackAction, toggleDirectFrontReceiveAction, uploadFnbItemPhotoAction } from "@/lib/actions/fnb-items";
import { dateStampMode, shelfLifeLabel, shelfLifeUnit } from "@/lib/utils/fnb-expiry";
import { itemMatches } from "@/lib/fnb/item-search";
import { produceProfile } from "@/lib/utils/fnb-format";
import { FNB_BACKROOM_SCHEDULE_LABEL, FNB_BACKROOM_SCHEDULES, FNB_CATEGORY_LABEL, FNB_DISPLAY_SUB_GROUPS, FNB_FRONT_GROUPS, FNB_ITEM_CATEGORIES, FNB_RECIPE_UOMS, FNB_VAT_MODES, FNB_WEEKDAY_OPTIONS, type FnbExcelPriceRow, type FnbItemRow, type FnbMasterUomRow, type FnbVendorPackRow } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";

function amount(value: number, digits = 2) {
  return value.toLocaleString("th-TH", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function qtyText(value: number) {
  return (Math.round(value * 100) / 100).toLocaleString("th-TH", { maximumFractionDigits: 2 });
}

function UomCostTranslator(props: { recipeUom: string; countUom: string; recipePerCount: string; purchaseUom: string; recipePerPurchase: string; purchasePrice: string; vatMode: string }) {
  const recipe = props.recipeUom || "g";
  const count = props.countUom.trim() || "หน่วยนับสต็อก";
  const purchase = props.purchaseUom.trim() || "หน่วยซื้อใหญ่";
  const perCount = Number(props.recipePerCount) || 0;
  const perPurchase = Number(props.recipePerPurchase) || 0;
  const packs = perCount > 0 ? perPurchase / perCount : 0;
  const price = Number(props.purchasePrice) || 0;
  const recipeName = recipe === "g" ? "กรัม (g)" : recipe === "ml" ? "มิลลิลิตร (ml)" : "ชิ้น (pcs)";
  const bulk = recipe === "g" && perCount >= 1000 ? `${(perCount / 1000).toFixed(2)} กก.` : recipe === "ml" && perCount >= 1000 ? `${(perCount / 1000).toFixed(2)} ลิตร` : `${qtyText(perCount)} ${recipe}`;
  const inc = props.vatMode === "INC_VAT" ? price : props.vatMode === "EXEMPT" ? price : price * 1.07;
  const ex = props.vatMode === "INC_VAT" ? price / 1.07 : price;
  const vatNote = props.vatMode === "INC_VAT" ? `รวม VAT แล้ว · ก่อน VAT = ${amount(ex)} ฿` : props.vatMode === "EXEMPT" ? "ยกเว้นภาษี/ไม่มี VAT" : `ไม่รวม VAT · รวม VAT = ${amount(inc)} ฿`;
  const eachPack = packs >= 2 ? price / packs : price;
  const eachRecipe = perPurchase > 0 ? price / perPurchase : 0;
  const tiny = Math.abs(eachRecipe) > 0 && Math.abs(eachRecipe) < 1 ? 4 : 2;
  return (
    <div className="space-y-1 rounded-lg border border-sky-300 bg-sky-100 px-3 py-2 text-sm leading-6 text-sky-950">
      {purchase === count && Math.abs(packs - 1) < 0.001 ? <p>📦 รูปแบบสั่งซื้อ: ซื้อแยกเป็นราย{count}ตรงกับหน่วยนับสต็อก (1 {purchase} = {qtyText(perCount)} {recipe} · ไม่มียกลัง)</p> : packs >= 2 ? <p>📦 หน่วยนับใหญ่: 1 {purchase} = {qtyText(packs)} {count} (คำนวณจาก {qtyText(perPurchase)} ÷ {qtyText(perCount)} · รวมปริมาณ {qtyText(perPurchase)} {recipe})</p> : <p>📦 หน่วยนับใหญ่: ยังไม่ครบอัตราลัง (ใส่ปริมาณต่อหน่วยซื้อใหญ่ให้มากกว่าหน่วยนับสต็อก)</p>}
      <p>🛍️ หน่วยนับย่อย 1: 1 {count} = {qtyText(perCount)} {recipe} ({bulk}) | ⚖️ หน่วยย่อยสุดตัดสูตรชง: {recipeName}</p>
      <p>💰 ราคาต้นทุนอ้างอิง: {amount(price)} บาท/{purchase} ({vatNote}) ➡️ เฉลี่ย{count}ละ {amount(eachPack)} บาท ({recipe}ละ {amount(eachRecipe, tiny)} บาท)</p>
    </div>
  );
}

export function ItemsWorkspace({ items, packs, initialTab = "items", brand, admin = false }: { items: FnbItemRow[]; packs: FnbVendorPackRow[]; initialTab?: string; brand: "LUCKY_CUP" | "CHATORN"; admin?: boolean }) {
  const [tab, setTab] = useState(initialTab === "shelf" ? "shelf" : "items");
  const [category, setCategory] = useState("ALL");
  const [selected, setSelected] = useState(items[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<FnbExcelPriceRow[]>([]);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const [proposalOpen, setProposalOpen] = useState(false);
  const [uoms, setUoms] = useState<FnbMasterUomRow[]>([]);
  const [uomAdmin, setUomAdmin] = useState(false);
  useEffect(() => {
    void listFnbMasterUomsAction().then((loaded) => { setUoms(loaded.data.uoms); setUomAdmin(loaded.data.isSuperAdmin); });
  }, []);
  const visible = useMemo(
    () => items.filter((item) => item.brand_scope === brand && (category === "ALL" || item.item_category === category) && itemMatches(query, item)),
    [items, brand, category, query],
  );
  const item = items.find((row) => row.id === selected) ?? null;
  const itemPacks = packs.filter((pack) => pack.item_id === selected);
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
      <h1 className="text-2xl font-bold text-slate-900">วัตถุดิบหลายแหล่งซื้อ</h1>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white" onClick={() => setProposalOpen(true)}>📦 ขอเพิ่ม / แก้ไข / ยกเลิกวัตถุดิบ</button>
        <Link href={`/fnb/approvals?brand=${brand}`} className="rounded-md border border-red-200 px-3 py-2 text-sm text-red-800">ไปศูนย์อนุมัติร้านน้ำ</Link>
      </div>
      {proposalOpen ? <StoreItemProposalModal brand={brand} branch="" onClose={() => setProposalOpen(false)} /> : null}
      <UomReviewBanner brand={brand} admin={admin} />
      {item ? <UomItemButton item={item} brand={brand} admin={admin} /> : null}
      {message ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "items" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("items")}>รายการวัตถุดิบ</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "shelf" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("shelf")}>อายุวัตถุดิบหลังเปิดใช้ / หลังผสม (แยกแบรนด์)</button>
      </div>
      {tab === "shelf" ? <OpenShelfLifePanel /> : null}
      {tab === "items" ? <>
      <div className="flex flex-wrap gap-2">
        <input className={field} value={query} placeholder="ค้นรหัสย่อ รหัสเรียก รหัสคลัง หรือชื่อ" onChange={(event) => setQuery(event.target.value)} />
        <select className={field} value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="ALL">ทุกหมวด</option>
          {FNB_ITEM_CATEGORIES.map((key) => <option key={key} value={key}>{FNB_CATEGORY_LABEL[key]}</option>)}
        </select>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="max-h-[32rem] space-y-2 overflow-auto">
          {visible.map((row) => (
            <button key={row.id} type="button" onClick={() => setSelected(row.id)} className={`block w-full rounded-lg border p-3 text-left ${row.id === selected ? "border-red-700 bg-red-50" : "border-slate-200 bg-white"}`}>
              <p className="font-semibold">{row.short_code}{row.alias_codes?.length ? ` / ${row.alias_codes.join(" ")}` : ""} · {row.name_th}{row.is_catch_weight_produce ? " · 🍋 นับคู่" : ""}{row.approval_status === "PENDING_APPROVAL" ? <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⏳ เปิดใช้ชั่วคราว (รออนุมัติ)</span> : null}</p>
              <p className="text-xs text-slate-500">{row.brand_scope} · อายุยังไม่เปิดซอง {row.shelf_life_text || shelfLifeLabel(row.shelf_life_value, row.shelf_life_unit)} · คลาดเคลื่อน ±{row.usage_tolerance_pct}% · อายุตู้โชว์ {row.display_shelf_life_days ?? "-"} วัน</p>
            </button>
          ))}
        </div>
        <div className="space-y-4">
          <ItemForm item={item} brand={brand} pending={pending} start={start} setMessage={setMessage} uoms={uoms} uomAdmin={uomAdmin} onUom={(row) => setUoms((current) => [...current, row])} />
          {item ? <PackForm itemId={item.id} packs={itemPacks} pending={pending} start={start} setMessage={setMessage} uoms={uoms} /> : null}
        </div>
      </div>
      <section
        className="rounded-xl border border-dashed border-red-200 bg-white p-4"
        onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const file = event.dataTransfer.files?.[0];
          if (file) readExcel(file);
        }}
      >
        <h2 className="font-semibold">นำเข้าราคา Excel Lucky Cup</h2>
        <input className="mt-2 text-sm" type="file" accept=".xlsx,.xls" onChange={(event) => { const file = event.target.files?.[0]; if (file) readExcel(file); }} />
        {preview.length > 0 ? (
          <div className="mt-3 space-y-2">
            {preview.slice(0, 20).map((row) => <p key={row.external_code} className="text-sm">{row.action === "insert" ? "ใหม่" : "อัปเดต"} {row.external_code} {row.unit_price.toFixed(2)}</p>)}
            <button className="rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white disabled:opacity-60" disabled={pending} onClick={() => start(async () => {
              const saved = await commitFnbPriceExcelAction(preview);
              if (saved.error) toast.error(saved.error);
              else toast.success(`ยืนยันอัปเดตราคา ${saved.data.saved} รายการแล้ว`);
              setMessage(saved.error ?? `บันทึก ${saved.data.saved} รายการ`);
            })}>{pending ? "กำลังบันทึก..." : "ยืนยันอัปเดตราคา"}</button>
          </div>
        ) : null}
      </section>
      </> : null}
    </div>
  );

  function readExcel(file: File) {
    const body = new FormData();
    body.set("file", file);
    start(async () => {
      const parsed = await previewFnbPriceExcelAction(body);
      setPreview(parsed.data);
      if (parsed.error) toast.error(parsed.error);
      else toast.success(`อ่านได้ ${parsed.data.length} รายการ`);
      setMessage(parsed.error ?? `พบ ${parsed.data.length} รหัส`);
    });
  }
}

function ItemForm({
  item,
  brand,
  pending,
  start,
  setMessage,
  uoms,
  uomAdmin,
  onUom,
}: {
  item: FnbItemRow | null;
  brand: "LUCKY_CUP" | "CHATORN";
  pending: boolean;
  start: (callback: () => void) => void;
  setMessage: (message: string) => void;
  uoms: FnbMasterUomRow[];
  uomAdmin: boolean;
  onUom: (row: FnbMasterUomRow) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [photos, setPhotos] = useState(() => (item?.image_urls ?? []).map((url, index) => ({ url, caption: item?.image_captions[index] ?? "" })));
  const [lifeValue, setLifeValue] = useState(String(item?.shelf_life_value || item?.shelf_life_months || 12));
  const [lifeUnit, setLifeUnit] = useState(shelfLifeUnit(item?.shelf_life_unit));
  const [recipeUom, setRecipeUom] = useState(item?.recipe_uom || "g");
  const [countUom, setCountUom] = useState(item?.count_uom || "");
  const [recipePerCount, setRecipePerCount] = useState(String(item?.recipe_per_count_uom ?? 1));
  const [purchaseUom, setPurchaseUom] = useState(item?.default_purchase_uom || "");
  const [recipePerPurchase, setRecipePerPurchase] = useState(String(item?.recipe_per_purchase_uom ?? 1));
  const [purchasePrice, setPurchasePrice] = useState(String(item?.reference_purchase_price ?? 0));
  const [vatMode, setVatMode] = useState(item?.default_vat_mode || "EX_VAT");
  useEffect(() => {
    setPhotos((item?.image_urls ?? []).map((url, index) => ({ url, caption: item?.image_captions[index] ?? "" })));
    setLifeValue(String(item?.shelf_life_value || item?.shelf_life_months || 12));
    setLifeUnit(shelfLifeUnit(item?.shelf_life_unit));
    setRecipeUom(item?.recipe_uom || "g");
    setCountUom(item?.count_uom || "");
    setRecipePerCount(String(item?.recipe_per_count_uom ?? 1));
    setPurchaseUom(item?.default_purchase_uom || "");
    setRecipePerPurchase(String(item?.recipe_per_purchase_uom ?? 1));
    setPurchasePrice(String(item?.reference_purchase_price ?? 0));
    setVatMode(item?.default_vat_mode || "EX_VAT");
  }, [item]);
  useEffect(() => {
    const block = (event: DragEvent) => { event.preventDefault(); };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);
  async function uploadPhotos(files: File[]) {
    const code = String(new FormData(formRef.current ?? undefined).get("short_code") ?? item?.short_code ?? "ITEM");
    for (const [index, file] of files.entries()) {
      const body = new FormData();
      body.set("file", file);
      body.set("brand_code", brand);
      body.set("short_code", code);
      body.set("index", String(photos.length + index));
      const saved = await uploadFnbItemPhotoAction(body);
      if (saved.error || !saved.data.url) { toast.error(saved.error || "อัปโหลดรูปไม่สำเร็จ"); return; }
      setPhotos((current) => [...current, { url: saved.data.url, caption: "" }]);
    }
  }
  return (
    <form ref={formRef} key={item?.id ?? "new"} className="grid gap-2 rounded-xl border bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      start(async () => {
        const saved = await saveFnbItemAction({
          id: item?.id,
          short_code: String(form.get("short_code") ?? ""),
          external_code: String(form.get("external_code") ?? ""),
          brand_scope: brand,
          item_category: String(form.get("item_category") ?? "RAW_MATERIAL"),
          name_th: String(form.get("name_th") ?? ""),
          recipe_uom: String(form.get("recipe_uom") ?? "g"),
          count_uom: String(form.get("count_uom") ?? ""),
          recipe_per_count_uom: Number(form.get("recipe_per_count_uom") ?? 1),
          default_purchase_uom: String(form.get("default_purchase_uom") ?? ""),
          recipe_per_purchase_uom: Number(form.get("recipe_per_purchase_uom") ?? 1),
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
        if (saved.error) toast.error(saved.error);
        else toast.success("บันทึกวัตถุดิบแล้ว");
        setMessage(saved.error ?? "บันทึกวัตถุดิบแล้ว");
      });
    }}>
      <label className="text-sm">รหัสย่อตามคู่มือ (Short Code)<input className={field} name="short_code" defaultValue={item?.short_code} required /></label>
      <label className="text-sm">รหัสเรียกติดปากสำรอง (Aliases)<input className={field} name="alias_codes" defaultValue={item?.alias_codes?.join(", ") ?? ""} placeholder="PS, CWT" /></label>
      <label className="text-sm">รหัสคลังจีน<input className={field} name="external_code" defaultValue={item?.external_code ?? ""} /></label>
      <label className="text-sm">ชื่อวัตถุดิบ<input className={field} name="name_th" defaultValue={item?.name_th} required /></label>
      <p className="text-sm">แบรนด์ <strong>{brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"}</strong><input type="hidden" name="brand_scope" value={brand} /></p>
      <label className="text-sm">หมวดวัตถุดิบ<select className={field} name="item_category" defaultValue={item?.item_category ?? "RAW_MATERIAL"}>{FNB_ITEM_CATEGORIES.map((key) => <option key={key} value={key}>{FNB_CATEGORY_LABEL[key]}</option>)}</select></label>
      <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-3 md:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="text-sm font-semibold text-sky-950">📐 โครงสร้างหน่วยนับ 3 ระดับ & ราคาต้นทุนอ้างอิง</p>
          <QuickAddUomButton isSuperAdmin={uomAdmin} onCreated={onUom} />
        </div>
        <p className="text-xs font-semibold text-slate-600">ระดับย่อยที่ 2 (เล็กที่สุด — หน่วยตัดสูตรชง BOM)</p>
        <label className="block text-sm">หน่วยย่อยสุดสำหรับตัดสูตรชง (Recipe UOM เช่น g, ml, pcs)
          <select className={field} name="recipe_uom" value={recipeUom} onChange={(event) => setRecipeUom(event.target.value)}>{FNB_RECIPE_UOMS.map((uom) => <option key={uom} value={uom}>{uom === "g" ? "กรัม (g)" : uom === "ml" ? "มิลลิลิตร (ml)" : "ชิ้น (pcs)"}</option>)}</select>
        </label>
        <p className="text-xs font-semibold text-slate-600">ระดับย่อยที่ 1 (หน่วยนับสต็อกหน้าร้าน)</p>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="text-sm">หน่วยนับสต็อกย่อย (Count UOM)
            <select className={field} name="count_uom" value={countUom} onChange={(event) => setCountUom(event.target.value)}>
              {[...uoms.filter((row) => row.allowAsCountUom)].sort((left, right) => Number(right.compatibleRecipeUoms.includes(recipeUom)) - Number(left.compatibleRecipeUoms.includes(recipeUom)) || left.sortOrder - right.sortOrder).map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}
              {countUom && !uoms.some((row) => row.allowAsCountUom && row.uomNameTh === countUom) ? <option value={countUom}>⚠️ {countUom} (ค่าเดิม — แนะนำเปลี่ยนเป็นหน่วยย่อย เช่น แพ็ค/ห่อ/ถุง)</option> : null}
            </select>
          </label>
          <label className="text-sm">ปริมาณหน่วยย่อยสุดต่อ 1 หน่วยนับสต็อก (เช่น 1 ถุง = 1,000 g)<input className={field} name="recipe_per_count_uom" type="number" step="0.0001" value={recipePerCount} onChange={(event) => setRecipePerCount(event.target.value)} /></label>
        </div>
        <p className="text-xs font-semibold text-slate-600">ระดับหน่วยใหญ่ (หน่วยสั่งซื้อยกลัง/แพ็คใหญ่)</p>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="text-sm">หน่วยสั่งซื้อใหญ่ (Purchase UOM)
            <select className={field} name="default_purchase_uom" value={purchaseUom} onChange={(event) => setPurchaseUom(event.target.value)}>
              {uoms.filter((row) => row.allowAsPurchaseUom).map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}
              {purchaseUom && !uoms.some((row) => row.allowAsPurchaseUom && row.uomNameTh === purchaseUom) ? <option value={purchaseUom}>{purchaseUom}</option> : null}
            </select>
          </label>
          <label className="text-sm">ปริมาณหน่วยย่อยสุดรวมต่อ 1 หน่วยซื้อใหญ่ (เช่น 1 ลังมี 20 ถุง = 20,000 g)<input className={field} name="recipe_per_purchase_uom" type="number" step="0.0001" value={recipePerPurchase} onChange={(event) => setRecipePerPurchase(event.target.value)} /></label>
        </div>
        <p className="text-xs font-semibold text-slate-600">ราคาต้นทุนอ้างอิง</p>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="text-sm">ราคาต้นทุนซื้อต่อ 1 หน่วยซื้อใหญ่ (บาท)<input className={field} name="reference_purchase_price" type="number" step="0.01" value={purchasePrice} onChange={(event) => setPurchasePrice(event.target.value)} /></label>
          <label className="text-sm">รูปแบบภาษีมูลค่าเพิ่ม (VAT Mode)
            <select className={field} name="default_vat_mode" value={vatMode} onChange={(event) => setVatMode(event.target.value)}>
              <option value="EX_VAT">EX_VAT · ราคาไม่รวม VAT 7%</option>
              <option value="INC_VAT">INC_VAT · ราคารวม VAT 7% แล้ว</option>
              <option value="EXEMPT">EXEMPT · ยกเว้นภาษี/ไม่มี VAT</option>
            </select>
          </label>
        </div>
        <UomCostTranslator recipeUom={recipeUom} countUom={countUom} recipePerCount={recipePerCount} purchaseUom={purchaseUom} recipePerPurchase={recipePerPurchase} purchasePrice={purchasePrice} vatMode={vatMode} />
      </div>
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
          <p className="self-end text-sm">ข้อความอายุ: {shelfLifeLabel(Number(lifeValue) || 0, lifeUnit)}</p>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          <label className="text-sm">กรอบค่าคลาดเคลื่อนการใช้วัตถุดิบที่ยอมรับได้ (±%)<input className={field} name="usage_tolerance_pct" type="number" min={0} step="0.1" defaultValue={item?.usage_tolerance_pct ?? 5} /></label>
          <label className="text-sm">น้ำหนักภาชนะเปล่า Tare Weight (g)<input className={field} name="tare_weight_g" type="number" min={0} step="0.01" defaultValue={item?.tare_weight_g ?? 0} /></label>
          <label className="text-sm">ความถ่วงจำเพาะ Specific Gravity<input className={field} name="specific_gravity" type="number" min={0.1} step="0.001" defaultValue={item?.specific_gravity ?? 1} /></label>
        </div>
      </div>
      <div
        className="space-y-2 rounded-lg border border-dashed p-3 md:col-span-2"
        onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); void uploadPhotos([...event.dataTransfer.files]); }}
      >
        <p className="text-sm font-medium">🖼️ รูปภาพตัวอย่าง Slide Show (อัปโหลดได้หลายรูปพร้อมคำอธิบายใต้ภาพ)</p>
        <input className="text-sm" type="file" accept="image/*" multiple onChange={(event) => { if (event.target.files) void uploadPhotos([...event.target.files]); }} />
        {photos.map((photo, index) => (
          <div key={photo.url} className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt={photo.caption || "ตัวอย่างสินค้า"} className="h-16 w-16 rounded object-cover" />
            <input className={field} value={photo.caption} placeholder="คำอธิบายใต้ภาพ" onChange={(event) => setPhotos((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, caption: event.target.value } : row))} />
            <button type="button" className="text-sm text-red-700" onClick={() => setPhotos((current) => current.filter((_, rowIndex) => rowIndex !== index))}>ลบ</button>
          </div>
        ))}
      </div>
      <label className="text-sm md:col-span-2">อายุวางขายในตู้โชว์หน้าร้านหลังนำออกจากช่องแข็ง (วัน)<input className={field} name="display_shelf_life_days" type="number" min="0" step="1" defaultValue={item?.display_shelf_life_days ?? (item?.item_category === "BAKERY_FROZEN" ? 4 : "")} placeholder="เบเกอรี่ค่าเริ่มต้น 4 วัน" /></label>
      <label className="text-sm">กลุ่มตำแหน่งวางโชว์<select className={field} name="display_sub_group" defaultValue={item?.display_sub_group ?? ""}><option value="">ไม่จัดกลุ่มโชว์</option>{FNB_DISPLAY_SUB_GROUPS.map((group) => <option key={group.code} value={group.code}>{group.walk / 10}. {group.label}</option>)}</select></label>
      <label className="text-sm">ลำดับเดินนับ<input className={field} name="display_walk_order" type="number" min="1" step="1" defaultValue={item?.display_walk_order ?? 100} /></label>
      <label className="flex items-center gap-2 text-sm"><input name="requires_expiry_tracking" type="checkbox" defaultChecked={item?.requires_expiry_tracking !== false} />ต้องแกะกล่องลงวันหมดอายุหลังรับของ</label>
      <label className="flex items-center gap-2 text-sm md:col-span-2"><input name="track_front_display_daily" type="checkbox" defaultChecked={item ? item.track_front_display_daily : false} />เช็คจำนวนชั้นโชว์/ตู้แช่หน้าร้านทุกวัน (เปิด-ปิดร้าน)</label>
      <label className="text-sm md:col-span-2">รอบความถี่ตรวจนับคลังหลังร้าน / วัสดุสิ้นเปลืองตอนปิดร้าน
        <select className={field} name="backroom_count_schedule" defaultValue={item?.backroom_count_schedule || "WEEKLY_2X"}>{FNB_BACKROOM_SCHEDULES.map((key) => <option key={key} value={key}>{FNB_BACKROOM_SCHEDULE_LABEL[key]}</option>)}</select>
      </label>
      <div className="flex flex-wrap gap-3 text-sm md:col-span-2">{FNB_WEEKDAY_OPTIONS.map((day) => <label key={day.day} className="flex items-center gap-1"><input type="checkbox" name="weekday" value={day.day} defaultChecked={item?.backroom_count_weekdays?.includes(day.day)} />{day.label}</label>)}</div>
      <CatchWeightFields item={item} />
      <label className="flex items-center gap-2 text-sm"><input name="is_front_back_checked" type="checkbox" defaultChecked={item?.is_front_back_checked} />เช็กหน้า/หลัง</label>
      <label className="text-sm">กลุ่มเช็กหน้า/หลัง<select className={field} name="front_back_group" defaultValue={item?.front_back_group ?? "BAKERY_CAKE"}>{FNB_FRONT_GROUPS.map((group) => <option key={group}>{group}</option>)}</select></label>
      <button className="rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white md:col-span-2" disabled={pending}>{item ? "บันทึกการแก้ไข" : "เพิ่มวัตถุดิบ"}</button>
    </form>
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
}: {
  itemId: string;
  packs: FnbVendorPackRow[];
  pending: boolean;
  start: (callback: () => void) => void;
  setMessage: (message: string) => void;
  uoms: FnbMasterUomRow[];
}) {
  return (
    <form className="space-y-2 rounded-xl border bg-white p-4" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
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
        setMessage(saved.error ?? "บันทึกแหล่งซื้อแล้ว");
      });
    }}>
      <h2 className="font-semibold">แพ็กผู้ขาย</h2>
      {packs.map((pack) => <p key={pack.id} className="text-sm">{pack.vendor_name} · {pack.pack_label} · {pack.unit_price.toFixed(2)} · MOQ {pack.moq_qty ?? 0}</p>)}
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

function UomItemButton(props: { item: FnbItemRow; brand: "LUCKY_CUP" | "CHATORN"; admin: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => setOpen(true)}>{props.item.is_uom_locked && !props.admin ? "🔒 ล็อกหน่วยนับมาตรฐานแล้ว" : "⚙️ ตั้งค่า/แก้หน่วยนับ"}</button>
      {props.admin ? <label className="ml-2 inline-flex items-center gap-2 text-sm"><input type="checkbox" defaultChecked={props.item.allow_direct_front_receive === true} onChange={(event) => { void toggleDirectFrontReceiveAction(props.item.id, event.target.checked).then((saved) => saved.error ? toast.error(saved.error) : toast.success(event.target.checked ? "เปิดรับเข้าหน้าบาร์แล้ว" : "ปิดรับเข้าหน้าบาร์แล้ว")); }} />🏪 อนุญาตรับของเข้าหน้าบาร์โดยตรง</label> : null}
      {open ? <UomLadderModal brand={props.brand} branch="" itemId={props.item.id} code={props.item.short_code} name={props.item.name_th} countUom={props.item.count_uom} recipeUom={props.item.recipe_uom} recipePer={props.item.recipe_per_count_uom} locked={props.item.is_uom_locked === true} admin={props.admin} onClose={() => setOpen(false)} onSaved={() => setOpen(false)} /> : null}
    </>
  );
}
