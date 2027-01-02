"use server";

import { resolveFnbActor } from "@/lib/fnb/actor";
import { correctOpenedExpiry, formatFnbDateYYMMDD, positiveShelfDays } from "@/lib/fnb/date-format";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { requireAnyFnbModule, requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import { signFnbOperationsPhotos } from "@/lib/fnb/sign-operations-photo";
import { schemaAdmin } from "@/lib/holding/schema-db";
import type {
  FnbActionResult,
  FnbBrandCode,
  FnbClosingWipContext,
  FnbOpenShelfMode,
  FnbOpenShelfRule,
  FnbWipBatchRow,
  FnbWipBoard,
  FnbWipCostRow,
} from "@/types/fnb";

const MODES = new Set<FnbOpenShelfMode>(["DAILY_EOD", "HOURS_AFTER_OPEN", "DAYS_AFTER_OPEN", "NONE"]);
const LOCKED = new Set(["JT", "BT", "MMK", "ML", "LEM"]);
const OPENING_PREP = new Set(["OP_BREW_JT", "OP_BREW_BT", "OP_MIX_MATCHA"]);

function brandOf(value: unknown): FnbBrandCode | null {
  const brand = text(value);
  return brand === "LUCKY_CUP" || brand === "CHATORN" ? brand : null;
}

function keepsBrand(_label: string, scope: string, brand: FnbBrandCode | null): boolean {
  if (scope !== "LUCKY_CUP" && scope !== "CHATORN") return false;
  return !brand || scope === brand;
}

function aliveBatch(row: Record<string, unknown>): boolean {
  if (row.is_voided_duplicate === true) return false;
  if (text(row.voided_at)) return false;
  const status = text(row.batch_status).toUpperCase();
  return status !== "VOID" && status !== "VOIDED";
}

function mapBatch(row: Record<string, unknown>, label: string, hideCost: boolean): FnbWipBatchRow {
  const photos = Array.isArray(row.open_photo_urls) ? row.open_photo_urls.map((url) => text(url)).filter(Boolean) : [];
  return {
    id: text(row.id),
    batch_no: text(row.batch_no),
    batch_kind: text(row.batch_kind),
    prep_base_code: row.prep_base_code == null ? null : text(row.prep_base_code),
    item_id: row.item_id == null ? null : text(row.item_id),
    item_label: label,
    brew_portion_mode: text(row.brew_portion_mode),
    packs_deducted: num(row.packs_deducted),
    actual_usable_qty: num(row.actual_usable_qty),
    recipe_uom: text(row.recipe_uom),
    total_issued_cost_thb: hideCost ? 0 : num(row.total_issued_cost_thb),
    unbrewed_rule_cost_thb: hideCost ? 0 : num(row.unbrewed_rule_cost_thb),
    shelf_life_mode: text(row.shelf_life_mode),
    opened_at: text(row.opened_at),
    expires_at: text(row.expires_at),
    sticker_label_text: (() => {
      const sticker = row.sticker_label_text == null ? null : text(row.sticker_label_text);
      const source = text(row.source_ref_type);
      if (source !== "WIP_EVENING_OVERNIGHT_PREP" && source !== "CLOSING_OVERNIGHT_PREP") return sticker;
      const note = "🌙 ต้มบ่มไว้ขายพรุ่งนี้";
      if (!sticker) return note;
      return sticker.includes("บ่ม") ? sticker : `${sticker} · ${note}`;
    })(),
    opened_by_name: text(row.opened_by_name),
    batch_status: text(row.batch_status),
    theoretical_full_qty: num(row.theoretical_full_qty),
    waste_qty: num(row.waste_qty),
    waste_cost_thb: hideCost ? 0 : num(row.waste_cost_thb),
    photo_urls: photos,
  };
}

async function signedBatch(batch: FnbWipBatchRow): Promise<FnbWipBatchRow> {
  return { ...batch, photo_urls: await signFnbOperationsPhotos(batch.photo_urls ?? []) };
}

async function actorFrom(input: { actorSource: string | null; brandLock: string | null; branchCode: string | null }) {
  return resolveFnbActor(input);
}

export async function listOpenShelfRulesAction(): Promise<FnbActionResult<{ locked: FnbOpenShelfRule[]; rules: FnbOpenShelfRule[] }>> {
  const empty = { locked: [] as FnbOpenShelfRule[], rules: [] as FnbOpenShelfRule[] };
  try {
    await requireAnyFnbModule(["master_items_bom", "sop_shift_settings"]);
    const db = schemaAdmin().schema("fnb");
    const [items, rules, bases] = await Promise.all([
      db.from("items").select("id, short_code, name_th, brand_scope").eq("is_active", true).order("short_code", { ascending: true }).limit(2000),
      db.from("item_open_shelf_life_rules").select("*").limit(2000),
      db.from("prep_bases").select("base_code, base_name_th, brand_code, open_shelf_life_mode, open_shelf_life_value").eq("is_active", true).limit(30),
    ]);
    if (items.error) return fail(empty, items.error, "อ่านวัตถุดิบไม่สำเร็จ");
    const byItem = new Map<string, Record<string, unknown>[]>();
    for (const row of asRows(rules.data)) {
      const id = text(row.item_id);
      byItem.set(id, [...(byItem.get(id) ?? []), row]);
    }
    const locked: FnbOpenShelfRule[] = asRows(bases.data)
      .filter((row) => LOCKED.has(text(row.base_code)) && text(row.open_shelf_life_mode) === "DAILY_EOD")
      .map((row) => ({
        id: null,
        item_id: null,
        short_code: text(row.base_code),
        name_th: text(row.base_name_th),
        brand_code: (text(row.brand_code) === "CHATORN" ? "CHATORN" : "LUCKY_CUP") as "CHATORN" | "LUCKY_CUP",
        open_shelf_life_mode: "DAILY_EOD",
        open_shelf_life_value: 1,
        require_expiry_clear_photo: true,
        locked: true,
      }));
    const catalog = asRows(items.data);
    const lemon = catalog.find((row) => text(row.short_code) === "LEM");
    if (lemon) {
      locked.push({
        id: null,
        item_id: text(lemon.id),
        short_code: "LEM",
        name_th: text(lemon.name_th),
        brand_code: "ALL",
        open_shelf_life_mode: "DAILY_EOD",
        open_shelf_life_value: 1,
        require_expiry_clear_photo: true,
        locked: true,
      });
    }
    const saved: FnbOpenShelfRule[] = [];
    for (const item of catalog) {
      if (LOCKED.has(text(item.short_code))) continue;
      const rows = byItem.get(text(item.id)) ?? [];
      if (rows.length === 0) {
        saved.push({
          id: null,
          item_id: text(item.id),
          short_code: text(item.short_code),
          name_th: text(item.name_th),
          brand_code: "ALL",
          open_shelf_life_mode: "NONE",
          open_shelf_life_value: 0,
          require_expiry_clear_photo: true,
          locked: false,
        });
        continue;
      }
      for (const row of rows) {
        const mode = text(row.open_shelf_life_mode);
        const brand = text(row.brand_code);
        saved.push({
          id: text(row.id),
          item_id: text(item.id),
          short_code: text(item.short_code),
          name_th: text(item.name_th),
          brand_code: brand === "LUCKY_CUP" || brand === "CHATORN" ? brand : "ALL",
          open_shelf_life_mode: MODES.has(mode as FnbOpenShelfMode) ? mode as FnbOpenShelfMode : "NONE",
          open_shelf_life_value: num(row.open_shelf_life_value),
          require_expiry_clear_photo: row.require_expiry_clear_photo !== false,
          locked: false,
        });
      }
    }
    return result({ locked, rules: saved });
  } catch (error) {
    return caught(empty, error, "อ่านอายุหลังเปิดใช้ไม่สำเร็จ");
  }
}

export async function saveOpenShelfRuleAction(formData: FormData): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    await requireAnyFnbModule(["master_items_bom", "sop_shift_settings"]);
    const itemId = text(formData.get("item_id"));
    const code = text(formData.get("short_code")).toUpperCase();
    if (!itemId) return result({ ok: false }, "ไม่พบวัตถุดิบ");
    if (LOCKED.has(code)) return result({ ok: false }, "รายการนี้บังคับเคลียร์ทิ้งตอนปิดร้านทุกวัน");
    const mode = text(formData.get("open_shelf_life_mode"));
    const brand = text(formData.get("brand_code"));
    const value = Number(formData.get("open_shelf_life_value") ?? 0) || 0;
    if (!MODES.has(mode as FnbOpenShelfMode)) return result({ ok: false }, "เลือกโหมดอายุหลังเปิดใช้");
    if ((mode === "HOURS_AFTER_OPEN" || mode === "DAYS_AFTER_OPEN") && value < 1) return result({ ok: false }, "กรอกจำนวนชั่วโมงหรือจำนวนวัน");
    const payload = {
      item_id: itemId,
      brand_code: brand === "LUCKY_CUP" || brand === "CHATORN" ? brand : "ALL",
      open_shelf_life_mode: mode,
      open_shelf_life_value: mode === "NONE" || mode === "DAILY_EOD" ? (mode === "DAILY_EOD" ? 1 : 0) : value,
      require_expiry_clear_photo: formData.get("require_expiry_clear_photo") === "true",
      updated_at: new Date().toISOString(),
    };
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("item_open_shelf_life_rules").select("id").eq("item_id", itemId).eq("brand_code", payload.brand_code).maybeSingle();
    if (existing.error) return fail({ ok: false }, existing.error, "บันทึกอายุหลังเปิดใช้ไม่สำเร็จ");
    const current = existing.data && typeof existing.data === "object" ? existing.data as Record<string, unknown> : null;
    const written = current?.id
      ? await db.from("item_open_shelf_life_rules").update(payload).eq("id", text(current.id))
      : await db.from("item_open_shelf_life_rules").insert(payload);
    if (written.error) return fail({ ok: false }, written.error, "บันทึกอายุหลังเปิดใช้ไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกอายุหลังเปิดใช้ไม่สำเร็จ");
  }
}

export async function listWipBoardAction(input: {
  branch_code: string;
  work_date: string;
  brand_lock?: FnbBrandCode | null;
  actor_source: string;
}): Promise<FnbActionResult<FnbWipBoard>> {
  const empty: FnbWipBoard = { bases: [], items: [], brews: [], containers: [], todayOpenedItems: [] };
  try {
    const actor = await actorFrom({ actorSource: input.actor_source, brandLock: input.brand_lock ?? null, branchCode: input.branch_code });
    if (!actor.ok) return result(empty, actor.error);
    const brand = input.brand_lock ?? actor.actor.brandCode;
    const db = schemaAdmin().schema("fnb");
    const [bases, items, todayBatches, activeBatches, rules] = await Promise.all([
      db.from("prep_bases").select("base_code, base_name_th, yield_qty_ml, brand_code, is_active, sort_order, availability_mode, shortage_pause_note").eq("is_active", true).limit(40),
      db.from("items").select("id, short_code, alias_codes, external_code, name_th, count_uom, allow_decimal_count_qty, brand_scope, item_category, is_catch_weight_produce, piece_uom_label, avg_gross_grams_per_piece, prep_yield_pct, display_sub_group, display_walk_order, display_shelf_life_days, packs_per_carton, carton_uom_label, recipe_uom, recipe_per_count_uom, recipe_per_purchase_uom").eq("is_active", true).order("short_code", { ascending: true }).limit(2000),
      db.from("bar_wip_batches").select("*").eq("branch_code", input.branch_code).eq("work_date", input.work_date).order("opened_at", { ascending: true }).limit(150),
      db.from("bar_wip_batches").select("*").eq("branch_code", input.branch_code).eq("batch_status", "ACTIVE").order("opened_at", { ascending: false }).limit(120),
      db.from("item_open_shelf_life_rules").select("item_id").limit(2000),
    ]);
    if (bases.error) return fail(empty, bases.error, "อ่านเบสไม่สำเร็จ");
    if (todayBatches.error) return fail(empty, todayBatches.error, "อ่านงานขึ้นบาร์ไม่สำเร็จ");
    if (activeBatches.error) return fail(empty, activeBatches.error, "อ่านงานขึ้นบาร์ไม่สำเร็จ");
    const names = new Map(asRows(items.data).map((row) => [text(row.id), `${text(row.short_code)} ${text(row.name_th)}`]));
    const brandBases = asRows(bases.data).filter((row) => keepsBrand(text(row.base_name_th), text(row.brand_code), brand));
    const baseNames = new Map(brandBases.map((row) => [text(row.base_code), text(row.base_name_th)]));
    const hideCost = input.actor_source === "liff";
    const merged = new Map<string, Record<string, unknown>>();
    for (const row of [...asRows(todayBatches.data), ...asRows(activeBatches.data)]) {
      const id = text(row.id);
      if (id && !merged.has(id)) merged.set(id, row);
    }
    const rows = await Promise.all([...merged.values()].filter(aliveBatch).map(async (row) => {
      const mapped = mapBatch(row, text(row.prep_base_code) ? baseNames.get(text(row.prep_base_code)) || text(row.prep_base_code) : names.get(text(row.item_id)) || "วัตถุดิบ", hideCost);
      const batch = text(row.work_date) === input.work_date ? await signedBatch(mapped) : { ...mapped, photo_urls: [] };
      return { work_date: text(row.work_date), batch };
    }));
    const ruled = new Set(asRows(rules.data).map((row) => text(row.item_id)));
    const [sauceLots, sauceConfigs] = await Promise.all([
      db.from("bar_active_sauce_lots").select("item_id,opened_date,bar_expires_date").eq("branch_code", input.branch_code).eq("lot_status", "ACTIVE").limit(40),
      db.from("bar_sauce_configs").select("item_id,opened_shelf_life_days").eq("is_active", true).limit(80),
    ]);
    const sauceDays = new Map(asRows(sauceConfigs.data).map((row) => [text(row.item_id), positiveShelfDays(row.opened_shelf_life_days)]));
    const sauceExpiry = new Map(asRows(sauceLots.data).map((row) => [text(row.item_id), correctOpenedExpiry(text(row.opened_date), text(row.bar_expires_date), sauceDays.get(text(row.item_id)) ?? 0)]));
    const withSauceExpiry = (batch: FnbWipBatchRow): FnbWipBatchRow => {
      const expires = batch.item_id ? sauceExpiry.get(batch.item_id) : "";
      if (!expires) return batch;
      return { ...batch, expires_at: `${expires}T16:59:59+07:00`, shelf_life_mode: batch.shelf_life_mode === "HOURS_AFTER_OPEN" ? batch.shelf_life_mode : "DAYS_AFTER_OPEN" };
    };
    return result({
      bases: brandBases
        .map((row) => ({ base_code: text(row.base_code), base_name_th: text(row.base_name_th), yield_qty_ml: num(row.yield_qty_ml), sort_order: num(row.sort_order), availability_mode: text(row.availability_mode) || "AVAILABLE", shortage_pause_note: text(row.shortage_pause_note) }))
        .sort((left, right) => left.sort_order - right.sort_order || left.base_code.localeCompare(right.base_code)),
      items: asRows(items.data)
        .filter((row) => keepsBrand(`${text(row.short_code)} ${text(row.name_th)}`, text(row.brand_scope), brand))
        .map((row) => ({
          id: text(row.id),
          short_code: text(row.short_code),
          name_th: text(row.name_th),
          count_uom: text(row.count_uom),
          alias_codes: Array.isArray(row.alias_codes) ? row.alias_codes.map((code) => text(code)) : [],
          external_code: row.external_code == null ? null : text(row.external_code),
          allow_decimal_count_qty: row.allow_decimal_count_qty === true,
          item_category: text(row.item_category),
          has_open_shelf_rule: ruled.has(text(row.id)),
          is_catch_weight_produce: row.is_catch_weight_produce === true,
          piece_uom_label: text(row.piece_uom_label) || "ลูก",
          avg_gross_grams_per_piece: num(row.avg_gross_grams_per_piece) || 110,
          prep_yield_pct: num(row.prep_yield_pct) || 80,
          display_sub_group: text(row.display_sub_group),
          display_walk_order: num(row.display_walk_order),
          display_shelf_life_days: row.display_shelf_life_days == null ? null : num(row.display_shelf_life_days),
          packs_per_carton: (() => {
            const stored = num(row.packs_per_carton);
            const perCount = num(row.recipe_per_count_uom);
            const ratio = perCount > 0 ? num(row.recipe_per_purchase_uom) / perCount : 0;
            if (stored >= 2) return stored;
            return ratio >= 2 ? Math.round(ratio * 100) / 100 : stored;
          })(),
          carton_uom_label: text(row.carton_uom_label),
          recipe_uom: text(row.recipe_uom),
          recipe_per_count_uom: num(row.recipe_per_count_uom),
        })),
      brews: rows.filter((row) => row.batch.batch_kind === "PREP_BASE" && row.work_date === input.work_date).map((row) => row.batch),
      todayOpenedItems: rows.filter((row) => row.batch.batch_kind === "OPEN_ITEM" && row.work_date === input.work_date).map((row) => row.batch),
      containers: rows.filter((row) => {
        if (row.batch.batch_kind === "PREP_BASE") return false;
        const category = text(asRows(items.data).find((item) => text(item.id) === text(row.batch.item_id))?.item_category);
        if (category === "ICE_CREAM" || category === "CONE") return false;
        return row.batch.batch_status === "ACTIVE" && (row.batch.shelf_life_mode === "HOURS_AFTER_OPEN" || row.batch.shelf_life_mode === "DAYS_AFTER_OPEN" || (row.batch.item_id != null && sauceExpiry.has(row.batch.item_id)));
      }).map((row) => withSauceExpiry(row.batch)),
    });
  } catch (error) {
    return caught(empty, error, "อ่านงานขึ้นบาร์ไม่สำเร็จ");
  }
}

export async function issueWipBatchAction(formData: FormData): Promise<FnbActionResult<{ ok: boolean; sticker: string | null; message: string | null }>> {
  const blank = { ok: false, sticker: null as string | null, message: null as string | null };
  try {
    const actor = await actorFrom({
      actorSource: text(formData.get("actor_source")),
      brandLock: text(formData.get("brand_lock")),
      branchCode: text(formData.get("branch_code")),
    });
    if (!actor.ok) return result(blank, actor.error);
    const locked = await fnbMonthLockMessage(text(formData.get("branch_code")), text(formData.get("work_date")) || todayBangkok(), text(formData.get("brand_lock")));
    if (locked) return result({ ...blank, message: locked }, locked);
    const branchCode = text(formData.get("branch_code"));
    const workDate = text(formData.get("work_date")) || todayBangkok();
    const batchKind = text(formData.get("batch_kind"));
    const prepCode = text(formData.get("prep_base_code"));
    const itemId = text(formData.get("item_id"));
    const packs = Number(formData.get("pack_qty") ?? 1) || 1;
    const brewPurpose = text(formData.get("brew_purpose"));
    const overnightTomorrow = batchKind === "PREP_BASE" && brewPurpose === "OVERNIGHT_TOMORROW";
    const sourceRefType = overnightTomorrow ? "WIP_EVENING_OVERNIGHT_PREP" : "MANUAL_BAR_ISSUE";
    const existingNotes = text(formData.get("notes"));
    const issueNotes = overnightTomorrow
      ? ["ต้มช่วงเย็นบ่มข้ามคืนไว้ใช้พรุ่งนี้", existingNotes].filter(Boolean).join(" · ")
      : (existingNotes || null);
    const since = new Date(Date.now() - 15_000).toISOString();
    const recent = await schemaAdmin().schema("fnb").from("bar_wip_batches")
      .select("sticker_label_text, packs_deducted, prep_base_code, item_id")
      .eq("branch_code", branchCode)
      .eq("work_date", workDate)
      .eq("batch_kind", batchKind)
      .eq("opened_by_name", actor.actor.name)
      .gte("opened_at", since)
      .limit(8);
    const duplicate = asRows(recent.data).find((row) => {
      const samePack = Math.abs(num(row.packs_deducted) - packs) < 0.0001;
      const sameTarget = prepCode ? text(row.prep_base_code) === prepCode : text(row.item_id) === itemId;
      return samePack && sameTarget;
    });
    if (duplicate) return result({ ok: true, sticker: text(duplicate.sticker_label_text) || null, message: null });
    const saved = await callFnbRpc("issue_bar_wip_batch", {
      p_branch_code: text(formData.get("branch_code")),
      p_work_date: text(formData.get("work_date")) || todayBangkok(),
      p_shift_instance: text(formData.get("shift_instance")) || "SHIFT_1",
      p_batch_kind: text(formData.get("batch_kind")),
      p_prep_base_code: text(formData.get("prep_base_code")) || null,
      p_item_id: text(formData.get("item_id")) || null,
      p_brew_portion_mode: text(formData.get("brew_portion_mode")) || "FULL_RECIPE",
      p_pack_qty: Number(formData.get("pack_qty") ?? 1) || 1,
      p_staff_name: actor.actor.name,
      p_line_user_id: actor.actor.lineUserId,
      p_photo_urls: text(formData.get("photo_urls")).split("|").filter(Boolean),
      p_notes: issueNotes,
      p_source_ref_type: sourceRefType,
      p_source_ref_id: null,
      p_from_location_code: text(formData.get("from_location_code")) || null,
    });
    if (saved.error) return fail(blank, saved.error, "เบิกขึ้นบาร์ไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ...blank, message: text(body.error) }, text(body.error) || "เบิกขึ้นบาร์ไม่สำเร็จ");
    const brandCode = actor.actor.brandCode || text(formData.get("brand_lock"));
    let sauceExpiry = "";
    if (text(formData.get("batch_kind")) === "OPEN_ITEM" && text(formData.get("item_id"))) {
      try {
        const { syncBarSauceLotFromIssue } = await import("@/lib/actions/fnb-opening-precision");
        sauceExpiry = await syncBarSauceLotFromIssue({
          branchCode: text(formData.get("branch_code")),
          brandCode,
          itemId: text(formData.get("item_id")),
          workDate,
          actorName: actor.actor.name,
          actorId: actor.actor.userId || "",
        });
      } catch {
        sauceExpiry = "";
      }
    }
    try {
      const { resolveShortageAfterRestock } = await import("@/lib/actions/fnb-shortage");
      await resolveShortageAfterRestock({
        branchCode: text(formData.get("branch_code")),
        brandCode,
        workDate,
        targetKey: text(formData.get("prep_base_code")) || text(formData.get("item_id")),
        itemId: text(formData.get("item_id")),
        actorName: actor.actor.name,
      });
    } catch {
      // Side-effect LINE or shortage cleanup must not roll back a successful bar issue.
    }
    let sticker = sauceExpiry ? `หมดอายุ ${formatFnbDateYYMMDD(sauceExpiry)}` : text(body.sticker_label_text) || null;
    if (overnightTomorrow && sticker && !sticker.includes("(บ่มข้ามคืน)")) sticker = `${sticker} · บ่มใช้พรุ่งนี้`;
    return result({ ok: true, sticker, message: null });
  } catch (error) {
    return caught(blank, error, "เบิกขึ้นบาร์ไม่สำเร็จ");
  }
}

export async function registerExistingOpenBarItemAction(formData: FormData): Promise<FnbActionResult<{ ok: boolean; sticker: string | null; message: string | null }>> {
  const blank = { ok: false, sticker: null as string | null, message: null as string | null };
  try {
    const actor = await actorFrom({
      actorSource: text(formData.get("actor_source")),
      brandLock: text(formData.get("brand_lock")),
      branchCode: text(formData.get("branch_code")),
    });
    if (!actor.ok) return result(blank, actor.error);
    const locked = await fnbMonthLockMessage(text(formData.get("branch_code")), text(formData.get("work_date")) || todayBangkok(), text(formData.get("brand_lock")));
    if (locked) return result({ ...blank, message: locked }, locked);
    const qty = Number(formData.get("open_count_qty") ?? 0);
    if (!(qty > 0)) return result({ ...blank, message: "กรุณาระบุจำนวนที่เปิดใช้อยู่" }, "กรุณาระบุจำนวนที่เปิดใช้อยู่");
    const saved = await callFnbRpc("register_existing_open_bar_item", {
      p_branch_code: text(formData.get("branch_code")),
      p_work_date: text(formData.get("work_date")) || todayBangkok(),
      p_item_id: text(formData.get("item_id")),
      p_open_count_qty: Math.trunc(qty),
      p_expiry_date: text(formData.get("expiry_date")) || null,
      p_staff_name: actor.actor.name,
      p_line_user_id: actor.actor.lineUserId,
      p_photo_urls: text(formData.get("photo_urls")).split("|").filter(Boolean),
      p_notes: text(formData.get("notes")) || null,
    });
    if (saved.error) return fail(blank, saved.error, "บันทึกยอดที่เปิดใช้อยู่ไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ...blank, message: text(body.error) }, text(body.error) || "บันทึกยอดที่เปิดใช้อยู่ไม่สำเร็จ");
    return result({ ok: true, sticker: text(body.sticker_label_text) || null, message: null });
  } catch (error) {
    return caught(blank, error, "บันทึกยอดที่เปิดใช้อยู่ไม่สำเร็จ");
  }
}

export async function closeWipBatchAction(formData: FormData): Promise<FnbActionResult<{ ok: boolean; waste_cost_thb: number; loss_pct: number; message: string | null }>> {
  const blank = { ok: false, waste_cost_thb: 0, loss_pct: 0, message: null as string | null };
  try {
    const actor = await actorFrom({
      actorSource: text(formData.get("actor_source")),
      brandLock: text(formData.get("brand_lock")),
      branchCode: text(formData.get("branch_code")),
    });
    if (!actor.ok) return result(blank, actor.error);
    const locked = await fnbMonthLockMessage(text(formData.get("branch_code")), todayBangkok(), text(formData.get("brand_lock")));
    if (locked) return result({ ...blank, message: locked }, locked);
    const mode = text(formData.get("close_mode"));
    const photos = text(formData.get("photo_urls")).split("|").filter(Boolean);
    if (mode === "EXPIRED_DUMPED") {
      const batch = await schemaAdmin().schema("fnb").from("bar_wip_batches").select("item_id, brand_code").eq("id", text(formData.get("batch_id"))).maybeSingle();
      const itemId = text((batch.data as Record<string, unknown> | null)?.item_id);
      const brand = text((batch.data as Record<string, unknown> | null)?.brand_code);
      if (itemId) {
        const rules = await schemaAdmin().schema("fnb").from("item_open_shelf_life_rules").select("brand_code, require_expiry_clear_photo").eq("item_id", itemId).limit(5);
        const match = asRows(rules.data).sort((left, right) => (text(left.brand_code) === brand ? -1 : 1) - (text(right.brand_code) === brand ? -1 : 1))[0];
        if ((!match || match.require_expiry_clear_photo !== false) && photos.length === 0) {
          return result({ ...blank, message: "กรุณาถ่ายรูปของเหลือก่อนเคลียร์ทิ้ง" }, "กรุณาถ่ายรูปของเหลือก่อนเคลียร์ทิ้ง");
        }
      }
    }
    const saved = await callFnbRpc("close_open_container_batch", {
      p_batch_id: text(formData.get("batch_id")),
      p_close_mode: text(formData.get("close_mode")),
      p_waste_qty: Number(formData.get("waste_qty") ?? 0) || 0,
      p_staff_name: actor.actor.name,
      p_photo_urls: text(formData.get("photo_urls")).split("|").filter(Boolean),
      p_notes: text(formData.get("notes")) || null,
    });
    if (saved.error) return fail(blank, saved.error, "ปิดภาชนะไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ...blank, message: text(body.error) }, text(body.error) || "ปิดภาชนะไม่สำเร็จ");
    const hideCost = text(formData.get("actor_source")) === "liff";
    return result({ ok: true, waste_cost_thb: hideCost ? 0 : num(body.waste_cost_thb), loss_pct: num(body.loss_pct), message: null });
  } catch (error) {
    return caught(blank, error, "ปิดภาชนะไม่สำเร็จ");
  }
}

export async function getClosingWipContextAction(branchCode: string, workDate: string): Promise<FnbActionResult<FnbClosingWipContext>> {
  const empty: FnbClosingWipContext = { brews: [], expired: [] };
  try {
    const db = schemaAdmin().schema("fnb");
    const [todayListed, activeListed] = await Promise.all([
      db.from("bar_wip_batches").select("*").eq("branch_code", branchCode).eq("work_date", workDate).order("opened_at", { ascending: true }).limit(150),
      db.from("bar_wip_batches").select("*").eq("branch_code", branchCode).eq("batch_status", "ACTIVE").order("opened_at", { ascending: false }).limit(120),
    ]);
    if (todayListed.error) return fail(empty, todayListed.error, "อ่านยอดต้มไม่สำเร็จ");
    if (activeListed.error) return fail(empty, activeListed.error, "อ่านยอดต้มไม่สำเร็จ");
    const merged = new Map<string, Record<string, unknown>>();
    for (const row of [...asRows(todayListed.data), ...asRows(activeListed.data)]) {
      const id = text(row.id);
      if (id && !merged.has(id)) merged.set(id, row);
    }
    const rows = [...merged.values()].filter(aliveBatch).map((row) => ({ work_date: text(row.work_date), source: text(row.source_ref_type), batch: mapBatch(row, text(row.prep_base_code) || "วัตถุดิบ", false) }));
    const grouped = new Map<string, FnbClosingWipContext["brews"][number]>();
    for (const entry of rows) {
      const row = entry.batch;
      if (row.batch_kind !== "PREP_BASE" || entry.work_date !== workDate) continue;
      if (entry.source === "CLOSING_OVERNIGHT_PREP") continue;
      const code = row.prep_base_code || row.item_label;
      const found = grouped.get(code) ?? { code, usable: 0, full_qty: 0, half_qty: 0, packs: 0, cost: 0 };
      found.usable += row.actual_usable_qty;
      found.packs += row.packs_deducted;
      found.cost += row.total_issued_cost_thb;
      if (row.brew_portion_mode === "HALF_LIQUID_FULL_PACK") found.half_qty += row.actual_usable_qty;
      else found.full_qty += row.actual_usable_qty;
      grouped.set(code, found);
    }
    const end = new Date(`${workDate}T23:59:59+07:00`).getTime();
    const expired = rows.map((row) => row.batch).filter((row) => row.batch_status === "ACTIVE" && (row.shelf_life_mode === "HOURS_AFTER_OPEN" || row.shelf_life_mode === "DAYS_AFTER_OPEN") && new Date(row.expires_at).getTime() <= end);
    return result({ brews: [...grouped.values()], expired });
  } catch (error) {
    return caught(empty, error, "อ่านยอดต้มไม่สำเร็จ");
  }
}

export async function getWipCostAnalyticsAction(startDate: string, endDate: string): Promise<FnbActionResult<FnbWipCostRow[]>> {
  try {
    await requireFnbModuleAccess("all_branch_analytics");
    const db = schemaAdmin().schema("fnb");
    const [batches, waste, sales, ledger] = await Promise.all([
      db.from("bar_wip_batches").select("branch_code, work_date, total_issued_cost_thb, unbrewed_rule_cost_thb, shelf_life_mode, batch_status, waste_cost_thb, closed_at").limit(5000),
      db.from("daily_waste_logs").select("branch_code, work_date, total_waste_cost_thb").gte("work_date", startDate).lte("work_date", endDate).limit(2000),
      db.from("daily_menu_sales_lines").select("branch_code, work_date, estimated_bom_cost").gte("work_date", startDate).lte("work_date", endDate).limit(5000),
      db.from("stock_ledger").select("branch_code, tx_date, tx_type, total_cost_ex_vat").eq("tx_type", "POS_SALE_OUT").gte("tx_date", startDate).lte("tx_date", endDate).limit(5000),
    ]);
    if (batches.error) return fail([], batches.error, "อ่านต้นทุน WIP ไม่สำเร็จ");
    const rows = new Map<string, FnbWipCostRow>();
    const ensure = (code: string) => {
      const found = rows.get(code) ?? { branch_code: code, issued_cost: 0, sold_cogs: 0, eod_waste: 0, eod_waste_pct: 0, franchise_rule_cost: 0, multi_day_waste: 0, multi_day_waste_pct: 0, unexplained: 0 };
      rows.set(code, found);
      return found;
    };
    for (const row of asRows(batches.data)) {
      const workDate = text(row.work_date);
      const bucket = ensure(text(row.branch_code));
      if (workDate >= startDate && workDate <= endDate) {
        bucket.issued_cost += num(row.total_issued_cost_thb);
        bucket.franchise_rule_cost += num(row.unbrewed_rule_cost_thb);
      }
      const closed = text(row.closed_at).slice(0, 10);
      const multi = row.shelf_life_mode === "HOURS_AFTER_OPEN" || row.shelf_life_mode === "DAYS_AFTER_OPEN";
      if (text(row.batch_status) === "EXPIRED_DUMPED" && multi && closed >= startDate && closed <= endDate) {
        bucket.multi_day_waste += num(row.waste_cost_thb);
      }
    }
    for (const row of asRows(waste.data)) ensure(text(row.branch_code)).eod_waste += num(row.total_waste_cost_thb);
    const soldLedger = new Map<string, number>();
    for (const row of asRows(ledger.data)) {
      const code = text(row.branch_code);
      soldLedger.set(code, (soldLedger.get(code) ?? 0) + Math.abs(num(row.total_cost_ex_vat)));
    }
    const soldMenu = new Map<string, number>();
    for (const row of asRows(sales.data)) {
      const code = text(row.branch_code);
      soldMenu.set(code, (soldMenu.get(code) ?? 0) + num(row.estimated_bom_cost));
    }
    for (const bucket of rows.values()) {
      bucket.sold_cogs = soldLedger.get(bucket.branch_code) || soldMenu.get(bucket.branch_code) || 0;
      bucket.eod_waste_pct = bucket.issued_cost > 0 ? (bucket.eod_waste / bucket.issued_cost) * 100 : 0;
      bucket.multi_day_waste_pct = bucket.issued_cost > 0 ? (bucket.multi_day_waste / bucket.issued_cost) * 100 : 0;
      bucket.unexplained = bucket.issued_cost - bucket.sold_cogs - bucket.eod_waste - bucket.franchise_rule_cost - bucket.multi_day_waste;
    }
    return result([...rows.values()]);
  } catch (error) {
    return caught([], error, "อ่านต้นทุน WIP ไม่สำเร็จ");
  }
}

export async function voidStoreWipBatchAction(input: { branchCode: string; workDate: string; batchId: string; reason: string; brandLock?: string }): Promise<FnbActionResult<{ ok: boolean; summary: string }>> {
  const blank = { ok: false, summary: "" };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const reason = input.reason.trim();
    if (reason.length < 4) return result(blank, "ระบุเหตุผลการยกเลิกอย่างน้อย 4 ตัวอักษร");
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandLock);
    if (locked) return result(blank, locked);
    const saved = await callFnbRpc("void_bar_wip_batch_with_reversal", {
      p_batch_id: input.batchId,
      p_void_reason: reason,
      p_actor_name: access.displayActorName,
      p_actor_user_id: access.userId,
    });
    if (saved.error) return fail(blank, saved.error, "ยกเลิกรายการไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result(blank, text(body.error) || "ยกเลิกรายการไม่สำเร็จ");
    return result({ ok: true, summary: text(body.stock_reversed_summary) });
  } catch (error) {
    return caught(blank, error, "ยกเลิกรายการไม่สำเร็จ");
  }
}

export async function voidMorningOpeningBatchesForReviseAction(input: { branchCode: string; workDate: string; reason: string }): Promise<FnbActionResult<{ ok: boolean; voided: number }>> {
  const blank = { ok: false, voided: 0 };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const reason = input.reason.trim();
    if (reason.length < 3) return result(blank, "ระบุเหตุผลการแก้ไข");
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, "");
    if (locked) return result(blank, locked);
    const listed = await schemaAdmin().schema("fnb").from("bar_wip_batches").select("id,shift_instance,source_ref_type,is_voided_duplicate,voided_at,batch_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_instance", "SHIFT_1").limit(200);
    if (listed.error) return fail(blank, listed.error, "อ่านรอบเปิดร้านไม่สำเร็จ");
    const targets = asRows(listed.data).filter((row) => {
      const source = text(row.source_ref_type);
      return (source === "MANUAL_BAR_ISSUE" || source === "FRUIT_SLICE_ISSUE") && aliveBatch(row);
    });
    for (const row of targets) {
      const saved = await callFnbRpc("void_bar_wip_batch_with_reversal", {
        p_batch_id: text(row.id),
        p_void_reason: reason,
        p_actor_name: access.displayActorName,
        p_actor_user_id: access.userId,
      });
      if (saved.error) return fail(blank, saved.error, "คืนสต็อกชุดเดิมไม่สำเร็จ");
      const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
      if (body.ok !== true) return result(blank, text(body.error) || "คืนสต็อกชุดเดิมไม่สำเร็จ");
    }
    return result({ ok: true, voided: targets.length });
  } catch (error) {
    return caught(blank, error, "คืนสต็อกชุดเดิมไม่สำเร็จ");
  }
}

export async function issueOpeningPrepFromSopAction(input: {
  branch_code: string;
  work_date: string;
  stage_instance: string;
  template_id: string;
  staff_name: string;
  line_user_id: string | null;
  photo_urls: string[];
}): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const template = await db.from("sop_templates").select("task_code, input_type, linked_prep_base_code").eq("id", input.template_id).maybeSingle();
  const row = template.data && typeof template.data === "object" ? template.data as Record<string, unknown> : null;
  if (!row || text(row.input_type) !== "PREP_BATCH" || !OPENING_PREP.has(text(row.task_code))) return null;
  const branchRow = await db.from("branches").select("brand_code").eq("branch_code", input.branch_code).maybeSingle();
  const brand = text((branchRow.data as { brand_code?: string } | null)?.brand_code);
  let prepCode = text(row.linked_prep_base_code);
  if (brand === "CHATORN" && prepCode === "MMK") {
    const [mmk, ml] = await Promise.all([
      db.from("prep_bases").select("base_code").eq("brand_code", "CHATORN").eq("base_code", "MMK").limit(1),
      db.from("prep_bases").select("base_code").eq("brand_code", "CHATORN").eq("base_code", "ML").limit(1),
    ]);
    if (asRows(mmk.data).length === 0 && asRows(ml.data).length > 0) prepCode = "ML";
  }
  const submission = await db.from("sop_task_submissions").select("id").eq("branch_code", input.branch_code).eq("work_date", input.work_date).eq("stage_instance", input.stage_instance).eq("template_id", input.template_id).maybeSingle();
  const submissionId = text((submission.data as Record<string, unknown> | null)?.id);
  if (!submissionId) return "บันทึกงานเปิดร้านแล้ว แต่ยังหาเลขรายการเพื่อตัดสต็อกเบสไม่พบ";
  const saved = await callFnbRpc("issue_bar_wip_batch", {
    p_branch_code: input.branch_code,
    p_work_date: input.work_date,
    p_shift_instance: "SHIFT_1",
    p_batch_kind: "PREP_BASE",
    p_prep_base_code: prepCode,
    p_item_id: null,
    p_brew_portion_mode: "FULL_RECIPE",
    p_pack_qty: 1,
    p_staff_name: input.staff_name,
    p_line_user_id: input.line_user_id,
    p_photo_urls: input.photo_urls,
    p_notes: null,
    p_source_ref_type: "SOP_OPENING",
    p_source_ref_id: submissionId,
  });
  if (saved.error) return saved.error.message || "ตัดสต็อกเบสเปิดร้านไม่สำเร็จ";
  const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
  if (body.ok === false) return text(body.error) || "ตัดสต็อกเบสเปิดร้านไม่สำเร็จ";
  return text(body.sticker_label_text) ? `🏷️ เขียนป้ายติดภาชนะ: ${text(body.sticker_label_text)}` : null;
}
