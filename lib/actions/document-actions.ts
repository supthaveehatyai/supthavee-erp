"use server";

/**
 * Phase 4 — Document Engine Server Actions.
 *
 * Next.js rule: a `"use server"` file may ONLY export async functions.
 * Types / constants live in `types/document.ts` and `lib/constants/document.ts`.
 *
 * Zero Client-Side Fetching: Service Role admin client only.
 */

import {
  ABB_FULL_TAX_VOID_REASON,
  CONVERT_TARGET_DOC_TYPES,
  CONVERTIBLE_SOURCE_DOC_TYPES,
  INV_DO_CONVERT_TARGETS,
  QT_CONVERT_TARGETS,
  SO_CONVERT_TARGETS,
  DOCUMENT_TYPE_PREFIX,
  DOCUMENT_TYPES,
  INVENTORY_DOC_TYPES,
  PURCHASE_DOC_TYPES,
  SALES_DOC_TYPES,
  STOCK_OUT_DOC_TYPES,
  formatRetailWalkInCustomerName,
  isFinanceHeaderOnlyDocType,
  isSalesChannel,
  isSalesTradingDocType,
  resolveInitialPaymentStatus,
  resolveIssuedDocumentStatus,
} from "@/lib/constants/document";
import { billUrlsFromNotes, splitBillNotes } from "@/lib/procurement/bill-notes";
import { isCancelAndReplaceDraft } from "@/lib/utils/cancel-replace-draft";
import { revalidatePath } from "next/cache";
import { logAuditTrail } from "@/lib/supabase/auditService";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { getSystemSettings } from "@/lib/actions/settings";
import { getCurrentAuthUser, requireSessionUserId } from "@/lib/auth/current-user";
import { canAccessReportCenter } from "@/lib/auth/module-access";
import { paymentChannelFields } from "@/lib/actions/finance/receipt-sweep-actions";
import {
  CASH_RECEIPT_LABEL,
  normalizeActiveBankAccount,
  type ActiveBankAccount,
} from "@/lib/finance/payment-channel";
import {
  assertStockOutAvailability,
  excludeServiceLines,
  loadServiceProductIdSet,
} from "@/lib/inventory/stock-availability";
import {
  calculateDocumentSummary,
  isVatCalculationType,
  parseBillDiscountAmount,
  salesPayableTotals,
  type VatCalculationType,
} from "@/lib/utils/document-summary";
import {
  SALES_SHIPPING_LINE_DESCRIPTION,
  SALES_SHIPPING_LINE_UOM,
  isSalesShippingServiceDescription,
  normalizeSalesShipping,
  type SalesShippingFields,
} from "@/lib/utils/sales-shipping";
import {
  generateDraftDocumentNo,
  isTemporaryDraftDocNo,
} from "@/lib/utils/draft-document-no";
import {
  approvalStatusFields,
  buildIssueSuccessMessage,
  isPendingApprovalStatus,
} from "@/lib/approval/approval-rules";
import { revalidateApprovalCenterIfPending } from "@/lib/approval/revalidate-approval";
import { resolveOneTimeCustomerContactId } from "@/lib/sales/resolve-one-time-contact";
import {
  ecommerceFieldsFromSource,
  parseSalesDocumentDraftHeader,
} from "@/lib/validations/sales-document";
import type {
  CompleteDocumentInput,
  CompleteDocumentResult,
  ContactPersonOption,
  ConvertDocumentResult,
  ConvertTargetDocType,
  CreateDocumentInput,
  CreateDocumentResult,
  CreateDraftDocumentItemInput,
  CreateDraftDocumentInput,
  CreateDraftDocumentResult,
  CustomerOption,
  DocumentDetail,
  DocumentDetailItem,
  DocumentListFilters,
  DocumentRow,
  DocumentStatus,
  DocumentType,
  GenerateDocumentNumberResult,
  GetContactPersonsResult,
  GetCustomersResult,
  GetDocumentByNoResult,
  GetPurchaseDocumentsResult,
  GetSalesDocumentsResult,
  CloneDocumentToNewDraftResult,
  DocumentLineageChild,
  LinkedDepositReceipt,
  DuplicateDocumentResult,
  IssueDocumentResult,
  PurchaseDocumentListItem,
  SalesChannel,
  SalesDocumentListItem,
  SalesProductSearchItem,
  SearchProductsForSalesResult,
  UpdateDraftDocumentInput,
  UpdateDraftDocumentResult,
  UploadDocumentImageResult,
  VoidDocumentActionInput,
  VoidDocumentResult,
} from "@/types/document";

const DOCUMENT_ATTACHMENTS_BUCKET = "document_attachments";
const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

/**
 * Phase 6 — fire-and-forget audit write.
 * Never awaited on the critical path so ISSUE/VOID transactions are not blocked.
 * Actor UUID is resolved inside `logAuditTrail` via server-side auth.getUser().
 */
type DocumentAuditEvent =
  | "CREATE"
  | "UPDATE"
  | "ISSUE"
  | "VOID"
  | "DELETE"
  | "CONVERT"
  | "DUPLICATE"
  | "CLONE"
  | "COMPLETE";

function resolveDocumentAuditAction(
  event: DocumentAuditEvent,
): "INSERT" | "UPDATE" | "DELETE" {
  if (event === "DELETE") return "DELETE";
  if (
    event === "CREATE" ||
    event === "CONVERT" ||
    event === "DUPLICATE" ||
    event === "CLONE"
  ) {
    return "INSERT";
  }
  return "UPDATE";
}

function fireDocumentAuditLog(params: {
  recordId: string;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  /** Business event for change details — never used as the actor display name */
  auditEvent: DocumentAuditEvent;
}): void {
  void (async () => {
    const newDataWithEvent: Record<string, unknown> = {
      ...(params.newData ?? {}),
      audit_event: params.auditEvent,
    };

    const result = await logAuditTrail(
      "documents",
      params.recordId,
      resolveDocumentAuditAction(params.auditEvent),
      params.oldData,
      newDataWithEvent,
    );

    if (!result.success) {
      console.error(
        "[fireDocumentAuditLog]",
        params.auditEvent,
        result.error,
      );
    }
  })();
}

function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as readonly string[]).includes(value);
}

function isStockOutDocType(value: DocumentType): boolean {
  return (STOCK_OUT_DOC_TYPES as readonly string[]).includes(value);
}

function isConvertTargetDocType(value: string): value is ConvertTargetDocType {
  return (CONVERT_TARGET_DOC_TYPES as readonly string[]).includes(value);
}

type ProductCostRow = {
  id: string;
  sku: string;
  name: string;
  cost_price: number | string | null;
  base_uom: string | null;
};

/**
 * Auto-running document number via Postgres RPC `generate_document_no`
 * (EXCLUSIVE lock — race-safe): `{PREFIX}-{YYMM}-{XXXX}`
 * Example: TAX_INV → `INV-2607-0001`
 */
export async function generateDocumentNumber(
  docType: DocumentType,
  docDate?: string | null,
): Promise<GenerateDocumentNumberResult> {
  try {
    if (!isDocumentType(docType)) {
      return { data: null, error: `ประเภทเอกสารไม่ถูกต้อง: ${docType}` };
    }

    const prefix = DOCUMENT_TYPE_PREFIX[docType];
    const dateIso =
      typeof docDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(docDate.trim())
        ? docDate.trim()
        : new Date().toISOString().slice(0, 10);

    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase.rpc("generate_document_no", {
      p_doc_type: prefix,
      p_doc_date: dateIso,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    const docNo = typeof data === "string" ? data : null;
    if (!docNo) {
      return {
        data: null,
        error: "RPC generate_document_no ไม่คืนเลขที่เอกสาร",
      };
    }

    return { data: docNo, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "สร้างเลขที่เอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Phase 19 CPD — resolve Dummy Contact then verify Master Data + contact person.
 * Internal helper (not exported — `"use server"` files may only export async fns for the public API;
 * this stays module-private).
 */
async function resolveValidatedSalesContact(input: {
  contactId?: string | null;
  contactPersonId?: string | null;
  docType: string;
  salesChannel: SalesChannel;
}): Promise<
  | { ok: true; contactId: string; contactPersonId: string | null }
  | { ok: false; error: string }
> {
  const resolved = await resolveOneTimeCustomerContactId({
    contactId: input.contactId,
    salesChannel: input.salesChannel,
    docType: input.docType,
  });
  if (!resolved.ok) return resolved;

  const supabase = createSupabaseServerClient();
  const { data: contact, error: contactError } = await supabase
    .from("contacts")
    .select("id")
    .eq("id", resolved.contactId)
    .eq("is_active", true)
    .maybeSingle();

  if (contactError) {
    return { ok: false, error: contactError.message };
  }
  if (!contact) {
    return { ok: false, error: "ไม่พบคู่ค้าที่เลือก หรือถูกปิดใช้งาน" };
  }

  const contactPersonId = resolved.assignedDummy
    ? null
    : input.contactPersonId?.trim() || null;

  if (contactPersonId) {
    const { data: person, error: personError } = await supabase
      .from("contact_persons")
      .select("id, contact_id")
      .eq("id", contactPersonId)
      .eq("contact_id", resolved.contactId)
      .maybeSingle();

    if (personError) {
      return { ok: false, error: personError.message };
    }
    if (!person) {
      return {
        ok: false,
        error: "ผู้ติดต่อที่เลือกไม่ตรงกับลูกค้ารายนี้",
      };
    }
  }

  return {
    ok: true,
    contactId: resolved.contactId,
    contactPersonId,
  };
}

function validateSalesDraftLine(
  item: { product_id?: string | null; description?: string | null; qty: number; unit_price: number },
  index: number,
): string | null {
  const productId = item.product_id?.trim() ?? "";
  if (!productId && !item.description?.trim()) {
    return `รายการที่ ${index + 1}: กรุณาระบุรายละเอียดรายการบริการ`;
  }
  if (!Number.isFinite(item.qty) || item.qty <= 0) {
    return `รายการที่ ${index + 1}: จำนวนต้องมากกว่า 0`;
  }
  if (!Number.isFinite(item.unit_price) || item.unit_price < 0) {
    return `รายการที่ ${index + 1}: ราคาต่อหน่วยไม่ถูกต้อง`;
  }
  return null;
}

function mapSalesDraftLine(
  item: {
    product_id?: string | null;
    description?: string | null;
    qty: number;
    uom_used?: string | null;
    unit_price: number;
    unit_cost_price?: number | null;
    discount_text?: string | null;
    discount_amount?: number | null;
    line_total: number;
    sort_order?: number;
    is_service_item?: boolean;
    is_bundle_header?: boolean;
  },
  index: number,
  lookup: {
    costByProductId: Map<string, number>;
    nameByProductId: Map<string, string>;
    uomByProductId: Map<string, string>;
  },
) {
  const productId = item.product_id?.trim() ?? "";
  const snapshotCost = productId && lookup.costByProductId.has(productId)
    ? lookup.costByProductId.get(productId)!
    : Number(item.unit_cost_price ?? 0);
  const discountAmount = Number(item.discount_amount ?? 0);
  const lineTotal = Number(item.line_total);
  return {
    product_id: productId || null,
    description: (
      item.description?.trim() ||
      (productId ? lookup.nameByProductId.get(productId) : "") ||
      ""
    ).slice(0, 255),
    qty: item.qty,
    uom_used:
      item.uom_used?.trim() ||
      (productId ? lookup.uomByProductId.get(productId) : "") ||
      (productId ? "ตัว" : "งาน"),
    unit_price: item.unit_price,
    unit_cost_price: Number.isFinite(snapshotCost) ? snapshotCost : 0,
    discount_text: item.discount_text?.trim() || null,
    discount_amount: Number.isFinite(discountAmount) ? discountAmount : 0,
    line_total: Number.isFinite(lineTotal) ? lineTotal : 0,
    sort_order: item.sort_order ?? index,
    is_service_item: item.is_bundle_header === true
      ? false
      : !productId || item.is_service_item === true,
  };
}

function collectDraftProductIds(items: CreateDraftDocumentItemInput[]): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    const productId = item.product_id?.trim() ?? "";
    if (productId) ids.add(productId);
    for (const component of item.bundle_components ?? []) {
      const childId = component.product_id?.trim() ?? "";
      if (childId) ids.add(childId);
    }
  }
  return [...ids];
}

type ExpandedDraftRow = ReturnType<typeof mapSalesDraftLine> & {
  id?: string;
  document_id?: string;
  mockup_image_url?: string | null;
  is_bundle_header?: boolean;
  is_bundle_component?: boolean;
  bundle_kit_id?: string | null;
  parent_item_id?: string | null;
};

function expandSalesDraftItems(
  items: CreateDraftDocumentItemInput[],
  lookup: {
    costByProductId: Map<string, number>;
    nameByProductId: Map<string, string>;
    uomByProductId: Map<string, string>;
  },
): { rows: ExpandedDraftRow[]; error: string | null } {
  const rows: ExpandedDraftRow[] = [];
  let sort = 0;
  for (const [index, item] of items.entries()) {
    if (item.is_bundle_header === true) {
      const components = item.bundle_components ?? [];
      if (components.length === 0) {
        return { rows: [], error: `รายการที่ ${index + 1}: ชุดเซ็ตไม่มีรายการเสื้อหรือกางเกง` };
      }
      const headerId = crypto.randomUUID();
      const header = mapSalesDraftLine(
        { ...item, is_service_item: false, uom_used: "ชุด" },
        sort,
        lookup,
      );
      rows.push({
        ...header,
        id: headerId,
        uom_used: "ชุด",
        is_service_item: false,
        is_bundle_header: true,
        is_bundle_component: false,
        bundle_kit_id: item.bundle_kit_id ?? null,
        parent_item_id: null,
        sort_order: sort,
      });
      sort += 1;
      for (const component of components) {
        const productId = component.product_id?.trim() ?? "";
        const qty = Number(component.qty);
        if (!productId || !Number.isFinite(qty) || qty <= 0) {
          return { rows: [], error: `รายการที่ ${index + 1}: ชิ้นส่วนในชุดเซ็ตไม่ครบ` };
        }
        const snapshotCost = lookup.costByProductId.has(productId)
          ? lookup.costByProductId.get(productId)!
          : Number(component.unit_cost_price ?? 0);
        rows.push({
          id: crypto.randomUUID(),
          product_id: productId,
          description: (
            component.description?.trim() ||
            lookup.nameByProductId.get(productId) ||
            component.sku
          ).slice(0, 255),
          qty,
          uom_used: lookup.uomByProductId.get(productId) || "ตัว",
          unit_price: 0,
          unit_cost_price: Number.isFinite(snapshotCost) ? snapshotCost : 0,
          discount_text: null,
          discount_amount: 0,
          line_total: 0,
          sort_order: sort,
          is_service_item: false,
          is_bundle_header: false,
          is_bundle_component: true,
          bundle_kit_id: item.bundle_kit_id ?? null,
          parent_item_id: headerId,
        });
        sort += 1;
      }
      continue;
    }
    rows.push(mapSalesDraftLine(item, sort, lookup));
    sort += 1;
  }
  return { rows, error: null };
}

async function insertSalesDocumentItems(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  rows: ExpandedDraftRow[],
): Promise<string | null> {
  const optionalKeys = [
    "bundle_kit_id",
    "parent_item_id",
    "is_bundle_header",
    "is_bundle_component",
    "mockup_image_url",
  ] as const;
  async function insertBatch(batch: ExpandedDraftRow[]) {
    if (batch.length === 0) return null;
    let current = batch;
    for (let attempt = 0; attempt < optionalKeys.length + 1; attempt += 1) {
      const result = await supabase.from("document_items").insert(current as never);
      if (!result.error) return null;
      const message = result.error.message ?? "";
      const missing = optionalKeys.filter((key) => message.includes(key));
      if (missing.length === 0) return message;
      current = current.map((row) => {
        const next = { ...row };
        for (const key of missing) delete next[key];
        return next;
      });
    }
    return "บันทึกรายการสินค้าไม่สำเร็จ";
  }

  const parents = rows.filter((row) => !row.parent_item_id);
  const children = rows.filter((row) => row.parent_item_id);
  const parentError = await insertBatch(parents);
  if (parentError) return parentError;
  return insertBatch(children);
}

type CopiedDocumentItem = {
  id?: string | null;
  product_id?: string | null;
  description?: string | null;
  qty?: number | string | null;
  uom_used?: string | null;
  unit_price?: number | string | null;
  unit_cost_price?: number | string | null;
  discount_text?: string | null;
  discount_amount?: number | string | null;
  line_total?: number | string | null;
  sort_order?: number | null;
  is_service_item?: boolean | null;
  mockup_image_url?: string | null;
  bundle_kit_id?: string | null;
  parent_item_id?: string | null;
  is_bundle_header?: boolean | null;
  is_bundle_component?: boolean | null;
};

type CopySourceDocument = {
  id: string;
  doc_no?: string | null;
  doc_type?: string | null;
  status?: string | null;
  doc_date?: string | null;
  due_date?: string | null;
  contact_id?: string | null;
  contact_person_id?: string | null;
  ref_document_id?: string | null;
  sub_total?: number | string | null;
  discount_amount?: number | string | null;
  discount_text?: string | null;
  tax_rate?: number | string | null;
  tax_amount?: number | string | null;
  wht_rate?: number | string | null;
  wht_amount?: number | string | null;
  grand_total?: number | string | null;
  deposit_deducted?: number | string | null;
  deposit_net_deducted?: number | string | null;
  deposit_vat_deducted?: number | string | null;
  deposit_doc_id?: string | null;
  vat_type?: string | null;
  vat_rate?: number | string | null;
  total_amount?: number | string | null;
  net_before_vat?: number | string | null;
  vat_amount?: number | string | null;
  notes?: string | null;
  sales_channel?: string | null;
  ecommerce_order_no?: string | null;
  ecommerce_buyer_name?: string | null;
  tracking_no?: string | null;
  one_time_address?: string | null;
  document_items?: CopiedDocumentItem[] | null;
};

const COPIED_ITEM_SELECT = `document_items!document_items_document_id_fkey (
          id,
          product_id,
          description,
          qty,
          uom_used,
          unit_price,
          unit_cost_price,
          discount_text,
          discount_amount,
          line_total,
          sort_order,
          is_service_item,
          mockup_image_url,
          bundle_kit_id,
          parent_item_id,
          is_bundle_header,
          is_bundle_component
        )`;

const COPIED_ITEM_SELECT_LEGACY = `document_items!document_items_document_id_fkey (
          product_id,
          description,
          qty,
          uom_used,
          unit_price,
          unit_cost_price,
          discount_text,
          discount_amount,
          line_total,
          sort_order
        )`;

async function loadCopySourceDocument(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  id: string,
  selectSql: string,
): Promise<{
  data: CopySourceDocument | null;
  error: { message: string; code?: string } | null;
}> {
  const run = async (sql: string) => {
    const result = await supabase.from("documents").select(sql).eq("id", id).maybeSingle();
    return {
      data:
        result.data && typeof result.data === "object"
          ? (result.data as CopySourceDocument)
          : null,
      error: result.error
        ? { message: result.error.message, code: result.error.code }
        : null,
    };
  };
  const first = await run(selectSql);
  if (
    !first.error ||
    !isMissingCopiedItemColumn(first.error) ||
    !selectSql.includes(COPIED_ITEM_SELECT)
  ) {
    return first;
  }
  return run(selectSql.replace(COPIED_ITEM_SELECT, COPIED_ITEM_SELECT_LEGACY));
}

function isMissingCopiedItemColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /is_service_item|mockup_image_url|bundle_kit_id|parent_item_id|is_bundle_/i.test(message)
  );
}

/**
 * คัดลอกรายการไปเอกสารใหม่ พร้อม UUID ใหม่ของแถวแม่ชุดเซ็ต
 * และชี้ parent_item_id ของแถวลูกไปที่แถวแม่ในเอกสารปลายทาง
 */
function copySalesDocumentItems(
  documentId: string,
  sourceItems: unknown,
): ExpandedDraftRow[] {
  const items = Array.isArray(sourceItems) ? (sourceItems as CopiedDocumentItem[]) : [];
  const nextIdByOldId = new Map<string, string>();
  for (const item of items) {
    const oldId = String(item.id ?? "").trim();
    if (oldId) nextIdByOldId.set(oldId, crypto.randomUUID());
  }

  return items.map((item, index) => {
    const oldId = String(item.id ?? "").trim();
    const oldParentId = String(item.parent_item_id ?? "").trim();
    const newHeaderId = oldId ? nextIdByOldId.get(oldId) ?? null : null;
    const remappedParentId = oldParentId ? nextIdByOldId.get(oldParentId) ?? null : null;
    const productId = String(item.product_id ?? "").trim() || null;
    return {
      id: newHeaderId ?? crypto.randomUUID(),
      document_id: documentId,
      product_id: productId,
      description: String(item.description ?? "").slice(0, 255),
      qty: Number(item.qty ?? 0),
      uom_used: String(item.uom_used ?? "").trim() || (productId ? "ตัว" : "งาน"),
      unit_price: Number(item.unit_price ?? 0),
      unit_cost_price: Number(item.unit_cost_price ?? 0),
      discount_text: item.discount_text ?? null,
      discount_amount: Number(item.discount_amount ?? 0),
      line_total: Number(item.line_total ?? 0),
      sort_order: typeof item.sort_order === "number" ? item.sort_order : index,
      is_service_item: item.is_service_item === true,
      mockup_image_url: item.mockup_image_url ?? null,
      bundle_kit_id: item.bundle_kit_id ?? null,
      parent_item_id: remappedParentId,
      is_bundle_header: item.is_bundle_header === true,
      is_bundle_component: item.is_bundle_component === true,
    };
  });
}

function appendShippingServiceLine(
  rows: ExpandedDraftRow[],
  shipping: SalesShippingFields,
): ExpandedDraftRow[] {
  if (!(shipping.shipping_fee > 0) || rows.some((row) => isSalesShippingServiceDescription(row.description))) {
    return rows;
  }
  const fee = shipping.shipping_fee;
  shipping.shipping_fee = 0;
  shipping.shipping_vat_mode = "NONE";
  return [
    ...rows,
    {
      product_id: null,
      description: SALES_SHIPPING_LINE_DESCRIPTION,
      qty: 1,
      uom_used: SALES_SHIPPING_LINE_UOM,
      unit_price: fee,
      unit_cost_price: 0,
      discount_text: null,
      discount_amount: 0,
      line_total: fee,
      sort_order: rows.length,
      is_service_item: true,
    },
  ];
}

function appendCopiedShippingLine(
  items: CopiedDocumentItem[],
  shipping: SalesShippingFields,
): CopiedDocumentItem[] {
  if (!(shipping.shipping_fee > 0) || items.some((row) => isSalesShippingServiceDescription(row.description))) {
    return items;
  }
  const fee = shipping.shipping_fee;
  shipping.shipping_fee = 0;
  shipping.shipping_vat_mode = "NONE";
  return [
    ...items,
    {
      product_id: null,
      description: SALES_SHIPPING_LINE_DESCRIPTION,
      qty: 1,
      uom_used: SALES_SHIPPING_LINE_UOM,
      unit_price: fee,
      unit_cost_price: 0,
      discount_text: null,
      discount_amount: 0,
      line_total: fee,
      sort_order: items.length,
      is_service_item: true,
    },
  ];
}

function normalizeHandwrittenDocRef(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 120) : null;
}

async function persistSalesReferenceNo(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
  value: unknown,
): Promise<string | null> {
  const referenceNo = typeof value === "string" ? value.trim() || null : null;
  let patch: Record<string, unknown> = { reference_no: referenceNo };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { error } = await supabase
      .from("documents")
      .update(patch as never)
      .eq("id", documentId);
    if (!error) return null;
    const missing = /Could not find the '([^']+)' column/i.exec(error.message)?.[1];
    if (missing && missing in patch) return null;
    if (/does not exist|schema cache/i.test(error.message)) return null;
    return error.message;
  }
  return "บันทึกเลขที่อ้างอิงสลิปไม่สำเร็จ";
}

async function persistHandwrittenDocRef(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
  value: unknown,
): Promise<string | null> {
  let patch: Record<string, unknown> = {
    handwritten_doc_ref: normalizeHandwrittenDocRef(value),
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { error } = await supabase
      .from("documents")
      .update(patch as never)
      .eq("id", documentId);
    if (!error) return null;
    const missing = /Could not find the '([^']+)' column/i.exec(error.message)?.[1];
    if (missing && missing in patch) return null;
    if (/does not exist|schema cache/i.test(error.message)) return null;
    return error.message;
  }
  return "บันทึกอ้างอิงบิลมือไม่สำเร็จ";
}

function normalizeAttachmentUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 2000) : null;
}

function modelProductionFlags(value: unknown): {
  is_service: boolean;
  is_manufactured: boolean;
} {
  const row = Array.isArray(value) ? value[0] : value;
  if (!row || typeof row !== "object") {
    return { is_service: false, is_manufactured: false };
  }
  const model = row as {
    is_service?: boolean | null;
    is_manufactured?: boolean | null;
  };
  return {
    is_service: model.is_service === true,
    is_manufactured: model.is_manufactured === true,
  };
}

async function loadSalesDraftProducts(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  productIds: string[],
): Promise<
  | {
      ok: true;
      costByProductId: Map<string, number>;
      nameByProductId: Map<string, string>;
      uomByProductId: Map<string, string>;
      productionProductIds: Set<string>;
    }
  | { ok: false; error: string }
> {
  const costByProductId = new Map<string, number>();
  const nameByProductId = new Map<string, string>();
  const uomByProductId = new Map<string, string>();
  const productionProductIds = new Set<string>();
  if (productIds.length === 0) {
    return {
      ok: true,
      costByProductId,
      nameByProductId,
      uomByProductId,
      productionProductIds,
    };
  }

  const { data: products, error: productsError } = await supabase
    .from("products")
    .select(
      "id, name, cost_price, base_uom, product_models(is_service, is_manufactured)",
    )
    .in("id", productIds)
    .eq("is_active", true);

  if (productsError) return { ok: false, error: productsError.message };

  for (const row of products ?? []) {
    const id = String(row.id ?? "");
    if (!id) continue;
    const cost = Number(row.cost_price ?? 0);
    costByProductId.set(id, Number.isFinite(cost) ? cost : 0);
    nameByProductId.set(id, String(row.name ?? ""));
    if (row.base_uom) uomByProductId.set(id, String(row.base_uom));
    const flags = modelProductionFlags(row.product_models);
    if (flags.is_service || flags.is_manufactured) productionProductIds.add(id);
  }

  for (const productId of productIds) {
    if (!costByProductId.has(productId)) {
      return {
        ok: false,
        error: `ไม่พบสินค้าในระบบ หรือถูกปิดใช้งาน: ${productId}`,
      };
    }
  }

  return {
    ok: true,
    costByProductId,
    nameByProductId,
    uomByProductId,
    productionProductIds,
  };
}

async function cashReceiptDocumentFields(input: {
  docType: string;
  payment_channel?: string | null;
  bank_account_id?: string | null;
  receiving_bank_label?: string | null;
  original_receipt_url?: string | null;
}) {
  if (input.docType !== "ABB" && input.docType !== "CS_TAX") return {};
  const fields = await paymentChannelFields({
    channel: input.payment_channel || "CASH",
    bankAccountId: input.bank_account_id,
    receivingBankLabel: input.receiving_bank_label,
  });
  return {
    payment_channel: fields.payment_channel,
    bank_account_id: fields.bank_account_id,
    receiving_bank_label: fields.receiving_bank_label,
    is_swept_to_company: fields.is_swept_to_company,
    swept_to_company_at: fields.swept_to_company_at,
    original_receipt_url: input.original_receipt_url?.trim() || null,
  };
}

function stampProductionMockup<T extends { product_id: string | null; is_service_item?: boolean }>(
  rows: T[],
  attachmentUrl: string | null,
  productionProductIds: Set<string>,
): T[] {
  if (!attachmentUrl) return rows;
  return rows.map((row) => {
    const stamp =
      row.is_service_item === true ||
      (Boolean(row.product_id) && productionProductIds.has(String(row.product_id)));
    return stamp ? { ...row, mockup_image_url: attachmentUrl } : row;
  });
}

/**
 * Create a DRAFT document header + optional line items.
 * Late Numbering: uses temporary `DRAFT-YYYYMMDDHHmmss` — official running
 * number from `generate_document_no` is assigned only in `issueDocument`.
 * Returns `{ document_id, document_no }` for the sales UI.
 */
async function loadSalesShipping(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
): Promise<SalesShippingFields | null> {
  const reader = supabase as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => Promise<{
            data: Record<string, unknown> | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
  const loaded = await reader
    .from("documents")
    .select("shipping_fee, shipping_method, shipping_vat_mode, shipping_tracking_no")
    .eq("id", documentId)
    .maybeSingle();
  if (loaded.error || !loaded.data) return null;
  return normalizeSalesShipping({
    shipping_fee: Number(loaded.data.shipping_fee ?? 0),
    shipping_method: loaded.data.shipping_method ? String(loaded.data.shipping_method) : null,
    shipping_tracking_no: loaded.data.shipping_tracking_no
      ? String(loaded.data.shipping_tracking_no)
      : null,
  });
}

async function persistSalesShipping(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
  input: {
    shipping_fee?: number | null;
    shipping_method?: string | null;
    shipping_tracking_no?: string | null;
  },
): Promise<string | null> {
  const shipping = normalizeSalesShipping(input);
  let patch: Record<string, unknown> = {
    shipping_fee: shipping.shipping_fee,
    shipping_method: shipping.shipping_method,
    shipping_vat_mode: shipping.shipping_vat_mode,
    shipping_tracking_no: shipping.shipping_tracking_no,
  };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { error } = await supabase
      .from("documents")
      .update(patch as never)
      .eq("id", documentId);
    if (!error) return null;
    const missing = /Could not find the '([^']+)' column/i.exec(error.message)?.[1];
    if (missing && missing in patch) {
      delete patch[missing];
      patch = { ...patch };
      if (Object.keys(patch).length === 0) return null;
      continue;
    }
    if (/does not exist|schema cache/i.test(error.message)) return null;
    return error.message;
  }
  return "บันทึกค่าขนส่งไม่สำเร็จ";
}

function normalizePlatformFeeAmount(value: unknown): number {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Math.round(amount * 100) / 100;
}

async function persistPlatformFeeAmount(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
  value: unknown,
): Promise<string | null> {
  let patch: Record<string, unknown> = {
    platform_fee_amount: normalizePlatformFeeAmount(value),
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { error } = await supabase
      .from("documents")
      .update(patch as never)
      .eq("id", documentId);
    if (!error) return null;
    const missing = /Could not find the '([^']+)' column/i.exec(error.message)?.[1];
    if (missing && missing in patch) return null;
    if (/does not exist|schema cache/i.test(error.message)) return null;
    return error.message;
  }
  return "บันทึกค่าธรรมเนียมแพลตฟอร์มไม่สำเร็จ";
}

export async function createDraftDocument(
  payload: CreateDraftDocumentInput,
): Promise<CreateDraftDocumentResult> {
  try {
    const docType = payload?.doc_type?.trim() as DocumentType;
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const docDate =
      typeof payload?.doc_date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(payload.doc_date.trim())
        ? payload.doc_date.trim()
        : new Date().toISOString().slice(0, 10);

    if (!isDocumentType(docType)) {
      return { data: null, error: "กรุณาเลือกประเภทเอกสารให้ถูกต้อง" };
    }
    if (!isSalesTradingDocType(docType)) {
      return {
        data: null,
        error:
          "หน้าเปิดบิลขายรองรับเฉพาะ QT, SO, INV_DO, TAX_INV, CS_TAX, ABB — เอกสารการเงินต้องสร้างจากเมนูการเงิน",
      };
    }

    const header = parseSalesDocumentDraftHeader({
      doc_type: docType,
      contact_id: payload.contact_id,
      sales_channel: payload.sales_channel,
      ecommerce_order_no: payload.ecommerce_order_no,
      ecommerce_buyer_name: payload.ecommerce_buyer_name,
      tracking_no: payload.tracking_no,
      one_time_address: payload.one_time_address,
    });
    if (!header.ok) {
      return { data: null, error: header.error };
    }

    const salesChannel = header.data.sales_channel as SalesChannel;
    const resolvedContact = await resolveValidatedSalesContact({
      contactId: header.data.contact_id,
      contactPersonId: payload.contact_person_id,
      docType,
      salesChannel,
    });
    if (!resolvedContact.ok) {
      return { data: null, error: resolvedContact.error };
    }
    const contactId = resolvedContact.contactId;
    const contactPersonId = resolvedContact.contactPersonId;

    for (const [index, item] of items.entries()) {
      const lineError = validateSalesDraftLine(item, index);
      if (lineError) return { data: null, error: lineError };
    }

    // Late Numbering — do NOT call generate_document_no for drafts.
    const documentNo = generateDraftDocumentNo();
    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }
    const supabase = createSupabaseServerClient();

    const productIds = collectDraftProductIds(items);
    const productLookup = await loadSalesDraftProducts(supabase, productIds);
    if (!productLookup.ok) {
      return { data: null, error: productLookup.error };
    }

    const attachmentUrl = normalizeAttachmentUrl(payload.attachment_url);
    const expanded = expandSalesDraftItems(items, {
      costByProductId: productLookup.costByProductId,
      nameByProductId: productLookup.nameByProductId,
      uomByProductId: productLookup.uomByProductId,
    });
    if (expanded.error) return { data: null, error: expanded.error };
    let lineRows = stampProductionMockup(
      expanded.rows,
      attachmentUrl,
      productLookup.productionProductIds,
    );

    const vatType: VatCalculationType = isVatCalculationType(
      String(payload.vat_type ?? "EXCLUSIVE"),
    )
      ? (payload.vat_type as VatCalculationType)
      : "EXCLUSIVE";
    const vatRate = Number(payload.vat_rate ?? 7);
    const discountText = payload.discount_text?.trim() || null;

    // Always recompute server-side — never trust client money totals alone.
    const shipping = normalizeSalesShipping(payload);
    lineRows = appendShippingServiceLine(lineRows, shipping);
    const summary = calculateDocumentSummary({
      lineTotals: lineRows.map((row) => Number(row.line_total)),
      discountText,
      vatType,
      vatRate: Number.isFinite(vatRate) ? vatRate : 7,
      shippingFee: shipping.shipping_fee,
    });

    const nowIso = new Date().toISOString();
    const draftStatus: DocumentStatus = "DRAFT";
    const receiptFields = await cashReceiptDocumentFields({
      docType,
      payment_channel: payload.payment_channel,
      bank_account_id: payload.bank_account_id,
      receiving_bank_label: payload.receiving_bank_label,
      original_receipt_url: payload.original_receipt_url,
    });

    const { data: document, error: documentError } = await supabase
      .from("documents")
      .insert({
        doc_no: documentNo,
        doc_type: docType,
        status: draftStatus,
        doc_date: docDate,
        contact_id: contactId,
        contact_person_id: contactPersonId,
        // Legacy money columns (kept in sync)
        sub_total: summary.total_amount,
        discount_amount: summary.discount_amount,
        tax_rate: summary.vat_rate,
        tax_amount: summary.vat_amount,
        grand_total: summary.grand_total,
        // Phase 4 VAT / summary columns
        vat_type: summary.vat_type,
        vat_rate: summary.vat_rate,
        total_amount: summary.total_amount,
        net_before_vat: summary.net_before_vat,
        vat_amount: summary.vat_amount,
        discount_text: discountText,
        payment_status: resolveInitialPaymentStatus(docType),
        sales_channel: salesChannel,
        ecommerce_order_no: header.data.ecommerce_order_no,
        ecommerce_buyer_name: header.data.ecommerce_buyer_name,
        tracking_no: header.data.tracking_no,
        one_time_address: header.data.one_time_address,
        notes:
          typeof payload.notes === "string"
            ? payload.notes.trim() || null
            : null,
        attachment_url: attachmentUrl,
        attached_file_url: attachmentUrl,
        ...receiptFields,
        created_by: owner.userId,
        updated_at: nowIso,
      })
      .select("id, doc_no")
      .single();

    if (documentError || !document) {
      return {
        data: null,
        error: documentError?.message ?? "บันทึกเอกสารร่างไม่สำเร็จ",
      };
    }

    const documentId = document.id as string;
    if (payload.handwritten_doc_ref !== undefined) {
      const handwrittenError = await persistHandwrittenDocRef(
        supabase,
        documentId,
        payload.handwritten_doc_ref,
      );
      if (handwrittenError) {
        await supabase.from("documents").delete().eq("id", documentId);
        return { data: null, error: handwrittenError };
      }
    }
    if (payload.reference_no !== undefined) {
      const referenceError = await persistSalesReferenceNo(
        supabase,
        documentId,
        payload.reference_no,
      );
      if (referenceError) {
        await supabase.from("documents").delete().eq("id", documentId);
        return { data: null, error: referenceError };
      }
    }
    // อัปเดตค่าขนส่งเฉพาะเมื่อมีค่าจริง เพื่อไม่ยิง UPDATE เปล่าหลัง INSERT
    if (
      shipping.shipping_fee !== 0 ||
      shipping.shipping_tracking_no ||
      shipping.shipping_method
    ) {
      const shippingError = await persistSalesShipping(supabase, documentId, shipping);
      if (shippingError) {
        await supabase.from("documents").delete().eq("id", documentId);
        return { data: null, error: shippingError };
      }
    }
    if (payload.platform_fee_amount !== undefined) {
      const feeError = await persistPlatformFeeAmount(
        supabase,
        documentId,
        payload.platform_fee_amount,
      );
      if (feeError) {
        await supabase.from("documents").delete().eq("id", documentId);
        return { data: null, error: feeError };
      }
    }

    if (lineRows.length > 0) {
      const itemsError = await insertSalesDocumentItems(
        supabase,
        lineRows.map((row) => ({
          ...row,
          document_id: documentId,
        })),
      );

      if (itemsError) {
        await supabase.from("documents").delete().eq("id", documentId);
        return {
          data: null,
          error: itemsError ?? "บันทึกรายการสินค้าในเอกสารร่างไม่สำเร็จ",
        };
      }
    }

    fireDocumentAuditLog({
      recordId: documentId,
      auditEvent: "CREATE",
      oldData: null,
      newData: {
        id: documentId,
        doc_no: (document.doc_no as string) || documentNo,
        doc_type: docType,
        status: "DRAFT",
        contact_id: contactId,
        item_count: lineRows.length,
      },
    });

    return {
      data: {
        document_id: documentId,
        document_no: (document.doc_no as string) || documentNo,
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "สร้างเอกสารร่างไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Create a DRAFT document header for the given type + customer/vendor contact.
 * Late Numbering: temporary `DRAFT-YYYYMMDDHHmmss` only — official no. on issue.
 */
export async function createDocument(
  input: CreateDocumentInput,
): Promise<CreateDocumentResult> {
  try {
    const docType = input.doc_type?.trim() as DocumentType;

    if (!isDocumentType(docType)) {
      return { data: null, error: "กรุณาเลือกประเภทเอกสารให้ถูกต้อง" };
    }
    if (docType === "CN") {
      return {
        data: null,
        error:
          "ใบลดหนี้ต้องสร้างจากบิลขายต้นทางที่ /sales/cn/create?ref_doc_id=...",
      };
    }

    const header = parseSalesDocumentDraftHeader({
      doc_type: docType,
      contact_id: input.contact_id,
      sales_channel: input.sales_channel,
      ecommerce_order_no: input.ecommerce_order_no,
      ecommerce_buyer_name: input.ecommerce_buyer_name,
      tracking_no: input.tracking_no,
      one_time_address: input.one_time_address,
    });
    if (!header.ok) {
      return { data: null, error: header.error };
    }

    const salesChannel = header.data.sales_channel as SalesChannel;
    const resolvedContact = await resolveValidatedSalesContact({
      contactId: header.data.contact_id,
      contactPersonId: input.contact_person_id,
      docType,
      salesChannel,
    });
    if (!resolvedContact.ok) {
      return { data: null, error: resolvedContact.error };
    }
    const contactId = resolvedContact.contactId;
    const contactPersonId = resolvedContact.contactPersonId;

    const supabase = createSupabaseServerClient();

    const nowIso = new Date().toISOString();
    const draftStatus: DocumentStatus = "DRAFT";
    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }
    const insertPayload = {
      doc_no: generateDraftDocumentNo(),
      doc_type: docType,
      status: draftStatus,
      doc_date: nowIso.slice(0, 10),
      contact_id: contactId,
      contact_person_id: contactPersonId,
      payment_status: resolveInitialPaymentStatus(docType),
      sales_channel: salesChannel,
      ecommerce_order_no: header.data.ecommerce_order_no,
      ecommerce_buyer_name: header.data.ecommerce_buyer_name,
      tracking_no: header.data.tracking_no,
      one_time_address: header.data.one_time_address,
      created_by: owner.userId,
      updated_at: nowIso,
    };
    const selectColumns =
      "id, created_at, updated_at, doc_no, doc_type, status, doc_date, due_date, contact_id, contact_person_id, ref_doc_id, sub_total, discount_amount, tax_rate, tax_amount, wht_rate, wht_amount, grand_total, deposit_deducted, payment_status, notes, attached_file_url, original_file_name";

    const { data, error } = await supabase
      .from("documents")
      .insert(insertPayload)
      .select(selectColumns)
      .single();

    if (error || !data) {
      if (error?.code === "23505") {
        const retry = await supabase
          .from("documents")
          .insert({
            ...insertPayload,
            doc_no: generateDraftDocumentNo(),
          })
          .select(selectColumns)
          .single();

        if (retry.error || !retry.data) {
          return {
            data: null,
            error: retry.error?.message ?? "บันทึกเอกสารไม่สำเร็จหลัง retry",
          };
        }
        const retryRow = retry.data as DocumentRow;
        fireDocumentAuditLog({
          recordId: retryRow.id,
          auditEvent: "CREATE",
          oldData: null,
          newData: {
            id: retryRow.id,
            doc_no: retryRow.doc_no,
            doc_type: retryRow.doc_type,
            status: retryRow.status,
            contact_id: retryRow.contact_id,
          },
        });
        return { data: retryRow, error: null };
      }

      return {
        data: null,
        error: error?.message ?? "บันทึกเอกสารไม่สำเร็จ",
      };
    }

    const createdRow = data as DocumentRow;
    fireDocumentAuditLog({
      recordId: createdRow.id,
      auditEvent: "CREATE",
      oldData: null,
      newData: {
        id: createdRow.id,
        doc_no: createdRow.doc_no,
        doc_type: createdRow.doc_type,
        status: createdRow.status,
        contact_id: createdRow.contact_id,
      },
    });

    return { data: createdRow, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "สร้างเอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/** สมุดบัญชีที่เปิดใช้ จาก `mst_bank_accounts` โดยตรง */
export async function listActiveBankAccounts(): Promise<{
  data: ActiveBankAccount[];
  error: string | null;
}> {
  try {
    const supabase = createSupabaseServerClient();
    const fullColumns =
      "id, bank_name, account_no, account_name, branch_name, is_active, created_at, sort_order, account_channel, is_primary_company, display_label";
    const baseColumns =
      "id, bank_name, account_no, account_name, branch_name, is_active, created_at";

    async function loadRows(columns: string, orderBySort: boolean) {
      let query = supabase
        .from("mst_bank_accounts")
        .select(columns)
        .eq("is_active", true);
      if (orderBySort) query = query.order("sort_order", { ascending: true });
      return query.order("created_at", { ascending: true });
    }

    let loaded = await loadRows(fullColumns, true);
    if (
      loaded.error &&
      /sort_order|account_channel|is_primary_company|display_label/i.test(
        loaded.error.message,
      )
    ) {
      loaded = await loadRows(baseColumns, false);
    }
    if (loaded.error) return { data: [], error: loaded.error.message };

    const rows = (loaded.data ?? []) as unknown[];
    return {
      data: rows
        .map(normalizeActiveBankAccount)
        .filter((row): row is ActiveBankAccount => row != null),
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดสมุดบัญชีธนาคารไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/** Active customers for the sales document header combobox. */
export async function listActiveCustomers(): Promise<GetCustomersResult> {
  try {
    const supabase = createSupabaseServerClient();

    type CustomerQueryRow = {
      id: string;
      company_name: string;
      nickname: string | null;
      is_walkin_default?: boolean | null;
    };

    async function queryCustomers(includeWalkinFlag: boolean) {
      const columns = includeWalkinFlag
        ? "id, company_name, nickname, is_walkin_default"
        : "id, company_name, nickname";
      const result = await supabase
        .from("contacts")
        .select(columns)
        .contains("contact_roles", ["Customer"])
        .eq("is_active", true)
        .order("company_name");
      return {
        data: (result.data ?? null) as CustomerQueryRow[] | null,
        error: result.error,
      };
    }

    let loaded = await queryCustomers(true);
    if (loaded.error && /is_walkin_default/i.test(loaded.error.message)) {
      loaded = await queryCustomers(false);
    }
    if (loaded.error) return { data: [], error: loaded.error.message };

    const customers: CustomerOption[] = (loaded.data ?? []).map((row) => ({
      id: row.id,
      company_name: row.company_name,
      nickname: row.nickname?.trim() || null,
      is_walkin_default: row.is_walkin_default === true,
    }));
    return { data: customers, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดรายการลูกค้าไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/** Quick add/edit of a storefront nickname (`contacts.nickname`). */
export async function updateCustomerNickname(
  contactId: string,
  nickname: string,
): Promise<{
  data: { id: string; company_name: string; nickname: string | null } | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };

    const id = contactId?.trim() ?? "";
    if (!id) return { data: null, error: "ไม่พบรหัสลูกค้า" };

    const nextNickname = nickname.trim().slice(0, 80);

    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("contacts")
      .update({ nickname: nextNickname || null })
      .eq("id", id)
      .select("id, company_name, nickname")
      .maybeSingle();

    if (error) return { data: null, error: error.message };
    if (!data) return { data: null, error: "ไม่พบลูกค้าที่ต้องการแก้ชื่อเล่น" };

    revalidatePath("/sales");
    revalidatePath("/sales/create");

    return {
      data: {
        id: data.id,
        company_name: data.company_name,
        nickname: data.nickname?.trim() || null,
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "บันทึกชื่อเล่นลูกค้าไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Contact persons for a selected customer — Service Role only.
 * Used by the sales header "ผู้ติดต่อ" Smart Combobox.
 */
export async function getContactPersons(
  contactId: string,
): Promise<GetContactPersonsResult> {
  try {
    const trimmed = contactId?.trim() ?? "";
    if (!trimmed) {
      return { data: [], error: null };
    }

    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("contact_persons")
      .select(
        "id, contact_id, name, phone, email, department_or_role, is_primary",
      )
      .eq("contact_id", trimmed)
      .order("is_primary", { ascending: false })
      .order("name", { ascending: true });

    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as ContactPersonOption[], error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดรายชื่อผู้ติดต่อไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* searchProductsForSales                                                     */
/* -------------------------------------------------------------------------- */

function escapeIlikePattern(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function toMoneyNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function unwrapJoin<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

type CategoryNameJoin = {
  category_name?: string | null;
};

type ProductModelSearchJoin = {
  id: string;
  name: string | null;
  model_code: string | null;
  image_url: string | null;
  short_name?: string | null;
  is_raw_material?: boolean | null;
  is_service?: boolean | null;
  is_manufactured?: boolean | null;
  mst_categories?: CategoryNameJoin | CategoryNameJoin[] | null;
};

type ProductSearchRow = {
  id: string;
  sku: string;
  name: string | null;
  retail_price: number | string | null;
  cost_price: number | string | null;
  base_uom: string | null;
  color: string | null;
  size: string | null;
  product_models: ProductModelSearchJoin | ProductModelSearchJoin[] | null;
};

/**
 * Sales SKU picker eligibility:
 * - Exclude raw materials (`is_raw_material = true`)
 * - Always include billable services (`is_service = true`)
 */
function isSalesSkuEligible(model: ProductModelSearchJoin | null): boolean {
  if (!model) return false;
  if (model.is_service === true) return true;
  return model.is_raw_material === false;
}

function filterSalesSkuRows(rows: ProductSearchRow[]): ProductSearchRow[] {
  return rows.filter((row) =>
    isSalesSkuEligible(unwrapJoin(row.product_models)),
  );
}

/**
 * Purchases / AP SKU picker eligibility:
 * - Include raw materials (`is_raw_material = true`)
 * - Include finished goods (`is_raw_material = false`, `is_service = false`)
 * - Exclude billable services (`is_service = true`)
 */
function isPurchasesSkuEligible(model: ProductModelSearchJoin | null): boolean {
  if (!model) return false;
  return model.is_service !== true;
}

function filterPurchasesSkuRows(rows: ProductSearchRow[]): ProductSearchRow[] {
  return rows.filter((row) =>
    isPurchasesSkuEligible(unwrapJoin(row.product_models)),
  );
}

/**
 * Search active products for the sales SKU picker.
 * Joins `product_models` (+ enriches color/size via `mst_colors` / `mst_sizes`)
 * and returns `unit_price` (from retail_price) + `cost_price` for Cost Snapshot.
 *
 * Match: `products.sku` OR `product_models.name` (ilike), limit 10.
 * Excludes raw materials (`product_models.is_raw_material = false`).
 * Billable services (`product_models.is_service = true`) are always included.
 */
export async function searchProductsForSales(
  keyword: string,
): Promise<SearchProductsForSalesResult> {
  return searchProductsInternal(keyword, { excludeRawMaterials: true });
}

/**
 * Search active products for AP / Goods Receipt SKU picker.
 * Includes raw materials + finished goods; excludes billable services (`is_service`).
 */
export async function searchProductsForPurchases(
  keyword: string,
): Promise<SearchProductsForSalesResult> {
  return searchProductsInternal(keyword, {
    excludeRawMaterials: false,
    excludeServices: true,
  });
}

type SearchProductsOptions = {
  excludeRawMaterials: boolean;
  excludeServices?: boolean;
};

async function searchProductsInternal(
  keyword: string,
  options: SearchProductsOptions,
): Promise<SearchProductsForSalesResult> {
  try {
    const trimmed = keyword?.trim() ?? "";
    if (trimmed.length < 1) {
      return { data: [], error: null };
    }

    const pattern = `%${escapeIlikePattern(trimmed)}%`;
    const supabase = createSupabaseServerClient();
    const { excludeRawMaterials, excludeServices = false } = options;
    const needsModelInner = excludeRawMaterials || excludeServices;

    const productSelect = needsModelInner
      ? `
      id,
      sku,
      name,
      retail_price,
      cost_price,
      base_uom,
      color,
      size,
      product_models!inner (
        id,
        name,
        model_code,
        image_url,
        short_name,
        is_raw_material,
        is_service,
        is_manufactured,
        mst_categories ( category_name )
      )
    `
      : `
      id,
      sku,
      name,
      retail_price,
      cost_price,
      base_uom,
      color,
      size,
      product_models (
        id,
        name,
        model_code,
        image_url,
        short_name,
        is_raw_material,
        is_service,
        is_manufactured,
        mst_categories ( category_name )
      )
    `;

    const activeProductQuery = () => {
      let query = supabase
        .from("products")
        .select(productSelect)
        .eq("is_active", true);
      if (excludeRawMaterials) {
        query = query.or(
          "is_raw_material.eq.false,is_service.eq.true",
          { referencedTable: "product_models" },
        );
      }
      if (excludeServices) {
        query = query.eq("product_models.is_service", false);
      }
      return query;
    };

    let modelLookup = supabase
      .from("product_models")
      .select("id")
      .ilike("name", pattern)
      .limit(30);
    if (excludeRawMaterials) {
      modelLookup = modelLookup.or(
        "is_raw_material.eq.false,is_service.eq.true",
      );
    }
    if (excludeServices) {
      modelLookup = modelLookup.eq("is_service", false);
    }

    const [{ data: matchedModels, error: modelError }, skuResult, nameResult] =
      await Promise.all([
        modelLookup,
        activeProductQuery()
          .ilike("sku", pattern)
          .order("sku", { ascending: true })
          .limit(10),
        activeProductQuery()
          .ilike("name", pattern)
          .order("sku", { ascending: true })
          .limit(10),
      ]);

    if (modelError) return { data: [], error: modelError.message };
    if (skuResult.error) return { data: [], error: skuResult.error.message };
    if (nameResult.error) return { data: [], error: nameResult.error.message };

    const modelIds = (matchedModels ?? [])
      .map((row) => row.id as string)
      .filter(Boolean);

    let modelProducts: ProductSearchRow[] = [];
    if (modelIds.length > 0) {
      let byModelQuery = supabase
        .from("products")
        .select(productSelect)
        .eq("is_active", true)
        .in("model_id", modelIds);
      if (excludeRawMaterials) {
        byModelQuery = byModelQuery.or(
          "is_raw_material.eq.false,is_service.eq.true",
          { referencedTable: "product_models" },
        );
      }
      if (excludeServices) {
        byModelQuery = byModelQuery.eq("product_models.is_service", false);
      }
      const byModel = await byModelQuery
        .order("sku", { ascending: true })
        .limit(10);

      if (byModel.error) {
        return { data: [], error: byModel.error.message };
      }
      modelProducts = (byModel.data ?? []) as ProductSearchRow[];
    }

    const byId = new Map<string, ProductSearchRow>();
    const mergedRows = [
      ...((skuResult.data ?? []) as ProductSearchRow[]),
      ...((nameResult.data ?? []) as ProductSearchRow[]),
      ...modelProducts,
    ];
    const eligibleRows = excludeRawMaterials
      ? filterSalesSkuRows(mergedRows)
      : excludeServices
        ? filterPurchasesSkuRows(mergedRows)
        : mergedRows;

    for (const row of eligibleRows) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }

    const rows = [...byId.values()].slice(0, 10);
    if (rows.length === 0) {
      return { data: [], error: null };
    }

    const colorCodes = [
      ...new Set(
        rows
          .map((row) => row.color?.trim().toUpperCase() ?? "")
          .filter(Boolean),
      ),
    ];
    const sizeLabels = [
      ...new Set(rows.map((row) => row.size?.trim() ?? "").filter(Boolean)),
    ];

    const [colorsResult, sizesResult] = await Promise.all([
      colorCodes.length > 0
        ? supabase
            .from("mst_colors")
            .select("color_code, color_name")
            .in("color_code", colorCodes)
        : Promise.resolve({
            data: [] as { color_code: string; color_name: string }[],
            error: null,
          }),
      sizeLabels.length > 0
        ? supabase
            .from("mst_sizes")
            .select("size_label, size_code")
            .in("size_label", sizeLabels)
        : Promise.resolve({
            data: [] as { size_label: string; size_code: string }[],
            error: null,
          }),
    ]);

    if (colorsResult.error) {
      return { data: [], error: colorsResult.error.message };
    }
    if (sizesResult.error) {
      return { data: [], error: sizesResult.error.message };
    }

    const colorNameByCode = new Map(
      (colorsResult.data ?? []).map((row) => [
        String(row.color_code).trim().toUpperCase(),
        String(row.color_name),
      ]),
    );
    const sizeMetaByLabel = new Map(
      (sizesResult.data ?? []).map((row) => [
        String(row.size_label).trim().toUpperCase(),
        {
          label: String(row.size_label),
          code: String(row.size_code),
        },
      ]),
    );

    const items: SalesProductSearchItem[] = rows.map((row) => {
      const model = unwrapJoin(row.product_models);
      const modelName = model?.name?.trim() || null;
      const colorCode = row.color?.trim().toUpperCase() ?? "";
      const sizeKey = row.size?.trim().toUpperCase() ?? "";
      const colorName =
        colorNameByCode.get(colorCode) ?? (row.color?.trim() || null);
      const sizeMeta = sizeMetaByLabel.get(sizeKey);
      const sizeLabel = sizeMeta?.label ?? (row.size?.trim() || null);

      const title = modelName || row.name?.trim() || row.sku;
      const isService = model?.is_service === true;
      const displayName = isService
        ? title
        : [title, colorName, sizeLabel].filter(Boolean).join(" · ");

      return {
        id: row.id,
        sku: row.sku,
        unit_price: toMoneyNumber(row.retail_price),
        cost_price: toMoneyNumber(row.cost_price),
        display_name: displayName,
        model_name: modelName,
        color_name: colorName,
        size_label: sizeLabel,
        base_uom: row.base_uom,
        image_url: model?.image_url?.trim() || null,
        is_service: model?.is_service === true,
        is_manufactured: model?.is_manufactured === true,
        short_name: model?.short_name?.trim() || null,
        category_name:
          unwrapJoin(model?.mst_categories)?.category_name?.trim() || null,
        is_raw_material: model?.is_raw_material === true,
      };
    });

    return { data: items, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ค้นหาสินค้าไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/**
 * Finalize a DRAFT sales document in one RPC (`issue_document_transaction`):
 * 1. Snapshot `products.cost_price` → `document_items.unit_cost_price`
 * 2. INSERT all lines, roll up header totals, set status `ISSUED`
 * 3. For stock-moving doc types: INSERT `inventory_ledger` (`trans_type = OUT`)
 */
export async function completeDocument(
  input: CompleteDocumentInput,
): Promise<CompleteDocumentResult> {
  try {
    const documentId = input.document_id?.trim() ?? "";
    const items = Array.isArray(input.items) ? input.items : [];

    if (!documentId) {
      return { data: null, error: "ไม่พบรหัสเอกสาร (document_id)" };
    }
    if (items.length === 0) {
      return { data: null, error: "กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ" };
    }

    for (const [index, item] of items.entries()) {
      if (!item.product_id?.trim()) {
        return { data: null, error: `รายการที่ ${index + 1}: ไม่มี product_id` };
      }
      if (!Number.isFinite(item.qty) || item.qty <= 0) {
        return {
          data: null,
          error: `รายการที่ ${index + 1}: จำนวนต้องมากกว่า 0`,
        };
      }
      if (!Number.isFinite(item.unit_price) || item.unit_price < 0) {
        return {
          data: null,
          error: `รายการที่ ${index + 1}: ราคาต่อหน่วยไม่ถูกต้อง`,
        };
      }
    }

    const supabase = createSupabaseServerClient();

    const { data: document, error: documentError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type, status, tax_rate")
      .eq("id", documentId)
      .maybeSingle();

    if (documentError) {
      return { data: null, error: documentError.message };
    }
    if (!document) {
      return { data: null, error: "ไม่พบเอกสารที่ระบุ" };
    }
    if (document.status !== "DRAFT") {
      return {
        data: null,
        error: `เอกสาร ${document.doc_no} ไม่ใช่สถานะ DRAFT (ปัจจุบัน: ${document.status})`,
      };
    }

    const productIds = [...new Set(items.map((item) => item.product_id.trim()))];
    const { data: products, error: productsError } = await supabase
      .from("products")
      .select("id, sku, name, cost_price, base_uom")
      .in("id", productIds)
      .eq("is_active", true);

    if (productsError) {
      return { data: null, error: productsError.message };
    }

    const productById = new Map(
      ((products ?? []) as ProductCostRow[]).map((row) => [row.id, row]),
    );

    for (const productId of productIds) {
      if (!productById.has(productId)) {
        return {
          data: null,
          error: `ไม่พบสินค้าในระบบ หรือถูกปิดใช้งาน: ${productId}`,
        };
      }
    }

    const lineRows = items.map((item, index) => {
      const product = productById.get(item.product_id.trim())!;
      const costRaw = Number(product.cost_price ?? 0);
      const unitCostPrice = Number.isFinite(costRaw) ? costRaw : 0;
      const discountAmount = Number(item.discount_amount ?? 0);
      const lineTotal = Number(item.line_total);

      return {
        document_id: documentId,
        product_id: product.id,
        description: (item.description?.trim() || product.name).slice(0, 255),
        qty: item.qty,
        uom_used: item.uom_used?.trim() || product.base_uom || "ตัว",
        unit_price: item.unit_price,
        unit_cost_price: unitCostPrice,
        discount_text: item.discount_text?.trim() || null,
        discount_amount: Number.isFinite(discountAmount) ? discountAmount : 0,
        line_total: Number.isFinite(lineTotal) ? lineTotal : 0,
        sort_order: item.sort_order ?? index,
      };
    });

    const subTotal = lineRows.reduce(
      (sum, row) => sum + Number(row.line_total),
      0,
    );
    const taxRate = Number(document.tax_rate ?? 7);
    const taxAmount =
      Number.isFinite(taxRate) && taxRate > 0
        ? Math.round(subTotal * (taxRate / 100) * 100) / 100
        : 0;
    const grandTotal = Math.round((subTotal + taxAmount) * 100) / 100;
    const issueDate = new Date().toISOString().slice(0, 10);
    const issuedStatus: DocumentStatus = "ISSUED";
    const draftStatus: DocumentStatus = "DRAFT";
    const docType = document.doc_type as DocumentType;
    const previousDocNo = String(document.doc_no ?? "");
    const documentApproval = approvalStatusFields(docType);
    const paymentStatus = resolveInitialPaymentStatus(docType);
    const paidAmount = paymentStatus === "PAID" ? grandTotal : 0;

    const serviceIds = await loadServiceProductIdSet(supabase, productIds);
    const ledgerSource = isStockOutDocType(docType)
      ? excludeServiceLines(
          lineRows.map((row) => ({
            product_id: row.product_id,
            qty: Math.round(Number(row.qty)),
            unit_cost_price: row.unit_cost_price,
          })),
          serviceIds,
        )
      : [];

    if (ledgerSource.length > 0) {
      const settingsResult = await getSystemSettings();
      const allowNegative = settingsResult.success
        ? settingsResult.data.allow_negative_inventory
        : false;

      const stockCheck = await assertStockOutAvailability(
        supabase,
        ledgerSource,
        allowNegative,
      );

      if (!stockCheck.ok) {
        return {
          data: null,
          error: stockCheck.error,
        };
      }
    }

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "issue_document_transaction",
      {
        p_document_id: documentId,
        p_needs_official_no: isTemporaryDraftDocNo(previousDocNo),
        p_doc_prefix: DOCUMENT_TYPE_PREFIX[docType],
        p_issue_date: issueDate,
        p_issued_status: issuedStatus,
        p_payment_status: paymentStatus,
        p_paid_amount: paidAmount,
        p_approval_status: documentApproval.approval_status,
        p_ledger_lines: ledgerSource.map((row) => ({
          product_id: row.product_id,
          qty: row.qty,
          notes_suffix: `SKU cost snapshot ${row.unit_cost_price}`,
        })),
        p_new_items: lineRows,
        p_sub_total: Math.round(subTotal * 100) / 100,
        p_tax_amount: taxAmount,
        p_grand_total: grandTotal,
      },
    );

    if (rpcError) {
      return {
        data: null,
        error: rpcError.message ?? "ปิดเอกสารไม่สำเร็จ",
      };
    }

    const parsed = parseIssueCreditNoteRpc(rpcData);
    if (!parsed.success) {
      return {
        data: null,
        error: parsed.error ?? "ปิดเอกสารไม่สำเร็จ",
      };
    }

    const officialDocNo = parsed.docNo || previousDocNo;
    const ledgerCount = Number.isFinite(parsed.ledgerCount)
      ? parsed.ledgerCount
      : 0;

    fireDocumentAuditLog({
      recordId: documentId,
      auditEvent: "COMPLETE",
      oldData: {
        id: documentId,
        status: draftStatus,
      },
      newData: {
        id: documentId,
        doc_no: officialDocNo,
        doc_type: docType,
        status: issuedStatus,
        item_count: lineRows.length,
        ledger_count: ledgerCount,
        grand_total: grandTotal,
      },
    });

    const pendingApproval = isPendingApprovalStatus(
      approvalStatusFields(docType).approval_status,
    );
    revalidateApprovalCenterIfPending(pendingApproval);
    revalidateStockSurfaces();
    if (STOCK_SYNC_DOC_TYPES.has(docType) && !pendingApproval) {
      const syncError = await syncDocumentStockLedger(supabase, documentId);
      if (syncError) return { data: null, error: syncError };
    }

    return {
      data: {
        document_id: documentId,
        doc_no: officialDocNo,
        status: issuedStatus,
        item_count: lineRows.length,
        ledger_count: ledgerCount,
        grand_total: grandTotal,
        pending_approval: pendingApproval,
        successMessage: buildIssueSuccessMessage(officialDocNo, pendingApproval, {
          ledgerCount,
        }),
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "ปิดเอกสาร (completeDocument) ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* getDocumentByNo                                                            */
/* -------------------------------------------------------------------------- */

type NestedProduct = {
  id: string;
  sku: string | null;
  name: string | null;
  model_id: string | null;
  product_models:
    | {
        id: string;
        image_url: string | null;
        model_code: string | null;
        name: string | null;
        is_manufactured: boolean | null;
        is_service: boolean | null;
        is_raw_material: boolean | null;
        short_name?: string | null;
        mst_categories?: CategoryNameJoin | CategoryNameJoin[] | null;
      }
    | {
        id: string;
        image_url: string | null;
        model_code: string | null;
        name: string | null;
        is_manufactured: boolean | null;
        is_service: boolean | null;
        is_raw_material: boolean | null;
        short_name?: string | null;
        mst_categories?: CategoryNameJoin | CategoryNameJoin[] | null;
      }[]
    | null;
};

type NestedItemRow = {
  id: string;
  product_id: string | null;
  item_nature?: string | null;
  description: string | null;
  qty: number | string | null;
  uom_used: string | null;
  unit_price: number | string | null;
  unit_cost_price: number | string | null;
  discount_text: string | null;
  discount_amount: number | string | null;
  line_total: number | string | null;
  sort_order: number | null;
  /** Phase 17 — optional until Cloud migration applied */
  mockup_image_url?: string | null;
  production_status?: string | null;
  is_sent_to_production?: boolean | null;
  is_service_item?: boolean | null;
  bundle_kit_id?: string | null;
  parent_item_id?: string | null;
  is_bundle_header?: boolean | null;
  is_bundle_component?: boolean | null;
  products: NestedProduct | NestedProduct[] | null;
};

async function applyBundleKitLabels(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  items: DocumentDetailItem[],
) {
  const ids = [
    ...new Set(
      items
        .map((item) => item.bundle_kit_id?.trim() ?? "")
        .filter((id) => id.length > 0),
    ),
  ];
  if (ids.length === 0) return;
  const result = await supabase
    .from("mst_bundle_kits")
    .select("id, kit_code, kit_name, short_name")
    .in("id", ids);
  if (result.error || !Array.isArray(result.data)) return;
  const byId = new Map(
    result.data.map((row) => [String(row.id ?? ""), row] as const),
  );
  for (const item of items) {
    if (!item.is_bundle_header || !item.bundle_kit_id) continue;
    const kit = byId.get(item.bundle_kit_id);
    if (!kit) continue;
    const kitCode = String(kit.kit_code ?? "").trim();
    const kitName = String(kit.kit_name ?? "").trim();
    const shortName = String(kit.short_name ?? "").trim();
    if (kitCode) item.sku = kitCode;
    if (kitName) {
      item.product_name = kitName;
      item.description = kitName;
    }
    if (shortName) item.model_short_name = shortName;
  }
}

/**
 * Load a sales document by running number (`doc_no`) with items + customer.
 * Service Role only — never call from a browser Supabase client.
 */
export async function getDocumentByNo(
  docNo: string,
): Promise<GetDocumentByNoResult> {
  try {
    const trimmed = decodeURIComponent(docNo?.trim() ?? "");
    if (!trimmed) {
      return { data: null, error: "ไม่พบเลขที่เอกสาร" };
    }

    const supabase = createSupabaseServerClient();
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const selectSql = `
        id,
        doc_no,
        doc_type,
        status,
        is_voided,
        doc_date,
        due_date,
        contact_id,
        contact_person_id,
        ref_document_id,
        sub_total,
        discount_amount,
        discount_text,
        tax_rate,
        tax_amount,
        grand_total,
        deposit_deducted,
        deposit_net_deducted,
        deposit_vat_deducted,
        deposit_doc_id,
        paid_amount,
        vat_type,
        vat_rate,
        total_amount,
        net_before_vat,
        vat_amount,
        platform_fee_amount,
        freight_cost,
        freight_tax_mode,
        dest_freight_cost,
        wht_rate,
        wht_amount,
        net_received_amount,
        rounding_difference,
        last_payment_date,
        wht_status,
        payment_status,
        payment_channel,
        bank_account_id,
        receiving_bank_label,
        is_swept_to_company,
        swept_to_company_at,
        swept_batch_ref,
        notes,
        reference_no,
        handwritten_doc_ref,
        remark,
        void_reason,
        attachment_url,
        attached_file_url,
        wht_attachment_url,
        original_receipt_url,
        sales_channel,
        ecommerce_order_no,
        ecommerce_buyer_name,
        tracking_no,
        one_time_address,
        created_at,
        updated_at,
        contacts:contact_id (
          id,
          company_name,
          tax_id,
          address,
          phone,
          branch_code
        ),
        contact_persons:contact_person_id (
          id,
          name,
          phone,
          email,
          department_or_role
        ),
        document_items!document_items_document_id_fkey (
          id,
          product_id,
          item_nature,
          description,
          qty,
          uom_used,
          unit_price,
          unit_cost_price,
          discount_text,
          discount_amount,
          line_total,
          sort_order,
          mockup_image_url,
          production_status,
          is_sent_to_production,
          is_service_item,
          bundle_kit_id,
          parent_item_id,
          is_bundle_header,
          is_bundle_component,
          products!document_items_product_id_fkey (
            id,
            sku,
            name,
            model_id,
            product_models!products_model_id_fkey (
              id,
              image_url,
              model_code,
              name,
              is_manufactured,
              is_service,
              is_raw_material,
              short_name,
              mst_categories ( category_name )
            )
          )
        )
      `;

    let { data, error } = await supabase
      .from("documents")
      .select(selectSql)
      .eq("doc_no", trimmed)
      .maybeSingle();

    // Phase 17 columns may be missing until Cloud migration — retry without them
    if (
      error &&
      (error.message?.includes("mockup_image_url") ||
        error.message?.includes("is_sent_to_production") ||
        error.message?.includes("production_status") ||
        error.message?.includes("bundle_kit_id") ||
        error.message?.includes("is_bundle_") ||
        error.code === "42703")
    ) {
      const legacySelect = selectSql
        .replace(/\s*item_nature,\s*/g, "\n          ")
        .replace(/\s*mockup_image_url,\s*/g, "\n          ")
        .replace(/\s*production_status,\s*/g, "\n          ")
        .replace(/\s*is_sent_to_production,\s*/g, "\n          ")
        .replace(/\s*is_service_item,\s*/g, "\n          ")
        .replace(/\s*bundle_kit_id,\s*/g, "\n          ")
        .replace(/\s*parent_item_id,\s*/g, "\n          ")
        .replace(/\s*is_bundle_header,\s*/g, "\n          ")
        .replace(/\s*is_bundle_component,\s*/g, "\n          ")
        .replace(/\s*rounding_difference,\s*/g, "\n        ")
        .replace(/\s*last_payment_date,\s*/g, "\n        ")
        .replace(/\s*platform_fee_amount,\s*/g, "\n        ")
        .replace(/\s*is_voided,\s*/g, "\n        ")
        .replace(/\s*handwritten_doc_ref,\s*/g, "\n        ");
      const retry = await supabase
        .from("documents")
        .select(legacySelect)
        .eq("doc_no", trimmed)
        .maybeSingle();
      data = retry.data as typeof data;
      error = retry.error;
    }

    if (!data && !error && uuidPattern.test(trimmed)) {
      const byId = await supabase
        .from("documents")
        .select(selectSql)
        .eq("id", trimmed)
        .maybeSingle();
      data = byId.data;
      error = byId.error;

      if (
        error &&
        (error.message?.includes("mockup_image_url") ||
          error.message?.includes("is_sent_to_production") ||
          error.message?.includes("production_status") ||
          error.message?.includes("bundle_kit_id") ||
          error.message?.includes("is_bundle_") ||
          error.code === "42703")
      ) {
        const legacySelect = selectSql
          .replace(/\s*mockup_image_url,\s*/g, "\n          ")
          .replace(/\s*production_status,\s*/g, "\n          ")
          .replace(/\s*is_sent_to_production,\s*/g, "\n          ")
        .replace(/\s*is_service_item,\s*/g, "\n          ")
        .replace(/\s*bundle_kit_id,\s*/g, "\n          ")
        .replace(/\s*parent_item_id,\s*/g, "\n          ")
        .replace(/\s*is_bundle_header,\s*/g, "\n          ")
        .replace(/\s*is_bundle_component,\s*/g, "\n          ")
        .replace(/\s*rounding_difference,\s*/g, "\n        ")
        .replace(/\s*last_payment_date,\s*/g, "\n        ")
        .replace(/\s*platform_fee_amount,\s*/g, "\n        ")
        .replace(/\s*is_voided,\s*/g, "\n        ")
        .replace(/\s*handwritten_doc_ref,\s*/g, "\n        ");
        const retry = await supabase
          .from("documents")
          .select(legacySelect)
          .eq("id", trimmed)
          .maybeSingle();
        data = retry.data as typeof data;
        error = retry.error;
      }
    }

    if (error) {
      return { data: null, error: error.message };
    }
    if (!data) {
      return { data: null, error: `ไม่พบเอกสารเลขที่ ${trimmed}` };
    }

    const documentId = data.id as string;

    // Lineage: children on Phase 4 `documents` (not legacy doc_headers).
    const { data: childRows, error: childError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type, status, created_at")
      .eq("ref_document_id", documentId)
      .order("created_at", { ascending: false });

    if (childError) {
      return { data: null, error: childError.message };
    }

    const childDocuments: DocumentLineageChild[] = (childRows ?? []).map(
      (row) => ({
        id: String(row.id),
        doc_no: String(row.doc_no ?? ""),
        doc_type: row.doc_type as DocumentType,
        status: row.status as DocumentStatus,
      }),
    );

    const linkedDeposits: LinkedDepositReceipt[] = [];
    {
      const parentId = String(data.ref_document_id ?? "").trim();
      let grandparentId = "";
      if (parentId) {
        const parent = await supabase.from("documents").select("ref_document_id").eq("id", parentId).maybeSingle();
        grandparentId = String(parent.data?.ref_document_id ?? "").trim();
      }
      const soLookupIds = [...new Set([documentId, parentId, grandparentId].filter(Boolean))];
      const allocByDepId = new Map<string, { allocatedGross: number; allocationId: string }>();
      if (soLookupIds.length > 0) {
        const alloc = await supabase
          .from("document_allocations")
          .select("id, invoice_doc_id, allocated_amount")
          .in("receipt_doc_id", soLookupIds)
          .ilike("adjustment_reason", "SO_DEPOSIT_LINK%");
        for (const row of alloc.data ?? []) {
          const depositId = String(row.invoice_doc_id ?? "");
          if (!depositId) continue;
          const previous = allocByDepId.get(depositId);
          allocByDepId.set(depositId, {
            allocatedGross: (previous?.allocatedGross ?? 0) + Number(row.allocated_amount ?? 0),
            allocationId: String(row.id ?? previous?.allocationId ?? ""),
          });
        }
      }
      const depositDocId = String(data.deposit_doc_id ?? "").trim();
      const filters = [`ref_document_id.eq.${documentId}`];
      if (parentId) filters.push(`ref_document_id.eq.${parentId}`);
      if (depositDocId) filters.push(`id.eq.${depositDocId}`);
      const allocIds = [...allocByDepId.keys()];
      if (allocIds.length > 0) filters.push(`id.in.(${allocIds.join(",")})`);
      const { data: depositRows } = await supabase
        .from("documents")
        .select(
          "id, doc_no, doc_date, status, grand_total, net_before_vat, vat_amount, original_receipt_url, is_voided, vat_type, vat_rate, attachment_url, attached_file_url",
        )
        .eq("doc_type", "DEP_IN")
        .or(filters.join(","))
        .order("doc_date", { ascending: true });
      const seen = new Set<string>();
      for (const row of depositRows ?? []) {
        const status = String(row.status ?? "");
        if (status === "VOID" || status === "CANCELLED" || row.is_voided === true) continue;
        const depositId = String(row.id);
        if (seen.has(depositId)) continue;
        seen.add(depositId);
        const faceGrand = Number(row.grand_total ?? 0);
        const faceNet = Number(row.net_before_vat ?? 0);
        const faceVat = Number(row.vat_amount ?? 0);
        const appliedGross = allocByDepId.get(depositId)?.allocatedGross ?? faceGrand;
        const ratio = faceGrand > 0 ? appliedGross / faceGrand : 1;
        const slip = String(row.original_receipt_url || row.attachment_url || row.attached_file_url || "").trim();
        linkedDeposits.push({
          id: depositId,
          doc_no: String(row.doc_no ?? ""),
          doc_date: String(row.doc_date ?? "").slice(0, 10),
          grand_total: appliedGross,
          deposit_face_total: faceGrand,
          allocation_id: allocByDepId.get(depositId)?.allocationId ?? null,
          net_before_vat: Math.round(faceNet * ratio * 100) / 100,
          vat_amount: Math.round(faceVat * ratio * 100) / 100,
          status,
          original_receipt_url: slip || null,
        });
      }
    }

    const contact = unwrapJoin(
      data.contacts as
        | DocumentDetail["contact"]
        | DocumentDetail["contact"][]
        | null,
    );
    const contactPerson = unwrapJoin(
      data.contact_persons as
        | DocumentDetail["contact_person"]
        | DocumentDetail["contact_person"][]
        | null,
    );

    const rawItems = Array.isArray(data.document_items)
      ? (data.document_items as NestedItemRow[])
      : [];

    // MTO linkage — production_jobs.ref_document_id = documents.id
    const productionByModelId = new Map<
      string,
      { job_no: string; status: string }
    >();
    {
      const { data: prodJobs } = await supabase
        .from("production_jobs")
        .select("job_no, status, finished_model_id")
        .eq("ref_document_id", documentId)
        .neq("status", "CANCELLED");

      for (const job of prodJobs ?? []) {
        const modelKey = String(job.finished_model_id ?? "").trim();
        if (!modelKey || productionByModelId.has(modelKey)) continue;
        productionByModelId.set(modelKey, {
          job_no: String(job.job_no ?? "").trim(),
          status: String(job.status ?? "").trim().toUpperCase(),
        });
      }
    }

    const items: DocumentDetailItem[] = rawItems
      .map((row) => {
        const product = unwrapJoin(row.products);
        const model = unwrapJoin(product?.product_models);
        const modelId =
          String(model?.id ?? product?.model_id ?? "").trim() || null;
        const isManufactured = model?.is_manufactured === true;
        const isService = model?.is_service === true;
        const isBundleHeader = row.is_bundle_header === true;
        const isBundleComponent = row.is_bundle_component === true;
        const linkedJob = modelId ? productionByModelId.get(modelId) : undefined;

        const rawStatus = String(row.production_status ?? "NONE")
          .trim()
          .toUpperCase();
        let productionStatus: DocumentDetailItem["production_status"] =
          rawStatus === "IN_PRODUCTION" || rawStatus === "COMPLETED"
            ? rawStatus
            : "NONE";
        if (linkedJob) {
          productionStatus =
            linkedJob.status === "COMPLETED" ? "COMPLETED" : "IN_PRODUCTION";
        }

        const isSentToProduction =
          row.is_sent_to_production === true ||
          productionStatus !== "NONE";

        return {
          id: row.id,
          product_id: row.product_id,
          description: row.description,
          qty: Number(row.qty ?? 0),
          uom_used: row.uom_used,
          unit_price: Number(row.unit_price ?? 0),
          unit_cost_price: Number(row.unit_cost_price ?? 0),
          discount_text: row.discount_text,
          discount_amount: Number(row.discount_amount ?? 0),
          line_total: Number(row.line_total ?? 0),
          sort_order: Number(row.sort_order ?? 0),
          sku: isBundleHeader ? null : product?.sku ?? null,
          product_name: product?.name ?? model?.name ?? null,
          image_url: model?.image_url?.trim() || null,
          model_id: modelId,
          model_code: model?.model_code?.trim() || null,
          is_manufactured: isManufactured,
          is_service: isService,
          model_short_name: model?.short_name?.trim() || null,
          category_name:
            unwrapJoin(model?.mst_categories)?.category_name?.trim() || null,
          item_nature: String(row.item_nature ?? "").trim() || null,
          is_service_item: String(row.item_nature ?? "") === "RAW_MATERIAL"
            ? false
            : isBundleHeader
              ? false
              : row.is_service_item === true || !row.product_id || isService,
          mockup_image_url: row.mockup_image_url?.trim() || null,
          production_status: productionStatus,
          is_sent_to_production: isSentToProduction,
          production_job_no: linkedJob?.job_no || null,
          bundle_kit_id: row.bundle_kit_id ?? null,
          parent_item_id: row.parent_item_id ?? null,
          is_bundle_header: isBundleHeader,
          is_bundle_component: isBundleComponent,
        };
      })
      .sort((left, right) => left.sort_order - right.sort_order);

    await applyBundleKitLabels(supabase, items);

    const notes = (data.notes as string | null) ?? null;
    const visibleNotes = splitBillNotes(notes).notes;
    const referenceRaw = (data as { reference_no?: string | null }).reference_no;
    const referenceNo =
      referenceRaw == null || String(referenceRaw).trim() === ""
        ? null
        : String(referenceRaw).trim();
    const taxQuery = supabase.from("documents") as unknown as {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => Promise<{
            data: { tax_invoice_status?: string | null } | null;
            error: { message?: string } | null;
          }>;
        };
      };
    };
    const taxLookup = await taxQuery
      .select("tax_invoice_status")
      .eq("id", documentId)
      .maybeSingle();
    const rawTaxStatus = String(taxLookup.data?.tax_invoice_status ?? "")
      .trim()
      .toUpperCase();
    const taxInvoiceStatus =
      !taxLookup.error &&
      (rawTaxStatus === "TAX_READY" ||
        rawTaxStatus === "PENDING_TAX_INVOICE" ||
        rawTaxStatus === "CONSOLIDATED_CHILD")
        ? rawTaxStatus
        : null;
    const billAttachmentUrls = billUrlsFromNotes(
      notes,
      (data.attachment_url as string | null) ?? null,
    );
    const shipping =
      (await loadSalesShipping(supabase, documentId)) ?? normalizeSalesShipping({});
    const handwrittenRow = data as { handwritten_doc_ref?: string | null };
    let handwrittenDocRef: string | null =
      handwrittenRow.handwritten_doc_ref == null ||
      String(handwrittenRow.handwritten_doc_ref).trim() === ""
        ? null
        : String(handwrittenRow.handwritten_doc_ref).trim();
    if (!("handwritten_doc_ref" in handwrittenRow)) {
      const handwrittenLookup = await supabase
        .from("documents")
        .select("handwritten_doc_ref")
        .eq("id", documentId)
        .maybeSingle();
      const lookedUp = (
        handwrittenLookup.data as { handwritten_doc_ref?: string | null } | null
      )?.handwritten_doc_ref;
      handwrittenDocRef = handwrittenLookup.error
        ? null
        : lookedUp == null || String(lookedUp).trim() === ""
          ? null
          : String(lookedUp).trim();
    }
    const parentId = String(data.ref_document_id ?? "").trim();
    let parentDocNo: string | null = null;
    let parentDocDate: string | null = null;
    if (parentId) {
      const parentLookup = await supabase
        .from("documents")
        .select("doc_no, doc_date")
        .eq("id", parentId)
        .maybeSingle();
      if (!parentLookup.error && parentLookup.data?.doc_no) {
        parentDocNo = String(parentLookup.data.doc_no);
        parentDocDate = String(parentLookup.data.doc_date ?? "").slice(0, 10) || null;
      }
    }

    const detail: DocumentDetail = {
      id: documentId,
      doc_no: data.doc_no as string,
      doc_type: data.doc_type as DocumentType,
      status: data.status as DocumentStatus,
      is_voided: (data as { is_voided?: boolean | null }).is_voided === true,
      doc_date: String(data.doc_date),
      due_date: data.due_date ? String(data.due_date) : null,
      contact_id: data.contact_id as string,
      contact_person_id: (data.contact_person_id as string | null) ?? null,
      ref_document_id: (data.ref_document_id as string | null) ?? null,
      parent_doc_no: parentDocNo,
      parent_doc_date: parentDocDate,
      handwritten_doc_ref: handwrittenDocRef,
      sub_total: Number(data.sub_total ?? 0),
      discount_amount: Number(data.discount_amount ?? 0),
      discount_text: (data.discount_text as string | null) ?? null,
      tax_rate: Number(data.tax_rate ?? 7),
      tax_amount: Number(data.tax_amount ?? 0),
      grand_total: Number(data.grand_total ?? 0),
      deposit_deducted: Number(data.deposit_deducted ?? 0),
      deposit_net_deducted: Number(data.deposit_net_deducted ?? 0),
      deposit_vat_deducted: Number(data.deposit_vat_deducted ?? 0),
      deposit_doc_id: (data.deposit_doc_id as string | null) ?? null,
      linked_deposits: linkedDeposits,
      paid_amount: Number(data.paid_amount ?? 0),
      vat_type: (data.vat_type as DocumentDetail["vat_type"]) ?? null,
      vat_rate:
        data.vat_rate == null ? null : Number(data.vat_rate),
      total_amount:
        data.total_amount == null ? null : Number(data.total_amount),
      net_before_vat:
        data.net_before_vat == null ? null : Number(data.net_before_vat),
      vat_amount:
        data.vat_amount == null ? null : Number(data.vat_amount),
      freight_cost:
        data.freight_cost == null ? null : Number(data.freight_cost),
      freight_tax_mode: (data.freight_tax_mode as string | null) ?? null,
      dest_freight_cost:
        data.dest_freight_cost == null ? null : Number(data.dest_freight_cost),
      shipping_fee: shipping.shipping_fee,
      platform_fee_amount: normalizePlatformFeeAmount(
        (data as { platform_fee_amount?: number | string | null }).platform_fee_amount,
      ),
      shipping_method: shipping.shipping_method,
      shipping_vat_mode: shipping.shipping_vat_mode,
      shipping_tracking_no: shipping.shipping_tracking_no,
      sales_channel: (() => {
        const channelRaw = String(data.sales_channel ?? "").trim().toUpperCase();
        return isSalesChannel(channelRaw) ? channelRaw : null;
      })(),
      ecommerce_order_no: (data.ecommerce_order_no as string | null) ?? null,
      ecommerce_buyer_name:
        (data.ecommerce_buyer_name as string | null) ?? null,
      tracking_no: (data.tracking_no as string | null) ?? null,
      one_time_address: (data.one_time_address as string | null) ?? null,
      wht_rate: Number(data.wht_rate ?? 0),
      wht_amount: Number(data.wht_amount ?? 0),
      net_received_amount: Number(
        (data as { net_received_amount?: number | string | null }).net_received_amount ?? 0,
      ),
      rounding_difference: Number(
        (data as { rounding_difference?: number | string | null }).rounding_difference ?? 0,
      ),
      last_payment_date: (() => {
        const raw = String(
          (data as { last_payment_date?: string | null }).last_payment_date ?? "",
        ).slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
      })(),
      wht_status: ((): DocumentDetail["wht_status"] => {
        const raw = String(
          (data as { wht_status?: string | null }).wht_status ?? "",
        );
        if (raw === "NONE" || raw === "PENDING_CERT" || raw === "RECEIVED") return raw;
        if (Number(data.wht_amount ?? 0) <= 0) return "NONE";
        return data.wht_attachment_url ? "RECEIVED" : "PENDING_CERT";
      })(),
      payment_status: String(data.payment_status ?? "Pending"),
      payment_channel: (data.payment_channel as string | null) ?? null,
      bank_account_id: (data.bank_account_id as string | null) ?? null,
      receiving_bank_label: (data.receiving_bank_label as string | null) ?? null,
      is_swept_to_company:
        data.is_swept_to_company == null
          ? null
          : Boolean(data.is_swept_to_company),
      swept_to_company_at: (data.swept_to_company_at as string | null) ?? null,
      swept_batch_ref: (data.swept_batch_ref as string | null) ?? null,
      notes: visibleNotes,
      remark: (data.remark as string | null) ?? null,
      void_reason: (data.void_reason as string | null) ?? null,
      reference_no: referenceNo,
      tax_invoice_status: taxInvoiceStatus,
      attachment_url: (data.attachment_url as string | null) ?? null,
      attached_file_url: (data.attached_file_url as string | null) ?? null,
      wht_attachment_url: (data.wht_attachment_url as string | null) ?? null,
      original_receipt_url:
        (data.original_receipt_url as string | null) ?? null,
      bill_attachment_urls: billAttachmentUrls,
      created_at: String(data.created_at),
      updated_at: String(data.updated_at),
      contact,
      contact_person: contactPerson,
      items,
      child_documents: childDocuments,
    };

    return { data: detail, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดเอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Load sales document by UUID (edit route). Delegates to `getDocumentByNo`.
 */
export async function getDocumentById(
  documentId: string,
): Promise<GetDocumentByNoResult> {
  try {
    const id = documentId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสเอกสาร" };
    }

    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", id)
      .maybeSingle();

    if (error) {
      return { data: null, error: error.message };
    }
    if (!data?.doc_no) {
      return { data: null, error: "ไม่พบเอกสาร" };
    }

    return getDocumentByNo(String(data.doc_no));
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดเอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

const SALES_MOCKUP_DOC_TYPES = new Set([
  "QT",
  "SO",
  "INV_DO",
  "TAX_INV",
  "CS_TAX",
  "ABB",
]);

/**
 * บันทึก Mockup ลงหัวบิลและแถวงานบริการ/งานผลิต
 * ใช้ได้ทั้ง DRAFT และ ISSUED (ไม่ล็อกเฉพาะร่าง)
 */
export async function updateSalesDocumentMockup(
  documentId: string,
  attachmentUrl: string,
): Promise<{ data: { url: string } | null; error: string | null }> {
  try {
    const id = documentId?.trim() ?? "";
    const url = normalizeAttachmentUrl(attachmentUrl);
    if (!id) return { data: null, error: "ไม่พบรหัสเอกสาร" };
    if (!url) return { data: null, error: "ไม่พบ URL รูป Mockup" };

    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };

    const supabase = createSupabaseServerClient();
    const { data: existing, error: existingError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type, status")
      .eq("id", id)
      .maybeSingle();

    if (existingError) return { data: null, error: existingError.message };
    if (!existing) return { data: null, error: "ไม่พบเอกสาร" };
    const docType = String(existing.doc_type ?? "");
    const status = String(existing.status ?? "");
    if (!SALES_MOCKUP_DOC_TYPES.has(docType)) {
      return { data: null, error: "บันทึก Mockup ได้เฉพาะเอกสารขาย" };
    }
    if (status === "VOID" || status === "CANCELLED") {
      return { data: null, error: "เอกสารถูกยกเลิกแล้ว — เปลี่ยนรูป Mockup ไม่ได้" };
    }

    const { error: headerError } = await supabase
      .from("documents")
      .update({
        attachment_url: url,
        attached_file_url: url,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    if (headerError) return { data: null, error: headerError.message };

    const { data: itemRows, error: itemsError } = await supabase
      .from("document_items")
      .select(
        "id, product_id, is_service_item, products(product_models(is_service, is_manufactured))",
      )
      .eq("document_id", id);

    if (itemsError) return { data: null, error: itemsError.message };

    const lineIds = (itemRows ?? [])
      .filter((row) => {
        if (row.is_service_item === true || !row.product_id) return true;
        const product = Array.isArray(row.products) ? row.products[0] : row.products;
        const models =
          product && typeof product === "object" && "product_models" in product
            ? (product as { product_models?: unknown }).product_models
            : null;
        const flags = modelProductionFlags(models);
        return flags.is_service || flags.is_manufactured;
      })
      .map((row) => String(row.id));

    if (lineIds.length > 0) {
      const { error: lineError } = await supabase
        .from("document_items")
        .update({ mockup_image_url: url })
        .in("id", lineIds);
      if (lineError && !/mockup_image_url/i.test(lineError.message ?? "")) {
        return { data: null, error: lineError.message };
      }
    }

    revalidatePath("/sales");
    revalidatePath(`/sales/${encodeURIComponent(String(existing.doc_no ?? ""))}`);
    revalidatePath("/production/kanban");
    return { data: { url }, error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : "บันทึกรูป Mockup ไม่สำเร็จ",
    };
  }
}

/**
 * Update an existing DRAFT document header + replace line items.
 * Preserves `doc_no`, `doc_type`, and lineage (`ref_document_id`).
 *
 * Cancel & Replace drafts (`ref_document_id` set): only `contact_id`,
 * `contact_person_id`, and `notes` may change — line items and money
 * totals are frozen.
 */
export async function updateDraftDocument(
  payload: UpdateDraftDocumentInput,
): Promise<UpdateDraftDocumentResult> {
  try {
    const documentId = payload?.document_id?.trim() ?? "";
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const docDate =
      typeof payload?.doc_date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(payload.doc_date.trim())
        ? payload.doc_date.trim()
        : new Date().toISOString().slice(0, 10);
    const notes =
      typeof payload?.notes === "string" ? payload.notes.trim() || null : null;

    if (!documentId) {
      return { data: null, error: "ไม่พบรหัสเอกสาร" };
    }

    const supabase = createSupabaseServerClient();

    const { data: existing, error: existingError } = await supabase
      .from("documents")
      .select(
        "id, doc_no, doc_type, status, ref_document_id, contact_id, grand_total, notes, deposit_deducted, deposit_net_deducted, deposit_vat_deducted, deposit_doc_id",
      )
      .eq("id", documentId)
      .maybeSingle();

    if (existingError) {
      return { data: null, error: existingError.message };
    }
    if (!existing) {
      return { data: null, error: "ไม่พบเอกสาร" };
    }
    if (existing.status !== "DRAFT") {
      return {
        data: null,
        error: `แก้ไขได้เฉพาะเอกสารสถานะ DRAFT (ปัจจุบัน: ${existing.status})`,
      };
    }

    const header = parseSalesDocumentDraftHeader({
      doc_type: String(existing.doc_type ?? ""),
      contact_id: payload.contact_id,
      sales_channel: payload.sales_channel,
      ecommerce_order_no: payload.ecommerce_order_no,
      ecommerce_buyer_name: payload.ecommerce_buyer_name,
      tracking_no: payload.tracking_no,
      one_time_address: payload.one_time_address,
    });
    if (!header.ok) {
      return { data: null, error: header.error };
    }

    const salesChannel = header.data.sales_channel as SalesChannel;
    const resolvedContact = await resolveValidatedSalesContact({
      contactId: header.data.contact_id,
      contactPersonId: payload.contact_person_id,
      docType: String(existing.doc_type ?? ""),
      salesChannel,
    });
    if (!resolvedContact.ok) {
      return { data: null, error: resolvedContact.error };
    }
    const contactId = resolvedContact.contactId;
    const contactPersonId = resolvedContact.contactPersonId;

    const isReplacement = isCancelAndReplaceDraft({
      refDocumentId: existing.ref_document_id,
      docType: String(existing.doc_type ?? ""),
      notes: existing.notes,
    });

    const nowIso = new Date().toISOString();
    const receiptFields = await cashReceiptDocumentFields({
      docType: String(existing.doc_type ?? ""),
      payment_channel: payload.payment_channel,
      bank_account_id: payload.bank_account_id,
      receiving_bank_label: payload.receiving_bank_label,
      original_receipt_url: payload.original_receipt_url,
    });

    // Revenue Department: replacement draft — contact + notes only.
    if (isReplacement) {
      const { error: headerError } = await supabase
        .from("documents")
        .update({
          contact_id: contactId,
          contact_person_id: contactPersonId,
          notes,
          doc_date: docDate,
          sales_channel: salesChannel,
          ecommerce_order_no: header.data.ecommerce_order_no,
          ecommerce_buyer_name: header.data.ecommerce_buyer_name,
          tracking_no: header.data.tracking_no,
          one_time_address: header.data.one_time_address,
          ...(payload.attachment_url !== undefined
            ? {
                attachment_url: normalizeAttachmentUrl(payload.attachment_url),
                attached_file_url: normalizeAttachmentUrl(payload.attachment_url),
              }
            : {}),
          ...receiptFields,
          updated_at: nowIso,
        })
        .eq("id", documentId)
        .eq("status", "DRAFT");

      if (headerError) {
        return {
          data: null,
          error: headerError.message ?? "อัปเดตข้อมูลลูกค้าไม่สำเร็จ",
        };
      }
      if (payload.platform_fee_amount !== undefined) {
        const feeError = await persistPlatformFeeAmount(
          supabase,
          documentId,
          payload.platform_fee_amount,
        );
        if (feeError) return { data: null, error: feeError };
      }
      if (payload.handwritten_doc_ref !== undefined) {
        const handwrittenError = await persistHandwrittenDocRef(
          supabase,
          documentId,
          payload.handwritten_doc_ref,
        );
        if (handwrittenError) return { data: null, error: handwrittenError };
      }
      if (payload.reference_no !== undefined) {
        const referenceError = await persistSalesReferenceNo(
          supabase,
          documentId,
          payload.reference_no,
        );
        if (referenceError) return { data: null, error: referenceError };
      }

      revalidatePath("/sales");
      revalidatePath(
        `/sales/${encodeURIComponent(String(existing.doc_no ?? ""))}`,
      );

      return {
        data: {
          document_id: documentId,
          document_no: String(existing.doc_no ?? ""),
        },
        error: null,
      };
    }

    if (items.length === 0) {
      return { data: null, error: "กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ" };
    }

    for (const [index, item] of items.entries()) {
      const lineError = validateSalesDraftLine(item, index);
      if (lineError) return { data: null, error: lineError };
    }

    const productIds = collectDraftProductIds(items);
    const productLookup = await loadSalesDraftProducts(supabase, productIds);
    if (!productLookup.ok) {
      return { data: null, error: productLookup.error };
    }

    const attachmentUrl = normalizeAttachmentUrl(payload.attachment_url);
    const expanded = expandSalesDraftItems(items, {
      costByProductId: productLookup.costByProductId,
      nameByProductId: productLookup.nameByProductId,
      uomByProductId: productLookup.uomByProductId,
    });
    if (expanded.error) return { data: null, error: expanded.error };
    let lineRows = stampProductionMockup(
      expanded.rows,
      attachmentUrl,
      productLookup.productionProductIds,
    );

    const vatType: VatCalculationType = isVatCalculationType(
      String(payload.vat_type ?? "EXCLUSIVE"),
    )
      ? (payload.vat_type as VatCalculationType)
      : "EXCLUSIVE";
    const vatRate = Number(payload.vat_rate ?? 7);
    const discountText = payload.discount_text?.trim() || null;

    const shipping = normalizeSalesShipping({
      ...payload,
      shipping_tracking_no:
        payload.shipping_tracking_no ??
        (await loadSalesShipping(supabase, documentId))?.shipping_tracking_no,
    });
    lineRows = appendShippingServiceLine(lineRows, shipping);
    const summary = calculateDocumentSummary({
      lineTotals: lineRows.map((row) => Number(row.line_total)),
      discountText,
      vatType,
      vatRate: Number.isFinite(vatRate) ? vatRate : 7,
      depositGross: Number(existing.deposit_deducted ?? 0),
      depositNet: Number(existing.deposit_net_deducted ?? 0),
      depositVat: Number(existing.deposit_vat_deducted ?? 0),
      shippingFee: shipping.shipping_fee,
    });

    const { error: headerError } = await supabase
      .from("documents")
      .update({
        doc_date: docDate,
        contact_id: contactId,
        contact_person_id: contactPersonId,
        sub_total: summary.total_amount,
        discount_amount: summary.discount_amount,
        tax_rate: summary.vat_rate,
        tax_amount: summary.vat_amount,
        grand_total: summary.grand_total,
        deposit_deducted: summary.deposit_deducted,
        deposit_net_deducted: summary.deposit_net_deducted,
        deposit_vat_deducted: summary.deposit_vat_deducted,
        vat_type: summary.vat_type,
        vat_rate: summary.vat_rate,
        total_amount: summary.total_amount,
        net_before_vat: summary.net_before_vat,
        vat_amount: summary.vat_amount,
        discount_text: discountText,
        notes,
        sales_channel: salesChannel,
        ecommerce_order_no: header.data.ecommerce_order_no,
        ecommerce_buyer_name: header.data.ecommerce_buyer_name,
        tracking_no: header.data.tracking_no,
        one_time_address: header.data.one_time_address,
        ...(payload.attachment_url !== undefined
          ? {
              attachment_url: attachmentUrl,
              attached_file_url: attachmentUrl,
            }
          : {}),
        ...receiptFields,
        updated_at: nowIso,
      })
      .eq("id", documentId)
      .eq("status", "DRAFT");

    if (headerError) {
      return {
        data: null,
        error: headerError.message ?? "อัปเดตหัวเอกสารไม่สำเร็จ",
      };
    }
    const shippingError = await persistSalesShipping(supabase, documentId, shipping);
    if (shippingError) return { data: null, error: shippingError };
    if (payload.platform_fee_amount !== undefined) {
      const feeError = await persistPlatformFeeAmount(
        supabase,
        documentId,
        payload.platform_fee_amount,
      );
      if (feeError) return { data: null, error: feeError };
    }
    if (payload.handwritten_doc_ref !== undefined) {
      const handwrittenError = await persistHandwrittenDocRef(
        supabase,
        documentId,
        payload.handwritten_doc_ref,
      );
      if (handwrittenError) return { data: null, error: handwrittenError };
    }
    if (payload.reference_no !== undefined) {
      const referenceError = await persistSalesReferenceNo(
        supabase,
        documentId,
        payload.reference_no,
      );
      if (referenceError) return { data: null, error: referenceError };
    }

    const { error: deleteItemsError } = await supabase
      .from("document_items")
      .delete()
      .eq("document_id", documentId);

    if (deleteItemsError) {
      return {
        data: null,
        error: deleteItemsError.message ?? "ล้างรายการสินค้าร่างไม่สำเร็จ",
      };
    }

    const itemsError = await insertSalesDocumentItems(
      supabase,
      lineRows.map((row) => ({
        ...row,
        document_id: documentId,
      })),
    );

    if (itemsError) {
      return {
        data: null,
        error: itemsError ?? "บันทึกรายการสินค้าไม่สำเร็จ",
      };
    }

    revalidatePath("/sales");
    revalidatePath(
      `/sales/${encodeURIComponent(String(existing.doc_no ?? ""))}`,
    );

    fireDocumentAuditLog({
      recordId: documentId,
      auditEvent: "UPDATE",
      oldData: {
        id: documentId,
        doc_no: existing.doc_no,
        status: existing.status,
        contact_id: existing.contact_id,
        grand_total: existing.grand_total,
      },
      newData: {
        id: documentId,
        doc_no: existing.doc_no,
        status: "DRAFT",
        contact_id: contactId,
        doc_date: docDate,
        grand_total: summary.grand_total,
        item_count: lineRows.length,
      },
    });

    return {
      data: {
        document_id: documentId,
        document_no: String(existing.doc_no ?? ""),
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "อัปเดตเอกสารร่างไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* ABB / SP / LZ numbering                                                    */
/* -------------------------------------------------------------------------- */

function isMissingAbbNumberRpc(error: {
  message?: string;
  code?: string;
} | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function/i.test(message) ||
    /does not exist/i.test(message) ||
    /schema cache/i.test(message)
  );
}

const PLATFORM_ABB_DOC_NO = /^(SP|LZ)\d{4}-\d{4,}$/;

function nextPlatformAbbNo(
  series: "SP" | "LZ",
  docDate: string,
  existing: string[],
): string {
  const yymm = `${docDate.slice(2, 4)}${docDate.slice(5, 7)}`;
  const prefix = `${series}${yymm}-`;
  let maxSeq = 0;
  for (const docNo of existing) {
    if (!PLATFORM_ABB_DOC_NO.test(docNo) || !docNo.startsWith(prefix)) continue;
    const seq = Number(docNo.slice(prefix.length));
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, "0")}`;
}

/**
 * Reserve the official ABB number on the DRAFT row before
 * `issue_document_transaction`. Shopee/Lazada use SP2610-0001 / LZ2610-0001.
 *
 * Prefers `public.generate_abb_channel_doc_no` when installed on Cloud.
 * Falls back to a unique-constraint retry when that RPC is not deployed yet.
 */
async function assignAbbChannelDocNo(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  input: {
    documentId: string;
    draftDocNo: string;
    salesChannel: string;
    docDate: string;
  },
): Promise<{ docNo: string | null; error: string | null }> {
  const channel = input.salesChannel.trim().toUpperCase() || "STORE";
  const generated = await supabase.rpc("generate_abb_channel_doc_no", {
    p_sales_channel: channel,
    p_doc_date: input.docDate,
    p_document_id: input.documentId,
  });

  if (!generated.error) {
    const fromRpc = typeof generated.data === "string" ? generated.data.trim() : "";
    if (!fromRpc) {
      return {
        docNo: null,
        error: "ฟังก์ชัน generate_abb_channel_doc_no ไม่คืนเลขที่เอกสาร",
      };
    }
    const { data: stampedByRpc } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", input.documentId)
      .maybeSingle();
    if (String(stampedByRpc?.doc_no ?? "") === fromRpc) {
      return { docNo: fromRpc, error: null };
    }
    const stamped = await stampDraftDocNo(supabase, {
      documentId: input.documentId,
      expectedDocNo: input.draftDocNo,
      nextDocNo: fromRpc,
    });
    if (stamped.docNo) return { docNo: stamped.docNo, error: null };
    if (stamped.error && !stamped.conflict) {
      return { docNo: null, error: stamped.error };
    }
    const { data: current } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", input.documentId)
      .maybeSingle();
    if (String(current?.doc_no ?? "") === fromRpc) {
      return { docNo: fromRpc, error: null };
    }
    return { docNo: null, error: "จองเลขบิลอย่างย่อไม่สำเร็จ" };
  }

  if (!isMissingAbbNumberRpc(generated.error)) {
    return { docNo: null, error: generated.error.message };
  }

  let expectedDocNo = input.draftDocNo;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let nextDocNo = "";
    if (channel === "SHOPEE" || channel === "LAZADA") {
      const series = channel === "SHOPEE" ? "SP" : "LZ";
      const yymm = `${input.docDate.slice(2, 4)}${input.docDate.slice(5, 7)}`;
      const { data: rows, error: listError } = await supabase
        .from("documents")
        .select("doc_no")
        .like("doc_no", `${series}${yymm}-%`)
        .limit(1000);
      if (listError) return { docNo: null, error: listError.message };
      nextDocNo = nextPlatformAbbNo(
        series,
        input.docDate,
        (rows ?? []).map((row) => String(row.doc_no ?? "")),
      );
    } else {
      const { data: storeNo, error: storeError } = await supabase.rpc(
        "generate_document_no",
        { p_doc_type: "ABB", p_doc_date: input.docDate },
      );
      if (storeError || typeof storeNo !== "string" || !storeNo.trim()) {
        return {
          docNo: null,
          error: storeError?.message ?? "ออกเลข ABB-YYMM-XXXX ไม่สำเร็จ",
        };
      }
      nextDocNo = storeNo.trim();
    }

    const stamped = await stampDraftDocNo(supabase, {
      documentId: input.documentId,
      expectedDocNo,
      nextDocNo,
    });
    if (stamped.docNo) return { docNo: stamped.docNo, error: null };
    if (stamped.error && !stamped.conflict) {
      return { docNo: null, error: stamped.error };
    }

    const { data: current } = await supabase
      .from("documents")
      .select("doc_no, status")
      .eq("id", input.documentId)
      .maybeSingle();
    const currentNo = String(current?.doc_no ?? "");
    if (current?.status === "DRAFT" && currentNo && !isTemporaryDraftDocNo(currentNo)) {
      return { docNo: currentNo, error: null };
    }
    if (currentNo) expectedDocNo = currentNo;
  }

  return { docNo: null, error: "ออกเลขบิลอย่างย่อไม่สำเร็จ กรุณาลองใหม่" };
}

async function stampDraftDocNo(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  input: { documentId: string; expectedDocNo: string; nextDocNo: string },
): Promise<{ docNo: string | null; error: string | null; conflict: boolean }> {
  const { data, error } = await supabase
    .from("documents")
    .update({
      doc_no: input.nextDocNo,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.documentId)
    .eq("status", "DRAFT")
    .eq("doc_no", input.expectedDocNo)
    .select("doc_no")
    .maybeSingle();

  if (error?.code === "23505") {
    return { docNo: null, error: null, conflict: true };
  }
  if (error) return { docNo: null, error: error.message, conflict: false };
  if (!data?.doc_no) return { docNo: null, error: null, conflict: true };
  return { docNo: String(data.doc_no), error: null, conflict: false };
}

/* -------------------------------------------------------------------------- */
/* issueDocument                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Confirm a DRAFT document → ISSUED (or COMPLETED for QT only)
 * and post inventory_ledger OUT rows when applicable.
 *
 * The real issue path is one RPC, `issue_document_transaction`: late numbering
 * (`generate_document_no` when `doc_no` starts with `DRAFT-`), header update,
 * and ledger OUT commit together. Maker-Checker stays DRAFT in this action.
 * Never mutates `products` stock directly — ledger only.
 */
export async function issueDocument(
  documentId: string,
): Promise<IssueDocumentResult> {
  try {
    const id = documentId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสเอกสาร (document_id)" };
    }

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }

    const supabase = createSupabaseServerClient();

    const { data: document, error: documentError } = await supabase
      .from("documents")
      .select(
        "id, doc_no, doc_type, status, grand_total, paid_amount, doc_date, sales_channel, ref_document_id",
      )
      .eq("id", id)
      .maybeSingle();

    if (documentError) {
      return { data: null, error: documentError.message };
    }
    if (!document) {
      return { data: null, error: "ไม่พบเอกสารที่ระบุ" };
    }
    if (document.status !== "DRAFT") {
      return {
        data: null,
        error: `เอกสาร ${document.doc_no} ไม่ใช่สถานะ DRAFT (ปัจจุบัน: ${document.status})`,
      };
    }
    if (String(document.doc_type ?? "") === "CN") {
      return {
        data: null,
        error:
          "ใบลดหนี้ต้องออกเอกสารผ่าน issueCreditNoteAction (RPC issue_credit_note_transaction)",
      };
    }

    const docType = document.doc_type as DocumentType;
    const skipLineItems = isFinanceHeaderOnlyDocType(docType);

    const { data: items, error: itemsError } = await supabase
      .from("document_items")
      .select("id, product_id, qty, description, is_service_item")
      .eq("document_id", id)
      .order("sort_order", { ascending: true });

    if (itemsError) {
      return { data: null, error: itemsError.message };
    }

    const lineItems = items ?? [];
    if (!skipLineItems && lineItems.length === 0) {
      return {
        data: null,
        error: "เอกสารไม่มีรายการสินค้า — ไม่สามารถออกเอกสารได้",
      };
    }

    if (docType === "AR_WRITEOFF" || docType === "AP_WRITEOFF") {
      const { count, error: allocError } = await supabase
        .from("document_allocations")
        .select("id", { count: "exact", head: true })
        .eq("receipt_doc_id", id);

      if (allocError) {
        return { data: null, error: allocError.message };
      }
      if (!count || count < 1) {
        return {
          data: null,
          error:
            "ใบตัดหนี้สูญต้องมีรายการบิลที่ตัดชำระอย่างน้อย 1 รายการ",
        };
      }
    }

    const documentApproval = approvalStatusFields(docType);
    const pendingApproval = isPendingApprovalStatus(
      documentApproval.approval_status,
    );

    // Maker-Checker: sensitive doc types stay DRAFT + PENDING until Checker approves
    if (pendingApproval) {
      const nowIso = new Date().toISOString();
      const { error: pendingError } = await supabase
        .from("documents")
        .update({
          approval_status: "PENDING",
          approved_by: null,
          approved_at: null,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "DRAFT");

      if (pendingError) {
        return { data: null, error: pendingError.message };
      }

      fireDocumentAuditLog({
        recordId: id,
        auditEvent: "UPDATE",
        oldData: {
          id: document.id,
          doc_no: document.doc_no,
          doc_type: document.doc_type,
          status: document.status,
          approval_status: null,
        },
        newData: {
          id,
          doc_no: document.doc_no,
          doc_type: docType,
          status: "DRAFT",
          approval_status: "PENDING",
        },
      });

      revalidateApprovalCenterIfPending(true);

      return {
        data: {
          document_id: id,
          document_no: String(document.doc_no),
          status: "DRAFT",
          ledger_count: 0,
          pending_approval: true,
          successMessage: buildIssueSuccessMessage(
            String(document.doc_no),
            true,
          ),
        },
        error: null,
      };
    }

    const issuedStatus = resolveIssuedDocumentStatus(docType);
    const paymentStatus = resolveInitialPaymentStatus(docType);
    const grandTotal = Number(document.grand_total ?? 0);
    const paidAmount =
      paymentStatus === "PAID" ? grandTotal : Number(document.paid_amount ?? 0);
    const storedDocDate = String(document.doc_date ?? "").slice(0, 10);
    const issueDate = /^\d{4}-\d{2}-\d{2}$/.test(storedDocDate)
      ? storedDocDate
      : new Date().toISOString().slice(0, 10);
    const draftDocNo = String(document.doc_no ?? "");
    let needsOfficialNumber = isTemporaryDraftDocNo(draftDocNo);

    if (docType === "ABB" && needsOfficialNumber) {
      const assigned = await assignAbbChannelDocNo(supabase, {
        documentId: id,
        draftDocNo,
        salesChannel: String(document.sales_channel ?? "STORE"),
        docDate: issueDate,
      });
      if (assigned.error || !assigned.docNo) {
        return {
          data: null,
          error: assigned.error ?? "ออกเลขบิลอย่างย่อไม่สำเร็จ",
        };
      }
      needsOfficialNumber = false;
    }

    let skipStockAlreadyIssued = false;
    if (
      (docType === "TAX_INV" || docType === "CS_TAX") &&
      document.ref_document_id
    ) {
      const { data: sourceDoc } = await supabase
        .from("documents")
        .select("id, doc_type, status")
        .eq("id", String(document.ref_document_id))
        .maybeSingle();
      skipStockAlreadyIssued =
        String(sourceDoc?.doc_type ?? "") === "INV_DO" &&
        String(sourceDoc?.status ?? "") === "ISSUED";
    }

    const stockOutLinesRaw =
      isStockOutDocType(docType) && !skipStockAlreadyIssued
        ? lineItems
            .filter((row) => Boolean(row.product_id) && row.is_service_item !== true)
            .map((row) => ({
              product_id: row.product_id as string,
              qty: Math.round(Number(row.qty ?? 0)),
            }))
            .filter((row) => row.qty > 0)
        : [];

    const serviceIds = await loadServiceProductIdSet(
      supabase,
      stockOutLinesRaw.map((row) => row.product_id),
    );
    const stockOutLines = excludeServiceLines(stockOutLinesRaw, serviceIds);

    if (stockOutLines.length > 0) {
      const settingsResult = await getSystemSettings();
      const allowNegative = settingsResult.success
        ? settingsResult.data.allow_negative_inventory
        : false;

      const stockCheck = await assertStockOutAvailability(
        supabase,
        stockOutLines,
        allowNegative,
      );

      if (!stockCheck.ok) {
        return {
          data: null,
          error: stockCheck.error,
        };
      }
    }

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "issue_document_transaction",
      {
        p_document_id: id,
        p_needs_official_no: needsOfficialNumber,
        p_doc_prefix: DOCUMENT_TYPE_PREFIX[docType],
        p_issue_date: issueDate,
        p_issued_status: issuedStatus,
        p_payment_status: paymentStatus,
        p_paid_amount: paidAmount,
        p_approval_status: documentApproval.approval_status,
        p_ledger_lines: stockOutLines.map((row) => ({
          product_id: row.product_id,
          qty: row.qty,
          notes_suffix: `ออกเอกสาร ${issuedStatus}`,
        })),
      },
    );

    if (rpcError) {
      return {
        data: null,
        error: rpcError.message ?? `อัปเดตสถานะเอกสารเป็น ${issuedStatus} ไม่สำเร็จ`,
      };
    }

    const parsed = parseIssueCreditNoteRpc(rpcData);
    if (!parsed.success) {
      return {
        data: null,
        error: parsed.error ?? `อัปเดตสถานะเอกสารเป็น ${issuedStatus} ไม่สำเร็จ`,
      };
    }

    const officialDocNo = parsed.docNo || draftDocNo;
    const ledgerCount = Number.isFinite(parsed.ledgerCount)
      ? parsed.ledgerCount
      : 0;
    const nextStatus = parsed.status || issuedStatus;
    const issuedShipping = await loadSalesShipping(supabase, id);
    if (issuedShipping) {
      const shippingError = await persistSalesShipping(supabase, id, issuedShipping);
      if (shippingError) return { data: null, error: shippingError };
    }

    // Audit Trail (non-blocking) — DRAFT → ISSUED / COMPLETED
    fireDocumentAuditLog({
      recordId: id,
      auditEvent: "ISSUE",
      oldData: {
        id: document.id,
        doc_no: document.doc_no,
        doc_type: document.doc_type,
        status: document.status,
        grand_total: document.grand_total,
        paid_amount: document.paid_amount,
      },
      newData: {
        id,
        doc_no: officialDocNo,
        doc_type: docType,
        status: nextStatus,
        payment_status: paymentStatus,
        paid_amount: paidAmount,
        ...(needsOfficialNumber ? { doc_date: issueDate } : {}),
      },
    });

    revalidateApprovalCenterIfPending(pendingApproval);
    revalidateStockSurfaces();
    if (
      STOCK_SYNC_DOC_TYPES.has(docType) &&
      ledgerCount === 0 &&
      stockOutLines.length > 0
    ) {
      const syncError = await syncDocumentStockLedger(supabase, id);
      if (syncError) return { data: null, error: syncError };
    }

    return {
      data: {
        document_id: id,
        document_no: officialDocNo,
        status: nextStatus,
        ledger_count: ledgerCount,
        pending_approval: pendingApproval,
        successMessage: buildIssueSuccessMessage(officialDocNo, pendingApproval, {
          ledgerCount,
        }),
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ออกเอกสาร (issueDocument) ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

const STOCK_SYNC_DOC_TYPES = new Set(["INV_DO", "TAX_INV", "CS_TAX", "ABB"]);

function revalidateStockSurfaces() {
  revalidatePath("/inventory/ledger");
  revalidatePath("/products");
}

/** Cloud RPC `sync_document_stock_ledger` — ฐาน local ที่ยังไม่มีฟังก์ชันจะข้ามไป */
async function syncDocumentStockLedger(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
): Promise<string | null> {
  const rpcClient = supabase as unknown as {
    rpc: (
      fn: "sync_document_stock_ledger",
      args: { p_document_id: string },
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const result = await rpcClient.rpc("sync_document_stock_ledger", {
    p_document_id: documentId,
  });
  if (result.error) {
    if (/Could not find the function|PGRST202|does not exist/i.test(result.error.message)) {
      return null;
    }
    return result.error.message;
  }
  if (result.data && typeof result.data === "object" && !Array.isArray(result.data)) {
    const row = result.data as Record<string, unknown>;
    if (row.success === false || row.ok === false) {
      return typeof row.error === "string" && row.error.trim()
        ? row.error
        : "ซิงก์การตัดสต็อกจากเอกสารไม่สำเร็จ";
    }
    if (typeof row.error === "string" && row.error.trim()) return row.error;
  }
  return null;
}

function parseIssueCreditNoteRpc(rpcData: unknown): {
  success: boolean;
  docNo: string | null;
  status: DocumentStatus | null;
  ledgerCount: number;
  error: string | null;
} {
  if (rpcData == null) {
    return {
      success: true,
      docNo: null,
      status: "ISSUED",
      ledgerCount: 0,
      error: null,
    };
  }

  if (typeof rpcData === "string") {
    const trimmed = rpcData.trim();
    if (!trimmed) {
      return {
        success: true,
        docNo: null,
        status: "ISSUED",
        ledgerCount: 0,
        error: null,
      };
    }
    try {
      return parseIssueCreditNoteRpc(JSON.parse(trimmed) as unknown);
    } catch {
      return {
        success: true,
        docNo: trimmed,
        status: "ISSUED",
        ledgerCount: 0,
        error: null,
      };
    }
  }

  if (typeof rpcData !== "object") {
    return {
      success: true,
      docNo: null,
      status: "ISSUED",
      ledgerCount: 0,
      error: null,
    };
  }

  const payload = rpcData as Record<string, unknown>;
  const errorRaw = payload.error ?? payload.message ?? null;
  const error =
    errorRaw != null && String(errorRaw).trim()
      ? String(errorRaw).trim()
      : null;
  const successFlag = payload.success;
  const success =
    successFlag === false || successFlag === "false" ? false : error == null;
  const statusRaw = payload.status != null ? String(payload.status) : "ISSUED";

  return {
    success,
    docNo:
      payload.doc_no != null
        ? String(payload.doc_no)
        : payload.document_no != null
          ? String(payload.document_no)
          : null,
    status: statusRaw as DocumentStatus,
    ledgerCount: Number(
      payload.ledger_count ??
        payload.reversed_count ??
        payload.inventory_count ??
        payload.posted_count ??
        0,
    ),
    error,
  };
}

/**
 * Phase 18 — ISSUE Credit Note via Cloud RPC `issue_credit_note_transaction`.
 * Service Role (`supabaseAdmin`) bypasses RLS. Actor from Auth Session only.
 * Late Numbering / inventory return / AR reduction are handled inside the RPC.
 */
export async function issueCreditNoteAction(
  documentId: string,
): Promise<IssueDocumentResult> {
  try {
    documentId = documentId?.trim() ?? "";
    if (!documentId) {
      return { data: null, error: "ไม่พบรหัสเอกสาร (document_id)" };
    }

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }
    const userId = owner.userId;

    const supabaseAdmin = createSupabaseServerClient();

    const { data: beforeDoc, error: beforeError } = await supabaseAdmin
      .from("documents")
      .select("id, doc_no, doc_type, status, grand_total, ref_document_id")
      .eq("id", documentId)
      .maybeSingle();

    if (beforeError) {
      return { data: null, error: beforeError.message };
    }
    if (!beforeDoc) {
      return { data: null, error: "ไม่พบเอกสารใบลดหนี้" };
    }
    if (String(beforeDoc.doc_type ?? "") !== "CN") {
      return {
        data: null,
        error: "issueCreditNoteAction ใช้ได้เฉพาะเอกสารประเภท CN",
      };
    }
    if (String(beforeDoc.status ?? "") !== "DRAFT") {
      return {
        data: null,
        error: `ออกใบลดหนี้ได้เฉพาะสถานะ DRAFT (ปัจจุบัน: ${String(beforeDoc.status ?? "—")})`,
      };
    }

    const rpcPayload = {
      p_document_id: documentId,
      p_user_id: userId,
    };
    console.log("RPC_PAYLOAD:", rpcPayload);
    const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc(
      "issue_credit_note_transaction",
      rpcPayload,
    );

    if (rpcError) {
      return {
        data: null,
        error:
          "DB Error: " +
          rpcError.message +
          " | Details: " +
          rpcError.details,
      };
    }

    const parsed = parseIssueCreditNoteRpc(rpcData);
    if (!parsed.success) {
      return {
        data: null,
        error: parsed.error ?? "ออกใบลดหนี้ไม่สำเร็จ",
      };
    }

    const docNo = parsed.docNo || String(beforeDoc.doc_no ?? "");
    const nextStatus: DocumentStatus = parsed.status || "ISSUED";
    const ledgerCount = Number.isFinite(parsed.ledgerCount)
      ? parsed.ledgerCount
      : 0;

    revalidatePath("/sales");
    revalidatePath(`/sales/${encodeURIComponent(String(beforeDoc.doc_no ?? ""))}`);
    revalidatePath(`/sales/${encodeURIComponent(docNo)}`);

    fireDocumentAuditLog({
      recordId: documentId,
      auditEvent: "ISSUE",
      oldData: (beforeDoc as Record<string, unknown> | null) ?? null,
      newData: {
        ...(beforeDoc ?? {}),
        id: documentId,
        doc_no: docNo,
        status: nextStatus,
      },
    });

    return {
      data: {
        document_id: documentId,
        document_no: docNo,
        status: nextStatus,
        ledger_count: ledgerCount,
        successMessage:
          `ออกใบลดหนี้ ${docNo} สำเร็จ` +
          (ledgerCount > 0 ? ` — รับคืนสต็อก ${ledgerCount} รายการ` : ""),
      },
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error:
        err instanceof Error
          ? err.message
          : "ออกใบลดหนี้ (issueCreditNoteAction) ไม่สำเร็จ",
    };
  }
}

async function loadBilledSalesDocNos(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  docNos: string[],
): Promise<Set<string>> {
  const billed = new Set<string>();
  if (docNos.length === 0) return billed;
  const { data: headers, error: headerError } = await supabase
    .from("doc_headers")
    .select("id, doc_no")
    .in("doc_no", docNos);
  if (headerError || !headers?.length) return billed;

  const docNoByHeaderId = new Map<string, string>();
  for (const header of headers) {
    const id = String(header.id ?? "");
    const docNo = String(header.doc_no ?? "").trim();
    if (id && docNo) docNoByHeaderId.set(id, docNo);
  }
  const headerIds = [...docNoByHeaderId.keys()];
  if (headerIds.length === 0) return billed;

  const { data: links, error: linkError } = await supabase
    .from("billing_note_items")
    .select("invoice_id")
    .in("invoice_id", headerIds);
  if (linkError || !links) return billed;
  for (const link of links) {
    const docNo = docNoByHeaderId.get(String(link.invoice_id ?? ""));
    if (docNo) billed.add(docNo);
  }
  return billed;
}

/**
 * Edit the header of an issued sales document without VOID.
 * Money columns stay as stored unless the caller sends them.
 */
export async function updateSalesDocumentDirect(input: {
  document_id: string;
  doc_date: string;
  notes: string | null;
  reference_no?: string | null;
  handwritten_doc_ref?: string | null;
  payment_channel?: string | null;
  receiving_bank_label?: string | null;
  bank_account_id?: string | null;
  slip_url?: string | null;
  discount_amount: number;
  shipping_fee?: number | null;
  shipping_method?: string | null;
  shipping_tracking_no?: string | null;
  rounding_difference?: number | null;
  vat_type?: string | null;
}) {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };

    const documentId = input.document_id?.trim() ?? "";
    const docDate = input.doc_date?.trim() ?? "";
    if (!documentId) return { data: null, error: "ไม่พบรหัสเอกสาร" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) {
      return { data: null, error: "วันที่เอกสารไม่ถูกต้อง" };
    }
    const discountAmount = Math.round(Number(input.discount_amount) * 100) / 100;
    if (!Number.isFinite(discountAmount) || discountAmount < 0) {
      return { data: null, error: "ส่วนลดท้ายบิลต้องเป็นตัวเลขไม่ติดลบ" };
    }
    const shipping = normalizeSalesShipping(input);
    if (shipping.shipping_fee < 0) {
      return { data: null, error: "ค่าขนส่งต้องเป็นตัวเลขไม่ติดลบ" };
    }
    const vatType = isVatCalculationType(String(input.vat_type ?? ""))
      ? input.vat_type
      : null;

    const supabase = createSupabaseServerClient();
    const notes = input.notes?.trim() ?? "";
    const referenceNo = input.reference_no?.trim() ?? "";
    const handwrittenDocRef = normalizeHandwrittenDocRef(input.handwritten_doc_ref);
    const paymentChannel = input.payment_channel?.trim() || null;
    const cashReceipt = paymentChannel === "CASH";
    const rpcClient = supabase as unknown as {
      rpc: (
        fn: "update_sales_document_direct",
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const { data: currentRow } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", documentId)
      .maybeSingle();
    const previousDocNo = String(currentRow?.doc_no ?? "").trim();

    const saved = await rpcClient.rpc("update_sales_document_direct", {
      p_document_id: documentId,
      p_doc_date: docDate,
      p_notes: notes,
      p_remark: notes,
      p_reference_no: referenceNo || null,
      p_handwritten_doc_ref: handwrittenDocRef,
      p_payment_channel: paymentChannel,
      p_receiving_bank_label: cashReceipt
        ? CASH_RECEIPT_LABEL
        : input.receiving_bank_label?.trim() || null,
      p_bank_account_id: cashReceipt ? null : input.bank_account_id?.trim() || null,
      p_slip_url: input.slip_url?.trim() || null,
      p_discount_amount: discountAmount,
      p_shipping_fee: shipping.shipping_fee,
      p_shipping_method: shipping.shipping_method,
      p_shipping_vat_mode: shipping.shipping_vat_mode,
      p_shipping_tracking_no: shipping.shipping_tracking_no,
      p_rounding_difference:
        input.rounding_difference == null
          ? null
          : Math.round(Number(input.rounding_difference) * 100) / 100,
      p_vat_type: vatType,
    });
    if (saved.error) return { data: null, error: saved.error.message };

    const docNo = readIssuedDocNo(saved.data) || previousDocNo;
    revalidatePath("/sales");
    revalidatePath("/finance/deposits");
    revalidatePath("/sales/orders");
    if (previousDocNo) {
      revalidatePath(`/sales/${encodeURIComponent(previousDocNo)}`);
    }
    if (docNo && docNo !== previousDocNo) {
      revalidatePath(`/sales/${encodeURIComponent(docNo)}`);
    }
    return {
      data: { document_id: documentId, document_no: docNo, doc_no: docNo },
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "แก้ไขหัวบิลขายไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * List sales documents across the whole table.
 * Search, payment filter, sort, and page are applied in Postgres
 * (Service Role only — Zero Client-Side Fetching).
 */
export async function getSalesDocuments(
  filters?: DocumentListFilters,
  limit = 50,
): Promise<GetSalesDocumentsResult> {
  try {
    const page = Math.max(1, Number(filters?.page) || 1);
    const pageSize = Math.min(
      Math.max(Number(filters?.pageSize ?? limit) || 50, 10),
      500,
    );
    const offset = (page - 1) * pageSize;
    const search = sanitizeSearch(filters?.search?.trim() ?? "");
    const from = normalizeDateParam(filters?.from);
    const to = normalizeDateParam(filters?.to);
    const paymentStatus = filters?.paymentStatus ?? "ALL";
    const sortBy = filters?.sortBy ?? "doc_date";
    const sortDir = filters?.sortDir === "asc" ? "asc" : "desc";
    const ascending = sortDir === "asc";

    const supabase = createSupabaseServerClient();

    let contactIds: string[] = [];
    if (search) {
      const { data: matchedContacts, error: contactError } = await supabase
        .from("contacts")
        .select("id")
        .or(`company_name.ilike.%${search}%,nickname.ilike.%${search}%`)
        .limit(500);

      if (contactError) {
        return { data: [], error: contactError.message, page, pageSize };
      }
      contactIds = (matchedContacts ?? []).map((c) => c.id as string);
    }

    const requestedTypes = filters?.docTypes?.filter((value) =>
      (SALES_DOC_TYPES as readonly string[]).includes(value),
    );
    const docTypes =
      requestedTypes && requestedTypes.length > 0
        ? requestedTypes
        : [...SALES_DOC_TYPES];
    const pattern = search ? `%${search}%` : "";

    async function loadRows(includeHandwritten: boolean) {
      const selectSql = `
        id,
        doc_no,
        doc_type,
        status,
        is_voided,
        doc_date,
        created_at,
        grand_total,
        payment_status,
        contact_id,
        reference_no,
        ${includeHandwritten ? "handwritten_doc_ref," : ""}
        ecommerce_buyer_name,
        contacts:contact_id (
          company_name
        )
      `;
      let query = supabase
        .from("documents")
        .select(selectSql, { count: "exact" })
        .in("doc_type", docTypes);

      if (paymentStatus === "UNPAID") {
        query = query
          .in("payment_status", ["UNPAID", "PARTIAL", "Pending"])
          .not("status", "in", "(VOID,CANCELLED)");
      } else if (paymentStatus === "PAID") {
        query = query
          .eq("payment_status", "PAID")
          .not("status", "in", "(VOID,CANCELLED)");
      } else if (paymentStatus === "VOID") {
        query = query.or(
          "status.eq.VOID,status.eq.CANCELLED,payment_status.eq.VOID",
        );
      } else if (paymentStatus === "DRAFT") {
        query = query.eq("status", "DRAFT");
      }
      if (paymentStatus !== "VOID") {
        query = query.or(
          "doc_no.not.like.DRAFT-%,status.not.in.(VOID,CANCELLED)",
        );
      }

      if (search) {
        const parts = [
          `doc_no.ilike.${pattern}`,
          `reference_no.ilike.${pattern}`,
          `ecommerce_buyer_name.ilike.${pattern}`,
          `notes.ilike.${pattern}`,
        ];
        if (includeHandwritten) parts.push(`handwritten_doc_ref.ilike.${pattern}`);
        if (contactIds.length > 0) {
          parts.push(`contact_id.in.(${contactIds.join(",")})`);
        }
        query = query.or(parts.join(","));
      }
      if (from) query = query.gte("doc_date", from);
      if (to) query = query.lte("doc_date", to);

      if (sortBy === "doc_no") {
        query = query
          .order("doc_no", { ascending })
          .order("doc_date", { ascending: false });
      } else if (sortBy === "grand_total") {
        query = query
          .order("grand_total", { ascending })
          .order("doc_date", { ascending: false });
      } else if (sortBy === "created_at") {
        query = query.order("created_at", { ascending });
      } else {
        query = query
          .order("doc_date", { ascending })
          .order("doc_no", { ascending })
          .order("created_at", { ascending });
      }

      return query.range(offset, offset + pageSize - 1);
    }

    const unpaidQuery = supabase
      .from("documents")
      .select("id", { count: "exact", head: true })
      .in("doc_type", docTypes)
      .in("payment_status", ["UNPAID", "PARTIAL", "Pending"])
      .not("status", "in", "(VOID,CANCELLED)");
    const draftQuery = supabase
      .from("documents")
      .select("id", { count: "exact", head: true })
      .in("doc_type", docTypes)
      .eq("status", "DRAFT");

    const [firstPage, unpaidResult, draftResult] = await Promise.all([
      loadRows(true),
      unpaidQuery,
      draftQuery,
    ]);
    let loaded = firstPage;
    if (loaded.error && /handwritten_doc_ref/i.test(loaded.error.message)) {
      loaded = await loadRows(false);
    }

    const unpaidCount = unpaidResult.count ?? 0;
    const draftCount = draftResult.count ?? 0;
    const { data, error, count } = loaded;

    if (error) {
      return {
        data: [],
        error: error.message,
        totalCount: 0,
        unpaidCount,
        draftCount,
        page,
        pageSize,
      };
    }

    const list = (data ?? []) as unknown as Array<{
      id: string;
      doc_no: string;
      doc_type: string;
      status: string;
      is_voided?: boolean | null;
      doc_date: string;
      created_at: string;
      grand_total: number | null;
      payment_status: string | null;
      contact_id: string;
      reference_no?: string | null;
      handwritten_doc_ref?: string | null;
      ecommerce_buyer_name?: string | null;
      contacts:
        | { company_name?: string | null }
        | { company_name?: string | null }[]
        | null;
    }>;
    const docNos = list
      .map((row) => String(row.doc_no ?? "").trim())
      .filter((docNo) => docNo.length > 0);
    const billedDocNos = await loadBilledSalesDocNos(supabase, docNos);

    const rows: SalesDocumentListItem[] = list.map((row) => {
      const contact = Array.isArray(row.contacts)
        ? row.contacts[0]
        : row.contacts;
      const docNo = row.doc_no as string;

      return {
        id: row.id as string,
        doc_no: docNo,
        doc_type: row.doc_type as DocumentType,
        status: row.status as DocumentStatus,
        is_voided: row.is_voided === true,
        doc_date: row.doc_date as string,
        created_at: row.created_at as string,
        grand_total: Number(row.grand_total ?? 0),
        contact_id: row.contact_id as string,
        customer_name: formatRetailWalkInCustomerName(
          (contact as { company_name?: string | null } | null)?.company_name,
          (row as { ecommerce_buyer_name?: string | null }).ecommerce_buyer_name,
        ) || null,
        payment_status: String(row.payment_status ?? "UNPAID"),
        is_billed: billedDocNos.has(docNo),
        reference_no:
          row.reference_no == null || String(row.reference_no).trim() === ""
            ? null
            : String(row.reference_no),
        handwritten_doc_ref:
          row.handwritten_doc_ref == null || String(row.handwritten_doc_ref).trim() === ""
            ? null
            : String(row.handwritten_doc_ref),
      };
    });

    return {
      data: rows,
      error: null,
      totalCount: count ?? rows.length,
      unpaidCount,
      draftCount,
      page,
      pageSize,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ดึงรายการเอกสารขายไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/**
 * List purchase documents (newest first) with vendor name.
 * Optional URL-driven filters: search (doc_no / vendor name), doc_date from/to.
 * Note: documents has no dedicated vendor-ref column yet — search uses doc_no only
 * (+ contact name match). Vendor ref for display is parsed from notes.
 * Service Role only — Zero Client-Side Fetching.
 */
export async function getPurchaseDocuments(
  filters?: DocumentListFilters,
  limit = 50,
): Promise<GetPurchaseDocumentsResult> {
  try {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const search = sanitizeSearch(filters?.search?.trim() ?? "");
    const from = normalizeDateParam(filters?.from);
    const to = normalizeDateParam(filters?.to);

    const supabase = createSupabaseServerClient();

    let contactIds: string[] = [];
    if (search) {
      const { data: matchedContacts, error: contactError } = await supabase
        .from("contacts")
        .select("id")
        .or(`company_name.ilike.%${search}%,nickname.ilike.%${search}%`)
        .limit(200);

      if (contactError) {
        return { data: [], error: contactError.message };
      }
      contactIds = (matchedContacts ?? []).map((c) => c.id as string);
    }

    const listSelect = (includeTax: boolean, includeTier: boolean) =>
      `
        id,
        doc_no,
        notes,
        attachment_url,
        reference_no,
        doc_type,
        status,
        doc_date,
        created_at,
        grand_total,
        net_before_vat,
        vat_amount,
        contact_id,
        ${includeTier ? "accounting_tax_tier," : ""}
        ${includeTax ? "tax_invoice_status, tax_invoice_no," : ""}
        contacts:contact_id (
          company_name
        )
      `;

    const runList = (includeTax: boolean, includeTier: boolean) => {
      let query = supabase
        .from("documents")
        .select(listSelect(includeTax, includeTier))
        .in("doc_type", [...PURCHASE_DOC_TYPES]);

      if (search) {
        const pattern = `%${search}%`;
        if (contactIds.length > 0) {
          query = query.or(
            `doc_no.ilike.${pattern},contact_id.in.(${contactIds.join(",")})`,
          );
        } else {
          query = query.ilike("doc_no", pattern);
        }
      }
      if (from) query = query.gte("doc_date", from);
      if (to) query = query.lte("doc_date", to);
      return query.order("created_at", { ascending: false }).limit(safeLimit);
    };

    let { data, error } = await runList(true, true);
    if (error && /accounting_tax_tier|schema cache|42703/i.test(error.message)) {
      const withoutTier = await runList(true, false);
      data = withoutTier.data;
      error = withoutTier.error;
    }
    if (error && /tax_invoice_status|tax_invoice_no|schema cache|42703/i.test(error.message)) {
      const fallback = await runList(false, false);
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      return { data: [], error: error.message };
    }

    const rows: PurchaseDocumentListItem[] = ((data ?? []) as unknown as Array<{
      id: string;
      doc_no: string;
      notes: string | null;
      attachment_url: string | null;
      reference_no?: string | null;
      doc_type: string;
      status: string;
      doc_date: string;
      created_at: string;
      grand_total: number | null;
      net_before_vat?: number | null;
      vat_amount?: number | null;
      contact_id: string;
      tax_invoice_status?: string | null;
      tax_invoice_no?: string | null;
      accounting_tax_tier?: string | null;
      contacts:
        | { company_name?: string | null }
        | { company_name?: string | null }[]
        | null;
    }>).map((row) => {
      const contact = Array.isArray(row.contacts)
        ? row.contacts[0]
        : row.contacts;
      const notes = (row.notes as string | null) ?? null;
      const visibleNotes = splitBillNotes(notes).notes;
      const vendorRefMatch = visibleNotes.match(/อ้างอิงบิลซัพพลายเออร์:\s*(.+)$/m);
      const columnRef = String((row as { reference_no?: string | null }).reference_no ?? "").trim();
      const vendorRef = columnRef || vendorRefMatch?.[1]?.trim() || null;
      const taxStatus = String(
        (row as { tax_invoice_status?: string | null }).tax_invoice_status ?? "",
      ).trim().toUpperCase();
      const taxInvoiceNo = String(
        (row as { tax_invoice_no?: string | null }).tax_invoice_no ?? "",
      ).trim();

      return {
        id: row.id as string,
        doc_no: row.doc_no as string,
        reference_no: vendorRef,
        tax_invoice_status:
          taxStatus === "TAX_READY" ||
          taxStatus === "PENDING_TAX_INVOICE" ||
          taxStatus === "CONSOLIDATED_CHILD"
            ? taxStatus
            : null,
        tax_invoice_no: taxInvoiceNo || null,
        doc_type: row.doc_type as DocumentType,
        status: row.status as DocumentStatus,
        doc_date: row.doc_date as string,
        created_at: row.created_at as string,
        grand_total: Number(row.grand_total ?? 0),
        net_before_vat: row.net_before_vat == null ? null : Number(row.net_before_vat),
        vat_amount: row.vat_amount == null ? null : Number(row.vat_amount),
        contact_id: row.contact_id as string,
        vendor_name:
          (contact as { company_name?: string | null } | null)?.company_name ??
          null,
        bill_attachment_urls: billUrlsFromNotes(
          notes,
          (row.attachment_url as string | null) ?? null,
        ),
        accounting_tax_tier: String(row.accounting_tax_tier ?? "").trim() || null,
      };
    });

    return { data: rows, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ดึงรายการเอกสารซื้อไม่สำเร็จ";
    return { data: [], error: message };
  }
}

function normalizeDateParam(value?: string): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  return trimmed;
}

/** Strip ILIKE / PostgREST filter metacharacters from user search. */
function sanitizeSearch(value: string): string {
  return value
    .replace(/[%_,()"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type SalesDepositApply = {
  deposit_deducted: number;
  deposit_net_deducted: number;
  deposit_vat_deducted: number;
  deposit_doc_id: string | null;
};

async function loadStoredSalesDeposit(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  documentId: string,
): Promise<SalesDepositApply> {
  const { data, error } = await supabase
    .from("documents")
    .select(
      "deposit_deducted, deposit_net_deducted, deposit_vat_deducted, deposit_doc_id",
    )
    .eq("id", documentId)
    .maybeSingle();
  if (error || !data) return emptyDepositApply();
  const row = data as {
    deposit_deducted?: number | string | null;
    deposit_net_deducted?: number | string | null;
    deposit_vat_deducted?: number | string | null;
    deposit_doc_id?: string | null;
  };
  return {
    deposit_deducted: Number(row.deposit_deducted ?? 0),
    deposit_net_deducted: Number(row.deposit_net_deducted ?? 0),
    deposit_vat_deducted: Number(row.deposit_vat_deducted ?? 0),
    deposit_doc_id: row.deposit_doc_id ? String(row.deposit_doc_id) : null,
  };
}

function emptyDepositApply(): SalesDepositApply {
  return {
    deposit_deducted: 0,
    deposit_net_deducted: 0,
    deposit_vat_deducted: 0,
    deposit_doc_id: null,
  };
}

function readDepositNumber(
  row: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const key of keys) {
    if (row[key] == null || row[key] === "") continue;
    const value = Number(row[key]);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * รวมใบ DEP_IN ที่ยังไม่ยกเลิกของใบ SO
 * ใช้ RPC `get_sales_order_deposit_summary` ก่อน แล้วค่อยอ่านเอกสารตรง
 */
async function loadSalesOrderDepositSummary(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  soDocumentId: string,
): Promise<SalesDepositApply> {
  const empty = emptyDepositApply();
  const id = soDocumentId.trim();
  if (!id) return empty;

  const rpc = await supabase.rpc("get_sales_order_deposit_summary", {
    p_so_document_id: id,
  });
  const rpcRow = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
  if (!rpc.error && rpcRow && typeof rpcRow === "object") {
    const record = rpcRow as Record<string, unknown>;
    const gross = readDepositNumber(record, [
      "total_deposit_gross",
      "deposit_deducted",
      "deposit_gross",
      "grand_total",
    ]);
    if (gross != null && gross > 0) {
      const net = readDepositNumber(record, [
        "total_deposit_net",
        "deposit_net_deducted",
        "deposit_net",
        "net_before_vat",
      ]);
      const vat = readDepositNumber(record, [
        "total_deposit_vat",
        "deposit_vat_deducted",
        "deposit_vat",
        "vat_amount",
      ]);
      const docId = record.latest_deposit_doc_id ?? record.deposit_doc_id ?? record.id;
      return {
        deposit_deducted: Math.round(gross * 100) / 100,
        deposit_net_deducted: net != null ? Math.round(Math.max(0, net) * 100) / 100 : 0,
        deposit_vat_deducted: vat != null ? Math.round(Math.max(0, vat) * 100) / 100 : 0,
        deposit_doc_id: typeof docId === "string" && docId ? docId : null,
      };
    }
  }

  const { data: rows, error } = await supabase
    .from("documents")
    .select(
      "id, doc_no, doc_date, status, grand_total, net_before_vat, vat_amount, vat_type, created_at",
    )
    .eq("doc_type", "DEP_IN")
    .eq("ref_document_id", id)
    .order("created_at", { ascending: false });

  const deposits = (rows ?? []).filter((row) => {
    const status = String(row.status ?? "");
    return status !== "VOID" && status !== "CANCELLED";
  });

  let fromRows = empty;
  if (!error && deposits.length > 0) {
    let gross = 0;
    let net = 0;
    let vat = 0;
    for (const row of deposits) {
      const rowGross = Number(row.grand_total ?? 0);
      const rowNet = Number(row.net_before_vat ?? 0);
      const rowVat = Number(row.vat_amount ?? 0);
      gross += Number.isFinite(rowGross) ? rowGross : 0;
      if (String(row.vat_type ?? "") === "INCLUSIVE" && rowNet + rowVat > 0) {
        net += rowNet;
        vat += rowVat;
      } else if (rowGross > 0) {
        const splitVat = Math.round(rowGross * (7 / 107) * 100) / 100;
        vat += splitVat;
        net += Math.round((rowGross - splitVat) * 100) / 100;
      }
    }
    fromRows = {
      deposit_deducted: Math.round(gross * 100) / 100,
      deposit_net_deducted: Math.round(net * 100) / 100,
      deposit_vat_deducted: Math.round(vat * 100) / 100,
      deposit_doc_id: deposits[0]?.id ? String(deposits[0].id) : null,
    };
  }

  return fromRows;
}

/**
 * Convert a source document into a new DRAFT target document, copying
 * header commercial fields + line items. Supported lineage:
 *   QT (COMPLETED) → SO
 *   SO (ISSUED)    → INV_DO / TAX_INV / CS_TAX / ABB
 * Service Role only — Zero Client-Side Fetching.
 */
async function copySalesSettlementFields(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  sourceId: string,
  targetId: string,
): Promise<string | null> {
  const reader = supabase as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (
          column: string,
          value: string,
        ) => {
          maybeSingle: () => Promise<{
            data: Record<string, unknown> | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
  const loaded = await reader
    .from("documents")
    .select(
      "payment_channel, bank_account_id, receiving_bank_label, reference_no, handwritten_doc_ref, original_receipt_url, wht_rate, wht_amount, net_received_amount, rounding_difference, wht_attachment_url, wht_status",
    )
    .eq("id", sourceId)
    .maybeSingle();
  if (loaded.error || !loaded.data) return loaded.error?.message ?? null;
  const row = loaded.data;
  const whtAmount = Number(row.wht_amount ?? 0);
  let patch: Record<string, unknown> = {
    payment_channel: row.payment_channel ?? null,
    bank_account_id: row.bank_account_id ?? null,
    receiving_bank_label: row.receiving_bank_label ?? null,
    // เลขสลิปโอน (reference_no) กับเลขบิลมือ (handwritten_doc_ref) เป็นคนละคอลัมน์ — ห้ามเอา reference_no ไปทับเลขบิลมือ
    reference_no:
      row.reference_no == null || String(row.reference_no).trim() === ""
        ? null
        : String(row.reference_no),
    handwritten_doc_ref:
      row.handwritten_doc_ref == null || String(row.handwritten_doc_ref).trim() === ""
        ? null
        : String(row.handwritten_doc_ref),
    original_receipt_url: row.original_receipt_url ?? null,
    wht_rate: Number(row.wht_rate ?? 0),
    wht_amount: whtAmount,
    net_received_amount: Number(row.net_received_amount ?? 0),
    rounding_difference: Number(row.rounding_difference ?? 0),
    wht_attachment_url: row.wht_attachment_url ?? null,
    wht_status:
      row.wht_status ?? (whtAmount > 0 ? "PENDING_CERT" : "NONE"),
  };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { error } = await supabase
      .from("documents")
      .update(patch as never)
      .eq("id", targetId);
    if (!error) return null;
    const missing = /Could not find the '([^']+)' column/i.exec(error.message)?.[1];
    if (missing && missing in patch) {
      delete patch[missing];
      patch = { ...patch };
      continue;
    }
    return error.message;
  }
  return "คัดลอกข้อมูลชำระเงินและใบหัก ณ ที่จ่ายไม่สำเร็จ";
}

function normalizeConversionDate(value: unknown): string | null {
  const text = String(value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/**
 * วันที่เอกสารต่อยอดอยู่ใหงวดเดือนเดียวกับเอกสารต้นทาง
 * RPC คืน last_payment_date ของ SO หรือวันที่ใน YYMM เดียวกันเท่านั้น
 */
async function recommendConversionDate(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  sourceId: string,
  sourceDocDate: string,
  lastPaymentDate: string | null,
  targetDocType: ConvertTargetDocType,
): Promise<string> {
  const sourceDate =
    normalizeConversionDate(sourceDocDate) ??
    new Date().toISOString().slice(0, 10);

  const rpcClient = supabase as unknown as {
    rpc: (
      fn: "get_recommended_conversion_date",
      args: { p_source_doc_id: string; p_target_doc_type: string },
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const rpc = await rpcClient.rpc("get_recommended_conversion_date", {
    p_source_doc_id: sourceId,
    p_target_doc_type: targetDocType,
  });
  if (!rpc.error) {
    const raw = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
    const fromRpc =
      typeof raw === "string" || typeof raw === "number"
        ? normalizeConversionDate(raw)
        : raw && typeof raw === "object"
          ? normalizeConversionDate(
              (raw as Record<string, unknown>).get_recommended_conversion_date ??
                (raw as Record<string, unknown>).doc_date ??
                (raw as Record<string, unknown>).recommended_date,
            )
          : null;
    if (fromRpc && fromRpc.slice(0, 7) === sourceDate.slice(0, 7)) return fromRpc;
  }

  const paidOn = normalizeConversionDate(lastPaymentDate);
  if (paidOn && paidOn.slice(0, 7) === sourceDate.slice(0, 7)) return paidOn;
  return sourceDate;
}

export async function convertDocument(
  sourceDocId: string,
  targetDocType: ConvertTargetDocType,
  targetDocDate?: string | null,
  vatType?: string | null,
): Promise<ConvertDocumentResult> {
  try {
    const id = sourceDocId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสเอกสารต้นทาง" };
    }
    if (!isConvertTargetDocType(targetDocType)) {
      return {
        data: null,
        error: "ประเภทเอกสารปลายทางไม่ถูกต้อง (รองรับ SO, INV_DO, TAX_INV, CS_TAX, ABB)",
      };
    }

    const supabase = createSupabaseServerClient();

    const sourceSelect = `
        id,
        doc_no,
        doc_type,
        status,
        doc_date,
        due_date,
        contact_id,
        contact_person_id,
        sub_total,
        discount_amount,
        discount_text,
        tax_rate,
        tax_amount,
        wht_rate,
        wht_amount,
        grand_total,
        deposit_deducted,
        vat_type,
        vat_rate,
        total_amount,
        net_before_vat,
        vat_amount,
        notes,
        sales_channel,
        ecommerce_order_no,
        ecommerce_buyer_name,
        tracking_no,
        one_time_address,
        ${COPIED_ITEM_SELECT}
`;
    const { data: source, error: sourceError } = await loadCopySourceDocument(
      supabase,
      id,
      sourceSelect.includes("last_payment_date")
        ? sourceSelect
        : sourceSelect.replace("doc_date,", "doc_date,\n        last_payment_date,"),
    );

    if (sourceError) {
      return { data: null, error: sourceError.message };
    }
    if (!source) {
      return { data: null, error: "ไม่พบเอกสารต้นทาง" };
    }
    const sourceLastPaymentDate = normalizeConversionDate(
      (source as { last_payment_date?: string | null }).last_payment_date,
    );

    // ── Validate source doc_type + target combination ──
    const srcType = String(source.doc_type ?? "");
    if (
      !(CONVERTIBLE_SOURCE_DOC_TYPES as readonly string[]).includes(srcType)
    ) {
      return {
        data: null,
        error: "แปลงเอกสารได้เฉพาะ QT, SO หรือ INV_DO เท่านั้น",
      };
    }

    if (srcType === "QT") {
      if (
        !(QT_CONVERT_TARGETS as readonly string[]).includes(targetDocType)
      ) {
        return {
          data: null,
          error: "ใบเสนอราคา (QT) แปลงได้เป็นใบสั่งขาย (SO) เท่านั้น",
        };
      }
      if (source.status !== "COMPLETED") {
        return {
          data: null,
          error: "แปลง QT → SO ได้เมื่อสถานะเป็น COMPLETED เท่านั้น",
        };
      }
    } else if (srcType === "SO") {
      if (
        !(SO_CONVERT_TARGETS as readonly string[]).includes(targetDocType)
      ) {
        return {
          data: null,
          error:
            "ใบสั่งขาย (SO) แปลงได้เป็น INV_DO, TAX_INV, CS_TAX หรือ ABB เท่านั้น",
        };
      }
      if (source.status !== "ISSUED") {
        return {
          data: null,
          error: "แปลง SO → บิลขายได้เมื่อสถานะเป็น ISSUED เท่านั้น",
        };
      }
    } else if (srcType === "INV_DO") {
      if (
        !(INV_DO_CONVERT_TARGETS as readonly string[]).includes(targetDocType)
      ) {
        return {
          data: null,
          error: "ใบส่งของ (INV_DO) แปลงได้เป็น TAX_INV หรือ CS_TAX เท่านั้น",
        };
      }
      if (source.status !== "ISSUED") {
        return {
          data: null,
          error: "แปลง INV_DO เป็นใบกำกับภาษีได้เมื่อสถานะเป็น ISSUED เท่านั้น",
        };
      }
    }
    if (!source.contact_id) {
      return { data: null, error: "เอกสารต้นทางไม่มีข้อมูลลูกค้า" };
    }

    // One active child only — QT already converted cannot convert again.
    const { data: existingChildren, error: childCheckError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type, status")
      .eq("ref_document_id", id)
      .order("created_at", { ascending: false });

    if (childCheckError) {
      return { data: null, error: childCheckError.message };
    }
    const activeChild = (existingChildren ?? []).find((row) => {
      const status = String(row.status ?? "");
      const childType = String(row.doc_type ?? "");
      if (childType === "DEP_IN" || childType === "DEP_OUT") return false;
      return status !== "CANCELLED" && status !== "VOID";
    });
    if (activeChild) {
      const childNo = String(activeChild.doc_no ?? "");
      const srcLabel =
        srcType === "QT"
          ? "ใบเสนอราคา"
          : srcType === "INV_DO"
            ? "ใบส่งของ"
            : "ใบสั่งขาย";
      return {
        data: null,
        error: childNo
          ? `${srcLabel}นี้ถูกนำไปสร้างเป็นเอกสาร ${childNo} แล้ว — ไม่สามารถสร้างต่อยอดซ้ำได้`
          : `${srcLabel}นี้ถูกนำไปสร้างเอกสารต่อยอดแล้ว — ไม่สามารถสร้างซ้ำได้`,
      };
    }

    const explicitDocDate = normalizeConversionDate(targetDocDate);
    const docDate = explicitDocDate
      ? explicitDocDate
      : await recommendConversionDate(
          supabase,
          id,
          String(source.doc_date ?? ""),
          sourceLastPaymentDate,
          targetDocType,
        );
    // Late Numbering — converted target stays DRAFT with temporary doc_no.
    const newDocNo = generateDraftDocumentNo();
    const draftStatus: DocumentStatus = "DRAFT";
    const nowIso = new Date().toISOString();
    const sourceItems = Array.isArray(source.document_items)
      ? source.document_items
      : [];

    const notes =
      typeof source.notes === "string" && source.notes.trim()
        ? source.notes.trim()
        : null;

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }

    const requestedVatType = isVatCalculationType(String(vatType ?? ""))
      ? (vatType as VatCalculationType)
      : null;
    const picksInvoiceVat =
      srcType === "SO" &&
      (targetDocType === "CS_TAX" ||
        targetDocType === "TAX_INV" ||
        targetDocType === "INV_DO") &&
      (requestedVatType === "INCLUSIVE" || requestedVatType === "EXCLUSIVE");
    if (
      picksInvoiceVat &&
      requestedVatType &&
      String(source.vat_type ?? "") !== requestedVatType
    ) {
      const shippingNow =
        (await loadSalesShipping(supabase, source.id)) ?? normalizeSalesShipping({});
      const headerReader = supabase as unknown as {
        from: (table: string) => {
          select: (columns: string) => {
            eq: (column: string, value: string) => {
              maybeSingle: () => Promise<{
                data: {
                  doc_date?: string | null;
                  notes?: string | null;
                  reference_no?: string | null;
                  handwritten_doc_ref?: string | null;
                  payment_channel?: string | null;
                  receiving_bank_label?: string | null;
                  bank_account_id?: string | null;
                  original_receipt_url?: string | null;
                  discount_amount?: number | null;
                  rounding_difference?: number | null;
                } | null;
                error: { message: string } | null;
              }>;
            };
          };
        };
      };
      const headerLoad = await headerReader
        .from("documents")
        .select(
          "doc_date, notes, reference_no, handwritten_doc_ref, payment_channel, receiving_bank_label, bank_account_id, original_receipt_url, discount_amount, rounding_difference",
        )
        .eq("id", source.id)
        .maybeSingle();
      if (headerLoad.error || !headerLoad.data) {
        return {
          data: null,
          error: headerLoad.error?.message ?? "อ่านหัวบิลต้นทางก่อนเปลี่ยนประเภทภาษีไม่สำเร็จ",
        };
      }
      const header = headerLoad.data;
      const synced = await updateSalesDocumentDirect({
        document_id: source.id,
        doc_date: String(header.doc_date ?? source.doc_date ?? "").slice(0, 10),
        notes: typeof header.notes === "string" ? header.notes : null,
        reference_no: header.reference_no ?? null,
        handwritten_doc_ref: header.handwritten_doc_ref ?? null,
        payment_channel: header.payment_channel ?? null,
        receiving_bank_label: header.receiving_bank_label ?? null,
        bank_account_id: header.bank_account_id ?? null,
        slip_url: header.original_receipt_url ?? null,
        discount_amount: Number(header.discount_amount ?? source.discount_amount ?? 0),
        shipping_fee: shippingNow.shipping_fee,
        shipping_method: shippingNow.shipping_method,
        shipping_tracking_no: shippingNow.shipping_tracking_no,
        rounding_difference:
          header.rounding_difference == null ? null : Number(header.rounding_difference),
        vat_type: requestedVatType,
      });
      if (synced.error) return { data: null, error: synced.error };
      source.vat_type = requestedVatType;
    }

    const settlesDeposit =
      (srcType === "SO" &&
        (targetDocType === "INV_DO" ||
          targetDocType === "ABB" ||
          targetDocType === "TAX_INV" ||
          targetDocType === "CS_TAX")) ||
      (srcType === "INV_DO" &&
        (targetDocType === "TAX_INV" || targetDocType === "CS_TAX"));
    const targetVatType: VatCalculationType = picksInvoiceVat && requestedVatType
      ? requestedVatType
      : targetDocType === "TAX_INV" || targetDocType === "CS_TAX"
        ? "EXCLUSIVE"
        : targetDocType === "ABB" || targetDocType === "INV_DO"
          ? "INCLUSIVE"
          : isVatCalculationType(String(source.vat_type ?? ""))
            ? (source.vat_type as VatCalculationType)
            : "EXCLUSIVE";
    const vatRate = Number(source.vat_rate ?? source.tax_rate ?? 7);
    let depositSourceId = String(source.id);
    if (settlesDeposit && srcType === "INV_DO") {
      const { data: parentRow } = await supabase
        .from("documents")
        .select("ref_document_id")
        .eq("id", source.id)
        .maybeSingle();
      const parentId = String(parentRow?.ref_document_id ?? "").trim();
      if (parentId) depositSourceId = parentId;
    }
    const deposit = settlesDeposit
      ? await loadSalesOrderDepositSummary(supabase, depositSourceId)
      : emptyDepositApply();
    const sourceShipping =
      (await loadSalesShipping(supabase, source.id)) ?? normalizeSalesShipping({});
    const billedSourceItems = appendCopiedShippingLine(sourceItems as CopiedDocumentItem[], sourceShipping);
    const storedDeposit = await loadStoredSalesDeposit(supabase, source.id);
    const appliedDeposit: SalesDepositApply =
      storedDeposit.deposit_deducted > 0
        ? {
            deposit_deducted: storedDeposit.deposit_deducted,
            deposit_net_deducted:
              storedDeposit.deposit_net_deducted > 0
                ? storedDeposit.deposit_net_deducted
                : deposit.deposit_net_deducted,
            deposit_vat_deducted:
              storedDeposit.deposit_vat_deducted > 0
                ? storedDeposit.deposit_vat_deducted
                : deposit.deposit_vat_deducted,
            deposit_doc_id: storedDeposit.deposit_doc_id ?? deposit.deposit_doc_id,
          }
        : deposit;
    const goodsSubtotal = billedSourceItems.reduce(
      (sum, item) => sum + Number(item.line_total ?? 0),
      0,
    );
    const sourceVatType: VatCalculationType = isVatCalculationType(
      String(source.vat_type ?? ""),
    )
      ? (source.vat_type as VatCalculationType)
      : "INCLUSIVE";
    const payableVatType: VatCalculationType =
      picksInvoiceVat && requestedVatType
        ? requestedVatType
        : targetDocType === "TAX_INV" || targetDocType === "CS_TAX"
          ? sourceVatType === "EXCLUSIVE"
            ? "EXCLUSIVE"
            : "INCLUSIVE"
          : targetVatType;
    const payable = settlesDeposit
      ? salesPayableTotals({
          goodsSubtotal,
          discountAmount: Number(source.discount_amount ?? 0),
          depositDeducted: appliedDeposit.deposit_deducted,
          depositNetDeducted: appliedDeposit.deposit_net_deducted,
          vatType: payableVatType,
          vatRate: Number.isFinite(vatRate) ? vatRate : 7,
          shippingFee: sourceShipping.shipping_fee,
        })
      : null;

    const ecommerce = ecommerceFieldsFromSource(source);

    const { data: created, error: createError } = await supabase
      .from("documents")
      .insert({
        doc_no: newDocNo,
        doc_type: targetDocType,
        status: draftStatus,
        doc_date: docDate,
        due_date: source.due_date ?? null,
        contact_id: source.contact_id,
        contact_person_id: source.contact_person_id ?? null,
        ref_document_id: source.id,
        ref_doc_id: source.id,
        sub_total: payable
          ? payable.goods_subtotal
          : Number(source.sub_total ?? 0),
        discount_amount: payable
          ? payable.discount_amount
          : Number(source.discount_amount ?? 0),
        discount_text: source.discount_text ?? null,
        tax_rate: payable
          ? Number.isFinite(vatRate)
            ? vatRate
            : 7
          : Number(source.tax_rate ?? 7),
        tax_amount: payable
          ? payable.vat_amount
          : Number(source.tax_amount ?? 0),
        wht_rate: Number(source.wht_rate ?? 0),
        wht_amount: Number(source.wht_amount ?? 0),
        grand_total: payable
          ? payable.grand_total
          : Number(source.grand_total ?? 0),
        deposit_deducted: payable
          ? appliedDeposit.deposit_deducted
          : Number(source.deposit_deducted ?? 0),
        deposit_net_deducted: payable ? appliedDeposit.deposit_net_deducted : 0,
        deposit_vat_deducted: payable ? appliedDeposit.deposit_vat_deducted : 0,
        deposit_doc_id: payable ? appliedDeposit.deposit_doc_id : null,
        vat_type: payable ? targetVatType : (source.vat_type ?? "EXCLUSIVE"),
        vat_rate: payable
          ? Number.isFinite(vatRate)
            ? vatRate
            : 7
          : Number(source.vat_rate ?? source.tax_rate ?? 7),
        total_amount: payable
          ? payable.goods_subtotal
          : Number(source.total_amount ?? source.sub_total ?? 0),
        net_before_vat: payable
          ? payable.net_before_vat
          : Number(source.net_before_vat ?? 0),
        vat_amount: payable
          ? payable.vat_amount
          : Number(source.vat_amount ?? source.tax_amount ?? 0),
        payment_status: resolveInitialPaymentStatus(targetDocType),
        notes,
        sales_channel:
          String(source.sales_channel ?? "").trim() || ecommerce.sales_channel,
        ecommerce_order_no: ecommerce.ecommerce_order_no,
        ecommerce_buyer_name: ecommerce.ecommerce_buyer_name,
        tracking_no: ecommerce.tracking_no,
        one_time_address: ecommerce.one_time_address,
        created_by: owner.userId,
        updated_at: nowIso,
      })
      .select("id, doc_no")
      .single();

    if (createError || !created) {
      return {
        data: null,
        error: createError?.message ?? "สร้างเอกสารปลายทางไม่สำเร็จ",
      };
    }

    const newDocumentId = created.id as string;
    const inheritSettlement =
      (srcType === "SO" || srcType === "INV_DO") &&
      (targetDocType === "CS_TAX" ||
        targetDocType === "TAX_INV" ||
        targetDocType === "INV_DO" ||
        targetDocType === "ABB");
    if (inheritSettlement) {
      const copyError = await copySalesSettlementFields(
        supabase,
        source.id,
        newDocumentId,
      );
      if (copyError) return { data: null, error: copyError };
    }
    const shippingCopyError = await persistSalesShipping(
      supabase,
      newDocumentId,
      sourceShipping,
    );
    if (shippingCopyError) return { data: null, error: shippingCopyError };

    if (billedSourceItems.length > 0) {
      const itemsError = await insertSalesDocumentItems(
        supabase,
        copySalesDocumentItems(newDocumentId, billedSourceItems),
      );

      if (itemsError) {
        await supabase.from("documents").delete().eq("id", newDocumentId);
        return {
          data: null,
          error: itemsError,
        };
      }
    }

    revalidateStockSurfaces();

    fireDocumentAuditLog({
      recordId: newDocumentId,
      auditEvent: "CONVERT",
      oldData: {
        source_id: source.id,
        source_doc_no: source.doc_no,
        source_doc_type: source.doc_type,
      },
      newData: {
        id: newDocumentId,
        doc_no: (created.doc_no as string) || newDocNo,
        doc_type: targetDocType,
        status: "DRAFT",
        ref_document_id: source.id,
      },
    });

    return {
      data: {
        document_id: newDocumentId,
        doc_no: (created.doc_no as string) || newDocNo,
        doc_type: targetDocType,
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "แปลงเอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * ยกเลิก ABB ที่ออกแล้ว แล้วเปิดร่างใบกำกับภาษีเต็มรูป VAT นอก
 */
export async function upgradeAbbToFullTaxInvoice(
  documentId: string,
  targetDocType: "TAX_INV" | "CS_TAX",
): Promise<ConvertDocumentResult> {
  try {
    const id = documentId?.trim() ?? "";
    if (!id) return { data: null, error: "ไม่พบรหัสเอกสาร" };
    if (targetDocType !== "TAX_INV" && targetDocType !== "CS_TAX") {
      return { data: null, error: "เลือกได้เฉพาะ TAX_INV หรือ CS_TAX" };
    }

    const supabase = createSupabaseServerClient();
    const sourceSelect = `
        id, doc_no, doc_type, status, contact_id, contact_person_id, ref_document_id,
        discount_text, vat_rate, tax_rate, notes, sales_channel,
        deposit_deducted, deposit_net_deducted, deposit_vat_deducted, deposit_doc_id,
        ecommerce_order_no, ecommerce_buyer_name, tracking_no, one_time_address,
        ${COPIED_ITEM_SELECT}
`;
    const { data: source, error: sourceError } = await loadCopySourceDocument(
      supabase,
      id,
      sourceSelect,
    );

    if (sourceError) return { data: null, error: sourceError.message };
    if (!source) return { data: null, error: "ไม่พบเอกสาร" };
    if (String(source.doc_type) !== "ABB" || String(source.status) !== "ISSUED") {
      return {
        data: null,
        error: "เปลี่ยนเป็นใบกำกับภาษีเต็มรูปได้เฉพาะ ABB สถานะ ISSUED",
      };
    }

    const voided = await voidDocumentAction({
      documentId: id,
      voidReason: ABB_FULL_TAX_VOID_REASON,
    });
    if (voided.error) return { data: null, error: voided.error };

    const sourceItems = Array.isArray(source.document_items)
      ? source.document_items
      : [];
    const vatRate = Number(source.vat_rate ?? source.tax_rate ?? 7);
    let deposit = {
      deposit_deducted: Number(source.deposit_deducted ?? 0),
      deposit_net_deducted: Number(source.deposit_net_deducted ?? 0),
      deposit_vat_deducted: Number(source.deposit_vat_deducted ?? 0),
      deposit_doc_id: source.deposit_doc_id
        ? String(source.deposit_doc_id)
        : null,
    };
    if (deposit.deposit_deducted <= 0 && source.ref_document_id) {
      deposit = await loadSalesOrderDepositSummary(
        supabase,
        String(source.ref_document_id),
      );
    }
    const sourceShipping =
      (await loadSalesShipping(supabase, source.id)) ?? normalizeSalesShipping({});
    const billedSourceItems = appendCopiedShippingLine(sourceItems as CopiedDocumentItem[], sourceShipping);
    const goodsSubtotal = billedSourceItems.reduce(
      (sum, item) => sum + Number(item.line_total ?? 0),
      0,
    );
    const summary = salesPayableTotals({
      goodsSubtotal,
      discountAmount: parseBillDiscountAmount(
        goodsSubtotal,
        typeof source.discount_text === "string" ? source.discount_text : null,
      ),
      depositDeducted: deposit.deposit_deducted,
      vatType: "INCLUSIVE",
      vatRate: Number.isFinite(vatRate) ? vatRate : 7,
      shippingFee: sourceShipping.shipping_fee,
    });
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };

    const ecommerce = ecommerceFieldsFromSource(source);
    const newDocNo = generateDraftDocumentNo();
    const notes = [
      typeof source.notes === "string" ? source.notes.trim() : "",
      `เปลี่ยนจากใบกำกับภาษีอย่างย่อ ${source.doc_no}`,
    ]
      .filter(Boolean)
      .join("\n");

    const { data: created, error: createError } = await supabase
      .from("documents")
      .insert({
        doc_no: newDocNo,
        doc_type: targetDocType,
        status: "DRAFT" satisfies DocumentStatus,
        doc_date: new Date().toISOString().slice(0, 10),
        contact_id: source.contact_id,
        contact_person_id: source.contact_person_id ?? null,
        ref_document_id: source.id,
        ref_doc_id: source.id,
        sub_total: summary.goods_subtotal,
        discount_amount: summary.discount_amount,
        discount_text: source.discount_text ?? null,
        tax_rate: Number.isFinite(vatRate) ? vatRate : 7,
        tax_amount: summary.vat_amount,
        grand_total: summary.grand_total,
        deposit_deducted: deposit.deposit_deducted,
        deposit_net_deducted: deposit.deposit_net_deducted,
        deposit_vat_deducted: deposit.deposit_vat_deducted,
        deposit_doc_id: deposit.deposit_doc_id,
        vat_type: "EXCLUSIVE",
        vat_rate: Number.isFinite(vatRate) ? vatRate : 7,
        total_amount: summary.goods_subtotal,
        net_before_vat: summary.net_before_vat,
        vat_amount: summary.vat_amount,
        payment_status: resolveInitialPaymentStatus(targetDocType),
        notes,
        sales_channel:
          String(source.sales_channel ?? "").trim() || ecommerce.sales_channel,
        ecommerce_order_no: ecommerce.ecommerce_order_no,
        ecommerce_buyer_name: ecommerce.ecommerce_buyer_name,
        tracking_no: ecommerce.tracking_no,
        one_time_address: ecommerce.one_time_address,
        created_by: owner.userId,
        updated_at: new Date().toISOString(),
      })
      .select("id, doc_no")
      .single();

    if (createError || !created) {
      return {
        data: null,
        error:
          createError?.message ??
          "ยกเลิก ABB แล้ว แต่สร้างใบกำกับภาษีเต็มรูปไม่สำเร็จ",
      };
    }

    const newDocumentId = created.id as string;
    const shippingCopyError = await persistSalesShipping(
      supabase,
      newDocumentId,
      sourceShipping,
    );
    if (shippingCopyError) return { data: null, error: shippingCopyError };
    if (billedSourceItems.length > 0) {
      const itemsError = await insertSalesDocumentItems(
        supabase,
        copySalesDocumentItems(newDocumentId, billedSourceItems),
      );
      if (itemsError) {
        await supabase.from("documents").delete().eq("id", newDocumentId);
        return {
          data: null,
          error: itemsError,
        };
      }
    }

    revalidateStockSurfaces();

    revalidatePath("/sales");
    revalidatePath(`/sales/${encodeURIComponent(String(source.doc_no ?? ""))}`);
    return {
      data: {
        document_id: newDocumentId,
        doc_no: (created.doc_no as string) || newDocNo,
        doc_type: targetDocType,
      },
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : "เปลี่ยนเป็นใบกำกับภาษีเต็มรูปไม่สำเร็จ",
    };
  }
}

/* -------------------------------------------------------------------------- */
/* voidDocument / cloneDocumentToNewDraft                                     */
/* -------------------------------------------------------------------------- */

type VoidRpcPayload = {
  success?: boolean;
  doc_no?: string;
  reversed_count?: number;
  error?: string | null;
};

function mirrorTransType(transType: string): "IN" | "OUT" | null {
  const normalized = transType.trim().toUpperCase();
  if (normalized === "OUT") return "IN";
  if (normalized === "IN") return "OUT";
  return null;
}

/**
 * Fallback void path when RPC is unavailable — compensatory rollback on failure.
 * Ledger association for Phase 4 sales: notes contain `document_id=<uuid>`.
 */
async function voidDocumentFallback(
  documentId: string,
): Promise<VoidDocumentResult> {
  const supabase = createSupabaseServerClient();

  const { data: document, error: documentError } = await supabase
    .from("documents")
    .select("id, doc_no, status, paid_amount")
    .eq("id", documentId)
    .maybeSingle();

  if (documentError) {
    return { data: null, error: documentError.message };
  }
  if (!document) {
    return { data: null, error: "ไม่พบเอกสาร" };
  }

  const status = String(document.status ?? "");
  if (status !== "ISSUED" && status !== "COMPLETED") {
    return {
      data: null,
      error: `ยกเลิกได้เฉพาะเอกสารสถานะ ISSUED หรือ COMPLETED (ปัจจุบัน: ${status})`,
    };
  }

  const paidAmount = Number(document.paid_amount ?? 0);
  if (paidAmount > 0) {
    return {
      data: null,
      error: "เอกสารมียอดชำระแล้ว — ต้องยกเลิกการตัดชำระ (payments) ก่อน",
    };
  }

  const docNo = String(document.doc_no ?? "");
  const previousStatus = status as DocumentStatus;
  const nowIso = new Date().toISOString();

  const { error: statusError } = await supabase
    .from("documents")
    .update({
      status: "CANCELLED" satisfies DocumentStatus,
      updated_at: nowIso,
    })
    .eq("id", documentId)
    .in("status", ["ISSUED", "COMPLETED"]);

  if (statusError) {
    return {
      data: null,
      error: statusError.message ?? "อัปเดตสถานะเอกสารเป็น CANCELLED ไม่สำเร็จ",
    };
  }

  const { data: ledgerRows, error: ledgerFetchError } = await supabase
    .from("inventory_ledger")
    .select("id, product_id, trans_type, qty, notes")
    .ilike("notes", `%document_id=${documentId}%`);

  if (ledgerFetchError) {
    await supabase
      .from("documents")
      .update({ status: previousStatus, updated_at: nowIso })
      .eq("id", documentId);
    return { data: null, error: ledgerFetchError.message };
  }

  const originals = (ledgerRows ?? []).filter((row) => {
    const notes = String(row.notes ?? "");
    return !/VOID reverse/i.test(notes);
  });

  const reversals = originals
    .map((row) => {
      const mirror = mirrorTransType(String(row.trans_type ?? ""));
      if (!mirror) return null;
      const qty = Math.round(Number(row.qty ?? 0));
      if (qty <= 0 || !row.product_id) return null;
      return {
        product_id: row.product_id as string,
        doc_header_id: null as string | null,
        trans_type: mirror,
        qty,
        notes: `VOID reverse | source_ledger=${row.id} | document_id=${documentId} | ยกเลิกเอกสาร ${docNo}`.slice(
          0,
          255,
        ),
      };
    })
    .filter((row): row is NonNullable<typeof row> => row != null);

  if (reversals.length > 0) {
    const { error: insertError } = await supabase
      .from("inventory_ledger")
      .insert(reversals);

    if (insertError) {
      await supabase
        .from("documents")
        .update({ status: previousStatus, updated_at: nowIso })
        .eq("id", documentId);
      return {
        data: null,
        error:
          insertError.message ??
          "บันทึกสต็อกกลับ (inventory reverse) ไม่สำเร็จ — คืนสถานะเอกสารแล้ว",
      };
    }
  }

  return {
    data: {
      document_id: documentId,
      document_no: docNo,
      status: "CANCELLED",
      reversed_ledger_count: reversals.length,
    },
    error: null,
  };
}

function revalidateVoidedDocumentPaths(
  docType: string | null | undefined,
  docNo: string,
): void {
  const type = String(docType ?? "");
  const encoded = encodeURIComponent(docNo);
  if ((INVENTORY_DOC_TYPES as readonly string[]).includes(type)) {
    revalidatePath("/inventory/adjustments");
    return;
  }
  if ((PURCHASE_DOC_TYPES as readonly string[]).includes(type)) {
    revalidatePath("/purchases");
    revalidatePath(`/purchases/${encoded}`);
    return;
  }
  revalidatePath("/sales");
  revalidatePath(`/sales/${encoded}`);
}

function parseVoidTransactionRpc(rpcData: unknown): {
  success: boolean;
  docNo: string | null;
  status: DocumentStatus | null;
  reversedCount: number;
  error: string | null;
} {
  if (rpcData == null) {
    return {
      success: true,
      docNo: null,
      status: "VOID",
      reversedCount: 0,
      error: null,
    };
  }

  if (typeof rpcData === "string") {
    const trimmed = rpcData.trim();
    if (!trimmed) {
      return {
        success: true,
        docNo: null,
        status: "VOID",
        reversedCount: 0,
        error: null,
      };
    }
    try {
      return parseVoidTransactionRpc(JSON.parse(trimmed) as unknown);
    } catch {
      return {
        success: true,
        docNo: trimmed,
        status: "VOID",
        reversedCount: 0,
        error: null,
      };
    }
  }

  if (typeof rpcData !== "object") {
    return {
      success: true,
      docNo: null,
      status: "VOID",
      reversedCount: 0,
      error: null,
    };
  }

  const payload = rpcData as Record<string, unknown>;
  const errorRaw = payload.error ?? payload.message ?? null;
  const error =
    errorRaw != null && String(errorRaw).trim()
      ? String(errorRaw).trim()
      : null;
  const successFlag = payload.success;
  const success =
    successFlag === false || successFlag === "false"
      ? false
      : error == null;

  const statusRaw = payload.status != null ? String(payload.status) : "VOID";
  const status = statusRaw as DocumentStatus;

  return {
    success,
    docNo:
      payload.doc_no != null
        ? String(payload.doc_no)
        : payload.document_no != null
          ? String(payload.document_no)
          : null,
    status,
    reversedCount: Number(
      payload.reversed_count ?? payload.reversed_ledger_count ?? 0,
    ),
    error,
  };
}

function readIssuedDocNo(payload: unknown): string {
  if (typeof payload === "string") return payload.trim();
  if (Array.isArray(payload)) return readIssuedDocNo(payload[0]);
  if (!payload || typeof payload !== "object") return "";
  const row = payload as Record<string, unknown>;
  for (const key of ["doc_no", "document_no", "new_doc_no"]) {
    const value = String(row[key] ?? "").trim();
    if (value && value !== "null") return value;
  }
  return "";
}

function readVoidText(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value).trim();
  if (!text || text.toLowerCase() === "null" || text.toLowerCase() === "undefined") {
    return "";
  }
  return text;
}

function resolveVoidActionPayload(
  input: VoidDocumentActionInput | FormData | string | unknown,
  maybeReason?: string,
): { documentId: string; voidReason: string } {
  if (typeof FormData !== "undefined" && input instanceof FormData) {
    return {
      documentId: readVoidText(
        input.get("documentId") ?? input.get("document_id"),
      ),
      voidReason: readVoidText(
        input.get("voidReason") ??
          input.get("p_void_reason") ??
          input.get("reason") ??
          input.get("remark"),
      ),
    };
  }

  if (Array.isArray(input)) {
    return resolveVoidActionPayload(
      input[0],
      readVoidText(input[1]) || maybeReason,
    );
  }

  if (input && typeof input === "object") {
    const rec = input as Record<string, unknown>;
    return {
      documentId: readVoidText(
        rec.documentId ?? rec.document_id ?? rec.id,
      ),
      voidReason: readVoidText(
        rec.voidReason ??
          rec.p_void_reason ??
          rec.reason ??
          rec.remark ??
          maybeReason,
      ),
    };
  }

  return {
    documentId: readVoidText(input),
    voidReason: readVoidText(maybeReason),
  };
}

/** ยกเลิกเอกสารขายผ่าน `void_sales_document` — คืนสต็อก ปลดคู่ชนธนาคาร และคงเลขที่เอกสาร */
export async function voidSalesDocumentAction(
  documentId: string,
  voidReason: string,
) {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { error: owner.error };

  const id = documentId?.trim() ?? "";
  const reason = voidReason?.trim() ?? "";
  if (!id) return { error: "ไม่พบรหัสเอกสาร" };
  if (!reason) return { error: "กรุณาระบุสาเหตุการยกเลิก" };

  try {
    const supabase = createSupabaseServerClient();
    const { data: currentRow } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", id)
      .maybeSingle();
    const docNo = String(currentRow?.doc_no ?? "").trim();

    const rpcClient = supabase as unknown as {
      rpc: (
        fn: "void_sales_document",
        args: { p_document_id: string; p_void_reason: string },
      ) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const voided = await rpcClient.rpc("void_sales_document", {
      p_document_id: id,
      p_void_reason: reason,
    });
    if (voided.error) {
      if (/Could not find the function|PGRST202/i.test(voided.error.message)) {
        return { error: "ยังไม่พบฟังก์ชันยกเลิกเอกสารขายบนฐานข้อมูลที่แอปเชื่อมอยู่" };
      }
      return { error: voided.error.message };
    }
    if (voided.data && typeof voided.data === "object" && !Array.isArray(voided.data)) {
      const row = voided.data as Record<string, unknown>;
      if (row.success === false || row.ok === false) {
        return { error: String(row.error ?? row.message ?? "ยกเลิกเอกสารไม่สำเร็จ") };
      }
      const payloadError = String(row.error ?? "").trim();
      if (payloadError) return { error: payloadError };
    }

    revalidatePath("/sales");
    revalidatePath("/sales/reconcile");
    revalidatePath("/inventory/ledger");
    if (docNo) revalidatePath(`/sales/${encodeURIComponent(docNo)}`);
    return { error: null as string | null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "ยกเลิกเอกสารไม่สำเร็จ";
    return { error: message };
  }
}

/**
 * Phase 18 — VOID via Cloud RPC `void_document_transaction`.
 * Service Role (`supabaseAdmin`) bypasses RLS. Actor from Auth Session only.
 *
 * Call with a single object `{ documentId, voidReason }` from Client Components.
 * (Next.js Server Actions can drop a second positional string argument.)
 */
export async function voidDocumentAction(
  input: VoidDocumentActionInput | FormData | string,
  maybeReason?: string,
): Promise<VoidDocumentResult> {
  try {
    const resolved = resolveVoidActionPayload(input, maybeReason);
    const documentId = resolved.documentId;
    const voidReason = resolved.voidReason;
    if (!documentId) {
      return { data: null, error: "ไม่พบรหัสเอกสาร (document_id)" };
    }
    if (!voidReason) {
      return { data: null, error: "กรุณาระบุเหตุผลการยกเลิกเอกสาร" };
    }

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }
    const userId = owner.userId;

    const supabaseAdmin = createSupabaseServerClient();

    const { data: beforeDoc, error: beforeError } = await supabaseAdmin
      .from("documents")
      .select(
        "id, doc_no, doc_type, status, grand_total, paid_amount, payment_status, remark, void_reason, is_voided, notes",
      )
      .eq("id", documentId)
      .maybeSingle();

    if (beforeError) {
      return { data: null, error: beforeError.message };
    }
    if (!beforeDoc) {
      return { data: null, error: "ไม่พบเอกสาร" };
    }

    const currentStatus = String(beforeDoc.status ?? "");
    if (currentStatus !== "ISSUED") {
      return {
        data: null,
        error: `ยกเลิกได้เฉพาะเอกสารสถานะ ISSUED (ปัจจุบัน: ${currentStatus || "—"})`,
      };
    }

    const paidAmount = Number(beforeDoc.paid_amount ?? 0);
    const abbUpgrade =
      String(beforeDoc.doc_type ?? "") === "ABB" &&
      voidReason === ABB_FULL_TAX_VOID_REASON;
    if (paidAmount > 0 && !abbUpgrade) {
      return {
        data: null,
        error: "เอกสารมียอดชำระแล้ว — ต้องยกเลิกการตัดชำระ (payments) ก่อน",
      };
    }

    const rpcPayload = {
      p_document_id: documentId,
      p_user_id: userId,
      p_void_reason: voidReason,
    };
    console.log("RPC_PAYLOAD:", rpcPayload);
    const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc(
      "void_document_transaction",
      rpcPayload,
    );

    if (rpcError) {
      return {
        data: null,
        error:
          "DB Error: " +
          rpcError.message +
          " | Details: " +
          rpcError.details,
      };
    }

    const parsed = parseVoidTransactionRpc(rpcData);
    if (!parsed.success) {
      return {
        data: null,
        error: parsed.error ?? "ยกเลิกเอกสารไม่สำเร็จ",
      };
    }

    const docNo = parsed.docNo || String(beforeDoc.doc_no ?? "");
    const nextStatus: DocumentStatus = parsed.status || "VOID";

    const { error: remarkError } = await supabaseAdmin
      .from("documents")
      .update({ remark: voidReason })
      .eq("id", documentId);
    if (remarkError) {
      console.error("voidDocumentAction remark stamp:", remarkError.message);
    }

    revalidateVoidedDocumentPaths(String(beforeDoc.doc_type ?? ""), docNo);

    fireDocumentAuditLog({
      recordId: documentId,
      auditEvent: "VOID",
      oldData: (beforeDoc as Record<string, unknown> | null) ?? null,
      newData: {
        ...(beforeDoc ?? {}),
        id: documentId,
        doc_no: docNo,
        status: nextStatus,
        remark: voidReason,
        void_reason: voidReason,
        is_voided: true,
      },
    });

    return {
      data: {
        document_id: documentId,
        document_no: docNo,
        status: nextStatus,
        reversed_ledger_count: parsed.reversedCount,
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "ยกเลิกเอกสาร (voidDocumentAction) ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Void an ISSUED/COMPLETED document → CANCELLED + inventory_ledger mirrors.
 * Prefer transactional RPC `void_document_with_stock_reversal`.
 */
export async function voidDocument(
  documentId: string,
): Promise<VoidDocumentResult> {
  try {
    const id = documentId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสเอกสาร (document_id)" };
    }

    const supabase = createSupabaseServerClient();

    // Snapshot before mutation (for Audit Trail old_data)
    const { data: beforeDoc } = await supabase
      .from("documents")
      .select(
        "id, doc_no, doc_type, status, grand_total, paid_amount, payment_status",
      )
      .eq("id", id)
      .maybeSingle();

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "void_document_with_stock_reversal",
      { p_document_id: id },
    );

    let result: VoidDocumentResult;

    if (!rpcError && rpcData && typeof rpcData === "object") {
      const payload = rpcData as VoidRpcPayload;
      if (payload.success) {
        result = {
          data: {
            document_id: id,
            document_no: String(payload.doc_no ?? ""),
            status: "CANCELLED",
            reversed_ledger_count: Number(payload.reversed_count ?? 0),
          },
          error: null,
        };
      } else {
        result = {
          data: null,
          error: payload.error ?? "ยกเลิกเอกสารไม่สำเร็จ",
        };
      }
    } else if (
      rpcError &&
      !/function|does not exist|PGRST202|42883/i.test(rpcError.message)
    ) {
      result = { data: null, error: rpcError.message };
    } else {
      // RPC missing / unavailable — compensatory fallback.
      result = await voidDocumentFallback(id);
    }

    if (result.data) {
      revalidatePath("/sales");

      // Audit Trail (non-blocking) — ISSUED/COMPLETED → CANCELLED
      fireDocumentAuditLog({
        recordId: id,
        auditEvent: "VOID",
        oldData: (beforeDoc as Record<string, unknown> | null) ?? null,
        newData: {
          ...(beforeDoc ?? {}),
          id,
          doc_no: result.data.document_no,
          status: "CANCELLED",
        },
      });
    }

    return result;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ยกเลิกเอกสาร (voidDocument) ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Clone a document into a new DRAFT with Late Numbering + lineage
 * (`ref_document_id` → source document).
 */
export async function cloneDocumentToNewDraft(
  documentId: string,
): Promise<CloneDocumentToNewDraftResult> {
  try {
    const id = documentId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสเอกสารต้นทาง" };
    }

    const supabase = createSupabaseServerClient();

    const sourceSelect = `
        id,
        doc_no,
        doc_type,
        status,
        doc_date,
        due_date,
        contact_id,
        contact_person_id,
        sub_total,
        discount_amount,
        discount_text,
        tax_rate,
        tax_amount,
        wht_rate,
        wht_amount,
        grand_total,
        deposit_deducted,
        vat_type,
        vat_rate,
        total_amount,
        net_before_vat,
        vat_amount,
        notes,
        sales_channel,
        ecommerce_order_no,
        ecommerce_buyer_name,
        tracking_no,
        one_time_address,
        ${COPIED_ITEM_SELECT}
`;
    const { data: source, error: sourceError } = await loadCopySourceDocument(
      supabase,
      id,
      sourceSelect,
    );

    if (sourceError) {
      return { data: null, error: sourceError.message };
    }
    if (!source) {
      return { data: null, error: "ไม่พบเอกสารต้นทาง" };
    }
    if (!source.contact_id) {
      return { data: null, error: "เอกสารต้นทางไม่มีข้อมูลลูกค้า" };
    }
    if (!isDocumentType(String(source.doc_type ?? ""))) {
      return { data: null, error: "ประเภทเอกสารต้นทางไม่ถูกต้อง" };
    }

    const docType = source.doc_type as DocumentType;
    const oldDocumentNo = String(source.doc_no ?? "").trim();
    const draftDocNo = generateDraftDocumentNo();
    const nowIso = new Date().toISOString();
    const docDate = nowIso.slice(0, 10);
    const sourceItems = Array.isArray(source.document_items)
      ? source.document_items
      : [];

    // DB column is `notes` (remark / หมายเหตุ) — auditor-visible replacement text.
    const replacementRemark = `ออกทดแทนเอกสารเลขที่ ${oldDocumentNo}`;
    const existingRemark =
      typeof source.notes === "string" ? source.notes.trim() : "";
    const notes = existingRemark
      ? `${replacementRemark}\n${existingRemark}`
      : replacementRemark;

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }

    const ecommerce = ecommerceFieldsFromSource(source);

    const { data: created, error: createError } = await supabase
      .from("documents")
      .insert({
        doc_no: draftDocNo,
        doc_type: docType,
        status: "DRAFT" satisfies DocumentStatus,
        doc_date: docDate,
        due_date: source.due_date ?? null,
        contact_id: source.contact_id,
        contact_person_id: source.contact_person_id ?? null,
        ref_document_id: source.id,
        ref_doc_id: source.id,
        sub_total: Number(source.sub_total ?? 0),
        discount_amount: Number(source.discount_amount ?? 0),
        discount_text: source.discount_text ?? null,
        tax_rate: Number(source.tax_rate ?? 7),
        tax_amount: Number(source.tax_amount ?? 0),
        wht_rate: Number(source.wht_rate ?? 0),
        wht_amount: Number(source.wht_amount ?? 0),
        grand_total: Number(source.grand_total ?? 0),
        deposit_deducted: Number(source.deposit_deducted ?? 0),
        vat_type: source.vat_type ?? "EXCLUSIVE",
        vat_rate: Number(source.vat_rate ?? source.tax_rate ?? 7),
        total_amount: Number(source.total_amount ?? source.sub_total ?? 0),
        net_before_vat: Number(source.net_before_vat ?? 0),
        vat_amount: Number(source.vat_amount ?? source.tax_amount ?? 0),
        paid_amount: 0,
        payment_status: resolveInitialPaymentStatus(docType),
        notes,
        sales_channel: ecommerce.sales_channel,
        ecommerce_order_no: ecommerce.ecommerce_order_no,
        ecommerce_buyer_name: ecommerce.ecommerce_buyer_name,
        tracking_no: ecommerce.tracking_no,
        one_time_address: ecommerce.one_time_address,
        created_by: owner.userId,
        updated_at: nowIso,
      })
      .select("id, doc_no")
      .single();

    if (createError || !created) {
      return {
        data: null,
        error: createError?.message ?? "สร้างเอกสารร่างทดแทนไม่สำเร็จ",
      };
    }

    const newDocumentId = created.id as string;

    if (sourceItems.length > 0) {
      const itemsError = await insertSalesDocumentItems(
        supabase,
        copySalesDocumentItems(newDocumentId, sourceItems),
      );

      if (itemsError) {
        await supabase.from("documents").delete().eq("id", newDocumentId);
        return {
          data: null,
          error: itemsError,
        };
      }
    }

    revalidatePath("/sales");

    fireDocumentAuditLog({
      recordId: newDocumentId,
      auditEvent: "CLONE",
      oldData: {
        source_id: id,
      },
      newData: {
        id: newDocumentId,
        doc_no: String(created.doc_no ?? draftDocNo),
        status: "DRAFT",
        ref_document_id: id,
      },
    });

    return {
      data: {
        document_id: newDocumentId,
        document_no: String(created.doc_no ?? draftDocNo),
        ref_document_id: id,
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "โคลนเอกสารเป็นร่างใหม่ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Repeat Order — copy header + items into a new DRAFT.
 * Uses `generateDraftDocumentNo()`, today's `doc_date`, same contact.
 * Does NOT set `ref_document_id` (copy, not lineage).
 */
export async function duplicateDocument(
  documentId: string,
): Promise<DuplicateDocumentResult> {
  try {
    const id = documentId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสเอกสารต้นทาง" };
    }

    const supabase = createSupabaseServerClient();

    const sourceSelect = `
        id,
        doc_no,
        doc_type,
        contact_id,
        contact_person_id,
        sub_total,
        discount_amount,
        discount_text,
        tax_rate,
        tax_amount,
        wht_rate,
        wht_amount,
        grand_total,
        deposit_deducted,
        vat_type,
        vat_rate,
        total_amount,
        net_before_vat,
        vat_amount,
        sales_channel,
        ecommerce_order_no,
        ecommerce_buyer_name,
        tracking_no,
        one_time_address,
        ${COPIED_ITEM_SELECT}
`;
    const { data: source, error: sourceError } = await loadCopySourceDocument(
      supabase,
      id,
      sourceSelect,
    );

    if (sourceError) {
      return { data: null, error: sourceError.message };
    }
    if (!source) {
      return { data: null, error: "ไม่พบเอกสารต้นทาง" };
    }
    if (!source.contact_id) {
      return { data: null, error: "เอกสารต้นทางไม่มีข้อมูลลูกค้า" };
    }
    if (!isDocumentType(String(source.doc_type ?? ""))) {
      return { data: null, error: "ประเภทเอกสารต้นทางไม่ถูกต้อง" };
    }

    const docType = source.doc_type as DocumentType;
    const draftDocNo = generateDraftDocumentNo();
    const nowIso = new Date().toISOString();
    const docDate = nowIso.slice(0, 10);
    const sourceItems = Array.isArray(source.document_items)
      ? source.document_items
      : [];

    const owner = await requireSessionUserId();
    if (!owner.ok) {
      return { data: null, error: owner.error };
    }

    const ecommerce = ecommerceFieldsFromSource(source);

    const { data: created, error: createError } = await supabase
      .from("documents")
      .insert({
        doc_no: draftDocNo,
        doc_type: docType,
        status: "DRAFT" satisfies DocumentStatus,
        doc_date: docDate,
        due_date: null,
        contact_id: source.contact_id,
        contact_person_id: source.contact_person_id ?? null,
        // Repeat order — no lineage link
        ref_document_id: null,
        ref_doc_id: null,
        sub_total: Number(source.sub_total ?? 0),
        discount_amount: Number(source.discount_amount ?? 0),
        discount_text: source.discount_text ?? null,
        tax_rate: Number(source.tax_rate ?? 7),
        tax_amount: Number(source.tax_amount ?? 0),
        wht_rate: Number(source.wht_rate ?? 0),
        wht_amount: Number(source.wht_amount ?? 0),
        grand_total: Number(source.grand_total ?? 0),
        deposit_deducted: 0,
        vat_type: source.vat_type ?? "EXCLUSIVE",
        vat_rate: Number(source.vat_rate ?? source.tax_rate ?? 7),
        total_amount: Number(source.total_amount ?? source.sub_total ?? 0),
        net_before_vat: Number(source.net_before_vat ?? 0),
        vat_amount: Number(source.vat_amount ?? source.tax_amount ?? 0),
        paid_amount: 0,
        payment_status: resolveInitialPaymentStatus(docType),
        notes: `คัดลอกจาก ${source.doc_no}`,
        sales_channel: ecommerce.sales_channel,
        ecommerce_order_no: ecommerce.ecommerce_order_no,
        ecommerce_buyer_name: ecommerce.ecommerce_buyer_name,
        tracking_no: ecommerce.tracking_no,
        one_time_address: ecommerce.one_time_address,
        created_by: owner.userId,
        updated_at: nowIso,
      })
      .select("id, doc_no")
      .single();

    if (createError || !created) {
      return {
        data: null,
        error: createError?.message ?? "คัดลอกเอกสารไม่สำเร็จ",
      };
    }

    const newDocumentId = created.id as string;

    if (sourceItems.length > 0) {
      const itemsError = await insertSalesDocumentItems(
        supabase,
        copySalesDocumentItems(newDocumentId, sourceItems),
      );

      if (itemsError) {
        await supabase.from("documents").delete().eq("id", newDocumentId);
        return {
          data: null,
          error: itemsError,
        };
      }
    }

    revalidatePath("/sales");

    fireDocumentAuditLog({
      recordId: newDocumentId,
      auditEvent: "DUPLICATE",
      oldData: {
        source_id: id,
      },
      newData: {
        id: newDocumentId,
        doc_no: String(created.doc_no ?? draftDocNo),
        status: "DRAFT",
      },
    });

    return {
      data: {
        document_id: newDocumentId,
        document_no: String(created.doc_no ?? draftDocNo),
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "คัดลอกเอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/**
 * Upload a bill / document image to Storage bucket `document_attachments`.
 * Service Role only — Zero Client-Side Fetching.
 *
 * FormData keys: `file` (File | Blob)
 */
export async function attachSalesDocumentWhtCertificate(input: {
  document_id: string;
  wht_rate: number;
  wht_amount: number;
  wht_attachment_url?: string | null;
}): Promise<{ data: { document_id: string } | null; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const documentId = input.document_id?.trim() ?? "";
    if (!documentId) return { data: null, error: "ไม่พบเอกสาร" };
    const whtRate = Math.round(Number(input.wht_rate) * 100) / 100;
    const whtAmount = Math.round(Number(input.wht_amount) * 100) / 100;
    if (!Number.isFinite(whtRate) || whtRate < 0) {
      return { data: null, error: "อัตราหัก ณ ที่จ่ายไม่ถูกต้อง" };
    }
    if (!Number.isFinite(whtAmount) || whtAmount < 0) {
      return { data: null, error: "ยอดหัก ณ ที่จ่ายไม่ถูกต้อง" };
    }
    if (whtRate <= 0 && whtAmount <= 0) {
      return { data: null, error: "ระบุอัตราหรือยอดหัก ณ ที่จ่าย" };
    }

    const supabase = createSupabaseServerClient();
    const rpcClient = supabase as unknown as {
      rpc: (
        fn: "attach_sales_document_wht_certificate",
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const saved = await rpcClient.rpc("attach_sales_document_wht_certificate", {
      p_document_id: documentId,
      p_wht_rate: whtRate,
      p_wht_amount: whtAmount,
      p_wht_attachment_url: input.wht_attachment_url?.trim() || null,
    });
    if (saved.error) return { data: null, error: saved.error.message };

    const { data: doc } = await supabase
      .from("documents")
      .select("doc_no")
      .eq("id", documentId)
      .maybeSingle();
    revalidatePath("/sales");
    revalidatePath("/finance/payments");
    const docNo = String(doc?.doc_no ?? "");
    if (docNo) revalidatePath(`/sales/${encodeURIComponent(docNo)}`);
    return { data: { document_id: documentId }, error: null };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "แนบใบหัก ณ ที่จ่ายไม่สำเร็จ",
    };
  }
}

export async function uploadDocumentImage(
  formData: FormData,
): Promise<UploadDocumentImageResult> {
  try {
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { data: null, error: "ไม่พบไฟล์ภาพสำหรับอัปโหลด" };
    }

    const mimeType = (file.type || "").toLowerCase();
    if (mimeType && !ALLOWED_ATTACHMENT_MIME_TYPES.has(mimeType)) {
      return {
        data: null,
        error: `ประเภทไฟล์ไม่รองรับ (${mimeType || "unknown"}) — ใช้ JPG/PNG/WEBP/GIF/PDF`,
      };
    }

    const maxBytes = 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      return { data: null, error: "ไฟล์ใหญ่เกิน 10MB" };
    }

    const now = new Date();
    const yyyy = String(now.getUTCFullYear());
    const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
    const safeName = file.name
      .replace(/[^\w.\-ก-๙]+/g, "_")
      .replace(/_+/g, "_")
      .slice(0, 120);
    const extFromName = safeName.includes(".")
      ? safeName.slice(safeName.lastIndexOf("."))
      : mimeType === "application/pdf"
        ? ".pdf"
        : mimeType === "image/png"
          ? ".png"
          : mimeType === "image/webp"
            ? ".webp"
            : mimeType === "image/gif"
              ? ".gif"
              : ".jpg";
    const objectPath = `goods-receipt/${yyyy}/${mm}/${crypto.randomUUID()}${extFromName}`;

    const supabase = createSupabaseServerClient();
    const buffer = Buffer.from(await file.arrayBuffer());

    const { error: uploadError } = await supabase.storage
      .from(DOCUMENT_ATTACHMENTS_BUCKET)
      .upload(objectPath, buffer, {
        contentType: mimeType || "application/octet-stream",
        upsert: false,
      });

    if (uploadError) {
      return {
        data: null,
        error: uploadError.message ?? "อัปโหลดไฟล์ภาพขึ้น Storage ไม่สำเร็จ",
      };
    }

    const { data: publicData } = supabase.storage
      .from(DOCUMENT_ATTACHMENTS_BUCKET)
      .getPublicUrl(objectPath);

    const url = publicData?.publicUrl?.trim();
    if (!url) {
      return {
        data: null,
        error: "อัปโหลดสำเร็จ แต่สร้าง URL ของไฟล์ไม่ได้",
      };
    }

    return {
      data: { url, path: objectPath },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "อัปโหลดภาพเอกสารไม่สำเร็จ";
    return { data: null, error: message };
  }
}

function batchMonthBounds(year: number, month: number): { startDate: string; endDate: string } | null {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const mm = String(month).padStart(2, "0");
  const lastDay = new Date(year, month, 0).getDate();
  return {
    startDate: `${year}-${mm}-01`,
    endDate: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

export async function getBatchDocumentsForPrint(input: {
  year: number;
  month: number;
  subFilter?: string;
}): Promise<{ data: DocumentDetail[]; error: string | null }> {
  const actor = await getCurrentAuthUser();
  if (!actor) return { data: [], error: "กรุณาเข้าสู่ระบบก่อนพิมพ์เอกสาร" };
  if (!canAccessReportCenter(actor.accessibleModules, actor.roleCode)) {
    return { data: [], error: "ไม่มีสิทธิ์ใช้งานศูนย์รายงาน" };
  }

  const bounds = batchMonthBounds(input.year, input.month);
  if (!bounds) return { data: [], error: "เดือนหรือปีไม่ถูกต้อง" };
  const filter = (input.subFilter ?? "ALL").trim().toUpperCase();
  const supabase = createSupabaseServerClient();
  const pageSize = 1000;
  const docNos: string[] = [];
  let from = 0;

  while (true) {
    let query = supabase
      .from("documents")
      .select("doc_no, doc_type, doc_date")
      .gte("doc_date", bounds.startDate)
      .lte("doc_date", bounds.endDate)
      .not("doc_no", "like", "DRAFT-%")
      .order("doc_date", { ascending: true })
      .order("doc_no", { ascending: true });

    if (filter === "ABB") {
      query = query.eq("doc_type", "ABB").like("doc_no", "ABB-%");
    } else if (filter === "SP") {
      query = query.like("doc_no", "SP%");
    } else if (filter === "LZ") {
      query = query.like("doc_no", "LZ%");
    } else if (filter === "CS") {
      query = query.eq("doc_type", "CS_TAX");
    } else if (filter === "INV") {
      query = query.eq("doc_type", "TAX_INV");
    } else if (filter === "DIN") {
      query = query.eq("doc_type", "DEP_IN");
    } else {
      query = query.in("doc_type", ["ABB", "CS_TAX", "TAX_INV", "DEP_IN"]);
    }

    const { data, error } = await query.range(from, from + pageSize - 1);
    if (error) return { data: [], error: error.message };
    const page = data ?? [];
    for (const row of page) {
      const docNo = String(row.doc_no ?? "").trim();
      if (docNo && !docNo.startsWith("DRAFT-")) docNos.push(docNo);
    }
    if (page.length < pageSize) break;
    from += pageSize;
  }

  const details: DocumentDetail[] = [];
  for (let index = 0; index < docNos.length; index += 25) {
    const chunk = docNos.slice(index, index + 25);
    const loaded = await Promise.all(chunk.map((docNo) => getDocumentByNo(docNo)));
    for (const result of loaded) {
      if (result.error || !result.data) {
        return { data: [], error: result.error ?? "โหลดเอกสารสำหรับพิมพ์ไม่สำเร็จ" };
      }
      details.push(result.data);
    }
  }

  return { data: details, error: null };
}
