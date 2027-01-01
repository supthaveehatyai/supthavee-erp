"use server";

import { resolveFnbActor } from "@/lib/fnb/actor";
import { readingsFromCalibration } from "@/lib/fnb/equipment-heads";
import { listEquipmentHeadsAction, sauceLotsForBoard } from "@/lib/actions/fnb-opening-precision";
import { posSoldQtyByItem } from "@/lib/fnb/pos-sold";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { isBackroomDue } from "@/lib/fnb/item-search";
import { positiveShelfDays } from "@/lib/fnb/date-format";
import { bangkokHour } from "@/lib/fnb/stage-progress";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { verifyShiftWriteAccess } from "@/lib/fnb/shift-guard";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import {
  FNB_FRONT_DISPLAY_CATEGORIES,
  FNB_SAUCE_OPEN_DAYS,
  type FnbActionResult,
  type FnbCleaningSpot,
  type FnbStorageZone,
  type FnbShowcaseMove,
  type FnbStoreDayBoard,
  type FnbZoneCountLine,
} from "@/types/fnb";

const FRONT_CATS = new Set<string>(FNB_FRONT_DISPLAY_CATEGORIES);

function zoneOf(row: Record<string, unknown>): FnbStorageZone {
  return {
    id: text(row.id),
    branchCode: text(row.branch_code),
    locationCode: text(row.location_code),
    locationNameTh: text(row.location_name_th),
    zoneType: text(row.zone_type),
    defaultCountSchedule: text(row.default_count_schedule) || "ON_DEMAND",
    countWeekdays: Array.isArray(row.count_weekdays) ? row.count_weekdays.map((day) => Number(day)) : [],
    isDefaultGrTarget: row.is_default_gr_target === true,
    sortOrder: num(row.sort_order),
    shortLabel: text(row.short_label),
    allowOpenPackWeight: false,
    preferCartonInput: false,
  };
}

function spotOf(row: Record<string, unknown>): FnbCleaningSpot {
  const stage = text(row.stage_code) === "CLOSING" ? "CLOSING" : "OPENING";
  return {
    id: text(row.id),
    branchCode: text(row.branch_code),
    stageCode: stage,
    spotNameTh: text(row.spot_name_th),
    sortOrder: num(row.sort_order),
    photoUrl: null,
    scheduleType: text(row.schedule_type) === "WEEKLY" ? "WEEKLY" : "DAILY",
    weekdays: Array.isArray(row.schedule_weekdays) ? row.schedule_weekdays.map((day) => Number(day)).filter((day) => Number.isFinite(day)) : [],
  };
}

async function actorName(branch: string, actorSource: string, brandLock: string): Promise<{ ok: true; name: string; userId: string | null } | { ok: false; error: string }> {
  const actor = await resolveFnbActor({ actorSource, brandLock, branchCode: branch });
  if (!actor.ok) return actor;
  return { ok: true, name: actor.actor.name, userId: actor.actor.userId };
}

export async function listBranchZonesAction(branchCode?: string): Promise<FnbActionResult<FnbStorageZone[]>> {
  try {
    await requireAnyFnbModule(["goods_receipt_expiry", "sop_shift_settings", "branch_inventory_transfer", "store_portal"]);
    const withShort = "id,branch_code,location_code,location_name_th,zone_type,default_count_schedule,count_weekdays,is_default_gr_target,sort_order,is_active,short_label";
    const baseColumns = "id,branch_code,location_code,location_name_th,zone_type,default_count_schedule,count_weekdays,is_default_gr_target,sort_order,is_active";
    let listed = await schemaAdmin().schema("fnb").from("storage_locations").select(withShort).eq("is_active", true).order("sort_order", { ascending: true }).limit(200);
    if (listed.error && (listed.error.message || "").includes("short_label")) {
      listed = await schemaAdmin().schema("fnb").from("storage_locations").select(baseColumns).eq("is_active", true).order("sort_order", { ascending: true }).limit(200);
    }
    if (listed.error) return fail([], listed.error, "อ่านจุดจัดเก็บไม่สำเร็จ");
    const stored = await schemaAdmin().schema("fnb").from("branch_storage_zones").select("branch_code,zone_name_th,mapped_location_code,allow_open_pack_weight,prefer_carton_input,is_active").eq("is_active", true).limit(80);
    const zoneRows = asRows(stored.data);
    const core = new Set(["FRONT_DISPLAY", "SUB_STOCK", "BACKROOM", "WAREHOUSE"]);
    const rows = asRows(listed.data).map(zoneOf).filter((row) => (!branchCode || row.branchCode === branchCode) && core.has(row.zoneType)).map((place) => {
      const zone = zoneRows.find((row) => text(row.branch_code) === place.branchCode && text(row.mapped_location_code) === place.locationCode);
      return {
        ...place,
        allowOpenPackWeight: zone?.allow_open_pack_weight === true,
        preferCartonInput: zone?.prefer_carton_input === true,
      };
    });
    return result(rows);
  } catch (error) {
    return caught([], error, "อ่านจุดจัดเก็บไม่สำเร็จ");
  }
}

export async function saveStorageZoneAction(input: {
  id?: string;
  branchCode: string;
  locationCode: string;
  locationNameTh: string;
  zoneType: string;
  defaultCountSchedule: string;
  countWeekdays: number[];
  isDefaultGrTarget: boolean;
  shortLabel?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("sop_shift_settings");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะ Super Admin แก้ไขจุดจัดเก็บได้");
    const zoneSort: Record<string, number> = { FRONT_DISPLAY: 10, SUB_STOCK: 15, BACKROOM: 20, WAREHOUSE: 30 };
    const openPack = input.zoneType === "FRONT_DISPLAY" || input.zoneType === "SUB_STOCK";
    let previousLocationCode = "";
    let previousZoneType = "";
    let resolvedSortOrder = zoneSort[input.zoneType] ?? 40;
    if (input.id) {
      const previous = await schemaAdmin().schema("fnb").from("storage_locations").select("location_code,sort_order,zone_type").eq("id", input.id).limit(1);
      const previousRow = asRows(previous.data)[0];
      previousLocationCode = text(previousRow?.location_code);
      previousZoneType = text(previousRow?.zone_type);
      const previousSort = num(previousRow?.sort_order);
      resolvedSortOrder = previousZoneType && previousZoneType !== input.zoneType ? (zoneSort[input.zoneType] ?? (previousSort || 40)) : (previousSort || zoneSort[input.zoneType] || 40);
    }
    const payload = {
      branch_code: input.branchCode,
      location_code: input.locationCode.trim().toUpperCase(),
      location_name_th: input.locationNameTh.trim(),
      zone_type: input.zoneType,
      default_count_schedule: input.defaultCountSchedule,
      count_weekdays: input.countWeekdays,
      is_default_gr_target: input.isDefaultGrTarget,
      is_active: true,
      sort_order: resolvedSortOrder,
      allow_open_pack_weight: openPack,
      short_label: (input.shortLabel || "").trim() || null,
    };
    const write = async (body: Record<string, unknown>) => input.id
      ? schemaAdmin().schema("fnb").from("storage_locations").update(body).eq("id", input.id)
      : schemaAdmin().schema("fnb").from("storage_locations").insert(body);
    let saved = await write(payload);
    if (saved.error && (saved.error.message || "").includes("short_label")) {
      const rest: Record<string, unknown> = { ...payload };
      delete rest.short_label;
      saved = await write(rest);
    }
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกจุดจัดเก็บไม่สำเร็จ");
    const zoneRows = asRows((await schemaAdmin().schema("fnb").from("branch_storage_zones").select("id,zone_code,mapped_location_code").eq("branch_code", input.branchCode).limit(40)).data);
    const classicZoneCode = input.zoneType === "FRONT_DISPLAY" ? "ZONE_1_BAR_DISPLAY" : input.zoneType === "BACKROOM" ? "ZONE_2_BACKROOM" : input.zoneType === "WAREHOUSE" ? "ZONE_3_FLOOR2_WAREHOUSE" : "";
    const matched = zoneRows.find((row) => text(row.mapped_location_code) === payload.location_code)
      || zoneRows.find((row) => previousLocationCode && text(row.mapped_location_code) === previousLocationCode)
      || zoneRows.find((row) => text(row.zone_code) === payload.location_code)
      || zoneRows.find((row) => classicZoneCode && text(row.zone_code) === classicZoneCode && !text(row.mapped_location_code));
    const zoneBody = {
      branch_code: input.branchCode,
      zone_name_th: payload.location_name_th,
      mapped_location_code: payload.location_code,
      allow_open_pack_weight: openPack,
      prefer_carton_input: input.zoneType === "BACKROOM" || input.zoneType === "WAREHOUSE",
      sort_order: resolvedSortOrder,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const zoneSaved = matched
      ? await schemaAdmin().schema("fnb").from("branch_storage_zones").update(zoneBody).eq("id", text(matched.id))
      : await schemaAdmin().schema("fnb").from("branch_storage_zones").insert({ ...zoneBody, zone_code: payload.location_code });
    if (zoneSaved.error) return fail({ ok: false }, zoneSaved.error, "บันทึกโซนนับสต็อกไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกจุดจัดเก็บไม่สำเร็จ");
  }
}

export async function listCleaningSpotsAction(branchCode: string): Promise<FnbActionResult<FnbCleaningSpot[]>> {
  try {
    const listed = await schemaAdmin().schema("fnb").from("branch_cleaning_spots").select("id,branch_code,stage_code,spot_name_th,sort_order,is_active,schedule_type,schedule_weekdays").eq("branch_code", branchCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(80);
    if (listed.error) return fail([], listed.error, "อ่านจุดความสะอาดไม่สำเร็จ");
    return result(asRows(listed.data).map(spotOf));
  } catch (error) {
    return caught([], error, "อ่านจุดความสะอาดไม่สำเร็จ");
  }
}

export async function saveCleaningSpotAction(input: {
  id?: string;
  branchCode: string;
  stageCode: "OPENING" | "CLOSING";
  spotNameTh: string;
  sortOrder: number;
  scheduleType?: "DAILY" | "WEEKLY";
  weekdays?: number[];
  isActive?: boolean;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("sop_shift_settings");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะ Super Admin แก้ไขจุดความสะอาดได้");
    const payload: Record<string, unknown> = {
      branch_code: input.branchCode,
      stage_code: input.stageCode,
      spot_name_th: input.spotNameTh.trim(),
      sort_order: Number(input.sortOrder) || 10,
      is_active: input.isActive !== false,
    };
    if (input.scheduleType) {
      payload.schedule_type = input.scheduleType === "WEEKLY" ? "WEEKLY" : "DAILY";
      payload.schedule_weekdays = input.scheduleType === "WEEKLY" ? input.weekdays ?? [] : [];
    }
    const saved = input.id
      ? await schemaAdmin().schema("fnb").from("branch_cleaning_spots").update(payload).eq("id", input.id)
      : await schemaAdmin().schema("fnb").from("branch_cleaning_spots").insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกจุดความสะอาดไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกจุดความสะอาดไม่สำเร็จ");
  }
}

export async function copyCleaningSpotsAction(input: { fromBranch: string; toBranch: string; stageCode: "OPENING" | "CLOSING" }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("sop_shift_settings");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะ Super Admin คัดลอกจุดตรวจได้");
    if (input.fromBranch === input.toBranch) return result({ ok: false }, "เลือกสาขาต้นทางคนละสาขากับสาขาปัจจุบัน");
    const db = schemaAdmin().schema("fnb");
    const [fromBranch, toBranch] = await Promise.all([
      db.from("branches").select("brand_code").eq("branch_code", input.fromBranch).maybeSingle(),
      db.from("branches").select("brand_code").eq("branch_code", input.toBranch).maybeSingle(),
    ]);
    if (fromBranch.error) return fail({ ok: false }, fromBranch.error, "อ่านสาขาไม่สำเร็จ");
    if (toBranch.error) return fail({ ok: false }, toBranch.error, "อ่านสาขาไม่สำเร็จ");
    const fromBrand = text(fromBranch.data && typeof fromBranch.data === "object" ? (fromBranch.data as Record<string, unknown>).brand_code : "");
    const toBrand = text(toBranch.data && typeof toBranch.data === "object" ? (toBranch.data as Record<string, unknown>).brand_code : "");
    if (!fromBrand || fromBrand !== toBrand) return result({ ok: false }, "คัดลอกได้เฉพาะสาขาในแบรนด์เดียวกัน");
    if (!isFnbExecutive(ctx, fromBrand)) return result({ ok: false }, "เฉพาะ Super Admin คัดลอกจุดตรวจได้");
    const listed = await db.from("branch_cleaning_spots").select("spot_name_th,sort_order,schedule_type,schedule_weekdays,branch_code,stage_code,is_active").eq("stage_code", input.stageCode).eq("is_active", true).limit(200);
    if (listed.error) return fail({ ok: false }, listed.error, "อ่านจุดตรวจไม่สำเร็จ");
    const all = asRows(listed.data);
    const existing = new Set(all.filter((row) => text(row.branch_code) === input.toBranch).map((row) => text(row.spot_name_th)));
    const fresh = all.filter((row) => text(row.branch_code) === input.fromBranch && !existing.has(text(row.spot_name_th)));
    if (fresh.length === 0) return result({ ok: true });
    const inserted = await db.from("branch_cleaning_spots").insert(fresh.map((row) => ({
      branch_code: input.toBranch,
      stage_code: input.stageCode,
      spot_name_th: text(row.spot_name_th),
      sort_order: num(row.sort_order) || 10,
      schedule_type: text(row.schedule_type) === "WEEKLY" ? "WEEKLY" : "DAILY",
      schedule_weekdays: Array.isArray(row.schedule_weekdays) ? row.schedule_weekdays : [],
      is_active: true,
    })));
    if (inserted.error) return fail({ ok: false }, inserted.error, "คัดลอกจุดตรวจไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "คัดลอกจุดตรวจไม่สำเร็จ");
  }
}

export async function saveCleaningSpotLogAction(input: {
  branchCode: string;
  workDate: string;
  stageCode: "OPENING" | "CLOSING";
  spotId: string;
  statusFlag: "PASSED" | "ISSUE_REPORTED";
  photoUrl: string;
  issueNote?: string;
  actorSource: string;
  brandLock: string;
}): Promise<FnbActionResult<{ ok: boolean; checkedByName: string; checkedAt: string }>> {
  const empty = { ok: false, checkedByName: "", checkedAt: "" };
  try {
    const actor = await actorName(input.branchCode, input.actorSource, input.brandLock);
    if (!actor.ok) return result(empty, actor.error);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result(empty, locked);
    if (!input.photoUrl) return result(empty, "ถ่ายรูปจุดนี้ก่อนบันทึก");
    const saved = await callFnbRpc("upsert_cleaning_spot_log", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_stage_code: input.stageCode,
      p_spot_id: input.spotId,
      p_status_flag: input.statusFlag,
      p_photo_url: input.photoUrl,
      p_issue_note: input.issueNote || null,
      p_staff_name: actor.name,
      p_user_id: actor.userId,
    });
    if (saved.error) return fail(empty, saved.error, "บันทึกจุดความสะอาดไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result(empty, text(body.error) || "บันทึกจุดความสะอาดไม่สำเร็จ");
    return result({ ok: true, checkedByName: actor.name, checkedAt: new Date().toISOString() });
  } catch (error) {
    return caught(empty, error, "บันทึกจุดความสะอาดไม่สำเร็จ");
  }
}

export async function getStoreDayBoardAction(branchCode: string, workDate: string, actorSource = "desktop", brandLock = ""): Promise<FnbActionResult<FnbStoreDayBoard | null>> {
  const empty = null;
  try {
    const actor = await resolveFnbActor({ actorSource, brandLock, branchCode });
    if (!actor.ok) return result(empty, actor.error);
    const db = schemaAdmin().schema("fnb");
    const [zones, spots, items, lots, writeOffs, counts, transfers, sales, batches, calibration, receipts] = await Promise.all([
      db.from("storage_locations").select("id,branch_code,location_code,location_name_th,zone_type,default_count_schedule,count_weekdays,is_default_gr_target,sort_order").eq("branch_code", branchCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(20),
      db.from("branch_cleaning_spots").select("id,branch_code,stage_code,spot_name_th,sort_order").eq("branch_code", branchCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(40),
      db.from("items").select("id,short_code,alias_codes,name_th,item_category,count_uom,allow_decimal_count_qty,track_front_display_daily,backroom_count_schedule,backroom_count_weekdays,brand_scope,display_shelf_life_days,display_sub_group,display_walk_order,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,is_provisional_hidden").eq("is_active", true).limit(800),
      db.from("display_chiller_lots").select("id,item_id,remaining_qty,display_expiry_date,effective_day_1,lot_status").eq("branch_code", branchCode).eq("lot_status", "ACTIVE").limit(500),
      db.from("item_write_offs").select("item_id,location_code,qty_in_count_uom").eq("branch_code", branchCode).eq("work_date", workDate).limit(500),
      db.from("zone_stock_counts").select("item_id,location_code,count_stage,count_date,counted_qty,nearest_expiry_date").eq("branch_code", branchCode).gte("count_date", shiftDate(workDate, -14)).lte("count_date", workDate).limit(4000),
      db.from("internal_zone_transfers").select("item_id,to_location_code,qty_in_count_uom,notes").eq("branch_code", branchCode).eq("work_date", workDate).limit(500),
      db.from("daily_menu_sales_lines").select("menu_name_th,qty_sold").eq("branch_code", branchCode).eq("work_date", workDate).limit(2000),
      db.from("bar_wip_batches").select("id,item_id,prep_base_code,expires_at,sticker_label_text,batch_status,packs_deducted,pack_uom").eq("branch_code", branchCode).eq("batch_status", "ACTIVE").limit(200),
      db.from("daily_equipment_calibrations").select("grinder_dose_g,calibration_shots,espresso_time_sec,espresso_yield_g,syrup_random_target_g,syrup_measured_actual_g,syrup_adjusted_ok,photo_urls,notes").eq("branch_code", branchCode).eq("work_date", workDate).maybeSingle(),
      db.from("goods_receipts").select("id").eq("receiving_branch_code", branchCode).limit(300),
    ]);
    if (zones.error) return fail(empty, zones.error, "อ่านจุดจัดเก็บไม่สำเร็จ");
    if (lots.error) return fail(empty, lots.error, "อ่านล็อตตู้โชว์ไม่สำเร็จ");
    if (writeOffs.error) return fail(empty, writeOffs.error, "อ่านรายการตัดของเสียไม่สำเร็จ");
    const locations = asRows(zones.data).map(zoneOf);
    const front = locations.find((row) => row.zoneType === "FRONT_DISPLAY");
    const back = locations.find((row) => row.zoneType === "BACKROOM");
    const warehouse = locations.find((row) => row.zoneType === "WAREHOUSE");
    const receiptIds = new Set(asRows(receipts.data).map((row) => text(row.id)));
    const receivedItemIds = new Set<string>();
    if (receiptIds.size > 0) {
      const lines = await db.from("goods_receipt_lines").select("gr_id,item_id").limit(4000);
      for (const row of asRows(lines.data)) {
        if (receiptIds.has(text(row.gr_id)) && text(row.item_id)) receivedItemIds.add(text(row.item_id));
      }
    }
    const catalog = asRows(items.data).map((row) => ({
      id: text(row.id),
      shortCode: text(row.short_code),
      aliases: Array.isArray(row.alias_codes) ? row.alias_codes.map((code) => text(code)) : [],
      nameTh: text(row.name_th),
      category: text(row.item_category),
      trackFront: row.track_front_display_daily === true,
      schedule: text(row.backroom_count_schedule) || "WEEKLY_2X",
      weekdays: Array.isArray(row.backroom_count_weekdays) ? row.backroom_count_weekdays.map((day) => Number(day)) : [],
      countUom: text(row.count_uom) || "ชิ้น",
      allowDecimal: row.allow_decimal_count_qty === true,
      brand: text(row.brand_scope),
      displaySubGroup: text(row.display_sub_group),
      displayWalkOrder: num(row.display_walk_order) || 100,
      shelfLifeDays: num(row.display_shelf_life_days),
      catchWeight: row.is_catch_weight_produce === true,
      pieceLabel: text(row.piece_uom_label) || "ลูก",
      avgGrossGrams: num(row.avg_gross_grams_per_piece) || 110,
      hidden: row.is_provisional_hidden === true,
    })).filter((item) => item.hidden !== true && ((brandLock !== "LUCKY_CUP" && brandLock !== "CHATORN") || item.brand === brandLock));
    const pieceOnHand = new Map<string, number>();
    const catchWeightIds = catalog.filter((item) => item.catchWeight).map((item) => item.id);
    if (catchWeightIds.length > 0) {
      const aggregated = await callFnbRpc("get_branch_stock_balances_aggregated", { p_branch_codes: [branchCode], p_item_ids: catchWeightIds });
      const body = aggregated.data && typeof aggregated.data === "object" ? aggregated.data as Record<string, unknown> : {};
      if (!aggregated.error && body.ok !== false) {
        for (const row of asRows(Array.isArray(body.rows) ? body.rows : Array.isArray(aggregated.data) ? aggregated.data : [])) {
          const id = text(row.item_id);
          pieceOnHand.set(id, (pieceOnHand.get(id) ?? 0) + num(row.piece_qty));
        }
      } else {
        const pieceLedger = await db.from("stock_ledger").select("item_id,piece_qty_delta").eq("branch_code", branchCode).limit(8000);
        for (const row of asRows(pieceLedger.data)) {
          const id = text(row.item_id);
          pieceOnHand.set(id, (pieceOnHand.get(id) ?? 0) + num(row.piece_qty_delta));
        }
      }
    }
    const written = new Map<string, number>();
    for (const row of asRows(writeOffs.data)) {
      const key = `${text(row.location_code)}|${text(row.item_id)}`;
      written.set(key, (written.get(key) ?? 0) + num(row.qty_in_count_uom));
    }
    const sold = new Map<string, number>();
    for (const row of asRows(sales.data)) {
      const name = text(row.menu_name_th).toLowerCase();
      const qty = num(row.qty_sold);
      for (const item of catalog) {
        const aliases = [item.shortCode, ...item.aliases].map((code) => code.toLowerCase());
        if (aliases.some((code) => code && name.includes(code)) || name.includes(item.nameTh.toLowerCase())) {
          sold.set(item.id, (sold.get(item.id) ?? 0) + qty);
        }
      }
    }
    for (const [itemId, qty] of await posSoldQtyByItem(branchCode, workDate)) sold.set(itemId, qty);
    const moved = new Map<string, number>();
    for (const row of asRows(transfers.data)) {
      if (text(row.notes).startsWith("CANCELLED|") || text(row.notes).startsWith("[AUTO_SYNC]") || text(row.notes).startsWith("[AUTO_BAR_ROLLOVER]")) continue;
      const key = `${text(row.to_location_code)}|${text(row.item_id)}`;
      moved.set(key, (moved.get(key) ?? 0) + num(row.qty_in_count_uom));
    }
    const countRows = asRows(counts.data);
    function lastClose(locationCode: string, itemId: string): number {
      const hits = countRows.filter((row) => text(row.location_code) === locationCode && text(row.item_id) === itemId && text(row.count_stage) === "CLOSING" && text(row.count_date) < workDate);
      hits.sort((left, right) => text(right.count_date).localeCompare(text(left.count_date)));
      return hits[0] ? num(hits[0].counted_qty) : 0;
    }
    function todayCount(locationCode: string, itemId: string, stage: string): { qty: number | null; expiry: string | null } {
      const hit = countRows.find((row) => text(row.location_code) === locationCode && text(row.item_id) === itemId && text(row.count_stage) === stage && text(row.count_date) === workDate);
      return hit ? { qty: num(hit.counted_qty), expiry: text(hit.nearest_expiry_date) || null } : { qty: null, expiry: null };
    }
    function lineFor(item: (typeof catalog)[number], locationCode: string, stage: "OPENING" | "CLOSING"): FnbZoneCountLine {
      const opening = stage === "OPENING" ? lastClose(locationCode, item.id) : (todayCount(locationCode, item.id, "OPENING").qty ?? lastClose(locationCode, item.id));
      const replenished = moved.get(`${locationCode}|${item.id}`) ?? 0;
      const posSold = sold.get(item.id) ?? 0;
      const writeOffQty = written.get(`${locationCode}|${item.id}`) ?? 0;
      const pieceMode = item.catchWeight && front?.locationCode !== locationCode;
      const expected = pieceMode ? Math.max(0, pieceOnHand.get(item.id) ?? 0) : Math.max(0, opening + replenished - posSold - writeOffQty);
      const counted = todayCount(locationCode, item.id, stage);
      const countedQty = counted.qty;
      const shrinkage = countedQty == null ? 0 : expected - countedQty;
      const openingToday = todayCount(locationCode, item.id, "OPENING").qty;
      return {
        itemId: item.id,
        shortCode: item.shortCode,
        nameTh: item.nameTh,
        aliases: item.aliases,
        locationCode,
        openingQty: opening,
        replenishedQty: replenished,
        posSoldQty: posSold,
        expectedQty: expected,
        countedQty,
        nearestExpiry: counted.expiry,
        shrinkageQty: shrinkage > 0 ? shrinkage : 0,
        suggestReplenishQty: countedQty != null && countedQty > expected ? countedQty - expected : 0,
        belowLastClose: stage === "OPENING" && openingToday != null && openingToday < lastClose(locationCode, item.id),
        dueTonight: isBackroomDue(item.schedule, item.weekdays, workDate),
        countUom: pieceMode ? item.pieceLabel : item.countUom,
        allowDecimal: pieceMode ? false : item.allowDecimal,
        isCatchWeight: pieceMode,
        pieceLabel: item.pieceLabel,
        avgGrossGrams: item.avgGrossGrams,
        category: item.category,
        displaySubGroup: item.displaySubGroup,
        displayWalkOrder: item.displayWalkOrder,
        shelfLifeDays: item.shelfLifeDays,
        writeOffQty,
      };
    }
    const frontItems = catalog.filter((item) => item.trackFront || (FRONT_CATS.has(item.category) && (item.trackFront || receivedItemIds.has(item.id))));
    const backItems = catalog.filter((item) => !front || item.trackFront === false || item.category === "CLEANING_SUPPLY" || item.category === "RAW_MATERIAL" || item.category === "PACKAGING");
    const dueBack = backItems;
    const cal = calibration.data as Record<string, unknown> | null;
    const active = asRows(batches.data);
    const sauceConfigRows = await db.from("bar_sauce_configs").select("item_id,opened_shelf_life_days,unopened_shelf_life_days,container_unit_label,availability_mode,shortage_pause_note,is_active").eq("brand_code", actor.actor.brandCode || "").eq("is_active", true).limit(40);
    const sauceConfigByItem = new Map(asRows(sauceConfigRows.data).map((row) => [text(row.item_id), row]));
    const sauceLots = await sauceLotsForBoard(branchCode, actor.actor.brandCode || "", workDate);
    const lotByItem = new Map(sauceLots.map((lot) => [lot.itemId, lot]));
    const heads = await listEquipmentHeadsAction(actor.actor.brandCode || "LUCKY_CUP", branchCode);
    const sauceItems = [...sauceConfigByItem.keys()].flatMap((itemId) => {
      const item = catalog.find((row) => row.id === itemId);
      return item?.id ? [item] : [];
    });
    const sauces = sauceItems.map((item) => {
      const code = item.shortCode;
      const config = item ? sauceConfigByItem.get(item.id) : undefined;
      const openDays = positiveShelfDays(config?.opened_shelf_life_days, FNB_SAUCE_OPEN_DAYS[code] || 7);
      const batches = (item ? active.filter((row) => text(row.item_id) === item.id) : []).map((row) => ({
        id: text(row.id),
        qty: num(row.packs_deducted) || 1,
        uom: text(row.pack_uom) || item?.countUom || "ชิ้น",
        expiresAt: text(row.expires_at) || null,
        sticker: text(row.sticker_label_text) || null,
      }));
      const lot = item ? lotByItem.get(item.id) : undefined;
      const soonest = lot?.expiresDate || batches.map((row) => row.expiresAt).filter((value): value is string => Boolean(value)).sort()[0] || null;
      return {
        code,
        itemId: item?.id ?? null,
        nameTh: code === "PF" ? `${item.nameTh || "PF"} (เรียกสำรอง PS)` : item.nameTh || code,
        countUom: item?.countUom || "ชิ้น",
        openDays,
        batchId: batches[0]?.id ?? null,
        expiresAt: soonest,
        sticker: batches[0]?.sticker ?? null,
        batches,
        unopenedDays: positiveShelfDays(config?.unopened_shelf_life_days, openDays),
        containerLabel: text(config?.container_unit_label) || item?.countUom || "ขวด",
        availabilityMode: text(config?.availability_mode) || "AVAILABLE",
        shortageNote: text(config?.shortage_pause_note),
        activeLot: item && lotByItem.get(item.id) ? {
          id: lotByItem.get(item.id)?.lotId || "",
          openedDate: lotByItem.get(item.id)?.openedDate || "",
          expiresDate: lotByItem.get(item.id)?.expiresDate || "",
          daysLeft: lotByItem.get(item.id)?.daysLeft || 0,
          expired: lotByItem.get(item.id)?.expired === true,
          openMode: lotByItem.get(item.id)?.openMode || "",
        } : null,
      };
    });
    const visibleSauces = sauces;
    const cleaning = asRows(spots.data).map(spotOf);
    const warehouseDue = warehouse ? isBackroomDue(warehouse.defaultCountSchedule === "WEEKLY_1X" ? "WEEKLY_1X" : warehouse.defaultCountSchedule === "EVERY_3_DAYS" ? "EVERY_3_DAYS" : "WEEKLY_1X", warehouse.countWeekdays, workDate) || warehouse.defaultCountSchedule.startsWith("DAILY") : false;
    return result({
      locations,
      openingSpots: cleaning.filter((spot) => spot.stageCode === "OPENING"),
      closingSpots: cleaning.filter((spot) => spot.stageCode === "CLOSING"),
      frontOpeningLines: front && frontItems.length ? frontItems.map((item) => lineFor(item, front.locationCode, "OPENING")) : [],
      frontLines: front && frontItems.length ? frontItems.map((item) => lineFor(item, front.locationCode, "CLOSING")) : [],
      backroomLines: back ? dueBack.map((item) => lineFor(item, back.locationCode, "CLOSING")) : [],
      warehouseLines: warehouse ? catalog.filter((item) => receivedItemIds.size === 0 || receivedItemIds.has(item.id) || item.category === "PACKAGING" || item.category === "CLEANING_SUPPLY").slice(0, 200).map((item) => lineFor(item, warehouse.locationCode, "CLOSING")) : [],
      warehouseDue,
      sauces: visibleSauces,
      displayLots: asRows(lots.data).filter((row) => num(row.remaining_qty) > 0).map((row) => ({
        id: text(row.id),
        itemId: text(row.item_id),
        remainingQty: num(row.remaining_qty),
        displayExpiryDate: text(row.display_expiry_date),
        effectiveDay1: text(row.effective_day_1),
      })),
      calibration: cal ? {
        grinderDoseG: cal.grinder_dose_g == null ? null : num(cal.grinder_dose_g),
        espressoTimeSec: cal.espresso_time_sec == null ? null : num(cal.espresso_time_sec),
        espressoYieldG: cal.espresso_yield_g == null ? null : num(cal.espresso_yield_g),
        syrupRandomG: cal.syrup_random_target_g == null ? null : num(cal.syrup_random_target_g),
        syrupActualG: cal.syrup_measured_actual_g == null ? null : num(cal.syrup_measured_actual_g),
        syrupAdjusted: cal.syrup_adjusted_ok === true,
        ...(() => {
          const parsed = readingsFromCalibration(cal);
          return { heads: parsed.heads, warnings: parsed.warnings };
        })(),
      } : null,
      equipmentHeads: heads.data ?? [],
    });
  } catch (error) {
    return caught(empty, error, "อ่านบอร์ดหน้าร้านไม่สำเร็จ");
  }
}

function shiftDate(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00+07:00`);
  date.setDate(date.getDate() + days);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(date);
}

export async function saveZoneCountsAction(input: {
  branchCode: string;
  workDate: string;
  stage: "OPENING" | "CLOSING" | "CYCLE_COUNT";
  actorSource: string;
  brandLock: string;
  lines: { itemId: string; locationCode: string; countedQty: number; nearestExpiry?: string | null; openingQty: number; replenishedQty: number; posSoldQty: number }[];
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const actor = await actorName(input.branchCode, input.actorSource, input.brandLock);
    if (!actor.ok) return result({ ok: false }, actor.error);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result({ ok: false }, locked);
    const db = schemaAdmin().schema("fnb");
    const itemIds = [...new Set(input.lines.map((line) => line.itemId).filter(Boolean))];
    const itemRows = itemIds.length > 0
      ? asRows((await db.from("items").select("id,count_uom,is_catch_weight_produce,piece_uom_label").in("id", itemIds).limit(800)).data)
      : [];
    const countUomOf = new Map(itemRows.map((row) => [
      text(row.id),
      row.is_catch_weight_produce === true ? (text(row.piece_uom_label) || "ลูก") : (text(row.count_uom) || "ชิ้น"),
    ]));
    for (const line of input.lines) {
      const expected = line.openingQty + line.replenishedQty - line.posSoldQty;
      const payload = {
        branch_code: input.branchCode,
        location_code: line.locationCode,
        item_id: line.itemId,
        count_date: input.workDate || todayBangkok(),
        count_stage: input.stage,
        counted_qty: line.countedQty,
        expected_qty: expected,
        opening_qty_ref: line.openingQty,
        replenished_in_qty: line.replenishedQty,
        pos_sold_qty: line.posSoldQty,
        shrinkage_diff_qty: expected - line.countedQty,
        nearest_expiry_date: line.nearestExpiry || null,
        staff_name: actor.name,
        count_uom: countUomOf.get(line.itemId) || "ชิ้น",
      };
      const existing = await db.from("zone_stock_counts").select("id").eq("location_code", line.locationCode).eq("count_date", payload.count_date).eq("count_stage", input.stage).eq("item_id", line.itemId).maybeSingle();
      const id = text((existing.data as { id?: string } | null)?.id);
      const saved = id ? await db.from("zone_stock_counts").update(payload).eq("id", id) : await db.from("zone_stock_counts").insert(payload);
      if (saved.error) return fail({ ok: false }, saved.error, "บันทึกยอดนับไม่สำเร็จ");
      if (input.stage !== "OPENING") {
        const created = id ? null : await db.from("zone_stock_counts").select("id").eq("location_code", line.locationCode).eq("count_date", payload.count_date).eq("count_stage", input.stage).eq("item_id", line.itemId).maybeSingle();
        const countId = id || text((created?.data as { id?: string } | null)?.id);
        if (countId) {
          const synced = await callFnbRpc("sync_zone_count_to_stock_ledger", { p_zone_count_id: countId, p_actor_name: actor.name });
          if (synced.error) return fail({ ok: false }, synced.error, "ซิงก์บัตรสต็อกไม่สำเร็จ");
          const body = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
          if (body.ok === false) return result({ ok: false }, text(body.error) || "ซิงก์บัตรสต็อกไม่สำเร็จ");
        }
      }
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกยอดนับไม่สำเร็จ");
  }
}

export async function saveDisplaySectionCountsAction(input: {
  branchCode: string;
  workDate: string;
  stageCode: "OPENING" | "CLOSING";
  sectionKey: string;
  sectionTitle: string;
  items: { itemId: string; countedQty: number; subStockQty?: number | null }[];
  actorSource: string;
  brandLock: string;
  isEdit?: boolean;
  editReason?: string;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
  extraPayload?: Record<string, unknown>;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const actor = await actorName(input.branchCode, input.actorSource, input.brandLock);
    if (!actor.ok) return result({ ok: false }, actor.error);
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result({ ok: false }, gate.error);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result({ ok: false }, locked);
    const reason = (input.editReason || "").trim();
    const manager = gate.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    const supervisor = (isFnbExecutive(gate.ctx) || manager) && reason.length >= 3;
    if (isFnbExecutive(gate.ctx) && reason.length < 3) return result({ ok: false }, "ระบุเหตุผลการเข้าช่วยเหลือ/แก้ไข (อย่างน้อย 3 ตัวอักษร)");
    if (input.isEdit && reason.length < 3) return result({ ok: false }, "ระบุเหตุผลการแก้ไขอย่างน้อย 3 ตัวอักษร");
    if (input.items.length === 0) return result({ ok: false }, "ไม่พบรายการสินค้าที่จะบันทึกยอดนับ");
    const blocked = await verifyShiftWriteAccess({
      branchCode: input.branchCode,
      workDate: input.workDate,
      targetShift: input.stageCode === "CLOSING" ? "SHIFT_2" : "SHIFT_1",
      userId: gate.userId,
      clientShiftSlot: input.clientShiftSlot,
      isSupervisorOverride: supervisor,
    });
    if (blocked) return result({ ok: false }, blocked);
    const saved = await callFnbRpc("save_display_section_counts_atomic", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_stage_code: input.stageCode,
      p_section_key: input.sectionKey,
      p_section_title_th: input.sectionTitle,
      p_items_json: input.items.map((item) => ({ item_id: item.itemId, counted_qty: item.countedQty, sub_stock_qty: item.subStockQty ?? null })),
      p_staff_name: actor.name,
      p_user_id: actor.userId,
      p_is_edit: Boolean(input.isEdit),
      p_edit_reason: reason || null,
      p_is_supervisor: supervisor,
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกยอดนับไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result({ ok: false }, text(body.error) || "บันทึกยอดนับไม่สำเร็จ");
    if (input.extraPayload) {
      const db = schemaAdmin().schema("fnb");
      const existing = await db.from("daily_stage_section_confirmations").select("payload_json").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("section_key", input.sectionKey).maybeSingle();
      const current = existing.data && typeof (existing.data as { payload_json?: unknown }).payload_json === "object" && (existing.data as { payload_json?: unknown }).payload_json
        ? (existing.data as { payload_json: Record<string, unknown> }).payload_json
        : {};
      await db.from("daily_stage_section_confirmations").update({ payload_json: { ...current, ...input.extraPayload } }).eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("section_key", input.sectionKey);
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกยอดนับไม่สำเร็จ");
  }
}

export async function saveEquipmentCalibrationAction(formData: FormData): Promise<FnbActionResult<{ ok: boolean; warning: string | null }>> {
  try {
    const branch = text(formData.get("branch_code"));
    const actor = await actorName(branch, text(formData.get("actor_source")), text(formData.get("brand_lock")));
    if (!actor.ok) return result({ ok: false, warning: null }, actor.error);
    const locked = await fnbMonthLockMessage(branch, text(formData.get("work_date")) || todayBangkok(), text(formData.get("brand_lock")));
    if (locked) return result({ ok: false, warning: null }, locked);
    const dose = Number(formData.get("grinder_dose_g"));
    const seconds = Number(formData.get("espresso_time_sec"));
    const yieldG = Number(formData.get("espresso_yield_g"));
    const syrupRandom = Number(formData.get("syrup_random_target_g"));
    const syrupActual = Number(formData.get("syrup_measured_actual_g"));
    const photos = text(formData.get("photo_urls")).split("|").filter(Boolean);
    if (!(dose > 0) || !(seconds > 0) || !(yieldG > 0) || !(syrupRandom > 0) || !(syrupActual > 0) || photos.length === 0) {
      return result({ ok: false, warning: null }, "กรอกตัวเลขอุปกรณ์ทุกช่องให้มากกว่า 0 และถ่ายรูปสดก่อนบันทึก");
    }
    const warnings = [
      Number.isFinite(dose) && (dose < 19.8 || dose > 20) ? "เครื่องบดอยู่นอกช่วง 19.8–20.0 g" : "",
      Number.isFinite(seconds) && (seconds < 22 || seconds > 28) ? "เวลาช็อตอยู่นอก 22–28 วินาที" : "",
      Number.isFinite(yieldG) && (yieldG < 38 || yieldG > 40) ? "น้ำหนักช็อตอยู่นอก 38–40 g" : "",
    ].filter(Boolean);
    const payload = {
      branch_code: branch,
      work_date: text(formData.get("work_date")) || todayBangkok(),
      grinder_dose_g: dose,
      espresso_time_sec: seconds,
      espresso_yield_g: yieldG,
      syrup_random_target_g: syrupRandom,
      syrup_measured_actual_g: syrupActual,
      syrup_adjusted_ok: formData.get("syrup_adjusted_ok") === "true",
      staff_name: actor.name,
      photo_urls: photos,
      notes: warnings.join(" · ") || null,
    };
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("daily_equipment_calibrations").select("id").eq("branch_code", branch).eq("work_date", payload.work_date).maybeSingle();
    const id = text((existing.data as { id?: string } | null)?.id);
    const saved = id ? await db.from("daily_equipment_calibrations").update(payload).eq("id", id) : await db.from("daily_equipment_calibrations").insert(payload);
    if (saved.error) return fail({ ok: false, warning: null }, saved.error, "บันทึกมาตรฐานอุปกรณ์ไม่สำเร็จ");
    return result({ ok: true, warning: warnings.join(" · ") || null });
  } catch (error) {
    return caught({ ok: false, warning: null }, error, "บันทึกมาตรฐานอุปกรณ์ไม่สำเร็จ");
  }
}

export async function replenishZoneAction(input: {
  branchCode: string;
  workDate: string;
  fromLocationCode: string;
  toLocationCode: string;
  itemId: string;
  qty: number;
  actorSource: string;
  brandLock: string;
  autoReconciled?: boolean;
  notes?: string;
  eveningForTomorrow?: boolean;
}): Promise<FnbActionResult<{ ok: boolean; transferNo: string | null; expiryDate: string | null }>> {
  try {
    const actor = await actorName(input.branchCode, input.actorSource, input.brandLock);
    if (!actor.ok) return result({ ok: false, transferNo: null, expiryDate: null }, actor.error);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result({ ok: false, transferNo: null, expiryDate: null }, locked);
    const saved = await callFnbRpc("record_internal_zone_replenishment", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate || todayBangkok(),
      p_from_location_code: input.fromLocationCode,
      p_to_location_code: input.toLocationCode,
      p_item_id: input.itemId,
      p_qty_in_count_uom: input.qty,
      p_staff_name: actor.name,
      p_is_auto_reconciled: Boolean(input.autoReconciled),
      p_photo_url: null,
      p_notes: input.notes || null,
      p_is_evening_for_tomorrow: input.eveningForTomorrow ?? bangkokHour() >= 17,
    });
    if (saved.error) return fail({ ok: false, transferNo: null, expiryDate: null }, saved.error, "บันทึกเบิกเติมไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false, transferNo: null, expiryDate: null }, text(body.error) || "บันทึกเบิกเติมไม่สำเร็จ");
    const db = schemaAdmin().schema("fnb");
    const item = await db.from("items").select("item_category,short_code,display_shelf_life_days").eq("id", input.itemId).limit(1);
    const meta = asRows(item.data)[0];
    const category = text(meta?.item_category);
    const code = text(meta?.short_code);
    const ice = category === "ICE_CREAM" || category === "CONE" || code === "CONE";
    if (ice || meta?.display_shelf_life_days == null) {
      if (ice) await db.from("display_chiller_lots").delete().eq("branch_code", input.branchCode).eq("item_id", input.itemId);
      if (ice) return result({ ok: true, transferNo: text(body.transfer_no) || null, expiryDate: null });
    }
    return result({ ok: true, transferNo: text(body.transfer_no) || null, expiryDate: text(body.display_expiry_date) || null });
  } catch (error) {
    return caught({ ok: false, transferNo: null, expiryDate: null }, error, "บันทึกเบิกเติมไม่สำเร็จ");
  }
}

export async function saveShowcaseRestockBatchAction(input: {
  branchCode: string;
  workDate: string;
  fromLocationCode: string;
  toLocationCode: string;
  actorSource: string;
  brandLock: string;
  eveningForTomorrow?: boolean;
  lines: { itemId: string; qty: number }[];
}): Promise<FnbActionResult<{ ok: boolean; saved: number; pieces: number }>> {
  const blank = { ok: false, saved: 0, pieces: 0 };
  try {
    const lines = input.lines.filter((line) => line.itemId && line.qty > 0);
    if (lines.length === 0) return result(blank, "เลือกอย่างน้อย 1 รายการที่จำนวนมากกว่า 0");
    const db = schemaAdmin().schema("fnb");
    const [catalog, places] = await Promise.all([
      db.from("items").select("id,item_category,short_code").eq("is_active", true).limit(800),
      db.from("storage_locations").select("location_code,zone_type").eq("branch_code", input.branchCode).eq("is_active", true).limit(20),
    ]);
    const categoryOf = new Map(asRows(catalog.data).map((row) => [text(row.id), text(row.item_category)]));
    const codeOf = new Map(asRows(catalog.data).map((row) => [text(row.id), text(row.short_code)]));
    const zoneOfLoc = new Map(asRows(places.data).map((row) => [text(row.location_code), text(row.zone_type)]));
    const subLoc = text(asRows(places.data).find((row) => text(row.zone_type) === "SUB_STOCK")?.location_code);
    let saved = 0;
    let pieces = 0;
    for (const line of lines) {
      const bakery = categoryOf.get(line.itemId) === "BAKERY_FROZEN";
      const code = codeOf.get(line.itemId) || "";
      const scoop = categoryOf.get(line.itemId) === "ICE_CREAM" && code !== "CONE" && code !== "IC";
      const fromZone = zoneOfLoc.get(input.fromLocationCode) || "";
      let toLocationCode = input.toLocationCode;
      let qty = line.qty;
      if (scoop && subLoc && (fromZone === "BACKROOM" || fromZone === "WAREHOUSE")) toLocationCode = subLoc;
      if (scoop && subLoc && (fromZone === "SUB_STOCK" || input.fromLocationCode === subLoc)) {
        toLocationCode = input.toLocationCode;
        if (qty > 1) return result({ ok: false, saved, pieces }, "แกะกล่องไอศกรีมขึ้นตู้หน้าได้ครั้งละไม่เกิน 1 กล่อง");
      }
      const written = await replenishZoneAction({
        branchCode: input.branchCode,
        workDate: input.workDate,
        fromLocationCode: input.fromLocationCode,
        toLocationCode,
        itemId: line.itemId,
        qty,
        actorSource: input.actorSource,
        brandLock: input.brandLock,
        eveningForTomorrow: bakery ? input.eveningForTomorrow === true : false,
        notes: scoop && toLocationCode === subLoc ? "ย้ายกล่องสำรองไอศกรีมเข้าใต้เคาน์เตอร์" : bakery && input.eveningForTomorrow ? "เติมเย็นเตรียมขายพรุ่งนี้" : "เบิกเติมตู้โชว์ระหว่างวัน",
      });
      if (written.error || !written.data.ok) return result({ ok: false, saved, pieces }, written.error || "บันทึกเบิกเติมไม่สำเร็จ");
      saved += 1;
      pieces += qty;
    }
    return result({ ok: true, saved, pieces });
  } catch (error) {
    return caught(blank, error, "บันทึกเบิกเติมไม่สำเร็จ");
  }
}

export async function listShowcaseMovesAction(branchCode: string, workDate: string, actorSource: string, brandLock: string): Promise<FnbActionResult<FnbShowcaseMove[]>> {
  try {
    const actor = await actorName(branchCode, actorSource, brandLock);
    if (!actor.ok) return result([], actor.error);
    const db = schemaAdmin().schema("fnb");
    const [moves, items] = await Promise.all([
      db.from("internal_zone_transfers").select("id,item_id,qty_in_count_uom,created_at,staff_name,notes").eq("branch_code", branchCode).eq("work_date", workDate).limit(500),
      db.from("items").select("id,short_code,name_th").eq("is_active", true).limit(800),
    ]);
    if (moves.error) return fail([], moves.error, "อ่านรายการเบิกเติมไม่สำเร็จ");
    const names = new Map(asRows(items.data).map((row) => [text(row.id), `${text(row.short_code)} · ${text(row.name_th)}`]));
    return result(asRows(moves.data).filter((row) => !text(row.notes).startsWith("CANCELLED|") && !text(row.notes).startsWith("[AUTO_SYNC]") && !text(row.notes).startsWith("[AUTO_BAR_ROLLOVER]")).map((row) => ({
      id: text(row.id),
      itemId: text(row.item_id),
      item: names.get(text(row.item_id)) || "สินค้า",
      qty: num(row.qty_in_count_uom),
      at: text(row.created_at),
      staff: text(row.staff_name),
      cancelled: false,
    })));
  } catch (error) {
    return caught([], error, "อ่านรายการเบิกเติมไม่สำเร็จ");
  }
}

export async function cancelShowcaseRestockAction(input: { transferId: string; reason: string; actorSource: string; brandLock: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const reason = input.reason.trim();
    if (reason.length < 3) return result({ ok: false }, "ระบุสาเหตุสั้นๆ");
    const db = schemaAdmin().schema("fnb");
    const found = await db.from("internal_zone_transfers").select("id,branch_code,work_date,item_id,notes").eq("id", input.transferId).maybeSingle();
    const row = found.data as Record<string, unknown> | null;
    if (!row) return result({ ok: false }, "ไม่พบรายการเบิกเติม");
    const actor = await actorName(text(row.branch_code), input.actorSource, input.brandLock);
    if (!actor.ok) return result({ ok: false }, actor.error);
    if (text(row.notes).startsWith("CANCELLED|")) return result({ ok: true });
    const ledger = await db.from("stock_ledger").select("id,qty_delta,location_code,piece_qty_delta,notes,tx_type").eq("ref_table", "internal_zone_transfers").eq("ref_id", input.transferId).limit(20);
    const moves = asRows(ledger.data);
    const originals = moves.filter((item) => !text(item.notes).startsWith("ยกเลิกเบิกเติม"));
    const reversed = moves.filter((item) => text(item.notes).startsWith("ยกเลิกเบิกเติม"));
    if (reversed.length < originals.length) {
      for (const move of originals) {
        const delta = num(move.qty_delta);
        const inserted = await db.from("stock_ledger").insert({
          branch_code: text(row.branch_code),
          item_id: text(row.item_id),
          tx_date: text(row.work_date),
          tx_type: delta < 0 ? "TRANSFER_IN" : "TRANSFER_OUT",
          qty_delta: -delta,
          location_code: text(move.location_code),
          piece_qty_delta: move.piece_qty_delta == null ? null : -num(move.piece_qty_delta),
          ref_table: "internal_zone_transfers",
          ref_id: input.transferId,
          notes: `ยกเลิกเบิกเติม: ${reason}`,
          actor_name: actor.name,
        });
        if (inserted.error) return fail({ ok: false }, inserted.error, "คืนสต็อกไม่สำเร็จ");
      }
    }
    const note = `CANCELLED|${reason}`;
    const stamped = await db.from("internal_zone_transfers").update({
      notes: note,
      is_cancelled: true,
      cancel_reason: reason,
      cancelled_at: new Date().toISOString(),
      cancelled_by_name: actor.name,
    }).eq("id", input.transferId);
    if (stamped.error) {
      const fallback = await db.from("internal_zone_transfers").update({ notes: note }).eq("id", input.transferId);
      if (fallback.error) return fail({ ok: false }, fallback.error, "ยกเลิกรายการไม่สำเร็จ");
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ยกเลิกรายการไม่สำเร็จ");
  }
}

export async function saveCleaningPhotoAction(input: {
  branchCode: string;
  workDate: string;
  stage: "OPENING" | "CLOSING";
  spotId: string;
  photoUrl: string;
  actorSource: string;
  brandLock: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const actor = await actorName(input.branchCode, input.actorSource, input.brandLock);
    if (!actor.ok) return result({ ok: false }, actor.error);
    const db = schemaAdmin().schema("fnb");
    const spot = await db.from("branch_cleaning_spots").select("spot_name_th").eq("id", input.spotId).maybeSingle();
    const title = text((spot.data as { spot_name_th?: string } | null)?.spot_name_th) || "จุดความสะอาด";
    const taskCode = `SPOT${input.spotId.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    const existing = await db.from("sop_templates").select("id").eq("task_code", taskCode).maybeSingle();
    let templateId = text((existing.data as { id?: string } | null)?.id);
    if (!templateId) {
      const created = await db.from("sop_templates").insert({
        task_code: taskCode,
        stage_code: input.stage,
        brand_scope: "ALL",
        category_label: "ความสะอาด",
        title_th: title,
        input_type: "PHOTO_ONLY",
        live_camera_only: true,
        is_mandatory: true,
        require_photo: true,
        schedule_type: "DAILY",
        schedule_days: [],
        sort_order: 900,
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      if (created.error) return fail({ ok: false }, created.error, "เตรียมหัวข้อความสะอาดไม่สำเร็จ");
      const again = await db.from("sop_templates").select("id").eq("task_code", taskCode).maybeSingle();
      templateId = text((again.data as { id?: string } | null)?.id);
    }
    if (!templateId) return result({ ok: false }, "ไม่พบหัวข้อความสะอาดของจุดนี้");
    const assigned = await db.from("sop_branch_assignments").select("template_id").eq("template_id", templateId).eq("branch_code", input.branchCode).maybeSingle();
    if (!text((assigned.data as { template_id?: string } | null)?.template_id)) {
      await db.from("sop_branch_assignments").insert({ template_id: templateId, branch_code: input.branchCode, is_enabled: true, updated_at: new Date().toISOString() });
    }
    const saved = await callFnbRpc("submit_sop_task_atomic", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_stage_instance: input.stage,
      p_template_id: templateId,
      p_staff_name: actor.name,
      p_line_user_id: null,
      p_user_id: actor.userId,
      p_status_value: "DONE",
      p_numeric_value: null,
      p_secondary_value_1: null,
      p_secondary_value_2: null,
      p_note_text: `SPOT:${input.spotId}`,
      p_photo_urls: [input.photoUrl],
      p_photo_hashes: [],
      p_watermark_meta: { live: true, staff: actor.name },
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกรูปจุดความสะอาดไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false }, text(body.error) || "บันทึกรูปจุดความสะอาดไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกรูปจุดความสะอาดไม่สำเร็จ");
  }
}

export async function getItemZoneBalancesForMoveAction(branchCode: string, itemId: string): Promise<FnbActionResult<{ uom: string; balances: Record<string, number> }>> {
  const blank = { uom: "ชิ้น", balances: {} as Record<string, number> };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(blank, access.error);
    const item = await schemaAdmin().schema("fnb").from("items").select("count_uom,is_catch_weight_produce,piece_uom_label,recipe_per_count_uom").eq("id", itemId).maybeSingle();
    if (item.error) return fail(blank, item.error, "อ่านสินค้าไม่สำเร็จ");
    const row = item.data && typeof item.data === "object" ? item.data as Record<string, unknown> : {};
    const catchWeight = row.is_catch_weight_produce === true;
    const uom = catchWeight ? (text(row.piece_uom_label) || "ลูก") : (text(row.count_uom) || "ชิ้น");
    const per = num(row.recipe_per_count_uom) || 1;
    const aggregated = await callFnbRpc("get_branch_stock_balances_aggregated", { p_branch_codes: [branchCode], p_item_ids: [itemId] });
    if (aggregated.error) return fail({ uom, balances: {} }, aggregated.error, "อ่านยอดสต็อกรายคลังไม่สำเร็จ");
    const body = aggregated.data && typeof aggregated.data === "object" ? aggregated.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ uom, balances: {} }, text(body.error) || "อ่านยอดสต็อกรายคลังไม่สำเร็จ");
    const balances: Record<string, number> = {};
    for (const entry of asRows(Array.isArray(body.rows) ? body.rows : Array.isArray(aggregated.data) ? aggregated.data : [])) {
      const code = text(entry.location_code);
      if (!code) continue;
      const qty = catchWeight ? num(entry.piece_qty) : Math.round((num(entry.recipe_qty) / per) * 100) / 100;
      balances[code] = Math.round(((balances[code] ?? 0) + qty) * 100) / 100;
    }
    return result({ uom, balances });
  } catch (error) {
    return caught(blank, error, "อ่านยอดสต็อกรายคลังไม่สำเร็จ");
  }
}
