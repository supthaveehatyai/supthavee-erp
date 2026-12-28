/**
 * Phase 4 — Document types (shared by Server Actions + UI).
 * Kept outside `"use server"` modules — Next.js only allows async function exports there.
 */

import {
  DOCUMENT_STATUSES,
  DOCUMENT_TYPES,
  SALES_CHANNELS,
} from "@/lib/constants/document";
import type { VatCalculationType } from "@/lib/utils/document-summary";

export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export type SalesChannel = (typeof SALES_CHANNELS)[number];
export type { VatCalculationType };

export type DocumentRow = {
  id: string;
  created_at: string;
  updated_at: string;
  doc_no: string;
  doc_type: DocumentType;
  status: DocumentStatus;
  doc_date: string;
  due_date: string | null;
  contact_id: string;
  contact_person_id: string | null;
  ref_doc_id: string | null;
  /** Source document id when created via convertDocument. */
  ref_document_id?: string | null;
  sub_total: number;
  discount_amount: number;
  tax_rate: number;
  tax_amount: number;
  wht_rate: number;
  wht_amount: number;
  grand_total: number;
  deposit_deducted: number;
  payment_status: string;
  notes: string | null;
  /** เหตุผลการยกเลิก / หมายเหตุ — `documents.remark` */
  remark?: string | null;
  attached_file_url: string | null;
  /** Bill image URL in `document_attachments` storage bucket. */
  attachment_url?: string | null;
  original_file_name: string | null;
  vat_type?: VatCalculationType;
  vat_rate?: number;
  total_amount?: number;
  net_before_vat?: number;
  vat_amount?: number;
  discount_text?: string | null;
  /** Phase 19 — ช่องทางขาย; NULL = ลูกค้า B2B ปกติ */
  sales_channel?: SalesChannel | null;
  /** เลขที่คำสั่งซื้อจากแพลตฟอร์ม E-Commerce */
  ecommerce_order_no?: string | null;
  /** ชื่อ-นามสกุลจริงของผู้ซื้อบนแพลตฟอร์ม (One-Time Customer) */
  ecommerce_buyer_name?: string | null;
  /** เลขพัสดุ / Tracking Number */
  tracking_no?: string | null;
  /** ที่อยู่ One-Time Customer (แทนที่อยู่ Master เมื่อมีค่า) */
  one_time_address?: string | null;
};

export type CustomerOption = {
  id: string;
  company_name: string;
  /** ชื่อเล่นลูกค้าหน้าร้าน เช่น พี่ก๊ก, พี่รัตน์ — `contacts.nickname` */
  nickname?: string | null;
  /** ลูกค้าปลีกหน้าร้านที่ใช้เป็นค่าเริ่มต้นของบิล ABB */
  is_walkin_default?: boolean | null;
};

export type ContactPersonOption = {
  id: string;
  contact_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  department_or_role: string | null;
  is_primary: boolean;
};

export type CreateDocumentInput = {
  doc_type: DocumentType;
  /** Optional — Server Auto-assign Dummy CPD เมื่อเป็น E-Commerce / Walk-in Cash */
  contact_id?: string | null;
  /** Optional — ผู้ติดต่อของลูกค้าที่เลือก */
  contact_person_id?: string | null;
  /** Phase 19 — ช่องทางขาย (default STORE) */
  sales_channel?: SalesChannel | null;
  ecommerce_order_no?: string | null;
  ecommerce_buyer_name?: string | null;
  tracking_no?: string | null;
  one_time_address?: string | null;
};

export type CreateDocumentResult = {
  data: DocumentRow | null;
  error: string | null;
};

/** Line payload for `createDraftDocument` — prices come from the sales UI. */
export type CreateDraftDocumentItemInput = {
  /** Null for a free-text service line (screen / embroidery / freight). */
  product_id: string | null;
  description?: string;
  qty: number;
  uom_used?: string;
  /** Selling price (may be edited by staff). */
  unit_price: number;
  /** Cost Snapshot at pick/save time. */
  unit_cost_price: number;
  discount_text?: string;
  discount_amount?: number;
  line_total: number;
  sort_order?: number;
  /** true เมื่อเป็นค่าบริการที่ไม่มี SKU สต็อก (`document_items.is_service_item`) */
  is_service_item?: boolean;
  /** แถวแม่ของชุดเซ็ต — ไม่ตัดสต็อก */
  bundle_kit_id?: string | null;
  is_bundle_header?: boolean;
  /** แถวลูกเสื้อ/กางเกงที่ตัดสต็อกจริง ราคาขายเป็น 0 */
  bundle_components?: SalesBundleComponentLine[];
};

export type SalesBundleComponentLine = {
  product_id: string;
  sku: string;
  description: string;
  qty: number;
  unit_cost_price: number;
};

export type CreateDraftDocumentInput = {
  doc_type: DocumentType;
  /** Optional — Server Auto-assign Dummy CPD เมื่อเป็น E-Commerce / Walk-in Cash */
  contact_id?: string | null;
  contact_person_id?: string | null;
  /** Optional ISO date `YYYY-MM-DD` — defaults to today. */
  doc_date?: string | null;
  /** Job name / customer PO / remark — maps to `documents.notes`. */
  notes?: string | null;
  /** อ้างอิงบิลเขียนมือ เช่น "เล่มที่ 21 เลขที่ 5" — `documents.handwritten_doc_ref` */
  handwritten_doc_ref?: string | null;
  /** เลขที่อ้างอิงสลิปโอนเงิน — `documents.reference_no` */
  reference_no?: string | null;
  items?: CreateDraftDocumentItemInput[];
  /** Bill discount text e.g. "10%" or "500". */
  discount_text?: string | null;
  vat_type?: VatCalculationType;
  vat_rate?: number;
  /** Precomputed summary from UI — server revalidates before insert. */
  total_amount?: number;
  discount_amount?: number;
  net_before_vat?: number;
  vat_amount?: number;
  grand_total?: number;
  /** Phase 19 — One-Time Customer (default sales_channel = STORE) */
  sales_channel?: SalesChannel | null;
  ecommerce_order_no?: string | null;
  ecommerce_buyer_name?: string | null;
  tracking_no?: string | null;
  one_time_address?: string | null;
  /** Mockup สกรีน/ปัก/ผลิต — `documents.attachment_url` และ `attached_file_url` */
  attachment_url?: string | null;
  /** ABB / CS_TAX — ช่องทางรับเงินและสลิป */
  payment_channel?: string | null;
  bank_account_id?: string | null;
  receiving_bank_label?: string | null;
  original_receipt_url?: string | null;
  /** ค่าขนส่งฝากส่งตามจริง ไม่เข้าฐาน VAT */
  shipping_fee?: number | null;
  shipping_method?: string | null;
  shipping_vat_mode?: string | null;
  shipping_tracking_no?: string | null;
  /** ค่าธรรมเนียม Shopee/Lazada หักจากยอดใบกำกับ — ไม่เข้าฐาน VAT */
  platform_fee_amount?: number;
};

export type CreateDraftDocumentResult = {
  data: {
    document_id: string;
    document_no: string;
  } | null;
  error: string | null;
};

export type UpdateDraftDocumentInput = {
  document_id: string;
  /** Optional — Server Auto-assign Dummy CPD เมื่อเป็น E-Commerce / Walk-in Cash */
  contact_id?: string | null;
  contact_person_id?: string | null;
  doc_date?: string | null;
  items?: CreateDraftDocumentItemInput[];
  discount_text?: string | null;
  vat_type?: VatCalculationType;
  vat_rate?: number;
  /** Remark / หมายเหตุ — maps to `documents.notes`. */
  notes?: string | null;
  /** อ้างอิงบิลเขียนมือ — `documents.handwritten_doc_ref` */
  handwritten_doc_ref?: string | null;
  /** เลขที่อ้างอิงสลิปโอนเงิน — `documents.reference_no` */
  reference_no?: string | null;
  total_amount?: number;
  discount_amount?: number;
  net_before_vat?: number;
  vat_amount?: number;
  grand_total?: number;
  /** Phase 19 — One-Time Customer (default sales_channel = STORE) */
  sales_channel?: SalesChannel | null;
  ecommerce_order_no?: string | null;
  ecommerce_buyer_name?: string | null;
  tracking_no?: string | null;
  one_time_address?: string | null;
  /** Mockup สกรีน/ปัก/ผลิต — `documents.attachment_url` และ `attached_file_url` */
  attachment_url?: string | null;
  /** ABB / CS_TAX — ช่องทางรับเงินและสลิป */
  payment_channel?: string | null;
  bank_account_id?: string | null;
  receiving_bank_label?: string | null;
  original_receipt_url?: string | null;
  /** ค่าขนส่งฝากส่งตามจริง ไม่เข้าฐาน VAT */
  shipping_fee?: number | null;
  shipping_method?: string | null;
  shipping_vat_mode?: string | null;
  shipping_tracking_no?: string | null;
  /** ค่าธรรมเนียม Shopee/Lazada หักจากยอดใบกำกับ — ไม่เข้าฐาน VAT */
  platform_fee_amount?: number;
};

export type UpdateDraftDocumentResult = {
  data: {
    document_id: string;
    document_no: string;
  } | null;
  error: string | null;
};

export type GenerateDocumentNumberResult = {
  data: string | null;
  error: string | null;
};

export type GetCustomersResult = {
  data: CustomerOption[];
  error: string | null;
};

export type GetContactPersonsResult = {
  data: ContactPersonOption[];
  error: string | null;
};

/** Product row returned by `searchProductsForSales` (includes Cost Snapshot fields). */
export type SalesProductSearchItem = {
  id: string;
  sku: string;
  /** Selling unit price — mapped from `products.retail_price`. */
  unit_price: number;
  /** Cost Snapshot source — `products.cost_price` (ต้นทุนก่อน VAT / TAS 2). */
  cost_price: number;
  /** ต้นทุนสุทธิก่อน VAT ที่ใช้คำนวณสต็อก ไม่ใช่ราคาหน้าบิล */
  base_net_cost_ex_vat?: number;
  /** ราคาซื้อต่อหน่วยตามหน้าบิลเมื่อโหมดรวม VAT */
  base_inc_vat_price?: number;
  /** products.last_invoice_unit_price — ราคาตามบิลที่จำไว้ ห้ามคูณ 1.07 ซ้ำ */
  last_invoice_unit_price?: number | null;
  last_invoice_vat_mode?: string | null;
  display_name: string;
  model_name: string | null;
  color_name: string | null;
  size_label: string | null;
  base_uom: string | null;
  /** Public URL จาก `product_models.image_url` (Visual Verification). */
  image_url: string | null;
  /** `products.tax_type`, falling back to `product_models.tax_type`. */
  tax_type?: string | null;
  /** `product_models.vendor_id` — ผู้ขายหลักของรุ่น */
  primary_vendor_id?: string | null;
  /** ทุนโรงงานหลักก่อน VAT สำหรับป้ายซื้อข้ามเจ้า */
  factory_net_cost_ex_vat?: number | null;
  /** `vendor_product_mapping.default_tax_type` ของผู้ขายในบิลปัจจุบัน */
  vendor_default_tax_type?: string | null;
  vendor_last_invoice_price?: number | null;
  vendor_last_vat_mode?: string | null;
  /** `product_models.is_service` — งานบริการ (ไม่ตัดสต็อก) */
  is_service: boolean;
  /** `product_models.is_manufactured` — สินค้าผลิตเอง (MTO) */
  is_manufactured?: boolean;
  /** `product_models.short_name` — ชื่อย่อสำหรับใบกำกับภาษี */
  short_name?: string | null;
  /** `product_models` → `mst_categories.category_name` */
  category_name?: string | null;
  /** `product_models.is_raw_material` — วัตถุดิบ (รับเข้าคลัง AP) */
  is_raw_material?: boolean;
};

export type SearchProductsForSalesResult = {
  data: SalesProductSearchItem[];
  error: string | null;
};

/** Client-side line item before `completeDocument`. */
export type SalesLineItem = {
  key: string;
  /** Null when the row is a service / custom charge, not a stock SKU. */
  product_id: string | null;
  sku: string;
  description: string;
  qty: number;
  uom_used: string;
  unit_price: number;
  cost_price: number;
  discount_text: string;
  discount_amount: number;
  line_total: number;
  /** Snapshot จาก product_models.image_url ตอนเลือกสินค้า */
  image_url: string | null;
  /** รายการบริการไม่มีรหัสสต็อก */
  is_service_item?: boolean;
  /** `product_models.is_service` */
  is_service?: boolean;
  /** `product_models.is_manufactured` */
  is_manufactured?: boolean;
  /** ราคาขายมาตรฐานตอนเลือก SKU — ใช้คืนราคาเมื่อกดแถมฟรีหลังตั้งราคาเป็น 0 */
  catalog_unit_price?: number;
  bundle_kit_id?: string | null;
  is_bundle_header?: boolean;
  bundle_components?: SalesBundleComponentLine[];
};

export type CompleteDocumentLineInput = {
  product_id: string;
  description?: string;
  qty: number;
  uom_used?: string;
  unit_price: number;
  discount_text?: string;
  discount_amount?: number;
  /** Line total after discount — trusted for header rollup this phase. */
  line_total: number;
  sort_order?: number;
};

export type CompleteDocumentInput = {
  document_id: string;
  items: CompleteDocumentLineInput[];
};

export type CompleteDocumentResult = {
  data: {
    document_id: string;
    doc_no: string;
    status: DocumentStatus;
    item_count: number;
    ledger_count: number;
    grand_total: number;
    pending_approval?: boolean;
    successMessage?: string;
  } | null;
  error: string | null;
};

export type DocumentDetailContact = {
  id: string;
  company_name: string;
  tax_id: string | null;
  address: string | null;
  phone: string | null;
  branch_code: string | null;
};

export type DocumentDetailContactPerson = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  department_or_role: string | null;
};

export type DocumentDetailItem = {
  id: string;
  product_id: string | null;
  item_nature?: string | null;
  description: string | null;
  qty: number;
  uom_used: string | null;
  unit_price: number;
  unit_cost_price: number;
  discount_text: string | null;
  discount_amount: number;
  line_total: number;
  sort_order: number;
  sku: string | null;
  product_name: string | null;
  /** จาก products → product_models.image_url */
  image_url: string | null;
  /** products.model_id → product_models.id */
  model_id: string | null;
  model_code: string | null;
  /** product_models.is_manufactured — สินค้าผลิตเอง (MTO) */
  is_manufactured: boolean;
  /** product_models.is_service — งานบริการ (สกรีน/ปัก) */
  is_service: boolean;
  /** product_models.short_name */
  model_short_name?: string | null;
  /** product_models → mst_categories.category_name */
  category_name?: string | null;
  /** document_items.is_service_item — บรรทัดค่าบริการที่ไม่มี SKU หรือ SKU บริการ */
  is_service_item?: boolean;
  /**
   * รูป Mockup รายบรรทัด (document_items.mockup_image_url)
   * bucket: production_attachments
   */
  mockup_image_url: string | null;
  /**
   * สถานะผลิตของรายการ (derive จาก production_jobs.ref_document_id
   * หรือ document_items.production_status ถ้ามี)
   */
  production_status: "NONE" | "IN_PRODUCTION" | "COMPLETED";
  /** document_items.is_sent_to_production — หรือ derive จาก production_status */
  is_sent_to_production: boolean;
  production_job_no: string | null;
  bundle_kit_id?: string | null;
  parent_item_id?: string | null;
  is_bundle_header?: boolean;
  is_bundle_component?: boolean;
};

/** Child document that references this row via `ref_document_id` (lineage). */
export type LinkedDepositReceipt = {
  id: string;
  doc_no: string;
  doc_date: string;
  grand_total: number;
  deposit_face_total?: number;
  allocation_id?: string | null;
  net_before_vat: number;
  vat_amount: number;
  status: string;
  original_receipt_url?: string | null;
};

export type DocumentLineageChild = {
  id: string;
  doc_no: string;
  doc_type: DocumentType;
  status: DocumentStatus;
};

export type DocumentDetail = {
  id: string;
  doc_no: string;
  doc_type: DocumentType;
  status: DocumentStatus;
  is_voided?: boolean | null;
  doc_date: string;
  due_date: string | null;
  contact_id: string;
  contact_person_id: string | null;
  /**
   * When set, this DRAFT is a Cancel & Replace clone.
   * Edit UI/server may only change customer/contact (not line items / amounts).
   */
  ref_document_id: string | null;
  /** เลขที่เอกสารต้นทางจาก `ref_document_id` */
  parent_doc_no?: string | null;
  parent_doc_date?: string | null;
  /** เลขบิลมือ เช่น เล่มที่ 21 เลขที่ 22 */
  handwritten_doc_ref?: string | null;
  sub_total: number;
  discount_amount: number;
  discount_text: string | null;
  tax_rate: number;
  tax_amount: number;
  grand_total: number;
  /**
   * Deposit Allocation — ยอดมัดจำที่ถูกนำไปหักในเอกสารนี้
   * (`documents.deposit_deducted`, DECIMAL NOT NULL DEFAULT 0).
   */
  deposit_deducted: number;
  /** ฐานภาษีของมัดจำที่หักในบิลนี้ */
  deposit_net_deducted?: number;
  /** VAT ของมัดจำที่หักในบิลนี้ */
  deposit_vat_deducted?: number;
  /** ใบ DEP_IN หลักที่นำไปหัก */
  deposit_doc_id?: string | null;
  /** ใบมัดจำที่ผูกกับบิลนี้หรือบิลต้นทาง */
  linked_deposits?: LinkedDepositReceipt[];
  /** Cumulative knock-off / cash paid — void blocked when > 0. */
  paid_amount: number;
  vat_type: VatCalculationType | null;
  vat_rate: number | null;
  total_amount: number | null;
  net_before_vat: number | null;
  vat_amount: number | null;
  /** Inbound freight (ค่าขนส่งต้นทาง) — included in sub_total before VAT. */
  freight_cost?: number | null;
  freight_tax_mode?: string | null;
  /** ค่าขนส่งปลายทาง — เข้าต้นทุนสินค้า แต่ไม่รวมหนี้ผู้ขาย */
  dest_freight_cost?: number | null;
  /** ค่าขนส่งฝากส่งของบิลขาย — ไม่เข้าฐาน VAT */
  shipping_fee?: number | null;
  /** ค่าธรรมเนียมแพลตฟอร์มที่หักก่อนเงินเข้ากระเป๋า (`documents.platform_fee_amount`) */
  platform_fee_amount?: number;
  shipping_method?: string | null;
  shipping_vat_mode?: string | null;
  shipping_tracking_no?: string | null;
  /** Phase 19 — ช่องทางขาย; NULL = ลูกค้า B2B ปกติ */
  sales_channel?: SalesChannel | null;
  ecommerce_order_no?: string | null;
  ecommerce_buyer_name?: string | null;
  tracking_no?: string | null;
  one_time_address?: string | null;
  wht_rate: number;
  wht_amount: number;
  /** Cash/transfer actually received after WHT (`documents.net_received_amount`). */
  net_received_amount: number;
  /** ส่วนต่างปิดยอดเมื่อรับเงินไม่ตรงยอดบิล (`documents.rounding_difference`). */
  rounding_difference?: number;
  /** วันที่รับเงินล่าสุดของเอกสารนี้ ใช้กันเลขที่เอกสารหลุดข้ามเดือน */
  last_payment_date?: string | null;
  /** `documents.wht_status` */
  wht_status: "NONE" | "PENDING_CERT" | "RECEIVED";
  payment_status: string;
  /** `documents.payment_channel` — COMPANY_BANK | CASH | OTHER_BANK */
  payment_channel?: string | null;
  bank_account_id?: string | null;
  receiving_bank_label?: string | null;
  is_swept_to_company?: boolean | null;
  swept_to_company_at?: string | null;
  swept_batch_ref?: string | null;
  notes: string | null;
  /**
   * `documents.remark` — CN ใช้เก็บเหตุผลการลดหนี้
   * เมื่อ `status = VOID` จะถูกประทับเหตุผลการยกเลิกทับ
   */
  remark: string | null;
  void_reason?: string | null;
  /** Vendor invoice / external reference — parsed from notes when no DB column. */
  reference_no: string | null;
  tax_invoice_status?: "TAX_READY" | "PENDING_TAX_INVOICE" | "CONSOLIDATED_CHILD" | null;
  attachment_url: string | null;
  attached_file_url: string | null;
  /** Scanned WHT certificate (REC). */
  wht_attachment_url: string | null;
  /** Scanned original vendor receipt / tax invoice (PAY). */
  original_receipt_url: string | null;
  /** รูปบิลที่อัปโหลดขึ้น procurement_bills */
  bill_attachment_urls?: string[];
  created_at: string;
  updated_at: string;
  contact: DocumentDetailContact | null;
  contact_person: DocumentDetailContactPerson | null;
  items: DocumentDetailItem[];
  /**
   * Documents that point at this one via `documents.ref_document_id`
   * (e.g. QT → INV_DO). Used to lock further conversion.
   */
  child_documents: DocumentLineageChild[];
};

export type GetDocumentByNoResult = {
  data: DocumentDetail | null;
  error: string | null;
};

export type IssueDocumentResult = {
  data: {
    document_id: string;
    document_no: string;
    status: DocumentStatus;
    ledger_count: number;
    pending_approval?: boolean;
    successMessage?: string;
  } | null;
  error: string | null;
};

export type VoidDocumentResult = {
  data: {
    document_id: string;
    document_no: string;
    status: DocumentStatus;
    reversed_ledger_count: number;
  } | null;
  error: string | null;
};

/** Single serializable payload for VOID — Next.js Server Actions drop extra args. */
export type VoidDocumentActionInput = {
  documentId: string;
  voidReason: string;
};

export type CloneDocumentToNewDraftResult = {
  data: {
    document_id: string;
    document_no: string;
    ref_document_id: string;
  } | null;
  error: string | null;
};

/** Repeat-order copy — no lineage (`ref_document_id` left null). */
export type DuplicateDocumentResult = {
  data: {
    document_id: string;
    document_no: string;
  } | null;
  error: string | null;
};

export type SalesDocumentListItem = {
  id: string;
  doc_no: string;
  doc_type: DocumentType;
  status: DocumentStatus;
  doc_date: string;
  created_at: string;
  grand_total: number;
  contact_id: string;
  customer_name: string | null;
  payment_status: string;
  /** True when this doc_no is already on a billing note. */
  is_billed: boolean;
  is_voided?: boolean | null;
  reference_no: string | null;
  handwritten_doc_ref: string | null;
};

export type SalesDocumentFilters = {
  search?: string;
  from?: string;
  to?: string;
  /** จำกัดประเภทบนหน้ารายการขาย เช่น QT หรือ TAX_INV+CS_TAX */
  docTypes?: string[];
  /** กรองสถานะรับเงิน ทั้งฐานข้อมูล ไม่ใช่เฉพาะหน้าที่แสดงอยู่ */
  paymentStatus?: "ALL" | "UNPAID" | "PAID" | "VOID" | "DRAFT";
  sortBy?: "doc_date" | "doc_no" | "grand_total" | "created_at";
  sortDir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

/** Shared list filters (sales + purchase) — same shape as URL search params. */
export type DocumentListFilters = SalesDocumentFilters;

export type GetSalesDocumentsResult = {
  data: SalesDocumentListItem[];
  error: string | null;
  totalCount?: number;
  unpaidCount?: number;
  draftCount?: number;
  page?: number;
  pageSize?: number;
};

export type PurchaseDocumentListItem = {
  id: string;
  doc_no: string;
  /** Vendor invoice / external reference — parsed from notes when no DB column. */
  reference_no: string | null;
  doc_type: DocumentType;
  status: DocumentStatus;
  doc_date: string;
  created_at: string;
  grand_total: number;
  net_before_vat?: number | null;
  vat_amount?: number | null;
  contact_id: string;
  vendor_name: string | null;
  bill_attachment_urls?: string[];
  tax_invoice_status?: "TAX_READY" | "PENDING_TAX_INVOICE" | "CONSOLIDATED_CHILD" | null;
  tax_invoice_no?: string | null;
  accounting_tax_tier?: string | null;
};

export type GetPurchaseDocumentsResult = {
  data: PurchaseDocumentListItem[];
  error: string | null;
};

export type ConvertTargetDocType = "SO" | "INV_DO" | "TAX_INV" | "CS_TAX" | "ABB";

export type ConvertDocumentResult = {
  data: {
    document_id: string;
    doc_no: string;
    doc_type: ConvertTargetDocType;
  } | null;
  error: string | null;
};

export type UploadDocumentImageResult = {
  data: {
    url: string;
    path: string;
  } | null;
  error: string | null;
};

export type DeleteDraftDocumentResult = {
  success: boolean;
  docNo: string | null;
  error: string | null;
};
