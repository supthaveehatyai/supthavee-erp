import "server-only";

export async function toServerWebp(
  input: Buffer,
  mimeType = "image/jpeg",
  opts?: { maxEdge?: number; quality?: number },
): Promise<{ buffer: Buffer; contentType: string; ext: string }> {
  if (!mimeType.startsWith("image/") || mimeType === "image/svg+xml") {
    const ext = mimeType === "application/pdf" ? "pdf" : "bin";
    return { buffer: input, contentType: mimeType || "application/octet-stream", ext };
  }
  try {
    const mod = await import("sharp");
    const sharpFn = mod.default ?? (mod as unknown as typeof import("sharp"));
    const webpBuffer = await sharpFn(input, { failOn: "none" })
      .rotate()
      .resize({
        width: opts?.maxEdge ?? 1280,
        height: opts?.maxEdge ?? 1280,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: opts?.quality ?? 78, effort: 4 })
      .toBuffer();
    return { buffer: webpBuffer, contentType: "image/webp", ext: "webp" };
  } catch (err) {
    console.warn("[fnb/server-webp] sharp unavailable on this runtime, falling back to compressed client image:", err);
    const ext = mimeType === "image/webp" ? "webp" : mimeType === "image/png" ? "png" : "jpg";
    return { buffer: input, contentType: mimeType || "image/jpeg", ext };
  }
}
