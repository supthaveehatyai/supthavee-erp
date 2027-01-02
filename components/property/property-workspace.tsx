"use client";

import { useEffect, useMemo, useState, type DragEvent as ReactDragEvent } from "react";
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
  scanPropertyDeedOrHouseBookOcrAction,
  scanPropertyTransferSlipOcrAction,
  settleLeaseMoveOutDepositAction,
  updateRentInvoiceAdjustmentAction,
  uploadPropertyVaultDocumentAction,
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
import { RentDocumentPrintModal } from "@/components/property/rent-document-print-modal";
import { Button } from "@/components/ui/button";
import type { CorporateDocumentRow } from "@/types/holding";
import {
  BUILDING_STRUCTURE_LABEL,
  CORP_KBANK_ACCOUNT_NAME,
  CORP_KBANK_ACCOUNT_NO,
  DEPOSIT_HOLDER_BADGE,
  DEPOSIT_HOLDER_LABEL,
  DEPOSIT_VERIFICATION_BADGE,
  DEPOSIT_VERIFICATION_LABEL,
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
  WHT_BORNE_LABEL,
  type BuildingStructureType,
  type DepositHolderType,
  type DepositVerificationStatus,
  type LandEstateUsageCategory,
  type LandTaxAuditStatus,
  type LeaseOrigin,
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

function leaseToDraft(lease: PropLeaseContractRow, tenant: PropTenantRow | undefined): LeaseDraft {
  return {
    display_name: tenant?.display_name ?? "",
    legal_full_name: tenant?.legal_full_name ?? "",
    nickname: tenant?.nickname ?? "",
    tenant_type: tenant?.tenant_type ?? "INDIVIDUAL",
    tax_id_or_citizen_id: tenant?.tax_id_or_citizen_id ?? "",
    phone: tenant?.phone ?? "",
    line_display_name: tenant?.line_display_name ?? "",
    kyc_recovery_status: tenant?.kyc_recovery_status ?? "PARTIAL_INFO",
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

  const printInvoice = printInvoiceId ? invoicesById.get(printInvoiceId) ?? null : null;
  const printLease = printLeaseId ? leasesById.get(printLeaseId) ?? (printInvoice ? leasesById.get(printInvoice.lease_id) ?? null : null) : (printInvoice ? leasesById.get(printInvoice.lease_id) ?? null : null);
  const printUnit = printLease ? unitsById.get(printLease.unit_id) ?? null : printInvoice ? unitsById.get(printInvoice.unit_id) ?? null : null;
  const printTenant = printLease ? tenantsById.get(printLease.tenant_id) ?? null : printInvoice ? tenantsById.get(printInvoice.tenant_id) ?? null : null;
  const printPayment = printPaymentId ? data.payments.find((row) => row.id === printPaymentId) ?? null : null;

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
    const hay = `${lease.contract_no} ${unit?.house_no ?? ""} ${tenant?.display_name ?? ""} ${tenant?.phone ?? ""} ${tenant?.line_display_name ?? ""} ${tenant?.tax_id_or_citizen_id ?? ""}`.toLowerCase();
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

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-amber-900">PR · บจก. ลิ่มวรวิวัฒน์ จำกัด</p>
          <h1 className="text-2xl font-bold text-slate-900">บ้านเช่า ที่ดิน และภาษีที่ดิน</h1>
          <p className="text-sm text-slate-500">โฉนด ทร.14 มิเตอร์ เงินประกันหลังน้ำท่วม 68 และชน Statement กสิกรไทย {CORP_KBANK_ACCOUNT_NO}</p>
        </div>
        <label className="text-sm text-slate-600">
          งวดค่าเช่า
          <input className={`${fieldClass()} mt-1 w-40`} type="month" value={periodYm} onChange={(event) => {
            const next = event.target.value || currentPeriodYm();
            setPeriodYm(next);
            void reload(next);
          }} />
        </label>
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
          <input className={fieldClass()} placeholder="ค้นหาเลขบิล / บ้านเลขที่ / ชื่อผู้เช่า" value={rentQuery} onChange={(event) => setRentQuery(event.target.value)} />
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
                <input className={fieldClass()} value={adjustDraft.extra_charge_amount} onChange={(event) => setAdjustDraft({ ...adjustDraft, extra_charge_amount: event.target.value })} placeholder="ค่าใช้จ่ายเพิ่ม" />
                <input className={fieldClass()} value={adjustDraft.extra_charge_note} onChange={(event) => setAdjustDraft({ ...adjustDraft, extra_charge_note: event.target.value })} placeholder="หมายเหตุค่าใช้จ่ายเพิ่ม" />
                <input className={fieldClass()} value={adjustDraft.discount_amount} onChange={(event) => setAdjustDraft({ ...adjustDraft, discount_amount: event.target.value })} placeholder="ส่วนลด" />
                <input className={fieldClass()} value={adjustDraft.notes} onChange={(event) => setAdjustDraft({ ...adjustDraft, notes: event.target.value })} placeholder="หมายเหตุบิล" />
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
            <input className={fieldClass()} placeholder="ค้นหาบ้านเลขที่ / เลขรหัสประจำบ้าน 11 หลัก / เลขมิเตอร์ / ชื่อผู้ถือมิเตอร์" value={query} onChange={(event) => setQuery(event.target.value)} />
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
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="mb-2 text-sm font-semibold text-amber-950">📥 วางข้อมูลด่วนหลายหลัง (กู้ข้อมูลหลังน้ำท่วม 68)</p>
            <p className="mb-2 text-xs text-slate-600">บ้านเลขที่ | ชื่อผู้เช่าหรือชื่อไลน์ | ค่าเช่ารายเดือน | เลขมิเตอร์น้ำ | ทะเบียนผู้ใช้น้ำ | เลขมิเตอร์ไฟ | เลขผู้ใช้ไฟ CA | เลขรหัสประจำบ้าน 11 หลัก | โซน</p>
            <textarea className="min-h-28 w-full rounded-lg border border-amber-200 p-3 text-sm" value={bulkText} onChange={(event) => setBulkText(event.target.value)} />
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
          <div className="grid gap-3 lg:grid-cols-2">
            {filteredUnits.map((unit) => {
              const age = computeBuildingAgeYearsFromBe(unit.built_year_be);
              const estate = data.estates.find((row) => row.id === unit.estate_id);
              return (
                <article key={unit.id} className="space-y-3 rounded-xl border border-amber-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-slate-900">บ้านเลขที่ {unit.house_no}</h3>
                      <p className="text-xs text-slate-500">{unit.unit_code} · {unit.house_reg_code_11 || "ยังไม่มีเลขรหัสประจำบ้าน"} · {OCCUPANCY_LABEL[unit.occupancy_status as OccupancyStatus] ?? unit.occupancy_status}</p>
                      <p className="text-xs text-slate-500">{estate?.estate_name_th || "ยังไม่ผูกโฉนด"} · โซน {unit.zone_label || "-"}</p>
                    </div>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950">{BUILDING_STRUCTURE_LABEL[unit.building_structure_type as BuildingStructureType] ?? unit.building_structure_type}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {unit.house_book_front_signed_url ? <img src={unit.house_book_front_signed_url} alt="ทร.14 หน้าแรก" className="h-28 w-full rounded-lg object-cover" /> : <div className="flex h-28 items-center justify-center rounded-lg bg-amber-50 text-xs text-slate-500">ยังไม่มีรูป ทร.14 หน้าแรก</div>}
                    {unit.house_book_head_signed_url ? <img src={unit.house_book_head_signed_url} alt="ทร.14 หน้าเจ้าบ้าน" className="h-28 w-full rounded-lg object-cover" /> : <div className="flex h-28 items-center justify-center rounded-lg bg-amber-50 text-xs text-slate-500">ยังไม่มีรูปหน้าเจ้าบ้าน</div>}
                  </div>
                  <p className="text-xs text-slate-600">อายุอาคาร {age ?? "-"} ปี · พื้นที่ใช้สอย {unit.usable_area_sqm ?? "-"} ตร.ม. · ค่าเช่า {money(unit.standard_monthly_rent)}</p>
                  <p className="text-xs text-slate-600">น้ำ {unit.water_meter_no || "-"} / ทะเบียน {unit.water_account_no || "-"} · ผู้ถือมิเตอร์น้ำ {unit.water_holder_name || "-"}</p>
                  <p className="text-xs text-slate-600">ไฟ {unit.electric_meter_no || "-"} / CA {unit.electric_ca_no || "-"} · ผู้ถือมิเตอร์ไฟ {unit.electric_holder_name || "-"}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                      setEditingUnitId(unit.id);
                      setUnitDraft(unitToDraft(unit));
                    }}>✏️ แก้ไขข้อมูลครบทุกช่อง</Button>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      อัปโหลด ทร.14 หน้าแรก
                      <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void run(() => uploadVault("HOUSE_BOOK_FRONT", unit.id, file, `ทร.14 หน้าแรก บ้าน ${unit.house_no}`));
                      }} />
                    </label>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      อัปโหลดหน้าเจ้าบ้าน
                      <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void run(() => uploadVault("HOUSE_BOOK_HEAD", unit.id, file, `ทร.14 หน้าเจ้าบ้าน บ้าน ${unit.house_no}`));
                      }} />
                    </label>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      🤖 สแกนอ่านเล่มทะเบียนบ้าน OCR
                      <input type="file" accept="image/*" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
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
                      }} />
                    </label>
                    {unit.house_book_front_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(unit.house_book_front_document)}>🖨️ พิมพ์สำเนาขีดคร่อม</Button> : null}
                    {unit.house_book_head_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(unit.house_book_head_document)}>พิมพ์หน้าเจ้าบ้าน</Button> : null}
                  </div>
                  {editingUnitId === unit.id && unitDraft ? (
                    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <div className="grid gap-2 md:grid-cols-2">
                        <input className={fieldClass()} value={unitDraft.unit_code} onChange={(event) => setUnitDraft({ ...unitDraft, unit_code: event.target.value })} placeholder="รหัสยูนิต" />
                        <input className={fieldClass()} value={unitDraft.house_no} onChange={(event) => setUnitDraft({ ...unitDraft, house_no: event.target.value })} placeholder="บ้านเลขที่" />
                        <input className={fieldClass()} value={unitDraft.unit_name_th} onChange={(event) => setUnitDraft({ ...unitDraft, unit_name_th: event.target.value })} placeholder="ชื่อบ้าน" />
                        <select className={fieldClass()} value={unitDraft.unit_type} onChange={(event) => setUnitDraft({ ...unitDraft, unit_type: event.target.value })}>
                          <option value="HOUSE">บ้าน</option>
                          <option value="TOWNHOUSE">ทาวน์เฮาส์</option>
                          <option value="COMMERCIAL">อาคารพาณิชย์</option>
                          <option value="LAND">ที่ดิน</option>
                        </select>
                        <select className={fieldClass()} value={unitDraft.estate_id} onChange={(event) => setUnitDraft({ ...unitDraft, estate_id: event.target.value })}>
                          <option value="">ไม่ผูกโฉนด</option>
                          {data.estates.map((row) => <option key={row.id} value={row.id}>{row.estate_name_th} · {row.title_deed_no || row.estate_code}</option>)}
                        </select>
                        <input className={fieldClass()} value={unitDraft.zone_label} onChange={(event) => setUnitDraft({ ...unitDraft, zone_label: event.target.value })} placeholder="โซน" />
                        <input className={fieldClass()} value={unitDraft.address} onChange={(event) => setUnitDraft({ ...unitDraft, address: event.target.value })} placeholder="ที่อยู่" />
                        <select className={fieldClass()} value={unitDraft.occupancy_status} onChange={(event) => setUnitDraft({ ...unitDraft, occupancy_status: event.target.value })}>
                          <option value="OCCUPIED">มีผู้เช่า</option>
                          <option value="VACANT">ว่าง</option>
                          <option value="CARETAKER_FREE">ผู้ดูแลอยู่ฟรี</option>
                          <option value="MAINTENANCE">ซ่อมบำรุง</option>
                        </select>
                        <input className={fieldClass()} value={unitDraft.standard_monthly_rent} onChange={(event) => setUnitDraft({ ...unitDraft, standard_monthly_rent: event.target.value })} placeholder="ค่าเช่ามาตรฐาน" />
                        <input className={fieldClass()} value={unitDraft.standard_deposit_months} onChange={(event) => setUnitDraft({ ...unitDraft, standard_deposit_months: event.target.value })} placeholder="เงินประกันกี่เดือน" />
                        <input className={fieldClass()} value={unitDraft.house_reg_code_11} onChange={(event) => setUnitDraft({ ...unitDraft, house_reg_code_11: event.target.value })} placeholder="เลขรหัสประจำบ้าน 11 หลัก" />
                        <input className={fieldClass()} value={unitDraft.house_reg_office} onChange={(event) => setUnitDraft({ ...unitDraft, house_reg_office: event.target.value })} placeholder="สำนักทะเบียน" />
                        <input className={fieldClass()} value={unitDraft.house_head_name} onChange={(event) => setUnitDraft({ ...unitDraft, house_head_name: event.target.value })} placeholder="ชื่อเจ้าบ้าน" />
                        <select className={fieldClass()} value={unitDraft.building_structure_type} onChange={(event) => setUnitDraft({ ...unitDraft, building_structure_type: event.target.value })}>
                          <option value="CONCRETE">ตึก/คอนกรีต</option>
                          <option value="HALF_WOOD">ครึ่งตึกครึ่งไม้</option>
                          <option value="WOOD">ไม้</option>
                          <option value="WAREHOUSE">โกดัง/โรงเรือน</option>
                          <option value="NONE">ที่ดินเปล่า</option>
                        </select>
                        <input className={fieldClass()} value={unitDraft.usable_area_sqm} onChange={(event) => setUnitDraft({ ...unitDraft, usable_area_sqm: event.target.value })} placeholder="พื้นที่ใช้สอย ตร.ม." />
                        <input className={fieldClass()} value={unitDraft.built_year_be} onChange={(event) => setUnitDraft({ ...unitDraft, built_year_be: event.target.value })} placeholder="ปีที่สร้าง พ.ศ." />
                        <select className={fieldClass()} value={unitDraft.electric_authority} onChange={(event) => setUnitDraft({ ...unitDraft, electric_authority: event.target.value })}>
                          <option value="PEA">PEA</option>
                          <option value="MEA">MEA</option>
                          <option value="NONE">NONE</option>
                        </select>
                        <input className={fieldClass()} value={unitDraft.electric_ca_no} onChange={(event) => setUnitDraft({ ...unitDraft, electric_ca_no: event.target.value })} placeholder="เลข CA ไฟ" />
                        <input className={fieldClass()} value={unitDraft.electric_meter_no} onChange={(event) => setUnitDraft({ ...unitDraft, electric_meter_no: event.target.value })} placeholder="เลขมิเตอร์ไฟ" />
                        <input className={fieldClass()} value={unitDraft.electric_holder_name} onChange={(event) => setUnitDraft({ ...unitDraft, electric_holder_name: event.target.value })} placeholder="ชื่อผู้ถือมิเตอร์ไฟ" />
                        <input className={fieldClass()} value={unitDraft.last_electric_reading} onChange={(event) => setUnitDraft({ ...unitDraft, last_electric_reading: event.target.value })} placeholder="เลขอ่านไฟล่าสุด" />
                        <select className={fieldClass()} value={unitDraft.water_authority} onChange={(event) => setUnitDraft({ ...unitDraft, water_authority: event.target.value })}>
                          <option value="PWA">PWA</option>
                          <option value="MWA">MWA</option>
                          <option value="MUNICIPAL">MUNICIPAL</option>
                          <option value="WELL">WELL</option>
                          <option value="NONE">NONE</option>
                        </select>
                        <input className={fieldClass()} value={unitDraft.water_account_no} onChange={(event) => setUnitDraft({ ...unitDraft, water_account_no: event.target.value })} placeholder="ทะเบียนผู้ใช้น้ำ" />
                        <input className={fieldClass()} value={unitDraft.water_meter_no} onChange={(event) => setUnitDraft({ ...unitDraft, water_meter_no: event.target.value })} placeholder="เลขมิเตอร์น้ำ" />
                        <input className={fieldClass()} value={unitDraft.water_holder_name} onChange={(event) => setUnitDraft({ ...unitDraft, water_holder_name: event.target.value })} placeholder="ชื่อผู้ถือมิเตอร์น้ำ" />
                        <input className={fieldClass()} value={unitDraft.last_water_reading} onChange={(event) => setUnitDraft({ ...unitDraft, last_water_reading: event.target.value })} placeholder="เลขอ่านน้ำล่าสุด" />
                        <input className={fieldClass()} value={unitDraft.notes} onChange={(event) => setUnitDraft({ ...unitDraft, notes: event.target.value })} placeholder="หมายเหตุ" />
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
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "tenants-deposits" ? (
        <section className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="mb-3 font-semibold">เพิ่มผู้เช่าและสัญญา</h3>
            <div className="grid gap-2 md:grid-cols-3">
              <select className={fieldClass()} id="lease-unit">
                <option value="">เลือกบ้าน</option>
                {data.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.house_no}</option>)}
              </select>
              <input className={fieldClass()} id="lease-name" placeholder="ชื่อผู้เช่า" />
              <input className={fieldClass()} id="lease-rent" placeholder="ค่าเช่า" />
              <select className={fieldClass()} id="lease-origin" defaultValue="LEGACY_PRE_2570">
                <option value="LEGACY_PRE_2570">ผู้เช่าเดิมก่อนปี 2570</option>
                <option value="NEW_CORP_2570">ผู้เช่าใหม่ตั้งแต่ปี 2570</option>
              </select>
              <select className={fieldClass()} id="lease-purpose" defaultValue="RESIDENTIAL">
                <option value="RESIDENTIAL">อยู่อาศัย</option>
                <option value="COMMERCIAL">พาณิชยกรรม</option>
                <option value="LAND_LEASE">เช่าที่ดิน</option>
              </select>
              <input className={fieldClass()} id="lease-deposit" placeholder="เงินประกัน" />
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const unitId = (document.getElementById("lease-unit") as HTMLSelectElement).value;
              const result = await upsertTenantAndLeaseAction({
                unit_id: unitId,
                display_name: (document.getElementById("lease-name") as HTMLInputElement).value,
                monthly_rent: Number((document.getElementById("lease-rent") as HTMLInputElement).value),
                lease_origin: (document.getElementById("lease-origin") as HTMLSelectElement).value,
                lease_usage_purpose: (document.getElementById("lease-purpose") as HTMLSelectElement).value,
                agreed_deposit_amount: Number((document.getElementById("lease-deposit") as HTMLInputElement).value),
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>บันทึกผู้เช่า/สัญญา</Button>
          </div>
          <input className={fieldClass()} placeholder="ค้นหาสัญญา / บ้าน / ผู้เช่า / โทร / LINE / เลขบัตร" value={leaseQuery} onChange={(event) => setLeaseQuery(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Pill active={leaseFilter === "ALL"} onClick={() => setLeaseFilter("ALL")}>ทั้งหมด</Pill>
            <Pill active={leaseFilter === "FLOOD"} onClick={() => setLeaseFilter("FLOOD")}>รอยืนยันเงินประกันน้ำท่วม 68</Pill>
            <Pill active={leaseFilter === "CONFIRMED"} onClick={() => setLeaseFilter("CONFIRMED")}>ยืนยันเงินประกันแล้ว</Pill>
            <Pill active={leaseFilter === "RENT"} onClick={() => setLeaseFilter("RENT")}>มีค่าเช่ารายเดือน</Pill>
            <Pill active={leaseFilter === "FREE"} onClick={() => setLeaseFilter("FREE")}>พักฟรี/ดูแล</Pill>
          </div>
          <div className="grid gap-3">
            {filteredLeases.map((lease) => {
              const unit = unitsById.get(lease.unit_id);
              const tenant = tenantsById.get(lease.tenant_id);
              return (
                <article key={lease.id} className="rounded-xl border border-amber-200 bg-white p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{lease.contract_no} · บ้าน {unit?.house_no}</h3>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${LEASE_ORIGIN_BADGE[lease.lease_origin as LeaseOrigin] ?? "bg-slate-100"}`}>{LEASE_ORIGIN_LABEL[lease.lease_origin as LeaseOrigin] ?? lease.lease_origin}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${DEPOSIT_HOLDER_BADGE[lease.deposit_holder_type as DepositHolderType] ?? "bg-slate-100"}`}>{DEPOSIT_HOLDER_LABEL[lease.deposit_holder_type as DepositHolderType] ?? lease.deposit_holder_type}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${DEPOSIT_VERIFICATION_BADGE[lease.deposit_verification_status as DepositVerificationStatus] ?? "bg-slate-100"}`}>{DEPOSIT_VERIFICATION_LABEL[lease.deposit_verification_status as DepositVerificationStatus] ?? lease.deposit_verification_status}</span>
                  </div>
                  <p className="mt-2 text-sm text-slate-600">{tenant?.display_name} · {LEASE_USAGE_LABEL[lease.lease_usage_purpose as keyof typeof LEASE_USAGE_LABEL] ?? lease.lease_usage_purpose} · ค่าเช่า {money(lease.monthly_rent)} · ประกัน {money(lease.agreed_deposit_amount)}</p>
                  <p className="text-xs text-slate-500">โทร {tenant?.phone || "-"} · บัตร/ภาษี {maskId(tenant?.tax_id_or_citizen_id)} · LINE {tenant?.line_display_name || "-"} · ชำระภายในวันที่ {lease.billing_due_day}</p>
                  <p className="text-xs text-slate-500">หัก ณ ที่จ่าย: {WHT_BORNE_LABEL[lease.wht_borne_mode as WhtBorneMode] ?? lease.wht_borne_mode} · อัตรา {lease.wht_rate_pct}% · ค่าปรับ {money(lease.late_fee_per_month)}</p>
                  {lease.notes || tenant?.notes ? <p className="text-xs text-slate-500">หมายเหตุ {lease.notes || tenant?.notes}</p> : null}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                      setEditingLeaseId(lease.id);
                      setLeaseDraft(leaseToDraft(lease, tenant));
                    }}>✏️ แก้ไขผู้เช่า & สัญญา</Button>
                    <Button size="sm" variant="outline" onClick={() => { setPrintKind("REPLACEMENT_ADDENDUM"); setPrintLeaseId(lease.id); }}>พิมพ์บันทึกทดแทน 1 หน้า</Button>
                    <Button size="sm" variant="outline" onClick={() => { setPrintKind("DEPOSIT_RECEIPT"); setPrintLeaseId(lease.id); }}>พิมพ์ใบรับเงินประกัน</Button>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      อัปโหลดสัญญา PDF
                      <input type="file" accept="application/pdf,image/*" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void run(() => uploadVault("LEASE_CONTRACT", lease.id, file, `สัญญาเช่า ${lease.contract_no}`));
                      }} />
                    </label>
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
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                      const deductions = Number(window.prompt("ยอดหักเงินประกัน", "0") ?? "0");
                      const result = await settleLeaseMoveOutDepositAction({ lease_id: lease.id, deductions });
                      if (result.error) toast.error(result.error);
                      else {
                        toast.success(`คืนเงินประกัน ${money(result.data.refund)}`);
                        await reload();
                      }
                    })}>Move-Out เคลียร์เงินประกัน</Button>
                  </div>
                  {editingLeaseId === lease.id && leaseDraft ? (
                    <div className="mt-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <div className="grid gap-2 md:grid-cols-3">
                        <input className={fieldClass()} value={leaseDraft.display_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, display_name: event.target.value })} placeholder="ชื่อที่แสดง" />
                        <input className={fieldClass()} value={leaseDraft.legal_full_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, legal_full_name: event.target.value })} placeholder="ชื่อตามกฎหมาย" />
                        <input className={fieldClass()} value={leaseDraft.nickname} onChange={(event) => setLeaseDraft({ ...leaseDraft, nickname: event.target.value })} placeholder="ชื่อเล่น" />
                        <select className={fieldClass()} value={leaseDraft.tenant_type} onChange={(event) => setLeaseDraft({ ...leaseDraft, tenant_type: event.target.value })}>
                          <option value="INDIVIDUAL">บุคคลธรรมดา</option>
                          <option value="CORPORATE">นิติบุคคล</option>
                        </select>
                        <input className={fieldClass()} value={leaseDraft.tax_id_or_citizen_id} onChange={(event) => setLeaseDraft({ ...leaseDraft, tax_id_or_citizen_id: event.target.value })} placeholder="เลขบัตร/เลขภาษี" />
                        <input className={fieldClass()} value={leaseDraft.phone} onChange={(event) => setLeaseDraft({ ...leaseDraft, phone: event.target.value })} placeholder="โทรศัพท์" />
                        <input className={fieldClass()} value={leaseDraft.line_display_name} onChange={(event) => setLeaseDraft({ ...leaseDraft, line_display_name: event.target.value })} placeholder="ชื่อไลน์" />
                        <select className={fieldClass()} value={leaseDraft.kyc_recovery_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, kyc_recovery_status: event.target.value })}>
                          <option value="PENDING_FLOOD_RECOVERY">รอเอกสารหลังน้ำท่วม</option>
                          <option value="PARTIAL_INFO">มีข้อมูลบางส่วน</option>
                          <option value="VERIFIED_COMPLETE">ตรวจครบแล้ว</option>
                        </select>
                        <input className={fieldClass()} value={leaseDraft.contract_no} onChange={(event) => setLeaseDraft({ ...leaseDraft, contract_no: event.target.value })} placeholder="เลขสัญญา" />
                        <select className={fieldClass()} value={leaseDraft.unit_id} onChange={(event) => setLeaseDraft({ ...leaseDraft, unit_id: event.target.value })}>
                          {data.units.map((row) => <option key={row.id} value={row.id}>{row.house_no}</option>)}
                        </select>
                        <select className={fieldClass()} value={leaseDraft.lease_origin} onChange={(event) => setLeaseDraft({ ...leaseDraft, lease_origin: event.target.value })}>
                          <option value="LEGACY_PRE_2570">ผู้เช่าเดิมก่อนปี 2570</option>
                          <option value="NEW_CORP_2570">ผู้เช่าใหม่ตั้งแต่ปี 2570</option>
                        </select>
                        <select className={fieldClass()} value={leaseDraft.lease_usage_purpose} onChange={(event) => setLeaseDraft({ ...leaseDraft, lease_usage_purpose: event.target.value })}>
                          <option value="RESIDENTIAL">อยู่อาศัย</option>
                          <option value="COMMERCIAL">พาณิชยกรรม</option>
                          <option value="LAND_LEASE">เช่าที่ดิน</option>
                        </select>
                        <select className={fieldClass()} value={leaseDraft.land_tax_borne_by} onChange={(event) => setLeaseDraft({ ...leaseDraft, land_tax_borne_by: event.target.value })}>
                          <option value="LANDLORD">ผู้ให้เช่ารับภาษีที่ดิน</option>
                          <option value="TENANT">ผู้เช่ารับภาษีที่ดิน</option>
                        </select>
                        <select className={fieldClass()} value={leaseDraft.contract_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, contract_status: event.target.value })}>
                          <option value="ACTIVE">ใช้งาน</option>
                          <option value="DRAFT">ร่าง</option>
                          <option value="ENDED">สิ้นสุด</option>
                          <option value="TERMINATED_ABSCONDED">บอกเลิก/หนี</option>
                        </select>
                        <input className={fieldClass()} type="date" value={leaseDraft.start_date} onChange={(event) => setLeaseDraft({ ...leaseDraft, start_date: event.target.value })} />
                        <input className={fieldClass()} type="date" value={leaseDraft.end_date} onChange={(event) => setLeaseDraft({ ...leaseDraft, end_date: event.target.value })} />
                        <input className={fieldClass()} value={leaseDraft.monthly_rent} onChange={(event) => setLeaseDraft({ ...leaseDraft, monthly_rent: event.target.value })} placeholder="ค่าเช่า" />
                        <input className={fieldClass()} value={leaseDraft.billing_due_day} onChange={(event) => setLeaseDraft({ ...leaseDraft, billing_due_day: event.target.value })} placeholder="ชำระภายในวันที่" />
                        <select className={fieldClass()} value={leaseDraft.vat_mode} onChange={(event) => setLeaseDraft({ ...leaseDraft, vat_mode: event.target.value })}>
                          <option value="EXEMPT">ยกเว้น VAT</option>
                          <option value="EXCLUSIVE">VAT นอก</option>
                          <option value="INCLUSIVE">VAT ใน</option>
                        </select>
                        <input className={fieldClass()} value={leaseDraft.wht_rate_pct} onChange={(event) => setLeaseDraft({ ...leaseDraft, wht_rate_pct: event.target.value })} placeholder="อัตราหัก ณ ที่จ่าย %" />
                        <select className={fieldClass()} value={leaseDraft.wht_borne_mode} onChange={(event) => setLeaseDraft({ ...leaseDraft, wht_borne_mode: event.target.value })}>
                          <option value="NONE">{WHT_BORNE_LABEL.NONE}</option>
                          <option value="DEDUCTED">{WHT_BORNE_LABEL.DEDUCTED}</option>
                          <option value="TENANT_BEAR_ALL">{WHT_BORNE_LABEL.TENANT_BEAR_ALL}</option>
                        </select>
                        <input className={fieldClass()} value={leaseDraft.late_fee_per_month} onChange={(event) => setLeaseDraft({ ...leaseDraft, late_fee_per_month: event.target.value })} placeholder="ค่าปรับรายเดือน" />
                        <input className={fieldClass()} value={leaseDraft.agreed_deposit_amount} onChange={(event) => setLeaseDraft({ ...leaseDraft, agreed_deposit_amount: event.target.value })} placeholder="เงินประกัน" />
                        <input className={fieldClass()} value={leaseDraft.deposit_months} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_months: event.target.value })} placeholder="ประกันกี่เดือน" />
                        <select className={fieldClass()} value={leaseDraft.deposit_holder_type} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_holder_type: event.target.value })}>
                          <option value="LEGACY_INDIVIDUAL">ผู้ให้เช่าเดิมถือไว้</option>
                          <option value="COMPANY_LIMWONWIWAT">เข้าบัญชีบริษัท</option>
                          <option value="NONE">ไม่มีเงินประกัน</option>
                        </select>
                        <select className={fieldClass()} value={leaseDraft.deposit_verification_status} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_verification_status: event.target.value })}>
                          <option value="UNVERIFIED_FLOOD_LOSS">รอยืนยันหลังน้ำท่วม 68</option>
                          <option value="TENANT_DECLARED">ผู้เช่าแจ้งยอดแล้ว</option>
                          <option value="MUTUALLY_CONFIRMED">ยืนยันตรงกันแล้ว</option>
                          <option value="NEW_CONTRACT_COLLECTED">เก็บเข้าบัญชีบริษัทแล้ว</option>
                          <option value="SETTLED_RETURNED">เคลียร์คืนแล้ว</option>
                        </select>
                        <input className={fieldClass()} value={leaseDraft.deposit_evidence_note} onChange={(event) => setLeaseDraft({ ...leaseDraft, deposit_evidence_note: event.target.value })} placeholder="หลักฐานเงินประกัน" />
                        <select className={fieldClass()} value={leaseDraft.receiving_bank_account_id} onChange={(event) => setLeaseDraft({ ...leaseDraft, receiving_bank_account_id: event.target.value })}>
                          <option value="">บัญชีรับเงินเริ่มต้น</option>
                          {data.bankAccounts.map((bank) => <option key={bank.id} value={bank.id}>{bank.account_no} · {bank.account_name}</option>)}
                        </select>
                        <input className={fieldClass()} value={leaseDraft.move_in_water_reading} onChange={(event) => setLeaseDraft({ ...leaseDraft, move_in_water_reading: event.target.value })} placeholder="เลขน้ำวันเข้าอยู่" />
                        <input className={fieldClass()} value={leaseDraft.move_in_electric_reading} onChange={(event) => setLeaseDraft({ ...leaseDraft, move_in_electric_reading: event.target.value })} placeholder="เลขไฟวันเข้าอยู่" />
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={leaseDraft.is_stamp_duty_affixed} onChange={(event) => setLeaseDraft({ ...leaseDraft, is_stamp_duty_affixed: event.target.checked })} />
                          ติดอากรแสตมป์แล้ว
                        </label>
                        <input className={fieldClass()} value={leaseDraft.tenant_notes} onChange={(event) => setLeaseDraft({ ...leaseDraft, tenant_notes: event.target.value })} placeholder="หมายเหตุผู้เช่า" />
                        <input className={fieldClass()} value={leaseDraft.notes} onChange={(event) => setLeaseDraft({ ...leaseDraft, notes: event.target.value })} placeholder="หมายเหตุสัญญา" />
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
                </article>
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
            <input className="mt-3" type="file" accept="image/*" onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void run(() => scanSlipFile(file));
            }} />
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
                <select className={fieldClass()} value={slipReview.leaseId} onChange={(event) => setSlipReview({ ...slipReview, leaseId: event.target.value })}>
                  <option value="">เลือกสัญญา (สำหรับเงินประกัน/แรกเข้า)</option>
                  {data.leases.map((lease) => (
                    <option key={lease.id} value={lease.id}>{lease.contract_no} · บ้าน {unitsById.get(lease.unit_id)?.house_no}</option>
                  ))}
                </select>
                <select className={fieldClass()} value={slipReview.paymentKind} onChange={(event) => setSlipReview({ ...slipReview, paymentKind: event.target.value })}>
                  <option value="RENT">ค่าเช่ารายเดือน RENT</option>
                  <option value="SECURITY_DEPOSIT">เงินประกัน SECURITY_DEPOSIT</option>
                  <option value="MIXED_MOVE_IN">โอนรวมแรกเข้า MIXED_MOVE_IN</option>
                </select>
                <select className={fieldClass()} value={slipReview.channel} onChange={(event) => setSlipReview({ ...slipReview, channel: event.target.value })}>
                  <option value="CORP_KBANK">บัญชีบริษัท KBANK {CORP_KBANK_ACCOUNT_NO}</option>
                  <option value="LEGACY_TRANSITION_ACCOUNT">บัญชีช่วงเปลี่ยนผ่าน {LEGACY_TRANSITION_ACCOUNT_HINT}</option>
                </select>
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
            <input className="mt-3" type="file" accept=".csv,.xlsx,.xls" onChange={(event) => {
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
            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {data.statementLines.filter((line) => line.deposit_amount > 0).map((line) => (
                <div key={line.id} className="rounded-lg border border-amber-100 p-3 text-sm">
                  <p>{formatThaiDate(line.tx_date)} · {money(line.deposit_amount)} · {line.match_status}</p>
                  <p className="text-xs text-slate-500">{line.description} · {line.payer_hint}</p>
                  {line.match_status === "UNMATCHED" ? (
                    <div className="mt-2 flex gap-2">
                      <select className={fieldClass()} id={`match-${line.id}`}>
                        <option value="">เลือกบิลค้าง</option>
                        {data.invoices.filter((invoice) => invoice.payment_status !== "PAID").map((invoice) => (
                          <option key={invoice.id} value={invoice.id}>{invoice.invoice_no} · {unitsById.get(invoice.unit_id)?.house_no} · {money(invoice.expected_net_transfer)}</option>
                        ))}
                      </select>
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
          {data.units.filter((unit) => unit.occupancy_status === "VACANT").map((unit) => (
            <article key={unit.id} className="rounded-xl border border-amber-200 bg-white p-4">
              <h3 className="font-semibold">บ้านว่าง {unit.house_no}</h3>
              <p className="text-sm text-slate-600">ทะเบียนน้ำ {unit.water_account_no || "-"} · CA ไฟ {unit.electric_ca_no || "-"}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(unit.water_account_no || ""); toast.success("คัดลอกทะเบียนผู้ใช้น้ำแล้ว"); }}>คัดลอกทะเบียนน้ำไป K PLUS</Button>
                <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(unit.electric_ca_no || ""); toast.success("คัดลอกเลข CA แล้ว"); }}>คัดลอก CA ไฟไป K PLUS</Button>
              </div>
              <div className="mt-3 grid gap-2 md:grid-cols-4">
                <input className={fieldClass()} id={`vac-w-${unit.id}`} placeholder="ค่าน้ำขั้นต่ำ" />
                <input className={fieldClass()} id={`vac-e-${unit.id}`} placeholder="ค่าไฟขั้นต่ำ" />
                <input className={fieldClass()} id={`vac-n-${unit.id}`} placeholder="หมายเหตุ" />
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
            </article>
          ))}
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="mb-2 font-semibold">ประวัติค่าใช้จ่ายบ้านว่าง</h3>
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
        </section>
      ) : null}

      {tab === "land-tax" ? (
        <section className="space-y-5">
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="font-semibold">ทะเบียนโฉนดที่ดิน</h3>
            <div className="mt-3 grid gap-2 md:grid-cols-4">
              <input className={fieldClass()} id="estate-code" placeholder="รหัสแปลง" />
              <input className={fieldClass()} id="estate-name" placeholder="ชื่อแปลง" />
              <input className={fieldClass()} id="estate-deed" placeholder="เลขโฉนด" />
              <input className={fieldClass()} id="estate-appraised" placeholder="ราคาประเมิน" />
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
          <input className={fieldClass()} placeholder="ค้นหาเลขโฉนด / หน้าสำรวจ / ตำบล / จังหวัด" value={estateQuery} onChange={(event) => setEstateQuery(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Pill active={estateFilter === "ALL"} onClick={() => setEstateFilter("ALL")}>{`ทั้งหมด (${data.estates.length})`}</Pill>
            <Pill active={estateFilter === "prop"} onClick={() => setEstateFilter("prop")}>ที่ดินบ้านเช่า/อาคาร (prop)</Pill>
            <Pill active={estateFilter === "agri"} onClick={() => setEstateFilter("agri")}>โฉนดเกษตร/สวนยาง พะตง & สกลนคร (agri)</Pill>
          </div>
          {filteredEstates.map((estate) => {
            const linked = data.units.filter((unit) => unit.estate_id === estate.id);
            const sqWah = totalSqWahFromRaiNganWah(estate.area_rai, estate.area_ngan, estate.area_sq_wah);
            return (
              <article key={estate.id} className="space-y-3 rounded-xl border border-amber-200 bg-white p-4">
                <h3 className="font-semibold">{estate.estate_name_th} · โฉนด {estate.title_deed_no || "-"}</h3>
                <p className="text-sm text-slate-600">{LAND_ESTATE_USAGE_LABEL[estate.usage_category as LandEstateUsageCategory] ?? estate.usage_category} · ปลายทางค่าใช้จ่าย {estate.expense_target_workspace} · เนื้อที่ {estate.area_rai}-{estate.area_ngan}-{estate.area_sq_wah} ({sqWah} ตร.ว.) · ประเมิน {money(estate.appraised_value_baht)}</p>
                <p className="text-xs text-slate-500">หน้าสำรวจ {estate.survey_page_no || "-"} · {estate.subdistrict || "-"} {estate.district || "-"} {estate.province || "-"}</p>
                <div className="grid gap-2 md:grid-cols-2">
                  {estate.deed_front_signed_url ? <img src={estate.deed_front_signed_url} alt="โฉนดด้านหน้า" className="h-36 w-full rounded-lg object-cover" /> : <div className="flex h-36 items-center justify-center rounded-lg bg-amber-50 text-xs">ยังไม่มีรูปโฉนดด้านหน้า</div>}
                  {estate.deed_back_signed_url ? <img src={estate.deed_back_signed_url} alt="สารบัญจดทะเบียนด้านหลัง" className="h-36 w-full rounded-lg object-cover" /> : <div className="flex h-36 items-center justify-center rounded-lg bg-amber-50 text-xs">ยังไม่มีรูปสารบัญด้านหลัง</div>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => {
                    setEditingEstateId(estate.id);
                    setEstateDraft(estateToDraft(estate));
                  }}>✏️ แก้ไขแปลงโฉนด</Button>
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                    อัปโหลดโฉนดด้านหน้า
                    <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void run(() => uploadVault("DEED_FRONT", estate.id, file, `โฉนดด้านหน้า ${estate.title_deed_no || estate.estate_code}`));
                    }} />
                  </label>
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                    อัปโหลดสารบัญด้านหลัง
                    <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void run(() => uploadVault("DEED_BACK", estate.id, file, `สารบัญโฉนด ${estate.title_deed_no || estate.estate_code}`));
                    }} />
                  </label>
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                    🤖 สแกนอ่านโฉนด OCR
                    <input type="file" accept="image/*" className="hidden" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (!file) return;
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
                    }} />
                  </label>
                  {estate.deed_front_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(estate.deed_front_document)}>🖨️ พิมพ์สำเนาโฉนดขีดคร่อม</Button> : null}
                  {estate.deed_back_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(estate.deed_back_document)}>พิมพ์สารบัญด้านหลัง</Button> : null}
                </div>
                {editingEstateId === estate.id && estateDraft ? (
                  <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <div className="grid gap-2 md:grid-cols-3">
                      <input className={fieldClass()} value={estateDraft.estate_code} onChange={(event) => setEstateDraft({ ...estateDraft, estate_code: event.target.value })} placeholder="รหัสแปลง" />
                      <input className={fieldClass()} value={estateDraft.estate_name_th} onChange={(event) => setEstateDraft({ ...estateDraft, estate_name_th: event.target.value })} placeholder="ชื่อแปลง" />
                      <select className={fieldClass()} value={estateDraft.usage_category} onChange={(event) => setEstateDraft({ ...estateDraft, usage_category: event.target.value })}>
                        {Object.entries(LAND_ESTATE_USAGE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                      <select className={fieldClass()} value={estateDraft.expense_target_workspace} onChange={(event) => setEstateDraft({ ...estateDraft, expense_target_workspace: event.target.value })}>
                        <option value="prop">prop</option>
                        <option value="agri">agri</option>
                      </select>
                      <input className={fieldClass()} value={estateDraft.title_deed_no} onChange={(event) => setEstateDraft({ ...estateDraft, title_deed_no: event.target.value })} placeholder="เลขโฉนด" />
                      <input className={fieldClass()} value={estateDraft.land_no} onChange={(event) => setEstateDraft({ ...estateDraft, land_no: event.target.value })} placeholder="เลขที่ดิน" />
                      <input className={fieldClass()} value={estateDraft.survey_page_no} onChange={(event) => setEstateDraft({ ...estateDraft, survey_page_no: event.target.value })} placeholder="หน้าสำรวจ" />
                      <input className={fieldClass()} value={estateDraft.cadastral_sheet} onChange={(event) => setEstateDraft({ ...estateDraft, cadastral_sheet: event.target.value })} placeholder="ระวาง" />
                      <input className={fieldClass()} value={estateDraft.area_rai} onChange={(event) => setEstateDraft({ ...estateDraft, area_rai: event.target.value })} placeholder="ไร่" />
                      <input className={fieldClass()} value={estateDraft.area_ngan} onChange={(event) => setEstateDraft({ ...estateDraft, area_ngan: event.target.value })} placeholder="งาน" />
                      <input className={fieldClass()} value={estateDraft.area_sq_wah} onChange={(event) => setEstateDraft({ ...estateDraft, area_sq_wah: event.target.value })} placeholder="ตารางวา" />
                      <input className={fieldClass()} value={estateDraft.province} onChange={(event) => setEstateDraft({ ...estateDraft, province: event.target.value })} placeholder="จังหวัด" />
                      <input className={fieldClass()} value={estateDraft.district} onChange={(event) => setEstateDraft({ ...estateDraft, district: event.target.value })} placeholder="อำเภอ" />
                      <input className={fieldClass()} value={estateDraft.subdistrict} onChange={(event) => setEstateDraft({ ...estateDraft, subdistrict: event.target.value })} placeholder="ตำบล" />
                      <input className={fieldClass()} value={estateDraft.local_tax_authority} onChange={(event) => setEstateDraft({ ...estateDraft, local_tax_authority: event.target.value })} placeholder="หน่วยงานภาษีท้องถิ่น" />
                      <input className={fieldClass()} value={estateDraft.owner_holder_name} onChange={(event) => setEstateDraft({ ...estateDraft, owner_holder_name: event.target.value })} placeholder="ชื่อผู้ถือกรรมสิทธิ์" />
                      <input className={fieldClass()} value={estateDraft.lessor_legal_right_note} onChange={(event) => setEstateDraft({ ...estateDraft, lessor_legal_right_note: event.target.value })} placeholder="สิทธิผู้ให้เช่า" />
                      <input className={fieldClass()} value={estateDraft.appraised_value_baht} onChange={(event) => setEstateDraft({ ...estateDraft, appraised_value_baht: event.target.value })} placeholder="ราคาประเมิน" />
                      <input className={fieldClass()} value={estateDraft.vacant_consecutive_years} onChange={(event) => setEstateDraft({ ...estateDraft, vacant_consecutive_years: event.target.value })} placeholder="ปีที่ว่างติดต่อกัน" />
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={estateDraft.is_individual_owner} onChange={(event) => setEstateDraft({ ...estateDraft, is_individual_owner: event.target.checked })} />
                        บุคคลธรรมดาเป็นเจ้าของ
                      </label>
                      <input className={fieldClass()} value={estateDraft.notes} onChange={(event) => setEstateDraft({ ...estateDraft, notes: event.target.value })} placeholder="หมายเหตุ" />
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
              </article>
            );
          })}

          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="font-semibold">ตารางตรวจชนใบประเมินภาษีที่ดินรายปี (ภ.ด.ส.3 / ภ.ด.ส.6)</h3>
            <div className="mt-3 grid gap-2 md:grid-cols-4">
              <select className={fieldClass()} id="tax-estate">
                <option value="">เลือกแปลง</option>
                {data.estates.map((estate) => <option key={estate.id} value={estate.id}>{estate.estate_name_th}</option>)}
              </select>
              <input className={fieldClass()} id="tax-year" placeholder="ปีภาษี พ.ศ." defaultValue="2570" />
              <input className={fieldClass()} id="tax-billed" placeholder="ยอดที่เทศบาลเรียกเก็บ" />
              <input className={fieldClass()} id="tax-notice" type="date" />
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
                            <label className="cursor-pointer text-xs underline">
                              แนบ ภ.ด.ส.
                              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) void run(() => uploadVault("PDS_NOTICE", row.id, file, `ภ.ด.ส. ${row.tax_year_be}`));
                              }} />
                            </label>
                            <label className="cursor-pointer text-xs underline">
                              แนบใบเสร็จภาษี
                              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) void run(() => uploadVault("LAND_TAX_RECEIPT", row.id, file, `ใบเสร็จภาษีที่ดิน ${row.tax_year_be}`));
                              }} />
                            </label>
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
