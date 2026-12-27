/**
 * User Management types — kept outside `"use server"` modules.
 */

export type AppRoleOption = {
  role_code: string;
  role_name_th: string;
  description: string | null;
};

export const DATA_ACCESS_SCOPES = ["ALL", "TEAM", "OWN"] as const;

export type DataAccessScope = (typeof DATA_ACCESS_SCOPES)[number];

export const DATA_ACCESS_SCOPE_LABELS: Record<DataAccessScope, string> = {
  ALL: "ทั้งบริษัท (ALL)",
  TEAM: "เฉพาะทีม/แผนก (TEAM)",
  OWN: "เฉพาะของตนเอง (OWN)",
};

export type SupthaveeEmployeeLinkOption = {
  id: string;
  emp_code: string;
  full_name: string;
  nickname: string | null;
  position_title: string;
  department_type: string;
  is_active: boolean;
  linked_user_id: string | null;
  citizen_id_masked: string | null;
  has_citizen_id: boolean;
  birth_date: string | null;
  id_card_expiry_date: string | null;
  is_lifetime_id_card: boolean;
  address: string | null;
  phone: string | null;
  first_name_en: string | null;
  last_name_en: string | null;
  has_id_card_image: boolean;
};

export type SupthaveeUserGrantMeta = {
  username: string;
  nickname: string | null;
  firstNameEn: string | null;
  lastNameEn: string | null;
  mustChangePin: boolean;
  canViewCostPrice: boolean;
  defaultLandingPath: string | null;
  failedLoginCount: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  workspaces: string[];
  isSuperAdmin: boolean;
  linkedEmployeeId: string | null;
  linkedEmpCode: string | null;
  positionTitle: string | null;
  citizenIdMasked: string | null;
  hasIdCardImage: boolean;
  birthDate: string | null;
  idCardExpiryDate: string | null;
  isLifetimeIdCard: boolean;
  address: string | null;
  phone: string | null;
};

/** Row shape for `public.user_profiles` (RBAC + Soft Delete + PIN + ABAC). */
export type UserProfile = {
  id: string;
  email: string;
  full_name: string;
  role_code: string;
  is_active: boolean | null;
  /** 6-digit PIN snapshot on profile (nullable for legacy rows). */
  pin_code?: string | null;
  data_access_scope: DataAccessScope;
  approval_limit: number;
  created_at: string | null;
  updated_at: string | null;
};

export type ManagedUser = {
  id: string;
  email: string;
  full_name: string;
  role_code: string;
  role_name_th: string;
  is_active: boolean;
  data_access_scope: DataAccessScope;
  approval_limit: number;
  created_at: string | null;
  updated_at: string | null;
};

export type GetUsersResult =
  | { success: true; data: ManagedUser[] }
  | { success: false; error: string; data: ManagedUser[] };

export type GetAppRolesResult =
  | { success: true; data: AppRoleOption[] }
  | { success: false; error: string; data: AppRoleOption[] };

export type CreateUserWithPinResult =
  | { success: true; userId: string }
  | { success: false; error: string };

export type DeactivateUserResult =
  | { success: true }
  | { success: false; error: string };

export type ReactivateUserResult =
  | { success: true }
  | { success: false; error: string };

export type UpdateUserAbacResult =
  | { success: true }
  | { success: false; error: string };

export type UpdateUserProfileResult = UpdateUserAbacResult;

export type UserAbacInput = {
  data_access_scope: DataAccessScope;
  approval_limit: number;
};

/** Update User Profile — Role + ABAC (ITGC / SoD). */
export type UpdateUserProfileInput = UserAbacInput & {
  role_code?: string;
  full_name?: string;
  nickname?: string | null;
  first_name_en?: string | null;
  last_name_en?: string | null;
  can_view_cost_price?: boolean;
  default_landing_path?: string | null;
  linked_employee_id?: string | null;
  citizen_id?: string | null;
  title_th?: string | null;
  birth_date?: string | null;
  id_card_expiry_date?: string | null;
  is_lifetime_id_card?: boolean;
  address?: string | null;
  phone?: string | null;
  staged_id_card_storage_path?: string | null;
  auto_create_employee_if_unlinked?: boolean;
};

export type CreateUserIdentityInput = {
  firstNameEn?: string;
  lastNameEn?: string;
  nickname?: string | null;
  canViewCostPrice?: boolean;
  defaultLandingPath?: string | null;
  linkedEmployeeId?: string | null;
  citizenId?: string | null;
  titleTh?: string | null;
  birthDate?: string | null;
  idCardExpiryDate?: string | null;
  isLifetimeIdCard?: boolean;
  address?: string | null;
  phone?: string | null;
  stagedIdCardStoragePath?: string | null;
  autoCreateEmployeeIfUnlinked?: boolean;
};

/** URL-driven User Profile Form on `/settings/users` (`?profile_user_id=`). */
export const USER_PROFILE_SEARCH_PARAM = "profile_user_id";

/** @deprecated ใช้ CreateUserWithPinResult */
export type InviteUserResult = CreateUserWithPinResult;
