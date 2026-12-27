"use server";

/**
 * Phase 10 / 34.98 — Role Permission Matrix Server Actions.
 * Zero Client-Side Fetching: supabaseAdmin (Service Role) only.
 */

import { revalidatePath } from "next/cache";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getCurrentAuthUser } from "@/lib/auth/current-user";
import {
  isAdminRoleCode,
  normalizeAccessibleModules,
  parseAccessibleModules,
} from "@/lib/auth/module-access";
import { logAuditTrail } from "@/lib/supabase/auditService";
import type { Database, Json } from "@/src/types/supabase";
import type {
  AccessibleModules,
  GetRolePermissionsResult,
  RolePermissionRow,
  UpdateRolePermissionsResult,
} from "@/types/rbac";

type AdminClient = SupabaseClient<Database>;

const UNAUTHORIZED = "Unauthorized";
const USERS_PATH = "/settings/users";
const ROLE_CODE_PATTERN = /^[a-z][a-z0-9_]*$/;

type LooseResult = { data: unknown; error: { message?: string } | null };

type LooseQuery = PromiseLike<LooseResult> & {
  select: (columns: string) => LooseQuery;
  insert: (row: Record<string, unknown>) => LooseQuery;
  update: (row: Record<string, unknown>) => LooseQuery;
  eq: (column: string, value: string) => LooseQuery;
  order: (column: string, options?: { ascending?: boolean }) => LooseQuery;
  maybeSingle: () => Promise<LooseResult>;
};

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

function rolesTable(supabaseAdmin: AdminClient): LooseQuery {
  return (supabaseAdmin as unknown as { from: (table: string) => LooseQuery }).from("app_roles");
}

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
  if (!isAdminRoleCode(profile.role_code)) {
    return { ok: false, error: UNAUTHORIZED };
  }

  return { ok: true, actorId: actor.userId };
}

function asRows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

function mapRoleRow(row: Record<string, unknown>): RolePermissionRow {
  const roleCode = String(row.role_code ?? "");
  const parsed = parseAccessibleModules(row.accessible_modules, roleCode);
  const landing =
    (typeof row.default_landing_path === "string" && row.default_landing_path.trim()) ||
    parsed.default_landing_path ||
    null;
  return {
    role_code: roleCode,
    role_name_th: String(row.role_name_th ?? roleCode),
    description: row.description == null ? null : String(row.description),
    accessible_modules: {
      ...parsed,
      default_landing_path: landing,
    },
    default_landing_path: landing,
    sort_order: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 100,
    is_system_builtin: row.is_system_builtin === true,
  };
}

function sortRoles(rows: RolePermissionRow[]): RolePermissionRow[] {
  return [...rows].sort((left, right) => {
    const order = (left.sort_order ?? 100) - (right.sort_order ?? 100);
    if (order !== 0) return order;
    return left.role_name_th.localeCompare(right.role_name_th, "th");
  });
}

function persistPayload(modules: AccessibleModules): Record<string, unknown> {
  return {
    sales: modules.sales === true,
    purchases: modules.purchases === true,
    inventory: modules.inventory === true,
    finance: modules.finance === true,
    settings: modules.settings === true,
    production: modules.production === true,
    sub_modules: modules.sub_modules ?? {},
    guardrails: modules.guardrails ?? {},
    default_landing_path: modules.default_landing_path ?? null,
  };
}

/**
 * ดึง Permission Matrix จาก `app_roles.accessible_modules`.
 */
export async function getRolePermissions(): Promise<GetRolePermissionsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const gate = await assertAdminActor(supabaseAdmin);
    if (!gate.ok) {
      return { success: false, error: gate.error, data: [] };
    }

    const full = await rolesTable(supabaseAdmin)
      .select(
        "role_code, role_name_th, description, accessible_modules, default_landing_path, sort_order, is_system_builtin",
      )
      .order("sort_order", { ascending: true });

    if (!full.error) {
      return { success: true, data: sortRoles(asRows(full.data).map(mapRoleRow)) };
    }

    const fallback = await supabaseAdmin
      .from("app_roles")
      .select("role_code, role_name_th, description, accessible_modules")
      .order("role_name_th", { ascending: true });

    if (fallback.error) {
      return { success: false, error: fallback.error.message, data: [] };
    }

    return {
      success: true,
      data: sortRoles((fallback.data ?? []).map((row) => mapRoleRow(row as Record<string, unknown>))),
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "ดึงสิทธิ์ระดับบทบาทไม่สำเร็จ";
    return { success: false, error: message, data: [] };
  }
}

/**
 * อัปเดต `app_roles.accessible_modules` (JSONB) — Admin only.
 */
export async function updateRoleAccessibleModules(
  roleCode: string,
  modules: AccessibleModules,
): Promise<UpdateRolePermissionsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const gate = await assertAdminActor(supabaseAdmin);
    if (!gate.ok) {
      return { success: false, error: gate.error };
    }

    const code = String(roleCode ?? "").trim();
    if (!code) {
      return { success: false, error: "ไม่พบรหัสบทบาท (role_code)" };
    }
    if (isAdminRoleCode(code)) {
      return { success: false, error: "ห้ามแก้สิทธิ์ของบทบาท admin" };
    }

    const lookup = await rolesTable(supabaseAdmin)
      .select("role_code, role_name_th, accessible_modules, default_landing_path")
      .eq("role_code", code)
      .maybeSingle();

    const existing = (lookup.data ?? null) as Record<string, unknown> | null;
    if (lookup.error || !existing) {
      const legacy = await supabaseAdmin
        .from("app_roles")
        .select("role_code, role_name_th, accessible_modules")
        .eq("role_code", code)
        .maybeSingle();
      if (legacy.error) return { success: false, error: legacy.error.message };
      if (!legacy.data) {
        return { success: false, error: `ไม่พบบทบาท "${code}" ใน app_roles` };
      }
      return persistRoleModules(supabaseAdmin, {
        role_code: legacy.data.role_code,
        role_name_th: legacy.data.role_name_th,
        accessible_modules: legacy.data.accessible_modules,
        default_landing_path: null,
      }, modules);
    }

    return persistRoleModules(supabaseAdmin, existing, modules);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "บันทึกสิทธิ์บทบาทไม่สำเร็จ";
    return { success: false, error: message };
  }
}

async function persistRoleModules(
  supabaseAdmin: AdminClient,
  existing: Record<string, unknown>,
  modules: AccessibleModules,
): Promise<UpdateRolePermissionsResult> {
  const roleCode = String(existing.role_code ?? "");
  const oldModules = parseAccessibleModules(existing.accessible_modules, roleCode);
  const nextModules = normalizeAccessibleModules(modules, roleCode);
  const landing =
    typeof modules.default_landing_path === "string" && modules.default_landing_path.trim()
      ? modules.default_landing_path.trim()
      : nextModules.default_landing_path ?? null;
  nextModules.default_landing_path = landing;

  const payload = persistPayload(nextModules);
  const withColumn = await rolesTable(supabaseAdmin)
    .update({
      accessible_modules: payload,
      default_landing_path: landing,
    })
    .eq("role_code", roleCode);

  if (withColumn.error) {
    const fallback = await supabaseAdmin
      .from("app_roles")
      .update({
        accessible_modules: payload as Json,
      })
      .eq("role_code", roleCode);
    if (fallback.error) {
      return {
        success: false,
        error: fallback.error.message ?? "บันทึกสิทธิ์บทบาทไม่สำเร็จ",
      };
    }
  }

  const audit = await logAuditTrail(
    "app_roles",
    roleCode,
    "UPDATE",
    {
      role_code: roleCode,
      role_name_th: existing.role_name_th,
      accessible_modules: oldModules,
    },
    {
      role_code: roleCode,
      role_name_th: existing.role_name_th,
      accessible_modules: nextModules,
    },
  );

  if (!audit.success) {
    return {
      success: false,
      error: `อัปเดต app_roles สำเร็จ แต่บันทึก audit_logs ไม่สำเร็จ: ${audit.error}`,
    };
  }

  revalidatePath("/", "layout");
  revalidatePath(USERS_PATH);
  return { success: true };
}

export async function upsertSupthaveeRolePermissionAction(input: {
  roleCode: string;
  roleNameTh: string;
  description?: string | null;
  defaultLandingPath?: string | null;
  modules: AccessibleModules;
}): Promise<UpdateRolePermissionsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const gate = await assertAdminActor(supabaseAdmin);
    if (!gate.ok) {
      return { success: false, error: gate.error };
    }

    const roleCode = String(input.roleCode ?? "").trim().toLowerCase();
    const roleNameTh = String(input.roleNameTh ?? "").trim();
    if (!ROLE_CODE_PATTERN.test(roleCode)) {
      return { success: false, error: "รหัสบทบาทต้องเป็นภาษาอังกฤษตัวพิมพ์เล็ก a-z0-9_" };
    }
    if (roleCode.startsWith("fnb_")) {
      return { success: false, error: "ห้ามสร้างหรือแก้บทบาทร้านน้ำจากหน้านี้" };
    }
    if (isAdminRoleCode(roleCode)) {
      return { success: false, error: "ห้ามแก้สิทธิ์ของบทบาท admin" };
    }
    if (!roleNameTh) {
      return { success: false, error: "กรุณาระบุชื่อบทบาทภาษาไทย" };
    }

    const nextModules = normalizeAccessibleModules(
      {
        ...input.modules,
        default_landing_path: input.defaultLandingPath ?? input.modules.default_landing_path ?? null,
      },
      roleCode,
    );
    const landing =
      String(input.defaultLandingPath ?? nextModules.default_landing_path ?? "").trim() || null;
    nextModules.default_landing_path = landing;
    const payload = persistPayload(nextModules);

    const existing = await rolesTable(supabaseAdmin)
      .select("role_code, role_name_th, description, accessible_modules")
      .eq("role_code", roleCode)
      .maybeSingle();
    const current = (existing.data ?? null) as Record<string, unknown> | null;

    if (current) {
      const updated = await rolesTable(supabaseAdmin)
        .update({
          role_name_th: roleNameTh,
          description: input.description ?? null,
          accessible_modules: payload,
          default_landing_path: landing,
        })
        .eq("role_code", roleCode);
      if (updated.error) {
        const fallback = await supabaseAdmin
          .from("app_roles")
          .update({
            role_name_th: roleNameTh,
            description: input.description ?? null,
            accessible_modules: payload as Json,
          })
          .eq("role_code", roleCode);
        if (fallback.error) {
          return { success: false, error: fallback.error.message };
        }
      }
    } else {
      const inserted = await rolesTable(supabaseAdmin).insert({
        role_code: roleCode,
        role_name_th: roleNameTh,
        description: input.description ?? null,
        accessible_modules: payload,
        default_landing_path: landing,
        sort_order: 200,
        is_system_builtin: false,
      });
      if (inserted.error) {
        const fallback = await supabaseAdmin.from("app_roles").insert({
          role_code: roleCode,
          role_name_th: roleNameTh,
          description: input.description ?? null,
          accessible_modules: payload as Json,
        });
        if (fallback.error) {
          return { success: false, error: fallback.error.message };
        }
      }
    }

    const audit = await logAuditTrail(
      "app_roles",
      roleCode,
      current ? "UPDATE" : "INSERT",
      current,
      {
        role_code: roleCode,
        role_name_th: roleNameTh,
        description: input.description ?? null,
        accessible_modules: nextModules,
        default_landing_path: landing,
      },
    );
    if (!audit.success) {
      return {
        success: false,
        error: `บันทึกบทบาทสำเร็จ แต่บันทึก audit_logs ไม่สำเร็จ: ${audit.error}`,
      };
    }

    revalidatePath("/", "layout");
    revalidatePath(USERS_PATH);
    return { success: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "บันทึกสิทธิ์บทบาทไม่สำเร็จ";
    return { success: false, error: message };
  }
}
