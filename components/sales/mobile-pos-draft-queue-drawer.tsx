"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  approveAndIssueMobilePosDraftAction,
  discardMobilePosDraftAction,
  listPendingMobilePosDraftsAction,
} from "@/lib/actions/mobile-retail-pos-actions";
import type { MobilePosDraftQueueItem, MobilePosPendingQueue } from "@/types/mobile-retail-pos";

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatClock(iso: string, fallbackHhmm?: string | null): string {
  if (fallbackHhmm) return fallbackHhmm;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function MobilePosDraftQueueDrawer({
  open,
  onOpenChange,
  onQueueChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onQueueChanged?: (queue: MobilePosPendingQueue) => void;
}) {
  const [queue, setQueue] = useState<MobilePosPendingQueue | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, { discountText: string; paymentChannel: "CASH" | "COMPANY_BANK" }>>({});
  const [slipPreview, setSlipPreview] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    const result = await listPendingMobilePosDraftsAction();
    setLoading(false);
    if (result.error || !result.data) {
      toast.error(result.error ?? "โหลดคิวร่างบิลไม่สำเร็จ");
      return;
    }
    setQueue(result.data);
    onQueueChanged?.(result.data);
    const nextEdits: Record<string, { discountText: string; paymentChannel: "CASH" | "COMPANY_BANK" }> = {};
    for (const draft of result.data.drafts) {
      nextEdits[draft.id] = {
        discountText: draft.discountText ?? "",
        paymentChannel: draft.paymentChannel,
      };
    }
    setEdits(nextEdits);
  }

  useEffect(() => {
    if (open) void reload();
    // reload whenever the drawer opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function approve(draft: MobilePosDraftQueueItem) {
    const edit = edits[draft.id];
    setBusyId(draft.id);
    const result = await approveAndIssueMobilePosDraftAction({
      documentId: draft.id,
      docDate: draft.docDate,
      discountText: edit?.discountText ?? draft.discountText,
      paymentChannel: edit?.paymentChannel ?? draft.paymentChannel,
      referenceNo: draft.referenceNo,
      notes: draft.notes,
    });
    setBusyId(null);
    if (result.error || !result.data) {
      toast.error(result.error ?? "ออกเลข ABB ไม่สำเร็จ");
      return;
    }
    toast.success(`ออกเลข ${result.data.documentNo} แล้ว`);
    await reload();
  }

  async function discard(draft: MobilePosDraftQueueItem) {
    const reason = window.prompt("เหตุผลที่ยกเลิกร่างนี้", "พนักงานกดส่งผิดพลาด");
    if (reason == null) return;
    setBusyId(draft.id);
    const result = await discardMobilePosDraftAction(draft.id, reason);
    setBusyId(null);
    if (!result.success) {
      toast.error(result.error ?? "ยกเลิกร่างไม่สำเร็จ");
      return;
    }
    toast.success("ยกเลิกร่างบิลแล้ว");
    await reload();
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
      <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div>
            <p className="text-lg font-black text-slate-900">ร่างบิลมือถือรอออกเลข ABB</p>
            <p className="text-xs text-slate-500">เรียงจากรายการเก่าไปใหม่ เพื่อให้ออกเลขตามลำดับวันและเวลา</p>
          </div>
          <button type="button" className="rounded-lg border px-3 py-2 text-sm font-semibold" onClick={() => onOpenChange(false)}>
            ปิด
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {queue?.hasPreviousDay ? (
            <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950">
              ⚠️ มีร่างบิลค้างจากวันก่อนหน้า — แนะนำให้กดอนุมัติออกเลข ABB ของวันก่อนหน้าให้ครบก่อนออกบิลของวันนี้ เพื่อให้ลำดับเลขที่และวันที่เรียงถูกต้องตามมาตรฐานภาษี
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <p className="text-sm font-bold text-emerald-900">
                💵 ยอดเงินสดหน้าร้านรอนับส่ง: ฿{formatMoney(queue?.cashTotal ?? 0)} ({queue?.cashCount ?? 0} บิล)
              </p>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-3">
              <p className="text-sm font-bold text-blue-900">
                📱 ยอดสแกน QR เข้าบัญชีกรุงไทย: ฿{formatMoney(queue?.qrTotal ?? 0)} ({queue?.qrCount ?? 0} บิล)
              </p>
            </div>
          </div>
          {loading ? <p className="text-sm text-slate-500">กำลังโหลดคิว...</p> : null}
          {(queue?.drafts ?? []).map((draft) => {
            const edit = edits[draft.id] ?? {
              discountText: draft.discountText ?? "",
              paymentChannel: draft.paymentChannel,
            };
            return (
              <div key={draft.id} className="rounded-2xl border border-slate-200 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold text-slate-900">
                      {draft.docDate} · {formatClock(draft.createdAt, draft.meta?.transfer_time_hhmm)} น.
                    </p>
                    <p className="text-sm text-slate-600">พนักงานขาย: {draft.staffName}</p>
                    <p className="text-xs text-slate-500">{draft.draftNo}</p>
                  </div>
                  <p className="text-lg font-black text-blue-800">฿{formatMoney(draft.grandTotal)}</p>
                </div>
                <p className="mt-2 text-sm text-slate-700">{draft.itemsSummary}</p>
                <p className="mt-1 text-xs text-slate-500">
                  ราคาป้ายรวม ฿{formatMoney(draft.subtotal)} · {draft.totalPieceQty} ตัว
                </p>
                <label className="mt-2 block text-xs font-semibold text-slate-600">ส่วนลดท้ายบิล</label>
                <input
                  value={edit.discountText}
                  onChange={(event) =>
                    setEdits((current) => ({
                      ...current,
                      [draft.id]: { ...edit, discountText: event.target.value },
                    }))
                  }
                  className="mt-1 h-10 w-full rounded-lg border px-3 text-sm"
                  placeholder="เช่น 20 หรือ 10%"
                />
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    className={`h-10 rounded-lg text-sm font-bold ${edit.paymentChannel === "CASH" ? "bg-emerald-600 text-white" : "bg-slate-100"}`}
                    onClick={() =>
                      setEdits((current) => ({
                        ...current,
                        [draft.id]: { ...edit, paymentChannel: "CASH" },
                      }))
                    }
                  >
                    เงินสด
                  </button>
                  <button
                    type="button"
                    className={`h-10 rounded-lg text-sm font-bold ${edit.paymentChannel === "COMPANY_BANK" ? "bg-blue-700 text-white" : "bg-slate-100"}`}
                    onClick={() =>
                      setEdits((current) => ({
                        ...current,
                        [draft.id]: { ...edit, paymentChannel: "COMPANY_BANK" },
                      }))
                    }
                  >
                    โอน QR
                  </button>
                </div>
                {draft.meta?.no_slip_confirmed ? (
                  <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">
                    ลูกค้าสแกนจ่ายแล้ว แต่ไม่ทันถ่ายรูปสลิป
                  </p>
                ) : null}
                {draft.slipUrl ? (
                  <button type="button" className="mt-2" onClick={() => setSlipPreview(draft.slipUrl)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={draft.slipUrl} alt="สลิปโอนเงิน" className="h-28 rounded-lg border object-contain" />
                  </button>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    href={`/sales/edit/${draft.id}`}
                    className="inline-flex h-10 items-center rounded-lg border px-3 text-sm font-semibold"
                  >
                    ✏️ เปิดแก้ไขเต็มรูปแบบ
                  </Link>
                  <button
                    type="button"
                    disabled={busyId === draft.id}
                    className="h-10 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-700"
                    onClick={() => void discard(draft)}
                  >
                    🗑️ ยกเลิกร่างนี้
                  </button>
                  <button
                    type="button"
                    disabled={busyId === draft.id}
                    className="h-10 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white"
                    onClick={() => void approve(draft)}
                  >
                    ✅ อนุมัติ & ออกเลข ABB
                  </button>
                </div>
              </div>
            );
          })}
          {!loading && (queue?.drafts.length ?? 0) === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-center text-sm text-slate-500">ไม่มีร่างบิลมือถือค้างตรวจ</p>
          ) : null}
        </div>
      </div>
      {slipPreview ? (
        <button
          type="button"
          className="fixed inset-0 z-[60] grid place-items-center bg-black/80 p-4"
          onClick={() => setSlipPreview(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={slipPreview} alt="สลิปขยาย" className="max-h-[90vh] max-w-full object-contain" />
        </button>
      ) : null}
    </div>
  );
}
