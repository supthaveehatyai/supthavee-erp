"use server";

import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

function cartonPacks(row: Record<string, unknown>): number {
  const stored = num(row.packs_per_carton);
  if (row.has_carton_uom === true && stored >= 2) return Math.round(stored * 100) / 100;
  const per = num(row.recipe_per_count_uom);
  const purchase = num(row.recipe_per_purchase_uom);
  const ratio = per > 0 ? purchase / per : 0;
  if (row.has_carton_uom === false && ratio < 2) return 0;
  if (per > 0 && purchase > per && ratio >= 2) return Math.round(ratio * 100) / 100;
  return stored >= 2 ? Math.round(stored * 100) / 100 : 0;
}

function rowIsBaseUnit(row: { isBaseUnit?: boolean; multiplier?: number }): boolean {
  const multiplier = Number(row.multiplier) || 0;
  return row.isBaseUnit === true || (multiplier > 0 && multiplier < 1);
}

function plainQty(qty: number): string {
  const rounded = Math.round((Number(qty) || 0) * 10000) / 10000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function discreteCountSummary(rows: { qty: number; label: string; multiplier: number; isBaseUnit?: boolean }[], countUom: string, baseLabel: string, per: number): { exact: number; total: number; text: string } {
  const exact = Math.round(rows.reduce((sum, row) => sum + (Number(row.qty) || 0) * (rowIsBaseUnit(row) ? 1 : (Number(row.multiplier) || 1) * per), 0));
  const total = per > 0 ? Math.round((exact / per) * 10000) / 10000 : exact;
  const active = rows.filter((row) => (Number(row.qty) || 0) > 0);
  const packs = per > 0 ? Math.trunc(exact / per) : exact;
  const rem = exact - packs * per;
  const parts = active.map((row) => {
    const base = rowIsBaseUnit(row);
    const name = base ? baseLabel : (row.label.split("(")[0]?.trim() || row.label);
    return `${plainQty(row.qty)} ${name}`;
  });
  if (exact <= 0) return { exact, total, text: "0" };
  if (rem === 0) return { exact, total, text: parts.join(" + ") || `${packs} ${countUom}` };
  if (packs === 0) return { exact, total, text: `${rem} ${baseLabel}` };
  return { exact, total, text: `${parts.join(" + ")} = ${packs} ${countUom} ${rem} ${baseLabel} (${exact} ${baseLabel})` };
}

export async function listZoneCountDeskAction(branchCode: string, countDate: string): Promise<FnbActionResult<{
  zones: { code: string; name: string; allowOpen: boolean; preferCarton: boolean; mapped: string }[];
  items: { id: string; code: string; name: string; category: string; image: string; countUom: string; recipeUom: string; recipePer: number; baseUomLabel: string; tracksExpiry: boolean; locked: boolean; walk: number; catchWeight: boolean; packsPerCarton: number; cartonUomLabel: string; defaultDateStampMode: string; shelfLifeValue: number; shelfLifeUnit: string; allowDecimal: boolean }[];
  conversions: { id: string; itemId: string; label: string; shortName: string; multiplier: number; zones: string[]; pending: boolean }[];
  saved: { itemId: string; zone: string; summary: string; total: number; at: string; rows: { qty: number; label: string; multiplier: number; isBaseUnit: boolean }[]; openWeight: number; lots: { entry_mode: string; mfg_date: string; stamp_raw: string; shelf_life_value: string; shelf_life_unit: string; expiry_date: string; qty: string }[]; auditStatus: string; auditedBy: string; auditedAt: string }[];
  todayMoves: { id: string; transferNo: string; itemCode: string; itemName: string; fromZoneName: string; toZoneName: string; qty: number; uom: string; staffName: string; at: string }[];
  existingLots: { zone: string; itemId: string; entry_mode: string; mfg_date: string; expiry_date: string; qty: string }[];
}>> {
  const empty = { zones: [], items: [], conversions: [], saved: [], todayMoves: [], existingLots: [] };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(empty, access.error);
    const db = schemaAdmin().schema("fnb");
    const branch = await db.from("branches").select("brand_code").eq("branch_code", branchCode).maybeSingle();
    const brand = text((branch.data as { brand_code?: string } | null)?.brand_code);
    const [zones, items, conversions, saved, lotRows, moves, places] = await Promise.all([
      db.from("branch_storage_zones").select("zone_code,zone_name_th,allow_open_pack_weight,prefer_carton_input,mapped_location_code,sort_order,is_active").eq("branch_code", branchCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(20),
      db.from("items").select("id,short_code,name_th,item_category,image_url,image_urls,count_uom,recipe_uom,base_uom_label,requires_expiry_tracking,recipe_per_count_uom,recipe_per_purchase_uom,default_purchase_uom,has_carton_uom,packs_per_carton,carton_uom_label,is_uom_locked,is_active,brand_scope,display_walk_order,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,display_sub_group,default_date_stamp_mode,shelf_life_value,shelf_life_months,shelf_life_unit,allow_decimal_count_qty").eq("brand_scope", brand).eq("is_active", true).order("display_walk_order", { ascending: true }).limit(800),
      db.from("item_uom_conversions").select("id,item_id,uom_label,unit_short_name,multiplier_to_count_uom,default_zone_codes,is_active,approval_status").eq("is_active", true).limit(2000),
      db.from("zone_stock_counts").select("id,item_id,zone_code,location_code,count_stage,uom_breakdown_json,open_pack_weight_g,total_full_packs_qty,breakdown_summary_text,counted_at,counted_by_name,audit_status,audited_by_name,audited_at").eq("branch_code", branchCode).eq("count_date", countDate).limit(800),
      db.from("zone_stock_count_lots").select("zone_count_id,input_mode,mfg_date,shelf_life_value,shelf_life_unit,expiry_date,lot_pack_qty").limit(2000),
      db.from("internal_zone_transfers").select("id,transfer_no,item_id,from_location_code,to_location_code,qty_in_count_uom,staff_name,created_at,notes").eq("branch_code", branchCode).eq("work_date", countDate).order("created_at", { ascending: false }).limit(200),
      db.from("storage_locations").select("location_code,location_name_th,zone_type").eq("branch_code", branchCode).limit(20),
    ]);
    let itemResult = items;
    if (items.error) {
      itemResult = await db.from("items").select("id,short_code,name_th,item_category,image_url,image_urls,count_uom,recipe_uom,recipe_per_count_uom,recipe_per_purchase_uom,default_purchase_uom,has_carton_uom,packs_per_carton,carton_uom_label,is_uom_locked,is_active,brand_scope,display_walk_order,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,display_sub_group").eq("brand_scope", brand).eq("is_active", true).order("display_walk_order", { ascending: true }).limit(800);
      if (itemResult.error) return fail(empty, itemResult.error, "อ่านสินค้าไม่สำเร็จ");
    }
    const itemRows = asRows(itemResult.data);
    const moveQuery = moves.error
      ? await db.from("internal_zone_transfers").select("id,item_id,from_location_code,to_location_code,qty_in_count_uom,staff_name,created_at,notes").eq("branch_code", branchCode).eq("work_date", countDate).order("created_at", { ascending: false }).limit(200)
      : moves;
    const itemIds = new Set(itemRows.map((row) => text(row.id)));
    const placeRows = asRows(places.data);
    const placeCodes = new Set(placeRows.map((row) => text(row.location_code)));
    const classicType: Record<string, string> = { ZONE_1_BAR_DISPLAY: "FRONT_DISPLAY", ZONE_2_BACKROOM: "BACKROOM", ZONE_3_FLOOR2_WAREHOUSE: "WAREHOUSE" };
    const placeByType = new Map<string, string>();
    for (const place of placeRows) {
      const type = text(place.zone_type);
      if (type && !placeByType.has(type)) placeByType.set(type, text(place.location_code));
    }
    const rankedZones = asRows(zones.data).map((row, index) => {
      const code = text(row.zone_code);
      const stored = text(row.mapped_location_code);
      const classic = classicType[code];
      const mapped = stored || (placeCodes.has(code) ? code : (classic ? placeByType.get(classic) || "" : ""));
      return {
        code,
        name: text(row.zone_name_th),
        allowOpen: row.allow_open_pack_weight === true,
        preferCarton: row.prefer_carton_input === true,
        mapped,
        primary: Boolean(classic) || (Boolean(stored) && code !== mapped),
        index,
      };
    });
    const pickedZones = new Map<string, (typeof rankedZones)[number]>();
    for (const row of rankedZones) {
      const key = row.mapped || `unmapped:${row.code}`;
      const current = pickedZones.get(key);
      if (!current || (row.primary && !current.primary)) pickedZones.set(key, row);
    }
    const zoneRows = [...pickedZones.values()].sort((left, right) => left.index - right.index).map((row) => ({ code: row.code, name: row.name, allowOpen: row.allowOpen, preferCarton: row.preferCarton, mapped: row.mapped }));
    const countIds = new Set(asRows(saved.data).map((row) => text(row.id)));
    const lotsByCount = new Map<string, { entry_mode: string; mfg_date: string; stamp_raw: string; shelf_life_value: string; shelf_life_unit: string; expiry_date: string; qty: string }[]>();
    for (const lot of asRows(lotRows.data)) {
      const countId = text(lot.zone_count_id);
      if (!countIds.has(countId)) continue;
      const list = lotsByCount.get(countId) ?? [];
      list.push({
        entry_mode: text(lot.input_mode) || "EXP",
        mfg_date: text(lot.mfg_date),
        stamp_raw: "",
        shelf_life_value: text(lot.shelf_life_value),
        shelf_life_unit: text(lot.shelf_life_unit) || "MONTHS",
        expiry_date: text(lot.expiry_date),
        qty: String(num(lot.lot_pack_qty) || ""),
      });
      lotsByCount.set(countId, list);
    }
    return result({
      zones: zoneRows,
      items: itemRows.map((row) => ({
        id: text(row.id),
        code: text(row.short_code),
        name: text(row.name_th),
        category: text(row.item_category),
        image: text(row.image_url) || (Array.isArray(row.image_urls) ? text(row.image_urls[0]) : ""),
        countUom: row.is_catch_weight_produce === true ? (text(row.piece_uom_label) || "ลูก") : (text(row.count_uom) || "ชิ้น"),
        recipeUom: text(row.recipe_uom) || "g",
        recipePer: num(row.recipe_per_count_uom) || 1,
        baseUomLabel: text(row.base_uom_label) || (text(row.recipe_uom) === "pcs" ? "ชิ้น" : text(row.recipe_uom)),
        tracksExpiry: row.requires_expiry_tracking !== false && !["MERCHANDISE", "EQUIPMENT_CAPEX", "CLEANING_SUPPLY"].includes(text(row.item_category)),
        locked: row.is_uom_locked === true,
        walk: num(row.display_walk_order),
        catchWeight: row.is_catch_weight_produce === true,
        packsPerCarton: row.is_catch_weight_produce === true ? 0 : cartonPacks(row),
        cartonUomLabel: text(row.carton_uom_label) || text(row.default_purchase_uom) || "ลัง",
        defaultDateStampMode: text(row.default_date_stamp_mode) || "MFD",
        shelfLifeValue: num(row.shelf_life_value) || num(row.shelf_life_months) || 12,
        shelfLifeUnit: text(row.shelf_life_unit) || "MONTHS",
        allowDecimal: row.is_catch_weight_produce === true ? false : row.allow_decimal_count_qty === true,
      })),
      conversions: asRows(conversions.data).filter((row) => {
        if (!itemIds.has(text(row.item_id))) return false;
        const item = itemRows.find((entry) => text(entry.id) === text(row.item_id));
        if (item?.is_catch_weight_produce !== true) return true;
        const label = `${text(row.uom_label)} ${text(row.unit_short_name)}`.toLowerCase();
        return !label.includes("กก.") && !label.includes("kg");
      }).map((row) => ({
        id: text(row.id),
        itemId: text(row.item_id),
        label: text(row.uom_label) || text(row.unit_short_name),
        shortName: text(row.unit_short_name),
        multiplier: num(row.multiplier_to_count_uom) || 1,
        zones: Array.isArray(row.default_zone_codes) ? row.default_zone_codes.map((code) => text(code)) : [],
        pending: text(row.approval_status) === "PENDING_APPROVAL",
      })),
      saved: asRows(saved.data).filter((row) => text(row.count_stage) !== "OPENING").flatMap((row) => {
        const mapped = zoneRows.find((zone) => zone.mapped && zone.mapped === text(row.location_code));
        if (!mapped) return [];
        const zone = mapped.code;
        const breakdown = Array.isArray(row.uom_breakdown_json) ? row.uom_breakdown_json : [];
        return [{
          itemId: text(row.item_id),
          zone,
          summary: text(row.breakdown_summary_text),
          total: num(row.total_full_packs_qty),
          at: text(row.counted_at),
          rows: breakdown.map((line) => {
            const rec = line && typeof line === "object" ? line as Record<string, unknown> : {};
            const multiplier = num(rec.multiplier) || 1;
            return { qty: num(rec.qty), label: text(rec.label), multiplier, isBaseUnit: rec.isBaseUnit === true || (multiplier > 0 && multiplier < 1) };
          }),
          openWeight: num(row.open_pack_weight_g),
          lots: lotsByCount.get(text(row.id)) ?? [],
          auditStatus: text(row.audit_status),
          auditedBy: text(row.audited_by_name),
          auditedAt: text(row.audited_at),
        }];
      }),
      todayMoves: asRows(moveQuery.data).filter((row) => !text(row.notes).startsWith("CANCELLED|") && !text(row.notes).startsWith("[AUTO_SYNC]") && !text(row.notes).startsWith("[AUTO_BAR_ROLLOVER]")).map((row) => {
        const item = itemRows.find((entry) => text(entry.id) === text(row.item_id));
        const placeName = (code: string) => {
          const place = asRows(places.data).find((entry) => text(entry.location_code) === code);
          const zone = asRows(zones.data).find((entry) => text(entry.mapped_location_code) === code);
          return text(place?.location_name_th) || text(zone?.zone_name_th) || code;
        };
        return {
          id: text(row.id),
          transferNo: text(row.transfer_no) || text(row.id).slice(0, 8),
          itemCode: text(item?.short_code),
          itemName: text(item?.name_th),
          fromZoneName: placeName(text(row.from_location_code)),
          toZoneName: placeName(text(row.to_location_code)),
          qty: num(row.qty_in_count_uom),
          uom: item?.is_catch_weight_produce === true ? (text(item?.piece_uom_label) || "ลูก") : (text(item?.count_uom) || "ชิ้น"),
          staffName: text(row.staff_name),
          at: text(row.created_at),
        };
      }),
      existingLots: await (async () => {
        const stockLots = await db.from("inventory_expiry_lots").select("item_id,location_code,entry_mode,mfg_date,expiry_date,lot_qty_in_count_uom").eq("branch_code", branchCode).gt("lot_qty_in_count_uom", 0).limit(800);
        const zoneByLocation = new Map(zoneRows.filter((row) => row.mapped).map((row) => [row.mapped, row.code]));
        return asRows(stockLots.error ? [] : stockLots.data).flatMap((row) => {
          const zoneCode = zoneByLocation.get(text(row.location_code));
          if (!zoneCode || num(row.lot_qty_in_count_uom) <= 0) return [];
          return [{
            zone: zoneCode,
            itemId: text(row.item_id),
            entry_mode: text(row.entry_mode) || "EXP",
            mfg_date: text(row.mfg_date).slice(0, 10),
            expiry_date: text(row.expiry_date).slice(0, 10),
            qty: String(num(row.lot_qty_in_count_uom)),
          }];
        });
      })(),
    });
  } catch (error) {
    return caught(empty, error, "อ่านหน้านับสต็อกไม่สำเร็จ");
  }
}

export async function saveZoneItemCountAction(input: {
  branchCode: string;
  countDate: string;
  zoneCode: string;
  itemId: string;
  rows: { qty: number; label: string; multiplier: number; isBaseUnit?: boolean }[];
  openWeight: number;
  lotPacks: number;
  stage: string;
  lots?: { entry_mode: string; mfg_date: string; shelf_life_value: string; shelf_life_unit: string; expiry_date: string; qty: string }[];
}): Promise<FnbActionResult<{ ok: boolean; at: string; incomplete: boolean }>> {
  const blank = { ok: false, at: "", incomplete: false };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const db = schemaAdmin().schema("fnb");
    let item = await db.from("items").select("recipe_per_count_uom,count_uom,recipe_uom,base_uom_label,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,requires_expiry_tracking,item_category,short_code").eq("id", input.itemId).limit(1);
    if (item.error) item = await db.from("items").select("recipe_per_count_uom,count_uom,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,requires_expiry_tracking,item_category,short_code").eq("id", input.itemId).limit(1);
    const itemRow = asRows(item.data)[0];
    const tracksExpiry = itemRow?.requires_expiry_tracking !== false && !["MERCHANDISE", "EQUIPMENT_CAPEX", "CLEANING_SUPPLY"].includes(text(itemRow?.item_category));
    const catchWeight = itemRow?.is_catch_weight_produce === true;
    const recipeUom = text(itemRow?.recipe_uom) || "g";
    const per = catchWeight ? (num(itemRow?.avg_gross_grams_per_piece) || 110) : (num(itemRow?.recipe_per_count_uom) || 1);
    const countUom = catchWeight ? (text(itemRow?.piece_uom_label) || "ลูก") : (text(itemRow?.count_uom) || "ชิ้น");
    const baseLabel = text(itemRow?.base_uom_label) || (recipeUom === "pcs" ? "ชิ้น" : recipeUom);
    const discrete = recipeUom === "pcs" && !catchWeight;
    const counted = discrete ? discreteCountSummary(input.rows, countUom, baseLabel, per) : null;
    const total = counted ? counted.total : input.rows.reduce((sum, row) => sum + (Number(row.qty) || 0) * (Number(row.multiplier) || 1), 0);
    const exactRecipeQty = counted ? counted.exact : total * per;
    const summary = counted ? counted.text : input.rows.filter((row) => row.qty > 0).map((row) => `${plainQty(row.qty)} ${row.label.split("(")[0]?.trim() || row.label}`).join(" + ");
    const sealedWholePacks = Math.floor(total + 0.0001);
    const missing = tracksExpiry ? Math.max(0, sealedWholePacks - (Number(input.lotPacks) || 0)) : 0;
    const incomplete = tracksExpiry && sealedWholePacks > 0 && (Number(input.lotPacks) || 0) < sealedWholePacks;
    const zone = await db.from("branch_storage_zones").select("mapped_location_code,zone_code").eq("branch_code", input.branchCode).eq("zone_code", input.zoneCode).limit(1);
    let location = text(asRows(zone.data)[0]?.mapped_location_code);
    if (!location) {
      const place = await db.from("storage_locations").select("location_code").eq("branch_code", input.branchCode).eq("location_code", input.zoneCode).limit(1);
      location = text(asRows(place.data)[0]?.location_code);
      if (location) {
        await db.from("branch_storage_zones").update({ mapped_location_code: location, updated_at: new Date().toISOString() }).eq("branch_code", input.branchCode).eq("zone_code", input.zoneCode);
      }
    }
    if (!location) return result(blank, "ไม่พบรหัสคลังของโซนนี้");
    const placeType = await db.from("storage_locations").select("zone_type").eq("branch_code", input.branchCode).eq("location_code", location).limit(1);
    const zoneType = text(asRows(placeType.data)[0]?.zone_type);
    const scoopIce = text(itemRow?.item_category) === "ICE_CREAM" && text(itemRow?.short_code) !== "CONE" && text(itemRow?.short_code) !== "IC";
    const keyedGrams = input.rows.some((row) => rowIsBaseUnit(row));
    if (scoopIce && zoneType === "FRONT_DISPLAY" && !keyedGrams && total > 1.0001) {
      return result(blank, "โซนตู้หน้าเก็บเฉพาะไอศกรีมถังที่เปิดตักอยู่ไม่เกิน 1 กล่อง (6,000 g) สำหรับกล่องสำรองที่ยังไม่แกะ กรุณาสลับไปบันทึกที่โซน ใต้เคาน์เตอร์");
    }
    const found = await db.from("zone_stock_counts").select("id,location_code,zone_code,count_stage").eq("branch_code", input.branchCode).eq("count_date", input.countDate).eq("item_id", input.itemId).limit(12);
    const stage = input.stage || "CLOSING";
    const existing = asRows(found.data).filter((row) => text(row.count_stage) !== "OPENING");
    const match = existing.find((row) => text(row.location_code) === location && text(row.count_stage) === stage) || existing.find((row) => text(row.location_code) === location);
    const payload = {
      branch_code: input.branchCode,
      location_code: location,
      zone_code: input.zoneCode,
      count_uom: countUom,
      count_date: input.countDate || todayBangkok(),
      count_stage: input.stage || "CLOSING",
      item_id: input.itemId,
      counted_qty: total,
      sealed_pack_qty: total,
      total_full_packs_qty: total,
      total_recipe_qty: exactRecipeQty,
      open_pack_weight_g: Number(input.openWeight) || 0,
      open_pack_gross_weight_g: Number(input.openWeight) || 0,
      uom_breakdown_json: input.rows,
      breakdown_summary_text: summary || plainQty(total),
      lot_specified_packs_qty: Number(input.lotPacks) || 0,
      missing_lot_packs_qty: missing,
      has_incomplete_expiry_lots: incomplete,
      counted_by_name: access.displayActorName,
      counted_by_user_id: access.userId,
      counted_at: new Date().toISOString(),
      staff_name: access.displayActorName,
    };
    const id = text(match?.id);
    const saved = id
      ? await db.from("zone_stock_counts").update(payload).eq("id", id)
      : await db.from("zone_stock_counts").insert(payload);
    if (saved.error) return fail(blank, saved.error, "บันทึกรายการนับไม่สำเร็จ");
    const created = id ? null : await db.from("zone_stock_counts").select("id").eq("branch_code", input.branchCode).eq("count_date", payload.count_date).eq("item_id", input.itemId).eq("location_code", location).limit(1);
    const countId = id || text(asRows(created?.data)[0]?.id);
    const lots = (input.lots ?? []).filter((lot) => Number(lot.qty) > 0 && lot.expiry_date);
    if (countId && sealedWholePacks > 0 && lots.length > 0) {
      await db.from("zone_stock_count_lots").delete().eq("zone_count_id", countId);
      await db.from("zone_stock_count_lots").insert(lots.map((lot) => ({
        zone_count_id: countId,
        input_mode: lot.entry_mode || "EXP",
        mfg_date: lot.mfg_date || null,
        shelf_life_value: Number(lot.shelf_life_value) || null,
        shelf_life_unit: lot.shelf_life_unit || null,
        expiry_date: lot.expiry_date,
        lot_pack_qty: Number(lot.qty) || 0,
        total_lot_packs_qty: Number(lot.qty) || 0,
      })));
      for (const lot of lots) {
        const current = await db.from("inventory_expiry_lots").select("id").eq("branch_code", input.branchCode).eq("location_code", location).eq("item_id", input.itemId).eq("expiry_date", lot.expiry_date).limit(1);
        const lotId = text(asRows(current.data)[0]?.id);
        const lotPayload = {
          entry_mode: lot.entry_mode || "EXP",
          mfg_date: lot.mfg_date || null,
          shelf_life_value: Number(lot.shelf_life_value) || null,
          shelf_life_unit: lot.shelf_life_unit || null,
          expiry_date: lot.expiry_date,
          lot_qty_in_count_uom: Number(lot.qty) || 0,
          count_uom: countUom,
          last_counted_date: input.countDate || todayBangkok(),
          recorded_by_name: access.displayActorName,
          updated_at: new Date().toISOString(),
        };
        if (lotId) await db.from("inventory_expiry_lots").update(lotPayload).eq("id", lotId);
        else await db.from("inventory_expiry_lots").insert({ ...lotPayload, branch_code: input.branchCode, location_code: location, item_id: input.itemId });
      }
    } else if (countId) {
      await db.from("zone_stock_count_lots").delete().eq("zone_count_id", countId);
    }
    if (location && (sealedWholePacks === 0 || lots.length > 0)) {
      const keep = sealedWholePacks === 0 ? new Set<string>() : new Set(lots.map((lot) => lot.expiry_date.slice(0, 10)));
      const stored = await db.from("inventory_expiry_lots").select("id,expiry_date").eq("branch_code", input.branchCode).eq("location_code", location).eq("item_id", input.itemId).limit(80);
      for (const row of asRows(stored.data)) {
        const expiry = text(row.expiry_date).slice(0, 10);
        if (sealedWholePacks === 0 || !keep.has(expiry)) await db.from("inventory_expiry_lots").delete().eq("id", text(row.id));
      }
    }
    if (countId) {
      const synced = await callFnbRpc("sync_zone_count_to_stock_ledger", { p_zone_count_id: countId, p_actor_name: access.displayActorName });
      if (synced.error) return fail(blank, synced.error, "ซิงก์บัตรสต็อกไม่สำเร็จ");
      const body = synced.data && typeof synced.data === "object" ? synced.data as Record<string, unknown> : {};
      if (body.ok === false) return result(blank, text(body.error) || "ซิงก์บัตรสต็อกไม่สำเร็จ");
    }
    return result({ ok: true, at: payload.counted_at, incomplete });
  } catch (error) {
    return caught(blank, error, "บันทึกรายการนับไม่สำเร็จ");
  }
}

export async function setItemCoverFromUploadAction(itemId: string, imageUrl: string, storagePath: string): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer"]);
    const saved = await schemaAdmin().schema("fnb").from("items").update({ image_url: imageUrl, image_storage_path: storagePath }).eq("id", itemId);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกรูปสินค้าไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกรูปสินค้าไม่สำเร็จ");
  }
}

export async function saveItemUomLadderAction(input: {
  brand: string;
  branchCode: string;
  itemId: string;
  countUom: string;
  recipeUom: string;
  recipePer: number;
  rows: { name: string; qty: number }[];
  reason: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const gate = input.branchCode ? await requireFnbStoreOperationAccess(input.branchCode) : null;
    if (gate && !gate.ok) return result({ ok: false }, gate.error);
    const ctx = gate?.ok ? gate.ctx : await requireFnbModuleAccess("master_items_bom");
    const actorName = gate?.ok ? gate.displayActorName : ctx.displayActorName;
    const actorId = gate?.ok ? gate.userId : ctx.userId;
    const db = schemaAdmin().schema("fnb");
    const item = await db.from("items").select("id,is_uom_locked,short_code,name_th").eq("id", input.itemId).limit(1);
    const row = asRows(item.data)[0];
    if (!row) return result({ ok: false }, "ไม่พบสินค้า");
    if (row.is_uom_locked === true && !isFnbExecutive(ctx) && ctx.workspaceRole !== "FNB_BRANCH_MANAGER") return result({ ok: false }, "หน่วยนับนี้ถูกล็อกแล้ว");
    const before = await db.from("item_uom_conversions").select("unit_short_name,uom_label,multiplier_to_count_uom,is_active").eq("item_id", input.itemId).limit(40);
    const firstSetup = asRows(before.data).length === 0;
    const reason = input.reason.trim() || (firstSetup ? "พนักงานกำหนดหน่วยนับหลังร้านครั้งแรก" : "");
    if (reason.length < 3) return result({ ok: false }, "กรอกเหตุผลการตั้งค่าหน่วยนับ");
    const reviewStatus = isFnbExecutive(ctx) ? "REVIEWED_LOCKED" : ctx.workspaceRole === "FNB_BRANCH_MANAGER" ? "PENDING_ADMIN_REVIEW" : "PENDING_MANAGER_REVIEW";
    const next = input.rows.filter((line) => line.name.trim() && line.qty > 0).map((line, index) => ({
      item_id: input.itemId,
      uom_code: `${text(row.short_code)}-${index + 1}`.slice(0, 40),
      unit_short_name: line.name.trim(),
      uom_label: `${line.name.trim()} (${line.qty} ${input.countUom})`,
      qty_per_parent: line.qty,
      multiplier_to_count_uom: line.qty,
      recipe_qty_per_unit: line.qty * (input.recipePer || 1),
      is_base_count_unit: false,
      sort_order: index + 1,
      is_active: true,
      default_zone_codes: ["ZONE_2_BACKROOM", "ZONE_3_FLOOR2_WAREHOUSE"],
      approval_status: isFnbExecutive(ctx) ? "APPROVED" : "PENDING_APPROVAL",
      created_by_name: actorName,
      updated_by_name: actorName,
    }));
    const cleared = await db.from("item_uom_conversions").delete().eq("item_id", input.itemId);
    if (cleared.error) return fail({ ok: false }, cleared.error, "ล้างหน่วยนับเดิมไม่สำเร็จ");
    if (next.length > 0) {
      const inserted = await db.from("item_uom_conversions").insert(next);
      if (inserted.error) return fail({ ok: false }, inserted.error, "บันทึกหน่วยนับไม่สำเร็จ");
    }
    const logged = await db.from("item_uom_conversion_logs").insert({
      brand_code: input.brand,
      branch_code: input.branchCode,
      item_id: input.itemId,
      action_type: "UPSERT_LADDER",
      before_json: asRows(before.data),
      after_json: next,
      change_summary_th: next.map((line) => line.uom_label).join(", ") || "ล้างหน่วยบรรจุ",
      reason,
      actor_user_id: actorId,
      actor_name: actorName,
      review_status: reviewStatus,
    });
    if (isFnbExecutive(ctx)) {
      await db.from("items").update({ is_uom_locked: true, uom_locked_by: actorId, uom_locked_by_name: actorName, uom_locked_at: new Date().toISOString() }).eq("id", input.itemId);
    }
    if (logged.error) return fail({ ok: false }, logged.error, "บันทึกประวัติหน่วยนับไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกหน่วยนับไม่สำเร็จ");
  }
}

export async function listUomReviewQueueAction(brand: string): Promise<FnbActionResult<{ id: string; itemId: string; itemLabel: string; summary: string; reason: string; actor: string; branch: string; status: string; createdAt: string }[]>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "master_items_bom", "branch_inventory_transfer"]);
    if (!isFnbExecutive(ctx) && ctx.workspaceRole !== "FNB_BRANCH_MANAGER") return result([]);
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("item_uom_conversion_logs").select("id,item_id,change_summary_th,reason,actor_name,branch_code,review_status,brand_code,created_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(40);
    if (listed.error) return fail([], listed.error, "อ่านประวัติหน่วยนับไม่สำเร็จ");
    const logs = asRows(listed.data);
    const itemIds = [...new Set(logs.map((row) => text(row.item_id)).filter(Boolean))];
    const named = itemIds.length > 0 ? await db.from("items").select("id,short_code,name_th").in("id", itemIds).limit(80) : { data: [] };
    const itemLabel = new Map(asRows(named.data).map((row) => [text(row.id), `${text(row.short_code)} ${text(row.name_th)}`.trim() || "วัตถุดิบ"]));
    return result(logs.map((row) => ({
      id: text(row.id),
      itemId: text(row.item_id),
      itemLabel: itemLabel.get(text(row.item_id)) || "วัตถุดิบ",
      summary: text(row.change_summary_th),
      reason: text(row.reason),
      actor: text(row.actor_name),
      branch: text(row.branch_code),
      status: text(row.review_status),
      createdAt: text(row.created_at),
    })));
  } catch (error) {
    return caught([], error, "อ่านประวัติหน่วยนับไม่สำเร็จ");
  }
}

export async function lockItemUomAction(input: { itemId: string; lock: boolean }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "master_items_bom", "branch_inventory_transfer"]);
    if (!isFnbExecutive(ctx) && ctx.workspaceRole !== "FNB_BRANCH_MANAGER") return result({ ok: false }, "เฉพาะผู้จัดการสาขาหรือผู้บริหารล็อกหน่วยนับได้");
    const db = schemaAdmin().schema("fnb");
    if (!isFnbExecutive(ctx)) {
      const forwarded = await db.from("item_uom_conversion_logs").update({
        review_status: "PENDING_ADMIN_REVIEW",
        reviewed_by: ctx.userId,
        reviewed_by_name: ctx.displayActorName,
        reviewed_at: new Date().toISOString(),
      }).eq("item_id", input.itemId).eq("review_status", "PENDING_MANAGER_REVIEW");
      if (forwarded.error) return fail({ ok: false }, forwarded.error, "ส่งต่อหน่วยแพ็คไม่สำเร็จ");
      return result({ ok: true });
    }
    const saved = await db.from("items").update({
      is_uom_locked: input.lock,
      uom_locked_by: input.lock ? ctx.userId : null,
      uom_locked_by_name: input.lock ? ctx.displayActorName : null,
      uom_locked_at: input.lock ? new Date().toISOString() : null,
    }).eq("id", input.itemId);
    if (saved.error) return fail({ ok: false }, saved.error, "ล็อกหน่วยนับไม่สำเร็จ");
    await db.from("item_uom_conversion_logs").update({
      review_status: input.lock ? "REVIEWED_LOCKED" : "PENDING_ADMIN_REVIEW",
      reviewed_by: ctx.userId,
      reviewed_by_name: ctx.displayActorName,
      reviewed_at: new Date().toISOString(),
    }).eq("item_id", input.itemId).eq("review_status", input.lock ? "PENDING_ADMIN_REVIEW" : "REVIEWED_LOCKED");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ล็อกหน่วยนับไม่สำเร็จ");
  }
}
