import * as XLSX from "xlsx";
import type { FnbExcelPriceRow, FnbPosImportPreview, FnbVendorSheetPreview, FnbVendorSheetRow } from "@/types/fnb";

function cellText(value: unknown): string {
  return String(value ?? "").trim();
}

function cellNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const cleaned = cellText(value).replace(/,/g, "");
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? amount : 0;
}

function sheets(buffer: ArrayBuffer): unknown[][][] {
  const book = XLSX.read(buffer, { type: "array" });
  return book.SheetNames.map((name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true }) as unknown[][]);
}

function headerIndex(header: unknown[], needles: string[]): number {
  return header.findIndex((cell) => {
    const text = cellText(cell).toLowerCase();
    return needles.some((needle) => text.includes(needle.toLowerCase()));
  });
}

function detectBranch(blob: string): string | null {
  const text = blob.toUpperCase().replace(/\s+/g, "");
  if (text.includes("LUCUKY-PSU") || text.includes("LUCKY-PSU") || text.includes("LC-PSU") || text.includes("ทุ่งรี")) return "LC-PSU";
  if (text.includes("LC-HDY") || text.includes("LUCKY-HDY") || text.includes("เพชรเกษม")) return "LC-HDY";
  if (text.includes("CT-KLN") || text.includes("คลองแงะ")) return "CT-KLN";
  if (text.includes("CT-BNP") || text.includes("บ้านพรุ")) return "CT-BNP";
  if (text.includes("CT-NMM") || text.includes("นาหม่อม")) return "CT-NMM";
  return null;
}

function isHeaderRow(row: unknown[]): boolean {
  const joined = row.map(cellText).join(" ");
  return joined.includes("物料编码") || joined.includes("物料名称") || joined.includes("ชื่อผลิตภัณฑ์");
}

export function parseVendorCatalogSheet(buffer: ArrayBuffer): FnbVendorSheetPreview {
  const book = XLSX.read(buffer, { type: "array" });
  const rows: FnbVendorSheetRow[] = [];
  let branch: string | null = null;
  for (const name of book.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true }) as unknown[][];
    branch = branch ?? detectBranch(`${name} ${grid.slice(0, 12).flat().map(cellText).join(" ")}`);
    const headerAt = grid.findIndex(isHeaderRow);
    if (headerAt < 0) continue;
    const header = grid[headerAt];
    const codeAt = headerIndex(header, ["物料编码", "รหัส", "code", "sku"]);
    const nameAt = headerIndex(header, ["物料名称", "ชื่อผลิตภัณฑ์", "名称", "品名", "name"]);
    const qtyAt = headerIndex(header, ["数量", "จำนวน", "qty"]);
    const unitAt = headerIndex(header, ["单位", "หน่วย", "uom"]);
    const priceAt = headerIndex(header, ["单价", "ราคา", "价格", "price"]);
    for (const row of grid.slice(headerAt + 1)) {
      const first = cellText(row[0] ?? row[codeAt] ?? "");
      if (first.includes("总计") || first.includes("รวมทั้งสิ้น")) break;
      const rawCode = codeAt >= 0 ? cellText(row[codeAt]) : "";
      const rawDesc = nameAt >= 0 ? cellText(row[nameAt]) : "";
      if (!rawCode && !rawDesc) continue;
      const external = rawCode.replace(/\s+/g, "").toUpperCase();
      rows.push({
        raw_code: rawCode,
        raw_desc: rawDesc || external,
        received_qty: qtyAt >= 0 ? cellNumber(row[qtyAt]) : 0,
        received_uom: unitAt >= 0 ? cellText(row[unitAt]) : "",
        unit_price: priceAt >= 0 ? cellNumber(row[priceAt]) : 0,
        external_code: external,
        item_id: null,
        item_name: null,
      });
    }
  }
  return { branch_code: branch, rows };
}

export function parseLuckyCupPriceWorkbook(
  buffer: ArrayBuffer,
  knownCodes: Set<string>,
): FnbExcelPriceRow[] {
  const found = new Map<string, FnbExcelPriceRow>();
  for (const row of parseVendorCatalogSheet(buffer).rows) {
    if (!row.external_code || row.unit_price <= 0) continue;
    found.set(row.external_code, {
      external_code: row.external_code,
      name_th: row.raw_desc || row.external_code,
      unit_price: row.unit_price,
      action: knownCodes.has(row.external_code) ? "update" : "insert",
    });
  }
  return [...found.values()];
}

export function parseLuckyCupPosWorkbook(buffer: ArrayBuffer, fileName: string): FnbPosImportPreview {
  const cancelled: unknown[] = [];
  let valid = 0;
  let gross = 0;
  let net = 0;
  for (const rows of sheets(buffer)) {
    const headerAt = rows.findIndex((row) => headerIndex(row, ["商品id", "商品名称"]) >= 0);
    if (headerAt < 0) continue;
    const header = rows[headerAt];
    const idAt = headerIndex(header, ["商品id"]);
    const nameAt = headerIndex(header, ["商品名称"]);
    const typeAt = headerIndex(header, ["单据", "类型", "状态", "type"]);
    const amountAt = headerIndex(header, ["实收", "金额", "销售额", "amount"]);
    for (const row of rows.slice(headerAt + 1)) {
      const rawId = idAt >= 0 ? cellText(row[idAt]) : "";
      const rawName = nameAt >= 0 ? cellText(row[nameAt]) : "";
      if (!rawId && !rawName) continue;
      const kind = typeAt >= 0 ? cellText(row[typeAt]) : "销货单";
      const amount = amountAt >= 0 ? cellNumber(row[amountAt]) : 0;
      const sku = rawId.split("_")[0] || rawId;
      const menuName = (rawName.split("_")[0] || rawName).trim();
      const entry = { sku, menuName, kind, amount };
      if (kind.includes("已退单") || kind.includes("退货")) {
        cancelled.push(entry);
        continue;
      }
      if (kind && !kind.includes("销货")) continue;
      valid += 1;
      gross += amount;
      net += amount;
    }
  }
  return {
    file_name: fileName,
    valid_order_count: valid,
    cancelled_order_count: cancelled.length,
    gross_sales_total: gross,
    net_sales_total: net,
    cancelled_orders_json: cancelled,
  };
}

export type WongnaiPosParsedWorkbook = {
  kind: "DAILY_SUMMARY" | "PRODUCT_SALES" | "MODIFIER_SALES" | "PAYMENT_SUMMARY" | "UNKNOWN";
  branchCode: string | null;
  workDate: string;
  financial: {
    orderCount: number;
    grossSales: number;
    itemDiscount: number;
    billDiscount: number;
    netSales: number;
    cashAmount?: number;
    qrAmount?: number;
    linemanAmount?: number;
    grabAmount?: number;
    webAppAmount?: number;
  } | null;
  productLines: {
    lineNo: number;
    skuCode: string;
    rawMenuName: string;
    categoryName: string;
    qtySold: number;
    grossAmount: number;
    discountAmount: number;
    netAmount: number;
    isToppingAddon: boolean;
  }[];
  totalUnitsSold: number;
};

function headerJoined(header: unknown[]): string {
  return header.map(cellText).join(" ");
}

function isTotalRow(row: unknown[]): boolean {
  const joined = row.map(cellText).join(" ").trim();
  const first = cellText(row[0]);
  return /^(total|รวม)$/i.test(first) || /^(total|รวม)\b/i.test(joined) || first.includes("รวม") && first.length <= 8;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function toIsoDate(year: number, month: number, day: number): string {
  let y = year;
  if (y >= 2400) y -= 543;
  if (y < 100) y += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${y}-${pad2(month)}-${pad2(day)}`;
}

function parseWongnaiDate(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return toIsoDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 20000 && value < 80000) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) return toIsoDate(parsed.y, parsed.m, parsed.d);
  }
  const raw = cellText(value);
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return toIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy = raw.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
  if (dmy) return toIsoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  return "";
}

function detectWongnaiKind(header: unknown[], titleBlob = ""): WongnaiPosParsedWorkbook["kind"] {
  const joined = headerJoined(header);
  if (joined.includes("วันที่") && (joined.includes("ยอดก่อนลด") || joined.includes("รหัสถาดเก็บเงิน") || joined.includes("จำนวนบิล"))) return "DAILY_SUMMARY";
  const modifierHeader = (joined.includes("ชื่อตัวเลือก") || joined.includes("ตัวเลือก")) && !joined.includes("ชื่อสินค้า");
  if ((modifierHeader || titleBlob.includes("ยอดขายตามตัวเลือก")) && joined.includes("จำนวนการขาย") && !joined.includes("ชื่อสินค้า")) return "MODIFIER_SALES";
  if (joined.includes("ชื่อสินค้า") && joined.includes("จำนวนการขาย")) return "PRODUCT_SALES";
  if ((joined.includes("ประเภทการชำระเงิน") || joined.includes("ช่องทางการชำระเงิน") || joined.includes("การชำระเงิน")) && (joined.includes("ยอดเงิน") || joined.includes("ยอดรวม") || joined.includes("จำนวนเงิน"))) return "PAYMENT_SUMMARY";
  return "UNKNOWN";
}

function bucketTender(label: string): "cash" | "qr" | "lineman" | "grab" | "webapp" {
  const text = label.toLowerCase();
  if (text.includes("เงินสด") || text.includes("cash")) return "cash";
  if (text.includes("line man") || text.includes("lineman")) return "lineman";
  if (text.includes("grab")) return "grab";
  if (text.includes("qr") || text.includes("promptpay") || text.includes("โอน") || text.includes("กสิกร") || text.includes("kbank") || text.includes("แม่มณี") || text.includes("scb")) return "qr";
  return "webapp";
}

export function parseWongnaiPosWorkbook(buffer: ArrayBuffer, fileName: string): WongnaiPosParsedWorkbook {
  const book = XLSX.read(buffer, { type: "array" });
  let kind: WongnaiPosParsedWorkbook["kind"] = "UNKNOWN";
  let branchCode: string | null = detectBranch(fileName);
  let workDate = "";
  let financial: WongnaiPosParsedWorkbook["financial"] = null;
  const productLines: WongnaiPosParsedWorkbook["productLines"] = [];
  let totalUnitsSold = 0;
  const tenders = { cashAmount: 0, qrAmount: 0, linemanAmount: 0, grabAmount: 0, webAppAmount: 0 };
  let sawTenders = false;

  for (const name of book.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true }) as unknown[][];
    const topBlob = `${name} ${grid.slice(0, 16).flat().map(cellText).join(" ")}`;
    branchCode = branchCode ?? detectBranch(topBlob);
    const headerAt = grid.findIndex((row) => detectWongnaiKind(row, topBlob) !== "UNKNOWN");
    if (headerAt < 0) {
      for (const row of grid.slice(0, 16)) {
        for (const cell of row) {
          workDate = workDate || parseWongnaiDate(cell);
          branchCode = branchCode ?? detectBranch(cellText(cell));
        }
      }
      continue;
    }
    const header = grid[headerAt];
    const sheetKind = detectWongnaiKind(header, topBlob);
    if (kind === "UNKNOWN") kind = sheetKind;
    const branchAt = headerIndex(header, ["สาขา"]);
    const dateAt = headerIndex(header, ["วันที่"]);

    if (sheetKind === "DAILY_SUMMARY") {
      const orderAt = headerIndex(header, ["จำนวนบิล"]);
      const grossAt = headerIndex(header, ["ยอดก่อนลด"]);
      const itemDiscAt = headerIndex(header, ["ส่วนลดสินค้า"]);
      const billDiscAt = headerIndex(header, ["ส่วนลดบิล"]);
      const voucherAt = headerIndex(header, ["ส่วนลด Voucher", "ส่วนลดvoucher", "voucher"]);
      const netAt = headerIndex(header, ["รวมสุทธิ", "ยอดก่อนภาษี", "ยอดรวม"]);
      let orderCount = 0;
      let grossSales = 0;
      let itemDiscount = 0;
      let billDiscount = 0;
      let netSales = 0;
      for (const row of grid.slice(headerAt + 1)) {
        if (isTotalRow(row)) continue;
        if (branchAt >= 0) branchCode = branchCode ?? detectBranch(cellText(row[branchAt]));
        if (dateAt >= 0) workDate = workDate || parseWongnaiDate(row[dateAt]);
        const orders = orderAt >= 0 ? cellNumber(row[orderAt]) : 0;
        const gross = grossAt >= 0 ? cellNumber(row[grossAt]) : 0;
        const net = netAt >= 0 ? cellNumber(row[netAt]) : 0;
        if (!orders && !gross && !net && !(dateAt >= 0 && parseWongnaiDate(row[dateAt]))) continue;
        orderCount += orders;
        grossSales += gross;
        itemDiscount += itemDiscAt >= 0 ? cellNumber(row[itemDiscAt]) : 0;
        billDiscount += (billDiscAt >= 0 ? cellNumber(row[billDiscAt]) : 0) + (voucherAt >= 0 ? cellNumber(row[voucherAt]) : 0);
        netSales += net;
      }
      financial = {
        orderCount,
        grossSales,
        itemDiscount,
        billDiscount,
        netSales,
      };
    }

    if (sheetKind === "PRODUCT_SALES" || sheetKind === "MODIFIER_SALES") {
      const nameAt = headerIndex(header, ["ชื่อสินค้า", "ชื่อตัวเลือก", "ตัวเลือก"]);
      const skuAt = headerIndex(header, ["รหัสสินค้า", "รหัสเมนู", "sku", "รหัส"]);
      const catAt = headerIndex(header, ["หมวดสินค้า"]);
      const qtyAt = headerIndex(header, ["จำนวนการขาย"]);
      const grossAt = headerIndex(header, ["ยอดก่อนลด"]);
      const discAt = headerIndex(header, ["ส่วนลดสินค้า"]);
      const netAt = headerIndex(header, ["ราคาสุทธิ"]);
      for (const row of grid.slice(headerAt + 1)) {
        if (isTotalRow(row)) continue;
        if (branchAt >= 0) branchCode = branchCode ?? detectBranch(cellText(row[branchAt]));
        const rawMenuName = nameAt >= 0 ? cellText(row[nameAt]) : "";
        const qtySold = qtyAt >= 0 ? cellNumber(row[qtyAt]) : 0;
        if (!rawMenuName || qtySold === 0) continue;
        const grossAmount = grossAt >= 0 ? cellNumber(row[grossAt]) : 0;
        const netAmount = (netAt >= 0 ? cellNumber(row[netAt]) : 0) || grossAmount;
        productLines.push({
          lineNo: productLines.length + 1,
          skuCode: skuAt >= 0 ? cellText(row[skuAt]) : "",
          rawMenuName,
          categoryName: catAt >= 0 ? cellText(row[catAt]) : "",
          qtySold,
          grossAmount,
          discountAmount: discAt >= 0 ? cellNumber(row[discAt]) : 0,
          netAmount,
          isToppingAddon: /ท็อปปิ้ง|เพิ่มไข่มุก|^ไข่มุก$|ถุงแดง|ถุงเก็บความเย็น|เพิ่มช็อต|วิปครีม/.test(rawMenuName),
        });
        totalUnitsSold += qtySold;
      }
    }

    if (sheetKind === "PAYMENT_SUMMARY") {
      const typeAt = headerIndex(header, ["ประเภทการชำระเงิน", "ช่องทางการชำระเงิน", "การชำระเงิน"]);
      const amountAt = headerIndex(header, ["ยอดเงิน", "ยอดรวม", "จำนวนเงิน"]);
      for (const row of grid.slice(headerAt + 1)) {
        if (isTotalRow(row)) continue;
        if (branchAt >= 0) branchCode = branchCode ?? detectBranch(cellText(row[branchAt]));
        const label = typeAt >= 0 ? cellText(row[typeAt]) : "";
        if (!label) continue;
        const amount = amountAt >= 0 ? cellNumber(row[amountAt]) : 0;
        const bucket = bucketTender(label);
        if (bucket === "cash") tenders.cashAmount += amount;
        else if (bucket === "qr") tenders.qrAmount += amount;
        else if (bucket === "lineman") tenders.linemanAmount += amount;
        else if (bucket === "grab") tenders.grabAmount += amount;
        else tenders.webAppAmount += amount;
        sawTenders = true;
      }
    }
  }

  if (sawTenders) {
    financial = {
      orderCount: financial?.orderCount ?? 0,
      grossSales: financial?.grossSales ?? 0,
      itemDiscount: financial?.itemDiscount ?? 0,
      billDiscount: financial?.billDiscount ?? 0,
      netSales: financial?.netSales ?? 0,
      ...tenders,
    };
  }

  if (kind === "UNKNOWN" && productLines.length > 0) kind = "PRODUCT_SALES";
  return { kind, branchCode, workDate, financial, productLines, totalUnitsSold };
}

export function parsePosWorkbookAuto(buffer: ArrayBuffer, fileName: string): FnbPosImportPreview & { detected_branch_code?: string | null } {
  try {
    const w = parseWongnaiPosWorkbook(buffer, fileName);
    if (w.kind !== "UNKNOWN") {
      return {
        file_name: fileName,
        valid_order_count: w.financial?.orderCount || w.totalUnitsSold || w.productLines.length,
        cancelled_order_count: 0,
        gross_sales_total: w.financial?.grossSales ?? w.productLines.reduce((s, r) => s + r.grossAmount, 0),
        net_sales_total: w.financial?.netSales ?? w.productLines.reduce((s, r) => s + r.netAmount, 0),
        cancelled_orders_json: [],
        detected_branch_code: w.branchCode,
      };
    }
  } catch {
    // Fall through to Lucky Cup parser when the workbook is not a Wongnai export.
  }
  return parseLuckyCupPosWorkbook(buffer, fileName);
}
