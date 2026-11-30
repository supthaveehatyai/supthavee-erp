const FAMILY = ["CROISSANT", "PUFF_PIE", "CAKE_MOUSSE", "HANJUKU", "ICECREAM_CONE", "MERCH_DISPLAY", "OTHER_DISPLAY"];

export function displayFamilyRank(code: string): number {
  const index = FAMILY.indexOf(code);
  return index < 0 ? FAMILY.length : index;
}

export function compareDisplayFamily(left: { family: string; walk: number; name: string }, right: { family: string; walk: number; name: string }): number {
  return displayFamilyRank(left.family) - displayFamilyRank(right.family) || left.walk - right.walk || left.name.localeCompare(right.name, "th");
}
