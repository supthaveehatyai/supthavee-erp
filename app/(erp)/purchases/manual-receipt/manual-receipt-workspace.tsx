"use client";

/**
 * Manual Goods Receipt workspace — Client island.
 * Persistence via `saveManualGoodsReceipt` Server Action only (no client Supabase).
 */

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  PackagePlus,
  Trash2,
  Warehouse,
} from "lucide-react";
import { toast } from "sonner";
import type { VendorOption } from "@/lib/actions/mapping";
import { getManualReceiptVendorContext } from "@/lib/actions/manual-receipt-context";
import { checkDuplicateInvoice, saveManualGoodsReceipt } from "@/lib/actions/receipt";
import { markLineSlipDraftCompletedAction } from "@/lib/actions/holding-line-commands";
import { ActiveLineSlipDraftBar } from "@/components/procurement/line-slip-drafts-inbox";
import type { LinePaymentSlipDraftRow } from "@/types/holding";
import { loadVendorUsesTemporaryBill } from "@/lib/actions/vendor-tax-invoice";
import { uploadProcurementBills } from "@/lib/procurement/upload-bill-files";
import { BillAttachmentPicker } from "@/components/procurement/bill-attachment-picker";
import { TaxInvoiceStatusPicker } from "@/components/procurement/tax-invoice-status-picker";
import {
  isNonVatPurchaseContext,
  suggestReceiptTaxInvoiceStatus,
  type ReceiptTaxInvoiceChoice,
} from "@/lib/utils/tax-invoice-status";
import type { GoodsReceiptDocType } from "@/lib/constants/document";
import {
  calculateNetCostApportionment,
  type ApportionmentItem,
} from "@/lib/utils/accounting";
import { type VatCalculationType } from "@/lib/utils/document-summary";
import { numberToThaiBaht } from "@/lib/utils/thai-baht-text";
import {
  vatTypeToPurchaseTaxMode,
  purchaseTaxModeToVatType,
  analyzeLineItemsTaxConsensus,
  minorityTaxModes,
  normalizePurchaseTaxMode,
  purchaseTaxModeLabel,
  type PurchaseTaxMode,
} from "@/lib/utils/purchase-tax";
import {
  MixedTaxConflictBanner,
  TaxModeMismatchBanner,
} from "@/components/procurement/purchase-tax-guardrails";
import { VendorCalcModeBar } from "@/components/procurement/vendor-calc-mode-bar";
import {
  loadVendorPricingRoundingProfile,
  saveVendorProductPricingOverrideAction,
  saveVendorRoundingCalcMode,
  saveVendorUnitRoundingRuleAction,
} from "@/lib/actions/vendor-rounding";
import {
  calculateVendorLineTotals,
  quoteVendorBillTotalRoundingRules,
  quoteVendorCalcModes,
  quoteVendorUnitRoundingRules,
  resolveBillTotalRoundingAdjustment,
  roundMoney2,
  vendorCalcSpread,
  type VendorCalcMode,
  type VendorSkuPricingOverride,
} from "@/lib/utils/vendor-calc-mode";
import type {
  BillRoundingTaxTreatment,
  BillTotalRoundingRule,
  UnitPriceRoundingRule,
} from "@/lib/utils/pricing";
import { calculateLandedCost, resolveFreightExVat } from "@/lib/utils/landed-cost";
import {
  computeVendorPayable,
  type FreightTaxMode,
} from "@/lib/utils/dual-freight";
import type { CarrierOption } from "@/types/carrier";
import type { PrintCompanyProfile } from "@/types/print-document";
import type { PurchaseCloneDraft } from "@/types/purchase-document-control";
import type { ProcurementBillSet } from "@/types/procurement-bills";
import { DualFreightFields } from "@/components/procurement/DualFreightFields";
import { CarrierFreightSummaryDialog } from "@/components/procurement/CarrierFreightSummaryDialog";
import type { SalesProductSearchItem } from "@/types/document";
import type { VendorMappedReceiptProduct } from "@/types/manual-receipt";
import { ManualReceiptPreviewDialog } from "@/app/(erp)/purchases/manual-receipt/manual-receipt-preview-dialog";
import SmartSkuPicker, {
  type SmartSkuPickerHandle,
} from "@/components/sales/smart-sku-picker";
import VendorCombobox from "@/components/procurement/VendorCombobox";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { InventoryLandedCostCard } from "@/components/procurement/inventory-landed-cost-card";
import { MaterialPicker } from "@/components/procurement/material-picker";
import { PurchaseUomCell } from "@/components/procurement/PurchaseUomCell";
import { purchasePriceVarianceLabel } from "@/lib/materials/price-variance";
import { billUnitPriceForVatMode } from "@/lib/products/invoice-price";
import { recoverIncVatUnitPrice } from "@/lib/utils/purchase-tax";
import { buildReceiptQtySummary } from "@/lib/utils/receipt-qty-groups";
import {
  defaultPurchaseUom,
  netUnitCostPerBase,
  resolveConversionFactor,
  stockBaseQty,
  type PurchaseUomOption,
} from "@/lib/utils/purchase-uom";

export type ManualReceiptLine = {
  key: string;
  product_id: string;
  materialId?: string | null;
  referencePurchasePrice?: number | null;
  sku: string;
  name: string;
  qty: number;
  unit_cost: number;
  /** ต้นทุนก่อน VAT จาก products.cost_price — ไม่ใช่ราคาหน้าบิล */
  baseNetCostExVat?: number | null;
  /** ราคาซื้อต่อหน่วยตามบิลเมื่อรวม VAT */
  baseIncVatPrice?: number | null;
  /** true เมื่อผู้ใช้แก้ราคาในแถวนี้เอง */
  priceTouched?: boolean;
  purchaseUomCode: string;
  conversionFactor: number;
  isFoc: boolean;
  vendorSku: string;
  taxType?: string | null;
  baseUom?: string | null;
  sizeLabel?: string | null;
  isRawMaterial?: boolean | null;
  primaryVendorId?: string | null;
  vendorDefaultTaxType?: string | null;
  factoryNetCostExVat?: number | null;
};

export type ManualReceiptWorkspaceProps = {
  vendors: VendorOption[];
  vendorsError: string | null;
  purchaseUoms: PurchaseUomOption[];
  initialCarriers: CarrierOption[];
  company: PrintCompanyProfile;
  cloneDraft?: PurchaseCloneDraft | null;
  cloneError?: string | null;
  slipDraftId?: string | null;
  slipBar?: LinePaymentSlipDraftRow | null;
};

const DOC_TYPE_OPTIONS: { value: GoodsReceiptDocType; label: string }[] = [
  {
    value: "AP_TAX",
    label: "ใบส่งของ/ใบกำกับภาษี (ตั้งหนี้) — AP_TAX",
  },
  {
    value: "AP_INV",
    label: "ใบส่งของ/บิลธรรมดา (ตั้งหนี้ Non-VAT) — AP_INV",
  },
  {
    value: "AP_CASH",
    label: "บิลเงินสด/ใบกำกับภาษี (จ่ายทันที) — AP_CASH",
  },
];


const selectClassName = cn(
  "flex h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 shadow-sm outline-none transition",
  "focus:border-blue-400 focus:ring-2 focus:ring-blue-100",
  "disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400",
);

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function catalogBillPrices(product: {
  cost_price?: number | null;
  base_net_cost_ex_vat?: number | null;
  base_inc_vat_price?: number | null;
}) {
  const net = Number(product.base_net_cost_ex_vat ?? product.cost_price) || 0;
  const inc =
    Number(product.base_inc_vat_price) > 0
      ? Number(product.base_inc_vat_price)
      : recoverIncVatUnitPrice(net);
  return { net, inc };
}

function repriceUntouchedLine(
  line: ManualReceiptLine,
  vatType: VatCalculationType,
): ManualReceiptLine {
  if (line.priceTouched || line.materialId || line.baseNetCostExVat == null) return line;
  const net = Number(line.baseNetCostExVat) || 0;
  const inc =
    Number(line.baseIncVatPrice) > 0
      ? Number(line.baseIncVatPrice)
      : recoverIncVatUnitPrice(net);
  return {
    ...line,
    unit_cost: roundMoney(billUnitPriceForVatMode(vatType, net, inc, line.taxType)),
  };
}

export default function ManualReceiptWorkspace({
  vendors,
  vendorsError,
  purchaseUoms,
  initialCarriers,
  company,
  cloneDraft = null,
  cloneError = null,
  slipDraftId = null,
  slipBar = null,
}: ManualReceiptWorkspaceProps) {
  const router = useRouter();
  const skuPickerRef = useRef<SmartSkuPickerHandle>(null);
  const lastRowRef = useRef<HTMLTableRowElement>(null);
  const qtyInputRef = useRef<HTMLInputElement>(null);
  const [focusLineKey, setFocusLineKey] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [, startDefaults] = useTransition();
  const [billFiles, setBillFiles] = useState<File[]>([]);
  const [cloneBillUrls, setCloneBillUrls] = useState<string[]>(
    cloneDraft?.billUrls ?? [],
  );
  const [vendorProducts, setVendorProducts] = useState<VendorMappedReceiptProduct[]>([]);
  const [defaultHint, setDefaultHint] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);

  const [vendorId, setVendorId] = useState(cloneDraft?.vendorId ?? "");
  const [docDate, setDocDate] = useState(
    cloneDraft?.docDate?.slice(0, 10) || todayIsoDate(),
  );
  const [documentRef, setDocumentRef] = useState(cloneDraft?.documentRef ?? "");
  const [invoiceGuard, setInvoiceGuard] = useState<{
    isDuplicate: boolean;
    isChecking: boolean;
    voidedDocNo: string | null;
  }>({ isDuplicate: false, isChecking: false, voidedDocNo: null });
  const [docType, setDocType] = useState<GoodsReceiptDocType>(
    cloneDraft?.docType ?? "AP_TAX",
  );
  const [taxInvoiceStatus, setTaxInvoiceStatus] = useState<ReceiptTaxInvoiceChoice>(
    suggestReceiptTaxInvoiceStatus({ referenceNo: cloneDraft?.documentRef }),
  );
  const [taxStatusLocked, setTaxStatusLocked] = useState(false);
  const [vendorUsesTemporaryBill, setVendorUsesTemporaryBill] = useState(false);
  const [vendorDefaultTaxStatus, setVendorDefaultTaxStatus] = useState<string | null>(null);
  const [vendorTaxTier, setVendorTaxTier] = useState<string | null>(null);
  const [vatType, setVatType] = useState<VatCalculationType>(
    cloneDraft?.vatType ?? "NONE",
  );
  const [taxModeLocked, setTaxModeLocked] = useState(false);
  const [mixedTaxConfirmed, setMixedTaxConfirmed] = useState(false);
  const [isSpotPurchase, setIsSpotPurchase] = useState(false);
  const [spotPurchaseTouched, setSpotPurchaseTouched] = useState(false);
  const [discountText, setDiscountText] = useState(cloneDraft?.discountText ?? "");
  const [calcMode, setCalcMode] = useState<VendorCalcMode>("LINE_2DEC");
  const [unitRoundingRule, setUnitRoundingRule] = useState<UnitPriceRoundingRule>("EXACT_2DEC");
  const [billRoundingRule, setBillRoundingRule] = useState<BillTotalRoundingRule>("EXACT_2DEC");
  const [billRoundingTaxTreatment, setBillRoundingTaxTreatment] =
    useState<BillRoundingTaxTreatment>("ADJUST_TAX_BASE");
  const [skuOverrides, setSkuOverrides] = useState<Record<string, VendorSkuPricingOverride>>({});
  const [pennyDelta, setPennyDelta] = useState(0);
  const [roundingGap, setRoundingGap] = useState(0);
  const [freightCostInput, setFreightCostInput] = useState(
    cloneDraft && cloneDraft.freightCost > 0 ? String(cloneDraft.freightCost) : "",
  );
  const [freightTaxMode, setFreightTaxMode] = useState<FreightTaxMode>(
    cloneDraft?.freightTaxMode === "SEPARATE_NON_VAT"
      ? "SEPARATE_NON_VAT"
      : "INCLUDED_IN_TAX",
  );
  const [destFreightInput, setDestFreightInput] = useState(
    cloneDraft && cloneDraft.destFreightCost > 0
      ? String(cloneDraft.destFreightCost)
      : "",
  );
  const [carrierId, setCarrierId] = useState("");
  const [carrierTrackingNo, setCarrierTrackingNo] = useState("");
  const [carriers, setCarriers] = useState(initialCarriers);
  const [freightSummaryOpen, setFreightSummaryOpen] = useState(false);
  const [lines, setLines] = useState<ManualReceiptLine[]>(
    cloneDraft?.lines ?? [],
  );

  useEffect(() => {
    if (cloneError) toast.error(cloneError);
  }, [cloneError]);

  useEffect(() => {
    if (!focusLineKey) return;
    const frame = window.requestAnimationFrame(() => {
      lastRowRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      qtyInputRef.current?.focus();
      qtyInputRef.current?.select();
      setFocusLineKey(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusLineKey, lines]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.altKey !== true || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.code !== "KeyA") return;
      if (isPending || previewOpen || freightSummaryOpen) return;
      event.preventDefault();
      skuPickerRef.current?.openAndFocus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [freightSummaryOpen, isPending, previewOpen]);

  useEffect(() => {
    const vendor = cloneDraft?.vendorId;
    if (!vendor) return;
    startDefaults(async () => {
      const result = await getManualReceiptVendorContext(vendor);
      if (result.data) setVendorProducts(result.data.products);
      const profile = await loadVendorPricingRoundingProfile(vendor);
      if (!profile.error) {
        setCalcMode(profile.data.calcMode);
        setUnitRoundingRule(profile.data.unitRoundingRule);
        setBillRoundingRule(profile.data.billRoundingRule);
        setBillRoundingTaxTreatment(profile.data.billRoundingTaxTreatment);
        setSkuOverrides(profile.data.skuOverrides);
      }
    });
  }, [cloneDraft?.vendorId]);

  const costPreviewByKey = useMemo(() => {
    const items: ApportionmentItem[] = lines.map((line) => ({
      id: line.key,
      unitPrice: Number(line.unit_cost) || 0,
      qty: Number(line.qty) || 0,
      isFoc: line.isFoc,
    }));
    return new Map(
      calculateNetCostApportionment(items, discountText || null, {
        vatType,
        vatRate: vatType === "NONE" ? 0 : 7,
      }).map((row) => [row.id, row]),
    );
  }, [lines, discountText, vatType]);

  const calcLines = useMemo(
    () =>
      lines.map((line) => {
        const memory = skuOverrides[line.product_id];
        return {
          id: line.key,
          unitPrice: Number(line.unit_cost) || 0,
          qty: Number(line.qty) || 0,
          isFoc: line.isFoc,
          skuPricingMemoryMode: memory?.pricingMemoryMode ?? null,
          skuAgreedNetUnitPrice: memory?.agreedNetUnitPrice ?? null,
          skuUnitRoundingOverride: memory?.unitRoundingOverride ?? null,
        };
      }),
    [lines, skuOverrides],
  );
  const quoteVat = vatType === "INCLUSIVE" || vatType === "EXCLUSIVE" ? vatType : "NONE";
  const calcQuotes = useMemo(
    () => quoteVendorCalcModes(calcLines, discountText, quoteVat, unitRoundingRule),
    [calcLines, discountText, quoteVat, unitRoundingRule],
  );
  const unitRuleQuotes = useMemo(
    () => quoteVendorUnitRoundingRules(calcLines, discountText, quoteVat, calcMode),
    [calcLines, discountText, quoteVat, calcMode],
  );
  const unitRuleSpread =
    unitRuleQuotes.length === 0
      ? 0
      : roundMoney2(
          Math.max(...unitRuleQuotes.map((quote) => quote.grandTotal)) -
            Math.min(...unitRuleQuotes.map((quote) => quote.grandTotal)),
        );
  const unroundedInvoiceByKey = useMemo(() => {
    const totalsById = calculateVendorLineTotals(
      calcLines,
      discountText,
      calcMode,
      unitRoundingRule,
    );
    return new Map(totalsById.map((row) => [row.id, { finalLineTotal: row.lineTotal }]));
  }, [calcLines, discountText, calcMode, unitRoundingRule]);

  const freightCostNormalized = useMemo(
    () => roundMoney(Math.max(0, Number(freightCostInput) || 0)),
    [freightCostInput],
  );

  const unroundedGoodsNet = useMemo(
    () =>
      roundMoney2(
        lines.reduce(
          (sum, line) => sum + Number(unroundedInvoiceByKey.get(line.key)?.finalLineTotal ?? 0),
          0,
        ),
      ),
    [lines, unroundedInvoiceByKey],
  );
  const unroundedPayable = useMemo(
    () =>
      computeVendorPayable({
        goodsNet: unroundedGoodsNet,
        originFreight: freightCostNormalized,
        freightTaxMode,
        vatType,
      }),
    [unroundedGoodsNet, freightCostNormalized, freightTaxMode, vatType],
  );
  const billRuleQuotes = useMemo(
    () => quoteVendorBillTotalRoundingRules(unroundedPayable.grandTotal),
    [unroundedPayable.grandTotal],
  );
  const autoRounding = useMemo(
    () =>
      resolveBillTotalRoundingAdjustment({
        unroundedGoodsNet,
        originFreight: freightCostNormalized,
        freightTaxMode,
        vatType: quoteVat,
        billRoundingRule,
        taxTreatment: billRoundingTaxTreatment,
      }),
    [
      unroundedGoodsNet,
      freightCostNormalized,
      freightTaxMode,
      quoteVat,
      billRoundingRule,
      billRoundingTaxTreatment,
    ],
  );
  const effectiveLineDelta =
    billRoundingRule !== "EXACT_2DEC" ? autoRounding.lineDelta : pennyDelta;
  const effectivePayableOnlyDelta =
    billRoundingRule !== "EXACT_2DEC" ? autoRounding.payableOnlyDelta : 0;
  const effectiveRoundingGap =
    billRoundingRule !== "EXACT_2DEC" ? autoRounding.totalRoundingGap : roundingGap;
  const showCalcModes =
    vendorCalcSpread(calcQuotes) >= 0.01 ||
    unitRuleSpread >= 0.01 ||
    discountText.includes("%") ||
    unitRoundingRule !== "EXACT_2DEC" ||
    billRoundingRule !== "EXACT_2DEC" ||
    Math.abs(unroundedPayable.grandTotal - Math.round(unroundedPayable.grandTotal)) >= 0.005;

  const invoicePreviewByKey = useMemo(() => {
    const totalsById = calculateVendorLineTotals(
      calcLines,
      discountText,
      calcMode,
      unitRoundingRule,
    );
    if (effectiveLineDelta) {
      const last = [...lines].reverse().find((line) => !line.isFoc);
      const row = totalsById.find((item) => item.id === last?.key);
      if (row) row.lineTotal = roundMoney2(row.lineTotal + effectiveLineDelta);
    }
    return new Map(totalsById.map((row) => [row.id, { finalLineTotal: row.lineTotal }]));
  }, [lines, calcLines, discountText, calcMode, effectiveLineDelta, unitRoundingRule]);

  const totals = useMemo(() => {
    let qty = 0;
    let gross = 0;
    let netCost = 0;
    for (const line of lines) {
      qty += stockBaseQty(line.qty, line.conversionFactor);
      if (!line.isFoc) {
        gross += (Number(line.qty) || 0) * (Number(line.unit_cost) || 0);
      }
      netCost += Number(costPreviewByKey.get(line.key)?.finalLineTotal ?? 0);
    }
    return {
      qty,
      gross: roundMoney(gross),
      netCost: roundMoney(netCost),
    };
  }, [lines, costPreviewByKey]);

  const freightByKey = useMemo(() => {
    return new Map(
      calculateLandedCost(
        freightCostNormalized,
        lines.map((line) => ({
          id: line.key,
          qty: Number(line.qty) || 0,
          lineNetAmount: Number(costPreviewByKey.get(line.key)?.finalLineTotal ?? 0),
          unitNetCost: Number(costPreviewByKey.get(line.key)?.finalUnitCost ?? 0),
          isFoc: line.isFoc,
        })),
        {
          vatType,
          vatRate: vatType === "NONE" ? 0 : 7,
          freightTaxMode,
          destFreightCost: roundMoney(Math.max(0, Number(destFreightInput) || 0)),
        },
      ).map((row) => [row.id, row.proratedFreight]),
    );
  }, [lines, costPreviewByKey, freightCostNormalized, destFreightInput, freightTaxMode, vatType]);

  const documentSummary = useMemo(() => {
    const goodsNet = lines.reduce(
      (sum, line) => sum + (invoicePreviewByKey.get(line.key)?.finalLineTotal ?? 0),
      0,
    );
    const payable = computeVendorPayable({
      goodsNet,
      originFreight: freightCostNormalized,
      freightTaxMode,
      vatType,
    });
    return {
      ...payable,
      grandTotal: roundMoney2(payable.grandTotal + effectivePayableOnlyDelta),
      discount_amount: 0,
      total_amount: roundMoney(
        goodsNet + (freightTaxMode === "SEPARATE_NON_VAT" ? 0 : freightCostNormalized),
      ),
    };
  }, [
    lines,
    invoicePreviewByKey,
    freightCostNormalized,
    freightTaxMode,
    vatType,
    effectivePayableOnlyDelta,
  ]);

  const destFreightNormalized = useMemo(
    () => roundMoney(Math.max(0, Number(destFreightInput) || 0)),
    [destFreightInput],
  );
  const billDiscount = useMemo(() => {
    const afterDiscount = lines.reduce(
      (sum, line) => sum + Number(invoicePreviewByKey.get(line.key)?.finalLineTotal ?? 0),
      0,
    );
    return roundMoney(Math.max(0, totals.gross - afterDiscount));
  }, [lines, invoicePreviewByKey, totals.gross]);
  const goodsAfterDiscount = roundMoney(Math.max(0, totals.gross - billDiscount));
  const goodsExVatTotal =
    vatType === "INCLUSIVE" ? roundMoney(goodsAfterDiscount / 1.07) : goodsAfterDiscount;
  const originFreightInventory =
    freightTaxMode === "SEPARATE_NON_VAT"
      ? freightCostNormalized
      : roundMoney(resolveFreightExVat(freightCostNormalized, vatType, vatType === "NONE" ? 0 : 7));
  const landedCostPool = roundMoney(
    goodsExVatTotal + originFreightInventory + destFreightNormalized,
  );
  const qtySummary = useMemo(
    () =>
      buildReceiptQtySummary(
        lines.map((line) => {
          const grossLine = line.isFoc
            ? 0
            : Number(invoicePreviewByKey.get(line.key)?.finalLineTotal ?? 0);
          const uom = purchaseUoms.find((item) => item.uom_code === line.purchaseUomCode);
          return {
            qty: line.qty,
            conversionFactor: line.conversionFactor,
            purchaseUomCode: line.purchaseUomCode,
            purchaseUomName: uom?.uom_name ?? null,
            baseUom: line.baseUom ?? uom?.uom_name ?? null,
            size: line.sizeLabel ?? null,
            isRawMaterial: line.isRawMaterial,
            exVatAmount: vatType === "INCLUSIVE" ? grossLine / 1.07 : grossLine,
            freightShare: freightByKey.get(line.key) ?? 0,
          };
        }),
        formatMoney,
        goodsExVatTotal,
      ),
    [lines, invoicePreviewByKey, purchaseUoms, vatType, freightByKey, goodsExVatTotal],
  );
  const selectedVendor = vendors.find((vendor) => vendor.id === vendorId);
  const destCarrierName =
    carriers.find((carrier) => carrier.carrier_id === carrierId)?.carrier_name ??
    "ยังไม่เลือกบริษัทขนส่ง";
  const originFreightApLabel =
    freightTaxMode === "SEPARATE_NON_VAT"
      ? "ค่าขนส่งต้นทาง (ชำระแยก Non-VAT)"
      : "ค่าขนส่งต้นทาง (ผู้ขายเรียกเก็บในบิล)";

  function handleVendorChange(nextId: string) {
    setVendorId(nextId);
    setVendorProducts([]);
    setDefaultHint("");
    setTaxModeLocked(false);
    setTaxStatusLocked(false);
    setVendorUsesTemporaryBill(false);
    setVendorDefaultTaxStatus(null);
    setVendorTaxTier(null);
    setIsSpotPurchase(false);
    setSpotPurchaseTouched(false);
    if (nextId) {
      void loadVendorUsesTemporaryBill(nextId).then((result) => {
        setVendorUsesTemporaryBill(result.usesTemporaryBill);
        setVendorDefaultTaxStatus(result.defaultTaxInvoiceStatus);
        setVendorTaxTier(result.vendorTaxTier);
      });
    }
    if (!nextId) return;
    startDefaults(async () => {
      const result = await getManualReceiptVendorContext(nextId);
      if (result.error || !result.data) {
        if (result.error) toast.error(result.error);
        return;
      }
      setVendorProducts(result.data.products);
      if (result.data.docType) setDocType(result.data.docType);
      if (result.data.vatType) setVatType(result.data.vatType);
      if (result.data.freightTaxMode) setFreightTaxMode(result.data.freightTaxMode);
      setDefaultHint(result.data.source);
      const remembered = await loadVendorPricingRoundingProfile(nextId);
      if (!remembered.error) {
        setCalcMode(remembered.data.calcMode);
        setUnitRoundingRule(remembered.data.unitRoundingRule);
        setBillRoundingRule(remembered.data.billRoundingRule);
        setBillRoundingTaxTreatment(remembered.data.billRoundingTaxTreatment);
        setSkuOverrides(remembered.data.skuOverrides);
      }
    });
  }

  function handleSelectProduct(product: SalesProductSearchItem) {
    if (product.is_service) {
      toast.error(
        "ไม่สามารถรับงานบริการ (Service) เข้าคลัง — เลือกวัตถุดิบหรือสินค้าสำเร็จรูป",
      );
      return;
    }

    let nextFocusKey = "";
    setLines((current) => {
      const existing = current.find((row) => row.product_id === product.id);
      if (existing) {
        nextFocusKey = existing.key;
        return current.map((row) =>
          row.product_id === product.id
            ? { ...row, qty: row.qty + 1 }
            : row,
        );
      }
      const mapped = product as VendorMappedReceiptProduct;
      const mappedUom = mapped.purchase_uom_code
        ? purchaseUoms.find((item) => item.uom_code === mapped.purchase_uom_code)
        : undefined;
      const purchaseUom = mappedUom
        ? {
            uomCode: mappedUom.uom_code,
            conversionFactor: resolveConversionFactor(
              mapped.conversion_factor ?? mappedUom.default_multiplier,
            ),
          }
        : defaultPurchaseUom(purchaseUoms, product.base_uom);
      nextFocusKey = `${product.id}-${Date.now()}`;
      return [
        ...current,
        {
          key: nextFocusKey,
          product_id: product.id,
          sku: product.sku,
          name: product.display_name,
          qty: 1,
          ...(() => {
            const prices = catalogBillPrices(product);
            const skuMem = skuOverrides[product.id];
            const lockedNet =
              skuMem?.pricingMemoryMode === "FIXED_NET_PRICE" && skuMem.agreedNetUnitPrice != null
                ? skuMem.agreedNetUnitPrice
                : null;
            return {
              unit_cost:
                lockedNet != null
                  ? roundMoney(lockedNet)
                  : roundMoney(
                      billUnitPriceForVatMode(vatType, prices.net, prices.inc, product.tax_type),
                    ),
              baseNetCostExVat: prices.net,
              baseIncVatPrice: prices.inc,
              priceTouched: lockedNet != null,
            };
          })(),
          purchaseUomCode: purchaseUom.uomCode,
          conversionFactor: purchaseUom.conversionFactor,
          isFoc: false,
          vendorSku: mapped.vendor_sku ?? "",
          taxType: product.tax_type ?? null,
          baseUom: product.base_uom,
          sizeLabel: product.size_label,
          isRawMaterial: product.is_raw_material ?? null,
          primaryVendorId: product.primary_vendor_id ?? mapped.primary_vendor_id ?? null,
          vendorDefaultTaxType:
            product.vendor_default_tax_type ?? mapped.vendor_default_tax_type ?? null,
          factoryNetCostExVat:
            product.factory_net_cost_ex_vat ?? mapped.factory_net_cost_ex_vat ?? null,
        },
      ];
    });
    if (nextFocusKey) setFocusLineKey(nextFocusKey);
    toast.success(`เพิ่ม ${product.sku} ลงรายการแล้ว`);
  }

  function handleSelectMaterial(material: {
    id: string;
    materialCode: string;
    materialName: string;
    purchaseUom: string;
    uomConversionFactor: number;
    referencePurchasePrice: number;
    usageUom: string;
  }) {
    const nextKey = `mat-${material.id}-${Date.now()}`;
    setLines((current) => [
      ...current,
      {
        key: nextKey,
        product_id: "",
        materialId: material.id,
        referencePurchasePrice: material.referencePurchasePrice,
        sku: material.materialCode,
        name: material.materialName,
        qty: 1,
        unit_cost: roundMoney(material.referencePurchasePrice),
        purchaseUomCode: material.purchaseUom,
        conversionFactor: material.uomConversionFactor > 0 ? material.uomConversionFactor : 1,
        isFoc: false,
        vendorSku: "",
        taxType: "NON_VAT",
        baseUom: material.usageUom,
        sizeLabel: null,
        isRawMaterial: true,
      },
    ]);
    setFocusLineKey(nextKey);
    toast.success(`เพิ่มวัตถุดิบ ${material.materialCode} ลงรายการแล้ว`);
  }

  function updateLine(
    key: string,
    patch: Partial<
      Pick<
        ManualReceiptLine,
        "qty" | "unit_cost" | "purchaseUomCode" | "conversionFactor" | "isFoc"
      >
    >,
  ) {
    setLines((current) =>
      current.map((row) =>
        row.key === key
          ? {
              ...row,
              ...patch,
              priceTouched: patch.unit_cost != null ? true : row.priceTouched,
            }
          : row,
      ),
    );
  }

  function removeLine(key: string) {
    setLines((current) => current.filter((row) => row.key !== key));
  }

  function validateForm(): boolean {
    if (!vendorId) {
      toast.error("กรุณาเลือกผู้จำหน่าย (Vendor)");
      return false;
    }
    if (!documentRef.trim()) {
      toast.error("กรุณากรอกเลขที่เอกสารอ้างอิง (Vendor Ref No.)");
      return false;
    }
    if (lines.length === 0) {
      toast.error("กรุณาเพิ่มสินค้าอย่างน้อย 1 รายการ");
      return false;
    }
    if (destFreightNormalized > 0 && !carrierId) {
      toast.error("ค่าขนส่งปลายทางต้องเลือกบริษัทขนส่ง");
      return false;
    }
    for (const [index, line] of lines.entries()) {
      if (!Number.isFinite(line.qty) || line.qty <= 0) {
        toast.error(`รายการที่ ${index + 1}: จำนวนต้องมากกว่า 0`);
        return false;
      }
      if (!line.isFoc && (!Number.isFinite(line.unit_cost) || line.unit_cost < 0)) {
        toast.error(`รายการที่ ${index + 1}: ต้นทุนต่อหน่วยไม่ถูกต้อง`);
        return false;
      }
    }
    return true;
  }

  function existingCloneBills(): ProcurementBillSet | null {
    if (cloneBillUrls.length === 0) return null;
    const attachments = cloneBillUrls.map((url, index) => ({
      name: `บิลเดิม-${index + 1}`,
      path: url,
      url,
      type: "image",
      size: 0,
      uploaded_at: new Date().toISOString(),
    }));
    return { attachment_urls: [...cloneBillUrls], attachments };
  }

  function postReceipt() {
    startTransition(async () => {
      let bills = existingCloneBills();
      if (billFiles.length > 0) {
        const uploaded = await uploadProcurementBills(billFiles, documentRef.trim());
        if (uploaded.error || !uploaded.data) {
          toast.error(uploaded.error ?? "อัปโหลดรูปบิลไม่สำเร็จ");
          return;
        }
        bills = bills
          ? {
              attachment_urls: [
                ...bills.attachment_urls,
                ...uploaded.data.attachment_urls,
              ],
              attachments: [...bills.attachments, ...uploaded.data.attachments],
            }
          : uploaded.data;
      }
      const result = await saveManualGoodsReceipt({
        vendorId,
        docDate,
        documentRef: documentRef.trim(),
        bills,
        docType,
        vatType,
        discountText: discountText.trim() || null,
        calcMode,
        unitRoundingRule,
        pennyDelta: effectiveLineDelta,
        payableRoundingDelta: effectivePayableOnlyDelta,
        roundingDifference: effectiveRoundingGap,
        freightCost: freightCostNormalized,
        freightTaxMode,
        destFreightCost: destFreightNormalized,
        carrierId: carrierId || null,
        carrierTrackingNo: carrierTrackingNo || null,
        status: "ISSUED",
        taxInvoiceStatus: nonVatPurchase ? "TAX_READY" : taxInvoiceStatus,
        isSpotPurchase,
        lines: lines.map((line, index) => ({
          product_id: line.product_id,
          material_id: line.materialId ?? null,
          qty: line.qty,
          unit_cost: line.unit_cost,
          description: line.name,
          sku: line.sku,
          purchaseUomCode: line.purchaseUomCode,
          conversionFactor: line.conversionFactor,
          isFoc: line.isFoc,
          sort_order: index + 1,
        })),
      });

      if (!result.data) {
        toast.error(result.error ?? "บันทึกรับสินค้าไม่สำเร็จ");
        return;
      }
      if (result.error) {
        toast.error(result.error);
      }

      if (slipDraftId) {
        const closed = await markLineSlipDraftCompletedAction({
          draftId: slipDraftId,
          documentId: result.data.document_id,
          docNo: result.data.doc_no,
        });
        if (closed.error) toast.error(closed.error);
      }
      toast.success(
        `รับสินค้าเข้าคลังสำเร็จ — ${result.data.doc_no}` +
          ` · ตัดเข้า ${result.data.ledger_count} รายการ · อัปเดต LPP (Net Cost) แล้ว`,
      );
      const remembered = await saveVendorRoundingCalcMode(vendorId, calcMode);
      if (remembered.error) toast.error(remembered.error);
      setPreviewOpen(false);
      router.push(
        `/purchases/${encodeURIComponent(result.data.doc_no)}?view=form&paper=A5-Portrait`,
      );
    });
  }

  const taxConsensus = useMemo(
    () =>
      analyzeLineItemsTaxConsensus(
        lines.map((line, index) => ({
          lineNo: index + 1,
          taxType: line.taxType,
          vendorTaxType: line.vendorDefaultTaxType,
          isSecondaryVendor: Boolean(
            vendorId && line.primaryVendorId && line.primaryVendorId !== vendorId,
          ),
          matched: true,
        })),
        { documentDocType: docType, isSpotPurchase },
      ),
    [lines, vendorId, docType, isSpotPurchase],
  );
  const minorityModes = useMemo(
    () => new Set(minorityTaxModes(taxConsensus.groups)),
    [taxConsensus.groups],
  );
  const conflictKey = taxConsensus.groups
    .map((group) => `${group.mode}:${group.lineNos.join(",")}`)
    .join("|");

  useEffect(() => {
    setMixedTaxConfirmed(false);
  }, [conflictKey]);

  const vendorTierLocked =
    vendorTaxTier === "INDIVIDUAL_ID_1_2" || vendorTaxTier === "INTERNAL_NO_ID_1_3";

  useEffect(() => {
    if (vendorTierLocked && docType !== "AP_INV") setDocType("AP_INV");
    if ((vendorTierLocked || docType === "AP_INV") && vatType !== "NONE") setVatType("NONE");
  }, [vendorTierLocked, docType, vatType]);

  useEffect(() => {
    setLines((current) => current.map((line) => repriceUntouchedLine(line, vatType)));
  }, [vatType]);

  const secondaryVendorLines = lines.filter(
    (line) =>
      !line.materialId &&
      Boolean(vendorId) &&
      Boolean(line.primaryVendorId) &&
      line.primaryVendorId !== vendorId,
  );

  useEffect(() => {
    if (spotPurchaseTouched) return;
    setIsSpotPurchase(secondaryVendorLines.length > 0);
  }, [secondaryVendorLines.length, spotPurchaseTouched]);

  useEffect(() => {
    if (vendorTierLocked || docType === "AP_INV" || taxModeLocked) return;
    if (
      defaultHint.includes("เอกสารซื้อล่าสุด") ||
      defaultHint.includes("ทะเบียนผู้จำหน่าย")
    ) {
      return;
    }
    if (!taxConsensus.hasUnanimousConsensus || !taxConsensus.consensusTaxType) return;
    const nextVat = purchaseTaxModeToVatType(taxConsensus.consensusTaxType);
    if (nextVat !== vatType) setVatType(nextVat);
  }, [taxConsensus, taxModeLocked, vatType, vendorTierLocked, docType, defaultHint]);

  function handleCalcModeChange(mode: VendorCalcMode) {
    setCalcMode(mode);
    setPennyDelta(0);
    setRoundingGap(0);
    if (!vendorId) return;
    void saveVendorRoundingCalcMode(vendorId, mode).then((result) => {
      if (result.error) toast.error(result.error);
    });
  }

  function handleUnitRoundingRuleChange(rule: UnitPriceRoundingRule) {
    setUnitRoundingRule(rule);
    setPennyDelta(0);
    setRoundingGap(0);
    if (!vendorId) return;
    void saveVendorUnitRoundingRuleAction({
      vendorId,
      calcMode,
      unitRoundingRule: rule,
      billRoundingRule,
      billRoundingTaxTreatment,
    }).then((result) => {
      if (result.error) toast.error(result.error);
    });
  }

  function handleBillRoundingRuleChange(rule: BillTotalRoundingRule) {
    setBillRoundingRule(rule);
    setPennyDelta(0);
    setRoundingGap(0);
    if (!vendorId) return;
    void saveVendorUnitRoundingRuleAction({
      vendorId,
      calcMode,
      unitRoundingRule,
      billRoundingRule: rule,
      billRoundingTaxTreatment,
    }).then((result) => {
      if (result.error) toast.error(result.error);
    });
  }

  function handleBillRoundingTaxTreatmentChange(treatment: BillRoundingTaxTreatment) {
    setBillRoundingTaxTreatment(treatment);
    if (!vendorId) return;
    void saveVendorUnitRoundingRuleAction({
      vendorId,
      calcMode,
      unitRoundingRule,
      billRoundingRule,
      billRoundingTaxTreatment: treatment,
    }).then((result) => {
      if (result.error) toast.error(result.error);
    });
  }

  async function handleRememberLinePrice(line: ManualReceiptLine, lock: boolean) {
    if (!vendorId || !line.product_id) return;
    const saved = await saveVendorProductPricingOverrideAction({
      vendorId,
      productId: line.product_id,
      pricingMemoryMode: lock ? "FIXED_NET_PRICE" : "FOLLOW_VENDOR",
      agreedNetUnitPrice: lock ? Number(line.unit_cost) || 0 : null,
      fallbackVendorSku: line.vendorSku || line.sku,
    });
    if (saved.error) {
      toast.error(saved.error);
      return;
    }
    setSkuOverrides((current) => {
      const next = { ...current };
      if (!lock) delete next[line.product_id];
      else {
        next[line.product_id] = {
          productId: line.product_id,
          pricingMemoryMode: "FIXED_NET_PRICE",
          agreedNetUnitPrice: Number(line.unit_cost) || 0,
          unitRoundingOverride: null,
          agreedDiscountText: null,
        };
      }
      return next;
    });
    toast.success(lock ? "จำราคาซื้อสุทธิของสินค้าตัวนี้แล้ว" : "กลับไปใช้เกณฑ์ผู้จำหน่ายแล้ว");
  }

  function balanceManualPenny(delta: number, gap: number) {
    const pennies = roundMoney2(delta);
    if (!pennies) return;
    if (Math.abs(pennies) > 1.0) {
      toast.warning("ปรับเศษได้ครั้งละไม่เกิน ±1.00 บาท");
      return;
    }
    setPennyDelta(pennies);
    setRoundingGap(roundMoney2(gap));
  }

  function applyProductTaxConsensus() {
    if (!taxConsensus.consensusTaxType) return;
    setVatType(purchaseTaxModeToVatType(taxConsensus.consensusTaxType));
    setTaxModeLocked(false);
  }

  function applyDocumentTaxMode(mode: PurchaseTaxMode) {
    setTaxModeLocked(true);
    if (mode === "NON_VAT") {
      setVatType("NONE");
      setDocType("AP_INV");
      return;
    }
    setVatType(purchaseTaxModeToVatType(mode));
    if (docType === "AP_INV") setDocType("AP_TAX");
  }

  useEffect(() => {
    const trimmedRef = documentRef.trim();
    const trimmedDate = docDate.trim();
    if (!vendorId || !trimmedRef || !trimmedDate) {
      setInvoiceGuard({ isDuplicate: false, isChecking: false, voidedDocNo: null });
      return;
    }

    let cancelled = false;
    setInvoiceGuard((current) => ({ ...current, isChecking: true }));
    const timer = setTimeout(() => {
      void checkDuplicateInvoice(vendorId, trimmedRef, trimmedDate).then((result) => {
        if (cancelled) return;
        if (result.error) {
          setInvoiceGuard({ isDuplicate: false, isChecking: false, voidedDocNo: null });
          return;
        }
        setInvoiceGuard({
          isDuplicate: result.isDuplicate,
          isChecking: false,
          voidedDocNo: result.voidedDocNo,
        });
      });
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [vendorId, documentRef, docDate]);

  const nonVatPurchase = isNonVatPurchaseContext({
    docType,
    vendorTaxTier,
  });

  useEffect(() => {
    if (nonVatPurchase) {
      setTaxInvoiceStatus("TAX_READY");
      return;
    }
    if (taxStatusLocked) return;
    setTaxInvoiceStatus(
      suggestReceiptTaxInvoiceStatus({
        referenceNo: documentRef,
        vendorName: selectedVendor?.company_name,
        vendorUsesTemporaryBill,
        defaultTaxInvoiceStatus: vendorDefaultTaxStatus,
      }),
    );
  }, [
    nonVatPurchase,
    documentRef,
    selectedVendor?.company_name,
    vendorUsesTemporaryBill,
    vendorDefaultTaxStatus,
    taxStatusLocked,
  ]);

  function handleReview() {
    if (!validateForm()) return;
    if (invoiceGuard.isDuplicate || invoiceGuard.isChecking) return;
    if (taxConsensus.hasMixedTaxConflict && !mixedTaxConfirmed) return;
    setPreviewOpen(true);
  }

  const canSave =
    Boolean(vendorId) &&
    Boolean(documentRef.trim()) &&
    lines.length > 0 &&
    !isPending &&
    !invoiceGuard.isDuplicate &&
    !invoiceGuard.isChecking &&
    (!taxConsensus.hasMixedTaxConflict || mixedTaxConfirmed);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 sm:p-6">
      {slipBar ? <ActiveLineSlipDraftBar draft={slipBar} /> : null}
      {cloneDraft && !slipDraftId ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          คัดลอกจากเอกสารที่ยกเลิก {cloneDraft.sourceDocNo} — ตรวจรายการแล้วออกใบใหม่
        </div>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="grid size-11 place-items-center rounded-xl bg-blue-50 text-blue-600">
            <Warehouse className="size-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              รับสินค้าเข้าคลัง (Manual)
            </h1>
            <p className="mt-0.5 text-sm text-slate-500">
              มาตรฐานเดียวกับ OCR — หัวเอกสารครบ + Apportionment Math (VAT / ส่วนลด)
              ก่อนอัปเดต LPP
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/purchases"
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
          >
            <ArrowLeft className="size-4" />
            รายการเอกสารซื้อ
          </Link>
          <Button type="button" variant="outline" onClick={() => setFreightSummaryOpen(true)}>
            สรุปค่าขนส่งปลายทาง (ขอใบเสร็จ)
          </Button>
          <Link
            href="/dashboard/procurement/goods-receipt"
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
          >
            รับด้วย OCR
          </Link>
        </div>
      </div>

      {vendorsError ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          โหลดรายการ Vendor ไม่สำเร็จ: {vendorsError}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="border-slate-200 shadow-sm lg:col-span-7">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">หัวเอกสาร</CardTitle>
            <CardDescription>
              ผู้จำหน่าย · วันที่ · เลขอ้างอิง · ประเภทเอกสาร
              {defaultHint ? ` · ${defaultHint}` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label>ผู้จำหน่าย (Vendor)</Label>
              <VendorCombobox
                options={vendors}
                value={vendorId}
                onChange={handleVendorChange}
                disabled={isPending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="manual-receipt-date">วันที่เอกสาร</Label>
              <Input
                id="manual-receipt-date"
                type="date"
                value={docDate}
                onChange={(e) => setDocDate(e.target.value)}
                disabled={isPending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="manual-receipt-ref">
                เลขที่เอกสารอ้างอิง (Vendor Ref No.) *
              </Label>
              <Input
                id="manual-receipt-ref"
                value={documentRef}
                onChange={(e) => setDocumentRef(e.target.value)}
                placeholder="เช่น INV-2401-001"
                disabled={isPending}
                autoComplete="off"
                required
              />
              {invoiceGuard.isDuplicate ? (
                <p className="text-xs font-semibold text-red-700">
                  ⚠️ บิลเลขที่และวันที่นี้ ถูกบันทึกเข้าระบบแล้ว
                </p>
              ) : invoiceGuard.voidedDocNo ? (
                <p className="text-xs font-medium text-sky-700">
                  ℹ️ พบบิลเลขที่นี้ที่ถูกยกเลิกไปแล้ว ({invoiceGuard.voidedDocNo}) ระบบพร้อมออกเอกสารใบใหม่ทดแทน
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="manual-receipt-doc-type">ประเภทเอกสาร</Label>
              <select
                id="manual-receipt-doc-type"
                value={docType}
                onChange={(e) => {
                  const next = e.target.value as GoodsReceiptDocType;
                  setDocType(next);
                  if (next === "AP_INV") {
                    setVatType("NONE");
                    setTaxModeLocked(true);
                    return;
                  }
                  if (vatType === "NONE") setVatType("EXCLUSIVE");
                }}
                disabled={isPending || vendorTierLocked}
                className={selectClassName}
              >
                {DOC_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              {nonVatPurchase ? (
                <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                  ✅ เอกสาร Non-VAT (ตั้งหนี้และรับเข้าคลังตาม TAS 2 ทันที ไม่ต้องรอใบกำกับภาษีซื้อ)
                </p>
              ) : (
                <TaxInvoiceStatusPicker
                  value={taxInvoiceStatus}
                  disabled={isPending}
                  onChange={(next) => {
                    setTaxStatusLocked(true);
                    setTaxInvoiceStatus(next);
                  }}
                />
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm lg:col-span-5">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">รูปบิล / เอกสารอ้างอิง</CardTitle>
          </CardHeader>
          <CardContent>
            {cloneBillUrls.length > 0 ? (
              <ul className="mb-3 space-y-1 text-sm">
                {cloneBillUrls.map((url) => (
                  <li key={url} className="flex items-center justify-between gap-2">
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="truncate text-blue-700 underline"
                    >
                      รูปบิลเดิม
                    </a>
                    <button
                      type="button"
                      className="text-xs text-slate-500 hover:text-red-600"
                      onClick={() =>
                        setCloneBillUrls((current) =>
                          current.filter((item) => item !== url),
                        )
                      }
                    >
                      เอาออก
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <BillAttachmentPicker
              compact
              files={billFiles}
              onChange={setBillFiles}
              disabled={isPending}
            />
          </CardContent>
        </Card>
      </div>

      <Card className="sticky top-[4.5rem] z-30 border-slate-200 bg-white/95 shadow-sm backdrop-blur">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">เพิ่มสินค้า (Smart SKU Picker)</CardTitle>
          <CardDescription>
            {vendorId
              ? "สินค้าของผู้จำหน่ายรายนี้อยู่กลุ่มแรก พร้อมรหัสผู้ขายและต้นทุนล่าสุด (LPP) — ค้นหาสินค้าทั้งคลังได้ตามปกติ"
              : "เลือกผู้จำหน่ายก่อนเพื่อดึงสินค้าที่ผูกไว้ แล้วค้นหาสินค้าในคลังได้ตามปกติ"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 items-end gap-4 lg:grid-cols-2">
            <div className="min-w-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-800">👕 ค้นหาสินค้าสำเร็จรูป (SKU)</p>
                <span className="text-[11px] font-medium text-slate-400">Alt+A</span>
              </div>
              <SmartSkuPicker
                ref={skuPickerRef}
                mode="purchases"
                disabled={isPending}
                vendorCatalog={vendorProducts}
                placeholder="ค้นหา SKU หรือชื่อสินค้าเพื่อรับเข้าคลัง..."
                onSelectProduct={handleSelectProduct}
              />
            </div>
            <div className="min-w-0">
              <MaterialPicker disabled={isPending} onSelect={handleSelectMaterial} />
            </div>
          </div>
        </CardContent>
      </Card>

      {lines.length > 0 ? (
        <div
          className={`rounded-xl border px-4 py-3 ${
            isSpotPurchase
              ? "border-amber-200 bg-amber-50"
              : "border-sky-200 bg-sky-50"
          }`}
        >
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1"
              checked={isSpotPurchase}
              disabled={isPending}
              onChange={(event) => {
                setSpotPurchaseTouched(true);
                setIsSpotPurchase(event.target.checked);
              }}
            />
            <span>
              <span className="block text-sm font-semibold text-slate-900">
                🛒 โหมดซื้อแก้ขัด / ซื้อจากร้านค้าสำรอง (Spot Buy)
              </span>
              <span className="mt-1 block text-[11px] leading-relaxed text-slate-600">
                เมื่อเปิดโหมดนี้ ระบบจะรับของเข้าสต็อกและคิดต้นทุนถัวเฉลี่ยตามบิลจริง (TAS 2) แต่จะไม่นำราคาซื้อและโหมดภาษีของบิลนี้ไปเขียนทับราคามาตรฐานของโรงงานหลัก
              </span>
            </span>
          </label>
        </div>
      ) : null}

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
          <div>
            <CardTitle className="text-base">รายการรับเข้า</CardTitle>
            <CardDescription>
              {lines.length} รายการ • จำนวนรับเข้า: {qtySummary.receivedQtyLabel} • ยอดสินค้า{" "}
              {formatMoney(totals.gross)}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending || lines.length === 0}
            onClick={() => setLines([])}
          >
            ล้างรายการทั้งหมด
          </Button>
        </CardHeader>
        <CardContent className="px-3 sm:px-4">
          <div className="max-h-[58vh] overflow-y-auto">
          <Table
            wrapperClassName="overflow-x-visible overflow-y-visible"
            className="w-full table-fixed border-collapse"
          >
            <colgroup>
              <col className="w-[4%]" />
              <col className="w-[34%]" />
              <col className="w-[10%]" />
              <col className="w-[12%]" />
              <col className="w-[13%]" />
              <col className="w-[6%]" />
              <col className="w-[10%]" />
              <col className="w-[8%]" />
              <col className="w-[3%]" />
            </colgroup>
            <TableHeader className="sticky top-0 z-20 bg-slate-50 shadow-xs [&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-slate-50">
              <TableRow>
                <TableHead className="h-auto px-2 py-2 text-center normal-case tracking-normal">
                  #
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-left normal-case tracking-normal">
                  รายการสินค้า (ชื่อสินค้า / รหัส SKU)
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-right normal-case tracking-normal">
                  จำนวน
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-center normal-case tracking-normal">
                  หน่วยรับเข้า
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-right normal-case tracking-normal">
                  ราคาซื้อ/หน่วย (ตามบิล)
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-center normal-case tracking-normal">
                  ของแถม
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-right normal-case tracking-normal">
                  NET UNIT COST
                </TableHead>
                <TableHead className="h-auto px-2 py-2 text-right normal-case tracking-normal">
                  TOTAL AMOUNT
                </TableHead>
                <TableHead className="h-auto px-1 py-2 text-center normal-case tracking-normal">
                  ลบ
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 px-2 py-2 text-center text-slate-500">
                    ยังไม่มีรายการ — ใช้ช่องค้นหาด้านบนเพื่อเพิ่มสินค้า
                  </TableCell>
                </TableRow>
              ) : (
                lines.map((line, index) => {
                  const cost = costPreviewByKey.get(line.key);
                  const invoice = invoicePreviewByKey.get(line.key);
                  const invoiceTotal = Number(invoice?.finalLineTotal ?? 0);
                  const costBase =
                    calcMode === "LINE_2DEC" && !effectiveLineDelta
                      ? Number(cost?.finalLineTotal ?? 0)
                      : vatType === "INCLUSIVE"
                        ? invoiceTotal / 1.07
                        : invoiceTotal;
                  const allocated = costBase + Number(freightByKey.get(line.key) ?? 0);
                  const baseUnitCost = netUnitCostPerBase(
                    allocated,
                    line.qty,
                    resolveConversionFactor(line.conversionFactor),
                  );
                  return (
                    <TableRow
                      key={line.key}
                      ref={line.key === focusLineKey ? lastRowRef : undefined}
                    >
                      <TableCell className="px-2 py-2 text-center">
                        <span className="inline-flex rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                          {index + 1}
                        </span>
                      </TableCell>
                      <TableCell className="min-w-0 px-2 py-2 text-left">
                        <p className="truncate font-medium leading-snug text-slate-900">
                          {line.name}
                        </p>
                        {vendorId &&
                        line.primaryVendorId &&
                        line.primaryVendorId !== vendorId ? (
                          <p className="mt-0.5 text-[10px] font-semibold text-sky-700">
                            🛒 ซื้อข้ามเจ้า
                            {line.factoryNetCostExVat
                              ? ` · ทุนโรงงานหลัก ฿${formatMoney(line.factoryNetCostExVat)}`
                              : ""}
                          </p>
                        ) : null}
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                            {line.sku}
                          </span>
                          {line.materialId ? (
                            <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-800">
                              วัตถุดิบ
                            </span>
                          ) : normalizePurchaseTaxMode(line.taxType) ? (
                            <span
                              className={cn(
                                "rounded px-1.5 py-0.5 text-[10px] font-semibold",
                                minorityModes.has(normalizePurchaseTaxMode(line.taxType)!) &&
                                !(
                                  vendorId &&
                                  line.primaryVendorId &&
                                  line.primaryVendorId !== vendorId
                                )
                                  ? "animate-pulse bg-red-100 text-red-800 ring-2 ring-red-500"
                                  : "bg-violet-100 text-violet-700",
                              )}
                            >
                              {normalizePurchaseTaxMode(line.taxType)}
                            </span>
                          ) : null}
                          {line.vendorSku.trim() &&
                          line.vendorSku.trim().toUpperCase() !== line.sku.trim().toUpperCase() ? (
                            <span className="text-[11px] text-slate-500">รหัสผู้ขาย: {line.vendorSku}</span>
                          ) : null}
                          {line.product_id && !line.materialId ? (
                            <button
                              type="button"
                              className="text-[11px] font-semibold text-sky-800 underline-offset-2 hover:underline"
                              disabled={isPending}
                              onClick={() =>
                                void handleRememberLinePrice(
                                  line,
                                  skuOverrides[line.product_id]?.pricingMemoryMode !== "FIXED_NET_PRICE",
                                )
                              }
                            >
                              {skuOverrides[line.product_id]?.pricingMemoryMode === "FIXED_NET_PRICE"
                                ? "📌 ล้างจำราคา"
                                : "📌 จำราคาตัวนี้"}
                            </button>
                          ) : null}
                        </div>
                        {line.materialId && !line.isFoc
                          ? (() => {
                              const label = purchasePriceVarianceLabel(
                                Number(line.referencePurchasePrice) || 0,
                                line.unit_cost,
                              );
                              return label ? (
                                <p className="mt-1 inline-flex rounded bg-orange-50 px-1.5 py-0.5 text-[11px] font-semibold text-orange-800 ring-1 ring-orange-200">
                                  {label}
                                </p>
                              ) : null;
                            })()
                          : null}
                      </TableCell>
                      <TableCell className="px-2 py-2 text-right">
                        <Input
                          ref={line.key === focusLineKey ? qtyInputRef : undefined}
                          type="number"
                          min={0}
                          step="0.0001"
                          value={line.qty}
                          disabled={isPending}
                          className="h-8 w-full px-2 text-right text-sm font-medium"
                          onChange={(e) =>
                            updateLine(line.key, {
                              qty: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className="min-w-0 px-2 py-2 text-center">
                        <PurchaseUomCell
                          compact
                          catalog={purchaseUoms}
                          uomCode={line.purchaseUomCode}
                          conversionFactor={line.conversionFactor}
                          qty={line.qty}
                          baseUnitLabel={
                            line.baseUom ||
                            purchaseUoms.find((item) => item.uom_code === line.purchaseUomCode)
                              ?.uom_name ||
                            ""
                          }
                          disabled={isPending}
                          onChange={({ uomCode, conversionFactor }) =>
                            updateLine(line.key, {
                              purchaseUomCode: uomCode,
                              conversionFactor,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className="px-2 py-2 text-right">
                        <Input
                          type="number"
                          min={0}
                          step="0.0001"
                          value={line.isFoc ? 0 : line.unit_cost}
                          disabled={isPending || line.isFoc}
                          className="h-8 w-full px-2 text-right text-sm font-medium"
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw.trim() === "") return;
                            const next = Number(raw);
                            if (!Number.isFinite(next) || next < 0) return;
                            updateLine(line.key, { unit_cost: Math.round(next * 10000) / 10000 });
                          }}
                        />
                      </TableCell>
                      <TableCell className="px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          checked={line.isFoc}
                          disabled={isPending}
                          className="mx-auto block"
                          aria-label={`ของแถม ${line.sku}`}
                          onChange={(event) =>
                            updateLine(line.key, { isFoc: event.target.checked })
                          }
                        />
                      </TableCell>
                      <TableCell
                        className="px-2 py-2 text-right text-sm font-semibold tabular-nums text-emerald-600"
                        title={
                          vatType === "INCLUSIVE"
                            ? "ทุนสุทธิต่อหน่วยฐานหลังถอด VAT 7% ตาม TAS 2"
                            : "ทุนสุทธิต่อหน่วยฐาน"
                        }
                      >
                        {formatMoney(line.isFoc ? 0 : baseUnitCost)}
                      </TableCell>
                      <TableCell className="px-2 py-2 text-right text-sm font-bold tabular-nums text-slate-900">
                        {formatMoney(line.isFoc ? 0 : Number(invoice?.finalLineTotal ?? 0))}
                      </TableCell>
                      <TableCell className="px-2 py-2 text-center">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          disabled={isPending}
                          onClick={() => removeLine(line.key)}
                          aria-label="ลบรายการ"
                        >
                          <Trash2 className="h-4 w-4 text-red-500" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
          <button
            type="button"
            disabled={isPending}
            onClick={() => skuPickerRef.current?.openAndFocus()}
            className="mt-2 w-full rounded-lg border border-dashed border-slate-300 py-2 text-sm font-medium text-slate-600 hover:border-blue-500 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-50 flex items-center justify-center gap-2"
          >
            + เพิ่มรายการสินค้า (คลิกที่นี่ หรือกด Alt+A เพื่อค้นหา SKU)
          </button>
          </div>
        </CardContent>
      </Card>

      {lines.length > 0 ? (
        <DualFreightFields
          carriers={carriers}
          onCarriersChange={setCarriers}
          freightCost={freightCostInput}
          onFreightCostChange={setFreightCostInput}
          freightTaxMode={freightTaxMode}
          onFreightTaxModeChange={setFreightTaxMode}
          destFreightCost={destFreightInput}
          onDestFreightCostChange={setDestFreightInput}
          carrierId={carrierId}
          onCarrierIdChange={setCarrierId}
          trackingNo={carrierTrackingNo}
          onTrackingNoChange={setCarrierTrackingNo}
          disabled={isPending}
        />
      ) : null}

      {lines.length > 0 ? (
        <Card className="border-violet-200 bg-violet-50/40">
          <CardContent className="p-4">
            <MixedTaxConflictBanner
              consensus={taxConsensus}
              confirmed={mixedTaxConfirmed}
              onConfirmedChange={setMixedTaxConfirmed}
              onSelectDocumentTaxMode={applyDocumentTaxMode}
              currentDocumentMode={vatTypeToPurchaseTaxMode(vatType)}
            />
            <div className="max-w-md">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-violet-500">
                ตรวจสอบโหมดภาษี (VAT Mode)
              </p>
              <Label htmlFor="manual-receipt-tax-mode" className="mt-2 text-sm font-semibold text-slate-900">
                โหมดภาษี
              </Label>
              <select
                id="manual-receipt-tax-mode"
                value={vatTypeToPurchaseTaxMode(vatType)}
                onChange={(event) => {
                  applyDocumentTaxMode(event.target.value as PurchaseTaxMode);
                }}
                disabled={isPending || vendorTierLocked}
                className={cn(selectClassName, "mt-1")}
              >
                <option value="EXC_VAT">EXC_VAT — ภาษีนอก (+7% เพิ่มจากยอดบิล)</option>
                <option value="INC_VAT">INC_VAT — ราคารวมภาษี (ถอด VAT 7% ในตัว)</option>
                <option value="NON_VAT">NONE — ไม่มีภาษี (0%)</option>
              </select>
              <p
                className={cn(
                  "mt-2 text-[11px] leading-relaxed",
                  taxConsensus.hasUnanimousConsensus &&
                    taxConsensus.consensusTaxType &&
                    vatTypeToPurchaseTaxMode(vatType) === taxConsensus.consensusTaxType
                    ? "text-emerald-700"
                    : "text-violet-700",
                )}
              >
                {taxConsensus.hasUnanimousConsensus &&
                taxConsensus.consensusTaxType &&
                vatTypeToPurchaseTaxMode(vatType) === taxConsensus.consensusTaxType
                  ? `✓ ตั้งค่าอัตโนมัติตามประเภทภาษีของสินค้าในบิล (${purchaseTaxModeLabel(taxConsensus.consensusTaxType)} ครบทุกบรรทัด)`
                  : defaultHint || "เลือกผู้จำหน่ายเพื่อดึงโหมดภาษีจากเอกสารล่าสุดหรือสินค้าที่ผูกไว้"}
                {" • เอกสาร: "}
                {docType}
              </p>
              {taxConsensus.hasUnanimousConsensus && taxConsensus.consensusTaxType ? (
                <TaxModeMismatchBanner
                  documentMode={vatTypeToPurchaseTaxMode(vatType)}
                  consensusTaxType={taxConsensus.consensusTaxType}
                  onApplyConsensus={applyProductTaxConsensus}
                />
              ) : null}
              {showCalcModes ? (
                <VendorCalcModeBar
                  mode={calcMode}
                  quotes={calcQuotes}
                  disabled={isPending}
                  onChange={handleCalcModeChange}
                  unitRoundingRule={unitRoundingRule}
                  unitRuleQuotes={unitRuleQuotes}
                  onUnitRoundingRuleChange={handleUnitRoundingRuleChange}
                  showUnitRoundingSection={
                    discountText.includes("%") || unitRoundingRule !== "EXACT_2DEC"
                  }
                  billRoundingRule={billRoundingRule}
                  billRuleQuotes={billRuleQuotes}
                  onBillRoundingRuleChange={handleBillRoundingRuleChange}
                  billRoundingTaxTreatment={billRoundingTaxTreatment}
                  onBillRoundingTaxTreatmentChange={handleBillRoundingTaxTreatmentChange}
                  showTaxTreatmentToggle={vatType !== "NONE"}
                />
              ) : null}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-dashed border-violet-200 pt-4 lg:grid-cols-2">
              <InventoryLandedCostCard
                finished={qtySummary.finished}
                raw={qtySummary.raw}
                originFreight={originFreightInventory}
                destFreight={destFreightNormalized}
                destCarrierName={destCarrierName}
                pool={landedCostPool}
                poolAverage={qtySummary.poolAverage}
                formatMoney={formatMoney}
              />

              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <p className="text-xs font-semibold text-slate-800">
                  สรุปยอดตั้งหนี้ผู้ขายและใบวางบิล — AP Invoice & Settlement
                </p>
                <SummaryRow label="รวมรายการสินค้า" amount={formatMoney(totals.gross)} />
                <SummaryRow label="หักส่วนลดท้ายบิล" amount={formatMoney(billDiscount)} />
                {Math.abs(effectiveRoundingGap) >= 0.005 ? (
                  <SummaryRow
                    label="ส่วนต่างปัดเศษท้ายบิล"
                    amount={formatMoney(effectiveRoundingGap)}
                  />
                ) : null}
                <SummaryRow label={originFreightApLabel} amount={formatMoney(freightCostNormalized)} />
                <label className="mt-2 flex items-center justify-between gap-3 text-sm text-slate-600">
                  <span>ยอดก่อน VAT (ฐานภาษี)</span>
                  <input
                    type="number"
                    step="0.01"
                    defaultValue={documentSummary.preVatAmount.toFixed(2)}
                    key={`pre-${documentSummary.preVatAmount}`}
                    className="h-8 w-28 rounded-lg border border-slate-200 px-2 text-right text-sm"
                    onBlur={(event) => {
                      const typed = roundMoney2(Number(event.target.value));
                      const freightInBase =
                        freightTaxMode === "SEPARATE_NON_VAT" ? 0 : freightCostNormalized;
                      const goodsNow = roundMoney2(
                        lines.reduce(
                          (sum, line) =>
                            sum + Number(invoicePreviewByKey.get(line.key)?.finalLineTotal ?? 0),
                          0,
                        ),
                      );
                      const targetGoods =
                        vatType === "INCLUSIVE"
                          ? roundMoney2(roundMoney2(typed * 1.07) - freightInBase)
                          : roundMoney2(typed - freightInBase);
                      const delta = roundMoney2(targetGoods - (goodsNow - effectiveLineDelta));
                      const nextGrand =
                        vatType === "EXCLUSIVE"
                          ? roundMoney2(typed + roundMoney2(typed * 0.07))
                          : vatType === "INCLUSIVE"
                            ? roundMoney2(typed * 1.07)
                            : typed;
                      balanceManualPenny(delta, roundMoney2(nextGrand - documentSummary.grandTotal));
                    }}
                  />
                </label>
                <label className="mt-2 flex items-center justify-between gap-3 text-sm text-slate-600">
                  <span>VAT Amount (7%)</span>
                  <input
                    type="number"
                    step="0.01"
                    defaultValue={documentSummary.vatAmount.toFixed(2)}
                    key={`vat-${documentSummary.vatAmount}`}
                    className="h-8 w-28 rounded-lg border border-slate-200 px-2 text-right text-sm"
                    onBlur={(event) => {
                      const typed = roundMoney2(Number(event.target.value));
                      setRoundingGap(roundMoney2(typed - documentSummary.vatAmount + roundingGap));
                    }}
                  />
                </label>
                <label className="mt-2 flex items-center justify-between gap-3 text-sm font-semibold text-slate-800">
                  <span>Grand Total (เจ้าหนี้ผู้ขาย)</span>
                  <input
                    type="number"
                    step="0.01"
                    defaultValue={documentSummary.grandTotal.toFixed(2)}
                    key={`grand-${documentSummary.grandTotal}`}
                    className="h-8 w-28 rounded-lg border border-slate-200 px-2 text-right text-sm font-semibold"
                    onBlur={(event) => {
                      const typed = roundMoney2(Number(event.target.value));
                      setBillRoundingRule("EXACT_2DEC");
                      const gap = roundMoney2(typed - unroundedPayable.grandTotal);
                      const delta = vatType === "EXCLUSIVE" ? roundMoney2(gap / 1.07) : gap;
                      balanceManualPenny(delta, gap);
                      if (vendorId) {
                        void saveVendorUnitRoundingRuleAction({
                          vendorId,
                          calcMode,
                          unitRoundingRule,
                          billRoundingRule: "EXACT_2DEC",
                          billRoundingTaxTreatment,
                        });
                      }
                    }}
                  />
                </label>
                <p className="text-right text-[11px] text-slate-500">
                  ({numberToThaiBaht(documentSummary.grandTotal)})
                </p>
                {destFreightNormalized > 0 ? (
                  <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                    ค่าขนส่งปลายทาง (จ่ายแยกให้บริษัทขนส่ง ไม่รวมในหนี้ผู้ขาย): ฿
                    {formatMoney(destFreightNormalized)}
                  </p>
                ) : null}
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {lines.length > 0 ? (
        <div className="sticky bottom-4 z-30 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white/95 px-5 py-4 shadow-lg backdrop-blur sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Total Received Qty
              </p>
              <p className="text-lg font-bold text-slate-900">
                {qtySummary.receivedQtyCompact}
              </p>
            </div>
            <div className="w-44">
              <Label
                htmlFor="manual-receipt-discount"
                className="text-[10px] font-semibold uppercase tracking-wide text-slate-400"
              >
                ส่วนลดท้ายบิล (%, บาท)
              </Label>
              <Input
                id="manual-receipt-discount"
                value={discountText}
                onChange={(event) => setDiscountText(event.target.value)}
                placeholder="เช่น 40%, 1500"
                disabled={isPending}
                className="mt-1 h-9 text-sm"
              />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Grand Total
              </p>
              <p className="text-lg font-bold text-emerald-700">
                ฿{formatMoney(documentSummary.grandTotal)}
              </p>
            </div>
          </div>
          <div className="flex flex-col items-stretch gap-2">
            <MixedTaxConflictBanner
              consensus={taxConsensus}
              confirmed={mixedTaxConfirmed}
              onConfirmedChange={setMixedTaxConfirmed}
              onSelectDocumentTaxMode={applyDocumentTaxMode}
              currentDocumentMode={vatTypeToPurchaseTaxMode(vatType)}
            />
            <Button
              type="button"
              size="lg"
              disabled={!canSave}
              onClick={handleReview}
              className="gap-2 bg-emerald-600 hover:bg-emerald-700"
            >
              <PackagePlus className="size-4" />
              {isPending ? "กำลังบันทึก..." : "ตรวจสอบและบันทึกรับสินค้า"}
            </Button>
          </div>
        </div>
      ) : null}

      <CarrierFreightSummaryDialog
        open={freightSummaryOpen}
        onOpenChange={setFreightSummaryOpen}
        carriers={carriers}
      />
      <ManualReceiptPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        onConfirm={postReceipt}
        isPending={isPending}
        company={company}
        vendorName={selectedVendor?.company_name ?? "—"}
        vendorAddress={selectedVendor?.address}
        vendorTaxId={selectedVendor?.tax_id}
        vendorPhone={selectedVendor?.phone}
        vendorBranchCode={selectedVendor?.branch_code}
        docDate={docDate}
        documentRef={documentRef.trim()}
        docType={docType}
        docTypeLabel={DOC_TYPE_OPTIONS.find((option) => option.value === docType)?.label ?? docType}
        vatLabel={vatTypeToPurchaseTaxMode(vatType) === "NON_VAT" ? "NONE" : vatTypeToPurchaseTaxMode(vatType)}
        lines={lines.map((line) => ({
          key: line.key,
          sku: line.vendorSku || line.sku,
          name: line.name,
          qty: line.qty,
          uom: line.purchaseUomCode,
          unitCost: line.unit_cost,
          isFoc: line.isFoc,
          lineTotal: line.isFoc ? 0 : Number(invoicePreviewByKey.get(line.key)?.finalLineTotal ?? 0),
          freight: Number(freightByKey.get(line.key) ?? 0),
        }))}
        goodsGross={totals.gross}
        billDiscount={billDiscount}
        originFreight={freightCostNormalized}
        destFreight={destFreightNormalized}
        taxBase={documentSummary.preVatAmount}
        vatAmount={documentSummary.vatAmount}
        grandTotal={documentSummary.grandTotal}
        landedPool={landedCostPool}
        roundingGap={effectiveRoundingGap}
        unroundedGrandTotal={unroundedPayable.grandTotal}
        roundingTaxTreatment={billRoundingTaxTreatment}
      />
    </div>
  );
}

function SummaryRow({
  label,
  amount,
  strong = false,
}: {
  label: string;
  amount: string;
  strong?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-3 py-1 text-sm",
        strong && "mt-1 border-t border-slate-200 pt-2 font-semibold text-slate-900",
      )}
    >
      <span className={strong ? "text-slate-900" : "text-slate-600"}>{label}</span>
      <span className="shrink-0 font-mono tabular-nums">{amount}</span>
    </div>
  );
}
