"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { cancelLineSlipDraftAction, listLinePaymentSlipDraftsAction } from "@/lib/actions/holding-line-commands";
import type { LinePaymentSlipDraftRow } from "@/types/holding";

function money(value: number | null): string {
  return (value ?? 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function driveLabel(status: LinePaymentSlipDraftRow["drive_status"]): string {
  if (status === "SYNCED") return "Drive พร้อม";
  if (status === "FAILED") return "Drive ไม่สำเร็จ";
  return "รอตั้ง Drive";
}

export function ActiveLineSlipDraftBar({ draft }: { draft: LinePaymentSlipDraftRow }) {
  const image = draft.preview_urls?.[0] || draft.slip_image_urls[0];
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950">
      {image ? <img src={image} alt="สลิปโอน" className="h-16 w-16 rounded-lg object-cover" /> : null}
      <div>
        <p className="font-semibold">สลิปโอน {draft.draft_no} · {money(draft.amount)} บาท</p>
        <p>{draft.matched_contact_name || draft.vendor_hint || "ยังไม่จับคู่คู่ค้า"} · {draft.transfer_date || "—"} {draft.transfer_time || ""}</p>
        <p className="text-xs text-sky-800">อ้างอิง {draft.trans_ref || "—"} · {driveLabel(draft.drive_status)}</p>
      </div>
    </div>
  );
}

export function LineSlipDraftsInbox({ workspace = "supthavee" }: { workspace?: string }) {
  const [rows, setRows] = useState<LinePaymentSlipDraftRow[]>([]);
  const [open, setOpen] = useState(true);
  const [zoom, setZoom] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let alive = true;
    void listLinePaymentSlipDraftsAction(workspace).then((result) => {
      if (!alive) return;
      setRows(result.data);
    });
    return () => {
      alive = false;
    };
  }, [workspace]);

  if (rows.length === 0) return null;

  return (
    <section className="rounded-xl border border-sky-200 bg-white">
      <button type="button" className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-slate-900" onClick={() => setOpen((value) => !value)}>
        <span>📥 ร่างเอกสารซื้อจากสลิป LINE OA (`#โอนจ่าย`) รอแนบบิลสินค้า · {rows.length}</span>
        <span>{open ? "พับ" : "กาง"}</span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-sky-100 px-4 py-3">
          {rows.map((draft) => {
            const image = draft.preview_urls?.[0] || draft.slip_image_urls[0];
            return (
              <article key={draft.id} className="flex flex-col gap-3 rounded-lg border border-slate-200 p-3 sm:flex-row">
                {image ? (
                  <button type="button" onClick={() => setZoom(image)}>
                    <img src={image} alt={draft.draft_no} className="h-24 w-24 rounded-lg object-cover" />
                  </button>
                ) : null}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">{draft.draft_no} · {draft.matched_contact_name || draft.vendor_hint || "ยังไม่จับคู่"}</p>
                  <p>ยอดโอน {money(draft.amount)} บาท · {draft.transfer_date || "—"} {draft.transfer_time || ""}</p>
                  <p className="text-xs text-slate-500">อ้างอิง {draft.trans_ref || "—"} · {driveLabel(draft.drive_status)}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Link href={`/dashboard/procurement/goods-receipt?slip_draft=${draft.id}`} className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white">🤖 แนบบิลด้วย OCR</Link>
                    <Link href={`/purchases/manual-receipt?slip_draft=${draft.id}`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">✍️ คีย์รับสินค้า Manual</Link>
                    <button
                      type="button"
                      disabled={pending}
                      className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700"
                      onClick={() => {
                        startTransition(async () => {
                          const result = await cancelLineSlipDraftAction(draft.id);
                          if (result.error) toast.error(result.error);
                          else setRows((current) => current.filter((item) => item.id !== draft.id));
                        });
                      }}
                    >
                      ✖ ยกเลิกร่าง
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
      {zoom ? (
        <button type="button" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={() => setZoom(null)}>
          <img src={zoom} alt="สลิปโอน" className="max-h-full max-w-full rounded-lg" />
        </button>
      ) : null}
    </section>
  );
}
