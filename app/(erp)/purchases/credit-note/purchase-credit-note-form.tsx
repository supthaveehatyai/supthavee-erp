"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  getPurchaseBillCreditContext,
  getPurchaseVendor,
  listVendorApTaxBills,
  savePurchaseCreditNote,
  searchPurchaseVendors,
  searchVendorProductsForCreditNote,
  uploadPurchaseCreditNoteFile,
} from "@/lib/actions/purchase-credit-note";
import {
  computePurchaseCreditNoteSnapshot,
  roundCn2,
  type PurchaseCnVatMode,
  type PurchaseVendorBillSummary,
  type PurchaseVendorHit,
  type SourcePurchaseBillContext,
  type SourcePurchaseBillItem,
  type VendorProductCreditSearchHit,
} from "@/lib/system/pure/purchase-credit-note-math";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type VatMode = PurchaseCnVatMode;

type Line = {
  key: string;
  sourceItemId: string;
  productId: string;
  sku: string;
  vendorSku: string;
  description: string;
  qty: string;
  maxQty: number | null;
  uom: string;
  unitPrice: string;
  discountText: string;
};

const VAT_OPTIONS: { value: VatMode; label: string }[] = [
  { value: "EXCLUSIVE", label: "แยก VAT 7% (Exclusive)" },
  { value: "INCLUSIVE", label: "รวม VAT 7% (Inclusive)" },
  { value: "NONE", label: "ไม่คิด VAT (Non-VAT)" },
];

function money(value: number): string {
  return value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function blankLine(): Line {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceItemId: "",
    productId: "",
    sku: "",
    vendorSku: "",
    description: "",
    qty: "1",
    maxQty: null,
    uom: "ตัว",
    unitPrice: "",
    discountText: "",
  };
}

function scaleDiscountTextForQty(
  discountText: string,
  purchasedQty: number,
  useQty: number,
): string {
  const text = discountText.trim();
  if (!text || text.includes("%") || purchasedQty <= 0 || useQty === purchasedQty) {
    return text;
  }
  const amount = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return text;
  return roundCn2((amount * useQty) / purchasedQty).toFixed(2);
}

function sourceItemMatchesFilter(item: SourcePurchaseBillItem, keyword: string): boolean {
  const q = keyword.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    item.vendor_sku,
    item.brand_model_code,
    item.sku,
    item.description,
    item.uom,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function lineFromSourceItem(item: SourcePurchaseBillItem): Line {
  const useQty = item.remaining_qty > 0 ? item.remaining_qty : 1;
  const vendorSku = item.vendor_sku ?? "";
  const description =
    vendorSku && !item.description.includes(vendorSku)
      ? `${vendorSku} ${item.description}`
      : item.description;
  return {
    ...blankLine(),
    sourceItemId: item.source_item_id,
    productId: item.product_id ?? "",
    sku: item.sku ?? "",
    vendorSku,
    description,
    qty: String(useQty),
    maxQty: item.remaining_qty,
    uom: item.uom,
    unitPrice: item.unit_price.toFixed(2),
    discountText: scaleDiscountTextForQty(item.discount_text, item.purchased_qty, useQty),
  };
}

export function PurchaseCreditNoteForm({
  initialVendorId = "",
  initialRefId = "",
}: {
  initialVendorId?: string;
  initialRefId?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [vendorQuery, setVendorQuery] = useState("");
  const [vendors, setVendors] = useState<PurchaseVendorHit[]>([]);
  const [vendor, setVendor] = useState<PurchaseVendorHit | null>(null);
  const [bills, setBills] = useState<PurchaseVendorBillSummary[]>([]);
  const [billFilter, setBillFilter] = useState("");
  const [refId, setRefId] = useState(initialRefId);
  const [sourceContext, setSourceContext] = useState<SourcePurchaseBillContext | null>(null);
  const [sourceItemFilter, setSourceItemFilter] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [docDate, setDocDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reportMonth, setReportMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [reportMonthTouched, setReportMonthTouched] = useState(false);
  const [vendorInvoiceNo, setVendorInvoiceNo] = useState("");
  const [returnStock, setReturnStock] = useState(true);
  const [vatType, setVatType] = useState<VatMode>("EXCLUSIVE");
  const [manualVatInput, setManualVatInput] = useState("");
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [file, setFile] = useState<File | null>(null);
  const [productQuery, setProductQuery] = useState("");
  const [productHits, setProductHits] = useState<VendorProductCreditSearchHit[]>([]);

  useEffect(() => {
    if (!reportMonthTouched) {
      setReportMonth(docDate.slice(0, 7));
    }
  }, [docDate, reportMonthTouched]);

  useEffect(() => {
    if (!initialVendorId) return;
    let cancelled = false;
    void getPurchaseVendor(initialVendorId).then((result) => {
      if (cancelled || !result.data) return;
      setVendor(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [initialVendorId]);

  useEffect(() => {
    if (!vendor) {
      setBills([]);
      return;
    }
    let cancelled = false;
    void listVendorApTaxBills(vendor.id).then((result) => {
      if (cancelled) return;
      setBills(result.data);
      if (result.error) toast.error(result.error);
      const linked = result.data.find((row) => row.id === initialRefId);
      if (linked) {
        setRefId(linked.id);
        const invNo = linked.tax_invoice_no || linked.reference_no;
        if (invNo) {
          setVendorInvoiceNo((current) => current || `${invNo} ลงวันที่ ${linked.doc_date}`);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [vendor, initialRefId]);

  useEffect(() => {
    if (!refId) {
      setSourceContext(null);
      setSourceItemFilter("");
      return;
    }
    let cancelled = false;
    void getPurchaseBillCreditContext(refId).then((result) => {
      if (cancelled) return;
      if (result.error) {
        toast.error(result.error);
        setSourceContext(null);
        return;
      }
      const ctx = result.data;
      setSourceContext(ctx);
      if (!ctx) return;
      setVatType(ctx.vat_type);
      setVendorInvoiceNo(
        `${ctx.tax_invoice_no || ctx.reference_no || ctx.doc_no} ลงวันที่ ${ctx.doc_date}`,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [refId]);

  const filteredBills = useMemo(() => {
    const q = billFilter.trim().toLowerCase();
    if (!q) return bills;
    return bills.filter((bill) => {
      const haystack = [bill.doc_no, bill.reference_no, bill.tax_invoice_no]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [bills, billFilter]);

  const filteredSourceItems = useMemo(() => {
    if (!sourceContext) return [];
    return sourceContext.items.filter((item) => sourceItemMatchesFilter(item, sourceItemFilter));
  }, [sourceContext, sourceItemFilter]);

  const selectedSourceIds = useMemo(
    () => new Set(lines.map((line) => line.sourceItemId).filter(Boolean)),
    [lines],
  );

  const manualVatOverride = useMemo(() => {
    const raw = manualVatInput.trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }, [manualVatInput]);

  const snapshot = useMemo(() => {
    return computePurchaseCreditNoteSnapshot({
      lines: lines.map((line) => ({
        qty: Number(line.qty),
        unitPrice: Number(line.unitPrice),
        discountText: line.discountText,
      })),
      vatType,
      manualVatOverride,
      sourcePreVatBase: sourceContext?.net_before_vat ?? null,
    });
  }, [lines, vatType, manualVatOverride, sourceContext]);

  function patchLine(key: string, patch: Partial<Line>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function onSearchVendors() {
    startTransition(async () => {
      const result = await searchPurchaseVendors(vendorQuery);
      if (result.error) toast.error(result.error);
      setVendors(result.data);
    });
  }

  function onSearchProducts() {
    startTransition(async () => {
      const result = await searchVendorProductsForCreditNote(vendor?.id ?? null, productQuery);
      if (result.error) toast.error(result.error);
      setProductHits(result.data);
    });
  }

  function addProduct(hit: VendorProductCreditSearchHit) {
    setLines((current) => {
      const empty = current.find((line) => !line.productId && !line.description);
      const next = {
        sourceItemId: "",
        productId: hit.id,
        sku: hit.sku,
        vendorSku: hit.vendor_sku ?? "",
        description:
          hit.vendor_sku && !hit.name.includes(hit.vendor_sku)
            ? `${hit.vendor_sku} ${hit.name}`
            : hit.name,
        uom: hit.base_uom || "ตัว",
        unitPrice: hit.suggested_unit_price.toFixed(2),
        discountText: hit.suggested_discount_text,
        maxQty: null,
      };
      if (empty) return current.map((line) => (line.key === empty.key ? { ...line, ...next } : line));
      return [...current, { ...blankLine(), ...next }];
    });
    setProductHits([]);
    setProductQuery("");
  }

  function insertSourceItem(item: SourcePurchaseBillItem) {
    const next = lineFromSourceItem(item);
    setLines((current) => {
      const existing = current.find((line) => line.sourceItemId === item.source_item_id);
      if (existing) {
        return current.map((line) => (line.key === existing.key ? { ...line, ...next, key: line.key } : line));
      }
      const empty = current.find((line) => !line.productId && !line.description);
      if (empty) {
        return current.map((line) => (line.key === empty.key ? { ...next, key: line.key } : line));
      }
      return [...current, next];
    });
  }

  function hydrateRemainingBill() {
    if (!sourceContext) return;
    const remaining = sourceContext.items.filter((item) =>
      returnStock ? item.remaining_qty > 0 : item.purchased_qty > 0,
    );
    if (remaining.length === 0) {
      toast.error("บิลนี้ไม่มียอดคงเหลือที่คืนได้");
      return;
    }
    setLines(remaining.map((item) => lineFromSourceItem(item)));
  }

  function deleteLine(key: string) {
    setLines((current) => {
      if (current.length <= 1) return [blankLine()];
      return current.filter((line) => line.key !== key);
    });
  }

  function onSave() {
    if (!vendor) {
      toast.error("กรุณาเลือกผู้ขาย");
      return;
    }
    startTransition(async () => {
      const saved = await savePurchaseCreditNote({
        contact_id: vendor.id,
        reference_no: referenceNo,
        doc_date: docDate,
        vat_reporting_date: reportMonth,
        ref_document_id: refId || null,
        vendor_ref_invoice_no: vendorInvoiceNo || null,
        return_stock_flag: returnStock,
        vat_type: vatType,
        manual_vat_amount: manualVatOverride,
        lines: lines.map((line) => ({
          product_id: line.productId || null,
          description: line.description,
          qty: Number(line.qty),
          uom: line.uom,
          unit_price: Number(line.unitPrice),
          discount_text: line.discountText,
          source_item_id: line.sourceItemId || null,
        })),
      });
      if (saved.error || !saved.data) {
        toast.error(saved.error ?? "บันทึกใบลดหนี้ซื้อไม่สำเร็จ");
        return;
      }
      if (file) {
        const body = new FormData();
        body.set("document_id", saved.data.id);
        body.set("file", file);
        const uploaded = await uploadPurchaseCreditNoteFile(body);
        if (!uploaded.success) toast.error(uploaded.error ?? "บันทึกแล้ว แต่อัปโหลดไฟล์ไม่สำเร็จ");
      }
      toast.success(`บันทึกใบลดหนี้ซื้อ ${saved.data.doc_no} แล้ว`);
      router.push(`/purchases/${encodeURIComponent(saved.data.doc_no)}`);
      router.refresh();
    });
  }

  return (
    <div className="space-y-5">
      <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label>ผู้ขาย (Vendor)</Label>
          <div className="flex gap-2">
            <Input
              value={vendor ? vendor.company_name : vendorQuery}
              placeholder="ค้นหาชื่อผู้ขาย"
              onChange={(event) => {
                setVendor(null);
                setVendorQuery(event.target.value);
              }}
            />
            <Button type="button" variant="outline" disabled={pending} onClick={onSearchVendors}>
              ค้นหา
            </Button>
          </div>
          {vendors.length > 0 && !vendor ? (
            <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200">
              {vendors.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50"
                  onClick={() => {
                    setVendor(row);
                    setVendors([]);
                  }}
                >
                  {row.company_name}
                  {row.tax_id ? ` · ${row.tax_id}` : ""}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcn-ref">เลขที่ใบลดหนี้ของผู้ขาย</Label>
          <Input id="pcn-ref" value={referenceNo} placeholder="SR6910008" onChange={(event) => setReferenceNo(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcn-date">วันที่ออกใบลดหนี้</Label>
          <Input id="pcn-date" type="date" value={docDate} onChange={(event) => setDocDate(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcn-month">งวดเดือนที่ยื่นภาษีซื้อ ภ.พ.30</Label>
          <Input
            id="pcn-month"
            type="month"
            value={reportMonth}
            onChange={(event) => {
              setReportMonthTouched(true);
              setReportMonth(event.target.value);
            }}
          />
          {reportMonth !== docDate.slice(0, 7) ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
                ยื่นภาษีซื้อข้ามเดือน: เอกสารเดือน {docDate.slice(0, 7)} → นำส่ง ภ.พ.30 งวด {reportMonth}
              </span>
              <button
                type="button"
                className="text-xs font-medium text-blue-800 underline"
                onClick={() => {
                  setReportMonthTouched(false);
                  setReportMonth(docDate.slice(0, 7));
                }}
              >
                ซิงก์ตามวันเอกสาร
              </button>
            </div>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcn-bill">อ้างถึงบิลซื้อ APT ในระบบ</Label>
          <Input
            value={billFilter}
            placeholder="พิมพ์กรองเลขใบกำกับ เช่น IV6910000456 หรือเลข APT..."
            onChange={(event) => setBillFilter(event.target.value)}
          />
          <select
            id="pcn-bill"
            value={refId}
            onChange={(event) => {
              const next = event.target.value;
              setRefId(next);
              const bill = bills.find((row) => row.id === next);
              const invNo = bill?.tax_invoice_no || bill?.reference_no;
              if (bill && invNo) {
                setVendorInvoiceNo(`${invNo} ลงวันที่ ${bill.doc_date}`);
              }
            }}
            className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm"
          >
            <option value="">ไม่ผูกบิลในระบบ</option>
            {filteredBills.map((bill) => {
              const invNo = bill.tax_invoice_no || bill.reference_no;
              return (
                <option key={bill.id} value={bill.id}>
                  {bill.doc_no}
                  {invNo ? ` · Ref: ${invNo}` : ""} · {bill.doc_date} · {money(bill.grand_total)} ฿
                  {bill.payment_status === "PAID" ? " [ชำระแล้ว]" : ""}
                </option>
              );
            })}
          </select>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="pcn-vendor-invoice">เลขใบกำกับภาษีเดิมของผู้ขาย</Label>
          <Input
            id="pcn-vendor-invoice"
            value={vendorInvoiceNo}
            placeholder="IV6910000456 ลงวันที่ 14/10/69"
            onChange={(event) => setVendorInvoiceNo(event.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-800 sm:col-span-2">
          <input
            type="checkbox"
            checked={returnStock}
            onChange={(event) => setReturnStock(event.target.checked)}
          />
          คืนสต็อกสินค้าจริงให้ผู้ขาย (ตัดสต็อกออก)
        </label>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="pcn-file">ไฟล์ PDF/รูปภาพใบลดหนี้</Label>
          <Input
            id="pcn-file"
            type="file"
            accept="application/pdf,image/*"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </div>
      </section>

      {sourceContext ? (
        <section className="space-y-3 rounded-2xl border border-blue-100 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                รายการสินค้าจากบิลต้นทาง {sourceContext.doc_no}
              </h2>
              <p className="text-xs text-slate-500">
                {sourceContext.tax_invoice_no || sourceContext.reference_no || sourceContext.doc_no} ·{" "}
                {sourceContext.doc_date} · VAT {sourceContext.vat_type}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={hydrateRemainingBill}>
                ดึงทั้งบิล (เฉพาะยอดคงเหลือคืนได้)
              </Button>
              <Button type="button" variant="outline" onClick={() => setLines([blankLine()])}>
                ล้างตารางรายการคืน
              </Button>
            </div>
          </div>
          {sourceContext.existing_credit_notes.length > 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              บิลนี้เคยออกใบลดหนี้แล้ว:{" "}
              {sourceContext.existing_credit_notes
                .map(
                  (note) =>
                    `${note.doc_no}${note.reference_no ? ` (${note.reference_no})` : ""} ${money(note.grand_total)} ฿`,
                )
                .join(" · ")}
            </div>
          ) : null}
          {sourceContext.payment_status === "PAID" ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              บิลต้นทางนี้ชำระแล้ว กรุณาตรวจสอบยอดลดหนี้กับเจ้าหนี้ก่อนบันทึก
            </div>
          ) : null}
          <Input
            value={sourceItemFilter}
            placeholder="กรองรหัสผู้ขาย / ชื่อ / ไซส์ / SKU ในบิลนี้ เช่น 26089 หรือ 5L"
            onChange={(event) => setSourceItemFilter(event.target.value)}
          />
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {filteredSourceItems.map((item) => {
              const selected = selectedSourceIds.has(item.source_item_id);
              const disabled = returnStock && item.remaining_qty <= 0;
              const vendorBadge = item.vendor_sku || item.brand_model_code;
              return (
                <div
                  key={item.source_item_id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {vendorBadge ? (
                        <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800">
                          {vendorBadge}
                        </span>
                      ) : null}
                      {item.sku ? (
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                          SKU {item.sku}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm font-medium text-slate-800">{item.description}</p>
                    <p className="text-xs text-slate-600">
                      ซื้อเดิม {item.purchased_qty} {item.uom} · เคยลดหนี้แล้ว {item.credited_qty} ·{" "}
                      <span className="font-semibold text-slate-900">
                        คงเหลือคืนได้ {item.remaining_qty} {item.uom}
                      </span>
                    </p>
                    <p className="text-xs text-slate-500">
                      ราคา/หน่วย {money(item.unit_price)} · ส่วนลดเดิม {item.discount_text || "—"}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => insertSourceItem(item)}
                  >
                    {selected ? "เลือกแล้ว ✓" : "เลือกคืนรายการนี้"}
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1.5">
            <Label>ประเภท VAT</Label>
            <div className="flex flex-wrap gap-1.5">
              {VAT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setVatType(option.value)}
                  className={
                    vatType === option.value
                      ? "rounded-lg bg-blue-800 px-3 py-1.5 text-xs font-semibold text-white"
                      : "rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex min-w-[240px] gap-2">
            <Input
              value={productQuery}
              placeholder="ค้นหา SKU / ชื่อสินค้า"
              onChange={(event) => setProductQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onSearchProducts();
                }
              }}
            />
            <Button type="button" variant="outline" disabled={pending} onClick={onSearchProducts}>
              เพิ่ม SKU
            </Button>
          </div>
        </div>
        {productHits.length > 0 ? (
          <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200">
            {productHits.map((hit) => (
              <button
                key={hit.id}
                type="button"
                className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50"
                onClick={() => addProduct(hit)}
              >
                {hit.vendor_sku ? `${hit.vendor_sku} · ` : ""}
                {hit.sku} · {hit.name} · {money(hit.suggested_unit_price)}
                {hit.suggested_discount_text ? ` · ${hit.suggested_discount_text}` : ""}
              </button>
            ))}
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="px-2 py-2">รายการ</th>
                <th className="px-2 py-2">จำนวน</th>
                <th className="px-2 py-2">หน่วย</th>
                <th className="px-2 py-2">ราคา/หน่วย</th>
                <th className="px-2 py-2">ส่วนลด</th>
                <th className="px-2 py-2 text-right">หลังหักส่วนลด</th>
                <th className="px-2 py-2 text-right">VAT</th>
                <th className="px-2 py-2 text-right">ยอดลดหนี้</th>
                <th className="px-2 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, index) => {
                const row = snapshot.lines[index];
                const qtyNumber = Number(line.qty);
                const overMax =
                  line.maxQty != null && returnStock && Number.isFinite(qtyNumber) && qtyNumber > line.maxQty;
                return (
                  <tr key={line.key} className="border-t border-slate-100 align-top">
                    <td className="px-2 py-2">
                      <Input
                        value={line.description}
                        placeholder="รายละเอียดสินค้า"
                        onChange={(event) => patchLine(line.key, { description: event.target.value })}
                      />
                      {line.productId ? (
                        <span className="mt-1 inline-flex rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
                          SKU: {line.sku}
                        </span>
                      ) : returnStock ? (
                        <span className="mt-1 inline-flex rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                          ยังไม่ผูก SKU (ต้องผูก SKU เพื่อตัดสต็อกออก)
                        </span>
                      ) : line.sku ? (
                        <p className="mt-1 text-xs text-slate-500">{line.sku}</p>
                      ) : null}
                    </td>
                    <td className="px-2 py-2">
                      <Input value={line.qty} onChange={(event) => patchLine(line.key, { qty: event.target.value })} />
                      {line.maxQty != null && returnStock ? (
                        <p className={`mt-1 text-xs ${overMax ? "font-semibold text-red-600" : "text-slate-500"}`}>
                          คืนได้สูงสุด {line.maxQty}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-2 py-2">
                      <Input value={line.uom} onChange={(event) => patchLine(line.key, { uom: event.target.value })} />
                    </td>
                    <td className="px-2 py-2">
                      <Input
                        value={line.unitPrice}
                        onChange={(event) => patchLine(line.key, { unitPrice: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-2">
                      <Input
                        value={line.discountText}
                        placeholder="40% หรือ 714.75"
                        onChange={(event) => patchLine(line.key, { discountText: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(row?.net ?? 0)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(row?.autoLineVat ?? 0)}</td>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums">
                      {money(row?.autoLineGrand ?? 0)}
                    </td>
                    <td className="px-2 py-2">
                      <Button type="button" variant="outline" onClick={() => deleteLine(line.key)}>
                        ลบ
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Button type="button" variant="outline" onClick={() => setLines((current) => [...current, blankLine()])}>
          เพิ่มรายการ
        </Button>
        {sourceContext ? (
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-800">
            <p>1. มูลค่าสินค้า/บริการตามใบกำกับภาษีเดิม: {money(snapshot.sourcePreVatBase ?? 0)} ฿</p>
            <p>2. มูลค่าสินค้า/บริการที่ถูกต้อง: {money(snapshot.correctedPreVatBase ?? 0)} ฿</p>
            <p>3. ผลต่าง (มูลค่าลดหนี้หลังหักส่วนลด): {money(snapshot.netBeforeVat)} ฿</p>
            <div className="flex flex-wrap items-center gap-2">
              <p>4. จำนวนภาษีมูลค่าเพิ่ม 7%: {money(snapshot.vatAmount)} ฿</p>
              {vatType !== "NONE" ? (
                <label className="flex items-center gap-1.5 text-xs text-slate-600">
                  ปรับเศษ VAT (±0.05)
                  <Input
                    className="h-8 w-24"
                    value={manualVatInput}
                    placeholder={snapshot.autoVatAmount.toFixed(2)}
                    onChange={(event) => setManualVatInput(event.target.value)}
                  />
                </label>
              ) : null}
            </div>
            <p className="font-semibold">
              5. จำนวนเงินรวมทั้งสิ้น (ยอดลดหนี้สุทธิ): {money(snapshot.grandTotal)} ฿
            </p>
          </div>
        ) : (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-800">
            มูลค่าหลังหักส่วนลด {money(snapshot.goodsNetTotal)} ฿ · VAT {money(snapshot.vatAmount)} ฿ · ยอดลดหนี้สุทธิ{" "}
            <span className="font-semibold">{money(snapshot.grandTotal)} ฿</span>
          </p>
        )}
      </section>

      <div className="flex justify-end">
        <Button type="button" className="bg-blue-800 text-white hover:bg-blue-900" disabled={pending} onClick={onSave}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : null}
          ยืนยันบันทึกใบลดหนี้ซื้อ
        </Button>
      </div>
    </div>
  );
}
