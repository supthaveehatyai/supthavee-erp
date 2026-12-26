import type { FnbBrandCode } from "@/types/fnb";

export type WfmEmploymentType = "FULL_TIME_MONTHLY" | "PART_TIME_HOURLY" | "DAILY_WAGE";

export type WfmDayAvailability = "ALL" | "OFF" | "MORNING_ONLY" | "AFTERNOON_ONLY";

export type WfmWeeklyAvailability = Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", WfmDayAvailability>;

const WEEK_KEYS = ["0", "1", "2", "3", "4", "5", "6"] as const;
const DAY_MODES = new Set<WfmDayAvailability>(["ALL", "OFF", "MORNING_ONLY", "AFTERNOON_ONLY"]);

export function normalizeWeeklyAvailability(raw: unknown): WfmWeeklyAvailability {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const next = {} as WfmWeeklyAvailability;
  for (const key of WEEK_KEYS) {
    const mode = String(source[key] ?? "ALL").trim().toUpperCase() as WfmDayAvailability;
    next[key] = DAY_MODES.has(mode) ? mode : "ALL";
  }
  return next;
}

export type WfmRosterEmployee = {
  id: string;
  username: string;
  nickname: string;
  full_name: string;
  employment_type: WfmEmploymentType | string;
  status: string;
  branch_codes: string[];
  primary_branch_code: string;
  user_id: string | null;
  is_rostered: boolean;
  can_manage_schedule: boolean;
  can_approve_requests: boolean;
  badge_color_hex: string | null;
  comp_off_balance: number;
  line_user_id: string | null;
  pastel_code: string | null;
  pastel_bg_hex: string;
  pastel_text_hex: string;
  pastel_border_hex: string;
  holds_active_color: boolean;
  scheduled_last_work_date: string | null;
  weekly_availability: WfmWeeklyAvailability;
  availability_note: string;
  double_shift_hourly_rate: number | null;
};

export type WfmBrandPolicy = {
  brand_code: string;
  brand_display_name: string;
  payroll_cutoff_day: number;
  weekly_rest_days: number;
  min_rest_hours_warning: number;
  late_grace_minutes: number;
  promo_alert_days_before: number;
  pre_month_alert_days: number;
  max_concurrent_off_per_branch: number;
  default_shift_cover_pay_mode: string;
  line_notify_target_id: string | null;
  line_notify_target_label: string | null;
  line_notify_channel_mode?: string;
  manager_alert_enabled?: boolean;
  manager_alert_channel_mode?: string;
  manager_alert_target_id?: string | null;
  manager_alert_target_label?: string | null;
  last_daily_digest_date?: string | null;
};

export type WfmShiftTemplate = {
  id: string;
  branch_code: string;
  shift_code: string;
  shift_name_th: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  normal_slot_count: number;
  max_promo_slot_count: number;
  is_special_only: boolean;
  badge_color: string | null;
  sort_order: number;
  is_active: boolean;
};

export type WfmBrandHoliday = {
  id: string;
  brand_code: string;
  holiday_date: string;
  holiday_name_th: string;
  compensation_policy: string;
  ft_extra_pay_multiplier: number;
  pt_pay_multiplier: number;
  pt_flat_bonus_thb: number;
  is_active: boolean;
  notes: string;
};

export type WfmMarketingCampaign = {
  id: string;
  brand_code: string;
  branch_codes: string[];
  campaign_title: string;
  campaign_type: string;
  start_date: string;
  end_date: string;
  banner_color: string;
  staff_prep_note: string;
  alert_days_before: number;
  requires_extra_staff: boolean;
  poster_image_url: string | null;
  poster_storage_path: string | null;
  customer_line_message: string;
  line_channel_code: string;
  line_broadcast_status: string;
  line_broadcast_sent_at: string | null;
  is_active: boolean;
};

export type WfmMonthlyRoster = {
  id: string;
  brand_code: string;
  branch_code: string;
  roster_year: number;
  roster_month: number;
  status: string;
  extra_slots_enabled_dates: string[];
  approval_note: string;
  approved_at: string | null;
};

export type WfmRosterAssignment = {
  id: string;
  roster_id: string;
  branch_code: string;
  work_date: string;
  shift_code: string;
  slot_no: number;
  start_time: string;
  end_time: string;
  break_minutes: number;
  shift_weight: number;
  planned_employee_id: string | null;
  vacated_from_employee_id: string | null;
  actual_employee_id: string | null;
  assignment_status: string;
  note: string;
  actual_check_in_at: string | null;
};

export type WfmShiftRequest = {
  id: string;
  request_no: string;
  brand_code: string;
  branch_code: string;
  request_type: string;
  requester_employee_id: string;
  source_assignment_id: string | null;
  target_date: string;
  target_end_date: string | null;
  source_shift_code: string | null;
  swap_with_employee_id: string | null;
  swap_target_assignment_id: string | null;
  leave_days_count: number;
  reason: string;
  status: string;
  reviewed_by_name: string;
  review_note: string;
  reviewed_at: string | null;
  cover_pay_mode: string;
  cover_deduction_mode: string;
  origin_source: string;
  partner_acknowledged_at: string | null;
  actual_check_in_at: string | null;
  created_at?: string | null;
};

export type WfmLineGroup = {
  group_id: string;
  group_name: string;
  source?: "SUPTHAVEE_OA" | "BRAND_OA";
  target_type?: "USER" | "GROUP";
  last_active_at?: string | null;
};

export type WfmBranchOption = {
  code: string;
  name: string;
};

export type WfmLeaveTotals = {
  sick: number;
  personal: number;
  vacation: number;
  comp_off: number;
  absence: number;
};

export type WfmEmployeeMonthSummary = {
  employee_id: string;
  shifts_by_branch: Record<string, number>;
  normal_shifts: number;
  extra_shifts_over_weekly_rest: number;
  holiday_shifts: number;
  net_hours: number;
  double_shift_hours: number;
  shift_count: number;
  leave_days: WfmLeaveTotals;
  warnings: string[];
};

export type WfmAttendanceCheckin = {
  branch_code: string;
  work_date: string;
  shift_slot: string;
  employee_id: string;
  staff_name: string;
  checked_in_at: string | null;
  match_status: string;
  replaced_employee_id: string | null;
  deviation_type: string;
  linked_request_id: string | null;
  deviation_reason: string;
  approval_status: string;
};

export type WfmScheduleWorkspace = {
  brand: FnbBrandCode;
  year: number;
  month: number;
  branchCode: string;
  branches: WfmBranchOption[];
  employees: WfmRosterEmployee[];
  templates: WfmShiftTemplate[];
  holidays: WfmBrandHoliday[];
  campaigns: WfmMarketingCampaign[];
  rosters: WfmMonthlyRoster[];
  assignments: WfmRosterAssignment[];
  checkins: WfmAttendanceCheckin[];
  requests: WfmShiftRequest[];
  lineGroups: WfmLineGroup[];
  policy: WfmBrandPolicy | null;
  advanceRequests: WfmAdvanceRequest[];
  palette: WfmPastelSwatch[];
  rosterAlert: WfmRosterAlert | null;
  actorEmployeeId: string | null;
  canManage: boolean;
  canApprove: boolean;
  isSuperAdmin: boolean;
  pendingCount: number;
};

export type WfmMyScheduleWorkspace = {
  brand: FnbBrandCode;
  year: number;
  month: number;
  employee: WfmRosterEmployee | null;
  coworkers: WfmRosterEmployee[];
  templates: WfmShiftTemplate[];
  assignments: WfmRosterAssignment[];
  requests: WfmShiftRequest[];
  advanceRequests: WfmAdvanceRequest[];
  monthLabel: string;
  branches: WfmBranchOption[];
  allowedBranchCodes: string[];
  rosters: WfmMonthlyRoster[];
  partnerAcks: WfmShiftRequest[];
};

export type FnbCheckinSeat = {
  employeeId: string;
  nickname: string;
  assignmentId: string;
  branchCode: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  alreadyCheckedIn?: boolean;
  userId?: string;
  currentlyInLiveCrew?: boolean;
  checkedInTimeTh?: string;
};

export type FnbTakeoverMode = "FULL_SHIFT_MISTAKE" | "MID_SHIFT_HANDOVER";

export type FnbTakeoverApproverOption = {
  userId: string;
  employeeId: string;
  nickname: string;
  fullNameTh: string;
  roleLabel: string;
  tier: "MANAGER_PIN" | "COWORKER_WITNESS_PIN";
};

export type FnbShiftTakeoverPayload = {
  takeoverMode: FnbTakeoverMode;
  ownerAbsentEmergency: boolean;
  ownerPin?: string;
  approverUserId: string;
  approverPin: string;
};

export type FnbDailyCheckinContext = {
  plannedBranchCode: string;
  plannedShiftSlot: "SHIFT_1" | "SHIFT_2" | "";
  plannedStart: string;
  plannedEnd: string;
  plannedLabel: string;
  seats: FnbCheckinSeat[];
  alreadyInOtherSlot?: boolean;
  extraAuthorizedBranches?: string[];
};

export type FnbRosterDeviationCard = {
  id: string;
  requestNo: string;
  branchCode: string;
  targetDate: string;
  shiftCode: string;
  requestType: string;
  status: string;
  plannedName: string;
  actualName: string;
  checkInLabel: string;
  createdAt?: string | null;
};

export type WfmPastelSwatch = {
  pastel_code: string;
  pastel_name_th: string;
  bg_hex: string;
  text_hex: string;
  border_hex: string;
  sort_order: number;
};

export type WfmAdvanceRequest = {
  id: string;
  request_no: string;
  brand_code: string;
  primary_branch_code: string;
  employee_id: string;
  advance_type: string;
  leave_subtype: string;
  start_date: string;
  end_date: string;
  unavailable_scope: string;
  days_count: number;
  reason: string;
  status: string;
  reviewed_by_name: string;
  review_note: string;
  created_at?: string | null;
  reviewed_at?: string | null;
};

export type WfmRosterGap = {
  branch_code: string;
  empty_slots: number;
  total_slots: number;
};

export type WfmRosterAlert = {
  year: number;
  month: number;
  visible: boolean;
  gaps: WfmRosterGap[];
  pending_advance: number;
};

export type WfmPromoAlert = {
  id: string;
  campaign_title: string;
  start_date: string;
  end_date: string;
  banner_color: string;
  staff_prep_note: string;
  poster_image_url: string | null;
  branch_codes: string[];
};

export type WfmLineQuota = {
  limited: boolean;
  quota: number | null;
  used: number | null;
  remaining: number | null;
  error: string | null;
};

export const WFM_REQUEST_TYPES = [
  { code: "SHIFT_SWAP", label: "แลกกะกัน 2 ทาง", needsPartner: true, isLeave: false },
  { code: "SHIFT_COVER", label: "ให้เพื่อนขึ้นกะแทน 1 ทาง", needsPartner: true, isLeave: false },
  { code: "DAY_OFF_SWAP", label: "สลับวันหยุด", needsPartner: true, isLeave: false },
  { code: "SICK_LEAVE", label: "ลาป่วย", needsPartner: false, isLeave: true },
  { code: "PERSONAL_LEAVE", label: "ลากิจ", needsPartner: false, isLeave: true },
  { code: "VACATION_LEAVE", label: "ลาพักร้อน", needsPartner: false, isLeave: true },
  { code: "COMP_OFF_LEAVE", label: "หยุดชดเชย", needsPartner: false, isLeave: true },
  { code: "ABSENCE", label: "ขาดงาน", needsPartner: false, isLeave: true },
] as const;

export function wfmRequestLabel(code: string): string {
  return WFM_REQUEST_TYPES.find((item) => item.code === code)?.label ?? code;
}

export function wfmEmploymentLabel(type: string): string {
  if (type === "PART_TIME_HOURLY") return "PT ชม.";
  if (type === "DAILY_WAGE") return "รายวัน";
  return "ประจำ";
}

export const WFM_ADVANCE_TYPES = [
  { code: "PREFERRED_WEEKLY_OFF", label: "ขอล็อกวันหยุดประจำสัปดาห์ล่วงหน้า" },
  { code: "ADVANCE_LEAVE", label: "ขอใช้สิทธิ์ลาล่วงหน้า" },
  { code: "PT_UNAVAILABLE", label: "พาร์ทไทม์แจ้งติดเรียน/ติดสอบ" },
] as const;

export const WFM_LEAVE_SUBTYPES = [
  { code: "PERSONAL", label: "ลากิจ" },
  { code: "VACATION", label: "พักร้อน" },
  { code: "COMP_OFF", label: "ใช้วันหยุดชดเชย" },
  { code: "MEDICAL", label: "นัดพบแพทย์" },
  { code: "UNPAID", label: "ลาไม่รับค่าจ้าง" },
] as const;

export const WFM_UNAVAILABLE_SCOPES = [
  { code: "ALL_DAY", label: "ทั้งวัน" },
  { code: "MORNING", label: "เฉพาะกะเช้า" },
  { code: "AFTERNOON", label: "เฉพาะกะบ่าย" },
] as const;

export function wfmAdvanceLabel(code: string): string {
  return WFM_ADVANCE_TYPES.find((item) => item.code === code)?.label ?? code;
}

export function wfmLeaveSubtypeLabel(code: string): string {
  return WFM_LEAVE_SUBTYPES.find((item) => item.code === code)?.label ?? "";
}

export function wfmChannelCode(brand: FnbBrandCode): string {
  return brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP";
}
