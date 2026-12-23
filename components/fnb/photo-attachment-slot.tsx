"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { uploadFnbWebpPhoto } from "@/lib/fnb/webp-upload";

export type FnbPhotoShot = { url: string; previewUrl: string };

async function uploadSlip(file: File, branchCode: string): Promise<FnbPhotoShot> {
  const uploaded = await uploadFnbWebpPhoto(file, branchCode, { stage: "SHIFT_SLIP", enforceFreshness: false });
  return { url: uploaded.publicUrl, previewUrl: uploaded.previewUrl || uploaded.publicUrl };
}

export function PhotoLightbox({ src, label, onClose }: { src: string; label: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4" onClick={onClose}>
      <button type="button" data-nav="1" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-white text-lg font-bold" onClick={onClose}>✕</button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={label} className="max-h-[88vh] max-w-full object-contain" onClick={(event) => event.stopPropagation()} />
    </div>
  );
}

export function PhotoAttachmentSlot(props: {
  label: string;
  branchCode: string;
  shots: FnbPhotoShot[];
  onChange: (shots: FnbPhotoShot[]) => void;
  editable: boolean;
  multiple?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [zoom, setZoom] = useState("");
  const [busy, setBusy] = useState(false);
  const [rotatingUrl, setRotatingUrl] = useState("");
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const count = props.shots.length;
  const buttonLabel = count === 0 ? "📎 แนบรูป" : props.multiple ? "➕ เพิ่มรูป" : "🔄 เปลี่ยนรูป";

  async function onPick(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (files.length === 0) return;
    setBusy(true);
    try {
      const uploaded: FnbPhotoShot[] = [];
      for (const file of props.multiple ? files : files.slice(0, 1)) uploaded.push(await uploadSlip(file, props.branchCode));
      props.onChange(props.multiple ? [...props.shots, ...uploaded] : uploaded);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อัปโหลดรูปไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  async function remove(shot: FnbPhotoShot) {
    const response = await fetch("/api/fnb/delete-draft-photo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ photoUrl: shot.url, branchCode: props.branchCode }),
    });
    const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
    if (!response.ok || data.ok !== true) {
      toast.error(data.error || "ลบรูปไม่สำเร็จ");
      return;
    }
    props.onChange(props.shots.filter((item) => item.url !== shot.url));
  }

  async function loadShotBitmap(src: string): Promise<{ width: number; height: number; draw: CanvasImageSource; close?: () => void }> {
    try {
      const response = await fetch(src);
      const blob = await response.blob();
      const bitmap = await createImageBitmap(blob);
      return { width: bitmap.width, height: bitmap.height, draw: bitmap, close: () => bitmap.close() };
    } catch {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const next = new Image();
        next.crossOrigin = "anonymous";
        next.onload = () => resolve(next);
        next.onerror = () => reject(new Error("โหลดรูปไม่สำเร็จ"));
        next.src = src;
      });
      return { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height, draw: image };
    }
  }

  async function rotateShot90(shot: FnbPhotoShot) {
    const src = shot.previewUrl || shot.url;
    if (!src || rotatingUrl) return;
    setRotatingUrl(shot.url);
    try {
      const loaded = await loadShotBitmap(src);
      const canvas = document.createElement("canvas");
      canvas.width = loaded.height;
      canvas.height = loaded.width;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("หมุนรูปไม่สำเร็จ");
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(loaded.draw, -loaded.width / 2, -loaded.height / 2);
      loaded.close?.();
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((next) => (next ? resolve(next) : reject(new Error("แปลงรูปไม่สำเร็จ"))), "image/jpeg", 0.92);
      });
      const rotatedFile = new File([blob], "slip-rotated.jpg", { type: "image/jpeg" });
      const uploaded = await uploadSlip(rotatedFile, props.branchCode);
      props.onChange(props.shots.map((item) => (item.url === shot.url ? uploaded : item)));
      void fetch("/api/fnb/delete-draft-photo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ photoUrl: shot.url, branchCode: props.branchCode }),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "หมุนรูปไม่สำเร็จ");
    } finally {
      setRotatingUrl("");
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{props.label} · {count} รูป</p>
        {props.editable ? (
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => inputRef.current?.click()}>{busy ? "กำลังอัปโหลด..." : buttonLabel}</button>
        ) : null}
      </div>
      <input ref={inputRef} className="sr-only" type="file" accept="image/*,.heic,.heif,.pdf,application/pdf" multiple={props.multiple === true} onChange={(event) => { void onPick(event); }} />
      <div className="flex flex-wrap gap-3">
        {props.shots.map((shot) => {
          const displayUrl = shot.previewUrl || shot.url;
          const pdf = /\.pdf(?:$|\?)/i.test(shot.url) || /\.pdf(?:$|\?)/i.test(shot.previewUrl);
          if (pdf || broken[shot.url]) {
            return (
              <div key={shot.url} className="relative">
                <a href={shot.url} target="_blank" rel="noreferrer" className="flex h-20 w-20 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 p-1 text-center text-[10px] leading-tight text-slate-700">📄 ไฟล์ PDF (แตะเปิดดู)</a>
                {props.editable ? (
                  <button type="button" className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-600 text-xs font-bold text-white shadow" onClick={() => { void remove(shot); }}>✕</button>
                ) : null}
              </div>
            );
          }
          return (
            <div key={shot.url} className="relative flex flex-col items-center gap-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={displayUrl} alt={props.label} loading="lazy" decoding="async" className="h-24 w-24 rounded-lg border border-slate-200 bg-slate-100 object-contain p-0.5" onClick={() => setZoom(displayUrl)} onError={() => setBroken((current) => ({ ...current, [shot.url]: true }))} />
              {props.editable ? (
                <>
                  <button type="button" className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-600 text-xs font-bold text-white shadow" onClick={() => { void remove(shot); }}>✕</button>
                  <button type="button" className="rounded-md border px-2 py-1 text-[11px] font-semibold disabled:opacity-60" disabled={busy || rotatingUrl !== ""} onClick={() => { void rotateShot90(shot); }}>{rotatingUrl === shot.url ? "กำลังหมุน..." : "↻ หมุน 90°"}</button>
                </>
              ) : null}
            </div>
          );
        })}
      </div>
      {zoom ? <PhotoLightbox src={zoom} label={props.label} onClose={() => setZoom("")} /> : null}
    </div>
  );
}
