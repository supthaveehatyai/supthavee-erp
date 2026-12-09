import { FNB_DISPLAY_SUB_GROUPS } from "@/types/fnb";

const FAMILY = ["CROISSANT", "PUFF_PIE", "CAKE_MOUSSE", "HANJUKU", "ICECREAM_CONE", "MERCH_DISPLAY", "OTHER_DISPLAY"];

export function resolveDisplayFamily(input: { category?: string; subGroup?: string; shortCode?: string }): string {
  const subGroup = (input.subGroup || "").trim();
  if (FNB_DISPLAY_SUB_GROUPS.some((group) => group.code === subGroup)) return subGroup;
  const category = (input.category || "").toUpperCase();
  const code = (input.shortCode || "").toUpperCase();
  if (category === "ICE_CREAM" || category === "CONE" || code === "CONE" || subGroup.includes("ไอศกรีม") || subGroup.includes("โคน")) return "ICECREAM_CONE";
  if (category === "MERCHANDISE" || subGroup.includes("พรีเมียม")) return "MERCH_DISPLAY";
  if (category === "BAKERY_FROZEN") {
    if (subGroup.includes("ครัวซอง")) return "CROISSANT";
    if (subGroup.includes("พัฟ") || subGroup.includes("พาย")) return "PUFF_PIE";
    if (subGroup.includes("ฮานจุกุ")) return "HANJUKU";
    return "CAKE_MOUSSE";
  }
  return "OTHER_DISPLAY";
}

export function displayFamilyRank(code: string): number {
  const index = FAMILY.indexOf(code);
  return index < 0 ? FAMILY.length : index;
}

export function compareDisplayFamily(left: { family: string; walk: number; name: string }, right: { family: string; walk: number; name: string }): number {
  return displayFamilyRank(left.family) - displayFamilyRank(right.family) || left.walk - right.walk || left.name.localeCompare(right.name, "th");
}
