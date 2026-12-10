"use client";

import { useState, type ReactNode } from "react";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";
import type { FnbStageConfirmation } from "@/types/fnb";

export function findSection(rows: FnbStageConfirmation[], keys: string[]): FnbStageConfirmation | null {
  return rows.find((row) => keys.includes(row.sectionKey)) ?? null;
}

export function hhmm(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date)} น.`;
}

export function UnsavedDraftBar({ sectionNo }: { sectionNo: number }) {
  return (
    <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950 ring-1 ring-amber-300">
      ⚠️ เลือกข้อมูลไว้แล้ว (ยังไม่บันทึกเข้าระบบ) — กดปุ่ม &quot;💾 บันทึกยืนยันหมวดที่ {sectionNo}&quot; เพื่อส่งให้เพื่อนร่วมกะและผู้บริหารเห็น
    </p>
  );
}

export function LockedSectionCard({ row, summary, onRevise, hideTitle }: { row: FnbStageConfirmation; summary: ReactNode; onRevise?: () => void; hideTitle?: boolean }) {
  const [zoom, setZoom] = useState("");
  const overrideName = typeof row.payload.override_by_name === "string" ? row.payload.override_by_name : "";
  const overrideReason = typeof row.payload.override_reason === "string" ? row.payload.override_reason : row.lastEditReason || "";
  return (
    <div className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm leading-6 text-emerald-950">
      {hideTitle ? null : <p className="font-semibold">{row.sectionTitle}</p>}
      <div className="whitespace-pre-line">{summary}</div>
      {row.photoUrls.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {row.photoUrls.map((url) => (
            <button key={url} type="button" data-nav="1" className="overflow-hidden rounded-lg" onClick={() => setZoom(url)}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="" className="h-20 w-20 rounded-lg object-cover" />
            </button>
          ))}
        </div>
      ) : null}
      <p>ผู้นำเข้าข้อมูล: {row.confirmedByName} · {hhmm(row.confirmedAt)}</p>
      {overrideName ? <p>🛠️ ช่วยเหลือ/แก้ไขโดย: {overrideName} (เหตุผล: {overrideReason})</p> : null}
      {onRevise ? <button type="button" className="font-semibold underline" onClick={onRevise}>✏️ แก้ไขข้อมูลหมวดนี้ (ระบุเหตุผล)</button> : null}
      {zoom ? <PhotoLightbox src={zoom} label={row.sectionTitle || "รูปที่บันทึก"} onClose={() => setZoom("")} /> : null}
    </div>
  );
}
