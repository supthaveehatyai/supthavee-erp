import type { FnbRolePermissionRow } from "@/types/fnb";

export type IamDirectoryRow = {
  userId: string;
  fullName: string;
  nickname: string;
  username: string;
  email: string;
  workspaceRole: string;
  primaryWorkspace: string;
  brandCode: string | null;
  branchCodes: string[];
  isHrManager: boolean;
  hrWorkspaces: string[];
  hrEntities: string[];
  hrBrands: string[];
  hrCanPreparePayroll: boolean;
  hrCanViewExecPrivatePay: boolean;
  mustChangePin: boolean;
  lastLoginAt: string | null;
  isActive: boolean;
};

export type IamAuditRow = {
  id: string;
  createdAt: string;
  actorName: string;
  actionType: string;
  targetName: string;
  workspaceKey: string;
};

export type HoldingEntityOption = { id: string; name: string };

export type HoldingPeopleHub = {
  choltiratLinked: boolean;
  entities: HoldingEntityOption[];
  people: IamDirectoryRow[];
  audits: IamAuditRow[];
};

export type HrDelegationInput = {
  userId: string;
  isHrManager: boolean;
  hrWorkspaces: string[];
  hrEntities: string[];
  hrBrands: string[];
  hrCanPreparePayroll: boolean;
  hrCanViewExecPrivatePay: boolean;
};

export type FnbEmployeeCard = {
  id: string;
  empCode: string;
  fullNameTh: string;
  nickname: string;
  firstNameEn: string;
  lastNameEn: string;
  username: string | null;
  brandCode: string;
  primaryBranchCode: string;
  allowedBranchCodes: string[];
  hireDate: string;
  employmentType: string;
  compensationTier: string;
  basePayRate: number | null;
  positionAllowance: number | null;
  diligenceAllowance: number | null;
  isSsoEnrolled: boolean;
  bankAccountNo: string | null;
  hasSystemLogin: boolean;
  userId: string | null;
  employmentStatus: string;
  hidePay: boolean;
  systemRole: string;
  phone: string;
  email: string;
  registeredAddress: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  nationalId: string;
  lineUserId: string;
  lineDisplayName: string;
  bankName: string;
  bankAccountName: string;
  hasIdCard: boolean;
  hasBankBook: boolean;
  titleTh?: string;
  birthDate?: string;
  idCardExpiryDate?: string;
  isLifetimeIdCard?: boolean;
  execAllowedBrands?: Array<"LUCKY_CUP" | "CHATORN">;
  bankBookPending: boolean;
  scheduledLastWorkDate: string | null;
  exitUniformReturned: boolean;
  exitHandoverNote: string;
};

export type FnbBranchChoice = { code: string; name: string; brand: string; status?: string };

export type FnbPeoplePayload = {
  activeBrand: "LUCKY_CUP" | "CHATORN";
  brands: Array<"LUCKY_CUP" | "CHATORN">;
  branches: FnbBranchChoice[];
  employees: FnbEmployeeCard[];
  canSetTier: boolean;
  canApprovePayroll: boolean;
  canEditRolePermissions: boolean;
  actorName: string;
  roles: FnbRolePermissionRow[];
};

export type FnbPayrollDraftLine = {
  employeeId: string;
  name: string;
  employmentType: string;
  baseRate: number;
  isSso: boolean;
  hoursOrDays: number;
  otPay: number;
  salesCommission: number;
  diligenceBonus: number;
  positionAllowance: number;
  otherDeduction: number;
  branchCode: string;
  compensationTier: string;
  payNote: string;
  paidFromBankAccountId?: string | null;
  paidFromBankLabel?: string;
};

export type FnbPayrollBundle = {
  periodId: string | null;
  status: string;
  lines: FnbPayrollDraftLine[];
  pendingShiftRequestsCount: number;
};
