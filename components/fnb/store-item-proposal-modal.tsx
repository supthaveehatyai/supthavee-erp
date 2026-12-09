"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { QuickAddUomButton } from "@/components/fnb/quick-add-uom-button";
import { listFnbMasterUomsAction } from "@/lib/actions/fnb-items";
import { listStoreItemProposalContextAction, submitStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { FNB_CATEGORY_LABEL, FNB_DISPLAY_SUB_GROUPS, FNB_ITEM_CATEGORIES, type FnbMasterUomRow } from "@/types/fnb";

const field = "h-10 w-full rounded-md border px-2 text-sm";
const BIG_PACKS = ["ลัง", "แพ็ค", "กล่อง", "ห่อ", "มัด", "กระสอบ"];
type Mode = "CREATE_ITEM" | "UPDATE_ITEM" | "REMOVE_NONEXISTENT";

function presetOf(category: string) {
  if (category === "EQUIPMENT_CAPEX" || category === "MERCHANDISE") return { recipeUom: "pcs", baseUom: "ชิ้น", countUom: "ชิ้น", purchaseUom: "ชิ้น" };
  if (category === "CLEANING_SUPPLY") return { recipeUom: "pcs", baseUom: "ขวด", countUom: "ขวด", purchaseUom: "ขวด" };
  if (category === "PACKAGING") return { recipeUom: "pcs", baseUom: "ใบ", countUom: "แถว", purchaseUom: "ลัง" };
  if (category === "BAKERY_FROZEN") return { recipeUom: "pcs", baseUom: "ชิ้น", countUom: "ชิ้น", purchaseUom: "กล่อง" };
  if (category === "ICE_CREAM") return { recipeUom: "g", baseUom: "g", countUom: "กล่อง", purchaseUom: "กล่อง" };
  return { recipeUom: "g", baseUom: "g", countUom: "ถุง", purchaseUom: "ลัง" };
}

export function StoreItemProposalModal({ brand, branch, onClose }: { brand: string; branch: string; onClose: () => void }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("CREATE_ITEM");
  const [items, setItems] = useState<Awaited<ReturnType<typeof listStoreItemProposalContextAction>>["data"]["items"]>([]);
  const [uoms, setUoms] = useState<FnbMasterUomRow[]>([]);
  const [uomAdmin, setUomAdmin] = useState(false);
  const [itemId, setItemId] = useState("");
  const [code, setCode] = useState("");
  const [external, setExternal] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("RAW_MATERIAL");
  const [recipeUom, setRecipeUom] = useState("g");
  const [baseUom, setBaseUom] = useState("g");
  const [countUom, setCountUom] = useState("ถุง");
  const [recipePer, setRecipePer] = useState("");
  const [purchaseUom, setPurchaseUom] = useState("ลัง");
  const [packs, setPacks] = useState("");
  const [shelfValue, setShelfValue] = useState("");
  const [shelfUnit, setShelfUnit] = useState("MONTHS");
  const [schedule, setSchedule] = useState("");
  const [displayGroup, setDisplayGroup] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [reason, setReason] = useState("REMOVE_NONEXISTENT");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void listStoreItemProposalContextAction(brand).then((loaded) => setItems(loaded.data.items));
    void listFnbMasterUomsAction().then((loaded) => { setUoms(loaded.data.uoms); setUomAdmin(loaded.data.isSuperAdmin); });
  }, [brand]);
  function take(id: string) {
    setItemId(id);
    const item = items.find((row) => row.id === id);
    if (!item) return;
    setName(item.name);
    setCategory(item.category || "RAW_MATERIAL");
    setRecipeUom(item.recipeUom === "ml" ? "ml" : item.recipeUom === "g" ? "g" : "pcs");
    setBaseUom(item.baseUom || (item.recipeUom === "ml" ? "ml" : item.recipeUom === "g" ? "g" : "ชิ้น"));
    setCountUom(item.countUom);
    setRecipePer(String(item.recipePer || 1));
    setPurchaseUom(item.purchaseUom);
    setPacks(item.packsPerCarton >= 2 ? String(item.packsPerCarton) : "");
    setShelfValue(item.shelfValue > 0 ? String(item.shelfValue) : "");
    setShelfUnit(item.shelfUnit || "MONTHS");
    setSchedule(item.schedule || "WEEKLY_2X");
    setDisplayGroup(item.displayGroup);
  }
  function applyCategory(next: string) {
    const preset = presetOf(next);
    setCategory(next);
    setRecipeUom(preset.recipeUom);
    setBaseUom(preset.baseUom);
    setCountUom(preset.countUom);
    setPurchaseUom(preset.purchaseUom);
    setRecipePer(preset.recipeUom === "pcs" && preset.countUom === preset.baseUom ? "1" : "");
    setPacks("");
  }
  const countChoices = uoms.filter((row) => row.allowAsCountUom && row.compatibleRecipeUoms.includes(recipeUom));
  const countList = countChoices.length ? countChoices : uoms.filter((row) => row.allowAsCountUom);
  const pieceUnits = uoms.filter((row) => row.allowAsBaseUom || row.uomGroup === "PIECE_SINGLE");
  const baseValue = recipeUom === "g" || recipeUom === "ml" ? recipeUom : baseUom;
  const baseDisplay = recipeUom === "g" ? "กรัม (g)" : recipeUom === "ml" ? "มิลลิลิตร (ml)" : (baseUom || "ชิ้น");
  const sameCount = recipeUom === "pcs" && countUom === baseUom;
  const purchaseChoices = [
    { value: countUom, label: `${countUom} (ซื้อแยกเป็น${countUom} — ไม่ได้ยกแพ็กใหญ่)` },
    ...uoms.filter((row) => row.allowAsPurchaseUom && row.uomNameTh !== countUom && (BIG_PACKS.includes(row.uomNameTh) || row.uomGroup === "MASTER_PURCHASE" || !row.allowAsCountUom)).map((row) => ({ value: row.uomNameTh, label: row.uomNameTh })),
  ];
  const samePurchase = purchaseUom === countUom;
  async function upload(file: File) {
    const body = new FormData();
    body.set("file", file);
    body.set("branchCode", branch || "HQ");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    const response = await fetch("/api/fnb/upload-photo", { method: "POST", body, signal: controller.signal });
    window.clearTimeout(timer);
    const data = await response.json() as { publicUrl?: string; error?: string };
    if (!data.publicUrl) { toast.error(data.error || "อัปโหลดรูปไม่สำเร็จ"); return; }
    setPhotoUrl(data.publicUrl);
  }
  async function submit() {
    const shortCode = code.trim() || external.trim();
    const externalCode = external.trim() || (/^X\d+/i.test(shortCode) ? shortCode : "");
    const per = sameCount ? 1 : Number(recipePer) || 0;
    const packQty = samePurchase ? 0 : Number(packs) || 0;
    if (mode !== "REMOVE_NONEXISTENT" && per <= 0) { toast.error("กรอกปริมาณต่อหน่วยนับ"); return; }
    if (mode !== "REMOVE_NONEXISTENT" && !samePurchase && packQty < 2) { toast.error(`กรอกว่า 1 ${purchaseUom} มีกี่ ${countUom}`); return; }
    setBusy(true);
    const saved = await submitStoreItemProposalAction({
      brand,
      branchCode: branch,
      mode: mode === "REMOVE_NONEXISTENT" ? (reason === "DEACTIVATE_DISCONTINUED" ? "DEACTIVATE_DISCONTINUED" : "REMOVE_NONEXISTENT") : mode,
      itemId,
      shortCode,
      externalCode,
      name,
      category,
      recipeUom,
      baseUomLabel: recipeUom === "g" ? "g" : recipeUom === "ml" ? "ml" : baseUom,
      countUom,
      recipePer: per || 1,
      purchaseUom,
      packsPerCarton: packQty,
      recipePerPurchase: samePurchase ? per || 1 : (per || 1) * packQty,
      shelfValue: Number(shelfValue) || 0,
      shelfUnit,
      schedule,
      displayGroup,
      photoUrl,
      reason: mode === "REMOVE_NONEXISTENT" ? `${reason} ${note}`.trim() : note,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "ส่งคำขอไม่สำเร็จ"); return; }
    toast.success(mode === "REMOVE_NONEXISTENT" ? `ซ่อน ${saved.data.itemCode} ชั่วคราวแล้ว และส่งเข้าศูนย์อนุมัติร้านน้ำ` : `เปิดใช้ ${saved.data.itemCode} ชั่วคราวแล้ว รออนุมัติล็อก`);
    router.refresh();
    onClose();
  }
  function addUom(row: FnbMasterUomRow) {
    setUoms((current) => [...current, row].sort((left, right) => left.sortOrder - right.sortOrder || left.uomNameTh.localeCompare(right.uomNameTh, "th")));
    if (row.allowAsCountUom) setCountUom(row.uomNameTh);
    else setPurchaseUom(row.uomNameTh);
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center">
      <div className="max-h-[92vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-t-2xl bg-white p-4 sm:rounded-2xl">
        <div className="flex items-center justify-between"><h2 className="font-semibold">ขอเพิ่ม / แก้ไข / ยกเลิกวัตถุดิบ</h2><button type="button" onClick={onClose}>ปิด</button></div>
        <div className="grid gap-2">
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "CREATE_ITEM" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("CREATE_ITEM")}>➕ เพิ่มวัตถุดิบใหม่</button>
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "UPDATE_ITEM" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("UPDATE_ITEM")}>✏️ แก้ไขข้อมูลวัตถุดิบเดิม</button>
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "REMOVE_NONEXISTENT" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("REMOVE_NONEXISTENT")}>🚫 ขอยกเลิก/ถอดวัตถุดิบที่เลิกใช้หรือไม่มีจริง</button>
        </div>
        {mode !== "CREATE_ITEM" ? <label className="text-sm">วัตถุดิบ<select className={field} value={itemId} onChange={(event) => take(event.target.value)}><option value="">เลือกวัตถุดิบ</option>{items.map((item) => <option key={item.id} value={item.id}>{item.code} {item.name}</option>)}</select></label> : null}
        {mode === "REMOVE_NONEXISTENT" ? (
          <div className="space-y-2 text-sm">
            <label className="flex gap-2"><input type="radio" checked={reason === "REMOVE_NONEXISTENT"} onChange={() => setReason("REMOVE_NONEXISTENT")} />🗑️ ไม่มีวัตถุดิบนี้จริงในร้าน</label>
            <label className="flex gap-2"><input type="radio" checked={reason === "DEACTIVATE_DISCONTINUED"} onChange={() => setReason("DEACTIVATE_DISCONTINUED")} />🚫 ซัพพลายเออร์เลิกขาย / เลิกใช้</label>
          </div>
        ) : (
          <>
            {mode === "CREATE_ITEM" ? <label className="text-sm">หมวดวัตถุดิบ / วัสดุ<select className={field} value={category} onChange={(event) => applyCategory(event.target.value)}>{FNB_ITEM_CATEGORIES.map((key) => <option key={key} value={key}>{FNB_CATEGORY_LABEL[key]}</option>)}</select></label> : null}
            {mode === "CREATE_ITEM" ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="text-sm">รหัสย่อเรียกในร้าน *<input className={field} value={code} placeholder="FT-WATER หรือ X380006" onChange={(event) => { const next = event.target.value.toUpperCase(); setCode(next); if (/^X\d+/.test(next) && !external.trim()) setExternal(next); }} /></label>
                <label className="text-sm">รหัสคลังจีน / รหัสบิล (ไม่บังคับ)<input className={field} value={external} placeholder="X380006" onChange={(event) => { const next = event.target.value.toUpperCase(); setExternal(next); if (!code.trim()) setCode(next); }} /></label>
              </div>
            ) : null}
            <label className="text-sm">ชื่อวัตถุดิบ / วัสดุ (ภาษาไทย) *<input className={field} value={name} placeholder="ไส้กรองแบบผสมสำหรับเครื่องน้ำบริสุทธิ์" onChange={(event) => setName(event.target.value)} /></label>
            <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50/50 p-3">
              <div className="flex items-start justify-between gap-2"><p className="text-sm font-semibold">หน่วยนับ</p><QuickAddUomButton isSuperAdmin={uomAdmin} onCreated={addUom} /></div>
              <label className="text-sm">หน่วยย่อยที่สุด<select className={field} value={baseValue} onChange={(event) => {
                const value = event.target.value;
                if (value === "g" || value === "ml") { setRecipeUom(value); setBaseUom(value); return; }
                setRecipeUom("pcs");
                setBaseUom(value);
                if (countUom === value) setRecipePer("1");
              }}>
                <optgroup label="⚖️ ตวงตามน้ำหนัก / ปริมาตร">
                  <option value="g">กรัม (g)</option>
                  <option value="ml">มิลลิลิตร (ml)</option>
                </optgroup>
                <optgroup label="🔢 นับรายหน่วยย่อย (ลักษณะนาม)">
                  {pieceUnits.map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}
                  {baseUom && recipeUom === "pcs" && !pieceUnits.some((row) => row.uomNameTh === baseUom) ? <option value={baseUom}>{baseUom}</option> : null}
                </optgroup>
              </select></label>
              <label className="text-sm">หน่วยนับสต็อกหน้าร้าน<select className={field} value={countUom} onChange={(event) => { setCountUom(event.target.value); if (recipeUom === "pcs" && event.target.value === baseUom) setRecipePer("1"); }}>{countList.map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}{countList.some((row) => row.uomNameTh === countUom) ? null : <option value={countUom}>{countUom}</option>}</select></label>
              {sameCount ? <p className="text-sm text-emerald-800">นับสต็อกราย{baseUom}โดยตรง (1 {countUom} = 1 {baseUom})</p> : <label className="text-sm">1 {countUom || "หน่วยนับ"} มีกี่ {baseDisplay}<input className={field} inputMode="decimal" value={recipePer} placeholder="25 หรือ 1000" onChange={(event) => setRecipePer(event.target.value)} /></label>}
              <label className="text-sm">หน่วยรับซื้อ<select className={field} value={purchaseUom} onChange={(event) => setPurchaseUom(event.target.value)}>{purchaseChoices.map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}{purchaseChoices.some((row) => row.value === purchaseUom) ? null : <option value={purchaseUom}>{purchaseUom}</option>}</select></label>
              {samePurchase ? <p className="text-sm text-emerald-800">ซื้อแยกเป็นราย{countUom}ตรงกับหน่วยนับสต็อก (ไม่มียกลัง)</p> : <label className="text-sm">1 {purchaseUom} มีกี่ {countUom}<input className={field} inputMode="decimal" value={packs} placeholder="20" onChange={(event) => setPacks(event.target.value)} /></label>}
            </div>
            <label className="text-sm">รูปถ่ายฉลาก/สินค้าจริง (ไม่บังคับ)<input className="text-sm" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); }} /></label>
            {photoUrl ? <img src={photoUrl} alt="ฉลาก" className="h-20 w-20 rounded object-cover" /> : null}
            <details className="rounded-lg border bg-slate-50 p-3 text-sm">
              <summary className="cursor-pointer font-medium">⚙️ ตั้งค่าเพิ่มเติม (ไม่บังคับ — ค่อยไปกรอกเพิ่มทีหลังในหน้าทะเบียนหลักได้)</summary>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label>อายุเก็บรักษา<input className={field} inputMode="numeric" value={shelfValue} onChange={(event) => setShelfValue(event.target.value)} /></label>
                <label>หน่วยอายุ<select className={field} value={shelfUnit} onChange={(event) => setShelfUnit(event.target.value)}><option value="DAYS">วัน</option><option value="MONTHS">เดือน</option></select></label>
                <label className="col-span-2">รอบนับสต็อก<select className={field} value={schedule} onChange={(event) => setSchedule(event.target.value)}><option value="">ค่าเริ่มต้นตามหมวด</option><option value="DAILY">ทุกวัน</option><option value="EVERY_3_DAYS">ทุก 3 วัน</option><option value="WEEKLY_2X">สัปดาห์ละ 2 ครั้ง</option><option value="WEEKLY_1X">สัปดาห์ละครั้ง</option><option value="MONTHLY_ONLY">เดือนละครั้ง</option></select></label>
                <label className="col-span-2">กลุ่มตู้โชว์หน้าร้าน<select className={field} value={displayGroup} onChange={(event) => setDisplayGroup(event.target.value)}><option value="">ไม่มี</option>{FNB_DISPLAY_SUB_GROUPS.map((group) => <option key={group.code} value={group.code}>{group.label}</option>)}</select></label>
              </div>
            </details>
          </>
        )}
        <label className="text-sm">หมายเหตุสั้นๆ (ไม่บังคับ)<textarea className="min-h-16 w-full rounded-md border px-2 py-2" value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <button type="button" className="w-full rounded-md bg-[#DC2626] px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void submit()}>{busy ? "กำลังส่ง..." : "ส่งคำขอและเปิดใช้ชั่วคราว"}</button>
      </div>
    </div>
  );
}
