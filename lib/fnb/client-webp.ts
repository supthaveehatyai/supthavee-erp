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

export async function fileToJpeg(file: File, maxEdge = 1080, quality = 0.78): Promise<{ base64: string; blob: Blob }> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  try {
    const image = await loadImage(file);
    const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight, 1));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    if (!ctx) throw new Error("บีบอัดรูปไม่สำเร็จ");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("บีบอัดรูปไม่สำเร็จ");
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("อ่านรูปไม่สำเร็จ"));
      reader.readAsDataURL(blob);
    });
    return { base64, blob };
  } finally {
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = 0;
    canvas.height = 0;
  }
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
