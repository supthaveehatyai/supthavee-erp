"use server";

import { resolveFnbActor } from "@/lib/fnb/actor";
import { verifyShiftWriteAccess } from "@/lib/fnb/shift-guard";
import { addFnbCalendarDays } from "@/lib/fnb/date-format";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { compareDisplayFamily, resolveDisplayFamily } from "@/lib/fnb/display-order";
import { posSoldQtyByItem } from "@/lib/fnb/pos-sold";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text } from "@/lib/fnb/rows";
import { schemaAdmin, type SchemaTable } from "@/lib/holding/schema-db";
import type { FnbActionResult, FnbClosingCabinet, FnbClosingCountMode, FnbClosingSaveStatus, FnbClosingShowcaseBoard, FnbClosingShowcaseItem } from "@/types/fnb";

const GROUPS: { code: FnbClosingCabinet; title: string; mode: FnbClosingCountMode }[] = [
  { code: "BAKERY_SHOWCASE", title: "🥐 ตู้แช่โชว์เบเกอรี่", mode: "PIECE_RECONCILE" },
  { code: "ICE_CREAM_FREEZER", title: "🍦 ตู้แช่แข็งไอศกรีม", mode: "FULL_BOX_PAR_CHECK" },
  { code: "PREMIUM_SHELF", title: "🎁 ชั้นโชว์ของพรีเมียม", mode: "PIECE_RECONCILE" },
];

const REASONS = new Set(["FORGOT_MIDDAY_RESTOCK_LOG", "FORGOT_WASTE_LOG", "REMADE_OR_SAMPLE", "UNEXPLAINED_SHRINKAGE", "CONE_BROKEN"]);

function blankBoard(): FnbClosingShowcaseBoard {
  return { posFinalized: false, groups: GROUPS.map((group) => ({ code: group.code, title: group.title, items: [] })) };
}

function skipAutoMove(notes: string, autoClose: unknown): boolean {
  return notes.startsWith("CANCELLED|") || notes.startsWith("[AUTO_SYNC]") || notes.startsWith("[AUTO_BAR_ROLLOVER]") || autoClose === true;
}

async function movement(branchCode: string, workDate: string) {
  const db = schemaAdmin().schema("fnb");
  const yesterday = addFnbCalendarDays(workDate, -1);
  const [locations, openings, transfers, writeOffs, prior, afternoon, sold, todayCounts, items] = await Promise.all([
    db.from("storage_locations").select("location_code,zone_type").eq("branch_code", branchCode).eq("is_active", true).limit(20),
    db.from("zone_stock_counts").select("item_id,location_code,counted_qty,count_stage").eq("branch_code", branchCode).eq("count_date", workDate).eq("count_stage", "OPENING").limit(2000),
    db.from("internal_zone_transfers").select("item_id,to_location_code,qty_in_count_uom,notes,is_auto_reconciled_at_close").eq("branch_code", branchCode).eq("work_date", workDate).limit(500),
    db.from("item_write_offs").select("item_id,qty_in_count_uom").eq("branch_code", branchCode).eq("work_date", workDate).limit(500),
    db.from("daily_shelf_checks").select("item_id,actual_closing_front_qty").eq("branch_code", branchCode).eq("check_date", yesterday).limit(500),
    db.from("shift_closings").select("id,verification_status").eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", "AFTERNOON").maybeSingle(),
    posSoldQtyByItem(branchCode, workDate),
    db.from("zone_stock_counts").select("item_id,location_code,counted_qty,count_stage").eq("branch_code", branchCode).eq("count_date", workDate).limit(4000),
    db.from("items").select("id,recipe_per_count_uom,item_category,short_code").eq("is_active", true).limit(800),
  ]);
  const front = asRows(locations.data).find((row) => text(row.zone_type) === "FRONT_DISPLAY");
  const frontCode = text(front?.location_code);
  const sub = asRows(locations.data).find((row) => text(row.zone_type) === "SUB_STOCK");
  const subCode = text(sub?.location_code);
  const opening = new Map<string, number>();
  for (const row of asRows(openings.data)) {
    if (frontCode && text(row.location_code) !== frontCode) continue;
    opening.set(text(row.item_id), num(row.counted_qty));
  }
  for (const row of asRows(prior.data)) {
    const itemId = text(row.item_id);
    if (!opening.has(itemId) && row.actual_closing_front_qty != null) opening.set(itemId, num(row.actual_closing_front_qty));
  }
  const restock = new Map<string, number>();
  for (const row of asRows(transfers.data)) {
    if (skipAutoMove(text(row.notes), row.is_auto_reconciled_at_close)) continue;
    if (frontCode && text(row.to_location_code) !== frontCode) continue;
    const itemId = text(row.item_id);
    restock.set(itemId, (restock.get(itemId) ?? 0) + num(row.qty_in_count_uom));
  }
  const waste = new Map<string, number>();
  for (const row of asRows(writeOffs.data)) {
    const itemId = text(row.item_id);
    waste.set(itemId, (waste.get(itemId) ?? 0) + num(row.qty_in_count_uom));
  }
  const perOf = new Map(asRows(items.data).map((row) => [text(row.id), Math.max(num(row.recipe_per_count_uom) || 1, 0.0001)]));
  const frontOpenGrams = new Map<string, number>();
  const subStockExpected = new Map<string, number>();
  const aggregated = await callFnbRpc("get_branch_stock_balances_aggregated", { p_branch_codes: [branchCode], p_item_ids: null });
  const body = aggregated.data && typeof aggregated.data === "object" ? aggregated.data as Record<string, unknown> : {};
  const balanceRows = !aggregated.error && body.ok !== false
    ? asRows(Array.isArray(body.rows) ? body.rows : Array.isArray(aggregated.data) ? aggregated.data : [])
    : asRows((await db.from("stock_ledger").select("item_id,location_code,qty_delta").eq("branch_code", branchCode).limit(8000)).data);
  const fromRpc = !aggregated.error && body.ok !== false;
  for (const row of balanceRows) {
    const itemId = text(row.item_id);
    const loc = text(row.location_code);
    const recipe = fromRpc ? num(row.recipe_qty) : num(row.qty_delta);
    if (frontCode && loc === frontCode) frontOpenGrams.set(itemId, (frontOpenGrams.get(itemId) ?? 0) + recipe);
    if (subCode && loc === subCode) {
      const boxes = recipe / (perOf.get(itemId) || 1);
      subStockExpected.set(itemId, (subStockExpected.get(itemId) ?? 0) + boxes);
    }
  }
  const subStockActual = new Map<string, number>();
  for (const row of asRows(todayCounts.data)) {
    if (!subCode || text(row.location_code) !== subCode) continue;
    const itemId = text(row.item_id);
    const stage = text(row.count_stage);
    if (stage === "CLOSING" || !subStockActual.has(itemId)) subStockActual.set(itemId, num(row.counted_qty));
  }
  const shift = afternoon.data as { id?: string; verification_status?: string } | null;
  const shiftId = text(shift?.id);
  const sales = shiftId ? await db.from("shift_menu_sales").select("id").eq("shift_closing_id", shiftId).limit(1) : { data: [] };
  const posFinalized = Boolean(shiftId) && asRows(sales.data).length > 0;
  return { frontCode, subCode, opening, restock, waste, sold, posFinalized, frontOpenGrams, subStockExpected, subStockActual };
}

function itemOf(row: Record<string, unknown>, move: Awaited<ReturnType<typeof movement>>, saved: Record<string, unknown> | undefined): FnbClosingShowcaseItem {
  const itemId = text(row.id);
  const mode: FnbClosingCountMode = text(row.closing_count_mode) === "FULL_BOX_PAR_CHECK" ? "FULL_BOX_PAR_CHECK" : "PIECE_RECONCILE";
  const opening = move.opening.get(itemId) ?? 0;
  const restock = move.restock.get(itemId) ?? 0;
  const sold = mode === "FULL_BOX_PAR_CHECK" ? 0 : (move.sold.get(itemId) ?? 0);
  const waste = move.waste.get(itemId) ?? 0;
  const rawNet = Math.round((opening + restock - waste - sold) * 100) / 100;
  const expected = Math.max(0, rawNet);
  const rawActual = saved && saved.actual_closing_front_qty != null ? num(saved.actual_closing_front_qty) : null;
  const actual = rawActual == null ? null : mode === "FULL_BOX_PAR_CHECK" ? Math.min(1, Math.max(0, Math.trunc(rawActual))) : rawActual;
  const savedBack = saved && saved.back_qty != null ? num(saved.back_qty) : null;
  const countedSub = move.subStockActual.has(itemId) ? move.subStockActual.get(itemId) ?? null : savedBack;
  return {
    itemId,
    code: text(row.short_code),
    name: text(row.name_th),
    imageUrl: text(row.image_url) || (Array.isArray(row.image_urls) ? text(row.image_urls[0]) : ""),
    unitLabel: mode === "FULL_BOX_PAR_CHECK" ? "กล่อง" : (text(row.count_uom) || "ชิ้น"),
    mode,
    opening,
    restock,
    sold,
    waste,
    expected,
    actual,
    recountAttempts: num(saved?.recount_attempts),
    reasonCode: text(saved?.variance_reason_code),
    note: text(saved?.variance_note),
    hasSubStockZone: Boolean(move.subCode),
    frontOpenGrams: move.frontOpenGrams.get(itemId),
    subStockExpected: Math.round((move.subStockExpected.get(itemId) ?? 0) * 100) / 100,
    subStockActual: countedSub,
  };
}

export async function listClosingShowcaseAction(branchCode: string, workDate: string, actorSource: string, brandLock: string): Promise<FnbActionResult<FnbClosingShowcaseBoard>> {
  try {
    const actor = await resolveFnbActor({ actorSource, brandLock, branchCode });
    if (!actor.ok) return result(blankBoard(), actor.error);
    const db = schemaAdmin().schema("fnb");
    const [items, checks, move] = await Promise.all([
      db.from("items").select("id,short_code,name_th,count_uom,item_category,display_sub_group,carton_uom_label,image_url,image_urls,closing_cabinet_group,closing_count_mode,brand_scope,display_walk_order,is_provisional_hidden").eq("is_active", true).limit(800),
      db.from("daily_shelf_checks").select("item_id,actual_closing_front_qty,back_qty,recount_attempts,variance_reason_code,variance_note").eq("branch_code", branchCode).eq("check_date", workDate).limit(500),
      movement(branchCode, workDate),
    ]);
    if (items.error) return fail(blankBoard(), items.error, "อ่านตู้ปิดร้านไม่สำเร็จ");
    const saved = new Map(asRows(checks.data).map((row) => [text(row.item_id), row]));
    const brand = actor.actor.brandCode || brandLock;
    const catalog = asRows(items.data).filter((row) => {
      if (row.is_provisional_hidden === true) return false;
      const group = text(row.closing_cabinet_group);
      if (!group) return false;
      const scope = text(row.brand_scope);
      return !brand || !scope || scope === brand || scope === "ALL";
    });
    return result({
      posFinalized: move.posFinalized,
      groups: GROUPS.map((group) => ({
        code: group.code,
        title: group.title,
        items: catalog
          .filter((row) => text(row.closing_cabinet_group) === group.code)
          .sort((left, right) => compareDisplayFamily(
            { family: resolveDisplayFamily({ category: text(left.item_category), subGroup: text(left.display_sub_group), shortCode: text(left.short_code) }), walk: num(left.display_walk_order), name: text(left.name_th) },
            { family: resolveDisplayFamily({ category: text(right.item_category), subGroup: text(right.display_sub_group), shortCode: text(right.short_code) }), walk: num(right.display_walk_order), name: text(right.name_th) },
          ))
          .map((row) => itemOf(row, move, saved.get(text(row.id)))),
      })),
    });
  } catch (error) {
    return caught(blankBoard(), error, "อ่านตู้ปิดร้านไม่สำเร็จ");
  }
}

export async function saveClosingShowcaseItemAction(input: {
  branchCode: string;
  workDate: string;
  itemId: string;
  actualQty: number;
  actorSource: string;
  brandLock: string;
  reasonCode?: string;
  note?: string;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
  subStockQty?: number | null;
}): Promise<FnbActionResult<{ ok: boolean; status: FnbClosingSaveStatus; recountAttempts: number }>> {
  const blank = { ok: false, status: "WAITING_POS" as FnbClosingSaveStatus, recountAttempts: 0 };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const blocked = await verifyShiftWriteAccess({ branchCode: input.branchCode, workDate: input.workDate, targetShift: "SHIFT_2", userId: actor.actor.userId || "", clientShiftSlot: input.clientShiftSlot, isSupervisorOverride: false });
    if (blocked) return result(blank, blocked);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result(blank, locked);
    const typedActual = Math.round(Number(input.actualQty) * 100) / 100;
    if (!Number.isFinite(typedActual) || typedActual < 0) return result(blank, "กรอกยอดนับจริงที่เป็นตัวเลข");
    const db = schemaAdmin().schema("fnb");
    const itemRow = await db.from("items").select("id,closing_cabinet_group,closing_count_mode,count_uom").eq("id", input.itemId).maybeSingle();
    const item = itemRow.data as Record<string, unknown> | null;
    if (!item || !text(item.closing_cabinet_group)) return result(blank, "สินค้านี้ไม่ได้อยู่ในตู้ปิดร้าน");
    const mode = text(item.closing_count_mode) === "FULL_BOX_PAR_CHECK" ? "FULL_BOX_PAR_CHECK" : "PIECE_RECONCILE";
    const actual = mode === "FULL_BOX_PAR_CHECK" ? (typedActual >= 1 ? 1 : 0) : typedActual;
    const subStockQty = input.subStockQty == null ? null : Math.max(0, Math.trunc(Number(input.subStockQty) || 0));
    const move = await movement(input.branchCode, input.workDate);
    const opening = move.opening.get(input.itemId) ?? 0;
    const restock = move.restock.get(input.itemId) ?? 0;
    const sold = mode === "FULL_BOX_PAR_CHECK" ? 0 : (move.sold.get(input.itemId) ?? 0);
    const waste = move.waste.get(input.itemId) ?? 0;
    const rawNet = Math.round((opening + restock - waste - sold) * 100) / 100;
    const expected = Math.max(0, rawNet);
    const found = await db.from("daily_shelf_checks").select("id,recount_attempts,actual_closing_front_qty,variance_reason_code,variance_note").eq("branch_code", input.branchCode).eq("check_date", input.workDate).eq("item_id", input.itemId).maybeSingle();
    if (found.error) return fail(blank, found.error, "บันทึกยอดนับไม่สำเร็จ");
    const current = found.data as Record<string, unknown> | null;
    const attempts = num(current?.recount_attempts);
    const mismatch = mode === "PIECE_RECONCILE" && move.posFinalized && (actual !== expected || rawNet < -0.001);
    const incomingReason = text(input.reasonCode);
    const sameActual = current != null && num(current.actual_closing_front_qty) === actual;
    const storedReason = text(current?.variance_reason_code);
    const effectiveReason = REASONS.has(incomingReason)
      ? incomingReason
      : !incomingReason && sameActual && REASONS.has(storedReason)
        ? storedReason
        : "";
    const effectiveNote = REASONS.has(incomingReason) ? text(input.note) : effectiveReason ? text(current?.variance_note) : text(input.note);
    const posSold = move.sold.get(input.itemId) ?? 0;
    const boxNeedsReason = mode === "FULL_BOX_PAR_CHECK" && (actual > opening + restock || (actual < opening + restock && posSold <= 0));
    const explained = REASONS.has(effectiveReason) || text(input.note).trim().length > 0;
    const zoneInput = { branchCode: input.branchCode, workDate: input.workDate, itemId: input.itemId, frontCode: move.frontCode, actual, expected, opening, restock, sold, actorName: actor.actor.name, countUom: mode === "FULL_BOX_PAR_CHECK" ? "กล่อง" : (text(item.count_uom) || "ชิ้น") };
    if ((mismatch || boxNeedsReason) && !explained) {
      return result({ ok: true, status: "NEED_REASON", recountAttempts: Math.max(attempts, 1) });
    }
    const nextAttempts = mismatch ? Math.max(attempts, 1) : attempts;
    const written = await writeCheck({
      db,
      current,
      input,
      actorName: actor.actor.name,
      mode,
      group: text(item.closing_cabinet_group),
      opening,
      restock,
      sold,
      waste,
      expected,
      actual,
      attempts: nextAttempts,
      posFinalized: move.posFinalized,
      reason: mismatch || boxNeedsReason ? effectiveReason : "",
      note: mismatch || boxNeedsReason ? (effectiveNote || text(input.note)) : text(input.note),
      backQty: mode === "FULL_BOX_PAR_CHECK" ? (subStockQty ?? 0) : 0,
    });
    if (written) return fail(blank, written, "บันทึกยอดนับไม่สำเร็จ");
    const zoned = await syncClosingZone(db, zoneInput);
    if (zoned) return fail(blank, zoned, "บันทึกยอดนับไม่สำเร็จ");
    if (mode === "FULL_BOX_PAR_CHECK" && move.subCode && subStockQty != null) {
      const subZoned = await syncClosingZone(db, { ...zoneInput, frontCode: move.subCode, actual: subStockQty, expected: move.subStockExpected.get(input.itemId) ?? 0, countUom: "กล่อง" });
      if (subZoned) return fail(blank, subZoned, "บันทึกยอดนับไม่สำเร็จ");
    }
    if (mode === "FULL_BOX_PAR_CHECK") {
      const synced = await callFnbRpc("reconcile_ice_cream_two_zones_atomic", {
        p_branch_code: input.branchCode,
        p_work_date: input.workDate,
        p_stage_code: "CLOSING",
        p_item_id: input.itemId,
        p_open_tub_qty: actual,
        p_sub_stock_boxes: subStockQty,
        p_staff_name: actor.actor.name,
      });
      if (synced.error) return fail(blank, synced.error, "ซิงก์สมุดคลังไอศกรีมไม่สำเร็จ");
      const syncBody = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
      if (syncBody.ok === false) return result(blank, text(syncBody.error) || "ซิงก์สมุดคลังไอศกรีมไม่สำเร็จ");
    } else if (move.posFinalized) {
      const synced = await callFnbRpc("reconcile_showcase_front_ledger_atomic", {
        p_branch_code: input.branchCode,
        p_work_date: input.workDate,
        p_stage_code: "CLOSING",
        p_item_id: input.itemId,
        p_counted_qty: actual,
        p_staff_name: actor.actor.name,
        p_reason_code: (mismatch || boxNeedsReason ? effectiveReason : "") || null,
        p_pos_finalized: move.posFinalized,
      });
      if (synced.error) return fail(blank, synced.error, "ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ");
      const syncBody = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
      if (syncBody.ok === false) return result(blank, text(syncBody.error) || "ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ");
    }
    if (mode === "FULL_BOX_PAR_CHECK") return result({ ok: true, status: boxNeedsReason ? "LOGGED" : "BOX_SAVED", recountAttempts: nextAttempts });
    if (!move.posFinalized) return result({ ok: true, status: "WAITING_POS", recountAttempts: nextAttempts });
    if (!mismatch) return result({ ok: true, status: "MATCHED", recountAttempts: nextAttempts });
    return result({ ok: true, status: "LOGGED", recountAttempts: nextAttempts });
  } catch (error) {
    return caught(blank, error, "บันทึกยอดนับไม่สำเร็จ");
  }
}

export async function saveClosingCabinetBatchAction(input: { branchCode: string; workDate: string; cabinetCode: FnbClosingCabinet; actorSource: string; brandLock: string; clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null; lines: { itemId: string; actualQty: number; reasonCode?: string; note?: string; subStockQty?: number | null }[] }): Promise<FnbActionResult<{ ok: boolean; posFinalized: boolean; statuses: Record<string, FnbClosingSaveStatus>; blockedItemIds: string[] }>> {
  const blank = { ok: false, posFinalized: false, statuses: {} as Record<string, FnbClosingSaveStatus>, blockedItemIds: [] as string[] };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const blocked = await verifyShiftWriteAccess({ branchCode: input.branchCode, workDate: input.workDate, targetShift: "SHIFT_2", userId: actor.actor.userId || "", clientShiftSlot: input.clientShiftSlot, isSupervisorOverride: false });
    if (blocked) return result(blank, blocked);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result(blank, locked);
    const move = await movement(input.branchCode, input.workDate);
    const db = schemaAdmin().schema("fnb");
    const itemIds = [...new Set(input.lines.map((line) => line.itemId))];
    const [itemQuery, checkQuery, zoneQuery] = await Promise.all([
      itemIds.length ? db.from("items").select("id,closing_cabinet_group,closing_count_mode,count_uom").eq("closing_cabinet_group", input.cabinetCode).in("id", itemIds).limit(200) : Promise.resolve({ data: [], error: null }),
      itemIds.length ? db.from("daily_shelf_checks").select("id,item_id,recount_attempts,actual_closing_front_qty,variance_reason_code,variance_note").eq("branch_code", input.branchCode).eq("check_date", input.workDate).in("item_id", itemIds).limit(200) : Promise.resolve({ data: [], error: null }),
      itemIds.length && move.frontCode ? db.from("zone_stock_counts").select("id,item_id").eq("branch_code", input.branchCode).eq("location_code", move.frontCode).eq("count_date", input.workDate).eq("count_stage", "CLOSING").in("item_id", itemIds).limit(200) : Promise.resolve({ data: [], error: null }),
    ]);
    if (itemQuery.error) return fail(blank, itemQuery.error, "อ่านสินค้าในตู้ไม่สำเร็จ");
    if (checkQuery.error) return fail(blank, checkQuery.error, "อ่านยอดนับเดิมไม่สำเร็จ");
    if (zoneQuery.error) return fail(blank, zoneQuery.error, "อ่านจุดนับปิดร้านไม่สำเร็จ");
    const items = new Map(asRows(itemQuery.data).map((row) => [text(row.id), row]));
    const checks = new Map(asRows(checkQuery.data).map((row) => [text(row.item_id), row]));
    const zones = new Map(asRows(zoneQuery.data).map((row) => [text(row.item_id), text(row.id)]));
    const statuses: Record<string, FnbClosingSaveStatus> = {};
    const blockedItemIds: string[] = [];
    const writes = input.lines.map(async (line) => {
      const item = items.get(line.itemId);
      if (!item) return "สินค้านี้ไม่ได้อยู่ในตู้ที่เลือก";
      const typedActual = Math.round(Number(line.actualQty) * 100) / 100;
      if (!Number.isFinite(typedActual) || typedActual < 0) return "กรอกยอดนับจริงที่เป็นตัวเลข";
      const mode = text(item.closing_count_mode) === "FULL_BOX_PAR_CHECK" ? "FULL_BOX_PAR_CHECK" : "PIECE_RECONCILE";
      const actual = mode === "FULL_BOX_PAR_CHECK" ? (typedActual >= 1 ? 1 : 0) : typedActual;
      const subStockQty = line.subStockQty == null ? null : Math.max(0, Math.trunc(Number(line.subStockQty) || 0));
      const opening = move.opening.get(line.itemId) ?? 0;
      const restock = move.restock.get(line.itemId) ?? 0;
      const sold = mode === "FULL_BOX_PAR_CHECK" ? 0 : (move.sold.get(line.itemId) ?? 0);
      const waste = move.waste.get(line.itemId) ?? 0;
      const rawNet = Math.round((opening + restock - waste - sold) * 100) / 100;
      const expected = Math.max(0, rawNet);
      const current = checks.get(line.itemId);
      const attempts = num(current?.recount_attempts);
      const mismatch = mode === "PIECE_RECONCILE" && move.posFinalized && (actual !== expected || rawNet < -0.001);
      const incomingReason = text(line.reasonCode);
      const sameActual = current != null && num(current.actual_closing_front_qty) === actual;
      const storedReason = text(current?.variance_reason_code);
      const effectiveReason = REASONS.has(incomingReason) ? incomingReason : !incomingReason && sameActual && REASONS.has(storedReason) ? storedReason : "";
      const effectiveNote = text(line.note);
      const posSold = move.sold.get(line.itemId) ?? 0;
      const boxNeedsReason = mode === "FULL_BOX_PAR_CHECK" && (actual > opening + restock || (actual < opening + restock && posSold <= 0));
      const explained = REASONS.has(effectiveReason) || effectiveNote.trim().length > 0;
      const nextAttempts = mismatch ? Math.max(attempts, 1) : attempts;
      const reason = mismatch || boxNeedsReason ? effectiveReason : "";
      const note = mismatch || boxNeedsReason ? (effectiveNote || text(current?.variance_note)) : effectiveNote;
      const [checked, zoned] = await Promise.all([
        writeCheck({ db, current: current ?? null, input: { branchCode: input.branchCode, workDate: input.workDate, itemId: line.itemId }, actorName: actor.actor.name, mode, group: text(item.closing_cabinet_group), opening, restock, sold, waste, expected, actual, attempts: nextAttempts, posFinalized: move.posFinalized, reason, note, backQty: mode === "FULL_BOX_PAR_CHECK" ? (subStockQty ?? 0) : 0 }),
        (async () => {
          if (!move.frontCode) return null;
          const zoneId = zones.get(line.itemId) || "";
          const zonePayload = { branch_code: input.branchCode, location_code: move.frontCode, item_id: line.itemId, count_date: input.workDate, count_stage: "CLOSING", counted_qty: actual, expected_qty: expected, opening_qty_ref: opening, replenished_in_qty: restock, pos_sold_qty: sold, shrinkage_diff_qty: expected - actual, staff_name: actor.actor.name, count_uom: mode === "FULL_BOX_PAR_CHECK" ? "กล่อง" : (text(item.count_uom) || "ชิ้น") };
          const zoneWritten = zoneId ? await db.from("zone_stock_counts").update(zonePayload).eq("id", zoneId) : await db.from("zone_stock_counts").insert(zonePayload);
          if (zoneWritten.error) return zoneWritten.error;
          if (mode === "FULL_BOX_PAR_CHECK" && move.subCode && subStockQty != null) {
            const existingSub = await db.from("zone_stock_counts").select("id").eq("branch_code", input.branchCode).eq("location_code", move.subCode).eq("count_date", input.workDate).eq("count_stage", "CLOSING").eq("item_id", line.itemId).maybeSingle();
            const subId = text((existingSub.data as { id?: string } | null)?.id);
            const subPayload = { branch_code: input.branchCode, location_code: move.subCode, item_id: line.itemId, count_date: input.workDate, count_stage: "CLOSING", counted_qty: subStockQty, expected_qty: move.subStockExpected.get(line.itemId) ?? 0, staff_name: actor.actor.name, count_uom: "กล่อง" };
            const subWritten = subId ? await db.from("zone_stock_counts").update(subPayload).eq("id", subId) : await db.from("zone_stock_counts").insert(subPayload);
            return subWritten.error;
          }
          return null;
        })(),
      ]);
      if (checked) return checked.message || "บันทึกยอดนับไม่สำเร็จ";
      if (zoned) return zoned.message || "บันทึกยอดนับไม่สำเร็จ";
      const status: FnbClosingSaveStatus = (mismatch || boxNeedsReason) && !explained ? "NEED_REASON" : mode === "FULL_BOX_PAR_CHECK" ? (boxNeedsReason ? "LOGGED" : "BOX_SAVED") : !move.posFinalized ? "WAITING_POS" : mismatch ? "LOGGED" : "MATCHED";
      statuses[line.itemId] = status;
      if (status === "NEED_REASON") blockedItemIds.push(line.itemId);
      if (status !== "NEED_REASON" && mode === "FULL_BOX_PAR_CHECK") {
        const synced = await callFnbRpc("reconcile_ice_cream_two_zones_atomic", {
          p_branch_code: input.branchCode,
          p_work_date: input.workDate,
          p_stage_code: "CLOSING",
          p_item_id: line.itemId,
          p_open_tub_qty: actual,
          p_sub_stock_boxes: subStockQty,
          p_staff_name: actor.actor.name,
        });
        if (synced.error) return synced.error.message || "ซิงก์สมุดคลังไอศกรีมไม่สำเร็จ";
        const syncBody = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
        if (syncBody.ok === false) return text(syncBody.error) || "ซิงก์สมุดคลังไอศกรีมไม่สำเร็จ";
      } else if (status !== "NEED_REASON" && move.posFinalized) {
        const synced = await callFnbRpc("reconcile_showcase_front_ledger_atomic", {
          p_branch_code: input.branchCode,
          p_work_date: input.workDate,
          p_stage_code: "CLOSING",
          p_item_id: line.itemId,
          p_counted_qty: actual,
          p_staff_name: actor.actor.name,
          p_reason_code: (mismatch || boxNeedsReason ? effectiveReason : "") || null,
          p_pos_finalized: move.posFinalized,
        });
        if (synced.error) return synced.error.message || "ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ";
        const syncBody = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
        if (syncBody.ok === false) return text(syncBody.error) || "ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ";
      }
      return "";
    });
    const errors = (await Promise.all(writes)).filter(Boolean);
    if (errors.length > 0) return result(blank, errors[0]);
    return result({ ok: true, posFinalized: move.posFinalized, statuses, blockedItemIds });
  } catch (error) {
    return caught(blank, error, "บันทึกยอดนับทั้งตู้ไม่สำเร็จ");
  }
}

async function syncClosingZone(db: { from: (table: string) => SchemaTable }, input: {
  branchCode: string;
  workDate: string;
  itemId: string;
  frontCode: string;
  actual: number;
  expected: number;
  opening: number;
  restock: number;
  sold: number;
  actorName: string;
  countUom: string;
}): Promise<{ message?: string } | null> {
  if (!input.frontCode) return null;
  const existingZone = await db.from("zone_stock_counts").select("id").eq("branch_code", input.branchCode).eq("location_code", input.frontCode).eq("count_date", input.workDate).eq("count_stage", "CLOSING").eq("item_id", input.itemId).maybeSingle();
  if (existingZone.error) return existingZone.error;
  const zoneId = text((existingZone.data as { id?: string } | null)?.id);
  const zonePayload = {
    branch_code: input.branchCode,
    location_code: input.frontCode,
    item_id: input.itemId,
    count_date: input.workDate,
    count_stage: "CLOSING",
    counted_qty: input.actual,
    expected_qty: input.expected,
    opening_qty_ref: input.opening,
    replenished_in_qty: input.restock,
    pos_sold_qty: input.sold,
    shrinkage_diff_qty: input.expected - input.actual,
    staff_name: input.actorName,
    count_uom: input.countUom || "ชิ้น",
  };
  const zoneWritten = zoneId
    ? await db.from("zone_stock_counts").update(zonePayload).eq("id", zoneId)
    : await db.from("zone_stock_counts").insert(zonePayload);
  return zoneWritten.error;
}

async function writeCheck(input: {
  db: { from: (table: string) => SchemaTable };
  current: Record<string, unknown> | null;
  input: { branchCode: string; workDate: string; itemId: string };
  actorName: string;
  mode: string;
  group: string;
  opening: number;
  restock: number;
  sold: number;
  waste: number;
  expected: number;
  actual: number;
  attempts: number;
  posFinalized: boolean;
  reason: string;
  note: string;
  backQty?: number;
}): Promise<{ message?: string } | null> {
  const payload = {
    branch_code: input.input.branchCode,
    check_date: input.input.workDate,
    staff_name: input.actorName,
    item_id: input.input.itemId,
    sold_qty: input.sold,
    front_qty: input.actual,
    cabinet_group: input.group,
    count_mode: input.mode,
    opening_front_qty: input.opening,
    midday_restock_qty: input.restock,
    pos_sold_qty: input.sold,
    waste_discard_qty: input.waste,
    expected_closing_qty: input.expected,
    actual_closing_front_qty: input.actual,
    back_qty: input.backQty ?? 0,
    is_pos_finalized: input.posFinalized,
    recount_attempts: input.attempts,
    variance_reason_code: input.reason || null,
    variance_note: input.note || null,
    counted_by_name: input.actorName,
    updated_at: new Date().toISOString(),
  };
  const written = input.current?.id
    ? await input.db.from("daily_shelf_checks").update(payload).eq("id", text(input.current.id))
    : await input.db.from("daily_shelf_checks").insert(payload);
  return written.error;
}

export async function syncClosingPosSoldQtyAction(branchCode: string, workDate: string): Promise<string | null> {
  try {
    await callFnbRpc("rollover_negative_bar_containers_atomic", {
      p_branch_code: branchCode,
      p_work_date: workDate,
      p_actor_name: "ระบบซิงก์ปิดกะ",
      p_item_ids: null,
    });
  } catch {
    /* rollover warning must not block POS sold sync */
  }
  const sold = await posSoldQtyByItem(branchCode, workDate);
  const db = schemaAdmin().schema("fnb");
  const checks = await db.from("daily_shelf_checks").select("id,item_id,opening_front_qty,midday_restock_qty,waste_discard_qty,actual_closing_front_qty,back_qty,variance_reason_code,counted_by_name,staff_name,count_mode").eq("branch_code", branchCode).eq("check_date", workDate).limit(500);
  if (checks.error) return checks.error.message || "อ่านตารางเช็คของหายไม่สำเร็จ";
  for (const row of asRows(checks.data)) {
    const qty = sold.get(text(row.item_id)) || 0;
    const rawNet = Math.round((num(row.opening_front_qty) + num(row.midday_restock_qty) - num(row.waste_discard_qty) - qty) * 100) / 100;
    const expected = Math.max(0, rawNet);
    const updated = await db.from("daily_shelf_checks").update({ pos_sold_qty: qty, sold_qty: qty, expected_closing_qty: expected, is_pos_finalized: true }).eq("id", text(row.id));
    if (updated.error) return updated.error.message || "อัปเดตยอดขายตามสลิปไม่สำเร็จ";
    if (row.actual_closing_front_qty != null) {
      const staff = text(row.counted_by_name) || text(row.staff_name) || "ระบบซิงก์ปิดกะ";
      if (text(row.count_mode) === "FULL_BOX_PAR_CHECK") {
        const synced = await callFnbRpc("reconcile_ice_cream_two_zones_atomic", {
          p_branch_code: branchCode,
          p_work_date: workDate,
          p_stage_code: "CLOSING",
          p_item_id: text(row.item_id),
          p_open_tub_qty: num(row.actual_closing_front_qty) >= 1 ? 1 : 0,
          p_sub_stock_boxes: num(row.back_qty),
          p_staff_name: staff,
        });
        if (synced.error) return synced.error.message || "ซิงก์สมุดคลังไอศกรีมไม่สำเร็จ";
        const syncBody = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
        if (syncBody.ok === false) return text(syncBody.error) || "ซิงก์สมุดคลังไอศกรีมไม่สำเร็จ";
      } else {
        const synced = await callFnbRpc("reconcile_showcase_front_ledger_atomic", {
          p_branch_code: branchCode,
          p_work_date: workDate,
          p_stage_code: "CLOSING",
          p_item_id: text(row.item_id),
          p_counted_qty: num(row.actual_closing_front_qty),
          p_staff_name: staff,
          p_reason_code: text(row.variance_reason_code) || null,
          p_pos_finalized: true,
        });
        if (synced.error) return synced.error.message || "ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ";
        const syncBody = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
        if (syncBody.ok === false) return text(syncBody.error) || "ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ";
      }
    }
  }
  const zones = await db.from("zone_stock_counts").select("id,item_id,opening_qty_ref,replenished_in_qty,waste_qty").eq("branch_code", branchCode).eq("count_date", workDate).eq("count_stage", "CLOSING").limit(500);
  if (zones.error) return zones.error.message || "อ่านจุดนับปิดร้านไม่สำเร็จ";
  for (const row of asRows(zones.data)) {
    const qty = sold.get(text(row.item_id)) || 0;
    const rawNet = Math.round((num(row.opening_qty_ref) + num(row.replenished_in_qty) - num(row.waste_qty) - qty) * 100) / 100;
    const expected = Math.max(0, rawNet);
    const updated = await db.from("zone_stock_counts").update({ pos_sold_qty: qty, sold_qty: qty, expected_closing_qty: expected, expected_qty: expected }).eq("id", text(row.id));
    if (updated.error) {
      const fallback = await db.from("zone_stock_counts").update({ pos_sold_qty: qty, expected_qty: expected }).eq("id", text(row.id));
      if (fallback.error) return fallback.error.message || "อัปเดตยอดขายตามสลิปของจุดนับไม่สำเร็จ";
    }
  }
  return null;
}

export async function listOvernightCarryAction(branchCode: string, workDate: string, actorSource: string, brandLock: string): Promise<FnbActionResult<{ itemId: string; nightQty: number }[]>> {
  try {
    const actor = await resolveFnbActor({ actorSource, brandLock, branchCode });
    if (!actor.ok) return result([], actor.error);
    const listed = await schemaAdmin().schema("fnb").from("daily_shelf_checks").select("item_id,actual_closing_front_qty").eq("branch_code", branchCode).eq("check_date", addFnbCalendarDays(workDate, -1)).limit(500);
    if (listed.error) return fail([], listed.error, "อ่านยอดปิดร้านเมื่อคืนไม่สำเร็จ");
    return result(asRows(listed.data).flatMap((row) => {
      if (row.actual_closing_front_qty == null) return [];
      return [{ itemId: text(row.item_id), nightQty: num(row.actual_closing_front_qty) }];
    }));
  } catch (error) {
    return caught([], error, "อ่านยอดปิดร้านเมื่อคืนไม่สำเร็จ");
  }
}
