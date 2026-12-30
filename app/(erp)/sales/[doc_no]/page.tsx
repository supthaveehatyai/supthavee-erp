import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Eye, FileText, Link2, Lock, Pencil, Undo2 } from "lucide-react";
import { getDocumentByNo, listActiveBankAccounts } from "@/lib/actions/document-actions";
import {
  checkIssuedSoAmendmentEligibility,
  getSoAmendmentContextAction,
} from "@/lib/actions/so-amendment-actions";
import {
  SoAmendmentAuditHistoryCard,
  SoPendingAmendmentBanner,
} from "@/components/sales/so-amendment-governance-panels";
import {
  getDepositAllocationHistory,
  getDocumentAllocationsByReceiptId,
} from "@/lib/actions/finance/allocations";
import type { DocumentDetail, DocumentDetailItem, DocumentStatus, DocumentType } from "@/types/document";
import { DOCUMENT_ACTIONS } from "@/lib/constants/document-actions";
import {
  CREDIT_NOTE_SOURCE_DOC_TYPES,
  CREDIT_NOTE_SOURCE_STATUSES,
  SALES_DOC_TYPES,
  formatRetailWalkInCustomerName,
  salesChannelLabel,
  getDocumentTypeLabel,
  isEcommercePlatformChannel,
  isRefundDocType,
  isSalesChannel,
} from "@/lib/constants/document";
import PrintDocumentTemplate from "@/components/sales/print-document-template";
import { GoodsQtyBadge } from "@/components/sales/goods-qty-badge";
import { ReceiveDepositDialog } from "@/components/sales/receive-deposit-dialog";
import { UnlinkOrderDepositButton } from "@/components/sales/unlink-order-deposit-button";
import { ReceivePaymentDialog } from "@/components/sales/receive-payment-dialog";
import { IssueSalesReceiptButton } from "./issue-sales-receipt-button";
import { SalesWhtCertificatePanel } from "@/components/sales/sales-wht-certificate-panel";
import { SalesPrintOptions } from "@/components/sales/sales-print-controls";
import PrintPaymentReceiptTemplate from "@/components/finance/PrintPaymentReceiptTemplate";
import PrintSettlementVoucherTemplate from "@/components/finance/PrintSettlementVoucherTemplate";
import { computePrintVatBreakdown } from "@/components/shared/print/DocumentPrintSummary";
import { isSalesShippingServiceDescription, salesShippingMethodLabel } from "@/lib/utils/sales-shipping";
import {
  isVatCalculationType,
  salesPayableTotals,
} from "@/lib/utils/document-summary";
import {
  loadSourceDepositVat,
  resolveRefundInheritedVat,
} from "@/lib/finance/refund-print-vat";
import { AllocatedDocumentsTable } from "@/components/finance/AllocatedDocumentsTable";
import { DepositAllocationHistoryTable } from "@/components/finance/DepositAllocationHistoryTable";
import { DepositBalanceActions } from "@/components/finance/DepositBalanceActions";
import { ReferenceDocumentsSection } from "@/components/finance/ReferenceDocumentsSection";
import { AttachmentSheetViewer } from "@/components/shared/attachment-sheet-viewer";
import { getPaymentTransactionStorageMetaByDocumentId } from "@/app/actions/payment-slips";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import IssueDocumentButton from "./issue-document-button";
import { SalesHeaderEditDialog } from "./sales-header-edit-dialog";
import { VoidSalesDocumentButton } from "./void-sales-document-button";
import IssueCreditNoteButton from "./issue-credit-note-button";
import DeleteDraftDocumentButton from "./delete-draft-document-button";
import VoidDocumentActions from "./void-document-actions";
import DuplicateDocumentButton from "./duplicate-document-button";
import PrintDocumentButton from "@/components/finance/PrintDocumentButton";
import { receiptMethodText } from "@/lib/finance/payment-channel";
import { stripDepositNoteMetadata } from "@/lib/utils/deposit-note";
import { resolveVoidRemark } from "@/lib/utils/void-remark";
import { displayDocumentItemDescription, stripCreditNoteLineMeta } from "@/lib/utils/credit-note-line";
import { LineItemProductThumb } from "@/components/sales/LineItemProductThumb";
import ConvertDocumentDropdown from "./convert-document-dropdown";
import { SendToProductionButton } from "@/components/production/send-to-production-button";
import { SalesMockupCard } from "@/components/sales/sales-mockup-card";
import { SoLineItemProductionActions } from "@/components/sales/so-line-item-production-actions";
import { lineDiscountPresentation } from "@/lib/sales/print-line-view";
import { UpgradeAbbTaxButton } from "@/components/sales/upgrade-abb-tax-button";
import { isTemporaryDraftDocNo } from "@/lib/utils/draft-document-no";
import type { ManufacturedSendGroup } from "@/types/production";

type PageProps = {
  params: Promise<{ doc_no: string }>;
};

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("th-TH", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function buildManufacturedSendGroups(
  items: DocumentDetailItem[],
  headerMockupUrl?: string | null,
): ManufacturedSendGroup[] {
  const byModel = new Map<
    string,
    {
      model_code: string;
      model_name: string;
      mockup_image_url: string | null;
      items: { product_id: string; quantity: number }[];
      already_sent: boolean;
      production_job_no: string | null;
    }
  >();

  for (const item of items) {
    if (!item.is_manufactured) continue;
    const modelId = item.model_id?.trim() ?? "";
    const productId = item.product_id?.trim() ?? "";
    if (!modelId || !productId || item.qty <= 0) continue;

    const existing = byModel.get(modelId);
    const lineSent =
      item.is_sent_to_production === true ||
      item.production_status === "IN_PRODUCTION" ||
      item.production_status === "COMPLETED" ||
      Boolean(item.production_job_no);

    if (existing) {
      existing.items.push({ product_id: productId, quantity: item.qty });
      if (!existing.mockup_image_url && item.mockup_image_url) {
        existing.mockup_image_url = item.mockup_image_url.trim();
      } else if (!existing.mockup_image_url && headerMockupUrl) {
        existing.mockup_image_url = headerMockupUrl.trim();
      } else if (!existing.mockup_image_url && item.image_url) {
        existing.mockup_image_url = item.image_url;
      }
      if (lineSent) {
        existing.already_sent = true;
        if (item.production_job_no) {
          existing.production_job_no = item.production_job_no;
        }
      }
      continue;
    }

    byModel.set(modelId, {
      model_code: item.model_code?.trim() || "—",
      model_name:
        item.product_name?.trim() ||
        stripCreditNoteLineMeta(item.description) ||
        item.model_code?.trim() ||
        "สินค้าผลิตเอง",
      mockup_image_url:
        item.mockup_image_url?.trim() ||
        headerMockupUrl?.trim() ||
        item.image_url?.trim() ||
        null,
      items: [{ product_id: productId, quantity: item.qty }],
      already_sent: lineSent,
      production_job_no: item.production_job_no,
    });
  }

  return [...byModel.entries()].map(([finished_model_id, group]) => ({
    finished_model_id,
    ...group,
  }));
}

function productionStatusBadge(
  status: DocumentDetailItem["production_status"],
  jobNo: string | null,
) {
  if (status === "COMPLETED") {
    return (
      <Badge className="mt-1 border-emerald-200 bg-emerald-50 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-50">
        ผลิตเสร็จ{jobNo ? ` · ${jobNo}` : ""}
      </Badge>
    );
  }
  if (status === "IN_PRODUCTION") {
    return (
      <Badge className="mt-1 border-violet-200 bg-violet-50 text-[10px] font-semibold text-violet-800 hover:bg-violet-50">
        กำลังผลิต{jobNo ? ` · ${jobNo}` : ""}
      </Badge>
    );
  }
  return null;
}

function statusBadge(status: DocumentStatus) {
  if (status === "COMPLETED" || status === "ISSUED") {
    return (
      <Badge className="border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-50">
        {status === "COMPLETED" ? "COMPLETED (ออกเอกสารแล้ว)" : status}
      </Badge>
    );
  }
  if (status === "DRAFT") {
    return (
      <Badge className="border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-50">
        DRAFT (ร่าง)
      </Badge>
    );
  }
  if (status === "VOID" || status === "CANCELLED") {
    return (
      <Badge className="border-red-200 bg-red-50 text-red-700 hover:bg-red-50">
        VOID (ยกเลิก)
      </Badge>
    );
  }
  return (
    <Badge variant="slate" className="font-semibold">
      {status}
    </Badge>
  );
}

function SummaryRow({
  label,
  value,
  emphasize = false,
  negative = false,
}: {
  label: string;
  value: string;
  emphasize?: boolean;
  negative?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span
        className={
          emphasize
            ? "text-base font-bold text-slate-900"
            : "text-sm text-slate-500"
        }
      >
        {label}
      </span>
      <span
        className={
          emphasize
            ? "text-lg font-bold tabular-nums text-blue-700"
            : negative
              ? "text-sm font-medium tabular-nums text-red-600"
              : "text-sm font-medium tabular-nums text-slate-800"
        }
      >
        {value}
      </span>
    </div>
  );
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { doc_no } = await params;
  const decoded = decodeURIComponent(doc_no);
  return {
    title: `เอกสาร ${decoded} | Sales`,
    description: `รายละเอียดเอกสารขาย ${decoded}`,
  };
}

function isSalesDocType(docType: DocumentType): boolean {
  return (SALES_DOC_TYPES as readonly string[]).includes(docType);
}

function extractSettlementRemark(notes: string | null | undefined): string {
  const raw = String(notes ?? "").trim();
  if (!raw) return "—";
  const match = raw.match(/remark=([^|]+)/i);
  const fromFlag = match?.[1]?.trim() ?? "";
  if (fromFlag) return fromFlag;
  return raw;
}

/**
 * Server Component — document read-only view + A4 print layout.
 * Data via `getDocumentByNo` (Service Role). No client Supabase.
 */
export default async function SalesDocumentDetailPage({ params }: PageProps) {
  const { doc_no: rawDocNo } = await params;
  const docNo = decodeURIComponent(rawDocNo ?? "").trim();
  if (!docNo) {
    notFound();
  }

  const bankAccountsPromise = listActiveBankAccounts();
  let result: Awaited<ReturnType<typeof getDocumentByNo>>;
  try {
    result = await getDocumentByNo(docNo);
  } catch (err) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {err instanceof Error ? err.message : "โหลดเอกสารขายไม่สำเร็จ"}
        </div>
      </div>
    );
  }

  const bankAccounts = await bankAccountsPromise;

  if (!result.data) {
    if (result.error && !/ไม่พบเอกสาร/.test(result.error)) {
      return (
        <div className="mx-auto max-w-3xl p-6">
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {result.error}
          </div>
        </div>
      );
    }
    notFound();
  }

  const doc: DocumentDetail = result.data;
  if (!isSalesDocType(doc.doc_type)) {
    notFound();
  }

  const isReceiptDoc = doc.doc_type === "REC";
  const isDepositDoc = doc.doc_type === "DEP_IN";
  const isSettlementDoc =
    doc.doc_type === "AR_REFUND" || doc.doc_type === "AR_WRITEOFF";
  const allocationsResult =
    isReceiptDoc || isSettlementDoc
      ? await getDocumentAllocationsByReceiptId(doc.id)
      : { data: [], error: null };
  const depositHistoryResult = isDepositDoc
    ? await getDepositAllocationHistory(doc.id)
    : { data: [], error: null };
  const receiptSlipUrl = doc.original_receipt_url?.trim() || "";
  const slipMeta = await getPaymentTransactionStorageMetaByDocumentId(
    doc.id,
    receiptSlipUrl || null,
  );
  const slipUrl = slipMeta.display_url ?? "";
  const showSlipViewer =
    slipMeta.storage_tier === "NAS" || Boolean(slipUrl) || Boolean(receiptSlipUrl);
  const isCreditNote = doc.doc_type === "CN";
  const canIssue = doc.status === "DRAFT";
  const canIssueCreditNote = isCreditNote && canIssue;
  const canIssueSales = canIssue && !isCreditNote;
  const isCreditNoteIssued =
    isCreditNote && (doc.status === "ISSUED" || doc.status === "COMPLETED");
  const canEditDraft = canIssue && !isCreditNoteIssued;
  const canEditIssuedHeader =
    !isCreditNote &&
    (doc.status === "ISSUED" || doc.status === "COMPLETED");
  const canPrint =
    isReceiptDoc ||
    isSettlementDoc ||
    doc.status === "DRAFT" ||
    doc.status === "COMPLETED" ||
    doc.status === "ISSUED";
  const activeChildren = (doc.child_documents ?? []).filter(
    (child) =>
      child.status !== "CANCELLED" &&
      child.status !== "VOID" &&
      child.doc_type !== "DEP_IN" &&
      child.doc_type !== "DEP_OUT",
  );
  const canReceiveDeposit =
    (doc.doc_type === "SO" || doc.doc_type === "QT") &&
    (doc.status === "ISSUED" || doc.status === "COMPLETED");
  const salesCollectibleTypes = new Set([
    "SO",
    "ABB",
    "TAX_INV",
    "CS_TAX",
    "INV_DO",
  ]);
  const rawVatType = String(doc.vat_type ?? "");
  const salesVatType = isVatCalculationType(rawVatType) ? rawVatType : "INCLUSIVE";
  const storedGrand = Number(doc.grand_total ?? 0);
  const storedDeposit = Number(doc.deposit_deducted ?? 0);
  const salesCollectible = salesCollectibleTypes.has(doc.doc_type)
    ? salesPayableTotals({
        goodsSubtotal: Number(doc.sub_total ?? doc.total_amount ?? 0),
        discountAmount: Number(doc.discount_amount ?? 0),
        depositDeducted: storedDeposit,
        depositNetDeducted: Number(doc.deposit_net_deducted ?? 0),
        vatType: salesVatType,
        vatRate: Number(doc.vat_rate ?? doc.tax_rate ?? 7),
        shippingFee: Number(doc.shipping_fee ?? 0),
      }).grand_total
    : null;
  const paidAmount = Number(doc.paid_amount ?? 0);
  const collectibleBase =
    salesCollectible == null
      ? Math.max(0, storedGrand - storedDeposit)
      : Math.abs(storedGrand - salesCollectible) <= 0.05
        ? storedGrand
        : Math.max(storedGrand - storedDeposit, 0);
  const amountDue = Math.max(
    0,
    Math.round((collectibleBase - paidAmount) * 100) / 100,
  );
  const hasReceiptChild = (doc.child_documents ?? []).some(
    (child) =>
      child.doc_type === "REC" &&
      child.status !== "VOID" &&
      child.status !== "CANCELLED",
  );
  const canIssueOfficialReceipt =
    (doc.doc_type === "TAX_INV" || doc.doc_type === "INV_DO") &&
    doc.payment_status === "PAID" &&
    doc.status !== "VOID" &&
    doc.status !== "DRAFT" &&
    !hasReceiptChild;
  const soAmendCtx =
    doc.doc_type === "SO" ? await getSoAmendmentContextAction(doc.id) : null;
  const soAmendElig =
    doc.doc_type === "SO" ? await checkIssuedSoAmendmentEligibility(doc) : null;
  const soAmendPending = Boolean(soAmendCtx?.pendingRequest);
  const soRevisionCount =
    soAmendCtx?.history.filter(
      (row) => row.status === "AUTO_APPLIED" || row.status === "APPROVED",
    ).length ?? 0;
  const canReceivePayment =
    (doc.doc_type === "SO" ||
      doc.doc_type === "INV_DO" ||
      doc.doc_type === "TAX_INV") &&
    doc.status === "ISSUED" &&
    amountDue > 0 &&
    !soAmendPending;
  const receiptMethod =
    String(doc.payment_channel ?? "").trim() === "CASH"
      ? "💵 เงินสดหน้าร้าน"
      : receiptMethodText({
          payment_channel: doc.payment_channel,
          receiving_bank_label: doc.receiving_bank_label,
          is_swept_to_company: doc.is_swept_to_company,
        });
  const slipReference = doc.reference_no?.trim() || "";
  const linkedDeposits = doc.linked_deposits ?? [];
  const depositSlips = (
    await Promise.all(
      linkedDeposits
        .filter((row) => Boolean(row.original_receipt_url?.trim()))
        .map(async (row) => {
          const meta = await getPaymentTransactionStorageMetaByDocumentId(
            row.id,
            row.original_receipt_url,
          );
          const url = meta.display_url || row.original_receipt_url?.trim() || "";
          return {
            id: row.id,
            docNo: row.doc_no,
            url,
            tier: meta.storage_tier,
            nasPath: meta.nas_path,
          };
        }),
    )
  ).filter((row) => Boolean(row.url));
  const linkedDepositGross = linkedDeposits.reduce(
    (sum, row) => sum + Number(row.grand_total ?? 0),
    0,
  );
  const primaryChild = activeChildren[0] ?? null;
  const isAlreadyConverted = activeChildren.length > 0;
  const canConvert =
    ((doc.doc_type === "QT" && doc.status === "COMPLETED") ||
      ((doc.doc_type === "SO" || doc.doc_type === "INV_DO") &&
        doc.status === "ISSUED")) &&
    !isAlreadyConverted &&
    !soAmendPending;
  const canUpgradeAbb = doc.doc_type === "ABB" && doc.status === "ISSUED";
  const canVoid =
    doc.status === "ISSUED" && Number(doc.paid_amount ?? 0) === 0;
  const canCreateCreditNote =
    doc.doc_type !== "ABB" &&
    (CREDIT_NOTE_SOURCE_DOC_TYPES as readonly string[]).includes(doc.doc_type) &&
    (CREDIT_NOTE_SOURCE_STATUSES as readonly string[]).includes(doc.status);
  /** MTO — SO ISSUED ที่มีสินค้า is_manufactured หรือเอกสารบริการเดิม (สกรีน/ปัก) */
  const manufacturedGroups = buildManufacturedSendGroups(
    doc.items,
    doc.attachment_url || doc.attached_file_url,
  );
  const canSendMto =
    doc.doc_type === "SO" &&
    doc.status === "ISSUED" &&
    manufacturedGroups.length > 0;
  const kanbanDocTypes = new Set(["SO", "INV_DO", "TAX_INV", "CS_TAX", "ABB"]);
  const kanbanTargets = doc.items.filter(
    (item) =>
      !isSalesShippingServiceDescription(item.description) &&
      item.qty > 0 &&
      (item.is_service === true ||
        item.is_service_item === true ||
        (item.is_manufactured === true && Boolean(item.product_id))),
  );
  const hasProductionWork = doc.items.some(
    (item) =>
      !isSalesShippingServiceDescription(item.description) &&
      (item.is_service === true ||
        item.is_service_item === true ||
        item.is_manufactured === true),
  );
  const isKanbanDoc = kanbanDocTypes.has(doc.doc_type);
  const canSendKanban =
    isKanbanDoc &&
    (doc.status === "ISSUED" || doc.status === "COMPLETED") &&
    kanbanTargets.length > 0;
  const hasServiceWork = kanbanTargets.some(
    (item) => item.is_service === true || item.is_service_item === true,
  );
  const showBatchMto = canSendMto && !hasServiceWork;
  const showKanbanDraftHint =
    isKanbanDoc && doc.status === "DRAFT" && hasProductionWork;
  const mockupUrl =
    doc.attachment_url?.trim() || doc.attached_file_url?.trim() || "";
  const canDuplicate =
    !isReceiptDoc &&
    !isSettlementDoc &&
    !isCreditNote &&
    doc.doc_type !== "DEP_IN" &&
    doc.status !== "DRAFT";
  const subtotal = Number(doc.total_amount ?? doc.sub_total ?? 0);
  const discountAmount = Number(doc.discount_amount ?? 0);
  const grandTotal = Number(doc.grand_total ?? 0);
  const isRefundDoc = isRefundDocType(doc.doc_type);
  const refundSourceVat = isRefundDoc
    ? await loadSourceDepositVat([
        ...allocationsResult.data.map((row) => row.invoice_doc_id),
        doc.ref_document_id,
      ])
    : null;
  const inheritedRefundVat = isRefundDoc
    ? resolveRefundInheritedVat({
        vatType: doc.vat_type,
        vatRate: doc.vat_rate,
        taxRate: doc.tax_rate,
        sourceVatType: refundSourceVat?.vatType,
        sourceVatRate: refundSourceVat?.vatRate,
      })
    : null;
  const refundVatBreakdown = inheritedRefundVat
    ? computePrintVatBreakdown({
        subtotal: grandTotal,
        discountAmount: 0,
        vatType: inheritedRefundVat.vatType,
        vatRate: inheritedRefundVat.vatRate,
        grandTotal,
        extractFromGrand: true,
      })
    : null;
  const netBeforeVat = refundVatBreakdown
    ? refundVatBreakdown.baseAmount
    : Number(doc.net_before_vat ?? subtotal - discountAmount);
  const vatAmount = refundVatBreakdown
    ? refundVatBreakdown.vatAmount
    : Number(doc.vat_amount ?? doc.tax_amount ?? 0);
  const vatRate = inheritedRefundVat
    ? inheritedRefundVat.vatRate
    : Number(doc.vat_rate ?? doc.tax_rate ?? 7);
  const vatTypeCode = inheritedRefundVat
    ? inheritedRefundVat.vatType
    : (doc.vat_type ?? "NONE");
  const vatTypeLabel =
    vatTypeCode === "INCLUSIVE"
      ? "Inclusive"
      : vatTypeCode === "EXCLUSIVE"
        ? "Exclusive"
        : vatTypeCode === "NONE"
          ? "Non-VAT"
          : String(vatTypeCode);
  const depositDeducted = Number(doc.deposit_deducted ?? 0);
  const depositUsedFromHistory = depositHistoryResult.data.reduce(
    (sum, row) => sum + row.allocated_amount,
    0,
  );
  const depositUsed = Math.max(depositDeducted, depositUsedFromHistory);
  const depositAvailable = Math.max(0, grandTotal - depositUsed);
  const settlementTitle = getDocumentTypeLabel(doc.doc_type);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 sm:p-6 print:max-w-none print:gap-0 print:p-0">
      {doc.status === "VOID" ? (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 print:hidden">
          🚫 เอกสารนี้ถูกยกเลิกแล้ว (VOID) — สาเหตุ:{" "}
          {doc.void_reason?.trim() ||
            resolveVoidRemark(doc.remark, doc.void_reason, doc.notes) ||
            "—"}
        </div>
      ) : null}

      {/* Screen-only chrome / actions */}
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div className="flex items-start gap-3">
          <div className="grid size-11 place-items-center rounded-xl bg-blue-50 text-blue-600">
            <FileText className="size-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-mono text-xl font-bold tracking-tight text-slate-900">
                {doc.doc_no}
              </h1>
              {doc.status === "VOID" ||
              doc.status === "CANCELLED" ||
              doc.is_voided === true ? (
                <Badge className="border-red-200 bg-red-50 text-red-700 hover:bg-red-50">
                  VOID (ยกเลิก)
                </Badge>
              ) : (
                statusBadge(doc.status)
              )}
              {soRevisionCount > 0 ? (
                <Badge className="border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-50">
                  แก้ไขครั้งที่ {soRevisionCount} (Rev.{soRevisionCount})
                </Badge>
              ) : null}
              {doc.status !== "VOID" &&
              doc.status !== "CANCELLED" &&
              doc.is_voided !== true &&
              doc.doc_type === "SO" &&
              amountDue > 0.01 &&
              (doc.payment_status === "PARTIAL" ||
                Number(doc.deposit_deducted ?? 0) > 0) ? (
                <Badge className="border-orange-200 bg-orange-50 text-orange-800 hover:bg-orange-50">
                  ⏳ รับมัดจำแล้ว · ค้างชำระส่วนที่เหลือ{" "}
                  {amountDue.toLocaleString("th-TH", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{" "}
                  ฿
                </Badge>
              ) : null}
              {isCreditNoteIssued ? (
                <Badge className="border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-100">
                  Form Lock
                </Badge>
              ) : null}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {doc.handwritten_doc_ref?.trim() ? (
                <Badge className="border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-50">
                  📒 อ้างอิงบิลมือ: {doc.handwritten_doc_ref.trim()}
                </Badge>
              ) : null}
              {doc.reference_no?.trim() ? (
                <Badge className="border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-100">
                  🧾 สลิป: {doc.reference_no.trim()}
                </Badge>
              ) : null}
              {doc.parent_doc_no?.trim() ? (
                <Link
                  href={`/sales/${encodeURIComponent(doc.parent_doc_no.trim())}`}
                  className="inline-flex h-6 items-center rounded-md border border-sky-200 bg-sky-50 px-2 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                >
                  🔗 สร้างต่อยอดจาก: {doc.parent_doc_no.trim()}
                </Link>
              ) : null}
            </div>
            <p className="mt-0.5 text-sm text-slate-500">
              {isSettlementDoc
                ? settlementTitle
                : doc.doc_type}{" "}
              · วันที่เอกสาร {formatDate(doc.doc_date)}
              {isCreditNote && isTemporaryDraftDocNo(doc.doc_no)
                ? " · เลขชั่วคราว — จะรันเลขจริงเมื่อ ISSUE"
                : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Link
            href="/sales/create"
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
          >
            <ArrowLeft className="size-4" />
            เปิดบิลใหม่
          </Link>
          {canPrint && <PrintDocumentButton className="h-10 gap-2" />}
          {canReceiveDeposit ? (
            <ReceiveDepositDialog
              documentId={doc.id}
              docNo={doc.doc_no}
              contactId={doc.contact_id}
              customerName={
                doc.contact?.company_name?.trim() || "ลูกค้า"
              }
              orderTotal={Number(doc.grand_total ?? 0)}
              salesChannel={doc.sales_channel}
              bankAccounts={bankAccounts.data}
              docDate={String(doc.doc_date ?? "").slice(0, 10)}
              lastPaymentDate={doc.last_payment_date ?? null}
              existingDepositDeducted={Number(doc.deposit_deducted ?? 0)}
              paidAmount={Number(doc.paid_amount ?? 0)}
              linkedDeposits={linkedDeposits}
              lockedByChildInvoice={isAlreadyConverted}
            />
          ) : null}
          {canReceivePayment ? (
            <ReceivePaymentDialog
              documentId={doc.id}
              docNo={doc.doc_no}
              grandTotal={Number(doc.grand_total ?? 0)}
              depositDeducted={Number(doc.deposit_deducted ?? 0)}
              paidAmount={Number(doc.paid_amount ?? 0)}
              amountDue={amountDue}
              netBeforeVat={netBeforeVat}
              vatAmount={vatAmount}
              roundingDifference={Number(doc.rounding_difference ?? 0)}
              depositNetDeducted={Number(doc.deposit_net_deducted ?? 0)}
              vatRate={vatRate}
              shippingFee={Number(doc.shipping_fee ?? 0)}
              bankAccounts={bankAccounts.data}
              docType={doc.doc_type}
              docDate={String(doc.doc_date ?? "").slice(0, 10)}
              lastPaymentDate={doc.last_payment_date ?? null}
            />
          ) : null}
          {canIssueOfficialReceipt ? (
            <IssueSalesReceiptButton
              documentId={doc.id}
              sourceDocNo={doc.doc_no}
              defaultReceiptDate={doc.last_payment_date}
              settledAmount={collectibleBase}
              whtAmount={Number(doc.wht_amount ?? 0)}
              netReceivedAmount={Math.max(0, Math.round((collectibleBase - Number(doc.wht_amount ?? 0) + Number(doc.rounding_difference ?? 0)) * 100) / 100)}
            />
          ) : null}
          {canEditIssuedHeader ? (
            <SalesHeaderEditDialog
              documentId={doc.id}
              docNo={doc.doc_no}
              docDate={doc.doc_date}
              notes={
                doc.doc_type === "DEP_IN"
                  ? stripDepositNoteMetadata(doc.notes)
                  : (doc.notes ?? "")
              }
              referenceNo={doc.reference_no ?? ""}
              handwrittenDocRef={doc.handwritten_doc_ref ?? ""}
              paymentChannel={doc.payment_channel}
              receivingBankLabel={doc.receiving_bank_label}
              storedBankAccountId={doc.bank_account_id}
              bankAccounts={bankAccounts.data}
              docType={doc.doc_type}
              salesChannel={doc.sales_channel}
              slipUrl={doc.original_receipt_url ?? ""}
              goodsTotal={isReceiptDoc ? grandTotal : subtotal}
              whtAmount={Number(doc.wht_amount ?? 0)}
              discountAmount={discountAmount}
              shippingFee={Number(doc.shipping_fee ?? 0)}
              shippingMethod={doc.shipping_method ?? ""}
              shippingTrackingNo={doc.shipping_tracking_no ?? ""}
              depositDeducted={Number(doc.deposit_deducted ?? 0)}
              depositNetDeducted={Number(doc.deposit_net_deducted ?? 0)}
              vatType={doc.vat_type}
              allowVatTypeChange={
                doc.doc_type === "SO" ||
                !activeChildren.some(
                  (child) => child.doc_type === "CS_TAX" || child.doc_type === "TAX_INV",
                )
              }
              roundingDifference={Number(doc.rounding_difference ?? 0)}
              pricesIncludeVat={
                salesVatType !== "EXCLUSIVE" ||
                Math.abs(
                  Number(doc.net_before_vat ?? 0) +
                    Number(doc.vat_amount ?? doc.tax_amount ?? 0) -
                    Math.max(
                      0,
                      Number(doc.sub_total ?? doc.total_amount ?? 0) -
                        Number(doc.discount_amount ?? 0) -
                        Number(doc.deposit_deducted ?? 0),
                    ),
                ) <= 0.05
              }
            />
          ) : null}
          {soAmendElig?.eligible && !soAmendCtx?.pendingRequest ? (
            <Link
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-amber-600 px-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-amber-700"
              href={`/sales/edit/${encodeURIComponent(doc.id)}`}
            >
              <Pencil className="size-4" />
              📝 แก้ไขรายการสินค้า / ค่าส่ง (Amend SO)
            </Link>
          ) : null}
          {doc.status !== "VOID" ? (
            <VoidSalesDocumentButton documentId={doc.id} docNo={doc.doc_no} />
          ) : null}
          {canSendKanban || showBatchMto ? (
            <SendToProductionButton
              documentId={doc.id}
              documentNo={doc.doc_no}
              disabled={
                !kanbanTargets.some(
                  (item) =>
                    item.is_sent_to_production !== true &&
                    item.production_status !== "IN_PRODUCTION" &&
                    item.production_status !== "COMPLETED" &&
                    !item.production_job_no,
                )
              }
            />
          ) : null}
          {canDuplicate && (
            <DuplicateDocumentButton documentId={doc.id} docNo={doc.doc_no} />
          )}
          {canConvert && (
            <ConvertDocumentDropdown
              sourceDocId={doc.id}
              sourceDocNo={doc.doc_no}
              sourceDocType={doc.doc_type}
              sourceVatType={doc.vat_type}
            />
          )}
          {canUpgradeAbb ? <UpgradeAbbTaxButton documentId={doc.id} /> : null}
          {canEditDraft && (
            <Link
              href={`/sales/edit/${encodeURIComponent(doc.id)}`}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 text-sm font-semibold text-blue-800 transition hover:bg-blue-100"
            >
              <Pencil className="size-4" />
              {DOCUMENT_ACTIONS.EDIT}
            </Link>
          )}
          {canIssueSales && (
            <IssueDocumentButton documentId={doc.id} docNo={doc.doc_no} />
          )}
          {canIssueCreditNote && (
            <IssueCreditNoteButton documentId={doc.id} docNo={doc.doc_no} />
          )}
          {canIssue && (
            <DeleteDraftDocumentButton documentId={doc.id} docNo={doc.doc_no} />
          )}
          {canVoid && (
            <VoidDocumentActions documentId={doc.id} docNo={doc.doc_no} />
          )}
          {canCreateCreditNote && (
            <Link
              href={`/sales/cn/create?ref_doc_id=${encodeURIComponent(doc.id)}`}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-semibold text-rose-800 transition hover:bg-rose-100"
            >
              <Undo2 className="size-4" />
              ใบลดหนี้ (CN)
            </Link>
          )}
        </div>
        {!isSettlementDoc ? (
          <SalesPrintOptions docNo={doc.doc_no} docType={doc.doc_type} />
        ) : null}
      </div>

      {/* Screen-only interactive / card view */}
      <div className="flex flex-col gap-4 print:hidden">
        {soAmendCtx?.pendingRequest ? (
          <SoPendingAmendmentBanner
            request={soAmendCtx.pendingRequest}
            isAdmin={soAmendCtx.isAdmin}
          />
        ) : null}
        {isCreditNoteIssued ? (
          <div
            role="status"
            className="flex flex-wrap items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-slate-900"
          >
            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-white text-slate-700">
              <Lock className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                ใบลดหนี้ออกเอกสารแล้ว — Form Lock
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                เลขที่เอกสารที่รันแล้ว:{" "}
                <span className="font-mono font-semibold text-slate-900">
                  {doc.doc_no}
                </span>
                {" — "}ห้ามแก้ไขรายการสินค้าและยอดเงิน
              </p>
            </div>
          </div>
        ) : null}

        {primaryChild ? (
          <div
            role="status"
            className="flex flex-wrap items-start gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sky-950"
          >
            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-sky-100 text-sky-700">
              <Link2 className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">เอกสารที่สร้างต่อยอดจากบิลนี้</p>
              <ul className="mt-1 space-y-1 text-sm">
                {activeChildren.map((child) => (
                  <li key={child.id}>
                    <Link
                      href={`/sales/${encodeURIComponent(child.doc_no)}`}
                      className="font-mono font-semibold underline decoration-sky-400 underline-offset-2 hover:text-sky-800"
                    >
                      🔗 {child.doc_no}
                    </Link>
                    <span className="ml-2 text-xs text-sky-800/80">
                      {child.doc_type} · {child.status}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-0.5 text-xs text-sky-800/80">
                ไม่สามารถสร้างเอกสารต่อยอดซ้ำได้
              </p>
            </div>
            <Badge className="border-sky-200 bg-white text-sky-800 hover:bg-white">
              Lineage Locked
            </Badge>
          </div>
        ) : null}

        {doc.status !== "VOID" && isCreditNote && doc.remark?.trim() ? (
          <Card className="border-amber-200 bg-amber-50/40 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">เหตุผลการลดหนี้</CardTitle>
              <CardDescription>
                เหตุผลทางธุรกิจของการออกใบลดหนี้
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className="whitespace-pre-wrap text-sm text-slate-800">
                {doc.remark.trim()}
              </p>
            </CardContent>
          </Card>
        ) : null}

        {doc.status !== "VOID" &&
        (doc.doc_type === "DEP_IN"
          ? stripDepositNoteMetadata(doc.notes) ||
            stripDepositNoteMetadata(doc.remark)
          : doc.notes?.trim()) ? (
          <Card className="border-slate-200 bg-slate-50/60 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                {isCreditNote ? "อ้างอิงเอกสารต้นทาง" : "หมายเหตุ / Remark"}
              </CardTitle>
              <CardDescription>
                {isCreditNote
                  ? "ประวัติอ้างอิงบิลขายต้นทาง"
                  : "แสดงบนเอกสารพิมพ์สำหรับผู้ตรวจสอบ"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className="whitespace-pre-wrap text-sm text-slate-800">
                {doc.doc_type === "DEP_IN"
                  ? stripDepositNoteMetadata(doc.notes) ||
                    stripDepositNoteMetadata(doc.remark)
                  : doc.notes?.trim()}
              </p>
            </CardContent>
          </Card>
        ) : null}

        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">ลูกค้า</CardTitle>
              <CardDescription>
                ข้อมูลจาก contacts / contact_persons
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="text-base font-semibold text-slate-900">
                {formatRetailWalkInCustomerName(
                  doc.contact?.company_name,
                  doc.ecommerce_buyer_name,
                ) || "—"}
              </p>
              {doc.contact?.tax_id && (
                <p className="text-slate-600">
                  เลขผู้เสียภาษี: {doc.contact.tax_id}
                </p>
              )}
              {doc.contact?.branch_code && (
                <p className="text-slate-600">
                  สาขา: {doc.contact.branch_code}
                </p>
              )}
              {doc.contact?.address && (
                <p className="whitespace-pre-wrap text-slate-600">
                  {doc.contact.address}
                </p>
              )}
              {doc.contact?.phone && (
                <p className="text-slate-600">โทร: {doc.contact.phone}</p>
              )}
              {doc.contact_person && (
                <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                  <p className="text-xs font-semibold text-slate-500">
                    ผู้ติดต่อ
                  </p>
                  <p className="font-medium text-slate-800">
                    {doc.contact_person.name}
                  </p>
                  <p className="text-xs text-slate-500">
                    {[
                      doc.contact_person.department_or_role,
                      doc.contact_person.phone,
                      doc.contact_person.email,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </p>
                </div>
              )}
              {isSalesChannel(doc.sales_channel) ? (
                <div className="mt-3 rounded-lg border border-violet-100 bg-violet-50/70 px-3 py-2">
                  <p className="text-xs font-semibold text-violet-700">
                    ช่องทางขาย
                  </p>
                  <p className="font-medium text-slate-800">
                    {salesChannelLabel(doc.sales_channel)}
                  </p>
                  {(isEcommercePlatformChannel(doc.sales_channel) ||
                  doc.ecommerce_buyer_name?.trim() ||
                  doc.one_time_address?.trim()) ? (
                    <div className="mt-1 space-y-0.5 text-xs text-slate-600">
                      <p>
                        ผู้ซื้อ: {doc.ecommerce_buyer_name?.trim() || "—"}
                      </p>
                      {isEcommercePlatformChannel(doc.sales_channel) ? (
                        <>
                          <p>
                            เลขคำสั่งซื้อ: {doc.ecommerce_order_no?.trim() || "—"}
                          </p>
                          <p>เลขพัสดุ: {doc.tracking_no?.trim() || "—"}</p>
                        </>
                      ) : null}
                      {doc.one_time_address?.trim() ? (
                        <p className="whitespace-pre-wrap">
                          ที่อยู่: {doc.one_time_address.trim()}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {receiptMethod || slipReference ? (
                <div className="mt-3 space-y-1 rounded-lg border border-sky-100 bg-sky-50/70 px-3 py-2">
                  {receiptMethod ? (
                    <p className="font-medium text-slate-800">
                      ช่องทางการรับเงิน: {receiptMethod}
                    </p>
                  ) : null}
                  {slipReference ? (
                    <p className="break-all text-slate-700">
                      เลขที่อ้างอิง / เลขสลิป: {slipReference}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">สรุปยอดเงิน</CardTitle>
              <CardDescription>
                {isReceiptDoc
                  ? `เอกสารรับชำระ · สถานะ ${doc.payment_status}`
                  : isDepositDoc
                    ? `เอกสารมัดจำรับ · VAT ${doc.vat_type ?? "NONE"} · สถานะ ${doc.payment_status}`
                    : isSettlementDoc
                      ? `${settlementTitle} · VAT ${vatTypeLabel}`
                      : `VAT ${doc.vat_type ?? "—"} · อัตรา ${vatRate}%`}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {receiptMethod || slipReference ? (
                <div className="space-y-1 rounded-lg border border-sky-100 bg-sky-50 px-3 py-2 text-sm">
                  {receiptMethod ? (
                    <p className="font-semibold text-slate-900">
                      ช่องทางการรับเงิน: {receiptMethod}
                    </p>
                  ) : null}
                  {slipReference ? (
                    <p className="break-all text-slate-700">
                      เลขที่อ้างอิง / เลขสลิป: {slipReference}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <GoodsQtyBadge rows={doc.items} />
              {isReceiptDoc ? (
                <>
                  <SummaryRow
                    label="มูลค่าบิลที่ตัดยอด (Grand Total)"
                    value={`${formatMoney(grandTotal)} ฿`}
                    emphasize
                  />
                  <SummaryRow
                    label="ยอดรับชำระจริง (Net Cash)"
                    value={`${formatMoney(Number(doc.total_amount ?? doc.sub_total ?? 0))} ฿`}
                  />
                  {Number(doc.wht_amount ?? 0) > 0 ? (
                    <SummaryRow
                      label="ภาษีหัก ณ ที่จ่าย (WHT)"
                      value={`${formatMoney(Number(doc.wht_amount ?? 0))} ฿`}
                    />
                  ) : null}
                </>
              ) : isSettlementDoc ? (
                <>
                  <SummaryRow
                    label="วันที่เอกสาร"
                    value={formatDate(doc.doc_date)}
                  />
                  <SummaryRow
                    label="หมายเหตุ"
                    value={extractSettlementRemark(doc.notes)}
                  />
                  <SummaryRow
                    label={
                      isRefundDoc
                        ? "มูลค่าก่อนภาษี (Vatable)"
                        : "ยอดก่อนภาษี (Net Total)"
                    }
                    value={`${formatMoney(netBeforeVat)} ฿`}
                  />
                  {(vatTypeCode !== "NONE" && vatRate > 0) || vatAmount > 0 ? (
                    <SummaryRow
                      label={`ภาษีมูลค่าเพิ่ม ${vatRate}% (${vatTypeLabel})`}
                      value={`${formatMoney(vatAmount)} ฿`}
                    />
                  ) : (
                    <SummaryRow
                      label="ภาษีมูลค่าเพิ่ม"
                      value={`${formatMoney(0)} ฿`}
                    />
                  )}
                  <div className="border-t border-slate-200 pt-2.5">
                    <SummaryRow
                      label="ยอดรวมสุทธิ (Grand Total)"
                      value={`${formatMoney(grandTotal)} ฿`}
                      emphasize
                    />
                  </div>
                  {showSlipViewer ? (
                    <AttachmentSheetViewer
                      fileUrl={slipUrl}
                      storageTier={slipMeta.storage_tier}
                      nasPath={slipMeta.nas_path}
                      title={`สลิปโอนเงิน · ${doc.doc_no}`}
                      trigger={
                        <button
                          type="button"
                          className="mt-2 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 text-sm font-semibold text-sky-800 transition hover:bg-sky-100"
                        >
                          <Eye className="size-4" />
                          ดูสลิปโอนเงิน
                        </button>
                      }
                    />
                  ) : null}
                </>
              ) : isDepositDoc ? (
                <>
                  <SummaryRow
                    label="ยอดก่อนภาษี (Net Total)"
                    value={`${formatMoney(netBeforeVat)} ฿`}
                  />
                  {(doc.vat_type && doc.vat_type !== "NONE") || vatAmount > 0 ? (
                    <SummaryRow
                      label={`ภาษีมูลค่าเพิ่ม ${vatRate}% (${doc.vat_type ?? "—"})`}
                      value={`${formatMoney(vatAmount)} ฿`}
                    />
                  ) : (
                    <SummaryRow
                      label="ภาษีมูลค่าเพิ่ม"
                      value={`${formatMoney(0)} ฿`}
                    />
                  )}
                  <div className="border-t border-slate-200 pt-2.5">
                    <SummaryRow
                      label="ยอดรวมสุทธิ (Grand Total)"
                      value={`${formatMoney(grandTotal)} ฿`}
                      emphasize
                    />
                  </div>
                  <SummaryRow
                    label="ยอดที่นำไปใช้แล้ว"
                    value={`${formatMoney(depositUsed)} ฿`}
                  />
                  <SummaryRow
                    label="ยอดคงเหลือ (Balance)"
                    value={`${formatMoney(depositAvailable)} ฿`}
                  />
                  {depositAvailable > 0.02 ? (
                    <div className="border-t border-slate-100 pt-3">
                      <DepositBalanceActions
                        documentId={doc.id}
                        docNo={doc.doc_no}
                        availableBalance={depositAvailable}
                      />
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <SummaryRow
                    label="ยอดรวมสินค้า"
                    value={`${formatMoney(subtotal)} ฿`}
                  />
                  {depositDeducted > 0 ? (
                    <>
                      <SummaryRow
                        label={
                          linkedDeposits.length > 0
                            ? `หักเงินมัดจำ (${linkedDeposits.map((row) => row.doc_no).join(", ")})`
                            : "หักเงินมัดจำ (รวม VAT)"
                        }
                        value={`−${formatMoney(depositDeducted)} ฿`}
                        negative
                      />
                      <SummaryRow
                        label="ฐานภาษีมัดจำ / VAT มัดจำ"
                        value={`${formatMoney(Number(doc.deposit_net_deducted ?? 0))} / ${formatMoney(Number(doc.deposit_vat_deducted ?? 0))} ฿`}
                      />
                    </>
                  ) : linkedDeposits.length > 0 ? (
                    <>
                      {linkedDeposits.map((deposit) => (
                        <SummaryRow
                          key={deposit.id}
                          label={`ใบมัดจำ ${deposit.doc_no}`}
                          value={`${formatMoney(deposit.grand_total)} ฿`}
                        />
                      ))}
                      <SummaryRow
                        label="ยอดคงเหลือหลังหักมัดจำ"
                        value={`${formatMoney(Math.max(0, grandTotal - linkedDepositGross))} ฿`}
                        emphasize
                      />
                    </>
                  ) : null}
                  {(doc.doc_type === "SO" || doc.doc_type === "QT") &&
                  doc.status !== "VOID" &&
                  doc.status !== "CANCELLED" &&
                  !isAlreadyConverted &&
                  linkedDeposits.length > 0 ? (
                    <div className="space-y-1.5 border-t border-slate-100 pt-2">
                      {linkedDeposits.map((deposit) => {
                        const face = Number(deposit.deposit_face_total ?? deposit.grand_total);
                        const partial = face - deposit.grand_total > 0.02;
                        return (
                          <div key={deposit.id} className="flex items-center justify-between gap-2 text-sm">
                            <span className="text-slate-700">
                              {deposit.doc_no} · {formatMoney(deposit.grand_total)} ฿
                              {partial ? ` (แบ่งใช้ ${formatMoney(deposit.grand_total)} / ${formatMoney(face)} ฿)` : ""}
                            </span>
                            <UnlinkOrderDepositButton
                              soDocumentId={doc.id}
                              depositId={deposit.id}
                              depositDocNo={deposit.doc_no}
                              appliedAmount={deposit.grand_total}
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  <SummaryRow
                    label={`ส่วนลดท้ายบิล${doc.discount_text ? ` (${doc.discount_text})` : ""}`}
                    value={`−${formatMoney(discountAmount)} ฿`}
                    negative
                  />
                  <SummaryRow
                    label="ยอดหลังหักส่วนลด (Net Before VAT)"
                    value={`${formatMoney(netBeforeVat)} ฿`}
                  />
                  <SummaryRow
                    label={`ภาษีมูลค่าเพิ่ม ${vatRate}%`}
                    value={`${formatMoney(vatAmount)} ฿`}
                  />
                  {Number(doc.shipping_fee ?? 0) > 0 ? (
                    <SummaryRow
                      label={`ค่าขนส่ง (${salesShippingMethodLabel(doc.shipping_method)})`}
                      value={`+${formatMoney(Number(doc.shipping_fee ?? 0))} ฿`}
                    />
                  ) : null}
                  <div className="border-t border-slate-200 pt-2.5">
                    {doc.doc_type === "SO" && depositDeducted > 0 ? (
                      <>
                        <SummaryRow
                          label="ยอดรวมทั้งบิล (ก่อนหักมัดจำ)"
                          value={`${formatMoney(grandTotal)} ฿`}
                        />
                        <SummaryRow
                          label="ยอดสุทธิที่ต้องชำระ (หลังหักมัดจำ)"
                          value={`${formatMoney(Math.max(0, grandTotal - depositDeducted))} ฿`}
                          emphasize
                        />
                      </>
                    ) : (
                      <SummaryRow
                        label="ยอดสุทธิ (Grand Total)"
                        value={`${formatMoney(grandTotal)} ฿`}
                        emphasize
                      />
                    )}
                  </div>
                  {Number(doc.platform_fee_amount ?? 0) > 0 ? (
                    <>
                      <SummaryRow
                        label="หักค่าธรรมเนียมแพลตฟอร์ม"
                        value={`−${formatMoney(Number(doc.platform_fee_amount ?? 0))} ฿`}
                        negative
                      />
                      <SummaryRow
                        label="เงินเข้ากระเป๋าสุทธิ"
                        value={`${formatMoney(
                          Math.max(
                            0,
                            grandTotal - Number(doc.platform_fee_amount ?? 0),
                          ),
                        )} ฿`}
                      />
                    </>
                  ) : null}
                  {doc.status !== "VOID" ? (
                    <SalesWhtCertificatePanel
                      documentId={doc.id}
                      docNo={doc.doc_no}
                      grandTotal={grandTotal}
                      netBeforeVat={netBeforeVat}
                      depositNetDeducted={Number(doc.deposit_net_deducted ?? 0)}
                      depositDeducted={depositDeducted}
                      vatRate={vatRate}
                      shippingFee={Number(doc.shipping_fee ?? 0)}
                      whtRate={Number(doc.wht_rate ?? 0)}
                      whtAmount={Number(doc.wht_amount ?? 0)}
                      netReceivedAmount={Number(doc.net_received_amount ?? 0)}
                      whtAttachmentUrl={doc.wht_attachment_url}
                      whtStatus={doc.wht_status}
                    />
                  ) : null}
                </>
              )}
                {Number(doc.rounding_difference ?? 0) !== 0 ? (
                  <>
                    <SummaryRow
                      label="ปัดเศษ / ส่วนลดรับชำระ (บันทึกค่าใช้จ่ายอัตโนมัติ)"
                      value={`${Number(doc.rounding_difference ?? 0).toLocaleString("th-TH", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })} ฿`}
                    />
                    <SummaryRow
                      label="ยอดรับโอนจริงตามสลิป"
                      value={`${Math.max(
                        0,
                        Number(
                          (
                            Number(doc.grand_total ?? 0) -
                            (doc.doc_type === "SO" ? Number(doc.deposit_deducted ?? 0) : 0) -
                            Number(doc.wht_amount ?? 0) +
                            Number(doc.rounding_difference ?? 0)
                          ).toFixed(2),
                        ),
                      ).toLocaleString("th-TH", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })} ฿`}
                    />
                  </>
                ) : null}
              {depositSlips.map((slip) => (
                <AttachmentSheetViewer
                  key={slip.id}
                  fileUrl={slip.url}
                  storageTier={slip.tier}
                  nasPath={slip.nasPath}
                  title={`สลิปเงินมัดจำ · ${slip.docNo}`}
                  trigger={
                    <button
                      type="button"
                      className="mt-2 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50 text-sm font-semibold text-amber-900 transition hover:bg-amber-100"
                    >
                      <Eye className="size-4" />
                      ดูสลิปเงินมัดจำ ({slip.docNo})
                    </button>
                  }
                />
              ))}
              {showSlipViewer && !isSettlementDoc ? (
                <AttachmentSheetViewer
                  fileUrl={slipUrl}
                  storageTier={slipMeta.storage_tier}
                  nasPath={slipMeta.nas_path}
                  title={`สลิปโอนเงิน · ${doc.doc_no}`}
                  trigger={
                    <button
                      type="button"
                      className="mt-2 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 text-sm font-semibold text-blue-800 transition hover:bg-blue-100"
                    >
                      <Eye className="size-4" />
                      {depositSlips.length > 0
                        ? "ดูสลิปชำระส่วนที่เหลือ"
                        : "ดูสลิปโอนเงิน"}
                    </button>
                  }
                />
              ) : null}
            </CardContent>
          </Card>
        </div>

        {isReceiptDoc ? (
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                รายการเอกสารที่ตัดชำระ (Allocated Documents)
              </CardTitle>
              <CardDescription>
                {allocationsResult.data.length} รายการจาก document_allocations
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 sm:px-6">
              <AllocatedDocumentsTable
                rows={allocationsResult.data}
                detailBasePath="/sales"
                statusLabelMode="REC"
                error={allocationsResult.error}
              />
            </CardContent>
          </Card>
        ) : isSettlementDoc ? (
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                เอกสารต้นทางที่อ้างอิง (Source Deposit)
              </CardTitle>
              <CardDescription>
                {allocationsResult.data.length} รายการจาก document_allocations
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 sm:px-6">
              <AllocatedDocumentsTable
                rows={allocationsResult.data}
                detailBasePath="/sales"
                statusLabelMode="REC"
                error={allocationsResult.error}
              />
            </CardContent>
          </Card>
        ) : isDepositDoc ? (
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                ประวัติการใช้งานมัดจำ (Allocation History)
              </CardTitle>
              <CardDescription>
                {depositHistoryResult.data.length} รายการที่นำไปผูกใบสั่งขาย (SO) / ตัดชำระ (REC) / คืนเงิน
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 sm:px-6">
              <DepositAllocationHistoryTable
                rows={depositHistoryResult.data}
                receiptBasePath="/sales"
                invoiceBasePath="/sales"
                error={depositHistoryResult.error}
              />
            </CardContent>
          </Card>
        ) : (
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">รายการสินค้า</CardTitle>
              <CardDescription>
                {doc.items.filter((item) => !item.is_bundle_component).length} รายการ — แสดงแบบอ่านอย่างเดียว
              </CardDescription>
              <GoodsQtyBadge rows={doc.items} className="mt-2" />
            </CardHeader>
            <CardContent className="space-y-4 p-4 sm:p-6">
              {hasProductionWork ? (
                <SalesMockupCard url={mockupUrl} documentId={doc.id} />
              ) : null}
              {showKanbanDraftHint ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  กด «ยืนยันและออกเอกสาร (Confirm &amp; Issue)» ด้านบนเพื่อส่งงานเข้า Production Kanban
                </p>
              ) : null}
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50/80 hover:bg-slate-50/80">
                      {[
                        "รูปภาพ",
                        "#",
                        "SKU",
                        "รายละเอียด",
                        "จำนวน",
                        "หน่วย",
                        "ราคา/หน่วย",
                        "รวม",
                      ].map((heading) => (
                        <TableHead
                          key={heading}
                          className="px-4 text-xs font-semibold text-slate-500"
                        >
                          {heading}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {doc.items.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={8}
                          className="px-4 py-10 text-center text-sm text-slate-400"
                        >
                          ไม่มีรายการสินค้า
                        </TableCell>
                      </TableRow>
                    ) : (
                      doc.items.map((item) => {
                        const component = item.is_bundle_component === true;
                        const lineNo = component
                          ? ""
                          : doc.items
                              .filter((row) => !row.is_bundle_component)
                              .findIndex((row) => row.id === item.id) + 1;
                        return (
                        <TableRow key={item.id} className={component ? "bg-slate-50" : undefined}>
                          <TableCell className="px-3">
                            <LineItemProductThumb
                              imageUrl={item.image_url}
                              alt={item.sku ?? "สินค้า"}
                            />
                          </TableCell>
                          <TableCell className="px-4 text-xs tabular-nums text-slate-500">
                            {lineNo || ""}
                          </TableCell>
                          <TableCell className="px-4 font-mono text-xs font-semibold text-slate-800">
                            {component ? item.sku ?? "—" : item.sku ?? "—"}
                          </TableCell>
                          <TableCell className="max-w-[18rem] px-4 text-sm text-slate-700">
                            <span className={component ? "block pl-3 text-slate-500" : "line-clamp-3"}>
                              {component && !String(item.description ?? "").trim().startsWith("↳")
                                ? "↳ "
                                : ""}
                              {displayDocumentItemDescription(
                                item.description,
                                item.product_name,
                              )}
                              {lineDiscountPresentation(item).note
                                ? ` ${lineDiscountPresentation(item).note}`
                                : ""}
                            </span>
                            {!isSalesShippingServiceDescription(item.description) &&
                            (item.is_manufactured || item.is_service || item.is_service_item)
                              ? productionStatusBadge(
                                  item.production_status,
                                  item.production_job_no,
                                )
                              : null}
                            {!isSalesShippingServiceDescription(item.description) &&
                            (canSendKanban || showBatchMto) &&
                            (item.is_service === true ||
                              item.is_service_item === true ||
                              item.is_manufactured === true) ? (
                              <SoLineItemProductionActions
                                documentItemId={item.id}
                                docNo={doc.doc_no}
                                canSend
                                isService={
                                  item.is_service === true ||
                                  item.is_service_item === true
                                }
                                isManufactured={item.is_manufactured === true}
                                isSentToProduction={
                                  item.is_sent_to_production === true ||
                                  item.production_status === "IN_PRODUCTION" ||
                                  item.production_status === "COMPLETED"
                                }
                                mockupImageUrl={
                                  item.mockup_image_url || mockupUrl || null
                                }
                                productionJobNo={item.production_job_no}
                                className="mt-2"
                              />
                            ) : null}
                          </TableCell>
                          <TableCell className="px-4 text-right text-sm tabular-nums text-slate-700">
                            {item.qty}
                          </TableCell>
                          <TableCell className="px-4 text-xs text-slate-600">
                            {item.uom_used ?? "—"}
                          </TableCell>
                          <TableCell className="px-4 text-right text-sm tabular-nums text-slate-700">
                            {formatMoney(item.unit_price)}
                          </TableCell>
                          <TableCell className="px-4 text-right text-sm font-semibold tabular-nums text-slate-900">
                            {lineDiscountPresentation(item).label ? (
                              <div>
                                <div className="text-xs font-normal text-slate-400 line-through">
                                  {formatMoney(lineDiscountPresentation(item).gross)}
                                </div>
                                <div>
                                  {formatMoney(item.line_total)} (
                                  {lineDiscountPresentation(item).label})
                                </div>
                              </div>
                            ) : (
                              formatMoney(item.line_total)
                            )}
                          </TableCell>
                        </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}

        {soAmendCtx && soAmendCtx.history.length > 0 ? (
          <SoAmendmentAuditHistoryCard history={soAmendCtx.history} />
        ) : null}

        {isReceiptDoc ? (
          <ReferenceDocumentsSection
            documentId={doc.id}
            mode="REC"
            showWhtUpload={
              Number(doc.wht_amount ?? 0) > 0 ||
              allocationsResult.data.some((row) => row.wht_amount > 0)
            }
            whtAttachmentUrl={doc.wht_attachment_url}
            originalReceiptUrl={doc.original_receipt_url}
          />
        ) : null}

        <p className="text-center text-xs text-slate-400">
          ตัวอย่างสำหรับพิมพ์ — กด &quot;พิมพ์เอกสาร&quot; เพื่อสั่งพิมพ์เฉพาะแผ่นนี้
          {doc.doc_type === "ABB"
            ? "(ขนาดกระดาษสำหรับ ABB: A5 แนวตั้ง (A5 Portrait) — กระชับจบใน 1 ใบ)"
            : "(ขนาดกระดาษตามประเภทเอกสาร: A4 / A5 Landscape)"}
        </p>
      </div>

      {/* A4 print layout — preview on screen, sole content when printing */}
      {isReceiptDoc ? (
        <PrintPaymentReceiptTemplate
          document={doc}
          allocations={allocationsResult.data}
          mode="REC"
          className="mt-2 print:mt-0"
        />
      ) : isSettlementDoc ? (
        <PrintSettlementVoucherTemplate
          document={doc}
          allocations={allocationsResult.data}
          detailBasePath="/sales"
          className="mt-2 print:mt-0"
        />
      ) : (
        <PrintDocumentTemplate
          document={doc}
          className="mt-2 print:mt-0"
          followDocumentDefaults
        />
      )}
    </div>
  );
}
