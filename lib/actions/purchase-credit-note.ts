"use server";

import { revalidatePath } from "next/cache";
import { generateDocumentNumber } from "@/lib/actions/document-actions";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import {
  computePurchaseCreditNoteSnapshot,
  inferHeaderBillDiscountText,
  normalizePurchaseCnVatMode,
  recoverSourceLinePricing,
  roundCn2,
  type ExistingPurchaseCnSummary,
  type PurchaseCnVatMode,
  type PurchaseVendorBillSummary,
  type PurchaseVendorHit,
  type SourcePurchaseBillContext,
  type SourcePurchaseBillItem,
  type VendorProductCreditSearchHit,
} from "@/lib/system/pure/purchase-credit-note-math";
import { isVatCalculationType } from "@/lib/utils/document-summary";

type CreditLineInput = {
  product_id?: string | null;
  description?: string | null;
  qty?: number | null;
  uom?: string | null;
  unit_price?: number | null;
  discount_text?: string | null;
  source_item_id?: string | null;
};

type SavePurchaseCreditNoteInput = {
  contact_id: string;
  reference_no: string;
  doc_date: string;
  vat_reporting_date: string;
  ref_document_id?: string | null;
  vendor_ref_invoice_no?: string | null;
  return_stock_flag?: boolean | null;
  vat_type?: string | null;
  manual_vat_amount?: number | null;
  lines: CreditLineInput[];
};

type SourceItemRow = {
  id: string;
  product_id: string | null;
  description: string | null;
  qty: number;
  uom_used: string | null;
  unit_price: number;
  discount_text: string | null;
  discount_amount: number;
  line_total: number;
  item_nature: string;
  sort_order: number;
};

type ProductRow = {
  id: string;
  model_id: string | null;
  sku: string;
  name: string;
  short_name: string | null;
  color: string | null;
  brand_color_code: string | null;
  brand_color_name: string | null;
  size: string | null;
  base_uom: string | null;
  cost_price: number | null;
  last_invoice_unit_price: number | null;
};

type ModelRow = {
  id: string;
  model_code: string | null;
  brand_model_code: string | null;
  name: string | null;
};

type MappingRow = {
  internal_product_id: string | null;
  vendor_sku: string | null;
  vendor_product_name: string | null;
  vendor_uom: string | null;
  last_invoice_unit_price: number | null;
  agreed_discount_text: string | null;
};

function monthStart(value: string): string | null {
  const text = value.trim();
  if (/^\d{4}-\d{2}$/.test(text)) return `${text}-01`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text.slice(0, 7)}-01`;
  return null;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function asNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function asNullableText(value: unknown): string | null {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

function normalizeDescription(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function chunkIds(ids: string[], size = 80): string[][] {
  const unique = [...new Set(ids.filter(Boolean))];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += size) {
    chunks.push(unique.slice(i, i + size));
  }
  return chunks;
}

function displayProductName(product: ProductRow | undefined, fallback: string): string {
  if (!product) return fallback;
  const parts = [
    product.short_name || product.name,
    product.brand_color_name || product.color,
    product.size,
  ]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean);
  return parts.join(" ") || fallback || product.sku;
}

function mapVendorBill(row: Record<string, unknown>): PurchaseVendorBillSummary {
  const netBeforeVat = asNumber(row.net_before_vat);
  return {
    id: String(row.id),
    doc_no: String(row.doc_no ?? ""),
    doc_type: String(row.doc_type ?? ""),
    doc_date: String(row.doc_date ?? "").slice(0, 10),
    reference_no: asNullableText(row.reference_no),
    tax_invoice_no: asNullableText(row.tax_invoice_no),
    vat_type: normalizePurchaseCnVatMode(String(row.vat_type ?? "")),
    net_before_vat: roundCn2(netBeforeVat || asNumber(row.sub_total)),
    grand_total: roundCn2(asNumber(row.grand_total)),
    payment_status: asNullableText(row.payment_status),
  };
}

async function loadProductsByIds(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  ids: string[],
): Promise<ProductRow[]> {
  const rows: ProductRow[] = [];
  for (const chunk of chunkIds(ids)) {
    const { data, error } = await supabase
      .from("products")
      .select(
        "id, model_id, sku, name, short_name, color, brand_color_code, brand_color_name, size, base_uom, cost_price, last_invoice_unit_price",
      )
      .in("id", chunk);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      rows.push({
        id: String(row.id),
        model_id: row.model_id ? String(row.model_id) : null,
        sku: String(row.sku ?? ""),
        name: String(row.name ?? ""),
        short_name: asNullableText(row.short_name),
        color: asNullableText(row.color),
        brand_color_code: asNullableText(row.brand_color_code),
        brand_color_name: asNullableText(row.brand_color_name),
        size: asNullableText(row.size),
        base_uom: asNullableText(row.base_uom),
        cost_price: row.cost_price == null ? null : asNumber(row.cost_price),
        last_invoice_unit_price:
          row.last_invoice_unit_price == null
            ? null
            : asNumber(row.last_invoice_unit_price),
      });
    }
  }
  return rows;
}

async function loadModelsByIds(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  ids: string[],
): Promise<ModelRow[]> {
  const rows: ModelRow[] = [];
  for (const chunk of chunkIds(ids)) {
    const { data, error } = await supabase
      .from("product_models")
      .select("id, model_code, brand_model_code, name")
      .in("id", chunk);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      rows.push({
        id: String(row.id),
        model_code: asNullableText(row.model_code),
        brand_model_code: asNullableText(row.brand_model_code),
        name: asNullableText(row.name),
      });
    }
  }
  return rows;
}

async function loadVendorMappings(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  vendorId: string,
  productIds?: string[],
): Promise<MappingRow[]> {
  if (productIds && productIds.length > 0) {
    const rows: MappingRow[] = [];
    for (const chunk of chunkIds(productIds)) {
      const page = await fetchAllPages<MappingRow>((from, to) =>
        supabase
          .from("vendor_product_mapping")
          .select(
            "internal_product_id, vendor_sku, vendor_product_name, vendor_uom, last_invoice_unit_price, agreed_discount_text",
          )
          .eq("vendor_id", vendorId)
          .in("internal_product_id", chunk)
          .range(from, to),
      );
      if (page.error) throw new Error(page.error.message);
      rows.push(...page.data);
    }
    return rows;
  }

  const page = await fetchAllPages<MappingRow>((from, to) =>
    supabase
      .from("vendor_product_mapping")
      .select(
        "internal_product_id, vendor_sku, vendor_product_name, vendor_uom, last_invoice_unit_price, agreed_discount_text",
      )
      .eq("vendor_id", vendorId)
      .range(from, to),
  );
  if (page.error) throw new Error(page.error.message);
  return page.data;
}

function mappingByProductId(rows: MappingRow[]): Map<string, MappingRow> {
  const map = new Map<string, MappingRow>();
  for (const row of rows) {
    const id = row.internal_product_id ? String(row.internal_product_id) : "";
    if (!id || map.has(id)) continue;
    map.set(id, row);
  }
  return map;
}

export async function searchPurchaseVendors(keyword: string): Promise<{
  data: PurchaseVendorHit[];
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const trimmed = keyword.trim();
    if (trimmed.length < 1) return { data: [], error: null };
    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("contacts")
      .select("id, company_name, tax_id")
      .or(`company_name.ilike.%${trimmed}%,nickname.ilike.%${trimmed}%,tax_id.ilike.%${trimmed}%`)
      .order("company_name", { ascending: true })
      .limit(20);
    if (error) return { data: [], error: error.message };
    return {
      data: (data ?? []).map((row) => ({
        id: String(row.id),
        company_name: String(row.company_name ?? "").trim() || "ไม่ระบุชื่อ",
        tax_id: row.tax_id ? String(row.tax_id) : null,
      })),
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "ค้นหาผู้ขายไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function getPurchaseVendor(contactId: string): Promise<{
  data: PurchaseVendorHit | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const id = contactId.trim();
    if (!id) return { data: null, error: null };
    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("contacts")
      .select("id, company_name, tax_id")
      .eq("id", id)
      .maybeSingle();
    if (error) return { data: null, error: error.message };
    if (!data) return { data: null, error: null };
    return {
      data: {
        id: String(data.id),
        company_name: String(data.company_name ?? "").trim() || "ไม่ระบุชื่อ",
        tax_id: data.tax_id ? String(data.tax_id) : null,
      },
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "อ่านข้อมูลผู้ขายไม่สำเร็จ";
    return { data: null, error: message };
  }
}

export async function listVendorApTaxBills(contactId: string): Promise<{
  data: PurchaseVendorBillSummary[];
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const id = contactId.trim();
    if (!id) return { data: [], error: null };
    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("documents")
      .select(
        "id, doc_no, doc_type, doc_date, reference_no, tax_invoice_no, vat_type, net_before_vat, sub_total, grand_total, payment_status",
      )
      .eq("contact_id", id)
      .in("doc_type", ["AP_TAX", "AP_INV", "AP_CASH"])
      .in("status", ["ISSUED", "PAID", "COMPLETED"])
      .or("is_voided.is.null,is_voided.eq.false")
      .order("doc_date", { ascending: false })
      .limit(200);
    if (error) return { data: [], error: error.message };
    return {
      data: (data ?? []).map((row) => mapVendorBill(row as Record<string, unknown>)),
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "ดึงบิลซื้อของผู้ขายไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function getPurchaseBillCreditContext(
  documentId: string,
): Promise<{ data: SourcePurchaseBillContext | null; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const docId = documentId.trim();
    if (!docId || !isUuid(docId)) {
      return { data: null, error: "รหัสบิลซื้อต้นทางไม่ถูกต้อง" };
    }

    const supabase = createSupabaseServerClient();
    const { data: doc, error: docError } = await supabase
      .from("documents")
      .select(
        "id, doc_no, doc_type, status, doc_date, contact_id, reference_no, tax_invoice_no, tax_invoice_date, vat_type, sub_total, total_amount, discount_amount, discount_text, net_before_vat, pre_vat_amount, vat_amount, tax_amount, grand_total, payment_status, is_voided",
      )
      .eq("id", docId)
      .maybeSingle();
    if (docError) return { data: null, error: docError.message };
    if (!doc) return { data: null, error: "ไม่พบบิลซื้อต้นทาง" };
    if (doc.is_voided === true || String(doc.status) === "VOID") {
      return { data: null, error: "บิลซื้อต้นทางถูกยกเลิกแล้ว" };
    }

    const contactId = String(doc.contact_id ?? "").trim();
    const vatType = normalizePurchaseCnVatMode(String(doc.vat_type ?? ""));
    const headerNetBeforeVat = roundCn2(
      asNumber(doc.net_before_vat) || asNumber(doc.pre_vat_amount) || asNumber(doc.sub_total),
    );
    const headerVatAmount = roundCn2(asNumber(doc.vat_amount) || asNumber(doc.tax_amount));
    const headerGrandTotal = roundCn2(asNumber(doc.grand_total));

    const itemsResult = await supabase
      .from("document_items")
      .select(
        "id, product_id, description, qty, uom_used, unit_price, discount_text, discount_amount, line_total, item_nature, sort_order",
      )
      .eq("document_id", docId)
      .order("sort_order", { ascending: true });
    if (itemsResult.error) return { data: null, error: itemsResult.error.message };

    let sourceItems: SourceItemRow[] = (itemsResult.data ?? []).map((row, index) => ({
      id: String(row.id),
      product_id: row.product_id ? String(row.product_id) : null,
      description: asNullableText(row.description),
      qty: asNumber(row.qty),
      uom_used: asNullableText(row.uom_used),
      unit_price: asNumber(row.unit_price),
      discount_text: asNullableText(row.discount_text),
      discount_amount: asNumber(row.discount_amount),
      line_total: asNumber(row.line_total),
      item_nature: String(row.item_nature ?? "STOCK_ITEM"),
      sort_order: Number(row.sort_order ?? index + 1),
    }));

    if (sourceItems.length === 0) {
      const headerLookup = await supabase
        .from("doc_headers")
        .select("id")
        .eq("contact_id", contactId)
        .eq("doc_type", String(doc.doc_type ?? ""))
        .eq("doc_no", String(doc.doc_no ?? ""))
        .maybeSingle();
      if (headerLookup.error) return { data: null, error: headerLookup.error.message };
      if (headerLookup.data?.id) {
        const details = await supabase
          .from("doc_details")
          .select(
            "id, product_id, description, qty, uom_used, unit_price, discount_text, discount_amount, line_total",
          )
          .eq("doc_header_id", headerLookup.data.id);
        if (details.error) return { data: null, error: details.error.message };
        sourceItems = (details.data ?? []).map((row, index) => ({
          id: String(row.id),
          product_id: row.product_id ? String(row.product_id) : null,
          description: asNullableText(row.description),
          qty: asNumber(row.qty),
          uom_used: asNullableText(row.uom_used),
          unit_price: asNumber(row.unit_price),
          discount_text: asNullableText(row.discount_text),
          discount_amount: asNumber(row.discount_amount),
          line_total: asNumber(row.line_total),
          item_nature: "STOCK_ITEM",
          sort_order: index + 1,
        }));
      }
    }

    const productIds = sourceItems
      .map((item) => item.product_id)
      .filter((id): id is string => Boolean(id));
    const products = productIds.length > 0 ? await loadProductsByIds(supabase, productIds) : [];
    const productMap = new Map(products.map((row) => [row.id, row]));
    const modelIds = products
      .map((row) => row.model_id)
      .filter((id): id is string => Boolean(id));
    const models = modelIds.length > 0 ? await loadModelsByIds(supabase, modelIds) : [];
    const modelMap = new Map(models.map((row) => [row.id, row]));
    const mappings =
      contactId && productIds.length > 0
        ? await loadVendorMappings(supabase, contactId, productIds)
        : [];
    const mappingMap = mappingByProductId(mappings);

    const creditNotesResult = await supabase
      .from("documents")
      .select("id, doc_no, doc_date, reference_no, grand_total, status, is_voided")
      .eq("doc_type", "AP_CN")
      .or(`ref_document_id.eq.${docId},ref_doc_id.eq.${docId}`)
      .neq("status", "VOID")
      .or("is_voided.is.null,is_voided.eq.false");
    if (creditNotesResult.error) {
      return { data: null, error: creditNotesResult.error.message };
    }

    const existingCreditNotes: ExistingPurchaseCnSummary[] = (creditNotesResult.data ?? [])
      .filter((row) => row.is_voided !== true && String(row.status) !== "VOID")
      .map((row) => ({
        id: String(row.id),
        doc_no: String(row.doc_no ?? ""),
        doc_date: String(row.doc_date ?? "").slice(0, 10),
        reference_no: asNullableText(row.reference_no),
        grand_total: roundCn2(asNumber(row.grand_total)),
      }));

    const creditedByProduct = new Map<string, number>();
    const creditedByDescription = new Map<string, number>();
    const creditNoteIds = existingCreditNotes.map((row) => row.id);
    if (creditNoteIds.length > 0) {
      for (const chunk of chunkIds(creditNoteIds)) {
        const creditedItems = await supabase
          .from("document_items")
          .select("product_id, description, qty")
          .in("document_id", chunk);
        if (creditedItems.error) {
          return { data: null, error: creditedItems.error.message };
        }
        for (const row of creditedItems.data ?? []) {
          const qty = roundCn2(Math.max(0, asNumber(row.qty)));
          if (qty <= 0) continue;
          if (row.product_id) {
            const key = String(row.product_id);
            creditedByProduct.set(key, roundCn2((creditedByProduct.get(key) ?? 0) + qty));
          } else {
            const key = normalizeDescription(row.description);
            if (!key) continue;
            creditedByDescription.set(
              key,
              roundCn2((creditedByDescription.get(key) ?? 0) + qty),
            );
          }
        }
      }
    }

    const remainingCreditByProduct = new Map(creditedByProduct);
    const remainingCreditByDescription = new Map(creditedByDescription);

    const itemsLineTotalSum = roundCn2(
      sourceItems.reduce((sum, item) => sum + asNumber(item.line_total), 0),
    );
    const anyLineHasDiscount = sourceItems.some(
      (item) =>
        asNumber(item.discount_amount) > 0.009 || Boolean(item.discount_text?.trim()),
    );
    const inferredHeaderDiscountText = inferHeaderBillDiscountText({
      itemsLineTotalSum,
      anyLineHasDiscount,
      headerDiscountAmount: asNumber(doc.discount_amount),
      headerDiscountText: asNullableText(doc.discount_text),
      headerNetBeforeVat,
      headerGrandTotal,
      headerVatType: vatType,
    });

    const items: SourcePurchaseBillItem[] = sourceItems.map((item) => {
      const product = item.product_id ? productMap.get(item.product_id) : undefined;
      const model = product?.model_id ? modelMap.get(product.model_id) : undefined;
      const mapping = item.product_id ? mappingMap.get(item.product_id) : undefined;
      const purchasedQty = roundCn2(Math.max(0, item.qty));
      let creditedQty = 0;
      if (item.product_id) {
        const pool = remainingCreditByProduct.get(item.product_id) ?? 0;
        creditedQty = roundCn2(Math.min(purchasedQty, Math.max(0, pool)));
        remainingCreditByProduct.set(
          item.product_id,
          roundCn2(Math.max(0, pool - creditedQty)),
        );
      } else {
        const key = normalizeDescription(item.description);
        const pool = remainingCreditByDescription.get(key) ?? 0;
        creditedQty = roundCn2(Math.min(purchasedQty, Math.max(0, pool)));
        remainingCreditByDescription.set(key, roundCn2(Math.max(0, pool - creditedQty)));
      }

      const recovered = recoverSourceLinePricing({
        qty: purchasedQty,
        unitPrice: item.unit_price,
        discountText: item.discount_text,
        discountAmount: item.discount_amount,
        lineTotal: item.line_total,
        inferredHeaderDiscountText,
        mappingLastInvoiceUnitPrice: mapping?.last_invoice_unit_price ?? null,
        mappingAgreedDiscountText: mapping?.agreed_discount_text ?? null,
      });

      const fallbackDescription =
        item.description ||
        mapping?.vendor_product_name ||
        displayProductName(product, product?.sku ?? "สินค้า");

      return {
        source_item_id: item.id,
        product_id: item.product_id,
        sku: product?.sku ?? null,
        vendor_sku: mapping?.vendor_sku ?? null,
        brand_model_code: model?.brand_model_code ?? product?.brand_color_code ?? null,
        description: displayProductName(product, fallbackDescription),
        uom: item.uom_used || mapping?.vendor_uom || product?.base_uom || "ชิ้น",
        purchased_qty: purchasedQty,
        credited_qty: creditedQty,
        remaining_qty: roundCn2(Math.max(0, purchasedQty - creditedQty)),
        unit_price: recovered.unitPrice,
        discount_text: recovered.discountText,
        net_unit_price: recovered.netUnitPrice,
        original_line_total: roundCn2(item.line_total),
        item_nature: item.item_nature,
      };
    });

    return {
      data: {
        id: String(doc.id),
        doc_no: String(doc.doc_no ?? ""),
        doc_type: String(doc.doc_type ?? ""),
        doc_date: String(doc.doc_date ?? "").slice(0, 10),
        contact_id: contactId,
        reference_no: asNullableText(doc.reference_no),
        tax_invoice_no: asNullableText(doc.tax_invoice_no),
        tax_invoice_date: doc.tax_invoice_date
          ? String(doc.tax_invoice_date).slice(0, 10)
          : null,
        vat_type: vatType,
        net_before_vat: headerNetBeforeVat,
        vat_amount: headerVatAmount,
        grand_total: headerGrandTotal,
        payment_status: asNullableText(doc.payment_status),
        existing_credit_notes: existingCreditNotes,
        items,
      },
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "อ่านรายการจากบิลซื้อต้นทางไม่สำเร็จ";
    return { data: null, error: message };
  }
}

function resolveSuggestedPrice(params: {
  product: ProductRow;
  mapping: MappingRow | undefined;
}): Pick<
  VendorProductCreditSearchHit,
  "suggested_unit_price" | "suggested_discount_text" | "price_source"
> {
  const mappingPrice = Number(params.mapping?.last_invoice_unit_price ?? 0);
  if (mappingPrice > 0) {
    return {
      suggested_unit_price: roundCn2(mappingPrice),
      suggested_discount_text: params.mapping?.agreed_discount_text?.trim() ?? "",
      price_source: "VENDOR_MAPPING",
    };
  }
  const productPrice = Number(params.product.last_invoice_unit_price ?? 0);
  if (productPrice > 0) {
    return {
      suggested_unit_price: roundCn2(productPrice),
      suggested_discount_text: params.mapping?.agreed_discount_text?.trim() ?? "",
      price_source: "PRODUCT_LAST_INVOICE",
    };
  }
  return {
    suggested_unit_price: roundCn2(Number(params.product.cost_price ?? 0)),
    suggested_discount_text: "",
    price_source: "COST_PRICE",
  };
}

export async function searchVendorProductsForCreditNote(
  contactId: string | null,
  keyword: string,
): Promise<{ data: VendorProductCreditSearchHit[]; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const kw = keyword.replace(/[%_(),]/g, " ").trim();
    if (kw.length < 1) return { data: [], error: null };

    const supabase = createSupabaseServerClient();
    const vendorId = contactId?.trim() || "";

    const mappingSearch = vendorId
      ? supabase
          .from("vendor_product_mapping")
          .select(
            "internal_product_id, vendor_sku, vendor_product_name, vendor_uom, last_invoice_unit_price, agreed_discount_text",
          )
          .eq("vendor_id", vendorId)
          .or(`vendor_sku.ilike.%${kw}%,vendor_product_name.ilike.%${kw}%`)
          .limit(30)
      : Promise.resolve({ data: [] as MappingRow[], error: null });

    const modelSearch = supabase
      .from("product_models")
      .select("id, model_code, brand_model_code, name")
      .or(`model_code.ilike.%${kw}%,brand_model_code.ilike.%${kw}%,name.ilike.%${kw}%`)
      .limit(25);

    const productSearch = supabase
      .from("products")
      .select(
        "id, model_id, sku, name, short_name, color, brand_color_code, brand_color_name, size, base_uom, cost_price, last_invoice_unit_price",
      )
      .eq("is_active", true)
      .or(`sku.ilike.%${kw}%,name.ilike.%${kw}%,short_name.ilike.%${kw}%`)
      .limit(30);

    const [mappingResult, modelResult, productResult] = await Promise.all([
      mappingSearch,
      modelSearch,
      productSearch,
    ]);
    if (mappingResult.error) return { data: [], error: mappingResult.error.message };
    if (modelResult.error) return { data: [], error: modelResult.error.message };
    if (productResult.error) return { data: [], error: productResult.error.message };

    const mappingHits = (mappingResult.data ?? []) as MappingRow[];
    const modelHits = (modelResult.data ?? []) as ModelRow[];
    const productHits = (productResult.data ?? []) as ProductRow[];

    const extraProductIds = mappingHits
      .map((row) => row.internal_product_id)
      .filter((id): id is string => Boolean(id));
    const extraModelIds = modelHits.map((row) => String(row.id));

    const extraProducts: ProductRow[] = [];
    if (extraProductIds.length > 0) {
      extraProducts.push(...(await loadProductsByIds(supabase, extraProductIds)));
    }
    if (extraModelIds.length > 0) {
      for (const chunk of chunkIds(extraModelIds)) {
        const { data, error } = await supabase
          .from("products")
          .select(
            "id, model_id, sku, name, short_name, color, brand_color_code, brand_color_name, size, base_uom, cost_price, last_invoice_unit_price",
          )
          .eq("is_active", true)
          .in("model_id", chunk)
          .limit(40);
        if (error) return { data: [], error: error.message };
        for (const row of data ?? []) {
          extraProducts.push({
            id: String(row.id),
            model_id: row.model_id ? String(row.model_id) : null,
            sku: String(row.sku ?? ""),
            name: String(row.name ?? ""),
            short_name: asNullableText(row.short_name),
            color: asNullableText(row.color),
            brand_color_code: asNullableText(row.brand_color_code),
            brand_color_name: asNullableText(row.brand_color_name),
            size: asNullableText(row.size),
            base_uom: asNullableText(row.base_uom),
            cost_price: row.cost_price == null ? null : asNumber(row.cost_price),
            last_invoice_unit_price:
              row.last_invoice_unit_price == null
                ? null
                : asNumber(row.last_invoice_unit_price),
          });
        }
      }
    }

    const merged = new Map<string, ProductRow>();
    for (const row of [...productHits, ...extraProducts]) {
      if (!merged.has(row.id)) merged.set(row.id, row);
      if (merged.size >= 40) break;
    }
    const products = [...merged.values()].slice(0, 40);
    const productIds = products.map((row) => row.id);
    const mappings =
      vendorId && productIds.length > 0
        ? await loadVendorMappings(supabase, vendorId, productIds)
        : mappingHits;
    const mappingMap = mappingByProductId(mappings);
    const modelIds = products
      .map((row) => row.model_id)
      .filter((id): id is string => Boolean(id));
    const models = modelIds.length > 0 ? await loadModelsByIds(supabase, modelIds) : [];
    const modelMap = new Map(models.map((row) => [row.id, row]));

    const hits: VendorProductCreditSearchHit[] = products.map((product) => {
      const mapping = mappingMap.get(product.id);
      const model = product.model_id ? modelMap.get(product.model_id) : undefined;
      const price = resolveSuggestedPrice({ product, mapping });
      return {
        id: product.id,
        sku: product.sku,
        vendor_sku: mapping?.vendor_sku ?? null,
        brand_model_code: model?.brand_model_code ?? product.brand_color_code,
        name: displayProductName(product, product.name),
        base_uom: product.base_uom,
        ...price,
      };
    });

    return { data: hits, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "ค้นหาสินค้าสำหรับใบลดหนี้ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function savePurchaseCreditNote(
  input: SavePurchaseCreditNoteInput,
): Promise<{ data: { id: string; doc_no: string } | null; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };

    const contactId = input.contact_id?.trim() ?? "";
    const referenceNo = input.reference_no?.trim() ?? "";
    const docDate = input.doc_date?.trim() ?? "";
    const reportingDate = monthStart(input.vat_reporting_date ?? "") ?? monthStart(docDate);
    const vatType: PurchaseCnVatMode = isVatCalculationType(String(input.vat_type ?? ""))
      ? (input.vat_type as PurchaseCnVatMode)
      : "EXCLUSIVE";
    if (!contactId) return { data: null, error: "กรุณาเลือกผู้ขาย" };
    if (!referenceNo) return { data: null, error: "กรุณากรอกเลขที่ใบลดหนี้ของผู้ขาย" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) {
      return { data: null, error: "วันที่ออกใบลดหนี้ไม่ถูกต้อง" };
    }
    if (!reportingDate) return { data: null, error: "งวดเดือนที่ยื่นภาษีซื้อไม่ถูกต้อง" };

    const supabase = createSupabaseServerClient();
    const { data: periodClosed, error: periodError } = await supabase.rpc(
      "is_period_closed",
      { doc_date: docDate },
    );
    if (periodError) return { data: null, error: periodError.message };
    if (periodClosed === true) {
      return {
        data: null,
        error: `งวดบัญชีของวันที่ ${docDate} ถูกปิดงวดแล้ว กรุณาตรวจสอบวันที่ออกใบลดหนี้ หรือเปิดงวดบัญชีชั่วคราวก่อนบันทึก`,
      };
    }

    const duplicate = await supabase
      .from("documents")
      .select("id, doc_no")
      .eq("contact_id", contactId)
      .eq("doc_type", "AP_CN")
      .eq("reference_no", referenceNo)
      .neq("status", "VOID")
      .or("is_voided.is.null,is_voided.eq.false")
      .limit(1)
      .maybeSingle();
    if (duplicate.error) return { data: null, error: duplicate.error.message };
    if (duplicate.data) {
      return {
        data: null,
        error: `เลขที่ใบลดหนี้ ${referenceNo} ของผู้ขายรายนี้เคยบันทึกไว้แล้ว (${duplicate.data.doc_no})`,
      };
    }

    const returnStock = input.return_stock_flag !== false;
    const refId = input.ref_document_id?.trim() || null;
    const vendorInvoice = input.vendor_ref_invoice_no?.trim() || null;
    const activeLines = (input.lines ?? []).filter((line) => Number(line.qty ?? 0) > 0);

    if (returnStock) {
      const missingSku = activeLines.find((line) => !String(line.product_id ?? "").trim());
      if (missingSku) {
        return {
          data: null,
          error:
            "รายการที่ติ๊ก 'คืนสต็อกสินค้าจริงให้ผู้ขาย' ต้องผูก SKU สินค้าในระบบทุกบรรทัด (กรุณาดึงรายการจากบิลซื้อต้นทาง หรือค้นหาเพิ่ม SKU หรือนำติ๊กคืนสต็อกออกหากเป็นใบลดหนี้ส่วนลดราคา)",
        };
      }
    }

    if (refId && returnStock) {
      const context = await getPurchaseBillCreditContext(refId);
      if (context.error || !context.data) {
        return { data: null, error: context.error ?? "อ่านบิลซื้อต้นทางไม่สำเร็จ" };
      }
      const remainingByProduct = new Map<string, { sku: string; remaining: number }>();
      for (const item of context.data.items) {
        if (!item.product_id) continue;
        const current = remainingByProduct.get(item.product_id);
        remainingByProduct.set(item.product_id, {
          sku: item.sku || item.vendor_sku || item.product_id,
          remaining: roundCn2((current?.remaining ?? 0) + item.remaining_qty),
        });
      }
      const returnedByProduct = new Map<string, number>();
      for (const line of activeLines) {
        const productId = String(line.product_id ?? "").trim();
        if (!productId) continue;
        returnedByProduct.set(
          productId,
          roundCn2((returnedByProduct.get(productId) ?? 0) + Number(line.qty ?? 0)),
        );
      }
      for (const [productId, returnedQty] of returnedByProduct) {
        const source = remainingByProduct.get(productId);
        if (!source) continue;
        if (returnedQty > source.remaining + 0.001) {
          return {
            data: null,
            error: `จำนวนคืนของ SKU ${source.sku} เกินยอดคงเหลือคืนได้ (${source.remaining}) ตามบิลซื้อต้นทาง`,
          };
        }
      }
    }

    const snapshot = computePurchaseCreditNoteSnapshot({
      lines: activeLines.map((line) => ({
        qty: Number(line.qty ?? 0),
        unitPrice: Number(line.unit_price ?? 0),
        discountText: String(line.discount_text ?? ""),
      })),
      vatType,
      manualVatOverride: input.manual_vat_amount,
      sourcePreVatBase: null,
    });

    const priced = activeLines
      .map((line, index) => {
        const calc = snapshot.lines[index];
        return {
          product_id: line.product_id?.trim() || null,
          description: String(line.description ?? "").trim(),
          qty: calc?.qty ?? 0,
          uom: String(line.uom ?? "").trim() || "ชิ้น",
          unit_price: calc?.unitPrice ?? 0,
          discount_text: String(line.discount_text ?? "").trim() || null,
          discount: calc?.discount ?? 0,
          net: calc?.net ?? 0,
          base: calc?.base ?? 0,
          unitCostExVat: calc?.unitCostExVat ?? 0,
        };
      })
      .filter((line) => line.qty > 0 && (line.description || line.product_id));

    if (priced.length === 0) {
      return { data: null, error: "กรุณาระบุสินค้าที่ส่งคืนอย่างน้อย 1 รายการ" };
    }

    const rate = vatType === "NONE" ? 0 : 7;
    const numbered = await generateDocumentNumber("AP_CN", docDate);
    if (!numbered.data) {
      return { data: null, error: numbered.error ?? "ออกเลขที่ PCN ไม่สำเร็จ" };
    }
    const docNo = numbered.data;
    const nowIso = new Date().toISOString();
    const baseNote = vendorInvoice
      ? `ใบลดหนี้ซื้อ ${referenceNo} อ้างอิง ${vendorInvoice}`
      : `ใบลดหนี้ซื้อ ${referenceNo}`;

    const created = await supabase
      .from("documents")
      .insert({
        doc_no: docNo,
        doc_type: "AP_CN",
        status: "ISSUED",
        doc_date: docDate,
        contact_id: contactId,
        ref_document_id: refId,
        ref_doc_id: refId,
        reference_no: referenceNo,
        vendor_ref_invoice_no: vendorInvoice,
        vat_reporting_date: reportingDate,
        return_stock_flag: returnStock,
        sub_total: snapshot.goodsNetTotal,
        total_amount: snapshot.goodsNetTotal,
        discount_amount: snapshot.discountTotal,
        tax_rate: rate,
        tax_amount: snapshot.vatAmount,
        vat_type: vatType,
        vat_rate: rate,
        net_before_vat: snapshot.netBeforeVat,
        pre_vat_amount: snapshot.netBeforeVat,
        vat_amount: snapshot.vatAmount,
        grand_total: snapshot.grandTotal,
        tax_invoice_no: referenceNo,
        tax_invoice_date: docDate,
        tax_reported_base: snapshot.netBeforeVat,
        tax_reported_vat: snapshot.vatAmount,
        paid_amount: 0,
        payment_status: "UNPAID",
        notes: `${baseNote}\nอ้างอิงบิลซัพพลายเออร์: ${referenceNo}`,
        created_by: owner.userId,
        updated_at: nowIso,
      } as never)
      .select("id, doc_no")
      .single();

    if (created.error || !created.data) {
      return { data: null, error: created.error?.message ?? "บันทึกใบลดหนี้ซื้อไม่สำเร็จ" };
    }

    const documentId = created.data.id;
    const itemInsert = await supabase.from("document_items").insert(
      priced.map((line, index) => ({
        document_id: documentId,
        product_id: line.product_id,
        description: (line.description || "สินค้าส่งคืน").slice(0, 255),
        qty: line.qty,
        uom_used: line.uom,
        unit_price: line.unit_price,
        unit_cost_price: line.qty > 0 ? roundCn2(line.base / line.qty) : line.unit_price,
        unit_cost_ex_vat: line.unitCostExVat,
        discount_text: line.discount_text,
        discount_amount: line.discount,
        line_total: line.net,
        sort_order: index + 1,
      })),
    );
    if (itemInsert.error) {
      await supabase.from("documents").delete().eq("id", documentId);
      return { data: null, error: itemInsert.error.message };
    }

    if (returnStock) {
      const ledgerRows = priced
        .filter((line) => line.product_id && line.qty > 0)
        .map((line) => ({
          product_id: line.product_id,
          document_id: documentId,
          doc_header_id: documentId,
          trans_type: "OUT",
          qty: roundCn2(-Math.abs(line.qty)),
          unit_cost: line.unitCostExVat,
          tx_date: docDate,
          notes: `คืนสินค้าผู้ขายตามใบลดหนี้ ${docNo} (${referenceNo})`.slice(0, 255),
        }));
      if (ledgerRows.length > 0) {
        const ledger = await supabase.from("inventory_ledger").insert(ledgerRows as never);
        if (ledger.error && /tx_date|42703/i.test(ledger.error.message)) {
          const retry = await supabase.from("inventory_ledger").insert(
            ledgerRows.map(({ tx_date: _txDate, ...row }) => row) as never,
          );
          if (retry.error) {
            await supabase.from("document_items").delete().eq("document_id", documentId);
            await supabase.from("documents").delete().eq("id", documentId);
            return { data: null, error: retry.error.message };
          }
        } else if (ledger.error) {
          await supabase.from("document_items").delete().eq("document_id", documentId);
          await supabase.from("documents").delete().eq("id", documentId);
          return { data: null, error: ledger.error.message };
        }
      }
    }

    revalidatePath("/purchases");
    revalidatePath("/finance/ap-payment");
    revalidatePath("/finance/billing-notes");
    revalidatePath("/finance/tax-reports");
    return { data: { id: documentId, doc_no: docNo }, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "บันทึกใบลดหนี้ซื้อไม่สำเร็จ";
    return { data: null, error: message };
  }
}

export async function uploadPurchaseCreditNoteFile(
  formData: FormData,
): Promise<{ success: boolean; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { success: false, error: owner.error };
    const documentId = String(formData.get("document_id") ?? "").trim();
    const file = formData.get("file");
    if (!documentId) return { success: false, error: "ไม่พบรหัสใบลดหนี้" };
    if (!(file instanceof File) || file.size <= 0) {
      return { success: false, error: "กรุณาเลือกไฟล์ใบลดหนี้" };
    }
    const mime = (file.type || "").toLowerCase();
    const allowed = new Set([
      "application/pdf",
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
    ]);
    if (mime && !allowed.has(mime)) {
      return { success: false, error: "รองรับเฉพาะ PDF หรือรูปภาพ" };
    }
    const supabase = createSupabaseServerClient();
    const { data: doc, error: docError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type")
      .eq("id", documentId)
      .maybeSingle();
    if (docError || !doc || String(doc.doc_type) !== "AP_CN") {
      return { success: false, error: docError?.message ?? "ไม่พบใบลดหนี้ซื้อ" };
    }
    const ext = mime === "application/pdf" ? "pdf" : mime.includes("png") ? "png" : "jpg";
    const path = `purchase-cn/${doc.doc_no}-${Date.now()}.${ext}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploaded = await supabase.storage
      .from("document_attachments")
      .upload(path, bytes, { contentType: mime || "application/octet-stream", upsert: false });
    if (uploaded.error) return { success: false, error: uploaded.error.message };
    const url = supabase.storage.from("document_attachments").getPublicUrl(path).data.publicUrl;
    const saved = await supabase
      .from("documents")
      .update({
        original_receipt_url: url,
        attachment_url: url,
        attached_file_url: url,
        updated_at: new Date().toISOString(),
      })
      .eq("id", documentId);
    if (saved.error) return { success: false, error: saved.error.message };
    revalidatePath(`/purchases/${encodeURIComponent(String(doc.doc_no))}`);
    return { success: true, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "อัปโหลดใบลดหนี้ไม่สำเร็จ";
    return { success: false, error: message };
  }
}
