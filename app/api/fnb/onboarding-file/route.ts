import { randomUUID } from "node:crypto";
import { toServerWebp } from "@/lib/fnb/server-webp";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";
import { getUserAccessContext } from "@/lib/holding/workspace-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function asciiBrand(value: string): string {
  return value === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
}

export async function POST(request: Request) {
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ ok: false, error: "ไม่พบไฟล์" }, { status: 400 });
  const token = String(form.get("token") || "").replace(/[^a-zA-Z0-9-]/g, "");
  const kind = String(form.get("kind") || "") === "bankbook" ? "bankbook" : "idcard";
  const admin = createAdminClient();
  let brand = asciiBrand(String(form.get("brand") || ""));
  if (token) {
    const link = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("brand_code, status, expires_at").eq("token", token).maybeSingle();
    const row = link.data as { brand_code?: string; status?: string; expires_at?: string } | null;
    if (!row || row.status !== "ACTIVE" || (row.expires_at && row.expires_at < new Date().toISOString())) {
      return Response.json({ ok: false, error: "ลิงก์นี้ใช้ไม่ได้หรือหมดอายุแล้ว" }, { status: 403 });
    }
    brand = asciiBrand(row.brand_code || brand);
  } else {
    const supabase = await createSupabaseSSRClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const ctx = await getUserAccessContext(data.user.id);
    const hr = ctx?.isSuperAdmin || ctx?.fnbModulePermissions.people_payroll;
    if (!hr) return Response.json({ ok: false, error: "ไม่มีสิทธิ์อัปโหลดเอกสารบุคคล" }, { status: 403 });
  }
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()).replace(/-/g, "");
  const raw = Buffer.from(await file.arrayBuffer());
  const prepared = file.type.startsWith("image/") || !file.type ? await toServerWebp(raw, file.type || "image/jpeg") : { buffer: raw, contentType: file.type, ext: "bin" };
  const path = `fnb/${brand}/${day}/${kind}-${randomUUID()}.${prepared.ext}`;
  const uploaded = await admin.storage.from("corporate_vault").upload(path, prepared.buffer, {
    contentType: prepared.contentType,
    upsert: false,
  });
  if (uploaded.error) return Response.json({ ok: false, error: uploaded.error.message || "อัปโหลดเอกสารไม่สำเร็จ" }, { status: 500 });
  return Response.json({ ok: true, storagePath: path });
}
