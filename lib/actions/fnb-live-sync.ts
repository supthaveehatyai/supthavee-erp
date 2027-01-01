"use server";

import { unstable_noStore as noStore } from "next/cache";
import { readingsFromCalibration } from "@/lib/fnb/equipment-heads";
import { loadEodWasteBreakdown } from "@/lib/fnb/eod-waste-server";
import { signFnbOperationsPhoto, signFnbOperationsPhotos } from "@/lib/fnb/sign-operations-photo";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { notifyManagerRealtimeShiftChange } from "@/lib/line/fnb-wfm-line";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import { detectGpsTelemetryAnomaly, evaluateBranchGeofence, type BranchCheckinSecurityConfig } from "@/lib/system/pure/branch-geofence";
import type { FnbActionResult, FnbCrewMember, FnbLiveSnapshot, FnbShiftRoster, FnbStageConfirmation } from "@/types/fnb";
import type { FnbCheckinSeat, FnbDailyCheckinContext, FnbShiftTakeoverPayload, FnbTakeoverApproverOption } from "@/types/fnb-wfm";

function emptySnapshot(branchCode: string, workDate: string): FnbLiveSnapshot {
  return {
    branchCode,
    workDate,
    brandCode: "",
    maxStaffPerShift: 2,
    viewer: { userId: "", name: "", isSupervisor: false, isSuperAdmin: false, workspaceRole: "", canViewCostPrice: false },
    rosters: [
      { shiftSlot: "SHIFT_1", maxSeats: 2, members: [] },
      { shiftSlot: "SHIFT_2", maxSeats: 2, members: [] },
    ],
    confirmations: [],
    prepBases: [],
    shortages: [],
    lemonItemId: "",
    wipBatches: [],
    calibration: null,
    zoneCounts: [],
    zoneStockCounts: [],
    cleaningSpotLogs: [],
    displayLots: [],
    closings: [],
    shiftMenuSales: [],
    waste: [],
    eodWaste: null,
    writeOffs: [],
    menuSales: null,
    staffOptions: [],
  };
}

async function signConfirmation(row: FnbStageConfirmation): Promise<FnbStageConfirmation> {
  const payload = { ...row.payload };
  if (Array.isArray(payload.spots)) {
    payload.spots = await Promise.all(payload.spots.map(async (spot) => {
      if (!spot || typeof spot !== "object") return spot;
      const rec = { ...(spot as Record<string, unknown>) };
      const photo = text(rec.photoUrl || rec.photo_url || rec.photo);
      if (photo) rec.photoUrl = await signFnbOperationsPhoto(photo);
      if (!text(rec.name)) rec.name = text(rec.spotNameTh || rec.spot_name_th);
      return rec;
    }));
  }
  return { ...row, photoUrls: await Promise.all(row.photoUrls.map((url) => signFnbOperationsPhoto(url))), payload };
}

function confirmationOf(row: Record<string, unknown>): FnbStageConfirmation {
  return {
    id: text(row.id),
    sectionKey: text(row.section_key),
    sectionTitle: text(row.section_title_th),
    stageCode: text(row.stage_code) === "CLOSING" ? "CLOSING" : "OPENING",
    statusFlag: text(row.status_flag),
    numericAmount: row.numeric_amount == null ? null : num(row.numeric_amount),
    expectedAmount: row.expected_amount == null ? null : num(row.expected_amount),
    varianceReason: row.variance_reason == null ? null : text(row.variance_reason),
    photoUrls: Array.isArray(row.photo_urls) ? row.photo_urls.map((url) => text(url)).filter(Boolean) : [],
    confirmedByName: text(row.confirmed_by_name),
    confirmedAt: text(row.confirmed_at),
    lastEditReason: row.last_edit_reason == null ? null : text(row.last_edit_reason),
    payload: row.payload_json && typeof row.payload_json === "object" ? row.payload_json as Record<string, unknown> : {},
  };
}

function membersOf(value: unknown): FnbCrewMember[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item === "object").map((item) => {
    const row = item as Record<string, unknown>;
    return {
      userId: text(row.user_id),
      staffName: text(row.staff_name),
      role: text(row.role),
      checkedInAt: text(row.checked_in_at),
    };
  });
}

export async function getLiveBranchShiftSnapshotAction(input: { branchCode: string; workDate?: string }): Promise<FnbActionResult<FnbLiveSnapshot>> {
  noStore();
  const workDate = input.workDate || todayBangkok();
  const blank = emptySnapshot(input.branchCode, workDate);
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result(blank, gate.error);
    const db = schemaAdmin().schema("fnb");
    const branchRow = await db.from("branches").select("branch_code,brand_code,branch_status,max_staff_per_shift").eq("branch_code", input.branchCode).maybeSingle();
    if (branchRow.error) return fail(blank, branchRow.error, "อ่านสาขาไม่สำเร็จ");
    const branch = branchRow.data && typeof branchRow.data === "object" ? branchRow.data as Record<string, unknown> : null;
    if (!branch) return result(blank, "ไม่พบสาขา");
    const brand = text(branch.brand_code);
    const isExecObserver = isFnbExecutive(gate.ctx, brand);
    const maxSeats = Math.max(1, num(branch.max_staff_per_shift) || 2);
    const [rosters, confirmations, bases, prepBatches, openBatches, calibration, zones, lots, closings, shiftMenus, waste, writeOffs, menuSales, lemons, people, cleaningLogs, catalog] = await Promise.all([
      db.from("shift_crew_rosters").select("shift_slot,max_crew_seats,crew_members_json").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(4),
      db.from("daily_stage_section_confirmations").select("id,section_key,section_title_th,stage_code,status_flag,numeric_amount,expected_amount,variance_reason,photo_urls,confirmed_by_name,confirmed_at,last_edit_reason,payload_json").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(400),
      db.from("prep_bases").select("base_code,base_name_th,yield_qty_ml,brand_code,sort_order,is_active,availability_mode,shortage_pause_note").eq("brand_code", brand).eq("is_active", true).order("sort_order", { ascending: true }).limit(40),
      db.from("bar_wip_batches").select("id,batch_kind,prep_base_code,item_id,packs_deducted,opened_by_name,batch_status,open_photo_urls,work_date,is_voided_duplicate,voided_at").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(300),
      db.from("bar_wip_batches").select("id,batch_kind,prep_base_code,item_id,packs_deducted,opened_by_name,batch_status,open_photo_urls,work_date,is_voided_duplicate,voided_at").eq("branch_code", input.branchCode).eq("batch_status", "ACTIVE").limit(200),
      db.from("daily_equipment_calibrations").select("grinder_dose_g,calibration_shots,espresso_time_sec,espresso_yield_g,syrup_random_target_g,syrup_measured_actual_g,syrup_adjusted_ok,photo_urls,notes").eq("branch_code", input.branchCode).eq("work_date", workDate).maybeSingle(),
      db.from("zone_stock_counts").select("item_id,location_code,counted_qty,count_stage,staff_name").eq("branch_code", input.branchCode).eq("count_date", workDate).limit(500),
      db.from("display_chiller_lots").select("item_id,remaining_qty,display_expiry_date,placed_by_name,lot_status").eq("branch_code", input.branchCode).limit(200),
      db.from("shift_closings").select("shift_type,staff_name,net_sales_inc_vat,order_count,gross_sales,discount_total,cash_pos_amount,cash_counted_amount,qr_amount,lineman_gross_amount,grab_gross_amount,webapp_amount,drawer_total_cash_counted,cash_handover_to_next_shift,handover_status,handover_accepted_by_name,handover_accepted_at,handover_counted_drawer_cash,opening_float_amount,morning_cash_brought_forward,total_cash_for_eod_deposit,deposit_channel,seven_eleven_deposit_amount,seven_eleven_fee_thb,seven_eleven_slip_url,pos_slip_mode,kshop_app_amount,lineman_app_amount,grab_net_payout_amount,actual_drawer_total_cash,expected_drawer_cash,handover_return_reason,maker_name").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(6),
      db.from("shift_menu_sales").select("shift_type,menu_id,raw_menu_name,cup_size,qty_sold,sales_amount,cumulative_slip_qty,cumulative_slip_amount,pos_category_name,was_auto_created_menu").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(800),
      db.from("daily_eod_waste_items").select("item_code,wasted_qty,is_sold_out_zero,uom,photo_url,recorded_by_name,updated_at").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(40),
      db.from("item_write_offs").select("item_id,write_off_reason,qty_in_count_uom,reported_by_name,photo_urls").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(200),
      db.from("daily_menu_sales_headers").select("submitted_by_name,reported_total_amount").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(1),
      db.from("items").select("id,short_code,brand_scope").eq("short_code", "LEM").eq("is_active", true).limit(8),
      db.from("employees").select("user_id,nickname,full_name_th,primary_branch_code,allowed_branch_codes,employment_status").eq("employment_status", "ACTIVE").limit(200),
      db.from("daily_cleaning_spot_logs").select("id,stage_code,spot_id,spot_name_th,status_flag,photo_url,checked_by_name,checked_at").eq("branch_code", input.branchCode).eq("work_date", workDate).limit(200),
      db.from("items").select("id,short_code,name_th,item_category,count_uom,display_sub_group,display_walk_order,brand_scope").eq("is_active", true).limit(2000),
    ]);
    const failed = [rosters, confirmations, bases, prepBatches, openBatches, calibration, zones, lots, closings, shiftMenus, waste, writeOffs, menuSales, cleaningLogs, catalog].find((item) => item.error);
    if (failed?.error) return fail(blank, failed.error, "อ่านสถานะสาขาไม่สำเร็จ");
    const rosterRows = asRows(rosters.data);
    const slots: FnbShiftRoster[] = (["SHIFT_1", "SHIFT_2"] as const).map((slot) => {
      const row = rosterRows.find((item) => text(item.shift_slot) === slot);
      return { shiftSlot: slot, maxSeats: row ? Math.max(1, num(row.max_crew_seats) || maxSeats) : maxSeats, members: membersOf(row?.crew_members_json) };
    });
    const seen = new Set<string>();
    const wip = [...asRows(prepBatches.data), ...asRows(openBatches.data)].filter((row) => {
      const id = text(row.id);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    }).filter((row) => row.is_voided_duplicate !== true && !text(row.voided_at) && !["VOID", "VOIDED"].includes(text(row.batch_status).toUpperCase())).map((row) => ({
      id: text(row.id),
      batchKind: text(row.batch_kind),
      prepBaseCode: text(row.prep_base_code),
      itemId: text(row.item_id),
      packsDeducted: num(row.packs_deducted),
      openedByName: text(row.opened_by_name),
      batchStatus: text(row.batch_status),
      photoUrls: Array.isArray(row.open_photo_urls) ? row.open_photo_urls.map((url) => text(url)).filter(Boolean) : [],
    }));
    const cal = calibration.data && typeof calibration.data === "object" ? calibration.data as Record<string, unknown> : null;
    const menu = asRows(menuSales.data)[0];
    const lemon = asRows(lemons.data).find((row) => !text(row.brand_scope) || text(row.brand_scope) === brand || text(row.brand_scope) === "ALL");
    const staffOptions = asRows(people.data).filter((row) => {
      const codes = Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((code) => text(code)) : [];
      return text(row.primary_branch_code) === input.branchCode || codes.includes(input.branchCode);
    }).map((row) => ({ userId: text(row.user_id), name: text(row.nickname) || text(row.full_name_th), fullName: text(row.full_name_th) })).filter((row) => row.userId);
    const catalogById = new Map(asRows(catalog.data).filter((row) => {
      const scope = text(row.brand_scope);
      return !scope || scope === brand || scope === "ALL";
    }).map((row) => [text(row.id), row]));
    return result({
      ...blank,
      brandCode: brand,
      maxStaffPerShift: maxSeats,
      viewer: {
        userId: gate.userId,
        name: gate.displayActorName,
        isSupervisor: isExecObserver || gate.ctx.workspaceRole === "FNB_BRANCH_MANAGER",
        isSuperAdmin: isExecObserver,
        workspaceRole: gate.ctx.workspaceRole,
        canViewCostPrice: isExecObserver || gate.ctx.fnbGuardrailPermissions.can_view_cost_price,
      },
      rosters: slots,
      confirmations: await Promise.all(asRows(confirmations.data).map((row) => signConfirmation(confirmationOf(row)))),
      prepBases: asRows(bases.data).map((row) => ({
        baseCode: text(row.base_code),
        baseNameTh: text(row.base_name_th),
        yieldQtyMl: num(row.yield_qty_ml),
        sortOrder: num(row.sort_order),
        availabilityMode: text(row.availability_mode) || "AVAILABLE",
        shortageNote: text(row.shortage_pause_note),
      })),
      shortages: asRows((await db.from("branch_daily_shortages").select("target_key,target_code,target_name_th,shortage_reason,note,status,affected_menus_json,stock_mismatch_warning,system_stock_qty_snapshot,other_branch_hint").eq("branch_code", input.branchCode).eq("business_date", workDate).limit(40)).data).map((row) => ({
        targetKey: text(row.target_key),
        targetCode: text(row.target_code),
        targetName: text(row.target_name_th),
        reason: text(row.shortage_reason),
        note: text(row.note),
        status: text(row.status),
        menus: Array.isArray(row.affected_menus_json) ? row.affected_menus_json.map((name) => text(name)).filter(Boolean) : [],
        mismatch: row.stock_mismatch_warning === true,
        stockQty: num(row.system_stock_qty_snapshot),
        hint: text(row.other_branch_hint),
      })),
      lemonItemId: text(lemon?.id),
      wipBatches: wip,
      calibration: cal ? {
        grinderDoseG: cal.grinder_dose_g == null ? null : num(cal.grinder_dose_g),
        espressoTimeSec: cal.espresso_time_sec == null ? null : num(cal.espresso_time_sec),
        espressoYieldG: cal.espresso_yield_g == null ? null : num(cal.espresso_yield_g),
        syrupRandomG: cal.syrup_random_target_g == null ? null : num(cal.syrup_random_target_g),
        syrupActualG: cal.syrup_measured_actual_g == null ? null : num(cal.syrup_measured_actual_g),
        syrupAdjusted: cal.syrup_adjusted_ok === true,
        heads: await Promise.all(readingsFromCalibration(cal).heads.map(async (head) => {
          const photoUrls = await signFnbOperationsPhotos(head.photoUrls?.length ? head.photoUrls : head.photoUrl ? [head.photoUrl] : []);
          return { ...head, photoUrls, photoUrl: photoUrls[0] || "" };
        })),
        warnings: readingsFromCalibration(cal).warnings,
      } : null,
      zoneCounts: asRows(zones.data).map((row) => ({
        itemId: text(row.item_id),
        locationCode: text(row.location_code),
        countedQty: num(row.counted_qty),
        countStage: text(row.count_stage),
        staffName: text(row.staff_name),
      })),
      zoneStockCounts: asRows(zones.data).map((row) => {
        const item = catalogById.get(text(row.item_id));
        return {
          itemId: text(row.item_id),
          locationCode: text(row.location_code),
          countedQty: num(row.counted_qty),
          countStage: text(row.count_stage),
          staffName: text(row.staff_name),
          shortCode: text(item?.short_code),
          nameTh: text(item?.name_th),
          itemCategory: text(item?.item_category),
          countUom: text(item?.count_uom) || "ชิ้น",
          displaySubGroup: text(item?.display_sub_group),
          displayWalkOrder: num(item?.display_walk_order),
        };
      }),
      cleaningSpotLogs: await Promise.all(asRows(cleaningLogs.data).map(async (row) => ({
        id: text(row.id),
        spotId: text(row.spot_id),
        stageCode: text(row.stage_code) === "CLOSING" ? "CLOSING" as const : "OPENING" as const,
        spotNameTh: text(row.spot_name_th),
        statusFlag: text(row.status_flag),
        photoUrls: text(row.photo_url) ? [await signFnbOperationsPhoto(text(row.photo_url))] : [],
        checkedByName: text(row.checked_by_name),
        checkedAt: text(row.checked_at),
      }))),
      displayLots: asRows(lots.data).map((row) => ({
        itemId: text(row.item_id),
        remainingQty: num(row.remaining_qty),
        displayExpiryDate: text(row.display_expiry_date),
        placedByName: text(row.placed_by_name),
      })),
      closings: asRows(closings.data).map((row) => ({
        shiftType: text(row.shift_type),
        staffName: text(row.staff_name),
        netSalesIncVat: num(row.net_sales_inc_vat),
        orderCount: num(row.order_count),
        grossSales: num(row.gross_sales),
        discountTotal: num(row.discount_total),
        cashPosAmount: num(row.cash_pos_amount),
        cashCountedAmount: num(row.cash_counted_amount),
        qrAmount: num(row.qr_amount),
        linemanAmount: num(row.lineman_gross_amount),
        grabAmount: num(row.grab_gross_amount),
        webappAmount: num(row.webapp_amount),
        drawerTotal: num(row.drawer_total_cash_counted),
        cashHandover: num(row.cash_handover_to_next_shift),
        actualDrawer: num(row.actual_drawer_total_cash),
        expectedDrawer: num(row.expected_drawer_cash),
        handoverReturnReason: text(row.handover_return_reason),
        handoverStatus: text(row.handover_status),
        handoverAcceptedByName: text(row.handover_accepted_by_name),
        handoverAcceptedAt: text(row.handover_accepted_at),
        handoverCounted: num(row.handover_counted_drawer_cash),
        openingFloat: num(row.opening_float_amount),
        morningCashForward: num(row.morning_cash_brought_forward),
        eodDeposit: num(row.total_cash_for_eod_deposit),
        depositChannel: text(row.deposit_channel),
        sevenAmount: num(row.seven_eleven_deposit_amount),
        sevenFee: num(row.seven_eleven_fee_thb),
        sevenSlipUrl: text(row.seven_eleven_slip_url),
        posSlipMode: text(row.pos_slip_mode),
        kshopAmount: num(row.kshop_app_amount),
        linemanAppAmount: num(row.lineman_app_amount),
        grabNet: num(row.grab_net_payout_amount),
        makerName: text(row.maker_name),
      })),
      shiftMenuSales: asRows(shiftMenus.data).map((row) => ({
        shiftType: text(row.shift_type),
        menuId: text(row.menu_id),
        rawMenuName: text(row.raw_menu_name),
        cupSize: text(row.cup_size) || "R",
        qtySold: num(row.qty_sold),
        salesAmount: num(row.sales_amount),
        cumulativeQty: row.cumulative_slip_qty == null ? null : num(row.cumulative_slip_qty),
        cumulativeAmount: row.cumulative_slip_amount == null ? null : num(row.cumulative_slip_amount),
        categoryName: text(row.pos_category_name),
        wasAutoCreated: row.was_auto_created_menu === true,
      })),
      eodWaste: await loadEodWasteBreakdown(input.branchCode, workDate),
      waste: await Promise.all(asRows(waste.data).map(async (row) => ({
        staffName: text(row.recorded_by_name),
        totalWasteCostThb: 0,
        itemCode: text(row.item_code),
        qty: num(row.wasted_qty),
        uom: text(row.uom),
        photoUrl: await signFnbOperationsPhoto(text(row.photo_url)),
        isSoldOutZero: row.is_sold_out_zero === true || num(row.wasted_qty) === 0,
      }))),
      writeOffs: asRows(writeOffs.data).map((row) => ({
        itemId: text(row.item_id),
        reason: text(row.write_off_reason),
        qty: num(row.qty_in_count_uom),
        staffName: text(row.reported_by_name),
        photoUrls: Array.isArray(row.photo_urls) ? row.photo_urls.map((url) => text(url)).filter(Boolean) : [],
      })),
      menuSales: menu ? { submittedByName: text(menu.submitted_by_name), reportedTotalAmount: num(menu.reported_total_amount) } : null,
      staffOptions,
    });
  } catch (error) {
    return caught(blank, error, "อ่านสถานะสาขาไม่สำเร็จ");
  }
}

function checkinSlot(code: string, start: string): "SHIFT_1" | "SHIFT_2" {
  const token = code.toUpperCase();
  if (token === "SHIFT_2" || token.includes("AFTER") || token.includes("NOON")) return "SHIFT_2";
  if (token === "SHIFT_1" || token.includes("MORN")) return "SHIFT_1";
  return Number(start.slice(0, 2)) >= 12 ? "SHIFT_2" : "SHIFT_1";
}

function checkedSlotsOf(value: unknown): Array<"SHIFT_1" | "SHIFT_2"> {
  const raw = Array.isArray(value) ? value : [];
  const slots = raw.map((item) => {
    const token = text(item).toUpperCase();
    if (!token) return "";
    if (token.includes("2") || token.includes("AFTER") || token.includes("NOON")) return "SHIFT_2" as const;
    if (token.includes("1") || token.includes("MORN")) return "SHIFT_1" as const;
    return "";
  });
  return slots.filter((slot): slot is "SHIFT_1" | "SHIFT_2" => slot === "SHIFT_1" || slot === "SHIFT_2");
}

function seatsFromRpc(body: Record<string, unknown>): FnbCheckinSeat[] {
  const lists = [body.branch_rosters, body.rosters, body.seats].filter(Array.isArray) as unknown[][];
  const seats: FnbCheckinSeat[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const employeeId = text(row.employee_id || row.planned_employee_id);
      if (!employeeId) continue;
      seats.push({
        employeeId,
        userId: text(row.user_id) || undefined,
        nickname: text(row.nickname) || employeeId,
        assignmentId: text(row.assignment_id || row.id),
        branchCode: text(row.branch_code),
        shiftSlot: checkinSlot(text(row.shift_slot || row.shift_code), text(row.start_time)),
        alreadyCheckedIn: row.already_checked_in === true || text(row.already_checked_in).toLowerCase() === "true",
        currentlyInLiveCrew: row.currently_in_live_crew === true,
        checkedInTimeTh: text(row.checked_in_time_th) || undefined,
      });
    }
  }
  return seats;
}

export async function getEmployeeDailyCheckinContextAction(workDate: string): Promise<FnbActionResult<FnbDailyCheckinContext>> {
  noStore();
  const empty: FnbDailyCheckinContext = { plannedBranchCode: "", plannedShiftSlot: "", plannedStart: "", plannedEnd: "", plannedLabel: "", seats: [], alreadyInOtherSlot: false };
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "sop_shift_settings", "people_payroll"]);
    const saved = await callFnbRpc("get_employee_daily_checkin_context", { p_user_id: ctx.userId, p_work_date: workDate });
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    const mineRows = await schemaAdmin().schema("fnb").from("employees").select("id, nickname, user_id, brand_code").eq("user_id", ctx.userId).limit(5);
    const mine = asRows(mineRows.data)[0];
    const brand = text(mine?.brand_code) || (ctx.assignedBrandCode === "CHATORN" ? "CHATORN" : "LUCKY_CUP");
    const [roster, people] = await Promise.all([
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, branch_code, shift_code, start_time, end_time, planned_employee_id, actual_employee_id, assignment_status").eq("work_date", workDate).limit(500),
      schemaAdmin().schema("fnb").from("employees").select("id, nickname, brand_code").eq("brand_code", brand).limit(400),
    ]);
    const names = new Map(asRows(people.data).map((row) => [text(row.id), text(row.nickname)]));
    const seats = new Map<string, FnbCheckinSeat>();
    for (const seat of seatsFromRpc(body)) {
      if (seat.employeeId) seats.set(`${seat.branchCode}:${seat.shiftSlot}:${seat.employeeId}`, seat);
    }
    let plannedBranch = text(body.planned_branch_code);
    let plannedSlot = text(body.planned_shift_slot || body.planned_shift_code);
    let plannedStart = text(body.start_time || body.planned_start_time).slice(0, 5);
    let plannedEnd = text(body.end_time || body.planned_end_time).slice(0, 5);
    const minePlans = new Map<"SHIFT_1" | "SHIFT_2", { branch: string; start: string; end: string }>();
    for (const row of asRows(roster.data)) {
      const status = text(row.assignment_status).toUpperCase();
      if (["CANCELLED", "VOID", "DELETED", "VACANT_RESIGNED"].includes(status)) continue;
      const plannedId = text(row.planned_employee_id);
      const actualId = text(row.actual_employee_id);
      const effectiveOwnerId = actualId || plannedId;
      if (!effectiveOwnerId) continue;
      const slot = checkinSlot(text(row.shift_code), text(row.start_time));
      const branchCode = text(row.branch_code);
      const plannedKey = plannedId ? `${branchCode}:${slot}:${plannedId}` : "";
      const ownerKey = `${branchCode}:${slot}:${effectiveOwnerId}`;
      const previous = seats.get(ownerKey) || (plannedKey ? seats.get(plannedKey) : undefined);
      if (plannedKey && plannedKey !== ownerKey) seats.delete(plannedKey);
      seats.set(ownerKey, {
        employeeId: effectiveOwnerId,
        userId: previous?.userId,
        nickname: names.get(effectiveOwnerId) || names.get(plannedId) || previous?.nickname || "เพื่อน",
        assignmentId: text(row.id) || previous?.assignmentId || "",
        branchCode,
        shiftSlot: slot,
        alreadyCheckedIn: previous?.alreadyCheckedIn === true,
        currentlyInLiveCrew: previous?.currentlyInLiveCrew,
        checkedInTimeTh: previous?.checkedInTimeTh,
      });
      const mineId = text(mine?.id);
      if (mineId && (plannedId === mineId || actualId === mineId)) minePlans.set(slot, { branch: text(row.branch_code), start: text(row.start_time).slice(0, 5), end: text(row.end_time).slice(0, 5) });
      if (!plannedBranch && mineId && (plannedId === mineId || actualId === mineId)) {
        plannedBranch = text(row.branch_code);
        plannedSlot = slot;
        plannedStart = text(row.start_time).slice(0, 5);
        plannedEnd = text(row.end_time).slice(0, 5);
      }
    }
    const checked = checkedSlotsOf(body.my_checked_slots);
    if (minePlans.has("SHIFT_1") && minePlans.has("SHIFT_2") && checked.includes("SHIFT_1") && !checked.includes("SHIFT_2")) {
      const next = minePlans.get("SHIFT_2");
      if (next) {
        plannedBranch = next.branch;
        plannedSlot = "SHIFT_2";
        plannedStart = next.start;
        plannedEnd = next.end;
      }
    }
    const plannedShiftSlot = plannedSlot === "SHIFT_1" || plannedSlot === "SHIFT_2" ? plannedSlot : plannedSlot ? checkinSlot(plannedSlot, plannedStart) : "";
    const extraRaw = body.extra_authorized_branches ?? body.extraAuthorizedBranches;
    const label = plannedBranch
      ? `${plannedBranch} · ${plannedShiftSlot === "SHIFT_2" ? "🌤️ กะบ่าย" : "☀️ กะเช้า"}${plannedStart ? ` (${plannedStart}–${plannedEnd || ""})` : ""}`
      : "";
    return result({
      plannedBranchCode: plannedBranch,
      plannedShiftSlot,
      plannedStart,
      plannedEnd,
      plannedLabel: label,
      seats: [...seats.values()],
      alreadyInOtherSlot: checked.some((slot) => slot !== plannedShiftSlot),
      extraAuthorizedBranches: Array.isArray(extraRaw) ? extraRaw.map((item) => text(item)).filter(Boolean) : undefined,
    });
  } catch (error) {
    return caught(empty, error, "อ่านตารางกะวันนี้ไม่สำเร็จ");
  }
}

async function verifyStatelessStaffPin(userId: string, pin: string): Promise<boolean> {
  const pinInput = pin.trim();
  if (!/^\d{6}$/.test(pinInput) || !userId) return false;
  const admin = schemaAdmin();
  const profile = await admin.from("user_profiles").select("pin_code").eq("id", userId).maybeSingle();
  const saved = text((profile.data as { pin_code?: string } | null)?.pin_code);
  const matched = saved.length > 0 && saved === pinInput;
  await (admin as unknown as {
    schema: (name: "holding") => {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    };
  }).schema("holding").rpc("record_login_attempt", { p_user_id: userId, p_success: matched });
  return matched;
}

function crewUserIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (!item || typeof item !== "object") return "";
    const row = item as Record<string, unknown>;
    return text(row.user_id || row.userId);
  }).filter(Boolean);
}

export async function listShiftTakeoverApproversAction(input: {
  branchCode: string;
  workDate: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  replacedEmployeeId?: string;
}): Promise<FnbActionResult<FnbTakeoverApproverOption[]>> {
  noStore();
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result([] as FnbTakeoverApproverOption[], gate.error);
    const db = schemaAdmin().schema("fnb");
    const branch = await db.from("branches").select("brand_code").eq("branch_code", input.branchCode).maybeSingle();
    const brand = text((branch.data as { brand_code?: string } | null)?.brand_code) || "LUCKY_CUP";
    const [people, settings, grants, roster] = await Promise.all([
      db.from("employees").select("id, user_id, nickname, full_name_th, system_role, employment_status, is_active, brand_code").eq("brand_code", brand).eq("is_active", true).limit(400),
      db.from("wfm_employee_settings").select("employee_id, can_approve_requests, can_manage_schedule").limit(400),
      schemaAdmin().schema("holding").from("user_workspace_grants").select("user_id, workspace_role, is_super_admin, is_active, staff_nickname").eq("is_active", true).limit(200),
      db.from("shift_crew_rosters").select("crew_members_json").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_slot", input.shiftSlot).limit(2),
    ]);
    const settingByEmployee = new Map(asRows(settings.data).map((row) => [text(row.employee_id), row]));
    const grantByUser = new Map(asRows(grants.data).map((row) => [text(row.user_id), row]));
    const liveUserIds = new Set(asRows(roster.data).flatMap((row) => crewUserIds(row.crew_members_json)));
    const options: FnbTakeoverApproverOption[] = [];
    for (const person of asRows(people.data)) {
      if (text(person.employment_status) && text(person.employment_status) !== "ACTIVE") continue;
      const userId = text(person.user_id);
      if (!userId || userId === gate.userId) continue;
      if (input.replacedEmployeeId && text(person.id) === input.replacedEmployeeId) continue;
      const setting = settingByEmployee.get(text(person.id));
      const grant = grantByUser.get(userId);
      const role = text(grant?.workspace_role);
      const systemRole = text(person.system_role);
      const manager = role === "FNB_BRANCH_MANAGER"
        || systemRole === "FNB_BRANCH_MANAGER"
        || setting?.can_approve_requests === true
        || setting?.can_manage_schedule === true
        || grant?.is_super_admin === true;
      const inCrew = liveUserIds.has(userId);
      if (!manager && !(inCrew && text(person.id) !== input.replacedEmployeeId)) continue;
      const inCrewLabel = inCrew ? " · อยู่ในกะนี้" : "";
      options.push({
        userId,
        employeeId: text(person.id),
        nickname: text(person.nickname) || text(grant?.staff_nickname) || "พนักงาน",
        fullNameTh: text(person.full_name_th),
        roleLabel: manager
          ? `${grant?.is_super_admin === true ? "ผู้บริหาร" : "ผู้จัดการสาขา"}${inCrewLabel}`
          : "พยานร่วมกะหน้าบาร์",
        tier: manager ? "MANAGER_PIN" : "COWORKER_WITNESS_PIN",
      });
    }
    for (const grant of asRows(grants.data)) {
      if (grant.is_super_admin !== true) continue;
      const userId = text(grant.user_id);
      if (!userId || userId === gate.userId || options.some((item) => item.userId === userId)) continue;
      options.push({
        userId,
        employeeId: "",
        nickname: text(grant.staff_nickname) || "ผู้บริหาร",
        fullNameTh: text(grant.staff_nickname),
        roleLabel: "ผู้บริหาร",
        tier: "MANAGER_PIN",
      });
    }
    options.sort((left, right) => {
      const rank = (item: FnbTakeoverApproverOption) => (item.tier === "MANAGER_PIN" ? 0 : 10) + (item.roleLabel.includes("อยู่ในกะนี้") ? 0 : 1);
      return rank(left) - rank(right) || left.nickname.localeCompare(right.nickname, "th");
    });
    return result(options);
  } catch (error) {
    return caught([] as FnbTakeoverApproverOption[], error, "โหลดรายชื่อผู้อนุมัติไม่สำเร็จ");
  }
}

function blankCheckinSecurity(branchCode: string): BranchCheckinSecurityConfig {
  return {
    branchCode,
    brandCode: "",
    rosterFreeCheckinEnabled: false,
    gpsCheckinEnabled: false,
    gpsLatitude: null,
    gpsLongitude: null,
    gpsRadiusMeters: 100,
    requireCheckinPhoto: false,
    shift1Start: null,
    shift1End: null,
    shift2Start: null,
    shift2End: null,
  };
}

function securityFromBranchRow(branchCode: string, row: Record<string, unknown> | null): BranchCheckinSecurityConfig {
  const brandCode = text(row?.brand_code);
  return {
    branchCode: text(row?.branch_code) || branchCode,
    brandCode,
    rosterFreeCheckinEnabled: row?.roster_free_checkin_enabled == null ? brandCode === "CHATORN" : row.roster_free_checkin_enabled === true,
    gpsCheckinEnabled: row?.gps_checkin_enabled === true,
    gpsLatitude: row?.gps_latitude == null ? null : num(row.gps_latitude),
    gpsLongitude: row?.gps_longitude == null ? null : num(row.gps_longitude),
    gpsRadiusMeters: Math.max(20, Math.min(5000, Math.round(num(row?.gps_radius_meters) || 100))),
    requireCheckinPhoto: row?.require_checkin_photo === true,
    shift1Start: row?.shift_1_start == null ? null : text(row.shift_1_start),
    shift1End: row?.shift_1_end == null ? null : text(row.shift_1_end),
    shift2Start: row?.shift_2_start == null ? null : text(row.shift_2_start),
    shift2End: row?.shift_2_end == null ? null : text(row.shift_2_end),
  };
}

async function loadBranchCheckinSecurity(branchCode: string): Promise<BranchCheckinSecurityConfig> {
  const db = schemaAdmin().schema("fnb");
  const full = await db.from("branches").select("branch_code, brand_code, roster_free_checkin_enabled, gps_checkin_enabled, gps_latitude, gps_longitude, gps_radius_meters, require_checkin_photo, shift_1_start, shift_1_end, shift_2_start, shift_2_end").eq("branch_code", branchCode).maybeSingle();
  if (full.error) {
    const fallback = await db.from("branches").select("branch_code, brand_code, shift_1_start, shift_1_end, shift_2_start, shift_2_end").eq("branch_code", branchCode).maybeSingle();
    const row = fallback.data && typeof fallback.data === "object" ? fallback.data as Record<string, unknown> : null;
    return securityFromBranchRow(branchCode, row);
  }
  const row = full.data && typeof full.data === "object" ? full.data as Record<string, unknown> : null;
  return securityFromBranchRow(branchCode, row);
}

function coordKey(lat: number, lng: number): string {
  return `${lat.toFixed(6)},${lng.toFixed(6)}`;
}

async function verifyCheckinPresence(input: {
  branchCode: string;
  workDate: string;
  gpsLat?: number | null;
  gpsLng?: number | null;
  gpsAccuracyM?: number | null;
  checkinPhotoUrl?: string | null;
}, userId: string): Promise<{ error: string | null; geo: ReturnType<typeof evaluateBranchGeofence>; anomaly: string | null; cfg: BranchCheckinSecurityConfig }> {
  const cfg = await loadBranchCheckinSecurity(input.branchCode);
  const geo = evaluateBranchGeofence({
    gpsEnabled: cfg.gpsCheckinEnabled,
    branchLat: cfg.gpsLatitude,
    branchLng: cfg.gpsLongitude,
    radiusMeters: cfg.gpsRadiusMeters,
    userLat: input.gpsLat,
    userLng: input.gpsLng,
  });
  if (!geo.allowed) return { error: geo.error || "พิกัดอยู่นอกพื้นที่ร้าน", geo, anomaly: null, cfg };
  let priorSame = 0;
  if (input.gpsLat != null && input.gpsLng != null && Number.isFinite(input.gpsLat) && Number.isFinite(input.gpsLng)) {
    const prior = await schemaAdmin().schema("fnb").from("wfm_attendance_checkins").select("gps_lat,gps_lng,work_date").eq("user_id", userId).limit(20);
    if (!prior.error) {
      const key = coordKey(input.gpsLat, input.gpsLng);
      priorSame = asRows(prior.data).filter((row) => {
        const day = text(row.work_date).slice(0, 10);
        if (!day || day >= input.workDate) return false;
        if (row.gps_lat == null || row.gps_lng == null) return false;
        return coordKey(num(row.gps_lat), num(row.gps_lng)) === key;
      }).length;
    }
  }
  const anomaly = detectGpsTelemetryAnomaly({
    userLat: input.gpsLat,
    userLng: input.gpsLng,
    accuracyMeters: input.gpsAccuracyM,
    priorSameExactCoordCount: priorSame,
  });
  if (cfg.requireCheckinPhoto) {
    const photoUrl = text(input.checkinPhotoUrl);
    if (!photoUrl.startsWith("https://")) return { error: "กรุณาถ่ายรูปหน้าร้านสดใหม่ (ภายใน 30 นาที) ก่อนกดยืนยันเข้ากะ", geo, anomaly, cfg };
    const hashed = await schemaAdmin().schema("fnb").from("uploaded_media_hashes").select("storage_url,stage_instance,created_at").eq("storage_url", photoUrl).order("created_at", { ascending: false }).limit(1);
    const hashRow = asRows(hashed.data)[0];
    const createdMs = Date.parse(text(hashRow?.created_at));
    if (!hashRow || !text(hashRow.stage_instance).startsWith("CHECKIN") || !(createdMs > 0) || Date.now() - createdMs > 35 * 60 * 1000) {
      return { error: "รูปถ่ายเข้างานหมดอายุ (เกิน 30 นาที) หรือไม่ถูกต้อง กรุณาถ่ายรูปหน้าร้านใหม่", geo, anomaly, cfg };
    }
    const used = await schemaAdmin().schema("fnb").from("wfm_attendance_checkins").select("id").eq("checkin_photo_url", photoUrl).limit(1);
    if (!used.error && asRows(used.data).length > 0) {
      return { error: "รูปถ่ายนี้ถูกใช้เช็กอินไปแล้ว ห้ามใช้รูปซ้ำ กรุณาถ่ายใหม่", geo, anomaly, cfg };
    }
  }
  return { error: null, geo, anomaly, cfg };
}

async function stampCheckinPresence(input: {
  branchCode: string;
  workDate: string;
  shiftSlot: string;
  gpsLat?: number | null;
  gpsLng?: number | null;
  gpsAccuracyM?: number | null;
  checkinPhotoUrl?: string | null;
}, userId: string, geo: ReturnType<typeof evaluateBranchGeofence>, anomaly: string | null, actorName: string, brandCode: string) {
  const photoUrl = text(input.checkinPhotoUrl);
  const updated = await schemaAdmin().schema("fnb").from("wfm_attendance_checkins").update({
    gps_lat: input.gpsLat ?? null,
    gps_lng: input.gpsLng ?? null,
    gps_accuracy_m: input.gpsAccuracyM ?? null,
    gps_distance_m: geo.distanceMeters,
    gps_anomaly_flag: anomaly,
    ...(photoUrl ? { checkin_photo_url: photoUrl } : {}),
  }).eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_slot", input.shiftSlot).eq("user_id", userId);
  if (updated.error && !/column|schema cache|gps_|checkin_photo/i.test(updated.error.message || "")) {
    console.warn("[fnb/checkin] presence stamp skipped:", updated.error.message);
  }
  if (anomaly) {
    void notifyManagerRealtimeShiftChange({
      brand: brandCode === "CHATORN" ? "CHATORN" : "LUCKY_CUP",
      heading: "⚠️ ตรวจพบสัญญาณพิกัด GPS นิ่งผิดปกติ",
      branchCode: input.branchCode,
      lines: [`⚠️ ตรวจพบสัญญาณพิกัด GPS นิ่งผิดปกติ (${anomaly}) — กรุณาตรวจสอบรูปถ่ายเข้างานของ ${actorName}`],
    });
  }
}

export async function getBranchCheckinSecurityConfigAction(branchCode: string): Promise<FnbActionResult<BranchCheckinSecurityConfig>> {
  noStore();
  const blank = blankCheckinSecurity(branchCode);
  try {
    const gate = await requireFnbStoreOperationAccess(branchCode);
    if (!gate.ok) return result(blank, gate.error);
    return result(await loadBranchCheckinSecurity(branchCode));
  } catch (error) {
    return caught(blank, error, "อ่านกติกาเข้ากะไม่สำเร็จ");
  }
}

export async function checkInShiftCrewAction(input: {
  branchCode: string;
  workDate: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  deviationType?: string;
  replacedEmployeeId?: string;
  swapReturnDate?: string;
  deviationReason?: string;
  takeover?: FnbShiftTakeoverPayload;
  gpsLat?: number | null;
  gpsLng?: number | null;
  gpsAccuracyM?: number | null;
  checkinPhotoUrl?: string | null;
}): Promise<FnbActionResult<{ ok: boolean; needsDeviationConfirm?: boolean; provisionalDeviation?: boolean; linkedRequestId?: string | null }>> {
  noStore();
  const blank = { ok: false, needsDeviationConfirm: false, provisionalDeviation: false, linkedRequestId: null as string | null };
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result(blank, gate.error);
    if (isFnbExecutive(gate.ctx)) {
      return result(blank, "ผู้บริหารไม่ใช้ที่นั่งพนักงาน — ใช้โหมดช่วยเหลือพร้อมระบุเหตุผล");
    }
    const presence = await verifyCheckinPresence(input, gate.userId);
    if (presence.error) return result(blank, presence.error);
    if (input.takeover) {
      if (!input.replacedEmployeeId) return result(blank, "เลือกเจ้าของกะเดิมก่อน");
      if ((input.deviationReason || "").trim().length < 4) return result(blank, "ระบุเหตุผลอย่างน้อย 4 ตัวอักษร");
      const db = schemaAdmin().schema("fnb");
      const [ownerRow, approverRow, approvers] = await Promise.all([
        db.from("employees").select("id, user_id, nickname").eq("id", input.replacedEmployeeId).maybeSingle(),
        db.from("employees").select("id, user_id, nickname, full_name_th").eq("user_id", input.takeover.approverUserId).limit(1),
        listShiftTakeoverApproversAction(input),
      ]);
      const owner = ownerRow.data && typeof ownerRow.data === "object" ? ownerRow.data as Record<string, unknown> : null;
      const approver = asRows(approverRow.data)[0];
      const ownerUserId = text(owner?.user_id);
      if (!owner) return result(blank, "ไม่พบเจ้าของกะเดิม");
      if (input.takeover.approverUserId === gate.userId) return result(blank, "ห้ามอนุมัติรหัส PIN ของตัวเอง");
      const allowed = approvers.data.find((item) => item.userId === input.takeover?.approverUserId);
      if (!allowed || (allowed.tier !== "MANAGER_PIN" && allowed.tier !== "COWORKER_WITNESS_PIN")) {
        return result(blank, "ผู้อนุมัติที่เลือกไม่มีสิทธิ์ยืนยันรหัส PIN หน้างานของสาขานี้");
      }
      if (!input.takeover.ownerAbsentEmergency) {
        if (!ownerUserId || !(await verifyStatelessStaffPin(ownerUserId, input.takeover.ownerPin || ""))) {
          return result(blank, "รหัส PIN 6 หลักของเจ้าของกะเดิมไม่ถูกต้อง — หากเจ้าตัวไม่ได้อยู่ที่ร้าน ให้ติ๊กช่อง เจ้าของกะเดิมไม่ได้อยู่ที่ร้าน");
        }
        if (input.takeover.approverUserId === ownerUserId) {
          return result(blank, "ผู้อนุมัติขั้นที่ 2 ต้องเป็นคนละคนกับเจ้าของกะเดิม");
        }
      }
      if (!(await verifyStatelessStaffPin(input.takeover.approverUserId, input.takeover.approverPin))) {
        return result(blank, "รหัส PIN 6 หลักของผู้อนุมัติไม่ถูกต้อง");
      }
      const approverName = text(approver?.nickname) || text(approver?.full_name_th) || allowed.nickname;
      const savedTakeover = await callFnbRpc("execute_governed_shift_takeover", {
        p_branch_code: input.branchCode,
        p_work_date: input.workDate,
        p_shift_slot: input.shiftSlot,
        p_user_id: gate.userId,
        p_staff_name: gate.displayActorName,
        p_replaced_employee_id: input.replacedEmployeeId,
        p_takeover_mode: input.takeover.takeoverMode,
        p_owner_absent_emergency: input.takeover.ownerAbsentEmergency,
        p_approver_user_id: input.takeover.approverUserId,
        p_approver_name: approverName,
        p_approver_tier: allowed.tier,
        p_deviation_type: input.deviationType || "SHIFT_COVER",
        p_deviation_reason: (input.deviationReason || "").trim(),
        p_swap_return_date: input.swapReturnDate || null,
      });
      if (savedTakeover.error) return fail(blank, savedTakeover.error, "รับกะแทนไม่สำเร็จ");
      const takeoverBody = savedTakeover.data && typeof savedTakeover.data === "object" ? savedTakeover.data as Record<string, unknown> : {};
      if (takeoverBody.ok === false) return result(blank, text(takeoverBody.error) || "รับกะแทนไม่สำเร็จ");
      const modeLabel = input.takeover.takeoverMode === "MID_SHIFT_HANDOVER" ? "รับช่วงต่อกลางกะ" : "แทนทั้งกะ";
      void notifyManagerRealtimeShiftChange({
        brand: gate.ctx.assignedBrandCode === "CHATORN" ? "CHATORN" : "LUCKY_CUP",
        heading: input.takeover.ownerAbsentEmergency
          ? "⚠️ รับกะแทนฉุกเฉิน (เจ้าของกะเดิมไม่อยู่ร้าน)"
          : "รับกะแทนหลังเช็กอิน (ยืนยัน PIN 2 ชั้น)",
        branchCode: input.branchCode,
        lines: [
          `${gate.displayActorName} เข้าแทน ${text(owner.nickname) || "เจ้าของกะเดิม"}`,
          `โหมด ${modeLabel}`,
          `ผู้อนุมัติ PIN หน้างาน ${approverName} (${allowed.roleLabel})`,
          input.deviationReason ? `เหตุผล ${input.deviationReason.trim()}` : "",
        ],
      });
      await stampCheckinPresence(input, gate.userId, presence.geo, presence.anomaly, gate.displayActorName, presence.cfg.brandCode);
      return result({
        ok: true,
        needsDeviationConfirm: false,
        provisionalDeviation: true,
        linkedRequestId: text(takeoverBody.linked_request_id || takeoverBody.request_id) || null,
      });
    }
    const saved = await callFnbRpc("check_in_shift_crew_with_roster_sync", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_shift_slot: input.shiftSlot,
      p_user_id: gate.userId,
      p_staff_name: gate.displayActorName,
      p_workspace_role: gate.ctx.workspaceRole || "FNB_STORE_STAFF",
      p_deviation_type: input.deviationType || null,
      p_replaced_employee_id: input.replacedEmployeeId || null,
      p_swap_return_date: input.swapReturnDate || null,
      p_deviation_reason: input.deviationReason || null,
    });
    if (saved.error) return fail(blank, saved.error, "ลงชื่อเข้ากะไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    const needs = body.needs_deviation_confirm === true || body.needsDeviationConfirm === true;
    const provisional = body.provisional_deviation === true || body.provisionalDeviation === true;
    const linked = text(body.linked_request_id || body.linkedRequestId) || null;
    if (needs && !input.deviationType) {
      return result({ ok: false, needsDeviationConfirm: true, provisionalDeviation: false, linkedRequestId: linked });
    }
    if (body.ok === false) return result({ ok: false, needsDeviationConfirm: needs, provisionalDeviation: false, linkedRequestId: linked }, text(body.error) || "ลงชื่อเข้ากะไม่สำเร็จ");
    if (provisional) void notifyOffRosterCheckin(input, gate.displayActorName);
    await stampCheckinPresence(input, gate.userId, presence.geo, presence.anomaly, gate.displayActorName, presence.cfg.brandCode);
    return result({ ok: true, needsDeviationConfirm: false, provisionalDeviation: provisional, linkedRequestId: linked });
  } catch (error) {
    return caught(blank, error, "ลงชื่อเข้ากะไม่สำเร็จ");
  }
}

async function notifyOffRosterCheckin(input: { branchCode: string; shiftSlot: string; replacedEmployeeId?: string; deviationReason?: string }, actorName: string) {
  try {
    const db = schemaAdmin().schema("fnb");
    const [branch, replaced] = await Promise.all([
      db.from("branches").select("brand_code").eq("branch_code", input.branchCode).maybeSingle(),
      input.replacedEmployeeId ? db.from("employees").select("nickname").eq("id", input.replacedEmployeeId).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    const brandCode = text((branch.data as { brand_code?: string } | null)?.brand_code);
    const brand = brandCode === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
    const clock = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
    const replacedName = text((replaced.data as { nickname?: string } | null)?.nickname);
    await notifyManagerRealtimeShiftChange({
      brand,
      heading: "เช็กอินนอกตาราง",
      branchCode: input.branchCode,
      lines: [
        `${actorName} เช็กอิน ${input.shiftSlot === "SHIFT_2" ? "กะบ่าย" : "กะเช้า"} เวลา ${clock}`,
        replacedName ? `เข้าแทน ${replacedName}` : "",
        input.deviationReason ? `เหตุผล ${input.deviationReason}` : "",
      ],
    });
  } catch {
    return;
  }
}

export async function swapShiftCrewSeatAction(input: {
  branchCode: string;
  workDate: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  removeUserId: string;
  newUserId: string;
  newStaffName: string;
  reason: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  noStore();
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result({ ok: false }, gate.error);
    const supervisor = isFnbExecutive(gate.ctx) || gate.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    if (input.reason.trim().length < 4) return result({ ok: false }, "ระบุสาเหตุการเปลี่ยนตัวอย่างน้อย 4 ตัวอักษร");
    const saved = await callFnbRpc("swap_shift_crew_seat", {
      p_actor_user_id: gate.userId,
      p_actor_name: gate.displayActorName,
      p_is_supervisor: supervisor,
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_shift_slot: input.shiftSlot,
      p_remove_user_id: input.removeUserId.trim() ? input.removeUserId : null,
      p_new_user_id: input.newUserId,
      p_new_staff_name: input.newStaffName,
      p_reason: input.reason.trim(),
    });
    if (saved.error) return fail({ ok: false }, saved.error, "เปลี่ยนตัวผู้ปฏิบัติงานไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false }, text(body.error) || "เปลี่ยนตัวผู้ปฏิบัติงานไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "เปลี่ยนตัวผู้ปฏิบัติงานไม่สำเร็จ");
  }
}

export async function leaveUnusedShiftCrewSeatAction(input: {
  branchCode: string;
  workDate: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
}): Promise<FnbActionResult<{ ok: boolean }>> {
  noStore();
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result({ ok: false }, gate.error);
    const saved = await callFnbRpc("leave_unused_shift_crew_seat", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_shift_slot: input.shiftSlot,
      p_user_id: gate.userId,
      p_staff_name: gate.displayActorName,
    });
    if (saved.error) return fail({ ok: false }, saved.error, "ออกจากกะไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false }, text(body.error) || "ออกจากกะไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ออกจากกะไม่สำเร็จ");
  }
}
