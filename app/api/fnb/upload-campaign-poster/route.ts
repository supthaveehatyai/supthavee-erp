import { randomUUID } from "node:crypto";
import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบก่อนอัปโหลดโปสเตอร์" }, { status: 401 });
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ ok: false, error: "ไม่พบไฟล์โปสเตอร์" }, { status: 400 });
  const brand = String(form.get("brand") || "LUCKY_CUP").replace(/[^A-Za-z0-9_-]/g, "") || "LUCKY_CUP";
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()).replace(/-/g, "");
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  const path = `campaigns/${brand}/${day}/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const admin = createAdminClient();
  const uploaded = await admin.storage.from("fnb_operations").upload(path, Buffer.from(await file.arrayBuffer()), {
    contentType: file.type || "image/jpeg",
    upsert: false,
  });
  if (uploaded.error) return Response.json({ ok: false, error: uploaded.error.message || "อัปโหลดโปสเตอร์ไม่สำเร็จ" }, { status: 500 });
  const publicUrl = admin.storage.from("fnb_operations").getPublicUrl(path).data.publicUrl;
  return Response.json({ ok: true, publicUrl, storagePath: path });
}
