"use client";

import { useId, useState, type ChangeEvent } from "react";
import { markFnbCameraBusy, releaseFnbCameraBusy } from "@/lib/fnb/camera-guard";
import { uploadFnbWebpPhoto } from "@/lib/fnb/webp-upload";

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
  buttonLabel,
  hidePreview,
  maxSelectable,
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
  buttonLabel?: string;
  hidePreview?: boolean;
  maxSelectable?: number;
  onUploaded?: (publicUrl: string) => void;
  onCapture?: (file: File, liveCapture: boolean) => void;
  onLocalPreview?: (localBlobUrl: string) => void;
  onUploadReplaced?: (localBlobUrl: string, remoteUrl: string) => void;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const inputId = useId();
  const several = Boolean(maxSelectable && maxSelectable > 1);
  const [previews, setPreviews] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<File[]>([]);
  const [error, setError] = useState("");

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
          saved.push(uploaded.publicUrl);
          onUploaded?.(uploaded.publicUrl);
          if (!onUploaded && onCapture) onCapture(file, true);
        } finally {
          window.clearTimeout(timer);
        }
      }
      setPending([]);
      if (!hidePreview) setPreviews(saved);
    } catch (reason) {
      setPending(files);
      setError(reason instanceof Error ? reason.message : "เน็ตสะดุด");
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
      releaseFnbCameraBusy(4_000);
    }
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

  return (
    <div className="space-y-2">
      <label htmlFor={inputId} className="flex min-h-12 cursor-pointer items-center justify-center rounded-xl bg-slate-900 px-3 py-3 text-center text-sm font-semibold text-white" onClick={() => markFnbCameraBusy(25_000)}>
        {uploading ? "⏳ กำลังอัปโหลดและตรวจเวลาถ่าย..." : (buttonLabel || "📷 ถ่ายรูป / เลือกรูปจากอัลบั้ม")}
        <input id={inputId} type="file" accept="image/jpeg,image/png,image/webp" multiple={several} className="sr-only" onChange={onPick} />
      </label>
      {pending.length > 0 && !uploading ? (
        <button type="button" className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950" onClick={() => { void send(pending); }}>⚠️ เน็ตสะดุด — แตะส่งรูปนี้ซ้ำ</button>
      ) : null}
      {error ? <p className="text-xs text-red-700">{error}</p> : null}
      {!hidePreview && previews.length > 0 ? (
        <div className="flex gap-2">
          {previews.map((url) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={url} src={url} alt={taskTitle} loading="lazy" decoding="async" className="h-16 w-16 rounded-lg object-cover" />
          ))}
        </div>
      ) : null}
    </div>
  );
}
