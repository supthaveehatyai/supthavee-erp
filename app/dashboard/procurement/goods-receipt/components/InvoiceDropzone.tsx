"use client";

import { useCallback, useRef, useState, type DragEvent } from "react";
import { FileImage, UploadCloud, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const ACCEPT =
  "image/jpeg,image/png,image/webp,image/jpg,application/pdf";

export type InvoiceDropzoneProps = {
  disabled?: boolean;
  isProcessing?: boolean;
  fileName?: string;
  previewUrl?: string | null;
  onFilesSelected: (files: File[]) => void;
  onClear?: () => void;
  className?: string;
};

function isAcceptedFile(file: File): boolean {
  return (
    file.type.startsWith("image/") || file.type === "application/pdf"
  );
}

const OCR_IMAGE_MAX_SIDE = 1850;
const OCR_IMAGE_COMPRESS_BYTES = 450 * 1024;
const OCR_UPLOAD_MAX_BYTES = 4.2 * 1024 * 1024;

async function compressInvoiceImageForOcr(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = Math.max(bitmap.width, bitmap.height);
    const needsCompress = file.size > OCR_IMAGE_COMPRESS_BYTES || maxSide > OCR_IMAGE_MAX_SIDE;
    if (!needsCompress) {
      bitmap.close();
      return file;
    }
    const scale = maxSide > OCR_IMAGE_MAX_SIDE ? OCR_IMAGE_MAX_SIDE / maxSide : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      bitmap.close();
      return file;
    }
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", 0.86);
    });
    if (!blob) return file;
    const baseName = file.name.replace(/\.[^.]+$/, "") || "invoice";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

export async function prepareInvoiceFilesForOcr(
  files: File[],
): Promise<{ files: File[]; error: string | null }> {
  const prepared = await Promise.all(files.map((file) => compressInvoiceImageForOcr(file)));
  const totalBytes = prepared.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > OCR_UPLOAD_MAX_BYTES) {
    return {
      files: prepared,
      error:
        "ไฟล์ PDF/รูปบิลรวมกันมีขนาดใหญ่เกิน 4.2 MB กรุณาแยกอัปโหลดหรือบันทึกรูปเป็น JPG เพื่อป้องกันเซิร์ฟเวอร์ตัดการเชื่อมต่อ",
    };
  }
  return { files: prepared, error: null };
}

/**
 * Drag-and-drop + click upload zone for invoice / bill images.
 */
export function InvoiceDropzone({
  disabled = false,
  isProcessing = false,
  fileName,
  previewUrl,
  onFilesSelected,
  onClear,
  className,
}: InvoiceDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState("");

  const pickFiles = useCallback(
    (fileList: FileList | File[] | null | undefined) => {
      setLocalError("");
      const files = Array.from(fileList ?? []).filter(isAcceptedFile);
      if (files.length === 0) {
        if (fileList && fileList.length > 0) {
          setLocalError("รองรับเฉพาะ JPEG, PNG, WebP หรือ PDF");
        }
        return;
      }
      onFilesSelected(files);
    },
    [onFilesSelected],
  );

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || isProcessing) return;
    setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (disabled || isProcessing) return;
    pickFiles(event.dataTransfer.files);
  }

  return (
    <div className={cn("space-y-3", className)}>
      <div
        role="button"
        tabIndex={disabled || isProcessing ? -1 : 0}
        aria-disabled={disabled || isProcessing}
        aria-label="ลากวางหรือคลิกเพื่ออัปโหลดรูปบิล"
        onKeyDown={(event) => {
          if (disabled || isProcessing) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onClick={() => {
          if (disabled || isProcessing) return;
          inputRef.current?.click();
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "relative flex min-h-[180px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-8 text-center transition",
          isDragging &&
            !disabled &&
            "border-blue-500 bg-blue-50/80 ring-2 ring-blue-200",
          !isDragging &&
            !disabled &&
            "border-slate-300 bg-slate-50/70 hover:border-blue-400 hover:bg-blue-50/40",
          (disabled || isProcessing) &&
            "cursor-not-allowed border-slate-200 bg-slate-100/80 opacity-70",
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          className="sr-only"
          disabled={disabled || isProcessing}
          onChange={(event) => {
            const selected = event.target.files;
            event.target.value = "";
            pickFiles(selected);
          }}
        />

        <div
          className={cn(
            "grid size-12 place-items-center rounded-2xl",
            isDragging ? "bg-blue-100 text-blue-700" : "bg-white text-slate-500 shadow-sm",
          )}
        >
          {isProcessing ? (
            <span className="size-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
          ) : (
            <UploadCloud className="size-6" aria-hidden />
          )}
        </div>

        <div>
          <p className="text-sm font-semibold text-slate-800">
            {isProcessing
              ? "กำลังอัปโหลดและอ่านบิลด้วย AI…"
              : isDragging
                ? "วางไฟล์ที่นี่"
                : "ลากวางรูปบิลหลายหน้า หรือคลิกเพื่อเลือกไฟล์"}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            JPEG / PNG / WebP / PDF · เลือกได้หลายหน้า · รวมเป็นตารางเดียว
          </p>
        </div>

        {!disabled && !isProcessing ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="pointer-events-none"
          >
            <FileImage className="size-3.5" aria-hidden />
            เลือกไฟล์บิล (หลายหน้าได้)
          </Button>
        ) : null}
      </div>

      {localError ? (
        <p role="alert" className="text-xs font-medium text-red-600">
          {localError}
        </p>
      ) : null}

      {(fileName || previewUrl) && (
        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="ตัวอย่างบิล"
              className="size-16 shrink-0 rounded-lg border border-slate-100 object-cover"
            />
          ) : (
            <div className="grid size-16 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-400">
              <FileImage className="size-6" aria-hidden />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-800">
              {fileName || "invoice"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              พร้อมส่งให้ Parse with AI
            </p>
          </div>
          {onClear && !isProcessing ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onClear();
              }}
              aria-label="ล้างไฟล์บิล"
              className="grid size-8 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="size-4" aria-hidden />
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
