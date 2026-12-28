import type { Metadata } from "next";
import { getActiveVendors } from "@/lib/actions/mapping";
import { getPurchaseUoms } from "@/lib/actions/uom-actions";
import { getActiveCarriers } from "@/lib/actions/carrier-actions";
import GoodsReceiptUI from "./GoodsReceiptUI";
import { getLinePaymentSlipDraftByIdAction } from "@/lib/actions/holding-line-commands";
import { ActiveLineSlipDraftBar, LineSlipDraftsInbox } from "@/components/procurement/line-slip-drafts-inbox";
import {
  GOODS_RECEIPT_TABS,
  PageModeTabs,
} from "@/components/shared/page-mode-tabs";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export const metadata: Metadata = {
  title: "Smart Goods Receipt | รับสินค้าอัจฉริยะ",
  description:
    "จับคู่รายการจาก OCR กับ vendor_product_mapping เพื่อรับสินค้าเข้าคลัง — Server Actions only",
};

export default async function GoodsReceiptPage({
  searchParams,
}: {
  searchParams: Promise<{ slip_draft?: string }>;
}) {
  const params = await searchParams;
  const slipId = params.slip_draft?.trim() || "";
  const [vendorsResult, uomResult, carrierResult, slip] = await Promise.all([
    getActiveVendors(),
    getPurchaseUoms(),
    getActiveCarriers(),
    slipId ? getLinePaymentSlipDraftByIdAction(slipId) : Promise.resolve({ data: null, error: null }),
  ]);
  const slipDraft = slip.data?.status === "DRAFT_PENDING_BILL" ? slip.data : null;

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-5">
      <PageModeTabs
        tabs={GOODS_RECEIPT_TABS}
        activeKey="ocr"
        ariaLabel="รับสินค้าเข้าคลัง"
      />
      {slipDraft ? <ActiveLineSlipDraftBar draft={slipDraft} /> : <LineSlipDraftsInbox workspace="supthavee" />}
      <GoodsReceiptUI
      initialVendors={vendorsResult.data}
      initialVendorsError={vendorsResult.error}
      purchaseUoms={uomResult.data}
      initialCarriers={carrierResult.data}
      initialVendorId={slipDraft?.matched_contact_id || undefined}
      initialSlipDraft={slipDraft ? { id: slipDraft.id, urls: slipDraft.slip_image_urls } : null}
    />
    </div>
  );
}
