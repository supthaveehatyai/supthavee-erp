"use server";

import { addFnbCalendarDays } from "@/lib/fnb/date-format";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { sectionNumber } from "@/lib/fnb/stage-progress";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult, FnbBrandCode, FnbOverdueShiftTask } from "@/types/fnb";

function membersOf(value: unknown): { userId: string; staffName: string; role: string; checkedInAt: string }[] {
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

async function listAll(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<{ rows: Record<string, unknown>[]; error: string }> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  while (from < 8000) {
    const page = await run(from, from + 999);
    if (page.error) return { rows, error: page.error.message || "อ่านไม่สำเร็จ" };
    const chunk = asRows(page.data);
    rows.push(...chunk);
    if (chunk.length < 1000) return { rows, error: "" };
    from += 1000;
  }
  return { rows, error: "" };
}

async function loadOverdueBackfillControls(brand: FnbBrandCode): Promise<{ paused: boolean; dismissedKeys: Set<string> }> {
  const db = schemaAdmin().schema("fnb");
  const today = todayBangkok();
  const minDate = addFnbCalendarDays(today, -7);
  let paused = false;
  const dismissedKeys = new Set<string>();
  try {
    const policy = await db.from("store_ops_policies").select("pause_overdue_backfill_alert").eq("brand_code", brand).maybeSingle();
    if (!policy.error && policy.data && typeof policy.data === "object") paused = (policy.data as { pause_overdue_backfill_alert?: boolean }).pause_overdue_backfill_alert === true;
  } catch { /* column may be missing before rev211 */ }
  try {
    const listed = await db.from("overdue_backfill_dismissals").select("task_key").eq("brand_code", brand).gte("work_date", minDate).limit(400);
    if (!listed.error) {
      for (const row of asRows(listed.data)) {
        const key = text(row.task_key);
        if (key) dismissedKeys.add(key);
      }
    }
  } catch { /* table may be missing before rev211 */ }
  return { paused, dismissedKeys };
}

function taskDismissed(task: FnbOverdueShiftTask, dismissedKeys: Set<string>): boolean {
  return dismissedKeys.has(task.key) || dismissedKeys.has(`${task.branchCode}|${task.workDate}|ALL`);
}

export async function listPendingOverdueShiftsAction(input: { brand: FnbBrandCode; branchFilter?: string }): Promise<FnbActionResult<FnbOverdueShiftTask[]>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "own_branch_menu_sales", "all_branch_analytics"]);
    const controls = await loadOverdueBackfillControls(input.brand);
    if (controls.paused) return result([]);
    const today = todayBangkok();
    const minDate = addFnbCalendarDays(today, -3);
    const maxDate = addFnbCalendarDays(today, -1);
    const db = schemaAdmin().schema("fnb");
    const branchFilter = text(input.branchFilter);
    const [branchListed, periodListed, rosterPages, closingPages, confirmPages, employeeListed, itemPages] = await Promise.all([
      db.from("branches").select("branch_code,branch_name_th,brand_code,branch_status,target_open_date").eq("brand_code", input.brand).eq("is_active", true).limit(40),
      db.from("accounting_audit_periods").select("period_year,period_month,is_locked").eq("brand_code", input.brand).eq("is_locked", true).limit(40),
      listAll((from, to) => db.from("shift_crew_rosters").select("branch_code,work_date,shift_slot,max_crew_seats,crew_members_json").gte("work_date", minDate).lte("work_date", maxDate).order("work_date", { ascending: false }).range(from, to)),
      listAll((from, to) => db.from("shift_closings").select("id,branch_code,work_date,shift_type,verification_status,status,handover_status,maker_employee_id,maker_name,slip_period_scope").gte("work_date", minDate).lte("work_date", maxDate).order("work_date", { ascending: false }).range(from, to)),
      listAll((from, to) => db.from("daily_stage_section_confirmations").select("branch_code,work_date,stage_code,section_key").gte("work_date", minDate).lte("work_date", maxDate).order("work_date", { ascending: false }).range(from, to)),
      db.from("employees").select("id,user_id").eq("user_id", ctx.userId).limit(4),
      listAll((from, to) => db.from("items").select("id,item_category,brand_scope,is_active").eq("is_active", true).in("item_category", ["BAKERY_FROZEN", "ICE_CREAM", "CONE", "MERCHANDISE"]).order("id", { ascending: true }).range(from, to)),
    ]);
    let closedHolidayRows: Record<string, unknown>[] = [];
    try {
      const calendarListed = await schemaAdmin().schema("holding").from("enterprise_calendar_days")
        .select("scope_code,calendar_date,operating_mode,branch_codes,is_active")
        .eq("scope_code", input.brand)
        .eq("is_active", true)
        .eq("operating_mode", "STORE_CLOSED")
        .gte("calendar_date", minDate)
        .lte("calendar_date", maxDate)
        .limit(80);
      if (!calendarListed.error) closedHolidayRows = asRows(calendarListed.data);
    } catch {
      closedHolidayRows = [];
    }
    if (branchListed.error) return result([], branchListed.error.message || "อ่านสาขาไม่สำเร็จ");
    const allowed = new Set(isFnbExecutive(ctx, input.brand) ? [] : ctx.allowedBranchCodes);
    const branches = asRows(branchListed.data).filter((row) => {
      const code = text(row.branch_code);
      if (!code) return false;
      if (branchFilter && code !== branchFilter) return false;
      if (!isFnbExecutive(ctx, input.brand) && allowed.size > 0 && !allowed.has(code)) return false;
      return true;
    });
    const lockedMonths = new Set(asRows(periodListed.data).map((row) => `${num(row.period_year)}-${num(row.period_month)}`));
    const myEmployeeId = text(asRows(employeeListed.data)[0]?.id);
    const showcaseCount = itemPages.rows.filter((row) => {
      const scope = text(row.brand_scope);
      return !scope || scope === input.brand || scope === "ALL";
    }).length;
    const requiredClosingNos = showcaseCount > 0 ? [1, 2, 3, 4] : [1, 2, 4];
    const isSupervisor = isFnbExecutive(ctx, input.brand) || ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    const tasks: FnbOverdueShiftTask[] = [];
    const dates: string[] = [];
    for (let cursor = maxDate; cursor >= minDate; cursor = addFnbCalendarDays(cursor, -1)) dates.push(cursor);
    for (const workDate of dates) {
      const year = Number(workDate.slice(0, 4));
      const month = Number(workDate.slice(5, 7));
      if (lockedMonths.has(`${year}-${month}`)) continue;
      for (const branch of branches) {
        const branchCode = text(branch.branch_code);
        const branchNameTh = text(branch.branch_name_th) || branchCode;
        const targetOpen = text(branch.target_open_date).slice(0, 10);
        if (text(branch.branch_status) === "PIPELINE") continue;
        if (targetOpen && workDate < targetOpen) continue;
        const closedHoliday = closedHolidayRows.find((item) => {
          if (text(item.calendar_date).slice(0, 10) !== workDate) return false;
          const codes = Array.isArray(item.branch_codes) ? item.branch_codes.map((code) => text(code)).filter(Boolean) : [];
          return codes.length === 0 || codes.includes(branchCode);
        });
        const s1Roster = rosterPages.rows.find((row) => text(row.branch_code) === branchCode && text(row.work_date).slice(0, 10) === workDate && text(row.shift_slot) === "SHIFT_1");
        const s2Roster = rosterPages.rows.find((row) => text(row.branch_code) === branchCode && text(row.work_date).slice(0, 10) === workDate && text(row.shift_slot) === "SHIFT_2");
        const s1Members = membersOf(s1Roster?.crew_members_json);
        const s2Members = membersOf(s2Roster?.crew_members_json);
        const openingConfirms = confirmPages.rows.filter((row) => text(row.branch_code) === branchCode && text(row.work_date).slice(0, 10) === workDate && text(row.stage_code) === "OPENING");
        const closingConfirms = confirmPages.rows.filter((row) => text(row.branch_code) === branchCode && text(row.work_date).slice(0, 10) === workDate && text(row.stage_code) === "CLOSING");
        const morningClosing = closingPages.rows.find((row) => text(row.branch_code) === branchCode && text(row.work_date).slice(0, 10) === workDate && text(row.shift_type) === "MORNING");
        const afternoonClosing = closingPages.rows.find((row) => text(row.branch_code) === branchCode && text(row.work_date).slice(0, 10) === workDate && text(row.shift_type) === "AFTERNOON");
        if (closedHoliday && !morningClosing && !afternoonClosing) continue;
        if (s1Members.length === 0 && s2Members.length === 0 && openingConfirms.length === 0 && !morningClosing && !afternoonClosing) continue;
        const inS1 = s1Members.some((member) => member.userId === ctx.userId);
        const inS2 = s2Members.some((member) => member.userId === ctx.userId);
        const mVerif = text(morningClosing?.verification_status);
        const isSoloFullDayCovered = s1Members.length === 1 && s2Members.length === 1 && s1Members[0]?.userId === s2Members[0]?.userId && Boolean(afternoonClosing && ["VERIFIED_BY_CO_WORKER", "PENDING_MANAGER_SOLO", "PENDING_CO_WORKER"].includes(text(afternoonClosing.verification_status)));
        if (!isSoloFullDayCovered && (s1Members.length > 0 || openingConfirms.length > 0 || morningClosing)) {
          if (!morningClosing || ["", "DRAFT", "RETURNED_FOR_EDIT", "REJECTED_NEEDS_FIX"].includes(mVerif)) {
            if (inS1 || isSupervisor || s1Members.length === 0) {
              tasks.push({
                key: `${branchCode}|${workDate}|SHIFT_1|${mVerif === "RETURNED_FOR_EDIT" || mVerif === "REJECTED_NEEDS_FIX" ? "RETURNED_FOR_EDIT" : "MISSING_SHIFT_CLOSING"}|SHIFT_1`,
                brandCode: input.brand,
                branchCode,
                branchNameTh,
                workDate,
                shiftSlot: "SHIFT_1",
                targetStage: "SHIFT_1",
                issueKind: mVerif === "RETURNED_FOR_EDIT" || mVerif === "REJECTED_NEEDS_FIX" ? "RETURNED_FOR_EDIT" : "MISSING_SHIFT_CLOSING",
                summaryTh: mVerif === "RETURNED_FOR_EDIT" ? "ถูกตีกลับให้แก้ไขยอดปิดกะเช้า" : "ยังไม่ได้ส่งข้อมูลปิดยอดกะเช้า",
                crewNames: s1Members.map((member) => member.staffName).filter(Boolean),
                isMyCrewShift: inS1,
              });
            }
          } else if (mVerif === "PENDING_CO_WORKER") {
            if ((inS1 && text(morningClosing?.maker_employee_id) !== myEmployeeId) || isSupervisor) {
              tasks.push({
                key: `${branchCode}|${workDate}|SHIFT_1|PENDING_COWORKER_VERIFY|SHIFT_1`,
                brandCode: input.brand,
                branchCode,
                branchNameTh,
                workDate,
                shiftSlot: "SHIFT_1",
                targetStage: "SHIFT_1",
                issueKind: "PENDING_COWORKER_VERIFY",
                summaryTh: `รอคู่กะกดตรวจทานยืนยันยอดกะเช้า (คีย์โดย ${text(morningClosing?.maker_name) || "เพื่อนร่วมกะ"})`,
                crewNames: s1Members.map((member) => member.staffName).filter(Boolean),
                isMyCrewShift: inS1,
              });
            }
          }
        }
        const aVerif = text(afternoonClosing?.verification_status);
        const handoverPending = Boolean(morningClosing && text(morningClosing.handover_status) === "PENDING_HANDOVER");
        if (!afternoonClosing || ["", "DRAFT", "RETURNED_FOR_EDIT", "REJECTED_NEEDS_FIX"].includes(aVerif)) {
          if (inS2 || isSupervisor || s2Members.length === 0) {
            tasks.push({
              key: `${branchCode}|${workDate}|SHIFT_2|${aVerif === "RETURNED_FOR_EDIT" || aVerif === "REJECTED_NEEDS_FIX" ? "RETURNED_FOR_EDIT" : "MISSING_SHIFT_CLOSING"}|SHIFT_2`,
              brandCode: input.brand,
              branchCode,
              branchNameTh,
              workDate,
              shiftSlot: "SHIFT_2",
              targetStage: "SHIFT_2",
              issueKind: aVerif === "RETURNED_FOR_EDIT" || aVerif === "REJECTED_NEEDS_FIX" ? "RETURNED_FOR_EDIT" : "MISSING_SHIFT_CLOSING",
              summaryTh: aVerif === "RETURNED_FOR_EDIT" ? "ถูกตีกลับให้แก้ไขยอดปิดกะบ่าย" : handoverPending ? "ยังไม่ได้กดรับเงินเก๊ะกะเช้า & ยังไม่ได้ส่งปิดยอดกะบ่าย" : "ยังไม่ได้ส่งข้อมูลปิดยอดกะบ่าย",
              crewNames: s2Members.map((member) => member.staffName).filter(Boolean),
              isMyCrewShift: inS2,
            });
          }
        } else if (aVerif === "PENDING_CO_WORKER") {
          if ((inS2 && text(afternoonClosing?.maker_employee_id) !== myEmployeeId) || isSupervisor) {
            tasks.push({
              key: `${branchCode}|${workDate}|SHIFT_2|PENDING_COWORKER_VERIFY|SHIFT_2`,
              brandCode: input.brand,
              branchCode,
              branchNameTh,
              workDate,
              shiftSlot: "SHIFT_2",
              targetStage: "SHIFT_2",
              issueKind: "PENDING_COWORKER_VERIFY",
              summaryTh: `รอคู่กะกดตรวจทานยืนยันยอดกะบ่าย (คีย์โดย ${text(afternoonClosing?.maker_name) || "เพื่อนร่วมกะ"})`,
              crewNames: s2Members.map((member) => member.staffName).filter(Boolean),
              isMyCrewShift: inS2,
            });
          }
        } else if (handoverPending) {
          if (inS2 || isSupervisor) {
            tasks.push({
              key: `${branchCode}|${workDate}|SHIFT_2|MISSING_MORNING_CASH_ACK|SHIFT_2`,
              brandCode: input.brand,
              branchCode,
              branchNameTh,
              workDate,
              shiftSlot: "SHIFT_2",
              targetStage: "SHIFT_2",
              issueKind: "MISSING_MORNING_CASH_ACK",
              summaryTh: "ยังไม่ได้กดยืนยันรับมอบเงินสดในเก๊ะจากกะเช้า",
              crewNames: s2Members.map((member) => member.staffName).filter(Boolean),
              isMyCrewShift: inS2,
            });
          }
        }
        const confirmedClosingSet = new Set(closingConfirms.map((row) => sectionNumber("CLOSING", text(row.section_key))).filter((value): value is number => value != null));
        if (!requiredClosingNos.every((n) => confirmedClosingSet.has(n))) {
          if (inS2 || isSupervisor || s2Members.length === 0) {
            tasks.push({
              key: `${branchCode}|${workDate}|SHIFT_2|INCOMPLETE_STORE_CLOSING|CLOSING`,
              brandCode: input.brand,
              branchCode,
              branchNameTh,
              workDate,
              shiftSlot: "SHIFT_2",
              targetStage: "CLOSING",
              issueKind: "INCOMPLETE_STORE_CLOSING",
              summaryTh: `ยังบันทึกหมวดปิดร้านไม่ครบ (${requiredClosingNos.filter((n) => confirmedClosingSet.has(n)).length}/${requiredClosingNos.length} หมวด)`,
              crewNames: s2Members.map((member) => member.staffName).filter(Boolean),
              isMyCrewShift: inS2,
            });
          }
        }
      }
    }
    return result(tasks.filter((task) => !taskDismissed(task, controls.dismissedKeys)));
  } catch (error) {
    return caught([], error, "อ่านงานปิดกะค้างส่งย้อนหลังไม่สำเร็จ");
  }
}

export async function getPendingOverdueShiftsBundleAction(input: { brand: FnbBrandCode; branchFilter?: string }): Promise<FnbActionResult<{ tasks: FnbOverdueShiftTask[]; paused: boolean; isExecutive: boolean }>> {
  const blank = { tasks: [] as FnbOverdueShiftTask[], paused: false, isExecutive: false };
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "own_branch_menu_sales", "all_branch_analytics"]);
    const exec = isFnbExecutive(ctx, input.brand);
    const controls = await loadOverdueBackfillControls(input.brand);
    if (controls.paused) return result({ tasks: [], paused: true, isExecutive: exec });
    const listed = await listPendingOverdueShiftsAction(input);
    if (listed.error) return result({ tasks: [], paused: false, isExecutive: exec }, listed.error);
    return result({ tasks: listed.data.filter((task) => !taskDismissed(task, controls.dismissedKeys)), paused: false, isExecutive: exec });
  } catch (error) {
    return caught(blank, error, "อ่านงานปิดกะค้างส่งย้อนหลังไม่สำเร็จ");
  }
}

export async function toggleBrandOverdueBackfillPauseAction(input: { brand: FnbBrandCode; paused: boolean }): Promise<FnbActionResult<{ ok: boolean; paused: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "own_branch_menu_sales", "all_branch_analytics"]);
    if (!isFnbExecutive(ctx, input.brand)) return result({ ok: false, paused: input.paused }, "เฉพาะผู้บริหารแบรนด์นี้ที่พักหรือเปิดแจ้งเตือนงานค้างได้");
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("store_ops_policies").select("brand_code").eq("brand_code", input.brand).maybeSingle();
    const payload = { brand_code: input.brand, pause_overdue_backfill_alert: input.paused, updated_by: ctx.userId, updated_at: new Date().toISOString() };
    const saved = existing.data
      ? await db.from("store_ops_policies").update(payload).eq("brand_code", input.brand)
      : await db.from("store_ops_policies").insert(payload);
    if (saved.error && /column|updated_by/i.test(saved.error.message || "")) {
      const retryPayload = { brand_code: input.brand, pause_overdue_backfill_alert: input.paused };
      const retry = existing.data
        ? await db.from("store_ops_policies").update(retryPayload).eq("brand_code", input.brand)
        : await db.from("store_ops_policies").insert(retryPayload);
      if (retry.error) return result({ ok: false, paused: input.paused }, retry.error.message || "บันทึกสถานะพักแจ้งเตือนไม่สำเร็จ");
      return result({ ok: true, paused: input.paused });
    }
    if (saved.error) return result({ ok: false, paused: input.paused }, saved.error.message || "บันทึกสถานะพักแจ้งเตือนไม่สำเร็จ");
    return result({ ok: true, paused: input.paused });
  } catch (error) {
    return caught({ ok: false, paused: input.paused }, error, "บันทึกสถานะพักแจ้งเตือนไม่สำเร็จ");
  }
}

export async function dismissOverdueBackfillTasksAction(input: { brand: FnbBrandCode; items: { key: string; branchCode: string; workDate: string }[]; reason?: string }): Promise<FnbActionResult<{ ok: boolean; dismissedCount: number }>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "own_branch_menu_sales", "all_branch_analytics"]);
    if (!isFnbExecutive(ctx, input.brand)) return result({ ok: false, dismissedCount: 0 }, "เฉพาะผู้บริหารแบรนด์นี้ที่ยกเว้นรายการค้างได้");
    const reason = (input.reason || "ยกเว้นรายการค้างช่วงทดลองระบบ").trim();
    const rows = input.items.map((item) => ({
      brand_code: input.brand,
      branch_code: item.branchCode,
      work_date: item.workDate.slice(0, 10),
      task_key: item.key,
      dismissed_by_user_id: ctx.userId,
      dismissed_by_name: ctx.displayActorName,
      reason,
    }));
    if (rows.length === 0) return result({ ok: true, dismissedCount: 0 });
    const saved = await schemaAdmin().schema("fnb").from("overdue_backfill_dismissals").upsert(rows, { onConflict: "task_key" });
    if (saved.error) return result({ ok: false, dismissedCount: 0 }, saved.error.message || "ยกเว้นรายการค้างไม่สำเร็จ");
    return result({ ok: true, dismissedCount: input.items.length });
  } catch (error) {
    return caught({ ok: false, dismissedCount: 0 }, error, "ยกเว้นรายการค้างไม่สำเร็จ");
  }
}

export async function enterOverdueShiftBackfillSeatAction(input: { branchCode: string; workDate: string; shiftSlot: "SHIFT_1" | "SHIFT_2" }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result({ ok: false }, gate.error);
    const today = todayBangkok();
    const workDate = input.workDate.slice(0, 10);
    if (!isFnbExecutive(gate.ctx)) {
      if (!(workDate < today && workDate >= addFnbCalendarDays(today, -3))) {
        return result({ ok: false }, "เปิดให้ส่งข้อมูลย้อนหลังได้ไม่เกิน 3 วัน");
      }
    } else if (!(workDate < today)) {
      return result({ ok: false }, "โหมดลงข้อมูลย้อนหลังใช้ได้เฉพาะวันที่ผ่านมาแล้ว");
    }
    const locked = await fnbMonthLockMessage(input.branchCode, workDate);
    if (locked) return result({ ok: false }, locked);
    if (!isFnbExecutive(gate.ctx)) {
      const db = schemaAdmin().schema("fnb");
      const listed = await db.from("shift_crew_rosters").select("id,max_crew_seats,crew_members_json").eq("branch_code", input.branchCode).eq("work_date", workDate).eq("shift_slot", input.shiftSlot).limit(1);
      const roster = asRows(listed.data)[0];
      const members = membersOf(roster?.crew_members_json);
      if (members.some((member) => member.userId === gate.userId)) return result({ ok: true });
      const maxSeats = Math.max(1, num(roster?.max_crew_seats) || 2);
      if (members.length < maxSeats) {
        const saved = await callFnbRpc("check_in_shift_crew_seat", {
          p_branch_code: input.branchCode,
          p_work_date: workDate,
          p_shift_slot: input.shiftSlot,
          p_user_id: gate.userId,
          p_staff_name: gate.displayActorName,
          p_workspace_role: gate.ctx.workspaceRole || "FNB_STORE_STAFF",
        });
        if (saved.error) return result({ ok: false }, saved.error.message || "ลงที่นั่งกะย้อนหลังไม่สำเร็จ");
      } else if (gate.ctx.workspaceRole === "FNB_BRANCH_MANAGER") {
        const nextMembers = [
          ...(Array.isArray(roster?.crew_members_json) ? roster.crew_members_json as unknown[] : []),
          { user_id: gate.userId, staff_name: gate.displayActorName, role: gate.ctx.workspaceRole || "FNB_BRANCH_MANAGER", checked_in_at: new Date().toISOString() },
        ];
        if (roster?.id) {
          const bumped = await db.from("shift_crew_rosters").update({
            crew_members_json: nextMembers,
            max_crew_seats: maxSeats + 1,
            updated_at: new Date().toISOString(),
          }).eq("id", text(roster.id));
          if (bumped.error) return result({ ok: false }, bumped.error.message || "เปิดที่นั่งผู้จัดการสำหรับงานย้อนหลังไม่สำเร็จ");
        } else {
          const inserted = await db.from("shift_crew_rosters").insert({
            branch_code: input.branchCode,
            work_date: workDate,
            shift_slot: input.shiftSlot,
            max_crew_seats: maxSeats + 1,
            crew_members_json: nextMembers,
          });
          if (inserted.error) return result({ ok: false }, inserted.error.message || "เปิดที่นั่งผู้จัดการสำหรับงานย้อนหลังไม่สำเร็จ");
        }
      } else {
        return result({ ok: false }, "กะนี้ครบจำนวนคนแล้ว กรุณาแจ้งผู้จัดการสาขา");
      }
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "เข้าโหมดลงข้อมูลย้อนหลังไม่สำเร็จ");
  }
}

export async function reviewLateShiftBackfillAckAction(input: { closingId: string; decision: "ACK" | "RETURN"; note?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["all_branch_analytics", "store_portal", "master_items_bom"]);
    if (!isFnbExecutive(ctx)) return result({ ok: false }, "เฉพาะพี่มะเส็งกดรับทราบการส่งข้อมูลย้อนหลังได้");
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("shift_closings").select("id,is_late_backfill,late_exec_ack_status").eq("id", input.closingId).limit(1);
    const row = asRows(listed.data)[0];
    if (!row) return result({ ok: false }, "ไม่พบรายการปิดกะย้อนหลัง");
    const nowIso = new Date().toISOString();
    if (input.decision === "RETURN") {
      const saved = await db.from("shift_closings").update({
        late_exec_ack_status: "EXEC_RETURNED",
        verification_status: "RETURNED_FOR_EDIT",
        checker_note: input.note?.trim() || "ผู้บริหารตีกลับให้ตรวจสอบแก้ไขข้อมูลย้อนหลัง",
        late_exec_ack_by_user_id: ctx.userId,
        late_exec_ack_by_name: ctx.displayActorName,
        late_exec_ack_at: nowIso,
        late_exec_ack_note: input.note?.trim() || null,
      }).eq("id", input.closingId);
      if (saved.error) return result({ ok: false }, saved.error.message || "ตีกลับข้อมูลย้อนหลังไม่สำเร็จ");
    } else {
      const saved = await db.from("shift_closings").update({
        late_exec_ack_status: "EXEC_ACKNOWLEDGED",
        late_exec_ack_by_user_id: ctx.userId,
        late_exec_ack_by_name: ctx.displayActorName,
        late_exec_ack_at: nowIso,
        late_exec_ack_note: input.note?.trim() || "รับทราบการส่งข้อมูลย้อนหลัง",
      }).eq("id", input.closingId);
      if (saved.error) return result({ ok: false }, saved.error.message || "รับทราบข้อมูลย้อนหลังไม่สำเร็จ");
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกผลรับทราบข้อมูลย้อนหลังไม่สำเร็จ");
  }
}
