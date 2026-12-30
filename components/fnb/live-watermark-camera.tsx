"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { markFnbCameraBusy, releaseFnbCameraBusy } from "@/lib/fnb/camera-guard";
import { uploadFnbWebpPhoto } from "@/lib/fnb/webp-upload";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";

function taskCode(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
}

export function LiveWatermarkCamera({
  branchCode,
  stage,
  staffName,
  taskTitle,
  taskKey,
  liveCameraOnly,
  preferRearCameraCapture,
  buttonLabel,
  hidePreview,
  maxSelectable,
  value,
  onRemoved,
  disabled,
  onUploaded,
  onCapture,
  onUploadingChange,
}: {
  branchCode: string;
  stage: string;
  staffName: string;
  taskTitle: string;
  taskKey?: string;
  liveCameraOnly?: boolean;
  preferRearCameraCapture?: boolean;
  buttonLabel?: string;
  hidePreview?: boolean;
  maxSelectable?: number;
  value?: string;
  onRemoved?: () => void;
  disabled?: boolean;
  onUploaded?: (publicUrl: string) => void;
  onCapture?: (file: File, liveCapture: boolean) => void;
  onLocalPreview?: (localBlobUrl: string) => void;
  onUploadReplaced?: (localBlobUrl: string, remoteUrl: string) => void;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const several = Boolean(maxSelectable && maxSelectable > 1);
  const [previewUrl, setPreviewUrl] = useState("");
  const [storedUrl, setStoredUrl] = useState("");
  const [zoom, setZoom] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<File[]>([]);
  const [error, setError] = useState("");
  const currentImg = previewUrl || value || "";

  async function send(files: File[]) {
    if (files.length === 0) return;
    const assisted = document.documentElement.dataset.fnbAssisted === "1";
    setUploading(true);
    onUploadingChange?.(true);
    setError("");
    const saved: string[] = [];
    try {
      for (const file of files) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 45_000);
        try {
          const uploaded = await uploadFnbWebpPhoto(file, branchCode, {
            signal: controller.signal,
            stage,
            taskKey: taskKey || taskCode(taskTitle) || stage,
            staffName,
            enforceFreshness: liveCameraOnly === true,
            assisted,
          });
          const previous = storedUrl || value || "";
          if (previous && previous !== uploaded.publicUrl) {
            void fetch("/api/fnb/delete-draft-photo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ photoUrl: previous, branchCode }) });
          }
          saved.push(uploaded.previewUrl || uploaded.publicUrl);
          setStoredUrl(uploaded.publicUrl);
          setPreviewUrl(uploaded.previewUrl || uploaded.publicUrl);
          onUploaded?.(uploaded.publicUrl);
          if (!onUploaded && onCapture) onCapture(file, true);
        } finally {
          window.clearTimeout(timer);
        }
      }
      setPending([]);
      if (!hidePreview && saved[0]) setPreviewUrl(saved[saved.length - 1] || "");
    } catch (reason) {
      setPending(files);
      setError(reason instanceof Error ? reason.message : "เน็ตสะดุด");
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
      releaseFnbCameraBusy(4_000);
    }
  }

  async function removeCurrent() {
    const target = storedUrl || value || "";
    if (target) {
      const response = await fetch("/api/fnb/delete-draft-photo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ photoUrl: target, branchCode }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!response.ok || data.ok !== true) {
        setError(data.error || "ลบรูปไม่สำเร็จ");
        return;
      }
    }
    setPreviewUrl("");
    setStoredUrl("");
    setZoom(false);
    onRemoved?.();
  }

  function onPick(event: ChangeEvent<HTMLInputElement>) {
    const limit = several ? maxSelectable || 1 : 1;
    const files = [...(event.target.files ?? [])].slice(0, limit);
    event.target.value = "";
    if (files.length === 0) {
      releaseFnbCameraBusy(4_000);
      return;
    }
    void send(files);
  }

  const showFrame = Boolean(currentImg) && !disabled && !hidePreview;
  return (
    <div className="space-y-2">
      {showFrame ? (
        <div className="relative inline-block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={currentImg} alt={taskTitle} loading="lazy" decoding="async" className="h-20 w-20 rounded-lg border border-slate-200 bg-slate-100 object-contain p-0.5" onClick={() => setZoom(true)} />
          <button type="button" className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-600 text-xs font-bold text-white shadow" onClick={() => { void removeCurrent(); }}>✕</button>
        </div>
      ) : null}
      {disabled ? null : (
        <button type="button" className="flex min-h-12 w-full items-center justify-center rounded-xl bg-slate-900 px-3 py-3 text-center text-sm font-semibold text-white" onClick={() => { markFnbCameraBusy(25_000); inputRef.current?.click(); }}>
          {uploading ? "⏳ กำลังอัปโหลดและตรวจเวลาถ่าย..." : showFrame ? "🔄 เปลี่ยนรูปใหม่" : (buttonLabel || "📷 ถ่ายรูป / เลือกรูปจากอัลบั้ม")}
        </button>
      )}
      <input ref={inputRef} type="file" accept="image/*,.heic,.heif" capture={preferRearCameraCapture ? "environment" : undefined} multiple={several} className="sr-only" onChange={onPick} />
      {pending.length > 0 && !uploading ? (
        <button type="button" className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950" onClick={() => { void send(pending); }}>⚠️ เน็ตสะดุด — แตะส่งรูปนี้ซ้ำ</button>
      ) : null}
      {error ? <p className="text-xs text-red-700">{error}</p> : null}
      {zoom && currentImg ? <PhotoLightbox src={currentImg} label={taskTitle} onClose={() => setZoom(false)} /> : null}
    </div>
  );
}
