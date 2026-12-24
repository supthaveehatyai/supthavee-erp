"use server";

/**
 * Master Data Server Actions — Vendors (Contacts) / Brands / Categories / Genders.
 *
 * Phase 3 architecture: "Strict Server-Side Fetching". These replace the
 * direct `supabase.from(...)` calls that `products-client.tsx` and the
 * Brand/Category comboboxes previously made with the browser anon-key
 * client, which were hitting RLS "Permission Denied" on `mst_brands`,
 * `mst_categories`, `mst_genders`, and `contacts`. Every read AND mutation
 * here goes through `createSupabaseAdminClient()` (Service Role Key) to
 * bypass RLS entirely — no anon-key fallback, ever.
 */

import { unstable_noStore as noStore } from "next/cache";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import { findDuplicateContactError } from "@/lib/contacts/duplicate-check";
import {
  enrichCategoriesFromFlatList,
  enrichSingleCategoryRow,
  type CategoryFlatRow,
} from "@/lib/master/category-hierarchy";

/**
 * Raw service-role client — bypasses RLS.
 * Never falls back to anon / SSR cookie clients.
 */
function createSupabaseAdminClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing SUPABASE_SERVICE_ROLE_KEY (หรือ NEXT_PUBLIC_SUPABASE_URL) — ตั้งค่าใน .env.development แล้วรีสตาร์ท next dev",
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Shared types                                                               */
/* -------------------------------------------------------------------------- */

export type MasterBrand = {
  id: string;
  brand_code: string;
  brand_name: string;
};

export type MasterCategory = {
  id: string;
  category_code: string;
  category_name: string;
  parent_id?: string | null;
  /** Resolved from flat list lookup (no PostgREST self-join) */
  parent_category_code?: string | null;
  parent_category_name?: string | null;
};

export type MasterGender = {
  id: string;
  gender_code: string;
  gender_name: string;
};

export type MasterUom = {
  uom_id: string;
  uom_code: string;
  uom_name: string;
};

export type MasterVendor = {
  id: string;
  company_name: string;
};

export type MasterColor = {
  id: string;
  color_code: string;
  color_name: string;
  color_family?: string | null;
  color_family_th?: string | null;
  hex_code?: string | null;
  hex_secondary?: string | null;
  is_two_tone?: boolean;
};

export type MasterSize = {
  id: string;
  brand_id: string | null;
  size_label: string;
  size_code: string;
  sort_order: number;
};

export type MasterVendorDetail = {
  id: string;
  company_name: string;
  phone: string | null;
  tax_id: string | null;
  address: string | null;
  branch_code: string | null;
  credit_days: number | null;
  default_price_tier: string | null;
};

const POSTGRES_UNIQUE_VIOLATION = "23505";
const BRAND_CODE_PATTERN = /^[A-Z0-9]{4}$/;

/** PostgREST FK-embed rows come back as an object OR a 1-item array depending on the relationship — normalize to one object. */
function unwrapEmbeddedRow<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** UPPERCASE + strip anything that isn't A-Z/0-9, capped to `maxLength`. */
function normalizeCode(raw: string, maxLength: number): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, maxLength);
}

/* -------------------------------------------------------------------------- */
/* getBrands / getCategories / getGenders                                    */
/* -------------------------------------------------------------------------- */

export type GetBrandsResult = { data: MasterBrand[]; error: string | null };
export type GetCategoriesResult = { data: MasterCategory[]; error: string | null };
export type GetGendersResult = { data: MasterGender[]; error: string | null };
export type GetVendorsResult = { data: MasterVendor[]; error: string | null };

export async function getBrands(): Promise<GetBrandsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_brands")
      .select("id, brand_code, brand_name")
      .eq("is_active", true)
      .order("brand_name");

    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as MasterBrand[], error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการแบรนด์ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function getCategories(): Promise<GetCategoriesResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_categories")
      .select("*")
      .eq("is_active", true)
      .order("category_code");

    if (error) return { data: [], error: error.message };

    const flatRows = (data ?? []) as CategoryFlatRow[];
    return {
      data: enrichCategoriesFromFlatList(flatRows) as MasterCategory[],
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการหมวดหมู่ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export type GetUomsResult = { data: MasterUom[]; error: string | null };

export async function getUoms(): Promise<GetUomsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_uom")
      .select("uom_id, uom_code, uom_name")
      .order("uom_code");

    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as MasterUom[], error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการหน่วยนับไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function getGenders(): Promise<GetGendersResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_genders")
      .select("id, gender_code, gender_name")
      .eq("is_active", true)
      .order("gender_name");

    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as MasterGender[], error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการเพศไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function getVendors(): Promise<GetVendorsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("contacts")
      .select("id, company_name")
      .contains("contact_roles", ["Vendor"])
      .eq("is_active", true)
      .order("company_name");

    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as MasterVendor[], error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการผู้จำหน่ายไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export type GetColorsResult = { data: MasterColor[]; error: string | null };

/**
 * `mst_colors` carries legacy rows seeded before the "exactly 3 uppercase
 * letters" SKU standard was adopted (e.g. `GY`/`SV`/`PK` alongside the
 * current `GRY`/`SLV`/`PNK`) — same Thai name, two different codes. Rather
 * than mutate/delete historical rows here, strictly filter the dropdown to
 * codes matching the Fixed-3-Character standard so the combobox never shows
 * duplicate/legacy entries. See `COLOR_CODE_PATTERN` used by `createColor`.
 */
export async function getColors(): Promise<GetColorsResult> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const colorSelect =
      "id, color_code, color_name, color_family, color_family_th, hex_code, hex_secondary, is_two_tone";
    let { data, error } = await supabaseAdmin
      .from("mst_colors")
      .select(colorSelect)
      .eq("is_active", true)
      .eq("is_system_slot", false)
      .order("color_name");

    if (error && /is_system_slot/i.test(error.message)) {
      const fallback = await supabaseAdmin
        .from("mst_colors")
        .select(colorSelect)
        .eq("is_active", true)
        .order("color_name");
      data = fallback.data;
      error = fallback.error;
    }

    if (error) return { data: [], error: error.message };

    const strict = ((data ?? []) as MasterColor[]).filter((color) =>
      COLOR_CODE_PATTERN.test(color.color_code?.trim().toUpperCase() ?? ""),
    );
    const sorted = strict.sort((left, right) =>
      left.color_name.localeCompare(right.color_name, "th"),
    );
    return { data: sorted, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการสีไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export async function getNumberedColorSlots(): Promise<{
  data: { id: string; slot_code: string; number_two: string }[];
  error: string | null;
}> {
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const page = await fetchAllPages<{ id: string; color_code: string }>((from, to) =>
      supabaseAdmin
        .from("mst_colors")
        .select("id, color_code")
        .eq("is_system_slot", true)
        .eq("is_active", true)
        .order("color_code", { ascending: true })
        .range(from, to),
    );
    if (page.error) return { data: [], error: page.error.message };
    const data = page.data
      .map((row) => {
        const slot_code = String(row.color_code ?? "").trim().toUpperCase();
        return {
          id: String(row.id),
          slot_code,
          number_two: slot_code.slice(1),
        };
      })
      .filter((row) => /^C\d{2}$/.test(row.slot_code));
    return { data, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดช่องเบอร์สีไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* getSizesByBrand / getAllSizesByBrand                                      */
/* -------------------------------------------------------------------------- */

export type GetSizesResult = { data: MasterSize[]; error: string | null };

const SIZE_COLUMNS = "id, brand_id, size_label, size_code, sort_order";

const SIZE_CODE_LENGTH = 2;
const SIZE_CODE_PATTERN = /^[A-Z0-9]{2}$/;
const SIZE_CODE_ERROR_MESSAGE =
  "รหัสไซส์ต้องมีความยาว 2 ตัวอักษรพอดี (เช่น XL, 0S, 28)";

/**
 * UPPERCASE A–Z/0–9 only, Fixed-2 Check Constraint.
 * Single-character input is zero-padded (`S` → `0S`) to match Enterprise Size Normalization.
 */
function normalizeSizeCode(raw: string): string {
  const code = normalizeCode(raw, SIZE_CODE_LENGTH);
  if (code.length === 1) return code.padStart(SIZE_CODE_LENGTH, "0");
  return code;
}

/** Sizes for a brand's own size run (e.g. S/M/L vs 38/40/42) — active only, for the Size selector. */
export async function getSizesByBrand(brandId: string): Promise<GetSizesResult> {
  const trimmedBrandId = brandId?.trim() ?? "";
  if (!trimmedBrandId) return { data: [], error: null };

  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .select(SIZE_COLUMNS)
      .eq("brand_id", trimmedBrandId)
      .eq("is_active", true)
      .order("sort_order", { ascending: true });

    if (error) return { data: [], error: error.message };
    const rows = ((data ?? []) as MasterSize[])
      .map((row) => ({
        ...row,
        size_code: String(row.size_code ?? "").trim().toUpperCase(),
      }))
      .filter((row) => SIZE_CODE_PATTERN.test(row.size_code));
    return { data: rows, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดรายการไซส์ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/**
 * Global Size catalog for Product Matrix Step 2.
 * - Apparel: `brand_id IS NULL`
 * - Service/Custom: `sort_order >= 900` (included even if brand-scoped)
 * Uses `noStore()` so Turbopack / Next Data Cache never serves stale sizes.
 */
export async function getGlobalSizes(): Promise<GetSizesResult> {
  noStore();
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .select(SIZE_COLUMNS)
      .eq("is_active", true)
      .or("brand_id.is.null,sort_order.gte.900")
      .order("sort_order", { ascending: true });

    if (error) return { data: [], error: error.message };

    const seen = new Set<string>();
    const rows: MasterSize[] = [];
    for (const row of data ?? []) {
      const id = String((row as MasterSize).id ?? "").trim();
      if (!id || seen.has(id)) continue;
      const sizeCode = String((row as MasterSize).size_code ?? "")
        .trim()
        .toUpperCase();
      // Same guardrail as getColors Fixed-3 — Matrix only sees Fixed-2 size codes.
      if (!SIZE_CODE_PATTERN.test(sizeCode)) continue;
      seen.add(id);
      rows.push({
        id,
        brand_id: (row as MasterSize).brand_id ?? null,
        size_label: String((row as MasterSize).size_label ?? "").trim(),
        size_code: sizeCode,
        sort_order: Number((row as MasterSize).sort_order ?? 0),
      });
    }

    return { data: rows, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดรายการไซส์มาตรฐาน (Global) ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export type SizeSortCatalogRow = {
  size_code: string;
  size_label: string;
  sort_order: number;
};

export type GetSizeSortCatalogResult = {
  data: SizeSortCatalogRow[];
  error: string | null;
};

/**
 * แคตตาล็อกเรียงไซส์ทั้งระบบ (`mst_sizes.sort_order` ASC)
 * ใช้แมป products.size (label/code) — รวม Inactive เพื่อให้ SKU เก่าเรียงถูก
 */
export async function getSizeSortCatalog(): Promise<GetSizeSortCatalogResult> {
  noStore();
  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .select("size_code, size_label, sort_order")
      .order("sort_order", { ascending: true })
      .order("size_code", { ascending: true });

    if (error) return { data: [], error: error.message };

    return {
      data: ((data ?? []) as Record<string, unknown>[]).map((row) => ({
        size_code: String(row.size_code ?? "").trim().toUpperCase(),
        size_label: String(row.size_label ?? "").trim(),
        sort_order: Number(row.sort_order ?? 9999),
      })),
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดลำดับไซส์ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/** Active + inactive sizes for a brand — reference table shown inside the "Add New Size" modal. */
export async function getAllSizesByBrand(brandId: string): Promise<GetSizesResult> {
  const trimmedBrandId = brandId?.trim() ?? "";
  if (!trimmedBrandId) return { data: [], error: null };

  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .select(SIZE_COLUMNS)
      .eq("brand_id", trimmedBrandId)
      .order("sort_order", { ascending: true });

    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as MasterSize[], error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "โหลดตารางอ้างอิงไซส์ไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* createSize / updateSize / createSizesBulk                                  */
/* -------------------------------------------------------------------------- */

export type CreateSizeInput = {
  /** `null` = Global Size catalog (`brand_id IS NULL`). */
  brand_id?: string | null;
  size_label: string;
  size_code: string;
  sort_order: number;
};

export type CreateSizeResult = { data: MasterSize | null; error: string | null };

export async function createSize(
  input: CreateSizeInput,
): Promise<CreateSizeResult> {
  const brandIdRaw = input.brand_id?.trim() ?? "";
  const brandId = brandIdRaw.length > 0 ? brandIdRaw : null;
  const sizeLabel = input.size_label?.trim() ?? "";
  const sizeCode = normalizeSizeCode(input.size_code ?? "");
  const sortOrder = Number(input.sort_order);

  if (!sizeLabel || input.size_code == null || String(input.size_code).trim() === "") {
    return { data: null, error: "กรุณากรอกข้อมูลไซส์ให้ครบทั้ง 3 ช่อง" };
  }
  if (!SIZE_CODE_PATTERN.test(sizeCode)) {
    return { data: null, error: SIZE_CODE_ERROR_MESSAGE };
  }
  if (!Number.isInteger(sortOrder) || sortOrder < 0) {
    return { data: null, error: "ลำดับต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป" };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .insert({
        brand_id: brandId,
        size_label: sizeLabel,
        size_code: sizeCode,
        sort_order: sortOrder,
        is_active: true,
      })
      .select(SIZE_COLUMNS)
      .single();

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? `รหัสไซส์ "${sizeCode}" มีอยู่ในระบบแล้ว`
          : (error?.message ?? "ไม่สามารถบันทึกไซส์ใหม่ได้");
      return { data: null, error: message };
    }

    return { data: data as MasterSize, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "สร้างไซส์ใหม่ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

export type UpdateSizeInput = {
  id: string;
  size_label: string;
  size_code: string;
  sort_order: number;
};

export type UpdateSizeResult = { data: MasterSize | null; error: string | null };

export async function updateSize(
  input: UpdateSizeInput,
): Promise<UpdateSizeResult> {
  const id = input.id?.trim() ?? "";
  const sizeLabel = input.size_label?.trim() ?? "";
  const sizeCode = normalizeSizeCode(input.size_code ?? "");
  const sortOrder = Number(input.sort_order);

  if (!id) {
    return { data: null, error: "ไม่พบรหัสไซส์" };
  }
  if (!sizeLabel || String(input.size_code ?? "").trim() === "") {
    return { data: null, error: "กรุณากรอกข้อมูลไซส์ให้ครบทั้ง 3 ช่อง" };
  }
  if (!SIZE_CODE_PATTERN.test(sizeCode)) {
    return { data: null, error: SIZE_CODE_ERROR_MESSAGE };
  }
  if (!Number.isInteger(sortOrder) || sortOrder < 0) {
    return { data: null, error: "ลำดับต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป" };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .update({
        size_label: sizeLabel,
        size_code: sizeCode,
        sort_order: sortOrder,
      })
      .eq("id", id)
      .select(SIZE_COLUMNS)
      .single();

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? `รหัสไซส์ "${sizeCode}" มีอยู่ในระบบแล้ว`
          : (error?.message ?? "ไม่สามารถอัปเดตไซส์ได้");
      return { data: null, error: message };
    }

    return { data: data as MasterSize, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "อัปเดตไซส์ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

export type CreateSizesBulkInput = {
  brand_id: string;
  sizes: Array<{
    size_label: string;
    size_code: string;
    sort_order: number;
  }>;
};

export type CreateSizesBulkResult = {
  data: MasterSize[];
  error: string | null;
};

/** Batch insert for the "Quick Sizes" (standard size run) picker. */
export async function createSizesBulk(
  input: CreateSizesBulkInput,
): Promise<CreateSizesBulkResult> {
  const brandId = input.brand_id?.trim() ?? "";
  if (!brandId) {
    return { data: [], error: "กรุณาเลือกแบรนด์ก่อนเพิ่มไซส์" };
  }
  if (!input.sizes || input.sizes.length === 0) {
    return { data: [], error: "กรุณาเลือกไซส์อย่างน้อย 1 รายการ" };
  }

  for (const size of input.sizes) {
    const code = normalizeSizeCode(size.size_code);
    if (!SIZE_CODE_PATTERN.test(code)) {
      return { data: [], error: SIZE_CODE_ERROR_MESSAGE };
    }
  }

  const payload = input.sizes.map((size) => ({
    brand_id: brandId,
    size_label: size.size_label.trim(),
    size_code: normalizeSizeCode(size.size_code),
    sort_order: size.sort_order,
    is_active: true,
  }));

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const { data, error } = await supabaseAdmin
      .from("mst_sizes")
      .insert(payload)
      .select(SIZE_COLUMNS);

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? "มีไซส์บางรายการซ้ำในแบรนด์นี้แล้ว"
          : (error?.message ?? "ไม่สามารถบันทึกไซส์มาตรฐานได้");
      return { data: [], error: message };
    }

    return { data: data as MasterSize[], error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "สร้างไซส์มาตรฐานไม่สำเร็จ";
    return { data: [], error: message };
  }
}

export type ProductVendorMapping = {
  internal_product_id: string;
  vendor: MasterVendorDetail;
};

export type GetVendorMappingsResult = {
  data: ProductVendorMapping[];
  error: string | null;
};

/**
 * `vendor_product_mapping` embeds `contacts` (vendor) per row — the SAME
 * "Permission Denied" tables this file exists to bypass. Used by the
 * products list page to show which vendor each internal product maps to.
 */
export async function getVendorMappingsByProductIds(
  productIds: string[],
): Promise<GetVendorMappingsResult> {
  const uniqueIds = [
    ...new Set(productIds.map((id) => String(id ?? "").trim()).filter(Boolean)),
  ];
  if (uniqueIds.length === 0) return { data: [], error: null };

  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const chunkSize = 200;
    const data: unknown[] = [];

    for (let index = 0; index < uniqueIds.length; index += chunkSize) {
      const chunk = uniqueIds.slice(index, index + chunkSize);
      const page = await fetchAllPages((from, to) =>
        supabaseAdmin
          .from("vendor_product_mapping")
          .select(
            "internal_product_id, vendor:contacts(id, company_name, phone, tax_id, address, branch_code, credit_days, default_price_tier)",
          )
          .in("internal_product_id", chunk)
          .order("id", { ascending: true })
          .range(from, to),
      );
      if (page.error) return { data: [], error: page.error.message };
      data.push(...page.data);
    }

    const rows = data
      .map((row) => {
        const record = row as {
          internal_product_id: string;
          vendor: MasterVendorDetail | MasterVendorDetail[] | null;
        };
        const vendor = unwrapEmbeddedRow(record.vendor);
        if (!vendor?.id) return null;
        return { internal_product_id: record.internal_product_id, vendor };
      })
      .filter((row): row is ProductVendorMapping => row !== null);

    return { data: rows, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "โหลดข้อมูลผู้จำหน่ายของสินค้าไม่สำเร็จ";
    return { data: [], error: message };
  }
}

/**
 * All master lists in one round trip — for the Matrix Generator's initial load.
 * Each source is fetched independently; one failure must not empty the others.
 */
export type MasterDataSource =
  | "brands"
  | "categories"
  | "colors"
  | "genders"
  | "vendors"
  | "uoms";

export type GetMasterDataResult = {
  brands: MasterBrand[];
  categories: MasterCategory[];
  colors: MasterColor[];
  genders: MasterGender[];
  vendors: MasterVendor[];
  uoms: MasterUom[];
  /** Non-null only when every source failed */
  error: string | null;
  /** Per-source errors — successful lists still return data */
  errors: Partial<Record<MasterDataSource, string>>;
};

async function fetchMasterDataSlice<T>(
  source: MasterDataSource,
  fetcher: () => Promise<{ data: T[]; error: string | null }>,
): Promise<{ data: T[]; error: string | null }> {
  try {
    const result = await fetcher();
    if (result.error) {
      console.error(`[getMasterDataForMatrix] ${source} failed:`, result.error);
      return { data: result.data ?? [], error: result.error };
    }
    return { data: result.data ?? [], error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : `โหลด ${source} ไม่สำเร็จ`;
    console.error(`[getMasterDataForMatrix] ${source} threw:`, err);
    return { data: [], error: message };
  }
}

export async function getMasterDataForMatrix(): Promise<GetMasterDataResult> {
  noStore();

  const [
    brandsResult,
    categoriesResult,
    colorsResult,
    gendersResult,
    vendorsResult,
    uomsResult,
  ] = await Promise.all([
    fetchMasterDataSlice("brands", getBrands),
    fetchMasterDataSlice("categories", getCategories),
    fetchMasterDataSlice("colors", getColors),
    fetchMasterDataSlice("genders", getGenders),
    fetchMasterDataSlice("vendors", getVendors),
    fetchMasterDataSlice("uoms", getUoms),
  ]);

  const errors: Partial<Record<MasterDataSource, string>> = {};
  if (brandsResult.error) errors.brands = brandsResult.error;
  if (categoriesResult.error) errors.categories = categoriesResult.error;
  if (colorsResult.error) errors.colors = colorsResult.error;
  if (gendersResult.error) errors.genders = gendersResult.error;
  if (vendorsResult.error) errors.vendors = vendorsResult.error;
  if (uomsResult.error) errors.uoms = uomsResult.error;

  const errorEntries = Object.values(errors);
  const allSourcesFailed = errorEntries.length === 6;

  return {
    brands: brandsResult.data,
    categories: categoriesResult.data,
    colors: colorsResult.data,
    genders: gendersResult.data,
    vendors: vendorsResult.data,
    uoms: uomsResult.data,
    error: allSourcesFailed
      ? (errorEntries.join("; ") || "ไม่สามารถโหลด Master Data ได้")
      : null,
    errors,
  };
}

/* -------------------------------------------------------------------------- */
/* createBrand                                                               */
/* -------------------------------------------------------------------------- */

export type CreateBrandInput = {
  brand_code: string;
  brand_name: string;
};

export type CreateBrandResult = {
  data: MasterBrand | null;
  error: string | null;
};

export async function createBrand(
  input: CreateBrandInput,
): Promise<CreateBrandResult> {
  const brandName = input.brand_name?.trim() ?? "";
  const brandCode = normalizeCode(input.brand_code ?? "", 4);

  if (!brandName) {
    return { data: null, error: "กรุณากรอกชื่อแบรนด์" };
  }
  if (!brandCode) {
    return { data: null, error: "กรุณากรอกรหัสแบรนด์เป็นภาษาอังกฤษหรือตัวเลข" };
  }
  if (!BRAND_CODE_PATTERN.test(brandCode)) {
    return { data: null, error: "รหัสแบรนด์ต้องเป็นภาษาอังกฤษพิมพ์ใหญ่หรือตัวเลข 4 ตัวอักษรพอดี (เช่น WARX, YSBY)" };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const { data, error } = await supabaseAdmin
      .from("mst_brands")
      .insert({
        brand_code: brandCode,
        brand_name: brandName,
        is_active: true,
      })
      .select("id, brand_code, brand_name")
      .single();

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? `รหัสหรือชื่อแบรนด์ "${brandCode}" มีอยู่ในระบบแล้ว`
          : (error?.message ?? "ไม่สามารถบันทึกแบรนด์ใหม่ได้");
      return { data: null, error: message };
    }

    return { data: data as MasterBrand, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "สร้างแบรนด์ใหม่ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* createVendor                                                              */
/* -------------------------------------------------------------------------- */

export type CreateVendorInput = {
  company_name: string;
  phone?: string;
};

export type CreateVendorResult = {
  data: MasterVendor | null;
  error: string | null;
};

export async function createVendor(
  input: CreateVendorInput,
): Promise<CreateVendorResult> {
  const companyName = input.company_name?.trim() ?? "";
  const phone = input.phone?.trim() || null;

  if (!companyName) {
    return { data: null, error: "กรุณากรอกชื่อผู้จำหน่าย" };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const duplicateError = await findDuplicateContactError(supabaseAdmin, {
      companyName,
    });
    if (duplicateError) {
      return { data: null, error: duplicateError };
    }

    const { data, error } = await supabaseAdmin
      .from("contacts")
      .insert({
        contact_roles: ["Vendor"],
        company_name: companyName,
        phone,
        customer_type: "นิติบุคคล",
        branch_code: "สำนักงานใหญ่",
        default_price_tier: "Wholesale",
        credit_days: 0,
        is_active: true,
      })
      .select("id, company_name")
      .single();

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? `ชื่อผู้จำหน่าย "${companyName}" มีอยู่ในระบบแล้ว`
          : (error?.message ?? "ไม่สามารถบันทึกผู้จำหน่ายใหม่ได้");
      return { data: null, error: message };
    }

    return { data: data as MasterVendor, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "สร้างผู้จำหน่ายใหม่ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* createColor                                                               */
/* -------------------------------------------------------------------------- */

const COLOR_CODE_PATTERN = /^[A-Z]{3}$/;

export type CreateColorInput = {
  color_code: string;
  color_name: string;
};

export type CreateColorResult = {
  data: MasterColor | null;
  error: string | null;
};

export async function createColor(
  input: CreateColorInput,
): Promise<CreateColorResult> {
  const colorName = input.color_name?.trim() ?? "";
  const colorCode = normalizeCode(input.color_code ?? "", 3);

  if (!colorName) {
    return { data: null, error: "กรุณากรอกชื่อสี" };
  }
  if (!COLOR_CODE_PATTERN.test(colorCode)) {
    return { data: null, error: "รหัสสีต้องเป็นตัวพิมพ์ใหญ่ภาษาอังกฤษ 3 ตัวอักษร" };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const { data, error } = await supabaseAdmin
      .from("mst_colors")
      .insert({
        color_code: colorCode,
        color_name: colorName,
        is_active: true,
      })
      .select("id, color_code, color_name")
      .single();

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? `รหัสหรือชื่อสี "${colorCode}" มีอยู่ในระบบแล้ว`
          : (error?.message ?? "ไม่สามารถบันทึกสีใหม่ได้");
      return { data: null, error: message };
    }

    return { data: data as MasterColor, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "สร้างสีใหม่ไม่สำเร็จ";
    return { data: null, error: message };
  }
}

/* -------------------------------------------------------------------------- */
/* createCategory                                                            */
/* -------------------------------------------------------------------------- */

const CATEGORY_CODE_PATTERN = /^[A-Z]{2}$/;

export type CreateCategoryInput = {
  category_code: string;
  category_name: string;
  /** Optional parent category → mst_categories.parent_id */
  parent_id?: string | null;
};

export type CreateCategoryResult = {
  data: MasterCategory | null;
  error: string | null;
};

export async function createCategory(
  input: CreateCategoryInput,
): Promise<CreateCategoryResult> {
  const categoryName = input.category_name?.trim() ?? "";
  const categoryCode = normalizeCode(input.category_code ?? "", 2);
  const parentId = input.parent_id?.trim() || null;

  if (!categoryName) {
    return { data: null, error: "กรุณากรอกชื่อหมวดหมู่" };
  }
  if (!CATEGORY_CODE_PATTERN.test(categoryCode)) {
    return { data: null, error: "รหัสหมวดหมู่ต้องเป็นตัวพิมพ์ใหญ่ภาษาอังกฤษ 2 ตัวอักษร" };
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    if (parentId) {
      const { data: parentRow, error: parentError } = await supabaseAdmin
        .from("mst_categories")
        .select("id")
        .eq("id", parentId)
        .maybeSingle();

      if (parentError) {
        return { data: null, error: parentError.message };
      }
      if (!parentRow) {
        return { data: null, error: "ไม่พบหมวดหมู่หลัก (Parent Category)" };
      }
    }

    const { data, error } = await supabaseAdmin
      .from("mst_categories")
      .insert({
        category_code: categoryCode,
        category_name: categoryName,
        parent_id: parentId,
        is_active: true,
      })
      .select("id, category_code, category_name, parent_id")
      .single();

    if (error || !data) {
      const message =
        error?.code === POSTGRES_UNIQUE_VIOLATION
          ? `รหัสหรือชื่อหมวดหมู่ "${categoryCode}" มีอยู่ในระบบแล้ว`
          : (error?.message ?? "ไม่สามารถบันทึกหมวดหมู่ใหม่ได้");
      return { data: null, error: message };
    }

    let parentRow: Pick<CategoryFlatRow, "category_code" | "category_name"> | null =
      null;
    if (parentId) {
      const parentLookup = await supabaseAdmin
        .from("mst_categories")
        .select("category_code, category_name")
        .eq("id", parentId)
        .maybeSingle();

      if (parentLookup.error) {
        return { data: null, error: parentLookup.error.message };
      }
      parentRow = parentLookup.data;
    }

    return {
      data: enrichSingleCategoryRow(
        data as CategoryFlatRow,
        parentRow,
      ) as MasterCategory,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "สร้างหมวดหมู่ใหม่ไม่สำเร็จ";
    return { data: null, error: message };
  }
}
