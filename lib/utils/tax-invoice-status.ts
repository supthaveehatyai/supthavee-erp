export const TAX_INVOICE_STATUSES = [
  "TAX_READY",
  "PENDING_TAX_INVOICE",
  "CONSOLIDATED_CHILD",
] as const;

export type TaxInvoiceStatus = (typeof TAX_INVOICE_STATUSES)[number];

export type ReceiptTaxInvoiceChoice = "TAX_READY" | "PENDING_TAX_INVOICE";

export function normalizeTaxInvoiceStatus(value: unknown): TaxInvoiceStatus | null {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase();
  if (
    raw === "TAX_READY" ||
    raw === "PENDING_TAX_INVOICE" ||
    raw === "CONSOLIDATED_CHILD"
  ) {
    return raw;
  }
  return null;
}

/** ORNC (กมลกิจ) and the vendor's remembered status start the receipt picker. */
export function suggestReceiptTaxInvoiceStatus(input: {
  referenceNo?: string | null;
  vendorName?: string | null;
  vendorUsesTemporaryBill?: boolean | null;
  defaultTaxInvoiceStatus?: string | null;
  paperZeroVatOnTaxableBill?: boolean | null;
}): ReceiptTaxInvoiceChoice {
  const reference = String(input.referenceNo ?? "")
    .trim()
    .toUpperCase();
  if (reference.startsWith("ORNC")) return "PENDING_TAX_INVOICE";
  if (input.paperZeroVatOnTaxableBill === true) return "PENDING_TAX_INVOICE";
  const remembered = normalizeTaxInvoiceStatus(input.defaultTaxInvoiceStatus);
  if (remembered === "PENDING_TAX_INVOICE" || remembered === "TAX_READY") {
    return remembered;
  }
  if (input.vendorUsesTemporaryBill) return "PENDING_TAX_INVOICE";
  const name = String(input.vendorName ?? "").replace(/\s+/g, "");
  const nameLower = name.toLowerCase();
  if (
    name.includes("กมลกิจ") ||
    name.includes("ซีพียู") ||
    name.includes("โอไอซี") ||
    name.includes("ขวัญนคร") ||
    name.includes("อีอาร์เค") ||
    nameLower.includes("uea")
  ) {
    return "PENDING_TAX_INVOICE";
  }
  return "TAX_READY";
}

export function isNonVatPurchaseContext(input: {
  docType?: string | null;
  vatType?: string | null;
  vendorTaxTier?: string | null;
}): boolean {
  const docType = String(input.docType ?? "").trim().toUpperCase();
  if (docType === "AP_INV") return true;
  const vat = String(input.vatType ?? "").trim().toUpperCase();
  if (vat === "EXCLUSIVE" || vat === "INCLUSIVE" || vat === "EXC_VAT" || vat === "INC_VAT") {
    return false;
  }
  if (vat === "NONE" || vat === "NON_VAT") return true;
  if (docType === "AP_TAX" || docType === "AP_CASH") return false;
  const tier = String(input.vendorTaxTier ?? "").trim();
  return tier === "INDIVIDUAL_ID_1_2" || tier === "INTERNAL_NO_ID_1_3";
}

export function purchaseTierForVendor(vendorTaxTier: string | null | undefined): {
  docType: "AP_INV";
  vatType: "NONE";
  accountingTaxTier: "RECEIPT_1_2" | "INTERNAL_1_3";
} | null {
  const tier = String(vendorTaxTier ?? "").trim();
  if (tier === "INDIVIDUAL_ID_1_2") {
    return { docType: "AP_INV", vatType: "NONE", accountingTaxTier: "RECEIPT_1_2" };
  }
  if (tier === "INTERNAL_NO_ID_1_3") {
    return { docType: "AP_INV", vatType: "NONE", accountingTaxTier: "INTERNAL_1_3" };
  }
  return null;
}

export function roundTaxMoney(value: number): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}
