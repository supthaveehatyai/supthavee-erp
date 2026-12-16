export type SystemImageProfile = "OCR_CLARITY" | "LIVE_EVIDENCE" | "CATALOG_HQ";

const PROFILES: Record<SystemImageProfile, { maxEdge: number; quality: number }> = {
  OCR_CLARITY: { maxEdge: 2200, quality: 0.9 },
  LIVE_EVIDENCE: { maxEdge: 1600, quality: 0.8 },
  CATALOG_HQ: { maxEdge: 2400, quality: 0.92 },
};

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));
}

export async function encodeSystemImage(file: Blob, profile: SystemImageProfile = "OCR_CLARITY"): Promise<File> {
  const lastModified = file instanceof File ? file.lastModified : Date.now();
  const spec = PROFILES[profile];
  if (typeof document === "undefined") {
    return new File([file], "capture.jpg", { type: file.type || "image/jpeg", lastModified });
  }
  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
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
    const scale = Math.min(1, spec.maxEdge / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = await canvasBlob(canvas, "image/webp", spec.quality);
    if (webp && webp.type === "image/webp") {
      return new File([webp], "capture.webp", { type: "image/webp", lastModified });
    }
    const jpeg = await canvasBlob(canvas, "image/jpeg", spec.quality);
    if (!jpeg) throw new Error("encode");
    return new File([jpeg], "capture.jpg", { type: "image/jpeg", lastModified });
  } catch {
    return new File([file], "capture.jpg", { type: file.type || "image/jpeg", lastModified });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function blockWindowFileDrop(): () => void {
  if (typeof window === "undefined") return () => undefined;
  const stop = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("dragover", stop);
  window.addEventListener("drop", stop);
  return () => {
    window.removeEventListener("dragover", stop);
    window.removeEventListener("drop", stop);
  };
}
