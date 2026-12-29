"use client";

import { useState } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { issueCatchWeightProduceSliceAction } from "@/lib/actions/fnb-produce";
import { produceProfile } from "@/lib/utils/fnb-format";

export function ProduceSliceFields(props: {
  label: string;
  usablePerPiece: number;
  pieces: string;
  grams: string;
  onPieces: (value: string) => void;
  onGrams: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm">จำนวนที่หยิบมาหั่น *
        <span className="mt-1 flex items-center gap-2">
          <FnbQtyInput className="h-10 w-24" min={1} value={props.pieces} onChange={props.onPieces} />
          <strong>{props.label}</strong>
        </span>
      </label>
      <label className="text-sm">น้ำหนักเนื้อหลังหั่น (ถ้าสะดวกชั่ง)
        <span className="mt-1 flex items-center gap-2">
          <FnbQtyInput className="h-10 w-28" value={props.grams} onChange={props.onGrams} />
          <strong>g</strong>
        </span>
        <span className="mt-1 block text-xs text-slate-500">เว้นว่างได้ — หากไม่กรอก ระบบใช้ค่าเฉลี่ย ~{props.usablePerPiece} g/{props.label} แทนอัตโนมัติ</span>
      </label>
    </div>
  );
}

export function ProduceSliceForm(props: {
  items: { id: string; short_code: string; name_th: string; is_catch_weight_produce?: boolean; piece_uom_label?: string; avg_gross_grams_per_piece?: number; prep_yield_pct?: number }[];
  branch: string;
  workDate: string;
  actorSource: string;
  brand: string;
  staffName: string;
  shiftInstance: string;
  locations?: { locationCode: string; locationNameTh: string; zoneType: string; shortLabel?: string }[];
  onSaved: () => void;
}) {
  const fruits = props.items.filter((item) => item.is_catch_weight_produce === true);
  const [itemId, setItemId] = useState(fruits[0]?.id ?? "");
  const [pieces, setPieces] = useState("1");
  const [grams, setGrams] = useState("");
  const [photo, setPhoto] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [sourceCode, setSourceCode] = useState("");
  const back = props.locations?.find((row) => row.zoneType === "BACKROOM");
  const subStock = props.locations?.find((row) => row.zoneType === "SUB_STOCK");
  const warehouse = props.locations?.find((row) => row.zoneType === "WAREHOUSE");
  const availableCodes = [subStock?.locationCode, back?.locationCode, warehouse?.locationCode].filter(
    (code): code is string => Boolean(code),
  );
  const defaultSource = subStock?.locationCode || back?.locationCode || warehouse?.locationCode || "";
  const picked = sourceCode && availableCodes.includes(sourceCode) ? sourceCode : "";
  const fromCode = picked || defaultSource;
  const isNonDefaultSource = Boolean(subStock?.locationCode && fromCode && fromCode !== subStock.locationCode);
  const item = fruits.find((row) => row.id === itemId) ?? fruits[0];
  const profile = produceProfile(item);
  if (!item) return <p className="text-sm text-slate-600">ยังไม่มีผลไม้สดที่เปิดโหมดนับคู่ในแบรนด์นี้</p>;
  return (
    <div className="space-y-3 rounded-lg bg-white p-3">
      <label className="block text-sm">ผลไม้สด
        <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={item.id} onChange={(event) => setItemId(event.target.value)}>
          {fruits.map((row) => <option key={row.id} value={row.id}>{row.short_code} · {row.name_th}</option>)}
        </select>
      </label>
      <ProduceSliceFields label={profile.label} usablePerPiece={profile.usablePerPiece} pieces={pieces} grams={grams} onPieces={setPieces} onGrams={setGrams} />
      {availableCodes.length > 0 ? (
        <div className="space-y-1">
          <label className="block text-xs font-medium text-slate-600">
            ตัดสต็อกต้นทางจากคลัง
            <select
              className={`mt-1 h-10 w-full rounded-md border px-3 text-sm font-medium transition-colors ${
                isNonDefaultSource
                  ? "border-amber-400 bg-amber-50 text-amber-950"
                  : "border-slate-200 bg-white text-slate-900"
              }`}
              value={fromCode}
              onChange={(event) => setSourceCode(event.target.value)}
            >
              {subStock?.locationCode ? (
                <option value={subStock.locationCode}>
                  🧊 ใต้เคาน์เตอร์ & ตู้แช่เย็น (ค่าเริ่มต้น)
                </option>
              ) : null}
              {back?.locationCode ? (
                <option value={back.locationCode}>
                  📦 คลังหลังร้าน
                </option>
              ) : null}
              {warehouse?.locationCode ? (
                <option value={warehouse.locationCode}>
                  🏢 ชั้น 2 / โกดัง
                </option>
              ) : null}
            </select>
          </label>
          {isNonDefaultSource ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
              <span>
                ⚠️ รอบนี้เลือกตัดจาก <strong>{fromCode === back?.locationCode ? "คลังหลังร้าน" : fromCode === warehouse?.locationCode ? "ชั้น 2 / โกดัง" : fromCode}</strong> (หลังบันทึกจะกลับเป็น ใต้เคาน์เตอร์ & ตู้แช่เย็น อัตโนมัติ)
              </span>
              <button
                type="button"
                className="font-semibold text-amber-950 underline"
                onClick={() => setSourceCode(subStock?.locationCode || "")}
              >
                กลับค่าเริ่มต้น
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      <LiveWatermarkCamera branchCode={props.branch} stage="WIP" staffName={props.staffName} taskTitle={`หั่น${item.name_th}`} liveCameraOnly onUploadingChange={setUploadingPhoto} onUploaded={setPhoto} />
      {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy || uploadingPhoto} onClick={() => {
        if (busy || uploadingPhoto) return;
        const pieceCount = Math.trunc(Number(pieces) || 0);
        if (grams !== "" && Number(grams) > 0 && pieceCount > 0) {
          const avgNetPerPiece = Number(grams) / pieceCount;
          if (avgNetPerPiece > 125 || avgNetPerPiece < 40) {
            const ok = window.confirm(`น้ำหนักเนื้อหลังหั่นเฉลี่ย ${Math.round(avgNetPerPiece)} g/${profile.label} (${Number(grams)} g จาก ${pieceCount} ${profile.label}) ${avgNetPerPiece > 125 ? "สูงกว่าปกติ — กรุณาตรวจว่ากดปุ่ม Tare ตัดน้ำหนักกล่อง/ภาชนะบนตาชั่งแล้ว" : "ต่ำกว่าปกติ"}\nกด "ตกลง" หากน้ำหนักเนื้อล้วนถูกต้องแล้ว หรือกด "ยกเลิก" เพื่อชั่งใหม่`);
            if (!ok) return;
          }
        }
        setBusy(true);
        void issueCatchWeightProduceSliceAction({
          branch_code: props.branch,
          work_date: props.workDate,
          shift_instance: props.shiftInstance,
          item_id: item.id,
          piece_count: pieceCount,
          actual_sliced_grams: grams === "" ? null : Number(grams),
          photo_urls: photo ? [photo] : [],
          notes: `หั่น${item.name_th}`,
          actor_source: props.actorSource,
          brand_lock: props.brand,
          ...(fromCode ? { from_location_code: fromCode } : {}),
        }).then((saved) => {
          if (saved.error || !saved.data.ok) toast.error(saved.error || saved.data.message || "บันทึกหั่นผลไม้ไม่สำเร็จ");
          else { setPhoto(""); setSourceCode(""); toast.success(saved.data.sticker || `บันทึกหั่น${item.name_th}แล้ว`); props.onSaved(); }
        }).finally(() => setBusy(false));
      }}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : busy ? "⏳ กำลังบันทึก..." : `💾 บันทึกหั่น${item.name_th}`}</button>
    </div>
  );
}
