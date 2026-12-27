/**
 * Dynamic RBAC — Permission Matrix types (Phase 10 + Phase 34.98).
 * Kept outside `"use server"` modules.
 */

export const ERP_MODULE_KEYS = [
  "sales",
  "purchases",
  "inventory",
  "finance",
  "settings",
  "production",
] as const;

export type ErpModuleKey = (typeof ERP_MODULE_KEYS)[number];

export const SUPTHAVEE_SUB_MODULE_KEYS = [
  "dashboard_overview",
  "profit_analysis",
  "sales_mobile_pos",
  "sales_catalog",
  "sales_documents",
  "contacts_master",
  "products_master",
  "purchases_gr",
  "inventory_ledger",
  "production_kanban",
  "sales_reconcile",
  "finance_customer_deposits",
  "finance_ap_ar",
  "finance_tax_periods",
  "finance_payroll",
  "settings_system",
] as const;

export type SupthaveeSubModuleKey = (typeof SUPTHAVEE_SUB_MODULE_KEYS)[number];

export const SUPTHAVEE_GUARDRAIL_KEYS = [
  "can_view_cost_price",
  "can_issue_official_doc",
  "can_void_issued_doc",
  "can_edit_price_discount",
  "can_approve_within_limit",
  "can_export_accounting",
  "can_manage_users_roles",
] as const;

export type SupthaveeGuardrailKey = (typeof SUPTHAVEE_GUARDRAIL_KEYS)[number];

export const SUPTHAVEE_SUB_MODULE_LABELS: Record<SupthaveeSubModuleKey, string> = {
  dashboard_overview: "แดชบอร์ดภาพรวมบริษัท (/dashboard)",
  profit_analysis: "วิเคราะห์กำไรขั้นต้น & ต้นทุน TAS 2 (/profit-analysis, /reports)",
  sales_mobile_pos: "ขายปลีกหน้าร้านบนมือถือ — สร้างร่าง ABB & โชว์ QR (/sales/mobile-pos)",
  sales_catalog: "แคตตาล็อกรูปสินค้า & เช็กสต็อกพร้อมขาย (/sales/catalog)",
  sales_documents: "เปิดบิลขาย B2B / ใบเสนอราคา / ใบสั่งขาย / ออกเลขบิล (/sales, /sales/create, /sales/orders)",
  contacts_master: "ทะเบียนลูกค้า & คู่ค้า (/contacts)",
  products_master: "สินค้าและราคา — Product Matrix & วัตถุดิบ (/products)",
  purchases_gr: "รับสินค้าอัจฉริยะ (OCR) & เอกสารซื้อตั้งหนี้ (/purchases, /dashboard/procurement)",
  inventory_ledger: "บัตรสต็อก (Stock Card) & ปรับปรุงสต็อก (/inventory)",
  production_kanban: "บอร์ดคิวงานผลิต Kanban ปัก/สกรีน/เย็บ (/production/kanban)",
  sales_reconcile: "ชนยอด Statement ธนาคารกรุงไทย (/sales/reconcile)",
  finance_customer_deposits: "รับเงินมัดจำลูกค้า DEP_IN (/finance/deposits)",
  finance_ap_ar: "รับ-จ่ายชำระหนี้, ใบวางบิล, ค่าใช้จ่าย & สินทรัพย์ถาวร (/finance/*, /expenses, /fixed-assets)",
  finance_tax_periods: "ศูนย์รายงานภาษี (ภ.พ.30 / 50 ทวิ), ศูนย์อนุมัติ & ปิดงวดบัญชี (/finance/tax-reports, /tax, /accounting-periods, /approvals)",
  finance_payroll: "ระบบเงินเดือน & ประกันสังคมทรัพย์ทวี (/finance/payroll)",
  settings_system: "ตั้งค่าข้อมูลบริษัท, Master Data, จัดการผู้ใช้งาน & Audit Logs (/settings, /audit-logs)",
};

export const SUPTHAVEE_SUB_MODULE_GROUPS: {
  title: string;
  keys: readonly SupthaveeSubModuleKey[];
}[] = [
  {
    title: "ภาพรวม & ผู้บริหาร",
    keys: ["dashboard_overview", "profit_analysis"],
  },
  {
    title: "การขาย & หน้าร้าน",
    keys: ["sales_mobile_pos", "sales_catalog", "sales_documents", "contacts_master"],
  },
  {
    title: "สินค้า จัดซื้อ & คลังสินค้า",
    keys: ["products_master", "purchases_gr", "inventory_ledger"],
  },
  {
    title: "โรงงาน & งานผลิต",
    keys: ["production_kanban"],
  },
  {
    title: "บัญชี การเงิน & ภาษี",
    keys: [
      "sales_reconcile",
      "finance_customer_deposits",
      "finance_ap_ar",
      "finance_tax_periods",
      "finance_payroll",
    ],
  },
  {
    title: "ตั้งค่าระบบ & ความปลอดภัย",
    keys: ["settings_system"],
  },
];

export const SUPTHAVEE_GUARDRAIL_LABELS: Record<SupthaveeGuardrailKey, string> = {
  can_view_cost_price: "เห็นราคาทุนซื้อ (TAS 2) และกำไรขั้นต้นในหน้าสินค้า/เอกสารขาย",
  can_issue_official_doc: "กดออกเลขที่เอกสารทางการ (ISSUED) และตัดสต็อกจริงได้ (หากปิด จะส่งเป็นร่าง DRAFT ได้อย่างเดียว)",
  can_void_issued_doc: "ยกเลิกเอกสารที่ออกเลขแล้ว (VOID / คืนสต็อก)",
  can_edit_price_discount: "แก้ไขราคาขายต่อหน่วยหรือให้ส่วนลดพิเศษท้ายบิล",
  can_approve_within_limit: "อนุมัติเอกสาร/ค่าใช้จ่ายตามเพดานวงเงินอนุมัติ (Approval Limit)",
  can_export_accounting: "ส่งออกไฟล์ Excel / PDF รายงานภาษีและทะเบียนรับ-จ่ายส่งสำนักงานบัญชี",
  can_manage_users_roles: "จัดการบัญชีผู้ใช้งาน รีเซ็ต PIN และแก้ไขตารางสิทธิ์บทบาท",
};

export const SUPTHAVEE_LANDING_PATH_OPTIONS = [
  { value: "/dashboard", label: "แดชบอร์ดภาพรวม (/dashboard)" },
  { value: "/sales/mobile-pos", label: "ขายปลีกหน้าร้านบนมือถือ (/sales/mobile-pos)" },
  { value: "/sales", label: "รายการเอกสารขาย (/sales)" },
  { value: "/sales/create", label: "เปิดบิลขาย (/sales/create)" },
  { value: "/sales/catalog", label: "แคตตาล็อกรูป & สต็อก (/sales/catalog)" },
  { value: "/sales/reconcile", label: "ชนยอด Statement กรุงไทย (/sales/reconcile)" },
  { value: "/inventory/ledger", label: "บัตรสต็อกคลังสินค้า (/inventory/ledger)" },
  { value: "/dashboard/procurement/goods-receipt", label: "รับสินค้าอัจฉริยะ OCR (/dashboard/procurement/goods-receipt)" },
  { value: "/production/kanban", label: "บอร์ดคิวงานผลิต Kanban (/production/kanban)" },
  { value: "/finance/ap-ar", label: "บัญชีลูกหนี้-เจ้าหนี้ (/finance/ap-ar)" },
] as const;

export type AccessibleModules = Record<ErpModuleKey, boolean> & {
  sub_modules?: Record<SupthaveeSubModuleKey, boolean>;
  guardrails?: Record<SupthaveeGuardrailKey, boolean>;
  default_landing_path?: string | null;
};

export const ERP_MODULE_LABELS: Record<ErpModuleKey, string> = {
  sales: "ฝ่ายขาย (sales)",
  purchases: "จัดซื้อ (purchases)",
  inventory: "คลังสินค้า (inventory)",
  finance: "การเงิน/บัญชี (finance)",
  settings: "ตั้งค่าระบบ (settings)",
  production: "งานผลิต (production)",
};

/** หัวคอลัมน์ Permission Matrix — รหัสบน / ชื่อไทยล่าง */
export const ERP_MODULE_COLUMN_LABELS: Record<
  ErpModuleKey,
  { code: string; nameTh: string }
> = {
  sales: { code: "SALES", nameTh: "ฝ่ายขาย" },
  purchases: { code: "PURCHASES", nameTh: "จัดซื้อ" },
  inventory: { code: "INVENTORY", nameTh: "คลังสินค้า" },
  finance: { code: "FINANCE", nameTh: "การเงิน" },
  settings: { code: "SETTINGS", nameTh: "ตั้งค่า" },
  production: { code: "PRODUCTION", nameTh: "งานผลิต" },
};

export type RolePermissionRow = {
  role_code: string;
  role_name_th: string;
  description: string | null;
  accessible_modules: AccessibleModules;
  default_landing_path?: string | null;
  sort_order?: number;
  is_system_builtin?: boolean;
};

export type GetRolePermissionsResult =
  | { success: true; data: RolePermissionRow[] }
  | { success: false; error: string; data: RolePermissionRow[] };

export type UpdateRolePermissionsResult =
  | { success: true }
  | { success: false; error: string };
