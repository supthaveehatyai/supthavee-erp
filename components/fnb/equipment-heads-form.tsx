"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { saveSingleEquipmentHeadAction } from "@/lib/actions/fnb-opening-precision";
import { equipmentReadingLine, espressoBounds, isSyrupHead, photoIdentity, syrupToleranceG } from "@/lib/fnb/equipment-heads";
import { hhmm } from "@/components/fnb/section-confirm-card";
import type { FnbEquipmentHead, FnbEquipmentReading, FnbStageConfirmation } from "@/types/fnb";

type HeadDraft = {
  doseG: string;
  extractSec: string;
  yieldG: string;
  shots: string;
  randomG: string;
  actualG: string;
  adjusted: boolean;
  disposition: "RETURN" | "DISCARD";
  discardNote: string;
  photoUrls: string[];
  savedAt: string;
};

const field = "h-10 w-20 rounded-lg border border-slate-300 px-2 text-right text-base font-semibold tabular-nums";

function photosOf(row: { photoUrls?: string[]; photoUrl?: string }): string[] {
  return (row.photoUrls?.length ? row.photoUrls : row.photoUrl ? [row.photoUrl] : []).filter(Boolean);
}

function draftFrom(head: FnbEquipmentHead, saved?: FnbEquipmentReading): HeadDraft {
  const syrup = isSyrupHead(head);
  return {
    doseG: saved ? String(saved.doseG ?? "") : syrup ? "" : String(head.targetDoseG || 20),
    extractSec: saved?.extractSec ? String(saved.extractSec) : "",
    yieldG: saved?.yieldG ? String(saved.yieldG) : "",
    shots: saved ? String(saved.shots || 1) : syrup ? "" : "1",
    randomG: saved?.randomG ? String(saved.randomG) : "",
    actualG: saved?.actualG ? String(saved.actualG) : "",
    adjusted: saved?.adjusted === true,
    disposition: saved?.disposition === "DISCARD" ? "DISCARD" : "RETURN",
    discardNote: saved?.discardNote || "พบเศษสกปรกตกใส่",
    photoUrls: saved ? photosOf(saved) : [],
    savedAt: saved?.savedAt || (saved && photosOf(saved).length > 0 ? "recorded" : ""),
  };
}

function readingOf(head: FnbEquipmentHead, draft: HeadDraft): FnbEquipmentReading {
  const number = (value: string) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return {
    headCode: head.headCode,
    headType: isSyrupHead(head) ? "SYRUP" : "COFFEE",
    label: head.label,
    doseG: number(draft.doseG),
    shots: number(draft.shots),
    extractSec: number(draft.extractSec),
    yieldG: number(draft.yieldG),
    randomG: number(draft.randomG),
    actualG: number(draft.actualG),
    adjusted: draft.adjusted,
    disposition: draft.disposition,
    discardNote: draft.discardNote,
    photoUrl: draft.photoUrls[0] || "",
    photoUrls: draft.photoUrls,
    warning: "",
    savedAt: draft.savedAt,
  };
}

function MetricRow(props: { title: string; hint: string; unit: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-900">{props.title}</span>
        <span className="block text-xs text-slate-500">{props.hint}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <input className={field} type="text" inputMode="decimal" value={props.value} onChange={(event) => props.onChange(event.target.value)} />
        <span className="w-8 text-sm text-slate-600">{props.unit}</span>
      </span>
    </div>
  );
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
  const [drafts, setDrafts] = useState<Record<string, HeadDraft>>({});
  const [activeHeadCode, setActiveHeadCode] = useState("");
  const [busy, setBusy] = useState("");
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const dirtyHeads = useRef(new Set<string>());

  useEffect(() => {
    const heads = props.heads.filter((head) => head.isActive);
    setDrafts((current) => {
      let changed = false;
      const next = { ...current };
      for (const head of heads) {
        if (dirtyHeads.current.has(head.headCode)) continue;
        const incoming = draftFrom(head, props.saved.find((row) => row.headCode === head.headCode));
        const prev = next[head.headCode];
        if (prev && JSON.stringify(prev) === JSON.stringify(incoming)) continue;
        next[head.headCode] = incoming;
        changed = true;
      }
      return changed ? next : current;
    });
    setActiveHeadCode((current) => {
      if (current && heads.some((head) => head.headCode === current)) return current;
      const pending = heads.find((head) => {
        const saved = props.saved.find((row) => row.headCode === head.headCode);
        return !(saved && photosOf(saved).length > 0);
      });
      return pending?.headCode || heads[0]?.headCode || "";
    });
  }, [props.heads, props.saved]);

  function patch(code: string, next: Partial<HeadDraft>) {
    dirtyHeads.current.add(code);
    setDrafts((current) => ({ ...current, [code]: { ...(current[code] as HeadDraft), ...next } }));
  }

  function addPhoto(code: string, url: string, maxPhotos: number) {
    dirtyHeads.current.add(code);
    setDrafts((current) => {
      const draft = current[code];
      if (!draft || draft.photoUrls.includes(url)) return current;
      return { ...current, [code]: { ...draft, photoUrls: [...draft.photoUrls, url].slice(0, maxPhotos) } };
    });
  }

  async function saveHead(head: FnbEquipmentHead) {
    const draft = drafts[head.headCode];
    if (!draft) return;
    setBusy(head.headCode);
    const saved = await saveSingleEquipmentHeadAction({
      branchCode: props.branch,
      workDate: props.workDate,
      brandCode: props.brand,
      actorSource: props.actorSource,
      brandLock: props.brand,
      headCode: head.headCode,
      reading: readingOf(head, draft),
    });
    setBusy("");
    if (saved.error || !saved.data.ok) {
      toast.error(saved.error || "บันทึกหัวอุปกรณ์ไม่สำเร็จ");
      return;
    }
    dirtyHeads.current.delete(head.headCode);
    setDrafts((current) => ({ ...current, [head.headCode]: { ...draft, savedAt: saved.data.savedAt } }));
    const pending = active.find((item) => {
      if (item.headCode === head.headCode) return false;
      const row = props.saved.find((savedRow) => savedRow.headCode === item.headCode);
      return !(row && photosOf(row).length > 0);
    });
    setActiveHeadCode(pending?.headCode || "");
    toast.success(saved.data.confirmed ? "บันทึกหัวนี้แล้ว และปิดหมวดที่ 2" : "บันทึกหัวนี้แล้ว");
    if (saved.data.confirmed) props.onDone();
  }

  return (
    <div className="space-y-3">
      {active.map((head) => {
        const draft = drafts[head.headCode] ?? draftFrom(head, props.saved.find((row) => row.headCode === head.headCode));
        const syrup = isSyrupHead(head);
        const bounds = espressoBounds(head);
        const tolerance = syrupToleranceG(head);
        const random = Number(draft.randomG);
        const actual = Number(draft.actualG);
        const mismatch = syrup && random > 0 && actual > 0 && Math.abs(actual - random) > tolerance;
        const recorded = Boolean(draft.savedAt);
        if (activeHeadCode !== head.headCode) {
          if (recorded) {
            return (
              <section key={head.headCode} className="flex items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
                <p>✅ {equipmentReadingLine(readingOf(head, draft))} · บันทึกแล้ว {draft.savedAt.includes("T") ? hhmm(draft.savedAt) : ""}</p>
                <button type="button" className="shrink-0 rounded-md border bg-white px-2 py-1 text-xs" onClick={() => setActiveHeadCode(head.headCode)}>✏️ แก้ไข</button>
              </section>
            );
          }
          return (
            <section key={head.headCode} className="flex items-center justify-between gap-2 rounded-xl border bg-white px-3 py-2 text-sm">
              <p>⚪ {head.label} (รอตรวจเช็ค)</p>
              <button type="button" className="shrink-0 rounded-md border px-2 py-1 text-xs" onClick={() => setActiveHeadCode(head.headCode)}>ทำหัวนี้ ⌄</button>
            </section>
          );
        }
        return (
          <section key={head.headCode} className="space-y-2 rounded-xl border bg-white p-3">
            <p className="font-semibold">{head.label}</p>
            {syrup ? (
              <div>
                <MetricRow title="ตัวเลขที่จอเครื่องสุ่มขึ้น" hint={`เกณฑ์คลาดเคลื่อนไม่เกิน ${tolerance} g`} unit="g" value={draft.randomG} onChange={(value) => patch(head.headCode, { randomG: value })} />
                <MetricRow title="น้ำหนักชั่งจริงบนตาชั่ง" hint="ชั่งจากถ้วยที่เครื่องจ่ายออกมา" unit="g" value={draft.actualG} onChange={(value) => patch(head.headCode, { actualG: value })} />
                {mismatch ? <p className="rounded-md bg-orange-100 px-2 py-1 text-sm text-orange-950">⚙️ น้ำหนักชั่งจริงไม่ตรงกับตัวเลขบนเครื่อง</p> : null}
                {mismatch ? <label className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={draft.adjusted} onChange={(event) => patch(head.headCode, { adjusted: event.target.checked })} />☑️ กดปรับแก้ตัวเลขบนหน้าจอเครื่องให้ตรงกับตาชั่งเรียบร้อยแล้ว</label> : null}
                <label className="block py-1 text-sm">จัดการน้ำเชื่อมหลังชั่ง
                  <select className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-2 text-base" value={draft.disposition} onChange={(event) => patch(head.headCode, { disposition: event.target.value === "DISCARD" ? "DISCARD" : "RETURN" })}>
                    <option value="RETURN">🔄 เทกลับเข้าถังสเตนเลสเดิม (ไม่ตัดสต็อก)</option>
                    <option value="DISCARD">🗑️ เททิ้ง (พบเศษสกปรกตกใส่ — ตัดสต็อกตามน้ำหนักชั่งจริง)</option>
                  </select>
                </label>
                {draft.disposition === "DISCARD" ? <input className="h-10 w-full rounded-lg border border-slate-300 px-2 text-base" value={draft.discardNote} onChange={(event) => patch(head.headCode, { discardNote: event.target.value })} /> : null}
              </div>
            ) : (
              <div>
                <MetricRow title="โดสผงกาแฟ" hint="กรอกน้ำหนักผงที่บดจริง" unit="g" value={draft.doseG} onChange={(value) => patch(head.headCode, { doseG: value })} />
                <MetricRow title="เวลาสกัดช็อต" hint={`เกณฑ์มาตรฐาน ${bounds.minSec}–${bounds.maxSec} วินาที`} unit="วิ" value={draft.extractSec} onChange={(value) => patch(head.headCode, { extractSec: value })} />
                <MetricRow title="น้ำหนักน้ำกาแฟที่ได้" hint={`เกณฑ์มาตรฐาน ${bounds.minYield}–${bounds.maxYield} g`} unit="g" value={draft.yieldG} onChange={(value) => patch(head.headCode, { yieldG: value })} />
                <MetricRow title="จำนวนช็อตเทสต์จริง" hint="นับเฉพาะช็อตที่ชงเทสต์หัวนี้" unit="ช็อต" value={draft.shots} onChange={(value) => patch(head.headCode, { shots: value })} />
              </div>
            )}
            <div className="flex gap-2 overflow-x-auto">
              {draft.photoUrls.map((url) => (
                <div key={url} className="relative shrink-0">
                  <button type="button" onClick={() => patch(head.headCode, { photoUrls: draft.photoUrls.filter((item) => item !== url) })} className="absolute right-0 top-0 rounded-bl bg-black/70 px-1 text-xs text-white">×</button>
                  <img src={url} alt={head.label} loading="lazy" decoding="async" className="h-16 w-16 rounded object-cover" />
                </div>
              ))}
            </div>
            {draft.photoUrls.length < (head.maxPhotos || 4) ? (
              <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle={head.label} taskKey={head.headCode} liveCameraOnly maxSelectable={Math.max(1, (head.maxPhotos || 4) - draft.photoUrls.length)} hidePreview onUploadingChange={setUploadingPhoto} onUploaded={(url) => addPhoto(head.headCode, url, head.maxPhotos || 4)} />
            ) : null}
            {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
            <button type="button" className="rounded-md bg-[#DC2626] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy === head.headCode || uploadingPhoto} onClick={() => { void saveHead(head); }}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : busy === head.headCode ? "กำลังบันทึก..." : "💾 บันทึกหัวนี้"}</button>
          </section>
        );
      })}
    </div>
  );
}

export function EquipLockedSummary(props: { row: FnbStageConfirmation; heads: FnbEquipmentReading[]; warnings: string[]; onRevise?: () => void; hideTitle?: boolean }) {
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
      {props.hideTitle ? null : <p className="font-semibold">{props.row.sectionTitle || "หมวดที่ 2: ตรวจสอบมาตรฐานอุปกรณ์"}</p>}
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
