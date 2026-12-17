import "server-only";

import { extractBankBookOcr, extractThaiIdCardOcr } from "@/lib/ai/fnb-employee-ocr";
import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";

export type TransferSlipOcr = {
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
};

const PROMPT = [
  "อ่านสลิปโอนเงินไทย ตอบเป็น JSON เท่านั้น",
  '{"transferDate":"YYYY-MM-DD","transferTime":"HH:mm","amount":0,"transRef":"","senderBank":"","senderName":"","senderAccount":"","payeeName":"","payeeAccount":"","memo":""}',
  "senderAccount คือเลขบัญชีผู้โอนด้านบน (From/จาก) ให้คงตัว x หรือตัวเลขตามที่เห็น เช่น xxx-x-x6019-x",
  "ถ้าปีเป็น พ.ศ. ให้แปลงเป็น ค.ศ. ถ้าอ่านไม่ได้ให้ใส่ null",
].join("\n");

function textOf(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  return raw || null;
}

function toCeDate(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "null") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (iso) {
    const year = Number(iso[1]) > 2400 ? Number(iso[1]) - 543 : Number(iso[1]);
    return `${year}-${iso[2]}-${iso[3]}`;
  }
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/.exec(raw);
  if (!dmy) return null;
  let year = Number(dmy[3]);
  if (year < 100) year += year >= 70 ? 1900 : 2000;
  if (year > 2400) year -= 543;
  return `${year}-${String(dmy[2]).padStart(2, "0")}-${String(dmy[1]).padStart(2, "0")}`;
}

function toAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value * 100) / 100;
  const raw = String(value ?? "").replace(/[^\d.]/g, "");
  const amount = Number(raw);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
}

function parseSlip(text: string): TransferSlipOcr {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const slice = start >= 0 && end > start ? text.slice(start, end + 1) : "{}";
  let row: Record<string, unknown> = {};
  try {
    row = JSON.parse(slice) as Record<string, unknown>;
  } catch {
    row = {};
  }
  const time = textOf(row.transferTime);
  return {
    transferDate: toCeDate(row.transferDate),
    transferTime: time && /^\d{1,2}:\d{2}/.test(time) ? time.slice(0, 5).padStart(5, "0") : null,
    amount: toAmount(row.amount),
    transRef: textOf(row.transRef),
    senderBank: textOf(row.senderBank),
    senderName: textOf(row.senderName),
    senderAccount: textOf(row.senderAccount),
    payeeName: textOf(row.payeeName),
    payeeAccount: textOf(row.payeeAccount),
    memo: textOf(row.memo),
  };
}

export async function runSystemTransferSlipOcr(input: {
  mimeType: string;
  base64Data: string;
}): Promise<TransferSlipOcr> {
  const result = await runUnifiedOcrGenerate({
    fastOcr: true,
    parts: [
      { text: PROMPT },
      { inlineData: { mimeType: input.mimeType || "image/jpeg", data: input.base64Data } },
    ],
  });
  return parseSlip(result.text || "");
}

const TAX_BILL_PROMPT = [
  "อ่านหัวบิลใบกำกับภาษีซื้อหรือบิลค่าน้ำค่าไฟของไทย ตอบเป็น JSON เท่านั้น",
  '{"vendorName":"","vendorTaxId":"","invoiceNo":"","invoiceDate":"YYYY-MM-DD","preVatAmount":0,"vatAmount":0,"grandTotal":0}',
  "ถ้าปีเป็น พ.ศ. ให้แปลงเป็น ค.ศ. ถ้าอ่านไม่ได้ให้ใส่ null",
].join("\n");

function parseTaxBill(text: string) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const slice = start >= 0 && end > start ? text.slice(start, end + 1) : "{}";
  let row: Record<string, unknown> = {};
  try {
    row = JSON.parse(slice) as Record<string, unknown>;
  } catch {
    row = {};
  }
  return {
    vendorName: textOf(row.vendorName),
    vendorTaxId: textOf(row.vendorTaxId)?.replace(/\D/g, "") || null,
    invoiceNo: textOf(row.invoiceNo),
    invoiceDate: toCeDate(row.invoiceDate),
    preVatAmount: toAmount(row.preVatAmount),
    vatAmount: toAmount(row.vatAmount),
    grandTotal: toAmount(row.grandTotal),
  };
}

export async function runSystemThaiIdCardOcr(base64Data: string) {
  return extractThaiIdCardOcr(base64Data);
}

export async function runSystemBankBookOcr(base64Data: string, expectedHolderName = "") {
  return extractBankBookOcr(base64Data, expectedHolderName);
}

export async function runSystemTaxBillHeaderOcr(input: { mimeType: string; base64Data: string }) {
  const result = await runUnifiedOcrGenerate({
    fastOcr: true,
    parts: [
      { text: TAX_BILL_PROMPT },
      { inlineData: { mimeType: input.mimeType || "image/jpeg", data: input.base64Data } },
    ],
  });
  return parseTaxBill(result.text || "");
}
