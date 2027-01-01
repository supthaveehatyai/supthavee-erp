"use server";

import { resolveFnbActor } from "@/lib/fnb/actor";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { UserAccessContext } from "@/types/holding";
import type { FnbActionResult, FnbExecutiveInventory, FnbExecutiveInventoryItem, FnbStockBalanceRow, FnbStockCard, FnbStockCardLot, FnbStockCardMovement } from "@/types/fnb";

function branchAllowed(ctx: UserAccessContext, branchCode: string): boolean {
  if (isFnbExecutive(ctx)) return true;
  return ctx.allowedBranchCodes.includes(branchCode);
}

async function effectiveCatchWeightFactor(branchCode: string, itemId: string, fallback: number): Promise<number> {
  const saved = await callFnbRpc("get_effective_grams_per_piece", { p_branch_code: branchCode, p_item_id: itemId });
  const grams = num(saved.data);
  if (!saved.error && grams > 0) return grams;
  return fallback || 110;
}

async function loadAggregatedStockBalances(branchCodes: string[] | null, itemIds: string[] | null): Promise<{ ok: boolean; error: { message?: string; code?: string } | null; rows: Record<string, unknown>[] }> {
  const saved = await callFnbRpc("get_branch_stock_balances_aggregated", {
    p_branch_codes: branchCodes,
    p_item_ids: itemIds,
  });
  if (saved.error) return { ok: false, error: saved.error, rows: [] };
  const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
  if (body.ok === false) return { ok: false, error: { message: text(body.error) || "อ่านยอดสต็อกรวมไม่สำเร็จ" }, rows: [] };
  const rows = Array.isArray(body.rows) ? body.rows : Array.isArray(saved.data) ? saved.data : [];
  return { ok: true, error: null, rows: asRows(rows) };
}

export async function listFnbStockAction(): Promise<FnbActionResult<FnbStockBalanceRow[]>> {
  try {
    const ctx = await requireAnyFnbModule(["branch_inventory_transfer", "store_portal"]);
    const db = schemaAdmin().schema("fnb");
    const items = await db.from("items").select("id,short_code,alias_codes,external_code,name_th,count_uom,recipe_uom,recipe_per_count_uom,is_catch_weight_produce,piece_uom_label").eq("is_active", true).limit(500);
    if (items.error) return fail([], items.error, "อ่านสินค้าไม่สำเร็จ");
    const catalog = new Map(asRows(items.data).map((row) => [text(row.id), row]));
    const totals = new Map<string, number>();
    const pieces = new Map<string, number>();
    const aggregated = await loadAggregatedStockBalances(null, null);
    if (aggregated.ok) {
      for (const row of aggregated.rows) {
        const key = `${text(row.branch_code)}|${text(row.item_id)}`;
        totals.set(key, (totals.get(key) ?? 0) + num(row.recipe_qty));
        pieces.set(key, (pieces.get(key) ?? 0) + num(row.piece_qty));
      }
    } else {
      const ledger = await db.from("stock_ledger").select("branch_code,item_id,qty_delta,piece_qty_delta").limit(8000);
      if (ledger.error) return fail([], ledger.error, "อ่านสต็อกไม่สำเร็จ");
      for (const row of asRows(ledger.data)) {
        const key = `${text(row.branch_code)}|${text(row.item_id)}`;
        totals.set(key, (totals.get(key) ?? 0) + num(row.qty_delta));
        pieces.set(key, (pieces.get(key) ?? 0) + num(row.piece_qty_delta));
      }
    }
    const balances: FnbStockBalanceRow[] = [];
    for (const key of new Set([...totals.keys(), ...pieces.keys()])) {
      const qty = totals.get(key) ?? 0;
      const pieceQty = pieces.get(key) ?? 0;
      const [branch, itemId] = key.split("|");
      const item = catalog.get(itemId);
      if (!item || (Math.abs(qty) < 0.0001 && Math.abs(pieceQty) < 0.0001)) continue;
      if (!branchAllowed(ctx, branch)) continue;
      const hideQty = !isFnbExecutive(ctx) && ctx.fnbGuardrailPermissions.enforce_blind_count;
      balances.push({
        branch_code: branch,
        item_id: itemId,
        short_code: text(item.short_code),
        name_th: text(item.name_th),
        count_uom: text(item.count_uom),
        recipe_uom: text(item.recipe_uom),
        recipe_per_count_uom: num(item.recipe_per_count_uom) || 1,
        on_hand_recipe: hideQty ? 0 : qty,
        piece_on_hand: hideQty ? 0 : pieceQty,
        alias_codes: Array.isArray(item.alias_codes) ? item.alias_codes.map((code) => text(code)) : [],
        external_code: item.external_code == null ? null : text(item.external_code),
      });
    }
    return result(balances.sort((a, b) => a.branch_code.localeCompare(b.branch_code) || a.short_code.localeCompare(b.short_code)));
  } catch (error) {
    return caught([], error, "อ่านสต็อกไม่สำเร็จ");
  }
}

export async function transferFnbStockAction(input: {
  from_branch_code: string;
  to_branch_code: string;
  staff_name: string;
  actor_source?: string;
  item_id: string;
  qty_in_count_uom: number;
}): Promise<FnbActionResult<{ transfer_no: string }>> {
  try {
    const ctx = await requireFnbModuleAccess("branch_inventory_transfer");
    if (!branchAllowed(ctx, input.from_branch_code) || !branchAllowed(ctx, input.to_branch_code)) {
      return result({ transfer_no: "" }, "ไม่มีสิทธิ์โอนสินค้าของสาขานี้");
    }
    const actor = await resolveFnbActor({ actorSource: input.actor_source ?? "desktop", brandLock: null, branchCode: input.from_branch_code });
    if (!actor.ok) return result({ transfer_no: "" }, actor.error);
    const staffName = actor.actor.name;
    const db = schemaAdmin().schema("fnb");
    const [from, to, item] = await Promise.all([
      db.from("branches").select("legal_entity_id,brand_code").eq("branch_code", input.from_branch_code).maybeSingle(),
      db.from("branches").select("legal_entity_id,brand_code").eq("branch_code", input.to_branch_code).maybeSingle(),
      db.from("items").select("recipe_per_count_uom,moving_avg_cost_per_recipe_unit,brand_scope,is_catch_weight_produce,avg_gross_grams_per_piece").eq("id", input.item_id).maybeSingle(),
    ]);
    if (from.error || to.error || item.error) return fail({ transfer_no: "" }, from.error ?? to.error ?? item.error, "อ่านข้อมูลโอนไม่สำเร็จ");
    const fromEntity = text((from.data as Record<string, unknown> | null)?.legal_entity_id);
    const toEntity = text((to.data as Record<string, unknown> | null)?.legal_entity_id);
    if (!fromEntity || fromEntity !== toEntity) return result({ transfer_no: "" }, "โอนได้เฉพาะสาขาในนิติบุคคลเดียวกัน");
    const fromBrand = text((from.data as Record<string, unknown> | null)?.brand_code);
    const toBrand = text((to.data as Record<string, unknown> | null)?.brand_code);
    const itemRow = item.data as Record<string, unknown> | null;
    const itemBrand = text(itemRow?.brand_scope);
    if (!fromBrand || fromBrand !== toBrand || itemBrand !== fromBrand) return result({ transfer_no: "" }, "โอนได้เฉพาะภายในแบรนด์เดียวกัน");
    const qty = Number(input.qty_in_count_uom) || 0;
    const catchWeight = itemRow?.is_catch_weight_produce === true;
    const fallbackGrams = num(itemRow?.avg_gross_grams_per_piece) || 110;
    const fromFactor = catchWeight ? await effectiveCatchWeightFactor(input.from_branch_code, input.item_id, fallbackGrams) : (num(itemRow?.recipe_per_count_uom) || 1);
    const toFactor = catchWeight ? await effectiveCatchWeightFactor(input.to_branch_code, input.item_id, fallbackGrams) : fromFactor;
    const outRecipeQty = qty * fromFactor;
    const inRecipeQty = qty * toFactor;
    const unit = num(itemRow?.moving_avg_cost_per_recipe_unit);
    const id = crypto.randomUUID();
    const transferNo = `FNB-TF-${todayBangkok().replace(/-/g, "")}-${id.slice(0, 4).toUpperCase()}`;
    const header = await db.from("inter_branch_transfers").insert({
      id,
      transfer_no: transferNo,
      from_branch_code: input.from_branch_code,
      to_branch_code: input.to_branch_code,
      transfer_date: todayBangkok(),
      staff_name: staffName,
    });
    if (header.error) return fail({ transfer_no: "" }, header.error, "บันทึกโอนไม่สำเร็จ");
    const line = await db.from("inter_branch_transfer_lines").insert({
      transfer_id: id,
      item_id: input.item_id,
      qty_in_count_uom: qty,
      total_recipe_qty: outRecipeQty,
      unit_cost_ex_vat: unit,
    });
    if (line.error) return fail({ transfer_no: transferNo }, line.error, "บันทึกรายการโอนไม่สำเร็จ");
    for (const [branch, delta, tx] of [
      [input.from_branch_code, -outRecipeQty, "TRANSFER_OUT"],
      [input.to_branch_code, inRecipeQty, "TRANSFER_IN"],
    ] as const) {
      const ledger = await db.from("stock_ledger").insert({
        branch_code: branch,
        item_id: input.item_id,
        tx_date: todayBangkok(),
        tx_type: tx,
        qty_delta: delta,
        ...(catchWeight ? { piece_qty_delta: delta < 0 ? -qty : qty } : {}),
        unit_cost_ex_vat: unit,
        total_cost_ex_vat: Math.abs(delta) * unit,
        ref_table: "inter_branch_transfers",
        ref_id: id,
      });
      if (ledger.error) return fail({ transfer_no: transferNo }, ledger.error, "ลงสต็อกโอนไม่สำเร็จ");
    }
    return result({ transfer_no: transferNo });
  } catch (error) {
    return caught({ transfer_no: "" }, error, "บันทึกโอนไม่สำเร็จ");
  }
}

export async function submitBlindCountAction(input: {
  branch_code: string;
  staff_name: string;
  actor_source?: string;
  lines: { item_id: string; closed_pack_count: number; open_pack_weight_g: number }[];
}): Promise<FnbActionResult<{ count_no: string; lines: { short_code: string; counted: number; system: number; variance: number; cost: number }[] }>> {
  try {
    const ctx = await requireFnbModuleAccess("branch_inventory_transfer");
    if (!branchAllowed(ctx, input.branch_code)) return result({ count_no: "", lines: [] }, "ไม่มีสิทธิ์นับสต็อกของสาขานี้");
    const actor = await resolveFnbActor({ actorSource: input.actor_source ?? "desktop", brandLock: null, branchCode: input.branch_code });
    if (!actor.ok) return result({ count_no: "", lines: [] }, actor.error);
    const staffName = actor.actor.name;
    const db = schemaAdmin().schema("fnb");
    const items = await db.from("items").select("id,short_code,recipe_uom,recipe_per_count_uom,specific_gravity,tare_weight_g,moving_avg_cost_per_recipe_unit").limit(500);
    if (items.error) return fail({ count_no: "", lines: [] }, items.error, "อ่านสต็อกสำหรับนับไม่สำเร็จ");
    const catalog = new Map(asRows(items.data).map((row) => [text(row.id), row]));
    const system = new Map<string, number>();
    const aggregated = await loadAggregatedStockBalances([input.branch_code], null);
    if (aggregated.ok) {
      for (const row of aggregated.rows) {
        system.set(text(row.item_id), (system.get(text(row.item_id)) ?? 0) + num(row.recipe_qty));
      }
    } else {
      const ledger = await db.from("stock_ledger").select("item_id,qty_delta").eq("branch_code", input.branch_code).limit(5000);
      if (ledger.error) return fail({ count_no: "", lines: [] }, ledger.error, "อ่านสต็อกสำหรับนับไม่สำเร็จ");
      for (const row of asRows(ledger.data)) {
        system.set(text(row.item_id), (system.get(text(row.item_id)) ?? 0) + num(row.qty_delta));
      }
    }
    const id = crypto.randomUUID();
    const countNo = `FNB-BC-${todayBangkok().replace(/-/g, "")}-${id.slice(0, 4).toUpperCase()}`;
    const header = await db.from("blind_stock_counts").insert({
      id,
      count_no: countNo,
      branch_code: input.branch_code,
      count_date: todayBangkok(),
      staff_name: staffName,
      status: "SUBMITTED",
    });
    if (header.error) return fail({ count_no: "", lines: [] }, header.error, "บันทึกใบนับไม่สำเร็จ");
    const report: { short_code: string; counted: number; system: number; variance: number; cost: number }[] = [];
    for (const line of input.lines) {
      const item = catalog.get(line.item_id);
      if (!item) continue;
      const per = num(item.recipe_per_count_uom) || 1;
      const gravity = num(item.specific_gravity) || 1;
      const openGrams = Math.max(0, Number(line.open_pack_weight_g) - num(item.tare_weight_g));
      const openRecipe = text(item.recipe_uom) === "ml" ? openGrams / gravity : openGrams;
      const counted = (Number(line.closed_pack_count) || 0) * per + (text(item.recipe_uom) === "pcs" ? 0 : openRecipe);
      const systemQty = system.get(line.item_id) ?? 0;
      const variance = counted - systemQty;
      const cost = variance * num(item.moving_avg_cost_per_recipe_unit);
      const inserted = await db.from("blind_stock_count_lines").insert({
        count_id: id,
        item_id: line.item_id,
        closed_pack_count: Number(line.closed_pack_count) || 0,
        open_pack_weight_g: Number(line.open_pack_weight_g) || 0,
        counted_recipe_qty: counted,
        system_recipe_qty: systemQty,
        variance_recipe_qty: variance,
        variance_cost_thb: cost,
      });
      if (inserted.error) return fail({ count_no: countNo, lines: report }, inserted.error, "บันทึกบรรทัดนับไม่สำเร็จ");
      const showSystem = isFnbExecutive(ctx) || !ctx.fnbGuardrailPermissions.enforce_blind_count;
      const showCost = isFnbExecutive(ctx) || ctx.fnbGuardrailPermissions.can_view_cost_price;
      report.push({
        short_code: text(item.short_code),
        counted,
        system: showSystem ? systemQty : 0,
        variance: showSystem ? variance : 0,
        cost: showCost ? cost : 0,
      });
    }
    return result({ count_no: countNo, lines: report });
  } catch (error) {
    return caught({ count_no: "", lines: [] }, error, "บันทึกใบนับไม่สำเร็จ");
  }
}

export async function listBrandCountItemsAction(brand: string): Promise<FnbActionResult<ReturnType<typeof mapCountItem>[]>> {
  try {
    await requireAnyFnbModule(["branch_inventory_transfer", "store_portal"]);
    const columns = "id,short_code,name_th,item_category,display_sub_group,count_uom,recipe_uom,allow_decimal_count_qty,recipe_per_count_uom,recipe_per_purchase_uom,default_purchase_uom,brand_scope,is_active,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,prep_yield_pct,default_date_stamp_mode,shelf_life_value,shelf_life_unit,shelf_life_months,tare_weight_g,specific_gravity,image_urls,image_captions,external_code,spec_text,shelf_life_text,has_carton_uom,packs_per_carton,carton_uom_label";
    const fallbackColumns = "id,short_code,name_th,item_category,display_sub_group,count_uom,recipe_uom,allow_decimal_count_qty,recipe_per_count_uom,brand_scope,is_active,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,prep_yield_pct,default_date_stamp_mode,shelf_life_value,shelf_life_unit,shelf_life_months,tare_weight_g,specific_gravity,image_urls,image_captions";
    let listed = await schemaAdmin().schema("fnb").from("items").select(columns).eq("is_active", true).eq("brand_scope", brand).order("short_code", { ascending: true }).limit(800);
    if (listed.error) listed = await schemaAdmin().schema("fnb").from("items").select(fallbackColumns).eq("is_active", true).eq("brand_scope", brand).order("short_code", { ascending: true }).limit(800);
    if (listed.error) return fail([], listed.error, "อ่านสินค้าแบรนด์ไม่สำเร็จ");
    return result(asRows(listed.data).map(mapCountItem));
  } catch (error) {
    return caught([], error, "อ่านสินค้าแบรนด์ไม่สำเร็จ");
  }
}

function mapCountItem(row: Record<string, unknown>) {
  return {
    id: text(row.id),
    short_code: text(row.short_code),
    name_th: text(row.name_th),
    item_category: text(row.item_category),
    count_uom: text(row.count_uom) || "ชิ้น",
    allow_decimal_count_qty: row.is_catch_weight_produce === true ? false : row.allow_decimal_count_qty === true,
    recipe_per_count_uom: num(row.recipe_per_count_uom) || 1,
    recipe_uom: text(row.recipe_uom) || "g",
    is_catch_weight_produce: row.is_catch_weight_produce === true,
    piece_uom_label: text(row.piece_uom_label) || "ลูก",
    avg_gross_grams_per_piece: num(row.avg_gross_grams_per_piece) || 110,
    prep_yield_pct: num(row.prep_yield_pct) || 80,
    default_date_stamp_mode: text(row.default_date_stamp_mode) || "MFD",
    shelf_life_value: num(row.shelf_life_value) || num(row.shelf_life_months) || 12,
    shelf_life_unit: text(row.shelf_life_unit) || "MONTHS",
    tare_weight_g: num(row.tare_weight_g),
    specific_gravity: num(row.specific_gravity) || 1,
    image_urls: Array.isArray(row.image_urls) ? row.image_urls.map((url) => text(url)).filter(Boolean) : [],
    image_captions: Array.isArray(row.image_captions) ? row.image_captions.map((caption) => text(caption)) : [],
    display_sub_group: text(row.display_sub_group),
    external_code: text(row.external_code),
    spec_text: text(row.spec_text),
    shelf_life_text: text(row.shelf_life_text),
    has_carton_uom: row.is_catch_weight_produce === true ? false : row.has_carton_uom === true,
    packs_per_carton: row.is_catch_weight_produce === true ? 0 : num(row.packs_per_carton),
    carton_uom_label: text(row.carton_uom_label) || "ลัง",
    default_purchase_uom: text(row.default_purchase_uom),
    recipe_per_purchase_uom: num(row.recipe_per_purchase_uom),
  };
}

export async function listStoreCountItemsAction(branchCode: string) {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([] as ReturnType<typeof mapCountItem>[], access.error);
    const branch = await schemaAdmin().schema("fnb").from("branches").select("brand_code").eq("branch_code", branchCode).maybeSingle();
    const brand = text((branch.data as { brand_code?: string } | null)?.brand_code);
    const columns = "id,short_code,name_th,item_category,display_sub_group,count_uom,recipe_uom,allow_decimal_count_qty,recipe_per_count_uom,recipe_per_purchase_uom,default_purchase_uom,brand_scope,is_active,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,prep_yield_pct,default_date_stamp_mode,shelf_life_value,shelf_life_unit,shelf_life_months,tare_weight_g,specific_gravity,image_urls,image_captions,external_code,spec_text,shelf_life_text,has_carton_uom,packs_per_carton,carton_uom_label";
    const fallbackColumns = "id,short_code,name_th,item_category,display_sub_group,count_uom,recipe_uom,allow_decimal_count_qty,recipe_per_count_uom,brand_scope,is_active,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,prep_yield_pct,default_date_stamp_mode,shelf_life_value,shelf_life_unit,shelf_life_months,tare_weight_g,specific_gravity,image_urls,image_captions";
    let listed = await schemaAdmin().schema("fnb").from("items").select(columns).eq("is_active", true).eq("brand_scope", brand).order("short_code", { ascending: true }).limit(800);
    if (listed.error) listed = await schemaAdmin().schema("fnb").from("items").select(fallbackColumns).eq("is_active", true).eq("brand_scope", brand).order("short_code", { ascending: true }).limit(800);
    if (listed.error) return fail([], listed.error, "อ่านสินค้าแบรนด์ไม่สำเร็จ");
    return result(asRows(listed.data).map(mapCountItem));
  } catch (error) {
    return caught([], error, "อ่านสินค้าแบรนด์ไม่สำเร็จ");
  }
}

export async function saveSingleInventoryItemCountAction(input: {
  branch_code: string;
  location_code: string;
  count_date: string;
  item_id: string;
  sealed_pack_qty: number;
  open_pack_gross_weight_g: number;
  expiry_lots: { entry_mode: string; mfg_date: string; shelf_life_value: number; shelf_life_unit: string; expiry_date: string; qty: number; carton_qty?: number; loose_qty?: number }[];
  notes?: string;
  carton_qty?: number;
  loose_pack_qty?: number;
  packs_per_carton?: number;
}): Promise<FnbActionResult<{ ok: boolean; saved_by: string; saved_at: string; incomplete: boolean; missing: number }>> {
  const blank = { ok: false, saved_by: "", saved_at: "", incomplete: false, missing: 0 };
  try {
    const access = await requireFnbStoreOperationAccess(input.branch_code);
    if (!access.ok) return result(blank, access.error);
    const saved = await callFnbRpc("save_single_inventory_item_count_atomic", {
      p_branch_code: input.branch_code,
      p_location_code: input.location_code,
      p_count_date: input.count_date || todayBangkok(),
      p_item_id: input.item_id,
      p_sealed_pack_qty: Number(input.sealed_pack_qty) || 0,
      p_open_pack_gross_weight_g: Number(input.open_pack_gross_weight_g) || 0,
      p_expiry_lots_json: input.expiry_lots.filter((lot) => Number(lot.qty) > 0).map((lot) => ({
        entry_mode: lot.entry_mode,
        mfg_date: lot.mfg_date || null,
        shelf_life_value: Number(lot.shelf_life_value) || null,
        shelf_life_unit: lot.shelf_life_unit,
        expiry_date: lot.expiry_date || null,
        qty: Number(lot.qty) || 0,
      })),
      p_staff_name: access.displayActorName,
      p_user_id: access.userId,
      p_post_stock_adjustment: true,
      p_notes: input.notes || null,
    });
    if (saved.error) return fail(blank, saved.error, "บันทึกรายการนับไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result(blank, text(body.error) || "บันทึกรายการนับไม่สำเร็จ");
    const per = Number(input.packs_per_carton) || 0;
    const cartons = Number(input.carton_qty) || 0;
    const loose = Number(input.loose_pack_qty) || Number(input.sealed_pack_qty) || 0;
    const totalPacks = per > 1 ? cartons * per + (Number(input.loose_pack_qty) || 0) : loose;
    const specified = input.expiry_lots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
    const missing = Math.max(0, totalPacks - specified);
    const incomplete = totalPacks > 0 && missing > 0;
    const db = schemaAdmin().schema("fnb");
    const found = await db.from("zone_stock_counts").select("id").eq("branch_code", input.branch_code).eq("item_id", input.item_id).eq("count_date", input.count_date).eq("location_code", input.location_code).limit(5);
    const countId = text(asRows(found.data)[0]?.id);
    if (countId) {
      await db.from("zone_stock_counts").update({
        zone_code: input.location_code,
        carton_qty: cartons,
        packs_per_carton_snapshot: per,
        loose_pack_qty: per > 1 ? Number(input.loose_pack_qty) || 0 : totalPacks,
        total_full_packs_qty: totalPacks,
        open_pack_weight_g: Number(input.open_pack_gross_weight_g) || 0,
        open_pack_gross_weight_g: Number(input.open_pack_gross_weight_g) || 0,
        lot_specified_packs_qty: specified,
        missing_lot_packs_qty: missing,
        has_incomplete_expiry_lots: incomplete,
        counted_by_name: access.displayActorName,
        counted_at: new Date().toISOString(),
      }).eq("id", countId);
      await db.from("zone_stock_count_lots").delete().eq("zone_count_id", countId);
      const lotRows = input.expiry_lots.filter((lot) => Number(lot.qty) > 0).map((lot) => ({
        zone_count_id: countId,
        input_mode: lot.entry_mode || "EXP",
        mfg_date: lot.mfg_date || null,
        shelf_life_value: Number(lot.shelf_life_value) || null,
        shelf_life_unit: lot.shelf_life_unit || null,
        expiry_date: lot.expiry_date || null,
        lot_carton_qty: Number(lot.carton_qty) || 0,
        lot_pack_qty: Number(lot.loose_qty) || Number(lot.qty) || 0,
        total_lot_packs_qty: Number(lot.qty) || 0,
      }));
      if (lotRows.length > 0) await db.from("zone_stock_count_lots").insert(lotRows);
    }
    return result({ ok: true, saved_by: text(body.saved_by) || access.displayActorName, saved_at: text(body.saved_at), incomplete, missing });
  } catch (error) {
    return caught(blank, error, "บันทึกรายการนับไม่สำเร็จ");
  }
}

export async function getFnbItemStockCardAction(input: {
  branch_code: string;
  item_id: string;
  location_code: string;
  from_date: string;
  to_date: string;
}): Promise<FnbActionResult<FnbStockCard | null>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branch_code);
    if (!access.ok) return result(null, access.error);
    const saved = await callFnbRpc("get_fnb_item_stock_card", {
      p_branch_code: input.branch_code,
      p_item_id: input.item_id,
      p_location_code: input.location_code || "ALL",
      p_from_date: input.from_date || null,
      p_to_date: input.to_date || null,
    });
    if (saved.error) return fail(null, saved.error, "อ่านบัตรสต็อกไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result(null, text(body.error) || "อ่านบัตรสต็อกไม่สำเร็จ");
    const movements = (Array.isArray(body.movements) ? body.movements : []).map((row) => {
      const rec = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const movement: FnbStockCardMovement = {
        id: text(rec.id),
        tx_datetime_th: text(rec.tx_datetime_th),
        location_name_th: text(rec.location_name_th),
        actor_name: text(rec.actor_name),
        tx_type: text(rec.tx_type),
        notes: text(rec.notes),
        in_count_qty: num(rec.in_count_qty),
        out_count_qty: num(rec.out_count_qty),
        balance_count_qty: num(rec.balance_count_qty),
        in_recipe_qty: num(rec.in_recipe_qty),
        out_recipe_qty: num(rec.out_recipe_qty),
        balance_recipe_qty: num(rec.balance_recipe_qty),
        has_exact_piece_qty: rec.has_exact_piece_qty === true,
      };
      return movement;
    });
    const packRow = asRows((await schemaAdmin().schema("fnb").from("items").select("has_carton_uom,packs_per_carton,carton_uom_label,allow_decimal_count_qty,base_uom_label,reorder_point_count_qty,shelf_life_text,requires_expiry_tracking,recipe_per_count_uom").eq("id", input.item_id).limit(1)).data)[0];
    const db = schemaAdmin().schema("fnb");
    const placeLookup = await db.from("storage_locations").select("location_code,location_name_th,short_label,zone_type").eq("branch_code", input.branch_code).limit(20);
    const selectedCode = input.location_code || "";
    const selectedType = text(asRows(placeLookup.data).find((row) => text(row.location_code) === selectedCode)?.zone_type);
    const showDisplay = !selectedCode || selectedCode === "ALL" || selectedType === "FRONT_DISPLAY";
    const movementIds = movements.map((row) => row.id).filter(Boolean);
    let countQuery = db.from("zone_stock_counts").select("id,location_code,zone_code,count_date,count_stage,count_uom,carton_qty,loose_pack_qty,total_full_packs_qty,counted_qty,open_pack_weight_g,system_count_qty_before,expected_qty,variance_count_qty,variance_recipe_qty,lot_specified_packs_qty,expiry_lots_snapshot,notes,counted_by_name,staff_name,counted_at,updated_at,audit_status,audited_count_qty,audited_by_name,audited_at,audit_note").eq("branch_code", input.branch_code).eq("item_id", input.item_id).order("counted_at", { ascending: true }).limit(250);
    if (input.from_date) countQuery = countQuery.gte("count_date", input.from_date);
    if (input.to_date) countQuery = countQuery.lte("count_date", input.to_date);
    const [lotRows, chillerRows, barRows, sauceRows, countRows, ledgerRows, zoneBalances, countHistory] = await Promise.all([
      db.from("inventory_expiry_lots").select("location_code,entry_mode,mfg_date,expiry_date,lot_qty_in_count_uom,count_uom,recorded_by_name,last_counted_date,updated_at").eq("branch_code", input.branch_code).eq("item_id", input.item_id).gt("lot_qty_in_count_uom", 0).order("expiry_date", { ascending: true }).limit(40),
      db.from("display_chiller_lots").select("remaining_qty,display_expiry_date,placed_by_name,lot_status").eq("branch_code", input.branch_code).eq("item_id", input.item_id).limit(40),
      db.from("bar_wip_batches").select("expires_at,opened_at,opened_by_name,batch_status,batch_kind,is_voided_duplicate").eq("branch_code", input.branch_code).eq("item_id", input.item_id).eq("batch_status", "ACTIVE").limit(8),
      db.from("bar_active_sauce_lots").select("opened_date,opened_at,bar_expires_date,opened_by_name,container_unit_label,lot_status").eq("branch_code", input.branch_code).eq("item_id", input.item_id).eq("lot_status", "ACTIVE").order("opened_at", { ascending: false }).limit(1),
      countQuery,
      movementIds.length > 0
        ? db.from("stock_ledger").select("id,created_at,tx_date,tx_type,location_code,ref_table,ref_id,qty_delta").in("id", movementIds).limit(Math.max(movementIds.length, 1))
        : Promise.resolve({ data: [], error: null }),
      loadAggregatedStockBalances([input.branch_code], [input.item_id]),
      db.from("zone_stock_counts").select("location_code,zone_code,count_date,counted_at").eq("branch_code", input.branch_code).eq("item_id", input.item_id).limit(400),
    ]);
    const countUom = text(body.count_uom);
    const recipePer = num(body.recipe_per_count_uom) || num(packRow?.recipe_per_count_uom) || 1;
    const zoneRecipeQty = new Map<string, number>();
    if (zoneBalances.ok) {
      for (const row of zoneBalances.rows) {
        const place = text(row.location_code);
        zoneRecipeQty.set(place, (zoneRecipeQty.get(place) ?? 0) + num(row.recipe_qty));
      }
    }
    const warehouseLots: FnbStockCardLot[] = asRows(lotRows.error ? [] : lotRows.data).filter((row) => !input.location_code || input.location_code === "ALL" || text(row.location_code) === input.location_code).map((row) => ({
      location_code: text(row.location_code),
      entry_mode: text(row.entry_mode),
      mfg_date: text(row.mfg_date),
      expiry_date: text(row.expiry_date).slice(0, 10),
      qty: num(row.lot_qty_in_count_uom),
      uom: text(row.count_uom) || countUom,
      recorded_by: text(row.recorded_by_name),
      recorded_date: text(row.updated_at) || text(row.last_counted_date),
      lot_source: "WAREHOUSE",
    }));
    const displayLots: FnbStockCardLot[] = showDisplay ? asRows(chillerRows.error ? [] : chillerRows.data).filter((row) => text(row.lot_status) === "ACTIVE" && num(row.remaining_qty) > 0).map((row) => ({
      location_code: "DISPLAY",
      entry_mode: "EXP",
      mfg_date: "",
      expiry_date: text(row.display_expiry_date).slice(0, 10),
      qty: num(row.remaining_qty),
      uom: countUom,
      recorded_by: text(row.placed_by_name),
      recorded_date: "",
      lot_source: "DISPLAY",
    })) : [];
    const knownExpiry = new Set(warehouseLots.map((lot) => `${lot.location_code}|${lot.expiry_date}`));
    const grRows = asRows((await db.from("item_expiry_lots").select("gr_id,gr_line_id,mfg_date,expiry_date,remaining_pack_qty,pack_uom,lot_status,recorded_by,created_at").eq("branch_code", input.branch_code).eq("item_id", input.item_id).eq("lot_status", "ACTIVE").gt("remaining_pack_qty", 0).limit(80)).data);
    const lineIds = [...new Set(grRows.map((row) => text(row.gr_line_id)).filter(Boolean))];
    const receiptIds = [...new Set(grRows.map((row) => text(row.gr_id)).filter(Boolean))];
    const [grLines, grHeaders, places] = await Promise.all([
      lineIds.length > 0 ? db.from("goods_receipt_lines").select("id,gr_id,target_location_code").in("id", lineIds).limit(80) : Promise.resolve({ data: [], error: null }),
      receiptIds.length > 0 ? db.from("goods_receipts").select("id,target_location_code,received_date,created_at").in("id", receiptIds).limit(80) : Promise.resolve({ data: [], error: null }),
      Promise.resolve(placeLookup),
    ]);
    const linePlace = new Map(asRows(grLines.data).map((row) => [text(row.id), text(row.target_location_code)]));
    const lineReceipt = new Map(asRows(grLines.data).map((row) => [text(row.id), text(row.gr_id)]));
    const receiptPlace = new Map(asRows(grHeaders.data).map((row) => [text(row.id), text(row.target_location_code)]));
    const receiptDay = new Map(asRows(grHeaders.data).map((row) => [text(row.id), (text(row.received_date) || text(row.created_at)).slice(0, 10)]));
    const backroom = text(asRows(places.data).find((row) => text(row.zone_type) === "BACKROOM")?.location_code);
    const countedAfterReceipt = (place: string, receivedOn: string): boolean => {
      if (!receivedOn) return false;
      return asRows(countHistory.error ? [] : countHistory.data).some((row) => {
        const zone = text(row.location_code) || text(row.zone_code);
        if (zone !== place) return false;
        const countedOn = (text(row.count_date) || text(row.counted_at)).slice(0, 10);
        return Boolean(countedOn) && countedOn >= receivedOn;
      });
    };
    const placesWithWarehouseLots = new Set(warehouseLots.map((lot) => lot.location_code));
    const grLots: FnbStockCardLot[] = grRows.flatMap((row) => {
      if (text(row.lot_status) && text(row.lot_status) !== "ACTIVE") return [];
      if (num(row.remaining_pack_qty) <= 0) return [];
      const expiry = text(row.expiry_date).slice(0, 10);
      const lineId = text(row.gr_line_id);
      const receiptId = text(row.gr_id) || lineReceipt.get(lineId) || "";
      const place = linePlace.get(lineId) || receiptPlace.get(receiptId) || backroom;
      if (placesWithWarehouseLots.has(place)) return [];
      if (!expiry || !place || knownExpiry.has(`${place}|${expiry}`)) return [];
      if (input.location_code && input.location_code !== "ALL" && place !== input.location_code) return [];
      if (zoneBalances.ok && (zoneRecipeQty.get(place) ?? 0) <= 0) return [];
      const receivedOn = receiptDay.get(receiptId) || text(row.created_at).slice(0, 10);
      if (countedAfterReceipt(place, receivedOn)) return [];
      return [{
        location_code: place,
        entry_mode: "EXP",
        mfg_date: text(row.mfg_date).slice(0, 10),
        expiry_date: expiry,
        qty: num(row.remaining_pack_qty),
        uom: text(row.pack_uom) || countUom,
        recorded_by: text(row.recorded_by),
        recorded_date: "",
        lot_source: "GR",
      }];
    });
    const capLotsToZoneBalance = (lots: FnbStockCardLot[]): FnbStockCardLot[] => {
      if (!zoneBalances.ok) return lots;
      const grouped = new Map<string, FnbStockCardLot[]>();
      for (const lot of lots) {
        const list = grouped.get(lot.location_code) ?? [];
        list.push(lot);
        grouped.set(lot.location_code, list);
      }
      const kept: FnbStockCardLot[] = [];
      for (const [place, placeLots] of grouped) {
        if (place === "DISPLAY") {
          kept.push(...placeLots);
          continue;
        }
        const cap = Math.ceil(((zoneRecipeQty.get(place) ?? 0) / recipePer) - 0.0001);
        if (cap <= 0) continue;
        const newestFirst = [...placeLots].sort((left, right) => right.expiry_date.localeCompare(left.expiry_date) || right.qty - left.qty);
        let left = cap;
        const keptPlace: FnbStockCardLot[] = [];
        for (const lot of newestFirst) {
          if (left <= 0) break;
          const take = Math.min(lot.qty, left);
          if (take > 0) keptPlace.push({ ...lot, qty: take });
          left -= take;
        }
        kept.push(...keptPlace);
      }
      return kept;
    };
    const expiryLots = capLotsToZoneBalance([...warehouseLots, ...displayLots, ...grLots]).sort((left, right) => left.expiry_date.localeCompare(right.expiry_date));
    const sauce = asRows(sauceRows.error ? [] : sauceRows.data).find((row) => text(row.lot_status) === "ACTIVE");
    const wip = asRows(barRows.error ? [] : barRows.data)
      .filter((row) => text(row.batch_kind) === "OPEN_ITEM" && text(row.batch_status) === "ACTIVE" && row.is_voided_duplicate !== true)
      .sort((left, right) => text(right.opened_at).localeCompare(text(left.opened_at)))[0];
    const openedSource = sauce || wip;
    const openedBarLot = showDisplay && openedSource ? {
      opened_date: (text(openedSource.opened_date) || text(openedSource.opened_at)).slice(0, 10),
      expiry_date: (text(openedSource.bar_expires_date) || text(openedSource.expires_at)).slice(0, 10),
      opened_by: text(openedSource.opened_by_name),
      uom: text(openedSource.container_unit_label) || countUom || "ขวด",
    } : null;
    const parseFnbTxMs = (value: string): number => {
      const raw = value.trim();
      if (!raw) return 0;
      const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(raw);
      if (dmy) {
        let year = Number(dmy[3]);
        if (year >= 2400) year -= 543;
        const stamp = `${String(year).padStart(4, "0")}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}T${(dmy[4] || "0").padStart(2, "0")}:${(dmy[5] || "00").padStart(2, "0")}:${(dmy[6] || "00").padStart(2, "0")}+07:00`;
        const ms = new Date(stamp).getTime();
        return Number.isNaN(ms) ? 0 : ms;
      }
      const ymd = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw);
      if (ymd) {
        const stamp = `${ymd[1]}-${ymd[2]}-${ymd[3]}T${ymd[4] || "00"}:${ymd[5] || "00"}:${ymd[6] || "00"}+07:00`;
        const ms = new Date(stamp).getTime();
        return Number.isNaN(ms) ? 0 : ms;
      }
      const ms = new Date(raw).getTime();
      return Number.isNaN(ms) ? 0 : ms;
    };
    const formatTxDatetimeTh = (value: string): string => {
      const ms = parseFnbTxMs(value);
      if (!ms) return value;
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
      const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
      const year = Number(pick("year"));
      if (!year) return value;
      return `${pick("day")}/${pick("month")}/${year + 543} ${pick("hour")}:${pick("minute")}`;
    };
    const bangkokDay = (value: string): string => {
      const ms = parseFnbTxMs(value);
      if (!ms) return value.slice(0, 10);
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date(ms));
    };
    const inSelectedDays = (day: string): boolean => {
      if (!day) return false;
      if (input.from_date && day < input.from_date) return false;
      if (input.to_date && day > input.to_date) return false;
      return true;
    };
    const placeRows = asRows(placeLookup.data);
    const placeLabel = (code: string): string => {
      const row = placeRows.find((item) => text(item.location_code) === code);
      return text(row?.short_label) || slotLabel("", code) || text(row?.location_name_th) || code;
    };
    const zoneMatches = (code: string): boolean => !selectedCode || selectedCode === "ALL" || code === selectedCode;
    const qtyText = (value: number, uom: string): string => `${Math.round(value * 100) / 100} ${uom}`.trim();
    const ledgerMeta = new Map(asRows(ledgerRows.error ? [] : ledgerRows.data).map((row) => [text(row.id), row]));
    const countRecords = asRows(countRows.error ? [] : countRows.data).filter((row) => zoneMatches(text(row.location_code) || text(row.zone_code)));
    const ledgerNear = (locationCode: string, atMs: number, windowMs: number, refId?: string): boolean => {
      for (const row of ledgerMeta.values()) {
        const txType = text(row.tx_type);
        if (txType !== "CYCLE_COUNT_ADJ" && txType !== "BLIND_COUNT_ADJ") continue;
        if (locationCode && text(row.location_code) && text(row.location_code) !== locationCode) continue;
        if (refId && text(row.ref_id) === refId && Math.abs(parseFnbTxMs(text(row.created_at)) - atMs) <= windowMs) return true;
        if (Math.abs(parseFnbTxMs(text(row.created_at)) - atMs) <= windowMs) return true;
      }
      return false;
    };
    const lotNote = (row: Record<string, unknown>): string => {
      const specified = num(row.lot_specified_packs_qty);
      const uom = text(row.count_uom) || countUom;
      const bits: string[] = [];
      if (num(row.carton_qty) > 0) bits.push(`${num(row.carton_qty)} ลัง`);
      if (num(row.open_pack_weight_g) > 0) bits.push(`เปิดใช้ ${num(row.open_pack_weight_g)} กรัม`);
      if (specified > 0) bits.push(`บันทึกวันหมดอายุ ${qtyText(specified, uom)}`);
      return bits.length > 0 ? ` · ${bits.join(" · ")}` : "";
    };
    const upgraded = movements.map((movement) => {
      if (movement.tx_type !== "CYCLE_COUNT_ADJ" && movement.tx_type !== "BLIND_COUNT_ADJ") return movement;
      const meta = ledgerMeta.get(movement.id);
      const ledgerMs = parseFnbTxMs(text(meta?.created_at) || movement.tx_datetime_th);
      const ledgerPlace = text(meta?.location_code);
      const matched = countRecords.find((row) => {
        const countMs = parseFnbTxMs(text(row.counted_at) || text(row.updated_at));
        if (text(meta?.ref_id) && text(meta?.ref_id) === text(row.id) && Math.abs(countMs - ledgerMs) <= 120000) return true;
        const place = text(row.location_code) || text(row.zone_code);
        return Boolean(ledgerPlace) && place === ledgerPlace && Math.abs(countMs - ledgerMs) <= 120000;
      });
      if (!matched) return movement;
      const uom = text(matched.count_uom) || countUom;
      const before = matched.system_count_qty_before == null || matched.system_count_qty_before === "" ? num(matched.expected_qty) : num(matched.system_count_qty_before);
      const counted = num(matched.counted_qty) || num(matched.total_full_packs_qty);
      const audit = text(matched.audit_status) === "PASSED" && text(matched.audited_by_name)
        ? `🛡️ ตรวจผ่านโดย ${text(matched.audited_by_name)}`
        : "⏳ รอสุ่มตรวจ";
      return { ...movement, notes: `ระบบเดิม ${qtyText(before, uom)} → นับจริง ${qtyText(counted, uom)} · ${audit}${lotNote(matched)}` };
    });
    const extras: Array<FnbStockCardMovement & { sortMs: number; ledgerRank: number }> = [];
    const zeroRow = (id: string, when: string, place: string, actor: string, txType: string, notes: string): FnbStockCardMovement & { sortMs: number; ledgerRank: number } => ({
      id,
      tx_datetime_th: formatTxDatetimeTh(when),
      location_name_th: placeLabel(place),
      actor_name: actor,
      tx_type: txType,
      notes,
      in_count_qty: 0,
      out_count_qty: 0,
      balance_count_qty: 0,
      in_recipe_qty: 0,
      out_recipe_qty: 0,
      balance_recipe_qty: 0,
      sortMs: parseFnbTxMs(when),
      ledgerRank: 1,
    });
    for (const row of countRecords) {
      const place = text(row.location_code) || text(row.zone_code);
      const countedAt = text(row.counted_at) || text(row.updated_at);
      const countedMs = parseFnbTxMs(countedAt);
      if (!ledgerNear(place, countedMs, 90000, text(row.id))) {
        const uom = text(row.count_uom) || countUom;
        const counted = num(row.counted_qty) || num(row.total_full_packs_qty);
        const variance = row.variance_count_qty == null || row.variance_count_qty === "" ? counted - num(row.system_count_qty_before ?? row.expected_qty) : num(row.variance_count_qty);
        const matchedNote = Math.abs(variance) < 0.0001 ? " (ตรงยอดระบบ ±0)" : "";
        extras.push(zeroRow(
          `count-${text(row.id)}`,
          countedAt,
          place,
          text(row.counted_by_name) || text(row.staff_name),
          text(row.count_stage) === "OPENING" ? "OPENING_CHECK" : "CYCLE_COUNT_MATCH",
          `ยืนยันยอดนับจริง ${qtyText(counted, uom)}${matchedNote}${lotNote(row)}`,
        ));
      }
      const auditedAt = text(row.audited_at);
      if (text(row.audit_status) === "PASSED" && auditedAt && inSelectedDays(bangkokDay(auditedAt)) && !ledgerNear(place, parseFnbTxMs(auditedAt), 90000)) {
        const uom = text(row.count_uom) || countUom;
        const auditedQty = row.audited_count_qty == null || row.audited_count_qty === "" ? num(row.counted_qty) : num(row.audited_count_qty);
        extras.push(zeroRow(
          `audit-${text(row.id)}`,
          auditedAt,
          place,
          text(row.audited_by_name),
          "MANAGER_SPOT_AUDIT",
          `สุ่มตรวจยืนยันยอดตรงจริง ${qtyText(auditedQty, uom)}${text(row.audit_note) ? ` · ${text(row.audit_note)}` : ""}`,
        ));
      }
    }
    const lotGroups = new Map<string, { place: string; actor: string; when: string; bits: string[] }>();
    for (const row of asRows(lotRows.error ? [] : lotRows.data)) {
      const place = text(row.location_code);
      if (!zoneMatches(place)) continue;
      const when = text(row.updated_at);
      if (!when || !inSelectedDays(bangkokDay(when))) continue;
      const minute = `${bangkokDay(when)}T${formatTxDatetimeTh(when).slice(-5)}`;
      const key = `${place}|${text(row.recorded_by_name)}|${minute}`;
      const group = lotGroups.get(key) ?? { place, actor: text(row.recorded_by_name), when, bits: [] };
      const expiry = text(row.expiry_date).slice(0, 10);
      const expiryLabel = expiry ? formatTxDatetimeTh(`${expiry}T00:00:00+07:00`).slice(0, 10) : "";
      group.bits.push(`EXP ${expiryLabel} (${qtyText(num(row.lot_qty_in_count_uom), text(row.count_uom) || countUom)})`);
      if (parseFnbTxMs(when) >= parseFnbTxMs(group.when)) group.when = when;
      lotGroups.set(key, group);
    }
    for (const [key, group] of lotGroups) {
      const groupMs = parseFnbTxMs(group.when);
      const nearCount = countRecords.some((row) => (text(row.location_code) || text(row.zone_code)) === group.place && Math.abs(parseFnbTxMs(text(row.counted_at) || text(row.updated_at)) - groupMs) <= 120000);
      if (nearCount) continue;
      extras.push(zeroRow(`lot-${key}`, group.when, group.place, group.actor, "EXPIRY_LOT_UPDATE", `อัปเดตล็อตวันหมดอายุ ${group.bits.join(" · ")}`));
    }
    const timeline = [
      ...upgraded.map((row) => ({ ...row, sortMs: parseFnbTxMs(text(ledgerMeta.get(row.id)?.created_at) || row.tx_datetime_th), ledgerRank: 0 })),
      ...extras,
    ].sort((left, right) => left.sortMs - right.sortMs || left.ledgerRank - right.ledgerRank);
    let curCount = num(body.brought_forward_count_qty);
    let curRecipe = num(body.brought_forward_recipe_qty);
    const unifiedMovements: FnbStockCardMovement[] = timeline.map((row) => {
      if (row.ledgerRank === 0) {
        curCount = row.balance_count_qty;
        curRecipe = row.balance_recipe_qty;
      } else {
        row.balance_count_qty = curCount;
        row.balance_recipe_qty = curRecipe;
      }
      return {
        id: row.id,
        tx_datetime_th: row.tx_datetime_th,
        location_name_th: row.location_name_th,
        actor_name: row.actor_name,
        tx_type: row.tx_type,
        notes: row.notes,
        in_count_qty: row.in_count_qty,
        out_count_qty: row.out_count_qty,
        balance_count_qty: row.balance_count_qty,
        in_recipe_qty: row.in_recipe_qty,
        out_recipe_qty: row.out_recipe_qty,
        balance_recipe_qty: row.balance_recipe_qty,
        has_exact_piece_qty: row.has_exact_piece_qty === true,
      };
    });
    return result({
      ok: true,
      short_code: text(body.short_code),
      name_th: text(body.name_th),
      count_uom: text(body.count_uom),
      recipe_uom: text(body.recipe_uom),
      recipe_per_count_uom: num(body.recipe_per_count_uom) || 1,
      has_carton_uom: body.is_catch_weight_produce === true ? false : body.has_carton_uom === true || packRow?.has_carton_uom === true,
      packs_per_carton: body.is_catch_weight_produce === true ? 0 : num(body.packs_per_carton) || num(packRow?.packs_per_carton),
      carton_uom_label: text(body.carton_uom_label) || text(packRow?.carton_uom_label) || "ลัง",
      allow_decimal_count_qty: body.is_catch_weight_produce === true ? false : body.allow_decimal_count_qty === true || packRow?.allow_decimal_count_qty === true,
      open_remainder_recipe_qty: body.is_catch_weight_produce === true ? 0 : num(body.open_remainder_recipe_qty ?? body.closing_open_recipe_qty),
      base_uom_label: text(body.base_uom_label) || text(packRow?.base_uom_label),
      reorder_point_count_qty: num(body.reorder_point_count_qty) || num(packRow?.reorder_point_count_qty),
      shelf_life_text: text(body.shelf_life_text) || text(packRow?.shelf_life_text),
      requires_expiry_tracking: body.requires_expiry_tracking === true || packRow?.requires_expiry_tracking === true,
      avg_daily_recipe_qty: num(body.avg_daily_recipe_qty),
      avg_daily_count_qty: num(body.avg_daily_count_qty),
      days_of_supply: body.days_of_supply == null || body.days_of_supply === "" ? null : num(body.days_of_supply),
      usage_window_days: num(body.usage_window_days) || 14,
      opened_bar_lot: body.is_catch_weight_produce === true ? null : openedBarLot && (openedBarLot.opened_date || openedBarLot.expiry_date) ? openedBarLot : null,
      from_date: text(body.from_date),
      to_date: text(body.to_date),
      brought_forward_count_qty: num(body.brought_forward_count_qty),
      brought_forward_recipe_qty: num(body.brought_forward_recipe_qty),
      closing_count_qty: num(body.closing_count_qty),
      closing_recipe_qty: num(body.closing_recipe_qty),
      movements: unifiedMovements,
      expiry_lots: expiryLots,
      is_catch_weight_produce: body.is_catch_weight_produce === true,
    });
  } catch (error) {
    return caught(null, error, "อ่านบัตรสต็อกไม่สำเร็จ");
  }
}

export async function getExecutiveInventoryOverviewAction(branchCode: string): Promise<FnbActionResult<FnbExecutiveInventory | null>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(null, access.error);
    const saved = await callFnbRpc("get_executive_inventory_overview", { p_branch_code: branchCode });
    if (saved.error) return fail(null, saved.error, "อ่านภาพรวมสต็อกไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result(null, text(body.error) || "อ่านภาพรวมสต็อกไม่สำเร็จ");
    const canView = isFnbExecutive(access.ctx) || access.ctx.fnbGuardrailPermissions.can_view_cost_price;
    const zoneRows = await schemaAdmin().schema("fnb").from("storage_locations").select("location_code,location_name_th,short_label,zone_type,sort_order").eq("branch_code", branchCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(40);
    const zoneRecords = asRows(zoneRows.error ? [] : zoneRows.data);
    const zoneShort = new Map(zoneRecords.map((row) => [text(row.location_code), text(row.short_label)]));
    const zoneTypeMap = new Map(zoneRecords.map((row) => [text(row.location_code), text(row.zone_type)]));
    const subgroupQuery = await schemaAdmin().schema("fnb").from("items").select("id,display_sub_group,has_carton_uom,packs_per_carton,carton_uom_label,allow_decimal_count_qty,base_uom_label,is_catch_weight_produce").eq("is_active", true).limit(800);
    const subgroupRows = subgroupQuery.error
      ? await schemaAdmin().schema("fnb").from("items").select("id,display_sub_group,has_carton_uom,packs_per_carton,carton_uom_label,allow_decimal_count_qty").eq("is_active", true).limit(800)
      : subgroupQuery;
    const subgroups = new Map(asRows(subgroupRows.data).map((row) => [text(row.id), text(row.display_sub_group)]));
    const packsByItem = new Map(asRows(subgroupRows.data).map((row) => [text(row.id), row]));
    const hintRows = await schemaAdmin().schema("fnb").from("items").select("id,external_code,spec_text,shelf_life_text,is_reference_cost_fallback,requires_expiry_tracking,item_category").eq("is_active", true).limit(800);
    const hintSource = hintRows.error
      ? asRows((await schemaAdmin().schema("fnb").from("items").select("id,external_code,shelf_life_text").eq("is_active", true).limit(800)).data)
      : asRows(hintRows.data);
    const hints = new Map(hintSource.map((row) => [text(row.id), row]));
    const locations = (Array.isArray(body.locations) ? body.locations : []).map((row) => {
      const rec = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const code = text(rec.location_code);
      return { location_code: code, location_name_th: text(rec.location_name_th), short_label: text(rec.short_label) || zoneShort.get(code) || "", zone_type: text(rec.zone_type) || zoneTypeMap.get(code) || "" };
    });
    const items: FnbExecutiveInventoryItem[] = (Array.isArray(body.items) ? body.items : []).map((row) => {
      const rec = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const per = num(rec.recipe_per_count_uom) || 1;
      const recipeByLocation = rec.by_location_recipe_qty && typeof rec.by_location_recipe_qty === "object" ? rec.by_location_recipe_qty as Record<string, unknown> : {};
      const pieceByLocation = rec.by_location_piece_qty && typeof rec.by_location_piece_qty === "object" ? rec.by_location_piece_qty as Record<string, unknown> : {};
      const pack = packsByItem.get(text(rec.item_id));
      const isCatchWeight = rec.is_catch_weight_produce === true || pack?.is_catch_weight_produce === true;
      const byLocation: Record<string, number> = {};
      const byLocationRecipe: Record<string, number> = {};
      for (const [code, qty] of Object.entries(recipeByLocation)) {
        byLocationRecipe[code] = Math.round(num(qty) * 10) / 10;
        byLocation[code] = Math.round((num(qty) / per) * 10000) / 10000;
        const zoneType = zoneTypeMap.get(code) || "";
        if (isCatchWeight && zoneType !== "FRONT_DISPLAY" && (Math.abs(num(pieceByLocation[code])) >= 0.01 || Math.abs(num(qty)) < 0.01)) {
          byLocation[code] = Math.round(num(pieceByLocation[code]) * 100) / 100;
        }
      }
      const lots = (Array.isArray(rec.expiry_lots) ? rec.expiry_lots : []).map((lot) => {
        const item = lot && typeof lot === "object" ? lot as Record<string, unknown> : {};
        return { location_code: text(item.location_code), mfg_date: text(item.mfg_date), expiry_date: text(item.expiry_date), qty: num(item.qty), uom: text(item.uom), recorded_by: text(item.recorded_by) || text(item.recorded_by_name), recorded_date: text(item.recorded_date) || text(item.last_counted_date), lot_source: text(item.lot_source) };
      });
      return {
        item_id: text(rec.item_id),
        short_code: text(rec.short_code),
        name_th: text(rec.name_th),
        item_category: text(rec.item_category),
        image_urls: Array.isArray(rec.image_urls) ? rec.image_urls.map((url) => text(url)).filter(Boolean) : [],
        image_captions: Array.isArray(rec.image_captions) ? rec.image_captions.map((caption) => text(caption)) : [],
        recipe_uom: text(rec.recipe_uom) || "g",
        count_uom: text(rec.count_uom) || "ชิ้น",
        base_uom_label: text(pack?.base_uom_label) || (text(rec.recipe_uom) === "pcs" ? "ชิ้น" : text(rec.recipe_uom) || "g"),
        recipe_per_count_uom: per,
        reorder_point_count_qty: num(rec.reorder_point_count_qty),
        total_recipe_qty: num(rec.total_recipe_qty),
        total_count_qty: num(rec.total_count_qty),
        by_location_count_qty: byLocation,
        by_location_recipe_qty: byLocationRecipe,
        is_catch_weight_produce: rec.is_catch_weight_produce === true || pack?.is_catch_weight_produce === true,
        total_stock_value_thb: canView ? num(rec.total_stock_value_thb) : null,
        nearest_expiry_date: text(rec.nearest_expiry_date),
        expiry_lots: lots,
        last_counted_at: text(rec.last_counted_at),
        last_counted_by: text(rec.last_counted_by),
        open_pack_net_recipe_qty: num(rec.open_pack_net_recipe_qty),
        has_carton_uom: isCatchWeight ? false : rec.has_carton_uom === true || pack?.has_carton_uom === true,
        packs_per_carton: isCatchWeight ? 0 : num(rec.packs_per_carton) || num(pack?.packs_per_carton),
        carton_uom_label: text(rec.carton_uom_label) || text(pack?.carton_uom_label) || "ลัง",
        allow_decimal_count_qty: isCatchWeight ? false : rec.allow_decimal_count_qty === true || pack?.allow_decimal_count_qty === true,
        open_remainder_recipe_qty: isCatchWeight ? 0 : num(rec.open_remainder_recipe_qty),
        display_sub_group: text(rec.display_sub_group) || subgroups.get(text(rec.item_id)) || "",
        unit_cost_per_count_uom: canView ? num(rec.unit_cost_per_count_uom) || num(rec.unit_cost) || (num(rec.total_count_qty) ? Math.round((num(rec.total_stock_value_thb) / num(rec.total_count_qty)) * 100) / 100 : 0) : null,
        active_lot_count: num(rec.active_lot_count) || lots.length,
        external_code: text(hints.get(text(rec.item_id))?.external_code),
        spec_text: text(hints.get(text(rec.item_id))?.spec_text),
        shelf_life_text: text(hints.get(text(rec.item_id))?.shelf_life_text) || text(rec.shelf_life_text),
        requires_expiry_tracking: typeof rec.requires_expiry_tracking === "boolean" ? rec.requires_expiry_tracking : hints.get(text(rec.item_id))?.requires_expiry_tracking === true,
        opened_bar_expiry_date: isCatchWeight ? "" : text(rec.opened_bar_expiry_date),
        opened_bar_date: text(rec.opened_bar_date),
        opened_bar_by_name: text(rec.opened_bar_by_name),
        is_reference_cost_fallback: hints.get(text(rec.item_id))?.is_reference_cost_fallback === true || rec.is_reference_cost_fallback === true,
        avg_daily_recipe_qty: num(rec.avg_daily_recipe_qty),
        avg_daily_count_qty: num(rec.avg_daily_count_qty),
        days_of_supply: rec.days_of_supply == null || rec.days_of_supply === "" ? null : num(rec.days_of_supply),
        usage_window_days: num(rec.usage_window_days) || 14,
      };
    });
    const stockValue = canView ? items.reduce((sum, item) => sum + (item.total_stock_value_thb ?? 0), 0) : null;
    return result({
      branch_code: text(body.branch_code),
      branch_name_th: text(body.branch_name_th),
      locations,
      items,
      stock_value_thb: stockValue,
    });
  } catch (error) {
    return caught(null, error, "อ่านภาพรวมสต็อกไม่สำเร็จ");
  }
}

export async function listZoneCountBoardAction(branchCode: string, countDate: string): Promise<FnbActionResult<{ itemId: string; locationCode: string; zoneCode: string; zoneCountId: string; countStage: string; countUom: string; summaryText: string; cartons: number; loose: number; total: number; openG: number; incomplete: boolean; missing: number; specified: number; countedBy: string; countedAt: string; hasBaseline: boolean; needsAudit: boolean; systemBefore: number; variance: number; auditStatus: string; auditedQty: number | null; auditedBy: string; auditedAt: string; auditNote: string }[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    const listed = await schemaAdmin().schema("fnb").from("zone_stock_counts").select("id,item_id,zone_code,location_code,count_stage,count_uom,carton_qty,loose_pack_qty,total_full_packs_qty,counted_qty,breakdown_summary_text,expected_qty,shrinkage_diff_qty,system_count_qty_before,variance_count_qty,open_pack_weight_g,has_incomplete_expiry_lots,missing_lot_packs_qty,lot_specified_packs_qty,counted_by_name,staff_name,counted_at,updated_at,audit_status,audited_count_qty,audited_by_name,audited_at,audit_note").eq("branch_code", branchCode).eq("count_date", countDate).limit(800);
    if (listed.error) return fail([], listed.error, "อ่านยอดรายโซนไม่สำเร็จ");
    const chosen = new Map<string, Record<string, unknown>>();
    for (const row of asRows(listed.data)) {
      const key = `${text(row.item_id)}|${text(row.location_code) || text(row.zone_code)}`;
      const current = chosen.get(key);
      if (!current) { chosen.set(key, row); continue; }
      const stock = (item: Record<string, unknown>) => { const stage = text(item.count_stage); return stage === "CLOSING" || stage === "CYCLE_COUNT"; };
      const when = (item: Record<string, unknown>) => { const parsed = Date.parse(text(item.counted_at) || text(item.updated_at)); return Number.isFinite(parsed) ? parsed : 0; };
      if (stock(row) && !stock(current)) { chosen.set(key, row); continue; }
      if (stock(current) && !stock(row)) continue;
      if (when(row) >= when(current)) chosen.set(key, row);
    }
    return result([...chosen.values()].map((row) => {
      const stage = text(row.count_stage);
      const counted = row.total_full_packs_qty != null && num(row.total_full_packs_qty) > 0 ? num(row.total_full_packs_qty) : num(row.counted_qty);
      const hasBaseline = stage !== "OPENING" && (row.system_count_qty_before != null || row.expected_qty != null);
      const systemBefore = row.system_count_qty_before != null ? num(row.system_count_qty_before) : num(row.expected_qty);
      const variance = !hasBaseline ? 0 : row.variance_count_qty != null ? num(row.variance_count_qty) : row.shrinkage_diff_qty != null ? -num(row.shrinkage_diff_qty) : counted - systemBefore;
      const needsAudit = stage !== "OPENING" && hasBaseline && Math.abs(variance) >= 0.01 && text(row.audit_status) !== "PASSED";
      return {
        itemId: text(row.item_id),
        locationCode: text(row.location_code),
        zoneCode: text(row.zone_code) || text(row.location_code),
        zoneCountId: text(row.id),
        countStage: stage,
        countUom: text(row.count_uom),
        summaryText: text(row.breakdown_summary_text),
        cartons: num(row.carton_qty),
        loose: num(row.loose_pack_qty),
        total: counted,
        openG: num(row.open_pack_weight_g),
        incomplete: row.has_incomplete_expiry_lots === true,
        missing: num(row.missing_lot_packs_qty),
        specified: num(row.lot_specified_packs_qty),
        countedBy: text(row.counted_by_name) || text(row.staff_name),
        countedAt: text(row.counted_at) || text(row.updated_at),
        hasBaseline,
        needsAudit,
        systemBefore,
        variance,
        auditStatus: text(row.audit_status),
        auditedQty: row.audited_count_qty == null ? null : num(row.audited_count_qty),
        auditedBy: text(row.audited_by_name),
        auditedAt: text(row.audited_at),
        auditNote: text(row.audit_note),
      };
    }));
  } catch (error) {
    return caught([], error, "อ่านยอดรายโซนไม่สำเร็จ");
  }
}

export async function submitManagerZoneAuditAction(input: { zoneCountId: string; auditedQty: number; auditedOpenWeight: number; note: string; adjust: boolean }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("branch_inventory_transfer");
    const allowed = isFnbExecutive(ctx) || ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    if (!allowed) return result({ ok: false }, "เฉพาะผู้จัดการหรือผู้บริหารสุ่มตรวจสต็อกได้");
    const qty = Number(input.auditedQty);
    if (!Number.isFinite(qty) || qty < 0) return result({ ok: false }, "กรอกยอดที่ผู้จัดการนับซ้ำ");
    const saved = await callFnbRpc("record_manager_zone_spot_audit", {
      p_zone_count_id: input.zoneCountId,
      p_audited_count_qty: qty,
      p_audited_open_weight_g: Number(input.auditedOpenWeight) || 0,
      p_auditor_user_id: ctx.userId,
      p_auditor_name: ctx.displayActorName,
      p_audit_note: input.adjust ? `ปรับยอดตามผลตรวจ ${input.note}`.trim() : input.note || "ยืนยันตรงจริง",
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกผลสุ่มตรวจไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false }, text(body.error) || "บันทึกผลสุ่มตรวจไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกผลสุ่มตรวจไม่สำเร็จ");
  }
}

function slotLabel(slot: string, locationCode: string): string {
  const raw = `${slot} ${locationCode}`;
  const blob = raw.toUpperCase();
  if (raw.includes("ใต้เคาน์เตอร์") || raw.includes("เคาน์เตอร์") || blob.includes("SUB_STOCK") || blob.includes("-MID")) return "ใต้เคาน์เตอร์";
  if (blob.includes("FRONT") || blob.includes("BAR") || blob.includes("ZONE_1")) return "ตู้หน้า";
  if (blob.includes("WAREHOUSE") || blob.includes("FLOOR") || blob.includes("ZONE_3")) return "ชั้น 2";
  if (blob.includes("BACK") || blob.includes("ZONE_2")) return "ด้านหลัง";
  return locationCode || slot || "คลัง";
}

function bangkokStamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(parsed);
}

type StaffStockOverview = {
  branchCode: string;
  branchName: string;
  locations: { code: string; name: string; shortLabel: string; zoneType: string }[];
  items: {
    itemId: string;
    shortCode: string;
    name: string;
    itemCategory: string;
    displaySubGroup: string;
    externalCode: string;
    baseUomLabel: string;
    recipePerCountUom: number;
    imageUrl: string;
    countUom: string;
    recipeUom: string;
    isCatchWeight: boolean;
    totalCountQty: number;
    packsPerCarton: number;
    cartonLabel: string;
    openRemainderRecipeQty: number;
    nearestExpiry: string;
    avgDailyCountQty: number;
    daysOfSupply: number | null;
    openedBarExpiry: string;
    openedBarDate: string;
    openedBarBy: string;
    requiresExpiryTracking: boolean;
    allowDecimal: boolean;
    defaultDateStampMode: string;
    shelfLifeValue: number;
    shelfLifeUnit: string;
    locations: { code: string; label: string; qty: number; zoneType: string; recipeQty: number }[];
    lots: { locationCode: string; location: string; mfg: string; expiry: string; qty: number; uom: string; recordedBy: string }[];
  }[];
  receipts: {
    grNo: string;
    when: string;
    receiver: string;
    lines: { name: string; qty: number; uom: string; slot: string; expiry: string }[];
  }[];
};

export async function getStaffBranchStockOverviewAction(branchCode: string): Promise<FnbActionResult<StaffStockOverview | null>> {
  const empty: StaffStockOverview = { branchCode, branchName: "", locations: [], items: [], receipts: [] };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(null, access.error);
    const overview = await getExecutiveInventoryOverviewAction(branchCode);
    if (overview.error || !overview.data) return result(null, overview.error || "อ่านสต็อกสาขาไม่สำเร็จ");
    const board = overview.data;
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("goods_receipts").select("id,gr_no,received_date,received_by_staff,created_at").eq("receiving_branch_code", branchCode).order("created_at", { ascending: false }).limit(15);
    const headers = listed.error
      ? asRows((await db.from("goods_receipts").select("id,gr_no,received_date,received_by_staff").eq("receiving_branch_code", branchCode).order("received_date", { ascending: false }).limit(15)).data)
      : asRows(listed.data);
    const itemIds = board.items.map((item) => item.item_id);
    const metaQuery = itemIds.length > 0
      ? await db.from("items").select("id,default_date_stamp_mode,shelf_life_value,shelf_life_months,shelf_life_unit,allow_decimal_count_qty,requires_expiry_tracking").in("id", itemIds).limit(800)
      : { data: [], error: null };
    const metaRows = metaQuery.error
      ? asRows(itemIds.length > 0 ? (await db.from("items").select("id,shelf_life_months,allow_decimal_count_qty,requires_expiry_tracking").in("id", itemIds).limit(800)).data : [])
      : asRows(metaQuery.data);
    const metaById = new Map(metaRows.map((row) => [text(row.id), row]));
    const receipts: StaffStockOverview["receipts"] = [];
    for (const header of headers) {
      const lines = asRows((await db.from("goods_receipt_lines").select("item_description,received_qty,received_uom,expiry_date,target_location_code,split_allocations_json").eq("gr_id", text(header.id)).limit(40)).data);
      receipts.push({
        grNo: text(header.gr_no),
        when: bangkokStamp(text(header.created_at) || text(header.received_date)),
        receiver: text(header.received_by_staff) || "พนักงาน",
        lines: lines.flatMap((line) => {
          const allocations = Array.isArray(line.split_allocations_json) ? line.split_allocations_json : [];
          const base = { name: text(line.item_description) || "สินค้า", expiry: text(line.expiry_date) };
          if (allocations.length === 0) {
            return [{ ...base, qty: num(line.received_qty), uom: text(line.received_uom) || "หน่วย", slot: slotLabel("", text(line.target_location_code)) }];
          }
          return allocations.map((entry) => {
            const rec = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
            return { ...base, qty: num(rec.qty), uom: text(line.received_uom) || "หน่วย", slot: slotLabel(text(rec.slot), text(rec.location_code) || text(line.target_location_code)) };
          });
        }),
      });
    }
    return result({
      branchCode: board.branch_code,
      branchName: board.branch_name_th,
      locations: board.locations.map((row) => ({ code: row.location_code, name: row.location_name_th, shortLabel: row.short_label, zoneType: row.zone_type || "" })),
      items: board.items.map((item) => {
        const meta = metaById.get(item.item_id);
        return {
        itemId: item.item_id,
        shortCode: item.short_code,
        name: item.name_th,
        itemCategory: item.item_category || "RAW_MATERIAL",
        displaySubGroup: item.display_sub_group || "",
        externalCode: item.external_code || "",
        baseUomLabel: item.base_uom_label || (item.recipe_uom === "pcs" ? "ชิ้น" : item.recipe_uom),
        recipePerCountUom: item.recipe_per_count_uom || 1,
        imageUrl: item.image_urls?.[0] || "",
        countUom: item.count_uom,
        recipeUom: item.recipe_uom,
        isCatchWeight: item.is_catch_weight_produce === true,
        totalCountQty: item.total_count_qty,
        packsPerCarton: item.packs_per_carton,
        cartonLabel: item.carton_uom_label || "ลัง",
        openRemainderRecipeQty: item.open_remainder_recipe_qty,
        nearestExpiry: item.nearest_expiry_date,
        avgDailyCountQty: item.avg_daily_count_qty ?? 0,
        daysOfSupply: item.days_of_supply ?? null,
        openedBarExpiry: item.opened_bar_expiry_date,
        openedBarDate: item.opened_bar_date || "",
        openedBarBy: item.opened_bar_by_name || "",
        requiresExpiryTracking: item.requires_expiry_tracking === true,
        allowDecimal: item.allow_decimal_count_qty === true,
        defaultDateStampMode: text(meta?.default_date_stamp_mode) || "MFD",
        shelfLifeValue: num(meta?.shelf_life_value) || num(meta?.shelf_life_months) || 12,
        shelfLifeUnit: text(meta?.shelf_life_unit) || "MONTHS",
        locations: board.locations.map((zone) => ({
          code: zone.location_code,
          label: zone.short_label || zone.location_name_th,
          qty: item.by_location_count_qty[zone.location_code] ?? 0,
          zoneType: zone.zone_type || "",
          recipeQty: item.by_location_recipe_qty?.[zone.location_code] ?? Math.round((item.by_location_count_qty[zone.location_code] ?? 0) * (item.recipe_per_count_uom || 1) * 10) / 10,
        })),
        lots: item.expiry_lots.filter((lot) => lot.qty > 0).map((lot) => ({
          locationCode: lot.location_code,
          location: board.locations.find((zone) => zone.location_code === lot.location_code)?.short_label || slotLabel("", lot.location_code),
          mfg: lot.mfg_date || "",
          expiry: lot.expiry_date,
          qty: lot.qty,
          uom: lot.uom || item.count_uom,
          recordedBy: lot.recorded_by || "",
        })),
        };
      }),
      receipts,
    });
  } catch (error) {
    return caught(empty, error, "อ่านสต็อกสาขาไม่สำเร็จ");
  }
}

export async function saveWarehouseExpiryLotsOnlyAction(input: { branchCode: string; locationCode: string; itemId: string; lots: { entry_mode: string; mfg_date: string; shelf_life_value: number; shelf_life_unit: string; expiry_date: string; qty: number }[] }): Promise<FnbActionResult<{ ok: boolean }>> {
  const blank = { ok: false };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const db = schemaAdmin().schema("fnb");
    const item = asRows((await db.from("items").select("count_uom,is_catch_weight_produce,piece_uom_label").eq("id", input.itemId).limit(1)).data)[0];
    const countUom = item?.is_catch_weight_produce === true ? (text(item.piece_uom_label) || "ลูก") : (text(item?.count_uom) || "ชิ้น");
    const removed = await db.from("inventory_expiry_lots").delete().eq("branch_code", input.branchCode).eq("location_code", input.locationCode).eq("item_id", input.itemId);
    if (removed.error) return fail(blank, removed.error, "ล้างล็อตเดิมของคลังนี้ไม่สำเร็จ");
    const lots = input.lots.filter((lot) => lot.qty > 0 && lot.expiry_date);
    if (lots.length > 0) {
      const inserted = await db.from("inventory_expiry_lots").insert(lots.map((lot) => ({
        branch_code: input.branchCode,
        location_code: input.locationCode,
        item_id: input.itemId,
        entry_mode: lot.entry_mode || "EXP",
        mfg_date: lot.mfg_date || null,
        shelf_life_value: Number(lot.shelf_life_value) || null,
        shelf_life_unit: lot.shelf_life_unit || null,
        expiry_date: lot.expiry_date,
        lot_qty_in_count_uom: Number(lot.qty) || 0,
        count_uom: countUom,
        last_counted_date: todayBangkok(),
        recorded_by_name: access.displayActorName,
        updated_at: new Date().toISOString(),
      })));
      if (inserted.error) return fail(blank, inserted.error, "บันทึกวันหมดอายุไม่สำเร็จ");
    }
    const todayCount = asRows((await db.from("zone_stock_counts").select("id,total_full_packs_qty").eq("branch_code", input.branchCode).eq("location_code", input.locationCode).eq("item_id", input.itemId).eq("count_date", todayBangkok()).limit(5)).data)[0];
    const countId = text(todayCount?.id);
    if (countId) {
      const specified = lots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
      const total = num(todayCount?.total_full_packs_qty);
      const missing = Math.max(0, Math.round((total - specified) * 1000) / 1000);
      await db.from("zone_stock_counts").update({
        lot_specified_packs_qty: specified,
        missing_lot_packs_qty: missing,
        has_incomplete_expiry_lots: missing > 0.0001,
      }).eq("id", countId);
      await db.from("zone_stock_count_lots").delete().eq("zone_count_id", countId);
      if (lots.length > 0) {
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
      }
    }
    return result({ ok: true });
  } catch (error) {
    return caught(blank, error, "บันทึกวันหมดอายุไม่สำเร็จ");
  }
}

export async function saveItemCartonPackAction(itemId: string, packsPerCarton: number): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "กรุณาส่งเป็นคำขออนุมัติแก้ไขหน่วยนับ 3 ระดับ");
    const packs = Math.max(1, Math.round(packsPerCarton));
    const saved = await schemaAdmin().schema("fnb").from("items").update({ has_carton_uom: packs > 1, packs_per_carton: packs, carton_uom_label: "ลัง" }).eq("id", itemId);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกจำนวนต่อลังไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกจำนวนต่อลังไม่สำเร็จ");
  }
}
