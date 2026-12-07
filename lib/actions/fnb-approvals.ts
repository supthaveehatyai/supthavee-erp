"use server";

import { reviewWfmShiftRequestAction, transitionWfmRosterStatusAction } from "@/app/actions/fnb/schedule-actions";
import { acknowledgeBranchLoanAction, describeBranchItemStockAction, lenderDecideBranchRequestAction } from "@/lib/actions/fnb-branch-loans";
import { reviewStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { reviewStoreMenuProposalAction } from "@/lib/actions/fnb-menu-proposals";
import { reviewShiftChangeAction } from "@/lib/actions/fnb-operations";
import { asRows, caught, num, result, text } from "@/lib/fnb/rows";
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
  const raw = text(value);
  const date = new Date(raw || Date.now());
  if (Number.isNaN(date.getTime())) return raw.slice(0, 16).replace("T", " ");
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const pick = (kind: string) => parts.find((part) => part.type === kind)?.value || "00";
  return `${pick("day")}/${pick("month")} ${pick("hour")}:${pick("minute")} น.`;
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
  lane: "manager" | "exec" | "done";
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
};

function blankCard(partial: Pick<ApprovalCard, "id" | "tab" | "kind" | "brand" | "branch" | "title" | "detail" | "status" | "lane"> & Partial<ApprovalCard>): ApprovalCard {
  return { photo: "", beforeText: "", afterText: "", year: 0, month: 0, itemId: "", menuCode: "", cupSize: "", retailPrice: 0, targetMenuId: "", counterBranch: "", ...partial };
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
    const show = ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    if (!show) return result({ show: false, count: 0 });
    const db = schemaAdmin().schema("fnb");
    const [menus, items, uom] = await Promise.all([
      db.from("store_menu_proposals").select("id,status,brand_code").eq("brand_code", brand).limit(200),
      db.from("item_master_proposals").select("id,status,brand_code").eq("brand_code", brand).limit(200),
      db.from("item_uom_conversion_logs").select("id,review_status,brand_code").eq("brand_code", brand).limit(80),
    ]);
    const count = asRows(menus.data).filter((row) => MANAGER_OPEN.has(text(row.status))).length
      + asRows(items.data).filter((row) => MANAGER_OPEN.has(text(row.status))).length
      + asRows(uom.data).filter((row) => text(row.review_status) === "PENDING_MANAGER_REVIEW").length;
    return result({ show: true, count });
  } catch (error) {
    return caught({ show: false, count: 0 }, error, "อ่านคิวอนุมัติไม่สำเร็จ");
  }
}

export async function listFnbApprovalCenterAction(brand: string): Promise<FnbActionResult<{ role: "exec" | "manager" | "viewer"; canViewCost: boolean; warning: string; cards: ApprovalCard[] }>> {
  const empty = { role: "viewer" as const, canViewCost: false, warning: "", cards: [] as ApprovalCard[] };
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer", "store_portal"]);
    const exec = ctx.isSuperAdmin;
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
    const nameWarning = [itemPages.error ? `วัตถุดิบ: ${itemPages.error}` : "", basePages.error ? `น้ำเบส: ${basePages.error}` : ""].filter(Boolean).join(" · ");
    const openMenu = new Set([...MANAGER_OPEN, ...EXEC_OPEN]);
    const domains = await Promise.all([
      readDomain("คำขอเมนู", () => db.from("store_menu_proposals").select("id,brand_code,branch_code,proposal_type,menu_name_th,menu_code,change_reason,status,requested_by_name,last_submitted_by_name,target_linked_item_id,target_menu_id,proposed_bom_json,activity_timeline_json,assigned_staff_name,created_at").limit(160), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "menu", kind: "MENU", brand: text(row.brand_code), branch: text(row.branch_code) || homeBranch(text(row.brand_code)),
        title: `${text(row.proposal_type)} · ${text(row.menu_name_th) || text(row.menu_code)}`,
        detail: [`ผู้ขอตั้งต้น: ${text(row.requested_by_name) || "—"}`, `ผู้ส่งสูตรล่าสุด: ${text(row.last_submitted_by_name) || text(row.requested_by_name) || "—"}`, text(row.assigned_staff_name) ? `มอบหมายให้: ${text(row.assigned_staff_name)}` : "", text(row.change_reason), bomStory(row.proposed_bom_json, itemsById, itemsByCode, bases), "📜 ประวัติผู้ดำเนินการทั้งหมด (Chain of Custody)", custodyStory(row.activity_timeline_json, text(row.requested_by_name), row.created_at)].filter(Boolean).join("\n"),
        status: text(row.status), lane: laneOf(text(row.status)), itemId: text(row.target_linked_item_id), menuCode: text(row.menu_code), targetMenuId: text(row.target_menu_id),
      }))),
      readDomain("เมนูรอสูตร", async () => {
        const [menuRows, proposalRows] = await Promise.all([
          db.from("menus").select("id,brand_code,menu_code,menu_name_th,cup_size,retail_price,is_active,is_bom_pending,is_provisional_hidden,created_by_name").eq("is_active", true).eq("is_bom_pending", true).limit(200),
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
      }))),
      readDomain("สลิปยังจับคู่", () => db.from("pos_unmapped_menu_queue").select("id,brand_code,branch_code,slip_item_label,qty_sold,status,pos_cat_code").limit(80), (rows) => rows.filter((row) => text(row.status) !== "RESOLVED").map((row) => blankCard({
        id: text(row.id), tab: "menu", kind: "UNMAPPED_SLIP", brand: text(row.brand_code), branch: text(row.branch_code) || homeBranch(text(row.brand_code)),
        title: text(row.slip_item_label),
        detail: `${text(row.branch_code)} · ขาย ${num(row.qty_sold)} · หมวด ${text(row.pos_cat_code) || "—"}`,
        status: text(row.status) || "OPEN", lane: "manager",
      }))),
      readDomain("คำขอวัตถุดิบ", () => db.from("item_master_proposals").select("id,proposal_no,brand_code,branch_code,proposal_type,item_name_th,short_code,item_category,reason,status,requested_by_name,before_snapshot_json,proposed_payload_json,photo_urls,target_item_id,created_at").order("created_at", { ascending: false }).limit(120), (rows) => rows.map((row) => {
        const before = payloadOf(row.before_snapshot_json);
        const after = payloadOf(row.proposed_payload_json);
        return blankCard({
          id: text(row.id), tab: "item", kind: "ITEM", brand: text(row.brand_code), branch: text(row.branch_code),
          title: `${text(row.proposal_no)} · ${text(row.proposal_type)} · ${text(row.short_code)} ${text(row.item_name_th)}`,
          detail: `${text(row.requested_by_name)} · ${text(row.item_category)} · ${text(row.reason)}`,
          status: text(row.status), lane: laneOf(text(row.status)), photo: photoOf(row.photo_urls) || photoOf(after),
          beforeText: text(before.name_th) ? `${text(before.name_th)} · ${text(before.count_uom)} · ${text(before.recipe_per_count_uom)}` : "วัตถุดิบใหม่",
          afterText: `${text(after.name) || text(row.item_name_th)} · ${text(after.countUom)}`,
          itemId: text(row.target_item_id),
        });
      })),
      readDomain("หน่วยแพ็ค", () => db.from("item_uom_conversion_logs").select("id,brand_code,branch_code,item_id,change_summary_th,reason,actor_name,review_status").order("created_at", { ascending: false }).limit(80), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "item", kind: "UOM", brand: text(row.brand_code) || brand, branch: text(row.branch_code),
        title: `ล็อกหน่วยแพ็ค · ${text(row.change_summary_th)}`,
        detail: `${text(row.actor_name)} · ${text(row.reason)}`,
        status: text(row.review_status), lane: laneOf(text(row.review_status)), afterText: text(row.change_summary_th), itemId: text(row.item_id),
      }))),
      readDomain("คำขอกะ", () => db.from("wfm_shift_requests").select("id,brand_code,branch_code,request_no,request_type,status,reason,target_date").order("created_at", { ascending: false }).limit(80), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "shift", kind: "SHIFT", brand: text(row.brand_code), branch: text(row.branch_code),
        title: `${text(row.request_no)} · ${text(row.request_type)}`,
        detail: `${text(row.target_date)} · ${text(row.reason)}`,
        status: text(row.status), lane: laneOf(text(row.status)),
      }))),
      readDomain("ตารางกะ", () => db.from("wfm_monthly_rosters").select("id,brand_code,branch_code,roster_year,roster_month,status").limit(40), (rows) => rows.filter((row) => text(row.status) === "PENDING_APPROVAL").map((row) => blankCard({
        id: text(row.id), tab: "shift", kind: "ROSTER", brand: text(row.brand_code), branch: text(row.branch_code),
        title: `ตารางกะ ${text(row.branch_code)} ${text(row.roster_month)}/${text(row.roster_year)}`,
        detail: "รอประกาศตารางกะรายเดือน",
        status: text(row.status), lane: "exec", year: Number(row.roster_year) || 0, month: Number(row.roster_month) || 0,
      }))),
      readDomain("แก้ยอดปิดกะ", () => db.from("operation_change_requests").select("id,request_no,branch_code,work_date,shift_type,requested_by_name,edit_reason,approval_status").limit(80), (rows) => rows.map((row) => blankCard({
        id: text(row.id), tab: "ops", kind: "OPERATION", brand, branch: text(row.branch_code),
        title: `${text(row.request_no)} · แก้ยอดปิดกะ ${text(row.shift_type)}`,
        detail: `${text(row.work_date)} · ${text(row.requested_by_name)} · ${text(row.edit_reason)}`,
        status: text(row.approval_status), lane: laneOf(text(row.approval_status) === "PENDING" ? "PENDING" : text(row.approval_status)),
      }))),
      readDomain("ยืมสาขา", async () => {
        const listed = await db.from("branch_stock_requests").select("id,doc_no,request_no,brand_code,transfer_mode,request_mode,status,governance_status,from_branch_code,to_branch_code,item_id,item_code,item_name_th,original_requested_qty,requested_qty,approved_qty,count_uom,display_uom,requested_input_qty,requested_input_uom,requested_by_name,created_by_name,lender_approved_by_name,lender_approved_at,lender_note,dispatched_qty,dispatched_by_name,received_good_qty,note,request_note,created_at,uom_to_recipe_factor,is_catch_weight_piece").order("created_at", { ascending: false }).limit(80);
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
          ? `✅ สาขา ${fromBranch} อนุมัติแล้วโดย: ${lenderName}${approvedQty < origQty ? ` (ปรับลดจำนวนจาก ${origQty} ➡️ ให้ยืมได้จริง ${approvedQty} ${uom})` : ` (ให้ครบ ${approvedQty} ${uom})`}${text(row.lender_note) ? ` · หมายเหตุ: ${text(row.lender_note)}` : ""}`
          : `⏳ รอสาขา ${fromBranch} กดอนุมัติ`;
        const shipped = num(row.received_good_qty) > 0 ? "ปลายทางรับของแล้ว" : num(row.dispatched_qty) > 0 ? "ตัดสต็อกส่งออกแล้ว" : "รอแพ็กส่ง";
        const requestStatus = text(row.status);
        const governance = text(row.governance_status);
        const lane = requestStatus === "CANCELLED" || requestStatus === "REJECTED" || requestStatus === "COMPLETED" || governance === "CANCELLED" || governance === "REJECTED" || governance === "EXEC_ACKNOWLEDGED"
          ? "done"
          : governance === "PENDING_EXEC_ACK"
            ? "exec"
            : laneOf(governance);
        return blankCard({
          id: text(row.id), tab: "ops", kind: "LOAN", brand: text(row.brand_code), branch: fromBranch, counterBranch: toBranch,
          title: `${text(row.doc_no) || text(row.request_no)} · ${mode === "LOAN" ? "ขอยืมสินค้า" : "โอนขาด"} · ${text(row.item_code)} ${text(row.item_name_th)}`,
          detail: `ผู้ขอ: ${requester} (${toBranch}) ขอจาก ${fromBranch} · ขอ ${origQty} ${uom}${inputLabel}\n${lenderLine}\n${text(row.lender_stock_text)}\nสต็อกสาขาผู้ยืม ${toBranch}: ${text(row.borrower_stock_text).replace(/^📦 สต็อกคงเหลือที่ .*? ตอนนี้: /, "")}\nสถานะส่งของ: ${shipped}${text(row.dispatched_by_name) ? ` · ผู้ส่ง ${text(row.dispatched_by_name)}` : ""}`,
          status: governance, lane,
        });
      })),
    ]);
    const cards = domains.flatMap((domain) => domain.cards).filter((card) => !brand || brand === "ALL" || !card.brand || card.brand === brand);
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
    if (!ctx.isSuperAdmin && ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && !ctx.fnbGuardrailPermissions.can_approve_financial_edits) {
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
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer", "store_portal"]);
    const exec = ctx.isSuperAdmin;
    if (!exec && ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && !ctx.fnbGuardrailPermissions.can_approve_financial_edits && !ctx.fnbModulePermissions.master_items_bom) {
      return result({ ok: false }, "ไม่มีสิทธิ์พิจารณาคำขอร้านน้ำ");
    }
    if ((input.decision === "FINAL" || input.decision === "SKIP") && !exec) return result({ ok: false }, "ขั้นสุดท้ายเป็นของพี่มะเส็ง");
    const note = input.note?.trim() || (input.decision === "REJECT" ? "ตีกลับจากศูนย์อนุมัติร้านน้ำ" : "ผ่านศูนย์อนุมัติร้านน้ำ");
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
      const saved = await reviewWfmShiftRequestAction({ brand: input.brand, requestId: input.id, decision: input.decision === "REJECT" ? "REJECTED" : "APPROVED", reviewNote: note });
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
