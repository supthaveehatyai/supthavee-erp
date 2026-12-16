import "server-only";

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" }[char] || char));
}

export async function toServerWebp(
  input: Buffer,
  mimeType = "image/jpeg",
  opts?: { maxEdge?: number; quality?: number; label?: string; slip?: boolean },
): Promise<{ buffer: Buffer; contentType: string; ext: string }> {
  if (!mimeType.startsWith("image/") || mimeType === "image/svg+xml") {
    const ext = mimeType === "application/pdf" ? "pdf" : "bin";
    return { buffer: input, contentType: mimeType || "application/octet-stream", ext };
  }
  try {
    const mod = await import("sharp");
    const sharpFn = mod.default ?? (mod as unknown as typeof import("sharp"));
    const edge = opts?.maxEdge ?? 1280;
    const oriented = await sharpFn(input, { failOn: "none" }).rotate().toBuffer();
    const orientedMeta = await sharpFn(oriented).metadata();
    const orientedWidth = orientedMeta.width || edge;
    const orientedHeight = orientedMeta.height || edge;
    const tallSlip = opts?.slip === true || orientedHeight > orientedWidth * 1.8;
    const resized = await sharpFn(oriented)
      .resize(tallSlip
        ? { width: 1150, height: 4800, fit: "inside", withoutEnlargement: true }
        : { width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .toBuffer();
    let stamped = resized;
    const label = (opts?.label || "").replace(/[^\x20-\x7E]/g, "").trim();
    if (label) {
      try {
        const meta = await sharpFn(resized).metadata();
        const width = Math.max(1, meta.width || edge);
        const svg = `<svg width="${width}" height="44" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#0f172a" fill-opacity="0.72"/><text x="12" y="28" fill="#ffffff" font-family="sans-serif" font-size="18">${escapeXml(label.slice(0, 96))}</text></svg>`;
        stamped = await sharpFn(resized).composite([{ input: Buffer.from(svg), gravity: "south" }]).toBuffer();
      } catch (overlayError) {
        console.warn("[fnb/server-webp] ascii overlay skipped:", overlayError);
        stamped = resized;
      }
    }
    const webpBuffer = await sharpFn(stamped).webp({ quality: opts?.quality ?? 78, effort: 4 }).toBuffer();
    return { buffer: webpBuffer, contentType: "image/webp", ext: "webp" };
  } catch (err) {
    if (/heic|heif|avif/i.test(mimeType)) throw err;
    console.warn("[fnb/server-webp] sharp unavailable on this runtime, falling back to compressed client image:", err);
    const ext = mimeType === "image/webp" ? "webp" : mimeType === "image/png" ? "png" : "jpg";
    return { buffer: input, contentType: mimeType || "image/jpeg", ext };
  }
}
