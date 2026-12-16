import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";
import { bankNameMatchesId, staffUsernameBase, stripEnglishHonorific, stripThaiHonorific, thaiNationalIdChecksumOk } from "@/lib/fnb/thai-national-id";
import type { FnbBankBookOcr, FnbIdCardOcr } from "@/types/fnb-onboarding";

const ID_PROMPT = `อ่านบัตรประจำตัวประชาชนไทยจากรูป ตอบเป็น JSON เท่านั้น ห้ามใส่ศาสนาและหมู่โลหิต
{
  "national_id": "เลข 13 หลักไม่มีขีด",
  "title_th": "",
  "first_name_th": "",
  "last_name_th": "",
  "first_name_en": "",
  "last_name_en": "",
  "birth_date": "YYYY-MM-DD ค.ศ.",
  "id_card_expiry_date": "YYYY-MM-DD หรือว่างถ้าตลอดชีพ",
  "is_lifetime_id_card": false,
  "registered_address": ""
}
"first_name_th" และ "first_name_en" ต้องเป็นชื่อตัวล้วน ห้ามใส่คำนำหน้าชื่อ (นาย, นาง, นางสาว, น.ส., Mr., Mrs., Miss, Ms., Master) ปนเข้ามาเด็ดขาด
ถ้าวันเกิดเป็น พ.ศ. ให้แปลงเป็น ค.ศ. ก่อนตอบ ถ้าอ่านไม่ได้ให้ใส่สตริงว่าง`;

const BANK_PROMPT = `อ่านหน้าสมุดบัญชีธนาคารไทยจากรูป ตอบเป็น JSON เท่านั้น
{
  "bank_code": "รหัสธนาคาร 3 หลักถ้ามี",
  "bank_name": "",
  "account_no": "เลขบัญชีไม่เว้นวรรค",
  "bank_account_name": ""
}
ถ้าอ่านไม่ได้ให้ใส่สตริงว่าง`;

function jsonObject(text: string): Record<string, unknown> {
  const cleaned = text.replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end < start) return {};
  return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function isoDate(value: unknown): string {
  const raw = text(value);
  if (!raw) return "";
  const thai = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (thai) {
    let year = Number(thai[3]);
    if (year > 2400) year -= 543;
    return `${year}-${thai[2].padStart(2, "0")}-${thai[1].padStart(2, "0")}`;
  }
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!iso) return "";
  let year = Number(iso[1]);
  if (year > 2400) year -= 543;
  return `${year}-${iso[2]}-${iso[3]}`;
}

async function readImage(base64: string, prompt: string): Promise<Record<string, unknown>> {
  const mimeType = base64.startsWith("data:image/png") ? "image/png" : base64.startsWith("data:image/webp") ? "image/webp" : "image/jpeg";
  const generated = await runUnifiedOcrGenerate({
    fastOcr: true,
    parts: [
      { text: prompt },
      { inlineData: { mimeType, data: base64.replace(/^data:[^;]+;base64,/i, "").replace(/\s/g, "") } },
    ],
  });
  return jsonObject(generated.text);
}

export async function extractThaiIdCardOcr(base64: string): Promise<FnbIdCardOcr> {
  const body = await readImage(base64, ID_PROMPT);
  const firstTh = stripThaiHonorific(text(body.first_name_th));
  const lastTh = text(body.last_name_th);
  const firstEn = stripEnglishHonorific(text(body.first_name_en));
  const lastEn = stripEnglishHonorific(text(body.last_name_en));
  const nationalId = text(body.national_id).replace(/\D/g, "");
  return {
    national_id: nationalId,
    title_th: text(body.title_th),
    first_name_th: firstTh,
    last_name_th: lastTh,
    first_name_en: firstEn,
    last_name_en: lastEn,
    suggested_username: staffUsernameBase(firstEn, lastEn),
    birth_date: isoDate(body.birth_date),
    id_card_expiry_date: body.is_lifetime_id_card === true ? "" : isoDate(body.id_card_expiry_date),
    is_lifetime_id_card: body.is_lifetime_id_card === true,
    registered_address: text(body.registered_address),
    checksum_ok: thaiNationalIdChecksumOk(nationalId),
  };
}

export async function extractBankBookOcr(base64: string, idFullName: string): Promise<FnbBankBookOcr> {
  const body = await readImage(base64, BANK_PROMPT);
  const accountName = text(body.bank_account_name);
  const matches = bankNameMatchesId(accountName, idFullName);
  return {
    bank_code: text(body.bank_code),
    bank_name: text(body.bank_name),
    account_no: text(body.account_no).replace(/\s/g, ""),
    bank_account_name: accountName,
    name_matches_id: matches,
    warning: matches || !accountName || !idFullName ? null : "⚠️ ชื่อบัญชีไม่ตรงกับบัตรประชาชน",
  };
}
