"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";

export type KycIdCardScannerBoxProps = {
  hasStoredImage?: boolean;
  scanning?: boolean;
  thumbnailDataUrl?: string | null;
  disabled?: boolean;
  onJpegReady: (jpegDataUrl: string) => void | Promise<void>;
  onOpenPreview?: () => void;
  onRescanStored?: () => void;
};

function stopDrag(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
}

async function fileToBaselineJpeg(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error("อ่านรูปบัตรไม่สำเร็จ"));
      node.src = objectUrl;
    });
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("สร้างภาพบัตรไม่สำเร็จ");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.9);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function KycIdCardScannerBox({
  hasStoredImage = false,
  scanning = false,
  thumbnailDataUrl = null,
  disabled = false,
  onJpegReady,
  onOpenPreview,
  onRescanStored,
}: KycIdCardScannerBoxProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const working = scanning || busy;

  useEffect(() => {
    const guard = (event: Event) => {
      event.preventDefault();
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  async function handleFile(file: File | undefined) {
    if (!file || disabled || working) return;
    setBusy(true);
    try {
      const jpeg = await fileToBaselineJpeg(file);
      await onJpegReady(jpeg);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div
      className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-3"
      onDragOver={stopDrag}
      onDrop={(event) => {
        stopDrag(event);
        void handleFile(event.dataTransfer.files[0]);
      }}
    >
      <p className="text-sm font-semibold text-slate-900">🪪 บัตรประชาชน (คลังนิรภัย PDPA)</p>
      {hasStoredImage ? (
        <div className="mt-2 space-y-2">
          <p className="rounded-lg bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800">
            ✅ มีรูปบัตรประชาชนเก็บในคลังนิรภัยแล้ว
          </p>
          <div className="flex flex-wrap gap-2">
            {onOpenPreview ? (
              <button
                type="button"
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                onClick={onOpenPreview}
                disabled={disabled || working}
              >
                👁️ ดูรูปบัตร / พิมพ์สำเนาขีดคร่อม
              </button>
            ) : null}
            {onRescanStored ? (
              <button
                type="button"
                className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-900"
                onClick={onRescanStored}
                disabled={disabled || working}
              >
                ✨ อ่านค่าจากรูปบัตรเดิมซ้ำ
              </button>
            ) : null}
          </div>
        </div>
      ) : thumbnailDataUrl ? (
        <div className="mt-2 flex items-start gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={thumbnailDataUrl} alt="ตัวอย่างบัตรประชาชน" className="h-16 w-24 rounded-md object-cover" />
          <p className="text-xs font-semibold text-emerald-800">
            ✅ แนบและสแกนรูปบัตรใหม่แล้ว (พร้อมบันทึกเข้าคลังนิรภัย)
          </p>
        </div>
      ) : (
        <p className="mt-2 text-xs text-slate-600">
          ⚪ ยังไม่มีรูปบัตรประชาชนในระบบ — ลากไฟล์มาวาง หรือกดเลือกรูป/ถ่ายรูปบัตรเพื่อสแกนเติมข้อมูลอัตโนมัติ
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
          disabled={disabled || working}
          onClick={() => inputRef.current?.click()}
        >
          เลือกรูป / ถ่ายรูปบัตร
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          disabled={disabled || working}
          onChange={(event) => {
            void handleFile(event.target.files?.[0]);
          }}
        />
      </div>
      {working ? (
        <p className="mt-2 text-xs text-slate-500">⏳ กำลังอ่านข้อมูลบัตรประชาชนด้วย AI และเก็บเข้าคลังนิรภัย...</p>
      ) : null}
    </div>
  );
}
