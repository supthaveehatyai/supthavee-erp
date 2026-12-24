"use client";

import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { formatFnbDateYYMMDD } from "@/lib/fnb/date-format";
import {
  calcExpiryDateFromMfg,
  dateStampMode,
  expiryAlertBadgeMeta,
  parseChinese8DigitDate,
  shelfLifeUnit,
  type DateStampMode,
  type ShelfLifeUnit,
} from "@/lib/utils/fnb-expiry";

export type ExpiryLotDraft = {
  entry_mode: DateStampMode;
  mfg_date: string;
  stamp_raw: string;
  shelf_life_value: string;
  shelf_life_unit: ShelfLifeUnit;
  expiry_date: string;
  qty: string;
  carton_qty?: string;
  loose_qty?: string;
};

export function emptyExpiryLot(input?: {
  mode?: string | null;
  shelfLifeValue?: number | null;
  shelfLifeUnit?: string | null;
  initialQty?: number;
  packsPerCarton?: number;
}): ExpiryLotDraft {
  const qty = Number(input?.initialQty) || 0;
  const packs = Number(input?.packsPerCarton) || 0;
  return {
    entry_mode: dateStampMode(input?.mode),
    mfg_date: "",
    stamp_raw: "",
    shelf_life_value: String(input?.shelfLifeValue && input.shelfLifeValue > 0 ? input.shelfLifeValue : 12),
    shelf_life_unit: shelfLifeUnit(input?.shelfLifeUnit),
    expiry_date: "",
    qty: qty > 0 ? String(qty) : "",
    ...(qty > 0 && packs > 1 ? {
      carton_qty: String(Math.floor(qty / packs)),
      loose_qty: String(Math.round((qty % packs) * 100) / 100),
    } : {}),
  };
}

export function resolvedMfgDate(lot: ExpiryLotDraft): string | null {
  if (lot.entry_mode !== "MFD") return null;
  return parseChinese8DigitDate(lot.mfg_date) || parseChinese8DigitDate(lot.stamp_raw);
}

export function resolvedExpiry(lot: ExpiryLotDraft): string | null {
  if (lot.entry_mode === "EXP") return parseChinese8DigitDate(lot.expiry_date) || parseChinese8DigitDate(lot.stamp_raw);
  const mfg = resolvedMfgDate(lot);
  return mfg ? calcExpiryDateFromMfg(mfg, Number(lot.shelf_life_value), lot.shelf_life_unit) : null;
}

function ExpiryBadge({ iso }: { iso: string | null }) {
  if (!iso) return <p className="text-xs text-slate-500">กรอกวันที่แล้วระบบจะคำนวณวันหมดอายุ</p>;
  const meta = expiryAlertBadgeMeta(iso);
  const warn = meta.tier === "EXPIRED" || meta.tier === "RED" || meta.tier === "ORANGE" ? " · 🚨 ใกล้หมดอายุ! รีบใช้ก่อน FEFO" : "";
  return <p className={`rounded-md px-2 py-1 text-sm ${meta.badgeClass}`}>➡️ หมดอายุ: {formatFnbDateYYMMDD(iso)}{meta.label ? ` · ${meta.label}` : ""}{warn}</p>;
}

export function MfdExpiryLotEditor(props: {
  lots: ExpiryLotDraft[];
  onChange: (lots: ExpiryLotDraft[]) => void;
  countUom: string;
  expectedQty?: number;
  allowDecimal?: boolean;
  defaults?: { mode?: string | null; shelfLifeValue?: number | null; shelfLifeUnit?: string | null };
  packsPerCarton?: number;
}) {
  const sum = props.lots.reduce((total, lot) => total + (Number(lot.qty) || 0), 0);
  function patch(index: number, next: Partial<ExpiryLotDraft>) {
    props.onChange(props.lots.map((lot, lotIndex) => {
      if (lotIndex !== index) return lot;
      const merged = { ...lot, ...next };
      const expected = props.expectedQty || 0;
      if (index === 0 && props.lots.length === 1 && resolvedExpiry(merged) && (!merged.qty || Number(merged.qty) <= 0) && expected > 0) {
        const packs = props.packsPerCarton || 0;
        return {
          ...merged,
          qty: String(expected),
          ...(packs > 1 ? {
            carton_qty: String(Math.floor(expected / packs)),
            loose_qty: String(Math.round((expected % packs) * 100) / 100),
          } : {}),
        };
      }
      return merged;
    }));
  }
  return (
    <div className="space-y-2">
      {props.lots.map((lot, index) => {
        const expiry = resolvedExpiry(lot);
        return (
          <div key={index} className="space-y-2 rounded-lg border border-slate-200 bg-white p-2">
            <div className="flex flex-wrap gap-2 text-xs">
              <button type="button" className={`rounded-full px-2 py-1 ${lot.entry_mode === "MFD" ? "bg-[var(--fnb-brand)] text-white" : "bg-slate-100"}`} onClick={() => patch(index, { entry_mode: "MFD" })}>🏭 วันผลิต + อายุ (สินค้าจีน)</button>
              <button type="button" className={`rounded-full px-2 py-1 ${lot.entry_mode === "EXP" ? "bg-[var(--fnb-brand)] text-white" : "bg-slate-100"}`} onClick={() => patch(index, { entry_mode: "EXP" })}>📅 วันหมดอายุตรง (EXP)</button>
              <button type="button" className="ml-auto text-red-700" onClick={() => props.onChange(props.lots.filter((_, lotIndex) => lotIndex !== index))}>🗑️ ลบล็อต</button>
            </div>
            {lot.entry_mode === "MFD" ? (
              <div className="grid gap-2 md:grid-cols-3">
                <label className="text-xs">วันที่ผลิต (MFD)
                  <input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" type="date" value={lot.mfg_date} onChange={(event) => patch(index, { mfg_date: event.target.value, stamp_raw: event.target.value })} />
                  <input className="mt-1 h-9 w-full rounded-md border px-2 text-sm" placeholder="เช่น 20261021 หรือ 21/10/2569" value={lot.stamp_raw} onChange={(event) => {
                    const raw = event.target.value;
                    const parsed = parseChinese8DigitDate(raw);
                    patch(index, { stamp_raw: raw, mfg_date: parsed || lot.mfg_date });
                  }} />
                </label>
                <label className="text-xs">อายุวัตถุดิบ
                  <span className="mt-1 flex gap-1">
                    <input className="h-10 w-20 rounded-md border px-2 text-sm" type="number" min={1} step={1} value={lot.shelf_life_value} onChange={(event) => patch(index, { shelf_life_value: event.target.value })} />
                    <select className="h-10 rounded-md border px-2 text-sm" value={lot.shelf_life_unit} onChange={(event) => patch(index, { shelf_life_unit: shelfLifeUnit(event.target.value) })}>
                      <option value="DAYS">วัน</option>
                      <option value="MONTHS">เดือน</option>
                      <option value="YEARS">ปี</option>
                    </select>
                  </span>
                </label>
                <div className="self-end"><ExpiryBadge iso={expiry} /></div>
              </div>
            ) : (
              <div className="grid gap-2 md:grid-cols-2">
                <label className="text-xs">วันหมดอายุ (EXP)
                  <input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" type="date" value={lot.expiry_date} onChange={(event) => patch(index, { expiry_date: event.target.value })} />
                </label>
                <div className="self-end"><ExpiryBadge iso={expiry} /></div>
              </div>
            )}
            {(props.packsPerCarton || 0) > 1 ? (
              <div className="flex flex-wrap items-end gap-2 text-xs">
                <label>[ <input className="h-10 w-16 rounded-md border px-2 text-sm" type="number" min={0} value={lot.carton_qty || ""} onChange={(event) => {
                  const cartons = event.target.value;
                  const loose = lot.loose_qty || "0";
                  patch(index, { carton_qty: cartons, qty: String((Number(cartons) || 0) * (props.packsPerCarton || 1) + (Number(loose) || 0)) });
                }} /> ] ลัง</label>
                <label>[ <input className="h-10 w-16 rounded-md border px-2 text-sm" type="number" min={0} value={lot.loose_qty || ""} onChange={(event) => {
                  const loose = event.target.value;
                  patch(index, { loose_qty: loose, qty: String((Number(lot.carton_qty) || 0) * (props.packsPerCarton || 1) + (Number(loose) || 0)) });
                }} /> ] {props.countUom}</label>
              </div>
            ) : (
              <label className="text-xs">จำนวนล็อตนี้
                <span className="mt-1 flex items-center gap-2">
                  <FnbQtyInput value={lot.qty} allowDecimal={props.allowDecimal} onChange={(value) => patch(index, { qty: value })} />
                  <strong>{props.countUom}</strong>
                </span>
              </label>
            )}
          </div>
        );
      })}
      <button type="button" className="text-sm text-[var(--fnb-brand)]" onClick={() => props.onChange([...props.lots, emptyExpiryLot(props.defaults)])}>+ เพิ่มล็อตวันผลิต/วันหมดอายุอื่น</button>
      {props.expectedQty != null && sum < props.expectedQty ? <p className="text-sm font-semibold text-red-700">🔴 ข้อมูลวันหมดอายุยังไม่ครบ (ระบุแล้ว {sum} / {props.expectedQty} {props.countUom}) — บันทึกได้ทันที แล้วกลับมากรอกต่อ</p> : null}
      {props.expectedQty != null && sum >= props.expectedQty ? <p className="text-sm text-emerald-800">รวมล็อตที่ระบุ: {sum} / {props.expectedQty} {props.countUom}</p> : null}
    </div>
  );
}
