"use server";

import { loadEodWasteBreakdown } from "@/lib/fnb/eod-waste-server";
import { signFnbOperationsPhoto } from "@/lib/fnb/sign-operations-photo";
import { posSoldDetailsByItem } from "@/lib/fnb/pos-sold";
import { equipmentReadingLine, headWarning, isSyrupHead, photoIdentity, readingsFromCalibration, standardEquipmentHeads } from "@/lib/fnb/equipment-heads";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text } from "@/lib/fnb/rows";
import { addFnbCalendarDays, formatFnbDateYYMMDD, correctOpenedExpiry, positiveShelfDays } from "@/lib/fnb/date-format";
import { compareDisplayFamily, resolveDisplayFamily } from "@/lib/fnb/display-order";
import { bangkokWeekday, sectionNumber } from "@/lib/fnb/stage-progress";
import { formatFnbQty, formatPrepPortionPct } from "@/lib/utils/fnb-format";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import type {
  FnbActionResult,
  FnbAuditAnomaly,
  FnbAuditPeriodRow,
  FnbAuditPhoto,
  FnbAuditProfile,
  FnbBrandCode,
  FnbEodWasteBreakdown,
  FnbEquipmentHead,
  FnbFullDaySlipAudit,
  FnbInspectorDetail,
  FnbInspectorMatrixRow,
  FnbInspectorOpeningCard,
  FnbQaPack,
  FnbQaSectionKey,
} from "@/types/fnb";
import { FNB_QA_SECTIONS } from "@/types/fnb";

function writeOffReasonLabel(code: string): string {
  if (code === "EXPIRED_DISPLAY") return "หมดอายุคาตู้โชว์หน้าร้าน";
  if (code === "TRANSIT_BROKEN") return "แตกหัก / บุบเสียหายจากการขนส่ง";
  if (code === "MOLD_SPOILED") return "ขึ้นรา / เสื่อมสภาพก่อนวันหมดอายุ";
  if (code === "STAFF_HANDLING_DROP") return "ตกหล่น / เสียหายระหว่างทำงานหน้าร้าน";
  if (code === "DROPPED_SPILLED") return "ตกหล่น / ทำหกเสียหาย";
  if (code === "QUALITY_SENSORY") return "กลิ่นหืน / ชื้นนิ่ม / สีหรือรสชาติผิดปกติ";
  if (code === "CALIBRATION_EXCESS_SHOTS") return "ช็อตเทสต์กาแฟเกินเกณฑ์มาตรฐาน";
  if (code === "SYRUP_CALIBRATION_DISCARD") return "เททิ้งน้ำเชื่อมจากการจูนเครื่องเปิดร้าน";
  return code;
}

const QA_KEYS = new Set<string>(FNB_QA_SECTIONS.map((row) => row.key));

function brandOf(value: string): FnbBrandCode {
  return value === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
}

function fullDayAuditOf(value: unknown): FnbFullDaySlipAudit | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const status = text(row.status);
  if (status !== "PASSED_EXACT" && status !== "MISMATCH_FOUND") return null;
  const channels = row.channelDiffs && typeof row.channelDiffs === "object" ? row.channelDiffs as Record<string, unknown> : {};
  const lines = Array.isArray(row.menuDiscrepancies) ? row.menuDiscrepancies : [];
  return {
    status,
    netSalesDiff: num(row.netSalesDiff),
    channelDiffs: { cash: num(channels.cash), qr: num(channels.qr), lineman: num(channels.lineman), grab: num(channels.grab), webapp: num(channels.webapp) },
    productQtyDiff: num(row.productQtyDiff),
    menuDiscrepancies: lines.flatMap((item) => {
      const line = item && typeof item === "object" ? item as Record<string, unknown> : {};
      if (!text(line.name)) return [];
      return [{ name: text(line.name), size: text(line.size), fullDaySlipQty: num(line.fullDaySlipQty), morningPlusAfternoonQty: num(line.morningPlusAfternoonQty), diff: num(line.diff) }];
    }),
    auditedByName: text(row.auditedByName),
    auditedAt: text(row.auditedAt),
    note: text(row.note),
  };
}

function crewNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const name = text((item as Record<string, unknown>).staff_name);
    return name ? [name] : [];
  });
}

function urls(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => text(item)).filter((item) => item.startsWith("http")) : [];
}

function dayLabel(iso: string): string {
  return formatFnbDateYYMMDD(iso);
}

function frontStockNote(rows: { name: string; qty: number; uom: string; cabinet?: "BAKERY" | "ICE" }[], confirmed: boolean): { lines: string[]; zeroNote: string; zeroNames: string[] } {
  if (rows.length === 0) return { lines: [confirmed ? "ยืนยันตรวจนับแล้ว" : "ยังไม่บันทึกยอดนับ"], zeroNote: "", zeroNames: [] };
  const positive = rows.filter((row) => row.qty > 0);
  const zeros = rows.filter((row) => row.qty <= 0);
  const lineOf = (row: { name: string; qty: number; uom: string }) => `${row.name}: ${formatFnbQty(row.qty, row.uom, false)}`;
  const bakery = rows.filter((row) => row.cabinet !== "ICE");
  const ice = rows.filter((row) => row.cabinet === "ICE");
  const lines = rows.some((row) => row.cabinet)
    ? [
        "🥐 ตู้แช่โชว์เบเกอรี่",
        ...(bakery.filter((row) => row.qty > 0).map(lineOf).length ? bakery.filter((row) => row.qty > 0).map(lineOf) : ["ยังไม่มียอดหน้าตู้"]),
        "🍦 ตู้แช่แข็งไอศกรีม & โคน",
        ...(ice.filter((row) => row.qty > 0).map(lineOf).length ? ice.filter((row) => row.qty > 0).map(lineOf) : ["ยังไม่มียอดหน้าตู้"]),
      ]
    : positive.map(lineOf);
  const zeroNote = zeros.length === 0
    ? `(มีของหน้าตู้ครบทั้ง ${rows.length} รายการ)`
    : `(มีของหน้าตู้ ${positive.length}/${rows.length} รายการ · หมดหน้าตู้ ${zeros.length} รายการ)`;
  return { lines, zeroNote, zeroNames: zeros.map((row) => row.name) };
}

function clock(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

async function desk() {
  return requireAnyFnbModule(["all_branch_analytics", "tax_accounting_reports"]);
}

export async function getMonthLockAction(brand: string, workDate: string): Promise<FnbActionResult<{ locked: boolean; label: string }>> {
  try {
    await requireAnyFnbModule(["store_portal", "all_branch_analytics", "tax_accounting_reports"]);
    const year = Number(workDate.slice(0, 4));
    const month = Number(workDate.slice(5, 7));
    const listed = await schemaAdmin().schema("fnb").from("accounting_audit_periods").select("is_locked,locked_by_name,locked_at").eq("brand_code", brandOf(brand)).eq("period_year", year).eq("period_month", month).limit(1);
    const row = asRows(listed.data)[0];
    const locked = row?.is_locked === true;
    const label = locked ? `🔒 งวดเดือนนี้ถูกล็อกปิดงวดแล้ว (อ่านอย่างเดียว) · ${text(row?.locked_by_name)} ${clock(text(row?.locked_at))} น.` : "";
    return result({ locked, label });
  } catch (error) {
    return caught({ locked: false, label: "" }, error, "อ่านสถานะงวดไม่สำเร็จ");
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function moneyLabel(value: number): string {
  return `${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท`;
}

function countSummary(rows: { name: string; qty: number; uom: string; cabinet?: "BAKERY" | "ICE" }[], confirmed: boolean): { lines: string[]; zeroNote: string; zeroNames: string[] } {
  return frontStockNote(rows, confirmed);
}

function openingCountRows(payload: unknown, fallback: { id: string; name: string; qty: number; uom: string }[]): { id: string; name: string; qty: number; uom: string }[] {
  const raw = Array.isArray(recordOf(payload).items) ? recordOf(payload).items as unknown[] : [];
  const parsed = raw.flatMap((item) => {
    const rec = recordOf(item);
    const id = text(rec.item_id || rec.itemId);
    const name = text(rec.name_th || rec.nameTh || rec.name);
    const qty = Number(rec.counted_qty ?? rec.countedQty ?? rec.qty ?? 0);
    if (!id && !name) return [];
    return [{ id, name: name || id, qty: Number.isFinite(qty) ? qty : 0, uom: text(rec.count_uom || rec.uom) || "ชิ้น" }];
  });
  if (parsed.length === 0) return fallback;
  const merged = new Map(fallback.map((row) => [row.id, row]));
  for (const row of parsed) merged.set(row.id || row.name, row);
  return [...merged.values()];
}

export async function getExecutiveInspectorAction(brand: string, workDate: string, branchCode: string): Promise<FnbActionResult<{ matrix: FnbInspectorMatrixRow[]; anomalies: FnbAuditAnomaly[]; detail: FnbInspectorDetail; showCost: boolean }>> {
  const empty = { matrix: [] as FnbInspectorMatrixRow[], anomalies: [] as FnbAuditAnomaly[], showCost: false, detail: { sections: [], openingCards: [] as FnbInspectorOpeningCard[], wip: [], prepRows: [], openRows: [], replenishments: [], writeOffs: [], voidedWip: [], remakes: [], shiftCards: [], menus: [], closingCash: null, closingSpots: [], closingSpotTotal: 0, closingSpotDone: 0, shrinkage: [], wasteLogs: [], eodWaste: null, shifts: [], photos: [], chatornBaseCarry: null } };
  try {
    const ctx = await desk();
    const showCost = isFnbExecutive(ctx) || ctx.fnbGuardrailPermissions.can_view_cost_price;
    const scope = brandOf(brand);
    const db = schemaAdmin().schema("fnb");
    const [branches, confirms, batches, transfers, shifts, sales, equipment, writeOffs, counts, items, rosters, bases, cleaningLogs, cleaningSpots, menuSales, wasteLogs, remakeLogs, headConfigs] = await Promise.all([
      db.from("branches").select("branch_code,branch_name_th,brand_code,branch_status,target_open_date,holiday_override_start,holiday_override_end,holiday_override_mode,coffee_dose_min_g,coffee_dose_max_g,espresso_time_min_s,espresso_time_max_s,espresso_yield_min_g,espresso_yield_max_g").eq("brand_code", scope).neq("branch_status", "INACTIVE").limit(20),
      db.from("daily_stage_section_confirmations").select("id,branch_code,stage_code,section_key,section_title_th,status_flag,numeric_amount,expected_amount,confirmed_by_name,confirmed_at,photo_urls,payload_json").eq("work_date", workDate).limit(2000),
      db.from("bar_wip_batches").select("id,branch_code,batch_kind,prep_base_code,item_id,brew_portion_mode,packs_deducted,pack_uom,opened_at,opened_by_name,expires_at,sticker_label_text,open_photo_urls,batch_status,notes,is_voided_duplicate,sliced_piece_count,actual_usable_qty,is_estimated_net_weight,source_ref_type,shift_instance,voided_at,voided_by_name,void_reason,stock_reversed_summary").eq("work_date", workDate).limit(1000),
      db.from("internal_zone_transfers").select("id,branch_code,item_id,qty_in_count_uom,created_at,staff_name,photo_url,from_location_code,to_location_code,notes").eq("work_date", workDate).limit(1000),
      db.from("shift_closings").select("branch_code,shift_type,staff_name,closed_by_name,status,cash_variance,created_at,order_count,gross_sales,net_sales_inc_vat,cash_pos_amount,qr_amount,kshop_app_amount,lineman_gross_amount,lineman_app_amount,grab_gross_amount,grab_gp_amount,grab_net_payout_amount,webapp_amount,opening_float_amount,drawer_total_cash_counted,cash_handover_to_next_shift,handover_status,handover_accepted_by_name,handover_accepted_at,handover_counted_drawer_cash,handover_ack_note,deposit_channel,seven_eleven_deposit_amount,seven_eleven_fee_thb,seven_eleven_slip_url,total_cash_for_eod_deposit,slip_image_urls,menu_slip_image_urls,app_screen_image_urls,handover_ack_photo_url,report_attachments_json,pos_promo_coupon_discount,delivery_price_diff_discount,pos_store_manual_discount,maker_name,checker_name,checker_method,full_day_pos_slip_urls,full_day_menu_slip_urls,full_day_audit_status,full_day_audit_result_json,full_day_audited_by_name,full_day_audited_at,full_day_raw_snapshot_json,pos_slip_footer_total_qty,keyed_menu_total_qty,is_late_backfill,late_backfill_hours,late_reason_text,late_exec_ack_status,late_exec_ack_by_name").eq("work_date", workDate).limit(200),
      db.from("daily_menu_sales_headers").select("branch_code,created_at").eq("work_date", workDate).limit(50),
      db.from("daily_equipment_calibrations").select("branch_code,grinder_dose_g,calibration_shots,espresso_time_sec,espresso_yield_g,syrup_random_target_g,syrup_measured_actual_g,photo_urls,notes").eq("work_date", workDate).limit(20),
      db.from("item_write_offs").select("id,branch_code,item_id,write_off_reason,qty_in_count_uom,photo_urls,reported_by_name,created_at,shift_type,total_loss_cost_thb,notes,status").eq("work_date", workDate).limit(500),
      db.from("zone_stock_counts").select("branch_code,item_id,counted_qty,shrinkage_diff_qty,count_stage,staff_name,opening_qty_ref,replenished_in_qty,pos_sold_qty,waste_qty,expected_qty").eq("count_date", workDate).limit(2000),
      db.from("items").select("id,short_code,name_th,item_category,count_uom,brand_scope,display_walk_order,display_sub_group,closing_count_mode").eq("is_active", true).limit(2000),
      db.from("shift_crew_rosters").select("branch_code,shift_slot,crew_members_json").eq("work_date", workDate).limit(40),
      db.from("prep_bases").select("base_code,base_name_th,yield_qty_ml,is_active").eq("brand_code", scope).limit(40),
      db.from("daily_cleaning_spot_logs").select("branch_code,stage_code,spot_id,spot_name_th,photo_url,checked_by_name,checked_at").eq("work_date", workDate).limit(2000),
      db.from("branch_cleaning_spots").select("id,branch_code,stage_code,schedule_type,schedule_weekdays,is_active").eq("is_active", true).limit(500),
      db.from("shift_menu_sales").select("branch_code,shift_type,raw_menu_name,cup_size,qty_sold,sales_amount").eq("work_date", workDate).limit(2000),
      db.from("daily_waste_logs").select("branch_code,staff_name,total_waste_cost_thb,notes,photo_urls,yield_adjusted_loss_thb").eq("work_date", workDate).limit(40),
      db.from("shift_drink_remake_logs").select("id,branch_code,shift_type,menu_name_th,qty_cups,mistake_category,mistake_staff_name,total_bom_loss_thb,bom_deducted_summary_json,photo_urls,created_at").eq("work_date", workDate).limit(400),
      db.from("equipment_head_configs").select("*").eq("brand_code", scope).eq("is_active", true).limit(200),
    ]);
    if (branches.error) return fail(empty, branches.error, "อ่านสาขาไม่สำเร็จ");
    let calendarClosedRows: Record<string, unknown>[] = [];
    try {
      const calendarListed = await schemaAdmin().schema("holding").from("enterprise_calendar_days")
        .select("scope_code,calendar_date,title_th,operating_mode,branch_codes,is_active")
        .eq("scope_code", scope)
        .eq("calendar_date", workDate)
        .eq("is_active", true)
        .eq("operating_mode", "STORE_CLOSED")
        .limit(20);
      if (!calendarListed.error) calendarClosedRows = asRows(calendarListed.data);
    } catch {
      calendarClosedRows = [];
    }
    const shiftListed = shifts.error
      ? await db.from("shift_closings").select("branch_code,shift_type,staff_name,closed_by_name,status,cash_variance,created_at,order_count,gross_sales,net_sales_inc_vat,cash_pos_amount,qr_amount,kshop_app_amount,lineman_gross_amount,lineman_app_amount,grab_gross_amount,grab_gp_amount,grab_net_payout_amount,webapp_amount,opening_float_amount,drawer_total_cash_counted,cash_handover_to_next_shift,handover_status,handover_accepted_by_name,handover_accepted_at,handover_counted_drawer_cash,handover_ack_note,deposit_channel,seven_eleven_deposit_amount,seven_eleven_fee_thb,seven_eleven_slip_url,total_cash_for_eod_deposit,slip_image_urls,menu_slip_image_urls,app_screen_image_urls,handover_ack_photo_url,report_attachments_json,pos_promo_coupon_discount,delivery_price_diff_discount,pos_store_manual_discount,maker_name,checker_name,checker_method,full_day_pos_slip_urls,full_day_menu_slip_urls,full_day_audit_status,full_day_audit_result_json,full_day_audited_by_name,full_day_audited_at,full_day_raw_snapshot_json,pos_slip_footer_total_qty,keyed_menu_total_qty").eq("work_date", workDate).limit(200)
      : shifts;
    const branchRows = asRows(branches.data);
    const codes = new Set(branchRows.map((row) => text(row.branch_code)));
    const itemRows = asRows(items.data).filter((row) => {
      const itemBrand = text(row.brand_scope);
      return !itemBrand || itemBrand === scope || itemBrand === "ALL";
    });
    const brandHasSec4 = itemRows.some((row) => text(row.brand_scope) === scope && ["BAKERY_FROZEN", "ICE_CREAM", "CONE"].includes(text(row.item_category)));
    const brandHasSec5 = itemRows.some((row) => text(row.brand_scope) === scope && text(row.item_category) === "MERCHANDISE");
    const requiredOpeningSections = [1, 2, 3, ...(brandHasSec4 ? [4] : []), ...(brandHasSec5 ? [5] : []), 6, 7];
    const requiredClosingSections = [1, 2, ...((brandHasSec4 || brandHasSec5) ? [3] : []), 4];
    const itemName = new Map(itemRows.map((row) => [text(row.id), `${text(row.short_code)} · ${text(row.name_th)}`]));
    const itemMeta = new Map(itemRows.map((row) => [text(row.id), { name: text(row.name_th) || text(row.short_code), code: text(row.short_code), category: text(row.item_category), uom: text(row.count_uom) || "ชิ้น", walk: num(row.display_walk_order), subgroup: text(row.display_sub_group), boxPar: text(row.item_category) === "ICE_CREAM" && text(row.short_code) !== "CONE" && (text(row.closing_count_mode) === "FULL_BOX_PAR_CHECK" || text(row.closing_count_mode) === "") }]));
    const displayIds = new Set(asRows(items.data).filter((row) => ["BAKERY_FROZEN", "ICE_CREAM", "MERCHANDISE"].includes(text(row.item_category))).map((row) => text(row.id)));
    const anomalies: FnbAuditAnomaly[] = [];
    const headConfigRows = headConfigs.error ? [] : asRows(headConfigs.data);
    const headsForBranch = (code: string): FnbEquipmentHead[] => {
      const visible = headConfigRows.filter((row) => !text(row.branch_code) || text(row.branch_code) === code);
      const byCode = new Map<string, Record<string, unknown>>();
      for (const row of [...visible].sort((left, right) => num(left.sort_order) - num(right.sort_order))) {
        const headCode = text(row.head_code);
        const current = byCode.get(headCode);
        const mine = text(row.branch_code) === code;
        if (!current || (mine && text(current.branch_code) !== code)) byCode.set(headCode, row);
      }
      const scoped = [...byCode.values()].sort((left, right) => num(left.sort_order) - num(right.sort_order)).map((row): FnbEquipmentHead => ({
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
      }));
      return scoped.length > 0 ? scoped : standardEquipmentHeads(scope);
    };
    const calibrationWriteOff = (reason: string) => reason === "CALIBRATION_EXCESS_SHOTS" || reason === "SYRUP_CALIBRATION_DISCARD";
    const limits = new Map(branchRows.map((branch) => [text(branch.branch_code), {
      doseMin: num(branch.coffee_dose_min_g) || 19.8,
      doseMax: num(branch.coffee_dose_max_g) || 20,
      timeMin: num(branch.espresso_time_min_s) || 22,
      timeMax: num(branch.espresso_time_max_s) || 28,
      yieldMin: num(branch.espresso_yield_min_g) || 38,
      yieldMax: num(branch.espresso_yield_max_g) || 40,
    }]));
    for (const row of asRows(equipment.data).filter((item) => codes.has(text(item.branch_code)))) {
      const code = text(row.branch_code);
      const configs = headsForBranch(code);
      for (const reading of readingsFromCalibration(row).heads) {
        const matchedConfig = configs.find((head) => head.headCode === reading.headCode);
        const warn = matchedConfig ? headWarning(matchedConfig, reading, code) : reading.warning;
        if (!warn) continue;
        const prefix = `⚠️ ${code} · `;
        anomalies.push({ branchCode: code, kind: "มาตรฐานอุปกรณ์", detail: warn.startsWith(prefix) ? warn.slice(prefix.length) : warn });
      }
    }
    for (const row of asRows(shiftListed.data).filter((item) => codes.has(text(item.branch_code)))) {
      const variance = num(row.cash_variance);
      if (variance !== 0) anomalies.push({ branchCode: text(row.branch_code), kind: "เงินสด", detail: `${text(row.shift_type)} คลาดเคลื่อน ${variance.toFixed(2)} บาท` });
      const snap = row.full_day_raw_snapshot_json && typeof row.full_day_raw_snapshot_json === "object" ? row.full_day_raw_snapshot_json as Record<string, unknown> : null;
      const raw = snap?.raw && typeof snap.raw === "object" ? snap.raw as Record<string, unknown> : null;
      const overrideReason = text(raw?.menuChecksumOverrideReason);
      if (overrideReason) anomalies.push({ branchCode: text(row.branch_code), kind: "ยืนยันสลิปเมนู", detail: `${text(row.shift_type)} ส่งยอดแบบระบุสาเหตุท้ายสลิป (บันทึก ${num(row.keyed_menu_total_qty)} / ท้ายสลิป ${num(row.pos_slip_footer_total_qty)} ชิ้น): ${overrideReason}` });
      if (row.is_late_backfill === true) anomalies.push({ branchCode: text(row.branch_code), kind: "ส่งปิดกะย้อนหลัง", detail: `${text(row.shift_type)} ส่งย้อนหลังล่าช้า ${num(row.late_backfill_hours)} ชม. (${text(row.late_reason_text) || "-"}) · ${text(row.late_exec_ack_status) === "EXEC_ACKNOWLEDGED" ? `รับทราบแล้วโดย ${text(row.late_exec_ack_by_name)}` : "รอพี่มะเส็งกดรับทราบ"}` });
    }
    for (const row of asRows(confirms.data).filter((item) => codes.has(text(item.branch_code)) && text(item.status_flag) === "ISSUE_REPORTED")) {
      anomalies.push({ branchCode: text(row.branch_code), kind: "แจ้งซ่อม", detail: text(row.section_title_th) || "พบจุดชำรุด" });
    }
    for (const row of asRows(counts.data).filter((item) => codes.has(text(item.branch_code)) && displayIds.has(text(item.item_id)) && num(item.shrinkage_diff_qty) > 0 && itemMeta.get(text(item.item_id))?.boxPar !== true)) {
      anomalies.push({ branchCode: text(row.branch_code), kind: "ของหาย", detail: `${itemName.get(text(row.item_id)) || "สินค้าโชว์"} หาย ${num(row.shrinkage_diff_qty)}` });
    }
    for (const row of asRows(writeOffs.data).filter((item) => codes.has(text(item.branch_code)) && text(item.status) !== "VOIDED" && !calibrationWriteOff(text(item.write_off_reason)))) {
      const note = text(row.notes);
      anomalies.push({ branchCode: text(row.branch_code), kind: "ตัดเสีย", detail: `${itemName.get(text(row.item_id)) || "รายการ"} · ${writeOffReasonLabel(text(row.write_off_reason))} ${num(row.qty_in_count_uom)}${note ? ` · หมายเหตุ: ${note}` : ""}` });
    }
    const matrix: FnbInspectorMatrixRow[] = branchRows.map((branch) => {
      const code = text(branch.branch_code);
      const opening = asRows(confirms.data).filter((row) => text(row.branch_code) === code && text(row.stage_code) === "OPENING");
      const done = new Set(opening.map((row) => sectionNumber("OPENING", text(row.section_key))).filter((value): value is number => value != null));
      const finished = opening.map((row) => text(row.confirmed_at)).filter(Boolean).sort().at(-1) ?? null;
      const wip = asRows(batches.data).filter((row) => text(row.branch_code) === code && text(row.batch_kind) === "PREP_BASE" && row.is_voided_duplicate !== true);
      const moved = asRows(transfers.data).filter((row) => text(row.branch_code) === code);
      const shiftRows = asRows(shiftListed.data).filter((row) => text(row.branch_code) === code);
      const first = shiftRows.find((row) => text(row.shift_type) === "MORNING");
      const second = shiftRows.find((row) => text(row.shift_type) === "AFTERNOON");
      const closingRows = asRows(confirms.data).filter((row) => text(row.branch_code) === code && text(row.stage_code) === "CLOSING");
      const sale = asRows(sales.data).find((row) => text(row.branch_code) === code);
      const requiredDoneCount = [...done].filter((n) => requiredOpeningSections.includes(n)).length;
      const closingDoneSet = new Set(closingRows.map((row) => sectionNumber("CLOSING", text(row.section_key))).filter((v): v is number => v != null));
      return {
        branchCode: code,
        branchName: text(branch.branch_name_th),
        openingDone: requiredDoneCount,
        openingTotal: requiredOpeningSections.length,
        targetOpenDate: branch.target_open_date == null ? null : text(branch.target_open_date).slice(0, 10),
        openingFinishedAt: finished,
        staffNames: [...new Set(opening.map((row) => text(row.confirmed_by_name)).filter(Boolean))],
        shift1Crew: crewNames(asRows(rosters.data).find((row) => text(row.branch_code) === code && text(row.shift_slot) === "SHIFT_1")?.crew_members_json),
        shift2Crew: crewNames(asRows(rosters.data).find((row) => text(row.branch_code) === code && text(row.shift_slot) === "SHIFT_2")?.crew_members_json),
        wipCount: wip.length + moved.length,
        wipAt: text(wip[0]?.opened_at) || text(moved[0]?.created_at) || null,
        shift1Staff: first ? text(first.staff_name) : null,
        shift1At: first ? text(first.created_at) : null,
        shift2Staff: second ? text(second.staff_name) : null,
        shift2At: second ? text(second.created_at) : null,
        closingDone: requiredClosingSections.every((n) => closingDoneSet.has(n)) || Boolean(sale),
        closingAt: text(closingRows[0]?.confirmed_at) || text(sale?.created_at) || null,
        holidayClosedLabel: (() => {
          const calendarHit = calendarClosedRows.find((item) => {
            const codes = Array.isArray(item.branch_codes) ? item.branch_codes.map((code) => text(code)).filter(Boolean) : [];
            return codes.length === 0 || codes.includes(code);
          });
          if (calendarHit) return text(calendarHit.title_th) || "วันหยุด";
          const overrideStart = text(branch.holiday_override_start).slice(0, 10);
          const overrideEnd = text(branch.holiday_override_end).slice(0, 10);
          if (text(branch.holiday_override_mode) === "CLOSED" && overrideStart && overrideEnd && overrideStart <= workDate && overrideEnd >= workDate) {
            return "วันหยุดสาขา";
          }
          return null;
        })(),
      };
    });
    const focus = codes.has(branchCode) ? branchCode : text(branchRows[0]?.branch_code);
    const photos: FnbAuditPhoto[] = [];
    const seenPhotos = new Set<string>();
    function pushPhoto(photo: FnbAuditPhoto) {
      if (!photo.url || seenPhotos.has(photo.url)) return;
      seenPhotos.add(photo.url);
      photos.push(photo);
    }
    const baseName = new Map(asRows(bases.data).map((row) => [text(row.base_code), { name: text(row.base_name_th), yieldMl: num(row.yield_qty_ml), active: row.is_active !== false }]));
    const sections = asRows(confirms.data).filter((row) => text(row.branch_code) === focus).map((row) => {
      const shot = urls(row.photo_urls);
      const sectionNo = sectionNumber(text(row.stage_code) === "CLOSING" ? "CLOSING" : "OPENING", text(row.section_key));
      const caption = `${sectionNo ? `หมวด ${sectionNo}` : text(row.section_title_th)} · ${clock(text(row.confirmed_at))} น.`;
      shot.forEach((url) => pushPhoto({ url, staff: text(row.confirmed_by_name), at: text(row.confirmed_at), caption, confirmationId: text(row.id), submissionId: null }));
      return { key: text(row.section_key), title: text(row.section_title_th), staff: text(row.confirmed_by_name), at: text(row.confirmed_at), status: text(row.status_flag), photos: shot };
    });
    const focusBatches = asRows(batches.data).filter((row) => text(row.branch_code) === focus && row.is_voided_duplicate !== true);
    const wip = focusBatches.map((row) => {
      const shot = urls(row.open_photo_urls);
      const label = text(row.prep_base_code) || itemName.get(text(row.item_id)) || "รายการ";
      shot.forEach((url) => pushPhoto({ url, staff: text(row.opened_by_name), at: text(row.opened_at), caption: `${label} · ${clock(text(row.opened_at))} น.`, confirmationId: null, submissionId: null }));
      return { label, portion: formatPrepPortionPct(num(row.packs_deducted), text(row.brew_portion_mode)), staff: text(row.opened_by_name), at: text(row.opened_at), sticker: text(row.sticker_label_text), photos: shot };
    });
    const fruitSlicePhotos = new Set(focusBatches.filter((batch) => num(batch.sliced_piece_count) > 0).flatMap((batch) => urls(batch.open_photo_urls)));
    const savedBasePhoto = text(recordOf(asRows(confirms.data).find((row) => text(row.branch_code) === focus && text(row.stage_code) === "OPENING" && text(row.section_key) === "SEC_1_PREP")?.payload_json).basePhotoUrl);
    const prepRows = await Promise.all(focusBatches.filter((row) => text(row.batch_kind) === "PREP_BASE").map(async (row) => {
      const code = text(row.prep_base_code);
      const base = baseName.get(code);
      const packs = num(row.packs_deducted);
      const yieldMl = base && packs > 0 && packs <= 1 ? base.yieldMl * packs : base?.yieldMl || 0;
      const opened = text(row.opened_at);
      const hour = opened ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", hourCycle: "h23" }).format(new Date(opened)) : "";
      const slot = text(row.shift_instance);
      const morningBrew = slot === "SHIFT_1" || slot === "OPENING" || (hour !== "" && hour < "11");
      return {
        id: text(row.id),
        label: `${code}${base?.name ? ` · ${base.name}` : ""}`,
        portion: formatPrepPortionPct(packs, text(row.brew_portion_mode)),
        yieldLabel: yieldMl > 0 ? formatFnbQty(yieldMl, "ml") : "",
        qtyLabel: text(row.brew_portion_mode) === "HALF_LIQUID_FULL_PACK" ? "ต้มครึ่งหม้อช่วงเย็น · เคลียร์สิ้นวัน" : "เคลียร์สิ้นวัน",
        sourceRefType: text(row.source_ref_type),
        staff: text(row.opened_by_name),
        at: opened,
        badge: morningBrew ? "เปิดร้านเช้า" : "ต้มเพิ่มระหว่างวัน",
        photos: await Promise.all(urls(row.open_photo_urls).filter((url) => url === savedBasePhoto || !fruitSlicePhotos.has(url)).map((url) => signFnbOperationsPhoto(url))),
      };
    }));
    const openSeen = new Map<string, Record<string, unknown>>();
    for (const row of focusBatches) {
      if (text(row.batch_kind) !== "OPEN_ITEM") continue;
      if (row.is_voided_duplicate === true || text(row.voided_at)) continue;
      const batchStatus = text(row.batch_status).toUpperCase();
      if (batchStatus === "VOID" || batchStatus === "VOIDED") continue;
      const key = text(row.item_id) || text(row.id);
      const prev = openSeen.get(key);
      if (!prev || text(row.opened_at) > text(prev.opened_at)) openSeen.set(key, row);
    }
    const sauceDayRows = asRows((await db.from("bar_sauce_configs").select("item_id,opened_shelf_life_days").eq("is_active", true).limit(80)).data);
    const sauceDays = new Map(sauceDayRows.map((row) => [text(row.item_id), positiveShelfDays(row.opened_shelf_life_days)]));
    const activeSauce = asRows((await db.from("bar_active_sauce_lots").select("item_id,open_mode,opened_date,bar_expires_date").eq("branch_code", focus).eq("lot_status", "ACTIVE").limit(40)).data);
    const sauceExpiry = new Map(activeSauce.map((row) => {
      const itemId = text(row.item_id);
      return [itemId, correctOpenedExpiry(text(row.opened_date), text(row.bar_expires_date), sauceDays.get(itemId) ?? 0)] as const;
    }));
    const openRows = await Promise.all([...openSeen.values()].filter((row) => {
      const label = itemName.get(text(row.item_id)) || "";
      return !label.startsWith("LEM") && !label.includes("เลมอน");
    }).map(async (row) => {
      const note = text(row.notes);
      const itemId = text(row.item_id);
      const expiry = sauceExpiry.get(itemId) || correctOpenedExpiry(text(row.opened_at), text(row.expires_at), sauceDays.get(itemId) ?? 0);
      const sticker = text(row.sticker_label_text);
      return {
        id: text(row.id),
        label: itemName.get(text(row.item_id)) || text(row.prep_base_code) || "วัตถุดิบ",
        qtyLabel: num(row.sliced_piece_count) > 0
          ? `${num(row.sliced_piece_count)} ${text(row.pack_uom) || "ลูก"} (เนื้อ ${num(row.actual_usable_qty)} g · ${row.is_estimated_net_weight === false ? "ชั่งจริง" : "ค่าเฉลี่ย"})`
          : note.match(/(\d+)\s*ลูก/) ? `${Number(note.match(/(\d+)\s*ลูก/)?.[1] || 0)} ลูก` : formatFnbQty(num(row.packs_deducted) || 1, text(row.pack_uom) || "ชิ้น", false),
        badge: note.includes("เปิดใช้") ? "เปิดใช้อยู่" : "เบิกใหม่",
        expiryLabel: expiry ? dayLabel(expiry) : (sticker || "เคลียร์สิ้นวัน"),
        sourceRefType: text(row.source_ref_type),
        staff: text(row.opened_by_name),
        at: text(row.opened_at),
        photos: await Promise.all(urls(row.open_photo_urls).map((url) => signFnbOperationsPhoto(url))),
      };
    }));
    for (const row of asRows(writeOffs.data).filter((item) => text(item.branch_code) === focus)) {
      urls(row.photo_urls).forEach((url) => pushPhoto({ url, staff: text(row.reported_by_name), at: text(row.created_at), caption: writeOffReasonLabel(text(row.write_off_reason)), confirmationId: null, submissionId: null }));
    }
    const focusOpening = asRows(confirms.data).filter((row) => text(row.branch_code) === focus && text(row.stage_code) === "OPENING");
    const sectionRow = (key: string) => focusOpening.find((row) => text(row.section_key) === key);
    const photoCards = (row: Record<string, unknown> | undefined, caption: string) => urls(row?.photo_urls).map((url) => ({ url, caption }));
    const band = limits.get(focus) ?? { doseMin: 19.8, doseMax: 20, timeMin: 22, timeMax: 28, yieldMin: 38, yieldMax: 40 };
    const equip = asRows(equipment.data).find((row) => text(row.branch_code) === focus);
    const sec1 = sectionRow("SEC_1_PREP");
    const sec1Payload = recordOf(sec1?.payload_json);
    const sec1Lines = (Array.isArray(sec1Payload.bases) ? sec1Payload.bases : []).flatMap((item) => {
      const rec = recordOf(item);
      const code = text(rec.code);
      if (!code) return [];
      const ml = num(rec.ml);
      const meta = baseName.get(code);
      if (meta && meta.active === false && ml <= 0) return [];
      const portion = text(rec.portion);
      const badge = portion === "CARRY_OVER"
        ? `พร้อมขาย ${formatFnbQty(ml, "ml")}${num(rec.morningAddedMl) > 0 ? ` (ยกมา ${formatFnbQty(num(rec.carryFromNightMl), "ml")} + เสริมเช้า ${formatFnbQty(num(rec.morningAddedMl), "ml")})` : num(rec.carryFromNightMl) > 0 ? " (ยกมาจากเมื่อคืน)" : ""}`
        : portion === "SKIP" || portion === "SKIP_EXISTING" ? "มีของเดิม" : `${formatPrepPortionPct(Number(portion), portion)}${ml > 0 ? ` · ${formatFnbQty(ml, "ml")}` : ""}`;
      return [`${code}\t${meta?.name || code}\t${badge}`];
    });
    if (Array.isArray(sec1Payload.produce)) {
      for (const item of sec1Payload.produce) {
        const rec = recordOf(item);
        const pieces = num(rec.pieces);
        if (pieces <= 0) continue;
        const grams = num(rec.grams);
        const label = text(rec.label) || "ลูก";
        const pCode = text(rec.code) || "LEM";
        const pName = text(rec.name) || "เลมอนสด";
        const netG = grams > 0 ? grams : num(rec.usable);
        const pBadge = `${pieces} ${label}${netG > 0 ? ` · เนื้อ ${netG} g (${rec.estimated === false ? "ชั่งจริง" : "ค่าเฉลี่ย"})` : ""}`;
        sec1Lines.push(`${pCode}\t${pName}\t${pBadge}`);
      }
    } else if (num(sec1Payload.lemons) > 0) sec1Lines.push(`LEM\tเลมอนสด\t${num(sec1Payload.lemons)} ลูก`);
    const prepLines = sec1Lines.length > 0 ? sec1Lines : prepRows.map((row) => `${row.label}: ${row.portion}${row.yieldLabel ? ` · ${row.yieldLabel}` : ""}`);
    const metric = (value: number | null, min: number, max: number, label: string, unit: string) => {
      if (value == null) return `${label} ยังไม่กรอก`;
      return `${label} ${value} ${unit}${value < min || value > max ? " · นอกช่วง" : ""}`;
    };
    const dose = equip?.grinder_dose_g == null ? null : num(equip.grinder_dose_g);
    const seconds = equip?.espresso_time_sec == null ? null : num(equip.espresso_time_sec);
    const shot = equip?.espresso_yield_g == null ? null : num(equip.espresso_yield_g);
    const syrupTarget = equip?.syrup_random_target_g == null ? null : num(equip.syrup_random_target_g);
    const syrupActual = equip?.syrup_measured_actual_g == null ? null : num(equip.syrup_measured_actual_g);
    const sec2 = sectionRow("SEC_2_EQUIP") ?? sectionRow("SEC_2_EQUIPMENT");
    const zoneFallback = (categories: string[]) => asRows(counts.data).filter((row) => text(row.branch_code) === focus && text(row.count_stage) === "OPENING").flatMap((row) => {
      const meta = itemMeta.get(text(row.item_id));
      if (!meta || !categories.includes(meta.category)) return [];
      return [{ id: text(row.item_id), name: meta.name, qty: num(row.counted_qty), uom: meta.uom }];
    });
    const sec4 = sectionRow("SEC_4_BAKERY_ICE");
    const sec5 = sectionRow("SEC_5_MERCH");
    const priorChecks = asRows((await db.from("daily_shelf_checks").select("item_id,actual_closing_front_qty").eq("branch_code", focus).eq("check_date", addFnbCalendarDays(workDate, -1)).limit(500)).data);
    const nightQty = new Map(priorChecks.flatMap((row) => row.actual_closing_front_qty == null ? [] : [[text(row.item_id), num(row.actual_closing_front_qty)] as const]));
    const carryName = (row: { id: string; name: string; qty: number }) => {
      const night = nightQty.get(row.id);
      if (night == null || Math.abs(night - row.qty) < 0.001) return row.name;
      return `${row.name} (เมื่อคืนปิดร้านนับได้ ${night} -> เช้านี้ ${row.qty})`;
    };
    const withCabinet = (rows: { id: string; name: string; qty: number; uom: string }[]) => rows.map((row) => {
      const meta = itemMeta.get(row.id);
      const ice = meta?.category === "ICE_CREAM" || meta?.category === "CONE" || (meta?.subgroup || "").includes("ไอศกรีม") || (meta?.subgroup || "").includes("โคน");
      return { ...row, cabinet: ice ? "ICE" as const : "BAKERY" as const };
    });
    const sec4Sorted = openingCountRows(sec4?.payload_json, zoneFallback(["BAKERY_FROZEN", "ICE_CREAM", "CONE"])).map((row) => ({ ...row, name: carryName(row) })).sort((left, right) => {
      const a = itemMeta.get(left.id);
      const b = itemMeta.get(right.id);
      return compareDisplayFamily(
        { family: resolveDisplayFamily({ category: a?.category, subGroup: a?.subgroup, shortCode: a?.code }), walk: a?.walk || 0, name: left.name },
        { family: resolveDisplayFamily({ category: b?.category, subGroup: b?.subgroup, shortCode: b?.code }), walk: b?.walk || 0, name: right.name },
      );
    });
    const sec4Summary = countSummary(withCabinet(sec4Sorted), Boolean(sec4));
    const sec5Summary = countSummary(openingCountRows(sec5?.payload_json, zoneFallback(["MERCHANDISE"])).map((row) => ({ ...row, name: carryName(row) })), Boolean(sec5));
    const sec6 = sectionRow("SEC_6_CASH_FLOAT");
    const weekday = bangkokWeekday(workDate);
    const openingSpots = asRows(cleaningSpots.data).filter((row) => {
      if (text(row.branch_code) !== focus || text(row.stage_code) !== "OPENING") return false;
      if (text(row.schedule_type) !== "WEEKLY") return true;
      const days = Array.isArray(row.schedule_weekdays) ? row.schedule_weekdays.map((day) => Number(day)) : [];
      return days.length === 0 || days.includes(weekday);
    });
    const openingLogs = asRows(cleaningLogs.data).filter((row) => text(row.branch_code) === focus && text(row.stage_code) === "OPENING" && text(row.photo_url).startsWith("http"));
    const sec7 = sectionRow("SEC_7_CLEANING");
    const sec7PayloadSpots = Array.isArray(recordOf(sec7?.payload_json).spots) ? recordOf(sec7?.payload_json).spots as unknown[] : [];
    const sec7Photos = new Map<string, string>();
    for (const row of openingLogs) sec7Photos.set(text(row.photo_url), text(row.spot_name_th) || "หมวด 7");
    for (const item of sec7PayloadSpots) {
      const rec = recordOf(item);
      const photo = text(rec.photoUrl || rec.photo_url);
      if (photo.startsWith("http")) sec7Photos.set(photo, text(rec.name || rec.spot_name_th) || "หมวด 7");
    }
    urls(sec7?.photo_urls).forEach((url) => { if (!sec7Photos.has(url)) sec7Photos.set(url, "หมวด 7"); });
    const sec7Total = Math.max(openingSpots.length, sec7PayloadSpots.length, sec7Photos.size);
    const lotRows = activeSauce;
    const sauceLines = lotRows.length > 0 ? lotRows.map((row) => {
      const meta = itemMeta.get(text(row.item_id));
      const mode = text(row.open_mode);
      const expiry = sauceExpiry.get(text(row.item_id)) || text(row.bar_expires_date);
      const date = formatFnbDateYYMMDD(expiry);
      const fresh = text(row.opened_date) === workDate && (mode === "NEW_BOTTLE_STOCK_DEDUCT" || mode === "FRESH_ISSUE");
      const badge = fresh ? "แกะใหม่" : mode === "INITIAL_BAR_SETUP_NO_DEDUCT" || mode === "BASELINE" ? "ตั้งค่าเริ่มต้น" : "พร้อมใช้";
      return `${meta?.code || "ซอส"}\t${meta?.name || "ซอส"}\t${badge}\t${date}`;
    }) : openRows.length > 0 ? openRows.map((row) => `${row.label}\t${row.qtyLabel}\tพร้อมใช้\t${row.expiryLabel}`) : ["ยังไม่มีภาชนะเปิดใช้"];
    const headReadings = readingsFromCalibration(equip ?? null);
    const focusHeads = headsForBranch(focus);
    const headLines = headReadings.heads.length > 0
      ? headReadings.heads.map((head) => {
          const matchedConfig = focusHeads.find((item) => item.headCode === head.headCode);
          const warn = matchedConfig ? headWarning(matchedConfig, head, focus) : head.warning;
          return warn ? `${equipmentReadingLine(head)} · ${warn}` : equipmentReadingLine(head);
        })
      : [metric(dose, band.doseMin, band.doseMax, "โดส", "g"), metric(seconds, band.timeMin, band.timeMax, "เวลาช็อต", "s"), metric(shot, band.yieldMin, band.yieldMax, "น้ำหนักช็อต", "g"), `เครื่องน้ำเชื่อม ${syrupTarget ?? "-"} g · ชั่งจริง ${syrupActual ?? "-"} g`];
    const coffeeHeads = headReadings.heads.filter((head) => !isSyrupHead(head));
    const totalCoffeeG = Math.round(coffeeHeads.reduce((sum, head) => sum + head.shots * head.doseG, 0) * 100) / 100;
    const totalShots = coffeeHeads.reduce((sum, head) => sum + (head.shots || 0), 0);
    const extraG = Math.round(coffeeHeads.reduce((sum, head) => {
      const matchedConfig = focusHeads.find((item) => item.headCode === head.headCode);
      const dose = head.doseG || matchedConfig?.targetDoseG || 20;
      return sum + Math.max(0, (head.shots || 0) - 1) * dose;
    }, 0) * 100) / 100;
    const section2Lines = coffeeHeads.length > 0
      ? [...headLines, `☕ ใช้เมล็ดกาแฟเทสต์รวม ${totalCoffeeG} g (${totalShots} ช็อต${extraG > 0 ? ` · เกินเกณฑ์ปกติ +${extraG} g` : " · ตามเกณฑ์มาตรฐาน"})`]
      : headLines;
    const headPhotos = [...new Map(headReadings.heads.flatMap((head) => {
      const urls = (head.photoUrls?.length ? head.photoUrls : head.photoUrl ? [head.photoUrl] : []).filter((url) => url.startsWith("http"));
      return urls.map((url, index) => [photoIdentity(url), { url, caption: `${head.label}${urls.length > 1 ? ` #${index + 1}` : ""}` }] as const);
    })).values()];
    const section2Photos = [...headPhotos, ...photoCards(sec2, "หมวด 2"), ...photoCards(equip, "หมวด 2")].filter((photo, index, list) => list.findIndex((item) => photoIdentity(item.url) === photoIdentity(photo.url)) === index);
    const section1Photos: { url: string; caption: string }[] = [];
    const basePhotoUrl = text(sec1Payload.basePhotoUrl);
    const producePhotoUrl = text(sec1Payload.producePhotoUrl);
    if (basePhotoUrl.startsWith("http")) section1Photos.push({ url: basePhotoUrl, caption: "ชุดเบสเปิดร้าน" });
    if (producePhotoUrl.startsWith("http")) section1Photos.push({ url: producePhotoUrl, caption: "ชั่งเลมอนสด" });
    for (const url of urls(sec1?.photo_urls)) {
      if (section1Photos.some((photo) => photo.url === url)) continue;
      section1Photos.push({ url, caption: fruitSlicePhotos.has(url) ? "ชั่งเลมอนสด" : "หมวด 1" });
    }
    const openingCards: FnbInspectorOpeningCard[] = [
      { no: 1, title: "หมวดที่ 1: เตรียมวัตถุดิบเบสและหั่นเลมอน", staff: text(sec1?.confirmed_by_name), at: text(sec1?.confirmed_at), lines: prepLines.length ? prepLines : ["ยังไม่บันทึก"], zeroNote: "", photos: section1Photos },
      { no: 2, title: "หมวดที่ 2: มาตรฐานอุปกรณ์", staff: text(sec2?.confirmed_by_name), at: text(sec2?.confirmed_at), lines: section2Lines, zeroNote: "", photos: section2Photos },
      { no: 3, title: "หมวดที่ 3: ซอสและวัตถุดิบเปิดใช้หน้าบาร์", staff: text(sectionRow("SEC_3_SAUCE")?.confirmed_by_name), at: text(sectionRow("SEC_3_SAUCE")?.confirmed_at), lines: sauceLines, zeroNote: "", photos: photoCards(sectionRow("SEC_3_SAUCE"), "หมวด 3") },
      { no: 4, title: "หมวดที่ 4: ตู้แช่เบเกอรี่และไอศกรีม", staff: text(sec4?.confirmed_by_name), at: text(sec4?.confirmed_at), lines: sec4Summary.lines, zeroNote: sec4Summary.zeroNote, zeroNames: sec4Summary.zeroNames, photos: photoCards(sec4, "หมวด 4") },
      { no: 5, title: "หมวดที่ 5: ชั้นโชว์ของพรีเมียม", staff: text(sec5?.confirmed_by_name), at: text(sec5?.confirmed_at), lines: sec5Summary.lines, zeroNote: sec5Summary.zeroNote, zeroNames: sec5Summary.zeroNames, photos: photoCards(sec5, "หมวด 5") },
      { no: 6, title: "หมวดที่ 6: เงินสดในเก๊ะ", staff: text(sec6?.confirmed_by_name), at: text(sec6?.confirmed_at), lines: [sec6 ? moneyLabel(num(sec6.numeric_amount)) : "ยังไม่บันทึกเงินสด"], zeroNote: "", photos: photoCards(sec6, "หมวด 6") },
      { no: 7, title: "หมวดที่ 7: ความสะอาดเปิดร้าน", staff: text(sec7?.confirmed_by_name) || text(openingLogs[0]?.checked_by_name), at: text(sec7?.confirmed_at) || text(openingLogs[0]?.checked_at), lines: [sec7 ? `ยืนยันแล้ว ${sec7Photos.size} / ${sec7Total} จุด` : `ถ่ายแล้ว ${openingLogs.length} / ${openingSpots.length} จุด`], zeroNote: "", photos: [...sec7Photos.entries()].map(([url, caption]) => ({ url, caption })) },
    ];
    const visibleOpeningCards = openingCards.filter((card) => (card.no !== 4 || brandHasSec4 || Boolean(sec4)) && (card.no !== 5 || brandHasSec5 || Boolean(sec5)));
    for (const card of visibleOpeningCards) {
      card.photos.forEach((photo) => pushPhoto({ url: photo.url, staff: card.staff, at: card.at, caption: photo.caption, confirmationId: null, submissionId: null }));
    }
    const focusShifts = asRows(shiftListed.data).filter((row) => text(row.branch_code) === focus);
    const rawShiftCards = focusShifts.flatMap((row) => {
      const shift = text(row.shift_type);
      if (shift !== "MORNING" && shift !== "AFTERNOON") return [];
      const attachments = recordOf(row.report_attachments_json);
      const linemanShots = urls(attachments.lineman);
      const grabShots = urls(attachments.grab);
      const photos: { group: string; url: string }[] = [];
      urls(row.slip_image_urls).forEach((url) => photos.push({ group: "สลิปยอดขาย POS", url }));
      urls(row.menu_slip_image_urls).forEach((url) => photos.push({ group: "สลิปรายเมนู POS", url }));
      if (linemanShots.length > 0 || grabShots.length > 0) {
        linemanShots.forEach((url) => photos.push({ group: "หน้าจอ LineMan", url }));
        grabShots.forEach((url) => photos.push({ group: "หน้าจอ Grab / K SHOP", url }));
      } else {
        urls(row.app_screen_image_urls).forEach((url) => photos.push({ group: "หน้าจอ LineMan / Grab / K SHOP", url }));
      }
      const ack = text(row.handover_ack_photo_url);
      if (ack.startsWith("http")) photos.push({ group: "รูปตรวจรับเงินสด", url: ack });
      const extras = Array.isArray(attachments.supplemental) ? attachments.supplemental as unknown[] : [];
      for (const item of extras) {
        const rec = item && typeof item === "object" ? item as Record<string, unknown> : {};
        const url = text(rec.url);
        if (url.startsWith("http")) photos.push({ group: `แนบเพิ่มหลังอนุมัติ (เหตุผล: ${text(rec.reason)})`, url });
      }
      return [{
        shift: shift as "MORNING" | "AFTERNOON",
        staff: text(row.staff_name),
        makerName: text(row.maker_name),
        checkerName: text(row.checker_name),
        checkerMethod: text(row.checker_method),
        closedByName: text(row.closed_by_name) || text(row.staff_name),
        closingStatus: text(row.status) || "SUBMITTED",
        at: text(row.created_at),
        orderCount: num(row.order_count),
        grossSales: num(row.gross_sales),
        promoDiscount: num(row.pos_promo_coupon_discount),
        deliveryDiscount: num(row.delivery_price_diff_discount),
        storeDiscount: num(row.pos_store_manual_discount),
        netSales: num(row.net_sales_inc_vat),
        cash: num(row.cash_pos_amount),
        qr: num(row.qr_amount),
        kshop: num(row.kshop_app_amount),
        lineman: num(row.lineman_gross_amount),
        linemanApp: num(row.lineman_app_amount),
        grab: num(row.grab_gross_amount),
        grabGp: num(row.grab_gp_amount),
        grabNet: num(row.grab_net_payout_amount),
        webapp: num(row.webapp_amount),
        openingFloat: num(row.opening_float_amount) || 1200,
        drawerCounted: num(row.drawer_total_cash_counted),
        cashHandover: num(row.cash_handover_to_next_shift),
        cashVariance: num(row.cash_variance),
        handoverStatus: text(row.handover_status),
        handoverAcceptedByName: text(row.handover_accepted_by_name),
        handoverAcceptedAt: text(row.handover_accepted_at),
        handoverCounted: num(row.handover_counted_drawer_cash),
        handoverAckNote: text(row.handover_ack_note),
        depositChannel: text(row.deposit_channel),
        sevenAmount: num(row.seven_eleven_deposit_amount),
        sevenFee: num(row.seven_eleven_fee_thb),
        sevenSlipUrl: text(row.seven_eleven_slip_url),
        eodDeposit: num(row.total_cash_for_eod_deposit),
        photos,
        fullDayPosUrls: shift === "AFTERNOON" ? urls(row.full_day_pos_slip_urls) : [],
        fullDayMenuUrls: shift === "AFTERNOON" ? urls(row.full_day_menu_slip_urls) : [],
        fullDayAuditStatus: text(row.full_day_audit_status),
        fullDayAuditResult: fullDayAuditOf(row.full_day_audit_result_json),
        fullDayAuditedByName: text(row.full_day_audited_by_name),
        fullDayAuditedAt: text(row.full_day_audited_at),
      }];
    });
    const shiftCards = await Promise.all(rawShiftCards.map(async (card) => ({
      ...card,
      photos: await Promise.all(card.photos.map(async (photo) => ({ ...photo, url: await signFnbOperationsPhoto(photo.url) }))),
      sevenSlipUrl: card.sevenSlipUrl ? await signFnbOperationsPhoto(card.sevenSlipUrl) : "",
      fullDayPosUrls: await Promise.all((card.fullDayPosUrls || []).map((url) => signFnbOperationsPhoto(url))),
      fullDayMenuUrls: await Promise.all((card.fullDayMenuUrls || []).map((url) => signFnbOperationsPhoto(url))),
    })));
    const focusWriteOffs = asRows(writeOffs.data).filter((row) => text(row.branch_code) === focus && text(row.status) !== "VOIDED" && !calibrationWriteOff(text(row.write_off_reason))).map((row) => ({
      id: text(row.id),
      item: itemName.get(text(row.item_id)) || "รายการ",
      reason: writeOffReasonLabel(text(row.write_off_reason)),
      qty: num(row.qty_in_count_uom),
      shift: text(row.shift_type),
      cost: num(row.total_loss_cost_thb),
      staff: text(row.reported_by_name),
      at: text(row.created_at),
      photos: urls(row.photo_urls),
    }));
    const closingConfirms = asRows(confirms.data).filter((row) => text(row.branch_code) === focus && text(row.stage_code) === "CLOSING");
    const cashRow = closingConfirms.find((row) => ["CLOSE_1_CASH", "CLOSE_1_CASH_FLOAT", "SEC_1_CASH_FLOAT"].includes(text(row.section_key)));
    const closingCash = cashRow ? {
      amount: num(cashRow.numeric_amount),
      expected: num(cashRow.expected_amount) || 1200,
      staff: text(cashRow.confirmed_by_name),
      at: text(cashRow.confirmed_at),
      photos: urls(cashRow.photo_urls).map((url) => ({ url, caption: "เงินสดติดเก๊ะปิดร้าน" })),
    } : null;
    const closingSpots = asRows(cleaningLogs.data).filter((row) => text(row.branch_code) === focus && text(row.stage_code) === "CLOSING").map((row) => ({
      name: text(row.spot_name_th) || "จุดความสะอาดปิดร้าน",
      url: text(row.photo_url),
      staff: text(row.checked_by_name),
      at: text(row.checked_at),
    })).filter((row) => row.url.startsWith("http"));
    const displayCats = new Set(["BAKERY_FROZEN", "ICE_CREAM", "MERCHANDISE", "CONE"]);
    const shrinkMap = new Map<string, { item: string; shortCode: string; uom: string; group: "BAKERY" | "ICE" | "MERCH"; family: string; walkOrder: number; opening: number; replenished: number; sold: number; wasted: number; counted: number; hasCount: boolean; fromSheet: boolean; boxPar: boolean; reasonNote: string; subStockBoxes: number | null; frontOpenGrams: number | null; coneSubQty: number; isPuffPairSold: boolean }>();
    function shrinkGroup(category: string, subgroup: string): "BAKERY" | "ICE" | "MERCH" {
      if (category === "ICE_CREAM" || category === "CONE" || subgroup.includes("ไอศกรีม") || subgroup.includes("โคน")) return "ICE";
      if (category === "MERCHANDISE") return "MERCH";
      return "BAKERY";
    }
    function shrinkRow(itemId: string) {
      const meta = itemMeta.get(itemId);
      if (!meta || !displayCats.has(meta.category)) return null;
      const current = shrinkMap.get(itemId) ?? { item: meta.name, shortCode: meta.code, uom: meta.boxPar ? "กล่อง" : meta.uom, group: shrinkGroup(meta.category, meta.subgroup), family: resolveDisplayFamily({ category: meta.category, subGroup: meta.subgroup, shortCode: meta.code }), walkOrder: meta.walk, opening: 0, replenished: 0, sold: 0, wasted: 0, counted: 0, hasCount: false, fromSheet: false, boxPar: meta.boxPar, reasonNote: "", subStockBoxes: null, frontOpenGrams: null, coneSubQty: 0, isPuffPairSold: /^BK-PUFF/i.test(meta.code) || /แป้งพัฟ|พัฟครีมชีส|พัฟถั่วแดง|พัฟสตรอ/i.test(meta.name) };
      shrinkMap.set(itemId, current);
      return current;
    }
    for (const row of asRows(counts.data).filter((item) => text(item.branch_code) === focus)) {
      const bucket = shrinkRow(text(row.item_id));
      if (!bucket) continue;
      const stage = text(row.count_stage);
      if (stage === "OPENING") bucket.opening += num(row.counted_qty);
      if (stage === "CLOSING") {
        bucket.counted = num(row.counted_qty);
        bucket.hasCount = true;
        bucket.replenished = num(row.replenished_in_qty);
        bucket.sold = num(row.pos_sold_qty);
        bucket.wasted = num(row.waste_qty);
        if (num(row.replenished_in_qty) > 0 || num(row.waste_qty) > 0) bucket.fromSheet = true;
      }
    }
    const locations = await db.from("storage_locations").select("location_code,zone_type").eq("branch_code", focus).eq("is_active", true).limit(20);
    const frontLocCode = text(asRows(locations.data).find((item) => text(item.zone_type) === "FRONT_DISPLAY")?.location_code);
    const subLocCode = text(asRows(locations.data).find((item) => text(item.zone_type) === "SUB_STOCK")?.location_code);
    for (const row of asRows(transfers.data).filter((item) => text(item.branch_code) === focus && text(item.to_location_code) === frontLocCode && !text(item.notes).startsWith("CANCELLED|") && !text(item.notes).startsWith("[AUTO_SYNC]") && !text(item.notes).startsWith("[AUTO_BAR_ROLLOVER]"))) {
      const bucket = shrinkRow(text(row.item_id));
      if (bucket && !bucket.fromSheet) bucket.replenished += num(row.qty_in_count_uom);
    }
    for (const row of focusWriteOffs) {
      const source = asRows(writeOffs.data).find((item) => text(item.id) === row.id);
      const bucket = source ? shrinkRow(text(source.item_id)) : null;
      if (bucket && !bucket.fromSheet) bucket.wasted += row.qty;
    }
    const shelfToday = await db.from("daily_shelf_checks").select("item_id,actual_closing_front_qty,back_qty,variance_reason_code,variance_note,recount_attempts,counted_by_name").eq("branch_code", focus).eq("check_date", workDate).limit(500);
    for (const row of asRows(shelfToday.data)) {
      if (row.actual_closing_front_qty == null || row.actual_closing_front_qty === "") continue;
      const bucket = shrinkRow(text(row.item_id));
      if (!bucket) continue;
      bucket.counted = num(row.actual_closing_front_qty);
      bucket.hasCount = true;
      if (bucket.boxPar && row.back_qty != null && row.back_qty !== "") bucket.subStockBoxes = num(row.back_qty);
      const reasonCode = text(row.variance_reason_code);
      const reasonLabel = reasonCode === "FORGOT_MIDDAY_RESTOCK_LOG" ? "ลืมกดลงเบิกเติมตู้ระหว่างวัน" : reasonCode === "FORGOT_WASTE_LOG" ? "ลืมแจ้งตัดของเสีย" : reasonCode === "REMADE_OR_SAMPLE" ? "ทำผิด/ชิมเทสต์" : reasonCode === "CONE_BROKEN" ? "โคนแตกหัก/บิ่นในหลอด" : reasonCode === "UNEXPLAINED_SHRINKAGE" ? "คลาดเคลื่อนจริง รอตรวจสอบ" : "";
      bucket.reasonNote = [reasonLabel, text(row.variance_note)].filter(Boolean).join(" · ");
      if (bucket.reasonNote) anomalies.push({ branchCode: focus, kind: "ส่วนต่างปิดร้าน", detail: `${bucket.item}: ${bucket.reasonNote}` });
    }
    const soldPack = await posSoldDetailsByItem(focus, workDate);
    for (const [itemId, qty] of soldPack.sold) {
      const bucket = shrinkMap.get(itemId);
      if (!bucket) continue;
      bucket.sold = Math.round(qty * 100) / 100;
      if (soldPack.coneSubActive && (bucket.shortCode === "IC" || bucket.shortCode === "CONE" || bucket.shortCode === "SLEEVE-ICECREAM")) {
        bucket.coneSubQty = soldPack.substitutedConeQty;
        bucket.sold = 0;
      }
    }
    if (soldPack.coneSubActive) {
      for (const bucket of shrinkMap.values()) {
        if (bucket.shortCode === "IC" || bucket.shortCode === "CONE" || bucket.shortCode === "SLEEVE-ICECREAM") {
          bucket.coneSubQty = soldPack.substitutedConeQty;
          bucket.sold = 0;
        }
      }
    }
    const aggregated = await callFnbRpc("get_branch_stock_balances_aggregated", { p_branch_codes: [focus], p_item_ids: null });
    const balanceBody = aggregated.data && typeof aggregated.data === "object" ? aggregated.data as Record<string, unknown> : {};
    const balanceRows = !aggregated.error && balanceBody.ok !== false
      ? asRows(Array.isArray(balanceBody.rows) ? balanceBody.rows : Array.isArray(aggregated.data) ? aggregated.data : [])
      : asRows((await db.from("stock_ledger").select("item_id,location_code,qty_delta").eq("branch_code", focus).limit(8000)).data);
    const fromRpc = !aggregated.error && balanceBody.ok !== false;
    const frontGrams = new Map<string, number>();
    for (const row of balanceRows) {
      if (!frontLocCode || text(row.location_code) !== frontLocCode) continue;
      const itemId = text(row.item_id);
      frontGrams.set(itemId, (frontGrams.get(itemId) ?? 0) + (fromRpc ? num(row.recipe_qty) : num(row.qty_delta)));
    }
    for (const [itemId, bucket] of shrinkMap) {
      if (bucket.boxPar && frontGrams.has(itemId)) bucket.frontOpenGrams = frontGrams.get(itemId) ?? null;
    }
    if (subLocCode) {
      const subCounts = await db.from("zone_stock_counts").select("item_id,counted_qty").eq("branch_code", focus).eq("location_code", subLocCode).eq("count_date", workDate).eq("count_stage", "CLOSING").limit(500);
      for (const row of asRows(subCounts.data)) {
        const bucket = shrinkMap.get(text(row.item_id));
        if (bucket?.boxPar && bucket.subStockBoxes == null) bucket.subStockBoxes = num(row.counted_qty);
      }
    }
    for (const section of [sec4, sec5]) {
      const raw = recordOf(section?.payload_json).overnight_variances;
      if (!Array.isArray(raw)) continue;
      for (const item of raw) {
        const rec = recordOf(item);
        const detail = [text(rec.name) || text(rec.code), `เมื่อคืน ${text(rec.nightQty)}`, `เช้า ${text(rec.morningQty)}`, text(rec.reason), text(rec.note)].filter(Boolean).join(" · ");
        if (text(rec.reason) || text(rec.note)) anomalies.push({ branchCode: focus, kind: "รอยต่อเช้า", detail });
      }
    }
    const shrinkage = [...shrinkMap.values()].map((row) => {
      const brought = row.opening + row.replenished;
      const sold = Math.round(row.sold * 100) / 100;
      const expectedSold = row.boxPar ? 0 : sold;
      const rawExpected = Math.round((brought - row.wasted - expectedSold) * 100) / 100;
      const expected = Math.max(0, rawExpected);
      const missing = row.boxPar ? false : row.hasCount && row.counted + 0.001 < expected;
      return { family: row.family, item: row.item, shortCode: row.shortCode, uom: row.uom, group: row.group, walkOrder: row.walkOrder, opening: row.opening, replenished: row.replenished, sold, wasted: row.wasted, expected, rawExpected, counted: row.hasCount ? row.counted : null, missing, boxPar: row.boxPar, reasonNote: row.reasonNote, subStockBoxes: row.subStockBoxes, frontOpenGrams: row.frontOpenGrams, coneSubQty: row.coneSubQty, isPuffPairSold: row.isPuffPairSold };
    }).sort((left, right) => compareDisplayFamily({ family: left.family, walk: left.walkOrder, name: left.item }, { family: right.family, walk: right.walkOrder, name: right.item })).map(({ family, ...row }) => row);
    const closingSpotTotal = asRows(cleaningSpots.data).filter((row) => text(row.branch_code) === focus && text(row.stage_code) === "CLOSING").length;
    const closingSpotDone = asRows(cleaningLogs.data).filter((row) => text(row.branch_code) === focus && text(row.stage_code) === "CLOSING").length;
    const voidedWip = asRows(batches.data).filter((row) => text(row.branch_code) === focus && row.is_voided_duplicate === true).map((row) => ({
      id: text(row.id),
      label: text(row.prep_base_code) || itemName.get(text(row.item_id)) || "รายการ",
      qtyLabel: text(row.batch_kind) === "PREP_BASE"
        ? formatPrepPortionPct(num(row.packs_deducted), text(row.brew_portion_mode))
        : formatFnbQty(num(row.packs_deducted) || num(row.sliced_piece_count) || 1, text(row.pack_uom) || "ชิ้น", false),
      stockSummary: typeof row.stock_reversed_summary === "string" && text(row.stock_reversed_summary) ? text(row.stock_reversed_summary) : (row.stock_reversed_summary ? JSON.stringify(row.stock_reversed_summary) : "ยกเลิกสถานะหน้าบาร์"),
      reason: text(row.void_reason),
      staff: text(row.voided_by_name),
      at: text(row.voided_at),
    }));
    const remakes = asRows(remakeLogs.data).filter((row) => text(row.branch_code) === focus).map((row) => {
      const lines = Array.isArray(row.bom_deducted_summary_json) ? row.bom_deducted_summary_json : [];
      const summary = lines.map((item) => {
        const rec = recordOf(item);
        return `${text(rec.code)} ${num(rec.qty)} ${text(rec.uom)}`.trim();
      }).filter(Boolean).join(", ");
      return {
        id: text(row.id),
        shift: text(row.shift_type),
        menu: text(row.menu_name_th),
        qty: num(row.qty_cups),
        category: text(row.mistake_category),
        staff: text(row.mistake_staff_name),
        cost: num(row.total_bom_loss_thb),
        summary,
        photos: urls(row.photo_urls),
        at: text(row.created_at),
      };
    });
    let chatornBaseCarry: FnbInspectorDetail["chatornBaseCarry"] = null;
    if (scope === "CHATORN") {
      try {
        const carryListed = await db.from("prep_base_carry_logs").select("base_code,opening_available_ml,midday_brewed_ml,leftover_good_ml,discarded_expired_ml,brewed_tonight_ml,carry_to_tomorrow_ml,implied_consumed_ml,photo_urls,recorded_by_name,updated_at,notes").eq("branch_code", focus).eq("work_date", workDate).limit(20);
        const carryRows = carryListed.error ? [] : asRows(carryListed.data);
        const closeWaste = asRows(confirms.data).find((row) => text(row.branch_code) === focus && text(row.section_key) === "CLOSE_4_WASTE");
        if (carryRows.length > 0 || closeWaste) {
          const photos = await Promise.all([...new Set(carryRows.flatMap((row) => urls(row.photo_urls)))].map(async (url) => ({ url: await signFnbOperationsPhoto(url), caption: "เบสคงเหลือยกยอด" })));
          const discarded = carryRows.filter((row) => num(row.discarded_expired_ml) > 0);
          for (const row of discarded) {
            anomalies.push({ branchCode: focus, kind: "เบสหมดอายุ", detail: `${baseName.get(text(row.base_code))?.name || text(row.base_code)} เททิ้งหมดอายุ ${formatFnbQty(num(row.discarded_expired_ml), "ml")}` });
          }
          chatornBaseCarry = {
            staff: text(carryRows[0]?.recorded_by_name) || text(closeWaste?.confirmed_by_name),
            at: text(carryRows[0]?.updated_at) || text(closeWaste?.confirmed_at),
            notes: carryRows.map((row) => text(row.notes)).filter(Boolean).join(" · ") || text(closeWaste?.section_title_th),
            photos,
            lines: carryRows.map((row) => ({
              code: text(row.base_code),
              name: baseName.get(text(row.base_code))?.name || text(row.base_code),
              poolTodayMl: num(row.opening_available_ml) + num(row.midday_brewed_ml),
              leftoverGoodMl: num(row.leftover_good_ml),
              discardedExpiredMl: num(row.discarded_expired_ml),
              brewedTonightMl: num(row.brewed_tonight_ml),
              carryToTomorrowMl: num(row.carry_to_tomorrow_ml),
              impliedConsumedMl: num(row.implied_consumed_ml),
            })),
          };
        }
      } catch {
        chatornBaseCarry = null;
      }
    }
    const loadedWaste = await loadEodWasteBreakdown(focus, workDate);
    const eodWaste = loadedWaste && !showCost ? {
      ...loadedWaste,
      totalCostThb: 0,
      lines: loadedWaste.lines.map((line) => ({ ...line, costThb: 0, bom: line.bom.map((item) => ({ ...item, unitCostThb: 0, lineCostThb: 0 })) })),
    } : loadedWaste;
    const wasteRows = asRows(wasteLogs.data).filter((row) => text(row.branch_code) === focus).map((row) => ({
      staff: text(row.staff_name),
      cost: num(row.yield_adjusted_loss_thb) || num(row.total_waste_cost_thb),
      notes: text(row.notes),
      photos: urls(row.photo_urls),
    }));
    return result({
      matrix,
      anomalies,
      showCost,
      detail: {
        sections,
        openingCards: visibleOpeningCards,
        wip,
        prepRows,
        openRows,
        replenishments: asRows(transfers.data).filter((row) => text(row.branch_code) === focus && !text(row.notes).startsWith("CANCELLED|")).map((row) => ({
          id: text(row.id),
          itemId: text(row.item_id),
          item: itemName.get(text(row.item_id)) || "สินค้า",
          qty: num(row.qty_in_count_uom),
          at: text(row.created_at),
          staff: text(row.staff_name),
          cancelled: false,
        })),
        writeOffs: focusWriteOffs,
        voidedWip,
        remakes,
        shiftCards,
        menus: asRows(menuSales.data).filter((row) => text(row.branch_code) === focus).map((row) => ({
          shift: text(row.shift_type),
          name: text(row.raw_menu_name),
          size: text(row.cup_size) || "R",
          qty: num(row.qty_sold),
          amount: num(row.sales_amount),
        })),
        closingCash,
        closingSpots,
        closingSpotTotal,
        closingSpotDone,
        shrinkage,
        wasteLogs: wasteRows,
        eodWaste,
        shifts: focusShifts.map((row) => ({ shift: text(row.shift_type), staff: text(row.staff_name), variance: num(row.cash_variance) })),
        photos,
        chatornBaseCarry,
      },
    });
  } catch (error) {
    return caught(empty, error, "อ่านภาพรวมสาขาไม่สำเร็จ");
  }
}

export async function getEodWasteBreakdownAction(branchCode: string, workDate: string): Promise<FnbActionResult<{ breakdown: FnbEodWasteBreakdown | null; showCost: boolean }>> {
  try {
    const ctx = await desk();
    const showCost = isFnbExecutive(ctx) || ctx.fnbGuardrailPermissions.can_view_cost_price;
    const loaded = await loadEodWasteBreakdown(branchCode, workDate);
    if (!loaded || showCost) return result({ breakdown: loaded, showCost });
    return result({
      showCost,
      breakdown: { ...loaded, totalCostThb: 0, lines: loaded.lines.map((line) => ({ ...line, costThb: 0, bom: line.bom.map((item) => ({ ...item, unitCostThb: 0, lineCostThb: 0 })) })) },
    });
  } catch (error) {
    return caught({ breakdown: null, showCost: false }, error, "อ่านรายละเอียดเททิ้งไม่สำเร็จ");
  }
}

export async function voidBarWipBatchAction(input: { batchId: string; reason: string }): Promise<FnbActionResult<{ ok: boolean; summary: string }>> {
  const blank = { ok: false, summary: "" };
  try {
    const ctx = await desk();
    const reason = input.reason.trim();
    if (reason.length < 4) return result(blank, "ระบุเหตุผลการยกเลิกอย่างน้อย 4 ตัวอักษร");
    const saved = await callFnbRpc("void_bar_wip_batch_with_reversal", {
      p_batch_id: input.batchId,
      p_void_reason: reason,
      p_actor_name: ctx.displayActorName,
      p_actor_user_id: ctx.userId,
    });
    if (saved.error) return fail(blank, saved.error, "ยกเลิกรายการไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok !== true) return result(blank, text(body.error) || "ยกเลิกรายการไม่สำเร็จ");
    return result({ ok: true, summary: text(body.stock_reversed_summary) });
  } catch (error) {
    return caught(blank, error, "ยกเลิกรายการไม่สำเร็จ");
  }
}

export async function flagInspectionRetakeAction(confirmationId: string): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await desk();
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะ Super Admin สั่งถ่ายซ่อมได้");
    const updated = await schemaAdmin().schema("fnb").from("daily_stage_section_confirmations").update({ last_edit_reason: "สั่งถ่ายซ่อม" }).eq("id", confirmationId);
    if (updated.error) return fail({ ok: false }, updated.error, "สั่งถ่ายซ่อมไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "สั่งถ่ายซ่อมไม่สำเร็จ");
  }
}

function bucketOf(date: string, grain: string): string {
  if (grain === "month") return date.slice(0, 7);
  if (grain === "year") return date.slice(0, 4);
  if (grain === "week") {
    const dateValue = new Date(`${date}T12:00:00+07:00`);
    const monday = new Date(dateValue);
    monday.setDate(dateValue.getDate() - ((dateValue.getDay() + 6) % 7));
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(monday);
  }
  return date;
}

export async function getAuditSummaryAction(brand: string, startDate: string, endDate: string, grain: string): Promise<FnbActionResult<{ period: string; branchCode: string; punctualPct: number; openingPct: number; closingPct: number; posSales: number; cashDeposited: number; wasteBaht: number; wastePct: number; shrinkageCount: number; vendorClaims: number }[]>> {
  try {
    await desk();
    const scope = brandOf(brand);
    const db = schemaAdmin().schema("fnb");
    const branches = await db.from("branches").select("branch_code,branch_status").eq("brand_code", scope).neq("branch_status", "INACTIVE").limit(20);
    const codes = new Set(asRows(branches.data).map((row) => text(row.branch_code)));
    const showcaseItems = await db.from("items").select("item_category").eq("brand_scope", scope).eq("is_active", true).in("item_category", ["BAKERY_FROZEN", "ICE_CREAM", "CONE", "MERCHANDISE"]).limit(50);
    const showcaseRows = asRows(showcaseItems.data);
    const hasSec4 = showcaseRows.some((row) => ["BAKERY_FROZEN", "ICE_CREAM", "CONE"].includes(text(row.item_category)));
    const hasSec5 = showcaseRows.some((row) => text(row.item_category) === "MERCHANDISE");
    const requiredOpeningTotal = 5 + (hasSec4 ? 1 : 0) + (hasSec5 ? 1 : 0);
    const requiredOpeningSections = [1, 2, 3, ...(hasSec4 ? [4] : []), ...(hasSec5 ? [5] : []), 6, 7];
    const [confirms, shifts, waste, writeOffs, counts] = await Promise.all([
      db.from("daily_stage_section_confirmations").select("branch_code,work_date,stage_code,section_key,confirmed_at").gte("work_date", startDate).lte("work_date", endDate).limit(8000),
      db.from("shift_closings").select("branch_code,work_date,net_sales_inc_vat,bank_deposit_amount,seven_eleven_deposit_amount").gte("work_date", startDate).lte("work_date", endDate).limit(4000),
      db.from("daily_waste_logs").select("branch_code,work_date,total_waste_cost_thb").gte("work_date", startDate).lte("work_date", endDate).limit(4000),
      db.from("item_write_offs").select("branch_code,work_date,total_loss_cost_thb,is_vendor_claimable").gte("work_date", startDate).lte("work_date", endDate).limit(4000),
      db.from("zone_stock_counts").select("branch_code,count_date,shrinkage_diff_qty").gte("count_date", startDate).lte("count_date", endDate).limit(8000),
    ]);
    const groups = new Map<string, { days: Set<string>; punctual: number; opening: number; closing: number; sales: number; deposited: number; waste: number; shrink: number; claims: number }>();
    const ensure = (period: string, code: string) => {
      const key = `${period}|${code}`;
      const found = groups.get(key) ?? { days: new Set<string>(), punctual: 0, opening: 0, closing: 0, sales: 0, deposited: 0, waste: 0, shrink: 0, claims: 0 };
      groups.set(key, found);
      return found;
    };
    const openingDays = new Map<string, { done: Set<number>; at: string }>();
    const closingDays = new Set<string>();
    for (const row of asRows(confirms.data).filter((item) => codes.has(text(item.branch_code)))) {
      const code = text(row.branch_code);
      const date = text(row.work_date);
      const stage = text(row.stage_code) === "CLOSING" ? "CLOSING" : "OPENING";
      const number = sectionNumber(stage, text(row.section_key));
      if (stage === "CLOSING" && number) closingDays.add(`${code}|${date}`);
      if (stage !== "OPENING" || !number) continue;
      const slot = openingDays.get(`${code}|${date}`) ?? { done: new Set<number>(), at: "" };
      slot.done.add(number);
      const at = text(row.confirmed_at);
      if (at > slot.at) slot.at = at;
      openingDays.set(`${code}|${date}`, slot);
    }
    for (const [key, slot] of openingDays) {
      const [code, date] = key.split("|");
      const bucket = ensure(bucketOf(date, grain), code);
      bucket.days.add(date);
      if ([...slot.done].filter((n) => requiredOpeningSections.includes(n)).length >= requiredOpeningTotal) {
        bucket.opening += 1;
        if (clock(slot.at) <= "09:30") bucket.punctual += 1;
      }
    }
    for (const key of closingDays) {
      const [code, date] = key.split("|");
      ensure(bucketOf(date, grain), code).closing += 1;
      ensure(bucketOf(date, grain), code).days.add(date);
    }
    for (const row of asRows(shifts.data).filter((item) => codes.has(text(item.branch_code)))) {
      const bucket = ensure(bucketOf(text(row.work_date), grain), text(row.branch_code));
      bucket.sales += num(row.net_sales_inc_vat);
      bucket.deposited += num(row.bank_deposit_amount) + num(row.seven_eleven_deposit_amount);
      bucket.days.add(text(row.work_date));
    }
    for (const row of asRows(waste.data).filter((item) => codes.has(text(item.branch_code)))) ensure(bucketOf(text(row.work_date), grain), text(row.branch_code)).waste += num(row.total_waste_cost_thb);
    for (const row of asRows(writeOffs.data).filter((item) => codes.has(text(item.branch_code)))) {
      const bucket = ensure(bucketOf(text(row.work_date), grain), text(row.branch_code));
      bucket.waste += num(row.total_loss_cost_thb);
      if (row.is_vendor_claimable === true) bucket.claims += 1;
    }
    for (const row of asRows(counts.data).filter((item) => codes.has(text(item.branch_code)) && num(item.shrinkage_diff_qty) > 0)) {
      ensure(bucketOf(text(row.count_date), grain), text(row.branch_code)).shrink += 1;
    }
    return result([...groups.entries()].map(([key, row]) => {
      const [period, branchCode] = key.split("|");
      const days = Math.max(row.days.size, 1);
      return {
        period,
        branchCode,
        punctualPct: (row.punctual / days) * 100,
        openingPct: (row.opening / days) * 100,
        closingPct: (row.closing / days) * 100,
        posSales: row.sales,
        cashDeposited: row.deposited,
        wasteBaht: row.waste,
        wastePct: row.sales > 0 ? (row.waste / row.sales) * 100 : 0,
        shrinkageCount: row.shrink,
        vendorClaims: row.claims,
      };
    }));
  } catch (error) {
    return caught([], error, "สรุปงวดตรวจไม่สำเร็จ");
  }
}

export async function getForensicDossierAction(input: { brand: string; branchCode: string; workDate: string; fromTime?: string; toTime?: string; query?: string }): Promise<FnbActionResult<{ staff: string[]; confirms: { title: string; staff: string; at: string }[]; brews: { label: string; portion: string; staff: string; at: string; photos: string[] }[]; containers: { label: string; openedAt: string; expiresAt: string; grNo: string; vendor: string; lotExpiry: string }[]; displayLots: { item: string; qty: number; expiry: string }[]; photos: FnbAuditPhoto[] }>> {
  const empty = { staff: [] as string[], confirms: [], brews: [], containers: [], displayLots: [], photos: [] as FnbAuditPhoto[] };
  try {
    await desk();
    const db = schemaAdmin().schema("fnb");
    const branch = await db.from("branches").select("brand_code").eq("branch_code", input.branchCode).limit(1);
    if (text(asRows(branch.data)[0]?.brand_code) !== brandOf(input.brand)) return result(empty, "สาขานี้ไม่อยู่ในแบรนด์ที่เปิดอยู่");
    const [confirms, batches, items, lots, receipts, display] = await Promise.all([
      db.from("daily_stage_section_confirmations").select("section_title_th,confirmed_by_name,confirmed_at,photo_urls").eq("branch_code", input.branchCode).eq("work_date", input.workDate).limit(400),
      db.from("bar_wip_batches").select("batch_kind,prep_base_code,item_id,brew_portion_mode,opened_at,opened_by_name,expires_at,sticker_label_text,open_photo_urls,batch_status,closed_at").eq("branch_code", input.branchCode).limit(800),
      db.from("items").select("id,short_code,name_th").eq("brand_scope", brandOf(input.brand)).limit(2000),
      db.from("item_expiry_lots").select("item_id,expiry_date,gr_id,remaining_pack_qty").eq("branch_code", input.branchCode).limit(800),
      db.from("goods_receipts").select("id,gr_no,vendor_name,receiving_branch_code").eq("receiving_branch_code", input.branchCode).limit(400),
      db.from("display_chiller_lots").select("item_id,remaining_qty,display_expiry_date,effective_day_1,placed_at").eq("branch_code", input.branchCode).limit(400),
    ]);
    const names = new Map(asRows(items.data).map((row) => [text(row.id), `${text(row.short_code)} ${text(row.name_th)}`]));
    const receiptById = new Map(asRows(receipts.data).map((row) => [text(row.id), row]));
    const needle = text(input.query).toLowerCase();
    const inTime = (iso: string) => {
      const hm = clock(iso);
      if (!hm) return true;
      if (input.fromTime && hm < input.fromTime) return false;
      if (input.toTime && hm > input.toTime) return false;
      return true;
    };
    const confirmsRows = asRows(confirms.data).filter((row) => inTime(text(row.confirmed_at))).map((row) => ({ title: text(row.section_title_th), staff: text(row.confirmed_by_name), at: text(row.confirmed_at) }));
    const photos: FnbAuditPhoto[] = [];
    asRows(confirms.data).forEach((row) => urls(row.photo_urls).forEach((url) => photos.push({ url, staff: text(row.confirmed_by_name), at: text(row.confirmed_at), caption: text(row.section_title_th), confirmationId: null, submissionId: null })));
    const end = `${input.workDate}T23:59:59+07:00`;
    const brews = asRows(batches.data).filter((row) => text(row.batch_kind) === "PREP_BASE" && text(row.opened_at).slice(0, 10) === input.workDate && inTime(text(row.opened_at))).map((row) => {
      const shot = urls(row.open_photo_urls);
      shot.forEach((url) => photos.push({ url, staff: text(row.opened_by_name), at: text(row.opened_at), caption: text(row.prep_base_code), confirmationId: null, submissionId: null }));
      return { label: text(row.prep_base_code), portion: text(row.brew_portion_mode), staff: text(row.opened_by_name), at: text(row.opened_at), photos: shot };
    });
    const containers = asRows(batches.data).filter((row) => text(row.batch_kind) === "OPEN_ITEM" && text(row.opened_at) <= end && (!text(row.closed_at) || text(row.closed_at) >= `${input.workDate}T00:00:00+07:00`)).map((row) => {
      const label = names.get(text(row.item_id)) || text(row.sticker_label_text);
      const lot = asRows(lots.data).filter((item) => text(item.item_id) === text(row.item_id)).sort((left, right) => text(left.expiry_date).localeCompare(text(right.expiry_date)))[0];
      const receipt = lot ? receiptById.get(text(lot.gr_id)) : null;
      return { label, openedAt: text(row.opened_at), expiresAt: text(row.expires_at), grNo: text(receipt?.gr_no), vendor: text(receipt?.vendor_name), lotExpiry: text(lot?.expiry_date) };
    }).filter((row) => !needle || `${row.label} ${row.vendor}`.toLowerCase().includes(needle));
    const displayLots = asRows(display.data).filter((row) => text(row.effective_day_1) <= input.workDate && text(row.display_expiry_date) >= input.workDate).map((row) => ({ item: names.get(text(row.item_id)) || "เบเกอรี่", qty: num(row.remaining_qty), expiry: text(row.display_expiry_date) }));
    return result({
      staff: [...new Set(confirmsRows.map((row) => row.staff).filter(Boolean))],
      confirms: confirmsRows,
      brews,
      containers,
      displayLots,
      photos,
    });
  } catch (error) {
    return caught(empty, error, "เปิดแฟ้มเหตุการณ์ไม่สำเร็จ");
  }
}

function sectionsFrom(value: unknown): Record<string, boolean> {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const sections: Record<string, boolean> = {};
  for (const row of FNB_QA_SECTIONS) sections[row.key] = source[row.key] === true || (source[row.key] == null && row.defaultOn);
  return sections;
}

export async function getAuditProfileAction(brand: string): Promise<FnbActionResult<FnbAuditProfile>> {
  const empty: FnbAuditProfile = { profileCode: "QA_STANDARD", profileName: "", sections: sectionsFrom(null), spotIds: [], extraTopics: [], headerTitle: "", signoffTitles: [], spots: [] };
  try {
    await desk();
    const scope = brandOf(brand);
    const db = schemaAdmin().schema("fnb");
    const [profile, spots, branches] = await Promise.all([
      db.from("audit_export_profiles").select("profile_code,profile_name_th,included_sections,selected_cleaning_spot_ids,custom_extra_topics,report_header_title,signoff_titles").eq("brand_code", scope).eq("profile_code", "QA_STANDARD").limit(1),
      db.from("branch_cleaning_spots").select("id,branch_code,spot_name_th,is_active").eq("is_active", true).limit(200),
      db.from("branches").select("branch_code,brand_code,branch_status").eq("brand_code", scope).neq("branch_status", "INACTIVE").limit(20),
    ]);
    const codes = new Set(asRows(branches.data).map((row) => text(row.branch_code)));
    const row = asRows(profile.data)[0] ?? {};
    const extras = Array.isArray(row.custom_extra_topics) ? row.custom_extra_topics.map((item) => typeof item === "string" ? item : text((item as { title?: string }).title)).filter(Boolean) : [];
    return result({
      profileCode: "QA_STANDARD",
      profileName: text(row.profile_name_th),
      sections: sectionsFrom(row.included_sections),
      spotIds: Array.isArray(row.selected_cleaning_spot_ids) ? row.selected_cleaning_spot_ids.map((item) => text(item)) : [],
      extraTopics: extras,
      headerTitle: text(row.report_header_title),
      signoffTitles: Array.isArray(row.signoff_titles) ? row.signoff_titles.map((item) => text(item)) : [],
      spots: asRows(spots.data).filter((item) => codes.has(text(item.branch_code))).map((item) => ({ id: text(item.id), branchCode: text(item.branch_code), name: text(item.spot_name_th) })),
    });
  } catch (error) {
    return caught(empty, error, "อ่านแม่แบบรายงานไม่สำเร็จ");
  }
}

export async function saveAuditProfileAction(input: { brand: string; sections: Record<string, boolean>; spotIds: string[]; extraTopics: string[]; headerTitle: string; signoffTitles: string[] }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await desk();
    const scope = brandOf(input.brand);
    const sections: Record<string, boolean> = {};
    for (const key of QA_KEYS) sections[key] = input.sections[key] === true;
    const payload = {
      brand_code: scope,
      profile_code: "QA_STANDARD",
      profile_name_th: scope === "CHATORN" ? "ชุดมาตรฐานตรวจคุณภาพสาขา ชาทรตะโหมด" : "ชุดมาตรฐานส่งตรวจแฟรนไชส์ Lucky Cup (QA Pack)",
      included_sections: sections,
      selected_cleaning_spot_ids: input.spotIds,
      custom_extra_topics: input.extraTopics.map((title) => ({ title })),
      report_header_title: input.headerTitle,
      signoff_titles: input.signoffTitles,
      is_default: true,
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    };
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("audit_export_profiles").select("id").eq("brand_code", scope).eq("profile_code", "QA_STANDARD").limit(1);
    const id = text(asRows(existing.data)[0]?.id);
    const saved = id ? await db.from("audit_export_profiles").update(payload).eq("id", id) : await db.from("audit_export_profiles").insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกแม่แบบไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกแม่แบบไม่สำเร็จ");
  }
}

export async function getFranchiseQaPackAction(input: { brand: string; branchCode: string; startDate: string; endDate: string; sections: Record<string, boolean>; spotIds: string[] }): Promise<FnbActionResult<FnbQaPack>> {
  const empty: FnbQaPack = { headerTitle: "", signoffTitles: [], extraTopics: [], equipment: [], sauces: [], lots: [], cleaning: [], wip: [], displayLots: [], destructions: [] };
  try {
    await desk();
    const scope = brandOf(input.brand);
    const db = schemaAdmin().schema("fnb");
    const branch = await db.from("branches").select("brand_code").eq("branch_code", input.branchCode).limit(1);
    if (text(asRows(branch.data)[0]?.brand_code) !== scope) return result(empty, "สาขานี้ไม่อยู่ในแบรนด์ที่เปิดอยู่");
    const profile = await getAuditProfileAction(scope);
    const on = (key: FnbQaSectionKey) => input.sections[key] === true && QA_KEYS.has(key);
    const spots = new Set(input.spotIds);
    const [equipment, batches, items, lots, confirms, display, writeOffs] = await Promise.all([
      db.from("daily_equipment_calibrations").select("branch_code,work_date,grinder_dose_g,espresso_time_sec,espresso_yield_g,syrup_random_target_g,syrup_measured_actual_g").eq("branch_code", input.branchCode).gte("work_date", input.startDate).lte("work_date", input.endDate).limit(400),
      db.from("bar_wip_batches").select("branch_code,batch_kind,prep_base_code,item_id,brew_portion_mode,opened_at,opened_by_name,expires_at,sticker_label_text,open_photo_urls").eq("branch_code", input.branchCode).gte("work_date", input.startDate).lte("work_date", input.endDate).limit(800),
      db.from("items").select("id,short_code,name_th").eq("brand_scope", scope).limit(2000),
      db.from("item_expiry_lots").select("branch_code,item_id,remaining_pack_qty,pack_uom,expiry_date,lot_status").eq("branch_code", input.branchCode).eq("lot_status", "ACTIVE").limit(800),
      db.from("daily_stage_section_confirmations").select("branch_code,section_key,section_title_th,confirmed_by_name,confirmed_at,status_flag,photo_urls").eq("branch_code", input.branchCode).gte("work_date", input.startDate).lte("work_date", input.endDate).limit(2000),
      db.from("display_chiller_lots").select("item_id,remaining_qty,display_expiry_date").eq("branch_code", input.branchCode).limit(400),
      db.from("item_write_offs").select("item_id,write_off_reason,qty_in_count_uom,is_destroyed_verified,photo_urls").eq("branch_code", input.branchCode).gte("work_date", input.startDate).lte("work_date", input.endDate).limit(400),
    ]);
    const names = new Map(asRows(items.data).map((row) => [text(row.id), `${text(row.short_code)} ${text(row.name_th)}`]));
    const pack: FnbQaPack = {
      headerTitle: profile.data.headerTitle,
      signoffTitles: profile.data.signoffTitles,
      extraTopics: profile.data.extraTopics,
      equipment: on("grinder_and_syrup_calibration") || on("espresso_shot_calibration") ? asRows(equipment.data).map((row) => ({
        branchCode: text(row.branch_code),
        workDate: text(row.work_date),
        doseG: on("espresso_shot_calibration") && row.grinder_dose_g != null ? num(row.grinder_dose_g) : null,
        shotSec: on("espresso_shot_calibration") && row.espresso_time_sec != null ? num(row.espresso_time_sec) : null,
        shotG: on("espresso_shot_calibration") && row.espresso_yield_g != null ? num(row.espresso_yield_g) : null,
        syrupTargetG: on("grinder_and_syrup_calibration") && row.syrup_random_target_g != null ? num(row.syrup_random_target_g) : null,
        syrupActualG: on("grinder_and_syrup_calibration") && row.syrup_measured_actual_g != null ? num(row.syrup_measured_actual_g) : null,
      })) : [],
      sauces: on("open_sauce_bar_expiry") ? asRows(batches.data).filter((row) => text(row.batch_kind) === "OPEN_ITEM").map((row) => ({ branchCode: text(row.branch_code), label: names.get(text(row.item_id)) || text(row.sticker_label_text), openedAt: text(row.opened_at), expiresAt: text(row.expires_at), sticker: text(row.sticker_label_text) })) : [],
      lots: on("backroom_fefo_expiry_lots") ? asRows(lots.data).map((row) => ({ branchCode: text(row.branch_code), item: names.get(text(row.item_id)) || "วัตถุดิบ", qty: num(row.remaining_pack_qty), uom: text(row.pack_uom), expiry: text(row.expiry_date) })) : [],
      cleaning: on("cleaning_spot_photos") ? asRows(confirms.data).filter((row) => text(row.section_key).includes("SPOT") && (spots.size === 0 || [...spots].some((id) => text(row.section_key).includes(id)))).map((row) => ({ branchCode: text(row.branch_code), spot: text(row.section_title_th), staff: text(row.confirmed_by_name), at: text(row.confirmed_at), status: text(row.status_flag), photos: urls(row.photo_urls) })) : [],
      wip: on("prep_base_wip_logs") ? asRows(batches.data).filter((row) => text(row.batch_kind) === "PREP_BASE").map((row) => ({ branchCode: text(row.branch_code), label: text(row.prep_base_code), portion: text(row.brew_portion_mode), staff: text(row.opened_by_name), at: text(row.opened_at), photos: urls(row.open_photo_urls) })) : [],
      displayLots: on("bakery_display_waves") ? asRows(display.data).map((row) => ({ branchCode: input.branchCode, item: names.get(text(row.item_id)) || "เบเกอรี่", qty: num(row.remaining_qty), expiry: text(row.display_expiry_date) })) : [],
      destructions: on("expired_destruction_photos") ? asRows(writeOffs.data).map((row) => ({ branchCode: input.branchCode, item: names.get(text(row.item_id)) || "รายการ", reason: writeOffReasonLabel(text(row.write_off_reason)), qty: num(row.qty_in_count_uom), destroyed: row.is_destroyed_verified === true, photos: urls(row.photo_urls) })) : [],
    };
    return result(pack);
  } catch (error) {
    return caught(empty, error, "ประกอบรายงานแฟรนไชส์ไม่สำเร็จ");
  }
}

export async function listAuditPeriodsAction(brand: string, year: number): Promise<FnbActionResult<FnbAuditPeriodRow[]>> {
  try {
    await desk();
    const listed = await schemaAdmin().schema("fnb").from("accounting_audit_periods").select("period_year,period_month,is_locked,locked_by_name,locked_at,last_backup_exported_at").eq("brand_code", brandOf(brand)).eq("period_year", year).limit(12);
    const byMonth = new Map(asRows(listed.data).map((row) => [num(row.period_month), row]));
    return result(Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const row = byMonth.get(month);
      return { year, month, isLocked: row?.is_locked === true, lockedByName: text(row?.locked_by_name), lockedAt: text(row?.locked_at) || null, lastBackupAt: text(row?.last_backup_exported_at) || null };
    }));
  } catch (error) {
    return caught([], error, "อ่านงวดเดือนไม่สำเร็จ");
  }
}

export async function setAuditPeriodLockAction(input: { brand: string; year: number; month: number; lock: boolean; reason: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await desk();
    const scope = brandOf(input.brand);
    if (!isFnbExecutive(ctx, scope)) return result({ ok: false }, "เฉพาะผู้บริหารสูงสุด หรือผู้บริหารร้านเครื่องดื่มของแบรนด์นี้เท่านั้นที่ล็อกหรือปลดล็อกงวดได้");
    if (!input.lock && input.reason.trim().length < 3) return result({ ok: false }, "กรุณาระบุสาเหตุการปลดล็อกงวดอย่างน้อย 3 ตัวอักษรเพื่อบันทึกใน Tracing Audit");
    const saved = await callFnbRpc("set_fnb_monthly_period_lock", {
      p_actor_user_id: ctx.userId,
      p_brand_code: scope,
      p_period_year: input.year,
      p_period_month: input.month,
      p_lock: input.lock,
      p_reason_or_note: input.reason,
      p_summary_snapshot: {},
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกงวดไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false }, text(body.error) || "บันทึกงวดไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกงวดไม่สำเร็จ");
  }
}

export async function listMonthBackupAction(brand: string, year: number, month: number): Promise<FnbActionResult<{ sheets: Record<string, Record<string, string | number>[]>; photos: { name: string; url: string }[] }>> {
  const empty = { sheets: {}, photos: [] as { name: string; url: string }[] };
  try {
    const ctx = await desk();
    const scope = brandOf(brand);
    const start = `${year}-${String(month).padStart(2, "0")}-01`;
    const end = new Date(year, month, 0);
    const endDate = `${year}-${String(month).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
    const db = schemaAdmin().schema("fnb");
    const branches = await db.from("branches").select("branch_code,branch_status").eq("brand_code", scope).neq("branch_status", "INACTIVE").limit(20);
    const codes = new Set(asRows(branches.data).map((row) => text(row.branch_code)));
    const [confirms, equipment, shifts] = await Promise.all([
      db.from("daily_stage_section_confirmations").select("branch_code,work_date,stage_code,section_title_th,status_flag,confirmed_by_name,confirmed_at,photo_urls").gte("work_date", start).lte("work_date", endDate).limit(5000),
      db.from("daily_equipment_calibrations").select("branch_code,work_date,grinder_dose_g,espresso_time_sec,espresso_yield_g").gte("work_date", start).lte("work_date", endDate).limit(500),
      db.from("shift_closings").select("branch_code,work_date,shift_type,staff_name,net_sales_inc_vat,cash_variance,bank_deposit_amount").gte("work_date", start).lte("work_date", endDate).limit(1000),
    ]);
    const own = (row: Record<string, unknown>) => codes.has(text(row.branch_code));
    const photos: { name: string; url: string }[] = [];
    for (const row of asRows(confirms.data).filter(own)) {
      urls(row.photo_urls).forEach((url, index) => photos.push({ name: `${text(row.branch_code)}-${text(row.work_date)}-${text(row.section_title_th)}-${index + 1}.jpg`.replace(/[^\w.\-ก-๙]+/g, "_"), url }));
    }
    void ctx;
    return result({
      sheets: {
        confirmations: asRows(confirms.data).filter(own).map((row) => ({ branch: text(row.branch_code), date: text(row.work_date), stage: text(row.stage_code), section: text(row.section_title_th), status: text(row.status_flag), staff: text(row.confirmed_by_name), at: text(row.confirmed_at) })),
        equipment: asRows(equipment.data).filter(own).map((row) => ({ branch: text(row.branch_code), date: text(row.work_date), dose_g: num(row.grinder_dose_g), shot_sec: num(row.espresso_time_sec), shot_g: num(row.espresso_yield_g) })),
        shifts: asRows(shifts.data).filter(own).map((row) => ({ branch: text(row.branch_code), date: text(row.work_date), shift: text(row.shift_type), staff: text(row.staff_name), pos_sales: num(row.net_sales_inc_vat), cash_variance: num(row.cash_variance), deposited: num(row.bank_deposit_amount) })),
      },
      photos: photos.slice(0, 400),
    });
  } catch (error) {
    return caught(empty, error, "เตรียมชุดสำรองเดือนไม่สำเร็จ");
  }
}

export async function markMonthBackupAction(input: { brand: string; year: number; month: number; fileName: string; photoCount: number }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await desk();
    const scope = brandOf(input.brand);
    const db = schemaAdmin().schema("fnb");
    const now = new Date().toISOString();
    const existing = await db.from("accounting_audit_periods").select("id").eq("brand_code", scope).eq("period_year", input.year).eq("period_month", input.month).limit(1);
    const id = text(asRows(existing.data)[0]?.id);
    const stamp = id
      ? await db.from("accounting_audit_periods").update({ last_backup_exported_at: now, updated_at: now }).eq("id", id)
      : await db.from("accounting_audit_periods").insert({ brand_code: scope, period_year: input.year, period_month: input.month, is_locked: false, last_backup_exported_at: now });
    if (stamp.error) return fail({ ok: false }, stamp.error, "บันทึกเวลาสำรองไม่สำเร็จ");
    const logged = await schemaAdmin().schema("holding").from("backup_logs").insert({
      backup_scope: "FNB_MONTHLY_PACK",
      brand_code: scope,
      period_year: input.year,
      period_month: input.month,
      file_name: input.fileName,
      included_photos: input.photoCount > 0,
      row_counts_json: { photos: input.photoCount },
      triggered_by_user_id: ctx.userId,
      triggered_by_name: ctx.displayActorName,
      notes: "ชุดสำรองรายเดือนหน้าร้าน",
    });
    if (logged.error) return fail({ ok: false }, logged.error, "บันทึกประวัติสำรองไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกประวัติสำรองไม่สำเร็จ");
  }
}
