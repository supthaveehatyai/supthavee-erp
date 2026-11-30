import "server-only";

import sharp from "sharp";

function isPassthrough(mimeType: string): boolean {
  const mime = mimeType.toLowerCase();
  return mime === "application/pdf" || mime.includes("spreadsheet") || mime.includes("excel") || mime === "application/vnd.ms-excel";
}

export async function toServerWebp(input: Buffer, mimeType?: string, opts?: { maxEdge?: number; quality?: number }): Promise<{ buffer: Buffer; contentType: string; ext: string }> {
  const mime = (mimeType || "").toLowerCase();
  if (isPassthrough(mime)) {
    const ext = mime === "application/pdf" ? "pdf" : mime.includes("sheet") ? "xlsx" : "xls";
    return { buffer: input, contentType: mime, ext };
  }
  if (mime && !mime.startsWith("image/")) {
    return { buffer: input, contentType: mime, ext: "bin" };
  }
  const edge = opts?.maxEdge ?? 1280;
  const buffer = await sharp(input, { failOn: "none" })
    .rotate()
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .webp({ quality: opts?.quality ?? 78, effort: 4 })
    .toBuffer();
  return { buffer, contentType: "image/webp", ext: "webp" };
}
