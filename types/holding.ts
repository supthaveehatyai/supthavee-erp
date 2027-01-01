import type { FnbGuardrailPermissions, FnbModulePermissions } from "@/types/fnb";

export type WorkspaceKey = "supthavee" | "fnb" | "agri" | "prop" | "holding";

export const SUPER_ADMIN_FULL_NAME = "ณัฐวัฒน์ ลิ่มวรวิวัฒน์";

export const SUPER_ADMIN_EMAIL = "nuttawat.lim@gmail.com";

export type WorkspaceRole =
  | "SUPER_ADMIN"
  | "SUPTHAVEE_STAFF"
  | "SUPTHAVEE_HR"
  | "FNB_STORE_STAFF"
  | "FNB_BRANCH_MANAGER"
  | "FNB_ACCOUNTANT"
  | "FNB_HR"
  | "FNB_HR_ACCOUNTANT"
  | "FNB_EXECUTIVE"
  | "PROP_MANAGER"
  | "AGRI_MANAGER"
  | `FNB_${string}`;

export type UserAccessContext = {
  userId: string;
  email: string;
  username: string;
  fullName: string;
  displayActorName: string;
  roleCode: string;
  isActive: boolean;
  mustChangePin: boolean;
  isSuperAdmin: boolean;
  primaryWorkspace: WorkspaceKey;
  workspaceRole: WorkspaceRole;
  allowedWorkspaces: WorkspaceKey[];
  assignedBrandCode: "LUCKY_CUP" | "CHATORN" | null;
  allowedBranchCodes: string[];
  canViewFnbReports: boolean;
  canViewCostPrice: boolean;
  isHrManager: boolean;
  hrAllowedWorkspaces: WorkspaceKey[];
  hrAllowedEntityIds: string[];
  hrAllowedBrandCodes: Array<"LUCKY_CUP" | "CHATORN">;
  hrCanPreparePayroll: boolean;
  hrCanViewExecPrivatePay: boolean;
  fnbModulePermissions: FnbModulePermissions;
  fnbGuardrailPermissions: FnbGuardrailPermissions;
};

export type FnbStaffDraft = {
  userId?: string;
  fullName: string;
  staffNickname: string;
  email: string;
  pin?: string;
  brandCode: "LUCKY_CUP" | "CHATORN";
  workspaceRole: "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER" | "FNB_ACCOUNTANT";
  branchCodes: string[];
};

export type FnbStaffAccountRow = {
  userId: string;
  email: string;
  fullName: string;
  staffNickname: string;
  workspaceRole: string;
  brandCode: string | null;
  branchCodes: string[];
  isActive: boolean;
};

export const HOLDING_WORKSPACE_PREFIXES = [
  "/holding",
  "/fnb",
  "/property",
  "/plantation",
] as const;

export const VAULT_DOC_CATEGORIES = [
  "DBD_CERT",
  "VAT_PP20",
  "BANK_BOOK",
  "DIRECTOR_ID",
  "CONTRACT_LICENSE",
  "LAND_DEED",
  "TAX_FINANCE",
  "OTHER",
] as const;

export type VaultDocCategory = (typeof VAULT_DOC_CATEGORIES)[number];

export const VAULT_DOC_CATEGORY_LABEL: Record<VaultDocCategory, string> = {
  DBD_CERT: "หนังสือรับรอง DBD",
  VAT_PP20: "ภ.พ.20",
  BANK_BOOK: "หน้าสมุดบัญชี",
  DIRECTOR_ID: "สำเนาบัตรกรรมการ/ทะเบียนบ้าน",
  CONTRACT_LICENSE: "สัญญาเช่า/ใบอนุญาต",
  LAND_DEED: "สำเนาโฉนด/ภ.ด.ส.",
  TAX_FINANCE: "ภาษี/งบการเงิน",
  OTHER: "อื่นๆ",
};

export type CorporateDocumentListFilter = {
  legalEntityId?: string | null;
  docCategory?: VaultDocCategory | null;
};

export type WorkspaceTheme = {
  key: WorkspaceKey;
  label: string;
  subtitle: string;
  badge: string;
  shellClass: string;
  badgeTextClass: string;
  softTextClass: string;
  activeLinkClass: string;
  headerTitle: string;
  headerSubtitle: string;
  href: string;
};

export const WORKSPACE_THEMES: Record<WorkspaceKey, WorkspaceTheme> = {
  supthavee: {
    key: "supthavee",
    label: "ทรัพย์ทวี",
    subtitle: "เสื้อผ้า บจก.ทรัพย์ทวี หาดใหญ่",
    badge: "ST",
    shellClass: "bg-blue-700",
    badgeTextClass: "text-blue-700",
    softTextClass: "text-blue-200",
    activeLinkClass: "bg-white text-blue-700",
    headerTitle: "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด",
    headerSubtitle: "ระบบบริหารจัดการทรัพยากรองค์กร",
    href: "/dashboard",
  },
  fnb: {
    key: "fnb",
    label: "เครื่องดื่ม",
    subtitle: "Lucky Cup & ชาทร",
    badge: "FB",
    shellClass: "bg-red-700",
    badgeTextClass: "text-red-700",
    softTextClass: "text-red-100",
    activeLinkClass: "bg-white text-red-700",
    headerTitle: "ธุรกิจเครื่องดื่ม",
    headerSubtitle: "Lucky Cup และ ชาทรตะโหมด",
    href: "/fnb",
  },
  agri: {
    key: "agri",
    label: "เกษตรสวนยาง",
    subtitle: "สงขลา และ สกลนคร",
    badge: "AG",
    shellClass: "bg-emerald-800",
    badgeTextClass: "text-emerald-800",
    softTextClass: "text-emerald-100",
    activeLinkClass: "bg-white text-emerald-800",
    headerTitle: "ธุรกิจเกษตรสวนยางพารา",
    headerSubtitle: "โซนสงขลา และสกลนคร",
    href: "/plantation",
  },
  prop: {
    key: "prop",
    label: "บ้านเช่า/ที่ดิน",
    subtitle: "เช่าและภาษีที่ดิน",
    badge: "PR",
    shellClass: "bg-amber-950",
    badgeTextClass: "text-amber-950",
    softTextClass: "text-amber-100",
    activeLinkClass: "bg-white text-amber-950",
    headerTitle: "บ้านเช่า ที่ดินเช่า และภาษีที่ดิน",
    headerSubtitle: "สงขลา และกรุงเทพฯ",
    href: "/property",
  },
  holding: {
    key: "holding",
    label: "ศูนย์โฮลดิ้ง",
    subtitle: "คลังเอกสารบริษัท",
    badge: "HD",
    shellClass: "bg-slate-900",
    badgeTextClass: "text-slate-900",
    softTextClass: "text-slate-300",
    activeLinkClass: "bg-white text-slate-900",
    headerTitle: "ศูนย์ผู้บริหารและคลังเอกสารบริษัท",
    headerSubtitle: "สิทธิ์ข้ามบริษัทและสมุดบัญชีทุกธุรกิจ",
    href: "/holding",
  },
};

export type LegalEntityRow = {
  id: string;
  entity_code: string;
  entity_type: string | null;
  entity_name_th: string;
  entity_name_en: string | null;
  tax_id: string | null;
  vat_status: string | null;
  pp30_filing_mode: string | null;
  vat_effective_date: string | null;
  registered_capital: number | null;
  incorporation_date: string | null;
  head_office_address: string | null;
  vat_branch_code?: string | null;
  phone?: string | null;
  email?: string | null;
  logo_url?: string | null;
  google_maps_url?: string | null;
  map_image_url?: string | null;
  map_image_storage_path?: string | null;
  landmark_note?: string | null;
  line_aliases?: string[];
  is_hours_published: boolean;
  storefront_hours_json: Record<string, unknown>;
  last_order_before_close_min: number | null;
  holiday_override_start: string | null;
  holiday_override_end: string | null;
  holiday_override_mode: "CLOSED" | "CUSTOM_HOURS" | null;
  holiday_override_open: string | null;
  holiday_override_close: string | null;
  holiday_override_note: string | null;
  lineman_url: string | null;
  grabfood_url: string | null;
  signatory_condition: string | null;
  governance_notes: string | null;
  primary_workspace: WorkspaceKey | null;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type HoldingBranchProfileRow = {
  branch_code: string;
  brand_code: "LUCKY_CUP" | "CHATORN" | string;
  branch_name_th: string;
  legal_entity_id: string;
  business_unit_code: string;
  vat_branch_code: string;
  tax_billing_mode: "BRANCH_OWN" | "HEAD_OFFICE";
  tax_invoice_address_override: string | null;
  branch_status: string;
  is_active: boolean;
  address: string | null;
  phone: string | null;
  landmark_note: string | null;
  google_maps_url: string | null;
  map_image_url: string | null;
  map_image_storage_path: string | null;
  line_aliases: string[];
  opening_time: string | null;
  closing_time: string | null;
  sort_order: number;
  is_hours_published: boolean;
  storefront_hours_json: Record<string, unknown>;
  last_order_before_close_min: number | null;
  holiday_override_start: string | null;
  holiday_override_end: string | null;
  holiday_override_mode: "CLOSED" | "CUSTOM_HOURS" | null;
  holiday_override_open: string | null;
  holiday_override_close: string | null;
  holiday_override_note: string | null;
  lineman_url: string | null;
  grabfood_url: string | null;
  target_open_date: string | null;
  roster_free_checkin_enabled?: boolean;
  gps_checkin_enabled?: boolean;
  gps_latitude?: number | null;
  gps_longitude?: number | null;
  gps_radius_meters?: number;
  require_checkin_photo?: boolean;
  shift_1_start?: string | null;
  shift_1_end?: string | null;
  shift_2_start?: string | null;
  shift_2_end?: string | null;
};

export type BusinessUnitRow = {
  bu_code: string;
  workspace_key: WorkspaceKey;
  bu_name_th: string;
  default_legal_entity_id: string | null;
  vat_treatment: string | null;
  theme_color_hex: string | null;
  is_active: boolean;
  sort_order: number;
  created_at: string;
};

export type HoldingBankAccountRow = {
  id: string;
  legal_entity_id: string | null;
  business_unit_code: string | null;
  workspace_key: WorkspaceKey;
  branch_code: string | null;
  bank_code: string | null;
  bank_name: string;
  account_no: string;
  account_name: string;
  branch_name: string | null;
  qr_image_url: string | null;
  qr_storage_path: string | null;
  qr_label: string | null;
  is_qr_customer_visible: boolean;
  promptpay_id: string | null;
  payment_instruction: string | null;
  effective_from: string | null;
  effective_to: string | null;
  is_default_receiving: boolean;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type HoldingBankQrSettingsInput = {
  id: string;
  qr_label: string | null;
  payment_instruction: string | null;
  is_qr_customer_visible: boolean;
};

export type SignedDocumentLink = {
  url: string | null;
  downloadFileName: string | null;
};

export type CorporateDocumentRow = {
  id: string;
  legal_entity_id: string | null;
  entity_name: string | null;
  workspace_key: WorkspaceKey;
  doc_category: VaultDocCategory;
  title: string;
  doc_ref_no: string | null;
  issue_date: string | null;
  expiry_date: string | null;
  file_storage_path: string;
  file_mime_type: string | null;
  file_size_bytes: number | null;
  tags: string[];
  notes: string | null;
  uploaded_by: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
};

export type FnbBranchRow = {
  id: string;
  branch_code: string;
  branch_name: string;
  brand_code: string;
  brand_name: string | null;
  is_active: boolean;
  countdown_until: string | null;
};

export type LineChannelRow = {
  channel_code: string;
  workspace_key: WorkspaceKey;
  channel_name?: string;
  is_cross_business_hub?: boolean;
  oa_basic_id: string | null;
  channel_secret: string | null;
  channel_access_token: string | null;
  liff_id: string | null;
  default_bank_account_id: string | null;
  is_active: boolean;
};

export type LineOaCommandRow = {
  id: string;
  channel_code: string;
  workspace_key: WorkspaceKey;
  command_key: string;
  aliases: string[];
  display_syntax: string;
  badge_label: string;
  badge_tone: string;
  audience_scope: "PUBLIC_SAFE" | "INTERNAL_ONLY";
  handler_type: "SYSTEM_BUILTIN" | "CUSTOM_REPLY";
  system_handler_code: string | null;
  description_th: string;
  example_chips: string[];
  reply_mode: "TEXT" | "IMAGE_TEXT" | "FLEX_LINK";
  reply_text: string | null;
  reply_image_url: string | null;
  reply_link_url: string | null;
  reply_link_label: string | null;
  sort_order: number;
  is_active: boolean;
};

export type LineGroupRoutingRow = {
  id: string;
  channel_code: string;
  group_id: string;
  group_label: string;
  is_internal_authorized: boolean;
  default_workspace_key: WorkspaceKey;
  default_legal_entity_id: string | null;
  default_branch_code: string | null;
  allow_slip_to_draft: boolean;
  notes: string | null;
  allow_chat_translate?: boolean;
  auto_translate_enabled?: boolean;
};

export type LinePaymentSlipDraftRow = {
  id: string;
  draft_no: string;
  channel_code: string | null;
  workspace_key: string;
  legal_entity_id: string | null;
  entity_code: string | null;
  target_doc_kind: "PURCHASE" | "EXPENSE";
  branch_code: string | null;
  source_group_id: string | null;
  sender_line_user_id: string | null;
  sender_display_name: string | null;
  raw_command_text: string | null;
  vendor_hint: string | null;
  matched_contact_id: string | null;
  matched_vendor_name: string | null;
  transfer_date: string | null;
  transfer_time: string | null;
  slip_amount: number | null;
  trans_ref: string | null;
  sender_bank: string | null;
  payee_name: string | null;
  payee_account: string | null;
  slip_memo: string | null;
  slip_storage_bucket: string | null;
  slip_storage_paths: string[];
  slip_image_urls: string[];
  preview_urls?: string[];
  drive_sync_status: "SYNCED" | "PENDING_CONFIG" | "FAILED" | null;
  drive_file_id: string | null;
  drive_file_url: string | null;
  drive_file_name: string | null;
  drive_folder_path: string | null;
  drive_last_error: string | null;
  status: "DRAFT_PENDING_BILL" | "COMPLETED" | "CANCELLED";
  linked_document_id: string | null;
  linked_doc_no: string | null;
  notes: string | null;
  created_at: string | null;
};

export type HoldingBusinessPartnerRow = {
  id: string;
  partner_code: string;
  partner_name_th: string;
  nickname: string | null;
  entity_type: "CORPORATE" | "INDIVIDUAL";
  tax_id: string | null;
  vat_branch_code: string | null;
  vendor_tax_tier: "CORP_VAT" | "INDIVIDUAL_ID_1_2" | "INTERNAL_NO_ID_1_3";
  default_wht_rate: number;
  partner_roles: string[];
  allowed_workspaces: WorkspaceKey[];
  default_legal_entity_id: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  line_target_id: string | null;
  id_card_vault_path: string | null;
  id_card_preview_url?: string | null;
  uses_temporary_bill: boolean;
  notes: string | null;
  is_active: boolean;
  updated_at: string | null;
  bank_accounts?: HoldingPartnerBankAccountRow[];
};

export type HoldingPartnerBankAccountRow = {
  id: string;
  partner_id: string;
  bank_code: string | null;
  bank_name: string;
  account_no: string;
  account_name: string;
  promptpay_id: string | null;
  is_default: boolean;
  is_active: boolean;
  notes: string | null;
};

export type GoogleDriveEntityFolderMap = {
  JASMINE_PLUS: string;
  SUPTHAVEE: string;
  LIMWONWIWAT: string;
};

export type GoogleDriveFnbBranchFolderMap = {
  "LC-HDY": string;
  "LC-PSU": string;
  "CT-KLN": string;
  "CT-BNP": string;
  "CT-NMM": string;
  UNSPECIFIED: string;
};

export type GoogleDriveArchiverConfig = {
  integration_key: "GOOGLE_DRIVE_SLIP_ARCHIVER";
  webapp_url: string;
  shared_secret: string;
  root_folder_name: string;
  month_folder_format: "YYYY_MM" | "YYYY-MM";
  file_naming_mode: "JUANG_CLEAN" | "FULL_AUDIT";
  entity_folder_ids: GoogleDriveEntityFolderMap;
  fnb_branch_folder_names: GoogleDriveFnbBranchFolderMap;
  supthavee_month_folder_format?: "YYYYMM" | "YYYY_MM" | "YYYY-MM";
  supthavee_pay_subfolder_name?: string;
  updated_at: string | null;
};

export type LiffRegistrationRow = {
  id: string;
  line_user_id: string;
  display_name: string | null;
  channel_code: string;
  workspace_key: WorkspaceKey | null;
  status: string;
  assigned_brand_code: string | null;
  branch_code: string | null;
  staff_nickname: string | null;
  is_active: boolean;
  created_at: string;
};

export type HoldingBackupLogRow = {
  id: string;
  backupScope: string;
  brandCode: string;
  periodYear: number | null;
  periodMonth: number | null;
  fileName: string;
  includedPhotos: boolean;
  rowCounts: Record<string, number>;
  triggeredByName: string;
  notes: string;
  createdAt: string;
  checksumSha256?: string | null;
  legalEntityId?: string | null;
};

export type HoldingActionResult<T> = {
  data: T;
  error: string | null;
  schemaReady: boolean;
};
