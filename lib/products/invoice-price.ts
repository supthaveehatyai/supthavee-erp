import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveBaseIncVatPrice } from "@/lib/utils/purchase-tax";

export type InvoicePricedProduct = {
  id: string;
  cost_price: number;
  tax_type?: string | null;
  base_net_cost_ex_vat?: number;
  base_inc_vat_price?: number;
  last_invoice_unit_price?: number | null;
  last_invoice_vat_mode?: string | null;
  primary_vendor_id?: string | null;
  factory_net_cost_ex_vat?: number | null;
  vendor_default_tax_type?: string | null;
  vendor_last_invoice_price?: number | null;
  vendor_last_vat_mode?: string | null;
};

type ProductInvoiceRow = {
  id: string;
  cost_price: number | null;
  last_invoice_unit_price: number | null;
  last_invoice_vat_mode: string | null;
  product_models:
    | { vendor_id?: string | null }
    | { vendor_id?: string | null }[]
    | null;
};

type VendorPirRow = {
  internal_product_id: string | null;
  default_tax_type: string | null;
  last_invoice_unit_price?: number | null;
  last_invoice_vat_mode?: string | null;
  last_ex_vat_unit_cost?: number | null;
};

export function invoiceVatModeFromDocument(vatType: string): "INC_VAT" | "EXC_VAT" | "NONE" {
  const raw = vatType.trim().toUpperCase();
  if (raw === "INCLUSIVE" || raw === "INC_VAT") return "INC_VAT";
  if (raw === "EXCLUSIVE" || raw === "EXC_VAT") return "EXC_VAT";
  return "NONE";
}

function firstJoin<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function isMissingColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return error.code === "42703" || /column|schema cache|does not exist/i.test(message);
}

export function billUnitPriceForVatMode(
  vatType: string,
  netCostExVat: number,
  incVatPrice: number,
  productDefaultTaxMode?: string | null,
): number {
  const raw = vatType.trim().toUpperCase();
  if (raw === "INCLUSIVE" || raw === "INC_VAT") return incVatPrice;
  if (raw === "NONE") {
    const productMode = String(productDefaultTaxMode ?? "")
      .trim()
      .toUpperCase();
    if (productMode === "INC_VAT" || productMode === "INCLUSIVE") return incVatPrice;
    return netCostExVat;
  }
  return netCostExVat;
}

/** เติมราคาหน้าบิลจาก products โดยไม่เอา last_invoice_unit_price ไปแทนต้นทุนสต็อก */
export async function attachProductInvoicePrices(
  supabase: SupabaseClient,
  products: InvoicePricedProduct[],
  vendorId?: string | null,
): Promise<void> {
  const ids = [...new Set(products.map((product) => product.id).filter(Boolean))];
  const memory = new Map<
    string,
    {
      cost: number;
      price: number;
      mode: string | null;
      primaryVendorId: string | null;
    }
  >();
  for (let index = 0; index < ids.length; index += 400) {
    const chunk = ids.slice(index, index + 400);
    const { data, error } = await supabase
      .from("products")
      .select("id, cost_price, last_invoice_unit_price, last_invoice_vat_mode, product_models(vendor_id)")
      .in("id", chunk);
    if (error) return;
    for (const row of (data ?? []) as ProductInvoiceRow[]) {
      const model = firstJoin(row.product_models);
      memory.set(String(row.id), {
        cost: Number(row.cost_price) || 0,
        price: Number(row.last_invoice_unit_price) || 0,
        mode: row.last_invoice_vat_mode ? String(row.last_invoice_vat_mode) : null,
        primaryVendorId: model?.vendor_id ? String(model.vendor_id) : null,
      });
    }
  }

  const vendorPir = new Map<string, VendorPirRow>();
  const selectedVendorId = vendorId?.trim() ?? "";
  if (selectedVendorId) {
    for (let index = 0; index < ids.length; index += 400) {
      const chunk = ids.slice(index, index + 400);
      const rich = await supabase
        .from("vendor_product_mapping")
        .select(
          "internal_product_id, default_tax_type, last_invoice_unit_price, last_invoice_vat_mode, last_ex_vat_unit_cost",
        )
        .eq("vendor_id", selectedVendorId)
        .in("internal_product_id", chunk);
      let rows = (rich.data ?? []) as VendorPirRow[];
      if (rich.error && isMissingColumnError(rich.error)) {
        const fallback = await supabase
          .from("vendor_product_mapping")
          .select("internal_product_id, default_tax_type")
          .eq("vendor_id", selectedVendorId)
          .in("internal_product_id", chunk);
        if (fallback.error) break;
        rows = (fallback.data ?? []) as VendorPirRow[];
      } else if (rich.error) {
        break;
      }
      for (const row of rows) {
        const productId = String(row.internal_product_id ?? "").trim();
        if (productId) vendorPir.set(productId, row);
      }
    }
  }

  for (const product of products) {
    const remembered = memory.get(product.id);
    const pir = vendorPir.get(product.id);
    const productPrice = remembered?.price ?? 0;
    const productMode = remembered?.mode ?? null;
    const factoryNet =
      Number(
        productMode === "EXC_VAT" && productPrice > 0
          ? productPrice
          : remembered?.cost ?? product.cost_price,
      ) || 0;
    product.primary_vendor_id = remembered?.primaryVendorId ?? product.primary_vendor_id ?? null;
    product.factory_net_cost_ex_vat = factoryNet;
    product.vendor_default_tax_type = pir?.default_tax_type
      ? String(pir.default_tax_type)
      : product.vendor_default_tax_type ?? null;
    product.vendor_last_invoice_price =
      pir?.last_invoice_unit_price != null ? Number(pir.last_invoice_unit_price) || 0 : null;
    product.vendor_last_vat_mode = pir?.last_invoice_vat_mode
      ? String(pir.last_invoice_vat_mode)
      : null;

    const vendorInvoice = Number(pir?.last_invoice_unit_price) || 0;
    const vendorExVat = Number(pir?.last_ex_vat_unit_cost) || 0;
    const useVendorMemory = vendorInvoice > 0 || vendorExVat > 0;
    const net = useVendorMemory
      ? vendorExVat > 0
        ? vendorExVat
        : Number(product.cost_price) || factoryNet
      : Number(product.cost_price) || remembered?.cost || 0;
    const invoicePrice = useVendorMemory ? vendorInvoice : productPrice;
    const invoiceMode = useVendorMemory
      ? pir?.last_invoice_vat_mode
        ? String(pir.last_invoice_vat_mode)
        : pir?.default_tax_type
          ? String(pir.default_tax_type)
          : productMode
      : productMode;

    product.base_net_cost_ex_vat = net;
    product.last_invoice_unit_price = invoicePrice > 0 ? invoicePrice : null;
    product.last_invoice_vat_mode = invoiceMode;
    product.base_inc_vat_price = resolveBaseIncVatPrice({
      netCostExVat: net,
      lastInvoiceUnitPrice: invoicePrice > 0 ? invoicePrice : null,
      lastInvoiceVatMode: invoiceMode,
      productTaxMode: product.vendor_default_tax_type || product.tax_type,
    });
  }
}

/**
 * จำราคาตามหน้าบิลแยกจาก cost_price
 * cost_price / inventory_ledger ต้องเป็นต้นทุนก่อน VAT เท่านั้น
 */
export async function stampProductInvoicePrices(
  supabase: SupabaseClient,
  input: {
    vatType: string;
    documentId?: string | null;
    vendorId?: string | null;
    isSpotPurchase?: boolean;
    lines: Array<{
      productId: string;
      invoiceUnitPrice: number;
      exVatUnitCost: number;
      sortOrder?: number | null;
    }>;
  },
): Promise<void> {
  const mode = invoiceVatModeFromDocument(input.vatType);
  const latest = new Map<string, { invoicePrice: number; exVatUnitCost: number }>();
  for (const line of input.lines) {
    const productId = line.productId.trim();
    if (!productId) continue;
    const invoicePrice = Number(line.invoiceUnitPrice);
    if (!Number.isFinite(invoicePrice) || invoicePrice < 0) continue;
    latest.set(productId, {
      invoicePrice,
      exVatUnitCost: Number(line.exVatUnitCost) || 0,
    });
    const documentId = input.documentId?.trim();
    if (!documentId) continue;
    let update = supabase
      .from("document_items")
      .update({ unit_cost_ex_vat: Number(line.exVatUnitCost) || 0 })
      .eq("document_id", documentId)
      .eq("product_id", productId);
    if (line.sortOrder != null) update = update.eq("sort_order", line.sortOrder);
    const { error } = await update;
    if (error && error.code !== "42703") {
      console.error("[stampProductInvoicePrices] unit_cost_ex_vat", error.message);
    }
  }

  const vendorId = input.vendorId?.trim() ?? "";
  const isSpotPurchase = input.isSpotPurchase === true;
  if (vendorId && !isSpotPurchase) {
    for (const [productId, stamped] of latest) {
      const { error } = await supabase
        .from("vendor_product_mapping")
        .update({
          last_invoice_unit_price: stamped.invoicePrice,
          last_invoice_vat_mode: mode,
          last_ex_vat_unit_cost: stamped.exVatUnitCost,
          default_tax_type: mode === "NONE" ? "NON_VAT" : mode,
          last_purchased_at: new Date().toISOString(),
        })
        .eq("vendor_id", vendorId)
        .eq("internal_product_id", productId);
      if (error && !isMissingColumnError(error)) {
        console.error("[stampProductInvoicePrices] vendor_product_mapping", error.message);
      }
    }
  }

  if (isSpotPurchase) return;

  const productIds = [...latest.keys()];
  const primaryByProduct = new Map<string, string | null>();
  for (let index = 0; index < productIds.length; index += 400) {
    const chunk = productIds.slice(index, index + 400);
    const { data, error } = await supabase
      .from("products")
      .select("id, product_models(vendor_id)")
      .in("id", chunk);
    if (error) break;
    for (const row of (data ?? []) as Array<{
      id: string;
      product_models: { vendor_id?: string | null } | { vendor_id?: string | null }[] | null;
    }>) {
      const model = firstJoin(row.product_models);
      primaryByProduct.set(String(row.id), model?.vendor_id ? String(model.vendor_id) : null);
    }
  }

  for (const [productId, stamped] of latest) {
    const primaryVendorId = primaryByProduct.get(productId) ?? null;
    if (primaryVendorId && vendorId && primaryVendorId !== vendorId) continue;
    if (primaryVendorId && !vendorId) continue;
    const { error } = await supabase
      .from("products")
      .update({
        last_invoice_unit_price: stamped.invoicePrice,
        last_invoice_vat_mode: mode,
      })
      .eq("id", productId);
    if (error) {
      console.error("[stampProductInvoicePrices] products", error.message);
    }
  }
}
