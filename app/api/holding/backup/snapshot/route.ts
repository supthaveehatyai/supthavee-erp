import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { createClient } from "@/lib/supabase/server-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Row = Record<string, unknown>;
type PageError = { message?: string; code?: string } | null;

const SECRET = /password|pin|secret|token|service_role|api_key/i;

const TABLES: { schema: "public" | "holding" | "fnb" | "prop" | "agri"; table: string }[] = [
  { schema: "public", table: "contacts" },
  { schema: "public", table: "products" },
  { schema: "public", table: "mst_bank_accounts" },
  { schema: "public", table: "documents" },
  { schema: "public", table: "expenses" },
  { schema: "holding", table: "legal_entities" },
  { schema: "holding", table: "business_units" },
  { schema: "holding", table: "bank_accounts" },
  { schema: "holding", table: "corporate_documents" },
  { schema: "holding", table: "backup_logs" },
  { schema: "holding", table: "user_workspace_grants" },
  { schema: "fnb", table: "branches" },
  { schema: "fnb", table: "items" },
  { schema: "fnb", table: "prep_bases" },
  { schema: "fnb", table: "menus" },
  { schema: "fnb", table: "employees" },
  { schema: "fnb", table: "storage_locations" },
  { schema: "fnb", table: "shift_closings" },
  { schema: "fnb", table: "daily_stage_section_confirmations" },
  { schema: "fnb", table: "item_write_offs" },
  { schema: "fnb", table: "display_chiller_lots" },
  { schema: "fnb", table: "goods_receipts" },
  { schema: "fnb", table: "accounting_audit_periods" },
  { schema: "prop", table: "land_estates" },
  { schema: "agri", table: "plantation_zones" },
];

const BUCKETS = [
  "company_assets",
  "corporate_vault",
  "document_attachments",
  "expense_documents",
  "financial_slips",
  "fnb_operations",
  "hr_private_docs",
  "payment_qr_codes",
  "procurement_bills",
  "product_assets",
  "production_attachments",
];

function clean(row: Row): Row {
  const next: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (!SECRET.test(key)) next[key] = value;
  }
  return next;
}

async function pull(query: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: PageError }>) {
  const rows: Row[] = [];
  for (let page = 0; page < 200; page += 1) {
    const from = page * 1000;
    const loaded = await query(from, from + 999);
    if (loaded.error) return { rows, error: loaded.error.message || "อ่านตารางไม่สำเร็จ", truncated: false };
    const chunk = loaded.data ?? [];
    rows.push(...chunk.map(clean));
    if (chunk.length < 1000) return { rows, error: null, truncated: false };
  }
  return { rows, error: null, truncated: true };
}

export async function GET() {
  const session = await requireSuperAdmin();

  const admin = createClient() as unknown as {
    schema: (name: string) => { from: (table: string) => { select: (columns: string) => { range: (from: number, to: number) => Promise<{ data: Row[] | null; error: PageError }> } } };
    from: (table: string) => { select: (columns: string) => { range: (from: number, to: number) => Promise<{ data: Row[] | null; error: PageError }> } };
    storage: { from: (bucket: string) => { list: (path: string, options: { limit: number; offset: number }) => Promise<{ data: { name: string; id: string | null }[] | null; error: { message?: string } | null }> } };
  };

  const tables: Record<string, Row[]> = {};
  const rowCounts: Record<string, number> = {};
  const skipped: { table: string; reason: string }[] = [];
  const truncated: string[] = [];

  for (const item of TABLES) {
    const key = `${item.schema}.${item.table}`;
    const loaded = await pull((from, to) => {
      const source = item.schema === "public" ? admin.from(item.table) : admin.schema(item.schema).from(item.table);
      return source.select("*").range(from, to);
    });
    if (loaded.error) {
      skipped.push({ table: key, reason: loaded.error });
      continue;
    }
    tables[key] = loaded.rows;
    rowCounts[key] = loaded.rows.length;
    if (loaded.truncated) truncated.push(key);
  }

  const manifest: { bucket: string; path: string }[] = [];
  async function walk(bucket: string, prefix: string, depth: number) {
    let offset = 0;
    for (let page = 0; page < 20; page += 1) {
      const listed = await admin.storage.from(bucket).list(prefix, { limit: 100, offset });
      if (listed.error || !listed.data?.length) break;
      for (const entry of listed.data) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.id) manifest.push({ bucket, path });
        else if (depth < 3) await walk(bucket, path, depth + 1);
      }
      if (listed.data.length < 100) break;
      offset += 100;
    }
  }
  for (const bucket of BUCKETS) await walk(bucket, "", 0);

  const now = new Date();
  const fileName = `holding-snapshot-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}.json`;
  const snapshot = { exportedAt: now.toISOString(), rowCounts, truncated, skipped, tables, manifest };
  const checksumSha256 = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  const writer = createClient() as unknown as { schema: (name: "holding") => { from: (table: string) => { insert: (row: Row) => Promise<{ error: PageError }> } } };
  const logRow: Row = {
    backup_scope: "HOLDING_ALL_5_SCHEMAS",
    brand_code: "HOLDING",
    period_year: now.getFullYear(),
    period_month: now.getMonth() + 1,
    file_name: fileName,
    included_photos: manifest.length > 0,
    row_counts_json: rowCounts,
    triggered_by_user_id: session.userId,
    triggered_by_name: "Super Admin",
    notes: `sha256:${checksumSha256}`,
    checksum_sha256: checksumSha256,
    legal_entity_id: null,
  };
  const logged = await writer.schema("holding").from("backup_logs").insert(logRow);
  if (logged.error) {
    const { checksum_sha256: _checksum, legal_entity_id: _entity, ...legacy } = logRow;
    await writer.schema("holding").from("backup_logs").insert(legacy);
  }

  return new NextResponse(JSON.stringify({ ...snapshot, checksumSha256 }), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
