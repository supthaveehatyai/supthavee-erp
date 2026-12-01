import { randomUUID } from "node:crypto";
import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบก่อนอัปโหลดรูป" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { branchCode?: string };
  const cleanBranch = String(body.branchCode || "").replace(/[^A-Za-z0-9_-]/g, "") || "branch";
  const tempPath = `tmp/${cleanBranch}/${Date.now()}-${randomUUID().slice(0, 8)}.bin`;
  const signed = await createAdminClient().storage.from("fnb_operations").createSignedUploadUrl(tempPath);
  if (signed.error || !signed.data?.signedUrl) return Response.json({ ok: false, error: signed.error?.message || "สร้างลิงก์อัปโหลดไม่สำเร็จ" }, { status: 500 });
  return Response.json({ ok: true, signedUrl: signed.data.signedUrl, token: signed.data.token, tempPath });
}
