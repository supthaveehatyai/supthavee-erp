import "server-only";

export async function convertMapUploadToLineSafeImage(buffer: Buffer, mimeType: string): Promise<{ bytes: Buffer; ext: "jpg" | "png"; contentType: "image/jpeg" | "image/png" }> {
  try {
    const sharpMod = await import("sharp");
    const bytes = await sharpMod.default(buffer, { failOn: "none" }).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
    return { bytes, ext: "jpg", contentType: "image/jpeg" };
  } catch {
    if (mimeType === "image/png") return { bytes: buffer, ext: "png", contentType: "image/png" };
    if (mimeType === "image/jpeg" || mimeType === "image/jpg") return { bytes: buffer, ext: "jpg", contentType: "image/jpeg" };
    throw new Error("แปลงรูปแผนที่ไม่สำเร็จ และไฟล์ต้นฉบับไม่ใช่ JPEG หรือ PNG");
  }
}
