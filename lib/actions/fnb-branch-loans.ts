"use server";

import { addFnbCalendarDays } from "@/lib/fnb/date-format";
import { formatFnbDateTimeTH } from "@/lib/utils/fnb-format";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { pushFnbWfmText, withExternalBrowser } from "@/lib/line/fnb-wfm-line";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult, FnbBrandCode } from "@/types/fnb";

function docNo(prefix: string): string {
  return `${prefix}-${todayBangkok().slice(2).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
}

async function place(branchCode: string, slot: "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE"): Promise<string> {
  const db = schemaAdmin().schema("fnb");
  const places = asRows((await db.from("storage_locations").select("location_code,zone_type").eq("branch_code", branchCode).eq("is_active", true).limit(20)).data);
  const direct = places.find((row) => text(row.zone_type) === slot);
  if (direct) return text(direct.location_code);
  const zones = asRows((await db.from("branch_storage_zones").select("zone_code,mapped_location_code").eq("branch_code", branchCode).limit(20)).data);
  const pattern = slot === "FRONT_DISPLAY" ? /FRONT|ZONE_1|BAR/i : slot === "SUB_STOCK" ? /SUB_STOCK|-MID|เคาน์เตอร์/i : slot === "WAREHOUSE" ? /WAREHOUSE|FLOOR2|ZONE_3/i : /BACKROOM|ZONE_2/i;
  const hit = zones.find((row) => pattern.test(`${text(row.zone_code)} ${text(row.mapped_location_code)}`));
  return text(hit?.mapped_location_code);
}

type MovedLot = { expiry: string; qty: number; entry_mode: string; mfg_date: string | null; shelf_life_value: number | null; shelf_life_unit: string | null };

async function avgCost(itemId: string): Promise<number> {
  const row = asRows((await schemaAdmin().schema("fnb").from("items").select("moving_avg_cost_per_recipe_unit").eq("id", itemId).limit(1)).data)[0];
  return num(row?.moving_avg_cost_per_recipe_unit);
}

async function effectiveCatchWeightFactor(branchCode: string, itemId: string, fallback: number): Promise<number> {
  const saved = await callFnbRpc("get_effective_grams_per_piece", { p_branch_code: branchCode, p_item_id: itemId });
  const grams = num(saved.data);
  if (!saved.error && grams > 0) return grams;
  return fallback || 110;
}

async function postMove(input: { branch: string; itemId: string; location: string; tx: string; qty: number; pieces?: number | null; unitCostExVat?: number; actorName: string; refId: string; note: string }) {
  const unitCost = Number.isFinite(Number(input.unitCostExVat)) ? Number(input.unitCostExVat) : 0;
  return schemaAdmin().schema("fnb").from("stock_ledger").insert({
    branch_code: input.branch,
    item_id: input.itemId,
    location_code: input.location,
    tx_date: todayBangkok(),
    tx_type: input.tx,
    qty_delta: input.qty,
    piece_qty_delta: Number.isFinite(Number(input.pieces)) ? Number(input.pieces) : 0,
    unit_cost_ex_vat: unitCost,
    total_cost_ex_vat: Math.round(Math.abs(input.qty) * unitCost * 100) / 100,
    ref_table: "branch_stock_requests",
    ref_id: input.refId,
    notes: input.note,
    actor_name: input.actorName || "พนักงาน",
  });
}

async function takeLots(branch: string, location: string, itemId: string, qty: number): Promise<MovedLot[]> {
  const db = schemaAdmin().schema("fnb");
  const lots = await db.from("inventory_expiry_lots").select("id,entry_mode,mfg_date,shelf_life_value,shelf_life_unit,expiry_date,lot_qty_in_count_uom").eq("branch_code", branch).eq("location_code", location).eq("item_id", itemId).gt("lot_qty_in_count_uom", 0).order("expiry_date", { ascending: true }).limit(40);
  let left = qty;
  const moved: MovedLot[] = [];
  for (const lot of asRows(lots.data)) {
    if (left <= 0) break;
    const have = num(lot.lot_qty_in_count_uom);
    const take = Math.min(have, left);
    if (take <= 0) continue;
    await db.from("inventory_expiry_lots").update({ lot_qty_in_count_uom: have - take, updated_at: new Date().toISOString() }).eq("id", text(lot.id));
    moved.push({
      expiry: text(lot.expiry_date),
      qty: take,
      entry_mode: text(lot.entry_mode) || "EXP",
      mfg_date: text(lot.mfg_date) || null,
      shelf_life_value: lot.shelf_life_value == null || lot.shelf_life_value === "" ? null : num(lot.shelf_life_value),
      shelf_life_unit: text(lot.shelf_life_unit) || null,
    });
    left -= take;
  }
  return moved;
}

async function giveLots(branch: string, location: string, itemId: string, lots: MovedLot[], uom: string, staff: string) {
  const db = schemaAdmin().schema("fnb");
  for (const lot of lots) {
    if (!lot.expiry || lot.qty <= 0) continue;
    const current = await db.from("inventory_expiry_lots").select("id,lot_qty_in_count_uom").eq("branch_code", branch).eq("location_code", location).eq("item_id", itemId).eq("expiry_date", lot.expiry).limit(1);
    const dest = asRows(current.data)[0];
    if (dest) await db.from("inventory_expiry_lots").update({ lot_qty_in_count_uom: num(dest.lot_qty_in_count_uom) + lot.qty, updated_at: new Date().toISOString() }).eq("id", text(dest.id));
    else await db.from("inventory_expiry_lots").insert({
      branch_code: branch,
      location_code: location,
      item_id: itemId,
      expiry_date: lot.expiry,
      lot_qty_in_count_uom: lot.qty,
      count_uom: uom,
      recorded_by_name: staff,
      entry_mode: lot.entry_mode || "EXP",
      mfg_date: lot.mfg_date || null,
      shelf_life_value: lot.shelf_life_value ?? null,
      shelf_life_unit: lot.shelf_life_unit || null,
      last_counted_date: todayBangkok(),
      updated_at: new Date().toISOString(),
    });
  }
}

function zoneShort(zone: string, name: string): string {
  if (zone === "WAREHOUSE" || /โกดัง|ชั้น 2|FLOOR2/i.test(name)) return "โกดัง";
  if (zone === "BACKROOM" || /หลังร้าน/i.test(name)) return "หลังร้าน";
  if (zone === "SUB_STOCK" || /ใต้เคาน์เตอร์|เคาน์เตอร์|-MID/i.test(name)) return "ใต้เคาน์เตอร์";
  if (zone === "FRONT_DISPLAY" || /หน้าบาร์|หน้า/.test(name)) return "หน้าบาร์";
  return name || "คลัง";
}

function prettyQty(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toLocaleString("th-TH", { maximumFractionDigits: 2 });
}

type StockSnap = { total: number; parts: { label: string; qty: number }[] };

async function stockSnapshots(rows: { branch: string; itemId: string; factor: number; pieces: boolean }[]): Promise<Map<string, StockSnap>> {
  const map = new Map<string, StockSnap>();
  const wanted = new Map(rows.filter((row) => row.branch && row.itemId).map((row) => [`${row.branch}|${row.itemId}`, row]));
  const db = schemaAdmin().schema("fnb");
  for (const branch of new Set(rows.map((row) => row.branch).filter(Boolean))) {
    const branchItemIds = [...new Set(rows.filter((row) => row.branch === branch && row.itemId).map((row) => row.itemId))];
    const [aggregated, places] = await Promise.all([
      callFnbRpc("get_branch_stock_balances_aggregated", { p_branch_codes: [branch], p_item_ids: branchItemIds }),
      db.from("storage_locations").select("location_code,location_name_th,zone_type").eq("branch_code", branch).limit(20),
    ]);
    const names = new Map(asRows(places.data).map((row) => [text(row.location_code), zoneShort(text(row.zone_type), text(row.location_name_th))]));
    const buckets = new Map<string, Map<string, number>>();
    const body = aggregated.data && typeof aggregated.data === "object" ? aggregated.data as Record<string, unknown> : {};
    const balanceRows = !aggregated.error && body.ok !== false
      ? asRows(Array.isArray(body.rows) ? body.rows : Array.isArray(aggregated.data) ? aggregated.data : [])
      : asRows((await db.from("stock_ledger").select("item_id,location_code,qty_delta,piece_qty_delta").eq("branch_code", branch).limit(8000)).data);
    const fromRpc = !aggregated.error && body.ok !== false;
    for (const line of balanceRows) {
      const key = `${branch}|${text(line.item_id)}`;
      const info = wanted.get(key);
      if (!info) continue;
      const qty = info.pieces
        ? num(fromRpc ? line.piece_qty : line.piece_qty_delta)
        : num(fromRpc ? line.recipe_qty : line.qty_delta) / (info.factor || 1);
      const loc = names.get(text(line.location_code)) || "คลังอื่น";
      const bag = buckets.get(key) ?? new Map<string, number>();
      bag.set(loc, (bag.get(loc) || 0) + qty);
      buckets.set(key, bag);
    }
    for (const [key, bag] of buckets) {
      const parts = [...bag.entries()].filter(([, qty]) => Math.abs(qty) >= 0.01).map(([label, qty]) => ({ label, qty: Math.round(qty * 100) / 100 }));
      map.set(key, { total: Math.round(parts.reduce((sum, part) => sum + part.qty, 0) * 100) / 100, parts });
    }
  }
  return map;
}

export async function describeBranchItemStockAction(rows: { branch: string; itemId: string; factor: number; pieces: boolean; uom: string }[]): Promise<FnbActionResult<Record<string, string>>> {
  try {
    const access = await requireFnbStoreOperationAccess("");
    if (!access.ok) return result({}, access.error);
    const stock = await stockSnapshots(rows);
    const phrases: Record<string, string> = {};
    for (const row of rows) phrases[`${row.branch}|${row.itemId}`] = stockPhrase(stock.get(`${row.branch}|${row.itemId}`), row.branch, row.uom);
    return result(phrases);
  } catch (error) {
    return caught({}, error, "อ่านสต็อกสาขาไม่สำเร็จ");
  }
}

function stockPhrase(snap: StockSnap | undefined, branch: string, uom: string): string {
  const total = snap?.total || 0;
  const bits = (snap?.parts || []).map((part) => `${part.label} ${prettyQty(part.qty)}`).join(" · ");
  return `📦 สต็อกคงเหลือที่ ${branch} ตอนนี้: รวม ${prettyQty(total)} ${uom}${bits ? ` (${bits})` : ""}`;
}

async function refreshQuorum(requestId: string) {
  const db = schemaAdmin().schema("fnb");
  const votes = asRows((await db.from("branch_stock_request_approvals").select("approver_role,approver_user_id").eq("request_id", requestId).limit(20)).data);
  const total = new Set(votes.map((row) => text(row.approver_user_id))).size;
  const managers = votes.filter((row) => text(row.approver_role) === "MANAGER_OR_EXEC").length;
  const approved = managers >= 2 || (total >= 3 && managers >= 1);
  if (approved) await db.from("branch_stock_requests").update({ governance_status: "QUORUM_APPROVED" }).eq("id", requestId);
  return { total, managers, approved };
}

export async function listBranchLoanDeskAction(brand: string, branchCode: string, manager: boolean): Promise<FnbActionResult<{ id: string; requestNo: string; mode: string; status: string; governance: string; fromBranch: string; toBranch: string; itemCode: string; itemName: string; qty: number; originalQty: number; approvedQty: number; inputQty: number; inputUom: string; uom: string; note: string; approvers: number; managers: number; remaining: number; due: string; overdue: boolean; allowFront: boolean; lenderName: string; lenderAt: string; lenderNote: string; rejectedBy: string; rejectReason: string; execAckBy: string; execAckAt: string; lenderStock: string; requestedAt: string; requestedBy: string; dispatchedBy: string; dispatchedAt: string; receivedBy: string; receivedAt: string; rejectedAt: string }[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    if (brand !== "LUCKY_CUP" && brand !== "CHATORN") return result([], "แบรนด์ไม่ถูกต้อง");
    if (!isFnbExecutive(access.ctx, brand) && access.ctx.assignedBrandCode && access.ctx.assignedBrandCode !== brand) return result([], "ไม่สามารถดูรายการยืม-โอนข้ามแบรนด์ได้");
    const db = schemaAdmin().schema("fnb");
    if (branchCode) {
      const branchRow = asRows((await db.from("branches").select("branch_code,brand_code").eq("branch_code", branchCode).limit(1)).data)[0];
      if (!branchRow || text(branchRow.brand_code) !== brand) return result([], "สาขาไม่ตรงกับแบรนด์ที่เลือก");
    }
    const [requests, votes] = await Promise.all([
      db.from("branch_stock_requests").select("id,request_no,request_mode,status,governance_status,from_branch_code,to_branch_code,brand_code,item_id,item_code,item_name_th,requested_qty,original_requested_qty,approved_qty,requested_input_qty,requested_input_uom,count_uom,note,remaining_loan_qty,due_return_date,allow_direct_front_receive,uom_to_recipe_factor,is_catch_weight_piece,lender_approved_by_name,lender_approved_at,lender_note,rejected_by_name,reject_reason,exec_ack_by_name,exec_ack_at,requested_at,created_at,requested_by_name,created_by_name,dispatched_by_name,dispatched_at,received_by_name,received_at,rejected_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(80),
      db.from("branch_stock_request_approvals").select("request_id,approver_role,approver_user_id").limit(400),
    ]);
    if (requests.error) return fail([], requests.error, "อ่านรายการยืมไม่สำเร็จ");
    const visible = asRows(requests.data).filter((row) => {
      const governance = text(row.governance_status);
      return text(row.from_branch_code) === branchCode || text(row.to_branch_code) === branchCode || (manager && (governance === "PENDING_QUORUM" || governance === "PENDING_LENDER"));
    });
    const stock = await stockSnapshots(visible.map((row) => ({
      branch: text(row.from_branch_code),
      itemId: text(row.item_id),
      factor: num(row.uom_to_recipe_factor) || 1,
      pieces: row.is_catch_weight_piece === true,
    })));
    const today = todayBangkok();
    return result(visible.map((row) => {
      const id = text(row.id);
      const mine = asRows(votes.data).filter((vote) => text(vote.request_id) === id);
      const due = text(row.due_return_date);
      const fromBranch = text(row.from_branch_code);
      const uom = text(row.count_uom);
      return {
        id,
        requestNo: text(row.request_no),
        mode: text(row.request_mode),
        status: text(row.status),
        governance: text(row.governance_status),
        fromBranch,
        toBranch: text(row.to_branch_code),
        itemCode: text(row.item_code),
        itemName: text(row.item_name_th),
        qty: num(row.requested_qty),
        originalQty: num(row.original_requested_qty) || num(row.requested_qty),
        approvedQty: num(row.approved_qty),
        inputQty: num(row.requested_input_qty),
        inputUom: text(row.requested_input_uom),
        uom,
        note: text(row.note),
        approvers: new Set(mine.map((vote) => text(vote.approver_user_id))).size,
        managers: mine.filter((vote) => text(vote.approver_role) === "MANAGER_OR_EXEC").length,
        remaining: num(row.remaining_loan_qty),
        due,
        overdue: Boolean(due) && due < today && num(row.remaining_loan_qty) > 0,
        allowFront: row.allow_direct_front_receive === true,
        lenderName: text(row.lender_approved_by_name),
        lenderAt: text(row.lender_approved_at),
        lenderNote: text(row.lender_note),
        rejectedBy: text(row.rejected_by_name),
        rejectReason: text(row.reject_reason),
        execAckBy: text(row.exec_ack_by_name),
        execAckAt: text(row.exec_ack_at),
        lenderStock: stockPhrase(stock.get(`${fromBranch}|${text(row.item_id)}`), fromBranch, uom),
        requestedAt: text(row.requested_at) || text(row.created_at),
        requestedBy: text(row.requested_by_name) || text(row.created_by_name) || "พนักงาน",
        dispatchedBy: text(row.dispatched_by_name),
        dispatchedAt: text(row.dispatched_at),
        receivedBy: text(row.received_by_name),
        receivedAt: text(row.received_at),
        rejectedAt: text(row.rejected_at),
      };
    }));
  } catch (error) {
    return caught([], error, "อ่านรายการยืมไม่สำเร็จ");
  }
}

export async function createBranchStockRequestAction(input: { brand: string; fromBranch: string; toBranch: string; itemId: string; qty: number; note: string; mode: "LOAN" | "PERMANENT_TRANSFER"; requestedInputQty?: number; requestedInputUom?: string }): Promise<FnbActionResult<{ requestNo: string }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.toBranch);
    if (!access.ok) return result({ requestNo: "" }, access.error);
    if (input.brand !== "LUCKY_CUP" && input.brand !== "CHATORN") return result({ requestNo: "" }, "แบรนด์ไม่ถูกต้อง");
    if (!isFnbExecutive(access.ctx, input.brand) && access.ctx.assignedBrandCode && access.ctx.assignedBrandCode !== input.brand) return result({ requestNo: "" }, "ไม่สามารถสร้างคำขอยืม-โอนข้ามแบรนด์ได้");
    if (input.fromBranch === input.toBranch) return result({ requestNo: "" }, "เลือกคนละสาขา");
    if (!Number.isFinite(input.qty) || input.qty <= 0) return result({ requestNo: "" }, "กรอกจำนวน");
    const db = schemaAdmin().schema("fnb");
    const [from, to, item] = await Promise.all([
      db.from("branches").select("brand_code,legal_entity_id").eq("branch_code", input.fromBranch).maybeSingle(),
      db.from("branches").select("brand_code,legal_entity_id").eq("branch_code", input.toBranch).maybeSingle(),
      db.from("items").select("id,short_code,name_th,count_uom,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,recipe_per_count_uom,allow_direct_front_receive,brand_scope").eq("id", input.itemId).maybeSingle(),
    ]);
    const fromRow = from.data as Record<string, unknown> | null;
    const toRow = to.data as Record<string, unknown> | null;
    const itemRow = item.data as Record<string, unknown> | null;
    if (!fromRow || !toRow || !itemRow) return result({ requestNo: "" }, "ไม่พบสาขาหรือสินค้า");
    if (text(fromRow.brand_code) !== input.brand || text(toRow.brand_code) !== input.brand) return result({ requestNo: "" }, "ยืมหรือโอนได้เฉพาะสาขาในแบรนด์เดียวกันเท่านั้น");
    if (text(itemRow.brand_scope) && text(itemRow.brand_scope) !== input.brand) return result({ requestNo: "" }, "สินค้านี้ไม่อยู่ในแบรนด์เดียวกัน");
    if (text(fromRow.legal_entity_id) !== text(toRow.legal_entity_id)) return result({ requestNo: "" }, "ยืมได้เฉพาะนิติบุคคลเดียวกัน");
    const catchWeight = itemRow.is_catch_weight_produce === true;
    const countUom = catchWeight ? (text(itemRow.piece_uom_label) || "ลูก") : (text(itemRow.count_uom) || "ชิ้น");
    const requestNo = docNo(input.mode === "LOAN" ? "FBL" : "FBT");
    const inserted = await db.from("branch_stock_requests").insert({
      request_no: requestNo,
      request_mode: input.mode,
      transfer_mode: input.mode,
      brand_code: input.brand,
      legal_entity_id: text(fromRow.legal_entity_id) || null,
      from_branch_code: input.fromBranch,
      to_branch_code: input.toBranch,
      item_id: input.itemId,
      item_code: text(itemRow.short_code),
      item_name_th: text(itemRow.name_th),
      requested_qty: input.qty,
      original_requested_qty: input.qty,
      count_uom: countUom,
      display_uom: countUom,
      requested_input_qty: Number(input.requestedInputQty) > 0 ? Number(input.requestedInputQty) : input.qty,
      requested_input_uom: input.requestedInputUom || countUom,
      is_catch_weight_piece: catchWeight,
      uom_to_recipe_factor: catchWeight ? await effectiveCatchWeightFactor(input.fromBranch, input.itemId, num(itemRow.avg_gross_grams_per_piece) || 110) : (num(itemRow.recipe_per_count_uom) || 1),
      note: input.note,
      request_note: input.note,
      status: "REQUESTED",
      governance_status: "PENDING_LENDER",
      allow_direct_front_receive: itemRow.allow_direct_front_receive === true,
      created_by_user_id: access.userId,
      created_by_name: access.displayActorName,
      requested_by_name: access.displayActorName,
    });
    if (inserted.error) return fail({ requestNo: "" }, inserted.error, "สร้างคำขอไม่สำเร็จ");
    return result({ requestNo });
  } catch (error) {
    return caught({ requestNo: "" }, error, "สร้างคำขอไม่สำเร็จ");
  }
}

export async function cancelBranchStockRequestAction(input: { requestId: string; branchCode: string; reason?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const row = asRows((await db.from("branch_stock_requests").select("id,status,to_branch_code").eq("id", input.requestId).limit(1)).data)[0];
    if (!row) return result({ ok: false }, "ไม่พบคำขอ");
    if (text(row.status) !== "REQUESTED") return result({ ok: false }, "ยกเลิกได้เฉพาะคำขอที่ยังไม่ได้ส่งของ");
    const manager = isFnbExecutive(access.ctx) || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    if (text(row.to_branch_code) !== input.branchCode && !manager) return result({ ok: false }, "เฉพาะสาขาผู้ขอยืมหรือผู้จัดการยกเลิกคำขอนี้ได้");
    const updated = await db.from("branch_stock_requests").update({
      status: "CANCELLED",
      governance_status: "CANCELLED",
      rejected_by_name: access.displayActorName,
      rejected_at: new Date().toISOString(),
      reject_reason: (input.reason || "").trim() || "ผู้ขอยกเลิกคำขอก่อนส่งของ",
    }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "ยกเลิกคำขอไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ยกเลิกคำขอไม่สำเร็จ");
  }
}

export async function approveOrAgreeBranchRequestAction(input: { requestId: string; branchCode: string; pinUserId?: string; pin?: string }): Promise<FnbActionResult<{ ok: boolean; approvers: number; managers: number }>> {
  const blank = { ok: false, approvers: 0, managers: 0 };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const db = schemaAdmin().schema("fnb");
    const request = asRows((await db.from("branch_stock_requests").select("id,from_branch_code,governance_status").eq("id", input.requestId).limit(1)).data)[0];
    if (!request) return result(blank, "ไม่พบคำขอ");
    let userId = access.userId;
    let name = access.displayActorName;
    if (input.pinUserId && input.pinUserId !== access.userId) {
      const token = text(input.pinUserId);
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token);
      if (!uuid) return result(blank, "เลือกชื่อเพื่อนพนักงานในสาขา");
      const byEmployee = asRows((await db.from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active").eq("id", token).limit(1)).data)[0];
      const employee = byEmployee || asRows((await db.from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active").eq("user_id", token).limit(1)).data)[0];
      if (!employee || text(employee.employment_status) !== "ACTIVE" || employee.is_active === false) return result(blank, "ไม่พบพนักงานที่ใช้งานอยู่");
      const profileId = text(employee.user_id);
      if (!profileId) return result(blank, "พนักงานคนนี้ยังไม่ผูกบัญชีสำหรับตรวจ PIN");
      const profile = await schemaAdmin().from("user_profiles").select("pin_code,full_name").eq("id", profileId).maybeSingle();
      const pin = text((profile.data as { pin_code?: string } | null)?.pin_code);
      if (!pin || pin !== text(input.pin)) return result(blank, "รหัส PIN ไม่ถูกต้อง");
      userId = profileId;
      name = text(employee.nickname) || text(employee.full_name_th) || text((profile.data as { full_name?: string } | null)?.full_name) || "คู่กะ";
    }
    const manager = isFnbExecutive(access.ctx) || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" || access.ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    const roster = asRows((await db.from("shift_crew_rosters").select("crew_members_json").eq("branch_code", text(request.from_branch_code)).eq("work_date", todayBangkok()).limit(4)).data);
    const onShift = roster.some((row) => JSON.stringify(row.crew_members_json ?? "").includes(userId));
    if (!manager && !onShift) return result(blank, "เฉพาะพนักงานที่เข้ากะสาขาต้นทางหรือผู้จัดการกดตกลงได้");
    const saved = await db.from("branch_stock_request_approvals").insert({
      request_id: input.requestId,
      approver_user_id: userId,
      approver_name: name,
      approver_role: manager && userId === access.userId ? "MANAGER_OR_EXEC" : "LENDER_SHIFT_STAFF",
    });
    if (saved.error) return fail(blank, saved.error, /duplicate|unique/i.test(saved.error.message || "") ? "คนนี้ลงชื่อแล้ว" : "ลงชื่อไม่สำเร็จ");
    const quorum = await refreshQuorum(input.requestId);
    return result({ ok: true, approvers: quorum.total, managers: quorum.managers });
  } catch (error) {
    return caught(blank, error, "ลงชื่อไม่สำเร็จ");
  }
}

export async function lenderDecideBranchRequestAction(input: { requestId: string; branchCode: string; decision: "APPROVE" | "REJECT"; approvedQty?: number; note?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const row = asRows((await db.from("branch_stock_requests").select("id,from_branch_code,status,governance_status,requested_qty,original_requested_qty").eq("id", input.requestId).limit(1)).data)[0];
    if (!row) return result({ ok: false }, "ไม่พบคำขอ");
    if (text(row.from_branch_code) !== input.branchCode && !isFnbExecutive(access.ctx)) return result({ ok: false }, "เฉพาะสาขาต้นทางตัดสินคำขอนี้");
    if (text(row.status) !== "REQUESTED") return result({ ok: false }, "รายการนี้ดำเนินการต่อแล้ว");
    const governance = text(row.governance_status);
    if (governance !== "PENDING_LENDER" && governance !== "PENDING_QUORUM") return result({ ok: false }, "สาขาต้นทางตัดสินรายการนี้ไปแล้ว");
    if (input.decision === "REJECT") {
      const reason = (input.note || "").trim();
      if (reason.length < 2) return result({ ok: false }, "ระบุเหตุผลสั้นๆ ที่ปฏิเสธ");
      const updated = await db.from("branch_stock_requests").update({
        status: "REJECTED",
        governance_status: "REJECTED",
        rejected_by_name: access.displayActorName,
        reject_reason: reason,
      }).eq("id", input.requestId);
      if (updated.error) return fail({ ok: false }, updated.error, "ปฏิเสธคำขอไม่สำเร็จ");
      return result({ ok: true });
    }
    const original = num(row.original_requested_qty) || num(row.requested_qty);
    const approved = Number(input.approvedQty) > 0 ? Number(input.approvedQty) : original;
    if (!Number.isFinite(approved) || approved <= 0 || approved > original) return result({ ok: false }, "จำนวนที่อนุมัติต้องมากกว่า 0 และไม่เกินยอดที่ขอ");
    const updated = await db.from("branch_stock_requests").update({
      original_requested_qty: original,
      approved_qty: approved,
      requested_qty: approved,
      lender_approved_by_name: access.displayActorName,
      lender_approved_at: new Date().toISOString(),
      lender_note: (input.note || "").trim() || null,
      governance_status: "PENDING_EXEC_ACK",
    }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "อนุมัติให้ยืมไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกผลสาขาต้นทางไม่สำเร็จ");
  }
}

export async function acknowledgeBranchLoanAction(input: { requestId: string; note?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess("");
    if (!access.ok) return result({ ok: false }, access.error);
    if (!isFnbExecutive(access.ctx)) return result({ ok: false }, "ขั้นรับทราบเป็นของพี่มะเส็ง");
    const updated = await schemaAdmin().schema("fnb").from("branch_stock_requests").update({
      governance_status: "EXEC_ACKNOWLEDGED",
      exec_ack_by_user_id: access.userId,
      exec_ack_by_name: access.displayActorName,
      exec_ack_at: new Date().toISOString(),
      exec_ack_note: (input.note || "").trim() || null,
    }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "รับทราบรายการยืมไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "รับทราบรายการยืมไม่สำเร็จ");
  }
}

export async function dispatchBranchRequestAction(input: { requestId: string; branchCode: string; slot: "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE"; qty: number; photoUrl: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const row = asRows((await db.from("branch_stock_requests").select("id,status,from_branch_code,to_branch_code,request_no,request_mode,item_id,count_uom,is_catch_weight_piece,uom_to_recipe_factor,allow_direct_front_receive,requested_qty,approved_qty,governance_status,lender_approved_at").eq("id", input.requestId).limit(1)).data)[0];
    if (!row || text(row.from_branch_code) !== input.branchCode) return result({ ok: false }, "เฉพาะสาขาต้นทางแพ็กส่งได้");
    if (text(row.status) !== "REQUESTED") return result({ ok: false }, "รายการนี้ส่งของออกไปแล้ว");
    const governance = text(row.governance_status);
    const lenderReady = governance === "PENDING_EXEC_ACK" || governance === "EXEC_ACKNOWLEDGED" || governance === "QUORUM_APPROVED" || Boolean(text(row.lender_approved_at));
    const votes = asRows((await db.from("branch_stock_request_approvals").select("id").eq("request_id", input.requestId).limit(10)).data);
    if (!lenderReady && votes.length === 0) return result({ ok: false }, "ต้องให้สาขาต้นทางอนุมัติก่อนส่งของ");
    if (input.slot === "FRONT_DISPLAY" && row.allow_direct_front_receive !== true) return result({ ok: false }, "สินค้านี้รับจากหน้าบาร์โดยตรงไม่ได้");
    const location = await place(input.branchCode, input.slot);
    if (!location) return result({ ok: false }, "ไม่พบคลังที่เลือก");
    const qty = Number(input.qty);
    const cap = num(row.approved_qty) || num(row.requested_qty);
    if (!Number.isFinite(qty) || qty <= 0) return result({ ok: false }, "กรอกจำนวนที่ส่งจริง");
    if (cap > 0 && qty > cap) return result({ ok: false }, "จำนวนที่ส่งต้องไม่เกินยอดที่อนุมัติ");
    const factor = row.is_catch_weight_piece === true ? await effectiveCatchWeightFactor(input.branchCode, text(row.item_id), num(row.uom_to_recipe_factor) || 110) : (num(row.uom_to_recipe_factor) || 1);
    const recipe = qty * factor;
    const posted = await postMove({ branch: input.branchCode, itemId: text(row.item_id), location, tx: text(row.request_mode) === "LOAN" ? "LOAN_OUT" : "TRANSFER_OUT", qty: -recipe, pieces: row.is_catch_weight_piece === true ? -qty : 0, unitCostExVat: await avgCost(text(row.item_id)), actorName: access.displayActorName, refId: input.requestId, note: `${text(row.request_mode) === "LOAN" ? "ส่งยืมออก" : "โอนออก"} ${text(row.request_no)} ไป ${text(row.to_branch_code)} (${prettyQty(qty)} ${text(row.count_uom)})` });
    if (posted.error) return fail({ ok: false }, posted.error, "ตัดสต็อกต้นทางไม่สำเร็จ");
    const lots = await takeLots(input.branchCode, location, text(row.item_id), qty);
    const updated = await db.from("branch_stock_requests").update({ status: "IN_TRANSIT", from_location_code: location, dispatched_qty: qty, dispatch_photo_url: input.photoUrl, dispatch_lots_json: lots, dispatched_at: new Date().toISOString(), dispatched_by_user_id: access.userId, dispatched_by_name: access.displayActorName }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "อัปเดตสถานะส่งของไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ส่งมอบสินค้าไม่สำเร็จ");
  }
}

export async function receiveBranchRequestAction(input: { requestId: string; branchCode: string; goodQty: number; damagedQty: number; slot: "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE"; riderAmount: number; slipUrl: string; damagePhotoUrl: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const row = asRows((await db.from("branch_stock_requests").select("id,status,from_branch_code,to_branch_code,request_mode,item_id,count_uom,is_catch_weight_piece,uom_to_recipe_factor,allow_direct_front_receive,dispatch_lots_json,request_no").eq("id", input.requestId).limit(1)).data)[0];
    if (!row || text(row.to_branch_code) !== input.branchCode) return result({ ok: false }, "เฉพาะสาขาปลายทางรับของได้");
    if (text(row.status) !== "IN_TRANSIT") return result({ ok: false }, "รายการนี้รับเข้าคลังไปแล้ว หรือยังไม่ได้ส่งออกจากต้นทาง");
    if (input.slot === "FRONT_DISPLAY" && row.allow_direct_front_receive !== true) return result({ ok: false }, "สินค้านี้เก็บเข้าหน้าบาร์โดยตรงไม่ได้");
    const location = await place(input.branchCode, input.slot);
    const good = Number(input.goodQty);
    if (!Number.isFinite(good) || good < 0) return result({ ok: false }, "กรอกจำนวนดีที่รับจริง");
    const factor = row.is_catch_weight_piece === true ? await effectiveCatchWeightFactor(input.branchCode, text(row.item_id), num(row.uom_to_recipe_factor) || 110) : (num(row.uom_to_recipe_factor) || 1);
    const loan = text(row.request_mode) === "LOAN";
    const posted = await postMove({ branch: input.branchCode, itemId: text(row.item_id), location, tx: loan ? "LOAN_IN" : "TRANSFER_IN", qty: good * factor, pieces: row.is_catch_weight_piece === true ? good : 0, unitCostExVat: await avgCost(text(row.item_id)), actorName: access.displayActorName, refId: input.requestId, note: `${loan ? "รับของยืมเข้า" : "รับโอนเข้า"} ${text(row.request_no)} จาก ${text(row.from_branch_code)} (${prettyQty(good)} ${text(row.count_uom)})` });
    if (posted.error) return fail({ ok: false }, posted.error, "รับสินค้าเข้าสต็อกไม่สำเร็จ");
    const lots = Array.isArray(row.dispatch_lots_json) ? row.dispatch_lots_json as Partial<MovedLot>[] : [];
    await giveLots(input.branchCode, location, text(row.item_id), lots.map((lot) => ({ expiry: text(lot.expiry), qty: Math.min(num(lot.qty), good), entry_mode: text(lot.entry_mode) || "EXP", mfg_date: text(lot.mfg_date) || null, shelf_life_value: lot.shelf_life_value == null ? null : num(lot.shelf_life_value), shelf_life_unit: text(lot.shelf_life_unit) || null })), text(row.count_uom), access.displayActorName);
    const updated = await db.from("branch_stock_requests").update({
      status: loan ? "ACTIVE_LOAN" : "COMPLETED",
      to_location_code: location,
      received_good_qty: good,
      transit_damaged_qty: Number(input.damagedQty) || 0,
      damage_photo_url: input.damagePhotoUrl || null,
      remaining_loan_qty: loan ? good : 0,
      due_return_date: loan ? addFnbCalendarDays(todayBangkok(), 3) : null,
      received_at: new Date().toISOString(),
      received_by_user_id: access.userId,
      received_by_name: access.displayActorName,
    }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "อัปเดตการรับสินค้าไม่สำเร็จ");
    if (Number(input.riderAmount) > 0) {
      await db.from("store_reimbursements").insert({
        id: crypto.randomUUID(),
        reimb_no: `FNB-RB-${todayBangkok().replace(/-/g, "")}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
        branch_code: input.branchCode,
        expense_date: todayBangkok(),
        reimb_mode: "STAFF_ADVANCE_REIMBURSE",
        staff_name: access.displayActorName,
        vendor_or_purpose: `ค่ารายเดอร์ ${text(row.request_no)}`,
        base_amount_ex_vat: Number(input.riderAmount),
        vat_amount: 0,
        total_amount: Number(input.riderAmount),
        accounting_tax_tier: "INTERNAL_1_3",
        bill_image_urls: input.slipUrl ? [input.slipUrl] : [],
        payout_status: "PENDING_PAYOUT",
      });
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "รับสินค้าไม่สำเร็จ");
  }
}

export async function sendLoanReturnAction(input: { requestId: string; branchCode: string; qty: number; slot: "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE"; photoUrl: string; riderAmount: number; slipUrl: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const row = asRows((await db.from("branch_stock_requests").select("id,status,to_branch_code,from_branch_code,item_id,count_uom,is_catch_weight_piece,uom_to_recipe_factor,remaining_loan_qty,request_no").eq("id", input.requestId).limit(1)).data)[0];
    if (!row || text(row.to_branch_code) !== input.branchCode) return result({ ok: false }, "เฉพาะสาขาผู้ยืมส่งคืนได้");
    if (text(row.status) !== "ACTIVE_LOAN") return result({ ok: false }, "รายการนี้ยังไม่ใช่ของที่ยืมอยู่ หรือส่งคืนออกไปแล้ว");
    const qty = Number(input.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > num(row.remaining_loan_qty)) return result({ ok: false }, "จำนวนส่งคืนต้องไม่เกินยอดค้าง");
    const location = await place(input.branchCode, input.slot);
    const factor = row.is_catch_weight_piece === true ? await effectiveCatchWeightFactor(input.branchCode, text(row.item_id), num(row.uom_to_recipe_factor) || 110) : (num(row.uom_to_recipe_factor) || 1);
    const posted = await postMove({ branch: input.branchCode, itemId: text(row.item_id), location, tx: "LOAN_RETURN_OUT", qty: -(qty * factor), pieces: row.is_catch_weight_piece === true ? -qty : 0, unitCostExVat: await avgCost(text(row.item_id)), actorName: access.displayActorName, refId: input.requestId, note: "ส่งคืนสินค้าที่ยืม" });
    if (posted.error) return fail({ ok: false }, posted.error, "ตัดสต็อกตอนส่งคืนไม่สำเร็จ");
    await takeLots(input.branchCode, location, text(row.item_id), qty);
    const shipment = await db.from("branch_stock_return_shipments").insert({ request_id: input.requestId, qty, from_location_code: location, photo_url: input.photoUrl, status: "IN_TRANSIT_RETURN", sent_by_name: access.displayActorName });
    if (shipment.error) return fail({ ok: false }, shipment.error, "บันทึกใบส่งคืนไม่สำเร็จ");
    const updated = await db.from("branch_stock_requests").update({ status: "RETURN_IN_TRANSIT", in_transit_return_qty: qty }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "อัปเดตสถานะส่งคืนไม่สำเร็จ");
    if (Number(input.riderAmount) > 0) {
      await db.from("store_reimbursements").insert({
        id: crypto.randomUUID(),
        reimb_no: `FNB-RB-${todayBangkok().replace(/-/g, "")}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
        branch_code: input.branchCode,
        expense_date: todayBangkok(),
        reimb_mode: "STAFF_ADVANCE_REIMBURSE",
        staff_name: access.displayActorName,
        vendor_or_purpose: `ค่ารายเดอร์ส่งคืน ${text(row.request_no)}`,
        base_amount_ex_vat: Number(input.riderAmount),
        vat_amount: 0,
        total_amount: Number(input.riderAmount),
        accounting_tax_tier: "INTERNAL_1_3",
        bill_image_urls: input.slipUrl ? [input.slipUrl] : [],
        payout_status: "PENDING_PAYOUT",
      });
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ส่งคืนสินค้าไม่สำเร็จ");
  }
}

export async function confirmLoanReturnReceiptAction(input: { requestId: string; branchCode: string; qty: number; slot: "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE" }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const row = asRows((await db.from("branch_stock_requests").select("id,status,from_branch_code,item_id,count_uom,is_catch_weight_piece,uom_to_recipe_factor,remaining_loan_qty,returned_confirmed_qty,in_transit_return_qty,allow_direct_front_receive").eq("id", input.requestId).limit(1)).data)[0];
    if (!row || text(row.from_branch_code) !== input.branchCode) return result({ ok: false }, "เฉพาะสาขาผู้ให้ยืมรับของคืนได้");
    if (text(row.status) !== "RETURN_IN_TRANSIT") return result({ ok: false }, "รายการนี้รับของคืนไปแล้ว หรือยังไม่ได้ส่งคืนจากสาขาผู้ยืม");
    if (input.slot === "FRONT_DISPLAY" && row.allow_direct_front_receive !== true) return result({ ok: false }, "สินค้านี้เก็บเข้าหน้าบาร์โดยตรงไม่ได้");
    const qty = Number(input.qty);
    if (!Number.isFinite(qty) || qty <= 0) return result({ ok: false }, "กรอกจำนวนที่รับคืน");
    const location = await place(input.branchCode, input.slot);
    const factor = row.is_catch_weight_piece === true ? await effectiveCatchWeightFactor(input.branchCode, text(row.item_id), num(row.uom_to_recipe_factor) || 110) : (num(row.uom_to_recipe_factor) || 1);
    const posted = await postMove({ branch: input.branchCode, itemId: text(row.item_id), location, tx: "LOAN_RETURN_IN", qty: qty * factor, pieces: row.is_catch_weight_piece === true ? qty : 0, unitCostExVat: await avgCost(text(row.item_id)), actorName: access.displayActorName, refId: input.requestId, note: "รับสินค้าคืน" });
    if (posted.error) return fail({ ok: false }, posted.error, "รับของคืนเข้าสต็อกไม่สำเร็จ");
    const remaining = Math.max(0, num(row.remaining_loan_qty) - qty);
    const updated = await db.from("branch_stock_requests").update({
      returned_confirmed_qty: num(row.returned_confirmed_qty) + qty,
      remaining_loan_qty: remaining,
      in_transit_return_qty: 0,
      status: remaining <= 0 ? "COMPLETED" : "ACTIVE_LOAN",
      to_location_code: location,
    }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "อัปเดตยอดค้างคืนไม่สำเร็จ");
    await db.from("branch_stock_return_shipments").update({ status: "RECEIVED", received_qty: qty, to_location_code: location, received_by_user_id: access.userId, received_by_name: access.displayActorName, received_at: new Date().toISOString() }).eq("request_id", input.requestId).eq("status", "IN_TRANSIT_RETURN");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ยืนยันรับของคืนไม่สำเร็จ");
  }
}

export async function convertLoanToPermanentTransferAction(input: { requestId: string; branchCode: string; reason: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const manager = isFnbExecutive(access.ctx) || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" || access.ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    if (!manager) return result({ ok: false }, "เฉพาะผู้จัดการเปลี่ยนเป็นโอนขาดได้");
    if (input.reason.trim().length < 4) return result({ ok: false }, "ระบุเหตุผลอย่างน้อย 4 ตัวอักษร");
    const updated = await schemaAdmin().schema("fnb").from("branch_stock_requests").update({
      request_mode: "PERMANENT_TRANSFER",
      status: "COMPLETED",
      remaining_loan_qty: 0,
      governance_status: "QUORUM_APPROVED",
      note: input.reason.trim(),
    }).eq("id", input.requestId);
    if (updated.error) return fail({ ok: false }, updated.error, "เปลี่ยนเป็นโอนขาดไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "เปลี่ยนเป็นโอนขาดไม่สำเร็จ");
  }
}

export async function nudgePendingBranchTransfersLineAction(input: { brand: string; branchCode?: string; origin?: string }): Promise<FnbActionResult<{ ok: boolean; sentTo: string; messageText: string; warning?: string }>> {
  const blank = { ok: false, sentTo: "", messageText: "" };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode || "");
    if (!access.ok) return result(blank, access.error);
    const manager = isFnbExecutive(access.ctx) || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" || access.ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    if (!manager) return result(blank, "เฉพาะผู้จัดการหรือผู้บริหารส่งตามงานได้");
    const brand: FnbBrandCode = input.brand === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("branch_stock_requests").select("request_no,status,from_branch_code,to_branch_code,item_code,item_name_th,requested_qty,approved_qty,count_uom,brand_code,requested_at,created_at,requested_by_name,created_by_name").eq("brand_code", brand).in("status", ["REQUESTED", "IN_TRANSIT", "RETURN_IN_TRANSIT"]).order("created_at", { ascending: false }).limit(200);
    if (listed.error) return fail(blank, listed.error, "อ่านงานโอนค้างไม่สำเร็จ");
    const focus = text(input.branchCode);
    const rows = asRows(listed.data).filter((row) => !focus || text(row.from_branch_code) === focus || text(row.to_branch_code) === focus);
    const duty = (row: Record<string, unknown>) => {
      const status = text(row.status);
      if (status === "IN_TRANSIT") return { branch: text(row.to_branch_code), verb: "รอพนักงานกดตรวจรับของเข้าคลัง" };
      if (status === "RETURN_IN_TRANSIT") return { branch: text(row.from_branch_code), verb: "รอพนักงานกดรับของคืนเข้าคลัง" };
      return { branch: text(row.from_branch_code), verb: "รอพนักงานกดแพ็กส่ง & ตัดสต็อกต้นทาง" };
    };
    const groups = new Map<string, { verb: string; lines: string[] }>();
    for (const row of rows) {
      const next = duty(row);
      const bucket = groups.get(next.branch) || { verb: next.verb, lines: [] };
      const code = text(row.item_code).trim();
      const name = text(row.item_name_th).trim();
      const item = code && name && code !== name ? `${code} ${name}` : (name || code || "สินค้า");
      const qty = num(row.approved_qty) || num(row.requested_qty);
      bucket.lines.push(`- ${text(row.request_no)} ${item} ${qty} ${text(row.count_uom) || "ชิ้น"} (ขอเมื่อ ${formatFnbDateTimeTH(text(row.requested_at) || text(row.created_at))} โดย ${text(row.requested_by_name) || text(row.created_by_name) || "พนักงาน"})`);
      if (!groups.has(next.branch)) groups.set(next.branch, bucket);
      else if (!bucket.verb.includes(next.verb)) bucket.verb = `${bucket.verb} / ${next.verb}`;
    }
    const host = text(input.origin).startsWith("http") ? text(input.origin).replace(/\/$/, "") : text(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL);
    const origin = host ? (host.startsWith("http") ? host.replace(/\/$/, "") : `https://${host}`) : "";
    const link = withExternalBrowser(`${origin}${brand === "CHATORN" ? "/liff/chatorn" : "/liff/luckycup"}`);
    const messageText = groups.size === 0
      ? "ไม่มีงานโอน/ยืมค้างในคิวนี้"
      : ["📦 แจ้งงานโอน/ยืมสินค้ารอดำเนินการ", ...[...groups.entries()].map(([branch, bucket]) => `สาขา ${branch} ${bucket.verb} ${bucket.lines.length} รายการ\n${bucket.lines.join("\n")}`), `เปิดมือถือ ${link}`].join("\n");
    if (groups.size === 0) return result({ ok: true, sentTo: "", messageText, warning: "ไม่มีรายการให้ตาม" });
    const [branchBook, policy] = await Promise.all([
      db.from("branches").select("branch_code,branch_line_group_id").eq("brand_code", brand).limit(20),
      db.from("wfm_brand_policies").select("line_notify_target_id").eq("brand_code", brand).maybeSingle(),
    ]);
    const groupOf = new Map(asRows(branchBook.data).map((row) => [text(row.branch_code), text(row.branch_line_group_id)]));
    const targets = [...new Set([...groups.keys()].map((code) => groupOf.get(code) || "").filter(Boolean))];
    const fallback = text((policy.data as { line_notify_target_id?: string } | null)?.line_notify_target_id);
    const sendTo = targets.length > 0 ? targets : (fallback ? [fallback] : []);
    let warning = "";
    for (const target of sendTo) {
      const sent = await pushFnbWfmText(brand, target, messageText);
      if (!sent.ok) warning = sent.error || "ส่ง LINE ไม่สำเร็จ";
    }
    if (sendTo.length === 0) warning = "บันทึกข้อความแล้ว แต่ยังไม่ได้ผูกกลุ่ม LINE รายสาขา";
    return result({ ok: true, sentTo: sendTo[0] || "", messageText, warning: warning || undefined });
  } catch (error) {
    return caught(blank, error, "ส่งตามงานโอนไม่สำเร็จ");
  }
}
