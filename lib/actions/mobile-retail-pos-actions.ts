"use server";

/**
 * Mobile storefront retail POS — Service Role Server Actions only.
 * This file exports async functions only. Never return cost_price to the client.
 */

import { revalidatePath } from "next/cache";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { createDraftDocument, issueDocument } from "@/lib/actions/document-actions";
import {
  getModelMatrixForSale,
  searchProductModels,
} from "@/lib/actions/product.actions";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import {
  calculateDocumentSummary,
  parseBillDiscountAmount,
} from "@/lib/utils/document-summary";
import type {
  MobilePosBootstrap,
  MobilePosDraftQueueItem,
  MobilePosMetaAttachment,
  MobilePosModelCard,
  MobilePosModelDetail,
  MobilePosPendingQueue,
  MobilePosQrAccount,
  MobilePosSkuOption,
  MobilePosTodayBill,
} from "@/types/mobile-retail-pos";

function todayIsoBkk(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toMoney(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0;
  return round2(n);
}

function revalidateMobilePosPaths() {
  revalidatePath("/sales");
  revalidatePath("/sales/create");
  revalidatePath("/sales/mobile-pos");
  revalidatePath("/sales/reconcile");
}

async function loadStaffProfile(userId: string): Promise<{ fullName: string; email: string | null }> {
  const supabase = createSupabaseServerClient();
  const { data } = await supabase
    .from("user_profiles")
    .select("full_name, email")
    .eq("id", userId)
    .maybeSingle();
  const fullName = String(data?.full_name ?? "").trim();
  const email = String(data?.email ?? "").trim() || null;
  return { fullName: fullName || email || "พนักงานขาย", email };
}

function mapQrAccount(row: {
  id: string;
  bank_name?: string | null;
  account_no?: string | null;
  account_name?: string | null;
  qr_image_url?: string | null;
  qr_label?: string | null;
  promptpay_note?: string | null;
}): MobilePosQrAccount {
  return {
    id: row.id,
    bankName: String(row.bank_name ?? "").trim(),
    accountNo: String(row.account_no ?? "").trim(),
    accountName: String(row.account_name ?? "").trim(),
    qrImageUrl: String(row.qr_image_url ?? "").trim() || null,
    qrLabel: String(row.qr_label ?? "").trim() || null,
    promptPayNote: String(row.promptpay_note ?? "").trim() || null,
  };
}

async function loadPrimaryQrAccount(): Promise<MobilePosQrAccount | null> {
  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase
    .from("mst_bank_accounts")
    .select(
      "id, bank_name, account_no, account_name, qr_image_url, qr_label, promptpay_note, is_primary_company, sort_order, is_active",
    )
    .eq("is_active", true)
    .order("is_primary_company", { ascending: false })
    .order("sort_order", { ascending: true });
  if (error || !data?.length) return null;
  const rows = data as Array<{
    id: string;
    bank_name?: string | null;
    account_no?: string | null;
    account_name?: string | null;
    qr_image_url?: string | null;
    qr_label?: string | null;
    promptpay_note?: string | null;
    is_primary_company?: boolean | null;
  }>;
  const withQrPrimary = rows.find(
    (row) => row.is_primary_company === true && String(row.qr_image_url ?? "").trim(),
  );
  const primary = rows.find((row) => row.is_primary_company === true);
  const withQr = rows.find((row) => String(row.qr_image_url ?? "").trim());
  return mapQrAccount(withQrPrimary ?? primary ?? withQr ?? rows[0]);
}

async function loadLatestFinishedModels(): Promise<MobilePosModelCard[]> {
  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase
    .from("product_models")
    .select("id, model_code, name, short_name, image_url, catalog_image_url")
    .eq("is_active", true)
    .eq("status", "ACTIVE")
    .or("is_raw_material.is.null,is_raw_material.eq.false")
    .or("is_service.is.null,is_service.eq.false")
    .order("created_at", { ascending: false })
    .limit(16);
  if (error || !data) return [];
  return (data as Array<{
    id: string;
    model_code: string;
    name: string;
    short_name: string | null;
    image_url: string | null;
    catalog_image_url?: string | null;
  }>).map((row) => ({
    id: row.id,
    modelCode: row.model_code,
    modelName: row.name,
    shortName: row.short_name,
    imageUrl: String(row.catalog_image_url ?? row.image_url ?? "").trim() || null,
  }));
}

function readMeta(attachments: unknown): MobilePosMetaAttachment | null {
  if (!Array.isArray(attachments)) return null;
  for (const item of attachments) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (row.kind !== "MOBILE_POS_META") continue;
    return {
      kind: "MOBILE_POS_META",
      source: "MOBILE_POS",
      staff_user_id: String(row.staff_user_id ?? ""),
      staff_name: String(row.staff_name ?? ""),
      captured_at_iso: String(row.captured_at_iso ?? ""),
      transfer_time_hhmm: String(row.transfer_time_hhmm ?? "").trim() || null,
      slip_amount:
        row.slip_amount == null || row.slip_amount === ""
          ? null
          : toMoney(row.slip_amount),
      sender_bank: String(row.sender_bank ?? "").trim() || null,
      sender_account_masked: String(row.sender_account_masked ?? "").trim() || null,
      sender_name: String(row.sender_name ?? "").trim() || null,
      no_slip_confirmed: row.no_slip_confirmed === true,
    };
  }
  return null;
}

async function loadPendingDraftQtyByProduct(
  productIds: string[],
): Promise<Map<string, number>> {
  const qtyByProduct = new Map<string, number>();
  for (const id of productIds) qtyByProduct.set(id, 0);
  if (productIds.length === 0) return qtyByProduct;

  const supabase = createSupabaseServerClient();
  const drafts = await fetchAllPages<{ id: string }>((from, to) =>
    supabase
      .from("documents")
      .select("id")
      .eq("doc_type", "ABB")
      .eq("status", "DRAFT")
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (drafts.error || drafts.data.length === 0) return qtyByProduct;

  const draftIds = drafts.data.map((row) => row.id);
  for (let index = 0; index < draftIds.length; index += 100) {
    const chunk = draftIds.slice(index, index + 100);
    const items = await fetchAllPages<{ product_id: string | null; qty: number | string | null }>(
      (from, to) =>
        supabase
          .from("document_items")
          .select("product_id, qty")
          .in("document_id", chunk)
          .in("product_id", productIds)
          .order("id", { ascending: true })
          .range(from, to),
    );
    if (items.error) return qtyByProduct;
    for (const row of items.data) {
      const productId = String(row.product_id ?? "").trim();
      if (!productId || !qtyByProduct.has(productId)) continue;
      qtyByProduct.set(productId, (qtyByProduct.get(productId) ?? 0) + Number(row.qty ?? 0));
    }
  }
  return qtyByProduct;
}

async function loadItemsForDocuments(documentIds: string[]): Promise<
  Map<string, Array<{ description: string; qty: number }>>
> {
  const byDoc = new Map<string, Array<{ description: string; qty: number }>>();
  for (const id of documentIds) byDoc.set(id, []);
  if (documentIds.length === 0) return byDoc;
  const supabase = createSupabaseServerClient();
  const items = await fetchAllPages<{
    document_id: string;
    description: string | null;
    qty: number | string | null;
  }>((from, to) =>
    supabase
      .from("document_items")
      .select("document_id, description, qty")
      .in("document_id", documentIds)
      .order("sort_order", { ascending: true })
      .range(from, to),
  );
  if (items.error) return byDoc;
  for (const row of items.data) {
    const list = byDoc.get(row.document_id) ?? [];
    list.push({
      description: String(row.description ?? "").trim() || "สินค้า",
      qty: Number(row.qty ?? 0),
    });
    byDoc.set(row.document_id, list);
  }
  return byDoc;
}

function summarizeItems(items: Array<{ description: string; qty: number }>): {
  itemCount: number;
  totalPieceQty: number;
  itemsSummary: string;
} {
  const totalPieceQty = items.reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
  const itemsSummary = items
    .map((item) => `${item.description} × ${item.qty}`)
    .join(", ");
  return { itemCount: items.length, totalPieceQty, itemsSummary };
}

async function loadTodayBills(userId: string): Promise<MobilePosTodayBill[]> {
  const supabase = createSupabaseServerClient();
  const today = todayIsoBkk();
  const { data, error } = await supabase
    .from("documents")
    .select(
      "id, doc_no, status, created_at, payment_channel, grand_total, attachments, created_by, doc_date, doc_type, sales_channel",
    )
    .eq("doc_type", "ABB")
    .eq("sales_channel", "STORE")
    .eq("doc_date", today)
    .eq("created_by", userId)
    .in("status", ["DRAFT", "ISSUED", "PAID", "COMPLETED"])
    .order("created_at", { ascending: false })
    .limit(80);
  if (error || !data) return [];
  const rows = data as Array<{
    id: string;
    doc_no: string;
    status: string;
    created_at: string;
    payment_channel: string | null;
    grand_total: number | string | null;
    attachments: unknown;
  }>;
  const mobileRows = rows.filter((row) => readMeta(row.attachments) != null);
  const itemsByDoc = await loadItemsForDocuments(mobileRows.map((row) => row.id));
  return mobileRows.map((row) => {
    const summary = summarizeItems(itemsByDoc.get(row.id) ?? []);
    return {
      id: row.id,
      draftNo: row.doc_no,
      status: row.status,
      createdAt: row.created_at,
      paymentChannel: row.payment_channel === "CASH" ? "CASH" : "COMPANY_BANK",
      grandTotal: toMoney(row.grand_total),
      itemCount: summary.itemCount,
      totalPieceQty: summary.totalPieceQty,
      itemsSummary: summary.itemsSummary,
    };
  });
}

export async function getMobilePosBootstrapAction(): Promise<{
  data: MobilePosBootstrap | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const [staff, qrAccount, models, todayBills] = await Promise.all([
      loadStaffProfile(owner.userId),
      loadPrimaryQrAccount(),
      loadLatestFinishedModels(),
      loadTodayBills(owner.userId),
    ]);
    return {
      data: {
        staffName: staff.fullName,
        qrAccount,
        models,
        todayBills,
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "โหลดหน้าขายปลีกมือถือไม่สำเร็จ",
    };
  }
}

export async function searchMobilePosModelsAction(keyword: string): Promise<{
  data: MobilePosModelCard[];
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const trimmed = keyword.trim();
    if (!trimmed) {
      return { data: await loadLatestFinishedModels(), error: null };
    }
    const result = await searchProductModels(trimmed, { stockKind: "finished" });
    if (!result.success) return { data: [], error: result.error };
    return {
      data: result.data
        .filter((row) => row.is_service !== true && row.is_raw_material !== true)
        .map((row) => ({
          id: row.id,
          modelCode: row.model_code,
          modelName: row.name,
          shortName: row.short_name,
          imageUrl: row.image_url,
        })),
      error: null,
    };
  } catch (error) {
    return {
      data: [],
      error: error instanceof Error ? error.message : "ค้นหารุ่นสินค้าไม่สำเร็จ",
    };
  }
}

export async function getMobilePosModelMatrixAction(modelId: string): Promise<{
  data: MobilePosModelDetail | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const matrix = await getModelMatrixForSale(modelId);
    if (!matrix.success || !matrix.data) {
      return { data: null, error: matrix.success ? "ไม่พบรุ่นสินค้า" : matrix.error };
    }
    if (matrix.data.is_service || matrix.data.is_raw_material) {
      return { data: null, error: "หน้าขายปลีกมือถือขายได้เฉพาะสินค้าสำเร็จรูปหน้าร้าน" };
    }
    const productIds = matrix.data.skus.map((sku) => sku.product_id);
    const pendingByProduct = await loadPendingDraftQtyByProduct(productIds);
    const skus: MobilePosSkuOption[] = matrix.data.skus.map((sku) => {
      const pending = pendingByProduct.get(sku.product_id) ?? 0;
      const physical = Number(sku.stock_balance) || 0;
      const committed = Number(sku.committed_qty) || 0;
      return {
        productId: sku.product_id,
        sku: sku.sku,
        name: sku.name,
        colorCode: sku.color_code,
        colorName: sku.color_name,
        sizeCode: sku.size_code,
        sizeLabel: sku.size_label,
        sortOrder: sku.sort_order,
        retailPrice: toMoney(sku.unit_price),
        baseUom: sku.base_uom?.trim() || "ตัว",
        physicalStock: physical,
        committedStock: committed,
        pendingMobileDraftQty: pending,
        availableStock: physical - committed - pending,
      };
    });
    return {
      data: {
        modelId: matrix.data.model_id,
        modelCode: matrix.data.model_code,
        modelName: matrix.data.model_name,
        shortName: matrix.data.short_name,
        categoryName: matrix.data.category_name,
        imageUrl: matrix.data.image_url,
        skus,
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "โหลดสีและไซส์ไม่สำเร็จ",
    };
  }
}

export async function submitMobileRetailPosDraftAction(input: {
  items: { productId: string; qty: number }[];
  discountMode: "NONE" | "DISCOUNT_VALUE" | "TARGET_NET_TOTAL";
  discountInput?: string | null;
  targetNetTotal?: number | null;
  paymentMode: "QR_TRANSFER" | "CASH";
  bankAccountId?: string | null;
  slipUrl?: string | null;
  referenceNo?: string | null;
  transferTimeHhmm?: string | null;
  slipAmount?: number | null;
  senderBank?: string | null;
  senderAccountMasked?: string | null;
  senderName?: string | null;
  noSlipConfirmed?: boolean;
  customerNote?: string | null;
}): Promise<{
  data: { documentId: string; draftNo: string; grandTotal: number; capturedAtIso: string } | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const staff = await loadStaffProfile(owner.userId);
    const rawItems = Array.isArray(input.items) ? input.items : [];
    if (rawItems.length === 0) return { data: null, error: "ยังไม่มีสินค้าในตะกร้า" };

    const qtyByProduct = new Map<string, number>();
    for (const item of rawItems) {
      const productId = String(item.productId ?? "").trim();
      const qty = Number(item.qty);
      if (!productId || !Number.isFinite(qty) || qty <= 0) {
        return { data: null, error: "จำนวนสินค้าไม่ถูกต้อง" };
      }
      qtyByProduct.set(productId, (qtyByProduct.get(productId) ?? 0) + qty);
    }

    const productIds = [...qtyByProduct.keys()];
    const supabase = createSupabaseServerClient();
    const { data: productRows, error: productError } = await supabase
      .from("products")
      .select("id, sku, name, retail_price, base_uom, is_active, model_id")
      .in("id", productIds);
    if (productError) return { data: null, error: productError.message };
    const products = (productRows ?? []) as Array<{
      id: string;
      sku: string;
      name: string;
      retail_price: number | string | null;
      base_uom: string | null;
      is_active: boolean | null;
      model_id: string | null;
    }>;
    if (products.length !== productIds.length) {
      return { data: null, error: "พบสินค้าบางรายการที่ไม่มีในระบบ" };
    }

    const modelIds = [...new Set(products.map((row) => row.model_id).filter(Boolean))] as string[];
    const { data: modelRows, error: modelError } = await supabase
      .from("product_models")
      .select("id, is_service, is_raw_material, is_active")
      .in("id", modelIds);
    if (modelError) return { data: null, error: modelError.message };
    const modelById = new Map(
      ((modelRows ?? []) as Array<{
        id: string;
        is_service: boolean | null;
        is_raw_material: boolean | null;
        is_active: boolean | null;
      }>).map((row) => [row.id, row]),
    );

    const verifiedItems = [];
    let tagSubtotal = 0;
    for (const [index, product] of products.entries()) {
      if (product.is_active === false) {
        return { data: null, error: `สินค้า ${product.sku} ถูกปิดใช้งาน` };
      }
      const model = product.model_id ? modelById.get(product.model_id) : null;
      if (model?.is_service === true || model?.is_raw_material === true) {
        return { data: null, error: "หน้าขายปลีกมือถือขายได้เฉพาะสินค้าสำเร็จรูปหน้าร้าน" };
      }
      const qty = qtyByProduct.get(product.id) ?? 0;
      const unitPrice = toMoney(product.retail_price);
      if (unitPrice <= 0) {
        return { data: null, error: `สินค้า ${product.sku} ยังไม่มีราคาป้าย` };
      }
      const lineTotal = round2(qty * unitPrice);
      tagSubtotal = round2(tagSubtotal + lineTotal);
      verifiedItems.push({
        product_id: product.id,
        description: product.name,
        qty,
        uom_used: product.base_uom?.trim() || "ตัว",
        unit_price: unitPrice,
        unit_cost_price: 0,
        line_total: lineTotal,
        sort_order: index,
        is_service_item: false,
      });
    }

    let discountText: string | null = null;
    if (input.discountMode === "TARGET_NET_TOTAL") {
      const target = Number(input.targetNetTotal);
      if (Number.isFinite(target) && target > 0 && target < tagSubtotal) {
        discountText = String(round2(tagSubtotal - target));
      }
    } else if (input.discountMode === "DISCOUNT_VALUE") {
      const trimmed = String(input.discountInput ?? "").trim();
      if (trimmed) {
        const discountAmount = parseBillDiscountAmount(tagSubtotal, trimmed);
        if (discountAmount > tagSubtotal) {
          return { data: null, error: "ส่วนลดท้ายบิลต้องไม่เกินราคาป้ายรวม" };
        }
        discountText = trimmed;
      }
    }

    if (input.paymentMode === "QR_TRANSFER") {
      const hasSlip = Boolean(String(input.slipUrl ?? "").trim());
      if (!hasSlip && input.noSlipConfirmed !== true) {
        return { data: null, error: "กรุณาแนบสลิป หรือยืนยันว่าลูกค้าสแกนจ่ายแล้วโดยไม่ทันถ่ายรูป" };
      }
    }

    const qrAccount = await loadPrimaryQrAccount();
    const docDate = todayIsoBkk();
    const draft = await createDraftDocument({
      doc_type: "ABB",
      sales_channel: "STORE",
      doc_date: docDate,
      vat_type: "INCLUSIVE",
      vat_rate: 7,
      discount_text: discountText,
      notes: input.customerNote?.trim() || null,
      reference_no:
        input.paymentMode === "QR_TRANSFER" ? input.referenceNo?.trim() || null : null,
      payment_channel: input.paymentMode === "CASH" ? "CASH" : "COMPANY_BANK",
      bank_account_id:
        input.paymentMode === "CASH" ? null : input.bankAccountId || qrAccount?.id || null,
      original_receipt_url:
        input.paymentMode === "QR_TRANSFER" ? input.slipUrl?.trim() || null : null,
      items: verifiedItems,
    });
    if (draft.error || !draft.data) {
      return { data: null, error: draft.error ?? "สร้างร่างบิลไม่สำเร็จ" };
    }

    const capturedAtIso = new Date().toISOString();
    const meta: MobilePosMetaAttachment = {
      kind: "MOBILE_POS_META",
      source: "MOBILE_POS",
      staff_user_id: owner.userId,
      staff_name: staff.fullName,
      captured_at_iso: capturedAtIso,
      transfer_time_hhmm: input.transferTimeHhmm?.trim() || null,
      slip_amount:
        input.slipAmount == null || !Number.isFinite(Number(input.slipAmount))
          ? null
          : toMoney(input.slipAmount),
      sender_bank: input.senderBank?.trim() || null,
      sender_account_masked: input.senderAccountMasked?.trim() || null,
      sender_name: input.senderName?.trim() || null,
      no_slip_confirmed: input.noSlipConfirmed === true,
    };
    const { error: attachError } = await supabase
      .from("documents")
      .update({ attachments: [meta] } as never)
      .eq("id", draft.data.document_id);
    if (attachError) {
      return { data: null, error: attachError.message };
    }

    const summary = calculateDocumentSummary({
      lineTotals: verifiedItems.map((item) => item.line_total),
      discountText,
      vatType: "INCLUSIVE",
      vatRate: 7,
    });
    revalidateMobilePosPaths();
    return {
      data: {
        documentId: draft.data.document_id,
        draftNo: draft.data.document_no,
        grandTotal: summary.grand_total,
        capturedAtIso,
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ส่งร่างบิลขายปลีกไม่สำเร็จ",
    };
  }
}

export async function listPendingMobilePosDraftsAction(): Promise<{
  data: MobilePosPendingQueue | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const supabase = createSupabaseServerClient();
    const drafts = await fetchAllPages<{
      id: string;
      doc_no: string;
      doc_date: string;
      created_at: string;
      created_by: string | null;
      payment_channel: string | null;
      receiving_bank_label: string | null;
      sub_total: number | string | null;
      discount_text: string | null;
      discount_amount: number | string | null;
      net_before_vat: number | string | null;
      vat_amount: number | string | null;
      grand_total: number | string | null;
      original_receipt_url: string | null;
      reference_no: string | null;
      notes: string | null;
      attachments: unknown;
    }>((from, to) =>
      supabase
        .from("documents")
        .select(
          "id, doc_no, doc_date, created_at, created_by, payment_channel, receiving_bank_label, sub_total, discount_text, discount_amount, net_before_vat, vat_amount, grand_total, original_receipt_url, reference_no, notes, attachments",
        )
        .eq("doc_type", "ABB")
        .eq("status", "DRAFT")
        .eq("sales_channel", "STORE")
        .order("doc_date", { ascending: true })
        .order("created_at", { ascending: true })
        .range(from, to),
    );
    if (drafts.error) return { data: null, error: drafts.error.message };

    const mobileDrafts = drafts.data.filter((row) => readMeta(row.attachments) != null);
    const itemsByDoc = await loadItemsForDocuments(mobileDrafts.map((row) => row.id));
    const creatorIds = [
      ...new Set(mobileDrafts.map((row) => row.created_by).filter(Boolean)),
    ] as string[];
    const nameByUser = new Map<string, string>();
    if (creatorIds.length > 0) {
      const { data: profiles } = await supabase
        .from("user_profiles")
        .select("id, full_name, email")
        .in("id", creatorIds);
      for (const profile of profiles ?? []) {
        const name = String(profile.full_name ?? "").trim() || String(profile.email ?? "").trim();
        if (profile.id && name) nameByUser.set(String(profile.id), name);
      }
    }

    const today = todayIsoBkk();
    const queue: MobilePosDraftQueueItem[] = mobileDrafts.map((row) => {
      const meta = readMeta(row.attachments);
      const summary = summarizeItems(itemsByDoc.get(row.id) ?? []);
      return {
        id: row.id,
        draftNo: row.doc_no,
        docDate: row.doc_date,
        createdAt: row.created_at,
        isFromPreviousDay: String(row.doc_date) < today,
        staffName: meta?.staff_name || nameByUser.get(String(row.created_by ?? "")) || "พนักงานขาย",
        paymentChannel: row.payment_channel === "CASH" ? "CASH" : "COMPANY_BANK",
        receivingBankLabel: row.receiving_bank_label,
        subtotal: toMoney(row.sub_total),
        discountText: row.discount_text,
        discountAmount: toMoney(row.discount_amount),
        netBeforeVat: toMoney(row.net_before_vat),
        vatAmount: toMoney(row.vat_amount),
        grandTotal: toMoney(row.grand_total),
        slipUrl: row.original_receipt_url,
        referenceNo: row.reference_no,
        notes: row.notes,
        itemCount: summary.itemCount,
        totalPieceQty: summary.totalPieceQty,
        itemsSummary: summary.itemsSummary,
        meta,
      };
    });

    const cashDrafts = queue.filter((row) => row.paymentChannel === "CASH");
    const qrDrafts = queue.filter((row) => row.paymentChannel !== "CASH");
    return {
      data: {
        drafts: queue,
        cashTotal: round2(cashDrafts.reduce((sum, row) => sum + row.grandTotal, 0)),
        cashCount: cashDrafts.length,
        qrTotal: round2(qrDrafts.reduce((sum, row) => sum + row.grandTotal, 0)),
        qrCount: qrDrafts.length,
        hasPreviousDay: queue.some((row) => row.isFromPreviousDay),
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "โหลดคิวร่างบิลมือถือไม่สำเร็จ",
    };
  }
}

export async function approveAndIssueMobilePosDraftAction(input: {
  documentId: string;
  docDate?: string | null;
  discountText?: string | null;
  paymentChannel?: "CASH" | "COMPANY_BANK" | null;
  bankAccountId?: string | null;
  referenceNo?: string | null;
  notes?: string | null;
}): Promise<{
  data: { documentNo: string } | null;
  error: string | null;
}> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const documentId = input.documentId.trim();
    if (!documentId) return { data: null, error: "ไม่พบรหัสเอกสาร" };

    const supabase = createSupabaseServerClient();
    const { data: document, error: documentError } = await supabase
      .from("documents")
      .select(
        "id, doc_no, doc_type, status, doc_date, discount_text, payment_channel, bank_account_id, reference_no, notes, attachments",
      )
      .eq("id", documentId)
      .maybeSingle();
    if (documentError) return { data: null, error: documentError.message };
    if (!document) return { data: null, error: "ไม่พบร่างบิล" };
    if (document.doc_type !== "ABB" || document.status !== "DRAFT") {
      return { data: null, error: "อนุมัติได้เฉพาะร่างบิล ABB ที่ยังไม่ออกเลข" };
    }

    const items = await fetchAllPages<{ line_total: number | string | null }>((from, to) =>
      supabase
        .from("document_items")
        .select("line_total")
        .eq("document_id", documentId)
        .order("sort_order", { ascending: true })
        .range(from, to),
    );
    if (items.error) return { data: null, error: items.error.message };

    const nextDocDate =
      input.docDate && /^\d{4}-\d{2}-\d{2}$/.test(input.docDate.trim())
        ? input.docDate.trim()
        : String(document.doc_date);
    const nextDiscount =
      input.discountText === undefined
        ? (document.discount_text as string | null)
        : input.discountText?.trim() || null;
    const nextChannel =
      input.paymentChannel === "CASH" || input.paymentChannel === "COMPANY_BANK"
        ? input.paymentChannel
        : document.payment_channel === "CASH"
          ? "CASH"
          : "COMPANY_BANK";
    const qrAccount = await loadPrimaryQrAccount();
    const nextBankId =
      nextChannel === "CASH"
        ? null
        : input.bankAccountId?.trim() ||
          (document.bank_account_id as string | null) ||
          qrAccount?.id ||
          null;
    const summary = calculateDocumentSummary({
      lineTotals: items.data.map((row) => Number(row.line_total) || 0),
      discountText: nextDiscount,
      vatType: "INCLUSIVE",
      vatRate: 7,
    });

    const { error: updateError } = await supabase
      .from("documents")
      .update({
        doc_date: nextDocDate,
        discount_text: nextDiscount,
        discount_amount: summary.discount_amount,
        sub_total: summary.total_amount,
        total_amount: summary.total_amount,
        net_before_vat: summary.net_before_vat,
        vat_amount: summary.vat_amount,
        tax_amount: summary.vat_amount,
        grand_total: summary.grand_total,
        payment_channel: nextChannel,
        bank_account_id: nextBankId,
        reference_no:
          input.referenceNo === undefined
            ? document.reference_no
            : input.referenceNo?.trim() || null,
        notes: input.notes === undefined ? document.notes : input.notes?.trim() || null,
      } as never)
      .eq("id", documentId)
      .eq("status", "DRAFT");
    if (updateError) return { data: null, error: updateError.message };

    const issued = await issueDocument(documentId);
    if (issued.error || !issued.data) {
      return { data: null, error: issued.error ?? "ออกเลข ABB ไม่สำเร็จ" };
    }
    revalidateMobilePosPaths();
    return { data: { documentNo: issued.data.document_no }, error: null };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "อนุมัติร่างบิลไม่สำเร็จ",
    };
  }
}

export async function discardMobilePosDraftAction(
  documentId: string,
  reason: string,
): Promise<{ success: boolean; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { success: false, error: owner.error };
    const id = documentId.trim();
    if (!id) return { success: false, error: "ไม่พบรหัสเอกสาร" };
    const supabase = createSupabaseServerClient();
    const { data: document, error: documentError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type, status")
      .eq("id", id)
      .maybeSingle();
    if (documentError) return { success: false, error: documentError.message };
    if (!document) return { success: false, error: "ไม่พบร่างบิล" };
    if (document.doc_type !== "ABB" || document.status !== "DRAFT") {
      return { success: false, error: "ยกเลิกได้เฉพาะร่างบิลที่ยังไม่ออกเลข" };
    }
    if (!String(document.doc_no ?? "").startsWith("DRAFT-")) {
      return { success: false, error: "ยกเลิกได้เฉพาะเอกสารที่ยังเป็นเลขร่าง DRAFT-" };
    }
    const { error: updateError } = await supabase
      .from("documents")
      .update({
        status: "CANCELLED",
        is_voided: true,
        void_reason: reason.trim() || "ยกเลิกร่างบิลขายปลีกมือถือ",
      } as never)
      .eq("id", id)
      .eq("status", "DRAFT");
    if (updateError) return { success: false, error: updateError.message };
    revalidateMobilePosPaths();
    return { success: true, error: null };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "ยกเลิกร่างบิลไม่สำเร็จ",
    };
  }
}
