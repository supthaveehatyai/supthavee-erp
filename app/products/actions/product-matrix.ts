"use server";

import { createSupabaseServerClient } from "@/lib/supabase-server";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import { revalidatePath } from "next/cache";
import {
  isValidModelCode,
  MODEL_CODE_LENGTH,
  normalizeSkuPart,
  SERVICE_SKU_BRAND_CODE,
  SIZE_CODE_SKU_REGEX,
} from "@/app/products/product-sku";
import {
  parseProductModelIdentity,
  SIZE_CODE_ERROR_MESSAGE,
  updateProductModelSchema,
  zodFirstError,
} from "@/app/products/zod-schemas";
import { stripEnglishParenFromThaiText } from "@/lib/utils/smart-sku-search";
import type { GetProductModelPreviewResult } from "@/types/product-preview";
import type {
  ExistingProductModel,
  GenerateSkuRow,
  GenerateSkusInput,
  GenerateSkusResult,
  LoadableProductModel,
  SaveDraftModelInput,
  SaveDraftModelResult,
  TaxType,
  UpdateProductModelResult,
  UpdateProductModelSizePrice,
  UploadProductModelImageResult,
} from "@/types/product-matrix";

function roundBill(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function normalizeColorKey(value: string): string {
  return stripEnglishParenFromThaiText(String(value ?? "").trim())
    .replace(/^สี\s*/u, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function skuMasterColorCode(sku: string): string {
  const upper = String(sku ?? "").trim().toUpperCase();
  return upper.length >= 5 ? upper.slice(-5, -2) : "";
}

/** ช่องกรอกของ INC_VAT คือราคาตามบิลรวม VAT — ถอด 7% ครั้งเดียวลง cost_price */
function persistEnteredCost(enteredBillPrice: number, taxType: TaxType) {
  const entered = roundBill(enteredBillPrice);
  if (taxType === "INC_VAT") {
    return {
      cost_price: Math.round((entered / 1.07) * 100) / 100,
      last_invoice_unit_price: entered,
      last_invoice_vat_mode: "INC_VAT",
      is_inc_vat_cost_normalized: true,
    };
  }
  return {
    cost_price: entered,
    last_invoice_unit_price: entered,
    last_invoice_vat_mode: taxType === "EXC_VAT" ? "EXC_VAT" : "NONE",
    is_inc_vat_cost_normalized: false,
  };
}

function normalizeTaxType(value: string): TaxType {
  const raw = value.toUpperCase();
  if (raw.includes("EXC")) return "EXC_VAT";
  if (raw.includes("NON")) return "NON_VAT";
  return "INC_VAT";
}

function parseSizePricingConfig(raw?: string): unknown {
  try {
    return JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
}

/** UUID FK: never send "" / undefined to Postgres. */
function toNullableUuid(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

function validateStep1(input: SaveDraftModelInput): string | null {
  const identity = parseProductModelIdentity({
    vendorId: input.vendorId,
    brandId: input.brandId,
    categoryId: input.categoryId,
    modelCode: input.modelCode,
    name: input.name,
    shortName: input.shortName,
    gender: input.gender,
    taxType: input.taxType,
    imageUrl: input.imageUrl ?? null,
    isService: input.isService,
    isRawMaterial: input.isRawMaterial,
    isManufactured: input.isManufactured,
    baseUomId: input.baseUomId,
    purchasingUomId: input.purchasingUomId,
    uomConversionFactor: input.uomConversionFactor,
  });
  if (!identity.ok) return identity.error;
  if (!isValidModelCode(identity.data.model_code)) {
    return `รหัสรุ่น (model_code) ต้องมีความยาว ${MODEL_CODE_LENGTH} ตัวอักษรพอดี`;
  }
  return null;
}

function buildDraftPayload(input: SaveDraftModelInput) {
  const modelCode = input.modelCode.trim().toUpperCase();
  const shortName =
    input.shortName?.trim() || `${input.name.trim()}`.slice(0, 100);
  const isService = Boolean(input.isService);
  const isRawMaterial = Boolean(input.isRawMaterial);
  const isManufactured = Boolean(input.isManufactured);
  const needsPurchaseUom = isRawMaterial || isManufactured;
  const conversionRaw = Number(input.uomConversionFactor ?? 1);
  const uomConversionFactor =
    needsPurchaseUom && Number.isFinite(conversionRaw) && conversionRaw > 0
      ? Math.round(conversionRaw * 10000) / 10000
      : 1;

  return {
    vendor_id:
      isService || isManufactured ? null : toNullableUuid(input.vendorId),
    brand_id: isService ? null : toNullableUuid(input.brandId),
    category_id: input.categoryId,
    model_code: modelCode,
    name: input.name.trim(),
    short_name: shortName,
    gender: input.gender.trim(),
    tax_type: normalizeTaxType(input.taxType),
    status: "DRAFT" as const,
    size_pricing_config: parseSizePricingConfig(input.sizePricingConfig),
    image_url: input.imageUrl?.trim().split("?")[0] || null,
    is_service: isService,
    is_raw_material: isRawMaterial,
    is_manufactured: isManufactured,
    base_uom_id: toNullableUuid(input.baseUomId ?? ""),
    purchasing_uom_id: needsPurchaseUom
      ? toNullableUuid(input.purchasingUomId ?? "")
      : null,
    uom_conversion_factor: uomConversionFactor,
    brand_model_code: input.brandModelCode?.trim() || null,
    internal_search_keywords: input.internalSearchKeywords?.trim() || null,
    web_title: input.webTitle?.trim() || null,
    web_slug: normalizeWebSlug(input.webSlug),
    web_description: input.webDescription?.trim() || null,
    fabric_spec: input.fabricSpec?.trim() || null,
    is_published_on_web: Boolean(input.isPublishedOnWeb),
  };
}

function normalizeWebSlug(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return null;
  return raw.replace(/[^a-z0-9ก-๙]+/g, "-").replace(/^-+|-+$/g, "") || null;
}

const EXISTING_MODEL_SELECT =
  "id, model_code, name, short_name, gender, tax_type, status, vendor_id, brand_id, category_id, size_pricing_config, image_url, is_service, is_raw_material, is_manufactured, base_uom_id, purchasing_uom_id, uom_conversion_factor, brand_model_code, internal_search_keywords, web_title, web_slug, web_description, fabric_spec, is_published_on_web";

const PRODUCT_ASSETS_BUCKET = "product_assets";
const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_PRODUCT_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/**
 * อัปโหลดรูปสินค้าเข้า Storage `product_assets` (Service Role).
 * คืน Public URL ให้ Client เก็บใน form state `image_url`
 */
export async function uploadProductModelImage(
  formData: FormData,
): Promise<UploadProductModelImageResult> {
  try {
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { ok: false, error: "ไม่พบไฟล์รูปสำหรับอัปโหลด" };
    }

    const mimeType = (file.type || "").toLowerCase();
    if (!ALLOWED_PRODUCT_IMAGE_MIME.has(mimeType)) {
      return {
        ok: false,
        error: `ประเภทไฟล์ไม่รองรับ (${mimeType || "unknown"}) — ใช้ JPG/PNG/WEBP/GIF`,
      };
    }

    if (file.size > MAX_PRODUCT_IMAGE_BYTES) {
      return { ok: false, error: "ไฟล์ใหญ่เกิน 5MB" };
    }

    const ext =
      mimeType === "image/png"
        ? ".png"
        : mimeType === "image/webp"
          ? ".webp"
          : mimeType === "image/gif"
            ? ".gif"
            : ".jpg";

    const rawCode = String(formData.get("modelCode") ?? "")
      .trim()
      .toUpperCase()
      .replace(/[^\w.-]+/g, "_")
      .slice(0, 32);
    const folder = rawCode || "draft";
    const objectPath = `models/${folder}/${crypto.randomUUID()}${ext}`;

    const supabase = createSupabaseServerClient();
    const buffer = Buffer.from(await file.arrayBuffer());

    const { error: uploadError } = await supabase.storage
      .from(PRODUCT_ASSETS_BUCKET)
      .upload(objectPath, buffer, {
        contentType: mimeType,
        upsert: false,
      });

    if (uploadError) {
      return {
        ok: false,
        error: uploadError.message ?? "อัปโหลดรูปสินค้าขึ้น Storage ไม่สำเร็จ",
      };
    }

    const { data: publicData } = supabase.storage
      .from(PRODUCT_ASSETS_BUCKET)
      .getPublicUrl(objectPath);

    const url = publicData?.publicUrl?.trim();
    if (!url) {
      return {
        ok: false,
        error: "อัปโหลดสำเร็จ แต่สร้าง Public URL ไม่ได้",
      };
    }

    return { ok: true, url, path: objectPath };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "อัปโหลดรูปสินค้าไม่สำเร็จ";
    return { ok: false, error: message };
  }
}

/**
 * Pre-check: find an existing product_models row by model_code.
 */
export async function findProductModelByCode(
  modelCode: string,
): Promise<{ ok: boolean; existing: ExistingProductModel | null; error?: string }> {
  const code = modelCode.trim().toUpperCase();
  if (!code) {
    return { ok: false, existing: null, error: "model_code ห้ามว่าง" };
  }

  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase
    .from("product_models")
    .select(EXISTING_MODEL_SELECT)
    .eq("model_code", code)
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      existing: null,
      error:
        error.code === "42P01"
          ? "ยังไม่มีตาราง product_models — รัน sql/product_models.sql ก่อน"
          : error.message,
    };
  }

  return {
    ok: true,
    existing: (data as ExistingProductModel | null) ?? null,
  };
}

export async function getProductModelById(
  modelId: string,
): Promise<{
  ok: boolean;
  existing: ExistingProductModel | null;
  error?: string;
}> {
  const id = modelId?.trim() ?? "";
  if (!id) {
    return { ok: false, existing: null, error: "ไม่พบรหัสรุ่นสินค้า" };
  }

  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase
    .from("product_models")
    .select(EXISTING_MODEL_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      existing: null,
      error:
        error.code === "42P01"
          ? "ยังไม่มีตาราง product_models — รัน sql/product_models.sql ก่อน"
          : error.message,
    };
  }

  return {
    ok: true,
    existing: (data as ExistingProductModel | null) ?? null,
  };
}

/**
 * Load models for Matrix combobox — DRAFT and ACTIVE only.
 */
export async function listLoadableProductModels(): Promise<{
  ok: boolean;
  models: LoadableProductModel[];
  error?: string;
}> {
  const supabase = createSupabaseServerClient();
  const page = await fetchAllPages((from, to) =>
    supabase
      .from("product_models")
      .select(
        `
      ${EXISTING_MODEL_SELECT},
      brand:mst_brands(brand_code, brand_name),
      category:mst_categories(category_code, category_name)
    `,
      )
      .in("status", ["DRAFT", "ACTIVE"])
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  );

  if (page.error) {
    return {
      ok: false,
      models: [],
      error:
        page.error.code === "42P01"
          ? "ยังไม่มีตาราง product_models — รัน sql/product_models.sql ก่อน"
          : page.error.message,
    };
  }

  const models: LoadableProductModel[] = page.data.map((row) => {
    const record = row as ExistingProductModel & {
      brand?:
        | { brand_code?: string; brand_name?: string }
        | { brand_code?: string; brand_name?: string }[]
        | null;
      category?:
        | { category_code?: string; category_name?: string }
        | { category_code?: string; category_name?: string }[]
        | null;
    };
    const brand = Array.isArray(record.brand) ? record.brand[0] : record.brand;
    const category = Array.isArray(record.category)
      ? record.category[0]
      : record.category;

    return {
      id: record.id,
      model_code: record.model_code,
      name: record.name,
      short_name: record.short_name,
      gender: record.gender,
      tax_type: record.tax_type,
      status: record.status,
      vendor_id: record.vendor_id,
      brand_id: record.brand_id,
      category_id: record.category_id,
      size_pricing_config: record.size_pricing_config,
      image_url: record.image_url ?? null,
      is_service: record.is_service === true,
      is_raw_material: record.is_raw_material === true,
      is_manufactured: record.is_manufactured === true,
      base_uom_id: record.base_uom_id ?? null,
      purchasing_uom_id: record.purchasing_uom_id ?? null,
      uom_conversion_factor:
        record.uom_conversion_factor == null
          ? null
          : Number(record.uom_conversion_factor),
      brand_model_code: record.brand_model_code ?? null,
      internal_search_keywords: record.internal_search_keywords ?? null,
      web_title: record.web_title ?? null,
      web_slug: record.web_slug ?? null,
      web_description: record.web_description ?? null,
      fabric_spec: record.fabric_spec ?? null,
      is_published_on_web: record.is_published_on_web === true,
      brand_code: brand?.brand_code ?? null,
      brand_name: brand?.brand_name ?? null,
      category_code: category?.category_code ?? null,
      category_name: category?.category_name ?? null,
    };
  });

  return { ok: true, models };
}

/**
 * Phase 1 Branch 1 — insert a new DRAFT model (no conflict).
 */
export async function insertDraftProductModel(
  input: SaveDraftModelInput,
): Promise<SaveDraftModelResult> {
  const validationError = validateStep1(input);
  if (validationError) {
    return { ok: false, error: validationError };
  }

  const supabase = createSupabaseServerClient();
  const payload = buildDraftPayload(input);

  const { data, error } = await supabase
    .from("product_models")
    .insert(payload)
    .select("id")
    .single();

  if (error || !data) {
    return {
      ok: false,
      error:
        error?.code === "42P01"
          ? "ยังไม่มีตาราง product_models — รัน sql/product_models.sql ก่อน"
          : error?.code === "23505"
            ? "มีโมเดลนี้อยู่ในระบบแล้ว"
            : (error?.message ?? "บันทึกโครงร่างสินค้าไม่สำเร็จ"),
    };
  }

  return { ok: true, modelId: data.id as string, overwritten: false };
}

/**
 * Phase 1 Branch 2 — overwrite existing row by model_code after user confirms.
 */
export async function overwriteDraftProductModel(
  input: SaveDraftModelInput,
): Promise<SaveDraftModelResult> {
  const validationError = validateStep1(input);
  if (validationError) {
    return { ok: false, error: validationError };
  }

  const supabase = createSupabaseServerClient();
  const payload = buildDraftPayload(input);

  const { data, error } = await supabase
    .from("product_models")
    .update(payload)
    .eq("model_code", payload.model_code)
    .select("id")
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      error:
        error.code === "42P01"
          ? "ยังไม่มีตาราง product_models — รัน sql/product_models.sql ก่อน"
          : error.message,
    };
  }

  if (!data) {
    return {
      ok: false,
      error: "ไม่พบโมเดลที่ต้องการบันทึกทับ",
    };
  }

  return { ok: true, modelId: data.id as string, overwritten: true };
}

/**
 * @deprecated Prefer find + insert / overwrite. Kept for callers that only insert.
 */
export async function saveDraftProductModel(
  input: SaveDraftModelInput,
): Promise<SaveDraftModelResult> {
  return insertDraftProductModel(input);
}

/**
 * Phase 2 — Upsert generated SKUs (ignore existing sku), link via model_id.
 * Keeps / sets product_models.status = ACTIVE after success.
 */
export async function generateSkusFromModel(
  input: GenerateSkusInput,
): Promise<GenerateSkusResult> {
  const validationError = validateStep1(input.model);
  if (validationError) {
    return { ok: false, error: validationError };
  }

  const isService = Boolean(input.model.isService);
  const isManufactured = Boolean(input.model.isManufactured);
  if (!isService && !isManufactured) {
    if (!input.vendorId) {
      return { ok: false, error: "กรุณาเลือกผู้จำหน่าย" };
    }
    if (input.vendorId !== input.model.vendorId) {
      return {
        ok: false,
        error: "vendor_id ของฟอร์มกับโมเดลไม่ตรงกัน — ต้องระบุ Vendor บังคับ",
      };
    }
  }

  if (!input.skus.length) {
    return { ok: false, error: "ไม่มี SKU ที่จะสร้าง" };
  }

  const skuList = input.skus.map((row) => row.sku);
  if (new Set(skuList).size !== skuList.length) {
    return { ok: false, error: "พบ SKU ซ้ำกันเองใน Matrix" };
  }

  // Fixed-2 trailing size segment — SKU must end with exactly 2 A–Z/0–9 chars.
  const invalidFixed2 = input.skus.find(
    (row) => !SIZE_CODE_SKU_REGEX.test(String(row.sku).slice(-2)),
  );
  if (invalidFixed2) {
    return {
      ok: false,
      error: `${SIZE_CODE_ERROR_MESSAGE} (SKU: ${invalidFixed2.sku})`,
    };
  }

  const supabase = createSupabaseServerClient();
  const modelPayload = buildDraftPayload(input.model);
  const activePayload = {
    ...modelPayload,
    status: "ACTIVE" as const,
  };

  // Ensure / promote parent model → ACTIVE
  let modelId = input.modelId ?? null;

  if (modelId) {
    const { error: updateError } = await supabase
      .from("product_models")
      .update(activePayload)
      .eq("id", modelId);

    if (updateError) {
      return { ok: false, error: updateError.message };
    }
  } else {
    const { data: modelRow, error: modelError } = await supabase
      .from("product_models")
      .insert(activePayload)
      .select("id")
      .single();

    if (modelError || !modelRow) {
      return {
        ok: false,
        error: modelError?.message ?? "สร้างโมเดลหลักไม่สำเร็จ",
      };
    }
    modelId = modelRow.id as string;
  }

  const allowOverwriteExistingColorLabels =
    (input as { allowOverwriteExistingColorLabels?: boolean }).allowOverwriteExistingColorLabels === true;

  // Which SKUs already exist? (for skipped count + safe color-alias enrichment)
  const { data: existingRows, error: checkError } = await supabase
    .from("products")
    .select("sku, model_id, color, brand_color_code, brand_color_name, color_id")
    .in("sku", skuList);

  if (checkError) {
    return { ok: false, modelId, error: checkError.message };
  }

  const modelProductsPage = await fetchAllPages<{
    id: string;
    sku: string;
    color: string | null;
    description: string | null;
    short_name: string | null;
    size: string | null;
    name: string | null;
    color_id: string | null;
    brand_color_code: string | null;
    brand_color_name: string | null;
    color_family_override: string | null;
    color_family_th_override: string | null;
    swatch_hex: string | null;
  }>((from, to) =>
    supabase
      .from("products")
      .select(
        "id, sku, color, description, short_name, size, name, color_id, brand_color_code, brand_color_name, color_family_override, color_family_th_override, swatch_hex",
      )
      .eq("model_id", modelId)
      .range(from, to),
  );
  if (modelProductsPage.error) {
    return { ok: false, modelId, error: modelProductsPage.error.message };
  }

  const existingSkuSet = new Set(
    (existingRows ?? []).map((row) => String(row.sku)),
  );
  for (const row of input.skus) {
    if (existingSkuSet.has(row.sku)) continue;
    const newColorCode = skuMasterColorCode(row.sku);
    const newColorKey = normalizeColorKey(row.color);
    if (!newColorKey || !newColorCode) continue;
    const clash = modelProductsPage.data.find((existing) => {
      const existingColorCode = skuMasterColorCode(existing.sku);
      return (
        Boolean(existingColorCode) &&
        existingColorCode !== newColorCode &&
        normalizeColorKey(String(existing.color ?? "")) === newColorKey
      );
    });
    if (clash) {
      const existingColorCode = skuMasterColorCode(clash.sku);
      return {
        ok: false,
        modelId,
        error:
          `พบสี "${row.color}" มีอยู่ในรุ่นนี้แล้วภายใต้รหัสแม่สี ${existingColorCode} (เช่น ${clash.sku}) — กรุณาเปลี่ยนช่องแม่สีมาตรฐานในตารางจาก ${newColorCode} เป็น ${existingColorCode} เพื่อป้องกันการสร้างรหัส SKU ซ้ำและป้องกันข้อมูลเดิมเสียหาย`,
      };
    }
  }
  const existingOnThisModel = new Set(
    (existingRows ?? [])
      .filter((row) => String(row.model_id ?? "") === String(modelId))
      .map((row) => String(row.sku)),
  );
  const existingColorBySku = new Map(
    (existingRows ?? [])
      .filter((row) => String(row.model_id ?? "") === String(modelId))
      .map((row) => [String(row.sku), row] as const),
  );
  const siblingByColorCode = new Map<string, (typeof modelProductsPage.data)[number]>();
  for (const sibling of modelProductsPage.data) {
    const code = skuColorCode(sibling.sku);
    if (!code || siblingByColorCode.has(code)) continue;
    siblingByColorCode.set(code, sibling);
  }
  const lockedModelColorNames = new Map<string, string>();
  for (const sibling of modelProductsPage.data) {
    const brandCode = String(sibling.brand_color_code ?? "").trim().toUpperCase();
    const numbered = skuColorCode(sibling.sku);
    const name = String(sibling.brand_color_name ?? sibling.color ?? "").trim();
    if (!name) continue;
    if (brandCode) lockedModelColorNames.set(brandCode, name);
    if (numbered) {
      lockedModelColorNames.set(numbered, name);
      if (/^C\d{2}$/.test(numbered)) lockedModelColorNames.set(numbered.slice(1), name);
    }
  }
  const skipped = input.skus.filter((row) => existingSkuSet.has(row.sku)).length;

  let baseUomLabel = "ตัว";
  const baseUomId = toNullableUuid(input.model.baseUomId ?? "");
  if (baseUomId) {
    const { data: uomRow } = await supabase
      .from("mst_uom")
      .select("uom_name, uom_code")
      .eq("uom_id", baseUomId)
      .maybeSingle();
    if (uomRow?.uom_name) {
      baseUomLabel = String(uomRow.uom_name);
    } else if (uomRow?.uom_code) {
      baseUomLabel = String(uomRow.uom_code);
    }
  }

  const productRows = input.skus.map((row) => {
    const sibling = !allowOverwriteExistingColorLabels
      ? siblingByColorCode.get(skuColorCode(row.sku))
      : undefined;
    const inheritedColor = sibling && !existingSkuSet.has(row.sku) ? sibling : null;
    const color = inheritedColor?.color?.trim() || row.color;
    const cleanColor = String(color ?? "").replace(/^สี\s*/u, "").trim();
    return {
    model_id: modelId,
    sku: row.sku,
    name: inheritedColor
      ? `${row.description} สี${cleanColor} ไซส์ ${row.size}`
      : row.name,
    short_name: row.shortName,
    description: row.description,
    category: row.category,
    color,
    size: row.size,
    gender: row.gender,
    tax_type: normalizeTaxType(row.taxType),
    color_id: toNullableUuid(inheritedColor?.color_id ?? row.colorId ?? ""),
    brand_color_code: inheritedColor?.brand_color_code?.trim() || row.brandColorCode?.trim() || null,
    brand_color_name: inheritedColor?.brand_color_name?.trim() || row.brandColorName?.trim() || null,
    color_family_override: inheritedColor?.color_family_override?.trim() || row.colorFamilyOverride?.trim() || null,
    color_family_th_override: inheritedColor?.color_family_th_override?.trim() || row.colorFamilyThOverride?.trim() || null,
    swatch_hex: inheritedColor?.swatch_hex?.trim() || row.swatchHex?.trim() || null,
    base_uom: baseUomLabel,
    ...persistEnteredCost(row.costPrice, normalizeTaxType(row.taxType)),
    retail_price: row.retailPrice,
    wholesale_price: row.wholesalePrice,
    is_active: true,
    };
  });

  // Safe insert: existing SKUs ignored; only net-new rows are written
  const { error: productError } = await supabase
    .from("products")
    .upsert(productRows, { onConflict: "sku", ignoreDuplicates: true });

  if (productError) {
    return {
      ok: false,
      modelId,
      error: productError.message ?? "ไม่สามารถบันทึกสินค้าได้",
    };
  }

  let enrichedCount = 0;
  const enrichRows = input.skus.filter((row) => {
    if (!existingOnThisModel.has(row.sku)) return false;
    return Boolean(
      row.brandColorCode?.trim() || row.brandColorName?.trim() || row.colorId?.trim(),
    );
  });
  for (const row of enrichRows) {
    const existing = existingColorBySku.get(row.sku);
    const existingColor = String(existing?.color ?? "").trim();
    const lockExistingLabels = Boolean(existingColor) && !allowOverwriteExistingColorLabels;
    const patch: Record<string, unknown> = {
      short_name: row.shortName,
      description: row.description,
    };
    if (lockExistingLabels) {
      if (!String(existing?.brand_color_code ?? "").trim() && row.brandColorCode?.trim()) {
        patch.brand_color_code = row.brandColorCode.trim();
      }
      if (!String(existing?.color_id ?? "").trim() && row.colorId?.trim()) {
        patch.color_id = toNullableUuid(row.colorId);
      }
    } else {
      patch.color = row.color;
      patch.name = row.name;
      patch.color_id = toNullableUuid(row.colorId ?? "");
      patch.brand_color_code = row.brandColorCode?.trim() || null;
      patch.brand_color_name = row.brandColorName?.trim() || null;
      patch.color_family_override = row.colorFamilyOverride?.trim() || null;
      patch.color_family_th_override = row.colorFamilyThOverride?.trim() || null;
      patch.swatch_hex = row.swatchHex?.trim() || null;
    }
    const { error: enrichError, count } = await supabase
      .from("products")
      .update(patch, { count: "exact" })
      .eq("model_id", modelId)
      .eq("sku", row.sku);
    if (enrichError) {
      return {
        ok: false,
        modelId,
        error: `อัปเดตป้ายสีของ SKU เดิมไม่สำเร็จ: ${enrichError.message}`,
      };
    }
    enrichedCount += count ?? 1;
  }

  if (input.modelId) {
    const inputSkuSet = new Set(input.skus.map((row) => row.sku));
    for (const sibling of modelProductsPage.data) {
      if (inputSkuSet.has(sibling.sku)) continue;
      const descriptionMismatch = String(sibling.description ?? "") !== activePayload.name;
      const shortNameMismatch = String(sibling.short_name ?? "") !== activePayload.short_name;
      if (!descriptionMismatch && !shortNameMismatch) continue;
      const cleanColor = String(sibling.color ?? "").replace(/^สี\s*/u, "").trim();
      const cleanSize = String(sibling.size ?? "").trim();
      const { error: siblingError } = await supabase
        .from("products")
        .update({
          description: activePayload.name,
          short_name: activePayload.short_name,
          name: `${activePayload.name} สี${cleanColor} ไซส์ ${cleanSize}`,
        })
        .eq("model_id", modelId)
        .eq("sku", sibling.sku);
      if (siblingError) {
        return {
          ok: false,
          modelId,
          error: `ซิงก์ชื่อรุ่นของ SKU พี่น้องไม่สำเร็จ: ${siblingError.message}`,
        };
      }
    }
  }

  // Resolve product ids for vendor mapping (net-new only)
  const netNewSkus = input.skus
    .filter((row) => !existingSkuSet.has(row.sku))
    .map((row) => row.sku);

  let insertedCount = 0;

  if (netNewSkus.length > 0) {
    const { data: insertedProducts, error: fetchError } = await supabase
      .from("products")
      .select("id, sku, name")
      .in("sku", netNewSkus);

    if (fetchError) {
      return { ok: false, modelId, error: fetchError.message };
    }

    insertedCount = insertedProducts?.length ?? 0;

    if (insertedProducts && insertedProducts.length > 0) {
      const mappingVendorId =
        isService || isManufactured
          ? null
          : toNullableUuid(input.vendorId ?? input.model.vendorId);

      if (mappingVendorId) {
        const mappings = insertedProducts.map((product) => ({
          vendor_id: mappingVendorId,
          vendor_sku: product.sku,
          vendor_product_name: product.name,
          vendor_uom: "ตัว",
          internal_product_id: product.id,
          conversion_factor: 1,
        }));

        const { error: mappingError } = await supabase
          .from("vendor_product_mapping")
          .insert(mappings);

        if (mappingError && mappingError.code !== "23505") {
          return {
            ok: false,
            modelId,
            error: `ผูกผู้จำหน่ายไม่สำเร็จ: ${mappingError.message}`,
          };
        }
      }
    }
  }

  // Always keep parent model ACTIVE after successful generation
  const { error: activeError } = await supabase
    .from("product_models")
    .update({ status: "ACTIVE" })
    .eq("id", modelId);

  if (activeError) {
    return { ok: false, modelId, error: activeError.message };
  }

  const brandId = toNullableUuid(input.model.brandId ?? "");
  if (brandId) {
    const dictionaryError = await upsertBrandColorDictionary(
      supabase,
      brandId,
      input.skus,
      allowOverwriteExistingColorLabels,
      lockedModelColorNames,
    );
    if (dictionaryError) {
      return { ok: false, modelId, error: dictionaryError };
    }
  }

  return {
    ok: true,
    modelId,
    inserted: insertedCount,
    skipped,
    enrichedExisting: enrichedCount,
  };
}

async function upsertBrandColorDictionary(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  brandId: string,
  skus: GenerateSkuRow[],
  allowOverwriteExistingColorLabels = true,
  lockedModelColorNames?: Map<string, string>,
): Promise<string | null> {
  const rows = [];
  const seen = new Set<string>();
  for (const row of skus) {
    const rawBrandColorCode = row.brandColorCode?.trim().toUpperCase() || "";
    const brandColorCode = /^\d{1,2}$/.test(rawBrandColorCode)
      ? rawBrandColorCode.padStart(2, "0")
      : rawBrandColorCode;
    if (!brandColorCode || seen.has(brandColorCode)) continue;
    if (
      !allowOverwriteExistingColorLabels &&
      lockedModelColorNames &&
      (lockedModelColorNames.has(brandColorCode) ||
        lockedModelColorNames.has(skuColorCode(row.sku)))
    ) {
      continue;
    }
    seen.add(brandColorCode);
    const skuColorSegment = skuColorCode(row.sku);
    rows.push({
      brand_id: brandId,
      brand_color_code: brandColorCode,
      brand_color_name: row.brandColorName?.trim() || null,
      sku_mode: /^C\d{2}$/.test(skuColorSegment) ? "NUMBERED_SLOT" : "MASTER_3CHAR",
      master_color_id: toNullableUuid(row.colorId ?? ""),
      color_family: row.colorFamilyOverride?.trim() || "OTHER",
      color_family_th: row.colorFamilyThOverride?.trim() || "หลากสี/อื่นๆ",
      swatch_hex: row.swatchHex?.trim() || null,
      updated_at: new Date().toISOString(),
    });
  }
  if (rows.length === 0) return null;
  const { error } = await supabase
    .from("brand_color_dictionary")
    .upsert(rows, { onConflict: "brand_id,brand_color_code" });
  return error?.message ?? null;
}

/**
 * Phase 11 Visual Verification — โหลดรายละเอียดรุ่นสำหรับ Thumbnail Preview Sheet
 * (`?preview_model_id=` บนหน้าสินค้าและราคา)
 */
export async function getProductModelPreview(
  modelId: string,
): Promise<GetProductModelPreviewResult> {
  try {
    const id = modelId?.trim() ?? "";
    if (!id) {
      return { data: null, error: "ไม่พบรหัสรุ่นสินค้า" };
    }

    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("product_models")
      .select(
        `
        id,
        model_code,
        name,
        short_name,
        gender,
        image_url,
        brand:mst_brands(brand_code, brand_name),
        category:mst_categories(category_code, category_name)
      `,
      )
      .eq("id", id)
      .maybeSingle();

    if (error) {
      return { data: null, error: error.message };
    }
    if (!data) {
      return { data: null, error: "ไม่พบรุ่นสินค้า" };
    }

    const row = data as {
      id: string;
      model_code: string;
      name: string;
      short_name: string | null;
      gender: string | null;
      image_url: string | null;
      brand?:
        | { brand_code?: string; brand_name?: string }
        | { brand_code?: string; brand_name?: string }[]
        | null;
      category?:
        | { category_code?: string; category_name?: string }
        | { category_code?: string; category_name?: string }[]
        | null;
    };

    const brand = Array.isArray(row.brand) ? row.brand[0] : row.brand;
    const category = Array.isArray(row.category)
      ? row.category[0]
      : row.category;

    return {
      data: {
        id: row.id,
        model_code: row.model_code,
        name: row.name,
        short_name: row.short_name,
        gender: row.gender,
        image_url: row.image_url?.trim().split("?")[0] || null,
        brand_code: brand?.brand_code ?? null,
        brand_name: brand?.brand_name ?? null,
        category_code: category?.category_code ?? null,
        category_name: category?.category_name ?? null,
      },
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error:
        err instanceof Error ? err.message : "โหลดรายละเอียดรุ่นไม่สำเร็จ",
    };
  }
}

function formDataText(formData: FormData, key: string): string {
  const value = formData.get(key);
  if (typeof value === "string") return value.trim();
  return "";
}

type ColorAliasInput = {
  colorId?: string | null;
  brandColorCode?: string | null;
  brandColorName?: string | null;
  displayColor?: string | null;
  colorFamilyOverride?: string | null;
  colorFamilyThOverride?: string | null;
  swatchHex?: string | null;
};

function parseColorAliases(raw: string): ColorAliasInput[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((row) => {
      const item = row as Record<string, unknown>;
      return {
        colorId: item.colorId != null ? String(item.colorId).trim() : "",
        brandColorCode: item.brandColorCode != null ? String(item.brandColorCode).trim() : "",
        brandColorName: item.brandColorName != null ? String(item.brandColorName).trim() : "",
        displayColor: item.displayColor != null ? String(item.displayColor).trim() : "",
        colorFamilyOverride:
          item.colorFamilyOverride != null ? String(item.colorFamilyOverride).trim() : "",
        colorFamilyThOverride:
          item.colorFamilyThOverride != null ? String(item.colorFamilyThOverride).trim() : "",
        swatchHex: item.swatchHex != null ? String(item.swatchHex).trim() : "",
      };
    });
  } catch {
    return [];
  }
}

function skuColorCode(sku: string): string {
  const upper = sku.trim().toUpperCase();
  return upper.length >= 5 ? upper.slice(-5, -2) : "";
}

export async function getProductModelColorAliases(modelId: string): Promise<{
  ok: boolean;
  rows: {
    id: string;
    sku: string;
    color: string | null;
    color_id: string | null;
    brand_color_code: string | null;
    brand_color_name: string | null;
    color_family_override: string | null;
    color_family_th_override: string | null;
    swatch_hex: string | null;
  }[];
  error?: string;
}> {
  const id = modelId?.trim() ?? "";
  if (!id) return { ok: false, rows: [], error: "ไม่พบรหัสรุ่นสินค้า" };
  const supabase = createSupabaseServerClient();
  const page = await fetchAllPages<{
    id: string;
    sku: string;
    color: string | null;
    color_id: string | null;
    brand_color_code: string | null;
    brand_color_name: string | null;
    color_family_override: string | null;
    color_family_th_override: string | null;
    swatch_hex: string | null;
  }>((from, to) =>
    supabase
      .from("products")
      .select(
        "id, sku, color, color_id, brand_color_code, brand_color_name, color_family_override, color_family_th_override, swatch_hex",
      )
      .eq("model_id", id)
      .range(from, to),
  );
  if (page.error) return { ok: false, rows: [], error: page.error.message };
  return { ok: true, rows: page.data };
}

function chunkIds(ids: string[], size = 80): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}

function rewriteSkuForBrandCategory(
  sku: string,
  oldBrandPrefix: string,
  newBrandPrefix: string,
  oldCatCode: string,
  newCatCode: string,
  modCode: string,
): string {
  const raw = sku.trim();
  const upper = raw.toUpperCase();
  const oldPrefix = `${oldBrandPrefix}${oldCatCode}${modCode}`;
  const newPrefix = `${newBrandPrefix}${newCatCode}${modCode}`;
  if (oldPrefix && upper.startsWith(oldPrefix.toUpperCase())) {
    return `${newPrefix}${raw.slice(oldPrefix.length)}`;
  }
  const idx = modCode ? upper.indexOf(modCode.toUpperCase()) : -1;
  if (idx >= 2) {
    return `${newBrandPrefix}${newCatCode}${raw.slice(idx)}`;
  }
  return raw;
}

export async function getProductModelReferenceSummary(modelId: string): Promise<{
  ok: boolean;
  docCount: number;
  ledgerCount: number;
}> {
  const id = modelId?.trim() ?? "";
  if (!id) return { ok: false, docCount: 0, ledgerCount: 0 };

  const supabase = createSupabaseServerClient();
  const products = await fetchAllPages<{ id: string }>((from, to) =>
    supabase.from("products").select("id").eq("model_id", id).range(from, to),
  );
  if (products.error) return { ok: false, docCount: 0, ledgerCount: 0 };

  const productIds = products.data.map((row) => String(row.id ?? "").trim()).filter(Boolean);
  if (productIds.length === 0) return { ok: true, docCount: 0, ledgerCount: 0 };

  let docCount = 0;
  let ledgerCount = 0;
  for (const chunk of chunkIds(productIds)) {
    const docs = await fetchAllPages<{ id: string }>((from, to) =>
      supabase.from("document_items").select("id").in("product_id", chunk).range(from, to),
    );
    if (docs.error) return { ok: false, docCount: 0, ledgerCount: 0 };
    docCount += docs.data.length;

    const ledger = await fetchAllPages<{ id: string }>((from, to) =>
      supabase.from("inventory_ledger").select("id").in("product_id", chunk).range(from, to),
    );
    if (ledger.error) return { ok: false, docCount: 0, ledgerCount: 0 };
    ledgerCount += ledger.data.length;
  }

  return { ok: true, docCount, ledgerCount };
}

function parseSizePricesFromFormData(
  formData: FormData,
): UpdateProductModelSizePrice[] | { error: string } {
  const raw =
    formDataText(formData, "sizePrices") ||
    formDataText(formData, "size_prices");
  if (!raw) {
    return { error: "ไม่พบข้อมูลราคาตามไซส์ (sizePrices)" };
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return { error: "รูปแบบ sizePrices ต้องเป็น Array" };
    }

    return parsed.map((row) => {
      const item = row as Record<string, unknown>;
      return {
        sizeCode: String(item.sizeCode ?? item.size_code ?? "").trim(),
        sizeLabel:
          item.sizeLabel != null || item.size_label != null
            ? String(item.sizeLabel ?? item.size_label ?? "").trim() || null
            : null,
        costPrice: Number(item.costPrice ?? item.cost_price ?? 0),
        retailPrice: Number(item.retailPrice ?? item.retail_price ?? 0),
        wholesalePrice: Number(
          item.wholesalePrice ?? item.wholesale_price ?? 0,
        ),
      };
    });
  } catch {
    return { error: "แปลง JSON ของ sizePrices ไม่สำเร็จ" };
  }
}

/**
 * อัปเดต Product Model + Bulk Update ราคา SKU ตามไซส์ (Service Role).
 * FormData keys: modelId, image_url, vendorId, name, shortName, gender,
 * taxType, sizePrices (JSON array)
 */
export async function updateProductModel(
  formData: FormData,
): Promise<UpdateProductModelResult> {
  try {
    const sizePricesOrError = parseSizePricesFromFormData(formData);
    if ("error" in sizePricesOrError) {
      return { ok: false, error: sizePricesOrError.error };
    }

    const imageRaw =
      formDataText(formData, "image_url") ||
      formDataText(formData, "imageUrl");
    const imageUrl = imageRaw ? imageRaw.split("?")[0] : null;

    const parsed = updateProductModelSchema.safeParse({
      modelId: formDataText(formData, "modelId") || formDataText(formData, "model_id"),
      vendorId:
        formDataText(formData, "vendorId") ||
        formDataText(formData, "vendor_id"),
      name:
        formDataText(formData, "name") ||
        formDataText(formData, "description"),
      shortName:
        formDataText(formData, "shortName") ||
        formDataText(formData, "short_name") ||
        undefined,
      gender: formDataText(formData, "gender"),
      taxType:
        formDataText(formData, "taxType") ||
        formDataText(formData, "tax_type") ||
        "INC_VAT",
      image_url: imageUrl,
      isService:
        formDataText(formData, "is_service") === "true" ||
        formDataText(formData, "isService") === "true",
      isRawMaterial:
        formDataText(formData, "is_raw_material") === "true" ||
        formDataText(formData, "isRawMaterial") === "true",
      isManufactured:
        formDataText(formData, "is_manufactured") === "true" ||
        formDataText(formData, "isManufactured") === "true",
      baseUomId:
        formDataText(formData, "base_uom_id") ||
        formDataText(formData, "baseUomId"),
      purchasingUomId:
        formDataText(formData, "purchasing_uom_id") ||
        formDataText(formData, "purchasingUomId") ||
        null,
      uomConversionFactor: (() => {
        const raw =
          formDataText(formData, "uom_conversion_factor") ||
          formDataText(formData, "uomConversionFactor");
        if (!raw) return 1;
        const n = Number(raw);
        return Number.isFinite(n) ? n : 1;
      })(),
      sizePrices: sizePricesOrError,
    });

    if (!parsed.success) {
      return { ok: false, error: zodFirstError(parsed.error) };
    }

    const input = parsed.data;
    const brandIdRaw = formDataText(formData, "brandId") || formDataText(formData, "brand_id");
    const categoryIdRaw = formDataText(formData, "categoryId") || formDataText(formData, "category_id");
    const syncSkuCode =
      formDataText(formData, "syncSkuCode") === "true" ||
      formDataText(formData, "syncCategoryToSku") === "true";
    const brandModelCode = formDataText(formData, "brand_model_code") || formDataText(formData, "brandModelCode");
    const internalSearchKeywords =
      formDataText(formData, "internal_search_keywords") || formDataText(formData, "internalSearchKeywords");
    const webTitle = formDataText(formData, "web_title") || formDataText(formData, "webTitle");
    const webSlug = formDataText(formData, "web_slug") || formDataText(formData, "webSlug");
    const webDescription = formDataText(formData, "web_description") || formDataText(formData, "webDescription");
    const fabricSpec = formDataText(formData, "fabric_spec") || formDataText(formData, "fabricSpec");
    const isPublishedOnWeb =
      formDataText(formData, "is_published_on_web") === "true" ||
      formDataText(formData, "isPublishedOnWeb") === "true";
    const colorAliases = parseColorAliases(formDataText(formData, "colorAliases"));
    const baseName = input.name;
    const shortName = input.shortName?.trim() || baseName;
    const taxType = normalizeTaxType(input.taxType);
    const needsPurchaseUom =
      input.isRawMaterial === true || input.isManufactured === true;
    const baseUomId = toNullableUuid(input.baseUomId);
    const conversionFactor = needsPurchaseUom ? input.uomConversionFactor : 1;
    const oneToOne = Math.abs(conversionFactor - 1) < 0.00005;
    const purchasingUomId = oneToOne
      ? baseUomId
      : needsPurchaseUom
        ? toNullableUuid(input.purchasingUomId ?? "")
        : null;
    const supabaseAdmin = createSupabaseServerClient();

    if (!baseUomId) {
      return { ok: false, error: "ต้องเลือกหน่วยนับ (base_uom_id)" };
    }
    const { data: uomRow, error: uomLookupError } = await supabaseAdmin
      .from("mst_uom")
      .select("uom_name")
      .eq("uom_id", baseUomId)
      .maybeSingle();
    if (uomLookupError) {
      return { ok: false, error: uomLookupError.message };
    }
    const baseUomLabel = String(uomRow?.uom_name ?? "").trim();
    if (!baseUomLabel) {
      return { ok: false, error: "ไม่พบชื่อหน่วยนับภาษาไทยใน mst_uom" };
    }

    const { data: modelRow, error: modelLookupError } = await supabaseAdmin
      .from("product_models")
      .select("id, model_code, brand_id, category_id, is_service")
      .eq("id", input.modelId)
      .maybeSingle();

    if (modelLookupError) {
      return { ok: false, error: modelLookupError.message };
    }
    if (!modelRow) {
      return { ok: false, error: "ไม่พบรุ่นสินค้า (product_models)" };
    }

    let oldBrandCode = "";
    if (modelRow.brand_id) {
      const { data: oldBrand, error: oldBrandError } = await supabaseAdmin
        .from("mst_brands")
        .select("id, brand_code, brand_name")
        .eq("id", modelRow.brand_id)
        .maybeSingle();
      if (oldBrandError) return { ok: false, error: oldBrandError.message };
      oldBrandCode = String(oldBrand?.brand_code ?? "").trim();
    }

    let oldCategoryCode = "";
    if (modelRow.category_id) {
      const { data: oldCategory, error: oldCategoryError } = await supabaseAdmin
        .from("mst_categories")
        .select("id, category_code, category_name, parent_id")
        .eq("id", modelRow.category_id)
        .maybeSingle();
      if (oldCategoryError) return { ok: false, error: oldCategoryError.message };
      oldCategoryCode = String(oldCategory?.category_code ?? "").trim();
    }

    let newBrand: { id: string; brand_code: string; brand_name: string } | null = null;
    if (!input.isService && brandIdRaw) {
      const { data: brandRow, error: brandError } = await supabaseAdmin
        .from("mst_brands")
        .select("id, brand_code, brand_name")
        .eq("id", brandIdRaw)
        .maybeSingle();
      if (brandError) return { ok: false, error: brandError.message };
      if (!brandRow) return { ok: false, error: "ไม่พบแบรนด์ที่เลือกจาก Master Data" };
      newBrand = {
        id: String(brandRow.id),
        brand_code: String(brandRow.brand_code ?? "").trim(),
        brand_name: String(brandRow.brand_name ?? "").trim(),
      };
    }

    let newCategory: {
      id: string;
      category_code: string;
      category_name: string;
      parent_id: string | null;
    } | null = null;
    if (categoryIdRaw) {
      const { data: categoryRow, error: categoryError } = await supabaseAdmin
        .from("mst_categories")
        .select("id, category_code, category_name, parent_id")
        .eq("id", categoryIdRaw)
        .maybeSingle();
      if (categoryError) return { ok: false, error: categoryError.message };
      if (!categoryRow || categoryRow.parent_id == null) {
        return { ok: false, error: "กรุณาเลือกหมวดหมู่ย่อยที่ถูกต้องจาก Master Data" };
      }
      newCategory = {
        id: String(categoryRow.id),
        category_code: String(categoryRow.category_code ?? "").trim(),
        category_name: String(categoryRow.category_name ?? "").trim(),
        parent_id: String(categoryRow.parent_id),
      };
    }

    const brandChanged =
      !input.isService &&
      Boolean(brandIdRaw) &&
      brandIdRaw !== String(modelRow.brand_id ?? "");
    const categoryChanged =
      Boolean(categoryIdRaw) &&
      categoryIdRaw !== String(modelRow.category_id ?? "");

    const skuPage = await fetchAllPages<{
      id: string;
      sku: string | null;
      barcode: string | null;
      color: string | null;
      color_id: string | null;
      brand_color_code: string | null;
      brand_color_name: string | null;
      color_family_override: string | null;
      color_family_th_override: string | null;
      swatch_hex: string | null;
      size: string | null;
    }>((from, to) =>
      supabaseAdmin
        .from("products")
        .select(
          "id, sku, barcode, color, color_id, brand_color_code, brand_color_name, color_family_override, color_family_th_override, swatch_hex, size",
        )
        .eq("model_id", input.modelId)
        .range(from, to),
    );
    if (skuPage.error) {
      return { ok: false, error: skuPage.error.message };
    }
    const skuRows = skuPage.data;

    const nextSkuById = new Map<string, string>();
    if ((brandChanged || categoryChanged) && syncSkuCode) {
      const oldBrandPrefix = normalizeSkuPart(
        modelRow.is_service ? SERVICE_SKU_BRAND_CODE : oldBrandCode || "",
      );
      const newBrandPrefix = normalizeSkuPart(
        input.isService
          ? SERVICE_SKU_BRAND_CODE
          : newBrand?.brand_code || oldBrandCode || "",
      );
      const oldCatCode = normalizeSkuPart(oldCategoryCode || "");
      const newCatCode = normalizeSkuPart(
        newCategory?.category_code || oldCategoryCode || "",
      );
      const modCode = normalizeSkuPart(String(modelRow.model_code ?? ""));
      const changedNextSkus: string[] = [];
      const seenNext = new Set<string>();
      const modelProductIds = new Set(skuRows.map((row) => String(row.id)));

      for (const row of skuRows) {
        const oldSku = String(row.sku ?? "").trim();
        const nextSku = rewriteSkuForBrandCategory(
          oldSku,
          oldBrandPrefix,
          newBrandPrefix,
          oldCatCode,
          newCatCode,
          modCode,
        );
        nextSkuById.set(String(row.id), nextSku);
        if (nextSku && nextSku !== oldSku) {
          if (seenNext.has(nextSku.toUpperCase())) {
            return { ok: false, error: `รหัส SKU ใหม่ซ้ำกันในรุ่นนี้: ${nextSku}` };
          }
          seenNext.add(nextSku.toUpperCase());
          changedNextSkus.push(nextSku);
        }
      }

      if (changedNextSkus.length > 0) {
        for (const chunk of chunkIds(changedNextSkus)) {
          const { data: collisions, error: collisionError } = await supabaseAdmin
            .from("products")
            .select("id, sku")
            .in("sku", chunk);
          if (collisionError) return { ok: false, error: collisionError.message };
          const clash = (collisions ?? []).find(
            (row) => !modelProductIds.has(String(row.id)),
          );
          if (clash) {
            return {
              ok: false,
              error: `รหัส SKU ซ้ำกับสินค้าอื่นในระบบ: ${String(clash.sku ?? "")}`,
            };
          }
        }
      }
    }

    const { error: modelUpdateError } = await supabaseAdmin
      .from("product_models")
      .update({
        vendor_id:
          input.isService || input.isManufactured
            ? null
            : toNullableUuid(input.vendorId),
        name: baseName,
        short_name: shortName,
        gender: input.gender,
        tax_type: taxType,
        image_url: input.image_url?.trim() || null,
        is_service: input.isService,
        is_raw_material: input.isRawMaterial,
        is_manufactured: input.isManufactured,
        base_uom_id: baseUomId,
        purchasing_uom_id: purchasingUomId,
        uom_conversion_factor: conversionFactor,
        brand_id: input.isService ? null : (newBrand?.id ?? modelRow.brand_id),
        ...(newCategory ? { category_id: newCategory.id } : {}),
        brand_model_code: brandModelCode || null,
        internal_search_keywords: internalSearchKeywords || null,
        web_title: webTitle || null,
        web_slug: normalizeWebSlug(webSlug),
        web_description: webDescription || null,
        fabric_spec: fabricSpec || null,
        is_published_on_web: isPublishedOnWeb,
      })
      .eq("id", input.modelId);

    if (modelUpdateError) {
      return {
        ok: false,
        error: `อัปเดต product_models ไม่สำเร็จ: ${modelUpdateError.message}`,
      };
    }

    const { error: skuUomError } = await supabaseAdmin
      .from("products")
      .update({ base_uom: baseUomLabel })
      .eq("model_id", input.modelId);
    if (skuUomError) {
      revalidatePath("/products");
      return {
        ok: false,
        modelId: input.modelId,
        error: `อัปเดตหน่วยนับของ SKU ไม่สำเร็จ: ${skuUomError.message}`,
      };
    }

    const sizeCodes = [
      ...new Set(
        input.sizePrices
          .map((row) => row.sizeCode.trim().toUpperCase())
          .filter(Boolean),
      ),
    ];
    const sizeLabelsFromInput = [
      ...new Set(
        input.sizePrices
          .map((row) => row.sizeLabel?.trim() ?? "")
          .filter(Boolean),
      ),
    ];

    const sizeMetaByCode = new Map<
      string,
      { size_code: string; size_label: string }
    >();
    const sizeMetaByLabel = new Map<
      string,
      { size_code: string; size_label: string }
    >();

    if (sizeCodes.length > 0 || sizeLabelsFromInput.length > 0) {
      const [byCodeResult, byLabelResult] = await Promise.all([
        sizeCodes.length > 0
          ? supabaseAdmin
              .from("mst_sizes")
              .select("size_code, size_label")
              .in("size_code", sizeCodes)
          : Promise.resolve({
              data: [] as { size_code: string; size_label: string }[],
              error: null,
            }),
        sizeLabelsFromInput.length > 0
          ? supabaseAdmin
              .from("mst_sizes")
              .select("size_code, size_label")
              .in("size_label", sizeLabelsFromInput)
          : Promise.resolve({
              data: [] as { size_code: string; size_label: string }[],
              error: null,
            }),
      ]);

      if (byCodeResult.error) {
        return { ok: false, error: byCodeResult.error.message };
      }
      if (byLabelResult.error) {
        return { ok: false, error: byLabelResult.error.message };
      }

      for (const row of [
        ...(byCodeResult.data ?? []),
        ...(byLabelResult.data ?? []),
      ]) {
        const code = String(row.size_code ?? "").trim();
        const label = String(row.size_label ?? "").trim();
        if (code) {
          sizeMetaByCode.set(code.toUpperCase(), {
            size_code: code,
            size_label: label || code,
          });
        }
        if (label) {
          sizeMetaByLabel.set(label.toUpperCase(), {
            size_code: code || label,
            size_label: label,
          });
        }
      }
    }

    type PriceMatch = {
      costPrice: number;
      retailPrice: number;
      wholesalePrice: number;
      matchKeys: Set<string>;
    };

    const priceMatchers: PriceMatch[] = input.sizePrices.map((row) => {
      const codeKey = row.sizeCode.trim().toUpperCase();
      const labelKey = (row.sizeLabel ?? "").trim().toUpperCase();
      const matchKeys = new Set<string>();

      if (row.sizeCode.trim()) matchKeys.add(row.sizeCode.trim());
      if (row.sizeLabel?.trim()) matchKeys.add(row.sizeLabel.trim());

      const byCode = sizeMetaByCode.get(codeKey);
      if (byCode?.size_label) matchKeys.add(byCode.size_label);
      if (byCode?.size_code) matchKeys.add(byCode.size_code);

      const byLabel = labelKey ? sizeMetaByLabel.get(labelKey) : undefined;
      if (byLabel?.size_label) matchKeys.add(byLabel.size_label);
      if (byLabel?.size_code) matchKeys.add(byLabel.size_code);

      // Also match uppercase variants on products.size
      for (const key of [...matchKeys]) {
        matchKeys.add(key.toUpperCase());
      }

      return {
        costPrice: row.costPrice,
        retailPrice: row.retailPrice,
        wholesalePrice: row.wholesalePrice,
        matchKeys,
      };
    });

    const products = skuRows;
    if (products.length === 0) {
      revalidatePath("/products");
      return {
        ok: true,
        modelId: input.modelId,
        updatedSkuCount: 0,
      };
    }

    const aliasColorIds = [...new Set(colorAliases.map((item) => String(item.colorId ?? "").trim()).filter(Boolean))];
    const aliasCodeById = new Map<string, string>();
    if (aliasColorIds.length > 0) {
      const { data: aliasColors, error: aliasColorError } = await supabaseAdmin
        .from("mst_colors")
        .select("id, color_code")
        .in("id", aliasColorIds);
      if (aliasColorError) {
        return { ok: false, error: aliasColorError.message };
      }
      for (const row of aliasColors ?? []) {
        aliasCodeById.set(String(row.id), String(row.color_code ?? "").trim().toUpperCase());
      }
    }

    const updates = products.map((product) => {
      const sizeRaw = String(product.size ?? "").trim();
      const sizeUpper = sizeRaw.toUpperCase();
      const matched = priceMatchers.find(
        (entry) =>
          entry.matchKeys.has(sizeRaw) || entry.matchKeys.has(sizeUpper),
      );

      const productColorId = String(product.color_id ?? "").trim();
      const productSkuColor = skuColorCode(String(product.sku ?? ""));
      const alias = colorAliases.find((item) => {
        const aliasId = String(item.colorId ?? "").trim();
        if (aliasId && productColorId && aliasId === productColorId) return true;
        const aliasCode = aliasCodeById.get(aliasId) ?? "";
        return Boolean(aliasCode && productSkuColor && aliasCode === productSkuColor);
      });
      const displayColor = alias?.displayColor?.trim() || String(product.color ?? "").trim();
      const colorPart = displayColor ? ` สี${displayColor}` : "";
      const sizePart = sizeRaw ? ` ไซส์ ${sizeRaw}` : "";

      const oldSku = String(product.sku ?? "").trim();
      const nextSku = nextSkuById.get(String(product.id)) ?? oldSku;
      const oldBarcode = String(product.barcode ?? "").trim();

      return {
        id: product.id as string,
        oldSku,
        nextSku,
        payload: {
          name: `${baseName}${colorPart}${sizePart}`,
          short_name: shortName,
          description: baseName,
          gender: input.gender,
          tax_type: taxType,
          ...(alias
            ? {
                color: displayColor,
                brand_color_code: alias.brandColorCode?.trim() || null,
                brand_color_name: alias.brandColorName?.trim() || null,
                color_family_override: alias.colorFamilyOverride?.trim() || null,
                color_family_th_override: alias.colorFamilyThOverride?.trim() || null,
                swatch_hex: alias.swatchHex?.trim() || null,
                ...(alias.colorId ? { color_id: toNullableUuid(alias.colorId) } : {}),
              }
            : {}),
          ...(newCategory ? { category: newCategory.category_name } : {}),
          ...((brandChanged || categoryChanged) &&
          syncSkuCode &&
          nextSku &&
          nextSku !== oldSku
            ? {
                sku: nextSku,
                ...(oldBarcode === oldSku ? { barcode: nextSku } : {}),
              }
            : {}),
          ...(matched
            ? {
                ...persistEnteredCost(matched.costPrice, taxType),
                retail_price: matched.retailPrice,
                wholesale_price: matched.wholesalePrice,
              }
            : {}),
        },
      };
    });

    const results = await Promise.all(
      updates.map(({ id, payload }) =>
        supabaseAdmin.from("products").update(payload).eq("id", id),
      ),
    );

    const firstError = results.find((result) => result.error)?.error;
    if (firstError) {
      return {
        ok: false,
        modelId: input.modelId,
        error: `อัปเดต SKU ไม่สำเร็จ: ${firstError.message}`,
      };
    }

    const dictionaryBrandId = toNullableUuid(
      brandIdRaw || String(modelRow.brand_id ?? ""),
    );
    if (dictionaryBrandId && colorAliases.length > 0) {
      const dictionaryRows: GenerateSkuRow[] = colorAliases
        .filter((alias) => alias.brandColorCode?.trim())
        .map((alias) => {
          const matchedProduct = products.find((product) => {
            const productColorId = String(product.color_id ?? "").trim();
            const aliasId = String(alias.colorId ?? "").trim();
            if (aliasId && productColorId && aliasId === productColorId) return true;
            return skuColorCode(String(product.sku ?? "")) === (aliasCodeById.get(aliasId) ?? "");
          });
          return {
            sku: String(matchedProduct?.sku ?? ""),
            name: "",
            shortName: "",
            description: "",
            category: null,
            color: alias.displayColor ?? "",
            size: "",
            gender: "",
            taxType: "INC_VAT",
            costPrice: 0,
            retailPrice: 0,
            wholesalePrice: 0,
            colorId: alias.colorId,
            brandColorCode: alias.brandColorCode,
            brandColorName: alias.brandColorName,
            colorFamilyOverride: alias.colorFamilyOverride,
            colorFamilyThOverride: alias.colorFamilyThOverride,
            swatchHex: alias.swatchHex,
          };
        });
      const dictionaryError = await upsertBrandColorDictionary(
        supabaseAdmin,
        dictionaryBrandId,
        dictionaryRows,
      );
      if (dictionaryError) {
        return { ok: false, modelId: input.modelId, error: dictionaryError };
      }
    }

    if ((brandChanged || categoryChanged) && syncSkuCode) {
      for (const row of updates) {
        if (!row.nextSku || row.nextSku === row.oldSku) continue;
        const mappingUpdate = await supabaseAdmin
          .from("vendor_product_mapping")
          .update({ vendor_sku: row.nextSku })
          .eq("internal_product_id", row.id)
          .eq("vendor_sku", row.oldSku);
        if (mappingUpdate.error) {
          return {
            ok: false,
            modelId: input.modelId,
            error: `ซิงก์รหัสผู้ขายไม่สำเร็จ: ${mappingUpdate.error.message}`,
          };
        }
        const salesUpdate = await supabaseAdmin
          .from("sales_item_mappings")
          .update({ sku: row.nextSku, updated_at: new Date().toISOString() })
          .eq("product_id", row.id);
        if (salesUpdate.error) {
          return {
            ok: false,
            modelId: input.modelId,
            error: `ซิงก์รหัสขายไม่สำเร็จ: ${salesUpdate.error.message}`,
          };
        }
      }
    }

    const pricedCount = products.filter((product) => {
      const sizeRaw = String(product.size ?? "").trim();
      const sizeUpper = sizeRaw.toUpperCase();
      return priceMatchers.some(
        (entry) =>
          entry.matchKeys.has(sizeRaw) || entry.matchKeys.has(sizeUpper),
      );
    }).length;

    revalidatePath("/products");
    revalidatePath("/products", "layout");

    return {
      ok: true,
      modelId: input.modelId,
      updatedSkuCount: pricedCount,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : "อัปเดตรุ่นสินค้าไม่สำเร็จ",
    };
  }
}
