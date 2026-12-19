import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { createClient } from "@/lib/supabase/server-admin";

export const runtime = "nodejs";

type UploadKind = "voiceover" | "scene_visual" | "master_asset";

function asciiToken(value: string, fallback: string): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return (cleaned || fallback).slice(0, 80);
}

function extensionOf(filename: string, contentType: string): string {
  const raw = filename.split(".").pop()?.toLowerCase() ?? "";
  const ext = raw.replace(/[^a-z0-9]/g, "").slice(0, 5);
  if (ext && ext !== filename.toLowerCase()) return ext === "jpeg" ? "jpg" : ext;
  if (contentType.includes("webm")) return "webm";
  if (contentType.includes("wav")) return "wav";
  if (contentType.includes("mpeg") || contentType.includes("mp3")) return "mp3";
  if (contentType.includes("mp4")) return "mp4";
  if (contentType.includes("quicktime")) return "mov";
  if (contentType.includes("png")) return "png";
  if (contentType.includes("webp")) return "webp";
  if (contentType.includes("jpeg")) return "jpg";
  if (contentType.includes("aac")) return "aac";
  return "bin";
}

function isVideo(contentType: string, ext: string): boolean {
  return contentType.startsWith("video/") || ext === "mp4" || ext === "mov" || ext === "webm";
}

export async function POST(request: Request) {
  await requireSuperAdmin();
  const body = await request.json().catch(() => null) as {
    brandSlug?: string;
    episodeCode?: string;
    kind?: UploadKind;
    sceneNo?: number;
    originalFilename?: string;
    contentType?: string;
  } | null;
  const kind = body?.kind;
  if (kind !== "voiceover" && kind !== "scene_visual" && kind !== "master_asset") {
    return NextResponse.json({ error: "ชนิดไฟล์ไม่ถูกต้อง" }, { status: 400 });
  }
  const brandSlug = asciiToken(String(body?.brandSlug ?? ""), "brand");
  const episodeCode = asciiToken(String(body?.episodeCode ?? ""), "episode");
  const original = String(body?.originalFilename ?? "file");
  const contentType = String(body?.contentType ?? "application/octet-stream");
  const ext = extensionOf(original, contentType);
  const stamp = Date.now();
  let storagePath = "";
  let suggestedLocalName = "";
  if (kind === "voiceover") {
    storagePath = `${brandSlug}/episodes/${episodeCode}/voiceover-${stamp}.${ext}`;
    suggestedLocalName = `${episodeCode}_voice.${ext}`;
  } else if (kind === "scene_visual") {
    const sceneNo = Math.max(1, Math.trunc(Number(body?.sceneNo) || 1));
    const pad = String(sceneNo).padStart(2, "0");
    storagePath = `${brandSlug}/episodes/${episodeCode}/scene-${pad}-${stamp}.${ext}`;
    suggestedLocalName = `${isVideo(contentType, ext) ? "VDO-Scene" : "Scene"}-${pad}.${ext}`;
  } else {
    const asset = asciiToken(original.replace(/\.[^.]+$/, ""), "asset");
    storagePath = `${brandSlug}/master/${asset}-${stamp}.${ext}`;
    suggestedLocalName = `${asset}.${ext}`;
  }
  if (/[^A-Za-z0-9/._-]/.test(storagePath)) {
    return NextResponse.json({ error: "พาธไฟล์ต้องเป็นภาษาอังกฤษล้วน" }, { status: 400 });
  }

  const admin = createClient();
  const created = await admin.storage.from("media_studio").createSignedUploadUrl(storagePath, { upsert: true });
  if (created.error || !created.data?.signedUrl || !created.data.token) {
    return NextResponse.json({ error: created.error?.message || "สร้างลิงก์อัปโหลดไม่สำเร็จ" }, { status: 500 });
  }
  return NextResponse.json({
    signedUrl: created.data.signedUrl,
    token: created.data.token,
    storagePath,
    suggestedLocalName,
  });
}
