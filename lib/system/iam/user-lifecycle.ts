import "server-only";

import { staffUsernameBase } from "@/lib/fnb/thai-national-id";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { logUnifiedIamHrAudit } from "@/lib/system/iam/hr-kyc-vault";
import { createClient } from "@/lib/supabase/server-admin";
import type { WorkspaceKey } from "@/types/holding";
import { WORKSPACE_INTERNAL_EMAIL_DOMAIN } from "@/types/iam-kyc";

export const UNIFIED_DEFAULT_INITIAL_PIN = "555555";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export async function generateUnifiedStaffUsername(
  firstNameEn: string,
  lastNameEn: string,
  excludeUserId?: string | null,
): Promise<{ username: string; error: string | null }> {
  const fallback = staffUsernameBase(firstNameEn, lastNameEn);
  try {
    const rpc = await (createClient() as unknown as {
      schema: (name: "holding") => {
        rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
      };
    }).schema("holding").rpc("generate_unique_username", {
      p_first_en: firstNameEn,
      p_last_en: lastNameEn,
      p_exclude_user_id: excludeUserId || null,
    });
    const username = text(rpc.data).toLowerCase();
    if (username) return { username, error: null };
    if (fallback) return { username: fallback, error: rpc.error?.message ?? null };
    return { username: "", error: rpc.error?.message ?? "สร้างชื่อผู้ใช้ไม่สำเร็จ" };
  } catch (err) {
    if (fallback) return { username: fallback, error: null };
    return { username: "", error: err instanceof Error ? err.message : "สร้างชื่อผู้ใช้ไม่สำเร็จ" };
  }
}

export function buildWorkspaceInternalLoginEmail(input: {
  username: string;
  personalEmail?: string | null;
  workspace: WorkspaceKey;
  brandCode?: string | null;
}): string {
  const personal = text(input.personalEmail).toLowerCase();
  if (personal && isEmail(personal)) return personal;
  const username = text(input.username).toLowerCase();
  if (input.workspace === "fnb") {
    const domain = input.brandCode === "CHATORN"
      ? WORKSPACE_INTERNAL_EMAIL_DOMAIN.fnb.CHATORN
      : WORKSPACE_INTERNAL_EMAIL_DOMAIN.fnb.LUCKY_CUP;
    return `${username}@${domain}`;
  }
  const domain = WORKSPACE_INTERNAL_EMAIL_DOMAIN[input.workspace];
  return `${username}@${typeof domain === "string" ? domain : WORKSPACE_INTERNAL_EMAIL_DOMAIN.supthavee}`;
}

export async function provisionUnifiedErpUser(input: {
  workspace: WorkspaceKey;
  username: string;
  loginEmail?: string | null;
  fullNameTh: string;
  nickname?: string | null;
  firstNameEn?: string | null;
  lastNameEn?: string | null;
  appRoleCode: string;
  workspaceRole: string;
  allowedWorkspaces?: WorkspaceKey[];
  dataAccessScope?: "ALL" | "TEAM" | "OWN";
  approvalLimit?: number;
  canViewCostPrice?: boolean;
  defaultLandingPath?: string | null;
  assignedBrandCode?: string | null;
  allowedBranchCodes?: string[];
  startWorkDate?: string | null;
  actorUserId?: string | null;
  actorName?: string;
}): Promise<{ success: boolean; userId?: string; loginEmail?: string; error?: string }> {
  const username = text(input.username).toLowerCase();
  const loginEmail = buildWorkspaceInternalLoginEmail({
    username,
    personalEmail: input.loginEmail,
    workspace: input.workspace,
    brandCode: input.assignedBrandCode,
  });
  const admin = createClient();
  const existing = await admin.from("user_profiles").select("id").eq("email", loginEmail).maybeSingle();
  if (existing.data) {
    return { success: false, error: `อีเมล ${loginEmail} มีในระบบแล้ว` };
  }

  const created = await admin.auth.admin.createUser({
    email: loginEmail,
    password: UNIFIED_DEFAULT_INITIAL_PIN,
    email_confirm: true,
    user_metadata: {
      full_name: input.fullNameTh,
      role: input.appRoleCode,
      role_code: input.appRoleCode,
    },
    app_metadata: { role: input.appRoleCode },
  });
  if (created.error || !created.data.user?.id) {
    return { success: false, error: created.error?.message ?? "สร้างผู้ใช้งานผ่าน Auth ไม่สำเร็จ" };
  }
  const userId = created.data.user.id;

  const profile = await admin.from("user_profiles").insert({
    id: userId,
    email: loginEmail,
    full_name: input.fullNameTh,
    role_code: input.appRoleCode,
    is_active: true,
    pin_code: UNIFIED_DEFAULT_INITIAL_PIN,
    data_access_scope: input.dataAccessScope ?? (input.appRoleCode === "admin" ? "ALL" : "OWN"),
    approval_limit: Number(input.approvalLimit ?? 0) || 0,
    updated_at: new Date().toISOString(),
  });
  if (profile.error) {
    await admin.auth.admin.deleteUser(userId);
    return { success: false, error: `สร้าง Auth สำเร็จ แต่บันทึก user_profiles ไม่สำเร็จ: ${profile.error.message}` };
  }

  const grantPayload: Record<string, unknown> = {
    user_id: userId,
    username,
    first_name_en: text(input.firstNameEn) || null,
    last_name_en: text(input.lastNameEn) || null,
    staff_nickname: text(input.nickname) || null,
    is_super_admin: false,
    primary_workspace: input.workspace,
    workspace_role: input.workspaceRole,
    allowed_workspaces: input.allowedWorkspaces?.length ? input.allowedWorkspaces : [input.workspace],
    assigned_brand_code: text(input.assignedBrandCode) || null,
    allowed_branch_codes: input.allowedBranchCodes ?? [],
    start_work_date: text(input.startWorkDate) || null,
    must_change_pin: true,
    can_view_cost_price: input.canViewCostPrice === true,
    default_landing_path: text(input.defaultLandingPath) || null,
    is_active: true,
    can_view_fnb_reports: false,
    hr_can_view_exec_private_pay: false,
  };
  let grant = await schemaAdmin().schema("holding").from("user_workspace_grants").upsert(grantPayload, { onConflict: "user_id" });
  if (grant.error && /default_landing_path|staff_nickname/i.test(grant.error.message ?? "")) {
    delete grantPayload.default_landing_path;
    grant = await schemaAdmin().schema("holding").from("user_workspace_grants").upsert(grantPayload, { onConflict: "user_id" });
  }
  if (grant.error) {
    await admin.from("user_profiles").delete().eq("id", userId);
    await admin.auth.admin.deleteUser(userId);
    return { success: false, error: `บันทึกสิทธิ์แยกธุรกิจไม่สำเร็จ: ${grant.error.message}` };
  }

  await logUnifiedIamHrAudit({
    workspace: input.workspace,
    actionType: "PROVISION_LOGIN",
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName || "system",
    targetName: input.fullNameTh,
    details: { userId, username, loginEmail },
  });

  return { success: true, userId, loginEmail };
}

export async function resetUnifiedUserPin(input: {
  userId: string;
  workspace: WorkspaceKey;
  actorUserId?: string | null;
  actorName?: string;
  targetName?: string;
}): Promise<{ success: boolean; error?: string }> {
  const admin = createClient();
  const auth = await admin.auth.admin.updateUserById(input.userId, {
    password: UNIFIED_DEFAULT_INITIAL_PIN,
    email_confirm: true,
  });
  if (auth.error) return { success: false, error: auth.error.message };
  const profile = await admin
    .from("user_profiles")
    .update({ pin_code: UNIFIED_DEFAULT_INITIAL_PIN, updated_at: new Date().toISOString() })
    .eq("id", input.userId);
  if (profile.error) return { success: false, error: profile.error.message };
  const grant = await schemaAdmin().schema("holding").from("user_workspace_grants").update({
    must_change_pin: true,
    pin_changed_at: null,
    failed_login_count: 0,
    locked_until: null,
  }).eq("user_id", input.userId);
  if (grant.error) return { success: false, error: grant.error.message ?? "อัปเดตสถานะ PIN ไม่สำเร็จ" };
  await logUnifiedIamHrAudit({
    workspace: input.workspace,
    actionType: "PIN_RESET",
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName || "system",
    targetName: input.targetName || input.userId,
    details: { userId: input.userId },
  });
  return { success: true };
}

export async function unlockUnifiedUserPinLock(input: {
  userId: string;
  workspace: WorkspaceKey;
  actorUserId?: string | null;
  actorName?: string;
  targetName?: string;
}): Promise<{ success: boolean; error?: string }> {
  const grant = await schemaAdmin().schema("holding").from("user_workspace_grants").update({
    failed_login_count: 0,
    locked_until: null,
  }).eq("user_id", input.userId);
  if (grant.error) return { success: false, error: grant.error.message ?? "ปลดล็อก PIN ไม่สำเร็จ" };
  await logUnifiedIamHrAudit({
    workspace: input.workspace,
    actionType: "PIN_UNLOCK",
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName || "system",
    targetName: input.targetName || input.userId,
    details: { userId: input.userId },
  });
  return { success: true };
}

export async function setUnifiedUserActiveState(input: {
  userId: string;
  active: boolean;
  reason?: string | null;
  workspace: WorkspaceKey;
  actorUserId?: string | null;
  actorName?: string;
  targetName?: string;
}): Promise<{ success: boolean; error?: string }> {
  const admin = createClient();
  const nowIso = new Date().toISOString();
  const previousProfile = await admin.from("user_profiles").select("is_active").eq("id", input.userId).maybeSingle();
  const previousActive = previousProfile.data?.is_active !== false;

  const profile = await admin
    .from("user_profiles")
    .update({ is_active: input.active, updated_at: nowIso })
    .eq("id", input.userId);
  if (profile.error) return { success: false, error: profile.error.message };

  const grantPatch: Record<string, unknown> = {
    is_active: input.active,
    deactivated_at: input.active ? null : nowIso,
    deactivation_reason: input.active ? null : text(input.reason) || "ระงับสิทธิ์ทันที",
  };
  if (input.active) {
    grantPatch.failed_login_count = 0;
    grantPatch.locked_until = null;
  }
  const grant = await schemaAdmin().schema("holding").from("user_workspace_grants").update(grantPatch).eq("user_id", input.userId);
  if (grant.error) {
    await admin.from("user_profiles").update({ is_active: previousActive, updated_at: nowIso }).eq("id", input.userId);
    return { success: false, error: grant.error.message ?? "อัปเดตสิทธิ์แยกธุรกิจไม่สำเร็จ" };
  }

  const auth = await admin.auth.admin.updateUserById(input.userId, {
    ban_duration: input.active ? "none" : "876000h",
  });
  if (auth.error) {
    await admin.from("user_profiles").update({ is_active: previousActive, updated_at: nowIso }).eq("id", input.userId);
    await schemaAdmin().schema("holding").from("user_workspace_grants").update({
      is_active: previousActive,
      deactivated_at: previousActive ? null : nowIso,
    }).eq("user_id", input.userId);
    return { success: false, error: auth.error.message ?? "อัปเดตสถานะ Auth ไม่สำเร็จ" };
  }

  await logUnifiedIamHrAudit({
    workspace: input.workspace,
    actionType: input.active ? "REACTIVATE_USER" : "DEACTIVATE_USER",
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName || "system",
    targetName: input.targetName || input.userId,
    details: { userId: input.userId, reason: input.reason ?? null },
  });
  return { success: true };
}
