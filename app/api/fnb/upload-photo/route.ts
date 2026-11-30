import { randomUUID } from "node:crypto";
import { toServerWebp } from "@/lib/fnb/server-webp";
import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function asciiPath(branchCode: string, folder: string, extension: string): string {
  const branch = branchCode.replace(/[^A-Za-z0-9_-]/g, "") || "branch";
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()).replace(/-/g, "");
  const cleanFolder = folder.replace(/[^A-Za-z0-9/_-]/g, "");
  const ext = extension.replace(/[^a-z0-9]/g, "") || "webp";
  const name = `${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  if (cleanFolder.startsWith("ops/")) return `${cleanFolder.replace(/\/+$/, "")}/${name}`;
  return `ops/${branch}/${day}/${name}`;
}

export async function POST(request: Request) {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบก่อนอัปโหลดรูป" }, { status: 401 });
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ ok: false, error: "ไม่พบไฟล์รูป" }, { status: 400 });
  const branchCode = String(form.get("branchCode") || form.get("branch_code") || "");
  const folder = String(form.get("folder") || "");
  const raw = Buffer.from(await file.arrayBuffer());
  const prepared = file.type.startsWith("image/") || !file.type
    ? await toServerWebp(raw, file.type || "image/jpeg", { maxEdge: 1280, quality: 78 })
    : { buffer: raw, contentType: file.type, ext: file.type === "application/pdf" ? "pdf" : "bin" };
  const path = asciiPath(branchCode, folder, prepared.ext);
  const admin = createAdminClient();
  const uploaded = await admin.storage.from("fnb_operations").upload(path, prepared.buffer, {
    contentType: prepared.contentType,
    upsert: false,
  });
  if (uploaded.error) return Response.json({ ok: false, error: uploaded.error.message || "อัปโหลดรูปไม่สำเร็จ" }, { status: 500 });
  const publicUrl = admin.storage.from("fnb_operations").getPublicUrl(path).data.publicUrl;
  return Response.json({ ok: true, publicUrl, serverTimeISO: new Date().toISOString() });
}
