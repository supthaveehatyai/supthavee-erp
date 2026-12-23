import "server-only";

import { asRows, num, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";

const CONE_CODES = new Set(["IC", "CONE", "SLEEVE-ICECREAM"]);

export async function isConeTempCupActive(branchCode: string, workDate: string): Promise<boolean> {
  const listed = await schemaAdmin().schema("fnb").from("branch_daily_shortages").select("target_code,note,status,business_date").eq("branch_code", branchCode).eq("status", "SHORTAGE_ACTIVE").lte("business_date", workDate).in("target_code", ["IC", "CONE"]).limit(80);
  return asRows(listed.data).some((row) => text(row.note).includes("[SUBSTITUTE_TEMP_CUP]"));
}

export async function posSoldDetailsByItem(branchCode: string, workDate: string): Promise<{ sold: Map<string, number>; substitutedConeQty: number; coneSubActive: boolean }> {
  const db = schemaAdmin().schema("fnb");
  const coneSubActive = await isConeTempCupActive(branchCode, workDate);
  const [sales, bom] = await Promise.all([
    db.from("shift_menu_sales").select("menu_id,item_id,linked_item_id,qty_sold").eq("branch_code", branchCode).eq("work_date", workDate).limit(2000),
    db.from("menu_bom_lines").select("menu_id,item_id,component_type,usage_qty").limit(4000),
  ]);
  const sold = new Map<string, number>();
  const bomRows = bom.error ? [] : asRows(bom.data);
  const menusWithBom = new Set(bomRows.map((row) => text(row.menu_id)).filter(Boolean));
  const bomLines = bomRows.filter((row) => !["UTILITY", "PREP_BASE"].includes(text(row.component_type).toUpperCase()) && text(row.menu_id) && text(row.item_id));
  const itemIds = [...new Set(bomLines.map((row) => text(row.item_id)))];
  const items = itemIds.length > 0 ? await db.from("items").select("id,recipe_per_count_uom,short_code").in("id", itemIds).limit(2000) : { data: [] };
  const recipePerCount = new Map(asRows(items.data).map((row) => [text(row.id), num(row.recipe_per_count_uom)]));
  if (!sales.error) {
    for (const row of asRows(sales.data)) {
      const qty = num(row.qty_sold);
      if (qty <= 0) continue;
      const menuId = text(row.menu_id);
      const lines = bomLines.filter((line) => text(line.menu_id) === menuId);
      if (menuId && menusWithBom.has(menuId)) {
        for (const line of lines) {
          const itemId = text(line.item_id);
          const perCount = Math.max(recipePerCount.get(itemId) || 0, 1);
          const countQty = (qty * Math.max(num(line.usage_qty), 0)) / perCount;
          sold.set(itemId, (sold.get(itemId) ?? 0) + countQty);
        }
        continue;
      }
      for (const itemId of [...new Set([text(row.item_id), text(row.linked_item_id)].filter(Boolean))]) {
        sold.set(itemId, (sold.get(itemId) ?? 0) + qty);
      }
    }
  }
  let substitutedConeQty = 0;
  if (coneSubActive && sold.size > 0) {
    const soldIds = [...sold.keys()];
    const codes = await db.from("items").select("id,short_code").in("id", soldIds).limit(2000);
    const shortOf = new Map(asRows(codes.data).map((row) => [text(row.id), text(row.short_code).toUpperCase()]));
    for (const [itemId, qty] of sold) {
      if (!CONE_CODES.has(shortOf.get(itemId) || "")) continue;
      substitutedConeQty += qty;
      sold.set(itemId, 0);
    }
  }
  return { sold, substitutedConeQty: Math.round(substitutedConeQty * 100) / 100, coneSubActive };
}

export async function posSoldQtyByItem(branchCode: string, workDate: string): Promise<Map<string, number>> {
  return (await posSoldDetailsByItem(branchCode, workDate)).sold;
}
