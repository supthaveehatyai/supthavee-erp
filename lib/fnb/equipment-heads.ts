import type { FnbEquipmentHead, FnbEquipmentReading } from "@/types/fnb";

export function standardEquipmentHeads(brand: string): FnbEquipmentHead[] {
  const coffee = (code: string, label: string): FnbEquipmentHead => ({
    id: "",
    headCode: code,
    headType: "COFFEE",
    label,
    linkedItemCode: "CF",
    linkedItemId: null,
    targetDoseG: 20,
    minExtractSec: 22,
    maxExtractSec: 28,
    minYieldG: 38,
    maxYieldG: 40,
    syrupToleranceG: 0,
    isActive: true,
    archiveReason: "",
  });
  const syrup = (code: string, label: string, item: string): FnbEquipmentHead => ({
    id: "",
    headCode: code,
    headType: "SYRUP",
    label,
    linkedItemCode: item,
    linkedItemId: null,
    targetDoseG: 0,
    minExtractSec: 0,
    maxExtractSec: 0,
    minYieldG: 0,
    maxYieldG: 0,
    syrupToleranceG: 1,
    isActive: true,
    archiveReason: "",
  });
  if (brand === "CHATORN") return [];
  return [
    coffee("COFFEE_L", "☕ หัวซ้าย"),
    coffee("COFFEE_R", "☕ หัวขวา"),
    syrup("SYRUP_L", "🍯 หัวซ้าย (I): ไซรัปน้ำตาลกรวด (/)", "/"),
    syrup("SYRUP_R", "🍑 หัวขวา (II): ไซรัปผลไม้ (G)", "G"),
  ];
}

export function readingsFromCalibration(row: Record<string, unknown> | null): { heads: FnbEquipmentReading[]; warnings: string[]; coffeeDeductedG: number; discarded: Record<string, number> } {
  const empty = { heads: [] as FnbEquipmentReading[], warnings: [] as string[], coffeeDeductedG: 0, discarded: {} as Record<string, number> };
  if (!row) return empty;
  const notes = typeof row.notes === "string" ? row.notes : "";
  if (notes.startsWith("{")) {
    try {
      const parsed = JSON.parse(notes) as { heads?: FnbEquipmentReading[]; warnings?: string[]; coffeeDeductedG?: number; discarded?: Record<string, number> };
      if (Array.isArray(parsed.heads) && parsed.heads.length > 0) {
        return {
          heads: parsed.heads,
          warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter(Boolean) : [],
          coffeeDeductedG: Number(parsed.coffeeDeductedG) || 0,
          discarded: parsed.discarded && typeof parsed.discarded === "object" ? parsed.discarded : {},
        };
      }
    } catch {
      /* legacy notes stay as text */
    }
  }
  const photos = Array.isArray(row.photo_urls) ? row.photo_urls.map((url) => String(url ?? "")).filter(Boolean) : [];
  const heads: FnbEquipmentReading[] = [];
  if (row.grinder_dose_g != null || row.espresso_yield_g != null) {
    heads.push({
      headCode: "COFFEE_L",
      headType: "COFFEE",
      label: "☕ หัวซ้าย",
      doseG: Number(row.grinder_dose_g) || 0,
      shots: Number(row.calibration_shots) || 1,
      extractSec: Number(row.espresso_time_sec) || 0,
      yieldG: Number(row.espresso_yield_g) || 0,
      randomG: 0,
      actualG: 0,
      adjusted: false,
      disposition: "RETURN",
      discardNote: "",
      photoUrl: photos[0] || "",
      warning: "",
    });
  }
  if (row.syrup_measured_actual_g != null) {
    heads.push({
      headCode: "SYRUP_L",
      headType: "SYRUP",
      label: "🍯 น้ำเชื่อม",
      doseG: 0,
      shots: 0,
      extractSec: 0,
      yieldG: 0,
      randomG: Number(row.syrup_random_target_g) || 0,
      actualG: Number(row.syrup_measured_actual_g) || 0,
      adjusted: row.syrup_adjusted_ok === true,
      disposition: "RETURN",
      discardNote: "",
      photoUrl: photos[1] || photos[0] || "",
      warning: "",
    });
  }
  return { ...empty, heads };
}

export function headWarning(head: FnbEquipmentHead, reading: FnbEquipmentReading, branchCode: string): string {
  if (reading.headType === "COFFEE") {
    const timeOff = reading.extractSec < head.minExtractSec || reading.extractSec > head.maxExtractSec;
    const yieldOff = reading.yieldG < head.minYieldG || reading.yieldG > head.maxYieldG;
    if (timeOff) return `⚠️ ${branchCode} · ${head.label}: เวลาสกัด ${reading.extractSec} วินาที (เกณฑ์ ${head.minExtractSec}–${head.maxExtractSec})`;
    if (yieldOff) return `⚠️ ${branchCode} · ${head.label}: น้ำหนักช็อต ${reading.yieldG} g (เกณฑ์ ${head.minYieldG}–${head.maxYieldG} g)`;
  }
  return "";
}
