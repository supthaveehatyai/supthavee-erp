"use client";

import { useState } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { savePrecisionCalibrationAction } from "@/lib/actions/fnb-opening-precision";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { equipmentReadingLine, espressoBounds, isSyrupHead, photoIdentity, syrupToleranceG } from "@/lib/fnb/equipment-heads";
import { hhmm } from "@/components/fnb/section-confirm-card";
import type { FnbEquipmentHead, FnbEquipmentReading, FnbStageConfirmation } from "@/types/fnb";

function blank(head: FnbEquipmentHead, saved?: FnbEquipmentReading): FnbEquipmentReading {
  return saved ?? {
    headCode: head.headCode,
    headType: head.headType,
    label: head.label,
    doseG: isSyrupHead(head) ? 0 : head.targetDoseG || 20,
    shots: isSyrupHead(head) ? 0 : 1,
    extractSec: 0,
    yieldG: 0,
    randomG: 0,
    actualG: 0,
    adjusted: false,
    disposition: "RETURN",
    discardNote: "พบเศษสกปรกตกใส่",
    photoUrl: "",
    photoUrls: [],
    warning: "",
  };
}

function photosOf(row: FnbEquipmentReading): string[] {
  return (row.photoUrls?.length ? row.photoUrls : row.photoUrl ? [row.photoUrl] : []).filter(Boolean);
}

export function EquipmentHeadsForm(props: {
  branch: string;
  workDate: string;
  brand: string;
  actorSource: "desktop" | "liff";
  staffName: string;
  heads: FnbEquipmentHead[];
  saved: FnbEquipmentReading[];
  assist: () => { assistReason?: string };
  onDone: () => void;
}) {
  const active = props.heads.filter((head) => head.isActive);
  const [rows, setRows] = useState<FnbEquipmentReading[]>(() => active.map((head) => blank(head, props.saved.find((row) => row.headCode === head.headCode))));
  const [busy, setBusy] = useState(false);
  function patch(code: string, next: Partial<FnbEquipmentReading>) {
    setRows((current) => current.map((row) => row.headCode === code ? { ...row, ...next } : row));
  }
  return (
    <div className="space-y-3">
      {active.map((head) => {
        const row = rows.find((item) => item.headCode === head.headCode) ?? blank(head);
        const syrup = isSyrupHead(head);
        const bounds = espressoBounds(head);
        const tolerance = syrupToleranceG(head);
        const mismatch = syrup && row.randomG > 0 && row.actualG > 0 && Math.abs(row.actualG - row.randomG) > tolerance;
        return (
          <section key={head.headCode} className="space-y-2 rounded-xl border bg-white p-3">
            <p className="font-semibold">{head.label}</p>
            {syrup ? (
              <div className="grid gap-2">
                <label className="text-sm">ตัวเลขที่หน้าจอเครื่องสุ่มขึ้น (g)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.randomG || ""} onChange={(event) => patch(head.headCode, { randomG: Number(event.target.value) })} /></label>
                <label className="text-sm">น้ำหนักชั่งจริงบนตาชั่ง (g)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.actualG || ""} onChange={(event) => patch(head.headCode, { actualG: Number(event.target.value) })} /></label>
                {mismatch ? <p className="rounded-md bg-orange-100 px-2 py-1 text-sm text-orange-950">⚙️ น้ำหนักชั่งจริงไม่ตรงกับตัวเลขบนเครื่อง</p> : null}
                {mismatch ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={row.adjusted} onChange={(event) => patch(head.headCode, { adjusted: event.target.checked })} />☑️ กดปรับแก้ตัวเลขบนหน้าจอเครื่องให้ตรงกับตาชั่งเรียบร้อยแล้ว</label> : null}
                <label className="text-sm">จัดการน้ำเชื่อมหลังชั่ง
                  <select className="mt-1 h-10 w-full rounded-md border px-2" value={row.disposition} onChange={(event) => patch(head.headCode, { disposition: event.target.value === "DISCARD" ? "DISCARD" : "RETURN" })}>
                    <option value="RETURN">🔄 เทกลับเข้าถังสเตนเลสเดิม (ไม่ตัดสต็อก)</option>
                    <option value="DISCARD">🗑️ เททิ้ง (พบเศษสกปรกตกใส่ — ตัดสต็อกตามน้ำหนักชั่งจริง)</option>
                  </select>
                </label>
                {row.disposition === "DISCARD" ? <input className="h-10 rounded-md border px-2 text-sm" value={row.discardNote} onChange={(event) => patch(head.headCode, { discardNote: event.target.value })} /> : null}
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-sm">โดสผงกาแฟ (g)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.doseG || 20} onChange={(event) => patch(head.headCode, { doseG: Number(event.target.value) })} /></label>
                <label className="text-sm">เวลาสกัด (วินาที) เกณฑ์ {bounds.minSec}–{bounds.maxSec}<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.extractSec || ""} onChange={(event) => patch(head.headCode, { extractSec: Number(event.target.value) })} /></label>
                <label className="text-sm">น้ำหนักน้ำกาแฟที่ได้ (g) เกณฑ์ {bounds.minYield}–{bounds.maxYield}<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.yieldG || ""} onChange={(event) => patch(head.headCode, { yieldG: Number(event.target.value) })} /></label>
                <label className="text-sm">จำนวนช็อตที่ใช้เทสต์จริง<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" min={1} step="1" value={row.shots || 1} onChange={(event) => patch(head.headCode, { shots: Number(event.target.value) })} /></label>
              </div>
            )}
            <div className="flex gap-2 overflow-x-auto">
              {photosOf(row).map((url) => (
                <div key={url} className="relative shrink-0">
                  <button type="button" onClick={() => patch(head.headCode, { photoUrls: photosOf(row).filter((item) => item !== url), photoUrl: photosOf(row).filter((item) => item !== url)[0] || "" })} className="absolute right-0 top-0 rounded-bl bg-black/70 px-1 text-xs text-white">×</button>
                  <img src={url} alt={head.label} className="h-16 w-16 rounded object-cover" />
                </div>
              ))}
            </div>
            {photosOf(row).length < (head.maxPhotos || 4) ? (
              <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle={head.label} liveCameraOnly buttonLabel={`📸 ถ่ายรูปเพิ่ม (${photosOf(row).length}/${head.maxPhotos || 4})`} hidePreview onUploaded={(url) => {
                const next = [...photosOf(row), url].slice(0, head.maxPhotos || 4);
                patch(head.headCode, { photoUrls: next, photoUrl: next[0] || "" });
              }} />
            ) : null}
          </section>
        );
      })}
      <button type="button" className="rounded-md bg-[#DC2626] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => {
        setBusy(true);
        void (async () => {
          const saved = await savePrecisionCalibrationAction({
            branchCode: props.branch,
            workDate: props.workDate,
            brandCode: props.brand,
            actorSource: props.actorSource,
            brandLock: props.brand,
            readings: rows,
          });
          if (saved.error || !saved.data.ok) {
            toast.error(saved.error || "บันทึกอุปกรณ์ไม่สำเร็จ");
            setBusy(false);
            return;
          }
          const photos = rows.flatMap((row) => photosOf(row));
          await confirmStageSectionAction({
            branchCode: props.branch,
            workDate: props.workDate,
            stageCode: "OPENING",
            sectionKey: "SEC_2_EQUIP",
            sectionTitle: "หมวดที่ 2: ตรวจสอบมาตรฐานอุปกรณ์",
            photoUrls: photos,
            actorSource: props.actorSource,
            brandLock: props.brand,
            shiftSlot: "SHIFT_1",
            payload: { heads: rows, warnings: saved.data.warnings },
            ...props.assist(),
          });
          toast.success(saved.data.warnings[0] || "บันทึกมาตรฐานอุปกรณ์แล้ว");
          setBusy(false);
          props.onDone();
        })();
      }}>{busy ? "กำลังบันทึก..." : "💾 บันทึกยืนยันหมวดที่ 2"}</button>
    </div>
  );
}

export function EquipLockedSummary(props: { row: FnbStageConfirmation; heads: FnbEquipmentReading[]; warnings: string[]; onRevise?: () => void }) {
  const [zoom, setZoom] = useState("");
  const photos = new Map<string, { url: string; label: string }>();
  for (const head of props.heads) {
    photosOf(head).forEach((url, index) => {
      const key = photoIdentity(url);
      const current = photos.get(key);
      const label = `${head.label}${photosOf(head).length > 1 ? ` #${index + 1}` : ""}`;
      photos.set(key, { url, label: current ? `${current.label} · ${label}` : label });
    });
  }
  return (
    <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-950">
      <p className="font-semibold">{props.row.sectionTitle || "หมวดที่ 2: ตรวจสอบมาตรฐานอุปกรณ์"}</p>
      <div className="mt-2 space-y-1">
        {props.heads.map((head) => (
          <p key={head.headCode}>
            {equipmentReadingLine(head)}
            {head.warning || props.warnings.find((warning) => warning.includes(head.label)) ? <span className="ml-2 rounded bg-red-600 px-2 py-0.5 text-xs text-white">นอกเกณฑ์</span> : null}
          </p>
        ))}
      </div>
      {photos.size > 0 ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {[...photos.values()].map((photo) => (
            <button key={photo.url} type="button" className="w-24 text-center text-xs" onClick={() => setZoom(photo.url)}>
              <img src={photo.url} alt={photo.label} className="h-20 w-full rounded object-cover" />
              <span className="mt-1 block">{photo.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      <p className="mt-2">✅ บันทึกยืนยันแล้วโดย: {props.row.confirmedByName} · {hhmm(props.row.confirmedAt)}</p>
      {props.onRevise ? <button type="button" className="mt-2 font-semibold underline" onClick={props.onRevise}>✏️ แก้ไขข้อมูลหมวดนี้ (ระบุเหตุผล)</button> : null}
      {zoom ? <button type="button" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom("")}><img src={zoom} alt="" className="max-h-full max-w-full rounded" /></button> : null}
    </div>
  );
}
