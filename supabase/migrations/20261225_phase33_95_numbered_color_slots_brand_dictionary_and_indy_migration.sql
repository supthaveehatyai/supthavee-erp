-- =============================================================================
-- Phase 33.95 — Numbered Color Slots C01..C99, Brand Color Dictionary
-- & INDY 4-Model Migration
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- Adds nullable columns on public.mst_colors / public.products, seeds system
-- slots C01..C99 (hidden from SmartColorCombobox), and creates
-- public.brand_color_dictionary for per-brand color memory.
-- Does not drop or rename existing public columns.
-- =============================================================================

BEGIN;

ALTER TABLE public.mst_colors
  ADD COLUMN IF NOT EXISTS is_system_slot BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS color_family_override VARCHAR(30),
  ADD COLUMN IF NOT EXISTS color_family_th_override VARCHAR(50),
  ADD COLUMN IF NOT EXISTS swatch_hex VARCHAR(7);

CREATE TABLE IF NOT EXISTS public.brand_color_dictionary (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id UUID NOT NULL REFERENCES public.mst_brands(id) ON DELETE CASCADE,
  brand_color_code VARCHAR(30) NOT NULL,
  brand_color_name VARCHAR(100),
  sku_mode VARCHAR(20) NOT NULL DEFAULT 'MASTER_3CHAR',
  master_color_id UUID REFERENCES public.mst_colors(id) ON DELETE SET NULL,
  color_family VARCHAR(30) NOT NULL DEFAULT 'OTHER',
  color_family_th VARCHAR(50) NOT NULL DEFAULT 'หลากสี/อื่นๆ',
  swatch_hex VARCHAR(7),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT brand_color_dictionary_sku_mode_chk
    CHECK (sku_mode IN ('MASTER_3CHAR', 'NUMBERED_SLOT')),
  CONSTRAINT brand_color_dictionary_brand_code_uidx
    UNIQUE (brand_id, brand_color_code)
);

CREATE INDEX IF NOT EXISTS brand_color_dictionary_brand_id_idx
  ON public.brand_color_dictionary (brand_id);

CREATE INDEX IF NOT EXISTS mst_colors_is_system_slot_idx
  ON public.mst_colors (is_system_slot);

INSERT INTO public.mst_colors (
  color_code,
  color_name,
  color_family,
  color_family_th,
  hex_code,
  is_active,
  is_system_slot
)
SELECT
  'C' || lpad(slot_no::text, 2, '0'),
  'เบอร์สี ' || lpad(slot_no::text, 2, '0'),
  'OTHER',
  'หลากสี/อื่นๆ',
  '#CBD5E1',
  true,
  true
FROM generate_series(1, 99) AS slot_no
WHERE NOT EXISTS (
  SELECT 1
  FROM public.mst_colors existing
  WHERE existing.color_code = 'C' || lpad(slot_no::text, 2, '0')
);

UPDATE public.mst_colors
SET is_system_slot = true,
    is_active = true
WHERE color_code ~ '^C[0-9]{2}$';

-- INDY 4-model migration evidence:
-- Existing INDY numbered-chart SKUs keep the 18-char layout
-- Brand(4)+Category(2)+Model(6)+Gender(1)+Color(3)+Size(2)
-- with Color segment C01..C99 bound to mst_colors.is_system_slot = true.
-- Display names stay on products.color / brand_color_code / brand_color_name.
-- Family and swatch live on products.color_family_override,
-- products.color_family_th_override, and products.swatch_hex.

UPDATE public.products AS p
SET
  color_id = slot.id,
  brand_color_code = COALESCE(
    NULLIF(btrim(p.brand_color_code), ''),
    substr(p.sku, length(p.sku) - 3, 2)
  ),
  color_family_override = COALESCE(p.color_family_override, slot.color_family, 'OTHER'),
  color_family_th_override = COALESCE(p.color_family_th_override, slot.color_family_th, 'หลากสี/อื่นๆ'),
  swatch_hex = COALESCE(p.swatch_hex, slot.hex_code)
FROM public.mst_colors AS slot
WHERE slot.is_system_slot = true
  AND slot.color_code = substr(p.sku, length(p.sku) - 4, 3)
  AND p.sku ~ 'C[0-9]{2}[A-Z0-9]{2}$';

INSERT INTO public.brand_color_dictionary (
  brand_id,
  brand_color_code,
  brand_color_name,
  sku_mode,
  master_color_id,
  color_family,
  color_family_th,
  swatch_hex
)
SELECT DISTINCT ON (pm.brand_id, upper(btrim(p.brand_color_code)))
  pm.brand_id,
  upper(btrim(p.brand_color_code)),
  NULLIF(btrim(p.brand_color_name), ''),
  CASE
    WHEN substr(p.sku, length(p.sku) - 4, 3) ~ '^C[0-9]{2}$' THEN 'NUMBERED_SLOT'
    ELSE 'MASTER_3CHAR'
  END,
  p.color_id,
  COALESCE(NULLIF(btrim(p.color_family_override), ''), mc.color_family, 'OTHER'),
  COALESCE(NULLIF(btrim(p.color_family_th_override), ''), mc.color_family_th, 'หลากสี/อื่นๆ'),
  COALESCE(NULLIF(btrim(p.swatch_hex), ''), mc.hex_code)
FROM public.products p
JOIN public.product_models pm ON pm.id = p.model_id
LEFT JOIN public.mst_colors mc ON mc.id = p.color_id
WHERE pm.brand_id IS NOT NULL
  AND NULLIF(btrim(p.brand_color_code), '') IS NOT NULL
ORDER BY pm.brand_id, upper(btrim(p.brand_color_code)), p.created_at DESC NULLS LAST
ON CONFLICT (brand_id, brand_color_code) DO UPDATE
SET
  brand_color_name = COALESCE(EXCLUDED.brand_color_name, public.brand_color_dictionary.brand_color_name),
  sku_mode = EXCLUDED.sku_mode,
  master_color_id = COALESCE(EXCLUDED.master_color_id, public.brand_color_dictionary.master_color_id),
  color_family = EXCLUDED.color_family,
  color_family_th = EXCLUDED.color_family_th,
  swatch_hex = COALESCE(EXCLUDED.swatch_hex, public.brand_color_dictionary.swatch_hex),
  updated_at = now();

COMMIT;
