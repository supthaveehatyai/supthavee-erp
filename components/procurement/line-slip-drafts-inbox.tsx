"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { cancelLineSlipDraftAction, listLinePaymentSlipDraftsAction, markLineSlipDraftCompletedAction } from "@/lib/actions/holding-line-commands";
import type { LinePaymentSlipDraftRow } from "@/types/holding";

function money(value: number | null): string {
  return (value ?? 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function driveLabel(status: LinePaymentSlipDraftRow["drive_sync_status"]): string {
  if (status === "SYNCED") return "Drive พร้อม";
  if (status === "FAILED") return "Drive ไม่สำเร็จ";
  return "รอตั้ง Drive";
}

function visibleDraft(draft: LinePaymentSlipDraftRow, workspace: string, brand?: "LUCKY_CUP" | "CHATORN"): boolean {
  if (draft.workspace_key !== workspace || draft.status !== "DRAFT_PENDING_BILL") return false;
  if (workspace !== "fnb" || !brand) return true;
  const code = draft.branch_code || "";
  if (!code) return true;
  return brand === "LUCKY_CUP" ? code.startsWith("LC-") : code.startsWith("CT-");
}

export function ActiveLineSlipDraftBar({
  draft,
  showManualCompleteButton = false,
}: {
  draft: LinePaymentSlipDraftRow;
  showManualCompleteButton?: boolean;
}) {
  const image = draft.preview_urls?.[0] || draft.slip_image_urls[0];
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950">
      {image ? <img src={image} alt="สลิปโอน" className="h-16 w-16 rounded-lg object-cover" /> : null}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">สลิปโอน {draft.draft_no} · {money(draft.slip_amount)} บาท</p>
        <p>{draft.matched_vendor_name || draft.vendor_hint || "ยังไม่จับคู่คู่ค้า"} · {draft.transfer_date || "—"} {draft.transfer_time || ""}</p>
        <p className="text-xs text-sky-800">อ้างอิง {draft.trans_ref || "—"} · {driveLabel(draft.drive_sync_status)}</p>
        {image ? <a className="text-xs font-semibold underline" href={image} download>ดาวน์โหลดรูปสลิป</a> : null}
      </div>
      {showManualCompleteButton ? (
        <button
          type="button"
          disabled={pending}
          className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white"
          onClick={() => {
            startTransition(async () => {
              const result = await markLineSlipDraftCompletedAction({ draftId: draft.id, documentId: "", docNo: draft.draft_no });
              if (result.error) toast.error(result.error);
              else toast.success("ปิดร่างสลิปแล้ว");
            });
          }}
        >
          ✅ บันทึกค่าใช้จ่ายแล้ว · ปิดร่างสลิปนี้
        </button>
      ) : null}
    </div>
  );
}

export function LineSlipDraftsInbox({
  workspace = "supthavee",
  brand,
}: {
  workspace?: "supthavee" | "fnb";
  brand?: "LUCKY_CUP" | "CHATORN";
}) {
  const [rows, setRows] = useState<LinePaymentSlipDraftRow[]>([]);
  const [open, setOpen] = useState(true);
  const [zoom, setZoom] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let alive = true;
    void listLinePaymentSlipDraftsAction(workspace).then((result) => {
      if (!alive) return;
      setRows(result.data.filter((draft) => visibleDraft(draft, workspace, brand)));
    });
    return () => {
      alive = false;
    };
  }, [workspace, brand]);

  if (rows.length === 0) return null;

  return (
    <section className="rounded-xl border border-sky-200 bg-white">
      <button type="button" className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-slate-900" onClick={() => setOpen((value) => !value)}>
        <span>📥 ร่างเอกสารจากสลิป LINE OA (`#โอนจ่าย`) รอแนบบิล · {rows.length}</span>
        <span>{open ? "พับ" : "กาง"}</span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-sky-100 px-4 py-3">
          {rows.map((draft) => {
            const image = draft.preview_urls?.[0] || draft.slip_image_urls[0];
            const expenseFirst = draft.target_doc_kind === "EXPENSE";
            return (
              <article key={draft.id} className="flex flex-col gap-3 rounded-lg border border-slate-200 p-3 sm:flex-row">
                {image ? (
                  <button type="button" onClick={() => setZoom(image)}>
                    <img src={image} alt={draft.draft_no} className="h-24 w-24 rounded-lg object-cover" />
                  </button>
                ) : null}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">{draft.draft_no} · {draft.matched_vendor_name || draft.vendor_hint || "ยังไม่จับคู่"}</p>
                  <p>ยอดโอน {money(draft.slip_amount)} บาท · {draft.transfer_date || "—"} {draft.transfer_time || ""}</p>
                  <p className="text-xs text-slate-500">อ้างอิง {draft.trans_ref || "—"} · {driveLabel(draft.drive_sync_status)} · {draft.target_doc_kind}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {workspace === "fnb" ? (
                      <Link href={`/fnb/procurement?brand=${brand || "LUCKY_CUP"}${draft.branch_code ? `&branch=${draft.branch_code}` : ""}&slip_draft=${draft.id}`} className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white">📥 ดึงสลิปนี้ไปรับของเข้าคลัง</Link>
                    ) : (
                      <>
                        <Link href={`/dashboard/procurement/goods-receipt?slip_draft=${draft.id}`} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${expenseFirst ? "border border-slate-300" : "bg-blue-600 text-white"}`}>🤖 แนบบิลซื้อด้วย OCR</Link>
                        <Link href={`/purchases/manual-receipt?slip_draft=${draft.id}`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">✍️ คีย์รับสินค้า Manual</Link>
                        <Link href={`/expenses/create?tab=ocr&slip_draft=${draft.id}`} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${expenseFirst ? "bg-amber-600 text-white" : "border border-slate-300"}`}>🧾 บันทึกเป็นค่าใช้จ่าย (OPEX)</Link>
                      </>
                    )}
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
