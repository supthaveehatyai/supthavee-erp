"use server";

import { createClient } from "@supabase/supabase-js";
import { requireSessionUserId } from "@/lib/auth/current-user";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import {
  normalizeBillRoundingTaxTreatment,
  normalizeBillTotalRoundingRule,
  normalizeUnitPriceRoundingRule,
  type BillRoundingTaxTreatment,
  type BillTotalRoundingRule,
  type SkuPricingMemoryMode,
  type UnitPriceRoundingRule,
} from "@/lib/utils/pricing";
import {
  normalizeVendorCalcMode,
  type VendorCalcMode,
  type VendorPricingRoundingProfile,
  type VendorSkuPricingOverride,
} from "@/lib/utils/vendor-calc-mode";

function createSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY หรือ NEXT_PUBLIC_SUPABASE_URL");
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function isMissingPricingStore(error: { code?: string; message?: string } | null): boolean {
  const message = error?.message ?? "";
  return (
    error?.code === "PGRST202" ||
    error?.code === "42703" ||
    /get_vendor_pricing_rounding_profile|save_vendor_pricing_rounding_profile|save_vendor_product_pricing_override|save_vendor_rounding_calc_mode|rounding_calc_mode|unit_price_rounding_rule|pricing_memory_mode|agreed_net_unit_price|unit_rounding_override|does not exist|could not find the function|schema cache/i.test(
      message,
    )
  );
}

function emptyProfile(): VendorPricingRoundingProfile {
  return {
    calcMode: "LINE_2DEC",
    unitRoundingRule: "EXACT_2DEC",
    billRoundingRule: "EXACT_2DEC",
    billRoundingTaxTreatment: "ADJUST_TAX_BASE",
    defaultDiscountPercent: null,
    skuOverrides: {},
  };
}

function profileFromConfig(config: unknown): Omit<VendorPricingRoundingProfile, "skuOverrides"> {
  const row = config && typeof config === "object" ? (config as Record<string, unknown>) : {};
  const discount = Number(row.default_discount_percent);
  return {
    calcMode: normalizeVendorCalcMode(row.rounding_calc_mode),
    unitRoundingRule: normalizeUnitPriceRoundingRule(row.unit_price_rounding_rule),
    billRoundingRule: normalizeBillTotalRoundingRule(row.bill_total_rounding_rule),
    billRoundingTaxTreatment: normalizeBillRoundingTaxTreatment(row.bill_rounding_tax_treatment),
    defaultDiscountPercent: Number.isFinite(discount) ? discount : null,
  };
}

function profileFromRpc(data: unknown): Pick<VendorPricingRoundingProfile, "calcMode" | "unitRoundingRule" | "defaultDiscountPercent"> | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const discount = Number(record.default_discount_percent);
  return {
    calcMode: normalizeVendorCalcMode(record.rounding_calc_mode),
    unitRoundingRule: normalizeUnitPriceRoundingRule(record.unit_price_rounding_rule),
    defaultDiscountPercent: Number.isFinite(discount) ? discount : null,
  };
}

async function loadVendorProfileCore(
  vendorId: string,
): Promise<Omit<VendorPricingRoundingProfile, "skuOverrides">> {
  const supabase = createSupabaseAdmin();
  const contact = await supabase.from("contacts").select("ocr_pattern_config").eq("id", vendorId).maybeSingle();
  const configProfile = profileFromConfig(
    contact.error || !contact.data
      ? null
      : (contact.data as { ocr_pattern_config?: unknown }).ocr_pattern_config,
  );
  const rpc = await supabase.rpc("get_vendor_pricing_rounding_profile", { p_vendor_id: vendorId });
  if (!rpc.error) {
    const parsed = profileFromRpc(rpc.data);
    if (parsed) {
      return {
        ...parsed,
        billRoundingRule: configProfile.billRoundingRule,
        billRoundingTaxTreatment: configProfile.billRoundingTaxTreatment,
      };
    }
  }
  return configProfile;
}

async function loadSkuOverrides(vendorId: string): Promise<Record<string, VendorSkuPricingOverride>> {
  const supabase = createSupabaseAdmin();
  const page = await fetchAllPages<{
    internal_product_id: string | null;
    pricing_memory_mode: string | null;
    agreed_net_unit_price: number | null;
    unit_rounding_override: string | null;
    agreed_discount_text: string | null;
  }>((from, to) =>
    supabase
      .from("vendor_product_mapping")
      .select("internal_product_id, pricing_memory_mode, agreed_net_unit_price, unit_rounding_override, agreed_discount_text")
      .eq("vendor_id", vendorId)
      .in("pricing_memory_mode", ["FIXED_NET_PRICE", "CUSTOM_RULE"])
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (page.error) return {};
  const overrides: Record<string, VendorSkuPricingOverride> = {};
  for (const row of page.data ?? []) {
    const productId = String(row.internal_product_id ?? "").trim();
    if (!productId) continue;
    const mode = String(row.pricing_memory_mode ?? "").toUpperCase();
    if (mode !== "FIXED_NET_PRICE" && mode !== "CUSTOM_RULE") continue;
    overrides[productId] = {
      productId,
      pricingMemoryMode: mode,
      agreedNetUnitPrice: row.agreed_net_unit_price == null ? null : Number(row.agreed_net_unit_price),
      unitRoundingOverride: row.unit_rounding_override
        ? normalizeUnitPriceRoundingRule(row.unit_rounding_override)
        : null,
      agreedDiscountText: row.agreed_discount_text ? String(row.agreed_discount_text) : null,
    };
  }
  return overrides;
}

export async function loadVendorRoundingCalcMode(vendorId: string): Promise<{
  mode: VendorCalcMode;
  error: string | null;
}> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { mode: "LINE_2DEC", error: owner.error };
  const id = vendorId.trim();
  if (!id) return { mode: "LINE_2DEC", error: null };
  try {
    const profile = await loadVendorProfileCore(id);
    return { mode: profile.calcMode, error: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "โหลดวิธีคิดยอดผู้จำหน่ายไม่สำเร็จ";
    return { mode: "LINE_2DEC", error: message };
  }
}

export async function loadVendorPricingRoundingProfile(vendorId: string): Promise<{
  data: VendorPricingRoundingProfile;
  error: string | null;
}> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { data: emptyProfile(), error: owner.error };
  const id = vendorId.trim();
  if (!id) return { data: emptyProfile(), error: null };
  try {
    const [profile, skuOverrides] = await Promise.all([loadVendorProfileCore(id), loadSkuOverrides(id)]);
    return { data: { ...profile, skuOverrides }, error: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "โหลดเกณฑ์ปัดเศษผู้จำหน่ายไม่สำเร็จ";
    return { data: emptyProfile(), error: message };
  }
}

export async function saveVendorRoundingCalcMode(
  vendorId: string,
  calcMode: VendorCalcMode,
): Promise<{ saved: boolean; error: string | null }> {
  return saveVendorUnitRoundingRuleAction({ vendorId, calcMode });
}

export async function saveVendorUnitRoundingRuleAction(input: {
  vendorId: string;
  unitRoundingRule?: UnitPriceRoundingRule;
  calcMode?: VendorCalcMode;
  defaultDiscountPercent?: number | null;
  billRoundingRule?: BillTotalRoundingRule;
  billRoundingTaxTreatment?: BillRoundingTaxTreatment;
}): Promise<{ saved: boolean; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { saved: false, error: owner.error };
  const id = input.vendorId.trim();
  if (!id) return { saved: false, error: "ไม่พบผู้จำหน่าย" };

  try {
    const current = await loadVendorProfileCore(id);
    const calcMode = input.calcMode ? normalizeVendorCalcMode(input.calcMode) : current.calcMode;
    const unitRoundingRule = input.unitRoundingRule
      ? normalizeUnitPriceRoundingRule(input.unitRoundingRule)
      : current.unitRoundingRule;
    const defaultDiscountPercent =
      input.defaultDiscountPercent === undefined ? current.defaultDiscountPercent : input.defaultDiscountPercent;
    const billRoundingRule = input.billRoundingRule
      ? normalizeBillTotalRoundingRule(input.billRoundingRule)
      : current.billRoundingRule;
    const billRoundingTaxTreatment = input.billRoundingTaxTreatment
      ? normalizeBillRoundingTaxTreatment(input.billRoundingTaxTreatment)
      : current.billRoundingTaxTreatment;
    const supabase = createSupabaseAdmin();
    const { error: rpcError } = await supabase.rpc("save_vendor_pricing_rounding_profile", {
      p_vendor_id: id,
      p_rounding_calc_mode: calcMode,
      p_unit_price_rounding_rule: unitRoundingRule,
      p_default_discount_percent: defaultDiscountPercent,
      p_clear_default_discount: defaultDiscountPercent == null,
    });
    const contact = await supabase.from("contacts").select("ocr_pattern_config").eq("id", id).maybeSingle();
    if (contact.error) {
      return { saved: false, error: rpcError && !isMissingPricingStore(rpcError) ? rpcError.message : contact.error.message };
    }
    const previous =
      contact.data && typeof (contact.data as { ocr_pattern_config?: unknown }).ocr_pattern_config === "object"
        ? { ...((contact.data as { ocr_pattern_config: Record<string, unknown> }).ocr_pattern_config) }
        : {};
    previous.rounding_calc_mode = calcMode;
    previous.unit_price_rounding_rule = unitRoundingRule;
    previous.bill_total_rounding_rule = billRoundingRule;
    previous.bill_rounding_tax_treatment = billRoundingTaxTreatment;
    if (defaultDiscountPercent == null) delete previous.default_discount_percent;
    else previous.default_discount_percent = defaultDiscountPercent;
    const { error: updateError } = await supabase
      .from("contacts")
      .update({ ocr_pattern_config: previous } as never)
      .eq("id", id);
    if (updateError) return { saved: false, error: updateError.message };
    if (rpcError && !isMissingPricingStore(rpcError)) return { saved: false, error: rpcError.message };
    return { saved: true, error: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "บันทึกเกณฑ์ปัดเศษผู้จำหน่ายไม่สำเร็จ";
    return { saved: false, error: message };
  }
}

export async function saveVendorProductPricingOverrideAction(input: {
  vendorId: string;
  productId: string;
  pricingMemoryMode: SkuPricingMemoryMode;
  agreedNetUnitPrice?: number | null;
  unitRoundingOverride?: UnitPriceRoundingRule | null;
  agreedDiscountText?: string | null;
  fallbackVendorSku?: string | null;
}): Promise<{ saved: boolean; error: string | null }> {
  const owner = await requireSessionUserId();
  if (!owner.ok) return { saved: false, error: owner.error };
  const vendorId = input.vendorId.trim();
  const productId = input.productId.trim();
  if (!vendorId || !productId) return { saved: false, error: "ไม่พบผู้จำหน่ายหรือสินค้า" };
  const mode = input.pricingMemoryMode;
  if (mode !== "FOLLOW_VENDOR" && mode !== "FIXED_NET_PRICE" && mode !== "CUSTOM_RULE") {
    return { saved: false, error: "โหมดความจำราคาไม่ถูกต้อง" };
  }

  try {
    const supabase = createSupabaseAdmin();
    const { error } = await supabase.rpc("save_vendor_product_pricing_override", {
      p_vendor_id: vendorId,
      p_internal_product_id: productId,
      p_pricing_memory_mode: mode,
      p_agreed_net_unit_price: input.agreedNetUnitPrice ?? null,
      p_unit_rounding_override: input.unitRoundingOverride ?? null,
      p_agreed_discount_text: input.agreedDiscountText ?? null,
      p_fallback_vendor_sku: input.fallbackVendorSku ?? null,
    });
    if (error) return { saved: false, error: error.message };
    return { saved: true, error: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "บันทึกความจำราคาเฉพาะสินค้าไม่สำเร็จ";
    return { saved: false, error: message };
  }
}
