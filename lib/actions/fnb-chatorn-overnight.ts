"use server";

import { resolveFnbActor } from "@/lib/fnb/actor";
import { addFnbCalendarDays } from "@/lib/fnb/date-format";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text } from "@/lib/fnb/rows";
import { verifyShiftWriteAccess } from "@/lib/fnb/shift-guard";
import { signFnbOperationsPhotos } from "@/lib/fnb/sign-operations-photo";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { issueCatchWeightProduceSliceAction } from "@/lib/actions/fnb-produce";
import { computeChatornBaseBalance, type ChatornBaseCarryItemContext } from "@/lib/system/pure/chatorn-base-carry";
import type { FnbActionResult } from "@/types/fnb";

function aliveBatch(row: Record<string, unknown>): boolean {
  if (row.is_voided_duplicate === true) return false;
  if (text(row.voided_at)) return false;
  const status = text(row.batch_status).toUpperCase();
  return status !== "VOID" && status !== "VOIDED";
}

function daysBetween(fromDate: string, toDate: string): number {
  const fromMs = Date.parse(`${fromDate.slice(0, 10)}T00:00:00Z`);
  const toMs = Date.parse(`${toDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 999;
  return Math.round((toMs - fromMs) / 86_400_000);
}

function photoList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((url) => text(url)).filter(Boolean) : [];
}

function rpcBody(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" ? data as Record<string, unknown> : {};
}

async function assistOverride(branchCode: string, assistReason?: string): Promise<boolean> {
  const gate = await requireFnbStoreOperationAccess(branchCode);
  if (!gate.ok) return false;
  const reason = (assistReason || "").trim();
  const manager = gate.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
  return reason.length >= 3 && (isFnbExecutive(gate.ctx, "CHATORN") || manager);
}

async function loadCarryRows(branchCode: string, workDate: string): Promise<Record<string, unknown>[]> {
  const listed = await schemaAdmin().schema("fnb").from("prep_base_carry_logs")
    .select("*")
    .eq("branch_code", branchCode)
    .lte("work_date", workDate)
    .gte("work_date", addFnbCalendarDays(workDate, -10))
    .order("work_date", { ascending: false })
    .limit(80);
  return asRows(listed.data);
}

function priorCarry(rows: Record<string, unknown>[], baseCode: string, workDate: string, shelfLifeDays: number): Record<string, unknown> | null {
  const maxAge = Math.max(1, shelfLifeDays || 3);
  return rows.find((row) => {
    const day = text(row.work_date).slice(0, 10);
    return text(row.base_code) === baseCode && day < workDate && daysBetween(day, workDate) <= maxAge;
  }) ?? null;
}

function todayCarry(rows: Record<string, unknown>[], baseCode: string, workDate: string): Record<string, unknown> | null {
  return rows.find((row) => text(row.base_code) === baseCode && text(row.work_date).slice(0, 10) === workDate) ?? null;
}

function missingOvernightCarryColumn(error: { message?: string } | null): boolean {
  return text(error?.message).includes("is_daily_overnight_carry");
}

async function listChatornOvernightCarryBases(selectCols: string, ordered: boolean) {
  const db = schemaAdmin().schema("fnb");
  let query = db.from("prep_bases").select(selectCols).eq("brand_code", "CHATORN").eq("is_active", true).neq("is_daily_overnight_carry", false);
  if (ordered) query = query.order("sort_order", { ascending: true });
  const listed = await query.limit(20);
  if (listed.error && missingOvernightCarryColumn(listed.error)) {
    let fallback = db.from("prep_bases").select(selectCols).eq("brand_code", "CHATORN").eq("is_active", true);
    if (ordered) fallback = fallback.order("sort_order", { ascending: true });
    return fallback.limit(20);
  }
  return listed;
}

function openingFromPrepPayload(payload: Record<string, unknown> | null, baseCode: string): number | null {
  const bases = Array.isArray(payload?.bases) ? payload.bases : [];
  for (const item of bases) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (text(rec.code) !== baseCode) continue;
    if (rec.totalMorningMl != null) return num(rec.totalMorningMl);
    if (rec.ml != null) return num(rec.ml);
  }
  return null;
}

export async function getChatornBaseCarryContextAction(input: {
  branchCode: string;
  workDate: string;
  actorSource: string;
}): Promise<FnbActionResult<{ bases: ChatornBaseCarryItemContext[]; closingPhotoUrls: string[] }>> {
  const blank = { bases: [] as ChatornBaseCarryItemContext[], closingPhotoUrls: [] as string[] };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: "CHATORN", branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const db = schemaAdmin().schema("fnb");
    const [basesListed, carryRows, batchesListed, openingListed] = await Promise.all([
      listChatornOvernightCarryBases("base_code,base_name_th,yield_qty_ml,open_shelf_life_value,open_shelf_life_mode,availability_mode,shortage_pause_note,sort_order,is_active,brand_code", true),
      loadCarryRows(input.branchCode, input.workDate),
      db.from("bar_wip_batches").select("prep_base_code,actual_usable_qty,source_ref_type,is_voided_duplicate,voided_at,batch_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("batch_kind", "PREP_BASE").limit(80),
      db.from("daily_stage_section_confirmations").select("payload_json").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("stage_code", "OPENING").eq("section_key", "SEC_1_PREP").maybeSingle(),
    ]);
    if (basesListed.error) return fail(blank, basesListed.error, "อ่านเบสชาทรไม่สำเร็จ");
    const openingPayload = openingListed.data && typeof openingListed.data === "object"
      ? ((openingListed.data as { payload_json?: unknown }).payload_json && typeof (openingListed.data as { payload_json?: unknown }).payload_json === "object"
        ? (openingListed.data as { payload_json: Record<string, unknown> }).payload_json
        : null)
      : null;
    const todayBatches = asRows(batchesListed.data).filter(aliveBatch);
    const closingPhotos = [...new Set(carryRows.filter((row) => text(row.work_date).slice(0, 10) === input.workDate).flatMap((row) => photoList(row.photo_urls)))];
    const signedClosing = closingPhotos.length > 0 ? await signFnbOperationsPhotos(closingPhotos) : [];
    const bases: ChatornBaseCarryItemContext[] = [];
    for (const base of asRows(basesListed.data)) {
      const baseCode = text(base.base_code);
      if (baseCode === "PL" || text(base.open_shelf_life_mode) === "DAILY_EOD") continue;
      const shelfLifeDays = Math.max(1, num(base.open_shelf_life_value) || 3);
      const prior = priorCarry(carryRows, baseCode, input.workDate, shelfLifeDays);
      const tonight = todayCarry(carryRows, baseCode, input.workDate);
      const carryFromLastNightMl = num(prior?.carry_to_tomorrow_ml);
      const morningConfirmed = prior?.morning_confirmed_ml == null || prior?.morning_confirmed_ml === "" ? null : num(prior.morning_confirmed_ml);
      const morningAddedMl = num(prior?.morning_added_ml);
      const payloadOpening = openingFromPrepPayload(openingPayload, baseCode);
      const openingAvailableMl = morningConfirmed != null
        ? morningConfirmed + morningAddedMl
        : (payloadOpening != null ? payloadOpening : carryFromLastNightMl);
      const middayBrewedMl = todayBatches
        .filter((row) => text(row.prep_base_code) === baseCode)
        .filter((row) => {
          const source = text(row.source_ref_type);
          return source !== "CLOSING_OVERNIGHT_PREP" && source !== "OPENING_MORNING_ADD" && source !== "WIP_EVENING_OVERNIGHT_PREP";
        })
        .reduce((sum, row) => sum + num(row.actual_usable_qty), 0);
      const preLoggedEveningSteepMl = todayBatches
        .filter((row) => text(row.prep_base_code) === baseCode && text(row.source_ref_type) === "WIP_EVENING_OVERNIGHT_PREP")
        .reduce((sum, row) => sum + num(row.actual_usable_qty), 0);
      const tonightPhotos = tonight ? await signFnbOperationsPhotos(photoList(tonight.photo_urls)) : [];
      bases.push({
        baseCode,
        baseNameTh: text(base.base_name_th) || baseCode,
        yieldQtyMl: num(base.yield_qty_ml),
        shelfLifeDays,
        availabilityMode: text(base.availability_mode) || "AVAILABLE",
        shortageNote: text(base.shortage_pause_note),
        carryFromLastNightMl,
        lastNightLeftoverMl: num(prior?.leftover_good_ml),
        lastNightOvernightBrewedMl: num(prior?.brewed_tonight_ml),
        carrySourceDate: prior ? text(prior.work_date).slice(0, 10) : null,
        morningConfirmedMl: morningConfirmed,
        morningAddedMl,
        openingAvailableMl,
        middayBrewedMl,
        preLoggedEveningSteepMl,
        savedTonight: tonight ? {
          leftoverGoodMl: num(tonight.leftover_good_ml),
          discardedExpiredMl: num(tonight.discarded_expired_ml),
          brewedTonightMl: num(tonight.brewed_tonight_ml),
          carryToTomorrowMl: num(tonight.carry_to_tomorrow_ml),
          impliedConsumedMl: num(tonight.implied_consumed_ml),
          photoUrls: tonightPhotos,
          notes: text(tonight.notes),
          recordedByName: text(tonight.recorded_by_name),
          updatedAt: text(tonight.updated_at),
        } : null,
      });
    }
    return result({ bases, closingPhotoUrls: signedClosing });
  } catch (error) {
    return caught(blank, error, "อ่านยอดเบสยกข้ามคืนไม่สำเร็จ");
  }
}

export async function confirmChatornMorningBaseCarryAction(input: {
  branchCode: string;
  workDate: string;
  actorSource: string;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
  enteredByName?: string;
  isEdit?: boolean;
  editReason?: string;
  assistReason?: string;
  basePhotoUrl?: string;
  producePhotoUrl?: string;
  lines: { baseCode: string; confirmedCarryMl: number; morningAddMl: number }[];
  fruits: { itemId: string; code: string; name: string; label: string; usablePerPiece: number; pieces: number; grams: number }[];
}): Promise<FnbActionResult<{ ok: boolean; stickers: string[] }>> {
  const blank = { ok: false, stickers: [] as string[] };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: "CHATORN", branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, "CHATORN");
    if (locked) return result(blank, locked);
    const override = await assistOverride(input.branchCode, input.assistReason);
    const blocked = await verifyShiftWriteAccess({
      branchCode: input.branchCode,
      workDate: input.workDate,
      targetShift: "SHIFT_1",
      userId: actor.actor.userId || "",
      clientShiftSlot: input.clientShiftSlot,
      isSupervisorOverride: override,
    });
    if (blocked) return result(blank, blocked);
    const db = schemaAdmin().schema("fnb");
    const basesListed = await listChatornOvernightCarryBases("base_code,base_name_th,yield_qty_ml,open_shelf_life_value,open_shelf_life_mode", false);
    if (basesListed.error) return fail(blank, basesListed.error, "อ่านเบสชาทรไม่สำเร็จ");
    const bases = asRows(basesListed.data).filter((row) => text(row.base_code) !== "PL" && text(row.open_shelf_life_mode) !== "DAILY_EOD");
    const carryRows = await loadCarryRows(input.branchCode, input.workDate);
    if (input.isEdit) {
      const listed = await db.from("bar_wip_batches").select("id,source_ref_type,is_voided_duplicate,voided_at,batch_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_instance", "SHIFT_1").limit(80);
      const targets = asRows(listed.data).filter((row) => {
        const source = text(row.source_ref_type);
        return (source === "OPENING_MORNING_ADD" || source === "FRUIT_SLICE_ISSUE") && aliveBatch(row);
      });
      for (const row of targets) {
        const voided = await callFnbRpc("void_bar_wip_batch_with_reversal", {
          p_batch_id: text(row.id),
          p_void_reason: (input.editReason || input.assistReason || "แก้ไขหมวดที่ 1 ชาทร").trim(),
          p_actor_name: actor.actor.name,
          p_actor_user_id: actor.actor.userId,
        });
        if (voided.error) return fail(blank, voided.error, "คืนสต็อกชุดเช้าเดิมไม่สำเร็จ");
        const body = rpcBody(voided.data);
        if (body.ok !== true) return result(blank, text(body.error) || "คืนสต็อกชุดเช้าเดิมไม่สำเร็จ");
      }
    }
    const stickers: string[] = [];
    const payloadBases: Record<string, unknown>[] = [];
    for (const line of input.lines) {
      const base = bases.find((row) => text(row.base_code) === line.baseCode);
      if (!base) return result(blank, `ไม่พบเบส ${line.baseCode}`);
      const confirmedCarryMl = Math.max(0, Math.round(num(line.confirmedCarryMl)));
      const morningAddMl = Math.max(0, Math.round(num(line.morningAddMl)));
      const yieldQtyMl = Math.max(num(base.yield_qty_ml), 1);
      let linkedBatchId: string | null = null;
      if (morningAddMl > 0) {
        if (!text(input.basePhotoUrl)) return result(blank, "กรุณาถ่ายรูปเบสที่ต้มเสริมตอนเช้าก่อนยืนยัน");
        const ratio = Number((morningAddMl / yieldQtyMl).toFixed(6));
        const issued = await callFnbRpc("issue_bar_wip_batch", {
          p_branch_code: input.branchCode,
          p_work_date: input.workDate,
          p_shift_instance: "SHIFT_1",
          p_batch_kind: "PREP_BASE",
          p_prep_base_code: line.baseCode,
          p_brew_portion_mode: "FULL_RECIPE",
          p_pack_qty: ratio,
          p_staff_name: actor.actor.name,
          p_line_user_id: actor.actor.lineUserId,
          p_photo_urls: input.basePhotoUrl ? [input.basePhotoUrl] : [],
          p_notes: "ต้มเสริมรอบเปิดร้านเช้า",
          p_source_ref_type: "OPENING_MORNING_ADD",
        });
        if (issued.error) return fail(blank, issued.error, `ต้มเสริม ${line.baseCode} ไม่สำเร็จ`);
        const body = rpcBody(issued.data);
        if (body.ok === false) return result(blank, text(body.error) || `ต้มเสริม ${line.baseCode} ไม่สำเร็จ`);
        linkedBatchId = text(body.batch_id) || null;
        if (text(body.sticker_label_text)) stickers.push(text(body.sticker_label_text));
      }
      const prior = priorCarry(carryRows, line.baseCode, input.workDate, Math.max(1, num(base.open_shelf_life_value) || 3));
      if (prior) {
        const updated = await db.from("prep_base_carry_logs").update({
          morning_confirmed_ml: confirmedCarryMl,
          morning_added_ml: morningAddMl,
          morning_linked_wip_batch_id: linkedBatchId,
          morning_confirmed_by: input.enteredByName || actor.actor.name,
          morning_confirmed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq("id", text(prior.id));
        if (updated.error) return fail(blank, updated.error, "บันทึกตรวจรับเบสเช้าไม่สำเร็จ");
      }
      payloadBases.push({
        code: line.baseCode,
        name: text(base.base_name_th) || line.baseCode,
        portion: morningAddMl > 0 ? String(Number((morningAddMl / yieldQtyMl).toFixed(4))) : (confirmedCarryMl > 0 ? "CARRY_OVER" : "SKIP_EXISTING"),
        ml: confirmedCarryMl + morningAddMl,
        carryFromNightMl: confirmedCarryMl,
        morningAddedMl: morningAddMl,
      });
    }
    const sliced = input.fruits.filter((fruit) => Math.trunc(num(fruit.pieces)) > 0);
    for (const fruit of sliced) {
      const saved = await issueCatchWeightProduceSliceAction({
        branch_code: input.branchCode,
        work_date: input.workDate,
        shift_instance: "SHIFT_1",
        item_id: fruit.itemId,
        piece_count: Math.trunc(num(fruit.pieces)),
        actual_sliced_grams: num(fruit.grams) > 0 ? num(fruit.grams) : null,
        photo_urls: input.producePhotoUrl ? [input.producePhotoUrl] : [],
        notes: `หั่น${fruit.name} ${Math.trunc(num(fruit.pieces))} ${fruit.label}`,
        actor_source: input.actorSource,
        brand_lock: "CHATORN",
      });
      if (saved.error || !saved.data.ok) return result(blank, saved.error || saved.data.message || `บันทึกหั่น${fruit.name}ไม่สำเร็จ`);
    }
    const confirmed = await confirmStageSectionAction({
      branchCode: input.branchCode,
      workDate: input.workDate,
      stageCode: "OPENING",
      sectionKey: "SEC_1_PREP",
      sectionTitle: "หมวดที่ 1: ตรวจรับเบสยกยอดข้ามคืนและเตรียมวัตถุดิบเปิดร้าน",
      photoUrls: [input.basePhotoUrl, input.producePhotoUrl].filter((url): url is string => Boolean(url)),
      actorSource: input.actorSource,
      brandLock: "CHATORN",
      shiftSlot: "SHIFT_1",
      clientShiftSlot: input.clientShiftSlot,
      enteredByName: input.enteredByName,
      isEdit: input.isEdit,
      editReason: input.editReason,
      assistReason: input.assistReason,
      payload: {
        bases: payloadBases,
        produce: sliced.map((fruit) => ({
          id: fruit.itemId,
          code: fruit.code,
          name: fruit.name,
          pieces: Math.trunc(num(fruit.pieces)),
          grams: num(fruit.grams),
          label: fruit.label,
          usable: num(fruit.grams) > 0 ? num(fruit.grams) : Math.trunc(num(fruit.pieces)) * fruit.usablePerPiece,
          estimated: !(num(fruit.grams) > 0),
        })),
        basePhotoUrl: input.basePhotoUrl || null,
        producePhotoUrl: input.producePhotoUrl || null,
      },
    });
    if (confirmed.error || !confirmed.data.ok) return result(blank, confirmed.error || "ยืนยันหมวดที่ 1 ไม่สำเร็จ");
    return result({ ok: true, stickers });
  } catch (error) {
    return caught(blank, error, "ยืนยันรับยอดเบสเปิดร้านไม่สำเร็จ");
  }
}

export async function saveChatornClosingBaseCarryAction(input: {
  branchCode: string;
  workDate: string;
  actorSource: string;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
  enteredByName?: string;
  isEdit?: boolean;
  editReason?: string;
  assistReason?: string;
  photoUrl: string;
  notes?: string;
  lines: { baseCode: string; leftoverGoodMl: number; discardedExpiredMl: number; brewedTonightMl: number }[];
}): Promise<FnbActionResult<{ ok: boolean; stickers: string[] }>> {
  const blank = { ok: false, stickers: [] as string[] };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: "CHATORN", branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, "CHATORN");
    if (locked) return result(blank, locked);
    const override = await assistOverride(input.branchCode, input.assistReason);
    const blocked = await verifyShiftWriteAccess({
      branchCode: input.branchCode,
      workDate: input.workDate,
      targetShift: "SHIFT_2",
      userId: actor.actor.userId || "",
      clientShiftSlot: input.clientShiftSlot,
      isSupervisorOverride: override,
    });
    if (blocked) return result(blank, blocked);
    const photoUrl = text(input.photoUrl);
    if (!photoUrl) return result(blank, "กรุณาถ่ายรูปชุดขวดเบสคงเหลือและเบสที่ต้มบ่มแช่เย็นก่อนบันทึก");
    const context = await getChatornBaseCarryContextAction({ branchCode: input.branchCode, workDate: input.workDate, actorSource: input.actorSource });
    if (context.error) return result(blank, context.error);
    const existingRows = (await loadCarryRows(input.branchCode, input.workDate)).filter((row) => text(row.work_date).slice(0, 10) === input.workDate);
    const db = schemaAdmin().schema("fnb");
    const stickers: string[] = [];
    const summaryLines: Record<string, unknown>[] = [];
    for (const line of input.lines) {
      const base = context.data.bases.find((row) => row.baseCode === line.baseCode);
      if (!base) return result(blank, `ไม่พบเบส ${line.baseCode}`);
      const leftoverGoodMl = Math.max(0, Math.round(num(line.leftoverGoodMl)));
      const discardedExpiredMl = Math.max(0, Math.round(num(line.discardedExpiredMl)));
      const additionalClosingBrewMl = Math.max(0, Math.round(num(line.brewedTonightMl)));
      const preLoggedEveningSteepMl = Math.max(0, Math.round(num(base.preLoggedEveningSteepMl)));
      const existing = existingRows.find((row) => text(row.base_code) === line.baseCode) ?? null;
      let linkedBatchId = text(existing?.linked_wip_batch_id) || null;
      let linkedBatchQty = 0;
      if (linkedBatchId) {
        const linked = await db.from("bar_wip_batches").select("actual_usable_qty,source_ref_type,is_voided_duplicate,voided_at,batch_status").eq("id", linkedBatchId).maybeSingle();
        const linkedRow = linked.data && typeof linked.data === "object" ? linked.data as Record<string, unknown> : null;
        if (linkedRow && aliveBatch(linkedRow) && text(linkedRow.source_ref_type) === "CLOSING_OVERNIGHT_PREP") {
          linkedBatchQty = num(linkedRow.actual_usable_qty);
        } else {
          linkedBatchId = null;
        }
      }
      if (linkedBatchId && Math.abs(linkedBatchQty - additionalClosingBrewMl) > 0.5) {
        const voided = await callFnbRpc("void_bar_wip_batch_with_reversal", {
          p_batch_id: linkedBatchId,
          p_void_reason: (input.editReason || "").trim() || "แก้ไขยอดต้มเบสบ่มข้ามคืนตอนปิดร้าน",
          p_actor_name: actor.actor.name,
          p_actor_user_id: actor.actor.userId,
        });
        if (voided.error) return fail(blank, voided.error, "คืนสต็อกชุดต้มเมื่อคืนไม่สำเร็จ");
        const body = rpcBody(voided.data);
        if (body.ok !== true) return result(blank, text(body.error) || "คืนสต็อกชุดต้มเมื่อคืนไม่สำเร็จ");
        linkedBatchId = null;
      }
      const ratio = Number((additionalClosingBrewMl / Math.max(base.yieldQtyMl, 1)).toFixed(6));
      if (additionalClosingBrewMl > 0 && !linkedBatchId) {
        const issued = await callFnbRpc("issue_bar_wip_batch", {
          p_branch_code: input.branchCode,
          p_work_date: input.workDate,
          p_shift_instance: "SHIFT_2",
          p_batch_kind: "PREP_BASE",
          p_prep_base_code: line.baseCode,
          p_brew_portion_mode: "FULL_RECIPE",
          p_pack_qty: ratio,
          p_staff_name: actor.actor.name,
          p_line_user_id: actor.actor.lineUserId,
          p_photo_urls: [photoUrl],
          p_notes: "ต้มบ่มข้ามคืนรอบปิดร้านเตรียมขายพรุ่งนี้",
          p_source_ref_type: "CLOSING_OVERNIGHT_PREP",
        });
        if (issued.error) return fail(blank, issued.error, `ต้มบ่มข้ามคืน ${line.baseCode} ไม่สำเร็จ`);
        const body = rpcBody(issued.data);
        if (body.ok === false) return result(blank, text(body.error) || `ต้มบ่มข้ามคืน ${line.baseCode} ไม่สำเร็จ`);
        linkedBatchId = text(body.batch_id) || null;
        if (text(body.sticker_label_text)) stickers.push(text(body.sticker_label_text));
      }
      const bal = computeChatornBaseBalance({
        openingAvailableMl: base.openingAvailableMl,
        middayBrewedMl: base.middayBrewedMl,
        leftoverGoodMl,
        discardedExpiredMl,
        preLoggedEveningSteepMl,
        brewedTonightMl: additionalClosingBrewMl,
      });
      const totalBrewedTonightMl = preLoggedEveningSteepMl + additionalClosingBrewMl;
      const totalRatio = Number((totalBrewedTonightMl / Math.max(base.yieldQtyMl, 1)).toFixed(6));
      const saved = await db.from("prep_base_carry_logs").upsert({
        brand_code: "CHATORN",
        branch_code: input.branchCode,
        work_date: input.workDate,
        next_work_date: addFnbCalendarDays(input.workDate, 1),
        base_code: line.baseCode,
        base_name_th: base.baseNameTh,
        opening_available_ml: base.openingAvailableMl,
        midday_brewed_ml: base.middayBrewedMl,
        leftover_good_ml: leftoverGoodMl,
        discarded_expired_ml: discardedExpiredMl,
        implied_consumed_ml: bal.impliedConsumedMl,
        brewed_tonight_ml: totalBrewedTonightMl,
        brewed_pack_ratio: totalBrewedTonightMl > 0 ? totalRatio : 0,
        linked_wip_batch_id: linkedBatchId,
        carry_to_tomorrow_ml: bal.carryToTomorrowMl,
        photo_urls: [photoUrl],
        notes: input.notes?.trim() || null,
        recorded_by_name: input.enteredByName || actor.actor.name,
        recorded_by_user_id: actor.actor.userId,
        updated_at: new Date().toISOString(),
      }, { onConflict: "branch_code,work_date,base_code" });
      if (saved.error) return fail(blank, saved.error, "บันทึกยอดเบสคงเหลือไม่สำเร็จ");
      summaryLines.push({
        code: line.baseCode,
        name: base.baseNameTh,
        leftoverGoodMl,
        discardedExpiredMl,
        brewedTonightMl: totalBrewedTonightMl,
        carryToTomorrowMl: bal.carryToTomorrowMl,
        impliedConsumedMl: bal.impliedConsumedMl,
      });
    }
    const confirmed = await confirmStageSectionAction({
      branchCode: input.branchCode,
      workDate: input.workDate,
      stageCode: "CLOSING",
      sectionKey: "CLOSE_4_WASTE",
      sectionTitle: "หมวดที่ 4 ปิดร้าน: บันทึกเบสคงเหลือยกยอด & ต้มเบสบ่มข้ามคืน",
      photoUrls: [photoUrl],
      actorSource: input.actorSource,
      brandLock: "CHATORN",
      shiftSlot: "SHIFT_2",
      clientShiftSlot: input.clientShiftSlot,
      enteredByName: input.enteredByName,
      isEdit: input.isEdit,
      editReason: input.editReason,
      assistReason: input.assistReason,
      payload: { chatorn_overnight_carry: summaryLines },
    });
    if (confirmed.error || !confirmed.data.ok) return result(blank, confirmed.error || "ยืนยันหมวดที่ 4 ไม่สำเร็จ");
    return result({ ok: true, stickers });
  } catch (error) {
    return caught(blank, error, "บันทึกเบสคงเหลือข้ามคืนไม่สำเร็จ");
  }
}
