"use client";

import { useEffect, useMemo, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  bulkQuickCreateLegacyUnitsAndLeasesAction,
  deleteLandTaxAssessmentAction,
  deleteUnitHoldingExpenseAction,
  generateMonthlyRentRollAction,
  getPropertyWorkspaceAction,
  importPropKbankStatementAction,
  matchPropStatementLineToInvoiceAction,
  recordRentOrDepositPaymentAction,
  deleteTenantDocumentAction,
  openTenantIdCardPreviewAction,
  scanPropertyDeedOrHouseBookOcrAction,
  scanPropertyTransferSlipOcrAction,
  settleLeaseMoveOutDepositAction,
  updateRentInvoiceAdjustmentAction,
  updateTenantDocumentStatusAction,
  uploadAndScanTenantIdCardAction,
  uploadPropertyVaultDocumentAction,
  uploadTenantFolderDocumentAction,
  upsertLandEstateAction,
  upsertLandTaxAssessmentAction,
  upsertRentalUnitAction,
  upsertTenantAndLeaseAction,
  upsertUnitHoldingExpenseAction,
  voidOrDeleteUnpaidRentInvoiceAction,
} from "@/lib/actions/property";
import { computeBuildingAgeYearsFromBe, currentPeriodYm, totalSqWahFromRaiNganWah } from "@/lib/property/prop-math";
import { blockWindowFileDrop, encodeSystemImage } from "@/lib/system/client/webp-pipeline";
import { formatThaiCurrency } from "@/lib/utils/currency";
import { formatThaiDate } from "@/lib/utils/date-formatter";
import { CorporateCertifiedCopyModal } from "@/components/holding/corporate-certified-copy-modal";
import { LeaseContractBuilderModal } from "@/components/property/lease-contract-builder-modal";
import { RentDocumentPrintModal } from "@/components/property/rent-document-print-modal";
import { KycDocumentViewerModal } from "@/components/shared/kyc/kyc-document-viewer-modal";
import { Button } from "@/components/ui/button";
import type { CorporateDocumentRow } from "@/types/holding";
import type { HrKycVaultPreview } from "@/types/iam-kyc";
import {
  BUILDING_STRUCTURE_LABEL,
  CORP_KBANK_ACCOUNT_NAME,
  CORP_KBANK_ACCOUNT_NO,
  DEPOSIT_HOLDER_BADGE,
  DEPOSIT_HOLDER_LABEL,
  DEPOSIT_VERIFICATION_BADGE,
  DEPOSIT_VERIFICATION_LABEL,
  CONTRACT_WORKFLOW_BADGE,
  CONTRACT_WORKFLOW_LABEL,
  LAND_ESTATE_USAGE_LABEL,
  LAND_TAX_AUDIT_BADGE,
  LAND_TAX_AUDIT_LABEL,
  LEASE_ORIGIN_BADGE,
  LEASE_ORIGIN_LABEL,
  LEASE_USAGE_LABEL,
  LEGACY_TRANSITION_ACCOUNT_HINT,
  OCCUPANCY_LABEL,
  PAYMENT_STATUS_LABEL,
  PROP_TAB_KEYS,
  PROP_TAB_LABEL,
  TENANT_DOC_KIND_LABEL,
  WHT_BORNE_LABEL,
  type BuildingStructureType,
  type DepositHolderType,
  type DepositVerificationStatus,
  type LandEstateUsageCategory,
  type LandTaxAuditStatus,
  type LeaseOrigin,
  type ContractWorkflowStatus,
  type OccupancyStatus,
  type PropertySlipOcrResult,
  type PropertyVaultKind,
  type PropertyWorkspacePayload,
  type PropLandEstateRow,
  type PropLeaseContractRow,
  type PropRentalUnitRow,
  type PropTabKey,
  type PropTenantRow,
  type RentDocumentPrintKind,
  type TenantDocKind,
  type WhtBorneMode,
} from "@/types/property";

function money(value: number | null | undefined): string {
  return formatThaiCurrency(Number(value) || 0);
}

function asTab(value: string | null | undefined): PropTabKey {
  return PROP_TAB_KEYS.includes(value as PropTabKey) ? (value as PropTabKey) : "rent-roll";
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

async function prepareUploadFile(file: File): Promise<File> {
  if (file.type.startsWith("image/")) return encodeSystemImage(file, "OCR_CLARITY");
  return file;
}

function fieldClass() {
  return "h-10 w-full rounded-lg border border-amber-200 bg-white px-3 text-sm outline-none focus:border-amber-700";
}

function FormField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium text-amber-950">{label}</span>
      {children}
      {hint ? <span className="block text-[11px] text-slate-500">{hint}</span> : null}
    </label>
  );
}

function maskId(value: string | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  if (raw.length <= 4) return raw;
  return `${"*".repeat(raw.length - 4)}${raw.slice(-4)}`;
}

function Pill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-3 py-1.5 text-sm ${active ? "bg-amber-950 text-white" : "bg-amber-50 text-amber-950"}`}
    >
      {children}
    </button>
  );
}

function UploadActionButton({
  label,
  accept,
  disabled,
  onFile,
}: {
  label: string;
  accept: string;
  disabled?: boolean;
  onFile: (file: File) => void;
}) {
  return (
    <label
      className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50/70 px-3 text-xs font-medium text-amber-950 transition hover:bg-amber-100 ${
        disabled ? "pointer-events-none opacity-50" : ""
      }`}
    >
      <span>{label}</span>
      <input
        type="file"
        accept={accept}
        disabled={disabled}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.currentTarget.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}

function CollapsiblePanel({
  title,
  open,
  onToggle,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between rounded-xl border border-amber-200 bg-white px-4 py-2.5 text-sm font-semibold text-amber-950 hover:bg-amber-50/60"
      >
        <span>{title}</span>
        <span>{open ? "▾ หุบเก็บ" : "▸ คลิกเพื่อกาง"}</span>
      </button>
      {open ? children : null}
    </div>
  );
}

function ListViewControls({
  groupByZone,
  onGroupByZone,
  groupLabel,
  filteredCount,
  onExpandAll,
  onCollapseAll,
}: {
  groupByZone: boolean;
  onGroupByZone: (next: boolean) => void;
  groupLabel: string;
  filteredCount: number;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Pill active={groupByZone} onClick={() => onGroupByZone(true)}>{groupLabel}</Pill>
      <Pill active={!groupByZone} onClick={() => onGroupByZone(false)}>📋 เรียงลำดับทั้งหมด</Pill>
      <button type="button" className="rounded-full bg-amber-50 px-3 py-1.5 text-sm text-amber-950" onClick={onExpandAll}>{`▾ กางทั้งหมด (${filteredCount})`}</button>
      <button type="button" className="rounded-full bg-amber-50 px-3 py-1.5 text-sm text-amber-950" onClick={onCollapseAll}>▴ หุบทั้งหมด</button>
    </div>
  );
}

function toggleSetId(setter: (updater: (prev: Set<string>) => Set<string>) => void, id: string) {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
}

function isAccordionExpanded(id: string, expandedIds: Set<string>, forceOpen: boolean, searchQuery: string, filteredCount: number) {
  return expandedIds.has(id) || forceOpen || (searchQuery.trim() !== "" && filteredCount === 1);
}

function copyIfPresent(value: string | null | undefined, successMessage: string) {
  const text = String(value ?? "").trim();
  if (!text) return;
  void navigator.clipboard.writeText(text);
  toast.success(successMessage);
}

function groupItemsByKey<T>(items: T[], keyOf: (item: T) => string): Array<{ key: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }
  return Array.from(groups.entries()).map(([key, grouped]) => ({ key, items: grouped }));
}

function formatGroupedEstateArea(estates: PropLandEstateRow[]): string {
  const totalWah = estates.reduce((sum, estate) => sum + totalSqWahFromRaiNganWah(estate.area_rai, estate.area_ngan, estate.area_sq_wah), 0);
  const rai = Math.floor(totalWah / 400);
  const remainder = totalWah - rai * 400;
  const ngan = Math.floor(remainder / 100);
  const wah = Math.round((remainder - ngan * 100) * 100) / 100;
  return `${rai}-${ngan}-${wah} ไร่`;
}

function ZoneGroupHeader({
  label,
  collapsed,
  onToggle,
}: {
  label: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex w-full items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-950 hover:bg-amber-100"
    >
      <span>{label}</span>
      <span>{collapsed ? "▸" : "▾"}</span>
    </button>
  );
}

type UnitDraft = {
  unit_code: string;
  house_no: string;
  unit_name_th: string;
  unit_type: string;
  estate_id: string;
  zone_label: string;
  address: string;
  occupancy_status: string;
  standard_monthly_rent: string;
  standard_deposit_months: string;
  house_reg_code_11: string;
  house_reg_office: string;
  house_head_name: string;
  building_structure_type: string;
  usable_area_sqm: string;
  built_year_be: string;
  electric_authority: string;
  electric_ca_no: string;
  electric_meter_no: string;
  electric_holder_name: string;
  last_electric_reading: string;
  water_authority: string;
  water_account_no: string;
  water_meter_no: string;
  water_holder_name: string;
  last_water_reading: string;
  notes: string;
};

type LeaseDraft = {
  display_name: string;
  legal_full_name: string;
  nickname: string;
  tenant_type: string;
  tax_id_or_citizen_id: string;
  phone: string;
  line_display_name: string;
  kyc_recovery_status: string;
  registered_address: string;
  birth_date: string;
  id_card_expiry_date: string;
  is_lifetime_id_card: boolean;
  tenant_notes: string;
  contract_no: string;
  unit_id: string;
  lease_origin: string;
  lease_usage_purpose: string;
  land_tax_borne_by: string;
  contract_status: string;
  start_date: string;
  end_date: string;
  monthly_rent: string;
  billing_due_day: string;
  vat_mode: string;
  wht_rate_pct: string;
  wht_borne_mode: string;
  late_fee_per_month: string;
  agreed_deposit_amount: string;
  deposit_months: string;
  deposit_holder_type: string;
  deposit_verification_status: string;
  deposit_evidence_note: string;
  receiving_bank_account_id: string;
  move_in_water_reading: string;
  move_in_electric_reading: string;
  is_stamp_duty_affixed: boolean;
  notes: string;
  contract_workflow_status: string;
  handover_items_note: string;
  electric_authority: string;
  electric_ca_no: string;
  electric_meter_no: string;
  electric_holder_name: string;
  water_authority: string;
  water_account_no: string;
  water_meter_no: string;
  water_holder_name: string;
};

type MoveOutDraft = {
  move_out_water_reading: string;
  move_out_electric_reading: string;
  unpaid_water_amount: string;
  unpaid_electric_amount: string;
  repair_deduction_amount: string;
  record_unpaid_utility_expense: boolean;
  notes: string;
};

type NewLeaseUtilityDraft = {
  electric_ca_no: string;
  electric_meter_no: string;
  water_account_no: string;
  water_meter_no: string;
};

type VacantUtilityDraft = {
  electric_authority: string;
  electric_ca_no: string;
  electric_meter_no: string;
  electric_holder_name: string;
  water_authority: string;
  water_account_no: string;
  water_meter_no: string;
  water_holder_name: string;
};

type EstateDraft = {
  estate_code: string;
  estate_name_th: string;
  usage_category: string;
  expense_target_workspace: string;
  title_deed_no: string;
  land_no: string;
  survey_page_no: string;
  cadastral_sheet: string;
  area_rai: string;
  area_ngan: string;
  area_sq_wah: string;
  province: string;
  district: string;
  subdistrict: string;
  local_tax_authority: string;
  owner_holder_name: string;
  lessor_legal_right_note: string;
  appraised_value_baht: string;
  is_individual_owner: boolean;
  vacant_consecutive_years: string;
  notes: string;
};

type InvoiceAdjustDraft = {
  extra_charge_amount: string;
  extra_charge_note: string;
  discount_amount: string;
  notes: string;
};

type SlipReviewState = {
  previewUrl: string;
  mimeType: string;
  base64: string;
  ocr: PropertySlipOcrResult;
  invoiceId: string;
  leaseId: string;
  paymentKind: string;
  channel: string;
};

function unitToDraft(unit: PropRentalUnitRow): UnitDraft {
  return {
    unit_code: unit.unit_code,
    house_no: unit.house_no,
    unit_name_th: unit.unit_name_th,
    unit_type: unit.unit_type,
    estate_id: unit.estate_id ?? "",
    zone_label: unit.zone_label ?? "",
    address: unit.address ?? "",
    occupancy_status: unit.occupancy_status,
    standard_monthly_rent: String(unit.standard_monthly_rent ?? 0),
    standard_deposit_months: String(unit.standard_deposit_months ?? 1),
    house_reg_code_11: unit.house_reg_code_11 ?? "",
    house_reg_office: unit.house_reg_office ?? "",
    house_head_name: unit.house_head_name ?? "",
    building_structure_type: unit.building_structure_type,
    usable_area_sqm: unit.usable_area_sqm == null ? "" : String(unit.usable_area_sqm),
    built_year_be: unit.built_year_be == null ? "" : String(unit.built_year_be),
    electric_authority: unit.electric_authority,
    electric_ca_no: unit.electric_ca_no ?? "",
    electric_meter_no: unit.electric_meter_no ?? "",
    electric_holder_name: unit.electric_holder_name ?? "",
    last_electric_reading: unit.last_electric_reading == null ? "" : String(unit.last_electric_reading),
    water_authority: unit.water_authority,
    water_account_no: unit.water_account_no ?? "",
    water_meter_no: unit.water_meter_no ?? "",
    water_holder_name: unit.water_holder_name ?? "",
    last_water_reading: unit.last_water_reading == null ? "" : String(unit.last_water_reading),
    notes: unit.notes ?? "",
  };
}

function utilityFieldsFromUnit(unit: PropRentalUnitRow | undefined) {
  return {
    electric_authority: unit?.electric_authority || "PEA",
    electric_ca_no: unit?.electric_ca_no ?? "",
    electric_meter_no: unit?.electric_meter_no ?? "",
    electric_holder_name: unit?.electric_holder_name ?? "",
    water_authority: unit?.water_authority || "PWA",
    water_account_no: unit?.water_account_no ?? "",
    water_meter_no: unit?.water_meter_no ?? "",
    water_holder_name: unit?.water_holder_name ?? "",
  };
}

function leaseToDraft(lease: PropLeaseContractRow, tenant: PropTenantRow | undefined, unit: PropRentalUnitRow | undefined): LeaseDraft {
  return {
    display_name: tenant?.display_name ?? "",
    legal_full_name: tenant?.legal_full_name ?? "",
    nickname: tenant?.nickname ?? "",
    tenant_type: tenant?.tenant_type ?? "INDIVIDUAL",
    tax_id_or_citizen_id: tenant?.tax_id_or_citizen_id ?? "",
    phone: tenant?.phone ?? "",
    line_display_name: tenant?.line_display_name ?? "",
    kyc_recovery_status: tenant?.kyc_recovery_status ?? "PARTIAL_INFO",
    registered_address: tenant?.registered_address ?? "",
    birth_date: tenant?.birth_date ?? "",
    id_card_expiry_date: tenant?.id_card_expiry_date ?? "",
    is_lifetime_id_card: tenant?.is_lifetime_id_card === true,
    tenant_notes: tenant?.notes ?? "",
    contract_no: lease.contract_no,
    unit_id: lease.unit_id,
    lease_origin: lease.lease_origin,
    lease_usage_purpose: lease.lease_usage_purpose,
    land_tax_borne_by: lease.land_tax_borne_by,
    contract_status: lease.contract_status,
    start_date: lease.start_date ?? "",
    end_date: lease.end_date ?? "",
    monthly_rent: String(lease.monthly_rent ?? 0),
    billing_due_day: String(lease.billing_due_day ?? 5),
    vat_mode: lease.vat_mode,
    wht_rate_pct: String(lease.wht_rate_pct ?? 0),
    wht_borne_mode: lease.wht_borne_mode || "DEDUCTED",
    late_fee_per_month: String(lease.late_fee_per_month ?? 0),
    agreed_deposit_amount: lease.agreed_deposit_amount == null ? "" : String(lease.agreed_deposit_amount),
    deposit_months: lease.deposit_months == null ? "" : String(lease.deposit_months),
    deposit_holder_type: lease.deposit_holder_type,
    deposit_verification_status: lease.deposit_verification_status,
    deposit_evidence_note: lease.deposit_evidence_note ?? "",
    receiving_bank_account_id: lease.receiving_bank_account_id ?? "",
    move_in_water_reading: lease.move_in_water_reading == null ? "" : String(lease.move_in_water_reading),
    move_in_electric_reading: lease.move_in_electric_reading == null ? "" : String(lease.move_in_electric_reading),
    is_stamp_duty_affixed: lease.is_stamp_duty_affixed,
    notes: lease.notes ?? "",
    contract_workflow_status: lease.contract_workflow_status || "NONE",
    handover_items_note: lease.handover_items_note ?? "",
    ...utilityFieldsFromUnit(unit),
  };
}

function estateToDraft(estate: PropLandEstateRow): EstateDraft {
  return {
    estate_code: estate.estate_code,
    estate_name_th: estate.estate_name_th,
    usage_category: estate.usage_category,
    expense_target_workspace: estate.expense_target_workspace || "prop",
    title_deed_no: estate.title_deed_no ?? "",
    land_no: estate.land_no ?? "",
    survey_page_no: estate.survey_page_no ?? "",
    cadastral_sheet: estate.cadastral_sheet ?? "",
    area_rai: String(estate.area_rai ?? 0),
    area_ngan: String(estate.area_ngan ?? 0),
    area_sq_wah: String(estate.area_sq_wah ?? 0),
    province: estate.province ?? "",
    district: estate.district ?? "",
    subdistrict: estate.subdistrict ?? "",
    local_tax_authority: estate.local_tax_authority ?? "",
    owner_holder_name: estate.owner_holder_name ?? "",
    lessor_legal_right_note: estate.lessor_legal_right_note ?? "",
    appraised_value_baht: String(estate.appraised_value_baht ?? 0),
    is_individual_owner: estate.is_individual_owner,
    vacant_consecutive_years: String(estate.vacant_consecutive_years ?? 0),
    notes: estate.notes ?? "",
  };
}

export function PropertyWorkspace({
  initial,
  initialTab,
  schemaMessage,
}: {
  initial: PropertyWorkspacePayload;
  initialTab?: string | null;
  schemaMessage?: string | null;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<PropTabKey>(asTab(initialTab));
  const [data, setData] = useState(initial);
  const [periodYm, setPeriodYm] = useState(initial.periodYm || "2027-01");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [bulkText, setBulkText] = useState("");
  const [vaultDoc, setVaultDoc] = useState<CorporateDocumentRow | null>(null);
  const [printKind, setPrintKind] = useState<RentDocumentPrintKind | null>(null);
  const [printInvoiceId, setPrintInvoiceId] = useState<string | null>(null);
  const [printLeaseId, setPrintLeaseId] = useState<string | null>(null);
  const [printPaymentId, setPrintPaymentId] = useState<string | null>(null);
  const [rentQuery, setRentQuery] = useState("");
  const [rentFilter, setRentFilter] = useState<"ALL" | "UNPAID" | "PAID">("ALL");
  const [adjustInvoiceId, setAdjustInvoiceId] = useState<string | null>(null);
  const [adjustDraft, setAdjustDraft] = useState<InvoiceAdjustDraft | null>(null);
  const [unitOccupancyFilter, setUnitOccupancyFilter] = useState("ALL");
  const [unitZoneFilter, setUnitZoneFilter] = useState("ALL");
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [unitDraft, setUnitDraft] = useState<UnitDraft | null>(null);
  const [leaseQuery, setLeaseQuery] = useState("");
  const [leaseFilter, setLeaseFilter] = useState("ALL");
  const [editingLeaseId, setEditingLeaseId] = useState<string | null>(null);
  const [leaseDraft, setLeaseDraft] = useState<LeaseDraft | null>(null);
  const [slipReview, setSlipReview] = useState<SlipReviewState | null>(null);
  const [estateQuery, setEstateQuery] = useState("");
  const [estateFilter, setEstateFilter] = useState<"ALL" | "prop" | "agri">("ALL");
  const [editingEstateId, setEditingEstateId] = useState<string | null>(null);
  const [estateDraft, setEstateDraft] = useState<EstateDraft | null>(null);
  const [kycPreview, setKycPreview] = useState<HrKycVaultPreview | null>(null);
  const [builderLeaseId, setBuilderLeaseId] = useState<string | null>(null);
  const [folderLeaseId, setFolderLeaseId] = useState<string | null>(null);
  const [attachDocKind, setAttachDocKind] = useState<TenantDocKind>("SIGNED_CONTRACT");
  const [attachDocStatus, setAttachDocStatus] = useState("SIGNED_ARCHIVED");
  const [newLeaseUnitId, setNewLeaseUnitId] = useState("");
  const [newLeaseUtilities, setNewLeaseUtilities] = useState<NewLeaseUtilityDraft>({
    electric_ca_no: "",
    electric_meter_no: "",
    water_account_no: "",
    water_meter_no: "",
  });
  const [moveOutLeaseId, setMoveOutLeaseId] = useState<string | null>(null);
  const [moveOutDraft, setMoveOutDraft] = useState<MoveOutDraft | null>(null);
  const [vacantFilter, setVacantFilter] = useState<"VACANT" | "CARETAKER" | "ALL">("VACANT");
  const [vacantQuery, setVacantQuery] = useState("");
  const [vacantEditUnitId, setVacantEditUnitId] = useState<string | null>(null);
  const [vacantUtilityDraft, setVacantUtilityDraft] = useState<VacantUtilityDraft | null>(null);
  const [showBulkImportPanel, setShowBulkImportPanel] = useState(false);
  const [showNewLeasePanel, setShowNewLeasePanel] = useState(false);
  const [showNewEstatePanel, setShowNewEstatePanel] = useState(false);
  const [showNewTaxAssessmentPanel, setShowNewTaxAssessmentPanel] = useState(false);
  const [showVacantExpenseHistory, setShowVacantExpenseHistory] = useState(false);
  const [expandedUnitIds, setExpandedUnitIds] = useState<Set<string>>(() => new Set());
  const [expandedLeaseIds, setExpandedLeaseIds] = useState<Set<string>>(() => new Set());
  const [expandedVacantIds, setExpandedVacantIds] = useState<Set<string>>(() => new Set());
  const [expandedEstateIds, setExpandedEstateIds] = useState<Set<string>>(() => new Set());
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Set<string>>(() => new Set());
  const [groupByZone, setGroupByZone] = useState(true);

  useEffect(() => blockWindowFileDrop(), []);
  useEffect(() => {
    setTab(asTab(initialTab));
  }, [initialTab]);
  useEffect(() => () => {
    if (slipReview?.previewUrl) URL.revokeObjectURL(slipReview.previewUrl);
  }, [slipReview?.previewUrl]);

  const unitsById = useMemo(() => new Map(data.units.map((row) => [row.id, row])), [data.units]);
  const tenantsById = useMemo(() => new Map(data.tenants.map((row) => [row.id, row])), [data.tenants]);
  const leasesById = useMemo(() => new Map(data.leases.map((row) => [row.id, row])), [data.leases]);
  const invoicesById = useMemo(() => new Map(data.invoices.map((row) => [row.id, row])), [data.invoices]);
  const periodInvoices = data.invoices.filter((row) => row.period_ym === periodYm);
  const defaultBank = data.bankAccounts.find((row) => row.is_default_receiving) ?? data.bankAccounts[0] ?? null;
  const zoneOptions = useMemo(
    () => Array.from(new Set(data.units.map((unit) => unit.zone_label).filter((value): value is string => Boolean(value)))).sort(),
    [data.units],
  );

  async function reload(nextPeriod = periodYm) {
    const result = await getPropertyWorkspaceAction(nextPeriod);
    if (result.error) toast.error(result.error);
    else setData(result.data);
    router.refresh();
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  }

  function switchTab(next: PropTabKey) {
    setTab(next);
    router.replace(next === "land-tax" ? "/property?tab=land-tax" : `/property?tab=${next}`);
  }

  async function uploadVault(kind: PropertyVaultKind, targetId: string, file: File, title: string) {
    const prepared = await prepareUploadFile(file);
    const form = new FormData();
    form.set("file", prepared);
    form.set("kind", kind);
    form.set("targetId", targetId);
    form.set("title", title);
    const result = await uploadPropertyVaultDocumentAction(form);
    if (result.error) toast.error(result.error);
    else {
      toast.success("อัปโหลดเข้าคลังเอกสารแล้ว");
      await reload();
    }
  }

  async function scanSlipFile(file: File) {
    const prepared = await prepareUploadFile(file);
    const base64 = await fileToBase64(prepared);
    const ocr = await scanPropertyTransferSlipOcrAction({ mimeType: prepared.type, base64Data: base64 });
    if (ocr.error || !ocr.data) {
      toast.error(ocr.error || "อ่านสลิปไม่สำเร็จ");
      return;
    }
    const ocrData = ocr.data;
    const unpaid = data.invoices.filter((invoice) => invoice.payment_status !== "PAID" && invoice.payment_status !== "VOID");
    const ranked = ocrData.rankedInvoiceIds.find((id) => unpaid.some((invoice) => invoice.id === id)) ?? unpaid[0]?.id ?? "";
    const rankedInvoice = ranked ? invoicesById.get(ranked) : null;
    setSlipReview((current) => {
      if (current?.previewUrl) URL.revokeObjectURL(current.previewUrl);
      return {
        previewUrl: URL.createObjectURL(prepared),
        mimeType: prepared.type,
        base64,
        ocr: ocrData,
        invoiceId: ranked,
        leaseId: rankedInvoice?.lease_id ?? "",
        paymentKind: "RENT",
        channel: (ocrData.payeeAccount || "").includes("3041") ? "LEGACY_TRANSITION_ACCOUNT" : "CORP_KBANK",
      };
    });
    toast.success(`อ่านสลิปได้ ${money(ocrData.amount)} กรุณาตรวจทานก่อนยืนยันบันทึก`);
  }

  async function uploadTenantIdCard(tenant: PropTenantRow | undefined, file: File) {
    if (!tenant) {
      toast.error("ยังไม่มีผู้เช่า");
      return;
    }
    const prepared = await encodeSystemImage(file, "OCR_CLARITY");
    const result = await uploadAndScanTenantIdCardAction({
      tenantId: tenant.id,
      tenantCode: tenant.tenant_code,
      imageBase64: await fileToBase64(prepared),
      runOcr: true,
    });
    if (result.error) {
      toast.error(result.error);
      return;
    }
    const ocr = result.data.ocr;
    toast.success(ocr?.full_name_th ? `อ่านบัตรได้ ${ocr.full_name_th}` : "อัปโหลดบัตรประชาชนเข้าคลังนิรภัยแล้ว");
    if (leaseDraft && ocr) {
      setLeaseDraft({
        ...leaseDraft,
        legal_full_name: ocr.full_name_th || leaseDraft.legal_full_name,
        display_name: leaseDraft.display_name || ocr.full_name_th || leaseDraft.display_name,
        tax_id_or_citizen_id: ocr.national_id || leaseDraft.tax_id_or_citizen_id,
        registered_address: ocr.registered_address || leaseDraft.registered_address,
        birth_date: ocr.birth_date || leaseDraft.birth_date,
        id_card_expiry_date: ocr.is_lifetime_id_card ? "" : (ocr.id_card_expiry_date || leaseDraft.id_card_expiry_date),
        is_lifetime_id_card: ocr.is_lifetime_id_card === true,
        kyc_recovery_status: ocr.national_id || ocr.full_name_th ? "VERIFIED_COMPLETE" : leaseDraft.kyc_recovery_status,
      });
    }
    await reload();
  }

  async function attachTenantFolderFile(lease: PropLeaseContractRow, file: File) {
    const prepared = await prepareUploadFile(file);
    const form = new FormData();
    form.set("file", prepared);
    form.set("tenantId", lease.tenant_id);
    form.set("leaseId", lease.id);
    form.set("unitId", lease.unit_id);
    form.set("docKind", attachDocKind);
    form.set("docStatus", attachDocStatus);
    form.set("title", `${TENANT_DOC_KIND_LABEL[attachDocKind]} ${lease.contract_no}`);
    const result = await uploadTenantFolderDocumentAction(form);
    if (result.error) toast.error(result.error);
    else {
      toast.success("แนบเอกสารผู้เช่าแล้ว");
      await reload();
    }
  }

  const printInvoice = printInvoiceId ? invoicesById.get(printInvoiceId) ?? null : null;
  const printLease = printLeaseId ? leasesById.get(printLeaseId) ?? (printInvoice ? leasesById.get(printInvoice.lease_id) ?? null : null) : (printInvoice ? leasesById.get(printInvoice.lease_id) ?? null : null);
  const printUnit = printLease ? unitsById.get(printLease.unit_id) ?? null : printInvoice ? unitsById.get(printInvoice.unit_id) ?? null : null;
  const printTenant = printLease ? tenantsById.get(printLease.tenant_id) ?? null : printInvoice ? tenantsById.get(printInvoice.tenant_id) ?? null : null;
  const printPayment = printPaymentId ? data.payments.find((row) => row.id === printPaymentId) ?? null : null;
  const builderLease = builderLeaseId ? leasesById.get(builderLeaseId) ?? null : null;
  const builderTenant = builderLease ? tenantsById.get(builderLease.tenant_id) ?? null : null;
  const builderUnit = builderLease ? unitsById.get(builderLease.unit_id) ?? null : null;
  const builderEstate = builderUnit?.estate_id ? data.estates.find((row) => row.id === builderUnit.estate_id) ?? null : null;

  const filteredUnits = data.units.filter((unit) => {
    const hay = `${unit.house_no} ${unit.house_reg_code_11 ?? ""} ${unit.water_meter_no ?? ""} ${unit.electric_meter_no ?? ""} ${unit.electric_ca_no ?? ""} ${unit.unit_name_th} ${unit.electric_holder_name ?? ""} ${unit.water_holder_name ?? ""} ${unit.zone_label ?? ""}`.toLowerCase();
    if (!hay.includes(query.trim().toLowerCase())) return false;
    if (unitOccupancyFilter !== "ALL" && unit.occupancy_status !== unitOccupancyFilter) return false;
    if (unitZoneFilter !== "ALL" && (unit.zone_label || "") !== unitZoneFilter) return false;
    return true;
  });

  const filteredInvoices = periodInvoices.filter((invoice) => {
    const unit = unitsById.get(invoice.unit_id);
    const tenant = tenantsById.get(invoice.tenant_id);
    const hay = `${invoice.invoice_no} ${unit?.house_no ?? ""} ${tenant?.display_name ?? ""}`.toLowerCase();
    if (!hay.includes(rentQuery.trim().toLowerCase())) return false;
    if (rentFilter === "UNPAID") return invoice.payment_status === "UNPAID" || invoice.payment_status === "PARTIAL";
    if (rentFilter === "PAID") return invoice.payment_status === "PAID";
    return true;
  });
  const periodBillTotal = periodInvoices.reduce((sum, row) => sum + Number(row.expected_net_transfer || 0), 0);
  const periodPaidTotal = periodInvoices.reduce((sum, row) => sum + Number(row.paid_amount || 0), 0);

  const filteredLeases = data.leases.filter((lease) => {
    const unit = unitsById.get(lease.unit_id);
    const tenant = tenantsById.get(lease.tenant_id);
    const hay = `${lease.contract_no} ${unit?.house_no ?? ""} ${tenant?.display_name ?? ""} ${tenant?.phone ?? ""} ${tenant?.line_display_name ?? ""} ${tenant?.tax_id_or_citizen_id ?? ""} ${unit?.electric_ca_no ?? ""} ${unit?.water_account_no ?? ""}`.toLowerCase();
    if (!hay.includes(leaseQuery.trim().toLowerCase())) return false;
    if (leaseFilter === "FLOOD") return lease.deposit_verification_status === "UNVERIFIED_FLOOD_LOSS";
    if (leaseFilter === "CONFIRMED") return lease.deposit_verification_status === "MUTUALLY_CONFIRMED" || lease.deposit_verification_status === "NEW_CONTRACT_COLLECTED";
    if (leaseFilter === "RENT") return Number(lease.monthly_rent) > 0;
    if (leaseFilter === "FREE") return Number(lease.monthly_rent) <= 0 || unitsById.get(lease.unit_id)?.occupancy_status === "CARETAKER_FREE";
    return true;
  });

  const filteredEstates = data.estates.filter((estate) => {
    const hay = `${estate.title_deed_no ?? ""} ${estate.survey_page_no ?? ""} ${estate.subdistrict ?? ""} ${estate.province ?? ""} ${estate.estate_name_th} ${estate.estate_code} ${estate.land_no ?? ""}`.toLowerCase();
    if (!hay.includes(estateQuery.trim().toLowerCase())) return false;
    if (estateFilter === "prop") return estate.expense_target_workspace === "prop";
    if (estateFilter === "agri") return estate.expense_target_workspace === "agri";
    return true;
  });

  const filteredVacantUnits = data.units.filter((unit) => {
    if (vacantFilter === "VACANT" && unit.occupancy_status !== "VACANT") return false;
    if (vacantFilter === "CARETAKER" && unit.occupancy_status !== "VACANT" && unit.occupancy_status !== "CARETAKER_FREE") return false;
    const hay = `${unit.house_no} ${unit.electric_ca_no ?? ""} ${unit.water_account_no ?? ""} ${unit.electric_holder_name ?? ""} ${unit.water_holder_name ?? ""} ${unit.electric_meter_no ?? ""} ${unit.water_meter_no ?? ""}`.toLowerCase();
    return hay.includes(vacantQuery.trim().toLowerCase());
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-amber-900">PR · บจก. ลิ่มวรวิวัฒน์ จำกัด</p>
          <h1 className="text-2xl font-bold text-slate-900">บ้านเช่า ที่ดิน และภาษีที่ดิน</h1>
          <p className="text-sm text-slate-500">โฉนด ทร.14 มิเตอร์ เงินประกันหลังน้ำท่วม 68 และชน Statement กสิกรไทย {CORP_KBANK_ACCOUNT_NO}</p>
        </div>
        <FormField label="งวดค่าเช่า">
          <input className={`${fieldClass()} w-40`} type="month" value={periodYm} onChange={(event) => {
            const next = event.target.value || currentPeriodYm();
            setPeriodYm(next);
            void reload(next);
          }} />
        </FormField>
      </div>

      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}

      <div className="grid gap-3 md:grid-cols-4 xl:grid-cols-8">
        {[
          ["บ้านทั้งหมด", data.kpis.unitCount],
          ["มีผู้เช่า", data.kpis.occupiedCount],
          ["ว่าง", data.kpis.vacantCount],
          ["บิลค้าง", data.kpis.unpaidInvoiceCount],
          ["ยอดค้างรับ", money(data.kpis.unpaidNetAmount)],
          ["เงินประกันรอยืนยัน", data.kpis.unverifiedDepositCount],
          ["ภาษีรอตรวจ", data.kpis.pendingTaxCount],
          ["Statement ค้างจับคู่", data.kpis.unmatchedStatementCount],
        ].map(([label, value]) => (
          <article key={String(label)} className="rounded-xl border border-amber-200 bg-white p-3">
            <p className="text-xs text-amber-900">{label}</p>
            <p className="text-lg font-semibold text-slate-900">{value}</p>
          </article>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {PROP_TAB_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => switchTab(key)}
            className={`rounded-full px-3 py-1.5 text-sm ${tab === key ? "bg-amber-950 text-white" : "bg-amber-50 text-amber-950"}`}
          >
            {PROP_TAB_LABEL[key]}
          </button>
        ))}
      </div>

      {tab === "rent-roll" ? (
        <section className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} className="bg-amber-900 hover:bg-amber-950" onClick={() => void run(async () => {
              const result = await generateMonthlyRentRollAction(periodYm);
              if (result.error) toast.error(result.error);
              else {
                toast.success(`สร้างบิลใหม่ ${result.data.created} ใบ`);
                await reload();
              }
            })}>⚡ สร้างบิลค่าเช่าประจำเดือนทั้งพอร์ต</Button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <article className="rounded-xl border border-amber-200 bg-white p-4">
              <p className="text-xs text-amber-900">ยอดบิลรวมงวดนี้</p>
              <p className="text-xl font-semibold">{money(periodBillTotal)}</p>
            </article>
            <article className="rounded-xl border border-amber-200 bg-white p-4">
              <p className="text-xs text-amber-900">รับชำระแล้ว</p>
              <p className="text-xl font-semibold">{money(periodPaidTotal)}</p>
            </article>
          </div>
          <FormField label="ค้นหาบิลค่าเช่า">
            <input className={fieldClass()} placeholder="เลขบิล / บ้านเลขที่ / ชื่อผู้เช่า" value={rentQuery} onChange={(event) => setRentQuery(event.target.value)} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Pill active={rentFilter === "ALL"} onClick={() => setRentFilter("ALL")}>ทั้งหมด</Pill>
            <Pill active={rentFilter === "UNPAID"} onClick={() => setRentFilter("UNPAID")}>ยังไม่ชำระ</Pill>
            <Pill active={rentFilter === "PAID"} onClick={() => setRentFilter("PAID")}>ชำระครบ</Pill>
          </div>
          <div className="overflow-x-auto rounded-xl border border-amber-200 bg-white">
            <table className="min-w-full text-sm">
              <thead className="bg-amber-50 text-left text-amber-950">
                <tr>
                  <th className="px-3 py-2">บิล</th>
                  <th className="px-3 py-2">บ้าน</th>
                  <th className="px-3 py-2">ผู้เช่า</th>
                  <th className="px-3 py-2">ยอดสุทธิ</th>
                  <th className="px-3 py-2">สถานะ</th>
                  <th className="px-3 py-2">จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {filteredInvoices.map((invoice) => {
                  const unit = unitsById.get(invoice.unit_id);
                  const tenant = tenantsById.get(invoice.tenant_id);
                  return (
                    <tr key={invoice.id} className="border-t border-amber-100">
                      <td className="px-3 py-2">{invoice.invoice_no}<div className="text-xs text-slate-500">ครบ {formatThaiDate(invoice.due_date)}</div></td>
                      <td className="px-3 py-2">{unit?.house_no ?? "-"}</td>
                      <td className="px-3 py-2">{tenant?.display_name ?? "-"}</td>
                      <td className="px-3 py-2">{money(invoice.expected_net_transfer)}</td>
                      <td className="px-3 py-2">{PAYMENT_STATUS_LABEL[invoice.payment_status as keyof typeof PAYMENT_STATUS_LABEL] ?? invoice.payment_status}</td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          <Button size="sm" variant="outline" onClick={() => { setPrintKind("LINE_NOTICE"); setPrintInvoiceId(invoice.id); }}>คัดลอก LINE</Button>
                          <Button size="sm" variant="outline" onClick={() => { setPrintKind("RENT_RECEIPT"); setPrintInvoiceId(invoice.id); }}>พิมพ์ใบเสร็จ</Button>
                          <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy || invoice.payment_status === "PAID"} onClick={() => void run(async () => {
                            const result = await recordRentOrDepositPaymentAction({
                              payment_kind: "RENT",
                              invoice_id: invoice.id,
                              amount_received: invoice.expected_net_transfer,
                              receiving_bank_account_id: defaultBank?.id ?? null,
                              receiving_channel_bucket: "CORP_KBANK",
                            });
                            if (result.error) toast.error(result.error);
                            else {
                              toast.success(`บันทึกรับเงิน ${result.data.paymentNos.join(", ")}`);
                              await reload();
                            }
                          })}>รับชำระ KBANK</Button>
                          <Button size="sm" variant="outline" onClick={() => {
                            setAdjustInvoiceId(invoice.id);
                            setAdjustDraft({
                              extra_charge_amount: String(invoice.extra_charge_amount ?? 0),
                              extra_charge_note: invoice.extra_charge_note ?? "",
                              discount_amount: String(invoice.discount_amount ?? 0),
                              notes: invoice.notes ?? "",
                            });
                          }}>แก้ไขส่วนลด/หมายเหตุ</Button>
                          {invoice.payment_status === "UNPAID" && Number(invoice.paid_amount) === 0 ? (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                              const result = await voidOrDeleteUnpaidRentInvoiceAction(invoice.id);
                              if (result.error) toast.error(result.error);
                              else {
                                toast.success("ลบบิลแล้ว สร้างใหม่ได้จากปุ่มสร้างบิลทั้งพอร์ต");
                                await reload();
                              }
                            })}>ลบ/ออกใหม่</Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredInvoices.length === 0 ? <p className="p-4 text-sm text-slate-500">ยังไม่มีบิลในงวดนี้ กดสร้างบิลทั้งพอร์ตได้ทันที</p> : null}
          </div>
          {adjustInvoiceId && adjustDraft ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <h3 className="mb-3 font-semibold">แก้ไขส่วนลด/หมายเหตุ</h3>
              <div className="grid gap-2 md:grid-cols-2">
                <FormField label="ค่าใช้จ่ายเพิ่ม">
                  <input className={fieldClass()} value={adjustDraft.extra_charge_amount} onChange={(event) => setAdjustDraft({ ...adjustDraft, extra_charge_amount: event.target.value })} />
                </FormField>
                <FormField label="หมายเหตุค่าใช้จ่ายเพิ่ม">
                  <input className={fieldClass()} value={adjustDraft.extra_charge_note} onChange={(event) => setAdjustDraft({ ...adjustDraft, extra_charge_note: event.target.value })} />
                </FormField>
                <FormField label="ส่วนลด">
                  <input className={fieldClass()} value={adjustDraft.discount_amount} onChange={(event) => setAdjustDraft({ ...adjustDraft, discount_amount: event.target.value })} />
                </FormField>
                <FormField label="หมายเหตุบิล">
                  <input className={fieldClass()} value={adjustDraft.notes} onChange={(event) => setAdjustDraft({ ...adjustDraft, notes: event.target.value })} />
                </FormField>
              </div>
              <div className="mt-3 flex gap-2">
                <Button className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                  const result = await updateRentInvoiceAdjustmentAction({
                    invoice_id: adjustInvoiceId,
                    extra_charge_amount: Number(adjustDraft.extra_charge_amount),
                    extra_charge_note: adjustDraft.extra_charge_note,
                    discount_amount: Number(adjustDraft.discount_amount),
                    notes: adjustDraft.notes,
                  });
                  if (result.error) toast.error(result.error);
                  else {
                    setAdjustInvoiceId(null);
                    setAdjustDraft(null);
                    await reload();
                  }
                })}>บันทึกส่วนลด/หมายเหตุ</Button>
                <Button variant="outline" onClick={() => { setAdjustInvoiceId(null); setAdjustDraft(null); }}>ปิด</Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === "units-meters" ? (
        <section className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <FormField label="ค้นหาบ้านและมิเตอร์">
              <input className={fieldClass()} placeholder="บ้านเลขที่ / เลขรหัสประจำบ้าน / เลขมิเตอร์ / ชื่อผู้ถือมิเตอร์" value={query} onChange={(event) => setQuery(event.target.value)} />
            </FormField>
            <Button disabled={busy} variant="outline" onClick={() => void run(async () => {
              const result = await upsertRentalUnitAction({
                house_no: `NEW-${Date.now().toString().slice(-4)}`,
                occupancy_status: "VACANT",
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>เพิ่มบ้านใหม่</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Pill active={unitOccupancyFilter === "ALL"} onClick={() => setUnitOccupancyFilter("ALL")}>ทั้งหมด</Pill>
            <Pill active={unitOccupancyFilter === "OCCUPIED"} onClick={() => setUnitOccupancyFilter("OCCUPIED")}>มีผู้เช่า</Pill>
            <Pill active={unitOccupancyFilter === "VACANT"} onClick={() => setUnitOccupancyFilter("VACANT")}>ว่าง</Pill>
            <Pill active={unitOccupancyFilter === "CARETAKER_FREE"} onClick={() => setUnitOccupancyFilter("CARETAKER_FREE")}>ผู้ดูแล/ใช้ในกิจการ</Pill>
            <Pill active={unitOccupancyFilter === "MAINTENANCE"} onClick={() => setUnitOccupancyFilter("MAINTENANCE")}>ซ่อมบำรุง</Pill>
          </div>
          <div className="flex flex-wrap gap-2">
            <Pill active={unitZoneFilter === "ALL"} onClick={() => setUnitZoneFilter("ALL")}>ทุกโซน</Pill>
            {zoneOptions.map((zone) => (
              <Pill key={zone} active={unitZoneFilter === zone} onClick={() => setUnitZoneFilter(zone)}>{zone}</Pill>
            ))}
          </div>
          <CollapsiblePanel title="📥 วางข้อมูลด่วนหลายหลัง (กู้ข้อมูลหลังน้ำท่วม 68)" open={showBulkImportPanel} onToggle={() => setShowBulkImportPanel((open) => !open)}>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="mb-2 text-xs text-slate-600">บ้านเลขที่ | ชื่อผู้เช่าหรือชื่อไลน์ | ค่าเช่ารายเดือน | เลขมิเตอร์น้ำ | ทะเบียนผู้ใช้น้ำ | เลขมิเตอร์ไฟ | เลขผู้ใช้ไฟ CA | เลขรหัสประจำบ้าน 11 หลัก | โซน</p>
              <FormField label="วางข้อมูลด่วนหลายหลัง" hint="บ้านเลขที่ | ชื่อผู้เช่าหรือชื่อไลน์ | ค่าเช่า | มิเตอร์น้ำ | ทะเบียนน้ำ | มิเตอร์ไฟ | CA | รหัสประจำบ้าน | โซน">
                <textarea className="min-h-28 w-full rounded-lg border border-amber-200 p-3 text-sm" value={bulkText} onChange={(event) => setBulkText(event.target.value)} />
              </FormField>
              <Button className="mt-2 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                const result = await bulkQuickCreateLegacyUnitsAndLeasesAction(bulkText);
                if (result.error) toast.error(result.error);
                else {
                  toast.success(`นำเข้า ${result.data.created} หลัง`);
                  setBulkText("");
                  await reload();
                }
              })}>นำเข้าข้อมูลด่วน</Button>
            </div>
          </CollapsiblePanel>
          <ListViewControls
            groupByZone={groupByZone}
            onGroupByZone={setGroupByZone}
            groupLabel="🗂️ จัดกลุ่มตามโซนซอย"
            filteredCount={filteredUnits.length}
            onExpandAll={() => {
              setExpandedUnitIds(new Set(filteredUnits.map((unit) => unit.id)));
              setCollapsedGroupKeys(new Set());
            }}
            onCollapseAll={() => {
              setExpandedUnitIds(new Set());
              setEditingUnitId(null);
              setUnitDraft(null);
            }}
          />
          <div className="space-y-2">
            {(groupByZone ? groupItemsByKey(filteredUnits, (unit) => unit.zone_label || "ไม่ระบุโซน") : [{ key: "__all__", items: filteredUnits }]).map((group) => {
              const groupKey = `units:${group.key}`;
              const groupCollapsed = groupByZone && collapsedGroupKeys.has(groupKey);
              const sumRent = group.items.reduce((sum, unit) => sum + Number(unit.standard_monthly_rent || 0), 0);
              return (
                <div key={group.key} className="space-y-2">
                  {groupByZone ? (
                    <ZoneGroupHeader
                      label={`📍 โซน: ${group.key} (${group.items.length} หลัง · ค่าเช่ามาตรฐานรวม ${money(sumRent)})`}
                      collapsed={groupCollapsed}
                      onToggle={() => toggleSetId(setCollapsedGroupKeys, groupKey)}
                    />
                  ) : null}
                  {group.items.map((unit) => {
              const age = computeBuildingAgeYearsFromBe(unit.built_year_be);
              const estate = data.estates.find((row) => row.id === unit.estate_id);
              const unitExpanded = isAccordionExpanded(unit.id, expandedUnitIds, editingUnitId === unit.id, query, filteredUnits.length);
              if (groupCollapsed && !unitExpanded) return null;
              return (
                <article key={unit.id} className="space-y-3 rounded-xl border border-amber-200 bg-white p-3">
                  <div className="flex cursor-pointer flex-wrap items-start justify-between gap-2" onClick={() => toggleSetId(setExpandedUnitIds, unit.id)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-amber-950">{unitExpanded ? "▾" : "▸"}</span>
                      <h3 className="font-semibold text-slate-900">บ้านเลขที่ {unit.house_no}</h3>
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950">{OCCUPANCY_LABEL[unit.occupancy_status as OccupancyStatus] ?? unit.occupancy_status}</span>
                      {!groupByZone ? <span className="text-xs text-slate-500">โซน {unit.zone_label || "-"}</span> : null}
                      <span className="text-xs text-slate-600">{money(unit.standard_monthly_rent)}</span>
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950">{BUILDING_STRUCTURE_LABEL[unit.building_structure_type as BuildingStructureType] ?? unit.building_structure_type}</span>
                      {unit.house_book_front_signed_url || unit.house_book_head_signed_url ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">มีรูป ทร.14</span> : null}
                    </div>
                    <div className="flex flex-wrap gap-2" onClick={(event) => event.stopPropagation()}>
                      <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit.electric_ca_no, "คัดลอกเลข CA ไฟแล้ว")}>{`⚡ CA: ${unit.electric_ca_no || "-"}`}</Button>
                      <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit.water_account_no, "คัดลอกทะเบียนผู้ใช้น้ำแล้ว")}>{`💧 น้ำ: ${unit.water_account_no || "-"}`}</Button>
                      <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                        setExpandedUnitIds((prev) => new Set(prev).add(unit.id));
                        setEditingUnitId(unit.id);
                        setUnitDraft(unitToDraft(unit));
                      }}>✏️ แก้ไข</Button>
                    </div>
                  </div>
                  {unitExpanded ? (
                  <>
                  <div>
                    <p className="text-xs text-slate-500">{unit.unit_code} · {unit.house_reg_code_11 || "ยังไม่มีเลขรหัสประจำบ้าน"} · {OCCUPANCY_LABEL[unit.occupancy_status as OccupancyStatus] ?? unit.occupancy_status}</p>
                    <p className="text-xs text-slate-500">{estate?.estate_name_th || "ยังไม่ผูกโฉนด"} · โซน {unit.zone_label || "-"}</p>
                  </div>
                  {unit.house_book_front_signed_url || unit.house_book_head_signed_url ? (
                    <div className="grid grid-cols-2 gap-2">
                      {unit.house_book_front_signed_url ? <img src={unit.house_book_front_signed_url} alt="ทร.14 หน้าแรก" className="h-28 w-full rounded-lg object-cover" /> : null}
                      {unit.house_book_head_signed_url ? <img src={unit.house_book_head_signed_url} alt="ทร.14 หน้าเจ้าบ้าน" className="h-28 w-full rounded-lg object-cover" /> : null}
                    </div>
                  ) : <p className="text-xs text-slate-500">ยังไม่มีรูป ทร.14 แนบไว้</p>}
                  <p className="text-xs text-slate-600">อายุอาคาร {age ?? "-"} ปี · พื้นที่ใช้สอย {unit.usable_area_sqm ?? "-"} ตร.ม. · ค่าเช่า {money(unit.standard_monthly_rent)}</p>
                  <p className="text-xs text-slate-600">น้ำ {unit.water_meter_no || "-"} / ทะเบียน {unit.water_account_no || "-"} · ผู้ถือมิเตอร์น้ำ {unit.water_holder_name || "-"}</p>
                  <p className="text-xs text-slate-600">ไฟ {unit.electric_meter_no || "-"} / CA {unit.electric_ca_no || "-"} · ผู้ถือมิเตอร์ไฟ {unit.electric_holder_name || "-"}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                      setEditingUnitId(unit.id);
                      setUnitDraft(unitToDraft(unit));
                    }}>✏️ แก้ไขข้อมูลครบทุกช่อง</Button>
                    <UploadActionButton label="📤 อัปโหลด ทร.14 หน้าแรก" accept="image/*,application/pdf" disabled={busy} onFile={(file) => void run(() => uploadVault("HOUSE_BOOK_FRONT", unit.id, file, `ทร.14 หน้าแรก บ้าน ${unit.house_no}`))} />
                    <UploadActionButton label="📤 อัปโหลดหน้าเจ้าบ้าน" accept="image/*,application/pdf" disabled={busy} onFile={(file) => void run(() => uploadVault("HOUSE_BOOK_HEAD", unit.id, file, `ทร.14 หน้าเจ้าบ้าน บ้าน ${unit.house_no}`))} />
                    <UploadActionButton
                      label="🤖 สแกน ทร.14 OCR"
                      accept="image/*"
                      disabled={busy}
                      onFile={(file) => {
                        void run(async () => {
                          const prepared = await prepareUploadFile(file);
                          const result = await scanPropertyDeedOrHouseBookOcrAction({
                            kind: "HOUSE_BOOK",
                            mimeType: prepared.type,
                            base64Data: await fileToBase64(prepared),
                          });
                          if (result.error || !result.data || !("houseNo" in result.data)) {
                            toast.error(result.error || "OCR ไม่สำเร็จ");
                            return;
                          }
                          const ocr = result.data;
                          await upsertRentalUnitAction({
                            id: unit.id,
                            unit_code: unit.unit_code,
                            house_no: ocr.houseNo || unit.house_no,
                            house_reg_code_11: ocr.houseRegCode11,
                            house_reg_office: ocr.houseRegOffice,
                            house_head_name: ocr.houseHeadName,
                            address: ocr.address,
                            built_year_be: ocr.builtYearBe,
                            unit_name_th: unit.unit_name_th,
                          });
                          await uploadVault("HOUSE_BOOK_FRONT", unit.id, prepared, `ทร.14 บ้าน ${unit.house_no}`);
                        });
                      }}
                    />
                    {unit.house_book_front_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(unit.house_book_front_document)}>🖨️ พิมพ์สำเนาขีดคร่อม</Button> : null}
                    {unit.house_book_head_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(unit.house_book_head_document)}>พิมพ์หน้าเจ้าบ้าน</Button> : null}
                  </div>
                  {editingUnitId === unit.id && unitDraft ? (
                    <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <p className="text-sm font-semibold text-amber-950">1. ข้อมูลบ้านและทำเล</p>
                      <div className="grid gap-2 md:grid-cols-2">
                        <FormField label="รหัสยูนิต"><input className={fieldClass()} value={unitDraft.unit_code} onChange={(event) => setUnitDraft({ ...unitDraft, unit_code: event.target.value })} /></FormField>
                        <FormField label="บ้านเลขที่"><input className={fieldClass()} value={unitDraft.house_no} onChange={(event) => setUnitDraft({ ...unitDraft, house_no: event.target.value })} /></FormField>
                        <FormField label="ชื่อบ้าน"><input className={fieldClass()} value={unitDraft.unit_name_th} onChange={(event) => setUnitDraft({ ...unitDraft, unit_name_th: event.target.value })} /></FormField>
                        <FormField label="ประเภททรัพย์สิน">
                          <select className={fieldClass()} value={unitDraft.unit_type} onChange={(event) => setUnitDraft({ ...unitDraft, unit_type: event.target.value })}>
                            <option value="HOUSE">บ้าน</option>
                            <option value="TOWNHOUSE">ทาวน์เฮาส์</option>
                            <option value="COMMERCIAL">อาคารพาณิชย์</option>
                            <option value="LAND">ที่ดิน</option>
                          </select>
                        </FormField>
                        <FormField label="โฉนดที่ผูก">
                          <select className={fieldClass()} value={unitDraft.estate_id} onChange={(event) => setUnitDraft({ ...unitDraft, estate_id: event.target.value })}>
                            <option value="">ไม่ผูกโฉนด</option>
                            {data.estates.map((row) => <option key={row.id} value={row.id}>{row.estate_name_th} · {row.title_deed_no || row.estate_code}</option>)}
                          </select>
                        </FormField>
                        <FormField label="โซน"><input className={fieldClass()} value={unitDraft.zone_label} onChange={(event) => setUnitDraft({ ...unitDraft, zone_label: event.target.value })} /></FormField>
                        <FormField label="ที่อยู่"><input className={fieldClass()} value={unitDraft.address} onChange={(event) => setUnitDraft({ ...unitDraft, address: event.target.value })} /></FormField>
                        <FormField label="สถานะการอยู่อาศัย">
                          <select className={fieldClass()} value={unitDraft.occupancy_status} onChange={(event) => setUnitDraft({ ...unitDraft, occupancy_status: event.target.value })}>
                            <option value="OCCUPIED">มีผู้เช่า</option>
                            <option value="VACANT">ว่าง</option>
                            <option value="CARETAKER_FREE">ผู้ดูแลอยู่ฟรี</option>
                            <option value="MAINTENANCE">ซ่อมบำรุง</option>
                          </select>
                        </FormField>
                        <FormField label="ค่าเช่ามาตรฐาน"><input className={fieldClass()} value={unitDraft.standard_monthly_rent} onChange={(event) => setUnitDraft({ ...unitDraft, standard_monthly_rent: event.target.value })} /></FormField>
                        <FormField label="เงินประกันกี่เดือน"><input className={fieldClass()} value={unitDraft.standard_deposit_months} onChange={(event) => setUnitDraft({ ...unitDraft, standard_deposit_months: event.target.value })} /></FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">2. ทะเบียนบ้าน ทร.14 และตัวอาคาร</p>
                      <div className="grid gap-2 md:grid-cols-2">
                        <FormField label="เลขรหัสประจำบ้าน 11 หลัก"><input className={fieldClass()} value={unitDraft.house_reg_code_11} onChange={(event) => setUnitDraft({ ...unitDraft, house_reg_code_11: event.target.value })} /></FormField>
                        <FormField label="สำนักทะเบียน"><input className={fieldClass()} value={unitDraft.house_reg_office} onChange={(event) => setUnitDraft({ ...unitDraft, house_reg_office: event.target.value })} /></FormField>
                        <FormField label="ชื่อเจ้าบ้าน"><input className={fieldClass()} value={unitDraft.house_head_name} onChange={(event) => setUnitDraft({ ...unitDraft, house_head_name: event.target.value })} /></FormField>
                        <FormField label="โครงสร้างอาคาร">
                          <select className={fieldClass()} value={unitDraft.building_structure_type} onChange={(event) => setUnitDraft({ ...unitDraft, building_structure_type: event.target.value })}>
                            <option value="CONCRETE">ตึก/คอนกรีต</option>
                            <option value="HALF_WOOD">ครึ่งตึกครึ่งไม้</option>
                            <option value="WOOD">ไม้</option>
                            <option value="WAREHOUSE">โกดัง/โรงเรือน</option>
                            <option value="NONE">ที่ดินเปล่า</option>
                          </select>
                        </FormField>
                        <FormField label="พื้นที่ใช้สอย ตร.ม."><input className={fieldClass()} value={unitDraft.usable_area_sqm} onChange={(event) => setUnitDraft({ ...unitDraft, usable_area_sqm: event.target.value })} /></FormField>
                        <FormField label="ปีที่สร้าง พ.ศ."><input className={fieldClass()} value={unitDraft.built_year_be} onChange={(event) => setUnitDraft({ ...unitDraft, built_year_be: event.target.value })} /></FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">3. มิเตอร์ไฟฟ้า</p>
                      <div className="grid gap-2 md:grid-cols-2">
                        <FormField label="การไฟฟ้า">
                          <select className={fieldClass()} value={unitDraft.electric_authority} onChange={(event) => setUnitDraft({ ...unitDraft, electric_authority: event.target.value })}>
                            <option value="PEA">PEA</option>
                            <option value="MEA">MEA</option>
                            <option value="NONE">NONE</option>
                          </select>
                        </FormField>
                        <FormField label="เลข CA ไฟ"><input className={fieldClass()} value={unitDraft.electric_ca_no} onChange={(event) => setUnitDraft({ ...unitDraft, electric_ca_no: event.target.value })} /></FormField>
                        <FormField label="เลขมิเตอร์ไฟ"><input className={fieldClass()} value={unitDraft.electric_meter_no} onChange={(event) => setUnitDraft({ ...unitDraft, electric_meter_no: event.target.value })} /></FormField>
                        <FormField label="ชื่อผู้ถือมิเตอร์ไฟ"><input className={fieldClass()} value={unitDraft.electric_holder_name} onChange={(event) => setUnitDraft({ ...unitDraft, electric_holder_name: event.target.value })} /></FormField>
                        <FormField label="เลขอ่านไฟล่าสุด"><input className={fieldClass()} value={unitDraft.last_electric_reading} onChange={(event) => setUnitDraft({ ...unitDraft, last_electric_reading: event.target.value })} /></FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">4. มิเตอร์น้ำประปา</p>
                      <div className="grid gap-2 md:grid-cols-2">
                        <FormField label="การประปา">
                          <select className={fieldClass()} value={unitDraft.water_authority} onChange={(event) => setUnitDraft({ ...unitDraft, water_authority: event.target.value })}>
                            <option value="PWA">PWA</option>
                            <option value="MWA">MWA</option>
                            <option value="MUNICIPAL">MUNICIPAL</option>
                            <option value="WELL">WELL</option>
                            <option value="NONE">NONE</option>
                          </select>
                        </FormField>
                        <FormField label="ทะเบียนผู้ใช้น้ำ"><input className={fieldClass()} value={unitDraft.water_account_no} onChange={(event) => setUnitDraft({ ...unitDraft, water_account_no: event.target.value })} /></FormField>
                        <FormField label="เลขมิเตอร์น้ำ"><input className={fieldClass()} value={unitDraft.water_meter_no} onChange={(event) => setUnitDraft({ ...unitDraft, water_meter_no: event.target.value })} /></FormField>
                        <FormField label="ชื่อผู้ถือมิเตอร์น้ำ"><input className={fieldClass()} value={unitDraft.water_holder_name} onChange={(event) => setUnitDraft({ ...unitDraft, water_holder_name: event.target.value })} /></FormField>
                        <FormField label="เลขอ่านน้ำล่าสุด"><input className={fieldClass()} value={unitDraft.last_water_reading} onChange={(event) => setUnitDraft({ ...unitDraft, last_water_reading: event.target.value })} /></FormField>
                        <FormField label="หมายเหตุบ้าน"><input className={fieldClass()} value={unitDraft.notes} onChange={(event) => setUnitDraft({ ...unitDraft, notes: event.target.value })} /></FormField>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                          const result = await upsertRentalUnitAction({
                            id: unit.id,
                            unit_code: unitDraft.unit_code,
                            house_no: unitDraft.house_no,
                            unit_name_th: unitDraft.unit_name_th,
                            unit_type: unitDraft.unit_type,
                            estate_id: unitDraft.estate_id || null,
                            zone_label: unitDraft.zone_label,
                            address: unitDraft.address,
                            occupancy_status: unitDraft.occupancy_status,
                            standard_monthly_rent: Number(unitDraft.standard_monthly_rent),
                            standard_deposit_months: Number(unitDraft.standard_deposit_months),
                            house_reg_code_11: unitDraft.house_reg_code_11,
                            house_reg_office: unitDraft.house_reg_office,
                            house_head_name: unitDraft.house_head_name,
                            building_structure_type: unitDraft.building_structure_type,
                            usable_area_sqm: unitDraft.usable_area_sqm === "" ? null : Number(unitDraft.usable_area_sqm),
                            built_year_be: unitDraft.built_year_be === "" ? null : Number(unitDraft.built_year_be),
                            electric_authority: unitDraft.electric_authority,
                            electric_ca_no: unitDraft.electric_ca_no,
                            electric_meter_no: unitDraft.electric_meter_no,
                            electric_holder_name: unitDraft.electric_holder_name,
                            last_electric_reading: unitDraft.last_electric_reading === "" ? null : Number(unitDraft.last_electric_reading),
                            water_authority: unitDraft.water_authority,
                            water_account_no: unitDraft.water_account_no,
                            water_meter_no: unitDraft.water_meter_no,
                            water_holder_name: unitDraft.water_holder_name,
                            last_water_reading: unitDraft.last_water_reading === "" ? null : Number(unitDraft.last_water_reading),
                            notes: unitDraft.notes,
                          });
                          if (result.error) toast.error(result.error);
                          else {
                            setEditingUnitId(null);
                            setUnitDraft(null);
                            await reload();
                          }
                        })}>บันทึกบ้าน/มิเตอร์ครบทุกช่อง</Button>
                        <Button size="sm" variant="outline" onClick={() => { setEditingUnitId(null); setUnitDraft(null); }}>ปิด</Button>
                      </div>
                    </div>
                  ) : null}
                  </>
                  ) : null}
                </article>
              );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "tenants-deposits" ? (
        <section className="space-y-4">
          <CollapsiblePanel title="➕ เพิ่มผู้เช่าและสัญญาใหม่" open={showNewLeasePanel} onToggle={() => setShowNewLeasePanel((open) => !open)}>
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <div className="grid gap-2 md:grid-cols-3">
              <FormField label="บ้านที่เช่า">
                <select className={fieldClass()} id="lease-unit" value={newLeaseUnitId} onChange={(event) => {
                  const unitId = event.target.value;
                  const unit = unitsById.get(unitId);
                  setNewLeaseUnitId(unitId);
                  setNewLeaseUtilities({
                    electric_ca_no: unit?.electric_ca_no ?? "",
                    electric_meter_no: unit?.electric_meter_no ?? "",
                    water_account_no: unit?.water_account_no ?? "",
                    water_meter_no: unit?.water_meter_no ?? "",
                  });
                }}>
                  <option value="">เลือกบ้าน</option>
                  {data.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.house_no}</option>)}
                </select>
              </FormField>
              <FormField label="ชื่อผู้เช่า">
                <input className={fieldClass()} id="lease-name" />
              </FormField>
              <FormField label="ค่าเช่ารายเดือน">
                <input className={fieldClass()} id="lease-rent" />
              </FormField>
              <FormField label="ที่มาของสัญญา">
                <select className={fieldClass()} id="lease-origin" defaultValue="LEGACY_PRE_2570">
                  <option value="LEGACY_PRE_2570">ผู้เช่าเดิมก่อนปี 2570</option>
                  <option value="NEW_CORP_2570">ผู้เช่าใหม่ตั้งแต่ปี 2570</option>
                </select>
              </FormField>
              <FormField label="วัตถุประสงค์การเช่า">
                <select className={fieldClass()} id="lease-purpose" defaultValue="RESIDENTIAL">
                  <option value="RESIDENTIAL">อยู่อาศัย</option>
                  <option value="COMMERCIAL">พาณิชยกรรม</option>
                  <option value="LAND_LEASE">เช่าที่ดิน</option>
                </select>
              </FormField>
              <FormField label="เงินประกัน">
                <input className={fieldClass()} id="lease-deposit" />
              </FormField>
              <FormField label="เลขผู้ใช้ไฟฟ้า (CA 12 หลัก)" hint="ใช้ค้นหาจ่ายค่าไฟใน K PLUS (เติม 0 นำหน้าครบ 12 หลักอัตโนมัติ)">
                <input className={fieldClass()} value={newLeaseUtilities.electric_ca_no} onChange={(event) => setNewLeaseUtilities({ ...newLeaseUtilities, electric_ca_no: event.target.value })} />
              </FormField>
              <FormField label="รหัสเครื่องมิเตอร์ไฟ">
                <input className={fieldClass()} value={newLeaseUtilities.electric_meter_no} onChange={(event) => setNewLeaseUtilities({ ...newLeaseUtilities, electric_meter_no: event.target.value })} />
              </FormField>
              <FormField label="เลขทะเบียนผู้ใช้น้ำประปา" hint="ใช้ค้นหาจ่ายค่าน้ำประปาใน K PLUS / แอป กปภ.">
                <input className={fieldClass()} value={newLeaseUtilities.water_account_no} onChange={(event) => setNewLeaseUtilities({ ...newLeaseUtilities, water_account_no: event.target.value })} />
              </FormField>
              <FormField label="เลขมิเตอร์น้ำ">
                <input className={fieldClass()} value={newLeaseUtilities.water_meter_no} onChange={(event) => setNewLeaseUtilities({ ...newLeaseUtilities, water_meter_no: event.target.value })} />
              </FormField>
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const unitId = newLeaseUnitId || (document.getElementById("lease-unit") as HTMLSelectElement).value;
              const result = await upsertTenantAndLeaseAction({
                unit_id: unitId,
                display_name: (document.getElementById("lease-name") as HTMLInputElement).value,
                monthly_rent: Number((document.getElementById("lease-rent") as HTMLInputElement).value),
                lease_origin: (document.getElementById("lease-origin") as HTMLSelectElement).value,
                lease_usage_purpose: (document.getElementById("lease-purpose") as HTMLSelectElement).value,
                agreed_deposit_amount: Number((document.getElementById("lease-deposit") as HTMLInputElement).value),
                electric_ca_no: newLeaseUtilities.electric_ca_no,
                electric_meter_no: newLeaseUtilities.electric_meter_no,
                water_account_no: newLeaseUtilities.water_account_no,
                water_meter_no: newLeaseUtilities.water_meter_no,
              });
              if (result.error) toast.error(result.error);
              else {
                setNewLeaseUnitId("");
                setNewLeaseUtilities({ electric_ca_no: "", electric_meter_no: "", water_account_no: "", water_meter_no: "" });
                await reload();
              }
            })}>บันทึกผู้เช่า/สัญญา</Button>
          </div>
          </CollapsiblePanel>
          <FormField label="ค้นหาสัญญาและผู้เช่า">
            <input className={fieldClass()} placeholder="สัญญา / บ้าน / ผู้เช่า / โทร / LINE / เลขบัตร / CA / ทะเบียนน้ำ" value={leaseQuery} onChange={(event) => setLeaseQuery(event.target.value)} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Pill active={leaseFilter === "ALL"} onClick={() => setLeaseFilter("ALL")}>ทั้งหมด</Pill>
            <Pill active={leaseFilter === "FLOOD"} onClick={() => setLeaseFilter("FLOOD")}>รอยืนยันเงินประกันน้ำท่วม 68</Pill>
            <Pill active={leaseFilter === "CONFIRMED"} onClick={() => setLeaseFilter("CONFIRMED")}>ยืนยันเงินประกันแล้ว</Pill>
            <Pill active={leaseFilter === "RENT"} onClick={() => setLeaseFilter("RENT")}>มีค่าเช่ารายเดือน</Pill>
            <Pill active={leaseFilter === "FREE"} onClick={() => setLeaseFilter("FREE")}>พักฟรี/ดูแล</Pill>
          </div>
          <ListViewControls
            groupByZone={groupByZone}
            onGroupByZone={setGroupByZone}
            groupLabel="🗂️ จัดกลุ่มตามโซนซอย"
            filteredCount={filteredLeases.length}
            onExpandAll={() => {
              setExpandedLeaseIds(new Set(filteredLeases.map((lease) => lease.id)));
              setCollapsedGroupKeys(new Set());
            }}
            onCollapseAll={() => {
              setExpandedLeaseIds(new Set());
              setEditingLeaseId(null);
              setLeaseDraft(null);
              setMoveOutLeaseId(null);
              setMoveOutDraft(null);
            }}
          />
          <div className="space-y-2">
            {(groupByZone ? groupItemsByKey(filteredLeases, (lease) => unitsById.get(lease.unit_id)?.zone_label || "ไม่ระบุโซน") : [{ key: "__all__", items: filteredLeases }]).map((group) => {
              const groupKey = `leases:${group.key}`;
              const groupCollapsed = groupByZone && collapsedGroupKeys.has(groupKey);
              const sumMonthlyRent = group.items.reduce((sum, lease) => sum + Number(lease.monthly_rent || 0), 0);
              return (
                <div key={group.key} className="space-y-2">
                  {groupByZone ? (
                    <ZoneGroupHeader
                      label={`📍 โซน: ${group.key} (${group.items.length} สัญญา · ค่าเช่ารวม ${money(sumMonthlyRent)}/เดือน)`}
                      collapsed={groupCollapsed}
                      onToggle={() => toggleSetId(setCollapsedGroupKeys, groupKey)}
                    />
                  ) : null}
                  {group.items.map((lease) => {
              const unit = unitsById.get(lease.unit_id);
              const tenant = tenantsById.get(lease.tenant_id);
              const leaseDocs = (data.tenantDocuments ?? []).filter((doc) => doc.tenant_id === lease.tenant_id || doc.lease_id === lease.id);
              const workflow = (lease.contract_workflow_status || "NONE") as ContractWorkflowStatus;
              const expiryDays = lease.expiry_days_remaining;
              const leaseExpanded = isAccordionExpanded(lease.id, expandedLeaseIds, editingLeaseId === lease.id || moveOutLeaseId === lease.id, leaseQuery, filteredLeases.length);
              if (groupCollapsed && !leaseExpanded) return null;
              return (
                <article key={lease.id} className="rounded-xl border border-amber-200 bg-white p-3">
                  <div className="flex cursor-pointer flex-wrap items-start justify-between gap-2" onClick={() => toggleSetId(setExpandedLeaseIds, lease.id)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-amber-950">{leaseExpanded ? "▾" : "▸"}</span>
                      <h3 className="font-semibold">บ้าน {unit?.house_no ?? "-"} · {tenant?.display_name ?? "-"}</h3>
                      <span className="text-xs text-slate-600">{money(lease.monthly_rent)}/ด. (วันที่ {lease.billing_due_day})</span>
                      <span className="text-xs text-slate-600">ประกัน {money(lease.agreed_deposit_amount)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${DEPOSIT_VERIFICATION_BADGE[lease.deposit_verification_status as DepositVerificationStatus] ?? "bg-slate-100"}`}>{DEPOSIT_VERIFICATION_LABEL[lease.deposit_verification_status as DepositVerificationStatus] ?? lease.deposit_verification_status}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${CONTRACT_WORKFLOW_BADGE[workflow] ?? "bg-slate-100"}`}>{CONTRACT_WORKFLOW_LABEL[workflow] ?? lease.contract_workflow_status}</span>
                      {tenant?.has_id_card_in_vault ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">🪪 มีบัตร</span> : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⚠️ ขาดบัตร</span>}
                      {expiryDays !== null && expiryDays <= 60 ? (
                        <span className={`rounded-full px-2 py-0.5 text-xs ${expiryDays < 0 ? "bg-rose-100 text-rose-800" : expiryDays <= 30 ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-900"}`}>
                          {expiryDays < 0 ? "สัญญาครบกำหนดแล้ว" : `เหลืออายุสัญญา ${expiryDays} วัน`}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2" onClick={(event) => event.stopPropagation()}>
                      <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit?.electric_ca_no, "คัดลอกเลข CA ไฟแล้ว")}>{`⚡ ${unit?.electric_ca_no || "ไม่มี CA"}`}</Button>
                      <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit?.water_account_no, "คัดลอกทะเบียนผู้ใช้น้ำแล้ว")}>{`💧 ${unit?.water_account_no || "ไม่มีเลขน้ำ"}`}</Button>
                      <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                        setExpandedLeaseIds((prev) => new Set(prev).add(lease.id));
                        setEditingLeaseId(lease.id);
                        setLeaseDraft(leaseToDraft(lease, tenant, unit));
                      }}>✏️ แก้ไข</Button>
                    </div>
                  </div>
                  {leaseExpanded ? (
                  <>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{lease.contract_no} · บ้าน {unit?.house_no}</h3>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${LEASE_ORIGIN_BADGE[lease.lease_origin as LeaseOrigin] ?? "bg-slate-100"}`}>{LEASE_ORIGIN_LABEL[lease.lease_origin as LeaseOrigin] ?? lease.lease_origin}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${DEPOSIT_HOLDER_BADGE[lease.deposit_holder_type as DepositHolderType] ?? "bg-slate-100"}`}>{DEPOSIT_HOLDER_LABEL[lease.deposit_holder_type as DepositHolderType] ?? lease.deposit_holder_type}</span>
                  </div>
                  <p className="mt-2 text-sm text-slate-600">{tenant?.display_name} · {LEASE_USAGE_LABEL[lease.lease_usage_purpose as keyof typeof LEASE_USAGE_LABEL] ?? lease.lease_usage_purpose} · ค่าเช่า {money(lease.monthly_rent)} · ประกัน {money(lease.agreed_deposit_amount)}</p>
                  <p className="text-xs text-slate-500">โทร {tenant?.phone || "-"} · บัตร/ภาษี {maskId(tenant?.tax_id_or_citizen_id)} · LINE {tenant?.line_display_name || "-"} · ชำระภายในวันที่ {lease.billing_due_day}</p>
                  <p className="text-xs text-slate-500">หัก ณ ที่จ่าย: {WHT_BORNE_LABEL[lease.wht_borne_mode as WhtBorneMode] ?? lease.wht_borne_mode} · อัตรา {lease.wht_rate_pct}% · ค่าปรับ {money(lease.late_fee_per_month)}</p>
                  {lease.notes || tenant?.notes ? <p className="text-xs text-slate-500">หมายเหตุ {lease.notes || tenant?.notes}</p> : null}
                  <div className="mt-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span>⚡ ไฟฟ้า ({unit?.electric_authority || "PEA"}): CA {unit?.electric_ca_no || "ยังไม่ระบุ"}{unit?.electric_meter_no ? ` · มิเตอร์ ${unit.electric_meter_no}` : ""}{unit?.electric_holder_name ? ` · ชื่อบิล: ${unit.electric_holder_name}` : ""}</span>
                      <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit?.electric_ca_no, "คัดลอกเลขไฟแล้ว")}>📋 คัดลอกเลขไฟ</Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span>💧 ประปา ({unit?.water_authority || "PWA"}): ทะเบียน {unit?.water_account_no || "ยังไม่ระบุ"}{unit?.water_meter_no ? ` · มิเตอร์ ${unit.water_meter_no}` : ""}{unit?.water_holder_name ? ` · ชื่อบิล: ${unit.water_holder_name}` : ""}</span>
                      <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit?.water_account_no, "คัดลอกเลขน้ำแล้ว")}>📋 คัดลอกเลขน้ำ</Button>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                      setEditingLeaseId(lease.id);
                      setLeaseDraft(leaseToDraft(lease, tenant, unit));
                    }}>✏️ แก้ไขผู้เช่า & สัญญา</Button>
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => setBuilderLeaseId(lease.id)}>📄 สร้าง/พิมพ์สัญญาเช่าอัตโนมัติ</Button>
                    <UploadActionButton label="🪪 อัปโหลด/สแกนบัตร ปชช. (OCR)" accept="image/*" disabled={busy} onFile={(file) => void run(() => uploadTenantIdCard(tenant, file))} />
                    {tenant?.has_id_card_in_vault ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                        const result = await openTenantIdCardPreviewAction(tenant.id);
                        if (result.error || !result.data) toast.error(result.error || "เปิดสำเนาบัตรไม่สำเร็จ");
                        else setKycPreview(result.data);
                      })}>👁️ ดู/พิมพ์สำเนาบัตร ปชช.</Button>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={() => { setPrintKind("REPLACEMENT_ADDENDUM"); setPrintLeaseId(lease.id); }}>พิมพ์บันทึกทดแทน 1 หน้า</Button>
                    <Button size="sm" variant="outline" onClick={() => { setPrintKind("DEPOSIT_RECEIPT"); setPrintLeaseId(lease.id); }}>พิมพ์ใบรับเงินประกัน</Button>
                    <UploadActionButton label="📤 อัปโหลดสัญญา PDF" accept="application/pdf,image/*" disabled={busy} onFile={(file) => void run(() => uploadVault("LEASE_CONTRACT", lease.id, file, `สัญญาเช่า ${lease.contract_no}`))} />
                    {lease.contract_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(lease.contract_document)}>พิมพ์สำเนาสัญญา</Button> : null}
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                      const result = await upsertTenantAndLeaseAction({
                        tenant_id: lease.tenant_id,
                        lease_id: lease.id,
                        unit_id: lease.unit_id,
                        display_name: tenant?.display_name || "ผู้เช่า",
                        monthly_rent: lease.monthly_rent,
                        lease_origin: lease.lease_origin,
                        lease_usage_purpose: lease.lease_usage_purpose,
                        agreed_deposit_amount: lease.agreed_deposit_amount,
                        deposit_verification_status: lease.deposit_verification_status === "UNVERIFIED_FLOOD_LOSS" ? "TENANT_DECLARED" : lease.deposit_verification_status === "TENANT_DECLARED" ? "MUTUALLY_CONFIRMED" : lease.deposit_verification_status,
                      });
                      if (result.error) toast.error(result.error);
                      else await reload();
                    })}>เลื่อนขั้นยืนยันเงินประกัน</Button>
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => {
                      setMoveOutLeaseId(lease.id);
                      setMoveOutDraft({
                        move_out_water_reading: unit?.last_water_reading == null ? "" : String(unit.last_water_reading),
                        move_out_electric_reading: unit?.last_electric_reading == null ? "" : String(unit.last_electric_reading),
                        unpaid_water_amount: "",
                        unpaid_electric_amount: "",
                        repair_deduction_amount: "",
                        record_unpaid_utility_expense: true,
                        notes: "",
                      });
                    }}>Move-Out เคลียร์เงินประกัน</Button>
                  </div>
                  {editingLeaseId === lease.id && leaseDraft ? (
                    <div className="mt-3 space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <p className="text-sm font-semibold text-amber-950">1. ข้อมูลผู้เช่า & บัตรประชาชน</p>
                      <div className="flex flex-wrap items-center gap-2">
                        {tenant?.has_id_card_in_vault ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">🪪 มีรูปบัตร ปชช. ในคลังนิรภัยแล้ว</span> : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">⚠️ ยังไม่มีรูปบัตร ปชช.</span>}
                        <UploadActionButton label="🪪 อัปโหลด/สแกนบัตร ปชช. (OCR)" accept="image/*" disabled={busy} onFile={(file) => void run(() => uploadTenantIdCard(tenant, file))} />
                        {tenant?.has_id_card_in_vault ? (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                            const result = await openTenantIdCardPreviewAction(tenant.id);
                            if (result.error || !result.data) toast.error(result.error || "เปิดสำเนาบัตรไม่สำเร็จ");
                            else setKycPreview(result.data);
                          })}>👁️ ดู/พิมพ์สำเนาบัตร ปชช.</Button>
                        ) : null}
                      </div>
                      <div className="grid gap-2 md:grid-cols-3">
                        <FormField label="ชื่อที่แสดง"><input className={fieldClass()} value={leaseDraft.display_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, display_name: event.target.value })} /></FormField>
                        <FormField label="ชื่อตามกฎหมาย"><input className={fieldClass()} value={leaseDraft.legal_full_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, legal_full_name: event.target.value })} /></FormField>
                        <FormField label="ชื่อเล่น"><input className={fieldClass()} value={leaseDraft.nickname} onChange={(event) => setLeaseDraft({ ...leaseDraft, nickname: event.target.value })} /></FormField>
                        <FormField label="ประเภทผู้เช่า">
                          <select className={fieldClass()} value={leaseDraft.tenant_type} onChange={(event) => setLeaseDraft({ ...leaseDraft, tenant_type: event.target.value })}>
                            <option value="INDIVIDUAL">บุคคลธรรมดา</option>
                            <option value="CORPORATE">นิติบุคคล</option>
                          </select>
                        </FormField>
                        <FormField label="เลขบัตรประชาชน/เลขภาษี"><input className={fieldClass()} value={leaseDraft.tax_id_or_citizen_id} onChange={(event) => setLeaseDraft({ ...leaseDraft, tax_id_or_citizen_id: event.target.value })} /></FormField>
                        <FormField label="โทรศัพท์"><input className={fieldClass()} value={leaseDraft.phone} onChange={(event) => setLeaseDraft({ ...leaseDraft, phone: event.target.value })} /></FormField>
                        <FormField label="ชื่อไลน์"><input className={fieldClass()} value={leaseDraft.line_display_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, line_display_name: event.target.value })} /></FormField>
                        <FormField label="สถานะ KYC">
                          <select className={fieldClass()} value={leaseDraft.kyc_recovery_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, kyc_recovery_status: event.target.value })}>
                            <option value="PENDING_FLOOD_RECOVERY">รอเอกสารหลังน้ำท่วม</option>
                            <option value="PARTIAL_INFO">มีข้อมูลบางส่วน</option>
                            <option value="VERIFIED_COMPLETE">ตรวจครบแล้ว</option>
                          </select>
                        </FormField>
                        <FormField label="ที่อยู่ตามบัตร"><input className={fieldClass()} value={leaseDraft.registered_address} onChange={(event) => setLeaseDraft({ ...leaseDraft, registered_address: event.target.value })} /></FormField>
                        <FormField label="วันเกิด"><input className={fieldClass()} type="date" value={leaseDraft.birth_date} onChange={(event) => setLeaseDraft({ ...leaseDraft, birth_date: event.target.value })} /></FormField>
                        <FormField label="วันหมดอายุบัตร"><input className={fieldClass()} type="date" value={leaseDraft.id_card_expiry_date} onChange={(event) => setLeaseDraft({ ...leaseDraft, id_card_expiry_date: event.target.value })} disabled={leaseDraft.is_lifetime_id_card} /></FormField>
                        <FormField label="บัตรตลอดชีพ">
                          <span className="flex h-10 items-center gap-2 text-sm">
                            <input type="checkbox" checked={leaseDraft.is_lifetime_id_card} onChange={(event) => setLeaseDraft({ ...leaseDraft, is_lifetime_id_card: event.target.checked, id_card_expiry_date: event.target.checked ? "" : leaseDraft.id_card_expiry_date })} />
                            บัตรประชาชนตลอดชีพ
                          </span>
                        </FormField>
                        <FormField label="หมายเหตุผู้เช่า"><input className={fieldClass()} value={leaseDraft.tenant_notes} onChange={(event) => setLeaseDraft({ ...leaseDraft, tenant_notes: event.target.value })} /></FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">2. เงื่อนไขสัญญา & ค่าเช่า</p>
                      <div className="grid gap-2 md:grid-cols-3">
                        <FormField label="เลขสัญญา"><input className={fieldClass()} value={leaseDraft.contract_no} onChange={(event) => setLeaseDraft({ ...leaseDraft, contract_no: event.target.value })} /></FormField>
                        <FormField label="บ้านที่เช่า">
                          <select className={fieldClass()} value={leaseDraft.unit_id} onChange={(event) => {
                            const nextUnit = unitsById.get(event.target.value);
                            setLeaseDraft({ ...leaseDraft, unit_id: event.target.value, ...utilityFieldsFromUnit(nextUnit) });
                          }}>
                            {data.units.map((row) => <option key={row.id} value={row.id}>{row.house_no}</option>)}
                          </select>
                        </FormField>
                        <FormField label="ที่มาของสัญญา">
                          <select className={fieldClass()} value={leaseDraft.lease_origin} onChange={(event) => setLeaseDraft({ ...leaseDraft, lease_origin: event.target.value })}>
                            <option value="LEGACY_PRE_2570">ผู้เช่าเดิมก่อนปี 2570</option>
                            <option value="NEW_CORP_2570">ผู้เช่าใหม่ตั้งแต่ปี 2570</option>
                          </select>
                        </FormField>
                        <FormField label="วัตถุประสงค์การเช่า">
                          <select className={fieldClass()} value={leaseDraft.lease_usage_purpose} onChange={(event) => setLeaseDraft({ ...leaseDraft, lease_usage_purpose: event.target.value })}>
                            <option value="RESIDENTIAL">อยู่อาศัย</option>
                            <option value="COMMERCIAL">พาณิชยกรรม</option>
                            <option value="LAND_LEASE">เช่าที่ดิน</option>
                          </select>
                        </FormField>
                        <FormField label="สถานะสัญญา">
                          <select className={fieldClass()} value={leaseDraft.contract_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, contract_status: event.target.value })}>
                            <option value="ACTIVE">ใช้งาน</option>
                            <option value="DRAFT">ร่าง</option>
                            <option value="ENDED">สิ้นสุด</option>
                            <option value="TERMINATED_ABSCONDED">บอกเลิก/หนี</option>
                          </select>
                        </FormField>
                        <FormField label="สถานะออกสัญญา">
                          <select className={fieldClass()} value={leaseDraft.contract_workflow_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, contract_workflow_status: event.target.value })}>
                            <option value="NONE">{CONTRACT_WORKFLOW_LABEL.NONE}</option>
                            <option value="DRAFT_REVIEW">{CONTRACT_WORKFLOW_LABEL.DRAFT_REVIEW}</option>
                            <option value="SENT_TO_TENANT">{CONTRACT_WORKFLOW_LABEL.SENT_TO_TENANT}</option>
                            <option value="SIGNED_ARCHIVED">{CONTRACT_WORKFLOW_LABEL.SIGNED_ARCHIVED}</option>
                          </select>
                        </FormField>
                        <FormField label="วันเริ่มสัญญา"><input className={fieldClass()} type="date" value={leaseDraft.start_date} onChange={(event) => setLeaseDraft({ ...leaseDraft, start_date: event.target.value })} /></FormField>
                        <FormField label="วันสิ้นสุดสัญญา"><input className={fieldClass()} type="date" value={leaseDraft.end_date} onChange={(event) => setLeaseDraft({ ...leaseDraft, end_date: event.target.value })} /></FormField>
                        <FormField label="ค่าเช่ารายเดือน"><input className={fieldClass()} value={leaseDraft.monthly_rent} onChange={(event) => setLeaseDraft({ ...leaseDraft, monthly_rent: event.target.value })} /></FormField>
                        <FormField label="ชำระภายในวันที่"><input className={fieldClass()} value={leaseDraft.billing_due_day} onChange={(event) => setLeaseDraft({ ...leaseDraft, billing_due_day: event.target.value })} /></FormField>
                        <FormField label="โหมด VAT">
                          <select className={fieldClass()} value={leaseDraft.vat_mode} onChange={(event) => setLeaseDraft({ ...leaseDraft, vat_mode: event.target.value })}>
                            <option value="EXEMPT">ยกเว้น VAT</option>
                            <option value="EXCLUSIVE">VAT นอก</option>
                            <option value="INCLUSIVE">VAT ใน</option>
                          </select>
                        </FormField>
                        <FormField label="ค่าปรับรายเดือน"><input className={fieldClass()} value={leaseDraft.late_fee_per_month} onChange={(event) => setLeaseDraft({ ...leaseDraft, late_fee_per_month: event.target.value })} /></FormField>
                        <FormField label="บัญชีรับเงิน">
                          <select className={fieldClass()} value={leaseDraft.receiving_bank_account_id} onChange={(event) => setLeaseDraft({ ...leaseDraft, receiving_bank_account_id: event.target.value })}>
                            <option value="">บัญชีรับเงินเริ่มต้น</option>
                            {data.bankAccounts.map((bank) => <option key={bank.id} value={bank.id}>{bank.account_no} · {bank.account_name}</option>)}
                          </select>
                        </FormField>
                        <FormField label="หมายเหตุสัญญา"><input className={fieldClass()} value={leaseDraft.notes} onChange={(event) => setLeaseDraft({ ...leaseDraft, notes: event.target.value })} /></FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">3. ภาษี & ภาระภาษีที่ดิน</p>
                      <div className="grid gap-2 md:grid-cols-3">
                        <FormField label="ภาระภาษีที่ดิน">
                          <select className={fieldClass()} value={leaseDraft.land_tax_borne_by} onChange={(event) => setLeaseDraft({ ...leaseDraft, land_tax_borne_by: event.target.value })}>
                            <option value="LANDLORD">ผู้ให้เช่ารับภาษีที่ดิน</option>
                            <option value="TENANT">ผู้เช่ารับภาษีที่ดิน</option>
                          </select>
                        </FormField>
                        <FormField label="อัตราหัก ณ ที่จ่าย %"><input className={fieldClass()} value={leaseDraft.wht_rate_pct} onChange={(event) => setLeaseDraft({ ...leaseDraft, wht_rate_pct: event.target.value })} /></FormField>
                        <FormField label="โหมดหัก ณ ที่จ่าย">
                          <select className={fieldClass()} value={leaseDraft.wht_borne_mode} onChange={(event) => setLeaseDraft({ ...leaseDraft, wht_borne_mode: event.target.value })}>
                            <option value="NONE">{WHT_BORNE_LABEL.NONE}</option>
                            <option value="DEDUCTED">{WHT_BORNE_LABEL.DEDUCTED}</option>
                            <option value="TENANT_BEAR_ALL">{WHT_BORNE_LABEL.TENANT_BEAR_ALL}</option>
                          </select>
                        </FormField>
                        <FormField label="อากรแสตมป์">
                          <span className="flex h-10 items-center gap-2 text-sm">
                            <input type="checkbox" checked={leaseDraft.is_stamp_duty_affixed} onChange={(event) => setLeaseDraft({ ...leaseDraft, is_stamp_duty_affixed: event.target.checked })} />
                            ติดอากรแสตมป์แล้ว
                          </span>
                        </FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">4. เงินประกัน & มิเตอร์วันส่งมอบ</p>
                      <div className="grid gap-2 md:grid-cols-3">
                        <FormField label="เงินประกัน"><input className={fieldClass()} value={leaseDraft.agreed_deposit_amount} onChange={(event) => setLeaseDraft({ ...leaseDraft, agreed_deposit_amount: event.target.value })} /></FormField>
                        <FormField label="ประกันกี่เดือน"><input className={fieldClass()} value={leaseDraft.deposit_months} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_months: event.target.value })} /></FormField>
                        <FormField label="ผู้ถือเงินประกัน">
                          <select className={fieldClass()} value={leaseDraft.deposit_holder_type} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_holder_type: event.target.value })}>
                            <option value="LEGACY_INDIVIDUAL">ผู้ให้เช่าเดิมถือไว้</option>
                            <option value="COMPANY_LIMWONWIWAT">เข้าบัญชีบริษัท</option>
                            <option value="NONE">ไม่มีเงินประกัน</option>
                          </select>
                        </FormField>
                        <FormField label="สถานะยืนยันเงินประกัน">
                          <select className={fieldClass()} value={leaseDraft.deposit_verification_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_verification_status: event.target.value })}>
                            <option value="UNVERIFIED_FLOOD_LOSS">รอยืนยันหลังน้ำท่วม 68</option>
                            <option value="TENANT_DECLARED">ผู้เช่าแจ้งยอดแล้ว</option>
                            <option value="MUTUALLY_CONFIRMED">ยืนยันตรงกันแล้ว</option>
                            <option value="NEW_CONTRACT_COLLECTED">เก็บเข้าบัญชีบริษัทแล้ว</option>
                            <option value="SETTLED_RETURNED">เคลียร์คืนแล้ว</option>
                          </select>
                        </FormField>
                        <FormField label="หลักฐานเงินประกัน"><input className={fieldClass()} value={leaseDraft.deposit_evidence_note} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_evidence_note: event.target.value })} /></FormField>
                        <FormField label="เลขน้ำวันเข้าอยู่"><input className={fieldClass()} value={leaseDraft.move_in_water_reading} onChange={(event) => setLeaseDraft({ ...leaseDraft, move_in_water_reading: event.target.value })} /></FormField>
                        <FormField label="เลขไฟวันเข้าอยู่"><input className={fieldClass()} value={leaseDraft.move_in_electric_reading} onChange={(event) => setLeaseDraft({ ...leaseDraft, move_in_electric_reading: event.target.value })} /></FormField>
                        <FormField label="รายการกุญแจ/ทรัพย์สินวันส่งมอบ"><input className={fieldClass()} value={leaseDraft.handover_items_note} onChange={(event) => setLeaseDraft({ ...leaseDraft, handover_items_note: event.target.value })} /></FormField>
                      </div>
                      <p className="text-sm font-semibold text-amber-950">5. ทะเบียนมิเตอร์ไฟฟ้า & ประปาประจำบ้าน (ผูกติดกับบ้าน {unitsById.get(leaseDraft.unit_id)?.house_no || ""} ถาวร ใช้จ่ายบิลตอนย้ายออก/บ้านว่าง)</p>
                      <div className="grid gap-2 md:grid-cols-3">
                        <FormField label="การไฟฟ้า">
                          <select className={fieldClass()} value={leaseDraft.electric_authority} onChange={(event) => setLeaseDraft({ ...leaseDraft, electric_authority: event.target.value })}>
                            <option value="PEA">กฟภ. (PEA)</option>
                            <option value="MEA">กฟน. (MEA)</option>
                            <option value="NONE">ไม่มี</option>
                          </select>
                        </FormField>
                        <FormField label="เลขผู้ใช้ไฟฟ้า / บัญชีแสดงสัญญา (CA 12 หลัก)" hint="ใช้ค้นหาจ่ายค่าไฟใน K PLUS (เติม 0 นำหน้าครบ 12 หลักอัตโนมัติ)">
                          <input className={fieldClass()} value={leaseDraft.electric_ca_no} onChange={(event) => setLeaseDraft({ ...leaseDraft, electric_ca_no: event.target.value })} />
                        </FormField>
                        <FormField label="รหัสเครื่องมิเตอร์ไฟ"><input className={fieldClass()} value={leaseDraft.electric_meter_no} onChange={(event) => setLeaseDraft({ ...leaseDraft, electric_meter_no: event.target.value })} /></FormField>
                        <FormField label="ชื่อผู้ถือมิเตอร์ไฟ (ตามบิล)"><input className={fieldClass()} value={leaseDraft.electric_holder_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, electric_holder_name: event.target.value })} /></FormField>
                        <FormField label="การประปา">
                          <select className={fieldClass()} value={leaseDraft.water_authority} onChange={(event) => setLeaseDraft({ ...leaseDraft, water_authority: event.target.value })}>
                            <option value="PWA">กปภ. (PWA)</option>
                            <option value="MWA">กปน. (MWA)</option>
                            <option value="MUNICIPAL">ประปาเทศบาล-นิติฯ</option>
                            <option value="WELL">น้ำบาดาล</option>
                            <option value="NONE">ไม่มี</option>
                          </select>
                        </FormField>
                        <FormField label="เลขทะเบียนผู้ใช้น้ำประปา (11 หลัก)" hint="ใช้ค้นหาจ่ายค่าน้ำประปาใน K PLUS / แอป กปภ.">
                          <input className={fieldClass()} value={leaseDraft.water_account_no} onChange={(event) => setLeaseDraft({ ...leaseDraft, water_account_no: event.target.value })} />
                        </FormField>
                        <FormField label="เลขตัวเรือนมิเตอร์น้ำ"><input className={fieldClass()} value={leaseDraft.water_meter_no} onChange={(event) => setLeaseDraft({ ...leaseDraft, water_meter_no: event.target.value })} /></FormField>
                        <FormField label="ชื่อผู้ถือมิเตอร์น้ำ (ตามบิล)"><input className={fieldClass()} value={leaseDraft.water_holder_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, water_holder_name: event.target.value })} /></FormField>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                          const result = await upsertTenantAndLeaseAction({
                            tenant_id: lease.tenant_id,
                            lease_id: lease.id,
                            unit_id: leaseDraft.unit_id,
                            display_name: leaseDraft.display_name,
                            legal_full_name: leaseDraft.legal_full_name,
                            nickname: leaseDraft.nickname,
                            tenant_type: leaseDraft.tenant_type,
                            tax_id_or_citizen_id: leaseDraft.tax_id_or_citizen_id,
                            phone: leaseDraft.phone,
                            line_display_name: leaseDraft.line_display_name,
                            kyc_recovery_status: leaseDraft.kyc_recovery_status,
                            registered_address: leaseDraft.registered_address,
                            birth_date: leaseDraft.birth_date || null,
                            id_card_expiry_date: leaseDraft.is_lifetime_id_card ? null : (leaseDraft.id_card_expiry_date || null),
                            is_lifetime_id_card: leaseDraft.is_lifetime_id_card,
                            tenant_notes: leaseDraft.tenant_notes,
                            contract_no: leaseDraft.contract_no,
                            lease_origin: leaseDraft.lease_origin,
                            lease_usage_purpose: leaseDraft.lease_usage_purpose,
                            land_tax_borne_by: leaseDraft.land_tax_borne_by,
                            contract_status: leaseDraft.contract_status,
                            start_date: leaseDraft.start_date,
                            end_date: leaseDraft.end_date,
                            monthly_rent: Number(leaseDraft.monthly_rent),
                            billing_due_day: Number(leaseDraft.billing_due_day),
                            vat_mode: leaseDraft.vat_mode,
                            wht_rate_pct: Number(leaseDraft.wht_rate_pct),
                            wht_borne_mode: leaseDraft.wht_borne_mode,
                            late_fee_per_month: Number(leaseDraft.late_fee_per_month),
                            agreed_deposit_amount: leaseDraft.agreed_deposit_amount === "" ? null : Number(leaseDraft.agreed_deposit_amount),
                            deposit_months: leaseDraft.deposit_months === "" ? null : Number(leaseDraft.deposit_months),
                            deposit_holder_type: leaseDraft.deposit_holder_type,
                            deposit_verification_status: leaseDraft.deposit_verification_status,
                            deposit_evidence_note: leaseDraft.deposit_evidence_note,
                            receiving_bank_account_id: leaseDraft.receiving_bank_account_id || null,
                            move_in_water_reading: leaseDraft.move_in_water_reading === "" ? null : Number(leaseDraft.move_in_water_reading),
                            move_in_electric_reading: leaseDraft.move_in_electric_reading === "" ? null : Number(leaseDraft.move_in_electric_reading),
                            is_stamp_duty_affixed: leaseDraft.is_stamp_duty_affixed,
                            notes: leaseDraft.notes,
                            contract_workflow_status: leaseDraft.contract_workflow_status,
                            handover_items_note: leaseDraft.handover_items_note,
                            electric_authority: leaseDraft.electric_authority,
                            electric_ca_no: leaseDraft.electric_ca_no,
                            electric_meter_no: leaseDraft.electric_meter_no,
                            electric_holder_name: leaseDraft.electric_holder_name,
                            water_authority: leaseDraft.water_authority,
                            water_account_no: leaseDraft.water_account_no,
                            water_meter_no: leaseDraft.water_meter_no,
                            water_holder_name: leaseDraft.water_holder_name,
                          });
                          if (result.error) toast.error(result.error);
                          else {
                            setEditingLeaseId(null);
                            setLeaseDraft(null);
                            await reload();
                          }
                        })}>บันทึกผู้เช่าและสัญญา</Button>
                        <Button size="sm" variant="outline" onClick={() => { setEditingLeaseId(null); setLeaseDraft(null); }}>ปิด</Button>
                      </div>
                    </div>
                  ) : null}
                  {moveOutLeaseId === lease.id && moveOutDraft ? (
                    <div className="mt-3 space-y-3 rounded-lg border border-amber-300 bg-white p-3">
                      <h4 className="font-semibold text-amber-950">ย้ายออกและเคลียร์เงินประกัน · บ้าน {unit?.house_no}</h4>
                      <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>⚡ เลขผู้ใช้ไฟฟ้า CA: {unit?.electric_ca_no || "ยังไม่ระบุ"} (ชื่อในบิล: {unit?.electric_holder_name || "-"})</span>
                          <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(unit?.electric_ca_no || ""); toast.success("คัดลอกเลข CA แล้ว"); }}>คัดลอกไปเช็กยอด K PLUS</Button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span>💧 เลขทะเบียนผู้ใช้น้ำ: {unit?.water_account_no || "ยังไม่ระบุ"} (ชื่อในบิล: {unit?.water_holder_name || "-"})</span>
                          <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(unit?.water_account_no || ""); toast.success("คัดลอกทะเบียนน้ำแล้ว"); }}>คัดลอกไปเช็กยอด K PLUS</Button>
                        </div>
                      </div>
                      <div className="grid gap-2 md:grid-cols-3">
                        <FormField label="เลขหน่วยมิเตอร์น้ำวันย้ายออก"><input className={fieldClass()} value={moveOutDraft.move_out_water_reading} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, move_out_water_reading: event.target.value })} /></FormField>
                        <FormField label="เลขหน่วยมิเตอร์ไฟวันย้ายออก"><input className={fieldClass()} value={moveOutDraft.move_out_electric_reading} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, move_out_electric_reading: event.target.value })} /></FormField>
                        <FormField label="หักค่าน้ำประปาค้างชำระ (บาท)"><input className={fieldClass()} value={moveOutDraft.unpaid_water_amount} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, unpaid_water_amount: event.target.value })} /></FormField>
                        <FormField label="หักค่าไฟฟ้าค้างชำระ (บาท)"><input className={fieldClass()} value={moveOutDraft.unpaid_electric_amount} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, unpaid_electric_amount: event.target.value })} /></FormField>
                        <FormField label="หักค่าซ่อมแซม / ทำความสะอาด (บาท)"><input className={fieldClass()} value={moveOutDraft.repair_deduction_amount} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, repair_deduction_amount: event.target.value })} /></FormField>
                        <FormField label="หมายเหตุการย้ายออก"><input className={fieldClass()} value={moveOutDraft.notes} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, notes: event.target.value })} /></FormField>
                        <FormField label="บันทึกค่าน้ำ/ค่าไฟค้าง">
                          <span className="flex h-10 items-center gap-2 text-sm">
                            <input type="checkbox" checked={moveOutDraft.record_unpaid_utility_expense} onChange={(event) => setMoveOutDraft({ ...moveOutDraft, record_unpaid_utility_expense: event.target.checked })} />
                            บันทึกยอดค่าน้ำ/ค่าไฟค้างชำระเข้าประวัติค่าใช้จ่ายบ้านอัตโนมัติ
                          </span>
                        </FormField>
                      </div>
                      {(() => {
                        const depositHeld = Number(lease.agreed_deposit_amount) || 0;
                        const totalDeduct = (Number(moveOutDraft.unpaid_water_amount) || 0) + (Number(moveOutDraft.unpaid_electric_amount) || 0) + (Number(moveOutDraft.repair_deduction_amount) || 0);
                        const refund = Math.max(0, depositHeld - totalDeduct);
                        return (
                          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                            <p>เงินประกันที่ถือไว้ {money(depositHeld)}</p>
                            <p>รวมยอดหักทั้งหมด {money(totalDeduct)}</p>
                            <p className="font-semibold">ยอดเงินประกันสุทธิที่ต้องโอนคืนผู้เช่า {money(refund)}</p>
                          </div>
                        );
                      })()}
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                          const result = await settleLeaseMoveOutDepositAction({
                            lease_id: lease.id,
                            deductions: (Number(moveOutDraft.unpaid_water_amount) || 0) + (Number(moveOutDraft.unpaid_electric_amount) || 0) + (Number(moveOutDraft.repair_deduction_amount) || 0),
                            unpaid_water_amount: Number(moveOutDraft.unpaid_water_amount) || 0,
                            unpaid_electric_amount: Number(moveOutDraft.unpaid_electric_amount) || 0,
                            repair_deduction_amount: Number(moveOutDraft.repair_deduction_amount) || 0,
                            record_unpaid_utility_expense: moveOutDraft.record_unpaid_utility_expense,
                            move_out_water_reading: moveOutDraft.move_out_water_reading === "" ? null : Number(moveOutDraft.move_out_water_reading),
                            move_out_electric_reading: moveOutDraft.move_out_electric_reading === "" ? null : Number(moveOutDraft.move_out_electric_reading),
                            notes: moveOutDraft.notes,
                          });
                          if (result.error) toast.error(result.error);
                          else {
                            toast.success(`คืนเงินประกัน ${money(result.data.refund)}`);
                            setMoveOutLeaseId(null);
                            setMoveOutDraft(null);
                            await reload();
                          }
                        })}>✅ ยืนยันย้ายออก & ปรับสถานะเป็นบ้านว่าง</Button>
                        <Button size="sm" variant="outline" onClick={() => { setMoveOutLeaseId(null); setMoveOutDraft(null); }}>ปิด</Button>
                      </div>
                    </div>
                  ) : null}
                  <div className="mt-3 rounded-lg border border-amber-100 bg-amber-50/60 p-3">
                    <button type="button" className="text-sm font-medium text-amber-950" onClick={() => setFolderLeaseId(folderLeaseId === lease.id ? null : lease.id)}>
                      📁 คลังเอกสารประจำผู้เช่า ({leaseDocs.length} ไฟล์)
                    </button>
                    {folderLeaseId === lease.id ? (
                      <div className="mt-3 space-y-3">
                        <div className="grid gap-2 md:grid-cols-3">
                          <FormField label="ประเภทเอกสาร">
                            <select className={fieldClass()} value={attachDocKind} onChange={(event) => setAttachDocKind(event.target.value as TenantDocKind)}>
                              {Object.entries(TENANT_DOC_KIND_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                          </FormField>
                          <FormField label="สถานะเอกสาร">
                            <select className={fieldClass()} value={attachDocStatus} onChange={(event) => setAttachDocStatus(event.target.value)}>
                              <option value="DRAFT_REVIEW">ร่างรอตรวจ</option>
                              <option value="SENT_TO_TENANT">ส่งผู้เช่าตรวจแล้ว</option>
                              <option value="SIGNED_ARCHIVED">เซ็นเก็บเข้าคลังแล้ว</option>
                            </select>
                          </FormField>
                          <UploadActionButton label="+ แนบไฟล์สัญญาเซ็นแล้ว / เอกสารผู้เช่า" accept="application/pdf,image/*" disabled={busy} onFile={(file) => void run(() => attachTenantFolderFile(lease, file))} />
                        </div>
                        {leaseDocs.length === 0 ? <p className="text-xs text-slate-500">ยังไม่มีไฟล์ในคลังผู้เช่ารายนี้</p> : leaseDocs.map((doc) => (
                          <div key={doc.id} className="rounded-lg border border-amber-100 bg-white p-3 text-sm">
                            <p className="font-medium">{doc.title}</p>
                            <p className="text-xs text-slate-500">{TENANT_DOC_KIND_LABEL[doc.doc_kind as TenantDocKind] ?? doc.doc_kind} · {doc.doc_status} · {formatThaiDate(doc.created_at)}</p>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {doc.signed_url ? <Button size="sm" variant="outline" onClick={() => window.open(doc.signed_url || "", "_blank")}>เปิดดูไฟล์</Button> : null}
                              {doc.corporate_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(doc.corporate_document)}>🖨️ พิมพ์สำเนาขีดคร่อม</Button> : null}
                              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                                const result = await updateTenantDocumentStatusAction({ id: doc.id, docStatus: "DRAFT_REVIEW", leaseId: lease.id });
                                if (result.error) toast.error(result.error);
                                else await reload();
                              })}>ร่างรอตรวจ</Button>
                              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                                const result = await updateTenantDocumentStatusAction({ id: doc.id, docStatus: "SENT_TO_TENANT", leaseId: lease.id });
                                if (result.error) toast.error(result.error);
                                else await reload();
                              })}>ส่งผู้เช่าตรวจแล้ว</Button>
                              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                                const result = await updateTenantDocumentStatusAction({ id: doc.id, docStatus: "SIGNED_ARCHIVED", leaseId: lease.id });
                                if (result.error) toast.error(result.error);
                                else await reload();
                              })}>เซ็นเก็บเข้าคลังแล้ว</Button>
                              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                                const result = await deleteTenantDocumentAction(doc.id);
                                if (result.error) toast.error(result.error);
                                else await reload();
                              })}>ลบ</Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  </>
                  ) : null}
                </article>
              );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "slips-kbank" ? (
        <section className="grid gap-4 lg:grid-cols-2">
          <div
            className="rounded-xl border border-dashed border-amber-300 bg-white p-5"
            onDragOver={(event: ReactDragEvent<HTMLDivElement>) => { event.preventDefault(); event.stopPropagation(); }}
            onDrop={(event: ReactDragEvent<HTMLDivElement>) => {
              event.preventDefault();
              event.stopPropagation();
              const file = event.dataTransfer.files?.[0];
              if (!file) return;
              void run(() => scanSlipFile(file));
            }}
          >
            <h3 className="font-semibold">วางสลิปโอนเพื่อ OCR</h3>
            <p className="mt-1 text-sm text-slate-500">ระบบอ่านสลิปแล้วให้ตรวจทานก่อนบันทึก ไม่บันทึกทันทีเมื่อวางไฟล์ รวมบัญชีช่วงเปลี่ยนผ่าน {LEGACY_TRANSITION_ACCOUNT_HINT}</p>
            <FormField label="เลือกไฟล์สลิปโอน">
              <input className="mt-1 text-sm" type="file" accept="image/*" onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void run(() => scanSlipFile(file));
              }} />
            </FormField>
            {slipReview ? (
              <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
                <h4 className="font-semibold">ตรวจทานสลิปก่อนยืนยัน</h4>
                <img src={slipReview.previewUrl} alt="ตัวอย่างสลิป" className="max-h-64 w-full rounded-lg object-contain bg-white" />
                <div className="grid gap-1 text-sm text-slate-700">
                  <p>ยอด {money(slipReview.ocr.amount)} · วันที่ {slipReview.ocr.transferDate || "-"} {slipReview.ocr.transferTime || ""}</p>
                  <p>ผู้โอน {slipReview.ocr.senderName || "-"} · {slipReview.ocr.senderBank || "-"} · {slipReview.ocr.senderAccount || "-"}</p>
                  <p>ผู้รับ {slipReview.ocr.payeeName || "-"} · {slipReview.ocr.payeeAccount || "-"}</p>
                  <p>อ้างอิง {slipReview.ocr.transRef || "-"} · บันทึก {slipReview.ocr.memo || "-"}</p>
                </div>
                <FormField label="บิลค้างชำระ">
                  <select className={fieldClass()} value={slipReview.invoiceId} onChange={(event) => {
                    const invoiceId = event.target.value;
                    const invoice = invoiceId ? invoicesById.get(invoiceId) : null;
                    setSlipReview({ ...slipReview, invoiceId, leaseId: invoice?.lease_id ?? slipReview.leaseId });
                  }}>
                    <option value="">เลือกบิลค้างชำระ</option>
                    {data.invoices.filter((invoice) => invoice.payment_status !== "PAID" && invoice.payment_status !== "VOID").map((invoice) => (
                      <option key={invoice.id} value={invoice.id}>{invoice.invoice_no} · {unitsById.get(invoice.unit_id)?.house_no} · {money(invoice.expected_net_transfer)}</option>
                    ))}
                  </select>
                </FormField>
                <FormField label="สัญญาสำหรับเงินประกัน/แรกเข้า">
                  <select className={fieldClass()} value={slipReview.leaseId} onChange={(event) => setSlipReview({ ...slipReview, leaseId: event.target.value })}>
                    <option value="">เลือกสัญญา</option>
                    {data.leases.map((lease) => (
                      <option key={lease.id} value={lease.id}>{lease.contract_no} · บ้าน {unitsById.get(lease.unit_id)?.house_no}</option>
                    ))}
                  </select>
                </FormField>
                <FormField label="ประเภทการรับชำระ">
                  <select className={fieldClass()} value={slipReview.paymentKind} onChange={(event) => setSlipReview({ ...slipReview, paymentKind: event.target.value })}>
                    <option value="RENT">ค่าเช่ารายเดือน RENT</option>
                    <option value="SECURITY_DEPOSIT">เงินประกัน SECURITY_DEPOSIT</option>
                    <option value="MIXED_MOVE_IN">โอนรวมแรกเข้า MIXED_MOVE_IN</option>
                  </select>
                </FormField>
                <FormField label="บัญชีรับเงิน">
                  <select className={fieldClass()} value={slipReview.channel} onChange={(event) => setSlipReview({ ...slipReview, channel: event.target.value })}>
                    <option value="CORP_KBANK">บัญชีบริษัท KBANK {CORP_KBANK_ACCOUNT_NO}</option>
                    <option value="LEGACY_TRANSITION_ACCOUNT">บัญชีช่วงเปลี่ยนผ่าน {LEGACY_TRANSITION_ACCOUNT_HINT}</option>
                  </select>
                </FormField>
                <div className="flex flex-wrap gap-2">
                  <Button className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                    const invoice = slipReview.invoiceId ? invoicesById.get(slipReview.invoiceId) : null;
                    const result = await recordRentOrDepositPaymentAction({
                      payment_kind: slipReview.paymentKind,
                      invoice_id: slipReview.invoiceId || null,
                      lease_id: slipReview.leaseId || invoice?.lease_id || null,
                      unit_id: invoice?.unit_id ?? null,
                      tenant_id: invoice?.tenant_id ?? null,
                      amount_received: slipReview.ocr.amount ?? 0,
                      transfer_date: slipReview.ocr.transferDate,
                      transfer_time: slipReview.ocr.transferTime,
                      trans_ref: slipReview.ocr.transRef,
                      sender_bank: slipReview.ocr.senderBank,
                      sender_name: slipReview.ocr.senderName,
                      sender_account: slipReview.ocr.senderAccount,
                      payee_name: slipReview.ocr.payeeName,
                      payee_account: slipReview.ocr.payeeAccount,
                      slip_mime_type: slipReview.mimeType,
                      slip_base64: slipReview.base64,
                      receiving_channel_bucket: slipReview.channel,
                      receiving_bank_account_id: defaultBank?.id ?? null,
                    });
                    if (result.error) toast.error(result.error);
                    else {
                      toast.success(`บันทึกรับชำระแล้ว ${result.data.paymentNos.join(", ")}`);
                      if (slipReview.previewUrl) URL.revokeObjectURL(slipReview.previewUrl);
                      setSlipReview(null);
                      await reload();
                    }
                  })}>✅ ยืนยันบันทึกรับชำระและออกใบเสร็จ</Button>
                  <Button variant="outline" onClick={() => {
                    if (slipReview.previewUrl) URL.revokeObjectURL(slipReview.previewUrl);
                    setSlipReview(null);
                  }}>ยกเลิก</Button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="rounded-xl border border-amber-200 bg-white p-5">
            <h3 className="font-semibold">นำเข้า Statement กสิกรไทย</h3>
            <p className="mt-1 text-sm text-slate-500">รองรับ CSV/Excel ของบัญชี {CORP_KBANK_ACCOUNT_NO} ชื่อบัญชี {CORP_KBANK_ACCOUNT_NAME}</p>
            <FormField label="ไฟล์ Statement กสิกรไทย">
              <input className="mt-1 text-sm" type="file" accept=".csv,.xlsx,.xls" onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void run(async () => {
                  const result = await importPropKbankStatementAction({
                    fileName: file.name,
                    mimeType: file.type,
                    base64Data: await fileToBase64(file),
                    bank_account_id: defaultBank?.id ?? null,
                    account_no: defaultBank?.account_no ?? CORP_KBANK_ACCOUNT_NO,
                  });
                  if (result.error) toast.error(result.error);
                  else {
                    toast.success(`นำเข้า ${result.data.inserted} รายการ ข้ามซ้ำ ${result.data.skipped}`);
                    await reload();
                  }
                });
              }} />
            </FormField>
            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {data.statementLines.filter((line) => line.deposit_amount > 0).map((line) => (
                <div key={line.id} className="rounded-lg border border-amber-100 p-3 text-sm">
                  <p>{formatThaiDate(line.tx_date)} · {money(line.deposit_amount)} · {line.match_status}</p>
                  <p className="text-xs text-slate-500">{line.description} · {line.payer_hint}</p>
                  {line.match_status === "UNMATCHED" ? (
                    <div className="mt-2 flex gap-2">
                      <FormField label="จับคู่กับบิลค้าง">
                        <select className={fieldClass()} id={`match-${line.id}`}>
                          <option value="">เลือกบิลค้าง</option>
                          {data.invoices.filter((invoice) => invoice.payment_status !== "PAID").map((invoice) => (
                            <option key={invoice.id} value={invoice.id}>{invoice.invoice_no} · {unitsById.get(invoice.unit_id)?.house_no} · {money(invoice.expected_net_transfer)}</option>
                          ))}
                        </select>
                      </FormField>
                      <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => void run(async () => {
                        const invoiceId = (document.getElementById(`match-${line.id}`) as HTMLSelectElement).value;
                        const result = await matchPropStatementLineToInvoiceAction({ statement_line_id: line.id, invoice_id: invoiceId });
                        if (result.error) toast.error(result.error);
                        else await reload();
                      })}>จับคู่ 1 คลิก</Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {tab === "vacant-expenses" ? (
        <section className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Pill active={vacantFilter === "VACANT"} onClick={() => setVacantFilter("VACANT")}>{`เฉพาะบ้านว่าง (${data.units.filter((unit) => unit.occupancy_status === "VACANT").length})`}</Pill>
            <Pill active={vacantFilter === "CARETAKER"} onClick={() => setVacantFilter("CARETAKER")}>รวมบ้านพักดูแล/ใช้ในกิจการ</Pill>
            <Pill active={vacantFilter === "ALL"} onClick={() => setVacantFilter("ALL")}>ดูทะเบียนมิเตอร์ทุกหลังทั้งพอร์ต</Pill>
          </div>
          <FormField label="ค้นหาทะเบียนมิเตอร์">
            <input className={fieldClass()} placeholder="บ้านเลขที่ / เลข CA / เลขประปา / ชื่อในบิล" value={vacantQuery} onChange={(event) => setVacantQuery(event.target.value)} />
          </FormField>
          <ListViewControls
            groupByZone={groupByZone}
            onGroupByZone={setGroupByZone}
            groupLabel="🗂️ จัดกลุ่มตามโซนซอย"
            filteredCount={filteredVacantUnits.length}
            onExpandAll={() => {
              setExpandedVacantIds(new Set(filteredVacantUnits.map((unit) => unit.id)));
              setCollapsedGroupKeys(new Set());
            }}
            onCollapseAll={() => {
              setExpandedVacantIds(new Set());
              setVacantEditUnitId(null);
              setVacantUtilityDraft(null);
            }}
          />
          <div className="space-y-2">
          {(groupByZone ? groupItemsByKey(filteredVacantUnits, (unit) => unit.zone_label || "ไม่ระบุโซน") : [{ key: "__all__", items: filteredVacantUnits }]).map((group) => {
            const groupKey = `vacant:${group.key}`;
            const groupCollapsed = groupByZone && collapsedGroupKeys.has(groupKey);
            return (
              <div key={group.key} className="space-y-2">
                {groupByZone ? (
                  <ZoneGroupHeader
                    label={`📍 โซน: ${group.key} (${group.items.length} หลัง)`}
                    collapsed={groupCollapsed}
                    onToggle={() => toggleSetId(setCollapsedGroupKeys, groupKey)}
                  />
                ) : null}
                {group.items.map((unit) => {
            const recorded = data.holdingExpenses.some((expense) => expense.unit_id === unit.id && expense.period_ym === periodYm);
            const vacantExpanded = isAccordionExpanded(unit.id, expandedVacantIds, vacantEditUnitId === unit.id, vacantQuery, filteredVacantUnits.length);
            if (groupCollapsed && !vacantExpanded) return null;
            return (
            <article key={unit.id} className="rounded-xl border border-amber-200 bg-white p-3">
              <div className="flex cursor-pointer flex-wrap items-start justify-between gap-2" onClick={() => toggleSetId(setExpandedVacantIds, unit.id)}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-amber-950">{vacantExpanded ? "▾" : "▸"}</span>
                  <h3 className="font-semibold">{unit.occupancy_status === "VACANT" ? "บ้านว่าง" : unit.occupancy_status === "CARETAKER_FREE" ? "บ้านพักดูแล" : "บ้าน"} {unit.house_no}</h3>
                  <span className="text-xs text-slate-500">โซน {unit.zone_label || "-"}</span>
                  <span className="text-xs text-slate-500">ชื่อในบิล {unit.electric_holder_name || unit.water_holder_name || "-"}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${recorded ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"}`}>{recorded ? `✅ บันทึกจ่ายงวด ${periodYm} แล้ว` : `⏳ ยังไม่บันทึกงวด ${periodYm}`}</span>
                </div>
                <div className="flex flex-wrap gap-2" onClick={(event) => event.stopPropagation()}>
                  <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit.electric_ca_no, "คัดลอกเลข CA แล้ว")}>{`📋 คัดลอก CA ไฟ (${unit.electric_ca_no || "-"})`}</Button>
                  <Button size="sm" variant="outline" onClick={() => copyIfPresent(unit.water_account_no, "คัดลอกทะเบียนผู้ใช้น้ำแล้ว")}>{`📋 คัดลอกเลขน้ำ (${unit.water_account_no || "-"})`}</Button>
                </div>
              </div>
              {vacantExpanded ? (
              <>
              <p className="mt-2 text-sm text-slate-700">⚡ การไฟฟ้า {unit.electric_authority || "PEA"} · เลขผู้ใช้ไฟฟ้า (CA): {unit.electric_ca_no || "ยังไม่ระบุ"} (รหัสเครื่อง: {unit.electric_meter_no || "-"} · ชื่อในบิล: {unit.electric_holder_name || "-"})</p>
              <p className="text-sm text-slate-700">💧 การประปา {unit.water_authority || "PWA"} · เลขทะเบียนผู้ใช้น้ำ: {unit.water_account_no || "ยังไม่ระบุ"} (มิเตอร์: {unit.water_meter_no || "-"} · ชื่อในบิล: {unit.water_holder_name || "-"})</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => {
                  setVacantEditUnitId(vacantEditUnitId === unit.id ? null : unit.id);
                  setVacantUtilityDraft({
                    electric_authority: unit.electric_authority || "PEA",
                    electric_ca_no: unit.electric_ca_no ?? "",
                    electric_meter_no: unit.electric_meter_no ?? "",
                    electric_holder_name: unit.electric_holder_name ?? "",
                    water_authority: unit.water_authority || "PWA",
                    water_account_no: unit.water_account_no ?? "",
                    water_meter_no: unit.water_meter_no ?? "",
                    water_holder_name: unit.water_holder_name ?? "",
                  });
                }}>✏️ แก้เลขมิเตอร์ไฟ/น้ำ</Button>
              </div>
              {vacantEditUnitId === unit.id && vacantUtilityDraft ? (
                <div className="mt-3 grid gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 md:grid-cols-2">
                  <FormField label="การไฟฟ้า">
                    <select className={fieldClass()} value={vacantUtilityDraft.electric_authority} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, electric_authority: event.target.value })}>
                      <option value="PEA">กฟภ. (PEA)</option>
                      <option value="MEA">กฟน. (MEA)</option>
                      <option value="NONE">ไม่มี</option>
                    </select>
                  </FormField>
                  <FormField label="เลขผู้ใช้ไฟฟ้า / บัญชีแสดงสัญญา (CA 12 หลัก)" hint="ใช้ค้นหาจ่ายค่าไฟใน K PLUS (เติม 0 นำหน้าครบ 12 หลักอัตโนมัติ)">
                    <input className={fieldClass()} value={vacantUtilityDraft.electric_ca_no} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, electric_ca_no: event.target.value })} />
                  </FormField>
                  <FormField label="รหัสเครื่องมิเตอร์ไฟ"><input className={fieldClass()} value={vacantUtilityDraft.electric_meter_no} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, electric_meter_no: event.target.value })} /></FormField>
                  <FormField label="ชื่อผู้ถือมิเตอร์ไฟ (ตามบิล)"><input className={fieldClass()} value={vacantUtilityDraft.electric_holder_name} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, electric_holder_name: event.target.value })} /></FormField>
                  <FormField label="การประปา">
                    <select className={fieldClass()} value={vacantUtilityDraft.water_authority} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, water_authority: event.target.value })}>
                      <option value="PWA">กปภ. (PWA)</option>
                      <option value="MWA">กปน. (MWA)</option>
                      <option value="MUNICIPAL">ประปาเทศบาล-นิติฯ</option>
                      <option value="WELL">น้ำบาดาล</option>
                      <option value="NONE">ไม่มี</option>
                    </select>
                  </FormField>
                  <FormField label="เลขทะเบียนผู้ใช้น้ำประปา (11 หลัก)" hint="ใช้ค้นหาจ่ายค่าน้ำประปาใน K PLUS / แอป กปภ.">
                    <input className={fieldClass()} value={vacantUtilityDraft.water_account_no} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, water_account_no: event.target.value })} />
                  </FormField>
                  <FormField label="เลขตัวเรือนมิเตอร์น้ำ"><input className={fieldClass()} value={vacantUtilityDraft.water_meter_no} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, water_meter_no: event.target.value })} /></FormField>
                  <FormField label="ชื่อผู้ถือมิเตอร์น้ำ (ตามบิล)"><input className={fieldClass()} value={vacantUtilityDraft.water_holder_name} onChange={(event) => setVacantUtilityDraft({ ...vacantUtilityDraft, water_holder_name: event.target.value })} /></FormField>
                  <div className="flex gap-2 md:col-span-2">
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                      const result = await upsertRentalUnitAction({
                        id: unit.id,
                        house_no: unit.house_no,
                        electric_authority: vacantUtilityDraft.electric_authority,
                        electric_ca_no: vacantUtilityDraft.electric_ca_no,
                        electric_meter_no: vacantUtilityDraft.electric_meter_no,
                        electric_holder_name: vacantUtilityDraft.electric_holder_name,
                        water_authority: vacantUtilityDraft.water_authority,
                        water_account_no: vacantUtilityDraft.water_account_no,
                        water_meter_no: vacantUtilityDraft.water_meter_no,
                        water_holder_name: vacantUtilityDraft.water_holder_name,
                      });
                      if (result.error) toast.error(result.error);
                      else {
                        setVacantEditUnitId(null);
                        setVacantUtilityDraft(null);
                        await reload();
                      }
                    })}>บันทึกเลขมิเตอร์</Button>
                    <Button size="sm" variant="outline" onClick={() => { setVacantEditUnitId(null); setVacantUtilityDraft(null); }}>ปิด</Button>
                  </div>
                </div>
              ) : null}
              <div className="mt-3 grid gap-2 md:grid-cols-4">
                <FormField label="ค่าน้ำขั้นต่ำ">
                  <input className={fieldClass()} id={`vac-w-${unit.id}`} />
                </FormField>
                <FormField label="ค่าไฟขั้นต่ำ">
                  <input className={fieldClass()} id={`vac-e-${unit.id}`} />
                </FormField>
                <FormField label="หมายเหตุ">
                  <input className={fieldClass()} id={`vac-n-${unit.id}`} />
                </FormField>
                <Button className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                  const result = await upsertUnitHoldingExpenseAction({
                    unit_id: unit.id,
                    water_amount: Number((document.getElementById(`vac-w-${unit.id}`) as HTMLInputElement).value),
                    electric_amount: Number((document.getElementById(`vac-e-${unit.id}`) as HTMLInputElement).value),
                    notes: (document.getElementById(`vac-n-${unit.id}`) as HTMLInputElement).value,
                    paid_from_bank_account_id: defaultBank?.id ?? null,
                    period_ym: periodYm,
                  });
                  if (result.error) toast.error(result.error);
                  else await reload();
                })}>บันทึกค่ารักษามิเตอร์</Button>
              </div>
              </>
              ) : null}
            </article>
            );
                })}
              </div>
            );
          })}
          </div>
          <CollapsiblePanel title="📜 ประวัติค่าใช้จ่ายบ้านว่าง" open={showVacantExpenseHistory} onToggle={() => setShowVacantExpenseHistory((open) => !open)}>
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            {data.holdingExpenses.map((expense) => (
              <div key={expense.id} className="flex items-center justify-between border-t border-amber-50 py-2 text-sm">
                <span>{unitsById.get(expense.unit_id)?.house_no} · {expense.period_ym} · {money(expense.total_amount)}</span>
                <Button size="sm" variant="outline" onClick={() => void run(async () => {
                  const result = await deleteUnitHoldingExpenseAction(expense.id);
                  if (result.error) toast.error(result.error);
                  else await reload();
                })}>ลบ</Button>
              </div>
            ))}
          </div>
          </CollapsiblePanel>
        </section>
      ) : null}

      {tab === "land-tax" ? (
        <section className="space-y-5">
          <CollapsiblePanel title="➕ เพิ่มทะเบียนแปลงโฉนดใหม่" open={showNewEstatePanel} onToggle={() => setShowNewEstatePanel((open) => !open)}>
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <div className="grid gap-2 md:grid-cols-4">
              <FormField label="รหัสแปลง"><input className={fieldClass()} id="estate-code" /></FormField>
              <FormField label="ชื่อแปลง"><input className={fieldClass()} id="estate-name" /></FormField>
              <FormField label="เลขโฉนด"><input className={fieldClass()} id="estate-deed" /></FormField>
              <FormField label="ราคาประเมิน"><input className={fieldClass()} id="estate-appraised" /></FormField>
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const result = await upsertLandEstateAction({
                estate_code: (document.getElementById("estate-code") as HTMLInputElement).value,
                estate_name_th: (document.getElementById("estate-name") as HTMLInputElement).value,
                usage_category: "COMMERCIAL_OR_RENTAL",
                expense_target_workspace: "prop",
                title_deed_no: (document.getElementById("estate-deed") as HTMLInputElement).value,
                appraised_value_baht: Number((document.getElementById("estate-appraised") as HTMLInputElement).value),
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>บันทึกแปลงโฉนด</Button>
          </div>
          </CollapsiblePanel>
          <FormField label="ค้นหาโฉนด">
            <input className={fieldClass()} placeholder="เลขโฉนด / หน้าสำรวจ / ตำบล / จังหวัด" value={estateQuery} onChange={(event) => setEstateQuery(event.target.value)} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Pill active={estateFilter === "ALL"} onClick={() => setEstateFilter("ALL")}>{`ทั้งหมด (${data.estates.length})`}</Pill>
            <Pill active={estateFilter === "prop"} onClick={() => setEstateFilter("prop")}>ที่ดินบ้านเช่า/อาคาร (prop)</Pill>
            <Pill active={estateFilter === "agri"} onClick={() => setEstateFilter("agri")}>โฉนดเกษตร/สวนยาง พะตง & สกลนคร (agri)</Pill>
          </div>
          <ListViewControls
            groupByZone={groupByZone}
            onGroupByZone={setGroupByZone}
            groupLabel="🗂️ จัดกลุ่มตามจังหวัด/อำเภอ"
            filteredCount={filteredEstates.length}
            onExpandAll={() => {
              setExpandedEstateIds(new Set(filteredEstates.map((estate) => estate.id)));
              setCollapsedGroupKeys(new Set());
            }}
            onCollapseAll={() => {
              setExpandedEstateIds(new Set());
              setEditingEstateId(null);
              setEstateDraft(null);
            }}
          />
          <div className="space-y-2">
          {(groupByZone ? groupItemsByKey(filteredEstates, (estate) => `${estate.province || "ไม่ระบุจังหวัด"} · ${estate.district || "ไม่ระบุอำเภอ"}`) : [{ key: "__all__", items: filteredEstates }]).map((group) => {
            const groupKey = `estates:${group.key}`;
            const groupCollapsed = groupByZone && collapsedGroupKeys.has(groupKey);
            return (
              <div key={group.key} className="space-y-2">
                {groupByZone ? (
                  <ZoneGroupHeader
                    label={`📍 ${group.key} (${group.items.length} แปลง · เนื้อที่รวม ${formatGroupedEstateArea(group.items)})`}
                    collapsed={groupCollapsed}
                    onToggle={() => toggleSetId(setCollapsedGroupKeys, groupKey)}
                  />
                ) : null}
                {group.items.map((estate) => {
            const linked = data.units.filter((unit) => unit.estate_id === estate.id);
            const sqWah = totalSqWahFromRaiNganWah(estate.area_rai, estate.area_ngan, estate.area_sq_wah);
            const estateExpanded = isAccordionExpanded(estate.id, expandedEstateIds, editingEstateId === estate.id, estateQuery, filteredEstates.length);
            if (groupCollapsed && !estateExpanded) return null;
            return (
              <article key={estate.id} className="space-y-3 rounded-xl border border-amber-200 bg-white p-3">
                <div className="flex cursor-pointer flex-wrap items-start justify-between gap-2" onClick={() => toggleSetId(setExpandedEstateIds, estate.id)}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-amber-950">{estateExpanded ? "▾" : "▸"}</span>
                    <h3 className="font-semibold">{estate.estate_name_th}</h3>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950">โฉนด {estate.title_deed_no || "-"}</span>
                    <span className="text-xs text-slate-500">{estate.subdistrict || "-"} {estate.district || "-"} {estate.province || "-"}</span>
                    <span className="text-xs text-slate-600">{estate.area_rai}-{estate.area_ngan}-{estate.area_sq_wah} ไร่</span>
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-950">{estate.expense_target_workspace}</span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">ผูก {linked.length} หลัง</span>
                    {estate.deed_front_signed_url || estate.deed_back_signed_url ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">มีรูปโฉนด</span> : null}
                  </div>
                  <div onClick={(event) => event.stopPropagation()}>
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                      setExpandedEstateIds((prev) => new Set(prev).add(estate.id));
                      setEditingEstateId(estate.id);
                      setEstateDraft(estateToDraft(estate));
                    }}>✏️ แก้ไข</Button>
                  </div>
                </div>
                {estateExpanded ? (
                <>
                <p className="text-sm text-slate-600">{LAND_ESTATE_USAGE_LABEL[estate.usage_category as LandEstateUsageCategory] ?? estate.usage_category} · ปลายทางค่าใช้จ่าย {estate.expense_target_workspace} · เนื้อที่ {estate.area_rai}-{estate.area_ngan}-{estate.area_sq_wah} ({sqWah} ตร.ว.) · ประเมิน {money(estate.appraised_value_baht)}</p>
                <p className="text-xs text-slate-500">หน้าสำรวจ {estate.survey_page_no || "-"} · เลขที่ดิน {estate.land_no || "-"} · ระวาง {estate.cadastral_sheet || "-"} · ผู้ถือกรรมสิทธิ์ {estate.owner_holder_name || "-"}</p>
                {estate.deed_front_signed_url || estate.deed_back_signed_url ? (
                  <div className="grid gap-2 md:grid-cols-2">
                    {estate.deed_front_signed_url ? <img src={estate.deed_front_signed_url} alt="โฉนดด้านหน้า" className="h-36 w-full rounded-lg object-cover" /> : null}
                    {estate.deed_back_signed_url ? <img src={estate.deed_back_signed_url} alt="สารบัญจดทะเบียนด้านหลัง" className="h-36 w-full rounded-lg object-cover" /> : null}
                  </div>
                ) : <p className="text-xs text-slate-500">ยังไม่มีรูปโฉนดแนบไว้</p>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                    setEditingEstateId(estate.id);
                    setEstateDraft(estateToDraft(estate));
                  }}>✏️ แก้ไขแปลงโฉนด</Button>
                  <UploadActionButton label="📤 อัปโหลดโฉนดด้านหน้า" accept="image/*,application/pdf" disabled={busy} onFile={(file) => void run(() => uploadVault("DEED_FRONT", estate.id, file, `โฉนดด้านหน้า ${estate.title_deed_no || estate.estate_code}`))} />
                  <UploadActionButton label="📤 อัปโหลดสารบัญด้านหลัง" accept="image/*,application/pdf" disabled={busy} onFile={(file) => void run(() => uploadVault("DEED_BACK", estate.id, file, `สารบัญโฉนด ${estate.title_deed_no || estate.estate_code}`))} />
                  <UploadActionButton
                    label="🤖 สแกนอ่านโฉนด OCR"
                    accept="image/*"
                    disabled={busy}
                    onFile={(file) => {
                      void run(async () => {
                        const prepared = await prepareUploadFile(file);
                        const result = await scanPropertyDeedOrHouseBookOcrAction({
                          kind: "LAND_DEED",
                          mimeType: prepared.type,
                          base64Data: await fileToBase64(prepared),
                        });
                        if (result.error || !result.data || !("titleDeedNo" in result.data)) {
                          toast.error(result.error || "OCR โฉนดไม่สำเร็จ");
                          return;
                        }
                        const ocr = result.data;
                        await upsertLandEstateAction({
                          id: estate.id,
                          estate_code: estate.estate_code,
                          estate_name_th: estate.estate_name_th,
                          usage_category: estate.usage_category,
                          expense_target_workspace: estate.expense_target_workspace,
                          title_deed_no: ocr.titleDeedNo,
                          land_no: ocr.landNo,
                          survey_page_no: ocr.surveyPageNo,
                          cadastral_sheet: ocr.cadastralSheet,
                          area_rai: ocr.areaRai,
                          area_ngan: ocr.areaNgan,
                          area_sq_wah: ocr.areaSqWah,
                          province: ocr.province,
                          district: ocr.district,
                          subdistrict: ocr.subdistrict,
                          owner_holder_name: ocr.ownerHolderName,
                          appraised_value_baht: estate.appraised_value_baht,
                        });
                        await uploadVault("DEED_FRONT", estate.id, prepared, `โฉนด ${ocr.titleDeedNo || estate.estate_code}`);
                      });
                    }}
                  />
                  {estate.deed_front_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(estate.deed_front_document)}>🖨️ พิมพ์สำเนาโฉนดขีดคร่อม</Button> : null}
                  {estate.deed_back_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(estate.deed_back_document)}>พิมพ์สารบัญด้านหลัง</Button> : null}
                </div>
                {editingEstateId === estate.id && estateDraft ? (
                  <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <div className="grid gap-2 md:grid-cols-3">
                      <FormField label="รหัสแปลง"><input className={fieldClass()} value={estateDraft.estate_code} onChange={(event) => setEstateDraft({ ...estateDraft, estate_code: event.target.value })} /></FormField>
                      <FormField label="ชื่อแปลง"><input className={fieldClass()} value={estateDraft.estate_name_th} onChange={(event) => setEstateDraft({ ...estateDraft, estate_name_th: event.target.value })} /></FormField>
                      <FormField label="ประเภทการใช้ประโยชน์">
                        <select className={fieldClass()} value={estateDraft.usage_category} onChange={(event) => setEstateDraft({ ...estateDraft, usage_category: event.target.value })}>
                          {Object.entries(LAND_ESTATE_USAGE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </FormField>
                      <FormField label="ปลายทางค่าใช้จ่าย">
                        <select className={fieldClass()} value={estateDraft.expense_target_workspace} onChange={(event) => setEstateDraft({ ...estateDraft, expense_target_workspace: event.target.value })}>
                          <option value="prop">prop</option>
                          <option value="agri">agri</option>
                        </select>
                      </FormField>
                      <FormField label="เลขโฉนด"><input className={fieldClass()} value={estateDraft.title_deed_no} onChange={(event) => setEstateDraft({ ...estateDraft, title_deed_no: event.target.value })} /></FormField>
                      <FormField label="เลขที่ดิน"><input className={fieldClass()} value={estateDraft.land_no} onChange={(event) => setEstateDraft({ ...estateDraft, land_no: event.target.value })} /></FormField>
                      <FormField label="หน้าสำรวจ"><input className={fieldClass()} value={estateDraft.survey_page_no} onChange={(event) => setEstateDraft({ ...estateDraft, survey_page_no: event.target.value })} /></FormField>
                      <FormField label="ระวาง"><input className={fieldClass()} value={estateDraft.cadastral_sheet} onChange={(event) => setEstateDraft({ ...estateDraft, cadastral_sheet: event.target.value })} /></FormField>
                      <FormField label="ไร่"><input className={fieldClass()} value={estateDraft.area_rai} onChange={(event) => setEstateDraft({ ...estateDraft, area_rai: event.target.value })} /></FormField>
                      <FormField label="งาน"><input className={fieldClass()} value={estateDraft.area_ngan} onChange={(event) => setEstateDraft({ ...estateDraft, area_ngan: event.target.value })} /></FormField>
                      <FormField label="ตารางวา"><input className={fieldClass()} value={estateDraft.area_sq_wah} onChange={(event) => setEstateDraft({ ...estateDraft, area_sq_wah: event.target.value })} /></FormField>
                      <FormField label="จังหวัด"><input className={fieldClass()} value={estateDraft.province} onChange={(event) => setEstateDraft({ ...estateDraft, province: event.target.value })} /></FormField>
                      <FormField label="อำเภอ"><input className={fieldClass()} value={estateDraft.district} onChange={(event) => setEstateDraft({ ...estateDraft, district: event.target.value })} /></FormField>
                      <FormField label="ตำบล"><input className={fieldClass()} value={estateDraft.subdistrict} onChange={(event) => setEstateDraft({ ...estateDraft, subdistrict: event.target.value })} /></FormField>
                      <FormField label="หน่วยงานภาษีท้องถิ่น"><input className={fieldClass()} value={estateDraft.local_tax_authority} onChange={(event) => setEstateDraft({ ...estateDraft, local_tax_authority: event.target.value })} /></FormField>
                      <FormField label="ชื่อผู้ถือกรรมสิทธิ์"><input className={fieldClass()} value={estateDraft.owner_holder_name} onChange={(event) => setEstateDraft({ ...estateDraft, owner_holder_name: event.target.value })} /></FormField>
                      <FormField label="สิทธิผู้ให้เช่า"><input className={fieldClass()} value={estateDraft.lessor_legal_right_note} onChange={(event) => setEstateDraft({ ...estateDraft, lessor_legal_right_note: event.target.value })} /></FormField>
                      <FormField label="ราคาประเมิน"><input className={fieldClass()} value={estateDraft.appraised_value_baht} onChange={(event) => setEstateDraft({ ...estateDraft, appraised_value_baht: event.target.value })} /></FormField>
                      <FormField label="ปีที่ว่างติดต่อกัน"><input className={fieldClass()} value={estateDraft.vacant_consecutive_years} onChange={(event) => setEstateDraft({ ...estateDraft, vacant_consecutive_years: event.target.value })} /></FormField>
                      <FormField label="เจ้าของบุคคลธรรมดา">
                        <span className="flex h-10 items-center gap-2 text-sm">
                          <input type="checkbox" checked={estateDraft.is_individual_owner} onChange={(event) => setEstateDraft({ ...estateDraft, is_individual_owner: event.target.checked })} />
                          บุคคลธรรมดาเป็นเจ้าของ
                        </span>
                      </FormField>
                      <FormField label="หมายเหตุแปลง"><input className={fieldClass()} value={estateDraft.notes} onChange={(event) => setEstateDraft({ ...estateDraft, notes: event.target.value })} /></FormField>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                        const result = await upsertLandEstateAction({
                          id: estate.id,
                          estate_code: estateDraft.estate_code,
                          estate_name_th: estateDraft.estate_name_th,
                          usage_category: estateDraft.usage_category,
                          expense_target_workspace: estateDraft.expense_target_workspace,
                          title_deed_no: estateDraft.title_deed_no,
                          land_no: estateDraft.land_no,
                          survey_page_no: estateDraft.survey_page_no,
                          cadastral_sheet: estateDraft.cadastral_sheet,
                          area_rai: Number(estateDraft.area_rai),
                          area_ngan: Number(estateDraft.area_ngan),
                          area_sq_wah: Number(estateDraft.area_sq_wah),
                          province: estateDraft.province,
                          district: estateDraft.district,
                          subdistrict: estateDraft.subdistrict,
                          local_tax_authority: estateDraft.local_tax_authority,
                          owner_holder_name: estateDraft.owner_holder_name,
                          lessor_legal_right_note: estateDraft.lessor_legal_right_note,
                          appraised_value_baht: Number(estateDraft.appraised_value_baht),
                          is_individual_owner: estateDraft.is_individual_owner,
                          vacant_consecutive_years: Number(estateDraft.vacant_consecutive_years),
                          notes: estateDraft.notes,
                        });
                        if (result.error) toast.error(result.error);
                        else {
                          setEditingEstateId(null);
                          setEstateDraft(null);
                          await reload();
                        }
                      })}>บันทึกแปลงโฉนด</Button>
                      <Button size="sm" variant="outline" onClick={() => { setEditingEstateId(null); setEstateDraft(null); }}>ปิด</Button>
                    </div>
                  </div>
                ) : null}
                <div>
                  <p className="text-sm font-medium">บ้านบนโฉนดนี้</p>
                  {linked.length === 0 ? <p className="text-xs text-slate-500">ยังไม่ผูกบ้าน — เลือกแปลงในแท็บบ้านเช่าเมื่อบันทึกยูนิต</p> : linked.map((unit) => (
                    <p key={unit.id} className="text-sm text-slate-600">บ้าน {unit.house_no} · ทร.14 {unit.house_reg_code_11 || "-"} · {LEASE_USAGE_LABEL[(data.leases.find((lease) => lease.unit_id === unit.id && lease.contract_status === "ACTIVE")?.lease_usage_purpose as keyof typeof LEASE_USAGE_LABEL) ?? "RESIDENTIAL"]}</p>
                  ))}
                </div>
                </>
                ) : null}
              </article>
            );
                })}
              </div>
            );
          })}
          </div>

          <CollapsiblePanel title="➕ บันทึกใบประเมินภาษีที่ดินรายปี (ภ.ด.ส.)" open={showNewTaxAssessmentPanel} onToggle={() => setShowNewTaxAssessmentPanel((open) => !open)}>
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <div className="grid gap-2 md:grid-cols-4">
              <FormField label="แปลงโฉนด">
                <select className={fieldClass()} id="tax-estate">
                  <option value="">เลือกแปลง</option>
                  {data.estates.map((estate) => <option key={estate.id} value={estate.id}>{estate.estate_name_th}</option>)}
                </select>
              </FormField>
              <FormField label="ปีภาษี พ.ศ.">
                <input className={fieldClass()} id="tax-year" defaultValue="2570" />
              </FormField>
              <FormField label="ยอดที่เทศบาลเรียกเก็บ">
                <input className={fieldClass()} id="tax-billed" />
              </FormField>
              <FormField label="วันที่ได้รับใบแจ้ง">
                <input className={fieldClass()} id="tax-notice" type="date" />
              </FormField>
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const result = await upsertLandTaxAssessmentAction({
                estate_id: (document.getElementById("tax-estate") as HTMLSelectElement).value,
                tax_year_be: Number((document.getElementById("tax-year") as HTMLInputElement).value),
                authority_billed_tax: Number((document.getElementById("tax-billed") as HTMLInputElement).value),
                notice_received_date: (document.getElementById("tax-notice") as HTMLInputElement).value,
                actual_usage_category: "RESIDENTIAL",
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>บันทึกใบประเมินและคำนวณภาษีระบบ</Button>
          </div>
          </CollapsiblePanel>
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="font-semibold">ตารางตรวจชนใบประเมินภาษีที่ดินรายปี (ภ.ด.ส.3 / ภ.ด.ส.6)</h3>
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-amber-50 text-left">
                  <tr>
                    <th className="px-3 py-2">ปี</th>
                    <th className="px-3 py-2">แปลง</th>
                    <th className="px-3 py-2">ระบบ</th>
                    <th className="px-3 py-2">เทศบาล</th>
                    <th className="px-3 py-2">อุทธรณ์</th>
                    <th className="px-3 py-2">สถานะ</th>
                    <th className="px-3 py-2">เอกสาร</th>
                  </tr>
                </thead>
                <tbody>
                  {data.assessments.map((row) => {
                    const estate = data.estates.find((item) => item.id === row.estate_id);
                    return (
                      <tr key={row.id} className={`border-t ${row.misclassification_alert ? "bg-rose-50" : ""}`}>
                        <td className="px-3 py-2">{row.tax_year_be}</td>
                        <td className="px-3 py-2">{estate?.estate_name_th}</td>
                        <td className="px-3 py-2">{money(row.system_estimated_tax)}</td>
                        <td className="px-3 py-2">{money(row.authority_billed_tax)}</td>
                        <td className="px-3 py-2">{row.appeal_deadline_date ? `${formatThaiDate(row.appeal_deadline_date)} (${row.appeal_days_remaining ?? "-"} วัน)` : "-"}</td>
                        <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs ${LAND_TAX_AUDIT_BADGE[row.audit_status as LandTaxAuditStatus] ?? ""}`}>{LAND_TAX_AUDIT_LABEL[row.audit_status as LandTaxAuditStatus] ?? row.audit_status}</span>{row.misclassification_alert ? <div className="text-xs text-rose-700">แจ้งเตือนจัดประเภทผิด อาจถูกประเมินสูงกว่าที่ควรราว 15 เท่า</div> : null}</td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            <UploadActionButton label="แนบ ภ.ด.ส." accept="image/*,application/pdf" disabled={busy} onFile={(file) => void run(() => uploadVault("PDS_NOTICE", row.id, file, `ภ.ด.ส. ${row.tax_year_be}`))} />
                            <UploadActionButton label="แนบใบเสร็จภาษี" accept="image/*,application/pdf" disabled={busy} onFile={(file) => void run(() => uploadVault("LAND_TAX_RECEIPT", row.id, file, `ใบเสร็จภาษีที่ดิน ${row.tax_year_be}`))} />
                            {row.pds_notice_document ? <button type="button" className="text-xs underline" onClick={() => setVaultDoc(row.pds_notice_document)}>พิมพ์สำเนา ภ.ด.ส.</button> : null}
                            <button type="button" className="text-xs text-rose-700 underline" onClick={() => void run(async () => {
                              const result = await deleteLandTaxAssessmentAction(row.id);
                              if (result.error) toast.error(result.error);
                              else await reload();
                            })}>ลบ</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      <CorporateCertifiedCopyModal document={vaultDoc} branches={[]} onClose={() => setVaultDoc(null)} />
      <KycDocumentViewerModal preview={kycPreview} onClose={() => setKycPreview(null)} />
      <LeaseContractBuilderModal
        open={Boolean(builderLease)}
        lease={builderLease}
        tenant={builderTenant}
        unit={builderUnit}
        estate={builderEstate}
        entityNameTh={data.entity?.entity_name_th || "บริษัท ลิ่มวรวิวัฒน์ จำกัด"}
        entityTaxId={data.entity?.tax_id || "0905569008812"}
        entityAddress={data.entity?.head_office_address || ""}
        onClose={() => setBuilderLeaseId(null)}
        onSaved={() => reload()}
      />
      <RentDocumentPrintModal
        open={Boolean(printKind)}
        context={printKind ? {
          kind: printKind,
          unit: printUnit,
          tenant: printTenant,
          lease: printLease,
          invoice: printInvoice,
          payment: printPayment,
        } : null}
        onClose={() => { setPrintKind(null); setPrintInvoiceId(null); setPrintLeaseId(null); setPrintPaymentId(null); }}
      />
    </div>
  );
}
