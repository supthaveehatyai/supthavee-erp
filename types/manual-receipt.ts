import type { GoodsReceiptDocType } from "@/lib/constants/document";
import type { FreightTaxMode } from "@/lib/utils/dual-freight";
import type { VatCalculationType } from "@/lib/utils/document-summary";
import type { SalesProductSearchItem } from "@/types/document";

export type VendorMappedReceiptProduct = SalesProductSearchItem & {
  vendor_sku: string;
  purchase_uom_code: string | null;
  conversion_factor: number | null;
  primary_vendor_id?: string | null;
  factory_net_cost_ex_vat?: number | null;
  vendor_default_tax_type?: string | null;
  vendor_last_invoice_price?: number | null;
  vendor_last_vat_mode?: string | null;
};

export type ManualReceiptVendorContext = {
  docType: GoodsReceiptDocType | null;
  vatType: VatCalculationType | null;
  freightTaxMode: FreightTaxMode | null;
  source: string;
  products: VendorMappedReceiptProduct[];
};

export type GetManualReceiptVendorContextResult = {
  data: ManualReceiptVendorContext | null;
  error: string | null;
};

export type GetSmartSkuPickerCatalogResult = {
  data: SalesProductSearchItem[];
  error: string | null;
};
