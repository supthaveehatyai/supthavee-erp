"use server";

import { revalidatePath } from "next/cache";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { monthWindow } from "@/lib/fnb/wfm-calculator";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { createClient } from "@/lib/supabase/server-admin";
import { requireSessionUserId } from "@/lib/auth/current-user";
import {
  pushFnbWfmText,
  readFnbLineQuota,
  sendFnbCampaignFlex,
  wfmDecisionNotice,
  wfmRequestNotice,
} from "@/lib/line/fnb-wfm-line";
import type { FnbBrandCode } from "@/types/fnb";
import type { UserAccessContext } from "@/types/holding";
import {
  wfmChannelCode,
  wfmRequestLabel,
  type WfmBrandHoliday,
  type WfmBrandPolicy,
  type WfmLineGroup,
  type WfmLineQuota,
  type WfmMarketingCampaign,
  type WfmMonthlyRoster,
  type WfmMyScheduleWorkspace,
  type WfmPromoAlert,
  type WfmRosterAssignment,
  type WfmRosterEmployee,
  type WfmScheduleWorkspace,
  type WfmShiftRequest,
  type WfmShiftTemplate,
} from "@/types/fnb-wfm";

type Ok = { ok: true; error?: undefined; warning?: string; requestNo?: string };
type Err = { ok: false; error: string };

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
}

function day(value: unknown): string {
  return text(value).slice(0, 10);
}

function clock(value: unknown): string {
  return text(value).slice(0, 8);
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : [];
}

function brandOf(value: string): FnbBrandCode {
  return value === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
}

function fail(error: unknown, fallback: string): Err {
  if (isRedirectError(error)) throw error;
  return { ok: false, error: error instanceof Error ? error.message : fallback };
}

function rpcOk(data: unknown, error: { message?: string } | null, fallback: string): { ok: boolean; error: string | null; body: Record<string, unknown> } {
  if (error) return { ok: false, error: error.message || fallback, body: {} };
  const body = Array.isArray(data)
    ? (data[0] && typeof data[0] === "object" ? data[0] as Record<string, unknown> : {})
    : (data && typeof data === "object" ? data as Record<string, unknown> : {});
  if (body.ok === false) return { ok: false, error: text(body.error) || fallback, body };
  return { ok: true, error: null, body };
}

function mapEmployee(row: Record<string, unknown>, setting: Record<string, unknown> | undefined): WfmRosterEmployee {
  return {
    id: text(row.id),
    username: text(row.username),
    nickname: text(row.nickname),
    full_name: text(row.full_name_th),
    employment_type: text(row.employment_type) || "FULL_TIME_MONTHLY",
    status: text(row.employment_status),
    branch_codes: asList(row.allowed_branch_codes),
    primary_branch_code: text(row.primary_branch_code),
    user_id: text(row.user_id) || null,
    is_rostered: setting ? setting.is_rostered !== false : true,
    can_manage_schedule: setting?.can_manage_schedule === true,
    can_approve_requests: setting?.can_approve_requests === true,
    badge_color_hex: text(setting?.badge_color_hex) || null,
    comp_off_balance: num(setting?.comp_off_balance),
  };
}

function mapTemplate(row: Record<string, unknown>): WfmShiftTemplate {
  return {
    id: text(row.id),
    branch_code: text(row.branch_code),
    shift_code: text(row.shift_code),
    shift_name_th: text(row.shift_name_th),
    start_time: clock(row.start_time),
    end_time: clock(row.end_time),
    break_minutes: num(row.break_minutes),
    normal_slot_count: num(row.normal_slot_count),
    max_promo_slot_count: num(row.max_promo_slot_count),
    is_special_only: row.is_special_only === true,
    badge_color: text(row.badge_color) || null,
    sort_order: num(row.sort_order),
    is_active: row.is_active !== false,
  };
}

function mapHoliday(row: Record<string, unknown>): WfmBrandHoliday {
  return {
    id: text(row.id),
    brand_code: text(row.brand_code),
    holiday_date: day(row.holiday_date),
    holiday_name_th: text(row.holiday_name_th),
    compensation_policy: text(row.compensation_policy) || "MULTIPLIER",
    ft_extra_pay_multiplier: num(row.ft_extra_pay_multiplier),
    pt_pay_multiplier: num(row.pt_pay_multiplier),
    pt_flat_bonus_thb: num(row.pt_flat_bonus_thb),
    is_active: row.is_active !== false,
    notes: text(row.notes),
  };
}

function mapCampaign(row: Record<string, unknown>): WfmMarketingCampaign {
  return {
    id: text(row.id),
    brand_code: text(row.brand_code),
    branch_codes: asList(row.branch_codes),
    campaign_title: text(row.campaign_title),
    campaign_type: text(row.campaign_type) || "PROMO",
    start_date: day(row.start_date),
    end_date: day(row.end_date),
    banner_color: text(row.banner_color) || "#F59E0B",
    staff_prep_note: text(row.staff_prep_note),
    alert_days_before: num(row.alert_days_before) || 3,
    requires_extra_staff: row.requires_extra_staff === true,
    poster_image_url: text(row.poster_image_url) || null,
    poster_storage_path: text(row.poster_storage_path) || null,
    customer_line_message: text(row.customer_line_message),
    line_channel_code: text(row.line_channel_code),
    line_broadcast_status: text(row.line_broadcast_status),
    line_broadcast_sent_at: text(row.line_broadcast_sent_at) || null,
    is_active: row.is_active !== false,
  };
}

function mapRoster(row: Record<string, unknown>): WfmMonthlyRoster {
  return {
    id: text(row.id),
    brand_code: text(row.brand_code),
    branch_code: text(row.branch_code),
    roster_year: num(row.roster_year),
    roster_month: num(row.roster_month),
    status: text(row.status) || "DRAFT",
    extra_slots_enabled_dates: asList(row.extra_slots_enabled_dates).map(day),
    approval_note: text(row.approval_note),
  };
}

function mapAssignment(row: Record<string, unknown>): WfmRosterAssignment {
  return {
    id: text(row.id),
    roster_id: text(row.roster_id),
    branch_code: text(row.branch_code),
    work_date: day(row.work_date),
    shift_code: text(row.shift_code),
    slot_no: num(row.slot_no),
    start_time: clock(row.start_time),
    end_time: clock(row.end_time),
    break_minutes: num(row.break_minutes),
    shift_weight: num(row.shift_weight) || 1,
    planned_employee_id: text(row.planned_employee_id) || null,
    actual_employee_id: text(row.actual_employee_id) || null,
    assignment_status: text(row.assignment_status) || "PLANNED",
    note: text(row.note),
  };
}

function mapRequest(row: Record<string, unknown>): WfmShiftRequest {
  return {
    id: text(row.id),
    request_no: text(row.request_no),
    brand_code: text(row.brand_code),
    branch_code: text(row.branch_code),
    request_type: text(row.request_type),
    requester_employee_id: text(row.requester_employee_id),
    source_assignment_id: text(row.source_assignment_id) || null,
    target_date: day(row.target_date),
    target_end_date: text(row.target_end_date) ? day(row.target_end_date) : null,
    source_shift_code: text(row.source_shift_code) || null,
    swap_with_employee_id: text(row.swap_with_employee_id) || null,
    swap_target_assignment_id: text(row.swap_target_assignment_id) || null,
    leave_days_count: num(row.leave_days_count),
    reason: text(row.reason),
    status: text(row.status),
    reviewed_by_name: text(row.reviewed_by_name),
    review_note: text(row.review_note),
    reviewed_at: text(row.reviewed_at) || null,
  };
}

function mapPolicy(row: Record<string, unknown> | null): WfmBrandPolicy | null {
  if (!row) return null;
  return {
    brand_code: text(row.brand_code),
    brand_display_name: text(row.brand_display_name),
    payroll_cutoff_day: num(row.payroll_cutoff_day),
    weekly_rest_days: num(row.weekly_rest_days) || 1,
    min_rest_hours_warning: num(row.min_rest_hours_warning) || 9,
    late_grace_minutes: num(row.late_grace_minutes),
    promo_alert_days_before: num(row.promo_alert_days_before) || 3,
    line_notify_target_id: text(row.line_notify_target_id) || null,
    line_notify_target_label: text(row.line_notify_target_label) || null,
  };
}

async function gate(): Promise<UserAccessContext> {
  const session = await requireSessionUserId();
  if (!session.ok) throw new Error(session.error);
  return requireAnyFnbModule(["store_portal", "sop_shift_settings", "people_payroll"]);
}

function lockedBrand(ctx: UserAccessContext, requested: string): FnbBrandCode {
  if (!ctx.isSuperAdmin) return ctx.assignedBrandCode === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  return brandOf(requested);
}

async function loadPeople(brand: FnbBrandCode): Promise<{ employees: WfmRosterEmployee[]; error: string | null }> {
  const [listed, settings] = await Promise.all([
    schemaAdmin().schema("fnb").from("employees").select("id, emp_code, user_id, full_name_th, nickname, username, brand_code, primary_branch_code, allowed_branch_codes, employment_type, employment_status").eq("brand_code", brand).eq("employment_status", "ACTIVE"),
    schemaAdmin().schema("fnb").from("wfm_employee_settings").select("employee_id, is_rostered, can_manage_schedule, can_approve_requests, badge_color_hex, comp_off_balance, sort_order, notes"),
  ]);
  if (listed.error) return { employees: [], error: listed.error.message || "อ่านทะเบียนพนักงานไม่สำเร็จ" };
  const settingRows = rows(settings.data);
  const employees = rows(listed.data).map((row) => mapEmployee(row, settingRows.find((item) => text(item.employee_id) === text(row.id))));
  return { employees, error: settings.error?.message ?? null };
}

function actorFlags(ctx: UserAccessContext, employees: WfmRosterEmployee[]): { actorEmployeeId: string | null; canManage: boolean; canApprove: boolean } {
  const mine = employees.find((item) => item.user_id === ctx.userId) ?? null;
  return {
    actorEmployeeId: mine?.id ?? null,
    canManage: ctx.isSuperAdmin || mine?.can_manage_schedule === true,
    canApprove: ctx.isSuperAdmin || mine?.can_approve_requests === true || mine?.can_manage_schedule === true,
  };
}

async function requireManager(ctx: UserAccessContext, brand: FnbBrandCode): Promise<{ ok: true; employees: WfmRosterEmployee[] } | Err> {
  const loaded = await loadPeople(brand);
  if (loaded.error && loaded.employees.length === 0) return { ok: false, error: loaded.error };
  const flags = actorFlags(ctx, loaded.employees);
  if (!flags.canManage) return { ok: false, error: "บัญชีนี้จัดตารางกะไม่ได้" };
  return { ok: true, employees: loaded.employees };
}

function employeeLabel(employees: WfmRosterEmployee[], id: string | null): string {
  const row = employees.find((item) => item.id === id);
  if (!row) return "-";
  return `${row.nickname} · ${row.full_name}`;
}

function approveUrl(brand: FnbBrandCode): string {
  const host = text(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL);
  const origin = host ? (host.startsWith("http") ? host : `https://${host}`) : "";
  const path = `/fnb/schedule?brand=${brand}&tab=requests`;
  return origin ? `${origin.replace(/\/$/, "")}${path}` : path;
}

function refresh() {
  revalidatePath("/fnb/schedule");
  revalidatePath("/liff/luckycup");
  revalidatePath("/liff/chatorn");
}

async function lineTarget(brand: FnbBrandCode): Promise<{ id: string; label: string }> {
  const listed = await schemaAdmin().schema("fnb").from("wfm_brand_policies").select("line_notify_target_id, line_notify_target_label").eq("brand_code", brand).maybeSingle();
  const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
  return { id: text(row?.line_notify_target_id), label: text(row?.line_notify_target_label) };
}

export async function getFnbScheduleWorkspaceAction(input: {
  brand: string;
  year: number;
  month: number;
  branchCode?: string;
}): Promise<{ data: WfmScheduleWorkspace | null; error: string | null }> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const year = input.year;
    const month = input.month;
    const window = monthWindow(year, month);
    const [people, branches, templates, holidays, campaigns, rosters, assignments, requests, policy, groups] = await Promise.all([
      loadPeople(brand),
      schemaAdmin().schema("fnb").from("branches").select("branch_code, branch_name_th, brand_code, branch_status").eq("brand_code", brand).neq("branch_status", "INACTIVE").order("sort_order", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_shift_templates").select("id, branch_code, shift_code, shift_name_th, start_time, end_time, break_minutes, normal_slot_count, max_promo_slot_count, is_special_only, badge_color, sort_order, is_active").eq("is_active", true).order("sort_order", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_brand_holidays").select("id, brand_code, holiday_date, holiday_name_th, compensation_policy, ft_extra_pay_multiplier, pt_pay_multiplier, pt_flat_bonus_thb, is_active, notes").eq("brand_code", brand).order("holiday_date", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").select("id, brand_code, branch_codes, campaign_title, campaign_type, start_date, end_date, banner_color, staff_prep_note, alert_days_before, requires_extra_staff, poster_image_url, poster_storage_path, customer_line_message, line_channel_code, line_broadcast_status, line_broadcast_sent_at, is_active").eq("brand_code", brand).order("start_date", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_monthly_rosters").select("id, brand_code, branch_code, roster_year, roster_month, status, extra_slots_enabled_dates, approval_note").eq("brand_code", brand).eq("roster_year", year).eq("roster_month", month),
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, roster_id, branch_code, work_date, shift_code, slot_no, start_time, end_time, break_minutes, shift_weight, planned_employee_id, actual_employee_id, assignment_status, note").gte("work_date", window.gridStart).lte("work_date", window.gridEnd),
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, brand_code, branch_code, request_type, requester_employee_id, source_assignment_id, target_date, target_end_date, source_shift_code, swap_with_employee_id, swap_target_assignment_id, leave_days_count, reason, status, reviewed_by_name, review_note, reviewed_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(300),
      schemaAdmin().schema("fnb").from("wfm_brand_policies").select("brand_code, brand_display_name, payroll_cutoff_day, weekly_rest_days, min_rest_hours_warning, late_grace_minutes, promo_alert_days_before, line_notify_target_id, line_notify_target_label").eq("brand_code", brand).maybeSingle(),
      (createClient() as unknown as {
        from: (table: "line_known_groups") => {
          select: (columns: string) => {
            order: (column: string, options?: { ascending?: boolean }) => {
              limit: (count: number) => Promise<{ data: unknown; error: { message?: string } | null }>;
            };
          };
        };
      }).from("line_known_groups").select("group_id, group_name").order("group_name", { ascending: true }).limit(80),
    ]);
    const firstError = people.error || branches.error?.message || templates.error?.message || holidays.error?.message || campaigns.error?.message || rosters.error?.message || assignments.error?.message || requests.error?.message || policy.error?.message;
    if (firstError && people.employees.length === 0 && rows(branches.data).length === 0) {
      return { data: null, error: firstError };
    }
    const branchRows = rows(branches.data).map((row) => ({ code: text(row.branch_code), name: text(row.branch_name_th) }));
    const branchCode = branchRows.some((item) => item.code === input.branchCode) ? text(input.branchCode) : branchRows[0]?.code ?? "";
    const codes = new Set(branchRows.map((item) => item.code));
    const flags = actorFlags(ctx, people.employees);
    const requestRows = rows(requests.data).map(mapRequest).filter((row) => {
      const end = row.target_end_date || row.target_date;
      return end >= window.monthStart && row.target_date <= window.monthEnd;
    });
    const lineGroups: WfmLineGroup[] = rows(groups.data).map((row) => ({ group_id: text(row.group_id), group_name: text(row.group_name) || text(row.group_id) }));
    return {
      data: {
        brand,
        year,
        month,
        branchCode,
        branches: branchRows,
        employees: people.employees,
        templates: rows(templates.data).map(mapTemplate).filter((row) => codes.has(row.branch_code)),
        holidays: rows(holidays.data).map(mapHoliday),
        campaigns: rows(campaigns.data).map(mapCampaign),
        rosters: rows(rosters.data).map(mapRoster),
        assignments: rows(assignments.data).map(mapAssignment).filter((row) => codes.has(row.branch_code)),
        requests: requestRows,
        lineGroups,
        policy: mapPolicy(policy.data && typeof policy.data === "object" ? policy.data as Record<string, unknown> : null),
        actorEmployeeId: flags.actorEmployeeId,
        canManage: flags.canManage,
        canApprove: flags.canApprove,
        pendingCount: requestRows.filter((row) => !["APPROVED", "REJECTED", "CANCELLED"].includes(row.status.toUpperCase())).length,
      },
      error: firstError ?? null,
    };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "อ่านตารางกะไม่สำเร็จ" };
  }
}

export async function upsertWfmRosterSlotAction(input: {
  brand: string;
  branchCode: string;
  workDate: string;
  shiftCode: string;
  slotNo: number;
  employeeId: string | null;
  startTime: string;
  endTime: string;
  note?: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (input.employeeId && !access.employees.some((item) => item.id === input.employeeId && item.status === "ACTIVE" && item.is_rostered)) {
      return { ok: false, error: "เลือกได้เฉพาะพนักงานที่เปิดแสดงในตารางกะของแบรนด์นี้" };
    }
    if (!input.employeeId) {
      const existing = await schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, assignment_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_code", input.shiftCode).eq("slot_no", input.slotNo).maybeSingle();
      const row = existing.data && typeof existing.data === "object" ? existing.data as Record<string, unknown> : null;
      if (!row) return { ok: true };
      if (text(row.assignment_status).toUpperCase() === "ON_LEAVE") return { ok: false, error: "ช่องนี้อยู่ระหว่างลา ต้องจัดคนแทนจากรายชื่อพนักงาน" };
      const removed = await schemaAdmin().schema("fnb").from("wfm_roster_assignments").delete().eq("id", text(row.id));
      if (removed.error) return { ok: false, error: removed.error.message || "ล้างช่องกะไม่สำเร็จ" };
      refresh();
      return { ok: true };
    }
    const saved = await callFnbRpc("upsert_wfm_roster_slot", {
      p_actor_id: ctx.userId,
      p_branch_code: input.branchCode,
      p_work_date: input.workDate,
      p_shift_code: input.shiftCode,
      p_slot_no: input.slotNo,
      p_employee_id: input.employeeId,
      p_start_time: input.startTime,
      p_end_time: input.endTime,
      p_shift_weight: 1,
      p_note: input.note ?? "",
    });
    const parsed = rpcOk(saved.data, saved.error, "บันทึกช่องกะไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "บันทึกช่องกะไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกช่องกะไม่สำเร็จ");
  }
}

export async function copyWfmWeekPatternAction(input: {
  brand: string;
  branchCode: string;
  year: number;
  month: number;
  sourceMonday: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const window = monthWindow(input.year, input.month);
    const targets = window.weeks.map((week) => week.monday).filter((monday) => monday !== input.sourceMonday.slice(0, 10));
    const saved = await callFnbRpc("copy_wfm_week_pattern", {
      p_actor_id: ctx.userId,
      p_branch_code: input.branchCode,
      p_source_monday: input.sourceMonday,
      p_target_mondays: targets,
      p_overwrite_existing: true,
    });
    const parsed = rpcOk(saved.data, saved.error, "คัดลอกแพตเทิร์นไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "คัดลอกแพตเทิร์นไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "คัดลอกแพตเทิร์นไม่สำเร็จ");
  }
}

export async function toggleExtraPromoDateAction(input: {
  brand: string;
  branchCode: string;
  year: number;
  month: number;
  workDate: string;
  enabled: boolean;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const listed = await schemaAdmin().schema("fnb").from("wfm_monthly_rosters").select("id, extra_slots_enabled_dates").eq("brand_code", brand).eq("branch_code", input.branchCode).eq("roster_year", input.year).eq("roster_month", input.month).maybeSingle();
    if (listed.error) return { ok: false, error: listed.error.message || "อ่านตารางเดือนไม่สำเร็จ" };
    const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
    const dates = new Set(asList(row?.extra_slots_enabled_dates).map(day));
    if (input.enabled) dates.add(input.workDate.slice(0, 10));
    else dates.delete(input.workDate.slice(0, 10));
    const next = [...dates].sort();
    if (!row) {
      const inserted = await schemaAdmin().schema("fnb").from("wfm_monthly_rosters").insert({
        brand_code: brand,
        branch_code: input.branchCode,
        roster_year: input.year,
        roster_month: input.month,
        status: "DRAFT",
        extra_slots_enabled_dates: next,
      });
      if (inserted.error) return { ok: false, error: inserted.error.message || "เปิดกะเสริมไม่สำเร็จ" };
    } else {
      const updated = await schemaAdmin().schema("fnb").from("wfm_monthly_rosters").update({ extra_slots_enabled_dates: next }).eq("id", text(row.id));
      if (updated.error) return { ok: false, error: updated.error.message || "เปิดกะเสริมไม่สำเร็จ" };
    }
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "เปิดกะเสริมไม่สำเร็จ");
  }
}

export async function transitionWfmRosterStatusAction(input: {
  brand: string;
  branchCode: string;
  year: number;
  month: number;
  targetStatus: "PENDING_APPROVAL" | "PUBLISHED";
  note?: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const people = await loadPeople(brand);
    const flags = actorFlags(ctx, people.employees);
    if (input.targetStatus === "PUBLISHED" && !flags.canApprove) return { ok: false, error: "บัญชีนี้อนุมัติประกาศตารางกะไม่ได้" };
    if (input.targetStatus === "PENDING_APPROVAL" && !flags.canManage) return { ok: false, error: "บัญชีนี้ส่งอนุมัติตารางกะไม่ได้" };
    const saved = await callFnbRpc("transition_wfm_roster_status", {
      p_actor_id: ctx.userId,
      p_branch_code: input.branchCode,
      p_year: input.year,
      p_month: input.month,
      p_target_status: input.targetStatus,
      p_note: input.note ?? "",
    });
    const parsed = rpcOk(saved.data, saved.error, "เปลี่ยนสถานะตารางกะไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "เปลี่ยนสถานะตารางกะไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "เปลี่ยนสถานะตารางกะไม่สำเร็จ");
  }
}

export async function submitWfmShiftRequestAction(input: {
  brand: string;
  branchCode: string;
  requestType: string;
  requesterEmployeeId: string;
  targetDate: string;
  targetEndDate?: string | null;
  sourceShiftCode?: string | null;
  sourceAssignmentId?: string | null;
  swapWithEmployeeId?: string | null;
  leaveDaysCount?: number;
  reason: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const people = await loadPeople(brand);
    const flags = actorFlags(ctx, people.employees);
    const requesterId = flags.canManage ? input.requesterEmployeeId : flags.actorEmployeeId;
    if (!requesterId) return { ok: false, error: "ไม่พบบัญชีนี้ในทะเบียนพนักงานของแบรนด์" };
    const requester = people.employees.find((item) => item.id === requesterId && item.is_rostered);
    if (!requester) return { ok: false, error: "ผู้ขอต้องเป็นพนักงานที่เปิดแสดงในตารางกะ" };
    const partnerId = text(input.swapWithEmployeeId) || null;
    const needsPartner = ["SHIFT_SWAP", "SHIFT_COVER", "DAY_OFF_SWAP"].includes(input.requestType);
    if (needsPartner && !people.employees.some((item) => item.id === partnerId && item.is_rostered)) {
      return { ok: false, error: "เลือกเพื่อนร่วมกะจากรายชื่อพนักงานเท่านั้น" };
    }
    const saved = await callFnbRpc("submit_wfm_shift_request", {
      p_actor_id: ctx.userId,
      p_branch_code: input.branchCode,
      p_request_type: input.requestType,
      p_requester_employee_id: requesterId,
      p_target_date: input.targetDate,
      p_target_end_date: input.targetEndDate || null,
      p_source_shift_code: input.sourceShiftCode || null,
      p_source_assignment_id: input.sourceAssignmentId || null,
      p_swap_with_employee_id: needsPartner ? partnerId : null,
      p_swap_target_assignment_id: null,
      p_leave_days_count: input.leaveDaysCount ?? 0,
      p_reason: input.reason,
      p_attachment_url: null,
    });
    const parsed = rpcOk(saved.data, saved.error, "ส่งคำขอไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "ส่งคำขอไม่สำเร็จ" };
    const latest = await schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, target_date, source_shift_code").eq("requester_employee_id", requesterId).order("created_at", { ascending: false }).limit(1);
    const request = rows(latest.data)[0];
    const requestNo = text(parsed.body.request_no) || text(request?.request_no) || "FSR";
    const target = await lineTarget(brand);
    let warning: string | undefined;
    if (target.id) {
      const sent = await pushFnbWfmText(brand, target.id, wfmRequestNotice({
        requestNo,
        branchCode: input.branchCode,
        requesterLabel: employeeLabel(people.employees, requesterId),
        requestType: input.requestType,
        whenLabel: `${input.targetDate}${input.sourceShiftCode ? ` กะ ${input.sourceShiftCode}` : ""}`,
        partnerLabel: partnerId ? employeeLabel(people.employees, partnerId) : null,
        reason: input.reason,
        approveUrl: approveUrl(brand),
      }));
      if (!sent.ok) warning = sent.error || "ส่ง LINE ไม่สำเร็จ";
      else if (request?.id) {
        await schemaAdmin().schema("fnb").from("wfm_shift_requests").update({ line_request_notified_at: new Date().toISOString() }).eq("id", text(request.id));
      }
    } else warning = "บันทึกคำขอแล้ว แต่ยังไม่ได้ผูกกลุ่ม LINE";
    refresh();
    return { ok: true, warning, requestNo };
  } catch (error) {
    return fail(error, "ส่งคำขอไม่สำเร็จ");
  }
}

export async function reviewWfmShiftRequestAction(input: {
  brand: string;
  requestId: string;
  decision: "APPROVED" | "REJECTED";
  reviewNote: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const people = await loadPeople(brand);
    const flags = actorFlags(ctx, people.employees);
    if (!flags.canApprove) return { ok: false, error: "บัญชีนี้อนุมัติคำขอสลับกะไม่ได้" };
    if (!text(input.reviewNote)) return { ok: false, error: "พิมพ์หมายเหตุประกอบการอนุมัติ" };
    const saved = await callFnbRpc("review_wfm_shift_request", {
      p_request_id: input.requestId,
      p_decision: input.decision,
      p_review_note: input.reviewNote,
      p_reviewer_user_id: ctx.userId,
      p_reviewer_name: ctx.displayActorName,
    });
    const parsed = rpcOk(saved.data, saved.error, "บันทึกผลอนุมัติไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "บันทึกผลอนุมัติไม่สำเร็จ" };
    const listed = await schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, requester_employee_id, request_type").eq("id", input.requestId).maybeSingle();
    const request = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
    const target = await lineTarget(brand);
    let warning: string | undefined;
    if (target.id && request) {
      const sent = await pushFnbWfmText(brand, target.id, wfmDecisionNotice({
        requestNo: text(request.request_no),
        decisionLabel: input.decision === "APPROVED" ? "อนุมัติ" : "ไม่อนุมัติ",
        reviewerName: ctx.displayActorName,
        reviewNote: input.reviewNote,
        requesterLabel: `${employeeLabel(people.employees, text(request.requester_employee_id))} (${wfmRequestLabel(text(request.request_type))})`,
      }));
      if (!sent.ok) warning = sent.error || "ส่ง LINE ไม่สำเร็จ";
      else await schemaAdmin().schema("fnb").from("wfm_shift_requests").update({ line_decision_notified_at: new Date().toISOString() }).eq("id", input.requestId);
    } else if (!target.id) warning = "บันทึกผลแล้ว แต่ยังไม่ได้ผูกกลุ่ม LINE";
    refresh();
    return { ok: true, warning };
  } catch (error) {
    return fail(error, "บันทึกผลอนุมัติไม่สำเร็จ");
  }
}

export async function updateWfmEmployeeSettingAction(input: {
  brand: string;
  employeeId: string;
  isRostered: boolean;
  canManageSchedule: boolean;
  canApproveRequests: boolean;
  badgeColorHex: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (!access.employees.some((item) => item.id === input.employeeId)) return { ok: false, error: "ไม่พบพนักงานในทะเบียนแบรนด์นี้" };
    const color = /^#[0-9A-Fa-f]{6}$/.test(input.badgeColorHex) ? input.badgeColorHex : "#DC2626";
    const payload = {
      employee_id: input.employeeId,
      is_rostered: input.isRostered,
      can_manage_schedule: input.canManageSchedule,
      can_approve_requests: input.canApproveRequests,
      badge_color_hex: color,
    };
    const existing = await schemaAdmin().schema("fnb").from("wfm_employee_settings").select("employee_id").eq("employee_id", input.employeeId).maybeSingle();
    if (existing.error) return { ok: false, error: existing.error.message || "อ่านสิทธิ์จัดตารางไม่สำเร็จ" };
    const saved = existing.data
      ? await schemaAdmin().schema("fnb").from("wfm_employee_settings").update(payload).eq("employee_id", input.employeeId)
      : await schemaAdmin().schema("fnb").from("wfm_employee_settings").insert(payload);
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกสิทธิ์จัดตารางไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกสิทธิ์จัดตารางไม่สำเร็จ");
  }
}

export async function upsertWfmShiftTemplateAction(input: {
  brand: string;
  id: string;
  branchCode: string;
  shiftCode: string;
  shiftNameTh: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  normalSlotCount: number;
  maxPromoSlotCount: number;
  isSpecialOnly: boolean;
  isActive: boolean;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const payload = {
      shift_name_th: input.shiftNameTh,
      start_time: input.startTime,
      end_time: input.endTime,
      break_minutes: input.breakMinutes,
      normal_slot_count: input.normalSlotCount,
      max_promo_slot_count: input.maxPromoSlotCount,
      is_special_only: input.isSpecialOnly,
      is_active: input.isActive,
    };
    const saved = await schemaAdmin().schema("fnb").from("wfm_shift_templates").update(payload).eq("id", input.id).eq("branch_code", input.branchCode).eq("shift_code", input.shiftCode);
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกแม่แบบกะไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกแม่แบบกะไม่สำเร็จ");
  }
}

export async function upsertWfmHolidayAction(input: {
  brand: string;
  id?: string | null;
  holidayDate: string;
  holidayNameTh: string;
  compensationPolicy: "MULTIPLIER" | "COMP_OFF";
  ftExtraPayMultiplier: number;
  ptPayMultiplier: number;
  ptFlatBonusThb: number;
  notes: string;
  isActive: boolean;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const payload = {
      brand_code: brand,
      holiday_date: input.holidayDate,
      holiday_name_th: input.holidayNameTh,
      compensation_policy: input.compensationPolicy,
      ft_extra_pay_multiplier: input.ftExtraPayMultiplier,
      pt_pay_multiplier: input.ptPayMultiplier,
      pt_flat_bonus_thb: input.ptFlatBonusThb,
      notes: input.notes,
      is_active: input.isActive,
    };
    const saved = input.id
      ? await schemaAdmin().schema("fnb").from("wfm_brand_holidays").update(payload).eq("id", input.id).eq("brand_code", brand)
      : await schemaAdmin().schema("fnb").from("wfm_brand_holidays").insert({ ...payload, created_by: ctx.userId });
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกวันนักขัตฤกษ์ไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกวันนักขัตฤกษ์ไม่สำเร็จ");
  }
}

export async function deleteWfmHolidayAction(input: { brand: string; id: string }): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const saved = await schemaAdmin().schema("fnb").from("wfm_brand_holidays").delete().eq("id", input.id).eq("brand_code", brand);
    if (saved.error) return { ok: false, error: saved.error.message || "ลบวันนักขัตฤกษ์ไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "ลบวันนักขัตฤกษ์ไม่สำเร็จ");
  }
}

export async function upsertWfmCampaignAction(input: {
  brand: string;
  id?: string | null;
  branchCodes: string[];
  campaignTitle: string;
  campaignType: string;
  startDate: string;
  endDate: string;
  bannerColor: string;
  staffPrepNote: string;
  alertDaysBefore: number;
  requiresExtraStaff: boolean;
  posterImageUrl?: string | null;
  posterStoragePath?: string | null;
  customerLineMessage: string;
  isActive: boolean;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const payload = {
      brand_code: brand,
      branch_codes: input.branchCodes,
      campaign_title: input.campaignTitle,
      campaign_type: input.campaignType || "PROMO",
      start_date: input.startDate,
      end_date: input.endDate,
      banner_color: /^#[0-9A-Fa-f]{6}$/.test(input.bannerColor) ? input.bannerColor : "#F59E0B",
      staff_prep_note: input.staffPrepNote,
      alert_days_before: input.alertDaysBefore || 3,
      requires_extra_staff: input.requiresExtraStaff,
      poster_image_url: input.posterImageUrl ?? null,
      poster_storage_path: input.posterStoragePath ?? null,
      customer_line_message: input.customerLineMessage,
      line_channel_code: wfmChannelCode(brand),
      is_active: input.isActive,
    };
    const saved = input.id
      ? await schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").update(payload).eq("id", input.id).eq("brand_code", brand)
      : await schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").insert({ ...payload, created_by: ctx.userId, line_broadcast_status: "DRAFT" });
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกแคมเปญไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกแคมเปญไม่สำเร็จ");
  }
}

export async function getWfmLineQuotaAction(brand: string): Promise<{ data: WfmLineQuota | null; error: string | null }> {
  try {
    const ctx = await gate();
    const locked = lockedBrand(ctx, brand);
    const access = await requireManager(ctx, locked);
    if (!access.ok) return { data: null, error: access.error };
    return { data: await readFnbLineQuota(locked), error: null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "อ่านโควตา LINE ไม่สำเร็จ" };
  }
}

async function campaignOf(brand: FnbBrandCode, id: string): Promise<Record<string, unknown> | null> {
  const listed = await schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").select("id, campaign_title, customer_line_message, poster_image_url, brand_code").eq("id", id).eq("brand_code", brand).maybeSingle();
  return listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
}

export async function sendWfmCampaignTestLineAction(input: { brand: string; campaignId: string }): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const campaign = await campaignOf(brand, input.campaignId);
    if (!campaign) return { ok: false, error: "ไม่พบแคมเปญ" };
    const target = await lineTarget(brand);
    const sent = await sendFnbCampaignFlex({
      brand,
      title: text(campaign.campaign_title),
      message: text(campaign.customer_line_message),
      posterUrl: text(campaign.poster_image_url) || null,
      mode: "test",
      testTargetId: target.id || null,
    });
    if (!sent.ok) return { ok: false, error: sent.error || "ส่งทดสอบไม่สำเร็จ" };
    return { ok: true };
  } catch (error) {
    return fail(error, "ส่งทดสอบไม่สำเร็จ");
  }
}

export async function broadcastWfmCampaignLineAction(input: { brand: string; campaignId: string }): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const campaign = await campaignOf(brand, input.campaignId);
    if (!campaign) return { ok: false, error: "ไม่พบแคมเปญ" };
    const quota = await readFnbLineQuota(brand);
    if (quota.limited && (quota.remaining ?? 0) <= 0) return { ok: false, error: "โควตาข้อความ LINE เดือนนี้หมดแล้ว" };
    const sent = await sendFnbCampaignFlex({
      brand,
      title: text(campaign.campaign_title),
      message: text(campaign.customer_line_message),
      posterUrl: text(campaign.poster_image_url) || null,
      mode: "broadcast",
      testTargetId: null,
    });
    if (!sent.ok) return { ok: false, error: sent.error || "บรอดแคสต์ไม่สำเร็จ" };
    await schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").update({
      line_broadcast_status: "SENT",
      line_broadcast_sent_at: new Date().toISOString(),
      line_broadcast_sent_by: ctx.userId,
      line_quota_used: 1,
    }).eq("id", input.campaignId);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บรอดแคสต์ไม่สำเร็จ");
  }
}

export async function updateWfmBrandPolicyAction(input: {
  brand: string;
  weeklyRestDays: number;
  minRestHoursWarning: number;
  promoAlertDaysBefore: number;
  lineNotifyTargetId: string | null;
  lineNotifyTargetLabel: string | null;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const saved = await schemaAdmin().schema("fnb").from("wfm_brand_policies").update({
      weekly_rest_days: input.weeklyRestDays,
      min_rest_hours_warning: input.minRestHoursWarning,
      promo_alert_days_before: input.promoAlertDaysBefore,
      line_notify_target_id: input.lineNotifyTargetId,
      line_notify_target_label: input.lineNotifyTargetLabel,
      updated_by: ctx.userId,
    }).eq("brand_code", brand);
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกนโยบายกะไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกนโยบายกะไม่สำเร็จ");
  }
}

export async function sendWfmPolicyTestLineAction(brand: string): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const locked = lockedBrand(ctx, brand);
    const access = await requireManager(ctx, locked);
    if (!access.ok) return access;
    const target = await lineTarget(locked);
    const sent = await pushFnbWfmText(locked, target.id, `ทดสอบแจ้งเตือนตารางกะ ${locked === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"} จาก ${ctx.displayActorName}`);
    if (!sent.ok) return { ok: false, error: sent.error || "ส่งทดสอบไม่สำเร็จ" };
    return { ok: true };
  } catch (error) {
    return fail(error, "ส่งทดสอบไม่สำเร็จ");
  }
}

export async function getActiveStaffPromoAlertsAction(branchCode: string): Promise<{ data: WfmPromoAlert[]; error: string | null }> {
  try {
    const ctx = await gate();
    const branch = await schemaAdmin().schema("fnb").from("branches").select("brand_code").eq("branch_code", branchCode).maybeSingle();
    const brand = lockedBrand(ctx, text((branch.data as { brand_code?: string } | null)?.brand_code));
    const [campaigns, policy] = await Promise.all([
      schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").select("id, brand_code, branch_codes, campaign_title, start_date, end_date, banner_color, staff_prep_note, alert_days_before, poster_image_url, is_active").eq("brand_code", brand).eq("is_active", true),
      schemaAdmin().schema("fnb").from("wfm_brand_policies").select("promo_alert_days_before").eq("brand_code", brand).maybeSingle(),
    ]);
    if (campaigns.error) return { data: [], error: campaigns.error.message || "อ่านโปรโมชั่นไม่สำเร็จ" };
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const fallbackDays = num((policy.data as { promo_alert_days_before?: number } | null)?.promo_alert_days_before) || 3;
    const alerts = rows(campaigns.data).map(mapCampaign).filter((row) => {
      const branches = row.branch_codes;
      if (branches.length > 0 && !branches.includes(branchCode)) return false;
      const lead = row.alert_days_before || fallbackDays;
      const horizon = new Date(`${today}T00:00:00Z`);
      horizon.setUTCDate(horizon.getUTCDate() + lead);
      const horizonIso = horizon.toISOString().slice(0, 10);
      return row.start_date <= horizonIso && row.end_date >= today;
    }).map((row) => ({
      id: row.id,
      campaign_title: row.campaign_title,
      start_date: row.start_date,
      end_date: row.end_date,
      banner_color: row.banner_color,
      staff_prep_note: row.staff_prep_note,
      poster_image_url: row.poster_image_url,
      branch_codes: row.branch_codes,
    }));
    return { data: alerts, error: null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: [], error: error instanceof Error ? error.message : "อ่านโปรโมชั่นไม่สำเร็จ" };
  }
}

export async function getMyScheduleAndSwapWorkspaceAction(): Promise<{ data: WfmMyScheduleWorkspace | null; error: string | null }> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, ctx.assignedBrandCode || "LUCKY_CUP");
    const people = await loadPeople(brand);
    const mine = people.employees.find((item) => item.user_id === ctx.userId) ?? null;
    const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const [year, month] = now.split("-").map(Number);
    const window = monthWindow(year || 2026, month || 1);
    const [assignments, requests, templates] = await Promise.all([
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, roster_id, branch_code, work_date, shift_code, slot_no, start_time, end_time, break_minutes, shift_weight, planned_employee_id, actual_employee_id, assignment_status, note").gte("work_date", window.monthStart).lte("work_date", window.monthEnd),
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, brand_code, branch_code, request_type, requester_employee_id, source_assignment_id, target_date, target_end_date, source_shift_code, swap_with_employee_id, swap_target_assignment_id, leave_days_count, reason, status, reviewed_by_name, review_note, reviewed_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(40),
      schemaAdmin().schema("fnb").from("wfm_shift_templates").select("id, branch_code, shift_code, shift_name_th, start_time, end_time, break_minutes, normal_slot_count, max_promo_slot_count, is_special_only, badge_color, sort_order, is_active").eq("is_active", true),
    ]);
    const assignmentRows = rows(assignments.data).map(mapAssignment).filter((row) => {
      const owner = row.actual_employee_id || row.planned_employee_id;
      return mine ? owner === mine.id : false;
    });
    return {
      data: {
        brand,
        employee: mine,
        coworkers: people.employees.filter((item) => item.is_rostered && item.id !== mine?.id),
        templates: rows(templates.data).map(mapTemplate),
        assignments: assignmentRows,
        requests: rows(requests.data).map(mapRequest).filter((row) => row.requester_employee_id === mine?.id),
        monthLabel: `${month}/${year}`,
      },
      error: assignments.error?.message || requests.error?.message || null,
    };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "อ่านตารางกะของฉันไม่สำเร็จ" };
  }
}
