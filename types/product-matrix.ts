/**
 * Product Matrix / Product Model types (Zero Client-Side Fetching).
 * Kept outside `"use server"` modules — Next.js only allows async function
 * exports from Server Action files.
 */

export type TaxType = "INC_VAT" | "EXC_VAT" | "NON_VAT";

export type SaveDraftModelInput = {
  vendorId: string;
  brandId: string;
  categoryId: string;
  modelCode: string;
  name: string;
  shortName?: string;
  gender: string;
  taxType: TaxType;
  /** JSON string for product_models.size_pricing_config */
  sizePricingConfig?: string;
  /** Public URL จาก Storage bucket product_assets */
  imageUrl?: string;
  /** product_models.is_service — งานบริการ ไม่ตัดสต็อก */
  isService?: boolean;
  /** product_models.is_raw_material — วัตถุดิบ (ไม่แสดงใน Sales SKU Picker) */
  isRawMaterial?: boolean;
  /** product_models.is_manufactured — ผลิตเอง (Make); vendor ไม่บังคับ */
  isManufactured?: boolean;
  /** product_models.base_uom_id → mst_uom.uom_id */
  baseUomId?: string | null;
  /** หน่วยซื้อ (bulk) — แสดงเมื่อ raw / manufactured */
  purchasingUomId?: string | null;
  /** 1 purchasing UoM = N base UoM (เช่น 1 ม้วน = 50 เมตร) */
  uomConversionFactor?: number | null;
  brandModelCode?: string | null;
  internalSearchKeywords?: string | null;
  webTitle?: string | null;
  webSlug?: string | null;
  webDescription?: string | null;
  fabricSpec?: string | null;
  isPublishedOnWeb?: boolean;
};

export type ExistingProductModel = {
  id: string;
  model_code: string;
  name: string;
  short_name: string | null;
  gender: string | null;
  tax_type: string | null;
  status: string | null;
  vendor_id: string | null;
  brand_id: string | null;
  category_id: string | null;
  size_pricing_config: unknown;
  image_url: string | null;
  is_service: boolean;
  is_raw_material: boolean;
  is_manufactured: boolean;
  base_uom_id: string | null;
  purchasing_uom_id: string | null;
  uom_conversion_factor: number | null;
  brand_model_code?: string | null;
  internal_search_keywords?: string | null;
  web_title?: string | null;
  web_slug?: string | null;
  web_description?: string | null;
  fabric_spec?: string | null;
  is_published_on_web?: boolean;
};

export type UploadProductModelImageResult = {
  ok: boolean;
  url?: string;
  path?: string;
  error?: string;
};

export type SaveDraftModelResult = {
  ok: boolean;
  modelId?: string;
  overwritten?: boolean;
  error?: string;
};

export type GenerateSkuRow = {
  sku: string;
  name: string;
  shortName: string;
  description: string;
  category: string | null;
  color: string;
  size: string;
  gender: string;
  taxType: TaxType;
  costPrice: number;
  retailPrice: number;
  wholesalePrice: number;
  colorId?: string | null;
  brandColorCode?: string | null;
  brandColorName?: string | null;
  colorFamilyOverride?: string | null;
  colorFamilyThOverride?: string | null;
  swatchHex?: string | null;
};

export type ColorFamilyCode =
  | "WHITE"
  | "BLACK"
  | "GREY"
  | "NAVY"
  | "BLUE"
  | "SKY"
  | "RED"
  | "PINK"
  | "ORANGE"
  | "YELLOW"
  | "GREEN"
  | "PURPLE"
  | "BROWN"
  | "OTHER";

export type NumberedColorSlot = {
  id: string;
  slot_code: string; // "C01".."C99"
  number_two: string; // "01".."99"
};

export type BrandColorMemoryEntry = {
  brand_color_code: string;
  brand_color_name: string | null;
  sku_mode: "MASTER_3CHAR" | "NUMBERED_SLOT";
  master_color_id: string | null;
  color_family: ColorFamilyCode;
  color_family_th: string;
  swatch_hex: string | null;
};

export type ExtractedCatalogColorRow = {
  brandColorCode: string;
  brandColorName: string;
  colorFamily: ColorFamilyCode;
  colorFamilyTh: string;
  swatchHex: string;
  suggestedMasterColorId: string | null;
  suggestedMasterColorCode: string | null;
  numberedSlotId: string | null;
  numberedSlotCode: string | null;
  isCloseShadeWarning: boolean;
  memoryStatus: "NONE" | "MATCHED" | "CONFLICT";
  memoryNote: string;
};

export type ExtractCatalogAiResult = {
  ok: boolean;
  error?: string;
  matchedBrandId?: string | null;
  brandNameHint?: string;
  brandModelCode?: string;
  suggestedModelCode6?: string;
  productTitle?: string;
  categoryIdHint?: string | null;
  genderHint?: string;
  fabricSpec?: string;
  webTitle?: string;
  webDescription?: string;
  isNumberedColorChart: boolean;
  colors: ExtractedCatalogColorRow[];
  sizes: { sizeLabel: string; retailPrice: number }[];
};

export type GenerateSkusInput = {
  /** Existing draft/parent model id from Phase 1 (optional — created if missing). */
  modelId?: string | null;
  model: SaveDraftModelInput;
  vendorId?: string;
  skus: GenerateSkuRow[];
};

export type GenerateSkusResult = {
  ok: boolean;
  modelId?: string;
  inserted?: number;
  skipped?: number;
  enrichedExisting?: number;
  error?: string;
};

export type LoadableProductModel = ExistingProductModel & {
  brand_code?: string | null;
  brand_name?: string | null;
  category_code?: string | null;
  category_name?: string | null;
};

export type UpdateProductModelSizePrice = {
  /** รหัสไซส์จาก mst_sizes.size_code (หรือค่าที่ตรงกับ products.size) */
  sizeCode: string;
  /** ป้ายไซส์บน products.size — ถ้าไม่ส่ง จะ resolve จาก mst_sizes */
  sizeLabel?: string | null;
  costPrice: number;
  retailPrice: number;
  wholesalePrice: number;
};

export type UpdateProductModelResult = {
  ok: boolean;
  modelId?: string;
  updatedSkuCount?: number;
  error?: string;
};

export type DeleteProductModelResult =
  | { success: true }
  | { success: false; error: string };
