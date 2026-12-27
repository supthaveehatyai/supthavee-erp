/**
 * Dynamic RBAC path ↔ module mapping.
 * Safe for Server (Layout / Auth Guard) and Client (nav filter).
 */

import {
  ERP_MODULE_KEYS,
  ERP_MODULE_LABELS,
  SUPTHAVEE_GUARDRAIL_KEYS,
  SUPTHAVEE_SUB_MODULE_KEYS,
  type AccessibleModules,
  type ErpModuleKey,
  type SupthaveeGuardrailKey,
  type SupthaveeSubModuleKey,
} from "@/types/rbac";

export { ERP_MODULE_KEYS, ERP_MODULE_LABELS };
export type { AccessibleModules, ErpModuleKey };

export const ALL_MODULES_GRANTED: AccessibleModules = {
  sales: true,
  purchases: true,
  inventory: true,
  finance: true,
  settings: true,
  production: true,
};

export const ALL_MODULES_DENIED: AccessibleModules = {
  sales: false,
  purchases: false,
  inventory: false,
  finance: false,
  settings: false,
  production: false,
};

/**
 * Prefixes gated by each module.
 * Example: `/sales/*` requires `accessible_modules.sales === true`.
 */
export const MODULE_PATH_PREFIXES: Record<ErpModuleKey, readonly string[]> = {
  sales: ["/sales"],
  purchases: ["/purchases"],
  inventory: ["/inventory"],
  production: ["/production"],
  finance: [
    "/finance",
    "/expenses",
    "/tax",
    "/accounting-periods",
    "/approvals",
    "/fixed-assets",
  ],
  settings: ["/settings"],
};

/** Login / OAuth callback — skip session guards and never redirect away */
export const AUTH_PATH_PREFIXES = ["/login", "/auth", "/change-pin"] as const;

export function isAuthPath(pathname: string): boolean {
  const path = pathname.trim();
  return AUTH_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

export function isPublicOnboardPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return path === "/onboard/fnb" || path.startsWith("/onboard/fnb/");
}

export function isLiffPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return path === "/liff" || path.startsWith("/liff/");
}

/** LINE OA webhooks stay public. Holding channels must not inherit the ERP login redirect. */
export function isPublicLineWebhookPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return (
    path === "/api/line/webhook" ||
    path.startsWith("/api/line/webhook/") ||
    path.startsWith("/api/line/holding/")
  );
}

export function isHoldingWorkspacePath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return (
    path === "/holding" ||
    path.startsWith("/holding/") ||
    path === "/fnb" ||
    path.startsWith("/fnb/") ||
    path === "/property" ||
    path.startsWith("/property/") ||
    path === "/plantation" ||
    path.startsWith("/plantation/")
  );
}

const PUBLIC_OR_UNGATED_PREFIXES = [...AUTH_PATH_PREFIXES, "/forbidden"] as const;

const SUB_MODULE_PATH_RULES: { prefix: string; key: SupthaveeSubModuleKey }[] = [
  { prefix: "/dashboard/procurement", key: "purchases_gr" },
  { prefix: "/procurement", key: "purchases_gr" },
  { prefix: "/profit-analysis", key: "profit_analysis" },
  { prefix: "/reports", key: "profit_analysis" },
  { prefix: "/sales/mobile-pos", key: "sales_mobile_pos" },
  { prefix: "/sales/catalog", key: "sales_catalog" },
  { prefix: "/sales/reconcile", key: "sales_reconcile" },
  { prefix: "/sales", key: "sales_documents" },
  { prefix: "/contacts", key: "contacts_master" },
  { prefix: "/products", key: "products_master" },
  { prefix: "/purchases", key: "purchases_gr" },
  { prefix: "/inventory", key: "inventory_ledger" },
  { prefix: "/production", key: "production_kanban" },
  { prefix: "/finance/deposits", key: "finance_customer_deposits" },
  { prefix: "/finance/tax-reports", key: "finance_tax_periods" },
  { prefix: "/finance/reports", key: "finance_tax_periods" },
  { prefix: "/tax", key: "finance_tax_periods" },
  { prefix: "/accounting-periods", key: "finance_tax_periods" },
  { prefix: "/approvals", key: "finance_tax_periods" },
  { prefix: "/finance/payroll", key: "finance_payroll" },
  { prefix: "/finance", key: "finance_ap_ar" },
  { prefix: "/expenses", key: "finance_ap_ar" },
  { prefix: "/fixed-assets", key: "finance_ap_ar" },
  { prefix: "/settings", key: "settings_system" },
  { prefix: "/audit-logs", key: "settings_system" },
  { prefix: "/knowledge-base", key: "settings_system" },
  { prefix: "/dashboard", key: "dashboard_overview" },
  { prefix: "/", key: "dashboard_overview" },
];

const HOME_PATH_CANDIDATES = [
  "/dashboard",
  "/sales/mobile-pos",
  "/sales/reconcile",
  "/sales",
  "/inventory/ledger",
  "/dashboard/procurement/goods-receipt",
  "/production/kanban",
  "/sales/catalog",
  "/finance/ap-ar",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAdminRoleCode(roleCode: string | null | undefined): boolean {
  return String(roleCode ?? "").trim().toLowerCase() === "admin";
}

function emptySubModules(): Record<SupthaveeSubModuleKey, boolean> {
  return Object.fromEntries(
    SUPTHAVEE_SUB_MODULE_KEYS.map((key) => [key, false]),
  ) as Record<SupthaveeSubModuleKey, boolean>;
}

function emptyGuardrails(): Record<SupthaveeGuardrailKey, boolean> {
  return Object.fromEntries(
    SUPTHAVEE_GUARDRAIL_KEYS.map((key) => [key, false]),
  ) as Record<SupthaveeGuardrailKey, boolean>;
}

function allSubModulesGranted(): Record<SupthaveeSubModuleKey, boolean> {
  return Object.fromEntries(
    SUPTHAVEE_SUB_MODULE_KEYS.map((key) => [key, true]),
  ) as Record<SupthaveeSubModuleKey, boolean>;
}

function allGuardrailsGranted(): Record<SupthaveeGuardrailKey, boolean> {
  return Object.fromEntries(
    SUPTHAVEE_GUARDRAIL_KEYS.map((key) => [key, true]),
  ) as Record<SupthaveeGuardrailKey, boolean>;
}

function readBooleanMap<K extends string>(
  raw: unknown,
  keys: readonly K[],
): Record<K, boolean> {
  const next = Object.fromEntries(keys.map((key) => [key, false])) as Record<K, boolean>;
  if (!isPlainObject(raw)) return next;
  for (const key of keys) {
    next[key] = raw[key] === true;
  }
  return next;
}

function syncLegacyModulesFromSub(
  sub: Record<SupthaveeSubModuleKey, boolean>,
): Record<ErpModuleKey, boolean> {
  return {
    sales:
      sub.sales_mobile_pos ||
      sub.sales_catalog ||
      sub.sales_documents ||
      sub.sales_reconcile,
    purchases: sub.purchases_gr,
    inventory: sub.inventory_ledger || sub.products_master,
    production: sub.production_kanban,
    finance:
      sub.finance_customer_deposits ||
      sub.finance_ap_ar ||
      sub.finance_tax_periods ||
      sub.finance_payroll,
    settings: sub.settings_system,
  };
}

function defaultLandingForRole(roleCode: string | null | undefined): string {
  const role = normalizeRoleCode(roleCode);
  if (role === "store_pos") return "/sales/mobile-pos";
  if (role === "accountant") return "/sales/reconcile";
  if (TECHNICIAN_HOME_ROLES.has(role)) return "/production/kanban";
  if (role === "warehouse") return "/inventory/ledger";
  if (role === "finance") return "/finance/ap-ar";
  if (role === "sales") return "/sales";
  return "/dashboard";
}

function defaultSubModulesForRole(
  roleCode: string | null | undefined,
  six: Record<ErpModuleKey, boolean>,
): Record<SupthaveeSubModuleKey, boolean> {
  const role = normalizeRoleCode(roleCode);
  const sub = emptySubModules();

  if (role === "store_pos") {
    sub.sales_mobile_pos = true;
    sub.sales_catalog = true;
    return sub;
  }

  if (TECHNICIAN_HOME_ROLES.has(role) && !six.sales && !six.finance && !six.settings) {
    sub.production_kanban = six.production || true;
    return sub;
  }

  if (six.sales) {
    sub.sales_documents = true;
    sub.sales_catalog = true;
    sub.contacts_master = true;
    sub.sales_mobile_pos = role === "sales" || role === "manager" || role === "admin";
    sub.finance_customer_deposits = true;
  }
  if (six.purchases) sub.purchases_gr = true;
  if (six.inventory) {
    sub.inventory_ledger = true;
    sub.products_master = true;
  }
  if (six.production) sub.production_kanban = true;
  if (six.finance) {
    sub.finance_ap_ar = true;
    sub.finance_tax_periods = true;
    sub.finance_payroll = true;
    sub.finance_customer_deposits = true;
    sub.profit_analysis = true;
    sub.dashboard_overview = true;
  }
  if (six.settings) sub.settings_system = true;
  if (six.sales || six.purchases || six.inventory || six.finance || six.settings) {
    sub.dashboard_overview = true;
  }

  if (role === "accountant") {
    sub.sales_reconcile = true;
    sub.sales_documents = true;
    sub.contacts_master = true;
    sub.products_master = true;
    sub.dashboard_overview = true;
    sub.profit_analysis = true;
    sub.finance_ap_ar = true;
    sub.finance_tax_periods = true;
    sub.finance_customer_deposits = true;
  }

  if (role === "sales") {
    sub.sales_reconcile = false;
    sub.profit_analysis = false;
    sub.finance_payroll = false;
    sub.finance_ap_ar = false;
    sub.finance_customer_deposits = true;
    sub.sales_documents = true;
    sub.sales_catalog = true;
    sub.contacts_master = true;
    sub.dashboard_overview = true;
  }

  if (role === "warehouse") {
    sub.inventory_ledger = true;
    sub.products_master = true;
    sub.purchases_gr = six.purchases;
    sub.dashboard_overview = true;
  }

  if (role === "manager") {
    sub.dashboard_overview = true;
    sub.profit_analysis = true;
    sub.sales_documents = true;
    sub.sales_catalog = true;
    sub.contacts_master = true;
    sub.products_master = true;
    sub.sales_reconcile = true;
  }

  return sub;
}

function defaultGuardrailsForRole(
  roleCode: string | null | undefined,
  six: Record<ErpModuleKey, boolean>,
): Record<SupthaveeGuardrailKey, boolean> {
  const role = normalizeRoleCode(roleCode);
  const rails = emptyGuardrails();
  if (role === "store_pos") {
    rails.can_edit_price_discount = true;
    return rails;
  }
  if (TECHNICIAN_HOME_ROLES.has(role)) return rails;
  if (role === "accountant" || role === "finance" || role === "manager") {
    rails.can_view_cost_price = true;
    rails.can_issue_official_doc = true;
    rails.can_void_issued_doc = role !== "accountant";
    rails.can_edit_price_discount = role === "manager";
    rails.can_approve_within_limit = true;
    rails.can_export_accounting = true;
    rails.can_manage_users_roles = false;
    return rails;
  }
  if (six.sales) {
    rails.can_issue_official_doc = true;
    rails.can_edit_price_discount = true;
  }
  if (six.finance) {
    rails.can_view_cost_price = true;
    rails.can_export_accounting = true;
    rails.can_approve_within_limit = true;
  }
  if (six.settings) rails.can_manage_users_roles = true;
  return rails;
}

function withMatrix(
  six: Record<ErpModuleKey, boolean>,
  sub: Record<SupthaveeSubModuleKey, boolean>,
  rails: Record<SupthaveeGuardrailKey, boolean>,
  landing: string | null,
): AccessibleModules {
  return {
    ...six,
    sub_modules: sub,
    guardrails: rails,
    default_landing_path: landing,
  };
}

function adminMatrix(): AccessibleModules {
  return withMatrix(
    { ...ALL_MODULES_GRANTED },
    allSubModulesGranted(),
    allGuardrailsGranted(),
    "/dashboard",
  );
}

/**
 * Parse `app_roles.accessible_modules` JSONB.
 * Admin always receives full access. Null/legacy JSON → all granted
 * so existing roles are not locked out until the matrix is saved.
 */
export function parseAccessibleModules(
  raw: unknown,
  roleCode?: string | null,
): AccessibleModules {
  if (isAdminRoleCode(roleCode)) {
    return adminMatrix();
  }

  if (raw == null) {
    if (normalizeRoleCode(roleCode) === "store_pos" || isTechnicianRole(roleCode)) {
      const six = { ...ALL_MODULES_DENIED };
      if (isTechnicianRole(roleCode)) six.production = true;
      if (normalizeRoleCode(roleCode) === "store_pos") six.sales = true;
      const sub = defaultSubModulesForRole(roleCode, six);
      return withMatrix(
        syncLegacyModulesFromSub(sub),
        sub,
        defaultGuardrailsForRole(roleCode, six),
        defaultLandingForRole(roleCode),
      );
    }
    return withMatrix(
      { ...ALL_MODULES_GRANTED },
      allSubModulesGranted(),
      allGuardrailsGranted(),
      "/dashboard",
    );
  }

  if (typeof raw === "string") {
    try {
      return parseAccessibleModules(JSON.parse(raw), roleCode);
    } catch {
      return parseAccessibleModules(null, roleCode);
    }
  }

  if (!isPlainObject(raw)) {
    return parseAccessibleModules(null, roleCode);
  }

  const six: Record<ErpModuleKey, boolean> = { ...ALL_MODULES_DENIED };
  for (const key of ERP_MODULE_KEYS) {
    six[key] = raw[key] === true;
  }
  applyProductionFallback(raw, roleCode, six);

  const landingRaw = raw.default_landing_path;
  const landing =
    typeof landingRaw === "string" && landingRaw.trim()
      ? landingRaw.trim()
      : defaultLandingForRole(roleCode);

  if (isPlainObject(raw.sub_modules)) {
    const sub = readBooleanMap(raw.sub_modules, SUPTHAVEE_SUB_MODULE_KEYS);
    const rails = isPlainObject(raw.guardrails)
      ? readBooleanMap(raw.guardrails, SUPTHAVEE_GUARDRAIL_KEYS)
      : defaultGuardrailsForRole(roleCode, six);
    return withMatrix(syncLegacyModulesFromSub(sub), sub, rails, landing);
  }

  const sub = defaultSubModulesForRole(roleCode, six);
  const rails = isPlainObject(raw.guardrails)
    ? readBooleanMap(raw.guardrails, SUPTHAVEE_GUARDRAIL_KEYS)
    : defaultGuardrailsForRole(roleCode, six);
  return withMatrix(syncLegacyModulesFromSub(sub), sub, rails, landing);
}

export function normalizeAccessibleModules(
  input: Partial<AccessibleModules> | null | undefined,
  roleCode?: string | null,
): AccessibleModules {
  if (isAdminRoleCode(roleCode)) {
    return adminMatrix();
  }

  const six: Record<ErpModuleKey, boolean> = { ...ALL_MODULES_DENIED };
  for (const key of ERP_MODULE_KEYS) {
    six[key] = input?.[key] === true;
  }

  const landing =
    typeof input?.default_landing_path === "string" && input.default_landing_path.trim()
      ? input.default_landing_path.trim()
      : defaultLandingForRole(roleCode);

  if (input?.sub_modules) {
    const sub = readBooleanMap(input.sub_modules, SUPTHAVEE_SUB_MODULE_KEYS);
    const rails = input.guardrails
      ? readBooleanMap(input.guardrails, SUPTHAVEE_GUARDRAIL_KEYS)
      : defaultGuardrailsForRole(roleCode, six);
    return withMatrix(syncLegacyModulesFromSub(sub), sub, rails, landing);
  }

  const sub = defaultSubModulesForRole(roleCode, six);
  const rails = input?.guardrails
    ? readBooleanMap(input.guardrails, SUPTHAVEE_GUARDRAIL_KEYS)
    : defaultGuardrailsForRole(roleCode, six);
  return withMatrix(syncLegacyModulesFromSub(sub), sub, rails, landing);
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  if (prefix === "/") return pathname === "/";
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** Strip query/hash so nav hrefs like `/finance/deposits?tab=DEP_IN` match. */
export function normalizePathname(pathname: string): string {
  const raw = pathname.trim() || "/";
  const withoutHash = raw.split("#")[0] ?? raw;
  const withoutQuery = withoutHash.split("?")[0] ?? withoutHash;
  if (!withoutQuery) return "/";
  return withoutQuery.length > 1 && withoutQuery.endsWith("/")
    ? withoutQuery.slice(0, -1)
    : withoutQuery;
}

/** รับเงินมัดจำลูกค้า (DEP_IN) — Sales ใช้ได้แม้ไม่มีโมดูล finance */
export function isCustomerDepositPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return path === "/finance/deposits" || path.startsWith("/finance/deposits/");
}

export function canAccessVendorDeposits(
  modules: AccessibleModules | null | undefined,
  roleCode?: string | null,
): boolean {
  if (isAdminRoleCode(roleCode)) return true;
  return parseAccessibleModules(modules, roleCode).finance === true;
}

export function canAccessCustomerDeposits(
  modules: AccessibleModules | null | undefined,
  roleCode?: string | null,
): boolean {
  if (isAdminRoleCode(roleCode)) return true;
  const granted = parseAccessibleModules(modules, roleCode);
  if (granted.sub_modules) {
    return granted.sub_modules.finance_customer_deposits === true;
  }
  return granted.sales === true || granted.finance === true;
}

export const REPORT_CENTER_PATH = "/finance/tax-reports";

/** บัตรสต็อก — เมนูคลังและ Auth Guard ใช้ path นี้เท่านั้น */
export const STOCK_CARD_PATH = "/inventory/ledger";

/**
 * Phase 20 — บทบาทที่เปิด Report Center ได้โดยตรง
 * (admin / finance / manager / accountant ตาม seed บัญชีภาษี)
 */
export const REPORT_CENTER_ALLOWED_ROLES = [
  "admin",
  "finance",
  "manager",
  "accountant",
] as const;

/** พนักงานหน้างาน — ห้ามเข้าถึงทะเบียนภาษี/เอกสารการเงินเด็ดขาด */
export const REPORT_CENTER_DENIED_ROLES = [
  "sales",
  "store",
  "store_pos",
  "cashier",
  "warehouse",
  "screen_printer",
  "embroiderer",
  "seamstress",
] as const;

export function isReportCenterPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return (
    path === REPORT_CENTER_PATH || path.startsWith(`${REPORT_CENTER_PATH}/`)
  );
}

function normalizeRoleCode(roleCode: string | null | undefined): string {
  return String(roleCode ?? "")
    .trim()
    .toLowerCase();
}

/** บทบาทที่ถ้า JSON เก่ายังไม่มีคีย์ production ให้เปิดงานผลิตเป็นค่าเริ่มต้น */
const PRODUCTION_DEFAULT_TRUE_ROLES = new Set([
  "embroiderer",
  "seamstress",
  "screen_printer",
  "warehouse",
  "sales",
  "admin",
]);

const TECHNICIAN_HOME_ROLES = new Set([
  "embroiderer",
  "seamstress",
  "screen_printer",
]);

function applyProductionFallback(
  raw: Record<string, unknown>,
  roleCode: string | null | undefined,
  next: AccessibleModules,
): void {
  if (Object.prototype.hasOwnProperty.call(raw, "production")) return;
  const role = normalizeRoleCode(roleCode);
  if (PRODUCTION_DEFAULT_TRUE_ROLES.has(role)) {
    next.production = true;
  }
}

export function isTechnicianRole(roleCode: string | null | undefined): boolean {
  return TECHNICIAN_HOME_ROLES.has(normalizeRoleCode(roleCode));
}

/**
 * ช่างที่เปิดได้แค่งานผลิต ไม่มีสิทธิ์แดชบอร์ด — ส่งไป Kanban แทนหน้า Forbidden
 */
export function prefersProductionKanbanHome(
  roleCode: string | null | undefined,
  modules: AccessibleModules | null | undefined,
): boolean {
  if (!isTechnicianRole(roleCode)) return false;
  const granted = parseAccessibleModules(modules, roleCode);
  const hasOfficeModule =
    granted.sales ||
    granted.purchases ||
    granted.inventory ||
    granted.finance ||
    granted.settings;
  return granted.production === true && !hasOfficeModule;
}

/**
 * Report Center gate — Zero Trust
 * 1) บล็อกบทบาทหน้างาน (Sales / Store / Warehouse / ช่าง) แม้ finance module = true
 * 2) อนุญาต admin / finance / manager / accountant
 * 3) บทบาทอื่นต้องมี `app_roles.accessible_modules.finance === true`
 */
export function canAccessReportCenter(
  modules: AccessibleModules | null | undefined,
  roleCode?: string | null,
): boolean {
  if (isAdminRoleCode(roleCode)) return true;

  const role = normalizeRoleCode(roleCode);
  if (!role) return false;
  if ((REPORT_CENTER_DENIED_ROLES as readonly string[]).includes(role)) {
    return false;
  }
  if ((REPORT_CENTER_ALLOWED_ROLES as readonly string[]).includes(role)) {
    return true;
  }

  return parseAccessibleModules(modules, roleCode).finance === true;
}

export function resolveModuleForPath(pathname: string): ErpModuleKey | null {
  const path = normalizePathname(pathname);
  for (const key of ERP_MODULE_KEYS) {
    if (MODULE_PATH_PREFIXES[key].some((prefix) => matchesPrefix(path, prefix))) {
      return key;
    }
  }
  return null;
}

export function resolveSupthaveeSubModuleForPath(
  pathname: string,
): SupthaveeSubModuleKey | null {
  const path = normalizePathname(pathname);
  const ranked = [...SUB_MODULE_PATH_RULES].sort(
    (left, right) => right.prefix.length - left.prefix.length,
  );
  for (const rule of ranked) {
    if (matchesPrefix(path, rule.prefix)) return rule.key;
  }
  return null;
}

export function canAccessSupthaveeSubModule(
  modules: AccessibleModules | null | undefined,
  roleCode: string | null | undefined,
  subKey: SupthaveeSubModuleKey,
): boolean {
  if (isAdminRoleCode(roleCode)) return true;
  const granted = parseAccessibleModules(modules, roleCode);
  return granted.sub_modules?.[subKey] === true;
}

export function hasSupthaveeGuardrail(
  modules: AccessibleModules | null | undefined,
  roleCode: string | null | undefined,
  guardrailKey: SupthaveeGuardrailKey,
): boolean {
  if (isAdminRoleCode(roleCode)) return true;
  const granted = parseAccessibleModules(modules, roleCode);
  return granted.guardrails?.[guardrailKey] === true;
}

export function resolveSupthaveeHomePath(
  roleCode: string | null | undefined,
  modules: AccessibleModules | null | undefined,
  customLandingPath?: string | null,
): string {
  const granted = parseAccessibleModules(modules, roleCode);
  const custom = String(customLandingPath ?? "").trim();
  if (custom && canAccessPath(custom, granted, roleCode)) return custom;
  const roleLanding = String(granted.default_landing_path ?? "").trim();
  if (roleLanding && canAccessPath(roleLanding, granted, roleCode)) return roleLanding;
  for (const candidate of HOME_PATH_CANDIDATES) {
    if (canAccessPath(candidate, granted, roleCode)) return candidate;
  }
  return "/forbidden";
}

export function suggestSupthaveeRoleDefaults(roleCode: string | null | undefined): {
  dataAccessScope: "ALL" | "TEAM" | "OWN";
  canViewCostPrice: boolean;
  defaultLandingPath: string;
} {
  const role = normalizeRoleCode(roleCode);
  if (role === "admin" || role === "manager") {
    return { dataAccessScope: "ALL", canViewCostPrice: true, defaultLandingPath: "/dashboard" };
  }
  if (role === "accountant") {
    return {
      dataAccessScope: "ALL",
      canViewCostPrice: true,
      defaultLandingPath: "/sales/reconcile",
    };
  }
  if (role === "finance") {
    return {
      dataAccessScope: "ALL",
      canViewCostPrice: true,
      defaultLandingPath: "/finance/ap-ar",
    };
  }
  if (role === "store_pos") {
    return {
      dataAccessScope: "OWN",
      canViewCostPrice: false,
      defaultLandingPath: "/sales/mobile-pos",
    };
  }
  if (TECHNICIAN_HOME_ROLES.has(role)) {
    return {
      dataAccessScope: "OWN",
      canViewCostPrice: false,
      defaultLandingPath: "/production/kanban",
    };
  }
  if (role === "warehouse") {
    return {
      dataAccessScope: "OWN",
      canViewCostPrice: false,
      defaultLandingPath: "/inventory/ledger",
    };
  }
  if (role === "sales") {
    return { dataAccessScope: "OWN", canViewCostPrice: false, defaultLandingPath: "/sales" };
  }
  return {
    dataAccessScope: role === "admin" ? "ALL" : "OWN",
    canViewCostPrice: false,
    defaultLandingPath: defaultLandingForRole(role),
  };
}

export function suggestRoleFromPositionTitle(positionTitle: string | null | undefined): string {
  const title = String(positionTitle ?? "").trim();
  if (/ประจำร้าน|แคชเชียร์|หน้าร้าน/.test(title)) return "store_pos";
  if (/บัญชี/.test(title)) return "accountant";
  if (/คลัง/.test(title)) return "warehouse";
  if (/ปัก/.test(title)) return "embroiderer";
  if (/สกรีน/.test(title)) return "screen_printer";
  if (/เย็บ/.test(title)) return "seamstress";
  if (/ขาย/.test(title)) return "sales";
  return "sales";
}

export function isUngatedPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return PUBLIC_OR_UNGATED_PREFIXES.some((prefix) => matchesPrefix(path, prefix));
}

/**
 * Auth Guard: deny when the URL belongs to a module that is false
 * on the current role's `accessible_modules`.
 * ข้อยกเว้น: `/finance/deposits*` เปิดได้เมื่อ sales หรือ finance เป็น true
 */
export function canAccessPath(
  pathname: string,
  modules: AccessibleModules | null | undefined,
  roleCode?: string | null,
): boolean {
  const path = normalizePathname(pathname);
  if (
    (path === "/" || path === "/dashboard") &&
    prefersProductionKanbanHome(roleCode, modules)
  ) {
    return false;
  }
  if (isUngatedPath(path)) return true;
  if (isAdminRoleCode(roleCode)) return true;

  const granted = parseAccessibleModules(modules, roleCode);
  const subKey = resolveSupthaveeSubModuleForPath(path);
  if (subKey) {
    if (!canAccessSupthaveeSubModule(granted, roleCode, subKey)) return false;
    if (isReportCenterPath(path)) {
      return canAccessReportCenter(granted, roleCode);
    }
    return true;
  }
  if (isReportCenterPath(path)) {
    return canAccessReportCenter(granted, roleCode);
  }
  if (isCustomerDepositPath(path) && canAccessCustomerDeposits(granted, roleCode)) {
    return true;
  }

  const moduleKey = resolveModuleForPath(path);
  if (!moduleKey) return true;

  return granted[moduleKey] === true;
}

/** Nav visibility — ตรวจ canAccessPath เป็นหลัก เพื่อไม่ให้โมดูล sales เปิดเมนูชนยอดโดยอัตโนมัติ */
export function canSeeNavItem(
  href: string,
  modules: AccessibleModules | null | undefined,
  roleCode?: string | null,
  requiresModule?: ErpModuleKey | null,
  requiresReportCenter?: boolean,
): boolean {
  if (isAdminRoleCode(roleCode)) return true;
  if (requiresReportCenter || isReportCenterPath(href)) {
    return canAccessPath(href, modules, roleCode) && canAccessReportCenter(modules, roleCode);
  }
  void requiresModule;
  return canAccessPath(href, modules, roleCode);
}
