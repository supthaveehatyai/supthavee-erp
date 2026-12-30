import "server-only";

import { randomUUID } from "node:crypto";
import { schemaAdmin } from "@/lib/holding/schema-db";

const MAX_EDGE = 1600;
const JPEG_QUALITY = 85;

function sniffMime(raw: Buffer, fallback: string): string {
  if (raw.length > 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) return "image/jpeg";
  if (raw.length > 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47) return "image/png";
  if (raw.length > 12 && raw.toString("ascii", 0, 4) === "RIFF" && raw.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (raw.length > 12 && raw.toString("ascii", 4, 8) === "ftyp") return "image/heic";
  return fallback || "application/octet-stream";
}

export async function uploadFnbMenuMediaJpeg(input: {
  raw: Buffer;
  mimeType: string;
  brandCode: string;
  folderKind: "item" | "category" | "base" | "sop";
  codeKey: string;
}): Promise<{ publicUrl: string }> {
  const mimeType = sniffMime(input.raw, (input.mimeType || "").toLowerCase());
  let bytes = input.raw;
  let ext = "jpg";
  let contentType = "image/jpeg";

  try {
    const mod = await import("sharp");
    const sharpFn = (mod.default ?? mod) as unknown as (
      raw: Buffer,
      opts?: { failOn?: "none" },
    ) => {
      rotate: () => {
        resize: (
          width: number,
          height: number,
          opts: { fit: "inside"; withoutEnlargement: boolean },
        ) => {
          flatten: (opts: { background: string }) => {
            jpeg: (opts: { quality: number }) => { toBuffer: () => Promise<Buffer> };
          };
        };
      };
    };
    bytes = await sharpFn(input.raw, { failOn: "none" })
      .rotate()
      .resize(MAX_EDGE, MAX_EDGE, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#FFFFFF" })
      .jpeg({ quality: JPEG_QUALITY })
      .toBuffer();
  } catch {
    if (mimeType === "image/jpeg") {
      bytes = input.raw;
      ext = "jpg";
      contentType = "image/jpeg";
    } else if (mimeType === "image/png") {
      bytes = input.raw;
      ext = "png";
      contentType = "image/png";
    } else {
      throw new Error("แปลงรูปเป็น JPEG ไม่สำเร็จ กรุณาใช้ไฟล์ JPEG, PNG, WEBP หรือ HEIC");
    }
  }

  const asciiBrand = input.brandCode === "CHATORN" ? "chatorn" : "luckycup";
  const asciiKey = input.codeKey.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "menu";
  const objectPath = `menus/${asciiBrand}/${input.folderKind}/${asciiKey}/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const uploaded = await schemaAdmin().storage.from("fnb_operations").upload(objectPath, bytes, {
    contentType,
    upsert: false,
  });
  if (uploaded.error) {
    throw new Error(uploaded.error.message || "อัปโหลดรูปเมนูไม่สำเร็จ");
  }
  const publicUrl = schemaAdmin().storage.from("fnb_operations").getPublicUrl(objectPath).data.publicUrl?.trim() || "";
  if (!publicUrl) throw new Error("อัปโหลดสำเร็จ แต่สร้าง URL ไม่ได้");
  return { publicUrl };
}
