"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { broadcastWfmCampaignLineAction, getWfmLineQuotaAction, sendWfmCampaignTestLineAction, upsertWfmCampaignAction } from "@/app/actions/fnb/schedule-actions";
import type { WfmLineQuota, WfmMarketingCampaign, WfmScheduleWorkspace } from "@/types/fnb-wfm";

const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

async function toJpeg(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const maxEdge = 1080;
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  try {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    if (!context) throw new Error("เตรียมภาพไม่สำเร็จ");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.78));
    if (!blob) throw new Error("บีบอัดรูปไม่สำเร็จ");
    return blob;
  } finally {
    bitmap.close();
    context?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function CampaignBoard({ payload }: { payload: WfmScheduleWorkspace }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [quota, setQuota] = useState<WfmLineQuota | null>(null);
  const [poster, setPoster] = useState<{ url: string; path: string } | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  useEffect(() => {
    const block = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    void getWfmLineQuotaAction(payload.brand).then((loaded) => setQuota(loaded.data));
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, [payload.brand]);

  async function readPoster(file: File) {
    const blob = await toJpeg(file);
    const body = new FormData();
    body.set("file", new File([blob], "poster.jpg", { type: "image/jpeg" }));
    body.set("brand", payload.brand);
    const response = await fetch("/api/fnb/upload-campaign-poster", { method: "POST", body });
    const json = await response.json() as { ok?: boolean; error?: string; publicUrl?: string; storagePath?: string };
    if (!json.ok || !json.publicUrl || !json.storagePath) throw new Error(json.error || "อัปโหลดโปสเตอร์ไม่สำเร็จ");
    setPoster({ url: json.publicUrl, path: json.storagePath });
  }

  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-white px-3 py-2 text-sm ring-1 ring-slate-200">
        โควตา LINE OA {payload.brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP"}: {quota?.error ? quota.error : quota?.limited ? `คงเหลือ ${quota.remaining ?? 0} จาก ${quota.quota} (ใช้แล้ว ${quota.used})` : "ข้อความไม่จำกัดจำนวน หรือยังอ่านโควตาไม่ได้"}
      </p>
      <form className="grid gap-3 rounded-2xl border bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
        event.preventDefault();
        const body = new FormData(event.currentTarget);
        start(async () => {
          const saved = await upsertWfmCampaignAction({
            brand: payload.brand,
            branchCodes: body.getAll("branch_codes").map(String),
            campaignTitle: String(body.get("campaign_title") || ""),
            campaignType: String(body.get("campaign_type") || "PROMO"),
            startDate: String(body.get("start_date") || ""),
            endDate: String(body.get("end_date") || ""),
            bannerColor: String(body.get("banner_color") || "#F59E0B"),
            staffPrepNote: String(body.get("staff_prep_note") || ""),
            alertDaysBefore: Number(body.get("alert_days_before") || 3),
            requiresExtraStaff: body.get("requires_extra_staff") === "true",
            posterImageUrl: poster?.url ?? null,
            posterStoragePath: poster?.path ?? null,
            customerLineMessage: String(body.get("customer_line_message") || ""),
            isActive: true,
          });
          if (!saved.ok) toast.error(saved.error);
          else {
            toast.success("บันทึกแคมเปญแล้ว");
            setPoster(null);
            router.refresh();
          }
        });
      }}>
        <label className="text-sm">ชื่อแคมเปญ<input name="campaign_title" required className={field} /></label>
        <label className="text-sm">ประเภท
          <select name="campaign_type" className={field} defaultValue="PROMO"><option value="PROMO">โปรโมชั่น</option><option value="EVENT">กิจกรรม</option></select>
        </label>
        <label className="text-sm">วันเริ่ม<input type="date" name="start_date" required className={field} /></label>
        <label className="text-sm">วันสิ้นสุด<input type="date" name="end_date" required className={field} /></label>
        <label className="text-sm">สีแถบ<input type="color" name="banner_color" defaultValue="#F59E0B" className={field} /></label>
        <label className="text-sm">เตือนพนักงานล่วงหน้า (วัน)<input type="number" min={0} name="alert_days_before" defaultValue={payload.policy?.promo_alert_days_before ?? 3} className={field} /></label>
        <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" name="requires_extra_staff" value="true" />วันในช่วงนี้ต้องเสริมคน (กางกะสาย / คนที่ 3)</label>
        <div className="text-sm md:col-span-2">สาขาที่ร่วม
          <div className="mt-1 flex flex-wrap gap-3">{payload.branches.map((item) => <label key={item.code}><input type="checkbox" name="branch_codes" value={item.code} defaultChecked /> {item.code}</label>)}</div>
        </div>
        <label className="block rounded-xl border border-dashed p-3 text-sm md:col-span-2" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }} onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const file = event.dataTransfer.files?.[0];
          if (file) void readPoster(file).then(() => toast.success("อัปโหลดโปสเตอร์แล้ว")).catch((error: unknown) => toast.error(error instanceof Error ? error.message : "อัปโหลดไม่สำเร็จ"));
        }}>
          โปสเตอร์ (ลากวางได้ ระบบบีบเป็น WebP)
          <input className="mt-2 block text-xs" type="file" accept="image/*" onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void readPoster(file).then(() => toast.success("อัปโหลดโปสเตอร์แล้ว")).catch((error: unknown) => toast.error(error instanceof Error ? error.message : "อัปโหลดไม่สำเร็จ"));
          }} />
          {poster ? <img src={poster.url} alt="โปสเตอร์แคมเปญ" className="mt-2 h-24 rounded object-cover" /> : null}
        </label>
        <label className="text-sm">โน้ตเตรียมร้าน<textarea name="staff_prep_note" className={field} rows={2} /></label>
        <label className="text-sm">ข้อความหาลูกค้าบน LINE<textarea name="customer_line_message" className={field} rows={2} /></label>
        <button disabled={busy || !payload.canManage} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" type="submit">บันทึกแคมเปญ</button>
      </form>
      <div className="grid gap-3">
        {payload.campaigns.map((item) => <CampaignCard key={item.id} item={item} payload={payload} confirmId={confirmId} setConfirmId={setConfirmId} busy={busy} start={start} />)}
      </div>
    </div>
  );
}

function CampaignCard({ item, payload, confirmId, setConfirmId, busy, start }: {
  item: WfmMarketingCampaign;
  payload: WfmScheduleWorkspace;
  confirmId: string | null;
  setConfirmId: (id: string | null) => void;
  busy: boolean;
  start: (task: () => void) => void;
}) {
  const router = useRouter();
  return (
    <article className="rounded-2xl border bg-white p-4" style={{ borderTop: `6px solid ${item.banner_color}` }}>
      <p className="font-semibold">{item.campaign_title}</p>
      <p className="text-xs text-slate-500">{item.start_date} – {item.end_date} · เตือนล่วงหน้า {item.alert_days_before} วัน · {item.line_broadcast_status || "ยังไม่ส่ง"}</p>
      <p className="mt-1 text-sm">{item.staff_prep_note}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="rounded-full bg-white px-3 py-1 text-sm ring-1 ring-slate-300" onClick={() => start(() => {
          void sendWfmCampaignTestLineAction({ brand: payload.brand, campaignId: item.id }).then((saved) => {
            if (!saved.ok) toast.error(saved.error);
            else toast.success("ส่งการ์ดทดสอบเข้ากลุ่ม LINE แล้ว");
          });
        })}>🧪 ส่งทดสอบ</button>
        {confirmId !== item.id ? <button type="button" className="rounded-full bg-slate-900 px-3 py-1 text-sm text-white" onClick={() => setConfirmId(item.id)}>📣 Broadcast หาลูกค้า</button> : (
          <div className="rounded-xl bg-amber-50 p-3 text-sm">
            <p>ยืนยันขั้นที่ 2: ส่ง Flex 1 ข้อความถึงลูกค้าทุกคนของ {payload.brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"}?</p>
            <div className="mt-2 flex gap-2">
              <button type="button" disabled={busy} className="rounded bg-red-700 px-3 py-1 text-white" onClick={() => start(() => {
                void broadcastWfmCampaignLineAction({ brand: payload.brand, campaignId: item.id }).then((saved) => {
                  if (!saved.ok) toast.error(saved.error);
                  else {
                    toast.success("บรอดแคสต์แล้ว");
                    setConfirmId(null);
                    router.refresh();
                  }
                });
              })}>ยืนยันส่งจริง</button>
              <button type="button" className="rounded border px-3 py-1" onClick={() => setConfirmId(null)}>ยกเลิก</button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
