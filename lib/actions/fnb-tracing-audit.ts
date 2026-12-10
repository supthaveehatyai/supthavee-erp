"use server";

import { collectFnbAuditPhotos, describeFnbAuditFacts, emptyFnbAuditLookups, fnbActionLabel, fnbModuleLabel, fnbTableLabel, parseFnbAuditChange, redactFnbAuditJson, type FnbAuditDiff, type FnbAuditFact, type FnbAuditLookups } from "@/lib/fnb/parse-fnb-audit-change";
import { asRows, caught, result, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { formatFnbDateTH, formatTimeHHMM } from "@/lib/utils/fnb-format";
import type { FnbActionResult } from "@/types/fnb";

type FnbTracingAuditRow = {
  id: string;
  changedAt: string;
  changedDate: string;
  changedTime: string;
  changedByName: string;
  branchCode: string;
  brandCode: string;
  moduleLabel: string;
  tableLabel: string;
  action: string;
  actionLabel: string;
  recordLabel: string;
  recordSubLabel: string;
  diffs: FnbAuditDiff[];
  facts: FnbAuditFact[];
  photos: string[];
  oldData: unknown;
  newData: unknown;
};

type RawLog = {
  id: string;
  at: string;
  ms: number;
  actor: string;
  branch: string;
  brand: string;
  module: string;
  table: string;
  action: string;
  recordLabel: string;
  recordId: string;
  oldData: unknown;
  newData: unknown;
  groupedBomLines?: Record<string, unknown>[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function objectOf(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    const first = value.find((row) => row && typeof row === "object" && !Array.isArray(row));
    return first ? first as Record<string, unknown> : {};
  }
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function payloadOf(row: RawLog): Record<string, unknown> {
  return { ...objectOf(row.oldData), ...objectOf(row.newData) };
}

function systemActor(name: string): boolean {
  const actor = name.trim();
  return actor === "" || actor === "ระบบ" || actor === "ระบบ / ผู้ดูแล";
}

function recoverActorName(row: RawLog): string {
  if (row.table === "shift_closings" && row.action === "UPDATE") {
    const before = objectOf(row.oldData);
    const after = objectOf(row.newData);
    const accepted = !text(before.handover_accepted_by_name) && text(after.handover_accepted_by_name)
      ? text(after.handover_accepted_by_name)
      : !text(before.handover_receiver_name) && text(after.handover_receiver_name)
        ? text(after.handover_receiver_name)
        : "";
    const checkerChanged = text(before.checker_name) !== text(after.checker_name);
    if (accepted && !checkerChanged) return accepted;
  }
  if ((row.table === "bar_wip_batches" || row.table === "wip_batches" || row.table === "bar_active_sauce_lots") && row.action === "UPDATE") {
    const before = objectOf(row.oldData);
    const after = objectOf(row.newData);
    if (!text(before.voided_by_name) && text(after.voided_by_name)) return text(after.voided_by_name);
    if (!text(before.closed_by_name) && text(after.closed_by_name)) return text(after.closed_by_name);
  }
  if (systemActor(row.actor)) {
    const payload = payloadOf(row);
    for (const key of ["updated_by_name", "approved_by_name", "counted_by_name", "staff_name", "maker_name", "confirmed_by_name", "opened_by_name", "requested_by_name", "uom_locked_by_name", "archived_by_name", "created_by_name"]) {
      if (text(payload[key])) return text(payload[key]);
    }
  }
  return row.actor;
}

function itemPhrase(id: string, lookups: FnbAuditLookups, fallbackCode = "", fallbackName = ""): string {
  const item = lookups.items[id];
  const code = item?.code || fallbackCode;
  const name = item?.name || fallbackName;
  return `${code} ${name}`.trim();
}

function place(code: string, lookups: FnbAuditLookups): string {
  return lookups.locations[code] || code;
}

function recordTitle(row: RawLog, lookups: FnbAuditLookups): { label: string; sub: string } {
  const data = payloadOf(row);
  const table = row.table;
  if (table === "zone_stock_counts") {
    const item = itemPhrase(text(data.item_id), lookups, text(data.item_code), text(data.item_name_th));
    const slot = place(text(data.location_code) || text(data.zone_code), lookups);
    return { label: item || "นับสต็อก", sub: slot ? `(${slot})` : "" };
  }
  if (table === "bar_wip_batches" || table === "wip_batches") {
    const base = text(data.prep_base_code);
    const lot = [text(data.batch_no), text(data.lot_no), text(data.wip_no), text(data.display_lot_no)].find((value) => /WIP-/i.test(value)) || "";
    if (base) return { label: `ต้มเบส · ${base} ${lookups.prepBases[base] || ""}`.trim(), sub: lot };
    const item = itemPhrase(text(data.item_id), lookups);
    return { label: item ? `เปิดใช้หน้าบาร์ · ${item}` : "งานหน้าบาร์", sub: lot };
  }
  if (table === "shift_closings") {
    const shift = text(data.shift_type).toUpperCase();
    const when = formatFnbDateTH(text(data.work_date));
    const name = shift === "AFTERNOON" ? "ปิดยอดกะบ่าย" : shift === "FULL_DAY" ? "ปิดยอดทั้งวัน" : "ปิดยอดกะเช้า";
    return { label: when && when !== "—" ? `${name} · ${when}` : name, sub: "" };
  }
  if (table === "menus" || table === "menu_bom_lines" || table === "store_menu_proposals") {
    const menu = lookups.menus[text(data.menu_id) || text(data.target_menu_id) || text(data.id)] || null;
    const code = menu?.code || text(data.menu_code);
    const name = menu?.name || text(data.menu_name_th);
    const size = menu?.size || text(data.cup_size);
    const title = `${code}${name ? ` · ${name}` : ""}`.trim();
    return { label: size ? `${title} (ไซส์ ${size})` : title || "เมนู", sub: text(data.doc_no) || text(data.request_no) };
  }
  if (table === "branch_stock_requests") {
    return { label: `ใบยืม/โอน ${text(data.request_no) || text(data.doc_no)} · ${text(data.item_code)} ${text(data.item_name_th)} (${text(data.from_branch_code)} → ${text(data.to_branch_code)})`.replace(/\s+/g, " ").trim(), sub: "" };
  }
  if (table === "goods_receipts" || table === "goods_receipt_lines") {
    const who = text(data.vendor_name) || text(data.supplier_name) || itemPhrase(text(data.item_id), lookups, text(data.item_code), text(data.item_name_th));
    return { label: `ใบรับของ ${text(data.gr_no) || text(data.doc_no)}${who ? ` · ${who}` : ""}`.trim(), sub: "" };
  }
  if (table === "internal_zone_transfers") {
    const item = itemPhrase(text(data.item_id), lookups, text(data.item_code), text(data.item_name_th));
    return { label: `ย้ายของในร้าน · ${item} (${place(text(data.from_location_code), lookups)} → ${place(text(data.to_location_code), lookups)})`, sub: "" };
  }
  if (table === "item_write_offs") {
    return { label: `ตัดของเสีย · ${itemPhrase(text(data.item_id), lookups, text(data.item_code), text(data.item_name_th))}`, sub: "" };
  }
  if (table === "shift_drink_remake_logs") {
    return { label: `ชงใหม่ · ${text(data.menu_name_th) || "เมนู"}`, sub: "" };
  }
  if (table === "daily_equipment_calibrations") return { label: "จูนเครื่องเปิดร้าน", sub: "" };
  if (table === "daily_waste_logs") return { label: "บันทึกเททิ้งปิดร้าน EOD", sub: "" };
  if (table === "daily_shelf_checks") {
    return { label: `เช็กตู้ปิดร้าน · ${itemPhrase(text(data.item_id), lookups, text(data.item_code), text(data.item_name_th))}`, sub: "" };
  }
  if (table === "daily_stage_section_confirmations") {
    const stage = text(data.stage_code).toUpperCase();
    const when = stage === "CLOSING" ? "ปิดร้าน" : "เปิดร้าน";
    return { label: `${when} · ${text(data.section_title_th) || "รายการตรวจร้าน"}`, sub: "" };
  }
  if (table === "employees" || table === "wfm_shift_requests") {
    const person = lookups.people[text(data.employee_id)] || lookups.people[text(data.user_id)] || lookups.people[text(data.id)] || text(data.nickname) || text(data.full_name_th);
    const legal = text(data.full_name_th);
    return { label: person && legal && person !== legal ? `${person} · ${legal}` : person || legal || "พนักงาน", sub: text(data.request_no) };
  }
  const original = row.recordLabel;
  if (!original || UUID.test(original)) return { label: `${fnbTableLabel(table)} · ${row.branch || "ทุกสาขา"}`, sub: "" };
  return { label: original, sub: "" };
}

function bomContent(value: unknown): Record<string, unknown> | null {
  const row = objectOf(value);
  if (!text(row.component_type) && !text(row.utility_code) && !text(row.item_id) && !text(row.prep_base_code) && !text(row.usage_qty)) return null;
  return row;
}

function collapseBomLines(rows: RawLog[], all: RawLog[]): RawLog[] {
  const byMenu = new Map<string, RawLog[]>();
  const loose: RawLog[] = [];
  for (const row of [...rows].sort((left, right) => left.ms - right.ms)) {
    const menuId = text(payloadOf(row).menu_id);
    if (!menuId) { loose.push(row); continue; }
    const list = byMenu.get(menuId) || [];
    list.push(row);
    byMenu.set(menuId, list);
  }
  const merged: RawLog[] = [...loose];
  for (const [menuId, list] of byMenu) {
    let batch: RawLog[] = [];
    const flush = () => {
      if (!batch.length) return;
      const first = batch[0];
      const last = batch[batch.length - 1];
      const oldLines = batch.flatMap((row) => row.action === "INSERT" ? [] : [bomContent(row.oldData) || bomContent(row.newData)]).filter((row): row is Record<string, unknown> => Boolean(row));
      const newLines = batch.flatMap((row) => row.action === "DELETE" ? [] : [bomContent(row.newData) || bomContent(row.oldData)]).filter((row): row is Record<string, unknown> => Boolean(row));
      const shown = newLines.length ? newLines : oldLines;
      const actions = new Set(batch.map((row) => row.action));
      const donor = all
        .filter((row) => (row.table === "store_menu_proposals" || row.table === "menus") && batch.some((line) => Math.abs(row.ms - line.ms) <= 20000))
        .filter((row) => {
          const data = payloadOf(row);
          return text(data.id) === menuId || text(data.target_menu_id) === menuId || row.recordId === menuId;
        })
        .sort((left, right) => Number(systemActor(left.actor)) - Number(systemActor(right.actor)) || Math.min(...batch.map((line) => Math.abs(left.ms - line.ms))) - Math.min(...batch.map((line) => Math.abs(right.ms - line.ms))))[0];
      const named = batch.map((row) => row.actor).find((actor) => !systemActor(actor)) || last.actor;
      merged.push({
        ...last,
        id: first.id,
        action: actions.size === 1 ? first.action : "UPDATE",
        actor: donor && !systemActor(donor.actor) ? donor.actor : named,
        branch: donor?.branch || batch.map((row) => row.branch).find(Boolean) || last.branch,
        oldData: oldLines,
        newData: newLines,
        groupedBomLines: shown,
        recordId: menuId,
        recordLabel: last.recordLabel || first.recordLabel,
      });
      batch = [];
    };
    for (const row of list) {
      const previous = batch[batch.length - 1];
      if (previous && row.ms - previous.ms <= 15000) batch.push(row);
      else { flush(); batch = [row]; }
    }
    flush();
  }
  return merged;
}

function collapseLogs(rows: RawLog[], lookups: FnbAuditLookups): RawLog[] {
  void lookups;
  const recovered = rows.map((row) => ({ ...row, actor: recoverActorName(row) }));
  const bom = recovered.filter((row) => row.table === "menu_bom_lines");
  const rest = recovered.filter((row) => row.table !== "menu_bom_lines");
  const ordered = [...rest].sort((left, right) => left.ms - right.ms);
  const buckets = new Map<string, RawLog[]>();
  for (const row of ordered) {
    const key = row.recordId ? `${row.table}|${row.recordId}|${row.actor}` : row.id;
    const list = buckets.get(key) || [];
    list.push(row);
    buckets.set(key, list);
  }
  const merged: RawLog[] = [];
  for (const list of buckets.values()) {
    let group: RawLog[] = [];
    const flush = () => {
      if (!group.length) return;
      const first = group[0];
      const last = group[group.length - 1];
      merged.push({ ...last, action: first.action === "INSERT" ? "INSERT" : last.action, oldData: first.oldData, newData: last.newData, recordLabel: last.recordLabel || first.recordLabel });
      group = [];
    };
    for (const row of list) {
      const last = group[group.length - 1];
      if (last && row.ms - last.ms <= 15000) group.push(row);
      else { flush(); group = [row]; }
    }
    flush();
  }
  merged.push(...collapseBomLines(bom, recovered));
  return merged.sort((left, right) => right.ms - left.ms);
}

async function pages(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  while (from < 3000) {
    const page = await run(from, from + 999);
    if (page.error) return rows;
    const chunk = asRows(page.data);
    rows.push(...chunk);
    if (chunk.length < 1000) return rows;
    from += 1000;
  }
  return rows;
}

async function loadLookups(): Promise<FnbAuditLookups> {
  const db = schemaAdmin().schema("fnb");
  const lookups = emptyFnbAuditLookups();
  const richItems = "id,short_code,name_th,count_uom,recipe_uom,base_uom_label,is_catch_weight_produce,piece_uom_label,carton_uom_label";
  const plainItems = "id,short_code,name_th,count_uom,recipe_uom";
  const itemProbe = await db.from("items").select(richItems).order("id", { ascending: true }).range(0, 0);
  const itemSelect = itemProbe.error ? plainItems : richItems;
  const [items, menus, bases, places, people] = await Promise.all([
    pages((from, to) => db.from("items").select(itemSelect).order("id", { ascending: true }).range(from, to)),
    pages((from, to) => db.from("menus").select("id,menu_code,menu_name_th,cup_size").order("id", { ascending: true }).range(from, to)),
    pages((from, to) => db.from("prep_bases").select("base_code,base_name_th").order("base_code", { ascending: true }).range(from, to)),
    pages((from, to) => db.from("storage_locations").select("location_code,short_label,location_name_th").order("location_code", { ascending: true }).range(from, to)),
    pages((from, to) => db.from("employees").select("id,user_id,nickname,full_name_th").order("id", { ascending: true }).range(from, to)),
  ]);
  for (const row of items) {
    lookups.items[text(row.id)] = {
      code: text(row.short_code),
      name: text(row.name_th),
      uom: text(row.count_uom),
      recipeUom: text(row.recipe_uom),
      baseUomLabel: text(row.base_uom_label),
      isCatchWeight: row.is_catch_weight_produce === true,
      pieceUomLabel: text(row.piece_uom_label),
      cartonUomLabel: text(row.carton_uom_label),
    };
  }
  for (const row of menus) lookups.menus[text(row.id)] = { code: text(row.menu_code), name: text(row.menu_name_th), size: text(row.cup_size) };
  for (const row of bases) lookups.prepBases[text(row.base_code)] = text(row.base_name_th);
  for (const row of places) lookups.locations[text(row.location_code)] = text(row.short_label) || text(row.location_name_th);
  for (const row of people) {
    const name = text(row.nickname) || text(row.full_name_th);
    if (text(row.id)) lookups.people[text(row.id)] = name;
    if (text(row.user_id)) lookups.people[text(row.user_id)] = name;
  }
  return lookups;
}

export async function listFnbTracingAuditLogsAction(input: { brand?: string; branch?: string; moduleCode?: string; action?: string; actorQuery?: string; keyword?: string; dateFrom?: string; dateTo?: string; limit?: number }): Promise<FnbActionResult<FnbTracingAuditRow[]>> {
  try {
    const ctx = await requireAnyFnbModule(["all_branch_analytics", "tax_accounting_reports"]);
    const hideCost = !ctx.isSuperAdmin && ctx.fnbGuardrailPermissions.can_view_cost_price !== true;
    const fetchLimit = Math.min(Math.max((Number(input.limit) || 200) * 2, 100), 800);
    let query = schemaAdmin().schema("fnb").from("audit_logs").select("id,changed_at,changed_by_name,branch_code,brand_code,module_code,table_name,action,record_label,record_id,old_data,new_data").order("changed_at", { ascending: false }).limit(fetchLimit);
    if (input.brand) query = query.eq("brand_code", input.brand);
    if (input.branch) query = query.eq("branch_code", input.branch);
    if (input.moduleCode) query = query.eq("module_code", input.moduleCode);
    if (input.action) query = query.eq("action", input.action);
    if (input.dateFrom) query = query.gte("changed_at", `${input.dateFrom}T00:00:00+07:00`);
    if (input.dateTo) query = query.lte("changed_at", `${input.dateTo}T23:59:59+07:00`);
    const [listed, lookups] = await Promise.all([query, loadLookups()]);
    if (listed.error) return result([], listed.error.message || "อ่านประวัติทั้งระบบไม่สำเร็จ");
    const raw = asRows(listed.data).map((row) => {
      const at = text(row.changed_at);
      const ms = Date.parse(at);
      return {
        id: text(row.id), at, ms: Number.isFinite(ms) ? ms : 0, actor: text(row.changed_by_name),
        branch: text(row.branch_code), brand: text(row.brand_code), module: text(row.module_code),
        table: text(row.table_name), action: text(row.action), recordLabel: text(row.record_label),
        recordId: text(row.record_id), oldData: row.old_data, newData: row.new_data,
      };
    });
    const actor = (input.actorQuery || "").trim().toLowerCase();
    const keyword = (input.keyword || "").trim().toLowerCase();
    const rows = collapseLogs(raw, lookups).map((row) => {
      const context = { hideCost, action: row.action, table: row.table, lookups };
      const title = recordTitle(row, lookups);
      const clock = formatTimeHHMM(row.at);
      const changedDate = formatFnbDateTH(row.at);
      const changedTime = clock === "—" ? "—" : `${clock} น.`;
      const current = row.action === "DELETE" ? row.oldData : row.newData;
      return {
        id: row.id,
        changedAt: `${changedDate} ${changedTime}`,
        changedDate,
        changedTime,
        changedByName: row.actor || "ระบบ",
        branchCode: row.branch || "—",
        brandCode: row.brand || "—",
        moduleLabel: fnbModuleLabel(row.module || row.table),
        tableLabel: row.groupedBomLines && row.groupedBomLines.length > 0 ? `สูตรชง BOM (${row.groupedBomLines.length} รายการ)` : fnbTableLabel(row.table),
        action: row.action,
        actionLabel: fnbActionLabel(row.action),
        recordLabel: title.label,
        recordSubLabel: title.sub,
        diffs: parseFnbAuditChange(row.oldData, row.newData, context),
        facts: describeFnbAuditFacts(current, context),
        photos: collectFnbAuditPhotos(row.oldData, row.newData),
        oldData: redactFnbAuditJson(row.oldData, hideCost),
        newData: redactFnbAuditJson(row.newData, hideCost),
      };
    }).filter((row) => {
      if (row.action === "UPDATE" && row.diffs.length === 0) return false;
      const haystack = `${row.changedByName} ${row.recordLabel} ${row.recordSubLabel} ${row.moduleLabel} ${row.tableLabel} ${row.diffs.map((diff) => `${diff.label} ${diff.oldValue} ${diff.newValue}`).join(" ")}`.toLowerCase();
      if (actor && !haystack.includes(actor)) return false;
      if (keyword && !haystack.includes(keyword)) return false;
      return true;
    });
    return result(rows);
  } catch (error) {
    return caught([], error, "อ่านประวัติทั้งระบบไม่สำเร็จ");
  }
}
