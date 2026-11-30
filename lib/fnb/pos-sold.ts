import "server-only";

import { asRows, num, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";

export async function posSoldQtyByItem(branchCode: string, workDate: string): Promise<Map<string, number>> {
  const db = schemaAdmin().schema("fnb");
  const [sales, bom] = await Promise.all([
    db.from("shift_menu_sales").select("menu_id,item_id,linked_item_id,qty_sold").eq("branch_code", branchCode).eq("work_date", workDate).limit(2000),
    db.from("menu_bom_lines").select("menu_id,item_id").limit(4000),
  ]);
  const sold = new Map<string, number>();
  const itemsByMenu = new Map<string, string[]>();
  if (!bom.error) {
    for (const row of asRows(bom.data)) {
      const menu = text(row.menu_id);
      const item = text(row.item_id);
      if (!menu || !item) continue;
      const list = itemsByMenu.get(menu) ?? [];
      if (!list.includes(item)) list.push(item);
      itemsByMenu.set(menu, list);
    }
  }
  if (!sales.error) {
    for (const row of asRows(sales.data)) {
      const qty = num(row.qty_sold);
      if (qty <= 0) continue;
      const fromBom = itemsByMenu.get(text(row.menu_id)) ?? [];
      const direct = [text(row.item_id), text(row.linked_item_id)].filter(Boolean);
      const ids = fromBom.length > 0 ? fromBom : [...new Set(direct)];
      for (const itemId of ids) sold.set(itemId, (sold.get(itemId) ?? 0) + qty);
      if (fromBom.length > 0) {
        for (const itemId of direct) {
          if (fromBom.includes(itemId)) continue;
          sold.set(itemId, (sold.get(itemId) ?? 0) + qty);
        }
      }
    }
  }
  return sold;
}
