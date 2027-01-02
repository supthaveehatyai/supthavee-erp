import type { CorporateDocumentRow, HoldingBankAccountRow, LegalEntityRow } from "@/types/holding";

export type PropTabKey =
  | "rent-roll"
  | "units-meters"
  | "tenants-deposits"
  | "slips-kbank"
  | "vacant-expenses"
  | "land-tax";

export const PROP_TAB_KEYS: PropTabKey[] = [
  "rent-roll",
  "units-meters",
  "tenants-deposits",
  "slips-kbank",
  "vacant-expenses",
  "land-tax",
];

export const PROP_TAB_LABEL: Record<PropTabKey, string> = {
  "rent-roll": "📋 บิลค่าเช่ารายเดือน (Rent Roll)",
  "units-meters": "🏠 บ้านเช่า/ที่ดิน ทะเบียนบ้าน & มิเตอร์น้ำ-ไฟ",
  "tenants-deposits": "📑 ผู้เช่า สัญญา & เงินประกัน (ก่อน 2570 vs 2570+)",
  "slips-kbank": "🏦 สแกนสลิป OCR & ชน Statement กสิกรไทย",
  "vacant-expenses": "💡 บ้านว่าง & ค่ารักษามิเตอร์น้ำ-ไฟ",
  "land-tax": "🗺️ โฉนด ทะเบียนบ้าน & ตรวจภาษีที่ดิน (ภ.ด.ส.)",
};

export type LeaseOrigin = "LEGACY_PRE_2570" | "NEW_CORP_2570";
export type DepositHolderType = "LEGACY_INDIVIDUAL" | "COMPANY_LIMWONWIWAT" | "NONE";
export type DepositVerificationStatus =
  | "UNVERIFIED_FLOOD_LOSS"
  | "TENANT_DECLARED"
  | "MUTUALLY_CONFIRMED"
  | "NEW_CONTRACT_COLLECTED"
  | "SETTLED_RETURNED";
export type BuildingStructureType = "CONCRETE" | "HALF_WOOD" | "WOOD" | "WAREHOUSE" | "NONE";
export type LandTaxAuditStatus =
  | "PENDING_REVIEW"
  | "VERIFIED_MATCH"
  | "DISCREPANCY_APPEALING"
  | "PAID_COMPLETED";
export type LandEstateUsageCategory =
  | "RUBBER_PLANTATION"
  | "RENTAL_PROPERTY"
  | "COMMERCIAL_SHOP"
  | "VACANT_LAND"
  | "RESIDENTIAL"
  | "AGRICULTURAL"
  | "RESIDENTIAL_MAIN"
  | "RESIDENTIAL_OTHER"
  | "COMMERCIAL_OR_RENTAL";
export type WhtBorneMode = "NONE" | "DEDUCTED" | "TENANT_BEAR_ALL";
export type ContractWorkflowStatus = "NONE" | "DRAFT_REVIEW" | "SENT_TO_TENANT" | "SIGNED_ARCHIVED";
export type TenantDocKind =
  | "DRAFT_CONTRACT"
  | "SIGNED_CONTRACT"
  | "REPLACEMENT_ADDENDUM"
  | "HANDOVER_CHECKLIST"
  | "OTHER_ATTACHMENT";
export type TenantDocStatus = "DRAFT_REVIEW" | "SENT_TO_TENANT" | "SIGNED_ARCHIVED";
export type LeaseTemplateKind = "RESIDENTIAL_1YR" | "COMMERCIAL_LAND_22CL" | "POST_FLOOD_ADDENDUM";
export type RentalUnitType = "HOUSE" | "TOWNHOUSE" | "COMMERCIAL" | "LAND";
export type OccupancyStatus = "OCCUPIED" | "VACANT" | "CARETAKER_FREE" | "MAINTENANCE";
export type WaterAuthority = "PWA" | "MWA" | "MUNICIPAL" | "WELL" | "NONE";
export type ElectricAuthority = "PEA" | "MEA" | "NONE";
export type TenantType = "INDIVIDUAL" | "CORPORATE";
export type KycRecoveryStatus = "PENDING_FLOOD_RECOVERY" | "PARTIAL_INFO" | "VERIFIED_COMPLETE";
export type LeaseUsagePurpose = "RESIDENTIAL" | "COMMERCIAL" | "LAND_LEASE";
export type LandTaxBorneBy = "LANDLORD" | "TENANT";
export type LeaseContractStatus = "ACTIVE" | "ENDED" | "TERMINATED_ABSCONDED" | "DRAFT";
export type LeaseVatMode = "EXEMPT" | "EXCLUSIVE" | "INCLUSIVE";
export type RentPaymentStatus = "UNPAID" | "PARTIAL" | "PAID" | "WAIVED" | "VOID";
export type WhtCertStatus = "NOT_REQUIRED" | "PENDING_50TAWI" | "RECEIVED_50TAWI";
export type RentPaymentKind = "RENT" | "SECURITY_DEPOSIT" | "MIXED_MOVE_IN";
export type ReceivingChannelBucket = "CORP_KBANK" | "LEGACY_TRANSITION_ACCOUNT" | "CASH";
export type StatementMatchStatus = "UNMATCHED" | "MATCHED" | "IGNORED";
export type TaxPayerParty = "LANDLORD" | "TENANT_REIMBURSE";
export type UnitHoldingExpenseCategory =
  | "WATER_METER_MAINT"
  | "ELECTRIC_METER_MAINT"
  | "WATER_ELECTRIC_MIN"
  | "UNPAID_TENANT_UTILITY"
  | "REPAIR_RENOVATION"
  | "LAND_CLEARING_TAX"
  | "OTHER";
export type PropertyVaultKind =
  | "DEED_FRONT"
  | "DEED_BACK"
  | "HOUSE_BOOK_FRONT"
  | "HOUSE_BOOK_HEAD"
  | "PDS_NOTICE"
  | "LAND_TAX_RECEIPT"
  | "LEASE_CONTRACT";
export type LandTaxUsageForCalc =
  | "AGRICULTURAL"
  | "RESIDENTIAL_MAIN"
  | "RESIDENTIAL_OTHER"
  | "COMMERCIAL_OR_RENTAL"
  | "VACANT_LAND";

export const LEASE_ORIGIN_LABEL: Record<LeaseOrigin, string> = {
  LEGACY_PRE_2570: "ผู้เช่าเดิมก่อนปี 2570",
  NEW_CORP_2570: "ผู้เช่าใหม่ตั้งแต่ปี 2570 บจก.ลิ่มวรวิวัฒน์",
};
export const LEASE_ORIGIN_BADGE: Record<LeaseOrigin, string> = {
  LEGACY_PRE_2570: "bg-amber-100 text-amber-950",
  NEW_CORP_2570: "bg-amber-900 text-amber-50",
};

export const DEPOSIT_HOLDER_LABEL: Record<DepositHolderType, string> = {
  LEGACY_INDIVIDUAL: "ผู้ให้เช่าเดิมถือไว้ Memo",
  COMPANY_LIMWONWIWAT: "เข้าบัญชี บจก.ลิ่มวรวิวัฒน์",
  NONE: "ไม่มีเงินประกัน",
};
export const DEPOSIT_HOLDER_BADGE: Record<DepositHolderType, string> = {
  LEGACY_INDIVIDUAL: "bg-stone-200 text-stone-800",
  COMPANY_LIMWONWIWAT: "bg-amber-800 text-white",
  NONE: "bg-slate-100 text-slate-600",
};

export const DEPOSIT_VERIFICATION_LABEL: Record<DepositVerificationStatus, string> = {
  UNVERIFIED_FLOOD_LOSS: "รอยืนยันหลังน้ำท่วม 68",
  TENANT_DECLARED: "ผู้เช่าแจ้งยอดแล้ว",
  MUTUALLY_CONFIRMED: "ยืนยันตรงกันแล้ว",
  NEW_CONTRACT_COLLECTED: "เก็บเข้าบัญชีบริษัทแล้ว",
  SETTLED_RETURNED: "เคลียร์คืน/หักจบสัญญาแล้ว",
};
export const DEPOSIT_VERIFICATION_BADGE: Record<DepositVerificationStatus, string> = {
  UNVERIFIED_FLOOD_LOSS: "bg-rose-100 text-rose-800",
  TENANT_DECLARED: "bg-amber-100 text-amber-900",
  MUTUALLY_CONFIRMED: "bg-emerald-100 text-emerald-800",
  NEW_CONTRACT_COLLECTED: "bg-sky-100 text-sky-800",
  SETTLED_RETURNED: "bg-slate-200 text-slate-700",
};

export const BUILDING_STRUCTURE_LABEL: Record<BuildingStructureType, string> = {
  CONCRETE: "ตึก/คอนกรีต",
  HALF_WOOD: "ครึ่งตึกครึ่งไม้",
  WOOD: "ไม้",
  WAREHOUSE: "โกดัง/โรงเรือน",
  NONE: "ที่ดินเปล่าไม่มีสิ่งปลูกสร้าง",
};
export const BUILDING_STRUCTURE_BADGE: Record<BuildingStructureType, string> = {
  CONCRETE: "bg-slate-200 text-slate-800",
  HALF_WOOD: "bg-amber-100 text-amber-900",
  WOOD: "bg-orange-100 text-orange-900",
  WAREHOUSE: "bg-stone-200 text-stone-800",
  NONE: "bg-lime-100 text-lime-900",
};

export const LAND_TAX_AUDIT_LABEL: Record<LandTaxAuditStatus, string> = {
  PENDING_REVIEW: "รอตรวจเทียบโฉนด/ทะเบียนบ้าน",
  VERIFIED_MATCH: "ยอดประเมินถูกต้อง",
  DISCREPANCY_APPEALING: "ยอดคลาดเคลื่อน/ยื่นคัดค้าน ม.73",
  PAID_COMPLETED: "ชำระภาษีแล้ว",
};
export const LAND_TAX_AUDIT_BADGE: Record<LandTaxAuditStatus, string> = {
  PENDING_REVIEW: "bg-amber-100 text-amber-900",
  VERIFIED_MATCH: "bg-emerald-100 text-emerald-800",
  DISCREPANCY_APPEALING: "bg-rose-100 text-rose-800",
  PAID_COMPLETED: "bg-slate-200 text-slate-700",
};

export const LEASE_USAGE_LABEL: Record<LeaseUsagePurpose, string> = {
  RESIDENTIAL: "อยู่อาศัย",
  COMMERCIAL: "พาณิชยกรรม",
  LAND_LEASE: "เช่าที่ดิน",
};

export const OCCUPANCY_LABEL: Record<OccupancyStatus, string> = {
  OCCUPIED: "มีผู้เช่า",
  VACANT: "ว่าง",
  CARETAKER_FREE: "ผู้ดูแลอยู่ฟรี",
  MAINTENANCE: "ซ่อมบำรุง",
};

export const WHT_BORNE_LABEL: Record<WhtBorneMode, string> = {
  NONE: "ไม่มีหัก ณ ที่จ่าย",
  DEDUCTED: "ผู้เช่าหักจากค่าเช่า (โอนสุทธิ 95%)",
  TENANT_BEAR_ALL: "ผู้เช่าออกภาษีหัก ณ ที่จ่ายแทนทั้งหมด (โอนเต็ม 100%)",
};

export const CONTRACT_WORKFLOW_LABEL: Record<ContractWorkflowStatus, string> = {
  NONE: "ยังไม่ออกสัญญา",
  DRAFT_REVIEW: "ร่างสัญญารอตรวจ",
  SENT_TO_TENANT: "ส่งผู้เช่าตรวจแล้ว",
  SIGNED_ARCHIVED: "เซ็นเก็บเข้าคลังแล้ว",
};
export const CONTRACT_WORKFLOW_BADGE: Record<ContractWorkflowStatus, string> = {
  NONE: "bg-slate-100 text-slate-700",
  DRAFT_REVIEW: "bg-amber-100 text-amber-900",
  SENT_TO_TENANT: "bg-sky-100 text-sky-800",
  SIGNED_ARCHIVED: "bg-emerald-100 text-emerald-800",
};

export const TENANT_DOC_KIND_LABEL: Record<TenantDocKind, string> = {
  DRAFT_CONTRACT: "ร่างสัญญาเช่า",
  SIGNED_CONTRACT: "สัญญาเช่าที่ลงนามแล้ว",
  REPLACEMENT_ADDENDUM: "บันทึกยืนยันสัญญาทดแทน",
  HANDOVER_CHECKLIST: "ใบส่งมอบทรัพย์สิน",
  OTHER_ATTACHMENT: "เอกสารแนบอื่น",
};

export const LAND_ESTATE_USAGE_LABEL: Record<LandEstateUsageCategory, string> = {
  RUBBER_PLANTATION: "สวนยางพารา",
  RENTAL_PROPERTY: "บ้านเช่า/อาคารให้เช่า",
  COMMERCIAL_SHOP: "ร้านค้า/พาณิชย์",
  VACANT_LAND: "ที่ดินว่างเปล่า",
  RESIDENTIAL: "ที่อยู่อาศัย",
  AGRICULTURAL: "เกษตรกรรม/สวนยาง",
  RESIDENTIAL_MAIN: "บ้านหลังหลัก",
  RESIDENTIAL_OTHER: "บ้านหลังอื่น/ที่อยู่อาศัยอื่น",
  COMMERCIAL_OR_RENTAL: "พาณิชย์หรือให้เช่า",
};

export const PAYMENT_STATUS_LABEL: Record<RentPaymentStatus, string> = {
  UNPAID: "ยังไม่ชำระ",
  PARTIAL: "ชำระบางส่วน",
  PAID: "ชำระครบ",
  WAIVED: "ยกเว้น",
  VOID: "ยกเลิก",
};

export const CORP_KBANK_ACCOUNT_NO = "242-3-42520-5";
export const CORP_KBANK_ACCOUNT_NAME = "บจก.ลิ่มวรวิวัฒน์";
export const CORP_LINE_OA_URL = "https://lin.ee/sgZVzvdh";
export const LIMWONWIWAT_TAX_ID = "0905569008812";
export const LIMWONWIWAT_NAME_TH = "บริษัท ลิ่มวรวิวัฒน์ จำกัด";
export const LEGACY_TRANSITION_ACCOUNT_HINT = "x3041";

export type PropertyActionResult<T> = {
  data: T;
  error: string | null;
  schemaReady: boolean;
};

export type PropLandEstateRow = {
  id: string;
  estate_code: string;
  estate_name_th: string;
  usage_category: LandEstateUsageCategory | string;
  expense_target_workspace: string;
  province: string | null;
  district: string | null;
  subdistrict: string | null;
  local_tax_authority: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  title_deed_no: string | null;
  land_no: string | null;
  survey_page_no: string | null;
  cadastral_sheet: string | null;
  area_rai: number;
  area_ngan: number;
  area_sq_wah: number;
  owner_holder_name: string | null;
  lessor_legal_right_note: string | null;
  appraised_value_baht: number;
  is_individual_owner: boolean;
  vacant_consecutive_years: number;
  deed_front_vault_doc_id: string | null;
  deed_front_storage_path: string | null;
  deed_back_vault_doc_id: string | null;
  deed_back_storage_path: string | null;
  deed_front_signed_url: string | null;
  deed_back_signed_url: string | null;
  deed_front_document: CorporateDocumentRow | null;
  deed_back_document: CorporateDocumentRow | null;
};

export type PropRentalUnitRow = {
  id: string;
  unit_code: string;
  house_no: string;
  unit_name_th: string;
  unit_type: RentalUnitType | string;
  estate_id: string | null;
  zone_label: string | null;
  address: string | null;
  house_reg_code_11: string | null;
  house_reg_office: string | null;
  house_head_name: string | null;
  building_structure_type: BuildingStructureType | string;
  usable_area_sqm: number | null;
  built_year_be: number | null;
  house_book_front_vault_doc_id: string | null;
  house_book_front_storage_path: string | null;
  house_book_head_vault_doc_id: string | null;
  house_book_head_storage_path: string | null;
  standard_monthly_rent: number;
  standard_deposit_months: number;
  occupancy_status: OccupancyStatus | string;
  water_authority: WaterAuthority | string;
  water_meter_no: string | null;
  water_account_no: string | null;
  last_water_reading: number | null;
  water_holder_name: string | null;
  electric_authority: ElectricAuthority | string;
  electric_meter_no: string | null;
  electric_ca_no: string | null;
  last_electric_reading: number | null;
  electric_holder_name: string | null;
  meter_checked_at: string | null;
  notes: string | null;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  house_book_front_signed_url: string | null;
  house_book_head_signed_url: string | null;
  house_book_front_document: CorporateDocumentRow | null;
  house_book_head_document: CorporateDocumentRow | null;
};

export type PropLandTaxAssessmentRow = {
  id: string;
  tax_year_be: number;
  estate_id: string;
  unit_id: string | null;
  pds_doc_no: string | null;
  assessed_usage_by_authority: string | null;
  actual_usage_category: string | null;
  notice_received_date: string | null;
  appeal_deadline_date: string | null;
  payment_due_date: string | null;
  system_estimated_tax: number;
  authority_billed_tax: number;
  final_paid_tax: number;
  tax_payer_party: TaxPayerParty | string;
  audit_status: LandTaxAuditStatus | string;
  pds_notice_vault_doc_id: string | null;
  pds_notice_storage_path: string | null;
  tax_receipt_vault_doc_id: string | null;
  tax_receipt_storage_path: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  pds_notice_signed_url: string | null;
  tax_receipt_signed_url: string | null;
  pds_notice_document: CorporateDocumentRow | null;
  tax_receipt_document: CorporateDocumentRow | null;
  appeal_days_remaining: number | null;
  misclassification_alert: boolean;
};

export type PropTenantRow = {
  id: string;
  tenant_code: string;
  tenant_type: TenantType | string;
  display_name: string;
  legal_full_name: string | null;
  nickname: string | null;
  tax_id_or_citizen_id: string | null;
  vat_branch_code: string;
  phone: string | null;
  line_display_name: string | null;
  line_user_id: string | null;
  id_card_vault_path: string | null;
  kyc_recovery_status: KycRecoveryStatus | string;
  payer_account_hints: string[];
  payer_names: string[];
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  registered_address: string | null;
  birth_date: string | null;
  id_card_expiry_date: string | null;
  is_lifetime_id_card: boolean;
  has_id_card_in_vault: boolean;
};

export type PropLeaseContractRow = {
  id: string;
  contract_no: string;
  unit_id: string;
  tenant_id: string;
  legal_entity_id: string | null;
  receiving_bank_account_id: string | null;
  lease_origin: LeaseOrigin | string;
  lease_usage_purpose: LeaseUsagePurpose | string;
  land_tax_borne_by: LandTaxBorneBy | string;
  contract_status: LeaseContractStatus | string;
  start_date: string | null;
  end_date: string | null;
  corporate_cutover_date: string;
  monthly_rent: number;
  billing_due_day: number;
  vat_mode: LeaseVatMode | string;
  wht_rate_pct: number;
  wht_borne_mode: WhtBorneMode | string;
  late_fee_per_month: number;
  agreed_deposit_amount: number | null;
  deposit_months: number | null;
  deposit_holder_type: DepositHolderType | string;
  deposit_verification_status: DepositVerificationStatus | string;
  deposit_receipt_doc_no: string | null;
  deposit_received_date: string | null;
  deposit_deducted_amount: number;
  deposit_refunded_amount: number;
  deposit_evidence_note: string | null;
  move_in_water_reading: number | null;
  move_in_electric_reading: number | null;
  move_out_water_reading: number | null;
  move_out_electric_reading: number | null;
  stamp_duty_amount: number;
  is_stamp_duty_affixed: boolean;
  contract_vault_doc_id: string | null;
  contract_vault_path: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  contract_signed_url: string | null;
  contract_document: CorporateDocumentRow | null;
  contract_workflow_status: ContractWorkflowStatus | string;
  handover_items_note: string | null;
  expiry_days_remaining: number | null;
};

export type PropTenantDocumentRow = {
  id: string;
  tenant_id: string;
  lease_id: string | null;
  unit_id: string | null;
  vault_doc_id: string | null;
  doc_kind: TenantDocKind | string;
  doc_status: TenantDocStatus | string;
  title: string;
  file_storage_path: string;
  file_mime_type: string;
  file_size_bytes: number | null;
  notes: string | null;
  created_at: string;
  signed_url: string | null;
  corporate_document: CorporateDocumentRow | null;
};

export type PropRentInvoiceRow = {
  id: string;
  invoice_no: string;
  period_ym: string;
  lease_id: string;
  unit_id: string;
  tenant_id: string;
  invoice_date: string;
  due_date: string;
  base_rent_amount: number;
  extra_charge_amount: number;
  extra_charge_note: string | null;
  discount_amount: number;
  gross_amount: number;
  vat_amount: number;
  wht_rate_pct: number;
  expected_wht_amount: number;
  expected_net_transfer: number;
  paid_amount: number;
  payment_status: RentPaymentStatus | string;
  wht_cert_status: WhtCertStatus | string;
  receipt_no: string | null;
  paid_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type PropRentPaymentRow = {
  id: string;
  payment_no: string;
  payment_kind: RentPaymentKind | string;
  invoice_id: string | null;
  lease_id: string | null;
  unit_id: string | null;
  tenant_id: string | null;
  receiving_bank_account_id: string | null;
  receiving_channel_bucket: ReceivingChannelBucket | string;
  transfer_date: string;
  transfer_time: string | null;
  amount_received: number;
  rent_allocated_amount: number;
  deposit_allocated_amount: number;
  wht_deducted_amount: number;
  trans_ref: string | null;
  slip_fingerprint: string | null;
  sender_bank: string | null;
  sender_name: string | null;
  sender_account_hint: string | null;
  payee_name: string | null;
  payee_account: string | null;
  slip_storage_bucket: string;
  slip_storage_path: string | null;
  statement_line_id: string | null;
  recorded_by: string | null;
  notes: string | null;
  created_at: string;
  slip_signed_url: string | null;
};

export type PropStatementLineRow = {
  id: string;
  bank_account_id: string | null;
  bank_code: string;
  account_no: string | null;
  tx_date: string;
  tx_time: string | null;
  description: string | null;
  channel: string | null;
  deposit_amount: number;
  withdrawal_amount: number;
  balance_amount: number | null;
  payer_hint: string | null;
  row_hash: string;
  match_status: StatementMatchStatus | string;
  matched_payment_id: string | null;
  matched_invoice_id: string | null;
  notes: string | null;
  created_at: string;
};

export type PropUnitHoldingExpenseRow = {
  id: string;
  unit_id: string;
  expense_date: string;
  period_ym: string;
  expense_category: UnitHoldingExpenseCategory | string;
  water_amount: number;
  electric_amount: number;
  other_amount: number;
  total_amount: number;
  paid_from_bank_account_id: string | null;
  bill_ref_no: string | null;
  receipt_storage_path: string | null;
  notes: string | null;
  created_at: string;
};

export type PropertyWorkspaceKpis = {
  unitCount: number;
  occupiedCount: number;
  vacantCount: number;
  unpaidInvoiceCount: number;
  unpaidNetAmount: number;
  unverifiedDepositCount: number;
  pendingTaxCount: number;
  unmatchedStatementCount: number;
};

export type PropertyWorkspacePayload = {
  periodYm: string;
  entity: Pick<LegalEntityRow, "id" | "entity_code" | "entity_name_th" | "tax_id" | "head_office_address"> | null;
  bankAccounts: HoldingBankAccountRow[];
  estates: PropLandEstateRow[];
  units: PropRentalUnitRow[];
  assessments: PropLandTaxAssessmentRow[];
  tenants: PropTenantRow[];
  leases: PropLeaseContractRow[];
  invoices: PropRentInvoiceRow[];
  payments: PropRentPaymentRow[];
  statementLines: PropStatementLineRow[];
  holdingExpenses: PropUnitHoldingExpenseRow[];
  tenantDocuments: PropTenantDocumentRow[];
  kpis: PropertyWorkspaceKpis;
};

export type LandEstateUpsertInput = {
  id?: string | null;
  estate_code: string;
  estate_name_th: string;
  usage_category: string;
  province?: string | null;
  district?: string | null;
  subdistrict?: string | null;
  local_tax_authority?: string | null;
  notes?: string | null;
  title_deed_no?: string | null;
  land_no?: string | null;
  survey_page_no?: string | null;
  cadastral_sheet?: string | null;
  area_rai?: number | null;
  area_ngan?: number | null;
  area_sq_wah?: number | null;
  owner_holder_name?: string | null;
  lessor_legal_right_note?: string | null;
  appraised_value_baht?: number | null;
  is_individual_owner?: boolean;
  vacant_consecutive_years?: number | null;
  expense_target_workspace?: string | null;
};

export type RentalUnitUpsertInput = {
  id?: string | null;
  unit_code?: string | null;
  house_no: string;
  unit_name_th?: string | null;
  unit_type?: string | null;
  estate_id?: string | null;
  zone_label?: string | null;
  address?: string | null;
  house_reg_code_11?: string | null;
  house_reg_office?: string | null;
  house_head_name?: string | null;
  building_structure_type?: string | null;
  usable_area_sqm?: number | null;
  built_year_be?: number | null;
  standard_monthly_rent?: number | null;
  standard_deposit_months?: number | null;
  occupancy_status?: string | null;
  water_authority?: string | null;
  water_meter_no?: string | null;
  water_account_no?: string | null;
  last_water_reading?: number | null;
  water_holder_name?: string | null;
  electric_authority?: string | null;
  electric_meter_no?: string | null;
  electric_ca_no?: string | null;
  last_electric_reading?: number | null;
  electric_holder_name?: string | null;
  meter_checked_at?: string | null;
  notes?: string | null;
  sort_order?: number | null;
};

export type LandTaxAssessmentUpsertInput = {
  id?: string | null;
  tax_year_be: number;
  estate_id: string;
  unit_id?: string | null;
  pds_doc_no?: string | null;
  assessed_usage_by_authority?: string | null;
  actual_usage_category?: string | null;
  notice_received_date?: string | null;
  payment_due_date?: string | null;
  authority_billed_tax?: number | null;
  final_paid_tax?: number | null;
  tax_payer_party?: string | null;
  audit_status?: string | null;
  notes?: string | null;
};

export type TenantLeaseUpsertInput = {
  tenant_id?: string | null;
  lease_id?: string | null;
  unit_id: string;
  tenant_code?: string | null;
  tenant_type?: string | null;
  display_name: string;
  legal_full_name?: string | null;
  nickname?: string | null;
  tax_id_or_citizen_id?: string | null;
  phone?: string | null;
  line_display_name?: string | null;
  kyc_recovery_status?: string | null;
  registered_address?: string | null;
  birth_date?: string | null;
  id_card_expiry_date?: string | null;
  is_lifetime_id_card?: boolean;
  has_id_card_in_vault?: boolean;
  contract_no?: string | null;
  lease_origin?: string | null;
  lease_usage_purpose?: string | null;
  land_tax_borne_by?: string | null;
  contract_status?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  monthly_rent?: number | null;
  billing_due_day?: number | null;
  vat_mode?: string | null;
  wht_rate_pct?: number | null;
  wht_borne_mode?: WhtBorneMode | string | null;
  late_fee_per_month?: number | null;
  agreed_deposit_amount?: number | null;
  deposit_months?: number | null;
  deposit_holder_type?: string | null;
  deposit_verification_status?: string | null;
  deposit_evidence_note?: string | null;
  receiving_bank_account_id?: string | null;
  move_in_water_reading?: number | null;
  move_in_electric_reading?: number | null;
  is_stamp_duty_affixed?: boolean;
  tenant_notes?: string | null;
  notes?: string | null;
  contract_workflow_status?: ContractWorkflowStatus | string | null;
  handover_items_note?: string | null;
  electric_authority?: string | null;
  electric_ca_no?: string | null;
  electric_meter_no?: string | null;
  electric_holder_name?: string | null;
  water_authority?: string | null;
  water_account_no?: string | null;
  water_meter_no?: string | null;
  water_holder_name?: string | null;
};

export type LeaseMoveOutSettleInput = {
  lease_id: string;
  deductions: number;
  refunded?: number | null;
  move_out_water_reading?: number | null;
  move_out_electric_reading?: number | null;
  notes?: string | null;
  unpaid_water_amount?: number | null;
  unpaid_electric_amount?: number | null;
  repair_deduction_amount?: number | null;
  record_unpaid_utility_expense?: boolean;
};

export type RentInvoiceAdjustmentInput = {
  invoice_id: string;
  extra_charge_amount?: number | null;
  extra_charge_note?: string | null;
  discount_amount?: number | null;
  notes?: string | null;
};

export type PropertySlipOcrInput = {
  mimeType: string;
  base64Data: string;
};

export type RecordRentOrDepositPaymentInput = {
  payment_kind: RentPaymentKind | string;
  invoice_id?: string | null;
  lease_id?: string | null;
  unit_id?: string | null;
  tenant_id?: string | null;
  receiving_bank_account_id?: string | null;
  receiving_channel_bucket?: string | null;
  transfer_date?: string | null;
  transfer_time?: string | null;
  amount_received: number;
  rent_allocated_amount?: number | null;
  deposit_allocated_amount?: number | null;
  wht_deducted_amount?: number | null;
  trans_ref?: string | null;
  sender_bank?: string | null;
  sender_name?: string | null;
  sender_account?: string | null;
  payee_name?: string | null;
  payee_account?: string | null;
  slip_mime_type?: string | null;
  slip_base64?: string | null;
  notes?: string | null;
};

export type ImportPropKbankStatementInput = {
  fileName: string;
  mimeType?: string | null;
  base64Data: string;
  bank_account_id?: string | null;
  account_no?: string | null;
};

export type MatchPropStatementLineInput = {
  statement_line_id: string;
  invoice_id: string;
};

export type UnitHoldingExpenseUpsertInput = {
  id?: string | null;
  unit_id: string;
  expense_date?: string | null;
  period_ym?: string | null;
  expense_category?: string | null;
  water_amount?: number | null;
  electric_amount?: number | null;
  other_amount?: number | null;
  paid_from_bank_account_id?: string | null;
  bill_ref_no?: string | null;
  notes?: string | null;
};

export type PropertyDeedOcrResult = {
  titleDeedNo: string | null;
  landNo: string | null;
  surveyPageNo: string | null;
  cadastralSheet: string | null;
  areaRai: number | null;
  areaNgan: number | null;
  areaSqWah: number | null;
  province: string | null;
  district: string | null;
  subdistrict: string | null;
  ownerHolderName: string | null;
};

export type PropertyHouseBookOcrResult = {
  houseRegCode11: string | null;
  houseNo: string | null;
  houseRegOffice: string | null;
  address: string | null;
  houseHeadName: string | null;
  builtYearBe: number | null;
};

export type PropertySlipOcrResult = {
  transferDate: string | null;
  transferTime: string | null;
  amount: number | null;
  transRef: string | null;
  senderBank: string | null;
  senderName: string | null;
  senderAccount: string | null;
  payeeName: string | null;
  payeeAccount: string | null;
  memo: string | null;
  rankedInvoiceIds: string[];
};

export type BulkQuickUnitRow = {
  houseNo: string;
  tenantOrLineName: string;
  monthlyRent: number;
  waterMeterNo: string;
  waterAccountNo: string;
  electricMeterNo: string;
  electricCaNo: string;
  houseRegCode11: string;
  zoneLabel: string;
};

export type ParsedKbankStatementRow = {
  txDate: string;
  txTime: string | null;
  description: string;
  channel: string | null;
  depositAmount: number;
  withdrawalAmount: number;
  balanceAmount: number | null;
  payerHint: string;
  rowHash: string;
};

export type RankedInvoiceCandidate = {
  invoiceId: string;
  score: number;
  reasons: string[];
};

export type RentDocumentPrintKind = "LINE_NOTICE" | "RENT_RECEIPT" | "DEPOSIT_RECEIPT" | "REPLACEMENT_ADDENDUM";
