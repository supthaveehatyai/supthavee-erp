"use server";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { runUnifiedOcrGenerate } from "@/lib/ai/ocr-gateway";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import { stripEnglishParenFromThaiText } from "@/lib/utils/smart-sku-search";
import type {
  BrandColorMemoryEntry,
  ColorFamilyCode,
  ExtractCatalogAiResult,
  ExtractedCatalogColorRow,
} from "@/types/product-matrix";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const COLOR_FAMILIES: ColorFamilyCode[] = [
  "WHITE",
  "BLACK",
  "GREY",
  "NAVY",
  "BLUE",
  "SKY",
  "RED",
  "PINK",
  "ORANGE",
  "YELLOW",
  "GREEN",
  "PURPLE",
  "BROWN",
  "OTHER",
];
const COLOR_FAMILY_TH: Record<ColorFamilyCode, string> = {
  WHITE: "ขาว",
  BLACK: "ดำ",
  GREY: "เทา",
  NAVY: "กรม",
  BLUE: "น้ำเงิน",
  SKY: "ฟ้า",
  RED: "แดง",
  PINK: "ชมพู",
  ORANGE: "ส้ม",
  YELLOW: "เหลือง",
  GREEN: "เขียว",
  PURPLE: "ม่วง",
  BROWN: "น้ำตาล",
  OTHER: "หลากสี/อื่นๆ",
};

type MasterBrandRow = { id: string; brand_code: string; brand_name: string };
type MasterCategoryRow = {
  id: string;
  category_code: string;
  category_name: string;
  parent_id: string | null;
};
type MasterColorRow = {
  id: string;
  color_code: string;
  color_name: string;
  color_family: string | null;
  color_family_th: string | null;
  hex_code: string | null;
  is_system_slot?: boolean | null;
};

function createUntypedAdmin(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY (หรือ NEXT_PUBLIC_SUPABASE_URL)");
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function emptyExtract(error: string): ExtractCatalogAiResult {
  return { ok: false, error, isNumberedColorChart: false, colors: [], sizes: [] };
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeFamily(value: unknown): ColorFamilyCode {
  const code = text(value).toUpperCase();
  return COLOR_FAMILIES.includes(code as ColorFamilyCode) ? (code as ColorFamilyCode) : "OTHER";
}

function familyTh(code: ColorFamilyCode, fallback?: string | null): string {
  const custom = text(fallback);
  return custom || COLOR_FAMILY_TH[code];
}

function normalizeHex(value: unknown): string {
  const raw = text(value).toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(raw)) return raw;
  if (/^[0-9A-F]{6}$/.test(raw)) return `#${raw}`;
  return "#CBD5E1";
}

function padNumberedCode(value: string): string {
  const digits = value.replace(/^#/, "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.slice(-2).padStart(2, "0");
}

function normalizeBrandColorCode(value: string, numbered: boolean): string {
  const raw = text(value).replace(/^#/, "").toUpperCase();
  if (numbered || /^\d{1,2}$/.test(raw)) return padNumberedCode(raw);
  return raw.replace(/\s+/g, "");
}

function hasThai(value: string): boolean {
  return /[\u0E00-\u0E7F]/.test(value);
}

function namesConflict(imageName: string, memoryName: string): boolean {
  const left = imageName.replace(/\s+/g, "");
  const right = memoryName.replace(/\s+/g, "");
  if (!left || !right) return false;
  if (!hasThai(left) || !hasThai(right)) return false;
  return left !== right;
}

function normalizeThaiColorToken(value: string): string {
  return stripEnglishParenFromThaiText(text(value))
    .replace(/^สี\s*/u, "")
    .replace(/[\s\-_./()]+/g, "")
    .toLowerCase();
}

const TWIN_SHADE_GROUPS = [
  ["ครีม", "เบจ", "ทราย", "ไอวอรี่", "ออฟไวท์"],
  ["กรม", "กรมท่า", "น้ำเงิน", "น้ำเงินเข้ม"],
  ["เขียวขี้ม้า", "เขียวเข้ม", "เขียว", "เขียวทหาร"],
];

function twinShadeGroup(value: string): string[] | null {
  const token = normalizeThaiColorToken(value);
  if (!token) return null;
  return TWIN_SHADE_GROUPS.find((group) => group.some((name) => token.includes(name) || name.includes(token))) ?? null;
}

function isTwinShadeName(left: string, right: string): boolean {
  const leftGroup = twinShadeGroup(left);
  const rightGroup = twinShadeGroup(right);
  return Boolean(leftGroup && rightGroup && leftGroup === rightGroup);
}

function skuMasterColorCode(sku: string): string {
  const upper = sku.trim().toUpperCase();
  return upper.length >= 5 ? upper.slice(-5, -2) : "";
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("AI ไม่ได้คืน JSON ของใบ Catalog");
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
}

function mimeForGemini(mimeType: string): string {
  return mimeType === "image/jpg" ? "image/jpeg" : mimeType;
}

function canonicalizeExtractedSizeLabel(label: string): string {
  const raw = text(label).toUpperCase().replace(/\s+/g, "");
  if (raw === "XXL") return "2XL";
  if (raw === "XXXL") return "3XL";
  if (raw === "XXXXL") return "4XL";
  return text(label);
}

function sanitizeExtractedCatalogSizes(
  rows: Array<{ sizeLabel: string; retailPrice: number }>,
): Array<{ sizeLabel: string; retailPrice: number }> {
  const byLabel = new Map<string, { sizeLabel: string; retailPrice: number }>();
  for (const row of rows) {
    const sizeLabel = canonicalizeExtractedSizeLabel(row.sizeLabel);
    if (!sizeLabel) continue;
    const key = sizeLabel.trim().toUpperCase();
    const current = byLabel.get(key);
    if (!current) {
      byLabel.set(key, { sizeLabel, retailPrice: row.retailPrice });
      continue;
    }
    if (current.retailPrice <= 0 && row.retailPrice > 0) {
      byLabel.set(key, { sizeLabel, retailPrice: row.retailPrice });
    }
  }
  return [...byLabel.values()];
}

function matchBrand(
  brands: MasterBrandRow[],
  selectedBrandId: string,
  brandNameHint: string,
): MasterBrandRow | null {
  if (selectedBrandId) {
    const selected = brands.find((row) => row.id === selectedBrandId);
    if (selected) return selected;
  }
  const hint = brandNameHint.trim().toLowerCase();
  if (!hint) return null;
  return (
    brands.find((row) => row.brand_name.trim().toLowerCase() === hint) ??
    brands.find((row) => row.brand_code.trim().toLowerCase() === hint) ??
    brands.find((row) => row.brand_name.trim().toLowerCase().includes(hint)) ??
    brands.find((row) => hint.includes(row.brand_name.trim().toLowerCase())) ??
    null
  );
}

async function loadDictionary(brandId: string): Promise<BrandColorMemoryEntry[]> {
  const supabase = createUntypedAdmin();
  const page = await fetchAllPages<{
    brand_color_code: string | null;
    brand_color_name: string | null;
    sku_mode: string | null;
    master_color_id: string | null;
    color_family: string | null;
    color_family_th: string | null;
    swatch_hex: string | null;
  }>((from, to) =>
    supabase
      .from("brand_color_dictionary")
      .select(
        "brand_color_code, brand_color_name, sku_mode, master_color_id, color_family, color_family_th, swatch_hex",
      )
      .eq("brand_id", brandId)
      .range(from, to),
  );
  if (page.error) throw new Error(page.error.message);
  return page.data.map((row) => {
    const family = normalizeFamily(row.color_family);
    const skuMode = text(row.sku_mode).toUpperCase() === "NUMBERED_SLOT" ? "NUMBERED_SLOT" : "MASTER_3CHAR";
    return {
      brand_color_code: text(row.brand_color_code).toUpperCase(),
      brand_color_name: text(row.brand_color_name) || null,
      sku_mode: skuMode,
      master_color_id: text(row.master_color_id) || null,
      color_family: family,
      color_family_th: familyTh(family, row.color_family_th),
      swatch_hex: text(row.swatch_hex) || null,
    };
  });
}

export async function getBrandColorDictionaryAction(brandId: string): Promise<{
  ok: boolean;
  entries: BrandColorMemoryEntry[];
  error?: string;
}> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { ok: false, entries: [], error: owner.error };
  const id = text(brandId);
  if (!id) return { ok: true, entries: [] };
  try {
    const entries = await loadDictionary(id);
    return { ok: true, entries };
  } catch (err) {
    return {
      ok: false,
      entries: [],
      error: err instanceof Error ? err.message : "โหลดความจำรหัสสีแบรนด์ไม่สำเร็จ",
    };
  }
}

export async function extractProductCatalogAiAction(
  formData: FormData,
): Promise<ExtractCatalogAiResult> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return emptyExtract(owner.error);

  try {
    const files = formData
      .getAll("files")
      .filter((entry): entry is File => entry instanceof File && entry.size > 0);
    if (files.length < 1 || files.length > 3) {
      return emptyExtract("กรุณาแนบรูปใบ Catalog / Color Chart 1–3 ไฟล์");
    }

    const imageParts: { inlineData: { mimeType: string; data: string } }[] = [];
    for (const file of files) {
      const mimeType = (file.type || "").toLowerCase();
      if (!ALLOWED_IMAGE_MIME.has(mimeType)) {
        return emptyExtract(`ประเภทไฟล์ไม่รองรับ (${mimeType || "unknown"}) — ใช้ JPG/PNG/WEBP`);
      }
      if (file.size > MAX_IMAGE_BYTES) {
        return emptyExtract("ไฟล์ใหญ่เกิน 5MB ต่อรูป");
      }
      imageParts.push({
        inlineData: {
          mimeType: mimeForGemini(mimeType),
          data: Buffer.from(await file.arrayBuffer()).toString("base64"),
        },
      });
    }

    const selectedBrandId = text(formData.get("brandId"));
    const selectedModelId = text(formData.get("modelId"));
    const supabase = createUntypedAdmin();
    const [brandsPage, categoriesPage, colorsPage] = await Promise.all([
      fetchAllPages<MasterBrandRow>((from, to) =>
        supabase.from("mst_brands").select("id, brand_code, brand_name").eq("is_active", true).range(from, to),
      ),
      fetchAllPages<MasterCategoryRow>((from, to) =>
        supabase
          .from("mst_categories")
          .select("id, category_code, category_name, parent_id")
          .eq("is_active", true)
          .range(from, to),
      ),
      fetchAllPages<MasterColorRow>((from, to) =>
        supabase
          .from("mst_colors")
          .select("id, color_code, color_name, color_family, color_family_th, hex_code, is_system_slot")
          .eq("is_active", true)
          .range(from, to),
      ),
    ]);
    if (brandsPage.error) return emptyExtract(brandsPage.error.message);
    if (categoriesPage.error) return emptyExtract(categoriesPage.error.message);
    if (colorsPage.error) return emptyExtract(colorsPage.error.message);

    const brands = brandsPage.data;
    const categories = categoriesPage.data.filter((row) => Boolean(row.parent_id));
    const masterColors = colorsPage.data.filter(
      (row) => row.is_system_slot !== true && /^[A-Z]{3}$/.test(text(row.color_code).toUpperCase()),
    );
    const numberedSlots = colorsPage.data.filter(
      (row) => row.is_system_slot === true && /^C\d{2}$/.test(text(row.color_code).toUpperCase()),
    );
    const masterByCode = new Map(
      masterColors.map((row) => [text(row.color_code).toUpperCase(), row] as const),
    );
    const masterById = new Map(masterColors.map((row) => [row.id, row] as const));
    const existingModelMasters: MasterColorRow[] = [];
    if (selectedModelId) {
      const existingPage = await fetchAllPages<{
        sku: string;
        color: string | null;
        color_id: string | null;
        brand_color_code: string | null;
        brand_color_name: string | null;
      }>((from, to) =>
        supabase
          .from("products")
          .select("sku, color, color_id, brand_color_code, brand_color_name")
          .eq("model_id", selectedModelId)
          .range(from, to),
      );
      if (existingPage.error) return emptyExtract(existingPage.error.message);
      const seenMasterIds = new Set<string>();
      for (const product of existingPage.data) {
        const fromId = text(product.color_id) ? masterById.get(text(product.color_id)) ?? null : null;
        const fromSku = masterByCode.get(skuMasterColorCode(product.sku)) ?? null;
        const master = fromId ?? fromSku;
        if (!master || seenMasterIds.has(master.id)) continue;
        seenMasterIds.add(master.id);
        existingModelMasters.push(master);
      }
    }
    const slotByNumber = new Map(
      numberedSlots.map((row) => [text(row.color_code).toUpperCase().slice(1), row] as const),
    );

    const masterCatalogText = masterColors
      .map(
        (row) =>
          `${text(row.color_code).toUpperCase()} ${text(row.color_name)} [${text(row.color_family) || "OTHER"}]`,
      )
      .join("; ");

    const prompt = [
      "อ่านใบ Catalog / Color Chart เสื้อผ้าจากรูป แล้วตอบ JSON เท่านั้น ห้ามมี markdown",
      "{",
      '  "brandNameHint": "",',
      '  "brandModelCode": "",',
      '  "suggestedModelCode6": "",',
      '  "productTitle": "",',
      '  "categoryCodeHint": "",',
      '  "genderHint": "",',
      '  "fabricSpec": "",',
      '  "webTitle": "",',
      '  "webDescription": "",',
      '  "isNumberedColorChart": false,',
      '  "colors": [{ "brandColorCode": "", "brandColorName": "", "colorFamily": "OTHER", "suggestedMasterColorCode": "", "swatchHex": "#000000", "isCloseShadeWarning": false }],',
      '  "sizes": [{ "sizeLabel": "", "retailPrice": 0 }]',
      "}",
      "กติกา:",
      "- ถ้าสีบนภาพมีตัวเลขกำกับเรียงเป็นเบอร์ เช่น 01 ครีม .. 68 บริค หรือ #03 ทราย .. #65 เบจ ให้ตั้ง isNumberedColorChart = true ตัดเครื่องหมาย # ออก ให้ brandColorCode เป็นเลข 2 หลัก 01-99 และระบุ colorFamily จาก 14 ตระกูล WHITE BLACK GREY NAVY BLUE SKY RED PINK ORANGE YELLOW GREEN PURPLE BROWN OTHER พร้อม swatchHex #RRGGBB ตามสีเสื้อจริงบนภาพ",
      "- ถ้าสีบนภาพใช้รหัสตัวอักษรหรือผสม เช่น AA CC RO Y2 YY MN LMG OO หรือชื่อสีทั่วไป ให้ตั้ง isNumberedColorChart = false เลือก suggestedMasterColorCode จากรายการแม่สีมาตรฐานด้านล่าง ห้ามใช้ suggestedMasterColorCode ซ้ำกันในรุ่นเดียวกันเด็ดขาด หากมีคู่สีที่เฉดใกล้กันมากในโทนเดียวกัน เช่น Y2 กับ YY, E2 กับ EE, RO กับ RR, V1 กับ VV ให้ตั้ง isCloseShadeWarning = true ทั้งคู่",
      "- กติกาการอ่านไซส์ (สำคัญมาก): หากบนภาพมีตารางสัดส่วนเสื้อ (เช่น ตาราง SIZE / รอบอก CHEST / ความยาว LENGTH) ต้องดึงเฉพาะไซส์ที่มีคอลัมน์ระบุอยู่ในตารางสัดส่วนจริงเท่านั้น ห้ามเดาหรือเติมไซส์คั่นกลางที่ไม่มีในตารางขึ้นมาเองเด็ดขาด! ตัวอย่างเช่น หัวป้ายเขียนว่า SIZE S-5L หรือ XXL-5L ราคา 155.- แต่ในตารางรอบอกมีเฉพาะคอลัมน์ S, M, L, XL, XXL, 3L, 5L (ไม่มีคอลัมน์ 4L) ให้ส่งกลับเฉพาะ S, M, L, XL, 2XL, 3L, 5L เท่านั้น ห้ามสร้าง 4L เด็ดขาด (เฉพาะกรณีที่บนภาพไม่มีตารางสัดส่วนเลย มีแต่ข้อความช่วงไซส์ล้วนๆ จึงค่อยแตกไซส์มาตรฐานในช่วงนั้น)",
      "- กติกาชื่อไซส์และราคา: หากตารางพิมพ์ XXL ให้แปลงเป็น 2XL (และ XXXL เป็น 3XL) เพื่อให้ตรงรหัสมาตรฐาน แต่ถ้าตารางพิมพ์ตระกูล L เช่น 2L, 3L, 5L, 7L ให้คงเป็น 2L, 3L, 5L, 7L ตามตารางจริง และให้นำราคาขายปลีกตามช่วงไซส์ (เช่น ปกติ 145.- และ XXL-5L ราคา 155.-) ไปผูกใส่ retailPrice ของแต่ละไซส์ที่มีอยู่ในตารางจริงให้ครบทุกไซส์ ห้ามปล่อย retailPrice เป็น 0 หากบนภาพมีราคาแจ้งไว้",
      "- suggestedModelCode6 ต้องยาว 6 ตัวอักษรถ้าเดาได้",
      "- brandColorName ต้องเป็นชื่อสีภาษาไทยล้วนเท่านั้น ห้ามใส่วงเล็บคำแปลภาษาอังกฤษต่อท้าย เช่น ให้ใช้ \"เลือดหมู\" ห้ามใช้ \"เลือดหมู (Maroon)\"",
      `แม่สีมาตรฐาน: ${masterCatalogText}`,
      existingModelMasters.length > 0
        ? `- รุ่นสินค้านี้มีแม่สีที่ใช้งานอยู่ในระบบแล้ว ได้แก่: ${existingModelMasters.map((m) => `${text(m.color_code).toUpperCase()} ${text(m.color_name)}`).join(", ")} — หากสีเสื้อบนภาพตรงหรือเป็นเฉดใกล้เคียงกับสีเดิมที่มีอยู่แล้วในรุ่นนี้ (เช่น ครีม vs เบจ, กรม vs น้ำเงิน, เขียวขี้ม้า vs เขียวเข้ม) ให้เลือกใช้ suggestedMasterColorCode ตัวเดิมที่มีอยู่ในรุ่นนี้ก่อนเสมอ ห้ามเปลี่ยนไปใช้รหัสแม่สีตัวใหม่ซ้ำโทนเดิม`
        : "",
    ].filter(Boolean).join("\n");

    const generated = await runUnifiedOcrGenerate({
      fastOcr: true,
      timeoutMs: 42_000,
      parts: [{ text: prompt }, ...imageParts],
    });
    const parsed = parseJsonObject(generated.text || "");
    const isNumberedColorChart = parsed.isNumberedColorChart === true;
    const brandNameHint = text(parsed.brandNameHint);
    const matchedBrand = matchBrand(brands, selectedBrandId, brandNameHint);
    const categoryCodeHint = text(parsed.categoryCodeHint).toUpperCase();
    const categoryHint =
      categories.find((row) => text(row.category_code).toUpperCase() === categoryCodeHint) ??
      categories.find((row) => text(row.category_name) === text(parsed.categoryCodeHint)) ??
      null;

    const rawColors = Array.isArray(parsed.colors) ? parsed.colors : [];
    const colors: ExtractedCatalogColorRow[] = rawColors
      .map((entry) => {
        const row = asRecord(entry) ?? {};
        const brandColorCode = normalizeBrandColorCode(text(row.brandColorCode), isNumberedColorChart);
        const family = normalizeFamily(row.colorFamily);
        const suggestedCode = text(row.suggestedMasterColorCode).toUpperCase();
        const master = suggestedCode ? masterByCode.get(suggestedCode) ?? null : null;
        const slotNumber = isNumberedColorChart ? padNumberedCode(brandColorCode) : "";
        const slot = slotNumber ? slotByNumber.get(slotNumber) ?? null : null;
        return {
          brandColorCode,
          brandColorName: stripEnglishParenFromThaiText(text(row.brandColorName)),
          colorFamily: family,
          colorFamilyTh: familyTh(family),
          swatchHex: normalizeHex(row.swatchHex),
          suggestedMasterColorId: master?.id ?? null,
          suggestedMasterColorCode: master ? text(master.color_code).toUpperCase() : suggestedCode || null,
          numberedSlotId: slot?.id ?? null,
          numberedSlotCode: slot ? text(slot.color_code).toUpperCase() : slotNumber ? `C${slotNumber}` : null,
          isCloseShadeWarning: row.isCloseShadeWarning === true,
          memoryStatus: "NONE" as const,
          memoryNote: "",
        };
      })
      .filter((row) => row.brandColorCode || row.brandColorName);

    if (matchedBrand) {
      const memory = await loadDictionary(matchedBrand.id);
      const memoryByCode = new Map(
        memory.map((entry) => [
          normalizeBrandColorCode(entry.brand_color_code, entry.sku_mode === "NUMBERED_SLOT"),
          entry,
        ]),
      );
      for (const row of colors) {
        const mem = memoryByCode.get(normalizeBrandColorCode(row.brandColorCode, isNumberedColorChart));
        if (!mem) continue;
        const imageName = row.brandColorName;
        const memoryName = stripEnglishParenFromThaiText(text(mem.brand_color_name));
        if (namesConflict(imageName, memoryName)) {
          row.memoryStatus = "CONFLICT";
          row.memoryNote = `ชื่อบนใบนี้ต่างจากรุ่นอื่นของแบรนด์ (ความจำเดิม: "${memoryName}")`;
          continue;
        }
        if (!row.brandColorName && memoryName) row.brandColorName = memoryName;
        if (mem.master_color_id) {
          const master = masterColors.find((item) => item.id === mem.master_color_id);
          if (master) {
            row.suggestedMasterColorId = master.id;
            row.suggestedMasterColorCode = text(master.color_code).toUpperCase();
          }
        }
        row.colorFamily = mem.color_family;
        row.colorFamilyTh = mem.color_family_th;
        if (mem.swatch_hex) row.swatchHex = normalizeHex(mem.swatch_hex);
        row.memoryStatus = "MATCHED";
        row.memoryNote = "จำจากมาตรฐานแบรนด์";
      }
    }

    if (!isNumberedColorChart) {
      const usedByName = new Set<string>();
      for (const row of colors) {
        const key = normalizeThaiColorToken(row.brandColorName);
        if (!key) continue;
        const namedMatch =
          existingModelMasters.find(
            (master) =>
              normalizeThaiColorToken(master.color_name) === key && !usedByName.has(master.id),
          ) ??
          masterColors.find(
            (master) =>
              normalizeThaiColorToken(master.color_name) === key && !usedByName.has(master.id),
          ) ??
          null;
        if (!namedMatch) continue;
        row.suggestedMasterColorId = namedMatch.id;
        row.suggestedMasterColorCode = text(namedMatch.color_code).toUpperCase();
        usedByName.add(namedMatch.id);
      }

      const claimedExisting = new Set(
        colors
          .map((row) => row.suggestedMasterColorId)
          .filter((id): id is string => Boolean(id) && existingModelMasters.some((master) => master.id === id)),
      );
      for (const row of colors) {
        const unmatchedExisting = existingModelMasters.filter((master) => !claimedExisting.has(master.id));
        if (unmatchedExisting.length === 0) break;
        const suggested = row.suggestedMasterColorId
          ? masterById.get(row.suggestedMasterColorId) ?? masterByCode.get(text(row.suggestedMasterColorCode).toUpperCase()) ?? null
          : null;
        if (suggested && existingModelMasters.some((master) => master.id === suggested.id)) continue;
        const printedName = normalizeThaiColorToken(row.brandColorName);
        const explicitSuggestedName =
          Boolean(printedName) &&
          Boolean(suggested) &&
          (printedName === normalizeThaiColorToken(suggested?.color_name ?? "") ||
            /เบจ|ทราย/.test(printedName));
        if (explicitSuggestedName) continue;
        const twinExisting =
          unmatchedExisting.find((master) =>
            suggested
              ? isTwinShadeName(master.color_name, suggested.color_name) ||
                isTwinShadeName(master.color_name, row.brandColorName)
              : !printedName,
          ) ??
          (!printedName ? unmatchedExisting[0] : null);
        if (!twinExisting) continue;
        if (
          printedName &&
          suggested &&
          !isTwinShadeName(twinExisting.color_name, suggested.color_name) &&
          !isTwinShadeName(twinExisting.color_name, row.brandColorName)
        ) {
          continue;
        }
        row.suggestedMasterColorId = twinExisting.id;
        row.suggestedMasterColorCode = text(twinExisting.color_code).toUpperCase();
        row.memoryNote = "ยึดแม่สีเดิมของรุ่นนี้เพื่อป้องกัน SKU ซ้ำ";
        claimedExisting.add(twinExisting.id);
      }
    }

    if (!isNumberedColorChart) {
      const used = new Set<string>();
      for (const row of colors) {
        const currentId = row.suggestedMasterColorId;
        if (currentId && !used.has(currentId)) {
          used.add(currentId);
          continue;
        }
        const replacement = masterColors.find(
          (item) =>
            !used.has(item.id) &&
            normalizeFamily(item.color_family) === row.colorFamily,
        ) ?? masterColors.find((item) => !used.has(item.id));
        if (replacement) {
          row.suggestedMasterColorId = replacement.id;
          row.suggestedMasterColorCode = text(replacement.color_code).toUpperCase();
          row.isCloseShadeWarning = true;
          used.add(replacement.id);
        }
      }
    }

    const sizes = sanitizeExtractedCatalogSizes(
      (Array.isArray(parsed.sizes) ? parsed.sizes : [])
        .map((entry) => {
          const row = asRecord(entry) ?? {};
          const retailPrice = Number(row.retailPrice);
          return {
            sizeLabel: text(row.sizeLabel),
            retailPrice: Number.isFinite(retailPrice) ? retailPrice : 0,
          };
        })
        .filter((row) => row.sizeLabel),
    );

    const suggestedModelCode6 = text(parsed.suggestedModelCode6)
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, "")
      .slice(0, 6);

    return {
      ok: true,
      matchedBrandId: matchedBrand?.id ?? null,
      brandNameHint,
      brandModelCode: text(parsed.brandModelCode),
      suggestedModelCode6,
      productTitle: text(parsed.productTitle),
      categoryIdHint: categoryHint?.id ?? null,
      genderHint: text(parsed.genderHint),
      fabricSpec: text(parsed.fabricSpec),
      webTitle: text(parsed.webTitle),
      webDescription: text(parsed.webDescription),
      isNumberedColorChart,
      colors,
      sizes,
    };
  } catch (err) {
    return emptyExtract(err instanceof Error ? err.message : "สแกนใบ Catalog ไม่สำเร็จ");
  }
}
