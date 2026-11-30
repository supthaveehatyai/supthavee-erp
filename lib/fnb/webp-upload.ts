import { compressImage } from "@/lib/utils/image-compression";

function isPdf(file: Blob): boolean {
  if (file.type === "application/pdf") return true;
  return file instanceof File && file.name.toLowerCase().endsWith(".pdf");
}

export async function compressToWebpBlob(fileOrBlob: Blob, options?: { maxEdge?: number; quality?: number }): Promise<Blob> {
  if (isPdf(fileOrBlob)) return fileOrBlob;
  const maxEdge = options?.maxEdge ?? 1120;
  const quality = options?.quality ?? 0.78;
  const canvas = document.createElement("canvas");
  let bitmap: ImageBitmap | null = null;
  try {
    try {
      bitmap = await createImageBitmap(fileOrBlob, { resizeWidth: maxEdge, resizeQuality: "medium" });
    } catch {
      bitmap = await createImageBitmap(fileOrBlob);
    }
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height, 1));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("บีบอัดรูปไม่สำเร็จ");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    bitmap = null;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (blob?.type === "image/webp") return blob;
    const source = fileOrBlob instanceof File ? fileOrBlob : new File([fileOrBlob], "capture.jpg", { type: fileOrBlob.type || "image/jpeg" });
    return compressImage(source);
  } finally {
    bitmap?.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function uploadFnbWebpPhoto(file: Blob, branchCode: string, signal?: AbortSignal): Promise<{ publicUrl: string; serverTimeISO: string }> {
  const prepared = isPdf(file) ? file : await compressToWebpBlob(file);
  const body = new FormData();
  const name = prepared.type === "application/pdf" ? "document.pdf" : "capture.webp";
  body.set("file", new File([prepared], name, { type: prepared.type || "image/webp" }));
  body.set("branchCode", branchCode);
  const response = await fetch("/api/fnb/upload-photo", { method: "POST", body, signal });
  const data = await response.json().catch(() => ({})) as { ok?: boolean; publicUrl?: string; error?: string; serverTimeISO?: string };
  if (!response.ok || !data.ok || !data.publicUrl) throw new Error(data.error || "อัปโหลดรูปไม่สำเร็จ");
  return { publicUrl: data.publicUrl, serverTimeISO: data.serverTimeISO || new Date().toISOString() };
}
