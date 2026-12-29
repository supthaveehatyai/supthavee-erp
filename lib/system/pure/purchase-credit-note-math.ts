export type PurchaseCnVatMode = "EXCLUSIVE" | "INCLUSIVE" | "NONE";

export type PurchaseVendorHit = {
  id: string;
  company_name: string;
  tax_id: string | null;
};

export type PurchaseVendorBillSummary = {
  id: string;
  doc_no: string;
  doc_type: string;
  doc_date: string;
  reference_no: string | null;
  tax_invoice_no: string | null;
  vat_type: PurchaseCnVatMode;
  net_before_vat: number;
  grand_total: number;
  payment_status: string | null;
};

export type ExistingPurchaseCnSummary = {
  id: string;
  doc_no: string;
  doc_date: string;
  reference_no: string | null;
  grand_total: number;
};

export type SourcePurchaseBillItem = {
  source_item_id: string;
  product_id: string | null;
  sku: string | null;
  vendor_sku: string | null;
  brand_model_code: string | null;
  description: string;
  uom: string;
  purchased_qty: number;
  credited_qty: number;
  remaining_qty: number;
  unit_price: number;
  discount_text: string;
  net_unit_price: number;
  original_line_total: number;
  item_nature: string;
};

export type SourcePurchaseBillContext = {
  id: string;
  doc_no: string;
  doc_type: string;
  doc_date: string;
  contact_id: string;
  reference_no: string | null;
  tax_invoice_no: string | null;
  tax_invoice_date: string | null;
  vat_type: PurchaseCnVatMode;
  net_before_vat: number;
  vat_amount: number;
  grand_total: number;
  payment_status: string | null;
  existing_credit_notes: ExistingPurchaseCnSummary[];
  items: SourcePurchaseBillItem[];
};

export type VendorProductCreditSearchHit = {
  id: string;
  sku: string;
  vendor_sku: string | null;
  brand_model_code: string | null;
  name: string;
  base_uom: string | null;
  suggested_unit_price: number;
  suggested_discount_text: string;
  price_source: "VENDOR_MAPPING" | "PRODUCT_LAST_INVOICE" | "COST_PRICE";
};

export type PurchaseCnCalcLineInput = {
  qty: number;
  unitPrice: number;
  discountText: string;
};

export type PurchaseCnCalcLineResult = {
  qty: number;
  unitPrice: number;
  gross: number;
  discount: number;
  net: number;
  base: number;
  autoLineVat: number;
  autoLineGrand: number;
  unitCostExVat: number;
};

export type PurchaseCnFinancialSnapshot = {
  lines: PurchaseCnCalcLineResult[];
  grossTotal: number;
  discountTotal: number;
  goodsNetTotal: number;
  netBeforeVat: number;
  autoVatAmount: number;
  vatAmount: number;
  vatManualDiff: number;
  grandTotal: number;
  sourcePreVatBase: number | null;
  correctedPreVatBase: number | null;
};

export function roundCn2(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

export function roundCn4(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 10000) / 10000;
}

export function parseCreditNoteDiscount(gross: number, text: string): number {
  const raw = String(text ?? "").trim();
  if (!raw) return 0;
  const safeGross = Number.isFinite(gross) ? gross : 0;

  if (raw.includes("%")) {
    const parts = raw
      .split("+")
      .map((part) => part.trim())
      .filter(Boolean);
    let running = safeGross;
    for (const part of parts) {
      const pct = Number(part.replace(/%/g, "").replace(/,/g, "").trim());
      if (!Number.isFinite(pct) || pct < 0) continue;
      running = running * (1 - Math.min(pct, 100) / 100);
    }
    return roundCn2(Math.min(safeGross, Math.max(0, safeGross - running)));
  }

  const amount = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return roundCn2(Math.min(Math.max(0, amount), Math.max(0, safeGross)));
}

export function inferCleanDiscountPercentText(
  gross: number,
  discountAmount: number,
): string | null {
  if (gross <= 0 || discountAmount <= 0) return null;
  const rawPct = (discountAmount / gross) * 100;
  const candidates = [
    Math.round(rawPct),
    Math.round(rawPct * 4) / 4,
    Math.round(rawPct * 10) / 10,
  ];
  for (const cand of candidates) {
    if (
      cand > 0 &&
      cand <= 100 &&
      Math.abs(rawPct - cand) <= 0.015 &&
      Math.abs(roundCn2(gross * (cand / 100)) - roundCn2(discountAmount)) <= 0.02
    ) {
      return Number.isInteger(cand) ? `${cand}%` : `${cand}%`;
    }
  }
  return null;
}

export function inferHeaderBillDiscountText(params: {
  itemsLineTotalSum: number;
  anyLineHasDiscount: boolean;
  headerDiscountAmount: number;
  headerDiscountText: string | null;
  headerNetBeforeVat: number;
  headerGrandTotal: number;
  headerVatType: PurchaseCnVatMode;
}): string | null {
  if (
    params.anyLineHasDiscount ||
    !(params.headerDiscountAmount > 0.009) ||
    !(params.itemsLineTotalSum > 0)
  ) {
    return null;
  }

  const target =
    params.headerVatType === "INCLUSIVE"
      ? params.headerGrandTotal
      : params.headerNetBeforeVat;
  const matchesUnappliedHeaderDiscount =
    Math.abs(params.itemsLineTotalSum - params.headerDiscountAmount - target) <=
      0.25 && Math.abs(params.itemsLineTotalSum - target) > 0.25;
  if (!matchesUnappliedHeaderDiscount) return null;

  const headerText = params.headerDiscountText?.trim() ?? "";
  if (headerText.includes("%")) return headerText;
  return inferCleanDiscountPercentText(
    params.itemsLineTotalSum,
    params.headerDiscountAmount,
  );
}

export function recoverSourceLinePricing(params: {
  qty: number;
  unitPrice: number;
  discountText: string | null;
  discountAmount: number;
  lineTotal: number;
  inferredHeaderDiscountText: string | null;
  mappingLastInvoiceUnitPrice?: number | null;
  mappingAgreedDiscountText?: string | null;
}): { unitPrice: number; discountText: string; netUnitPrice: number } {
  const qty = Number.isFinite(params.qty) ? params.qty : 0;
  const sourceUnitPrice = roundCn2(params.unitPrice);
  const gross = roundCn2(qty * sourceUnitPrice);
  const discountTextRaw = params.discountText?.trim() ?? "";
  const discountAmount = Number.isFinite(params.discountAmount)
    ? params.discountAmount
    : 0;

  let resolvedUnitPrice = sourceUnitPrice;
  let resolvedDiscountText = "";

  if (discountTextRaw) {
    if (discountTextRaw.includes("%")) {
      resolvedUnitPrice = sourceUnitPrice;
      resolvedDiscountText = discountTextRaw;
    } else {
      const inferred = inferCleanDiscountPercentText(
        gross,
        discountAmount || parseCreditNoteDiscount(gross, discountTextRaw),
      );
      if (inferred) {
        resolvedUnitPrice = sourceUnitPrice;
        resolvedDiscountText = inferred;
      } else {
        const parsedAmount =
          discountAmount > 0
            ? discountAmount
            : parseCreditNoteDiscount(gross, discountTextRaw);
        if (qty > 0 && parsedAmount > 0) {
          resolvedDiscountText = roundCn2(parsedAmount).toFixed(2);
        } else {
          resolvedDiscountText = discountTextRaw;
        }
        resolvedUnitPrice = sourceUnitPrice;
      }
    }
  } else if (discountAmount > 0.009) {
    const inferred = inferCleanDiscountPercentText(gross, discountAmount);
    resolvedUnitPrice = sourceUnitPrice;
    resolvedDiscountText = inferred ?? roundCn2(discountAmount).toFixed(2);
  } else if (params.inferredHeaderDiscountText?.trim()) {
    resolvedUnitPrice = sourceUnitPrice;
    resolvedDiscountText = params.inferredHeaderDiscountText.trim();
  } else {
    const mappingPrice = Number(params.mappingLastInvoiceUnitPrice ?? 0);
    const mappingDiscount = params.mappingAgreedDiscountText?.trim() ?? "";
    if (mappingPrice > 0 && mappingDiscount.includes("%")) {
      const netMapped = roundCn2(
        mappingPrice - parseCreditNoteDiscount(mappingPrice, mappingDiscount),
      );
      if (Math.abs(netMapped - sourceUnitPrice) <= 0.03) {
        resolvedUnitPrice = roundCn2(mappingPrice);
        resolvedDiscountText = mappingDiscount;
      } else {
        resolvedUnitPrice = sourceUnitPrice;
        resolvedDiscountText = "";
      }
    } else {
      resolvedUnitPrice = sourceUnitPrice;
      resolvedDiscountText = "";
    }
  }

  const resolvedGross = roundCn2(qty * resolvedUnitPrice);
  const netUnitPrice =
    qty > 0
      ? roundCn4(
          (resolvedGross -
            parseCreditNoteDiscount(resolvedGross, resolvedDiscountText)) /
            qty,
        )
      : resolvedUnitPrice;

  return {
    unitPrice: resolvedUnitPrice,
    discountText: resolvedDiscountText,
    netUnitPrice,
  };
}

export function computePurchaseCreditNoteSnapshot(params: {
  lines: PurchaseCnCalcLineInput[];
  vatType: PurchaseCnVatMode;
  manualVatOverride?: number | null;
  sourcePreVatBase?: number | null;
}): PurchaseCnFinancialSnapshot {
  const vatType = params.vatType;
  const rate = vatType === "NONE" ? 0 : 7;

  const lines: PurchaseCnCalcLineResult[] = (params.lines ?? []).map((line) => {
    const qty = roundCn2(Math.max(0, Number(line.qty) || 0));
    const unitPrice = roundCn2(Math.max(0, Number(line.unitPrice) || 0));
    const gross = roundCn2(qty * unitPrice);
    const discount = parseCreditNoteDiscount(gross, line.discountText || "");
    const net = roundCn2(Math.max(0, gross - discount));

    let autoLineVat = 0;
    let base = net;
    let autoLineGrand = net;
    if (vatType === "EXCLUSIVE" && rate > 0) {
      autoLineVat = roundCn2(net * 0.07);
      base = net;
      autoLineGrand = roundCn2(net + autoLineVat);
    } else if (vatType === "INCLUSIVE" && rate > 0) {
      autoLineVat = roundCn2(net * (7 / 107));
      base = roundCn2(net - autoLineVat);
      autoLineGrand = net;
    }

    const unitCostExVat = qty > 0 ? roundCn4(base / qty) : 0;
    return {
      qty,
      unitPrice,
      gross,
      discount,
      net,
      base,
      autoLineVat,
      autoLineGrand,
      unitCostExVat,
    };
  });

  const grossTotal = roundCn2(lines.reduce((sum, line) => sum + line.gross, 0));
  const discountTotal = roundCn2(
    lines.reduce((sum, line) => sum + line.discount, 0),
  );
  const goodsNetTotal = roundCn2(lines.reduce((sum, line) => sum + line.net, 0));

  let netBeforeVat = goodsNetTotal;
  let autoVatAmount = 0;
  let vatAmount = 0;
  let vatManualDiff = 0;
  let grandTotal = goodsNetTotal;

  const override = params.manualVatOverride;
  const canApplyOverride = (autoVat: number): boolean =>
    override != null &&
    Number.isFinite(override) &&
    override >= 0 &&
    Math.abs(roundCn2(override) - autoVat) <= 0.05;

  if (vatType === "EXCLUSIVE") {
    netBeforeVat = goodsNetTotal;
    autoVatAmount = roundCn2(netBeforeVat * 0.07);
    vatAmount = canApplyOverride(autoVatAmount)
      ? roundCn2(override as number)
      : autoVatAmount;
    vatManualDiff = roundCn2(vatAmount - autoVatAmount);
    grandTotal = roundCn2(netBeforeVat + vatAmount);
  } else if (vatType === "INCLUSIVE") {
    grandTotal = goodsNetTotal;
    autoVatAmount = roundCn2(grandTotal * (7 / 107));
    vatAmount = canApplyOverride(autoVatAmount)
      ? roundCn2(override as number)
      : autoVatAmount;
    vatManualDiff = roundCn2(vatAmount - autoVatAmount);
    netBeforeVat = roundCn2(Math.max(0, grandTotal - vatAmount));
  } else {
    netBeforeVat = goodsNetTotal;
    autoVatAmount = 0;
    vatAmount = 0;
    vatManualDiff = 0;
    grandTotal = goodsNetTotal;
  }

  const sourcePreVatBase =
    params.sourcePreVatBase != null && Number.isFinite(params.sourcePreVatBase)
      ? roundCn2(params.sourcePreVatBase)
      : null;
  const correctedPreVatBase =
    sourcePreVatBase != null
      ? roundCn2(Math.max(0, sourcePreVatBase - netBeforeVat))
      : null;

  return {
    lines,
    grossTotal,
    discountTotal,
    goodsNetTotal,
    netBeforeVat,
    autoVatAmount,
    vatAmount,
    vatManualDiff,
    grandTotal,
    sourcePreVatBase,
    correctedPreVatBase,
  };
}

export function normalizePurchaseCnVatMode(
  value: string | null | undefined,
): PurchaseCnVatMode {
  const text = String(value ?? "").trim().toUpperCase();
  if (text === "INCLUSIVE" || text === "NONE" || text === "EXCLUSIVE") {
    return text;
  }
  return "EXCLUSIVE";
}
