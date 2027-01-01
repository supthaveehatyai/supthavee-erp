"use server";

import { BOM_ITEM_CATEGORIES, isPackagingCode, sortCodeName, standardPackCodes, utilityIngredient } from "@/lib/fnb/bom-picker";
import { approverStillCoversNewWork } from "@/lib/fnb/due-resignations";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

const LEGACY_PACK_CODES: Record<string, string> = { "STR-L": "STRAW-THICK", "STR-S": "STRAW-THIN", "SLV-HOT": "SLEEVE-R" };

function itemIdForCode(catalog: Record<string, unknown>[], code: string): string {
  const wanted = code.trim().toUpperCase();
  if (!wanted) return "";
  const probes = [wanted, LEGACY_PACK_CODES[wanted]].filter((value, index, list): value is string => Boolean(value) && list.indexOf(value) === index);
  for (const probe of probes) {
    const found = catalog.find((row) => {
      const aliases = Array.isArray(row.alias_codes) ? row.alias_codes.map((alias) => text(alias).toUpperCase()) : [];
      return text(row.short_code).toUpperCase() === probe || aliases.includes(probe);
    });
    if (found) return text(found.id);
  }
  return "";
}

type BomLine = {
  componentType: "RAW_ITEM" | "PREP_BASE" | "UTILITY";
  itemId: string;
  prepBaseCode: string;
  shortCode: string;
  usageQty: number;
  usageUom: string;
  isPackaging: boolean;
  utilityCode?: string;
};

type ProposalContext = {
  categories: { code: string; name: string; groupType: string }[];
  menus: { id: string; code: string; name: string; size: string; temp: string; category: string; posCat: string; price: number; isBomPending: boolean }[];
  lines: (BomLine & { menuId: string })[];
  items: { id: string; code: string; name: string; uom: string; category: string }[];
  bases: { code: string; name: string }[];
  approvers: { id: string; name: string; position: string }[];
  requesterEmployeeId: string;
};

function slugOf(name: string): string {
  const latin = name.normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (latin.length >= 3) return latin.slice(0, 12);
  let hash = 0;
  for (const ch of name) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
  return hash.toString(36).toUpperCase().slice(0, 8);
}

function isPackCode(code: string): boolean {
  return isPackagingCode(code);
}

function timelineOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : [];
}

async function writeProposalActivity(input: {
  brandCode: string;
  branchCode?: string | null;
  proposalId: string;
  menuId?: string | null;
  eventCode: string;
  actorUserId?: string | null;
  actorName?: string | null;
  targetEmployeeId?: string | null;
  targetStaffName?: string | null;
  note?: string | null;
  snapshot?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    const saved = await schemaAdmin().schema("fnb").from("proposal_activity_logs").insert({
      brand_code: input.brandCode,
      branch_code: input.branchCode || null,
      proposal_domain: "MENU_BOM",
      proposal_id: input.proposalId,
      target_menu_id: input.menuId || null,
      action_code: input.eventCode,
      event_type: input.eventCode,
      actor_user_id: input.actorUserId || null,
      actor_name: input.actorName || "ผู้ใช้งาน",
      target_staff_employee_id: input.targetEmployeeId || null,
      target_staff_name: input.targetStaffName || null,
      note: input.note || null,
      payload_snapshot_json: input.snapshot || {},
    });
    if (saved.error) console.warn("proposal_activity_logs", saved.error.message || "บันทึกประวัติคำขอไม่สำเร็จ");
  } catch (error) {
    console.warn("proposal_activity_logs", error instanceof Error ? error.message : "บันทึกประวัติคำขอไม่สำเร็จ");
  }
}

async function employeeOf(userId: string): Promise<Record<string, unknown> | null> {
  const listed = await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,user_id,position_title,employment_type,employment_status,is_active,primary_branch_code,allowed_branch_codes").eq("user_id", userId).limit(1);
  return asRows(listed.data)[0] ?? null;
}

async function sameBrandBranches(left: string, right: string): Promise<boolean> {
  if (!left || !right) return false;
  if (left === right) return true;
  const listed = await schemaAdmin().schema("fnb").from("branches").select("branch_code,brand_code").limit(30);
  const brand = new Map(asRows(listed.data).map((row) => [text(row.branch_code), text(row.brand_code)]));
  const first = brand.get(left);
  const second = brand.get(right);
  return Boolean(first && second && first === second);
}

function inBranch(row: Record<string, unknown>, branchCode: string): boolean {
  const allowed = Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((code) => text(code)) : [];
  return text(row.primary_branch_code) === branchCode || allowed.includes(branchCode);
}

export async function listStoreMenuProposalContextAction(brand: string, branchCode: string): Promise<FnbActionResult<ProposalContext>> {
  const empty: ProposalContext = { categories: [], menus: [], lines: [], items: [], bases: [], approvers: [], requesterEmployeeId: "" };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(empty, access.error);
    const db = schemaAdmin().schema("fnb");
    const [categories, menus, lines, items, bases, employees, me] = await Promise.all([
      db.from("pos_slip_categories").select("pos_cat_code,display_name_th,sort_order,is_active,category_group_type").eq("brand_code", brand).eq("is_active", true).order("sort_order", { ascending: true }).limit(20),
      db.from("menus").select("id,menu_code,menu_name_th,cup_size,temperature,menu_category,pos_cat_code,retail_price,is_active,is_bom_pending,is_provisional_hidden").eq("brand_code", brand).eq("is_active", true).order("menu_name_th", { ascending: true }).limit(800),
      db.from("menu_bom_lines").select("menu_id,component_type,item_id,prep_base_code,utility_code,usage_qty,usage_uom,is_packaging").limit(4000),
      db.from("items").select("id,short_code,name_th,recipe_uom,base_uom_label,count_uom,item_category,is_active,is_provisional_hidden,brand_scope").eq("brand_scope", brand).eq("is_active", true).order("short_code", { ascending: true }).limit(800),
      db.from("prep_bases").select("base_code,base_name_th,brand_code,is_active").eq("brand_code", brand).eq("is_active", true).limit(40),
      db.from("employees").select("id,nickname,full_name_th,position_title,employment_type,employment_status,is_active,primary_branch_code,allowed_branch_codes,user_id,scheduled_last_work_date").eq("employment_status", "ACTIVE").eq("is_active", true).limit(300),
      employeeOf(access.userId),
    ]);
    const itemCode = new Map(asRows(items.data).map((row) => [text(row.id), text(row.short_code)]));
    const requesterId = text(me?.id);
    return result({
      categories: asRows(categories.data).map((row) => ({ code: text(row.pos_cat_code), name: text(row.display_name_th), groupType: text(row.category_group_type) })),
      menus: asRows(menus.data).filter((row) => row.is_provisional_hidden !== true).map((row) => ({
        id: text(row.id),
        code: text(row.menu_code),
        name: text(row.menu_name_th),
        size: text(row.cup_size),
        temp: text(row.temperature),
        category: text(row.menu_category),
        posCat: text(row.pos_cat_code),
        price: num(row.retail_price),
        isBomPending: row.is_bom_pending === true,
      })),
      lines: asRows(lines.data).map((row) => {
        const utilityCode = text(row.utility_code);
        const componentType = text(row.component_type) === "PREP_BASE" ? "PREP_BASE" as const : text(row.component_type) === "UTILITY" || utilityIngredient(utilityCode) ? "UTILITY" as const : "RAW_ITEM" as const;
        return {
        menuId: text(row.menu_id),
        componentType,
        itemId: componentType === "UTILITY" ? "" : text(row.item_id),
        prepBaseCode: componentType === "UTILITY" ? "" : text(row.prep_base_code),
        shortCode: componentType === "UTILITY" ? (utilityCode || "WATER") : (itemCode.get(text(row.item_id)) || text(row.prep_base_code)),
        usageQty: num(row.usage_qty),
        usageUom: componentType === "UTILITY" ? "ml" : (text(row.usage_uom) || "ml"),
        isPackaging: componentType === "UTILITY" ? false : row.is_packaging === true || isPackCode(itemCode.get(text(row.item_id)) || ""),
        utilityCode: componentType === "UTILITY" ? (utilityCode || "WATER") : "",
        };
      }),
      items: sortCodeName(asRows(items.data).filter((row) => row.is_provisional_hidden !== true && (BOM_ITEM_CATEGORIES as readonly string[]).includes(text(row.item_category))).map((row) => ({ id: text(row.id), code: text(row.short_code), name: text(row.name_th), uom: text(row.recipe_uom) === "pcs" && text(row.base_uom_label) ? text(row.base_uom_label) : (text(row.recipe_uom) || text(row.count_uom) || "pcs"), category: text(row.item_category) }))),
      bases: asRows(bases.data).map((row) => ({ code: text(row.base_code), name: text(row.base_name_th) })).sort((left, right) => left.code.localeCompare(right.code, "en")),
      approvers: asRows(employees.data).filter((row) => text(row.employment_type) === "FULL_TIME_MONTHLY" && text(row.id) !== requesterId && inBranch(row, branchCode) && approverStillCoversNewWork(text(row.scheduled_last_work_date) || null, todayBangkok())).map((row) => ({
        id: text(row.id),
        name: text(row.nickname) || text(row.full_name_th),
        position: text(row.position_title),
      })),
      requesterEmployeeId: requesterId,
    });
  } catch (error) {
    return caught(empty, error, "อ่านข้อมูลคำขอเมนูไม่สำเร็จ");
  }
}

export async function listPendingMenuProposalsAction(brand: string, branchCode: string): Promise<FnbActionResult<{ proposals: { id: string; type: string; name: string; code: string; reason: string; approverName: string; approverEmployeeId: string; requesterName: string; requesterUserId: string; menuId: string; price: number; lines: BomLine[]; status: string; branchCode: string }[]; pendingBomMenus: { id: string; code: string; name: string; size: string; price: number }[]; myAssignments: { id: string; menuId: string; code: string; name: string; note: string; assignedByName: string; assignedStaffName: string; lines: BomLine[] }[] }>> {
  const empty = { proposals: [] as { id: string; type: string; name: string; code: string; reason: string; approverName: string; approverEmployeeId: string; requesterName: string; requesterUserId: string; menuId: string; price: number; lines: BomLine[]; status: string; branchCode: string }[], pendingBomMenus: [] as { id: string; code: string; name: string; size: string; price: number }[], myAssignments: [] as { id: string; menuId: string; code: string; name: string; note: string; assignedByName: string; assignedStaffName: string; lines: BomLine[] }[] };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(empty, access.error);
    const db = schemaAdmin().schema("fnb");
    const [listed, menus] = await Promise.all([
      db.from("store_menu_proposals").select("id,proposal_type,menu_name_th,menu_code,change_reason,assigned_approver_name,assigned_approver_employee_id,requested_by_name,requested_by_user_id,target_menu_id,retail_price,proposed_bom_json,status,branch_code,brand_code,assigned_staff_user_id,assigned_staff_name,assigned_by_name,assignment_note").eq("brand_code", brand).limit(200),
      db.from("menus").select("id,menu_code,menu_name_th,cup_size,retail_price,is_active,is_bom_pending,is_provisional_hidden,brand_code").eq("brand_code", brand).eq("is_active", true).eq("is_bom_pending", true).limit(200),
    ]);
    if (listed.error) return fail(empty, listed.error, "อ่านคำขอเมนูไม่สำเร็จ");
    const open = ["PENDING_APPROVAL", "PENDING_MANAGER", "PENDING_EXEC"];
    const rows = asRows(listed.data);
    const proposals = rows.filter((row) => open.includes(text(row.status))).map((row) => ({
      id: text(row.id),
      type: text(row.proposal_type),
      name: text(row.menu_name_th),
      code: text(row.menu_code),
      reason: text(row.change_reason),
      approverName: text(row.assigned_approver_name),
      approverEmployeeId: text(row.assigned_approver_employee_id),
      requesterName: text(row.requested_by_name),
      requesterUserId: text(row.requested_by_user_id),
      menuId: text(row.target_menu_id),
      price: num(row.retail_price),
      lines: Array.isArray(row.proposed_bom_json) ? row.proposed_bom_json as BomLine[] : [],
      status: text(row.status),
      branchCode: text(row.branch_code),
    }));
    const covered = new Set([...proposals.map((row) => row.menuId), ...rows.filter((row) => text(row.status) === "ASSIGNED_TO_STAFF").map((row) => text(row.target_menu_id))]);
    const pendingBomMenus = asRows(menus.error ? [] : menus.data).filter((row) => row.is_provisional_hidden !== true && !covered.has(text(row.id))).map((row) => ({
      id: text(row.id),
      code: text(row.menu_code),
      name: text(row.menu_name_th),
      size: text(row.cup_size),
      price: num(row.retail_price),
    }));
    const myAssignments = rows.filter((row) => text(row.status) === "ASSIGNED_TO_STAFF" && text(row.assigned_staff_user_id) === access.userId).map((row) => ({
      id: text(row.id),
      menuId: text(row.target_menu_id),
      code: text(row.menu_code),
      name: text(row.menu_name_th),
      note: text(row.assignment_note),
      assignedByName: text(row.assigned_by_name),
      assignedStaffName: text(row.assigned_staff_name),
      lines: Array.isArray(row.proposed_bom_json) ? row.proposed_bom_json as BomLine[] : [],
    }));
    return result({ proposals, pendingBomMenus, myAssignments });
  } catch (error) {
    return caught(empty, error, "อ่านคำขอเมนูไม่สำเร็จ");
  }
}

export async function submitStoreMenuProposalAction(input: {
  brand: string;
  branchCode: string;
  mode: "ADD_SIZE" | "NEW_MENU" | "EDIT_BOM" | "REMOVE_NONEXISTENT" | "DEACTIVATE_DISCONTINUED";
  sourceMenuId?: string;
  itemId?: string;
  name: string;
  posCatCode: string;
  categoryName: string;
  size: string;
  temp: string;
  price: number;
  reason: string;
  approverEmployeeId: string;
  lines: BomLine[];
  proposalId?: string;
}): Promise<FnbActionResult<{ ok: boolean; menuCode: string }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false, menuCode: "" }, access.error);
    const db = schemaAdmin().schema("fnb");
    const me = await employeeOf(access.userId);
    const requesterId = text(me?.id);
    const directManager = !input.approverEmployeeId || input.approverEmployeeId === "MANAGER";
    let approverName = "ผู้จัดการสาขา / ผู้บริหาร";
    let approverEmployeeId: string | null = null;
    if (!directManager) {
      if (input.approverEmployeeId === requesterId) return result({ ok: false, menuCode: "" }, "ผู้ตรวจอนุมัติต้องเป็นคนละคนกับผู้สร้างคำขอ");
      const approver = asRows((await db.from("employees").select("id,nickname,full_name_th,position_title,employment_type,employment_status,is_active,primary_branch_code,allowed_branch_codes,scheduled_last_work_date").eq("id", input.approverEmployeeId).limit(1)).data)[0];
      if (!approver || text(approver.employment_status) !== "ACTIVE" || approver.is_active === false || text(approver.employment_type) !== "FULL_TIME_MONTHLY" || !inBranch(approver, input.branchCode) || !approverStillCoversNewWork(text(approver.scheduled_last_work_date) || null, todayBangkok())) {
        return result({ ok: false, menuCode: "" }, "เลือกได้เฉพาะพนักงานประจำที่ปฏิบัติงานในสาขานี้");
      }
      approverName = text(approver.nickname) || text(approver.full_name_th);
      approverEmployeeId = text(approver.id);
    }
    const queue = isFnbExecutive(access.ctx) || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" ? "PENDING_EXEC" : "PENDING_MANAGER";
    const requesterName = text(me?.nickname) || text(me?.full_name_th) || access.displayActorName;
    if (input.mode === "REMOVE_NONEXISTENT" || input.mode === "DEACTIVATE_DISCONTINUED") {
      const source = input.sourceMenuId ? asRows((await db.from("menus").select("id,menu_code,menu_name_th,pos_cat_code,menu_category,cup_size,temperature,retail_price,linked_item_id").eq("id", input.sourceMenuId).limit(1)).data)[0] : undefined;
      const item = input.itemId ? asRows((await db.from("items").select("id,short_code,name_th").eq("id", input.itemId).limit(1)).data)[0] : undefined;
      if (!source && !item) return result({ ok: false, menuCode: "" }, "เลือกเมนูหรือสินค้าที่จะถอด");
      const menuId = text(source?.id);
      const linked = text(source?.linked_item_id) || text(item?.id);
      if (menuId) {
        const hiddenMenu = await db.from("menus").update({ is_provisional_hidden: true }).eq("id", menuId);
        if (hiddenMenu.error) return fail({ ok: false, menuCode: "" }, hiddenMenu.error, "ซ่อนเมนูชั่วคราวไม่สำเร็จ");
      }
      if (linked) {
        const hiddenItem = await db.from("items").update({ is_provisional_hidden: true }).eq("id", linked);
        if (hiddenItem.error) return fail({ ok: false, menuCode: "" }, hiddenItem.error, "ซ่อนสินค้าชั่วคราวไม่สำเร็จ");
      }
      const proposalId = crypto.randomUUID();
      const proposal = await db.from("store_menu_proposals").insert({
        id: proposalId,
        brand_code: input.brand,
        branch_code: input.branchCode,
        proposal_type: input.mode,
        target_menu_id: menuId || null,
        target_linked_item_id: linked || null,
        source_template_menu_id: menuId || null,
        menu_code: text(source?.menu_code) || text(item?.short_code),
        menu_name_th: text(source?.menu_name_th) || text(item?.name_th) || input.name.trim(),
        pos_cat_code: text(source?.pos_cat_code),
        menu_category: text(source?.menu_category),
        cup_size: text(source?.cup_size),
        temperature: text(source?.temperature),
        retail_price: num(source?.retail_price),
        old_snapshot_json: { menuId, itemId: linked },
        proposed_bom_json: [],
        change_reason: input.reason.trim() || input.mode,
        requested_by_user_id: access.userId,
        requested_by_employee_id: requesterId || null,
        requested_by_name: requesterName,
        assigned_approver_employee_id: approverEmployeeId,
        assigned_approver_name: approverName,
        status: queue,
      });
      if (proposal.error) return fail({ ok: false, menuCode: "" }, proposal.error, "ส่งคำขอยกเลิกเมนูไม่สำเร็จ");
      if (isFnbExecutive(access.ctx)) {
        const problem = await applyApprovedMenu(db, { id: proposalId, proposal_type: input.mode, target_menu_id: menuId, brand_code: input.brand, proposed_bom_json: [], retail_price: num(source?.retail_price) }, requesterName, requesterId);
        if (problem) return result({ ok: false, menuCode: text(source?.menu_code) }, problem);
        await db.from("store_menu_proposals").update({ status: "APPROVED", approved_by_user_id: access.userId, approved_by_name: requesterName, approved_at: new Date().toISOString() }).eq("id", proposalId);
      }
      return result({ ok: true, menuCode: text(source?.menu_code) || text(item?.short_code) });
    }
    const lines = input.lines.filter((line) => Number(line.usageQty) > 0);
    if (lines.length === 0) return result({ ok: false, menuCode: "" }, "ระบุส่วนผสมอย่างน้อย 1 รายการ");
    if (!(Number(input.price) > 0)) return result({ ok: false, menuCode: "" }, "กรอกราคาขายหน้าร้าน");
    const assignedLookup = input.proposalId
      ? await db.from("store_menu_proposals").select("id,status,requested_by_name,return_to_exec_directly,activity_timeline_json,menu_code,change_reason,target_menu_id,brand_code,branch_code").eq("id", input.proposalId).limit(1)
      : input.sourceMenuId
        ? await db.from("store_menu_proposals").select("id,status,requested_by_name,return_to_exec_directly,activity_timeline_json,menu_code,change_reason,target_menu_id,brand_code,branch_code").eq("target_menu_id", input.sourceMenuId).eq("status", "ASSIGNED_TO_STAFF").limit(1)
        : null;
    if (assignedLookup?.error) return fail({ ok: false, menuCode: "" }, assignedLookup.error, "อ่านใบงานที่ได้รับมอบหมายไม่สำเร็จ");
    const assigned = assignedLookup ? asRows(assignedLookup.data).find((row) => text(row.status) === "ASSIGNED_TO_STAFF") : undefined;
    if (input.proposalId && !assigned && asRows(assignedLookup?.data).length > 0) return result({ ok: false, menuCode: "" }, "ใบงานนี้ถูกส่งต่อแล้ว");
    if (assigned) {
      if (input.reason.trim().length < 3) return result({ ok: false, menuCode: text(assigned.menu_code) }, "ระบุเหตุผลการปรับสูตรหรือราคา");
      const nextStatus = assigned.return_to_exec_directly === true ? "PENDING_EXEC" : queue;
      const timeline = [...timelineOf(assigned.activity_timeline_json), { at: new Date().toISOString(), actor: requesterName, action: "ส่งสูตรกลับเข้าศูนย์อนุมัติ", note: input.reason.trim() }];
      const updated = await db.from("store_menu_proposals").update({
        proposed_bom_json: lines,
        retail_price: Number(input.price) || 0,
        change_reason: input.reason.trim() || text(assigned.change_reason),
        last_submitted_by_name: requesterName,
        status: nextStatus,
        activity_timeline_json: timeline,
      }).eq("id", text(assigned.id));
      if (updated.error) return fail({ ok: false, menuCode: text(assigned.menu_code) }, updated.error, "ส่งงานที่ได้รับมอบหมายไม่สำเร็จ");
      await writeProposalActivity({
        brandCode: text(assigned.brand_code) || input.brand,
        branchCode: text(assigned.branch_code) || input.branchCode,
        proposalId: text(assigned.id),
        menuId: text(assigned.target_menu_id),
        eventCode: "RESUBMITTED",
        actorUserId: access.userId,
        actorName: requesterName,
        note: input.reason.trim(),
        snapshot: { from_status: "ASSIGNED_TO_STAFF", to_status: nextStatus },
      });
      return result({ ok: true, menuCode: text(assigned.menu_code) });
    }
    let menuId = input.sourceMenuId || "";
    let menuCode = "";
    let menuName = input.name.trim();
    let posCat = input.posCatCode;
    let categoryName = input.categoryName;
    let size = input.size;
    let temp = input.temp;
    if (input.mode === "EDIT_BOM") {
      if (input.reason.trim().length < 3) return result({ ok: false, menuCode: "" }, "ระบุเหตุผลการปรับสูตรหรือราคา");
      const source = asRows((await db.from("menus").select("id,menu_code,menu_name_th,pos_cat_code,menu_category,cup_size,temperature,retail_price,linked_item_id").eq("id", input.sourceMenuId || "").limit(1)).data)[0];
      if (!source) return result({ ok: false, menuCode: "" }, "ไม่พบเมนูเดิม");
      menuId = text(source.id);
      menuCode = text(source.menu_code);
      menuName = text(source.menu_name_th);
      posCat = text(source.pos_cat_code);
      categoryName = text(source.menu_category);
      size = text(source.cup_size);
      temp = text(source.temperature);
      const currentLines = await db.from("menu_bom_lines").select("component_type,item_id,prep_base_code,usage_qty,usage_uom,is_packaging").eq("menu_id", menuId).limit(80);
      const proposalId = crypto.randomUUID();
      const proposal = await db.from("store_menu_proposals").insert({
        id: proposalId,
        brand_code: input.brand,
        branch_code: input.branchCode,
        proposal_type: "EDIT_BOM",
        target_menu_id: menuId,
        target_linked_item_id: text(source.linked_item_id) || null,
        source_template_menu_id: menuId,
        menu_code: menuCode,
        menu_name_th: menuName,
        pos_cat_code: posCat,
        menu_category: categoryName,
        cup_size: size,
        temperature: temp,
        retail_price: Number(input.price) || 0,
        old_snapshot_json: { retail_price: num(source.retail_price), lines: asRows(currentLines.data) },
        proposed_bom_json: lines,
        change_reason: input.reason.trim(),
        requested_by_user_id: access.userId,
        requested_by_employee_id: requesterId || null,
        requested_by_name: requesterName,
        assigned_approver_employee_id: approverEmployeeId,
        assigned_approver_name: approverName,
        status: queue,
      });
      if (proposal.error) return fail({ ok: false, menuCode }, proposal.error, "ส่งคำขอไม่สำเร็จ");
      await db.from("menus").update({ retail_price: Number(input.price) || 0 }).eq("id", menuId);
      if (isFnbExecutive(access.ctx)) {
        const problem = await applyApprovedMenu(db, { id: proposalId, proposal_type: "EDIT_BOM", target_menu_id: menuId, brand_code: input.brand, proposed_bom_json: lines, retail_price: Number(input.price) || 0 }, requesterName, requesterId);
        if (problem) return result({ ok: false, menuCode }, problem);
        await db.from("store_menu_proposals").update({ status: "APPROVED", approved_by_user_id: access.userId, approved_by_name: requesterName, approved_at: new Date().toISOString() }).eq("id", proposalId);
      }
      return result({ ok: true, menuCode });
    }
    if (!menuName || !posCat || !size || !temp) return result({ ok: false, menuCode: "" }, "กรอกหมวด ชื่อเมนู ขนาด และอุณหภูมิให้ครบ");
    const prefix = input.brand === "CHATORN" ? "CT" : "LC";
    const cat = posCat.replace(/[^A-Za-z0-9]/g, "").slice(0, 6) || "MENU";
    menuCode = `${prefix}-${cat}-${slugOf(menuName)}-${size}`.slice(0, 40);
    const taken = await db.from("menus").select("id").eq("menu_code", menuCode).limit(1);
    if (asRows(taken.data).length > 0) menuCode = `${menuCode}-${Date.now().toString().slice(-4)}`;
    menuId = crypto.randomUUID();
    const created = await db.from("menus").insert({
      id: menuId,
      brand_code: input.brand,
      menu_code: menuCode,
      menu_name_th: menuName,
      pos_menu_name: menuName,
      menu_category: categoryName || posCat,
      pos_cat_code: posCat,
      cup_size: size,
      temperature: temp,
      retail_price: Number(input.price) || 0,
      is_active: true,
      is_bom_pending: true,
      bom_approval_status: "PENDING_PEER_APPROVAL",
      created_by_employee_id: requesterId || null,
      created_by_name: requesterName,
    });
    if (created.error) return fail({ ok: false, menuCode: "" }, created.error, "สร้างเมนูไม่สำเร็จ");
    const proposalId = crypto.randomUUID();
    const proposal = await db.from("store_menu_proposals").insert({
      id: proposalId,
      brand_code: input.brand,
      branch_code: input.branchCode,
      proposal_type: input.mode,
      target_menu_id: menuId,
      source_template_menu_id: input.sourceMenuId || null,
      menu_code: menuCode,
      menu_name_th: menuName,
      pos_cat_code: posCat,
      menu_category: categoryName,
      cup_size: size,
      temperature: temp,
      retail_price: Number(input.price) || 0,
      old_snapshot_json: {},
      proposed_bom_json: lines,
      change_reason: input.reason.trim() || (input.mode === "ADD_SIZE" ? "เพิ่มไซส์จากเมนูเดิม" : "เมนูใหม่ตามโครงสร้างมาตรฐาน"),
      requested_by_user_id: access.userId,
      requested_by_employee_id: requesterId || null,
      requested_by_name: requesterName,
      assigned_approver_employee_id: approverEmployeeId,
      assigned_approver_name: approverName,
      status: queue,
    });
    if (proposal.error) return fail({ ok: false, menuCode }, proposal.error, "ส่งคำขอไม่สำเร็จ");
    if (isFnbExecutive(access.ctx)) {
      const problem = await applyApprovedMenu(db, { id: proposalId, proposal_type: input.mode, target_menu_id: menuId, brand_code: input.brand, proposed_bom_json: lines, retail_price: Number(input.price) || 0 }, requesterName, requesterId);
      if (problem) return result({ ok: false, menuCode }, problem);
      await db.from("store_menu_proposals").update({ status: "APPROVED", approved_by_user_id: access.userId, approved_by_name: requesterName, approved_at: new Date().toISOString() }).eq("id", proposalId);
    }
    return result({ ok: true, menuCode });
  } catch (error) {
    return caught({ ok: false, menuCode: "" }, error, "ส่งคำขอไม่สำเร็จ");
  }
}

async function frontSaleLocation(branchCode: string): Promise<string> {
  const listed = await schemaAdmin().schema("fnb").from("storage_locations").select("location_code,is_pos_deduction_source,zone_type").eq("branch_code", branchCode).eq("is_active", true).limit(40);
  const rows = asRows(listed.data).filter((row) => row.is_pos_deduction_source === true || text(row.zone_type) === "FRONT_DISPLAY");
  rows.sort((left, right) => Number(right.is_pos_deduction_source === true) - Number(left.is_pos_deduction_source === true));
  return text(rows[0]?.location_code) || `${branchCode}-FRONT`;
}

async function retroDeductMenu(menuId: string, actorName: string): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const sales = await db.from("shift_menu_sales").select("id,shift_closing_id,qty_sold,bom_deducted_at").eq("menu_id", menuId).limit(500);
  const pending = asRows(sales.data).filter((row) => !text(row.bom_deducted_at) && text(row.shift_closing_id));
  if (pending.length === 0) return null;
  const bom = asRows((await db.from("menu_bom_lines").select("component_type,item_id,usage_qty").eq("menu_id", menuId).limit(80)).data).filter((row) => text(row.component_type) !== "UTILITY" && text(row.item_id));
  const closingIds = [...new Set(pending.map((row) => text(row.shift_closing_id)))];
  const closings = await db.from("shift_closings").select("id,branch_code,work_date,verification_status").limit(400);
    const verified = new Map(asRows(closings.data).filter((row) => closingIds.includes(text(row.id)) && ["VERIFIED_BY_CO_WORKER", "PENDING_MANAGER_SOLO"].includes(text(row.verification_status))).map((row) => [text(row.id), row]));
  const movements: { branch_code: string; item_id: string; tx_date: string; tx_type: string; qty_delta: number; ref_table: string; ref_id: string; notes: string; actor_name: string }[] = [];
  const doneIds: string[] = [];
  for (const sale of pending) {
    const closing = verified.get(text(sale.shift_closing_id));
    if (!closing) continue;
    const qty = num(sale.qty_sold);
    for (const part of bom) {
      movements.push({
        branch_code: text(closing.branch_code),
        item_id: text(part.item_id),
        tx_date: text(closing.work_date),
        tx_type: "POS_SALE_OUT",
        qty_delta: -num(part.usage_qty) * qty,
        ref_table: "shift_closings",
        ref_id: text(closing.id),
        notes: menuId,
        actor_name: actorName,
      });
    }
    doneIds.push(text(sale.id));
  }
  if (movements.length > 0) {
    const locations = new Map<string, string>();
    for (const branchCode of [...new Set(movements.map((item) => item.branch_code))]) locations.set(branchCode, await frontSaleLocation(branchCode));
    const costs = await db.from("items").select("id,moving_avg_cost_per_recipe_unit").in("id", [...new Set(movements.map((item) => item.item_id))]).limit(800);
    const unitCost = new Map(asRows(costs.data).map((item) => [text(item.id), num(item.moving_avg_cost_per_recipe_unit)]));
    const inserted = await db.from("stock_ledger").insert(movements.map((item) => {
      const cost = unitCost.get(item.item_id) ?? 0;
      return { ...item, location_code: locations.get(item.branch_code) || `${item.branch_code}-FRONT`, unit_cost_ex_vat: cost, total_cost_ex_vat: Math.round(Math.abs(item.qty_delta) * cost * 100) / 100 };
    }));
    if (inserted.error) return inserted.error.message || "ตัดสต็อกย้อนหลังไม่สำเร็จ";
  }
  const stamped = new Date().toISOString();
  for (const id of doneIds) {
    const updated = await db.from("shift_menu_sales").update({ bom_deducted_at: stamped, is_bom_deducted: true }).eq("id", id);
    if (updated.error) return updated.error.message || "บันทึกเวลาตัดสูตรไม่สำเร็จ";
  }
  return null;
}

async function pinMatches(employeeId: string, pin: string): Promise<{ ok: boolean; name: string; userId: string; error: string }> {
  const checker = asRows((await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active").eq("id", employeeId).limit(1)).data)[0];
  if (!checker || text(checker.employment_status) !== "ACTIVE" || checker.is_active === false) return { ok: false, name: "", userId: "", error: "ไม่พบพนักงานที่ใช้งานอยู่" };
  const profile = text(checker.user_id) ? await schemaAdmin().from("user_profiles").select("pin_code").eq("id", text(checker.user_id)).maybeSingle() : null;
  const saved = text((profile?.data as { pin_code?: string } | null)?.pin_code);
  if (!saved || saved !== pin) return { ok: false, name: "", userId: "", error: "รหัส PIN ไม่ตรงกับพนักงานคนนี้" };
  return { ok: true, name: text(checker.nickname) || text(checker.full_name_th), userId: text(checker.user_id), error: "" };
}

async function applyApprovedMenu(db: ReturnType<ReturnType<typeof schemaAdmin>["schema"]>, proposal: Record<string, unknown>, approverName: string, approverEmployeeId: string): Promise<string | null> {
  const kind = text(proposal.proposal_type);
  if (kind === "REMOVE_NONEXISTENT" || kind === "DEACTIVATE_DISCONTINUED") {
    const saved = await callFnbRpc("execute_approved_menu_removal", { p_proposal_id: text(proposal.id) });
    if (saved.error) return saved.error.message || "ลบหรือระงับเมนูไม่สำเร็จ";
    if (saved.data && typeof saved.data === "object" && "ok" in saved.data && (saved.data as { ok?: boolean }).ok === false) {
      return text((saved.data as { error?: string }).error) || "ลบหรือระงับเมนูไม่สำเร็จ";
    }
    return null;
  }
  const menuId = text(proposal.target_menu_id);
  if (!menuId) return "คำขอไม่มีเมนูเป้าหมาย";
  const lines = Array.isArray(proposal.proposed_bom_json) ? proposal.proposed_bom_json as BomLine[] : [];
  const approvedAt = new Date().toISOString();
  const menu = await db.from("menus").update({
    retail_price: num(proposal.retail_price),
    is_bom_pending: false,
    bom_approval_status: "APPROVED",
    approved_by_employee_id: approverEmployeeId || null,
    approved_by_name: approverName,
    updated_by_name: approverName,
    approved_at: approvedAt,
  }).eq("id", menuId);
  if (menu.error) return menu.error.message || "อัปเดตเมนูไม่สำเร็จ";
  const cleared = await db.from("menu_bom_lines").delete().eq("menu_id", menuId);
  if (cleared.error) return cleared.error.message || "ล้างสูตรเดิมไม่สำเร็จ";
  const brand = text(proposal.brand_code);
  const catalog = asRows((await db.from("items").select("id,short_code,alias_codes").eq("brand_scope", brand).limit(2000)).data);
  for (const line of lines) {
    if (!(Number(line.usageQty) > 0)) continue;
    const pickedUtility = (line.itemId || "").startsWith("utility:") ? (line.itemId || "").slice(8) : "";
    const utilityCode = utilityIngredient(line.utilityCode || pickedUtility || line.shortCode)?.utilityCode || "";
    const utility = line.componentType === "UTILITY" || Boolean(utilityCode && line.componentType !== "PREP_BASE" && !line.itemId);
    const rawItemId = !utility && line.componentType !== "PREP_BASE" && !text(line.itemId) && text(line.shortCode) ? itemIdForCode(catalog, line.shortCode) : text(line.itemId);
    const inserted = await db.from("menu_bom_lines").insert({
      menu_id: menuId,
      brand_code: brand,
      component_type: line.componentType === "PREP_BASE" ? "PREP_BASE" : utility ? "UTILITY" : "RAW_ITEM",
      item_id: line.componentType === "PREP_BASE" || utility ? null : (rawItemId || null),
      prep_base_code: line.componentType === "PREP_BASE" ? (line.prepBaseCode || null) : null,
      utility_code: utility ? (utilityCode || "WATER") : null,
      usage_qty: Number(line.usageQty) || 0,
      usage_uom: utility ? "ml" : (line.usageUom || "ml"),
      is_packaging: utility ? false : line.isPackaging === true,
    });
    if (inserted.error) return inserted.error.message || "บันทึกสูตรไม่สำเร็จ";
  }
  return retroDeductMenu(menuId, approverName);
}

async function restoreMenuVisibility(menuId: string, itemId: string): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  if (menuId) {
    const menu = await db.from("menus").update({ is_provisional_hidden: false }).eq("id", menuId);
    if (menu.error) return menu.error.message || "เปิดเมนูกลับไม่สำเร็จ";
  }
  if (itemId) {
    const item = await db.from("items").update({ is_provisional_hidden: false }).eq("id", itemId);
    if (item.error) return item.error.message || "เปิดสินค้ากลับไม่สำเร็จ";
  }
  return null;
}

export async function reviewStoreMenuProposalAction(input: {
  branchCode: string;
  proposalId: string;
  decision: "PASS" | "REJECT" | "FINAL" | "SKIP";
  note?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  if (input.decision !== "REJECT") {
    return approveMenuProposalAction({ branchCode: input.branchCode, proposalId: input.proposalId, method: "SESSION" });
  }
  try {
    const db = schemaAdmin().schema("fnb");
    const proposal = asRows((await db.from("store_menu_proposals").select("id,status,proposal_type,target_menu_id,target_linked_item_id,branch_code,brand_code,activity_timeline_json").eq("id", input.proposalId).limit(1)).data)[0];
    const branchCode = text(input.branchCode) || text(proposal?.branch_code);
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const exec = isFnbExecutive(access.ctx);
    const manager = exec || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" || access.ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    if (!manager) return result({ ok: false }, "เฉพาะผู้จัดการกะหรือพี่มะเส็งปฏิเสธคำขอได้");
    if (!exec && text(proposal?.branch_code) && text(proposal?.branch_code) !== branchCode && !(access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" && await sameBrandBranches(branchCode, text(proposal?.branch_code)))) return result({ ok: false }, "คำขอนี้ไม่ได้อยู่ในสาขานี้");
    const status = text(proposal?.status);
    if (!proposal || !["PENDING_APPROVAL", "PENDING_MANAGER", "PENDING_EXEC"].includes(status)) return result({ ok: false }, "ไม่พบคำขอที่รออนุมัติ");
    if (status === "PENDING_EXEC" && !exec) return result({ ok: false }, "ขั้นนี้พี่มะเส็งเป็นผู้พิจารณา");
    const kind = text(proposal.proposal_type);
    if (kind === "REMOVE_NONEXISTENT" || kind === "DEACTIVATE_DISCONTINUED") {
      const restored = await restoreMenuVisibility(text(proposal.target_menu_id), text(proposal.target_linked_item_id));
      if (restored) return result({ ok: false }, restored);
    }
    const actor = await employeeOf(access.userId);
    const actorName = text(actor?.nickname) || text(actor?.full_name_th) || access.displayActorName || "ผู้ใช้งาน";
    const stamp = new Date().toISOString();
    const note = input.note?.trim() || "";
    const timeline = [...timelineOf(proposal.activity_timeline_json), { at: stamp, actor: actorName, action: "ปฏิเสธคำขอ", note, to: "REJECTED" }];
    const marked = await db.from("store_menu_proposals").update({ status: "REJECTED", change_reason: note || undefined, activity_timeline_json: timeline }).eq("id", input.proposalId);
    if (marked.error) {
      const fallback = await db.from("store_menu_proposals").update({ status: "REJECTED", activity_timeline_json: timeline }).eq("id", input.proposalId);
      if (fallback.error) return fail({ ok: false }, fallback.error, "ปฏิเสธคำขอไม่สำเร็จ");
    }
    await writeProposalActivity({
      brandCode: text(proposal.brand_code),
      branchCode,
      proposalId: input.proposalId,
      menuId: text(proposal.target_menu_id),
      eventCode: "REJECTED",
      actorUserId: access.userId,
      actorName,
      note,
      snapshot: { from_status: status, to_status: "REJECTED" },
    });
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ปฏิเสธคำขอไม่สำเร็จ");
  }
}

export async function approveMenuProposalAction(input: {
  branchCode: string;
  proposalId: string;
  method: "SESSION" | "PIN";
  approverEmployeeId?: string;
  pin?: string;
}): Promise<FnbActionResult<{ ok: boolean; mode?: "FORWARDED_TO_EXEC" | "FINAL_APPROVED" }>> {
  try {
    const db = schemaAdmin().schema("fnb");
    const proposal = asRows((await db.from("store_menu_proposals").select("*").eq("id", input.proposalId).limit(1)).data)[0];
    const status = text(proposal?.status);
    if (!proposal || !["PENDING_APPROVAL", "PENDING_MANAGER", "PENDING_EXEC"].includes(status)) return result({ ok: false }, "ไม่พบคำขอที่รออนุมัติ");
    const branchCode = text(input.branchCode) || text(proposal.branch_code);
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const proposalBranch = text(proposal.branch_code);
    const crossBrand = proposalBranch && proposalBranch !== branchCode && await sameBrandBranches(branchCode, proposalBranch);
    if (!isFnbExecutive(access.ctx) && proposalBranch !== branchCode && !(access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" && crossBrand) && input.method !== "PIN") return result({ ok: false }, "คำขอนี้ไม่ได้อยู่ในสาขานี้");
    if (!isFnbExecutive(access.ctx) && input.method === "PIN" && proposalBranch !== branchCode && !crossBrand) return result({ ok: false }, "คำขอนี้ไม่ได้อยู่ในแบรนด์นี้");
    const me = await employeeOf(access.userId);
    let approverEmployeeId = text(me?.id);
    let approverName = text(me?.nickname) || access.displayActorName;
    let approverUserId = access.userId;
    let method = "OWN_DEVICE_SESSION";
    if (input.method === "PIN") {
      if (!/^\d{6}$/.test(input.pin || "")) return result({ ok: false }, "รหัส PIN ต้องเป็นตัวเลข 6 หลัก");
      const checked = await pinMatches(input.approverEmployeeId || "", input.pin || "");
      if (!checked.ok) return result({ ok: false }, checked.error);
      approverEmployeeId = input.approverEmployeeId || "";
      approverName = checked.name;
      approverUserId = checked.userId;
      method = "SAME_DEVICE_PIN";
    } else if (!isFnbExecutive(access.ctx) && access.ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && approverEmployeeId !== text(proposal.assigned_approver_employee_id)) {
      return result({ ok: false }, "เฉพาะผู้จัดการสาขา ผู้บริหาร หรือผู้อนุมัติที่ถูกระบุกดอนุมัติได้");
    }
    const exec = isFnbExecutive(access.ctx);
    if (!exec) {
      if (approverUserId && approverUserId === text(proposal.requested_by_user_id)) return result({ ok: false }, "ผู้ขอสร้างคำขออนุมัติสูตรของตัวเองไม่ได้");
      if (approverEmployeeId && approverEmployeeId === text(proposal.requested_by_employee_id)) return result({ ok: false }, "ผู้ขอสร้างคำขออนุมัติสูตรของตัวเองไม่ได้");
      if (status === "PENDING_EXEC") return result({ ok: false }, "รอพี่มะเส็งอนุมัติขั้นสุดท้ายที่ศูนย์อนุมัติร้านน้ำ");
      const reviewedAt = new Date().toISOString();
      const timeline = [...timelineOf(proposal.activity_timeline_json), { at: reviewedAt, actor: approverName, action: "ผู้จัดการส่งต่อผู้บริหาร", to: "PENDING_EXEC" }];
      const forwarded = await db.from("store_menu_proposals").update({
        status: "PENDING_EXEC",
        manager_reviewed_by_user_id: approverUserId || null,
        manager_reviewed_by_name: approverName,
        manager_reviewed_at: reviewedAt,
        activity_timeline_json: timeline,
      }).eq("id", input.proposalId);
      if (forwarded.error) {
        const fallback = await db.from("store_menu_proposals").update({ status: "PENDING_EXEC", activity_timeline_json: timeline }).eq("id", input.proposalId);
        if (fallback.error) return fail({ ok: false }, fallback.error, "ส่งต่อพี่มะเส็งไม่สำเร็จ");
      }
      await writeProposalActivity({
        brandCode: text(proposal.brand_code),
        branchCode,
        proposalId: input.proposalId,
        menuId: text(proposal.target_menu_id),
        eventCode: "FORWARDED_TO_EXEC",
        actorUserId: approverUserId,
        actorName: approverName,
        snapshot: { from_status: status, to_status: "PENDING_EXEC" },
      });
      return result({ ok: true, mode: "FORWARDED_TO_EXEC" });
    }
    const problem = await applyApprovedMenu(db, proposal, approverName, approverEmployeeId);
    if (problem) return result({ ok: false }, problem);
    const approvedAt = new Date().toISOString();
    const timeline = [...timelineOf(proposal.activity_timeline_json), { at: approvedAt, actor: approverName, action: "อนุมัติสูตร", to: "APPROVED" }];
    const marked = await db.from("store_menu_proposals").update({
      status: "APPROVED",
      approved_by_user_id: approverUserId || null,
      approved_by_employee_id: approverEmployeeId || null,
      approved_by_name: approverName,
      approval_method: method,
      approved_at: approvedAt,
      activity_timeline_json: timeline,
    }).eq("id", input.proposalId);
    if (marked.error) return fail({ ok: false }, marked.error, "ปิดคำขอไม่สำเร็จ");
    await writeProposalActivity({
      brandCode: text(proposal.brand_code),
      branchCode,
      proposalId: input.proposalId,
      menuId: text(proposal.target_menu_id),
      eventCode: "APPROVED",
      actorUserId: approverUserId,
      actorName: approverName,
      snapshot: { from_status: status, to_status: "APPROVED", approval_method: method },
    });
    return result({ ok: true, mode: "FINAL_APPROVED" });
  } catch (error) {
    return caught({ ok: false }, error, "อนุมัติสูตรไม่สำเร็จ");
  }
}

export async function packagingPresetAction(branchCode: string, size: string, temp: string): Promise<FnbActionResult<BomLine[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    const codes = standardPackCodes(size, temp);
    if (codes.length === 0) return result([]);
    const branch = await schemaAdmin().schema("fnb").from("branches").select("brand_code").eq("branch_code", branchCode).limit(1);
    const brand = text(asRows(branch.data)[0]?.brand_code) || "LUCKY_CUP";
    const items = await schemaAdmin().schema("fnb").from("items").select("id,short_code,recipe_uom,item_category").eq("brand_scope", brand).eq("is_active", true).limit(800);
    const byCode = new Map(asRows(items.data).filter((row) => text(row.item_category) === "PACKAGING" || isPackCode(text(row.short_code))).map((row) => [text(row.short_code), row]));
    return result(codes.map((code) => {
      const prefix = code.split("-")[0] || code;
      const rows = [...byCode.values()];
      const item = byCode.get(code) || (prefix === "SLEEVE"
        ? rows.find((row) => text(row.short_code) === "SLEEVE-R") || rows.find((row) => text(row.short_code).startsWith("SLEEVE-") && !text(row.short_code).includes("ICECREAM"))
        : rows.find((row) => text(row.short_code).startsWith(`${prefix}-`) && !text(row.short_code).includes("ICECREAM")));
      return {
        componentType: "RAW_ITEM" as const,
        itemId: text(item?.id),
        prepBaseCode: "",
        shortCode: text(item?.short_code) || code,
        usageQty: 1,
        usageUom: "pcs",
        isPackaging: true,
      };
    }));
  } catch (error) {
    return caught([], error, "เติมชุดแก้วไม่สำเร็จ");
  }
}

export async function listAssignableBrandStaffAction(brand: string): Promise<FnbActionResult<{ id: string; name: string; branchCode: string; userId: string }[]>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "master_items_bom"]);
    if (!isFnbExecutive(ctx) && ctx.workspaceRole !== "FNB_BRANCH_MANAGER") return result([], "เฉพาะผู้จัดการสาขาหรือผู้บริหารมอบหมายงานได้");
    const db = schemaAdmin().schema("fnb");
    const [branches, employees] = await Promise.all([
      db.from("branches").select("branch_code,brand_code").eq("brand_code", brand).limit(20),
      db.from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active,primary_branch_code,allowed_branch_codes").eq("employment_status", "ACTIVE").eq("is_active", true).limit(400),
    ]);
    if (branches.error) return fail([], branches.error, "อ่านสาขาไม่สำเร็จ");
    if (employees.error) return fail([], employees.error, "อ่านพนักงานไม่สำเร็จ");
    const codes = new Set(asRows(branches.data).map((row) => text(row.branch_code)));
    const staff = asRows(employees.data).filter((row) => codes.has(text(row.primary_branch_code)) || (Array.isArray(row.allowed_branch_codes) && row.allowed_branch_codes.some((code) => codes.has(text(code))))).map((row) => ({
      id: text(row.id),
      name: text(row.nickname) || text(row.full_name_th),
      branchCode: text(row.primary_branch_code),
      userId: text(row.user_id),
    })).sort((left, right) => left.branchCode.localeCompare(right.branchCode, "en") || left.name.localeCompare(right.name, "th"));
    return result(staff);
  } catch (error) {
    return caught([], error, "อ่านพนักงานที่มอบหมายได้ไม่สำเร็จ");
  }
}

export async function assignOrReturnMenuProposalAction(input: { brand: string; proposalId?: string; menuId?: string; targetEmployeeId: string; note: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "master_items_bom"]);
    if (!isFnbExecutive(ctx) && ctx.workspaceRole !== "FNB_BRANCH_MANAGER") return result({ ok: false }, "เฉพาะผู้จัดการสาขาหรือผู้บริหารมอบหมายงานได้");
    const note = input.note.trim();
    if (note.length < 3) return result({ ok: false }, "กรอกเหตุผลอย่างน้อย 3 ตัวอักษร");
    const db = schemaAdmin().schema("fnb");
    const staffRows = await db.from("employees").select("id,nickname,full_name_th,user_id,primary_branch_code,employment_status,is_active").eq("id", input.targetEmployeeId).limit(1);
    const staff = asRows(staffRows.data)[0];
    if (!staff || staff.employment_status !== "ACTIVE" || staff.is_active === false) return result({ ok: false }, "ไม่พบพนักงานที่ยังปฏิบัติงาน");
    const actor = await employeeOf(ctx.userId);
    const actorName = text(actor?.nickname) || text(actor?.full_name_th) || "ผู้บริหาร";
    const stamp = new Date().toISOString();
    const event = { at: stamp, actor: actorName, action: "มอบหมายงานเจาะจง", note, to: text(staff.nickname) || text(staff.full_name_th) };
    const assignment = {
      status: "ASSIGNED_TO_STAFF",
      assigned_staff_employee_id: text(staff.id),
      assigned_staff_user_id: text(staff.user_id) || null,
      assigned_staff_name: text(staff.nickname) || text(staff.full_name_th),
      assigned_staff_branch_code: text(staff.primary_branch_code),
      assigned_by_user_id: ctx.userId,
      assigned_by_name: actorName,
      assigned_at: stamp,
      assignment_note: note,
      return_to_exec_directly: true,
    };
    if (input.proposalId) {
      const current = await db.from("store_menu_proposals").select("id,activity_timeline_json,brand_code,branch_code,target_menu_id").eq("id", input.proposalId).limit(1);
      const row = asRows(current.data)[0];
      if (!row) return result({ ok: false }, "ไม่พบใบคำขอ");
      const updated = await db.from("store_menu_proposals").update({ ...assignment, activity_timeline_json: [...timelineOf(row.activity_timeline_json), event] }).eq("id", input.proposalId);
      if (updated.error) return fail({ ok: false }, updated.error, "มอบหมายใบคำขอไม่สำเร็จ");
      await writeProposalActivity({
        brandCode: text(row.brand_code) || input.brand,
        branchCode: text(row.branch_code),
        proposalId: input.proposalId,
        menuId: text(row.target_menu_id),
        eventCode: "ASSIGNED",
        actorUserId: ctx.userId,
        actorName,
        targetEmployeeId: text(staff.id),
        targetStaffName: assignment.assigned_staff_name,
        note,
        snapshot: { to_status: "ASSIGNED_TO_STAFF" },
      });
      return result({ ok: true });
    }
    if (!input.menuId) return result({ ok: false }, "ไม่พบเมนูที่จะมอบหมาย");
    const menu = await db.from("menus").select("id,brand_code,menu_code,menu_name_th,pos_cat_code,menu_category,cup_size,temperature,retail_price,created_by_name").eq("id", input.menuId).limit(1);
    const source = asRows(menu.data)[0];
    if (!source) return result({ ok: false }, "ไม่พบเมนู");
    const branch = text(staff.primary_branch_code);
    const proposalId = crypto.randomUUID();
    const inserted = await db.from("store_menu_proposals").insert({
      id: proposalId,
      brand_code: text(source.brand_code) || input.brand,
      branch_code: branch,
      proposal_type: "EDIT_BOM",
      target_menu_id: text(source.id),
      menu_code: text(source.menu_code),
      menu_name_th: text(source.menu_name_th),
      pos_cat_code: text(source.pos_cat_code) || null,
      menu_category: text(source.menu_category) || null,
      cup_size: text(source.cup_size) || null,
      temperature: text(source.temperature) || null,
      retail_price: num(source.retail_price),
      requested_by_name: text(source.created_by_name) || "รายการเมนูตั้งต้น POS",
      activity_timeline_json: [event],
      ...assignment,
    });
    if (inserted.error) return fail({ ok: false }, inserted.error, "สร้างใบมอบหมายไม่สำเร็จ");
    await writeProposalActivity({
      brandCode: text(source.brand_code) || input.brand,
      branchCode: branch,
      proposalId,
      menuId: text(source.id),
      eventCode: "ASSIGNED",
      actorUserId: ctx.userId,
      actorName,
      targetEmployeeId: text(staff.id),
      targetStaffName: assignment.assigned_staff_name,
      note,
      snapshot: { to_status: "ASSIGNED_TO_STAFF" },
    });
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "มอบหมายงานไม่สำเร็จ");
  }
}
