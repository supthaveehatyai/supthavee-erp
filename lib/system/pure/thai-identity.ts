export {
  bankNameMatchesId,
  digitsOnly,
  loosePersonName,
  sanitizeStaffUsername,
  staffUsernameBase,
  stripEnglishHonorific,
  stripThaiHonorific,
  thaiNationalIdChecksumOk,
} from "@/lib/fnb/thai-national-id";

import { digitsOnly, thaiNationalIdChecksumOk } from "@/lib/fnb/thai-national-id";

export function isValidThaiTaxId13(value: string): boolean {
  return digitsOnly(value).length === 13 && thaiNationalIdChecksumOk(value);
}

const VENDOR_PREFIXES = [
  "ห้างหุ้นส่วนจำกัด",
  "จำกัด (มหาชน)",
  "บริษัท",
  "บจก.",
  "บจ.",
  "หจก.",
  "ร้าน",
  "จำกัด",
];

export function normalizeThaiVendorKeyword(name: string): string {
  let value = name.normalize("NFC");
  for (const word of VENDOR_PREFIXES) value = value.split(word).join("");
  return value.replace(/[\s.·]+/g, "").toLocaleLowerCase("th");
}
