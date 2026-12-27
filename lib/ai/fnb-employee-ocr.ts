import { scanUnifiedBankBookOcr, scanUnifiedThaiIdCardOcr } from "@/lib/system/iam/kyc-ocr";
import type { FnbBankBookOcr, FnbIdCardOcr } from "@/types/fnb-onboarding";

export async function extractThaiIdCardOcr(base64: string): Promise<FnbIdCardOcr> {
  const scanned = await scanUnifiedThaiIdCardOcr(base64);
  return {
    national_id: scanned.national_id,
    title_th: scanned.title_th,
    first_name_th: scanned.first_name_th,
    last_name_th: scanned.last_name_th,
    first_name_en: scanned.first_name_en,
    last_name_en: scanned.last_name_en,
    suggested_username: scanned.suggested_username,
    birth_date: scanned.birth_date,
    id_card_expiry_date: scanned.id_card_expiry_date,
    is_lifetime_id_card: scanned.is_lifetime_id_card,
    registered_address: scanned.registered_address,
    checksum_ok: scanned.checksum_ok,
  };
}

export async function extractBankBookOcr(base64: string, idFullName: string): Promise<FnbBankBookOcr> {
  return scanUnifiedBankBookOcr(base64, idFullName);
}
