"use server";

import { revalidatePath } from "next/cache";
import * as XLSX from "xlsx";
import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { isSchemaUnavailable, schemaAdmin, schemaErrorMessage } from "@/lib/holding/schema-db";
import {
  appealDaysRemaining,
  calculateLeaseStampDuty,
  calculateRentInvoiceAmounts,
  computeAppealDeadlineIso,
  currentPeriodYm,
  dueDateForPeriod,
  isLandTaxMisclassification,
  leaseDaysUntilExpiry,
  mapLandTaxUsageCategory,
  normalizeElectricCaNo,
  normalizeWaterAccountNo,
  parseBulkQuickUnitsText,
  parseKbankStatementRows,
  rankInvoiceCandidatesForSlip,
} from "@/lib/property/prop-math";
import {
  logUnifiedIamHrAudit,
  parseJpegOrImageBase64,
  resolveUnifiedHrKycDocSignedUrl,
  uploadUnifiedHrKycDoc,
} from "@/lib/system/iam/hr-kyc-vault";
import { scanUnifiedThaiIdCardFromBuffer } from "@/lib/system/iam/kyc-ocr";
import { legalEntityNameThForWorkspace } from "@/types/iam-kyc";
import type { HrKycVaultPreview, UnifiedKycIdCardOcrResult } from "@/types/iam-kyc";
import { calculateThaiLandAndBuildingTax } from "@/lib/system/pure/depreciation-and-capex-math";
import { compactAccountHint } from "@/lib/system/pure/masked-account-match";
import { buildTransferSlipFingerprint } from "@/lib/system/pure/slip-reconcile-math";
import { calculateSecurityDepositSettlement } from "@/lib/system/pure/tax-and-deposit-math";
import { nextHoldingDocumentNo } from "@/lib/system/server/document-sequence";
import { runSystemTransferSlipOcr } from "@/lib/system/server/ocr-presets";
import { signStoragePaths } from "@/lib/system/server/signed-storage-cache";
import { uploadToCorporateVault } from "@/lib/system/server/vault-and-media";
import type { CorporateDocumentRow, HoldingBankAccountRow, VaultDocCategory, WorkspaceKey } from "@/types/holding";
import type {
  ImportPropKbankStatementInput,
  LandEstateUpsertInput,
  LandTaxAssessmentUpsertInput,
  LeaseMoveOutSettleInput,
  MatchPropStatementLineInput,
  PropertyActionResult,
  PropertyDeedOcrResult,
  PropertyHouseBookOcrResult,
  PropertySlipOcrInput,
  PropertySlipOcrResult,
  PropertyVaultKind,
  PropertyWorkspacePayload,
  PropLandEstateRow,
  PropLandTaxAssessmentRow,
  PropLeaseContractRow,
  PropRentInvoiceRow,
  PropRentPaymentRow,
  PropRentalUnitRow,
  PropStatementLineRow,
  PropTenantDocumentRow,
  PropTenantRow,
  PropUnitHoldingExpenseRow,
  RecordRentOrDepositPaymentInput,
  RentInvoiceAdjustmentInput,
  RentalUnitUpsertInput,
  TenantLeaseUpsertInput,
  UnitHoldingExpenseUpsertInput,
} from "@/types/property";

const VAULT_KINDS = new Set<PropertyVaultKind>([
  "DEED_FRONT",
  "DEED_BACK",
  "HOUSE_BOOK_FRONT",
  "HOUSE_BOOK_HEAD",
  "PDS_NOTICE",
  "LAND_TAX_RECEIPT",
  "LEASE_CONTRACT",
]);

function rethrowNavigation(error: unknown): void {
  const digest = error && typeof error === "object" && "digest" in error
    ? String((error as { digest?: unknown }).digest ?? "")
    : "";
  if (digest.includes("NEXT_REDIRECT") || digest.includes("NEXT_HTTP_ERROR_FALLBACK")) throw error;
}

function empty<T>(data: T, error: string | null = null, schemaReady = true): PropertyActionResult<T> {
  return { data, error, schemaReady };
}

function asRows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data)
    ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    : [];
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function textOrNull(value: unknown): string | null {
  const raw = text(value);
  return raw || null;
}

function num(value: unknown, fallback = 0): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : fallback;
}

function numOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function bool(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

function textArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  return [];
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayIso(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

function periodOf(dateIso: string): string {
  return dateIso.slice(0, 7);
}

function asciiToken(value: string, fallback: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned.slice(0, 40) || fallback;
}

function revalidateProperty(): void {
  revalidatePath("/property");
  revalidatePath("/holding/vault");
}

function vaultCategoryOf(kind: PropertyVaultKind): VaultDocCategory {
  if (kind === "PDS_NOTICE" || kind === "LAND_TAX_RECEIPT") return "TAX_FINANCE";
  if (kind === "LEASE_CONTRACT") return "CONTRACT_LICENSE";
  return "LAND_DEED";
}

function vaultFolderOf(kind: PropertyVaultKind): string {
  if (kind === "DEED_FRONT" || kind === "DEED_BACK") return "deeds";
  if (kind === "HOUSE_BOOK_FRONT" || kind === "HOUSE_BOOK_HEAD") return "house-books";
  if (kind === "LEASE_CONTRACT") return "leases";
  return "land-tax";
}

function mapCorporateDocument(row: Record<string, unknown>, entityName: string | null): CorporateDocumentRow | null {
  const id = text(row.id);
  const fileStoragePath = text(row.file_storage_path);
  const docCategory = text(row.doc_category) as VaultDocCategory;
  if (!id || !fileStoragePath || !docCategory) return null;
  const size = Number(row.file_size_bytes);
  const workspace = text(row.workspace_key) as WorkspaceKey;
  return {
    id,
    legal_entity_id: textOrNull(row.legal_entity_id),
    entity_name: entityName,
    workspace_key: workspace || "prop",
    doc_category: docCategory,
    title: text(row.title) || "เอกสารบริษัท",
    doc_ref_no: textOrNull(row.doc_ref_no),
    issue_date: textOrNull(row.issue_date),
    expiry_date: textOrNull(row.expiry_date),
    file_storage_path: fileStoragePath,
    file_mime_type: textOrNull(row.file_mime_type),
    file_size_bytes: Number.isFinite(size) ? size : null,
    tags: textArray(row.tags),
    notes: textOrNull(row.notes),
    uploaded_by: textOrNull(row.uploaded_by),
    is_archived: row.is_archived === true,
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
  };
}

function mapBank(row: Record<string, unknown>): HoldingBankAccountRow {
  return {
    id: text(row.id),
    legal_entity_id: textOrNull(row.legal_entity_id),
    business_unit_code: textOrNull(row.business_unit_code),
    workspace_key: (text(row.workspace_key) || "prop") as WorkspaceKey,
    branch_code: textOrNull(row.branch_code),
    bank_code: textOrNull(row.bank_code),
    bank_name: text(row.bank_name),
    account_no: text(row.account_no),
    account_name: text(row.account_name),
    branch_name: textOrNull(row.branch_name),
    qr_image_url: textOrNull(row.qr_image_url),
    qr_storage_path: textOrNull(row.qr_storage_path),
    qr_label: textOrNull(row.qr_label),
    is_qr_customer_visible: bool(row.is_qr_customer_visible),
    promptpay_id: textOrNull(row.promptpay_id),
    payment_instruction: textOrNull(row.payment_instruction),
    effective_from: textOrNull(row.effective_from),
    effective_to: textOrNull(row.effective_to),
    is_default_receiving: bool(row.is_default_receiving),
    is_active: row.is_active !== false,
    sort_order: num(row.sort_order, 10),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
  };
}

async function loadLimwonwiwat() {
  const found = await schemaAdmin()
    .schema("holding")
    .from("legal_entities")
    .select("id, entity_code, entity_name_th, tax_id, head_office_address")
    .eq("entity_code", "LIMWONWIWAT")
    .maybeSingle();
  const row = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
  if (!row) return null;
  return {
    id: text(row.id),
    entity_code: text(row.entity_code),
    entity_name_th: text(row.entity_name_th),
    tax_id: textOrNull(row.tax_id),
    head_office_address: textOrNull(row.head_office_address),
  };
}

function emptyWorkspace(periodYm: string): PropertyWorkspacePayload {
  return {
    periodYm,
    entity: null,
    bankAccounts: [],
    estates: [],
    units: [],
    assessments: [],
    tenants: [],
    leases: [],
    invoices: [],
    payments: [],
    statementLines: [],
    holdingExpenses: [],
    tenantDocuments: [],
    kpis: {
      unitCount: 0,
      occupiedCount: 0,
      vacantCount: 0,
      unpaidInvoiceCount: 0,
      unpaidNetAmount: 0,
      unverifiedDepositCount: 0,
      pendingTaxCount: 0,
      unmatchedStatementCount: 0,
    },
  };
}

export async function getPropertyWorkspaceAction(
  periodYm?: string,
): Promise<PropertyActionResult<PropertyWorkspacePayload>> {
  const period = /^\d{4}-\d{2}$/.test(String(periodYm ?? "")) ? String(periodYm) : currentPeriodYm();
  try {
    await requireSuperAdmin();
    const admin = schemaAdmin();
    const entity = await loadLimwonwiwat();
    const [
      banks,
      estates,
      units,
      assessments,
      tenants,
      leases,
      invoices,
      payments,
      statements,
      expenses,
      tenantDocs,
    ] = await Promise.all([
      admin.schema("holding").from("bank_accounts").select("*").eq("workspace_key", "prop").limit(100),
      admin.schema("prop").from("land_estates").select("*").order("estate_code", { ascending: true }).limit(500),
      admin.schema("prop").from("rental_units").select("*").order("sort_order", { ascending: true }).limit(500),
      admin.schema("prop").from("land_tax_assessments").select("*").order("tax_year_be", { ascending: false }).limit(500),
      admin.schema("prop").from("tenants").select("*").order("tenant_code", { ascending: true }).limit(500),
      admin.schema("prop").from("lease_contracts").select("*").order("contract_no", { ascending: true }).limit(500),
      admin.schema("prop").from("rent_invoices").select("*").order("invoice_no", { ascending: true }).limit(500),
      admin.schema("prop").from("rent_payments").select("*").order("transfer_date", { ascending: false }).limit(500),
      admin.schema("prop").from("bank_statement_lines").select("*").order("tx_date", { ascending: false }).limit(500),
      admin.schema("prop").from("unit_holding_expenses").select("*").order("expense_date", { ascending: false }).limit(500),
      admin.schema("prop").from("tenant_documents").select("*").order("created_at", { ascending: false }).limit(500),
    ]);
    const firstError = [banks, estates, units, assessments, tenants, leases, invoices, payments, statements, expenses, tenantDocs]
      .map((item) => item.error)
      .find(Boolean);
    if (firstError) {
      return empty(emptyWorkspace(period), schemaErrorMessage(firstError, "อ่านข้อมูลบ้านเช่าไม่สำเร็จ"), !isSchemaUnavailable(firstError));
    }

    const vaultIds = new Set<string>();
    const vaultPaths: string[] = [];
    const slipPaths: string[] = [];
    for (const row of asRows(estates.data)) {
      for (const key of ["deed_front_vault_doc_id", "deed_back_vault_doc_id"]) {
        const id = text(row[key]);
        if (id) vaultIds.add(id);
      }
      for (const key of ["deed_front_storage_path", "deed_back_storage_path"]) {
        const path = text(row[key]);
        if (path) vaultPaths.push(path);
      }
    }
    for (const row of asRows(units.data)) {
      for (const key of ["house_book_front_vault_doc_id", "house_book_head_vault_doc_id"]) {
        const id = text(row[key]);
        if (id) vaultIds.add(id);
      }
      for (const key of ["house_book_front_storage_path", "house_book_head_storage_path"]) {
        const path = text(row[key]);
        if (path) vaultPaths.push(path);
      }
    }
    for (const row of asRows(assessments.data)) {
      for (const key of ["pds_notice_vault_doc_id", "tax_receipt_vault_doc_id"]) {
        const id = text(row[key]);
        if (id) vaultIds.add(id);
      }
      for (const key of ["pds_notice_storage_path", "tax_receipt_storage_path"]) {
        const path = text(row[key]);
        if (path) vaultPaths.push(path);
      }
    }
    for (const row of asRows(leases.data)) {
      const id = text(row.contract_vault_doc_id);
      if (id) vaultIds.add(id);
      const path = text(row.contract_vault_path);
      if (path) vaultPaths.push(path);
    }
    for (const row of asRows(tenantDocs.data)) {
      const id = text(row.vault_doc_id);
      if (id) vaultIds.add(id);
      const path = text(row.file_storage_path);
      if (path) vaultPaths.push(path);
    }
    for (const row of asRows(payments.data)) {
      const path = text(row.slip_storage_path);
      if (path) slipPaths.push(path);
    }

    const docsById = new Map<string, CorporateDocumentRow>();
    if (vaultIds.size > 0) {
      const docs = await admin
        .schema("holding")
        .from("corporate_documents")
        .select("id, legal_entity_id, workspace_key, doc_category, title, doc_ref_no, issue_date, expiry_date, file_storage_path, file_mime_type, file_size_bytes, tags, notes, uploaded_by, is_archived, created_at, updated_at")
        .in("id", [...vaultIds])
        .limit(500);
      for (const row of asRows(docs.data)) {
        const mapped = mapCorporateDocument(row, entity?.entity_name_th ?? null);
        if (mapped) {
          docsById.set(mapped.id, mapped);
          vaultPaths.push(mapped.file_storage_path);
        }
      }
    }

    const [vaultSigned, slipSigned] = await Promise.all([
      signStoragePaths("corporate_vault", vaultPaths),
      signStoragePaths("financial_slips", slipPaths),
    ]);

    const estateRows: PropLandEstateRow[] = asRows(estates.data).map((row) => {
      const frontId = textOrNull(row.deed_front_vault_doc_id);
      const backId = textOrNull(row.deed_back_vault_doc_id);
      const frontPath = textOrNull(row.deed_front_storage_path);
      const backPath = textOrNull(row.deed_back_storage_path);
      return {
        id: text(row.id),
        estate_code: text(row.estate_code),
        estate_name_th: text(row.estate_name_th),
        usage_category: text(row.usage_category),
        expense_target_workspace: text(row.expense_target_workspace) || "prop",
        province: textOrNull(row.province),
        district: textOrNull(row.district),
        subdistrict: textOrNull(row.subdistrict),
        local_tax_authority: textOrNull(row.local_tax_authority),
        notes: textOrNull(row.notes),
        is_active: row.is_active !== false,
        created_at: text(row.created_at),
        updated_at: text(row.updated_at),
        title_deed_no: textOrNull(row.title_deed_no),
        land_no: textOrNull(row.land_no),
        survey_page_no: textOrNull(row.survey_page_no),
        cadastral_sheet: textOrNull(row.cadastral_sheet),
        area_rai: num(row.area_rai),
        area_ngan: num(row.area_ngan),
        area_sq_wah: num(row.area_sq_wah),
        owner_holder_name: textOrNull(row.owner_holder_name),
        lessor_legal_right_note: textOrNull(row.lessor_legal_right_note),
        appraised_value_baht: num(row.appraised_value_baht),
        is_individual_owner: bool(row.is_individual_owner),
        vacant_consecutive_years: num(row.vacant_consecutive_years),
        deed_front_vault_doc_id: frontId,
        deed_front_storage_path: frontPath,
        deed_back_vault_doc_id: backId,
        deed_back_storage_path: backPath,
        deed_front_signed_url: frontPath ? vaultSigned[frontPath] ?? null : null,
        deed_back_signed_url: backPath ? vaultSigned[backPath] ?? null : null,
        deed_front_document: frontId ? docsById.get(frontId) ?? null : null,
        deed_back_document: backId ? docsById.get(backId) ?? null : null,
      };
    });

    const unitRows: PropRentalUnitRow[] = asRows(units.data).map((row) => {
      const frontId = textOrNull(row.house_book_front_vault_doc_id);
      const headId = textOrNull(row.house_book_head_vault_doc_id);
      const frontPath = textOrNull(row.house_book_front_storage_path);
      const headPath = textOrNull(row.house_book_head_storage_path);
      return {
        id: text(row.id),
        unit_code: text(row.unit_code),
        house_no: text(row.house_no),
        unit_name_th: text(row.unit_name_th),
        unit_type: text(row.unit_type) || "HOUSE",
        estate_id: textOrNull(row.estate_id),
        zone_label: textOrNull(row.zone_label),
        address: textOrNull(row.address),
        house_reg_code_11: textOrNull(row.house_reg_code_11),
        house_reg_office: textOrNull(row.house_reg_office),
        house_head_name: textOrNull(row.house_head_name),
        building_structure_type: text(row.building_structure_type) || "CONCRETE",
        usable_area_sqm: numOrNull(row.usable_area_sqm),
        built_year_be: numOrNull(row.built_year_be),
        house_book_front_vault_doc_id: frontId,
        house_book_front_storage_path: frontPath,
        house_book_head_vault_doc_id: headId,
        house_book_head_storage_path: headPath,
        standard_monthly_rent: num(row.standard_monthly_rent),
        standard_deposit_months: num(row.standard_deposit_months, 1),
        occupancy_status: text(row.occupancy_status) || "OCCUPIED",
        water_authority: text(row.water_authority) || "PWA",
        water_meter_no: textOrNull(row.water_meter_no),
        water_account_no: textOrNull(row.water_account_no),
        last_water_reading: numOrNull(row.last_water_reading),
        water_holder_name: textOrNull(row.water_holder_name),
        electric_authority: text(row.electric_authority) || "PEA",
        electric_meter_no: textOrNull(row.electric_meter_no),
        electric_ca_no: textOrNull(row.electric_ca_no),
        last_electric_reading: numOrNull(row.last_electric_reading),
        electric_holder_name: textOrNull(row.electric_holder_name),
        meter_checked_at: textOrNull(row.meter_checked_at),
        notes: textOrNull(row.notes),
        sort_order: num(row.sort_order, 10),
        is_active: row.is_active !== false,
        created_at: text(row.created_at),
        updated_at: text(row.updated_at),
        house_book_front_signed_url: frontPath ? vaultSigned[frontPath] ?? null : null,
        house_book_head_signed_url: headPath ? vaultSigned[headPath] ?? null : null,
        house_book_front_document: frontId ? docsById.get(frontId) ?? null : null,
        house_book_head_document: headId ? docsById.get(headId) ?? null : null,
      };
    });

    const assessmentRows: PropLandTaxAssessmentRow[] = asRows(assessments.data).map((row) => {
      const noticeId = textOrNull(row.pds_notice_vault_doc_id);
      const receiptId = textOrNull(row.tax_receipt_vault_doc_id);
      const noticePath = textOrNull(row.pds_notice_storage_path);
      const receiptPath = textOrNull(row.tax_receipt_storage_path);
      const billed = num(row.authority_billed_tax);
      const estimated = num(row.system_estimated_tax);
      return {
        id: text(row.id),
        tax_year_be: num(row.tax_year_be),
        estate_id: text(row.estate_id),
        unit_id: textOrNull(row.unit_id),
        pds_doc_no: textOrNull(row.pds_doc_no),
        assessed_usage_by_authority: textOrNull(row.assessed_usage_by_authority),
        actual_usage_category: textOrNull(row.actual_usage_category),
        notice_received_date: textOrNull(row.notice_received_date),
        appeal_deadline_date: textOrNull(row.appeal_deadline_date),
        payment_due_date: textOrNull(row.payment_due_date),
        system_estimated_tax: estimated,
        authority_billed_tax: billed,
        final_paid_tax: num(row.final_paid_tax),
        tax_payer_party: text(row.tax_payer_party) || "LANDLORD",
        audit_status: text(row.audit_status) || "PENDING_REVIEW",
        pds_notice_vault_doc_id: noticeId,
        pds_notice_storage_path: noticePath,
        tax_receipt_vault_doc_id: receiptId,
        tax_receipt_storage_path: receiptPath,
        notes: textOrNull(row.notes),
        created_at: text(row.created_at),
        updated_at: text(row.updated_at),
        pds_notice_signed_url: noticePath ? vaultSigned[noticePath] ?? null : null,
        tax_receipt_signed_url: receiptPath ? vaultSigned[receiptPath] ?? null : null,
        pds_notice_document: noticeId ? docsById.get(noticeId) ?? null : null,
        tax_receipt_document: receiptId ? docsById.get(receiptId) ?? null : null,
        appeal_days_remaining: appealDaysRemaining(textOrNull(row.appeal_deadline_date)),
        misclassification_alert: isLandTaxMisclassification({
          assessedUsage: textOrNull(row.assessed_usage_by_authority),
          actualUsage: textOrNull(row.actual_usage_category),
          authorityBilledTax: billed,
          systemEstimatedTax: estimated,
        }),
      };
    });

    const tenantRows: PropTenantRow[] = asRows(tenants.data).map((row) => ({
      id: text(row.id),
      tenant_code: text(row.tenant_code),
      tenant_type: text(row.tenant_type) || "INDIVIDUAL",
      display_name: text(row.display_name),
      legal_full_name: textOrNull(row.legal_full_name),
      nickname: textOrNull(row.nickname),
      tax_id_or_citizen_id: textOrNull(row.tax_id_or_citizen_id),
      vat_branch_code: text(row.vat_branch_code) || "00000",
      phone: textOrNull(row.phone),
      line_display_name: textOrNull(row.line_display_name),
      line_user_id: textOrNull(row.line_user_id),
      id_card_vault_path: textOrNull(row.id_card_vault_path),
      kyc_recovery_status: text(row.kyc_recovery_status) || "PENDING_FLOOD_RECOVERY",
      payer_account_hints: textArray(row.payer_account_hints),
      payer_names: textArray(row.payer_names),
      notes: textOrNull(row.notes),
      is_active: row.is_active !== false,
      created_at: text(row.created_at),
      updated_at: text(row.updated_at),
      registered_address: textOrNull(row.registered_address),
      birth_date: textOrNull(row.birth_date),
      id_card_expiry_date: textOrNull(row.id_card_expiry_date),
      is_lifetime_id_card: bool(row.is_lifetime_id_card),
      has_id_card_in_vault: Boolean(textOrNull(row.id_card_vault_path)),
    }));

    const leaseRows: PropLeaseContractRow[] = asRows(leases.data).map((row) => {
      const docId = textOrNull(row.contract_vault_doc_id);
      const path = textOrNull(row.contract_vault_path);
      return {
        id: text(row.id),
        contract_no: text(row.contract_no),
        unit_id: text(row.unit_id),
        tenant_id: text(row.tenant_id),
        legal_entity_id: textOrNull(row.legal_entity_id),
        receiving_bank_account_id: textOrNull(row.receiving_bank_account_id),
        lease_origin: text(row.lease_origin) || "LEGACY_PRE_2570",
        lease_usage_purpose: text(row.lease_usage_purpose) || "RESIDENTIAL",
        land_tax_borne_by: text(row.land_tax_borne_by) || "LANDLORD",
        contract_status: text(row.contract_status) || "ACTIVE",
        start_date: textOrNull(row.start_date),
        end_date: textOrNull(row.end_date),
        corporate_cutover_date: text(row.corporate_cutover_date) || "2027-01-01",
        monthly_rent: num(row.monthly_rent),
        billing_due_day: num(row.billing_due_day, 5),
        vat_mode: text(row.vat_mode) || "EXEMPT",
        wht_rate_pct: num(row.wht_rate_pct),
        wht_borne_mode: text(row.wht_borne_mode) || "DEDUCTED",
        late_fee_per_month: num(row.late_fee_per_month),
        agreed_deposit_amount: numOrNull(row.agreed_deposit_amount),
        deposit_months: numOrNull(row.deposit_months),
        deposit_holder_type: text(row.deposit_holder_type) || "LEGACY_INDIVIDUAL",
        deposit_verification_status: text(row.deposit_verification_status) || "UNVERIFIED_FLOOD_LOSS",
        deposit_receipt_doc_no: textOrNull(row.deposit_receipt_doc_no),
        deposit_received_date: textOrNull(row.deposit_received_date),
        deposit_deducted_amount: num(row.deposit_deducted_amount),
        deposit_refunded_amount: num(row.deposit_refunded_amount),
        deposit_evidence_note: textOrNull(row.deposit_evidence_note),
        move_in_water_reading: numOrNull(row.move_in_water_reading),
        move_in_electric_reading: numOrNull(row.move_in_electric_reading),
        move_out_water_reading: numOrNull(row.move_out_water_reading),
        move_out_electric_reading: numOrNull(row.move_out_electric_reading),
        stamp_duty_amount: num(row.stamp_duty_amount),
        is_stamp_duty_affixed: bool(row.is_stamp_duty_affixed),
        contract_vault_doc_id: docId,
        contract_vault_path: path,
        notes: textOrNull(row.notes),
        created_at: text(row.created_at),
        updated_at: text(row.updated_at),
        contract_signed_url: path ? vaultSigned[path] ?? null : null,
        contract_document: docId ? docsById.get(docId) ?? null : null,
        contract_workflow_status: text(row.contract_workflow_status) || "NONE",
        handover_items_note: textOrNull(row.handover_items_note),
        expiry_days_remaining: leaseDaysUntilExpiry(textOrNull(row.end_date)),
      };
    });

    const tenantDocumentRows: PropTenantDocumentRow[] = asRows(tenantDocs.data).map((row) => {
      const docId = textOrNull(row.vault_doc_id);
      const path = text(row.file_storage_path);
      return {
        id: text(row.id),
        tenant_id: text(row.tenant_id),
        lease_id: textOrNull(row.lease_id),
        unit_id: textOrNull(row.unit_id),
        vault_doc_id: docId,
        doc_kind: text(row.doc_kind) || "SIGNED_CONTRACT",
        doc_status: text(row.doc_status) || "DRAFT_REVIEW",
        title: text(row.title),
        file_storage_path: path,
        file_mime_type: text(row.file_mime_type) || "application/pdf",
        file_size_bytes: numOrNull(row.file_size_bytes),
        notes: textOrNull(row.notes),
        created_at: text(row.created_at),
        signed_url: path ? vaultSigned[path] ?? null : null,
        corporate_document: docId ? docsById.get(docId) ?? null : null,
      };
    });

    const invoiceRows: PropRentInvoiceRow[] = asRows(invoices.data).map((row) => ({
      id: text(row.id),
      invoice_no: text(row.invoice_no),
      period_ym: text(row.period_ym),
      lease_id: text(row.lease_id),
      unit_id: text(row.unit_id),
      tenant_id: text(row.tenant_id),
      invoice_date: text(row.invoice_date),
      due_date: text(row.due_date),
      base_rent_amount: num(row.base_rent_amount),
      extra_charge_amount: num(row.extra_charge_amount),
      extra_charge_note: textOrNull(row.extra_charge_note),
      discount_amount: num(row.discount_amount),
      gross_amount: num(row.gross_amount),
      vat_amount: num(row.vat_amount),
      wht_rate_pct: num(row.wht_rate_pct),
      expected_wht_amount: num(row.expected_wht_amount),
      expected_net_transfer: num(row.expected_net_transfer),
      paid_amount: num(row.paid_amount),
      payment_status: text(row.payment_status) || "UNPAID",
      wht_cert_status: text(row.wht_cert_status) || "NOT_REQUIRED",
      receipt_no: textOrNull(row.receipt_no),
      paid_at: textOrNull(row.paid_at),
      notes: textOrNull(row.notes),
      created_at: text(row.created_at),
      updated_at: text(row.updated_at),
    }));

    const paymentRows: PropRentPaymentRow[] = asRows(payments.data).map((row) => {
      const path = textOrNull(row.slip_storage_path);
      return {
        id: text(row.id),
        payment_no: text(row.payment_no),
        payment_kind: text(row.payment_kind) || "RENT",
        invoice_id: textOrNull(row.invoice_id),
        lease_id: textOrNull(row.lease_id),
        unit_id: textOrNull(row.unit_id),
        tenant_id: textOrNull(row.tenant_id),
        receiving_bank_account_id: textOrNull(row.receiving_bank_account_id),
        receiving_channel_bucket: text(row.receiving_channel_bucket) || "CORP_KBANK",
        transfer_date: text(row.transfer_date),
        transfer_time: textOrNull(row.transfer_time),
        amount_received: num(row.amount_received),
        rent_allocated_amount: num(row.rent_allocated_amount),
        deposit_allocated_amount: num(row.deposit_allocated_amount),
        wht_deducted_amount: num(row.wht_deducted_amount),
        trans_ref: textOrNull(row.trans_ref),
        slip_fingerprint: textOrNull(row.slip_fingerprint),
        sender_bank: textOrNull(row.sender_bank),
        sender_name: textOrNull(row.sender_name),
        sender_account_hint: textOrNull(row.sender_account_hint),
        payee_name: textOrNull(row.payee_name),
        payee_account: textOrNull(row.payee_account),
        slip_storage_bucket: text(row.slip_storage_bucket) || "financial_slips",
        slip_storage_path: path,
        statement_line_id: textOrNull(row.statement_line_id),
        recorded_by: textOrNull(row.recorded_by),
        notes: textOrNull(row.notes),
        created_at: text(row.created_at),
        slip_signed_url: path ? slipSigned[path] ?? null : null,
      };
    });

    const statementRows: PropStatementLineRow[] = asRows(statements.data).map((row) => ({
      id: text(row.id),
      bank_account_id: textOrNull(row.bank_account_id),
      bank_code: text(row.bank_code) || "KBANK",
      account_no: textOrNull(row.account_no),
      tx_date: text(row.tx_date),
      tx_time: textOrNull(row.tx_time),
      description: textOrNull(row.description),
      channel: textOrNull(row.channel),
      deposit_amount: num(row.deposit_amount),
      withdrawal_amount: num(row.withdrawal_amount),
      balance_amount: numOrNull(row.balance_amount),
      payer_hint: textOrNull(row.payer_hint),
      row_hash: text(row.row_hash),
      match_status: text(row.match_status) || "UNMATCHED",
      matched_payment_id: textOrNull(row.matched_payment_id),
      matched_invoice_id: textOrNull(row.matched_invoice_id),
      notes: textOrNull(row.notes),
      created_at: text(row.created_at),
    }));

    const expenseRows: PropUnitHoldingExpenseRow[] = asRows(expenses.data).map((row) => ({
      id: text(row.id),
      unit_id: text(row.unit_id),
      expense_date: text(row.expense_date),
      period_ym: text(row.period_ym),
      expense_category: text(row.expense_category) || "WATER_ELECTRIC_MIN",
      water_amount: num(row.water_amount),
      electric_amount: num(row.electric_amount),
      other_amount: num(row.other_amount),
      total_amount: num(row.total_amount),
      paid_from_bank_account_id: textOrNull(row.paid_from_bank_account_id),
      bill_ref_no: textOrNull(row.bill_ref_no),
      receipt_storage_path: textOrNull(row.receipt_storage_path),
      notes: textOrNull(row.notes),
      created_at: text(row.created_at),
    }));

    const periodInvoices = invoiceRows.filter((row) => row.period_ym === period);
    const unpaid = periodInvoices.filter((row) => row.payment_status === "UNPAID" || row.payment_status === "PARTIAL");
    const payload: PropertyWorkspacePayload = {
      periodYm: period,
      entity,
      bankAccounts: asRows(banks.data).map(mapBank),
      estates: estateRows,
      units: unitRows,
      assessments: assessmentRows,
      tenants: tenantRows,
      leases: leaseRows,
      invoices: invoiceRows,
      payments: paymentRows,
      statementLines: statementRows,
      holdingExpenses: expenseRows,
      tenantDocuments: tenantDocumentRows,
      kpis: {
        unitCount: unitRows.filter((row) => row.is_active).length,
        occupiedCount: unitRows.filter((row) => row.occupancy_status === "OCCUPIED").length,
        vacantCount: unitRows.filter((row) => row.occupancy_status === "VACANT").length,
        unpaidInvoiceCount: unpaid.length,
        unpaidNetAmount: unpaid.reduce((sum, row) => sum + Math.max(0, row.expected_net_transfer - row.paid_amount), 0),
        unverifiedDepositCount: leaseRows.filter((row) => row.deposit_verification_status === "UNVERIFIED_FLOOD_LOSS").length,
        pendingTaxCount: assessmentRows.filter((row) => row.audit_status === "PENDING_REVIEW" || row.audit_status === "DISCREPANCY_APPEALING").length,
        unmatchedStatementCount: statementRows.filter((row) => row.match_status === "UNMATCHED" && row.deposit_amount > 0).length,
      },
    };
    return empty(payload);
  } catch (error) {
    rethrowNavigation(error);
    return empty(emptyWorkspace(period), error instanceof Error ? error.message : "อ่านข้อมูลบ้านเช่าไม่สำเร็จ", false);
  }
}

export async function upsertLandEstateAction(
  input: LandEstateUpsertInput,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const estateCode = text(input.estate_code);
    const estateName = text(input.estate_name_th);
    if (!estateCode || !estateName) return empty({ id: null }, "กรุณาระบุรหัสแปลงและชื่อแปลง");
    const admin = schemaAdmin();
    const existingId = text(input.id);
    let existing: Record<string, unknown> | null = null;
    if (existingId) {
      const found = await admin.schema("prop").from("land_estates").select("*").eq("id", existingId).maybeSingle();
      existing = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    }
    const workspaceRaw = text(input.expense_target_workspace) || text(existing?.expense_target_workspace) || "prop";
    const workspace = workspaceRaw === "agri" || workspaceRaw === "fnb" || workspaceRaw === "supthavee" ? workspaceRaw : "prop";
    const payload = {
      estate_code: estateCode,
      estate_name_th: estateName,
      usage_category: text(input.usage_category) || text(existing?.usage_category) || "COMMERCIAL_OR_RENTAL",
      expense_target_workspace: workspace,
      province: input.province !== undefined ? textOrNull(input.province) : textOrNull(existing?.province),
      district: input.district !== undefined ? textOrNull(input.district) : textOrNull(existing?.district),
      subdistrict: input.subdistrict !== undefined ? textOrNull(input.subdistrict) : textOrNull(existing?.subdistrict),
      local_tax_authority: input.local_tax_authority !== undefined ? textOrNull(input.local_tax_authority) : textOrNull(existing?.local_tax_authority),
      notes: input.notes !== undefined ? textOrNull(input.notes) : textOrNull(existing?.notes),
      title_deed_no: input.title_deed_no !== undefined ? textOrNull(input.title_deed_no) : textOrNull(existing?.title_deed_no),
      land_no: input.land_no !== undefined ? textOrNull(input.land_no) : textOrNull(existing?.land_no),
      survey_page_no: input.survey_page_no !== undefined ? textOrNull(input.survey_page_no) : textOrNull(existing?.survey_page_no),
      cadastral_sheet: input.cadastral_sheet !== undefined ? textOrNull(input.cadastral_sheet) : textOrNull(existing?.cadastral_sheet),
      area_rai: input.area_rai !== undefined && input.area_rai !== null ? Math.max(0, Math.floor(num(input.area_rai))) : Math.max(0, Math.floor(num(existing?.area_rai))),
      area_ngan: input.area_ngan !== undefined && input.area_ngan !== null ? Math.max(0, Math.floor(num(input.area_ngan))) : Math.max(0, Math.floor(num(existing?.area_ngan))),
      area_sq_wah: input.area_sq_wah !== undefined && input.area_sq_wah !== null ? Math.max(0, num(input.area_sq_wah)) : Math.max(0, num(existing?.area_sq_wah)),
      owner_holder_name: input.owner_holder_name !== undefined ? textOrNull(input.owner_holder_name) : textOrNull(existing?.owner_holder_name),
      lessor_legal_right_note: input.lessor_legal_right_note !== undefined ? textOrNull(input.lessor_legal_right_note) : textOrNull(existing?.lessor_legal_right_note),
      appraised_value_baht: input.appraised_value_baht !== undefined && input.appraised_value_baht !== null ? Math.max(0, num(input.appraised_value_baht)) : Math.max(0, num(existing?.appraised_value_baht)),
      is_individual_owner: input.is_individual_owner !== undefined ? input.is_individual_owner === true : bool(existing?.is_individual_owner),
      vacant_consecutive_years: input.vacant_consecutive_years !== undefined && input.vacant_consecutive_years !== null ? Math.max(0, Math.floor(num(input.vacant_consecutive_years))) : Math.max(0, Math.floor(num(existing?.vacant_consecutive_years))),
      is_active: true,
      updated_at: nowIso(),
    };
    if (existingId) {
      const updated = await admin.schema("prop").from("land_estates").update(payload).eq("id", existingId);
      if (updated.error) return empty({ id: existingId }, schemaErrorMessage(updated.error, "บันทึกโฉนดไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
      revalidateProperty();
      return empty({ id: existingId });
    }
    const id = crypto.randomUUID();
    const inserted = await admin.schema("prop").from("land_estates").insert({ id, ...payload, created_at: nowIso() });
    if (inserted.error) return empty({ id: null }, schemaErrorMessage(inserted.error, "บันทึกโฉนดไม่สำเร็จ"), !isSchemaUnavailable(inserted.error));
    revalidateProperty();
    return empty({ id });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "บันทึกโฉนดไม่สำเร็จ", false);
  }
}

export async function upsertRentalUnitAction(
  input: RentalUnitUpsertInput,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const houseNo = text(input.house_no);
    if (!houseNo) return empty({ id: null }, "กรุณาระบุบ้านเลขที่");
    const admin = schemaAdmin();
    const existingId = text(input.id);
    let existing: Record<string, unknown> | null = null;
    if (existingId) {
      const found = await admin.schema("prop").from("rental_units").select("*").eq("id", existingId).maybeSingle();
      existing = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    }
    const unitCode = text(input.unit_code) || text(existing?.unit_code) || `U-${asciiToken(houseNo, "house")}`;
    const payload = {
      unit_code: unitCode,
      house_no: houseNo,
      unit_name_th: text(input.unit_name_th) || text(existing?.unit_name_th) || `บ้านเลขที่ ${houseNo}`,
      unit_type: text(input.unit_type) || text(existing?.unit_type) || "HOUSE",
      estate_id: input.estate_id !== undefined ? textOrNull(input.estate_id) : textOrNull(existing?.estate_id),
      zone_label: input.zone_label !== undefined ? textOrNull(input.zone_label) : textOrNull(existing?.zone_label),
      address: input.address !== undefined ? textOrNull(input.address) : textOrNull(existing?.address),
      house_reg_code_11: input.house_reg_code_11 !== undefined ? textOrNull(input.house_reg_code_11) : textOrNull(existing?.house_reg_code_11),
      house_reg_office: input.house_reg_office !== undefined ? textOrNull(input.house_reg_office) : textOrNull(existing?.house_reg_office),
      house_head_name: input.house_head_name !== undefined ? textOrNull(input.house_head_name) : textOrNull(existing?.house_head_name),
      building_structure_type: text(input.building_structure_type) || text(existing?.building_structure_type) || "CONCRETE",
      usable_area_sqm: input.usable_area_sqm !== undefined ? numOrNull(input.usable_area_sqm) : numOrNull(existing?.usable_area_sqm),
      built_year_be: input.built_year_be !== undefined ? numOrNull(input.built_year_be) : numOrNull(existing?.built_year_be),
      standard_monthly_rent: input.standard_monthly_rent !== undefined && input.standard_monthly_rent !== null ? Math.max(0, num(input.standard_monthly_rent)) : Math.max(0, num(existing?.standard_monthly_rent)),
      standard_deposit_months: input.standard_deposit_months !== undefined && input.standard_deposit_months !== null ? Math.max(0, num(input.standard_deposit_months, 1)) : Math.max(0, num(existing?.standard_deposit_months, 1)),
      occupancy_status: text(input.occupancy_status) || text(existing?.occupancy_status) || "OCCUPIED",
      water_authority: text(input.water_authority) || text(existing?.water_authority) || "PWA",
      water_meter_no: input.water_meter_no !== undefined ? textOrNull(input.water_meter_no) : textOrNull(existing?.water_meter_no),
      water_account_no: normalizeWaterAccountNo(input.water_account_no !== undefined ? input.water_account_no : textOrNull(existing?.water_account_no)),
      last_water_reading: input.last_water_reading !== undefined ? numOrNull(input.last_water_reading) : numOrNull(existing?.last_water_reading),
      water_holder_name: input.water_holder_name !== undefined ? textOrNull(input.water_holder_name) : textOrNull(existing?.water_holder_name),
      electric_authority: text(input.electric_authority) || text(existing?.electric_authority) || "PEA",
      electric_meter_no: input.electric_meter_no !== undefined ? textOrNull(input.electric_meter_no) : textOrNull(existing?.electric_meter_no),
      electric_ca_no: normalizeElectricCaNo(
        input.electric_ca_no !== undefined ? input.electric_ca_no : textOrNull(existing?.electric_ca_no),
        text(input.electric_authority) || text(existing?.electric_authority) || "PEA",
      ),
      last_electric_reading: input.last_electric_reading !== undefined ? numOrNull(input.last_electric_reading) : numOrNull(existing?.last_electric_reading),
      electric_holder_name: input.electric_holder_name !== undefined ? textOrNull(input.electric_holder_name) : textOrNull(existing?.electric_holder_name),
      meter_checked_at: input.meter_checked_at !== undefined ? textOrNull(input.meter_checked_at) : textOrNull(existing?.meter_checked_at),
      notes: input.notes !== undefined ? textOrNull(input.notes) : textOrNull(existing?.notes),
      sort_order: input.sort_order !== undefined && input.sort_order !== null ? Math.floor(num(input.sort_order, 10)) : Math.floor(num(existing?.sort_order, 10)),
      is_active: true,
      updated_at: nowIso(),
    };
    if (existingId) {
      const updated = await admin.schema("prop").from("rental_units").update(payload).eq("id", existingId);
      if (updated.error) return empty({ id: existingId }, schemaErrorMessage(updated.error, "บันทึกบ้านเช่าไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
      revalidateProperty();
      return empty({ id: existingId });
    }
    const id = crypto.randomUUID();
    const inserted = await admin.schema("prop").from("rental_units").insert({
      id,
      ...payload,
      created_at: nowIso(),
    });
    if (inserted.error) return empty({ id: null }, schemaErrorMessage(inserted.error, "บันทึกบ้านเช่าไม่สำเร็จ"), !isSchemaUnavailable(inserted.error));
    revalidateProperty();
    return empty({ id });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "บันทึกบ้านเช่าไม่สำเร็จ", false);
  }
}

export async function uploadPropertyVaultDocumentAction(
  formData: FormData,
): Promise<PropertyActionResult<{ id: string | null; storagePath: string | null }>> {
  try {
    const owner = await requireSuperAdmin();
    const file = formData.get("file");
    const kind = text(formData.get("kind")) as PropertyVaultKind;
    const targetId = text(formData.get("targetId"));
    if (!VAULT_KINDS.has(kind)) return empty({ id: null, storagePath: null }, "ประเภทเอกสารไม่ถูกต้อง");
    if (!targetId) return empty({ id: null, storagePath: null }, "ไม่พบรายการปลายทาง");
    if (!(file instanceof File) || file.size <= 0) return empty({ id: null, storagePath: null }, "กรุณาเลือกไฟล์ PDF หรือรูปภาพ");
    if (file.size > 20 * 1024 * 1024) return empty({ id: null, storagePath: null }, "ไฟล์ใหญ่เกิน 20MB");
    const entity = await loadLimwonwiwat();
    if (!entity?.id) return empty({ id: null, storagePath: null }, "ไม่พบนิติบุคคล LIMWONWIWAT");
    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await uploadToCorporateVault({
      buffer,
      mimeType: file.type || "application/octet-stream",
      workspace: "prop",
      folder: vaultFolderOf(kind),
      originalName: file.name,
    });
    if (!uploaded.storagePath) return empty({ id: null, storagePath: null }, uploaded.error || "อัปโหลดคลังเอกสารไม่สำเร็จ");
    const vaultDocId = crypto.randomUUID();
    const title = text(formData.get("title")) || file.name || kind;
    const inserted = await schemaAdmin().schema("holding").from("corporate_documents").insert({
      id: vaultDocId,
      legal_entity_id: entity.id,
      workspace_key: "prop",
      doc_category: vaultCategoryOf(kind),
      title,
      doc_ref_no: textOrNull(formData.get("doc_ref_no")),
      file_storage_path: uploaded.storagePath,
      file_mime_type: file.type || "application/octet-stream",
      file_size_bytes: buffer.byteLength,
      tags: ["prop", kind],
      notes: textOrNull(formData.get("notes")),
      uploaded_by: owner.userId,
      is_archived: false,
    });
    if (inserted.error) {
      return empty({ id: null, storagePath: null }, schemaErrorMessage(inserted.error, "บันทึกคลังเอกสารไม่สำเร็จ"), !isSchemaUnavailable(inserted.error));
    }
    const admin = schemaAdmin();
    let linked: { error: { message?: string } | null } = { error: null };
    if (kind === "DEED_FRONT") {
      linked = await admin.schema("prop").from("land_estates").update({
        deed_front_vault_doc_id: vaultDocId,
        deed_front_storage_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    } else if (kind === "DEED_BACK") {
      linked = await admin.schema("prop").from("land_estates").update({
        deed_back_vault_doc_id: vaultDocId,
        deed_back_storage_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    } else if (kind === "HOUSE_BOOK_FRONT") {
      linked = await admin.schema("prop").from("rental_units").update({
        house_book_front_vault_doc_id: vaultDocId,
        house_book_front_storage_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    } else if (kind === "HOUSE_BOOK_HEAD") {
      linked = await admin.schema("prop").from("rental_units").update({
        house_book_head_vault_doc_id: vaultDocId,
        house_book_head_storage_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    } else if (kind === "PDS_NOTICE") {
      linked = await admin.schema("prop").from("land_tax_assessments").update({
        pds_notice_vault_doc_id: vaultDocId,
        pds_notice_storage_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    } else if (kind === "LAND_TAX_RECEIPT") {
      linked = await admin.schema("prop").from("land_tax_assessments").update({
        tax_receipt_vault_doc_id: vaultDocId,
        tax_receipt_storage_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    } else {
      linked = await admin.schema("prop").from("lease_contracts").update({
        contract_vault_doc_id: vaultDocId,
        contract_vault_path: uploaded.storagePath,
        updated_at: nowIso(),
      }).eq("id", targetId);
    }
    if (linked.error) return empty({ id: vaultDocId, storagePath: uploaded.storagePath }, schemaErrorMessage(linked.error, "ผูกเอกสารกับรายการไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id: vaultDocId, storagePath: uploaded.storagePath });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null, storagePath: null }, error instanceof Error ? error.message : "อัปโหลดเอกสารไม่สำเร็จ", false);
  }
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  const slice = start >= 0 && end > start ? raw.slice(start, end + 1) : "{}";
  try {
    return JSON.parse(slice) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function scanPropertyDeedOrHouseBookOcrAction(input: {
  kind: "LAND_DEED" | "HOUSE_BOOK";
  mimeType: string;
  base64Data: string;
}): Promise<PropertyActionResult<PropertyDeedOcrResult | PropertyHouseBookOcrResult | null>> {
  try {
    await requireSuperAdmin();
    if (!input.base64Data) return empty(null, "ไม่พบไฟล์สำหรับ OCR");
    const prompt = input.kind === "LAND_DEED"
      ? [
          "อ่านโฉนดที่ดินไทย ตอบเป็น JSON เท่านั้น",
          '{"titleDeedNo":"","landNo":"","surveyPageNo":"","cadastralSheet":"","areaRai":0,"areaNgan":0,"areaSqWah":0,"province":"","district":"","subdistrict":"","ownerHolderName":""}',
        ].join("\n")
      : [
          "อ่านทะเบียนบ้าน ทร.14 ไทย ตอบเป็น JSON เท่านั้น",
          '{"houseRegCode11":"","houseNo":"","houseRegOffice":"","address":"","houseHeadName":"","builtYearBe":null}',
          "houseRegCode11 คือเลขรหัสประจำบ้าน 11 หลัก ถ้าปีเป็น พ.ศ. ให้คงเป็น พ.ศ.",
        ].join("\n");
    const result = await runUnifiedOcrGenerate({
      fastOcr: true,
      parts: [
        { text: prompt },
        { inlineData: { mimeType: input.mimeType || "image/jpeg", data: input.base64Data } },
      ],
    });
    const row = parseJsonObject(result.text || "");
    if (input.kind === "LAND_DEED") {
      const data: PropertyDeedOcrResult = {
        titleDeedNo: textOrNull(row.titleDeedNo),
        landNo: textOrNull(row.landNo),
        surveyPageNo: textOrNull(row.surveyPageNo),
        cadastralSheet: textOrNull(row.cadastralSheet),
        areaRai: numOrNull(row.areaRai),
        areaNgan: numOrNull(row.areaNgan),
        areaSqWah: numOrNull(row.areaSqWah),
        province: textOrNull(row.province),
        district: textOrNull(row.district),
        subdistrict: textOrNull(row.subdistrict),
        ownerHolderName: textOrNull(row.ownerHolderName),
      };
      return empty(data);
    }
    const data: PropertyHouseBookOcrResult = {
      houseRegCode11: textOrNull(row.houseRegCode11)?.replace(/\D/g, "").slice(0, 11) ?? null,
      houseNo: textOrNull(row.houseNo),
      houseRegOffice: textOrNull(row.houseRegOffice),
      address: textOrNull(row.address),
      houseHeadName: textOrNull(row.houseHeadName),
      builtYearBe: numOrNull(row.builtYearBe),
    };
    return empty(data);
  } catch (error) {
    rethrowNavigation(error);
    return empty(null, error instanceof Error ? error.message : "OCR ไม่สำเร็จ", false);
  }
}

export async function upsertLandTaxAssessmentAction(
  input: LandTaxAssessmentUpsertInput,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const estateId = text(input.estate_id);
    const taxYear = Math.floor(num(input.tax_year_be));
    if (!estateId || taxYear < 2500) return empty({ id: null }, "กรุณาระบุแปลงที่ดินและปีภาษี พ.ศ.");
    const estate = await schemaAdmin().schema("prop").from("land_estates").select("*").eq("id", estateId).maybeSingle();
    const estateRow = estate.data && typeof estate.data === "object" ? estate.data as Record<string, unknown> : null;
    if (!estateRow) return empty({ id: null }, "ไม่พบแปลงที่ดิน");
    const actualUsage = text(input.actual_usage_category) || text(estateRow.usage_category);
    const calc = calculateThaiLandAndBuildingTax({
      usageCategory: mapLandTaxUsageCategory(actualUsage),
      appraisedValueBaht: num(estateRow.appraised_value_baht),
      isIndividualOwner: bool(estateRow.is_individual_owner),
      vacantConsecutiveYears: num(estateRow.vacant_consecutive_years),
    });
    const billed = Math.max(0, num(input.authority_billed_tax));
    const appealDeadline = computeAppealDeadlineIso(input.notice_received_date);
    let auditStatus = text(input.audit_status) || "PENDING_REVIEW";
    if (billed > calc.annualTaxBaht + 1 && auditStatus === "PENDING_REVIEW") auditStatus = "DISCREPANCY_APPEALING";
    if (billed > 0 && Math.abs(billed - calc.annualTaxBaht) <= 1 && auditStatus === "PENDING_REVIEW") auditStatus = "VERIFIED_MATCH";
    if (num(input.final_paid_tax) > 0 && auditStatus !== "DISCREPANCY_APPEALING") auditStatus = text(input.audit_status) || "PAID_COMPLETED";
    const payload = {
      tax_year_be: taxYear,
      estate_id: estateId,
      unit_id: textOrNull(input.unit_id),
      pds_doc_no: textOrNull(input.pds_doc_no),
      assessed_usage_by_authority: textOrNull(input.assessed_usage_by_authority),
      actual_usage_category: textOrNull(actualUsage),
      notice_received_date: textOrNull(input.notice_received_date),
      appeal_deadline_date: appealDeadline,
      payment_due_date: textOrNull(input.payment_due_date),
      system_estimated_tax: calc.annualTaxBaht,
      authority_billed_tax: billed,
      final_paid_tax: Math.max(0, num(input.final_paid_tax)),
      tax_payer_party: text(input.tax_payer_party) || "LANDLORD",
      audit_status: auditStatus,
      notes: textOrNull(input.notes),
      updated_at: nowIso(),
    };
    const admin = schemaAdmin();
    const existingId = text(input.id);
    if (existingId) {
      const updated = await admin.schema("prop").from("land_tax_assessments").update(payload).eq("id", existingId);
      if (updated.error) return empty({ id: existingId }, schemaErrorMessage(updated.error, "บันทึกภาษีที่ดินไม่สำเร็จ"));
      revalidateProperty();
      return empty({ id: existingId });
    }
    const id = crypto.randomUUID();
    const inserted = await admin.schema("prop").from("land_tax_assessments").insert({ id, ...payload, created_at: nowIso() });
    if (inserted.error) return empty({ id: null }, schemaErrorMessage(inserted.error, "บันทึกภาษีที่ดินไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "บันทึกภาษีที่ดินไม่สำเร็จ", false);
  }
}

export async function deleteLandTaxAssessmentAction(
  id: string,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const target = text(id);
    if (!target) return empty({ id: null }, "ไม่พบรายการภาษี");
    const deleted = await schemaAdmin().schema("prop").from("land_tax_assessments").delete().eq("id", target);
    if (deleted.error) return empty({ id: null }, schemaErrorMessage(deleted.error, "ลบรายการภาษีไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id: target });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "ลบรายการภาษีไม่สำเร็จ", false);
  }
}

export async function bulkQuickCreateLegacyUnitsAndLeasesAction(
  rawText: string,
): Promise<PropertyActionResult<{ created: number }>> {
  try {
    await requireSuperAdmin();
    const rows = parseBulkQuickUnitsText(rawText);
    if (rows.length === 0) return empty({ created: 0 }, "ไม่พบแถวข้อมูลที่วางได้");
    const entity = await loadLimwonwiwat();
    const banks = await schemaAdmin().schema("holding").from("bank_accounts").select("id").eq("workspace_key", "prop").eq("is_default_receiving", true).limit(5);
    const bankId = text(asRows(banks.data)[0]?.id) || null;
    const existingUnits = asRows((await schemaAdmin().schema("prop").from("rental_units").select("id, house_no, unit_code").limit(500)).data);
    let created = 0;
    for (const row of rows) {
      const found = existingUnits.find((item) => text(item.house_no) === row.houseNo);
      const unitId = found ? text(found.id) : crypto.randomUUID();
      if (!found) {
        const insertedUnit = await schemaAdmin().schema("prop").from("rental_units").insert({
          id: unitId,
          unit_code: `U-${asciiToken(row.houseNo, `h${created + 1}`)}`,
          house_no: row.houseNo,
          unit_name_th: `บ้านเลขที่ ${row.houseNo}`,
          unit_type: "HOUSE",
          zone_label: textOrNull(row.zoneLabel),
          house_reg_code_11: textOrNull(row.houseRegCode11),
          building_structure_type: "CONCRETE",
          standard_monthly_rent: row.monthlyRent,
          standard_deposit_months: 1,
          occupancy_status: row.tenantOrLineName ? "OCCUPIED" : "VACANT",
          water_authority: "PWA",
          water_meter_no: textOrNull(row.waterMeterNo),
          water_account_no: normalizeWaterAccountNo(row.waterAccountNo),
          electric_authority: "PEA",
          electric_meter_no: textOrNull(row.electricMeterNo),
          electric_ca_no: normalizeElectricCaNo(row.electricCaNo, "PEA"),
          sort_order: 10 + created,
          is_active: true,
        });
        if (insertedUnit.error) return empty({ created }, schemaErrorMessage(insertedUnit.error, "สร้างบ้านเช่าไม่สำเร็จ"));
      } else {
        await schemaAdmin().schema("prop").from("rental_units").update({
          zone_label: textOrNull(row.zoneLabel),
          house_reg_code_11: textOrNull(row.houseRegCode11),
          standard_monthly_rent: row.monthlyRent,
          water_meter_no: textOrNull(row.waterMeterNo),
          water_account_no: normalizeWaterAccountNo(row.waterAccountNo),
          electric_meter_no: textOrNull(row.electricMeterNo),
          electric_ca_no: normalizeElectricCaNo(row.electricCaNo, "PEA"),
          occupancy_status: row.tenantOrLineName ? "OCCUPIED" : "VACANT",
          updated_at: nowIso(),
        }).eq("id", unitId);
      }
      if (row.tenantOrLineName) {
        const tenantId = crypto.randomUUID();
        const tenantCode = `T-${asciiToken(row.houseNo, "t")}-${String(created + 1).padStart(2, "0")}`;
        const insertedTenant = await schemaAdmin().schema("prop").from("tenants").insert({
          id: tenantId,
          tenant_code: tenantCode,
          tenant_type: "INDIVIDUAL",
          display_name: row.tenantOrLineName,
          nickname: row.tenantOrLineName,
          line_display_name: row.tenantOrLineName,
          kyc_recovery_status: "PENDING_FLOOD_RECOVERY",
          payer_account_hints: [],
          payer_names: [],
          is_active: true,
        });
        if (insertedTenant.error) return empty({ created }, schemaErrorMessage(insertedTenant.error, "สร้างผู้เช่าไม่สำเร็จ"));
        const leaseId = crypto.randomUUID();
        const insertedLease = await schemaAdmin().schema("prop").from("lease_contracts").insert({
          id: leaseId,
          contract_no: `LS-${asciiToken(row.houseNo, "u")}-${todayIso().slice(2, 4)}${todayIso().slice(5, 7)}`,
          unit_id: unitId,
          tenant_id: tenantId,
          legal_entity_id: entity?.id ?? null,
          receiving_bank_account_id: bankId,
          lease_origin: "LEGACY_PRE_2570",
          lease_usage_purpose: "RESIDENTIAL",
          land_tax_borne_by: "LANDLORD",
          contract_status: "ACTIVE",
          corporate_cutover_date: "2027-01-01",
          monthly_rent: row.monthlyRent,
          billing_due_day: 5,
          vat_mode: "EXEMPT",
          wht_rate_pct: 0,
          agreed_deposit_amount: row.monthlyRent,
          deposit_months: 1,
          deposit_holder_type: "LEGACY_INDIVIDUAL",
          deposit_verification_status: "UNVERIFIED_FLOOD_LOSS",
          stamp_duty_amount: calculateLeaseStampDuty(row.monthlyRent, 12),
          is_stamp_duty_affixed: false,
        });
        if (insertedLease.error) return empty({ created }, schemaErrorMessage(insertedLease.error, "สร้างสัญญาเช่าไม่สำเร็จ"));
      }
      created += 1;
    }
    revalidateProperty();
    return empty({ created });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ created: 0 }, error instanceof Error ? error.message : "นำเข้าข้อมูลด่วนไม่สำเร็จ", false);
  }
}

export async function upsertTenantAndLeaseAction(
  input: TenantLeaseUpsertInput,
): Promise<PropertyActionResult<{ tenantId: string | null; leaseId: string | null }>> {
  try {
    await requireSuperAdmin();
    const unitId = text(input.unit_id);
    const displayName = text(input.display_name);
    if (!unitId || !displayName) return empty({ tenantId: null, leaseId: null }, "กรุณาเลือกบ้านและระบุชื่อผู้เช่า");
    const entity = await loadLimwonwiwat();
    const admin = schemaAdmin();
    let tenantId = text(input.tenant_id);
    let existingTenant: Record<string, unknown> | null = null;
    if (tenantId) {
      const foundTenant = await admin.schema("prop").from("tenants").select("*").eq("id", tenantId).maybeSingle();
      existingTenant = foundTenant.data && typeof foundTenant.data === "object" ? foundTenant.data as Record<string, unknown> : null;
    }
    const tenantPayload = {
      tenant_code: text(input.tenant_code) || text(existingTenant?.tenant_code) || `T-${asciiToken(displayName, "tenant")}`,
      tenant_type: text(input.tenant_type) || text(existingTenant?.tenant_type) || "INDIVIDUAL",
      display_name: displayName,
      legal_full_name: input.legal_full_name !== undefined ? textOrNull(input.legal_full_name) : textOrNull(existingTenant?.legal_full_name),
      nickname: input.nickname !== undefined ? textOrNull(input.nickname) : textOrNull(existingTenant?.nickname),
      tax_id_or_citizen_id: input.tax_id_or_citizen_id !== undefined ? textOrNull(input.tax_id_or_citizen_id) : textOrNull(existingTenant?.tax_id_or_citizen_id),
      phone: input.phone !== undefined ? textOrNull(input.phone) : textOrNull(existingTenant?.phone),
      line_display_name: input.line_display_name !== undefined ? textOrNull(input.line_display_name) : textOrNull(existingTenant?.line_display_name),
      kyc_recovery_status: text(input.kyc_recovery_status) || text(existingTenant?.kyc_recovery_status) || "PARTIAL_INFO",
      registered_address: input.registered_address !== undefined ? textOrNull(input.registered_address) : textOrNull(existingTenant?.registered_address),
      birth_date: input.birth_date !== undefined ? textOrNull(input.birth_date) : textOrNull(existingTenant?.birth_date),
      id_card_expiry_date: input.id_card_expiry_date !== undefined ? textOrNull(input.id_card_expiry_date) : textOrNull(existingTenant?.id_card_expiry_date),
      is_lifetime_id_card: input.is_lifetime_id_card !== undefined ? input.is_lifetime_id_card === true : bool(existingTenant?.is_lifetime_id_card),
      notes: input.tenant_notes !== undefined ? textOrNull(input.tenant_notes) : textOrNull(existingTenant?.notes),
      is_active: true,
      updated_at: nowIso(),
    };
    if (tenantId) {
      const updated = await admin.schema("prop").from("tenants").update(tenantPayload).eq("id", tenantId);
      if (updated.error) return empty({ tenantId, leaseId: textOrNull(input.lease_id) }, schemaErrorMessage(updated.error, "บันทึกผู้เช่าไม่สำเร็จ"));
    } else {
      tenantId = crypto.randomUUID();
      const inserted = await admin.schema("prop").from("tenants").insert({
        id: tenantId,
        ...tenantPayload,
        vat_branch_code: "00000",
        payer_account_hints: [],
        payer_names: [],
        created_at: nowIso(),
      });
      if (inserted.error) return empty({ tenantId: null, leaseId: null }, schemaErrorMessage(inserted.error, "บันทึกผู้เช่าไม่สำเร็จ"));
    }

    let leaseId = text(input.lease_id);
    let existingLease: Record<string, unknown> | null = null;
    if (leaseId) {
      const foundLease = await admin.schema("prop").from("lease_contracts").select("*").eq("id", leaseId).maybeSingle();
      existingLease = foundLease.data && typeof foundLease.data === "object" ? foundLease.data as Record<string, unknown> : null;
    }
    const monthlyRent = input.monthly_rent !== undefined && input.monthly_rent !== null
      ? Math.max(0, num(input.monthly_rent))
      : Math.max(0, num(existingLease?.monthly_rent));
    const leaseOrigin = text(input.lease_origin) || text(existingLease?.lease_origin) || "LEGACY_PRE_2570";
    const contractStatus = text(input.contract_status) || text(existingLease?.contract_status) || "ACTIVE";
    const whtBorneRaw = (text(input.wht_borne_mode) || text(existingLease?.wht_borne_mode) || "DEDUCTED").toUpperCase();
    const whtBorneMode = whtBorneRaw === "NONE" || whtBorneRaw === "TENANT_BEAR_ALL" ? whtBorneRaw : "DEDUCTED";
    const leasePayload = {
      unit_id: unitId,
      tenant_id: tenantId,
      legal_entity_id: entity?.id ?? textOrNull(existingLease?.legal_entity_id),
      receiving_bank_account_id: input.receiving_bank_account_id !== undefined ? textOrNull(input.receiving_bank_account_id) : textOrNull(existingLease?.receiving_bank_account_id),
      lease_origin: leaseOrigin,
      lease_usage_purpose: text(input.lease_usage_purpose) || text(existingLease?.lease_usage_purpose) || "RESIDENTIAL",
      land_tax_borne_by: text(input.land_tax_borne_by) || text(existingLease?.land_tax_borne_by) || "LANDLORD",
      contract_status: contractStatus,
      start_date: input.start_date !== undefined ? textOrNull(input.start_date) : textOrNull(existingLease?.start_date),
      end_date: input.end_date !== undefined ? textOrNull(input.end_date) : textOrNull(existingLease?.end_date),
      monthly_rent: monthlyRent,
      billing_due_day: input.billing_due_day !== undefined && input.billing_due_day !== null
        ? Math.min(31, Math.max(1, Math.floor(num(input.billing_due_day, 5))))
        : Math.min(31, Math.max(1, Math.floor(num(existingLease?.billing_due_day, 5)))),
      vat_mode: text(input.vat_mode) || text(existingLease?.vat_mode) || "EXEMPT",
      wht_rate_pct: input.wht_rate_pct !== undefined && input.wht_rate_pct !== null ? Math.max(0, num(input.wht_rate_pct)) : Math.max(0, num(existingLease?.wht_rate_pct)),
      wht_borne_mode: whtBorneMode,
      late_fee_per_month: input.late_fee_per_month !== undefined && input.late_fee_per_month !== null ? Math.max(0, num(input.late_fee_per_month)) : Math.max(0, num(existingLease?.late_fee_per_month)),
      agreed_deposit_amount: input.agreed_deposit_amount !== undefined ? numOrNull(input.agreed_deposit_amount) : numOrNull(existingLease?.agreed_deposit_amount),
      deposit_months: input.deposit_months !== undefined ? numOrNull(input.deposit_months) : numOrNull(existingLease?.deposit_months),
      deposit_holder_type: text(input.deposit_holder_type) || text(existingLease?.deposit_holder_type) || (leaseOrigin === "NEW_CORP_2570" ? "COMPANY_LIMWONWIWAT" : "LEGACY_INDIVIDUAL"),
      deposit_verification_status: text(input.deposit_verification_status) || text(existingLease?.deposit_verification_status) || (leaseOrigin === "NEW_CORP_2570" ? "NEW_CONTRACT_COLLECTED" : "UNVERIFIED_FLOOD_LOSS"),
      deposit_evidence_note: input.deposit_evidence_note !== undefined ? textOrNull(input.deposit_evidence_note) : textOrNull(existingLease?.deposit_evidence_note),
      move_in_water_reading: input.move_in_water_reading !== undefined ? numOrNull(input.move_in_water_reading) : numOrNull(existingLease?.move_in_water_reading),
      move_in_electric_reading: input.move_in_electric_reading !== undefined ? numOrNull(input.move_in_electric_reading) : numOrNull(existingLease?.move_in_electric_reading),
      stamp_duty_amount: calculateLeaseStampDuty(monthlyRent, 12),
      is_stamp_duty_affixed: input.is_stamp_duty_affixed !== undefined ? input.is_stamp_duty_affixed === true : bool(existingLease?.is_stamp_duty_affixed),
      notes: input.notes !== undefined ? textOrNull(input.notes) : textOrNull(existingLease?.notes),
      contract_workflow_status: text(input.contract_workflow_status) || text(existingLease?.contract_workflow_status) || "NONE",
      handover_items_note: input.handover_items_note !== undefined ? textOrNull(input.handover_items_note) : textOrNull(existingLease?.handover_items_note),
      updated_at: nowIso(),
    };
    if (leaseId) {
      const updated = await admin.schema("prop").from("lease_contracts").update({
        ...leasePayload,
        ...(text(input.contract_no) ? { contract_no: text(input.contract_no) } : {}),
      }).eq("id", leaseId);
      if (updated.error) return empty({ tenantId, leaseId }, schemaErrorMessage(updated.error, "บันทึกสัญญาไม่สำเร็จ"));
    } else {
      leaseId = crypto.randomUUID();
      const inserted = await admin.schema("prop").from("lease_contracts").insert({
        id: leaseId,
        contract_no: text(input.contract_no) || `LS-${todayIso().replace(/-/g, "").slice(2)}-${leaseId.slice(0, 4).toUpperCase()}`,
        ...leasePayload,
        corporate_cutover_date: "2027-01-01",
        deposit_deducted_amount: 0,
        deposit_refunded_amount: 0,
        created_at: nowIso(),
      });
      if (inserted.error) return empty({ tenantId, leaseId: null }, schemaErrorMessage(inserted.error, "บันทึกสัญญาไม่สำเร็จ"));
    }
    const unitFound = await admin.schema("prop").from("rental_units").select("*").eq("id", unitId).maybeSingle();
    const unitRow = unitFound.data && typeof unitFound.data === "object" ? unitFound.data as Record<string, unknown> : null;
    const currentOccupancy = text(unitRow?.occupancy_status) || "VACANT";
    let nextOccupancy = currentOccupancy;
    if (contractStatus === "ACTIVE" && monthlyRent > 0) {
      nextOccupancy = "OCCUPIED";
    } else if (monthlyRent <= 0 && currentOccupancy === "CARETAKER_FREE") {
      nextOccupancy = "CARETAKER_FREE";
    }
    const electricAuthority = input.electric_authority !== undefined
      ? (text(input.electric_authority) || text(unitRow?.electric_authority) || "PEA")
      : (text(unitRow?.electric_authority) || "PEA");
    const unitPatch: Record<string, unknown> = {
      occupancy_status: nextOccupancy,
      standard_monthly_rent: monthlyRent,
      updated_at: nowIso(),
    };
    if (input.electric_authority !== undefined) unitPatch.electric_authority = electricAuthority;
    if (input.electric_ca_no !== undefined) unitPatch.electric_ca_no = normalizeElectricCaNo(input.electric_ca_no, electricAuthority);
    if (input.electric_meter_no !== undefined) unitPatch.electric_meter_no = textOrNull(input.electric_meter_no);
    if (input.electric_holder_name !== undefined) unitPatch.electric_holder_name = textOrNull(input.electric_holder_name);
    if (input.water_authority !== undefined) unitPatch.water_authority = text(input.water_authority) || text(unitRow?.water_authority) || "PWA";
    if (input.water_account_no !== undefined) unitPatch.water_account_no = normalizeWaterAccountNo(input.water_account_no);
    if (input.water_meter_no !== undefined) unitPatch.water_meter_no = textOrNull(input.water_meter_no);
    if (input.water_holder_name !== undefined) unitPatch.water_holder_name = textOrNull(input.water_holder_name);
    await admin.schema("prop").from("rental_units").update(unitPatch).eq("id", unitId);
    revalidateProperty();
    return empty({ tenantId, leaseId });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ tenantId: null, leaseId: null }, error instanceof Error ? error.message : "บันทึกผู้เช่า/สัญญาไม่สำเร็จ", false);
  }
}

export async function settleLeaseMoveOutDepositAction(
  input: LeaseMoveOutSettleInput,
): Promise<PropertyActionResult<{ refund: number }>> {
  try {
    await requireSuperAdmin();
    const leaseId = text(input.lease_id);
    if (!leaseId) return empty({ refund: 0 }, "ไม่พบสัญญา");
    const found = await schemaAdmin().schema("prop").from("lease_contracts").select("*").eq("id", leaseId).maybeSingle();
    const lease = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    if (!lease) return empty({ refund: 0 }, "ไม่พบสัญญา");
    const waterAmt = Math.max(0, num(input.unpaid_water_amount));
    const elecAmt = Math.max(0, num(input.unpaid_electric_amount));
    const repairAmt = Math.max(0, num(input.repair_deduction_amount));
    const totalDeductions = (waterAmt + elecAmt + repairAmt) > 0 ? (waterAmt + elecAmt + repairAmt) : Math.max(0, num(input.deductions));
    const settled = calculateSecurityDepositSettlement({
      deposit: num(lease.agreed_deposit_amount),
      deductions: totalDeductions,
      refunded: num(input.refunded),
    });
    const updated = await schemaAdmin().schema("prop").from("lease_contracts").update({
      deposit_deducted_amount: settled.deductible,
      deposit_refunded_amount: settled.refund,
      deposit_verification_status: "SETTLED_RETURNED",
      contract_status: "ENDED",
      move_out_water_reading: numOrNull(input.move_out_water_reading),
      move_out_electric_reading: numOrNull(input.move_out_electric_reading),
      notes: textOrNull(input.notes) ?? textOrNull(lease.notes),
      updated_at: nowIso(),
    }).eq("id", leaseId);
    if (updated.error) return empty({ refund: 0 }, schemaErrorMessage(updated.error, "เคลียร์เงินประกันไม่สำเร็จ"));
    const unitId = text(lease.unit_id);
    if (unitId) {
      const unitPatch: Record<string, unknown> = {
        occupancy_status: "VACANT",
        updated_at: nowIso(),
      };
      if (input.move_out_water_reading != null || input.move_out_electric_reading != null) {
        if (input.move_out_water_reading != null) unitPatch.last_water_reading = numOrNull(input.move_out_water_reading);
        if (input.move_out_electric_reading != null) unitPatch.last_electric_reading = numOrNull(input.move_out_electric_reading);
        unitPatch.meter_checked_at = todayIso();
      }
      await schemaAdmin().schema("prop").from("rental_units").update(unitPatch).eq("id", unitId);
      if (input.record_unpaid_utility_expense !== false && (waterAmt > 0 || elecAmt > 0)) {
        const expenseDate = todayIso();
        await schemaAdmin().schema("prop").from("unit_holding_expenses").insert({
          id: crypto.randomUUID(),
          unit_id: unitId,
          expense_date: expenseDate,
          period_ym: periodOf(expenseDate),
          expense_category: "UNPAID_TENANT_UTILITY",
          water_amount: waterAmt,
          electric_amount: elecAmt,
          other_amount: 0,
          total_amount: waterAmt + elecAmt,
          notes: textOrNull(input.notes) || "หักค่าน้ำ/ค่าไฟค้างชำระจากเงินประกันวันย้ายออก",
        });
      }
    }
    revalidateProperty();
    return empty({ refund: settled.refund });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ refund: 0 }, error instanceof Error ? error.message : "เคลียร์เงินประกันไม่สำเร็จ", false);
  }
}

export async function generateMonthlyRentRollAction(
  periodYm: string,
): Promise<PropertyActionResult<{ created: number }>> {
  try {
    await requireSuperAdmin();
    const period = text(periodYm);
    if (!/^\d{4}-\d{2}$/.test(period)) return empty({ created: 0 }, "งวดเดือนไม่ถูกต้อง");
    const entity = await loadLimwonwiwat();
    const admin = schemaAdmin();
    const [leases, invoices, units] = await Promise.all([
      admin.schema("prop").from("lease_contracts").select("*").eq("contract_status", "ACTIVE").limit(500),
      admin.schema("prop").from("rent_invoices").select("id, lease_id, period_ym").eq("period_ym", period).limit(500),
      admin.schema("prop").from("rental_units").select("id, occupancy_status").limit(500),
    ]);
    if (leases.error) return empty({ created: 0 }, schemaErrorMessage(leases.error, "อ่านสัญญาไม่สำเร็จ"), !isSchemaUnavailable(leases.error));
    const existing = new Set(asRows(invoices.data).map((row) => text(row.lease_id)));
    const occupancyByUnit = new Map(asRows(units.data).map((row) => [text(row.id), text(row.occupancy_status)]));
    let created = 0;
    const invoiceDate = `${period}-01`;
    for (const lease of asRows(leases.data)) {
      const leaseId = text(lease.id);
      if (!leaseId || existing.has(leaseId)) continue;
      const occupancy = occupancyByUnit.get(text(lease.unit_id)) || "";
      if (num(lease.monthly_rent) <= 0 || occupancy === "CARETAKER_FREE" || occupancy === "VACANT") continue;
      const amounts = calculateRentInvoiceAmounts({
        baseRentAmount: num(lease.monthly_rent),
        vatMode: text(lease.vat_mode),
        whtRatePct: num(lease.wht_rate_pct),
        whtBorneMode: text(lease.wht_borne_mode),
      });
      const invoiceNo = await nextHoldingDocumentNo("prop", "RIV", invoiceDate, entity?.id ?? null);
      const id = crypto.randomUUID();
      const inserted = await admin.schema("prop").from("rent_invoices").insert({
        id,
        invoice_no: invoiceNo,
        period_ym: period,
        lease_id: leaseId,
        unit_id: text(lease.unit_id),
        tenant_id: text(lease.tenant_id),
        invoice_date: invoiceDate,
        due_date: dueDateForPeriod(period, num(lease.billing_due_day, 5)),
        base_rent_amount: num(lease.monthly_rent),
        extra_charge_amount: 0,
        discount_amount: 0,
        gross_amount: amounts.grossAmount,
        vat_amount: amounts.vatAmount,
        wht_rate_pct: num(lease.wht_rate_pct),
        expected_wht_amount: amounts.expectedWhtAmount,
        expected_net_transfer: amounts.expectedNetTransfer,
        paid_amount: 0,
        payment_status: "UNPAID",
        wht_cert_status: num(lease.wht_rate_pct) > 0 ? "PENDING_50TAWI" : "NOT_REQUIRED",
      });
      if (inserted.error) return empty({ created }, schemaErrorMessage(inserted.error, "สร้างบิลค่าเช่าไม่สำเร็จ"));
      created += 1;
    }
    revalidateProperty();
    return empty({ created });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ created: 0 }, error instanceof Error ? error.message : "สร้างบิลค่าเช่าไม่สำเร็จ", false);
  }
}

export async function updateRentInvoiceAdjustmentAction(
  input: RentInvoiceAdjustmentInput,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const invoiceId = text(input.invoice_id);
    if (!invoiceId) return empty({ id: null }, "ไม่พบบิล");
    const found = await schemaAdmin().schema("prop").from("rent_invoices").select("*").eq("id", invoiceId).maybeSingle();
    const invoice = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    if (!invoice) return empty({ id: null }, "ไม่พบบิล");
    const lease = await schemaAdmin().schema("prop").from("lease_contracts").select("vat_mode, wht_rate_pct, wht_borne_mode").eq("id", text(invoice.lease_id)).maybeSingle();
    const leaseRow = lease.data && typeof lease.data === "object" ? lease.data as Record<string, unknown> : {};
    const amounts = calculateRentInvoiceAmounts({
      baseRentAmount: num(invoice.base_rent_amount),
      extraChargeAmount: num(input.extra_charge_amount, num(invoice.extra_charge_amount)),
      discountAmount: num(input.discount_amount, num(invoice.discount_amount)),
      vatMode: text(leaseRow.vat_mode) || "EXEMPT",
      whtRatePct: num(leaseRow.wht_rate_pct, num(invoice.wht_rate_pct)),
      whtBorneMode: text(leaseRow.wht_borne_mode) || "DEDUCTED",
    });
    const updated = await schemaAdmin().schema("prop").from("rent_invoices").update({
      extra_charge_amount: Math.max(0, num(input.extra_charge_amount, num(invoice.extra_charge_amount))),
      extra_charge_note: textOrNull(input.extra_charge_note) ?? textOrNull(invoice.extra_charge_note),
      discount_amount: Math.max(0, num(input.discount_amount, num(invoice.discount_amount))),
      gross_amount: amounts.grossAmount,
      vat_amount: amounts.vatAmount,
      expected_wht_amount: amounts.expectedWhtAmount,
      expected_net_transfer: amounts.expectedNetTransfer,
      notes: textOrNull(input.notes) ?? textOrNull(invoice.notes),
      updated_at: nowIso(),
    }).eq("id", invoiceId);
    if (updated.error) return empty({ id: invoiceId }, schemaErrorMessage(updated.error, "ปรับบิลไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id: invoiceId });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "ปรับบิลไม่สำเร็จ", false);
  }
}

export async function voidOrDeleteUnpaidRentInvoiceAction(
  invoiceId: string,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const target = text(invoiceId);
    if (!target) return empty({ id: null }, "ไม่พบบิล");
    const found = await schemaAdmin().schema("prop").from("rent_invoices").select("*").eq("id", target).maybeSingle();
    const invoice = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    if (!invoice) return empty({ id: null }, "ไม่พบบิล");
    if (text(invoice.payment_status) !== "UNPAID" || num(invoice.paid_amount) !== 0) {
      return empty({ id: target }, "ลบได้เฉพาะบิลที่ยังไม่ชำระและยังไม่มียอดรับ");
    }
    const payments = await schemaAdmin().schema("prop").from("rent_payments").select("id").eq("invoice_id", target).limit(1);
    if (asRows(payments.data).length > 0) return empty({ id: target }, "บิลนี้มีรายการรับชำระแล้ว ลบไม่ได้");
    const deleted = await schemaAdmin().schema("prop").from("rent_invoices").delete().eq("id", target);
    if (deleted.error) return empty({ id: target }, schemaErrorMessage(deleted.error, "ลบบิลไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id: target });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "ลบบิลไม่สำเร็จ", false);
  }
}

export async function scanPropertyTransferSlipOcrAction(
  input: PropertySlipOcrInput,
): Promise<PropertyActionResult<PropertySlipOcrResult | null>> {
  try {
    await requireSuperAdmin();
    if (!input.base64Data) return empty(null, "ไม่พบรูปสลิป");
    const slip = await runSystemTransferSlipOcr({
      mimeType: input.mimeType || "image/jpeg",
      base64Data: input.base64Data,
    });
    const [invoices, units, tenants] = await Promise.all([
      schemaAdmin().schema("prop").from("rent_invoices").select("*").limit(500),
      schemaAdmin().schema("prop").from("rental_units").select("id, house_no").limit(500),
      schemaAdmin().schema("prop").from("tenants").select("id, payer_account_hints").limit(500),
    ]);
    const houseByUnit = new Map(asRows(units.data).map((row) => [text(row.id), text(row.house_no)]));
    const hintsByTenant = new Map(asRows(tenants.data).map((row) => [text(row.id), textArray(row.payer_account_hints)]));
    const ranked = rankInvoiceCandidatesForSlip({
      memo: slip.memo,
      senderAccount: slip.senderAccount,
      slipAmount: slip.amount,
      invoices: asRows(invoices.data).map((row) => ({
        id: text(row.id),
        houseNo: houseByUnit.get(text(row.unit_id)) ?? "",
        expectedNetTransfer: num(row.expected_net_transfer),
        grossAmount: num(row.gross_amount),
        expectedWhtAmount: num(row.expected_wht_amount),
        paymentStatus: text(row.payment_status),
      })),
      tenantsByInvoiceId: Object.fromEntries(
        asRows(invoices.data).map((row) => [text(row.id), { payerAccountHints: hintsByTenant.get(text(row.tenant_id)) ?? [] }]),
      ),
    });
    return empty({
      ...slip,
      rankedInvoiceIds: ranked.map((row) => row.invoiceId),
    });
  } catch (error) {
    rethrowNavigation(error);
    return empty(null, error instanceof Error ? error.message : "อ่านสลิปไม่สำเร็จ", false);
  }
}

async function uploadSlipIfPresent(base64: string | null | undefined, mimeType: string | null | undefined): Promise<string | null> {
  const raw = text(base64);
  if (!raw) return null;
  const buffer = Buffer.from(raw, "base64");
  if (buffer.byteLength <= 0) return null;
  const ext = (mimeType || "").includes("png") ? "png" : (mimeType || "").includes("webp") ? "webp" : "jpg";
  const path = `prop/slips/${todayIso().replace(/-/g, "")}/${crypto.randomUUID()}.${ext}`;
  const uploaded = await schemaAdmin().storage.from("financial_slips").upload(path, buffer, {
    contentType: mimeType || "image/jpeg",
    upsert: false,
  });
  if (uploaded.error) return null;
  return path;
}

async function rememberPayerHints(tenantId: string, senderAccount: string | null, senderName: string | null) {
  if (!tenantId) return;
  const found = await schemaAdmin().schema("prop").from("tenants").select("payer_account_hints, payer_names").eq("id", tenantId).maybeSingle();
  const row = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
  if (!row) return;
  const hints = textArray(row.payer_account_hints);
  const names = textArray(row.payer_names);
  const hint = compactAccountHint(senderAccount) || text(senderAccount);
  if (hint && !hints.includes(hint)) hints.push(hint);
  const name = text(senderName);
  if (name && !names.includes(name)) names.push(name);
  await schemaAdmin().schema("prop").from("tenants").update({
    payer_account_hints: hints.slice(-12),
    payer_names: names.slice(-12),
    updated_at: nowIso(),
  }).eq("id", tenantId);
}

async function applyInvoicePayment(invoiceId: string, paidDelta: number, receiptNo: string | null) {
  const found = await schemaAdmin().schema("prop").from("rent_invoices").select("*").eq("id", invoiceId).maybeSingle();
  const invoice = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
  if (!invoice) return;
  const paid = num(invoice.paid_amount) + paidDelta;
  const expected = num(invoice.expected_net_transfer) || num(invoice.gross_amount);
  const status = paid + 0.009 >= expected ? "PAID" : paid > 0 ? "PARTIAL" : "UNPAID";
  await schemaAdmin().schema("prop").from("rent_invoices").update({
    paid_amount: paid,
    payment_status: status,
    receipt_no: receiptNo ?? textOrNull(invoice.receipt_no),
    paid_at: status === "PAID" ? nowIso() : textOrNull(invoice.paid_at),
    updated_at: nowIso(),
  }).eq("id", invoiceId);
}

export async function recordRentOrDepositPaymentAction(
  input: RecordRentOrDepositPaymentInput,
): Promise<PropertyActionResult<{ paymentNos: string[] }>> {
  try {
    const owner = await requireSuperAdmin();
    const kind = text(input.payment_kind) || "RENT";
    const amount = Math.max(0, num(input.amount_received));
    if (amount <= 0) return empty({ paymentNos: [] }, "กรุณาระบุยอดรับเงิน");
    const entity = await loadLimwonwiwat();
    const transferDate = text(input.transfer_date) || todayIso();
    const slipPath = await uploadSlipIfPresent(input.slip_base64, input.slip_mime_type);
    const fingerprint = buildTransferSlipFingerprint({
      transRef: input.trans_ref,
      transferDate,
      transferTime: input.transfer_time,
      amount,
      payeeAccount: input.payee_account,
    });
    const hint = compactAccountHint(input.sender_account) || textOrNull(input.sender_account);
    const invoiceId = textOrNull(input.invoice_id);
    let leaseId = textOrNull(input.lease_id);
    let unitId = textOrNull(input.unit_id);
    let tenantId = textOrNull(input.tenant_id);
    if (invoiceId) {
      const invoice = await schemaAdmin().schema("prop").from("rent_invoices").select("*").eq("id", invoiceId).maybeSingle();
      const row = invoice.data && typeof invoice.data === "object" ? invoice.data as Record<string, unknown> : null;
      if (row) {
        leaseId = leaseId || textOrNull(row.lease_id);
        unitId = unitId || textOrNull(row.unit_id);
        tenantId = tenantId || textOrNull(row.tenant_id);
      }
    }
    const paymentNos: string[] = [];
    const insertPayment = async (paymentKind: string, paymentNo: string, rentAmt: number, depositAmt: number) => {
      const id = crypto.randomUUID();
      const inserted = await schemaAdmin().schema("prop").from("rent_payments").insert({
        id,
        payment_no: paymentNo,
        payment_kind: paymentKind,
        invoice_id: invoiceId,
        lease_id: leaseId,
        unit_id: unitId,
        tenant_id: tenantId,
        receiving_bank_account_id: textOrNull(input.receiving_bank_account_id),
        receiving_channel_bucket: text(input.receiving_channel_bucket) || "CORP_KBANK",
        transfer_date: transferDate,
        transfer_time: textOrNull(input.transfer_time),
        amount_received: rentAmt + depositAmt,
        rent_allocated_amount: rentAmt,
        deposit_allocated_amount: depositAmt,
        wht_deducted_amount: Math.max(0, num(input.wht_deducted_amount)),
        trans_ref: textOrNull(input.trans_ref),
        slip_fingerprint: fingerprint,
        sender_bank: textOrNull(input.sender_bank),
        sender_name: textOrNull(input.sender_name),
        sender_account_hint: hint,
        payee_name: textOrNull(input.payee_name),
        payee_account: textOrNull(input.payee_account),
        slip_storage_bucket: "financial_slips",
        slip_storage_path: slipPath,
        recorded_by: owner.userId,
        notes: textOrNull(input.notes),
      });
      if (inserted.error) throw new Error(schemaErrorMessage(inserted.error, "บันทึกรับเงินไม่สำเร็จ"));
      paymentNos.push(paymentNo);
      return id;
    };

    if (kind === "MIXED_MOVE_IN") {
      const rentAmt = Math.max(0, num(input.rent_allocated_amount, amount));
      const depositAmt = Math.max(0, num(input.deposit_allocated_amount, Math.max(0, amount - rentAmt)));
      if (rentAmt > 0) {
        const receiptNo = await nextHoldingDocumentNo("prop", "RRC", transferDate, entity?.id ?? null);
        await insertPayment("RENT", receiptNo, rentAmt, 0);
        if (invoiceId) await applyInvoicePayment(invoiceId, rentAmt, receiptNo);
      }
      if (depositAmt > 0) {
        const depositNo = await nextHoldingDocumentNo("prop", "RDP", transferDate, entity?.id ?? null);
        await insertPayment("SECURITY_DEPOSIT", depositNo, 0, depositAmt);
        if (leaseId) {
          await schemaAdmin().schema("prop").from("lease_contracts").update({
            deposit_receipt_doc_no: depositNo,
            deposit_received_date: transferDate,
            deposit_holder_type: "COMPANY_LIMWONWIWAT",
            deposit_verification_status: "NEW_CONTRACT_COLLECTED",
            agreed_deposit_amount: depositAmt,
            updated_at: nowIso(),
          }).eq("id", leaseId);
        }
      }
    } else if (kind === "SECURITY_DEPOSIT") {
      const depositNo = await nextHoldingDocumentNo("prop", "RDP", transferDate, entity?.id ?? null);
      await insertPayment("SECURITY_DEPOSIT", depositNo, 0, amount);
      if (leaseId) {
        await schemaAdmin().schema("prop").from("lease_contracts").update({
          deposit_receipt_doc_no: depositNo,
          deposit_received_date: transferDate,
          deposit_holder_type: "COMPANY_LIMWONWIWAT",
          deposit_verification_status: "NEW_CONTRACT_COLLECTED",
          agreed_deposit_amount: amount,
          updated_at: nowIso(),
        }).eq("id", leaseId);
      }
    } else {
      const receiptNo = await nextHoldingDocumentNo("prop", "RRC", transferDate, entity?.id ?? null);
      await insertPayment("RENT", receiptNo, amount, 0);
      if (invoiceId) await applyInvoicePayment(invoiceId, amount, receiptNo);
    }
    if (tenantId) await rememberPayerHints(tenantId, input.sender_account ?? hint, input.sender_name ?? null);
    revalidateProperty();
    return empty({ paymentNos });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ paymentNos: [] }, error instanceof Error ? error.message : "บันทึกรับเงินไม่สำเร็จ", false);
  }
}

export async function importPropKbankStatementAction(
  input: ImportPropKbankStatementInput,
): Promise<PropertyActionResult<{ inserted: number; skipped: number }>> {
  try {
    await requireSuperAdmin();
    const raw = text(input.base64Data);
    if (!raw) return empty({ inserted: 0, skipped: 0 }, "ไม่พบไฟล์ Statement");
    const buffer = Buffer.from(raw, "base64");
    const workbook = XLSX.read(buffer, { type: "buffer", raw: false });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
    if (!sheet) return empty({ inserted: 0, skipped: 0 }, "อ่านชีตไม่สำเร็จ");
    const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, { header: 1, raw: true }) as unknown[][];
    const parsed = parseKbankStatementRows(rows);
    if (parsed.length === 0) return empty({ inserted: 0, skipped: 0 }, "ไม่พบรายการเดินบัญชี");
    const existing = asRows((await schemaAdmin().schema("prop").from("bank_statement_lines").select("row_hash").limit(500)).data);
    const seen = new Set(existing.map((row) => text(row.row_hash)));
    let inserted = 0;
    let skipped = 0;
    for (const line of parsed) {
      if (seen.has(line.rowHash)) {
        skipped += 1;
        continue;
      }
      const id = crypto.randomUUID();
      const saved = await schemaAdmin().schema("prop").from("bank_statement_lines").insert({
        id,
        bank_account_id: textOrNull(input.bank_account_id),
        bank_code: "KBANK",
        account_no: textOrNull(input.account_no) || "242-3-42520-5",
        tx_date: line.txDate,
        tx_time: line.txTime,
        description: line.description,
        channel: line.channel,
        deposit_amount: line.depositAmount,
        withdrawal_amount: line.withdrawalAmount,
        balance_amount: line.balanceAmount,
        payer_hint: line.payerHint || null,
        row_hash: line.rowHash,
        match_status: "UNMATCHED",
      });
      if (saved.error) return empty({ inserted, skipped }, schemaErrorMessage(saved.error, "บันทึก Statement ไม่สำเร็จ"));
      seen.add(line.rowHash);
      inserted += 1;
    }
    revalidateProperty();
    return empty({ inserted, skipped });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ inserted: 0, skipped: 0 }, error instanceof Error ? error.message : "นำเข้า Statement ไม่สำเร็จ", false);
  }
}

export async function matchPropStatementLineToInvoiceAction(
  input: MatchPropStatementLineInput,
): Promise<PropertyActionResult<{ paymentNo: string | null }>> {
  try {
    await requireSuperAdmin();
    const lineId = text(input.statement_line_id);
    const invoiceId = text(input.invoice_id);
    if (!lineId || !invoiceId) return empty({ paymentNo: null }, "กรุณาเลือกรายการเดินบัญชีและบิล");
    const [lineFound, invoiceFound] = await Promise.all([
      schemaAdmin().schema("prop").from("bank_statement_lines").select("*").eq("id", lineId).maybeSingle(),
      schemaAdmin().schema("prop").from("rent_invoices").select("*").eq("id", invoiceId).maybeSingle(),
    ]);
    const line = lineFound.data && typeof lineFound.data === "object" ? lineFound.data as Record<string, unknown> : null;
    const invoice = invoiceFound.data && typeof invoiceFound.data === "object" ? invoiceFound.data as Record<string, unknown> : null;
    if (!line || !invoice) return empty({ paymentNo: null }, "ไม่พบรายการที่เลือก");
    const recorded = await recordRentOrDepositPaymentAction({
      payment_kind: "RENT",
      invoice_id: invoiceId,
      lease_id: textOrNull(invoice.lease_id),
      unit_id: textOrNull(invoice.unit_id),
      tenant_id: textOrNull(invoice.tenant_id),
      receiving_bank_account_id: textOrNull(line.bank_account_id),
      receiving_channel_bucket: "CORP_KBANK",
      transfer_date: text(line.tx_date),
      transfer_time: textOrNull(line.tx_time),
      amount_received: num(line.deposit_amount),
      sender_account: textOrNull(line.payer_hint),
      notes: textOrNull(line.description),
    });
    if (recorded.error) return empty({ paymentNo: null }, recorded.error);
    const paymentNo = recorded.data.paymentNos[0] ?? null;
    const payment = paymentNo
      ? await schemaAdmin().schema("prop").from("rent_payments").select("id").eq("payment_no", paymentNo).maybeSingle()
      : { data: null };
    const paymentId = payment.data && typeof payment.data === "object" ? text((payment.data as Record<string, unknown>).id) : null;
    await schemaAdmin().schema("prop").from("bank_statement_lines").update({
      match_status: "MATCHED",
      matched_invoice_id: invoiceId,
      matched_payment_id: paymentId,
    }).eq("id", lineId);
    if (paymentId) {
      await schemaAdmin().schema("prop").from("rent_payments").update({ statement_line_id: lineId }).eq("id", paymentId);
    }
    revalidateProperty();
    return empty({ paymentNo });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ paymentNo: null }, error instanceof Error ? error.message : "จับคู่ Statement ไม่สำเร็จ", false);
  }
}

export async function upsertUnitHoldingExpenseAction(
  input: UnitHoldingExpenseUpsertInput,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const unitId = text(input.unit_id);
    if (!unitId) return empty({ id: null }, "กรุณาเลือกบ้านว่าง");
    const expenseDate = text(input.expense_date) || todayIso();
    const water = Math.max(0, num(input.water_amount));
    const electric = Math.max(0, num(input.electric_amount));
    const other = Math.max(0, num(input.other_amount));
    const payload = {
      unit_id: unitId,
      expense_date: expenseDate,
      period_ym: text(input.period_ym) || periodOf(expenseDate),
      expense_category: text(input.expense_category) || "WATER_ELECTRIC_MIN",
      water_amount: water,
      electric_amount: electric,
      other_amount: other,
      total_amount: water + electric + other,
      paid_from_bank_account_id: textOrNull(input.paid_from_bank_account_id),
      bill_ref_no: textOrNull(input.bill_ref_no),
      notes: textOrNull(input.notes),
    };
    const existingId = text(input.id);
    if (existingId) {
      const updated = await schemaAdmin().schema("prop").from("unit_holding_expenses").update(payload).eq("id", existingId);
      if (updated.error) return empty({ id: existingId }, schemaErrorMessage(updated.error, "บันทึกค่าใช้จ่ายบ้านว่างไม่สำเร็จ"));
      revalidateProperty();
      return empty({ id: existingId });
    }
    const id = crypto.randomUUID();
    const inserted = await schemaAdmin().schema("prop").from("unit_holding_expenses").insert({ id, ...payload });
    if (inserted.error) return empty({ id: null }, schemaErrorMessage(inserted.error, "บันทึกค่าใช้จ่ายบ้านว่างไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "บันทึกค่าใช้จ่ายบ้านว่างไม่สำเร็จ", false);
  }
}

export async function deleteUnitHoldingExpenseAction(
  id: string,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const target = text(id);
    if (!target) return empty({ id: null }, "ไม่พบรายการ");
    const deleted = await schemaAdmin().schema("prop").from("unit_holding_expenses").delete().eq("id", target);
    if (deleted.error) return empty({ id: null }, schemaErrorMessage(deleted.error, "ลบรายการไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id: target });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "ลบรายการไม่สำเร็จ", false);
  }
}

function workflowStatusOf(value: unknown): string {
  const raw = text(value).toUpperCase();
  if (raw === "DRAFT_REVIEW" || raw === "SENT_TO_TENANT" || raw === "SIGNED_ARCHIVED") return raw;
  return "NONE";
}

function tenantDocKindOf(value: unknown): string {
  const raw = text(value).toUpperCase();
  if (
    raw === "DRAFT_CONTRACT" ||
    raw === "SIGNED_CONTRACT" ||
    raw === "REPLACEMENT_ADDENDUM" ||
    raw === "HANDOVER_CHECKLIST" ||
    raw === "OTHER_ATTACHMENT"
  ) {
    return raw;
  }
  return "OTHER_ATTACHMENT";
}

function tenantDocStatusOf(value: unknown): string {
  const raw = text(value).toUpperCase();
  if (raw === "SENT_TO_TENANT" || raw === "SIGNED_ARCHIVED") return raw;
  return "DRAFT_REVIEW";
}

export async function uploadAndScanTenantIdCardAction(input: {
  tenantId?: string | null;
  tenantCode?: string | null;
  imageBase64: string;
  runOcr?: boolean;
}): Promise<PropertyActionResult<{ vaultPath: string | null; ocr: UnifiedKycIdCardOcrResult | null }>> {
  try {
    const owner = await requireSuperAdmin();
    const parsed = parseJpegOrImageBase64(input.imageBase64);
    const tenantId = text(input.tenantId);
    let tenantName = "ผู้เช่า";
    let tenantCode = text(input.tenantCode);
    if (tenantId) {
      const found = await schemaAdmin().schema("prop").from("tenants").select("display_name, legal_full_name, tenant_code").eq("id", tenantId).maybeSingle();
      const row = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
      tenantName = text(row?.legal_full_name) || text(row?.display_name) || tenantName;
      tenantCode = tenantCode || text(row?.tenant_code);
    }
    const uploaded = await uploadUnifiedHrKycDoc({
      workspace: "prop",
      ownerToken: tenantCode || tenantId || "tenant",
      kind: "idcard",
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      ext: parsed.ext,
      actorUserId: owner.userId,
      actorName: "Super Admin",
      targetName: tenantName,
    });
    if (uploaded.error || !(uploaded.vaultUri || uploaded.storagePath)) {
      return empty({ vaultPath: null, ocr: null }, uploaded.error || "อัปโหลดบัตรประชาชนไม่สำเร็จ");
    }
    let ocr: UnifiedKycIdCardOcrResult | null = null;
    if (input.runOcr !== false) {
      try {
        ocr = await scanUnifiedThaiIdCardFromBuffer(parsed.buffer, parsed.mimeType);
      } catch {
        ocr = null;
      }
    }
    const vaultPath = uploaded.vaultUri || uploaded.storagePath;
    if (tenantId) {
      const found = await schemaAdmin().schema("prop").from("tenants").select("*").eq("id", tenantId).maybeSingle();
      const row = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
      const patch: Record<string, unknown> = {
        id_card_vault_path: vaultPath,
        updated_at: nowIso(),
      };
      if (ocr) {
        if (ocr.national_id) patch.tax_id_or_citizen_id = ocr.national_id;
        if (ocr.full_name_th) patch.legal_full_name = ocr.full_name_th;
        if (ocr.registered_address) patch.registered_address = ocr.registered_address;
        if (ocr.birth_date) patch.birth_date = ocr.birth_date;
        patch.is_lifetime_id_card = ocr.is_lifetime_id_card === true;
        patch.id_card_expiry_date = ocr.is_lifetime_id_card ? null : textOrNull(ocr.id_card_expiry_date);
        if (ocr.national_id || ocr.full_name_th) patch.kyc_recovery_status = "VERIFIED_COMPLETE";
        if (!text(row?.display_name) && ocr.full_name_th) patch.display_name = ocr.full_name_th;
      }
      const updated = await schemaAdmin().schema("prop").from("tenants").update(patch).eq("id", tenantId);
      if (updated.error) return empty({ vaultPath, ocr }, schemaErrorMessage(updated.error, "บันทึกบัตรประชาชนผู้เช่าไม่สำเร็จ"));
    }
    revalidateProperty();
    return empty({ vaultPath, ocr });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ vaultPath: null, ocr: null }, error instanceof Error ? error.message : "อัปโหลดบัตรประชาชนไม่สำเร็จ", false);
  }
}

export async function openTenantIdCardPreviewAction(
  tenantId: string,
): Promise<PropertyActionResult<HrKycVaultPreview | null>> {
  try {
    const owner = await requireSuperAdmin();
    const target = text(tenantId);
    if (!target) return empty(null, "ไม่พบผู้เช่า");
    const found = await schemaAdmin().schema("prop").from("tenants").select("display_name, legal_full_name, id_card_vault_path").eq("id", target).maybeSingle();
    const row = found.data && typeof found.data === "object" ? found.data as Record<string, unknown> : null;
    if (!row) return empty(null, "ไม่พบผู้เช่า");
    const resolved = await resolveUnifiedHrKycDocSignedUrl(
      [{ preferredBucket: "hr_private_docs", pathOrUrl: textOrNull(row.id_card_vault_path) }],
      180,
    );
    if (!resolved.signedUrl) return empty(null, resolved.error || "ยังไม่มีรูปบัตรประชาชนในคลังนิรภัย");
    const subjectName = text(row.legal_full_name) || text(row.display_name) || "ผู้เช่า";
    await logUnifiedIamHrAudit({
      workspace: "prop",
      actionType: "VIEW_TENANT_ID_CARD",
      actorUserId: owner.userId,
      actorName: "Super Admin",
      targetName: subjectName,
      details: { tenantId: target, bucket: resolved.bucket, path: resolved.path },
    });
    return empty({
      url: resolved.signedUrl,
      kind: "idcard",
      subjectName,
      legalEntityNameTh: legalEntityNameThForWorkspace("prop"),
      defaultWatermarkText: "สำเนาถูกต้อง ใช้สำหรับสัญญาเช่าทรัพย์สิน บจก. ลิ่มวรวิวัฒน์ จำกัด เท่านั้น",
      viewerName: "Super Admin",
      openedAtLabel: new Date().toLocaleString("th-TH"),
    });
  } catch (error) {
    rethrowNavigation(error);
    return empty(null, error instanceof Error ? error.message : "เปิดสำเนาบัตรประชาชนไม่สำเร็จ", false);
  }
}

export async function uploadTenantFolderDocumentAction(
  formData: FormData,
): Promise<PropertyActionResult<{ id: string | null; storagePath: string | null }>> {
  try {
    const owner = await requireSuperAdmin();
    const file = formData.get("file");
    if (!(file instanceof File)) return empty({ id: null, storagePath: null }, "กรุณาเลือกไฟล์");
    if (file.size > 20 * 1024 * 1024) return empty({ id: null, storagePath: null }, "ไฟล์ใหญ่เกิน 20MB");
    const mimeType = file.type || "application/octet-stream";
    if (!(mimeType === "application/pdf" || mimeType.startsWith("image/"))) {
      return empty({ id: null, storagePath: null }, "รองรับเฉพาะ PDF หรือรูปภาพ");
    }
    const tenantId = text(formData.get("tenantId"));
    if (!tenantId) return empty({ id: null, storagePath: null }, "กรุณาระบุผู้เช่า");
    const leaseId = textOrNull(formData.get("leaseId"));
    const unitId = textOrNull(formData.get("unitId"));
    const docKind = tenantDocKindOf(formData.get("docKind"));
    const docStatus = tenantDocStatusOf(formData.get("docStatus"));
    const title = text(formData.get("title")) || file.name || "เอกสารผู้เช่า";
    const entity = await loadLimwonwiwat();
    if (!entity) return empty({ id: null, storagePath: null }, "ไม่พบนิติบุคคล บจก.ลิ่มวรวิวัฒน์");
    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await uploadToCorporateVault({
      buffer,
      mimeType,
      workspace: "prop",
      folder: "tenant-docs",
      originalName: file.name,
    });
    if (!uploaded.storagePath) return empty({ id: null, storagePath: null }, uploaded.error || "อัปโหลดคลังเอกสารไม่สำเร็จ");
    const vaultDocId = crypto.randomUUID();
    const insertedDoc = await schemaAdmin().schema("holding").from("corporate_documents").insert({
      id: vaultDocId,
      legal_entity_id: entity.id,
      workspace_key: "prop",
      doc_category: "CONTRACT_LICENSE",
      title,
      file_storage_path: uploaded.storagePath,
      file_mime_type: mimeType,
      file_size_bytes: buffer.byteLength,
      tags: ["prop", "tenant-docs", docKind],
      notes: textOrNull(formData.get("notes")),
      uploaded_by: owner.userId,
      is_archived: false,
    });
    if (insertedDoc.error) {
      return empty({ id: null, storagePath: null }, schemaErrorMessage(insertedDoc.error, "บันทึกคลังเอกสารไม่สำเร็จ"), !isSchemaUnavailable(insertedDoc.error));
    }
    const id = crypto.randomUUID();
    const inserted = await schemaAdmin().schema("prop").from("tenant_documents").insert({
      id,
      tenant_id: tenantId,
      lease_id: leaseId,
      unit_id: unitId,
      vault_doc_id: vaultDocId,
      doc_kind: docKind,
      doc_status: docStatus,
      title,
      file_storage_path: uploaded.storagePath,
      file_mime_type: mimeType,
      file_size_bytes: buffer.byteLength,
      notes: textOrNull(formData.get("notes")),
      uploaded_by: owner.userId,
      created_at: nowIso(),
    });
    if (inserted.error) return empty({ id: null, storagePath: uploaded.storagePath }, schemaErrorMessage(inserted.error, "บันทึกคลังเอกสารผู้เช่าไม่สำเร็จ"));
    if (leaseId) {
      await schemaAdmin().schema("prop").from("lease_contracts").update({
        contract_vault_doc_id: vaultDocId,
        contract_vault_path: uploaded.storagePath,
        contract_workflow_status: docStatus === "DRAFT_REVIEW" || docStatus === "SENT_TO_TENANT" || docStatus === "SIGNED_ARCHIVED" ? docStatus : "DRAFT_REVIEW",
        updated_at: nowIso(),
      }).eq("id", leaseId);
    }
    revalidateProperty();
    return empty({ id, storagePath: uploaded.storagePath });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null, storagePath: null }, error instanceof Error ? error.message : "อัปโหลดเอกสารผู้เช่าไม่สำเร็จ", false);
  }
}

export async function updateTenantDocumentStatusAction(input: {
  id: string;
  docStatus: string;
  leaseId?: string | null;
}): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const id = text(input.id);
    if (!id) return empty({ id: null }, "ไม่พบเอกสาร");
    const docStatus = tenantDocStatusOf(input.docStatus);
    const updated = await schemaAdmin().schema("prop").from("tenant_documents").update({ doc_status: docStatus }).eq("id", id);
    if (updated.error) return empty({ id }, schemaErrorMessage(updated.error, "อัปเดตสถานะเอกสารไม่สำเร็จ"));
    const leaseId = text(input.leaseId);
    if (leaseId) {
      await schemaAdmin().schema("prop").from("lease_contracts").update({
        contract_workflow_status: workflowStatusOf(docStatus),
        updated_at: nowIso(),
      }).eq("id", leaseId);
    }
    revalidateProperty();
    return empty({ id });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "อัปเดตสถานะเอกสารไม่สำเร็จ", false);
  }
}

export async function deleteTenantDocumentAction(
  id: string,
): Promise<PropertyActionResult<{ id: string | null }>> {
  try {
    await requireSuperAdmin();
    const target = text(id);
    if (!target) return empty({ id: null }, "ไม่พบเอกสาร");
    const deleted = await schemaAdmin().schema("prop").from("tenant_documents").delete().eq("id", target);
    if (deleted.error) return empty({ id: null }, schemaErrorMessage(deleted.error, "ลบเอกสารผู้เช่าไม่สำเร็จ"));
    revalidateProperty();
    return empty({ id: target });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ id: null }, error instanceof Error ? error.message : "ลบเอกสารผู้เช่าไม่สำเร็จ", false);
  }
}
