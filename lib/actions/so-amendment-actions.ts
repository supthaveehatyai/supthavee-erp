"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/require-admin";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { getDocumentById } from "@/lib/actions/document-actions";
import { insertAuditLog } from "@/lib/supabase/auditService";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { calculateDocumentSummary, type VatCalculationType } from "@/lib/utils/document-summary";
import { isSalesShippingServiceDescription } from "@/lib/utils/sales-shipping";
import {
  evaluateSoAmendmentPolicyB,
  SO_AMENDMENT_REASON_CATEGORIES,
  type SoAmendmentDiffRow,
  type SoAmendmentLineSnapshot,
  type SoAmendmentReasonCategory,
  type SoAmendmentRecordDto,
} from "@/lib/system/pure/so-amendment-policy";
import type { DocumentDetail } from "@/types/document";

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);

type AmendmentRow = Record<string, unknown>;

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function num(value: unknown): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function reasonLabel(category: string): string {
  return SO_AMENDMENT_REASON_CATEGORIES.find((row) => row.value === category)?.label ?? category;
}

function bangkokYymm(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "2-digit", month: "2-digit" }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "00";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}${month}`;
}

function snapshotFromDoc(doc: DocumentDetail): SoAmendmentLineSnapshot[] {
  const children = new Map<string, DocumentDetail["items"]>();
  for (const item of doc.items) {
    if (!item.is_bundle_component || !item.parent_item_id) continue;
    const list = children.get(item.parent_item_id) ?? [];
    list.push(item);
    children.set(item.parent_item_id, list);
  }
  return doc.items
    .filter((item) => !item.is_bundle_component)
    .map((item, index) => ({
      existing_item_id: item.id || null,
      product_id: item.product_id,
      sku: item.sku || (item.product_id ? "—" : "SERVICE"),
      description: item.description || item.product_name || "",
      qty: num(item.qty),
      uom_used: item.uom_used?.trim() || "ตัว",
      unit_price: num(item.unit_price),
      unit_cost_price: num(item.unit_cost_price),
      discount_text: item.discount_text ?? "",
      discount_amount: num(item.discount_amount),
      line_total: num(item.line_total),
      sort_order: item.sort_order ?? index,
      is_service_item: item.is_service_item === true || !item.product_id,
      is_shipping_line: isSalesShippingServiceDescription(item.description),
      is_locked_production:
        item.is_sent_to_production === true ||
        item.production_status === "IN_PRODUCTION" ||
        item.production_status === "COMPLETED" ||
        Boolean(item.production_job_no),
      production_job_no: item.production_job_no ?? null,
      bundle_kit_id: item.bundle_kit_id ?? null,
      is_bundle_header: item.is_bundle_header === true,
      bundle_components: (children.get(item.id) ?? []).map((child) => ({
        product_id: child.product_id ?? "",
        sku: child.sku ?? "",
        description: child.description || child.product_name || child.sku || "",
        qty: num(child.qty),
        unit_cost_price: num(child.unit_cost_price),
      })),
    }));
}

function mapDto(row: AmendmentRow, customerName: string): SoAmendmentRecordDto {
  const status = text(row.status).toUpperCase();
  const risk = text(row.risk_level).toUpperCase();
  return {
    id: text(row.id),
    amendmentNo: text(row.amendment_no),
    documentId: text(row.document_id),
    docNo: text(row.doc_no),
    customerName,
    revisionNo: num(row.revision_no) || 1,
    status: status === "AUTO_APPLIED" || status === "APPROVED" || status === "REJECTED" || status === "CANCELLED" ? status : "PENDING",
    riskLevel: risk === "HIGH" ? "HIGH" : "LOW",
    riskReasons: asArray(row.risk_reasons).map((item) => text(item)).filter(Boolean),
    reasonCategory: text(row.reason_category),
    reasonCategoryLabel: reasonLabel(text(row.reason_category)),
    reasonDetail: text(row.reason_detail),
    evidenceImageUrl: text(row.evidence_image_url) || null,
    beforeGrandTotal: num(row.before_grand_total),
    proposedGrandTotal: num(row.proposed_grand_total),
    depositDeducted: num(row.deposit_deducted_snapshot),
    diffRows: asArray(row.diff_summary_json) as SoAmendmentDiffRow[],
    requestedByName: text(row.requested_by_name) || "พนักงาน",
    createdAt: text(row.created_at),
    reviewedByName: text(row.reviewed_by_name) || null,
    reviewedAt: text(row.reviewed_at) || null,
    reviewComment: text(row.review_comment) || null,
  };
}

async function loadActor() {
  const session = await requireSessionUserId();
  if (!session.ok) return { ok: false as const, error: session.error };
  const supabase = createSupabaseServerClient();
  const profile = await supabase.from("user_profiles").select("full_name, email, role_code").eq("id", session.userId).maybeSingle();
  const admin = await requireAdmin();
  return {
    ok: true as const,
    userId: session.userId,
    name: text(profile.data?.full_name) || text(profile.data?.email) || "พนักงาน",
    email: text(profile.data?.email),
    isAdmin: admin.ok,
  };
}

async function loadCatalogPrices(productIds: string[]): Promise<Record<string, number>> {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (ids.length === 0) return {};
  const supabase = createSupabaseServerClient();
  const listed = await supabase.from("products").select("id, retail_price").in("id", ids);
  const map: Record<string, number> = {};
  for (const row of listed.data ?? []) {
    map[text(row.id)] = num(row.retail_price);
  }
  return map;
}

async function closedPeriodMessage(docDate: string): Promise<string | null> {
  const year = Number(docDate.slice(0, 4));
  const month = Number(docDate.slice(5, 7));
  if (!year || !month) return null;
  const supabase = createSupabaseServerClient();
  const period = await supabase
    .from("accounting_periods")
    .select("is_closed")
    .eq("period_year", year)
    .eq("period_month", month)
    .maybeSingle();
  if (period.data?.is_closed === true) {
    return `งวดบัญชีของวันที่ ${docDate} ถูกปิดงวดแล้ว กรุณาเปิดงวดบัญชีชั่วคราวก่อนแก้ไขใบสั่งขาย`;
  }
  return null;
}

async function nextAmendmentNo(): Promise<string> {
  const yymm = bangkokYymm();
  const prefix = `SOA-${yymm}-`;
  const supabase = createSupabaseServerClient();
  const listed = await supabase
    .from("sales_order_amendment_requests")
    .select("amendment_no")
    .like("amendment_no", `${prefix}%`)
    .order("amendment_no", { ascending: false })
    .limit(1);
  const last = text(listed.data?.[0]?.amendment_no);
  const seq = last.startsWith(prefix) ? Number(last.slice(prefix.length)) || 0 : 0;
  return `${prefix}${String(seq + 1).padStart(4, "0")}`;
}

async function customerNameOf(documentId: string): Promise<string> {
  const supabase = createSupabaseServerClient();
  const doc = await supabase.from("documents").select("contact_id").eq("id", documentId).maybeSingle();
  const contactId = text(doc.data?.contact_id);
  if (!contactId) return "ลูกค้า";
  const contact = await supabase.from("contacts").select("company_name").eq("id", contactId).maybeSingle();
  return text(contact.data?.company_name) || "ลูกค้า";
}

async function applySoAmendmentToDatabase(input: {
  doc: DocumentDetail;
  payload: {
    contactId: string | null;
    contactPersonId: string | null;
    docDate: string;
    handwrittenDocRef: string | null;
    notes: string | null;
    discountText: string | null;
    vatType: VatCalculationType;
    shippingMethod: string | null;
    salesChannel: string;
    ecommerceOrderNo: string | null;
    ecommerceBuyerName: string | null;
    trackingNo: string | null;
    oneTimeAddress: string | null;
    mockupImageUrl: string | null;
    items: SoAmendmentLineSnapshot[];
  };
  revisionNo: number;
}): Promise<string | null> {
  const supabase = createSupabaseServerClient();
  const existing = await supabase
    .from("document_items")
    .select("id, parent_item_id, is_bundle_component, is_sent_to_production, technician_bill_id, mockup_image_url, production_status")
    .eq("document_id", input.doc.id);
  if (existing.error) return existing.error.message;
  const currentRows = existing.data ?? [];
  const currentById = new Map(currentRows.map((row) => [text(row.id), row]));
  const keepIds = new Set(input.payload.items.map((row) => text(row.existing_item_id)).filter(Boolean));

  for (const row of currentRows) {
    if (row.is_bundle_component === true) continue;
    const id = text(row.id);
    if (keepIds.has(id)) continue;
    const locked =
      row.is_sent_to_production === true ||
      Boolean(row.technician_bill_id) ||
      text(row.production_status) === "IN_PRODUCTION" ||
      text(row.production_status) === "COMPLETED";
    if (locked) return "ไม่สามารถลบรายการที่ส่งเข้างานผลิตแล้วได้";
    const deletedChildren = await supabase
      .from("document_items")
      .delete()
      .eq("parent_item_id", id)
      .eq("document_id", input.doc.id);
    if (deletedChildren.error) return deletedChildren.error.message;
    const deleted = await supabase.from("document_items").delete().eq("id", id).eq("document_id", input.doc.id);
    if (deleted.error) return deleted.error.message;
  }

  for (const [index, item] of input.payload.items.entries()) {
    const existingId = text(item.existing_item_id);
    const patch = {
      product_id: item.product_id,
      description: item.description,
      qty: item.qty,
      uom_used: item.uom_used,
      unit_price: item.unit_price,
      unit_cost_price: item.unit_cost_price,
      discount_text: item.discount_text || null,
      discount_amount: item.discount_amount,
      line_total: item.line_total,
      sort_order: item.sort_order || index,
      is_service_item: item.is_service_item === true || item.is_shipping_line === true || !item.product_id,
      bundle_kit_id: item.bundle_kit_id ?? null,
      is_bundle_header: item.is_bundle_header === true,
    };
    if (existingId && currentById.has(existingId)) {
      const updated = await supabase.from("document_items").update(patch).eq("id", existingId).eq("document_id", input.doc.id);
      if (updated.error) return updated.error.message;
      if (item.is_bundle_header && (item.bundle_components?.length ?? 0) > 0) {
        await supabase.from("document_items").delete().eq("parent_item_id", existingId).eq("document_id", input.doc.id);
        const children = (item.bundle_components ?? []).map((child, childIndex) => ({
          document_id: input.doc.id,
          product_id: child.product_id || null,
          description: child.description,
          qty: child.qty,
          uom_used: "ตัว",
          unit_price: 0,
          unit_cost_price: child.unit_cost_price,
          discount_amount: 0,
          line_total: 0,
          sort_order: (item.sort_order || index) + childIndex + 1,
          is_service_item: false,
          is_bundle_header: false,
          is_bundle_component: true,
          bundle_kit_id: item.bundle_kit_id ?? null,
          parent_item_id: existingId,
        }));
        if (children.length > 0) {
          const inserted = await supabase.from("document_items").insert(children);
          if (inserted.error) return inserted.error.message;
        }
      }
      continue;
    }
    const headerId = crypto.randomUUID();
    const inserted = await supabase.from("document_items").insert({
      id: headerId,
      document_id: input.doc.id,
      ...patch,
      is_bundle_component: false,
    });
    if (inserted.error) return inserted.error.message;
    if (item.is_bundle_header && (item.bundle_components?.length ?? 0) > 0) {
      const children = (item.bundle_components ?? []).map((child, childIndex) => ({
        document_id: input.doc.id,
        product_id: child.product_id || null,
        description: child.description,
        qty: child.qty,
        uom_used: "ตัว",
        unit_price: 0,
        unit_cost_price: child.unit_cost_price,
        discount_amount: 0,
        line_total: 0,
        sort_order: (item.sort_order || index) + childIndex + 1,
        is_service_item: false,
        is_bundle_header: false,
        is_bundle_component: true,
        bundle_kit_id: item.bundle_kit_id ?? null,
        parent_item_id: headerId,
      }));
      const childInsert = await supabase.from("document_items").insert(children);
      if (childInsert.error) return childInsert.error.message;
    }
  }

  const summary = calculateDocumentSummary({
    lineTotals: input.payload.items.map((row) => row.line_total),
    discountText: input.payload.discountText ?? "",
    vatType: input.payload.vatType,
    vatRate: 7,
    depositGross: 0,
    depositNet: 0,
    depositVat: 0,
    shippingFee: 0,
  });
  const nowIso = new Date().toISOString();
  const paidOrDeposit = num(input.doc.deposit_deducted) > 0 || num(input.doc.paid_amount) > 0;
  const header = await supabase
    .from("documents")
    .update({
      contact_id: input.payload.contactId,
      contact_person_id: input.payload.contactPersonId,
      doc_date: input.payload.docDate,
      handwritten_doc_ref: input.payload.handwrittenDocRef,
      notes: input.payload.notes,
      remark: input.payload.notes,
      discount_text: input.payload.discountText,
      discount_amount: summary.discount_amount,
      sub_total: summary.total_amount,
      total_amount: summary.total_amount,
      vat_type: input.payload.vatType,
      vat_rate: input.payload.vatType === "NONE" ? 0 : 7,
      tax_rate: input.payload.vatType === "NONE" ? 0 : 7,
      net_before_vat: summary.net_before_vat,
      vat_amount: summary.vat_amount,
      tax_amount: summary.vat_amount,
      grand_total: summary.grand_total,
      shipping_fee: 0,
      shipping_method: input.payload.shippingMethod || null,
      sales_channel: input.payload.salesChannel,
      ecommerce_order_no: input.payload.ecommerceOrderNo,
      ecommerce_buyer_name: input.payload.ecommerceBuyerName,
      tracking_no: input.payload.trackingNo,
      shipping_tracking_no: input.payload.trackingNo,
      one_time_address: input.payload.oneTimeAddress,
      attachment_url: input.payload.mockupImageUrl,
      attached_file_url: input.payload.mockupImageUrl,
      revision_count: input.revisionNo,
      payment_status: paidOrDeposit ? "PARTIAL" : "UNPAID",
      updated_at: nowIso,
    })
    .eq("id", input.doc.id)
    .eq("status", "ISSUED");
  if (header.error) {
    const message = header.error.message ?? "อัปเดตใบสั่งขายไม่สำเร็จ";
    if (/งวด|period|closed/i.test(message)) {
      return "งวดบัญชีของเอกสารนี้ถูกปิดแล้ว ไม่สามารถแก้ไขใบสั่งขายได้";
    }
    return message;
  }
  return null;
}

export async function checkIssuedSoAmendmentEligibility(doc: {
  id: string;
  doc_type: string;
  status: string;
  payment_status?: string | null;
  paid_amount?: number | null;
  child_documents?: { status: string; doc_type: string }[] | null;
}): Promise<{ eligible: boolean; reason: string | null }> {
  if (doc.doc_type !== "SO") return { eligible: false, reason: "แก้ไขรายการได้เฉพาะใบสั่งขาย (SO)" };
  if (doc.status !== "ISSUED") return { eligible: false, reason: "แก้ไขรายการได้เฉพาะใบสั่งขายที่ออกเลขแล้ว" };
  if (String(doc.payment_status ?? "").toUpperCase() === "PAID") {
    return { eligible: false, reason: "ใบสั่งขายนี้รับชำระครบแล้ว ไม่สามารถแก้ไขรายการได้" };
  }
  const blocking = (doc.child_documents ?? []).filter((child) => {
    const status = String(child.status ?? "").toUpperCase();
    if (status === "VOID" || status === "CANCELLED") return false;
    const type = String(child.doc_type ?? "").toUpperCase();
    return type !== "DEP_IN" && type !== "DEP_OUT";
  });
  if (blocking.length > 0) {
    return { eligible: false, reason: "ใบสั่งขายนี้ถูกแปลงเป็นเอกสารขายแล้ว ไม่สามารถแก้ไขรายการได้" };
  }
  return { eligible: true, reason: null };
}

export async function uploadSoAmendmentEvidenceAction(
  formData: FormData,
): Promise<{ success: boolean; url: string | null; error: string | null }> {
  try {
    const session = await requireSessionUserId();
    if (!session.ok) return { success: false, url: null, error: session.error };
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { success: false, url: null, error: "ไม่พบไฟล์หลักฐานสำหรับอัปโหลด" };
    }
    const mimeType = (file.type || "").toLowerCase();
    if (mimeType && !ALLOWED_MIME.has(mimeType)) {
      return { success: false, url: null, error: "ใช้ได้เฉพาะไฟล์รูปหรือ PDF" };
    }
    if (file.size > 10 * 1024 * 1024) {
      return { success: false, url: null, error: "ไฟล์ใหญ่เกิน 10MB" };
    }
    const rawId = text(formData.get("documentId") || formData.get("document_id")) || "unknown";
    const asciiDocId = rawId.replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
    const ext =
      mimeType === "application/pdf" ? "pdf"
        : mimeType === "image/png" ? "png"
          : mimeType === "image/webp" ? "webp"
            : mimeType === "image/gif" ? "gif"
              : "jpg";
    const objectPath = `so-amendments/${asciiDocId}/${crypto.randomUUID()}.${ext}`;
    const supabase = createSupabaseServerClient();
    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await supabase.storage.from("document_attachments").upload(objectPath, buffer, {
      contentType: mimeType || "application/octet-stream",
      upsert: false,
    });
    if (uploaded.error) return { success: false, url: null, error: uploaded.error.message };
    const publicUrl = supabase.storage.from("document_attachments").getPublicUrl(objectPath).data.publicUrl?.trim() || "";
    if (!publicUrl) return { success: false, url: null, error: "อัปโหลดสำเร็จ แต่สร้าง URL ไม่ได้" };
    return { success: true, url: publicUrl, error: null };
  } catch (error) {
    return { success: false, url: null, error: error instanceof Error ? error.message : "อัปโหลดหลักฐานไม่สำเร็จ" };
  }
}

export async function getSoAmendmentContextAction(documentId: string): Promise<{
  isAdmin: boolean;
  currentUserName: string;
  pendingRequest: SoAmendmentRecordDto | null;
  history: SoAmendmentRecordDto[];
  catalogPricesByProductId: Record<string, number>;
}> {
  const blank = {
    isAdmin: false,
    currentUserName: "",
    pendingRequest: null as SoAmendmentRecordDto | null,
    history: [] as SoAmendmentRecordDto[],
    catalogPricesByProductId: {} as Record<string, number>,
  };
  try {
    const actor = await loadActor();
    if (!actor.ok) return blank;
    const id = documentId.trim();
    if (!id) return { ...blank, isAdmin: actor.isAdmin, currentUserName: actor.name };
    const supabase = createSupabaseServerClient();
    const listed = await supabase
      .from("sales_order_amendment_requests")
      .select("*")
      .eq("document_id", id)
      .order("created_at", { ascending: false });
    const customerName = await customerNameOf(id);
    const history = (listed.data ?? []).map((row) => mapDto(row as AmendmentRow, customerName));
    const items = await supabase.from("document_items").select("product_id").eq("document_id", id);
    const catalogPricesByProductId = await loadCatalogPrices((items.data ?? []).map((row) => text(row.product_id)));
    return {
      isAdmin: actor.isAdmin,
      currentUserName: actor.name,
      pendingRequest: history.find((row) => row.status === "PENDING") ?? null,
      history,
      catalogPricesByProductId,
    };
  } catch {
    return blank;
  }
}

export async function submitSalesOrderAmendmentAction(input: {
  documentId: string;
  contactId: string | null;
  contactPersonId: string | null;
  docDate: string;
  handwrittenDocRef: string | null;
  notes: string | null;
  discountText: string | null;
  vatType: VatCalculationType;
  shippingMethod: string | null;
  salesChannel: string;
  ecommerceOrderNo: string | null;
  ecommerceBuyerName: string | null;
  trackingNo: string | null;
  oneTimeAddress: string | null;
  mockupImageUrl: string | null;
  reasonCategory: SoAmendmentReasonCategory;
  reasonDetail: string;
  evidenceImageUrl: string | null;
  items: SoAmendmentLineSnapshot[];
}): Promise<{
  success: boolean;
  mode: "AUTO_APPLIED" | "PENDING_APPROVAL" | null;
  amendmentNo: string | null;
  docNo: string | null;
  error: string | null;
}> {
  const fail = (error: string, docNo: string | null = null) => ({
    success: false,
    mode: null,
    amendmentNo: null,
    docNo,
    error,
  });
  try {
    const actor = await loadActor();
    if (!actor.ok) return fail(actor.error);
    const loaded = await getDocumentById(input.documentId);
    if (loaded.error || !loaded.data) return fail(loaded.error || "ไม่พบใบสั่งขาย");
    const doc = loaded.data;
    const eligible = await checkIssuedSoAmendmentEligibility(doc);
    if (!eligible.eligible) return fail(eligible.reason || "ใบสั่งขายนี้แก้ไขรายการไม่ได้", doc.doc_no);
    const supabase = createSupabaseServerClient();
    const pending = await supabase
      .from("sales_order_amendment_requests")
      .select("id")
      .eq("document_id", doc.id)
      .eq("status", "PENDING")
      .maybeSingle();
    if (pending.data?.id) {
      return fail("ใบสั่งขายนี้มีคำขอแก้ไขที่รออนุมัติค้างอยู่แล้ว กรุณารอผู้อนุมัติหรือยกเลิกคำขอเดิมก่อน", doc.doc_no);
    }
    const periodError = await closedPeriodMessage(input.docDate || doc.doc_date);
    if (periodError) return fail(periodError, doc.doc_no);
    if (input.reasonDetail.trim().length < 4) return fail("กรุณาระบุรายละเอียดเหตุผลอย่างน้อย 4 ตัวอักษร", doc.doc_no);
    if (!actor.isAdmin && !input.evidenceImageUrl?.trim()) {
      return fail("กรุณาแนบรูปหลักฐานประกอบการแก้ไข (เช่น รูปถ่ายใบส่งของชั่วคราว/บิลมือ หรือภาพแชทที่ลูกค้าแจ้งปรับรายการ)", doc.doc_no);
    }
    const catalogPricesByProductId = await loadCatalogPrices(input.items.map((row) => text(row.product_id)));
    const summary = calculateDocumentSummary({
      lineTotals: input.items.map((row) => row.line_total),
      discountText: input.discountText ?? "",
      vatType: input.vatType,
      vatRate: 7,
      depositGross: 0,
      depositNet: 0,
      depositVat: 0,
      shippingFee: 0,
    });
    const beforeItems = snapshotFromDoc(doc);
    const evalResult = evaluateSoAmendmentPolicyB({
      beforeItems,
      afterItems: input.items,
      beforeHeaderShippingFee: num(doc.shipping_fee),
      beforeShippingMethod: text(doc.shipping_method),
      afterShippingMethod: text(input.shippingMethod),
      beforeDiscountAmount: num(doc.discount_amount),
      afterDiscountAmount: summary.discount_amount,
      beforeVatType: text(doc.vat_type) || "EXCLUSIVE",
      afterVatType: input.vatType,
      beforeGrandTotal: num(doc.grand_total),
      afterGrandTotal: summary.grand_total,
      depositDeducted: num(doc.deposit_deducted),
      paidAmount: num(doc.paid_amount),
      catalogPricesByProductId,
    });
    if (evalResult.blockedError) return fail(evalResult.blockedError, doc.doc_no);
    const headerChanged =
      text(input.notes) !== text(doc.notes) ||
      text(input.oneTimeAddress) !== text(doc.one_time_address) ||
      text(input.shippingMethod) !== text(doc.shipping_method) ||
      text(input.contactId) !== text(doc.contact_id) ||
      text(input.handwrittenDocRef) !== text(doc.handwritten_doc_ref) ||
      text(input.discountText) !== text(doc.discount_text);
    if (!evalResult.hasAnyChange && !headerChanged) {
      return fail("ยังไม่มีรายการที่เปลี่ยนแปลงจากใบสั่งขายเดิม", doc.doc_no);
    }
    const requiresApproval = evalResult.riskLevel === "HIGH" && !actor.isAdmin;
    const amendmentNo = await nextAmendmentNo();
    const rawDoc = await supabase.from("documents").select("revision_count").eq("id", doc.id).maybeSingle();
    const revisionNo = (num(rawDoc.data?.revision_count) || 0) + 1;
    const nowIso = new Date().toISOString();
    const beforeSnapshot = {
      header: {
        contact_id: doc.contact_id,
        notes: doc.notes,
        discount_text: doc.discount_text,
        vat_type: doc.vat_type,
        shipping_method: doc.shipping_method,
        grand_total: doc.grand_total,
      },
      items: beforeItems,
    };
    const proposedPayload = { ...input, summary };

    if (requiresApproval) {
      const inserted = await supabase.from("sales_order_amendment_requests").insert({
        amendment_no: amendmentNo,
        document_id: doc.id,
        doc_no: doc.doc_no,
        revision_no: revisionNo,
        status: "PENDING",
        risk_level: "HIGH",
        risk_reasons: evalResult.riskReasons,
        reason_category: input.reasonCategory,
        reason_detail: input.reasonDetail.trim(),
        evidence_image_url: input.evidenceImageUrl,
        before_snapshot_json: beforeSnapshot,
        proposed_payload_json: proposedPayload,
        diff_summary_json: evalResult.diffRows,
        before_grand_total: num(doc.grand_total),
        proposed_grand_total: summary.grand_total,
        deposit_deducted_snapshot: num(doc.deposit_deducted),
        requested_by: actor.userId,
        requested_by_name: actor.name,
      });
      if (inserted.error) return fail(inserted.error.message, doc.doc_no);
      await insertAuditLog({
        tableName: "documents",
        recordId: doc.id,
        action: "UPDATE",
        newData: { so_amendment_requested: amendmentNo, status: "PENDING" },
      });
      revalidatePath(`/sales/${encodeURIComponent(doc.doc_no)}`);
      revalidatePath("/sales");
      revalidatePath("/approvals");
      return { success: true, mode: "PENDING_APPROVAL", amendmentNo, docNo: doc.doc_no, error: null };
    }

    const applyError = await applySoAmendmentToDatabase({
      doc,
      payload: input,
      revisionNo,
    });
    if (applyError) return fail(applyError, doc.doc_no);
    const status = actor.isAdmin && evalResult.riskLevel === "HIGH" ? "APPROVED" : "AUTO_APPLIED";
    const inserted = await supabase.from("sales_order_amendment_requests").insert({
      amendment_no: amendmentNo,
      document_id: doc.id,
      doc_no: doc.doc_no,
      revision_no: revisionNo,
      status,
      risk_level: evalResult.riskLevel,
      risk_reasons: evalResult.riskReasons,
      reason_category: input.reasonCategory,
      reason_detail: input.reasonDetail.trim(),
      evidence_image_url: input.evidenceImageUrl,
      before_snapshot_json: beforeSnapshot,
      proposed_payload_json: proposedPayload,
      diff_summary_json: evalResult.diffRows,
      before_grand_total: num(doc.grand_total),
      proposed_grand_total: summary.grand_total,
      deposit_deducted_snapshot: num(doc.deposit_deducted),
      requested_by: actor.userId,
      requested_by_name: actor.name,
      reviewed_by: actor.isAdmin ? actor.userId : null,
      reviewed_by_name: actor.isAdmin ? actor.name : "ระบบอนุมัติอัตโนมัติ (เพิ่มรายการตามเกณฑ์แบบ B)",
      reviewed_at: nowIso,
    });
    if (inserted.error) return fail(inserted.error.message, doc.doc_no);
    await insertAuditLog({
      tableName: "documents",
      recordId: doc.id,
      action: "UPDATE",
      oldData: beforeSnapshot,
      newData: { amendment_no: amendmentNo, reason: input.reasonDetail.trim(), grand_total: summary.grand_total },
    });
    revalidatePath(`/sales/${encodeURIComponent(doc.doc_no)}`);
    revalidatePath("/sales");
    revalidatePath("/sales/orders");
    revalidatePath("/approvals");
    return { success: true, mode: "AUTO_APPLIED", amendmentNo, docNo: doc.doc_no, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "ส่งคำขอแก้ไขใบสั่งขายไม่สำเร็จ";
    if (/งวด|period|closed/i.test(message)) {
      return fail("งวดบัญชีของเอกสารนี้ถูกปิดแล้ว ไม่สามารถแก้ไขใบสั่งขายได้");
    }
    return fail(message);
  }
}

export async function reviewSalesOrderAmendmentAction(input: {
  amendmentId: string;
  decision: "APPROVED" | "REJECTED";
  comment?: string | null;
}): Promise<{ success: boolean; error: string | null }> {
  try {
    const admin = await requireAdmin();
    if (!admin.ok) return { success: false, error: admin.error };
    const supabase = createSupabaseServerClient();
    const loaded = await supabase
      .from("sales_order_amendment_requests")
      .select("*")
      .eq("id", input.amendmentId)
      .eq("status", "PENDING")
      .maybeSingle();
    if (loaded.error || !loaded.data) return { success: false, error: "ไม่พบคำขอแก้ไขที่รออนุมัติ" };
    const row = loaded.data as AmendmentRow;
    const docNo = text(row.doc_no);
    const nowIso = new Date().toISOString();
    if (input.decision === "REJECTED") {
      if ((input.comment ?? "").trim().length < 3) {
        return { success: false, error: "กรุณาระบุเหตุผลการปฏิเสธอย่างน้อย 3 ตัวอักษร" };
      }
      const updated = await supabase
        .from("sales_order_amendment_requests")
        .update({
          status: "REJECTED",
          reviewed_by: admin.admin.userId,
          reviewed_by_name: admin.admin.displayName,
          reviewed_at: nowIso,
          review_comment: input.comment?.trim() || null,
          updated_at: nowIso,
        })
        .eq("id", input.amendmentId)
        .eq("status", "PENDING");
      if (updated.error) return { success: false, error: updated.error.message };
      await supabase.from("approval_logs").insert({
        document_id: text(row.document_id),
        action: "REJECTED",
        actor_id: admin.admin.userId,
        comments: `[ปฏิเสธแก้ไข SO ${text(row.amendment_no)}] ${input.comment?.trim() || ""}`,
      });
      await insertAuditLog({
        tableName: "documents",
        recordId: text(row.document_id),
        action: "UPDATE",
        newData: { so_amendment_rejected: text(row.amendment_no), comment: input.comment?.trim() || null },
      });
      revalidatePath(`/sales/${encodeURIComponent(docNo)}`);
      revalidatePath("/approvals");
      return { success: true, error: null };
    }

    const docResult = await getDocumentById(text(row.document_id));
    if (docResult.error || !docResult.data) return { success: false, error: docResult.error || "ไม่พบใบสั่งขาย" };
    const eligible = await checkIssuedSoAmendmentEligibility(docResult.data);
    if (!eligible.eligible) return { success: false, error: eligible.reason };
    const payload = asRecord(row.proposed_payload_json);
    const items = asArray(payload.items) as SoAmendmentLineSnapshot[];
    const applyError = await applySoAmendmentToDatabase({
      doc: docResult.data,
      payload: {
        contactId: text(payload.contactId) || null,
        contactPersonId: text(payload.contactPersonId) || null,
        docDate: text(payload.docDate) || docResult.data.doc_date,
        handwrittenDocRef: text(payload.handwrittenDocRef) || null,
        notes: text(payload.notes) || null,
        discountText: text(payload.discountText) || null,
        vatType: (text(payload.vatType) as VatCalculationType) || "EXCLUSIVE",
        shippingMethod: text(payload.shippingMethod) || null,
        salesChannel: text(payload.salesChannel) || "STORE",
        ecommerceOrderNo: text(payload.ecommerceOrderNo) || null,
        ecommerceBuyerName: text(payload.ecommerceBuyerName) || null,
        trackingNo: text(payload.trackingNo) || null,
        oneTimeAddress: text(payload.oneTimeAddress) || null,
        mockupImageUrl: text(payload.mockupImageUrl) || null,
        items,
      },
      revisionNo: num(row.revision_no) || 1,
    });
    if (applyError) return { success: false, error: applyError };
    const updated = await supabase
      .from("sales_order_amendment_requests")
      .update({
        status: "APPROVED",
        reviewed_by: admin.admin.userId,
        reviewed_by_name: admin.admin.displayName,
        reviewed_at: nowIso,
        review_comment: input.comment?.trim() || null,
        updated_at: nowIso,
      })
      .eq("id", input.amendmentId)
      .eq("status", "PENDING");
    if (updated.error) return { success: false, error: updated.error.message };
    await supabase.from("approval_logs").insert({
      document_id: text(row.document_id),
      action: "APPROVED",
      actor_id: admin.admin.userId,
      comments: `[อนุมัติแก้ไข SO ${text(row.amendment_no)}] ${input.comment || text(row.reason_detail)}`,
    });
    await insertAuditLog({
      tableName: "documents",
      recordId: text(row.document_id),
      action: "UPDATE",
      newData: { so_amendment_approved: text(row.amendment_no) },
    });
    revalidatePath(`/sales/${encodeURIComponent(docNo)}`);
    revalidatePath("/approvals");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "พิจารณาคำขอแก้ไขไม่สำเร็จ" };
  }
}

export async function cancelPendingSoAmendmentAction(
  amendmentId: string,
): Promise<{ success: boolean; error: string | null }> {
  try {
    const actor = await loadActor();
    if (!actor.ok) return { success: false, error: actor.error };
    const supabase = createSupabaseServerClient();
    const loaded = await supabase
      .from("sales_order_amendment_requests")
      .select("id, document_id, doc_no, requested_by, status")
      .eq("id", amendmentId)
      .maybeSingle();
    if (loaded.error || !loaded.data) return { success: false, error: "ไม่พบคำขอแก้ไข" };
    if (text(loaded.data.status) !== "PENDING") return { success: false, error: "ยกเลิกได้เฉพาะคำขอที่รออนุมัติ" };
    if (!actor.isAdmin && text(loaded.data.requested_by) !== actor.userId) {
      return { success: false, error: "ยกเลิกคำขอได้เฉพาะผู้ขอหรือผู้บริหาร" };
    }
    const updated = await supabase
      .from("sales_order_amendment_requests")
      .update({ status: "CANCELLED", updated_at: new Date().toISOString() })
      .eq("id", amendmentId)
      .eq("status", "PENDING");
    if (updated.error) return { success: false, error: updated.error.message };
    revalidatePath(`/sales/${encodeURIComponent(text(loaded.data.doc_no))}`);
    revalidatePath("/approvals");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "ยกเลิกคำขอไม่สำเร็จ" };
  }
}

export async function listPendingSoAmendmentsForApprovalCenterAction(): Promise<{
  data: SoAmendmentRecordDto[];
  error: string | null;
}> {
  try {
    const admin = await requireAdmin();
    if (!admin.ok) return { data: [], error: admin.error };
    const supabase = createSupabaseServerClient();
    const listed = await supabase
      .from("sales_order_amendment_requests")
      .select("*")
      .eq("status", "PENDING")
      .order("created_at", { ascending: false });
    if (listed.error) return { data: [], error: listed.error.message };
    const rows = listed.data ?? [];
    const documentIds = [...new Set(rows.map((row) => text(row.document_id)).filter(Boolean))];
    const docs = documentIds.length > 0
      ? await supabase.from("documents").select("id, contact_id").in("id", documentIds)
      : { data: [] as { id: string; contact_id: string | null }[] };
    const contactIds = [...new Set((docs.data ?? []).map((row) => text(row.contact_id)).filter(Boolean))];
    const contacts = contactIds.length > 0
      ? await supabase.from("contacts").select("id, company_name").in("id", contactIds)
      : { data: [] as { id: string; company_name: string | null }[] };
    const contactName = new Map((contacts.data ?? []).map((row) => [text(row.id), text(row.company_name) || "ลูกค้า"]));
    const docContact = new Map((docs.data ?? []).map((row) => [text(row.id), contactName.get(text(row.contact_id)) || "ลูกค้า"]));
    return {
      data: rows.map((row) => mapDto(row as AmendmentRow, docContact.get(text(row.document_id)) || "ลูกค้า")),
      error: null,
    };
  } catch (error) {
    return { data: [], error: error instanceof Error ? error.message : "โหลดคำขอแก้ไขใบสั่งขายไม่สำเร็จ" };
  }
}
