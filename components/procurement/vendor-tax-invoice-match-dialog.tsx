"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { matchVendorTaxInvoiceAction } from "@/lib/actions/vendor-tax-invoice";
import { uploadProcurementBills } from "@/lib/procurement/upload-bill-files";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { roundTaxMoney } from "@/lib/utils/tax-invoice-status";

export type TaxMatchTargetDoc = {
  id: string;
  doc_no: string;
  doc_date?: string | null;
  reference_no?: string | null;
  grand_total: number;
  net_before_vat?: number | null;
  vat_amount?: number | null;
};

export type VendorTaxInvoiceMatchDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documents: TaxMatchTargetDoc[];
  onSuccess?: () => void;
};

type PreviewFile = {
  file: File;
  previewUrl: string;
};

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function isPdf(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

export function VendorTaxInvoiceMatchDialog({
  open,
  onOpenChange,
  documents,
  onSuccess,
}: VendorTaxInvoiceMatchDialogProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [taxNo, setTaxNo] = useState("");
  const [taxDate, setTaxDate] = useState("");
  const [baseInput, setBaseInput] = useState("");
  const [vatInput, setVatInput] = useState("");
  const [adjustAp, setAdjustAp] = useState(false);
  const [files, setFiles] = useState<PreviewFile[]>([]);
  const [dragging, setDragging] = useState(false);

  const deliveryTotal = useMemo(
    () => roundTaxMoney(documents.reduce((sum, doc) => sum + Number(doc.grand_total || 0), 0)),
    [documents],
  );
  const taxBase = roundTaxMoney(Number(baseInput) || 0);
  const taxVat = roundTaxMoney(Number(vatInput) || 0);
  const taxTotal = roundTaxMoney(taxBase + taxVat);
  const variance = roundTaxMoney(taxTotal - deliveryTotal);
  const firstDoc = documents[0];
  const canCopyOriginal = documents.length === 1 && Boolean(firstDoc?.reference_no || firstDoc?.doc_date);

  const documentKey = documents.map((doc) => doc.id).join(",");

  useEffect(() => {
    if (!open) return;
    const storedBase = roundTaxMoney(documents.reduce((sum, doc) => sum + Number(doc.net_before_vat || 0), 0));
    const storedVat = roundTaxMoney(documents.reduce((sum, doc) => sum + Number(doc.vat_amount || 0), 0));
    const hasStored = documents.some((doc) => doc.net_before_vat != null || doc.vat_amount != null);
    const closeEnough = hasStored && Math.abs(roundTaxMoney(storedBase + storedVat) - deliveryTotal) <= 0.05;
    const base = closeEnough ? storedBase : roundTaxMoney(deliveryTotal / 1.07);
    const vat = closeEnough ? storedVat : roundTaxMoney(deliveryTotal - base);
    setTaxNo("");
    setTaxDate("");
    setBaseInput(base.toFixed(2));
    setVatInput(vat.toFixed(2));
    setAdjustAp(false);
    setFiles((current) => {
      current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    // Reset only when the dialog opens or the selected document set changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, documentKey, deliveryTotal]);

  useEffect(() => {
    return () => {
      files.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, [files]);

  useEffect(() => {
    if (!open) return;
    const prevent = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, [open]);

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list).filter((file) => file.type.startsWith("image/") || isPdf(file));
    if (incoming.length === 0) {
      toast.error("แนบได้เฉพาะรูปภาพหรือไฟล์ PDF");
      return;
    }
    setFiles((current) => {
      const room = Math.max(0, 5 - current.length);
      if (incoming.length > room) toast.error("แนบใบกำกับภาษีได้สูงสุด 5 ไฟล์");
      const next = incoming.slice(0, room).map((file) => ({
        file,
        previewUrl: URL.createObjectURL(file),
      }));
      return [...current, ...next];
    });
  }

  function removeFile(index: number) {
    setFiles((current) => {
      const target = current[index];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((_, itemIndex) => itemIndex !== index);
    });
  }

  function copyOriginalBill() {
    if (!firstDoc) return;
    setTaxNo((firstDoc.reference_no || firstDoc.doc_no || "").trim());
    setTaxDate(String(firstDoc.doc_date ?? "").slice(0, 10));
  }

  function submitMatch() {
    startTransition(async () => {
      let uploadedUrls: string[] = [];
      let uploadedAttachments: {
        name: string;
        path: string;
        url: string;
        type: string;
        size: number;
        uploaded_at: string;
      }[] = [];
      if (files.length > 0) {
        const uploaded = await uploadProcurementBills(
          files.map((item) => item.file),
          taxNo || documents[0]?.doc_no || "tax-invoice",
        );
        if (uploaded.error || !uploaded.data) {
          toast.error(uploaded.error ?? "อัปโหลดใบกำกับภาษีไม่สำเร็จ");
          return;
        }
        uploadedUrls = uploaded.data.attachment_urls;
        uploadedAttachments = uploaded.data.attachments;
      }
      const result = await matchVendorTaxInvoiceAction({
        documentIds: documents.map((doc) => doc.id),
        taxInvoiceNo: taxNo,
        taxInvoiceDate: taxDate,
        actualTaxBase: taxBase,
        actualVatAmount: taxVat,
        taxInvoiceFileUrl: uploadedUrls[0] ?? null,
        taxInvoiceAttachments: uploadedAttachments,
        adjustApToTaxInvoice: adjustAp,
      });
      if (!result.success) {
        toast.error(result.error ?? "ประกบใบกำกับภาษีไม่สำเร็จ");
        return;
      }
      toast.success("ประกบใบกำกับภาษีตัวจริงแล้ว");
      onOpenChange(false);
      onSuccess?.();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !isPending && onOpenChange(next)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>ประกบใบกำกับภาษีตัวจริง</DialogTitle>
          <DialogDescription>
            ใบส่งของ {documents.length} ใบ · ยอดรวมใบส่งของ {formatMoney(deliveryTotal)} บาท
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 text-xs">
          {documents.map((doc) => (
            <li key={doc.id} className="flex justify-between gap-3">
              <span>
                {doc.doc_no}
                {doc.reference_no ? ` · Ref ${doc.reference_no}` : ""}
              </span>
              <span className="tabular-nums">{formatMoney(doc.grand_total)}</span>
            </li>
          ))}
        </ul>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="tax-invoice-files">รูปใบกำกับภาษีต้นฉบับ (แนบเพิ่มต่อท้ายรูปบิลเดิม — รองรับรูปภาพ/PDF 1–5 ไฟล์)</Label>
            <div
              className={cn(
                "rounded-xl border border-dashed px-3 py-4 text-center text-sm",
                dragging ? "border-orange-400 bg-orange-50" : "border-slate-300 bg-slate-50",
              )}
              onDragOver={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragging(true);
              }}
              onDragLeave={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragging(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragging(false);
                if (event.dataTransfer.files.length > 0) addFiles(event.dataTransfer.files);
              }}
            >
              <Input
                id="tax-invoice-files"
                type="file"
                multiple
                accept="image/*,.pdf,application/pdf"
                disabled={isPending || files.length >= 5}
                onChange={(event) => {
                  if (event.target.files) addFiles(event.target.files);
                  event.target.value = "";
                }}
              />
              <p className="mt-2 text-xs text-slate-500">คลิกเลือกไฟล์ หรือลากรูป/PDF มาวางที่นี่</p>
            </div>
            {files.length > 0 ? (
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {files.map((item, index) => (
                  <li key={`${item.file.name}-${index}`} className="relative overflow-hidden rounded-lg border border-slate-200 bg-white p-2">
                    {isPdf(item.file) ? (
                      <a href={item.previewUrl} target="_blank" rel="noreferrer" className="flex min-h-24 flex-col items-center justify-center gap-1 text-xs font-semibold text-slate-700">
                        <span className="rounded bg-red-100 px-2 py-1 text-red-800">PDF</span>
                        <span className="line-clamp-2 break-all text-center">{item.file.name}</span>
                      </a>
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.previewUrl} alt={item.file.name} className="h-24 w-full rounded object-cover" />
                    )}
                    <button
                      type="button"
                      className="mt-1 w-full rounded bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700"
                      disabled={isPending}
                      onClick={() => removeFile(index)}
                    >
                      ลบไฟล์นี้
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="tax-invoice-no">เลขที่ใบกำกับภาษีตัวจริง</Label>
                {canCopyOriginal ? (
                  <button type="button" className="text-[11px] font-semibold text-blue-700 underline" disabled={isPending} onClick={copyOriginalBill}>
                    ดึงเลข/วันที่ตามบิลเดิม ({firstDoc?.reference_no || firstDoc?.doc_no})
                  </button>
                ) : null}
              </div>
              <Input
                id="tax-invoice-no"
                value={taxNo}
                disabled={isPending}
                placeholder="เช่น ORVM26080032"
                onChange={(event) => setTaxNo(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tax-invoice-date">วันที่ใบกำกับภาษีตัวจริง</Label>
              <Input
                id="tax-invoice-date"
                type="date"
                value={taxDate}
                disabled={isPending}
                onChange={(event) => setTaxDate(event.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="tax-base">ฐานภาษีก่อน VAT ตามใบกำกับภาษีจริง</Label>
              <Input
                id="tax-base"
                type="number"
                step="0.01"
                value={baseInput}
                disabled={isPending}
                onChange={(event) => setBaseInput(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tax-vat">ภาษีมูลค่าเพิ่ม 7% ตามใบกำกับภาษีจริง</Label>
              <Input
                id="tax-vat"
                type="number"
                step="0.01"
                value={vatInput}
                disabled={isPending}
                onChange={(event) => setVatInput(event.target.value)}
              />
            </div>
          </div>
          <p className="text-sm text-slate-700">
            ยอดรวมตามใบกำกับภาษี <span className="font-semibold tabular-nums">{formatMoney(taxTotal)}</span> บาท
            {" · "}
            ส่วนต่าง (Variance){" "}
            <span className={cn("font-semibold tabular-nums", variance === 0 ? "text-slate-700" : "text-orange-700")}>
              {variance > 0 ? "+" : ""}
              {formatMoney(variance)} บาท
            </span>
          </p>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              className="mt-1"
              checked={adjustAp}
              disabled={isPending}
              onChange={(event) => setAdjustAp(event.target.checked)}
            />
            <span>
              ปรับยอดเจ้าหนี้รอจ่าย (AP) ให้เท่ากับยอดใบกำกับภาษีจริง ({formatMoney(taxTotal)} บาท)
              {documents[0] ? ` — ส่วนต่างจะถูกบวกเข้า ${documents[0].doc_no}` : ""}
            </span>
          </label>
        </div>
        <DialogFooter>
          <Button type="button" disabled={isPending || documents.length === 0} onClick={submitMatch}>
            {isPending ? "กำลังบันทึก..." : "ยืนยันประกบใบกำกับภาษี"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
