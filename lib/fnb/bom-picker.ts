export const BOM_ITEM_CATEGORIES = ["RAW_MATERIAL", "ICE_CREAM", "CONE", "PACKAGING"] as const;

export const FNB_UTILITY_INGREDIENTS = [
  { utilityCode: "WATER", code: "WATER", nameTh: "น้ำเปล่า (กรอง)", uom: "ml", mark: "💧" },
  { utilityCode: "HOT_WATER", code: "HOT_WATER", nameTh: "น้ำร้อน", uom: "ml", mark: "♨️" },
] as const;

export function utilityIngredient(code: string): (typeof FNB_UTILITY_INGREDIENTS)[number] | null {
  return FNB_UTILITY_INGREDIENTS.find((row) => row.utilityCode === code || row.code === code) || null;
}

export function utilityDisplay(code: string): string {
  const row = utilityIngredient(code);
  return row ? `${row.mark} ${row.nameTh}` : "💧 น้ำเปล่า (กรอง)";
}

export function isLeafCode(code: string): boolean {
  return code === "BT-LEAF" || code === "JT-LEAF";
}

export function isPackagingCode(code: string): boolean {
  return /^(BAG-|CUP-|LID-|SLEEVE-|SPOON-|STR-|STRAW-)/.test(code);
}

export function bomItemBucket(category: string, code: string): "drink" | "ice" | "leaf" | "pack" | "hide" {
  if (category === "PACKAGING" || isPackagingCode(code)) return "pack";
  if (isLeafCode(code)) return "leaf";
  if (category === "ICE_CREAM" || category === "CONE") return "ice";
  if (category === "RAW_MATERIAL") return "drink";
  return "hide";
}

export function sortCodeName<T extends { code: string; name: string }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => left.code.localeCompare(right.code, "en") || left.name.localeCompare(right.name, "th"));
}

export function standardPackCodes(size: string, temp: string): string[] {
  if (size === "SINGLE") return [];
  if (temp === "HOT" || size === "16A") return ["CUP-16A", "LID-PP", "SLEEVE-HOT"];
  if (temp === "FRAPPE") return [size === "L" ? "CUP-L" : "CUP-R", "LID-98D", "STR-L"];
  return [size === "L" ? "CUP-L" : "CUP-R", "LID-98F", "STR-S"];
}

export function packRole(code: string): "cup" | "lid" | "straw" | "sleeve" | "other" {
  if (code.startsWith("CUP-")) return "cup";
  if (code.startsWith("LID-")) return "lid";
  if (code.startsWith("STR-") || code.startsWith("STRAW-")) return "straw";
  if (code.startsWith("SLEEVE-")) return "sleeve";
  return "other";
}
