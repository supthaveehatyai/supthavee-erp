export type FnbOnboardingMode = "NEW_HIRE" | "UPDATE_PROFILE" | "UPLOAD_BANK_LATER";
export type FnbRehireEligibility = "ELIGIBLE" | "CONDITIONAL" | "BLACKLISTED";

export type FnbIdCardOcr = {
  national_id: string;
  title_th: string;
  first_name_th: string;
  last_name_th: string;
  first_name_en: string;
  last_name_en: string;
  suggested_username: string;
  birth_date: string;
  id_card_expiry_date: string;
  is_lifetime_id_card: boolean;
  registered_address: string;
  checksum_ok: boolean;
};

export type FnbBankBookOcr = {
  bank_code: string;
  bank_name: string;
  account_no: string;
  bank_account_name: string;
  name_matches_id: boolean;
  warning: string | null;
};

export type FnbIdentityMatch = {
  id: string;
  full_name: string;
  nickname: string;
  username: string;
  brand_code: string;
  employment_status: string;
  rehire_eligibility: string;
  hire_cycle_count: number;
  resignation_reason_note: string;
  source: "fnb" | "public";
};

export type FnbIdentityCheck = {
  checksum_ok: boolean;
  same_brand_active: FnbIdentityMatch | null;
  same_brand_former: FnbIdentityMatch | null;
  cross_brand: FnbIdentityMatch[];
};

export type FnbOnboardingLinkCard = {
  id: string;
  token: string;
  claim_code: string;
  link_mode: FnbOnboardingMode;
  brand_code: string;
  status: string;
  expires_at: string;
  line_user_id: string | null;
  line_display_name: string | null;
  oa_basic_id: string | null;
  deep_link: string;
  qr_data_url: string | null;
  form_url: string;
  form_qr_data_url: string | null;
  oa_bot_ready: boolean;
  default_branch_code: string | null;
};

export type FnbOaKnownUser = {
  line_user_id: string;
  display_name: string;
  last_message_preview: string;
  source_label?: string;
};

export type FnbOaChannelStatus = {
  channel_code: string;
  oa_basic_id: string | null;
  has_access_token: boolean;
  has_secret: boolean;
  webhook_url: string;
};

export type FnbOnboardingQueueItem = {
  id: string;
  token: string;
  link_mode: string;
  brand_code: string;
  claim_code: string;
  target_employee_id: string | null;
  default_branch_code: string | null;
  submitted_at: string;
  payload: Record<string, unknown>;
};

export type FnbVaultPreview = {
  url: string;
  watermark: string;
  viewer_name: string;
  opened_at: string;
};

export const FNB_REHIRE_LABEL: Record<FnbRehireEligibility, string> = {
  ELIGIBLE: "🟢 รับกลับได้ปกติ",
  CONDITIONAL: "🟡 ออกกะทันหันไม่แจ้งล่วงหน้า",
  BLACKLISTED: "🔴 ห้ามรับกลับ-ติด Blacklist",
};

export const FNB_ONBOARDING_ENTITY_WATERMARK = {
  LUCKY_CUP: "ใช้สำหรับงานบุคคล บจก. จัสมิน พลัส จำกัด เท่านั้น",
  CHATORN: "ใช้สำหรับงานบุคคล บจก. ลิ่มวรวิวัฒน์ จำกัด เท่านั้น",
} as const;
