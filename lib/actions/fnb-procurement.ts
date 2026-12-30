"use server";

import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";
import { resolveFnbActor } from "@/lib/fnb/actor";
import { parseVendorCatalogSheet } from "@/lib/fnb/excel";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { getUserAccessContext, requireFnbProcurementOffice, requireFnbTaxDesk } from "@/lib/holding/workspace-access";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { calcExpiryDateFromMfg, dateStampMode, parseChinese8DigitDate, shelfLifeUnit } from "@/lib/utils/fnb-expiry";
import { FNB_FRONT_DISPLAY_CATEGORIES, type FnbActionResult, type FnbBrandCode, type FnbExpiryLotRow, type FnbGoodsReceiptLineRow, type FnbGoodsReceiptRow, type FnbItemRow, type FnbReimbursementRow, type FnbUnpackLine, type FnbVendorSheetPreview } from "@/types/fnb";

function asciiBranch(code: string): string {
  return code.replace(/[^A-Za-z0-9-]/g, "").slice(0, 16) || "BRANCH";
}

async function storeFile(branchCode: string, kind: string, file: File): Promise<string> {
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  const path = `fnb/${asciiBranch(branchCode)}/${kind}_${crypto.randomUUID()}.${ext}`;
  const uploaded = await schemaAdmin().storage.from("fnb_operations").upload(path, Buffer.from(await file.arrayBuffer()), {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (uploaded.error) throw new Error(uploaded.error.message || "อัปโหลดไฟล์ไม่สำเร็จ");
  return schemaAdmin().storage.from("fnb_operations").getPublicUrl(path).data.publicUrl;
}

async function syncMissingReferencePricesFromReceiptLines(lines: { item_id: string; recipe_qty_per_unit?: number; unit_price?: number; line_vat_mode?: string }[]) {
  const priced = lines.filter((line) => Boolean(line.item_id) && Number(line.unit_price) > 0);
  if (priced.length === 0) return;
  const uniqueIds = [...new Set(priced.map((line) => line.item_id))];
  const loaded = await schemaAdmin().schema("fnb").from("items").select("id,reference_purchase_price,recipe_per_purchase_uom,recipe_per_count_uom").in("id", uniqueIds);
  if (loaded.error) return;
  for (const row of asRows(loaded.data)) {
    if (num(row.reference_purchase_price) > 0) continue;
    const line = [...priced].reverse().find((item) => item.item_id === text(row.id));
    if (!line) continue;
    const perReceived = Number(line.recipe_qty_per_unit) || num(row.recipe_per_purchase_uom) || num(row.recipe_per_count_uom) || 1;
    const perPurchase = num(row.recipe_per_purchase_uom) || num(row.recipe_per_count_uom) || 1;
    const impliedRefPrice = perReceived > 0 ? Math.round(((Number(line.unit_price) / perReceived) * perPurchase) * 100) / 100 : 0;
    const rawVat = text(line.line_vat_mode).toUpperCase();
    const vatMode = rawVat === "EX_VAT" || rawVat === "INC_VAT" || rawVat === "EXEMPT" ? rawVat : "INC_VAT";
    if (!(impliedRefPrice > 0)) continue;
    await schemaAdmin().schema("fnb").from("items").update({
      reference_purchase_price: impliedRefPrice,
      default_vat_mode: vatMode,
      updated_at: new Date().toISOString(),
    }).eq("id", text(row.id));
  }
}

function lineMoney(qty: number, unitPrice: number, vatMode: string) {
  if (vatMode === "INC_VAT") {
    const total = qty * unitPrice;
    const net = total / 1.07;
    return { net, vat: total - net, total };
  }
  if (vatMode === "EXEMPT") {
    const net = qty * unitPrice;
    return { net, vat: 0, total: net };
  }
  const net = qty * unitPrice;
  const vat = net * 0.07;
  return { net, vat, total: net + vat };
}

export async function listProcurementQueueAction(): Promise<FnbActionResult<{ receipts: FnbGoodsReceiptRow[]; payouts: FnbReimbursementRow[] }>> {
  try {
    const ctx = await requireFnbProcurementOffice();
    const db = schemaAdmin().schema("fnb");
    const [receipts, payouts] = await Promise.all([
      db.from("goods_receipts").select("*").order("received_date", { ascending: false }).limit(80),
      db.from("store_reimbursements").select("*").eq("payout_status", "PENDING_PAYOUT").limit(200),
    ]);
    if (receipts.error) return fail({ receipts: [], payouts: [] }, receipts.error, "อ่านใบรับของไม่สำเร็จ");
    if (payouts.error) return fail({ receipts: [], payouts: [] }, payouts.error, "อ่านคิวโอนคืนไม่สำเร็จ");
    return result({
      receipts: asRows(receipts.data).map((row) => ({
        id: text(row.id),
        gr_no: text(row.gr_no),
        receiving_branch_code: text(row.receiving_branch_code),
        tax_invoice_branch_code: row.tax_invoice_branch_code == null ? null : text(row.tax_invoice_branch_code),
        vendor_name: row.vendor_name == null ? null : text(row.vendor_name),
        doc_tax_status: text(row.doc_tax_status),
        sub_total_ex_vat: num(row.sub_total_ex_vat),
        vat_amount: num(row.vat_amount),
        grand_total: num(row.grand_total),
        branch_mismatch_warning: row.branch_mismatch_warning === true,
        received_date: text(row.received_date),
      })),
      payouts: ctx.isSuperAdmin || ctx.fnbModulePermissions.hq_tax_reimburse ? asRows(payouts.data).map((row) => ({
        id: text(row.id),
        reimb_no: text(row.reimb_no),
        branch_code: text(row.branch_code),
        staff_name: text(row.staff_name),
        reimb_mode: text(row.reimb_mode),
        vendor_or_purpose: text(row.vendor_or_purpose),
        total_amount: num(row.total_amount),
        payout_status: text(row.payout_status),
        payee_bank_info: row.payee_bank_info == null ? null : text(row.payee_bank_info),
      })) : [],
    });
  } catch (error) {
    return caught({ receipts: [], payouts: [] }, error, "อ่านคิวจัดซื้อไม่สำเร็จ");
  }
}

export async function listReceiptLinesAction(grId: string): Promise<FnbActionResult<FnbGoodsReceiptLineRow[]>> {
  try {
    await requireFnbProcurementOffice();
    const listed = await schemaAdmin().schema("fnb").from("goods_receipt_lines").select("*").eq("gr_id", grId).limit(200);
    if (listed.error) return fail([], listed.error, "อ่านรายการรับของไม่สำเร็จ");
    return result(asRows(listed.data).map((row) => ({
      id: text(row.id),
      gr_id: text(row.gr_id),
      item_id: text(row.item_id),
      item_description: text(row.item_description),
      received_qty: num(row.received_qty),
      received_uom: text(row.received_uom),
      recipe_qty_per_unit: num(row.recipe_qty_per_unit) || 1,
      unit_price: num(row.unit_price),
      line_vat_mode: text(row.line_vat_mode) || "EX_VAT",
    })));
  } catch (error) {
    return caught([], error, "อ่านรายการรับของไม่สำเร็จ");
  }
}

export async function listReceiveItemsAction(brandLock?: FnbBrandCode | null): Promise<FnbActionResult<(Pick<FnbItemRow, "id" | "short_code" | "name_th" | "count_uom" | "recipe_per_count_uom" | "default_purchase_uom" | "recipe_per_purchase_uom" | "shelf_life_months" | "requires_expiry_tracking" | "brand_scope" | "alias_codes" | "external_code" | "item_category" | "allow_decimal_count_qty" | "is_catch_weight_produce" | "piece_uom_label" | "avg_gross_grams_per_piece" | "prep_yield_pct" | "default_date_stamp_mode" | "shelf_life_value" | "shelf_life_unit"> & { allow_direct_front_receive: boolean; has_carton_uom: boolean; packs_per_carton: number; carton_uom_label: string })[]>> {
  try {
    const listed = await schemaAdmin().schema("fnb").from("items").select("id,short_code,alias_codes,external_code,name_th,count_uom,recipe_per_count_uom,default_purchase_uom,recipe_per_purchase_uom,shelf_life_months,requires_expiry_tracking,brand_scope,item_category,allow_decimal_count_qty,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,prep_yield_pct,default_date_stamp_mode,shelf_life_value,shelf_life_unit,allow_direct_front_receive,has_carton_uom,packs_per_carton,carton_uom_label").eq("is_active", true).order("short_code", { ascending: true }).limit(500);
    if (listed.error) return fail([], listed.error, "อ่านรายการสินค้าไม่สำเร็จ");
    return result(asRows(listed.data).map((row) => ({
      id: text(row.id),
      short_code: text(row.short_code),
      name_th: text(row.name_th),
      count_uom: text(row.count_uom),
      recipe_per_count_uom: num(row.recipe_per_count_uom) || 1,
      default_purchase_uom: text(row.default_purchase_uom),
      recipe_per_purchase_uom: num(row.recipe_per_purchase_uom) || 1,
      has_carton_uom: row.has_carton_uom === true,
      packs_per_carton: num(row.packs_per_carton),
      carton_uom_label: text(row.carton_uom_label) || "ลัง",
      shelf_life_months: row.shelf_life_months == null ? null : num(row.shelf_life_months),
      requires_expiry_tracking: row.requires_expiry_tracking !== false,
      brand_scope: text(row.brand_scope),
      alias_codes: Array.isArray(row.alias_codes) ? row.alias_codes.map((code) => text(code)) : [],
      external_code: row.external_code == null ? null : text(row.external_code),
      item_category: text(row.item_category),
      allow_decimal_count_qty: row.allow_decimal_count_qty === true,
      is_catch_weight_produce: row.is_catch_weight_produce === true,
      piece_uom_label: text(row.piece_uom_label) || "ลูก",
      avg_gross_grams_per_piece: num(row.avg_gross_grams_per_piece) || 110,
      prep_yield_pct: num(row.prep_yield_pct) || 80,
      default_date_stamp_mode: text(row.default_date_stamp_mode) || "MFD",
      shelf_life_value: num(row.shelf_life_value) || num(row.shelf_life_months) || 12,
      shelf_life_unit: text(row.shelf_life_unit) || "MONTHS",
      allow_direct_front_receive: row.allow_direct_front_receive === true,
    })).filter((item) => !brandLock || item.brand_scope === brandLock));
  } catch (error) {
    return caught([], error, "อ่านรายการสินค้าไม่สำเร็จ");
  }
}

type ReceiptLine = {
  item_id: string;
  raw_desc?: string;
  raw_code?: string;
  received_qty: number;
  received_uom: string;
  recipe_qty_per_unit?: number;
  unit_price?: number;
  line_vat_mode?: string;
  receive_mode?: string;
  actual_piece_count?: number;
  weight_grams?: number;
  expiry_lots?: { entry_mode?: string; mfg_date?: string; shelf_life_value?: number; shelf_life_unit?: string; expiry_date?: string; qty?: number }[];
  store_slot?: string;
  split_slot?: string;
  split_qty?: number;
};

async function prepareCatchWeightLines(lines: ReceiptLine[]): Promise<{ lines: ReceiptLine[]; stamps: { item_id: string; pieces: number; grams: number; avg: number }[]; error: string | null }> {
  const listed = await schemaAdmin().schema("fnb").from("items").select("id,is_catch_weight_produce,piece_uom_label,avg_gross_grams_per_piece,recipe_per_purchase_uom,recipe_uom").eq("is_active", true).limit(800);
  if (listed.error) return { lines, stamps: [], error: "อ่านหน่วยผลไม้สดไม่สำเร็จ" };
  const catalog = new Map(asRows(listed.data).map((row) => [text(row.id), row]));
  const stamps: { item_id: string; pieces: number; grams: number; avg: number }[] = [];
  const next: ReceiptLine[] = [];
  for (const line of lines) {
    const item = catalog.get(line.item_id);
    const mode = text(line.receive_mode);
    if (item?.is_catch_weight_produce !== true || (mode !== "WEIGHT" && mode !== "PIECE")) {
      next.push(line);
      continue;
    }
    const pieces = Math.trunc(Number(line.actual_piece_count) || 0);
    const label = text(item.piece_uom_label) || "ลูก";
    if (pieces <= 0) return { lines, stamps: [], error: `นับจำนวน${label}จริงก่อนบันทึกรับเข้า` };
    const avg = num(item.avg_gross_grams_per_piece) || 110;
    const qty = Number(line.received_qty) || 0;
    const uom = text(line.received_uom);
    let grams = 0;
    let receivedQty = qty;
    let receivedUom = uom;
    if (mode === "PIECE") {
      const typed = Number(line.weight_grams) || 0;
      grams = typed > 0 ? typed : pieces * avg;
      receivedQty = pieces;
      receivedUom = label;
    } else if (uom === "กก." || uom.toLowerCase() === "kg") {
      grams = qty * 1000;
    } else {
      const per = num(item.recipe_per_purchase_uom) || 1000;
      const recipeUom = text(item.recipe_uom).toLowerCase();
      grams = qty * (recipeUom === "kg" || recipeUom === "กก." ? per * 1000 : per);
    }
    if (grams <= 0 || receivedQty <= 0) return { lines, stamps: [], error: "กรอกจำนวนที่รับเข้าให้มากกว่า 0" };
    stamps.push({ item_id: line.item_id, pieces, grams, avg: grams / pieces });
    next.push({
      ...line,
      received_qty: receivedQty,
      received_uom: receivedUom,
      recipe_qty_per_unit: grams / receivedQty,
    });
  }
  return { lines: next, stamps, error: null };
}

async function stampCatchWeightReceipt(grNo: string, stamps: { item_id: string; pieces: number; grams: number; avg: number }[]): Promise<string | null> {
  if (!grNo || stamps.length === 0) return null;
  const db = schemaAdmin().schema("fnb");
  const header = await db.from("goods_receipts").select("id").eq("gr_no", grNo).maybeSingle();
  const grId = text((header.data as { id?: string } | null)?.id);
  if (!grId) return "บันทึกจำนวนผลจริงไม่สำเร็จ";
  const [lineRows, ledgerRows] = await Promise.all([
    db.from("goods_receipt_lines").select("id,item_id,actual_piece_count").eq("gr_id", grId).order("id", { ascending: true }).limit(200),
    db.from("stock_ledger").select("id,item_id,qty_delta,piece_qty_delta").eq("ref_table", "goods_receipts").eq("ref_id", grId).limit(200),
  ]);
  if (lineRows.error || ledgerRows.error) return "บันทึกจำนวนผลจริงไม่สำเร็จ";
  const lines = asRows(lineRows.data);
  const ledger = asRows(ledgerRows.data);
  const usedLines = new Set<string>();
  const usedLedger = new Set<string>();
  for (const stamp of stamps) {
    const line = lines.find((row) => text(row.item_id) === stamp.item_id && row.actual_piece_count == null && !usedLines.has(text(row.id)));
    if (line) {
      usedLines.add(text(line.id));
      const updated = await db.from("goods_receipt_lines").update({
        actual_piece_count: stamp.pieces,
        computed_avg_grams_per_piece: Number(stamp.avg.toFixed(4)),
      }).eq("id", text(line.id));
      if (updated.error) return "บันทึกจำนวนผลจริงไม่สำเร็จ";
    }
    const entry = ledger.find((row) => text(row.item_id) === stamp.item_id && (row.piece_qty_delta == null || Math.abs(num(row.piece_qty_delta)) < 0.0001) && !usedLedger.has(text(row.id)) && Math.abs(num(row.qty_delta) - stamp.grams) < 1);
    if (entry) {
      usedLedger.add(text(entry.id));
      const updated = await db.from("stock_ledger").update({
        piece_qty_delta: stamp.pieces,
        notes: `รับเข้าคลัง ${stamp.pieces} ลูก (${(stamp.grams / 1000).toFixed(2)} กก. · เฉลี่ย ${Math.round(stamp.avg)} g/ลูก · ${grNo})`,
      }).eq("id", text(entry.id));
      if (updated.error) return "บันทึกจำนวนผลจริงไม่สำเร็จ";
    }
  }
  return null;
}

function countMultiplier(item: Record<string, unknown> | undefined, receivedUom: string): { factor: number; countUom: string } {
  const countUom = text(item?.count_uom) || "ชิ้น";
  const purchase = text(item?.default_purchase_uom);
  const carton = text(item?.carton_uom_label);
  const perCount = num(item?.recipe_per_count_uom);
  const perPurchase = num(item?.recipe_per_purchase_uom);
  const packs = num(item?.packs_per_carton);
  const ratio = packs >= 2 ? packs : perCount > 0 && perPurchase > 0 ? perPurchase / perCount : 1;
  const uom = receivedUom.trim();
  if (!uom || uom === countUom) return { factor: 1, countUom };
  const purchaseLike = uom === purchase || uom === carton || uom === "ลัง";
  if (purchaseLike && ratio > 1) return { factor: ratio, countUom };
  return { factor: 1, countUom };
}

async function upsertExpiryLot(branch: string, location: string, itemId: string, countUom: string, staff: string, workDate: string, lot: { mode: string; mfg: string; unit: string; value: number; expiry: string }, countQty: number) {
  if (!location || countQty <= 0) return;
  const db = schemaAdmin().schema("fnb");
  const existing = await db.from("inventory_expiry_lots").select("id,lot_qty_in_count_uom").eq("location_code", location).eq("item_id", itemId).eq("expiry_date", lot.expiry).maybeSingle();
  const found = existing.data as { id?: string; lot_qty_in_count_uom?: number } | null;
  if (found?.id) {
    await db.from("inventory_expiry_lots").update({
      lot_qty_in_count_uom: Math.round((num(found.lot_qty_in_count_uom) + countQty) * 1000) / 1000,
      count_uom: countUom,
      entry_mode: lot.mode,
      mfg_date: lot.mfg || null,
      shelf_life_value: lot.value || null,
      shelf_life_unit: lot.unit,
      recorded_by_name: staff,
      last_counted_date: workDate,
      updated_at: new Date().toISOString(),
    }).eq("id", found.id);
    return;
  }
  await db.from("inventory_expiry_lots").insert({
    branch_code: branch,
    location_code: location,
    item_id: itemId,
    entry_mode: lot.mode,
    mfg_date: lot.mfg || null,
    shelf_life_value: lot.value || null,
    shelf_life_unit: lot.unit,
    expiry_date: lot.expiry,
    lot_qty_in_count_uom: Math.round(countQty * 1000) / 1000,
    count_uom: countUom,
    last_counted_date: workDate,
    recorded_by_name: staff,
    updated_at: new Date().toISOString(),
  });
}

async function stampReceiptExpiryLots(grNo: string, branch: string, staff: string, workDate: string, placed: { line: ReceiptLine; total: number; split: number; main: string; other: string }[]) {
  const db = schemaAdmin().schema("fnb");
  const header = await db.from("goods_receipts").select("id").eq("gr_no", grNo).maybeSingle();
  const grId = text((header.data as { id?: string } | null)?.id);
  const grLines = grId ? asRows((await db.from("goods_receipt_lines").select("id,item_id,received_qty").eq("gr_id", grId).order("id", { ascending: true }).limit(200)).data) : [];
  const catalog = new Map(asRows((await db.from("items").select("id,count_uom,default_purchase_uom,carton_uom_label,packs_per_carton,recipe_per_count_uom,recipe_per_purchase_uom,is_catch_weight_produce,piece_uom_label").eq("is_active", true).limit(800)).data).map((row) => [text(row.id), row]));
  const used = new Set<string>();
  for (const placedLine of placed) {
    const line = placedLine.line;
    const sourceLots = [...(line.expiry_lots ?? [])];
    if (sourceLots.length === 1 && (Number(sourceLots[0].qty) || 0) <= 0) {
      const mode = dateStampMode(sourceLots[0].entry_mode);
      const unit = shelfLifeUnit(sourceLots[0].shelf_life_unit);
      const mfg = parseChinese8DigitDate(sourceLots[0].mfg_date || "") || "";
      const expiry = mode === "MFD"
        ? ((mfg ? calcExpiryDateFromMfg(mfg, Number(sourceLots[0].shelf_life_value) || 0, unit) : null) || parseChinese8DigitDate(sourceLots[0].expiry_date || ""))
        : parseChinese8DigitDate(sourceLots[0].expiry_date || "");
      if (expiry && placedLine.total > 0) sourceLots[0] = { ...sourceLots[0], qty: placedLine.total };
    }
    const lots = sourceLots.flatMap((lot) => {
      const qty = Number(lot.qty) || 0;
      if (qty <= 0) return [];
      const mode = dateStampMode(lot.entry_mode);
      const unit = shelfLifeUnit(lot.shelf_life_unit);
      const mfg = parseChinese8DigitDate(lot.mfg_date || "") || "";
      const expiry = mode === "MFD"
        ? ((mfg ? calcExpiryDateFromMfg(mfg, Number(lot.shelf_life_value) || 0, unit) : null) || parseChinese8DigitDate(lot.expiry_date || ""))
        : parseChinese8DigitDate(lot.expiry_date || "");
      if (!expiry) return [];
      return [{ mode, mfg, unit, value: Math.trunc(Number(lot.shelf_life_value) || 0), expiry, qty }];
    });
    if (lots.length === 0) continue;
    const item = catalog.get(line.item_id);
    const catchWeight = item?.is_catch_weight_produce === true;
    const measure = catchWeight
      ? { factor: 1, countUom: text(item?.piece_uom_label) || "ลูก" }
      : countMultiplier(item, line.received_uom);
    const grLine = grLines.find((row) => text(row.item_id) === line.item_id && !used.has(text(row.id)));
    if (grLine) {
      used.add(text(grLine.id));
      const first = lots[0];
      const specified = lots.reduce((sum, lot) => sum + lot.qty, 0);
      const receivedQty = catchWeight ? (Number(line.actual_piece_count) || placedLine.total) : (num(grLine.received_qty) || placedLine.total);
      const complete = specified + 0.0001 >= receivedQty;
      await db.from("goods_receipt_lines").update({
        date_stamp_mode: first.mode,
        mfg_date: first.mfg || null,
        shelf_life_value: first.value || null,
        shelf_life_unit: first.unit,
        expiry_date: first.expiry,
        allocated_lot_qty: complete ? receivedQty : specified,
        ...(complete ? { expiry_tracking_status: "COMPLETED" } : {}),
      }).eq("id", text(grLine.id));
    }
    const splitActive = Boolean(placedLine.other && placedLine.split > 0 && placedLine.split < placedLine.total);
    let remainingOther = splitActive ? placedLine.split : 0;
    for (const lot of lots) {
      let left = lot.qty;
      if (remainingOther > 0 && placedLine.other) {
        const take = Math.min(left, remainingOther);
        await upsertExpiryLot(branch, placedLine.other, line.item_id, measure.countUom, staff, workDate, lot, take * measure.factor);
        remainingOther -= take;
        left -= take;
      }
      if (left > 0) await upsertExpiryLot(branch, placedLine.main, line.item_id, measure.countUom, staff, workDate, lot, left * measure.factor);
    }
  }
}

async function locationForSlot(branch: string, slot: string): Promise<string> {
  const wanted = slot === "FRONT_DISPLAY" || slot === "SUB_STOCK" || slot === "WAREHOUSE" ? slot : "BACKROOM";
  const places = asRows((await schemaAdmin().schema("fnb").from("storage_locations").select("location_code,zone_type").eq("branch_code", branch).eq("is_active", true).limit(20)).data);
  const place = places.find((row) => text(row.zone_type) === wanted);
  if (place) return text(place.location_code);
  const zones = asRows((await schemaAdmin().schema("fnb").from("branch_storage_zones").select("zone_code,mapped_location_code").eq("branch_code", branch).limit(20)).data);
  const pattern = wanted === "FRONT_DISPLAY" ? /FRONT|ZONE_1|BAR/i : wanted === "WAREHOUSE" ? /WAREHOUSE|FLOOR2|ZONE_3/i : wanted === "SUB_STOCK" ? /SUB_STOCK|-MID|เคาน์เตอร์/i : /BACKROOM|ZONE_2/i;
  const zone = zones.find((row) => pattern.test(`${text(row.zone_code)} ${text(row.mapped_location_code)}`));
  return text(zone?.mapped_location_code);
}

async function applyReceiptStoreSplits(grNo: string, branch: string, fallback: string, actor: string, receivedDate: string, lines: ReceiptLine[]) {
  const db = schemaAdmin().schema("fnb");
  const header = await db.from("goods_receipts").select("id").eq("gr_no", grNo).maybeSingle();
  const grId = text((header.data as { id?: string } | null)?.id);
  const placed = await Promise.all(lines.map(async (line) => {
    const total = Number(line.actual_piece_count) > 0 ? Math.trunc(Number(line.actual_piece_count)) : (Number(line.received_qty) || 0);
    const split = Number(line.split_qty) || 0;
    const main = (await locationForSlot(branch, text(line.store_slot) || "BACKROOM")) || fallback;
    const other = split > 0 && split < total && text(line.split_slot) ? await locationForSlot(branch, text(line.split_slot)) : "";
    return { line, total, split, main, other };
  }));
  const primary = placed[0]?.main || fallback;
  if (grId && primary) await db.from("goods_receipts").update({ target_location_code: primary }).eq("id", grId);
  await stampReceiptExpiryLots(grNo, branch, actor, receivedDate, placed);
  if (!grId) return;
  const ledger = asRows((await db.from("stock_ledger").select("id,item_id,qty_delta,piece_qty_delta,unit_cost_ex_vat,total_cost_ex_vat,tx_date,notes").eq("ref_table", "goods_receipts").eq("ref_id", grId).limit(200)).data);
  const grLines = asRows((await db.from("goods_receipt_lines").select("id,item_id").eq("gr_id", grId).limit(200)).data);
  const usedLedger = new Set<string>();
  const usedLines = new Set<string>();
  for (const placedLine of placed) {
    const entry = ledger.find((row) => text(row.item_id) === placedLine.line.item_id && !usedLedger.has(text(row.id)));
    const grLine = grLines.find((row) => text(row.item_id) === placedLine.line.item_id && !usedLines.has(text(row.id)));
    if (entry) usedLedger.add(text(entry.id));
    if (grLine) usedLines.add(text(grLine.id));
    const pieces = entry ? num(entry.piece_qty_delta) : 0;
    const splitNow = Boolean(entry && placedLine.other && placedLine.split > 0 && placedLine.split < placedLine.total);
    const ratio = splitNow ? placedLine.split / placedLine.total : 0;
    const pieceOther = splitNow && pieces ? Math.round(pieces * ratio) : 0;
    const pieceMain = pieces ? pieces - pieceOther : 0;
    if (entry && splitNow) {
      const base = num(entry.qty_delta);
      const uomLabel = text(placedLine.line.received_uom) || "หน่วย";
      const splitQtyClean = Math.round(placedLine.split * 10000) / 10000;
      const mainQtyClean = Math.round((placedLine.total - placedLine.split) * 10000) / 10000;
      const totalQtyClean = Math.round(placedLine.total * 10000) / 10000;
      await db.from("stock_ledger").update({ location_code: placedLine.other, qty_delta: Math.round(base * ratio * 10000) / 10000, piece_qty_delta: pieceOther || 0, total_cost_ex_vat: Math.round(num(entry.total_cost_ex_vat) * ratio * 100) / 100, actor_name: actor, notes: `รับเข้าคลัง ${splitQtyClean} ${uomLabel} (แบ่งจากรวม ${totalQtyClean} ${uomLabel} · ${grNo})` }).eq("id", text(entry.id));
      await db.from("stock_ledger").insert({ branch_code: branch, item_id: placedLine.line.item_id, tx_date: text(entry.tx_date) || receivedDate, tx_type: "GR_IN", qty_delta: Math.round(base * (1 - ratio) * 10000) / 10000, piece_qty_delta: pieceMain || 0, unit_cost_ex_vat: num(entry.unit_cost_ex_vat), total_cost_ex_vat: Math.round(num(entry.total_cost_ex_vat) * (1 - ratio) * 100) / 100, location_code: placedLine.main, ref_table: "goods_receipts", ref_id: grId, actor_name: actor, notes: `รับเข้าคลัง ${mainQtyClean} ${uomLabel} (แบ่งจากรวม ${totalQtyClean} ${uomLabel} · ${grNo})` });
    } else if (entry) {
      await db.from("stock_ledger").update({ location_code: placedLine.main }).eq("id", text(entry.id));
    }
    if (grLine) {
      const allocations = splitNow
        ? [
            { location_code: placedLine.other, slot: text(placedLine.line.split_slot), qty: placedLine.split, piece_qty: pieceOther },
            { location_code: placedLine.main, slot: text(placedLine.line.store_slot) || "BACKROOM", qty: placedLine.total - placedLine.split, piece_qty: pieceMain },
          ]
        : [{ location_code: placedLine.main, slot: text(placedLine.line.store_slot) || "BACKROOM", qty: placedLine.total, piece_qty: pieces }];
      await db.from("goods_receipt_lines").update({ target_location_code: placedLine.main, split_allocations_json: allocations }).eq("id", text(grLine.id));
    }
  }
}

function receiptFingerprint(lines: { item_id: string; received_qty: number; received_uom: string }[]): string {
  return lines.map((line) => `${line.item_id}|${Math.round((Number(line.received_qty) || 0) * 1000) / 1000}|${line.received_uom}`).sort().join("~");
}

async function recentDuplicateReceipt(branch: string, staff: string, lines: { item_id: string; received_qty: number; received_uom: string }[]): Promise<string> {
  if (!branch || !staff || lines.length === 0) return "";
  const db = schemaAdmin().schema("fnb");
  const listed = await db.from("goods_receipts").select("id,gr_no,received_by_staff,created_at").eq("receiving_branch_code", branch).order("created_at", { ascending: false }).limit(8);
  if (listed.error) return "";
  const wanted = receiptFingerprint(lines);
  const cutoff = Date.now() - 20_000;
  for (const header of asRows(listed.data)) {
    if (text(header.received_by_staff) !== staff) continue;
    const at = Date.parse(text(header.created_at));
    if (!Number.isFinite(at) || at < cutoff) continue;
    const savedLines = asRows((await db.from("goods_receipt_lines").select("item_id,received_qty,received_uom").eq("gr_id", text(header.id)).limit(40)).data);
    const found = receiptFingerprint(savedLines.map((line) => ({ item_id: text(line.item_id), received_qty: num(line.received_qty), received_uom: text(line.received_uom) })));
    if (found === wanted) return text(header.gr_no);
  }
  return "";
}

export async function submitBlindGoodsReceiptAction(formData: FormData): Promise<FnbActionResult<{ gr_no: string; line_count: number }>> {
  try {
    const actor = await resolveFnbActor({
      actorSource: text(formData.get("actor_source")),
      brandLock: text(formData.get("brand_lock")),
      branchCode: text(formData.get("receiving_branch_code")),
    });
    if (!actor.ok) return result({ gr_no: "", line_count: 0 }, actor.error);
    formData.set("staff_name", actor.actor.name);
    const branch = text(formData.get("receiving_branch_code"));
    const brand = text(formData.get("brand_lock"));
    const brandLock = brand === "LUCKY_CUP" || brand === "CHATORN" ? brand : null;
    const extendedBranch = await schemaAdmin().schema("fnb").from("branches").select("brand_code,vat_branch_code,vat_branch_status,tax_billing_mode,default_bank_account_id").eq("branch_code", branch).maybeSingle();
    const branchRow = extendedBranch.error
      ? await schemaAdmin().schema("fnb").from("branches").select("brand_code,vat_branch_code,default_bank_account_id").eq("branch_code", branch).maybeSingle()
      : extendedBranch;
    if (branchRow.error) return fail({ gr_no: "", line_count: 0 }, branchRow.error, "อ่านสาขาไม่สำเร็จ");
    const branchData = branchRow.data && typeof branchRow.data === "object" ? branchRow.data as Record<string, unknown> : {};
    if (brandLock && text(branchData.brand_code) !== brandLock) return result({ gr_no: "", line_count: 0 }, "สาขานี้ไม่อยู่ในแบรนด์ที่เปิดใช้งาน");
    let reveal = formData.get("reveal_cost") === "true";
    if (reveal) {
      const owner = await requireSessionUserId();
      const access = owner.ok ? await getUserAccessContext(owner.userId) : null;
      reveal = Boolean(access?.isSuperAdmin || access?.fnbGuardrailPermissions.can_view_cost_price);
    }
    const parsed = JSON.parse(text(formData.get("lines_json")) || "[]") as ReceiptLine[];
    const prepared = await prepareCatchWeightLines(parsed);
    if (prepared.error) return result({ gr_no: "", line_count: 0 }, prepared.error);
    const lines = prepared.lines.map((line) => ({
      item_id: line.item_id,
      raw_desc: line.raw_desc,
      raw_code: line.raw_code,
      received_qty: line.received_qty,
      received_uom: line.received_uom,
      recipe_qty_per_unit: line.recipe_qty_per_unit,
      unit_price: line.unit_price,
      line_vat_mode: line.line_vat_mode,
    }));
    const safeLines = reveal ? lines : lines.map((line) => ({ ...line, unit_price: 0 }));
    const duplicate = await recentDuplicateReceipt(branch, text(formData.get("staff_name")), safeLines);
    if (duplicate) return result({ gr_no: duplicate, line_count: safeLines.length });
    const photos = [
      ...await Promise.all(
        formData.getAll("photos").filter((entry): entry is File => entry instanceof File && entry.size > 0).map((file) => storeFile(branch, "gr", file)),
      ),
      ...text(formData.get("photo_urls")).split("|").filter((url) => url.startsWith("http")),
    ];
    const saved = await callFnbRpc("save_fnb_goods_receipt_transaction", {
      p_receiving_branch_code: branch,
      p_tax_invoice_branch_code: text(formData.get("tax_invoice_branch_code")) || ((text(branchData.vat_branch_status) === "PENDING_REGISTRATION" || (text(branchData.tax_billing_mode) === "HEAD_OFFICE" ? "00000" : text(branchData.vat_branch_code)) === "00000") ? null : ((text(branchData.tax_billing_mode) === "HEAD_OFFICE" ? "00000" : text(branchData.vat_branch_code)) || null)),
      p_received_date: text(formData.get("received_date")) || todayBangkok(),
      p_received_by_staff: text(formData.get("staff_name")) || "พนักงาน",
      p_vendor_name: text(formData.get("vendor_name")) || null,
      p_vendor_invoice_no: text(formData.get("vendor_invoice_no")) || null,
      p_doc_tax_status: text(formData.get("doc_tax_status")) || "PENDING_HQ_MATCH",
      p_vat_mode: "MIXED",
      p_discount_coupon_amount: reveal ? Number(formData.get("discount_coupon_amount") ?? 0) : 0,
      p_freight_amount: reveal ? Number(formData.get("freight_amount") ?? 0) : 0,
      p_under_moq_surcharge: reveal ? Number(formData.get("under_moq_surcharge") ?? 0) : 0,
      p_delivery_photo_urls: photos,
      p_invoice_file_urls: [],
      p_notes: text(formData.get("notes")) || null,
      p_lines: safeLines,
    });
    if (saved.error) return fail({ gr_no: "", line_count: 0 }, saved.error, "บันทึกรับของไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ gr_no: "", line_count: 0 }, text(body.error) || "บันทึกรับของไม่สำเร็จ");
    if (reveal) await syncMissingReferencePricesFromReceiptLines(safeLines);
    const grNo = text(body.gr_no);
    const paidBank = text(formData.get("paid_from_bank_account_id")) || text(branchData.default_bank_account_id);
    if (grNo && paidBank) {
      const stampedBank = await schemaAdmin().schema("fnb").from("goods_receipts").update({ paid_bank_account_id: paidBank, paid_from_bank_account_id: paidBank }).eq("gr_no", grNo);
      if (stampedBank.error) {
        await schemaAdmin().schema("fnb").from("goods_receipts").update({ paid_bank_account_id: paidBank }).eq("gr_no", grNo);
      }
    }
    const stamped = await stampCatchWeightReceipt(grNo, prepared.stamps);
    if (stamped) return result({ gr_no: grNo, line_count: safeLines.length }, stamped);
    const target = text(formData.get("target_location_code"));
    if (grNo) {
      await applyReceiptStoreSplits(grNo, branch, target, text(formData.get("staff_name")) || "พนักงาน", text(formData.get("received_date")) || todayBangkok(), prepared.lines);
    }
    const frontCats = new Set<string>(FNB_FRONT_DISPLAY_CATEGORIES);
    for (const line of safeLines) {
      if (!line.item_id) continue;
      const item = await schemaAdmin().schema("fnb").from("items").select("item_category").eq("id", line.item_id).maybeSingle();
      const category = text((item.data as { item_category?: string } | null)?.item_category);
      if (frontCats.has(category)) {
        await schemaAdmin().schema("fnb").from("items").update({ track_front_display_daily: true }).eq("id", line.item_id);
      }
    }
    return result({ gr_no: grNo, line_count: safeLines.length });
  } catch (error) {
    return caught({ gr_no: "", line_count: 0 }, error, "บันทึกรับของไม่สำเร็จ");
  }
}

export async function previewVendorSheetAction(formData: FormData): Promise<FnbActionResult<FnbVendorSheetPreview>> {
  try {
    await requireFnbProcurementOffice();
    const file = formData.get("file");
    if (!(file instanceof File)) return result({ branch_code: null, rows: [] }, "ไม่พบไฟล์ Excel");
    const parsed = parseVendorCatalogSheet(await file.arrayBuffer());
    const lock = text(formData.get("brand_lock"));
    const branchHint = text(parsed.branch_code);
    const brandScope = lock === "CHATORN" || lock === "LUCKY_CUP"
      ? lock
      : branchHint.startsWith("CT-") ? "CHATORN" : branchHint.startsWith("LC-") ? "LUCKY_CUP" : "LUCKY_CUP";
    const [items, maps] = await Promise.all([
      schemaAdmin().schema("fnb").from("items").select("id,short_code,external_code,name_th").eq("brand_scope", brandScope).limit(800),
      schemaAdmin().schema("fnb").from("vendor_item_mappings").select("item_id,raw_vendor_code,raw_vendor_desc").in("brand_scope", [brandScope, "ALL"]).limit(1000),
    ]);
    if (items.error) return fail(parsed, items.error, "จับคู่รหัสวัตถุดิบไม่สำเร็จ");
    const byCode = new Map<string, { id: string; name: string }>();
    for (const row of asRows(items.data)) {
      const hit = { id: text(row.id), name: text(row.name_th) };
      if (text(row.external_code)) byCode.set(text(row.external_code).toUpperCase(), hit);
      if (text(row.short_code)) byCode.set(text(row.short_code).toUpperCase(), hit);
    }
    for (const row of asRows(maps.data)) {
      const hit = { id: text(row.item_id), name: text(row.raw_vendor_desc) };
      if (text(row.raw_vendor_code)) byCode.set(text(row.raw_vendor_code).toUpperCase(), hit);
    }
    return result({
      branch_code: parsed.branch_code,
      rows: parsed.rows.map((row) => {
        const hit = byCode.get(row.external_code);
        return { ...row, item_id: hit?.id ?? null, item_name: hit?.name ?? null };
      }),
    });
  } catch (error) {
    return caught({ branch_code: null, rows: [] }, error, "อ่านไฟล์ใบสั่งของไม่สำเร็จ");
  }
}

export async function listExpiryWorkspaceAction(brandLock?: FnbBrandCode | null): Promise<FnbActionResult<{ pending: FnbUnpackLine[]; lots: FnbExpiryLotRow[] }>> {
  try {
    const db = schemaAdmin().schema("fnb");
    const [lines, receipts, items, lots] = await Promise.all([
      db.from("goods_receipt_lines").select("id,gr_id,item_id,item_description,received_qty,allocated_lot_qty,received_uom,expiry_tracking_status").limit(400),
      db.from("goods_receipts").select("id,gr_no,receiving_branch_code").limit(200),
      db.from("items").select("id,short_code,name_th,shelf_life_months,brand_scope").limit(500),
      db.from("item_expiry_lots").select("id,branch_code,item_id,pack_qty,remaining_pack_qty,pack_uom,mfg_date,expiry_date,lot_status").eq("lot_status", "ACTIVE").limit(400),
    ]);
    if (lines.error) return fail({ pending: [], lots: [] }, lines.error, "อ่านรายการรอแกะกล่องไม่สำเร็จ");
    const receiptById = new Map(asRows(receipts.data).map((row) => [text(row.id), row]));
    const itemById = new Map(asRows(items.data).map((row) => [text(row.id), row]));
    const branches = await db.from("branches").select("branch_code,brand_code,branch_status").neq("branch_status", "INACTIVE").limit(20);
    const brandByBranch = new Map(asRows(branches.data).map((row) => [text(row.branch_code), text(row.brand_code)]));
    const allowed = (branchCode: string, label: string) => {
      if (!brandLock) return true;
      if (brandByBranch.get(branchCode) !== brandLock) return false;
      return brandLock === "LUCKY_CUP" ? !/ชาทร|chatorn/i.test(label) : !/lucky\s*cup|ลัคกี้|luckycup/i.test(label);
    };
    const pending = asRows(lines.data).flatMap((row) => {
      const status = text(row.expiry_tracking_status);
      if (status !== "PENDING_UNPACK" && status !== "PARTIAL_UNPACK") return [];
      const receipt = receiptById.get(text(row.gr_id));
      const item = itemById.get(text(row.item_id));
      const branch = text(receipt?.receiving_branch_code);
      const label = `${text(item?.short_code)} ${text(item?.name_th) || text(row.item_description)}`;
      if (!allowed(branch, label)) return [];
      return [{
        id: text(row.id),
        gr_no: text(receipt?.gr_no),
        branch_code: branch,
        item_id: text(row.item_id),
        short_code: text(item?.short_code),
        name_th: text(item?.name_th) || text(row.item_description),
        received_qty: num(row.received_qty),
        allocated_lot_qty: num(row.allocated_lot_qty),
        received_uom: text(row.received_uom),
        expiry_tracking_status: status,
        shelf_life_months: item?.shelf_life_months == null ? null : num(item.shelf_life_months),
      }];
    });
    const activeLots = asRows(lots.data).flatMap((row) => {
      const item = itemById.get(text(row.item_id));
      const label = `${text(item?.short_code)} ${text(item?.name_th)}`;
      if (!allowed(text(row.branch_code), label)) return [];
      return [{
        id: text(row.id),
        branch_code: text(row.branch_code),
        item_id: text(row.item_id),
        short_code: text(item?.short_code),
        name_th: text(item?.name_th),
        pack_qty: num(row.pack_qty),
        remaining_pack_qty: num(row.remaining_pack_qty),
        pack_uom: text(row.pack_uom),
        mfg_date: row.mfg_date == null ? null : text(row.mfg_date),
        expiry_date: text(row.expiry_date),
        lot_status: text(row.lot_status),
      }];
    }).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
    return result({ pending, lots: activeLots });
  } catch (error) {
    return caught({ pending: [], lots: [] }, error, "อ่านล็อตวันหมดอายุไม่สำเร็จ");
  }
}

export async function saveExpiryLotsAction(input: {
  gr_line_id: string;
  staff_name: string;
  actor_source?: string;
  brand_lock?: FnbBrandCode | null;
  branch_code?: string | null;
  lots: { pack_qty: number; mfg_date: string; expiry_date: string; shelf_life_months: number | null }[];
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const actor = await resolveFnbActor({ actorSource: input.actor_source ?? "desktop", brandLock: input.brand_lock ?? null, branchCode: input.branch_code ?? null });
    if (!actor.ok) return result({ ok: false }, actor.error);
    const saved = await callFnbRpc("save_gr_line_expiry_lots", {
      p_gr_line_id: input.gr_line_id,
      p_staff_name: actor.actor.name,
      p_lots: input.lots,
    });
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกล็อตไม่สำเร็จ");
    const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
    if (body.ok === false) return result({ ok: false }, text(body.error) || "บันทึกล็อตไม่สำเร็จ");
    const db = schemaAdmin().schema("fnb");
    const line = asRows((await db.from("goods_receipt_lines").select("gr_id,item_id,received_uom,target_location_code").eq("id", input.gr_line_id).limit(1)).data)[0];
    const header = line ? asRows((await db.from("goods_receipts").select("receiving_branch_code,target_location_code,received_date").eq("id", text(line.gr_id)).limit(1)).data)[0] : undefined;
    const item = line ? asRows((await db.from("items").select("id,count_uom,default_purchase_uom,carton_uom_label,packs_per_carton,recipe_per_count_uom,recipe_per_purchase_uom,is_catch_weight_produce,piece_uom_label").eq("id", text(line.item_id)).limit(1)).data)[0] : undefined;
    const branch = text(header?.receiving_branch_code) || text(input.branch_code);
    const location = text(line?.target_location_code) || text(header?.target_location_code);
    const workDate = text(header?.received_date) || todayBangkok();
    const catchWeight = item?.is_catch_weight_produce === true;
    const measure = catchWeight
      ? { factor: 1, countUom: text(item?.piece_uom_label) || "ลูก" }
      : countMultiplier(item, text(line?.received_uom));
    if (branch && location && line) {
      for (const lot of input.lots) {
        const qty = Number(lot.pack_qty) || 0;
        const expiry = parseChinese8DigitDate(lot.expiry_date || "") || "";
        if (qty <= 0 || !expiry) continue;
        const mfg = parseChinese8DigitDate(lot.mfg_date || "") || "";
        await upsertExpiryLot(branch, location, text(line.item_id), measure.countUom, actor.actor.name, workDate, {
          mode: mfg ? "MFD" : "EXP",
          mfg,
          unit: "MONTHS",
          value: Math.trunc(Number(lot.shelf_life_months) || 0),
          expiry,
        }, qty * measure.factor);
      }
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกล็อตไม่สำเร็จ");
  }
}

export async function parseFnbBillImageAction(formData: FormData): Promise<FnbActionResult<{ vendor_name: string; invoice_no: string; lines: { name: string; qty: number; uom: string; price: number }[] }>> {
  try {
    await requireFnbProcurementOffice();
    const file = formData.get("file");
    if (!(file instanceof File)) return result({ vendor_name: "", invoice_no: "", lines: [] }, "ไม่พบรูปบิล");
    const generated = await runUnifiedOcrGenerate({
      fastOcr: true,
      parts: [
        { text: "อ่านบิลซื้อวัตถุดิบร้านกาแฟ ภาษาจีนหรือไทย ตอบ JSON เท่านั้น คีย์ vendor_name, invoice_no, lines เป็นอาร์เรย์ของ {name, qty, uom, price}. ไม่พบให้เป็นค่าว่างหรือ 0." },
        { inlineData: { mimeType: file.type || "image/jpeg", data: Buffer.from(await file.arrayBuffer()).toString("base64") } },
      ],
    });
    const match = generated.text.match(/\{[\s\S]*\}/);
    const parsed = match ? JSON.parse(match[0]) as { vendor_name?: string; invoice_no?: string; lines?: { name?: string; qty?: number; uom?: string; price?: number }[] } : {};
    return result({
      vendor_name: text(parsed.vendor_name),
      invoice_no: text(parsed.invoice_no),
      lines: (parsed.lines ?? []).map((line) => ({ name: text(line.name), qty: num(line.qty), uom: text(line.uom), price: num(line.price) })),
    });
  } catch (error) {
    return caught({ vendor_name: "", invoice_no: "", lines: [] }, error, "อ่านบิลไม่สำเร็จ");
  }
}

export async function depleteExpiryLotAction(lotId: string): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const updated = await schemaAdmin().schema("fnb").from("item_expiry_lots").update({
      remaining_pack_qty: 0,
      lot_status: "DEPLETED",
      updated_at: new Date().toISOString(),
    }).eq("id", lotId);
    if (updated.error) return fail({ ok: false }, updated.error, "ตัดล็อตไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ตัดล็อตไม่สำเร็จ");
  }
}

export async function confirmHqGoodsReceiptAction(input: {
  gr_id: string;
  receiving_branch_code: string;
  tax_invoice_branch_code: string;
  vendor_name: string;
  vendor_invoice_no: string;
  doc_tax_status: string;
  discount_coupon_amount: number;
  freight_amount: number;
  under_moq_surcharge: number;
  lines: { id?: string; item_id: string; item_description: string; received_qty: number; received_uom: string; recipe_qty_per_unit: number; unit_price: number; line_vat_mode: string }[];
}): Promise<FnbActionResult<{ ok: boolean; mismatch: boolean }>> {
  try {
    await requireFnbTaxDesk();
    const db = schemaAdmin().schema("fnb");
    const extendedBranch = await db.from("branches").select("vat_branch_code,legal_entity_id,tax_billing_mode").eq("branch_code", input.receiving_branch_code).maybeSingle();
    const branch = extendedBranch.error
      ? await db.from("branches").select("vat_branch_code,legal_entity_id").eq("branch_code", input.receiving_branch_code).maybeSingle()
      : extendedBranch;
    if (branch.error) return fail({ ok: false, mismatch: false }, branch.error, "อ่านสาขาไม่สำเร็จ");
    const branchData = branch.data && typeof branch.data === "object" ? branch.data as Record<string, unknown> : {};
    const expectedVat = (text(branchData.tax_billing_mode) === "HEAD_OFFICE" ? "00000" : text(branchData.vat_branch_code)).replace(/\D/g, "").padStart(5, "0").slice(-5);
    const mismatch = Boolean(input.tax_invoice_branch_code) && input.tax_invoice_branch_code.replace(/\D/g, "").padStart(5, "0").slice(-5) !== expectedVat;
    const priced = input.lines.map((line) => {
      const money = lineMoney(Number(line.received_qty) || 0, Number(line.unit_price) || 0, line.line_vat_mode);
      const per = Number(line.recipe_qty_per_unit) || 1;
      return { ...line, ...money, total_recipe_qty: (Number(line.received_qty) || 0) * per, per };
    });
    const sub = priced.reduce((sum, line) => sum + line.net, 0);
    const vat = priced.reduce((sum, line) => sum + line.vat, 0);
    const modes = new Set(priced.map((line) => line.line_vat_mode));
    const updated = await db.from("goods_receipts").update({
      receiving_branch_code: input.receiving_branch_code,
      tax_invoice_branch_code: input.tax_invoice_branch_code || null,
      legal_entity_id: text(branchData.legal_entity_id) || null,
      vendor_name: input.vendor_name || null,
      vendor_invoice_no: input.vendor_invoice_no || null,
      doc_tax_status: input.doc_tax_status,
      vat_mode: modes.size > 1 ? "MIXED" : [...modes][0] || "EX_VAT",
      sub_total_ex_vat: sub,
      discount_coupon_amount: Number(input.discount_coupon_amount) || 0,
      freight_amount: Number(input.freight_amount) || 0,
      under_moq_surcharge: Number(input.under_moq_surcharge) || 0,
      vat_amount: vat,
      grand_total: sub - (Number(input.discount_coupon_amount) || 0) + (Number(input.freight_amount) || 0) + (Number(input.under_moq_surcharge) || 0) + vat,
      branch_mismatch_warning: mismatch,
    }).eq("id", input.gr_id);
    if (updated.error) return fail({ ok: false, mismatch }, updated.error, "อัปเดตใบรับของไม่สำเร็จ");
    for (const line of priced) {
      const payload = {
        gr_id: input.gr_id,
        item_id: line.item_id,
        item_description: line.item_description,
        received_qty: Number(line.received_qty) || 0,
        received_uom: line.received_uom,
        recipe_qty_per_unit: line.per,
        total_recipe_qty: line.total_recipe_qty,
        unit_price: Number(line.unit_price) || 0,
        line_vat_mode: line.line_vat_mode,
        line_net_ex_vat: line.net,
        line_vat_amount: line.vat,
        line_total_inc_vat: line.total,
      };
      const written = line.id
        ? await db.from("goods_receipt_lines").update(payload).eq("id", line.id)
        : await db.from("goods_receipt_lines").insert(payload);
      if (written.error) return fail({ ok: false, mismatch }, written.error, "อัปเดตรายการรับของไม่สำเร็จ");
    }
    const posted = await db.from("stock_ledger").select("id,item_id,qty_delta,unit_cost_ex_vat,total_cost_ex_vat,ref_table").eq("ref_id", input.gr_id).limit(200);
    if (posted.error) return fail({ ok: false, mismatch }, posted.error, "ตรวจสต็อกไม่สำเร็จ");
    const postedRows = asRows(posted.data).filter((row) => !text(row.ref_table) || text(row.ref_table) === "goods_receipts");
    const pieceRows = asRows((await db.from("goods_receipt_lines").select("item_id,actual_piece_count").eq("gr_id", input.gr_id).limit(200)).data);
    const pieceCountByItem = new Map<string, number>();
    for (const row of pieceRows) {
      const itemId = text(row.item_id);
      if (!itemId) continue;
      pieceCountByItem.set(itemId, (pieceCountByItem.get(itemId) ?? 0) + Math.trunc(num(row.actual_piece_count)));
    }
    const itemIds = [...new Set(priced.map((line) => line.item_id).filter(Boolean))];
    const onHandByItem = new Map<string, number>();
    if (itemIds.length > 0) {
      const aggregated = await callFnbRpc("get_branch_stock_balances_aggregated", { p_branch_codes: null, p_item_ids: itemIds });
      if (aggregated.error) return fail({ ok: false, mismatch }, aggregated.error, "คำนวณทุนเฉลี่ยไม่สำเร็จ");
      const body = aggregated.data && typeof aggregated.data === "object" ? aggregated.data as Record<string, unknown> : {};
      if (body.ok === false) return result({ ok: false, mismatch }, text(body.error) || "คำนวณทุนเฉลี่ยไม่สำเร็จ");
      const balanceRows = asRows(Array.isArray(body.rows) ? body.rows : Array.isArray(aggregated.data) ? aggregated.data : []);
      for (const row of balanceRows) {
        const id = text(row.item_id);
        onHandByItem.set(id, (onHandByItem.get(id) ?? 0) + num(row.recipe_qty));
      }
    }
    if (postedRows.length > 0) {
      for (const line of priced) {
        if (!line.item_id || !(line.net > 0) || !(line.total_recipe_qty > 0)) continue;
        const unitCost = line.net / line.total_recipe_qty;
        const grRows = postedRows.filter((row) => text(row.item_id) === line.item_id);
        if (grRows.length === 0) continue;
        const staleCost = grRows.some((row) => num(row.unit_cost_ex_vat) === 0 || Math.abs(num(row.unit_cost_ex_vat) - unitCost) > 0.0001);
        if (!staleCost) continue;
        const item = await db.from("items").select("moving_avg_cost_per_recipe_unit").eq("id", line.item_id).maybeSingle();
        if (item.error) return fail({ ok: false, mismatch }, item.error, "คำนวณทุนเฉลี่ยไม่สำเร็จ");
        const oldCost = num((item.data as Record<string, unknown> | null)?.moving_avg_cost_per_recipe_unit);
        const currentAllBranchesRecipeQty = onHandByItem.get(line.item_id) ?? 0;
        const priorQty = Math.max(0, currentAllBranchesRecipeQty - line.total_recipe_qty);
        const nextCost = priorQty + line.total_recipe_qty <= 0 ? unitCost : ((priorQty * oldCost) + line.net) / (priorQty + line.total_recipe_qty);
        const costSaved = await db.from("items").update({ moving_avg_cost_per_recipe_unit: nextCost }).eq("id", line.item_id);
        if (costSaved.error) return fail({ ok: false, mismatch }, costSaved.error, "อัปเดตทุนเฉลี่ยไม่สำเร็จ");
        for (const row of grRows) {
          const qtyDelta = num(row.qty_delta);
          const costRow = await db.from("stock_ledger").update({
            unit_cost_ex_vat: unitCost,
            total_cost_ex_vat: Math.round(Math.abs(qtyDelta) * unitCost * 100) / 100,
          }).eq("id", text(row.id));
          if (costRow.error) return fail({ ok: false, mismatch }, costRow.error, "อัปเดตทุนใบรับของไม่สำเร็จ");
        }
      }
      await syncMissingReferencePricesFromReceiptLines(input.lines);
      return result({ ok: true, mismatch });
    }
    for (const line of priced) {
      if (!line.item_id || line.total_recipe_qty <= 0) continue;
      const unit = line.net / line.total_recipe_qty;
      const item = await db.from("items").select("moving_avg_cost_per_recipe_unit").eq("id", line.item_id).maybeSingle();
      if (item.error) return fail({ ok: false, mismatch }, item.error, "คำนวณทุนเฉลี่ยไม่สำเร็จ");
      const oldCost = num((item.data as Record<string, unknown> | null)?.moving_avg_cost_per_recipe_unit);
      const onHand = onHandByItem.get(line.item_id) ?? 0;
      const nextCost = onHand + line.total_recipe_qty <= 0 ? unit : ((onHand * oldCost) + line.net) / (onHand + line.total_recipe_qty);
      const costSaved = await db.from("items").update({ moving_avg_cost_per_recipe_unit: nextCost }).eq("id", line.item_id);
      if (costSaved.error) return fail({ ok: false, mismatch }, costSaved.error, "อัปเดตทุนเฉลี่ยไม่สำเร็จ");
      const ledger = await db.from("stock_ledger").insert({
        branch_code: input.receiving_branch_code,
        item_id: line.item_id,
        tx_date: todayBangkok(),
        tx_type: "GR_IN",
        qty_delta: line.total_recipe_qty,
        piece_qty_delta: pieceCountByItem.get(line.item_id) || 0,
        unit_cost_ex_vat: unit,
        total_cost_ex_vat: line.net,
        ref_table: "goods_receipts",
        ref_id: input.gr_id,
        notes: "HQ tax match",
      });
      if (ledger.error) return fail({ ok: false, mismatch }, ledger.error, "ลงสต็อกรับเข้าไม่สำเร็จ");
    }
    await syncMissingReferencePricesFromReceiptLines(input.lines);
    return result({ ok: true, mismatch });
  } catch (error) {
    return caught({ ok: false, mismatch: false }, error, "ชนบิลภาษีไม่สำเร็จ");
  }
}

export async function submitStaffReimbursementAction(formData: FormData): Promise<FnbActionResult<{ reimb_no: string }>> {
  try {
    const actor = await resolveFnbActor({
      actorSource: text(formData.get("actor_source")),
      brandLock: text(formData.get("brand_lock")),
      branchCode: text(formData.get("branch_code")),
    });
    if (!actor.ok) return result({ reimb_no: "" }, actor.error);
    formData.set("staff_name", actor.actor.name);
    const mode = text(formData.get("reimb_mode"));
    if (mode !== "STAFF_ADVANCE_REIMBURSE" && mode !== "HQ_DIRECT_PAY") return result({ reimb_no: "" }, "เลือกประเภทรายการให้ถูกต้อง");
    const branch = text(formData.get("branch_code"));
    const photos = await Promise.all(
      formData.getAll("photos").filter((entry): entry is File => entry instanceof File && entry.size > 0).map((file) => storeFile(branch, "reimb", file)),
    );
    const total = Number(formData.get("total_amount") ?? 0);
    const vat = mode === "HQ_DIRECT_PAY" ? total - total / 1.07 : 0;
    const id = crypto.randomUUID();
    const reimbNo = `FNB-RB-${todayBangkok().replace(/-/g, "")}-${id.slice(0, 4).toUpperCase()}`;
    const inserted = await schemaAdmin().schema("fnb").from("store_reimbursements").insert({
      id,
      reimb_no: reimbNo,
      branch_code: branch,
      expense_date: todayBangkok(),
      reimb_mode: mode,
      staff_name: text(formData.get("staff_name")),
      payee_bank_info: text(formData.get("payee_bank_info")) || null,
      vendor_or_purpose: text(formData.get("vendor_or_purpose")),
      base_amount_ex_vat: total - vat,
      vat_amount: vat,
      total_amount: total,
      accounting_tax_tier: mode === "HQ_DIRECT_PAY" ? "CORP_VAT" : "INTERNAL_1_3",
      bill_image_urls: photos,
      payout_status: "PENDING_PAYOUT",
    });
    if (inserted.error) return fail({ reimb_no: "" }, inserted.error, "ส่งคำขอโอนคืนไม่สำเร็จ");
    return result({ reimb_no: reimbNo });
  } catch (error) {
    return caught({ reimb_no: "" }, error, "ส่งคำขอโอนคืนไม่สำเร็จ");
  }
}

export async function markReimbursementsPaidAction(formData: FormData): Promise<FnbActionResult<{ paid: number }>> {
  try {
    const admin = await requireFnbTaxDesk();
    const ids = text(formData.get("ids")).split(",").map((id) => id.trim()).filter(Boolean);
    const slip = formData.get("slip");
    const branch = text(formData.get("branch_code")) || "HQ";
    const slipUrl = slip instanceof File && slip.size > 0 ? await storeFile(branch, "payout", slip) : null;
    const formBank = text(formData.get("paid_from_bank_account_id"));
    let paid = 0;
    for (const id of ids) {
      let paidBank = formBank;
      if (!paidBank) {
        const claim = await schemaAdmin().schema("fnb").from("store_reimbursements").select("branch_code").eq("id", id).maybeSingle();
        const claimBranch = text((claim.data as { branch_code?: string } | null)?.branch_code);
        if (claimBranch) {
          const branchBank = await schemaAdmin().schema("fnb").from("branches").select("default_bank_account_id").eq("branch_code", claimBranch).maybeSingle();
          paidBank = text((branchBank.data as { default_bank_account_id?: string } | null)?.default_bank_account_id);
        }
      }
      const payload = {
        payout_status: "PAID",
        paid_at: new Date().toISOString(),
        paid_by_name: admin.userId,
        payout_slip_url: slipUrl,
        ...(paidBank ? { paid_from_bank_id: paidBank, paid_from_bank_account_id: paidBank } : {}),
      };
      let updated = await schemaAdmin().schema("fnb").from("store_reimbursements").update(payload).eq("id", id);
      if (updated.error && paidBank) {
        const { paid_from_bank_account_id: _dual, ...single } = payload;
        updated = await schemaAdmin().schema("fnb").from("store_reimbursements").update(single).eq("id", id);
      }
      if (updated.error) return fail({ paid }, updated.error, "บันทึกการโอนไม่สำเร็จ");
      paid += 1;
    }
    return result({ paid });
  } catch (error) {
    return caught({ paid: 0 }, error, "บันทึกการโอนไม่สำเร็จ");
  }
}
