"use client";

import { useEffect, useMemo, useState } from "react";
import type { HrKycVaultPreview } from "@/types/iam-kyc";

export type KycDocumentViewerModalProps = {
  preview: HrKycVaultPreview | null;
  onClose: () => void;
};

function todayLabel(): string {
  return new Date().toLocaleDateString("th-TH", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("โหลดรูปเอกสารไม่สำเร็จ");
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("อ่านรูปเอกสารไม่สำเร็จ"));
      image.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function drawCrossWatermark(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  purpose: string,
  dateLabel: string,
) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((-18 * Math.PI) / 180);
  ctx.strokeStyle = "rgba(185, 28, 28, 0.45)";
  ctx.lineWidth = Math.max(3, Math.round(width / 180));
  const gap = Math.max(18, Math.round(height / 18));
  ctx.beginPath();
  ctx.moveTo(-width, -gap);
  ctx.lineTo(width, -gap);
  ctx.moveTo(-width, gap);
  ctx.lineTo(width, gap);
  ctx.stroke();
  ctx.fillStyle = "rgba(30, 64, 175, 0.55)";
  ctx.font = `bold ${Math.max(18, Math.round(width / 28))}px sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText(purpose, 0, -gap - 10);
  ctx.fillStyle = "rgba(185, 28, 28, 0.6)";
  ctx.font = `bold ${Math.max(16, Math.round(width / 34))}px sans-serif`;
  ctx.fillText(dateLabel, 0, gap + 28);
  ctx.restore();
}

async function renderWatermarkedJpeg(url: string, purpose: string, dateLabel: string): Promise<string> {
  const image = await loadImage(url);
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("สร้างสำเนาลายน้ำไม่สำเร็จ");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0);
  drawCrossWatermark(ctx, canvas.width, canvas.height, purpose, dateLabel);
  return canvas.toDataURL("image/jpeg", 0.92);
}

export function KycDocumentViewerModal({ preview, onClose }: KycDocumentViewerModalProps) {
  const [watermarkText, setWatermarkText] = useState(preview?.defaultWatermarkText ?? "");
  const [copyDate, setCopyDate] = useState(todayLabel());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setWatermarkText(preview?.defaultWatermarkText ?? "");
    setCopyDate(todayLabel());
    setError("");
  }, [preview]);

  const overlay = useMemo(() => {
    if (!preview) return "";
    return `${preview.defaultWatermarkText} · ${preview.viewerName} · ${preview.openedAtLabel}`;
  }, [preview]);

  if (!preview) return null;

  async function downloadCopy() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const dataUrl = await renderWatermarkedJpeg(preview.url, watermarkText, copyDate);
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = "idcard-copy-watermarked.jpg";
      link.click();
    } catch (err) {
      setError(err instanceof Error ? err.message : "ดาวน์โหลดสำเนาไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  async function printCopy() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const dataUrl = await renderWatermarkedJpeg(preview.url, watermarkText, copyDate);
      const popup = window.open("", "_blank", "noopener,noreferrer,width=900,height=1200");
      if (!popup) throw new Error("เบราว์เซอร์บล็อกหน้าต่างพิมพ์");
      popup.document.write(`<!doctype html><html><head><title>สำเนาบัตรประชาชน</title>
        <style>
          @page { size: A4; margin: 18mm; }
          body { margin: 0; font-family: sans-serif; }
          .sheet { min-height: 250mm; display: flex; align-items: center; justify-content: center; }
          img { width: 85.6mm; height: auto; }
        </style></head><body>
        <div class="sheet"><img src="${dataUrl}" alt="สำเนาบัตรประชาชน" /></div>
        <script>window.onload = function () { window.print(); };</script>
        </body></html>`);
      popup.document.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "พิมพ์สำเนาไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="relative max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-900">
              {preview.kind === "bankbook" ? "สมุดบัญชี" : "บัตรประชาชน"} · {preview.subjectName}
            </p>
            <p className="text-xs text-slate-500">{preview.legalEntityNameTh}</p>
          </div>
          <button type="button" className="rounded-full border px-3 py-1 text-sm" onClick={onClose}>
            ปิด
          </button>
        </div>
        <div className="relative overflow-hidden rounded-xl bg-slate-100">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview.url} alt="เอกสารบุคคล" className="max-h-[62vh] w-full object-contain" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <p className="-rotate-12 px-6 text-center text-lg font-bold leading-snug text-red-700/40">
              {overlay}
            </p>
          </div>
        </div>
        <label className="mt-3 block text-sm">
          ข้อความลายน้ำขีดคร่อมบนสำเนา
          <textarea
            className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            rows={2}
            value={watermarkText}
            onChange={(event) => setWatermarkText(event.target.value)}
          />
        </label>
        <label className="mt-2 block text-sm">
          วันที่กำกับสำเนา
          <input
            className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            value={copyDate}
            onChange={(event) => setCopyDate(event.target.value)}
          />
        </label>
        {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60"
            onClick={() => void downloadCopy()}
          >
            ⬇️ ดาวน์โหลดสำเนาพร้อมลายน้ำขีดคร่อม (.jpg)
          </button>
          <button
            type="button"
            disabled={busy}
            className="rounded-lg border px-3 py-2 text-sm disabled:opacity-60"
            onClick={() => void printCopy()}
          >
            🖨️ พิมพ์สำเนา A4 (ขีดคร่อมแล้ว)
          </button>
        </div>
      </div>
    </div>
  );
}
