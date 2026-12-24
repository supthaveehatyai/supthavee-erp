-- =============================================================================
-- SupthaveeProduct rev156
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- 1) Rename brand code Yuedsabuy from YSABUY to YSBY (fixed 4 chars).
-- 2) Move model WK001L from category AG to AL.
-- 3) Rewrite the 10 color SKUs to the 18-char standard YSBYALWK001L...
-- 4) Lock public.mst_brands.brand_code to A-Z/0-9 length 4.
-- Idempotent. Touches public master/product rows only.
-- Service SKUs keep brand segment SVC and are not rewritten by this script.
-- =============================================================================

BEGIN;

-- 1) Brand code YSABUY -> YSBY
UPDATE public.mst_brands
SET brand_code = 'YSBY'
WHERE upper(btrim(brand_code)) = 'YSABUY'
  AND NOT EXISTS (
    SELECT 1
    FROM public.mst_brands AS existing
    WHERE upper(btrim(existing.brand_code)) = 'YSBY'
      AND existing.id <> mst_brands.id
  );

-- If YSBY already exists as a separate row, re-point models then retire YSABUY.
UPDATE public.product_models AS models
SET brand_id = target.id
FROM public.mst_brands AS source
JOIN public.mst_brands AS target
  ON upper(btrim(target.brand_code)) = 'YSBY'
WHERE models.brand_id = source.id
  AND upper(btrim(source.brand_code)) = 'YSABUY'
  AND source.id <> target.id;

UPDATE public.mst_sizes AS sizes
SET brand_id = target.id
FROM public.mst_brands AS source
JOIN public.mst_brands AS target
  ON upper(btrim(target.brand_code)) = 'YSBY'
WHERE sizes.brand_id = source.id
  AND upper(btrim(source.brand_code)) = 'YSABUY'
  AND source.id <> target.id;

UPDATE public.mst_brands
SET is_active = false
WHERE upper(btrim(brand_code)) = 'YSABUY'
  AND EXISTS (
    SELECT 1
    FROM public.mst_brands AS existing
    WHERE upper(btrim(existing.brand_code)) = 'YSBY'
      AND existing.id <> mst_brands.id
  );

-- 2) Model WK001L: category AG -> AL
UPDATE public.product_models AS models
SET category_id = dest.id
FROM public.mst_categories AS dest
WHERE models.model_code = 'WK001L'
  AND dest.category_code = 'AL'
  AND dest.parent_id IS NOT NULL;

UPDATE public.products AS products
SET category = dest.category_name
FROM public.product_models AS models
JOIN public.mst_categories AS dest
  ON dest.id = models.category_id
WHERE products.model_id = models.id
  AND models.model_code = 'WK001L'
  AND dest.category_code = 'AL';

-- 3) Rewrite SKUs / barcodes / mappings for WK001L
UPDATE public.products AS products
SET
  sku = 'YSBYALWK001L' || substr(products.sku, CASE
    WHEN upper(products.sku) LIKE 'YSABUYAGWK001L%' THEN 15
    WHEN upper(products.sku) LIKE 'YSABUYALWK001L%' THEN 15
    WHEN upper(products.sku) LIKE 'YSBYAGWK001L%' THEN 13
    ELSE char_length(products.sku) + 1
  END),
  barcode = CASE
    WHEN products.barcode IS NOT NULL AND products.barcode = products.sku THEN
      'YSBYALWK001L' || substr(products.sku, CASE
        WHEN upper(products.sku) LIKE 'YSABUYAGWK001L%' THEN 15
        WHEN upper(products.sku) LIKE 'YSABUYALWK001L%' THEN 15
        WHEN upper(products.sku) LIKE 'YSBYAGWK001L%' THEN 13
        ELSE char_length(products.sku) + 1
      END)
    ELSE products.barcode
  END
FROM public.product_models AS models
WHERE products.model_id = models.id
  AND models.model_code = 'WK001L'
  AND (
    upper(products.sku) LIKE 'YSABUYAGWK001L%'
    OR upper(products.sku) LIKE 'YSABUYALWK001L%'
    OR upper(products.sku) LIKE 'YSBYAGWK001L%'
  );

UPDATE public.vendor_product_mapping AS mapping
SET vendor_sku = products.sku
FROM public.products AS products
JOIN public.product_models AS models
  ON models.id = products.model_id
WHERE mapping.internal_product_id = products.id
  AND models.model_code = 'WK001L'
  AND mapping.vendor_sku IS DISTINCT FROM products.sku
  AND (
    upper(mapping.vendor_sku) LIKE 'YSABUYAGWK001L%'
    OR upper(mapping.vendor_sku) LIKE 'YSABUYALWK001L%'
    OR upper(mapping.vendor_sku) LIKE 'YSBYAGWK001L%'
    OR upper(mapping.vendor_sku) LIKE 'YSBYALWK001L%'
  );

UPDATE public.sales_item_mappings AS mapping
SET
  sku = products.sku,
  updated_at = now()
FROM public.products AS products
JOIN public.product_models AS models
  ON models.id = products.model_id
WHERE mapping.product_id = products.id
  AND models.model_code = 'WK001L'
  AND mapping.sku IS DISTINCT FROM products.sku;

-- 4) Fixed-4 brand_code check. SVC lives on service SKUs, not in mst_brands.
ALTER TABLE public.mst_brands
  DROP CONSTRAINT IF EXISTS mst_brands_brand_code_fixed4_check;

ALTER TABLE public.mst_brands
  ADD CONSTRAINT mst_brands_brand_code_fixed4_check
  CHECK (brand_code ~ '^[A-Z0-9]{4}$');

COMMIT;
