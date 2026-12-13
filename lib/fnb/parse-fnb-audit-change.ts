import { formatFnbDateTH, formatTimeHHMM } from "@/lib/utils/fnb-format";

export type FnbAuditDiff = { field: string; label: string; oldValue: string; newValue: string; insertSummary?: boolean };
export type FnbAuditFact = { label: string; value: string };
export type FnbAuditLookups = {
  items: Record<string, { code: string; name: string; uom: string; recipeUom: string; baseUomLabel?: string; isCatchWeight?: boolean; pieceUomLabel?: string; cartonUomLabel?: string }>;
  menus: Record<string, { code: string; name: string; size: string }>;
  prepBases: Record<string, string>;
  locations: Record<string, string>;
  people: Record<string, string>;
};
export type FnbAuditParseInput = { hideCost: boolean; action: string; table: string; lookups: FnbAuditLookups };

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
  goods_receipt_lines: "รายการรับของ",
  store_reimbursements: "เบิกเงินคืน",
  wip_batches: "รอบต้มเบส",
  bar_wip_batches: "งานหน้าบาร์",
  employees: "พนักงาน",
  wfm_shift_requests: "คำขอกะ",
  item_write_offs: "ตัดของเสีย",
  daily_stage_section_confirmations: "เปิด-ปิดร้าน",
  shift_drink_remake_logs: "แจ้งทำเมนูผิด/ชงใหม่",
  daily_equipment_calibrations: "จูนเครื่องเปิดร้าน",
  daily_waste_logs: "เททิ้งปิดร้าน (EOD)",
  daily_shelf_checks: "เช็กสต็อกตู้โชว์ปิดร้าน",
  operation_change_requests: "คำขอแก้ยอดปิดกะ",
};

const FIELD_LABELS: Record<string, string> = {
  counted_qty: "ยอดนับจริง",
  total_full_packs_qty: "ยอดนับจริง",
  carton_qty: "จำนวนลัง",
  loose_pack_qty: "จำนวนเศษแพ็ค",
  open_pack_weight_g: "น้ำหนักเปิดค้าง",
  expected_qty: "ยอดในระบบก่อนนับ",
  opening_qty_ref: "ยอดในระบบก่อนนับ",
  system_qty_before: "ยอดในระบบก่อนนับ",
  shrinkage_diff_qty: "ผลต่างสต็อก",
  audit_status: "สถานะตรวจสอบ",
  nearest_expiry_date: "วันหมดอายุใกล้สุด",
  expiry_date: "วันหมดอายุ",
  lot_expiry_date: "วันหมดอายุ",
  count_stage: "ช่วงที่นับ",
  count_date: "วันที่นับ",
  work_date: "วันที่ทำงาน",
  staff_name: "ผู้บันทึก",
  counted_by_name: "ผู้บันทึก",
  notes: "หมายเหตุ",
  note: "หมายเหตุ",
  audit_note: "หมายเหตุตรวจ",
  net_sales_inc_vat: "ยอดขายสุทธิ",
  gross_sales: "ยอดขายก่อนส่วนลด",
  cash_pos_amount: "เงินสดตามสลิป POS",
  actual_drawer_total_cash: "เงินสดจริงในเก๊ะ",
  drawer_total_cash_counted: "เงินสดจริงในเก๊ะ",
  cash_variance: "ส่วนต่างเงินสด",
  variance_reason: "สาเหตุส่วนต่าง",
  cash_variance_reason: "สาเหตุส่วนต่าง",
  handover_status: "สถานะส่งมอบเงินกะเช้า",
  handover_accepted_by_name: "ผู้รับมอบเงินกะบ่าย",
  handover_receiver_name: "ผู้รับมอบเงินกะบ่าย",
  checker_method: "วิธียืนยันคู่กะ",
  handover_accept_method: "วิธีรับมอบเงินเก๊ะ",
  seven_eleven_deposit_amount: "ยอดฝาก 7-Eleven",
  seven_eleven_fee_thb: "ค่าธรรมเนียม 7-Eleven",
  checker_name: "คู่กะผู้ตรวจทาน",
  maker_name: "ผู้ปิดกะ",
  shift_type: "กะ",
  order_count: "จำนวนบิล",
  qr_amount: "ยอดโอน/QR",
  opening_float_amount: "เงินทอนตั้งต้น",
  cash_handover_to_next_shift: "เงินสดส่งมอบกะถัดไป",
  handover_counted_drawer_cash: "เงินเก๊ะที่ผู้รับนับได้",
  handover_ack_note: "หมายเหตุรับมอบ",
  deposit_channel: "ช่องทางนำฝาก",
  verification_status: "สถานะตรวจทาน",
  full_day_audit_status: "สถานะตรวจปิดวัน",
  sticker_label_text: "ป้ายสติกเกอร์หน้าบาร์",
  brew_portion_mode: "สัดส่วนต้มเบส",
  packs_deducted: "จำนวนที่เบิก",
  expires_at: "วันหมดอายุหน้าบาร์",
  batch_status: "สถานะรอบต้ม",
  pack_uom: "หน่วยที่เบิก",
  opened_by_name: "ผู้เปิดใช้",
  batch_kind: "ประเภทงานบาร์",
  sliced_piece_count: "จำนวนชิ้นที่หั่น",
  actual_usable_qty: "ปริมาณสุทธิที่ใช้ได้จริง",
  waste_qty: "ปริมาณของเสีย/เททิ้ง",
  voided_by_name: "ผู้ยกเลิกรายการ",
  void_reason: "เหตุผลยกเลิกรายการ",
  item_id: "สินค้า",
  edit_reason: "เหตุผลการแก้ไข",
  last_edit_reason: "เหตุผลการแก้ไข",
  override_reason: "เหตุผลเข้าช่วยเหลือ/แก้ไข",
  updated_by_name: "ผู้แก้ไขล่าสุด",
  reported_by_name: "ผู้แจ้ง",
  mistake_staff_name: "ผู้ชงผิด",
  mistake_category: "สาเหตุชงใหม่",
  qty_cups: "จำนวนแก้ว",
  write_off_no: "เลขที่ใบตัดเสีย",
  incident_no: "เลขที่ใบชงใหม่",
  is_destroyed_verified: "ทำลายสภาพแล้ว",
  is_vendor_claimable: "ตั้งเคลมซัพพลายเออร์",
  vendor_claim_status: "สถานะเคลม",
  actual_closing_front_qty: "ยอดนับปิดร้านหน้าตู้",
  expected_closing_qty: "ยอดควรเหลือตามระบบ",
  variance_reason_code: "สาเหตุส่วนต่างหน้าตู้",
  variance_note: "หมายเหตุส่วนต่าง",
  received_qty: "จำนวนรับเข้า",
  qty_received: "จำนวนรับเข้า",
  good_qty: "จำนวนรับเข้า",
  location_code: "จุดจัดเก็บ",
  from_location_code: "จุดจัดเก็บต้นทาง",
  to_location_code: "จุดจัดเก็บปลายทาง",
  requested_qty: "จำนวนที่ขอยืม",
  approved_qty: "จำนวนที่อนุมัติ",
  dispatched_qty: "จำนวนที่ส่งออก",
  remaining_loan_qty: "ยอดค้างคืน",
  due_return_date: "กำหนดส่งคืน",
  reject_reason: "เหตุผลยกเลิก/ปฏิเสธ",
  request_mode: "ประเภทใบ",
  status: "สถานะ",
  governance_status: "สถานะกำกับดูแล",
  approval_status: "สถานะอนุมัติ",
  bom_approval_status: "สถานะสูตร",
  vendor_name: "ซัพพลายเออร์",
  supplier_name: "ซัพพลายเออร์",
  gr_no: "เลขที่ใบรับ",
  qty_in_count_uom: "จำนวน",
  qty: "จำนวน",
  write_off_reason: "สาเหตุตัดของเสีย",
  from_branch_code: "สาขาต้นทาง",
  to_branch_code: "สาขาผู้ขอ",
  item_code: "รหัสสินค้า",
  item_name_th: "ชื่อสินค้า",
  request_no: "เลขที่คำขอ",
  doc_no: "เลขที่เอกสาร",
  menu_name_th: "ชื่อเมนู",
  menu_code: "รหัสเมนู",
  cup_size: "ไซส์",
  retail_price: "ราคาขายหน้าร้าน",
  lineman_price: "ราคา LineMan",
  grab_price: "ราคา Grab",
  is_active: "เปิดใช้งาน",
  is_bom_pending: "รอผูกสูตร",
  nickname: "ชื่อเล่น",
  full_name_th: "ชื่อพนักงาน",
  employment_status: "สถานะพนักงาน",
  section_title_th: "หัวข้อตรวจร้าน",
  stage_code: "ช่วงงาน",
  status_flag: "สถานะ",
  confirmed_by_name: "ผู้ยืนยัน",
  change_reason: "เหตุผล",
  assigned_staff_name: "มอบหมายให้",
  assignment_note: "คำสั่ง/เหตุผลตีกลับ",
  name_th: "ชื่อ",
  count_uom: "หน่วยนับสต็อก",
  short_code: "รหัสสินค้า",
  requested_by_name: "ผู้ขอ",
  lender_note: "หมายเหตุสาขาต้นทาง",
  returned_confirmed_qty: "จำนวนที่รับคืน",
  in_transit_return_qty: "จำนวนที่กำลังส่งคืน",
  damaged_qty: "จำนวนเสียหาย",
  rider_fee_thb: "ค่ารายเดอร์",
  closed_by_name: "ผู้ปิดกะ",
  reason: "เหตุผล",
  request_type: "ประเภทคำขอ",
  target_date: "วันที่ต้องการ",
  display_shelf_life_days: "อายุวางโชว์/เปิดใช้ (วัน)",
  tare_weight_g: "น้ำหนักภาชนะเปล่า",
  specific_gravity: "ความถ่วงจำเพาะ",
  usage_tolerance_pct: "เกณฑ์คลาดเคลื่อน (%)",
  reorder_point_count_qty: "จุดสั่งซื้อขั้นต่ำ",
  temperature: "อุณหภูมิเสิร์ฟ",
  pos_cat_code: "หมวดสลิป POS",
  menu_category: "หมวดเมนู",
  archive_reason: "สาเหตุการพักขาย/ระงับ",
};

const ENUMS: Record<string, string> = {
  OWN_DEVICE_SESSION: "ยืนยันผ่านมือถือตัวเอง",
  SAME_DEVICE_PIN: "กดรหัส PIN บนเครื่องร้าน",
  PENDING_HANDOVER: "รอส่งมอบให้กะบ่าย",
  ACCEPTED_BY_AFTERNOON: "กะบ่ายตรวจรับเงินเก๊ะแล้ว",
  SUBMITTED: "ส่งข้อมูลแล้ว",
  VERIFIED: "คู่กะตรวจยืนยันแล้ว",
  VERIFIED_BY_CO_WORKER: "คู่กะตรวจยืนยันแล้ว",
  PENDING_AUDIT: "รอผู้บริหารสุ่มตรวจ",
  PASSED: "ตรวจผ่านตรงจริง",
  FAILED: "ตรวจไม่ผ่าน",
  PENDING_LENDER: "รอสาขาต้นทางอนุมัติ",
  PENDING_QUORUM: "รอสาขาต้นทางอนุมัติ",
  PENDING_EXEC_ACK: "รอผู้บริหารรับทราบ",
  EXEC_ACKNOWLEDGED: "ผู้บริหารรับทราบแล้ว",
  PENDING_EXEC: "รอผู้บริหารอนุมัติ",
  PENDING_MANAGER: "รอผู้จัดการ",
  PENDING_APPROVAL: "รออนุมัติ",
  PENDING: "รอดำเนินการ",
  APPROVED: "อนุมัติแล้ว",
  QUORUM_APPROVED: "อนุมัติครบองค์ประชุม",
  CANCELLED: "ยกเลิกแล้ว",
  REJECTED: "ปฏิเสธ",
  REQUESTED: "รอส่งของ",
  IN_TRANSIT: "กำลังส่งของ",
  ACTIVE_LOAN: "ยืมค้างคืน",
  RETURN_IN_TRANSIT: "กำลังส่งคืน",
  COMPLETED: "ปิดรายการแล้ว",
  MORNING: "กะเช้า",
  AFTERNOON: "กะบ่าย",
  FULL_DAY: "ปิดวัน",
  OPENING: "เปิดร้าน",
  CLOSING: "ปิดร้าน",
  LOAN: "ยืมสินค้า",
  PERMANENT_TRANSFER: "โอนขาด",
  FRONT_DISPLAY: "หน้าบาร์",
  BACKROOM: "คลังหลังร้าน",
  WAREHOUSE: "ชั้น 2 / โกดัง",
  PCT_25: "ต้ม 25%",
  PCT_50: "ต้ม 50%",
  PCT_75: "ต้ม 75%",
  FULL_RECIPE: "ต้มสูตรเต็ม",
  PREP_BASE: "ต้มเบส",
  OPEN_PACK: "เปิดใช้หน้าบาร์",
  OPEN_ITEM: "เบิกเปิดใช้หน้าบาร์",
  ACTIVE: "กำลังเปิดใช้งาน",
  CONSUMED_EMPTY: "ใช้หมดปกติ (0 ของเสีย)",
  CONSUMED: "ใช้หมดปกติ",
  EXPIRED_DUMPED: "หมดอายุ · ชั่งเคลียร์ทิ้ง",
  VOID: "ยกเลิกรายการ",
  VOIDED: "ยกเลิกรายการแล้ว",
  EXPIRED_DISPLAY: "หมดอายุคาตู้โชว์หน้าร้าน",
  MOLD_SPOILED: "ขึ้นรา / เสียก่อนวันหมดอายุ",
  TRANSIT_BROKEN: "ขนส่งแตกหัก / ชำรุด",
  DROPPED_SPILLED: "ตกหล่น / ทำหกเสียหาย",
  STAFF_HANDLING_DROP: "ตกหล่น / เสียหายระหว่างทำงานหน้าร้าน",
  QUALITY_SENSORY: "กลิ่นหืน / ชื้นนิ่ม / สีหรือรสชาติผิดปกติ",
  WRONG_RECIPE_SWEETNESS: "ชงผิดสูตร/หวานผิด",
  SPILLED: "ทำหก/ตกหล่น",
  CUSTOMER_REMAKE: "ลูกค้าเคลมเปลี่ยนแก้ว",
  SHOT_FAIL: "ช็อต/วัตถุดิบไม่ได้เกณฑ์",
  POS_KEY_ERROR: "คีย์ POS ผิด",
  PENDING_CLAIM: "รอเคลม",
  CLAIMED_REPLACED: "ได้รับของชดเชยแล้ว",
  CLAIMED_CREDIT_NOTE: "ได้รับส่วนลด/ใบลดหนี้แล้ว",
  CLAIM_REJECTED: "เคลมไม่ผ่าน",
  NOT_CLAIMABLE: "ไม่เคลม",
  HALF_LIQUID_FULL_PACK: "ต้มครึ่งหม้อช่วงเย็น (ตัดใบชาเต็มถุง)",
  CYCLE_COUNT: "นับสต็อกตามรอบ",
  PENDING_CO_WORKER: "รอคู่กะตรวจยืนยัน",
  PENDING_MANAGER_SOLO: "รอผู้จัดการตรวจอนุมัติ (เข้ากะคนเดียว)",
  RETURNED_FOR_EDIT: "ส่งกลับให้แก้ไข",
  RETURNED_FOR_FIX: "ตีกลับให้กะเช้าแก้ยอด",
  REJECTED_NEEDS_FIX: "ตีกลับให้แก้ไข",
  NOT_AUDITED: "ยังไม่สุ่มตรวจ",
  PASSED_EXACT: "สุ่มตรวจตรงสลิปทั้งวัน",
  MISMATCH_FOUND: "พบส่วนต่างจากสลิปทั้งวัน",
  HOLD_FOR_AFTERNOON: "เก็บรวมส่งต่อกะบ่าย",
  HOLD_NEXT_SHIFT: "เก็บรอฝากกะถัดไป",
  SEVEN_ELEVEN_EOD: "รวบฝาก 7-Eleven หลังปิดร้าน",
  BANK_DIRECT: "ฝากเข้าบัญชีธนาคาร",
  SAFE_OVERNIGHT: "เก็บเข้าตู้เซฟข้ามคืน",
  PENDING_NEXT_DAY_DEPOSIT: "รอฝากวันถัดไป",
  SEVEN_ELEVEN: "ฝาก 7-Eleven",
  BANK: "โอนเข้าบัญชี",
  CASH: "เงินสด",
  ICE: "เย็น",
  HOT: "ร้อน",
  FRAPPE: "ปั่น",
  READY: "พร้อมเสิร์ฟ",
  PENDING_STORE_SETUP: "รอผูกสูตรหน้าร้าน",
};

const PHOTO_KEYS = ["photo_urls", "open_photo_urls", "slip_image_urls", "delivery_photo_urls", "dispatch_photo_url", "photo_url"];
const HIDDEN = new Set([
  "id", "item_id", "menu_id", "gr_id", "shift_closing_id", "zone_count_id", "legal_entity_id", "display_lot_id",
  "linked_reimbursement_id", "target_menu_id", "pin_code", "brand_code", "branch_code", "created_at", "updated_at", "counted_at",
  "variance_recipe_qty", "system_recipe_qty_before", "total_recipe_qty", "uom_to_recipe_factor", "recipe_qty_per_unit", "packs_per_carton_snapshot",
  ...PHOTO_KEYS,
]);
const SKIP_INSERT_ZERO = new Set(["waste_qty", "pos_sold_qty", "replenished_in_qty", "rider_fee_thb", "transit_damaged_qty"]);
const KEEP_ZERO = new Set(["counted_qty", "total_full_packs_qty", "shrinkage_diff_qty", "cash_variance"]);
const MONEY = /(_thb|_amount|price|sales|variance|fee|deposit|float|cash|payout)$/i;
const COST_KEYS = /cost|profit|margin|ราคาทุน|unit_cost|waste_cost|moving_avg/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function amount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function thaiDate(value: string): string {
  return value
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, year, month, day) => beDate(day, month, Number(year)))
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (_, day, month, year) => beDate(day, month, Number(year)));
}

function beDate(day: string, month: string, year: number): string {
  const shown = year >= 2400 ? year : year + 543;
  return `${day.padStart(2, "0")}/${month.padStart(2, "0")}/${shown}`;
}

const RECIPE_QTY_FIELDS = new Set(["actual_usable_qty", "theoretical_full_qty", "open_pack_recipe_qty", "open_pack_net_recipe_qty", "total_recipe_qty", "system_recipe_qty_before", "variance_recipe_qty", "stock_reversed_qty"]);
const AUDIT_LINE_RANK: Record<string, number> = {
  packs_deducted: 10,
  actual_usable_qty: 20,
  theoretical_full_qty: 21,
  counted_qty: 30,
  total_full_packs_qty: 31,
  sticker_label_text: 40,
  expires_at: 50,
  expiry_date: 51,
  nearest_expiry_date: 52,
  lot_expiry_date: 53,
  batch_status: 60,
  status: 61,
  verification_status: 62,
  handover_status: 63,
  audit_status: 64,
  opened_by_name: 70,
  closed_by_name: 71,
  voided_by_name: 72,
  staff_name: 73,
  counted_by_name: 74,
  maker_name: 75,
  checker_name: 76,
  confirmed_by_name: 77,
  notes: 80,
  note: 81,
  audit_note: 82,
  reason: 83,
  void_reason: 84,
};

function openItemNoise(field: string, payload: Record<string, unknown>, table: string): boolean {
  if (table !== "bar_wip_batches" || text(payload.batch_kind).toUpperCase() !== "OPEN_ITEM") return false;
  if (field === "brew_portion_mode") return true;
  if (field === "pack_uom" && text(payload.packs_deducted)) return true;
  const sliced = amount(payload.sliced_piece_count);
  const packs = amount(payload.packs_deducted);
  return field === "sliced_piece_count" && sliced != null && sliced === packs;
}

function hidden(field: string, payload: Record<string, unknown>, hideCost: boolean, table = ""): boolean {
  if (hideCost && COST_KEYS.test(field)) return true;
  if (HIDDEN.has(field) || field.endsWith("_user_id") || field.endsWith("_employee_id")) return true;
  if (field.endsWith("_json") || field.endsWith("_snapshot")) return true;
  if (field === "zone_code" && payload.location_code) return true;
  if (openItemNoise(field, payload, table)) return true;
  return !FIELD_LABELS[field];
}

function fieldLabel(field: string, table: string, payload: Record<string, unknown>): string {
  if (field === "closed_by_name" && (table === "bar_wip_batches" || table === "wip_batches" || table === "bar_active_sauce_lots")) return "ผู้เคลียร์/ปิดภาชนะ";
  const kind = text(payload.batch_kind).toUpperCase();
  if (field === "batch_status" && kind === "OPEN_ITEM") return "สถานะภาชนะหน้าบาร์";
  if (field === "batch_status" && kind === "PREP_BASE") return "สถานะรอบต้ม";
  if (field === "actual_usable_qty") {
    if (kind === "PREP_BASE") return "ปริมาตรเบสที่ได้จริง";
    if (Number(payload.sliced_piece_count) > 0) return "น้ำหนักเนื้อที่ใช้ได้จริง";
    return "ปริมาณสุทธิที่ใช้ได้จริง";
  }
  return FIELD_LABELS[field] || field;
}

function named(value: string, lookups: FnbAuditLookups): string {
  return lookups.items[value]?.name
    ? `${lookups.items[value].code} ${lookups.items[value].name}`.trim()
    : lookups.menus[value]
      ? `${lookups.menus[value].code} ${lookups.menus[value].name}`.trim()
      : lookups.people[value] || lookups.locations[value] || lookups.prepBases[value] || "";
}

function resolveRecipeUnit(payload: Record<string, unknown>, item?: FnbAuditLookups["items"][string]): string {
  const raw = (text(payload.recipe_uom) || item?.recipeUom || "").toLowerCase();
  if (raw === "g") return "กรัม";
  if (raw === "ml") return "ml";
  if (raw === "pcs") return item?.baseUomLabel || "ชิ้น";
  return item?.baseUomLabel || text(payload.recipe_uom) || item?.recipeUom || "";
}

function present(field: string, value: unknown, payload: Record<string, unknown>, lookups: FnbAuditLookups, table = ""): string {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "ใช่" : "ไม่ใช่";
  const raw = text(value);
  const enumText = ENUMS[raw.toUpperCase()];
  if (enumText) return enumText;
  if (UUID.test(raw)) return named(raw, lookups) || "—";
  if (field.includes("location")) return lookups.locations[raw] || raw;
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const date = formatFnbDateTH(raw);
    const clock = formatTimeHHMM(raw);
    return clock === "—" ? date : `${date} ${clock} น.`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) || /^\d{1,2}\/\d{1,2}\/\d{4}/.test(raw)) return thaiDate(raw);
  const qty = amount(value);
  if (qty != null) {
    const shown = qty.toLocaleString("th-TH", { maximumFractionDigits: 2 });
    const item = lookups.items[text(payload.item_id)];
    if (MONEY.test(field) || field.includes("amount") || field.includes("price") || field.includes("sales")) return `${shown} บาท`;
    if (field.endsWith("_g") || field.includes("weight")) return `${shown} กรัม`;
    if (field === "order_count") return `${shown} บิล`;
    if (field === "qty_cups") return `${shown} แก้ว`;
    if (field === "carton_qty") return `${shown} ${item?.cartonUomLabel || "ลัง"}`;
    if (field === "sliced_piece_count") return `${shown} ${text(payload.pack_uom) || item?.pieceUomLabel || "ลูก"}`;
    if (RECIPE_QTY_FIELDS.has(field) || (field === "waste_qty" && (table === "bar_wip_batches" || table === "wip_batches"))) {
      const unit = resolveRecipeUnit(payload, item);
      return unit ? `${shown} ${unit}` : shown;
    }
    if (field === "packs_deducted" && text(payload.batch_kind).toUpperCase() === "PREP_BASE") {
      if (text(payload.brew_portion_mode) === "HALF_LIQUID_FULL_PACK") return `${shown} ถุงเต็ม`;
      if (qty > 0 && qty <= 1) return `${Math.round(qty * 100)}% ของสูตรเต็ม`;
    }
    if (field.endsWith("_qty") || field === "qty" || field === "packs_deducted") {
      const rowUom = text(payload.pack_uom) || text(payload.count_uom) || text(payload.received_uom) || text(payload.uom);
      const catalogUom = item?.isCatchWeight ? (item.pieceUomLabel || item.uom) : (item?.uom || "");
      const uom = rowUom || catalogUom;
      return uom ? `${shown} ${uom}` : shown;
    }
    return shown;
  }
  return thaiDate(raw.length > 120 ? `${raw.slice(0, 120)}…` : raw);
}

function skipInsert(field: string, value: unknown, table: string, payload: Record<string, unknown> = {}): boolean {
  if (openItemNoise(field, payload, table)) return true;
  if (value == null || value === "") return true;
  const qty = amount(value);
  if (qty !== 0) return false;
  if (table === "zone_stock_counts" && (field === "counted_qty" || field === "total_full_packs_qty")) return false;
  if (KEEP_ZERO.has(field) && !SKIP_INSERT_ZERO.has(field)) return false;
  return true;
}

function collapseLabels(diffs: FnbAuditDiff[]): FnbAuditDiff[] {
  const kept = new Map<string, FnbAuditDiff>();
  for (const diff of diffs) {
    const prev = kept.get(diff.label);
    if (!prev) {
      kept.set(diff.label, diff);
      continue;
    }
    const prevBlank = prev.newValue === "—" || /^0(?:\.0+)?(?:\s|$)/.test(prev.newValue);
    const nextBlank = diff.newValue === "—" || /^0(?:\.0+)?(?:\s|$)/.test(diff.newValue);
    if (prevBlank && !nextBlank) kept.set(diff.label, diff);
    else if (diff.field === "counted_qty" && !nextBlank) kept.set(diff.label, diff);
  }
  return [...kept.values()];
}

function bomRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function hasBomContent(value: unknown): boolean {
  const row = bomRecord(value);
  if (!row) return false;
  return Boolean(text(row.component_type) || text(row.utility_code) || text(row.item_id) || text(row.prep_base_code) || text(row.usage_qty));
}

function bomLineList(data: unknown): Record<string, unknown>[] {
  const list = Array.isArray(data) ? data : data ? [data] : [];
  return list.filter(hasBomContent).map((row) => row as Record<string, unknown>);
}

export function describeBomLineAudit(data: unknown, lookups: FnbAuditLookups): { categoryLabel: string; text: string } {
  const row = bomRecord(data) || {};
  const component = text(row.component_type).toUpperCase();
  const utility = text(row.utility_code).toUpperCase();
  const qty = text(row.usage_qty);
  const uom = text(row.usage_uom);
  if (component === "UTILITY" || utility) {
    return { categoryLabel: "น้ำชง", text: utility === "HOT_WATER" ? `♨️ น้ำร้อน ${qty} ${uom}` : `💧 น้ำเปล่า (กรอง) ${qty} ${uom}` };
  }
  if (component === "PREP_BASE") {
    const baseCode = text(row.prep_base_code);
    return { categoryLabel: "น้ำเบส", text: `🫖 ${baseCode} ${lookups.prepBases[baseCode] || ""} ${qty} ${uom}`.replace(/\s+/g, " ").trim() };
  }
  const item = lookups.items[text(row.item_id)];
  if (row.is_packaging === true) {
    return { categoryLabel: "บรรจุภัณฑ์", text: item ? `📦 ${item.code} ${item.name} ${qty} ${uom}` : `📦 บรรจุภัณฑ์ ${qty} ${uom}` };
  }
  return { categoryLabel: "วัตถุดิบชง", text: item ? `${item.code} ${item.name} ${qty} ${uom}` : `วัตถุดิบ ${qty} ${uom}` };
}

function bomDiffs(oldData: unknown, newData: unknown, input: FnbAuditParseInput): FnbAuditDiff[] {
  const beforeLines = bomLineList(oldData);
  const afterLines = bomLineList(newData);
  const count = Math.max(beforeLines.length, afterLines.length);
  const insert = input.action === "INSERT";
  const diffs: FnbAuditDiff[] = [];
  for (let index = 0; index < count; index += 1) {
    const before = beforeLines[index];
    const after = afterLines[index];
    const info = describeBomLineAudit(after || before, input.lookups);
    const beforeLine = before ? describeBomLineAudit(before, input.lookups).text : "";
    const afterLine = after ? describeBomLineAudit(after, input.lookups).text : "";
    diffs.push({
      field: count > 1 ? `bom_line_${index + 1}` : "bom_line",
      label: count > 1 ? `${index + 1}. ${info.categoryLabel}` : info.categoryLabel,
      oldValue: beforeLine || "—",
      newValue: afterLine || "—",
      insertSummary: insert,
    });
  }
  return diffs;
}

function rowsOf(oldData: unknown, newData: unknown, input: FnbAuditParseInput): FnbAuditDiff[] {
  if (input.table === "menu_bom_lines") return bomDiffs(oldData, newData, input);
  const before = asRecord(oldData) || {};
  const after = asRecord(newData) || {};
  const payload = { ...before, ...after };
  const insert = input.action === "INSERT";
  const diffs: FnbAuditDiff[] = [];
  for (const field of [...new Set([...Object.keys(before), ...Object.keys(after)])]) {
    const itemChanged = field === "item_id" && input.table === "item_write_offs" && !insert && text(before.item_id) !== text(after.item_id);
    if (!itemChanged && hidden(field, payload, input.hideCost, input.table)) continue;
    const left = before[field];
    const right = after[field];
    if (JSON.stringify(left) === JSON.stringify(right) && !insert) continue;
    if (insert && skipInsert(field, right, input.table, payload)) continue;
    const oldValue = insert ? "" : present(field, left, payload, input.lookups, input.table);
    const newValue = present(field, right, payload, input.lookups, input.table);
    if (!insert && (oldValue === newValue || (oldValue === "—" && newValue === "—"))) continue;
    if (insert && newValue === "—") continue;
    diffs.push({ field, label: fieldLabel(field, input.table, payload), oldValue, newValue, insertSummary: insert });
  }
  return collapseLabels(diffs).sort((left, right) => (AUDIT_LINE_RANK[left.field] ?? 500) - (AUDIT_LINE_RANK[right.field] ?? 500));
}

export function fnbModuleLabel(code: string): string {
  return MODULE_LABELS[code] || code || "โมดูลอื่น";
}

export function fnbTableLabel(table: string): string {
  return TABLE_LABELS[table] || "รายการ";
}

export function fnbActionLabel(action: string): string {
  if (action === "INSERT") return "บันทึกใหม่";
  if (action === "UPDATE") return "แก้ไข";
  if (action === "DELETE") return "ลบ";
  return action || "—";
}

export function parseFnbAuditChange(oldData: unknown, newData: unknown, input: FnbAuditParseInput): FnbAuditDiff[] {
  return rowsOf(oldData, newData, input);
}

export function describeFnbAuditFacts(data: unknown, input: FnbAuditParseInput): FnbAuditFact[] {
  const payload = asRecord(data) || {};
  const facts: FnbAuditFact[] = [];
  const seen = new Set<string>();
  for (const field of Object.keys(payload)) {
    if (hidden(field, payload, input.hideCost, input.table)) continue;
    const value = present(field, payload[field], payload, input.lookups, input.table);
    if (value === "—") continue;
    const label = fieldLabel(field, input.table, payload);
    if (seen.has(label)) continue;
    seen.add(label);
    facts.push({ label, value });
  }
  return facts;
}

export function collectFnbAuditPhotos(oldData: unknown, newData: unknown): string[] {
  const urls: string[] = [];
  function walk(value: unknown) {
    if (!value) return;
    if (typeof value === "string" && /^https?:\/\//i.test(value)) urls.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === "object") Object.values(value as Record<string, unknown>).forEach(walk);
  }
  for (const source of [asRecord(newData), asRecord(oldData)]) {
    if (!source) continue;
    for (const key of PHOTO_KEYS) walk(source[key]);
  }
  return [...new Set(urls)];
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

export function emptyFnbAuditLookups(): FnbAuditLookups {
  return { items: {}, menus: {}, prepBases: {}, locations: {}, people: {} };
}
