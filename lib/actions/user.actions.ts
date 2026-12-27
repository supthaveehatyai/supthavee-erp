"use server";

/**
 * User Management Server Actions (Admin only).
 * Zero Client-Side Fetching — Service Role for Auth Admin API + profiles.
 */

import { revalidatePath } from "next/cache";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getCurrentAuthUser } from "@/lib/auth/current-user";
import { requireAdmin } from "@/lib/auth/require-admin";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { getUserAccessContext } from "@/lib/holding/workspace-access";
import type { UserAccessContext } from "@/types/holding";
import { logAuditTrail } from "@/lib/supabase/auditService";
import { scanUnifiedThaiIdCardFromBuffer, scanUnifiedThaiIdCardOcr } from "@/lib/system/iam/kyc-ocr";
import {
  downloadUnifiedHrKycDocBuffer,
  logUnifiedIamHrAudit,
  parseJpegOrImageBase64,
  resolveUnifiedHrKycDocSignedUrl,
  uploadUnifiedHrKycDoc,
} from "@/lib/system/iam/hr-kyc-vault";
import {
  buildWorkspaceInternalLoginEmail,
  generateUnifiedStaffUsername,
  provisionUnifiedErpUser,
  resetUnifiedUserPin,
  setUnifiedUserActiveState,
  unlockUnifiedUserPinLock,
} from "@/lib/system/iam/user-lifecycle";
import type { Database } from "@/src/types/supabase";
import type { HrKycVaultPreview, UnifiedKycIdCardOcrResult } from "@/types/iam-kyc";
import {
  defaultKycWatermarkForWorkspace,
  legalEntityNameThForWorkspace,
  maskThaiNationalId,
} from "@/types/iam-kyc";
import type {
  AppRoleOption,
  CreateUserIdentityInput,
  CreateUserWithPinResult,
  DataAccessScope,
  DeactivateUserResult,
  GetAppRolesResult,
  GetUsersResult,
  ManagedUser,
  ReactivateUserResult,
  SupthaveeEmployeeLinkOption,
  SupthaveeUserGrantMeta,
  UpdateUserAbacResult,
  UpdateUserProfileInput,
  UpdateUserProfileResult,
  UserAbacInput,
} from "@/types/user";
import { DATA_ACCESS_SCOPES } from "@/types/user";

type AdminClient = SupabaseClient<Database>;

const USERS_PATH = "/settings/users";

function createSupabaseAdminClient(): AdminClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing SUPABASE_SERVICE_ROLE_KEY (หรือ NEXT_PUBLIC_SUPABASE_URL) — ตั้งค่าใน .env แล้วรีสตาร์ท next dev",
    );
  }

  return createClient<Database>(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

type ProfileJoinRow = {
  id: string;
  email: string;
  full_name: string;
  role_code: string;
  is_active: boolean | null;
  data_access_scope: string | null;
  approval_limit: number | string | null;
  created_at: string | null;
  updated_at: string | null;
  app_roles:
    | { role_code: string; role_name_th: string; description: string | null }
    | { role_code: string; role_name_th: string; description: string | null }[]
    | null;
};

function isDataAccessScope(value: unknown): value is DataAccessScope {
  return DATA_ACCESS_SCOPES.includes(String(value ?? "").toUpperCase() as DataAccessScope);
}

function parseDataAccessScope(value: unknown): DataAccessScope {
  const normalized = String(value ?? "").trim().toUpperCase();
  return isDataAccessScope(normalized) ? normalized : "OWN";
}

function parseApprovalLimit(value: unknown): number {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100) / 100;
}

function normalizeAbacInput(input: UserAbacInput | undefined): {
  data_access_scope: DataAccessScope;
  approval_limit: number;
  error: string | null;
} {
  const scope = parseDataAccessScope(input?.data_access_scope);
  if (input?.data_access_scope && !isDataAccessScope(String(input.data_access_scope).toUpperCase())) {
    return {
      data_access_scope: "OWN",
      approval_limit: 0,
      error: "Data Access Scope ต้องเป็น ALL, TEAM หรือ OWN เท่านั้น",
    };
  }
  const limit = Number(input?.approval_limit ?? 0);
  if (!Number.isFinite(limit) || limit < 0) {
    return {
      data_access_scope: scope,
      approval_limit: 0,
      error: "วงเงินอนุมัติต้องเป็นตัวเลขที่ไม่ติดลบ",
    };
  }
  return {
    data_access_scope: scope,
    approval_limit: Math.round(limit * 100) / 100,
    error: null,
  };
}

function unwrapRole(
  join: ProfileJoinRow["app_roles"],
): { role_code: string; role_name_th: string } | null {
  if (!join) return null;
  if (Array.isArray(join)) return join[0] ?? null;
  return join;
}

function mapManagedUser(row: ProfileJoinRow): ManagedUser {
  const role = unwrapRole(row.app_roles);
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role_code: row.role_code,
    role_name_th: role?.role_name_th ?? row.role_code,
    is_active: row.is_active !== false,
    data_access_scope: parseDataAccessScope(row.data_access_scope),
    approval_limit: parseApprovalLimit(row.approval_limit),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const UNAUTHORIZED = "Unauthorized";

type ProfileAuditSnapshot = {
  id: string;
  email: string;
  full_name: string;
  role_code: string;
  is_active: boolean | null;
  data_access_scope: string | null;
  approval_limit: number | string | null;
};

function toProfileAuditPayload(row: ProfileAuditSnapshot) {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role_code: row.role_code,
    is_active: row.is_active !== false,
    data_access_scope: parseDataAccessScope(row.data_access_scope),
    approval_limit: parseApprovalLimit(row.approval_limit),
  };
}

/**
 * ITGC / SoD — actor must be an active admin on user_profiles.
 * Fail closed with exact error `Unauthorized` (no allowlist fallback).
 */
async function assertAdminActor(
  supabaseAdmin: AdminClient,
): Promise<{ ok: true; actorId: string } | { ok: false; error: string }> {
  const actor = await getCurrentAuthUser();
  if (!actor?.userId) {
    return { ok: false, error: UNAUTHORIZED };
  }

  const { data: profile, error } = await supabaseAdmin
    .from("user_profiles")
    .select("id, role_code, is_active")
    .eq("id", actor.userId)
    .maybeSingle();

  if (error || !profile) {
    return { ok: false, error: UNAUTHORIZED };
  }
  if (profile.is_active === false) {
    return { ok: false, error: UNAUTHORIZED };
  }
  if (String(profile.role_code ?? "").trim().toLowerCase() !== "admin") {
    return { ok: false, error: UNAUTHORIZED };
  }

  return { ok: true, actorId: actor.userId };
}

/**
 * รายชื่อผู้ใช้ — Join user_profiles × app_roles (Service Role).
 */
async function assertSupthaveeUserDesk(): Promise<
  { ok: true; ctx: UserAccessContext | null; roleCode: string } | { ok: false; error: string }
> {
  const current = await getCurrentAuthUser();
  if (!current?.userId) return { ok: false, error: "Unauthorized" };
  const ctx = await getUserAccessContext(current.userId);
  if (ctx && !ctx.isActive) return { ok: false, error: "บัญชีนี้ถูกระงับสิทธิ์การเข้าใช้งานแล้ว กรุณาติดต่อผู้ดูแลระบบ" };
  const roleCode = String(current.roleCode ?? "").toLowerCase();
  if (ctx?.isSuperAdmin || roleCode === "admin" || ctx?.workspaceRole === "SUPTHAVEE_HR") {
    return { ok: true, ctx, roleCode };
  }
  return { ok: false, error: "ไม่มีสิทธิ์จัดการผู้ใช้งานทรัพย์ทวี" };
}

export async function getUsers(): Promise<GetUsersResult> {
  try {
    const gate = await assertSupthaveeUserDesk();
    if (!gate.ok) {
      return { success: false, error: gate.error, data: [] };
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("user_profiles")
      .select(
        `
        id,
        email,
        full_name,
        role_code,
        is_active,
        data_access_scope,
        approval_limit,
        created_at,
        updated_at,
        app_roles (
          role_code,
          role_name_th,
          description
        )
      `,
      )
      .order("created_at", { ascending: false });

    if (error) {
      return { success: false, error: error.message, data: [] };
    }

    const rows = ((data ?? []) as unknown as ProfileJoinRow[]).map(
      mapManagedUser,
    );
    return { success: true, data: rows };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ดึงรายชื่อผู้ใช้งานไม่สำเร็จ";
    return { success: false, error: message, data: [] };
  }
}

/**
 * รายการสิทธิ์จาก app_roles สำหรับฟอร์มสร้างผู้ใช้.
 */
export async function getAppRoles(): Promise<GetAppRolesResult> {
  try {
    const gate = await requireAdmin();
    if (!gate.ok) {
      return { success: false, error: gate.error, data: [] };
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("app_roles")
      .select("role_code, role_name_th, description")
      .order("role_name_th", { ascending: true });

    if (error) {
      return { success: false, error: error.message, data: [] };
    }

    const roles: AppRoleOption[] = (data ?? []).map((row) => ({
      role_code: row.role_code,
      role_name_th: row.role_name_th,
      description: row.description ?? null,
    }));

    return { success: true, data: roles };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ดึงรายการสิทธิ์ไม่สำเร็จ";
    return { success: false, error: message, data: [] };
  }
}

/**
 * สร้างผู้ใช้ใหม่พร้อมตั้งรหัสผ่าน (PIN) ทันทีผ่าน Auth Admin API
 * แล้ว INSERT โปรไฟล์ลง `user_profiles`.
 */
export async function createUserWithPin(
  email: string,
  pin: string,
  roleCode: string,
  fullName: string,
  abac?: UserAbacInput,
  identity?: CreateUserIdentityInput,
): Promise<CreateUserWithPinResult> {
  try {
    const desk = await assertSupthaveeUserDesk();
    if (!desk.ok) {
      return { success: false, error: desk.error };
    }

    const firstEn = String(identity?.firstNameEn ?? "").trim();
    const lastEn = String(identity?.lastNameEn ?? "").trim();
    const normalizedEmail = String(email ?? "").trim().toLowerCase();
    const password = "555555";
    void pin;
    const normalizedRole = String(roleCode ?? "")
      .trim()
      .toLowerCase();
    const name = String(fullName ?? "").trim();

    if (!firstEn || !lastEn) {
      return { success: false, error: "กรุณาระบุชื่อและนามสกุลภาษาอังกฤษ" };
    }
    if (normalizedRole.startsWith("fnb_")) {
      return { success: false, error: "สร้างพนักงานร้านน้ำได้ที่เมนูบุคลากรของร้านน้ำเท่านั้น" };
    }
    if (normalizedRole === "admin" && !desk.ctx?.isSuperAdmin && desk.roleCode !== "admin") {
      return { success: false, error: "ไม่สามารถแต่งตั้งสิทธิ์ Admin ได้" };
    }
    if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return { success: false, error: "กรุณาระบุอีเมลให้ถูกต้อง" };
    }
    if (!name) {
      return { success: false, error: "กรุณาระบุชื่อผู้ใช้งาน" };
    }
    if (password.length < 6) {
      return {
        success: false,
        error: "รหัสผ่าน (PIN) ต้องมีอย่างน้อย 6 ตัวอักษร",
      };
    }
    if (!/^\d{6}$/.test(password)) {
      return {
        success: false,
        error: "รหัสผ่าน (PIN) ต้องเป็นตัวเลข 6 หลัก",
      };
    }
    if (!normalizedRole) {
      return { success: false, error: "กรุณาเลือกสิทธิ์ (Role)" };
    }

    const abacFields = normalizeAbacInput(
      abac ?? {
        data_access_scope: normalizedRole === "admin" ? "ALL" : "OWN",
        approval_limit: 0,
      },
    );
    if (abacFields.error) {
      return { success: false, error: abacFields.error };
    }

    const supabaseAdmin = createSupabaseAdminClient();

    const { data: roleRow, error: roleError } = await supabaseAdmin
      .from("app_roles")
      .select("role_code")
      .eq("role_code", normalizedRole)
      .maybeSingle();

    if (roleError) {
      return { success: false, error: roleError.message };
    }
    if (!roleRow) {
      return {
        success: false,
        error: `ไม่พบสิทธิ์ "${normalizedRole}" ในตาราง app_roles`,
      };
    }

    const generated = await generateUnifiedStaffUsername(firstEn, lastEn);
    const username = generated.username;
    if (!username) {
      return { success: false, error: generated.error ?? "สร้างชื่อผู้ใช้ไม่สำเร็จ" };
    }
    const loginEmail = buildWorkspaceInternalLoginEmail({
      username,
      personalEmail: normalizedEmail,
      workspace: "supthavee",
    });
    const workspaceRole = normalizedRole === "hr" || normalizedRole === "supthavee_hr" ? "SUPTHAVEE_HR" : "SUPTHAVEE_STAFF";
    const provisioned = await provisionUnifiedErpUser({
      workspace: "supthavee",
      username,
      loginEmail,
      fullNameTh: name,
      nickname: String(identity?.nickname ?? "").trim() || null,
      firstNameEn: firstEn,
      lastNameEn: lastEn,
      appRoleCode: normalizedRole,
      workspaceRole,
      allowedWorkspaces: ["supthavee"],
      dataAccessScope: abacFields.data_access_scope,
      approvalLimit: abacFields.approval_limit,
      canViewCostPrice: identity?.canViewCostPrice === true,
      defaultLandingPath: String(identity?.defaultLandingPath ?? "").trim() || null,
      actorUserId: desk.ctx?.userId ?? null,
      actorName: desk.ctx?.displayActorName || "admin",
    });
    if (!provisioned.success || !provisioned.userId) {
      return { success: false, error: provisioned.error ?? "สร้างผู้ใช้งานไม่สำเร็จ" };
    }
    const userId = provisioned.userId;

    const linkedEmployeeId = String(identity?.linkedEmployeeId ?? "").trim();
    if (linkedEmployeeId) {
      await linkEmployeeToUser(userId, linkedEmployeeId);
    }
    await persistSupthaveeEmployeeKyc({
      userId,
      fullName: name,
      nickname: String(identity?.nickname ?? "").trim() || null,
      linkedEmployeeId: linkedEmployeeId || null,
      citizenId: identity?.citizenId,
      titleTh: identity?.titleTh,
      birthDate: identity?.birthDate,
      idCardExpiryDate: identity?.idCardExpiryDate,
      isLifetimeIdCard: identity?.isLifetimeIdCard,
      address: identity?.address,
      phone: identity?.phone,
      stagedIdCardStoragePath: identity?.stagedIdCardStoragePath,
      autoCreateIfUnlinked: identity?.autoCreateEmployeeIfUnlinked,
    });

    revalidatePath(USERS_PATH);

    return { success: true, userId };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "สร้างผู้ใช้งานไม่สำเร็จ";
    return { success: false, error: message };
  }
}

export async function previewSupthaveeUsername(firstNameEn: string, lastNameEn: string): Promise<string> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return "";
  const generated = await generateUnifiedStaffUsername(firstNameEn, lastNameEn);
  return generated.username;
}

type LooseEmployees = {
  from: (table: "mst_employees") => {
    select: (columns: string) => {
      order: (column: string, options?: { ascending?: boolean }) => Promise<{ data: unknown; error: { message?: string } | null }>;
      eq: (column: string, value: string) => {
        maybeSingle: () => Promise<{ data: unknown; error: { message?: string } | null }>;
      };
    };
    update: (values: Record<string, unknown>) => {
      eq: (column: string, value: string) => Promise<{ data: unknown; error: { message?: string } | null }>;
    };
    insert: (values: Record<string, unknown>) => {
      select: (columns: string) => {
        single: () => Promise<{ data: unknown; error: { message?: string } | null }>;
      };
    };
  };
};

function employeesAdmin(): LooseEmployees {
  return createSupabaseAdminClient() as unknown as LooseEmployees;
}

async function linkEmployeeToUser(userId: string, employeeId: string | null): Promise<void> {
  const employees = employeesAdmin();
  await employees.from("mst_employees").update({ user_id: null }).eq("user_id", userId);
  if (!employeeId) return;
  await employees.from("mst_employees").update({ user_id: userId }).eq("id", employeeId);
}

function dateOrNull(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  return raw ? raw.slice(0, 10) : null;
}

function employeeHasIdCardImage(row: Record<string, unknown>): boolean {
  return Boolean(String(row.id_card_storage_path ?? "").trim() || String(row.id_card_attachment_url ?? "").trim());
}

function kycPatchFromInput(input: {
  citizenId?: string | null;
  titleTh?: string | null;
  birthDate?: string | null;
  idCardExpiryDate?: string | null;
  isLifetimeIdCard?: boolean;
  address?: string | null;
  phone?: string | null;
  stagedIdCardStoragePath?: string | null;
}): Record<string, unknown> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.citizenId !== undefined) patch.citizen_id = String(input.citizenId ?? "").replace(/\D/g, "") || null;
  if (input.titleTh !== undefined) patch.title_th = String(input.titleTh ?? "").trim() || null;
  if (input.birthDate !== undefined) patch.birth_date = dateOrNull(input.birthDate);
  if (input.idCardExpiryDate !== undefined) patch.id_card_expiry_date = dateOrNull(input.idCardExpiryDate);
  if (input.isLifetimeIdCard !== undefined) patch.is_lifetime_id_card = input.isLifetimeIdCard === true;
  if (input.address !== undefined) patch.address = String(input.address ?? "").trim() || null;
  if (input.phone !== undefined) patch.phone = String(input.phone ?? "").trim() || null;
  const staged = String(input.stagedIdCardStoragePath ?? "").trim();
  if (staged) {
    patch.id_card_storage_path = staged.replace(/^vault:\/\/hr_private_docs\//, "");
    patch.id_card_attachment_url = staged.startsWith("vault://") ? staged : `vault://hr_private_docs/${staged}`;
  }
  return patch;
}

async function nextSupthaveeEmpCode(): Promise<string> {
  const listed = await employeesAdmin().from("mst_employees").select("emp_code").order("emp_code", { ascending: true });
  const rows = Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : [];
  let max = 0;
  for (const row of rows) {
    const match = String(row.emp_code ?? "").trim().toUpperCase().match(/^EMP-(\d+)$/);
    if (match) max = Math.max(max, Number(match[1]) || 0);
  }
  return `EMP-${String(max + 1).padStart(3, "0")}`;
}

async function persistSupthaveeEmployeeKyc(input: {
  userId: string;
  fullName: string;
  nickname?: string | null;
  linkedEmployeeId?: string | null;
  citizenId?: string | null;
  titleTh?: string | null;
  birthDate?: string | null;
  idCardExpiryDate?: string | null;
  isLifetimeIdCard?: boolean;
  address?: string | null;
  phone?: string | null;
  stagedIdCardStoragePath?: string | null;
  autoCreateIfUnlinked?: boolean;
}): Promise<void> {
  const citizenId = String(input.citizenId ?? "").replace(/\D/g, "");
  const staged = String(input.stagedIdCardStoragePath ?? "").trim();
  const hasKyc = Boolean(
    citizenId ||
    staged ||
    String(input.birthDate ?? "").trim() ||
    String(input.address ?? "").trim() ||
    String(input.phone ?? "").trim() ||
    input.isLifetimeIdCard === true,
  );
  if (!hasKyc && !input.linkedEmployeeId) return;

  const employees = employeesAdmin();
  let employeeId = String(input.linkedEmployeeId ?? "").trim();
  if (!employeeId) {
    const linked = await employees.from("mst_employees").select("id").eq("user_id", input.userId).maybeSingle();
    employeeId = String((linked.data as { id?: string } | null)?.id ?? "").trim();
  }

  const patch = kycPatchFromInput(input);
  if (employeeId) {
    let saved = await employees.from("mst_employees").update(patch).eq("id", employeeId);
    if (saved.error && /title_th|phone|id_card_expiry_date|is_lifetime_id_card|id_card_storage_path/i.test(saved.error.message ?? "")) {
      const fallback = { ...patch };
      delete fallback.title_th;
      delete fallback.phone;
      delete fallback.id_card_expiry_date;
      delete fallback.is_lifetime_id_card;
      delete fallback.id_card_storage_path;
      saved = await employees.from("mst_employees").update(fallback).eq("id", employeeId);
    }
    return;
  }

  const shouldCreate = input.autoCreateIfUnlinked !== false && (Boolean(staged) || citizenId.length === 13);
  if (!shouldCreate) return;
  const empCode = await nextSupthaveeEmpCode();
  const insertRow: Record<string, unknown> = {
    emp_code: empCode,
    full_name: input.fullName,
    nickname: input.nickname || null,
    position_title: "พนักงาน",
    payroll_channel: "CORPORATE_OFFICIAL",
    department_type: "OPEX_ADMIN_SALES",
    base_salary: 0,
    is_sso_enrolled: true,
    is_active: true,
    user_id: input.userId,
    ...patch,
  };
  let inserted = await employees.from("mst_employees").insert(insertRow).select("id").single();
  if (inserted.error && /user_id|title_th|phone|id_card_expiry_date|is_lifetime_id_card|id_card_storage_path/i.test(inserted.error.message ?? "")) {
    const fallback = { ...insertRow };
    delete fallback.user_id;
    delete fallback.title_th;
    delete fallback.phone;
    delete fallback.id_card_expiry_date;
    delete fallback.is_lifetime_id_card;
    delete fallback.id_card_storage_path;
    inserted = await employees.from("mst_employees").insert(fallback).select("id").single();
  }
  const createdId = String((inserted.data as { id?: string } | null)?.id ?? "").trim();
  if (createdId) await linkEmployeeToUser(input.userId, createdId);
}

export async function listSupthaveeGrantMeta(): Promise<Record<string, SupthaveeUserGrantMeta>> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return {};
  const fullSelect =
    "user_id, username, staff_nickname, first_name_en, last_name_en, must_change_pin, can_view_cost_price, default_landing_path, failed_login_count, locked_until, last_login_at, allowed_workspaces, is_super_admin";
  let listed = await schemaAdmin().schema("holding").from("user_workspace_grants").select(fullSelect);
  if (listed.error) {
    listed = await schemaAdmin()
      .schema("holding")
      .from("user_workspace_grants")
      .select("user_id, username, staff_nickname, first_name_en, last_name_en, must_change_pin, can_view_cost_price, failed_login_count, locked_until, last_login_at, allowed_workspaces, is_super_admin");
  }
  const rows = Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : [];
  const employees = await listEmployeeRows();
  const byUser = new Map(
    employees
      .filter((row) => row.linked_user_id)
      .map((row) => [String(row.linked_user_id), row]),
  );
  return Object.fromEntries(rows.map((row) => {
    const userId = String(row.user_id);
    const employee = byUser.get(userId);
    return [userId, {
      username: String(row.username ?? ""),
      nickname: String(row.staff_nickname ?? "").trim() || employee?.nickname || null,
      firstNameEn: String(row.first_name_en ?? "").trim() || null,
      lastNameEn: String(row.last_name_en ?? "").trim() || null,
      mustChangePin: row.must_change_pin === true,
      canViewCostPrice: row.can_view_cost_price === true,
      defaultLandingPath: String(row.default_landing_path ?? "").trim() || null,
      failedLoginCount: Number(row.failed_login_count ?? 0) || 0,
      lockedUntil: row.locked_until ? String(row.locked_until) : null,
      lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
      workspaces: Array.isArray(row.allowed_workspaces) ? row.allowed_workspaces.map((item) => String(item)) : [],
      isSuperAdmin: row.is_super_admin === true,
      linkedEmployeeId: employee?.id ?? null,
      linkedEmpCode: employee?.emp_code ?? null,
      positionTitle: employee?.position_title ?? null,
      citizenIdMasked: employee?.citizen_id_masked ?? null,
      hasIdCardImage: employee?.has_id_card_image === true,
      birthDate: employee?.birth_date ?? null,
      idCardExpiryDate: employee?.id_card_expiry_date ?? null,
      isLifetimeIdCard: employee?.is_lifetime_id_card === true,
      address: employee?.address ?? null,
      phone: employee?.phone ?? null,
    } satisfies SupthaveeUserGrantMeta];
  }));
}

async function listEmployeeRows(): Promise<SupthaveeEmployeeLinkOption[]> {
  const fullSelect =
    "id, emp_code, full_name, nickname, position_title, department_type, is_active, user_id, citizen_id, birth_date, address, id_card_attachment_url, title_th, first_name_en, last_name_en, phone, id_card_expiry_date, is_lifetime_id_card, id_card_storage_path";
  const withUser = await employeesAdmin()
    .from("mst_employees")
    .select(fullSelect)
    .order("emp_code", { ascending: true });
  const listed = withUser.error
    ? await employeesAdmin()
        .from("mst_employees")
        .select("id, emp_code, full_name, nickname, position_title, department_type, is_active, user_id, citizen_id, birth_date, address, id_card_attachment_url")
        .order("emp_code", { ascending: true })
    : withUser;
  const fallback = listed.error
    ? await employeesAdmin()
        .from("mst_employees")
        .select("id, emp_code, full_name, nickname, position_title, department_type, is_active")
        .order("emp_code", { ascending: true })
    : listed;
  const rows = Array.isArray(fallback.data) ? fallback.data as Record<string, unknown>[] : [];
  return rows.map((row) => {
    const citizenId = String(row.citizen_id ?? "").replace(/\D/g, "");
    return {
      id: String(row.id ?? ""),
      emp_code: String(row.emp_code ?? ""),
      full_name: String(row.full_name ?? ""),
      nickname: String(row.nickname ?? "").trim() || null,
      position_title: String(row.position_title ?? ""),
      department_type: String(row.department_type ?? ""),
      is_active: row.is_active !== false,
      linked_user_id: row.user_id ? String(row.user_id) : null,
      citizen_id_masked: maskThaiNationalId(citizenId) || null,
      has_citizen_id: citizenId.length === 13,
      birth_date: dateOrNull(row.birth_date),
      id_card_expiry_date: dateOrNull(row.id_card_expiry_date),
      is_lifetime_id_card: row.is_lifetime_id_card === true,
      address: String(row.address ?? "").trim() || null,
      phone: String(row.phone ?? "").trim() || null,
      first_name_en: String(row.first_name_en ?? "").trim() || null,
      last_name_en: String(row.last_name_en ?? "").trim() || null,
      has_id_card_image: employeeHasIdCardImage(row),
    };
  });
}

export async function listSupthaveeEmployeesForIamAction(): Promise<SupthaveeEmployeeLinkOption[]> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return [];
  return listEmployeeRows();
}

export async function resetSupthaveePin(userId: string): Promise<{ success: boolean; error?: string }> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return { success: false, error: desk.error };
  const id = String(userId ?? "").trim();
  const meta = await schemaAdmin().schema("holding").from("user_workspace_grants").select("is_super_admin, allowed_workspaces").eq("user_id", id).maybeSingle();
  const row = meta.data as { is_super_admin?: boolean; allowed_workspaces?: string[] } | null;
  if (row?.is_super_admin && !desk.ctx?.isSuperAdmin) return { success: false, error: "ไม่สามารถรีเซ็ตรหัส Super Admin ได้" };
  if (row && !row.allowed_workspaces?.includes("supthavee")) return { success: false, error: "บัญชีนี้ไม่ใช่ผู้ใช้ทรัพย์ทวี" };
  const reset = await resetUnifiedUserPin({
    userId: id,
    workspace: "supthavee",
    actorUserId: desk.ctx?.userId ?? null,
    actorName: desk.ctx?.displayActorName || "admin",
    targetName: id,
  });
  if (!reset.success) return reset;
  revalidatePath(USERS_PATH);
  return { success: true };
}

/**
 * Soft-delete / Deactivate ผู้ใช้:
 * (A) user_profiles.is_active = false (สถานะ Inactive ในตาราง)
 * (B) Auth ban_duration ยาวมาก — ห้ามล็อกอิน
 */
export async function deactivateUser(
  userId: string,
): Promise<DeactivateUserResult> {
  try {
    const gate = await requireAdmin();
    if (!gate.ok) {
      return { success: false, error: gate.error };
    }

    const id = String(userId ?? "").trim();
    if (!id) {
      return { success: false, error: "ไม่พบรหัสผู้ใช้ (userId)" };
    }

    // ห้ามระงับตัวเอง
    if (gate.admin.userId && gate.admin.userId === id) {
      return {
        success: false,
        error: "ไม่สามารถระงับบัญชีของตัวเองได้",
      };
    }

    const supabaseAdmin = createSupabaseAdminClient();

    const { data: profile, error: profileLookupError } = await supabaseAdmin
      .from("user_profiles")
      .select("id, email, is_active, role_code")
      .eq("id", id)
      .maybeSingle();

    if (profileLookupError) {
      return { success: false, error: profileLookupError.message };
    }
    if (!profile) {
      return { success: false, error: "ไม่พบผู้ใช้ใน user_profiles" };
    }
    if (profile.is_active === false) {
      return { success: false, error: "ผู้ใช้นี้ถูกระงับสิทธิ์อยู่แล้ว" };
    }

    const deactivated = await setUnifiedUserActiveState({
      userId: id,
      active: false,
      reason: "ระงับสิทธิ์ทันที",
      workspace: "supthavee",
      actorUserId: gate.admin.userId ?? null,
      actorName: "admin",
      targetName: String(profile.email ?? id),
    });
    if (!deactivated.success) {
      return { success: false, error: deactivated.error ?? "ระงับสิทธิ์ผู้ใช้งานไม่สำเร็จ" };
    }

    revalidatePath(USERS_PATH);

    return { success: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ระงับสิทธิ์ผู้ใช้งานไม่สำเร็จ";
    return { success: false, error: message };
  }
}

/**
 * Reactivate ผู้ใช้ที่ถูก Soft Delete:
 * (A) user_profiles.is_active = true (สถานะ Active)
 * (B) Auth ban_duration = 'none' — ปลดแบน ใช้ PIN เดิมได้
 */
export async function reactivateUser(
  userId: string,
): Promise<ReactivateUserResult> {
  try {
    const gate = await requireAdmin();
    if (!gate.ok) {
      return { success: false, error: gate.error };
    }

    const id = String(userId ?? "").trim();
    if (!id) {
      return { success: false, error: "ไม่พบรหัสผู้ใช้ (userId)" };
    }

    const supabaseAdmin = createSupabaseAdminClient();

    const { data: profile, error: profileLookupError } = await supabaseAdmin
      .from("user_profiles")
      .select("id, email, is_active")
      .eq("id", id)
      .maybeSingle();

    if (profileLookupError) {
      return { success: false, error: profileLookupError.message };
    }
    if (!profile) {
      return { success: false, error: "ไม่พบผู้ใช้ใน user_profiles" };
    }
    if (profile.is_active !== false) {
      return { success: false, error: "ผู้ใช้นี้เปิดใช้งานอยู่แล้ว" };
    }

    const reactivated = await setUnifiedUserActiveState({
      userId: id,
      active: true,
      workspace: "supthavee",
      actorUserId: gate.admin.userId ?? null,
      actorName: "admin",
      targetName: String(profile.email ?? id),
    });
    if (!reactivated.success) {
      return { success: false, error: reactivated.error ?? "เปิดใช้งานผู้ใช้ไม่สำเร็จ" };
    }

    revalidatePath(USERS_PATH);

    return { success: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "เปิดใช้งานผู้ใช้ไม่สำเร็จ";
    return { success: false, error: message };
  }
}

/**
 * Update User Profile (ITGC / SoD):
 * - Auth Guard: session user.id ต้องมี role_code = admin มิฉะนั้นคืน `Unauthorized`
 * - Update user_profiles ผ่าน supabaseAdmin (Service Role / Bypass RLS)
 * - Insert audit_logs (old_data / new_data) ผ่าน supabaseAdmin เสมอ
 */
export async function updateUserProfile(
  userId: string,
  input: UpdateUserProfileInput,
): Promise<UpdateUserProfileResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const gate = await assertAdminActor(supabaseAdmin);
    if (!gate.ok) {
      return { success: false, error: gate.error };
    }

    const id = String(userId ?? "").trim();
    if (!id) {
      return { success: false, error: "ไม่พบรหัสผู้ใช้ (userId)" };
    }

    const abacFields = normalizeAbacInput({
      data_access_scope: input.data_access_scope,
      approval_limit: input.approval_limit,
    });
    if (abacFields.error) {
      return { success: false, error: abacFields.error };
    }

    const { data: existing, error: lookupError } = await supabaseAdmin
      .from("user_profiles")
      .select(
        "id, email, full_name, role_code, is_active, data_access_scope, approval_limit",
      )
      .eq("id", id)
      .maybeSingle();

    if (lookupError) {
      return { success: false, error: lookupError.message };
    }
    if (!existing) {
      return { success: false, error: "ไม่พบผู้ใช้ใน user_profiles" };
    }

    const currentRole = String(existing.role_code ?? "").trim().toLowerCase();
    const requestedRole = String(input.role_code ?? existing.role_code ?? "")
      .trim()
      .toLowerCase();
    const nextRole = requestedRole || currentRole;

    if (!nextRole) {
      return { success: false, error: "กรุณาเลือกสิทธิ์ (Role)" };
    }

    if (nextRole !== currentRole) {
      if (gate.actorId === id && nextRole !== "admin") {
        return {
          success: false,
          error: "ไม่สามารถลดสิทธิ์ Admin ของบัญชีตนเองได้",
        };
      }

      const { data: roleRow, error: roleError } = await supabaseAdmin
        .from("app_roles")
        .select("role_code")
        .eq("role_code", nextRole)
        .maybeSingle();

      if (roleError) {
        return { success: false, error: roleError.message };
      }
      if (!roleRow) {
        return {
          success: false,
          error: `ไม่พบสิทธิ์ "${nextRole}" ในตาราง app_roles`,
        };
      }
    }

    const oldData = toProfileAuditPayload(existing as ProfileAuditSnapshot);
    const nextScope = abacFields.data_access_scope;
    const nextLimit = abacFields.approval_limit;
    const nextName = String(input.full_name ?? "").trim() || String(existing.full_name ?? "");

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateError } = await supabaseAdmin
      .from("user_profiles")
      .update({
        full_name: nextName,
        role_code: nextRole,
        data_access_scope: nextScope,
        approval_limit: nextLimit,
        updated_at: nowIso,
      })
      .eq("id", id)
      .select(
        "id, email, full_name, role_code, is_active, data_access_scope, approval_limit",
      )
      .maybeSingle();

    if (updateError || !updated) {
      return {
        success: false,
        error: updateError?.message ?? "บันทึกโปรไฟล์ผู้ใช้ไม่สำเร็จ",
      };
    }

    const newData = toProfileAuditPayload(updated as ProfileAuditSnapshot);

    const audit = await logAuditTrail(
      "user_profiles",
      id,
      "UPDATE",
      oldData,
      newData,
    );

    if (!audit.success) {
      return {
        success: false,
        error: `อัปเดต user_profiles สำเร็จ แต่บันทึก audit_logs ไม่สำเร็จ: ${audit.error}`,
      };
    }

    const grantPatch: Record<string, unknown> = {};
    if (input.nickname !== undefined) grantPatch.staff_nickname = String(input.nickname ?? "").trim() || null;
    if (input.first_name_en !== undefined) grantPatch.first_name_en = String(input.first_name_en ?? "").trim() || null;
    if (input.last_name_en !== undefined) grantPatch.last_name_en = String(input.last_name_en ?? "").trim() || null;
    if (input.can_view_cost_price !== undefined) grantPatch.can_view_cost_price = input.can_view_cost_price === true;
    if (input.default_landing_path !== undefined) {
      grantPatch.default_landing_path = String(input.default_landing_path ?? "").trim() || null;
    }
    if (Object.keys(grantPatch).length > 0) {
      const existingGrant = await schemaAdmin()
        .schema("holding")
        .from("user_workspace_grants")
        .select("user_id")
        .eq("user_id", id)
        .maybeSingle();
      if (existingGrant.data) {
        let saved = await schemaAdmin().schema("holding").from("user_workspace_grants").update(grantPatch).eq("user_id", id);
        if (saved.error && /default_landing_path/i.test(saved.error.message ?? "")) {
          delete grantPatch.default_landing_path;
          saved = await schemaAdmin().schema("holding").from("user_workspace_grants").update(grantPatch).eq("user_id", id);
        }
        if (saved.error) return { success: false, error: saved.error.message ?? "บันทึกสิทธิ์แยกธุรกิจไม่สำเร็จ" };
      } else {
        const inserted = await schemaAdmin().schema("holding").from("user_workspace_grants").insert({
          user_id: id,
          is_super_admin: false,
          primary_workspace: "supthavee",
          workspace_role: nextRole === "hr" || nextRole === "supthavee_hr" ? "SUPTHAVEE_HR" : "SUPTHAVEE_STAFF",
          allowed_workspaces: ["supthavee"],
          allowed_branch_codes: [],
          is_active: true,
          ...grantPatch,
        });
        if (inserted.error) {
          return { success: false, error: inserted.error.message ?? "สร้างสิทธิ์แยกธุรกิจไม่สำเร็จ" };
        }
      }
    }

    if (input.linked_employee_id !== undefined) {
      await linkEmployeeToUser(id, String(input.linked_employee_id ?? "").trim() || null);
    }

    await persistSupthaveeEmployeeKyc({
      userId: id,
      fullName: nextName,
      nickname: input.nickname,
      linkedEmployeeId: input.linked_employee_id !== undefined
        ? String(input.linked_employee_id ?? "").trim() || null
        : null,
      citizenId: input.citizen_id,
      titleTh: input.title_th,
      birthDate: input.birth_date,
      idCardExpiryDate: input.id_card_expiry_date,
      isLifetimeIdCard: input.is_lifetime_id_card,
      address: input.address,
      phone: input.phone,
      stagedIdCardStoragePath: input.staged_id_card_storage_path,
      autoCreateIfUnlinked: input.auto_create_employee_if_unlinked,
    });

    revalidatePath(USERS_PATH);
    return { success: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "บันทึกโปรไฟล์ผู้ใช้ไม่สำเร็จ";
    return { success: false, error: message };
  }
}

/**
 * @deprecated ใช้ {@link updateUserProfile} — คงไว้เพื่อความเข้ากันได้ของฟอร์มเดิม
 */
export async function updateUserAbacSettings(
  userId: string,
  abac: UserAbacInput,
): Promise<UpdateUserAbacResult> {
  return updateUserProfile(userId, abac);
}

export async function unlockSupthaveeUserPinLockAction(
  userId: string,
): Promise<{ success: boolean; error?: string }> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return { success: false, error: desk.error };
  const id = String(userId ?? "").trim();
  if (!id) return { success: false, error: "ไม่พบรหัสผู้ใช้ (userId)" };
  const unlocked = await unlockUnifiedUserPinLock({
    userId: id,
    workspace: "supthavee",
    actorUserId: desk.ctx?.userId ?? null,
    actorName: desk.ctx?.displayActorName || "admin",
    targetName: id,
  });
  if (!unlocked.success) return unlocked;
  revalidatePath(USERS_PATH);
  return { success: true };
}

async function findSupthaveeEmployeeForKyc(target: { userId?: string; employeeId?: string }): Promise<Record<string, unknown> | null> {
  const employees = employeesAdmin();
  const employeeId = String(target.employeeId ?? "").trim();
  const userId = String(target.userId ?? "").trim();
  const columns =
    "id, emp_code, full_name, user_id, citizen_id, title_th, birth_date, address, phone, id_card_expiry_date, is_lifetime_id_card, id_card_storage_path, id_card_attachment_url";
  if (employeeId) {
    const found = await employees.from("mst_employees").select(columns).eq("id", employeeId).maybeSingle();
    if (!found.error && found.data) return found.data as Record<string, unknown>;
    const fallback = await employees
      .from("mst_employees")
      .select("id, emp_code, full_name, citizen_id, birth_date, address, id_card_attachment_url")
      .eq("id", employeeId)
      .maybeSingle();
    return (fallback.data as Record<string, unknown> | null) ?? null;
  }
  if (!userId) return null;
  const found = await employees.from("mst_employees").select(columns).eq("user_id", userId).maybeSingle();
  if (!found.error && found.data) return found.data as Record<string, unknown>;
  return null;
}

export async function scanAndStageSupthaveeIdCardAction(
  jpegDataUrl: string,
  ownerHint?: string,
): Promise<{
  success: boolean;
  storagePath?: string;
  ocr?: UnifiedKycIdCardOcrResult;
  matchedEmployeeId?: string | null;
  error?: string;
}> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return { success: false, error: desk.error };
  try {
    const parsed = parseJpegOrImageBase64(jpegDataUrl);
    const uploaded = await uploadUnifiedHrKycDoc({
      workspace: "supthavee",
      ownerToken: String(ownerHint ?? "").trim() || "staged",
      kind: "idcard",
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      ext: parsed.ext,
      actorUserId: desk.ctx?.userId ?? null,
      actorName: desk.ctx?.displayActorName || "admin",
      targetName: String(ownerHint ?? "").trim() || "staged",
    });
    if (!uploaded.storagePath) return { success: false, error: uploaded.error ?? "เก็บรูปบัตรไม่สำเร็จ" };
    const ocr = await scanUnifiedThaiIdCardOcr(jpegDataUrl);
    let matchedEmployeeId: string | null = null;
    if (ocr.national_id.length === 13) {
      const listed = await employeesAdmin()
        .from("mst_employees")
        .select("id, citizen_id, user_id")
        .order("emp_code", { ascending: true });
      const rows = Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : [];
      const match = rows.find((row) => String(row.citizen_id ?? "").replace(/\D/g, "") === ocr.national_id);
      matchedEmployeeId = match ? String(match.id ?? "") || null : null;
    }
    return { success: true, storagePath: uploaded.storagePath, ocr, matchedEmployeeId };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "สแกนบัตรประชาชนไม่สำเร็จ" };
  }
}

export async function getSupthaveeUserKycDetailAction(userId: string): Promise<{
  success: boolean;
  data?: {
    employeeId: string | null;
    empCode: string | null;
    citizenId: string;
    titleTh: string;
    birthDate: string;
    idCardExpiryDate: string;
    isLifetimeIdCard: boolean;
    address: string;
    phone: string;
    hasIdCardImage: boolean;
  };
  error?: string;
}> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return { success: false, error: desk.error };
  const id = String(userId ?? "").trim();
  if (!id) return { success: false, error: "ไม่พบรหัสผู้ใช้" };
  const row = await findSupthaveeEmployeeForKyc({ userId: id });
  return {
    success: true,
    data: {
      employeeId: row ? String(row.id ?? "") || null : null,
      empCode: row ? String(row.emp_code ?? "") || null : null,
      citizenId: row ? String(row.citizen_id ?? "").replace(/\D/g, "") : "",
      titleTh: row ? String(row.title_th ?? "") : "",
      birthDate: row ? dateOrNull(row.birth_date) ?? "" : "",
      idCardExpiryDate: row ? dateOrNull(row.id_card_expiry_date) ?? "" : "",
      isLifetimeIdCard: row?.is_lifetime_id_card === true,
      address: row ? String(row.address ?? "") : "",
      phone: row ? String(row.phone ?? "") : "",
      hasIdCardImage: row ? employeeHasIdCardImage(row) : false,
    },
  };
}

export async function openSupthaveeEmployeeIdCardPreviewAction(target: {
  userId?: string;
  employeeId?: string;
}): Promise<{ success: boolean; preview?: HrKycVaultPreview; error?: string }> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return { success: false, error: desk.error };
  const row = await findSupthaveeEmployeeForKyc(target);
  if (!row) return { success: false, error: "ไม่พบทะเบียนพนักงานที่ผูกกับบัญชีนี้" };
  const resolved = await resolveUnifiedHrKycDocSignedUrl([
    { preferredBucket: "hr_private_docs", pathOrUrl: String(row.id_card_storage_path ?? "") },
    { preferredBucket: "document_attachments", pathOrUrl: String(row.id_card_attachment_url ?? "") },
  ]);
  if (!resolved.signedUrl) return { success: false, error: resolved.error ?? "ยังไม่มีรูปบัตรประชาชน" };
  const openedAtLabel = new Date().toLocaleString("th-TH");
  await logUnifiedIamHrAudit({
    workspace: "supthavee",
    actionType: "VIEW_ID_CARD",
    actorUserId: desk.ctx?.userId ?? null,
    actorName: desk.ctx?.displayActorName || "admin",
    targetName: String(row.full_name ?? ""),
    details: { employeeId: row.id, bucket: resolved.bucket, path: resolved.path },
  });
  return {
    success: true,
    preview: {
      url: resolved.signedUrl,
      kind: "idcard",
      subjectName: String(row.full_name ?? ""),
      legalEntityNameTh: legalEntityNameThForWorkspace("supthavee"),
      defaultWatermarkText: defaultKycWatermarkForWorkspace("supthavee"),
      viewerName: desk.ctx?.displayActorName || "admin",
      openedAtLabel,
    },
  };
}

export async function rescanStoredSupthaveeIdCardAction(target: {
  userId?: string;
  employeeId?: string;
}): Promise<{ success: boolean; ocr?: UnifiedKycIdCardOcrResult; error?: string }> {
  const desk = await assertSupthaveeUserDesk();
  if (!desk.ok) return { success: false, error: desk.error };
  const row = await findSupthaveeEmployeeForKyc(target);
  if (!row) return { success: false, error: "ไม่พบทะเบียนพนักงานที่ผูกกับบัญชีนี้" };
  const downloaded = await downloadUnifiedHrKycDocBuffer([
    { preferredBucket: "hr_private_docs", pathOrUrl: String(row.id_card_storage_path ?? "") },
    { preferredBucket: "document_attachments", pathOrUrl: String(row.id_card_attachment_url ?? "") },
  ]);
  if (!downloaded.buffer) return { success: false, error: downloaded.error ?? "อ่านรูปบัตรเดิมไม่สำเร็จ" };
  try {
    const ocr = await scanUnifiedThaiIdCardFromBuffer(downloaded.buffer, downloaded.mimeType);
    return { success: true, ocr };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "อ่านค่าจากรูปบัตรเดิมไม่สำเร็จ" };
  }
}
