"use server";

import { reviewWfmShiftRequestAction, transitionWfmRosterStatusAction } from "@/app/actions/fnb/schedule-actions";
import { approveOrAgreeBranchRequestAction } from "@/lib/actions/fnb-branch-loans";
import { reviewStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { reviewStoreMenuProposalAction } from "@/lib/actions/fnb-menu-proposals";
import { reviewShiftChangeAction } from "@/lib/actions/fnb-operations";
import { asRows, caught, result, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

const MANAGER_OPEN = new Set(["PENDING_MANAGER", "PENDING_APPROVAL", "PENDING", "PENDING_MANAGER_REVIEW", "PENDING_QUORUM"]);
const EXEC_OPEN = new Set(["PENDING_EXEC", "PENDING_ADMIN_REVIEW", "PENDING_EXEC_APPROVAL", "PENDING_EXECUTIVE", "QUORUM_APPROVED"]);
const DONE = new Set(["APPROVED", "REJECTED", "REVIEWED_LOCKED", "PUBLISHED"]);

function laneOf(status: string): "manager" | "exec" | "done" {
  if (MANAGER_OPEN.has(status)) return "manager";
  if (EXEC_OPEN.has(status)) return "exec";
  return "done";
}

function photoOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as Record<string, unknown>;
  return text(row.photoUrl) || text(row.imageUrl) || "";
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

export async function listFnbApprovalCenterAction(brand: string): Promise<FnbActionResult<{ role: "exec" | "manager" | "viewer"; canViewCost: boolean; warning: string; cards: { id: string; tab: "menu" | "item" | "shift" | "ops"; kind: string; brand: string; branch: string; title: string; detail: string; status: string; lane: "manager" | "exec" | "done"; photo: string; beforeText: string; afterText: string; year: number; month: number; itemId: string }[] }>> {
  const empty = { role: "viewer" as const, canViewCost: false, warning: "", cards: [] as { id: string; tab: "menu" | "item" | "shift" | "ops"; kind: string; brand: string; branch: string; title: string; detail: string; status: string; lane: "manager" | "exec" | "done"; photo: string; beforeText: string; afterText: string; year: number; month: number; itemId: string }[] };
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "own_branch_menu_sales", "branch_inventory_transfer", "store_portal"]);
    const exec = ctx.isSuperAdmin;
    const manager = exec || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits || ctx.fnbModulePermissions.master_items_bom;
    if (!manager) return result(empty, "ไม่มีสิทธิ์ศูนย์อนุมัติร้านน้ำ");
    const db = schemaAdmin().schema("fnb");
    const [menus, items, uom, shifts, rosters, operations, loans] = await Promise.all([
      db.from("store_menu_proposals").select("id,brand_code,branch_code,proposal_type,menu_name_th,menu_code,change_reason,status,requested_by_name,target_linked_item_id").order("requested_by_name", { ascending: true }).limit(120),
      db.from("item_master_proposals").select("id,brand_code,branch_code,proposal_type,item_name_th,item_short_code,change_reason,status,requested_by_name,before_snapshot_json,proposed_json,target_item_id").limit(120),
      db.from("item_uom_conversion_logs").select("id,brand_code,branch_code,item_id,change_summary_th,reason,actor_name,review_status").order("created_at", { ascending: false }).limit(80),
      db.from("wfm_shift_requests").select("id,brand_code,branch_code,request_no,request_type,status,reason,target_date").order("created_at", { ascending: false }).limit(80),
      db.from("wfm_monthly_rosters").select("id,brand_code,branch_code,roster_year,roster_month,status").limit(40),
      db.from("operation_change_requests").select("id,request_no,branch_code,work_date,shift_type,requested_by_name,edit_reason,approval_status").limit(80),
      db.from("branch_stock_requests").select("id,request_no,brand_code,from_branch_code,to_branch_code,item_name_th,requested_qty,count_uom,governance_status,note").order("created_at", { ascending: false }).limit(80),
    ]);
    const warning = [menus.error, items.error, uom.error, shifts.error, rosters.error, operations.error, loans.error].map((error) => error?.message || "").filter(Boolean).join(" · ");
    const cards = [
      ...asRows(menus.data).map((row) => ({
        id: text(row.id), tab: "menu" as const, kind: "MENU", brand: text(row.brand_code), branch: text(row.branch_code),
        title: `${text(row.proposal_type)} · ${text(row.menu_name_th) || text(row.menu_code)}`,
        detail: `${text(row.requested_by_name)} · ${text(row.change_reason)}`,
        status: text(row.status), lane: laneOf(text(row.status)), photo: "", beforeText: "", afterText: text(row.menu_code), year: 0, month: 0, itemId: text(row.target_linked_item_id),
      })),
      ...asRows(items.data).map((row) => {
        const before = row.before_snapshot_json && typeof row.before_snapshot_json === "object" ? row.before_snapshot_json as Record<string, unknown> : {};
        const after = row.proposed_json && typeof row.proposed_json === "object" ? row.proposed_json as Record<string, unknown> : {};
        return {
          id: text(row.id), tab: "item" as const, kind: "ITEM", brand: text(row.brand_code), branch: text(row.branch_code),
          title: `${text(row.proposal_type)} · ${text(row.item_short_code)} ${text(row.item_name_th)}`,
          detail: `${text(row.requested_by_name)} · ${text(row.change_reason)}`,
          status: text(row.status), lane: laneOf(text(row.status)), photo: photoOf(after),
          beforeText: text(before.name_th) ? `${text(before.name_th)} · ${text(before.count_uom)} · ${text(before.recipe_per_count_uom)}` : "วัตถุดิบใหม่",
          afterText: `${text(after.name) || text(row.item_name_th)} · ${text(after.countUom)}`,
          year: 0, month: 0, itemId: text(row.target_item_id),
        };
      }),
      ...asRows(uom.data).map((row) => ({
        id: text(row.id), tab: "item" as const, kind: "UOM", brand: text(row.brand_code) || brand, branch: text(row.branch_code),
        title: `ล็อกหน่วยแพ็ค · ${text(row.change_summary_th)}`,
        detail: `${text(row.actor_name)} · ${text(row.reason)}`,
        status: text(row.review_status), lane: laneOf(text(row.review_status)), photo: "", beforeText: "", afterText: text(row.change_summary_th), year: 0, month: 0, itemId: text(row.item_id),
      })),
      ...asRows(shifts.data).map((row) => ({
        id: text(row.id), tab: "shift" as const, kind: "SHIFT", brand: text(row.brand_code), branch: text(row.branch_code),
        title: `${text(row.request_no)} · ${text(row.request_type)}`,
        detail: `${text(row.target_date)} · ${text(row.reason)}`,
        status: text(row.status), lane: laneOf(text(row.status)), photo: "", beforeText: "", afterText: "", year: 0, month: 0, itemId: "",
      })),
      ...asRows(rosters.data).filter((row) => text(row.status) === "PENDING_APPROVAL").map((row) => ({
        id: text(row.id), tab: "shift" as const, kind: "ROSTER", brand: text(row.brand_code), branch: text(row.branch_code),
        title: `ตารางกะ ${text(row.branch_code)} ${text(row.roster_month)}/${text(row.roster_year)}`,
        detail: "รอประกาศตารางกะรายเดือน",
        status: text(row.status), lane: "exec" as const, photo: "", beforeText: "", afterText: "", year: Number(row.roster_year) || 0, month: Number(row.roster_month) || 0, itemId: "",
      })),
      ...asRows(operations.data).map((row) => ({
        id: text(row.id), tab: "ops" as const, kind: "OPERATION", brand: brand, branch: text(row.branch_code),
        title: `${text(row.request_no)} · แก้ยอดปิดกะ ${text(row.shift_type)}`,
        detail: `${text(row.work_date)} · ${text(row.requested_by_name)} · ${text(row.edit_reason)}`,
        status: text(row.approval_status), lane: laneOf(text(row.approval_status) === "PENDING" ? "PENDING" : text(row.approval_status)), photo: "", beforeText: "", afterText: "", year: 0, month: 0, itemId: "",
      })),
      ...asRows(loans.data).map((row) => ({
        id: text(row.id), tab: "ops" as const, kind: "LOAN", brand: text(row.brand_code), branch: text(row.from_branch_code),
        title: `${text(row.request_no)} · ยืม ${text(row.item_name_th)}`,
        detail: `${text(row.from_branch_code)} → ${text(row.to_branch_code)} · ${text(row.requested_qty)} ${text(row.count_uom)} · ${text(row.note)}`,
        status: text(row.governance_status), lane: laneOf(text(row.governance_status)), photo: "", beforeText: "", afterText: "", year: 0, month: 0, itemId: "",
      })),
    ].filter((card) => !brand || brand === "ALL" || !card.brand || card.brand === brand);
    return result({
      role: exec ? "exec" : ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits ? "manager" : "viewer",
      canViewCost: ctx.fnbGuardrailPermissions.can_view_cost_price === true,
      warning,
      cards,
    });
  } catch (error) {
    return caught(empty, error, "อ่านศูนย์อนุมัติร้านน้ำไม่สำเร็จ");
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
      const saved = await approveOrAgreeBranchRequestAction({ requestId: input.id, branchCode: input.branch });
      return result({ ok: saved.data.ok }, saved.error);
    }
    return result({ ok: false }, "ไม่รู้จักประเภทคำขอ");
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกผลอนุมัติไม่สำเร็จ");
  }
}
