"use server";

import { revalidatePath } from "next/cache";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { todayBangkok } from "@/lib/fnb/rows";
import { addDays, countOpenRosterSlots, monthWindow } from "@/lib/fnb/wfm-calculator";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { enforceDueResignations } from "@/lib/fnb/due-resignations";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { fetchLineGroupSummary, fetchLineUserProfile, loadLineChannelAccessToken } from "@/lib/line/line-oa";
import {
  buildAndSendDailyShiftChangeDigest,
  notifyManagerRealtimeShiftChange,
  pushFnbRosterCard,
  pushFnbWfmText,
  withExternalBrowser,
  readFnbLineQuota,
  sendFnbCampaignFlex,
  wfmDecisionNotice,
  wfmRequestNotice,
} from "@/lib/line/fnb-wfm-line";
import type { FnbBrandCode } from "@/types/fnb";
import type { UserAccessContext } from "@/types/holding";
import {
  normalizeWeeklyAvailability,
  wfmChannelCode,
  wfmRequestLabel,
  type WfmAdvanceRequest,
  type WfmBrandHoliday,
  type WfmBrandPolicy,
  type WfmLineGroup,
  type WfmPastelSwatch,
  type WfmRosterAlert,
  type WfmLineQuota,
  type WfmMarketingCampaign,
  type WfmMonthlyRoster,
  type FnbRosterDeviationCard,
  type WfmMyScheduleWorkspace,
  type WfmPromoAlert,
  type WfmRosterAssignment,
  type WfmRosterEmployee,
  type WfmAttendanceCheckin,
  type WfmScheduleWorkspace,
  type WfmShiftRequest,
  type WfmShiftTemplate,
  type WfmWeeklyAvailability,
} from "@/types/fnb-wfm";

type Ok = { ok: true; error?: undefined; warning?: string; requestNo?: string; alreadyDecided?: boolean };
type Err = { ok: false; error: string; alreadyDecided?: boolean; warning?: string };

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

function mapEmployee(row: Record<string, unknown>, setting: Record<string, unknown> | undefined, seeRate: boolean): WfmRosterEmployee {
  const hourly = num(setting?.double_shift_hourly_rate);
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
    line_user_id: text(row.line_user_id) || null,
    pastel_code: text(setting?.pastel_code) || null,
    pastel_bg_hex: text(setting?.pastel_bg_hex) || "#E2E8F0",
    pastel_text_hex: text(setting?.pastel_text_hex) || "#0F172A",
    pastel_border_hex: text(setting?.pastel_border_hex) || "#CBD5E1",
    holds_active_color: Boolean(text(setting?.pastel_code)) && setting?.holds_active_color !== false,
    scheduled_last_work_date: text(row.scheduled_last_work_date) || null,
    weekly_availability: normalizeWeeklyAvailability(setting?.weekly_availability_json),
    availability_note: text(setting?.availability_note),
    double_shift_hourly_rate: seeRate && hourly > 0 ? Math.round(hourly * 100) / 100 : null,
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
    approved_at: text(row.approved_at) || null,
  };
}

function mapCheckin(row: Record<string, unknown>): WfmAttendanceCheckin {
  return {
    branch_code: text(row.branch_code),
    work_date: day(row.work_date),
    shift_slot: text(row.shift_slot),
    employee_id: text(row.employee_id),
    staff_name: text(row.staff_name),
    checked_in_at: text(row.checked_in_at) || null,
    match_status: text(row.match_status),
    replaced_employee_id: text(row.replaced_employee_id) || null,
    deviation_type: text(row.deviation_type),
    linked_request_id: text(row.linked_request_id) || null,
    deviation_reason: text(row.deviation_reason),
    approval_status: text(row.approval_status),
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
    vacated_from_employee_id: text(row.vacated_from_employee_id) || null,
    actual_employee_id: text(row.actual_employee_id) || null,
    assignment_status: text(row.assignment_status) || "PLANNED",
    note: text(row.note),
    actual_check_in_at: text(row.actual_check_in_at) || null,
  };
}

function mapAdvance(row: Record<string, unknown>): WfmAdvanceRequest {
  return {
    id: text(row.id),
    request_no: text(row.request_no),
    brand_code: text(row.brand_code),
    primary_branch_code: text(row.primary_branch_code),
    employee_id: text(row.employee_id),
    advance_type: text(row.advance_type),
    leave_subtype: text(row.leave_subtype),
    start_date: day(row.start_date),
    end_date: day(row.end_date) || day(row.start_date),
    unavailable_scope: text(row.unavailable_scope) || "ALL_DAY",
    days_count: num(row.days_count),
    reason: text(row.reason),
    status: text(row.status) || "PENDING",
    reviewed_by_name: text(row.reviewed_by_name),
    review_note: text(row.review_note),
    created_at: text(row.created_at) || null,
    reviewed_at: text(row.reviewed_at) || null,
  };
}

function openAdvance(status: string): boolean {
  return !["APPROVED", "ACKNOWLEDGED", "REJECTED", "CANCELLED", "VOID"].includes(status.toUpperCase());
}

function advanceBlocksShift(row: WfmAdvanceRequest, workDate: string, startTime: string, shiftCode: string): boolean {
  if (workDate < row.start_date || workDate > (row.end_date || row.start_date)) return false;
  if (["REJECTED", "CANCELLED", "VOID"].includes(row.status.toUpperCase())) return false;
  const afternoon = shiftCode.toUpperCase().includes("AFTERNOON") || Number(startTime.slice(0, 2)) >= 11;
  const scope = row.unavailable_scope.toUpperCase();
  if (scope === "MORNING") return !afternoon;
  if (scope === "AFTERNOON") return afternoon;
  return true;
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
    cover_pay_mode: text(row.cover_pay_mode) || "DEDUCT_PRO_RATA",
    cover_deduction_mode: text(row.cover_deduction_mode) || text(row.cover_pay_mode) || "DEDUCT_PRO_RATA",
    origin_source: text(row.origin_source),
    partner_acknowledged_at: text(row.partner_acknowledged_at) || null,
    actual_check_in_at: text(row.actual_check_in_at) || null,
    created_at: text(row.created_at) || null,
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
    pre_month_alert_days: num(row.pre_month_alert_days) || 7,
    max_concurrent_off_per_branch: num(row.max_concurrent_off_per_branch) || 2,
    default_shift_cover_pay_mode: text(row.default_shift_cover_pay_mode) || "DEDUCT_PRO_RATA",
    line_notify_target_id: text(row.line_notify_target_id) || null,
    line_notify_target_label: text(row.line_notify_target_label) || null,
    line_notify_channel_mode: text(row.line_notify_channel_mode) || undefined,
    manager_alert_enabled: row.manager_alert_enabled === true ? true : row.manager_alert_enabled === false ? false : undefined,
    manager_alert_channel_mode: text(row.manager_alert_channel_mode) || undefined,
    manager_alert_target_id: text(row.manager_alert_target_id) || null,
    manager_alert_target_label: text(row.manager_alert_target_label) || null,
    last_daily_digest_date: text(row.last_daily_digest_date).slice(0, 10) || null,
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

async function loadPeople(brand: FnbBrandCode, seeRate = false): Promise<{ employees: WfmRosterEmployee[]; error: string | null }> {
  try { await enforceDueResignations(); } catch { /* ignore */ }
  const todayIso = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const listed = await schemaAdmin().schema("fnb").from("employees").select("id, emp_code, user_id, full_name_th, nickname, username, brand_code, primary_branch_code, allowed_branch_codes, employment_type, employment_status, line_user_id, scheduled_last_work_date").eq("brand_code", brand);
  const baseColumns = "employee_id, is_rostered, can_manage_schedule, can_approve_requests, badge_color_hex, comp_off_balance, sort_order, notes, pastel_code, pastel_bg_hex, pastel_text_hex, pastel_border_hex, holds_active_color";
  let settings = await schemaAdmin().schema("fnb").from("wfm_employee_settings").select(`${baseColumns}, weekly_availability_json, availability_note, double_shift_hourly_rate`);
  if (settings.error) settings = await schemaAdmin().schema("fnb").from("wfm_employee_settings").select(baseColumns);
  if (listed.error) return { employees: [], error: listed.error.message || "อ่านทะเบียนพนักงานไม่สำเร็จ" };
  const settingRows = rows(settings.data);
  const employees = rows(listed.data).filter((row) => { if (text(row.employment_status) !== "ACTIVE") return false; const lastDay = text(row.scheduled_last_work_date).slice(0, 10); return !lastDay || lastDay >= todayIso; }).map((row) => mapEmployee(row, settingRows.find((item) => text(item.employee_id) === text(row.id)), seeRate));
  return { employees, error: settings.error?.message ?? null };
}

function actorFlags(ctx: UserAccessContext, employees: WfmRosterEmployee[]): { actorEmployeeId: string | null; canManage: boolean; canApprove: boolean } {
  const mine = employees.find((item) => item.user_id === ctx.userId) ?? null;
  return {
    actorEmployeeId: mine?.id ?? null,
    canManage: ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || mine?.can_manage_schedule === true || ctx.fnbModulePermissions.sop_shift_settings === true,
    canApprove: ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || mine?.can_manage_schedule === true || mine?.can_approve_requests === true,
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
  return withExternalBrowser(origin ? `${origin.replace(/\/$/, "")}${path}` : path);
}

function refresh() {
  revalidatePath("/fnb/schedule");
  revalidatePath("/fnb/approvals");
  revalidatePath("/fnb/operations");
  revalidatePath("/liff/luckycup");
  revalidatePath("/liff/chatorn");
}

const POLICY_COLUMNS = "brand_code, brand_display_name, payroll_cutoff_day, weekly_rest_days, min_rest_hours_warning, late_grace_minutes, promo_alert_days_before, pre_month_alert_days, max_concurrent_off_per_branch, default_shift_cover_pay_mode, line_notify_target_id, line_notify_target_label";
const POLICY_COLUMNS_ALERT = `${POLICY_COLUMNS}, line_notify_channel_mode, manager_alert_enabled, manager_alert_channel_mode, manager_alert_target_id, manager_alert_target_label, last_daily_digest_date`;

async function loadBrandPolicyRow(brand: string): Promise<{ data: unknown; error: { message?: string } | null }> {
  const full = await schemaAdmin().schema("fnb").from("wfm_brand_policies").select(POLICY_COLUMNS_ALERT).eq("brand_code", brand).maybeSingle();
  if (!full.error) return full;
  return schemaAdmin().schema("fnb").from("wfm_brand_policies").select(POLICY_COLUMNS).eq("brand_code", brand).maybeSingle();
}

async function lineTarget(brand: FnbBrandCode): Promise<{ id: string; label: string; channelMode?: string; managerId: string; managerMode?: string; managerEnabled: boolean }> {
  const listed = await loadBrandPolicyRow(brand);
  const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
  return {
    id: text(row?.line_notify_target_id),
    label: text(row?.line_notify_target_label),
    channelMode: text(row?.line_notify_channel_mode) || undefined,
    managerId: text(row?.manager_alert_target_id),
    managerMode: text(row?.manager_alert_channel_mode) || "SUPTHAVEE_OA",
    managerEnabled: row?.manager_alert_enabled === true,
  };
}

function touchesSoon(start: string, end: string): boolean {
  const today = todayBangkok();
  const tomorrow = addDays(today, 1);
  return Boolean(start) && start <= tomorrow && (end || start) >= today;
}

async function pingRosterManager(brand: FnbBrandCode, heading: string, branchCode: string, lines: string[], start: string, end: string) {
  const target = await lineTarget(brand);
  if (!target.managerEnabled || !target.managerId || target.managerId === target.id || !touchesSoon(start, end)) return;
  await notifyManagerRealtimeShiftChange({ brand, heading, branchCode, lines });
}

function lineIdRejected(value: string | null | undefined): boolean {
  const raw = text(value);
  return raw.includes("chat.line.biz") || raw.includes("/");
}

function linkedEmployeeId(displayName: string, people: Record<string, unknown>[]): string | null {
  const name = displayName.trim();
  if (name.length < 2) return null;
  const hit = people.find((row) => {
    const nick = text(row.nickname);
    return nick.length >= 2 && (name === nick || name.endsWith(`.${nick}`) || name.endsWith(` ${nick}`));
  });
  return hit ? text(hit.id) || null : null;
}

async function saveLineTarget(row: Record<string, unknown>): Promise<string | null> {
  const db = schemaAdmin().schema("fnb").from("wfm_line_known_targets");
  const existing = await db.select("target_id, linked_employee_id").eq("channel_mode", text(row.channel_mode)).eq("target_id", text(row.target_id)).limit(1);
  if (existing.error) return existing.error.message || "บันทึกปลายทาง LINE ไม่สำเร็จ";
  const current = rows(existing.data)[0];
  if (current && !row.linked_employee_id && text(current.linked_employee_id)) row.linked_employee_id = text(current.linked_employee_id);
  const saved = current
    ? await schemaAdmin().schema("fnb").from("wfm_line_known_targets").update(row).eq("channel_mode", text(row.channel_mode)).eq("target_id", text(row.target_id))
    : await schemaAdmin().schema("fnb").from("wfm_line_known_targets").insert(row);
  return saved.error?.message || null;
}

async function loadWfmLineTargets(brand: string): Promise<WfmLineGroup[]> {
  const db = schemaAdmin();
  const [known, publicGroups, oaGroups, oaUsers] = await Promise.all([
    db.schema("fnb").from("wfm_line_known_targets").select("target_id, display_name, target_type, channel_mode, brand_code, last_active_at").eq("is_followed", true).order("last_active_at", { ascending: false }).limit(200),
    db.from("line_known_groups").select("group_id, group_name, last_message_preview, last_active_at").order("group_name", { ascending: true }).limit(80),
    db.schema("fnb").from("oa_known_groups").select("group_id, group_name, last_seen_at").eq("brand_code", brand).order("group_name", { ascending: true }).limit(80),
    db.schema("fnb").from("oa_known_users").select("line_user_id, display_name, last_interacted_at").eq("brand_code", brand).order("last_interacted_at", { ascending: false }).limit(80),
  ]);
  const users: WfmLineGroup[] = [];
  const groups: WfmLineGroup[] = [];
  const seen = new Set<string>();
  const push = (item: WfmLineGroup) => {
    const key = `${item.source || "SUPTHAVEE_OA"}|${item.target_type || "GROUP"}|${item.group_id}`;
    if (!item.group_id || seen.has(key)) return;
    seen.add(key);
    if (item.target_type === "USER") users.push(item);
    else groups.push(item);
  };
  for (const row of known.error ? [] : rows(known.data)) {
    const mode = text(row.channel_mode) === "BRAND_OA" ? "BRAND_OA" : "SUPTHAVEE_OA";
    if (mode === "BRAND_OA" && text(row.brand_code) && text(row.brand_code) !== brand) continue;
    push({
      group_id: text(row.target_id),
      group_name: text(row.display_name) || text(row.target_id),
      source: mode,
      target_type: text(row.target_type) === "USER" ? "USER" : "GROUP",
      last_active_at: text(row.last_active_at) || null,
    });
  }
  for (const row of rows(publicGroups.data)) {
    const id = text(row.group_id);
    const name = text(row.group_name);
    if (text(row.last_message_preview) === "leave" && (!name || name === id)) continue;
    push({ group_id: id, group_name: name || id, source: "SUPTHAVEE_OA", target_type: "GROUP", last_active_at: text(row.last_active_at) || null });
  }
  for (const row of oaGroups.error ? [] : rows(oaGroups.data)) {
    const id = text(row.group_id);
    push({ group_id: id, group_name: text(row.group_name) || id, source: "BRAND_OA", target_type: "GROUP", last_active_at: text(row.last_seen_at) || null });
  }
  for (const row of oaUsers.error ? [] : rows(oaUsers.data)) {
    const id = text(row.line_user_id);
    push({ group_id: id, group_name: text(row.display_name) || id, source: "BRAND_OA", target_type: "USER", last_active_at: text(row.last_interacted_at) || null });
  }
  users.sort((left, right) => text(right.last_active_at).localeCompare(text(left.last_active_at)));
  groups.sort((left, right) => left.group_name.localeCompare(right.group_name, "th"));
  return [...users, ...groups];
}

export async function getFnbScheduleWorkspaceAction(input: {
  brand: string;
  year: number;
  month: number;
  branchCode?: string;
}): Promise<{ data: WfmScheduleWorkspace | null; error: string | null }> {
  try {
    const ctx = await gate();
    await enforceDueResignations();
    const brand = lockedBrand(ctx, input.brand);
    const year = input.year;
    const month = input.month;
    const window = monthWindow(year, month);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const [todayYear, todayMonth] = today.split("-").map(Number);
    const calendarNext = todayMonth === 12 ? { year: todayYear + 1, month: 1 } : { year: todayYear, month: todayMonth + 1 };
    const viewingFuture = year > todayYear || (year === todayYear && month > todayMonth);
    const alertYear = viewingFuture ? year : calendarNext.year;
    const alertMonth = viewingFuture ? month : calendarNext.month;
    const alertWindow = monthWindow(alertYear, alertMonth);
    const [people, branches, templates, holidays, campaigns, rosters, assignments, requests, policy, lineGroups, advances, palette, alertAssignments, checkins] = await Promise.all([
      loadPeople(brand, ctx.isSuperAdmin || ctx.hrCanViewExecPrivatePay),
      schemaAdmin().schema("fnb").from("branches").select("branch_code, branch_name_th, brand_code, branch_status").eq("brand_code", brand).neq("branch_status", "INACTIVE").order("sort_order", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_shift_templates").select("id, branch_code, shift_code, shift_name_th, start_time, end_time, break_minutes, normal_slot_count, max_promo_slot_count, is_special_only, badge_color, sort_order, is_active").eq("is_active", true).order("sort_order", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_brand_holidays").select("id, brand_code, holiday_date, holiday_name_th, compensation_policy, ft_extra_pay_multiplier, pt_pay_multiplier, pt_flat_bonus_thb, is_active, notes").eq("brand_code", brand).order("holiday_date", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_marketing_campaigns").select("id, brand_code, branch_codes, campaign_title, campaign_type, start_date, end_date, banner_color, staff_prep_note, alert_days_before, requires_extra_staff, poster_image_url, poster_storage_path, customer_line_message, line_channel_code, line_broadcast_status, line_broadcast_sent_at, is_active").eq("brand_code", brand).order("start_date", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_monthly_rosters").select("id, brand_code, branch_code, roster_year, roster_month, status, extra_slots_enabled_dates, approval_note, approved_at").eq("brand_code", brand).eq("roster_year", year).eq("roster_month", month),
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, roster_id, branch_code, work_date, shift_code, slot_no, start_time, end_time, break_minutes, shift_weight, planned_employee_id, vacated_from_employee_id, actual_employee_id, assignment_status, note, actual_check_in_at").gte("work_date", window.gridStart).lte("work_date", window.gridEnd),
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, brand_code, branch_code, request_type, requester_employee_id, source_assignment_id, target_date, target_end_date, source_shift_code, swap_with_employee_id, swap_target_assignment_id, leave_days_count, reason, status, reviewed_by_name, review_note, reviewed_at, cover_pay_mode, cover_deduction_mode, origin_source, partner_acknowledged_at, actual_check_in_at, created_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(300),
      loadBrandPolicyRow(brand),
      loadWfmLineTargets(brand),
      schemaAdmin().schema("fnb").from("wfm_advance_requests").select("id, request_no, brand_code, primary_branch_code, employee_id, advance_type, leave_subtype, start_date, end_date, unavailable_scope, days_count, reason, status, reviewed_by_name, review_note, created_at, reviewed_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(400),
      schemaAdmin().schema("fnb").from("wfm_pastel_palette").select("pastel_code, pastel_name_th, bg_hex, text_hex, border_hex, sort_order").order("sort_order", { ascending: true }),
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, roster_id, branch_code, work_date, shift_code, slot_no, start_time, end_time, break_minutes, shift_weight, planned_employee_id, vacated_from_employee_id, actual_employee_id, assignment_status, note, actual_check_in_at").gte("work_date", alertWindow.monthStart).lte("work_date", alertWindow.monthEnd),
      schemaAdmin().schema("fnb").from("wfm_attendance_checkins").select("branch_code, work_date, shift_slot, employee_id, staff_name, checked_in_at, match_status, replaced_employee_id, deviation_type, linked_request_id, deviation_reason, approval_status").gte("work_date", window.gridStart).lte("work_date", window.gridEnd).limit(2000),
    ]);
    const firstError = people.error || branches.error?.message || templates.error?.message || holidays.error?.message || campaigns.error?.message || rosters.error?.message || assignments.error?.message || requests.error?.message || policy.error?.message;
    if (firstError && people.employees.length === 0 && rows(branches.data).length === 0) {
      return { data: null, error: firstError };
    }
    const allBranches = rows(branches.data).map((row) => ({ code: text(row.branch_code), name: text(row.branch_name_th) }));
    const flags = actorFlags(ctx, people.employees);
    const actor = people.employees.find((item) => item.id === flags.actorEmployeeId);
    const permit = ctx.isSuperAdmin ? null : ctx.allowedBranchCodes.length > 0 ? ctx.allowedBranchCodes : actor?.branch_codes ?? [];
    const scoped = permit && permit.length > 0 ? allBranches.filter((item) => permit.includes(item.code)) : allBranches;
    const branchRows = scoped.length > 0 ? scoped : allBranches;
    const branchCode = branchRows.some((item) => item.code === input.branchCode) ? text(input.branchCode) : branchRows[0]?.code ?? "";
    const codes = new Set(branchRows.map((item) => item.code));
    const requestRows = rows(requests.data).map(mapRequest).filter((row) => {
      const end = row.target_end_date || row.target_date;
      return end >= window.monthStart && row.target_date <= window.monthEnd;
    });
    const mappedPolicy = mapPolicy(policy.data && typeof policy.data === "object" ? policy.data as Record<string, unknown> : null);
    const templateRows = rows(templates.data).map(mapTemplate).filter((row) => codes.has(row.branch_code));
    const advanceRows = rows(advances.data).map(mapAdvance);
    const alertAssignmentRows = rows(alertAssignments.data).map(mapAssignment).filter((row) => codes.has(row.branch_code));
    const gaps = branchRows.map((branch) => {
      const counted = countOpenRosterSlots({ year: alertYear, month: alertMonth, branchCode: branch.code, templates: templateRows, assignments: alertAssignmentRows });
      return { branch_code: branch.code, empty_slots: counted.empty, total_slots: counted.total };
    });
    const alertStart = Date.parse(`${alertYear}-${String(alertMonth).padStart(2, "0")}-01T00:00:00Z`);
    const todayStamp = Date.parse(`${today}T00:00:00Z`);
    const daysUntil = Number.isFinite(alertStart) && Number.isFinite(todayStamp) ? Math.round((alertStart - todayStamp) / 86400000) : 99;
    const inWindow = daysUntil >= 0 && daysUntil <= (mappedPolicy?.pre_month_alert_days ?? 7);
    const rosterAlert: WfmRosterAlert = {
      year: alertYear,
      month: alertMonth,
      visible: (inWindow || viewingFuture) && gaps.some((item) => item.empty_slots > 0),
      gaps,
      pending_advance: advanceRows.filter((row) => openAdvance(row.status)).length,
    };
    const bangkokHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    if (bangkokHour >= 6 && mappedPolicy?.manager_alert_enabled === true && mappedPolicy.last_daily_digest_date !== today) {
      void buildAndSendDailyShiftChangeDigest({ brand, workDate: today }).catch(() => undefined);
    }
    const paletteRows: WfmPastelSwatch[] = rows(palette.data).map((row) => ({
      pastel_code: text(row.pastel_code),
      pastel_name_th: text(row.pastel_name_th),
      bg_hex: text(row.bg_hex) || "#E2E8F0",
      text_hex: text(row.text_hex) || "#0F172A",
      border_hex: text(row.border_hex) || "#CBD5E1",
      sort_order: num(row.sort_order),
    }));
    return {
      data: {
        brand,
        year,
        month,
        branchCode,
        branches: branchRows,
        employees: people.employees,
        templates: templateRows,
        holidays: rows(holidays.data).map(mapHoliday),
        campaigns: rows(campaigns.data).map(mapCampaign),
        rosters: rows(rosters.data).map(mapRoster),
        assignments: rows(assignments.data).map(mapAssignment).filter((row) => codes.has(row.branch_code)),
        checkins: checkins.error ? [] : rows(checkins.data).map(mapCheckin).filter((row) => codes.has(row.branch_code)),
        requests: requestRows,
        lineGroups,
        policy: mappedPolicy,
        advanceRequests: advanceRows,
        palette: paletteRows,
        rosterAlert,
        actorEmployeeId: flags.actorEmployeeId,
        canManage: flags.canManage,
        canApprove: flags.canApprove,
        isSuperAdmin: ctx.isSuperAdmin,
        pendingCount: requestRows.filter((row) => {
          const status = row.status.toUpperCase();
          if (["APPROVED", "REJECTED", "CANCELLED"].includes(status)) return false;
          if (status === "PENDING_EXEC_APPROVAL" || status === "PENDING_EXECUTIVE") return ctx.isSuperAdmin;
          return true;
        }).length,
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
  allowDoubleShift?: boolean;
  breakMinutes?: number;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const chosen = input.employeeId ? access.employees.find((item) => item.id === input.employeeId) : null;
    if (input.employeeId && (!chosen || chosen.status !== "ACTIVE" || !chosen.is_rostered)) {
      return { ok: false, error: "เลือกได้เฉพาะพนักงานที่เปิดแสดงในตารางกะของแบรนด์นี้" };
    }
    if (chosen?.scheduled_last_work_date && input.workDate > chosen.scheduled_last_work_date) {
      return { ok: false, error: `พนักงานคนนี้พ้นสภาพหลัง ${chosen.scheduled_last_work_date}` };
    }
    if (input.employeeId) {
      const listed = await schemaAdmin().schema("fnb").from("wfm_advance_requests").select("employee_id, start_date, end_date, unavailable_scope, status, reason").eq("employee_id", input.employeeId).limit(80);
      const blocked = rows(listed.data).map(mapAdvance).find((row) => advanceBlocksShift(row, input.workDate, input.startTime, input.shiftCode));
      if (blocked) return { ok: false, error: `พนักงานคนนี้แจ้งติดธุระล่วงหน้า: ${blocked.reason}` };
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
      p_allow_same_branch_double_shift: Boolean(input.allowDoubleShift),
      p_break_minutes: input.breakMinutes ?? null,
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
      }), target.channelMode);
      if (!sent.ok) warning = sent.error || "ส่ง LINE ไม่สำเร็จ";
      else if (sent.warning) warning = sent.warning;
      else if (request?.id) {
        await schemaAdmin().schema("fnb").from("wfm_shift_requests").update({ line_request_notified_at: new Date().toISOString() }).eq("id", text(request.id));
      }
    } else warning = "บันทึกคำขอแล้ว แต่ยังไม่ได้ผูกกลุ่ม LINE";
    await pingRosterManager(brand, "คำขอกะด่วนวันนี้/พรุ่งนี้", input.branchCode, [
      `${employeeLabel(people.employees, requesterId)} · ${wfmRequestLabel(input.requestType)}`,
      `${input.targetDate}${input.sourceShiftCode ? ` กะ ${input.sourceShiftCode}` : ""}`,
      input.reason,
    ], input.targetDate, input.targetEndDate || input.targetDate);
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
  coverPayMode?: string;
  overrideRequestType?: string;
  overrideSwapTargetId?: string | null;
  allowDoubleShift?: boolean;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const people = await loadPeople(brand);
    const flags = actorFlags(ctx, people.employees);
    if (!flags.canApprove) return { ok: false, error: "บัญชีนี้อนุมัติคำขอสลับกะไม่ได้" };
    if (!text(input.reviewNote)) return { ok: false, error: "พิมพ์หมายเหตุประกอบการอนุมัติ" };
    const current = await schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_type, status").eq("id", input.requestId).maybeSingle();
    const currentRow = current.data && typeof current.data === "object" ? current.data as Record<string, unknown> : null;
    const requestType = text(input.overrideRequestType) || text(currentRow?.request_type);
    const coverMode = input.coverPayMode === "USE_LEAVE_QUOTA" || input.coverPayMode === "WAIVE_DEDUCTION" ? input.coverPayMode : "DEDUCT_PRO_RATA";
    if (requestType === "SHIFT_COVER" || text(currentRow?.request_type) === "SHIFT_COVER") {
      await schemaAdmin().schema("fnb").from("wfm_shift_requests").update({ cover_pay_mode: coverMode, cover_deduction_mode: coverMode }).eq("id", input.requestId);
    }
    const saved = await callFnbRpc("review_wfm_shift_request_v2", {
      p_request_id: input.requestId,
      p_decision: input.decision,
      p_review_note: input.reviewNote,
      p_reviewer_user_id: ctx.userId,
      p_reviewer_name: ctx.displayActorName,
      p_is_super_admin: ctx.isSuperAdmin,
      p_override_request_type: input.overrideRequestType || null,
      p_override_swap_target_id: input.overrideSwapTargetId || null,
      p_cover_deduction_mode: requestType === "SHIFT_COVER" ? coverMode : null,
      p_allow_double_shift: Boolean(input.allowDoubleShift),
    });
    const parsed = rpcOk(saved.data, saved.error, "บันทึกผลอนุมัติไม่สำเร็จ");
    const already = parsed.body.already_decided === true || parsed.body.alreadyDecided === true;
    if (already) {
      const listedName = await schemaAdmin().schema("fnb").from("wfm_shift_requests").select("reviewed_by_name").eq("id", input.requestId).maybeSingle();
      const named = listedName.data && typeof listedName.data === "object" ? listedName.data as Record<string, unknown> : null;
      const reviewer = text(parsed.body.reviewed_by_name) || text(parsed.body.reviewer_name) || text(named?.reviewed_by_name) || "ผู้จัดการอีกเครื่อง";
      refresh();
      return { ok: true, alreadyDecided: true, warning: `${reviewer} กดอนุมัติรายการนี้ไปก่อนแล้ว` };
    }
    if (!parsed.ok) return { ok: false, error: parsed.error || "บันทึกผลอนุมัติไม่สำเร็จ" };
    const listed = await schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, requester_employee_id, request_type, status").eq("id", input.requestId).maybeSingle();
    const request = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
    const forwarded = ["PENDING_EXEC_APPROVAL", "PENDING_EXECUTIVE"].includes(text(request?.status).toUpperCase());
    const target = await lineTarget(brand);
    let warning: string | undefined = forwarded ? "ส่งต่อพี่มะเส็งอนุมัติแล้ว" : undefined;
    if (target.id && request) {
      const sent = await pushFnbWfmText(brand, target.id, wfmDecisionNotice({
        requestNo: text(request.request_no),
        decisionLabel: forwarded ? "ส่งต่อผู้บริหาร" : input.decision === "APPROVED" ? "อนุมัติ" : "ไม่อนุมัติ",
        reviewerName: ctx.displayActorName,
        reviewNote: input.reviewNote,
        requesterLabel: `${employeeLabel(people.employees, text(request.requester_employee_id))} (${wfmRequestLabel(text(request.request_type))})`,
      }), target.channelMode);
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
  weeklyAvailability?: WfmWeeklyAvailability;
  availabilityNote?: string;
  doubleShiftHourlyRate?: number;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (!access.employees.some((item) => item.id === input.employeeId)) return { ok: false, error: "ไม่พบพนักงานในทะเบียนแบรนด์นี้" };
    const color = /^#[0-9A-Fa-f]{6}$/.test(input.badgeColorHex) ? input.badgeColorHex : "#DC2626";
    const base = {
      employee_id: input.employeeId,
      is_rostered: input.isRostered,
      can_manage_schedule: input.canManageSchedule,
      can_approve_requests: input.canApproveRequests,
      badge_color_hex: color,
      updated_at: new Date().toISOString(),
    };
    const extra: Record<string, unknown> = {};
    if (input.weeklyAvailability) extra.weekly_availability_json = normalizeWeeklyAvailability(input.weeklyAvailability);
    if (typeof input.availabilityNote === "string") extra.availability_note = input.availabilityNote.trim().slice(0, 120);
    if ((ctx.isSuperAdmin || ctx.hrCanViewExecPrivatePay) && input.doubleShiftHourlyRate !== undefined) {
      const rate = Number(input.doubleShiftHourlyRate);
      extra.double_shift_hourly_rate = Number.isFinite(rate) && rate > 0 ? Math.round(rate * 100) / 100 : 0;
    }
    const existing = await schemaAdmin().schema("fnb").from("wfm_employee_settings").select("employee_id").eq("employee_id", input.employeeId).maybeSingle();
    if (existing.error) return { ok: false, error: existing.error.message || "อ่านสิทธิ์จัดตารางไม่สำเร็จ" };
    const write = async (payload: Record<string, unknown>) => existing.data
      ? schemaAdmin().schema("fnb").from("wfm_employee_settings").update(payload).eq("employee_id", input.employeeId)
      : schemaAdmin().schema("fnb").from("wfm_employee_settings").insert({ ...payload, brand_code: brand });
    const columnNotReady = (error: { code?: string; message?: string }) => {
      const code = String(error.code || "");
      const message = String(error.message || "").toLowerCase();
      return code === "42703" || code === "PGRST204" || message.includes("schema cache") || message.includes("missing column") || (message.includes("column") && (message.includes("does not exist") || message.includes("could not find")));
    };
    let saved = await write({ ...base, ...extra });
    if (saved.error && Object.keys(extra).length > 0 && columnNotReady(saved.error)) {
      saved = await write(base);
      if (!saved.error) {
        refresh();
        return { ok: true, warning: "บันทึกสิทธิ์แล้ว แต่คอลัมน์วันหยุดหรือเรทควบกะยังไม่พร้อม" };
      }
    }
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
  compensationPolicy: "MULTIPLIER" | "COMP_OFF" | "EXTRA_PAY" | "COMP_OFF_ONLY" | "EXTRA_PAY_OR_COMP_OFF";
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
      compensation_policy: input.compensationPolicy === "COMP_OFF" || input.compensationPolicy === "COMP_OFF_ONLY"
        ? "COMP_OFF_ONLY"
        : input.compensationPolicy === "EXTRA_PAY_OR_COMP_OFF"
          ? "EXTRA_PAY_OR_COMP_OFF"
          : "EXTRA_PAY",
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
  preMonthAlertDays?: number;
  maxConcurrentOff?: number;
  defaultShiftCoverPayMode?: string;
  lineNotifyChannelMode?: string | null;
  managerAlertEnabled?: boolean;
  managerAlertChannelMode?: string | null;
  managerAlertTargetId?: string | null;
  managerAlertTargetLabel?: string | null;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (lineIdRejected(input.managerAlertTargetId) || lineIdRejected(input.lineNotifyTargetId)) {
      return { ok: false, error: "รหัสบนลิงก์เว็บ chat.line.biz เป็นรหัสห้องแชทภายใน ไม่ใช่ Messaging API ID — กรุณากดปุ่ม '🔄 ซิงก์รายชื่อล่าสุด' แล้วเลือกชื่อจากรายการแทน" };
    }
    const base = {
      weekly_rest_days: input.weeklyRestDays,
      min_rest_hours_warning: input.minRestHoursWarning,
      promo_alert_days_before: input.promoAlertDaysBefore,
      line_notify_target_id: input.lineNotifyTargetId,
      line_notify_target_label: input.lineNotifyTargetLabel,
      pre_month_alert_days: input.preMonthAlertDays ?? 7,
      max_concurrent_off_per_branch: input.maxConcurrentOff ?? 2,
      default_shift_cover_pay_mode: input.defaultShiftCoverPayMode || "DEDUCT_PRO_RATA",
      updated_by: ctx.userId,
    };
    const extra: Record<string, unknown> = {};
    if (input.lineNotifyChannelMode !== undefined) extra.line_notify_channel_mode = input.lineNotifyChannelMode || null;
    if (input.managerAlertEnabled !== undefined) extra.manager_alert_enabled = input.managerAlertEnabled;
    if (input.managerAlertChannelMode !== undefined) extra.manager_alert_channel_mode = input.managerAlertChannelMode || "SUPTHAVEE_OA";
    if (input.managerAlertTargetId !== undefined) extra.manager_alert_target_id = input.managerAlertTargetId;
    if (input.managerAlertTargetLabel !== undefined) extra.manager_alert_target_label = input.managerAlertTargetLabel;
    const saved = await schemaAdmin().schema("fnb").from("wfm_brand_policies").update({ ...base, ...extra }).eq("brand_code", brand);
    if (saved.error && Object.keys(extra).length > 0 && /column/i.test(saved.error.message || "")) {
      const retry = await schemaAdmin().schema("fnb").from("wfm_brand_policies").update(base).eq("brand_code", brand);
      if (retry.error) return { ok: false, error: retry.error.message || "บันทึกนโยบายกะไม่สำเร็จ" };
      refresh();
      return { ok: true, warning: "บันทึกนโยบายเดิมแล้ว แต่คอลัมน์แจ้งเตือนผู้จัดตารางยังไม่มีในฐานข้อมูล" };
    }
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกนโยบายกะไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกนโยบายกะไม่สำเร็จ");
  }
}

export async function syncWfmLineTargetsAction(input: { brand: string }): Promise<{ ok: boolean; targets?: WfmLineGroup[]; syncedUsers?: number; syncedGroups?: number; error?: string }> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return { ok: false, error: access.error };
    const db = schemaAdmin();
    const people = rows((await db.schema("fnb").from("employees").select("id, nickname").eq("brand_code", brand).eq("employment_status", "ACTIVE").limit(400)).data);
    const now = new Date().toISOString();
    let syncedUsers = 0;
    let syncedGroups = 0;
    let tableError = "";
    const remember = async (row: Record<string, unknown>, kind: "USER" | "GROUP") => {
      const failed = await saveLineTarget({ ...row, updated_at: now });
      if (failed) {
        tableError = failed;
        return;
      }
      if (kind === "USER") syncedUsers += 1;
      else syncedGroups += 1;
    };
    const supthaveeToken = await loadLineChannelAccessToken();
    if (supthaveeToken) {
      const logs = await db.from("line_webhook_events_log").select("source_user_id, event_type, received_at").eq("source_type", "user").order("received_at", { ascending: false }).limit(150);
      const latest = new Map<string, { event: string; at: string }>();
      for (const row of rows(logs.data)) {
        const userId = text(row.source_user_id);
        if (!userId || latest.has(userId)) continue;
        latest.set(userId, { event: text(row.event_type).toLowerCase(), at: text(row.received_at) || now });
        if (latest.size >= 25) break;
      }
      for (const [userId, event] of latest) {
        if (tableError) break;
        if (event.event === "unfollow") {
          await db.schema("fnb").from("wfm_line_known_targets").update({ is_followed: false, last_event_type: "unfollow", last_active_at: event.at, updated_at: now }).eq("channel_mode", "SUPTHAVEE_OA").eq("target_id", userId);
          continue;
        }
        const profile = await fetchLineUserProfile(userId, supthaveeToken);
        const displayName = profile.displayName || userId;
        await remember({
          brand_code: brand,
          channel_mode: "SUPTHAVEE_OA",
          target_type: "USER",
          target_id: userId,
          display_name: displayName,
          picture_url: profile.pictureUrl,
          is_followed: true,
          linked_employee_id: linkedEmployeeId(displayName, people),
          last_event_type: event.event || "message",
          last_active_at: event.at,
        }, "USER");
      }
      const listed = await db.from("line_known_groups").select("group_id, group_name, last_message_preview, last_active_at").order("group_name", { ascending: true }).limit(80);
      const unnamed = rows(listed.data).filter((row) => text(row.last_message_preview) !== "leave" && (!text(row.group_name) || text(row.group_name) === text(row.group_id))).slice(0, 10);
      for (const row of unnamed) {
        if (tableError) break;
        const summary = await fetchLineGroupSummary(text(row.group_id), supthaveeToken);
        const name = summary.groupName || text(row.group_name) || text(row.group_id);
        if (summary.groupName) {
          await db.from("line_known_groups").update({ group_name: summary.groupName.slice(0, 200), picture_url: summary.pictureUrl, updated_at: now }).eq("group_id", text(row.group_id));
        }
        await remember({
          brand_code: brand,
          channel_mode: "SUPTHAVEE_OA",
          target_type: "GROUP",
          target_id: text(row.group_id),
          display_name: name,
          picture_url: summary.pictureUrl,
          is_followed: true,
          last_event_type: "group",
          last_active_at: text(row.last_active_at) || now,
        }, "GROUP");
      }
    }
    const channel = await db.schema("holding").from("line_channels").select("channel_access_token, is_active").eq("channel_code", wfmChannelCode(brand)).maybeSingle();
    const channelRow = channel.data && typeof channel.data === "object" ? channel.data as Record<string, unknown> : null;
    const brandToken = channelRow?.is_active === false ? "" : text(channelRow?.channel_access_token);
    if (brandToken) {
      const [oaUsers, oaGroups] = await Promise.all([
        db.schema("fnb").from("oa_known_users").select("line_user_id, display_name, picture_url, last_event_type, last_interacted_at, linked_employee_id").eq("brand_code", brand).order("last_interacted_at", { ascending: false }).limit(25),
        db.schema("fnb").from("oa_known_groups").select("group_id, group_name, last_seen_at").eq("brand_code", brand).order("group_name", { ascending: true }).limit(40),
      ]);
      for (const row of rows(oaUsers.data)) {
        if (tableError) break;
        const userId = text(row.line_user_id);
        if (text(row.last_event_type).toLowerCase() === "unfollow") {
          await db.schema("fnb").from("wfm_line_known_targets").update({ is_followed: false, last_event_type: "unfollow", updated_at: now }).eq("channel_mode", "BRAND_OA").eq("target_id", userId);
          continue;
        }
        const profile = await fetchLineUserProfile(userId, brandToken);
        const displayName = profile.displayName || text(row.display_name) || userId;
        await remember({
          brand_code: brand,
          channel_mode: "BRAND_OA",
          target_type: "USER",
          target_id: userId,
          display_name: displayName,
          picture_url: profile.pictureUrl || text(row.picture_url) || null,
          is_followed: true,
          linked_employee_id: text(row.linked_employee_id) || linkedEmployeeId(displayName, people),
          last_event_type: text(row.last_event_type) || "message",
          last_active_at: text(row.last_interacted_at) || now,
        }, "USER");
      }
      let repaired = 0;
      for (const row of rows(oaGroups.data)) {
        if (tableError) break;
        const id = text(row.group_id);
        let name = text(row.group_name);
        let picture: string | null = null;
        if (repaired < 10 && (!name || name === id)) {
          const summary = await fetchLineGroupSummary(id, brandToken);
          repaired += 1;
          if (summary.groupName) {
            name = summary.groupName;
            picture = summary.pictureUrl;
            await db.schema("fnb").from("oa_known_groups").update({ group_name: summary.groupName.slice(0, 200), last_seen_at: now }).eq("brand_code", brand).eq("group_id", id);
          }
        }
        await remember({
          brand_code: brand,
          channel_mode: "BRAND_OA",
          target_type: "GROUP",
          target_id: id,
          display_name: name || id,
          picture_url: picture,
          is_followed: true,
          last_event_type: "group",
          last_active_at: text(row.last_seen_at) || now,
        }, "GROUP");
      }
    }
    refresh();
    const targets = await loadWfmLineTargets(brand);
    if (tableError && (/relation .* does not exist/i.test(tableError) || /Could not find the table/i.test(tableError))) {
      return { ok: false, targets, syncedUsers, syncedGroups, error: "ยังไม่มีตาราง fnb.wfm_line_known_targets — รัน SQL สร้างตารางก่อนซิงก์ชื่อจาก LINE" };
    }
    if (tableError) return { ok: false, targets, syncedUsers, syncedGroups, error: tableError };
    return { ok: true, targets, syncedUsers, syncedGroups };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { ok: false, error: error instanceof Error ? error.message : "ซิงก์รายชื่อ LINE ไม่สำเร็จ" };
  }
}

export async function sendWfmPolicyTestLineAction(brand: string): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const locked = lockedBrand(ctx, brand);
    const access = await requireManager(ctx, locked);
    if (!access.ok) return access;
    const target = await lineTarget(locked);
    const sent = await pushFnbWfmText(locked, target.id, `ทดสอบแจ้งเตือนตารางกะ ${locked === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"} จาก ${ctx.displayActorName}`, target.channelMode);
    if (!sent.ok) return { ok: false, error: sent.error || "ส่งทดสอบไม่สำเร็จ" };
    return { ok: true, warning: sent.warning };
  } catch (error) {
    return fail(error, "ส่งทดสอบไม่สำเร็จ");
  }
}

export async function sendManagerDailyDigestTestAction(input: { brand: string; mode: "PING" | "TODAY_SUMMARY" }): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (input.mode === "PING") {
      const target = await lineTarget(brand);
      const sent = await pushFnbWfmText(brand, target.managerId || target.id, `ทดสอบแจ้งเตือนผู้จัดตารางกะ ${brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"} จาก ${ctx.displayActorName}`, target.managerId ? target.managerMode : target.channelMode);
      if (!sent.ok) return { ok: false, error: sent.error || "ส่งทดสอบไม่สำเร็จ" };
      return { ok: true, warning: sent.warning };
    }
    const sent = await buildAndSendDailyShiftChangeDigest({ brand, workDate: todayBangkok(), forceSendEvenIfNoChanges: true, skipDateLock: true });
    if (!sent.ok) return { ok: false, error: sent.error || "ส่งสรุปไม่สำเร็จ" };
    return { ok: true, warning: sent.warning };
  } catch (error) {
    return fail(error, "ส่งสรุปผู้จัดตารางไม่สำเร็จ");
  }
}

export async function getScheduleManageFlagAction(): Promise<{ canManage: boolean; canApprove: boolean; pendingCount?: number }> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, ctx.assignedBrandCode || "LUCKY_CUP");
    const people = await loadPeople(brand);
    const emp = people.employees.find((item) => item.user_id === ctx.userId);
    const canManage = Boolean(ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || emp?.can_manage_schedule === true);
    const canApprove = Boolean(canManage || emp?.can_approve_requests === true);
    if (!canManage && !canApprove) return { canManage, canApprove, pendingCount: 0 };
    const [shifts, advances] = await Promise.all([
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("branch_code, status").eq("brand_code", brand).limit(400),
      schemaAdmin().schema("fnb").from("wfm_advance_requests").select("primary_branch_code, status").eq("brand_code", brand).limit(400),
    ]);
    const codes = ctx.isSuperAdmin ? null : ctx.allowedBranchCodes;
    const allowed = (code: string) => !codes || codes.length === 0 || codes.includes(code);
    const waiting = (status: string) => !["APPROVED", "REJECTED", "CANCELLED", "ACKNOWLEDGED"].includes(status.toUpperCase());
    const pendingCount = rows(shifts.data).filter((row) => allowed(text(row.branch_code)) && waiting(text(row.status))).length
      + rows(advances.data).filter((row) => allowed(text(row.primary_branch_code)) && waiting(text(row.status))).length;
    return { canManage, canApprove, pendingCount };
  } catch {
    return { canManage: false, canApprove: false, pendingCount: 0 };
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

export async function getMyScheduleAndSwapWorkspaceAction(input?: { year?: number; month?: number }): Promise<{ data: WfmMyScheduleWorkspace | null; error: string | null }> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, ctx.assignedBrandCode || "LUCKY_CUP");
    const [people, branches] = await Promise.all([
      loadPeople(brand),
      schemaAdmin().schema("fnb").from("branches").select("branch_code, branch_name_th, brand_code, branch_status").eq("brand_code", brand).neq("branch_status", "INACTIVE").order("sort_order", { ascending: true }),
    ]);
    const mine = people.employees.find((item) => item.user_id === ctx.userId) ?? null;
    const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const [nowYear, nowMonth] = now.split("-").map(Number);
    const year = input?.year || nowYear || 2026;
    const month = input?.month || nowMonth || 1;
    const window = monthWindow(year, month);
    const branchRows = rows(branches.data).map((row) => ({ code: text(row.branch_code), name: text(row.branch_name_th) }));
    const allowed = mine && mine.branch_codes.length > 0 ? branchRows.filter((item) => mine.branch_codes.includes(item.code)) : branchRows;
    const allowedCodes = new Set((allowed.length > 0 ? allowed : branchRows).map((item) => item.code));
    const [assignments, requests, templates, advances, rosters] = await Promise.all([
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, roster_id, branch_code, work_date, shift_code, slot_no, start_time, end_time, break_minutes, shift_weight, planned_employee_id, vacated_from_employee_id, actual_employee_id, assignment_status, note, actual_check_in_at").gte("work_date", window.monthStart).lte("work_date", window.monthEnd),
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, brand_code, branch_code, request_type, requester_employee_id, source_assignment_id, target_date, target_end_date, source_shift_code, swap_with_employee_id, swap_target_assignment_id, leave_days_count, reason, status, reviewed_by_name, review_note, reviewed_at, cover_pay_mode, cover_deduction_mode, origin_source, partner_acknowledged_at, actual_check_in_at, created_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(400),
      schemaAdmin().schema("fnb").from("wfm_shift_templates").select("id, branch_code, shift_code, shift_name_th, start_time, end_time, break_minutes, normal_slot_count, max_promo_slot_count, is_special_only, badge_color, sort_order, is_active").eq("is_active", true),
      schemaAdmin().schema("fnb").from("wfm_advance_requests").select("id, request_no, brand_code, primary_branch_code, employee_id, advance_type, leave_subtype, start_date, end_date, unavailable_scope, days_count, reason, status, reviewed_by_name, review_note, created_at, reviewed_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(200),
      schemaAdmin().schema("fnb").from("wfm_monthly_rosters").select("id, brand_code, branch_code, roster_year, roster_month, status, extra_slots_enabled_dates, approval_note, approved_at").eq("brand_code", brand).eq("roster_year", year).eq("roster_month", month),
    ]);
    const assignmentRows = rows(assignments.data).map(mapAssignment).filter((row) => allowedCodes.has(row.branch_code));
    const requestRows = rows(requests.data).map(mapRequest);
    const visibleRequests = requestRows.filter((row) => row.requester_employee_id === mine?.id || row.swap_with_employee_id === mine?.id);
    return {
      data: {
        brand,
        year,
        month,
        employee: mine,
        coworkers: people.employees.filter((item) => item.is_rostered && item.id !== mine?.id),
        templates: rows(templates.data).map(mapTemplate).filter((row) => allowedCodes.has(row.branch_code)),
        assignments: assignmentRows,
        requests: visibleRequests,
        advanceRequests: rows(advances.data).map(mapAdvance).filter((row) => row.employee_id === mine?.id),
        monthLabel: `${month}/${year}`,
        branches: allowed.length > 0 ? allowed : branchRows,
        allowedBranchCodes: [...allowedCodes],
        rosters: rows(rosters.data).map(mapRoster),
        partnerAcks: requestRows.filter((row) => row.origin_source === "CHECKIN_DEVIATION" && row.requester_employee_id === mine?.id && !row.partner_acknowledged_at && !["REJECTED", "CANCELLED"].includes(row.status.toUpperCase())),
      },
      error: assignments.error?.message || requests.error?.message || null,
    };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "อ่านตารางกะของฉันไม่สำเร็จ" };
  }
}

export async function acknowledgeCheckinPartnerAction(requestId: string): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, ctx.assignedBrandCode || "LUCKY_CUP");
    const people = await loadPeople(brand);
    const mine = people.employees.find((item) => item.user_id === ctx.userId);
    if (!mine) return { ok: false, error: "ไม่พบบัญชีนี้ในทะเบียนพนักงาน" };
    const saved = await schemaAdmin().schema("fnb").from("wfm_shift_requests").update({
      partner_acknowledged_at: new Date().toISOString(),
    }).eq("id", requestId).eq("requester_employee_id", mine.id).eq("origin_source", "CHECKIN_DEVIATION");
    if (saved.error) return { ok: false, error: saved.error.message || "บันทึกรับทราบไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "บันทึกรับทราบไม่สำเร็จ");
  }
}

export async function listRosterDeviationCardsAction(brandCode: string): Promise<{ data: FnbRosterDeviationCard[]; error: string | null }> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, brandCode);
    const [people, requests] = await Promise.all([
      loadPeople(brand),
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("id, request_no, brand_code, branch_code, request_type, requester_employee_id, source_assignment_id, target_date, target_end_date, source_shift_code, swap_with_employee_id, swap_target_assignment_id, leave_days_count, reason, status, reviewed_by_name, review_note, reviewed_at, cover_pay_mode, cover_deduction_mode, origin_source, partner_acknowledged_at, actual_check_in_at, created_at").eq("brand_code", brand).order("created_at", { ascending: false }).limit(80),
    ]);
    const flags = actorFlags(ctx, people.employees);
    if (!flags.canApprove && !ctx.isSuperAdmin) return { data: [], error: null };
    const cards = rows(requests.data).map(mapRequest).filter((row) => {
      const status = row.status.toUpperCase();
      if (["APPROVED", "REJECTED", "CANCELLED"].includes(status)) return false;
      if ((status === "PENDING_EXEC_APPROVAL" || status === "PENDING_EXECUTIVE") && !ctx.isSuperAdmin) return false;
      return row.origin_source === "CHECKIN_DEVIATION" || row.origin_source === "GOVERNED_TAKEOVER" || ["SHIFT_SWAP", "DAY_OFF_SWAP", "SHIFT_COVER", "EXTRA_SHIFT_ADD"].includes(row.request_type);
    }).slice(0, 8).map((row) => {
      const planned = people.employees.find((item) => item.id === row.requester_employee_id);
      const actual = people.employees.find((item) => item.id === row.swap_with_employee_id);
      const when = row.actual_check_in_at ? new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(row.actual_check_in_at)) : "";
      return {
        id: row.id,
        requestNo: row.request_no,
        branchCode: row.branch_code,
        targetDate: row.target_date,
        shiftCode: row.source_shift_code || "",
        requestType: row.request_type,
        status: row.status,
        plannedName: planned?.nickname || "-",
        actualName: actual?.nickname || planned?.nickname || "-",
        checkInLabel: when,
        createdAt: row.created_at,
      };
    });
    return { data: cards, error: requests.error?.message ?? null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: [], error: error instanceof Error ? error.message : "อ่านรายการอนุมัติกะไม่สำเร็จ" };
  }
}

function inclusiveDays(start: string, end: string): number {
  let count = 0;
  let cursor = start;
  while (cursor <= end && count < 62) {
    count += 1;
    cursor = addDays(cursor, 1);
  }
  return count || 1;
}

async function logDispatch(row: Record<string, unknown>) {
  await schemaAdmin().schema("fnb").from("wfm_roster_dispatch_logs").insert(row);
}

export async function submitWfmAdvanceRequestAction(input: {
  brand: string;
  branchCode: string;
  employeeId: string;
  advanceType: string;
  leaveSubtype: string;
  startDate: string;
  endDate: string;
  unavailableScope: string;
  reason: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const people = await loadPeople(brand);
    const flags = actorFlags(ctx, people.employees);
    if (!flags.canManage && input.employeeId !== flags.actorEmployeeId) return { ok: false, error: "ส่งได้เฉพาะรายการของตนเอง" };
    const person = people.employees.find((item) => item.id === input.employeeId && item.status === "ACTIVE");
    if (!person) return { ok: false, error: "เลือกชื่อจากทะเบียนพนักงานเท่านั้น" };
    const reason = text(input.reason);
    if (!reason) return { ok: false, error: "กรอกเหตุผลทุกครั้ง" };
    if (!input.startDate) return { ok: false, error: "เลือกวันที่" };
    const endDate = input.endDate || input.startDate;
    const saved = await callFnbRpc("submit_wfm_advance_request", {
      p_actor_id: ctx.userId,
      p_brand_code: brand,
      p_branch_code: input.branchCode || person.primary_branch_code,
      p_employee_id: person.id,
      p_advance_type: input.advanceType,
      p_leave_subtype: input.leaveSubtype || "NONE",
      p_start_date: input.startDate,
      p_end_date: endDate,
      p_unavailable_scope: input.unavailableScope || "ALL_DAY",
      p_days_count: inclusiveDays(input.startDate, endDate),
      p_reason: reason,
      p_attachment_url: "",
    });
    const parsed = rpcOk(saved.data, saved.error, "ส่งคำขอลาล่วงหน้าไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "ส่งคำขอลาล่วงหน้าไม่สำเร็จ" };
    const target = await lineTarget(brand);
    let warning: string | undefined;
    if (target.id) {
      const sent = await pushFnbWfmText(brand, target.id, [
        `แจ้งลา/วันติดธุระล่วงหน้า ${text(parsed.body.request_no) || ""}`.trim(),
        `พนักงาน ${person.nickname}`,
        `สาขา ${input.branchCode || person.primary_branch_code}`,
        `ช่วง ${input.startDate} ถึง ${endDate}`,
        `เหตุผล ${reason}`,
        `ตรวจที่ ${withExternalBrowser(approveUrl(brand).replace("tab=requests", "tab=advance"))}`,
      ].join("\n"), target.channelMode);
      if (!sent.ok) warning = sent.error || "ส่ง LINE ไม่สำเร็จ";
      else if (sent.warning) warning = sent.warning;
    } else warning = "บันทึกคำขอแล้ว แต่ยังไม่ได้ผูกกลุ่ม LINE";
    await pingRosterManager(brand, "แจ้งลาด่วนวันนี้/พรุ่งนี้", input.branchCode || person.primary_branch_code, [
      `${person.nickname} · ${input.advanceType}`,
      `${input.startDate} ถึง ${endDate}`,
      reason,
    ], input.startDate, endDate);
    refresh();
    return { ok: true, warning, requestNo: text(parsed.body.request_no) };
  } catch (error) {
    return fail(error, "ส่งคำขอลาล่วงหน้าไม่สำเร็จ");
  }
}

export async function reviewWfmAdvanceRequestAction(input: {
  brand: string;
  requestId: string;
  decision: "APPROVED" | "ACKNOWLEDGED" | "REJECTED";
  reviewNote: string;
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const people = await loadPeople(brand);
    if (!actorFlags(ctx, people.employees).canApprove) return { ok: false, error: "บัญชีนี้อนุมัติคำขอไม่ได้" };
    if (!text(input.reviewNote)) return { ok: false, error: "กรอกเหตุผลการพิจารณา" };
    const saved = await callFnbRpc("review_wfm_advance_request", {
      p_request_id: input.requestId,
      p_decision: input.decision,
      p_review_note: text(input.reviewNote),
      p_reviewer_user_id: ctx.userId,
      p_reviewer_name: ctx.displayActorName,
    });
    const parsed = rpcOk(saved.data, saved.error, "บันทึกผลการพิจารณาไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "บันทึกผลการพิจารณาไม่สำเร็จ" };
    const listed = await schemaAdmin().schema("fnb").from("wfm_advance_requests").select("request_no, employee_id, reason, start_date, end_date").eq("id", input.requestId).maybeSingle();
    const row = listed.data && typeof listed.data === "object" ? listed.data as Record<string, unknown> : null;
    const decisionLabel = input.decision === "REJECTED" ? "ไม่อนุมัติ" : input.decision === "ACKNOWLEDGED" ? "รับทราบ" : "อนุมัติ";
    const target = await lineTarget(brand);
    let warning: string | undefined;
    if (target.id) {
      const sent = await pushFnbWfmText(brand, target.id, [
        `ผลแจ้งลาล่วงหน้า ${text(row?.request_no)}`,
        `${decisionLabel} โดย ${ctx.displayActorName}`,
        `พนักงาน ${employeeLabel(people.employees, text(row?.employee_id))}`,
        `ช่วง ${day(row?.start_date)} ถึง ${day(row?.end_date)}`,
        `เหตุผลผู้ขอ ${text(row?.reason)}`,
        `หมายเหตุ ${text(input.reviewNote)}`,
      ].join("\n"), target.channelMode);
      if (!sent.ok) warning = sent.error || "ส่ง LINE ไม่สำเร็จ";
      else await schemaAdmin().schema("fnb").from("wfm_advance_requests").update({ line_decision_notified_at: new Date().toISOString() }).eq("id", input.requestId);
    }
    refresh();
    return { ok: true, warning };
  } catch (error) {
    return fail(error, "บันทึกผลการพิจารณาไม่สำเร็จ");
  }
}

export async function assignEmployeePastelAction(input: { brand: string; employeeId: string; pastelCode: string }): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (!access.employees.some((item) => item.id === input.employeeId)) return { ok: false, error: "ไม่พบพนักงานในทะเบียนแบรนด์นี้" };
    const saved = await callFnbRpc("assign_or_recycle_employee_pastel", {
      p_employee_id: input.employeeId,
      p_brand_code: brand,
      p_is_active: true,
      p_preferred_pastel_code: input.pastelCode,
    });
    const parsed = rpcOk(saved.data, saved.error, "เปลี่ยนสีพาสเทลไม่สำเร็จ");
    if (!parsed.ok) return { ok: false, error: parsed.error || "เปลี่ยนสีพาสเทลไม่สำเร็จ" };
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "เปลี่ยนสีพาสเทลไม่สำเร็จ");
  }
}

export async function nudgeEmptyRosterAction(input: { brand: string; year: number; month: number; origin: string }): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    const window = monthWindow(input.year, input.month);
    const [branchList, templates, assignments, advances] = await Promise.all([
      schemaAdmin().schema("fnb").from("branches").select("branch_code, brand_code, branch_status").eq("brand_code", brand).neq("branch_status", "INACTIVE"),
      schemaAdmin().schema("fnb").from("wfm_shift_templates").select("id, branch_code, shift_code, shift_name_th, start_time, end_time, break_minutes, normal_slot_count, max_promo_slot_count, is_special_only, badge_color, sort_order, is_active").eq("is_active", true),
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("id, roster_id, branch_code, work_date, shift_code, slot_no, start_time, end_time, break_minutes, shift_weight, planned_employee_id, vacated_from_employee_id, actual_employee_id, assignment_status, note, actual_check_in_at").gte("work_date", window.monthStart).lte("work_date", window.monthEnd),
      schemaAdmin().schema("fnb").from("wfm_advance_requests").select("status").eq("brand_code", brand).limit(200),
    ]);
    const templateRows = rows(templates.data).map(mapTemplate);
    const assignmentRows = rows(assignments.data).map(mapAssignment);
    const gaps = rows(branchList.data).map((row) => {
      const code = text(row.branch_code);
      const counted = countOpenRosterSlots({ year: input.year, month: input.month, branchCode: code, templates: templateRows, assignments: assignmentRows });
      return `${code} ว่าง ${counted.empty}/${counted.total} ช่อง`;
    });
    const pending = rows(advances.data).filter((row) => openAdvance(text(row.status))).length;
    const link = withExternalBrowser(input.origin.startsWith("http") ? `${input.origin.replace(/\/$/, "")}/fnb/schedule?brand=${brand}&year=${input.year}&month=${input.month}` : approveUrl(brand));
    const message = [`⏰ เตรียมตารางงานเดือน ${input.month}/${input.year}`, ...gaps, `แจ้งลาล่วงหน้ารอตรวจ ${pending} รายการ`, `เปิดจัดตาราง ${link}`].join("\n");
    const target = await lineTarget(brand);
    let warning: string | undefined;
    if (target.id) {
      const sent = await pushFnbWfmText(brand, target.id, message, target.channelMode);
      await logDispatch({
        brand_code: brand,
        branch_code: text(rows(branchList.data)[0]?.branch_code),
        roster_year: input.year,
        roster_month: input.month,
        dispatch_type: "NUDGE_EMPTY_ROSTER",
        version_label: "EMPTY",
        recipient_line_target: target.id,
        delivery_status: sent.ok ? "SENT" : "FAILED",
        error_message: sent.ok ? null : sent.error,
        sent_by: ctx.userId,
        sent_at: new Date().toISOString(),
      });
      if (!sent.ok) warning = sent.error || "ส่งกลุ่ม LINE ไม่สำเร็จ";
    } else warning = "ยังไม่ได้ผูกกลุ่ม LINE";
    for (const person of access.employees.filter((item) => item.can_manage_schedule && item.line_user_id)) {
      const sent = await pushFnbWfmText(brand, person.line_user_id || "", message);
      await logDispatch({
        brand_code: brand,
        branch_code: person.primary_branch_code,
        roster_year: input.year,
        roster_month: input.month,
        dispatch_type: "NUDGE_EMPTY_ROSTER",
        version_label: "EMPTY",
        recipient_employee_id: person.id,
        recipient_line_target: person.line_user_id,
        delivery_status: sent.ok ? "SENT" : "FAILED",
        error_message: sent.ok ? null : sent.error,
        sent_by: ctx.userId,
        sent_at: new Date().toISOString(),
      });
    }
    return { ok: true, warning };
  } catch (error) {
    return fail(error, "ส่งแจ้งเตือนจัดตารางไม่สำเร็จ");
  }
}

export async function sendWfmRosterImagesAction(input: {
  brand: string;
  branchCode: string;
  year: number;
  month: number;
  origin: string;
  cards: { storagePath: string; employeeId: string | null; lineTarget: string; versionLabel: string; dispatchType: string; title: string }[];
}): Promise<Ok | Err> {
  try {
    const ctx = await gate();
    const brand = lockedBrand(ctx, input.brand);
    const access = await requireManager(ctx, brand);
    if (!access.ok) return access;
    if (!input.origin.startsWith("http")) return { ok: false, error: "ไม่พบที่อยู่เว็บสำหรับปุ่มในข้อความ" };
    const buttonUrl = withExternalBrowser(`${input.origin.replace(/\/$/, "")}/fnb/schedule?brand=${brand}&year=${input.year}&month=${input.month}&view=mine`);
    let failed = 0;
    for (const card of input.cards) {
      const path = card.storagePath.replace(/[^A-Za-z0-9/_.-]/g, "");
      const signed = await schemaAdmin().storage.from("fnb_operations").createSignedUrl(path, 14 * 24 * 60 * 60);
      const url = signed.data?.signedUrl || "";
      const sent = url ? await pushFnbRosterCard(brand, card.lineTarget, url, card.title, buttonUrl) : { ok: false, error: signed.error?.message || "สร้างลิงก์รูปไม่สำเร็จ" };
      if (!sent.ok) failed += 1;
      await logDispatch({
        brand_code: brand,
        branch_code: input.branchCode,
        roster_year: input.year,
        roster_month: input.month,
        dispatch_type: card.dispatchType === "BRANCH_MASTER_PNG" ? "BRANCH_MASTER_PNG" : "PERSONAL_ROSTER_CARD",
        version_label: card.versionLabel,
        recipient_employee_id: card.employeeId,
        recipient_line_target: card.lineTarget,
        image_storage_path: path,
        delivery_status: sent.ok ? "SENT" : "FAILED",
        error_message: sent.ok ? null : sent.error,
        sent_by: ctx.userId,
        sent_at: new Date().toISOString(),
      });
    }
    refresh();
    if (failed > 0) return { ok: false, error: `ส่งไม่สำเร็จ ${failed} รายการ` };
    return { ok: true };
  } catch (error) {
    return fail(error, "ส่งรูปตารางไม่สำเร็จ");
  }
}
