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
import type { Database } from "@/src/types/supabase";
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

    const usernameRpc = await (supabaseAdmin as unknown as {
      schema: (name: "holding") => {
        rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
      };
    }).schema("holding").rpc("generate_unique_username", { p_first_en: firstEn, p_last_en: lastEn });
    const username = String(usernameRpc.data ?? "").trim().toLowerCase();
    if (!username) {
      return { success: false, error: usernameRpc.error?.message ?? "สร้างชื่อผู้ใช้ไม่สำเร็จ" };
    }
    const loginEmail = normalizedEmail || `${username}@supthavee.local`;

    const { data: existingProfile } = await supabaseAdmin
      .from("user_profiles")
      .select("id")
      .eq("email", loginEmail)
      .maybeSingle();

    if (existingProfile) {
      return {
        success: false,
        error: `อีเมล ${loginEmail} มีในระบบแล้ว`,
      };
    }

    const { data: created, error: createError } =
      await supabaseAdmin.auth.admin.createUser({
        email: loginEmail,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: name,
          role: normalizedRole,
          role_code: normalizedRole,
        },
        app_metadata: {
          role: normalizedRole,
        },
      });

    if (createError || !created.user?.id) {
      return {
        success: false,
        error:
          createError?.message ??
          "สร้างผู้ใช้งานผ่าน Auth ไม่สำเร็จ (createUser)",
      };
    }

    const userId = created.user.id;

    const { error: profileError } = await supabaseAdmin
      .from("user_profiles")
      .insert({
        id: userId,
        email: loginEmail,
        full_name: name,
        role_code: normalizedRole,
        is_active: true,
        pin_code: password,
        data_access_scope: abacFields.data_access_scope,
        approval_limit: abacFields.approval_limit,
        updated_at: new Date().toISOString(),
      });

    if (profileError) {
      await supabaseAdmin.auth.admin.deleteUser(userId);
      return {
        success: false,
        error: `สร้าง Auth สำเร็จ แต่บันทึก user_profiles ไม่สำเร็จ: ${profileError.message}`,
      };
    }

    const workspaceRole = normalizedRole === "hr" || normalizedRole === "supthavee_hr" ? "SUPTHAVEE_HR" : "SUPTHAVEE_STAFF";
    const grantPayload: Record<string, unknown> = {
      user_id: userId,
      is_super_admin: false,
      primary_workspace: "supthavee",
      workspace_role: workspaceRole,
      allowed_workspaces: ["supthavee"],
      allowed_branch_codes: [],
      username,
      first_name_en: firstEn,
      last_name_en: lastEn,
      staff_nickname: String(identity?.nickname ?? "").trim() || null,
      must_change_pin: true,
      can_view_fnb_reports: false,
      can_view_cost_price: identity?.canViewCostPrice === true,
      default_landing_path: String(identity?.defaultLandingPath ?? "").trim() || null,
      is_active: true,
    };
    let grant = await schemaAdmin().schema("holding").from("user_workspace_grants").insert(grantPayload);
    if (grant.error && /default_landing_path|staff_nickname/i.test(grant.error.message ?? "")) {
      delete grantPayload.default_landing_path;
      grant = await schemaAdmin().schema("holding").from("user_workspace_grants").insert(grantPayload);
    }
    if (grant.error) {
      await supabaseAdmin.from("user_profiles").delete().eq("id", userId);
      await supabaseAdmin.auth.admin.deleteUser(userId);
      return { success: false, error: `บันทึกสิทธิ์แยกธุรกิจไม่สำเร็จ: ${grant.error.message}` };
    }

    const linkedEmployeeId = String(identity?.linkedEmployeeId ?? "").trim();
    if (linkedEmployeeId) {
      await linkEmployeeToUser(userId, linkedEmployeeId);
    }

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
  const rpc = await (createSupabaseAdminClient() as unknown as {
    schema: (name: "holding") => {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
    };
  }).schema("holding").rpc("generate_unique_username", { p_first_en: firstNameEn, p_last_en: lastNameEn });
  return String(rpc.data ?? "").trim().toLowerCase();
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
    } satisfies SupthaveeUserGrantMeta];
  }));
}

async function listEmployeeRows(): Promise<SupthaveeEmployeeLinkOption[]> {
  const withUser = await employeesAdmin()
    .from("mst_employees")
    .select("id, emp_code, full_name, nickname, position_title, department_type, is_active, user_id")
    .order("emp_code", { ascending: true });
  const listed = withUser.error
    ? await employeesAdmin()
        .from("mst_employees")
        .select("id, emp_code, full_name, nickname, position_title, department_type, is_active")
        .order("emp_code", { ascending: true })
    : withUser;
  const rows = Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : [];
  return rows.map((row) => ({
    id: String(row.id ?? ""),
    emp_code: String(row.emp_code ?? ""),
    full_name: String(row.full_name ?? ""),
    nickname: String(row.nickname ?? "").trim() || null,
    position_title: String(row.position_title ?? ""),
    department_type: String(row.department_type ?? ""),
    is_active: row.is_active !== false,
    linked_user_id: row.user_id ? String(row.user_id) : null,
  }));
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
  const admin = createSupabaseAdminClient();
  const auth = await admin.auth.admin.updateUserById(id, { password: "555555", email_confirm: true });
  if (auth.error) return { success: false, error: auth.error.message };
  const profile = await admin.from("user_profiles").update({ pin_code: "555555", updated_at: new Date().toISOString() }).eq("id", id);
  if (profile.error) return { success: false, error: profile.error.message };
  await schemaAdmin().schema("holding").from("user_workspace_grants").update({ must_change_pin: true, pin_changed_at: null }).eq("user_id", id);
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

    // (A) Soft deactivate profile — schema ใช้ is_active (เทียบเท่า status = inactive)
    const { error: profileUpdateError } = await supabaseAdmin
      .from("user_profiles")
      .update({
        is_active: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    if (profileUpdateError) {
      return {
        success: false,
        error:
          profileUpdateError.message ??
          "อัปเดตสถานะ user_profiles เป็น Inactive ไม่สำเร็จ",
      };
    }

    await schemaAdmin()
      .schema("holding")
      .from("user_workspace_grants")
      .update({
        is_active: false,
        deactivated_at: new Date().toISOString(),
        deactivation_reason: "ระงับสิทธิ์ทันที",
      })
      .eq("user_id", id);

    // (B) Ban at Auth layer — ~100 years
    const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(
      id,
      { ban_duration: "876000h" },
    );

    if (banError) {
      // Rollback profile if Auth ban fails
      await supabaseAdmin
        .from("user_profiles")
        .update({
          is_active: true,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id);
      await schemaAdmin()
        .schema("holding")
        .from("user_workspace_grants")
        .update({ is_active: true, deactivated_at: null, deactivation_reason: null })
        .eq("user_id", id);

      return {
        success: false,
        error:
          banError.message ??
          "ระงับสิทธิ์ใน Auth ไม่สำเร็จ — คืนสถานะ Active ในโปรไฟล์แล้ว",
      };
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

    // (A) Soft reactivate — schema ใช้ is_active (เทียบเท่า status = active)
    const { error: profileUpdateError } = await supabaseAdmin
      .from("user_profiles")
      .update({
        is_active: true,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    if (profileUpdateError) {
      return {
        success: false,
        error:
          profileUpdateError.message ??
          "อัปเดตสถานะ user_profiles เป็น Active ไม่สำเร็จ",
      };
    }

    await schemaAdmin()
      .schema("holding")
      .from("user_workspace_grants")
      .update({
        is_active: true,
        deactivated_at: null,
        deactivation_reason: null,
        failed_login_count: 0,
        locked_until: null,
      })
      .eq("user_id", id);

    // (B) Unban at Auth layer
    const { error: unbanError } = await supabaseAdmin.auth.admin.updateUserById(
      id,
      { ban_duration: "none" },
    );

    if (unbanError) {
      // Rollback profile if Auth unban fails
      await supabaseAdmin
        .from("user_profiles")
        .update({
          is_active: false,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id);

      return {
        success: false,
        error:
          unbanError.message ??
          "ปลดแบน Auth ไม่สำเร็จ — คืนสถานะ Inactive ในโปรไฟล์แล้ว",
      };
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
  const saved = await schemaAdmin()
    .schema("holding")
    .from("user_workspace_grants")
    .update({ failed_login_count: 0, locked_until: null })
    .eq("user_id", id);
  if (saved.error) return { success: false, error: saved.error.message ?? "ปลดล็อก PIN ไม่สำเร็จ" };
  revalidatePath(USERS_PATH);
  return { success: true };
}
