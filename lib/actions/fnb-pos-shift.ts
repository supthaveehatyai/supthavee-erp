"use server";

import { callFnbRpc } from "@/lib/fnb/rpc";
import { verifyShiftWriteAccess } from "@/lib/fnb/shift-guard";
import { syncClosingPosSoldQtyAction } from "@/lib/actions/fnb-closing-showcase";
import { signFnbOperationsPhoto } from "@/lib/fnb/sign-operations-photo";
import { isConeTempCupActive } from "@/lib/fnb/pos-sold";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { fnbMonthLockMessage } from "@/lib/fnb/period-lock";
import { notifyManagerRealtimeShiftChange } from "@/lib/line/fnb-wfm-line";
import { tryEvaluateAndSendJasmineDailySalesDigest } from "@/lib/line/fnb-daily-sales-digest";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbModuleAccess, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbBrandCode } from "@/types/fnb";
import type { FnbActionResult, FnbPosMenuSlipLine } from "@/types/fnb";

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

const CHATORN_FALLBACK_CATEGORIES = [
  ["CT_SIGNATURE_TEA", "ชาไทย & ชาต้นตำรับ", "ชาไทย"],
  ["CT_GREEN_MATCHA", "ชาเขียว & มัทฉะ", "ชาเขียว"],
  ["CT_COFFEE", "กาแฟสด & กาแฟโบราณ", "กาแฟ"],
  ["CT_MILK_COCOA", "นมสด โกโก้ & ช็อกโกแลต", "นมสด"],
  ["CT_FRUIT_SODA", "ชาผลไม้ & อิตาเลียนโซดา", "ชาผลไม้"],
  ["CT_FRAPPE_SMOOTHIE", "เมนูปั่น & สมูทตี้", "ปั่น"],
  ["CT_BAKERY_SNACK", "ขนม & เบเกอรี่", "ขนม"],
  ["CT_TOPPING_ADDON", "ท็อปปิ้ง & อื่นๆ", "ท็อปปิ้ง"],
] as const;

type PosCatalogRow = {
  key: string;
  categoryCode: string;
  label: string;
  shortCode: string;
  menuIdR: string | null;
  menuIdL: string | null;
  itemId: string | null;
  unitLabel: string;
  isSizedDrink: boolean;
  sizeLabel: string;
  isBomPending: boolean;
  approverName: string;
  retailPrice: number;
  bindMenuId: string | null;
};

export async function listPosSlipCatalogAction(brand: string): Promise<FnbActionResult<{ categories: { code: string; header: string; name: string; groupType: string }[]; rows: PosCatalogRow[] }>> {
  const empty = { categories: [] as { code: string; header: string; name: string; groupType: string }[], rows: [] as PosCatalogRow[] };
  try {
    await requireFnbModuleAccess("store_portal");
    const db = schemaAdmin().schema("fnb");
    const [categories, menus, items, proposals] = await Promise.all([
      db.from("pos_slip_categories").select("pos_cat_code,slip_header_text,display_name_th,sort_order,is_active,category_group_type").eq("brand_code", brand).eq("is_active", true).order("sort_order", { ascending: true }).limit(30),
      db.from("menus").select("id,menu_code,menu_name_th,menu_category,cup_size,temperature,pos_menu_name,pos_cat_code,is_active,is_bom_pending,retail_price,linked_item_id,is_provisional_hidden").eq("brand_code", brand).eq("is_active", true).order("menu_name_th", { ascending: true }).limit(800),
      db.from("items").select("id,short_code,name_th,item_category,count_uom,is_active,closing_count_mode,is_provisional_hidden").eq("brand_scope", brand).eq("is_active", true).limit(800),
      db.from("store_menu_proposals").select("target_menu_id,assigned_approver_name,status").order("created_at", { ascending: false }).limit(200),
    ]);
    const categoryRows = categories.error ? [] : asRows(categories.data);
    const fallbackCategories = brand === "CHATORN" ? CHATORN_FALLBACK_CATEGORIES : FALLBACK_CATEGORIES;
    const cats = categoryRows.length > 0
      ? categoryRows.map((row) => ({ code: text(row.pos_cat_code), header: text(row.slip_header_text) || text(row.display_name_th), name: text(row.display_name_th), groupType: text(row.category_group_type) }))
      : fallbackCategories.map(([code, header, name]) => ({ code, header, name, groupType: "" }));
    function findCat(codes: string[], pattern: RegExp): string {
      return cats.find((cat) => codes.includes(cat.code) || pattern.test(`${cat.name} ${cat.header}`))?.code || cats[cats.length - 1]?.code || cats[0].code;
    }
    function pick(blob: string): string {
      if (brand === "CHATORN") {
        if (/ชาไทย|ชาใต้/.test(blob)) return findCat(["CT_SIGNATURE_TEA"], /ชาไทย|ชาใต้/);
        if (/ชาเขียว|มัทฉะ/.test(blob)) return findCat(["CT_GREEN_MATCHA"], /ชาเขียว|มัทฉะ/);
        if (/ปั่น|สมูทตี้/.test(blob)) return findCat(["CT_FRAPPE_SMOOTHIE"], /ปั่น|สมูท/);
        if (/โซดา|ชาผลไม้/.test(blob)) return findCat(["CT_FRUIT_SODA"], /โซดา|ชาผลไม้/);
        if (/กาแฟ/.test(blob)) return findCat(["CT_COFFEE"], /กาแฟ/);
        if (/นมสด|โกโก้|ช็อกโกแลต|ช็อก/.test(blob)) return findCat(["CT_MILK_COCOA"], /นมสด|โกโก้/);
        if (/ขนม|เบเกอรี่|ครัวซอง/.test(blob)) return findCat(["CT_BAKERY_SNACK"], /ขนม|เบเกอรี่/);
        if (/ท็อปปิ้ง|ไข่มุก|บุก|วิปครีม/.test(blob)) return findCat(["CT_TOPPING_ADDON"], /ท็อปปิ้ง/);
        const named = cats.find((cat) => blob.includes(cat.name) || (cat.header && blob.includes(cat.header)));
        return named?.code || cats[0]?.code || "CT_SIGNATURE_TEA";
      }
      const lower = blob.toLowerCase();
      if (/无分类/.test(blob)) return findCat(["LUCKY_BAKERY", "SNACK"], /ขนม/);
      if (/พัฟครีมชีส|พัฟถั่วแดง/.test(blob)) return findCat(["LUCKY_BAKERY", "SNACK"], /ขนม|พัฟ/);
      if (/ของพรีเมียม|ของสะสม|มินิบล็อก|พัด|สแตนเลส|ทัมเบลอร์|สมุดโน้ต|ดินสอ|กระเป๋า/.test(blob)) return findCat(["LUCKY_COLLECTIBLE", "MERCH"], /ของสะสม/);
      const hit = cats.find((cat) => cat.code === blob || lower.includes(cat.name.toLowerCase()) || (cat.header && lower.includes(cat.header.toLowerCase())));
      if (hit) return hit.code;
      if (/สมูท|ซันเดย์|ไอศกรีม/.test(blob)) return cats.find((cat) => cat.code === "SMOOTHIE")?.code || cats[1]?.code || cats[0].code;
      if (/ชาผลไม้/.test(blob)) return cats.find((cat) => /ชาผลไม้/.test(cat.name))?.code || cats[2]?.code || cats[0].code;
      if (/ไม่มีส่วนผสม|ไม่มีกาแฟ|โกโก้|ชานม|มัทฉะ/.test(blob)) return cats.find((cat) => /ไม่มีส่วนผสม/.test(cat.name))?.code || cats[4]?.code || cats[0].code;
      if (/เข้มข้น/.test(blob)) return cats.find((cat) => /เข้มข้น/.test(cat.name))?.code || cats[5]?.code || cats[0].code;
      if (/ผลไม้/.test(blob) && /กาแฟ/.test(blob)) return cats.find((cat) => /กาแฟรสผลไม้/.test(cat.name))?.code || cats[6]?.code || cats[0].code;
      if (/ครัวซอง|ชีสเค้ก|พาย|บราวนี่|เบเกอรี่/.test(blob)) return findCat(["LUCKY_BAKERY", "SNACK"], /ขนม/);
      if (/ท็อปปิ้ง|ไข่มุก|ถุงเก็บ|cj|0\.5cf|1cf/.test(lower)) return findCat(["OTHERS_ADDON", "OTHER"], /อื่นๆ/);
      if (/กาแฟ/.test(blob)) return cats.find((cat) => /คลาสสิก/.test(cat.name))?.code || cats[3]?.code || cats[0].code;
      return cats[0].code;
    }
    const approverByMenu = new Map(asRows(proposals.error ? [] : proposals.data).filter((row) => ["PENDING_APPROVAL", "PENDING_MANAGER", "PENDING_EXEC"].includes(text(row.status))).map((row) => [text(row.target_menu_id), text(row.assigned_approver_name)]));
    const comboCodes = new Set(cats.filter((cat) => cat.groupType === "COMBO_VIRTUAL").map((cat) => cat.code));
    const linkedItemIds = new Set<string>();
    const grouped = new Map<string, PosCatalogRow>();
    const menuRows = asRows(menus.error ? [] : menus.data);
    const chatornTempCounts = new Map<string, Set<string>>();
    if (brand === "CHATORN") {
      for (const row of menuRows) {
        if (row.is_provisional_hidden === true) continue;
        const name = text(row.menu_name_th) || text(row.pos_menu_name);
        const savedCat = text(row.pos_cat_code);
        const temp = text(row.temperature).toUpperCase() || "ICE";
        const countKey = `${savedCat}:${name}`;
        const temps = chatornTempCounts.get(countKey) ?? new Set<string>();
        temps.add(temp);
        chatornTempCounts.set(countKey, temps);
      }
    }
    for (const row of menuRows) {
      if (row.is_provisional_hidden === true) continue;
      const name = text(row.menu_name_th) || text(row.pos_menu_name);
      const size = text(row.cup_size).toUpperCase() || "R";
      const savedCat = text(row.pos_cat_code);
      const categoryCode = cats.some((cat) => cat.code === savedCat) ? savedCat : pick(`${text(row.menu_category)} ${name}`);
      const linked = text(row.linked_item_id);
      if (linked) linkedItemIds.add(linked);
      if (comboCodes.has(categoryCode)) continue;
      if (brand === "CHATORN") {
        const temp = text(row.temperature).toUpperCase() || "ICE";
        const key = `${categoryCode}:${name}:${temp}`;
        const hasMultipleTemps = (chatornTempCounts.get(`${savedCat}:${name}`)?.size ?? 0) > 1;
        const tempSuffix = temp === "FRAPPE" ? " (ปั่น)" : temp === "HOT" ? " (ร้อน)" : hasMultipleTemps ? " (เย็น)" : "";
        const displayLabel = `${name}${tempSuffix}`;
        const price = num(row.retail_price);
        grouped.set(key, {
          key,
          categoryCode,
          label: displayLabel,
          shortCode: text(row.menu_code),
          menuIdR: text(row.id),
          menuIdL: null,
          itemId: linked || null,
          unitLabel: "จำนวน",
          isSizedDrink: size === "R" || size === "L" || size === "16A",
          sizeLabel: size === "SINGLE" ? "จำนวน" : size,
          isBomPending: row.is_bom_pending === true || price === 0,
          approverName: (row.is_bom_pending === true || price === 0) ? (approverByMenu.get(text(row.id)) || "") : "",
          retailPrice: price,
          bindMenuId: (row.is_bom_pending === true || price === 0) ? text(row.id) : null,
        });
        continue;
      }
      const key = `${categoryCode}:${name}`;
      const current = grouped.get(key) || { key, categoryCode, label: name, shortCode: text(row.menu_code), menuIdR: null, menuIdL: null, itemId: null, unitLabel: "จำนวน", isSizedDrink: false, sizeLabel: "R", isBomPending: false, approverName: "", retailPrice: num(row.retail_price), bindMenuId: null };
      if (linked && !current.itemId) current.itemId = linked;
      if (size === "L") current.menuIdL = text(row.id);
      else { current.menuIdR = text(row.id); current.sizeLabel = size === "SINGLE" ? "จำนวน" : size; }
      if (size === "R" || size === "L" || size === "16A") current.isSizedDrink = true;
      const price = num(row.retail_price);
      if (price === 0) current.retailPrice = 0;
      if (row.is_bom_pending === true || price === 0) {
        current.isBomPending = row.is_bom_pending === true || current.isBomPending;
        current.bindMenuId = text(row.id);
        current.approverName = approverByMenu.get(text(row.id)) || current.approverName;
      }
      grouped.set(key, current);
    }
    for (const row of asRows(items.error ? [] : items.data)) {
      if (row.is_provisional_hidden === true) continue;
      const category = text(row.item_category);
      const shortCode = text(row.short_code);
      const itemId = text(row.id);
      if (linkedItemIds.has(itemId)) continue;
      if (text(row.closing_count_mode) === "FULL_BOX_PAR_CHECK" || ["VI", "CI", "TI", "CONE"].includes(shortCode)) continue;
      if (shortCode === "SLEEVE-HOT" || shortCode === "SLEEVE-R") continue;
      if (!["BAKERY_FROZEN", "ICE_CREAM", "MERCHANDISE"].includes(category) && !/^(CJ|SLEEVE|0\.5CF|1CF)/.test(shortCode)) continue;
      const name = text(row.name_th);
      const code = category === "MERCHANDISE" ? findCat(["LUCKY_COLLECTIBLE", "MERCH"], /ของสะสม/) : pick(`${category} ${name} ${shortCode}`);
      const unit = text(row.count_uom) || "ชิ้น";
      if (comboCodes.has(code)) continue;
      grouped.set(`item:${itemId}`, { key: `item:${itemId}`, categoryCode: code, label: name, shortCode, menuIdR: null, menuIdL: null, itemId, unitLabel: unit, isSizedDrink: false, sizeLabel: unit, isBomPending: false, approverName: "", retailPrice: 0, bindMenuId: null });
    }
    return result({ categories: cats.filter((cat) => cat.groupType !== "COMBO_VIRTUAL"), rows: [...grouped.values()] });
  } catch (error) {
    return caught(empty, error, "อ่านหมวดสลิป POS ไม่สำเร็จ");
  }
}

export async function loadMorningShiftFiguresAction(branchCode: string, workDate: string): Promise<FnbActionResult<{ hasMorning: boolean; verified: boolean; verificationStatus: string; orderCount: number; gross: number; discount: number; net: number; cash: number; qr: number; lineman: number; grab: number; webapp: number; drawerBaseline: number; morningCashInDrawer: number; openingFloat: number; lines: { key: string; qtyR: number; qtyL: number }[]; morningMenus: { menuId: string | null; itemId: string | null; linkedItemId: string | null; rawMenuName: string; cupSize: string; qtySold: number; salesAmount: number }[]; morningMenuTotalQty: number; morningMenuTotalAmount: number }>> {
  const empty = { hasMorning: false, verified: false, verificationStatus: "", orderCount: 0, gross: 0, discount: 0, net: 0, cash: 0, qr: 0, lineman: 0, grab: 0, webapp: 0, drawerBaseline: 0, morningCashInDrawer: 0, openingFloat: 0, lines: [] as { key: string; qtyR: number; qtyL: number }[], morningMenus: [] as { menuId: string | null; itemId: string | null; linkedItemId: string | null; rawMenuName: string; cupSize: string; qtySold: number; salesAmount: number }[], morningMenuTotalQty: 0, morningMenuTotalAmount: 0 };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(empty, access.error);
    const row = await schemaAdmin().schema("fnb").from("shift_closings").select("id,verification_status,order_count,gross_sales,discount_total,net_sales_inc_vat,cash_pos_amount,qr_amount,lineman_gross_amount,grab_gross_amount,webapp_amount,opening_float_amount,handover_counted_drawer_cash,actual_drawer_total_cash,drawer_total_cash_counted,handover_status,handover_accepted_by_name,maker_name,staff_name,full_day_raw_snapshot_json").eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", "MORNING").limit(1);
    const morning = asRows(row.data)[0];
    if (!morning) return result(empty);
    const morningStatus = text(morning.verification_status);
    const floatAmt = num(morning.opening_float_amount) > 0 ? num(morning.opening_float_amount) : 1200;
    const drawerBaseline = num(morning.handover_counted_drawer_cash) > 0
      ? num(morning.handover_counted_drawer_cash)
      : (num(morning.actual_drawer_total_cash) || num(morning.drawer_total_cash_counted) || (floatAmt + num(morning.cash_pos_amount)));
    const morningCashInDrawer = Math.max(0, Math.round((drawerBaseline - floatAmt) * 100) / 100);
    const hasData = num(morning.order_count) > 0 || num(morning.gross_sales) > 0 || num(morning.net_sales_inc_vat) > 0 || num(morning.cash_pos_amount) > 0 || num(morning.qr_amount) > 0 || num(morning.lineman_gross_amount) > 0 || num(morning.grab_gross_amount) > 0 || num(morning.webapp_amount) > 0 || drawerBaseline > 0 || ["PENDING_CO_WORKER", "VERIFIED_BY_CO_WORKER", "PENDING_MANAGER_SOLO", "RETURNED_FOR_EDIT", "REJECTED_NEEDS_FIX"].includes(morningStatus);
    if (!hasData) return result(empty);
    const snapshot = morning.full_day_raw_snapshot_json && typeof morning.full_day_raw_snapshot_json === "object" ? morning.full_day_raw_snapshot_json as { lines?: { key?: string; qtyR?: number; qtyL?: number }[] } : {};
    const menuQuery = await schemaAdmin().schema("fnb").from("shift_menu_sales").select("menu_id,item_id,linked_item_id,raw_menu_name,cup_size,qty_sold,sales_amount").eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", "MORNING").limit(500);
    const morningMenus = asRows(menuQuery.error ? [] : menuQuery.data).map((item) => ({
      menuId: text(item.menu_id) || null,
      itemId: text(item.item_id) || null,
      linkedItemId: text(item.linked_item_id) || null,
      rawMenuName: text(item.raw_menu_name),
      cupSize: text(item.cup_size),
      qtySold: num(item.qty_sold),
      salesAmount: num(item.sales_amount),
    }));
    return result({
      hasMorning: true,
      verified: morningStatus === "VERIFIED_BY_CO_WORKER" || morningStatus === "PENDING_MANAGER_SOLO",
      verificationStatus: morningStatus,
      orderCount: num(morning.order_count),
      gross: num(morning.gross_sales),
      discount: num(morning.discount_total),
      net: num(morning.net_sales_inc_vat),
      cash: num(morning.cash_pos_amount),
      qr: num(morning.qr_amount),
      lineman: num(morning.lineman_gross_amount),
      grab: num(morning.grab_gross_amount),
      webapp: num(morning.webapp_amount),
      drawerBaseline,
      morningCashInDrawer,
      openingFloat: floatAmt,
      lines: Array.isArray(snapshot.lines) ? snapshot.lines.map((line) => ({ key: text(line.key), qtyR: num(line.qtyR), qtyL: num(line.qtyL) })) : [],
      morningMenus,
      morningMenuTotalQty: morningMenus.reduce((sum, item) => sum + item.qtySold, 0),
      morningMenuTotalAmount: morningMenus.reduce((sum, item) => sum + item.salesAmount, 0),
    });
  } catch (error) {
    return caught(empty, error, "อ่านยอดกะเช้าไม่สำเร็จ");
  }
}

type ShiftLine = { key: string; label: string; menuIdR: string | null; menuIdL: string | null; itemId: string | null; qtyR: number; qtyL: number; categoryCode?: string; categoryName?: string };

function isPastLastWorkDate(row: Record<string, unknown>, todayIso: string): boolean {
  const last = text(row.scheduled_last_work_date).slice(0, 10);
  return Boolean(last && /^\d{4}-\d{2}-\d{2}$/.test(last) && last < todayIso);
}

async function readEmployeePin(employeeId: string): Promise<{ pin: string; name: string } | null> {
  const employee = asRows((await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active,scheduled_last_work_date").eq("id", employeeId).limit(1)).data)[0];
  if (!employee || text(employee.employment_status) !== "ACTIVE" || employee.is_active === false) return null;
  if (isPastLastWorkDate(employee, todayBangkok())) return null;
  const userId = text(employee.user_id);
  if (!userId) return null;
  const profile = await schemaAdmin().from("user_profiles").select("pin_code").eq("id", userId).maybeSingle();
  const pin = text((profile.data as { pin_code?: string } | null)?.pin_code);
  if (!pin) return null;
  return { pin, name: text(employee.nickname) || text(employee.full_name_th) };
}

export async function savePosShiftDraftAction(input: { branchCode: string; workDate: string; shiftType: "MORNING" | "AFTERNOON"; staffName: string; makerEmployeeId?: string; periodScope: "SHIFT_ONLY" | "FULL_DAY"; menuPeriodScope?: "SHIFT_ONLY" | "FULL_DAY"; orders: string; gross: string; free: string; instant: string; online: string; gap: string; net: string; cash: string; qr: string; lineman: string; grab: string; webapp: string; reason: string; footer: string; menuChecksumOverrideReason?: string; actualDrawer: string; depositChannel: string; lines: { key: string; qtyR: number; qtyL: number }[]; ocrLines: FnbPosMenuSlipLine[]; photos: { pos: string[]; menu: string[]; lineman: string[]; grab: string[]; seven: string[] }; fullDayPosPhotos: string[]; fullDayMenuPhotos: string[] }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("shift_closings").select("id,status,verification_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType).limit(1);
    const existing = asRows(listed.data)[0];
    const existingStatus = text(existing?.status);
    const existingVerif = text(existing?.verification_status);
    if (existing && !["", "DRAFT", "RETURNED_FOR_EDIT", "REJECTED_NEEDS_FIX"].includes(existingVerif)) return result({ ok: true });
    const amount = (value: string) => Number(value) || 0;
    const lines = input.lines.filter((line) => line.qtyR > 0 || line.qtyL > 0);
    const payload = {
      branch_code: input.branchCode,
      work_date: input.workDate,
      shift_type: input.shiftType,
      staff_name: input.staffName || access.displayActorName,
      maker_name: input.staffName || access.displayActorName,
      maker_employee_id: input.makerEmployeeId || null,
      status: existingStatus || "DRAFT",
      verification_status: existingVerif || "DRAFT",
      slip_period_scope: input.periodScope,
      order_count: amount(input.orders),
      gross_sales: amount(input.gross),
      free_bill_discount: amount(input.free),
      instant_pos_discount: amount(input.instant),
      online_discount_amount: amount(input.online),
      delivery_price_diff_discount: amount(input.gap),
      net_sales_inc_vat: amount(input.net),
      cash_pos_amount: amount(input.cash),
      qr_amount: amount(input.qr),
      lineman_gross_amount: amount(input.lineman),
      grab_gross_amount: amount(input.grab),
      webapp_amount: amount(input.webapp),
      cash_variance_reason: input.reason,
      pos_slip_footer_total_qty: amount(input.footer),
      actual_drawer_total_cash: input.actualDrawer.trim() === "" ? null : amount(input.actualDrawer),
      deposit_channel: input.depositChannel || null,
      slip_image_urls: input.photos.pos,
      slip_photo_urls: input.photos.pos,
      pos_menu_slip_urls: input.photos.menu,
      menu_slip_image_urls: input.photos.menu,
      lineman_report_urls: input.photos.lineman,
      grab_report_urls: input.photos.grab,
      seven_eleven_slip_url: input.photos.seven[0] || null,
      full_day_pos_slip_urls: input.fullDayPosPhotos,
      full_day_menu_slip_urls: input.fullDayMenuPhotos,
      report_attachments_json: { lineman: input.photos.lineman, grab: input.photos.grab },
      full_day_raw_snapshot_json: {
        raw: {
          orderCount: amount(input.orders),
          grossSales: amount(input.gross),
          freeBillDiscount: amount(input.free),
          instantDiscount: amount(input.instant),
          onlineDiscount: amount(input.online),
          deliveryGap: amount(input.gap),
          netSales: amount(input.net),
          cashPos: amount(input.cash),
          qr: amount(input.qr),
          lineman: amount(input.lineman),
          grab: amount(input.grab),
          webapp: amount(input.webapp),
          cashReason: input.reason,
          footerQty: amount(input.footer),
          menuChecksumOverrideReason: text(input.menuChecksumOverrideReason),
          actualDrawer: input.actualDrawer.trim() === "" ? "" : amount(input.actualDrawer),
          depositChannel: input.depositChannel,
          periodScope: input.periodScope,
          menuPeriodScope: input.menuPeriodScope || (input.shiftType === "AFTERNOON" ? "FULL_DAY" : "SHIFT_ONLY"),
          lines,
          ocrLines: input.ocrLines,
        },
      },
    };
    const written = existing?.id
      ? await db.from("shift_closings").update(payload).eq("id", text(existing.id))
      : await db.from("shift_closings").insert(payload);
    if (written.error) return fail({ ok: false }, written.error, "บันทึกร่างปิดกะไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกร่างปิดกะไม่สำเร็จ");
  }
}

type MenuNetRow = { menuId: string | null; itemId: string | null; linkedItemId: string | null; rawMenuName: string; cupSize: string; qty: number; salesAmount: number; posCategoryCode?: string; posCategoryName?: string };

function menuNameKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

function subtractMorningMenus(rows: MenuNetRow[], morningMenus: { menuId: string | null; itemId: string | null; linkedItemId: string | null; rawMenuName: string; cupSize: string; qtySold: number }[]): (MenuNetRow & { fullQty: number; taken: number; netQty: number })[] {
  const pool = morningMenus.map((row) => ({ ...row, left: row.qtySold }));
  const idOf = (value: string | null | undefined) => (value || "").trim();
  return rows.map((row) => {
    const fullQty = row.qty;
    let indexes: number[] = [];
    if (idOf(row.menuId)) indexes = pool.flatMap((item, index) => idOf(item.menuId) === idOf(row.menuId) && item.left > 0 ? [index] : []);
    else if (idOf(row.itemId) || idOf(row.linkedItemId)) {
      const wanted = [idOf(row.itemId), idOf(row.linkedItemId)].filter(Boolean);
      indexes = pool.flatMap((item, index) => {
        const known = [idOf(item.itemId), idOf(item.linkedItemId)].filter(Boolean);
        return item.left > 0 && wanted.some((id) => known.includes(id)) ? [index] : [];
      });
    } else {
      const name = menuNameKey(row.rawMenuName);
      const size = (row.cupSize || "").trim().toUpperCase();
      indexes = pool.flatMap((item, index) => item.left > 0 && menuNameKey(item.rawMenuName) === name && (item.cupSize || "").trim().toUpperCase() === size ? [index] : []);
    }
    let need = fullQty;
    let taken = 0;
    for (const index of indexes) {
      if (need <= 0) break;
      const bite = Math.min(need, pool[index].left);
      pool[index].left -= bite;
      taken += bite;
      need -= bite;
    }
    const netQty = Math.max(0, Math.round((fullQty - taken) * 1000) / 1000);
    const salesAmount = fullQty > 0 ? Math.round(row.salesAmount * (netQty / fullQty) * 100) / 100 : 0;
    return { ...row, qty: netQty, salesAmount, fullQty, taken, netQty };
  });
}

export async function submitPosShiftAction(input: {
  branchCode: string;
  workDate: string;
  shiftType: "MORNING" | "AFTERNOON";
  staffName: string;
  periodScope: "SHIFT_ONLY" | "FULL_DAY";
  menuPeriodScope?: "SHIFT_ONLY" | "FULL_DAY";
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
  webapp: number;
  onlineDiscount: number;
  cashCounted: number;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
  supervisorOverride?: boolean;
  cashReason: string;
  footerQty: number;
  menuChecksumOverrideReason?: string;
  lines: ShiftLine[];
  photos: { pos: string[]; menu: string[]; lineman: string[]; grab: string[]; seven: string[] };
  fullDayPosPhotos?: string[];
  fullDayMenuPhotos?: string[];
  ocrLines?: { rawMenuName: string; cupSize: string; qtySold: number; salesAmount: number; posCategoryName: string; menuId: string | null; itemId?: string | null; linkedItemId?: string | null; isToppingAddon?: boolean; matchedCategoryCode?: string }[];
  mode: "PENDING_CO_WORKER" | "PENDING_MANAGER_SOLO";
  makerEmployeeId: string;
  brandCode?: string;
  openingFloat?: number;
  actualDrawer?: number;
  depositChannel?: string;
  makerPin?: string;
  coWorkerCheckerEmployeeId?: string;
  coWorkerPin?: string;
  lateReasonCategory?: string;
  lateReasonText?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const workDate = input.workDate || todayBangkok();
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const today = todayBangkok();
    const daysLate = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${workDate.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
    const monthLocked = await fnbMonthLockMessage(input.branchCode, workDate, input.brandCode);
    if (monthLocked) return result({ ok: false }, monthLocked);
    if (daysLate > 3 && !isFnbExecutive(access.ctx, input.brandCode)) return result({ ok: false }, "เกินกรอบเวลาลงข้อมูลปิดกะย้อนหลัง 3 วัน กรุณาแจ้งพี่มะเส็งตรวจสอบและเปิดโหมดช่วยเหลือ");
    if (daysLate > 0 && !isFnbExecutive(access.ctx, input.brandCode) && (input.lateReasonText || "").trim().length < 6) return result({ ok: false }, "กรุณาระบุเหตุผลที่ส่งข้อมูลปิดกะย้อนหลังอย่างน้อย 6 ตัวอักษร");
    const blocked = await verifyShiftWriteAccess({
      branchCode: input.branchCode,
      workDate,
      targetShift: input.shiftType === "MORNING" ? "SHIFT_1" : "SHIFT_2",
      userId: access.userId,
      clientShiftSlot: input.clientShiftSlot,
      isSupervisorOverride: input.supervisorOverride === true,
    });
    if (blocked) return result({ ok: false }, blocked);
    const morningPack = input.shiftType === "AFTERNOON" ? (await loadMorningShiftFiguresAction(input.branchCode, workDate)).data : null;
    const morning = input.periodScope === "FULL_DAY" && morningPack?.hasMorning ? morningPack : null;
    const net = (value: number, morningValue: number) => Math.max(0, Math.round((value - (morning ? morningValue : 0)) * 100) / 100);
    const orderCount = morning ? Math.max(0, input.orderCount - morning.orderCount) : input.orderCount;
    const gross = net(input.grossSales, morning?.gross || 0);
    const discount = net(input.freeBillDiscount + input.instantDiscount + input.onlineDiscount + input.deliveryGap, morning?.discount || 0);
    const sales = net(input.netSales, morning?.net || 0);
    const cash = net(input.cashPos, morning?.cash || 0);
    const qr = net(input.qr, morning?.qr || 0);
    const lineman = net(input.lineman, morning?.lineman || 0);
    const grab = net(input.grab, morning?.grab || 0);
    const webapp = net(input.webapp, morning?.webapp || 0);
    const lines = input.lines.map((line) => {
      const prior = morning?.lines.find((item) => item.key === line.key);
      return { ...line, qtyR: Math.max(0, line.qtyR - (prior?.qtyR || 0)), qtyL: Math.max(0, line.qtyL - (prior?.qtyL || 0)) };
    }).filter((line) => line.qtyR > 0 || line.qtyL > 0);
    const keyed = lines.reduce((sum, line) => sum + line.qtyR + line.qtyL, 0);
    const float = input.openingFloat && input.openingFloat > 0 ? input.openingFloat : 1200;
    const actualDrawer = Number(input.actualDrawer);
    const db = schemaAdmin().schema("fnb");
    const drawerBaseline = input.shiftType === "AFTERNOON"
      ? (morningPack && morningPack.drawerBaseline > 0 ? morningPack.drawerBaseline : float)
      : float;
    const salesCash = Number.isFinite(actualDrawer)
      ? Math.round((actualDrawer - (input.shiftType === "AFTERNOON" ? drawerBaseline : float)) * 100) / 100
      : input.cashCounted;
    if (input.shiftType === "MORNING" && Number.isFinite(actualDrawer) && actualDrawer > float + cash + 900) {
      return result({ ok: false }, "ยอดเงินในเก๊ะสูงกว่ายอดที่ควรมีเกิน 900 บาท กรุณาตรวจว่าไม่ได้บวกเงินทอนซ้ำ");
    }
    const preListed = await db.from("shift_closings").select("id,status,verification_status,report_attachments_json").eq("branch_code", input.branchCode).eq("work_date", workDate).eq("shift_type", input.shiftType).limit(1);
    const preExisting = asRows(preListed.data)[0];
    const preExistingId = text(preExisting?.id);
    const priorStatus = text(preExisting?.verification_status) || text(preExisting?.status);
    const reopenEdit = ["DRAFT", "RETURNED_FOR_EDIT", "REJECTED_NEEDS_FIX"].includes(priorStatus);
    const maker = input.makerEmployeeId ? asRows((await db.from("employees").select("id,nickname,full_name_th").eq("id", input.makerEmployeeId).limit(1)).data)[0] : null;
    const resolvedStaffName = text(maker?.nickname) || text(maker?.full_name_th) || input.staffName || access.displayActorName;
    const pairPin = Boolean(input.coWorkerCheckerEmployeeId && input.coWorkerPin);
    let checkerName = "";
    if (pairPin) {
      if (input.coWorkerCheckerEmployeeId === input.makerEmployeeId) return result({ ok: false }, "ผู้ตรวจทานต้องเป็นคนละคนกับผู้คีย์");
      const checker = await readEmployeePin(input.coWorkerCheckerEmployeeId || "");
      if (!checker || !/^\d{6}$/.test(input.coWorkerPin || "") || checker.pin !== input.coWorkerPin) return result({ ok: false }, "รหัส PIN คู่กะผู้ตรวจทานไม่ถูกต้อง");
      checkerName = checker.name;
    } else if (input.supervisorOverride !== true) {
      const makerPin = await readEmployeePin(input.makerEmployeeId);
      if (!makerPin || !/^\d{6}$/.test(input.makerPin || "") || makerPin.pin !== input.makerPin) return result({ ok: false }, "กรุณากรอกรหัส PIN 6 หลักของผู้คีย์เพื่อยืนยันความถูกต้องของรายการขายตามสลิป");
    }
    const mappedDepositChannel = input.shiftType === "MORNING"
      ? "HOLD_FOR_AFTERNOON"
      : input.depositChannel === "SAFE_OVERNIGHT" || input.depositChannel === "PENDING_NEXT_DAY_DEPOSIT"
        ? "PENDING_NEXT_DAY_DEPOSIT"
        : input.depositChannel === "BANK_DIRECT"
          ? "BANK_DIRECT"
          : "SEVEN_ELEVEN_EOD";
    const eodDepositCash = input.shiftType === "AFTERNOON" && Number.isFinite(actualDrawer) ? Math.max(0, Math.round((actualDrawer - float) * 100) / 100) : 0;
    const rpcDepositMethod = input.shiftType === "MORNING" ? "HOLD_NEXT_SHIFT" : (mappedDepositChannel === "BANK_DIRECT" ? "BANK_DIRECT" : mappedDepositChannel === "SEVEN_ELEVEN_EOD" ? "SEVEN_ELEVEN" : "HOLD_NEXT_SHIFT");
    const rpcSevenFee = input.shiftType === "AFTERNOON" && mappedDepositChannel === "SEVEN_ELEVEN_EOD" && (eodDepositCash > 0 || Boolean(input.photos.seven[0])) ? 15 : 0;
    const saved = await callFnbRpc("record_shift_closing_transaction", {
      p_branch_code: input.branchCode,
      p_work_date: workDate,
      p_shift_type: input.shiftType,
      p_entry_mode: "POS_SLIP",
      p_staff_name: resolvedStaffName,
      p_order_count: orderCount,
      p_gross_sales: gross,
      p_discount_total: discount,
      p_delivery_price_diff_discount: input.deliveryGap,
      p_net_sales_inc_vat: sales,
      p_cash_pos_amount: cash,
      p_cash_counted_amount: Number.isFinite(actualDrawer) ? salesCash : input.cashCounted,
      p_cash_variance_reason: input.cashReason,
      p_pos_qr_amount: qr,
      p_pos_lineman_amount: lineman,
      p_pos_grab_amount: grab,
      p_pos_webapp_amount: webapp,
      p_qr_amount: qr,
      p_lineman_gross_amount: lineman,
      p_grab_gross_amount: grab,
      p_webapp_amount: webapp,
      p_deposit_method: rpcDepositMethod,
      p_seven_eleven_fee_thb: rpcSevenFee,
      p_seven_eleven_deposit_amount: mappedDepositChannel === "SEVEN_ELEVEN_EOD" ? eodDepositCash : 0,
      p_seven_eleven_slip_url: input.shiftType === "AFTERNOON" ? (input.photos.seven[0] || null) : null,
      ...(preExistingId ? {
        p_is_edit: true,
        p_edit_reason: input.cashReason?.trim() || "บันทึกปรับปรุงข้อมูลปิดกะก่อนยืนยัน",
        p_is_super_admin: reopenEdit ? true : (text(preExisting?.verification_status) !== "VERIFIED_BY_CO_WORKER" ? true : isFnbExecutive(access.ctx, input.brandCode)),
        p_actor_user_id: access.userId,
      } : {}),
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกปิดกะไม่สำเร็จ");
    const rpcBody = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (rpcBody.ok === false) return result({ ok: false }, text(rpcBody.error) || text(rpcBody.message) || "บันทึกปิดกะไม่สำเร็จ");
    if (rpcBody.mode === "PENDING_APPROVAL") return result({ ok: true });
    const existingAfter = await db.from("shift_closings").select("id,report_attachments_json").eq("branch_code", input.branchCode).eq("work_date", workDate).eq("shift_type", input.shiftType).limit(1);
    const attachmentRow = asRows(existingAfter.data)[0] || preExisting;
    const id = text(rpcBody.shift_closing_id) || preExistingId || text(asRows(existingAfter.data)[0]?.id);
    if (!id) return result({ ok: false }, "ยังไม่พบแถวปิดกะหลังบันทึก");
    const rawMenuScope = input.menuPeriodScope || input.periodScope;
    const effectiveMenuScope: "SHIFT_ONLY" | "FULL_DAY" = rawMenuScope === "FULL_DAY" ? "FULL_DAY" : "SHIFT_ONLY";
    const priceRows = await db.from("menus").select("id,retail_price,linked_item_id").eq("brand_code", input.brandCode || "").eq("is_active", true).limit(800);
    const priceOf = new Map(asRows(priceRows.data).map((row) => [text(row.id), num(row.retail_price)]));
    const linkedOf = new Map(asRows(priceRows.data).map((row) => [text(row.id), text(row.linked_item_id)]));
    const scanned = (input.ocrLines || []).filter((line) => line.qtySold > 0);
    const catalogAlreadyNet = Boolean(morning) && input.lines.some((line) => {
      const prior = morning?.lines.find((item) => item.key === line.key);
      return (prior?.qtyR || 0) > 0 || (prior?.qtyL || 0) > 0;
    });
    const sourceRows: MenuNetRow[] = scanned.length > 0 ? scanned.map((line) => ({
      menuId: line.menuId,
      itemId: line.itemId || line.linkedItemId || null,
      linkedItemId: line.linkedItemId || null,
      rawMenuName: line.rawMenuName,
      cupSize: line.cupSize || (line.isToppingAddon ? "SINGLE" : "R"),
      qty: line.qtySold,
      salesAmount: line.salesAmount,
      posCategoryCode: line.matchedCategoryCode || "",
      posCategoryName: line.posCategoryName,
    })) : lines.flatMap((line) => {
      const sizes = [
        line.qtyR > 0 ? { size: "R", qty: line.qtyR, menuId: line.menuIdR } : null,
        line.qtyL > 0 ? { size: "L", qty: line.qtyL, menuId: line.menuIdL } : null,
      ].filter((row): row is { size: string; qty: number; menuId: string | null } => Boolean(row));
      return sizes.map((size) => ({
        menuId: size.menuId,
        itemId: line.itemId,
        linkedItemId: line.itemId,
        rawMenuName: line.label,
        cupSize: size.size,
        qty: size.qty,
        salesAmount: Math.round(size.qty * (priceOf.get(size.menuId || "") || 0) * 100) / 100,
        posCategoryCode: line.categoryCode || "",
        posCategoryName: line.categoryName || "",
      }));
    });
    const subtractMenus = input.shiftType === "AFTERNOON" && effectiveMenuScope === "FULL_DAY" && (morningPack?.morningMenus.length ?? 0) > 0 && (scanned.length > 0 || !catalogAlreadyNet);
    const netted = subtractMenus ? subtractMorningMenus(sourceRows, morningPack?.morningMenus ?? []) : sourceRows.map((row) => ({ ...row, fullQty: row.qty, taken: 0, netQty: row.qty }));
    const kept = netted.filter((row) => row.netQty > 0);
    const menuRows = kept.map((row) => {
      const linked = row.linkedItemId || linkedOf.get(row.menuId || "") || row.itemId || null;
      return {
        shift_closing_id: id,
        branch_code: input.branchCode,
        work_date: workDate,
        shift_type: input.shiftType,
        brand_code: input.brandCode || "",
        menu_id: row.menuId,
        item_id: row.itemId || linked,
        linked_item_id: linked,
        raw_menu_name: row.rawMenuName,
        cup_size: row.cupSize,
        qty_sold: row.netQty,
        sales_amount: row.salesAmount,
        ...(subtractMenus ? { full_day_slip_qty: row.fullQty, morning_subtracted_qty: row.taken } : {}),
        pos_category_code: row.posCategoryCode || "",
        pos_category_name: row.posCategoryName || "",
      };
    });
    const menuKeyed = sourceRows.length > 0 ? netted.reduce((sum, row) => sum + row.netQty, 0) : keyed;
    const updated = await db.from("shift_closings").update({
      slip_period_scope: input.periodScope,
      free_bill_discount: input.freeBillDiscount,
      instant_pos_discount: input.instantDiscount,
      online_discount_amount: input.onlineDiscount,
      pos_promo_coupon_discount: input.onlineDiscount,
      delivery_price_diff_discount: input.deliveryGap,
      slip_image_urls: input.photos.pos,
      slip_photo_urls: input.photos.pos,
      pos_menu_slip_urls: input.photos.menu,
      menu_slip_image_urls: input.photos.menu,
      report_attachments_json: {
        lineman: input.photos.lineman,
        grab: input.photos.grab,
        supplemental: Array.isArray((attachmentRow?.report_attachments_json as { supplemental?: unknown } | null)?.supplemental)
          ? (attachmentRow?.report_attachments_json as { supplemental?: unknown }).supplemental
          : [],
      },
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
        morning_sender_user_id: access.userId,
        morning_sender_employee_id: input.makerEmployeeId || null,
      } : {}),
      ...(input.shiftType === "AFTERNOON" && Number.isFinite(actualDrawer) ? {
        pos_slip_mode: input.periodScope === "FULL_DAY" ? "CUMULATIVE_FULL_DAY" : "SHIFT_ONLY",
        opening_float_amount: float,
        expected_drawer_cash: Math.round((drawerBaseline + cash) * 100) / 100,
        drawer_baseline_from_morning: drawerBaseline,
        morning_cash_brought_forward: Math.max(0, Math.round((drawerBaseline - float) * 100) / 100),
        actual_drawer_total_cash: actualDrawer,
        drawer_total_cash_counted: actualDrawer,
        cash_counted_amount: salesCash,
        total_cash_for_eod_deposit: eodDepositCash,
        deposit_channel: mappedDepositChannel,
        seven_eleven_deposit_amount: mappedDepositChannel === "SEVEN_ELEVEN_EOD" ? eodDepositCash : 0,
        seven_eleven_fee_thb: rpcSevenFee,
      } : {}),
      full_day_pos_slip_urls: input.fullDayPosPhotos || [],
      full_day_menu_slip_urls: input.fullDayMenuPhotos || [],
      pos_slip_footer_total_qty: input.footerQty,
      keyed_menu_total_qty: menuKeyed,
      full_day_raw_snapshot_json: { raw: { ...input, makerPin: undefined, coWorkerPin: undefined, menuChecksumOverrideReason: text(input.menuChecksumOverrideReason), lines: input.lines.filter((line) => line.qtyR > 0 || line.qtyL > 0) }, lines },
      maker_employee_id: input.makerEmployeeId || null,
      maker_name: resolvedStaffName,
      maker_submitted_at: new Date().toISOString(),
      verification_status: input.mode,
      checker_employee_id: null,
      checker_name: null,
      checker_method: null,
      checker_verified_at: null,
    }).eq("id", id);
    if (updated.error) return fail({ ok: false }, updated.error, "บันทึกสถานะตรวจทานไม่สำเร็จ");
    if (daysLate > 0) {
      const deadlineMs = Date.parse(`${workDate.slice(0, 10)}T${input.shiftType === "MORNING" ? "14:30:00" : "22:30:00"}+07:00`);
      const lateHours = Math.max(0.5, Math.round(((Date.now() - deadlineMs) / 3_600_000) * 10) / 10);
      const latePatch = {
        is_late_backfill: true,
        late_backfill_hours: lateHours,
        late_reason_category: input.lateReasonCategory || "OTHER",
        late_reason_text: (input.lateReasonText || "ผู้บริหารบันทึกย้อนหลัง").trim(),
        late_exec_ack_status: isFnbExecutive(access.ctx, input.brandCode) ? "EXEC_ACKNOWLEDGED" : "PENDING_EXEC_ACK",
        ...(isFnbExecutive(access.ctx, input.brandCode) ? {
          late_exec_ack_by_user_id: access.userId,
          late_exec_ack_by_name: access.displayActorName,
          late_exec_ack_at: new Date().toISOString(),
        } : {}),
      };
      const lateSaved = await db.from("shift_closings").update(latePatch).eq("id", id);
      if (lateSaved.error && !/is_late_backfill|late_/i.test(lateSaved.error.message || "")) {
        return fail({ ok: false }, lateSaved.error, "บันทึกเหตุผลส่งข้อมูลย้อนหลังไม่สำเร็จ");
      }
      if (!isFnbExecutive(access.ctx, input.brandCode)) {
        const brand = (input.brandCode === "CHATORN" ? "CHATORN" : "LUCKY_CUP") as FnbBrandCode;
        void notifyManagerRealtimeShiftChange({
          brand,
          heading: "⏰ พนักงานส่งข้อมูลปิดกะย้อนหลัง (รอผู้บริหารกดรับทราบ)",
          branchCode: input.branchCode,
          lines: [
            `วันที่ขาย ${workDate}`,
            `กะ ${input.shiftType === "MORNING" ? "เช้า" : "บ่าย"}`,
            `ผู้คีย์ ${resolvedStaffName}`,
            `ยอดสุทธิ ${input.netSales.toLocaleString("th-TH")} บาท`,
            `ล่าช้า ${lateHours} ชม.`,
            `เหตุผล ${(input.lateReasonText || "").trim() || "-"}`,
          ],
        }).catch(() => undefined);
      }
    }
    if (id) await db.from("stock_ledger").delete().eq("ref_table", "shift_closings").eq("ref_id", id).eq("tx_type", "POS_SALE_OUT");
    await db.from("shift_menu_sales").delete().eq("branch_code", input.branchCode).eq("work_date", workDate).eq("shift_type", input.shiftType);
    if (menuRows.length > 0) {
      const inserted = await db.from("shift_menu_sales").insert(menuRows);
      if (inserted.error) return fail({ ok: false }, inserted.error, "บันทึกรายการเมนูขายไม่สำเร็จ");
    }
    const synced = await syncClosingPosSoldQtyAction(input.branchCode, workDate);
    if (synced) return result({ ok: false }, synced);
    if (pairPin) {
      const verified = await db.from("shift_closings").update({
        verification_status: "VERIFIED_BY_CO_WORKER",
        checker_employee_id: input.coWorkerCheckerEmployeeId,
        checker_name: checkerName,
        checker_method: "SAME_DEVICE_PIN",
        checker_verified_at: new Date().toISOString(),
      }).eq("id", id);
      if (verified.error) return fail({ ok: false }, verified.error, "ยืนยันด้วย PIN คู่กะไม่สำเร็จ");
      const stockError = await deductApprovedShift(id, checkerName);
      if (stockError) return result({ ok: false }, stockError);
    } else if (input.mode === "PENDING_MANAGER_SOLO") {
      const stockError = await deductApprovedShift(id, resolvedStaffName);
      if (stockError) return result({ ok: false }, stockError);
    }
    if (input.shiftType === "AFTERNOON" || pairPin || input.mode === "PENDING_MANAGER_SOLO") {
      try {
        await tryEvaluateAndSendJasmineDailySalesDigest({ workDate, triggerSource: "POS_SHIFT_SUBMIT" });
      } catch {
        /* best-effort LINE digest */
      }
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกปิดกะไม่สำเร็จ");
  }
}

type ShiftDeskSummary = {
  periodScope: "SHIFT_ONLY" | "FULL_DAY";
  orderCount: number;
  grossSales: number;
  freeBillDiscount: number;
  instantDiscount: number;
  onlineDiscount: number;
  deliveryGap: number;
  discountTotal: number;
  netSales: number;
  cashPos: number;
  qr: number;
  lineman: number;
  grab: number;
  webapp: number;
  raw: { orderCount: number; grossSales: number; freeBillDiscount: number; instantDiscount: number; onlineDiscount: number; deliveryGap: number; netSales: number; cashPos: number; qr: number; lineman: number; grab: number; webapp: number } | null;
  openingFloat: number;
  drawerBaseline: number;
  actualDrawer: number;
  expectedDrawer: number;
  cashCounted: number;
  cashVarianceReason: string;
  depositChannel: string;
  eodDeposit: number;
  sevenFee: number;
  makerSubmittedAt: string;
  checkerVerifiedAt: string;
  checkerNote: string;
  menus: { rawMenuName: string; cupSize: string; qtySold: number; posCategoryName: string }[];
};

async function signedShots(value: unknown): Promise<{ url: string; previewUrl: string }[]> {
  const list = Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : text(value) ? [text(value)] : [];
  return Promise.all(list.map(async (url) => ({ url, previewUrl: await signFnbOperationsPhoto(url) })));
}

function savedSlipLines(value: unknown): FnbPosMenuSlipLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rec = item as Record<string, unknown>;
    const rawMenuName = text(rec.rawMenuName);
    if (!rawMenuName) return [];
    const tier = text(rec.matchTier);
    const matchTier = tier === "EXACT" || tier === "ALIAS" || tier === "FUZZY" || tier === "UNMAPPED" ? tier : "UNMAPPED";
    return [{
      lineNo: rec.lineNo == null || rec.lineNo === "" ? undefined : num(rec.lineNo),
      rawMenuName,
      cupSize: text(rec.cupSize),
      qtySold: num(rec.qtySold),
      salesAmount: num(rec.salesAmount),
      posCategoryName: text(rec.posCategoryName),
      menuId: text(rec.menuId) || null,
      itemId: text(rec.itemId) || null,
      linkedItemId: text(rec.linkedItemId) || null,
      matchedCode: text(rec.matchedCode),
      matchedName: text(rec.matchedName),
      matchedSize: text(rec.matchedSize),
      matchedCategoryCode: text(rec.matchedCategoryCode),
      matchTier,
      isToppingAddon: rec.isToppingAddon === true,
      isNewMenu: rec.isNewMenu === true,
    }];
  });
}

export async function loadCurrentShiftDeskAction(branchCode: string, workDate: string, shiftType: string): Promise<FnbActionResult<{ id: string; status: string; makerName: string; makerEmployeeId: string; checkerName: string; checkerMethod: string; net: number; keyed: number; footer: number; photos: { pos: { url: string; previewUrl: string }[]; menu: { url: string; previewUrl: string }[]; lineman: { url: string; previewUrl: string }[]; grab: { url: string; previewUrl: string }[]; seven: { url: string; previewUrl: string }[] }; fullDayPhotos: { pos: { url: string; previewUrl: string }[]; menu: { url: string; previewUrl: string }[] }; supplemental: { slot: string; url: string; previewUrl: string; reason: string; addedBy: string; addedAt: string }[]; draft: { periodScope: "SHIFT_ONLY" | "FULL_DAY"; menuPeriodScope?: "SHIFT_ONLY" | "FULL_DAY"; orders: string; gross: string; free: string; instant: string; online: string; gap: string; net: string; cash: string; qr: string; lineman: string; grab: string; webapp: string; reason: string; footer: string; menuChecksumOverrideReason?: string; actualDrawer: string; depositChannel: string; lines: { key: string; qtyR: number; qtyL: number }[]; ocrLines: FnbPosMenuSlipLine[] } | null; submittedSummary: ShiftDeskSummary | null; isLateBackfill: boolean; lateBackfillHours: number; lateReasonCategory: string; lateReasonText: string; lateExecAckStatus: string } | null>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(null, access.error);
    const deskSelect = "id,verification_status,maker_name,maker_employee_id,checker_name,checker_method,checker_note,net_sales_inc_vat,keyed_menu_total_qty,pos_slip_footer_total_qty,slip_image_urls,pos_menu_slip_urls,lineman_report_urls,grab_report_urls,seven_eleven_slip_url,full_day_pos_slip_urls,full_day_menu_slip_urls,report_attachments_json,full_day_raw_snapshot_json,slip_period_scope,order_count,gross_sales,free_bill_discount,instant_pos_discount,online_discount_amount,delivery_price_diff_discount,discount_total,cash_pos_amount,qr_amount,lineman_gross_amount,grab_gross_amount,webapp_amount,opening_float_amount,drawer_baseline_from_morning,actual_drawer_total_cash,expected_drawer_cash,cash_counted_amount,cash_variance_reason,deposit_channel,total_cash_for_eod_deposit,seven_eleven_deposit_amount,seven_eleven_fee_thb,maker_submitted_at,checker_verified_at";
    let listed = await schemaAdmin().schema("fnb").from("shift_closings").select(`${deskSelect},is_late_backfill,late_backfill_hours,late_reason_category,late_reason_text,late_exec_ack_status`).eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", shiftType).limit(1);
    if (listed.error) listed = await schemaAdmin().schema("fnb").from("shift_closings").select(deskSelect).eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", shiftType).limit(1);
    const row = asRows(listed.data)[0];
    if (!row) return result(null);
    const status = text(row.verification_status);
    const editable = status === "DRAFT" || status === "RETURNED_FOR_EDIT" || status === "REJECTED_NEEDS_FIX";
    const snap = row.full_day_raw_snapshot_json && typeof row.full_day_raw_snapshot_json === "object" ? row.full_day_raw_snapshot_json as Record<string, unknown> : null;
    const raw = snap?.raw && typeof snap.raw === "object" ? snap.raw as Record<string, unknown> : null;
    const show = (value: unknown) => {
      if (value == null || value === "") return "";
      const amount = Number(value);
      return Number.isFinite(amount) ? String(amount) : "";
    };
    const rawLines = Array.isArray(raw?.lines) ? raw.lines : [];
    const draft = editable && raw ? {
      periodScope: text(raw.periodScope) === "FULL_DAY" ? "FULL_DAY" as const : "SHIFT_ONLY" as const,
      menuPeriodScope: text(raw.menuPeriodScope) === "FULL_DAY" ? "FULL_DAY" as const : text(raw.menuPeriodScope) === "SHIFT_ONLY" ? "SHIFT_ONLY" as const : undefined,
      orders: show(raw.orderCount),
      gross: show(raw.grossSales),
      free: show(raw.freeBillDiscount),
      instant: show(raw.instantDiscount),
      online: show(raw.onlineDiscount),
      gap: show(raw.deliveryGap),
      net: show(raw.netSales),
      cash: show(raw.cashPos),
      qr: show(raw.qr),
      lineman: show(raw.lineman),
      grab: show(raw.grab),
      webapp: show(raw.webapp),
      reason: text(raw.cashReason),
      footer: show(raw.footerQty),
      menuChecksumOverrideReason: text(raw.menuChecksumOverrideReason),
      actualDrawer: show(raw.actualDrawer),
      depositChannel: text(raw.depositChannel),
      lines: rawLines.map((line) => {
        const rec = line && typeof line === "object" ? line as Record<string, unknown> : {};
        return { key: text(rec.key), qtyR: num(rec.qtyR), qtyL: num(rec.qtyL) };
      }).filter((line) => line.key),
      ocrLines: savedSlipLines(raw.ocrLines),
    } : null;
    const rawMoney = raw ? {
      orderCount: num(raw.orderCount),
      grossSales: num(raw.grossSales),
      freeBillDiscount: num(raw.freeBillDiscount),
      instantDiscount: num(raw.instantDiscount),
      onlineDiscount: num(raw.onlineDiscount),
      deliveryGap: num(raw.deliveryGap),
      netSales: num(raw.netSales),
      cashPos: num(raw.cashPos),
      qr: num(raw.qr),
      lineman: num(raw.lineman),
      grab: num(raw.grab),
      webapp: num(raw.webapp),
    } : null;
    const menuSales = await schemaAdmin().schema("fnb").from("shift_menu_sales").select("raw_menu_name,cup_size,qty_sold,pos_category_name").eq("branch_code", branchCode).eq("work_date", workDate).eq("shift_type", shiftType).limit(500);
    const submittedSummary: ShiftDeskSummary = {
      periodScope: text(row.slip_period_scope) === "FULL_DAY" || text(raw?.periodScope) === "FULL_DAY" ? "FULL_DAY" : "SHIFT_ONLY",
      orderCount: num(row.order_count),
      grossSales: num(row.gross_sales),
      freeBillDiscount: num(row.free_bill_discount),
      instantDiscount: num(row.instant_pos_discount),
      onlineDiscount: num(row.online_discount_amount),
      deliveryGap: num(row.delivery_price_diff_discount),
      discountTotal: num(row.discount_total),
      netSales: num(row.net_sales_inc_vat),
      cashPos: num(row.cash_pos_amount),
      qr: num(row.qr_amount),
      lineman: num(row.lineman_gross_amount),
      grab: num(row.grab_gross_amount),
      webapp: num(row.webapp_amount),
      raw: rawMoney,
      openingFloat: num(row.opening_float_amount),
      drawerBaseline: num(row.drawer_baseline_from_morning) || num(row.opening_float_amount),
      actualDrawer: num(row.actual_drawer_total_cash),
      expectedDrawer: num(row.expected_drawer_cash),
      cashCounted: num(row.cash_counted_amount),
      cashVarianceReason: text(row.cash_variance_reason),
      depositChannel: text(row.deposit_channel),
      eodDeposit: num(row.total_cash_for_eod_deposit) || num(row.seven_eleven_deposit_amount),
      sevenFee: num(row.seven_eleven_fee_thb),
      makerSubmittedAt: text(row.maker_submitted_at),
      checkerVerifiedAt: text(row.checker_verified_at),
      checkerNote: text(row.checker_note),
      menus: asRows(menuSales.data).map((item) => ({
        rawMenuName: text(item.raw_menu_name),
        cupSize: text(item.cup_size),
        qtySold: num(item.qty_sold),
        posCategoryName: text(item.pos_category_name) || "ไม่ระบุหมวด",
      })).filter((item) => item.qtySold > 0),
    };
    const attachments = row.report_attachments_json && typeof row.report_attachments_json === "object" ? row.report_attachments_json as { lineman?: unknown; grab?: unknown; supplemental?: unknown } : {};
    const extras = Array.isArray(attachments.supplemental) ? attachments.supplemental : [];
    return result({
      id: text(row.id),
      status,
      makerName: text(row.maker_name),
      makerEmployeeId: text(row.maker_employee_id),
      checkerName: text(row.checker_name),
      checkerMethod: text(row.checker_method),
      net: num(row.net_sales_inc_vat),
      keyed: num(row.keyed_menu_total_qty),
      footer: num(row.pos_slip_footer_total_qty),
      photos: {
        pos: await signedShots(row.slip_image_urls),
        menu: await signedShots(row.pos_menu_slip_urls),
        lineman: await signedShots(row.lineman_report_urls || attachments.lineman),
        grab: await signedShots(row.grab_report_urls || attachments.grab),
        seven: await signedShots(row.seven_eleven_slip_url),
      },
      fullDayPhotos: {
        pos: await signedShots(row.full_day_pos_slip_urls),
        menu: await signedShots(row.full_day_menu_slip_urls),
      },
      supplemental: await Promise.all(extras.map(async (item) => {
        const rec = item && typeof item === "object" ? item as Record<string, unknown> : {};
        const url = text(rec.url);
        return { slot: text(rec.slot), url, previewUrl: url ? await signFnbOperationsPhoto(url) : "", reason: text(rec.reason), addedBy: text(rec.addedBy), addedAt: text(rec.addedAt) };
      })),
      draft,
      submittedSummary,
      isLateBackfill: row.is_late_backfill === true,
      lateBackfillHours: num(row.late_backfill_hours),
      lateReasonCategory: text(row.late_reason_category),
      lateReasonText: text(row.late_reason_text),
      lateExecAckStatus: text(row.late_exec_ack_status),
    });
  } catch (error) {
    return caught(null, error, "อ่านสถานะกะไม่สำเร็จ");
  }
}

export async function withdrawShiftToDraftAction(input: { branchCode: string; workDate: string; shiftType: "MORNING" | "AFTERNOON"; reason?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const db = schemaAdmin().schema("fnb");
    const closing = await db.from("shift_closings").select("id,verification_status,maker_employee_id,submitted_by_user_id").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType).limit(1);
    const row = asRows(closing.data)[0];
    if (!row) return result({ ok: false }, "ไม่พบยอดกะ");
    const status = text(row.verification_status);
    if (status !== "PENDING_CO_WORKER" && status !== "PENDING_MANAGER_SOLO") return result({ ok: false }, "ดึงกลับได้เฉพาะยอดที่ยังรอตรวจทาน");
    const me = asRows((await db.from("employees").select("id").eq("user_id", access.userId).limit(1)).data)[0];
    const manager = isFnbExecutive(access.ctx) || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
    const maker = text(me?.id) === text(row.maker_employee_id) || access.userId === text(row.submitted_by_user_id);
    if (!manager && !maker) return result({ ok: false }, "เฉพาะผู้คีย์กะนี้หรือผู้จัดการดึงกลับมาแก้ไขได้");
    const reason = (input.reason || "").trim();
    if (reason.length < 4) return result({ ok: false }, "ระบุเหตุผลอย่างน้อย 4 ตัวอักษร");
    const updated = await db.from("shift_closings").update({ verification_status: "DRAFT", last_edit_reason: reason }).eq("id", text(row.id));
    if (updated.error) return fail({ ok: false }, updated.error, "ดึงกลับมาแก้ไขไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ดึงกลับมาแก้ไขไม่สำเร็จ");
  }
}

export async function appendVerifiedShiftPhotoAction(input: { branchCode: string; workDate: string; shiftType: "MORNING" | "AFTERNOON"; slot: string; url: string; reason: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    if (input.reason.trim().length < 4) return result({ ok: false }, "ระบุเหตุผลอย่างน้อย 4 ตัวอักษร");
    if (!["pos", "menu", "lineman", "grab", "seven"].includes(input.slot) || !input.url.startsWith("http")) return result({ ok: false }, "เลือกหมวดสลิปและแนบรูปให้ครบ");
    const db = schemaAdmin().schema("fnb");
    const closing = await db.from("shift_closings").select("id,verification_status,report_attachments_json").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", input.shiftType).limit(1);
    const row = asRows(closing.data)[0];
    if (!row || text(row.verification_status) !== "VERIFIED_BY_CO_WORKER") return result({ ok: false }, "แนบเพิ่มได้หลังคู่กะอนุมัติแล้วเท่านั้น");
    const current = row.report_attachments_json && typeof row.report_attachments_json === "object" ? row.report_attachments_json as Record<string, unknown> : {};
    const supplemental = Array.isArray(current.supplemental) ? current.supplemental : [];
    const updated = await db.from("shift_closings").update({
      report_attachments_json: {
        ...current,
        supplemental: [...supplemental, { slot: input.slot, url: input.url, reason: input.reason.trim(), addedBy: access.displayActorName, addedAt: new Date().toISOString() }],
      },
    }).eq("id", text(row.id));
    if (updated.error) return fail({ ok: false }, updated.error, "แนบรูปเพิ่มไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "แนบรูปเพิ่มไม่สำเร็จ");
  }
}

export async function listShiftCheckersAction(branchCode: string, makerEmployeeId: string): Promise<FnbActionResult<{ id: string; name: string; userId: string }[]>> {
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result([], access.error);
    try { await callFnbRpc("enforce_due_scheduled_resignations", {}); } catch { /* ignore */ }
    const people = await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,user_id,primary_branch_code,allowed_branch_codes,employment_status,is_active,scheduled_last_work_date").eq("employment_status", "ACTIVE").eq("is_active", true).limit(200);
    if (people.error) return fail([], people.error, "อ่านพนักงานไม่สำเร็จ");
    return result(asRows(people.data).filter((row) => {
      if (makerEmployeeId && text(row.id) === makerEmployeeId) return false;
      if (isPastLastWorkDate(row, todayBangkok())) return false;
      const allowed = Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((code) => text(code)) : [];
      return text(row.primary_branch_code) === branchCode || allowed.includes(branchCode);
    }).map((row) => ({ id: text(row.id), name: text(row.nickname) || text(row.full_name_th), userId: text(row.user_id) })));
  } catch (error) {
    return caught([], error, "อ่านพนักงานไม่สำเร็จ");
  }
}

async function frontSaleLocation(branchCode: string): Promise<string> {
  const listed = await schemaAdmin().schema("fnb").from("storage_locations").select("location_code,is_pos_deduction_source,zone_type,is_active").eq("branch_code", branchCode).eq("is_active", true).limit(40);
  const rows = asRows(listed.data).filter((row) => row.is_pos_deduction_source === true || text(row.zone_type) === "FRONT_DISPLAY");
  rows.sort((left, right) => Number(right.is_pos_deduction_source === true) - Number(left.is_pos_deduction_source === true));
  return text(rows[0]?.location_code) || `${branchCode}-FRONT`;
}

async function deductApprovedShift(closingId: string, actorName: string): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const sales = await db.from("shift_menu_sales").select("id,menu_id,item_id,linked_item_id,raw_menu_name,cup_size,qty_sold,sales_amount,morning_subtracted_qty,bom_deducted_at").eq("shift_closing_id", closingId).limit(500);
  const salesFallback = sales.error ? await db.from("shift_menu_sales").select("id,menu_id,item_id,linked_item_id,qty_sold,bom_deducted_at").eq("shift_closing_id", closingId).limit(500) : null;
  const closing = await db.from("shift_closings").select("id,branch_code,work_date,shift_type,gross_sales,slip_period_scope,full_day_raw_snapshot_json").eq("id", closingId).limit(1);
  const row = asRows(closing.data)[0];
  if (sales.error && salesFallback?.error) return sales.error.message || "อ่านรายการเมนูขายไม่สำเร็จ";
  let saleRows = asRows(sales.error ? salesFallback?.data : sales.data);
  const subtracted = saleRows.reduce((sum, item) => sum + num(item.morning_subtracted_qty), 0);
  if (!sales.error && text(row?.shift_type) === "AFTERNOON" && subtracted === 0 && saleRows.length > 0) {
    const snap = row?.full_day_raw_snapshot_json && typeof row.full_day_raw_snapshot_json === "object" ? row.full_day_raw_snapshot_json as Record<string, unknown> : {};
    const raw = snap.raw && typeof snap.raw === "object" ? snap.raw as Record<string, unknown> : snap;
    if (text(raw.menuPeriodScope) === "FULL_DAY") {
      const morningSales = await db.from("shift_menu_sales").select("menu_id,item_id,linked_item_id,raw_menu_name,cup_size,qty_sold,is_bom_deducted").eq("branch_code", text(row?.branch_code)).eq("work_date", text(row?.work_date)).eq("shift_type", "MORNING").limit(500);
      const morningRows = asRows(morningSales.data);
      if (morningRows.length > 0) {
        const adjusted = subtractMorningMenus(saleRows.map((item) => ({
          menuId: text(item.menu_id) || null,
          itemId: text(item.item_id) || null,
          linkedItemId: text(item.linked_item_id) || null,
          rawMenuName: text(item.raw_menu_name),
          cupSize: text(item.cup_size),
          qty: num(item.qty_sold),
          salesAmount: num(item.sales_amount),
        })), morningRows.map((item) => ({
          menuId: text(item.menu_id) || null,
          itemId: text(item.item_id) || null,
          linkedItemId: text(item.linked_item_id) || null,
          rawMenuName: text(item.raw_menu_name),
          cupSize: text(item.cup_size),
          qtySold: num(item.qty_sold),
        })));
        for (let index = 0; index < saleRows.length; index += 1) {
          const next = adjusted[index];
          await db.from("shift_menu_sales").update({ full_day_slip_qty: next.fullQty, morning_subtracted_qty: next.taken, qty_sold: next.netQty, sales_amount: next.salesAmount }).eq("id", text(saleRows[index].id));
          saleRows[index] = { ...saleRows[index], qty_sold: next.netQty, sales_amount: next.salesAmount, morning_subtracted_qty: next.taken };
        }
      }
    }
  }
  await db.from("stock_ledger").delete().eq("ref_table", "shift_closings").eq("ref_id", closingId).eq("tx_type", "POS_SALE_OUT");
  if (saleRows.length === 0) return null;
  const menuIds = saleRows.map((item) => text(item.menu_id)).filter(Boolean);
  const menus = menuIds.length > 0 ? await db.from("menus").select("id,menu_name_th,is_bom_pending").limit(800) : null;
  const menuNameMap = new Map(asRows(menus?.data).map((item) => [text(item.id), text(item.menu_name_th)]));
  const pending = new Set(asRows(menus?.data).filter((item) => menuIds.includes(text(item.id)) && item.is_bom_pending === true).map((item) => text(item.id)));
  const ready = saleRows.filter((item) => !pending.has(text(item.menu_id)));
  const bom = menuIds.length > 0 ? await db.from("menu_bom_lines").select("menu_id,component_type,item_id,usage_qty").limit(2000) : null;
  const bomRows = asRows(bom?.data).filter((item) => menuIds.includes(text(item.menu_id)) && !pending.has(text(item.menu_id)));
  const fallbackIds = [...new Set(ready.map((sale) => text(sale.linked_item_id) || text(sale.item_id)).filter(Boolean))];
  const deductItemIds = [...new Set([...bomRows.map((item) => text(item.item_id)), ...fallbackIds].filter(Boolean))];
  const recipeItems = deductItemIds.length > 0 ? await db.from("items").select("id,recipe_per_count_uom,is_catch_weight_produce,short_code").in("id", deductItemIds).limit(800) : null;
  const recipePerCountOf = new Map(asRows(recipeItems?.data).map((item) => [text(item.id), num(item.recipe_per_count_uom)]));
  const catchWeightIds = new Set(asRows(recipeItems?.data).filter((item) => item.is_catch_weight_produce === true).map((item) => text(item.id)));
  const branchCode = text(row?.branch_code);
  const coneSubActive = await isConeTempCupActive(branchCode, text(row?.work_date));
  const coneItemIds = new Set(asRows(recipeItems?.data).filter((item) => ["IC", "CONE", "SLEEVE-ICECREAM"].includes(text(item.short_code).toUpperCase())).map((item) => text(item.id)));
  const skipCone = (itemId: string) => coneSubActive && coneItemIds.has(itemId);
  const frontLocationCode = await frontSaleLocation(branchCode);
  const movements: { branch_code: string; item_id: string; tx_date: string; tx_type: string; qty_delta: number; ref_table: string; ref_id: string; notes: string; actor_name: string }[] = [];
  for (const sale of ready) {
    const qty = num(sale.qty_sold);
    if (qty <= 0) continue;
    const note = `เมนู: ${text(sale.raw_menu_name) || menuNameMap.get(text(sale.menu_id)) || "เมนู"} (${text(sale.cup_size) || "R"})`;
    if (text(sale.menu_id)) {
      const menuBom = bomRows.filter((item) => text(item.menu_id) === text(sale.menu_id));
      const parts = menuBom.filter((item) => !["UTILITY", "PREP_BASE"].includes(text(item.component_type).toUpperCase()) && text(item.item_id));
      for (const part of parts) {
        if (catchWeightIds.has(text(part.item_id)) || skipCone(text(part.item_id))) continue;
        movements.push({ branch_code: branchCode, item_id: text(part.item_id), tx_date: text(row?.work_date), tx_type: "POS_SALE_OUT", qty_delta: -num(part.usage_qty) * qty, ref_table: "shift_closings", ref_id: closingId, notes: note, actor_name: actorName });
      }
      const fallbackItemId = text(sale.linked_item_id) || text(sale.item_id);
      if (menuBom.length === 0 && fallbackItemId && qty > 0 && !catchWeightIds.has(fallbackItemId) && !skipCone(fallbackItemId)) {
        movements.push({ branch_code: branchCode, item_id: fallbackItemId, tx_date: text(row?.work_date), tx_type: "POS_SALE_OUT", qty_delta: -qty * Math.max(recipePerCountOf.get(fallbackItemId) || 1, 1), ref_table: "shift_closings", ref_id: closingId, notes: note, actor_name: actorName });
      }
    } else if (text(sale.item_id) && qty > 0 && !catchWeightIds.has(text(sale.item_id)) && !skipCone(text(sale.item_id))) {
      movements.push({ branch_code: branchCode, item_id: text(sale.item_id), tx_date: text(row?.work_date), tx_type: "POS_SALE_OUT", qty_delta: -qty, ref_table: "shift_closings", ref_id: closingId, notes: note, actor_name: actorName });
    }
  }
  if (movements.length > 0) {
    const itemIds = [...new Set(movements.map((item) => item.item_id))];
    const costs = await db.from("items").select("id,moving_avg_cost_per_recipe_unit").in("id", itemIds).limit(800);
    const unitCost = new Map(asRows(costs.data).map((item) => [text(item.id), num(item.moving_avg_cost_per_recipe_unit)]));
    const inserted = await db.from("stock_ledger").insert(movements.map((item) => {
      const cost = unitCost.get(item.item_id) ?? 0;
      return { ...item, location_code: frontLocationCode, unit_cost_ex_vat: cost, total_cost_ex_vat: Math.round(Math.abs(item.qty_delta) * cost * 100) / 100 };
    }));
    if (inserted.error) return inserted.error.message || "ตัดสต็อกไม่สำเร็จ";
    try {
      await callFnbRpc("rollover_negative_bar_containers_atomic", {
        p_branch_code: branchCode,
        p_work_date: text(row?.work_date) || todayBangkok(),
        p_actor_name: actorName,
        p_item_ids: itemIds,
      });
    } catch {
      /* rollover warning must not block shift approval */
    }
  }
  const stamped = new Date().toISOString();
  for (const sale of ready) {
    const updated = await db.from("shift_menu_sales").update({ bom_deducted_at: stamped, is_bom_deducted: true }).eq("id", text(sale.id));
    if (updated.error) return updated.error.message || "บันทึกเวลาตัดสูตรไม่สำเร็จ";
  }
  return null;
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
    try {
      await tryEvaluateAndSendJasmineDailySalesDigest({ workDate: input.workDate, triggerSource: "COWORKER_PIN_VERIFIED" });
    } catch {
      /* best-effort LINE digest */
    }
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
    try {
      await tryEvaluateAndSendJasmineDailySalesDigest({ workDate: input.workDate, triggerSource: "COWORKER_PIN_VERIFIED" });
    } catch {
      /* best-effort LINE digest */
    }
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
