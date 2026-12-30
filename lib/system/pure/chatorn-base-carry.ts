export type ChatornBrewVolumeOption = { ml: number; label: string };

export type ChatornBaseCarryItemContext = {
  baseCode: string;
  baseNameTh: string;
  yieldQtyMl: number;
  shelfLifeDays: number;
  availabilityMode: string;
  shortageNote: string;
  carryFromLastNightMl: number;
  lastNightLeftoverMl: number;
  lastNightOvernightBrewedMl: number;
  carrySourceDate: string | null;
  morningConfirmedMl: number | null;
  morningAddedMl: number;
  openingAvailableMl: number;
  middayBrewedMl: number;
  savedTonight: {
    leftoverGoodMl: number;
    discardedExpiredMl: number;
    brewedTonightMl: number;
    carryToTomorrowMl: number;
    impliedConsumedMl: number;
    photoUrls: string[];
    notes: string;
    recordedByName: string;
    updatedAt: string;
  } | null;
};

export function chatornBrewPresetsForBase(baseCode: string, yieldQtyMl: number): ChatornBrewVolumeOption[] {
  const code = String(baseCode ?? "").trim().toUpperCase();
  if (code === "BT") {
    return [
      { ml: 0, label: "ไม่ต้มเพิ่ม (0 ml)" },
      { ml: 1000, label: "1 กระป๋อง (1,000 ml)" },
      { ml: 2000, label: "2 กระป๋อง (2,000 ml)" },
      { ml: 3000, label: "ครึ่งหม้อ (3,000 ml)" },
      { ml: 6000, label: "เต็มหม้อ (6,000 ml)" },
    ];
  }
  if (code === "MT") {
    return [
      { ml: 0, label: "ไม่ต้มเพิ่ม (0 ml)" },
      { ml: 500, label: "ครึ่งกระป๋อง (500 ml)" },
      { ml: 1000, label: "1 กระป๋อง (1,000 ml)" },
      { ml: 2000, label: "2 กระป๋อง (2,000 ml)" },
      { ml: 3000, label: "3 กระป๋อง (3,000 ml)" },
    ];
  }
  if (code === "CM") {
    return [
      { ml: 0, label: "ไม่ชงเพิ่ม (0 ml)" },
      { ml: 1500, label: "ครึ่งสูตร (1,500 ml)" },
      { ml: 3000, label: "1 สูตร (3,000 ml)" },
      { ml: 6000, label: "2 สูตร (6,000 ml)" },
    ];
  }
  if (code === "CS") {
    return [
      { ml: 0, label: "ไม่ละลายเพิ่ม (0 ml)" },
      { ml: 1400, label: "น้ำตาล 1 กก. (1,400 ml)" },
      { ml: 2800, label: "น้ำตาล 2 กก. (2,800 ml)" },
      { ml: 5600, label: "น้ำตาล 4 กก. (5,600 ml)" },
    ];
  }
  const yieldMl = Math.max(0, Math.round(Number(yieldQtyMl) || 0));
  return [0, Math.round(yieldMl * 0.5), yieldMl, Math.round(yieldMl * 2)].map((ml) => ({
    ml,
    label: ml === 0 ? "ไม่ทำเพิ่ม (0 ml)" : `${ml.toLocaleString("th-TH")} ml`,
  }));
}

export function computeChatornBaseBalance(input: {
  openingAvailableMl: number;
  middayBrewedMl: number;
  leftoverGoodMl: number;
  discardedExpiredMl: number;
  brewedTonightMl: number;
}): { totalPoolTodayMl: number; impliedConsumedMl: number; carryToTomorrowMl: number; needsFefoSplit: boolean } {
  const totalPoolTodayMl = Math.max(0, Math.round(input.openingAvailableMl + input.middayBrewedMl));
  const leftover = Math.max(0, Math.round(input.leftoverGoodMl));
  const discarded = Math.max(0, Math.round(input.discardedExpiredMl));
  const brewed = Math.max(0, Math.round(input.brewedTonightMl));
  return {
    totalPoolTodayMl,
    impliedConsumedMl: Math.max(0, totalPoolTodayMl - leftover - discarded),
    carryToTomorrowMl: leftover + brewed,
    needsFefoSplit: leftover > 0 && brewed > 0,
  };
}
