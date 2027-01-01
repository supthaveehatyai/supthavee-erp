"use server";

import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";
import { parseWongnaiPosWorkbook } from "@/lib/fnb/excel";
import { fnbOperationsStoragePath } from "@/lib/fnb/sign-operations-photo";
import { asRows, caught, num, result, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import { createClient } from "@/lib/supabase/server-admin";
import type { FnbActionResult, FnbFullDaySlipAudit, FnbPosFinancialSlip, FnbPosMenuSlipLine, FnbPosSlipExtract } from "@/types/fnb";

const FINANCIAL_PROMPT = [
  "อ่านสลิปความร้อน Lucky Cup รายงานยอดขายตามช่วงเวลา หรือรายงานยอดขาย แล้วตอบ JSON เท่านั้น",
  "คีย์: windowDateText, windowStart, windowEnd, isFullDayCumulative, orderCount, grossSales, discountTotal, promoCouponDiscount, deliveryPriceDiffDiscount, storeManualDiscount, cashAmount, thaiQrAmount, linemanAmount, grabfoodAmount, webAppAmount, freeBillDiscount, netSalesReported, printTime",
  "จับคู่ป้าย: 1. Cash=cashAmount, 2. THAI QR=thaiQrAmount, 3. LINEMAN=linemanAmount, 4. GRABFOOD=grabfoodAmount, 5. Web & App=webAppAmount",
  "จำนวนออเดอร์รวม=orderCount, ยอดขายรวม(หักบิลยกเลิก)=grossSales, ยอดรวมส่วนลดทั้งหมด=discountTotal",
  "ส่วนลดคูปองหรือโปรโมชั่นสมาชิก=promoCouponDiscount, ส่วนต่างราคาเดลิเวอรี=deliveryPriceDiffDiscount, ส่วนลดหน้าร้านอื่นๆ=storeManualDiscount",
  "ฟรีทั้งบิล=freeBillDiscount, ยอดขายสุทธิ หรือ ยอดรวมที่รับจริง=netSalesReported, เวลาที่พิมพ์ท้ายสลิป (เช่น 12:29:47 หรือ 20:02:14)=printTime",
  "ตัวเลขส่วนลดทุกช่อง (discountTotal, freeBillDiscount, promoCouponDiscount, deliveryPriceDiffDiscount, storeManualDiscount) ให้ตอบเป็นค่าบวกเสมอ (ตัดเครื่องหมายลบข้างหน้าออก)",
  "เวลาเริ่มต้น=windowStart, เวลาสิ้นสุด=windowEnd, ข้อความช่วงเวลาบนหัวสลิป=windowDateText",
  "ตั้ง isFullDayCumulative=true เมื่อเวลาเริ่มต้นขึ้นต้นด้วย 00:00:00 หรือหัวสลิปคือรายงานยอดขายแบบสะสมทั้งวัน",
  "ไม่พบตัวเลขให้ใส่ 0 และข้อความว่าง",
  "หากบนสลิปมีวันที่พิมพ์รูปแบบ YYYY-MM-DD เช่น 2026-12-09 ให้ใส่ slipDate เป็นวันนั้น หากไม่พบให้ใส่ \"\"",
].join("\n");

const MENU_PROMPT = [
  "อ่านสลิป Lucky Cup รายงานยอดขายสินค้า แล้วตอบ JSON เท่านั้น",
  "หากถ่ายสลิปยาวต่อเนื่องหลายรูป ให้ดูเลขลำดับหน้าชื่อเมนู เช่น 1., 2., ... 36. ห้ามนับบรรทัดเลขลำดับเดียวกันซ้ำเด็ดขาด และให้ต่อชื่อที่ถูกตัดขึ้นบรรทัดใหม่เป็นชื่อเดียว",
  "รูปแบบ: { windowDateText, isFullDaySlip, lines: [{ lineNo, rawMenuName, cupSize, qtySold, salesAmount, posCategoryName, isToppingAddon }], categorySubtotals: [{ categoryName, reportedQty, reportedAmount }], productQtyReported, toppingQtyReported, totalAmountReported, isCategoryOnlyWarning }",
  "เรียง lines ตามเลขลำดับบนกระดาษ 1, 2, 3... rawMenuName คือชื่อเมนูที่ต่อบรรทัดแล้ว เช่น ชามิ้นต์กรีนแอปเปิ้ล หรือ มัทฉะสตรอเบอร์รี่มะพร้าว โดยตัดเลขลำดับนำหน้าออก",
  "cupSize เป็น R, L, 16A หรือ SINGLE ตามคอลัมน์ขนาดแก้ว หากคอลัมน์ว่างและชื่อมี (L) หรือ ใหญ่พิเศษ ให้ใส่ L หากมี (ร้อน) ให้ใส่ 16A หากว่างทั่วไปให้ใส่ \"\"",
  "posCategoryName อ่านจากบรรทัด ยอดรวม(...) ที่ปิดท้ายกลุ่มนั้น เช่น LUCKY สมูทตี้, ชาผลไม้รสสดชื่น, กาแฟคลาสสิก, ของสะสม Lucky, 无分类, ขนม Lucky, กาแฟรสผลไม้, ไม่มีส่วนผสมของกาแฟ, กาแฟนมเข้มข้น, อื่นๆ",
  "รายการที่อยู่ใต้บรรทัด ยอดรวม(...) สุดท้ายก่อนเส้นประท้ายสลิป เช่น 36.CJ ให้ตั้ง isToppingAddon=true และ posCategoryName เป็น ท็อปปิ้งท้ายสลิป",
  "categorySubtotals มาจากบรรทัด ยอดรวม(...) ทุกหมวด ห้ามใส่บรรทัดยอดรวมลงใน lines",
  "ท้ายสลิปแยก 3 ค่า: productQtyReported คือจำนวนสินค้ารวม, toppingQtyReported คือจำนวนท็อปปิ้งรวม, totalAmountReported คือยอดรวมสินค้า",
  "ตั้ง isFullDaySlip=true เมื่อหัวสลิปเริ่มตั้งแต่ 00:00",
  "สำคัญมาก: ตัวเลขจำนวน (qtySold) และจำนวนเงิน (salesAmount) ของแต่ละรายการ ต้องอ่านจากแนวบรรทัดขวาของเลขข้อนั้นๆ (1., 2., 3...) เท่านั้น หากรายการใดมียอดเงิน 0.00 (เช่น ของแถม) ต้องใส่ salesAmount: 0 ให้ตรงข้อ ห้ามขยับเอาตัวเลขจากบรรทัด ยอดรวม(...) ขึ้นมาสวมทับรายการสินค้าเด็ดขาด และตรวจทานว่าผลรวม qtySold ของเมนูในแต่ละหมวดตรงกับ reportedQty ของบรรทัด ยอดรวม(...) ประจำหมวดนั้น",
  "หากหัวสลิปพิมพ์คำว่า 'รายงานยอดขายสินค้าตามช่วงเวลา' หรือมีเวลาเริ่มต้นที่ไม่ใช่ 00:00 (เช่น 11:33:00) ต้องตั้ง isFullDaySlip=false เสมอ ตั้ง isFullDaySlip=true เฉพาะเมื่อเป็นใบ 'รายงานยอดขายสินค้า' แบบสะสมทั้งวันหรือเริ่ม 00:00 เท่านั้น",
  "ถ้าภาพเป็นรายงานสรุปหมวดอย่างเดียวไม่มีชื่อเครื่องดื่มรายตัว ให้ตั้ง isCategoryOnlyWarning=true และ lines เป็น []",
  "หากบนสลิปมีวันที่พิมพ์รูปแบบ YYYY-MM-DD เช่น 2026-12-09 ให้ใส่ slipDate เป็นวันนั้น หากไม่พบให้ใส่ \"\"",
].join("\n");

const WONGNAI_FINANCIAL_PROMPT = [
  "อ่านใบสรุปปิดกะหรือรายงานยอดขายรายวันจากเครื่อง Wongnai POS (FoodStory) แล้วตอบ JSON เท่านั้น",
  "คีย์: windowDateText, windowStart, windowEnd, isFullDayCumulative, orderCount, grossSales, discountTotal, promoCouponDiscount, deliveryPriceDiffDiscount, storeManualDiscount, cashAmount, thaiQrAmount, linemanAmount, grabfoodAmount, webAppAmount, slipDate, freeBillDiscount, netSalesReported, printTime",
  "จำนวนบิล หรือจำนวนใบเสร็จ หรือ Orders หรือ Bills = orderCount",
  "ยอดขายรวมก่อนหักส่วนลด หรือ Gross Sales หรือ Sub Total = grossSales หากสลิปพิมพ์เฉพาะยอดสุทธิหลังลด ให้ใช้ยอดสุทธิบวกส่วนลด",
  "ส่วนลดรวม หรือ Discount หรือ โปรโมชั่น = discountTotal",
  "ฟรีทั้งบิล=freeBillDiscount, ยอดขายสุทธิ หรือ ยอดรวมที่รับจริง=netSalesReported, เวลาที่พิมพ์ท้ายสลิป (เช่น 12:29:47 หรือ 20:02:14)=printTime",
  "ตัวเลขส่วนลดทุกช่อง (discountTotal, freeBillDiscount, promoCouponDiscount, deliveryPriceDiffDiscount, storeManualDiscount) ให้ตอบเป็นค่าบวกเสมอ (ตัดเครื่องหมายลบข้างหน้าออก)",
  "เงินสด หรือ Cash = cashAmount",
  "โอนเงิน หรือ QR PromptPay หรือ Thai QR หรือ K+ หรือ Mae Manee หรือ SCB = thaiQrAmount",
  "LINE MAN = linemanAmount",
  "GrabFood หรือ Grab = grabfoodAmount",
  "ShopeeFood หรือ Robinhood หรือเดลิเวอรีอื่น หรือ Web & App = webAppAmount",
  "promoCouponDiscount, deliveryPriceDiffDiscount และ storeManualDiscount ให้แยกจากส่วนลดถ้ามี ไม่งั้นใส่ 0",
  "แปลงวันที่ พ.ศ. เช่น 17/12/2569 หรือ 17 ธ.ค. 69 เป็น ค.ศ. YYYY-MM-DD ใน slipDate หากไม่พบให้ใส่ \"\"",
  "windowStart และ windowEnd เป็นเวลาบนใบสรุป ถ้าเป็นยอดทั้งวันให้ตั้ง isFullDayCumulative=true",
  "ไม่พบตัวเลขให้ใส่ 0 และข้อความว่าง",
].join("\n");

const WONGNAI_MENU_PROMPT = [
  "อ่านใบรายงานยอดขายตามสินค้าหรือรายการขายของ Wongnai POS (FoodStory) แล้วตอบ JSON เท่านั้น",
  "รูปแบบ: { windowDateText, isFullDaySlip, lines: [{ lineNo, rawMenuName, cupSize, qtySold, salesAmount, posCategoryName, isToppingAddon }], categorySubtotals: [{ categoryName, reportedQty, reportedAmount }], productQtyReported, toppingQtyReported, totalAmountReported, isCategoryOnlyWarning, slipDate }",
  "cupSize: ถ้าชื่อมี (L) หรือ แก้วใหญ่ หรือ 22 oz หรือไซส์ใหญ่ให้ใส่ L ถ้ามี (ร้อน) หรือ Hot ให้ใส่ 16A ถ้าเป็นขนม เบเกอรี่ หรือท็อปปิ้งให้ใส่ SINGLE นอกนั้นหากบนสลิปไม่ได้ระบุขนาดแก้วให้ใส่ \"\"",
  "รายการท็อปปิ้งเพิ่มเงิน เช่น ไข่มุก บุก วิปครีม เพิ่มช็อต ให้ตั้ง isToppingAddon=true",
  "ห้ามใส่บรรทัดยอดรวมหมวดลงใน lines ให้ใส่ categorySubtotals",
  "แปลงวันที่ พ.ศ. เช่น 17/12/2569 หรือ 17 ธ.ค. 69 เป็น ค.ศ. YYYY-MM-DD ใน slipDate หากไม่พบให้ใส่ \"\"",
  "ถ้าภาพเป็นสรุปหมวดอย่างเดียวไม่มีชื่อสินค้า ให้ตั้ง isCategoryOnlyWarning=true และ lines เป็น []",
  "ตั้ง isFullDaySlip=true เมื่อเป็นยอดสะสมทั้งวัน",
].join("\n");

function emptyExtract(slipKind: "FINANCIAL_SUMMARY" | "MENU_SALES"): FnbPosSlipExtract {
  return {
    slipKind,
    financial: null,
    lines: [],
    totalQtyReported: 0,
    totalAmountReported: 0,
    productQtyReported: 0,
    toppingQtyReported: 0,
    categorySubtotals: [],
    windowDateText: "",
    isFullDaySlip: false,
    isCategoryOnlyWarning: false,
    slipDate: "",
  };
}

function slipDateOf(body: Record<string, unknown>): string {
  const raw = text(body.slipDate).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

async function bytesFromUrl(url: string): Promise<{ buffer: Buffer; mime: string } | null> {
  const path = fnbOperationsStoragePath(url);
  if (path) {
    try {
      const downloaded = await withTimeout(createClient().storage.from("fnb_operations").download(path), 12_000);
      if (!downloaded.error && downloaded.data) {
        return { buffer: Buffer.from(await downloaded.data.arrayBuffer()), mime: (downloaded.data.type || "").split(";")[0] || "" };
      }
    } catch {
      /* try the public URL next */
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith("supabase.co")) return null;
  try {
    const response = await fetch(parsed, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return null;
    return { buffer: Buffer.from(await response.arrayBuffer()), mime: (response.headers.get("content-type") || "").split(";")[0] || "" };
  } catch {
    return null;
  }
}

async function mediaPartsFromUrl(url: string): Promise<{ inlineData: { mimeType: string; data: string } }[]> {
  if (url.startsWith("data:image/")) {
    const match = url.match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i);
    if (!match?.[1] || !match[2]) return [];
    let buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
    let mime = match[1];
    try {
      const sharpMod = await import("sharp");
      const sharpFn = sharpMod.default ?? (sharpMod as unknown as typeof import("sharp"));
      buffer = await sharpFn(buffer, { failOn: "none" }).rotate().jpeg({ quality: 90 }).toBuffer();
      mime = "image/jpeg";
    } catch { /* fallback raw buffer */ }
    return [{ inlineData: { mimeType: mime, data: buffer.toString("base64") } }];
  }
  const loaded = await bytesFromUrl(url);
  if (!loaded) return [];
  const pdf = loaded.mime === "application/pdf" || loaded.buffer.subarray(0, 4).toString("ascii") === "%PDF";
  if (!pdf) {
    let buffer = loaded.buffer;
    let mime = loaded.mime.startsWith("image/") ? loaded.mime : "image/jpeg";
    try {
      const sharpMod = await import("sharp");
      const sharpFn = sharpMod.default ?? (sharpMod as unknown as typeof import("sharp"));
      buffer = await sharpFn(loaded.buffer, { failOn: "none" }).rotate().jpeg({ quality: 90 }).toBuffer();
      mime = "image/jpeg";
    } catch { /* fallback raw buffer */ }
    return [{ inlineData: { mimeType: mime, data: buffer.toString("base64") } }];
  }
  const { extractScannedPdfPages } = await import("@/lib/fnb/pdf-raster-extract");
  const pages = await extractScannedPdfPages(loaded.buffer);
  if (pages.length > 0) {
    return pages.slice(0, 4).map((page) => ({ inlineData: { mimeType: page.contentType, data: page.buffer.toString("base64") } }));
  }
  if (loaded.buffer.length <= 4 * 1024 * 1024) {
    return [{ inlineData: { mimeType: "application/pdf", data: loaded.buffer.toString("base64") } }];
  }
  throw new Error("ไฟล์ PDF มีขนาดใหญ่เกินไป กรุณาแคปหน้าจอสลิปเป็นรูปภาพแล้วแนบใหม่");
}

function asciiBranch(code: string): string {
  return code.replace(/[^A-Za-z0-9-]/g, "").slice(0, 16) || "BRANCH";
}

function jsonObject(raw: string): Record<string, unknown> {
  const fenced = raw.replace(/```json|```/gi, "");
  const match = fenced.match(/\{[\s\S]*\}/);
  if (!match) return {};
  try {
    const parsed = JSON.parse(match[0]) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function stripLineNo(name: string): string {
  return name.replace(/^\d+\s*\.\s*/, "").trim();
}

function isSubtotalRow(name: string): boolean {
  return name.startsWith("ยอดรวม") || name.startsWith("จำนวนสินค้า") || name.startsWith("จำนวนท็อปปิ้ง");
}

function cupSizeOf(value: string, name: string): string {
  const size = value.trim().toUpperCase();
  if (size === "R" || size === "L" || size === "16A" || size === "SINGLE") return size;
  if (name.includes("(L)") || name.includes("ใหญ่พิเศษ")) return "L";
  if (name.includes("(ร้อน)")) return "16A";
  if (name.includes("(R)")) return "R";
  return "";
}

function foldName(value: string, dropLucky: boolean): string {
  let name = value.normalize("NFKC").toLowerCase();
  const swaps: [string, string][] = [
    ["ทิรามิสุ", "ทีรามิสุ"],
    ["ช็อคโกแลต", "ช็อกโกแลต"],
    ["ช๊อกโกแลต", "ช็อกโกแลต"],
    ["สตรอว์เบอร์รี่", "สตรอเบอร์รี่"],
    ["สตรอว์เบอรี่", "สตรอเบอร์รี่"],
    ["สตรอเบอรี่", "สตรอเบอร์รี่"],
    ["แอปเปิ้ล", "แอปเปิล"],
  ];
  for (const [from, to] of swaps) name = name.split(from).join(to);
  if (dropLucky) name = name.replace(/lucky/g, "");
  return name.replace(/[\s()（）[\].,·・\-_/'"]/g, "");
}

function phoneticFold(value: string, dropLucky: boolean): string {
  let name = value.normalize("NFKC").toLowerCase();
  if (dropLucky) name = name.replace(/lucky/g, "");
  name = name.replace(/[\u0E47-\u0E4C]/g, "");
  const swaps: [string, string][] = [
    ["สตรอวเบอรรี", "สตรอเบอรี"],
    ["สตรอเบอรรี", "สตรอเบอรี"],
    ["สตรอวเบอรี", "สตรอเบอรี"],
    ["มอคคา", "มอคา"],
    ["ชอค", "ชอก"],
    ["ทิรา", "ทีรา"],
    ["มินต", "มิน"],
  ];
  for (const [from, to] of swaps) name = name.split(from).join(to);
  return name.replace(/[\s()（）[\].,·・\-_/'"]/g, "");
}

function slipCodeTokens(rawName: string): string[] {
  const raw = stripLineNo(rawName).trim().toUpperCase().replace(/\s/g, "");
  const compact = raw.replace(/[().]/g, "");
  const tokens: string[] = [];
  const add = (token: string) => {
    if (token && !tokens.includes(token)) tokens.push(token);
  };
  if (/^(?:\d+[A-Z]{1,6}|[A-Z]{2,8}\d*)$/.test(compact)) add(compact);
  if (raw === "0.5CF" || compact === "05CF") add("1CF");
  return tokens;
}

function recordCodeTokens(code: string, name: string): string[] {
  const tokens: string[] = [];
  const add = (token: string) => {
    const compact = token.toUpperCase().replace(/[\s.]/g, "");
    if (/^(?:\d+[A-Z]{1,6}|[A-Z]{2,8}\d*)$/.test(compact) && !tokens.includes(compact)) tokens.push(compact);
  };
  const parts = code.toUpperCase().split("-").filter(Boolean);
  if (parts.length) add(parts[parts.length - 1] || "");
  for (const match of name.toUpperCase().matchAll(/\(([^)]+)\)/g)) add(match[1] || "");
  return tokens;
}

function pieceCategory(name: string, topping: boolean): boolean {
  return topping || /ขนม|ไอศกรีม|ของสะสม|ท็อปปิ้ง|无分类/.test(name);
}

function wantedSize(line: FnbPosMenuSlipLine): string {
  if (line.cupSize === "R" || line.cupSize === "L" || line.cupSize === "16A" || line.cupSize === "SINGLE") return line.cupSize;
  return pieceCategory(line.posCategoryName, line.isToppingAddon === true) ? "SINGLE" : "R";
}

function dice(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const grams = (value: string) => {
    const chars = [...value];
    if (chars.length < 2) return chars;
    return chars.slice(0, -1).map((char, index) => char + chars[index + 1]);
  };
  const a = grams(left);
  const b = grams(right);
  const bag = new Map<string, number>();
  for (const gram of b) bag.set(gram, (bag.get(gram) || 0) + 1);
  let overlap = 0;
  for (const gram of a) {
    const count = bag.get(gram) || 0;
    if (count <= 0) continue;
    overlap += 1;
    bag.set(gram, count - 1);
  }
  return (2 * overlap) / (a.length + b.length);
}

function lineView(line: FnbPosMenuSlipLine, hit: { menuId: string | null; itemId: string | null; code: string; name: string; size: string; category: string }, tier: "EXACT" | "ALIAS" | "FUZZY" | "UNMAPPED"): FnbPosMenuSlipLine {
  return {
    ...line,
    menuId: hit.menuId,
    itemId: hit.itemId,
    linkedItemId: hit.itemId,
    matchedCode: hit.code,
    matchedName: hit.name,
    matchedSize: hit.size,
    matchedCategoryCode: hit.category,
    matchTier: tier,
    isNewMenu: tier === "UNMAPPED",
  };
}

async function matchMenus(branchCode: string, lines: FnbPosMenuSlipLine[]): Promise<FnbPosMenuSlipLine[]> {
  if (!branchCode || lines.length === 0) return lines;
  const db = schemaAdmin().schema("fnb");
  const branch = await db.from("branches").select("brand_code").eq("branch_code", branchCode).limit(1);
  const brand = text(asRows(branch.data)[0]?.brand_code);
  if (!brand) return lines;
  const [aliases, menusFirst, items] = await Promise.all([
    db.from("pos_menu_aliases").select("normalized_key,cup_size,menu_id,item_id,pos_cat_code").eq("brand_code", brand).limit(2000),
    db.from("menus").select("id,menu_code,menu_name_th,pos_menu_name,cup_size,temperature,pos_aliases,pos_cat_code,retail_price,linked_item_id,is_active,is_provisional_hidden").eq("brand_code", brand).eq("is_active", true).limit(800),
    db.from("items").select("id,short_code,name_th,item_category").eq("brand_scope", brand).eq("is_active", true).limit(800),
  ]);
  const menus = menusFirst.error
    ? await db.from("menus").select("id,menu_code,menu_name_th,pos_menu_name,cup_size,pos_cat_code,retail_price,linked_item_id,is_active,is_provisional_hidden").eq("brand_code", brand).eq("is_active", true).limit(800)
    : menusFirst;
  const catalog = asRows(menus.data).filter((row) => row.is_provisional_hidden !== true);
  const goods = asRows(items.data);
  const remembered = asRows(aliases.data);
  return lines.map((line) => {
    const key = foldName(line.rawMenuName, false);
    const loose = foldName(line.rawMenuName, true);
    const phone = phoneticFold(line.rawMenuName, false);
    const phoneLoose = phoneticFold(line.rawMenuName, true);
    const size = wantedSize(line);
    const rawFrappe = /ปั่น|สมูทตี้|สมูตตี้|frappe|smoothie/i.test(line.rawMenuName);
    const rawHot = /ร้อน|\bhot\b/i.test(line.rawMenuName);
    const desiredTemp = rawHot ? "HOT" : rawFrappe ? "FRAPPE" : "ICE";
    const lineUnitPrice = line.qtySold > 0 && line.salesAmount > 0 ? Math.round((line.salesAmount / line.qtySold) * 100) / 100 : 0;
    const codes = slipCodeTokens(line.rawMenuName);
    const alias = remembered.find((row) => {
      const saved = foldName(text(row.normalized_key), false);
      const savedLoose = foldName(text(row.normalized_key), true);
      const savedPhone = phoneticFold(text(row.normalized_key), false);
      const savedPhoneLoose = phoneticFold(text(row.normalized_key), true);
      const same = saved === key || savedLoose === loose || savedPhone === phone || savedPhoneLoose === phoneLoose;
      const savedSize = text(row.cup_size).toUpperCase();
      return same && (!savedSize || savedSize === size || savedSize === line.cupSize);
    });
    const byId = (id: string) => catalog.find((row) => text(row.id) === id);
    if (alias) {
      const menu = byId(text(alias.menu_id));
      const item = goods.find((row) => text(row.id) === text(alias.item_id));
      return lineView(line, {
        menuId: text(menu?.id) || null,
        itemId: text(menu?.linked_item_id) || text(item?.id) || null,
        code: text(menu?.menu_code) || text(item?.short_code),
        name: text(menu?.menu_name_th) || text(item?.name_th) || line.rawMenuName,
        size: text(menu?.cup_size) || size,
        category: text(menu?.pos_cat_code) || text(alias.pos_cat_code),
      }, "ALIAS");
    }
    const named = (row: Record<string, unknown>) => {
      const aliasArr = Array.isArray(row.pos_aliases) ? row.pos_aliases.map((a) => text(a)) : [];
      const sources = [text(row.menu_name_th), text(row.pos_menu_name), ...aliasArr].filter(Boolean);
      return sources.some((name) => foldName(name, false) === key || foldName(name, true) === loose || phoneticFold(name, false) === phone || phoneticFold(name, true) === phoneLoose);
    };
    const onlySingle = (row: Record<string, unknown>) => {
      const nameKey = phoneticFold(text(row.menu_name_th), true);
      const sizes = catalog.filter((item) => phoneticFold(text(item.menu_name_th), true) === nameKey).map((item) => text(item.cup_size).toUpperCase()).filter(Boolean);
      return sizes.length > 0 && sizes.every((item) => item === "SINGLE");
    };
    const onlyOneCupSizeInFamily = (row: Record<string, unknown>) => {
      const nameKey = phoneticFold(text(row.menu_name_th), true);
      const sizes = catalog.filter((item) => phoneticFold(text(item.menu_name_th), true) === nameKey).map((item) => text(item.cup_size).toUpperCase()).filter(Boolean);
      return sizes.length > 0 && sizes.every((item) => item === sizes[0]);
    };
    const sizeOk = (row: Record<string, unknown>) => {
      const cup = text(row.cup_size).toUpperCase();
      if (cup === size) return true;
      if (line.cupSize === "" && cup === "SINGLE" && onlySingle(row)) return true;
      return brand === "CHATORN" && (line.cupSize === "" || onlyOneCupSizeInFamily(row));
    };
    const codeRank = (code: string, name: string) => {
      const tokens = recordCodeTokens(code, name);
      const primary = codes.findIndex((token) => tokens.includes(token));
      return primary;
    };
    if (codes.length > 0) {
      const codeMenus = catalog.filter((row) => codeRank(text(row.menu_code), text(row.menu_name_th)) >= 0).sort((left, right) => codeRank(text(left.menu_code), text(left.menu_name_th)) - codeRank(text(right.menu_code), text(right.menu_name_th)));
      const codeMenu = codeMenus[0];
      if (codeMenu) {
        return lineView(line, {
          menuId: text(codeMenu.id),
          itemId: text(codeMenu.linked_item_id) || null,
          code: text(codeMenu.menu_code),
          name: text(codeMenu.menu_name_th),
          size: text(codeMenu.cup_size),
          category: text(codeMenu.pos_cat_code),
        }, "EXACT");
      }
      const codeItems = goods.filter((row) => codeRank(text(row.short_code), text(row.name_th)) >= 0).sort((left, right) => codeRank(text(left.short_code), text(left.name_th)) - codeRank(text(right.short_code), text(right.name_th)));
      const codeItem = codeItems[0];
      if (codeItem) {
        return lineView(line, { menuId: null, itemId: text(codeItem.id), code: text(codeItem.short_code), name: text(codeItem.name_th), size: "SINGLE", category: text(codeItem.item_category) }, "EXACT");
      }
    }
    const exactCandidates = catalog.filter((row) => named(row) && sizeOk(row));
    exactCandidates.sort((left, right) => {
      const scoreOf = (row: Record<string, unknown>) => {
        let score = 0;
        if (text(row.temperature).toUpperCase() === desiredTemp) score += 4;
        if (lineUnitPrice > 0 && Math.abs(num(row.retail_price) - lineUnitPrice) <= 0.5) score += 3;
        if ([text(row.menu_name_th), text(row.pos_menu_name)].filter(Boolean).some((name) => foldName(name, false) === key)) score += 2;
        if (text(row.cup_size).toUpperCase() === size) score += 1;
        return score;
      };
      return scoreOf(right) - scoreOf(left);
    });
    const exact = exactCandidates[0];
    if (exact) {
      return lineView(line, {
        menuId: text(exact.id),
        itemId: text(exact.linked_item_id) || null,
        code: text(exact.menu_code),
        name: text(exact.menu_name_th),
        size: text(exact.cup_size),
        category: text(exact.pos_cat_code),
      }, "EXACT");
    }
    const itemExact = goods.find((row) => {
      const sources = [text(row.name_th), text(row.short_code)].filter(Boolean);
      return sources.some((name) => foldName(name, false) === key || foldName(name, true) === loose || phoneticFold(name, false) === phone || phoneticFold(name, true) === phoneLoose);
    });
    if (itemExact && (size === "SINGLE" || line.cupSize === "")) {
      return lineView(line, { menuId: null, itemId: text(itemExact.id), code: text(itemExact.short_code), name: text(itemExact.name_th), size: "SINGLE", category: text(itemExact.item_category) }, "EXACT");
    }
    let best: { row: Record<string, unknown>; score: number } | null = null;
    for (const row of catalog) {
      const aliasArr = Array.isArray(row.pos_aliases) ? row.pos_aliases.map((a) => text(a)).filter(Boolean) : [];
      const names = [
        foldName(text(row.menu_name_th), true),
        foldName(text(row.pos_menu_name), true),
        phoneticFold(text(row.menu_name_th), true),
        phoneticFold(text(row.pos_menu_name), true),
        ...(brand === "CHATORN" ? aliasArr.flatMap((alias) => [foldName(alias, true), phoneticFold(alias, true)]) : []),
      ].filter(Boolean);
      const base = Math.max(...names.map((name) => Math.max(dice(loose, name), dice(phoneLoose, name))), 0);
      const sizeBonus = text(row.cup_size).toUpperCase() === size ? 0.05 : 0;
      const categoryBonus = line.posCategoryName && foldName(text(row.pos_cat_code), true).includes(foldName(line.posCategoryName, true).slice(0, 4)) ? 0.04 : 0;
      const tempBonus = brand === "CHATORN" ? (text(row.temperature).toUpperCase() === desiredTemp ? 0.04 : -0.02) : 0;
      const priceBonus = brand === "CHATORN" && lineUnitPrice > 0 && Math.abs(num(row.retail_price) - lineUnitPrice) <= 0.5 ? 0.03 : 0;
      const score = Math.min(1, base + sizeBonus + categoryBonus + tempBonus + priceBonus);
      if (!best || score > best.score) best = { row, score };
    }
    if (best && best.score >= 0.72) {
      return lineView(line, {
        menuId: text(best.row.id),
        itemId: text(best.row.linked_item_id) || null,
        code: text(best.row.menu_code),
        name: text(best.row.menu_name_th),
        size: text(best.row.cup_size),
        category: text(best.row.pos_cat_code),
      }, "FUZZY");
    }
    return lineView(line, { menuId: null, itemId: null, code: "", name: "", size: "", category: "" }, "UNMAPPED");
  });
}

async function readSlip(input: { imageUrls: string[]; slipKind: "FINANCIAL_SUMMARY" | "MENU_SALES"; branchCode?: string }): Promise<FnbPosSlipExtract> {
  const blank = emptyExtract(input.slipKind);
  const images = (await Promise.all(input.imageUrls.filter(Boolean).slice(0, 6).map((url) => mediaPartsFromUrl(url)))).flat();
  if (images.length === 0) throw new Error("ไม่พบรูปสลิปที่อ่านได้");
  let menuPrompt = MENU_PROMPT;
  let financialPrompt = FINANCIAL_PROMPT;
  if (input.branchCode) {
    const branch = await schemaAdmin().schema("fnb").from("branches").select("brand_code,pos_system").eq("branch_code", input.branchCode).limit(1);
    const profile = asRows(branch.data)[0];
    if (text(profile?.pos_system) === "WONGNAI_POS" || text(profile?.brand_code) === "CHATORN") {
      menuPrompt = WONGNAI_MENU_PROMPT;
      financialPrompt = WONGNAI_FINANCIAL_PROMPT;
    }
  }
  const generated = await runUnifiedOcrGenerate({
    fastOcr: true,
    timeoutMs: 22_000,
    parts: [{ text: input.slipKind === "MENU_SALES" ? menuPrompt : financialPrompt }, ...images],
  });
  const body = jsonObject(generated.text);
  const slipDate = slipDateOf(body);
  const windowStart = text(body.windowStart);
  const windowDateText = text(body.windowDateText) || windowStart;
  const startSource = windowStart || windowDateText;
  const startHit = startSource.match(/\b(\d{1,2}):(\d{2})/) || windowDateText.match(/\b(\d{1,2}):(\d{2})/);
  const startMinutes = startHit ? Number(startHit[1]) * 60 + Number(startHit[2]) : null;
  const lateStart = startMinutes != null && startMinutes >= 9 * 60 + 30;
  const startPart = windowStart || windowDateText.split(/[-–—]|ถึง/)[0] || windowDateText;
  const endPart = text(body.windowEnd) || windowDateText.split(/[-–—]|ถึง/)[1] || windowDateText;
  const hasMorningToEveningSpan = /\b0?[0-7]:\d{2}|\b08:[0-2]\d/.test(startPart) && /\b1[7-9]:\d{2}|\b2[0-3]:\d{2}/.test(endPart);
  const fullDay = lateStart ? false : (body.isFullDaySlip === true || body.isFullDayCumulative === true || windowDateText.includes("00:00") || hasMorningToEveningSpan);
  if (input.slipKind === "FINANCIAL_SUMMARY") {
    const financial: FnbPosFinancialSlip = {
      windowStart,
      windowEnd: text(body.windowEnd),
      isFullDayCumulative: lateStart ? false : (fullDay || windowStart.startsWith("00:00")),
      orderCount: num(body.orderCount),
      grossSales: num(body.grossSales),
      discountTotal: Math.abs(num(body.discountTotal)),
      promoCouponDiscount: Math.abs(num(body.promoCouponDiscount)),
      deliveryPriceDiffDiscount: Math.abs(num(body.deliveryPriceDiffDiscount)),
      storeManualDiscount: Math.abs(num(body.storeManualDiscount)),
      cashAmount: num(body.cashAmount),
      thaiQrAmount: num(body.thaiQrAmount),
      linemanAmount: num(body.linemanAmount),
      grabfoodAmount: num(body.grabfoodAmount),
      webAppAmount: num(body.webAppAmount),
      freeBillDiscount: Math.abs(num(body.freeBillDiscount)),
      netSalesReported: Math.max(0, num(body.netSalesReported)),
      printTime: text(body.printTime),
    };
    return { ...blank, financial, windowDateText, isFullDaySlip: financial.isFullDayCumulative, slipDate };
  }
  const warning = body.isCategoryOnlyWarning === true;
  const seen = new Set<number>();
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const lines: FnbPosMenuSlipLine[] = warning ? [] : rawLines.flatMap((item, index) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const lineNo = Math.round(num(row.lineNo)) || index + 1;
    if (seen.has(lineNo)) return [];
    seen.add(lineNo);
    const name = stripLineNo(text(row.rawMenuName) || text(row.raw_menu_name));
    if (!name || isSubtotalRow(name)) return [];
    const qty = Math.max(0, Math.round(num(row.qtySold ?? row.qty_sold)));
    if (qty <= 0) return [];
    return [{
      lineNo,
      rawMenuName: name,
      cupSize: cupSizeOf(text(row.cupSize) || text(row.cup_size), name),
      qtySold: qty,
      salesAmount: num(row.salesAmount ?? row.sales_amount),
      posCategoryName: text(row.posCategoryName) || text(row.pos_category_name),
      menuId: null,
      itemId: null,
      linkedItemId: null,
      matchedCode: "",
      matchedName: "",
      matchedSize: "",
      matchedCategoryCode: "",
      matchTier: "UNMAPPED" as const,
      isToppingAddon: row.isToppingAddon === true,
      isNewMenu: true,
    }];
  }).sort((left, right) => (left.lineNo || 0) - (right.lineNo || 0));
  const subtotals = Array.isArray(body.categorySubtotals) ? body.categorySubtotals.flatMap((item) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const categoryName = text(row.categoryName);
    if (!categoryName) return [];
    return [{ categoryName, reportedQty: num(row.reportedQty), reportedAmount: num(row.reportedAmount) }];
  }) : [];
  const matched = await matchMenus(input.branchCode || "", lines);
  const productQty = num(body.productQtyReported) || num(body.totalQtyReported);
  return {
    ...blank,
    lines: matched,
    totalQtyReported: productQty,
    totalAmountReported: num(body.totalAmountReported),
    productQtyReported: productQty,
    toppingQtyReported: num(body.toppingQtyReported),
    categorySubtotals: subtotals,
    windowDateText,
    isFullDaySlip: fullDay,
    isCategoryOnlyWarning: warning,
    slipDate,
  };
}

export async function uploadFnbPosSlipAction(formData: FormData): Promise<FnbActionResult<{ url: string }>> {
  try {
    const branch = text(formData.get("branch_code"));
    const gate = await requireFnbStoreOperationAccess(branch);
    if (!gate.ok) return result({ url: "" }, gate.error);
    const file = formData.get("file");
    if (!(file instanceof File)) return result({ url: "" }, "ไม่พบรูปสลิป");
    const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    const path = `fnb/${asciiBranch(branch)}/pos_${crypto.randomUUID()}.${ext}`;
    const uploaded = await schemaAdmin().storage.from("fnb_operations").upload(path, Buffer.from(await file.arrayBuffer()), {
      contentType: file.type || "image/jpeg",
      upsert: false,
    });
    if (uploaded.error) return result({ url: "" }, uploaded.error.message || "อัปโหลดสลิปไม่สำเร็จ");
    return result({ url: schemaAdmin().storage.from("fnb_operations").getPublicUrl(path).data.publicUrl });
  } catch (error) {
    return caught({ url: "" }, error, "อัปโหลดสลิปไม่สำเร็จ");
  }
}

export async function extractFnbPosSlipOcrAction(input: {
  imageUrls: string[];
  slipKind: "FINANCIAL_SUMMARY" | "MENU_SALES";
  branchCode?: string;
}): Promise<FnbActionResult<FnbPosSlipExtract>> {
  const blank = emptyExtract(input.slipKind);
  try {
    const gate = await requireFnbStoreOperationAccess(input.branchCode);
    if (!gate.ok) return result(blank, gate.error);
    return result(await readSlip(input));
  } catch (error) {
    return caught(blank, error, "อ่านสลิป POS ไม่สำเร็จ");
  }
}

export async function listBranchMenusForSalesAction(branchCode: string): Promise<FnbActionResult<{ id: string; name: string; cupSize: string; pending: boolean }[]>> {
  try {
    const gate = await requireFnbStoreOperationAccess(branchCode);
    if (!gate.ok) return result([], gate.error);
    const branch = await schemaAdmin().schema("fnb").from("branches").select("brand_code").eq("branch_code", branchCode).limit(1);
    const brand = text(asRows(branch.data)[0]?.brand_code);
    if (!brand) return result([]);
    const listed = await schemaAdmin().schema("fnb").from("menus").select("id,menu_name_th,cup_size,is_bom_pending,is_active").eq("brand_code", brand).eq("is_active", true).order("menu_name_th", { ascending: true }).limit(800);
    if (listed.error) return result([]);
    return result(asRows(listed.data).map((row) => ({
      id: text(row.id),
      name: text(row.menu_name_th),
      cupSize: text(row.cup_size) || "R",
      pending: row.is_bom_pending === true,
    })));
  } catch (error) {
    return caught([], error, "อ่านเมนูไม่สำเร็จ");
  }
}

export async function rememberPosSlipAliasAction(input: { brand: string; branchCode: string; slipRawText: string; cupSize: string; posCatCode: string; menuId?: string; itemId?: string; unitPrice?: number }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const slip = input.slipRawText.trim();
    if (slip.length < 2) return result({ ok: false }, "ชื่อบนสลิปสั้นเกินไป");
    const db = schemaAdmin().schema("fnb");
    const key = foldName(slip, false);
    const size = input.cupSize || "";
    const payload = {
      brand_code: input.brand,
      learned_from_branch: input.branchCode || null,
      slip_raw_text: slip,
      normalized_key: key,
      cup_size: size,
      pos_cat_code: input.posCatCode || "",
      target_type: input.itemId && !input.menuId ? "ITEM" : "MENU",
      menu_id: input.menuId || null,
      item_id: input.itemId || null,
      default_unit_price: input.unitPrice ?? null,
      created_by: access.userId,
      updated_at: new Date().toISOString(),
    };
    const existing = await db.from("pos_menu_aliases").select("id").eq("brand_code", input.brand).eq("normalized_key", key).eq("cup_size", size).limit(1);
    if (existing.error) return result({ ok: false }, existing.error.message || "จำชื่อสลิปไม่สำเร็จ");
    const current = asRows(existing.data)[0];
    const saved = current
      ? await db.from("pos_menu_aliases").update(payload).eq("id", text(current.id))
      : await db.from("pos_menu_aliases").insert(payload);
    if (saved.error) return result({ ok: false }, saved.error.message || "จำชื่อสลิปไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "จำชื่อสลิปไม่สำเร็จ");
  }
}

export async function quickCreateMenuFromSlipLineAction(input: { brand: string; branchCode: string; rawMenuName: string; cupSize: string; posCategoryName: string; qtySold: number; salesAmount: number }): Promise<FnbActionResult<{ menuId: string; menuCode: string; menuName: string }>> {
  const blank = { menuId: "", menuCode: "", menuName: "" };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const name = stripLineNo(input.rawMenuName).trim();
    if (name.length < 2) return result(blank, "ชื่อเมนูบนสลิปสั้นเกินไป");
    const db = schemaAdmin().schema("fnb");
    const categories = await db.from("pos_slip_categories").select("pos_cat_code,display_name_th,slip_header_text").eq("brand_code", input.brand).eq("is_active", true).limit(40);
    const category = asRows(categories.data).find((row) => {
      const blob = `${text(row.display_name_th)} ${text(row.slip_header_text)}`;
      return blob.includes(input.posCategoryName) || input.posCategoryName.includes(text(row.display_name_th));
    });
    const size = input.cupSize === "L" || input.cupSize === "16A" || input.cupSize === "SINGLE" || input.cupSize === "R" ? input.cupSize : (pieceCategory(input.posCategoryName, false) ? "SINGLE" : "R");
    const temp = size === "16A" || /ร้อน|สูตรนมพรีเมียม/.test(name) ? "HOT" : (/สมูทตี้|ปั่น|สโนว์บอล/.test(name) ? "FRAPPE" : size === "SINGLE" ? "READY" : "ICE");
    const price = input.qtySold > 0 ? Math.round((input.salesAmount / input.qtySold) * 100) / 100 : 0;
    const paused = await db.from("menus").select("id,menu_code,menu_name_th,pos_menu_name,cup_size").eq("brand_code", input.brand).eq("cup_size", size).eq("is_active", false).limit(400);
    const folded = foldName(name, false);
    const foldedLoose = foldName(name, true);
    const seasonal = asRows(paused.data).find((row) => [text(row.menu_name_th), text(row.pos_menu_name)].filter(Boolean).some((item) => foldName(item, false) === folded || foldName(item, true) === foldedLoose));
    if (seasonal) {
      const reopened = await db.from("menus").update({
        is_active: true,
        is_provisional_hidden: false,
        archive_reason: null,
        archived_at: null,
      }).eq("id", text(seasonal.id));
      if (reopened.error) return result(blank, reopened.error.message || "เปิดเมนูตามฤดูกาลไม่สำเร็จ");
      const menuId = text(seasonal.id);
      const menuCode = text(seasonal.menu_code);
      const menuName = text(seasonal.menu_name_th) || name;
      await rememberPosSlipAliasAction({
        brand: input.brand,
        branchCode: input.branchCode,
        slipRawText: name,
        cupSize: size,
        posCatCode: text(category?.pos_cat_code),
        menuId,
        unitPrice: price,
      });
      return result({ menuId, menuCode, menuName });
    }
    const slug = foldName(name, true).replace(/[^a-z0-9]/g, "").slice(0, 10).toUpperCase() || "SLIP";
    const menuCode = `${input.brand === "CHATORN" ? "CT" : "LC"}-${slug}-${size}-${Date.now().toString().slice(-4)}`.slice(0, 40);
    const menuId = crypto.randomUUID();
    const created = await db.from("menus").insert({
      id: menuId,
      brand_code: input.brand,
      menu_code: menuCode,
      menu_name_th: name,
      pos_menu_name: name,
      cup_size: size,
      temperature: temp,
      retail_price: price,
      pos_cat_code: text(category?.pos_cat_code) || null,
      menu_category: text(category?.display_name_th) || input.posCategoryName || null,
      is_active: true,
      is_bom_pending: true,
      is_auto_discovered: true,
      created_by_name: access.displayActorName,
    });
    if (created.error) return result(blank, created.error.message || "สร้างเมนูจากสลิปไม่สำเร็จ");
    const proposalId = crypto.randomUUID();
    await db.from("store_menu_proposals").insert({
      id: proposalId,
      brand_code: input.brand,
      branch_code: input.branchCode,
      proposal_type: "NEW_MENU",
      target_menu_id: menuId,
      menu_code: menuCode,
      menu_name_th: name,
      pos_cat_code: text(category?.pos_cat_code) || null,
      menu_category: text(category?.display_name_th) || input.posCategoryName || null,
      cup_size: size,
      temperature: temp,
      retail_price: price,
      proposed_bom_json: [],
      change_reason: "สร้างจากบรรทัดสลิป POS ที่ยังไม่มีในสมุดเมนู",
      requested_by_user_id: access.userId,
      requested_by_name: access.displayActorName,
      status: access.ctx.isSuperAdmin ? "PENDING_EXEC" : "PENDING_MANAGER",
    });
    await rememberPosSlipAliasAction({
      brand: input.brand,
      branchCode: input.branchCode,
      slipRawText: name,
      cupSize: size,
      posCatCode: text(category?.pos_cat_code),
      menuId,
      unitPrice: price,
    });
    return result({ menuId, menuCode, menuName: name });
  } catch (error) {
    return caught(blank, error, "สร้างเมนูจากสลิปไม่สำเร็จ");
  }
}

function moneyDiff(left: number, right: number): number {
  return Math.round((left - right) * 100) / 100;
}

function blankAudit(name: string): FnbFullDaySlipAudit {
  return { status: "MISMATCH_FOUND", netSalesDiff: 0, channelDiffs: { cash: 0, qr: 0, lineman: 0, grab: 0, webapp: 0 }, productQtyDiff: 0, menuDiscrepancies: [], auditedByName: name, auditedAt: new Date().toISOString(), note: "" };
}

export async function runFullDaySlipAuditSpotCheckAction(input: { branchCode: string; workDate: string }): Promise<FnbActionResult<FnbFullDaySlipAudit>> {
  const blank = blankAudit("");
  try {
    const ctx = await requireAnyFnbModule(["all_branch_analytics", "tax_accounting_reports", "store_portal"]);
    const allowed = ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbModulePermissions.all_branch_analytics || ctx.fnbModulePermissions.tax_accounting_reports;
    if (!allowed) return result(blank, "เฉพาะผู้บริหารหรือทีมตรวจสอบสุ่มตรวจสลิปรวมทั้งวันได้");
    const db = schemaAdmin().schema("fnb");
    const closings = await db.from("shift_closings").select("id,shift_type,net_sales_inc_vat,cash_pos_amount,qr_amount,lineman_gross_amount,grab_gross_amount,webapp_amount,full_day_pos_slip_urls,full_day_menu_slip_urls").eq("branch_code", input.branchCode).eq("work_date", input.workDate).limit(4);
    const rows = asRows(closings.data);
    const morning = rows.find((row) => text(row.shift_type) === "MORNING");
    const afternoon = rows.find((row) => text(row.shift_type) === "AFTERNOON");
    if (!afternoon) return result(blank, "ยังไม่พบยอดปิดกะบ่ายของวันนี้");
    const posUrls = Array.isArray(afternoon.full_day_pos_slip_urls) ? afternoon.full_day_pos_slip_urls.map((item) => text(item)).filter(Boolean) : [];
    const menuUrls = Array.isArray(afternoon.full_day_menu_slip_urls) ? afternoon.full_day_menu_slip_urls.map((item) => text(item)).filter(Boolean) : [];
    if (posUrls.length === 0 && menuUrls.length === 0) return result(blank, "สาขายังไม่ได้แนบสลิปรวมทั้งวัน");
    const actorName = ctx.displayActorName || "ผู้ตรวจสอบ";
    const sales = await db.from("shift_menu_sales").select("shift_type,raw_menu_name,cup_size,qty_sold,pos_category_name").eq("branch_code", input.branchCode).eq("work_date", input.workDate).limit(2000);
    const posted = asRows(sales.data).filter((row) => text(row.shift_type) === "MORNING" || text(row.shift_type) === "AFTERNOON");
    const financial = posUrls.length > 0 ? await readSlip({ imageUrls: posUrls, slipKind: "FINANCIAL_SUMMARY", branchCode: input.branchCode }) : null;
    const menus = menuUrls.length > 0 ? await readSlip({ imageUrls: menuUrls, slipKind: "MENU_SALES", branchCode: input.branchCode }) : null;
    const slipNet = financial ? num(financial.financial?.cashAmount) + num(financial.financial?.thaiQrAmount) + num(financial.financial?.linemanAmount) + num(financial.financial?.grabfoodAmount) + num(financial.financial?.webAppAmount) : 0;
    const postedNet = num(morning?.net_sales_inc_vat) + num(afternoon.net_sales_inc_vat);
    const channelDiffs = {
      cash: moneyDiff(num(financial?.financial?.cashAmount), num(morning?.cash_pos_amount) + num(afternoon.cash_pos_amount)),
      qr: moneyDiff(num(financial?.financial?.thaiQrAmount), num(morning?.qr_amount) + num(afternoon.qr_amount)),
      lineman: moneyDiff(num(financial?.financial?.linemanAmount), num(morning?.lineman_gross_amount) + num(afternoon.lineman_gross_amount)),
      grab: moneyDiff(num(financial?.financial?.grabfoodAmount), num(morning?.grab_gross_amount) + num(afternoon.grab_gross_amount)),
      webapp: moneyDiff(num(financial?.financial?.webAppAmount), num(morning?.webapp_amount) + num(afternoon.webapp_amount)),
    };
    const postedQty = posted.reduce((sum, row) => sum + num(row.qty_sold), 0);
    const expectedSlipQty = (menus?.lines || []).reduce((sum, line) => sum + line.qtySold, 0) || num(menus?.productQtyReported);
    const productQtyDiff = menus ? Math.round(expectedSlipQty - postedQty) : 0;
    const postedByKey = new Map<string, { name: string; size: string; qty: number }>();
    for (const row of posted) {
      const size = text(row.cup_size) || "R";
      const key = `${foldName(text(row.raw_menu_name), true)}|${size}`;
      const current = postedByKey.get(key) || { name: text(row.raw_menu_name), size, qty: 0 };
      current.qty += num(row.qty_sold);
      postedByKey.set(key, current);
    }
    const slipByKey = new Map<string, { name: string; size: string; qty: number }>();
    for (const line of menus?.lines || []) {
      const size = line.cupSize || wantedSize(line);
      const key = `${foldName(line.rawMenuName, true)}|${size}`;
      const current = slipByKey.get(key) || { name: line.matchedName || line.rawMenuName, size, qty: 0 };
      current.qty += line.qtySold;
      slipByKey.set(key, current);
    }
    const keys = new Set([...postedByKey.keys(), ...slipByKey.keys()]);
    const menuDiscrepancies = [...keys].flatMap((key) => {
      const slip = slipByKey.get(key);
      const postedLine = postedByKey.get(key);
      const diff = (slip?.qty || 0) - (postedLine?.qty || 0);
      if (diff === 0) return [];
      return [{ name: slip?.name || postedLine?.name || key, size: slip?.size || postedLine?.size || "", fullDaySlipQty: slip?.qty || 0, morningPlusAfternoonQty: postedLine?.qty || 0, diff }];
    });
    const netSalesDiff = financial ? moneyDiff(slipNet || num(financial.financial?.grossSales) - num(financial.financial?.discountTotal), postedNet) : 0;
    const channelsClean = !financial || Object.values(channelDiffs).every((value) => Math.abs(value) < 0.5);
    const status = Math.abs(netSalesDiff) < 0.5 && channelsClean && productQtyDiff === 0 && menuDiscrepancies.length === 0 ? "PASSED_EXACT" as const : "MISMATCH_FOUND" as const;
    const audit: FnbFullDaySlipAudit = {
      status,
      netSalesDiff,
      channelDiffs: financial ? channelDiffs : { cash: 0, qr: 0, lineman: 0, grab: 0, webapp: 0 },
      productQtyDiff,
      menuDiscrepancies,
      auditedByName: actorName,
      auditedAt: new Date().toISOString(),
      note: [posUrls.length === 0 ? "ยังไม่มีรูปสลิปสรุปยอดเงินทั้งวัน" : "", menuUrls.length === 0 ? "ยังไม่มีรูปสลิปรายเมนูทั้งวัน" : ""].filter(Boolean).join(" · "),
    };
    const marked = await db.from("shift_closings").update({
      full_day_audit_status: status,
      full_day_audit_result_json: audit,
      full_day_audited_by_user_id: ctx.userId,
      full_day_audited_by_name: actorName,
      full_day_audited_at: audit.auditedAt,
    }).eq("id", text(afternoon.id));
    if (marked.error) return result(audit, marked.error.message || "บันทึกผลสุ่มตรวจไม่สำเร็จ");
    return result(audit);
  } catch (error) {
    return caught(blank, error, "สุ่มตรวจสลิปรวมทั้งวันไม่สำเร็จ");
  }
}

export async function extractWongnaiPosExcelForShiftAction(formData: FormData): Promise<FnbActionResult<{ slipDate: string; detectedBranch: string | null; hasFinancial: boolean; hasTenders: boolean; financial: FnbPosFinancialSlip | null; lines: FnbPosMenuSlipLine[]; productQtyReported: number; toppingQtyReported: number; totalAmountReported: number }>> {
  const blank = { slipDate: "", detectedBranch: null as string | null, hasFinancial: false, hasTenders: false, financial: null as FnbPosFinancialSlip | null, lines: [] as FnbPosMenuSlipLine[], productQtyReported: 0, toppingQtyReported: 0, totalAmountReported: 0 };
  try {
    const branchCode = text(formData.get("branch_code"));
    const gate = await requireFnbStoreOperationAccess(branchCode);
    if (!gate.ok) return result(blank, gate.error);
    const files = formData.getAll("files").filter((item): item is File => item instanceof File).slice(0, 4);
    if (files.length === 0) return result(blank, "ไม่พบไฟล์ Excel/CSV จาก Wongnai POS");
    let slipDate = "";
    let detectedBranch: string | null = null;
    let daily: ReturnType<typeof parseWongnaiPosWorkbook>["financial"] = null;
    let tenders: ReturnType<typeof parseWongnaiPosWorkbook>["financial"] = null;
    const productLines: ReturnType<typeof parseWongnaiPosWorkbook>["productLines"] = [];
    const modifierLines: ReturnType<typeof parseWongnaiPosWorkbook>["productLines"] = [];
    let sawProductSales = false;
    let sawModifierSales = false;
    for (const file of files) {
      const parsed = parseWongnaiPosWorkbook(await file.arrayBuffer(), file.name);
      if (parsed.kind === "UNKNOWN") continue;
      slipDate = slipDate || parsed.workDate;
      detectedBranch = detectedBranch || parsed.branchCode;
      if (parsed.kind === "DAILY_SUMMARY" && parsed.financial) daily = parsed.financial;
      if (parsed.kind === "PAYMENT_SUMMARY" && parsed.financial) tenders = parsed.financial;
      if (parsed.kind === "MODIFIER_SALES") {
        sawModifierSales = true;
        modifierLines.push(...parsed.productLines);
      } else if (parsed.productLines.length > 0) {
        if (parsed.kind === "PRODUCT_SALES") sawProductSales = true;
        productLines.push(...parsed.productLines);
      }
      if (!daily && parsed.financial && parsed.kind !== "PAYMENT_SUMMARY") daily = parsed.financial;
      if (!tenders && parsed.financial && (parsed.financial.cashAmount != null || parsed.financial.qrAmount != null || parsed.financial.linemanAmount != null || parsed.financial.grabAmount != null || parsed.financial.webAppAmount != null)) {
        tenders = parsed.financial;
      }
    }
    const bothSalesFiles = sawProductSales && sawModifierSales;
    for (const row of modifierLines) {
      if (bothSalesFiles && /^(ปั่น|เพิ่มปั่น|เย็น|ร้อน)$/.test(row.rawMenuName.trim())) continue;
      productLines.push(bothSalesFiles ? { ...row, grossAmount: 0, netAmount: 0, isToppingAddon: true } : row);
    }
    const productGross = productLines.reduce((sum, row) => sum + row.grossAmount, 0);
    const productNet = productLines.reduce((sum, row) => sum + row.netAmount, 0);
    const productDiscount = productLines.reduce((sum, row) => sum + row.discountAmount, 0);
    const hasFinancial = Boolean(daily) || productLines.length > 0;
    const hasTenders = Boolean(tenders && (tenders.cashAmount != null || tenders.qrAmount != null || tenders.linemanAmount != null || tenders.grabAmount != null || tenders.webAppAmount != null));
    const financial: FnbPosFinancialSlip | null = hasFinancial ? {
      windowStart: "",
      windowEnd: "",
      isFullDayCumulative: true,
      orderCount: daily?.orderCount || 0,
      grossSales: daily?.grossSales || productGross,
      discountTotal: (daily?.itemDiscount || 0) + (daily?.billDiscount || 0) || productDiscount,
      promoCouponDiscount: daily?.billDiscount || 0,
      deliveryPriceDiffDiscount: 0,
      storeManualDiscount: daily?.itemDiscount || productDiscount,
      cashAmount: tenders?.cashAmount || daily?.cashAmount || 0,
      thaiQrAmount: tenders?.qrAmount || daily?.qrAmount || 0,
      linemanAmount: tenders?.linemanAmount || daily?.linemanAmount || 0,
      grabfoodAmount: tenders?.grabAmount || daily?.grabAmount || 0,
      webAppAmount: tenders?.webAppAmount || daily?.webAppAmount || 0,
      netSalesReported: daily?.netSales || productNet,
    } : null;
    const rawLines: FnbPosMenuSlipLine[] = productLines.map((row) => ({
      lineNo: row.lineNo,
      rawMenuName: row.rawMenuName,
      cupSize: cupSizeOf("", row.rawMenuName),
      qtySold: row.qtySold,
      salesAmount: row.netAmount || row.grossAmount,
      posCategoryName: row.categoryName,
      menuId: null,
      matchedName: row.rawMenuName,
      isToppingAddon: row.isToppingAddon,
      isNewMenu: true,
    }));
    const lines = await matchMenus(branchCode, rawLines);
    const toppingQtyReported = lines.filter((line) => line.isToppingAddon).reduce((sum, line) => sum + line.qtySold, 0);
    const productQtyReported = lines.filter((line) => !line.isToppingAddon).reduce((sum, line) => sum + line.qtySold, 0);
    const totalAmountReported = lines.reduce((sum, line) => sum + line.salesAmount, 0);
    if (!hasFinancial && lines.length === 0) return result(blank, "อ่านไฟล์ Wongnai POS ไม่สำเร็จ");
    return result({ slipDate, detectedBranch, hasFinancial, hasTenders, financial, lines, productQtyReported, toppingQtyReported, totalAmountReported });
  } catch (error) {
    return caught(blank, error, "อ่านไฟล์ Wongnai POS ไม่สำเร็จ");
  }
}
