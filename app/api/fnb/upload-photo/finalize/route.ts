import { processFnbPhoto } from "@/app/api/fnb/upload-photo/process-photo";
import { previewUrlForStoredPhoto } from "@/lib/fnb/sign-operations-photo";
import { createClient as createAdminClient } from "@/lib/supabase/server-admin";
import { createSupabaseSSRClient } from "@/lib/supabase/ssr-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEMP_PATH = /^tmp\/[A-Za-z0-9_-]+\/[0-9]+-[a-f0-9-]+\.bin$/;

export async function POST(request: Request) {
  const supabase = await createSupabaseSSRClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบก่อนอัปโหลดรูป" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as {
    tempPath?: string;
    branchCode?: string;
    stage?: string;
    taskKey?: string;
    staffName?: string;
    fileLastModified?: number;
    enforceFreshness?: boolean;
    assisted?: boolean;
  };
  const tempPath = String(body.tempPath || "");
  if (!TEMP_PATH.test(tempPath)) return Response.json({ ok: false, error: "ไฟล์ชั่วคราวไม่ถูกต้อง" }, { status: 400 });
  const admin = createAdminClient();
  try {
    const downloaded = await admin.storage.from("fnb_operations").download(tempPath);
    if (downloaded.error || !downloaded.data) return Response.json({ ok: false, error: downloaded.error?.message || "อ่านไฟล์ชั่วคราวไม่สำเร็จ" }, { status: 400 });
    const raw = Buffer.from(await downloaded.data.arrayBuffer());
    const processed = await processFnbPhoto({
      raw,
      mimeType: downloaded.data.type || "image/jpeg",
      branchCode: String(body.branchCode || ""),
      stage: String(body.stage || ""),
      taskKey: String(body.taskKey || ""),
      staffName: String(body.staffName || ""),
      fileLastModified: Number(body.fileLastModified) || 0,
      enforceFreshness: body.enforceFreshness === true,
      assisted: body.assisted === true,
    });
    if (!processed.ok) return Response.json({ ok: false, error: processed.error }, { status: processed.status });
    const previewUrl = await previewUrlForStoredPhoto(processed.publicUrl);
    return Response.json({ ok: true, publicUrl: processed.publicUrl, previewUrl, serverTimeISO: processed.serverTimeISO, capturedAtISO: processed.capturedAtISO });
  } finally {
    await admin.storage.from("fnb_operations").remove([tempPath]).catch(() => undefined);
  }
}
