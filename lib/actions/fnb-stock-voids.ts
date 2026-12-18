"use server";

import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, result, text } from "@/lib/fnb/rows";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

type VoidTarget = "BAR_WIP_BATCH" | "INTERNAL_ZONE_TRANSFER";

function requestNo(workDate: string): string {
  return `FVR-${workDate.replace(/-/g, "").slice(2)}-${crypto.randomUUID().slice(0, 5).toUpperCase()}`;
}

function coversBranch(row: Record<string, unknown>, branchCode: string, brandCode: string): boolean {
  if (row.is_active === false) return false;
  const manager = row.is_super_admin === true || text(row.workspace_role) === "FNB_BRANCH_MANAGER";
  if (!manager) return false;
  if (row.is_super_admin === true) return true;
  const branches = Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((code) => text(code)) : [];
  if (branches.includes(branchCode)) return true;
  return text(row.assigned_brand_code) === brandCode && branches.length === 0;
}

async function brandOf(branchCode: string, given?: string): Promise<string> {
  if (given?.trim()) return given.trim();
  const row = await schemaAdmin().schema("fnb").from("branches").select("brand_code").eq("branch_code", branchCode).limit(1);
  return text(asRows(row.data)[0]?.brand_code);
}

async function runVoid(input: { targetType: VoidTarget; targetId: string; reason: string; reviewerName: string; reviewerUserId: string }): Promise<{ ok: true; summary: string } | { ok: false; error: string }> {
  const fn = input.targetType === "BAR_WIP_BATCH" ? "void_bar_wip_batch_with_reversal" : "void_internal_zone_transfer_with_reversal";
  const key = input.targetType === "BAR_WIP_BATCH" ? "p_batch_id" : "p_transfer_id";
  const saved = await callFnbRpc(fn, {
    [key]: input.targetId,
    p_void_reason: input.reason,
    p_actor_name: input.reviewerName,
    p_actor_user_id: input.reviewerUserId,
  });
  if (saved.error) return { ok: false, error: saved.error.message || "ยกเลิกรายการไม่สำเร็จ" };
  const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
  if (body.ok === false) return { ok: false, error: text(body.error) || text(body.message) || "ยกเลิกรายการไม่สำเร็จ" };
  return { ok: true, summary: text(body.stock_reversed_summary) || text(body.summary) || "คืนสต็อกแล้ว" };
}

async function saveApproved(input: {
  existingId: string;
  branchCode: string;
  brandCode: string;
  workDate: string;
  targetType: VoidTarget;
  targetId: string;
  itemLabel: string;
  movementDetail: string;
  photoUrl: string;
  reason: string;
  method: "DIRECT_MANAGER_SESSION" | "MANAGER_PIN" | "APPROVAL_CENTER";
  requesterUserId: string;
  requesterName: string;
  reviewerUserId: string;
  reviewerName: string;
  reviewNote: string;
  summary: string;
}): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const patch = {
    status: "APPROVED",
    approval_method: input.method,
    requested_by_user_id: input.requesterUserId,
    requested_by_name: input.requesterName,
    reviewed_by_user_id: input.reviewerUserId,
    reviewed_by_name: input.reviewerName,
    review_note: input.reviewNote || null,
    reviewed_at: new Date().toISOString(),
    reversal_summary: input.summary,
  };
  if (input.existingId) {
    const updated = await db.from("stock_void_requests").update(patch).eq("id", input.existingId);
    return updated.error ? updated.error.message || "บันทึกผลอนุมัติไม่สำเร็จ" : null;
  }
  const inserted = await db.from("stock_void_requests").insert({
    request_no: requestNo(input.workDate),
    brand_code: input.brandCode,
    branch_code: input.branchCode,
    work_date: input.workDate,
    target_type: input.targetType,
    target_id: input.targetId,
    item_label: input.itemLabel,
    movement_detail: input.movementDetail,
    photo_url: input.photoUrl || null,
    reason: input.reason,
    ...patch,
  });
  return inserted.error ? inserted.error.message || "บันทึกผลอนุมัติไม่สำเร็จ" : null;
}

export async function listBranchVoidApproversAction(branchCode: string): Promise<FnbActionResult<{ approvers: { userId: string; name: string; roleLabel: string }[]; viewerCanDirectApprove: boolean }>> {
  const empty = { approvers: [] as { userId: string; name: string; roleLabel: string }[], viewerCanDirectApprove: false };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(empty, access.error);
    const brand = await brandOf(branchCode);
    const [grants, employees, profiles] = await Promise.all([
      schemaAdmin().schema("holding").from("user_workspace_grants").select("user_id,workspace_role,is_super_admin,is_active,staff_nickname,assigned_brand_code,allowed_branch_codes").limit(400),
      schemaAdmin().schema("fnb").from("employees").select("user_id,nickname,full_name_th").limit(400),
      schemaAdmin().from("user_profiles").select("id,full_name").limit(400),
    ]);
    if (grants.error) return fail(empty, grants.error, "อ่านผู้อนุมัติไม่สำเร็จ");
    const nick = new Map(asRows(employees.data).map((row) => [text(row.user_id), text(row.nickname) || text(row.full_name_th)]));
    const full = new Map(asRows(profiles.data).map((row) => [text(row.id), text(row.full_name)]));
    const approvers = asRows(grants.data).filter((row) => coversBranch(row, branchCode, brand)).map((row) => {
      const userId = text(row.user_id);
      return {
        userId,
        name: nick.get(userId) || text(row.staff_nickname) || full.get(userId) || "ผู้อนุมัติ",
        roleLabel: row.is_super_admin === true ? "ผู้บริหาร" : "ผู้จัดการกะ",
      };
    }).filter((row) => row.userId);
    return result({
      approvers,
      viewerCanDirectApprove: access.ctx.isSuperAdmin || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER",
    });
  } catch (error) {
    return caught(empty, error, "อ่านผู้อนุมัติไม่สำเร็จ");
  }
}

export async function listBranchStockVoidStatusesAction(branchCode: string, workDate: string): Promise<FnbActionResult<{ id: string; requestNo: string; targetType: string; targetId: string; status: string; requestedBy: string; reviewedBy: string; reviewNote: string; reason: string }[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    const listed = await schemaAdmin().schema("fnb").from("stock_void_requests").select("id,request_no,target_type,target_id,status,requested_by_name,reviewed_by_name,review_note,reason").eq("branch_code", branchCode).eq("work_date", workDate).limit(200);
    if (listed.error) return fail([], listed.error, "อ่านสถานะคำขอยกเลิกไม่สำเร็จ");
    return result(asRows(listed.data).map((row) => ({
      id: text(row.id),
      requestNo: text(row.request_no),
      targetType: text(row.target_type),
      targetId: text(row.target_id),
      status: text(row.status),
      requestedBy: text(row.requested_by_name),
      reviewedBy: text(row.reviewed_by_name),
      reviewNote: text(row.review_note),
      reason: text(row.reason),
    })));
  } catch (error) {
    return caught([], error, "อ่านสถานะคำขอยกเลิกไม่สำเร็จ");
  }
}

export async function requestOrApproveStockVoidAction(input: {
  branchCode: string;
  brandCode?: string;
  workDate: string;
  targetType: VoidTarget;
  targetId: string;
  itemLabel: string;
  movementDetail: string;
  photoUrl?: string;
  reason: string;
  managerUserId?: string;
  managerPin?: string;
}): Promise<FnbActionResult<{ ok: boolean; mode: "APPROVED" | "PENDING_APPROVAL"; summary: string }>> {
  const blank = { ok: false, mode: "PENDING_APPROVAL" as const, summary: "" };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const reason = input.reason.trim();
    if (reason.length < 3) return result(blank, "ระบุเหตุผลอย่างน้อย 3 ตัวอักษร");
    const locked = await fnbMonthLockMessage(input.branchCode, input.workDate, input.brandCode);
    if (locked) return result(blank, locked);
    const brandCode = await brandOf(input.branchCode, input.brandCode);
    const db = schemaAdmin().schema("fnb");
    const pending = asRows((await db.from("stock_void_requests").select("id,status").eq("branch_code", input.branchCode).eq("target_id", input.targetId).eq("status", "PENDING_APPROVAL").limit(5)).data);
    const existingId = text(pending[0]?.id);
    const direct = access.ctx.isSuperAdmin || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    const pin = (input.managerPin || "").trim();
    if (direct) {
      const reversed = await runVoid({ targetType: input.targetType, targetId: input.targetId, reason, reviewerName: access.displayActorName, reviewerUserId: access.userId });
      if (!reversed.ok) return result(blank, reversed.error);
      const saved = await saveApproved({
        existingId, branchCode: input.branchCode, brandCode, workDate: input.workDate, targetType: input.targetType, targetId: input.targetId,
        itemLabel: input.itemLabel, movementDetail: input.movementDetail, photoUrl: input.photoUrl || "", reason, method: "DIRECT_MANAGER_SESSION",
        requesterUserId: access.userId, requesterName: access.displayActorName, reviewerUserId: access.userId, reviewerName: access.displayActorName, reviewNote: reason, summary: reversed.summary,
      });
      if (saved) return result({ ok: true, mode: "APPROVED", summary: reversed.summary }, saved);
      return result({ ok: true, mode: "APPROVED", summary: reversed.summary });
    }
    if (input.managerUserId && pin) {
      if (!/^\d{6}$/.test(pin)) return result(blank, "รหัส PIN ผู้จัดการต้องเป็นตัวเลข 6 หลัก");
      const grant = await schemaAdmin().schema("holding").from("user_workspace_grants").select("user_id,workspace_role,is_super_admin,is_active,staff_nickname,assigned_brand_code,allowed_branch_codes").eq("user_id", input.managerUserId).limit(1);
      const manager = asRows(grant.data)[0];
      if (!manager || !coversBranch(manager, input.branchCode, brandCode)) return result(blank, "ผู้จัดการที่เลือกไม่มีสิทธิ์อนุมัติสาขานี้");
      const profile = await schemaAdmin().from("user_profiles").select("pin_code,full_name").eq("id", input.managerUserId).maybeSingle();
      const savedPin = text((profile.data as { pin_code?: string } | null)?.pin_code);
      if (!savedPin || savedPin !== pin) return result(blank, "รหัส PIN ไม่ตรงกับผู้จัดการที่เลือก");
      const employee = await schemaAdmin().schema("fnb").from("employees").select("nickname,full_name_th").eq("user_id", input.managerUserId).limit(1);
      const managerName = text(asRows(employee.data)[0]?.nickname) || text(asRows(employee.data)[0]?.full_name_th) || text(manager.staff_nickname) || text((profile.data as { full_name?: string } | null)?.full_name) || "ผู้จัดการกะ";
      const reversed = await runVoid({ targetType: input.targetType, targetId: input.targetId, reason, reviewerName: managerName, reviewerUserId: input.managerUserId });
      if (!reversed.ok) return result(blank, reversed.error);
      const saved = await saveApproved({
        existingId, branchCode: input.branchCode, brandCode, workDate: input.workDate, targetType: input.targetType, targetId: input.targetId,
        itemLabel: input.itemLabel, movementDetail: input.movementDetail, photoUrl: input.photoUrl || "", reason, method: "MANAGER_PIN",
        requesterUserId: access.userId, requesterName: access.displayActorName, reviewerUserId: input.managerUserId, reviewerName: managerName, reviewNote: reason, summary: reversed.summary,
      });
      if (saved) return result({ ok: true, mode: "APPROVED", summary: reversed.summary }, saved);
      return result({ ok: true, mode: "APPROVED", summary: reversed.summary });
    }
    if (existingId) return result({ ok: true, mode: "PENDING_APPROVAL", summary: "คำขอยกเลิกรายการนี้อยู่ระหว่างรออนุมัติแล้ว" });
    const inserted = await db.from("stock_void_requests").insert({
      request_no: requestNo(input.workDate),
      brand_code: brandCode,
      branch_code: input.branchCode,
      work_date: input.workDate,
      target_type: input.targetType,
      target_id: input.targetId,
      item_label: input.itemLabel,
      movement_detail: input.movementDetail,
      photo_url: input.photoUrl || null,
      reason,
      status: "PENDING_APPROVAL",
      requested_by_user_id: access.userId,
      requested_by_name: access.displayActorName,
    });
    if (inserted.error) return fail(blank, inserted.error, "ส่งคำขอยกเลิกไม่สำเร็จ");
    return result({ ok: true, mode: "PENDING_APPROVAL", summary: "ส่งคำขอยกเลิกให้ผู้จัดการกะ/ผู้บริหารอนุมัติแล้ว — คุณสามารถคีย์รายการย้ายที่ถูกต้องใหม่ได้ทันที" });
  } catch (error) {
    return caught(blank, error, "ส่งคำขอยกเลิกไม่สำเร็จ");
  }
}

export async function reviewStockVoidRequestAction(input: { requestId: string; decision: "APPROVE" | "REJECT"; note?: string }): Promise<FnbActionResult<{ ok: boolean; summary: string }>> {
  const blank = { ok: false, summary: "" };
  try {
    const ctx = await requireAnyFnbModule(["store_portal", "master_items_bom", "branch_inventory_transfer", "sop_shift_settings"]);
    if (!ctx.isSuperAdmin && ctx.workspaceRole !== "FNB_BRANCH_MANAGER" && ctx.fnbGuardrailPermissions.can_approve_financial_edits !== true) {
      return result(blank, "ไม่มีสิทธิ์พิจารณาคำขอยกเลิก");
    }
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("stock_void_requests").select("id,status,target_type,target_id,reason,branch_code,work_date").eq("id", input.requestId).limit(1);
    const row = asRows(listed.data)[0];
    if (!row) return result(blank, "ไม่พบคำขอยกเลิก");
    if (text(row.status) !== "PENDING_APPROVAL") return result(blank, "คำขอนี้ถูกพิจารณาไปแล้ว");
    const note = (input.note || "").trim();
    const reviewerName = ctx.displayActorName;
    if (input.decision === "REJECT") {
      const updated = await db.from("stock_void_requests").update({
        status: "REJECTED",
        reviewed_by_user_id: ctx.userId,
        reviewed_by_name: reviewerName,
        review_note: note || null,
        reviewed_at: new Date().toISOString(),
      }).eq("id", input.requestId);
      if (updated.error) return fail(blank, updated.error, "บันทึกการไม่อนุมัติไม่สำเร็จ");
      return result({ ok: true, summary: "ไม่อนุมัติคำขอยกเลิกแล้ว" });
    }
    const reason = `${text(row.reason)}${note ? ` · อนุมัติโดย ${reviewerName}: ${note}` : ""}`;
    const targetType: VoidTarget = text(row.target_type) === "INTERNAL_ZONE_TRANSFER" ? "INTERNAL_ZONE_TRANSFER" : "BAR_WIP_BATCH";
    const reversed = await runVoid({ targetType, targetId: text(row.target_id), reason, reviewerName, reviewerUserId: ctx.userId });
    if (!reversed.ok) return result(blank, reversed.error);
    const updated = await db.from("stock_void_requests").update({
      status: "APPROVED",
      approval_method: "APPROVAL_CENTER",
      reversal_summary: reversed.summary,
      reviewed_by_user_id: ctx.userId,
      reviewed_by_name: reviewerName,
      review_note: note || null,
      reviewed_at: new Date().toISOString(),
    }).eq("id", input.requestId);
    if (updated.error) return result({ ok: true, summary: reversed.summary }, updated.error.message || "คืนสต็อกแล้ว แต่บันทึกสถานะคำขอไม่สำเร็จ");
    return result({ ok: true, summary: reversed.summary });
  } catch (error) {
    return caught(blank, error, "พิจารณาคำขอยกเลิกไม่สำเร็จ");
  }
}
