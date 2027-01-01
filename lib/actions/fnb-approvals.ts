"use server";

import { reviewWfmShiftRequestAction, transitionWfmRosterStatusAction } from "@/app/actions/fnb/schedule-actions";
import { acknowledgeBranchLoanAction, describeBranchItemStockAction, lenderDecideBranchRequestAction } from "@/lib/actions/fnb-branch-loans";
import { reviewStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { reviewStoreMenuProposalAction } from "@/lib/actions/fnb-menu-proposals";
import { reviewShiftChangeAction } from "@/lib/actions/fnb-operations";
import { reviewStockVoidRequestAction } from "@/lib/actions/fnb-stock-voids";
import { reviewLateShiftBackfillAckAction } from "@/lib/actions/fnb-late-backfill";
import { addFnbCalendarDays } from "@/lib/fnb/date-format";
import { asRows, caught, num, result, text } from "@/lib/fnb/rows";
import { formatFnbDateTH, formatFnbDateTimeTH, formatTimeHHMM } from "@/lib/utils/fnb-format";
import { allowedFnbBrandsOf, isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

const MANAGER_OPEN = new Set(["PENDING_MANAGER", "PENDING_APPROVAL", "PENDING", "PENDING_MANAGER_REVIEW", "PENDING_QUORUM", "PENDING_LENDER"]);
const EXEC_OPEN = new Set(["PENDING_EXEC", "PENDING_ADMIN_REVIEW", "PENDING_EXEC_APPROVAL", "PENDING_EXECUTIVE", "QUORUM_APPROVED", "PENDING_EXEC_ACK", "ASSIGNED_TO_STAFF"]);

function laneOf(status: string): "manager" | "exec" | "done" {
  if (MANAGER_OPEN.has(status)) return "manager";
  if (EXEC_OPEN.has(status)) return "exec";
  return "done";
}

function photoOf(value: unknown): string {
  if (Array.isArray(value)) return text(value[0]);
  if (!value || typeof value !== "object") return "";
  const row = value as Record<string, unknown>;
  return text(row.photoUrl) || text(row.imageUrl) || "";
}

function homeBranch(brand: string): string {
  return brand === "CHATORN" ? "CT-KLN" : "LC-HDY";
}

async function listAll(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<{ rows: Record<string, unknown>[]; error: string }> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  while (from < 5000) {
    const page = await run(from, from + 999);
    if (page.error) return { rows, error: page.error.message || "อ่านไม่สำเร็จ" };
    const chunk = asRows(page.data);
    rows.push(...chunk);
    if (chunk.length < 1000) return { rows, error: "" };
    from += 1000;
  }
  return { rows, error: "" };
}

function thaiStamp(value: unknown): string {
  if (!text(value)) return "—";
  return formatFnbDateTimeTH(text(value));
}

function bomLineLabel(row: Record<string, unknown>, itemsById: Map<string, string>, itemsByCode: Map<string, string>, bases: Map<string, string>): string {
  const componentType = text(row.componentType) || text(row.component_type);
  const utilityCode = text(row.utilityCode) || text(row.utility_code);
  const shortCode = text(row.shortCode) || text(row.short_code);
  const qty = num(row.usageQty ?? row.usage_qty);
  const waterCode = utilityCode || (shortCode === "WATER" || shortCode === "HOT_WATER" ? shortCode : "");
  if (componentType === "UTILITY" || waterCode === "WATER" || waterCode === "HOT_WATER") {
    return waterCode === "HOT_WATER" ? `♨️ น้ำร้อน ${qty} ml` : `💧 น้ำเปล่า (กรอง) ${qty} ml`;
  }
  const uom = text(row.usageUom) || text(row.usage_uom) || "ml";
  if (componentType === "PREP_BASE") {
    const baseCode = text(row.prepBaseCode) || text(row.prep_base_code) || shortCode;
    return `🫖 ${bases.get(baseCode) || baseCode || "น้ำเบส"} ${qty} ${uom}`;
  }
  const itemId = text(row.itemId) || text(row.item_id);
  const named = itemsById.get(itemId) || itemsByCode.get(shortCode) || shortCode;
  return `${named || "วัตถุดิบ"} ${qty} ${uom}`.trim();
}

function bomStory(value: unknown, itemsById: Map<string, string>, itemsByCode: Map<string, string>, bases: Map<string, string>): string {
  const rows = Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : [];
  const isBase = (row: Record<string, unknown>) => text(row.componentType) === "PREP_BASE" || text(row.component_type) === "PREP_BASE";
  const isPack = (row: Record<string, unknown>) => row.isPackaging === true || row.is_packaging === true;
  const base = rows.filter(isBase);
  const pack = rows.filter((row) => !isBase(row) && isPack(row));
  const drink = rows.filter((row) => !isBase(row) && !isPack(row));
  const fmt = (row: Record<string, unknown>) => bomLineLabel(row, itemsById, itemsByCode, bases);
  return [`🫖 น้ำเบสเตรียมขาย: ${base.map(fmt).join(", ") || "—"}`, `🥛 วัตถุดิบชง · นม · ไซรัป · ไอศกรีม: ${drink.map(fmt).join(", ") || "—"}`, `🥤 บรรจุภัณฑ์: ${pack.map(fmt).join(", ") || "—"}`].join("\n");
}

function custodyLine(row: Record<string, unknown>): string {
  const actor = text(row.actor) || text(row.actor_name) || "ผู้ใช้งาน";
  const action = text(row.action) || text(row.action_code) || "ดำเนินการ";
  const to = text(row.to);
  const note = text(row.note);
  return `${thaiStamp(row.at || row.created_at)} · ${actor} · ${action}${to ? ` → ${to}` : ""}${note ? ` · ${note}` : ""}`;
}

function custodyStory(value: unknown, requestedBy: string, createdAt: unknown): string {
  const rows = Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : [];
  if (rows.length === 0) return `${thaiStamp(createdAt)} · ${requestedBy || "ผู้ขอ"} · เปิดใบคำขอ`;
  return rows.map(custodyLine).join("\n");
}

function payloadOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function clockLabel(value: unknown): string {
  const raw = text(value);
  const match = raw.match(/(\d{1,2}):(\d{2})/);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
}

function staffLabel(row: Record<string, unknown> | undefined): string {
  if (!row) return "—";
  const nick = text(row.nickname);
  const full = text(row.full_name_th);
  if (nick && full && nick !== full) return `${nick} (${full})`;
  return nick || full || "—";
}

function shiftWindow(branch: Record<string, unknown> | undefined, code: string): string {
  const slot = code.toUpperCase();
  const morning = slot === "SHIFT_1" || slot === "MORNING" || slot.includes("เช้า") || slot === "1";
  const afternoon = slot === "SHIFT_2" || slot === "AFTERNOON" || slot.includes("บ่าย") || slot === "2";
  if (morning) {
    const name = text(branch?.shift_1_label) || "กะเช้า";
    return `${name} (${clockLabel(branch?.shift_1_start) || "07:00"}–${clockLabel(branch?.shift_1_end) || "13:30"})`;
  }
  if (afternoon) {
    const name = text(branch?.shift_2_label) || "กะบ่าย";
    return `${name} (${clockLabel(branch?.shift_2_start) || "13:30"}–${clockLabel(branch?.shift_2_end) || "20:30"})`;
  }
  const start = clockLabel(branch?.start_time);
  return code ? `${code}${start ? ` (${start})` : ""}` : "—";
}

function isGenuineDoubleShift(rawReason: string): boolean {
  if (/^\s*\[[^\]]*·\s*ควบกะ[^\]]*\]/u.test(rawReason)) return true;
  const cleaned = rawReason.replace(/^\s*\[[^\]]*\]\s*/u, "");
  if (!cleaned.includes("ควบกะ")) return false;
  return !/(ไม่ต้อง|ไม่ได้|ไม่)\s*ควบกะ/u.test(cleaned);
}

function requestTypeLabel(type: string, reason: string): string {
  if (isGenuineDoubleShift(reason)) return "⚡ อยู่ควบ 2 กะทั้งวัน (แทนเพื่อนลา/ป่วย)";
  if (type === "SHIFT_SWAP") return "🔄 แลกกะกัน 2 ทาง";
  if (type === "SHIFT_COVER") return "🤝 ให้เพื่อนขึ้นกะแทน 1 ทาง";
  if (type === "DAY_OFF_SWAP") return "🗓️ สลับวันหยุด";
  if (type === "EXTRA_SHIFT_ADD") return "➕ เสริมกะพิเศษ";
  return type || "คำขอกะ";
}

function shiftMetaOf(row: Record<string, unknown>, rows: Record<string, unknown>[], people: Map<string, Record<string, unknown>>, branches: Map<string, Record<string, unknown>>, assignments: Record<string, unknown>[]): NonNullable<ApprovalCard["shiftMeta"]> {
  const branchCode = text(row.branch_code);
  const branch = branches.get(branchCode);
  const targetDate = text(row.target_date);
  const reason = text(row.reason);
  const assignment = assignments.find((item) => text(item.id) === text(row.source_assignment_id));
  const plannedId = text(assignment?.planned_employee_id);
  const actualId = text(assignment?.actual_employee_id) || text(row.requester_employee_id);
  const partnerId = text(row.swap_with_employee_id);
  const shiftCode = text(row.source_shift_code) || text(row.check_in_shift_slot) || text(assignment?.shift_code);
  const sourceId = text(row.source_assignment_id);
  const ownerToPlaceId = text(row.requester_employee_id) || plannedId;
  const ownerNick = text(people.get(ownerToPlaceId)?.nickname) || "เจ้าของกะเดิม";
  const inactiveStatus = new Set(["ON_LEAVE", "ABSENT", "CANCELLED", "VACANT_RESIGNED", "VOID", "VOIDED"]);
  const partnerSlots = assignments.filter((item) => {
    if (text(item.id) === sourceId) return false;
    const slotHolder = text(item.actual_employee_id) || text(item.planned_employee_id);
    return partnerId && slotHolder === partnerId && text(item.work_date) >= targetDate;
  }).sort((left, right) => text(left.work_date).localeCompare(text(right.work_date)) || text(left.shift_code).localeCompare(text(right.shift_code)));
  const sameDay = partnerSlots.filter((item) => text(item.work_date) === targetDate);
  const options = partnerSlots.map((item) => {
    const slotDate = text(item.work_date);
    const clash = assignments.find((other) => {
      if (text(other.id) === sourceId || text(other.id) === text(item.id)) return false;
      if (text(other.work_date) !== slotDate) return false;
      if (inactiveStatus.has(text(other.assignment_status).toUpperCase())) return false;
      const holder = text(other.actual_employee_id) || text(other.planned_employee_id);
      return Boolean(ownerToPlaceId) && holder === ownerToPlaceId;
    });
    const disabled = Boolean(clash);
    const conflictLabel = clash
      ? `⛔ ชนกะของ ${ownerNick} (${text(clash.branch_code)} ${clockLabel(clash.start_time) || text(clash.shift_code)}${clockLabel(clash.end_time) ? `–${clockLabel(clash.end_time)}` : ""})`
      : "";
    const baseLabel = `${formatFnbDateTH(slotDate)} · ${shiftWindow(branches.get(text(item.branch_code)) || branch, text(item.shift_code))} · ช่อง ${text(item.slot_no) || "1"}${clockLabel(item.start_time) ? ` ${clockLabel(item.start_time)}–${clockLabel(item.end_time)}` : ""}`;
    return {
      id: text(item.id),
      label: disabled ? `${baseLabel} — ${conflictLabel}` : baseLabel,
      disabled,
      conflictLabel,
      isSameDay: slotDate === targetDate,
    };
  });
  const sameDayValid = options.filter((opt) => opt.isSameDay && !opt.disabled);
  const explicitTargetId = text(row.swap_target_assignment_id);
  const validExplicitId = options.some((opt) => opt.id === explicitTargetId && !opt.disabled) ? explicitTargetId : "";
  const requesterId = text(row.requester_employee_id);
  const paired = rows.find((other) => {
    if (text(other.id) === text(row.id) || text(other.branch_code) !== branchCode || text(other.target_date) !== targetDate) return false;
    const status = text(other.status).toUpperCase();
    if (status === "REJECTED" || status === "CANCELLED") return false;
    const otherRequester = text(other.requester_employee_id);
    const otherPartner = text(other.swap_with_employee_id);
    if (partnerId && otherRequester === partnerId && (!otherPartner || otherPartner === requesterId)) return true;
    return !partnerId && plannedId && otherRequester === plannedId && otherRequester !== requesterId;
  });
  const checkIn = text(row.actual_check_in_at);
  return {
    requestNo: text(row.request_no),
    requestType: text(row.request_type),
    requestTypeLabel: requestTypeLabel(text(row.request_type), reason),
    branchLabel: `${branchCode}${text(branch?.branch_name_th) ? ` ${text(branch?.branch_name_th)}` : ""}`.trim(),
    dateLabel: formatFnbDateTH(targetDate),
    shiftLabel: shiftWindow(branch, shiftCode),
    checkInTimeLabel: checkIn ? `${formatTimeHHMM(checkIn)} น.` : "",
    isGovernedTakeover: text(row.origin_source) === "GOVERNED_TAKEOVER",
    takeoverMode: text(row.takeover_mode),
    ownerPinStatus: text(row.owner_pin_status),
    ownerOriginalCheckInLabel: text(row.owner_original_checkin_at) ? `${formatTimeHHMM(text(row.owner_original_checkin_at))} น.` : "",
    takeoverCutoffLabel: text(row.takeover_cutoff_at) ? `${formatTimeHHMM(text(row.takeover_cutoff_at))} น.` : "",
    onsiteApproverLabel: text(row.onsite_approver_name)
      ? `${text(row.onsite_approver_name)} (${text(row.onsite_approver_tier) === "COWORKER_WITNESS_PIN" ? "พยานหน้าบาร์" : "ผู้จัดการสาขา"})`
      : "",
    plannedStaffLabel: staffLabel(people.get(plannedId || partnerId)),
    actualStaffLabel: staffLabel(people.get(actualId)),
    cleanReason: reason.replace(/^\s*\[(เช็กอินหน้าร้าน|รับกะแทนหลังเช็กอิน)[^\]]*\]\s*/u, "").trim(),
    originSource: text(row.origin_source),
    isDoubleShiftDetected: isGenuineDoubleShift(reason),
    hasSameDayPartnerShift: sameDay.length > 0,
    sameDayPartnerSlotLabel: sameDay.map((item) => shiftWindow(branch, text(item.shift_code))).join(" · "),
    defaultSwapTargetId: sameDayValid[0]?.id || validExplicitId || "",
    hasValidReturnSlot: options.some((opt) => !opt.disabled),
    returnSlotOptions: options,
    pairedRequestNo: text(paired?.request_no),
    defaultCoverPayMode: text(row.cover_pay_mode) || text(row.cover_deduction_mode) || "DEDUCT_PRO_RATA",
    reviewedByName: text(row.reviewed_by_name),
    reviewNote: text(row.review_note),
  };
}

type ApprovalCard = {
  id: string;
  tab: "menu" | "item" | "shift" | "ops";
  kind: string;
  brand: string;
  branch: string;
  counterBranch: string;
  title: string;
  detail: string;
  status: string;
  lane: "manager" | "exec" | "active_loan" | "done";
  photo: string;
  beforeText: string;
  afterText: string;
  year: number;
  month: number;
  itemId: string;
  menuCode: string;
  cupSize: string;
  retailPrice: number;
  targetMenuId: string;
  shiftMeta?: {
    requestNo: string;
    requestType: string;
    requestTypeLabel: string;
    branchLabel: string;
    dateLabel: string;
    shiftLabel: string;
    checkInTimeLabel: string;
    isGovernedTakeover: boolean;
    takeoverMode: string;
    ownerPinStatus: string;
    ownerOriginalCheckInLabel: string;
    takeoverCutoffLabel: string;
    onsiteApproverLabel: string;
    plannedStaffLabel: string;
    actualStaffLabel: string;
    cleanReason: string;
    originSource: string;
    isDoubleShiftDetected: boolean;
    hasSameDayPartnerShift: boolean;
    sameDayPartnerSlotLabel: string;
    defaultSwapTargetId: string;
    hasValidReturnSlot: boolean;
    returnSlotOptions: { id: string; label: string; disabled: boolean; conflictLabel: string; isSameDay: boolean }[];
    pairedRequestNo: string;
    defaultCoverPayMode: string;
    reviewedByName: string;
    reviewNote: string;
  };
  requestedAt: string;
  requestedAtLabel: string;
  requestedBy: string;
  effectiveDateLabel: string;
  reviewedAt: string;
  reviewedAtLabel: string;
  reviewedBy: string;
};

function blankCard(partial: Pick<ApprovalCard, "id" | "tab" | "kind" | "brand" | "branch" | "title" | "detail" | "status" | "lane"> & Partial<ApprovalCard>): ApprovalCard {
  const card: ApprovalCard = {
    photo: "",
    beforeText: "",
    afterText: "",
    year: 0,
    month: 0,
    itemId: "",
    menuCode: "",
    cupSize: "",
    retailPrice: 0,
    targetMenuId: "",
    counterBranch: "",
    requestedAt: "",
    requestedAtLabel: "—",
    requestedBy: "",
    effectiveDateLabel: "",
    reviewedAt: "",
    reviewedAtLabel: "",
    reviewedBy: "",
    ...partial,
  };
  card.requestedAtLabel = card.requestedAt ? formatFnbDateTimeTH(card.requestedAt) : "—";
  card.reviewedAtLabel = card.reviewedAt ? formatFnbDateTimeTH(card.reviewedAt) : "";
  return card;
}

function uomBeforeText(value: unknown): string {
  const rows = Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : [];
  const labels = rows.map((row) => text(row.uom_label) || text(row.unit_short_name)).filter(Boolean);
  return labels.length > 0 ? labels.join(", ") : "ตั้งค่าครั้งแรก (ยังไม่มีหน่วยใหญ่)";
}

async function readDomain(label: string, run: () => Promise<{ data: unknown; error: { message?: string } | null }>, map: (rows: Record<string, unknown>[]) => ApprovalCard[]): Promise<{ cards: ApprovalCard[]; warning: string }> {
  try {
    const listed = await run();
    if (listed.error) return { cards: [], warning: `${label}: ${listed.error.message || "อ่านไม่สำเร็จ"}` };
    return { cards: map(asRows(listed.data)), warning: "" };
  } catch (error) {
    return { cards: [], warning: `${label}: ${error instanceof Error ? error.message : "อ่านไม่สำเร็จ"}` };
  }
}

export async function getFnbApprovalBannerAction(brand: string): Promise<FnbActionResult<{ show: boolean; count: number }>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer"]);
    const exec = isFnbExecutive(ctx, brand);
    const show = exec || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    if (!show) return result({ show: false, count: 0 });
    const db = schemaAdmin().schema("fnb");
    const [menus, items, uom, shifts, loans, voids, brandBranches, lateBackfills] = await Promise.all([
      db.from("store_menu_proposals").select("id,status,brand_code").eq("brand_code", brand).limit(200),
      db.from("item_master_proposals").select("id,status,brand_code").eq("brand_code", brand).limit(200),
      db.from("item_uom_conversion_logs").select("id,review_status,brand_code").eq("brand_code", brand).limit(80),
      db.from("wfm_shift_requests").select("id,status,brand_code").eq("brand_code", brand).limit(200),
      db.from("branch_stock_requests").select("id,status,governance_status,brand_code").eq("brand_code", brand).eq("status", "REQUESTED").limit(200),
      db.from("stock_void_requests").select("id,status,brand_code").eq("brand_code", brand).eq("status", "PENDING_APPROVAL").limit(200),
      db.from("branches").select("branch_code").eq("brand_code", brand).limit(20),
      exec ? db.from("shift_closings").select("id,branch_code,late_exec_ack_status").eq("late_exec_ack_status", "PENDING_EXEC_ACK").limit(200) : Promise.resolve({ data: [], error: null }),
    ]);
    const brandBranchCodes = new Set(asRows(brandBranches.data).map((row) => text(row.branch_code)));
    const count = asRows(menus.data).filter((row) => MANAGER_OPEN.has(text(row.status))).length
      + asRows(items.data).filter((row) => MANAGER_OPEN.has(text(row.status))).length
      + asRows(uom.data).filter((row) => text(row.review_status) === "PENDING_MANAGER_REVIEW").length
      + asRows(shifts.data).filter((row) => MANAGER_OPEN.has(text(row.status)) || (exec && EXEC_OPEN.has(text(row.status)))).length
      + asRows(loans.data).filter((row) => ["PENDING_LENDER", "PENDING_QUORUM"].includes(text(row.governance_status))).length
      + (voids.error ? 0 : asRows(voids.data).length)
      + (exec && !lateBackfills.error ? asRows(lateBackfills.data).filter((row) => brandBranchCodes.has(text(row.branch_code))).length : 0);
    return result({ show: true, count });
  } catch (error) {
    return caught({ show: false, count: 0 }, error, "อ่านคิวอนุมัติไม่สำเร็จ");
  }
}

export async function listFnbApprovalCenterAction(brand: string): Promise<FnbActionResult<{ role: "exec" | "manager" | "viewer"; canViewCost: boolean; warning: string; cards: ApprovalCard[] }>> {
  const empty = { role: "viewer" as const, canViewCost: false, warning: "", cards: [] as ApprovalCard[] };
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer", "store_portal"]);
    const exec = isFnbExecutive(ctx, brand === "ALL" ? null : brand);
    const manager = exec || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits || ctx.fnbModulePermissions.master_items_bom;
    if (!manager) return result(empty, "ไม่มีสิทธิ์ศูนย์อนุมัติร้านน้ำ");
    const db = schemaAdmin().schema("fnb");
    const [itemPages, basePages] = await Promise.all([
      listAll((from, to) => db.from("items").select("id,short_code,name_th").order("id", { ascending: true }).range(from, to)),
      listAll((from, to) => db.from("prep_bases").select("base_code,base_name_th").order("base_code", { ascending: true }).range(from, to)),
    ]);
    const itemsById = new Map<string, string>();
    const itemsByCode = new Map<string, string>();
    for (const row of itemPages.rows) {
      const label = `${text(row.short_code)} ${text(row.name_th)}`.trim();
      if (text(row.id)) itemsById.set(text(row.id), label);
      if (text(row.short_code)) itemsByCode.set(text(row.short_code), label);
    }
    const bases = new Map(basePages.rows.map((row) => [text(row.base_code), `${text(row.base_code)} ${text(row.base_name_th)}`.trim()]));
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const [employeeRows, branchRows, assignmentRows] = await Promise.all([
      db.from("employees").select("id,nickname,full_name_th").limit(500),
      db.from("branches").select("branch_code,branch_name_th,shift_1_label,shift_1_start,shift_1_end,shift_2_label,shift_2_start,shift_2_end").eq("brand_code", brand).limit(20),
      db.from("wfm_roster_assignments").select("id,branch_code,work_date,shift_code,slot_no,start_time,end_time,planned_employee_id,actual_employee_id,assignment_status").gte("work_date", addFnbCalendarDays(today, -30)).lte("work_date", addFnbCalendarDays(today, 45)).limit(2000),
    ]);
    const people = new Map(asRows(employeeRows.data).map((row) => [text(row.id), row]));
    const branchBook = new Map(asRows(branchRows.data).map((row) => [text(row.branch_code), row]));
    const assignments = asRows(assignmentRows.data).filter((row) => !["VOID", "VOIDED", "CANCELLED"].includes(text(row.assignment_status).toUpperCase()));
    const nameWarning = [itemPages.error ? `วัตถุดิบ: ${itemPages.error}` : "", basePages.error ? `น้ำเบส: ${basePages.error}` : "", employeeRows.error ? `พนักงาน: ${employeeRows.error.message}` : "", assignmentRows.error ? `ตารางกะ: ${assignmentRows.error.message}` : ""].filter(Boolean).join(" · ");
    const openMenu = new Set([...MANAGER_OPEN, ...EXEC_OPEN]);
    const domains = await Promise.all([
      readDomain("คำขอเมนู", () => db.from("store_menu_proposals").select("id,brand_code,branch_code,proposal_type,menu_name_th,menu_code,change_reason,status,requested_by_name,last_submitted_by_name,last_submitted_at,assigned_at,manager_reviewed_by_name,manager_reviewed_at,exec_reviewed_by_name,exec_reviewed_at,approved_by_name,approved_at,target_linked_item_id,target_menu_id,proposed_bom_json,activity_timeline_json,assigned_staff_name,created_at,updated_at").order("created_at", { ascending: false }).limit(160), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "menu", kind: "MENU", brand: text(row.brand_code), branch: text(row.branch_code) || homeBranch(text(row.brand_code)),
        title: `${text(row.proposal_type)} · ${text(row.menu_name_th) || text(row.menu_code)}`,
        detail: [`ผู้ขอตั้งต้น: ${text(row.requested_by_name) || "—"}`, `ผู้ส่งสูตรล่าสุด: ${text(row.last_submitted_by_name) || text(row.requested_by_name) || "—"}`, text(row.assigned_staff_name) ? `มอบหมายให้: ${text(row.assigned_staff_name)}` : "", text(row.change_reason), bomStory(row.proposed_bom_json, itemsById, itemsByCode, bases), "📜 ประวัติผู้ดำเนินการทั้งหมด (Chain of Custody)", custodyStory(row.activity_timeline_json, text(row.requested_by_name), row.created_at)].filter(Boolean).join("\n"),
        status: text(row.status), lane: laneOf(text(row.status)), itemId: text(row.target_linked_item_id), menuCode: text(row.menu_code), targetMenuId: text(row.target_menu_id),
        requestedAt: text(row.last_submitted_at) || text(row.created_at),
        requestedBy: text(row.last_submitted_by_name) || text(row.requested_by_name),
        reviewedAt: text(row.exec_reviewed_at) || text(row.approved_at) || text(row.manager_reviewed_at),
        reviewedBy: text(row.exec_reviewed_by_name) || text(row.approved_by_name) || text(row.manager_reviewed_by_name),
      }))),
      readDomain("เมนูรอสูตร", async () => {
        const [menuRows, proposalRows] = await Promise.all([
          db.from("menus").select("id,brand_code,menu_code,menu_name_th,cup_size,retail_price,is_active,is_bom_pending,is_provisional_hidden,created_by_name,created_at,updated_at").eq("is_active", true).eq("is_bom_pending", true).limit(200),
          db.from("store_menu_proposals").select("target_menu_id,status").limit(300),
        ]);
        if (menuRows.error) return menuRows;
        const covered = new Set(asRows(proposalRows.data).filter((row) => openMenu.has(text(row.status))).map((row) => text(row.target_menu_id)));
        return { data: asRows(menuRows.data).filter((row) => row.is_provisional_hidden !== true && !covered.has(text(row.id))), error: null };
      }, (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "menu", kind: "PENDING_BOM_MENU", brand: text(row.brand_code), branch: homeBranch(text(row.brand_code)),
        title: text(row.menu_name_th),
        detail: `ผู้ตั้งเรื่อง: ${text(row.created_by_name) || "รายการเมนูตั้งต้น POS"} · ไซส์ ${text(row.cup_size) || "—"} · ราคาขาย ฿${num(row.retail_price).toLocaleString("th-TH")}`,
        status: "PENDING_BOM", lane: "manager", menuCode: text(row.menu_code), targetMenuId: text(row.id),
        requestedAt: text(row.created_at) || text(row.updated_at),
        requestedBy: text(row.created_by_name) || "รายการเมนูตั้งต้น POS",
      }))),
      readDomain("สลิปยังจับคู่", () => db.from("pos_unmapped_menu_queue").select("id,brand_code,branch_code,slip_item_label,qty_sold,status,pos_cat_code,work_date,sales_amount,created_at,resolved_at").order("created_at", { ascending: false }).limit(80), (rows) => rows.filter((row) => text(row.status) !== "RESOLVED").map((row) => blankCard({
        id: text(row.id), tab: "menu", kind: "UNMAPPED_SLIP", brand: text(row.brand_code), branch: text(row.branch_code) || homeBranch(text(row.brand_code)),
        title: text(row.slip_item_label),
        detail: `${text(row.branch_code)} · ขาย ${num(row.qty_sold)} · หมวด ${text(row.pos_cat_code) || "—"}`,
        status: text(row.status) || "OPEN", lane: "manager",
        requestedAt: text(row.created_at),
        effectiveDateLabel: text(row.work_date) ? `สลิปขายวันที่ ${formatFnbDateTH(text(row.work_date))}` : "",
      }))),
      readDomain("คำขอวัตถุดิบ", () => db.from("item_master_proposals").select("id,proposal_no,brand_code,branch_code,proposal_type,item_name_th,short_code,item_category,reason,status,requested_by_name,before_snapshot_json,proposed_payload_json,photo_urls,target_item_id,created_at,manager_reviewed_by_name,manager_reviewed_at,manager_review_note,exec_reviewed_by_name,exec_reviewed_at,updated_at").order("created_at", { ascending: false }).limit(120), (rows) => rows.map((row) => {
        const before = payloadOf(row.before_snapshot_json);
        const after = payloadOf(row.proposed_payload_json);
        const uomEdit = text(after.edit_scope) === "UOM_3TIER" || Boolean(text(after.after_uom_text));
        const beforeText = text(after.before_uom_text) || (text(before.recipe_uom) ? `ขั้น 1 ${text(before.base_uom_label) || text(before.recipe_uom)} | ขั้น 2 1 ${text(before.count_uom)} = ${text(before.recipe_per_count_uom)} | ขั้น 3 ${text(before.default_purchase_uom)}` : (text(before.name_th) ? `${text(before.name_th)} · ${text(before.count_uom)}` : "วัตถุดิบใหม่"));
        const afterText = text(after.after_uom_text) || (text(after.recipe_uom) ? `ขั้น 1 ${text(after.base_uom_label) || text(after.recipe_uom)} | ขั้น 2 1 ${text(after.count_uom)} = ${text(after.recipe_per_count_uom)} | ขั้น 3 ${text(after.default_purchase_uom)}` : `${text(after.name) || text(row.item_name_th)} · ${text(after.countUom)}`);
        const managerLine = text(row.manager_reviewed_by_name) ? `✅ ผู้จัดการตรวจผ่านขั้นที่ 1: ${text(row.manager_reviewed_by_name)} เมื่อ ${formatFnbDateTimeTH(text(row.manager_reviewed_at))}${text(row.manager_review_note) ? ` (${text(row.manager_review_note)})` : ""}` : "";
        return blankCard({
          id: text(row.id), tab: "item", kind: "ITEM", brand: text(row.brand_code), branch: text(row.branch_code),
          title: uomEdit ? `${text(row.proposal_no)} · ขอแก้ไขหน่วยนับ 3 ระดับ · ${text(row.short_code)} ${text(row.item_name_th)}` : `${text(row.proposal_no)} · ${text(row.proposal_type)} · ${text(row.short_code)} ${text(row.item_name_th)}`,
          detail: [`${text(row.requested_by_name)} · ${text(row.item_category)} · ${text(row.reason)}`, managerLine].filter(Boolean).join("\n"),
          status: text(row.status), lane: laneOf(text(row.status)), photo: photoOf(row.photo_urls) || photoOf(after),
          beforeText,
          afterText,
          itemId: text(row.target_item_id),
          requestedAt: text(row.created_at),
          requestedBy: text(row.requested_by_name),
          reviewedAt: text(row.exec_reviewed_at) || text(row.manager_reviewed_at),
          reviewedBy: text(row.exec_reviewed_by_name) || text(row.manager_reviewed_by_name),
        });
      })),
      readDomain("หน่วยแพ็ค", () => db.from("item_uom_conversion_logs").select("id,brand_code,branch_code,item_id,change_summary_th,reason,actor_name,review_status,before_json,created_at,manager_reviewed_by_name,manager_reviewed_at,reviewed_by_name,reviewed_at").order("created_at", { ascending: false }).limit(80), (rows) => rows.map((row) => {
        const itemLabel = itemsById.get(text(row.item_id)) || "วัตถุดิบ";
        return blankCard({
          id: text(row.id), tab: "item", kind: "UOM", brand: text(row.brand_code) || brand, branch: text(row.branch_code),
          title: `ล็อกหน่วยแพ็ค · ${itemLabel} → ${text(row.change_summary_th)}`,
          detail: `${text(row.actor_name)} · ${text(row.reason)}`,
          status: text(row.review_status), lane: laneOf(text(row.review_status)), beforeText: uomBeforeText(row.before_json), afterText: text(row.change_summary_th), itemId: text(row.item_id),
          requestedAt: text(row.created_at),
          requestedBy: text(row.actor_name),
          reviewedAt: text(row.reviewed_at) || text(row.manager_reviewed_at),
          reviewedBy: text(row.reviewed_by_name) || text(row.manager_reviewed_by_name),
        });
      })),
      readDomain("คำขอกะ", () => db.from("wfm_shift_requests").select("id,brand_code,branch_code,request_no,request_type,status,reason,target_date,target_end_date,source_shift_code,requester_employee_id,swap_with_employee_id,source_assignment_id,swap_target_assignment_id,origin_source,actual_check_in_at,check_in_shift_slot,cover_pay_mode,cover_deduction_mode,reviewed_by_name,review_note,created_at,reviewed_at,manager_pre_approved_name,manager_pre_approved_at,takeover_mode,owner_pin_status,owner_original_checkin_at,takeover_cutoff_at,onsite_approver_tier,onsite_approver_name").order("created_at", { ascending: false }).limit(80), (rows) => rows.map((row) => {
        const meta = shiftMetaOf(row, rows, people, branchBook, assignments);
        return blankCard({
          id: text(row.id), tab: "shift", kind: "SHIFT", brand: text(row.brand_code), branch: text(row.branch_code),
          title: `${meta.requestNo} · ${meta.requestTypeLabel}`,
          detail: `${meta.dateLabel} · ${meta.shiftLabel} · ${meta.cleanReason}`,
          status: text(row.status), lane: laneOf(text(row.status)),
          shiftMeta: meta,
          requestedAt: text(row.created_at),
          requestedBy: text(row.origin_source) === "CHECKIN_DEVIATION" || text(row.origin_source) === "GOVERNED_TAKEOVER" ? meta.actualStaffLabel : staffLabel(people.get(text(row.requester_employee_id))),
          effectiveDateLabel: `กะวันที่ ${meta.dateLabel}`,
          reviewedAt: text(row.reviewed_at) || text(row.manager_pre_approved_at),
          reviewedBy: text(row.reviewed_by_name) || text(row.manager_pre_approved_name),
        });
      })),
      readDomain("ตารางกะ", () => db.from("wfm_monthly_rosters").select("id,brand_code,branch_code,roster_year,roster_month,status,submitted_at,approved_at,created_at,updated_at").limit(40), (rows) => rows.filter((row) => text(row.status) === "PENDING_APPROVAL").map((row) => blankCard({
        id: text(row.id), tab: "shift", kind: "ROSTER", brand: text(row.brand_code), branch: text(row.branch_code),
        title: `ตารางกะ ${text(row.branch_code)} ${text(row.roster_month)}/${text(row.roster_year)}`,
        detail: "รอประกาศตารางกะรายเดือน",
        status: text(row.status), lane: "exec", year: Number(row.roster_year) || 0, month: Number(row.roster_month) || 0,
        requestedAt: text(row.submitted_at) || text(row.updated_at) || text(row.created_at),
        effectiveDateLabel: `งวดเดือน ${text(row.roster_month)}/${Number(row.roster_year) + 543}`,
        reviewedAt: text(row.approved_at),
      }))),
      readDomain("แก้ยอดปิดกะ", () => db.from("operation_change_requests").select("id,request_no,branch_code,work_date,shift_type,requested_by_name,edit_reason,approval_status,created_at,reviewed_by_name,reviewed_at,review_comment").order("created_at", { ascending: false }).limit(80), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "ops", kind: "OPERATION", brand, branch: text(row.branch_code),
        title: `${text(row.request_no)} · แก้ยอดปิดกะ ${text(row.shift_type)}`,
        detail: `${text(row.work_date)} · ${text(row.requested_by_name)} · ${text(row.edit_reason)}${text(row.review_comment) ? ` · ${text(row.review_comment)}` : ""}`,
        status: text(row.approval_status), lane: laneOf(text(row.approval_status) === "PENDING" ? "PENDING" : text(row.approval_status)),
        requestedAt: text(row.created_at),
        requestedBy: text(row.requested_by_name),
        effectiveDateLabel: text(row.work_date) ? `ยอดปิดกะวันที่ ${formatFnbDateTH(text(row.work_date))}` : "",
        reviewedAt: text(row.reviewed_at),
        reviewedBy: text(row.reviewed_by_name),
      }))),
      readDomain("ยืมสาขา", async () => {
        const listed = await db.from("branch_stock_requests").select("id,doc_no,request_no,brand_code,transfer_mode,request_mode,status,governance_status,from_branch_code,to_branch_code,item_id,item_code,item_name_th,original_requested_qty,requested_qty,approved_qty,count_uom,display_uom,requested_input_qty,requested_input_uom,requested_by_name,created_by_name,lender_approved_by_name,lender_approved_at,lender_note,dispatched_qty,dispatched_by_name,dispatched_at,received_good_qty,received_by_name,received_at,note,request_note,created_at,requested_at,exec_ack_by_name,exec_ack_at,rejected_by_name,rejected_at,reject_reason,uom_to_recipe_factor,is_catch_weight_piece,remaining_loan_qty,due_return_date,in_transit_return_qty").order("created_at", { ascending: false }).limit(80);
        if (listed.error) return listed;
        const source = asRows(listed.data);
        const stockRows = source.flatMap((row) => [text(row.from_branch_code), text(row.to_branch_code)].filter(Boolean).map((branch) => ({
          branch,
          itemId: text(row.item_id),
          factor: num(row.uom_to_recipe_factor) || 1,
          pieces: row.is_catch_weight_piece === true,
          uom: text(row.display_uom) || text(row.count_uom) || "ชิ้น",
        })));
        const stock = await describeBranchItemStockAction(stockRows);
        return { data: source.map((row) => ({ ...row, lender_stock_text: stock.data[`${text(row.from_branch_code)}|${text(row.item_id)}`] || "", borrower_stock_text: stock.data[`${text(row.to_branch_code)}|${text(row.item_id)}`] || "" })), error: null };
      }, (rows) => rows.map((row) => {
        const mode = text(row.request_mode) || text(row.transfer_mode);
        const fromBranch = text(row.from_branch_code);
        const toBranch = text(row.to_branch_code);
        const uom = text(row.display_uom) || text(row.count_uom) || "ชิ้น";
        const origQty = num(row.original_requested_qty) || num(row.requested_qty);
        const approvedQty = num(row.approved_qty) || num(row.requested_qty);
        const requester = text(row.requested_by_name) || text(row.created_by_name) || "พนักงาน";
        const inputLabel = num(row.requested_input_qty) > 0 ? ` (กรอก ${num(row.requested_input_qty)} ${text(row.requested_input_uom)})` : "";
        const lenderName = text(row.lender_approved_by_name);
        const lenderLine = lenderName
          ? `✅ สาขา ${fromBranch} อนุมัติแล้วโดย: ${lenderName} · ${formatFnbDateTimeTH(text(row.lender_approved_at))}${approvedQty < origQty ? ` (ปรับลดจำนวนจาก ${origQty} ➡️ ให้ยืมได้จริง ${approvedQty} ${uom})` : ` (ให้ครบ ${approvedQty} ${uom})`}${text(row.lender_note) ? ` · หมายเหตุ: ${text(row.lender_note)}` : ""}`
          : `⏳ รอสาขา ${fromBranch} กดอนุมัติ`;
        const shipped = num(row.received_good_qty) > 0
          ? `ปลายทางรับเข้าคลังเมื่อ ${formatFnbDateTimeTH(text(row.received_at))}${text(row.received_by_name) ? ` โดย ${text(row.received_by_name)}` : ""}`
          : num(row.dispatched_qty) > 0
            ? `ตัดสต็อกส่งออกเมื่อ ${formatFnbDateTimeTH(text(row.dispatched_at))}${text(row.dispatched_by_name) ? ` โดย ${text(row.dispatched_by_name)}` : ""}`
            : "รอแพ็กส่ง";
        const requestStatus = text(row.status);
        const governance = text(row.governance_status);
        const moving = ["REQUESTED", "IN_TRANSIT", "ACTIVE_LOAN", "RETURN_IN_TRANSIT"].includes(requestStatus);
        const closed = ["COMPLETED", "CANCELLED", "REJECTED"].includes(requestStatus) || governance === "CANCELLED" || governance === "REJECTED";
        const lane = closed
          ? "done"
          : governance === "EXEC_ACKNOWLEDGED" && moving
            ? "active_loan"
            : governance === "PENDING_EXEC_ACK"
              ? "exec"
              : laneOf(governance);
        const remaining = num(row.remaining_loan_qty);
        const due = text(row.due_return_date);
        const returning = num(row.in_transit_return_qty);
        return blankCard({
          id: text(row.id), tab: "ops", kind: "LOAN", brand: text(row.brand_code), branch: fromBranch, counterBranch: toBranch,
          title: `${text(row.doc_no) || text(row.request_no)} · ${mode === "LOAN" ? "ขอยืมสินค้า" : "โอนขาด"} · ${text(row.item_code)} ${text(row.item_name_th)}`,
          detail: `ผู้ขอ: ${requester} (${toBranch}) ขอจาก ${fromBranch} · ขอ ${origQty} ${uom}${inputLabel}\n${lenderLine}\n${text(row.lender_stock_text)}\nสต็อกสาขาผู้ยืม ${toBranch}: ${text(row.borrower_stock_text).replace(/^📦 สต็อกคงเหลือที่ .*? ตอนนี้: /, "")}\nสถานะส่งของ: ${shipped}${text(row.dispatched_by_name) ? ` · ผู้ส่ง ${text(row.dispatched_by_name)}` : ""}${remaining > 0 ? `\nยอดค้างคืน ${remaining} ${uom}${due ? ` · ครบกำหนดคืน ${due}` : ""}` : ""}${returning > 0 ? `\nกำลังส่งคืน ${returning} ${uom}` : ""}${text(row.reject_reason) ? `\n✕ ปฏิเสธโดย ${text(row.rejected_by_name)} เมื่อ ${formatFnbDateTimeTH(text(row.rejected_at))}: ${text(row.reject_reason)}` : ""}`,
          status: governance, lane,
          requestedAt: text(row.requested_at) || text(row.created_at),
          requestedBy: `${requester} (${toBranch})`,
          reviewedAt: text(row.exec_ack_at) || text(row.rejected_at) || text(row.lender_approved_at),
          reviewedBy: text(row.exec_ack_by_name) || text(row.rejected_by_name) || text(row.lender_approved_by_name),
        });
      })),
      readDomain("ส่งปิดกะย้อนหลัง", async () => {
        const listed = await db.from("shift_closings").select("id,branch_code,work_date,shift_type,staff_name,maker_name,checker_name,verification_status,net_sales_inc_vat,cash_pos_amount,qr_amount,lineman_gross_amount,grab_gross_amount,webapp_amount,actual_drawer_total_cash,expected_drawer_cash,cash_variance_reason,seven_eleven_deposit_amount,slip_image_urls,is_late_backfill,late_backfill_hours,late_reason_category,late_reason_text,late_exec_ack_status,late_exec_ack_by_name,late_exec_ack_at,late_exec_ack_note,maker_submitted_at,updated_at").eq("is_late_backfill", true).order("updated_at", { ascending: false }).limit(80);
        if (listed.error) return listed;
        let allowed = new Set(branchBook.keys());
        if (brand === "ALL") {
          const allBranches = await db.from("branches").select("branch_code").limit(40);
          allowed = new Set(asRows(allBranches.data).map((row) => text(row.branch_code)));
        }
        return { data: asRows(listed.data).filter((row) => allowed.has(text(row.branch_code))), error: null };
      }, (rows) => rows.map((row) => {
        const ack = text(row.late_exec_ack_status) || "PENDING_EXEC_ACK";
        const shiftLabel = text(row.shift_type) === "AFTERNOON" ? "กะบ่าย" : "กะเช้า";
        return blankCard({
          id: text(row.id), tab: "ops", kind: "LATE_SHIFT_BACKFILL", brand, branch: text(row.branch_code),
          title: `ส่งปิดกะย้อนหลัง · ${text(row.branch_code)} · ${shiftLabel} · ${formatFnbDateTH(text(row.work_date))}`,
          detail: [
            `ล่าช้า ${num(row.late_backfill_hours)} ชม.`,
            `หมวดสาเหตุ: ${text(row.late_reason_category) || "OTHER"}`,
            `คำชี้แจง: ${text(row.late_reason_text) || "—"}`,
            `สถานะตรวจทาน: ${text(row.verification_status) || "—"}`,
            `ยอดสุทธิ ${num(row.net_sales_inc_vat).toLocaleString("th-TH")} บาท`,
            `เงินสด ${num(row.cash_pos_amount).toLocaleString("th-TH")} · QR ${num(row.qr_amount).toLocaleString("th-TH")} · LINE MAN ${num(row.lineman_gross_amount).toLocaleString("th-TH")} · Grab ${num(row.grab_gross_amount).toLocaleString("th-TH")} · Web/App ${num(row.webapp_amount).toLocaleString("th-TH")}`,
            `เงินในเก๊ะ ${num(row.actual_drawer_total_cash).toLocaleString("th-TH")} (ควรมี ${num(row.expected_drawer_cash).toLocaleString("th-TH")})${text(row.cash_variance_reason) ? ` · ${text(row.cash_variance_reason)}` : ""}`,
            `ฝากเงินปิดร้าน ${num(row.seven_eleven_deposit_amount).toLocaleString("th-TH")} บาท`,
            text(row.late_exec_ack_note) ? `หมายเหตุผู้บริหาร: ${text(row.late_exec_ack_note)}` : "",
          ].filter(Boolean).join("\n"),
          status: ack,
          lane: ack === "PENDING_EXEC_ACK" ? "exec" : "done",
          photo: photoOf(row.slip_image_urls),
          effectiveDateLabel: `ยอดขายวันที่ ${formatFnbDateTH(text(row.work_date))}`,
          requestedAt: text(row.maker_submitted_at) || text(row.updated_at),
          requestedBy: text(row.maker_name) || text(row.staff_name),
          reviewedAt: text(row.late_exec_ack_at),
          reviewedBy: text(row.late_exec_ack_by_name),
        });
      })),
      readDomain("ยกเลิกเบิก/ย้ายคลัง", () => db.from("stock_void_requests").select("*").order("created_at", { ascending: false }).limit(120), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "ops", kind: "STOCK_VOID", brand: text(row.brand_code) || brand, branch: text(row.branch_code),
        title: `${text(row.request_no)} · ${text(row.item_label) || "รายการยกเลิก"}`,
        detail: [`ประเภท: ${text(row.target_type) === "BAR_WIP_BATCH" ? "ต้มเบส/เบิกเปิดขึ้นบาร์" : "ย้ายคลังในร้าน"}`, text(row.movement_detail), `ผู้ขอ: ${text(row.requested_by_name) || "—"}`, `เหตุผล: ${text(row.reason) || "—"}`, text(row.reversal_summary) ? `ผลคืนสต็อก: ${text(row.reversal_summary)}` : "", text(row.review_note) ? `หมายเหตุผู้ตรวจ: ${text(row.review_note)}` : ""].filter(Boolean).join("\n"),
        status: text(row.status), lane: text(row.status) === "PENDING_APPROVAL" ? "manager" : "done",
        photo: text(row.photo_url),
        requestedAt: text(row.created_at),
        requestedBy: text(row.requested_by_name),
        reviewedAt: text(row.reviewed_at),
        reviewedBy: text(row.reviewed_by_name),
      }))),
    ]);
    const allowedBrands = new Set(allowedFnbBrandsOf(ctx));
    const cards = domains.flatMap((domain) => domain.cards).filter((card) => {
      if (!ctx.isSuperAdmin && card.brand && !allowedBrands.has(card.brand as "LUCKY_CUP" | "CHATORN")) return false;
      return !brand || brand === "ALL" || !card.brand || card.brand === brand;
    });
    cards.sort((left, right) => (right.requestedAt || "").localeCompare(left.requestedAt || ""));
    return result({
      role: exec ? "exec" : ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits ? "manager" : "viewer",
      canViewCost: ctx.fnbGuardrailPermissions.can_view_cost_price === true,
      warning: [nameWarning, ...domains.map((domain) => domain.warning)].filter(Boolean).join(" · "),
      cards,
    });
  } catch (error) {
    return caught(empty, error, "อ่านศูนย์อนุมัติร้านน้ำไม่สำเร็จ");
  }
}

export async function resolvePosUnmappedQueueAction(id: string): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer", "store_portal"]);
    if (!isFnbExecutive(ctx) && ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && !ctx.fnbGuardrailPermissions.can_approve_financial_edits) {
      return result({ ok: false }, "ไม่มีสิทธิ์ปิดคิวสลิป");
    }
    const saved = await schemaAdmin().schema("fnb").from("pos_unmapped_menu_queue").update({ status: "RESOLVED" }).eq("id", id);
    if (saved.error) return result({ ok: false }, saved.error.message || "ปิดรายการสลิปไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ปิดรายการสลิปไม่สำเร็จ");
  }
}

export async function decideFnbApprovalAction(input: {
  kind: string;
  id: string;
  decision: "PASS" | "REJECT" | "FINAL" | "SKIP";
  note?: string;
  brand: string;
  branch: string;
  year?: number;
  month?: number;
  itemId?: string;
  purchasePrice?: number;
  vatMode?: string;
  shiftActionMode?: "SHIFT_SWAP" | "DAY_OFF_SWAP" | "SHIFT_COVER" | "DOUBLE_SHIFT";
  swapTargetAssignmentId?: string | null;
  coverPayMode?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer", "store_portal"]);
    const exec = isFnbExecutive(ctx, input.brand);
    if (!exec && ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && !ctx.fnbGuardrailPermissions.can_approve_financial_edits && !ctx.fnbModulePermissions.master_items_bom) {
      return result({ ok: false }, "ไม่มีสิทธิ์พิจารณาคำขอร้านน้ำ");
    }
    if ((input.decision === "FINAL" || input.decision === "SKIP") && !exec) return result({ ok: false }, "ขั้นสุดท้ายเป็นของพี่มะเส็ง");
    const note = input.note?.trim() || (input.decision === "REJECT" ? "ตีกลับจากศูนย์อนุมัติร้านน้ำ" : "ผ่านศูนย์อนุมัติร้านน้ำ");
    if (input.kind === "LATE_SHIFT_BACKFILL") {
      const saved = await reviewLateShiftBackfillAckAction({ closingId: input.id, decision: input.decision === "REJECT" ? "RETURN" : "ACK", note });
      return result({ ok: saved.data.ok }, saved.error);
    }
    if (input.kind === "MENU") {
      const saved = await reviewStoreMenuProposalAction({ branchCode: input.branch, proposalId: input.id, decision: input.decision, note });
      return result({ ok: saved.data.ok }, saved.error);
    }
    if (input.kind === "ITEM") {
      const saved = await reviewStoreItemProposalAction({ proposalId: input.id, decision: input.decision, note, purchasePrice: input.purchasePrice, vatMode: input.vatMode });
      return result({ ok: saved.data.ok }, saved.error);
    }
    if (input.kind === "UOM") {
      const db = schemaAdmin().schema("fnb");
      if (input.decision === "REJECT") {
        const marked = await db.from("item_uom_conversion_logs").update({ review_status: "REJECTED", reviewed_by: ctx.userId, reviewed_by_name: ctx.displayActorName, reviewed_at: new Date().toISOString() }).eq("id", input.id);
        if (marked.error) return result({ ok: false }, marked.error.message || "ตีกลับหน่วยแพ็คไม่สำเร็จ");
        return result({ ok: true });
      }
      if (!exec) {
        const marked = await db.from("item_uom_conversion_logs").update({ review_status: "PENDING_ADMIN_REVIEW", reviewed_by: ctx.userId, reviewed_by_name: ctx.displayActorName, reviewed_at: new Date().toISOString() }).eq("id", input.id);
        if (marked.error) return result({ ok: false }, marked.error.message || "ส่งต่อหน่วยแพ็คไม่สำเร็จ");
        return result({ ok: true });
      }
      if (input.itemId) {
        await db.from("items").update({ is_uom_locked: true, uom_locked_by: ctx.userId, uom_locked_by_name: ctx.displayActorName, uom_locked_at: new Date().toISOString() }).eq("id", input.itemId);
        await db.from("item_uom_conversions").update({ approval_status: "APPROVED" }).eq("item_id", input.itemId);
      }
      const marked = await db.from("item_uom_conversion_logs").update({ review_status: "REVIEWED_LOCKED", reviewed_by: ctx.userId, reviewed_by_name: ctx.displayActorName, reviewed_at: new Date().toISOString() }).eq("id", input.id);
      if (marked.error) return result({ ok: false }, marked.error.message || "ล็อกหน่วยแพ็คไม่สำเร็จ");
      return result({ ok: true });
    }
    if (input.kind === "SHIFT") {
      const mode = input.shiftActionMode;
      if (input.decision !== "REJECT") {
        if (mode === "SHIFT_SWAP" && !text(input.swapTargetAssignmentId)) {
          return result({ ok: false }, "กรุณาเลือกช่องกะวันที่สลับคืน หรือเปลี่ยนรูปแบบเป็น สลับวันหยุดกัน (ไม่ย้ายช่องกะวันอื่นเพิ่ม)");
        }
        if (mode === "DAY_OFF_SWAP") {
          const cleared = await schemaAdmin().schema("fnb").from("wfm_shift_requests").update({
            swap_target_assignment_id: null,
            cover_pay_mode: "WAIVE_DEDUCTION",
            cover_deduction_mode: "WAIVE_DEDUCTION",
          }).eq("id", input.id);
          if (cleared.error) return result({ ok: false }, cleared.error.message || "ล้างช่องสลับคืนของใบสลับวันหยุดไม่สำเร็จ");
          const savedDayOff = await reviewWfmShiftRequestAction({
            brand: input.brand,
            requestId: input.id,
            decision: "APPROVED",
            reviewNote: note,
            overrideRequestType: "DAY_OFF_SWAP",
            overrideSwapTargetId: null,
            allowDoubleShift: false,
            coverPayMode: "WAIVE_DEDUCTION",
          });
          return result({ ok: savedDayOff.ok }, savedDayOff.ok ? null : savedDayOff.error || "บันทึกผลกะไม่สำเร็จ");
        }
      }
      const saved = await reviewWfmShiftRequestAction({
        brand: input.brand,
        requestId: input.id,
        decision: input.decision === "REJECT" ? "REJECTED" : "APPROVED",
        reviewNote: note,
        ...(mode === "DOUBLE_SHIFT" ? { overrideRequestType: "SHIFT_COVER", overrideSwapTargetId: null, allowDoubleShift: true, coverPayMode: input.coverPayMode } : {}),
        ...(mode === "SHIFT_SWAP" ? { overrideRequestType: "SHIFT_SWAP", overrideSwapTargetId: input.swapTargetAssignmentId || null, allowDoubleShift: false } : {}),
        ...(mode === "SHIFT_COVER" ? { overrideRequestType: "SHIFT_COVER", overrideSwapTargetId: null, allowDoubleShift: false, coverPayMode: input.coverPayMode } : {}),
        ...(mode === "DAY_OFF_SWAP" ? { overrideRequestType: "DAY_OFF_SWAP", overrideSwapTargetId: null, allowDoubleShift: false, coverPayMode: "WAIVE_DEDUCTION" } : {}),
      });
      return result({ ok: saved.ok }, saved.ok ? null : saved.error || "บันทึกผลกะไม่สำเร็จ");
    }
    if (input.kind === "ROSTER") {
      const saved = await transitionWfmRosterStatusAction({ brand: input.brand, branchCode: input.branch, year: input.year || 0, month: input.month || 0, targetStatus: "PUBLISHED", note });
      return result({ ok: saved.ok }, saved.ok ? null : saved.error || "ประกาศตารางกะไม่สำเร็จ");
    }
    if (input.kind === "OPERATION") {
      if (!exec && input.decision === "PASS") {
        const marked = await schemaAdmin().schema("fnb").from("operation_change_requests").update({ approval_status: "PENDING_EXEC" }).eq("id", input.id);
        if (marked.error) return result({ ok: false }, marked.error.message || "ส่งต่อคำขอแก้ยอดไม่สำเร็จ");
        return result({ ok: true });
      }
      const saved = await reviewShiftChangeAction(input.id, input.decision === "REJECT" ? "REJECTED" : "APPROVED", note);
      return result({ ok: saved.data.ok }, saved.error || saved.data.message || null);
    }
    if (input.kind === "STOCK_VOID") {
      const saved = await reviewStockVoidRequestAction({ requestId: input.id, decision: input.decision === "REJECT" ? "REJECT" : "APPROVE", note });
      return result({ ok: saved.data.ok }, saved.error);
    }
    if (input.kind === "LOAN") {
      const current = asRows((await schemaAdmin().schema("fnb").from("branch_stock_requests").select("governance_status,requested_qty,original_requested_qty").eq("id", input.id).limit(1)).data)[0];
      const governance = text(current?.governance_status);
      if (input.decision === "REJECT") {
        const saved = await lenderDecideBranchRequestAction({ requestId: input.id, branchCode: input.branch, decision: "REJECT", note: note });
        return result({ ok: saved.data.ok }, saved.error);
      }
      if (governance === "PENDING_EXEC_ACK") {
        const saved = await acknowledgeBranchLoanAction({ requestId: input.id, note });
        return result({ ok: saved.data.ok }, saved.error);
      }
      const saved = await lenderDecideBranchRequestAction({
        requestId: input.id,
        branchCode: input.branch,
        decision: "APPROVE",
        approvedQty: num(current?.original_requested_qty) || num(current?.requested_qty),
        note,
      });
      return result({ ok: saved.data.ok }, saved.error);
    }
    return result({ ok: false }, "ไม่รู้จักประเภทคำขอ");
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกผลอนุมัติไม่สำเร็จ");
  }
}
