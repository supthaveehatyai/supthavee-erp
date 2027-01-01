import "server-only";

import { addFnbCalendarDays } from "@/lib/fnb/date-format";
import { asRows, num, text, todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { bangkokNowParts, normalizeStorefrontHours } from "@/lib/holding/storefront-hours";
import { pushFnbGroupText } from "@/lib/line/fnb-shortage-line";
import { loadLineChannelAccessToken, pushLineMessages, replyLineMessages } from "@/lib/line/line-oa";
import type { SystemLineOutcome } from "@/lib/system/server/line-slip-to-draft";

const DEFAULT_GROUP_ID = "Cc599ced56932fa8e8a56b61febcbd38e";
const DEFAULT_GROUP_LABEL = "จัสมินพลัส-ระบบภายใน";
const SALES_COMMAND = /^#(สรุปยอด|สรุปยอดขาย|ยอดขายร้านน้ำ|ยอดขายวันนี้)(?:\s+([\s\S]*))?$/i;
const VERIFIED_STATUSES = new Set(["VERIFIED_BY_CO_WORKER", "PENDING_MANAGER_SOLO"]);
const COUNTED_STATUSES = new Set(["PENDING_CO_WORKER", "PENDING_MANAGER_SOLO", "VERIFIED_BY_CO_WORKER"]);

type BrandFilter = "LUCKY_CUP" | "CHATORN" | null;

type SalesDigestConfig = {
  isEnabled: boolean;
  channelCode: string;
  targetGroupId: string;
  targetGroupLabel: string;
  slaMinutesAfterClose: number;
  token: string | null;
};

type ClosingRow = Record<string, unknown>;

type DigestBranch = {
  branchCode: string;
  brandCode: string;
  branchNameTh: string;
  branchStatus: string;
  isPreOpening: boolean;
  isHolidayClosed: boolean;
  isOpenOnDate: boolean;
  isBrandTrialPaused: boolean;
  isRequiredGate: boolean;
  isVerifiedClosed: boolean;
  morning: ClosingRow | null;
  afternoon: ClosingRow | null;
  s2CrewCount: number;
  s2CrewNames: string[];
  closingTime: string;
  morningSales: number;
  afternoonSales: number;
  totalNetSales: number;
  totalOrders: number;
  totalCups: number;
  cash: number;
  qr: number;
  lineman: number;
  grab: number;
  webapp: number;
  cashVariance: number;
  depositLabel: string;
  depositAmount: number;
  mtdNetSales: number;
  pendingLabel: string;
  holidayNote: string;
  calendarCustomClose: string;
  branchLineGroupId: string;
  branchLineChannelCode: string;
  holidayOverrideMode: string;
  holidayOverrideStart: string;
  holidayOverrideEnd: string;
  holidayOverrideClose: string;
  isHoursPublished: boolean;
  storefrontHoursJson: unknown;
  closingTimeRaw: string;
  shift2End: string;
};

export type FnbDailySalesDigestSnapshot = {
  workDate: string;
  branches: DigestBranch[];
  lucky: DigestBrandTotals;
  chatorn: DigestBrandTotals;
  totalNetSales: number;
  totalOrders: number;
  totalCups: number;
  morningSales: number;
  afternoonSales: number;
  mtdNetSales: number;
};

type DigestBrandTotals = {
  brandCode: "LUCKY_CUP" | "CHATORN";
  totalNetSales: number;
  mtdNetSales: number;
  branches: DigestBranch[];
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function money(value: number): string {
  return `฿${round2(value).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function clockOf(value: unknown, fallback: string): string {
  const match = text(value).match(/^(\d{1,2}):(\d{2})/);
  if (!match) return fallback;
  return `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
}

function minutesOf(hhmm: string): number {
  const match = hhmm.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return 20 * 60 + 30;
  return Number(match[1]) * 60 + Number(match[2]);
}

function bangkokWeekday(workDate: string): number {
  const date = new Date(`${workDate}T12:00:00+07:00`);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Bangkok", weekday: "short" }).format(date);
  return ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[weekday] ?? 0;
}

function thaiDate(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${Number(match[1]) + 543}`;
}

function crewMembers(value: unknown): { key: string; name: string }[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item === "object").map((item) => {
    const row = item as Record<string, unknown>;
    const name = text(row.staff_name) || text(row.nickname) || text(row.full_name_th);
    const key = text(row.user_id) || text(row.employee_id) || name;
    return { key, name: name || key };
  }).filter((item) => item.key);
}

function isEmptyDraft(row: ClosingRow | undefined): boolean {
  if (!row) return true;
  const status = text(row.status);
  const verification = text(row.verification_status);
  return status === "DRAFT" && num(row.net_sales_inc_vat) === 0 && verification !== "VERIFIED_BY_CO_WORKER" && verification !== "PENDING_CO_WORKER";
}

function countsTowardDaily(row: ClosingRow | null): boolean {
  if (!row) return false;
  return text(row.status) !== "DRAFT" || COUNTED_STATUSES.has(text(row.verification_status));
}

function mtdEligible(row: ClosingRow): boolean {
  const verification = text(row.verification_status);
  if (VERIFIED_STATUSES.has(verification)) return true;
  return text(row.status) === "SUBMITTED" && num(row.net_sales_inc_vat) > 0;
}

async function listAll(query: (from: number, to: number) => Promise<{ data: unknown; error: { message?: string } | null }>): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const listed = await query(from, from + 999);
    if (listed.error) throw new Error(listed.error.message || "อ่านข้อมูลไม่สำเร็จ");
    const page = asRows(listed.data);
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function resolvePushToken(channelCode: string): Promise<string | null> {
  const listed = await schemaAdmin().schema("holding").from("line_channels").select("channel_access_token,is_active").eq("channel_code", channelCode).maybeSingle();
  const row = listed.data as { channel_access_token?: string; is_active?: boolean } | null;
  if (row?.channel_access_token && row.is_active !== false) return row.channel_access_token.trim();
  return loadLineChannelAccessToken();
}

export async function loadSalesDigestConfig(): Promise<SalesDigestConfig> {
  const listed = await schemaAdmin().schema("holding").from("system_integrations").select("integration_key,is_enabled,config_json").eq("integration_key", "FNB_DAILY_SALES_LINE_DIGEST").maybeSingle();
  const row = listed.data as { is_enabled?: boolean; config_json?: Record<string, unknown> } | null;
  const config = row?.config_json && typeof row.config_json === "object" ? row.config_json : {};
  const channelCode = text(config.channel_code) || "SUPTHAVEE_MAIN";
  const sla = num(config.sla_minutes_after_close);
  return {
    isEnabled: row ? row.is_enabled !== false : true,
    channelCode,
    targetGroupId: text(config.target_group_id) || DEFAULT_GROUP_ID,
    targetGroupLabel: text(config.target_group_label) || DEFAULT_GROUP_LABEL,
    slaMinutesAfterClose: sla > 0 ? sla : 30,
    token: await resolvePushToken(channelCode),
  };
}

function depositOf(afternoon: ClosingRow | null): { label: string; amount: number } {
  const channel = text(afternoon?.deposit_channel);
  const label = channel === "SEVEN_ELEVEN_EOD" ? "ฝาก 7-11" : channel === "BANK_DIRECT" ? "ฝากธนาคาร" : channel === "SAFE_OVERNIGHT" ? "เก็บเซฟร้าน" : channel || "-";
  const counted = num(afternoon?.actual_drawer_total_cash) || num(afternoon?.drawer_total_cash_counted);
  const float = num(afternoon?.opening_float_amount) || 1200;
  const amount = num(afternoon?.seven_eleven_deposit_amount) || num(afternoon?.bank_deposit_amount) || Math.max(0, round2(counted - float));
  return { label, amount };
}

function closingTimeOf(branch: DigestBranch, workDate: string): string {
  const weekday = String(bangkokWeekday(workDate));
  const overrideActive = branch.holidayOverrideMode === "CUSTOM_HOURS"
    && branch.holidayOverrideStart
    && branch.holidayOverrideEnd
    && branch.holidayOverrideStart <= workDate
    && branch.holidayOverrideEnd >= workDate;
  if (branch.calendarCustomClose) return clockOf(branch.calendarCustomClose, "20:30");
  if (overrideActive && branch.holidayOverrideClose) return clockOf(branch.holidayOverrideClose, "20:30");
  if (branch.isHoursPublished) {
    const hours = normalizeStorefrontHours(branch.storefrontHoursJson);
    const close = hours.days[weekday]?.close;
    if (close) return clockOf(close, "20:30");
  }
  if (branch.closingTimeRaw) return clockOf(branch.closingTimeRaw, "20:30");
  if (branch.shift2End) return clockOf(branch.shift2End, "20:30");
  return "20:30";
}

function pendingLabelOf(branch: DigestBranch): string {
  if (branch.isPreOpening) return "⚪ ยังไม่เปิดสาขา";
  if (branch.isHolidayClosed) return branch.holidayNote ? `🏖️ ปิดร้านวันหยุด (${branch.holidayNote})` : "⚪ ปิดวันหยุด";
  if (branch.isBrandTrialPaused) return "⚪ พักทดลองแบรนด์";
  if (branch.isVerifiedClosed) return "✅ ปิดยอดครบ";
  const afternoonStatus = text(branch.afternoon?.verification_status);
  const morningStatus = text(branch.morning?.verification_status);
  if (afternoonStatus === "PENDING_CO_WORKER" || morningStatus === "PENDING_CO_WORKER") return "⏳ รอคู่กะยืนยัน PIN";
  if (!branch.afternoon) return "⚪ ยังไม่ปิดยอดกะบ่าย";
  return "⚪ ยังไม่ปิดยอดกะบ่าย";
}

export async function buildFnbDailySalesDigestSnapshot(workDate: string, brandFilter?: BrandFilter): Promise<FnbDailySalesDigestSnapshot> {
  const date = workDate.slice(0, 10);
  const db = schemaAdmin().schema("fnb");
  const monthStart = `${date.slice(0, 7)}-01`;
  let calendarRows: Record<string, unknown>[] = [];
  try {
    const calendarListed = await schemaAdmin().schema("holding").from("enterprise_calendar_days")
      .select("scope_code,calendar_date,title_th,operating_mode,branch_codes,custom_close_time,is_active")
      .eq("calendar_date", date)
      .eq("is_active", true)
      .in("scope_code", ["LUCKY_CUP", "CHATORN"])
      .limit(40);
    if (!calendarListed.error) calendarRows = asRows(calendarListed.data);
  } catch {
    calendarRows = [];
  }
  const [branchRows, policyListed, closingRows, menuRows, rosterRows, mtdRows] = await Promise.all([
    listAll((from, to) => db.from("branches").select("branch_code, brand_code, branch_name_th, branch_status, is_active, target_open_date, closing_time, shift_2_end, is_hours_published, storefront_hours_json, holiday_override_start, holiday_override_end, holiday_override_mode, holiday_override_close, branch_line_group_id, branch_line_channel_code, sort_order").order("sort_order", { ascending: true }).range(from, to)),
    db.from("store_ops_policies").select("brand_code, pause_overdue_backfill_alert").limit(20),
    listAll((from, to) => db.from("shift_closings").select("id, branch_code, shift_type, status, verification_status, staff_name, maker_name, checker_name, order_count, gross_sales, discount_total, net_sales_inc_vat, cash_pos_amount, qr_amount, lineman_gross_amount, grab_gross_amount, webapp_amount, opening_float_amount, expected_drawer_cash, actual_drawer_total_cash, drawer_total_cash_counted, cash_variance, cash_variance_reason, deposit_channel, seven_eleven_deposit_amount, bank_deposit_amount, total_cups_items_sold, keyed_menu_total_qty, updated_at").eq("work_date", date).range(from, to)),
    listAll((from, to) => db.from("shift_menu_sales").select("branch_code, shift_type, qty_sold, is_topping_addon").eq("work_date", date).range(from, to)),
    listAll((from, to) => db.from("shift_crew_rosters").select("branch_code, shift_slot, crew_members_json").eq("work_date", date).range(from, to)),
    listAll((from, to) => db.from("shift_closings").select("branch_code, verification_status, net_sales_inc_vat, status").gte("work_date", monthStart).lte("work_date", date).range(from, to)),
  ]);
  const policyMap = new Map<string, boolean>();
  if (!policyListed.error) {
    for (const row of asRows(policyListed.data)) policyMap.set(text(row.brand_code), row.pause_overdue_backfill_alert === true);
  }
  const weekday = bangkokWeekday(date);
  const branches: DigestBranch[] = [];
  for (const row of branchRows) {
    if (row.is_active === false || text(row.branch_status) === "INACTIVE") continue;
    const brandCode = text(row.brand_code);
    if (brandFilter && brandCode !== brandFilter) continue;
    const branchCode = text(row.branch_code);
    const targetOpen = text(row.target_open_date).slice(0, 10);
    const holidayStart = text(row.holiday_override_start).slice(0, 10);
    const holidayEnd = text(row.holiday_override_end).slice(0, 10);
    const holidayMode = text(row.holiday_override_mode);
    const hours = normalizeStorefrontHours(row.storefront_hours_json);
    const isPreOpening = text(row.branch_status) === "PIPELINE" || text(row.branch_status) === "PRE_OPENING" || Boolean(targetOpen && targetOpen > date);
    const calendarHit = calendarRows.find((item) => {
      if (text(item.scope_code) !== brandCode) return false;
      const codes = Array.isArray(item.branch_codes) ? item.branch_codes.map((code) => text(code)).filter(Boolean) : [];
      return codes.length === 0 || codes.includes(branchCode);
    });
    const calendarClosed = text(calendarHit?.operating_mode) === "STORE_CLOSED";
    const calendarCustomClose = text(calendarHit?.operating_mode) === "CUSTOM_HOURS" ? text(calendarHit?.custom_close_time) : "";
    const holidayNote = calendarClosed ? text(calendarHit?.title_th) : "";
    const isHolidayClosed = calendarClosed
      || (holidayMode === "CLOSED" && Boolean(holidayStart) && Boolean(holidayEnd) && holidayStart <= date && holidayEnd >= date)
      || (row.is_hours_published === true && hours.days[String(weekday)]?.closed === true);
    const isOpenOnDate = !isPreOpening && !isHolidayClosed && text(row.branch_status) === "ACTIVE";
    const isBrandTrialPaused = policyMap.get(brandCode) === true;
    const isRequiredGate = isOpenOnDate && !isBrandTrialPaused;
    const morningRaw = closingRows.find((item) => text(item.branch_code) === branchCode && text(item.shift_type) === "MORNING");
    const afternoonRaw = closingRows.find((item) => text(item.branch_code) === branchCode && text(item.shift_type) === "AFTERNOON");
    const morning = isEmptyDraft(morningRaw) ? null : morningRaw ?? null;
    const afternoon = afternoonRaw ?? null;
    const s2Members = crewMembers(rosterRows.find((item) => text(item.branch_code) === branchCode && text(item.shift_slot) === "SHIFT_2")?.crew_members_json);
    const s2Keys = new Set(s2Members.map((item) => item.key));
    const morningOk = !morning || text(morning.verification_status) === "VERIFIED_BY_CO_WORKER" || text(morning.verification_status) === "PENDING_MANAGER_SOLO";
    const afternoonVerifiedByPair = Boolean(afternoon && text(afternoon.verification_status) === "VERIFIED_BY_CO_WORKER");
    const afternoonVerifiedSolo = Boolean(afternoon && text(afternoon.verification_status) === "PENDING_MANAGER_SOLO" && s2Keys.size <= 1);
    const isVerifiedClosed = morningOk && (afternoonVerifiedByPair || afternoonVerifiedSolo);
    const countedMorning = countsTowardDaily(morning) ? morning : null;
    const countedAfternoon = countsTowardDaily(afternoon) ? afternoon : null;
    const morningSales = num(countedMorning?.net_sales_inc_vat);
    const afternoonSales = num(countedAfternoon?.net_sales_inc_vat);
    const cupsFromClosing = num(countedMorning?.total_cups_items_sold) + num(countedAfternoon?.total_cups_items_sold);
    const keyedCups = num(countedMorning?.keyed_menu_total_qty) + num(countedAfternoon?.keyed_menu_total_qty);
    const menuCups = menuRows.filter((item) => text(item.branch_code) === branchCode && item.is_topping_addon !== true).reduce((sum, item) => sum + num(item.qty_sold), 0);
    const cashVariance = countedAfternoon && num(countedAfternoon.expected_drawer_cash) > 0
      ? round2(num(countedAfternoon.actual_drawer_total_cash) - num(countedAfternoon.expected_drawer_cash))
      : round2(num(countedMorning?.cash_variance) + num(countedAfternoon?.cash_variance));
    const deposit = depositOf(countedAfternoon);
    const mtdNetSales = mtdRows.filter((item) => text(item.branch_code) === branchCode && mtdEligible(item)).reduce((sum, item) => sum + num(item.net_sales_inc_vat), 0);
    const branch: DigestBranch = {
      branchCode,
      brandCode,
      branchNameTh: text(row.branch_name_th) || branchCode,
      branchStatus: text(row.branch_status),
      isPreOpening,
      isHolidayClosed,
      isOpenOnDate,
      isBrandTrialPaused,
      isRequiredGate,
      isVerifiedClosed,
      morning,
      afternoon,
      s2CrewCount: s2Keys.size,
      s2CrewNames: [...new Set(s2Members.map((item) => item.name).filter(Boolean))],
      closingTime: "20:30",
      morningSales,
      afternoonSales,
      totalNetSales: round2(morningSales + afternoonSales),
      totalOrders: num(countedMorning?.order_count) + num(countedAfternoon?.order_count),
      totalCups: cupsFromClosing || keyedCups || menuCups,
      cash: num(countedMorning?.cash_pos_amount) + num(countedAfternoon?.cash_pos_amount),
      qr: num(countedMorning?.qr_amount) + num(countedAfternoon?.qr_amount),
      lineman: num(countedMorning?.lineman_gross_amount) + num(countedAfternoon?.lineman_gross_amount),
      grab: num(countedMorning?.grab_gross_amount) + num(countedAfternoon?.grab_gross_amount),
      webapp: num(countedMorning?.webapp_amount) + num(countedAfternoon?.webapp_amount),
      cashVariance,
      depositLabel: deposit.label,
      depositAmount: deposit.amount,
      mtdNetSales: round2(mtdNetSales),
      pendingLabel: "",
      holidayNote,
      calendarCustomClose,
      branchLineGroupId: text(row.branch_line_group_id),
      branchLineChannelCode: text(row.branch_line_channel_code),
      holidayOverrideMode: holidayMode,
      holidayOverrideStart: holidayStart,
      holidayOverrideEnd: holidayEnd,
      holidayOverrideClose: text(row.holiday_override_close),
      isHoursPublished: row.is_hours_published === true,
      storefrontHoursJson: row.storefront_hours_json,
      closingTimeRaw: text(row.closing_time),
      shift2End: text(row.shift_2_end),
    };
    branch.closingTime = closingTimeOf(branch, date);
    branch.pendingLabel = pendingLabelOf(branch);
    branches.push(branch);
  }
  const luckyBranches = branches.filter((item) => item.brandCode === "LUCKY_CUP");
  const chatornBranches = branches.filter((item) => item.brandCode === "CHATORN");
  const sum = (rows: DigestBranch[], key: keyof DigestBranch) => round2(rows.reduce((total, item) => total + num(item[key]), 0));
  return {
    workDate: date,
    branches,
    lucky: { brandCode: "LUCKY_CUP", totalNetSales: sum(luckyBranches, "totalNetSales"), mtdNetSales: sum(luckyBranches, "mtdNetSales"), branches: luckyBranches },
    chatorn: { brandCode: "CHATORN", totalNetSales: sum(chatornBranches, "totalNetSales"), mtdNetSales: sum(chatornBranches, "mtdNetSales"), branches: chatornBranches },
    totalNetSales: sum(branches, "totalNetSales"),
    totalOrders: branches.reduce((total, item) => total + item.totalOrders, 0),
    totalCups: branches.reduce((total, item) => total + item.totalCups, 0),
    morningSales: sum(branches, "morningSales"),
    afternoonSales: sum(branches, "afternoonSales"),
    mtdNetSales: sum(branches, "mtdNetSales"),
  };
}

function branchPlain(branch: DigestBranch): string[] {
  const lines = [
    `${branch.branchCode} ${branch.branchNameTh} ${branch.pendingLabel}`,
    `  ยอดสุทธิ ${money(branch.totalNetSales)} · เช้า ${money(branch.morningSales)} / บ่าย ${money(branch.afternoonSales)} · ${branch.totalOrders} บิล / ${branch.totalCups} แก้ว`,
    `  เงินสด ${money(branch.cash)} · QR ${money(branch.qr)} · LINE MAN ${money(branch.lineman)} · Grab ${money(branch.grab)} · เว็บ ${money(branch.webapp)}`,
    `  ${branch.depositLabel} ${money(branch.depositAmount)} · MTD ${money(branch.mtdNetSales)}`,
  ];
  if (Math.abs(branch.cashVariance) >= 1) lines.push(`  ⚠️ เงินสดต่าง ${money(branch.cashVariance)}`);
  return lines;
}

function formatPlainText(snapshot: FnbDailySalesDigestSnapshot): string {
  const lines = [
    `บจก. จัสมิน พลัส จำกัด`,
    `สรุปยอดขายร้านเครื่องดื่ม ${thaiDate(snapshot.workDate)}`,
    `ยอดขายสุทธิรวมวันนี้ ${money(snapshot.totalNetSales)}`,
    `บิล / แก้ว ${snapshot.totalOrders} / ${snapshot.totalCups}`,
    `เช้า / บ่าย ${money(snapshot.morningSales)} / ${money(snapshot.afternoonSales)}`,
    `ยอดสะสมเดือนนี้ (MTD) ${money(snapshot.mtdNetSales)}`,
    "",
    `🔴 Lucky Cup ${money(snapshot.lucky.totalNetSales)} · MTD ${money(snapshot.lucky.mtdNetSales)}`,
    ...snapshot.lucky.branches.flatMap(branchPlain),
    "",
    `🍷 ชาทรตะโหมด ${money(snapshot.chatorn.totalNetSales)} · MTD ${money(snapshot.chatorn.mtdNetSales)}`,
    ...snapshot.chatorn.branches.flatMap(branchPlain),
  ];
  const pending = snapshot.branches.filter((item) => item.isRequiredGate && !item.isVerifiedClosed);
  if (pending.length > 0) {
    lines.push("", "สาขาที่ยังไม่ครบ PIN:");
    for (const branch of pending) lines.push(`- ${branch.branchCode} ${branch.pendingLabel}`);
  }
  return lines.join("\n").slice(0, 4490);
}

function kpiBox(label: string, value: string): Record<string, unknown> {
  return {
    type: "box",
    layout: "vertical",
    flex: 1,
    contents: [
      { type: "text", text: label, size: "xxs", color: "#94A3B8" },
      { type: "text", text: value, size: "sm", weight: "bold", color: "#F8FAFC", wrap: true },
    ],
  };
}

function branchFlex(branch: DigestBranch): Record<string, unknown> {
  const contents: Record<string, unknown>[] = [
    { type: "text", text: `${branch.branchCode} · ${branch.branchNameTh}`, size: "sm", weight: "bold", color: "#0F172A", wrap: true },
    { type: "text", text: `${branch.pendingLabel} · สุทธิ ${money(branch.totalNetSales)}`, size: "xs", color: "#334155", wrap: true },
    { type: "text", text: `เช้า ${money(branch.morningSales)} / บ่าย ${money(branch.afternoonSales)} · ${branch.totalOrders} บิล / ${branch.totalCups} แก้ว`, size: "xxs", color: "#64748B", wrap: true },
    { type: "text", text: `สด ${money(branch.cash)} · QR ${money(branch.qr)} · LM ${money(branch.lineman)} · Grab ${money(branch.grab)} · เว็บ ${money(branch.webapp)}`, size: "xxs", color: "#64748B", wrap: true },
    { type: "text", text: `${branch.depositLabel} ${money(branch.depositAmount)} · MTD ${money(branch.mtdNetSales)}`, size: "xxs", color: "#64748B", wrap: true },
  ];
  if (Math.abs(branch.cashVariance) >= 1) {
    contents.push({ type: "text", text: `⚠️ เงินสดต่าง ${money(branch.cashVariance)}`, size: "xxs", color: "#B45309", wrap: true });
  }
  return { type: "box", layout: "vertical", spacing: "xs", margin: "md", contents };
}

function brandSection(title: string, color: string, totals: DigestBrandTotals): Record<string, unknown> {
  return {
    type: "box",
    layout: "vertical",
    margin: "lg",
    contents: [
      { type: "text", text: `${title}  ${money(totals.totalNetSales)}`, size: "sm", weight: "bold", color, wrap: true },
      { type: "text", text: `MTD ${money(totals.mtdNetSales)}`, size: "xxs", color: "#64748B" },
      ...totals.branches.map(branchFlex),
    ],
  };
}

function buildFlexMessage(snapshot: FnbDailySalesDigestSnapshot): Record<string, unknown> {
  const pending = snapshot.branches.filter((item) => item.isRequiredGate && !item.isVerifiedClosed);
  const bodyContents: Record<string, unknown>[] = [
    {
      type: "box",
      layout: "vertical",
      backgroundColor: "#1E293B",
      cornerRadius: "8px",
      paddingAll: "12px",
      spacing: "sm",
      contents: [
        { type: "text", text: "ยอดขายสุทธิรวมวันนี้", size: "xs", color: "#94A3B8" },
        { type: "text", text: money(snapshot.totalNetSales), size: "xl", weight: "bold", color: "#F8FAFC" },
        {
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          contents: [
            kpiBox("บิล / แก้ว", `${snapshot.totalOrders} / ${snapshot.totalCups}`),
            kpiBox("เช้า / บ่าย", `${money(snapshot.morningSales)} / ${money(snapshot.afternoonSales)}`),
          ],
        },
        kpiBox("ยอดสะสมเดือนนี้ (MTD)", money(snapshot.mtdNetSales)),
      ],
    },
    brandSection("🔴 Lucky Cup", "#DC2626", snapshot.lucky),
    brandSection("🍷 ชาทรตะโหมด", "#6B0F1A", snapshot.chatorn),
  ];
  if (pending.length > 0) {
    bodyContents.push({
      type: "box",
      layout: "vertical",
      margin: "lg",
      contents: [
        { type: "text", text: "สาขาที่ยังไม่ครบการยืนยัน", size: "xs", weight: "bold", color: "#B45309" },
        ...pending.map((branch) => ({ type: "text", text: `${branch.branchCode} ${branch.pendingLabel}`, size: "xxs", color: "#92400E", wrap: true })),
      ],
    });
  }
  return {
    type: "flex",
    altText: `สรุปยอดขายจัสมิน พลัส ${thaiDate(snapshot.workDate)} ${money(snapshot.totalNetSales)}`.slice(0, 390),
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: "#0F172A",
        paddingAll: "16px",
        contents: [
          { type: "text", text: "บจก. จัสมิน พลัส จำกัด", color: "#F8FAFC", weight: "bold", size: "md" },
          { type: "text", text: `สรุปยอดขาย ${thaiDate(snapshot.workDate)}`, color: "#CBD5E1", size: "xs", margin: "sm" },
        ],
      },
      body: { type: "box", layout: "vertical", contents: bodyContents },
    },
  };
}

async function claimDigestLock(workDate: string, triggerSource: string, force: boolean): Promise<{ claimed: boolean; reason?: string }> {
  const db = schemaAdmin().schema("fnb");
  const existing = asRows((await db.from("daily_sales_digest_dispatches").select("id,delivery_status").eq("work_date", workDate).eq("dispatch_kind", "ALL_VERIFIED").limit(1)).data)[0];
  if (existing && text(existing.delivery_status) === "SENT" && !force) return { claimed: false, reason: "ALREADY_SENT" };
  if (existing && text(existing.delivery_status) === "PENDING" && !force) return { claimed: false, reason: "ALREADY_SENT" };
  if (existing) {
    const updated = await db.from("daily_sales_digest_dispatches").update({
      delivery_status: "PENDING",
      trigger_source: triggerSource,
      error_message: null,
      updated_at: new Date().toISOString(),
    }).eq("id", text(existing.id));
    if (updated.error) return { claimed: false, reason: updated.error.message || "CLAIM_FAILED" };
    return { claimed: true };
  }
  const inserted = await db.from("daily_sales_digest_dispatches").insert({
    work_date: workDate,
    dispatch_kind: "ALL_VERIFIED",
    delivery_status: "PENDING",
    trigger_source: triggerSource,
  });
  if (inserted.error?.code === "23505") {
    const raced = asRows((await db.from("daily_sales_digest_dispatches").select("id,delivery_status").eq("work_date", workDate).eq("dispatch_kind", "ALL_VERIFIED").limit(1)).data)[0];
    if (raced && text(raced.delivery_status) === "FAILED") {
      await db.from("daily_sales_digest_dispatches").update({ delivery_status: "PENDING", trigger_source: triggerSource, updated_at: new Date().toISOString() }).eq("id", text(raced.id));
      return { claimed: true };
    }
    return { claimed: false, reason: "ALREADY_SENT" };
  }
  if (inserted.error) return { claimed: false, reason: inserted.error.message || "CLAIM_FAILED" };
  return { claimed: true };
}

export async function tryEvaluateAndSendJasmineDailySalesDigest(input: { workDate?: string; triggerSource: string; force?: boolean }): Promise<{ ok: boolean; sent: boolean; reason: string }> {
  const config = await loadSalesDigestConfig();
  if (!config.isEnabled || !config.targetGroupId || !config.token) return { ok: false, sent: false, reason: "CONFIG_DISABLED_OR_NO_TOKEN" };
  const workDate = (input.workDate || todayBangkok()).slice(0, 10);
  const snapshot = await buildFnbDailySalesDigestSnapshot(workDate);
  const requiredBranches = snapshot.branches.filter((branch) => branch.isRequiredGate);
  if (!input.force) {
    if (requiredBranches.length === 0 || !requiredBranches.every((branch) => branch.isVerifiedClosed)) {
      return { ok: true, sent: false, reason: "WAITING_FOR_ALL_BRANCHES_PIN" };
    }
  }
  const lock = await claimDigestLock(workDate, input.triggerSource, input.force === true);
  if (!lock.claimed) return { ok: true, sent: false, reason: lock.reason || "ALREADY_SENT" };
  const flexMessage = buildFlexMessage(snapshot);
  const plainText = formatPlainText(snapshot);
  let sent = await pushLineMessages(config.token, config.targetGroupId, [flexMessage]);
  if (!sent.ok) sent = await pushLineMessages(config.token, config.targetGroupId, [{ type: "text", text: plainText }]);
  await schemaAdmin().schema("fnb").from("daily_sales_digest_dispatches").update({
    delivery_status: sent.ok ? "SENT" : "FAILED",
    sent_at: sent.ok ? new Date().toISOString() : null,
    error_message: sent.ok ? null : (sent.errorMessage || sent.error || "ส่ง LINE ไม่สำเร็จ"),
    verified_branch_codes: requiredBranches.filter((branch) => branch.isVerifiedClosed).map((branch) => branch.branchCode),
    total_net_sales: snapshot.totalNetSales,
    payload_summary_json: {
      triggerSource: input.triggerSource,
      totalOrders: snapshot.totalOrders,
      totalCups: snapshot.totalCups,
      mtdNetSales: snapshot.mtdNetSales,
      branches: snapshot.branches.map((branch) => ({ code: branch.branchCode, net: branch.totalNetSales, verified: branch.isVerifiedClosed })),
    },
    updated_at: new Date().toISOString(),
  }).eq("work_date", workDate).eq("dispatch_kind", "ALL_VERIFIED");
  return sent.ok ? { ok: true, sent: true, reason: "SENT" } : { ok: false, sent: false, reason: sent.errorMessage || sent.error || "SEND_FAILED" };
}

export async function evaluateAndSendBranchClosingSlaReminders(): Promise<{ ok: boolean; workDate: string; checked: number; sent: number; skipped: number }> {
  const workDate = todayBangkok();
  const now = bangkokNowParts();
  const nowMinutes = minutesOf(now.time);
  const config = await loadSalesDigestConfig();
  const snapshot = await buildFnbDailySalesDigestSnapshot(workDate);
  const db = schemaAdmin().schema("fnb");
  let sentCount = 0;
  let skipped = 0;
  const pending = snapshot.branches.filter((branch) => branch.isRequiredGate && !branch.isVerifiedClosed);
  for (const branch of pending) {
    const deadlineMinutes = minutesOf(branch.closingTime) + config.slaMinutesAfterClose;
    if (nowMinutes < deadlineMinutes) {
      skipped += 1;
      continue;
    }
    const existing = asRows((await db.from("branch_closing_sla_alerts").select("id,delivery_status").eq("work_date", workDate).eq("branch_code", branch.branchCode).eq("alert_kind", "CLOSING_PLUS_30M").limit(1)).data)[0];
    if (existing && ["SENT", "SKIPPED_NO_GROUP", "PENDING"].includes(text(existing.delivery_status))) {
      skipped += 1;
      continue;
    }
    const afternoonStatus = text(branch.afternoon?.verification_status);
    const morningStatus = text(branch.morning?.verification_status);
    const missingStage = afternoonStatus === "PENDING_CO_WORKER" || (morningStatus === "PENDING_CO_WORKER" && (afternoonStatus === "VERIFIED_BY_CO_WORKER" || afternoonStatus === "PENDING_MANAGER_SOLO"))
      ? "PENDING_COWORKER_PIN"
      : "NOT_SUBMITTED";
    if (!branch.branchLineGroupId) {
      await db.from("branch_closing_sla_alerts").insert({
        work_date: workDate,
        branch_code: branch.branchCode,
        brand_code: branch.brandCode,
        alert_kind: "CLOSING_PLUS_30M",
        missing_stage: missingStage,
        delivery_status: "SKIPPED_NO_GROUP",
      });
      skipped += 1;
      continue;
    }
    const inserted = await db.from("branch_closing_sla_alerts").insert({
      work_date: workDate,
      branch_code: branch.branchCode,
      brand_code: branch.brandCode,
      alert_kind: "CLOSING_PLUS_30M",
      missing_stage: missingStage,
      delivery_status: "PENDING",
      target_group_id: branch.branchLineGroupId,
    });
    if (inserted.error?.code === "23505") {
      skipped += 1;
      continue;
    }
    const crew = branch.s2CrewNames.length > 0 ? branch.s2CrewNames.join(", ") : "ยังไม่ระบุกะบ่าย";
    const action = missingStage === "PENDING_COWORKER_PIN"
      ? "ให้คู่กะยืนยัน PIN 6 หลักบนเครื่องคีย์ยอด"
      : "ให้คีย์ปิดยอดกะบ่ายแล้วให้คู่กะยืนยัน PIN";
    const reminderText = [
      `⏰ แจ้งเตือนปิดยอด ${branch.branchCode} ${branch.branchNameTh}`,
      `ร้านปิด ${branch.closingTime} น. ผ่านมาแล้ว ${config.slaMinutesAfterClose} นาที`,
      `กะบ่าย: ${crew}`,
      `สถานะ: ${branch.pendingLabel}`,
      `สิ่งที่ต้องทำ: ${action}`,
    ].join("\n");
    const pushed = await pushFnbGroupText(branch.brandCode, branch.branchLineChannelCode, branch.branchLineGroupId, reminderText);
    await db.from("branch_closing_sla_alerts").update({
      delivery_status: pushed.ok ? "SENT" : "FAILED",
      sent_at: pushed.ok ? new Date().toISOString() : null,
      error_message: pushed.ok ? null : pushed.error,
      updated_at: new Date().toISOString(),
    }).eq("work_date", workDate).eq("branch_code", branch.branchCode).eq("alert_kind", "CLOSING_PLUS_30M");
    if (pushed.ok) sentCount += 1;
  }
  return { ok: true, workDate, checked: pending.length, sent: sentCount, skipped };
}

export function parseFnbSalesSummaryLineCommand(raw: string): { query: string } | null {
  const match = text(raw).match(SALES_COMMAND);
  if (!match) return null;
  return { query: text(match[2]) };
}

function parseSummaryQuery(query: string): { workDate: string; brandFilter: BrandFilter } {
  const tokens = query.split(/\s+/).filter(Boolean);
  let workDate = todayBangkok();
  let brandFilter: BrandFilter = null;
  for (const token of tokens) {
    if (/^(เมื่อวาน|yesterday)$/i.test(token)) workDate = addFnbCalendarDays(todayBangkok(), -1);
    else if (/^(วันนี้|today)$/i.test(token)) workDate = todayBangkok();
    else if (/^\d{4}-\d{2}-\d{2}$/.test(token)) workDate = token;
    else {
      const slash = token.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (slash) {
        let year = Number(slash[3]);
        if (year >= 2400) year -= 543;
        workDate = `${year}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
      }
    }
    if (/lucky|ลัคกี้/i.test(token)) brandFilter = "LUCKY_CUP";
    if (/chatorn|ชาทร/i.test(token)) brandFilter = "CHATORN";
  }
  return { workDate, brandFilter };
}

async function grantAllowsExecutive(userId: string): Promise<boolean> {
  if (!userId) return false;
  const listed = await schemaAdmin().schema("holding").from("user_workspace_grants").select("is_super_admin,workspace_role,is_active").eq("user_id", userId).limit(5);
  return asRows(listed.data).some((row) => row.is_active !== false && (row.is_super_admin === true || text(row.workspace_role) === "FNB_EXECUTIVE"));
}

async function isExecutiveLineUser(lineUserId: string): Promise<boolean> {
  const userIds = new Set<string>();
  const bindings = await schemaAdmin().schema("holding").from("line_operator_bindings").select("user_id,is_active").eq("line_user_id", lineUserId).limit(10);
  for (const row of asRows(bindings.data)) {
    if (row.is_active !== false && text(row.user_id)) userIds.add(text(row.user_id));
  }
  const employees = await schemaAdmin().schema("fnb").from("employees").select("user_id,is_active,employment_status").eq("line_user_id", lineUserId).limit(10);
  for (const row of asRows(employees.data)) {
    if (row.is_active !== false && text(row.employment_status) === "ACTIVE" && text(row.user_id)) userIds.add(text(row.user_id));
  }
  for (const userId of userIds) {
    if (await grantAllowsExecutive(userId)) return true;
  }
  return false;
}

export async function replyFnbSalesSummaryLineCommand(input: {
  channelCode: string;
  token: string;
  replyToken: string;
  query: string;
  groupId: string | null;
  roomId: string | null;
  userId: string | null;
}): Promise<SystemLineOutcome> {
  const config = await loadSalesDigestConfig();
  const groupId = text(input.groupId);
  const roomId = text(input.roomId);
  const userId = text(input.userId);
  const allowedGroup = Boolean(groupId && groupId === config.targetGroupId);
  const allowedDirect = !groupId && !roomId && Boolean(userId) && await isExecutiveLineUser(userId);
  if (!allowedGroup && !allowedDirect) return { status: "SKIPPED", error: null };
  const parsed = parseSummaryQuery(input.query);
  const snapshot = await buildFnbDailySalesDigestSnapshot(parsed.workDate, parsed.brandFilter);
  const flexMessage = buildFlexMessage(snapshot);
  const plainText = formatPlainText(snapshot);
  const token = input.token || config.token || "";
  if (!token) return { status: "FAILED", error: "ไม่พบโทเคน LINE" };
  const replied = await replyLineMessages(token, input.replyToken, [flexMessage]);
  if (replied.ok) return { status: "REPLIED_OK", error: null };
  const fallback = await replyLineMessages(token, input.replyToken, [{ type: "text", text: plainText }]);
  return fallback.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: fallback.errorMessage || "ตอบสรุปยอดไม่สำเร็จ" };
}
