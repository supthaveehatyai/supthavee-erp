"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { togglePurchaseTaxInvoiceStatusAction } from "@/lib/actions/vendor-tax-invoice";
import { BillGalleryButton } from "@/components/procurement/bill-gallery-dialog";
import { VendorTaxInvoiceMatchDialog } from "@/components/procurement/vendor-tax-invoice-match-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatThaiDate } from "@/lib/utils/date-formatter";
import { PurchaseTaxTierSwitch } from "@/components/finance/accounting-tax-tier-controls";
import type { DocumentStatus, DocumentType, PurchaseDocumentListItem } from "@/types/document";

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  return formatThaiDate(value, "long");
}

function docTypeLabel(docType: DocumentType): string {
  const labels: Partial<Record<DocumentType, string>> = {
    PO: "ใบสั่งซื้อ",
    AP_TAX: "ใบส่งของ/ใบกำกับ",
    AP_INV: "บิลธรรมดา",
    AP_CASH: "บิลเงินสด/ใบกำกับ",
    TB: "สรุปวางบิลช่าง",
    DEP_OUT: "มัดจำจ่าย",
    PAY: "ใบจ่ายชำระ",
    AP_REFUND: "ใบรับเงินคืน",
    AP_WRITEOFF: "ตัดเป็นค่าใช้จ่าย",
  };
  return labels[docType] ?? docType;
}

const compactBadge = "px-1.5 py-0.5 text-[11px] font-semibold";

function statusBadge(status: DocumentStatus) {
  if (status === "COMPLETED" || status === "ISSUED") {
    return (
      <Badge className={cn(compactBadge, "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-50")}>
        {status === "COMPLETED" ? "COMPLETED" : status}
      </Badge>
    );
  }
  if (status === "DRAFT") {
    return (
      <Badge className={cn(compactBadge, "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-50")}>
        DRAFT
      </Badge>
    );
  }
  if (status === "CANCELLED" || status === "VOID") {
    return (
      <Badge className={cn(compactBadge, "border-red-200 bg-red-50 text-red-700 hover:bg-red-50")}>
        {status}
      </Badge>
    );
  }
  return (
    <Badge variant="slate" className={compactBadge}>
      {status}
    </Badge>
  );
}

function RevertTaxButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      title="เปลี่ยนสถานะเป็น รอใบกำกับภาษีตัวจริง"
      className="inline-flex h-4 shrink-0 items-center rounded px-0.5 text-[10px] leading-none hover:bg-white/80"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
    >
      <RotateCcw className="size-3" />
    </button>
  );
}

function TaxInvoiceBadge({
  doc,
  onRevert,
}: {
  doc: PurchaseDocumentListItem;
  onRevert: (doc: PurchaseDocumentListItem) => void;
}) {
  const badgeClass =
    "mt-0.5 inline-flex max-w-full items-center gap-1 break-all rounded-full px-2 py-0.5 text-[11px] font-semibold leading-snug";
  if (doc.tax_invoice_status === "PENDING_TAX_INVOICE") {
    return (
      <span className={cn(badgeClass, "bg-orange-100 text-orange-800")}>
        🟠 รอใบกำกับภาษีตัวจริง
      </span>
    );
  }
  if (doc.tax_invoice_status === "CONSOLIDATED_CHILD") {
    const displayTaxInvNo = doc.tax_invoice_no || doc.reference_no || doc.doc_no;
    return (
      <span className={cn(badgeClass, "bg-violet-100 text-violet-800")}>
        🔗 รวบในใบกำกับภาษี: {displayTaxInvNo}
        <RevertTaxButton onClick={() => onRevert(doc)} />
      </span>
    );
  }
  const taxableDoc = doc.doc_type === "AP_TAX" || doc.doc_type === "AP_CASH";
  if (taxableDoc) {
    const displayTaxInvNo = doc.tax_invoice_no || doc.reference_no || doc.doc_no;
    return (
      <span className={cn(badgeClass, "bg-emerald-100 text-emerald-800")}>
        🟢 ใบกำกับภาษี: {displayTaxInvNo}
        <RevertTaxButton onClick={() => onRevert(doc)} />
      </span>
    );
  }
  return null;
}

export function PurchaseTaxMatchTable({
  documents,
  hasActiveFilters,
  error,
}: {
  documents: PurchaseDocumentListItem[];
  hasActiveFilters: boolean;
  error: string | null;
}) {
  const router = useRouter();
  const [rows, setRows] = useState(documents);
  const [isReverting, startRevert] = useTransition();
  const [filter, setFilter] = useState<"all" | "pending">("all");
  const [revertDoc, setRevertDoc] = useState<PurchaseDocumentListItem | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setRows(documents);
  }, [documents]);

  const visible = useMemo(
    () =>
      filter === "pending"
        ? rows.filter((doc) => doc.tax_invoice_status === "PENDING_TAX_INVOICE")
        : rows,
    [rows, filter],
  );
  const selected = rows.filter((doc) => selectedIds.includes(doc.id));
  const selectedVendorId = selected[0]?.contact_id ?? null;

  function toggle(doc: PurchaseDocumentListItem) {
    if (doc.tax_invoice_status !== "PENDING_TAX_INVOICE") return;
    setSelectedIds((current) => {
      if (current.includes(doc.id)) return current.filter((id) => id !== doc.id);
      const first = rows.find((item) => item.id === current[0]);
      if (first && first.contact_id !== doc.contact_id) {
        toast.error("เลือกได้เฉพาะใบส่งของผู้จำหน่ายรายเดียวกัน");
        return current;
      }
      return [...current, doc.id];
    });
  }

  function openMatch(ids: string[]) {
    setSelectedIds(ids);
    setOpen(true);
  }

  function confirmRevert() {
    if (!revertDoc) return;
    const target = revertDoc;
    startRevert(async () => {
      const result = await togglePurchaseTaxInvoiceStatusAction(
        target.id,
        "PENDING_TAX_INVOICE",
      );
      if (!result.success) {
        toast.error(result.error ?? "เปลี่ยนสถานะใบกำกับภาษีไม่สำเร็จ");
        return;
      }
      toast.success(`เปลี่ยน ${target.doc_no} เป็นรอใบกำกับภาษีตัวจริงแล้ว`);
      setRevertDoc(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <AlertDialog open={revertDoc != null} onOpenChange={(open) => { if (!open && !isReverting) setRevertDoc(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>เปลี่ยนสถานะใบกำกับภาษี</AlertDialogTitle>
            <AlertDialogDescription>
              {`เปลี่ยนสถานะเอกสาร ${revertDoc?.doc_no ?? ""} เป็น 'รอใบกำกับภาษีตัวจริง' ใช่หรือไม่? (ไม่กระทบสต็อกและยอดหนี้)`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isReverting}>ยกเลิก</AlertDialogCancel>
            <AlertDialogAction disabled={isReverting} onClick={confirmRevert}>
              {isReverting ? "กำลังบันทึก..." : "ยืนยัน"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div className="flex flex-wrap items-center gap-2 px-4 sm:px-0">
        <button
          type="button"
          onClick={() => setFilter("all")}
          className={cn(
            "rounded-full border px-3 py-1 text-xs font-semibold",
            filter === "all" ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600",
          )}
        >
          ทั้งหมด
        </button>
        <button
          type="button"
          onClick={() => setFilter("pending")}
          className={cn(
            "rounded-full border px-3 py-1 text-xs font-semibold",
            filter === "pending"
              ? "border-orange-400 bg-orange-50 text-orange-900"
              : "border-slate-200 bg-white text-slate-600",
          )}
        >
          🟠 รอใบกำกับภาษีตัวจริง
        </button>
        <Button
          type="button"
          size="sm"
          disabled={selected.length === 0}
          onClick={() => openMatch(selectedIds)}
          className="ml-auto"
        >
          📎 ประกบใบกำกับภาษีตัวจริง ({selected.length} ใบ)
        </Button>
      </div>

      <Table
        wrapperClassName="overflow-x-visible overflow-y-visible"
        className="w-full table-fixed border-collapse"
      >
        <colgroup>
          <col className="w-[4%]" />
          <col className="w-[11%]" />
          <col className="w-[25%]" />
          <col className="w-[14%]" />
          <col className="w-[19%]" />
          <col className="w-[10%]" />
          <col className="w-[6%]" />
          <col className="w-[11%]" />
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[4%] px-1 text-center normal-case" />
            <TableHead className="w-[11%] px-2 text-left normal-case">วันที่</TableHead>
            <TableHead className="w-[25%] px-2 text-left normal-case">เลขที่เอกสาร / ใบกำกับภาษี</TableHead>
            <TableHead className="w-[14%] px-2 text-left normal-case">ประเภท</TableHead>
            <TableHead className="w-[19%] px-2 text-left normal-case">ชื่อซัพพลายเออร์</TableHead>
            <TableHead className="w-[10%] px-2 text-right normal-case">ยอดสุทธิ</TableHead>
            <TableHead className="w-[6%] px-1 text-center normal-case">สถานะ</TableHead>
            <TableHead className="w-[11%] px-2 text-right normal-case">การดำเนินการ</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="h-24 px-2 text-center text-slate-500">
                {error
                  ? "ไม่สามารถโหลดข้อมูลได้"
                  : filter === "pending"
                    ? "ไม่มีเอกสารที่รอใบกำกับภาษีตัวจริง"
                    : hasActiveFilters
                      ? "ไม่พบเอกสารที่ตรงกับเงื่อนไขการค้นหา"
                      : "ยังไม่มีเอกสารซื้อ — ใช้ «รับสินค้าอัจฉริยะ (OCR)» เพื่อรับของเข้า"}
              </TableCell>
            </TableRow>
          ) : (
            visible.map((doc) => {
              const pending = doc.tax_invoice_status === "PENDING_TAX_INVOICE";
              const checked = selectedIds.includes(doc.id);
              const otherVendor = Boolean(selectedVendorId && selectedVendorId !== doc.contact_id);
              const billCount = doc.bill_attachment_urls?.length ?? 0;
              return (
                <TableRow key={doc.id} className="even:bg-slate-50/70 hover:bg-blue-50/40">
                  <TableCell className="w-[4%] px-1 py-2 text-center">
                    {pending ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={otherVendor && !checked}
                        onChange={() => toggle(doc)}
                        aria-label={`เลือก ${doc.doc_no}`}
                      />
                    ) : null}
                  </TableCell>
                  <TableCell className="w-[11%] px-2 py-2 text-left">
                    <span className="whitespace-nowrap text-xs font-medium text-slate-700">
                      {formatDate(doc.doc_date || doc.created_at)}
                    </span>
                  </TableCell>
                  <TableCell className="w-[25%] px-2 py-2 text-left">
                    <div className="break-words leading-snug">
                      <span className="text-sm font-bold text-slate-900">{doc.doc_no}</span>
                      {doc.reference_no ? (
                        <span className="ml-1.5 text-xs text-slate-500">Ref: {doc.reference_no}</span>
                      ) : null}
                    </div>
                    {(doc.doc_type === "AP_TAX" || doc.doc_type === "AP_INV" || doc.doc_type === "AP_CASH") ? (
                      <PurchaseTaxTierSwitch
                        documentId={doc.id}
                        current={doc.accounting_tax_tier}
                        onUpdated={(next) => {
                          setRows((current) =>
                            current.map((row) =>
                              row.id === doc.id
                                ? {
                                    ...row,
                                    accounting_tax_tier: next.tier,
                                    grand_total: next.grandTotal ?? row.grand_total,
                                    net_before_vat: next.netBeforeVat ?? row.net_before_vat,
                                    vat_amount: next.vatAmount ?? row.vat_amount,
                                  }
                                : row,
                            ),
                          );
                          router.refresh();
                        }}
                      />
                    ) : null}
                    <TaxInvoiceBadge doc={doc} onRevert={setRevertDoc} />
                  </TableCell>
                  <TableCell className="w-[14%] px-2 py-2 text-left">
                    <div className="text-xs font-medium leading-snug text-slate-700">
                      {docTypeLabel(doc.doc_type)}
                    </div>
                    <div className="font-mono text-[11px] text-slate-400">{doc.doc_type}</div>
                  </TableCell>
                  <TableCell className="w-[19%] px-2 py-2 text-left">
                    <span className="break-words text-xs font-medium leading-snug text-slate-800 whitespace-normal">
                      {doc.vendor_name ?? "—"}
                    </span>
                  </TableCell>
                  <TableCell className="w-[10%] px-2 py-2 text-right">
                    <span className="text-sm font-bold tabular-nums text-slate-900">
                      {formatMoney(doc.grand_total)}
                    </span>
                  </TableCell>
                  <TableCell className="w-[6%] px-1 py-2 text-center">
                    {statusBadge(doc.status)}
                  </TableCell>
                  <TableCell className="w-[11%] px-2 py-2 text-right">
                    <div className="flex flex-col items-end gap-1">
                      {pending ? (
                        <button
                          type="button"
                          onClick={() => openMatch([doc.id])}
                          className="inline-flex h-7 items-center rounded-lg border border-orange-200 bg-orange-50 px-2 text-xs font-semibold text-orange-800"
                        >
                          📎 ประกบ
                        </button>
                      ) : null}
                      <BillGalleryButton
                        urls={doc.bill_attachment_urls ?? []}
                        label={`🖼️ รูป (${billCount.toLocaleString("th-TH")})`}
                        className="h-7 rounded-lg px-2"
                      />
                      <Link
                        href={`/purchases/${encodeURIComponent(doc.doc_no)}`}
                        className="inline-flex h-7 items-center justify-center rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                      >
                        ดูบิล
                      </Link>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>

      <VendorTaxInvoiceMatchDialog
        open={open}
        onOpenChange={setOpen}
        documents={selected}
        onSuccess={() => setSelectedIds([])}
      />
    </div>
  );
}
