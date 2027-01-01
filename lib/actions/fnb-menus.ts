"use server";

import { revalidatePath } from "next/cache";
import { uploadFnbMenuMediaJpeg } from "@/lib/fnb/menu-media-jpeg";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult, FnbBomCatalogItem, FnbBomVarianceRow, FnbMenuBomLineRow, FnbMenuPhotoVisibility, FnbMenuRow, FnbPosCategoryOption, FnbPrepBaseCost, FnbPrepBaseRow } from "@/types/fnb";

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : [];
}

function albumOf(urlsValue: unknown, captionsValue: unknown, visValue: unknown): {
  urls: string[];
  captions: string[];
  visibilities: FnbMenuPhotoVisibility[];
} {
  const urlsRaw = Array.isArray(urlsValue) ? urlsValue.map((item) => text(item)) : [];
  const captionsRaw = Array.isArray(captionsValue) ? captionsValue.map((item) => text(item)) : [];
  const visRaw = Array.isArray(visValue) ? visValue.map((item) => text(item)) : [];
  const urls: string[] = [];
  const captions: string[] = [];
  const visibilities: FnbMenuPhotoVisibility[] = [];
  urlsRaw.forEach((url, index) => {
    if (!url) return;
    urls.push(url);
    captions.push(captionsRaw[index] ?? "");
    visibilities.push(visRaw[index] === "INTERNAL_SOP" ? "INTERNAL_SOP" : "PUBLIC_CUSTOMER");
  });
  return { urls, captions, visibilities };
}

function cupRank(size: string): number {
  if (size === "R") return 1;
  if (size === "L") return 2;
  if (size === "16A") return 3;
  if (size === "SINGLE") return 4;
  return 9;
}

function effectiveRecipeUnitCost(row: Record<string, unknown>): number {
  const moving = num(row.moving_avg_cost_per_recipe_unit);
  if (moving > 0) return moving;
  const refPrice = num(row.reference_purchase_price);
  const denom = num(row.recipe_per_purchase_uom) || num(row.recipe_per_count_uom);
  if (!(refPrice > 0 && denom > 0)) return 0;
  const exVat = text(row.default_vat_mode).toUpperCase() === "INC_VAT" ? refPrice / 1.07 : refPrice;
  return exVat / denom;
}

export async function listFnbMenusAction(): Promise<FnbActionResult<{ bases: FnbPrepBaseRow[]; menus: FnbMenuRow[]; lines: FnbMenuBomLineRow[]; catalog: FnbBomCatalogItem[]; prepCosts: FnbPrepBaseCost[]; posCategories: FnbPosCategoryOption[]; brandMenuPosterUrlsByBrand: Record<string, string[]> }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal", "own_branch_menu_sales"]);
    const canCost = isFnbExecutive(ctx);
    const db = schemaAdmin().schema("fnb");
    const [bases, menus, lines, items, prepLines, categories, policies] = await Promise.all([
      db.from("prep_bases").select("*").order("base_code", { ascending: true }).limit(50),
      db.from("menus").select("*").order("menu_code", { ascending: true }).limit(400),
      db.from("menu_bom_lines").select("*").limit(4000),
      db.from("items").select("id,short_code,name_th,recipe_uom,base_uom_label,count_uom,moving_avg_cost_per_recipe_unit,reference_purchase_price,recipe_per_purchase_uom,recipe_per_count_uom,default_vat_mode,brand_scope,is_active,item_category,is_provisional_hidden").eq("is_active", true).limit(800),
      db.from("prep_base_lines").select("brand_code,base_code,item_id,input_recipe_qty,is_active").limit(400),
      db.from("pos_slip_categories").select("brand_code,pos_cat_code,display_name_th,slip_header_text,sort_order,category_group_type,is_active,poster_image_urls,poster_captions,line_search_keywords").eq("is_active", true).order("sort_order", { ascending: true }).limit(60),
      db.from("store_ops_policies").select("brand_code,brand_menu_poster_urls").limit(10),
    ]);
    const categoryRows = categories.error
      ? await db.from("pos_slip_categories").select("brand_code,pos_cat_code,display_name_th,slip_header_text,sort_order,category_group_type,is_active").eq("is_active", true).order("sort_order", { ascending: true }).limit(60)
      : categories;
    const empty = { bases: [] as FnbPrepBaseRow[], menus: [] as FnbMenuRow[], lines: [] as FnbMenuBomLineRow[], catalog: [] as FnbBomCatalogItem[], prepCosts: [] as FnbPrepBaseCost[], posCategories: [] as FnbPosCategoryOption[], brandMenuPosterUrlsByBrand: {} as Record<string, string[]> };
    const brandMenuPosterUrlsByBrand: Record<string, string[]> = {};
    if (!policies.error) {
      for (const row of asRows(policies.data)) {
        brandMenuPosterUrlsByBrand[text(row.brand_code)] = textList(row.brand_menu_poster_urls).filter((url) => url.startsWith("https://")).slice(0, 4);
      }
    }
    if (bases.error) return fail(empty, bases.error, "อ่านเบสไม่สำเร็จ");
    if (menus.error) return fail(empty, menus.error, "อ่านเมนูไม่สำเร็จ");
    if (lines.error) return fail(empty, lines.error, "อ่านสูตรไม่สำเร็จ");
    if (categoryRows.error) return fail(empty, categoryRows.error, "อ่านหมวดสลิป POS ไม่สำเร็จ");
    const categoryByKey = new Map(asRows(categoryRows.data).map((row) => [`${text(row.brand_code)}|${text(row.pos_cat_code)}`, row]));
    const itemCost = new Map(asRows(items.data).map((row) => [text(row.id), effectiveRecipeUnitCost(row)]));
    const yieldMl = new Map(asRows(bases.data).map((row) => [`${text(row.brand_code)}|${text(row.base_code)}`, num(row.yield_qty_ml) || 1]));
    const prepCost = new Map<string, number>();
    const prepBaseItems = new Map<string, string[]>();
    for (const row of asRows(prepLines.data)) {
      const key = `${text(row.brand_code)}|${text(row.base_code)}`;
      const batch = (itemCost.get(text(row.item_id)) ?? 0) * num(row.input_recipe_qty);
      prepCost.set(key, (prepCost.get(key) ?? 0) + batch);
      if (row.is_active === false || !(num(row.input_recipe_qty) > 0) || !text(row.item_id)) continue;
      const current = prepBaseItems.get(key) ?? [];
      if (!current.includes(text(row.item_id))) current.push(text(row.item_id));
      prepBaseItems.set(key, current);
    }
    const mappedLines = asRows(lines.data).map((row) => ({
      id: text(row.id),
      menu_id: text(row.menu_id),
      component_type: text(row.component_type),
      item_id: row.item_id == null ? null : text(row.item_id),
      prep_base_code: row.prep_base_code == null ? null : text(row.prep_base_code),
      usage_qty: num(row.usage_qty),
      usage_uom: text(row.component_type) === "UTILITY" ? "ml" : text(row.usage_uom),
      utility_code: row.utility_code == null ? null : text(row.utility_code),
      note: row.note == null ? null : text(row.note),
      line_tolerance_pct: num(row.line_tolerance_pct) || 5,
      is_user_customized: row.is_user_customized === true,
      is_packaging: row.is_packaging === true,
    }));
    return result({
      bases: asRows(bases.data).map((row) => ({
        base_code: text(row.base_code),
        brand_code: text(row.brand_code),
        base_name_th: text(row.base_name_th),
        yield_qty_ml: num(row.yield_qty_ml),
        shelf_life_hours: row.shelf_life_hours == null ? null : num(row.shelf_life_hours),
        is_active: row.is_active !== false,
        archive_reason: text(row.archive_reason),
        availability_mode: text(row.availability_mode) || "AVAILABLE",
        shortage_pause_note: text(row.shortage_pause_note),
        notes: text(row.notes) || null,
        sop_image_urls: albumOf(row.sop_image_urls, row.sop_image_captions, []).urls,
        sop_image_captions: albumOf(row.sop_image_urls, row.sop_image_captions, []).captions,
      })),
      menus: asRows(menus.data).filter((row) => row.is_provisional_hidden !== true).map((row) => {
        const category = categoryByKey.get(`${text(row.brand_code)}|${text(row.pos_cat_code)}`);
        const menuLines = mappedLines.filter((line) => line.menu_id === text(row.id) && line.usage_qty > 0 && line.component_type !== "UTILITY");
        const missingIds = new Set<string>();
        if (canCost) {
          for (const line of menuLines) {
            if (line.component_type === "RAW_ITEM") {
              if (!line.item_id || !((itemCost.get(line.item_id) ?? 0) > 0)) missingIds.add(line.item_id || line.id);
            } else if (line.component_type === "PREP_BASE") {
              const bItems = prepBaseItems.get(`${text(row.brand_code)}|${line.prep_base_code}`) ?? [];
              if (bItems.length === 0) missingIds.add(`base:${line.prep_base_code}`);
              else {
                for (const bi of bItems) {
                  if (!((itemCost.get(bi) ?? 0) > 0)) missingIds.add(bi);
                }
              }
            }
          }
        }
        return {
        id: text(row.id),
        brand_code: text(row.brand_code),
        menu_code: text(row.menu_code),
        menu_name_th: text(row.menu_name_th),
        cup_size: text(row.cup_size),
        temperature: text(row.temperature),
        retail_price: num(row.retail_price),
        lineman_price: row.lineman_price == null || row.lineman_price === "" ? null : num(row.lineman_price),
        grab_price: row.grab_price == null || row.grab_price === "" ? null : num(row.grab_price),
        menu_category: text(row.menu_category) || "ไม่ระบุหมวด",
        is_active: row.is_active !== false,
        archive_reason: text(row.archive_reason),
        archived_at: row.archived_at == null ? null : text(row.archived_at),
        is_bom_pending: row.is_bom_pending === true,
        is_auto_discovered: row.is_auto_discovered === true,
        pos_cat_code: text(row.pos_cat_code),
        pos_cat_sort: category ? num(category.sort_order) : 999,
        pos_cat_label: category ? text(category.display_name_th) : (text(row.menu_category) || "ไม่ระบุหมวด"),
        linked_item_id: row.linked_item_id == null ? null : text(row.linked_item_id),
        image_urls: albumOf(row.image_urls, row.image_captions, row.image_visibilities).urls,
        image_captions: albumOf(row.image_urls, row.image_captions, row.image_visibilities).captions,
        image_visibilities: albumOf(row.image_urls, row.image_captions, row.image_visibilities).visibilities,
        brewing_steps_th: text(row.brewing_steps_th) || null,
        line_search_keywords: textList(row.line_search_keywords),
        pos_aliases: textList(row.pos_aliases),
        theoretical_cost_thb: canCost ? mappedLines.filter((line) => line.menu_id === text(row.id)).reduce((sum, line) => {
          if (line.component_type === "UTILITY") return sum;
          if (line.component_type === "PREP_BASE") {
            const key = `${text(row.brand_code)}|${line.prep_base_code}`;
            const perMl = (prepCost.get(key) ?? 0) / (yieldMl.get(key) || 1);
            return sum + line.usage_qty * perMl;
          }
          return sum + line.usage_qty * (itemCost.get(line.item_id || "") ?? 0);
        }, 0) : null,
        missing_cost_items_count: canCost ? missingIds.size : 0,
        };
      }).sort((left, right) => (left.pos_cat_sort ?? 999) - (right.pos_cat_sort ?? 999) || left.menu_name_th.localeCompare(right.menu_name_th, "th") || cupRank(left.cup_size) - cupRank(right.cup_size)),
      lines: mappedLines,
      catalog: asRows(items.data).filter((row) => row.is_provisional_hidden !== true && ["RAW_MATERIAL", "ICE_CREAM", "CONE", "PACKAGING"].includes(text(row.item_category))).map((row) => ({
        id: text(row.id),
        short_code: text(row.short_code),
        name_th: text(row.name_th),
        recipe_uom: text(row.recipe_uom) === "pcs" && text(row.base_uom_label) ? text(row.base_uom_label) : text(row.recipe_uom),
        count_uom: text(row.count_uom),
        unit_cost: canCost ? effectiveRecipeUnitCost(row) : 0,
        item_category: text(row.item_category),
        brand_scope: text(row.brand_scope),
      })).sort((left, right) => left.short_code.localeCompare(right.short_code, "en") || left.name_th.localeCompare(right.name_th, "th")),
      prepCosts: canCost ? [...prepCost.entries()].map(([key, batch]) => ({
        base_code: key.split("|")[1] || "",
        cost_per_ml: batch / (yieldMl.get(key) || 1),
      })) : [],
      posCategories: asRows(categoryRows.data).map((row) => ({
        code: text(row.pos_cat_code),
        label: text(row.display_name_th),
        slipHeader: text(row.slip_header_text) || text(row.display_name_th),
        sortOrder: num(row.sort_order),
        groupType: text(row.category_group_type),
        brandCode: text(row.brand_code),
        posterImageUrls: albumOf(row.poster_image_urls, row.poster_captions, []).urls,
        posterCaptions: albumOf(row.poster_image_urls, row.poster_captions, []).captions,
        lineSearchKeywords: textList(row.line_search_keywords),
      })),
      brandMenuPosterUrlsByBrand,
    });
  } catch (error) {
    return caught({ bases: [], menus: [], lines: [], catalog: [], prepCosts: [], posCategories: [], brandMenuPosterUrlsByBrand: {} }, error, "อ่านเมนูไม่สำเร็จ");
  }
}

export async function savePrepBaseAction(input: {
  base_code: string;
  brand_code: string;
  base_name_th: string;
  yield_qty_ml: number;
  shelf_life_hours: number;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารบันทึกเบสถาวรได้");
    if (input.brand_code !== "LUCKY_CUP" && input.brand_code !== "CHATORN") return result({ ok: false }, "เบสต้องสังกัดแบรนด์เดียว");
    const existing = await schemaAdmin().schema("fnb").from("prep_bases").select("base_code").eq("base_code", input.base_code.trim().toUpperCase()).eq("brand_code", input.brand_code).maybeSingle();
    if (existing.error) return fail({ ok: false }, existing.error, "บันทึกเบสไม่สำเร็จ");
    const payload = {
      base_code: input.base_code.trim().toUpperCase(),
      brand_code: input.brand_code,
      base_name_th: input.base_name_th.trim(),
      yield_qty_ml: Number(input.yield_qty_ml) || 0,
      shelf_life_hours: Number(input.shelf_life_hours) || null,
      is_active: true,
    };
    const saved = existing.data
      ? await schemaAdmin().schema("fnb").from("prep_bases").update(payload).eq("base_code", payload.base_code).eq("brand_code", payload.brand_code)
      : await schemaAdmin().schema("fnb").from("prep_bases").insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกเบสไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกเบสไม่สำเร็จ");
  }
}

export async function archivePrepBaseAction(input: { brand_code: string; base_code: string; reason: string }): Promise<FnbActionResult<{ ok: boolean; mode: string }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false, mode: "" }, "เฉพาะผู้บริหารระงับเบสถาวรได้");
    const reason = input.reason.trim();
    if (reason.length < 3) return result({ ok: false, mode: "" }, "กรอกสาเหตุการลบ/ระงับการใช้งาน");
    const code = input.base_code.trim().toUpperCase();
    const db = schemaAdmin().schema("fnb");
    const [bom, wip, logs] = await Promise.all([
      db.from("menu_bom_lines").select("id").eq("prep_base_code", code).limit(1),
      db.from("bar_wip_batches").select("id").eq("prep_base_code", code).limit(1),
      db.from("daily_stage_section_confirmations").select("payload_json").limit(400),
    ]);
    const mentioned = asRows(logs.data).some((row) => JSON.stringify(row.payload_json ?? {}).includes(code));
    const referenced = Boolean((bom.data as unknown[] | null)?.length) || Boolean((wip.data as unknown[] | null)?.length) || mentioned;
    const base = await db.from("prep_bases").select("base_name_th").eq("base_code", code).eq("brand_code", input.brand_code).maybeSingle();
    const name = text((base.data as { base_name_th?: string } | null)?.base_name_th);
    if (referenced) {
      const archived = await db.from("prep_bases").update({
        is_active: false,
        archived_at: new Date().toISOString(),
        archived_by: ctx.userId,
        archive_reason: reason,
      }).eq("base_code", code).eq("brand_code", input.brand_code);
      if (archived.error) return fail({ ok: false, mode: "" }, archived.error, "ระงับเบสไม่สำเร็จ");
      await db.from("master_archive_logs").insert({
        brand_code: input.brand_code,
        target_domain: "PREP_BASE",
        target_code: code,
        target_name: name,
        action_type: "SOFT_ARCHIVED",
        reason,
        referenced_count: 1,
        acted_by: ctx.userId,
        acted_by_name: ctx.displayActorName,
      });
      return result({ ok: true, mode: "SOFT_ARCHIVED" });
    }
    const removed = await db.from("prep_bases").delete().eq("base_code", code).eq("brand_code", input.brand_code);
    if (removed.error) return fail({ ok: false, mode: "" }, removed.error, "ลบเบสไม่สำเร็จ");
    await db.from("master_archive_logs").insert({
      brand_code: input.brand_code,
      target_domain: "PREP_BASE",
      target_code: code,
      target_name: name,
      action_type: "HARD_DELETED",
      reason,
      referenced_count: 0,
      acted_by: ctx.userId,
      acted_by_name: ctx.displayActorName,
    });
    return result({ ok: true, mode: "HARD_DELETED" });
  } catch (error) {
    return caught({ ok: false, mode: "" }, error, "ระงับเบสไม่สำเร็จ");
  }
}

export async function restorePrepBaseAction(input: { brand_code: string; base_code: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารเปิดใช้เบสถาวรได้");
    const restored = await schemaAdmin().schema("fnb").from("prep_bases").update({
      is_active: true,
      archived_at: null,
      archived_by: null,
      archive_reason: null,
    }).eq("base_code", input.base_code).eq("brand_code", input.brand_code);
    if (restored.error) return fail({ ok: false }, restored.error, "เปิดใช้เบสอีกครั้งไม่สำเร็จ");
    await schemaAdmin().schema("fnb").from("master_archive_logs").insert({
      brand_code: input.brand_code,
      target_domain: "PREP_BASE",
      target_code: input.base_code,
      action_type: "REACTIVATED",
      reason: "เปิดใช้งานอีกครั้ง",
      referenced_count: 0,
      acted_by: ctx.userId,
      acted_by_name: ctx.displayActorName,
    });
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "เปิดใช้เบสอีกครั้งไม่สำเร็จ");
  }
}

export async function saveMenuAction(input: {
  id?: string;
  brand_code: string;
  menu_code: string;
  menu_name_th: string;
  cup_size: string;
  temperature: string;
  retail_price: number;
  lineman_price?: number | null;
  grab_price?: number | null;
  pos_cat_code?: string;
  menu_category?: string;
  bom: { component_type: string; item_id: string; prep_base_code: string; usage_qty: number; usage_uom: string; utility_code?: string }[];
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารบันทึกเมนูถาวรได้");
    if (input.brand_code !== "LUCKY_CUP" && input.brand_code !== "CHATORN") return result({ ok: false }, "เมนูต้องสังกัดแบรนด์เดียว");
    const db = schemaAdmin().schema("fnb");
    const payload = {
      brand_code: input.brand_code,
      menu_code: input.menu_code.trim(),
      menu_name_th: input.menu_name_th.trim(),
      cup_size: input.cup_size,
      temperature: input.temperature,
      retail_price: Number(input.retail_price) || 0,
      ...(input.pos_cat_code ? { pos_cat_code: input.pos_cat_code, menu_category: input.menu_category || input.pos_cat_code } : {}),
      ...(input.lineman_price !== undefined ? { lineman_price: input.lineman_price } : {}),
      ...(input.grab_price !== undefined ? { grab_price: input.grab_price } : {}),
      is_active: true,
      updated_by_name: ctx.displayActorName,
    };
    const menuId = input.id || crypto.randomUUID();
    const saved = input.id
      ? await db.from("menus").update(payload).eq("id", input.id)
      : await db.from("menus").insert({ id: menuId, ...payload, created_by_name: ctx.displayActorName });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกเมนูไม่สำเร็จ");
    if (input.id) {
      const cleared = await db.from("menu_bom_lines").delete().eq("menu_id", input.id);
      if (cleared.error) return fail({ ok: false }, cleared.error, "ล้างสูตรเดิมไม่สำเร็จ");
    }
    for (const line of input.bom) {
      if (!line.usage_qty) continue;
      const utility = line.component_type === "UTILITY";
      const inserted = await db.from("menu_bom_lines").insert({
        menu_id: input.id || menuId,
        component_type: line.component_type,
        item_id: utility || line.component_type !== "RAW_ITEM" ? null : (line.item_id || null),
        prep_base_code: line.component_type === "PREP_BASE" ? line.prep_base_code || null : null,
        utility_code: utility ? (line.utility_code || "WATER") : null,
        usage_qty: Number(line.usage_qty) || 0,
        usage_uom: utility ? "ml" : (line.usage_uom || "g"),
        ...(utility ? { is_packaging: false } : {}),
      });
      if (inserted.error) return fail({ ok: false }, inserted.error, "บันทึกสูตรไม่สำเร็จ");
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกเมนูไม่สำเร็จ");
  }
}

export async function updateMenuChannelPricesAction(menuId: string, retailPrice: number, linemanPrice: number | null, grabPrice: number | null): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารแก้ราคาถาวรได้");
    const channel = (value: number | null) => value == null || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100) / 100;
    const saved = await schemaAdmin().schema("fnb").from("menus").update({
      retail_price: Math.round((Number(retailPrice) || 0) * 100) / 100,
      lineman_price: channel(linemanPrice),
      grab_price: channel(grabPrice),
    }).eq("id", menuId);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกราคาช่องทางไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกราคาช่องทางไม่สำเร็จ");
  }
}

function mapFnbMenuRow(row: Record<string, unknown>, category?: Record<string, unknown> | null): FnbMenuRow {
  return {
    id: text(row.id),
    brand_code: text(row.brand_code),
    menu_code: text(row.menu_code),
    menu_name_th: text(row.menu_name_th),
    cup_size: text(row.cup_size),
    temperature: text(row.temperature),
    retail_price: num(row.retail_price),
    lineman_price: row.lineman_price == null || row.lineman_price === "" ? null : num(row.lineman_price),
    grab_price: row.grab_price == null || row.grab_price === "" ? null : num(row.grab_price),
    menu_category: text(row.menu_category) || "เตรียมเปิดขาย",
    is_active: row.is_active !== false,
    archive_reason: text(row.archive_reason),
    archived_at: row.archived_at == null ? null : text(row.archived_at),
    is_bom_pending: row.is_bom_pending === true,
    is_auto_discovered: row.is_auto_discovered === true,
    theoretical_cost_thb: null,
    pos_cat_code: text(row.pos_cat_code),
    pos_cat_sort: category ? num(category.sort_order) : 999,
    pos_cat_label: category ? text(category.display_name_th) : (text(row.menu_category) || "เตรียมเปิดขาย"),
    linked_item_id: row.linked_item_id == null ? null : text(row.linked_item_id),
    image_urls: albumOf(row.image_urls, row.image_captions, row.image_visibilities).urls,
    image_captions: albumOf(row.image_urls, row.image_captions, row.image_visibilities).captions,
    image_visibilities: albumOf(row.image_urls, row.image_captions, row.image_visibilities).visibilities,
    brewing_steps_th: text(row.brewing_steps_th) || null,
    line_search_keywords: textList(row.line_search_keywords),
    pos_aliases: textList(row.pos_aliases),
    missing_cost_items_count: 0,
  };
}

function chatornPosCode(name: string): string {
  if (/ชาไทย|ชาใต้/.test(name)) return "CT_SIGNATURE_TEA";
  if (/ชาเขียว|มัทฉะ/.test(name)) return "CT_GREEN_MATCHA";
  if (/กาแฟ/.test(name)) return "CT_COFFEE";
  if (/นม|โกโก้|ช็อก/.test(name)) return "CT_MILK_COCOA";
  if (/ชาผลไม้|โซดา/.test(name)) return "CT_FRUIT_SODA";
  if (/ปั่น|สมูท/.test(name)) return "CT_FRAPPE_SMOOTHIE";
  if (/ขนม|เบเกอรี่/.test(name)) return "CT_BAKERY_SNACK";
  return "";
}

async function brandItemIndex(brand: string): Promise<{ byId: Map<string, string>; byCode: Map<string, string> }> {
  const byId = new Map<string, string>();
  const byCode = new Map<string, string>();
  const db = schemaAdmin().schema("fnb");
  for (let page = 0; page < 8; page += 1) {
    const loaded = await db.from("items").select("id,short_code").eq("brand_scope", brand).range(page * 1000, page * 1000 + 999);
    const chunk = asRows(loaded.data);
    for (const row of chunk) {
      const id = text(row.id);
      const code = text(row.short_code);
      if (!id || !code) continue;
      byId.set(id, code);
      byCode.set(code, id);
    }
    if (chunk.length < 1000) break;
  }
  return { byId, byCode };
}

function remapPrepBase(code: string, targetBrand: string, owned: Set<string>): string | null {
  if (targetBrand === "CHATORN" && code === "MMK") return owned.has("ML") ? "ML" : null;
  return owned.has(code) ? code : null;
}

async function copyIsolatedBomLines(sourceMenuId: string, targetMenuId: string, targetBrand: string, sourceItems: Map<string, string>, targetItems: Map<string, string>, prepCodes: Set<string>): Promise<boolean> {
  const db = schemaAdmin().schema("fnb");
  const lines = await db.from("menu_bom_lines").select("component_type,item_id,prep_base_code,utility_code,usage_qty,usage_uom,note,is_packaging").eq("menu_id", sourceMenuId).limit(100);
  let pending = false;
  for (const line of asRows(lines.data)) {
    const kind = text(line.component_type);
    if (kind === "UTILITY") {
      const inserted = await db.from("menu_bom_lines").insert({
        menu_id: targetMenuId,
        brand_code: targetBrand,
        component_type: kind,
        item_id: null,
        prep_base_code: null,
        utility_code: text(line.utility_code) || "WATER",
        usage_qty: num(line.usage_qty),
        usage_uom: "ml",
        note: line.note,
        is_packaging: false,
      });
      if (inserted.error) pending = true;
      continue;
    }
    if (kind === "PREP_BASE") {
      const code = remapPrepBase(text(line.prep_base_code), targetBrand, prepCodes);
      if (!code) { pending = true; continue; }
      const inserted = await db.from("menu_bom_lines").insert({
        menu_id: targetMenuId,
        brand_code: targetBrand,
        component_type: kind,
        item_id: null,
        prep_base_code: code,
        utility_code: null,
        usage_qty: num(line.usage_qty),
        usage_uom: text(line.usage_uom) || "ml",
        note: line.note,
        is_packaging: line.is_packaging === true,
      });
      if (inserted.error) pending = true;
      continue;
    }
    if (kind === "RAW_ITEM") {
      const shortCode = sourceItems.get(text(line.item_id));
      const targetItemId = shortCode ? targetItems.get(shortCode) || "" : "";
      if (!targetItemId) { pending = true; continue; }
      const inserted = await db.from("menu_bom_lines").insert({
        menu_id: targetMenuId,
        brand_code: targetBrand,
        component_type: kind,
        item_id: targetItemId,
        prep_base_code: null,
        utility_code: null,
        usage_qty: num(line.usage_qty),
        usage_uom: text(line.usage_uom) || "g",
        note: line.note,
        is_packaging: line.is_packaging === true,
      });
      if (inserted.error) pending = true;
      continue;
    }
    pending = true;
  }
  return pending;
}

export async function copyMenuToChatornAction(menuId: string): Promise<FnbActionResult<{ menu_code: string }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!(isFnbExecutive(ctx, "LUCKY_CUP") && isFnbExecutive(ctx, "CHATORN"))) return result({ menu_code: "" }, "เฉพาะผู้บริหารคัดลอกเมนูข้ามแบรนด์ได้");
    const db = schemaAdmin().schema("fnb");
    const menu = await db.from("menus").select("*").eq("id", menuId).maybeSingle();
    if (menu.error || !menu.data) return fail({ menu_code: "" }, menu.error, "ไม่พบเมนูต้นทาง");
    const source = menu.data as Record<string, unknown>;
    const sourceBrand = text(source.brand_code) || "LUCKY_CUP";
    const code = `${text(source.menu_code)}-CT`;
    const id = crypto.randomUUID();
    const [sourceItems, targetItems, categories, bases] = await Promise.all([
      brandItemIndex(sourceBrand),
      brandItemIndex("CHATORN"),
      db.from("pos_slip_categories").select("pos_cat_code").eq("brand_code", "CHATORN").limit(40),
      db.from("prep_bases").select("base_code").eq("brand_code", "CHATORN").limit(80),
    ]);
    const targetCodes = new Set(asRows(categories.data).map((row) => text(row.pos_cat_code)));
    const sourceCat = text(source.pos_cat_code);
    const mappedCat = targetCodes.has(sourceCat) ? sourceCat : chatornPosCode(text(source.menu_name_th));
    const posCat = mappedCat && targetCodes.has(mappedCat) ? mappedCat : null;
    const copied = await db.from("menus").insert({
      id,
      brand_code: "CHATORN",
      menu_code: code,
      menu_name_th: text(source.menu_name_th),
      cup_size: text(source.cup_size) || "R",
      temperature: text(source.temperature) || "ICE",
      retail_price: num(source.retail_price),
      pos_cat_code: posCat,
      is_active: true,
    });
    if (copied.error) return fail({ menu_code: "" }, copied.error, "คัดลอกเมนูไม่สำเร็จ");
    const brewingSteps = text(source.brewing_steps_th);
    if (brewingSteps) {
      await db.from("menus").update({ brewing_steps_th: brewingSteps }).eq("id", id);
    }
    const pending = await copyIsolatedBomLines(menuId, id, "CHATORN", sourceItems.byId, targetItems.byCode, new Set(asRows(bases.data).map((row) => text(row.base_code))));
    if (pending) await db.from("menus").update({ is_bom_pending: true }).eq("id", id);
    return result({ menu_code: code });
  } catch (error) {
    return caught({ menu_code: "" }, error, "คัดลอกเมนูไม่สำเร็จ");
  }
}

export async function copyBrandStarterAction(fromBrand: string, toBrand: string): Promise<FnbActionResult<{ bases: number; menus: number }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!(isFnbExecutive(ctx, "LUCKY_CUP") && isFnbExecutive(ctx, "CHATORN"))) return result({ bases: 0, menus: 0 }, "เฉพาะ Super Admin คัดลอกชุดข้อมูลข้ามแบรนด์ได้");
    if ((fromBrand !== "LUCKY_CUP" && fromBrand !== "CHATORN") || (toBrand !== "LUCKY_CUP" && toBrand !== "CHATORN") || fromBrand === toBrand) {
      return result({ bases: 0, menus: 0 }, "เลือกแบรนด์ต้นทางและปลายทางคนละแบรนด์");
    }
    const db = schemaAdmin().schema("fnb");
    const [sourceBases, targetBases] = await Promise.all([
      db.from("prep_bases").select("base_code,base_name_th,yield_qty_ml,shelf_life_hours").eq("brand_code", fromBrand).limit(50),
      db.from("prep_bases").select("base_code").eq("brand_code", toBrand).limit(50),
    ]);
    if (sourceBases.error) return fail({ bases: 0, menus: 0 }, sourceBases.error, "อ่านเบสต้นทางไม่สำเร็จ");
    const owned = new Set(asRows(targetBases.data).map((row) => text(row.base_code)));
    let bases = 0;
    for (const row of asRows(sourceBases.data)) {
      if (owned.has(text(row.base_code))) continue;
      const inserted = await db.from("prep_bases").insert({
        base_code: text(row.base_code),
        brand_code: toBrand,
        base_name_th: text(row.base_name_th),
        yield_qty_ml: num(row.yield_qty_ml),
        shelf_life_hours: row.shelf_life_hours == null ? null : num(row.shelf_life_hours),
        is_active: true,
      });
      if (inserted.error) return fail({ bases, menus: 0 }, inserted.error, "คัดลอกเบสไม่สำเร็จ");
      bases += 1;
    }
    let menus = 0;
    const [sourceItems, targetItems, categories, prepNow] = await Promise.all([
      brandItemIndex(fromBrand),
      brandItemIndex(toBrand),
      db.from("pos_slip_categories").select("pos_cat_code").eq("brand_code", toBrand).limit(40),
      db.from("prep_bases").select("base_code").eq("brand_code", toBrand).limit(80),
    ]);
    const targetCodes = new Set(asRows(categories.data).map((row) => text(row.pos_cat_code)));
    const prepCodes = new Set(asRows(prepNow.data).map((row) => text(row.base_code)));
    const fullMenus = await db.from("menus").select("id,menu_code,menu_name_th,cup_size,temperature,retail_price,pos_cat_code").eq("brand_code", fromBrand).eq("is_active", true).limit(400);
    for (const row of asRows(fullMenus.data)) {
      const id = crypto.randomUUID();
      const sourceCat = text(row.pos_cat_code);
      const mappedCat = targetCodes.has(sourceCat) ? sourceCat : toBrand === "CHATORN" ? chatornPosCode(text(row.menu_name_th)) : "";
      const posCat = mappedCat && targetCodes.has(mappedCat) ? mappedCat : null;
      const inserted = await db.from("menus").insert({
        id,
        brand_code: toBrand,
        menu_code: `${text(row.menu_code)}-${toBrand === "CHATORN" ? "CT" : "LC"}`,
        menu_name_th: text(row.menu_name_th),
        cup_size: text(row.cup_size) || "R",
        temperature: text(row.temperature) || "ICE",
        retail_price: num(row.retail_price),
        pos_cat_code: posCat,
        is_active: true,
      });
      if (inserted.error) continue;
      const pending = await copyIsolatedBomLines(text(row.id), id, toBrand, sourceItems.byId, targetItems.byCode, prepCodes);
      if (pending) await db.from("menus").update({ is_bom_pending: true }).eq("id", id);
      menus += 1;
    }
    return result({ bases, menus });
  } catch (error) {
    return caught({ bases: 0, menus: 0 }, error, "คัดลอกชุดข้อมูลไม่สำเร็จ");
  }
}

export async function saveMenuBomAction(input: {
  menu_id: string;
  lines: { component_type: string; item_id: string; prep_base_code: string; usage_qty: number; usage_uom: string; line_tolerance_pct: number; is_packaging: boolean; utility_code?: string }[];
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารเขียนทับสูตรถาวรได้");
    const db = schemaAdmin().schema("fnb");
    const menu = await db.from("menus").select("id,brand_code").eq("id", input.menu_id).maybeSingle();
    if (menu.error || !menu.data) return fail({ ok: false }, menu.error, "ไม่พบเมนู");
    const brand = text((menu.data as { brand_code?: string }).brand_code);
    const named = await db.from("menus").update({ updated_by_name: ctx.displayActorName }).eq("id", input.menu_id);
    if (named.error) return fail({ ok: false }, named.error, "บันทึกผู้แก้สูตรไม่สำเร็จ");
    const cleared = await db.from("menu_bom_lines").delete().eq("menu_id", input.menu_id);
    if (cleared.error) return fail({ ok: false }, cleared.error, "ล้างสูตรเดิมไม่สำเร็จ");
    let order = 1;
    for (const line of input.lines) {
      if (!line.usage_qty) continue;
      const utility = line.component_type === "UTILITY";
      const inserted = await db.from("menu_bom_lines").insert({
        menu_id: input.menu_id,
        brand_code: brand,
        component_type: line.component_type,
        item_id: utility || line.component_type !== "RAW_ITEM" ? null : (line.item_id || null),
        prep_base_code: line.component_type === "PREP_BASE" ? line.prep_base_code || null : null,
        utility_code: utility ? (line.utility_code || "WATER") : null,
        usage_qty: Number(line.usage_qty) || 0,
        usage_uom: utility ? "ml" : (line.usage_uom || "g"),
        line_tolerance_pct: Number(line.line_tolerance_pct) || 0,
        is_packaging: utility ? false : line.is_packaging === true,
        is_user_customized: true,
        sort_order: order,
      });
      order += 1;
      if (inserted.error) return fail({ ok: false }, inserted.error, "บันทึกสูตรไม่สำเร็จ");
    }
    await db.from("menus").update({ is_bom_pending: false, updated_by_name: ctx.displayActorName }).eq("id", input.menu_id);
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกสูตรไม่สำเร็จ");
  }
}

export async function getBomUsageForecastAction(input: {
  branch_code: string;
  from_date: string;
  to_date: string;
  forecast_days: number;
}): Promise<FnbActionResult<{ items: FnbBomVarianceRow[]; period_days: number; forecast_days: number }>> {
  const empty = { items: [] as FnbBomVarianceRow[], period_days: 0, forecast_days: input.forecast_days };
  try {
    const access = await requireFnbStoreOperationAccess(input.branch_code);
    if (!access.ok) return result(empty, access.error);
    const canCost = isFnbExecutive(access.ctx) || access.ctx.fnbGuardrailPermissions.can_view_cost_price;
    const saved = await callFnbRpc("get_bom_usage_variance_and_forecast", {
      p_branch_code: input.branch_code,
      p_from_date: input.from_date || todayBangkok(),
      p_to_date: input.to_date || todayBangkok(),
      p_forecast_days: input.forecast_days || 7,
    });
    if (saved.error) return fail(empty, saved.error, "อ่านคาดการณ์สูตรไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result(empty, text(body.error) || "อ่านคาดการณ์สูตรไม่สำเร็จ");
    const items = Array.isArray(body.items) ? body.items : [];
    return result({
      period_days: num(body.period_days),
      forecast_days: num(body.forecast_days),
      items: items.map((row) => {
        const rec = row && typeof row === "object" ? row as Record<string, unknown> : {};
        return {
          item_id: text(rec.item_id),
          short_code: text(rec.short_code),
          name_th: text(rec.name_th),
          count_uom: text(rec.count_uom),
          tolerance_pct: num(rec.tolerance_pct),
          theoretical_recipe_qty: num(rec.theoretical_recipe_qty),
          theoretical_cost_thb: canCost ? num(rec.theoretical_cost_thb) : null,
          actual_used_recipe_qty: num(rec.actual_used_recipe_qty),
          actual_cost_thb: canCost ? num(rec.actual_cost_thb) : null,
          variance_pct: num(rec.variance_pct),
          is_over_tolerance: rec.is_over_tolerance === true,
          on_hand_count_qty: num(rec.on_hand_count_qty),
          forecast_need_count_qty: num(rec.forecast_need_count_qty),
          recommended_order_count_qty: num(rec.recommended_order_count_qty),
        };
      }),
    });
  } catch (error) {
    return caught(empty, error, "อ่านคาดการณ์สูตรไม่สำเร็จ");
  }
}

export async function updateMenuCoreAttributesAction(input: { menuId: string; menuNameTh: string; temperature: "ICE" | "HOT" | "FRAPPE" | "READY"; cupSize: "R" | "L" | "16A" | "SINGLE"; posCatCode?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารแก้ไขคุณสมบัติเมนูได้");
    const name = input.menuNameTh.trim();
    if (name.length < 2) return result({ ok: false }, "กรอกชื่อเมนู");
    const db = schemaAdmin().schema("fnb");
    const current = await db.from("menus").select("id,brand_code").eq("id", input.menuId).maybeSingle();
    if (current.error) return fail({ ok: false }, current.error, "อ่านเมนูไม่สำเร็จ");
    if (!current.data) return result({ ok: false }, "ไม่พบเมนู");
    const payload: Record<string, unknown> = {
      menu_name_th: name,
      temperature: input.temperature,
      cup_size: input.cupSize,
      updated_at: new Date().toISOString(),
    };
    if (input.posCatCode) {
      const category = await db.from("pos_slip_categories").select("display_name_th").eq("brand_code", text((current.data as { brand_code?: string }).brand_code)).eq("pos_cat_code", input.posCatCode).limit(1);
      payload.pos_cat_code = input.posCatCode;
      const label = text(asRows(category.data)[0]?.display_name_th);
      if (label) payload.menu_category = label;
    }
    const saved = await db.from("menus").update(payload).eq("id", input.menuId);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกคุณสมบัติเมนูไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกคุณสมบัติเมนูไม่สำเร็จ");
  }
}

export async function setFnbMenuActiveStatusAction(input: { menuId: string; isActive: boolean; reason?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารพักหรือเปิดขายเมนูได้");
    const db = schemaAdmin().schema("fnb");
    const current = await db.from("menus").select("id,brand_code,menu_code,menu_name_th").eq("id", input.menuId).maybeSingle();
    if (current.error) return fail({ ok: false }, current.error, "อ่านเมนูไม่สำเร็จ");
    const menu = current.data as { brand_code?: string; menu_code?: string; menu_name_th?: string } | null;
    if (!menu) return result({ ok: false }, "ไม่พบเมนู");
    const reason = input.isActive ? null : (input.reason?.trim() || "พักการขายตามฤดูกาล (Seasonal)");
    const saved = await db.from("menus").update({
      is_active: input.isActive,
      is_provisional_hidden: false,
      archived_at: input.isActive ? null : new Date().toISOString(),
      archived_by_name: input.isActive ? null : ctx.displayActorName,
      archive_reason: reason,
      updated_at: new Date().toISOString(),
    }).eq("id", input.menuId);
    if (saved.error) return fail({ ok: false }, saved.error, "ปรับสถานะเมนูไม่สำเร็จ");
    await db.from("master_archive_logs").insert({
      brand_code: text(menu.brand_code),
      target_domain: "MENU",
      target_code: text(menu.menu_code),
      target_name: text(menu.menu_name_th),
      action_type: input.isActive ? "REACTIVATED" : "SOFT_ARCHIVED",
      reason: reason || "เปิดกลับมาขายใหม่",
      referenced_count: 0,
      acted_by: ctx.userId,
      acted_by_name: ctx.displayActorName,
    });
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ปรับสถานะเมนูไม่สำเร็จ");
  }
}

export async function deleteFnbMenuPermanentlyAction(input: { menuId: string }): Promise<FnbActionResult<{ ok: boolean; blockedReason?: string }>> {
  const blocked = "ลบถาวรไม่ได้เนื่องจากเมนูนี้เคยมีประวัติยอดขายในระบบแล้ว — กรุณาใช้ปุ่ม 'พักขาย / เมนูตามฤดูกาล' แทน เพื่อรักษายอดขายและสูตรชงเดิม";
  const blank = { ok: false, blockedReason: undefined as string | undefined };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result(blank, "เฉพาะผู้บริหารลบเมนูถาวรได้");
    const db = schemaAdmin().schema("fnb");
    const current = await db.from("menus").select("id,brand_code,menu_code,menu_name_th").eq("id", input.menuId).maybeSingle();
    if (current.error) return fail(blank, current.error, "อ่านเมนูไม่สำเร็จ");
    const menu = current.data as { brand_code?: string; menu_code?: string; menu_name_th?: string } | null;
    if (!menu) return result(blank, "ไม่พบเมนู");
    const [shiftSales, dailyLines, remakes] = await Promise.all([
      db.from("shift_menu_sales").select("id").eq("menu_id", input.menuId).limit(1),
      db.from("daily_menu_sales_lines").select("id").eq("menu_id", input.menuId).limit(1),
      db.from("shift_drink_remake_logs").select("id").eq("menu_id", input.menuId).limit(1),
    ]);
    if (shiftSales.error) return fail(blank, shiftSales.error, "ตรวจประวัติยอดขายไม่สำเร็จ");
    if (dailyLines.error) return fail(blank, dailyLines.error, "ตรวจประวัติยอดขายไม่สำเร็จ");
    if (remakes.error) return fail(blank, remakes.error, "ตรวจประวัติชงใหม่ไม่สำเร็จ");
    if (asRows(shiftSales.data).length > 0 || asRows(dailyLines.data).length > 0 || asRows(remakes.data).length > 0) {
      return result({ ok: false, blockedReason: blocked });
    }
    const proposals = await db.from("store_menu_proposals").delete().eq("target_menu_id", input.menuId);
    if (proposals.error) return fail(blank, proposals.error, "ลบคำขอเมนูไม่สำเร็จ");
    const lines = await db.from("menu_bom_lines").delete().eq("menu_id", input.menuId);
    if (lines.error) return fail(blank, lines.error, "ลบสูตรเมนูไม่สำเร็จ");
    const removed = await db.from("menus").delete().eq("id", input.menuId);
    if (removed.error) return fail(blank, removed.error, "ลบเมนูไม่สำเร็จ");
    await db.from("master_archive_logs").insert({
      brand_code: text(menu.brand_code),
      target_domain: "MENU",
      target_code: text(menu.menu_code),
      target_name: text(menu.menu_name_th),
      action_type: "HARD_DELETED",
      reason: "ลบถาวรเมนูที่ไม่มีประวัติยอดขาย",
      referenced_count: 0,
      acted_by: ctx.userId,
      acted_by_name: ctx.displayActorName,
    });
    return result({ ok: true });
  } catch (error) {
    return caught(blank, error, "ลบเมนูไม่สำเร็จ");
  }
}

export async function uploadFnbMenuAlbumPhotoAction(
  formData: FormData,
): Promise<FnbActionResult<{ url: string }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ url: "" }, "เฉพาะผู้บริหารอัปโหลดรูปเมนูได้");
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return result({ url: "" }, "ไม่พบไฟล์รูปสำหรับอัปโหลด");
    if (file.size > 10 * 1024 * 1024) return result({ url: "" }, "ไฟล์ใหญ่เกิน 10MB");
    const brandCode = text(formData.get("brandCode") || formData.get("brand_code"));
    const rawKind = text(formData.get("folderKind") || formData.get("folder_kind"));
    const folderKind = rawKind === "category" || rawKind === "base" || rawKind === "sop" ? rawKind : "item";
    const codeKey = text(formData.get("codeKey") || formData.get("code_key")) || "menu";
    if (brandCode !== "LUCKY_CUP" && brandCode !== "CHATORN") return result({ url: "" }, "แบรนด์ไม่ถูกต้อง");
    const uploaded = await uploadFnbMenuMediaJpeg({
      raw: Buffer.from(await file.arrayBuffer()),
      mimeType: file.type || "application/octet-stream",
      brandCode,
      folderKind,
      codeKey,
    });
    return result({ url: uploaded.publicUrl });
  } catch (error) {
    return caught({ url: "" }, error, "อัปโหลดรูปเมนูไม่สำเร็จ");
  }
}

export async function saveFnbMenuAlbumAndStepsAction(input: {
  menuId: string;
  applyToSiblings?: boolean;
  imageUrls: string[];
  imageCaptions: string[];
  imageVisibilities: ("PUBLIC_CUSTOMER" | "INTERNAL_SOP")[];
  brewingStepsTh: string | null;
  lineSearchKeywords: string[];
}): Promise<FnbActionResult<{ ok: boolean; updatedCount: number }>> {
  const blank = { ok: false, updatedCount: 0 };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result(blank, "เฉพาะผู้บริหารบันทึกอัลบั้มเมนูได้");
    const urls = input.imageUrls.map((item) => item.trim()).filter(Boolean).slice(0, 12);
    const captions = urls.map((_, index) => text(input.imageCaptions[index]));
    const visibilities = urls.map((_, index) => (input.imageVisibilities[index] === "INTERNAL_SOP" ? "INTERNAL_SOP" : "PUBLIC_CUSTOMER"));
    const keywords = [...new Set(input.lineSearchKeywords.map((item) => item.trim()).filter(Boolean))].slice(0, 24);
    const brewingSteps = input.brewingStepsTh?.trim() || null;
    const db = schemaAdmin().schema("fnb");
    const current = await db.from("menus").select("id,brand_code,menu_name_th").eq("id", input.menuId).maybeSingle();
    if (current.error || !current.data) return fail(blank, current.error, "ไม่พบเมนู");
    const row = current.data as Record<string, unknown>;
    const nowIso = new Date().toISOString();
    const saved = await db.from("menus").update({
      image_urls: urls,
      image_captions: captions,
      image_visibilities: visibilities,
      brewing_steps_th: brewingSteps,
      line_search_keywords: keywords,
      updated_by_name: ctx.displayActorName,
      updated_at: nowIso,
    }).eq("id", input.menuId);
    if (saved.error) return fail(blank, saved.error, "บันทึกอัลบั้มเมนูไม่สำเร็จ");
    let updatedCount = 1;
    if (input.applyToSiblings === true) {
      const siblings = await db
        .from("menus")
        .select("id,brewing_steps_th")
        .eq("brand_code", text(row.brand_code))
        .eq("menu_name_th", text(row.menu_name_th))
        .neq("id", input.menuId)
        .limit(40);
      if (siblings.error) return fail({ ok: false, updatedCount }, siblings.error, "ซิงก์รูปไซส์อื่นไม่สำเร็จ");
      for (const sibling of asRows(siblings.data)) {
        const siblingSteps = text(sibling.brewing_steps_th);
        const patch: Record<string, unknown> = {
          image_urls: urls,
          image_captions: captions,
          image_visibilities: visibilities,
          line_search_keywords: keywords,
          updated_at: nowIso,
        };
        if (!siblingSteps && brewingSteps) patch.brewing_steps_th = brewingSteps;
        const synced = await db.from("menus").update(patch).eq("id", text(sibling.id));
        if (synced.error) return fail({ ok: false, updatedCount }, synced.error, "ซิงก์รูปไซส์อื่นไม่สำเร็จ");
        updatedCount += 1;
      }
    }
    revalidatePath("/fnb/menus");
    return result({ ok: true, updatedCount });
  } catch (error) {
    return caught(blank, error, "บันทึกอัลบั้มเมนูไม่สำเร็จ");
  }
}

export async function saveFnbCategoryPosterAlbumAction(input: {
  brandCode: "LUCKY_CUP" | "CHATORN";
  posCatCode: string;
  posterImageUrls: string[];
  posterCaptions: string[];
  lineSearchKeywords: string[];
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารบันทึกใบเมนูหมวดได้");
    const urls = input.posterImageUrls.map((item) => item.trim()).filter(Boolean).slice(0, 12);
    const captions = urls.map((_, index) => text(input.posterCaptions[index]));
    const keywords = [...new Set(input.lineSearchKeywords.map((item) => item.trim()).filter(Boolean))].slice(0, 24);
    const saved = await schemaAdmin()
      .schema("fnb")
      .from("pos_slip_categories")
      .update({
        poster_image_urls: urls,
        poster_captions: captions,
        line_search_keywords: keywords,
      })
      .eq("brand_code", input.brandCode)
      .eq("pos_cat_code", input.posCatCode);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกใบเมนูหมวดไม่สำเร็จ");
    revalidatePath("/fnb/menus");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกใบเมนูหมวดไม่สำเร็จ");
  }
}

export async function saveFnbBrandMenuPostersAction(input: {
  brandCode: "LUCKY_CUP" | "CHATORN";
  posterUrls: string[];
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารบันทึกป้ายเมนูทั้งร้านได้");
    if (input.brandCode !== "LUCKY_CUP" && input.brandCode !== "CHATORN") return result({ ok: false }, "แบรนด์ไม่ถูกต้อง");
    const urls = input.posterUrls.map((item) => item.trim()).filter((item) => item.startsWith("https://")).slice(0, 4);
    const saved = await schemaAdmin()
      .schema("fnb")
      .from("store_ops_policies")
      .upsert({
        brand_code: input.brandCode,
        mgmt_line_channel_code: input.brandCode === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP",
        brand_menu_poster_urls: urls,
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      }, { onConflict: "brand_code" });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกป้ายเมนูทั้งร้านไม่สำเร็จ");
    revalidatePath("/fnb/menus");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกป้ายเมนูทั้งร้านไม่สำเร็จ");
  }
}

export async function saveFnbPrepBaseSopAlbumAction(input: {
  brandCode: "LUCKY_CUP" | "CHATORN";
  baseCode: string;
  sopImageUrls: string[];
  sopImageCaptions: string[];
  notes?: string | null;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะผู้บริหารบันทึกภาพวิธีต้มเบสได้");
    const urls = input.sopImageUrls.map((item) => item.trim()).filter(Boolean).slice(0, 12);
    const captions = urls.map((_, index) => text(input.sopImageCaptions[index]));
    const payload: Record<string, unknown> = { sop_image_urls: urls, sop_image_captions: captions };
    if (input.notes !== undefined) payload.notes = input.notes?.trim() || null;
    const saved = await schemaAdmin()
      .schema("fnb")
      .from("prep_bases")
      .update(payload)
      .eq("brand_code", input.brandCode)
      .eq("base_code", input.baseCode.trim().toUpperCase());
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกภาพวิธีต้มเบสไม่สำเร็จ");
    revalidatePath("/fnb/menus");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกภาพวิธีต้มเบสไม่สำเร็จ");
  }
}

function mergeMenuInternalSopAlbum(
  menuRow: Record<string, unknown>,
  slides: { urls: string[]; captions: string[] },
  mode: "REPLACE_INTERNAL_SOP" | "APPEND_DEDUP",
): { urls: string[]; captions: string[]; visibilities: FnbMenuPhotoVisibility[] } {
  const existing = albumOf(menuRow.image_urls, menuRow.image_captions, menuRow.image_visibilities);
  const urls: string[] = [];
  const captions: string[] = [];
  const visibilities: FnbMenuPhotoVisibility[] = [];
  existing.urls.forEach((url, index) => {
    if (existing.visibilities[index] === "INTERNAL_SOP") return;
    urls.push(url);
    captions.push(existing.captions[index] ?? "");
    visibilities.push("PUBLIC_CUSTOMER");
  });
  if (mode === "APPEND_DEDUP") {
    existing.urls.forEach((url, index) => {
      if (existing.visibilities[index] !== "INTERNAL_SOP") return;
      urls.push(url);
      captions.push(existing.captions[index] ?? "");
      visibilities.push("INTERNAL_SOP");
    });
  }
  slides.urls.forEach((url, index) => {
    if (!url || urls.includes(url)) return;
    urls.push(url);
    captions.push(slides.captions[index] ?? "");
    visibilities.push("INTERNAL_SOP");
  });
  return {
    urls: urls.slice(0, 12),
    captions: captions.slice(0, 12),
    visibilities: visibilities.slice(0, 12),
  };
}

export async function stagePausedPrelaunchMenuFromSopAction(input: {
  brandCode: "LUCKY_CUP" | "CHATORN";
  menuNameTh: string;
  cupSize: "R" | "L" | "16A" | "SINGLE";
  temperature: "ICE" | "HOT" | "FRAPPE" | "READY";
  retailPrice?: number;
}): Promise<FnbActionResult<{ ok: boolean; menu: FnbMenuRow | null }>> {
  const blank = { ok: false, menu: null as FnbMenuRow | null };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result(blank, "เฉพาะผู้บริหารพักเก็บเมนูเตรียมเปิดขายได้");
    if (input.brandCode !== "LUCKY_CUP" && input.brandCode !== "CHATORN") return result(blank, "แบรนด์ไม่ถูกต้อง");
    const name = input.menuNameTh.trim();
    if (name.length < 2) return result(blank, "ชื่อเมนูสั้นเกินไป");
    const db = schemaAdmin().schema("fnb");
    const categoriesListed = await db.from("pos_slip_categories").select("pos_cat_code,display_name_th,sort_order,category_group_type").eq("brand_code", input.brandCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(60);
    if (categoriesListed.error) return fail(blank, categoriesListed.error, "อ่านหมวดสลิป POS ไม่สำเร็จ");
    const categories = asRows(categoriesListed.data);
    const mappedCode = input.brandCode === "CHATORN" ? chatornPosCode(name) : "";
    const category = categories.find((row) => text(row.pos_cat_code) === mappedCode)
      || categories.find((row) => text(row.category_group_type) === "BEVERAGE")
      || categories[0]
      || null;
    const existing = await db.from("menus").select("*").eq("brand_code", input.brandCode).eq("menu_name_th", name).eq("cup_size", input.cupSize).eq("temperature", input.temperature).limit(1).maybeSingle();
    if (existing.error) return fail(blank, existing.error, "ค้นหาเมนูเดิมไม่สำเร็จ");
    if (existing.data && typeof existing.data === "object") {
      return result({ ok: true, menu: mapFnbMenuRow(existing.data as Record<string, unknown>, category) });
    }
    const nowIso = new Date().toISOString();
    const menuId = crypto.randomUUID();
    const menuCode = `${input.brandCode === "CHATORN" ? "CT" : "LC"}-PRE-${Date.now().toString(36).slice(-4).toUpperCase()}${input.temperature === "FRAPPE" ? "F" : input.temperature === "HOT" ? "H" : "I"}`;
    const inserted = await db.from("menus").insert({
      id: menuId,
      brand_code: input.brandCode,
      menu_code: menuCode,
      menu_name_th: name,
      pos_menu_name: name,
      cup_size: input.cupSize,
      temperature: input.temperature,
      retail_price: Math.max(0, Number(input.retailPrice) || 0),
      pos_cat_code: category ? text(category.pos_cat_code) || null : null,
      menu_category: category ? text(category.display_name_th) || "เตรียมเปิดขาย" : "เตรียมเปิดขาย",
      is_active: false,
      archive_reason: "เมนูเตรียมเปิดขาย (ผูกสไลด์ SOP ไว้ล่วงหน้า รอขึ้นเครื่อง POS)",
      archived_at: nowIso,
      archived_by_name: ctx.displayActorName,
      is_bom_pending: true,
      pos_aliases: [name],
      line_search_keywords: [name],
      created_by_name: ctx.displayActorName,
      updated_by_name: ctx.displayActorName,
    });
    if (inserted.error) return fail(blank, inserted.error, "พักเก็บเมนูเตรียมเปิดขายไม่สำเร็จ");
    const loaded = await db.from("menus").select("*").eq("id", menuId).maybeSingle();
    if (loaded.error) return fail(blank, loaded.error, "อ่านเมนูที่พักเก็บไม่สำเร็จ");
    if (!loaded.data || typeof loaded.data !== "object") return result(blank, "พักเก็บเมนูเตรียมเปิดขายไม่สำเร็จ");
    revalidatePath("/fnb/menus");
    return result({ ok: true, menu: mapFnbMenuRow(loaded.data as Record<string, unknown>, category) });
  } catch (error) {
    return caught(blank, error, "พักเก็บเมนูเตรียมเปิดขายไม่สำเร็จ");
  }
}

export async function bulkAttachFnbInternalSopSlidesAction(input: {
  brandCode: "LUCKY_CUP" | "CHATORN";
  mode: "REPLACE_INTERNAL_SOP" | "APPEND_DEDUP";
  shareToUnmatchedSiblings?: boolean;
  assignments: { targetKind: "MENU" | "PREP_BASE"; targetId: string; imageUrls: string[]; captions: string[] }[];
}): Promise<FnbActionResult<{ ok: boolean; updatedMenus: number; updatedBases: number }>> {
  const blank = { ok: false, updatedMenus: 0, updatedBases: 0 };
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    if (!isFnbExecutive(ctx)) return result(blank, "เฉพาะผู้บริหารผูกสไลด์ SOP ได้");
    if (input.brandCode !== "LUCKY_CUP" && input.brandCode !== "CHATORN") return result(blank, "แบรนด์ไม่ถูกต้อง");
    const grouped = new Map<string, { targetKind: "MENU" | "PREP_BASE"; targetId: string; imageUrls: string[]; captions: string[] }>();
    for (const assignment of input.assignments) {
      const targetId = assignment.targetId.trim();
      if (!targetId) continue;
      const key = `${assignment.targetKind}|${targetId}`;
      const current = grouped.get(key) ?? { targetKind: assignment.targetKind, targetId, imageUrls: [], captions: [] };
      assignment.imageUrls.forEach((url, index) => {
        const clean = url.trim();
        if (!clean || current.imageUrls.includes(clean)) return;
        current.imageUrls.push(clean);
        current.captions.push(text(assignment.captions[index]));
      });
      grouped.set(key, current);
    }
    const db = schemaAdmin().schema("fnb");
    const [menusLoaded, basesLoaded] = await Promise.all([
      db.from("menus").select("id,menu_name_th,image_urls,image_captions,image_visibilities").eq("brand_code", input.brandCode).limit(800),
      db.from("prep_bases").select("base_code,sop_image_urls,sop_image_captions").eq("brand_code", input.brandCode).limit(50),
    ]);
    if (menusLoaded.error) return fail(blank, menusLoaded.error, "อ่านเมนูไม่สำเร็จ");
    if (basesLoaded.error) return fail(blank, basesLoaded.error, "อ่านเบสไม่สำเร็จ");
    const menus = asRows(menusLoaded.data);
    const bases = asRows(basesLoaded.data);
    let updatedMenus = 0;
    let updatedBases = 0;
    for (const group of grouped.values()) {
      if (group.targetKind !== "PREP_BASE") continue;
      const baseRow = bases.find((row) => text(row.base_code) === group.targetId);
      if (!baseRow) continue;
      const existing = albumOf(baseRow.sop_image_urls, baseRow.sop_image_captions, []);
      const urls: string[] = [];
      const captions: string[] = [];
      if (input.mode === "APPEND_DEDUP") {
        existing.urls.forEach((url, index) => {
          urls.push(url);
          captions.push(existing.captions[index] ?? "");
        });
      }
      group.imageUrls.forEach((url, index) => {
        if (urls.includes(url)) return;
        urls.push(url);
        captions.push(group.captions[index] ?? "");
      });
      const saved = await db.from("prep_bases").update({
        sop_image_urls: urls.slice(0, 12),
        sop_image_captions: captions.slice(0, 12),
      }).eq("brand_code", input.brandCode).eq("base_code", group.targetId);
      if (saved.error) return fail({ ok: false, updatedMenus, updatedBases }, saved.error, "บันทึกสไลด์เบสไม่สำเร็จ");
      updatedBases += 1;
    }
    const directMenuMap = new Map<string, { urls: string[]; captions: string[] }>();
    for (const group of grouped.values()) {
      if (group.targetKind !== "MENU") continue;
      directMenuMap.set(group.targetId, { urls: group.imageUrls, captions: group.captions });
    }
    if (input.shareToUnmatchedSiblings !== false) {
      const families = new Map<string, Record<string, unknown>[]>();
      for (const menu of menus) {
        const name = text(menu.menu_name_th);
        const family = families.get(name) ?? [];
        family.push(menu);
        families.set(name, family);
      }
      for (const family of families.values()) {
        const matched = family.find((menu) => directMenuMap.has(text(menu.id)));
        if (!matched) continue;
        const primarySlides = directMenuMap.get(text(matched.id));
        if (!primarySlides) continue;
        for (const sibling of family) {
          if (!directMenuMap.has(text(sibling.id))) directMenuMap.set(text(sibling.id), primarySlides);
        }
      }
    }
    const nowIso = new Date().toISOString();
    for (const [menuId, slides] of directMenuMap.entries()) {
      const menuRow = menus.find((row) => text(row.id) === menuId);
      if (!menuRow) continue;
      const merged = mergeMenuInternalSopAlbum(menuRow, slides, input.mode);
      const saved = await db.from("menus").update({
        image_urls: merged.urls,
        image_captions: merged.captions,
        image_visibilities: merged.visibilities,
        updated_by_name: ctx.displayActorName,
        updated_at: nowIso,
      }).eq("id", menuId);
      if (saved.error) return fail({ ok: false, updatedMenus, updatedBases }, saved.error, "บันทึกสไลด์เมนูไม่สำเร็จ");
      updatedMenus += 1;
    }
    revalidatePath("/fnb/menus");
    return result({ ok: true, updatedMenus, updatedBases });
  } catch (error) {
    return caught(blank, error, "ผูกสไลด์ SOP ไม่สำเร็จ");
  }
}
