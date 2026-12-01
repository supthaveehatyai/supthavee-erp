"use server";

import { addFnbCalendarDays, correctOpenedExpiry, formatFnbDateYYMMDD, positiveShelfDays } from "@/lib/fnb/date-format";
import { dbHeadType, headWarning, isSyrupHead, readingsFromCalibration, standardEquipmentHeads, syrupToleranceG } from "@/lib/fnb/equipment-heads";
import { resolveFnbActor } from "@/lib/fnb/actor";
import { verifyShiftWriteAccess } from "@/lib/fnb/shift-guard";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import type { FnbActionResult, FnbEquipmentHead, FnbEquipmentReading } from "@/types/fnb";

function addDays(iso: string, days: number): string {
  return addFnbCalendarDays(iso, positiveShelfDays(days, 0));
}

function daysBetween(from: string, to: string): number {
  const start = new Date(`${from}T12:00:00+07:00`).getTime();
  const end = new Date(`${to}T12:00:00+07:00`).getTime();
  return Math.round((end - start) / 86400000);
}

function mapHead(row: Record<string, unknown>): FnbEquipmentHead {
  return {
    id: text(row.id),
    headCode: text(row.head_code),
    headType: isSyrupHead({ headType: text(row.head_type), headCode: text(row.head_code) }) ? "SYRUP" : "COFFEE",
    label: text(row.head_label_th),
    linkedItemCode: text(row.linked_item_code),
    linkedItemId: row.linked_item_id == null ? null : text(row.linked_item_id),
    targetDoseG: num(row.target_dose_g),
    minExtractSec: num(row.min_extract_sec),
    maxExtractSec: num(row.max_extract_sec),
    minYieldG: num(row.min_yield_g),
    maxYieldG: num(row.max_yield_g),
    syrupToleranceG: num(row.syrup_tolerance_g),
    maxPhotos: num(row.max_photos_per_head) || 4,
    isActive: row.is_active !== false,
    archiveReason: text(row.archive_reason),
  };
}

export async function listEquipmentHeadsAction(brandCode: string, branchCode: string): Promise<FnbActionResult<FnbEquipmentHead[]>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings", "store_portal", "master_items_bom"]);
    const listed = await schemaAdmin().schema("fnb").from("equipment_head_configs").select("*").eq("brand_code", brandCode).limit(80);
    if (listed.error) return fail([], listed.error, "อ่านหัวอุปกรณ์ไม่สำเร็จ");
    const scoped = asRows(listed.data)
      .filter((row) => !text(row.branch_code) || text(row.branch_code) === branchCode)
      .map(mapHead);
    return result(scoped.length ? scoped : standardEquipmentHeads(brandCode));
  } catch (error) {
    return caught([], error, "อ่านหัวอุปกรณ์ไม่สำเร็จ");
  }
}

export async function saveEquipmentHeadAction(input: {
  id?: string;
  brandCode: string;
  branchCode: string;
  headCode: string;
  headType: "COFFEE" | "SYRUP";
  label: string;
  linkedItemCode: string;
  targetDoseG: number;
  minExtractSec: number;
  maxExtractSec: number;
  minYieldG: number;
  maxYieldG: number;
  syrupToleranceG: number;
  maxPhotos?: number;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings", "master_items_bom"]);
    const db = schemaAdmin().schema("fnb");
    const item = input.linkedItemCode
      ? await db.from("items").select("id").eq("short_code", input.linkedItemCode).limit(1)
      : null;
    const payload = {
      brand_code: input.brandCode,
      branch_code: input.branchCode || null,
      head_code: input.headCode.trim().toUpperCase(),
      head_type: dbHeadType(input.headType),
      head_label_th: input.label.trim(),
      linked_item_code: input.linkedItemCode.trim(),
      linked_item_id: text((item?.data as { id?: string }[] | null)?.[0]?.id) || null,
      target_dose_g: input.targetDoseG || null,
      min_extract_sec: input.minExtractSec || null,
      max_extract_sec: input.maxExtractSec || null,
      min_yield_g: input.minYieldG || null,
      max_yield_g: input.maxYieldG || null,
      syrup_tolerance_g: input.syrupToleranceG || null,
      max_photos_per_head: input.maxPhotos || 4,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const found = input.id ? null : await db.from("equipment_head_configs").select("id").eq("brand_code", input.brandCode).eq("head_code", payload.head_code).limit(1);
    const existingId = input.id || text(asRows(found?.data)[0]?.id);
    const saved = existingId
      ? await db.from("equipment_head_configs").update(payload).eq("id", existingId)
      : await db.from("equipment_head_configs").insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกหัวอุปกรณ์ไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกหัวอุปกรณ์ไม่สำเร็จ");
  }
}

export async function archiveEquipmentHeadAction(input: { id: string; reason: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["sop_shift_settings", "master_items_bom"]);
    const reason = input.reason.trim();
    if (reason.length < 3) return result({ ok: false }, "กรอกสาเหตุการระงับหัวอุปกรณ์");
    const db = schemaAdmin().schema("fnb");
    const saved = await db.from("equipment_head_configs").update({
      is_active: false,
      archived_at: new Date().toISOString(),
      archived_by: ctx.userId,
      archive_reason: reason,
    }).eq("id", input.id);
    if (saved.error) return fail({ ok: false }, saved.error, "ระงับหัวอุปกรณ์ไม่สำเร็จ");
    const row = await db.from("equipment_head_configs").select("brand_code,head_code,head_label_th").eq("id", input.id).maybeSingle();
    const head = row.data as { brand_code?: string; head_code?: string; head_label_th?: string } | null;
    await db.from("master_archive_logs").insert({
      brand_code: text(head?.brand_code),
      target_domain: "EQUIPMENT_HEAD",
      target_id: input.id,
      target_code: text(head?.head_code),
      target_name: text(head?.head_label_th),
      action_type: "SOFT_ARCHIVED",
      reason,
      referenced_count: 1,
      acted_by: ctx.userId,
      acted_by_name: ctx.displayActorName,
    });
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ระงับหัวอุปกรณ์ไม่สำเร็จ");
  }
}

async function stockLocation(branchCode: string): Promise<string> {
  const listed = await schemaAdmin().schema("fnb").from("storage_locations").select("location_code,zone_type").eq("branch_code", branchCode).eq("is_active", true).limit(20);
  const rows = asRows(listed.data);
  const back = rows.find((row) => text(row.zone_type) === "BACKROOM") || rows[0];
  return text(back?.location_code);
}

async function itemByCode(code: string): Promise<string> {
  if (!code) return "";
  const found = await schemaAdmin().schema("fnb").from("items").select("id").eq("short_code", code).eq("is_active", true).limit(1);
  return text((found.data as { id?: string }[] | null)?.[0]?.id);
}

export async function savePrecisionCalibrationAction(input: {
  branchCode: string;
  workDate: string;
  brandCode: string;
  actorSource: string;
  brandLock: string;
  readings: FnbEquipmentReading[];
}): Promise<FnbActionResult<{ ok: boolean; warnings: string[] }>> {
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result({ ok: false, warnings: [] }, actor.error);
    const listed = await listEquipmentHeadsAction(input.brandCode, input.branchCode);
    const heads = (listed.data || []).filter((head) => head.isActive);
    const warnings: string[] = [];
    for (const head of heads) {
      const reading = input.readings.find((row) => row.headCode === head.headCode);
      const photos = (reading?.photoUrls?.length ? reading.photoUrls : reading?.photoUrl ? [reading.photoUrl] : []).filter(Boolean).slice(0, head.maxPhotos || 4);
      if (!reading || photos.length < 1) return result({ ok: false, warnings: [] }, `ถ่ายรูป${head.label}อย่างน้อย 1 รูปก่อนส่ง`);
      reading.photoUrls = photos;
      reading.photoUrl = photos[0] || "";
      if (!isSyrupHead(head) && (!(reading.doseG > 0) || !(reading.extractSec > 0) || !(reading.yieldG > 0) || !(reading.shots >= 1))) {
        return result({ ok: false, warnings: [] }, `กรอกโดส เวลา น้ำหนัก และจำนวนช็อตของ${head.label}`);
      }
      if (isSyrupHead(head)) {
        if (!(reading.randomG > 0) || !(reading.actualG > 0)) return result({ ok: false, warnings: [] }, `กรอกตัวเลขเครื่องและน้ำหนักชั่งของ${head.label}`);
        const gap = Math.abs(reading.actualG - reading.randomG);
        if (gap > syrupToleranceG(head) && !reading.adjusted) {
          return result({ ok: false, warnings: [] }, `${head.label}: น้ำหนักไม่ตรงหน้าจอเครื่อง กรุณากดปรับแก้บนเครื่องก่อนส่ง`);
        }
        if (reading.disposition === "DISCARD" && reading.discardNote.trim().length < 2) return result({ ok: false, warnings: [] }, `ระบุหมายเหตุการเททิ้งของ${head.label}`);
      }
      const warning = headWarning(head, reading, input.branchCode);
      if (warning) warnings.push(warning);
    }
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("daily_equipment_calibrations").select("id,notes").eq("branch_code", input.branchCode).eq("work_date", input.workDate).maybeSingle();
    const previous = readingsFromCalibration((existing.data as Record<string, unknown> | null) ?? null);
    const coffee = input.readings.filter((row) => !isSyrupHead(row));
    const nextCoffee = coffee.reduce((sum, row) => sum + row.shots * row.doseG, 0);
    const coffeeDelta = Math.round((nextCoffee - previous.coffeeDeductedG) * 100) / 100;
    const discarded = { ...previous.discarded };
    const location = await stockLocation(input.branchCode);
    if (coffeeDelta > 0.05 && location) {
      const itemId = await itemByCode("CF");
      if (itemId) {
        const cut = await callFnbRpc("record_item_write_off", {
          p_branch_code: input.branchCode,
          p_location_code: location,
          p_work_date: input.workDate,
          p_item_id: itemId,
          p_write_off_reason: "CALIBRATION_TEST",
          p_qty_in_count_uom: coffeeDelta,
          p_display_lot_id: null,
          p_observed_expiry_date: null,
          p_is_destroyed_verified: true,
          p_is_vendor_claimable: false,
          p_photo_urls: coffee.flatMap((row) => row.photoUrls?.length ? row.photoUrls : row.photoUrl ? [row.photoUrl] : []),
          p_staff_name: actor.actor.name,
          p_user_id: actor.actor.userId,
          p_notes: "ทดสอบหัวชงกาแฟ",
        });
        if (cut.error) return fail({ ok: false, warnings }, cut.error, "ตัดสต็อกเมล็ดกาแฟไม่สำเร็จ");
      }
    }
    for (const reading of input.readings.filter((row) => isSyrupHead(row) && row.disposition === "DISCARD")) {
      const head = heads.find((row) => row.headCode === reading.headCode);
      const already = Number(discarded[reading.headCode] || 0);
      const delta = Math.round((reading.actualG - already) * 100) / 100;
      if (delta > 0.05 && location && head) {
        const itemId = head.linkedItemId || await itemByCode(head.linkedItemCode);
        if (itemId) {
          await callFnbRpc("record_item_write_off", {
            p_branch_code: input.branchCode,
            p_location_code: location,
            p_work_date: input.workDate,
            p_item_id: itemId,
            p_write_off_reason: "CONTAMINATED",
            p_qty_in_count_uom: delta,
            p_display_lot_id: null,
            p_observed_expiry_date: null,
            p_is_destroyed_verified: true,
            p_is_vendor_claimable: false,
            p_photo_urls: reading.photoUrls?.length ? reading.photoUrls : [reading.photoUrl].filter(Boolean),
            p_staff_name: actor.actor.name,
            p_user_id: actor.actor.userId,
            p_notes: reading.discardNote || "พบเศษสกปรกตกใส่",
          });
          discarded[reading.headCode] = already + delta;
        }
      }
    }
    const leftCoffee = coffee[0];
    const leftSyrup = input.readings.find((row) => isSyrupHead(row));
    const payload = {
      branch_code: input.branchCode,
      work_date: input.workDate,
      grinder_dose_g: leftCoffee?.doseG ?? null,
      calibration_shots: coffee.reduce((sum, row) => sum + row.shots, 0),
      espresso_time_sec: leftCoffee?.extractSec ?? null,
      espresso_yield_g: leftCoffee?.yieldG ?? null,
      syrup_random_target_g: leftSyrup?.randomG ?? null,
      syrup_measured_actual_g: leftSyrup?.actualG ?? null,
      syrup_adjusted_ok: leftSyrup?.adjusted === true,
      staff_name: actor.actor.name,
      photo_urls: input.readings.flatMap((row) => row.photoUrls?.length ? row.photoUrls : row.photoUrl ? [row.photoUrl] : []),
      notes: JSON.stringify({
        heads: input.readings.map((row) => ({ ...row, warning: warnings.find((warning) => warning.includes(row.label)) || "" })),
        warnings,
        coffeeDeductedG: previous.coffeeDeductedG + Math.max(coffeeDelta, 0),
        discarded,
      }),
    };
    const id = text((existing.data as { id?: string } | null)?.id);
    const saved = id
      ? await db.from("daily_equipment_calibrations").update(payload).eq("id", id)
      : await db.from("daily_equipment_calibrations").insert(payload);
    if (saved.error) return fail({ ok: false, warnings }, saved.error, "บันทึกมาตรฐานอุปกรณ์ไม่สำเร็จ");
    return result({ ok: true, warnings });
  } catch (error) {
    return caught({ ok: false, warnings: [] }, error, "บันทึกมาตรฐานอุปกรณ์ไม่สำเร็จ");
  }
}

function photosOfReading(reading: FnbEquipmentReading | undefined): string[] {
  return (reading?.photoUrls?.length ? reading.photoUrls : reading?.photoUrl ? [reading.photoUrl] : []).filter(Boolean);
}

function readingComplete(head: FnbEquipmentHead, reading: FnbEquipmentReading | undefined): boolean {
  const photos = photosOfReading(reading).slice(0, head.maxPhotos || 4);
  if (!reading || photos.length < 1 || photos.length > (head.maxPhotos || 4)) return false;
  if (!isSyrupHead(head)) return reading.doseG > 0 && reading.extractSec > 0 && reading.yieldG > 0 && reading.shots >= 1;
  if (!(reading.randomG > 0) || !(reading.actualG > 0)) return false;
  if (Math.abs(reading.actualG - reading.randomG) > syrupToleranceG(head) && !reading.adjusted) return false;
  if (reading.disposition === "DISCARD" && reading.discardNote.trim().length < 2) return false;
  return true;
}

export async function saveSingleEquipmentHeadAction(input: {
  branchCode: string;
  workDate: string;
  brandCode: string;
  actorSource: string;
  brandLock: string;
  headCode: string;
  reading: FnbEquipmentReading;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
}): Promise<FnbActionResult<{ ok: boolean; warnings: string[]; confirmed: boolean; savedAt: string }>> {
  const blank = { ok: false, warnings: [] as string[], confirmed: false, savedAt: "" };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const blocked = await verifyShiftWriteAccess({ branchCode: input.branchCode, workDate: input.workDate, targetShift: "SHIFT_1", userId: actor.actor.userId || "", clientShiftSlot: input.clientShiftSlot, isSupervisorOverride: false });
    if (blocked) return result(blank, blocked);
    const listed = await listEquipmentHeadsAction(input.brandCode, input.branchCode);
    const heads = (listed.data || []).filter((head) => head.isActive);
    const head = heads.find((row) => row.headCode === input.headCode);
    if (!head) return result(blank, "ไม่พบหัวอุปกรณ์นี้");
    const photos = photosOfReading(input.reading).slice(0, head.maxPhotos || 4);
    const reading: FnbEquipmentReading = { ...input.reading, headCode: head.headCode, headType: isSyrupHead(head) ? "SYRUP" : "COFFEE", label: head.label, photoUrls: photos, photoUrl: photos[0] || "" };
    if (photos.length < 1) return result(blank, `ถ่ายรูป${head.label}อย่างน้อย 1 รูปก่อนส่ง`);
    if (!readingComplete(head, reading)) {
      if (!isSyrupHead(head)) return result(blank, `กรอกโดส เวลา น้ำหนัก และจำนวนช็อตของ${head.label}`);
      if (reading.disposition === "DISCARD" && reading.discardNote.trim().length < 2) return result(blank, `ระบุหมายเหตุการเททิ้งของ${head.label}`);
      if (Math.abs(reading.actualG - reading.randomG) > syrupToleranceG(head) && !reading.adjusted) return result(blank, `${head.label}: น้ำหนักไม่ตรงหน้าจอเครื่อง กรุณากดปรับแก้บนเครื่องก่อนส่ง`);
      return result(blank, `กรอกตัวเลขเครื่องและน้ำหนักชั่งของ${head.label}`);
    }
    const warning = headWarning(head, reading, input.branchCode);
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("daily_equipment_calibrations").select("id,notes").eq("branch_code", input.branchCode).eq("work_date", input.workDate).maybeSingle();
    const previous = readingsFromCalibration((existing.data as Record<string, unknown> | null) ?? null);
    const savedAt = new Date().toISOString();
    const merged = [
      ...previous.heads.filter((row) => row.headCode !== head.headCode),
      { ...reading, warning: warning || "", savedAt },
    ];
    const location = await stockLocation(input.branchCode);
    const priorCoffee = previous.heads.filter((row) => row.headCode === head.headCode && !isSyrupHead(row)).reduce((sum, row) => sum + row.shots * row.doseG, 0);
    const nextCoffee = isSyrupHead(head) ? 0 : reading.shots * reading.doseG;
    const coffeeDelta = Math.round((nextCoffee - priorCoffee) * 100) / 100;
    if (coffeeDelta > 0.05 && location) {
      const itemId = await itemByCode("CF");
      if (itemId) {
        const cut = await callFnbRpc("record_item_write_off", {
          p_branch_code: input.branchCode,
          p_location_code: location,
          p_work_date: input.workDate,
          p_item_id: itemId,
          p_write_off_reason: "CALIBRATION_TEST",
          p_qty_in_count_uom: coffeeDelta,
          p_display_lot_id: null,
          p_observed_expiry_date: null,
          p_is_destroyed_verified: true,
          p_is_vendor_claimable: false,
          p_photo_urls: photos,
          p_staff_name: actor.actor.name,
          p_user_id: actor.actor.userId,
          p_notes: "ทดสอบหัวชงกาแฟ",
        });
        if (cut.error) return fail(blank, cut.error, "ตัดสต็อกเมล็ดกาแฟไม่สำเร็จ");
      }
    }
    const discarded = { ...previous.discarded };
    if (isSyrupHead(head) && reading.disposition === "DISCARD") {
      const already = Number(discarded[head.headCode] || 0);
      const delta = Math.round((reading.actualG - already) * 100) / 100;
      if (delta > 0.05 && location) {
        const itemId = head.linkedItemId || await itemByCode(head.linkedItemCode);
        if (itemId) {
          await callFnbRpc("record_item_write_off", {
            p_branch_code: input.branchCode,
            p_location_code: location,
            p_work_date: input.workDate,
            p_item_id: itemId,
            p_write_off_reason: "CONTAMINATED",
            p_qty_in_count_uom: delta,
            p_display_lot_id: null,
            p_observed_expiry_date: null,
            p_is_destroyed_verified: true,
            p_is_vendor_claimable: false,
            p_photo_urls: photos,
            p_staff_name: actor.actor.name,
            p_user_id: actor.actor.userId,
            p_notes: reading.discardNote || "พบเศษสกปรกตกใส่",
          });
          discarded[head.headCode] = already + delta;
        }
      }
    }
    const coffee = merged.filter((row) => !isSyrupHead(row));
    const leftCoffee = coffee[0];
    const leftSyrup = merged.find((row) => isSyrupHead(row));
    const warnings = [...previous.warnings.filter((item) => !item.includes(head.label)), ...(warning ? [warning] : [])];
    const payload = {
      branch_code: input.branchCode,
      work_date: input.workDate,
      grinder_dose_g: leftCoffee?.doseG ?? null,
      calibration_shots: coffee.reduce((sum, row) => sum + row.shots, 0),
      espresso_time_sec: leftCoffee?.extractSec ?? null,
      espresso_yield_g: leftCoffee?.yieldG ?? null,
      syrup_random_target_g: leftSyrup?.randomG ?? null,
      syrup_measured_actual_g: leftSyrup?.actualG ?? null,
      syrup_adjusted_ok: leftSyrup?.adjusted === true,
      staff_name: actor.actor.name,
      photo_urls: merged.flatMap((row) => photosOfReading(row)),
      notes: JSON.stringify({
        heads: merged,
        warnings,
        coffeeDeductedG: previous.coffeeDeductedG + Math.max(coffeeDelta, 0),
        discarded,
      }),
    };
    const id = text((existing.data as { id?: string } | null)?.id);
    const saved = id
      ? await db.from("daily_equipment_calibrations").update(payload).eq("id", id)
      : await db.from("daily_equipment_calibrations").insert(payload);
    if (saved.error) return fail(blank, saved.error, "บันทึกมาตรฐานอุปกรณ์ไม่สำเร็จ");
    const confirmed = heads.length > 0 && heads.every((item) => readingComplete(item, merged.find((row) => row.headCode === item.headCode)));
    if (confirmed) {
      await confirmStageSectionAction({
        branchCode: input.branchCode,
        workDate: input.workDate,
        stageCode: "OPENING",
        sectionKey: "SEC_2_EQUIP",
        sectionTitle: "หมวดที่ 2: ตรวจสอบมาตรฐานอุปกรณ์",
        photoUrls: merged.flatMap((row) => photosOfReading(row)),
        actorSource: input.actorSource,
        brandLock: input.brandLock,
        shiftSlot: "SHIFT_1",
        payload: { heads: merged, warnings },
      });
    }
    return result({ ok: true, warnings, confirmed, savedAt });
  } catch (error) {
    return caught(blank, error, "บันทึกมาตรฐานอุปกรณ์ไม่สำเร็จ");
  }
}

export async function listBarSauceConfigsAction(brandCode: string): Promise<FnbActionResult<{ id: string; itemId: string; code: string; nameTh: string; container: string; openedDays: number; unopenedDays: number; qtyBase: number; isActive: boolean; archiveReason: string; availabilityMode: string; shortageNote: string }[]>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings", "master_items_bom", "store_portal"]);
    const db = schemaAdmin().schema("fnb");
    const [configs, items] = await Promise.all([
      db.from("bar_sauce_configs").select("*").eq("brand_code", brandCode).limit(80),
      db.from("items").select("id,short_code,name_th").eq("is_active", true).limit(800),
    ]);
    if (configs.error) return fail([], configs.error, "อ่านรายการซอสไม่สำเร็จ");
    const names = new Map(asRows(items.data).map((row) => [text(row.id), row]));
    return result(asRows(configs.data).map((row) => {
      const item = names.get(text(row.item_id));
      return {
        id: text(row.id),
        itemId: text(row.item_id),
        code: text(item?.short_code),
        nameTh: text(item?.name_th),
        container: text(row.container_unit_label) || "ขวด",
        openedDays: num(row.opened_shelf_life_days),
        unopenedDays: num(row.unopened_shelf_life_days),
        qtyBase: num(row.qty_base_per_container),
        isActive: row.is_active !== false,
        archiveReason: text(row.archive_reason),
        availabilityMode: text(row.availability_mode) || "AVAILABLE",
        shortageNote: text(row.shortage_pause_note),
      };
    }).filter((row) => row.code !== "LEM"));
  } catch (error) {
    return caught([], error, "อ่านรายการซอสไม่สำเร็จ");
  }
}

export async function saveBarSauceConfigAction(input: {
  id?: string;
  brandCode: string;
  itemId: string;
  container: string;
  openedDays: number;
  unopenedDays: number;
  qtyBase: number;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings", "master_items_bom"]);
    const db = schemaAdmin().schema("fnb");
    const item = await db.from("items").select("short_code").eq("id", input.itemId).maybeSingle();
    if (text((item.data as { short_code?: string } | null)?.short_code) === "LEM") return result({ ok: false }, "เลมอนสดอยู่เฉพาะหมวดเตรียมวัตถุดิบ");
    const payload = {
      brand_code: input.brandCode,
      item_id: input.itemId,
      container_unit_label: input.container || "ขวด",
      qty_base_per_container: input.qtyBase || null,
      opened_shelf_life_days: input.openedDays,
      unopened_shelf_life_days: input.unopenedDays,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const saved = input.id
      ? await db.from("bar_sauce_configs").update(payload).eq("id", input.id)
      : await db.from("bar_sauce_configs").insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกซอสหน้าบาร์ไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกซอสหน้าบาร์ไม่สำเร็จ");
  }
}

export async function archiveBarSauceConfigAction(input: { id: string; reason: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["sop_shift_settings", "master_items_bom"]);
    const reason = input.reason.trim();
    if (reason.length < 3) return result({ ok: false }, "กรอกสาเหตุการระงับซอส");
    const db = schemaAdmin().schema("fnb");
    const saved = await db.from("bar_sauce_configs").update({
      is_active: false,
      archived_at: new Date().toISOString(),
      archived_by: ctx.userId,
      archive_reason: reason,
    }).eq("id", input.id);
    if (saved.error) return fail({ ok: false }, saved.error, "ระงับซอสไม่สำเร็จ");
    await db.from("master_archive_logs").insert({
      brand_code: "",
      target_domain: "BAR_SAUCE",
      target_id: input.id,
      action_type: "SOFT_ARCHIVED",
      reason,
      referenced_count: 1,
      acted_by: ctx.userId,
      acted_by_name: ctx.displayActorName,
    });
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ระงับซอสไม่สำเร็จ");
  }
}

export async function confirmSauceLotAction(input: {
  branchCode: string;
  brandCode: string;
  workDate: string;
  itemId: string;
  mode: "SEED" | "READY" | "NEW" | "DUMP";
  openedDate?: string;
  stickerExpiry?: string;
  mfgDate?: string;
  wasteQty?: number;
  openNewAfterDump?: boolean;
  actorSource: string;
  brandLock: string;
}): Promise<FnbActionResult<{ ok: boolean; expiresDate: string }>> {
  const blank = { ok: false, expiresDate: "" };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const db = schemaAdmin().schema("fnb");
    const configRow = await db.from("bar_sauce_configs").select("*").eq("brand_code", input.brandCode).eq("item_id", input.itemId).eq("is_active", true).maybeSingle();
    const config = configRow.data as Record<string, unknown> | null;
    const item = await db.from("items").select("short_code").eq("id", input.itemId).maybeSingle();
    if (text((item.data as { short_code?: string } | null)?.short_code) === "LEM") return result(blank, "เลมอนสดไม่อยู่ในหมวดซอสหน้าบาร์");
    const openedDays = positiveShelfDays(config?.opened_shelf_life_days, 7);
    const unopenedDays = positiveShelfDays(config?.unopened_shelf_life_days, openedDays);
    const active = await db.from("bar_active_sauce_lots").select("*").eq("branch_code", input.branchCode).eq("item_id", input.itemId).eq("lot_status", "ACTIVE").limit(1);
    const lot = asRows(active.data)[0] ?? null;
    const today = input.workDate || todayBangkok();
    if (input.mode === "READY") {
      if (!lot) return result(blank, "ยังไม่มีขวดที่เปิดค้าง");
      if (text(lot.bar_expires_date) && text(lot.bar_expires_date) <= today) return result(blank, "ขวดเดิมหมดอายุแล้ว ห้ามใช้ขาย");
      await db.from("bar_sauce_lot_logs").insert({
        branch_code: input.branchCode,
        business_date: today,
        item_id: input.itemId,
        lot_id: text(lot.id),
        action_code: "MORNING_READY_SAME_BOTTLE",
        bar_expires_date: text(lot.bar_expires_date) || null,
        acted_by_user_id: actor.actor.userId,
        acted_by_name: actor.actor.name,
      });
      await db.from("bar_active_sauce_lots").update({
        last_checked_date: today,
        last_checked_at: new Date().toISOString(),
        last_checked_by_name: actor.actor.name,
      }).eq("id", text(lot.id));
      return result({ ok: true, expiresDate: text(lot.bar_expires_date) });
    }
    if (input.mode === "DUMP") {
      if (!lot) return result(blank, "ไม่พบขวดที่ต้องเททิ้ง");
      const qty = Number(input.wasteQty) || 0;
      if (qty <= 0) return result(blank, "ระบุปริมาณที่เหลือทิ้งโดยประมาณ");
      const location = await stockLocation(input.branchCode);
      if (location) {
        await callFnbRpc("record_item_write_off", {
          p_branch_code: input.branchCode,
          p_location_code: location,
          p_work_date: today,
          p_item_id: input.itemId,
          p_write_off_reason: "EXPIRED",
          p_qty_in_count_uom: qty,
          p_display_lot_id: null,
          p_observed_expiry_date: text(lot.bar_expires_date) || null,
          p_is_destroyed_verified: true,
          p_is_vendor_claimable: false,
          p_photo_urls: [],
          p_staff_name: actor.actor.name,
          p_user_id: actor.actor.userId,
          p_notes: "เททิ้งซอสหมดอายุหน้าบาร์",
        });
      }
      await db.from("bar_active_sauce_lots").update({
        lot_status: "EXPIRED_DUMPED",
        waste_discarded_base_qty: qty,
        closed_at: new Date().toISOString(),
        closed_by_name: actor.actor.name,
        close_note: "เททิ้งของหมดอายุ",
      }).eq("id", text(lot.id));
      await db.from("bar_sauce_lot_logs").insert({
        branch_code: input.branchCode,
        business_date: today,
        item_id: input.itemId,
        lot_id: text(lot.id),
        action_code: "EXPIRED_DUMP",
        waste_base_qty: qty,
        acted_by_user_id: actor.actor.userId,
        acted_by_name: actor.actor.name,
      });
      if (!input.openNewAfterDump) return result({ ok: true, expiresDate: "" });
    }
    if (input.mode === "SEED") {
      const opened = input.openedDate || today;
      const expires = input.stickerExpiry || addDays(opened, openedDays);
      if (lot) {
        await db.from("bar_active_sauce_lots").update({ lot_status: "CONSUMED", closed_at: new Date().toISOString(), closed_by_name: actor.actor.name, close_note: "ตั้งค่าขวดเริ่มต้นใหม่" }).eq("id", text(lot.id));
      }
      const inserted = await db.from("bar_active_sauce_lots").insert({
        brand_code: input.brandCode,
        branch_code: input.branchCode,
        item_id: input.itemId,
        lot_status: "ACTIVE",
        open_mode: "INITIAL_BAR_SETUP_NO_DEDUCT",
        container_unit_label: text(config?.container_unit_label) || "ขวด",
        opened_date: opened,
        opened_at: new Date().toISOString(),
        bar_expires_date: expires,
        stock_deducted_base_qty: 0,
        opened_by_user_id: actor.actor.userId,
        opened_by_name: actor.actor.name,
      });
      if (inserted.error) return fail(blank, inserted.error, "ตั้งค่าขวดเริ่มต้นไม่สำเร็จ");
      await db.from("bar_sauce_lot_logs").insert({
        branch_code: input.branchCode,
        business_date: today,
        item_id: input.itemId,
        lot_id: null,
        action_code: "BASELINE_SEED",
        bar_expires_date: expires,
        stock_deducted_base_qty: 0,
        acted_by_user_id: actor.actor.userId,
        acted_by_name: actor.actor.name,
      });
      return result({ ok: true, expiresDate: expires });
    }
    const mfg = input.mfgDate || "";
    if (!mfg) return result(blank, "กรอกวันผลิตบนฉลาก");
    const unopenedExpiry = addDays(mfg, unopenedDays);
    const openedExpiry = addDays(today, openedDays);
    const expires = unopenedExpiry < openedExpiry ? unopenedExpiry : openedExpiry;
    const issued = await callFnbRpc("issue_bar_wip_batch", {
      p_branch_code: input.branchCode,
      p_work_date: today,
      p_shift_instance: "SHIFT_1",
      p_batch_kind: "OPEN_ITEM",
      p_prep_base_code: null,
      p_item_id: input.itemId,
      p_brew_portion_mode: "FULL_RECIPE",
      p_pack_qty: 1,
      p_staff_name: actor.actor.name,
      p_line_user_id: actor.actor.lineUserId,
      p_photo_urls: [],
      p_notes: `วันผลิต ${mfg} หมดอายุ ${expires}`,
      p_source_ref_type: "BAR_SAUCE_LOT",
      p_source_ref_id: null,
    });
    if (issued.error) return fail(blank, issued.error, "เบิกขวดใหม่ไม่สำเร็จ");
    const body = issued.data && typeof issued.data === "object" ? issued.data as Record<string, unknown> : {};
    if (body.ok === false) return result(blank, text(body.error) || "เบิกขวดใหม่ไม่สำเร็จ");
    if (lot && input.mode !== "DUMP") {
      await db.from("bar_active_sauce_lots").update({ lot_status: "CONSUMED", closed_at: new Date().toISOString(), closed_by_name: actor.actor.name, close_note: "ขวดเดิมหมด" }).eq("id", text(lot.id));
    }
    const baseQty = num(config?.qty_base_per_container) || 1;
    const inserted = await db.from("bar_active_sauce_lots").insert({
      brand_code: input.brandCode,
      branch_code: input.branchCode,
      item_id: input.itemId,
      lot_status: "ACTIVE",
      open_mode: "NEW_BOTTLE_STOCK_DEDUCT",
      container_unit_label: text(config?.container_unit_label) || "ขวด",
      mfg_date: mfg,
      opened_date: today,
      opened_at: new Date().toISOString(),
      unopened_expires_date: unopenedExpiry,
      bar_expires_date: expires,
      stock_deducted_base_qty: baseQty,
      opened_by_user_id: actor.actor.userId,
      opened_by_name: actor.actor.name,
    });
    if (inserted.error) return fail(blank, inserted.error, "บันทึกขวดใหม่ไม่สำเร็จ");
    await db.from("bar_sauce_lot_logs").insert({
      branch_code: input.branchCode,
      business_date: today,
      item_id: input.itemId,
      lot_id: null,
      action_code: "OPEN_NEW_BOTTLE",
      mfg_date: mfg,
      bar_expires_date: expires,
      stock_deducted_base_qty: baseQty,
      acted_by_user_id: actor.actor.userId,
      acted_by_name: actor.actor.name,
    });
    const { resolveShortageAfterRestock } = await import("@/lib/actions/fnb-shortage");
    await resolveShortageAfterRestock({
      branchCode: input.branchCode,
      brandCode: input.brandCode,
      workDate: today,
      targetKey: input.itemId,
      itemId: input.itemId,
      actorName: actor.actor.name,
    });
    return result({ ok: true, expiresDate: expires });
  } catch (error) {
    return caught(blank, error, "บันทึกขวดซอสไม่สำเร็จ");
  }
}

export async function syncBarSauceLotFromIssue(input: { branchCode: string; brandCode: string; itemId: string; workDate: string; actorName: string; actorId: string }): Promise<string> {
  const db = schemaAdmin().schema("fnb");
  const config = await db.from("bar_sauce_configs").select("brand_code,opened_shelf_life_days,container_unit_label,qty_base_per_container").eq("item_id", input.itemId).eq("is_active", true).limit(8);
  const rows = asRows(config.data);
  const row = rows.find((item) => text(item.brand_code) === input.brandCode && positiveShelfDays(item.opened_shelf_life_days) > 0) ?? rows.find((item) => positiveShelfDays(item.opened_shelf_life_days) > 0);
  if (!row) return "";
  const days = positiveShelfDays(row.opened_shelf_life_days);
  if (days <= 0) return "";
  const expires = addDays(input.workDate, days);
  const current = await db.from("bar_active_sauce_lots").select("id").eq("branch_code", input.branchCode).eq("item_id", input.itemId).eq("lot_status", "ACTIVE").limit(5);
  for (const lot of asRows(current.data)) {
    await db.from("bar_active_sauce_lots").update({ lot_status: "CONSUMED", closed_at: new Date().toISOString(), closed_by_name: input.actorName, close_note: "เบิกขวดใหม่ระหว่างวัน" }).eq("id", text(lot.id));
  }
  await db.from("bar_active_sauce_lots").insert({
    brand_code: input.brandCode,
    branch_code: input.branchCode,
    item_id: input.itemId,
    lot_status: "ACTIVE",
    open_mode: "NEW_BOTTLE_STOCK_DEDUCT",
    container_unit_label: text(row.container_unit_label) || "ขวด",
    opened_date: input.workDate,
    opened_at: new Date().toISOString(),
    bar_expires_date: expires,
    stock_deducted_base_qty: num(row.qty_base_per_container) || 1,
    opened_by_name: input.actorName,
    opened_by_user_id: input.actorId || null,
  });
  const sticker = `หมดอายุ ${formatFnbDateYYMMDD(expires)}`;
  const batches = await db.from("bar_wip_batches").select("id,created_at").eq("branch_code", input.branchCode).eq("item_id", input.itemId).eq("work_date", input.workDate).eq("batch_kind", "OPEN_ITEM").limit(20);
  const latest = asRows(batches.data).sort((left, right) => text(right.created_at).localeCompare(text(left.created_at)))[0];
  if (latest) {
    await db.from("bar_wip_batches").update({
      expires_at: `${expires}T16:59:59+07:00`,
      sticker_label_text: sticker,
      shelf_life_mode: "DAYS_AFTER_OPEN",
    }).eq("id", text(latest.id));
  }
  return expires;
}

export async function sauceLotsForBoard(branchCode: string, brandCode: string, workDate: string): Promise<{ itemId: string; openedDate: string; expiresDate: string; daysLeft: number; expired: boolean; lotId: string; openMode: string }[]> {
  const db = schemaAdmin().schema("fnb");
  const [listed, configs] = await Promise.all([
    db.from("bar_active_sauce_lots").select("id,item_id,opened_date,bar_expires_date,lot_status,open_mode").eq("branch_code", branchCode).eq("lot_status", "ACTIVE").limit(40),
    db.from("bar_sauce_configs").select("item_id,brand_code,opened_shelf_life_days").eq("is_active", true).limit(80),
  ]);
  const daysByItem = new Map<string, number>();
  for (const row of asRows(configs.data)) {
    const days = positiveShelfDays(row.opened_shelf_life_days);
    const itemId = text(row.item_id);
    const current = daysByItem.get(itemId) ?? 0;
    if (text(row.brand_code) === brandCode && days > 0) daysByItem.set(itemId, days);
    else if (days > current) daysByItem.set(itemId, days);
  }
  return asRows(listed.data).map((row) => {
    const itemId = text(row.item_id);
    const expires = correctOpenedExpiry(text(row.opened_date), text(row.bar_expires_date), daysByItem.get(itemId) ?? 0);
    return {
      itemId: text(row.item_id),
      lotId: text(row.id),
      openedDate: text(row.opened_date),
      expiresDate: expires,
      daysLeft: expires ? daysBetween(workDate, expires) : 0,
      expired: Boolean(expires) && expires <= workDate,
      openMode: text(row.open_mode),
    };
  }).filter(() => Boolean(brandCode || branchCode));
}
