import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";
import { getUserAccessContext } from "@/lib/holding/workspace-access";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  const access = await getUserAccessContext(data.user.id);
  if (!access?.isSuperAdmin && !access?.allowedWorkspaces.includes("fnb")) {
    return Response.json({ ok: false, error: "ไม่มีสิทธิ์ส่งตารางกะ" }, { status: 403 });
  }
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ ok: false, error: "ไม่พบไฟล์ภาพ" }, { status: 400 });
  const brand = String(form.get("brand") || "LUCKY_CUP").replace(/[^A-Za-z0-9_-]/g, "") || "LUCKY_CUP";
  const month = String(form.get("month") || "").replace(/[^0-9-]/g, "").slice(0, 7);
  const owner = String(form.get("owner") || "branch").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) || "branch";
  const path = `fnb/roster-cards/${brand}/${month || "0000-00"}/${owner}_${Date.now()}.png`;
  const uploaded = await createAdminClient().storage.from("fnb_operations").upload(path, Buffer.from(await file.arrayBuffer()), {
    contentType: "image/png",
    upsert: false,
  });
  if (uploaded.error) return Response.json({ ok: false, error: uploaded.error.message || "อัปโหลดรูปตารางไม่สำเร็จ" }, { status: 500 });
  return Response.json({ ok: true, storagePath: path });
}
