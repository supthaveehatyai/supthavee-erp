"use client";

/**
 * Sales Create workspace — Client island under a Server Component page.
 *
 * Owns interactive state for the fixed header (`doc_type`, `contact_id`,
 * `contact_person_id`), Model-First Matrix line items, and draft document.
 * Persistence / lookups go through Server Actions only — never client Supabase.
 */

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { FilePlus2, Receipt, ShoppingCart, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { SalesShippingFields } from "@/components/sales/sales-shipping-fields";
import {
  SALES_SHIPPING_LINE_DESCRIPTION,
  SALES_SHIPPING_LINE_UOM,
  isSalesShippingServiceDescription,
} from "@/lib/utils/sales-shipping";
import {
  createDraftDocument,
  getContactPersons,
  issueDocument,
  searchProductsForSales,
} from "@/lib/actions/document-actions";
import { VAT_OPTIONS } from "@/lib/constants/accounting";
import {
  DEFAULT_SALES_CREATE_DOC_TYPE,
  defaultSalesVatType,
  isSalesChannel,
  isSalesContactRequired,
  isSalesTradingDocType,
  shouldHideSalesContactPicker,
  shouldShowWalkInOptionalFields,
  type SalesTradingDocType,
} from "@/lib/constants/document";
import { parseSalesDocumentDraftHeader } from "@/lib/validations/sales-document";
import {
  calculateDocumentSummary,
  type VatCalculationType,
} from "@/lib/utils/document-summary";
import type {
  ContactPersonOption,
  CustomerOption,
  SalesLineItem,
  SalesProductSearchItem,
} from "@/types/document";
import ModelMatrixPicker, {
  type ModelMatrixBillItem,
} from "@/components/sales/model-matrix-picker";
import { BundleLineDetails } from "@/components/sales/bundle-line-details";
import { salesBundleDraftFields } from "@/lib/sales/bundle-lines";
import { ServiceLineShortcuts } from "@/components/sales/service-line-shortcuts";
import { SalesMockupCard } from "@/components/sales/sales-mockup-card";
import { moneyAfterQtyPrice } from "@/lib/sales/service-line-price";
import { LineItemProductThumb } from "@/components/sales/LineItemProductThumb";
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
import type { Contact } from "@/app/contacts/contacts";
import QuickEditContactButton from "@/components/contacts/QuickEditContactButton";
import ContactPersonCombobox from "./contact-person-combobox";
import CustomerCombobox from "./customer-combobox";
import { MobilePosDraftQueueDrawer } from "@/components/sales/mobile-pos-draft-queue-drawer";
import { listPendingMobilePosDraftsAction } from "@/lib/actions/mobile-retail-pos-actions";
import type { MobilePosPendingQueue } from "@/types/mobile-retail-pos";
import SalesChannelFields, {
  INITIAL_SALES_CHANNEL_FIELDS,
  type SalesChannelFieldsValue,
} from "@/components/sales/sales-channel-fields";
import { CashReceiptPaymentBox } from "@/components/sales/cash-receipt-payment-box";
import { GoodsQtyBadge } from "@/components/sales/goods-qty-badge";
import { listAvailableCustomerDepositsAction, applyCustomerDepositToOrderAction } from "@/app/actions/finance/deposit-actions";
import type { AvailableCustomerDeposit } from "@/types/deposit";
import {
  bankAccountDisplay,
  findPlatformWalletAccount,
  initialBankAccountId,
  initialCashReceiptChannel,
  isPaymentChannel,
  paymentChannelLabel,
  receiptAccountForSalesDraft,
  storeCompanyBankAccountId,
  type ActiveBankAccount,
  type PaymentChannel,
} from "@/lib/finance/payment-channel";
import HandwrittenBillDropzone from "@/components/sales/handwritten-bill-dropzone";
import EcommerceOrderImporter from "@/components/sales/ecommerce-order-importer";
import type { EcommerceOrderDraft, HandwrittenBillScan, ScannedSalesLine } from "@/types/sales-ocr";
import { sanitizeOcrDocumentDate } from "@/lib/sales/sales-ocr-parse";

const INITIAL_DOC_TYPE: SalesTradingDocType = DEFAULT_SALES_CREATE_DOC_TYPE;
const DEFAULT_VAT_RATE = 7;
const SALES_CREATE_AUTOSAVE_KEY = "supthavee_sales_create_autosave_v1";
const SUBMIT_TIMEOUT_MS = 25_000;

type SalesCreateAutosave = {
  docType: SalesTradingDocType;
  salesChannel: SalesChannelFieldsValue;
  docDate: string;
  selectedContactId: string;
  selectedContactPersonId: string;
  handwrittenDocRef: string;
  notes: string;
  vatType: VatCalculationType;
  discountText: string;
  shippingFee: string;
  shippingMethod: string;
  paymentChannel: PaymentChannel;
  bankAccountId: string | null;
  platformFee?: string;
  items: SalesLineItem[];
  pendingDraftId?: string | null;
  pendingDraftNo?: string | null;
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(
        new Error(
          "ใช้เวลานานเกิน 25 วินาที — กดปุ่มอีกครั้งเพื่อทำต่อจากร่างเดิม",
        ),
      );
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("บันทึกบิลไม่สำเร็จ"));
      },
    );
  });
}

function parseSalesCreateAutosave(raw: string): SalesCreateAutosave | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SalesCreateAutosave>;
    if (!Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    const docTypeRaw = String(parsed.docType ?? "");
    if (!isSalesTradingDocType(docTypeRaw)) return null;

    const items: SalesLineItem[] = [];
    for (const row of parsed.items) {
      if (!row || typeof row !== "object") continue;
      const item = row as Partial<SalesLineItem>;
      const qty = Number(item.qty);
      if (!Number.isFinite(qty)) continue;
      items.push({
        key: String(item.key || `restore-${items.length}-${Date.now()}`),
        product_id: item.product_id ? String(item.product_id) : null,
        sku: String(item.sku ?? ""),
        description: String(item.description ?? ""),
        qty,
        uom_used: String(item.uom_used ?? "ตัว"),
        unit_price: Number(item.unit_price) || 0,
        cost_price: Number(item.cost_price) || 0,
        discount_text: String(item.discount_text ?? ""),
        discount_amount: Number(item.discount_amount) || 0,
        line_total: Number(item.line_total) || 0,
        image_url: item.image_url ? String(item.image_url) : null,
        is_service_item: item.is_service_item === true,
        is_service: item.is_service === true,
        is_manufactured: item.is_manufactured === true,
        catalog_unit_price:
          item.catalog_unit_price == null
            ? undefined
            : Number(item.catalog_unit_price) || 0,
        bundle_kit_id: item.bundle_kit_id ? String(item.bundle_kit_id) : null,
        is_bundle_header: item.is_bundle_header === true,
        bundle_components: Array.isArray(item.bundle_components)
          ? item.bundle_components
          : undefined,
      });
    }
    if (items.length === 0) return null;

    const channel = parsed.salesChannel;
    const channelCode = String(channel?.sales_channel ?? "");
    const salesChannel: SalesChannelFieldsValue = isSalesChannel(channelCode)
      ? {
          sales_channel: channelCode,
          ecommerce_order_no: String(channel?.ecommerce_order_no ?? ""),
          ecommerce_buyer_name: String(channel?.ecommerce_buyer_name ?? ""),
          tracking_no: String(channel?.tracking_no ?? ""),
          one_time_address: String(channel?.one_time_address ?? ""),
        }
      : INITIAL_SALES_CHANNEL_FIELDS;
    const docDate = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.docDate ?? ""))
      ? String(parsed.docDate)
      : new Date().toISOString().slice(0, 10);
    const vatType: VatCalculationType =
      parsed.vatType === "INCLUSIVE" ||
      parsed.vatType === "EXCLUSIVE" ||
      parsed.vatType === "NONE"
        ? parsed.vatType
        : "EXCLUSIVE";
    const paymentRaw = String(parsed.paymentChannel ?? "");
    const paymentChannel: PaymentChannel = isPaymentChannel(paymentRaw)
      ? paymentRaw
      : "CASH";

    return {
      docType: docTypeRaw,
      salesChannel,
      docDate,
      selectedContactId: String(parsed.selectedContactId ?? ""),
      selectedContactPersonId: String(parsed.selectedContactPersonId ?? ""),
      handwrittenDocRef: String(parsed.handwrittenDocRef ?? ""),
      notes: String(parsed.notes ?? ""),
      vatType,
      discountText: String(parsed.discountText ?? ""),
      shippingFee: String(parsed.shippingFee ?? "0"),
      shippingMethod: String(parsed.shippingMethod ?? ""),
      paymentChannel,
      bankAccountId: parsed.bankAccountId ? String(parsed.bankAccountId) : null,
      platformFee: String(parsed.platformFee ?? "0"),
      items,
      pendingDraftId: parsed.pendingDraftId ? String(parsed.pendingDraftId) : null,
      pendingDraftNo: parsed.pendingDraftNo ? String(parsed.pendingDraftNo) : null,
    };
  } catch {
    return null;
  }
}
const INCLUDED_IN_GARMENT_NOTE = "(รวมในราคาเสื้อแล้ว)";

const SALES_TRADING_DOC_TYPE_OPTIONS: {
  value: SalesTradingDocType;
  label: string;
}[] = [
  { value: "QT", label: "ใบเสนอราคา (QT)" },
  { value: "SO", label: "ใบสั่งขาย (SO)" },
  { value: "INV_DO", label: "ใบส่งของ / ใบแจ้งหนี้ (INV_DO)" },
  { value: "TAX_INV", label: "ใบกำกับภาษี / ใบส่งของ / ใบแจ้งหนี้ (TAX_INV)" },
  { value: "CS_TAX", label: "ใบเสร็จรับเงิน / ใบกำกับภาษี (CS_TAX)" },
  { value: "ABB", label: "บิลเงินสด / ใบกำกับภาษีอย่างย่อ (ABB)" },
];

const ITEM_COLUMNS = [
  "รูปภาพ",
  "#",
  "SKU",
  "รายละเอียด",
  "จำนวน",
  "หน่วย",
  "ราคา/หน่วย",
  "ส่วนลด",
  "รวม",
  "",
] as const;

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function calcLineTotal(qty: number, unitPrice: number): number {
  const raw = qty * unitPrice;
  return Math.round(Math.max(0, raw) * 100) / 100;
}

function withIncludedNote(description: string): string {
  if (description.includes("รวมในราคาเสื้อแล้ว")) return description;
  const base = description.trim();
  return base ? `${base} ${INCLUDED_IN_GARMENT_NOTE}` : INCLUDED_IN_GARMENT_NOTE;
}

function withoutIncludedNote(description: string): string {
  return description.replace(/\s*\(รวมในราคาเสื้อแล้ว\)/g, "").replace(/\s+/g, " ").trim();
}

function createLineFromProduct(
  product: SalesProductSearchItem,
  qty = 1,
): SalesLineItem {
  const unitPrice = product.unit_price;
  const nextQty = qty > 0 ? qty : 1;
  return {
    key: `${product.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: product.id,
    sku: product.sku,
    description: product.display_name,
    qty: nextQty,
    uom_used: product.base_uom?.trim() || "ตัว",
    unit_price: unitPrice,
    cost_price: product.cost_price,
    discount_text: "",
    discount_amount: 0,
    line_total: calcLineTotal(nextQty, unitPrice),
    image_url: product.image_url ?? null,
    is_service_item: product.is_service === true,
    is_service: product.is_service === true,
    is_manufactured: product.is_manufactured === true,
    catalog_unit_price: unitPrice,
  };
}

function isShippingLine(row: SalesLineItem): boolean {
  return !row.product_id && isSalesShippingServiceDescription(row.description);
}

function syncShippingLineItems(items: SalesLineItem[], feeRaw: string): SalesLineItem[] {
  const amount = Math.round(Math.max(0, Number(feeRaw) || 0) * 100) / 100;
  const index = items.findIndex((row) => isShippingLine(row));
  if (amount > 0) {
    const next = {
      key: index >= 0 ? items[index].key : "sales-shipping-line",
      product_id: null,
      sku: "SERVICE",
      description: SALES_SHIPPING_LINE_DESCRIPTION,
      qty: 1,
      uom_used: SALES_SHIPPING_LINE_UOM,
      unit_price: amount,
      cost_price: 0,
      discount_text: "",
      discount_amount: 0,
      line_total: amount,
      image_url: null,
      is_service_item: true,
      is_service: true,
      is_manufactured: false,
    } satisfies SalesLineItem;
    if (index >= 0) return items.map((row, rowIndex) => (rowIndex === index ? next : row));
    return [...items, next];
  }
  return items.filter((row) => !isShippingLine(row));
}

function createServiceLine(): SalesLineItem {
  return {
    key: `service-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: null,
    sku: "SERVICE",
    description: "",
    qty: 1,
    uom_used: "งาน",
    unit_price: 0,
    cost_price: 0,
    discount_text: "",
    discount_amount: 0,
    line_total: 0,
    image_url: null,
    is_service_item: true,
    is_service: true,
    is_manufactured: false,
  };
}

export type SalesCreateWorkspaceProps = {
  customers: CustomerOption[];
  customersError?: string | null;
  openEcommerceImport?: boolean;
  initialDocType?: SalesTradingDocType;
  bankAccounts?: ActiveBankAccount[];
};

function findDefaultWalkinContact(
  rows: CustomerOption[],
): CustomerOption | undefined {
  return rows.find(
    (contact) =>
      contact.is_walkin_default === true ||
      contact.company_name?.includes("ลูกค้าทั่วไป (ขายปลีกหน้าร้าน)") ||
      (Boolean(contact.nickname?.includes("ลูกค้าปลีก")) &&
        Boolean(contact.nickname?.includes("ลูกค้าหน้าร้าน"))),
  );
}

function lineFromScan(line: ScannedSalesLine): SalesLineItem {
  return {
    key: `scan-${line.sku}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: line.product_id,
    sku: line.sku,
    description: line.description,
    qty: line.qty,
    uom_used: line.uom_used || (line.is_service_item ? "งาน" : "ตัว"),
    unit_price: line.unit_price,
    cost_price: line.cost_price,
    catalog_unit_price: line.unit_price > 0 ? line.unit_price : undefined,
    discount_text: line.discount_text,
    discount_amount: line.discount_amount,
    line_total: line.line_total,
    image_url: line.image_url,
    is_service_item: line.is_service_item || !line.product_id,
  };
}

export default function SalesCreateWorkspace({
  customers,
  customersError = null,
  openEcommerceImport = false,
  initialDocType = INITIAL_DOC_TYPE,
  bankAccounts = [],
}: SalesCreateWorkspaceProps) {
  const startingDocType = isSalesTradingDocType(initialDocType)
    ? initialDocType
    : INITIAL_DOC_TYPE;
  const [docType, setDocType] = useState<SalesTradingDocType>(startingDocType);
  const [contactId, setContactId] = useState(() =>
    startingDocType === "ABB"
      ? (findDefaultWalkinContact(customers)?.id ?? "")
      : "",
  );
  const [contactPersonId, setContactPersonId] = useState("");
  const [availableDeposits, setAvailableDeposits] = useState<AvailableCustomerDeposit[]>([]);
  const [pickedDeposits, setPickedDeposits] = useState<Record<string, string>>({});
  const [customerOptions, setCustomerOptions] = useState(customers);
  const [contactPersons, setContactPersons] = useState<ContactPersonOption[]>(
    [],
  );
  const [isPersonsLoading, setIsPersonsLoading] = useState(false);
  const [lastSavedDocNo, setLastSavedDocNo] = useState<string | null>(null);
  const [lineItems, setLineItems] = useState<SalesLineItem[]>([]);
  const [discountText, setDiscountText] = useState("");
  const [vatType, setVatType] = useState<VatCalculationType>(
    defaultSalesVatType(startingDocType),
  );
  const [salesChannelFields, setSalesChannelFields] =
    useState<SalesChannelFieldsValue>(INITIAL_SALES_CHANNEL_FIELDS);
  const [docDate, setDocDate] = useState(
    () => new Date().toISOString().slice(0, 10),
  );
  const currentAdYear = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()).slice(0, 4));
  const currentBeYear = currentAdYear + 543;
  const [handwrittenDocRef, setHandwrittenDocRef] = useState("");
  const [slipReferenceNo, setSlipReferenceNo] = useState("");
  const [notes, setNotes] = useState("");
  const [mockupUrl, setMockupUrl] = useState("");
  const [ecommerceOpen, setEcommerceOpen] = useState(openEcommerceImport);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [headerOpen, setHeaderOpen] = useState(true);
  const [paymentChannel, setPaymentChannel] = useState<PaymentChannel>(() =>
    initialCashReceiptChannel({
      docType: startingDocType,
      salesChannel: "STORE",
    }),
  );
  const [bankAccountId, setBankAccountId] = useState<string | null>(() =>
    initialBankAccountId(
      bankAccounts,
      initialCashReceiptChannel({
        docType: startingDocType,
        salesChannel: "STORE",
      }),
    ),
  );
  const [platformFee, setPlatformFee] = useState("0");
  const [slipUrl, setSlipUrl] = useState("");
  const [shippingFee, setShippingFee] = useState("0");
  const [shippingMethod, setShippingMethod] = useState("");
  const [isPending, startTransition] = useTransition();
  const [mobilePosQueueOpen, setMobilePosQueueOpen] = useState(false);
  const [mobilePosQueue, setMobilePosQueue] = useState<MobilePosPendingQueue | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState(false);
  const [autosaveReady, setAutosaveReady] = useState(false);
  const pendingDraftIdRef = useRef<string | null>(null);
  const pendingDraftNoRef = useRef<string | null>(null);
  const autosavePausedRef = useRef(false);
  const lineSignatureRef = useRef<string | null>(null);
  const submitAttemptRef = useRef(0);
  const scanKey = useRef(0);
  const formLocked = isPending || isSubmitting;

  function formSnapshot(): SalesCreateAutosave {
    return {
      docType,
      salesChannel: salesChannelFields,
      docDate,
      selectedContactId: contactId,
      selectedContactPersonId: contactPersonId,
      handwrittenDocRef,
      notes,
      vatType,
      discountText,
      shippingFee,
      shippingMethod,
      paymentChannel,
      bankAccountId,
      platformFee,
      items: lineItems,
      pendingDraftId: pendingDraftIdRef.current,
      pendingDraftNo: pendingDraftNoRef.current,
    };
  }

  function rememberDraft(id: string, docNo: string) {
    pendingDraftIdRef.current = id;
    pendingDraftNoRef.current = docNo;
    if (autosavePausedRef.current) return;
    try {
      sessionStorage.setItem(
        SALES_CREATE_AUTOSAVE_KEY,
        JSON.stringify({
          ...formSnapshot(),
          pendingDraftId: id,
          pendingDraftNo: docNo,
        }),
      );
    } catch {
      /* sessionStorage เต็มหรือถูกปิด */
    }
  }

  function clearAutosave() {
    autosavePausedRef.current = true;
    pendingDraftIdRef.current = null;
    pendingDraftNoRef.current = null;
    try {
      sessionStorage.removeItem(SALES_CREATE_AUTOSAVE_KEY);
    } catch {
      /* ignore */
    }
  }

  function resetForm() {
    clearAutosave();
    autosavePausedRef.current = false;
    lineSignatureRef.current = null;
    setRestoredNotice(false);
    setDocType(startingDocType);
    setContactId(
      startingDocType === "ABB"
        ? (findDefaultWalkinContact(customers)?.id ?? "")
        : "",
    );
    setContactPersonId("");
    setLineItems([]);
    setDiscountText("");
    setVatType(defaultSalesVatType(startingDocType));
    setSalesChannelFields(INITIAL_SALES_CHANNEL_FIELDS);
    setDocDate(new Date().toISOString().slice(0, 10));
    setHandwrittenDocRef("");
    setSlipReferenceNo("");
    setNotes("");
    const channel = initialCashReceiptChannel({
      docType: startingDocType,
      salesChannel: "STORE",
    });
    setPaymentChannel(channel);
    setBankAccountId(initialBankAccountId(bankAccounts, channel));
    setPlatformFee("0");
    setShippingFee("0");
    setShippingMethod("");
  }

  useEffect(() => {
    const preventBrowserFileOpen = (event: DragEvent) => {
      event.preventDefault();
    };
    window.addEventListener("dragover", preventBrowserFileOpen);
    window.addEventListener("drop", preventBrowserFileOpen);
    return () => {
      window.removeEventListener("dragover", preventBrowserFileOpen);
      window.removeEventListener("drop", preventBrowserFileOpen);
    };
  }, []);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SALES_CREATE_AUTOSAVE_KEY);
      const saved = raw ? parseSalesCreateAutosave(raw) : null;
      if (saved) {
        setDocType(saved.docType);
        setSalesChannelFields(saved.salesChannel);
        setDocDate(saved.docDate);
        setContactId(saved.selectedContactId);
        setContactPersonId(saved.selectedContactPersonId);
        setHandwrittenDocRef(saved.handwrittenDocRef);
        setNotes(saved.notes);
        setVatType(saved.vatType);
        setDiscountText(saved.discountText);
        setShippingFee(saved.shippingFee);
        setShippingMethod(saved.shippingMethod);
        setPaymentChannel(saved.paymentChannel);
        setBankAccountId(saved.bankAccountId);
        setPlatformFee(saved.platformFee ?? "0");
        setLineItems(saved.items);
        pendingDraftIdRef.current = saved.pendingDraftId ?? null;
        pendingDraftNoRef.current = saved.pendingDraftNo ?? null;
        setRestoredNotice(true);
      }
    } catch {
      /* ข้อมูลเก่าเสียหาย — เริ่มฟอร์มว่าง */
    } finally {
      setAutosaveReady(true);
    }
  }, []);

  useEffect(() => {
    if (!autosaveReady) return;
    const signature = JSON.stringify(
      lineItems.map((row) => [
        row.key,
        row.product_id,
        row.qty,
        row.unit_price,
        row.description,
        row.discount_text,
        row.uom_used,
      ]),
    );
    if (lineSignatureRef.current == null) {
      lineSignatureRef.current = signature;
      return;
    }
    if (lineSignatureRef.current !== signature) {
      pendingDraftIdRef.current = null;
      pendingDraftNoRef.current = null;
      lineSignatureRef.current = signature;
    }
  }, [autosaveReady, lineItems]);

  useEffect(() => {
    if (!autosaveReady || autosavePausedRef.current) return;
    try {
      sessionStorage.setItem(
        SALES_CREATE_AUTOSAVE_KEY,
        JSON.stringify(formSnapshot()),
      );
    } catch {
      /* ignore */
    }
  }, [
    autosaveReady,
    docType,
    salesChannelFields,
    docDate,
    contactId,
    contactPersonId,
    handwrittenDocRef,
    notes,
    vatType,
    discountText,
    shippingFee,
    shippingMethod,
    paymentChannel,
    bankAccountId,
    platformFee,
    lineItems,
  ]);

  function applySalesChannel(next: SalesChannelFieldsValue) {
    const previous = salesChannelFields.sales_channel;
    clearLastSavedArtifact();
    setSalesChannelFields(next);
    if (next.sales_channel === previous) return;
    if (next.sales_channel === "SHOPEE" || next.sales_channel === "LAZADA") {
      const wallet = findPlatformWalletAccount(bankAccounts, next.sales_channel);
      setPaymentChannel("OTHER_BANK");
      setBankAccountId(
        wallet?.id ?? initialBankAccountId(bankAccounts, "OTHER_BANK"),
      );
      return;
    }
    if (next.sales_channel === "STORE") {
      setPaymentChannel("COMPANY_BANK");
      setBankAccountId(storeCompanyBankAccountId(bankAccounts));
    }
  }

  const hideContactPicker = shouldHideSalesContactPicker({
    docType,
    salesChannel: salesChannelFields.sales_channel,
  });
  const contactRequired = isSalesContactRequired({
    docType,
    salesChannel: salesChannelFields.sales_channel,
  });
  const selectedCustomerName =
    customerOptions.find((row) => row.id === contactId)?.company_name ?? "";
  const walkInOptional = shouldShowWalkInOptionalFields({
    docType,
    salesChannel: salesChannelFields.sales_channel,
  });

  useEffect(() => {
    setCustomerOptions(customers);
  }, [customers]);

  const defaultWalkinContact = useMemo(
    () => findDefaultWalkinContact(customerOptions),
    [customerOptions],
  );

  useEffect(() => {
    if (docType !== "ABB" || hideContactPicker || contactId) return;
    if (!defaultWalkinContact) return;
    setContactId(defaultWalkinContact.id);
  }, [docType, hideContactPicker, contactId, defaultWalkinContact]);

  useEffect(() => {
    if (!hideContactPicker) return;
    setContactId("");
    setContactPersonId("");
  }, [hideContactPicker]);

  const billSummary = useMemo(
    () =>
      calculateDocumentSummary({
        lineTotals: lineItems.map((row) => row.line_total),
        discountText,
        vatType,
        vatRate: DEFAULT_VAT_RATE,
        shippingFee: 0,
      }),
    [lineItems, discountText, vatType],
  );
  const needsProductionMockup = useMemo(
    () =>
      lineItems.some(
        (row) =>
          !isSalesShippingServiceDescription(row.description) &&
          (row.is_service_item === true ||
            row.is_service === true ||
            row.is_manufactured === true),
      ),
    [lineItems],
  );

  useEffect(() => {
    void listPendingMobilePosDraftsAction().then((result) => {
      if (result.data) setMobilePosQueue(result.data);
    });
  }, []);

  useEffect(() => {
    if (!contactId) {
      setContactPersons([]);
      setContactPersonId("");
      setIsPersonsLoading(false);
      return;
    }

    let active = true;
    setIsPersonsLoading(true);
    setContactPersonId("");
    setContactPersons([]);

    void getContactPersons(contactId).then((result) => {
      if (!active) return;
      if (result.error) {
        toast.error(result.error);
        setContactPersons([]);
      } else {
        setContactPersons(result.data);
        const primary = result.data.find((person) => person.is_primary);
        if (primary) setContactPersonId(primary.id);
      }
      setIsPersonsLoading(false);
    });

    return () => {
      active = false;
    };
  }, [contactId]);

  useEffect(() => {
    const walkInId = findDefaultWalkinContact(customerOptions)?.id ?? "";
    if (!contactId || contactId === walkInId) {
      setAvailableDeposits([]);
      setPickedDeposits({});
      return;
    }
    let active = true;
    void listAvailableCustomerDepositsAction(contactId).then((loaded) => {
      if (!active) return;
      setAvailableDeposits(loaded.data);
      setPickedDeposits({});
    });
    return () => {
      active = false;
    };
  }, [contactId, customerOptions]);

  /** After Quick Edit master-data save — keep draft form state intact. */
  function handleContactMasterSaved(contact: Contact) {
    setCustomerOptions((current) =>
      current.map((row) =>
        row.id === contact.id
          ? { ...row, company_name: contact.company_name, nickname: row.nickname }
          : row,
      ),
    );

    void getContactPersons(contact.id).then((result) => {
      if (result.error) {
        toast.error(result.error);
        return;
      }
      setContactPersons(result.data);
      setContactPersonId((current) =>
        result.data.some((person) => person.id === current)
          ? current
          : (result.data.find((person) => person.is_primary)?.id ?? ""),
      );
    });
  }

  /** Hide "ล่าสุด: …" as soon as the user starts a new draft. */
  function clearLastSavedArtifact() {
    setLastSavedDocNo(null);
  }

  /** Full hard reset to initial blank form (after successful save). */
  function resetFormToInitial() {
    const nextDocType = docType === "ABB" ? docType : INITIAL_DOC_TYPE;
    setDocType(nextDocType);
    setContactId(
      nextDocType === "ABB" ? (defaultWalkinContact?.id ?? "") : "",
    );
    setContactPersonId("");
    setContactPersons([]);
    setIsPersonsLoading(false);
    setLineItems([]);
    setDiscountText("");
    setVatType(defaultSalesVatType(nextDocType));
    setSalesChannelFields(INITIAL_SALES_CHANNEL_FIELDS);
    setDocDate(new Date().toISOString().slice(0, 10));
    setHandwrittenDocRef("");
    setSlipReferenceNo("");
    setNotes("");
  }

  function handleDocTypeChange(next: string) {
    if (!isSalesTradingDocType(next)) return;
    clearLastSavedArtifact();
    const leavingFullTaxInvoice =
      docType === "ABB" && (next === "TAX_INV" || next === "CS_TAX");
    if (
      leavingFullTaxInvoice &&
      defaultWalkinContact &&
      contactId === defaultWalkinContact.id
    ) {
      setContactId("");
      setContactPersonId("");
    } else if (next === "ABB" && !contactId && defaultWalkinContact) {
      setContactId(defaultWalkinContact.id);
    }
    setDocType(next);
    setVatType(defaultSalesVatType(next));
  }

  function handleCustomerChange(nextContactId: string) {
    clearLastSavedArtifact();
    setContactId(nextContactId);
  }

  function handleContactPersonChange(nextPersonId: string) {
    clearLastSavedArtifact();
    setContactPersonId(nextPersonId);
  }

  function handleAddToBill(items: ModelMatrixBillItem[]) {
    if (items.length === 0) return;
    clearLastSavedArtifact();
    setLineItems((current) => {
      let next = [...current];
      for (const product of items) {
        const qtyToAdd = product.qty;
        if (!(qtyToAdd > 0)) continue;
        const existingIndex = next.findIndex(
          (row) => row.product_id === product.id,
        );
        if (existingIndex >= 0) {
          const row = next[existingIndex];
          const qty = row.qty + qtyToAdd;
          const money = moneyAfterQtyPrice({
            qty,
            unitPrice: row.unit_price,
            discountText: row.discount_text,
            discountAmount: row.discount_amount,
          });
          next[existingIndex] = {
            ...row,
            qty,
            ...money,
          };
        } else {
          next = [...next, createLineFromProduct(product, qtyToAdd)];
        }
      }
      return next;
    });
    toast.success(
      items.length === 1
        ? `เพิ่ม ${items[0].sku} × ${items[0].qty} ลงบิลแล้ว`
        : `เพิ่ม ${items.length} รายการลงบิลแล้ว`,
    );
  }

  function handleAddBundleLines(lines: SalesLineItem[]) {
    if (lines.length === 0) return;
    clearLastSavedArtifact();
    setLineItems((current) => [...current, ...lines]);
    const kits = lines.reduce((sum, line) => sum + line.qty, 0);
    toast.success(`เพิ่มชุดเซ็ต ${kits} ชุดลงบิลแล้ว`);
  }

  function updateLineQty(key: string, qtyRaw: string) {
    clearLastSavedArtifact();
    const qty = Number.parseFloat(qtyRaw);
    setLineItems((current) => {
      const next = current.map((row) => {
        if (row.key !== key) return row;
        const nextQty = Number.isFinite(qty) && qty >= 0 ? qty : 0;
        const money = moneyAfterQtyPrice({
          qty: nextQty,
          unitPrice: row.unit_price,
          discountText: row.discount_text,
          discountAmount: row.discount_amount,
        });
        return {
          ...row,
          qty: nextQty,
          ...money,
        };
      });
      const touched = next.find((row) => row.key === key);
      if (touched && isShippingLine(touched)) setShippingFee(touched.line_total.toFixed(2));
      return next;
    });
  }

  function updateLineUnitPrice(key: string, priceRaw: string) {
    clearLastSavedArtifact();
    const price = Number.parseFloat(priceRaw);
    setLineItems((current) => {
      const next = current.map((row) => {
        if (row.key !== key) return row;
        const nextPrice = Number.isFinite(price) && price >= 0 ? price : 0;
        const money = moneyAfterQtyPrice({
          qty: row.qty,
          unitPrice: nextPrice,
          discountText: row.discount_text,
          discountAmount: row.discount_amount,
        });
        return {
          ...row,
          unit_price: nextPrice,
          ...money,
        };
      });
      const touched = next.find((row) => row.key === key);
      if (touched && isShippingLine(touched)) setShippingFee(touched.line_total.toFixed(2));
      return next;
    });
  }

  function includeServiceInGarment(key: string) {
    clearLastSavedArtifact();
    setLineItems((current) =>
      current.map((row) => {
        if (row.key !== key) return row;
        const catalog =
          row.unit_price > 0 ? row.unit_price : (row.catalog_unit_price ?? 0);
        return {
          ...row,
          catalog_unit_price: catalog,
          unit_price: 0,
          discount_text: "",
          discount_amount: 0,
          line_total: 0,
          description: withIncludedNote(row.description),
        };
      }),
    );
  }

  function giftServiceLine(key: string) {
    clearLastSavedArtifact();
    const row = lineItems.find((item) => item.key === key);
    if (!row) return;
    startTransition(async () => {
      let unitPrice = row.unit_price > 0 ? row.unit_price : (row.catalog_unit_price ?? 0);
      if (!(unitPrice > 0) && row.sku && row.sku !== "SERVICE") {
        const found = await searchProductsForSales(row.sku);
        const exact =
          found.data.find((item) => item.id === row.product_id) ??
          found.data.find((item) => item.sku === row.sku);
        if (exact && exact.unit_price > 0) unitPrice = exact.unit_price;
      }
      const gross = calcLineTotal(row.qty, unitPrice);
      setLineItems((current) =>
        current.map((line) =>
          line.key === key
            ? {
                ...line,
                catalog_unit_price: unitPrice,
                unit_price: unitPrice,
                discount_text: "100%",
                discount_amount: gross,
                line_total: 0,
                description: withoutIncludedNote(line.description),
              }
            : line,
        ),
      );
    });
  }

  function removeLine(key: string) {
    clearLastSavedArtifact();
    setLineItems((current) => {
      const target = current.find((row) => row.key === key);
      if (target && isShippingLine(target)) setShippingFee("0");
      return current.filter((row) => row.key !== key);
    });
  }

  function addServiceLine() {
    clearLastSavedArtifact();
    setLineItems((current) => [...current, createServiceLine()]);
  }

  function applyScannedLines(items: ScannedSalesLine[]) {
    scanKey.current += 1;
    const batch = scanKey.current;
    setLineItems(
      items.map((line, index) => ({
        ...lineFromScan(line),
        key: `scan-${batch}-${index}`,
      })),
    );
  }

  function applyHandwrittenScan(scan: HandwrittenBillScan) {
    clearLastSavedArtifact();
    setDocType("INV_DO");
    if (scan.doc_date) setDocDate(sanitizeOcrDocumentDate(scan.doc_date));
    setHandwrittenDocRef(scan.handwritten_doc_ref ?? "");
    setNotes(scan.notes ?? "");
    setVatType(scan.vat_type);
    setContactId(scan.contact_id ?? "");
    setContactPersonId("");
    setSalesChannelFields(INITIAL_SALES_CHANNEL_FIELDS);
    setDiscountText("");
    applyScannedLines(scan.items);
  }

  function applyEcommerceOrder(order: EcommerceOrderDraft) {
    clearLastSavedArtifact();
    setDocType("ABB");
    setDocDate(sanitizeOcrDocumentDate(order.doc_date));
    setHandwrittenDocRef("");
    setSlipReferenceNo("");
    setNotes("");
    setVatType("INCLUSIVE");
    setContactId("");
    setContactPersonId("");
    setDiscountText("");
    setSalesChannelFields({
      sales_channel: order.sales_channel,
      ecommerce_order_no: order.ecommerce_order_no,
      ecommerce_buyer_name: order.ecommerce_buyer_name ?? "",
      tracking_no: order.tracking_no ?? "",
      one_time_address: "",
    });
    applyScannedLines(order.items);
    toast.success(`เติมคำสั่งซื้อ ${order.ecommerce_order_no} ลงฟอร์ม ABB แล้ว`);
  }

  function updateLineText(
    key: string,
    field: "description" | "uom_used",
    value: string,
  ) {
    clearLastSavedArtifact();
    setLineItems((current) =>
      current.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
    );
  }

  async function handleCreateDraft(issueNow: boolean) {
    if (contactRequired && !contactId) {
      toast.error("กรุณาเลือกลูกค้าก่อนสร้างเอกสาร");
      return;
    }
    if (lineItems.length === 0) {
      toast.error("กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ");
      return;
    }
    if (lineItems.some((row) => row.qty <= 0)) {
      toast.error("จำนวนสินค้าต้องมากกว่า 0");
      return;
    }
    if (lineItems.some((row) => !row.product_id && !row.description.trim())) {
      toast.error("กรุณาระบุรายละเอียดรายการบริการ");
      return;
    }
    if (!isSalesTradingDocType(docType)) {
      toast.error("กรุณาเลือกประเภทเอกสารขายให้ถูกต้อง");
      return;
    }

    const header = parseSalesDocumentDraftHeader({
      doc_type: docType,
      contact_id: hideContactPicker ? null : contactId,
      contact_company_name: selectedCustomerName,
      ...salesChannelFields,
    });
    if (!header.ok) {
      toast.error(header.error);
      return;
    }

    if (isSubmitting) return;
    setIsSubmitting(true);
    const attempt = submitAttemptRef.current + 1;
    submitAttemptRef.current = attempt;

    try {
      let documentId = pendingDraftIdRef.current;
      let draftNo = pendingDraftNoRef.current;

      if (!documentId) {
        const draftPromise = createDraftDocument({
          doc_type: docType,
          contact_id: hideContactPicker ? null : contactId,
          contact_person_id: hideContactPicker ? null : contactPersonId || null,
          doc_date: docDate,
          handwritten_doc_ref: handwrittenDocRef.trim() || null,
          reference_no: slipReferenceNo.trim() || null,
          notes: notes.trim() || null,
          discount_text: discountText.trim() || null,
          vat_type: vatType,
          vat_rate: DEFAULT_VAT_RATE,
          total_amount: billSummary.total_amount,
          discount_amount: billSummary.discount_amount,
          net_before_vat: billSummary.net_before_vat,
          vat_amount: billSummary.vat_amount,
          grand_total: billSummary.grand_total,
          shipping_fee: 0,
          shipping_method: shippingMethod || null,
          platform_fee_amount:
            header.data.sales_channel === "SHOPEE" ||
            header.data.sales_channel === "LAZADA"
              ? Number(Math.max(0, Number(platformFee) || 0).toFixed(2))
              : 0,
          sales_channel: header.data.sales_channel,
          ecommerce_order_no: header.data.ecommerce_order_no,
          ecommerce_buyer_name: header.data.ecommerce_buyer_name,
          tracking_no: header.data.tracking_no,
          one_time_address: header.data.one_time_address,
          attachment_url: mockupUrl.trim() || null,
          ...(docType === "ABB" || docType === "CS_TAX"
            ? {
                payment_channel: paymentChannel,
                bank_account_id:
                  receiptAccountForSalesDraft(
                    bankAccounts,
                    paymentChannel,
                    bankAccountId,
                  )?.id ?? null,
                receiving_bank_label: (() => {
                  const account = receiptAccountForSalesDraft(
                    bankAccounts,
                    paymentChannel,
                    bankAccountId,
                  );
                  return account
                    ? bankAccountDisplay(account)
                    : paymentChannelLabel(paymentChannel);
                })(),
                original_receipt_url: slipUrl.trim() || null,
              }
            : {}),
          items: lineItems.map((row, index) => ({
            description: row.description,
            qty: row.qty,
            uom_used: row.uom_used,
            unit_price: row.unit_price,
            unit_cost_price: row.cost_price,
            discount_text: row.discount_text,
            discount_amount: row.discount_amount,
            line_total: row.line_total,
            sort_order: index,
            ...salesBundleDraftFields(row),
          })),
        });
        void draftPromise.then((result) => {
          if (submitAttemptRef.current !== attempt) return;
          if (!result.data?.document_id) return;
          rememberDraft(result.data.document_id, result.data.document_no);
        });
        const result = await withTimeout(draftPromise, SUBMIT_TIMEOUT_MS);
        if (result.error || !result.data) {
          toast.error(result.error ?? "สร้างเอกสารไม่สำเร็จ");
          return;
        }
        documentId = result.data.document_id;
        draftNo = result.data.document_no;
        rememberDraft(documentId, draftNo);
      }

      if (!issueNow) {
        clearAutosave();
        toast.success(`สร้างเอกสาร ${draftNo ?? ""} สำเร็จ`);
        if (draftNo) {
          window.location.assign(`/sales/${encodeURIComponent(draftNo)}`);
        }
        return;
      }

      const issued = await withTimeout(issueDocument(documentId), SUBMIT_TIMEOUT_MS);
      if (issued.error || !issued.data) {
        const message =
          issued.error ??
          "บันทึกร่างแล้ว แต่ออกเลขบิลไม่สำเร็จ — กดปุ่มอีกครั้งเพื่อออกเลขจากร่างเดิม";
        if (/ไม่ใช่สถานะ DRAFT/.test(message)) {
          pendingDraftIdRef.current = null;
          pendingDraftNoRef.current = null;
        }
        toast.error(message);
        return;
      }

      clearAutosave();
      if ((docType === "SO" || docType === "QT") && issued.data.document_id) {
        for (const [depositId, rawAmount] of Object.entries(pickedDeposits)) {
          const amount = Number(rawAmount);
          if (!(amount > 0)) continue;
          const applied = await applyCustomerDepositToOrderAction({
            soDocumentId: issued.data.document_id,
            depositId,
            amount,
          });
          if (!applied.success) toast.error(applied.error ?? "ผูกมัดจำไม่สำเร็จ");
        }
      }
      toast.success(
        issued.data.successMessage ?? `ออกบิล ${issued.data.document_no} แล้ว`,
      );
      window.location.assign(
        `/sales/${encodeURIComponent(issued.data.document_no)}`,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "บันทึกบิลไม่สำเร็จ");
    } finally {
      setIsSubmitting(false);
    }
  }

  const linesSubtotal = billSummary.total_amount;
  const saveDisabled =
    formLocked || lineItems.length === 0 || (contactRequired && !contactId);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-9 place-items-center rounded-lg bg-blue-50 text-blue-600">
            <Receipt className="size-4" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              เปิดบิลขาย
            </h1>
            <p className="text-xs text-slate-500">
              เลือกวันที่ย้อนหลังได้ · ค้นชื่อเล่นลูกค้า · ออกเลข ABB / SP / LZ
            </p>
          </div>
        </div>
        <div className="flex h-10 items-center gap-2">
          <HandwrittenBillDropzone
            variant="bar"
            disabled={formLocked}
            onScanned={applyHandwrittenScan}
            onRequestExpand={() => setOcrOpen((open) => !open)}
          />
          <button
            type="button"
            disabled={formLocked}
            onClick={() => setEcommerceOpen(true)}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 text-sm font-semibold text-violet-900 hover:bg-violet-100 disabled:opacity-60"
          >
            <ShoppingCart className="size-4" />
            นำเข้า Shopee / Lazada
          </button>
          <Link
            href="/sales/mobile-pos"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 text-sm font-semibold text-blue-900 hover:bg-blue-100"
          >
            📱 หน้าขายปลีกมือถือ
          </Link>
          <button
            type="button"
            onClick={() => setMobilePosQueueOpen(true)}
            className={`inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${
              (mobilePosQueue?.drafts.length ?? 0) > 0
                ? "border-orange-300 bg-orange-50 text-orange-950"
                : "border-slate-200 bg-white text-slate-700"
            }`}
          >
            📋 ร่างบิลมือถือรอออกเลข ({mobilePosQueue?.drafts.length ?? 0})
          </button>
          {lastSavedDocNo ? (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
              ล่าสุด: {lastSavedDocNo}
            </span>
          ) : null}
        </div>
      </div>

      {mobilePosQueue?.hasPreviousDay ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950">
          ⚠️ มีร่างบิลมือถือค้างจากวันก่อนหน้า — แนะนำให้ออกเลข ABB ของวันก่อนหน้าให้ครบก่อน
        </div>
      ) : (mobilePosQueue?.drafts.length ?? 0) > 0 ? (
        <div className="rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm font-semibold text-orange-950">
          มีร่างบิลขายปลีกมือถือรอออกเลข {mobilePosQueue?.drafts.length ?? 0} บิล
        </div>
      ) : null}

      {ocrOpen ? (
        <HandwrittenBillDropzone disabled={formLocked} onScanned={applyHandwrittenScan} />
      ) : null}

      <EcommerceOrderImporter
        open={ecommerceOpen}
        onOpenChange={setEcommerceOpen}
        disabled={formLocked}
        onFillForm={applyEcommerceOrder}
      />

      {restoredNotice ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <span>🔄 กู้คืนข้อมูลบิลที่คุณคีย์ค้างไว้เรียบร้อยแล้ว</span>
          <Button
            type="button"
            variant="outline"
            className="h-8 border-blue-200 bg-white text-blue-900 hover:bg-blue-100"
            onClick={resetForm}
          >
            🗑️ ล้างฟอร์มเริ่มใหม่
          </Button>
        </div>
      ) : null}

      {customersError && (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          โหลดรายการลูกค้าไม่สำเร็จ: {customersError}
        </p>
      )}

      <Card className="border-slate-200 shadow-sm">
        {headerOpen ? null : (
          <div className="flex h-11 max-h-11 items-center justify-between gap-3 px-4">
            <p className="truncate text-sm font-medium text-slate-800">
              {SALES_TRADING_DOC_TYPE_OPTIONS.find((option) => option.value === docType)
                ?.label ?? docType}{" "}
              · {docDate.slice(8, 10)}/{docDate.slice(5, 7)}/{docDate.slice(0, 4)} ·{" "}
              {selectedCustomerName || "ยังไม่เลือกลูกค้า"}
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-8 shrink-0 px-2 text-xs"
              onClick={() => setHeaderOpen(true)}
            >
              🔽 ขยายหัวเอกสาร
            </Button>
          </div>
        )}
        {headerOpen ? (
        <>
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-3">
          <div>
            <CardTitle className="text-base">หัวเอกสาร</CardTitle>
            <CardDescription>
              ประเภท · ช่องทาง · วันที่ · ลูกค้า · หมายเหตุ
            </CardDescription>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setHeaderOpen(false)}
            >
              🔼 ย่อหัวเอกสาร
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saveDisabled}
              className="bg-blue-800 text-white hover:bg-blue-900"
              onClick={() => handleCreateDraft(true)}
            >
              ออกบิลทันที
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saveDisabled}
              onClick={() => handleCreateDraft(false)}
            >
              บันทึกร่าง
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-4"
            onSubmit={(event) => {
              event.preventDefault();
              handleCreateDraft(false);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="doc-type">ประเภทเอกสาร (doc_type)</Label>
              <select
                id="doc-type"
                name="doc_type"
                value={docType}
                onChange={(event) => handleDocTypeChange(event.target.value)}
                disabled={formLocked}
                className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none ring-offset-white focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {SALES_TRADING_DOC_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <SalesChannelFields
              section="channel"
              value={salesChannelFields}
              onChange={applySalesChannel}
              disabled={formLocked}
              docType={docType}
              contactName={selectedCustomerName}
            />

            <div className="space-y-1.5">
              <Label htmlFor="doc-date">วันที่เอกสาร (doc_date)</Label>
              <Input
                id="doc-date"
                type="date"
                value={docDate}
                disabled={formLocked}
                onChange={(event) => {
                  clearLastSavedArtifact();
                  setDocDate(event.target.value);
                }}
                className="h-10"
              />
              {/^\d{4}/.test(docDate) && docDate.slice(0, 4) !== String(currentAdYear) ? (
                <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold leading-snug text-red-700">
                  {`⚠️ คำเตือน: วันที่เอกสารที่คุณเลือกอยู่ในปี พ.ศ. ${Number(docDate.slice(0, 4)) + 543} (ไม่ใช่ปี ${currentBeYear}) กรุณาตรวจสอบวันที่ก่อนกดบันทึก!`}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="handwritten-doc-ref">
                อ้างอิงบิลมือ (handwritten_doc_ref)
              </Label>
              <Input
                id="handwritten-doc-ref"
                value={handwrittenDocRef}
                disabled={formLocked}
                placeholder="เช่น เล่มที่ 21 เลขที่ 5"
                onChange={(event) => {
                  clearLastSavedArtifact();
                  setHandwrittenDocRef(event.target.value);
                }}
                className="h-10"
              />
            </div>

            {hideContactPicker ? (
              <div className="space-y-1.5 sm:col-span-2">
                <Label>ลูกค้า</Label>
                <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                  ระบบใช้บัญชีลูกค้ากลาง (One-Time Customer / CPD) อัตโนมัติ
                  — ไม่ต้องค้นหา Contact Master
                </p>
              </div>
            ) : (
              <>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>
                ลูกค้า + ชื่อเล่น{" "}
                {walkInOptional ? (
                  <span className="font-normal text-slate-500">(ไม่บังคับ)</span>
                ) : (
                  "(contact_id)"
                )}
              </Label>
              <div className="flex gap-2">
                <div className="min-w-0 flex-1">
                  <CustomerCombobox
                    options={customerOptions}
                    value={contactId}
                    onChange={handleCustomerChange}
                    disabled={formLocked || customerOptions.length === 0}
                    onNicknameChange={(id, nickname) => {
                      setCustomerOptions((current) =>
                        current.map((row) =>
                          row.id === id ? { ...row, nickname } : row,
                        ),
                      );
                    }}
                  />
                </div>
                <QuickEditContactButton
                  contactId={contactId}
                  disabled={formLocked}
                  onSaved={handleContactMasterSaved}
                />
              </div>
            </div>
            {availableDeposits.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 sm:col-span-2">
                <p>💰 ลูกค้ารายนี้มีเงินมัดจำรับล่วงหน้าคงเหลือ {formatMoney(availableDeposits.reduce((sum, row) => sum + row.available_amount, 0))} ฿ ({availableDeposits.map((row) => row.doc_no).join(", ")})</p>
                {docType !== "SO" && docType !== "QT" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs">ลูกค้ามีใบกำกับภาษีมัดจำรับล่วงหน้าแล้ว แนะนำให้ออกเป็นใบสั่งขาย (SO) เพื่อดึงมัดจำมาหักยอดก่อนออกใบกำกับภาษี (ป้องกันเสียภาษีขายซ้ำ)</p>
                    <Button type="button" variant="outline" className="h-8" onClick={() => handleDocTypeChange("SO")}>สลับเป็นใบสั่งขาย (SO)</Button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {availableDeposits.map((row) => (
                      <label key={row.id} className="flex flex-wrap items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={pickedDeposits[row.id] != null}
                          onChange={(event) => {
                            setPickedDeposits((current) => {
                              const next = { ...current };
                              if (event.target.checked) next[row.id] = row.available_amount.toFixed(2);
                              else delete next[row.id];
                              return next;
                            });
                          }}
                        />
                        [✓] นำมาหักในใบสั่งขายนี้ทันทีเมื่อกดออกบิล · {row.doc_no} คงเหลือ {formatMoney(row.available_amount)} ฿
                        <Input
                          className="h-8 w-28"
                          inputMode="decimal"
                          value={pickedDeposits[row.id] ?? ""}
                          disabled={pickedDeposits[row.id] == null}
                          onChange={(event) => setPickedDeposits((current) => ({ ...current, [row.id]: event.target.value }))}
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label>ผู้ติดต่อ (contact_person_id)</Label>
              <ContactPersonCombobox
                options={contactPersons}
                value={contactPersonId}
                onChange={handleContactPersonChange}
                disabled={formLocked || !contactId}
                isLoading={isPersonsLoading}
                placeholder={
                  !contactId
                    ? "เลือกลูกค้าก่อน..."
                    : "ค้นหาและเลือกผู้ติดต่อ..."
                }
                emptyMessage={
                  contactId
                    ? "ลูกค้ารายนี้ยังไม่มีผู้ติดต่อ"
                    : "เลือกลูกค้าก่อน"
                }
              />
            </div>
              </>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="sales-notes">
                หมายเหตุ / ชื่องาน (notes)
              </Label>
              <Input
                id="sales-notes"
                value={notes}
                disabled={formLocked}
                placeholder="เช่น งานสกรีนเสื้อโปโล / PO-2569-010"
                onChange={(event) => {
                  clearLastSavedArtifact();
                  setNotes(event.target.value);
                }}
                className="h-10"
              />
            </div>

            <SalesChannelFields
              section="details"
              value={salesChannelFields}
              onChange={applySalesChannel}
              disabled={formLocked}
              docType={docType}
              contactName={selectedCustomerName}
              platformClassName="sm:col-span-4"
            />
          </form>
        </CardContent>
        </>
        ) : null}
      </Card>

      {needsProductionMockup ? (
        <SalesMockupCard
          url={mockupUrl}
          disabled={formLocked}
          onChange={(nextUrl) => {
            clearLastSavedArtifact();
            setMockupUrl(nextUrl);
          }}
        />
      ) : null}

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">ค้นหารุ่นสินค้าลงบิล</CardTitle>
          <CardDescription>
            Model-First — ค้นหารุ่น แล้วเลือกสี/ไซส์/จำนวนจาก Matrix (รวม = จำนวน ×
            ราคา/หน่วย)
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ModelMatrixPicker
            disabled={formLocked}
            onAddBundleLines={handleAddBundleLines}
            onAddToBill={handleAddToBill}
          />
          <p className="mt-2 text-[11px] text-slate-500">
            เพิ่มจาก Matrix หรือแถวบริการ แล้วปรับราคา/จำนวนในตารางได้ — ปุ่มหลักออกเลขบิลทันที ปุ่มร่างไว้พักบิล
          </p>
        </CardContent>
      </Card>

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-base">รายการสินค้า</CardTitle>
            <CardDescription>
              {lineItems.length > 0
                ? `${lineItems.length} รายการ · รวม ${formatMoney(linesSubtotal)} ฿`
                : "เลือกรุ่นสินค้าจาก Model Matrix เพื่อเพิ่มลงบิล"}
            </CardDescription>
            <GoodsQtyBadge rows={lineItems} className="mt-2" />
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={formLocked}
            onClick={addServiceLine}
            className="h-9 shrink-0"
          >
            + เพิ่มรายการบริการ / ค่าสกรีน / ค่าปัก / กำหนดเอง
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-slate-50/80 hover:bg-slate-50/80">
                  {ITEM_COLUMNS.map((heading) => (
                    <TableHead
                      key={heading || "actions"}
                      className="px-4 text-xs font-semibold text-slate-500"
                    >
                      {heading}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {lineItems.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={ITEM_COLUMNS.length}
                      className="px-4 py-12 text-center text-sm text-slate-400"
                    >
                      ยังไม่มีรายการสินค้า
                    </TableCell>
                  </TableRow>
                ) : (
                  lineItems.map((row, index) => (
                    <TableRow key={row.key}>
                      <TableCell className="px-3">
                        <LineItemProductThumb
                          imageUrl={row.image_url}
                          alt={row.sku}
                        />
                      </TableCell>
                      <TableCell className="px-4 text-xs tabular-nums text-slate-500">
                        {index + 1}
                      </TableCell>
                      <TableCell className="px-4 font-mono text-xs font-semibold text-slate-800">
                        {row.sku}
                      </TableCell>
                      <TableCell className="max-w-[16rem] px-4 text-sm text-slate-700">
                        {row.is_bundle_header ? (
                          <BundleLineDetails
                            description={row.description}
                            components={row.bundle_components}
                          />
                        ) : row.product_id ? (
                          <span className="line-clamp-2">{row.description}</span>
                        ) : (
                          <Input
                            value={row.description}
                            disabled={formLocked}
                            placeholder="รายละเอียดบริการ"
                            onChange={(event) =>
                              updateLineText(row.key, "description", event.target.value)
                            }
                            className="h-8"
                            aria-label="รายละเอียดรายการบริการ"
                          />
                        )}
                        {row.product_id ? (
                          <span className="mt-0.5 block text-[10px] text-slate-400">
                            ต้นทุน snapshot {formatMoney(row.cost_price)} ฿
                          </span>
                        ) : null}
                        {row.is_service_item ? (
                          <ServiceLineShortcuts
                            disabled={formLocked}
                            includedActive={
                              row.unit_price === 0 && row.discount_text.trim() !== "100%"
                            }
                            freeActive={row.discount_text.trim() === "100%"}
                            onIncludeInGarment={() => includeServiceInGarment(row.key)}
                            onFreeGift={() => giftServiceLine(row.key)}
                          />
                        ) : null}
                      </TableCell>
                      <TableCell className="px-4">
                        {row.is_bundle_header ? (
                          <span className="text-sm tabular-nums text-slate-800">{row.qty}</span>
                        ) : (
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            value={row.qty}
                            disabled={formLocked}
                            onChange={(event) =>
                              updateLineQty(row.key, event.target.value)
                            }
                            className="h-8 w-20 tabular-nums"
                            aria-label={`จำนวน ${row.sku}`}
                          />
                        )}
                      </TableCell>
                      <TableCell className="px-4 text-xs text-slate-600">
                        {row.product_id || row.is_bundle_header ? (
                          row.uom_used
                        ) : (
                          <Input
                            value={row.uom_used}
                            disabled={formLocked}
                            onChange={(event) =>
                              updateLineText(row.key, "uom_used", event.target.value)
                            }
                            className="h-8 w-20"
                            aria-label="หน่วยรายการบริการ"
                          />
                        )}
                      </TableCell>
                      <TableCell className="px-4">
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={row.unit_price}
                          disabled={formLocked}
                          onChange={(event) =>
                            updateLineUnitPrice(row.key, event.target.value)
                          }
                          className="h-8 w-28 text-right tabular-nums"
                          aria-label={`ราคาต่อหน่วย ${row.sku}`}
                        />
                      </TableCell>
                      <TableCell className="px-4 text-right text-xs tabular-nums text-slate-500">
                        {row.discount_amount > 0
                          ? formatMoney(row.discount_amount)
                          : "—"}
                      </TableCell>
                      <TableCell className="px-4 text-right text-sm font-semibold tabular-nums text-slate-900">
                        {formatMoney(row.line_total)}
                        {row.discount_text.trim() === "100%" ? (
                          <span className="mt-0.5 block text-[10px] font-semibold text-emerald-700">
                            ส่วนลด 100% (-{formatMoney(row.discount_amount)} ฿)
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="px-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`ลบ ${row.sku}`}
                          disabled={formLocked}
                          onClick={() => removeLine(row.key)}
                          className="size-8 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">สรุปยอดเงิน</CardTitle>
          <CardDescription>
            ส่วนลดท้ายบิล + VAT คำนวณแบบ Real-time ตามประเภทภาษี
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="vat-type">ประเภท VAT (vat_type)</Label>
                <select
                  id="vat-type"
                  value={vatType}
                  disabled={formLocked}
                  onChange={(event) => {
                    clearLastSavedArtifact();
                    setVatType(event.target.value as VatCalculationType);
                  }}
                  className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60"
                >
                  {VAT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bill-discount">
                  ส่วนลดท้ายบิล (เช่น 10% หรือ 500)
                </Label>
                <Input
                  id="bill-discount"
                  value={discountText}
                  disabled={formLocked}
                  placeholder="ว่าง = ไม่มีส่วนลด"
                  onChange={(event) => {
                    clearLastSavedArtifact();
                    setDiscountText(event.target.value);
                  }}
                  className="h-10"
                />
                <p className="text-[11px] text-slate-400">
                  ใส่ % สำหรับเปอร์เซ็นต์ หรือตัวเลขล้วนสำหรับจำนวนเงินบาท
                </p>
              </div>
              <SalesShippingFields
                fee={shippingFee}
                method={shippingMethod}
                disabled={formLocked}
                onFeeChange={(value) => {
                  clearLastSavedArtifact();
                  setShippingFee(value);
                  setLineItems((current) => syncShippingLineItems(current, value));
                }}
                onMethodChange={(value) => {
                  clearLastSavedArtifact();
                  setShippingMethod(value);
                }}
              />
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4">
              <dl className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">ยอดรวมสินค้า (Subtotal)</dt>
                  <dd className="font-medium tabular-nums text-slate-800">
                    {formatMoney(billSummary.total_amount)} ฿
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">
                    ส่วนลดท้ายบิล
                    {discountText.trim() ? (
                      <span className="ml-1 text-[11px] text-slate-400">
                        ({discountText.trim()})
                      </span>
                    ) : null}
                  </dt>
                  <dd className="font-medium tabular-nums text-red-600">
                    −{formatMoney(billSummary.discount_amount)} ฿
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-2.5">
                  <dt className="text-slate-600">
                    ยอดสินค้าก่อนภาษี (Net Before VAT)
                  </dt>
                  <dd className="font-semibold tabular-nums text-slate-900">
                    {formatMoney(billSummary.net_before_vat)} ฿
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">
                    ภาษีมูลค่าเพิ่ม {DEFAULT_VAT_RATE}%
                    <span className="ml-1 text-[10px] uppercase text-slate-400">
                      {vatType}
                    </span>
                  </dt>
                  <dd className="font-medium tabular-nums text-slate-800">
                    {formatMoney(billSummary.vat_amount)} ฿
                  </dd>
                </div>
                {billSummary.shipping_fee > 0 ? (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-600">
                      ค่าขนส่ง (ไม่คิด VAT / เบิกตามจริง)
                    </dt>
                    <dd className="font-semibold tabular-nums text-slate-900">
                      +{formatMoney(billSummary.shipping_fee)} ฿
                    </dd>
                  </div>
                ) : null}
                {(docType === "SO" || docType === "QT") && Object.values(pickedDeposits).some((value) => Number(value) > 0) ? (
                  <>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-slate-600">หักเงินมัดจำที่เลือก</dt>
                      <dd className="font-semibold tabular-nums text-amber-800">−{formatMoney(Object.values(pickedDeposits).reduce((sum, value) => sum + (Number(value) > 0 ? Number(value) : 0), 0))} ฿</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-slate-700">ยอดสุทธิคงค้างแจ้งลูกค้า</dt>
                      <dd className="font-bold tabular-nums text-slate-900">{formatMoney(Math.max(0, billSummary.grand_total - Object.values(pickedDeposits).reduce((sum, value) => sum + (Number(value) > 0 ? Number(value) : 0), 0)))} ฿</dd>
                    </div>
                  </>
                ) : null}
                <div className="flex items-center justify-between gap-3 border-t border-slate-300 pt-3">
                  <dt className="text-base font-bold text-slate-900">
                    ยอดสุทธิ (Grand Total)
                  </dt>
                  <dd className="text-lg font-bold tabular-nums text-blue-700">
                    {formatMoney(billSummary.grand_total)} ฿
                  </dd>
                </div>
              </dl>
              <GoodsQtyBadge rows={lineItems} className="mt-3" />
              {salesChannelFields.sales_channel === "SHOPEE" ||
              salesChannelFields.sales_channel === "LAZADA" ? (
                <div className="mt-4 space-y-1.5">
                  <Label htmlFor="platform-fee">
                    ค่าธรรมเนียม Shopee/Lazada หัก ณ ที่จ่าย (บาท)
                  </Label>
                  <Input
                    id="platform-fee"
                    inputMode="decimal"
                    value={platformFee}
                    disabled={formLocked}
                    onChange={(event) => {
                      clearLastSavedArtifact();
                      setPlatformFee(event.target.value);
                    }}
                    className="h-10"
                  />
                  <p className="text-xs leading-snug text-slate-600">
                    {`ยอดใบกำกับภาษี (ABB): ${billSummary.grand_total.toFixed(2)} ฿ − ค่าธรรมเนียมแพลตฟอร์ม: ${Math.max(0, Number(platformFee) || 0).toFixed(2)} ฿ = เงินเข้ากระเป๋าสุทธิ: ${Math.max(0, billSummary.grand_total - Math.max(0, Number(platformFee) || 0)).toFixed(2)} ฿`}
                  </p>
                </div>
              ) : null}
              {docType === "ABB" || docType === "CS_TAX" ? (
                <div className="mt-4">
                  <CashReceiptPaymentBox
                    channel={paymentChannel}
                    bankAccountId={bankAccountId}
                    accounts={bankAccounts}
                    referenceNo={slipReferenceNo}
                    slipUrl={slipUrl}
                    disabled={formLocked}
                    onChannelChange={(next, accountId) => {
                      setPaymentChannel(next);
                      setBankAccountId(accountId);
                    }}
                    onReferenceChange={setSlipReferenceNo}
                    onSlipUrlChange={setSlipUrl}
                  />
                </div>
              ) : null}
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  disabled={saveDisabled}
                  className="h-10 w-auto gap-2 bg-blue-800 px-5 text-white hover:bg-blue-900"
                  onClick={() => handleCreateDraft(true)}
                >
                  {formLocked
                    ? "กำลังบันทึก..."
                    : "✅ บันทึกและออกบิลขายทันที"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saveDisabled}
                  className="h-10 w-auto gap-2 px-5"
                  onClick={() => handleCreateDraft(false)}
                >
                  <FilePlus2 className="size-4" />
                  {formLocked ? "กำลังบันทึก..." : "บันทึกร่าง"}
                </Button>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
      <MobilePosDraftQueueDrawer
        open={mobilePosQueueOpen}
        onOpenChange={setMobilePosQueueOpen}
        onQueueChanged={setMobilePosQueue}
      />
    </div>
  );
}
