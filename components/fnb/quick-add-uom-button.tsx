"use client";

import { useState } from "react";
import { toast } from "sonner";
import { createFnbMasterUomAction } from "@/lib/actions/fnb-items";
import type { FnbMasterUomRow } from "@/types/fnb";

export function QuickAddUomButton({ isSuperAdmin, onCreated }: { isSuperAdmin: boolean; onCreated: (uom: FnbMasterUomRow) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [tier, setTier] = useState<"COUNT_AND_BUY" | "PURCHASE_ONLY" | "BASE_AND_COUNT">("COUNT_AND_BUY");
  const [recipes, setRecipes] = useState<string[]>(["pcs", "g", "ml"]);
  const [oneToOne, setOneToOne] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!isSuperAdmin) return null;
  function toggle(unit: string) {
    setRecipes((current) => current.includes(unit) ? current.filter((row) => row !== unit) : [...current, unit]);
  }
  async function save() {
    setBusy(true);
    const saved = await createFnbMasterUomAction({ uomNameTh: name, tierMode: tier, compatibleRecipeUoms: recipes, defaultOneToOnePcs: oneToOne });
    setBusy(false);
    if (saved.error || !saved.data.ok || !saved.data.uom) { toast.error(saved.error || "เพิ่มหน่วยนับไม่สำเร็จ"); return; }
    onCreated(saved.data.uom);
    toast.success(`เพิ่มหน่วย ${saved.data.uom.uomNameTh} แล้ว`);
    setName("");
    setOpen(false);
  }
  return (
    <div className="text-xs">
      <button type="button" className="rounded-md border border-slate-300 px-2 py-1" onClick={() => setOpen((current) => !current)}>[ ➕ เพิ่มหน่วยนับมาตรฐานใหม่ ]</button>
      {open ? (
        <div className="mt-2 space-y-2 rounded-lg border bg-white p-2">
          <label className="block">ชื่อหน่วยนับภาษาไทย<input className="mt-1 h-9 w-full rounded-md border px-2" value={name} placeholder="เช่น ตลับ, ขด, ถาด" onChange={(event) => setName(event.target.value)} /></label>
          <label className="block">ระดับการใช้งาน
            <select className="mt-1 h-9 w-full rounded-md border px-2" value={tier} onChange={(event) => {
              const next = event.target.value === "PURCHASE_ONLY" ? "PURCHASE_ONLY" : event.target.value === "BASE_AND_COUNT" ? "BASE_AND_COUNT" : "COUNT_AND_BUY";
              setTier(next);
              if (next === "BASE_AND_COUNT") setOneToOne(true);
            }}>
              <option value="COUNT_AND_BUY">ใช้เป็นได้ทั้งหน่วยนับสต็อกย่อย & หน่วยรับซื้อ</option>
              <option value="BASE_AND_COUNT">ใช้เป็นหน่วยย่อยที่สุดรายชิ้น เช่น ใบ/เส้น/เม็ด + หน่วยนับสต็อก & รับซื้อ</option>
              <option value="PURCHASE_ONLY">ใช้เป็นหน่วยสั่งซื้อใหญ่เท่านั้น (ห้ามตั้งเป็นหน่วยนับย่อย)</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-3">
            <span>ใช้ร่วมกับหน่วยสูตร</span>
            {[["pcs", "ชิ้น (pcs)"], ["g", "กรัม (g)"], ["ml", "มิลลิลิตร (ml)"]].map(([unit, label]) => (
              <label key={unit} className="flex items-center gap-1"><input type="checkbox" checked={recipes.includes(unit)} onChange={() => toggle(unit)} />{label}</label>
            ))}
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={oneToOne} onChange={(event) => setOneToOne(event.target.checked)} />เป็นหน่วยนับเดี่ยว 1:1 กับ ชิ้น (pcs)</label>
          <button type="button" className="rounded-md bg-slate-900 px-3 py-1.5 text-white disabled:opacity-60" disabled={busy || !name.trim()} onClick={() => void save()}>{busy ? "กำลังบันทึก..." : "บันทึกหน่วยนับ"}</button>
        </div>
      ) : null}
    </div>
  );
}
