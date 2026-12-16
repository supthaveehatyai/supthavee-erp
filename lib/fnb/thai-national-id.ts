export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

/** Thai national ID Modulo-11. The 13th digit is the check digit. */
export function thaiNationalIdChecksumOk(value: string): boolean {
  const digits = digitsOnly(value);
  if (!/^\d{13}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) sum += Number(digits[index]) * (13 - index);
  const check = (11 - (sum % 11)) % 10;
  return check === Number(digits[12]);
}

export function stripEnglishHonorific(value: string): string {
  return String(value ?? "")
    .trim()
    .replace(/^(?:(?:miss|mrs|mr|ms|master|mstr|mister|dr|prof)(?:\.\s*|\s+))+/i, "")
    .replace(/^(?:Miss|Mrs|Mr|Ms|Master)(?=[A-Z][a-z])/, "")
    .trim();
}

export function stripThaiHonorific(value: string): string {
  return String(value ?? "")
    .trim()
    .replace(/^(?:นางสาว\s*|น\.ส\.\s*|ด\.ช\.\s*|ด\.ญ\.\s*|(?:นาย|นาง|เด็กชาย|เด็กหญิง)\s+)/, "")
    .trim();
}

export function sanitizeStaffUsername(value: string): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 32);
}

export function staffUsernameBase(firstNameEn: string, lastNameEn: string): string {
  const cleanFirst = stripEnglishHonorific(firstNameEn);
  const cleanLast = stripEnglishHonorific(lastNameEn);
  const first = cleanFirst.toLowerCase().replace(/[^a-z]/g, "");
  const last = cleanLast.toLowerCase().replace(/[^a-z]/g, "").slice(0, 3);
  if (!first || !last) return "";
  return `${first}.${last}`;
}

export function loosePersonName(value: string): string {
  return value
    .toLowerCase()
    .replace(/นาย|นางสาว|นาง|เด็กชาย|เด็กหญิง|mr\.?|mrs\.?|ms\.?|miss/gi, "")
    .replace(/[^a-z0-9ก-๙]/gi, "");
}

export function bankNameMatchesId(accountName: string, idName: string): boolean {
  const left = loosePersonName(accountName);
  const right = loosePersonName(idName);
  if (!left || !right) return true;
  return left.includes(right) || right.includes(left);
}
