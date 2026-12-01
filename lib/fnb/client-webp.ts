function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("อ่านรูปไม่สำเร็จ"));
    reader.readAsDataURL(file);
  });
}

export async function fileToJpeg(file: File): Promise<{ base64: string; blob: Blob }> {
  return { base64: await readDataUrl(file), blob: file };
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
