import "server-only";

import { asRows, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";

export async function findAffectedMenusByShortage(input: {
  brandCode: string;
  prepBaseCode?: string;
  itemId?: string;
  itemCode?: string;
}): Promise<string[]> {
  const db = schemaAdmin().schema("fnb");
  const [menus, lines, bases, items] = await Promise.all([
    db.from("menus").select("id,menu_name_th,brand_code,is_active").eq("brand_code", input.brandCode).eq("is_active", true).limit(400),
    db.from("menu_bom_lines").select("menu_id,component_type,item_id,prep_base_code").limit(4000),
    db.from("prep_base_lines").select("base_code,item_id,brand_code").eq("brand_code", input.brandCode).limit(400),
    input.itemCode
      ? db.from("items").select("id,short_code").eq("short_code", input.itemCode).eq("is_active", true).limit(4)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const itemId = input.itemId || text((asRows(items.data)[0] || {}).id);
  const baseCode = (input.prepBaseCode || "").trim().toUpperCase();
  const basesFromItem = new Set(asRows(bases.data).filter((row) => itemId && text(row.item_id) === itemId).map((row) => text(row.base_code)));
  if (baseCode) basesFromItem.add(baseCode);
  const menuIds = new Set<string>();
  for (const line of asRows(lines.data)) {
    const prep = text(line.prep_base_code).toUpperCase();
    const lineItem = text(line.item_id);
    if ((prep && basesFromItem.has(prep)) || (itemId && lineItem === itemId)) menuIds.add(text(line.menu_id));
  }
  const names = new Set<string>();
  for (const menu of asRows(menus.data)) {
    if (!menuIds.has(text(menu.id))) continue;
    const name = text(menu.menu_name_th);
    if (name) names.add(name);
  }
  return [...names];
}
