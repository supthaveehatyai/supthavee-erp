/**
 * Shared IAM / KYC types and pure helpers used by every workspace.
 * Keep this file free of "use server" and server-only imports.
 */

import type { WorkspaceKey } from "@/types/holding";

export type HrKycDocKind = "idcard" | "bankbook";

export type UnifiedKycIdCardOcrResult = {
  national_id: string;
  title_th: string;
  first_name_th: string;
  last_name_th: string;
  full_name_th: string;
  first_name_en: string;
  last_name_en: string;
  suggested_username: string;
  birth_date: string;
  id_card_expiry_date: string;
  is_lifetime_id_card: boolean;
  registered_address: string;
  checksum_ok: boolean;
};

export type UnifiedKycBankBookOcrResult = {
  bank_code: string;
  bank_name: string;
  account_no: string;
  bank_account_name: string;
  name_matches_id: boolean;
  warning: string | null;
};

export type HrKycVaultPreview = {
  url: string;
  kind: HrKycDocKind;
  subjectName: string;
  legalEntityNameTh: string;
  defaultWatermarkText: string;
  viewerName: string;
  openedAtLabel: string;
};

export const WORKSPACE_INTERNAL_EMAIL_DOMAIN = {
  supthavee: "supthavee.local",
  fnb: {
    CHATORN: "chatorn.local",
    LUCKY_CUP: "luckycup.local",
  },
  agri: "limagri.local",
  prop: "limprop.local",
  holding: "limholding.local",
} as const;

export function defaultKycWatermarkForWorkspace(workspace: WorkspaceKey): string {
  if (workspace === "supthavee") {
    return "สำเนาถูกต้อง ใช้เฉพาะงานบุคคล ประกันสังคม และภาษีอากร บจก. ทรัพย์ทวี หาดใหญ่ เท่านั้น";
  }
  if (workspace === "fnb") {
    return "สำเนาถูกต้อง ใช้เฉพาะงานบุคคล ประกันสังคม และภาษีอากร บจก. จัสมิน พลัส จำกัด เท่านั้น";
  }
  return "สำเนาถูกต้อง ใช้เฉพาะงานบุคคล ประกันสังคม และภาษีอากร บจก. ลิ่มวรวิวัฒน์ จำกัด เท่านั้น";
}

export function legalEntityNameThForWorkspace(workspace: WorkspaceKey): string {
  if (workspace === "supthavee") return "บจก. ทรัพย์ทวี หาดใหญ่";
  if (workspace === "fnb") return "บจก. จัสมิน พลัส จำกัด";
  return "บจก. ลิ่มวรวิวัฒน์ จำกัด";
}

export function maskThaiNationalId(raw: string | null | undefined): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length !== 13) return "";
  return `${digits[0]}-${digits.slice(1, 5)}-xxxxx-${digits.slice(10, 12)}-${digits[12]}`;
}
