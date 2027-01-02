import { compactAccountHint, scoreMaskedAccountMatch } from "@/lib/system/pure/masked-account-match";
import { evaluateSlipToBillMatch } from "@/lib/system/pure/slip-reconcile-math";
import type {
  BulkQuickUnitRow,
  LeaseVatMode,
  ParsedKbankStatementRow,
  RankedInvoiceCandidate,
} from "@/types/property";

function money(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

function isoDateOnly(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map((part) => Number(part));
  const utc = Date.UTC(year, month - 1, day + days);
  const next = new Date(utc);
  const yyyy = next.getUTCFullYear();
  const mm = String(next.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(next.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function bangkokTodayIso(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

function parseAmount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return money(value);
  const raw = String(value ?? "").replace(/บาท/g, "").replace(/\s/g, "").trim();
  if (!raw || raw === "-" || raw === "—") return 0;
  const negative = /^\(.*\)$/.test(raw) || raw.startsWith("-");
  const parsed = Number(raw.replace(/[(),]/g, "").replace(/[^\d.]/g, ""));
  if (!Number.isFinite(parsed)) return 0;
  return money(negative ? -Math.abs(parsed) : parsed);
}

function parseThaiOrIsoDate(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 20000 && value < 80000) {
    const utc = Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000;
    const date = new Date(utc);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }
  const raw = String(value ?? "").trim();
  if (!raw) return null;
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

function headerKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("th").replace(/\s+/g, " ").trim();
}

function pickColumn(headers: string[], aliases: string[]): number {
  const normalized = headers.map(headerKey);
  for (const alias of aliases) {
    const key = headerKey(alias);
    const index = normalized.findIndex((header) => header === key || (key.length >= 3 && header.includes(key)));
    if (index >= 0) return index;
  }
  return -1;
}

function hashRow(parts: Array<string | number | null | undefined>): string {
  const text = parts.map((part) => String(part ?? "").trim()).join("|");
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `kbank_${(hash >>> 0).toString(16).padStart(8, "0")}_${text.length}`;
}

export function totalSqWahFromRaiNganWah(rai: number, ngan: number, sqWah: number): number {
  return (Number(rai) || 0) * 400 + (Number(ngan) || 0) * 100 + (Number(sqWah) || 0);
}

export function computeAppealDeadlineIso(noticeReceivedDate: string | null | undefined): string | null {
  const iso = isoDateOnly(noticeReceivedDate);
  if (!iso) return null;
  return addCalendarDays(iso, 30);
}

export function appealDaysRemaining(
  appealDeadlineDate: string | null | undefined,
  todayIso = bangkokTodayIso(),
): number | null {
  const deadline = isoDateOnly(appealDeadlineDate);
  const today = isoDateOnly(todayIso);
  if (!deadline || !today) return null;
  return daysBetweenIso(today, deadline);
}

export function computeBuildingAgeYearsFromBe(
  builtYearBe: number | null | undefined,
  currentCeYear = new Date().getFullYear(),
): number | null {
  const built = Number(builtYearBe);
  if (!Number.isFinite(built) || built <= 0) return null;
  return currentCeYear + 543 - built;
}

export function calculateLeaseStampDuty(monthlyRent: number, durationMonths = 12): number {
  const total = Math.max(0, (Number(monthlyRent) || 0) * (Number(durationMonths) || 0));
  return Math.ceil(total / 1000) * 1;
}

export function calculateRentInvoiceAmounts(input: {
  baseRentAmount: number;
  extraChargeAmount?: number;
  discountAmount?: number;
  vatMode?: LeaseVatMode | string | null;
  whtRatePct?: number | null;
  whtBorneMode?: "NONE" | "DEDUCTED" | "TENANT_BEAR_ALL" | string | null;
}): {
  grossAmount: number;
  vatAmount: number;
  expectedWhtAmount: number;
  expectedNetTransfer: number;
  payableAmount: number;
  preVatBase: number;
} {
  const base = Math.max(0, Number(input.baseRentAmount) || 0);
  const extra = Math.max(0, Number(input.extraChargeAmount) || 0);
  const discount = Math.max(0, Number(input.discountAmount) || 0);
  const grossAmount = money(Math.max(0, base + extra - discount));
  const vatMode = String(input.vatMode ?? "EXEMPT").toUpperCase();
  let vatAmount = 0;
  let payableAmount = grossAmount;
  let preVatBase = grossAmount;
  if (vatMode === "EXCLUSIVE") {
    vatAmount = money(grossAmount * 0.07);
    payableAmount = money(grossAmount + vatAmount);
    preVatBase = grossAmount;
  } else if (vatMode === "INCLUSIVE") {
    preVatBase = money(grossAmount / 1.07);
    vatAmount = money(grossAmount - preVatBase);
    payableAmount = grossAmount;
  }
  const whtRate = Math.max(0, Number(input.whtRatePct) || 0);
  const whtBorneMode = String(input.whtBorneMode ?? "DEDUCTED").toUpperCase();
  let expectedWhtAmount = 0;
  let expectedNetTransfer = payableAmount;
  if (whtRate <= 0 || whtBorneMode === "NONE") {
    expectedWhtAmount = 0;
    expectedNetTransfer = payableAmount;
  } else if (whtBorneMode === "TENANT_BEAR_ALL") {
    const denom = 1 - whtRate / 100;
    expectedWhtAmount = denom > 0 ? money((preVatBase / denom) * (whtRate / 100)) : 0;
    expectedNetTransfer = payableAmount;
  } else {
    expectedWhtAmount = money((preVatBase * whtRate) / 100);
    expectedNetTransfer = money(Math.max(0, payableAmount - expectedWhtAmount));
  }
  return { grossAmount, vatAmount, expectedWhtAmount, expectedNetTransfer, payableAmount, preVatBase };
}

export function parseBulkQuickUnitsText(rawText: string): BulkQuickUnitRow[] {
  const lines = String(rawText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rows: BulkQuickUnitRow[] = [];
  for (const line of lines) {
    if (/บ้านเลขที่/.test(line) && /ค่าเช่า/.test(line)) continue;
    const parts = line.split("|").map((part) => part.trim());
    if (parts.length < 3) continue;
    const houseNo = parts[0] ?? "";
    if (!houseNo) continue;
    rows.push({
      houseNo,
      tenantOrLineName: parts[1] ?? "",
      monthlyRent: parseAmount(parts[2]),
      waterMeterNo: parts[3] ?? "",
      waterAccountNo: parts[4] ?? "",
      electricMeterNo: parts[5] ?? "",
      electricCaNo: parts[6] ?? "",
      houseRegCode11: (parts[7] ?? "").replace(/\D/g, "").slice(0, 11),
      zoneLabel: parts[8] ?? "",
    });
  }
  return rows;
}

export function parseKbankStatementRows(rows: unknown[][]): ParsedKbankStatementRow[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const headerIndex = rows.findIndex((row) =>
    Array.isArray(row) && row.some((cell) => /วันที่|date|ฝาก|deposit|ถอน|withdraw/i.test(String(cell ?? ""))),
  );
  const headers = (headerIndex >= 0 ? rows[headerIndex] : rows[0] ?? []).map((cell) => String(cell ?? ""));
  const dateCol = pickColumn(headers, ["วันที่/เวลา", "วันที่ทำรายการ", "วันที่", "transaction date", "date"]);
  const timeCol = pickColumn(headers, ["เวลา", "time"]);
  const descCol = pickColumn(headers, ["รายการ", "รายละเอียด", "คำอธิบาย", "description", "narrative"]);
  const channelCol = pickColumn(headers, ["ช่องทาง", "channel"]);
  const depositCol = pickColumn(headers, ["ฝาก", "จำนวนเงินฝาก", "ยอดฝาก", "deposit", "credit"]);
  const withdrawCol = pickColumn(headers, ["ถอน", "จำนวนเงินถอน", "ยอดถอน", "withdrawal", "debit"]);
  const balanceCol = pickColumn(headers, ["คงเหลือ", "ยอดคงเหลือ", "balance"]);
  const start = headerIndex >= 0 ? headerIndex + 1 : 1;
  const parsed: ParsedKbankStatementRow[] = [];
  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i];
    if (!Array.isArray(row) || row.every((cell) => String(cell ?? "").trim() === "")) continue;
    const dateRaw = dateCol >= 0 ? row[dateCol] : row[0];
    const txDate = parseThaiOrIsoDate(dateRaw);
    if (!txDate) continue;
    const timeRaw = timeCol >= 0 ? String(row[timeCol] ?? "") : String(dateRaw ?? "");
    const timeMatch = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(timeRaw);
    const txTime = timeMatch ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}` : null;
    const description = String((descCol >= 0 ? row[descCol] : row[2]) ?? "").trim();
    if (/ยอดยกมา|ยอดยกไป|opening|closing|รวมทั้งสิ้น/i.test(description)) continue;
    const depositAmount = Math.max(0, parseAmount(depositCol >= 0 ? row[depositCol] : 0));
    const withdrawalAmount = Math.max(0, parseAmount(withdrawCol >= 0 ? row[withdrawCol] : 0));
    if (depositAmount <= 0 && withdrawalAmount <= 0) continue;
    const balanceAmount = balanceCol >= 0 ? parseAmount(row[balanceCol]) : null;
    const channel = channelCol >= 0 ? String(row[channelCol] ?? "").trim() || null : null;
    const payerHint = compactAccountHint(description) || compactAccountHint(channel);
    parsed.push({
      txDate,
      txTime,
      description,
      channel,
      depositAmount,
      withdrawalAmount,
      balanceAmount: balanceAmount && balanceAmount !== 0 ? balanceAmount : null,
      payerHint,
      rowHash: hashRow([txDate, txTime, description, depositAmount, withdrawalAmount, balanceAmount]),
    });
  }
  return parsed;
}

export function rankInvoiceCandidatesForSlip(input: {
  memo?: string | null;
  senderAccount?: string | null;
  slipAmount?: number | null;
  invoices: Array<{
    id: string;
    houseNo?: string | null;
    expectedNetTransfer: number;
    grossAmount: number;
    expectedWhtAmount?: number | null;
    paymentStatus?: string | null;
  }>;
  tenantsByInvoiceId?: Record<string, { payerAccountHints?: string[] | null }>;
}): RankedInvoiceCandidate[] {
  const memo = String(input.memo ?? "");
  const sender = String(input.senderAccount ?? "");
  const slipAmount = Number(input.slipAmount);
  const ranked = input.invoices
    .filter((invoice) => invoice.paymentStatus !== "PAID" && invoice.paymentStatus !== "VOID" && invoice.paymentStatus !== "WAIVED")
    .map((invoice) => {
      const reasons: string[] = [];
      let score = 0;
      const houseNo = String(invoice.houseNo ?? "").trim();
      if (houseNo && memo.includes(houseNo)) {
        score += 80;
        reasons.push("พบบ้านเลขที่ในบันทึกสลิป");
      }
      const hints = input.tenantsByInvoiceId?.[invoice.id]?.payerAccountHints ?? [];
      let hintScore = 0;
      for (const hint of hints) {
        hintScore = Math.max(hintScore, scoreMaskedAccountMatch(hint, sender));
      }
      if (hintScore > 0) {
        score += Math.min(60, hintScore / 2);
        reasons.push("บัญชีผู้โอนตรงกับที่เคยจำไว้");
      }
      if (Number.isFinite(slipAmount) && slipAmount > 0) {
        const match = evaluateSlipToBillMatch({
          slipAmounts: [slipAmount],
          billGrandTotals: [invoice.expectedNetTransfer || invoice.grossAmount],
          billPreVatBases: [invoice.grossAmount],
        });
        if (match.matched) {
          score += match.matchKind === "EXACT" ? 50 : 35;
          reasons.push(match.matchKind === "WHT_DEDUCTED" ? "ยอดตรงหลังหัก ณ ที่จ่าย" : "ยอดเงินตรงกับบิล");
        } else {
          const variance = Math.abs(slipAmount - (invoice.expectedNetTransfer || invoice.grossAmount));
          if (variance <= 20) score += 10;
        }
      }
      return { invoiceId: invoice.id, score, reasons };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked;
}

export function dueDateForPeriod(periodYm: string, billingDueDay: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(periodYm);
  if (!match) return `${periodYm}-05`;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Math.max(1, Math.floor(billingDueDay) || 5), lastDay);
  return `${match[1]}-${match[2]}-${String(day).padStart(2, "0")}`;
}

export function normalizeElectricCaNo(raw: string | null | undefined, authority?: string | null): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed === "-") return null;
  const digits = trimmed.replace(/\D/g, "");
  if ((authority ?? "PEA").toUpperCase() === "PEA" && digits.length === 11 && digits.startsWith("20")) {
    return `0${digits}`;
  }
  return trimmed;
}

export function normalizeWaterAccountNo(raw: string | null | undefined): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed === "-") return null;
  return trimmed;
}

export function leaseDaysUntilExpiry(endDateIso: string | null | undefined): number | null {
  const raw = String(endDateIso ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const todayParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const today = `${todayParts.find((part) => part.type === "year")?.value}-${todayParts.find((part) => part.type === "month")?.value}-${todayParts.find((part) => part.type === "day")?.value}`;
  const endMs = Date.parse(`${raw}T00:00:00+07:00`);
  const todayMs = Date.parse(`${today}T00:00:00+07:00`);
  if (!Number.isFinite(endMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((endMs - todayMs) / 86400000);
}

export function currentPeriodYm(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "2027";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export function mapLandTaxUsageCategory(raw: string | null | undefined):
  | "AGRICULTURAL"
  | "RESIDENTIAL_MAIN"
  | "RESIDENTIAL_OTHER"
  | "COMMERCIAL_OR_RENTAL"
  | "VACANT_LAND" {
  const value = String(raw ?? "").trim().toUpperCase();
  if (value === "AGRICULTURAL" || value === "RUBBER_PLANTATION") return "AGRICULTURAL";
  if (value === "RESIDENTIAL_MAIN") return "RESIDENTIAL_MAIN";
  if (value === "RESIDENTIAL" || value === "RESIDENTIAL_OTHER") return "RESIDENTIAL_OTHER";
  if (value === "VACANT_LAND") return "VACANT_LAND";
  return "COMMERCIAL_OR_RENTAL";
}

export function isLandTaxMisclassification(input: {
  assessedUsage?: string | null;
  actualUsage?: string | null;
  authorityBilledTax: number;
  systemEstimatedTax: number;
}): boolean {
  const billed = Number(input.authorityBilledTax) || 0;
  const estimated = Number(input.systemEstimatedTax) || 0;
  if (estimated > 0 && billed >= estimated * 10) return true;
  const assessed = mapLandTaxUsageCategory(input.assessedUsage);
  const actual = mapLandTaxUsageCategory(input.actualUsage);
  if (actual === "RESIDENTIAL_OTHER" && (assessed === "COMMERCIAL_OR_RENTAL" || assessed === "VACANT_LAND")) {
    return billed > estimated + 1;
  }
  return billed > estimated + 1 && estimated >= 0;
}
