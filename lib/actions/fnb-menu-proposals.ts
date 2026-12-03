"use server";

import { approverStillCoversNewWork } from "@/lib/fnb/due-resignations";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

type BomLine = {
  componentType: "RAW_ITEM" | "PREP_BASE";
  itemId: string;
  prepBaseCode: string;
  shortCode: string;
  usageQty: number;
  usageUom: string;
  isPackaging: boolean;
};

type ProposalContext = {
  categories: { code: string; name: string; groupType: string }[];
  menus: { id: string; code: string; name: string; size: string; temp: string; category: string; posCat: string; price: number }[];
  lines: (BomLine & { menuId: string })[];
  items: { id: string; code: string; name: string; uom: string }[];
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

function standardPack(size: string, temp: string): string[] {
  if (temp === "HOT" || size === "16A") return ["CUP-16A", "LID-PP"];
  if (size === "L") return ["CUP-L", "LID-L", "STRAW"];
  if (size === "SINGLE") return [];
  return ["CUP-R", "LID-R", "STRAW"];
}

function isPackCode(code: string): boolean {
  return /^(CUP-|LID-|STRAW)/.test(code);
}

async function employeeOf(userId: string): Promise<Record<string, unknown> | null> {
  const listed = await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,user_id,position_title,employment_type,employment_status,is_active,primary_branch_code,allowed_branch_codes").eq("user_id", userId).limit(1);
  return asRows(listed.data)[0] ?? null;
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
      db.from("menus").select("id,menu_code,menu_name_th,cup_size,temperature,menu_category,pos_cat_code,retail_price,is_active").eq("brand_code", brand).eq("is_active", true).order("menu_name_th", { ascending: true }).limit(800),
      db.from("menu_bom_lines").select("menu_id,component_type,item_id,prep_base_code,usage_qty,usage_uom,is_packaging").limit(4000),
      db.from("items").select("id,short_code,name_th,recipe_uom,count_uom,is_active").eq("is_active", true).limit(800),
      db.from("prep_bases").select("base_code,base_name_th,brand_code,is_active").eq("brand_code", brand).eq("is_active", true).limit(40),
      db.from("employees").select("id,nickname,full_name_th,position_title,employment_type,employment_status,is_active,primary_branch_code,allowed_branch_codes,user_id,scheduled_last_work_date").eq("employment_status", "ACTIVE").eq("is_active", true).limit(300),
      employeeOf(access.userId),
    ]);
    const itemCode = new Map(asRows(items.data).map((row) => [text(row.id), text(row.short_code)]));
    const requesterId = text(me?.id);
    return result({
      categories: asRows(categories.data).map((row) => ({ code: text(row.pos_cat_code), name: text(row.display_name_th), groupType: text(row.category_group_type) })),
      menus: asRows(menus.data).map((row) => ({
        id: text(row.id),
        code: text(row.menu_code),
        name: text(row.menu_name_th),
        size: text(row.cup_size),
        temp: text(row.temperature),
        category: text(row.menu_category),
        posCat: text(row.pos_cat_code),
        price: num(row.retail_price),
      })),
      lines: asRows(lines.data).map((row) => ({
        menuId: text(row.menu_id),
        componentType: text(row.component_type) === "PREP_BASE" ? "PREP_BASE" as const : "RAW_ITEM" as const,
        itemId: text(row.item_id),
        prepBaseCode: text(row.prep_base_code),
        shortCode: itemCode.get(text(row.item_id)) || text(row.prep_base_code),
        usageQty: num(row.usage_qty),
        usageUom: text(row.usage_uom) || "ml",
        isPackaging: row.is_packaging === true || isPackCode(itemCode.get(text(row.item_id)) || ""),
      })),
      items: asRows(items.data).map((row) => ({ id: text(row.id), code: text(row.short_code), name: text(row.name_th), uom: text(row.recipe_uom) || text(row.count_uom) || "pcs" })),
      bases: asRows(bases.data).map((row) => ({ code: text(row.base_code), name: text(row.base_name_th) })),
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

export async function listPendingMenuProposalsAction(branchCode: string): Promise<FnbActionResult<{ id: string; type: string; name: string; code: string; reason: string; approverName: string; approverEmployeeId: string; requesterName: string; requesterUserId: string; menuId: string; price: number; lines: BomLine[] }[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    const listed = await schemaAdmin().schema("fnb").from("store_menu_proposals").select("id,proposal_type,menu_name_th,menu_code,change_reason,assigned_approver_name,assigned_approver_employee_id,requested_by_name,requested_by_user_id,target_menu_id,retail_price,proposed_bom_json,status").eq("branch_code", branchCode).limit(100);
    if (listed.error) return fail([], listed.error, "อ่านคำขอเมนูไม่สำเร็จ");
    return result(asRows(listed.data).filter((row) => text(row.status) === "PENDING_APPROVAL").map((row) => ({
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
    })));
  } catch (error) {
    return caught([], error, "อ่านคำขอเมนูไม่สำเร็จ");
  }
}

export async function submitStoreMenuProposalAction(input: {
  brand: string;
  branchCode: string;
  mode: "ADD_SIZE" | "NEW_MENU" | "EDIT_BOM";
  sourceMenuId?: string;
  name: string;
  posCatCode: string;
  categoryName: string;
  size: string;
  temp: string;
  price: number;
  reason: string;
  approverEmployeeId: string;
  lines: BomLine[];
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
    const lines = input.lines.filter((line) => Number(line.usageQty) > 0);
    if (lines.length === 0) return result({ ok: false, menuCode: "" }, "ระบุส่วนผสมอย่างน้อย 1 รายการ");
    if (!(Number(input.price) > 0)) return result({ ok: false, menuCode: "" }, "กรอกราคาขายหน้าร้าน");
    const requesterName = text(me?.nickname) || text(me?.full_name_th) || access.displayActorName;
    let menuId = input.sourceMenuId || "";
    let menuCode = "";
    let menuName = input.name.trim();
    let posCat = input.posCatCode;
    let categoryName = input.categoryName;
    let size = input.size;
    let temp = input.temp;
    if (input.mode === "EDIT_BOM") {
      if (input.reason.trim().length < 3) return result({ ok: false, menuCode: "" }, "ระบุเหตุผลการปรับสูตรหรือราคา");
      const source = asRows((await db.from("menus").select("id,menu_code,menu_name_th,pos_cat_code,menu_category,cup_size,temperature,retail_price").eq("id", input.sourceMenuId || "").limit(1)).data)[0];
      if (!source) return result({ ok: false, menuCode: "" }, "ไม่พบเมนูเดิม");
      menuId = text(source.id);
      menuCode = text(source.menu_code);
      menuName = text(source.menu_name_th);
      posCat = text(source.pos_cat_code);
      categoryName = text(source.menu_category);
      size = text(source.cup_size);
      temp = text(source.temperature);
      const currentLines = await db.from("menu_bom_lines").select("component_type,item_id,prep_base_code,usage_qty,usage_uom,is_packaging").eq("menu_id", menuId).limit(80);
      const proposal = await db.from("store_menu_proposals").insert({
        brand_code: input.brand,
        branch_code: input.branchCode,
        proposal_type: "EDIT_BOM",
        target_menu_id: menuId,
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
        status: "PENDING_APPROVAL",
      });
      if (proposal.error) return fail({ ok: false, menuCode }, proposal.error, "ส่งคำขอไม่สำเร็จ");
      await db.from("menus").update({ retail_price: Number(input.price) || 0 }).eq("id", menuId);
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
    const proposal = await db.from("store_menu_proposals").insert({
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
      status: "PENDING_APPROVAL",
    });
    if (proposal.error) return fail({ ok: false, menuCode }, proposal.error, "ส่งคำขอไม่สำเร็จ");
    return result({ ok: true, menuCode });
  } catch (error) {
    return caught({ ok: false, menuCode: "" }, error, "ส่งคำขอไม่สำเร็จ");
  }
}

async function retroDeductMenu(menuId: string, actorName: string): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const sales = await db.from("shift_menu_sales").select("id,shift_closing_id,qty_sold,bom_deducted_at").eq("menu_id", menuId).limit(500);
  const pending = asRows(sales.data).filter((row) => !text(row.bom_deducted_at) && text(row.shift_closing_id));
  if (pending.length === 0) return null;
  const bom = asRows((await db.from("menu_bom_lines").select("item_id,usage_qty").eq("menu_id", menuId).limit(80)).data).filter((row) => text(row.item_id));
  const closingIds = [...new Set(pending.map((row) => text(row.shift_closing_id)))];
  const closings = await db.from("shift_closings").select("id,branch_code,work_date,verification_status").limit(400);
    const verified = new Map(asRows(closings.data).filter((row) => closingIds.includes(text(row.id)) && ["VERIFIED_BY_CO_WORKER", "PENDING_MANAGER_SOLO"].includes(text(row.verification_status))).map((row) => [text(row.id), row]));
  const movements: Record<string, unknown>[] = [];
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
    const inserted = await db.from("stock_ledger").insert(movements);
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

export async function approveMenuProposalAction(input: {
  branchCode: string;
  proposalId: string;
  method: "SESSION" | "PIN";
  approverEmployeeId?: string;
  pin?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const proposal = asRows((await db.from("store_menu_proposals").select("*").eq("id", input.proposalId).limit(1)).data)[0];
    if (!proposal || text(proposal.status) !== "PENDING_APPROVAL") return result({ ok: false }, "ไม่พบคำขอที่รออนุมัติ");
    if (text(proposal.branch_code) !== input.branchCode) return result({ ok: false }, "คำขอนี้ไม่ได้อยู่ในสาขานี้");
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
    } else if (!access.ctx.isSuperAdmin && access.ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && approverEmployeeId !== text(proposal.assigned_approver_employee_id)) {
      return result({ ok: false }, "เฉพาะผู้จัดการสาขา ผู้บริหาร หรือผู้อนุมัติที่ถูกระบุกดอนุมัติได้");
    }
    if (approverUserId && approverUserId === text(proposal.requested_by_user_id)) return result({ ok: false }, "ผู้ขอสร้างคำขออนุมัติสูตรของตัวเองไม่ได้");
    if (approverEmployeeId && approverEmployeeId === text(proposal.requested_by_employee_id)) return result({ ok: false }, "ผู้ขอสร้างคำขออนุมัติสูตรของตัวเองไม่ได้");
    const menuId = text(proposal.target_menu_id);
    if (!menuId) return result({ ok: false }, "คำขอไม่มีเมนูเป้าหมาย");
    const lines = Array.isArray(proposal.proposed_bom_json) ? proposal.proposed_bom_json as BomLine[] : [];
    const cleared = await db.from("menu_bom_lines").delete().eq("menu_id", menuId);
    if (cleared.error) return fail({ ok: false }, cleared.error, "ล้างสูตรเดิมไม่สำเร็จ");
    for (const line of lines) {
      if (!(Number(line.usageQty) > 0)) continue;
      const inserted = await db.from("menu_bom_lines").insert({
        menu_id: menuId,
        brand_code: text(proposal.brand_code),
        component_type: line.componentType === "PREP_BASE" ? "PREP_BASE" : "RAW_ITEM",
        item_id: line.componentType === "PREP_BASE" ? null : (line.itemId || null),
        prep_base_code: line.componentType === "PREP_BASE" ? (line.prepBaseCode || null) : null,
        usage_qty: Number(line.usageQty) || 0,
        usage_uom: line.usageUom || "ml",
        is_packaging: line.isPackaging === true,
      });
      if (inserted.error) return fail({ ok: false }, inserted.error, "บันทึกสูตรไม่สำเร็จ");
    }
    const approvedAt = new Date().toISOString();
    const menu = await db.from("menus").update({
      retail_price: num(proposal.retail_price),
      is_bom_pending: false,
      bom_approval_status: "APPROVED",
      approved_by_employee_id: approverEmployeeId || null,
      approved_by_name: approverName,
      approved_at: approvedAt,
    }).eq("id", menuId);
    if (menu.error) return fail({ ok: false }, menu.error, "อัปเดตเมนูไม่สำเร็จ");
    const marked = await db.from("store_menu_proposals").update({
      status: "APPROVED",
      approved_by_user_id: approverUserId || null,
      approved_by_employee_id: approverEmployeeId || null,
      approved_by_name: approverName,
      approval_method: method,
      approved_at: approvedAt,
    }).eq("id", input.proposalId);
    if (marked.error) return fail({ ok: false }, marked.error, "ปิดคำขอไม่สำเร็จ");
    const stockError = await retroDeductMenu(menuId, approverName);
    if (stockError) return result({ ok: false }, stockError);
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "อนุมัติสูตรไม่สำเร็จ");
  }
}

export async function packagingPresetAction(branchCode: string, size: string, temp: string): Promise<FnbActionResult<BomLine[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    const codes = standardPack(size, temp);
    if (codes.length === 0) return result([]);
    const items = await schemaAdmin().schema("fnb").from("items").select("id,short_code,recipe_uom").eq("is_active", true).limit(800);
    const byCode = new Map(asRows(items.data).map((row) => [text(row.short_code), row]));
    return result(codes.map((code) => {
      const item = byCode.get(code);
      return {
        componentType: "RAW_ITEM" as const,
        itemId: text(item?.id),
        prepBaseCode: "",
        shortCode: code,
        usageQty: 1,
        usageUom: text(item?.recipe_uom) || "pcs",
        isPackaging: true,
      };
    }));
  } catch (error) {
    return caught([], error, "เติมชุดแก้วไม่สำเร็จ");
  }
}
