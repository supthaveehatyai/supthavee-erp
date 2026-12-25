"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  appendSlipDraftToExistingRecordAction,
  cancelLineSlipDraftAction,
  listLinePaymentSlipDraftsAction,
  markLineSlipDraftCompletedAction,
  mergeLinePaymentSlipDraftsAction,
  searchExistingDocumentsForSlipAppendAction,
} from "@/lib/actions/holding-line-commands";
import type { LinePaymentSlipDraftRow } from "@/types/holding";

type AppendHit = {
  targetKind: "SUPTHAVEE_DOC" | "SUPTHAVEE_BR" | "SUPTHAVEE_PAY" | "SUPTHAVEE_EXPENSE" | "FNB_GR";
  id: string;
  docNo: string;
  kindBadge: string;
  vendorName: string;
  contactId?: string | null;
  paymentStatus?: string | null;
  isAmountExact?: boolean;
  amount: number;
  docDate: string;
};

function money(value: number | null): string {
  return (value ?? 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function driveLabel(status: LinePaymentSlipDraftRow["drive_sync_status"]): string {
  if (status === "SYNCED") return "Drive พร้อม";
  if (status === "FAILED") return "Drive ไม่สำเร็จ";
  return "รอตั้ง Drive";
}

function cleanDraftVendorLabel(matched: string | null, hint: string | null, fallback = "ยังไม่จับคู่"): string {
  const raw = (matched || hint || "").trim();
  if (!raw) return fallback;
  const parts = raw.split("_").map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.every((part) => part === parts[0])) return parts[0];
  if (parts.length === 2 && parts[0] === parts[1]) return parts[0];
  return raw;
}

function draftImages(draft: LinePaymentSlipDraftRow): string[] {
  const preview = draft.preview_urls?.filter(Boolean) ?? [];
  if (preview.length > 0) return preview;
  return draft.slip_image_urls.filter(Boolean);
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
  const images = draftImages(draft);
  const image = images[0];
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950">
      {images.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2">
          {images.map((url) => <img key={url} src={url} alt="สลิปโอน" className="h-16 w-16 rounded-lg object-cover" />)}
          <span className="rounded-full bg-sky-700 px-2 py-1 text-xs font-semibold text-white">รวม {images.length} สลิป</span>
        </div>
      ) : image ? <img src={image} alt="สลิปโอน" className="h-16 w-16 rounded-lg object-cover" /> : null}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">สลิปโอน {draft.draft_no} · {money(draft.slip_amount)} บาท</p>
        <p>{cleanDraftVendorLabel(draft.matched_vendor_name, draft.vendor_hint, "ยังไม่จับคู่คู่ค้า")} · {draft.transfer_date || "—"} {draft.transfer_time || ""}</p>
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
  defaultOpen = false,
}: {
  workspace?: "supthavee" | "fnb";
  brand?: "LUCKY_CUP" | "CHATORN";
  defaultOpen?: boolean;
}) {
  const [rows, setRows] = useState<LinePaymentSlipDraftRow[]>([]);
  const [open, setOpen] = useState(defaultOpen);
  const [zoom, setZoom] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [appendFor, setAppendFor] = useState<string | null>(null);
  const [appendQuery, setAppendQuery] = useState("");
  const [appendRows, setAppendRows] = useState<AppendHit[]>([]);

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

  const totalAmount = rows.reduce((sum, row) => sum + (row.slip_amount ?? 0), 0);
  const oldestDate = rows
    .map((row) => row.transfer_date || (row.created_at || "").slice(0, 10))
    .filter(Boolean)
    .sort()[0] || "—";
  const selectedRows = rows.filter((row) => selectedIds.includes(row.id));
  const selectedTotal = selectedRows.reduce((sum, row) => sum + (row.slip_amount ?? 0), 0);

  function loadAppendTargets(draft: LinePaymentSlipDraftRow, query = "") {
    void searchExistingDocumentsForSlipAppendAction({
      workspace,
      brand,
      query,
      vendorHint: cleanDraftVendorLabel(draft.matched_vendor_name, draft.vendor_hint, ""),
      slipAmount: draft.slip_amount,
      contactIdHint: draft.matched_contact_id,
    }).then((result) => {
      if (result.error) toast.error(result.error);
      setAppendRows(result.data);
    });
  }

  return (
    <section className="rounded-xl border border-sky-200 bg-white">
      <button type="button" className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-slate-900" onClick={() => setOpen((value) => !value)}>
        <span>📥 ร่างเอกสารจากสลิป LINE OA #โอนจ่าย รอแนบบิล · {rows.length} · รวม {money(totalAmount)} บาท · ค้างตั้งแต่ {oldestDate}</span>
        <span className="shrink-0 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white">{open ? "▴ หุบเก็บ" : `▾ กางดูรายการ (${rows.length})`}</span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-sky-100 px-4 py-3">
          {selectedIds.length >= 2 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
              <span>เลือกแล้ว {selectedIds.length} ใบ · รวม {money(selectedTotal)} บาท</span>
              <button
                type="button"
                disabled={pending}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white"
                onClick={() => {
                  startTransition(async () => {
                    const result = await mergeLinePaymentSlipDraftsAction({ draftIds: selectedIds });
                    if (result.error || !result.data) {
                      toast.error(result.error || "รวมสลิปไม่สำเร็จ");
                      return;
                    }
                    const merged = result.data;
                    setRows((current) => current
                      .filter((row) => !selectedIds.includes(row.id) || row.id === merged.id)
                      .map((row) => row.id === merged.id ? merged : row));
                    setSelectedIds([]);
                    toast.success(`รวมสลิปเป็นร่าง ${merged.draft_no} แล้ว`);
                  });
                }}
              >
                🔗 รวมสลิปชุดนี้เป็นร่างเดียว
              </button>
              <button type="button" className="rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-semibold" onClick={() => setSelectedIds([])}>ล้างที่เลือก</button>
            </div>
          ) : null}
          {rows.map((draft) => {
            const images = draftImages(draft);
            const image = images[0];
            const expenseFirst = draft.target_doc_kind === "EXPENSE";
            return (
              <article key={draft.id} className="flex flex-col gap-3 rounded-lg border border-slate-200 p-3 sm:flex-row">
                {rows.length > 1 ? (
                  <label className="flex items-start pt-1">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(draft.id)}
                      onChange={(event) => setSelectedIds((current) => event.target.checked ? [...current, draft.id] : current.filter((id) => id !== draft.id))}
                    />
                  </label>
                ) : null}
                {image ? (
                  <button type="button" onClick={() => setZoom(image)}>
                    <img src={image} alt={draft.draft_no} className="h-24 w-24 rounded-lg object-cover" />
                  </button>
                ) : null}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">{draft.draft_no} · {cleanDraftVendorLabel(draft.matched_vendor_name, draft.vendor_hint)}</p>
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
                      className="rounded-lg border border-sky-300 px-3 py-1.5 text-xs font-semibold text-sky-800"
                      onClick={() => {
                        const next = appendFor === draft.id ? null : draft.id;
                        setAppendFor(next);
                        setAppendQuery("");
                        setAppendRows([]);
                        if (next) loadAppendTargets(draft);
                      }}
                    >
                      📎 แนบเข้าบิลเดิม / ใบวางบิล
                    </button>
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
                  {appendFor === draft.id ? (
                    <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <input
                        className="h-9 w-full rounded-md border px-2 text-sm"
                        placeholder="ค้นหาเลขที่บิล / เลขใบวางบิล (BR) / ชื่อคู่ค้า..."
                        value={appendQuery}
                        onChange={(event) => {
                          const value = event.target.value;
                          setAppendQuery(value);
                          loadAppendTargets(draft, value);
                        }}
                      />
                      {appendRows.map((hit) => {
                        const unpaidBr =
                          hit.targetKind === "SUPTHAVEE_BR" &&
                          hit.paymentStatus !== "PAID" &&
                          hit.paymentStatus !== "COMPLETED";
                        return (
                        <div key={`${hit.targetKind}-${hit.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-white px-2 py-2 text-xs">
                          <span>
                            [{hit.kindBadge}] {hit.docNo} · {hit.vendorName || "—"} · {money(hit.amount)} บาท
                            {hit.isAmountExact ? (
                              <span className="ml-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">✨ ยอดตรงสลิป</span>
                            ) : null}
                            {" · "}
                            {hit.docDate || "—"}
                          </span>
                          {unpaidBr ? (
                            <Link
                              href={"/finance/ap-payment?vendor_id=" + encodeURIComponent(hit.contactId || draft.matched_contact_id || "") + "&billing_note_id=" + encodeURIComponent(hit.id) + "&slip_draft=" + encodeURIComponent(draft.id)}
                              className="rounded-md bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700"
                            >
                              💸 นำสลิปไปตัดจ่ายใบวางบิล
                            </Link>
                          ) : (
                          <button
                            type="button"
                            disabled={pending}
                            className="rounded-md bg-slate-900 px-2 py-1 font-semibold text-white"
                            onClick={() => {
                              startTransition(async () => {
                                const result = await appendSlipDraftToExistingRecordAction({
                                  draftId: draft.id,
                                  targetKind: hit.targetKind,
                                  targetId: hit.id,
                                  docNo: hit.docNo,
                                });
                                if (result.error) {
                                  toast.error(result.error);
                                  return;
                                }
                                setRows((current) => current.filter((item) => item.id !== draft.id));
                                setAppendFor(null);
                                toast.success(`แนบสลิปเข้า ${hit.docNo} แล้ว`);
                              });
                            }}
                          >
                            ➕ แนบสลิปนี้เข้าบิล
                          </button>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  ) : null}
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
