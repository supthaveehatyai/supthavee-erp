"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { togglePurchaseTaxInvoiceStatusAction } from "@/lib/actions/vendor-tax-invoice";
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
import { Button } from "@/components/ui/button";

type TaxStatus = "TAX_READY" | "PENDING_TAX_INVOICE" | "CONSOLIDATED_CHILD" | null;

export function PurchaseTaxInvoiceControls({
  documentId,
  docNo,
  docType,
  docDate,
  referenceNo,
  grandTotal,
  taxInvoiceStatus,
  taxInvoiceNo,
  netBeforeVat,
  vatAmount,
}: {
  documentId: string;
  docNo: string;
  docType: string;
  docDate: string;
  referenceNo: string | null;
  grandTotal: number;
  taxInvoiceStatus: TaxStatus;
  taxInvoiceNo?: string | null;
  netBeforeVat?: number | null;
  vatAmount?: number | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmPending, setConfirmPending] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const taxable = docType === "AP_TAX" || docType === "AP_CASH";
  const status =
    taxInvoiceStatus ?? (taxable ? "TAX_READY" : null);
  const displayTaxNo = (taxInvoiceNo || referenceNo || "").trim();

  if (!status) return null;

  function switchStatus(target: "PENDING_TAX_INVOICE" | "TAX_READY") {
    startTransition(async () => {
      const result = await togglePurchaseTaxInvoiceStatusAction(documentId, target);
      if (!result.success) {
        toast.error(result.error ?? "เปลี่ยนสถานะใบกำกับภาษีไม่สำเร็จ");
        return;
      }
      toast.success(
        target === "PENDING_TAX_INVOICE"
          ? "เปลี่ยนเป็นรอใบกำกับภาษีตัวจริงแล้ว"
          : "ใช้เลขบิลนี้เป็นใบกำกับภาษีแล้ว",
      );
      setConfirmPending(false);
      router.refresh();
    });
  }

  return (
    <>
      {status === "TAX_READY" || status === "CONSOLIDATED_CHILD" ? (
        <>
          {displayTaxNo ? (
            <span
              className={
                status === "CONSOLIDATED_CHILD"
                  ? "inline-flex h-10 items-center rounded-xl bg-violet-100 px-3 text-sm font-semibold text-violet-900"
                  : "inline-flex h-10 items-center rounded-xl bg-emerald-100 px-3 text-sm font-semibold text-emerald-900"
              }
            >
              {status === "CONSOLIDATED_CHILD" ? `🔗 รวบในใบกำกับภาษี: ${displayTaxNo}` : `🟢 ใบกำกับภาษี: ${displayTaxNo}`}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="h-10 border-orange-300 bg-orange-50 text-orange-900 hover:bg-orange-100"
            disabled={isPending}
            onClick={() => setConfirmPending(true)}
          >
            🟠 เปลี่ยนเป็น: รอใบกำกับภาษีตัวจริง
          </Button>
        </>
      ) : null}
      {status === "PENDING_TAX_INVOICE" ? (
        <>
          <span className="inline-flex h-10 items-center rounded-xl bg-orange-100 px-3 text-sm font-semibold text-orange-900">
            🟠 รอใบกำกับภาษีตัวจริง
          </span>
          <Button
            type="button"
            variant="outline"
            className="h-10"
            disabled={isPending}
            onClick={() => setMatchOpen(true)}
          >
            📎 ประกบใบกำกับภาษี
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-10 border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
            disabled={isPending}
            onClick={() => switchStatus("TAX_READY")}
          >
            🟢 ใช้เลขบิลนี้เป็นใบกำกับภาษี
          </Button>
        </>
      ) : null}

      <AlertDialog open={confirmPending} onOpenChange={setConfirmPending}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>เปลี่ยนสถานะใบกำกับภาษี</AlertDialogTitle>
            <AlertDialogDescription>
              {`เปลี่ยนสถานะเอกสาร ${docNo} เป็น 'รอใบกำกับภาษีตัวจริง' ใช่หรือไม่? (ไม่กระทบสต็อกและยอดหนี้)`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>ยกเลิก</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending}
              onClick={() => switchStatus("PENDING_TAX_INVOICE")}
            >
              ยืนยัน
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <VendorTaxInvoiceMatchDialog
        open={matchOpen}
        onOpenChange={setMatchOpen}
        documents={[{
          id: documentId,
          doc_no: docNo,
          doc_date: docDate,
          reference_no: referenceNo,
          grand_total: grandTotal,
          net_before_vat: netBeforeVat,
          vat_amount: vatAmount,
        }]}
      />
    </>
  );
}
