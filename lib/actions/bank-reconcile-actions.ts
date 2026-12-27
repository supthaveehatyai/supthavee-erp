"use server";

import { revalidatePath } from "next/cache";
import { GeminiQuotaExhaustedError } from "@/lib/ai/gemini-client";
import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { issueDocument } from "@/lib/actions/document-actions";
import {
  extractKtbCounterpartyMeta,
  ktbStatementOcrPrompt,
  linesFromOcrJson,
  parseKtbSpreadsheet,
} from "@/lib/sales/ktb-statement-parse";
import { parseJsonObject } from "@/lib/sales/sales-ocr-parse";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import { scoreMaskedAccountMatch } from "@/lib/system/pure/masked-account-match";
import type {
  BankMatchAllocationInput,
  BankStatementLineView,
  MatchedStatementDocument,
  BillMatchSuggestion,
  ConfirmBankMatchInput,
  ConfirmBankMatchResult,
  ConfirmWithdrawalInput,
  ImportKtbStatementResult,
  ListBankLinesResult,
  AutoMatchUniqueResult,
  OpenSalesBill,
  ReclassifyPaymentChannelInput,
  SearchOpenBillsInput,
  SearchOpenBillsResult,
  SuggestBillMatchesResult,
} from "@/types/bank-reconcile";
import type { ParsedKtbLine } from "@/types/bank-reconcile";

const SALES_DOC_TYPES = [
  "DEP_IN",
  "ABB",
  "CS_TAX",
  "INV_DO",
  "TAX_INV",
  "SO",
  "REC",
] as const;
const OPEN_DOC_STATUSES = ["ISSUED", "COMPLETED", "PAID"] as const;
const MAX_BYTES = 4_500_000;
const MONEY_EPSILON = 0.05;

type Db = ReturnType<typeof createSupabaseServerClient>;

function roundMoney(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

function sameMoney(left: number, right: number): boolean {
  return Math.abs(left - right) <= MONEY_EPSILON;
}

function shiftIso(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, (day || 1) + days));
  return date.toISOString().slice(0, 10);
}

function withinDays(left: string, right: string, days: number): boolean {
  const a = Date.parse(`${left.slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${right.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= days * 86_400_000;
}

function isMissingColumn(message: string): string | null {
  return /Could not find the '([^']+)' column/i.exec(message)?.[1] ?? null;
}

function isSchemaMiss(message: string): boolean {
  return /Could not find the table|PGRST205|schema cache|does not exist/i.test(message);
}

function isMissingFunction(message: string): boolean {
  return /Could not find the function|PGRST202/i.test(message);
}

function parseMatchedDocuments(value: unknown): MatchedStatementDocument[] {
  let raw: unknown = value;
  if (typeof value === "string") {
    try {
      raw = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      const parent = String(row.parent_doc_no ?? "").trim();
      return {
        document_id: String(row.document_id ?? row.id ?? ""),
        doc_no: String(row.doc_no ?? ""),
        doc_type: String(row.doc_type ?? ""),
        doc_date: String(row.doc_date ?? "").slice(0, 10),
        customer_name: String(row.customer_name ?? row.customer_label ?? "").trim(),
        handwritten_doc_ref: String(row.handwritten_doc_ref ?? "").trim(),
        reference_no: String(row.reference_no ?? "").trim(),
        grand_total: roundMoney(Number(row.grand_total ?? 0)),
        deposit_deducted: roundMoney(Number(row.deposit_deducted ?? 0)),
        wht_amount: roundMoney(Number(row.wht_amount ?? 0)),
        allocated_amount: roundMoney(Number(row.allocated_amount ?? 0)),
        parent_doc_no: parent || null,
      };
    })
    .filter((doc) => doc.document_id || doc.doc_no);
}

function matchedDocNos(value: unknown, documents: MatchedStatementDocument[]): string {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? "").trim()).filter(Boolean).join(", ");
  }
  const text = String(value ?? "").trim();
  if (text && text !== "null") return text;
  return documents
    .map((doc) => doc.doc_no)
    .filter(Boolean)
    .join(", ");
}

async function readGeminiText(
  prompt: string,
  file: File,
  mimeType: string,
): Promise<{ text: string } | { error: string }> {
  const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");
  try {
    const generated = await runUnifiedOcrGenerate({
      parts: [
        { text: prompt },
        { inlineData: { mimeType, data: base64 } },
      ],
      fastOcr: true,
    });
    return { text: generated.text };
  } catch (error) {
    if (error instanceof GeminiQuotaExhaustedError) return { error: error.message };
    return { error: error instanceof Error ? error.message : "เรียก Gemini ไม่สำเร็จ" };
  }
}

async function insertFlexible(
  supabase: Db,
  table: string,
  payload: Record<string, unknown>,
): Promise<{ id: string | null; error: string | null }> {
  let current = { ...payload };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { data, error } = await supabase
      .from(table)
      .insert(current)
      .select("id")
      .maybeSingle();
    if (!error) return { id: data?.id ? String(data.id) : null, error: null };
    const missing = isMissingColumn(error.message);
    if (missing && missing in current) {
      delete current[missing];
      current = { ...current };
      continue;
    }
    return { id: null, error: error.message };
  }
  return { id: null, error: "บันทึกไม่สำเร็จ" };
}

async function upsertLines(
  supabase: Db,
  importId: string | null,
  lines: ParsedKtbLine[],
): Promise<{ inserted: number; skipped: number; error: string | null }> {
  let inserted = 0;
  let skipped = 0;
  const existing = await fetchAllPages<{
    id: string;
    row_hash: string | null;
    tx_code: string | null;
    channel: string | null;
    payer_hint: string | null;
  }>((from, to) =>
    supabase
      .from("bank_statement_lines")
      .select("id, row_hash, tx_code, channel, payer_hint")
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (existing.error && !isSchemaMiss(existing.error.message)) {
    return { inserted, skipped, error: existing.error.message };
  }
  const byHash = new Map<string, (typeof existing.data)[number]>();
  for (const row of existing.data) {
    const hash = String(row.row_hash ?? "").trim();
    if (hash) byHash.set(hash, row);
  }

  for (const line of lines) {
    const hashes = [line.row_hash, line.legacy_row_hash].filter(
      (value): value is string => Boolean(value && value.trim()),
    );
    const found = hashes.map((hash) => byHash.get(hash)).find(Boolean);
    if (found) {
      skipped += 1;
      const patch: Record<string, unknown> = {};
      if (!String(found.tx_code ?? "").trim() && line.tx_code) patch.tx_code = line.tx_code;
      if (!String(found.channel ?? "").trim() && line.channel) patch.channel = line.channel;
      if (!String(found.payer_hint ?? "").trim() && line.payer_hint) patch.payer_hint = line.payer_hint;
      if (Object.keys(patch).length > 0) {
        await supabase.from("bank_statement_lines").update(patch as never).eq("id", found.id);
      }
      continue;
    }

    const payload: Record<string, unknown> = {
      import_id: importId,
      tx_date: line.tx_date,
      tx_time: line.tx_time,
      tx_code: line.tx_code || null,
      description: line.description || null,
      payer_hint: line.payer_hint || null,
      withdrawal_amount: line.withdrawal_amount,
      deposit_amount: line.deposit_amount,
      tx_direction: line.tx_direction,
      balance_amount: line.balance_amount,
      row_hash: line.row_hash,
      channel: line.channel || null,
      reconcile_status: "UNMATCHED",
      matched_amount: 0,
    };
    const saved = await insertFlexible(supabase, "bank_statement_lines", payload);
    if (saved.error) {
      if (/duplicate|unique|row_hash/i.test(saved.error)) {
        skipped += 1;
        continue;
      }
      return { inserted, skipped, error: saved.error };
    }
    inserted += 1;
    if (saved.id) {
      byHash.set(line.row_hash, {
        id: saved.id,
        row_hash: line.row_hash,
        tx_code: line.tx_code,
        channel: line.channel ?? null,
        payer_hint: line.payer_hint,
      });
    }
  }
  return { inserted, skipped, error: null };
}

function mapLine(row: Record<string, unknown>): BankStatementLineView {
  const balance = row.balance_amount;
  const matchedDocuments = parseMatchedDocuments(row.matched_documents);
  const txCode = String(row.tx_code ?? "");
  const description = String(row.description ?? "");
  const channel = String(row.channel ?? "").trim() || null;
  const meta = extractKtbCounterpartyMeta(txCode, description, channel);
  return {
    id: String(row.id ?? ""),
    tx_date: String(row.tx_date ?? "").slice(0, 10),
    tx_time: String(row.tx_time ?? ""),
    tx_code: txCode,
    description,
    payer_hint: String(row.payer_hint ?? "") || meta.payer_hint,
    withdrawal_amount: roundMoney(Number(row.withdrawal_amount ?? 0)),
    deposit_amount: roundMoney(Number(row.deposit_amount ?? 0)),
    balance_amount:
      balance == null || balance === "" ? null : roundMoney(Number(balance)),
    tx_direction:
      String(row.tx_direction ?? "") === "OUT" ||
      Number(row.withdrawal_amount ?? 0) > 0
        ? "OUT"
        : "IN",
    expense_memo: String(row.expense_memo ?? ""),
    reconcile_status: String(row.match_status ?? row.reconcile_status ?? "UNMATCHED"),
    matched_amount: roundMoney(Number(row.matched_amount ?? 0)),
    allocated_amount: roundMoney(Number(row.allocated_amount ?? 0)),
    allocated_total: roundMoney(Number(row.allocated_total ?? row.matched_amount ?? 0)),
    matched_documents: matchedDocuments,
    matched_doc_nos: matchedDocNos(row.matched_doc_nos, matchedDocuments),
    channel,
    sender_bank_code: meta.sender_bank_code,
    sender_bank_label: meta.sender_bank_label,
    sender_account_no: meta.sender_account_no,
    sender_name: meta.sender_name,
    flow_group: meta.flow_group,
    match_type: row.match_type ? String(row.match_type) : null,
    notes: row.notes ? String(row.notes) : null,
  };
}

export async function importKtbStatement(
  formData: FormData,
): Promise<ImportKtbStatementResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const file = formData.get("file");
    if (!(file instanceof File) || file.size <= 0) {
      return { data: null, error: "ไม่พบไฟล์ Statement" };
    }
    if (file.size > MAX_BYTES) {
      return { data: null, error: "ไฟล์ใหญ่เกิน 4.5 MB" };
    }

    const lower = file.name.toLocaleLowerCase("en");
    const isSheet = /\.(xlsx|xls|csv)$/i.test(lower);
    const mime =
      file.type ||
      (lower.endsWith(".pdf")
        ? "application/pdf"
        : lower.endsWith(".png")
          ? "image/png"
          : lower.endsWith(".webp")
            ? "image/webp"
            : "image/jpeg");
    const isImage =
      /^(image\/jpeg|image\/jpg|image\/png|image\/webp|application\/pdf)$/.test(mime) ||
      /\.(pdf|jpg|jpeg|png|webp)$/i.test(lower);

    let parsed: { account_no: string | null; lines: ParsedKtbLine[] };
    if (isSheet) {
      parsed = parseKtbSpreadsheet(Buffer.from(await file.arrayBuffer()));
    } else if (isImage) {
      const gemini = await readGeminiText(ktbStatementOcrPrompt(), file, mime);
      if ("error" in gemini) return { data: null, error: gemini.error };
      parsed = linesFromOcrJson(parseJsonObject(gemini.text));
      if (parsed.lines.length === 0) {
        return { data: null, error: "ไม่พบรายการเดินบัญชีในไฟล์" };
      }
    } else {
      return { data: null, error: "รองรับ Excel, CSV, PDF, JPG, PNG และ WEBP" };
    }

    const supabase = createSupabaseServerClient();
    const sourceKind = lower.endsWith(".csv")
      ? "CSV"
      : lower.endsWith(".xls")
        ? "XLS"
        : lower.endsWith(".xlsx")
          ? "XLSX"
          : lower.endsWith(".pdf")
            ? "PDF"
            : "IMAGE";
    const imported = await insertFlexible(supabase, "bank_statement_imports", {
      bank_code: "KTB",
      account_no: parsed.account_no,
      file_name: file.name,
      source_filename: file.name,
      source_kind: sourceKind,
      row_count: parsed.lines.length,
      created_by: owner.userId,
    });
    if (imported.error && isSchemaMiss(imported.error)) {
      return { data: null, error: "ยังไม่พบตาราง bank_statement_imports บนฐานข้อมูลที่แอปเชื่อมอยู่" };
    }
    if (imported.error) return { data: null, error: imported.error };

    const saved = await upsertLines(supabase, imported.id, parsed.lines);
    if (saved.error) return { data: null, error: saved.error };
    revalidatePath("/sales/reconcile");
    return {
      data: {
        inserted: saved.inserted,
        skipped: saved.skipped,
        account_no: parsed.account_no,
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "นำเข้า Statement ไม่สำเร็จ",
    };
  }
}

function isSuspenseLine(line: BankStatementLineView): boolean {
  return (
    line.reconcile_status === "SUSPENSE" ||
    String(line.expense_memo ?? "").startsWith("[SUSPENSE]")
  );
}

function filterStatementLines(
  lines: BankStatementLineView[],
  scope: "deposits" | "withdrawals" | "all" | "matched" | "direct" | "qr" | "suspense",
): BankStatementLineView[] {
  const sorted = [...lines].sort((left, right) => right.tx_date.localeCompare(left.tx_date));
  if (scope === "withdrawals") {
    return sorted.filter((line) => line.withdrawal_amount > 0).slice(0, 200);
  }
  if (scope === "deposits") {
    return sorted.filter((line) => line.deposit_amount > 0).slice(0, 400);
  }
  if (scope === "direct") {
    return sorted
      .filter(
        (line) =>
          line.deposit_amount > 0 &&
          !isSuspenseLine(line) &&
          (line.flow_group === "DIRECT_TRANSFER" || line.flow_group === "PLATFORM_BATCH"),
      )
      .slice(0, 400);
  }
  if (scope === "qr") {
    return sorted
      .filter((line) => line.deposit_amount > 0 && !isSuspenseLine(line) && line.flow_group === "MERCHANT_QR")
      .slice(0, 400);
  }
  if (scope === "suspense") {
    return sorted.filter((line) => isSuspenseLine(line)).slice(0, 400);
  }
  return sorted.slice(0, 400);
}

async function attachMatchedDocuments(
  supabase: Db,
  lines: BankStatementLineView[],
): Promise<BankStatementLineView[]> {
  if (lines.length === 0) return lines;
  const allocations: {
    statement_line_id: string;
    document_id: string;
    allocated_amount: number;
  }[] = [];
  const lineIds = lines.map((line) => line.id);
  for (let index = 0; index < lineIds.length; index += 80) {
    const slice = lineIds.slice(index, index + 80);
    const { data, error } = await supabase
      .from("bank_reconciliation_allocations")
      .select("statement_line_id, document_id, allocated_amount")
      .in("statement_line_id", slice)
      .limit(1000);
    if (error) {
      if (isSchemaMiss(error.message)) return lines;
      throw new Error(error.message);
    }
    for (const row of data ?? []) {
      allocations.push({
        statement_line_id: String(row.statement_line_id ?? ""),
        document_id: String(row.document_id ?? ""),
        allocated_amount: roundMoney(Number(row.allocated_amount ?? 0)),
      });
    }
  }
  const documentIds = [...new Set(allocations.map((row) => row.document_id).filter(Boolean))];
  const documents = new Map<string, Record<string, unknown>>();
  const reader = supabase as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        in: (
          column: string,
          values: string[],
        ) => Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
      };
    };
  };
  let columns =
    "id, doc_no, doc_type, doc_date, contact_id, reference_no, handwritten_doc_ref, grand_total, deposit_deducted, wht_amount, ref_document_id";
  for (let index = 0; index < documentIds.length; index += 80) {
    const slice = documentIds.slice(index, index + 80);
    let pending = slice;
    for (let attempt = 0; attempt < 6 && pending.length > 0; attempt += 1) {
      const loaded = await reader.from("documents").select(columns).in("id", pending);
      if (!loaded.error) {
        for (const row of loaded.data ?? []) documents.set(String(row.id ?? ""), row);
        pending = [];
        break;
      }
      const missing = isMissingColumn(loaded.error.message);
      if (missing && columns.includes(missing)) {
        columns = columns
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part !== missing)
          .join(", ");
        continue;
      }
      if (isSchemaMiss(loaded.error.message)) return lines;
      throw new Error(loaded.error.message);
    }
  }
  const contactIds = [
    ...new Set(
      [...documents.values()].map((row) => String(row.contact_id ?? "")).filter(Boolean),
    ),
  ];
  const customers = new Map<string, string>();
  for (let index = 0; index < contactIds.length; index += 80) {
    const slice = contactIds.slice(index, index + 80);
    const { data } = await supabase
      .from("contacts")
      .select("id, company_name, nickname")
      .in("id", slice);
    for (const row of data ?? []) {
      const company = String(row.company_name ?? "").trim();
      const nickname = String(row.nickname ?? "").trim();
      customers.set(String(row.id), company || nickname);
    }
  }
  const parentIds = [
    ...new Set(
      [...documents.values()].map((row) => String(row.ref_document_id ?? "")).filter(Boolean),
    ),
  ];
  const parents = new Map<string, string>();
  for (let index = 0; index < parentIds.length; index += 80) {
    const slice = parentIds.slice(index, index + 80);
    const { data } = await supabase.from("documents").select("id, doc_no").in("id", slice);
    for (const row of data ?? []) parents.set(String(row.id), String(row.doc_no ?? ""));
  }
  const byLine = new Map<string, MatchedStatementDocument[]>();
  for (const allocation of allocations) {
    const doc = documents.get(allocation.document_id);
    if (!doc) continue;
    const parentId = String(doc.ref_document_id ?? "");
    const parentNo = parentId ? parents.get(parentId) ?? "" : "";
    const matched: MatchedStatementDocument = {
      document_id: allocation.document_id,
      doc_no: String(doc.doc_no ?? ""),
      doc_type: String(doc.doc_type ?? ""),
      doc_date: String(doc.doc_date ?? "").slice(0, 10),
      customer_name: customers.get(String(doc.contact_id ?? "")) ?? "",
      handwritten_doc_ref: String(doc.handwritten_doc_ref ?? "").trim(),
      reference_no: String(doc.reference_no ?? "").trim(),
      grand_total: roundMoney(Number(doc.grand_total ?? 0)),
      deposit_deducted: roundMoney(Number(doc.deposit_deducted ?? 0)),
      wht_amount: roundMoney(Number(doc.wht_amount ?? 0)),
      allocated_amount: allocation.allocated_amount,
      parent_doc_no: parentNo || null,
    };
    const bucket = byLine.get(allocation.statement_line_id) ?? [];
    bucket.push(matched);
    byLine.set(allocation.statement_line_id, bucket);
  }
  return lines.map((line) => {
    const matchedDocuments = byLine.get(line.id) ?? [];
    return {
      ...line,
      matched_documents: matchedDocuments,
      matched_doc_nos: matchedDocuments.map((doc) => doc.doc_no).filter(Boolean).join(", "),
    };
  });
}

async function enrichStatementLineExtras(
  supabase: Db,
  lines: BankStatementLineView[],
): Promise<BankStatementLineView[]> {
  if (lines.length === 0) return lines;
  const extras = new Map<string, Record<string, unknown>>();
  const lineIds = lines.map((line) => line.id);
  for (let index = 0; index < lineIds.length; index += 80) {
    const slice = lineIds.slice(index, index + 80);
    const { data, error } = await supabase
      .from("bank_statement_lines")
      .select("id, tx_time, tx_code, description, payer_hint, channel, match_type, notes, expense_memo, reconcile_status, match_status")
      .in("id", slice);
    if (error) {
      if (isSchemaMiss(error.message) || isMissingColumn(error.message)) return lines;
      throw new Error(error.message);
    }
    for (const row of data ?? []) extras.set(String(row.id), row as Record<string, unknown>);
  }
  return lines.map((line) => {
    const extra = extras.get(line.id);
    if (!extra) return line;
    return mapLine({
      ...line,
      ...extra,
      matched_documents: line.matched_documents,
      matched_doc_nos: line.matched_doc_nos,
      allocated_amount: line.allocated_amount,
      allocated_total: line.allocated_total,
      matched_amount: line.matched_amount,
      deposit_amount: line.deposit_amount,
      withdrawal_amount: line.withdrawal_amount,
      balance_amount: line.balance_amount,
      tx_date: line.tx_date,
      tx_direction: line.tx_direction,
    });
  });
}

export async function listBankStatementLines(
  scope: "deposits" | "withdrawals" | "all" | "matched" | "direct" | "qr" | "suspense" = "deposits",
): Promise<ListBankLinesResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const supabase = createSupabaseServerClient();
    const rpcClient = supabase as unknown as {
      rpc: (
        fn: "get_statement_lines_with_matches",
        args: { p_import_id: string | null },
      ) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const rpc = await rpcClient.rpc("get_statement_lines_with_matches", { p_import_id: null });
    if (!rpc.error) {
      const rows = (Array.isArray(rpc.data) ? rpc.data : []) as Record<string, unknown>[];
      const mapped = rows.map((row) => mapLine(row));
      const hasMatchPayload = rows.some(
        (row) => "matched_documents" in row || "matched_doc_nos" in row,
      );
      const withMatches = hasMatchPayload ? mapped : await attachMatchedDocuments(supabase, mapped);
      const enriched = await enrichStatementLineExtras(supabase, withMatches);
      return { data: filterStatementLines(enriched, scope), error: null };
    }
    if (!isMissingFunction(rpc.error.message) && !isSchemaMiss(rpc.error.message)) {
      return { data: [], error: rpc.error.message };
    }

    let query = supabase
      .from("bank_statement_lines")
      .select(
        "id, tx_date, tx_time, tx_code, description, payer_hint, withdrawal_amount, deposit_amount, balance_amount, tx_direction, expense_memo, reconcile_status, matched_amount, channel, match_type, notes",
      )
      .order("tx_date", { ascending: false })
      .limit(scope === "withdrawals" ? 200 : 400);
    if (scope === "deposits" || scope === "direct" || scope === "qr" || scope === "suspense") {
      query = query.gt("deposit_amount", 0);
    } else if (scope === "withdrawals") {
      query = query.gt("withdrawal_amount", 0);
    }
    const { data, error } = await query;
    if (error) {
      return {
        data: [],
        error: isSchemaMiss(error.message)
          ? "ยังไม่พบตาราง bank_statement_lines บนฐานข้อมูลที่แอปเชื่อมอยู่"
          : error.message,
      };
    }
    const mapped = (data ?? []).map((row) => mapLine(row as Record<string, unknown>));
    const withMatches = await attachMatchedDocuments(supabase, mapped);
    return { data: await enrichStatementLineExtras(supabase, withMatches), error: null };
  } catch (error) {
    return {
      data: [],
      error: error instanceof Error ? error.message : "โหลดรายการเดินบัญชีไม่สำเร็จ",
    };
  }
}

type RawBill = {
  id: string;
  doc_no: string;
  doc_type: string;
  doc_date: string;
  sales_channel: string | null;
  contact_id: string | null;
  ecommerce_order_no: string | null;
  grand_total: number;
  paid_amount: number;
  payment_status: string;
  status: string;
  payment_channel: string | null;
  is_swept_to_company: boolean | null;
  deposit_deducted: number;
  wht_amount: number;
  created_at: string;
  reference_no: string;
  net_before_vat: number;
  vat_type: string | null;
  attachments: unknown;
  original_receipt_url: string | null;
};

async function loadAllocatedSums(
  supabase: Db,
  documentIds: string[],
): Promise<Map<string, number>> {
  const sums = new Map<string, number>();
  for (let index = 0; index < documentIds.length; index += 80) {
    const slice = documentIds.slice(index, index + 80);
    const { data, error } = await supabase
      .from("bank_reconciliation_allocations")
      .select("document_id, allocated_amount")
      .in("document_id", slice)
      .limit(1000);
    if (error) {
      if (isSchemaMiss(error.message)) return sums;
      throw new Error(error.message);
    }
    for (const row of data ?? []) {
      const id = String(row.document_id ?? "");
      sums.set(id, roundMoney((sums.get(id) ?? 0) + Number(row.allocated_amount ?? 0)));
    }
  }
  return sums;
}

async function loadCustomerLabels(
  supabase: Db,
  contactIds: string[],
): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const unique = [...new Set(contactIds.filter(Boolean))];
  for (let index = 0; index < unique.length; index += 80) {
    const slice = unique.slice(index, index + 80);
    const { data } = await supabase
      .from("contacts")
      .select("id, company_name, nickname")
      .in("id", slice);
    for (const row of data ?? []) {
      const nickname = String(row.nickname ?? "").trim();
      const company = String(row.company_name ?? "").trim();
      labels.set(String(row.id), nickname ? `${nickname} — ${company}` : company);
    }
  }
  return labels;
}

/** บิลเหล่านี้เก็บ grand_total หลังหักมัดจำแล้ว — ห้ามลบ deposit_deducted ซ้ำ */
function depositAlreadyNetted(docType: string): boolean {
  return (
    docType === "ABB" ||
    docType === "CS_TAX" ||
    docType === "TAX_INV" ||
    docType === "INV_DO" ||
    docType === "DEP_IN"
  );
}

function reconcilableAmount(row: RawBill, allocated: number): number {
  const grand = roundMoney(Number(row.grand_total ?? 0));
  const paid = roundMoney(Number(row.paid_amount ?? 0));
  const depositDeducted = roundMoney(Number(row.deposit_deducted ?? 0));
  const wht = roundMoney(Number(row.wht_amount ?? 0));
  const used = roundMoney(allocated);
  if (row.doc_type === "SO" || row.doc_type === "QT") {
    return roundMoney(Math.max(0, grand - depositDeducted - wht - used));
  }
  if (depositAlreadyNetted(row.doc_type)) {
    return roundMoney(Math.max(0, grand - wht - used));
  }
  if (row.doc_type === "REC") {
    return roundMoney(Math.max(0, grand - depositDeducted - wht - used));
  }
  return roundMoney(Math.max(0, grand - paid - used));
}

function paymentCoversBill(
  paid: number,
  deposit: number,
  grand: number,
  docType: string,
): boolean {
  const settled = depositAlreadyNetted(docType) ? paid : paid + deposit;
  return settled + MONEY_EPSILON >= grand;
}

function toOpenBill(row: RawBill, allocated: number, customer: string | null): OpenSalesBill {
  const grand = roundMoney(Number(row.grand_total ?? 0));
  const paid = roundMoney(Number(row.paid_amount ?? 0));
  const depositDeducted = roundMoney(Number(row.deposit_deducted ?? 0));
  const outstanding = depositAlreadyNetted(row.doc_type)
    ? roundMoney(Math.max(0, grand - paid))
    : roundMoney(Math.max(0, grand - depositDeducted - paid));
  return {
    id: row.id,
    doc_no: row.doc_no,
    doc_type: row.doc_type,
    doc_date: String(row.doc_date ?? "").slice(0, 10),
    sales_channel: row.sales_channel,
    customer_label: customer,
    grand_total: grand,
    paid_amount: paid,
    outstanding,
    deposit_deducted: depositDeducted,
    wht_amount: roundMoney(Number(row.wht_amount ?? 0)),
    linkable_amount: reconcilableAmount(row, allocated),
    payment_status: row.payment_status,
    created_at: row.created_at,
    reference_no: row.reference_no,
    same_amount_count: 1,
    is_draft: row.status === "DRAFT",
    contact_id: row.contact_id,
    net_before_vat: roundMoney(Number(row.net_before_vat ?? 0)),
    vat_type: row.vat_type,
    slip_url: row.original_receipt_url,
  };
}

async function hydrateBills(supabase: Db, rows: RawBill[]): Promise<OpenSalesBill[]> {
  const allocated = await loadAllocatedSums(
    supabase,
    rows.map((row) => row.id),
  );
  const labels = await loadCustomerLabels(
    supabase,
    rows.map((row) => row.contact_id ?? ""),
  );
  return rows.map((row) =>
    toOpenBill(row, allocated.get(row.id) ?? 0, labels.get(row.contact_id ?? "") ?? null),
  );
}

function asRawBill(row: Record<string, unknown>): RawBill {
  return {
    id: String(row.id ?? ""),
    doc_no: String(row.doc_no ?? ""),
    doc_type: String(row.doc_type ?? ""),
    doc_date: String(row.doc_date ?? ""),
    sales_channel: row.sales_channel ? String(row.sales_channel) : null,
    contact_id: row.contact_id ? String(row.contact_id) : null,
    ecommerce_order_no: row.ecommerce_order_no ? String(row.ecommerce_order_no) : null,
    grand_total: Number(row.grand_total ?? 0),
    paid_amount: Number(row.paid_amount ?? 0),
    payment_status: String(row.payment_status ?? ""),
    status: String(row.status ?? ""),
    payment_channel: row.payment_channel ? String(row.payment_channel) : null,
    is_swept_to_company:
      row.is_swept_to_company == null ? null : Boolean(row.is_swept_to_company),
    deposit_deducted: Number(row.deposit_deducted ?? 0),
    wht_amount: Number(row.wht_amount ?? 0),
    created_at: String(row.created_at ?? ""),
    reference_no: String(row.reference_no ?? "").trim(),
    net_before_vat: Number(row.net_before_vat ?? 0),
    vat_type: row.vat_type ? String(row.vat_type) : null,
    attachments: row.attachments ?? null,
    original_receipt_url: row.original_receipt_url ? String(row.original_receipt_url) : null,
  };
}

function stampDuplicateCounts(bills: OpenSalesBill[]): OpenSalesBill[] {
  const counts = new Map<string, number>();
  for (const bill of bills) {
    const key = `${bill.doc_date}|${bill.linkable_amount.toFixed(2)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return bills.map((bill) => ({
    ...bill,
    same_amount_count:
      counts.get(`${bill.doc_date}|${bill.linkable_amount.toFixed(2)}`) ?? 1,
  }));
}

function orderCandidateBills(bills: OpenSalesBill[], description: string): OpenSalesBill[] {
  const text = description.toLowerCase();
  return [...bills].sort((left, right) => {
    const leftSlip =
      left.reference_no && text.includes(left.reference_no.toLowerCase()) ? 0 : 1;
    const rightSlip =
      right.reference_no && text.includes(right.reference_no.toLowerCase()) ? 0 : 1;
    if (leftSlip !== rightSlip) return leftSlip - rightSlip;
    return left.created_at.localeCompare(right.created_at);
  });
}

async function hideConvertedSalesOrders(
  supabase: Db,
  bills: OpenSalesBill[],
): Promise<OpenSalesBill[]> {
  const soIds = bills.filter((bill) => bill.doc_type === "SO").map((bill) => bill.id);
  if (soIds.length === 0) return bills;
  const hidden = new Set<string>();
  for (let index = 0; index < soIds.length; index += 80) {
    const slice = soIds.slice(index, index + 80);
    const { data, error } = await supabase
      .from("documents")
      .select("ref_document_id")
      .in("ref_document_id", slice)
      .in("doc_type", [...CONVERTED_CHILD_DOC_TYPES])
      .in("status", ["ISSUED", "COMPLETED", "PAID"]);
    if (error) {
      if (isSchemaMiss(error.message)) return bills;
      throw new Error(error.message);
    }
    for (const row of data ?? []) hidden.add(String(row.ref_document_id ?? ""));
  }
  return bills.filter((bill) => !(bill.doc_type === "SO" && hidden.has(bill.id)));
}

async function loadReconcileCandidates(
  supabase: Db,
): Promise<{ bills: OpenSalesBill[]; error: string | null }> {
  const rpcClient = supabase as unknown as {
    rpc: (
      fn: "get_reconcile_candidate_documents",
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const rpc = await rpcClient.rpc("get_reconcile_candidate_documents");
  if (!rpc.error) {
    const rows = (Array.isArray(rpc.data) ? rpc.data : []) as Record<string, unknown>[];
    const kept = rows.filter((row) => {
      const channel = row.payment_channel ? String(row.payment_channel) : "";
      if (!channel) return true;
      return channel === "COMPANY_BANK" || row.is_swept_to_company === true;
    });
    const rpcAmounts = new Map<string, number>();
    for (const row of kept) {
      if (row.reconcilable_amount == null || row.reconcilable_amount === "") continue;
      const amount = Number(row.reconcilable_amount);
      if (!Number.isFinite(amount)) continue;
      rpcAmounts.set(String(row.id ?? ""), roundMoney(amount));
    }
    const hydrated = await hydrateBills(
      supabase,
      kept.map((row) => asRawBill(row)),
    );
    for (const bill of hydrated) {
      const rpcAmount = rpcAmounts.get(bill.id);
      if (rpcAmount != null) bill.linkable_amount = rpcAmount;
    }
    const bills = await hideConvertedSalesOrders(supabase, hydrated);
    const enriched = await enrichOpenBillsFromDocuments(supabase, bills);
    return {
      bills: enriched.filter((bill) => bill.linkable_amount > MONEY_EPSILON),
      error: null,
    };
  }
  if (!isSchemaMiss(rpc.error.message) && !/Could not find the function/i.test(rpc.error.message)) {
    return { bills: [], error: rpc.error.message };
  }

  const { data, error } = await supabase
    .from("documents")
    .select(BILL_SELECT)
    .in("doc_type", [...SALES_DOC_TYPES])
    .in("status", [...OPEN_DOC_STATUSES])
    .or("payment_channel.eq.COMPANY_BANK,is_swept_to_company.eq.true")
    .order("created_at", { ascending: true })
    .limit(800);
  if (error) return { bills: [], error: error.message };
  const bills = await hideConvertedSalesOrders(
    supabase,
    await hydrateBills(
      supabase,
      (data ?? []).map((row) => asRawBill(row as Record<string, unknown>)),
    ),
  );
  return {
    bills: bills.filter((bill) => bill.linkable_amount > MONEY_EPSILON),
    error: null,
  };
}

function isCompanyBankReceipt(row: RawBill): boolean {
  return row.payment_channel === "COMPANY_BANK" || row.is_swept_to_company === true;
}

async function enrichOpenBillsFromDocuments(
  supabase: Db,
  bills: OpenSalesBill[],
): Promise<OpenSalesBill[]> {
  if (bills.length === 0) return bills;
  const extras = new Map<string, Record<string, unknown>>();
  const ids = bills.map((bill) => bill.id);
  for (let index = 0; index < ids.length; index += 80) {
    const slice = ids.slice(index, index + 80);
    const { data, error } = await supabase
      .from("documents")
      .select("id, net_before_vat, vat_type, attachments, original_receipt_url, status, contact_id")
      .in("id", slice);
    if (error) {
      if (isSchemaMiss(error.message) || isMissingColumn(error.message)) return bills;
      throw new Error(error.message);
    }
    for (const row of data ?? []) extras.set(String(row.id), row as Record<string, unknown>);
  }
  return bills.map((bill) => {
    const extra = extras.get(bill.id);
    if (!extra) return bill;
    const meta = readMobilePosMeta(extra.attachments);
    return {
      ...bill,
      contact_id: extra.contact_id ? String(extra.contact_id) : bill.contact_id ?? null,
      net_before_vat: roundMoney(Number(extra.net_before_vat ?? bill.net_before_vat ?? 0)),
      vat_type: extra.vat_type ? String(extra.vat_type) : bill.vat_type ?? null,
      slip_url: extra.original_receipt_url
        ? String(extra.original_receipt_url)
        : bill.slip_url ?? null,
      is_draft: String(extra.status ?? "") === "DRAFT" || bill.is_draft === true,
      staff_name: bill.staff_name ?? meta.staff_name,
      transfer_time_hhmm: bill.transfer_time_hhmm ?? meta.transfer_time_hhmm,
      sender_account_masked: bill.sender_account_masked ?? meta.sender_account_masked,
    };
  });
}

const BILL_SELECT =
  "id, doc_no, doc_type, doc_date, created_at, reference_no, sales_channel, contact_id, ecommerce_order_no, grand_total, paid_amount, deposit_deducted, wht_amount, payment_status, status, payment_channel, is_swept_to_company, net_before_vat, vat_type, attachments, original_receipt_url";
const CONVERTED_CHILD_DOC_TYPES = ["CS_TAX", "TAX_INV", "INV_DO", "ABB"] as const;
const PURCHASE_DOC_TYPES = ["PO", "AP_TAX", "AP_INV", "AP_CASH", "DEP_OUT", "PAY"] as const;

function digitsOnly(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

function readMobilePosMeta(attachments: unknown): {
  staff_name: string | null;
  transfer_time_hhmm: string | null;
  sender_account_masked: string | null;
} {
  if (!Array.isArray(attachments)) {
    return { staff_name: null, transfer_time_hhmm: null, sender_account_masked: null };
  }
  for (const item of attachments) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (row.kind !== "MOBILE_POS_META") continue;
    return {
      staff_name: String(row.staff_name ?? "").trim() || null,
      transfer_time_hhmm: String(row.transfer_time_hhmm ?? "").trim() || null,
      sender_account_masked: String(row.sender_account_masked ?? "").trim() || null,
    };
  }
  return { staff_name: null, transfer_time_hhmm: null, sender_account_masked: null };
}

function minutesBetween(left: string, right: string): number | null {
  const parse = (value: string) => {
    const match = /(\d{1,2}):(\d{2})/.exec(value);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const a = parse(left);
  const b = parse(right);
  if (a == null || b == null) return null;
  return Math.abs(a - b);
}

function billDateFits(bill: OpenSalesBill, txDate: string): boolean {
  if (bill.doc_date > shiftIso(txDate, 7)) return false;
  const credit = bill.doc_type === "TAX_INV" || bill.doc_type === "INV_DO" || bill.doc_type === "SO";
  const lookback = credit ? 90 : 7;
  return bill.doc_date >= shiftIso(txDate, -lookback);
}

function baseBeforeVat(bill: OpenSalesBill): number {
  if (Number(bill.net_before_vat) > 0) return roundMoney(Number(bill.net_before_vat));
  if (bill.vat_type === "INCLUSIVE" || bill.vat_type === "EXCLUSIVE") {
    return roundMoney(bill.grand_total / 1.07);
  }
  return roundMoney(bill.grand_total);
}

async function loadMobilePosDraftBills(
  supabase: Db,
  txDate: string,
): Promise<OpenSalesBill[]> {
  const from = shiftIso(txDate, -7);
  const to = shiftIso(txDate, 7);
  const { data, error } = await supabase
    .from("documents")
    .select(BILL_SELECT)
    .eq("doc_type", "ABB")
    .eq("status", "DRAFT")
    .eq("sales_channel", "STORE")
    .eq("payment_channel", "COMPANY_BANK")
    .gte("doc_date", from)
    .lte("doc_date", to)
    .order("created_at", { ascending: true })
    .limit(80);
  if (error || !data) return [];
  const rows = data.map((row) => asRawBill(row as Record<string, unknown>));
  const hydrated = await hydrateBills(supabase, rows);
  return hydrated.map((bill, index) => {
    const meta = readMobilePosMeta(rows[index]?.attachments);
    return {
      ...bill,
      is_draft: true,
      staff_name: meta.staff_name,
      transfer_time_hhmm: meta.transfer_time_hhmm,
      sender_account_masked: meta.sender_account_masked,
      slip_url: rows[index]?.original_receipt_url ?? bill.slip_url ?? null,
      linkable_amount: bill.grand_total,
    };
  });
}

async function findRememberedContactIds(
  supabase: Db,
  line: BankStatementLineView,
): Promise<{ contactId: string; label: string }[]> {
  const hits: { contactId: string; label: string }[] = [];
  const account = digitsOnly(line.sender_account_no);
  if (account) {
    const accounts = await fetchAllPages<{
      contact_id: string;
      account_no: string | null;
    }>((from, to) =>
      supabase
        .from("contact_bank_accounts")
        .select("contact_id, account_no")
        .eq("is_active", true)
        .order("id", { ascending: true })
        .range(from, to),
    );
    for (const row of accounts.data) {
      if (digitsOnly(row.account_no) === account || digitsOnly(row.account_no).endsWith(account) || account.endsWith(digitsOnly(row.account_no))) {
        hits.push({ contactId: String(row.contact_id), label: account });
      }
    }
  }
  const senderName = String(line.sender_name ?? "").trim();
  if (senderName) {
    const { data } = await supabase
      .from("contacts")
      .select("id, company_name, nickname")
      .eq("is_active", true)
      .ilike("company_name", `%${senderName.replace(/[%_]/g, " ")}%`)
      .limit(8);
    for (const row of data ?? []) {
      hits.push({
        contactId: String(row.id),
        label: String(row.nickname ?? "").trim() || String(row.company_name ?? senderName),
      });
    }
  }
  const unique = new Map<string, string>();
  for (const hit of hits) unique.set(hit.contactId, hit.label);
  return [...unique.entries()].map(([contactId, label]) => ({ contactId, label }));
}

async function loadContactOpenBills(
  supabase: Db,
  contactId: string,
  txDate: string,
): Promise<OpenSalesBill[]> {
  const { data, error } = await supabase
    .from("documents")
    .select(BILL_SELECT)
    .eq("contact_id", contactId)
    .in("doc_type", [...SALES_DOC_TYPES])
    .in("status", [...OPEN_DOC_STATUSES])
    .gte("doc_date", shiftIso(txDate, -120))
    .lte("doc_date", shiftIso(txDate, 7))
    .order("doc_date", { ascending: true })
    .limit(40);
  if (error || !data) return [];
  const bills = await hydrateBills(
    supabase,
    data.map((row) => asRawBill(row as Record<string, unknown>)),
  );
  return bills.filter((bill) => bill.linkable_amount > MONEY_EPSILON);
}

function findCombo(
  bills: OpenSalesBill[],
  remaining: number,
): OpenSalesBill[] | null {
  for (let i = 0; i < bills.length; i += 1) {
    for (let j = i + 1; j < bills.length; j += 1) {
      if (sameMoney(bills[i].linkable_amount + bills[j].linkable_amount, remaining)) {
        return [bills[i], bills[j]];
      }
      for (let k = j + 1; k < bills.length; k += 1) {
        if (
          sameMoney(
            bills[i].linkable_amount + bills[j].linkable_amount + bills[k].linkable_amount,
            remaining,
          )
        ) {
          return [bills[i], bills[j], bills[k]];
        }
      }
    }
  }
  return null;
}

export async function suggestBillMatches(
  statementLineId: string,
): Promise<SuggestBillMatchesResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const supabase = createSupabaseServerClient();
    const { data: lineRow, error: lineError } = await supabase
      .from("bank_statement_lines")
      .select(
        "id, tx_date, tx_time, tx_code, description, payer_hint, deposit_amount, matched_amount, reconcile_status, channel",
      )
      .eq("id", statementLineId)
      .maybeSingle();
    if (lineError || !lineRow) {
      return { data: [], error: lineError?.message ?? "ไม่พบรายการเดินบัญชี" };
    }
    const line = mapLine(lineRow as Record<string, unknown>);
    const remaining = roundMoney(line.deposit_amount - line.matched_amount);
    if (remaining <= MONEY_EPSILON) return { data: [], error: null };

    const loaded = await loadReconcileCandidates(supabase);
    if (loaded.error) return { data: [], error: loaded.error };
    const drafts = await loadMobilePosDraftBills(supabase, line.tx_date);
    const remembered = await findRememberedContactIds(supabase, line);
    const rememberedBills: OpenSalesBill[] = [];
    for (const hit of remembered) {
      rememberedBills.push(...(await loadContactOpenBills(supabase, hit.contactId, line.tx_date)));
    }

    const refs = [
      ...(line.description.match(/[A-Z]{2,6}-\d{4}-\d{3,5}/g) ?? []),
      ...(line.description.match(/(?:SP|LZ)\d{2}\/\d{2,4}/gi) ?? []),
    ];
    let extra: RawBill[] = [];
    if (refs.length > 0) {
      const { data: named } = await supabase
        .from("documents")
        .select(BILL_SELECT)
        .in("doc_no", refs.slice(0, 20))
        .in("doc_type", [...SALES_DOC_TYPES])
        .limit(20);
      extra = (named ?? []).map((row) => asRawBill(row as Record<string, unknown>));
    }

    const extraBills = (
      await hydrateBills(
        supabase,
        extra.filter(isCompanyBankReceipt),
      )
    ).filter((bill) => bill.linkable_amount > MONEY_EPSILON);
    const merged = new Map<string, OpenSalesBill>();
    for (const bill of [...rememberedBills, ...drafts, ...loaded.bills, ...extraBills]) {
      merged.set(bill.id, bill);
    }
    const bills = stampDuplicateCounts(
      orderCandidateBills([...merged.values()], line.description),
    );

    const suggestions: BillMatchSuggestion[] = [];
    const rememberedIds = new Set(rememberedBills.map((bill) => bill.id));
    const rememberedLabel = remembered[0]?.label ?? "";

    for (const hit of remembered) {
      const contactBills = rememberedBills.filter((bill) => bill.contact_id === hit.contactId);
      const combo = findCombo(contactBills, remaining);
      if (combo) {
        for (const bill of combo) {
          suggestions.push({
            ...bill,
            reason: `📌 จำบัญชีผู้โอนได้ (${hit.label}) · ชุด ${combo.length} บิลรวมยอดตรง`,
            suggested_amount: bill.linkable_amount,
            suggested_fee: 0,
          });
        }
      }
    }

    for (const bill of bills) {
      if (suggestions.some((row) => row.id === bill.id)) continue;
      const dated = billDateFits(bill, line.tx_date);
      const docHit = line.description.includes(bill.doc_no);
      const memoryPrefix = rememberedIds.has(bill.id)
        ? `📌 จำบัญชีผู้โอนได้ (${rememberedLabel}) · `
        : "";
      if (bill.is_draft) {
        const amountHit = sameMoney(bill.linkable_amount, remaining);
        const accountScore = scoreMaskedAccountMatch(
          line.sender_account_no,
          bill.sender_account_masked,
        );
        const timeGap = minutesBetween(line.tx_time, bill.transfer_time_hhmm ?? "");
        if (amountHit || accountScore > 0 || (timeGap != null && timeGap <= 20)) {
          suggestions.push({
            ...bill,
            reason: `📱 ร่างบิลขายปลีกมือถือ (${bill.staff_name || "หน้าร้าน"})${
              bill.transfer_time_hhmm ? ` · ${bill.transfer_time_hhmm} น.` : ""
            }`,
            suggested_amount: bill.linkable_amount,
            suggested_fee: 0,
          });
        }
        continue;
      }
      if (dated && sameMoney(bill.linkable_amount, remaining)) {
        suggestions.push({
          ...bill,
          reason:
            memoryPrefix +
            (bill.same_amount_count > 1
              ? `ยอด ${bill.linkable_amount.toFixed(2)} ซ้ำ ${bill.same_amount_count} บิลในวันนี้ — ยืนยันเอง`
              : "ยอดตรงกับเงินฝาก"),
          suggested_amount: bill.linkable_amount,
          suggested_fee: 0,
        });
        continue;
      }
      if (dated) {
        const base = baseBeforeVat(bill);
        let whtHit = false;
        for (const rate of [1, 2, 3, 5]) {
          const whtAmount = roundMoney(base * (rate / 100));
          const expectedTransfer = roundMoney(bill.linkable_amount - whtAmount);
          if (sameMoney(expectedTransfer, remaining)) {
            suggestions.push({
              ...bill,
              reason:
                memoryPrefix +
                `ตรงยอดบิลหลังหัก ณ ที่จ่าย ${rate}% (ฐานก่อน VAT ฿${base.toFixed(2)} · หัก ฿${whtAmount.toFixed(2)})`,
              suggested_amount: bill.linkable_amount,
              suggested_fee: whtAmount,
              suggested_wht_rate: rate,
            });
            whtHit = true;
            break;
          }
        }
        if (whtHit) continue;
      }
      if (docHit || rememberedIds.has(bill.id)) {
        suggestions.push({
          ...bill,
          reason: rememberedIds.has(bill.id)
            ? `📌 จำบัญชีผู้โอนได้ (${rememberedLabel})`
            : "เลขที่เอกสารอยู่ในรายการเดินบัญชี",
          suggested_amount: Math.min(bill.linkable_amount, remaining),
          suggested_fee: 0,
        });
      }
    }

    suggestions.sort((left, right) => {
      const rank = (reason: string) =>
        reason.startsWith("📌") ? 0 : reason.startsWith("📱") ? 1 : reason.includes("ยอดตรง") ? 2 : reason.includes("หัก") ? 3 : 4;
      return rank(left.reason) - rank(right.reason);
    });
    return { data: suggestions.slice(0, 12), error: null };
  } catch (error) {
    return {
      data: [],
      error: error instanceof Error ? error.message : "ค้นหาบิลที่ตรงกันไม่สำเร็จ",
    };
  }
}

export async function searchOpenSalesBills(
  input: SearchOpenBillsInput,
): Promise<SearchOpenBillsResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const supabase = createSupabaseServerClient();
    const keyword = input.keyword?.trim().toLowerCase() ?? "";
    const channel = input.sales_channel?.trim() || "";
    const loaded = await loadReconcileCandidates(supabase);
    if (loaded.error) return { data: [], error: loaded.error };
    const txDate = input.tx_date?.slice(0, 10) ?? "";
    const drafts = /^\d{4}-\d{2}-\d{2}$/.test(txDate)
      ? await loadMobilePosDraftBills(supabase, txDate)
      : [];
    const from = /^\d{4}-\d{2}-\d{2}$/.test(txDate) ? shiftIso(txDate, -31) : "";
    const to = /^\d{4}-\d{2}-\d{2}$/.test(txDate) ? shiftIso(txDate, 31) : "";
    const bills = [...drafts, ...loaded.bills].filter((bill) => {
      if (channel === "STORE") {
        if (!["STORE", "DIRECT", "RETAIL", "WHOLESALE"].includes(bill.sales_channel ?? "")) {
          return false;
        }
      } else if (channel && bill.sales_channel !== channel) {
        return false;
      }
      if (!keyword && from && (bill.doc_date < from || bill.doc_date > to)) return false;
      if (!keyword) return true;
      const haystack = `${bill.doc_no} ${bill.reference_no} ${bill.customer_label ?? ""} ${bill.doc_type} ${bill.staff_name ?? ""}`.toLowerCase();
      return haystack.includes(keyword);
    });
    return {
      data: stampDuplicateCounts(
        orderCandidateBills(bills, input.description ?? ""),
      ).slice(0, 40),
      error: null,
    };
  } catch (error) {
    return {
      data: [],
      error: error instanceof Error ? error.message : "ค้นหาบิลขายไม่สำเร็จ",
    };
  }
}

export async function autoMatchUniqueDeposits(): Promise<AutoMatchUniqueResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const supabase = createSupabaseServerClient();
    const loaded = await loadReconcileCandidates(supabase);
    if (loaded.error) return { data: null, error: loaded.error };
    const { data: lineRows, error: lineError } = await supabase
      .from("bank_statement_lines")
      .select("id, tx_date, deposit_amount, matched_amount, reconcile_status")
      .gt("deposit_amount", 0)
      .in("reconcile_status", ["UNMATCHED", "PARTIAL"])
      .order("tx_date", { ascending: true })
      .limit(400);
    if (lineError) return { data: null, error: lineError.message };

    const openLines = (lineRows ?? [])
      .map((row) => ({
        id: String(row.id ?? ""),
        tx_date: String(row.tx_date ?? "").slice(0, 10),
        remaining: roundMoney(
          Number(row.deposit_amount ?? 0) - Number(row.matched_amount ?? 0),
        ),
      }))
      .filter((line) => line.remaining > MONEY_EPSILON);
    const lineCounts = new Map<string, number>();
    for (const line of openLines) {
      const key = `${line.tx_date}|${line.remaining.toFixed(2)}`;
      lineCounts.set(key, (lineCounts.get(key) ?? 0) + 1);
    }

    const usedBills = new Set<string>();
    let matched = 0;
    let skipped = 0;
    const errors: string[] = [];
    for (const line of openLines) {
      const key = `${line.tx_date}|${line.remaining.toFixed(2)}`;
      const candidates = loaded.bills.filter(
        (bill) =>
          !usedBills.has(bill.id) &&
          bill.doc_date === line.tx_date &&
          bill.linkable_amount.toFixed(2) === line.remaining.toFixed(2),
      );
      if ((lineCounts.get(key) ?? 0) !== 1 || candidates.length !== 1) {
        skipped += 1;
        continue;
      }
      const bill = candidates[0];
      const result = await confirmBankMatch({
        statement_line_id: line.id,
        allocations: [{ document_id: bill.id, allocated_amount: bill.linkable_amount }],
        platform_fee_diff: 0,
      });
      if (result.error || !result.data) {
        errors.push(`${bill.doc_no}: ${result.error ?? "ชนยอดไม่สำเร็จ"}`);
        skipped += 1;
        continue;
      }
      usedBills.add(bill.id);
      matched += 1;
    }
    return { data: { matched, skipped, errors }, error: null };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ชนยอดอัตโนมัติไม่สำเร็จ",
    };
  }
}

export async function reclassifyDocumentPaymentChannel(
  input: ReclassifyPaymentChannelInput,
): Promise<{ data: { document_id: string } | null; error: string | null }> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const documentId = input.document_id?.trim() ?? "";
    if (!documentId) return { data: null, error: "ไม่พบเอกสาร" };
    if (input.payment_channel !== "CASH" && input.payment_channel !== "OTHER_BANK") {
      return { data: null, error: "ช่องทางที่เลือกไม่รองรับ" };
    }
    const supabase = createSupabaseServerClient();
    const rpcClient = supabase as unknown as {
      rpc: (
        fn: "reclassify_document_payment_channel",
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const saved = await rpcClient.rpc("reclassify_document_payment_channel", {
      p_document_id: documentId,
      p_new_channel: input.payment_channel,
      p_bank_account_id: input.bank_account_id?.trim() || null,
    });
    if (saved.error) return { data: null, error: saved.error.message };
    revalidatePath("/sales");
    revalidatePath("/sales/reconcile");
    revalidatePath("/finance/deposits");
    return { data: { document_id: documentId }, error: null };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ย้ายช่องทางรับเงินไม่สำเร็จ",
    };
  }
}

export async function unmatchBankStatementLine(
  statementLineId: string,
): Promise<ConfirmBankMatchResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const lineId = statementLineId?.trim() ?? "";
    if (!lineId) return { data: null, error: "ไม่พบรายการเดินบัญชี" };
    const supabase = createSupabaseServerClient();
    const released = await callUnmatchAllocationRpc(supabase, lineId, null);
    if (released.handled) {
      if (released.result.error) return released.result;
      const clearError = await clearStatementMatchFlags(supabase, lineId);
      if (clearError) return { data: null, error: clearError };
      return released.result;
    }
    const { data: allocations, error: allocationError } = await supabase
      .from("bank_reconciliation_allocations")
      .select("id, document_id, allocated_amount")
      .eq("statement_line_id", lineId);
    if (allocationError && !isSchemaMiss(allocationError.message)) {
      return { data: null, error: allocationError.message };
    }

    const creditTypes = new Set(["SO", "INV_DO", "TAX_INV"]);
    const snapshots: { id: string; docNo: string; paid: number; status: string }[] = [];
    for (const row of allocations ?? []) {
      const documentId = String(row.document_id ?? "");
      const amount = roundMoney(Number(row.allocated_amount ?? 0));
      if (!documentId || amount <= 0) continue;
      const { data: doc, error } = await supabase
        .from("documents")
        .select("id, doc_no, doc_type, grand_total, paid_amount, deposit_deducted, payment_status")
        .eq("id", documentId)
        .maybeSingle();
      if (error || !doc) continue;
      if (!creditTypes.has(String(doc.doc_type ?? ""))) continue;
      const paid = roundMoney(Number(doc.paid_amount ?? 0));
      const nextPaid = roundMoney(Math.max(0, paid - amount));
      const grand = roundMoney(Number(doc.grand_total ?? 0));
      const deposit = roundMoney(Number(doc.deposit_deducted ?? 0));
      const nextStatus = paymentCoversBill(nextPaid, deposit, grand, String(doc.doc_type ?? ""))
        ? "PAID"
        : nextPaid > MONEY_EPSILON
          ? "PARTIAL"
          : "UNPAID";
      snapshots.push({
        id: documentId,
        docNo: String(doc.doc_no ?? ""),
        paid,
        status: String(doc.payment_status ?? ""),
      });
      const { error: updateError } = await supabase
        .from("documents")
        .update({
          paid_amount: nextPaid,
          payment_status: nextStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", documentId);
      if (updateError) {
        await restorePayments(supabase, snapshots.slice(0, -1));
        return { data: null, error: updateError.message };
      }
      await syncPaymentToDocHeader(supabase, {
        documentId,
        docNo: String(doc.doc_no ?? ""),
        paidAmount: nextPaid,
        paymentStatus: nextStatus,
      });
    }

    if ((allocations ?? []).length > 0) {
      const { error: deleteError } = await supabase
        .from("bank_reconciliation_allocations")
        .delete()
        .eq("statement_line_id", lineId);
      if (deleteError) {
        await restorePayments(supabase, snapshots);
        return { data: null, error: deleteError.message };
      }
    }

    const lineError = await clearStatementMatchFlags(supabase, lineId);
    if (lineError) return { data: null, error: lineError };

    revalidatePath("/sales");
    revalidatePath("/sales/reconcile");
    return {
      data: { reconcile_status: "UNMATCHED", matched_amount: 0, warnings: [] },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ยกเลิกการชนยอดไม่สำเร็จ",
    };
  }
}

export async function unmatchStatementLineAllocation(
  statementLineId: string,
  documentId?: string | null,
): Promise<ConfirmBankMatchResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const lineId = statementLineId?.trim() ?? "";
    const docId = documentId?.trim() ?? "";
    if (!lineId) return { data: null, error: "ไม่พบรายการเดินบัญชี" };
    if (!docId) return unmatchBankStatementLine(lineId);
    const supabase = createSupabaseServerClient();
    const released = await callUnmatchAllocationRpc(supabase, lineId, docId);
    if (released.handled) return released.result;
    return unmatchOneAllocationLocal(supabase, lineId, docId);
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ยกเลิกการชนยอดไม่สำเร็จ",
    };
  }
}

async function clearStatementMatchFlags(supabase: Db, lineId: string): Promise<string | null> {
  const unmatchPatch: Record<string, unknown> = {
    matched_amount: 0,
    reconcile_status: "UNMATCHED",
    match_status: "UNMATCHED",
    match_type: null,
    notes: null,
    expense_memo: null,
  };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const updated = await supabase.from("bank_statement_lines").update(unmatchPatch as never).eq("id", lineId);
    if (!updated.error) return null;
    const missing = isMissingColumn(updated.error.message);
    if (missing && missing in unmatchPatch) {
      delete unmatchPatch[missing];
      continue;
    }
    return updated.error.message;
  }
  return "ปลดสถานะรายการเดินบัญชีไม่สำเร็จ";
}

async function callUnmatchAllocationRpc(
  supabase: Db,
  lineId: string,
  documentId: string | null,
): Promise<{ handled: boolean; result: ConfirmBankMatchResult }> {
  const rpcClient = supabase as unknown as {
    rpc: (
      fn: "unmatch_statement_line_allocation",
      args: { p_statement_line_id: string; p_document_id: string | null },
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const saved = await rpcClient.rpc("unmatch_statement_line_allocation", {
    p_statement_line_id: lineId,
    p_document_id: documentId,
  });
  if (!saved.error) {
    revalidatePath("/sales");
    revalidatePath("/sales/reconcile");
    const payload = (saved.data ?? {}) as Record<string, unknown>;
    return {
      handled: true,
      result: {
        data: {
          reconcile_status: String(payload.reconcile_status ?? "UNMATCHED"),
          matched_amount: roundMoney(Number(payload.matched_amount ?? 0)),
          warnings: [],
        },
        error: null,
      },
    };
  }
  if (isMissingFunction(saved.error.message)) {
    return { handled: false, result: { data: null, error: saved.error.message } };
  }
  return { handled: true, result: { data: null, error: saved.error.message } };
}

async function unmatchOneAllocationLocal(
  supabase: Db,
  lineId: string,
  documentId: string,
): Promise<ConfirmBankMatchResult> {
  const { data: allocation, error: allocationError } = await supabase
    .from("bank_reconciliation_allocations")
    .select("id, document_id, allocated_amount")
    .eq("statement_line_id", lineId)
    .eq("document_id", documentId)
    .maybeSingle();
  if (allocationError) return { data: null, error: allocationError.message };
  if (!allocation) return { data: null, error: "ไม่พบคู่ชนยอดของบิลนี้" };

  const amount = roundMoney(Number(allocation.allocated_amount ?? 0));
  const creditTypes = new Set(["SO", "INV_DO", "TAX_INV"]);
  const snapshots: { id: string; docNo: string; paid: number; status: string }[] = [];
  const { data: doc } = await supabase
    .from("documents")
    .select("id, doc_no, doc_type, grand_total, paid_amount, deposit_deducted, payment_status")
    .eq("id", documentId)
    .maybeSingle();
  if (doc && creditTypes.has(String(doc.doc_type ?? "")) && amount > 0) {
    const paid = roundMoney(Number(doc.paid_amount ?? 0));
    const nextPaid = roundMoney(Math.max(0, paid - amount));
    const grand = roundMoney(Number(doc.grand_total ?? 0));
    const deposit = roundMoney(Number(doc.deposit_deducted ?? 0));
    const nextStatus = paymentCoversBill(nextPaid, deposit, grand, String(doc.doc_type ?? ""))
      ? "PAID"
      : nextPaid > MONEY_EPSILON
        ? "PARTIAL"
        : "UNPAID";
    snapshots.push({
      id: documentId,
      docNo: String(doc.doc_no ?? ""),
      paid,
      status: String(doc.payment_status ?? ""),
    });
    const { error: updateError } = await supabase
      .from("documents")
      .update({
        paid_amount: nextPaid,
        payment_status: nextStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("id", documentId);
    if (updateError) return { data: null, error: updateError.message };
    await syncPaymentToDocHeader(supabase, {
      documentId,
      docNo: String(doc.doc_no ?? ""),
      paidAmount: nextPaid,
      paymentStatus: nextStatus,
    });
  }

  const { error: deleteError } = await supabase
    .from("bank_reconciliation_allocations")
    .delete()
    .eq("id", allocation.id);
  if (deleteError) {
    await restorePayments(supabase, snapshots);
    return { data: null, error: deleteError.message };
  }

  const { data: remaining, error: remainingError } = await supabase
    .from("bank_reconciliation_allocations")
    .select("allocated_amount")
    .eq("statement_line_id", lineId);
  if (remainingError) return { data: null, error: remainingError.message };
  const matched = roundMoney(
    (remaining ?? []).reduce((sum, row) => sum + Number(row.allocated_amount ?? 0), 0),
  );
  const { data: lineRow } = await supabase
    .from("bank_statement_lines")
    .select("deposit_amount, withdrawal_amount")
    .eq("id", lineId)
    .maybeSingle();
  const deposit = roundMoney(Number(lineRow?.deposit_amount ?? 0));
  const withdrawal = roundMoney(Number(lineRow?.withdrawal_amount ?? 0));
  const movement = deposit > 0 ? deposit : withdrawal;
  const status =
    matched <= MONEY_EPSILON
      ? "UNMATCHED"
      : matched + MONEY_EPSILON >= movement && movement > 0
        ? "MATCHED"
        : "PARTIAL";
  const { error: lineError } = await supabase
    .from("bank_statement_lines")
    .update({
      matched_amount: matched,
      reconcile_status: status,
      ...(status === "UNMATCHED" ? { expense_memo: null } : {}),
    })
    .eq("id", lineId);
  if (lineError) return { data: null, error: lineError.message };
  revalidatePath("/sales");
  revalidatePath("/sales/reconcile");
  return { data: { reconcile_status: status, matched_amount: matched, warnings: [] }, error: null };
}

async function syncPaymentToDocHeader(
  supabase: Db,
  input: { documentId: string; docNo: string; paidAmount: number; paymentStatus: string },
): Promise<string | null> {
  let patch: Record<string, unknown> = {
    paid_amount: input.paidAmount,
    payment_status: input.paymentStatus,
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const byId = await supabase
      .from("doc_headers")
      .update(patch)
      .eq("id", input.documentId)
      .select("id");
    if (!byId.error && (byId.data ?? []).length > 0) return null;
    if (!byId.error) {
      const byNo = await supabase
        .from("doc_headers")
        .update(patch)
        .eq("doc_no", input.docNo)
        .select("id");
      if (!byNo.error) return null;
      const missingNo = isMissingColumn(byNo.error.message);
      if (missingNo && missingNo in patch) {
        delete patch[missingNo];
        patch = { ...patch };
        continue;
      }
      if (isSchemaMiss(byNo.error.message)) return null;
      return byNo.error.message;
    }
    const missing = isMissingColumn(byId.error.message);
    if (missing && missing in patch) {
      delete patch[missing];
      patch = { ...patch };
      continue;
    }
    if (isSchemaMiss(byId.error.message)) return null;
    return byId.error.message;
  }
  return null;
}

export async function confirmBankMatch(
  input: ConfirmBankMatchInput,
): Promise<ConfirmBankMatchResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const lineId = input.statement_line_id?.trim() ?? "";
    const allocations = Array.isArray(input.allocations) ? input.allocations : [];
    const fee = roundMoney(Number(input.platform_fee_diff ?? 0));
    if (!lineId) return { data: null, error: "ไม่พบรายการเดินบัญชี" };
    if (allocations.length === 0) return { data: null, error: "เลือกบิลอย่างน้อย 1 ใบ" };
    if (fee < 0) return { data: null, error: "ส่วนต่างค่าธรรมเนียมติดลบไม่ได้" };

    const seen = new Set<string>();
    for (const row of allocations) {
      if (!row.document_id || seen.has(row.document_id)) {
        return { data: null, error: "มีบิลซ้ำในรายการที่เลือก" };
      }
      seen.add(row.document_id);
      if (!Number.isFinite(row.allocated_amount) || row.allocated_amount <= 0) {
        return { data: null, error: "ยอดที่ตัดต้องมากกว่า 0" };
      }
    }

    const supabase = createSupabaseServerClient();
    const { data: lineRow, error: lineError } = await supabase
      .from("bank_statement_lines")
      .select("id, deposit_amount, matched_amount, reconcile_status, expense_memo")
      .eq("id", lineId)
      .maybeSingle();
    if (lineError || !lineRow) {
      return { data: null, error: lineError?.message ?? "ไม่พบรายการเดินบัญชี" };
    }
    const deposit = roundMoney(Number(lineRow.deposit_amount ?? 0));
    const matched = roundMoney(Number(lineRow.matched_amount ?? 0));
    const status = String(lineRow.reconcile_status ?? "UNMATCHED");
    if (deposit <= 0) return { data: null, error: "รายการนี้ไม่ใช่เงินฝาก" };
    if (status === "MATCHED" || deposit - matched <= MONEY_EPSILON) {
      return { data: null, error: "รายการนี้ชนยอดครบแล้ว" };
    }
    if (status === "SUSPENSE" || String(lineRow.expense_memo ?? "").startsWith("[SUSPENSE]")) {
      return { data: null, error: "รายการนี้พักรอพิสูจน์ผู้โอนอยู่ — ปลดจากบัญชีพักก่อนชนบิล" };
    }

    const { data: docs, error: docsError } = await supabase
      .from("documents")
      .select("id, doc_no, doc_type, status, grand_total, paid_amount, deposit_deducted, payment_status, contact_id")
      .in(
        "id",
        allocations.map((row) => row.document_id),
      );
    if (docsError) return { data: null, error: docsError.message };
    const byId = new Map(
      (docs ?? []).map((row) => [String(row.id), asRawBill(row as Record<string, unknown>)]),
    );
    const allocatedSums = await loadAllocatedSums(
      supabase,
      allocations.map((row) => row.document_id),
    );

    let gross = 0;
    const prepared: {
      allocation: BankMatchAllocationInput;
      bill: RawBill;
      paymentDelta: number;
      nextPaid: number;
      nextStatus: "PAID" | "PARTIAL";
    }[] = [];
    for (const allocation of allocations) {
      const bill = byId.get(allocation.document_id);
      if (!bill || !(SALES_DOC_TYPES as readonly string[]).includes(bill.doc_type)) {
        return { data: null, error: "พบบิลที่ไม่ใช่บิลขายที่ชนยอดได้" };
      }
      if (["DRAFT", "VOID", "CANCELLED"].includes(bill.status)) {
        return { data: null, error: `เอกสารถูกยกเลิกหรือยังเป็นร่าง: ${bill.doc_no}` };
      }
      const open = toOpenBill(bill, allocatedSums.get(bill.id) ?? 0, null);
      const amount = roundMoney(allocation.allocated_amount);
      if (amount - open.linkable_amount > MONEY_EPSILON) {
        return {
          data: null,
          error: `${bill.doc_no} ตัดได้ไม่เกิน ${open.linkable_amount.toFixed(2)} บาท`,
        };
      }
      gross = roundMoney(gross + amount);
      const delta = roundMoney(Math.min(amount, open.outstanding));
      const nextPaid = roundMoney(open.paid_amount + delta);
      prepared.push({
        allocation: { document_id: bill.id, allocated_amount: amount },
        bill,
        paymentDelta: delta,
        nextPaid,
        nextStatus: paymentCoversBill(
          nextPaid,
          open.deposit_deducted,
          open.grand_total,
          open.doc_type,
        )
          ? "PAID"
          : "PARTIAL",
      });
    }

    const cash = roundMoney(gross - fee);
    const room = roundMoney(deposit - matched);
    if (cash <= 0) {
      return { data: null, error: "ยอดบิลหลังหักส่วนต่างต้องมากกว่า 0" };
    }
    if (cash - room > MONEY_EPSILON) {
      return {
        data: null,
        error: `ยอดที่ตัด ${cash.toFixed(2)} เกินเงินฝากคงเหลือ ${room.toFixed(2)} — ใส่ส่วนต่างค่าธรรมเนียมให้ครบ`,
      };
    }

    const snapshots: { id: string; docNo: string; paid: number; status: string }[] = [];
    for (const row of prepared) {
      if (row.paymentDelta <= 0) continue;
      snapshots.push({
        id: row.bill.id,
        docNo: row.bill.doc_no,
        paid: roundMoney(Number(row.bill.paid_amount ?? 0)),
        status: row.bill.payment_status,
      });
      const { error } = await supabase
        .from("documents")
        .update({
          paid_amount: row.nextPaid,
          payment_status: row.nextStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.bill.id);
      if (error) {
        await restorePayments(supabase, snapshots.slice(0, -1));
        return { data: null, error: error.message };
      }
    }

    const allocationRows = prepared.map((row, index) => ({
      statement_line_id: lineId,
      document_id: row.bill.id,
      allocated_amount: row.allocation.allocated_amount,
      platform_fee_diff: index === 0 ? fee : 0,
      created_by: owner.userId,
    }));
    const insertedIds: string[] = [];
    for (const row of allocationRows) {
      const inserted = await insertFlexible(supabase, "bank_reconciliation_allocations", row);
      if (inserted.error || !inserted.id) {
        await supabase.from("bank_reconciliation_allocations").delete().in("id", insertedIds);
        await restorePayments(supabase, snapshots);
        return { data: null, error: inserted.error ?? "บันทึกการชนยอดไม่สำเร็จ" };
      }
      insertedIds.push(inserted.id);
    }

    const nextMatched = cash + MONEY_EPSILON >= room ? deposit : roundMoney(matched + cash);
    const nextReconcile = nextMatched + MONEY_EPSILON >= deposit ? "MATCHED" : "PARTIAL";
    const { error: lineUpdateError } = await supabase
      .from("bank_statement_lines")
      .update({
        matched_amount: nextMatched,
        reconcile_status: nextReconcile,
      })
      .eq("id", lineId);
    if (lineUpdateError) {
      await supabase.from("bank_reconciliation_allocations").delete().in("id", insertedIds);
      await restorePayments(supabase, snapshots);
      return { data: null, error: lineUpdateError.message };
    }

    const warnings: string[] = [];
    for (const row of prepared) {
      if (row.paymentDelta <= 0) continue;
      const headerError = await syncPaymentToDocHeader(supabase, {
        documentId: row.bill.id,
        docNo: row.bill.doc_no,
        paidAmount: row.nextPaid,
        paymentStatus: row.nextStatus,
      });
      if (headerError) warnings.push(`${row.bill.doc_no}: ${headerError}`);
    }

    await rememberPayerAccounts(supabase, lineId, allocations.map((row) => row.document_id));

    revalidatePath("/sales");
    revalidatePath("/sales/reconcile");
    return {
      data: {
        reconcile_status: nextReconcile,
        matched_amount: nextMatched,
        warnings,
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ยืนยันการชนยอดไม่สำเร็จ",
    };
  }
}

async function rememberPayerAccounts(
  supabase: Db,
  lineId: string,
  documentIds: string[],
): Promise<void> {
  const { data: lineRow } = await supabase
    .from("bank_statement_lines")
    .select("tx_code, description, channel")
    .eq("id", lineId)
    .maybeSingle();
  if (!lineRow) return;
  const meta = extractKtbCounterpartyMeta(
    String(lineRow.tx_code ?? ""),
    String(lineRow.description ?? ""),
    String(lineRow.channel ?? ""),
  );
  if (!meta.sender_account_no) return;
  if (String(lineRow.tx_code ?? "").toUpperCase() === "NMPSDP") return;
  if (/lazada|shopee/i.test(meta.sender_name ?? "")) return;

  for (const documentId of documentIds) {
    const { data: doc } = await supabase
      .from("documents")
      .select("contact_id")
      .eq("id", documentId)
      .maybeSingle();
    const contactId = String(doc?.contact_id ?? "").trim();
    if (!contactId) continue;
    const { data: contact } = await supabase
      .from("contacts")
      .select("id, company_name, nickname, is_walkin_default")
      .eq("id", contactId)
      .maybeSingle();
    if (!contact || contact.is_walkin_default === true) continue;
    const { data: existing } = await supabase
      .from("contact_bank_accounts")
      .select("id, account_no")
      .eq("contact_id", contactId)
      .eq("is_active", true);
    const already = (existing ?? []).some(
      (row) => digitsOnly(String(row.account_no ?? "")) === digitsOnly(meta.sender_account_no),
    );
    if (already) continue;
    const customerName =
      String(contact.nickname ?? "").trim() || String(contact.company_name ?? "").trim();
    await supabase.from("contact_bank_accounts").insert({
      contact_id: contactId,
      account_category: "CUSTOMER_PAYER",
      bank_code: meta.sender_bank_label || "OTHER",
      bank_name: meta.sender_bank_label || "บัญชีผู้โอนลูกค้า",
      account_no: meta.sender_account_no,
      account_name: meta.sender_name || customerName || meta.sender_account_no,
      is_default: false,
      is_active: true,
      notes: "จำอัตโนมัติจากการชนยอด Statement KTB",
    } as never);
  }
}

export async function approveMobileDraftAndConfirmMatchAction(input: {
  statement_line_id: string;
  draft_document_id: string;
  platform_fee_diff?: number;
}): Promise<ConfirmBankMatchResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const draftId = input.draft_document_id.trim();
    const lineId = input.statement_line_id.trim();
    if (!draftId || !lineId) return { data: null, error: "ไม่พบร่างบิลหรือรายการเดินบัญชี" };
    const issued = await issueDocument(draftId);
    if (issued.error || !issued.data) {
      return { data: null, error: issued.error ?? "ออกเลข ABB ไม่สำเร็จ" };
    }
    const supabase = createSupabaseServerClient();
    const { data: doc } = await supabase
      .from("documents")
      .select("id, grand_total")
      .eq("id", draftId)
      .maybeSingle();
    const amount = roundMoney(Number(doc?.grand_total ?? 0));
    return confirmBankMatch({
      statement_line_id: lineId,
      allocations: [{ document_id: draftId, allocated_amount: amount }],
      platform_fee_diff: roundMoney(Number(input.platform_fee_diff ?? 0)),
    });
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "ออกเลขและชนยอดไม่สำเร็จ",
    };
  }
}

export async function markStatementDepositSuspenseAction(input: {
  statement_line_id: string;
  suspense_note: string;
}): Promise<ConfirmBankMatchResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const lineId = input.statement_line_id.trim();
    if (!lineId) return { data: null, error: "ไม่พบรายการเดินบัญชี" };
    const supabase = createSupabaseServerClient();
    const { data: line, error: lineError } = await supabase
      .from("bank_statement_lines")
      .select("id, deposit_amount, matched_amount, reconcile_status")
      .eq("id", lineId)
      .maybeSingle();
    if (lineError || !line) return { data: null, error: lineError?.message ?? "ไม่พบรายการเดินบัญชี" };
    if (roundMoney(Number(line.deposit_amount ?? 0)) <= 0) {
      return { data: null, error: "พักได้เฉพาะรายการเงินฝาก" };
    }
    if (roundMoney(Number(line.matched_amount ?? 0)) > MONEY_EPSILON) {
      return { data: null, error: "รายการนี้ชนบิลไปแล้ว" };
    }
    const note = input.suspense_note.trim() || "เงินรับรอพิสูจน์ผู้โอน (ห้ามเปิดบิลขายสุ่ม)";
    const patch: Record<string, unknown> = {
      reconcile_status: "SUSPENSE",
      match_status: "SUSPENSE",
      match_type: "SUSPENSE_UNIDENTIFIED",
      notes: note,
      reconciled_by: owner.userId,
      reconciled_at: new Date().toISOString(),
      expense_memo: `[SUSPENSE] ${note}`,
    };
    let saved = false;
    let lastError = "";
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const updated = await supabase.from("bank_statement_lines").update(patch as never).eq("id", lineId);
      if (!updated.error) {
        saved = true;
        break;
      }
      lastError = updated.error.message;
      const missing = isMissingColumn(updated.error.message);
      if (missing && missing in patch) {
        delete patch[missing];
        continue;
      }
      break;
    }
    if (!saved) return { data: null, error: lastError || "พักรายการไม่สำเร็จ" };
    revalidatePath("/sales/reconcile");
    return {
      data: { reconcile_status: "SUSPENSE", matched_amount: 0, warnings: [] },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "พักรายการไม่สำเร็จ",
    };
  }
}

export async function searchOpenPurchaseBills(input: {
  keyword?: string;
  tx_date?: string;
}): Promise<SearchOpenBillsResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: [], error: owner.error };
    const supabase = createSupabaseServerClient();
    let query = supabase
      .from("documents")
      .select(BILL_SELECT)
      .in("doc_type", [...PURCHASE_DOC_TYPES])
      .not("status", "in", "(VOID,CANCELLED)")
      .order("doc_date", { ascending: false })
      .limit(80);
    const txDate = input.tx_date?.slice(0, 10) ?? "";
    const keyword = input.keyword?.trim().toLowerCase() ?? "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(txDate)) {
      query = query.gte("doc_date", shiftIso(txDate, -60)).lte("doc_date", shiftIso(txDate, 14));
    }
    const { data, error } = await query;
    if (error) return { data: [], error: error.message };
    const bills = (await hydrateBills(
      supabase,
      (data ?? []).map((row) => asRawBill(row as Record<string, unknown>)),
    ))
      .filter((bill) => bill.linkable_amount > MONEY_EPSILON)
      .filter((bill) => {
        if (!keyword) return true;
        const haystack = `${bill.doc_no} ${bill.customer_label ?? ""} ${bill.doc_type}`.toLowerCase();
        return haystack.includes(keyword);
      });
    return { data: bills.slice(0, 40), error: null };
  } catch (error) {
    return {
      data: [],
      error: error instanceof Error ? error.message : "ค้นหาเอกสารจ่ายไม่สำเร็จ",
    };
  }
}

export async function confirmWithdrawalRecord(
  input: ConfirmWithdrawalInput,
): Promise<ConfirmBankMatchResult> {
  try {
    const owner = await requireSessionUserId();
    if (!owner.ok) return { data: null, error: owner.error };
    const lineId = input.statement_line_id?.trim() ?? "";
    const memo = String(input.expense_memo ?? "").trim();
    const allocations = (input.allocations ?? []).filter(
      (row) => row.document_id && row.allocated_amount > 0,
    );
    if (!lineId) return { data: null, error: "ไม่พบรายการเดินบัญชี" };
    if (allocations.length === 0 && !memo) {
      return { data: null, error: "เลือกเอกสารจ่าย หรือกรอกบันทึกช่วยจำรายจ่าย" };
    }

    const supabase = createSupabaseServerClient();
    const { data: lineRow, error: lineError } = await supabase
      .from("bank_statement_lines")
      .select("id, withdrawal_amount, matched_amount, reconcile_status")
      .eq("id", lineId)
      .maybeSingle();
    if (lineError || !lineRow) {
      return { data: null, error: lineError?.message ?? "ไม่พบรายการเดินบัญชี" };
    }
    const withdrawal = roundMoney(Number(lineRow.withdrawal_amount ?? 0));
    const matched = roundMoney(Number(lineRow.matched_amount ?? 0));
    if (withdrawal <= 0) return { data: null, error: "รายการนี้ไม่ใช่ยอดจ่าย" };
    if (String(lineRow.reconcile_status ?? "") === "MATCHED") {
      return { data: null, error: "รายการนี้บันทึกยอดจ่ายแล้ว" };
    }

    const gross = roundMoney(
      allocations.reduce((sum, row) => sum + Number(row.allocated_amount ?? 0), 0),
    );
    if (gross - (withdrawal - matched) > MONEY_EPSILON) {
      return { data: null, error: "ยอดเอกสารจ่ายเกินยอดถอนคงเหลือ" };
    }

    for (const row of allocations) {
      const inserted = await insertFlexible(supabase, "bank_reconciliation_allocations", {
        statement_line_id: lineId,
        document_id: row.document_id,
        allocated_amount: roundMoney(row.allocated_amount),
        platform_fee_diff: 0,
        created_by: owner.userId,
      });
      if (inserted.error) return { data: null, error: inserted.error };
    }

    const covered =
      memo.length > 0 ||
      allocations.length === 0 ||
      gross + MONEY_EPSILON >= withdrawal - matched;
    const nextMatched = covered ? withdrawal : roundMoney(matched + gross);
    const { error: updateError } = await supabase
      .from("bank_statement_lines")
      .update({
        expense_memo: memo || null,
        tx_direction: "OUT",
        matched_amount: nextMatched,
        reconcile_status: covered ? "MATCHED" : "PARTIAL",
      })
      .eq("id", lineId);
    if (updateError) return { data: null, error: updateError.message };

    revalidatePath("/sales/reconcile");
    return {
      data: {
        reconcile_status: covered ? "MATCHED" : "PARTIAL",
        matched_amount: nextMatched,
        warnings: [],
      },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "บันทึกยอดจ่ายไม่สำเร็จ",
    };
  }
}

async function restorePayments(
  supabase: Db,
  snapshots: { id: string; docNo: string; paid: number; status: string }[],
): Promise<void> {
  for (const row of snapshots) {
    await supabase
      .from("documents")
      .update({ paid_amount: row.paid, payment_status: row.status })
      .eq("id", row.id);
    await syncPaymentToDocHeader(supabase, {
      documentId: row.id,
      docNo: row.docNo,
      paidAmount: row.paid,
      paymentStatus: row.status,
    });
  }
}
