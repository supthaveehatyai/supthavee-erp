/**
 * Mobile storefront retail POS types.
 * Keep outside `"use server"` modules. Never include cost_price.
 */

export type MobilePosQrAccount = {
  id: string;
  bankName: string;
  accountNo: string;
  accountName: string;
  qrImageUrl: string | null;
  qrLabel: string | null;
  promptPayNote: string | null;
};

export type MobilePosSkuOption = {
  productId: string;
  sku: string;
  name: string;
  colorCode: string;
  colorName: string;
  sizeCode: string;
  sizeLabel: string;
  sortOrder: number;
  retailPrice: number;
  baseUom: string;
  physicalStock: number;
  committedStock: number;
  pendingMobileDraftQty: number;
  availableStock: number;
};

export type MobilePosModelDetail = {
  modelId: string;
  modelCode: string;
  modelName: string;
  shortName: string | null;
  categoryName: string | null;
  imageUrl: string | null;
  skus: MobilePosSkuOption[];
};

export type MobilePosCartItem = {
  productId: string;
  sku: string;
  modelName: string;
  colorName: string;
  sizeLabel: string;
  unitPrice: number;
  qty: number;
  baseUom: string;
  imageUrl: string | null;
  availableStock: number;
};

export type MobilePosMetaAttachment = {
  kind: "MOBILE_POS_META";
  source: "MOBILE_POS";
  staff_user_id: string;
  staff_name: string;
  captured_at_iso: string;
  transfer_time_hhmm: string | null;
  slip_amount: number | null;
  sender_bank: string | null;
  sender_account_masked: string | null;
  sender_name: string | null;
  no_slip_confirmed: boolean;
};

export type MobilePosDraftQueueItem = {
  id: string;
  draftNo: string;
  docDate: string;
  createdAt: string;
  isFromPreviousDay: boolean;
  staffName: string;
  paymentChannel: "CASH" | "COMPANY_BANK";
  receivingBankLabel: string | null;
  subtotal: number;
  discountText: string | null;
  discountAmount: number;
  netBeforeVat: number;
  vatAmount: number;
  grandTotal: number;
  slipUrl: string | null;
  referenceNo: string | null;
  notes: string | null;
  itemCount: number;
  totalPieceQty: number;
  itemsSummary: string;
  meta: MobilePosMetaAttachment | null;
};

export type MobilePosModelCard = {
  id: string;
  modelCode: string;
  modelName: string;
  shortName: string | null;
  imageUrl: string | null;
};

export type MobilePosTodayBill = {
  id: string;
  draftNo: string;
  status: string;
  createdAt: string;
  paymentChannel: "CASH" | "COMPANY_BANK";
  grandTotal: number;
  itemCount: number;
  totalPieceQty: number;
  itemsSummary: string;
};

export type MobilePosBootstrap = {
  staffName: string;
  qrAccount: MobilePosQrAccount | null;
  models: MobilePosModelCard[];
  todayBills: MobilePosTodayBill[];
};

export type MobilePosPendingQueue = {
  drafts: MobilePosDraftQueueItem[];
  cashTotal: number;
  cashCount: number;
  qrTotal: number;
  qrCount: number;
  hasPreviousDay: boolean;
};
