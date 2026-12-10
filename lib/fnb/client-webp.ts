function cleanCaptureName(type: string, name = ""): string {
  const lower = `${type} ${name}`.toLowerCase();
  if (lower.includes("pdf")) return "document.pdf";
  if (lower.includes("heif")) return "capture.heif";
  if (lower.includes("heic")) return "capture.heic";
  if (lower.includes("webp")) return "capture.webp";
  if (lower.includes("png")) return "capture.png";
  return "capture.jpg";
}

export async function compressImageForMobileUpload(fileOrBlob: Blob, opts?: { maxEdge?: number; quality?: number }): Promise<File> {
  const lastModified = fileOrBlob instanceof File ? fileOrBlob.lastModified : Date.now();
  const type = (fileOrBlob.type || "").toLowerCase();
  const originalName = fileOrBlob instanceof File ? fileOrBlob.name : "";
  if (type === "application/pdf" || (type && !type.startsWith("image/"))) {
    if (fileOrBlob instanceof File) return fileOrBlob;
    return new File([fileOrBlob], cleanCaptureName(type), { type: type || "application/octet-stream", lastModified });
  }
  if ((type === "image/jpeg" || type === "image/webp") && fileOrBlob.size <= 380_000) {
    return new File([fileOrBlob], type === "image/webp" ? "capture.webp" : "capture.jpg", { type, lastModified });
  }
  if (typeof document === "undefined") {
    return new File([fileOrBlob], cleanCaptureName(type, originalName), { type: type || "application/octet-stream", lastModified });
  }
  const objectUrl = URL.createObjectURL(fileOrBlob);
  const img = new Image();
  img.decoding = "async";
  const canvas = document.createElement("canvas");
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode"));
      img.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error("decode");
    const maxEdge = opts?.maxEdge ?? 1600;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    let targetW = Math.max(1, Math.round(width * scale));
    let targetH = Math.max(1, Math.round(height * scale));
    const maxPixels = 2_560_000;
    if (targetW * targetH > maxPixels) {
      const fit = Math.sqrt(maxPixels / (targetW * targetH));
      targetW = Math.max(1, Math.floor(targetW * fit));
      targetH = Math.max(1, Math.floor(targetH * fit));
    }
    canvas.width = targetW;
    canvas.height = targetH;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas");
    context.drawImage(img, 0, 0, targetW, targetH);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((value) => resolve(value), "image/jpeg", opts?.quality ?? 0.82));
    if (!blob) throw new Error("blob");
    return new File([blob], "capture.jpg", { type: "image/jpeg", lastModified });
  } catch {
    return new File([fileOrBlob], cleanCaptureName(type, originalName), { type: type || "application/octet-stream", lastModified });
  } finally {
    URL.revokeObjectURL(objectUrl);
    img.src = "";
    canvas.width = 0;
    canvas.height = 0;
  }
}

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("อ่านรูปไม่สำเร็จ"));
    reader.readAsDataURL(file);
  });
}

export async function fileToJpeg(file: File): Promise<{ base64: string; blob: Blob }> {
  const prepared = await compressImageForMobileUpload(file);
  return { base64: await readDataUrl(prepared), blob: prepared };
}

export async function fileToWebp(file: File): Promise<{ base64: string; blob: Blob }> {
  return fileToJpeg(file);
}

export function blockWindowFileDrop() {
  function block(event: DragEvent) {
    event.preventDefault();
  }
  window.addEventListener("dragover", block);
  window.addEventListener("drop", block);
  return () => {
    window.removeEventListener("dragover", block);
    window.removeEventListener("drop", block);
  };
}
