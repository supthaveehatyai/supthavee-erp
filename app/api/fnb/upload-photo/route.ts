import { processFnbPhoto } from "@/app/api/fnb/upload-photo/process-photo";
import { previewUrlForStoredPhoto } from "@/lib/fnb/sign-operations-photo";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function flag(value: FormDataEntryValue | null): boolean {
  return value === "1" || value === "true";
}

export async function POST(request: Request) {
  try {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบก่อนอัปโหลดรูป" }, { status: 401 });
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ ok: false, error: "ไม่พบไฟล์รูป" }, { status: 400 });
  const processed = await processFnbPhoto({
    raw: Buffer.from(await file.arrayBuffer()),
    mimeType: file.type || "image/jpeg",
    branchCode: String(form.get("branchCode") || form.get("branch_code") || ""),
    stage: String(form.get("stage") || ""),
    taskKey: String(form.get("taskKey") || form.get("task_key") || ""),
    staffName: String(form.get("staffName") || form.get("staff_name") || ""),
    fileLastModified: Number(form.get("fileLastModified") || file.lastModified) || 0,
    enforceFreshness: flag(form.get("enforceFreshness")),
    assisted: flag(form.get("assisted")),
  });
  if (!processed.ok) return Response.json({ ok: false, error: processed.error }, { status: processed.status });
  const previewUrl = await previewUrlForStoredPhoto(processed.publicUrl);
  return Response.json({ ok: true, publicUrl: processed.publicUrl, previewUrl, serverTimeISO: processed.serverTimeISO, capturedAtISO: processed.capturedAtISO });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "อัปโหลดรูปไม่สำเร็จ" }, { status: 500 });
  }
}
