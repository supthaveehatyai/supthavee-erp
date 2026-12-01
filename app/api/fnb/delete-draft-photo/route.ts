import { fnbOperationsStoragePath } from "@/lib/fnb/sign-operations-photo";
import { asRows, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOCKED = new Set(["PENDING_CO_WORKER", "PENDING_MANAGER_SOLO", "VERIFIED_BY_CO_WORKER"]);

function mentions(blob: string, path: string, photoUrl: string): boolean {
  const file = path.split("/").pop() || "";
  const bare = photoUrl.split("?")[0];
  return blob.includes(path) || blob.includes(bare) || (file.length > 8 && blob.includes(file));
}

export async function POST(request: Request) {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  const body = await request.json().catch(() => null) as { photoUrl?: string; branchCode?: string } | null;
  const photoUrl = String(body?.photoUrl || "").trim();
  const branchCode = String(body?.branchCode || "").trim();
  if (!photoUrl || !branchCode) return Response.json({ ok: false, error: "ไม่พบรูปหรือสาขา" }, { status: 400 });
  const access = await requireFnbStoreOperationAccess(branchCode);
  if (!access.ok) return Response.json({ ok: false, error: access.error }, { status: 403 });
  const path = fnbOperationsStoragePath(photoUrl);
  const branch = branchCode.replace(/[^A-Za-z0-9_-]/g, "");
  if (!path || path.includes("..") || path.includes("\\") || !path.startsWith(`ops/${branch}/`)) {
    return Response.json({ ok: false, error: "ไฟล์นี้อยู่นอกโฟลเดอร์ของสาขา" }, { status: 400 });
  }
  const db = schemaAdmin().schema("fnb");
  const [closings, confirms] = await Promise.all([
    db.from("shift_closings").select("verification_status,slip_image_urls,slip_photo_urls,pos_menu_slip_urls,menu_slip_image_urls,lineman_report_urls,grab_report_urls,seven_eleven_slip_url,report_attachments_json").eq("branch_code", branchCode).limit(300),
    db.from("daily_stage_section_confirmations").select("photo_urls,payload_json").eq("branch_code", branchCode).limit(400),
  ]);
  const locked = asRows(closings.data).some((row) => LOCKED.has(text(row.verification_status)) && mentions(JSON.stringify(row), path, photoUrl));
  if (locked) return Response.json({ ok: false, error: "รูปนี้อยู่ในรายการที่ส่งตรวจหรืออนุมัติแล้ว ไม่สามารถลบได้" }, { status: 409 });
  const confirmed = asRows(confirms.data).some((row) => mentions(JSON.stringify(row), path, photoUrl));
  if (confirmed) return Response.json({ ok: true, detachedOnly: true });
  const removed = await schemaAdmin().storage.from("fnb_operations").remove([path]);
  if (removed.error) return Response.json({ ok: false, error: removed.error.message || "ลบรูปไม่สำเร็จ" }, { status: 500 });
  const filename = path.split("/").pop() || "";
  if (/^[A-Za-z0-9._-]+$/.test(filename)) {
    const hashes = await db.from("uploaded_media_hashes").select("sha256_hash,storage_url").eq("branch_code", branchCode).limit(800);
    for (const row of asRows(hashes.data)) {
      if (!text(row.storage_url).includes(filename)) continue;
      await db.from("uploaded_media_hashes").delete().eq("sha256_hash", text(row.sha256_hash));
    }
  }
  return Response.json({ ok: true, detachedOnly: false });
}
