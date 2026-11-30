function isPdf(file: Blob): boolean {
  if (file.type === "application/pdf") return true;
  return file instanceof File && file.name.toLowerCase().endsWith(".pdf");
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("อ่านรูปไม่สำเร็จ"));
    };
    image.src = url;
  });
}

export async function compressToJpegBlob(fileOrBlob: Blob, options?: { maxEdge?: number; quality?: number }): Promise<Blob> {
  if (isPdf(fileOrBlob)) return fileOrBlob;
  const maxEdge = options?.maxEdge ?? 1080;
  const quality = options?.quality ?? 0.78;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  try {
    const image = await loadImage(fileOrBlob);
    const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight, 1));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    if (!ctx) throw new Error("บีบอัดรูปไม่สำเร็จ");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("บีบอัดรูปไม่สำเร็จ");
    return blob;
  } finally {
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function compressToWebpBlob(fileOrBlob: Blob, options?: { maxEdge?: number; quality?: number }): Promise<Blob> {
  return compressToJpegBlob(fileOrBlob, options);
}

export async function uploadFnbWebpPhoto(file: Blob, branchCode: string, signal?: AbortSignal): Promise<{ publicUrl: string; serverTimeISO: string }> {
  const prepared = isPdf(file) || file.type === "image/jpeg" ? file : await compressToJpegBlob(file);
  const body = new FormData();
  const name = prepared.type === "application/pdf" ? "document.pdf" : "capture.jpg";
  body.set("file", new File([prepared], name, { type: prepared.type === "application/pdf" ? "application/pdf" : "image/jpeg" }));
  body.set("branchCode", branchCode);
  const response = await fetch("/api/fnb/upload-photo", { method: "POST", body, signal });
  const data = await response.json().catch(() => ({})) as { ok?: boolean; publicUrl?: string; error?: string; serverTimeISO?: string };
  if (!response.ok || !data.ok || !data.publicUrl) throw new Error(data.error || "อัปโหลดรูปไม่สำเร็จ");
  return { publicUrl: data.publicUrl, serverTimeISO: data.serverTimeISO || new Date().toISOString() };
}
