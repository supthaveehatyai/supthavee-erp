import type { Metadata } from "next";
import { loadVoidedPurchaseClone } from "@/lib/actions/purchase-document-control";
import { getLinePaymentSlipDraftByIdAction } from "@/lib/actions/holding-line-commands";
import type { PurchaseCloneDraft } from "@/types/purchase-document-control";
import { getActiveVendors } from "@/lib/actions/mapping";
import { getPurchaseUoms } from "@/lib/actions/uom-actions";
import { getActiveCarriers } from "@/lib/actions/carrier-actions";
import { getSystemSettings } from "@/lib/actions/settings";
import { toPrintCompanyProfile } from "@/lib/print/company-profile";
import ManualReceiptWorkspace from "./manual-receipt-workspace";
import {
  GOODS_RECEIPT_TABS,
  PageModeTabs,
} from "@/components/shared/page-mode-tabs";

export const metadata: Metadata = {
  title: "รับสินค้าเข้าคลัง (Manual) | Purchases",
  description: "กรอกข้อมูลรับสินค้าเข้าคลังเอง โดยไม่ผ่าน OCR",
};

/**
 * Server Component — loads vendors via Service Role, then Client workspace.
 */
export default async function ManualGoodsReceiptPage({
  searchParams,
}: {
  searchParams: Promise<{ clone?: string; clone_from?: string; slip_draft?: string }>;
}) {
  const params = await searchParams;
  const cloneNo = params.clone_from?.trim() || params.clone?.trim() || "";
  const slipId = params.slip_draft?.trim() || "";
  const [vendorsResult, uomResult, carrierResult, settingsResult, cloneResult] =
    await Promise.all([
    getActiveVendors(),
    getPurchaseUoms(),
    getActiveCarriers(),
    getSystemSettings(),
    cloneNo
      ? loadVoidedPurchaseClone(cloneNo)
      : Promise.resolve({ data: null, error: null }),
  ]);
  const company = toPrintCompanyProfile(
    settingsResult.success ? settingsResult.data : null,
  );
  const slip = slipId ? await getLinePaymentSlipDraftByIdAction(slipId) : { data: null, error: null };
  const slipDraft = slip.data?.status === "DRAFT_PENDING_BILL" ? slip.data : null;
  const slipClone: PurchaseCloneDraft | null = slipDraft
    ? {
        sourceDocNo: slipDraft.draft_no,
        vendorId: slipDraft.matched_contact_id || "",
        docDate: slipDraft.transfer_date || "",
        documentRef: "",
        docType: "AP_TAX",
        vatType: "NONE",
        discountText: "",
        freightCost: 0,
        freightTaxMode: "INCLUDED",
        destFreightCost: 0,
        lines: [],
        billUrls: slipDraft.slip_image_urls,
      }
    : null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      <PageModeTabs
        tabs={GOODS_RECEIPT_TABS}
        activeKey="manual"
        ariaLabel="รับสินค้าเข้าคลัง"
      />
      <ManualReceiptWorkspace
      vendors={vendorsResult.data}
      vendorsError={vendorsResult.error}
      purchaseUoms={uomResult.data}
      initialCarriers={carrierResult.data}
      company={company}
      cloneDraft={cloneResult.data ?? slipClone}
      cloneError={cloneResult.error}
      slipDraftId={slipDraft?.id ?? null}
      slipBar={slipDraft}
    />
    </div>
  );
}
