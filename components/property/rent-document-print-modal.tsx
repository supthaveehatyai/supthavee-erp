"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatThaiDate } from "@/lib/utils/date-formatter";
import { formatThaiCurrency } from "@/lib/utils/currency";
import { toThaiBahtText } from "@/lib/utils/thai-baht-text";
import {
  CORP_KBANK_ACCOUNT_NAME,
  CORP_KBANK_ACCOUNT_NO,
  CORP_LINE_OA_URL,
  LIMWONWIWAT_NAME_TH,
  LIMWONWIWAT_TAX_ID,
  type PropLeaseContractRow,
  type PropRentInvoiceRow,
  type PropRentPaymentRow,
  type PropRentalUnitRow,
  type PropTenantRow,
  type RentDocumentPrintKind,
} from "@/types/property";

type PrintContext = {
  kind: RentDocumentPrintKind;
  unit: PropRentalUnitRow | null;
  tenant: PropTenantRow | null;
  lease: PropLeaseContractRow | null;
  invoice: PropRentInvoiceRow | null;
  payment: PropRentPaymentRow | null;
};

function money(value: number | null | undefined): string {
  return formatThaiCurrency(Number(value) || 0);
}

export function RentDocumentPrintModal({
  open,
  context,
  onClose,
}: {
  open: boolean;
  context: PrintContext | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const noticeText = useMemo(() => {
    if (!context) return "";
    const house = context.unit?.house_no ?? "-";
    const tenant = context.tenant?.display_name ?? "-";
    const invoice = context.invoice;
    const period = invoice?.period_ym ?? "";
    const amount = invoice?.expected_net_transfer ?? context.lease?.monthly_rent ?? 0;
    return [
      `แจ้งค่าเช่าบ้านเลขที่ ${house}`,
      `ผู้เช่า: ${tenant}`,
      period ? `งวด: ${period}  ครบกำหนด ${invoice?.due_date ? formatThaiDate(invoice.due_date) : "-"}` : "",
      `ยอดโอนสุทธิ: ${money(amount)}`,
      `กรุณาโอนเข้าบัญชีใหม่ ธนาคารกสิกรไทย ${CORP_KBANK_ACCOUNT_NO}`,
      `ชื่อบัญชี ${CORP_KBANK_ACCOUNT_NAME}`,
      `ส่งสลิปที่ LINE OA ${CORP_LINE_OA_URL}`,
    ].filter(Boolean).join("\n");
  }, [context]);

  async function copyNotice() {
    try {
      await navigator.clipboard.writeText(noticeText);
      setCopied(true);
      toast.success("คัดลอกข้อความแจ้งค่าเช่าแล้ว");
    } catch {
      toast.error("คัดลอกไม่สำเร็จ");
    }
  }

  function printNow() {
    window.print();
  }

  if (!context) return null;
  const house = context.unit?.house_no ?? "-";
  const tenantName = context.tenant?.legal_full_name || context.tenant?.display_name || "-";
  const receiptNo = context.payment?.payment_no || context.invoice?.receipt_no || "-";
  const depositNo = context.lease?.deposit_receipt_doc_no || context.payment?.payment_no || "-";
  const payAmount = context.payment?.amount_received ?? context.invoice?.expected_net_transfer ?? 0;
  const depositAmount = context.lease?.agreed_deposit_amount ?? context.payment?.deposit_allocated_amount ?? 0;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto print:max-h-none print:shadow-none">
        <DialogHeader>
          <DialogTitle>
            {context.kind === "LINE_NOTICE" && "ข้อความแจ้งค่าเช่าและบัญชีรับโอน"}
            {context.kind === "RENT_RECEIPT" && `ใบเสร็จรับเงินค่าเช่า ${receiptNo}`}
            {context.kind === "DEPOSIT_RECEIPT" && `ใบรับเงินประกันสัญญาเช่า ${depositNo}`}
            {context.kind === "REPLACEMENT_ADDENDUM" && "บันทึกยืนยันสัญญาเช่าและเงินประกันฉบับทดแทน"}
          </DialogTitle>
          <DialogDescription>
            {LIMWONWIWAT_NAME_TH} · เลขประจำตัวผู้เสียภาษี {LIMWONWIWAT_TAX_ID}
          </DialogDescription>
        </DialogHeader>

        {context.kind === "LINE_NOTICE" ? (
          <div className="space-y-3">
            <pre className="whitespace-pre-wrap rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">{noticeText}</pre>
            <p className="text-xs text-slate-500">บัญชีรับโอนปัจจุบัน: ธนาคารกสิกรไทย {CORP_KBANK_ACCOUNT_NO} ชื่อบัญชี {CORP_KBANK_ACCOUNT_NAME}</p>
          </div>
        ) : null}

        {context.kind === "RENT_RECEIPT" ? (
          <article className="space-y-3 rounded-xl border border-amber-200 p-5 text-sm">
            <header className="border-b border-amber-100 pb-3">
              <p className="text-xs font-semibold text-amber-900">ใบเสร็จรับเงินค่าเช่า</p>
              <h3 className="text-lg font-bold text-slate-900">{LIMWONWIWAT_NAME_TH}</h3>
              <p>เลขประจำตัวผู้เสียภาษี {LIMWONWIWAT_TAX_ID}</p>
              <p>เลขที่ {receiptNo}</p>
            </header>
            <p>ได้รับเงินจาก {tenantName} เป็นค่าเช่าบ้านเลขที่ {house}</p>
            <p>งวด {context.invoice?.period_ym ?? "-"} ตามบิล {context.invoice?.invoice_no ?? "-"}</p>
            <p>จำนวนเงิน {money(payAmount)} ({toThaiBahtText(payAmount)})</p>
            <p>วันที่รับเงิน {context.payment?.transfer_date ? formatThaiDate(context.payment.transfer_date) : formatThaiDate(new Date())}</p>
            <p className="text-xs text-slate-500">รายการนี้เป็นรายได้ค่าเช่า ไม่รวมเงินประกันสัญญา</p>
          </article>
        ) : null}

        {context.kind === "DEPOSIT_RECEIPT" ? (
          <article className="space-y-3 rounded-xl border border-amber-200 p-5 text-sm">
            <header className="border-b border-amber-100 pb-3">
              <p className="text-xs font-semibold text-amber-900">ใบรับเงินประกันสัญญาเช่า</p>
              <h3 className="text-lg font-bold text-slate-900">{LIMWONWIWAT_NAME_TH}</h3>
              <p>เลขประจำตัวผู้เสียภาษี {LIMWONWIWAT_TAX_ID}</p>
              <p>เลขที่ {depositNo}</p>
            </header>
            <p>ได้รับเงินประกันจาก {tenantName} สำหรับบ้านเลขที่ {house}</p>
            <p>จำนวนเงิน {money(depositAmount)} ({toThaiBahtText(depositAmount)})</p>
            <p>ผู้ถือเงินประกัน: เข้าบัญชี บจก.ลิ่มวรวิวัฒน์</p>
            <p className="text-xs text-slate-500">เงินประกันไม่ใช่รายได้ค่าเช่า และจะคืนเมื่อสิ้นสุดสัญญาหลังหักค่าเสียหายตามจริง</p>
          </article>
        ) : null}

        {context.kind === "REPLACEMENT_ADDENDUM" ? (
          <article className="space-y-3 rounded-xl border border-amber-200 p-5 text-sm">
            <header className="border-b border-amber-100 pb-3">
              <p className="text-xs font-semibold text-amber-900">บันทึกยืนยันสัญญาเช่าและเงินประกันฉบับทดแทน</p>
              <h3 className="text-lg font-bold text-slate-900">{LIMWONWIWAT_NAME_TH}</h3>
              <p>ใช้แทนเอกสารกระดาษที่สูญหายจากอุทกภัยปี 2568</p>
            </header>
            <dl className="grid gap-2 md:grid-cols-2">
              <div><dt className="text-xs text-slate-500">บ้านเลขที่</dt><dd>{house}</dd></div>
              <div><dt className="text-xs text-slate-500">เลขรหัสประจำบ้าน</dt><dd>{context.unit?.house_reg_code_11 || "-"}</dd></div>
              <div><dt className="text-xs text-slate-500">ผู้เช่า</dt><dd>{tenantName}</dd></div>
              <div><dt className="text-xs text-slate-500">สัญญาเลขที่</dt><dd>{context.lease?.contract_no || "-"}</dd></div>
              <div><dt className="text-xs text-slate-500">มิเตอร์น้ำ</dt><dd>{context.unit?.water_meter_no || "-"} / ทะเบียน {context.unit?.water_account_no || "-"}</dd></div>
              <div><dt className="text-xs text-slate-500">มิเตอร์ไฟ</dt><dd>{context.unit?.electric_meter_no || "-"} / CA {context.unit?.electric_ca_no || "-"}</dd></div>
              <div><dt className="text-xs text-slate-500">ค่าเช่ารายเดือน</dt><dd>{money(context.lease?.monthly_rent)}</dd></div>
              <div><dt className="text-xs text-slate-500">เงินประกันเดิมที่ยืนยันตรงกัน</dt><dd>{money(context.lease?.agreed_deposit_amount)}</dd></div>
            </dl>
            <p className="text-xs text-slate-500">คู่สัญญายืนยันว่าข้อมูลข้างต้นตรงกับสัญญาเดิม และใช้เป็นหลักฐานทดแทนได้</p>
          </article>
        ) : null}

        <div className="mt-4 flex flex-wrap justify-end gap-2 print:hidden">
          {context.kind === "LINE_NOTICE" ? (
            <Button type="button" variant="outline" onClick={() => void copyNotice()}>
              {copied ? "คัดลอกแล้ว" : "คัดลอกข้อความ LINE"}
            </Button>
          ) : null}
          <Button type="button" className="bg-amber-900 hover:bg-amber-950" onClick={printNow}>พิมพ์ / บันทึก PDF</Button>
          <Button type="button" variant="outline" onClick={onClose}>ปิด</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
