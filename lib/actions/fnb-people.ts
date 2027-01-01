"use server";

import { revalidatePath } from "next/cache";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { findFnbIdentityMatches, nextAvailableUsername } from "@/lib/fnb/employee-identity";
import { sanitizeStaffUsername, staffUsernameBase, stripEnglishHonorific } from "@/lib/fnb/thai-national-id";
import { enforceDueResignations } from "@/lib/fnb/due-resignations";
import { payrollAmounts, standardMonthlyShifts } from "@/lib/fnb/payroll-math";
import { computeDoubleShiftWindow } from "@/lib/fnb/wfm-calculator";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbPeopleAccess } from "@/lib/holding/workspace-access";
import { scanUnifiedThaiIdCardFromBuffer } from "@/lib/system/iam/kyc-ocr";
import {
  downloadUnifiedHrKycDocBuffer,
  logUnifiedIamHrAudit,
  resolveUnifiedHrKycDocSignedUrl,
  uploadUnifiedHrKycDoc,
} from "@/lib/system/iam/hr-kyc-vault";
import {
  generateUnifiedStaffUsername,
  provisionUnifiedErpUser,
  resetUnifiedUserPin,
  setUnifiedUserActiveState,
} from "@/lib/system/iam/user-lifecycle";
import { createClient } from "@/lib/supabase/server-admin";
import type { HrKycVaultPreview, UnifiedKycIdCardOcrResult } from "@/types/iam-kyc";
import {
  defaultKycWatermarkForWorkspace,
  legalEntityNameThForWorkspace,
} from "@/types/iam-kyc";
import type { UserAccessContext } from "@/types/holding";
import {
  fnbGuardrailPermissionsFrom,
  fnbModulePermissionsFrom,
  type FnbGuardrailPermissions,
  type FnbModulePermissions,
  type FnbRolePermissionRow,
} from "@/types/fnb";
import type { FnbEmployeeCard, FnbPayrollBundle, FnbPayrollDraftLine, FnbPeoplePayload } from "@/types/iam";

const PRIVATE_TIERS = new Set(["EXECUTIVE_CONFIDENTIAL", "INTERNAL_PRIVATE"]);
const JASMINE_CODE = "JASMINE_PLUS";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function brandsOf(ctx: UserAccessContext): Array<"LUCKY_CUP" | "CHATORN"> {
  if (ctx.isSuperAdmin) return ["LUCKY_CUP", "CHATORN"];
  const set = new Set<"LUCKY_CUP" | "CHATORN">();
  for (const brand of ctx.hrAllowedBrandCodes) set.add(brand);
  if (ctx.assignedBrandCode) set.add(ctx.assignedBrandCode);
  return [...set];
}

function canSeePrivatePay(ctx: UserAccessContext): boolean {
  return ctx.isSuperAdmin || ctx.hrCanViewExecPrivatePay;
}

function mapRole(row: Record<string, unknown>): FnbRolePermissionRow {
  return {
    roleCode: text(row.role_code),
    appRoleCode: text(row.app_role_code) || text(row.role_code).toLowerCase(),
    roleNameTh: text(row.role_name_th),
    description: text(row.description),
    isSystemBuiltin: row.is_system_builtin === true,
    isActive: row.is_active !== false,
    modulePermissions: fnbModulePermissionsFrom(row.module_permissions),
    guardrailPermissions: fnbGuardrailPermissionsFrom(row.guardrail_permissions),
    brandCode: text(row.brand_code),
  };
}

async function readFnbRoles(brandCode?: string): Promise<FnbRolePermissionRow[]> {
  const listed = await schemaAdmin().schema("fnb").from("role_permissions").select("role_code, app_role_code, role_name_th, description, is_system_builtin, is_active, module_permissions, guardrail_permissions, sort_order, brand_code").order("sort_order", { ascending: true });
  return (Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : []).map(mapRole).filter((row) => !brandCode || row.brandCode === brandCode);
}

type FnbRpc = {
  schema: (name: "fnb") => {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
  };
};

export async function listFnbRolePermissionsAction(): Promise<{ data: FnbRolePermissionRow[]; error: string | null }> {
  try {
    await requireFnbPeopleAccess();
    return { data: await readFnbRoles(), error: null };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { data: [], error: err instanceof Error ? err.message : "อ่านสิทธิ์บทบาทไม่สำเร็จ" };
  }
}

export async function upsertFnbRolePermissionAction(input: {
  roleCode: string;
  roleNameTh: string;
  description?: string;
  brandCode: "LUCKY_CUP" | "CHATORN";
  modulePermissions: FnbModulePermissions;
  guardrailPermissions: FnbGuardrailPermissions;
}): Promise<{ success: boolean; error?: string; roleCode?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    if (!ctx.isSuperAdmin) return { success: false, error: "เฉพาะผู้บริหารสูงสุด (Super Admin) เท่านั้นที่มีสิทธิ์แก้ไขตารางสิทธิ์ระดับบทบาท" };
    const modules = fnbModulePermissionsFrom(input.modulePermissions);
    const guards = fnbGuardrailPermissionsFrom(input.guardrailPermissions);
    const saved = await (createClient() as unknown as FnbRpc).schema("fnb").rpc("upsert_fnb_role_permission", {
      p_actor_user_id: ctx.userId,
      p_brand_code: input.brandCode,
      p_role_code: input.roleCode,
      p_role_name_th: input.roleNameTh,
      p_description: input.description ?? input.roleNameTh,
      p_module_permissions: modules,
      p_guardrail_permissions: guards,
    });
    if (saved.error) return { success: false, error: saved.error.message ?? "อัปเดตสิทธิ์บทบาทไม่สำเร็จ" };
    const body = saved.data as { ok?: boolean; error?: string; role_code?: string } | null;
    if (!body?.ok) return { success: false, error: body?.error ?? "อัปเดตสิทธิ์บทบาทไม่สำเร็จ" };
    revalidatePath("/fnb/people");
    return { success: true, roleCode: text(body.role_code) };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "อัปเดตสิทธิ์บทบาทไม่สำเร็จ" };
  }
}

async function audit(ctx: UserAccessContext, action: string, targetName: string, details: Record<string, unknown>) {
  await schemaAdmin().schema("holding").from("iam_hr_audit_logs").insert({
    workspace_key: "fnb",
    action_type: action,
    actor_user_id: ctx.userId,
    actor_name: ctx.displayActorName,
    target_name: targetName,
    details_json: details,
  });
}

async function jasmineId(): Promise<string | null> {
  const listed = await schemaAdmin().schema("holding").from("legal_entities").select("id, entity_code").eq("entity_code", JASMINE_CODE).maybeSingle();
  return text((listed.data as { id?: string } | null)?.id) || null;
}

async function resolveEntityIdForBranchAndBrand(brand: "LUCKY_CUP" | "CHATORN", primaryBranchCode?: string): Promise<string | null> {
  if (primaryBranchCode) {
    const branch = await schemaAdmin().schema("fnb").from("branches").select("legal_entity_id").eq("branch_code", primaryBranchCode).maybeSingle();
    const fromBranch = text((branch.data as { legal_entity_id?: string } | null)?.legal_entity_id);
    if (fromBranch) return fromBranch;
  }
  const listed = await schemaAdmin().schema("fnb").from("branches").select("legal_entity_id").eq("brand_code", brand).neq("branch_status", "INACTIVE").order("sort_order", { ascending: true }).limit(1);
  const first = (Array.isArray(listed.data) ? listed.data as { legal_entity_id?: string }[] : [])[0];
  const fromBrand = text(first?.legal_entity_id);
  if (fromBrand) return fromBrand;
  const entityCode = "JASMINE_PLUS";
  const entity = await schemaAdmin().schema("holding").from("legal_entities").select("id").eq("entity_code", entityCode).maybeSingle();
  const fromEntity = text((entity.data as { id?: string } | null)?.id);
  if (fromEntity) return fromEntity;
  return jasmineId();
}

async function usernameFor(first: string, last: string, exclude: string | null): Promise<string> {
  const generated = await generateUnifiedStaffUsername(first, last, exclude);
  return generated.username;
}

export async function getFnbPeoplePayloadAction(activeBrand?: string): Promise<{ data: FnbPeoplePayload | null; error: string | null }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    await enforceDueResignations();
    const allowed = brandsOf(ctx);
    const picked: "LUCKY_CUP" | "CHATORN" = (activeBrand === "CHATORN" || activeBrand === "LUCKY_CUP") && (ctx.isSuperAdmin || allowed.includes(activeBrand)) ? activeBrand : (allowed[0] ?? "LUCKY_CUP");
    const brands = allowed.length > 0 ? allowed : [picked];
    const branches = await schemaAdmin().schema("fnb").from("branches").select("branch_code, branch_name_th, brand_code, branch_status").neq("branch_status", "INACTIVE").order("sort_order", { ascending: true });
    const fullColumns = "id, emp_code, user_id, full_name_th, nickname, first_name_en, last_name_en, username, brand_code, primary_branch_code, allowed_branch_codes, hire_date, employment_type, compensation_tier, base_pay_rate, position_allowance, diligence_allowance_default, is_sso_enrolled, bank_account_no, bank_name, bank_account_name, has_system_login, employment_status, system_role, phone, email, registered_address, emergency_contact_name, emergency_contact_phone, emergency_contact_relation, national_id, citizen_id, line_user_id, line_display_name, id_card_vault_path, bank_book_vault_path, id_card_storage_path, bank_book_storage_path, is_bank_book_pending, scheduled_last_work_date, exit_uniform_returned, exit_handover_note, title_th, birth_date, id_card_expiry_date, is_lifetime_id_card";
    const basicColumns = "id, emp_code, user_id, full_name_th, nickname, first_name_en, last_name_en, username, brand_code, primary_branch_code, allowed_branch_codes, hire_date, employment_type, compensation_tier, base_pay_rate, position_allowance, diligence_allowance_default, is_sso_enrolled, bank_account_no, bank_name, bank_account_name, has_system_login, employment_status, system_role, phone, email, line_user_id";
    let employees = await schemaAdmin().schema("fnb").from("employees").select(fullColumns).eq("employment_status", "ACTIVE").order("emp_code", { ascending: true });
    if (employees.error) employees = await schemaAdmin().schema("fnb").from("employees").select(basicColumns).eq("employment_status", "ACTIVE").order("emp_code", { ascending: true });
    if (employees.error) return { data: null, error: employees.error.message || "อ่านทะเบียนพนักงานไม่สำเร็จ" };
    const employeeRows = Array.isArray(employees.data) ? employees.data as Record<string, unknown>[] : [];
    const userIds = employeeRows.map((row) => text(row.user_id)).filter(Boolean);
    const grants = userIds.length > 0
      ? await schemaAdmin().schema("holding").from("user_workspace_grants").select("user_id,workspace_role,hr_allowed_brand_codes").in("user_id", userIds).limit(500)
      : { data: [], error: null };
    const grantBrandsByUser = new Map<string, Array<"LUCKY_CUP" | "CHATORN">>();
    const grantRoleByUser = new Map<string, string>();
    for (const row of Array.isArray(grants.data) ? grants.data as Record<string, unknown>[] : []) {
      const userId = text(row.user_id);
      grantRoleByUser.set(userId, text(row.workspace_role));
      const brands = Array.isArray(row.hr_allowed_brand_codes) ? row.hr_allowed_brand_codes.map((item) => text(item)).filter((item): item is "LUCKY_CUP" | "CHATORN" => item === "LUCKY_CUP" || item === "CHATORN") : [];
      grantBrandsByUser.set(userId, brands);
    }
    const seePrivate = canSeePrivatePay(ctx);
    const cards: FnbEmployeeCard[] = employeeRows
      .filter((row) => text(row.brand_code) === picked || ((text(row.system_role) === "FNB_EXECUTIVE" || grantRoleByUser.get(text(row.user_id)) === "FNB_EXECUTIVE") && (grantBrandsByUser.get(text(row.user_id)) ?? []).includes(picked)))
      .filter((row) => seePrivate || !PRIVATE_TIERS.has(text(row.compensation_tier)) || text(row.user_id) === ctx.userId)
      .map((row) => {
        const hidePay = !seePrivate && (PRIVATE_TIERS.has(text(row.compensation_tier)) || text(row.user_id) === ctx.userId && PRIVATE_TIERS.has(text(row.compensation_tier)));
        const selfPrivate = !seePrivate && text(row.user_id) === ctx.userId && PRIVATE_TIERS.has(text(row.compensation_tier));
        return {
          id: text(row.id),
          empCode: text(row.emp_code),
          fullNameTh: text(row.full_name_th),
          nickname: text(row.nickname),
          firstNameEn: text(row.first_name_en),
          lastNameEn: text(row.last_name_en),
          username: text(row.username) || null,
          brandCode: text(row.brand_code),
          primaryBranchCode: text(row.primary_branch_code),
          allowedBranchCodes: Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((item) => text(item)) : [],
          hireDate: text(row.hire_date),
          employmentType: text(row.employment_type),
          compensationTier: selfPrivate ? "GENERAL_STAFF" : text(row.compensation_tier),
          basePayRate: hidePay ? null : num(row.base_pay_rate),
          positionAllowance: hidePay ? null : num(row.position_allowance),
          diligenceAllowance: hidePay ? null : num(row.diligence_allowance_default),
          isSsoEnrolled: row.is_sso_enrolled !== false,
          bankAccountNo: hidePay ? null : text(row.bank_account_no) || null,
          hasSystemLogin: row.has_system_login === true,
          userId: text(row.user_id) || null,
          employmentStatus: text(row.employment_status),
          hidePay,
          systemRole: text(row.system_role) || "FNB_STORE_STAFF",
          phone: text(row.phone),
          email: text(row.email),
          registeredAddress: text(row.registered_address),
          emergencyContactName: text(row.emergency_contact_name),
          emergencyContactPhone: text(row.emergency_contact_phone),
          emergencyContactRelation: text(row.emergency_contact_relation),
          nationalId: text(row.national_id) || text(row.citizen_id),
          lineUserId: text(row.line_user_id),
          lineDisplayName: text(row.line_display_name),
          bankName: hidePay ? "" : text(row.bank_name),
          bankAccountName: hidePay ? "" : text(row.bank_account_name),
          hasIdCard: Boolean(text(row.id_card_vault_path) || text(row.id_card_storage_path)),
          hasBankBook: Boolean(text(row.bank_book_vault_path) || text(row.bank_book_storage_path)),
          titleTh: text(row.title_th),
          birthDate: text(row.birth_date).slice(0, 10),
          idCardExpiryDate: text(row.id_card_expiry_date).slice(0, 10),
          isLifetimeIdCard: row.is_lifetime_id_card === true,
          bankBookPending: row.is_bank_book_pending === true,
          scheduledLastWorkDate: text(row.scheduled_last_work_date) || null,
          exitUniformReturned: row.exit_uniform_returned === true,
          exitHandoverNote: text(row.exit_handover_note),
          execAllowedBrands: grantBrandsByUser.get(text(row.user_id)) ?? (text(row.brand_code) === "CHATORN" || text(row.brand_code) === "LUCKY_CUP" ? [text(row.brand_code) as "LUCKY_CUP" | "CHATORN"] : []),
        };
      });
    const roles = (await readFnbRoles()).filter((row) => !row.brandCode || allowed.includes(row.brandCode as "LUCKY_CUP" | "CHATORN"));
    return {
      data: {
        activeBrand: picked,
        brands,
        branches: (Array.isArray(branches.data) ? branches.data as Record<string, unknown>[] : [])
          .filter((row) => brands.includes(text(row.brand_code) as "LUCKY_CUP" | "CHATORN"))
          .map((row) => ({ code: text(row.branch_code), name: text(row.branch_name_th), brand: text(row.brand_code), status: text(row.branch_status) })),
        employees: cards,
        canSetTier: seePrivate,
        canApprovePayroll: ctx.isSuperAdmin || ctx.fnbGuardrailPermissions.can_approve_financial_edits,
        canEditRolePermissions: ctx.isSuperAdmin,
        actorName: ctx.displayActorName,
        roles,
      },
      error: null,
    };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { data: null, error: err instanceof Error ? err.message : "โหลดทะเบียนพนักงานไม่สำเร็จ" };
  }
}

export async function previewFnbUsernameAction(firstNameEn: string, lastNameEn: string): Promise<string> {
  await requireFnbPeopleAccess();
  return usernameFor(firstNameEn, lastNameEn, null);
}

export async function saveFnbEmployeeAction(formData: FormData): Promise<{ success: boolean; error?: string; needsUsernameConfirm?: boolean; suggestedUsername?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    const brands = brandsOf(ctx);
    let brand = text(formData.get("brand_code"));
    if (brand !== "LUCKY_CUP" && brand !== "CHATORN") return { success: false, error: "เลือกแบรนด์ไม่ถูกต้อง" };
    if (!brands.includes(brand)) return { success: false, error: "ไม่มีสิทธิ์ข้ามแบรนด์ร้านน้ำ" };
    const fullName = text(formData.get("full_name_th"));
    const nickname = text(formData.get("nickname"));
    const first = stripEnglishHonorific(text(formData.get("first_name_en")));
    const last = stripEnglishHonorific(text(formData.get("last_name_en")));
    let primary = text(formData.get("primary_branch_code"));
    const existingId = text(formData.get("id"));
    let existingUserId = "";
    let existingUsername = "";
    let existingBrand = "";
    if (existingId) {
      const prior = await schemaAdmin().schema("fnb").from("employees").select("id, user_id, username, brand_code, primary_branch_code, system_role").eq("id", existingId).maybeSingle();
      const priorRow = prior.data as { user_id?: string; username?: string; brand_code?: string; primary_branch_code?: string; system_role?: string } | null;
      existingUserId = text(priorRow?.user_id);
      existingUsername = sanitizeStaffUsername(text(priorRow?.username));
      existingBrand = text(priorRow?.brand_code);
      if ((text(priorRow?.system_role) === "FNB_EXECUTIVE" || text(formData.get("system_role")).toUpperCase() === "FNB_EXECUTIVE") && existingBrand && existingBrand !== brand) {
        brand = existingBrand;
        if (text(priorRow?.primary_branch_code)) primary = text(priorRow?.primary_branch_code);
      }
    }
    if (brand !== "LUCKY_CUP" && brand !== "CHATORN") return { success: false, error: "เลือกแบรนด์ไม่ถูกต้อง" };
    if (!fullName || !nickname || !first || !last || !primary) return { success: false, error: "กรอกชื่อ ชื่อเล่น ชื่ออังกฤษ และสาขาให้ครบ" };
    const branchRows = await schemaAdmin().schema("fnb").from("branches").select("branch_code").eq("brand_code", brand).neq("branch_status", "INACTIVE");
    const brandBranches = new Set((Array.isArray(branchRows.data) ? branchRows.data as Record<string, unknown>[] : []).map((row) => text(row.branch_code)));
    if (!brandBranches.has(primary)) return { success: false, error: "สาขาหลักที่เลือกไม่ตรงกับแบรนด์ กรุณาเลือกสาขาใหม่" };
    const allowed = formData.getAll("allowed_branch_codes").map((item) => text(item)).filter((code) => brandBranches.has(code));
    if (!allowed.includes(primary)) allowed.unshift(primary);
    const entityId = await resolveEntityIdForBranchAndBrand(brand, primary);
    if (!entityId) return { success: false, error: "ไม่พบข้อมูลนิติบุคคลของสาขาที่เลือก" };
    const nationalId = text(formData.get("national_id")).replace(/\D/g, "");
    const identity = await findFnbIdentityMatches({ brand, nationalId, fullNameTh: fullName, excludeEmployeeId: existingId || null });
    if (identity.same_brand_active) return { success: false, error: `เลขบัตรหรือชื่อนี้เป็นพนักงานที่ยังทำงานอยู่: ${identity.same_brand_active.full_name}` };
    if (!existingId && identity.same_brand_former) return { success: false, error: "พบประวัติลาออกในแบรนด์นี้ ให้ใช้ปุ่มเปิดกลับเข้าทำงานใหม่ ห้ามสร้างแถวใหม่" };
    const requestedUsername = sanitizeStaffUsername(text(formData.get("custom_username")));
    const keptUsername = sanitizeStaffUsername(text(formData.get("keep_username")));
    const linkedUserId = text(formData.get("user_id")) || existingUserId;
    let username = requestedUsername || keptUsername || staffUsernameBase(first, last);
    if (!username) username = sanitizeStaffUsername(await usernameFor(first, last, linkedUserId || null));
    if (!username || username.length < 3 || !/[a-z0-9]{2}/.test(username)) return { success: false, error: "ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร" };
    if (!existingId || username !== existingUsername) {
      const availability = await nextAvailableUsername(username, existingId || null, linkedUserId || null);
      if (availability.taken && formData.get("accept_username_suffix") !== "true") {
        return { success: false, error: "ชื่อผู้ใช้นี้ซ้ำกับพนักงานคนอื่น", needsUsernameConfirm: true, suggestedUsername: availability.suggested };
      }
      if (availability.taken) username = availability.suggested;
    }
    const systemRole = text(formData.get("system_role")).toUpperCase() || "FNB_STORE_STAFF";
    if (!/^FNB_[A-Z0-9_]+$/.test(systemRole)) return { success: false, error: "บทบาทต้องขึ้นต้นด้วย FNB_" };
    const requestedExecBrands = formData.getAll("exec_allowed_brands").map((item) => text(item)).filter((item): item is "LUCKY_CUP" | "CHATORN" => (item === "LUCKY_CUP" || item === "CHATORN") && brands.includes(item));
    const effectiveExecBrands: Array<"LUCKY_CUP" | "CHATORN"> = systemRole === "FNB_EXECUTIVE" ? Array.from(new Set([brand, ...requestedExecBrands])) : [brand];
    let allExecBranches = Array.from(new Set([...allowed, primary]));
    if (systemRole === "FNB_EXECUTIVE") {
      const execBranchRows = await schemaAdmin().schema("fnb").from("branches").select("branch_code,brand_code").in("brand_code", effectiveExecBrands).neq("branch_status", "INACTIVE").limit(40);
      allExecBranches = Array.from(new Set((Array.isArray(execBranchRows.data) ? execBranchRows.data as Record<string, unknown>[] : []).map((row) => text(row.branch_code)).filter(Boolean)));
      if (!allExecBranches.includes(primary)) allExecBranches.unshift(primary);
    }
    const roles = await readFnbRoles(brand);
    const chosen = roles.find((role) => role.roleCode === systemRole && role.isActive);
    if (roles.length > 0 && !chosen) return { success: false, error: "บทบาทนี้ยังไม่เปิดใช้งาน" };
    const tier = canSeePrivatePay(ctx) ? text(formData.get("compensation_tier")) || "GENERAL_STAFF" : "GENERAL_STAFF";
    if (!["GENERAL_STAFF", "EXECUTIVE_CONFIDENTIAL", "INTERNAL_PRIVATE"].includes(tier)) {
      return { success: false, error: "ชั้นความลับค่าตอบแทนไม่ถูกต้อง" };
    }
    const employmentType = text(formData.get("employment_type")) || "FULL_TIME_MONTHLY";
    const payload = {
      full_name_th: fullName,
      nickname,
      first_name_en: first,
      last_name_en: last,
      username,
      brand_code: brand,
      primary_branch_code: primary,
      allowed_branch_codes: systemRole === "FNB_EXECUTIVE" ? allExecBranches : Array.from(new Set([...allowed, primary])),
      legal_entity_id: entityId,
      hire_date: text(formData.get("hire_date")) || new Date().toISOString().slice(0, 10),
      employment_type: employmentType,
      compensation_tier: tier,
      base_pay_rate: num(formData.get("base_pay_rate")),
      position_allowance: num(formData.get("position_allowance")),
      diligence_allowance_default: num(formData.get("diligence_allowance")),
      is_sso_enrolled: formData.get("is_sso_enrolled") === "true",
      bank_account_no: text(formData.get("bank_account_no")) || null,
      bank_code: text(formData.get("bank_code")) || null,
      bank_name: text(formData.get("bank_name")) || null,
      bank_account_name: text(formData.get("bank_account_name")) || null,
      bank_name_match_status: text(formData.get("bank_name_match_status")) || null,
      is_bank_book_pending: formData.get("is_bank_book_pending") === "true",
      national_id: nationalId || null,
      citizen_id: nationalId || null,
      title_th: text(formData.get("title_th")) || null,
      birth_date: text(formData.get("birth_date")) || null,
      id_card_expiry_date: text(formData.get("id_card_expiry_date")) || null,
      is_lifetime_id_card: formData.get("is_lifetime_id_card") === "true",
      registered_address: text(formData.get("registered_address")) || null,
      phone: text(formData.get("phone")) || null,
      email: text(formData.get("email")) || null,
      emergency_contact_name: text(formData.get("emergency_contact_name")) || null,
      emergency_contact_phone: text(formData.get("emergency_contact_phone")) || null,
      emergency_contact_relation: text(formData.get("emergency_contact_relation")) || null,
      id_card_vault_path: text(formData.get("id_card_vault_path")) || undefined,
      bank_book_vault_path: text(formData.get("bank_book_vault_path")) || undefined,
      id_card_storage_path: text(formData.get("id_card_vault_path")).replace(/^vault:\/\/[^/]+\//, "") || undefined,
      bank_book_storage_path: text(formData.get("bank_book_vault_path")).replace(/^vault:\/\/[^/]+\//, "") || undefined,
      employment_status: "ACTIVE",
      is_active: true,
      system_role: systemRole,
      updated_at: new Date().toISOString(),
    };
    if (!payload.id_card_vault_path) delete payload.id_card_vault_path;
    if (!payload.bank_book_vault_path) delete payload.bank_book_vault_path;
    if (!payload.id_card_storage_path) delete payload.id_card_storage_path;
    if (!payload.bank_book_storage_path) delete payload.bank_book_storage_path;
    let employeeId = existingId;
    if (existingId && !canSeePrivatePay(ctx)) {
      const current = await schemaAdmin().schema("fnb").from("employees").select("compensation_tier, base_pay_rate, position_allowance, diligence_allowance_default, bank_account_no").eq("id", existingId).maybeSingle();
      const kept = current.data as Record<string, unknown> | null;
      if (kept && PRIVATE_TIERS.has(text(kept.compensation_tier))) {
        payload.compensation_tier = text(kept.compensation_tier);
        payload.base_pay_rate = num(kept.base_pay_rate);
        payload.position_allowance = num(kept.position_allowance);
        payload.diligence_allowance_default = num(kept.diligence_allowance_default);
        payload.bank_account_no = text(kept.bank_account_no) || null;
      }
    }
    if (existingId) {
      const saved = await schemaAdmin().schema("fnb").from("employees").update(payload).eq("id", existingId);
      if (saved.error) return { success: false, error: saved.error.message ?? "บันทึกพนักงานไม่สำเร็จ" };
    } else {
      employeeId = crypto.randomUUID();
      const saved = await schemaAdmin().schema("fnb").from("employees").insert({
        ...payload,
        id: employeeId,
        emp_code: `${brand === "CHATORN" ? "CT" : "LC"}-STF-${Date.now().toString().slice(-6)}`,
        has_system_login: false,
      });
      if (saved.error) return { success: false, error: saved.error.message ?? "สร้างพนักงานไม่สำเร็จ" };
    }
    await storePrivateFile(employeeId, "idcard", formData.get("id_card"));
    await storePrivateFile(employeeId, "bankbook", formData.get("bank_book"));
    const linkedUser = linkedUserId;
    const branchCodes = systemRole === "FNB_EXECUTIVE" ? allExecBranches : Array.from(new Set([...allowed, primary]));
    if (linkedUser) {
      await syncWorkspaceGrant(linkedUser, username, nickname, brand, systemRole, branchCodes, effectiveExecBrands);
      const admin = createClient();
      const profilePatch: { role_code: string; updated_at: string; email?: string } = { role_code: chosen?.appRoleCode || systemRole.toLowerCase(), updated_at: new Date().toISOString() };
      const brandChanged = Boolean(existingBrand) && existingBrand !== brand;
      if (username !== existingUsername || brandChanged) {
        const profile = await admin.from("user_profiles").select("email").eq("id", linkedUser).maybeSingle();
        const currentEmail = text((profile.data as { email?: string } | null)?.email).toLowerCase();
        if (currentEmail.endsWith("@luckycup.local") || currentEmail.endsWith("@chatorn.local")) {
          const nextEmail = `${username}@${brand === "CHATORN" ? "chatorn.local" : "luckycup.local"}`;
          if (nextEmail !== currentEmail) {
            const auth = await admin.auth.admin.updateUserById(linkedUser, { email: nextEmail, email_confirm: true });
            if (auth.error) return { success: false, error: auth.error.message || "อัปเดตอีเมลล็อกอินไม่สำเร็จ" };
            profilePatch.email = nextEmail;
          }
        }
      }
      await admin.from("user_profiles").update(profilePatch).eq("id", linkedUser);
    }
    if (formData.get("open_login") === "true") {
      const opened = await ensureLogin(ctx, employeeId, username, fullName, nickname, brand, primary, branchCodes, text(payload.hire_date), systemRole, chosen?.appRoleCode || systemRole.toLowerCase(), effectiveExecBrands);
      if (!opened.success) return opened;
    }
    await audit(ctx, "EMPLOYEE_SAVED", fullName, { employeeId, username, brand });
    revalidatePath("/fnb/people");
    return { success: true };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "บันทึกพนักงานไม่สำเร็จ" };
  }
}

async function syncWorkspaceGrant(userId: string, username: string, nickname: string, brand: string, role: string, branches: string[], execBrands?: Array<"LUCKY_CUP" | "CHATORN">) {
  const codes = Array.from(new Set(branches.filter(Boolean)));
  const executive = role === "FNB_EXECUTIVE";
  const patch = {
    username,
    allowed_branch_codes: codes,
    assigned_brand_code: brand,
    staff_nickname: nickname,
    workspace_role: role,
    ...(executive ? {
      allowed_workspaces: ["fnb"],
      hr_allowed_brand_codes: execBrands && execBrands.length > 0 ? execBrands : [brand],
      is_hr_manager: true,
      hr_allowed_workspaces: ["fnb"],
      hr_can_prepare_payroll: true,
      can_view_fnb_reports: true,
      can_view_cost_price: true,
    } : {}),
  };
  const existing = await schemaAdmin().schema("holding").from("user_workspace_grants").select("user_id").eq("user_id", userId).maybeSingle();
  if (existing.data) {
    await schemaAdmin().schema("holding").from("user_workspace_grants").update(patch).eq("user_id", userId);
    return;
  }
  await schemaAdmin().schema("holding").from("user_workspace_grants").insert({
    user_id: userId,
    must_change_pin: false,
    is_super_admin: false,
    primary_workspace: "fnb",
    allowed_workspaces: ["fnb"],
    is_active: true,
    can_view_fnb_reports: executive,
    can_view_cost_price: executive,
    hr_can_view_exec_private_pay: false,
    ...patch,
  });
}

async function storePrivateFile(employeeId: string, kind: "idcard" | "bankbook", value: FormDataEntryValue | null) {
  if (!(value instanceof File) || value.size === 0) return;
  const uploaded = await uploadUnifiedHrKycDoc({
    workspace: "fnb",
    ownerToken: employeeId,
    kind,
    buffer: Buffer.from(await value.arrayBuffer()),
    mimeType: value.type || "image/jpeg",
    ext: (value.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg",
    targetName: employeeId,
  });
  if (!uploaded.storagePath) return;
  await schemaAdmin().schema("fnb").from("employees").update({
    [kind === "idcard" ? "id_card_storage_path" : "bank_book_storage_path"]: uploaded.storagePath,
    [kind === "idcard" ? "id_card_vault_path" : "bank_book_vault_path"]: uploaded.vaultUri,
  }).eq("id", employeeId);
}

async function ensureLogin(
  ctx: UserAccessContext,
  employeeId: string,
  username: string,
  fullName: string,
  nickname: string,
  brand: string,
  primary: string,
  allowed: string[],
  hireDate: string,
  systemRole: string,
  appRoleCode: string,
  execBrands?: Array<"LUCKY_CUP" | "CHATORN">,
): Promise<{ success: boolean; error?: string }> {
  const existing = await schemaAdmin().schema("fnb").from("employees").select("user_id").eq("id", employeeId).maybeSingle();
  if (text((existing.data as { user_id?: string } | null)?.user_id)) return { success: true };
  const provisioned = await provisionUnifiedErpUser({
    workspace: "fnb",
    username,
    fullNameTh: fullName,
    nickname,
    appRoleCode,
    workspaceRole: systemRole,
    allowedWorkspaces: ["fnb"],
    dataAccessScope: "OWN",
    approvalLimit: 0,
    assignedBrandCode: brand,
    allowedBranchCodes: Array.from(new Set([...allowed, primary])),
    startWorkDate: hireDate,
    actorUserId: ctx.userId,
    actorName: ctx.displayActorName,
  });
  if (!provisioned.success || !provisioned.userId) {
    return { success: false, error: provisioned.error ?? "เปิดรหัสล็อกอินไม่สำเร็จ" };
  }
  await schemaAdmin().schema("fnb").from("employees").update({ user_id: provisioned.userId, has_system_login: true, username }).eq("id", employeeId);
  await syncWorkspaceGrant(provisioned.userId, username, nickname, brand, systemRole, Array.from(new Set([...allowed, primary])), execBrands);
  await audit(ctx, "PROVISION_LOGIN", fullName, { username, employeeId });
  return { success: true };
}

export async function resetFnbEmployeePinAction(employeeId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    const employee = await ownedEmployee(ctx, employeeId);
    if (!employee.userId) return { success: false, error: "พนักงานคนนี้ยังไม่มีรหัสล็อกอิน" };
    const reset = await resetUnifiedUserPin({
      userId: employee.userId,
      workspace: "fnb",
      actorUserId: ctx.userId,
      actorName: ctx.displayActorName,
      targetName: employee.name,
    });
    if (!reset.success) return { success: false, error: reset.error };
    await audit(ctx, "PIN_RESET", employee.name, { employeeId });
    return { success: true };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "รีเซ็ต PIN ไม่สำเร็จ" };
  }
}

export async function scheduleOrExecuteResignationAction(input: {
  employeeId: string;
  mode: "SCHEDULED" | "IMMEDIATE" | "CANCEL";
  lastWorkDate: string;
  reason: string;
  eligibility?: string;
  uniformReturned?: boolean;
  handoverNote?: string;
}): Promise<{ success: boolean; error?: string; vacatedShifts: number; pendingReimburse: number }> {
  const blank = { success: false, vacatedShifts: 0, pendingReimburse: 0 };
  try {
    const ctx = await requireFnbPeopleAccess();
    const employee = await ownedEmployee(ctx, input.employeeId);
    if (input.mode !== "CANCEL" && !text(input.reason)) return { ...blank, error: "ระบุหมายเหตุการส่งมอบงาน" };
    if (input.mode !== "CANCEL" && !input.lastWorkDate) return { ...blank, error: "ระบุวันทำงานวันสุดท้าย" };
    const exitType = input.eligibility === "BLACKLISTED" || input.eligibility === "CONDITIONAL" ? input.eligibility : "ELIGIBLE";
    const saved = await callFnbRpc("schedule_or_execute_employee_resignation", {
      p_employee_id: input.employeeId,
      p_mode: input.mode,
      p_last_work_date: input.lastWorkDate || null,
      p_reason: text(input.reason),
      p_rehire_eligibility: exitType,
      p_exit_uniform_returned: input.uniformReturned === true,
      p_handover_note: text(input.handoverNote),
      p_actor_user_id: ctx.userId,
      p_actor_name: ctx.displayActorName,
    });
    if (saved.error) return { ...blank, error: saved.error.message || "บันทึกลาออกไม่สำเร็จ" };
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return { ...blank, error: text(body.error) || "บันทึกลาออกไม่สำเร็จ" };
    if (input.mode === "IMMEDIATE" && employee.userId) {
      await setUnifiedUserActiveState({
        userId: employee.userId,
        active: false,
        reason: text(input.reason),
        workspace: "fnb",
        actorUserId: ctx.userId,
        actorName: ctx.displayActorName,
        targetName: employee.name,
      });
    }
    await audit(ctx, "RESIGN", employee.name, { employeeId: input.employeeId, mode: input.mode, lastWorkDate: input.lastWorkDate });
    revalidatePath("/fnb/people");
    revalidatePath("/fnb/schedule");
    return { success: true, vacatedShifts: num(body.vacated_shift_count), pendingReimburse: num(body.pending_reimburse_count) };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ...blank, error: err instanceof Error ? err.message : "บันทึกลาออกไม่สำเร็จ" };
  }
}

export async function resignFnbEmployeeAction(employeeId: string, resignedDate: string, reason: string, eligibility = "ELIGIBLE"): Promise<{ success: boolean; error?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    if (!resignedDate || !text(reason)) return { success: false, error: "ระบุวันลาออกและสาเหตุ" };
    const exitType = eligibility === "BLACKLISTED" || eligibility === "CONDITIONAL" ? eligibility : "ELIGIBLE";
    const employee = await ownedEmployee(ctx, employeeId);
    const detail = await schemaAdmin().schema("fnb").from("employees").select("hire_cycle_count, primary_branch_code, employment_type").eq("id", employeeId).maybeSingle();
    const spell = detail.data as { hire_cycle_count?: number; primary_branch_code?: string; employment_type?: string } | null;
    await schemaAdmin().schema("fnb").from("employees").update({
      employment_status: "RESIGNED",
      is_active: false,
      resigned_date: resignedDate,
      resigned_at: new Date().toISOString(),
      resignation_reason: text(reason),
      resignation_reason_note: text(reason),
      rehire_eligibility: exitType,
      has_system_login: false,
    }).eq("id", employeeId);
    await schemaAdmin().schema("fnb").from("employee_employment_spells").insert({
      employee_id: employeeId,
      brand_code: employee.brand,
      spell_no: Number(spell?.hire_cycle_count ?? 1) || 1,
      primary_branch_code: text(spell?.primary_branch_code),
      employment_type: text(spell?.employment_type),
      end_date: resignedDate,
      exit_type: exitType,
      exit_reason_note: text(reason),
      recorded_by: ctx.userId,
    });
    if (employee.userId) {
      await setUnifiedUserActiveState({
        userId: employee.userId,
        active: false,
        reason: text(reason),
        workspace: "fnb",
        actorUserId: ctx.userId,
        actorName: ctx.displayActorName,
        targetName: employee.name,
      });
    }
    await audit(ctx, "RESIGN", employee.name, { employeeId, resignedDate, reason: text(reason) });
    revalidatePath("/fnb/people");
    return { success: true };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "บันทึกลาออกไม่สำเร็จ" };
  }
}

async function fnbDocCandidates(employeeId: string, kind: "idcard" | "bankbook") {
  const listed = await schemaAdmin()
    .schema("fnb")
    .from("employees")
    .select("id_card_storage_path, id_card_vault_path, bank_book_storage_path, bank_book_vault_path")
    .eq("id", employeeId)
    .maybeSingle();
  const row = (listed.data as Record<string, unknown> | null) ?? {};
  if (kind === "idcard") {
    return [
      { preferredBucket: "hr_private_docs" as const, pathOrUrl: text(row.id_card_storage_path) },
      { preferredBucket: "corporate_vault" as const, pathOrUrl: text(row.id_card_vault_path) },
    ];
  }
  return [
    { preferredBucket: "hr_private_docs" as const, pathOrUrl: text(row.bank_book_storage_path) },
    { preferredBucket: "corporate_vault" as const, pathOrUrl: text(row.bank_book_vault_path) },
  ];
}

export async function openPrivateDocAction(employeeId: string, kind: "idcard" | "bankbook"): Promise<{ url: string | null; error: string | null }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    const employee = await ownedEmployee(ctx, employeeId);
    const resolved = await resolveUnifiedHrKycDocSignedUrl(await fnbDocCandidates(employeeId, kind), 120);
    if (!resolved.signedUrl) return { url: null, error: resolved.error ?? "ยังไม่มีไฟล์นี้" };
    await audit(ctx, kind === "idcard" ? "VIEW_ID_CARD" : "VIEW_BANK_BOOK", employee.name, { employeeId });
    return { url: resolved.signedUrl, error: null };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { url: null, error: err instanceof Error ? err.message : "เปิดไฟล์ไม่สำเร็จ" };
  }
}

export async function openFnbEmployeeKycPreviewAction(
  employeeId: string,
  kind: "idcard" | "bankbook",
): Promise<{ success: boolean; preview?: HrKycVaultPreview; error?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    const employee = await ownedEmployee(ctx, employeeId);
    const resolved = await resolveUnifiedHrKycDocSignedUrl(await fnbDocCandidates(employeeId, kind), 180);
    if (!resolved.signedUrl) return { success: false, error: resolved.error ?? "ยังไม่มีไฟล์นี้" };
    await logUnifiedIamHrAudit({
      workspace: "fnb",
      actionType: kind === "idcard" ? "VIEW_ID_CARD" : "VIEW_BANK_BOOK",
      actorUserId: ctx.userId,
      actorName: ctx.displayActorName,
      targetName: employee.name,
      details: { employeeId, bucket: resolved.bucket, path: resolved.path },
    });
    return {
      success: true,
      preview: {
        url: resolved.signedUrl,
        kind,
        subjectName: employee.name,
        legalEntityNameTh: legalEntityNameThForWorkspace("fnb"),
        defaultWatermarkText: defaultKycWatermarkForWorkspace("fnb"),
        viewerName: ctx.displayActorName,
        openedAtLabel: new Date().toLocaleString("th-TH"),
      },
    };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "เปิดไฟล์ไม่สำเร็จ" };
  }
}

export async function rescanStoredFnbEmployeeIdCardAction(
  employeeId: string,
): Promise<{ success: boolean; ocr?: UnifiedKycIdCardOcrResult; error?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    await ownedEmployee(ctx, employeeId);
    const downloaded = await downloadUnifiedHrKycDocBuffer(await fnbDocCandidates(employeeId, "idcard"));
    if (!downloaded.buffer) return { success: false, error: downloaded.error ?? "อ่านรูปบัตรเดิมไม่สำเร็จ" };
    const ocr = await scanUnifiedThaiIdCardFromBuffer(downloaded.buffer, downloaded.mimeType);
    return { success: true, ocr };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "อ่านค่าจากรูปบัตรเดิมไม่สำเร็จ" };
  }
}

async function ownedEmployee(ctx: UserAccessContext, employeeId: string): Promise<{ userId: string | null; name: string; brand: string; tier: string }> {
  const listed = await schemaAdmin().schema("fnb").from("employees").select("user_id, full_name_th, brand_code, compensation_tier").eq("id", employeeId).maybeSingle();
  const row = listed.data as { user_id?: string | null; full_name_th?: string; brand_code?: string; compensation_tier?: string } | null;
  if (!row) throw new Error("ไม่พบพนักงาน");
  if (!brandsOf(ctx).includes(text(row.brand_code) as "LUCKY_CUP")) throw new Error("ไม่มีสิทธิ์ข้ามแบรนด์ร้านน้ำ");
  if (!canSeePrivatePay(ctx) && PRIVATE_TIERS.has(text(row.compensation_tier)) && text(row.user_id) !== ctx.userId) {
    throw new Error("ไม่มีสิทธิ์ดูข้อมูลค่าตอบแทนระดับนี้");
  }
  return { userId: text(row.user_id) || null, name: text(row.full_name_th), brand: text(row.brand_code), tier: text(row.compensation_tier) };
}

function clockToMin(clock: string): number {
  const [hour, minute] = clock.slice(0, 5).split(":").map(Number);
  return (hour || 0) * 60 + (minute || 0);
}

function hourText(minutes: number): string {
  const hours = Math.round((minutes / 60) * 100) / 100;
  return Number.isInteger(hours) ? String(hours) : String(hours);
}

function dayNetMinutes(rows: { start: string; end: string; breakMin: number }[]): number {
  const slices = rows.map((row) => {
    const startMin = clockToMin(row.start);
    let endMin = clockToMin(row.end);
    if (endMin <= startMin) endMin += 24 * 60;
    return { startMin, endMin, breakMin: row.breakMin };
  }).sort((left, right) => left.startMin - right.startMin);
  const covered: { start: number; end: number }[] = [];
  let total = 0;
  for (const slice of slices) {
    let open = slice.endMin - slice.startMin;
    for (const block of covered) open -= Math.max(0, Math.min(slice.endMin, block.end) - Math.max(slice.startMin, block.start));
    total += Math.max(0, open - slice.breakMin);
    covered.push({ start: slice.startMin, end: slice.endMin });
  }
  return total;
}

function doubleShiftMinutes(rows: { start: string; end: string; breakMin: number }[]): number {
  if (rows.length < 2) return 0;
  const ordered = [...rows].sort((left, right) => clockToMin(left.start) - clockToMin(right.start));
  const primary = ordered[0];
  if (!primary) return 0;
  let minutes = 0;
  for (const extra of ordered.slice(1)) {
    const trimmed = computeDoubleShiftWindow(primary.start, primary.end, extra.start, extra.end);
    minutes += Math.max(0, Math.round(trimmed.netHours * 60) - extra.breakMin);
  }
  return minutes;
}

export async function loadFnbPayrollAction(year: number, month: number, brandCode: "LUCKY_CUP" | "CHATORN"): Promise<{ data: FnbPayrollBundle | null; error: string | null }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    if (!brandsOf(ctx).includes(brandCode)) return { data: null, error: "ไม่มีสิทธิ์แบรนด์นี้" };
    const entityId = await resolveEntityIdForBranchAndBrand(brandCode);
    if (!entityId) return { data: null, error: "ไม่พบข้อมูลนิติบุคคลของแบรนด์นี้" };
    const seePrivate = canSeePrivatePay(ctx);
    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    const monthStart = `${monthKey}-01`;
    const monthEnd = `${monthKey}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}`;
    const inMonth = (iso: string) => iso.slice(0, 7) === monthKey;
    let closedHolidayRows: Record<string, unknown>[] = [];
    let checkinRows: Record<string, unknown>[] = [];
    try {
      const [calendarListed, checkinListed] = await Promise.all([
        schemaAdmin().schema("holding").from("enterprise_calendar_days").select("calendar_date,title_th,operating_mode,branch_codes,daily_wage_paid_when_closed,is_active").eq("scope_code", brandCode).eq("is_active", true).eq("operating_mode", "STORE_CLOSED").gte("calendar_date", monthStart).lte("calendar_date", monthEnd).limit(80),
        (async () => {
          const rows: Record<string, unknown>[] = [];
          for (let from = 0; from < 8000; from += 1000) {
            const page = await schemaAdmin().schema("fnb").from("wfm_attendance_checkins").select("employee_id,work_date").gte("work_date", monthStart).lte("work_date", monthEnd).range(from, from + 999);
            if (page.error) return page;
            const chunk = Array.isArray(page.data) ? page.data as Record<string, unknown>[] : [];
            rows.push(...chunk);
            if (chunk.length < 1000) return { data: rows, error: null };
          }
          return { data: rows, error: null };
        })(),
      ]);
      if (!calendarListed.error) closedHolidayRows = Array.isArray(calendarListed.data) ? calendarListed.data as Record<string, unknown>[] : [];
      if (!checkinListed.error) checkinRows = Array.isArray(checkinListed.data) ? checkinListed.data as Record<string, unknown>[] : [];
    } catch {
      closedHolidayRows = [];
      checkinRows = [];
    }
    const checkinsByEmployee = new Map<string, Set<string>>();
    for (const row of checkinRows) {
      const employeeId = text(row.employee_id);
      const workDate = text(row.work_date).slice(0, 10);
      if (!employeeId || !workDate) continue;
      const current = checkinsByEmployee.get(employeeId) ?? new Set<string>();
      current.add(workDate);
      checkinsByEmployee.set(employeeId, current);
    }
    const [employees, period, policy, assignments, covers] = await Promise.all([
      schemaAdmin().schema("fnb").from("employees").select("id, full_name_th, nickname, employment_type, compensation_tier, base_pay_rate, diligence_allowance_default, position_allowance, is_sso_enrolled, primary_branch_code, employment_status, brand_code, hire_date, resigned_date, scheduled_last_work_date").eq("brand_code", brandCode).limit(400),
      schemaAdmin().schema("fnb").from("payroll_periods").select("id, status").eq("brand_code", brandCode).eq("period_year", year).eq("period_month", month).maybeSingle(),
      schemaAdmin().schema("fnb").from("wfm_brand_policies").select("weekly_rest_days").eq("brand_code", brandCode).maybeSingle(),
      schemaAdmin().schema("fnb").from("wfm_roster_assignments").select("planned_employee_id, actual_employee_id, assignment_status, work_date, start_time, end_time, break_minutes").gte("work_date", monthStart).lte("work_date", monthEnd).limit(3000),
      schemaAdmin().schema("fnb").from("wfm_shift_requests").select("requester_employee_id, swap_with_employee_id, request_type, status, target_date, cover_pay_mode, cover_deduction_mode").eq("brand_code", brandCode).limit(800),
    ]);
    const periodRow = period.data as { id?: string; status?: string } | null;
    const items = periodRow?.id
      ? await schemaAdmin().schema("fnb").from("payroll_items").select("employee_id, hours_or_days_worked, ot_pay, sales_commission, diligence_bonus, position_allowance, other_deduction").eq("period_id", periodRow.id)
      : { data: [] };
    const saved = new Map((Array.isArray(items.data) ? items.data as Record<string, unknown>[] : []).map((row) => [text(row.employee_id), row]));
    const standard = standardMonthlyShifts(year, month, num((policy.data as { weekly_rest_days?: number } | null)?.weekly_rest_days) || 1);
    const workedByEmployee = new Map<string, { dates: Map<string, { start: string; end: string; breakMin: number }[]> }>();
    for (const row of Array.isArray(assignments.data) ? assignments.data as Record<string, unknown>[] : []) {
      const status = text(row.assignment_status).toUpperCase();
      if (["CANCELLED", "VOID", "DELETED", "VACANT_RESIGNED"].includes(status)) continue;
      const owner = text(row.actual_employee_id) || (status === "ON_LEAVE" ? "" : text(row.planned_employee_id));
      if (!owner) continue;
      const current = workedByEmployee.get(owner) ?? { dates: new Map() };
      const date = text(row.work_date).slice(0, 10);
      const list = current.dates.get(date) ?? [];
      list.push({ start: text(row.start_time).slice(0, 5), end: text(row.end_time).slice(0, 5), breakMin: num(row.break_minutes) });
      current.dates.set(date, list);
      workedByEmployee.set(owner, current);
    }
    const requestRows = Array.isArray(covers.data) ? covers.data as Record<string, unknown>[] : [];
    const pendingShiftRequestsCount = requestRows.filter((row) => inMonth(text(row.target_date)) && ["PENDING", "PENDING_EXEC_APPROVAL", "PENDING_EXECUTIVE"].includes(text(row.status).toUpperCase())).length;
    const settings = await schemaAdmin().schema("fnb").from("wfm_employee_settings").select("employee_id, extra_shift_flat_rate, extra_shift_calc_mode, double_shift_hourly_rate");
    const settingRows = settings.error
      ? (await schemaAdmin().schema("fnb").from("wfm_employee_settings").select("employee_id, extra_shift_flat_rate, extra_shift_calc_mode")).data
      : settings.data;
    const extraRule = new Map((Array.isArray(settingRows) ? settingRows as Record<string, unknown>[] : []).map((row) => [text(row.employee_id), row]));
    const nicknames = new Map((Array.isArray(employees.data) ? employees.data as Record<string, unknown>[] : []).map((row) => [text(row.id), text(row.nickname) || text(row.full_name_th)]));
    const adjustments = new Map<string, { deduct: number; otShifts: number; notes: string[] }>();
    const bag = (id: string) => {
      const current = adjustments.get(id) ?? { deduct: 0, otShifts: 0, notes: [] };
      adjustments.set(id, current);
      return current;
    };
    for (const row of requestRows) {
      if (!inMonth(text(row.target_date))) continue;
      const type = text(row.request_type);
      const status = text(row.status).toUpperCase();
      const dayLabel = `${Number(text(row.target_date).slice(8, 10))}/${Number(text(row.target_date).slice(5, 7))}`;
      const requesterId = text(row.requester_employee_id);
      const workerId = text(row.swap_with_employee_id) || requesterId;
      if (status !== "APPROVED") continue;
      if (type === "SHIFT_SWAP" || type === "DAY_OFF_SWAP") {
        bag(requesterId).notes.push(`สลับกะ ${dayLabel} วันทำงานสุทธิเท่าเดิม`);
        if (workerId !== requesterId) bag(workerId).notes.push(`สลับกะ ${dayLabel} วันทำงานสุทธิเท่าเดิม`);
      } else if (type === "SHIFT_COVER") {
        const mode = text(row.cover_deduction_mode) || text(row.cover_pay_mode) || "DEDUCT_PRO_RATA";
        const workerName = nicknames.get(workerId) || "เพื่อน";
        const owner = bag(requesterId);
        const requesterType = text((Array.isArray(employees.data) ? employees.data as Record<string, unknown>[] : []).find((item) => text(item.id) === requesterId)?.employment_type);
        if (mode === "USE_LEAVE_QUOTA") owner.notes.push(`แทนกะ ${dayLabel} ใช้สิทธิ์วันลา ไม่หักเงิน`);
        else if (mode === "WAIVE_DEDUCTION") owner.notes.push(`แทนกะ ${dayLabel} ผู้บริหารอนุโลม ไม่หักเงิน`);
        else if (requesterType === "FULL_TIME_MONTHLY") {
          owner.deduct += 1;
          owner.notes.push(`หักแทนกะ 1 วัน (${dayLabel} ${workerName}ทำแทน)`);
        }
        if (workerId && workerId !== requesterId) bag(workerId).otShifts += 1;
      } else if (type === "EXTRA_SHIFT_ADD") {
        const worker = bag(workerId);
        worker.otShifts += 1;
        worker.notes.push(`เสริมกะ ${dayLabel} ที่อนุมัติแล้ว`);
      }
    }
    const [branchBanks, holdingBanks] = await Promise.all([
      schemaAdmin().schema("fnb").from("branches").select("branch_code, default_bank_account_id").limit(20),
      schemaAdmin().schema("holding").from("bank_accounts").select("id, branch_code, bank_name, account_no, account_name").eq("workspace_key", "fnb").eq("is_active", true).limit(40),
    ]);
    const bankRows = Array.isArray(holdingBanks.data) ? holdingBanks.data as Record<string, unknown>[] : [];
    const bankById = new Map(bankRows.map((row) => [text(row.id), row]));
    const bankByBranch = new Map<string, Record<string, unknown>>();
    for (const row of Array.isArray(branchBanks.data) ? branchBanks.data as Record<string, unknown>[] : []) {
      const linked = bankById.get(text(row.default_bank_account_id));
      if (linked) bankByBranch.set(text(row.branch_code), linked);
    }
    for (const row of bankRows) {
      if (text(row.branch_code) && !bankByBranch.has(text(row.branch_code))) bankByBranch.set(text(row.branch_code), row);
    }
    const staff = (Array.isArray(employees.data) ? employees.data as Record<string, unknown>[] : []).filter((row) => {
      const id = text(row.id);
      const active = text(row.employment_status) === "ACTIVE";
      const touched = inMonth(text(row.resigned_date)) || inMonth(text(row.scheduled_last_work_date)) || workedByEmployee.has(id) || saved.has(id);
      return (active || touched) && (seePrivate || text(row.compensation_tier) === "GENERAL_STAFF");
    });
    const lines: FnbPayrollDraftLine[] = staff.map((row) => {
      const id = text(row.id);
      const prior = saved.get(id);
      const worked = workedByEmployee.get(id) ?? { dates: new Map<string, { start: string; end: string; breakMin: number }[]>() };
      const fullTime = text(row.employment_type) === "FULL_TIME_MONTHLY";
      const exitDate = text(row.scheduled_last_work_date) || text(row.resigned_date);
      const partial = fullTime && (inMonth(text(row.resigned_date)) || inMonth(text(row.scheduled_last_work_date)) || inMonth(text(row.hire_date)));
      const daily = text(row.employment_type) === "DAILY_WAGE";
      const hourly = text(row.employment_type) === "PART_TIME_HOURLY";
      let assignmentCount = 0;
      let ptMinutes = 0;
      let doubleMinutes = 0;
      const doubleParts: string[] = [];
      const staffBranchForHoliday = text(row.primary_branch_code) || (brandCode === "CHATORN" ? "CT-KLN" : "LC-HDY");
      const hireDate = text(row.hire_date).slice(0, 10);
      const holidayApplies = (date: string, branchCodeForStaff: string) => closedHolidayRows.find((item) => {
        if (text(item.calendar_date).slice(0, 10) !== date) return false;
        const codes = Array.isArray(item.branch_codes) ? item.branch_codes.map((code) => text(code)).filter(Boolean) : [];
        return codes.length === 0 || codes.includes(branchCodeForStaff);
      });
      const employeeCheckins = checkinsByEmployee.get(id) ?? new Set<string>();
      for (const [date, slices] of worked.dates) {
        const closed = holidayApplies(date, staffBranchForHoliday);
        if (daily && closed && closed.daily_wage_paid_when_closed !== true && !employeeCheckins.has(date)) continue;
        assignmentCount += slices.length;
        ptMinutes += dayNetMinutes(slices);
        if (fullTime && slices.length > 1) {
          const extraMinutes = doubleShiftMinutes(slices);
          if (extraMinutes > 0) {
            doubleMinutes += extraMinutes;
            doubleParts.push(`${date.slice(8, 10)}/${date.slice(5, 7)} ${hourText(extraMinutes)}ชม.`);
          }
        }
      }
      const workedDays = worked.dates.size;
      const ratio = Number((workedDays / standard).toFixed(4));
      const adjust = adjustments.get(id) ?? { deduct: 0, otShifts: 0, notes: [] };
      const rule = extraRule.get(id);
      const flatRate = num(rule?.extra_shift_flat_rate);
      const flatMode = text(rule?.extra_shift_calc_mode) === "FLAT_EXTRA_RATE" || (!text(rule?.extra_shift_calc_mode) && flatRate > 0);
      const overflow = Math.max(0, workedDays - standard);
      const payableExtra = fullTime ? Math.min(overflow, adjust.otShifts) : 0;
      const extraUnit = flatMode ? flatRate : num(row.base_pay_rate) / standard;
      const coverDeduction = fullTime ? Math.round(((num(row.base_pay_rate) / standard) * adjust.deduct) * 100) / 100 : 0;
      const storedRate = num(rule?.double_shift_hourly_rate);
      const hourlyRate = storedRate > 0 ? storedRate : Math.round((num(row.base_pay_rate) / 30 / 8) * 100) / 100;
      const doubleHours = Math.round((doubleMinutes / 60) * 100) / 100;
      const doubleShiftPay = fullTime ? Math.round((doubleHours * hourlyRate) * 100) / 100 : 0;
      const lastLabel = exitDate ? `${Number(exitDate.slice(8, 10))}/${Number(exitDate.slice(5, 7))}` : "";
      const baseNote = partial && (inMonth(text(row.resigned_date)) || inMonth(text(row.scheduled_last_work_date)))
        ? `📌 ลาออกกลางงวด (วันสุดท้าย ${lastLabel}) · เข้ากะจริง ${workedDays} / ${standard} กะ`
        : partial ? `📌 เริ่มงานกลางงวด · เข้ากะจริง ${workedDays} / ${standard} กะ` : "";
      const extraNote = payableExtra > 0 ? `⚡ ค่ากะพิเศษ ${payableExtra} กะจากแทนกะ/เสริมกะที่อนุมัติแล้ว` : "";
      const doubleNote = doubleParts.length > 0 ? `⚡ ควบกะ ${doubleParts.length} ครั้ง รวม ${hourText(doubleMinutes)} ชม. (${doubleParts.join(", ")}) × ${hourlyRate.toFixed(2)} บ./ชม. = ${doubleShiftPay.toFixed(2)} บ.` : "";
      const paidHolidayLabels: string[] = [];
      if (daily) {
        for (const item of closedHolidayRows) {
          if (item.daily_wage_paid_when_closed !== true) continue;
          const date = text(item.calendar_date).slice(0, 10);
          const codes = Array.isArray(item.branch_codes) ? item.branch_codes.map((code) => text(code)).filter(Boolean) : [];
          if (codes.length > 0 && !codes.includes(staffBranchForHoliday)) continue;
          if ((hireDate && hireDate > date) || (exitDate && exitDate < date)) continue;
          if (worked.dates.has(date)) continue;
          assignmentCount += 1;
          paidHolidayLabels.push(`${Number(date.slice(8, 10))}/${Number(date.slice(5, 7))} ${text(item.title_th)}`);
        }
      }
      const holidayNote = paidHolidayLabels.length > 0 ? `🏖️ บวกค่าแรงวันหยุดประเพณี (ปิดร้านจ่ายค่าจ้าง) ${paidHolidayLabels.length} วัน (${paidHolidayLabels.join(", ")})` : "";
      const hoursOrDaysAdjusted = prior ? num(prior.hours_or_days_worked) : fullTime ? (partial ? ratio : 1) : hourly ? Math.round((ptMinutes / 60) * 100) / 100 : daily ? assignmentCount : assignmentCount;
      const payNote = [baseNote, ...adjust.notes, extraNote, doubleNote, holidayNote].filter(Boolean).join("\n");
      const staffBranch = text(row.primary_branch_code) || (brandCode === "CHATORN" ? "CT-KLN" : "LC-HDY");
      const paying = bankByBranch.get(staffBranch);
      const paidFromBankLabel = paying ? `${staffBranch} · ${text(paying.bank_name) || text(paying.account_name)} ${text(paying.account_no)}` : staffBranch;
      return {
        employeeId: id,
        name: `${text(row.nickname) || text(row.full_name_th)}`,
        employmentType: text(row.employment_type),
        baseRate: num(row.base_pay_rate),
        isSso: row.is_sso_enrolled !== false,
        hoursOrDays: hoursOrDaysAdjusted,
        otPay: prior ? num(prior.ot_pay) : Math.round((payableExtra * extraUnit + doubleShiftPay) * 100) / 100,
        salesCommission: prior ? num(prior.sales_commission) : 0,
        diligenceBonus: prior ? num(prior.diligence_bonus) : num(row.diligence_allowance_default),
        positionAllowance: prior ? num(prior.position_allowance) : num(row.position_allowance),
        otherDeduction: prior ? num(prior.other_deduction) : coverDeduction,
        branchCode: staffBranch,
        compensationTier: text(row.compensation_tier) || "GENERAL_STAFF",
        payNote,
        paidFromBankAccountId: paying ? text(paying.id) || null : null,
        paidFromBankLabel,
      };
    });
    return { data: { periodId: periodRow?.id ?? null, status: periodRow?.status ?? "DRAFT_HR", lines, pendingShiftRequestsCount }, error: null };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { data: null, error: err instanceof Error ? err.message : "โหลดงวดเงินเดือนไม่สำเร็จ" };
  }
}

export async function submitFnbPayrollAction(input: { year: number; month: number; brandCode: "LUCKY_CUP" | "CHATORN"; lines: FnbPayrollDraftLine[] }): Promise<{ success: boolean; error?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    if (!ctx.isSuperAdmin && !ctx.hrCanPreparePayroll) return { success: false, error: "ไม่มีสิทธิ์เตรียมเงินเดือน" };
    if (!brandsOf(ctx).includes(input.brandCode)) return { success: false, error: "ไม่มีสิทธิ์แบรนด์นี้" };
    const entityId = await resolveEntityIdForBranchAndBrand(input.brandCode);
    if (!entityId) return { success: false, error: "ไม่พบข้อมูลนิติบุคคลของแบรนด์นี้" };
    const loaded = await loadFnbPayrollAction(input.year, input.month, input.brandCode);
    if (!loaded.data) return { success: false, error: loaded.error ?? "โหลดงวดไม่สำเร็จ" };
    if (loaded.data.status === "APPROVED_LOCKED" || loaded.data.status === "PAID") return { success: false, error: "งวดนี้ถูกล็อกแล้ว" };
    const allowed = new Map(loaded.data.lines.map((line) => [line.employeeId, line]));
    let periodId = loaded.data.periodId;
    if (!periodId) {
      periodId = crypto.randomUUID();
      const created = await schemaAdmin().schema("fnb").from("payroll_periods").insert({
        id: periodId,
        legal_entity_id: entityId,
        brand_code: input.brandCode,
        period_year: input.year,
        period_month: input.month,
        status: "SUBMITTED_FOR_APPROVAL",
        prepared_by_name: ctx.displayActorName,
        submitted_at: new Date().toISOString(),
      });
      if (created.error) return { success: false, error: created.error.message ?? "สร้างงวดไม่สำเร็จ" };
    } else {
      await schemaAdmin().schema("fnb").from("payroll_periods").update({
        status: "SUBMITTED_FOR_APPROVAL",
        prepared_by_name: ctx.displayActorName,
        submitted_at: new Date().toISOString(),
      }).eq("id", periodId);
      await schemaAdmin().schema("fnb").from("payroll_items").delete().eq("period_id", periodId);
    }
    const rows = input.lines.filter((line) => allowed.has(line.employeeId)).map((line) => {
      const base = allowed.get(line.employeeId)!;
      const amounts = payrollAmounts({ ...line, baseRate: base.baseRate, employmentType: base.employmentType, isSso: base.isSso });
      return {
        period_id: periodId,
        employee_id: line.employeeId,
        branch_code: base.branchCode || (input.brandCode === "CHATORN" ? "CT-KLN" : "LC-HDY"),
        compensation_tier: base.compensationTier || "GENERAL_STAFF",
        employment_type: base.employmentType,
        base_rate: base.baseRate,
        hours_or_days_worked: line.hoursOrDays,
        calculated_base_pay: amounts.calculatedBase,
        ot_pay: line.otPay,
        sales_commission: line.salesCommission,
        diligence_bonus: line.diligenceBonus,
        position_allowance: line.positionAllowance,
        other_deduction: line.otherDeduction,
        gross_pay: amounts.gross,
        sso_employee_amount: amounts.ssoEmployee,
        sso_employer_amount: amounts.ssoEmployer,
        wht_amount: 0,
        net_pay: amounts.net,
        payout_status: "UNPAID",
        ...(base.paidFromBankAccountId ? { paid_from_bank_account_id: base.paidFromBankAccountId } : {}),
      };
    });
    if (rows.length > 0) {
      let inserted = await schemaAdmin().schema("fnb").from("payroll_items").insert(rows);
      if (inserted.error && /paid_from_bank_account_id/.test(inserted.error.message ?? "")) {
        inserted = await schemaAdmin().schema("fnb").from("payroll_items").insert(rows.map((row) => {
          const { paid_from_bank_account_id: _bank, ...rest } = row as { paid_from_bank_account_id?: string };
          return rest;
        }));
      }
      if (inserted.error) return { success: false, error: inserted.error.message ?? "บันทึกรายการเงินเดือนไม่สำเร็จ" };
    }
    await audit(ctx, "PAYROLL_SUBMITTED", `${input.brandCode} ${input.year}-${input.month}`, { count: rows.length });
    revalidatePath("/fnb/people");
    return { success: true };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "ส่งร่างเงินเดือนไม่สำเร็จ" };
  }
}

export async function approveFnbPayrollAction(periodId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    if (!ctx.isSuperAdmin && !ctx.fnbGuardrailPermissions.can_approve_financial_edits) {
      return { success: false, error: "ไม่มีสิทธิ์อนุมัติงวดเงินเดือน" };
    }
    const saved = await schemaAdmin().schema("fnb").from("payroll_periods").update({
      status: "APPROVED_LOCKED",
      approved_by_user_id: ctx.userId,
      approved_by_name: ctx.displayActorName,
      approved_at: new Date().toISOString(),
    }).eq("id", periodId);
    if (saved.error) return { success: false, error: saved.error.message ?? "อนุมัติงวดไม่สำเร็จ" };
    await audit(ctx, "PAYROLL_APPROVED", periodId, {});
    revalidatePath("/fnb/people");
    return { success: true };
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { success: false, error: err instanceof Error ? err.message : "อนุมัติงวดไม่สำเร็จ" };
  }
}
