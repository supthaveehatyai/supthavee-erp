import type { FnbEquipmentHead, FnbEquipmentReading } from "@/types/fnb";

export function isSyrupHead(input: { headType?: string; headCode?: string }): boolean {
  const type = (input.headType || "").toUpperCase();
  const code = (input.headCode || "").toUpperCase();
  return type === "SYRUP" || type === "SYRUP_RANDOM_HEAD" || code.startsWith("SYRUP");
}

export function dbHeadType(kind: "COFFEE" | "SYRUP"): string {
  return kind === "SYRUP" ? "SYRUP_RANDOM_HEAD" : "ESPRESSO_HEAD";
}

export function espressoBounds(head: { minExtractSec: number; maxExtractSec: number; minYieldG: number; maxYieldG: number }): { minSec: number; maxSec: number; minYield: number; maxYield: number } {
  return {
    minSec: head.minExtractSec > 0 ? head.minExtractSec : 20,
    maxSec: head.maxExtractSec > 0 ? head.maxExtractSec : 30,
    minYield: head.minYieldG > 0 ? head.minYieldG : 38,
    maxYield: head.maxYieldG > 0 ? head.maxYieldG : 40,
  };
}

export function syrupToleranceG(head: { syrupToleranceG: number }): number {
  return head.syrupToleranceG > 0 ? head.syrupToleranceG : 0.5;
}

export function equipmentReadingLine(head: FnbEquipmentReading): string {
  if (isSyrupHead(head)) return `${head.label}: จอ ${head.randomG} g · ชั่ง ${head.actualG} g · ${head.disposition === "DISCARD" ? "เททิ้ง" : "เทกลับ"}`;
  return `${head.label}: โดส ${head.doseG} g × ${head.shots || 1} ช็อต · ${head.extractSec} วิ · ${head.yieldG} g`;
}

export function photoIdentity(url: string): string {
  const bare = url.split("?")[0] || url;
  const markers = ["/fnb_operations/", "/object/public/fnb_operations/", "/object/sign/fnb_operations/"];
  for (const marker of markers) {
    const index = bare.indexOf(marker);
    if (index >= 0) return decodeURIComponent(bare.slice(index + marker.length));
  }
  return bare;
}

export function standardEquipmentHeads(brand: string): FnbEquipmentHead[] {
  const coffee = (code: string, label: string): FnbEquipmentHead => ({
    id: "",
    headCode: code,
    headType: "COFFEE",
    label,
    linkedItemCode: "CF",
    linkedItemId: null,
    targetDoseG: 20,
    minExtractSec: 20,
    maxExtractSec: 30,
    minYieldG: 38,
    maxYieldG: 40,
    syrupToleranceG: 0,
    maxPhotos: 4,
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
    maxPhotos: 4,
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
          heads: parsed.heads.map((head) => {
            const photos = Array.isArray(head.photoUrls) && head.photoUrls.length > 0 ? head.photoUrls : head.photoUrl ? [head.photoUrl] : [];
            return { ...head, headType: isSyrupHead(head) ? "SYRUP" as const : "COFFEE" as const, photoUrls: photos, photoUrl: photos[0] || "" };
          }),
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
      photoUrls: photos[0] ? [photos[0]] : [],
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
      photoUrls: (photos[1] || photos[0]) ? [photos[1] || photos[0]] : [],
      warning: "",
    });
  }
  return { ...empty, heads };
}

export function headWarning(head: FnbEquipmentHead, reading: FnbEquipmentReading, branchCode: string): string {
  if (!isSyrupHead(head) && !isSyrupHead(reading)) {
    const bounds = espressoBounds(head);
    const issues: string[] = [];
    if (reading.extractSec < bounds.minSec || reading.extractSec > bounds.maxSec) {
      issues.push(`เวลาสกัด ${reading.extractSec} วิ (เกณฑ์ ${bounds.minSec}–${bounds.maxSec})`);
    }
    if (reading.yieldG < bounds.minYield || reading.yieldG > bounds.maxYield) {
      issues.push(`น้ำกาแฟ ${reading.yieldG} g (เกณฑ์ ${bounds.minYield}–${bounds.maxYield} g)`);
    }
    if (reading.shots > 1) {
      const extraG = Math.round((reading.shots - 1) * (reading.doseG || head.targetDoseG || 20) * 100) / 100;
      issues.push(`เทสต์ ${reading.shots} ช็อต (เกินเกณฑ์ปกติ +${extraG} g)`);
    }
    if (issues.length > 0) return `⚠️ ${branchCode} · ${head.label}: ${issues.join(" · ")}`;
    return "";
  }
  if ((isSyrupHead(head) || isSyrupHead(reading)) && reading.disposition === "DISCARD" && reading.actualG > 0) {
    return `⚠️ ${branchCode} · ${head.label}: เททิ้งน้ำเชื่อมจูนเครื่อง ${reading.actualG} g (${reading.discardNote || "ไม่เทกลับ"})`;
  }
  return "";
}
