import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { createClient } from "@/lib/supabase/server-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Row = Record<string, unknown>;
type PageError = { message?: string } | null;
type Query = {
  select: (columns: string) => {
    gte: (column: string, value: string) => {
      lte: (column: string, value: string) => {
        range: (from: number, to: number) => Promise<{ data: Row[] | null; error: PageError }>;
      };
    };
    eq: (column: string, value: string) => {
      range: (from: number, to: number) => Promise<{ data: Row[] | null; error: PageError }>;
    };
    range: (from: number, to: number) => Promise<{ data: Row[] | null; error: PageError }>;
  };
};

const ENTITIES = new Set(["SUPTHAVEE", "JASMINE_PLUS", "LIMWONWIWAT"]);

function monthBounds(year: number, month: number): { start: string; end: string } {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDate = new Date(Date.UTC(year, month, 0));
  const end = `${endDate.getUTCFullYear()}-${String(endDate.getUTCMonth() + 1).padStart(2, "0")}-${String(endDate.getUTCDate()).padStart(2, "0")}`;
  return { start, end };
}

async function pages(load: (from: number, to: number) => Promise<{ data: Row[] | null; error: PageError }>): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 0; page < 40; page += 1) {
    const from = page * 1000;
    const loaded = await load(from, from + 999);
    if (loaded.error) throw new Error(loaded.error.message || "อ่านข้อมูลรายเดือนไม่สำเร็จ");
    const chunk = loaded.data ?? [];
    rows.push(...chunk);
    if (chunk.length < 1000) break;
  }
  return rows;
}

function fileName(date: string, docNo: string, vendor: string, amount: number, url: string): string {
  const ext = (url.split("?")[0].split(".").pop() || "jpg").slice(0, 5);
  const safeVendor = vendor.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, "_").slice(0, 40) || "vendor";
  const ymd = date.replace(/-/g, "").slice(0, 8);
  return `${ymd}_${docNo || "DOC"}_${safeVendor}_${Number(amount || 0).toFixed(2)}.${ext}`;
}

async function jasminePayrollSheet(
  admin: { schema: (name: string) => { from: (table: string) => Query } },
  year: number,
  month: number,
  describe: (branchCode: string, paidId: unknown) => { vat_branch_code: string; branch_address: string; paid_from_bank_account: string },
): Promise<Row[]> {
  const periods = await pages((from, to) => admin.schema("fnb").from("payroll_periods").select("id, period_year, period_month, brand_code").range(from, to));
  const ids = new Set(periods.filter((row) => Number(row.period_year) === year && Number(row.period_month) === month).map((row) => String(row.id)));
  if (ids.size === 0) return [];
  const people = await pages((from, to) => admin.schema("fnb").from("employees").select("id, nickname, full_name_th").range(from, to));
  const names = new Map(people.map((row) => [String(row.id), String(row.nickname || row.full_name_th || "")]));
  let items: Row[] = [];
  try {
    items = await pages((from, to) => admin.schema("fnb").from("payroll_items").select("period_id, employee_id, branch_code, employment_type, gross_pay, sso_employee_amount, sso_employer_amount, net_pay, payout_status, paid_from_bank_account_id").range(from, to));
  } catch {
    items = await pages((from, to) => admin.schema("fnb").from("payroll_items").select("period_id, employee_id, branch_code, employment_type, gross_pay, sso_employee_amount, sso_employer_amount, net_pay, payout_status").range(from, to));
  }
  return items.filter((row) => ids.has(String(row.period_id))).map((item) => ({
    employee_name: names.get(String(item.employee_id)) || "",
    ...item,
    ...describe(String(item.branch_code ?? ""), item.paid_from_bank_account_id),
  }));
}

export async function GET(request: Request) {
  const session = await requireSuperAdmin();
  const url = new URL(request.url);
  const entity = url.searchParams.get("entity") || "";
  const year = Number(url.searchParams.get("year"));
  const month = Number(url.searchParams.get("month"));
  if (!ENTITIES.has(entity) || !year || month < 1 || month > 12) {
    return NextResponse.json({ error: "ระบุ entity, year และ month" }, { status: 400 });
  }
  const { start, end } = monthBounds(year, month);
  const admin = createClient() as unknown as {
    schema: (name: string) => { from: (table: string) => Query };
    from: (table: string) => Query;
  };
  const entityRow = await admin.schema("holding").from("legal_entities").select("id, entity_code, entity_name_th").eq("entity_code", entity).range(0, 1);
  const legal = (entityRow.data ?? [])[0] as { id?: string; entity_name_th?: string } | undefined;
  const slips = (await pages((from, to) => admin.schema("holding").from("line_payment_slip_drafts").select("id, draft_no, workspace_key, entity_code, branch_code, vendor_hint, matched_vendor_name, transfer_date, slip_amount, slip_image_urls, status").gte("transfer_date", start).lte("transfer_date", end).range(from, to)))
    .filter((row) => String(row.status ?? "") !== "CANCELLED");

  let sheets: Record<string, Row[]> = {};
  let files: { name: string; url: string }[] = [];
  if (entity === "SUPTHAVEE") {
    const documents = await pages((from, to) => admin.from("documents").select("doc_no, doc_date, doc_type, grand_total, sub_total, vat_amount, status, reference_no").gte("doc_date", start).lte("doc_date", end).range(from, to));
    const expenses = await pages((from, to) => admin.from("expenses").select("expense_no, doc_no, expense_date, vendor_name, accounting_tax_tier, net_amount, vat_amount, grand_total, wht_amount, attachment_url, receipt_url, payment_slip_url").gte("expense_date", start).lte("expense_date", end).range(from, to));
    sheets = {
      sales: documents.filter((row) => /ABB|INV|SO|CS|SALE/i.test(String(row.doc_type ?? "")) && !String(row.doc_type).startsWith("AP")),
      purchases: documents.filter((row) => /AP_|PO|REC|PURCHASE/i.test(String(row.doc_type ?? ""))),
      expenses_1_1: expenses.filter((row) => /1[._]1|CORP_VAT/i.test(String(row.accounting_tax_tier ?? ""))),
      expenses_1_2: expenses.filter((row) => /1[._]2|RECEIPT_1_2/i.test(String(row.accounting_tax_tier ?? ""))),
      expenses_1_3: expenses.filter((row) => /1[._]3|NO_ID|INTERNAL/i.test(String(row.accounting_tax_tier ?? ""))),
      slips: slips.filter((row) => row.workspace_key === "supthavee"),
    };
    const slipRows = sheets.slips ?? [];
    files = [
      ...slipRows.flatMap((row) => urlsOf(row.slip_image_urls).map((item) => ({ name: fileName(String(row.transfer_date ?? start), String(row.draft_no ?? ""), String(row.matched_vendor_name || row.vendor_hint || ""), Number(row.slip_amount) || 0, item), url: item }))),
      ...expenses.flatMap((row) => [row.attachment_url, row.receipt_url, row.payment_slip_url].filter((item) => typeof item === "string" && item).map((item) => ({ name: fileName(String(row.expense_date ?? start), String(row.expense_no || row.doc_no || ""), String(row.vendor_name ?? ""), Number(row.grand_total) || 0, String(item)), url: String(item) }))),
    ];
  } else if (entity === "JASMINE_PLUS") {
    const [closings, receipts, reimbursements, branches, banks] = await Promise.all([
      pages((from, to) => admin.schema("fnb").from("shift_closings").select("work_date, branch_code, shift_type, gross_sales, net_sales_inc_vat, vat_amount, status, slip_image_urls").gte("work_date", start).lte("work_date", end).range(from, to)),
      pages((from, to) => admin.schema("fnb").from("goods_receipts").select("gr_no, received_date, receiving_branch_code, vendor_name, grand_total, invoice_file_urls, payment_slip_url, tax_invoice_branch_code, paid_bank_account_id, paid_from_bank_account_id").gte("received_date", start).lte("received_date", end).range(from, to)),
      pages((from, to) => admin.schema("fnb").from("store_reimbursements").select("reimb_no, expense_date, branch_code, staff_name, vendor_or_purpose, total_amount, bill_image_urls, payout_slip_url, paid_from_bank_id, paid_from_bank_account_id").gte("expense_date", start).lte("expense_date", end).range(from, to)),
      pages((from, to) => admin.schema("fnb").from("branches").select("branch_code, vat_branch_code, vat_branch_status, brand_code, address, default_bank_account_id").range(from, to)),
      pages((from, to) => admin.schema("holding").from("bank_accounts").select("id, bank_name, account_no, account_name").eq("workspace_key", "fnb").range(from, to)),
    ]);
    const bankLabel = new Map(banks.map((row) => [String(row.id), `${row.bank_name ?? ""} ${row.account_no ?? ""}`.trim()]));
    const branchMeta = new Map(branches.map((row) => [String(row.branch_code), row]));
    const describe = (branchCode: string, paidId: unknown) => {
      const meta = branchMeta.get(branchCode);
      const code = String(meta?.vat_branch_code ?? "");
      return {
        vat_branch_code: meta?.vat_branch_status === "PENDING_REGISTRATION" || !code || code === "00000" ? "รอระบุ (00003–00005)" : code,
        branch_address: String(meta?.address ?? ""),
        paid_from_bank_account: bankLabel.get(String(paidId ?? "")) || bankLabel.get(String(meta?.default_bank_account_id ?? "")) || "",
      };
    };
    sheets = {
      shift_closings: closings,
      goods_receipts: receipts.map((row) => ({ ...row, ...describe(String(row.receiving_branch_code ?? ""), row.paid_from_bank_account_id ?? row.paid_bank_account_id) })),
      reimbursements: reimbursements.map((row) => ({ ...row, ...describe(String(row.branch_code ?? ""), row.paid_from_bank_account_id ?? row.paid_from_bank_id) })),
      payroll_by_branch: await jasminePayrollSheet(admin, year, month, describe),
      slips: slips.filter((row) => row.workspace_key === "fnb"),
    };
    files = (sheets.slips ?? []).flatMap((row) => urlsOf(row.slip_image_urls).map((item) => ({ name: fileName(String(row.transfer_date ?? start), String(row.draft_no ?? ""), String(row.matched_vendor_name || row.vendor_hint || ""), Number(row.slip_amount) || 0, item), url: item })));
    files.push(...receipts.flatMap((row) => [...urlsOf(row.invoice_file_urls), ...urlsOf(row.payment_slip_url)].map((item) => ({ name: fileName(String(row.received_date ?? start), String(row.gr_no ?? ""), String(row.vendor_name ?? ""), Number(row.grand_total) || 0, item), url: item }))));
  } else {
    const entityId = legal?.id ?? "";
    const documents = entityId
      ? (await pages((from, to) => admin.schema("holding").from("corporate_documents").select("title, doc_ref_no, issue_date, legal_entity_id, file_storage_path, workspace_key").eq("legal_entity_id", entityId).range(from, to))).filter((row) => {
          const issued = String(row.issue_date ?? "");
          return !issued || (issued >= start && issued <= end);
        })
      : [];
    sheets = {
      corporate_documents: documents,
      slips: slips.filter((row) => row.workspace_key === "prop" || row.workspace_key === "agri"),
    };
    files = (sheets.slips ?? []).flatMap((row) => urlsOf(row.slip_image_urls).map((item) => ({ name: fileName(String(row.transfer_date ?? start), String(row.draft_no ?? ""), String(row.matched_vendor_name || row.vendor_hint || ""), Number(row.slip_amount) || 0, item), url: item })));
  }

  const pack = { entity, entityName: legal?.entity_name_th || entity, year, month, sheets, files };
  const checksumSha256 = createHash("sha256").update(JSON.stringify(pack)).digest("hex");
  const writer = createClient() as unknown as { schema: (name: "holding") => { from: (table: string) => { insert: (row: Row) => Promise<{ error: PageError }> } } };
  const logRow: Row = {
    backup_scope: "MONTHLY_ACCOUNTANT_PACK",
    brand_code: entity,
    period_year: year,
    period_month: month,
    file_name: `accountant-${entity}-${year}-${String(month).padStart(2, "0")}.json`,
    included_photos: files.length > 0,
    row_counts_json: Object.fromEntries(Object.entries(sheets).map(([key, rows]) => [key, rows.length])),
    triggered_by_user_id: session.userId,
    triggered_by_name: "Super Admin",
    notes: `sha256:${checksumSha256}${legal?.id ? ` entity:${legal.id}` : ""}`,
    checksum_sha256: checksumSha256,
    legal_entity_id: legal?.id || null,
  };
  const logged = await writer.schema("holding").from("backup_logs").insert(logRow);
  if (logged.error) {
    const { checksum_sha256: _checksum, legal_entity_id: _entity, ...legacy } = logRow;
    await writer.schema("holding").from("backup_logs").insert(legacy);
  }
  return NextResponse.json({ ...pack, checksumSha256 });
}

function urlsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter((item) => item.startsWith("http"));
  const raw = String(value ?? "");
  return raw.startsWith("http") ? [raw] : [];
}
