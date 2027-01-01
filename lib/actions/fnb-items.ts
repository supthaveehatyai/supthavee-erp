"use server";

import { parseLuckyCupPriceWorkbook } from "@/lib/fnb/excel";
import { fnbOperationsStoragePath, signFnbOperationsPhoto } from "@/lib/fnb/sign-operations-photo";
import { shelfLifeLabel, shelfLifeUnit, dateStampMode } from "@/lib/utils/fnb-expiry";
import { asRows, caught, fail, num, result, text } from "@/lib/fnb/rows";
import { allowedFnbBrandsOf, isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbModuleAccess } from "@/lib/holding/workspace-access";
import { FNB_DISPLAY_SUB_GROUPS, FNB_FRONT_DISPLAY_CATEGORIES, type FnbActionResult, type FnbExcelPriceRow, type FnbItemRow, type FnbMasterUomRow, type FnbVendorPackRow } from "@/types/fnb";

function canonicalFnbPhotoUrl(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  const signed = raw.match(/\/storage\/v1\/object\/sign\/fnb_operations\/([^?]+)/);
  if (signed) {
    const path = decodeURIComponent(signed[1]);
    const origin = raw.startsWith("http") ? raw.slice(0, raw.indexOf("/storage/")) : "";
    const publicPath = `/storage/v1/object/public/fnb_operations/${path}`;
    return origin ? `${origin}${publicPath}` : publicPath;
  }
  if (!raw.startsWith("http") && !raw.startsWith("/")) {
    return schemaAdmin().storage.from("fnb_operations").getPublicUrl(raw.replace(/^\/+/, "")).data.publicUrl;
  }
  return raw;
}

function cleanPhotoSet(urls: string[], captions: string[] = []): { urls: string[]; captions: string[] } {
  const seen = new Set<string>();
  const cleanUrls: string[] = [];
  const cleanCaptions: string[] = [];
  urls.forEach((value, index) => {
    const url = canonicalFnbPhotoUrl(value);
    if (!url) return;
    const key = fnbOperationsStoragePath(url) || url;
    if (seen.has(key)) return;
    seen.add(key);
    cleanUrls.push(url);
    cleanCaptions.push(text(captions[index] ?? ""));
  });
  return { urls: cleanUrls, captions: cleanCaptions };
}

function rawPhotoUrls(row: Record<string, unknown>): string[] {
  const listed = Array.isArray(row.image_urls) ? row.image_urls.map((url) => text(url)).filter(Boolean) : [];
  if (listed.length > 0) return cleanPhotoSet(listed).urls;
  const single = text(row.image_url);
  return single ? cleanPhotoSet([single]).urls : [];
}

function previousCatalogPaths(row: Record<string, unknown>): string[] {
  const listed = Array.isArray(row.image_urls) ? row.image_urls.map((url) => text(url)) : [];
  const values = [...listed, text(row.image_url), text(row.image_storage_path)].filter(Boolean);
  return [...new Set(values.map((value) => fnbOperationsStoragePath(canonicalFnbPhotoUrl(value) || value)).filter((path) => path.startsWith("items/")))];
}

function mapItem(row: Record<string, unknown>): FnbItemRow {
  return {
    id: text(row.id),
    short_code: text(row.short_code),
    external_code: row.external_code == null ? null : text(row.external_code),
    brand_scope: text(row.brand_scope),
    item_category: text(row.item_category),
    name_th: text(row.name_th),
    name_cn: row.name_cn == null ? null : text(row.name_cn),
    recipe_uom: text(row.recipe_uom),
    base_uom_label: text(row.base_uom_label) || (text(row.recipe_uom) === "g" ? "g" : text(row.recipe_uom) === "ml" ? "ml" : "ชิ้น"),
    count_uom: text(row.count_uom),
    recipe_per_count_uom: num(row.recipe_per_count_uom),
    default_purchase_uom: text(row.default_purchase_uom),
    recipe_per_purchase_uom: num(row.recipe_per_purchase_uom),
    specific_gravity: num(row.specific_gravity) || 1,
    tare_weight_g: num(row.tare_weight_g),
    reference_purchase_price: num(row.reference_purchase_price),
    default_vat_mode: text(row.default_vat_mode),
    moving_avg_cost_per_recipe_unit: num(row.moving_avg_cost_per_recipe_unit),
    is_front_back_checked: row.is_front_back_checked === true,
    front_back_group: row.front_back_group == null ? null : text(row.front_back_group),
    is_active: row.is_active !== false,
    is_uom_locked: row.is_uom_locked === true,
    shelf_life_months: row.shelf_life_months == null ? null : num(row.shelf_life_months),
    requires_expiry_tracking: row.requires_expiry_tracking !== false,
    alias_codes: Array.isArray(row.alias_codes) ? row.alias_codes.map((code) => text(code)).filter(Boolean) : [],
    track_front_display_daily: row.track_front_display_daily === true,
    backroom_count_schedule: text(row.backroom_count_schedule) || "WEEKLY_2X",
    backroom_count_weekdays: Array.isArray(row.backroom_count_weekdays) ? row.backroom_count_weekdays.map((day) => Number(day)).filter((day) => Number.isFinite(day)) : [],
    allow_decimal_count_qty: row.allow_decimal_count_qty === true,
    display_shelf_life_days: row.display_shelf_life_days == null ? null : num(row.display_shelf_life_days),
    display_sub_group: row.display_sub_group == null ? null : text(row.display_sub_group),
    display_walk_order: num(row.display_walk_order) || 100,
    is_catch_weight_produce: row.is_catch_weight_produce === true,
    piece_uom_label: text(row.piece_uom_label) || "ลูก",
    avg_gross_grams_per_piece: num(row.avg_gross_grams_per_piece) || 110,
    prep_yield_pct: num(row.prep_yield_pct) || 80,
    default_date_stamp_mode: text(row.default_date_stamp_mode) || "MFD",
    shelf_life_value: num(row.shelf_life_value) || num(row.shelf_life_months) || 0,
    shelf_life_unit: text(row.shelf_life_unit) || "MONTHS",
    shelf_life_text: text(row.shelf_life_text),
    usage_tolerance_pct: num(row.usage_tolerance_pct) || 5,
    image_urls: rawPhotoUrls(row),
    image_preview_urls: [],
    allow_direct_front_receive: row.allow_direct_front_receive === true,
    approval_status: text(row.approval_status),
    is_provisional_hidden: row.is_provisional_hidden === true,
    image_captions: Array.isArray(row.image_captions) ? row.image_captions.map((caption) => text(caption)) : [],
  };
}

function canActorViewCost(ctx: { isSuperAdmin: boolean; workspaceRole?: string | null; assignedBrandCode?: string | null; hrAllowedBrandCodes?: readonly string[] | null; canViewCostPrice?: boolean; fnbGuardrailPermissions: { can_view_cost_price?: boolean } }): boolean {
  return isFnbExecutive(ctx) || ctx.fnbGuardrailPermissions.can_view_cost_price === true || ctx.canViewCostPrice === true;
}

function normalizePersistedUomPair(countUomRaw: string, perCountRaw: number, purchaseUomRaw: string, perPurchaseRaw: number, isCatchWeight: boolean) {
  const count_uom = countUomRaw.trim() || "ชิ้น";
  const default_purchase_uom = purchaseUomRaw.trim() || count_uom;
  const recipe_per_count_uom = Number(perCountRaw) > 0 ? Number(perCountRaw) : 1;
  let recipe_per_purchase_uom: number;
  if (!isCatchWeight && default_purchase_uom === count_uom) {
    recipe_per_purchase_uom = recipe_per_count_uom;
  } else {
    const rawPurchase = Number(perPurchaseRaw) || recipe_per_count_uom;
    recipe_per_purchase_uom = !isCatchWeight && rawPurchase < recipe_per_count_uom ? recipe_per_count_uom : rawPurchase;
  }
  return { count_uom, default_purchase_uom, recipe_per_count_uom, recipe_per_purchase_uom };
}

async function syncBaseAndLadderUomConversions(itemId: string, countUom: string, recipePerCount: number) {
  const nowIso = new Date().toISOString();
  const listed = await schemaAdmin().schema("fnb").from("item_uom_conversions").select("id,is_base_count_unit,multiplier_to_count_uom").eq("item_id", itemId).eq("is_active", true);
  for (const row of asRows(listed.data)) {
    if (row.is_base_count_unit === true) {
      await schemaAdmin().schema("fnb").from("item_uom_conversions").update({
        unit_short_name: countUom,
        uom_label: countUom,
        multiplier_to_count_uom: 1,
        recipe_qty_per_unit: recipePerCount,
        updated_at: nowIso,
      }).eq("id", text(row.id));
    } else if (num(row.multiplier_to_count_uom) > 0) {
      await schemaAdmin().schema("fnb").from("item_uom_conversions").update({
        recipe_qty_per_unit: Math.round(num(row.multiplier_to_count_uom) * recipePerCount * 10000) / 10000,
        updated_at: nowIso,
      }).eq("id", text(row.id));
    }
  }
}

function cartonSnapshot(perCount: number, perPurchase: number, purchaseUom: string): { has_carton_uom: boolean; packs_per_carton: number | null; carton_uom_label: string } {
  const ratio = perCount > 0 ? perPurchase / perCount : 0;
  if (!(perPurchase > perCount) || ratio < 2) {
    return { has_carton_uom: false, packs_per_carton: null, carton_uom_label: purchaseUom.trim() || "ลัง" };
  }
  return {
    has_carton_uom: true,
    packs_per_carton: Math.round(ratio * 100) / 100,
    carton_uom_label: purchaseUom.trim() || "ลัง",
  };
}

function mapMasterUom(row: Record<string, unknown>): FnbMasterUomRow {
  return {
    id: text(row.id),
    uomCode: text(row.uom_code),
    uomNameTh: text(row.uom_name_th),
    uomGroup: text(row.uom_group),
    allowAsCountUom: row.allow_as_count_uom === true,
    allowAsPurchaseUom: row.allow_as_purchase_uom !== false,
    allowAsBaseUom: row.allow_as_base_uom === true,
    compatibleRecipeUoms: Array.isArray(row.compatible_recipe_uoms) ? row.compatible_recipe_uoms.map((unit) => text(unit)).filter(Boolean) : [],
    defaultOneToOnePcs: row.default_one_to_one_pcs === true,
    isDiscrete: row.is_discrete !== false,
    sortOrder: num(row.sort_order),
  };
}

function mapPack(row: Record<string, unknown>): FnbVendorPackRow {
  return {
    id: text(row.id),
    item_id: text(row.item_id),
    vendor_name: text(row.vendor_name),
    pack_label: text(row.pack_label),
    purchase_uom: text(row.purchase_uom),
    recipe_qty_per_pack: num(row.recipe_qty_per_pack),
    unit_price: num(row.unit_price),
    vat_mode: text(row.vat_mode),
    moq_qty: row.moq_qty == null ? null : num(row.moq_qty),
    under_moq_surcharge_thb: num(row.under_moq_surcharge_thb),
    is_local_urgent_pack: row.is_local_urgent_pack === true,
    is_preferred: row.is_preferred === true,
    is_active: row.is_active !== false,
  };
}

export async function listFnbMasterUomsAction(): Promise<FnbActionResult<{ uoms: FnbMasterUomRow[]; isSuperAdmin: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer", "goods_receipt_expiry", "sop_shift_settings"]);
    const listed = await schemaAdmin().schema("fnb").from("mst_uoms").select("id,uom_code,uom_name_th,uom_group,allow_as_count_uom,allow_as_purchase_uom,allow_as_base_uom,compatible_recipe_uoms,default_one_to_one_pcs,is_discrete,sort_order").eq("is_active", true).order("sort_order", { ascending: true }).limit(200);
    if (listed.error) return fail({ uoms: [], isSuperAdmin: isFnbExecutive(ctx) }, listed.error, "อ่านหน่วยนับมาตรฐานไม่สำเร็จ");
    const uoms = asRows(listed.data).map(mapMasterUom).sort((left, right) => left.sortOrder - right.sortOrder || left.uomNameTh.localeCompare(right.uomNameTh, "th"));
    return result({ uoms, isSuperAdmin: isFnbExecutive(ctx) });
  } catch (error) {
    return caught({ uoms: [], isSuperAdmin: false }, error, "อ่านหน่วยนับมาตรฐานไม่สำเร็จ");
  }
}

export async function createFnbMasterUomAction(input: { uomNameTh: string; tierMode: "COUNT_AND_BUY" | "PURCHASE_ONLY" | "BASE_AND_COUNT"; compatibleRecipeUoms: string[]; defaultOneToOnePcs?: boolean }): Promise<FnbActionResult<{ ok: boolean; uom: FnbMasterUomRow | null }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal"]);
    if (!isFnbExecutive(ctx)) return result({ ok: false, uom: null }, "เฉพาะผู้บริหารเพิ่มหน่วยนับมาตรฐานได้");
    const name = input.uomNameTh.trim();
    if (name.length < 1) return result({ ok: false, uom: null }, "กรอกชื่อหน่วยนับภาษาไทย");
    const db = schemaAdmin().schema("fnb");
    const existing = asRows((await db.from("mst_uoms").select("id,uom_name_th").eq("uom_name_th", name).limit(5)).data);
    if (existing.length > 0) return result({ ok: false, uom: null }, `มีหน่วย ${name} อยู่แล้ว`);
    const code = `UOM_${Date.now().toString(36).toUpperCase()}`;
    const recipes = [...new Set(input.compatibleRecipeUoms.map((unit) => unit.trim()).filter((unit) => unit === "pcs" || unit === "g" || unit === "ml"))];
    const baseTier = input.tierMode === "BASE_AND_COUNT";
    const created = await db.from("mst_uoms").insert({
      uom_code: code,
      uom_name_th: name,
      uom_group: input.tierMode === "PURCHASE_ONLY" ? "MASTER_PURCHASE" : (baseTier || input.defaultOneToOnePcs ? "PIECE_SINGLE" : "CONTAINER"),
      allow_as_base_uom: baseTier,
      allow_as_count_uom: input.tierMode !== "PURCHASE_ONLY",
      allow_as_purchase_uom: true,
      compatible_recipe_uoms: recipes.length ? recipes : ["pcs", "g", "ml"],
      default_one_to_one_pcs: baseTier || input.defaultOneToOnePcs === true,
      is_discrete: true,
      is_active: true,
      sort_order: 800,
    });
    if (created.error) return fail({ ok: false, uom: null }, created.error, "เพิ่มหน่วยนับมาตรฐานไม่สำเร็จ");
    const saved = asRows((await db.from("mst_uoms").select("id,uom_code,uom_name_th,uom_group,allow_as_count_uom,allow_as_purchase_uom,allow_as_base_uom,compatible_recipe_uoms,default_one_to_one_pcs,is_discrete,sort_order").eq("uom_code", code).limit(1)).data)[0];
    return result({ ok: true, uom: saved ? mapMasterUom(saved) : null });
  } catch (error) {
    return caught({ ok: false, uom: null }, error, "เพิ่มหน่วยนับมาตรฐานไม่สำเร็จ");
  }
}

export async function listFnbItemsAction(): Promise<FnbActionResult<{ items: FnbItemRow[]; packs: FnbVendorPackRow[] }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "sop_shift_settings", "store_portal", "branch_inventory_transfer"]);
    const canViewCost = canActorViewCost(ctx);
    const db = schemaAdmin().schema("fnb");
    let itemQuery = db.from("items").select("*");
    if (!ctx.isSuperAdmin) {
      const brands = allowedFnbBrandsOf(ctx);
      if (brands.length === 1) itemQuery = itemQuery.eq("brand_scope", brands[0]);
    }
    const items = await itemQuery.order("short_code", { ascending: true }).limit(500);
    const packs = canViewCost
      ? await db.from("item_vendor_packs").select("*").order("vendor_name", { ascending: true }).limit(1000)
      : { data: [], error: null };
    if (items.error) return fail({ items: [], packs: [] }, items.error, "อ่านวัตถุดิบไม่สำเร็จ");
    if (packs.error) return fail({ items: [], packs: [] }, packs.error, "อ่านแหล่งซื้อไม่สำเร็จ");
    const mapped = await Promise.all(asRows(items.data).map(async (row) => {
      const item = mapItem(row);
      item.image_preview_urls = await Promise.all(item.image_urls.map((url) => signFnbOperationsPhoto(url)));
      if (!canViewCost) {
        item.reference_purchase_price = 0;
        item.moving_avg_cost_per_recipe_unit = 0;
        item.default_vat_mode = "EX_VAT";
      }
      return item;
    }));
    return result({ items: mapped, packs: canViewCost ? asRows(packs.data).map(mapPack) : [] });
  } catch (error) {
    return caught({ items: [], packs: [] }, error, "อ่านวัตถุดิบไม่สำเร็จ");
  }
}

export async function saveFnbItemAction(input: {
  id?: string;
  short_code: string;
  external_code: string;
  brand_scope: string;
  item_category: string;
  name_th: string;
  recipe_uom: string;
  count_uom: string;
  recipe_per_count_uom: number;
  default_purchase_uom: string;
  recipe_per_purchase_uom: number;
  reference_purchase_price: number;
  default_vat_mode: string;
  is_front_back_checked: boolean;
  front_back_group: string;
  shelf_life_months: number;
  requires_expiry_tracking: boolean;
  alias_codes?: string;
  track_front_display_daily?: boolean;
  backroom_count_schedule?: string;
  backroom_count_weekdays?: number[];
  display_shelf_life_days?: number;
  display_sub_group?: string;
  display_walk_order?: number;
  is_catch_weight_produce?: boolean;
  piece_uom_label?: string;
  avg_gross_grams_per_piece?: number;
  prep_yield_pct?: number;
  default_date_stamp_mode?: string;
  shelf_life_value?: number;
  shelf_life_unit?: string;
  usage_tolerance_pct?: number;
  specific_gravity?: number;
  tare_weight_g?: number;
  image_urls?: string[];
  image_captions?: string[];
  base_uom_label?: string;
}): Promise<FnbActionResult<{ ok: boolean; image_urls?: string[]; image_preview_urls?: string[]; image_captions?: string[] }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx, input.brand_scope)) return result({ ok: false }, "พนักงานและผู้จัดการสาขากรุณากดส่งคำขออนุมัติแก้ไขหน่วยนับแทนการบันทึกตรง");
    if (input.brand_scope !== "LUCKY_CUP" && input.brand_scope !== "CHATORN") return result({ ok: false }, "วัตถุดิบต้องสังกัด Lucky Cup หรือชาทรตะโหมด");
    const shortCode = input.short_code.trim().toUpperCase();
    if (!shortCode) return result({ ok: false }, "กรอกรหัสย่อตามคู่มือ");
    const clash = await schemaAdmin().schema("fnb").from("items").select("id").eq("short_code", shortCode).eq("brand_scope", input.brand_scope).maybeSingle();
    const clashId = text((clash.data as { id?: string } | null)?.id);
    if (clashId && clashId !== input.id) return result({ ok: false }, `รหัสย่อ ${shortCode} ถูกใช้แล้ว`);
    const aliases = String(input.alias_codes ?? "").split(/[,|\s]+/).map((code) => code.trim().toUpperCase()).filter(Boolean);
    let previousPaths: string[] = [];
    let keepActive = true;
    if (input.id) {
      const existing = await schemaAdmin().schema("fnb").from("items").select("image_urls,image_url,image_storage_path,is_active").eq("id", input.id).maybeSingle();
      if (existing.data) {
        const current = existing.data as Record<string, unknown>;
        previousPaths = previousCatalogPaths(current);
        keepActive = current.is_active !== false;
      }
    }
    const cleaned = cleanPhotoSet(input.image_urls ?? [], input.image_captions ?? []);
    const cleanUrls = cleaned.urls;
    const cleanCaptions = cleaned.captions;
    const schedule = ["DAILY", "EVERY_3_DAYS", "WEEKLY_2X", "WEEKLY_1X", "MONTHLY_ONLY"].includes(String(input.backroom_count_schedule))
      ? String(input.backroom_count_schedule)
      : "WEEKLY_2X";
    const lifeUnit = shelfLifeUnit(input.shelf_life_unit);
    const lifeValue = Math.max(0, Math.trunc(Number(input.shelf_life_value) || Number(input.shelf_life_months) || 0));
    const autoFront = (FNB_FRONT_DISPLAY_CATEGORIES as readonly string[]).includes(input.item_category);
    const uomPair = normalizePersistedUomPair(
      input.count_uom,
      Number(input.recipe_per_count_uom),
      input.default_purchase_uom,
      Number(input.recipe_per_purchase_uom),
      input.is_catch_weight_produce === true,
    );
    const payload = {
      short_code: shortCode,
      external_code: input.external_code.trim() || null,
      brand_scope: input.brand_scope,
      item_category: input.item_category,
      name_th: input.name_th.trim(),
      recipe_uom: input.recipe_uom === "g" || input.recipe_uom === "ml" ? input.recipe_uom : "pcs",
      base_uom_label: input.recipe_uom === "g" ? "g" : input.recipe_uom === "ml" ? "ml" : (text(input.base_uom_label).trim() || "ชิ้น"),
      count_uom: uomPair.count_uom,
      recipe_per_count_uom: uomPair.recipe_per_count_uom,
      default_purchase_uom: uomPair.default_purchase_uom,
      recipe_per_purchase_uom: uomPair.recipe_per_purchase_uom,
      ...cartonSnapshot(uomPair.recipe_per_count_uom, uomPair.recipe_per_purchase_uom, uomPair.default_purchase_uom),
      reference_purchase_price: Number(input.reference_purchase_price) || 0,
      default_vat_mode: input.default_vat_mode,
      is_front_back_checked: Boolean(input.is_front_back_checked),
      front_back_group: input.is_front_back_checked ? input.front_back_group || null : null,
      shelf_life_months: lifeUnit === "MONTHS" ? lifeValue || null : lifeUnit === "YEARS" ? lifeValue * 12 || null : null,
      shelf_life_value: lifeValue || null,
      shelf_life_unit: lifeUnit,
      shelf_life_text: lifeValue > 0 ? shelfLifeLabel(lifeValue, lifeUnit) : null,
      default_date_stamp_mode: dateStampMode(input.default_date_stamp_mode),
      usage_tolerance_pct: Number(input.usage_tolerance_pct) >= 0 ? Number(input.usage_tolerance_pct) : 5,
      specific_gravity: Number(input.specific_gravity) > 0 ? Number(input.specific_gravity) : 1,
      tare_weight_g: Number(input.tare_weight_g) || 0,
      image_urls: cleanUrls,
      image_captions: cleanCaptions,
      image_url: cleanUrls[0] || null,
      image_storage_path: cleanUrls[0] ? (fnbOperationsStoragePath(cleanUrls[0]) || null) : null,
      updated_at: new Date().toISOString(),
      updated_by_name: ctx.displayActorName,
      requires_expiry_tracking: Boolean(input.requires_expiry_tracking),
      alias_codes: aliases,
      track_front_display_daily: input.id ? Boolean(input.track_front_display_daily) : autoFront || Boolean(input.track_front_display_daily),
      backroom_count_schedule: schedule,
      backroom_count_weekdays: (input.backroom_count_weekdays ?? []).map(Number).filter((day) => day >= 0 && day <= 6),
      display_shelf_life_days: input.item_category === "BAKERY_FROZEN" ? Math.max(1, Number(input.display_shelf_life_days) || 4) : (Number(input.display_shelf_life_days) || null),
      display_sub_group: FNB_DISPLAY_SUB_GROUPS.some((group) => group.code === input.display_sub_group) ? input.display_sub_group : null,
      display_walk_order: Number(input.display_walk_order) || FNB_DISPLAY_SUB_GROUPS.find((group) => group.code === input.display_sub_group)?.walk || 100,
      is_catch_weight_produce: input.is_catch_weight_produce === true,
      piece_uom_label: (input.piece_uom_label || "ลูก").trim() || "ลูก",
      avg_gross_grams_per_piece: Number(input.avg_gross_grams_per_piece) > 0 ? Number(input.avg_gross_grams_per_piece) : 110,
      prep_yield_pct: Number(input.prep_yield_pct) > 0 ? Number(input.prep_yield_pct) : 80,
      is_active: input.id ? keepActive : true,
    };
    const table = schemaAdmin().schema("fnb").from("items");
    const saved = input.id
      ? await table.update(payload).eq("id", input.id)
      : await table.insert({ ...payload, moving_avg_cost_per_recipe_unit: 0, created_by_name: ctx.displayActorName });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกวัตถุดิบไม่สำเร็จ");
    const nextPaths = new Set(cleanUrls.map((url) => fnbOperationsStoragePath(url)).filter(Boolean));
    const removed = previousPaths.filter((path) => !nextPaths.has(path));
    if (removed.length > 0) {
      try {
        await schemaAdmin().storage.from("fnb_operations").remove(removed);
      } catch {
        // ลบไฟล์เก่าไม่สำเร็จไม่ย้อนการบันทึกวัตถุดิบ
      }
    }
    const image_preview_urls = await Promise.all(cleanUrls.map((url) => signFnbOperationsPhoto(url)));
    if (input.id) await syncBaseAndLadderUomConversions(input.id, payload.count_uom, payload.recipe_per_count_uom);
    return result({ ok: true, image_urls: cleanUrls, image_preview_urls, image_captions: cleanCaptions });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกวัตถุดิบไม่สำเร็จ");
  }
}

export async function saveFnbVendorPackAction(input: {
  id?: string;
  item_id: string;
  vendor_name: string;
  pack_label: string;
  purchase_uom: string;
  recipe_qty_per_pack: number;
  unit_price: number;
  vat_mode: string;
  moq_qty: number;
  under_moq_surcharge_thb: number;
  is_local_urgent_pack: boolean;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!canActorViewCost(ctx)) return result({ ok: false }, "ไม่มีสิทธิ์เข้าถึงข้อมูลราคาต้นทุน");
    const payload = {
      item_id: input.item_id,
      vendor_name: input.vendor_name.trim(),
      pack_label: input.pack_label.trim() || "มาตรฐาน",
      purchase_uom: input.purchase_uom.trim() || "ชิ้น",
      recipe_qty_per_pack: Number(input.recipe_qty_per_pack) || 1,
      unit_price: Number(input.unit_price) || 0,
      vat_mode: input.vat_mode,
      moq_qty: Number(input.moq_qty) || 0,
      under_moq_surcharge_thb: Number(input.under_moq_surcharge_thb) || 0,
      is_local_urgent_pack: Boolean(input.is_local_urgent_pack),
      is_preferred: !input.is_local_urgent_pack,
      is_active: true,
    };
    const table = schemaAdmin().schema("fnb").from("item_vendor_packs");
    const saved = input.id
      ? await table.update(payload).eq("id", input.id)
      : await table.insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกแหล่งซื้อไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกแหล่งซื้อไม่สำเร็จ");
  }
}

export async function uploadFnbItemPhotoAction(formData: FormData): Promise<FnbActionResult<{ url: string; previewUrl: string }>> {
  try {
    await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer"]);
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return result({ url: "", previewUrl: "" }, "ไม่พบรูปตัวอย่าง");
    const brand = text(formData.get("brand_code")).replace(/[^A-Za-z0-9]/g, "") || "BRAND";
    const code = text(formData.get("short_code")).replace(/[^A-Za-z0-9]/g, "").slice(0, 24) || "ITEM";
    const index = Math.max(0, Math.trunc(Number(formData.get("index")) || 0));
    const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    const path = `items/${brand}/${code}-${Date.now()}-${index}.${ext}`;
    const uploaded = await schemaAdmin().storage.from("fnb_operations").upload(path, Buffer.from(await file.arrayBuffer()), {
      contentType: file.type || "image/jpeg",
      upsert: false,
    });
    if (uploaded.error) return result({ url: "", previewUrl: "" }, uploaded.error.message || "อัปโหลดรูปไม่สำเร็จ");
    const publicUrl = schemaAdmin().storage.from("fnb_operations").getPublicUrl(path).data.publicUrl;
    return result({ url: publicUrl, previewUrl: await signFnbOperationsPhoto(publicUrl) });
  } catch (error) {
    return caught({ url: "", previewUrl: "" }, error, "อัปโหลดรูปไม่สำเร็จ");
  }
}

export async function previewFnbPriceExcelAction(formData: FormData): Promise<FnbActionResult<FnbExcelPriceRow[]>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!canActorViewCost(ctx)) return result([], "ไม่มีสิทธิ์เข้าถึงข้อมูลราคาต้นทุน");
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return result([], "ไม่พบไฟล์ Excel");
    const brandScope = text(formData.get("brand_scope")) === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
    const listed = await schemaAdmin().schema("fnb").from("items").select("external_code,short_code,alias_codes").eq("brand_scope", brandScope).limit(1000);
    if (listed.error) return fail([], listed.error, "อ่านรหัสวัตถุดิบไม่สำเร็จ");
    const known = new Set(
      asRows(listed.data).flatMap((row) => [text(row.external_code), text(row.short_code), ...(Array.isArray(row.alias_codes) ? row.alias_codes.map((code) => text(code)) : [])].filter(Boolean).map((code) => code.toUpperCase())),
    );
    return result(parseLuckyCupPriceWorkbook(await file.arrayBuffer(), known));
  } catch (error) {
    return caught([], error, "อ่านไฟล์ราคาไม่สำเร็จ");
  }
}

export async function commitFnbPriceExcelAction(rows: FnbExcelPriceRow[], brandScope: "LUCKY_CUP" | "CHATORN" = "LUCKY_CUP"): Promise<FnbActionResult<{ saved: number }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!canActorViewCost(ctx)) return result({ saved: 0 }, "ไม่มีสิทธิ์เข้าถึงข้อมูลราคาต้นทุน");
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("items").select("id,external_code,short_code,alias_codes").eq("brand_scope", brandScope).limit(1000);
    if (listed.error) return fail({ saved: 0 }, listed.error, "อ่านวัตถุดิบไม่สำเร็จ");
    const byCode = new Map<string, string>();
    for (const row of asRows(listed.data)) {
      if (text(row.external_code)) byCode.set(text(row.external_code).toUpperCase(), text(row.id));
      if (text(row.short_code)) byCode.set(text(row.short_code).toUpperCase(), text(row.id));
      for (const alias of Array.isArray(row.alias_codes) ? row.alias_codes : []) byCode.set(text(alias).toUpperCase(), text(row.id));
    }
    let saved = 0;
    for (const row of rows) {
      const code = row.external_code.trim().toUpperCase();
      const existing = byCode.get(code);
      const written = existing
        ? await db.from("items").update({ reference_purchase_price: row.unit_price, external_code: code }).eq("id", existing)
        : await db.from("items").insert({
            short_code: code.slice(0, 32),
            external_code: code,
            brand_scope: brandScope,
            item_category: "RAW_MATERIAL",
            name_th: row.name_th || code,
            recipe_uom: "g",
            count_uom: "ถุง",
            recipe_per_count_uom: 1,
            default_purchase_uom: "ถุง",
            recipe_per_purchase_uom: 1,
            specific_gravity: 1,
            tare_weight_g: 0,
            reference_purchase_price: row.unit_price,
            default_vat_mode: "EX_VAT",
            is_front_back_checked: false,
            is_active: true,
          });
      if (written.error) return fail({ saved }, written.error, "บันทึกราคาจาก Excel ไม่สำเร็จ");
      saved += 1;
    }
    return result({ saved });
  } catch (error) {
    return caught({ saved: 0 }, error, "บันทึกราคาจาก Excel ไม่สำเร็จ");
  }
}

function cleanLuckyItemName(name: string): string {
  return name.replace(/LUCKY\s+/g, "").replace(/\(Lucky\)/g, "").replace(/\s{2,}/g, " ").trim();
}

const STARTER_COLUMNS = "id,short_code,name_th,item_category,count_uom,default_purchase_uom,recipe_uom,base_uom_label,recipe_per_count_uom,recipe_per_purchase_uom,has_carton_uom,packs_per_carton,carton_uom_label,default_vat_mode,requires_expiry_tracking,shelf_life_value,shelf_life_unit,shelf_life_months,shelf_life_text,default_date_stamp_mode,backroom_count_schedule,backroom_count_weekdays,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,prep_yield_pct,usage_tolerance_pct,specific_gravity,tare_weight_g,allow_direct_front_receive,brand_scope";

async function pagedItemRows(columns: string, brand: string, activeOnly: boolean) {
  const rows: Record<string, unknown>[] = [];
  for (let page = 0; page < 8; page += 1) {
    let query = schemaAdmin().schema("fnb").from("items").select(columns).eq("brand_scope", brand);
    if (activeOnly) query = query.eq("is_active", true);
    const loaded = await query.range(page * 1000, page * 1000 + 999);
    if (loaded.error) return { rows, error: loaded.error.message || "อ่านวัตถุดิบไม่สำเร็จ" };
    const chunk = asRows(loaded.data);
    rows.push(...chunk);
    if (chunk.length < 1000) break;
  }
  return { rows, error: null as string | null };
}

export async function listCopyableStarterItemsAction(targetBrand: "LUCKY_CUP" | "CHATORN"): Promise<FnbActionResult<{ id: string; short_code: string; name_th: string; clean_name_th: string; item_category: string; count_uom: string; default_purchase_uom: string; recipe_uom: string; base_uom_label: string }[]>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!(isFnbExecutive(ctx, "LUCKY_CUP") && isFnbExecutive(ctx, "CHATORN"))) return result([], "เฉพาะผู้บริหารคัดลอกวัตถุดิบข้ามแบรนด์ได้");
    const sourceBrand = targetBrand === "CHATORN" ? "LUCKY_CUP" : "CHATORN";
    const [source, target] = await Promise.all([
      pagedItemRows("id,short_code,name_th,item_category,count_uom,default_purchase_uom,recipe_uom,base_uom_label", sourceBrand, true),
      pagedItemRows("short_code", targetBrand, false),
    ]);
    if (source.error || target.error) return result([], source.error || target.error || "อ่านวัตถุดิบไม่สำเร็จ");
    const owned = new Set(target.rows.map((row) => text(row.short_code).toUpperCase()));
    const data = source.rows
      .filter((row) => !["MERCHANDISE", "BAKERY_FROZEN"].includes(text(row.item_category)))
      .filter((row) => !owned.has(text(row.short_code).toUpperCase()))
      .map((row) => ({
        id: text(row.id),
        short_code: text(row.short_code),
        name_th: text(row.name_th),
        clean_name_th: cleanLuckyItemName(text(row.name_th)),
        item_category: text(row.item_category),
        count_uom: text(row.count_uom),
        default_purchase_uom: text(row.default_purchase_uom),
        recipe_uom: text(row.recipe_uom),
        base_uom_label: text(row.base_uom_label),
      }));
    return result(data);
  } catch (error) {
    return caught([], error, "อ่านวัตถุดิบต้นแบบไม่สำเร็จ");
  }
}

export async function copySelectedItemsToBrandAction(input: { targetBrand: "LUCKY_CUP" | "CHATORN"; itemIds: string[] }): Promise<FnbActionResult<{ copied: number; skipped: number }>> {
  const empty = { copied: 0, skipped: 0 };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!(isFnbExecutive(ctx, "LUCKY_CUP") && isFnbExecutive(ctx, "CHATORN"))) return result(empty, "เฉพาะผู้บริหารคัดลอกวัตถุดิบข้ามแบรนด์ได้");
    const ids = [...new Set(input.itemIds.map((id) => id.trim()).filter(Boolean))];
    if (ids.length === 0) return result(empty, "ยังไม่ได้เลือกรายการ");
    const target = await pagedItemRows("short_code", input.targetBrand, false);
    if (target.error) return result(empty, target.error);
    const owned = new Set(target.rows.map((row) => text(row.short_code).toUpperCase()));
    const db = schemaAdmin().schema("fnb");
    let copied = 0;
    let skipped = 0;
    for (let index = 0; index < ids.length; index += 100) {
      const loaded = await db.from("items").select(STARTER_COLUMNS).in("id", ids.slice(index, index + 100));
      if (loaded.error) return fail({ copied, skipped }, loaded.error, "อ่านวัตถุดิบต้นทางไม่สำเร็จ");
      for (const row of asRows(loaded.data)) {
        const code = text(row.short_code).toUpperCase();
        if (!code || text(row.brand_scope) === input.targetBrand || owned.has(code)) {
          skipped += 1;
          continue;
        }
        const life = num(row.shelf_life_value);
        const months = num(row.shelf_life_months);
        const uomPair = normalizePersistedUomPair(
          text(row.count_uom),
          num(row.recipe_per_count_uom),
          text(row.default_purchase_uom),
          num(row.recipe_per_purchase_uom),
          row.is_catch_weight_produce === true,
        );
        const inserted = await db.from("items").insert({
          short_code: code.slice(0, 32),
          item_category: text(row.item_category) || "RAW_MATERIAL",
          name_th: cleanLuckyItemName(text(row.name_th)) || code,
          recipe_uom: text(row.recipe_uom) || "g",
          base_uom_label: text(row.base_uom_label) || "g",
          count_uom: uomPair.count_uom,
          recipe_per_count_uom: uomPair.recipe_per_count_uom,
          default_purchase_uom: uomPair.default_purchase_uom,
          recipe_per_purchase_uom: uomPair.recipe_per_purchase_uom,
          has_carton_uom: row.has_carton_uom === true,
          packs_per_carton: num(row.packs_per_carton) > 0 ? num(row.packs_per_carton) : null,
          carton_uom_label: text(row.carton_uom_label) || null,
          default_vat_mode: text(row.default_vat_mode) || "EX_VAT",
          requires_expiry_tracking: row.requires_expiry_tracking !== false,
          shelf_life_value: life > 0 ? life : null,
          shelf_life_unit: text(row.shelf_life_unit) || null,
          shelf_life_months: months > 0 ? months : null,
          shelf_life_text: text(row.shelf_life_text) || null,
          default_date_stamp_mode: text(row.default_date_stamp_mode) || null,
          backroom_count_schedule: text(row.backroom_count_schedule) || "WEEKLY_2X",
          backroom_count_weekdays: Array.isArray(row.backroom_count_weekdays) ? row.backroom_count_weekdays : [],
          is_catch_weight_produce: row.is_catch_weight_produce === true,
          piece_uom_label: text(row.piece_uom_label) || null,
          avg_gross_grams_per_piece: num(row.avg_gross_grams_per_piece) || null,
          prep_yield_pct: num(row.prep_yield_pct) || null,
          usage_tolerance_pct: num(row.usage_tolerance_pct) || null,
          specific_gravity: num(row.specific_gravity) || 1,
          tare_weight_g: num(row.tare_weight_g) || 0,
          allow_direct_front_receive: row.allow_direct_front_receive === true,
          brand_scope: input.targetBrand,
          reference_purchase_price: 0,
          moving_avg_cost_per_recipe_unit: 0,
          image_urls: [],
          image_url: null,
          image_storage_path: null,
          external_code: null,
          is_active: true,
          approval_status: "APPROVED",
        });
        if (inserted.error) return fail({ copied, skipped }, inserted.error, "คัดลอกวัตถุดิบไม่สำเร็จ");
        owned.add(code);
        copied += 1;
      }
    }
    return result({ copied, skipped });
  } catch (error) {
    return caught(empty, error, "คัดลอกวัตถุดิบไม่สำเร็จ");
  }
}

async function countItemRows(table: string, itemId: string): Promise<number> {
  const listed = await schemaAdmin().schema("fnb").from(table).select("id").eq("item_id", itemId).limit(500);
  if (listed.error) return 0;
  return asRows(listed.data).length;
}

async function itemLifecycle(itemId: string) {
  const db = schemaAdmin().schema("fnb");
  const item = asRows((await db.from("items").select("id,short_code,name_th,count_uom,recipe_per_count_uom,image_urls,image_url,image_storage_path").eq("id", itemId).limit(1)).data)[0];
  const per = num(item?.recipe_per_count_uom) || 1;
  const uom = text(item?.count_uom) || "หน่วย";
  const ledger = asRows((await db.from("stock_ledger").select("branch_code,qty_delta").eq("item_id", itemId).limit(8000)).data);
  const byBranch = new Map<string, number>();
  for (const row of ledger) {
    const branch = text(row.branch_code) || "—";
    byBranch.set(branch, (byBranch.get(branch) ?? 0) + num(row.qty_delta));
  }
  const branchBalances = [...byBranch.entries()].map(([branchCode, recipe]) => ({ branchCode, qty: Math.round((recipe / per) * 1000) / 1000, uom })).filter((row) => Math.abs(row.qty) > 0.001);
  const bom = asRows((await db.from("menu_bom_lines").select("menu_id").eq("item_id", itemId).limit(300)).data);
  const menuIds = new Set(bom.map((row) => text(row.menu_id)).filter(Boolean));
  const menus = asRows((await db.from("menus").select("id,menu_name_th,is_active").eq("is_active", true).limit(800)).data);
  const activeMenus = [...new Set(menus.filter((row) => menuIds.has(text(row.id))).map((row) => text(row.menu_name_th)).filter(Boolean))];
  const baseLines = asRows((await db.from("prep_base_lines").select("base_code").eq("item_id", itemId).limit(200)).data);
  const baseCodes = new Set(baseLines.map((row) => text(row.base_code)).filter(Boolean));
  const bases = asRows((await db.from("prep_bases").select("base_code,base_name_th,is_active").limit(200)).data);
  const activeBases = [...new Set(bases.filter((row) => row.is_active !== false && baseCodes.has(text(row.base_code))).map((row) => text(row.base_name_th) || text(row.base_code)).filter(Boolean))];
  const tables = ["stock_ledger", "goods_receipt_lines", "item_expiry_lots", "inventory_expiry_lots", "item_write_offs", "branch_stock_requests", "inter_branch_transfer_lines", "internal_zone_transfers", "bar_wip_batches"];
  let ledgerTxCount = 0;
  for (const table of tables) ledgerTxCount += await countItemRows(table, itemId);
  return { item, branchBalances, activeMenus, activeBases, ledgerTxCount, canHardDelete: branchBalances.length === 0 && activeMenus.length === 0 && activeBases.length === 0 && ledgerTxCount === 0 };
}

export async function inspectFnbItemLifecycleImpactAction(itemId: string): Promise<FnbActionResult<{ branchBalances: { branchCode: string; qty: number; uom: string }[]; activeMenus: string[]; activeBases: string[]; ledgerTxCount: number; canHardDelete: boolean }>> {
  const empty = { branchBalances: [], activeMenus: [], activeBases: [], ledgerTxCount: 0, canHardDelete: false };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result(empty, "เฉพาะผู้บริหารดำเนินการระงับหรือลบวัตถุดิบได้");
    if (!itemId) return result(empty, "ไม่พบวัตถุดิบ");
    const impact = await itemLifecycle(itemId);
    if (!impact.item) return result(empty, "ไม่พบวัตถุดิบ");
    return result({ branchBalances: impact.branchBalances, activeMenus: impact.activeMenus, activeBases: impact.activeBases, ledgerTxCount: impact.ledgerTxCount, canHardDelete: impact.canHardDelete });
  } catch (error) {
    return caught(empty, error, "ตรวจความเชื่อมโยงวัตถุดิบไม่สำเร็จ");
  }
}

export async function setFnbItemActiveStatusAction(input: { itemId: string; isActive: boolean; reason?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารดำเนินการระงับหรือลบวัตถุดิบได้");
    const saved = await schemaAdmin().schema("fnb").from("items").update({
      is_active: input.isActive,
      archived_at: input.isActive ? null : new Date().toISOString(),
      archive_reason: input.isActive ? null : (input.reason?.trim() || "ระงับการใช้ชั่วคราว (ยังไม่มีจำหน่าย)"),
      updated_at: new Date().toISOString(),
      updated_by_name: ctx.displayActorName,
    }).eq("id", input.itemId);
    if (saved.error) return fail({ ok: false }, saved.error, "เปลี่ยนสถานะวัตถุดิบไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "เปลี่ยนสถานะวัตถุดิบไม่สำเร็จ");
  }
}

export async function deleteFnbItemPermanentlyAction(input: { itemId: string }): Promise<FnbActionResult<{ ok: boolean; blockedReason?: string; suggestArchive?: boolean }>> {
  const blocked = { ok: false, suggestArchive: true };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารดำเนินการระงับหรือลบวัตถุดิบได้");
    const impact = await itemLifecycle(input.itemId);
    if (!impact.item) return result({ ok: false }, "ไม่พบวัตถุดิบ");
    const stock = impact.branchBalances[0];
    if (stock) {
      const qty = Math.abs(stock.qty).toLocaleString("th-TH", { maximumFractionDigits: 3 });
      return result({ ...blocked, blockedReason: `ลบไม่ได้: ยังมียอดสต็อกคงเหลือที่ ${stock.branchCode} (${qty} ${stock.uom}) — กรุณาปรับสต็อกเป็น 0 ก่อน หรือใช้ปุ่ม 'ระงับการใช้ชั่วคราว'` });
    }
    if (impact.activeMenus.length > 0 || impact.activeBases.length > 0) {
      const names = [...impact.activeMenus, ...impact.activeBases.map((name) => `เบส ${name}`)].join(", ");
      return result({ ...blocked, blockedReason: `ลบไม่ได้: ยังผูกอยู่ในสูตรชง ${names} — ถอดออกจากสูตรก่อน หรือระงับการใช้ชั่วคราว` });
    }
    if (impact.ledgerTxCount > 0) {
      return result({ ...blocked, blockedReason: `ลบถาวรไม่ได้: เคยมีประวัติเคลื่อนไหวในสมุดบัญชีคลัง ${impact.ledgerTxCount} รายการ แม้ยอดปัจจุบันเป็น 0 แล้ว แนะนำให้กดระงับเก็บเข้ากรุแทน` });
    }
    const db = schemaAdmin().schema("fnb");
    for (const [table, column] of [["zone_stock_counts", "counted_qty"], ["blind_stock_count_lines", "counted_recipe_qty"], ["daily_shelf_checks", "actual_closing_front_qty"]] as const) {
      const listed = await db.from(table).select(`id,${column}`).eq("item_id", input.itemId).limit(400);
      if (listed.error) continue;
      for (const row of asRows(listed.data)) {
        if (Math.abs(num(row[column])) > 0.001) continue;
        await db.from(table).delete().eq("id", text(row.id));
      }
    }
    const removed = await db.from("items").delete().eq("id", input.itemId);
    if (removed.error) return result({ ...blocked, blockedReason: removed.error.message || "ลบวัตถุดิบไม่สำเร็จ เพราะยังมีข้อมูลเชื่อมอยู่ แนะนำให้ระงับการใช้ชั่วคราว" });
    const paths = previousCatalogPaths(impact.item);
    if (paths.length > 0) {
      try { await schemaAdmin().storage.from("fnb_operations").remove(paths); } catch { /* ลบรูปไม่ย้อนการลบแถว */ }
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false, suggestArchive: true }, error, "ลบวัตถุดิบไม่สำเร็จ");
  }
}

export async function toggleDirectFrontReceiveAction(itemId: string, allow: boolean): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    const allowed = isFnbExecutive(ctx) || ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    if (!allowed) return result({ ok: false }, "เฉพาะผู้จัดการหรือผู้บริหารเปิดรับเข้าหน้าบาร์ได้");
    const saved = await schemaAdmin().schema("fnb").from("items").update({ allow_direct_front_receive: allow }).eq("id", itemId);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกสิทธิ์รับเข้าหน้าบาร์ไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกสิทธิ์รับเข้าหน้าบาร์ไม่สำเร็จ");
  }
}
