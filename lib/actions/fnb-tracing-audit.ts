"use server";

import { fnbActionLabel, fnbModuleLabel, fnbTableLabel, parseFnbAuditChange, redactFnbAuditJson, type FnbAuditDiff } from "@/lib/fnb/parse-fnb-audit-change";
import { asRows, caught, result, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

type FnbTracingAuditRow = {
  id: string;
  changedAt: string;
  changedByName: string;
  branchCode: string;
  brandCode: string;
  moduleLabel: string;
  tableLabel: string;
  action: string;
  actionLabel: string;
  recordLabel: string;
  diffs: FnbAuditDiff[];
  oldData: unknown;
  newData: unknown;
};

function thaiStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "—";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const pick = (kind: string) => parts.find((part) => part.type === kind)?.value || "";
  return `${pick("day")}/${pick("month")}/${Number(pick("year")) + 543} ${pick("hour")}:${pick("minute")}:${pick("second")} น.`;
}

export async function listFnbTracingAuditLogsAction(input: { brand?: string; branch?: string; moduleCode?: string; action?: string; actorQuery?: string; keyword?: string; dateFrom?: string; dateTo?: string; limit?: number }): Promise<FnbActionResult<FnbTracingAuditRow[]>> {
  try {
    const ctx = await requireAnyFnbModule(["all_branch_analytics", "tax_accounting_reports"]);
    const hideCost = !ctx.isSuperAdmin && ctx.fnbGuardrailPermissions.can_view_cost_price !== true;
    const limit = Math.min(Math.max(Number(input.limit) || 200, 1), 500);
    let query = schemaAdmin().schema("fnb").from("audit_logs").select("id,changed_at,changed_by_name,branch_code,brand_code,module_code,table_name,action,record_label,record_id,old_data,new_data").order("changed_at", { ascending: false }).limit(limit);
    if (input.brand) query = query.eq("brand_code", input.brand);
    if (input.branch) query = query.eq("branch_code", input.branch);
    if (input.moduleCode) query = query.eq("module_code", input.moduleCode);
    if (input.action) query = query.eq("action", input.action);
    if (input.dateFrom) query = query.gte("changed_at", `${input.dateFrom}T00:00:00+07:00`);
    if (input.dateTo) query = query.lte("changed_at", `${input.dateTo}T23:59:59+07:00`);
    const listed = await query;
    if (listed.error) return result([], listed.error.message || "อ่านประวัติทั้งระบบไม่สำเร็จ");
    const actor = (input.actorQuery || "").trim().toLowerCase();
    const keyword = (input.keyword || "").trim().toLowerCase();
    const rows = asRows(listed.data).filter((row) => {
      const who = text(row.changed_by_name).toLowerCase();
      const label = `${text(row.record_label)} ${text(row.record_id)} ${text(row.table_name)}`.toLowerCase();
      if (actor && !who.includes(actor) && !label.includes(actor)) return false;
      if (keyword && !who.includes(keyword) && !label.includes(keyword)) return false;
      return true;
    }).map((row) => ({
      id: text(row.id),
      changedAt: thaiStamp(text(row.changed_at)),
      changedByName: text(row.changed_by_name) || "ระบบ",
      branchCode: text(row.branch_code) || "—",
      brandCode: text(row.brand_code) || "—",
      moduleLabel: fnbModuleLabel(text(row.module_code) || text(row.table_name)),
      tableLabel: fnbTableLabel(text(row.table_name)),
      action: text(row.action),
      actionLabel: fnbActionLabel(text(row.action)),
      recordLabel: text(row.record_label) || text(row.record_id) || text(row.table_name),
      diffs: parseFnbAuditChange(row.old_data, row.new_data, hideCost),
      oldData: redactFnbAuditJson(row.old_data, hideCost),
      newData: redactFnbAuditJson(row.new_data, hideCost),
    }));
    return result(rows);
  } catch (error) {
    return caught([], error, "อ่านประวัติทั้งระบบไม่สำเร็จ");
  }
}
