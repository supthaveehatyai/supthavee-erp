export type FnbAuditDiff = { field: string; label: string; oldValue: string; newValue: string };

const MODULE_LABELS: Record<string, string> = {
  MENU_BOM: "🍹 เมนู & สูตรชง",
  ITEM_MASTER: "📦 ทะเบียนวัตถุดิบ & หน่วยนับ",
  APPROVAL_CENTER: "✅ ศูนย์อนุมัติ",
  SHIFT_CLOSING: "🧾 ปิดกะ & เงินสด",
  STORE_OPS: "☀️🌙 เปิด-ปิดร้าน",
  WIP_BAR: "🫖 ต้มเบส & หน้าบาร์",
  INVENTORY_MOVE: "🔁 ย้ายคลังในร้าน",
  STOCK_COUNT: "📋 นับสต็อกรายโซน",
  GOODS_RECEIPT: "🚛 รับของเข้าคลัง",
  BRANCH_LOAN: "🤝 ยืม-โอนข้ามสาขา",
  REIMBURSEMENT: "💸 เบิกเงินคืน",
  SCHEDULE_HR: "🗓️ ตารางกะ & บุคลากร",
};

const TABLE_LABELS: Record<string, string> = {
  menus: "เมนูขาย",
  menu_bom_lines: "บรรทัดสูตรชง",
  store_menu_proposals: "คำขอเมนู",
  items: "วัตถุดิบ",
  item_uom_conversions: "หน่วยนับ",
  shift_closings: "ปิดกะ",
  branch_stock_requests: "ใบยืมสาขา",
  zone_stock_counts: "นับสต็อกโซน",
  internal_zone_transfers: "ย้ายคลังในร้าน",
  goods_receipts: "รับของเข้า",
  store_reimbursements: "เบิกเงินคืน",
  wip_batches: "รอบต้มเบส",
  employees: "พนักงาน",
  wfm_shift_requests: "คำขอกะ",
};

const FIELD_LABELS: Record<string, string> = {
  retail_price: "ราคาขายหน้าร้าน",
  lineman_price: "ราคา LineMan",
  grab_price: "ราคา Grab",
  status: "สถานะ",
  verification_status: "สถานะ",
  governance_status: "สถานะ",
  approval_status: "สถานะ",
  bom_approval_status: "สถานะสูตร",
  counted_qty: "ยอดนับสต็อก",
  total_full_packs_qty: "ยอดนับสต็อก",
  cash_pos_amount: "เงินสดตามสลิป POS",
  actual_drawer_total_cash: "เงินสดจริงในเก๊ะ",
  seven_eleven_deposit_amount: "ยอดนำฝาก 7-Eleven",
  requested_qty: "จำนวนที่ขอ",
  approved_qty: "จำนวนที่อนุมัติ",
  assigned_staff_name: "มอบหมายให้",
  assignment_note: "คำสั่ง/เหตุผลตีกลับ",
  proposed_bom_json: "สูตรชง",
  change_reason: "เหตุผล",
  menu_name_th: "ชื่อเมนู",
  name_th: "ชื่อ",
  count_uom: "หน่วยนับสต็อก",
  recipe_uom: "หน่วยตัดสูตร",
  is_active: "เปิดใช้งาน",
  is_bom_pending: "รอผูกสูตร",
};

const COST_KEYS = /cost|profit|margin|ราคาทุน|unit_cost|waste_cost|moving_avg/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function show(value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "ใช่" : "ไม่ใช่";
  if (typeof value === "number") return value.toLocaleString("th-TH", { maximumFractionDigits: 2 });
  if (Array.isArray(value)) return `${value.length} รายการ`;
  if (typeof value === "object") return "ข้อมูลชุด";
  const text = String(value).trim();
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export function fnbModuleLabel(code: string): string {
  return MODULE_LABELS[code] || code || "โมดูลอื่น";
}

export function fnbTableLabel(table: string): string {
  return TABLE_LABELS[table] || table || "ตาราง";
}

export function fnbActionLabel(action: string): string {
  if (action === "INSERT") return "สร้าง";
  if (action === "UPDATE") return "แก้ไข";
  if (action === "DELETE") return "ลบ";
  return action || "—";
}

export function parseFnbAuditChange(oldData: unknown, newData: unknown, hideCost: boolean): FnbAuditDiff[] {
  const before = asRecord(oldData) || {};
  const after = asRecord(newData) || {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const diffs: FnbAuditDiff[] = [];
  for (const field of keys) {
    if (hideCost && COST_KEYS.test(field)) continue;
    if (field === "id" || field.endsWith("_at") || field === "pin_code") continue;
    const left = before[field];
    const right = after[field];
    if (JSON.stringify(left) === JSON.stringify(right)) continue;
    if (field === "proposed_bom_json") {
      const oldCount = Array.isArray(left) ? left.length : 0;
      const newCount = Array.isArray(right) ? right.length : 0;
      diffs.push({ field, label: "สูตรชง", oldValue: `${oldCount} รายการ`, newValue: `${newCount} รายการ` });
      continue;
    }
    diffs.push({ field, label: FIELD_LABELS[field] || field, oldValue: show(left), newValue: show(right) });
  }
  return diffs;
}

export function redactFnbAuditJson(value: unknown, hideCost: boolean): unknown {
  if (!hideCost || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((row) => redactFnbAuditJson(row, true));
  const next: Record<string, unknown> = {};
  for (const [key, row] of Object.entries(value as Record<string, unknown>)) {
    if (COST_KEYS.test(key)) continue;
    next[key] = redactFnbAuditJson(row, true);
  }
  return next;
}
