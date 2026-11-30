"use server";

import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

const FALLBACK_CATEGORIES = [
  ["UNCATEGORIZED", "无分类 (พัฟครีมชีส / พัฟถั่วแดง)", "พัฟ"],
  ["SMOOTHIE", "LUCKY สมูทตี้ (สมูทตี้ / ซันเดย์ / ไอศกรีม)", "สมูทตี้"],
  ["FRUIT_TEA", "ชาผลไม้รสสดชื่น", "ชาผลไม้"],
  ["CLASSIC", "กาแฟคลาสสิก", "คลาสสิก"],
  ["NON_COFFEE", "ไม่มีส่วนผสมของกาแฟ", "ไม่มีกาแฟ"],
  ["STRONG", "กาแฟเข้มข้น", "เข้มข้น"],
  ["FRUIT_COFFEE", "กาแฟรสผลไม้", "กาแฟผลไม้"],
  ["SNACK", "ขนม Lucky (ครัวซองต์ / ชีสเค้ก / พาย / บราวนี่)", "ขนม"],
  ["OTHER", "อื่นๆ (ท็อปปิ้งเพิ่มเงิน เช่น CJ ไข่มุกบุกคริสตัล / ถุงเก็บอุณหภูมิแก้วคู่)", "อื่นๆ"],
  ["MERCH", "ของสะสม Lucky (ลัคกี้มินิบล็อก / พัดเจ้าโคโค / แก้วสแตนเลสเก็บความเย็น)", "ของสะสม"],
] as const;

type PosCatalogRow = {
  key: string;
  categoryCode: string;
  label: string;
  shortCode: string;
  menuIdR: string | null;
  menuIdL: string | null;
  itemId: string | null;
};

export async function listPosSlipCatalogAction(brand: string): Promise<FnbActionResult<{ categories: { code: string; header: string; name: string }[]; rows: PosCatalogRow[] }>> {
  const empty = { categories: [] as { code: string; header: string; name: string }[], rows: [] as PosCatalogRow[] };
  try {
    await requireFnbModuleAccess("store_portal");
    const db = schemaAdmin().schema("fnb");
    const [categories, menus, items] = await Promise.all([
      db.from("pos_slip_categories").select("pos_cat_code,slip_header_text,display_name_th,sort_order,is_active").eq("brand_code", brand).eq("is_active", true).order("sort_order", { ascending: true }).limit(30),
      db.from("menus").select("id,menu_code,menu_name_th,menu_category,cup_size,pos_menu_name,is_active").eq("brand_code", brand).eq("is_active", true).order("menu_name_th", { ascending: true }).limit(800),
      db.from("items").select("id,short_code,name_th,item_category,is_active").eq("brand_scope", brand).eq("is_active", true).limit(800),
    ]);
    const categoryRows = categories.error ? [] : asRows(categories.data);
    const cats = categoryRows.length > 0
      ? categoryRows.map((row) => ({ code: text(row.pos_cat_code), header: text(row.slip_header_text) || text(row.display_name_th), name: text(row.display_name_th) }))
      : FALLBACK_CATEGORIES.map(([code, header, name]) => ({ code, header, name }));
    function pick(blob: string): string {
      const lower = blob.toLowerCase();
      const hit = cats.find((cat) => lower.includes(cat.name.toLowerCase()) || (cat.header && lower.includes(cat.header.toLowerCase())));
      if (hit) return hit.code;
      if (/สมูท|ซันเดย์|ไอศกรีม/.test(blob)) return cats.find((cat) => cat.code === "SMOOTHIE")?.code || cats[1]?.code || cats[0].code;
      if (/ชาผลไม้/.test(blob)) return cats.find((cat) => /ชาผลไม้/.test(cat.name))?.code || cats[2]?.code || cats[0].code;
      if (/ไม่มีส่วนผสม|ไม่มีกาแฟ|โกโก้|ชานม|มัทฉะ/.test(blob)) return cats.find((cat) => /ไม่มีส่วนผสม/.test(cat.name))?.code || cats[4]?.code || cats[0].code;
      if (/เข้มข้น/.test(blob)) return cats.find((cat) => /เข้มข้น/.test(cat.name))?.code || cats[5]?.code || cats[0].code;
      if (/ผลไม้/.test(blob) && /กาแฟ/.test(blob)) return cats.find((cat) => /กาแฟรสผลไม้/.test(cat.name))?.code || cats[6]?.code || cats[0].code;
      if (/ครัวซอง|ชีสเค้ก|พาย|บราวนี่|เบเกอรี่|พัฟ/.test(blob)) return cats.find((cat) => /ขนม|พัฟ|无分类/.test(cat.header))?.code || cats[7]?.code || cats[0].code;
      if (/ของสะสม|มินิบล็อก|พัด|สแตนเลส|แก้ว/.test(blob)) return cats.find((cat) => /ของสะสม/.test(cat.name))?.code || cats[9]?.code || cats[0].code;
      if (/ท็อปปิ้ง|ไข่มุก|ถุงเก็บ|cj/.test(lower)) return cats.find((cat) => /อื่นๆ/.test(cat.name))?.code || cats[8]?.code || cats[0].code;
      if (/กาแฟ/.test(blob)) return cats.find((cat) => /คลาสสิก/.test(cat.name))?.code || cats[3]?.code || cats[0].code;
      return cats[0].code;
    }
    const grouped = new Map<string, PosCatalogRow>();
    for (const row of asRows(menus.error ? [] : menus.data)) {
      const name = text(row.menu_name_th) || text(row.pos_menu_name);
      const size = text(row.cup_size).toUpperCase();
      const key = `${pick(`${text(row.menu_category)} ${name}`)}:${name}`;
      const current = grouped.get(key) || { key, categoryCode: pick(`${text(row.menu_category)} ${name}`), label: name, shortCode: text(row.menu_code), menuIdR: null, menuIdL: null, itemId: null };
      if (size === "L") current.menuIdL = text(row.id);
      else current.menuIdR = text(row.id);
      grouped.set(key, current);
    }
    for (const row of asRows(items.error ? [] : items.data)) {
      const category = text(row.item_category);
      if (!["BAKERY_FROZEN", "ICE_CREAM", "MERCHANDISE"].includes(category) && !/^(CJ|SLEEVE)/.test(text(row.short_code))) continue;
      const name = text(row.name_th);
      const code = pick(`${category} ${name} ${text(row.short_code)}`);
      grouped.set(`item:${text(row.id)}`, { key: `item:${text(row.id)}`, categoryCode: code, label: name, shortCode: text(row.short_code), menuIdR: null, menuIdL: null, itemId: text(row.id) });
    }
    return result({ categories: cats, rows: [...grouped.values()] });
  } catch (error) {
    return caught(empty, error, "อ่านหมวดสลิป POS ไม่สำเร็จ");
  }
}

export async function loadMorningShiftFiguresAction(branchCode: string, workDate: string): Promise<FnbActionResult<{ verified: boolean; orderCount: number; gross: number; discount: number; net: number; cash: number; qr: number; lineman: number; grab: number; lines: { key: string; qtyR: number; qtyL: number }[] }>> {
  const empty = { verified: false, orderCount: 0, gross: 0, discount: 0, net: 0, cash: 0, qr: 0, lineman: 0, grab: 0, lines: [] as { key: string; qtyR: number; qtyL: number }[] };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(empty, access.error);
    const row = await schemaAdmin().schema("fnb").from("shift_closings").select("verification_status,order_count,gross_sales,discount_total,net_sales_inc_vat,cash_pos_amount,qr_amount,lineman_gross_amount,grab_gross_amount,full_day_raw_snapshot_json").eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", "MORNING").limit(1);
    const morning = asRows(row.data)[0];
    if (!morning || text(morning.verification_status) !== "VERIFIED_BY_CO_WORKER") return result(empty);
    const snapshot = morning.full_day_raw_snapshot_json && typeof morning.full_day_raw_snapshot_json === "object" ? morning.full_day_raw_snapshot_json as { lines?: { key?: string; qtyR?: number; qtyL?: number }[] } : {};
    return result({
      verified: true,
      orderCount: num(morning.order_count),
      gross: num(morning.gross_sales),
      discount: num(morning.discount_total),
      net: num(morning.net_sales_inc_vat),
      cash: num(morning.cash_pos_amount),
      qr: num(morning.qr_amount),
      lineman: num(morning.lineman_gross_amount),
      grab: num(morning.grab_gross_amount),
      lines: Array.isArray(snapshot.lines) ? snapshot.lines.map((line) => ({ key: text(line.key), qtyR: num(line.qtyR), qtyL: num(line.qtyL) })) : [],
    });
  } catch (error) {
    return caught(empty, error, "อ่านยอดกะเช้าไม่สำเร็จ");
  }
}

type ShiftLine = { key: string; label: string; menuIdR: string | null; menuIdL: string | null; itemId: string | null; qtyR: number; qtyL: number; categoryCode?: string; categoryName?: string };

export async function submitPosShiftAction(input: {
  branchCode: string;
  workDate: string;
  shiftType: "MORNING" | "AFTERNOON";
  staffName: string;
  periodScope: "SHIFT_ONLY" | "FULL_DAY";
  orderCount: number;
  grossSales: number;
  freeBillDiscount: number;
  instantDiscount: number;
  deliveryGap: number;
  netSales: number;
  cashPos: number;
  qr: number;
  lineman: number;
  grab: number;
  cashCounted: number;
  cashReason: string;
  footerQty: number;
  lines: ShiftLine[];
  photos: { pos: string[]; menu: string[]; lineman: string[]; grab: string[]; seven: string[] };
  mode: "PENDING_CO_WORKER" | "PENDING_MANAGER_SOLO";
  makerEmployeeId: string;
  brandCode?: string;
  openingFloat?: number;
  actualDrawer?: number;
  depositChannel?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const morning = input.shiftType === "AFTERNOON" && input.periodScope === "FULL_DAY" ? (await loadMorningShiftFiguresAction(input.branchCode, input.workDate)).data : null;
    const net = (value: number, morningValue: number) => Math.max(0, Math.round((value - (morning?.verified ? morningValue : 0)) * 100) / 100);
    const orderCount = morning?.verified ? Math.max(0, input.orderCount - morning.orderCount) : input.orderCount;
    const gross = net(input.grossSales, morning?.gross || 0);
    const discount = net(input.freeBillDiscount + input.instantDiscount + input.deliveryGap, morning?.discount || 0);
    const sales = net(input.netSales, morning?.net || 0);
    const cash = net(input.cashPos, morning?.cash || 0);
    const qr = net(input.qr, morning?.qr || 0);
    const lineman = net(input.lineman, morning?.lineman || 0);
    const grab = net(input.grab, morning?.grab || 0);
    const lines = input.lines.map((line) => {
      const prior = morning?.lines.find((item) => item.key === line.key);
      return { ...line, qtyR: Math.max(0, line.qtyR - (prior?.qtyR || 0)), qtyL: Math.max(0, line.qtyL - (prior?.qtyL || 0)) };
    }).filter((line) => line.qtyR > 0 || line.qtyL > 0);
    const keyed = lines.reduce((sum, line) => sum + line.qtyR + line.qtyL, 0);
    const float = input.openingFloat && input.openingFloat > 0 ? input.openingFloat : 1200;
    const actualDrawer = Number(input.actualDrawer);
    const salesCash = Number.isFinite(actualDrawer) ? Math.round((actualDrawer - float) * 100) / 100 : input.cashCounted;
    if (input.shiftType === "MORNING" && Number.isFinite(actualDrawer) && actualDrawer > float + cash + 900) {
      return result({ ok: false }, "ยอดเงินในเก๊ะสูงกว่ายอดที่ควรมีเกิน 900 บาท กรุณาตรวจว่าไม่ได้บวกเงินทอนซ้ำ");
    }
    const saved = await callFnbRpc("record_shift_closing_transaction", {
      p_branch_code: input.branchCode,
      p_work_date: input.workDate || todayBangkok(),
      p_shift_type: input.shiftType,
      p_entry_mode: "POS_SLIP",
      p_staff_name: input.staffName,
      p_order_count: orderCount,
      p_gross_sales: gross,
      p_discount_total: discount,
      p_delivery_price_diff_discount: input.deliveryGap,
      p_net_sales_inc_vat: sales,
      p_cash_pos_amount: cash,
      p_cash_counted_amount: input.shiftType === "MORNING" && Number.isFinite(actualDrawer) ? salesCash : input.cashCounted,
      p_cash_variance_reason: input.cashReason,
      p_pos_qr_amount: qr,
      p_pos_lineman_amount: lineman,
      p_pos_grab_amount: grab,
      p_pos_webapp_amount: 0,
      p_qr_amount: qr,
      p_lineman_gross_amount: lineman,
      p_grab_gross_amount: grab,
      p_webapp_amount: 0,
      p_deposit_method: input.photos.seven[0] ? "SEVEN_ELEVEN" : "HOLD_NEXT_SHIFT",
      p_seven_eleven_fee_thb: input.photos.seven[0] ? 15 : 0,
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกปิดกะไม่สำเร็จ");
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("shift_closings").select("id").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType).limit(1);
    const id = text(asRows(existing.data)[0]?.id);
    if (!id) return result({ ok: false }, "ยังไม่พบแถวปิดกะหลังบันทึก");
    const maker = input.makerEmployeeId ? asRows((await db.from("employees").select("id,nickname,full_name_th").eq("id", input.makerEmployeeId).limit(1)).data)[0] : null;
    const updated = await db.from("shift_closings").update({
      slip_period_scope: input.periodScope,
      free_bill_discount: input.freeBillDiscount,
      instant_pos_discount: input.instantDiscount,
      delivery_price_diff_discount: input.deliveryGap,
      slip_image_urls: input.photos.pos,
      slip_photo_urls: input.photos.pos,
      pos_menu_slip_urls: input.photos.menu,
      menu_slip_image_urls: input.photos.menu,
      report_attachments_json: { lineman: input.photos.lineman, grab: input.photos.grab },
      lineman_report_urls: input.photos.lineman,
      grab_report_urls: input.photos.grab,
      seven_eleven_slip_url: input.shiftType === "AFTERNOON" ? (input.photos.seven[0] || null) : null,
      ...(input.shiftType === "MORNING" && Number.isFinite(actualDrawer) ? {
        opening_float_amount: float,
        expected_drawer_cash: float + cash,
        actual_drawer_total_cash: actualDrawer,
        drawer_total_cash_counted: actualDrawer,
        cash_counted_amount: salesCash,
        cash_handover_to_next_shift: salesCash,
        handover_status: "PENDING_HANDOVER",
      } : {}),
      ...(input.shiftType === "AFTERNOON" && Number.isFinite(actualDrawer) ? {
        opening_float_amount: float,
        actual_drawer_total_cash: actualDrawer,
        drawer_total_cash_counted: actualDrawer,
        total_cash_for_eod_deposit: Math.max(0, salesCash),
        deposit_channel: input.depositChannel || "SEVEN_ELEVEN_EOD",
        seven_eleven_deposit_amount: input.depositChannel === "BANK_DIRECT" || input.depositChannel === "SAFE_OVERNIGHT" ? 0 : Math.max(0, salesCash),
        seven_eleven_fee_thb: input.depositChannel === "BANK_DIRECT" || input.depositChannel === "SAFE_OVERNIGHT" ? 0 : 15,
      } : {}),
      pos_slip_footer_total_qty: input.footerQty,
      keyed_menu_total_qty: keyed,
      full_day_raw_snapshot_json: { raw: input, lines },
      maker_employee_id: input.makerEmployeeId || null,
      maker_name: text(maker?.nickname) || text(maker?.full_name_th) || input.staffName,
      maker_submitted_at: new Date().toISOString(),
      verification_status: input.mode,
      checker_employee_id: null,
      checker_name: null,
      checker_method: null,
      checker_verified_at: null,
    }).eq("id", id);
    if (updated.error) return fail({ ok: false }, updated.error, "บันทึกสถานะตรวจทานไม่สำเร็จ");
    await db.from("shift_menu_sales").delete().eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType);
    const menuRows = lines.flatMap((line) => {
      const sizes = [
        line.qtyR > 0 ? { size: "R", qty: line.qtyR, menuId: line.menuIdR } : null,
        line.qtyL > 0 ? { size: "L", qty: line.qtyL, menuId: line.menuIdL } : null,
      ].filter((row): row is { size: string; qty: number; menuId: string | null } => Boolean(row));
      return sizes.map((size) => ({
        shift_closing_id: id,
        branch_code: input.branchCode,
        work_date: input.workDate,
        shift_type: input.shiftType,
        brand_code: input.brandCode || "",
        menu_id: size.menuId,
        item_id: line.itemId,
        linked_item_id: line.itemId,
        raw_menu_name: line.label,
        cup_size: size.size,
        qty_sold: size.qty,
        sales_amount: 0,
        pos_category_code: line.categoryCode || "",
        pos_category_name: line.categoryName || "",
      }));
    });
    if (menuRows.length > 0) {
      const inserted = await db.from("shift_menu_sales").insert(menuRows);
      if (inserted.error) return fail({ ok: false }, inserted.error, "บันทึกรายการเมนูขายไม่สำเร็จ");
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกปิดกะไม่สำเร็จ");
  }
}

export async function loadCurrentShiftDeskAction(branchCode: string, workDate: string, shiftType: string): Promise<FnbActionResult<{ id: string; status: string; makerName: string; makerEmployeeId: string; checkerName: string; checkerMethod: string; net: number; keyed: number; footer: number } | null>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(null, access.error);
    const listed = await schemaAdmin().schema("fnb").from("shift_closings").select("id,verification_status,maker_name,maker_employee_id,checker_name,checker_method,net_sales_inc_vat,keyed_menu_total_qty,pos_slip_footer_total_qty").eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", shiftType).limit(1);
    const row = asRows(listed.data)[0];
    if (!row) return result(null);
    return result({
      id: text(row.id),
      status: text(row.verification_status),
      makerName: text(row.maker_name),
      makerEmployeeId: text(row.maker_employee_id),
      checkerName: text(row.checker_name),
      checkerMethod: text(row.checker_method),
      net: num(row.net_sales_inc_vat),
      keyed: num(row.keyed_menu_total_qty),
      footer: num(row.pos_slip_footer_total_qty),
    });
  } catch (error) {
    return caught(null, error, "อ่านสถานะกะไม่สำเร็จ");
  }
}

export async function listShiftCheckersAction(branchCode: string, makerEmployeeId: string): Promise<FnbActionResult<{ id: string; name: string }[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    const listed = await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,primary_branch_code,allowed_branch_codes,employment_status,is_active").eq("employment_status", "ACTIVE").eq("is_active", true).limit(200);
    if (listed.error) return fail([], listed.error, "อ่านพนักงานไม่สำเร็จ");
    return result(asRows(listed.data).filter((row) => {
      if (text(row.id) === makerEmployeeId) return false;
      const allowed = Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((code) => text(code)) : [];
      return text(row.primary_branch_code) === branchCode || allowed.includes(branchCode);
    }).map((row) => ({ id: text(row.id), name: text(row.nickname) || text(row.full_name_th) })));
  } catch (error) {
    return caught([], error, "อ่านพนักงานไม่สำเร็จ");
  }
}

async function deductApprovedShift(closingId: string, actorName: string): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const existing = await db.from("stock_ledger").select("id").eq("ref_table", "shift_closings").eq("ref_id", closingId).eq("tx_type", "POS_SALE_OUT").limit(1);
  if (asRows(existing.data).length > 0) return null;
  const closing = await db.from("shift_closings").select("id,branch_code,work_date,full_day_raw_snapshot_json").eq("id", closingId).limit(1);
  const row = asRows(closing.data)[0];
  const snapshot = row?.full_day_raw_snapshot_json && typeof row.full_day_raw_snapshot_json === "object" ? row.full_day_raw_snapshot_json as { lines?: ShiftLine[] } : {};
  const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const menuIds = lines.flatMap((line) => [line.menuIdR, line.menuIdL].filter(Boolean) as string[]);
  const bom = menuIds.length > 0 ? await db.from("menu_bom_lines").select("menu_id,item_id,usage_qty").limit(2000) : null;
  const bomRows = asRows(bom?.data).filter((item) => menuIds.includes(text(item.menu_id)));
  const movements: { branch_code: string; item_id: string; tx_date: string; tx_type: string; qty_delta: number; ref_table: string; ref_id: string; notes: string; actor_name: string }[] = [];
  for (const line of lines) {
    const sold = [{ id: line.menuIdR, qty: line.qtyR }, { id: line.menuIdL, qty: line.qtyL }];
    for (const cup of sold) {
      if (!cup.id || cup.qty <= 0) continue;
      for (const part of bomRows.filter((item) => text(item.menu_id) === cup.id && text(item.item_id))) {
        movements.push({ branch_code: text(row?.branch_code), item_id: text(part.item_id), tx_date: text(row?.work_date), tx_type: "POS_SALE_OUT", qty_delta: -num(part.usage_qty) * cup.qty, ref_table: "shift_closings", ref_id: closingId, notes: line.label, actor_name: actorName });
      }
    }
    if (line.itemId && line.qtyR + line.qtyL > 0) {
      movements.push({ branch_code: text(row?.branch_code), item_id: line.itemId, tx_date: text(row?.work_date), tx_type: "POS_SALE_OUT", qty_delta: -(line.qtyR + line.qtyL), ref_table: "shift_closings", ref_id: closingId, notes: line.label, actor_name: actorName });
    }
  }
  if (movements.length === 0) return null;
  const inserted = await db.from("stock_ledger").insert(movements);
  return inserted.error?.message || null;
}

export async function verifyShiftBySessionAction(input: { branchCode: string; workDate: string; shiftType: "MORNING" | "AFTERNOON" }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const closing = await db.from("shift_closings").select("id,maker_employee_id,verification_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType).limit(1);
    const row = asRows(closing.data)[0];
    if (!row) return result({ ok: false }, "ไม่พบยอดกะที่รอตรวจ");
    const checker = asRows((await db.from("employees").select("id,nickname,full_name_th,user_id").eq("user_id", access.userId).limit(1)).data)[0];
    if (!checker || text(checker.id) === text(row.maker_employee_id)) return result({ ok: false }, "ผู้ตรวจทานต้องเป็นคนละคนกับผู้คีย์");
    const updated = await db.from("shift_closings").update({
      verification_status: "VERIFIED_BY_CO_WORKER",
      checker_employee_id: text(checker.id),
      checker_name: text(checker.nickname) || text(checker.full_name_th),
      checker_method: "OWN_DEVICE_SESSION",
      checker_verified_at: new Date().toISOString(),
    }).eq("id", text(row.id));
    if (updated.error) return fail({ ok: false }, updated.error, "ยืนยันยอดไม่สำเร็จ");
    const stockError = await deductApprovedShift(text(row.id), access.displayActorName);
    if (stockError) return result({ ok: false }, stockError);
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ยืนยันยอดไม่สำเร็จ");
  }
}

export async function verifyShiftByPinAction(input: { branchCode: string; workDate: string; shiftType: "MORNING" | "AFTERNOON"; checkerEmployeeId: string; pin: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    if (!/^\d{6}$/.test(input.pin)) return result({ ok: false }, "รหัส PIN ต้องเป็นตัวเลข 6 หลัก");
    const db = schemaAdmin().schema("fnb");
    const closing = await db.from("shift_closings").select("id,maker_employee_id").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType).limit(1);
    const row = asRows(closing.data)[0];
    if (!row) return result({ ok: false }, "ไม่พบยอดกะที่รอตรวจ");
    if (input.checkerEmployeeId === text(row.maker_employee_id)) return result({ ok: false }, "ผู้ตรวจทานต้องเป็นคนละคนกับผู้คีย์");
    const checker = asRows((await db.from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active").eq("id", input.checkerEmployeeId).limit(1)).data)[0];
    if (!checker || text(checker.employment_status) !== "ACTIVE" || checker.is_active === false) return result({ ok: false }, "ไม่พบพนักงานที่ใช้งานอยู่");
    const profile = text(checker.user_id)
      ? await schemaAdmin().from("user_profiles").select("pin_code").eq("id", text(checker.user_id)).maybeSingle()
      : null;
    const pin = text((profile?.data as { pin_code?: string } | null)?.pin_code);
    if (!pin || pin !== input.pin) return result({ ok: false }, "รหัส PIN ไม่ตรงกับพนักงานคนนี้");
    const updated = await db.from("shift_closings").update({
      verification_status: "VERIFIED_BY_CO_WORKER",
      checker_employee_id: text(checker.id),
      checker_name: text(checker.nickname) || text(checker.full_name_th),
      checker_method: "SAME_DEVICE_PIN",
      checker_verified_at: new Date().toISOString(),
    }).eq("id", text(row.id));
    if (updated.error) return fail({ ok: false }, updated.error, "ยืนยันด้วย PIN ไม่สำเร็จ");
    const stockError = await deductApprovedShift(text(row.id), text(checker.nickname) || access.displayActorName);
    if (stockError) return result({ ok: false }, stockError);
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ยืนยันด้วย PIN ไม่สำเร็จ");
  }
}

export async function returnShiftForEditAction(input: { branchCode: string; workDate: string; shiftType: "MORNING" | "AFTERNOON"; note: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const updated = await schemaAdmin().schema("fnb").from("shift_closings").update({
      verification_status: "RETURNED_FOR_EDIT",
      checker_note: input.note,
    }).eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType);
    if (updated.error) return fail({ ok: false }, updated.error, "ส่งกลับให้แก้ไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ส่งกลับให้แก้ไม่สำเร็จ");
  }
}

export async function listPosAliasDeskAction(brand: string): Promise<FnbActionResult<{ aliases: { id: string; slip: string; target: string }[]; queue: { id: string; label: string; branch: string; qty: number }[] }>> {
  const empty = { aliases: [] as { id: string; slip: string; target: string }[], queue: [] as { id: string; label: string; branch: string; qty: number }[] };
  try {
    await requireFnbModuleAccess("master_items_bom");
    const db = schemaAdmin().schema("fnb");
    const [aliases, queue] = await Promise.all([
      db.from("pos_menu_aliases").select("id,slip_raw_text,menu_id,item_id").eq("brand_code", brand).order("updated_at", { ascending: false }).limit(40),
      db.from("pos_unmapped_menu_queue").select("id,slip_item_label,branch_code,qty_sold,status").eq("brand_code", brand).limit(40),
    ]);
    return result({
      aliases: asRows(aliases.data).map((row) => ({ id: text(row.id), slip: text(row.slip_raw_text), target: text(row.menu_id) || text(row.item_id) })),
      queue: asRows(queue.data).filter((row) => text(row.status) !== "RESOLVED").map((row) => ({ id: text(row.id), label: text(row.slip_item_label), branch: text(row.branch_code), qty: num(row.qty_sold) })),
    });
  } catch (error) {
    return caught(empty, error, "อ่านชื่อบนสลิปไม่สำเร็จ");
  }
}

export async function savePosMenuAliasAction(input: { brand: string; slipText: string; menuId?: string; itemId?: string; categoryCode: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireFnbModuleAccess("master_items_bom");
    const saved = await schemaAdmin().schema("fnb").from("pos_menu_aliases").insert({
      brand_code: input.brand,
      slip_raw_text: input.slipText.trim(),
      normalized_key: input.slipText.trim().toLowerCase(),
      pos_cat_code: input.categoryCode,
      target_type: input.itemId ? "ITEM" : "MENU",
      menu_id: input.menuId || null,
      item_id: input.itemId || null,
      created_by: ctx.userId,
    });
    if (saved.error) return fail({ ok: false }, saved.error, "จับคู่ชื่อสลิปไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "จับคู่ชื่อสลิปไม่สำเร็จ");
  }
}

export async function queueUnmappedMenuAction(input: { brand: string; branchCode: string; workDate: string; label: string; categoryCode: string; qty: number }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const saved = await schemaAdmin().schema("fnb").from("pos_unmapped_menu_queue").insert({
      brand_code: input.brand,
      branch_code: input.branchCode,
      work_date: input.workDate,
      pos_cat_code: input.categoryCode,
      slip_item_label: input.label.trim(),
      qty_sold: input.qty,
      status: "OPEN",
    });
    if (saved.error) return fail({ ok: false }, saved.error, "ส่งคิวเมนูใหม่ไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ส่งคิวเมนูใหม่ไม่สำเร็จ");
  }
}
