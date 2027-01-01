"use server";

import { revalidatePath } from "next/cache";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { isAdminRoleCode } from "@/lib/auth/module-access";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { asRows, num, text, todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { getUserAccessContext } from "@/lib/holding/workspace-access";
import { calendarEntryAppliesToBranch, expandIsoDateRange } from "@/lib/system/pure/thai-holiday-presets";
import type { UserAccessContext } from "@/types/holding";
import type {
  EnterpriseCalendarBranchOption,
  EnterpriseCalendarDay,
  EnterpriseCalendarScope,
  EnterpriseCompensationPolicy,
  EnterpriseOperatingMode,
} from "@/types/enterprise-calendar";

const SCOPES: EnterpriseCalendarScope[] = ["SUPTHAVEE", "LUCKY_CUP", "CHATORN"];
const POLICIES: EnterpriseCompensationPolicy[] = ["EXTRA_PAY", "COMP_OFF_ONLY", "EXTRA_PAY_OR_COMP_OFF"];
const MODES: EnterpriseOperatingMode[] = ["STORE_CLOSED", "CUSTOM_HOURS", "OPEN_HOLIDAY_RATE"];

function asScope(value: string): EnterpriseCalendarScope | null {
  return SCOPES.includes(value as EnterpriseCalendarScope) ? value as EnterpriseCalendarScope : null;
}

function asMode(value: unknown): EnterpriseOperatingMode {
  const mode = text(value);
  return MODES.includes(mode as EnterpriseOperatingMode) ? mode as EnterpriseOperatingMode : "STORE_CLOSED";
}

function asPolicy(value: unknown): EnterpriseCompensationPolicy {
  const raw = text(value);
  if (raw === "MULTIPLIER") return "EXTRA_PAY";
  if (raw === "COMP_OFF") return "COMP_OFF_ONLY";
  return POLICIES.includes(raw as EnterpriseCompensationPolicy) ? raw as EnterpriseCompensationPolicy : "EXTRA_PAY";
}

function codesOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : [];
}

function clockOrNull(value: unknown): string | null {
  const match = text(value).match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
}

function mapDay(row: Record<string, unknown>, scope: EnterpriseCalendarScope): EnterpriseCalendarDay {
  return {
    id: text(row.id) || `${scope}-${text(row.calendar_date).slice(0, 10)}`,
    scopeCode: scope,
    calendarDate: text(row.calendar_date).slice(0, 10),
    titleTh: text(row.title_th) || text(row.holiday_name_th),
    operatingMode: asMode(row.operating_mode || "OPEN_HOLIDAY_RATE"),
    branchCodes: codesOf(row.branch_codes),
    customOpenTime: clockOrNull(row.custom_open_time),
    customCloseTime: clockOrNull(row.custom_close_time),
    dailyWagePaidWhenClosed: row.daily_wage_paid_when_closed === true,
    compensationPolicy: asPolicy(row.compensation_policy),
    ftExtraPayMultiplier: num(row.ft_extra_pay_multiplier) || 1,
    ptPayMultiplier: num(row.pt_pay_multiplier) || 2,
    ptFlatBonusThb: num(row.pt_flat_bonus_thb),
    notes: text(row.notes),
    isActive: row.is_active !== false,
  };
}

function canRead(ctx: UserAccessContext, scope: EnterpriseCalendarScope): boolean {
  if (scope === "SUPTHAVEE") return ctx.isSuperAdmin || ctx.allowedWorkspaces.includes("supthavee") || isAdminRoleCode(ctx.roleCode);
  return ctx.isSuperAdmin || isFnbExecutive(ctx, scope) || ctx.allowedWorkspaces.includes("fnb");
}

function canManage(ctx: UserAccessContext, scope: EnterpriseCalendarScope): boolean {
  if (scope === "SUPTHAVEE") return ctx.isSuperAdmin || ctx.workspaceRole === "SUPTHAVEE_HR" || isAdminRoleCode(ctx.roleCode);
  return isFnbExecutive(ctx, scope) || ctx.workspaceRole === "FNB_HR" || ctx.workspaceRole === "FNB_HR_ACCOUNTANT" || ctx.workspaceRole === "FNB_BRANCH_MANAGER";
}

async function loadActor(): Promise<{ ok: true; ctx: UserAccessContext } | { ok: false; error: string }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { ok: false, error: owner.error };
  const ctx = await getUserAccessContext(owner.userId);
  if (!ctx) return { ok: false, error: "ไม่พบสิทธิ์ผู้ใช้" };
  return { ok: true, ctx };
}

function refreshCalendarPaths() {
  revalidatePath("/settings/company");
  revalidatePath("/finance/payroll");
  revalidatePath("/fnb/schedule");
  revalidatePath("/fnb/operations");
}

async function writeAudit(ctx: UserAccessContext, scope: EnterpriseCalendarScope, action: string, details: Record<string, unknown>) {
  await schemaAdmin().schema("holding").from("iam_hr_audit_logs").insert({
    workspace_key: scope === "SUPTHAVEE" ? "supthavee" : "fnb",
    action_type: action,
    actor_user_id: ctx.userId,
    actor_name: ctx.displayActorName,
    target_name: scope,
    details_json: details,
  });
}

async function syncWfmHoliday(scope: EnterpriseCalendarScope, date: string, titleTh: string, mode: EnterpriseOperatingMode, policy: EnterpriseCompensationPolicy, ft: number, pt: number, bonus: number, notes: string, branchCodes: string[], userId: string) {
  if (scope !== "LUCKY_CUP" && scope !== "CHATORN") return;
  const db = schemaAdmin().schema("fnb");
  if (mode === "OPEN_HOLIDAY_RATE") {
    const saved = await db.from("wfm_brand_holidays").upsert({
      brand_code: scope,
      holiday_date: date,
      holiday_name_th: titleTh,
      compensation_policy: policy,
      ft_extra_pay_multiplier: ft,
      pt_pay_multiplier: pt,
      pt_flat_bonus_thb: bonus,
      notes,
      is_active: true,
      created_by: userId,
    }, { onConflict: "brand_code,holiday_date" });
    if (saved.error) throw new Error(saved.error.message || "ซิงก์วันนักขัตฤกษ์ไม่สำเร็จ");
    return;
  }
  if (branchCodes.length === 0) {
    const removed = await db.from("wfm_brand_holidays").delete().eq("brand_code", scope).eq("holiday_date", date);
    if (removed.error) throw new Error(removed.error.message || "ลบวันนักขัตฤกษ์เดิมไม่สำเร็จ");
  }
}

export async function listEnterpriseCalendarYearAction(input: { scope: EnterpriseCalendarScope; year: number }): Promise<{
  ok: boolean;
  days: EnterpriseCalendarDay[];
  branches: EnterpriseCalendarBranchOption[];
  canEdit: boolean;
  canCopyCrossScope: boolean;
  copyableScopes: EnterpriseCalendarScope[];
  error?: string;
}> {
  const empty = { ok: false, days: [] as EnterpriseCalendarDay[], branches: [] as EnterpriseCalendarBranchOption[], canEdit: false, canCopyCrossScope: false, copyableScopes: [] as EnterpriseCalendarScope[] };
  try {
    const actor = await loadActor();
    if (!actor.ok) return { ...empty, error: actor.error };
    const scope = asScope(input.scope);
    if (!scope) return { ...empty, error: "ขอบเขตปฏิทินไม่ถูกต้อง" };
    if (!canRead(actor.ctx, scope)) return { ...empty, error: "ไม่มีสิทธิ์ดูปฏิทินนี้" };
    const year = Math.round(input.year);
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    const listed = await schemaAdmin().schema("holding").from("enterprise_calendar_days")
      .select("id,scope_code,calendar_date,title_th,operating_mode,branch_codes,custom_open_time,custom_close_time,daily_wage_paid_when_closed,compensation_policy,ft_extra_pay_multiplier,pt_pay_multiplier,pt_flat_bonus_thb,notes,is_active")
      .eq("scope_code", scope)
      .eq("is_active", true)
      .gte("calendar_date", start)
      .lte("calendar_date", end)
      .order("calendar_date", { ascending: true })
      .limit(400);
    let days = listed.error ? [] : asRows(listed.data).map((row) => mapDay(row, scope));
    if (days.length === 0 && (scope === "LUCKY_CUP" || scope === "CHATORN")) {
      const fallback = await schemaAdmin().schema("fnb").from("wfm_brand_holidays")
        .select("id,brand_code,holiday_date,holiday_name_th,compensation_policy,ft_extra_pay_multiplier,pt_pay_multiplier,pt_flat_bonus_thb,is_active,notes")
        .eq("brand_code", scope)
        .gte("holiday_date", start)
        .lte("holiday_date", end)
        .order("holiday_date", { ascending: true })
        .limit(400);
      days = asRows(fallback.data).filter((row) => row.is_active !== false).map((row) => mapDay({
        ...row,
        calendar_date: row.holiday_date,
        title_th: row.holiday_name_th,
        operating_mode: "OPEN_HOLIDAY_RATE",
        branch_codes: [],
        daily_wage_paid_when_closed: false,
      }, scope));
    }
    let branches: EnterpriseCalendarBranchOption[] = [];
    if (scope === "LUCKY_CUP" || scope === "CHATORN") {
      const branchListed = await schemaAdmin().schema("fnb").from("branches").select("branch_code,branch_name_th,branch_status,is_active").eq("brand_code", scope).limit(40);
      branches = asRows(branchListed.data)
        .filter((row) => row.is_active !== false && text(row.branch_status) !== "INACTIVE")
        .map((row) => ({ code: text(row.branch_code), name: text(row.branch_name_th) || text(row.branch_code) }));
    }
    const copyableScopes = SCOPES.filter((item) => item !== scope && canRead(actor.ctx, item));
    return {
      ok: true,
      days,
      branches,
      canEdit: canManage(actor.ctx, scope),
      canCopyCrossScope: canManage(actor.ctx, scope) && copyableScopes.length > 0,
      copyableScopes,
    };
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : "อ่านปฏิทินไม่สำเร็จ" };
  }
}

export async function upsertEnterpriseCalendarRangeAction(input: {
  scope: EnterpriseCalendarScope;
  startDate: string;
  endDate?: string;
  titleTh: string;
  operatingMode: EnterpriseOperatingMode;
  branchCodes?: string[];
  customOpenTime?: string | null;
  customCloseTime?: string | null;
  dailyWagePaidWhenClosed?: boolean;
  compensationPolicy?: EnterpriseCompensationPolicy;
  ftExtraPayMultiplier?: number;
  ptPayMultiplier?: number;
  ptFlatBonusThb?: number;
  notes?: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const actor = await loadActor();
    if (!actor.ok) return { ok: false, error: actor.error };
    const scope = asScope(input.scope);
    if (!scope) return { ok: false, error: "ขอบเขตปฏิทินไม่ถูกต้อง" };
    if (!canManage(actor.ctx, scope)) return { ok: false, error: "ไม่มีสิทธิ์แก้ไขปฏิทินนี้" };
    const titleTh = text(input.titleTh);
    if (!titleTh) return { ok: false, error: "ระบุชื่อวันหยุดหรือโอกาสพิเศษ" };
    let mode = asMode(input.operatingMode);
    if (scope === "SUPTHAVEE" && mode === "OPEN_HOLIDAY_RATE") mode = "STORE_CLOSED";
    const dates = expandIsoDateRange(input.startDate, input.endDate || input.startDate, 31);
    if (dates.length === 0) return { ok: false, error: "ช่วงวันที่ไม่ถูกต้อง หรือยาวเกิน 31 วัน" };
    const policy = asPolicy(input.compensationPolicy);
    const branchCodes = (input.branchCodes ?? []).map((item) => text(item)).filter(Boolean);
    const rows = dates.map((date) => ({
      scope_code: scope,
      calendar_date: date,
      title_th: titleTh,
      operating_mode: mode,
      branch_codes: branchCodes,
      custom_open_time: mode === "CUSTOM_HOURS" ? clockOrNull(input.customOpenTime) || "09:00" : null,
      custom_close_time: mode === "CUSTOM_HOURS" ? clockOrNull(input.customCloseTime) || "16:00" : null,
      daily_wage_paid_when_closed: mode === "STORE_CLOSED" && input.dailyWagePaidWhenClosed === true,
      compensation_policy: policy,
      ft_extra_pay_multiplier: num(input.ftExtraPayMultiplier) || 1,
      pt_pay_multiplier: num(input.ptPayMultiplier) || 2,
      pt_flat_bonus_thb: num(input.ptFlatBonusThb),
      notes: text(input.notes),
      is_active: true,
      created_by: actor.ctx.userId,
      updated_at: new Date().toISOString(),
    }));
    const saved = await schemaAdmin().schema("holding").from("enterprise_calendar_days").upsert(rows, { onConflict: "scope_code,calendar_date" });
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกปฏิทินไม่สำเร็จ" };
    for (const date of dates) {
      await syncWfmHoliday(scope, date, titleTh, mode, policy, num(input.ftExtraPayMultiplier) || 1, num(input.ptPayMultiplier) || 2, num(input.ptFlatBonusThb), text(input.notes), branchCodes, actor.ctx.userId);
    }
    await writeAudit(actor.ctx, scope, "ENTERPRISE_CALENDAR_UPSERT", {
      dates,
      titleTh,
      operatingMode: mode,
      branchCodes,
      dailyWagePaidWhenClosed: mode === "STORE_CLOSED" && input.dailyWagePaidWhenClosed === true,
    });
    refreshCalendarPaths();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "บันทึกปฏิทินไม่สำเร็จ" };
  }
}

export async function deleteEnterpriseCalendarDateAction(input: { scope: EnterpriseCalendarScope; calendarDate: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const actor = await loadActor();
    if (!actor.ok) return { ok: false, error: actor.error };
    const scope = asScope(input.scope);
    if (!scope) return { ok: false, error: "ขอบเขตปฏิทินไม่ถูกต้อง" };
    if (!canManage(actor.ctx, scope)) return { ok: false, error: "ไม่มีสิทธิ์แก้ไขปฏิทินนี้" };
    const date = text(input.calendarDate).slice(0, 10);
    const removed = await schemaAdmin().schema("holding").from("enterprise_calendar_days").delete().eq("scope_code", scope).eq("calendar_date", date);
    if (removed.error) return { ok: false, error: removed.error.message || "ลบวันในปฏิทินไม่สำเร็จ" };
    if (scope === "LUCKY_CUP" || scope === "CHATORN") {
      await schemaAdmin().schema("fnb").from("wfm_brand_holidays").delete().eq("brand_code", scope).eq("holiday_date", date);
    }
    await writeAudit(actor.ctx, scope, "ENTERPRISE_CALENDAR_DELETE", { calendarDate: date });
    refreshCalendarPaths();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "ลบวันในปฏิทินไม่สำเร็จ" };
  }
}

export async function importThaiHolidayPresetsAction(input: {
  scope: EnterpriseCalendarScope;
  year: number;
  items: { date: string; titleTh: string }[];
  operatingMode: EnterpriseOperatingMode;
  dailyWagePaidWhenClosed?: boolean;
  ptPayMultiplier?: number;
  ftExtraPayMultiplier?: number;
  overwriteExisting?: boolean;
}): Promise<{ ok: boolean; imported: number; skipped: number; error?: string }> {
  try {
    const actor = await loadActor();
    if (!actor.ok) return { ok: false, imported: 0, skipped: 0, error: actor.error };
    const scope = asScope(input.scope);
    if (!scope) return { ok: false, imported: 0, skipped: 0, error: "ขอบเขตปฏิทินไม่ถูกต้อง" };
    if (!canManage(actor.ctx, scope)) return { ok: false, imported: 0, skipped: 0, error: "ไม่มีสิทธิ์แก้ไขปฏิทินนี้" };
    let mode = asMode(input.operatingMode);
    if (scope === "SUPTHAVEE" && mode === "OPEN_HOLIDAY_RATE") mode = "STORE_CLOSED";
    const year = Math.round(input.year);
    const existing = await schemaAdmin().schema("holding").from("enterprise_calendar_days").select("calendar_date").eq("scope_code", scope).gte("calendar_date", `${year}-01-01`).lte("calendar_date", `${year}-12-31`).limit(400);
    const taken = new Set(asRows(existing.data).map((row) => text(row.calendar_date).slice(0, 10)));
    let imported = 0;
    let skipped = 0;
    for (const item of input.items) {
      const date = text(item.date).slice(0, 10);
      if (!date.startsWith(String(year))) {
        skipped += 1;
        continue;
      }
      if (taken.has(date) && input.overwriteExisting !== true) {
        skipped += 1;
        continue;
      }
      const saved = await upsertEnterpriseCalendarRangeAction({
        scope,
        startDate: date,
        endDate: date,
        titleTh: text(item.titleTh) || "วันหยุด",
        operatingMode: mode,
        dailyWagePaidWhenClosed: input.dailyWagePaidWhenClosed,
        ftExtraPayMultiplier: input.ftExtraPayMultiplier,
        ptPayMultiplier: input.ptPayMultiplier,
      });
      if (!saved.ok) return { ok: false, imported, skipped, error: saved.error };
      imported += 1;
    }
    await writeAudit(actor.ctx, scope, "ENTERPRISE_CALENDAR_IMPORT_PRESETS", { year, imported, skipped, operatingMode: mode });
    refreshCalendarPaths();
    return { ok: true, imported, skipped };
  } catch (error) {
    return { ok: false, imported: 0, skipped: 0, error: error instanceof Error ? error.message : "นำเข้าวันหยุดมาตรฐานไม่สำเร็จ" };
  }
}

export async function copyEnterpriseCalendarYearAction(input: {
  fromScope: EnterpriseCalendarScope;
  toScope: EnterpriseCalendarScope;
  year: number;
  overrideOperatingMode?: EnterpriseOperatingMode;
  overwriteExisting?: boolean;
}): Promise<{ ok: boolean; copied: number; skipped: number; error?: string }> {
  try {
    const actor = await loadActor();
    if (!actor.ok) return { ok: false, copied: 0, skipped: 0, error: actor.error };
    const fromScope = asScope(input.fromScope);
    const toScope = asScope(input.toScope);
    if (!fromScope || !toScope) return { ok: false, copied: 0, skipped: 0, error: "ขอบเขตปฏิทินไม่ถูกต้อง" };
    if (!canRead(actor.ctx, fromScope)) return { ok: false, copied: 0, skipped: 0, error: "ไม่มีสิทธิ์อ่านปฏิทินต้นทาง" };
    if (!canManage(actor.ctx, toScope)) return { ok: false, copied: 0, skipped: 0, error: "ไม่มีสิทธิ์แก้ไขปฏิทินปลายทาง" };
    const source = await listEnterpriseCalendarYearAction({ scope: fromScope, year: input.year });
    if (!source.ok) return { ok: false, copied: 0, skipped: 0, error: source.error };
    const existing = await listEnterpriseCalendarYearAction({ scope: toScope, year: input.year });
    const taken = new Set(existing.days.map((day) => day.calendarDate));
    let copied = 0;
    let skipped = 0;
    for (const day of source.days) {
      if (taken.has(day.calendarDate) && input.overwriteExisting !== true) {
        skipped += 1;
        continue;
      }
      let mode = input.overrideOperatingMode ? asMode(input.overrideOperatingMode) : day.operatingMode;
      if (toScope === "SUPTHAVEE" && mode === "OPEN_HOLIDAY_RATE") mode = "STORE_CLOSED";
      const saved = await upsertEnterpriseCalendarRangeAction({
        scope: toScope,
        startDate: day.calendarDate,
        endDate: day.calendarDate,
        titleTh: day.titleTh,
        operatingMode: mode,
        branchCodes: [],
        customOpenTime: day.customOpenTime,
        customCloseTime: day.customCloseTime,
        dailyWagePaidWhenClosed: toScope === "LUCKY_CUP" || toScope === "CHATORN" ? false : day.dailyWagePaidWhenClosed,
        compensationPolicy: day.compensationPolicy,
        ftExtraPayMultiplier: day.ftExtraPayMultiplier,
        ptPayMultiplier: day.ptPayMultiplier,
        ptFlatBonusThb: day.ptFlatBonusThb,
        notes: day.notes,
      });
      if (!saved.ok) return { ok: false, copied, skipped, error: saved.error };
      copied += 1;
    }
    await writeAudit(actor.ctx, toScope, "ENTERPRISE_CALENDAR_COPY_YEAR", { fromScope, year: input.year, copied, skipped });
    refreshCalendarPaths();
    return { ok: true, copied, skipped };
  } catch (error) {
    return { ok: false, copied: 0, skipped: 0, error: error instanceof Error ? error.message : "คัดลอกปฏิทินไม่สำเร็จ" };
  }
}

export async function getTodayBranchCalendarStatusAction(input: { scope: EnterpriseCalendarScope; branchCode?: string; workDate?: string }): Promise<{
  closed: boolean;
  customHours: boolean;
  titleTh: string;
  openTime: string | null;
  closeTime: string | null;
} | null> {
  try {
    const actor = await loadActor();
    if (!actor.ok) return null;
    const scope = asScope(input.scope);
    if (!scope || !canRead(actor.ctx, scope)) return null;
    const workDate = (input.workDate || todayBangkok()).slice(0, 10);
    const listed = await schemaAdmin().schema("holding").from("enterprise_calendar_days")
      .select("title_th,operating_mode,branch_codes,custom_open_time,custom_close_time,is_active")
      .eq("scope_code", scope)
      .eq("calendar_date", workDate)
      .eq("is_active", true)
      .limit(5);
    if (listed.error) return null;
    const row = asRows(listed.data).find((item) => calendarEntryAppliesToBranch({ branchCodes: codesOf(item.branch_codes), isActive: item.is_active !== false }, input.branchCode));
    if (!row) return null;
    const mode = asMode(row.operating_mode);
    return {
      closed: mode === "STORE_CLOSED",
      customHours: mode === "CUSTOM_HOURS",
      titleTh: text(row.title_th),
      openTime: clockOrNull(row.custom_open_time),
      closeTime: clockOrNull(row.custom_close_time),
    };
  } catch {
    return null;
  }
}
