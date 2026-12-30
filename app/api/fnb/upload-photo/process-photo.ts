import { createHash, randomUUID } from "node:crypto";
import { extractExifCaptureTime } from "@/lib/fnb/exif-time";
import { toServerWebp } from "@/lib/fnb/server-webp";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { hammingDistance64Hex } from "@/lib/system/pure/branch-geofence";

const TWO_HOURS_MS = 7_200_000;
const FUTURE_SLACK_MS = 10 * 60 * 1000;
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const CHECKIN_FUTURE_SLACK_MS = 5 * 60 * 1000;

export type FnbPhotoProcessInput = {
  raw: Buffer;
  mimeType: string;
  branchCode: string;
  stage: string;
  taskKey: string;
  staffName: string;
  fileLastModified: number;
  enforceFreshness: boolean;
  assisted: boolean;
};

function ascii(value: string, fallback: string): string {
  const clean = value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  return clean || fallback;
}

function bangkokParts(date: Date): { day: string; hm: string } {
  return {
    day: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(date),
    hm: new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date),
  };
}

function sniffMime(raw: Buffer, fallback: string): string {
  if (raw.length > 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) return "image/jpeg";
  if (raw.length > 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47) return "image/png";
  if (raw.length > 12 && raw.toString("ascii", 0, 4) === "RIFF" && raw.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (raw.length > 12 && raw.toString("ascii", 4, 8) === "ftyp") return "image/heic";
  if (raw.length > 4 && raw.toString("ascii", 0, 4) === "%PDF") return "application/pdf";
  return fallback || "application/octet-stream";
}

async function computePerceptualDhashHex(raw: Buffer): Promise<string | null> {
  try {
    const mod = await import("sharp");
    const sharpFn = (mod.default ?? mod) as unknown as (input: Buffer, opts?: { failOn?: "none" }) => {
      rotate: () => { grayscale: () => { resize: (w: number, h: number, opts: { fit: "fill" }) => { raw: () => { toBuffer: () => Promise<Buffer> } } } };
    };
    const pixels = await sharpFn(raw, { failOn: "none" }).rotate().grayscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
    if (pixels.length < 72) return null;
    let bits = BigInt(0);
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        const left = pixels[row * 9 + col] ?? 0;
        const right = pixels[row * 9 + col + 1] ?? 0;
        bits = (bits << BigInt(1)) | (left > right ? BigInt(1) : BigInt(0));
      }
    }
    return bits.toString(16).padStart(16, "0");
  } catch {
    return null;
  }
}

function checkinFreshnessError(capturedMs: number, now: number): string | null {
  const stamp = capturedMs > 0 ? `${bangkokParts(new Date(capturedMs)).day} ${bangkokParts(new Date(capturedMs)).hm}` : "ไม่พบเวลาถ่าย";
  const message = `รูปถ่ายเข้างานนี้ถ่ายไว้เมื่อ ${stamp} (เกิน 30 นาทีหรือเป็นรูปเก่า) กรุณาถ่ายรูปหน้าร้านสดใหม่ภายใน 30 นาที`;
  if (!(capturedMs > 0)) return message;
  const shot = bangkokParts(new Date(capturedMs)).day;
  const today = bangkokParts(new Date(now)).day;
  if (capturedMs - now > CHECKIN_FUTURE_SLACK_MS || now - capturedMs > THIRTY_MINUTES_MS || shot !== today) return message;
  return null;
}

function freshnessError(capturedMs: number, now: number): string | null {
  const stamp = capturedMs > 0 ? `${bangkokParts(new Date(capturedMs)).day} ${bangkokParts(new Date(capturedMs)).hm}` : "ไม่พบเวลาถ่าย";
  const message = `รูปนี้ถ่ายไว้เมื่อ ${stamp} (เกิน 2 ชั่วโมงหรือเป็นรูปวันเก่า) กรุณาใช้รูปที่ถ่ายในรอบงานปัจจุบัน`;
  if (!(capturedMs > 0)) return message;
  const shot = bangkokParts(new Date(capturedMs)).day;
  const today = bangkokParts(new Date(now)).day;
  if (capturedMs - now > FUTURE_SLACK_MS || now - capturedMs > TWO_HOURS_MS || shot !== today) return message;
  return null;
}

export async function processFnbPhoto(input: FnbPhotoProcessInput): Promise<{ ok: true; publicUrl: string; serverTimeISO: string; capturedAtISO: string | null } | { ok: false; error: string; status: number }> {
  const now = new Date();
  const mimeType = sniffMime(input.raw, input.mimeType);
  const image = mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
  const exifDate = image ? extractExifCaptureTime(input.raw) : null;
  const capturedMs = exifDate ? exifDate.getTime() : (Number(input.fileLastModified) > 0 ? Number(input.fileLastModified) : 0);
  const branch = ascii(input.branchCode, "branch");
  const stage = ascii(input.stage, "STAGE");
  const taskKey = ascii(input.taskKey, stage);
  const isCheckinStage = stage.toUpperCase() === "CHECKIN";
  const stageInstance = `${stage}:${taskKey}`.slice(0, 30);
  let checkinDhash: string | null = null;
  if (image && (isCheckinStage || (input.enforceFreshness && !input.assisted))) {
    if (isCheckinStage) {
      const stale = checkinFreshnessError(capturedMs, now.getTime());
      if (stale) return { ok: false, error: stale, status: 422 };
      const hash = createHash("sha256").update(input.raw).digest("hex");
      const existing = await schemaAdmin().schema("fnb").from("uploaded_media_hashes").select("sha256_hash").eq("sha256_hash", hash).limit(1);
      const rows = Array.isArray(existing.data) ? existing.data : [];
      if (rows.length > 0) {
        return { ok: false, error: "รูปนี้เคยถูกใช้บันทึกในระบบไปแล้ว ห้ามนำรูปเดิมหรือรูปจากเพื่อนมาใช้เช็กอินซ้ำ กรุณาถ่ายรูปหน้าร้านใหม่", status: 422 };
      }
      checkinDhash = await computePerceptualDhashHex(input.raw);
      if (checkinDhash) {
        const hashTable = schemaAdmin().schema("fnb").from("uploaded_media_hashes") as unknown as {
          select: (columns: string) => {
            eq: (column: string, value: string) => {
              ilike: (column: string, value: string) => {
                not: (column: string, operator: string, value: null) => {
                  order: (column: string, options?: { ascending?: boolean }) => {
                    limit: (count: number) => Promise<{ data: unknown; error: { message?: string } | null }>;
                  };
                };
              };
            };
          };
        };
        const prior = await hashTable.select("perceptual_dhash, work_date, uploaded_by_name").eq("branch_code", branch).ilike("stage_instance", "CHECKIN%").not("perceptual_dhash", "is", null).order("created_at", { ascending: false }).limit(200);
        if (!prior.error) {
          const priorRows = Array.isArray(prior.data) ? prior.data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
          if (priorRows.some((row) => hammingDistance64Hex(checkinDhash || "", String(row.perceptual_dhash ?? "")) <= 4)) {
            return { ok: false, error: "ตรวจพบรูปภาพซ้ำหรือแคปหน้าจอจากรูปเช็กอินเดิม กรุณาถ่ายรูปหน้าร้านสดใหม่จากกล้องโดยตรง", status: 422 };
          }
        }
      }
    } else {
      const stale = freshnessError(capturedMs, now.getTime());
      if (stale) return { ok: false, error: stale, status: 422 };
      const hash = createHash("sha256").update(input.raw).digest("hex");
      const today = bangkokParts(now).day;
      const existing = await schemaAdmin().schema("fnb").from("uploaded_media_hashes").select("sha256_hash, work_date, branch_code, stage_instance").eq("sha256_hash", hash).maybeSingle();
      const row = existing.data && typeof existing.data === "object" ? existing.data as Record<string, unknown> : null;
      if (row) {
        const sameDay = String(row.work_date ?? "").slice(0, 10) === today;
        const sameBranch = ascii(String(row.branch_code ?? ""), "") === branch;
        const sameTask = String(row.stage_instance ?? "") === stageInstance;
        if (!sameDay || !sameBranch || !sameTask) {
          return { ok: false, error: "รูปนี้เคยถูกใช้ส่งในจุดอื่นหรือวันอื่นไปแล้ว ห้ามนำรูปเดิมมาส่งซ้ำ", status: 422 };
        }
      }
    }
  }
  const shot = capturedMs > 0 ? bangkokParts(new Date(capturedMs)) : null;
  const server = bangkokParts(now);
  const label = image ? `${server.day} ${server.hm} | SHOT ${shot?.hm || "--:--"} | ${branch} | ${stage}` : "";
  const isSlipStage = /SLIP|POS|RECEIPT/i.test(`${input.stage} ${input.taskKey}`);
  let prepared: { buffer: Buffer; contentType: string; ext: string };
  if (mimeType === "application/pdf") {
    const { convertSingleOrStitchedPdfToImage } = await import("@/lib/fnb/pdf-raster-extract");
    const converted = await convertSingleOrStitchedPdfToImage(input.raw);
    if (converted) prepared = { buffer: converted.buffer, contentType: converted.contentType, ext: converted.ext };
    else if (input.raw.length > 6 * 1024 * 1024) return { ok: false, error: "ไฟล์ PDF นี้มีขนาดใหญ่เกิน 6 MB กรุณาแคปหน้าจอสลิปเป็นรูปภาพแล้วแนบใหม่", status: 422 };
    else prepared = { buffer: input.raw, contentType: "application/pdf", ext: "pdf" };
  } else if (!image) prepared = { buffer: input.raw, contentType: mimeType || "application/octet-stream", ext: "bin" };
  else {
    try {
      prepared = await toServerWebp(input.raw, mimeType, { maxEdge: 1280, quality: 78, label, slip: isSlipStage });
    } catch {
      return { ok: false, error: "ฟอร์แมตรูปจากคลัง iPhone นี้แปลงไม่ได้ กรุณาแคปหน้าจอรูปสลิปหรือถ่ายจากกล้องโดยตรง", status: 422 };
    }
  }
  const path = `ops/${branch}/${server.day.replace(/-/g, "")}/${Date.now()}-${randomUUID().slice(0, 8)}.${prepared.ext}`;
  const admin = createAdminClient();
  const uploaded = await admin.storage.from("fnb_operations").upload(path, prepared.buffer, { contentType: prepared.contentType, upsert: false });
  if (uploaded.error) return { ok: false, error: uploaded.error.message || "อัปโหลดรูปไม่สำเร็จ", status: 500 };
  if (image) {
    const hash = createHash("sha256").update(input.raw).digest("hex");
    const dhash = checkinDhash ?? await computePerceptualDhashHex(input.raw);
    const publicUrl = admin.storage.from("fnb_operations").getPublicUrl(path).data.publicUrl;
    const payload = {
      sha256_hash: hash,
      branch_code: branch,
      work_date: server.day,
      stage_instance: stageInstance,
      uploaded_by_name: input.staffName || "-",
      storage_url: publicUrl,
      ...(dhash ? { perceptual_dhash: dhash } : {}),
    };
    const recorded = await schemaAdmin().schema("fnb").from("uploaded_media_hashes").insert(payload);
    if (recorded.error && /perceptual_dhash|column|schema cache/i.test(recorded.error.message || "")) {
      const retry = await schemaAdmin().schema("fnb").from("uploaded_media_hashes").insert({
        sha256_hash: hash,
        branch_code: branch,
        work_date: server.day,
        stage_instance: stageInstance,
        uploaded_by_name: input.staffName || "-",
        storage_url: publicUrl,
      });
      if (retry.error && !/duplicate|unique/i.test(retry.error.message || "")) {
        console.warn("[fnb/upload-photo] hash log skipped:", retry.error.message);
      }
    } else if (recorded.error && !/duplicate|unique/i.test(recorded.error.message || "")) {
      console.warn("[fnb/upload-photo] hash log skipped:", recorded.error.message);
    }
  }
  return {
    ok: true,
    publicUrl: admin.storage.from("fnb_operations").getPublicUrl(path).data.publicUrl,
    serverTimeISO: now.toISOString(),
    capturedAtISO: capturedMs > 0 ? new Date(capturedMs).toISOString() : null,
  };
}
