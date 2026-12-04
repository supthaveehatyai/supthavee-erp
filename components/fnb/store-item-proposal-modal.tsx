"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listStoreItemProposalContextAction, submitStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { FNB_CATEGORY_LABEL, FNB_DISPLAY_SUB_GROUPS, FNB_ITEM_CATEGORIES, FNB_RECIPE_UOMS } from "@/types/fnb";

const field = "h-10 w-full rounded-md border px-2 text-sm";
type Mode = "CREATE_ITEM" | "UPDATE_ITEM" | "REMOVE_NONEXISTENT";

export function StoreItemProposalModal({ brand, branch, onClose }: { brand: string; branch: string; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("CREATE_ITEM");
  const [items, setItems] = useState<Awaited<ReturnType<typeof listStoreItemProposalContextAction>>["data"]["items"]>([]);
  const [itemId, setItemId] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("RAW_MATERIAL");
  const [recipeUom, setRecipeUom] = useState("g");
  const [countUom, setCountUom] = useState("ชิ้น");
  const [recipePer, setRecipePer] = useState("1");
  const [purchaseUom, setPurchaseUom] = useState("แพ็ค");
  const [shelfValue, setShelfValue] = useState("");
  const [shelfUnit, setShelfUnit] = useState("MONTHS");
  const [schedule, setSchedule] = useState("WEEKLY_2X");
  const [displayGroup, setDisplayGroup] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [reason, setReason] = useState("REMOVE_NONEXISTENT");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void listStoreItemProposalContextAction(brand).then((loaded) => setItems(loaded.data.items));
  }, [brand]);
  function take(id: string) {
    setItemId(id);
    const item = items.find((row) => row.id === id);
    if (!item) return;
    setName(item.name);
    setCategory(item.category || "RAW_MATERIAL");
    setRecipeUom(item.recipeUom || "g");
    setCountUom(item.countUom);
    setRecipePer(String(item.recipePer || 1));
    setPurchaseUom(item.purchaseUom);
    setShelfValue(String(item.shelfValue || ""));
    setShelfUnit(item.shelfUnit || "MONTHS");
    setSchedule(item.schedule || "WEEKLY_2X");
    setDisplayGroup(item.displayGroup);
  }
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
    setBusy(true);
    const saved = await submitStoreItemProposalAction({
      brand,
      branchCode: branch,
      mode: mode === "REMOVE_NONEXISTENT" ? (reason === "DEACTIVATE_DISCONTINUED" ? "DEACTIVATE_DISCONTINUED" : "REMOVE_NONEXISTENT") : mode,
      itemId,
      shortCode: code,
      name,
      category,
      recipeUom,
      countUom,
      recipePer: Number(recipePer) || 1,
      purchaseUom,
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
    onClose();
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
        {mode === "CREATE_ITEM" ? <label className="text-sm">รหัสย่อ<input className={field} value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} /></label> : null}
        {mode !== "REMOVE_NONEXISTENT" ? (
          <>
            <label className="text-sm">ชื่อไทย<input className={field} value={name} onChange={(event) => setName(event.target.value)} /></label>
            {mode === "CREATE_ITEM" ? <label className="text-sm">หมวดวัตถุดิบ<select className={field} value={category} onChange={(event) => setCategory(event.target.value)}>{FNB_ITEM_CATEGORIES.map((key) => <option key={key} value={key}>{FNB_CATEGORY_LABEL[key]}</option>)}</select></label> : null}
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm">หน่วยสูตร<select className={field} value={recipeUom} onChange={(event) => setRecipeUom(event.target.value)}>{FNB_RECIPE_UOMS.map((unit) => <option key={unit}>{unit}</option>)}</select></label>
              <label className="text-sm">หน่วยนับสต็อก<input className={field} value={countUom} onChange={(event) => setCountUom(event.target.value)} /></label>
              <label className="text-sm">ปริมาณสูตรต่อหน่วยนับ<input className={field} inputMode="decimal" value={recipePer} onChange={(event) => setRecipePer(event.target.value)} /></label>
              <label className="text-sm">หน่วยรับซื้อ<input className={field} value={purchaseUom} onChange={(event) => setPurchaseUom(event.target.value)} /></label>
              <label className="text-sm">อายุเก็บรักษา<input className={field} inputMode="numeric" value={shelfValue} onChange={(event) => setShelfValue(event.target.value)} /></label>
              <label className="text-sm">หน่วยอายุ<select className={field} value={shelfUnit} onChange={(event) => setShelfUnit(event.target.value)}><option value="DAYS">วัน</option><option value="MONTHS">เดือน</option></select></label>
            </div>
            <label className="text-sm">รอบนับสต็อก<select className={field} value={schedule} onChange={(event) => setSchedule(event.target.value)}><option value="DAILY">ทุกวัน</option><option value="EVERY_3_DAYS">ทุก 3 วัน</option><option value="WEEKLY_2X">สัปดาห์ละ 2 ครั้ง</option><option value="WEEKLY_1X">สัปดาห์ละครั้ง</option><option value="MONTHLY_ONLY">เดือนละครั้ง</option></select></label>
            <label className="text-sm">กลุ่มตู้โชว์หน้าร้าน<select className={field} value={displayGroup} onChange={(event) => setDisplayGroup(event.target.value)}><option value="">ไม่มี</option>{FNB_DISPLAY_SUB_GROUPS.map((group) => <option key={group.code} value={group.code}>{group.label}</option>)}</select></label>
            <label className="text-sm">รูปถ่ายฉลาก/ถุงจริง<input className="text-sm" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); }} /></label>
            {photoUrl ? <img src={photoUrl} alt="ฉลาก" className="h-20 w-20 rounded object-cover" /> : null}
          </>
        ) : (
          <div className="space-y-2 text-sm">
            <label className="flex gap-2"><input type="radio" checked={reason === "REMOVE_NONEXISTENT"} onChange={() => setReason("REMOVE_NONEXISTENT")} />🗑️ ไม่มีวัตถุดิบนี้จริงในร้าน</label>
            <label className="flex gap-2"><input type="radio" checked={reason === "DEACTIVATE_DISCONTINUED"} onChange={() => setReason("DEACTIVATE_DISCONTINUED")} />🚫 ซัพพลายเออร์เลิกขาย / เลิกใช้</label>
          </div>
        )}
        <label className="text-sm">หมายเหตุ<textarea className="min-h-16 w-full rounded-md border px-2 py-2" value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <button type="button" className="w-full rounded-md bg-[#DC2626] px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void submit()}>{busy ? "กำลังส่ง..." : "ส่งคำขอและเปิดใช้ชั่วคราว"}</button>
      </div>
    </div>
  );
}
