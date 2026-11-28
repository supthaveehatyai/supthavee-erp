import "server-only";

import { asRows, num, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";

export async function posSoldQtyByItem(branchCode: string, workDate: string): Promise<Map<string, number>> {
  const db = schemaAdmin().schema("fnb");
  const [sales, bom, linked] = await Promise.all([
    db.from("shift_menu_sales").select("menu_id,qty_sold").eq("branch_code", branchCode).eq("work_date", workDate).limit(2000),
    db.from("menu_bom_lines").select("menu_id,item_id").limit(4000),
    db.from("shift_menu_sales").select("linked_item_id,qty_sold").eq("branch_code", branchCode).eq("work_date", workDate).limit(2000),
  ]);
  const sold = new Map<string, number>();
  if (!sales.error && !bom.error) {
    const itemsByMenu = new Map<string, string[]>();
    for (const row of asRows(bom.data)) {
      const menu = text(row.menu_id);
      const item = text(row.item_id);
      if (!menu || !item) continue;
      const list = itemsByMenu.get(menu) ?? [];
      if (!list.includes(item)) list.push(item);
      itemsByMenu.set(menu, list);
    }
    for (const row of asRows(sales.data)) {
      const qty = num(row.qty_sold);
      if (qty <= 0) continue;
      for (const itemId of itemsByMenu.get(text(row.menu_id)) ?? []) sold.set(itemId, (sold.get(itemId) ?? 0) + qty);
    }
  }
  if (!linked.error) {
    for (const row of asRows(linked.data)) {
      const item = text(row.linked_item_id);
      const qty = num(row.qty_sold);
      if (!item || qty <= 0 || sold.has(item)) continue;
      sold.set(item, (sold.get(item) ?? 0) + qty);
    }
  }
  return sold;
}
