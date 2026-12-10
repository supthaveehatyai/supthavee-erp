import { compressImageForMobileUpload } from "@/lib/fnb/client-webp";

export type FnbPhotoUploadOptions = {
  signal?: AbortSignal;
  stage?: string;
  taskKey?: string;
  staffName?: string;
  enforceFreshness?: boolean;
  assisted?: boolean;
};

type UploadedPhoto = { publicUrl: string; previewUrl: string; serverTimeISO: string; capturedAtISO?: string | null };

function optionsOf(opts?: AbortSignal | FnbPhotoUploadOptions): FnbPhotoUploadOptions {
  if (!opts) return {};
  if (typeof AbortSignal !== "undefined" && opts instanceof AbortSignal) return { signal: opts };
  return opts as FnbPhotoUploadOptions;
}

async function readJson(response: Response): Promise<UploadedPhoto & { ok?: boolean; error?: string; signedUrl?: string; tempPath?: string; previewUrl?: string }> {
  return response.json().catch(() => ({})) as Promise<UploadedPhoto & { ok?: boolean; error?: string; signedUrl?: string; tempPath?: string; previewUrl?: string }>;
}

async function uploadByForm(file: Blob, branchCode: string, options: FnbPhotoUploadOptions): Promise<UploadedPhoto> {
  const body = new FormData();
  const name = file.type === "application/pdf" ? "document.pdf" : "capture.jpg";
  const type = file.type || "image/jpeg";
  body.set("file", file instanceof File ? file : new File([file], name, { type }));
  body.set("branchCode", branchCode);
  body.set("stage", options.stage || "");
  body.set("taskKey", options.taskKey || "");
  body.set("staffName", options.staffName || "");
  body.set("fileLastModified", String(file instanceof File ? file.lastModified : Date.now()));
  body.set("enforceFreshness", options.enforceFreshness ? "1" : "0");
  body.set("assisted", options.assisted ? "1" : "0");
  const response = await fetch("/api/fnb/upload-photo", { method: "POST", body, signal: options.signal });
  const data = await readJson(response);
  if (!response.ok || !data.ok || !data.publicUrl) throw new Error(data.error || "อัปโหลดรูปไม่สำเร็จ");
  return { publicUrl: data.publicUrl, previewUrl: data.previewUrl || data.publicUrl, serverTimeISO: data.serverTimeISO || new Date().toISOString(), capturedAtISO: data.capturedAtISO };
}

export async function compressToWebpBlob(fileOrBlob: Blob): Promise<Blob> {
  return compressImageForMobileUpload(fileOrBlob);
}

export async function compressToJpegBlob(fileOrBlob: Blob): Promise<Blob> {
  return compressImageForMobileUpload(fileOrBlob);
}

export async function uploadFnbWebpPhoto(file: Blob, branchCode: string, opts?: AbortSignal | FnbPhotoUploadOptions): Promise<UploadedPhoto> {
  const options = optionsOf(opts);
  const prepared = await compressImageForMobileUpload(file, { maxEdge: 1600, quality: 0.82 });
  let sent = false;
  try {
    const presign = await fetch("/api/fnb/upload-photo/presign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branchCode }),
      signal: options.signal,
    });
    const ticket = await readJson(presign);
    if (!presign.ok || !ticket.ok || !ticket.signedUrl || !ticket.tempPath) throw new Error(ticket.error || "ขอลิงก์อัปโหลดไม่สำเร็จ");
    const contentType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(prepared.type) ? prepared.type : "application/octet-stream";
    const put = await fetch(ticket.signedUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType, "x-upsert": "true" },
      body: prepared,
      signal: options.signal,
    });
    if (!put.ok) {
      const failed = await put.json().catch(() => ({})) as { error?: string };
      throw new Error(failed.error || "ไฟล์รูปมีขนาดใหญ่เกินกำหนดหรือสัญญาณเน็ตสะดุด กรุณาลองใหม่อีกครั้ง");
    }
    sent = true;
    const finalized = await fetch("/api/fnb/upload-photo/finalize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tempPath: ticket.tempPath,
        branchCode,
        stage: options.stage || "",
        taskKey: options.taskKey || "",
        staffName: options.staffName || "",
        fileLastModified: prepared.lastModified,
        enforceFreshness: options.enforceFreshness === true,
        assisted: options.assisted === true,
      }),
      signal: options.signal,
    });
    const data = await readJson(finalized);
    if (!finalized.ok || !data.ok || !data.publicUrl) throw new Error(data.error || "ตรวจรูปไม่สำเร็จ");
    return { publicUrl: data.publicUrl, previewUrl: data.previewUrl || data.publicUrl, serverTimeISO: data.serverTimeISO || new Date().toISOString(), capturedAtISO: data.capturedAtISO };
  } catch (error) {
    if (sent || prepared.size > 4_000_000) throw error instanceof Error ? error : new Error("อัปโหลดรูปไม่สำเร็จ");
    return uploadByForm(prepared, branchCode, options);
  }
}
