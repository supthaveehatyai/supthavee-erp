"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveItemUomLadderAction } from "@/lib/actions/fnb-zone-uom";

export function UomLadderModal(props: {
  brand: string;
  branch: string;
  itemId: string;
  code: string;
  name: string;
  countUom: string;
  recipeUom: string;
  recipePer: number;
  baseUomLabel?: string;
  packsPerCarton?: number;
  cartonUomLabel?: string;
  locked: boolean;
  admin: boolean;
  quick?: boolean;
  onClose: () => void;
  onSkip?: () => void;
  onSaved: () => void;
}) {
  const suggestPack = /CROISSANT|PUFF|PIE|ครัวซอง|พัฟ|พาย/i.test(`${props.code} ${props.name}`);
  const masterCarton = (props.packsPerCarton ?? 0) >= 2;
  const [rows, setRows] = useState(props.quick && suggestPack ? [{ name: "แพ็ค", qty: "4" }] : masterCarton ? [{ name: props.cartonUomLabel || "ลัง", qty: String(props.packsPerCarton) }] : [{ name: "กล่อง", qty: "12" }, { name: "ลัง", qty: "" }]);
  const [reason, setReason] = useState(props.quick ? "พนักงานกำหนดหน่วยนับหลังร้านครั้งแรก" : "");
  const [confirmed, setConfirmed] = useState(props.quick === true);
  const [busy, setBusy] = useState(false);
  const readOnly = props.locked && !props.admin;
  const preview = rows.filter((row) => row.name.trim() && Number(row.qty) > 0).map((row) => `${row.name.trim()} (${row.qty} ${props.countUom})`);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center">
      <form className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-auto rounded-xl bg-white p-4" onSubmit={(event) => {
        event.preventDefault();
        if (readOnly) return;
        if (!confirmed || reason.trim().length < 3) { toast.error("ติ๊กยืนยันและกรอกเหตุผลก่อนบันทึก"); return; }
        setBusy(true);
        void saveItemUomLadderAction({
          brand: props.brand,
          branchCode: props.branch,
          itemId: props.itemId,
          countUom: props.countUom,
          recipeUom: props.recipeUom,
          recipePer: props.recipePer,
          rows: rows.map((row) => ({ name: row.name, qty: Number(row.qty) || 0 })),
          reason,
        }).then((saved) => {
          setBusy(false);
          if (saved.error || !saved.data.ok) toast.error(saved.error || "บันทึกหน่วยนับไม่สำเร็จ");
          else { toast.success("บันทึกหน่วยนับแล้ว ใช้ต่อได้ทันที"); props.onSaved(); props.onClose(); }
        });
      }}>
        <h2 className="font-semibold">{props.quick ? "กำหนดหน่วยแพ็ค/กล่องหลังร้าน" : "ตั้งค่าอัตราแปลงหน่วยนับ (UOM Conversion)"}: {props.code} · {props.name}</h2>
        <p className="text-sm">หน่วยนับสต็อกหลัก: {props.countUom}{props.baseUomLabel && props.recipePer > 1 ? ` (1 ${props.countUom} = ${props.recipePer.toLocaleString()} ${props.baseUomLabel} — เลือกนับแยกเป็น '${props.baseUomLabel}' ได้ในช่องเลือกหน่วย)` : ` · หน่วยสูตร ${props.recipeUom} · 1 ${props.countUom} = ${props.recipePer.toLocaleString()} ${props.recipeUom}`}</p>
        {readOnly ? <p className="rounded-md bg-slate-100 px-2 py-1 text-sm">🔒 ล็อกหน่วยนับมาตรฐานแล้ว ดูอัตราได้อย่างเดียว</p> : null}
        {rows.map((row, index) => (
          <div key={index} className="flex gap-2 text-sm">
            <input className="h-10 flex-1 rounded-md border px-2" placeholder="กล่อง / แพ็ค / ลัง" value={row.name} disabled={readOnly} onChange={(event) => setRows((current) => current.map((line, lineIndex) => lineIndex === index ? { ...line, name: event.target.value } : line))} />
            <span className="self-center">1 =</span>
            <input className="h-10 w-20 rounded-md border px-2" type="number" min={1} value={row.qty} disabled={readOnly} onChange={(event) => setRows((current) => current.map((line, lineIndex) => lineIndex === index ? { ...line, qty: event.target.value } : line))} />
            <span className="self-center">{props.countUom}</span>
          </div>
        ))}
        {readOnly ? null : <button type="button" className="text-sm text-[var(--fnb-brand)]" onClick={() => setRows((current) => [...current, { name: "", qty: "" }])}>+ เพิ่มขนาดบรรจุ</button>}
        <p className="text-sm">{preview.map((label) => <span key={label} className="mr-2 rounded-full bg-slate-100 px-2 py-1">{label}</span>)}</p>
        {readOnly ? null : (
          <>
            <div className="rounded-md bg-orange-50 px-3 py-2 text-sm text-orange-950">ตรวจสอบการเปลี่ยนแปลง: ค่าที่กรอกตอนนี้จะเป็นค่าใหม่ {preview.join(" , ") || "ไม่มีหน่วยบรรจุ"}</div>
            <label className="block text-sm">เหตุผลการตั้งค่า / แก้ไขหน่วยนับ
              <input className="mt-1 h-10 w-full rounded-md border px-2" required minLength={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="เช่น ตั้งค่าตามกล่องเค้กจริงหน้าร้าน 1 กล่องมี 12 ชิ้น" />
            </label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />ยืนยันว่าตรวจเทียบค่าเดิมกับค่าใหม่แล้ว</label>
            <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={busy}>{busy ? "กำลังบันทึก..." : props.quick ? "💾 บันทึกและใช้หน่วยนี้ทันที" : "บันทึกหน่วยนับ"}</button>
            {props.quick ? <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => (props.onSkip || props.onClose)()}>นับเป็นชิ้นเดี่ยวไปก่อน</button> : null}
          </>
        )}
        <button type="button" className="text-sm underline" onClick={props.onClose}>ปิด</button>
      </form>
    </div>
  );
}
