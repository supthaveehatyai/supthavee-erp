"use client";

import { useState } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { savePrecisionCalibrationAction } from "@/lib/actions/fnb-opening-precision";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import type { FnbEquipmentHead, FnbEquipmentReading } from "@/types/fnb";

function blank(head: FnbEquipmentHead, saved?: FnbEquipmentReading): FnbEquipmentReading {
  return saved ?? {
    headCode: head.headCode,
    headType: head.headType,
    label: head.label,
    doseG: head.headType === "COFFEE" ? head.targetDoseG || 20 : 0,
    shots: head.headType === "COFFEE" ? 1 : 0,
    extractSec: 0,
    yieldG: 0,
    randomG: 0,
    actualG: 0,
    adjusted: false,
    disposition: "RETURN",
    discardNote: "พบเศษสกปรกตกใส่",
    photoUrl: "",
    warning: "",
  };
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
        const mismatch = head.headType === "SYRUP" && row.randomG > 0 && row.actualG > 0 && Math.abs(row.actualG - row.randomG) > head.syrupToleranceG;
        return (
          <section key={head.headCode} className="space-y-2 rounded-xl border bg-white p-3">
            <p className="font-semibold">{head.label}</p>
            {head.headType === "COFFEE" ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-sm">โดสผงกาแฟ (g)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.doseG || ""} onChange={(event) => patch(head.headCode, { doseG: Number(event.target.value) })} /></label>
                <label className="text-sm">เวลาสกัด (วินาที) เกณฑ์ {head.minExtractSec}–{head.maxExtractSec}<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.extractSec || ""} onChange={(event) => patch(head.headCode, { extractSec: Number(event.target.value) })} /></label>
                <label className="text-sm">น้ำหนักน้ำกาแฟที่ได้ (g) เกณฑ์ {head.minYieldG}–{head.maxYieldG}<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.yieldG || ""} onChange={(event) => patch(head.headCode, { yieldG: Number(event.target.value) })} /></label>
                <label className="text-sm">จำนวนช็อตที่ใช้เทสต์จริง<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" min={1} step="1" value={row.shots || 1} onChange={(event) => patch(head.headCode, { shots: Number(event.target.value) })} /></label>
              </div>
            ) : (
              <div className="grid gap-2">
                <label className="text-sm">ตัวเลขที่เครื่องสุ่มแสดง (g)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.randomG || ""} onChange={(event) => patch(head.headCode, { randomG: Number(event.target.value) })} /></label>
                <label className="text-sm">น้ำหนักชั่งจริงบนตาชั่ง (g)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" step="0.1" value={row.actualG || ""} onChange={(event) => patch(head.headCode, { actualG: Number(event.target.value) })} /></label>
                {mismatch ? <p className="rounded-md bg-orange-100 px-2 py-1 text-sm text-orange-950">⚙️ น้ำหนักไม่ตรงหน้าจอเครื่อง</p> : null}
                {mismatch ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={row.adjusted} onChange={(event) => patch(head.headCode, { adjusted: event.target.checked })} />☑️ กดปรับแก้ตัวเลขบนเครื่องให้ตรงกับตาชั่งเรียบร้อยแล้ว</label> : null}
                <label className="text-sm">จัดการน้ำเชื่อมหลังชั่ง
                  <select className="mt-1 h-10 w-full rounded-md border px-2" value={row.disposition} onChange={(event) => patch(head.headCode, { disposition: event.target.value === "DISCARD" ? "DISCARD" : "RETURN" })}>
                    <option value="RETURN">🔄 เทกลับเข้าถังสเตนเลสเดิม (ไม่ตัดสต็อก)</option>
                    <option value="DISCARD">🗑️ เททิ้ง (พบเศษสกปรกตกใส่ — ตัดสต็อกตามน้ำหนักชั่งจริง)</option>
                  </select>
                </label>
                {row.disposition === "DISCARD" ? <input className="h-10 rounded-md border px-2 text-sm" value={row.discardNote} onChange={(event) => patch(head.headCode, { discardNote: event.target.value })} /> : null}
              </div>
            )}
            {row.photoUrl ? <img src={row.photoUrl} alt={head.label} className="h-16 w-16 rounded object-cover" /> : null}
            <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle={head.label} liveCameraOnly onUploaded={(url) => patch(head.headCode, { photoUrl: url })} />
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
          const photos = rows.map((row) => row.photoUrl).filter(Boolean);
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
